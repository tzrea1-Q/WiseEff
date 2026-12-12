import { parameterOrganizationId, parameterInvocation } from "./operatingScope";
import { randomUUID } from "node:crypto";

import type { AuditCorrelationContext } from "../audit/types";
import { asAuditTx, writeAuditEventInTx } from "../audit/auditedWrite";
import type { AuthContext } from "../auth/types";
import type { Database, Queryable } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import { assertSourceProjectsOwned, listSourceBindingCandidates } from "./initializationRepository";
import type { InitializationSnapshotItemDto, PreviewInitializationSnapshotInput, ProjectSeed } from "./initializationTypes";
import { createProjectForAuth, type CreateProjectForAuthInput } from "./projectService";
import { mergeInitializationBindingCandidates } from "./mergeInitializationBindings";
import { canAdminParameters, canEditParameters } from "../parameter-kernel/policy";
import { createUserInvocation, type TrustedInvocationContext } from "../auth/trustedInvocation";
import type { TrustedRefusalAuditSink } from "../audit/trustedRefusalSink";
import type { ObjectStore } from "../logs/objectStore";
import type { CatalogSnapshot } from "../catalog-kernel/interface";
import { cloneCanonicalInitializationSource } from "../parameter-files/canonicalInitializationSource";
import { withCanonicalSourceAttemptTransaction } from "../parameter-files/canonicalSourceAttemptTransaction";
import { loadInitializationCopySources } from "../parameter-files/initializationCopySource";
import { requireCurrentSourceAdministrator } from "../parameter-files/sourceRevisionService";
import { lockSourceCatalogGovernance } from "../parameter-bindings/catalogProjectValueSync";
import { isDeepStrictEqual } from "node:util";

export type InitializationServiceContext = AuditCorrelationContext & {
  invocation?: TrustedInvocationContext;
  refusalSink?: TrustedRefusalAuditSink;
  objectStore?: ObjectStore;
  catalogSnapshot?: CatalogSnapshot;
};

function requireCopyAccess(auth: AuthContext, projectId: string) {
  if (!canAdminParameters(auth) || !canEditParameters(auth, projectId)) {
    throw new ApiError("FORBIDDEN", "Project creation and parameter edit permission are required.");
  }
}

function validateSeed(input: CreateProjectForAuthInput, seed: ProjectSeed) {
  if (seed.projectName !== input.name || seed.projectCode.toUpperCase() !== input.code) {
    throw new ApiError("VALIDATION_FAILED", "项目名称或代号与预览不一致，请重新预览。");
  }
  if (seed.emptyLibrary) {
    if (seed.sourceConfigSnapshots || seed.sourceProjectIds.length || seed.primarySourceProjectId ||
        seed.supplementSourceProjectIds.length || seed.selectedSourceBindingIds.length || seed.bindingSnapshots.length) {
      throw new ApiError("VALIDATION_FAILED", "空项目不能包含来源配置或参数。");
    }
    return;
  }
  if (!seed.primarySourceProjectId || new Set(seed.sourceProjectIds).size !== seed.sourceProjectIds.length
    || seed.sourceProjectIds.includes(input.id)
    || !isDeepStrictEqual([...seed.sourceProjectIds].sort(), [seed.primarySourceProjectId, ...seed.supplementSourceProjectIds].sort())) {
    throw new ApiError("VALIDATION_FAILED", "来源项目选择不一致，请重新预览。");
  }
  if (seed.sourceConfigSnapshots && (seed.selectedModuleIds.length || seed.selectedRisks.length)) {
    throw new ApiError("VALIDATION_FAILED", "完整配置复制不能同时选择参数筛选。");
  }
  if (!seed.sourceConfigSnapshots && (!seed.selectedSourceBindingIds.length || !seed.bindingSnapshots.length)) {
    throw new ApiError("VALIDATION_FAILED", "请选择来源参数，或从空项目开始。");
  }
}

function toSnapshotItems(
  merged: ReturnType<typeof mergeInitializationBindingCandidates>
): InitializationSnapshotItemDto[] {
  return merged.map((item) => ({
    id: randomUUID(),
    sourceProjectId: item.sourceProjectId,
    sourceProjectParameterBindingId: item.sourceBindingId,
    sourceProjectValueId: item.sourceProjectValueId,
    sourceRole: item.sourceRole,
    parameterSpecId: item.parameterSpecId,
    parameterSpecVersionId: item.parameterSpecVersionId,
    propertyKey: item.propertyKey,
    displayName: item.displayName,
    moduleId: item.moduleId,
    risk: item.risk,
    effectiveValue: item.effectiveValue,
    rawValue: item.rawValue,
    currentValueState: item.currentValueState,
    alternativeSourceBindingIds: item.alternativeSourceBindingIds,
    alternativeSourceValueIds: item.alternativeSourceValueIds,
    sourceConfigSetId: item.sourceConfigSetId,
    sourceConfigRevisionId: item.sourceConfigRevisionId,
    sourceOccurrenceId: item.sourceOccurrenceId,
    sourceFormat: item.sourceFormat,
    sourceName: item.sourceName,
    sourceLocatorLabel: item.sourceLocatorLabel,
    needsEffectiveValueConfirmation: item.needsEffectiveValueConfirmation
  }));
}

function requireCopyContext(context: InitializationServiceContext) {
  if (!context.requestId?.trim() || !context.invocation || !context.refusalSink || !context.objectStore || !context.catalogSnapshot) {
    throw new ApiError("CONFLICT", "Project copy requires trusted invocation, refusal, storage, and Catalog context.");
  }
  return {
    requestId: context.requestId,
    invocation: context.invocation,
    refusalSink: context.refusalSink,
    objectStore: context.objectStore,
    catalogSnapshot: context.catalogSnapshot
  };
}

function snapshotIdentity(item: InitializationSnapshotItemDto) {
  return [
    item.sourceProjectParameterBindingId,
    item.sourceProjectValueId,
    item.parameterSpecId,
    item.parameterSpecVersionId,
    item.sourceOccurrenceId ?? ""
  ].join("\u0000");
}

function requirePreviewSnapshotMatch(
  requested: InitializationSnapshotItemDto[],
  canonical: InitializationSnapshotItemDto[]
) {
  const expected = new Set(canonical.map(snapshotIdentity));
  const received = new Set(requested.map(snapshotIdentity));
  if (expected.size !== canonical.length || received.size !== requested.length
    || requested.length !== canonical.length || requested.some((item) => !expected.has(snapshotIdentity(item)))) {
    throw new ApiError("CONFLICT", "Initialization preview is stale; refresh canonical source choices before creating the project.");
  }
}

export async function previewSnapshot(
  db: Queryable,
  auth: AuthContext,
  input: PreviewInitializationSnapshotInput
): Promise<InitializationSnapshotItemDto[]> {
  requireCopyAccess(auth, input.projectId);

  if (!input.primarySourceProjectId) {
    return [];
  }

  await assertSourceProjectsOwned(db, {
    organizationId: parameterOrganizationId(auth),
    projectIds: [input.primarySourceProjectId, ...input.supplementSourceProjectIds],
  });

  const supplementIds = input.supplementSourceProjectIds.filter((id) => id !== input.primarySourceProjectId);
  const primary = await listSourceBindingCandidates(db, {
    organizationId: parameterOrganizationId(auth),
    projectIds: [input.primarySourceProjectId],
    bindingIds: input.selectedSourceBindingIds,
    moduleIds: input.selectedModuleIds,
    risks: input.selectedRisks
  });

  const supplements = [];
  for (const projectId of supplementIds) {
    supplements.push(
      await listSourceBindingCandidates(db, {
        organizationId: parameterOrganizationId(auth),
        projectIds: [projectId],
        bindingIds: input.selectedSourceBindingIds,
        moduleIds: input.selectedModuleIds,
        risks: input.selectedRisks
      })
    );
  }

  const snapshots = toSnapshotItems(
    mergeInitializationBindingCandidates({
      primary,
      supplements
    })
  );
  if (input.selectedSourceBindingIds?.length) {
    const selected = new Set(input.selectedSourceBindingIds);
    const returned = new Set(snapshots.map((item) => item.sourceProjectParameterBindingId));
    if ([...selected].some((bindingId) => !returned.has(bindingId))) {
      throw new ApiError("CONFLICT", "A selected source Binding has no current canonical value and exact source pin.");
    }
  }
  return snapshots;
}

export async function previewCompleteProjectCopy(db: Database, storage: ObjectStore, auth: AuthContext,
  input: PreviewInitializationSnapshotInput) {
  requireCopyAccess(auth, input.projectId);
  if (!input.primarySourceProjectId) throw new ApiError("VALIDATION_FAILED", "请选择来源项目。");
  const projectIds = [input.primarySourceProjectId, ...input.supplementSourceProjectIds];
  if (new Set(projectIds).size !== projectIds.length || projectIds.includes(input.projectId))
    throw new ApiError("VALIDATION_FAILED", "来源项目必须不同于目标项目且不能重复。");
  return db.transaction(async tx => {
    await assertSourceProjectsOwned(tx, { organizationId: parameterOrganizationId(auth), projectIds });
    const catalog = await lockSourceCatalogGovernance(tx, parameterOrganizationId(auth));
    if (!catalog) throw new ApiError("CONFLICT", "完整配置复制需要当前已发布规范目录。");
    const complete = await loadInitializationCopySources(tx, storage, parameterOrganizationId(auth), projectIds, String(catalog.id));
    return { items: await previewSnapshot(tx, auth, { ...input, selectedSourceBindingIds: undefined,
      selectedModuleIds: undefined, selectedRisks: undefined }), configSnapshots: complete.snapshots };
  });
}

/** Create and copy in one transaction. A failed or concurrent retry must never
 * attach a source snapshot to a previously created project. */
export async function createProjectWithSeed(
  db: Database,
  auth: AuthContext,
  input: CreateProjectForAuthInput & { seed: ProjectSeed },
  context: InitializationServiceContext & { requestId: string }
) {
  const { seed, ...project } = input;
  requireCopyAccess(auth, project.id);
  validateSeed(project, seed);
  const invocation = context.invocation ?? parameterInvocation(auth) ?? createUserInvocation(auth);
  const organizationId = parameterOrganizationId(auth, { invocation });
  const create = async (tx: Database, objectStore?: ObjectStore) => {
    const current = await requireCurrentSourceAdministrator(tx, auth, project.id);
    if (seed.ownerUserId !== current.user.id && !(await tx.query(
      "select id from public.users where organization_id=$1 and id=$2 and is_active", [organizationId, seed.ownerUserId]
    )).rows.length) {
      throw new ApiError("VALIDATION_FAILED", "请选择当前组织中的有效负责人。");
    }
    const item = await createProjectForAuth(tx, current, project, { requestId: context.requestId, invocation,
      creationDetails: { ownerUserId: seed.ownerUserId, notes: seed.notes } });
    if (seed.emptyLibrary) return item;

    const canonical = requireCopyContext(context);
    const catalog = await lockSourceCatalogGovernance(tx, organizationId);
    if (!catalog || String(catalog.id) !== String(canonical.catalogSnapshot.release.id)) {
      throw new ApiError("CONFLICT", "规范目录已变化，请重新预览。");
    }
    const snapshots = await previewSnapshot(tx, current, {
      projectId: item.id, primarySourceProjectId: seed.primarySourceProjectId,
      supplementSourceProjectIds: seed.supplementSourceProjectIds,
      selectedSourceBindingIds: seed.sourceConfigSnapshots ? undefined : seed.selectedSourceBindingIds,
      selectedModuleIds: seed.selectedModuleIds, selectedRisks: seed.selectedRisks
    });
    requirePreviewSnapshotMatch(seed.bindingSnapshots, snapshots);

    // Only the server's freshly resolved values and exact source pins are copied.
    const copied = await cloneCanonicalInitializationSource(tx, objectStore ?? canonical.objectStore, current, {
      targetProjectId: item.id, snapshots, sourceConfigSnapshots: seed.sourceConfigSnapshots,
      sourceProjectIds: seed.sourceProjectIds, primarySourceProjectId: seed.primarySourceProjectId
    }, { ...canonical, createdStorageKeys: [] });
    await writeAuditEventInTx(asAuditTx(tx), invocation, context, {
      app: "parameter-admin", kind: "project-source-copied", action: "copy", severity: "Medium",
      projectId: item.id, targetType: "project", targetId: item.id,
      metadata: {
        ...copied, sourceProjectIds: seed.sourceProjectIds, primarySourceProjectId: seed.primarySourceProjectId,
        sourceConfigSnapshots: seed.sourceConfigSnapshots,
        sourceBindingIds: snapshots.map(snapshot => snapshot.sourceProjectParameterBindingId),
        sourceValueIds: snapshots.map(snapshot => snapshot.sourceProjectValueId)
      }
    });
    return { ...item, parameterCount: copied.bindingCount, canonicalOwned: copied.bindingCount > 0 };
  };
  if (seed.emptyLibrary) return db.transaction(tx => create(tx));
  const { objectStore } = requireCopyContext(context);
  return withCanonicalSourceAttemptTransaction(db, objectStore, (tx, attempt) => create(tx, attempt.objectStore));
}
