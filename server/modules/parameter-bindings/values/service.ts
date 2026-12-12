import pg from "pg";
import { projectedValueSchemaIssue } from "../../../../src/domain/dts/dtsValueSchema";
import type { Queryable } from "../../../shared/database/client";
import { ApiError } from "../../../shared/http/errors";

import {
  CatalogReleaseId,
  CatalogSubjectId,
  DefinitionRevisionId,
  ParameterBindingId,
  ParameterDefinitionId,
  ProjectValueId,
  SubjectRegistrationId,
} from "../../parameter-catalog-contract/index";
import type { Binding } from "../binding";
import type { DefinitionRevisionSnapshot } from "../../catalog-kernel/interface";
import { exampleMatchesSchema } from "../../catalog-publication/builder/capabilities";
import type { SupportedValueSchema } from "../../catalog-publication/builder/types";
import { renderDtsValue } from "../../dts/valueAst";
import { dtsValueSchema } from "../../parameter-topology/schemas";
import type { DtsValue } from "../../dts/types";

import {
  IDENTITY_PLACEHOLDER_SOURCE,
  casCurrentTip,
  deriveHistoryEventId,
  deriveProjectValueId,
  deriveSuccessAuditId,
  digestProjectValuePayload,
  insertBindingHistoryEvent,
  insertProjectValue,
  insertSuccessAudit,
  insertInitialDtsValues,
  lockInitialDtsTips,
  loadBindingById,
  loadRestorableSourceBinding,
  loadBindingReplacementState,
  loadHistoryByRevision,
  loadOwnedSourceRefs,
  loadProjectValueById,
  loadProjectValuesByIds,
  requiresCanonicalSourceImport as queryCanonicalSourceImport,
  discoverCurrentSourceRevisionPins as queryCurrentSourceRevisionPins,
  discoverDeletedSourceRevisionPins as queryDeletedSourceRevisionPins,
  loadDeletedSourceAnchors as queryDeletedSourceAnchors,
  loadRetainedSourceAnchors as queryRetainedSourceAnchors,
  findOwnedSourceSuspension as queryOwnedSourceSuspension,
  type SourceBindingSuspensionIdentity,
  loadSourceBindingCohort as querySourceBindingCohort,
  loadSourceBindingCohortReadOnly as querySourceBindingCohortReadOnly,
  findCurrentSourceBindingId as queryCurrentSourceBindingId,
  loadConfigurationRestoreCohort as queryConfigurationRestoreCohort,
  loadProjectBindingCatalogReleaseIds as queryProjectBindingCatalogReleaseIds,
  hasDeletedSourceBinding as queryDeletedSourceBinding,
  hasSourceConfigurationDrafts as querySourceConfigurationDrafts,
  lockSourceConfigurationBindings as queryLockSourceConfigurationBindings,
  loadCreatedSourceBindingReceipt as queryCreatedSourceBindingReceipt,
  loadOwnedProjectValueSourcePin as queryOwnedProjectValueSourcePin,
  isCurrentGovernedSourceValue as queryCurrentGovernedSourceValue,
  loadSourceValueReplay as querySourceValueReplay,
  type BindingTipRow,
  type ProjectValueRow,
  type ValueClient,
} from "./repositories";
import type {
  AppendProjectValueCommand,
  MutateExistingProjectValueCommand,
  OwnedCurrentBindingRead,
  ProjectValue,
  ProjectValueConflict,
  ProjectValueHistoryQuery,
  ProjectValueKind,
  ProjectValuePayload,
  ProjectValueWriteResult,
  Result,
} from "./types";

export type ProjectValueService = {
  append(
    command: AppendProjectValueCommand,
  ): Promise<Result<ProjectValueWriteResult, ProjectValueConflict>>;
  readHistory(
    query: ProjectValueHistoryQuery,
  ): Promise<Result<readonly ProjectValue[], ProjectValueConflict>>;
  mutateExisting(
    command: MutateExistingProjectValueCommand,
  ): Promise<Result<never, ProjectValueConflict>>;
};

const fail = (error: ProjectValueConflict): Result<never, ProjectValueConflict> => ({
  ok: false,
  error,
});

const controlFree = (value: string): boolean =>
  value.length > 0 && value.trim() === value && !/[\u0000-\u001F\u007F-\u009F]/u.test(value);

function assertSourceReadScope(input: { organizationId: string; projectId: string }) {
  if (!controlFree(input.organizationId) || !controlFree(input.projectId)) {
    throw new ApiError("CONFLICT", "Source reads require exact organization and project identities.");
  }
}

export async function requiresCanonicalSourceImport(tx: Queryable, input: { organizationId: string; projectId: string; bindingIds: string[] }) {
  assertSourceReadScope(input);
  if (!input.bindingIds.every(controlFree)) throw new ApiError("CONFLICT", "Import Binding identities are invalid.");
  return queryCanonicalSourceImport(tx,input);
}

export async function discoverCurrentSourceRevisionPins(tx: Queryable, input: { organizationId: string; projectId: string; configSetId: string }) {
  assertSourceReadScope(input);
  if (!controlFree(input.configSetId)) throw new ApiError("CONFLICT", "Source configuration identity is invalid.");
  return queryCurrentSourceRevisionPins(tx,input);
}

export async function discoverDeletedSourceRevisionPins(tx: Queryable, input: { organizationId: string; projectId: string; configSetId: string }) {
  assertSourceReadScope(input);
  if (!controlFree(input.configSetId)) throw new ApiError("CONFLICT", "Source configuration identity is invalid.");
  return queryDeletedSourceRevisionPins(tx,input);
}

export async function loadDeletedSourceAnchors(tx: Queryable, input: { organizationId: string; projectId: string; configSetId: string }) {
  assertSourceReadScope(input);
  if (!controlFree(input.configSetId)) throw new ApiError("CONFLICT", "Source configuration identity is invalid.");
  return queryDeletedSourceAnchors(tx,input);
}

export async function loadRetainedSourceAnchors(tx: Queryable, input: { organizationId: string; projectId: string; configSetId: string }) {
  assertSourceReadScope(input);
  if (!controlFree(input.configSetId)) throw new ApiError("CONFLICT", "Source configuration identity is invalid.");
  return queryRetainedSourceAnchors(tx,input);
}

export async function findOwnedSourceSuspension(tx: Queryable, input: {
  organizationId: string; projectId: string; configSetId: string; baseConfigRevisionId: string;
  identity: SourceBindingSuspensionIdentity;
}): Promise<string | null> {
  assertSourceReadScope(input);
  if (![input.configSetId, input.baseConfigRevisionId, ...Object.values(input.identity)].every(controlFree)) {
    throw new ApiError("CONFLICT", "Source suspension identity is invalid.");
  }
  return queryOwnedSourceSuspension(tx, input);
}

export async function loadSourceBindingCohort(tx: Queryable, input: { organizationId: string; projectId: string; configSetId: string }) {
  assertSourceReadScope(input);
  if (!controlFree(input.configSetId)) throw new ApiError("CONFLICT", "Source configuration identity is invalid.");
  return querySourceBindingCohort(tx,input);
}

export async function findCurrentSourceBindingId(tx: Queryable, input: {
  organizationId: string; projectId: string; configSetId: string; logicalNodeId: string; propertyName: string;
}) {
  return queryCurrentSourceBindingId(tx, input);
}

export async function loadSourceBindingCohortReadOnly(tx: Queryable, input: { organizationId: string; projectId: string; configSetId: string }) {
  assertSourceReadScope(input);
  if (!controlFree(input.configSetId)) throw new ApiError("CONFLICT", "Source configuration identity is invalid.");
  return querySourceBindingCohortReadOnly(tx,input);
}

export async function loadConfigurationRestoreCohort(tx: Queryable, input: Parameters<typeof queryConfigurationRestoreCohort>[1]) {
  assertSourceReadScope(input);
  if (![input.configSetId,input.snapshotRevisionId].every(controlFree)) throw new ApiError("CONFLICT", "Snapshot source identity is invalid.");
  return queryConfigurationRestoreCohort(tx,input);
}

export async function loadProjectBindingCatalogReleaseIds(tx: Queryable, input: { organizationId: string; projectId: string; includeRetained?: boolean }) {
  assertSourceReadScope(input);
  return queryProjectBindingCatalogReleaseIds(tx, input);
}

export async function hasDeletedSourceBinding(tx: Queryable, input: Parameters<typeof queryDeletedSourceBinding>[1]) {
  assertSourceReadScope(input);
  if (![input.configSetId, input.fileId, input.logicalNodeId, input.definitionId].every(controlFree)) {
    throw new ApiError("CONFLICT", "Terminal source identity is invalid.");
  }
  return queryDeletedSourceBinding(tx, input);
}

export async function hasSourceConfigurationDrafts(tx: Queryable, input: { organizationId: string; projectId: string; configSetId: string }) {
  assertSourceReadScope(input);
  if (!controlFree(input.configSetId)) throw new ApiError("CONFLICT", "Source configuration identity is invalid.");
  return querySourceConfigurationDrafts(tx, input);
}

export async function lockSourceConfigurationBindings(tx: Queryable, input: { organizationId: string; projectId: string; configSetId: string }) {
  assertSourceReadScope(input);
  if (!controlFree(input.configSetId)) throw new ApiError("CONFLICT", "Source configuration identity is invalid.");
  return queryLockSourceConfigurationBindings(tx, input);
}

export async function loadCreatedSourceBindingReceipt(tx: Queryable, input: Parameters<typeof queryCreatedSourceBindingReceipt>[1]) {
  assertSourceReadScope(input);
  if (![input.configSetId, input.fileId, input.logicalNodeId, input.definitionId, input.configRevisionId].every(controlFree)) {
    throw new ApiError("CONFLICT", "Created source Binding identity is invalid.");
  }
  return queryCreatedSourceBindingReceipt(tx, input);
}

export async function hasDeletedCurrentValue(tx: Queryable, input: { organizationId: string; projectId: string; bindingId: string }) {
  assertSourceReadScope(input);
  const binding = await loadBindingById(tx as ValueClient, input.bindingId, "none");
  if (!binding || binding.organization_id !== input.organizationId || binding.project_id !== input.projectId) return false;
  return (await loadProjectValueById(tx as ValueClient, binding.current_value_id))?.value_state === "deleted";
}

/** Exact scoped identity, not replacement-following lookup. A retained base
 * row is never current. Locks use the caller's Queryable, without a new connection. */
export async function readOwnedCurrentBinding(
  tx: Queryable,
  input: { organizationId: string; projectId: string; bindingId: string; lock?: boolean;
    restoration?: { oldValueId: string; requestId: string; configRevisionId: string } },
): Promise<OwnedCurrentBindingRead> {
  assertSourceReadScope(input);
  if (!controlFree(input.bindingId)) return { status: "missing" };
  const row = await loadBindingById(tx as ValueClient, input.bindingId, input.lock ? "update" : "none", { ...input, currentOnly: true })
    ?? (input.restoration ? await loadRestorableSourceBinding(tx as ValueClient, { ...input, ...input.restoration }) : null);
  if (!row) {
    const retained = await loadBindingById(tx as ValueClient, input.bindingId, "none", input);
    return { status: retained ? "replaced" : "missing" };
  }
  return {
    status: "current",
    binding: {
      id: ParameterBindingId(row.id),
      organizationId: row.organization_id,
      projectId: row.project_id,
      logicalNodeId: row.logical_node_id,
      sourceOccurrenceId: row.source_occurrence_id,
      registrationId: SubjectRegistrationId(row.registration_id),
      subjectId: CatalogSubjectId(row.subject_id),
      definitionId: ParameterDefinitionId(row.definition_id),
      effectiveRevisionId: DefinitionRevisionId(row.effective_revision_id),
      currentValueId: ProjectValueId(row.current_value_id),
      catalogReleaseId: CatalogReleaseId(row.catalog_release_id),
    },
  };
}

export async function loadOwnedProjectValueSourcePin(tx: Queryable, input: { organizationId: string; projectId: string; bindingId: string; projectValueId: string; lock?: boolean }) {
  assertSourceReadScope(input);
  if (!controlFree(input.bindingId) || !controlFree(input.projectValueId)) return null;
  return queryOwnedProjectValueSourcePin(tx,input);
}

/** Exact historical identity, including replaced Bindings and non-current
 * values. Never substitute a current tip for the caller's immutable value ID. */
export async function readOwnedProjectValueIdentity(tx: Queryable, input: { organizationId: string; projectId: string; bindingId: string; projectValueId: string }) {
  assertSourceReadScope(input);
  if (!controlFree(input.bindingId) || !controlFree(input.projectValueId)) return null;
  const binding = await loadBindingById(tx as ValueClient, input.bindingId, "none", input);
  if (!binding || binding.organization_id !== input.organizationId || binding.project_id !== input.projectId) return null;
  const value = await loadProjectValueById(tx as ValueClient, input.projectValueId);
  if (!value || value.binding_id !== binding.id) return null;
  return {
    bindingId: binding.id,
    definitionId: binding.definition_id,
    definitionRevisionId: value.definition_revision_id,
    value: toProjectValue(value)
  };
}

export async function isCurrentGovernedSourceValue(tx: Queryable, input: { organizationId: string; projectId: string; bindingId: string; projectValueId: string }) {
  assertSourceReadScope(input);
  if (!controlFree(input.bindingId) || !controlFree(input.projectValueId)) return false;
  return queryCurrentGovernedSourceValue(tx,input);
}

export async function loadSourceValueReplay(tx: Queryable, input: { organizationId: string; projectId: string; bindingId: string; projectValueId: string; sourceOccurrenceId: string }) {
  assertSourceReadScope(input);
  if (!controlFree(input.bindingId) || !controlFree(input.projectValueId) || !controlFree(input.sourceOccurrenceId)) return null;
  return querySourceValueReplay(tx,input);
}

const VALUE_KINDS = new Set<ProjectValueKind>([
  "string",
  "number",
  "boolean",
  "string-array",
  "number-array",
  "json",
]);

const validatePayload = (
  payload: ProjectValuePayload,
): Result<ProjectValuePayload, ProjectValueConflict> => {
  switch (payload.kind) {
    case "string":
      return typeof payload.value === "string"
        ? { ok: true, value: payload }
        : fail({ kind: "invalid-command", reason: "payload" });
    case "number":
      return typeof payload.value === "number" && Number.isFinite(payload.value)
        ? { ok: true, value: payload }
        : fail({ kind: "invalid-command", reason: "payload" });
    case "boolean":
      return typeof payload.value === "boolean"
        ? { ok: true, value: payload }
        : fail({ kind: "invalid-command", reason: "payload" });
    case "string-array":
      return Array.isArray(payload.value) && payload.value.every((entry) => typeof entry === "string")
        ? { ok: true, value: payload }
        : fail({ kind: "invalid-command", reason: "payload" });
    case "number-array":
      return Array.isArray(payload.value) &&
        payload.value.every((entry) => typeof entry === "number" && Number.isFinite(entry))
        ? { ok: true, value: payload }
        : fail({ kind: "invalid-command", reason: "payload" });
    case "json":
      return { ok: true, value: payload };
    default:
      return fail({ kind: "invalid-command", reason: "payload" });
  }
};

const validateAppendCommand = (
  command: AppendProjectValueCommand,
): Result<AppendProjectValueCommand, ProjectValueConflict> => {
  if (!controlFree(command.source.sourceRef)) {
    return fail({ kind: "invalid-command", reason: "sourceRef" });
  }
  if (!controlFree(command.source.configRevisionId)) {
    return fail({ kind: "invalid-command", reason: "configRevisionId" });
  }
  if (!controlFree(command.expectedTip)) {
    return fail({ kind: "invalid-command", reason: "expectedTip" });
  }
  if (command.valueState === "deleted" && !command.sourceCommit) {
    return fail({ kind: "invalid-command", reason: "deleted-source-commit-required" });
  }
  if (command.valueState !== undefined && command.valueState !== "present" && command.valueState !== "deleted") {
    return fail({ kind: "invalid-command", reason: "valueState" });
  }
  if (
    command.source.sourceRef === IDENTITY_PLACEHOLDER_SOURCE ||
    command.source.configRevisionId === IDENTITY_PLACEHOLDER_SOURCE
  ) {
    return fail({ kind: "invalid-command", reason: "placeholder-source" });
  }
  const payload = validatePayload(command.payload);
  if (!payload.ok) {
    return payload;
  }
  return { ok: true, value: command };
};

const createdAtIso = (value: Date | string): string =>
  value instanceof Date ? value.toISOString() : new Date(value).toISOString();

const decodePayload = (kind: string, value: unknown): ProjectValuePayload => {
  if (!VALUE_KINDS.has(kind as ProjectValueKind)) {
    throw new TypeError(`unsupported ProjectValue kind ${kind}`);
  }
  return { kind: kind as ProjectValueKind, value } as ProjectValuePayload;
};

const toProjectValue = (row: ProjectValueRow): ProjectValue => ({
  id: ProjectValueId(row.id),
  bindingId: ParameterBindingId(row.binding_id),
  definitionId: ParameterDefinitionId(row.definition_id),
  definitionRevisionId: DefinitionRevisionId(row.definition_revision_id),
  source: {
    sourceRef: row.source_ref,
    configRevisionId: row.config_revision_id,
  },
  valueDigest: row.value_digest,
  payload: decodePayload(row.value_kind, row.value),
  valueState: row.value_state,
  createdAt: createdAtIso(row.created_at),
});

const identityMatches = (row: BindingTipRow, binding: Binding): boolean =>
  row.organization_id === binding.organizationId &&
  row.project_id === binding.projectId &&
  row.logical_node_id === binding.logicalNodeId &&
  (!binding.sourceOccurrenceId || row.source_occurrence_id === binding.sourceOccurrenceId) &&
  row.registration_id === binding.registrationId &&
  row.subject_id === binding.subjectId &&
  row.definition_id === binding.definitionId;

const agreeStoredBinding = (
  row: BindingTipRow,
  binding: Binding,
): Result<BindingTipRow, ProjectValueConflict> => {
  if (row.organization_id !== binding.organizationId) {
    return fail({
      kind: "owner-conflict",
      bindingId: ParameterBindingId(row.id),
      existingOrganizationId: row.organization_id,
      attemptedOrganizationId: binding.organizationId,
    });
  }
  if (!identityMatches(row, binding)) {
    return fail({ kind: "agreement-conflict", reason: "binding-identity" });
  }
  return { ok: true, value: row };
};

const hasArrayConstraints = (schema: SupportedValueSchema): boolean =>
  "type" in schema && schema.type === "array" && (schema.minItems !== undefined || schema.maxItems !== undefined
    || (schema.items !== undefined && (hasArrayConstraints(schema.items)
      || ("type" in schema.items && (schema.items.type === "integer" || schema.items.type === "number")
        && (schema.items.minimum !== undefined || schema.items.maximum !== undefined)))));

export const assertCanonicalValueConstraints = (
  revision: Pick<DefinitionRevisionSnapshot, "definitionId" | "id" | "content">,
  payload: ProjectValuePayload,
  fullSchema = false,
): void => {
  const schema = revision.content.valueShape.schema as SupportedValueSchema;
  if (!fullSchema && !hasArrayConstraints(schema)) return;
  let value: unknown = payload.value;
  const groupedItems = "type" in schema && schema.type === "array" && schema.items && typeof schema.items === "object"
    && "type" in schema.items && schema.items.type === "array" ? schema.items : undefined;
  const cellGroups = groupedItems && (groupedItems.minItems !== undefined || groupedItems.maxItems !== undefined);
  if (revision.content.matching.selectorKind !== "configuration-schema-id") {
    if (payload.kind === "json") {
      const parsed = dtsValueSchema.safeParse(value);
      if (parsed.success) {
        const dts = parsed.data as DtsValue;
        // Vendor bytes use a string schema for their DTS text representation.
        if (fullSchema && "type" in schema && schema.type === "string"
          && (dts.kind === "bytes" || (dts.kind === "cells" && dts.bits === 8
            && dts.groups.every((group) => group.every((cell) => cell.kind === "integer"))))) {
          value = renderDtsValue(dts);
        } else if (dts.kind === "cells") {
          const groups = dts.groups.map((group) => group.map((cell) => cell.kind === "integer"
            ? fullSchema ? BigInt(cell.value) : Number(cell.value) : fullSchema ? { reference: cell.label } : `&${cell.label}`));
          value = groupedItems ? groups : groups.flat();
          if (fullSchema && "type" in schema && schema.type !== "array" && Array.isArray(value) && value.length === 1) value = value[0];
        } else if (dts.kind === "bytes") {
          value = fullSchema ? dts.values.map(BigInt) : renderDtsValue(dts);
        }
      }
    } else if ("type" in schema && schema.type === "array" && (!cellGroups || payload.kind === "number" || payload.kind === "number-array")) {
      value = Array.isArray(value) ? value : [value];
      if (groupedItems) value = [value];
    }
  }
  const constraintMessage = fullSchema ? projectedValueSchemaIssue(value, schema, "match") : undefined;
  if (constraintMessage || (!fullSchema && !exampleMatchesSchema(schema, value))) {
    throw new ApiError("VALIDATION_FAILED", "Value does not satisfy its Catalog Definition revision.", {
      reason: "definition-value-constraint",
      definitionId: revision.definitionId,
      definitionRevisionId: revision.id,
      ...(constraintMessage && { constraintMessage }),
    });
  }
};

const agreeRevision = (
  command: AppendProjectValueCommand,
  stored: BindingTipRow,
): Result<true, ProjectValueConflict> => {
  const definition = command.snapshot.getDefinitionById(command.binding.definitionId);
  if (definition.status !== "found") {
    return fail({ kind: "agreement-conflict", reason: "definition-unknown" });
  }
  const revision = command.snapshot.getDefinitionRevision({
    definitionId: command.binding.definitionId,
    revisionId: command.definitionRevisionId,
  });
  if (revision.status !== "found") {
    return fail({ kind: "agreement-conflict", reason: "revision-unavailable" });
  }
  if (command.definitionRevisionId !== stored.effective_revision_id) {
    return fail({ kind: "agreement-conflict", reason: "revision-mismatch" });
  }
  return { ok: true, value: true };
};

const isPool = (session: pg.Pool | ValueClient): session is pg.Pool =>
  typeof (session as pg.Pool).connect === "function";

const withValueUnitOfWork = async <T>(
  session: pg.Pool | ValueClient,
  work: (client: ValueClient) => Promise<Result<T, ProjectValueConflict>>,
): Promise<Result<T, ProjectValueConflict>> => {
  if (!isPool(session)) {
    await session.query("savepoint wiseeff_project_value");
    try {
      await session.query("set constraints all deferred");
      const result = await work(session);
      if (!result.ok) {
        await session.query("rollback to wiseeff_project_value");
        await session.query("release savepoint wiseeff_project_value");
        return result;
      }
      // Source-pin insertion is part of the caller's owned transaction. The
      // outer commit validates the deferred current-value/source constraint.
      await session.query("release savepoint wiseeff_project_value");
      return result;
    } catch (error) {
      await session.query("rollback to wiseeff_project_value").catch(() => undefined);
      await session.query("release savepoint wiseeff_project_value").catch(() => undefined);
      throw error;
    }
  }

  const client = await session.connect();
  try {
    await client.query("begin");
    await client.query("set constraints all deferred");
    try {
      const result = await work(client);
      if (!result.ok) {
        await client.query("rollback");
        return result;
      }
      await client.query("set constraints all immediate");
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    }
  } finally {
    client.release();
  }
};

const replayed = (
  existing: ProjectValueRow,
  currentTip: string,
): Result<ProjectValueWriteResult, ProjectValueConflict> => ({
  ok: true,
  value: {
    outcome: "replayed",
    value: toProjectValue(existing),
    currentTip: ProjectValueId(currentTip),
  },
});

const writeAppend = async (
  client: ValueClient,
  command: AppendProjectValueCommand,
): Promise<Result<ProjectValueWriteResult, ProjectValueConflict>> => {
  const active = await loadBindingById(client, command.binding.id, "update");
  const restoration = !active && command.sourceCommit && command.valueState !== "deleted" ? await loadRestorableSourceBinding(client, {
    organizationId: command.binding.organizationId, projectId: command.binding.projectId, bindingId: command.binding.id,
    oldValueId: command.expectedTip, requestId: command.sourceCommit.requestId, configRevisionId: command.source.configRevisionId
  }) : null;
  const stored = active ?? restoration;
  if (!stored) {
    return fail({ kind: "agreement-conflict", reason: "binding-not-found" });
  }
  const agreed = agreeStoredBinding(stored, command.binding);
  if (!agreed.ok) return agreed;
  const revision = agreeRevision(command, stored);
  if (!revision.ok) return revision;
  const expected = await loadProjectValueById(client, command.expectedTip);
  if (expected?.value_state === "deleted" && !command.sourceCommit) {
    return fail({ kind: "invalid-command", reason: "deleted-value-is-terminal" });
  }
  if (expected && expected.binding_id !== stored.id) {
    return fail({
      kind: "source-conflict", reason: "cross-binding", bindingId: ParameterBindingId(stored.id),
      existingSourceRef: expected.source_ref, attemptedSourceRef: command.source.sourceRef,
    });
  }
  if (command.sourceCommit) {
    const request = await client.query(`select request.id from public.project_parameter_value_change_requests request
      join parameter_catalog.project_value_source_pins base_pin on base_pin.id=request.source_pin_id
        and base_pin.binding_id=request.binding_id and base_pin.project_value_id=request.base_current_value_id
        and base_pin.organization_id=request.organization_id and base_pin.project_id=request.project_id
        and base_pin.config_revision_id=request.config_revision_id and base_pin.value_state='present'
      where request.id=$1 and request.organization_id=$2 and request.project_id=$3 and request.status='pending'
        and request.request_kind='single'
        and request.candidate_binding_manifest @> $4::jsonb
        and $5::boolean = (request.binding_id <> $6)
        and ($5 or request.base_current_value_id=$7)
        and $8 = case when request.binding_id=$6 and request.action='delete' then 'deleted' else 'present' end
      union all
      select request.id from public.project_parameter_value_change_requests request
      join parameter_catalog.project_value_source_pins base_pin
        on base_pin.binding_id=$6 and base_pin.project_value_id=$7
       and base_pin.organization_id=request.organization_id and base_pin.project_id=request.project_id
       and base_pin.value_state='present'
      left join public.project_parameter_value_change_targets target
        on target.request_id=request.id and target.binding_id=$6
      where request.id=$1 and request.organization_id=$2 and request.project_id=$3
        and request.status='pending' and request.request_kind='batch'
        and request.candidate_binding_manifest @> $4::jsonb
        and $5::boolean = (target.id is null)
        and (target.id is null or (target.base_current_value_id=$7 and target.source_pin_id=base_pin.id))
        and $8 = case when target.action='delete' then 'deleted' else 'present' end
      union all
      select request.id from public.project_parameter_value_change_requests request
      join parameter_catalog.project_value_source_pins base_pin on base_pin.binding_id=$6 and base_pin.project_value_id=$7
        and base_pin.organization_id=request.organization_id and base_pin.project_id=request.project_id
        and (base_pin.value_state='present' or request.request_kind='configuration_restore')
      where request.id=$1 and request.organization_id=$2 and request.project_id=$3 and request.status='pending'
        and request.request_kind in ('source_revision','member_addition','configuration_restore')
        and request.source_revision_context->'cohort' @> $4::jsonb
        and $5::boolean = not exists(select 1 from jsonb_array_elements(request.source_revision_context->'targets') target
          where target->>'bindingId'=$6)
        and $8=case when exists(select 1 from jsonb_array_elements(request.source_revision_context->'targets') target
          where target->>'bindingId'=$6 and target->>'action'='delete') then 'deleted' else 'present' end`,
    [command.sourceCommit.requestId,stored.organization_id,stored.project_id,
      JSON.stringify([{ bindingId: stored.id,oldValueId: command.expectedTip }]),
      command.sourceCommit.derived,stored.id,command.expectedTip,command.valueState ?? "present"]);
    if (request.rows.length !== 1 && !restoration) {
      if (stored.current_value_id !== command.expectedTip) return fail({
        kind: "cas-mismatch", bindingId: ParameterBindingId(stored.id),
        expectedTip: command.expectedTip, actualTip: ProjectValueId(stored.current_value_id),
      });
      return fail({ kind: "invalid-command", reason: "source-commit-cohort" });
    }
    if (expected?.value_state === "deleted" && !restoration && !(await client.query(`select id from public.project_parameter_value_change_requests
      where id=$1 and request_kind='configuration_restore' and status='pending'
        and source_revision_context->'cohort' @> $2::jsonb`,[command.sourceCommit.requestId,
      JSON.stringify([{ bindingId: stored.id,oldValueId: command.expectedTip }])])).rows.length) {
      return fail({ kind: "invalid-command",reason: "deleted-value-is-terminal" });
    }
  }

  const ownedSources = await loadOwnedSourceRefs(client, stored.id);
  if (ownedSources.length > 0 && !ownedSources.includes(command.source.sourceRef)) {
    return fail({
      kind: "source-conflict",
      reason: "source-mismatch",
      bindingId: ParameterBindingId(stored.id),
      existingSourceRef: ownedSources[0]!,
      attemptedSourceRef: command.source.sourceRef,
    });
  }

  let valueDigest: string;
  let valueJson: string;
  try {
    valueDigest = digestProjectValuePayload(command.payload);
    valueJson = JSON.stringify(command.payload.value);
  } catch {
    return fail({ kind: "invalid-command", reason: "payload" });
  }

  if (command.sourceCommit?.derived && !restoration && (expected?.value_kind !== command.payload.kind || expected.value_digest !== valueDigest)) {
    return fail({ kind: "invalid-command", reason: "source-propagation-value-changed" });
  }

  if (stored.source_occurrence_id && !command.sourceCommit && expected?.source_ref !== IDENTITY_PLACEHOLDER_SOURCE) {
    // Initialization may replace its transient placeholder. Established source
    // values can only be read back here; changing them belongs to source commit.
    if (expected?.id === stored.current_value_id && expected.config_revision_id === command.source.configRevisionId
      && expected.definition_revision_id === command.definitionRevisionId
      && expected.value_kind === command.payload.kind && expected.value_digest === valueDigest) {
      const pin = await client.query(`select id from parameter_catalog.project_value_source_pins
        where project_value_id=$1 and binding_id=$2 and source_occurrence_id=$3`,
      [expected.id,stored.id,stored.source_occurrence_id]);
      if (pin.rows.length === 1) return replayed(expected,stored.current_value_id);
    }
    return fail({ kind: "invalid-command", reason: "owned-source-commit-required" });
  }

  const valueId = deriveProjectValueId({
    bindingId: stored.id,
    definitionRevisionId: command.definitionRevisionId,
    sourceRef: command.source.sourceRef,
    configRevisionId: command.source.configRevisionId,
    valueKind: command.payload.kind,
    valueDigest,
    expectedTip: command.expectedTip,
  });

  const existing = await loadProjectValueById(client, valueId);
  if (existing) {
    return replayed(existing, stored.current_value_id);
  }

  if (stored.current_value_id !== command.expectedTip) {
    return fail({
      kind: "cas-mismatch",
      bindingId: ParameterBindingId(stored.id),
      expectedTip: command.expectedTip,
      actualTip: ProjectValueId(stored.current_value_id),
    });
  }

  if (command.sourceCommit && !command.sourceCommit.derived && command.valueState !== "deleted") {
    const revision = command.snapshot.getDefinitionRevision({ definitionId: command.binding.definitionId, revisionId: command.definitionRevisionId });
    if (revision.status !== "found") return fail({ kind: "agreement-conflict", reason: "revision-unavailable" });
    assertCanonicalValueConstraints(revision.revision, command.payload);
  }

  const inserted = await insertProjectValue(client, {
    id: valueId,
    bindingId: stored.id,
    definitionId: stored.definition_id,
    definitionRevisionId: command.definitionRevisionId,
    sourceRef: command.source.sourceRef,
    configRevisionId: command.source.configRevisionId,
    valueDigest,
    valueKind: command.payload.kind,
    valueJson,
    valueState: command.valueState ?? "present",
  });
  const storedValue = inserted ?? (await loadProjectValueById(client, valueId));
  if (!storedValue) {
    return fail({ kind: "invalid-command", reason: "value-not-found" });
  }
  if (!inserted) {
    return replayed(storedValue, stored.current_value_id);
  }

  const swapped = await casCurrentTip(client, {
    bindingId: stored.id,
    expectedTip: command.expectedTip,
    nextTip: valueId,
    sourceCommitRequestId: command.sourceCommit?.requestId,
  });
  if (!swapped) {
    const raced = await loadBindingById(client, stored.id, "none");
    return fail({
      kind: "cas-mismatch",
      bindingId: ParameterBindingId(stored.id),
      expectedTip: command.expectedTip,
      actualTip: ProjectValueId(raced?.current_value_id ?? stored.current_value_id),
    });
  }

  const successAuditRef = command.sourceCommit?.auditRef ?? deriveSuccessAuditId({
    bindingId: stored.id,
    newCurrentValueId: valueId,
  });
  if (!command.sourceCommit) await insertSuccessAudit(client, {
    id: successAuditRef,
    organizationId: stored.organization_id,
    projectId: stored.project_id,
    valueId,
    bindingId: stored.id,
  });
  await insertBindingHistoryEvent(client, {
    id: deriveHistoryEventId({
      bindingId: stored.id,
      oldCurrentValueId: command.expectedTip,
      newCurrentValueId: valueId,
    }),
    bindingId: stored.id,
    effectiveRevisionId: stored.effective_revision_id,
    oldCurrentValueId: command.expectedTip,
    newCurrentValueId: valueId,
    successAuditRef,
    catalogReleaseId: stored.catalog_release_id,
    reason: command.sourceCommit?.derived ? "source-revision-propagation" : undefined,
    appliedRequestId: command.sourceCommit && !command.sourceCommit.derived ? command.sourceCommit.requestId : undefined,
  });

  return {
    ok: true,
    value: {
      outcome: "committed",
      value: toProjectValue(storedValue),
      currentTip: valueId,
    },
  };
};

/** Initialization only. Even a single disagreement rolls the entire group
 * back to the savepoint. The transaction owner adds the exact source pins. */
export async function initializeDtsValues(client: ValueClient, commands: readonly AppendProjectValueCommand[]) {
  return withValueUnitOfWork<string[]>(client, async tx => {
    const first = commands[0];
    if (!first) return { ok: true, value: [] };
    const ids = commands.map(command => command.binding.id);
    const tips = await lockInitialDtsTips(tx, ids, first.binding.organizationId, first.binding.projectId);
    if (tips.size !== commands.length) return fail({ kind: "agreement-conflict", reason: "binding-not-found" });
    const rows = [];
    for (const command of commands) {
      const validated = validateAppendCommand(command);
      if (!validated.ok) return validated;
      const bindingId = command.binding.id;
      const stored = tips.get(bindingId)!;
      if (command.sourceCommit || !command.binding.sourceOccurrenceId || command.snapshot !== first.snapshot
        || command.source.configRevisionId !== first.source.configRevisionId || stored.current_value_id !== command.expectedTip
        || stored.catalog_release_id !== command.snapshot.release.id || command.binding.currentValueId !== command.expectedTip) {
        return fail({ kind: "invalid-command", reason: "initial-dts-scope" });
      }
      const agreed = agreeStoredBinding(stored, command.binding);
      if (!agreed.ok) return agreed;
      const revision = agreeRevision(command, stored);
      if (!revision.ok) return revision;
      const valueDigest = digestProjectValuePayload(command.payload);
      const id = deriveProjectValueId({ bindingId, definitionRevisionId: command.definitionRevisionId,
        ...command.source, valueKind: command.payload.kind, valueDigest, expectedTip: command.expectedTip });
      rows.push({ id, binding_id: bindingId, definition_id: stored.definition_id,
        definition_revision_id: command.definitionRevisionId, expected_tip: command.expectedTip,
        source_ref: command.source.sourceRef, config_revision_id: command.source.configRevisionId,
        value_digest: valueDigest, value_kind: command.payload.kind, value: command.payload.value,
        history_id: deriveHistoryEventId({ bindingId, oldCurrentValueId: command.expectedTip, newCurrentValueId: id }),
        audit_id: deriveSuccessAuditId({ bindingId, newCurrentValueId: id }) });
    }
    if (!await insertInitialDtsValues(tx, rows)) return fail({ kind: "invalid-command", reason: "initial-dts-write" });
    return { ok: true, value: rows.map(row => row.id) };
  });
}

export const appendProjectValue = async (
  session: pg.Pool | ValueClient,
  command: AppendProjectValueCommand,
): Promise<Result<ProjectValueWriteResult, ProjectValueConflict>> => {
  const validated = validateAppendCommand(command);
  if (!validated.ok) return validated;

  try {
    return await withValueUnitOfWork(session, (client) => writeAppend(client, command));
  } catch (error) {
    if (error instanceof pg.DatabaseError && error.code === "23503") {
      return fail({ kind: "agreement-conflict", reason: "revision-unavailable" });
    }
    if (error instanceof pg.DatabaseError && error.code === "55000") {
      return fail({
        kind: "immutable-value",
        valueId: command.expectedTip,
        mutation: "update",
      });
    }
    throw error;
  }
};

// The list reader supplies current value IDs discovered from persisted bindings
// in the same read snapshot. Historical values are irrelevant to an exact tip.
export const readListedCurrentValues = async (
  pool: ValueClient,
  currentValueIds: readonly string[],
): Promise<ReadonlyMap<string, ProjectValue>> => {
  const rows = await loadProjectValuesByIds(pool, currentValueIds);
  return new Map(rows.map((row) => [row.id, toProjectValue(row)]));
};

export const readProjectValueHistory = async (
  pool: ValueClient,
  query: ProjectValueHistoryQuery,
): Promise<Result<readonly ProjectValue[], ProjectValueConflict>> => {
  if (!controlFree(query.definitionRevisionId)) {
    return fail({ kind: "invalid-command", reason: "definitionRevisionId" });
  }
  const stored = await loadBindingById(pool, query.binding.id, "none");
  if (!stored) {
    return fail({ kind: "agreement-conflict", reason: "binding-not-found" });
  }
  const agreed = agreeStoredBinding(stored, query.binding);
  if (!agreed.ok) return agreed;
  const rows = await loadHistoryByRevision(pool, stored.id, query.definitionRevisionId);
  return { ok: true, value: rows.map(toProjectValue) };
};

export const mutateExistingProjectValue = async (
  pool: pg.Pool,
  command: MutateExistingProjectValueCommand,
): Promise<Result<never, ProjectValueConflict>> => {
  if (command.mutation !== "update" && command.mutation !== "delete") {
    return fail({ kind: "invalid-command", reason: "mutation" });
  }
  if (!controlFree(command.valueId)) {
    return fail({ kind: "invalid-command", reason: "valueId" });
  }
  const existing = await loadProjectValueById(pool, command.valueId);
  if (!existing) {
    return fail({ kind: "invalid-command", reason: "value-not-found" });
  }
  return fail({
    kind: "immutable-value",
    valueId: command.valueId,
    mutation: command.mutation,
  });
};

export const createProjectValueService = (pool: pg.Pool): ProjectValueService => ({
  append: (command) => appendProjectValue(pool, command),
  readHistory: (query) => readProjectValueHistory(pool, query),
  mutateExisting: (command) => mutateExistingProjectValue(pool, command),
});

/** True when a completed definition replacement superseded this Binding.  The
 * write port rejects a write naming a replaced Binding with this before it
 * appends anything. */
export const isReplacedCurrentBinding = async (
  session: pg.Pool | ValueClient,
  bindingId: string,
): Promise<boolean> => {
  if (!controlFree(bindingId)) {
    return false;
  }
  return loadBindingReplacementState(session, bindingId);
};
