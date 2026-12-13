import { changeCenterHref } from "../../../src/domain/parameters/changeCenterUrl";
import { parameterOrganizationId } from "../parameters/operatingScope";
import { createHash, randomUUID } from "node:crypto";
import pg from "pg";

import type { AuthContext } from "../auth/types";
import type { ObjectStore } from "../logs/objectStore";
import { objectStoreFailureLabel } from "../logs/objectStoreFailure";
import { canAdminParameters } from "../parameter-kernel/policy";
import { listOpenConflicts } from "../parameters/fileSyncConflictRepository";
import type { Database, Queryable } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import { listConfigSetMemberFiles } from "./baselineRepository";
import { getConfigSetById } from "./configSetRepository";
import { ConfigSetSourceReadError } from "./configSetSnapshot";
import { DtsCacheMiss } from "./dtsToolchain";
import { reportDtsStage } from "./dtsProgress";
import { countBlockingIdentityMappingTasksForRevision } from "../parameter-topology/bindingService";
import { listPendingCanonicalValueChangeRequestIds } from "../parameter-bindings/drafts/changeRepository";
import { getLatestConfigRevision } from "../parameter-topology/repository";
import { runValidationGate, type ValidationGateDeps, type ValidationGateResult, type ValidationGateStage } from "./validationGate";
import type { DtsSourceLocatorDto } from "./structuralReadRepository";

export type ReleaseReadinessLevel = "blocked" | "warning" | "ready" | "in-sync";

const gateStageLabels: Record<ValidationGateStage, string> = {
  configuration: "读取配置组成", identity: "确认校验操作人", sources: "读取修订源码", json: "解析 JSON 文件", catalog: "读取参数目录",
  resolve: "解析设备树", values: "校验已登记参数", toolchain: "执行 DTS 校验", audit: "记录校验审计"
};

export type ReleaseReadinessSeverity = "blocker" | "warning";

export type ReleaseReadinessRemediationKind =
  | "assign-member-version"
  | "resolve-conflict"
  | "complete-pending-change"
  | "fix-validation"
  | "resolve-governance-task"
  | "acknowledge-warning"
  | "retry-evaluation";

export type ReleaseReadinessTarget = {
  fileId?: string;
  fileName?: string;
  nodePath?: string;
  propertyName?: string;
  source?: DtsSourceLocatorDto;
  conflictId?: string;
  changeRequestId?: string;
  configRevisionId?: string;
};

export type ReleaseReadinessIssue = {
  id: string;
  severity: ReleaseReadinessSeverity;
  code: string;
  message: string;
  target?: ReleaseReadinessTarget;
  remediation: {
    kind: ReleaseReadinessRemediationKind;
    label: string;
    href?: string;
  };
  acknowledgementRequired?: boolean;
  acknowledged?: boolean;
};

export type ReleaseReadinessResult = {
  available: boolean;
  level: ReleaseReadinessLevel;
  blockers: ReleaseReadinessIssue[];
  warnings: ReleaseReadinessIssue[];
  gateToken: string;
  evaluatedAt: string;
  configSetId: string;
  projectId: string;
  releasedBaselineId?: string;
  canCreateBaseline: boolean;
  canRelease: boolean;
  unavailableReason?: string;
};

export type EvaluateReleaseReadinessInput = {
  configSetId: string;
  acknowledgedWarningIds?: string[];
  requestId?: string;
};

export type EvaluateReleaseReadinessDeps = Partial<ValidationGateDeps> & {
  objectStore?: ObjectStore;
  /** Test seam: skip live validation gate and inject result. */
  validationGate?: ValidationGateResult | null;
  /** Test seam: skip open-conflict lookup. */
  openConflicts?: Awaited<ReturnType<typeof listOpenConflicts>>;
  /** Test seam: skip pending CR count. */
  pendingChangeCount?: number;
};

function requireParameterFileAdmin(auth: AuthContext) {
  if (!canAdminParameters(auth)) {
    throw new ApiError("FORBIDDEN", "Forbidden.", { permission: "admin:access" });
  }
}

function issueId(code: string, targetKey: string) {
  return `${code}:${targetKey}`;
}

// The HTTP server normally supplies a UUID. Custom request headers can contain
// arbitrary text, so generate a fresh public diagnostic reference in that case.
function gateReference(requestId?: string) {
  return requestId && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(requestId) ? requestId : randomUUID();
}

type ReadinessLookupStage = "config-set-members" | "open-conflicts" | "pending-changes" | "canonical-pending-changes";

function logGateFailure(reference: string, configSetId: string, stage: ValidationGateStage | ReadinessLookupStage, error: unknown) {
  const source = error instanceof ConfigSetSourceReadError ? error : undefined;
  const database = error instanceof pg.DatabaseError ? error : undefined;
  const reason = source ? "config-set-source-read-failed"
    : database && /^[0-9A-Z]{5}$/.test(database.code ?? "") ? `PostgreSQL ${database.code}`
    : error instanceof ApiError ? error.code
    : error instanceof TypeError ? "TypeError" : error instanceof RangeError ? "RangeError"
    : error instanceof SyntaxError ? "SyntaxError" : "unexpected-error";
  // Keep the application frame, without the exception text, signed URL or absolute path.
  const frame = error instanceof Error ? error.stack?.slice(Error.prototype.toString.call(error).length)
    .match(/^\s*at [^\r\n]*?\/(server\/(?:[\w-]+\/)*[\w.-]+\.[cm]?[jt]s:\d+:\d+)\)?$/m)?.[1] : undefined;
  const systemCode = source ? source.details.storageFailure : database || error instanceof ApiError ? undefined : objectStoreFailureLabel(error);
  console.error("[release-readiness]", JSON.stringify({ reference, configSetId, stage, reason, frame, systemCode, fileId: source?.fileId }));
}

export async function checkReleaseValidation(
  db: Database,
  auth: AuthContext,
  input: { configSetId: string; forRelease: boolean; requestId?: string },
  deps: ValidationGateDeps
): Promise<{ gate: ValidationGateResult } | { issue: ReleaseReadinessIssue; reference: string; stage: ValidationGateStage }> {
  const reference = gateReference(input.requestId);
  let stage: ValidationGateStage = "configuration";
  try {
    const gate = await runValidationGate(db, auth, { configSetId: input.configSetId, forRelease: input.forRelease }, deps,
      { requestId: reference, onStage: current => {
        stage = current;
        if (current === "sources") reportDtsStage("sources");
        if (current === "resolve") reportDtsStage("resolve");
        if (current === "values") reportDtsStage("parameters");
        if (current === "audit") reportDtsStage("checks");
      } });
    return { gate };
  } catch (error) {
    if (deps.cachedOnly && error instanceof DtsCacheMiss) throw error;
    // Keep DTS diagnostics and the strict release path's existing domain errors.
    if (error instanceof ApiError && (error.code === "CONFLICT" || (input.forRelease && error.code !== "INTERNAL_ERROR"))) throw error;
    logGateFailure(reference, input.configSetId, stage, error);
    const issue: ReleaseReadinessIssue = error instanceof ConfigSetSourceReadError ? {
      id: issueId("config-set-source-read-failed", error.fileId),
      severity: "blocker",
      code: "config-set-source-read-failed",
      message: error.message,
      target: { fileId: error.fileId, fileName: error.fileName },
      remediation: { kind: "retry-evaluation", label: `请检查源码存储及该版本的读取权限，然后重新检查。诊断编号 ${reference}。` }
    } : {
      id: issueId("readiness-unavailable", input.configSetId),
      severity: "blocker",
      code: "readiness-unavailable",
      message: `定版检查在“${gateStageLabels[stage]}”阶段中断。`,
      remediation: { kind: "retry-evaluation", label: `请重新检查。若仍然失败，请将诊断编号 ${reference} 提供给管理员查询 API 日志。` }
    };
    return { issue, reference, stage };
  }
}

function fingerprintPayload(parts: Record<string, unknown>) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

async function countPendingChangeRequests(
  db: Queryable,
  input: { organizationId: string; projectId: string }
): Promise<number> {
  const result = await db.query<{ count: string | number }>(
    `
    select count(*)::int as count
    from parameter_change_requests
    where organization_id = $1
      and project_id = $2
      and status in ('submitted', 'hardware_review', 'software_review', 'software_merge')
    `,
    [input.organizationId, input.projectId]
  );
  return Number(result.rows[0]?.count ?? 0);
}

function sortIssues(issues: ReleaseReadinessIssue[]) {
  const severityRank = { blocker: 0, warning: 1 };
  return [...new Map(issues.map((issue) => [issue.id, issue])).values()].sort((a, b) => {
    const severity = severityRank[a.severity] - severityRank[b.severity];
    if (severity !== 0) return severity;
    return a.id.localeCompare(b.id);
  });
}

async function workingMatchesReleasedTip(
  db: Queryable,
  input: {
    members: Awaited<ReturnType<typeof listConfigSetMemberFiles>>;
    releasedBaselineId: string;
  }
): Promise<boolean> {
  // Compare version identities and immutable object keys without loading source names,
  // full version DTOs, or historical baseline metadata.
  const { rows } = await db.query<{ fileId: string; fileVersionId: string; storageKey: string }>(`
    select member.file_id as "fileId", member.file_version_id as "fileVersionId", version.storage_key as "storageKey"
    from dts_release_baseline_members member
    left join project_parameter_file_versions version on version.id=member.file_version_id and version.file_id=member.file_id
    where member.baseline_id=$1`, [input.releasedBaselineId]);
  const workingByFile = new Map(input.members.map((member) => [member.fileId, member]));
  return rows.length === workingByFile.size && rows.every(tip => {
    const working = workingByFile.get(tip.fileId);
    return !!tip.storageKey && !!working?.currentVersionId && (working.currentVersionId === tip.fileVersionId ||
      (!!working.currentVersionStorageKey && working.currentVersionStorageKey === tip.storageKey));
  });
}

function deriveLevel(input: {
  blockers: ReleaseReadinessIssue[];
  warnings: ReleaseReadinessIssue[];
  inSync: boolean;
}): ReleaseReadinessLevel {
  if (input.blockers.length > 0) return "blocked";
  const unacked = input.warnings.filter((item) => item.acknowledgementRequired && !item.acknowledged);
  if (unacked.length > 0) return "warning";
  if (input.inSync) return "in-sync";
  return "ready";
}

/**
 * Server-owned release readiness for one config set (PCW-D7 / #237).
 * Callers must not reconstruct create/release permission from unrelated client counts.
 */
export async function evaluateReleaseReadiness(
  db: Database,
  auth: AuthContext,
  input: EvaluateReleaseReadinessInput,
  deps: EvaluateReleaseReadinessDeps = {}
): Promise<ReleaseReadinessResult> {
  requireParameterFileAdmin(auth);

  const evaluatedAt = new Date().toISOString();
  const acknowledged = new Set(input.acknowledgedWarningIds ?? []);

  const configSet = await getConfigSetById(db, {
    organizationId: parameterOrganizationId(auth),
    configSetId: input.configSetId
  });
  if (!configSet) {
    throw new ApiError("NOT_FOUND", "Config set not found.", { configSetId: input.configSetId });
  }

  const unavailable = (stage: ReadinessLookupStage, error: unknown, reason: string): ReleaseReadinessResult => {
    logGateFailure(gateReference(input.requestId), input.configSetId, stage, error);
    const blockers: ReleaseReadinessIssue[] = [
      {
        id: issueId("readiness-unavailable", input.configSetId),
        severity: "blocker",
        code: "readiness-unavailable",
        message: reason,
        remediation: { kind: "retry-evaluation", label: "Retry readiness evaluation" }
      }
    ];
    const gateToken = fingerprintPayload({
      v: 1,
      available: false,
      configSetId: input.configSetId,
      reason,
      evaluatedAt
    });
    return {
      available: false,
      level: "blocked",
      blockers,
      warnings: [],
      gateToken,
      evaluatedAt,
      configSetId: input.configSetId,
      projectId: configSet.projectId,
      canCreateBaseline: false,
      canRelease: false,
      unavailableReason: reason
    };
  };

  let members;
  try {
    members = await listConfigSetMemberFiles(db, input.configSetId);
  } catch (error) {
    return unavailable("config-set-members", error, "Release readiness could not load config set members.");
  }

  deps.sourceRead?.checkMembers(members);
  const blockers: ReleaseReadinessIssue[] = [];
  const warnings: ReleaseReadinessIssue[] = [];

  const primary = members.find((member) => member.role === "base");
  if (members.length === 0 || !primary) {
    blockers.push({
      id: issueId("missing-primary-version", input.configSetId),
      severity: "blocker",
      code: "missing-primary-version",
      message: "Config set has no primary (base) member version to snapshot.",
      remediation: { kind: "assign-member-version", label: "Assign a base member with an active version" }
    });
  } else if (!primary.currentVersionId) {
    blockers.push({
      id: issueId("missing-primary-version", primary.fileId),
      severity: "blocker",
      code: "missing-primary-version",
      message: `Primary member “${primary.fileName}” has no current version.`,
      target: { fileId: primary.fileId, fileName: primary.fileName },
      remediation: { kind: "assign-member-version", label: "Activate or upload a current version for the base member" }
    });
  }

  for (const member of members) {
    if (!member.currentVersionId) {
      blockers.push({
        id: issueId("missing-member-version", member.fileId),
        severity: "blocker",
        code: "missing-member-version",
        message: `Member “${member.fileName}” has no current version and cannot be baselined.`,
        target: { fileId: member.fileId, fileName: member.fileName },
        remediation: { kind: "assign-member-version", label: "Activate a current version for this member" }
      });
    }
  }

  const memberFileIds = new Set(members.map((member) => member.fileId));
  let openConflicts = deps.openConflicts;
  if (openConflicts === undefined) {
    try {
      openConflicts = await listOpenConflicts(db, {
        organizationId: parameterOrganizationId(auth),
        projectId: configSet.projectId
      });
    } catch (error) {
      // Infrastructure faults must not masquerade as open conflicts (CW-B2).
      return unavailable("open-conflicts", error, "Release readiness could not load open conflicts.");
    }
  }

  for (const conflict of openConflicts) {
    if (conflict.fileId && memberFileIds.size > 0 && !memberFileIds.has(conflict.fileId)) {
      continue;
    }
    blockers.push({
      id: issueId("open-conflict", conflict.id),
      severity: "blocker",
      code: "open-conflict",
      message: `Open file/UI conflict on ${conflict.parameterName ?? conflict.fileName ?? conflict.id}.`,
      target: {
        conflictId: conflict.id,
        fileId: conflict.fileId,
        fileName: conflict.fileName,
        nodePath: conflict.nodePath ?? conflict.sourceNodePath,
        propertyName: conflict.propertyName,
        source: conflict.source
      },
      remediation: { kind: "resolve-conflict", label: "Resolve conflict in the Conflicts task dock" }
    });
  }

  let pendingChangeCount = deps.pendingChangeCount;
  if (pendingChangeCount === undefined) {
    try {
      pendingChangeCount = await countPendingChangeRequests(db, {
        organizationId: parameterOrganizationId(auth),
        projectId: configSet.projectId
      });
    } catch (error) {
      return unavailable("pending-changes", error, "Release readiness could not load pending change requests.");
    }
  }
  let canonicalPendingRequestIds: string[];
  try {
    canonicalPendingRequestIds = await listPendingCanonicalValueChangeRequestIds(db, {
      organizationId: parameterOrganizationId(auth),
      projectId: configSet.projectId,
      configSetId: input.configSetId
    });
  } catch (error) {
    return unavailable("canonical-pending-changes", error, "Release readiness could not load pending change requests.");
  }
  const totalPendingChangeCount = pendingChangeCount + canonicalPendingRequestIds.length;
  if (totalPendingChangeCount > 0) {
    blockers.push({
      id: issueId("pending-change", configSet.projectId),
      severity: "blocker",
      code: "pending-change",
      message: `${totalPendingChangeCount} server-visible pending change request(s) must complete before release (${canonicalPendingRequestIds.length} canonical, ${pendingChangeCount} legacy).`,
      ...(canonicalPendingRequestIds[0] ? { target: { changeRequestId: canonicalPendingRequestIds[0] } } : {}),
      remediation: {
        kind: "complete-pending-change", label: "Review pending change requests or withdraw your submissions",
        href: changeCenterHref("review", { project: configSet.projectId, request: canonicalPendingRequestIds[0] })
      }
    });
  }

  let blockingTaskCount = 0;
  let configRevisionId: string | undefined;
  try {
    const revision = await getLatestConfigRevision(db, {
      organizationId: parameterOrganizationId(auth),
      projectId: configSet.projectId,
      configSetId: input.configSetId
    });
    if (revision) {
      configRevisionId = revision.id;
      blockingTaskCount = await countBlockingIdentityMappingTasksForRevision(db, {
        organizationId: parameterOrganizationId(auth),
        configRevisionId: revision.id
      });
    }
  } catch (error) {
    blockers.push({
      id: issueId("publish-blocking-governance", input.configSetId),
      severity: "blocker",
      code: "publish-blocking-governance",
      message: error instanceof Error ? error.message : "Failed to evaluate governance tasks.",
      remediation: { kind: "resolve-governance-task", label: "Resolve identity mapping governance tasks" }
    });
  }
  if (blockingTaskCount > 0) {
    blockers.push({
      id: issueId("publish-blocking-governance", configRevisionId ?? input.configSetId),
      severity: "blocker",
      code: "publish-blocking-governance",
      message: `${blockingTaskCount} publish-blocking identity/cardinality task(s) remain open.`,
      target: { configRevisionId },
      remediation: { kind: "resolve-governance-task", label: "Resolve identity mapping governance tasks" }
    });
  }

  deps.sourceRead?.checkRevision(configRevisionId);
  let gate: ValidationGateResult | null = deps.validationGate ?? null;
  if (deps.validationGate === undefined) {
    if (!deps.objectStore) {
      // Without an object store, skip toolchain validation rather than claiming ready falsely.
      // Create/release paths inject the store; read path may still report other blockers.
      gate = null;
    } else {
      try {
        const validation = await checkReleaseValidation(db, auth, { configSetId: input.configSetId, forRelease: false, requestId: input.requestId },
          { objectStore: deps.objectStore, validator: deps.validator, toolchain: deps.toolchain,
            cachedOnly: deps.cachedOnly, sourceRead: deps.sourceRead });
        if ("gate" in validation) gate = validation.gate;
        else blockers.push(validation.issue);
      } catch (error) {
        if (error instanceof ApiError && error.code === "CONFLICT") {
          if (error.details.code === "readiness-gate-stale") throw error;
          const diagnostics = (error.details as { diagnostics?: Array<{ file?: string; message?: string; severity?: string }> } | undefined)
            ?.diagnostics;
          const hard = (diagnostics ?? []).filter((item) => item.severity === "error");
          if (hard.length === 0) {
            blockers.push({
              id: issueId("hard-validation-error", input.configSetId),
              severity: "blocker",
              code: "hard-validation-error",
              message: error.message,
              remediation: { kind: "fix-validation", label: "Fix hard validation errors" }
            });
          } else {
            for (const diagnostic of hard) {
              const fileName = diagnostic.file ?? "config-set";
              blockers.push({
                id: issueId("hard-validation-error", `${fileName}:${diagnostic.message ?? "error"}`),
                severity: "blocker",
                code: "hard-validation-error",
                message: diagnostic.message ?? error.message,
                target: { fileName },
                remediation: { kind: "fix-validation", label: "Fix hard validation errors" }
              });
            }
          }
        } else throw error;
      }
    }
  }

  if (gate) {
    const hardErrors = gate.diagnostics.filter((item) => item.severity === "error");
    if (!gate.ok || hardErrors.length > 0) {
      for (const diagnostic of hardErrors.length > 0 ? hardErrors : [{ message: "Validation gate failed.", file: undefined as string | undefined }]) {
        blockers.push({
          id: issueId("hard-validation-error", `${diagnostic.file ?? "config-set"}:${diagnostic.message}`),
          severity: "blocker",
          code: "hard-validation-error",
          message: gate.failureCode === "toolchain-unavailable" ? "DTS 校验工具不可用，请联系管理员。" : diagnostic.message,
          target: diagnostic.file ? { fileName: diagnostic.file } : undefined,
          remediation: { kind: "fix-validation", label: "请修复配置校验问题。" }
        });
      }
    } else if (gate.requiresConfirmation) {
      const warningDiagnostics = gate.diagnostics.filter((item) => item.severity === "warning");
      const items =
        warningDiagnostics.length > 0
          ? warningDiagnostics
          : [{ message: "Toolchain validation requires explicit acknowledgement before release.", file: undefined as string | undefined }];
      for (const diagnostic of items) {
        const id = issueId("toolchain-warning", `${diagnostic.file ?? "config-set"}:${diagnostic.message}`);
        warnings.push({
          id,
          severity: "warning",
          code: "toolchain-warning",
          message: diagnostic.message,
          target: diagnostic.file ? { fileName: diagnostic.file } : undefined,
          remediation: { kind: "acknowledge-warning", label: "Review and acknowledge this warning" },
          acknowledgementRequired: true,
          acknowledged: acknowledged.has(id)
        });
      }
    }
  }

  const sortedBlockers = sortIssues(blockers);
  const sortedWarnings = sortIssues(warnings);

  let releasedBaselineId: string | undefined;
  let inSync = false;
  try {
    releasedBaselineId = (await db.query<{ id: string }>(`
      select id from dts_release_baseline where config_set_id=$1 and status='released'
      order by created_at desc, id desc limit 1`, [input.configSetId])).rows[0]?.id;
    if (releasedBaselineId && sortedBlockers.length === 0) {
      inSync = await workingMatchesReleasedTip(db, {
        members,
        releasedBaselineId
      });
    }
  } catch {
    // Released identity is optional for create; do not fail the whole gate.
  }

  const resolvedLevel = deriveLevel({
    blockers: sortedBlockers,
    warnings: sortedWarnings,
    inSync
  });

  const gateToken = fingerprintPayload({
    v: 1,
    available: true,
    configSetId: input.configSetId,
    memberVersions: members.map((m) => `${m.fileId}:${m.currentVersionId ?? ""}`).sort(),
    blockerIds: sortedBlockers.map((item) => item.id),
    warningIds: sortedWarnings.map((item) => `${item.id}:${item.acknowledged ? "1" : "0"}`),
    pendingChangeCount,
    canonicalPendingRequestIds,
    blockingTaskCount,
    acknowledged: [...acknowledged].sort()
  });

  const canCreateBaseline = resolvedLevel !== "blocked";
  const canRelease = resolvedLevel === "ready" || resolvedLevel === "in-sync";

  return {
    available: true,
    level: resolvedLevel,
    blockers: sortedBlockers,
    warnings: sortedWarnings,
    gateToken,
    evaluatedAt,
    configSetId: input.configSetId,
    projectId: configSet.projectId,
    releasedBaselineId,
    canCreateBaseline,
    canRelease
  };
}

export async function assertReleaseGateAllows(
  db: Database,
  auth: AuthContext,
  input: {
    configSetId: string;
    gateToken?: string;
    acknowledgedWarningIds?: string[];
    requestId?: string;
    action: "create" | "release";
  },
  deps: EvaluateReleaseReadinessDeps = {}
): Promise<ReleaseReadinessResult> {
  if (!input.gateToken) {
    throw new ApiError("CONFLICT", "Release readiness gate token is required.", {
      code: "readiness-gate-required",
      configSetId: input.configSetId
    });
  }

  const readiness = await evaluateReleaseReadiness(
    db,
    auth,
    { configSetId: input.configSetId, acknowledgedWarningIds: input.acknowledgedWarningIds, requestId: input.requestId },
    deps
  );

  if (!readiness.available) {
    throw new ApiError("CONFLICT", readiness.unavailableReason ?? "Release readiness is unavailable.", {
      code: "readiness-unavailable",
      configSetId: input.configSetId,
      gateToken: readiness.gateToken
    });
  }

  const interrupted = readiness.blockers.find(issue => issue.remediation.kind === "retry-evaluation");
  if (interrupted) {
    throw new ApiError("CONFLICT", `${interrupted.message} ${interrupted.remediation.label}`, {
      code: "config-set-gate-unavailable", configSetId: input.configSetId, blockers: readiness.blockers
    });
  }

  if (readiness.gateToken !== input.gateToken) {
    throw new ApiError("CONFLICT", "Release readiness gate token is stale.", {
      code: "readiness-gate-stale",
      configSetId: input.configSetId,
      gateToken: readiness.gateToken,
      level: readiness.level
    });
  }

  if (input.action === "create" && !readiness.canCreateBaseline) {
    throw new ApiError("CONFLICT", "Baseline creation is blocked by release readiness.", {
      code: "readiness-blocked",
      configSetId: input.configSetId,
      level: readiness.level,
      blockers: readiness.blockers
    });
  }

  if (input.action === "release" && !readiness.canRelease) {
    throw new ApiError("CONFLICT", "Baseline release is blocked by release readiness.", {
      code: "readiness-blocked",
      configSetId: input.configSetId,
      level: readiness.level,
      blockers: readiness.blockers,
      warnings: readiness.warnings
    });
  }

  return readiness;
}

export async function assertReleaseGatePendingWorkUnchanged(
  db: Queryable,
  auth: AuthContext,
  confirmed: ReleaseReadinessResult,
): Promise<void> {
  let pendingIds: string[];
  try {
    pendingIds = await listPendingCanonicalValueChangeRequestIds(db, {
      organizationId: parameterOrganizationId(auth), projectId: confirmed.projectId, configSetId: confirmed.configSetId
    });
  } catch {
    throw new ApiError("CONFLICT", "Release readiness could not load pending change requests.", {
      code: "readiness-unavailable", configSetId: confirmed.configSetId
    });
  }
  if (!confirmed.available || !confirmed.canCreateBaseline || fingerprintPayload({ pendingIds }) !== fingerprintPayload({ pendingIds: [] })) {
    throw new ApiError("CONFLICT", "Release readiness gate token is stale.", {
      code: "readiness-gate-stale", configSetId: confirmed.configSetId, gateToken: confirmed.gateToken
    });
  }
}
