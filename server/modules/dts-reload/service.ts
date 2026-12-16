import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { hasMeaningfulDebugChange } from "../../../src/domain/dtsReload/debugValue";

import {
  asAuditTx,
  writeTrustedAuditEventInTx,
  writeTrustedMilestoneAudit
} from "../audit/auditedWrite";
import type { AuthContext } from "../auth/types";
import { grantsDebugPermission } from "../auth/policy";
import { assertTrustedInvocationMatchesScope, type UserInvocationContext, type AgentInvocationContext } from "../auth/trustedInvocation";
import type { DtsValue } from "../dts";
import type { ObjectStore } from "../logs/objectStore";
import {
  getRootPostgresPool,
  isRootDatabase,
  type Database,
  type Queryable
} from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import { reloadCompletionDatabase, requireCurrentReloadLifecycle } from "./lifecycle";
import { loadReloadBaseInput } from "./baseSource";
import { classifyReloadCandidate, normalizeReloadCandidates } from "./candidates";
import { assertDefaultReloadValue, listDefaultReloadRows, reloadTargetReader, type DefaultReloadRow } from "./driverDefaults";
import {
  loadPublishedCatalog,
  payloadToBindingView
} from "../parameter-bindings/catalogProjectValueSync";
import { ParameterDefinitionId } from "../parameter-catalog-contract";
import { loadSourceBindingCohort } from "../parameter-bindings/values/repositories";
import { tryLockDriverRecognitionRead } from "../parameter-modules/recognitionLock";
import type { ProjectValuePayload } from "../parameter-bindings/values";
import {
  describeReloadValueShapeAuthoring,
  inferReloadValueShape,
  resolveReloadValueShape,
  validateAuthoredDebugValue,
  type CandidateValueShape,
  type ReloadAuthoringIssue,
  type ReloadValueShape
} from "./valueShape";
import { assertDebugValueConstraints } from "./constraints";
import {
  generateDebugOverlay,
  groupDebugOverlayTargets,
  type DebugOverlayPropertyBinding
} from "./debugOverlay";
import {
  assertDtsReloadInvocationContext,
  requireDtsReload,
  requireDtsReloadProjectMutation,
  requireDtsReloadUserInvocation,
  requireDtsReloadView,
  type DtsReloadInvocationContext
} from "./policy";
import { runDebugOverlayPreflight, type ReloadBaseInput } from "./preflight";
import {
  clearReloadRunStorageKeys,
  getReloadCandidateRow,
  getReloadRunRow,
  insertReloadRun,
  insertReloadRunTarget,
  listExpiredReloadArtifactRuns,
  listLastReloadByBindingIds,
  listReloadCandidateRows,
  listReloadRunRows,
  listReloadRunTargets,
  readLibraryFingerprint,
  claimReloadRunForDeploy,
  reclaimStaleDeployingReloadRunRows,
  toReloadRunDto,
  updateReloadRunDeployState,
  type LibraryFingerprint,
  type ReloadCandidateRow
} from "./repository";
import {
  applyResidueForDeployTerminal,
  getDeviceResidue
} from "./residue";
import {
  assertSensitiveReloadBatchAllowed,
  matchReloadCandidatesSensitive,
  SENSITIVE_RELOAD_CONFIRMATION_TOKEN,
  type ReloadTargetSensitiveHit
} from "./sensitiveGate";
import {
  bridgeCanonicalDeviceId,
  executeReloadDeploy,
  type DeployReloadDeps,
  type DeployReloadRunInput
} from "./deploy";
import type {
  ReloadCandidateDto,
  ReloadResidueDto,
  ReloadRunDto,
  ReloadRunListCursor,
  ReloadRunListItemDto,
  ReloadRunPurpose,
  ReloadRunStatus,
  ReloadRunTargetDto
} from "./types";
import {
  DEPLOY_RECLAIMED_FAILURE_CODE,
  DTS_RELOAD_CONFIRMATION_TOKEN,
  RELOAD_ARTIFACT_RETENTION_DAYS,
  RELOAD_DEPLOY_RECLAIM_AFTER_MS
} from "./types";

export { RELOAD_ARTIFACT_RETENTION_DAYS } from "./types";

export type DtsReloadServiceContext = DtsReloadInvocationContext;

export type StartReloadRunTargetInput = {
  bindingId: string;
  debugValue: string;
  definitionId?: string;
  definitionRevisionId?: string;
  currentValueId?: string;
  catalogReleaseId?: string;
  configRevisionId?: string;
  sourcePinId?: string;
  sourceOccurrenceId?: string;
  sourceRef?: string;
  sourceFormat?: "dts" | "json";
  sourceLocator?: unknown;
};

export type StartReloadRunInput = {
  projectId: string;
  targets: StartReloadRunTargetInput[];
  confirmationToken?: string;
  purpose?: ReloadRunPurpose;
  /** Required when purpose is restore-baseline — pinned for deploy device checks. */
  deviceId?: string;
  /** Residue source run this restore compensates. */
  restoresSourceRunId?: string;
};

export type RestoreBaselineInput = {
  projectId: string;
  deviceId: string;
  confirmationToken?: string;
};

type ReloadAuditKind =
  | "dts-reload-run-start"
  | "dts-reload-run-blocked"
  | "dts-reload-run-validated"
  | "dts-reload-run-deploy-started"
  | "dts-reload-run-unverifiable"
  | "dts-reload-run-verified"
  | "dts-reload-run-contradicted"
  | "dts-reload-run-failed"
  | "dts-reload-restore-started"
  | "dts-reload-restore-blocked"
  | "dts-reload-restore-validated"
  | "dts-reload-restore-deploy-started"
  | "dts-reload-restore-unverifiable"
  | "dts-reload-restore-verified"
  | "dts-reload-restore-contradicted"
  | "dts-reload-restore-failed";

type ReloadAuditAction =
  | "start"
  | "blocked"
  | "validated"
  | "deploy"
  | "unverifiable"
  | "verified"
  | "contradicted"
  | "failed";

type ResolvedReloadTarget = {
  candidate: ReloadCandidateDto;
  configRevisionId: string | null;
  debugValue: string;
  parsedValue: DtsValue;
  binding: DebugOverlayPropertyBinding;
  compatible: string | null;
};

const BLOCK_REASON_MESSAGES: Record<NonNullable<ReloadCandidateDto["blockReason"]>, string> = {
  "definition-does-not-support-reload": "the project's effective parameter definition does not declare DTS hot reload support",
  "no-node-path": "parameter has no absolute device-tree node path",
  "unsupported-value-shape":
    "parameter value shape is outside the supported set (u32/u8/u16 cell arrays, single strings, string lists, GPIO-style phandle arrays, bare phandle lists, booleans, empty properties, mixed values, and /delete-property/)",
  "no-baseline-value": "parameter has no library baseline value"
};

function sha256Hex(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function hasReloadProjectScope(auth: AuthContext, projectId: string): boolean {
  return auth.user.isActive && auth.roles.some((role) =>
    grantsDebugPermission(role, "debugging:view") &&
    (role.projectId === null || role.projectId === projectId));
}

function requireReloadProjectScope(auth: AuthContext, projectId: string): void {
  if (!hasReloadProjectScope(auth, projectId)) {
    throw new ApiError("FORBIDDEN", "DTS reload project scope is required.", {
      code: "reload-project-scope-required",
      projectId
    });
  }
}

function requireReloadOrganizationScope(auth: AuthContext): void {
  if (!hasReloadProjectScope(auth, "")) {
    throw new ApiError("FORBIDDEN", "An organization-wide DTS reload role is required for this filter.", {
      code: "reload-organization-scope-required"
    });
  }
}

function asConstraints(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function asValueShape(value: unknown): CandidateValueShape {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as CandidateValueShape;
}

function textFromDefinitionField(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const nested = (value as Record<string, unknown>).value;
  return typeof nested === "string" && nested.trim() ? nested.trim() : null;
}

function constraintsFromDefinition(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const record = value as Record<string, unknown>;
  const constraints = record.constraints;
  if (constraints && typeof constraints === "object" && !Array.isArray(constraints)) {
    return constraints as Record<string, unknown>;
  }
  const schema = record.valueSchema;
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return {};
  const schemaRecord = schema as Record<string, unknown>;
  return Object.fromEntries(
    ["minimum", "maximum", "minItems", "maxItems"].flatMap((key) =>
      schemaRecord[key] === undefined
        ? []
        : [[key === "minimum" ? "min" : key === "maximum" ? "max" : key, schemaRecord[key]]]
    )
  );
}

export function rowToCandidate(row: ReloadCandidateRow | DefaultReloadRow): {
  candidate: ReloadCandidateDto;
  resolvedShape: CandidateValueShape;
} {
  const content = row.definition_content;
  const view = row.usesDriverDefault ? null : payloadToBindingView(
    { kind: row.value_kind, value: row.value_payload } as ProjectValuePayload,
    row.source_format,
    row.source_raw_text
  );
  const baselineValue = view?.rawValue ?? null;
  const inferredValueShape = !view || view.typedValue.kind === "json" ? null : inferReloadValueShape(view.typedValue);
  const valueShape = asValueShape(row.value_shape) ?? inferredValueShape;
  const resolvedShape = resolveReloadValueShape(valueShape, baselineValue);
  const contentRecord =
    content && typeof content === "object" && !Array.isArray(content)
      ? (content as Record<string, unknown>)
      : {};
  const description =
    textFromDefinitionField(contentRecord.documentation) ?? textFromDefinitionField(contentRecord.description);
  const unit = textFromDefinitionField(contentRecord.unit);
  const classified = classifyReloadCandidate({
    usesDriverDefault: row.usesDriverDefault || undefined,
    bindingId: row.binding_id,
    projectId: row.project_id,
    propertyKey: row.property_key,
    displayName: row.display_name,
    module: row.module_name,
    nodePath: row.node_path,
    supportsDtsHotReload: contentRecord.supportsDtsHotReload === true,
    baselineValue,
    description,
    valueShape,
    valueShapeKind: valueShape?.kind ?? null,
    unit,
    constraints: {
      ...asConstraints(row.constraints),
      ...constraintsFromDefinition(content)
    }
  });
  return {
    candidate: {
      ...classified,
      moduleId: row.module_id ?? null,
      compatible: row.compatible ?? null,
      sensitiveMatch: null,
      lastReload: null,
      protectedReferencePin: {
        kind: "canonical-pin",
        bindingId: row.binding_id,
        configRevisionId: row.config_revision_id,
        definitionId: row.definition_id,
        definitionRevisionId: row.definition_revision_id,
        currentValueId: row.current_value_id,
        catalogReleaseId: row.catalog_release_id,
        sourcePinId: row.source_pin_id,
        sourceOccurrenceId: row.source_occurrence_id,
        sourceFormat: row.source_format,
        sourceLocator: row.source_locator
      },
      writebackSourcePin: {
        kind: "source-writeback",
        sourceRef: row.source_ref,
        configRevisionId: row.config_revision_id,
        sourcePinId: row.source_pin_id,
        sourceOccurrenceId: row.source_occurrence_id,
        format: row.source_format,
        locator: row.source_locator
      }
    },
    resolvedShape
  };
}

type ReloadAuditInput = {
  kind: ReloadAuditKind;
  action: ReloadAuditAction;
  projectId: string;
  runId: string;
  severity?: "High" | "Medium" | "Low";
  metadata: Record<string, unknown>;
};

function reloadAuditInput(
  input: ReloadAuditInput,
  auth: AuthContext,
  context: DtsReloadServiceContext
) {
  return {
    invocation: context.invocation,
    ...(context.invocation.initiator === "system" ? { organizationId: auth.organization.id } : {}),
    projectId: input.projectId,
    app: "dts-reload",
    kind: input.kind,
    action: input.action,
    severity: input.severity ?? "Medium",
    targetType: "dts-reload-run",
    targetId: input.runId,
    metadata: input.metadata,
    traceId: context.requestId
  };
}

/**
 * Milestone evidence for the reload state machine (started / deploy-started / a
 * refused deploy's terminal): recorded immediately on the pool handle so it exists
 * even if a later step fails or throws. Step RESULTS (blocked / validated / the
 * deploy terminal) instead commit with their state write inside that step's
 * transaction — see persistRunOutcome and the deploy terminal persist.
 */
async function writeReloadMilestoneAudit(
  db: Database,
  auth: AuthContext,
  input: ReloadAuditInput,
  context: DtsReloadServiceContext
) {
  await writeTrustedMilestoneAudit(db, reloadAuditInput(input, auth, context));
}

function auditKindsForPurpose(purpose: ReloadRunPurpose): {
  start: ReloadAuditKind;
  blocked: ReloadAuditKind;
  validated: ReloadAuditKind;
  deployStarted: ReloadAuditKind;
  unverifiable: ReloadAuditKind;
  verified: ReloadAuditKind;
  contradicted: ReloadAuditKind;
  failed: ReloadAuditKind;
} {
  if (purpose === "restore-baseline") {
    return {
      start: "dts-reload-restore-started",
      blocked: "dts-reload-restore-blocked",
      validated: "dts-reload-restore-validated",
      deployStarted: "dts-reload-restore-deploy-started",
      unverifiable: "dts-reload-restore-unverifiable",
      verified: "dts-reload-restore-verified",
      contradicted: "dts-reload-restore-contradicted",
      failed: "dts-reload-restore-failed"
    };
  }
  return {
    start: "dts-reload-run-start",
    blocked: "dts-reload-run-blocked",
    validated: "dts-reload-run-validated",
    deployStarted: "dts-reload-run-deploy-started",
    unverifiable: "dts-reload-run-unverifiable",
    verified: "dts-reload-run-verified",
    contradicted: "dts-reload-run-contradicted",
    failed: "dts-reload-run-failed"
  };
}

function sensitiveAuditSummary(hits: ReloadTargetSensitiveHit[]) {
  return hits.map((hit) => ({
    bindingId: hit.bindingId,
    propertyKey: hit.propertyKey,
    nodePath: hit.nodePath,
    ruleId: hit.rule.id,
    riskTier: hit.rule.riskTier,
    matchType: hit.rule.matchType,
    pattern: hit.rule.pattern,
    requiredCapability: hit.rule.requiredCapability
  }));
}

/**
 * Compact reload-snapshot view for audit metadata. Deliberately drops the verbatim kernel log
 * (`rawText`, up to 256 KiB) and the matched-line contents — the full snapshot is already
 * persisted on the run row, so copying it into every audit event only bloats the audit table.
 */
function reloadSnapshotAuditSummary(snapshot: ReloadRunDto["reloadSnapshot"]) {
  if (!snapshot) return null;
  return {
    libraryBaselineCount: snapshot.libraryBaselines.length,
    artifactDigest: snapshot.artifactDigest,
    kernelSignal: snapshot.kernelSignal
      ? {
          command: snapshot.kernelSignal.command,
          captureStatus: snapshot.kernelSignal.captureStatus,
          captureError: snapshot.kernelSignal.captureError,
          truncated: snapshot.kernelSignal.truncated,
          matchedParameterCount: snapshot.kernelSignal.matchedByParameter.length,
          hasRawText: typeof snapshot.kernelSignal.rawText === "string" && snapshot.kernelSignal.rawText.length > 0
        }
      : null,
    behaviouralVerification: snapshot.behaviouralVerification
      ? {
          outcomes: snapshot.behaviouralVerification.outcomes.map((outcome) => ({
            bindingId: outcome.bindingId,
            propertyKey: outcome.propertyKey,
            outcome: outcome.outcome
          }))
        }
      : null
  };
}

/**
 * Re-evaluate organisation sensitive-node rules against a persisted run's pinned targets, using
 * the CURRENT compatible for each binding. Device writes happen at deploy, so the deployer must
 * independently satisfy elevated capability + confirmation — the start-time gate cannot vouch for
 * a different subject who later triggers the actual write.
 */
async function assertDeploySensitiveReloadAllowed(
  db: Database,
  auth: AuthContext,
  run: ReloadRunDto,
  input: DeployReloadRunInput,
  context: DtsReloadServiceContext
): Promise<void> {
  const sensitiveTargets = [];
  const readTarget = await reloadTargetReader(db, { organizationId: auth.organization.id, projectId: run.projectId }, run.targets);
  for (const target of run.targets) {
    const candidate = await readTarget(target.bindingId);
    sensitiveTargets.push({
      bindingId: target.bindingId,
      propertyKey: target.propertyKey,
      nodePath: target.nodePath,
      compatible: candidate?.compatible ?? null
    });
  }

  await assertSensitiveReloadBatchAllowed(db, auth, {
    projectId: run.projectId,
    invocation: context.invocation,
    confirmationToken: input.confirmationTokens.includes(SENSITIVE_RELOAD_CONFIRMATION_TOKEN)
      ? SENSITIVE_RELOAD_CONFIRMATION_TOKEN
      : undefined,
    targets: sensitiveTargets,
    requestId: context.requestId,
    refusalSink: context.refusalSink
  });
}

async function assertReloadRunCanonicalPinsCurrent(
  db: Queryable,
  auth: AuthContext,
  run: ReloadRunDto
): Promise<void> {
  const readTarget = await reloadTargetReader(db, { organizationId: auth.organization.id, projectId: run.projectId }, run.targets);
  for (const target of run.targets) {
    if (
      (!target.usesDriverDefault && (!target.canonicalBindingId || !target.canonicalCurrentValueId ||
        !target.canonicalSourcePinId || !target.canonicalSourceOccurrenceId)) ||
      !target.canonicalDefinitionId ||
      !target.canonicalDefinitionRevisionId ||
      !target.canonicalCatalogReleaseId ||
      !target.canonicalConfigRevisionId ||
      !target.canonicalSourceRef ||
      target.canonicalSourceFormat !== "dts"
    ) {
      throw new ApiError(
        "CONFLICT",
        "Legacy reload targets cannot be deployed after the canonical cutover.",
        { code: "reload-deploy-legacy-target", runId: run.id, bindingId: target.bindingId }
      );
    }
    const current = await readTarget(target.bindingId);
    if (!current) {
      throw new ApiError(
        "CONFLICT",
        "A reload target's canonical parameter is no longer available; start a fresh run.",
        { code: "reload-deploy-canonical-binding-missing", runId: run.id, bindingId: target.bindingId }
      );
    }
    const exact: Array<[string, unknown, unknown]> = [
      ["driverDefault", Boolean(target.usesDriverDefault), Boolean(current.usesDriverDefault)],
      ["bindingId", target.bindingId, current.binding_id],
      ["canonicalBindingId", target.canonicalBindingId, current.usesDriverDefault ? null : current.binding_id],
      ["canonicalDefinitionId", target.canonicalDefinitionId, current.definition_id],
      ["canonicalDefinitionRevisionId", target.canonicalDefinitionRevisionId, current.definition_revision_id],
      ["canonicalCurrentValueId", target.canonicalCurrentValueId, current.current_value_id ?? null],
      ["canonicalCatalogReleaseId", target.canonicalCatalogReleaseId, current.catalog_release_id],
      ["canonicalSourcePinId", target.canonicalSourcePinId, current.source_pin_id ?? null],
      ["canonicalSourceOccurrenceId", target.canonicalSourceOccurrenceId, current.source_occurrence_id ?? null],
      ["canonicalConfigRevisionId", target.canonicalConfigRevisionId, current.config_revision_id],
      ["canonicalSourceRef", target.canonicalSourceRef, current.source_ref],
      ["canonicalSourceFormat", target.canonicalSourceFormat, current.source_format],
      ["propertyKey", target.propertyKey, current.property_key],
      ["nodePath", target.nodePath, current.node_path]
    ];
    const mismatch = exact.find(([, recorded, value]) => recorded !== value);
    if (mismatch || !isDeepStrictEqual(target.canonicalSourceLocator, current.source_locator)) {
      throw new ApiError(
        "CONFLICT",
        "A reload target's canonical value or exact DTS source pin changed; start a fresh run.",
        {
          code: "reload-deploy-canonical-pin-drift",
          runId: run.id,
          bindingId: target.bindingId,
          field: mismatch?.[0] ?? "canonicalSourceLocator",
          recorded: mismatch?.[1] ?? target.canonicalSourceLocator,
          current: mismatch?.[2] ?? current.source_locator
        }
      );
    }
    assertCandidateDebuggable(rowToCandidate(current).candidate);
  }
}

function assertCandidateDebuggable(candidate: ReloadCandidateDto): asserts candidate is ReloadCandidateDto & { nodePath: string } {
  if (!candidate.debuggable || !candidate.nodePath) {
    const detail = candidate.blockReason ? BLOCK_REASON_MESSAGES[candidate.blockReason] : "parameter is not debuggable";
    throw new ApiError("VALIDATION_FAILED", `Parameter is not debuggable: ${detail}.`, {
      bindingId: candidate.bindingId,
      blockReason: candidate.blockReason
    });
  }
}

/**
 * Hold the canonical source cohort and its Bindings while the device write runs.
 * Canonical value/source writers use this same occurrence-then-Binding lock order;
 * keeping the transaction open through device I/O prevents a current tip or source
 * cohort from changing after the deploy claim and before the write.
 */
async function lockReloadCanonicalSourceCohorts(
  db: Queryable,
  auth: AuthContext,
  run: ReloadRunDto
): Promise<void> {
  const configured = run.targets.filter(target => !target.usesDriverDefault);
  const targetSourceOccurrenceIds = configured.map((target) => target.canonicalSourceOccurrenceId);
  if (targetSourceOccurrenceIds.some((sourceOccurrenceId) => !sourceOccurrenceId)) {
    throw new ApiError(
      "CONFLICT",
      "Legacy reload targets cannot be deployed after the canonical cutover.",
      { code: "reload-deploy-legacy-target", runId: run.id }
    );
  }
  const sourceOccurrenceIds = [...new Set(targetSourceOccurrenceIds as string[])];

  const occurrences = await db.query<{ id: string; config_set_id: string }>(
    `
    select occurrence.id, occurrence.config_set_id
      from parameter_catalog.project_parameter_source_occurrences occurrence
     where occurrence.organization_id = $1
       and occurrence.project_id = $2
       and occurrence.id = any($3::text[])
     order by occurrence.config_set_id, occurrence.id
    `,
    [auth.organization.id, run.projectId, sourceOccurrenceIds]
  );
  if (occurrences.rows.length !== sourceOccurrenceIds.length) {
    throw new ApiError(
      "CONFLICT",
      "A reload target's canonical source cohort is no longer available; start a fresh run.",
      { code: "reload-deploy-source-cohort-missing", runId: run.id }
    );
  }
  const configSetIds = new Set(occurrences.rows.map((row) => row.config_set_id));
  // No source occurrence exists yet. Lock the owning configuration itself,
  // including when it has zero configured bindings, before rechecking absence.
  const defaultRevisions = new Set(run.targets.filter(target => target.usesDriverDefault)
    .map(target => target.canonicalConfigRevisionId));
  if (defaultRevisions.size) {
    // An absent property follows the live catalog. Hold its read fences through
    // device I/O so it cannot change after the last eligibility check.
    if (!await tryLockDriverRecognitionRead(db, auth.organization.id)) {
      throw new ApiError("CONFLICT", "参数目录或驱动识别规则正在变更，请稍后重试。", {
        code: "reload-deploy-driver-default-busy", runId: run.id
      });
    }
    const revisions = await db.query<{ config_set_id: string }>(
      `select config_set_id from dts_config_revisions
        where organization_id=$1 and project_id=$2 and id=any($3::text[])`,
      [auth.organization.id, run.projectId, [...defaultRevisions]]
    );
    if (revisions.rows.length !== defaultRevisions.size) {
      throw new ApiError("CONFLICT", "调试配置已变化，请重新预检。", { code: "reload-deploy-source-cohort-missing" });
    }
    revisions.rows.forEach(row => configSetIds.add(row.config_set_id));
  }
  const sourceOccurrenceConfigSets = new Map(
    occurrences.rows.map((row) => [row.id, row.config_set_id])
  );

  try {
    for (const configSetId of [...configSetIds].sort()) {
      // The parent FK lock also fences new occurrence/Binding membership.
      await db.query(
        "select id from dts_config_set where id=$1 and organization_id=$2 and project_id=$3 for update nowait",
        [configSetId, auth.organization.id, run.projectId]
      );
      const cohort = await loadSourceBindingCohort(db, {
        organizationId: auth.organization.id,
        projectId: run.projectId,
        configSetId
      });
      const cohortBindingIds = new Set(cohort.map((row) => row.bindingId));
      const scopedTargets = configured.filter(
        (target) => sourceOccurrenceConfigSets.get(target.canonicalSourceOccurrenceId!) === configSetId
      );
      const targetBindingIds = scopedTargets
        .map((target) => target.canonicalBindingId)
        .filter((bindingId): bindingId is string => Boolean(bindingId));
      if (
        targetBindingIds.length !== scopedTargets.length ||
        targetBindingIds.some((bindingId) => !cohortBindingIds.has(bindingId))
      ) {
        throw new ApiError(
          "CONFLICT",
          "A reload target's canonical Binding is no longer in its source cohort; start a fresh run.",
          { code: "reload-deploy-source-cohort-drift", runId: run.id, configSetId }
        );
      }
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (typeof error === "object" && error !== null && "code" in error && error.code === "55P03") {
      throw new ApiError(
        "CONFLICT",
        "The canonical source cohort is being changed; retry the deploy.",
        { code: "reload-deploy-source-cohort-busy", runId: run.id }
      );
    }
    throw error;
  }
}

export async function listReloadCandidates(
  db: Queryable,
  auth: AuthContext,
  projectId: string
): Promise<{ items: ReloadCandidateDto[] }> {
  requireDtsReloadView(auth);
  requireReloadProjectScope(auth, projectId);
  const scope = { organizationId: auth.organization.id, projectId };
  const rows = [...await listReloadCandidateRows(db, scope), ...await listDefaultReloadRows(db, scope)];
  const candidates = normalizeReloadCandidates(
    rows.map((row) => rowToCandidate(row).candidate).filter((candidate) => candidate.debuggable)
  );
  if (!candidates.length) return { items: [] };
  const matches = await matchReloadCandidatesSensitive(db, {
    organizationId: auth.organization.id,
    projectId,
    candidates
  });
  const lastReloadByBinding = await listLastReloadByBindingIds(db, {
    organizationId: auth.organization.id,
    projectId,
    bindingIds: candidates.map((candidate) => candidate.bindingId)
  });
  // Only the label follows the current catalog. Eligibility, risk and values use the project pin.
  const pool = isRootDatabase(db) ? getRootPostgresPool(db) : undefined;
  const catalog = pool ? await loadPublishedCatalog(pool) : null;
  const enriched = candidates.map((item, index) => {
    const definitionId = item.protectedReferencePin?.definitionId;
    const current = definitionId ? catalog?.getDefinitionById(ParameterDefinitionId(definitionId)) : null;
    const name = current?.status === "found" || current?.status === "retired"
      ? current.definition.selectedRevision.content.displayName.trim() : "";
    return {
      ...item,
      displayName: name || item.displayName.trim() || item.propertyKey,
      sensitiveMatch: matches[index] ?? null,
      lastReload: lastReloadByBinding.get(item.bindingId) ?? null
    };
  });
  return { items: enriched };
}

export type ListReloadRunsInput = {
  projectId?: string;
  deviceId?: string;
  cursor?: ReloadRunListCursor;
  limit?: number;
};

export async function listReloadRuns(
  db: Queryable,
  auth: AuthContext,
  input: ListReloadRunsInput
): Promise<{ items: ReloadRunListItemDto[]; nextCursor: ReloadRunListCursor | null }> {
  requireDtsReloadView(auth);
  const projectId = input.projectId?.trim() || undefined;
  const deviceId = input.deviceId?.trim() || undefined;
  if (!projectId && !deviceId) {
    throw new ApiError(
      "VALIDATION_FAILED",
      "List reload runs requires projectId and/or deviceId.",
      { code: "reload-run-list-filter-required" }
    );
  }
  if (projectId) {
    requireReloadProjectScope(auth, projectId);
  } else {
    requireReloadOrganizationScope(auth);
  }
  const limit = input.limit ?? 20;
  return listReloadRunRows(db, {
    organizationId: auth.organization.id,
    projectId,
    deviceId,
    cursor: input.cursor,
    limit
  });
}

function isReloadArtifactRetentionExpired(createdAt: string, completedAt: string | null): boolean {
  const anchor = completedAt ?? createdAt;
  const anchorMs = Date.parse(anchor);
  if (!Number.isFinite(anchorMs)) {
    return false;
  }
  const retentionMs = RELOAD_ARTIFACT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  return Date.now() - anchorMs > retentionMs;
}

/**
 * Edge mapping from pure authoring issues (ReloadValueShape module) onto the HTTP error
 * contract. Message wording and `details` fields are part of the API behavior — keep
 * them stable; the validation rules themselves live in `validateAuthoredDebugValue`.
 */
function throwAuthoringIssue(
  issue: ReloadAuthoringIssue,
  valueShape: ReloadValueShape,
  bindingId: string,
  debugValue: string
): never {
  const { placeholder } = describeReloadValueShapeAuthoring(valueShape);
  switch (issue.reason) {
    case "unparsable":
      throw new ApiError(
        "VALIDATION_FAILED",
        `Debug value could not be parsed: ${issue.message}`,
        { bindingId, debugValue }
      );
    case "not-single-string":
      throw new ApiError(
        "VALIDATION_FAILED",
        `Debug value must be a single string (for example ${placeholder}).`,
        { bindingId, debugValue }
      );
    case "not-string-list":
      throw new ApiError(
        "VALIDATION_FAILED",
        `Debug value must be a string list (for example ${placeholder}).`,
        { bindingId, debugValue }
      );
    case "not-phandle-cell-array":
      throw new ApiError(
        "VALIDATION_FAILED",
        `Debug value must be a GPIO-style phandle cell array (for example ${placeholder}).`,
        { bindingId, debugValue }
      );
    case "not-phandle-list":
      throw new ApiError(
        "VALIDATION_FAILED",
        `Debug value must be a bare phandle list (for example ${placeholder}).`,
        { bindingId, debugValue }
      );
    case "not-mixed":
      throw new ApiError(
        "VALIDATION_FAILED",
        `Debug value must be a mixed string+cell value (for example ${placeholder}).`,
        { bindingId, debugValue }
      );
    case "not-boolean":
      throw new ApiError(
        "VALIDATION_FAILED",
        `Debug value must be a boolean (for example ${placeholder}, false, or /delete-property/).`,
        { bindingId, debugValue }
      );
    case "not-empty":
      throw new ApiError(
        "VALIDATION_FAILED",
        `Debug value must be an empty property (leave blank or /delete-property/).`,
        { bindingId, debugValue }
      );
    case "not-integer-cell-array":
      throw new ApiError(
        "VALIDATION_FAILED",
        issue.expectedBits === 32
          ? `Debug value must be an unsigned 32-bit cell array (for example ${placeholder}).`
          : `Debug value must be a /bits/ ${issue.expectedBits} cell array (for example ${placeholder}).`,
        { bindingId, debugValue, expectedBits: issue.expectedBits }
      );
    case "cells-per-group-mismatch":
      throw new ApiError(
        "VALIDATION_FAILED",
        `Debug value must have ${issue.expectedCellsPerGroup} cell(s) per group.`,
        {
          bindingId,
          debugValue,
          expectedCellsPerGroup: issue.expectedCellsPerGroup,
          actualCellsPerGroup: issue.actualCellsPerGroup
        }
      );
    case "group-count-mismatch":
      throw new ApiError(
        "VALIDATION_FAILED",
        `Debug value must have ${issue.expectedGroups} cell group(s).`,
        {
          bindingId,
          debugValue,
          expectedGroups: issue.expectedGroups,
          actualGroups: issue.actualGroups
        }
      );
  }
}

async function resolveStartTargets(
  db: Queryable,
  auth: AuthContext,
  input: StartReloadRunInput
): Promise<ResolvedReloadTarget[]> {
  if (input.targets.length === 0) {
    throw new ApiError("VALIDATION_FAILED", "At least one reload target is required.");
  }

  const seen = new Set<string>();
  const seenOverlayIdentity = new Set<string>();
  const resolved: ResolvedReloadTarget[] = [];
  const readTarget = await reloadTargetReader(db, { organizationId: auth.organization.id, projectId: input.projectId }, input.targets);

  for (const target of input.targets) {
    if (seen.has(target.bindingId)) {
      throw new ApiError(
        "VALIDATION_FAILED",
        `Duplicate bindingId in reload batch: ${target.bindingId}.`,
        { bindingId: target.bindingId }
      );
    }
    seen.add(target.bindingId);

    const row = await readTarget(target.bindingId);
    if (!row) {
      throw new ApiError("NOT_FOUND", "Parameter binding was not found for this project.", {
        bindingId: target.bindingId,
        projectId: input.projectId
      });
    }

    const { candidate, resolvedShape } = rowToCandidate(row);
    const pinMismatch = [
      ["definitionId", target.definitionId, row.definition_id],
      ["definitionRevisionId", target.definitionRevisionId, row.definition_revision_id],
      ["currentValueId", target.currentValueId, row.current_value_id],
      ["catalogReleaseId", target.catalogReleaseId, row.catalog_release_id],
      ["configRevisionId", target.configRevisionId, row.config_revision_id],
      ["sourcePinId", target.sourcePinId, row.source_pin_id],
      ["sourceOccurrenceId", target.sourceOccurrenceId, row.source_occurrence_id],
      ["sourceRef", target.sourceRef, row.source_ref],
      ["sourceFormat", target.sourceFormat, row.source_format]
    ].find(([, received, expected]) => received !== expected);
    if (pinMismatch || !isDeepStrictEqual(target.sourceLocator, row.source_locator)) {
      throw new ApiError(
        "CONFLICT",
        "The canonical parameter or exact DTS source pin changed after the candidate list was loaded. Reload candidates and retry.",
        {
          code: "reload-canonical-pin-stale",
          bindingId: target.bindingId,
          field: pinMismatch?.[0] ?? "sourceLocator",
          expected: pinMismatch?.[2] ?? row.source_locator,
          received: pinMismatch?.[1] ?? target.sourceLocator
        }
      );
    }
    assertCandidateDebuggable(candidate);

    const overlayIdentity = `${candidate.propertyKey}\0${candidate.nodePath}`;
    if (seenOverlayIdentity.has(overlayIdentity)) {
      throw new ApiError(
        "VALIDATION_FAILED",
        `Duplicate overlay target in reload batch: ${candidate.nodePath} :: ${candidate.propertyKey}.`,
        {
          code: "reload-duplicate-overlay-target",
          bindingId: candidate.bindingId,
          nodePath: candidate.nodePath,
          propertyKey: candidate.propertyKey
        }
      );
    }
    seenOverlayIdentity.add(overlayIdentity);

    const validated = validateAuthoredDebugValue(
      candidate.propertyKey,
      row.usesDriverDefault && resolvedShape?.kind === "empty" && target.debugValue === "true" ? "" : target.debugValue,
      resolvedShape
    );
    if (!validated.ok) {
      throwAuthoringIssue(validated.issue, resolvedShape, candidate.bindingId, target.debugValue);
    }
    const parsedValue = validated.parsed;
    if (row.usesDriverDefault) assertDefaultReloadValue(row, parsedValue, validated.deleteProperty);
    if (!validated.deleteProperty) {
      assertDebugValueConstraints(parsedValue, candidate.constraints);
    }

    resolved.push({
      candidate,
      configRevisionId: row.config_revision_id,
      debugValue: target.debugValue,
      parsedValue,
      binding: {
        usesDriverDefault: candidate.usesDriverDefault,
        nodePath: candidate.nodePath,
        propertyKey: candidate.propertyKey,
        value: parsedValue,
        ...(validated.deleteProperty ? { deleteProperty: true } : {})
      },
      compatible: row.compatible ?? null
    });
  }

  return resolved;
}

export async function startReloadRun(
  db: Database,
  objectStore: ObjectStore,
  auth: AuthContext,
  input: StartReloadRunInput,
  context: DtsReloadServiceContext
): Promise<ReloadRunDto> {
  const trustedContext = assertDtsReloadInvocationContext(auth, context);
  requireDtsReload(auth);
  requireDtsReloadProjectMutation(auth, input.projectId);

  const purpose: ReloadRunPurpose = input.purpose ?? "ordinary";
  await requireDtsReloadUserInvocation(auth, {
    context: trustedContext,
    action: purpose === "restore-baseline" ? "restore" : "start",
    projectId: input.projectId,
  });
  const audits = auditKindsForPurpose(purpose);

  if (purpose === "restore-baseline") {
    if (!input.deviceId?.trim()) {
      throw new ApiError(
        "VALIDATION_FAILED",
        "restore-baseline runs require a pinned deviceId at start.",
        { code: "restore-device-required" }
      );
    }
    if (!input.restoresSourceRunId?.trim()) {
      throw new ApiError(
        "VALIDATION_FAILED",
        "restore-baseline runs require restoresSourceRunId naming the residue source run.",
        { code: "restore-source-run-required" }
      );
    }
  }

  const resolved = await resolveStartTargets(db, auth, input);
  const sensitiveHits = await assertSensitiveReloadBatchAllowed(db, auth, {
    projectId: input.projectId,
    invocation: trustedContext.invocation,
    confirmationToken: input.confirmationToken,
    targets: resolved.map((item) => ({
      bindingId: item.candidate.bindingId,
      propertyKey: item.candidate.propertyKey,
      nodePath: item.candidate.nodePath!,
      compatible: item.compatible
    })),
    requestId: trustedContext.requestId,
    refusalSink: trustedContext.refusalSink
  });
  // Restores intentionally replay the baseline. Ordinary batches need at least one changed value.
  if (purpose === "ordinary" && !resolved.some(({ candidate, debugValue }) =>
    hasMeaningfulDebugChange(debugValue, candidate.baselineValue, candidate.resolvedValueShape)
  )) {
    throw new ApiError("VALIDATION_FAILED", "本轮调试值均与库基线相同，请先修改参数值。", {
      code: "reload-no-value-change"
    });
  }
  const hasCriticalSensitive = sensitiveHits.some((hit) => hit.rule.riskTier === "critical");
  const sensitiveSummary = sensitiveAuditSummary(sensitiveHits);

  const overlayTargets = groupDebugOverlayTargets(resolved.map((item) => item.binding));
  const overlaySource = generateDebugOverlay(overlayTargets);
  const runId = randomUUID();
  const configRevisionIds = [...new Set(resolved.map((target) => target.configRevisionId!))];
  const configRevisionId = configRevisionIds.length === 1 ? configRevisionIds[0]! : null;

  const beforeFingerprint = await readLibraryFingerprint(db, {
    organizationId: auth.organization.id,
    projectId: input.projectId
  });

  await writeReloadMilestoneAudit(
    db,
    auth,
    {
      kind: audits.start,
      action: "start",
      projectId: input.projectId,
      runId,
      severity: hasCriticalSensitive ? "High" : "Medium",
      metadata: {
        projectId: input.projectId,
        purpose,
        targetCount: resolved.length,
        fragmentCount: overlayTargets.length,
        targets: resolved.map((item) => ({
          bindingId: item.candidate.bindingId,
          propertyKey: item.candidate.propertyKey,
          nodePath: item.candidate.nodePath,
          baselineValue: item.candidate.baselineValue,
          debugValue: item.debugValue
        })),
        ...(sensitiveSummary.length > 0
          ? {
              sensitiveMatches: sensitiveSummary,
              criticalSensitiveConfirmation: hasCriticalSensitive
                ? "confirm-sensitive-reload"
                : undefined
            }
          : {})
      }
    },
    trustedContext
  );

  let base: ReloadBaseInput;
  try {
    base = await loadReloadBaseInput(db, objectStore, auth.organization.id, input.projectId, configRevisionIds);
  } catch (error) {
    const failureCode =
      error instanceof ApiError ? String(error.details?.code ?? error.details?.reason ?? "reload-base-missing") : "reload-base-missing";
    const message = error instanceof Error ? error.message : "Failed to build base device tree.";
    await assertLibraryUntouched(db, input.projectId, auth.organization.id, beforeFingerprint);
    const persisted = await persistRunOutcome(db, objectStore, auth, {
      runId,
      projectId: input.projectId,
      configRevisionId,
      purpose,
      deviceId: purpose === "restore-baseline" ? input.deviceId ?? null : null,
      restoresSourceRunId: purpose === "restore-baseline" ? input.restoresSourceRunId ?? null : null,
      targets: resolved,
      status: "blocked",
      failureCode,
      steps: [],
      diagnostics: [{ stage: "compile-base", code: "base-compile-failed", message }],
      toolVersions: { dtc: null, fdtoverlay: null },
      overlaySource,
      overlayBlob: null,
      audit: {
        kind: audits.blocked,
        action: "blocked",
        projectId: input.projectId,
        runId,
        severity: hasCriticalSensitive ? "High" : "Medium",
        metadata: {
          projectId: input.projectId,
          purpose,
          targetCount: resolved.length,
          failureCode,
          configRevisionId,
          ...(sensitiveSummary.length > 0 ? { sensitiveMatches: sensitiveSummary } : {})
        }
      }
    }, trustedContext);
    return persisted;
  }

  const preflight = await runDebugOverlayPreflight({
    ...base,
    overlaySource,
    targets: overlayTargets
  });

  const status = preflight.ok ? "validated" : "blocked";
  const failureCode = preflight.ok ? null : (preflight.diagnostics[0]?.code ?? "overlay-not-applicable");

  // Library fingerprint check runs before persistence so a concurrent library edit cannot
  // leave a completed run behind a 500 that falsely claims this path mutated the library.
  await assertLibraryUntouched(db, input.projectId, auth.organization.id, beforeFingerprint);

  const persisted = await persistRunOutcome(db, objectStore, auth, {
    runId,
    projectId: input.projectId,
    configRevisionId,
    purpose,
    deviceId: purpose === "restore-baseline" ? input.deviceId ?? null : null,
    restoresSourceRunId: purpose === "restore-baseline" ? input.restoresSourceRunId ?? null : null,
    targets: resolved,
    status,
    failureCode,
    steps: preflight.steps,
    diagnostics: preflight.diagnostics,
    toolVersions: preflight.toolVersions,
    overlaySource,
    overlayBlob: preflight.overlayBlob ?? null,
    audit: {
      kind: status === "validated" ? audits.validated : audits.blocked,
      action: status === "validated" ? "validated" : "blocked",
      projectId: input.projectId,
      runId,
      severity: hasCriticalSensitive ? "High" : "Medium",
      metadata: {
        projectId: input.projectId,
        purpose,
        targetCount: resolved.length,
        fragmentCount: overlayTargets.length,
        failureCode,
        configRevisionId,
        ...(sensitiveSummary.length > 0 ? { sensitiveMatches: sensitiveSummary } : {})
      }
    }
  }, trustedContext);

  return persisted;
}

/**
 * Start a compensating restore-baseline reload for a device that carries residue.
 * Debug values are the library baseline values for the same parameter set as the
 * residue-producing run. The run still requires normal deploy confirmation — no shortcut.
 */
export async function startRestoreBaselineRun(
  db: Database,
  objectStore: ObjectStore,
  auth: AuthContext,
  input: RestoreBaselineInput,
  context: DtsReloadServiceContext
): Promise<ReloadRunDto> {
  const trustedContext = assertDtsReloadInvocationContext(auth, context);
  requireDtsReload(auth);
  requireDtsReloadProjectMutation(auth, input.projectId);
  await requireDtsReloadUserInvocation(auth, {
    context: trustedContext,
    action: "restore",
    projectId: input.projectId,
  });

  const residue = await getDeviceResidue(db, {
    organizationId: auth.organization.id,
    deviceId: input.deviceId
  });
  if (!residue) {
    throw new ApiError(
      "CONFLICT",
      "No reload residue is recorded for this device; restore-baseline has nothing to compensate.",
      { code: "reload-residue-missing", deviceId: input.deviceId }
    );
  }
  if (residue.projectId !== input.projectId) {
    throw new ApiError(
      "CONFLICT",
      "Residue for this device belongs to a different project.",
      {
        code: "reload-residue-project-mismatch",
        deviceId: input.deviceId,
        residueProjectId: residue.projectId,
        projectId: input.projectId
      }
    );
  }
  if (residue.parameters.length === 0) {
    throw new ApiError(
      "CONFLICT",
      "Residue record has no parameters to restore.",
      { code: "reload-residue-empty", deviceId: input.deviceId, sourceRunId: residue.sourceRunId }
    );
  }

  const targets: StartReloadRunTargetInput[] = [];
  for (const parameter of residue.parameters) {
    if (parameter.bindingId.startsWith("default-") && parameter.baselineValue === null) {
      throw new ApiError("CONFLICT", `参数 ${parameter.propertyKey} 原先使用驱动默认值，请重启设备恢复。`, {
        code: "reload-residue-baseline-missing", bindingId: parameter.bindingId
      });
    }
    const candidate = await getReloadCandidateRow(db, {
      organizationId: auth.organization.id,
      projectId: input.projectId,
      bindingId: parameter.bindingId
    });
    if (!candidate) {
      throw new ApiError(
        "NOT_FOUND",
        `Residue parameter binding ${parameter.bindingId} is no longer available in the project.`,
        { code: "reload-residue-binding-missing", bindingId: parameter.bindingId }
      );
    }
    // The residue was written against a specific node path. If the library has since re-anchored
    // this binding to a different node, a compensating overlay would restore the wrong node while
    // the original node keeps its debug values — refuse rather than silently clearing residue later.
    if ((candidate.node_path ?? "") !== parameter.nodePath) {
      throw new ApiError(
        "CONFLICT",
        `Residue parameter ${parameter.propertyKey} now resolves to a different device-tree node than when its debug value was written; refuse restore to avoid stranding debug values on the original node.`,
        {
          code: "reload-residue-node-drift",
          bindingId: parameter.bindingId,
          recordedNodePath: parameter.nodePath,
          currentNodePath: candidate.node_path
        }
      );
    }
    const { candidate: candidateDto } = rowToCandidate(candidate);
    const baselineValue = candidateDto.baselineValue;
    if (baselineValue === null || baselineValue === undefined || baselineValue === "") {
      throw new ApiError(
        "CONFLICT",
        `Residue parameter ${parameter.propertyKey} has no library baseline value to restore.`,
        { code: "reload-residue-baseline-missing", bindingId: parameter.bindingId }
      );
    }
    targets.push({
      bindingId: parameter.bindingId,
      debugValue: baselineValue,
      definitionId: candidate.definition_id,
      definitionRevisionId: candidate.definition_revision_id,
      currentValueId: candidate.current_value_id,
      catalogReleaseId: candidate.catalog_release_id,
      configRevisionId: candidate.config_revision_id ?? undefined,
      sourcePinId: candidate.source_pin_id,
      sourceOccurrenceId: candidate.source_occurrence_id,
      sourceRef: candidate.source_ref,
      sourceFormat: candidate.source_format,
      sourceLocator: candidate.source_locator
    });
  }

  return startReloadRun(
    db,
    objectStore,
    auth,
    {
      projectId: input.projectId,
      targets,
      confirmationToken: input.confirmationToken,
      purpose: "restore-baseline",
      deviceId: input.deviceId,
      restoresSourceRunId: residue.sourceRunId
    },
    trustedContext
  );
}

export async function getReloadResidue(
  db: Queryable,
  auth: AuthContext,
  deviceId: string
): Promise<ReloadResidueDto | null> {
  requireDtsReloadView(auth);
  const residue = await getDeviceResidue(db, {
    organizationId: auth.organization.id,
    deviceId
  });
  if (residue) requireReloadProjectScope(auth, residue.projectId);
  return residue;
}

async function persistRunOutcome(
  db: Database,
  objectStore: ObjectStore,
  auth: AuthContext,
  input: {
    runId: string;
    projectId: string;
    configRevisionId: string | null;
    purpose: ReloadRunPurpose;
    deviceId?: string | null;
    restoresSourceRunId?: string | null;
    targets: ResolvedReloadTarget[];
    status: ReloadRunStatus;
    failureCode: string | null;
    steps: ReloadRunDto["steps"];
    diagnostics: ReloadRunDto["diagnostics"];
    toolVersions: ReloadRunDto["toolVersions"];
    overlaySource: string;
    overlayBlob: Buffer | null;
    /** Outcome audit (blocked/validated): commits with the run row (ADR-0027). */
    audit: ReloadAuditInput;
  },
  context: DtsReloadServiceContext
): Promise<ReloadRunDto> {
  const sourceBytes = Buffer.from(input.overlaySource, "utf8");
  const storedSource = await objectStore.put({
    organizationId: auth.organization.id,
    fileName: `debug-overlay-${input.runId}.dts`,
    contentType: "text/plain",
    bytes: sourceBytes
  });

  let artifactKey: string | null = null;
  let artifactSha: string | null = null;
  let artifactBytes: number | null = null;
  let row: Awaited<ReturnType<typeof insertReloadRun>>;
  let transactionBodyCompleted = false;
  try {
    if (input.overlayBlob && input.status === "validated") {
      const storedArtifact = await objectStore.put({
        organizationId: auth.organization.id,
        fileName: `debug-overlay-${input.runId}.dtbo`,
        contentType: "application/octet-stream",
        bytes: input.overlayBlob
      });
      artifactKey = storedArtifact.storageKey;
      artifactSha = storedArtifact.checksumSha256;
      artifactBytes = storedArtifact.fileSizeBytes;
    }

    const completedAt = new Date().toISOString();
    // Run row, targets, and the outcome audit commit together (ADR-0027).
    row = await db.transaction(async (tx) => {
      const run = await insertReloadRun(tx, {
        id: input.runId,
        organizationId: auth.organization.id,
        projectId: input.projectId,
        configRevisionId: input.configRevisionId,
        status: input.status,
        purpose: input.purpose,
        deviceId: input.deviceId ?? null,
        restoresSourceRunId: input.restoresSourceRunId ?? null,
        failureCode: input.failureCode,
        steps: input.steps,
        diagnostics: input.diagnostics,
        toolVersions: input.toolVersions,
        overlaySourceStorageKey: storedSource.storageKey,
        overlaySourceSha256: storedSource.checksumSha256 || sha256Hex(sourceBytes),
        overlayArtifactStorageKey: artifactKey,
        overlayArtifactSha256: artifactSha,
        overlayArtifactBytes: artifactBytes,
        createdByUserId: auth.user.id,
        completedAt
      });

      for (const [index, target] of input.targets.entries()) {
        const pin = target.candidate.protectedReferencePin;
        const source = target.candidate.writebackSourcePin;
        if (
          !pin?.definitionId ||
          !pin.definitionRevisionId ||
          !pin.catalogReleaseId ||
          !pin.configRevisionId ||
          pin.sourceFormat !== "dts" ||
          !source?.sourceRef ||
          (!target.candidate.usesDriverDefault && (!pin.currentValueId || !pin.sourcePinId ||
            !pin.sourceOccurrenceId || !source.sourcePinId || !source.sourceOccurrenceId)) ||
          source.format !== "dts"
        ) {
          throw new ApiError(
            "CONFLICT",
            "Reload target is missing the exact canonical DTS source pin.",
            { code: "reload-canonical-source-pin-missing", bindingId: target.candidate.bindingId }
          );
        }
        await insertReloadRunTarget(tx, {
          id: randomUUID(),
          reloadRunId: input.runId,
          bindingId: null,
          nodePath: target.candidate.nodePath!,
          propertyKey: target.candidate.propertyKey,
          baselineValue: target.candidate.baselineValue,
          debugValue: target.debugValue,
          sortOrder: index,
          ...(target.candidate.usesDriverDefault ? { driverDefaultId: pin.bindingId } : { canonicalBindingId: pin.bindingId }),
          canonicalDefinitionId: pin.definitionId,
          canonicalDefinitionRevisionId: pin.definitionRevisionId,
          canonicalCurrentValueId: pin.currentValueId,
          canonicalCatalogReleaseId: pin.catalogReleaseId,
          canonicalSourcePinId: pin.sourcePinId,
          canonicalSourceOccurrenceId: pin.sourceOccurrenceId,
          canonicalConfigRevisionId: pin.configRevisionId ?? undefined,
          canonicalSourceRef: source.sourceRef,
          canonicalSourceFormat: source.format,
          canonicalSourceLocator: source.locator ?? pin.sourceLocator
        });
      }

      await writeTrustedAuditEventInTx(asAuditTx(tx), {
        ...reloadAuditInput(input.audit, auth, context),
        metadata: {
          ...reloadAuditInput(input.audit, auth, context).metadata,
          overlaySourceSha256: storedSource.checksumSha256 || sha256Hex(sourceBytes),
          artifactSha256: artifactSha
        }
      });

      transactionBodyCompleted = true;
      return run;
    });
  } catch (error) {
    // Failed transactions have no run for the retention sweeper to discover.
    // Preserve the original failure if an optional store cleanup also fails.
    // A failed COMMIT response may still have committed; retain those objects.
    if (!transactionBodyCompleted) {
      await Promise.allSettled([storedSource.storageKey, artifactKey]
        .filter((key): key is string => key !== null)
        .map((key) => objectStore.delete?.(key)));
    }
    throw error;
  }

  const targets = await listReloadRunTargets(db, input.runId);
  return toReloadRunDto(row, targets, input.overlaySource);
}

async function assertLibraryUntouched(
  db: Queryable,
  projectId: string,
  organizationId: string,
  before: LibraryFingerprint
) {
  const after = await readLibraryFingerprint(db, { organizationId, projectId });
  if (
    after.bindingRevisionCount !== before.bindingRevisionCount ||
    after.bindingRevisionChecksum !== before.bindingRevisionChecksum ||
    after.draftCount !== before.draftCount ||
    after.baselineCount !== before.baselineCount ||
    after.workingFileVersionTip !== before.workingFileVersionTip
  ) {
    throw new ApiError(
      "CONFLICT",
      "The parameter library changed while the reload run was in progress. Retry the run.",
      { code: "reload-library-changed", before, after }
    );
  }
}

export async function getReloadRun(
  db: Queryable,
  objectStore: ObjectStore,
  auth: AuthContext,
  runId: string
): Promise<ReloadRunDto> {
  requireDtsReloadView(auth);
  const row = await getReloadRunRow(db, { organizationId: auth.organization.id, runId });
  if (!row) {
    throw new ApiError("NOT_FOUND", "Reload run was not found.", { runId });
  }
  requireReloadProjectScope(auth, row.project_id);

  const targets = await listReloadRunTargets(db, runId);
  const createdAt = row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);
  const completedAt = row.completed_at
    ? row.completed_at instanceof Date
      ? row.completed_at.toISOString()
      : String(row.completed_at)
    : null;
  const artifactRetentionExpired = isReloadArtifactRetentionExpired(createdAt, completedAt);

  let overlaySource: string | null = null;
  if (row.overlay_source_storage_key && !artifactRetentionExpired) {
    const bytes = await objectStore.get(row.overlay_source_storage_key);
    overlaySource = bytes.toString("utf8");
  }
  return toReloadRunDto(row, targets, overlaySource, { artifactRetentionExpired });
}

/**
 * Read a reload run as its stored DTO without touching the object store
 * (overlaySource stays null). Same gate as `getReloadRun`: the reload read
 * permission (`debugging:view` or `debugging:dts-reload`) plus organization
 * scope. Serves cross-module readers of the run evidence — currently the
 * knowledge distillation path, which must couple ONLY to this stored DTO.
 */
export async function getReloadRunRecord(
  db: Queryable,
  auth: AuthContext,
  runId: string,
  invocation?: UserInvocationContext | AgentInvocationContext
): Promise<ReloadRunDto> {
  requireDtsReloadView(auth);
  const organizationId = invocation?.operatingOrganization?.id ?? auth.organization.id;
  if (invocation) assertTrustedInvocationMatchesScope(auth, invocation, organizationId, "Stored reload evidence");
  const row = await getReloadRunRow(db, { organizationId, runId });
  if (!row) {
    throw new ApiError("NOT_FOUND", "Reload run was not found.", { runId });
  }
  requireReloadProjectScope(auth, row.project_id);

  const targets = await listReloadRunTargets(db, runId);
  const createdAt = row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);
  const completedAt = row.completed_at
    ? row.completed_at instanceof Date
      ? row.completed_at.toISOString()
      : String(row.completed_at)
    : null;
  return toReloadRunDto(row, targets, null, {
    artifactRetentionExpired: isReloadArtifactRetentionExpired(createdAt, completedAt)
  });
}

export async function getReloadRunArtifact(
  db: Queryable,
  objectStore: ObjectStore,
  auth: AuthContext,
  runId: string
): Promise<{ fileName: string; contentType: string; bytes: Buffer; sha256: string }> {
  requireDtsReloadView(auth);
  const row = await getReloadRunRow(db, { organizationId: auth.organization.id, runId });
  if (!row) {
    throw new ApiError("NOT_FOUND", "Reload run was not found.", { runId });
  }
  requireReloadProjectScope(auth, row.project_id);

  const createdAt = row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);
  const completedAt = row.completed_at
    ? row.completed_at instanceof Date
      ? row.completed_at.toISOString()
      : String(row.completed_at)
    : null;
  // Retention is checked before artifact presence so a swept run (blob deleted, key nulled) still
  // reports the honest 410-expired rather than a misleading 409 "may have been blocked".
  if (isReloadArtifactRetentionExpired(createdAt, completedAt)) {
    throw new ApiError(
      "GONE",
      "This reload run's overlay artifact has passed its retention window and is no longer downloadable.",
      {
        code: "reload-artifact-expired",
        runId,
        retentionDays: RELOAD_ARTIFACT_RETENTION_DAYS,
        completedAt,
        createdAt
      }
    );
  }

  if (!row.overlay_artifact_storage_key || !row.overlay_artifact_sha256) {
    throw new ApiError(
      "CONFLICT",
      "This reload run has no compiled artifact to download (it may have been blocked).",
      { runId, status: row.status }
    );
  }

  const bytes = await objectStore.get(row.overlay_artifact_storage_key);
  return {
    fileName: `debug-overlay-${runId}.dtbo`,
    contentType: "application/octet-stream",
    bytes,
    sha256: row.overlay_artifact_sha256
  };
}

export type ReclaimStaleDeployingResult = {
  reclaimedRuns: number;
  runIds: string[];
};

/**
 * Reclaim reload runs wedged in `deploying` by a crashed deployer: those whose deploy heartbeat is
 * older than `RELOAD_DEPLOY_RECLAIM_AFTER_MS` are reset to `failed` (`deploy-reclaimed`) so they can
 * be deployed again. The in-request try/finally already handles thrown errors; this covers process
 * death. Cross-organization platform maintenance intended for a scheduled / ops invocation. The
 * time gate exceeds the worst-case deploy window, so a live deployer's run is never reclaimed.
 */
export async function reclaimStaleDeployingReloadRuns(
  db: Database,
  options: { now?: () => Date; staleAfterMs?: number; batchLimit?: number } = {}
): Promise<ReclaimStaleDeployingResult> {
  const now = options.now ?? (() => new Date());
  const staleAfterMs = options.staleAfterMs ?? RELOAD_DEPLOY_RECLAIM_AFTER_MS;
  const batchLimit = options.batchLimit ?? 200;
  const olderThanIso = new Date(now().getTime() - staleAfterMs).toISOString();

  const reclaimed = await reclaimStaleDeployingReloadRunRows(db, {
    olderThanIso,
    failureCode: DEPLOY_RECLAIMED_FAILURE_CODE,
    limit: batchLimit
  });
  return { reclaimedRuns: reclaimed.length, runIds: reclaimed.map((row) => row.id) };
}

export type SweepReloadArtifactsResult = {
  scannedRuns: number;
  reclaimedRuns: number;
  deletedBlobs: number;
};

/**
 * Physically reclaim overlay blobs (artifact + source) for reload runs past the retention window
 * and null their storage keys. Digests, byte sizes, and the reload snapshot stay on the row, and
 * retention checks keep reporting the artifact as expired by timestamp — this only reclaims storage.
 *
 * Cross-organization platform maintenance intended for a scheduled / ops invocation. No-op when the
 * object store cannot delete. Per-run failures leave that run's keys in place so a later sweep
 * retries rather than orphaning an undeleted blob.
 */
export async function sweepExpiredReloadArtifacts(
  db: Database,
  objectStore: ObjectStore,
  options: { now?: () => Date; batchLimit?: number; organizationId?: string } = {}
): Promise<SweepReloadArtifactsResult> {
  const remove = objectStore.delete?.bind(objectStore);
  if (!remove) {
    return { scannedRuns: 0, reclaimedRuns: 0, deletedBlobs: 0 };
  }

  const now = options.now ?? (() => new Date());
  const batchLimit = options.batchLimit ?? 200;
  const retentionMs = RELOAD_ARTIFACT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const olderThanIso = new Date(now().getTime() - retentionMs).toISOString();

  const expired = await listExpiredReloadArtifactRuns(db, {
    olderThanIso,
    limit: batchLimit,
    organizationId: options.organizationId
  });
  let reclaimedRuns = 0;
  let deletedBlobs = 0;
  for (const run of expired) {
    const keys = [run.overlay_artifact_storage_key, run.overlay_source_storage_key].filter(
      (key): key is string => typeof key === "string" && key.length > 0
    );
    try {
      for (const key of keys) {
        await remove(key);
        deletedBlobs += 1;
      }
      await clearReloadRunStorageKeys(db, { organizationId: run.organization_id, runId: run.id });
      reclaimedRuns += 1;
    } catch {
      // Leave this run's keys in place so a later sweep retries; never null a key whose blob survived.
    }
  }

  return { scannedRuns: expired.length, reclaimedRuns, deletedBlobs };
}

export async function deployReloadRun(
  db: Database,
  objectStore: ObjectStore,
  auth: AuthContext,
  input: DeployReloadRunInput,
  deps: DeployReloadDeps,
  context: DtsReloadServiceContext
): Promise<ReloadRunDto> {
  const trustedContext = assertDtsReloadInvocationContext(auth, context);
  requireDtsReload(auth);

  await requireDtsReloadUserInvocation(auth, {
    context: trustedContext,
    action: "deploy",
    runId: input.runId,
  });

  if (!input.confirmationTokens.includes(DTS_RELOAD_CONFIRMATION_TOKEN)) {
    throw new ApiError(
      "VALIDATION_FAILED",
      `Deploying a reload run requires confirmation token "${DTS_RELOAD_CONFIRMATION_TOKEN}".`,
      { code: "missing-dts-reload-confirmation", requiredToken: DTS_RELOAD_CONFIRMATION_TOKEN }
    );
  }

  const run = await getReloadRun(db, objectStore, auth, input.runId);
  requireDtsReloadProjectMutation(auth, run.projectId);
  await requireCurrentReloadLifecycle(db, auth.organization.id, run.id);
  if (!run.artifact?.sha256) {
    throw new ApiError("CONFLICT", "Reload run has no compiled overlay artifact to deploy.", {
      code: "reload-artifact-missing",
      runId: input.runId
    });
  }

  // An artifact past its retention window must not be deployed — deploy is more dangerous than
  // download (which already refuses expired artifacts), and the library has likely drifted.
  if (run.artifactRetentionExpired) {
    throw new ApiError(
      "GONE",
      "This reload run's overlay artifact has passed its retention window and can no longer be deployed. Start a fresh run.",
      { code: "reload-artifact-expired", runId: run.id, retentionDays: RELOAD_ARTIFACT_RETENTION_DAYS }
    );
  }

  // Device identity is derived from the bridge server-side; the pinned restore device must match it.
  const canonicalDeviceId = bridgeCanonicalDeviceId(input.bridgeId);
  if (run.purpose === "restore-baseline") {
    if (!run.deviceId?.trim()) {
      throw new ApiError(
        "CONFLICT",
        "Restore-baseline run is missing its pinned device id; refuse deploy.",
        { code: "restore-device-unpinned", runId: run.id }
      );
    }
    if (canonicalDeviceId !== run.deviceId) {
      throw new ApiError(
        "CONFLICT",
        "Restore-baseline deploy must target the same device the restore run was started for.",
        {
          code: "restore-device-mismatch",
          runId: run.id,
          pinnedDeviceId: run.deviceId,
          deployDeviceId: canonicalDeviceId
        }
      );
    }
  }

  // Every deploy must re-resolve the exact canonical binding/value/source pins captured by the
  // run. A candidate that drifted after compilation is a different write and must be refused
  // before any device-side work or deploy milestone is emitted.
  await assertReloadRunCanonicalPinsCurrent(db, auth, run);

  // Re-run the sensitive-node gate against the deployer's capability + confirmation. The start-time
  // gate cannot vouch for a different subject who triggers the actual device write here.
  await assertDeploySensitiveReloadAllowed(db, auth, run, input, trustedContext);

  const row = await getReloadRunRow(db, { organizationId: auth.organization.id, runId: input.runId });
  if (!row?.overlay_artifact_storage_key) {
    throw new ApiError("CONFLICT", "Reload run has no compiled overlay artifact to deploy.", {
      code: "reload-artifact-missing",
      runId: input.runId
    });
  }
  const artifactBytes = await objectStore.get(row.overlay_artifact_storage_key);

  const audits = auditKindsForPurpose(run.purpose);

  // Emitted only after every cheap refusal above has passed, so a rejected deploy never leaves a
  // dangling "deploy-started" with no terminal counterpart.
  await writeReloadMilestoneAudit(
    db,
    auth,
    {
      kind: audits.deployStarted,
      action: "deploy",
      projectId: run.projectId,
      runId: run.id,
      severity: "High",
      metadata: {
        phase: "deploy",
        purpose: run.purpose,
        deviceId: canonicalDeviceId,
        bridgeId: input.bridgeId,
        targetRef: input.targetRef,
        protocol: input.protocol,
        confirmationToken: "confirm-dts-reload",
        artifactSha256: run.artifact.sha256
      }
    },
    trustedContext
  );

  // Residue is applied inside the persistProgress callback so it runs while the device lease is
  // still held (executeReloadDeploy releases the lease only after this callback returns). This
  // serialises residue bookkeeping against a concurrent restore-baseline on the same device.
  let residueAction: "set" | "clear" | "none" = "none";

  let result: ReloadRunDto;
  try {
    const admissionDb = db, rpc = deps.bridgeRpcClient;
    let deployWasClaimed = false;
    db = reloadCompletionDatabase(db, { runId: run.id, organizationId: auth.organization.id, deviceId: canonicalDeviceId, wasClaimed: () => deployWasClaimed });
    deps = { ...deps, bridgeRpcClient: { ...rpc, call: (...args) => admissionDb.transaction(async tx => {
      await requireCurrentReloadLifecycle(tx, auth.organization.id, run.id);
      return rpc.call(...args);
    }) } };
    result = await db.transaction(async (tx) => {
      await lockReloadCanonicalSourceCohorts(tx, auth, run);
      await assertReloadRunCanonicalPinsCurrent(tx, auth, run);
      return executeReloadDeploy({
      db,
      auth,
      run,
      artifactBytes,
      deploy: input,
      deps,
      // The source cohort/Bindings are locked by the surrounding transaction, which stays open
      // through bridge I/O. Keep the exact-pin assertion on that same connection immediately
      // before device setup.
      beforeDeviceIo: () => assertReloadRunCanonicalPinsCurrent(tx, auth, run),
      persistProgress: async (update, options) => {
        const payload = {
          runId: run.id,
          organizationId: auth.organization.id,
          status: update.status,
          failureCode: update.failureCode,
          steps: update.steps,
          deviceId: update.deviceId,
          bridgeId: update.bridgeId,
          bridgeMachineLabel: update.bridgeMachineLabel,
          targetRef: update.targetRef,
          protocol: update.protocol,
          integrityCheck: update.integrityCheck,
          reloadSnapshot: update.reloadSnapshot,
          completedAt: update.completedAt
        };
        if (options?.claim) {
          // Claim and the final canonical pin check share one transaction. The early check above
          // gives a cheap refusal before deploy milestones; this second check closes the race in
          // which a value/source pin changes between that read and the deploy claim.
          const claimed = await db.transaction(async (tx) => {
            await requireCurrentReloadLifecycle(tx, auth.organization.id, run.id);
            const next = await claimReloadRunForDeploy(tx, payload);
            if (!next) return null;
            await assertReloadRunCanonicalPinsCurrent(tx, auth, run);
            return next;
          });
          if (!claimed) {
            throw new ApiError(
              "CONFLICT",
              "Reload run is already being deployed (or is no longer deployable).",
              { code: "reload-deploy-already-in-progress", runId: run.id, status: run.status }
            );
          }
          deployWasClaimed = true;
          return toReloadRunDto(claimed, run.targets, run.overlaySource);
        }
        if (update.completedAt === null) {
          const updated = await updateReloadRunDeployState(db, payload);
          return toReloadRunDto(updated, run.targets, run.overlaySource);
        }

        // Terminal persist (has completedAt): deploy state, residue bookkeeping (while
        // the device lease is still held), and the terminal audit commit together
        // (ADR-0027). The deploy-started milestone above deliberately stays outside.
        const terminalAudit =
          update.status === "verified"
            ? { kind: audits.verified, action: "verified" as const }
            : update.status === "contradicted"
              ? { kind: audits.contradicted, action: "contradicted" as const }
              : update.status === "unverifiable"
                ? { kind: audits.unverifiable, action: "unverifiable" as const }
                : { kind: audits.failed, action: "failed" as const };
        return db.transaction(async (tx) => {
          const updated = await updateReloadRunDeployState(tx, payload);
          if (update.deviceId) {
            residueAction = await applyResidueForDeployTerminal(tx, {
              organizationId: auth.organization.id,
              deviceId: update.deviceId,
              projectId: run.projectId,
              runId: run.id,
              purpose: run.purpose,
              status: update.status,
              failureCode: update.failureCode,
              targets: run.targets,
              restoresSourceRunId: run.restoresSourceRunId
            });
          }
          const dto = toReloadRunDto(updated, run.targets, run.overlaySource);
          await writeTrustedAuditEventInTx(asAuditTx(tx), {
            ...reloadAuditInput(
              {
                kind: terminalAudit.kind,
                action: terminalAudit.action,
                projectId: run.projectId,
                runId: run.id,
                severity: "High",
                metadata: {
                  phase: "deploy",
                  purpose: run.purpose,
                  status: update.status,
                  failureCode: update.failureCode,
                  deviceId: update.deviceId,
                  bridgeId: update.bridgeId,
                  integrityCheck: update.integrityCheck,
                  reloadSnapshot: reloadSnapshotAuditSummary(update.reloadSnapshot),
                  residueAction
                }
              },
              auth,
              trustedContext
            )
          });
          return dto;
        });
      }
      });
    });
  } catch (error) {
    // A throw after the deploy-started audit (bridge offline / not-found / upgrade required /
    // claim conflict) still gets a terminal audit so the started event is never left dangling.
    await writeReloadMilestoneAudit(
      db,
      auth,
      {
        kind: audits.failed,
        action: "failed",
        projectId: run.projectId,
        runId: run.id,
        severity: "High",
        metadata: {
          phase: "deploy",
          purpose: run.purpose,
          status: "failed",
          bridgeId: input.bridgeId,
          deviceId: canonicalDeviceId,
          refused: true,
          failureCode: error instanceof ApiError ? String(error.details?.code ?? error.code) : "deploy-error",
          message: error instanceof Error ? error.message : String(error)
        }
      },
      trustedContext
    );
    throw error;
  }

  return result;
}
