import { parameterOrganizationId, parameterInvocation } from "../parameters/operatingScope";
import { EFFECTIVE_TOPOLOGY_VIEW } from "../../../src/domain/parameter-topology/types";
import { randomUUID } from "node:crypto";

import { createUserInvocation } from "../auth/trustedInvocation";
import type { AuditCorrelationContext } from "../audit/types";
import type { AuthContext } from "../auth/types";
import type { ProjectIncludeResolution } from "../contracts/dtoSchemas/canonicalMemberAddition";
import { resolveDtsConfigSetAsync } from "../dts";
import { loadRegisteredDtsCatalog, registeredDtsValueDiagnostics } from "../parameter-files/catalogDtsProperties";
import { loadDtsPlatformMounts } from "./platformComposition";
import type { ObjectStore } from "../logs/objectStore";
import {
  createDtsToolchainRunner,
  type DtsToolchainDiagnostic,
  type DtsToolchainRunner
} from "../parameter-files/dtsToolchain";
import { loadFormerRootOverlayFiles } from "../parameter-files/configSetSnapshot";
import {
  countDismissedSpecBlockersForRevision,
  countOpenSpecReviewTasksForRevision
} from "../parameter-specs/repository";
import { verifyEffectiveDriverParameterDefinitions } from "../parameter-specs/definitionVerification";
import { canAdminParameters, canEditParameters, canViewParameters } from "../parameter-kernel/policy";
import type { TrustedSensitiveNodeWriteContext } from "../parameter-kernel/sensitiveNode";
import { getRootPostgresPool, type Database, type Queryable } from "../../shared/database/client";
import { ApiError, pinnedSourceGraphConflict } from "../../shared/http/errors";
import { readCanonicalBindingChangeHistory, readManagedPage } from "../parameter-bindings/catalogProjectValueSync";
import { disableBindingReadJit } from "../parameter-bindings/readTransaction";
import { readManagedTopologyProperties } from "../parameter-bindings/queries/managedTopology";
import { driverDefaultDto, driverDefaultNodeIds, readDriverDefaultPage } from "../parameter-bindings/queries/driverDefaults";
import {
  countBlockingIdentityMappingTasksForRevision,
  listCanonicalBindingCompareRows,
  listCanonicalBindingHistoryValueRows,
  listIdentityMappingTaskRows,
  listProjectBindingRows,
  countSingletonCardinalityConflicts
} from "./bindingService";
import { normalizeBindingSchemaState } from "./schemaState";
import {
  createNodeEnablementDraft as createNodeEnablementDraftEdit,
  type NodeEnablementDraftResult
} from "./editService";
import { type CreateBindingDraftDeps } from "./overlayWriteback";
import { writeGovernanceAudit } from "./governanceAudit";
import { asAuditTx, withAuditedWrite } from "../audit/auditedWrite";
import { getProjectById } from "../projects/repository";
import { getConfigSetById } from "../parameter-files/configSetRepository";
import { listStructuralPropertyKeys } from "./parameterSurface";
import {
  assertManifestStateReady,
  clearStatusAfterValidationFailure,
  MANIFEST_NEEDS_REVIEW_FAILURE_CODE,
  normalizePersistedManifest,
} from "./configRevisionManifest";
import {
  getConfigRevisionById,
  getManagedTopologyRevision,
  getRevisionPrimaryDtsSource,
  getLatestConfigRevision,
  isConfigRevisionSourcePinned,
  insertValidationDiagnostics,
  insertValidationRun,
  listConfigRevisionMembers,
  listConfigRevisions as listConfigRevisionRows,
  listEffectiveTopology,
  listManagedTopologyNodes,
  buildManagedTopology,
  listRevisionDiagnostics,
  listSourceTopology,
  updateConfigRevisionStatus,
  type ConfigRevisionMemberRow
} from "./repository";
import type {
  CreateNodeEnablementDraftBody,
  DtsValueDto,
  ProjectBindingDto,
  TopologyView
} from "./schemas";
import { dtsValueSchema, projectBindingDtoSchema } from "./schemas";
import type { ConfigRevisionStatus, PersistedValidationDiagnostic } from "./types";

function requireCanView(auth: AuthContext) {
  if (!canViewParameters(auth)) {
    throw new ApiError("FORBIDDEN", "Parameter view permission is required.");
  }
}

export function requireCanViewProject(auth: AuthContext, _projectId: string) {
  requireCanView(auth);
}

function requireCanEdit(auth: AuthContext, projectId: string) {
  if (!canEditParameters(auth, projectId)) {
    throw new ApiError("FORBIDDEN", "Parameter edit permission is required.");
  }
}

function requireCanAdmin(auth: AuthContext) {
  if (!canAdminParameters(auth)) {
    throw new ApiError("FORBIDDEN", "Parameter admin permission is required.");
  }
}

type CanonicalHistoryReader = Parameters<typeof readCanonicalBindingChangeHistory>[0];

function canonicalHistoryReader(db: Database): CanonicalHistoryReader {
  return getRootPostgresPool(db) ?? (db as unknown as CanonicalHistoryReader);
}

async function rejectLegacyTopologyBinding(
  _db: Database,
  input: { bindingId: string },
): Promise<never> {
  throw new ApiError("NOT_FOUND", "Project parameter binding was not found for this project.", {
    bindingId: input.bindingId,
  });
}

function toEffectiveValue(typedValue: unknown): DtsValueDto {
  const parsed = dtsValueSchema.safeParse(typedValue);
  if (parsed.success) {
    return parsed.data;
  }
  if (typedValue && typeof typedValue === "object" && !Array.isArray(typedValue) && "kind" in typedValue) {
    // Preserve typed AST shapes that may include additive optional fields.
    return typedValue as DtsValueDto;
  }
  return { kind: "empty" };
}

function toSchemaState(value: string | null | undefined): ProjectBindingDto["schemaState"] {
  return normalizeBindingSchemaState(value);
}

function toPolicyState(value: string | null | undefined): ProjectBindingDto["policyState"] {
  if (value === "pass" || value === "fail" || value === "not_applicable") return value;
  return "not_applicable";
}

const CURRENT_REVISION_ALIASES = new Set(["current", "latest", "head"]);

type TopologyInput = {
  projectId: string; configSetId: string; revisionId: string; view: TopologyView;
  scope?: "full" | "managed"; logicalNodeId?: string;
};

const topologyDiagnostics = (rows: Awaited<ReturnType<typeof listRevisionDiagnostics>>) => rows.map(item => ({
  severity: item.severity,
  code: item.code,
  message: item.message,
  ...(item.path ? { path: item.path } : {}),
  ...(item.startLine !== undefined ? { startLine: item.startLine } : {}),
  ...(item.startColumn !== undefined ? { startColumn: item.startColumn } : {}),
  ...(item.guidance ? { guidance: item.guidance } : {})
}));

export async function getManagedPage(db: Database, auth: AuthContext, input: {
  projectId: string; configSetId: string; revisionId: string; offset: number; limit: number;
}) {
  requireCanView(auth);
  return readManagedPage(db, auth, {
    ...input, revisionId: CURRENT_REVISION_ALIASES.has(input.revisionId) ? null : input.revisionId,
  }, async (tx, { revision, properties, bindings, total }) => {
    const defaults = await readDriverDefaultPage(tx, {
      organizationId: parameterOrganizationId(auth), projectId: input.projectId,
      configSetId: input.configSetId, revisionId: revision.id
    }, { offset: Math.max(input.offset - total, 0), limit: input.limit - bindings.length }, tx);
    const ids = [...new Set([...properties.map(property => property.logicalNodeId),
      ...defaults.items.map(row => row.logical_node_id)])];
    const nodeRows = ids.length ? await listManagedTopologyNodes(tx, revision.id, ids) : [];
    const nodes = await buildManagedTopology(tx, revision.id, nodeRows, properties);
    const primaryDtsSource = await getRevisionPrimaryDtsSource(tx, revision.id);
    const diagnostics = topologyDiagnostics(await listRevisionDiagnostics(tx, revision.id));
    return {
      offset: input.offset, total: total + defaults.total,
      bindings: [...bindings.map(({ typedValue, ...row }) => projectBindingDtoSchema.parse({ ...row, effectiveValue: typedValue })),
        ...defaults.items.map(driverDefaultDto)],
      tree: {
        view: EFFECTIVE_TOPOLOGY_VIEW, scope: "managed" as const, revisionId: revision.id,
        configSetId: input.configSetId, projectId: input.projectId, status: revision.status,
        incompleteBase: revision.incompleteBase, diagnostics, nodes, ...(primaryDtsSource && { primaryDtsSource }),
      },
    };
  });
}

async function getManagedTopology(db: Database, organizationId: string, input: TopologyInput) {
  return db.transaction(async tx => {
    await tx.query("set transaction isolation level repeatable read read only");
    await disableBindingReadJit(tx);
    const revision = await getManagedTopologyRevision(tx, { ...input, organizationId,
      revisionId: CURRENT_REVISION_ALIASES.has(input.revisionId) ? null : input.revisionId });
    if (!revision) throw new ApiError("NOT_FOUND", "Config revision was not found.");
    const scope = { organizationId, projectId: input.projectId, configSetId: input.configSetId,
      revisionId: revision.id, current: revision.current, enablementSourceBase: revision.enablementSourceBase };
    const properties = await readManagedTopologyProperties(tx, { ...scope, logicalNodeId: input.logicalNodeId });
    const defaults = input.logicalNodeId && properties.length ? [] :
      await driverDefaultNodeIds(tx, { ...scope, logicalNodeId: input.logicalNodeId }, getRootPostgresPool(db));
    const logicalNodeIds = input.logicalNodeId ? [input.logicalNodeId] : [...new Set([
      ...properties.map(property => property.logicalNodeId), ...defaults
    ])];
    const nodeRows = logicalNodeIds.length ? await listManagedTopologyNodes(tx, revision.id, logicalNodeIds) : [];
    if (input.logicalNodeId && !properties.length && !defaults.length) {
      // One proven descendant admits its structural ancestor. An unknown ID
      // never loads other instances or their property/source/status payloads.
      if (!nodeRows.length || !(await readManagedTopologyProperties(tx, {
        ...scope, logicalNodeId: input.logicalNodeId, proveAncestor: true
      })).length) throw new ApiError("NOT_FOUND", "Node was not found in the managed device tree.");
    }
    const nodes = await buildManagedTopology(tx, revision.id, nodeRows, properties, input.logicalNodeId);
    const diagnostics = input.logicalNodeId ? [] : topologyDiagnostics(await listRevisionDiagnostics(tx, revision.id));
    const primaryDtsSource = input.logicalNodeId ? undefined : await getRevisionPrimaryDtsSource(tx, revision.id);
    return { view: EFFECTIVE_TOPOLOGY_VIEW, scope: "managed" as const, revisionId: revision.id,
      configSetId: input.configSetId, projectId: input.projectId, status: revision.status,
      incompleteBase: revision.incompleteBase, diagnostics, nodes, ...(primaryDtsSource && { primaryDtsSource }) };
  });
}

export async function getTopology(
  db: Database,
  auth: AuthContext,
  input: TopologyInput
) {
  requireCanView(auth);
  if (input.scope === "managed") return getManagedTopology(db, parameterOrganizationId(auth), input);
  const revision = CURRENT_REVISION_ALIASES.has(input.revisionId)
    ? await getLatestConfigRevision(db, {
        organizationId: parameterOrganizationId(auth),
        projectId: input.projectId,
        configSetId: input.configSetId
      })
    : await getConfigRevisionById(db, {
        organizationId: parameterOrganizationId(auth),
        projectId: input.projectId,
        configSetId: input.configSetId,
        revisionId: input.revisionId
      });
  if (!revision) {
    throw new ApiError("NOT_FOUND", "Config revision was not found.", {
      projectId: input.projectId,
      configSetId: input.configSetId,
      revisionId: input.revisionId
    });
  }

  const members = await listConfigRevisionMembers(db, revision.id);
  const incompleteBase = !members.some((member) => member.role === "base");
  const diagnostics = topologyDiagnostics(await listRevisionDiagnostics(db, revision.id));

  if (input.view === "source") {
    const source = await listSourceTopology(db, revision.id);
    return {
      view: "source" as const,
      revisionId: revision.id,
      configSetId: revision.configSetId,
      projectId: revision.projectId,
      status: revision.status,
      incompleteBase,
      diagnostics,
      nodes: source.nodes
    };
  }

  const effective = await listEffectiveTopology(db, revision.id);
  return {
    view: EFFECTIVE_TOPOLOGY_VIEW,
    revisionId: revision.id,
    configSetId: revision.configSetId,
    projectId: revision.projectId,
    status: revision.status,
    incompleteBase,
    diagnostics,
    nodes: effective.nodes
  };
}

export async function getRevisionIncludeSources(db: Database, auth: AuthContext, scope: {
  projectId: string; configSetId: string; revisionId: string;
}) {
  requireCanView(auth);
  const result = await db.query<{includeResolutions: ProjectIncludeResolution[] | null}>(
    'select include_resolutions as "includeResolutions" from public.dts_config_revisions where organization_id=$1 and project_id=$2 and config_set_id=$3 and id=$4',
    [parameterOrganizationId(auth), scope.projectId, scope.configSetId, scope.revisionId],
  );
  const item = result.rows[0];
  if (!item) throw new ApiError("NOT_FOUND", "所选项目配置修订不存在。");
  return item;
}

export async function listConfigRevisions(
  db: Database,
  auth: AuthContext,
  input: { projectId: string; configSetId: string }
) {
  requireCanView(auth);
  const project = await getProjectById(db, {
    organizationId: parameterOrganizationId(auth),
    projectId: input.projectId
  });
  if (!project) {
    throw new ApiError("NOT_FOUND", "Project was not found for this organization.", {
      projectId: input.projectId
    });
  }
  const configSet = await getConfigSetById(db, {
    organizationId: parameterOrganizationId(auth),
    configSetId: input.configSetId
  });
  if (!configSet || configSet.projectId !== input.projectId) {
    throw new ApiError("NOT_FOUND", "Config set was not found.", {
      projectId: input.projectId,
      configSetId: input.configSetId
    });
  }
  const items = await listConfigRevisionRows(db, {
    organizationId: parameterOrganizationId(auth),
    projectId: input.projectId,
    configSetId: input.configSetId
  });
  return { items };
}

export async function listProjectBindings(
  db: Database,
  auth: AuthContext,
  input: { projectId: string; revisionId?: string }
): Promise<{ items: ProjectBindingDto[] }> {
  requireCanView(auth);
  const project = await getProjectById(db, {
    organizationId: parameterOrganizationId(auth),
    projectId: input.projectId
  });
  if (!project) {
    throw new ApiError("NOT_FOUND", "Project was not found for this organization.", {
      projectId: input.projectId
    });
  }
  const rows = await listProjectBindingRows(db, {
    organizationId: parameterOrganizationId(auth),
    projectId: input.projectId,
    revisionId: input.revisionId
  });

  const items = rows.map((row) =>
    projectBindingDtoSchema.parse({
      id: row.id,
      parameterSpecId: row.parameterSpecId,
      parameterSpecVersionId: row.parameterSpecVersionId,
      propertyKey: row.propertyKey,
      driverModule: row.driverModule,
      logicalNodeId: row.logicalNodeId,
      instanceName: row.instanceName,
      locator: row.locator,
      effectiveValue: toEffectiveValue(row.typedValue),
      rawValue: row.rawValue,
      schemaState: toSchemaState(row.schemaState),
      policyState: toPolicyState(row.policyState),
      moduleId: row.moduleId,
      displayName: row.displayName,
      description: row.description,
      documentation: row.documentation
    })
  );

  return { items };
}

export async function listIdentityMappingTasks(
  db: Database,
  auth: AuthContext,
  input: { projectId?: string; configRevisionId?: string; status?: "open" | "resolved" | "dismissed" | "new_identity" } = {}
) {
  requireCanView(auth);
  if (input.projectId) {
    const project = await getProjectById(db, {
      organizationId: parameterOrganizationId(auth),
      projectId: input.projectId
    });
    if (!project) {
      throw new ApiError("NOT_FOUND", "Project was not found for this organization.", {
        projectId: input.projectId
      });
    }
  }
  const items = await listIdentityMappingTaskRows(db, {
    organizationId: parameterOrganizationId(auth),
    projectId: input.projectId,
    configRevisionId: input.configRevisionId,
    status: input.status
  });
  return {
    items: items.map((item) => ({
      id: item.id,
      projectId: item.projectId,
      configRevisionId: item.configRevisionId,
      previousLogicalNodeId: item.previousLogicalNodeId,
      candidateLogicalNodeIds: item.candidateLogicalNodeIds,
      candidateCount: item.candidateLogicalNodeIds.length,
      evidence: item.evidence ?? {},
      taskKind: item.taskKind,
      status: item.status,
      reason: item.reason,
      createdAt: item.createdAt,
      resolvedAt: item.resolvedAt
    }))
  };
}

export type BindingHistoryItem = {
  id: string;
  actor?: string | null;
  changedAt: string;
  fromRawValue?: string | null;
  toRawValue?: string | null;
  bindingId?: string;
  definitionId?: string;
  definitionRevisionId?: string;
  effectiveRevisionId?: string;
  currentValueId?: string;
  sourceOccurrenceId?: string | null;
  sourceIdentity?: string | null;
  sourceRef?: string | null;
  configSetId?: string | null;
  fileId?: string | null;
  fileVersionId?: string | null;
  fileName?: string | null;
  sourceLocator?: Record<string, unknown> | null;
  sourceAvailable?: boolean;
  valueState?: "present" | "deleted" | null;
  oldDefinitionRevisionId?: string | null;
  newDefinitionRevisionId?: string | null;
  oldCurrentValueId?: string | null;
  newCurrentValueId?: string | null;
  reason?: string;
  successAuditRef?: string;
  catalogReleaseId?: string;
  recordedAt?: string;
};

/**
 * Per-binding change history sourced from the canonical Binding/value event
 * owner. Legacy topology revisions are archived and never used as a fallback.
 */
export async function getBindingHistory(
  db: Database,
  auth: AuthContext,
  input: { projectId: string; bindingId: string }
): Promise<{ items: BindingHistoryItem[] }> {
  requireCanView(auth);
  const project = await getProjectById(db, {
    organizationId: parameterOrganizationId(auth),
    projectId: input.projectId
  });
  if (!project) {
    throw new ApiError("NOT_FOUND", "Project was not found for this organization.", {
      projectId: input.projectId
    });
  }
  requireCanViewProject(auth, input.projectId);

  const events = await readCanonicalBindingChangeHistory(canonicalHistoryReader(db), {
    organizationId: parameterOrganizationId(auth),
    projectId: input.projectId,
    bindingId: input.bindingId,
  });
  if (events === null) {
    return rejectLegacyTopologyBinding(db, { bindingId: input.bindingId });
  }

  const valueIds = events.flatMap((event) => [event.oldCurrentValueId, event.newCurrentValueId])
    .filter((id): id is string => Boolean(id));
  const values = await listCanonicalBindingHistoryValueRows(db, {
    organizationId: parameterOrganizationId(auth),
    projectId: input.projectId,
    bindingId: input.bindingId,
    valueIds,
  });
  const valuesById = new Map(values.map((value) => [value.id, value]));
  for (const valueId of valueIds) {
    if (!valuesById.has(valueId)) {
      throw new ApiError("CONFLICT", "Canonical history value is unavailable for this binding.", {
        bindingId: input.bindingId,
        valueId,
      });
    }
  }

  const auditRefs = [...new Set(events.map((event) => event.successAuditRef).filter(Boolean))];
  const auditActors = auditRefs.length ? await db.query<{ id: string; actor: string | null }>(
    `select audit.id,
       case when audit.historical_attribution->'actors'->'actor_user_id'->>'source' = 'legacy-current'
         then (audit.historical_attribution->'actors'->'actor_user_id'->>'name') || '（迁移时名称）'
         else audit.historical_attribution->'actors'->'actor_user_id'->>'name' end as actor
       from audit_events audit
      where audit.organization_id = $1
        and audit.project_id = $2
        and audit.id = any($3::text[])`,
    [parameterOrganizationId(auth), input.projectId, auditRefs]
  ) : { rows: [] };
  const actorByAuditRef = new Map(auditActors.rows.map((event) => [event.id, event.actor]));

  return {
    items: events.map((event): BindingHistoryItem => {
      const oldValue = event.oldCurrentValueId ? valuesById.get(event.oldCurrentValueId) : undefined;
      const newValue = event.newCurrentValueId ? valuesById.get(event.newCurrentValueId) : undefined;
      const source = newValue ?? oldValue;
      const effectiveRevisionId = event.newDefinitionRevisionId ?? event.oldDefinitionRevisionId ?? undefined;
      const definitionRevisionId = source?.definitionRevisionId ?? effectiveRevisionId;
      const currentValueId = event.newCurrentValueId ?? event.oldCurrentValueId ?? undefined;
      return {
        id: event.id,
        changedAt: event.createdAt,
        actor: actorByAuditRef.get(event.successAuditRef) ?? null,
        recordedAt: event.createdAt,
        fromRawValue: oldValue?.rawValue ?? null,
        toRawValue: newValue?.rawValue ?? null,
        bindingId: event.bindingId,
        definitionId: event.definitionId,
        definitionRevisionId,
        effectiveRevisionId,
        currentValueId,
        sourceOccurrenceId: source?.sourceOccurrenceId ?? null,
        sourceIdentity: source?.sourceIdentity ?? null,
        sourceRef: source?.sourceRef ?? null,
        configSetId: source?.configSetId ?? null,
        fileId: source?.fileId ?? null,
        fileVersionId: source?.fileVersionId ?? null,
        fileName: source?.fileName ?? null,
        sourceLocator: source?.sourceLocator ?? null,
        sourceAvailable: source?.sourceAvailable ?? false,
        valueState: event.valueState,
        oldDefinitionRevisionId: event.oldDefinitionRevisionId,
        newDefinitionRevisionId: event.newDefinitionRevisionId,
        oldCurrentValueId: event.oldCurrentValueId,
        newCurrentValueId: event.newCurrentValueId,
        reason: event.reason,
        successAuditRef: event.successAuditRef,
        catalogReleaseId: event.catalogReleaseId,
      };
    }),
  };
}

export type BindingCompareItem = {
  projectId: string;
  projectName: string;
  rawValue: string;
  moduleName?: string | null;
  driverModule?: string | null;
  bindingId?: string;
  definitionId?: string;
  definitionRevisionId?: string;
  effectiveRevisionId?: string;
  currentValueId?: string;
  sourceOccurrenceId?: string;
  sourceIdentity?: string;
  sourceRef?: string;
  configSetId?: string | null;
  fileId?: string | null;
  fileVersionId?: string | null;
  fileName?: string | null;
  sourceLocator?: Record<string, unknown> | null;
  sourceAvailable?: boolean;
  valueState?: "present" | "deleted";
};

/**
 * Compare current canonical bindings by Definition identity. Each peer retains
 * its own effective DefinitionRevision; same-project sibling source instances
 * remain visible, and only the requested Binding is excluded.
 */
export async function getBindingCompare(
  db: Database,
  auth: AuthContext,
  input: { projectId: string; bindingId: string }
): Promise<{ items: BindingCompareItem[] }> {
  requireCanView(auth);
  const project = await getProjectById(db, {
    organizationId: parameterOrganizationId(auth),
    projectId: input.projectId
  });
  if (!project) {
    throw new ApiError("NOT_FOUND", "Project was not found for this organization.", {
      projectId: input.projectId
    });
  }
  requireCanViewProject(auth, input.projectId);

  const rows = await db.transaction(async (tx) => {
    await tx.query("set transaction isolation level repeatable read read only");
    await disableBindingReadJit(tx);
    return listCanonicalBindingCompareRows(tx, {
      organizationId: parameterOrganizationId(auth),
      projectId: input.projectId,
      bindingId: input.bindingId,
      visibleProjectIds: null,
    });
  });
  if (rows === null) {
    return rejectLegacyTopologyBinding(db, { bindingId: input.bindingId });
  }

  return {
    items: rows.map((row): BindingCompareItem => ({
      projectId: row.projectId,
      projectName: row.projectName,
      rawValue: row.rawValue,
      moduleName: row.moduleName,
      driverModule: row.driverModule,
      bindingId: row.bindingId,
      definitionId: row.definitionId,
      definitionRevisionId: row.definitionRevisionId,
      effectiveRevisionId: row.effectiveRevisionId,
      currentValueId: row.currentValueId,
      sourceOccurrenceId: row.sourceOccurrenceId,
      sourceIdentity: row.sourceIdentity,
      sourceRef: row.sourceRef,
      configSetId: row.configSetId,
      fileId: row.fileId,
      fileVersionId: row.fileVersionId,
      fileName: row.fileName,
      sourceLocator: row.sourceLocator,
      sourceAvailable: row.sourceAvailable,
      valueState: row.valueState,
    })),
  };
}

export type ValidateConfigRevisionDeps = {
  objectStore?: ObjectStore;
  toolchain?: DtsToolchainRunner;
};

type ValidateFailureCode =
  | "empty-config-set"
  | "open-mapping"
  | "open-review"
  | "dismissed-review"
  | "schema-policy-blocker"
  | "unreviewed-driver-tip"
  | "effective-driver-definition"
  | "resolve-failed"
  | "toolchain-unavailable"
  | "version-mismatch"
  | "compile-failed"
  | "schema-failed"
  | "overlay-order"
  | "path-escape"
  | "timeout"
  | "missing-content"
  | typeof MANIFEST_NEEDS_REVIEW_FAILURE_CODE;

async function countSchemaPolicyBlockers(db: Queryable, configRevisionId: string): Promise<number> {
  const result = await db.query<{ count: string }>(
    `
    select count(*)::text as count
    from project_parameter_binding_revisions
    where config_revision_id = $1
      and (
        schema_state = 'invalid'
        or policy_state = 'fail'
      )
    `,
    [configRevisionId]
  );
  return Number(result.rows[0]?.count ?? 0);
}

async function loadMemberContent(
  member: ConfigRevisionMemberRow,
  objectStore: ObjectStore | undefined
): Promise<string | null> {
  if (member.parsedIndex && typeof member.parsedIndex === "object" && !Array.isArray(member.parsedIndex)) {
    const sourceText = (member.parsedIndex as Record<string, unknown>).sourceText;
    if (typeof sourceText === "string") {
      return sourceText;
    }
  }
  if (!objectStore) {
    return null;
  }
  try {
    const bytes = await objectStore.get(member.storageKey);
    return bytes.toString("utf8");
  } catch {
    return null;
  }
}

function toPersistedDiagnostics(
  diagnostics: Array<{
    code?: string;
    severity?: "error" | "warning" | "info";
    stage?: string;
    message: string;
    fileName?: string;
    file?: string;
    line?: number;
  }>,
  defaultStage: string,
  defaultCode: string
): PersistedValidationDiagnostic[] {
  return diagnostics.map((diagnostic) => ({
    id: randomUUID(),
    code: (diagnostic.code ?? defaultCode) as PersistedValidationDiagnostic["code"],
    severity: (diagnostic.severity ?? "error") as PersistedValidationDiagnostic["severity"],
    stage: diagnostic.stage ?? defaultStage,
    message: diagnostic.message,
    fileName: diagnostic.fileName ?? diagnostic.file ?? "<validation>",
    startLine: diagnostic.line
  }));
}

async function persistFailedValidation(
  db: Database,
  auth: AuthContext,
  input: {
    revisionId: string;
    projectId: string;
    configSetId: string;
    stage: string;
    failureCode: ValidateFailureCode;
    diagnostics: PersistedValidationDiagnostic[];
    toolchain?: Record<string, unknown>;
    artifactHashes?: Record<string, unknown>;
    currentStatus?: string;
  },
  context: AuditCorrelationContext
) {
  const runId = randomUUID();
  // Run record, revision status, and audit commit together (ADR-0027); previously
  // each write auto-committed and a mid-sequence failure left partial evidence.
  const nextStatus = await withAuditedWrite(db, parameterInvocation(auth) ?? createUserInvocation(auth), { requestId: context.requestId ?? randomUUID() }, async (tx) => {
    await insertValidationRun(tx, {
      id: runId,
      organizationId: parameterOrganizationId(auth),
      configRevisionId: input.revisionId,
      stage: input.stage,
      status: "failed",
      toolchain: input.toolchain ?? {},
      artifactHashes: input.artifactHashes ?? {}
    });
    if (input.diagnostics.length > 0) {
      await insertValidationDiagnostics(tx, runId, input.diagnostics);
    }

    const currentStatus =
      (input.currentStatus as ConfigRevisionStatus | undefined) ??
      (
        await tx.query<{ status: ConfigRevisionStatus }>(
          `select status from dts_config_revisions where id = $1`,
          [input.revisionId]
        )
      ).rows[0]?.status ??
      "resolved";
    const next = clearStatusAfterValidationFailure(currentStatus, input.failureCode);
    if (next !== currentStatus) {
      await updateConfigRevisionStatus(tx, {
        id: input.revisionId,
        status: next,
        resolvedAt: new Date().toISOString()
      });
    }

    await writeGovernanceAudit(
      asAuditTx(tx),
      parameterInvocation(auth) ?? createUserInvocation(auth),
      {
        action: "config-revision-validated",
        projectId: input.projectId,
        targetType: "dts-config-revision",
        targetId: input.revisionId,
        metadata: {
          validationRunId: runId,
          configRevisionId: input.revisionId,
          configSetId: input.configSetId,
          stage: input.stage,
          status: "failed",
          failureCode: input.failureCode,
          revisionStatus: next,
          artifactHashes: input.artifactHashes ?? {}
        }
      },
      context
    );
    return { result: next, audit: null };
  });
  return {
    id: runId,
    status: "failed" as const,
    stage: input.stage,
    failureCode: input.failureCode,
    artifactHashes: input.artifactHashes ?? {},
    diagnostics: input.diagnostics.map((diagnostic) => ({
      code: diagnostic.code,
      severity: diagnostic.severity,
      stage: diagnostic.stage,
      message: diagnostic.message,
      fileName: diagnostic.fileName,
      ...(diagnostic.startLine !== undefined && { startLine: diagnostic.startLine })
    }))
  };
}

/**
 * Fail-closed production validate: load revision Config Set → resolve → toolchain
 * (dtc/fdtoverlay/dt-validate with pinned versions) → mapping/review/schema blockers.
 * Only marks the revision `validated` when every gate passes.
 */
export async function validateConfigRevision(
  db: Database,
  auth: AuthContext,
  input: { projectId: string; revisionId: string; stage?: string },
  context: AuditCorrelationContext = {},
  deps: ValidateConfigRevisionDeps = {}
) {
  requireCanAdmin(auth);

  const revision = await getConfigRevisionById(db, {
    organizationId: parameterOrganizationId(auth),
    projectId: input.projectId,
    revisionId: input.revisionId
  });
  if (!revision) {
    throw new ApiError("NOT_FOUND", "Config revision was not found.", {
      projectId: input.projectId,
      revisionId: input.revisionId
    });
  }

  if (await isConfigRevisionSourcePinned(db, revision.id)) {
    throw pinnedSourceGraphConflict();
  }

  const stage = input.stage ?? "toolchain";
  const members = await listConfigRevisionMembers(db, revision.id);

  const manifestGate = assertManifestStateReady(revision.manifestState);
  if (manifestGate) {
    return persistFailedValidation(
      db,
      auth,
      {
        revisionId: revision.id,
        projectId: revision.projectId,
        configSetId: revision.configSetId,
        stage: "manifest",
        failureCode: MANIFEST_NEEDS_REVIEW_FAILURE_CODE,
        currentStatus: revision.status,
        diagnostics: toPersistedDiagnostics(
          [
            {
              code: MANIFEST_NEEDS_REVIEW_FAILURE_CODE,
              severity: "error",
              stage: "manifest",
              message: manifestGate.message,
              fileName: "<config-set>",
            },
          ],
          "manifest",
          MANIFEST_NEEDS_REVIEW_FAILURE_CODE,
        ),
      },
      context,
    );
  }

  if (members.length === 0) {
    return persistFailedValidation(
      db,
      auth,
      {
        revisionId: revision.id,
        projectId: revision.projectId,
        configSetId: revision.configSetId,
        stage,
        failureCode: "empty-config-set",
        diagnostics: toPersistedDiagnostics(
          [
            {
              code: "empty-config-set",
              severity: "error",
              stage,
              message: "Config revision has an empty Config Set; release validation fails closed.",
              fileName: "<config-set>"
            }
          ],
          stage,
          "empty-config-set"
        )
      },
      context
    );
  }

  const singletonConflicts = await countSingletonCardinalityConflicts(db, {
    organizationId: parameterOrganizationId(auth),
    projectId: revision.projectId,
    configRevisionId: revision.id
  });
  const openMappings = await countBlockingIdentityMappingTasksForRevision(db, {
    organizationId: parameterOrganizationId(auth),
    configRevisionId: revision.id
  });
  if (openMappings > 0 || singletonConflicts > 0 || revision.status === "needs_mapping") {
    return persistFailedValidation(
      db,
      auth,
      {
        revisionId: revision.id,
        projectId: revision.projectId,
        configSetId: revision.configSetId,
        stage,
        failureCode: "open-mapping",
        diagnostics: toPersistedDiagnostics(
          [
            {
              code: "open-mapping",
              severity: "error",
              stage: "identity",
              message: `Blocking identity/cardinality conflicts remain (${openMappings + singletonConflicts}); validation fails closed.`,
              fileName: "<identity>"
            }
          ],
          "identity",
          "open-mapping"
        )
      },
      context
    );
  }

  const openReviews = await countOpenSpecReviewTasksForRevision(db, {
    organizationId: parameterOrganizationId(auth),
    projectId: revision.projectId,
    configRevisionId: revision.id,
    excludePropertyKeys: listStructuralPropertyKeys(),
  });
  if (openReviews > 0) {
    return persistFailedValidation(
      db,
      auth,
      {
        revisionId: revision.id,
        projectId: revision.projectId,
        configSetId: revision.configSetId,
        stage,
        failureCode: "open-review",
        diagnostics: toPersistedDiagnostics(
          [
            {
              code: "open-review",
              severity: "error",
              stage: "review",
              message: `Open parameter spec review tasks remain (${openReviews}); validation fails closed.`,
              fileName: "<review>"
            }
          ],
          "review",
          "open-review"
        )
      },
      context
    );
  }

  // Dismissed reviews never pretend a property matched; release stays fail-closed.
  const dismissedReviews = await countDismissedSpecBlockersForRevision(db, {
    organizationId: parameterOrganizationId(auth),
    projectId: revision.projectId,
    configRevisionId: revision.id
  });
  if (dismissedReviews > 0) {
    return persistFailedValidation(
      db,
      auth,
      {
        revisionId: revision.id,
        projectId: revision.projectId,
        configSetId: revision.configSetId,
        stage,
        failureCode: "dismissed-review",
        diagnostics: toPersistedDiagnostics(
          [
            {
              code: "dismissed-review",
              severity: "error",
              stage: "review",
              message: `Dismissed parameter spec reviews remain without bindings (${dismissedReviews}); validation fails closed.`,
              fileName: "<review>"
            }
          ],
          "review",
          "dismissed-review"
        )
      },
      context
    );
  }

  const schemaPolicyBlockers = await countSchemaPolicyBlockers(db, revision.id);
  if (schemaPolicyBlockers > 0) {
    return persistFailedValidation(
      db,
      auth,
      {
        revisionId: revision.id,
        projectId: revision.projectId,
        configSetId: revision.configSetId,
        stage,
        failureCode: "schema-policy-blocker",
        diagnostics: toPersistedDiagnostics(
          [
            {
              code: "schema-policy-blocker",
              severity: "error",
              stage: "schema",
              message: `Schema/policy blockers remain on binding revisions (${schemaPolicyBlockers}).`,
              fileName: "<schema>"
            }
          ],
          "schema",
          "schema-policy-blocker"
        )
      },
      context
    );
  }

  const files = new Map<string, { fileVersionId: string; content: string }>();
  const memberDtos = members.map((member) => ({
    fileId: member.fileId,
    fileVersionId: member.fileVersionId,
    fileName: member.fileName,
    role: member.role as import("./types").ConfigRevisionManifestMember["role"],
    sortOrder: member.sortOrder,
    content: "",
  }));

  for (const member of members) {
    const content = await loadMemberContent(member, deps.objectStore);
    if (content == null) {
      return persistFailedValidation(
        db,
        auth,
        {
          revisionId: revision.id,
          projectId: revision.projectId,
          configSetId: revision.configSetId,
          stage,
          failureCode: "missing-content",
          currentStatus: revision.status,
          diagnostics: toPersistedDiagnostics(
            [
              {
                code: "missing-content",
                severity: "error",
                stage,
                message: `Unable to load content for ${member.fileName} (file version ${member.fileVersionId}).`,
                fileName: member.fileName
              }
            ],
            stage,
            "missing-content"
          )
        },
        context
      );
    }
    files.set(member.fileName, { fileVersionId: member.fileVersionId, content });
    const dto = memberDtos.find((item) => item.fileVersionId === member.fileVersionId);
    if (dto) dto.content = content;
  }

  // Prefer persisted revision manifest; never invent entry from arbitrary first file.
  const persistedEntry = revision.entryFile;
  const persistedIncludes = revision.includeSearchPaths;
  const persistedOverlays = revision.overlayOrder;
  const fallbackOverlayOrder = members
    .filter((member) => member.role === "overlay")
    .sort((a, b) => a.sortOrder - b.sortOrder || a.fileName.localeCompare(b.fileName))
    .map((member) => member.fileName);

  const normalized = normalizePersistedManifest({
    entryFile: persistedEntry ?? "",
    includeSearchPaths: persistedIncludes ?? [],
    overlayOrder: persistedOverlays && persistedOverlays.length > 0 ? persistedOverlays : fallbackOverlayOrder,
    members: memberDtos,
  });

  if (!normalized.ok) {
    const failureCode =
      normalized.failure.code === "missing-base" || normalized.failure.code === "missing-entry-file"
        ? ("empty-config-set" as ValidateFailureCode)
        : ("resolve-failed" as ValidateFailureCode);
    return persistFailedValidation(
      db,
      auth,
      {
        revisionId: revision.id,
        projectId: revision.projectId,
        configSetId: revision.configSetId,
        stage,
        failureCode,
        currentStatus: revision.status,
        diagnostics: toPersistedDiagnostics(
          [
            {
              code: normalized.failure.code,
              severity: "error",
              stage,
              message: normalized.failure.message,
              fileName: "<config-set>"
            }
          ],
          stage,
          normalized.failure.code
        )
      },
      context
    );
  }

  if (files.size === 0) {
    return persistFailedValidation(
      db,
      auth,
      {
        revisionId: revision.id,
        projectId: revision.projectId,
        configSetId: revision.configSetId,
        stage,
        failureCode: "empty-config-set",
        currentStatus: revision.status,
        diagnostics: toPersistedDiagnostics(
          [
            {
              code: "empty-config-set",
              severity: "error",
              stage,
              message: "Config revision has no resolvable DTS entry file.",
              fileName: "<config-set>"
            }
          ],
          stage,
          "empty-config-set"
        )
      },
      context
    );
  }

  const entryFile = normalized.manifest.entryFile;
  const overlayOrder = normalized.manifest.overlayOrder;
  const includeSearchPaths = normalized.manifest.includeSearchPaths;

  const platformPackageMounts = await loadDtsPlatformMounts(db, revision.organizationId, revision.platformVersionId, revision.id);
  const resolved = await resolveDtsConfigSetAsync({
    entryFile,
    platformPackageMounts,
    includeSearchPaths,
    overlayOrder,
    preprocessing: revision.preprocessing,
    files
  });
  const resolveErrors = resolved.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
  if (resolveErrors.length > 0) {
    return persistFailedValidation(
      db,
      auth,
      {
        revisionId: revision.id,
        projectId: revision.projectId,
        configSetId: revision.configSetId,
        stage: "resolve",
        failureCode: "resolve-failed",
        diagnostics: toPersistedDiagnostics(
          resolveErrors.map((diagnostic) => ({
            code: diagnostic.code,
            severity: diagnostic.severity,
            stage: "resolve",
            message: diagnostic.message,
            fileName: diagnostic.fileName
          })),
          "resolve",
          "resolve-failed"
        )
      },
      context
    );
  }

  const toolchain = deps.toolchain ?? createDtsToolchainRunner();
  const toolchainFiles = new Map<string, { content: string }>();
  for (const [name, file] of files) {
    toolchainFiles.set(name, { content: file.content });
  }

  const toolchainResult = await toolchain.validate(
    {
      defines: revision.preprocessing?.defines,
      preparedSources: resolved.preprocessing,
      frozenPreprocessing: revision.preprocessing ?? undefined,
      platformPackageMounts,
      entryFile,
      includeSearchPaths,
      overlayOrder,
      files: toolchainFiles,
      formerRootOverlayFiles: await loadFormerRootOverlayFiles(db, revision.configSetId,
        members.map((member) => ({ fileId: member.fileId, sourceName: member.fileName })), overlayOrder)
    },
    { mode: "release" }
  );

  const toolchainPayload = {
    dtc: toolchainResult.compiler.dtc,
    fdtoverlay: toolchainResult.compiler.fdtoverlay,
    dtschema: toolchainResult.compiler.dtschema
  };
  const artifactHashes = {
    ...toolchainResult.artifacts,
    revisionId: revision.id,
    entryFile,
    overlayOrder
  };

  const catalog = await loadRegisteredDtsCatalog(db, revision.organizationId);
  const valueDiagnostics = catalog ? await registeredDtsValueDiagnostics(db, revision.organizationId, catalog, resolved.effective, files) : [];
  if (!toolchainResult.ok || valueDiagnostics.length) {
    const failureCode = (toolchainResult.ok ? "schema-failed" : toolchainResult.failureCode ?? "compile-failed") as ValidateFailureCode;
    return persistFailedValidation(
      db,
      auth,
      {
        revisionId: revision.id,
        projectId: revision.projectId,
        configSetId: revision.configSetId,
        stage,
        failureCode,
        diagnostics: [...toPersistedDiagnostics(
          toolchainResult.diagnostics.map((diagnostic: DtsToolchainDiagnostic) => ({
            code: diagnostic.code ?? failureCode,
            severity: diagnostic.severity,
            stage: diagnostic.stage ?? "toolchain",
            message: diagnostic.message,
            file: diagnostic.file,
            line: diagnostic.line
          })),
          "toolchain",
          failureCode
        ), ...toPersistedDiagnostics(valueDiagnostics, "schema", "definition-value-constraint")],
        toolchain: toolchainPayload,
        artifactHashes
      },
      context
    );
  }

  // Catalog identity is the final release gate after syntax/toolchain checks.
  // This preserves the existing failure precedence (for example a missing dtc
  // remains `toolchain-unavailable`) while still refusing to mark a revision
  // validated when any recognized driver definition is incomplete.
  const catalogVerification = await verifyEffectiveDriverParameterDefinitions(db, {
    organizationId: parameterOrganizationId(auth),
    configRevisionId: revision.id,
  });
  const unreviewedDriverTips =
    catalogVerification.checks.find((check) => check.code === "unreviewed-driver-tip")?.count ?? 0;
  if (unreviewedDriverTips > 0) {
    return persistFailedValidation(
      db,
      auth,
      {
        revisionId: revision.id,
        projectId: revision.projectId,
        configSetId: revision.configSetId,
        stage,
        failureCode: "unreviewed-driver-tip",
        diagnostics: toPersistedDiagnostics(
          [
            {
              code: "unreviewed-driver-tip",
              severity: "error",
              stage: "schema",
              message: `Recognized vendor-backed parameter tips remain unreviewed (${unreviewedDriverTips}); validation fails closed.`,
              fileName: "<parameter-catalog>",
            },
          ],
          "schema",
          "unreviewed-driver-tip",
        ),
      },
      context,
    );
  }

  const effectiveDefinitionBlockers = catalogVerification.checks.filter(
    (check) => check.code !== "unreviewed-driver-tip" && check.count > 0,
  );
  if (effectiveDefinitionBlockers.length > 0) {
    return persistFailedValidation(
      db,
      auth,
      {
        revisionId: revision.id,
        projectId: revision.projectId,
        configSetId: revision.configSetId,
        stage,
        failureCode: "effective-driver-definition",
        diagnostics: toPersistedDiagnostics(
          [
            {
              code: "effective-driver-definition",
              severity: "error",
              stage: "catalog",
              message: `Effective driver definition blockers remain: ${effectiveDefinitionBlockers
                .map((check) => `${check.code}=${check.count}`)
                .join(", ")}.`,
              fileName: "<parameter-catalog>",
            },
          ],
          "catalog",
          "effective-driver-definition",
        ),
      },
      context,
    );
  }

  const runId = randomUUID();
  // Run record, revision status, and audit commit together (ADR-0027); the toolchain
  // execution above deliberately stays outside the transaction.
  await withAuditedWrite(db, parameterInvocation(auth) ?? createUserInvocation(auth), { requestId: context.requestId ?? randomUUID() }, async (tx) => {
    await insertValidationRun(tx, {
      id: runId,
      organizationId: parameterOrganizationId(auth),
      configRevisionId: revision.id,
      stage,
      status: "passed",
      toolchain: toolchainPayload,
      artifactHashes
    });

    if (toolchainResult.diagnostics.length > 0) {
      await insertValidationDiagnostics(
        tx,
        runId,
        toPersistedDiagnostics(
          toolchainResult.diagnostics.map((diagnostic) => ({
            code: diagnostic.code ?? "toolchain",
            severity: diagnostic.severity,
            stage: diagnostic.stage ?? "toolchain",
            message: diagnostic.message,
            file: diagnostic.file,
            line: diagnostic.line
          })),
          "toolchain",
          "toolchain"
        )
      );
    }

    await updateConfigRevisionStatus(tx, {
      id: revision.id,
      status: "validated",
      resolvedAt: new Date().toISOString()
    });

    await writeGovernanceAudit(
      asAuditTx(tx),
      parameterInvocation(auth) ?? createUserInvocation(auth),
      {
        action: "config-revision-validated",
        projectId: revision.projectId,
        targetType: "dts-config-revision",
        targetId: revision.id,
        metadata: {
          validationRunId: runId,
          configRevisionId: revision.id,
          configSetId: revision.configSetId,
          stage,
          status: "passed",
          toolchain: toolchainPayload,
          artifactHashes
        }
      },
      context
    );
    return { result: undefined, audit: null };
  });

  return {
    id: runId,
    status: "passed" as const,
    stage,
    artifactHashes,
    toolchain: toolchainPayload,
    ...(toolchainResult.diagnostics.length > 0 ? { requiresConfirmation: true } : {})
  };
}



export type CreateNodeEnablementDraftServiceResult = NodeEnablementDraftResult;

/**
 * Org-isolated node enablement draft API: status writeback via shared tip pipeline.
 */
export async function createNodeEnablementDraft(
  db: Database,
  auth: AuthContext,
  input: {
    projectId: string;
  } & CreateNodeEnablementDraftBody,
  deps: CreateBindingDraftDeps = {},
  context: TrustedSensitiveNodeWriteContext
): Promise<CreateNodeEnablementDraftServiceResult> {
  requireCanEdit(auth, input.projectId);

  const project = await getProjectById(db, {
    organizationId: parameterOrganizationId(auth),
    projectId: input.projectId
  });
  if (!project) {
    throw new ApiError("NOT_FOUND", "Project was not found for this organization.", {
      projectId: input.projectId
    });
  }

  return createNodeEnablementDraftEdit(
    db,
    auth,
    {
      projectId: input.projectId,
      logicalNodeId: input.logicalNodeId,
      baseRevisionId: input.baseRevisionId,
      target: input.target,
      reason: input.reason,
      acknowledgeNonstandard: input.acknowledgeNonstandard,
      spellingOverride: input.spellingOverride
    },
    deps,
    context
  );
}
