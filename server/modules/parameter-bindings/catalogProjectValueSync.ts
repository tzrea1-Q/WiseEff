import { disableBindingReadJit } from "./readTransaction";
import { parameterOrganizationId, parameterInvocation } from "../parameters/operatingScope";
/**
 * Consumer of Catalog Kernel + Binding/ProjectValue owners.
 * DTS ingest/workbench/import write project values under published definitions.
 * Does not publish Catalog definitions.
 */
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type pg from "pg";

import { ApiError } from "../../shared/http/errors";
import { getRootPostgresPool, type Database, type Queryable } from "../../shared/database/client";
import type { AuthContext } from "../auth/types";
import { createSystemInvocation, createUserInvocation } from "../auth/trustedInvocation";
import {
  NormalizedNodeTypeName,
  createCatalogKernel,
  DriverCompatible,
  PropertyKey,
  type CatalogSnapshot,
} from "../catalog-kernel/interface";
import { readCurrentCatalogPointer } from "../catalog-kernel/install/currentPointer";
import { CURRENT_POINTER_LOCK_KEY } from "../catalog-kernel/install/lockProtocol";
import { catalogReadTransaction, type CatalogReadTransaction } from "../catalog-kernel/runtime/readTransaction";
import { subjectMatcherRevision } from "../catalog-kernel/runtime/subjectMatch";
import { createPinCapturingCatalogRuntime } from "../catalog-publication/runtime";
import { createGovernanceCatalogQueries } from "../parameter-governance/queries";
import { writeGuardedRegistration, type RegistrationWriterClient } from "../parameter-governance/registration/internalGuardedRegistrationWriter";
import { auditRegistration } from "../parameter-governance/registration/service";
import {
  CatalogReleaseDigest,
  CatalogReleaseId,
  ParameterBindingId,
  ParameterDefinitionId,
  SubjectRegistrationId,
  CatalogSubjectId,
  serializeContract,
  parseCanonicalNodeName,
  type CatalogReleasePin,
  type ContractJsonValue,
} from "../parameter-catalog-contract/index";
import { initializeDtsBindings, stabilizeCanonicalBinding, type Binding, type StabilizeBindingCommand } from "../parameter-bindings/binding";
import {
  initializeProtectedDtsReferences,
  readProjectProtectedParameters,
  type ProjectProtectedParameter,
  writebackProtectedReference,
} from "../parameter-bindings/adapters";
import { readListedProtectedReference } from "./adapters/readAdapter";
import { hasDeletedCurrentValue, readListedCurrentValues, type ProjectValuePayload } from "../parameter-bindings/values";
import type { ValueClient } from "../parameter-bindings/values/repositories";
import { parseDtsValue, renderDtsValue } from "../dts/valueAst";
import { parseCompatibles } from "../dts/compatible";
export { parseCompatibles } from "../dts/compatible";
import { parseJsonSource, proveJsonSourceMemberAbsent, readJsonSourceValue } from "../parameter-files/jsonSource";
import { deriveDtsSourceRef, isDtsSourceRef, sourcePathOf } from "../dts/sourceRef";
import type { DtsValue } from "../dts/types";
import { isStructuralPropertyKey } from "../parameter-topology/parameterSurface";
import { dtsValueSchema } from "../parameter-topology/schemas";
import { loadCanonicalSourceSnapshot, validatePinnedDtsSourceChange, type CanonicalSourceManifest } from "../parameter-files/canonicalSource";
import { lockExactSourceRevisionsForProof, rethrowSourceTransactionError } from "../parameter-files/sourceVersion";
import { canViewParameters } from "../parameter-kernel/policy";
import type { ObjectStore } from "../logs/objectStore";
import { loadOrganizationCatalogSnapshot, lockProjectModuleRecognition } from "../parameter-modules/recognitionSettings";
import { lockOrganizationSubjectRegistration } from "../parameter-modules/recognitionLock";
import { currentManagedSourceBindingPredicate } from "./queries/currentManagedBindings";
import { readManagedPropertyPage, readManagedTopologyProperties, type ManagedTopologyProperty } from "./queries/managedTopology";
import { getManagedTopologyRevision } from "../parameter-topology/repository";

export type CatalogBindingView = {
  id: string;
  parameterSpecId: string;
  parameterSpecVersionId: string;
  definitionId: string;
  effectiveRevisionId: string;
  currentValueId: string;
  projectId: string;
  sourceFileId?: string | null;
  sourceNodePath?: string | null;
  sourceOccurrenceId?: string | null;
  propertyKey: string;
  driverModule: string | null;
  logicalNodeId: string | null;
  instanceName: string | null;
  locator: string | null;
  typedValue: CatalogBindingValue;
  rawValue: string;
  schemaState: "valid";
  policyState: "not_applicable";
  moduleId: string;
  displayName: string | null;
  currentDisplayName?: string | null;
  description: string | null;
  documentation: string | null;
};

export type CatalogBindingValue =
  | DtsValue
  | { readonly kind: "json"; readonly value: ContractJsonValue };

const VALUES_RELATION = ["project_parameter", "values"].join("_");

export function asValueClient(db: Queryable): ValueClient {
  return {
    query: async <Row extends pg.QueryResultRow>(text: string, values?: unknown[]) => {
      const result = await db.query<Row>(text, values);
      return {
        rows: result.rows,
        rowCount: result.rowCount ?? result.rows.length,
        command: "UNKNOWN",
        oid: 0,
        fields: [],
      } as pg.QueryResult<Row>;
    },
  };
}

const pinOf = (id: string, digest: string): CatalogReleasePin => ({
  id: CatalogReleaseId(id),
  digest: CatalogReleaseDigest(digest),
});

export function dtsValueToPayload(value: DtsValue): ProjectValuePayload {
  switch (value.kind) {
    case "boolean":
      return { kind: "boolean", value: true };
    case "empty":
      return { kind: "json", value: null };
    case "strings":
      return value.values.length === 1
        ? { kind: "string", value: value.values[0] ?? "" }
        : { kind: "string-array", value: value.values };
    case "cells": {
      const cells = value.groups.flat();
      const integers = cells.filter(
        (cell): cell is { kind: "integer"; raw: string; value: string } => cell.kind === "integer",
      );
      if (value.bits === 32 && value.groups.length === 1 && integers.length === cells.length && integers.length > 0) {
        const numbers = integers.map((cell) => Number(cell.value));
        if (numbers.every((entry) => Number.isSafeInteger(entry))) {
          return numbers.length === 1
            ? { kind: "number", value: numbers[0]! }
            : { kind: "number-array", value: numbers };
        }
      }
      return { kind: "json", value: value as unknown as ContractJsonValue };
    }
    case "bytes":
    case "mixed":
      return { kind: "json", value: value as unknown as ContractJsonValue };
  }
}

export function rawTextToPayload(propertyKey: string, rawText: string): ProjectValuePayload {
  return dtsValueToPayload(parseDtsValue(propertyKey, rawText).value);
}

export function importTextToDtsValue(propertyKey: string, text: string): DtsValue {
  const trimmed = text.trim();
  if (trimmed !== "" && Number.isFinite(Number(trimmed))) {
    if (!/^-?(?:0[xX][0-9a-fA-F]+|[0-9]+)$/.test(trimmed)) {
      throw new ApiError("VALIDATION_FAILED", "A bare DTS value must be an integer literal; use JSON for decimals.");
    }
    return parseDtsValue(propertyKey, `<${trimmed}>`).value;
  }
  return parseDtsValue(propertyKey, trimmed).value;
}

export function payloadToBindingView(
  payload: ProjectValuePayload,
  sourceFormat?: "dts" | "json",
  sourceRawText?: string | null,
): {
  typedValue: CatalogBindingValue;
  rawValue: string;
} {
  if (sourceFormat === "json" && payload.kind !== "json") {
    throw new ApiError("CONFLICT", "A JSON source pin contains a non-JSON project value payload.");
  }
  let previousRawText = sourceFormat === "dts" && sourceRawText?.trim() ? sourceRawText : undefined;
  if (previousRawText !== undefined) {
    try {
      // Only empty RHS values require the property name to parse.
      const parsed = parseDtsValue("", previousRawText).value;
      if (isDeepStrictEqual(dtsValueToPayload(parsed), payload)) {
        return { typedValue: parsed, rawValue: previousRawText };
      }
    } catch {
      // The pinned source can contain unexpanded macros; the stored payload is authoritative.
      previousRawText = undefined;
    }
  }
  let typedValue: CatalogBindingValue;
  switch (payload.kind) {
    case "boolean":
      typedValue = { kind: "boolean", present: true };
      break;
    case "string":
      typedValue = { kind: "strings", values: [payload.value] };
      break;
    case "string-array":
      typedValue = { kind: "strings", values: [...payload.value] };
      break;
    case "number": {
      const raw = String(payload.value);
      typedValue = {
        kind: "cells",
        bits: 32,
        groups: [[{ kind: "integer", raw, value: raw }]],
      };
      break;
    }
    case "number-array":
      typedValue = {
        kind: "cells",
        bits: 32,
        groups: [
          payload.value.map((entry) => {
            const raw = String(entry);
            return { kind: "integer" as const, raw, value: raw };
          }),
        ],
      };
      break;
    case "json":
      if (sourceFormat === "json") {
        typedValue = { kind: "json", value: payload.value };
        return { typedValue, rawValue: serializeContract(payload.value) };
      }
      if (sourceFormat !== "dts") {
        throw new ApiError("CONFLICT", "A JSON project value requires its exact source pin format.");
      }
      {
        const parsed = dtsValueSchema.safeParse(payload.value);
        if (!parsed.success) {
          throw new ApiError("CONFLICT", "A DTS project value contains an invalid typed payload.");
        }
        typedValue = parsed.data as DtsValue;
      }
      break;
  }
  return { typedValue, rawValue: renderDtsValue(typedValue, previousRawText) };
}

export async function loadPublishedCatalog(pool: pg.Pool, options: { requireValidRelease?: boolean } = {}): Promise<CatalogSnapshot | null> {
  const pointer = await readCurrentCatalogPointer(pool);
  if (pointer.kind !== "installed") {
    return null;
  }
  const loaded = await createPinCapturingCatalogRuntime(pool, createCatalogKernel(pool)).loadCurrentCatalog(
    pinOf(pointer.current.id, pointer.current.digest),
  );
  if (loaded.ok) return loaded.value;
  if (options.requireValidRelease) throw new ApiError("CONFLICT", "当前参数目录不可用，请重新校验。", { reason: loaded.error.kind });
  return null;
}

/** Pool-backed callers reuse the kernel's snapshot cache. Uncommitted callers read their own transaction. */
export async function loadCatalogForDtsValidation(db: Database): Promise<CatalogSnapshot | null> {
  const pool = getRootPostgresPool(db);
  if (pool) return loadPublishedCatalog(pool, { requireValidRelease: true });
  return db.transaction(async tx => {
    const client = catalogReadTransaction(asValueClient(tx) as pg.PoolClient);
    const pointer = await readCurrentCatalogPointer(client);
    if (pointer.kind === "empty") return null;
    const loaded = await createCatalogKernel(client).loadCurrentCatalog(pointer.current);
    if (!loaded.ok) throw new ApiError("CONFLICT", "当前参数目录不可用，请重新校验。", { reason: loaded.error.kind });
    return loaded.value;
  });
}

/** Organization navigation uses the governance owner's current active selection. */
export function loadOrganizationRegisteredSubjectSelection(
  pool: pg.Pool,
  authScope: { organizationId: string; principalId: string },
) {
  return createGovernanceCatalogQueries(pool).selectSubjectIds({
    organizationId: authScope.organizationId, registration: "active", authScope,
  });
}

/** Source approval keeps publication and registration admission fenced in its own transaction. */
export async function lockSourceCatalogGovernance(tx: Queryable, organizationId: string) {
  await tx.query("select pg_catalog.pg_advisory_xact_lock_shared($1::bigint)", [CURRENT_POINTER_LOCK_KEY]);
  await lockProjectModuleRecognition(tx, organizationId);
  await lockOrganizationSubjectRegistration(tx, organizationId);
  // ponytail: source approvals serialize across organizations; replace the table fence when erasure and every registration writer share an organization fence.
  await tx.query("lock table parameter_catalog.organization_subject_registrations in share row exclusive mode");
  return (await tx.query<{ id: string; digest: string }>(
    `select state.current_catalog_release_id as id,release.release_digest as digest
     from parameter_catalog.catalog_state state join parameter_catalog.catalog_releases release on release.id=state.current_catalog_release_id`,
  )).rows[0] ?? null;
}

export async function loadActiveOrganizationSourceRegistrations(tx: Queryable, input: { organizationId: string }) {
  return (await tx.query<{ id: string; subjectId: string }>(
    `select id,subject_id as "subjectId" from parameter_catalog.organization_subject_registrations
     where organization_id=$1 and status='active' order by id`, [input.organizationId])).rows;
}

/** Exact retained identities for unchanged whole-source value propagation only. */
export async function loadRetiredOrganizationSourceRegistrations(tx: Queryable, input: { organizationId: string }) {
  return (await tx.query<{ id: string; subjectId: string }>(
    `select id,subject_id as "subjectId" from parameter_catalog.organization_subject_registrations
     where organization_id=$1 and status='retired' order by id`, [input.organizationId])).rows;
}

export function publishedCatalogOwnsProperty(
  snapshot: CatalogSnapshot,
  compatibles: readonly string[],
  propertyKey: string,
): boolean {
  if (compatibles.length === 0 || propertyKey.length === 0) {
    return false;
  }
  let driverCompatibles: ReturnType<typeof DriverCompatible>[];
  let key: ReturnType<typeof PropertyKey>;
  try {
    driverCompatibles = compatibles.map((value) => DriverCompatible(value));
    key = PropertyKey(propertyKey);
  } catch {
    return false;
  }
  const subject = snapshot.resolveSubject({
    driverCompatibles,
    nodeTypeFallback: { kind: "absent" },
  });
  if (subject.status !== "matched") {
    return false;
  }
  const definition = snapshot.getDefinition({
    subjectId: subject.subject.id,
    propertyKey: key,
  });
  return definition.status === "found";
}

/**
 * Resolve the canonical subject for one observed source property.
 *
 * A declared `compatible` wins: driver identity is what the source states. The
 * node-name fallback is consulted only when the source declares no compatible,
 * because the published Catalog carries node-type subjects that have no driver
 * selector at all (33 of the 113 vendor definitions). Passing `absent`
 * unconditionally made every one of those unreachable.
 */
export function resolveObservedSubject(
  snapshot: CatalogSnapshot,
  input: { readonly compatibles: readonly string[]; readonly nodeName: string | null; readonly ownerCompatibles?: readonly string[] },
): { readonly subjectId: string; readonly subjectKind: string; readonly ownerSubjectId?: string } | null {
  let driverCompatibles: ReturnType<typeof DriverCompatible>[];
  if (input.compatibles.length > 0) {
    try {
      driverCompatibles = input.compatibles.map((value) => DriverCompatible(value));
    } catch {
      return null;
    }
  } else {
    driverCompatibles = [];
  }
  let nodeTypeFallback:
    | { readonly kind: "present"; readonly name: ReturnType<typeof NormalizedNodeTypeName> }
    | { readonly kind: "absent" } = { kind: "absent" };
  if (driverCompatibles.length === 0 && input.nodeName) {
    // The contract parser owns the grammar; the kernel brander owns the brand the
    // snapshot selector expects. Both are needed, and the contract's own branded
    // alias is not assignable to the kernel's.
    const parsed = parseCanonicalNodeName(input.nodeName);
    if (parsed.ok) nodeTypeFallback = { kind: "present", name: NormalizedNodeTypeName(parsed.value) };
  }
  let ownerContext: ReturnType<typeof DriverCompatible>[] | undefined;
  try { ownerContext = input.ownerCompatibles?.map(DriverCompatible); } catch { return null; }
  const subject = snapshot.resolveSubject({ driverCompatibles, nodeTypeFallback, ...(ownerContext ? { ownerContext } : {}) });
  if (subject.status !== "matched") return null;
  return { subjectId: subject.subject.id, subjectKind: subject.subject.kind,
    ...(subject.subject.owner ? { ownerSubjectId: subject.subject.owner } : {}) };
}

type ObservedProperty = {
  logicalNodeId: string;
  locator: string;
  /** DTS node name, used only as the node-type fallback when no compatible exists. */
  name: string | null;
  compatible: string | null;
  ownerCompatible: string | null;
  propertyKey: string;
  rawText: string;
  fileName: string | null;
  fileId: string;
  fileVersionId: string;
  propertyOccurrenceId: string;
  nodeOccurrenceId: string;
  organizationId: string;
  projectId: string;
  configSetId: string;
  currentFileVersionId: string | null;
};

/** Resolve only effective, absolute ancestors; unresolved label stubs have no proven parent. */
export function nearestAncestorCompatibles(
  nodes: ReadonlyMap<string, { readonly deleted: boolean; readonly isLabelStub?: boolean; readonly properties: ReadonlyMap<string, { readonly deleted: boolean; readonly rawText: string }> }>,
  locator: string,
): string[] {
  if (!locator.startsWith("/") || locator === "/") return [];
  let parent = locator;
  while (parent !== "/") {
    const slash = parent.lastIndexOf("/");
    parent = slash === 0 ? "/" : parent.slice(0, slash);
    const node = nodes.get(parent);
    const compatible = !node?.deleted && node?.properties.get("compatible");
    if (compatible && !compatible.deleted) return parseCompatibles(compatible.rawText);
    if (node?.isLabelStub) return [];
  }
  return [];
}

type WriteSession = pg.Pool | ValueClient;

const isPoolSession = (session: WriteSession): session is pg.Pool =>
  typeof (session as pg.Pool).connect === "function" && !("release" in session);

const asWriteClient = (session: WriteSession): ValueClient => {
  if (isPoolSession(session)) {
    return {
      query: async <Row extends pg.QueryResultRow>(text: string, values?: unknown[]) =>
        session.query<Row>(text, values),
    };
  }
  return session;
};

export async function listObservedProperties(
  session: ValueClient,
  configRevisionId: string,
): Promise<ObservedProperty[]> {
  // Resolve ancestry once per logical node, not once per property. Include
  // deletes in the winner calculation so an earlier set cannot reappear.
  const result = await session.query<ObservedProperty & { expanded: boolean; expandedValue: unknown }>(
    `
    with recursive nodes as materialized (
      select id, logical_node_id, parent_logical_node_id, compatible
      from dts_logical_node_revisions where config_revision_id=$1
    ), ancestors as (
      select child.id, parent.parent_logical_node_id, parent.compatible,
             array[child.logical_node_id, parent.logical_node_id] as visited
      from nodes child join nodes parent on parent.logical_node_id=child.parent_logical_node_id
      union all
      select ancestors.id, parent.parent_logical_node_id, parent.compatible,
             ancestors.visited || parent.logical_node_id
      from ancestors join nodes parent on parent.logical_node_id=ancestors.parent_logical_node_id
      where ancestors.compatible is null and not parent.logical_node_id=any(ancestors.visited)
    ), effects as (
      select logical_node_revision_id, property_occurrence_id, property_name, source_order, effect_kind,
             max(source_order) over (partition by logical_node_revision_id,property_name) as last_order
      from dts_occurrence_effects where config_revision_id=$1
    )
    select
      lnr.logical_node_id as "logicalNodeId",
      lnr.node_locator as locator,
      lnr.name,
      lnr.compatible,
      -- Build one lookup per revision. A join against the recursive CTE can
      -- rescan all ancestors for every effect on a fresh, unanalyzed import.
      (select jsonb_object_agg(id, compatible) from ancestors where compatible is not null)
        ->> lnr.id as "ownerCompatible",
      oe.property_name as "propertyKey",
      po.raw_text as "rawText",
      revision.preprocessing is not null as expanded, po.ast_json as "expandedValue",
      member.source_name as "fileName",
      file.id as "fileId", po.file_version_id as "fileVersionId",
      po.id as "propertyOccurrenceId", po.node_occurrence_id as "nodeOccurrenceId",
      file.organization_id as "organizationId", file.project_id as "projectId",
      file.config_set_id as "configSetId", file.current_version_id as "currentFileVersionId"
    from effects oe
    inner join dts_config_revisions revision on revision.id=$1
    inner join dts_logical_node_revisions lnr on lnr.id = oe.logical_node_revision_id and lnr.config_revision_id=$1
    inner join dts_property_occurrences po on po.id = oe.property_occurrence_id and po.config_revision_id=$1
    inner join project_parameter_file_versions version on version.id = po.file_version_id
    inner join project_parameter_files file on file.id = version.file_id
    inner join dts_config_revision_members member
      on member.config_revision_id = $1
     and member.file_id = file.id and member.file_version_id = version.id
    where oe.source_order=oe.last_order and oe.effect_kind in ('set', 'override')
    `,
    [configRevisionId],
  );
  return result.rows.map(({ expanded, expandedValue, ...row }) => {
    if (!expanded) return row;
    const value = dtsValueSchema.safeParse(expandedValue);
    if (!value.success) throw new ApiError("CONFLICT", "Expanded DTS observation has invalid semantic evidence.");
    return { ...row, rawText: renderDtsValue(value.data) };
  });
}

type CatalogProjectValueSyncInput = {
  organizationId: string;
  projectId: string;
  configSetId: string;
  configRevisionId: string;
  /** Optional approval-frozen property set; omitted keeps legacy full-sync behavior. */
  propertyOccurrenceIds?: readonly string[];
};

type DtsAddition = {
  row: ObservedProperty;
  registrationId: SubjectRegistrationId;
  definitionId: StabilizeBindingCommand["definitionId"];
  effectiveRevisionId: StabilizeBindingCommand["effectiveRevisionId"];
};

async function ensureSourceOccurrences(write: ValueClient, scope: CatalogProjectValueSyncInput, batch: readonly DtsAddition[]) {
  const key = (row: Pick<ObservedProperty, "fileId" | "logicalNodeId">) => JSON.stringify([row.fileId, row.logicalNodeId]);
  const unique = new Map(batch.map(({ row }) => [key(row), row]));
  const inputs = [...unique.values()].map(row => ({ id: randomUUID(), file_id: row.fileId, logical_node_id: row.logicalNodeId }));
  const params = [scope.organizationId, scope.projectId, scope.configSetId, JSON.stringify(inputs)];
  await write.query(
    `insert into parameter_catalog.project_parameter_source_occurrences
      (id,organization_id,project_id,config_set_id,file_id,occurrence_kind,logical_node_id)
     select id,$1,$2,$3,file_id,'dts',logical_node_id
       from jsonb_to_recordset($4::jsonb) item(id text,file_id text,logical_node_id text)
     on conflict do nothing`, params,
  );
  const stored = await write.query<{ id: string; fileId: string; logicalNodeId: string }>(
    `select o.id, o.file_id as "fileId", o.logical_node_id as "logicalNodeId"
       from parameter_catalog.project_parameter_source_occurrences o
       join jsonb_to_recordset($4::jsonb) item(file_id text,logical_node_id text)
         on item.file_id=o.file_id and item.logical_node_id=o.logical_node_id
      where o.organization_id=$1 and o.project_id=$2 and o.config_set_id=$3 and o.occurrence_kind='dts'`, params,
  );
  const ids = new Map(stored.rows.map(row => [key(row), row.id]));
  if (ids.size !== unique.size || ids.size !== stored.rows.length) throw new ApiError("CONFLICT", "Source occurrence is ambiguous.");
  return batch.map(({ row }) => ids.get(key(row))!);
}

async function writeDtsAdditions(
  write: ValueClient, snapshot: CatalogSnapshot, input: CatalogProjectValueSyncInput, batch: readonly DtsAddition[],
) {
  const ids = await ensureSourceOccurrences(write, input, batch);
  const commands = batch.map(({ row, registrationId, definitionId, effectiveRevisionId }, index) => ({
    snapshot, organizationId: input.organizationId, projectId: input.projectId, logicalNodeId: row.logicalNodeId,
    sourceOccurrenceId: ids[index]!, registrationId, definitionId, effectiveRevisionId, expectedEffectiveRevisionId: null,
  }));
  const source = (row: ObservedProperty) => ({
    sourceRef: row.fileName?.endsWith(".dts") ? deriveDtsSourceRef({ fileName: row.fileName, nodeLocator: row.locator })
      : `config-set:${input.configSetId}`,
    configRevisionId: input.configRevisionId,
  });
  const values = batch.map(({ row, effectiveRevisionId }) => ({
    snapshot, definitionRevisionId: effectiveRevisionId, source: source(row), payload: rawTextToPayload(row.propertyKey, row.rawText),
  }));
  const bindings = await initializeDtsBindings(write, commands);
  if (bindings && !bindings.ok) {
    throw new ApiError("CONFLICT", "Published definitions could not be bound for this project.", {
      reason: bindings.error.kind === "cas-mismatch" ? "definition-revision-migration-required" : bindings.error.kind === "owner-conflict" ? "owner-conflict" : bindings.error.reason,
    });
  }
  const receipts: { binding: Binding; valueId: string }[] = [];
  if (bindings) {
    const result = await initializeProtectedDtsReferences(write, bindings.value.map((binding, index) => ({
      ...values[index]!, binding, expectedTip: binding.currentValueId,
    })));
    if (!result.ok) throw new ApiError("CONFLICT", "Published definition values could not be saved.", { reason: result.error.reason });
    bindings.value.forEach((binding, index) => receipts.push({ binding, valueId: result.value[index]! }));
  } else {
    // Replacements, replays and ambiguous groups need the full sequential
    // identity resolution. Never batch an update to an established value.
    for (const [index, command] of commands.entries()) {
      const { row } = batch[index]!;
      const result = await stabilizeCanonicalBinding(write, command);
      if (!result.ok) throw new ApiError("CONFLICT", "Published definition could not be bound for this project.", {
        reason: result.error.kind === "cas-mismatch" ? "definition-revision-migration-required"
          : result.error.kind === "owner-conflict" ? "owner-conflict" : result.error.reason,
        propertyKey: row.propertyKey, logicalNodeId: row.logicalNodeId,
        ...(result.error.kind === "cas-mismatch" ? {
          definitionId: command.definitionId, currentRevisionId: result.error.actualEffectiveRevisionId,
          requestedRevisionId: command.effectiveRevisionId,
        } : {}),
      });
      const binding = result.value.binding;
      const written = await writebackProtectedReference(write, { ...values[index]!, binding, expectedTip: binding.currentValueId });
      if (!written.ok) throw new ApiError("CONFLICT", "Published definition value could not be saved.", {
        reason: written.error.reason, propertyKey: row.propertyKey, logicalNodeId: row.logicalNodeId,
      });
      receipts.push({ binding, valueId: written.value.value.id });
    }
  }
  const pins = receipts.map(({ binding, valueId }, index) => {
    const { row } = batch[index]!;
    const locator = { kind: "dts-property", propertyOccurrenceId: row.propertyOccurrenceId, nodeOccurrenceId: row.nodeOccurrenceId,
      fileVersionId: row.fileVersionId, propertyName: row.propertyKey };
    return { id: randomUUID(), project_value_id: valueId, binding_id: binding.id, definition_id: binding.definitionId,
      source_occurrence_id: ids[index], file_id: row.fileId, file_version_id: row.fileVersionId, property_occurrence_id: row.propertyOccurrenceId,
      locator, locator_digest: `sha256:${createHash("sha256").update(serializeContract(locator)).digest("hex")}` };
  });
  await write.query(
    `insert into parameter_catalog.project_value_source_pins
       (id,project_value_id,binding_id,definition_id,organization_id,project_id,source_occurrence_id,config_revision_id,
        file_id,file_version_id,format,property_occurrence_id,locator,locator_digest)
     select id,project_value_id,binding_id,definition_id,$1,$2,source_occurrence_id,$3,
            file_id,file_version_id,'dts',property_occurrence_id,locator,locator_digest
       from jsonb_to_recordset($4::jsonb) pin(id text,project_value_id text,binding_id text,definition_id text,source_occurrence_id text,
         file_id text,file_version_id text,property_occurrence_id text,locator jsonb,locator_digest text)
     on conflict (project_value_id) do nothing`,
    [input.organizationId, input.projectId, input.configRevisionId, JSON.stringify(pins)],
  );
}

/** Prepare the immutable Catalog snapshot before owning a write connection. */
export async function syncPublishedCatalogProjectValues(pool: pg.Pool,input: CatalogProjectValueSyncInput): Promise<number> {
  const snapshot = await loadPublishedCatalog(pool);
  if (!snapshot) return 0;
  const client = await pool.connect();
  try {
    await client.query("begin");
    const count = await syncPublishedCatalogProjectValuesInTransaction(asValueClient(client),snapshot,input);
    await client.query("commit");
    return count;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

/** Caller owns the transaction and audit; this operation never acquires another connection. */
export async function syncPublishedCatalogProjectValuesInTransaction(
  write: ValueClient,snapshot: CatalogSnapshot,input: CatalogProjectValueSyncInput & {
    /** Match approved additions against the locked revision, never a caller-provided row set. */
    selectPropertyOccurrenceIds?: (rows: readonly Readonly<ObservedProperty>[]) => readonly string[];
    onBatch?: (completed: number, total: number) => void;
  },
): Promise<number> {
  try {
  await write.query("select pg_catalog.pg_advisory_xact_lock_shared($1::bigint)", [CURRENT_POINTER_LOCK_KEY]);
  await lockProjectModuleRecognition(write as unknown as Queryable, input.organizationId);
  await lockOrganizationSubjectRegistration(write as unknown as Queryable, input.organizationId);
  const current = await createCatalogKernel(catalogReadTransaction(write as unknown as pg.PoolClient)).loadCurrentCatalog(snapshot.release);
  if (!current.ok) throw new ApiError("CONFLICT", "规范目录已更新，请刷新后重试。");
  snapshot = current.value;
  snapshot = await loadOrganizationCatalogSnapshot(write as unknown as Queryable, input.organizationId, snapshot);
  const sourceMembers = await write.query<{ fileId: string; fileVersionId: string }>(
    `select file_id as "fileId",file_version_id as "fileVersionId" from dts_config_revision_members
     where config_revision_id=$1 order by id`, [input.configRevisionId]);
  if (!sourceMembers.rows.length) throw new ApiError("CONFLICT", "Source revision has no exact members.");
  await lockExactSourceRevisionsForProof(write as unknown as Queryable,sourceMembers.rows.map((member) => ({ ...input,...member })));
  const observed = await listObservedProperties(write, input.configRevisionId);
  if (input.propertyOccurrenceIds && input.selectPropertyOccurrenceIds) throw new ApiError("CONFLICT", "Ambiguous property selection.");
  const selectedIds = input.selectPropertyOccurrenceIds ? input.selectPropertyOccurrenceIds(observed) : input.propertyOccurrenceIds;
  if (input.selectPropertyOccurrenceIds && !Array.isArray(selectedIds)) throw new ApiError("CONFLICT", "Missing approved properties.");
  const selectedPropertyOccurrenceIds = selectedIds === undefined ? null : new Set(selectedIds);
  // Reviewed discovery may materialize only its frozen new properties. Retained
  // values elsewhere in the source must not block that work or become eligible
  // for unreviewed re-materialization. Match logical identity and key even when
  // the property moved files, so that a stale existing Binding cannot be reused.
  const selectedIdentities = selectedPropertyOccurrenceIds === null ? null : observed
    .filter(row => selectedPropertyOccurrenceIds.has(row.propertyOccurrenceId))
    .map(row => ({ logicalNodeId: row.logicalNodeId, propertyKey: row.propertyKey }));
  const established = await write.query(`with selected as materialized (
      select * from jsonb_to_recordset($5::jsonb) as item("logicalNodeId" text, "propertyKey" text)
    ) select binding.id from parameter_catalog.current_project_parameter_bindings binding
    join parameter_catalog.project_parameter_source_occurrences occurrence on occurrence.id=binding.source_occurrence_id
    join parameter_catalog.parameter_definitions definition on definition.id=binding.definition_id
    left join parameter_catalog.project_value_source_pins pin on pin.project_value_id=binding.current_value_id and pin.binding_id=binding.id
    where binding.organization_id=$1 and binding.project_id=$2 and occurrence.config_set_id=$3
      and (pin.id is null or pin.config_revision_id<>$4)
      and ($5::jsonb is null or (binding.logical_node_id,definition.property_key)
        in (select "logicalNodeId","propertyKey" from selected)) limit 1`,
  [input.organizationId,input.projectId,input.configSetId,input.configRevisionId,
    selectedIdentities === null ? null : JSON.stringify(selectedIdentities)]);
  if (established.rows.length) throw new ApiError("CONFLICT", "Existing source values require a reviewed source change, not re-materialization.");
  const ownerOccurrences = new Map<string, string[]>();
  const nodeSubjects = new Map<string, ReturnType<typeof resolveObservedSubject>>();
  for (const row of observed) {
    if (isStructuralPropertyKey(row.propertyKey)) continue;
    if (!nodeSubjects.has(row.logicalNodeId)) {
      nodeSubjects.set(row.logicalNodeId, resolveObservedSubject(snapshot, { compatibles: parseCompatibles(row.compatible),
        nodeName: row.name, ownerCompatibles: parseCompatibles(row.ownerCompatible) }));
    }
    const subject = nodeSubjects.get(row.logicalNodeId);
    if (!subject?.ownerSubjectId || !row.ownerCompatible) continue;
    const occurrences = ownerOccurrences.get(subject.subjectId) ?? [];
    occurrences.push(row.propertyOccurrenceId);
    ownerOccurrences.set(subject.subjectId, occurrences);
  }
  for (const occurrences of ownerOccurrences.values()) occurrences.sort();
  // The registration fence is held until commit. An automatic registration
  // may also activate its owner, so refresh after that rare mutation.
  const registrations = async () => new Map((await loadActiveOrganizationSourceRegistrations(write as unknown as Queryable, input))
    .map(row => [row.subjectId, row.id]));
  let active = await registrations();
  const additions: DtsAddition[] = [];
  for (const row of observed) {
    if (selectedPropertyOccurrenceIds && !selectedPropertyOccurrenceIds.has(row.propertyOccurrenceId)) continue;
    if (isStructuralPropertyKey(row.propertyKey)) continue;
    let key: ReturnType<typeof PropertyKey>;
    try {
      key = PropertyKey(row.propertyKey);
    } catch {
      continue;
    }
    const subject = nodeSubjects.get(row.logicalNodeId);
    if (!subject) continue;
    const definition = snapshot.getDefinition({
      subjectId: CatalogSubjectId(subject.subjectId),
      propertyKey: key,
    });
    if (definition.status !== "found") continue;
    if (row.currentFileVersionId !== row.fileVersionId) {
      throw new ApiError("CONFLICT", "Source materialization cannot activate a stale file version.");
    }
    if (row.organizationId !== input.organizationId || row.projectId !== input.projectId || row.configSetId !== input.configSetId) {
      throw new ApiError("CONFLICT", "Observed source does not belong to the requested configuration set.");
    }
    let registrationId = active.get(subject.subjectId) ?? null;
    const ownerRegistrationId = subject.ownerSubjectId && row.ownerCompatible
      ? active.get(subject.ownerSubjectId) : null;
    if (subject.ownerSubjectId && row.ownerCompatible && (!registrationId || !ownerRegistrationId)) {
      const destination = await write.query<{ id: string }>(`select id from public.parameter_modules
        where organization_id=$1 and (kind='business' or (kind='unclassified' and parent_id is null))
        order by case when kind='unclassified' then 0 else 1 end, id limit 1`, [input.organizationId]);
      if (destination.rows[0]) {
        const command = {
          kind: "register", organizationId: input.organizationId, subjectId: CatalogSubjectId(subject.subjectId), subjectKind: "node-type",
          expectedRelease: { id: snapshot.release.id, digest: snapshot.release.digest }, placement: { mode: "use-default" },
          destinationModuleId: destination.rows[0].id, method: "automatic",
          proof: { source: "dts-observation", ownerSubjectId: subject.ownerSubjectId, configRevisionId: input.configRevisionId,
            propertyOccurrenceIds: ownerOccurrences.get(subject.subjectId) ?? [], matcherRevision: subjectMatcherRevision },
          idempotencyKey: `observation:${input.configRevisionId}:${subject.subjectId}`,
          context: { actorKind: "trusted-system", principalId: "dts-observation",
            invocation: createSystemInvocation({ kind: "service", name: "dts-observation" }), requestId: `observation:${input.configRevisionId}:${subject.subjectId}` },
        } as const;
        await write.query("savepoint observation_registration");
        const registered = await writeGuardedRegistration(write as unknown as RegistrationWriterClient, command);
        if (registered.ok) {
          await auditRegistration(write as unknown as pg.PoolClient, command, registered.value);
          active = await registrations();
          registrationId = registered.value.registrationId;
        }
        else if (registered.error.kind === "auto-restore-forbidden") {
          await write.query("rollback to savepoint observation_registration");
          registrationId = null;
        }
        else throw new ApiError("CONFLICT", "无法登记观测主体所属驱动。");
        await write.query("release savepoint observation_registration");
      } else {
        registrationId = null;
      }
    }
    if (!registrationId) continue;
    additions.push({ row, registrationId: SubjectRegistrationId(registrationId),
      definitionId: definition.definition.id, effectiveRevisionId: definition.definition.selectedRevision.id });
  }
  if (input.selectPropertyOccurrenceIds && (additions.length !== selectedIds?.length ||
    selectedPropertyOccurrenceIds?.size !== additions.length)) {
    throw new ApiError("CONFLICT", "The locked source no longer matches the approved additions.");
  }
  const batchSize = 256;
  for (let index = 0; index < additions.length; index += batchSize) {
    await writeDtsAdditions(write, snapshot, input, additions.slice(index, index + batchSize));
    input.onBatch?.(Math.min(index + batchSize, additions.length), additions.length);
  }
  return additions.length;
  } catch (error) { rethrowSourceTransactionError(error); }
}

type CatalogBindingRow = {
  id: string;
  organization_id: string;
  catalog_release_id: string;
  project_id: string;
  logical_node_id: string;
  registration_id: string;
  subject_id: string;
  definition_id: string;
  effective_revision_id: string;
  current_value_id: string;
};

/**
 * Canonical source candidates used by initialization preview.
 *
 * This read belongs to the Binding owner so callers can supply their current
 * transaction.  The initialization module adapts these canonical names to
 * its compatibility DTO; it must not own a second Catalog read path.
 */
export type CanonicalInitializationBindingCandidate = {
  sourceProjectId: string;
  sourceBindingId: string;
  currentValueId: string;
  definitionId: string;
  effectiveRevisionId: string;
  propertyKey: string;
  displayName: string | null;
  moduleId: string | null;
  logicalNodeId: string | null;
  risk: string | null;
  payload: ProjectValuePayload;
  sourceConfigSetId: string;
  sourceConfigRevisionId: string;
  sourceOccurrenceId: string;
  sourceFormat: "dts" | "json";
  sourceName: string | null;
  sourceLocatorLabel: string | null;
};

type CanonicalInitializationBindingRow = {
  source_binding_id: string;
  source_project_id: string;
  current_value_id: string;
  definition_id: string;
  effective_revision_id: string;
  property_key: string;
  display_name: string | null;
  module_id: string | null;
  logical_node_id: string | null;
  risk: string | null;
  value_kind: ProjectValuePayload["kind"];
  value: unknown;
  source_config_set_id: string;
  source_config_revision_id: string;
  source_occurrence_id: string;
  source_format: "dts" | "json";
  source_name: string | null;
  source_locator_label: string | null;
};

/** Read exact current canonical Binding/Value/source-pin identities for preview. */
export async function listCanonicalInitializationBindingCandidates(
  db: Queryable,
  input: {
    organizationId: string;
    projectIds: readonly string[];
    bindingIds?: readonly string[];
    moduleIds?: readonly string[];
    risks?: readonly string[];
  },
): Promise<CanonicalInitializationBindingCandidate[]> {
  if (input.projectIds.length === 0) return [];

  const values: unknown[] = [input.organizationId, [...input.projectIds]];
  const conditions = ["b.organization_id = $1", "b.project_id = any($2::text[])", currentManagedSourceBindingPredicate("b", 1)];

  if (input.bindingIds?.length) {
    values.push([...input.bindingIds]);
    conditions.push(`b.id = any($${values.length}::text[])`);
  }
  if (input.moduleIds?.length) {
    values.push([...input.moduleIds]);
    conditions.push(`placement.module_id = any($${values.length}::text[])`);
  }

  const result = await db.query<CanonicalInitializationBindingRow>(
    `
    select
      b.id as source_binding_id,
      b.project_id as source_project_id,
      value.id as current_value_id,
      b.definition_id,
      b.effective_revision_id,
      definition.property_key,
      revision.content->>'displayName' as display_name,
      placement.module_id,
      b.logical_node_id,
      null::text as risk,
      value.value_kind,
      value.value,
      occurrence.config_set_id as source_config_set_id,
      pin.config_revision_id as source_config_revision_id,
      pin.source_occurrence_id,
      pin.format as source_format,
      member.source_name,
      coalesce(pin.locator->>'propertyName', pin.locator->>'pointer')
        || coalesce(' @ ' || nullif(logical.node_locator, ''), '') as source_locator_label
    from parameter_catalog.current_project_parameter_bindings b
    inner join parameter_catalog.project_parameter_values value
      on value.id = b.current_value_id
     and value.binding_id = b.id
     and value.definition_id = b.definition_id
     and value.value_state = 'present'
    inner join parameter_catalog.project_value_source_pins pin
      on pin.project_value_id = value.id
     and pin.binding_id = b.id
     and pin.definition_id = b.definition_id
     and pin.organization_id = b.organization_id
     and pin.project_id = b.project_id
     and pin.source_occurrence_id = b.source_occurrence_id
    inner join parameter_catalog.project_parameter_source_occurrences occurrence
      on occurrence.id = pin.source_occurrence_id
     and occurrence.organization_id = b.organization_id
     and occurrence.project_id = b.project_id
    inner join parameter_catalog.parameter_definitions definition
      on definition.id = b.definition_id
    inner join parameter_catalog.definition_revisions revision
      on revision.id = b.effective_revision_id
     and revision.definition_id = b.definition_id
    left join parameter_catalog.registration_effective_module placement
      on placement.registration_id = b.registration_id
     and placement.organization_id = b.organization_id
    inner join project_parameter_files file
      on file.id = pin.file_id
     and file.organization_id = b.organization_id
     and file.project_id = b.project_id
     and file.config_set_id = occurrence.config_set_id
    left join dts_config_revision_members member
      on member.config_revision_id = pin.config_revision_id
     and member.file_id = pin.file_id
     and member.file_version_id = pin.file_version_id
    left join dts_occurrence_effects effect
      on effect.config_revision_id = pin.config_revision_id
     and effect.property_occurrence_id = (pin.locator->>'propertyOccurrenceId')
     and effect.effect_kind in ('set', 'override')
    left join dts_logical_node_revisions logical
      on logical.id = effect.logical_node_revision_id
     and logical.config_revision_id = pin.config_revision_id
     and logical.logical_node_id = b.logical_node_id
    where ${conditions.join(" and ")}
    order by b.project_id, definition.property_key, b.id
    `,
    values,
  );

  const allowedRisks = input.risks?.length ? new Set(input.risks) : null;
  return result.rows.flatMap((row) => {
    if (allowedRisks && (row.risk === null || !allowedRisks.has(row.risk))) return [];
    if (!row.source_name) {
      throw new ApiError("CONFLICT", "Canonical source member has no immutable logical name.", {
        sourceBindingId: row.source_binding_id,
        sourceProjectValueId: row.current_value_id,
      });
    }
    return [{
      sourceProjectId: row.source_project_id,
      sourceBindingId: row.source_binding_id,
      currentValueId: row.current_value_id,
      definitionId: row.definition_id,
      effectiveRevisionId: row.effective_revision_id,
      propertyKey: row.property_key,
      displayName: row.display_name,
      moduleId: row.module_id,
      logicalNodeId: row.logical_node_id,
      risk: row.risk,
      payload: { kind: row.value_kind, value: row.value } as ProjectValuePayload,
      sourceConfigSetId: row.source_config_set_id,
      sourceConfigRevisionId: row.source_config_revision_id,
      sourceOccurrenceId: row.source_occurrence_id,
      sourceFormat: row.source_format,
      sourceName: row.source_name,
      sourceLocatorLabel: row.source_locator_label,
    }];
  });
}

export async function findCatalogBindingRow(
  db: Queryable,
  input: { organizationId: string; projectId: string; bindingId: string },
): Promise<CatalogBindingRow | null> {
  const result = await db.query<CatalogBindingRow>(
    `
    select id, organization_id, catalog_release_id, project_id, logical_node_id,
           registration_id, subject_id, definition_id, effective_revision_id, current_value_id
      from parameter_catalog.current_project_parameter_bindings binding
     where organization_id = $1
       and project_id = $2
       and id = $3
       and ${currentManagedSourceBindingPredicate("binding")}
     limit 1
    `,
    [input.organizationId, input.projectId, input.bindingId],
  );
  if (!result.rows[0] && await hasDeletedCurrentValue(db, input)) {
    throw new ApiError("CONFLICT", "Deleted values cannot be edited or re-imported.", { reason: "deleted-value-is-terminal" });
  }
  return result.rows[0] ?? null;
}

const toBinding = (row: CatalogBindingRow, snapshot: CatalogSnapshot): Binding => ({
  id: ParameterBindingId(row.id),
  organizationId: row.organization_id,
  projectId: row.project_id,
  logicalNodeId: row.logical_node_id,
  registrationId: SubjectRegistrationId(row.registration_id),
  subjectId: row.subject_id as Binding["subjectId"],
  definitionId: ParameterDefinitionId(row.definition_id),
  effectiveRevisionId: row.effective_revision_id as Binding["effectiveRevisionId"],
  catalogRelease: snapshot.release,
  currentValueId: row.current_value_id as Binding["currentValueId"],
});

export async function saveCanonicalProjectValue(
  pool: pg.Pool,
  input: {
    organizationId: string;
    projectId: string;
    bindingId: string;
    configRevisionId: string;
    targetValue: DtsValue;
  },
  session: pg.Pool | ValueClient = pool,
): Promise<{
  bindingId: string;
  definitionId: string;
  currentValueId: string;
  propertyKey: string;
  rawText: string;
}> {
  const row = await findCatalogBindingRow(
    {
      query: async <Row>(text: string, values?: unknown[]) => {
        const result = await pool.query(text, values);
        return { rows: result.rows as Row[], rowCount: result.rowCount };
      },
    },
    input,
  );
  if (!row) {
    throw new ApiError("NOT_FOUND", "Project parameter binding was not found for this project.", {
      projectId: input.projectId,
      bindingId: input.bindingId,
    });
  }
  const kernel = createCatalogKernel(pool);
  const pin = await kernel.resolveCatalogReleasePin(CatalogReleaseId(row.catalog_release_id));
  if (!pin.ok) {
    throw new ApiError("CONFLICT", "Configured Catalog release is unavailable.", {
      reason: pin.error.kind,
    });
  }
  const loaded = await kernel.loadPinnedCatalog(pin.value);
  if (!loaded.ok) {
    throw new ApiError("CONFLICT", "Configured Catalog snapshot is unavailable.", {
      reason: loaded.error.kind,
    });
  }
  const snapshot = loaded.value;
  const binding = toBinding(row, snapshot);
  const definition = snapshot.getDefinitionById(binding.definitionId);
  if (definition.status !== "found" && definition.status !== "retired") {
    throw new ApiError("CONFLICT", "Configured Definition is unavailable.", {
      reason: definition.status,
    });
  }
  const current = await pool.query<{ source_ref: string; source_raw_text: string | null }>(
    `
    select value.source_ref, property.raw_text as source_raw_text
      from parameter_catalog.${VALUES_RELATION} value
      left join parameter_catalog.project_value_source_pins pin
        on pin.project_value_id = value.id and pin.binding_id = value.binding_id
       and pin.definition_id = value.definition_id and pin.config_revision_id = value.config_revision_id
       and pin.organization_id = $3 and pin.project_id = $4 and pin.config_revision_id = $2
      left join dts_property_occurrences property
        on property.id = pin.property_occurrence_id and property.file_version_id = pin.file_version_id
     where value.id = $1
     limit 1
    `,
    [row.current_value_id, input.configRevisionId, input.organizationId, input.projectId],
  );
  const sourceRef = current.rows[0]?.source_ref;
  if (!sourceRef || sourceRef === "canonical-binding-identity") {
    throw new ApiError("CONFLICT", "Project value is missing an actual config-set source.", {
      bindingId: input.bindingId,
    });
  }
  const write = asWriteClient(session);
  const source = await resolveConfigRevisionForSource(write, {
    organizationId: input.organizationId,
    projectId: input.projectId,
    sourceRef,
    configRevisionId: input.configRevisionId,
  });
  const payload = dtsValueToPayload(input.targetValue);
  const written = await writebackProtectedReference(session, {
    snapshot,
    binding,
    definitionRevisionId: binding.effectiveRevisionId,
    source: { sourceRef, configRevisionId: source.configRevisionId },
    payload,
    expectedTip: binding.currentValueId,
  });
  if (!written.ok) {
    const status =
      written.error.reason === "missing-binding" ? "NOT_FOUND" : "CONFLICT";
    throw new ApiError(status, "Published definition value could not be saved.", {
      reason: written.error.reason,
      bindingId: input.bindingId,
    });
  }
  return {
    bindingId: written.value.pin.bindingId,
    definitionId: written.value.pin.definitionId,
    currentValueId: written.value.currentTip,
    propertyKey: definition.definition.propertyKey,
    rawText: payloadToBindingView(payload, "dts", current.rows[0]?.source_raw_text).rawValue,
  };
}

type CatalogBindingListInput = {
  projectId: string;
  bindingId?: string;
  revisionId?: string;
  limit?: number;
  moduleIds?: readonly string[];
  module?: string;
  q?: string;
};

async function hydrateCatalogBindingRows(
  pool: CatalogReadTransaction,
  candidates: CatalogBindingRow[],
  snapshots: Map<string, CatalogSnapshot>,
  term?: string,
): Promise<ProjectProtectedParameter[]> {
  const kernel = createCatalogKernel(pool);
  const items: ProjectProtectedParameter[] = [];
  const currentValues = await readListedCurrentValues(pool, candidates.map(row => row.current_value_id));
  for (const row of candidates) {
    let snapshot = snapshots.get(row.catalog_release_id);
    if (!snapshot) {
      const pin = await kernel.resolveCatalogReleasePin(CatalogReleaseId(row.catalog_release_id));
      if (!pin.ok) throw new ApiError("CONFLICT", "Configured Catalog release is unavailable.", { reason: pin.error.kind });
      const loaded = await kernel.loadPinnedCatalog(pin.value);
      if (!loaded.ok) throw new ApiError("CONFLICT", "Configured Catalog snapshot is unavailable.", { reason: loaded.error.kind });
      snapshot = loaded.value;
      snapshots.set(row.catalog_release_id, snapshot);
    }
    const binding = toBinding(row, snapshot);
    const definition = snapshot.getDefinitionById(binding.definitionId);
    const revision = snapshot.getDefinitionRevision({ definitionId: binding.definitionId, revisionId: binding.effectiveRevisionId });
    if ((definition.status !== "found" && definition.status !== "retired") || revision.status !== "found") {
      throw new ApiError("CONFLICT", "Configured Definition revision is unavailable.", { reason: "revision-disagreement" });
    }
    const content = revision.revision.content;
    if (term && ![definition.definition.propertyKey, content.displayName,
      content.description.kind === "present" ? content.description.value : null,
      content.documentation.kind === "present" ? content.documentation.value : null,
    ].some((text) => text?.toLowerCase().includes(term))) continue;
    const read = readListedProtectedReference({ snapshot, binding, definitionRevisionId: binding.effectiveRevisionId }, currentValues);
    if (!read.ok) throw new ApiError("CONFLICT", "Configured parameter cannot be read at its exact pin.", { reason: read.error.reason });
    items.push({ pin: read.value, propertyKey: definition.definition.propertyKey, revision: revision.revision });
  }
  return items;
}

// The value owner may later advance the binding contract while retaining the same
// value ID. Only the event that assigned this value proves its Catalog release.
const assignedValueReleaseIds = `array(select distinct event.catalog_release_id
  from parameter_catalog.binding_history_events event where event.binding_id=value.binding_id
    and event.new_current_value_id=value.id and event.old_current_value_id is distinct from value.id
    and event.new_effective_revision_id=value.definition_revision_id)`;

type ManagedRevision = NonNullable<Awaited<ReturnType<typeof getManagedTopologyRevision>>>;
type ManagedSelection = {
  configSetId: string; revision: ManagedRevision; properties: ManagedTopologyProperty[];
  currentCatalog: CatalogSnapshot | null;
};

async function readRevisionCatalogParameters(
  pool: CatalogReadTransaction, auth: AuthContext, input: CatalogBindingListInput & { revisionId: string },
  page?: ManagedSelection,
): Promise<ProjectProtectedParameter[]> {
  if (!auth.user.isActive || !canViewParameters(auth)) throw new ApiError("FORBIDDEN", "Project parameter scope is required.");
  const organizationId = parameterOrganizationId(auth);
  const configSetId = page?.configSetId ?? (await pool.query<{ config_set_id: string }>(
    "select config_set_id from public.dts_config_revisions where organization_id=$1 and project_id=$2 and id=$3",
    [organizationId, input.projectId, input.revisionId],
  )).rows[0]?.config_set_id;
  if (!configSetId) return [];
  const scope = { organizationId, projectId: input.projectId, configSetId, revisionId: input.revisionId };
  const revision = page?.revision ?? await getManagedTopologyRevision(pool, scope);
  if (!revision) return [];
  const properties = page?.properties ?? await readManagedTopologyProperties(pool, { ...scope, current: revision.current, enablementSourceBase: revision.enablementSourceBase });
  // DTS IDs are already proven at their winning declarations. JSON uses its separate
  // current, same-set value policy, including the unmaterialized draft fallback.
  const candidates = await pool.query<CatalogBindingRow & { release_ids: string[] }>(`
    with selected_pins as materialized (
      select format,binding_id,definition_id,organization_id,project_id,source_occurrence_id,project_value_id,config_revision_id
        from parameter_catalog.project_value_source_pins
       where organization_id=$1 and project_id=$2 and id=any($4::text[])
      union all
      select pin.format,pin.binding_id,pin.definition_id,pin.organization_id,pin.project_id,
             pin.source_occurrence_id,pin.project_value_id,pin.config_revision_id
        from parameter_catalog.project_value_source_pins pin
        join parameter_catalog.current_project_parameter_bindings b on b.id=pin.binding_id and b.current_value_id=pin.project_value_id
        join public.dts_config_revisions pinned on pinned.id=pin.config_revision_id and pinned.config_set_id=$5
        where $11::boolean and pin.organization_id=$1 and pin.project_id=$2 and pin.format='json'
          and ${currentManagedSourceBindingPredicate("b", 1)}
          and (pin.config_revision_id=$3 or ($6::boolean and not exists (
            select 1 from parameter_catalog.project_value_source_pins other where other.config_revision_id=$3)))
    )
    select b.id,b.organization_id,b.project_id,b.logical_node_id,b.registration_id,b.subject_id,b.definition_id,
           value.definition_revision_id as effective_revision_id,value.id as current_value_id,
           case when ($10::boolean or pin.format='json') and value.id=b.current_value_id
                     and value.definition_revision_id=b.effective_revision_id then array[b.catalog_release_id] else
             ${assignedValueReleaseIds} end as release_ids
      from selected_pins pin
      join parameter_catalog.project_parameter_bindings b on b.id=pin.binding_id and b.definition_id=pin.definition_id
        and b.organization_id=pin.organization_id and b.project_id=pin.project_id and b.source_occurrence_id=pin.source_occurrence_id
      join parameter_catalog.project_parameter_values value on value.id=pin.project_value_id and value.binding_id=b.id
        and value.definition_id=b.definition_id and value.config_revision_id=pin.config_revision_id and value.value_state='present'
      left join parameter_catalog.registration_effective_module placement on placement.organization_id=b.organization_id and placement.registration_id=b.registration_id
      left join public.parameter_modules module on module.organization_id=b.organization_id and module.id=placement.module_id
      where value.source_ref <> 'canonical-binding-identity' and ($7::text is null or b.id=$7)
        and ($8::text[] is null or placement.module_id=any($8::text[])) and ($9::text is null or module.name=$9)
      order by b.id`, [organizationId, input.projectId, input.revisionId, properties.map(property => property.pinId),
        configSetId, revision.status === "draft", input.bindingId ?? null, input.moduleIds ?? null, input.module ?? null,
        revision.current, page === undefined]);
  const bindings = candidates.rows.map(row => {
    if (row.release_ids.length !== 1) throw new ApiError("CONFLICT", "Selected value has no unambiguous historical Catalog release.");
    return { ...row, catalog_release_id: row.release_ids[0] };
  });
  // The current projection includes the same immutable revision history as a
  // pinned projection of that release. Older releases still use exact pins.
  const snapshots = new Map<string, CatalogSnapshot>();
  if (page?.currentCatalog) snapshots.set(page.currentCatalog.release.id, page.currentCatalog);
  const rows = await hydrateCatalogBindingRows(pool, bindings, snapshots, input.q?.toLowerCase());
  return input.limit === undefined ? rows : rows.slice(0, input.limit);
}

async function readBoundedCatalogParameters(
  pool: CatalogReadTransaction,
  auth: AuthContext,
  input: CatalogBindingListInput & { limit: number },
): Promise<ProjectProtectedParameter[]> {
  if (!auth.user.isActive || !canViewParameters(auth)) {
    throw new ApiError("FORBIDDEN", "Project parameter scope is required.");
  }
  const project = await pool.query("select 1 from public.projects where id = $1 and organization_id = $2", [
    input.projectId, parameterOrganizationId(auth),
  ]);
  if (project.rowCount !== 1) throw new ApiError("NOT_FOUND", "Project was not found.");
  if (input.moduleIds?.length === 0) return [];
  const snapshots = new Map<string, CatalogSnapshot>();
  const items: ProjectProtectedParameter[] = [];
  const term = input.q?.toLowerCase();
  let afterId = "";
  while (items.length < input.limit) {
    const candidates = await pool.query<CatalogBindingRow>(
      `select b.id, b.organization_id, b.catalog_release_id, b.project_id, b.logical_node_id,
              b.registration_id, b.subject_id, b.definition_id, b.effective_revision_id, b.current_value_id
       from parameter_catalog.current_project_parameter_bindings b
       join parameter_catalog.project_parameter_values value on value.id = b.current_value_id and value.binding_id = b.id
       left join parameter_catalog.registration_effective_module placement
         on placement.registration_id = b.registration_id and placement.organization_id = b.organization_id
       left join public.parameter_modules module on module.id = placement.module_id and module.organization_id = b.organization_id
       where b.organization_id = $1 and b.project_id = $2 and b.id > $3
         and ${currentManagedSourceBindingPredicate("b", 1)}
         and value.source_ref <> 'canonical-binding-identity'
         and ($5::text[] is null or placement.module_id = any($5::text[]))
         and ($6::text is null or module.name = $6)
         and ($7::text is null or b.id = $7)
       order by b.id limit $4`,
      [parameterOrganizationId(auth), input.projectId, afterId, input.limit - items.length, input.moduleIds ?? null, input.module ?? null, input.bindingId ?? null],
    );
    if (candidates.rows.length === 0) break;
    afterId = candidates.rows[candidates.rows.length - 1].id;
    items.push(...await hydrateCatalogBindingRows(pool, candidates.rows, snapshots, term));
  }
  return items;
}

export async function listCatalogBindingRowsForProject(
  db: Database,
  auth: AuthContext,
  input: CatalogBindingListInput,
): Promise<CatalogBindingView[]> {
  const pool = getRootPostgresPool(db);
  if (!pool) return [];
  return withBindingSnapshot(pool, tx => listCatalogBindingRowsInSnapshot(tx, auth, input));
}

export async function withBindingSnapshot<T>(pool: pg.Pool, read: (tx: CatalogReadTransaction) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let destroy = false;
  try {
    await client.query("begin isolation level repeatable read read only");
    await disableBindingReadJit(client);
    const rows = await read(catalogReadTransaction(client, pool));
    await client.query("commit");
    return rows;
  } catch (error) {
    try { await client.query("rollback"); } catch { destroy = true; }
    throw error;
  } finally {
    client.release(destroy);
  }
}

/** Tree, admitted pins and values must be resolved in a single database snapshot. */
export async function readManagedPage<T>(
  db: Database,
  auth: AuthContext,
  input: { projectId: string; configSetId: string; revisionId: string | null; offset: number; limit: number },
  project: (tx: CatalogReadTransaction, page: {
    revision: ManagedRevision;
    total: number; properties: ManagedTopologyProperty[]; bindings: CatalogBindingView[];
  }) => Promise<T>,
) {
  if (!auth.user.isActive || !canViewParameters(auth)) throw new ApiError("FORBIDDEN", "Project parameter scope is required.");
  const pool = getRootPostgresPool(db);
  if (!pool) throw new ApiError("INTERNAL_ERROR", "A database pool is required for managed pages.");
  // Only a pool-owned, committed read can populate the kernel's single-flight
  // cache. Recheck the release, role and owner epoch in our own snapshot below.
  await readBindingCatalog(pool);
  return withBindingSnapshot(pool, async tx => {
    const scope = { organizationId: parameterOrganizationId(auth), projectId: input.projectId, configSetId: input.configSetId };
    const revision = await getManagedTopologyRevision(tx, { ...scope, revisionId: input.revisionId });
    if (!revision) throw new ApiError("NOT_FOUND", "Config revision was not found.");
    const { total, properties } = await readManagedPropertyPage(tx, {
      ...scope, revisionId: revision.id, current: revision.current, enablementSourceBase: revision.enablementSourceBase,
    }, input.limit, input.offset);
    const bindings = properties.length ? await listCatalogBindingRowsInSnapshot(tx, auth, {
      projectId: input.projectId, revisionId: revision.id,
    }, { configSetId: input.configSetId, revision, properties, currentCatalog: await readBindingCatalog(tx) }) : [];
    if (bindings.length !== properties.length || bindings.some((row, i) => row.id !== properties[i]?.bindingId)) {
      throw new ApiError("CONFLICT", "The selected page does not match its managed sources.");
    }
    return project(tx, { revision, total, properties, bindings });
  });
}

export async function readBindingCatalog(pool: CatalogReadTransaction | pg.Pool) {
  const pointer = await readCurrentCatalogPointer(pool);
  const current = pointer.kind === "installed"
    ? await createCatalogKernel(pool).loadCurrentCatalog(pinOf(pointer.current.id, pointer.current.digest))
    : null;
  return current?.ok ? current.value : null;
}

export async function listCatalogBindingRowsInSnapshot(
  pool: CatalogReadTransaction,
  auth: AuthContext,
  input: CatalogBindingListInput,
  page?: ManagedSelection,
): Promise<CatalogBindingView[]> {
  const protectedRows = input.revisionId
    ? await readRevisionCatalogParameters(pool, auth, { ...input, revisionId: input.revisionId }, page)
    : input.limit === undefined
      ? await readProjectProtectedParameters(pool, { invocation: parameterInvocation(auth) ?? createUserInvocation(auth), projectId: input.projectId })
      : await readBoundedCatalogParameters(pool, auth, { ...input, limit: input.limit });
  const rows = protectedRows.filter(row => row.pin.source.sourceRef !== "canonical-binding-identity");
  if (rows.length === 0) return [];
  const currentCatalog = page ? page.currentCatalog : await readBindingCatalog(pool);
  // Each selected value already passed admission in this transaction. Live reads
  // must still agree with the binding's current pointers. A historical read
  // follows the selected immutable pin even after a later value is approved.
  const locator = await pool.query<{
      binding_id: string;
      node_locator: string | null;
      instance_name: string | null;
      module_id: string | null;
      module_name: string | null;
      source_format: "dts" | "json" | null;
      source_raw_text: string | null;
      source_file_id: string | null;
      source_node_path: string | null;
      source_occurrence_id: string | null;
      file_version_id: string | null;
      property_name: string | null;
      start_offset: number | null;
      end_offset: number | null;
    }>(
      `
      with module_placement as materialized (
        select placement.registration_id, placement.module_id, module.name as module_name
        from parameter_catalog.registration_effective_module placement
        left join public.parameter_modules module
          on module.id = placement.module_id and module.organization_id = placement.organization_id
        where placement.organization_id = $6 and placement.registration_id = any($8::text[])
      ), locator as materialized (
      select
        b.id,
        coalesce(lnr.node_locator, source_pin.locator->>'pointer') as node_locator,
        case
          when lnr.unit_address is not null then lnr.name || '@' || lnr.unit_address
          else lnr.name
        end as instance_name,
        placement.module_id,
        placement.module_name,
        source_pin.format as source_format,
        source_property.raw_text as source_raw_text,
        source_node.node_path as occurrence_path,
        source_pin.file_id as source_file_id,
        source_occurrence.root_pointer,
        source_pin.file_version_id,
        source_property.property_name,
        source_property.start_offset,
        source_property.end_offset,
        lnr.config_revision_id,
        source_pin.source_occurrence_id
      from parameter_catalog.project_parameter_bindings b
      join unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[])
        selected(binding_id, current_value_id, effective_revision_id, catalog_release_id, config_revision_id)
        on b.id = selected.binding_id
       and ($9::text is not null or (b.current_value_id = selected.current_value_id
            and b.effective_revision_id = selected.effective_revision_id and b.catalog_release_id = selected.catalog_release_id))
      left join parameter_catalog.project_value_source_pins source_pin
        on source_pin.project_value_id = selected.current_value_id
       and source_pin.binding_id = b.id
       and source_pin.definition_id = b.definition_id
       and source_pin.organization_id = b.organization_id
       and source_pin.project_id = b.project_id
       and source_pin.source_occurrence_id = b.source_occurrence_id
       and source_pin.config_revision_id = selected.config_revision_id
      left join parameter_catalog.project_parameter_source_occurrences source_occurrence
        on source_occurrence.id = source_pin.source_occurrence_id
       and source_occurrence.organization_id = b.organization_id
       and source_occurrence.project_id = b.project_id
      and (source_occurrence.file_id = source_pin.file_id
        or parameter_catalog.source_origin_matches(source_pin.binding_id,source_pin.source_occurrence_id,source_pin.file_id))
      left join dts_property_occurrences source_property
        on source_property.id = source_pin.property_occurrence_id
       and source_property.file_version_id = source_pin.file_version_id
      left join public.dts_node_occurrences source_node
        on source_node.id=source_property.node_occurrence_id and source_node.file_version_id=source_pin.file_version_id
       and source_node.config_revision_id=source_pin.config_revision_id
      left join dts_logical_node_revisions lnr
        on lnr.logical_node_id = b.logical_node_id
       and lnr.config_revision_id = coalesce($9::text, source_pin.config_revision_id)
      left join module_placement placement on placement.registration_id = b.registration_id
      where b.organization_id = $6 and b.project_id = $7
      )
      select distinct on (b.id)
        b.id as binding_id, b.node_locator, b.instance_name, b.module_id, b.module_name,
        b.source_format, b.source_raw_text, b.source_file_id, b.source_occurrence_id,
        b.file_version_id, b.property_name, b.start_offset, b.end_offset,
        coalesce(b.occurrence_path, b.root_pointer) as source_node_path
      from locator b
      order by b.id, b.config_revision_id desc nulls last
      `,
      [rows.map((row) => row.pin.bindingId), rows.map((row) => row.pin.currentValueId),
        rows.map((row) => row.pin.definitionRevisionId), rows.map((row) => row.pin.catalogRelease.id),
        rows.map((row) => row.pin.source.configRevisionId),
        parameterOrganizationId(auth), input.projectId, [...new Set(rows.map((row) => row.pin.registrationId))], input.revisionId ?? null],
    );
  const locators = new Map(locator.rows.map((row) => [row.binding_id, row]));
  // Keep the same repeatable-read snapshot. A fresh import can lack planner
  // statistics. Scan each selected file's structure once, not once per binding.
  const spans = new Map<string, string[]>();
  const versions = new Set<string>();
  for (const loc of locators.values()) {
    if (!loc.file_version_id || loc.property_name === null || loc.start_offset === null || loc.end_offset === null) continue;
    versions.add(loc.file_version_id);
    const key = JSON.stringify([loc.file_version_id, loc.property_name, loc.start_offset, loc.end_offset]);
    const ids = spans.get(key);
    if (ids) ids.push(loc.binding_id);
    else spans.set(key, [loc.binding_id]);
  }
  if (versions.size) {
    const paths = await pool.query<{
      file_version_id: string; name: string; start_offset: number; end_offset: number; node_path: string;
    }>(`select node.file_version_id, property.name, property.start_offset, property.end_offset, node.node_path
        from public.dts_nodes node join public.dts_properties property on property.node_id = node.id
        where node.file_version_id = any($1::text[]) and property.start_offset is not null and property.end_offset is not null
          and property.name = any($2::text[])
          and ($3::integer[] is null or property.start_offset = any($3::integer[]))`,
      [[...versions], [...new Set(locator.rows.map(row => row.property_name).filter(name => name !== null))],
        page ? locator.rows.map(row => row.start_offset) : null]);
    for (const path of paths.rows) {
      const key = JSON.stringify([path.file_version_id, path.name, path.start_offset, path.end_offset]);
      for (const id of spans.get(key) ?? []) locators.get(id)!.source_node_path = path.node_path;
    }
  }
  const items: CatalogBindingView[] = [];
  for (const row of rows) {
    const loc = locators.get(row.pin.bindingId);
    if (!loc?.source_format) throw new ApiError("CONFLICT", "Canonical read requires an exact owned source pin.");
    const view = payloadToBindingView(row.pin.payload, loc.source_format, loc.source_raw_text);
    const currentDefinition = currentCatalog?.getDefinitionById(row.pin.definitionId);
    items.push({
      id: row.pin.bindingId,
      parameterSpecId: row.pin.definitionId,
      parameterSpecVersionId: row.pin.definitionRevisionId,
      definitionId: row.pin.definitionId,
      effectiveRevisionId: row.pin.definitionRevisionId,
      currentValueId: row.pin.currentValueId,
      projectId: row.pin.projectId,
      sourceFileId: loc.source_file_id,
      sourceNodePath: loc.source_node_path,
      sourceOccurrenceId: loc.source_occurrence_id,
      propertyKey: row.propertyKey,
      driverModule: loc?.module_name ?? null,
      logicalNodeId: row.pin.logicalNodeId,
      instanceName: loc?.instance_name ?? null,
      locator: loc?.node_locator ?? null,
      typedValue: view.typedValue,
      rawValue: view.rawValue,
      schemaState: "valid",
      policyState: "not_applicable",
      moduleId: loc?.module_id ?? "",
      displayName: row.revision.content.displayName,
      currentDisplayName: currentDefinition?.status === "found" || currentDefinition?.status === "retired"
        ? currentDefinition.definition.selectedRevision.content.displayName
        : null,
      description: row.revision.content.description.kind === "present"
        ? row.revision.content.description.value
        : null,
      documentation: row.revision.content.documentation.kind === "present"
        ? row.revision.content.documentation.value
        : null,
    });
  }
  return items;
}

export type CatalogImportCandidate = {
  id: string;
  name: string;
  description: string;
  explanation: string;
  configFormat: string;
  module: string;
  range: string;
  unit: string;
  risk: "Low";
  projectParameterValueId: string;
  currentValue: string;
  currentPayload?: ProjectValuePayload;
  baseCurrentValueId?: string;
  baseRevisionId?: string;
};

export function canonicalImportValueUnchanged(candidate: CatalogImportCandidate, sourceText: string): boolean {
  if (!candidate.currentPayload) return false;
  try {
    const proposed = candidate.configFormat === "JSON"
      ? { kind: "json",value: parseJsonSource(sourceText) }
      : dtsValueToPayload(importTextToDtsValue(candidate.name,sourceText));
    return serializeContract(proposed as ContractJsonValue) === serializeContract(candidate.currentPayload as ContractJsonValue);
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof ApiError) return false;
    throw error;
  }
}

export function matchCatalogImportRow(
  source: { id?: string; name: string },
  candidates: readonly CatalogImportCandidate[],
): CatalogImportCandidate | null {
  if (source.id) {
    const byBinding = candidates.filter((row) => row.projectParameterValueId === source.id);
    if (byBinding.length === 1) return byBinding[0]!;
    if (byBinding.length > 1) {
      throw new ApiError("CONFLICT", "Published import identity matches more than one project value.", {
        identity: source.id
      });
    }
    const byDefinition = candidates.filter((row) => row.id === source.id);
    if (byDefinition.length === 1) return byDefinition[0]!;
    if (byDefinition.length > 1) {
      throw new ApiError("CONFLICT", "Published definition is bound more than once in this project.", {
        definitionId: source.id
      });
    }
    throw new ApiError("NOT_FOUND", "Published import identity was not found in this project.", {
      identity: source.id
    });
  }
  return null;
}

export function parseConfigSetSourceRef(sourceRef: string): string | null {
  const prefix = "config-set:";
  if (!sourceRef.startsWith(prefix)) return null;
  const id = sourceRef.slice(prefix.length).trim();
  return id.length > 0 ? id : null;
}

/**
 * The config set a project value belongs to, from either source-ref shape:
 * the opaque `config-set:<id>` write, or a `.dts` file location (resolved
 * through the project file the occurrence came from).
 */
async function resolveConfigSetIdForSource(
  session: ValueClient,
  input: { organizationId: string; projectId: string; sourceRef: string },
): Promise<string | null> {
  const fromRef = parseConfigSetSourceRef(input.sourceRef);
  if (fromRef) return fromRef;
  if (!isDtsSourceRef(input.sourceRef)) return null;
  const fileName = sourcePathOf(input.sourceRef).trim();
  if (fileName.length === 0) return null;
  const found = await session.query<{ config_set_id: string | null }>(
    `
    select config_set_id
      from project_parameter_files
     where organization_id = $1
       and project_id = $2
       and file_name = $3
       and format = 'dts'
       and enabled = true
     order by updated_at desc
     limit 1
    `,
    [input.organizationId, input.projectId, fileName],
  );
  return found.rows[0]?.config_set_id ?? null;
}

export async function resolveConfigRevisionForSource(
  session: ValueClient,
  input: {
    organizationId: string;
    projectId: string;
    sourceRef: string;
    configRevisionId: string;
  },
): Promise<{ configSetId: string; configRevisionId: string }> {
  const configSetId = await resolveConfigSetIdForSource(session, input);
  if (!configSetId) {
    throw new ApiError("CONFLICT", "Project value is missing an actual config-set source.", {
      sourceRef: input.sourceRef
    });
  }
  const found = await session.query<{
    id: string;
    organization_id: string;
    project_id: string;
    config_set_id: string;
  }>(
    `
    select id, organization_id, project_id, config_set_id
      from dts_config_revisions
     where id = $1
     limit 1
    `,
    [input.configRevisionId],
  );
  const revision = found.rows[0];
  if (!revision) {
    throw new ApiError("NOT_FOUND", "Config revision was not found.", {
      configRevisionId: input.configRevisionId
    });
  }
  if (
    revision.organization_id !== input.organizationId ||
    revision.project_id !== input.projectId ||
    revision.config_set_id !== configSetId
  ) {
    throw new ApiError("CONFLICT", "Config revision does not belong to the project value source.", {
      configRevisionId: input.configRevisionId,
      sourceRef: input.sourceRef
    });
  }
  return { configSetId, configRevisionId: revision.id };
}

export async function listCatalogBindingsForImport(
  db: Queryable,
  query: { organizationId: string; projectId: string; names: string[]; definitionIds: string[] },
): Promise<CatalogImportCandidate[]> {
  const result = await db.query<{
    id: string;
    name: string;
    current_value: string | null;
    binding_id: string;
    current_value_id: string;
    config_revision_id: string;
    source_format: string;
    value_kind: ProjectValuePayload["kind"];
    value: unknown;
  }>(
    `
    select
      b.definition_id as id,
      d.property_key as name,
      b.id as binding_id,
      b.current_value_id,v.config_revision_id,pin.format as source_format,v.value_kind,v.value,
      case
        when v.value_kind = 'number' then trim(both '"' from v.value::text)
        when v.value_kind = 'string' then trim(both '"' from v.value::text)
        else coalesce(v.value::text, '')
      end as current_value
    from parameter_catalog.current_project_parameter_bindings b
    join parameter_catalog.parameter_definitions d on d.id = b.definition_id
    join parameter_catalog.${VALUES_RELATION} v on v.id = b.current_value_id
    join parameter_catalog.project_value_source_pins pin on pin.project_value_id=v.id and pin.binding_id=b.id
    where b.organization_id = $1
      and b.project_id = $2
      and ${currentManagedSourceBindingPredicate("b", 1)}
      and v.source_ref <> 'canonical-binding-identity'
      and (
        d.property_key = any($3::text[])
        or b.definition_id = any($4::text[])
        or b.id = any($4::text[])
      )
    order by d.property_key asc, b.id asc
    `,
    [query.organizationId, query.projectId, query.names, query.definitionIds],
  );
  return result.rows.map((row) => ({
    id: row.id,
    name: row.name,
    description: "",
    explanation: "",
    configFormat: row.source_format.toUpperCase(),
    module: "",
    range: "",
    unit: "",
    risk: "Low",
    projectParameterValueId: row.binding_id,
    currentValue: row.current_value ?? "",
    currentPayload: { kind: row.value_kind,value: row.value } as ProjectValuePayload,
    baseCurrentValueId: row.current_value_id,
    baseRevisionId: row.config_revision_id,
  }));
}

export type CanonicalBindingChangeHistoryEntry = {
  id: string;
  bindingId: string;
  definitionId: string;
  oldDefinitionRevisionId: string | null;
  newDefinitionRevisionId: string | null;
  oldCurrentValueId: string | null;
  newCurrentValueId: string | null;
  reason: string;
  successAuditRef: string;
  catalogReleaseId: string;
  createdAt: string;
  valueState: "present" | "deleted" | null;
};

/**
 * Canonical binding change history (Issue #849: "history ... uses exact canonical
 * source/value revisions").
 *
 * `parameter_catalog.binding_history_events` is written by the canonical value owner
 * on every committed tip/revision change, including the reviewed apply path. Before
 * this reader it had no read surface at all. Entries expose only canonical ids,
 * revisions, the recorded reason and the success audit reference — never archived
 * legacy payloads.
 */
export async function readCanonicalBindingChangeHistory(
  pool: pg.Pool,
  input: {
    organizationId: string;
    projectId: string;
    bindingId: string;
    limit?: number;
  },
): Promise<CanonicalBindingChangeHistoryEntry[] | null> {
  const binding = await pool.query<{ id: string; definition_id: string }>(
    `
    select id, definition_id
      from parameter_catalog.project_parameter_bindings
     where organization_id = $1
       and project_id = $2
       and id = $3
     limit 1
    `,
    [input.organizationId, input.projectId, input.bindingId],
  );
  const row = binding.rows[0];
  if (!row) return null;

  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
  const events = await pool.query<{
    id: string;
    binding_id: string;
    definition_id: string;
    old_effective_revision_id: string | null;
    new_effective_revision_id: string | null;
    old_current_value_id: string | null;
    new_current_value_id: string | null;
    value_state: "present" | "deleted" | null;
    reason: string;
    success_audit_ref: string;
    catalog_release_id: string;
    created_at: string;
  }>(
    `
    select event.id,
           event.binding_id,
           b.definition_id,
           event.old_effective_revision_id,
           event.new_effective_revision_id,
           event.old_current_value_id,
           event.new_current_value_id,
           new_value.value_state,
           event.reason,
           event.success_audit_ref,
           event.catalog_release_id,
           event.created_at
      from parameter_catalog.binding_history_events event
      join parameter_catalog.project_parameter_bindings b on b.id = event.binding_id
      left join parameter_catalog.project_parameter_values new_value on new_value.id = event.new_current_value_id
     where event.binding_id = $1
     order by event.created_at desc, event.id desc
     limit $2
    `,
    [input.bindingId, limit],
  );
  return events.rows.map((event) => ({
    id: event.id,
    bindingId: event.binding_id,
    definitionId: event.definition_id,
    oldDefinitionRevisionId: event.old_effective_revision_id,
    newDefinitionRevisionId: event.new_effective_revision_id,
    oldCurrentValueId: event.old_current_value_id,
    newCurrentValueId: event.new_current_value_id,
    reason: event.reason,
    successAuditRef: event.success_audit_ref,
    catalogReleaseId: event.catalog_release_id,
    createdAt: event.created_at,
    valueState: event.value_state,
  }));
}

export type CanonicalBindingExportFile = {
  name: string;
  format: "dts" | "json";
  versionNumber: number;
  content: string;
};

export type CanonicalBindingExport = {
  bindingId: string;
  projectId: string;
  definitionId: string;
  definitionRevisionId: string;
  catalogReleaseId: string;
  configRevisionId: string;
  currentValueId: string;
  configSetId: string;
  sourceRef: string;
  valueState: "present" | "deleted";
  files: CanonicalBindingExportFile[];
  manifest: CanonicalSourceManifest;
};

/**
 * Canonical export (Issue #849: "history, compare, baseline and export operations
 * use exact canonical source/value revisions").
 *
 * Returns the exact stored project-source bytes for the binding's pinned config
 * revision together with the canonical identity pins, so a reimport can be checked
 * against the same value/revision rather than against whatever is current later.
 * Archived legacy payloads are never returned.
 */
export async function exportCanonicalBindingSource(
  db: Database,
  objectStore: ObjectStore,
  auth: AuthContext,
  input: { projectId: string; bindingId: string; projectValueId?: string },
): Promise<CanonicalBindingExport | null> {
  if (!auth.user.isActive || !canViewParameters(auth)) throw new ApiError("FORBIDDEN", "Parameter view permission is required.");
  let binding = input.projectValueId ? null : await findCatalogBindingRow(db, {
    organizationId: parameterOrganizationId(auth),
    projectId: input.projectId,
    bindingId: input.bindingId,
  });
  if (!binding && input.projectValueId) {
    const historical = await db.query<CatalogBindingRow>(`select id,organization_id,catalog_release_id,project_id,logical_node_id,registration_id,subject_id,definition_id,effective_revision_id,current_value_id
      from parameter_catalog.project_parameter_bindings where organization_id=$1 and project_id=$2 and id=$3`,
      [parameterOrganizationId(auth),input.projectId,input.bindingId]);
    binding = historical.rows[0] ?? null;
  }
  if (!binding) return null;

  const valueId = input.projectValueId ?? binding.current_value_id;
  const current = await db.query<{ source_ref: string; config_revision_id: string; definition_id: string; definition_revision_id: string; value_state: "present" | "deleted"; release_ids: string[] }>(
    `
    select value.source_ref,value.config_revision_id,value.definition_id,value.definition_revision_id,value.value_state,
      ${assignedValueReleaseIds} as release_ids
      from parameter_catalog.project_parameter_values value
     where value.id=$1 and value.binding_id=$2
    `,
    [valueId,binding.id],
  );
  const value = current.rows[0];
  if (!value) throw new ApiError("NOT_FOUND", "Selected project value was not found for this Binding.");
  if (value.release_ids.length !== 1) throw new ApiError("CONFLICT", "Selected value has no unambiguous historical Catalog release.");
  const snapshot = await loadCanonicalSourceSnapshot(db, objectStore, {
    organizationId: parameterOrganizationId(auth),
    projectId: input.projectId,
    bindingId: binding.id,
    projectValueId: valueId,
  });

  return {
    bindingId: binding.id,
    projectId: binding.project_id,
    definitionId: value.definition_id,
    definitionRevisionId: value.definition_revision_id,
    catalogReleaseId: value.release_ids[0]!,
    configRevisionId: value.config_revision_id,
    currentValueId: valueId,
    configSetId: snapshot.manifest.configSetId,
    sourceRef: value.source_ref,
    valueState: value.value_state,
    files: snapshot.files,
    manifest: snapshot.manifest,
  };
}

/** An exported package is evidence only after comparison with its exact owned history. No current state is changed. */
export async function verifyCanonicalSourceReimport(
  db: Database, storage: ObjectStore, auth: AuthContext,
  input: { projectId: string; bindingId: string; source: { currentValueId: string } },
): Promise<CanonicalBindingExport> {
  const source = await exportCanonicalBindingSource(db,storage,auth,{ ...input,projectValueId: input.source.currentValueId });
  if (!source) throw new ApiError("NOT_FOUND", "Source Binding was not found.");
  if (serializeContract(source as unknown as ContractJsonValue) !== serializeContract(input.source as unknown as ContractJsonValue)) {
    throw new ApiError("CONFLICT", "Reimport package differs from its persisted owned source. Changed files require explicit source mapping or a reviewed edit.");
  }
  const manifest = source.manifest;
  const file = source.files[manifest.members.findIndex((member) => member.fileId === manifest.fileId)]!;
  if (source.manifest.locator.kind === "dts-delete" || source.manifest.locator.kind === "dts-source-absence") return source;
  if (source.manifest.locator.kind === "json-delete") {
    if (typeof source.manifest.locator.pointer !== "string" || typeof source.manifest.locator.rootPointer !== "string") throw new ApiError("CONFLICT", "Deleted JSON source has no exact absence proof.");
    const file = source.files[source.manifest.members.findIndex((member) => member.fileId === source.manifest.fileId)]!;
    proveJsonSourceMemberAbsent(file.content, source.manifest.locator.pointer, source.manifest.locator.rootPointer);
    return source;
  }
  let payload: ProjectValuePayload;
  if (manifest.format === "json") {
    if (typeof manifest.locator.pointer !== "string" || manifest.rootPointer === null) throw new ApiError("CONFLICT", "JSON source has no exact locator.");
    payload = { kind: "json",value: readJsonSourceValue(file.content,manifest.locator.pointer,manifest.rootPointer) as ContractJsonValue };
  } else {
    if (manifest.preprocessing) {
      if (!manifest.logicalNodeId || manifest.locator.kind !== "dts-property" || typeof manifest.locator.propertyOccurrenceId !== "string"
        || typeof manifest.locator.nodeOccurrenceId !== "string" || typeof manifest.locator.propertyName !== "string") throw new ApiError("CONFLICT", "Expanded DTS export has no exact source identity.");
      const { proveExactDtsProperty } = await import("../parameter-topology/sourcePropertyProof");
      payload = dtsValueToPayload((await proveExactDtsProperty(db, storage, { ...manifest, logicalNodeId: manifest.logicalNodeId,
        propertyOccurrenceId: manifest.locator.propertyOccurrenceId, nodeOccurrenceId: manifest.locator.nodeOccurrenceId, propertyName: manifest.locator.propertyName })).value);
    } else payload = dtsValueToPayload(await validatePinnedDtsSourceChange(db,manifest,file.content,file.content));
  }
  const value = (await db.query<{ value_kind: string; value: ContractJsonValue }>(
    `select value_kind,value from parameter_catalog.${VALUES_RELATION} where id=$1 and binding_id=$2`, [source.currentValueId,source.bindingId])).rows[0];
  if (!value || serializeContract(payload as ContractJsonValue) !== serializeContract({ kind: value.value_kind,value: value.value })) {
    throw new ApiError("CONFLICT", "Reimported source value disagrees with its immutable project value.");
  }
  return source;
}
