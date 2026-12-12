import { parameterOrganizationId } from "../parameters/operatingScope";
import { randomUUID } from "node:crypto";
import type { Database, Queryable } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import type { AuthContext } from "../auth/types";
import { trustedDomainAttribution } from "../auth/trustedInvocation";
import { asAuditTx, writeTrustedAuditEventInTx } from "../audit/auditedWrite";
import type { CatalogSnapshot } from "../catalog-kernel/interface";
import { resolveDtsConfigSet, resolveDtsConfigSetAsync } from "../dts";
import type { ObjectStore } from "../logs/objectStore";
import { asValueClient, listObservedProperties, lockSourceCatalogGovernance, nearestAncestorCompatibles, parseCompatibles, rawTextToPayload, resolveObservedSubject } from "../parameter-bindings/catalogProjectValueSync";
import { appendProjectValue, loadConfigurationRestoreCohort, loadOwnedProjectValueSourcePin, lockSourceConfigurationBindings, readOwnedCurrentBinding, readOwnedProjectValueIdentity } from "../parameter-bindings/values";
import { deriveHistoryEventId } from "../parameter-bindings/values/repositories";
import { assertCanonicalValueConstraints } from "../parameter-bindings/values/service";
import { readSourceRegistrationAgreement } from "../parameter-bindings/binding";
import { DefinitionRevisionId, ParameterDefinitionId, ProjectValueId, type ContractJsonValue } from "../parameter-catalog-contract";
import { ingestConfigRevisionInTransaction, prepareReviewedSourceContinuity, type ReviewedSourceContinuity } from "../parameter-topology/ingestService";
import { CONTINUITY_BASELINE_STATUSES, insertConfigRevision, insertConfigRevisionMembers, nextConfigRevisionNumber } from "../parameter-topology/repository";
import type { ConfigRevisionMemberRole } from "../parameter-topology/types";
import { loadOrganizationCatalogSnapshot } from "../parameter-modules/recognitionSettings";
import { createDtsToolchainRunner } from "./dtsToolchain";
import { loadFormerRootOverlayFiles } from "./configSetSnapshot";
import { projectLogicalSourceName, withProjectLayers, type ProjectSourceLayers } from "../dts/includeTarget";
import { platformSourceLayout } from "../shared-dtsi/platformSourceLayout";
import { loadDtsPlatformMounts } from "../parameter-topology/platformComposition";
import { MAX_PARAMETER_SOURCE_BYTES, parseJsonSource, readJsonSourceValue } from "./jsonSource";
import { freezeSourceRevisionRequest, loadSnapshot, loadSourceRevisionCatalogSnapshots, requireCurrentSourceAdministrator, sameSourceRevision, sourceRevisionDigest } from "./sourceRevisionService";
import { requireCanonicalUserInvocation, type CanonicalSourceSecurityContext } from "./canonicalSource";
import { assertTrustedSensitiveNodeWriteAllowed } from "../parameter-kernel/sensitiveNode";
import { insertFileVersion } from "./repository";
import { ingestDtsFileVersion } from "./structuralIngest";
import { loadSharedDtsiClosure, mountedSharedPath } from "../shared-dtsi/dependencies";
import { produceDtsReviewEvidenceInTransaction } from "../parameter-catalog-api/productionEvidence";
import type { MemberAdditionPreview } from "./canonicalMemberAddition";
import { rethrowSourceTransactionError } from "./sourceVersion";
import type { ParsedIndex } from "./types";
import { filterPreviouslySuspendedSourceBindings, findSourceSuspension } from "./sourceManagedScope";

export type BaselineSourceSnapshot = { configRevisionId: string; sourcePinCount: number };
type Member = { fileId: string; fileVersionId: string; sourceName: string; format: "dts" | "json";
  role: ConfigRevisionMemberRole; sortOrder: number; checksum: string; sizeBytes: number; storageKey: string;
  versionNumber: number; parsedIndex: ParsedIndex; currentVersionId: string | null; currentConfigSetId: string | null;
  currentRole: string | null; currentOrder: number;
  sharedReference: import("./types").ConfigSetMemberFileDto["sharedReference"] | null };
type Revision = { project_source_layers: ProjectSourceLayers | null; id: string; revision_number: number; entry_file: string | null; include_search_paths: string[]; overlay_order: string[]; platform_version_id: string | null;
  preprocessing: import("../dts/cppSources").DtsPreprocessingReceipt | null; declared_build_inputs: import("../contracts/dtoSchemas/dtsPreprocessing").DtsBuildInputs };
export type CanonicalRestorePreview = {
  canRestore: boolean; proofToken?: string; sourceConfigRevisionId?: string;
  missingInformation: string[]; historicalRevisions: Array<{ id: string; revisionNumber: number }>;
  editorHref: string; requiresCompositionConfirmation: boolean;
  members: Array<{ fileId: string; fileName: string; fromVersionId: string | null; toVersionId: string;
    versionNumber: number; role: string; sortOrder: number; action: "restore" | "reattach" | "retain-added" | "unchanged"; compositionChanged: boolean }>;
  entryFile: string | null; includeSearchPaths: string[]; overlayOrder: string[];
  sharedDependencies?: Array<{ resourceId: string; name: string; beforeVersion: number | null; targetVersion: number; mountPath: string }>;
  impact: { parameterChanges: number; retainedBindings: number; restoredBindings: number; sourceReplacements: number };
};
function conflict(message: string): never { throw new ApiError("CONFLICT", message, { reason: "configuration-restore-stale" }); }

async function revisionMembers(tx: Queryable, auth: AuthContext, projectId: string, configSetId: string, revisionId: string): Promise<Member[]> {
  return (await tx.query<Member>(`select member.file_id as "fileId",member.file_version_id as "fileVersionId",
    member.source_name as "sourceName",member.shared_reference as "sharedReference",file.format,member.role,member.sort_order as "sortOrder",
    version.checksum,version.size_bytes::float8 as "sizeBytes",version.storage_key as "storageKey",
    version.version_number as "versionNumber",version.parsed_index as "parsedIndex",
    file.current_version_id as "currentVersionId",file.config_set_id as "currentConfigSetId",
    file.config_set_role as "currentRole",file.config_set_sort_order as "currentOrder"
    from public.dts_config_revisions revision
    join public.dts_config_revision_members member on member.config_revision_id=revision.id
    join public.project_parameter_files file on file.id=member.file_id and file.organization_id=revision.organization_id and file.project_id=revision.project_id
    join public.project_parameter_file_versions version on version.id=member.file_version_id and version.file_id=file.id
    where revision.id=$1 and revision.organization_id=$2 and revision.project_id=$3 and revision.config_set_id=$4
    order by member.sort_order,member.file_id`, [revisionId,parameterOrganizationId(auth),projectId,configSetId])).rows;
}

async function currentSnapshotRevision(tx: Queryable, auth: AuthContext, projectId: string, configSetId: string) {
  return (await tx.query<Revision>(`select * from public.dts_config_revisions
    where organization_id=$1 and project_id=$2 and config_set_id=$3
      and (status='resolved' or (project_source_layers is not null and status=any($4::text[])))
    order by revision_number desc limit 1`,
    [parameterOrganizationId(auth), projectId, configSetId, [...CONTINUITY_BASELINE_STATUSES]])).rows[0];
}

/** Capture only an actually persisted complete source composition; legacy sets
 * keep their legacy baseline, with explicit missing-information diagnostics. */
export async function captureBaselineSourceSnapshot(tx: Queryable, auth: AuthContext, projectId: string, configSetId: string): Promise<BaselineSourceSnapshot | null> {
  const canonical = (await tx.query(`select id from parameter_catalog.project_parameter_source_occurrences
    where organization_id=$1 and project_id=$2 and config_set_id=$3 limit 1`, [parameterOrganizationId(auth),projectId,configSetId])).rows.length > 0;
  const revision = await currentSnapshotRevision(tx, auth, projectId, configSetId);
  if (!revision) {
    if (!canonical) return null;
    conflict("当前规范配置没有完整来源修订，请先在配置编辑器完成配置构建。");
  }
  const members = await revisionMembers(tx,auth,projectId,configSetId,revision.id);
  const count = (await tx.query<{ count: number }>(`select count(*)::int as count from public.project_parameter_files
    where organization_id=$1 and project_id=$2 and config_set_id=$3`,[parameterOrganizationId(auth),projectId,configSetId])).rows[0]!.count;
  if (!members.length || members.length !== count || members.some((row) => row.currentVersionId !== row.fileVersionId
    || row.currentConfigSetId !== configSetId || row.currentRole !== (row.role === "include" ? "misc" : row.role)
    || row.currentOrder !== row.sortOrder || !row.sourceName)) {
    if (!canonical) return null;
    conflict("当前文件与完整来源修订不一致，请先在配置编辑器重新构建后保存快照。");
  }
  const scope = { organizationId: parameterOrganizationId(auth), projectId, configSetId };
  const cohort = await loadConfigurationRestoreCohort(tx,{ ...scope,snapshotRevisionId: revision.id,captureCurrent: true });
  // The cohort join already proves matching current values belong to this revision
  // (including the same-property adoption case). Only drift can need a suspension receipt.
  const drift = cohort.filter(row => !row.active || !row.snapshotValueId || row.snapshotValueId !== row.oldValueId);
  const unexplained = await filterPreviouslySuspendedSourceBindings(tx, { ...scope, baseConfigRevisionId: revision.id }, drift);
  if (unexplained.length) conflict("当前参数与完整来源修订不一致，请先完成来源同步后保存快照。");
  return { configRevisionId: revision.id,sourcePinCount: cohort.length - drift.length };
}

async function inspect(tx: Database, storage: ObjectStore, auth: AuthContext, input: {
  projectId: string; baselineId: string; sourceConfigRevisionId?: string;
}, snapshot: CatalogSnapshot | null, snapshots: ReadonlyMap<string,CatalogSnapshot>) {
  const baseline = (await tx.query<{ config_set_id: string; source_snapshot: BaselineSourceSnapshot | null }>(`select config_set_id,source_snapshot
    from public.dts_release_baseline where id=$1 and organization_id=$2`,[input.baselineId,parameterOrganizationId(auth)])).rows[0];
  if (!baseline) throw new ApiError("NOT_FOUND","配置快照不存在。");
  const configSetId = baseline.config_set_id;
  const set = (await tx.query(`select id from public.dts_config_set where id=$1 and organization_id=$2 and project_id=$3 for update nowait`,
    [configSetId,parameterOrganizationId(auth),input.projectId])).rows[0];
  if (!set) throw new ApiError("NOT_FOUND","配置快照不属于当前项目。");
  const currentCatalog = await lockSourceCatalogGovernance(tx,parameterOrganizationId(auth));
  if (snapshot ? currentCatalog?.id !== snapshot.release.id || currentCatalog.digest !== snapshot.release.digest : currentCatalog) conflict("参数目录已更新，请重新预览恢复。");
  if (snapshot) snapshot = await loadOrganizationCatalogSnapshot(tx,parameterOrganizationId(auth),snapshot);
  const preview: CanonicalRestorePreview = { canRestore: false,missingInformation: [],historicalRevisions: [],
    editorHref: `/parameter-admin/projects/${encodeURIComponent(input.projectId)}/configuration?configSet=${encodeURIComponent(configSetId)}`,
    requiresCompositionConfirmation: false,members: [],entryFile: null,includeSearchPaths: [],overlayOrder: [],
    impact: { parameterChanges: 0,retainedBindings: 0,restoredBindings: 0,sourceReplacements: 0 } };
  const pinned = (await tx.query<{ file_id: string; file_version_id: string }>(`select file_id,file_version_id
    from public.dts_release_baseline_members where baseline_id=$1 order by file_id`,[input.baselineId])).rows;
  // Old snapshots can use only a real, complete historical source receipt.
  const historical = (await tx.query<Revision & { source_pin_count: number | null }>(`select revision.*,
    (select jsonb_array_length(request.applied_source_result->'results')
      +coalesce(jsonb_array_length(request.source_revision_context->'newProperties'),0)
      +coalesce(jsonb_array_length(request.source_revision_context->'json'->'mappings'),0)
      from public.project_parameter_value_change_requests request
      where request.organization_id=revision.organization_id and request.project_id=revision.project_id and request.status='approved'
        and request.applied_source_result->>'configRevisionId'=revision.id limit 1) as source_pin_count
    from public.dts_config_revisions revision where revision.organization_id=$1 and revision.project_id=$2 and revision.config_set_id=$3
      and (revision.status='resolved' or (revision.project_source_layers is not null and revision.status=any($6::text[])))
      and (select count(*) from public.dts_config_revision_members member where member.config_revision_id=revision.id)=$4
      and not exists(select 1 from public.dts_release_baseline_members saved where saved.baseline_id=$5
        and not exists(select 1 from public.dts_config_revision_members member where member.config_revision_id=revision.id
          and member.file_id=saved.file_id and member.file_version_id=saved.file_version_id)) order by revision.revision_number desc`,
    [parameterOrganizationId(auth),input.projectId,configSetId,pinned.length,input.baselineId,[...CONTINUITY_BASELINE_STATUSES]])).rows;
  preview.historicalRevisions = historical.filter((row) => row.source_pin_count !== null).map((row) => ({ id: row.id,revisionNumber: row.revision_number }));
  const selected = baseline.source_snapshot?.configRevisionId ?? input.sourceConfigRevisionId;
  const targetRevision = historical.find((row) => row.id === selected);
  if (!selected) {
    preview.missingInformation = ["快照未保存完整来源修订、成员用途及顺序、include/overlay 组成和参数来源清单。",
      preview.historicalRevisions.length ? "请明确选择与快照版本完全匹配的实际历史修订，再重新预览。" : "没有保存完整提交回执的匹配历史修订，请在配置编辑器补齐来源并另存完整快照。"];
    return { preview,configSetId };
  }
  if (!targetRevision || (!baseline.source_snapshot && targetRevision.source_pin_count === null)) conflict("选定历史修订没有快照所钉的完整成员版本及参数来源清单，请重新选择。");
  const current = await currentSnapshotRevision(tx, auth, input.projectId, configSetId);
  if (!current) conflict("当前配置来源修订不存在。");
  if (targetRevision.platform_version_id !== current.platform_version_id) {
    preview.missingInformation = [targetRevision.platform_version_id
      ? `此快照固定了平台版本 ${targetRevision.platform_version_id}。请在工作台切换到该平台版本后重新预览恢复。`
      : "此快照保存于关联平台基线前。可以从快照取出产品 overlay 源码，在当前平台配置中预览修改。"];
    return { preview, configSetId };
  }
  await tx.query(`select id from public.project_parameter_files where organization_id=$1 and project_id=$2
    and (config_set_id=$3 or id=any($4::text[])) order by id for update nowait`,[parameterOrganizationId(auth),input.projectId,configSetId,pinned.map((row) => row.file_id)]);
  const targetMembers = await revisionMembers(tx,auth,input.projectId,configSetId,targetRevision.id);
  const currentMembers = await revisionMembers(tx,auth,input.projectId,configSetId,current.id);
  const currentCount = (await tx.query<{ count: number }>(`select count(*)::int as count from public.project_parameter_files
    where organization_id=$1 and project_id=$2 and config_set_id=$3`,[parameterOrganizationId(auth),input.projectId,configSetId])).rows[0]!.count;
  if (targetMembers.length !== pinned.length || currentMembers.length !== currentCount || currentMembers.some((row) => row.currentVersionId !== row.fileVersionId
    || row.currentConfigSetId !== configSetId || row.currentRole !== (row.role === "include" ? "misc" : row.role) || row.currentOrder !== row.sortOrder)) conflict("配置成员或版本已变化，请先完成来源构建再预览。");
  if (targetMembers.some((row) => row.currentConfigSetId && row.currentConfigSetId !== configSetId)) conflict("快照文件已归属其他配置，请在配置编辑器先移出原配置，再重新预览恢复。");
  const extras = currentMembers.filter((row) => !targetMembers.some((target) => target.fileId === row.fileId));
  const members = [...targetMembers,...extras].sort((a,b) => a.sortOrder-b.sortOrder || a.fileId.localeCompare(b.fileId));
  if (new Set(members.map((row) => row.sourceName)).size !== members.length) conflict("恢复后的来源名称重复，请在配置编辑器修正后重新预览。");
  // Recover mount/direct metadata only from the committed receipt that created
  // the exact historical file version, never from its filename or current pin.
  const sharedMembers = members.filter((member) => member.sharedReference);
  const sharedComposition: NonNullable<MemberAdditionPreview["sharedComposition"]> = [];
  for (const member of sharedMembers) {
    const pin = member.sharedReference!;
    if (sharedComposition.some((resource) => resource.resourceId === pin.resourceId)) continue;
    const receipt = (await tx.query<{ resource: typeof sharedComposition[number] }>(`select resource from public.project_parameter_value_change_requests request,
      jsonb_array_elements(request.source_revision_context->'sharedComposition') resource
      where request.organization_id=$1 and request.project_id=$2 and request.source_revision_config_set_id=$3
        and request.status='approved' and request.apply_outcome='committed' and request.applied_file_version_ids ? $4
        and resource->>'resourceId'=$5 and resource->>'versionId'=$6 and resource->>'digest'=$7
        and exists(select 1 from jsonb_array_elements(resource->'sources') source where source->>'memberId'=$8
          and source->>'fileId'=$9 and source->>'sourceName'=$10)
      union all select resource from public.audit_events event
        join public.dts_config_revisions imported on imported.id=event.metadata->'result'->>'configRevisionId'
          and imported.organization_id=event.organization_id and imported.project_id=event.project_id and imported.config_set_id=event.target_id
          and imported.status='resolved'
        join public.dts_config_revision_members original on original.config_revision_id=imported.id
          and original.file_id=$9 and original.file_version_id=$4 and original.source_name=$10
        cross join lateral jsonb_array_elements(case when jsonb_typeof(event.metadata->'sharedComposition')='array'
          then event.metadata->'sharedComposition' else '[]'::jsonb end) resource
      where event.organization_id=$1 and event.project_id=$2 and event.target_id=$3
        and event.app='parameters' and event.kind='config-set' and event.action='imported' and event.target_type='dts-config-set'
        and event.actor_type='user' and (event.actor_user_id=imported.created_by_user_id
          or (event.actor_user_id is null and imported.created_by_user_id is null and imported.initiator_type='legacy'
            and event.historical_attribution#>>'{actors,actor_user_id,source}'='recorded'
            and imported.historical_attribution#>>'{actors,created_by_user_id,source}'='recorded'
            and event.historical_attribution#>>'{actors,actor_user_id,id}'=imported.historical_attribution#>>'{actors,created_by_user_id,id}'))
        and event.metadata->'result'->>'configSetId'=event.target_id and event.metadata->>'ownership'='reuse'
        and resource->>'resourceId'=$5 and resource->>'versionId'=$6 and resource->>'digest'=$7
        and original.shared_reference->>'resourceId'=$5 and original.shared_reference->>'versionId'=$6
        and original.shared_reference->>'digest'=$7 and original.shared_reference->>'memberId'=$8
        and exists(select 1 from jsonb_array_elements(resource->'sources') source where source->>'memberId'=$8
          and source->>'fileId'=$9 and source->>'fileVersionId'=$4 and source->>'sourceName'=$10)
      limit 1`,
      [parameterOrganizationId(auth),input.projectId,configSetId,member.fileVersionId,pin.resourceId,pin.versionId,pin.digest,pin.memberId,member.fileId,member.sourceName])).rows[0]?.resource;
    if (!receipt) conflict("历史共享依赖缺少准确的已批准来源回执，无法恢复；当前配置未改变。");
    const sources = sharedMembers.filter((source) => source.sharedReference!.resourceId === pin.resourceId);
    if (sources.some((source) => source.sharedReference!.versionId !== pin.versionId || source.sharedReference!.digest !== pin.digest)) conflict("保留的新成员与历史共享依赖版本冲突，请先核对完整配置。");
    sharedComposition.push({ ...receipt,sources: sources.map((source) => ({ memberId: source.sharedReference!.memberId,
      fileId: source.fileId,fileVersionId: source.fileVersionId,sourceName: source.sourceName })) });
  }
  const restorePins = sharedComposition.filter(resource => resource.direct).map(({ resourceId,versionId,mountPath }) => ({ resourceId,versionId,mountPath }));
  const resources = await loadSharedDtsiClosure(tx,auth,restorePins,undefined,{platformLayers:!!targetRevision.project_source_layers});
  const sharedLayout = targetRevision.project_source_layers && platformSourceLayout(resources, restorePins);
  if (resources.length !== sharedComposition.length || resources.some((resource) => {
    const saved = sharedComposition.find((row) => row.resourceId === resource.resourceId);
    return !saved || saved.versionId !== resource.versionId || saved.digest !== resource.digest || saved.mountPath !== resource.mountPath
      || saved.sources.length !== resource.item.members.length || resource.item.members.some((upstream) => !members.some((source) =>
        source.sharedReference?.resourceId === resource.resourceId && source.sharedReference.memberId === upstream.id
        && source.sourceName === (sharedLayout?.names.get(resource.versionId)?.get(upstream.id) ?? mountedSharedPath(resource.mountPath,upstream.sourceName))
        && source.checksum.replace(/^sha256:/,"") === upstream.checksum.replace(/^sha256:/,"") && source.sizeBytes === upstream.sizeBytes));
  })) conflict("历史共享闭包与固定发布版本不一致，无法恢复。");
  const beforeReferences = (await tx.query<{id:string;resourceId:string;versionId:string;mountPath:string;direct:boolean}>(`select id,resource_id as "resourceId",revision_id as "versionId",mount_path as "mountPath",is_direct as direct
    from public.project_shared_dtsi_references where organization_id=$1 and project_id=$2 and config_set_id=$3 order by id`,[parameterOrganizationId(auth),input.projectId,configSetId])).rows;
  const beforeSources = (await tx.query<{fileId:string;fileVersionId:string;referenceId:string;memberId:string;sourceName:string}>(`select source.file_id as "fileId",source.file_version_id as "fileVersionId",source.reference_id as "referenceId",source.member_id as "memberId",case when reference.mount_path='' then member.source_name else reference.mount_path||'/'||member.source_name end as "sourceName"
    from public.project_shared_dtsi_snapshots source join public.project_parameter_files pf on pf.id=source.file_id
    join public.project_shared_dtsi_references reference on reference.id=source.reference_id
    join public.shared_dtsi_revision_members member on member.revision_id=source.revision_id and member.member_id=source.member_id
    where source.reference_id=any($1::text[]) order by source.file_id`,[beforeReferences.map((row) => row.id)])).rows;
  for (const source of beforeSources) source.sourceName = currentMembers.find(member => member.fileId === source.fileId)!.sourceName;
  let projectLayers = targetRevision.project_source_layers;
  if (projectLayers && extras.length) {
    const files = { ...projectLayers.files };
    for (const extra of extras.filter(member => member.format === "dts" && !member.sharedReference)) {
      const logical = projectLogicalSourceName(current.project_source_layers, extra.sourceName);
      if (Object.hasOwn(files, logical)) conflict(`快照与保留的项目文件使用了相同路径：${logical}。`);
      Object.defineProperty(files, logical, { enumerable: true, value: extra.sourceName });
    }
    projectLayers = { ...projectLayers, files };
  }
  if (sharedComposition.length) preview.sharedDependencies = sharedComposition.map((resource) => ({ resourceId: resource.resourceId,name: resource.name,
    beforeVersion: currentMembers.find((member) => member.sharedReference?.resourceId === resource.resourceId)?.sharedReference?.version ?? null,
    targetVersion: resource.version,mountPath: resource.mountPath }));
  const contents = new Map<string,string>();
  if (!storage.getBounded) throw new ApiError("INTERNAL_ERROR","Bounded source storage is required.");
  for (const member of [...currentMembers,...members]) {
    let bytes: Buffer;
    try { bytes = await storage.getBounded(member.storageKey,MAX_PARAMETER_SOURCE_BYTES); }
    catch { conflict(`来源对象 ${member.sourceName} 不存在或不可读；整次恢复未执行。`); }
    if (bytes.length !== member.sizeBytes || sourceRevisionDigest(bytes) !== member.checksum.replace(/^sha256:/,"")) conflict(`来源对象 ${member.sourceName} 校验失败；整次恢复未执行。`);
    const text = new TextDecoder("utf-8",{ fatal: true,ignoreBOM: true }).decode(bytes);
    if (member.format === "json") parseJsonSource(text);
    contents.set(`${member.fileId}:${member.fileVersionId}`,text);
  }
  const dts = members.filter((row) => row.format === "dts");
  const entryFile = targetRevision.entry_file ?? (dts.length ? current.entry_file : null);
  const includeSearchPaths = targetRevision.entry_file ? targetRevision.include_search_paths : current.include_search_paths;
  const defines = (targetRevision.entry_file ? targetRevision.preprocessing : current.preprocessing)?.defines;
  const declaredBuildInputs = targetRevision.entry_file ? targetRevision.declared_build_inputs : current.declared_build_inputs;
  const overlayOrder = [...targetRevision.overlay_order,...current.overlay_order.filter((name) => extras.some((row) => row.sourceName === name))];
  let continuity: ReviewedSourceContinuity | null = null;
  let resolved: ReturnType<typeof resolveDtsConfigSet> | null = null;
  if (dts.length) {
    if (!entryFile) conflict("历史修订缺少 DTS 入口；请在配置编辑器补齐来源并另存完整快照。");
    const files = new Map(dts.map((row) => [row.sourceName,{ content: contents.get(`${row.fileId}:${row.fileVersionId}`)!,fileVersionId: row.fileVersionId }]));
    const platformPackageMounts = projectLayers ? withProjectLayers(projectLayers.packageMounts, projectLayers)
      : await loadDtsPlatformMounts(tx, parameterOrganizationId(auth), targetRevision.platform_version_id, targetRevision.id);
    resolved = await resolveDtsConfigSetAsync({ entryFile,includeSearchPaths,overlayOrder,files,defines,platformPackageMounts,requireExactOrigins: true });
    if (resolved.diagnostics.some((row) => row.severity === "error" || /dangling|unresolved/.test(row.code))) throw new ApiError("VALIDATION_FAILED","恢复组合包含未解决的 include/overlay 引用。",{ diagnostics: resolved.diagnostics });
    const formerRootOverlayFiles = await loadFormerRootOverlayFiles(tx, configSetId, members, overlayOrder);
    const validated = await createDtsToolchainRunner().validate({ entryFile,includeSearchPaths,overlayOrder,files,defines,formerRootOverlayFiles,
      platformPackageMounts, preparedSources: resolved.preprocessing },{ mode: "release" });
    if (!validated.ok || validated.mode !== "release") throw new ApiError("VALIDATION_FAILED","恢复组合未通过 DTS 工具链；当前配置未改变。",{ diagnostics: validated.diagnostics });
    continuity = await prepareReviewedSourceContinuity(tx,{ organizationId: parameterOrganizationId(auth),projectId: input.projectId,
      configSetId,baseConfigRevisionId: current.id,restorationBaseConfigRevisionId: targetRevision.id,
      effectiveNodes: resolved.effective.nodesByLocator,sourceDigest: sourceRevisionDigest(members) });
  }
  const cohort = await loadConfigurationRestoreCohort(tx,{ organizationId: parameterOrganizationId(auth),projectId: input.projectId,configSetId,snapshotRevisionId: targetRevision.id });
  const expectedPinCount = baseline.source_snapshot?.sourcePinCount ?? targetRevision.source_pin_count!;
  if (cohort.filter((row) => row.snapshotValueId !== null).length !== expectedPinCount) conflict("快照中的定义或实例已更正，或来源已删除，无法完整恢复到工作配置；不会复活已彻底删除的定义。");
  // Restoring source bytes does not reactivate parameters already suspended by
  // an approved whole-source edit. Their exact historical pins remain available;
  // the next whole-source reconciliation owns any return to managed values.
  const managedCohort = await filterPreviouslySuspendedSourceBindings(tx,
    { organizationId: parameterOrganizationId(auth), projectId: input.projectId, configSetId, baseConfigRevisionId: current.id }, cohort);
  const managedIds = new Set(managedCohort.map(row => row.bindingId));
  const suspendedBindings = [];
  for (const row of cohort.filter(row => !managedIds.has(row.bindingId))) {
    const pin = await loadOwnedProjectValueSourcePin(tx, { organizationId: parameterOrganizationId(auth),
      projectId: input.projectId, bindingId: row.bindingId, projectValueId: row.oldValueId });
    if (!pin) conflict("暂停参数的历史来源已变化，整次恢复未执行。");
    const priorRequestId = await findSourceSuspension(tx, { organizationId: parameterOrganizationId(auth),
      projectId: input.projectId, configSetId, baseConfigRevisionId: current.id }, {
      bindingId: row.bindingId, oldValueId: row.oldValueId, sourcePinId: pin.sourcePinId,
      sourceOccurrenceId: row.sourceOccurrenceId, definitionId: row.definitionId, effectiveRevisionId: row.effectiveRevisionId,
      catalogReleaseId: row.catalogReleaseId, valueDigest: row.valueDigest, registrationId: row.registrationId,
      subjectId: row.subjectId, configRevisionId: pin.configRevisionId, fileId: pin.fileId,
      fileVersionId: pin.fileVersionId, format: pin.format
    });
    if (!priorRequestId) conflict("暂停参数的审批凭据已变化，整次恢复未执行。");
    suspendedBindings.push({ bindingId: row.bindingId, oldValueId: row.oldValueId, sourcePinId: pin.sourcePinId,
      priorRequestId, snapshotValueId: row.snapshotValueId });
  }
  const planned = [];
  for (const row of managedCohort) {
    const sourceValueId = row.snapshotValueId ?? row.oldValueId;
    const pin = await loadOwnedProjectValueSourcePin(tx,{ organizationId: parameterOrganizationId(auth),projectId: input.projectId,bindingId: row.bindingId,projectValueId: sourceValueId });
    const old = await readOwnedProjectValueIdentity(tx,{ organizationId: parameterOrganizationId(auth),projectId: input.projectId,bindingId: row.bindingId,projectValueId: row.oldValueId });
    const oldPin = await loadOwnedProjectValueSourcePin(tx,{ organizationId: parameterOrganizationId(auth),projectId: input.projectId,bindingId: row.bindingId,projectValueId: row.oldValueId });
    const pinnedCatalog = snapshots.get(row.catalogReleaseId);
    const definition = pinnedCatalog?.getDefinitionRevision({ definitionId: ParameterDefinitionId(row.definitionId),revisionId: DefinitionRevisionId(row.effectiveRevisionId) });
    if (!pin || pin.valueState !== "present" || !old || !oldPin || (row.active && oldPin.configRevisionId !== current.id) || !definition || definition.status !== "found"
      || (await readSourceRegistrationAgreement(tx,{ organizationId: parameterOrganizationId(auth),subjectId: row.subjectId }))?.id !== row.registrationId) conflict("参数定义、登记或来源记录已变化，整次恢复未执行。");
    let fileId = pin.fileId, locator = pin.locator;
    let payload = old.value.payload;
    const propertyName = typeof pin.locator.propertyName === "string" ? pin.locator.propertyName : "";
    if (pin.format === "json") {
      const member = members.find((member) => member.fileId === pin.fileId);
      if (!member || typeof pin.locator.pointer !== "string" || pin.rootPointer === null) conflict("JSON 参数缺少明确来源成员或 Pointer。");
      payload = { kind: "json",value: readJsonSourceValue(contents.get(`${member.fileId}:${member.fileVersionId}`)!,pin.locator.pointer,pin.rootPointer) as ContractJsonValue };
    } else {
      const logical = continuity?.nodes.find((node) => node.logicalNodeId === pin.logicalNodeId);
      const node = logical && resolved?.effective.nodesByLocator.get(logical.nodeLocator);
      const property = node?.properties.get(propertyName);
      const origin = members.find((member) => member.sourceName === property?.sourceChain.at(-1)?.fileName);
      if (!node || node.deleted || !property || property.deleted || !origin) conflict("保留成员与快照组合使参数来源缺失，请在配置编辑器修正后重新预览。");
      if (snapshot && resolveObservedSubject(snapshot,{ compatibles: parseCompatibles(node.properties.get("compatible")?.rawText ?? null),nodeName: node.name,
        ownerCompatibles: nearestAncestorCompatibles(resolved!.effective.nodesByLocator, node.nodeLocator) })?.subjectId !== row.subjectId) conflict("恢复节点识别与参数身份不一致，请在配置编辑器核对。");
      fileId = origin.fileId; payload = rawTextToPayload(propertyName,property.rawText); locator = pin.locator;
    }
    assertCanonicalValueConstraints(definition.revision,payload,pin.format === "dts");
    planned.push({ ...row,fileId,fileVersionId: members.find((member) => member.fileId === fileId)!.fileVersionId,
      format: pin.format,logicalNodeId: pin.logicalNodeId,propertyName,locator,rootPointer: pin.rootPointer,payload,
      changed: !row.active || !sameSourceRevision(payload,old.value.payload),sourceFileId: oldPin.fileId });
  }
  preview.members = members.map((member) => {
    const retained = extras.some((row) => row.fileId === member.fileId);
    const compositionChanged = !retained && (member.currentConfigSetId !== configSetId
      || member.currentRole !== (member.role === "include" ? "misc" : member.role) || member.currentOrder !== member.sortOrder
      || currentMembers.find(row => row.fileId === member.fileId)?.sourceName !== member.sourceName);
    return { fileId: member.fileId,fileName: member.sourceName,fromVersionId: member.currentVersionId,toVersionId: member.fileVersionId,
      versionNumber: member.versionNumber,role: member.role,sortOrder: member.sortOrder,compositionChanged,
      action: retained ? "retain-added" : member.currentConfigSetId !== configSetId ? "reattach" : member.currentVersionId !== member.fileVersionId || compositionChanged ? "restore" : "unchanged" };
  });
  preview.requiresCompositionConfirmation = preview.members.some((row) => row.compositionChanged)
    || entryFile !== current.entry_file || !sameSourceRevision(includeSearchPaths,current.include_search_paths) || !sameSourceRevision(overlayOrder,current.overlay_order)
    || !sameSourceRevision(declaredBuildInputs,current.declared_build_inputs);
  preview.entryFile = entryFile; preview.includeSearchPaths = includeSearchPaths; preview.overlayOrder = overlayOrder;
  preview.impact = { parameterChanges: planned.filter((row) => row.changed).length,retainedBindings: planned.length,
    restoredBindings: planned.filter((row) => !row.active).length,sourceReplacements: planned.filter((row) => row.fileId !== row.sourceFileId).length };
  const facts = { kind: "configuration_restore" as const,organizationId: parameterOrganizationId(auth),projectId: input.projectId,baselineId: input.baselineId,
    candidateId: null,configSetId,baseConfigRevisionId: current.id,snapshotConfigRevisionId: targetRevision.id,
    baseDigest: sourceRevisionDigest(currentMembers),proposedDigest: sourceRevisionDigest(members),members,cohort: planned,suspendedBindings,continuity,
    ...(sharedComposition.length || beforeReferences.length ? { sharedComposition,sharedSwitch: { beforeReferences,beforeSources,
      beforeFiles: [...beforeSources,...sharedMembers.map((member) => ({ fileId: member.fileId,fileVersionId: member.currentVersionId }))] } } : {}),
    entryFile,includeSearchPaths,overlayOrder,declaredBuildInputs, ...(targetRevision.platform_version_id ? { platformVersionId: targetRevision.platform_version_id, projectLayers: projectLayers ?? null } : {}),
    ...(resolved?.preprocessing ? { preprocessing: resolved.preprocessing.receipt } : {}), catalogRelease: snapshot ? { id: snapshot.release.id,digest: snapshot.release.digest } : null,
    targets: planned.filter((row) => row.changed).map((row) => ({ bindingId: row.bindingId,action: "set" as const,payload: row.payload,afterFileId: row.fileId,propertyName: row.propertyName })),
    originTransfers: planned.filter((row) => row.fileId !== row.sourceFileId).map((row) => ({ bindingId: row.bindingId,oldValueId: row.oldValueId,
      sourcePinId: row.sourcePinId,fromFileId: row.sourceFileId,toFileId: row.fileId })) };
  const proof = { ...facts,proofDigest: sourceRevisionDigest(facts) };
  preview.canRestore = true; preview.proofToken = proof.proofDigest; preview.sourceConfigRevisionId = targetRevision.id;
  return { preview,proof,contents,configSetId,preprocessing:resolved?.preprocessing,
    activeSources: targetRevision.platform_version_id && resolved ? new Set(resolved.sourceFiles) : undefined,
    configNodePaths: resolved ? new Set(resolved.effective.nodesByLocator.keys()) : undefined };
}

export async function previewCanonicalBaselineRestore(db: Database, storage: ObjectStore, auth: AuthContext,
  input: { projectId: string; baselineId: string; sourceConfigRevisionId?: string }): Promise<CanonicalRestorePreview> {
  const snapshot = await loadSnapshot(db), snapshots = await loadSourceRevisionCatalogSnapshots(db,input.projectId,parameterOrganizationId(auth),snapshot,true);
  return db.transaction(async (tx) => {
    auth = await requireCurrentSourceAdministrator(tx,auth,input.projectId);
    return (await inspect(tx,storage,auth,input,snapshot,snapshots)).preview;
  });
}

export type CanonicalBaselineRestoreInput = {
  projectId: string; baselineId: string; sourceConfigRevisionId?: string; proofToken: string;
  confirmCompositionChanges: boolean; reason: string; clientMutationId: string;
};

/** One source transaction owns membership, version activation, topology,
 * complete value propagation and its immutable administrator receipt. */
export async function applyCanonicalBaselineRestore(db: Database, storage: ObjectStore, auth: AuthContext,
  input: CanonicalBaselineRestoreInput, security: CanonicalSourceSecurityContext) {
  await requireCanonicalUserInvocation(auth,security,{ projectId: input.projectId,operation: "configuration snapshot restore",
    targetType: "dts-release-baseline",targetId: input.baselineId });
  const snapshot = await loadSnapshot(db), snapshots = await loadSourceRevisionCatalogSnapshots(db,input.projectId,parameterOrganizationId(auth),snapshot,true);
  try { return await db.transaction(async (tx) => {
    auth = await requireCurrentSourceAdministrator(tx,auth,input.projectId);
    if (!input.reason.trim() || !input.clientMutationId.trim()) throw new ApiError("VALIDATION_FAILED","请填写恢复原因。");
    await tx.query("select pg_advisory_xact_lock(hashtextextended($1,0))",[`configuration-restore:${parameterOrganizationId(auth)}:${input.projectId}:${auth.user.id}:${input.clientMutationId}`]);
    const mutationDigest = sourceRevisionDigest(input);
    const replay = (await tx.query<{ request_kind: string; source_revision_mutation_digest: string;
      applied_source_result: { baselineId: string; restored: number; configRevisionId: string } | null }>(`select request_kind,source_revision_mutation_digest,applied_source_result
      from public.project_parameter_value_change_requests where organization_id=$1 and project_id=$2 and submitter_user_id=$3 and source_revision_mutation_id=$4`,
      [parameterOrganizationId(auth),input.projectId,auth.user.id,input.clientMutationId])).rows[0];
    if (replay) {
      if (replay.request_kind !== "configuration_restore" || replay.source_revision_mutation_digest !== mutationDigest || !replay.applied_source_result) conflict("此操作编号已用于不同的恢复请求。");
      return replay.applied_source_result;
    }
    const inspected = await inspect(tx,storage,auth,input,snapshot,snapshots);
    const { preview,proof,contents,configSetId } = inspected;
    if (!proof || !preview.canRestore || proof.proofDigest !== input.proofToken) conflict("恢复预览已过期，请重新预览；当前配置未改变。");
    if (preview.requiresCompositionConfirmation && !input.confirmCompositionChanges) throw new ApiError("VALIDATION_FAILED","请明确确认预览列出的成员归属、用途和顺序变化。");
    await lockSourceConfigurationBindings(tx,{ organizationId: parameterOrganizationId(auth),projectId: input.projectId,configSetId });
    for (const node of proof.continuity?.nodes ?? []) await assertTrustedSensitiveNodeWriteAllowed(tx,auth,{
      organizationId: parameterOrganizationId(auth),projectId: input.projectId,nodePath: node.nodeLocator,sourcePath: { kind: "node-locator",value: node.nodeLocator },
      compatible: node.compatible ?? null,compatibleIsAuthoritative: true,invocation: security.invocation,requestId: security.requestId,refusalSink: security.refusalSink });
    const requestId = await freezeSourceRevisionRequest(tx,auth,proof,{ projectId: input.projectId,reason: input.reason,assignedToUserId: null,
      clientMutationId: input.clientMutationId },mutationDigest,"administrator_direct");
    const attribution = trustedDomainAttribution(security.invocation), versionIds = new Map<string,string>();
    for (const member of proof.members) {
      let versionId = member.fileVersionId;
      if (proof.platformVersionId && member.sourceName === proof.entryFile && member.role === "base") {
        if (!member.currentVersionId) conflict("平台基线入口缺少当前固定版本。");
        versionIds.set(member.fileId, member.currentVersionId);
        continue;
      }
      if (member.sharedReference) {
        versionId = (await tx.query<{id:string}>("select public.derive_shared_dtsi_switch_version($1,$2,$3,$4) as id",
          [requestId,member.fileId,randomUUID(),member.storageKey])).rows[0]!.id;
        if ((!inspected.activeSources || inspected.activeSources.has(member.sourceName)) && member.format === "dts" && !/\.(h|hpp)$/u.test(member.sourceName)) await ingestDtsFileVersion(tx,versionId,contents!.get(`${member.fileId}:${member.fileVersionId}`)!, inspected.preprocessing?.originalDocuments.get(member.sourceName), inspected.configNodePaths);
        versionIds.set(member.fileId,versionId);
        continue;
      } else if(proof.sharedSwitch && (await tx.query("select 1 from public.dts_config_revision_members where file_id=$1 and shared_reference is not null limit 1",[member.fileId])).rowCount){
        versionId=(await tx.query<{id:string}>("select public.restore_private_shared_dtsi_source($1,$2) as id",[requestId,member.fileId])).rows[0]!.id;
        versionIds.set(member.fileId,versionId);
        continue;
      } else if (member.currentVersionId !== member.fileVersionId) {
        const version = await insertFileVersion(tx,{ id: randomUUID(),fileId: member.fileId,versionNumber: 0,
          storageKey: member.storageKey,checksum: member.checksum,sizeBytes: member.sizeBytes,parsedIndex: member.parsedIndex,
          origin: "rollback",attribution });
        versionId = version.id;
        if (member.format === "dts" && !/\.(h|hpp)$/u.test(member.sourceName)) await ingestDtsFileVersion(tx,versionId,contents!.get(`${member.fileId}:${member.fileVersionId}`)!, inspected.preprocessing?.originalDocuments.get(member.sourceName), inspected.configNodePaths);
      }
      const moved = await tx.query(`update public.project_parameter_files set current_version_id=$2,config_set_id=$3,
        config_set_role=$4,config_set_sort_order=$5,updated_at=now() where id=$1 and organization_id=$6 and project_id=$7
          and current_version_id is not distinct from $8 and config_set_id is not distinct from $9`,
        [member.fileId,versionId,configSetId,member.role === "include" ? "misc" : member.role,member.sortOrder,parameterOrganizationId(auth),input.projectId,
          member.currentVersionId,member.currentConfigSetId]);
      if (moved.rowCount !== 1) conflict("配置文件发生并发修改，整次恢复已回滚。");
      versionIds.set(member.fileId,versionId);
    }
    if (proof.sharedSwitch) await tx.query("select public.apply_shared_dtsi_switch($1,$2::jsonb)",[requestId,JSON.stringify(proof.members.filter((member) => member.sharedReference)
      .map((member) => ({ fileId: member.fileId,fileVersionId: versionIds.get(member.fileId)! })))]);
    const members = proof.members.map((member) => ({ ...member,fileName: member.sourceName,fileVersionId: versionIds.get(member.fileId)!,
      content: contents!.get(`${member.fileId}:${member.fileVersionId}`)! }));
    let revisionId: string;
    if (proof.entryFile && proof.continuity) {
      const revision = await ingestConfigRevisionInTransaction(tx,{ organizationId: parameterOrganizationId(auth),projectId: input.projectId,configSetId,
        entryFile: proof.entryFile,includeSearchPaths: proof.includeSearchPaths,overlayOrder: proof.overlayOrder, projectLayers:proof.projectLayers, preprocessing:proof.preprocessing,declaredBuildInputs:proof.declaredBuildInputs,members },auth,
        { createdByUserId: auth.user.id,domain: attribution },{ reviewedSource: proof.continuity });
      if (revision.status !== "resolved") conflict("恢复配置构建失败，整次恢复已回滚。");
      if (snapshot) await produceDtsReviewEvidenceInTransaction(tx,db,storage,auth,revision.id);
      revisionId = revision.id;
    } else {
      revisionId = randomUUID();
      await insertConfigRevision(tx,{ id: revisionId,organizationId: parameterOrganizationId(auth),projectId: input.projectId,configSetId,
        revisionNumber: await nextConfigRevisionNumber(tx,configSetId),status: "resolved",attribution });
      await insertConfigRevisionMembers(tx,revisionId,members);
    }
    const observed = await listObservedProperties(asValueClient(tx),revisionId), auditRef = randomUUID(), results = [];
    for (const entry of proof.cohort) {
      const current = await readOwnedCurrentBinding(tx,{ organizationId: parameterOrganizationId(auth),projectId: input.projectId,bindingId: entry.bindingId,lock: true });
      const old = await readOwnedProjectValueIdentity(tx,{ organizationId: parameterOrganizationId(auth),projectId: input.projectId,bindingId: entry.bindingId,projectValueId: entry.oldValueId });
      const pinned = snapshots.get(entry.catalogReleaseId);
      if (current.status !== "current" || !old || !pinned || current.binding.currentValueId !== entry.oldValueId) conflict("参数发生并发修改，整次恢复已回滚。");
      const property = entry.format === "dts" ? observed.find((row) => row.fileId === entry.fileId && row.logicalNodeId === entry.logicalNodeId && row.propertyKey === entry.propertyName) : null;
      if (entry.format === "dts" && (!property || !sameSourceRevision(rawTextToPayload(property.propertyKey,property.rawText),entry.payload))) conflict("实际参数来源与恢复预览不一致，整次恢复已回滚。");
      const appended = await appendProjectValue(asValueClient(tx),{ snapshot: pinned,binding: { ...current.binding,catalogRelease: pinned.release },
        definitionRevisionId: current.binding.effectiveRevisionId,expectedTip: ProjectValueId(entry.oldValueId),payload: entry.payload,
        source: { sourceRef: old.value.source.sourceRef,configRevisionId: revisionId },sourceCommit: { requestId,auditRef,derived: !entry.changed } });
      if (!appended.ok) conflict(`恢复参数同步失败：${appended.error.kind}，整次恢复已回滚。`);
      const fileVersionId = versionIds.get(entry.fileId)!, sourcePinId = randomUUID();
      const locator = entry.format === "json" ? entry.locator : { kind: "dts-property",propertyOccurrenceId: property!.propertyOccurrenceId,
        nodeOccurrenceId: property!.nodeOccurrenceId,fileVersionId,propertyName: entry.propertyName };
      await tx.query(`insert into parameter_catalog.project_value_source_pins
        (id,project_value_id,binding_id,definition_id,organization_id,project_id,source_occurrence_id,config_revision_id,
        file_id,file_version_id,format,property_occurrence_id,locator,locator_digest)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14)`,
        [sourcePinId,appended.value.currentTip,entry.bindingId,entry.definitionId,parameterOrganizationId(auth),input.projectId,entry.sourceOccurrenceId,
          revisionId,entry.fileId,fileVersionId,entry.format,property?.propertyOccurrenceId ?? null,JSON.stringify(locator),`sha256:${sourceRevisionDigest(locator)}`]);
      const historyEventId = deriveHistoryEventId({ bindingId: entry.bindingId,oldCurrentValueId: entry.oldValueId,newCurrentValueId: appended.value.currentTip });
      results.push({ bindingId: entry.bindingId,oldValueId: entry.oldValueId,newValueId: appended.value.currentTip,sourcePinId,historyEventId });
      if (entry.changed) await tx.query(`update public.project_parameter_value_change_targets set applied_value_id=$3,applied_history_event_id=$4,
        applied_source_pin_id=$5,applied_file_version_id=$6 where request_id=$1 and binding_id=$2 and applied_value_id is null`,
        [requestId,entry.bindingId,appended.value.currentTip,historyEventId,sourcePinId,fileVersionId]);
    }
    const receipt = { requestId,baselineId: input.baselineId,restored: preview.members.filter((row) => row.action === "restore" || row.action === "reattach").length,
      configRevisionId: revisionId,sourceRevisionProofDigest: proof.proofDigest,results };
    await writeTrustedAuditEventInTx(asAuditTx(tx),{ id: auditRef,invocation: security.invocation,app: "parameters",kind: "parameter-topology-governance",
      action: "value-change-applied",severity: "High",projectId: input.projectId,targetType: "project-parameter-value-change-request",targetId: requestId,
      metadata: { requestKind: "configuration_restore",applicationMode: "administrator_direct",appliedByUserId: auth.user.id,result: receipt },traceId: security.requestId });
    await tx.query(`update public.project_parameter_value_change_requests set status='approved',apply_outcome='committed',applied_at=now(),
      applied_audit_ref=$2,applied_file_version_ids=$3::jsonb,applied_source_result=$4::jsonb,updated_at=now() where id=$1 and status='pending'`,
      [requestId,auditRef,JSON.stringify([...versionIds.values()]),JSON.stringify(receipt)]);
    return receipt;
  }); } catch (error) { rethrowSourceTransactionError(error); }
}
