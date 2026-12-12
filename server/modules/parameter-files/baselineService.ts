import { parameterOrganizationId, parameterInvocation, parameterScopeInvocation } from "../parameters/operatingScope";
import { randomUUID } from "node:crypto";

import { createUserInvocation, type TrustedInvocationContext } from "../auth/trustedInvocation";
import { asAuditTx, writeAuditEventInTx, type AuditTx } from "../audit/auditedWrite";
import type { AuditCorrelationContext } from "../audit/types";
import type { AuthContext } from "../auth/types";
import { requireActiveOrganization } from "../auth/organizationLifecycle";
import type { ObjectStore } from "../logs/objectStore";
import { canAdminParameters } from "../parameter-kernel/policy";
import { lockOrganizationModuleRecognition } from "../parameter-modules/recognitionLock";
import type { Database, Queryable } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import { diffResolvedDts, type StructuralChange } from "./baselineDiff";
import {
  demoteReleasedBaselinesExcept,
  getReleaseBaselineByConfigSetAndName,
  getReleaseBaselineById,
  insertReleaseBaseline,
  insertReleaseBaselineMembers,
  listConfigSetMemberFiles,
  listReleaseBaselineMembers,
  listReleaseBaselinesByConfigSet,
  updateBaselineStatus
} from "./baselineRepository";
import { getConfigSetById } from "./configSetRepository";
import { BaselineSourceRead } from "./configSetSnapshot";
import { getLatestConfigRevision } from "../parameter-topology/repository";
import { captureBaselineSourceSnapshot, type CanonicalRestorePreview } from "./canonicalBaselineRestore";
import { assertLegacySourceMutationAllowed, getFileVersionById, getProjectParameterFileById, insertFileVersion, setCurrentVersion } from "./repository";
import { isDtsStructuralIngestEnabled } from "./structuralFlag";
import { ingestDtsFileVersion } from "./structuralIngest";
import type { BaselineErratum, ReleaseBaselineDto, ReleaseBaselineMemberDto } from "./types";
import type { ValidationGateDeps, ValidationGateResult } from "./validationGate";
import { assertReleaseGateAllows, assertReleaseGatePendingWorkUnchanged, checkReleaseValidation, type EvaluateReleaseReadinessDeps } from "./releaseReadinessService";

export type BaselineServiceContext = AuditCorrelationContext;

export type BaselineGateInput = {
  gateToken?: string;
  acknowledgedWarningIds?: string[];
};

export type BaselineMemberCompareStatus = "unchanged" | "version_changed" | "file_added" | "file_removed";

export type BaselineMemberComparison = {
  fileId: string;
  fileName?: string;
  status: BaselineMemberCompareStatus;
  baselineVersionId?: string;
  currentVersionId?: string;
  structuralDiff?: StructuralChange[];
};

export type CompareBaselineResult = {
  baselineId: string;
  against: "working" | "released";
  againstBaselineId?: string;
  members: BaselineMemberComparison[];
};

export type CompareBaselineDeps = {
  objectStore?: ObjectStore;
};

export type CompareBaselineOptions = {
  /** Compare pinned members against Working config (default) or the current released tip. */
  against?: "working" | "released";
};

export type RollbackBaselineResult = {
  baselineId: string;
  restored: number;
};

export type RestorePreviewMember = {
  fileId: string;
  canonicalOwned: boolean;
  fileName?: string;
  fromVersionId: string | null;
  fromVersionNumber?: number;
  toVersionId: string;
  toVersionNumber: number;
  action: "noop" | "rollback-pointer";
};

export type RestorePreviewResult = {
  baselineId: string;
  configSetId: string;
  releasedBaselineId?: string;
  releasedBaselineUnchanged: true;
  members: RestorePreviewMember[];
  driftedCount: number;
  canonical?: CanonicalRestorePreview;
};

function requireParameterFileAdmin(auth: AuthContext) {
  if (!canAdminParameters(auth)) {
    throw new ApiError("FORBIDDEN", "Forbidden.", { permission: "admin:access" });
  }
}

async function writeBaselineAudit(
  tx: AuditTx,
  invocation: TrustedInvocationContext,
  input: {
    action: "created" | "updated" | "erratum_appended";
    projectId: string | null;
    targetId: string;
    metadata: Record<string, unknown>;
  },
  context: BaselineServiceContext = {}
) {
  // requestId fallback survives only until baseline contexts become mandatory (ADR-0027).
  await writeAuditEventInTx(tx, invocation, { requestId: context.requestId ?? randomUUID() }, {
    app: "parameters",
    kind: "baseline",
    action: input.action,
    severity: "Medium",
    projectId: input.projectId,
    targetType: "dts-release-baseline",
    targetId: input.targetId,
    metadata: input.metadata
  });
}

export async function createBaseline(
  db: Database,
  auth: AuthContext,
  input: { configSetId: string; name: string; notes?: string } & BaselineGateInput,
  context: BaselineServiceContext = {},
  readinessDeps: EvaluateReleaseReadinessDeps = {}
): Promise<ReleaseBaselineDto> {
  requireParameterFileAdmin(auth);

  const gateInput = {
    configSetId: input.configSetId,
    gateToken: input.gateToken,
    acknowledgedWarningIds: input.acknowledgedWarningIds,
    requestId: context.requestId,
    action: "create" as const
  };
  const sourceRead = new BaselineSourceRead();
  const confirmed = await assertReleaseGateAllows(db, auth, gateInput, { ...readinessDeps, sourceRead, cachedOnly: false });

  return db.transaction(async (tx) => {
    await tx.query(`select id from dts_config_set where organization_id=$1 and id=$2 for update`,
      [parameterOrganizationId(auth), input.configSetId]);
    const configSet = await getConfigSetById(tx, {
      organizationId: parameterOrganizationId(auth),
      configSetId: input.configSetId
    });
    await assertReleaseGatePendingWorkUnchanged(tx, auth, confirmed);
    if (!configSet) {
      throw new ApiError("NOT_FOUND", "Config set not found.", { configSetId: input.configSetId });
    }

    const existing = await getReleaseBaselineByConfigSetAndName(tx, {
      configSetId: input.configSetId,
      name: input.name
    });
    if (existing) {
      throw new ApiError("CONFLICT", "A baseline with this name already exists for this config set.", {
        configSetId: input.configSetId,
        name: input.name
      });
    }

    const members = await listConfigSetMemberFiles(tx, input.configSetId);
    sourceRead.checkMembers(members);
    sourceRead.checkRevision((await getLatestConfigRevision(tx, { organizationId: parameterOrganizationId(auth),
      projectId: configSet.projectId, configSetId: input.configSetId }))?.id);
    const incompleteMember = members.find((member) => !member.currentVersionId);
    if (incompleteMember) {
      throw new ApiError(
        "CONFLICT",
        "Config set is incomplete: one or more member files have no current version and cannot be baselined.",
        { configSetId: input.configSetId, fileId: incompleteMember.fileId }
      );
    }

    const baseline = await insertReleaseBaseline(tx, {
      id: randomUUID(),
      organizationId: parameterOrganizationId(auth),
      configSetId: input.configSetId,
      name: input.name,
      notes: input.notes,
      createdByUserId: auth.user.id,
      sourceSnapshot: await captureBaselineSourceSnapshot(tx,auth,configSet.projectId,input.configSetId)
    });

    await insertReleaseBaselineMembers(tx, members.map(member => ({
      id: randomUUID(),
      baselineId: baseline.id,
      fileId: member.fileId,
      fileVersionId: member.currentVersionId as string,
      versionNumber: member.currentVersionNumber as number
    })));

    await writeBaselineAudit(
      asAuditTx(tx),
      parameterInvocation(auth) ?? createUserInvocation(auth),
      {
        action: "created",
        projectId: configSet.projectId,
        targetId: baseline.id,
        metadata: {
          configSetId: input.configSetId,
          name: baseline.name,
          memberCount: members.length
        }
      },
      context
    );

    return baseline;
  });
}

export async function getBaseline(
  db: Queryable,
  auth: AuthContext,
  baselineId: string,
  projectId?: string
): Promise<{ baseline: ReleaseBaselineDto; members: ReleaseBaselineMemberDto[] }> {
  requireParameterFileAdmin(auth);

  const baseline = await getReleaseBaselineById(db, { organizationId: parameterOrganizationId(auth), baselineId });
  if (!baseline) {
    throw new ApiError("NOT_FOUND", "Baseline not found.", { baselineId });
  }

  if (projectId !== undefined) {
    const set = await getConfigSetById(db, { organizationId: parameterOrganizationId(auth), configSetId: baseline.configSetId });
    if (set?.projectId !== projectId) throw new ApiError("NOT_FOUND", "Baseline not found.", { baselineId });
    await attachBaselineErrata(db, parameterOrganizationId(auth), projectId, [baseline]);
  }
  const members = await listReleaseBaselineMembers(db, { baselineId });
  return { baseline, members };
}

const baselineErrataScope = `organization_id=$1 and project_id=$2 and app='parameters' and kind='baseline'
  and target_type='dts-release-baseline' and action='erratum_appended'`;

async function attachBaselineErrata(db: Queryable, organizationId: string, projectId: string, baselines: ReleaseBaselineDto[], through?: number) {
  const ids = baselines.filter(baseline => baseline.status !== "draft").map(baseline => baseline.id);
  if (!ids.length) return;
  const rows = (await db.query<BaselineErratum & { baselineId: string }>(`
    select id, target_id as "baselineId", metadata->>'note' as note, metadata->>'source' as source,
      metadata->>'actorName' as "actorName", to_jsonb(created_at)#>>'{}' as "createdAt"
    from audit_events where ${baselineErrataScope} and target_id=any($3::text[])
      and ($4::integer is null or coalesce((metadata->>'erratumPosition')::integer, 0) <= $4)
    order by created_at,id`, [organizationId, projectId, ids, through ?? null])).rows;
  for (const baseline of baselines) {
    const errata = rows.filter(row => row.baselineId === baseline.id).map(({ baselineId: _id, ...row }) => row);
    if (errata.length) baseline.errata = errata;
  }
}

export async function correctBaseline(
  db: Database, auth: AuthContext, input: { projectId: string; baselineId: string } &
    ({ name: string; notes?: string | null } | { note: string; source: string; clientMutationId: string }),
  context: BaselineServiceContext & { invocation: TrustedInvocationContext }
) {
  requireParameterFileAdmin(auth);
  const organizationId = parameterOrganizationId(auth);
  const invocation = parameterScopeInvocation(auth, context.invocation, "baseline correction");
  return db.transaction(async (tx) => {
    await requireActiveOrganization(tx, organizationId, true);
    const baseline = (await tx.query<{ status: ReleaseBaselineDto["status"] }>(`
      select baseline.status from dts_release_baseline baseline
      join dts_config_set config on config.id=baseline.config_set_id and config.organization_id=baseline.organization_id
      where baseline.id=$1 and baseline.organization_id=$2 and config.project_id=$3 for update of baseline`,
    [input.baselineId, organizationId, input.projectId])).rows[0];
    if (!baseline) throw new ApiError("NOT_FOUND", "Baseline not found.");
    const draftEdit = "name" in input;
    if (draftEdit !== (baseline.status === "draft")) {
      throw new ApiError("CONFLICT", draftEdit ? "Published baseline metadata is immutable." : "Errata require a previously released baseline.");
    }
    if (draftEdit) {
      await tx.query("update dts_release_baseline set name=$2, notes=case when $3 then $4 else notes end where id=$1",
        [input.baselineId, input.name, input.notes !== undefined, input.notes ?? null]);
      await writeBaselineAudit(asAuditTx(tx), invocation, { action: "updated", projectId: input.projectId, targetId: input.baselineId,
        metadata: { name: input.name, notes: input.notes } }, context);
      return (await getBaseline(tx, auth, input.baselineId, input.projectId)).baseline;
    }

    // Allocate positions under the baseline row lock. Audit timestamps can precede lock acquisition.
    const { nextPosition, receipt } = (await tx.query<{
      nextPosition: number; receipt: { note: string; source: string; baselineStatus: ReleaseBaselineDto["status"]; erratumPosition: number } | null;
    }>(`select coalesce(max((metadata->>'erratumPosition')::integer), 0) + 1 as "nextPosition",
      jsonb_agg(metadata) filter (where metadata->>'clientMutationId'=$4) -> 0 as receipt
      from audit_events where ${baselineErrataScope} and target_id=$3`,
    [organizationId, input.projectId, input.baselineId, input.clientMutationId])).rows[0]!;
    if (receipt && (receipt.note !== input.note || receipt.source !== input.source)) {
      throw new ApiError("CONFLICT", "This mutation ID was already used for different baseline errata.");
    }
    if (!receipt) await writeBaselineAudit(asAuditTx(tx), invocation, {
      action: "erratum_appended", projectId: input.projectId, targetId: input.baselineId,
      metadata: { note: input.note, source: input.source, actorName: auth.user.name, clientMutationId: input.clientMutationId,
        erratumPosition: nextPosition, baselineStatus: baseline.status },
    }, context);
    const result = (await getReleaseBaselineById(tx, { organizationId, baselineId: input.baselineId }))!;
    result.status = receipt?.baselineStatus ?? baseline.status;
    await attachBaselineErrata(tx, organizationId, input.projectId, [result], receipt?.erratumPosition ?? nextPosition);
    return result;
  }).catch((error: unknown) => {
    if (typeof error === "object" && error && "constraint" in error && error.constraint === "dts_release_baseline_config_set_id_name_key") {
      throw new ApiError("CONFLICT", "A baseline with this name already exists in the configuration.");
    }
    throw error;
  });
}

export async function listBaselines(
  db: Queryable,
  auth: AuthContext,
  configSetId: string,
  projectId?: string
): Promise<ReleaseBaselineDto[]> {
  requireParameterFileAdmin(auth);
  if (projectId !== undefined) {
    const set = await getConfigSetById(db, { organizationId: parameterOrganizationId(auth), configSetId });
    if (set?.projectId !== projectId) throw new ApiError("NOT_FOUND", "Config set not found.");
  }
  const items = await listReleaseBaselinesByConfigSet(db, { configSetId });
  if (projectId !== undefined) await attachBaselineErrata(db, parameterOrganizationId(auth), projectId, items);
  return items;
}

async function loadStructuralDiff(
  db: Queryable,
  objectStore: ObjectStore,
  auth: AuthContext,
  input: { fileId: string; baselineVersionId: string; currentVersionId: string }
): Promise<StructuralChange[] | undefined> {
  const file = await getProjectParameterFileById(db, { organizationId: parameterOrganizationId(auth), fileId: input.fileId });
  if (!file || file.format !== "dts") {
    return undefined;
  }

  const baselineVersion = await getFileVersionById(db, { versionId: input.baselineVersionId });
  const currentVersion = await getFileVersionById(db, { versionId: input.currentVersionId });
  if (!baselineVersion || !currentVersion) {
    return undefined;
  }

  const baselineBytes = await objectStore.get(baselineVersion.storageKey);
  const currentBytes = await objectStore.get(currentVersion.storageKey);

  return diffResolvedDts(baselineBytes.toString("utf8"), currentBytes.toString("utf8"));
}

/**
 * Per-member status: unchanged | version_changed | file_added | file_removed.
 * When an objectStore is injected and the member is a dts file, version_changed
 * members also get a structural diff computed via resolveDts + normalizedValue,
 * so equivalent reorderings (hex case, multi-group flatten) never produce a false diff.
 *
 * `against=working` (default) compares the baseline to the config set's current members.
 * `against=released` compares the baseline to the current released tip's pinned members.
 */
export async function compareBaseline(
  db: Queryable,
  auth: AuthContext,
  baselineId: string,
  deps: CompareBaselineDeps = {},
  options: CompareBaselineOptions = {}
): Promise<CompareBaselineResult> {
  requireParameterFileAdmin(auth);

  const against = options.against ?? "working";
  const baseline = await getReleaseBaselineById(db, { organizationId: parameterOrganizationId(auth), baselineId });
  if (!baseline) {
    throw new ApiError("NOT_FOUND", "Baseline not found.", { baselineId });
  }

  const baselineMembers = await listReleaseBaselineMembers(db, { baselineId });
  const baselineByFile = new Map(baselineMembers.map((member) => [member.fileId, member]));

  let againstBaselineId: string | undefined;
  let againstByFile = new Map<
    string,
    { fileId: string; fileName?: string; versionId?: string }
  >();

  if (against === "working") {
    const currentMembers = await listConfigSetMemberFiles(db, baseline.configSetId);
    againstByFile = new Map(
      currentMembers.map((member) => [
        member.fileId,
        { fileId: member.fileId, fileName: member.fileName, versionId: member.currentVersionId }
      ])
    );
  } else {
    const baselines = await listReleaseBaselinesByConfigSet(db, { configSetId: baseline.configSetId });
    const tip = baselines.find((item) => item.status === "released");
    if (!tip) {
      throw new ApiError("CONFLICT", "No released baseline exists to compare against.", {
        code: "released-baseline-missing",
        configSetId: baseline.configSetId
      });
    }
    againstBaselineId = tip.id;
    const tipMembers = await listReleaseBaselineMembers(db, { baselineId: tip.id });
    againstByFile = new Map(
      tipMembers.map((member) => [
        member.fileId,
        {
          fileId: member.fileId,
          fileName: member.fileName,
          versionId: member.fileVersionId
        }
      ])
    );
  }

  const fileIds = [...new Set([...baselineByFile.keys(), ...againstByFile.keys()])].sort();
  const members: BaselineMemberComparison[] = [];

  for (const fileId of fileIds) {
    const baselineMember = baselineByFile.get(fileId);
    const againstMember = againstByFile.get(fileId);

    if (baselineMember && !againstMember) {
      members.push({ fileId, fileName: baselineMember.fileName, status: "file_removed", baselineVersionId: baselineMember.fileVersionId });
      continue;
    }

    if (!baselineMember && againstMember) {
      members.push({
        fileId,
        fileName: againstMember.fileName,
        status: "file_added",
        currentVersionId: againstMember.versionId
      });
      continue;
    }

    if (!baselineMember || !againstMember) {
      continue;
    }

    if (baselineMember.fileVersionId === againstMember.versionId) {
      members.push({
        fileId,
        fileName: againstMember.fileName,
        status: "unchanged",
        baselineVersionId: baselineMember.fileVersionId,
        currentVersionId: againstMember.versionId
      });
      continue;
    }

    // Decision C rollback pointers reuse the pinned blob storageKey under a new
    // version id. Treat that as unchanged so post-rollback compare is clean.
    if (againstMember.versionId) {
      const baselineVersion = await getFileVersionById(db, { versionId: baselineMember.fileVersionId });
      const againstVersion = await getFileVersionById(db, { versionId: againstMember.versionId });
      if (
        baselineVersion &&
        againstVersion &&
        baselineVersion.storageKey === againstVersion.storageKey
        && (!baselineMember.fileName || !againstMember.fileName || baselineMember.fileName === againstMember.fileName)
      ) {
        members.push({
          fileId,
          fileName: againstMember.fileName,
          status: "unchanged",
          baselineVersionId: baselineMember.fileVersionId,
          currentVersionId: againstMember.versionId
        });
        continue;
      }
    }

    const comparison: BaselineMemberComparison = {
      fileId,
      fileName: againstMember.fileName,
      status: "version_changed",
      baselineVersionId: baselineMember.fileVersionId,
      currentVersionId: againstMember.versionId
    };

    if (deps.objectStore && againstMember.versionId) {
      const structuralDiff = await loadStructuralDiff(db, deps.objectStore, auth, {
        fileId,
        baselineVersionId: baselineMember.fileVersionId,
        currentVersionId: againstMember.versionId
      });
      if (structuralDiff) {
        comparison.structuralDiff = structuralDiff;
      }
    }

    members.push(comparison);
  }

  return { baselineId, against, againstBaselineId, members };
}

/**
 * Preview the exact member/version blast radius of restoring a baseline without applying it.
 * Does not mutate files, baseline status, or the current released tip.
 */
export async function previewRestoreBaseline(
  db: Queryable,
  auth: AuthContext,
  baselineId: string
): Promise<RestorePreviewResult> {
  requireParameterFileAdmin(auth);

  const baseline = await getReleaseBaselineById(db, { organizationId: parameterOrganizationId(auth), baselineId });
  if (!baseline) {
    throw new ApiError("NOT_FOUND", "Baseline not found.", { baselineId });
  }

  const members = await listReleaseBaselineMembers(db, { baselineId });
  const baselines = await listReleaseBaselinesByConfigSet(db, { configSetId: baseline.configSetId });
  const tip = baselines.find((item) => item.status === "released");

  const canonicalFiles = await db.query<{ id: string }>(`
    select file.id from project_parameter_files file
    where file.organization_id=$1 and file.id=any($2::text[]) and exists (
      select 1 from parameter_catalog.project_parameter_source_occurrences occurrence
      where occurrence.file_id=file.id or occurrence.config_set_id=file.config_set_id
        or occurrence.config_set_id=$3
    ) or (file.organization_id=$1 and file.id=any($2::text[]) and exists(select 1 from dts_release_baseline
      where id=$4 and organization_id=$1 and source_snapshot is not null))`,
    [parameterOrganizationId(auth), members.map((member) => member.fileId), baseline.configSetId,baselineId]);
  const canonicalFileIds = new Set(canonicalFiles.rows.map((file) => file.id));
  const previewMembers: RestorePreviewMember[] = [];
  for (const member of members) {
    const file = await getProjectParameterFileById(db, {
      organizationId: parameterOrganizationId(auth),
      fileId: member.fileId
    });
    if (!file) {
      throw new ApiError("NOT_FOUND", "A baseline member file no longer exists; restore preview aborted.", {
        baselineId,
        fileId: member.fileId
      });
    }

    const targetVersion = await getFileVersionById(db, { versionId: member.fileVersionId });
    if (!targetVersion) {
      throw new ApiError("NOT_FOUND", "The baseline-pinned file version no longer exists; restore preview aborted.", {
        baselineId,
        fileId: member.fileId,
        versionId: member.fileVersionId
      });
    }

    const alreadyPinned = file.currentVersionId === member.fileVersionId;
    previewMembers.push({
      fileId: member.fileId,
      canonicalOwned: canonicalFileIds.has(member.fileId),
      fileName: file.fileName,
      fromVersionId: file.currentVersionId ?? null,
      fromVersionNumber: file.currentVersionNumber,
      toVersionId: member.fileVersionId,
      toVersionNumber: member.versionNumber,
      action: alreadyPinned ? "noop" : "rollback-pointer"
    });
  }

  return {
    baselineId,
    configSetId: baseline.configSetId,
    releasedBaselineId: tip?.id,
    releasedBaselineUnchanged: true,
    members: previewMembers,
    driftedCount: previewMembers.filter((item) => item.action === "rollback-pointer").length
  };
}

async function writeBaselineRolledBackAudit(
  tx: AuditTx,
  invocation: TrustedInvocationContext,
  input: {
    projectId: string | null;
    baselineId: string;
    configSetId: string;
    restored: number;
    memberCount: number;
  },
  context: BaselineServiceContext = {}
) {
  await writeAuditEventInTx(tx, invocation, { requestId: context.requestId ?? randomUUID() }, {
    app: "parameters",
    kind: "baseline",
    action: "rolled_back",
    severity: "High",
    projectId: input.projectId,
    targetType: "dts-release-baseline",
    targetId: input.baselineId,
    metadata: {
      configSetId: input.configSetId,
      restored: input.restored,
      memberCount: input.memberCount
    }
  });
}

/**
 * Atomic rollback (decision C): pins every baseline member's current_version_id back
 * to the frozen version. History is never deleted. Members whose current_version_id
 * already equals the pinned version are no-ops. Otherwise a new version row is created
 * with origin='rollback' (reusing the target version's storageKey/checksum/sizeBytes/
 * parsedIndex as a pointer version) and current_version_id is repointed to it, so the
 * pointer never jumps backwards to an older version_number without an audit trail.
 * Files added to the config set after the baseline was taken are left untouched.
 * If a pinned file no longer exists at all, the whole rollback fails atomically.
 */
export async function rollbackToBaseline(
  db: Database,
  objectStore: ObjectStore,
  auth: AuthContext,
  baselineId: string,
  context: BaselineServiceContext = {}
): Promise<RollbackBaselineResult> {
  requireParameterFileAdmin(auth);

  return db.transaction(async (tx) => {
    await lockOrganizationModuleRecognition(tx, parameterOrganizationId(auth));
    const baseline = await getReleaseBaselineById(tx, { organizationId: parameterOrganizationId(auth), baselineId });
    if (!baseline) {
      throw new ApiError("NOT_FOUND", "Baseline not found.", { baselineId });
    }

    const configSet = await getConfigSetById(tx, {
      organizationId: parameterOrganizationId(auth),
      configSetId: baseline.configSetId
    });

    const members = await listReleaseBaselineMembers(tx, { baselineId });

    await assertLegacySourceMutationAllowed(tx,members.map((member) => member.fileId),baseline.configSetId);

    let restored = 0;
    for (const member of members) {
      const file = await getProjectParameterFileById(tx, {
        organizationId: parameterOrganizationId(auth),
        fileId: member.fileId
      });
      if (!file) {
        throw new ApiError("NOT_FOUND", "A baseline member file no longer exists; rollback aborted.", {
          baselineId,
          fileId: member.fileId
        });
      }

      if (file.currentVersionId === member.fileVersionId) {
        continue;
      }

      const targetVersion = await getFileVersionById(tx, { versionId: member.fileVersionId });
      if (!targetVersion) {
        throw new ApiError("NOT_FOUND", "The baseline-pinned file version no longer exists; rollback aborted.", {
          baselineId,
          fileId: member.fileId,
          versionId: member.fileVersionId
        });
      }

      const rollbackVersion = await insertFileVersion(tx, {
        id: randomUUID(),
        fileId: file.id,
        versionNumber: (file.currentVersionNumber ?? 0) + 1,
        storageKey: targetVersion.storageKey,
        checksum: targetVersion.checksum,
        sizeBytes: targetVersion.sizeBytes,
        parsedIndex: targetVersion.parsedIndex,
        origin: "rollback",
        createdByUserId: auth.user.id
      });

      await setCurrentVersion(tx, { fileId: file.id, versionId: rollbackVersion.id });
      // Every other version-creating path (upload, candidate activation) ingests
      // the structural model for the new current version; without this, structural
      // reads, DTS search, and sensitive-node resolution go blind after a rollback.
      if (file.format === "dts" && isDtsStructuralIngestEnabled()) {
        const pinnedBytes = await objectStore.get(targetVersion.storageKey);
        await ingestDtsFileVersion(tx, rollbackVersion.id, pinnedBytes.toString("utf8"));
      }
      restored += 1;
    }

    await writeBaselineRolledBackAudit(
      asAuditTx(tx),
      parameterInvocation(auth) ?? createUserInvocation(auth),
      {
        projectId: configSet?.projectId ?? null,
        baselineId,
        configSetId: baseline.configSetId,
        restored,
        memberCount: members.length
      },
      context
    );

    return { baselineId, restored };
  });
}

async function writeBaselineReleasedAudit(
  tx: AuditTx,
  invocation: TrustedInvocationContext,
  input: {
    projectId: string | null;
    baselineId: string;
    configSetId: string;
    gate: ValidationGateResult;
  },
  context: BaselineServiceContext = {}
) {
  await writeAuditEventInTx(tx, invocation, { requestId: context.requestId ?? randomUUID() }, {
    app: "parameters",
    kind: "baseline",
    action: "released",
    severity: "High",
    projectId: input.projectId,
    targetType: "dts-release-baseline",
    targetId: input.baselineId,
    metadata: {
      configSetId: input.configSetId,
      validationOk: input.gate.ok,
      validationMode: input.gate.mode,
      requiresConfirmation: input.gate.requiresConfirmation
    }
  });
}

export type ReleaseBaselineDeps = ValidationGateDeps;

export type ReleaseBaselineResult = {
  baseline: ReleaseBaselineDto;
  gate: ValidationGateResult;
};

/**
 * Runs the DTS validation gate against the config set's current member contents,
 * then marks a draft baseline as released when validation passes (or warn-mode allows).
 */
export async function releaseBaseline(
  db: Database,
  auth: AuthContext,
  baselineId: string,
  deps: ReleaseBaselineDeps,
  context: BaselineServiceContext = {},
  gateInput: BaselineGateInput = {}
): Promise<ReleaseBaselineResult> {
  requireParameterFileAdmin(auth);

  const baseline = await getReleaseBaselineById(db, { organizationId: parameterOrganizationId(auth), baselineId });
  if (!baseline) {
    throw new ApiError("NOT_FOUND", "Baseline not found.", { baselineId });
  }

  const configSet = await getConfigSetById(db, {
    organizationId: parameterOrganizationId(auth),
    configSetId: baseline.configSetId
  });
  if (!configSet) {
    throw new ApiError("NOT_FOUND", "Config set not found.", {
      configSetId: baseline.configSetId
    });
  }

  const readinessInput = {
    configSetId: baseline.configSetId,
    gateToken: gateInput.gateToken,
    acknowledgedWarningIds: gateInput.acknowledgedWarningIds,
    requestId: context.requestId,
    action: "release" as const
  };
  const sourceRead = new BaselineSourceRead();
  const readinessDeps = { objectStore: deps.objectStore, validator: deps.validator, toolchain: deps.toolchain, sourceRead };
  const confirmed = await assertReleaseGateAllows(db, auth, readinessInput, readinessDeps);

  const validation = await checkReleaseValidation(db, auth,
    { configSetId: baseline.configSetId, forRelease: true, requestId: context.requestId }, readinessDeps);
  if ("issue" in validation) {
    throw new ApiError("INTERNAL_ERROR", `${validation.issue.message} ${validation.issue.remediation.label}`, {
      code: "config-set-gate-unavailable", reference: validation.reference, stage: validation.stage
    });
  }
  const gate = validation.gate;

  return db.transaction(async (tx) => {
    await tx.query(`select id from dts_config_set where organization_id=$1 and id=$2 for update`,
      [parameterOrganizationId(auth), baseline.configSetId]);
    const configSet = await getConfigSetById(tx, {
      organizationId: parameterOrganizationId(auth),
      configSetId: baseline.configSetId
    });
    await assertReleaseGatePendingWorkUnchanged(tx, auth, confirmed);

    sourceRead.checkMembers(await listConfigSetMemberFiles(tx, baseline.configSetId));
    sourceRead.checkRevision((await getLatestConfigRevision(tx, { organizationId: parameterOrganizationId(auth),
      projectId: confirmed.projectId, configSetId: baseline.configSetId }))?.id);
    await demoteReleasedBaselinesExcept(tx, {
      configSetId: baseline.configSetId,
      keepBaselineId: baselineId
    });

    const updated = await updateBaselineStatus(tx, { baselineId, status: "released" });

    await writeBaselineReleasedAudit(
      asAuditTx(tx),
      parameterInvocation(auth) ?? createUserInvocation(auth),
      {
        projectId: configSet?.projectId ?? null,
        baselineId,
        configSetId: baseline.configSetId,
        gate
      },
      context
    );

    return { baseline: updated, gate };
  });
}
