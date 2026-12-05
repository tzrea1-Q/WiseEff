import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import { dtsSourceCapacity, dtsSourceCapacityProblem } from "../../../src/domain/dts/sourceCapacity";
import { isPluginOverlay } from "../../../src/domain/dts/isPluginOverlay";
import { isProjectSourcePath, projectSourceExtension, projectOverlayExtension } from "../../../src/domain/dts/projectSourcePath";
import type { Database } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import { asAuditTx, writeTrustedAuditEventInTx } from "../audit/auditedWrite";
import { requireActiveOrganization } from "../auth/organizationLifecycle";
import type { AuthContext } from "../auth/types";
import type { ProjectSourceDraft, ProjectSourceDraftSave } from "../contracts/dtoSchemas/projectSourceDraft";
import { projectLogicalSourceName, type ProjectSourceLayers } from "../dts/includeTarget";
import type { ObjectStore } from "../logs/objectStore";
import { CONTINUITY_BASELINE_STATUSES } from "../parameter-topology/repository";
import { parameterOrganizationId } from "../parameters/operatingScope";
import { requireCanonicalUserInvocation, type CanonicalSourceSecurityContext } from "./canonicalSource";
import { MAX_PARAMETER_SOURCE_BYTES } from "./jsonSource";
import { requireCurrentSourceAdministrator, sourceRevisionDigest } from "./sourceRevisionService";

type Member = ProjectSourceDraft["members"][number];
export type ProjectSourceScope = { projectId: string; configSetId: string };
type StoredDraft = {
  id: string; baseDigest: string; baseRevisionId: string | null; members: Member[]; requiredPrivatePaths: string[];
  previousDigest: string; saveDigest: string;
};
type CurrentFile = {
  id: string; sourceName: string; fileVersionId: string; checksum: string; sizeBytes: number; sortOrder: number; role: string; storageKey: string;
};
function conflict(message: string): never {
  throw new ApiError("CONFLICT", message, { reason: "project-source-draft-stale" });
}
export function validateProjectSourcePath(name: string): void {
  if (!isProjectSourcePath(name)) {
    throw new ApiError("VALIDATION_FAILED", `项目源码路径无效：${name}。请保留规范的相对路径和 DTS、DTSI 或头文件扩展名。`);
  }
}
function uniquePaths(names: string[]) {
  const known = new Set(names);
  if (known.size !== names.length) throw new ApiError("VALIDATION_FAILED", "项目私有源码的完整相对路径重复。");
  for (const name of known) {
    validateProjectSourcePath(name);
    let prefix = posix.dirname(name);
    while (prefix !== ".") {
      if (known.has(prefix)) throw new ApiError("VALIDATION_FAILED", `${prefix} 同时被用作文件和目录。`);
      prefix = posix.dirname(prefix);
    }
  }
}
export function validateProjectSourceMembers(members: ProjectSourceDraftSave["members"], paths: string[]) {
  uniquePaths(members.map(file => file.sourceName));
  uniquePaths(paths);
  let total = 0, overlays = 0;
  for (const member of members) {
    if (member.role === "overlay") {
      if (!projectOverlayExtension.test(member.sourceName)) throw new ApiError("VALIDATION_FAILED", "项目产品入口须为 .dts 或 .dtso 文件。");
      overlays++;
    }
    const bytes = Buffer.from(member.content);
    if (bytes.length > MAX_PARAMETER_SOURCE_BYTES || bytes.includes(0) || bytes.toString("utf8") !== member.content) {
      throw new ApiError("VALIDATION_FAILED", `${member.sourceName} 必须是有效的 UTF-8 文本且不超过 2 MiB。`);
    }
    total += bytes.length;
  }
  if (overlays > 1) throw new ApiError("VALIDATION_FAILED", "每套项目源码最多选择一个产品 overlay 入口。");
  const problem = dtsSourceCapacityProblem("项目私有源码", members.length, total);
  if (problem) throw new ApiError("VALIDATION_FAILED", problem);
}

/** Committed source contents can be identical on both sides of a discard. */
function draftStateDigest(liveDigest: string, generation: string, draft: StoredDraft | null) {
  return sourceRevisionDigest([liveDigest, generation, draft?.id ?? null]);
}

async function inventory(tx: Database, organizationId: string, scope: ProjectSourceScope) {
  const args = [organizationId, scope.projectId, scope.configSetId];
  const set = (await tx.query<{ project_source_draft: StoredDraft | null; generation: string }>(
    "select project_source_draft,project_source_draft_generation::text as generation from public.dts_config_set where organization_id=$1 and project_id=$2 and id=$3 for update", args)).rows[0];
  if (!set) throw new ApiError("NOT_FOUND", "目标配置不存在或不属于当前项目。");
  const revision = (await tx.query<{ id: string; project_source_layers: ProjectSourceLayers | null }>(
    `select id,project_source_layers from public.dts_config_revisions where organization_id=$1 and project_id=$2 and config_set_id=$3
     and status=any($4::text[]) order by revision_number desc limit 1`, [...args, [...CONTINUITY_BASELINE_STATUSES]])).rows[0];
  const files = (await tx.query<CurrentFile>(`select f.id,coalesce(m.source_name,f.file_name) as "sourceName",v.id as "fileVersionId",
    v.checksum,v.size_bytes::float8 as "sizeBytes",f.config_set_sort_order as "sortOrder",
    coalesce(m.role,f.config_set_role,'misc') as role,v.storage_key as "storageKey"
    from public.project_parameter_files f join public.project_parameter_file_versions v on v.id=f.current_version_id and v.file_id=f.id
    left join public.dts_config_revision_members m on m.config_revision_id=$4 and m.file_id=f.id
    where f.organization_id=$1 and f.project_id=$2 and f.config_set_id=$3 and f.format='dts' and m.shared_reference is null
    and not exists (select 1 from public.project_shared_dtsi_snapshots s join public.project_shared_dtsi_references r on r.id=s.reference_id
      where s.file_id=f.id and r.config_set_id=f.config_set_id)
    and not (f.id ~ '^platform_config_[0-9a-f]{64}$')
    order by f.config_set_sort_order,f.id`, [...args, revision?.id ?? null])).rows.map(row => ({
      ...row, sourceName: projectLogicalSourceName(revision?.project_source_layers, row.sourceName)
    })).filter(file => projectSourceExtension.test(file.sourceName));
  const requiredPrivatePaths = revision?.project_source_layers?.requiredPrivatePaths ?? [];
  const baseRevisionId = revision?.id ?? null;
  const liveDigest = sourceRevisionDigest([args, baseRevisionId, requiredPrivatePaths,
    files.map(file => [file.id, file.fileVersionId, file.sourceName, file.role, file.sortOrder])]);
  const draft = set.project_source_draft;
  return { files, requiredPrivatePaths: [...requiredPrivatePaths], baseRevisionId, liveDigest, draft,
    digest: draftStateDigest(liveDigest, set.generation, draft) };
}
type Inventory = Awaited<ReturnType<typeof inventory>>;
async function currentSources(state: Inventory, store: ObjectStore): Promise<Member[]> {
  if (!store.getBounded) throw new ApiError("INTERNAL_ERROR", "Bounded source storage is required.");
  const problem = dtsSourceCapacityProblem("项目私有源码", state.files.length, state.files.reduce((n, f) => n + f.sizeBytes, 0));
  if (problem) throw new ApiError("VALIDATION_FAILED", problem);
  const members: Member[] = [];
  for (const file of state.files) {
    const bytes = await store.getBounded(file.storageKey, MAX_PARAMETER_SOURCE_BYTES);
    if (bytes.length !== file.sizeBytes || sourceRevisionDigest(bytes) !== file.checksum.replace(/^sha256:/u, "")) {
      conflict(`${file.sourceName} 的版本内容与已登记的摘要不一致。`);
    }
    let content: string;
    try { content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
    catch { throw new ApiError("VALIDATION_FAILED", `${file.sourceName} 必须使用 UTF-8 编码。`); }
    members.push({ id: file.id, sourceName: file.sourceName, content,
      role: projectOverlayExtension.test(file.sourceName) && (file.role === "overlay" || !state.baseRevisionId && isPluginOverlay(content)) ? "overlay" : "include" });
  }
  return members;
}
async function response(state: Inventory, store: ObjectStore): Promise<ProjectSourceDraft> {
  return { digest: state.digest, baseRevisionId: state.draft ? state.draft.baseRevisionId : state.baseRevisionId,
    requiredPrivatePaths: state.draft?.requiredPrivatePaths ?? state.requiredPrivatePaths,
    members: state.draft?.members ?? await currentSources(state, store), hasChanges: Boolean(state.draft),
    ...(state.draft && state.draft.baseDigest !== state.liveDigest ? { stale: true } : {}) };
}
export async function editProjectSourceDraft(db: Database, store: ObjectStore, auth: AuthContext, scope: ProjectSourceScope,
  security: CanonicalSourceSecurityContext, input?: ProjectSourceDraftSave | { baseDigest: string }): Promise<ProjectSourceDraft> {
  const invocation = await requireCanonicalUserInvocation(auth, security, { ...scope, operation: "project source draft", targetType: "dts-config-set", targetId: scope.configSetId });
  const organizationId = parameterOrganizationId(auth);
  return db.transaction(async tx => {
    if (input) await requireActiveOrganization(tx, organizationId, true);
    await requireCurrentSourceAdministrator(tx, auth, scope.projectId);
    const state = await inventory(tx, organizationId, scope);
    if (!input) return response(state, store);
    const replacement = "members" in input ? input : null;
    const saveDigest = replacement ? sourceRevisionDigest(replacement) : null;
    if (input.baseDigest !== state.digest) {
      if (replacement && state.draft?.previousDigest === input.baseDigest && state.draft.baseDigest === state.liveDigest &&
        state.draft.saveDigest === saveDigest) return response(state, store);
      conflict("项目源码草稿或当前修订已变化，请刷新后再核对。");
    }
    if (!replacement && !state.draft) return response(state, store);
    let draft: StoredDraft | null = null;
    if (replacement) {
      if (state.draft && state.draft.baseDigest !== state.liveDigest) conflict("草稿的基础修订已变化，请先丢弃旧草稿并按新修订重新核对。");
      validateProjectSourceMembers(replacement.members, replacement.requiredPrivatePaths);
      const staged = state.draft?.members ?? [];
      const stagedIds = new Set(staged.map(file => file.id));
      const ids = new Set([...state.files.map(file => file.id), ...stagedIds]);
      // Re-adding a live path deleted only in the draft restores its identity; an actively renamed file keeps its new path.
      const byPath = new Map(state.files.filter(file => !stagedIds.has(file.id)).map(file => [file.sourceName, file.id]));
      for (const file of staged) byPath.set(file.sourceName, file.id);
      const members = replacement.members.map(file => {
        if (file.id && !ids.has(file.id)) throw new ApiError("VALIDATION_FAILED", "文件标识不属于当前项目源码草稿。");
        return { ...file, id: file.id ?? byPath.get(file.sourceName) ?? randomUUID() };
      });
      if (new Set(members.map(file => file.id)).size !== members.length) throw new ApiError("VALIDATION_FAILED", "同一项目文件被重复使用。");
      draft = { id: randomUUID(), baseDigest: state.liveDigest, baseRevisionId: state.baseRevisionId, members,
        requiredPrivatePaths: [...replacement.requiredPrivatePaths].sort(), previousDigest: input.baseDigest, saveDigest: saveDigest! };
    }
    const updated = await tx.query<{generation: string}>(`update public.dts_config_set
      set project_source_draft=$4::jsonb,project_source_draft_generation=project_source_draft_generation+1
      where organization_id=$1 and project_id=$2 and id=$3 returning project_source_draft_generation::text as generation`,
    [organizationId, scope.projectId, scope.configSetId, draft ? JSON.stringify(draft) : null]);
    await writeTrustedAuditEventInTx(asAuditTx(tx), { invocation, app: "parameters", kind: "project-source-draft", action: draft ? "save" : "discard",
      severity: "Medium", projectId: scope.projectId, targetType: "dts-config-set", targetId: scope.configSetId, traceId: security.requestId,
      metadata: { baseRevisionId: state.baseRevisionId, memberCount: draft?.members.length ?? 0 } });
    return response({ ...state, draft, digest: draftStateDigest(state.liveDigest, updated.rows[0]!.generation, draft) }, store);
  });
}

/** Called inside the locked preview/apply transaction. It never changes the published file table. */
export async function loadReviewedProjectSourceDraft(tx: Database, organizationId: string, scope: ProjectSourceScope,
  expectedDigest: string | undefined) {
  const state = await inventory(tx, organizationId, scope);
  if (!state.draft && !expectedDigest) return null;
  if (!state.draft || !expectedDigest || state.digest !== expectedDigest || state.draft.baseDigest !== state.liveDigest) {
    conflict("项目源码草稿已变化，请重新核对项目文件并预览。");
  }
  const draft = state.draft;
  if (draft.members.filter(file => file.role === "overlay").length !== 1) {
    throw new ApiError("VALIDATION_FAILED", "请选择一个项目产品 overlay 后再预览。");
  }
  const old = new Map(state.files.map(file => [file.id, file]));
  let nextOrder = Math.max(0, ...state.files.map(file => file.sortOrder)) + 1;
  const members = draft.members.map(file => {
    const before = old.get(file.id);
    const bytes = Buffer.from(file.content), hash = sourceRevisionDigest(bytes);
    const contentChanged = !before || before.checksum.replace(/^sha256:/u, "") !== hash;
    // A rename also creates an immutable version so occurrence identity retains its original source name.
    const fileVersionId = before && !contentChanged && before.sourceName === file.sourceName ? before.fileVersionId
      : `project_source_${sourceRevisionDigest([organizationId, scope, draft.id, file.id, file.sourceName, hash])}`;
    return { fileId: file.id, fileVersionId, sourceName: file.sourceName, format: "dts" as const, role: file.role,
      sortOrder: before?.sortOrder ?? nextOrder++, content: file.content, checksum: `sha256:${hash}`, sizeBytes: bytes.length,
      previousFileVersionId: before?.fileVersionId ?? null, contentChanged, previousStorageKey: before?.storageKey };
  });
  if (members.some(member => member.sortOrder > 100000) || members.length > dtsSourceCapacity.maxFiles) {
    throw new ApiError("VALIDATION_FAILED", "项目源码数量或顺序超出配置容量。");
  }
  const retained = new Set(members.map(file => file.fileId));
  return { digest: expectedDigest, draftId: draft.id, members, baseFileIds: new Set(old.keys()), requiredPrivatePaths: draft.requiredPrivatePaths,
    removed: state.files.filter(file => !retained.has(file.id)).map(file => ({ fileId: file.id, fileVersionId: file.fileVersionId })) };
}
export type ReviewedProjectSourceDraft = NonNullable<Awaited<ReturnType<typeof loadReviewedProjectSourceDraft>>>;
