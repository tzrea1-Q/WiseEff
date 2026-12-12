import { isPluginOverlay } from "../../../src/domain/dts/isPluginOverlay";
import { parameterOrganizationId } from "../parameters/operatingScope";
import posixPath from "node:path/posix";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Database } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import { asAuditTx, writeTrustedAuditEventInTx } from "../audit/auditedWrite";
import { requireActiveOrganization } from "../auth/organizationLifecycle";
import type { AuthContext } from "../auth/types";
import { trustedDomainAttribution } from "../auth/trustedInvocation";
import { NormalizedConfigurationSchemaId, type CatalogSnapshot, type DefinitionRevisionSnapshot } from "../catalog-kernel/interface";
import { lexDts, resolveDtsConfigSet, resolveDtsConfigSetAsync } from "../dts";
import { indexSourceLines } from "../dts/offsetToLineColumn";
import { withProjectLayers, projectLogicalSourceName, resolveIncludeTarget, type PlatformIncludeMounts, type ProjectSourceLayers } from "../dts/includeTarget";
import type { DtsIncludeResolution } from "../dts/configSetResolver";
import { platformSourceLayout, platformMemberSourceName } from "../shared-dtsi/platformSourceLayout";
import { projectIncludeResolutions, projectSourceLayout, type PackageMemberSource } from "./projectSourceLayout";
import { closureManifest, composeDtsBuildInputs, dependencyFirstSharedResources, loadSharedDtsiClosure, mountedSharedPath, sharedDtsiMaxClosureResources } from "../shared-dtsi/dependencies";
import { assertSharedDtsiNewReferences, lockSharedDtsiReferences } from "../shared-dtsi/lifecycle";
import type { DtsBuildInputs } from "../contracts/dtoSchemas/dtsPreprocessing";
import { DtsPreprocessingError, inspectDtsCppIncludes, type DtsPreprocessingReceipt } from "../dts/cppSources";
import type { PlatformBaselineSelection, SharedReferenceSwitchPreview, SharedSwitchConflict } from "../contracts/dtoSchemas/canonicalMemberAddition";
import { getDtsPlatformVersion } from "../shared-dtsi/platformVersions";
import { loadDtsPlatformMounts } from "../parameter-topology/platformComposition";
import type { ObjectStore } from "../logs/objectStore";
import { asValueClient, listObservedProperties, lockSourceCatalogGovernance, nearestAncestorCompatibles, parseCompatibles, rawTextToPayload,
  resolveObservedSubject, syncPublishedCatalogProjectValuesInTransaction } from "../parameter-bindings/catalogProjectValueSync";
import { appendProjectValue, loadOwnedProjectValueSourcePin, loadSourceBindingCohortReadOnly,
  lockSourceConfigurationBindings, readOwnedCurrentBinding, readOwnedProjectValueIdentity } from "../parameter-bindings/values";
import { assertCanonicalValueConstraints } from "../parameter-bindings/values/service";
import { deriveHistoryEventId } from "../parameter-bindings/values/repositories";
import { readSourceRegistrationAgreement } from "../parameter-bindings/binding";
import { DefinitionRevisionId, ParameterDefinitionId, ProjectValueId, type ContractJsonValue } from "../parameter-catalog-contract";
import { assertTrustedRevisionNodesAllowed } from "../parameter-kernel/sensitiveNode";
import { ingestConfigRevisionInTransaction, prepareReviewedSourceContinuity, type ReviewedSourceContinuity } from "../parameter-topology/ingestService";
import { produceDtsReviewEvidenceInTransaction } from "../parameter-catalog-api/productionEvidence";
import { normalizeIncludeSearchPaths, normalizeManifestLogicalPath } from "../parameter-topology/configRevisionManifest";
import { checkDtsPropertyValue, registeredDtsProperties } from "./catalogDtsProperties";
import { loadOrganizationCatalogSnapshot, lockOrganizationModuleRecognition } from "../parameter-modules/recognitionSettings";
import { CONTINUITY_BASELINE_STATUSES, insertConfigRevision, insertConfigRevisionMembers, nextConfigRevisionNumber } from "../parameter-topology/repository";
import type { ConfigRevisionManifestMember, ConfigRevisionMemberRole } from "../parameter-topology/types";
import { getParameterFileCandidateByIdForUpdate } from "./candidateRepository";
import { checkJsonInstanceMapping, readCurrentJsonInstances, registerCanonicalJsonSource, writeCheckedJsonInstance,
  type JsonInstanceMapping } from "./canonicalJsonSource";
import { requireCanonicalUserInvocation, type CanonicalSourceSecurityContext } from "./canonicalSource";
import { canonicalMemberMutationId, lockMemberAdditionOperation } from "./canonicalMemberAdditionIntents";
import { createDtsValidationPin, type DtsToolchainRunner, createDtsToolchainRunner } from "./dtsToolchain";
import { reportDtsStage } from "./dtsProgress";
import { attachConfigurationMembers, insertInitialFileVersions, insertProjectParameterFiles, insertSharedDtsiSnapshots, prepareSharedSourceBatch } from "./initialSourceBatch";
import { storeSharedSources } from "./storeSharedSources";
import { loadFormerRootOverlayFiles } from "./configSetSnapshot";
import { MAX_PARAMETER_SOURCE_BYTES, parseJsonSource, readJsonSourceValue } from "./jsonSource";
import { assertLegacySourceMutationAllowed, assertProjectSourceWritable, configurationSourceFileName, getFileVersionById, insertFileVersion, setCurrentVersion } from "./repository";
import { freezeSourceRevisionRequest, loadSnapshot, loadSourceRevisionCatalogSnapshots, requireCurrentSourceAdministrator,
  sameSourceRevision, sourceRevisionDigest, type SourceRevisionTarget, type SourceRevisionNewProperty } from "./sourceRevisionService";
import { applySourceRestoration, matchingDeletedSourceAnchors, prepareSourceRestorations, sourceRestorationNodes, type SourceRestoration } from "./sourceRestoration";
import { ingestDtsFileVersion } from "./structuralIngest";
import { rethrowSourceTransactionError } from "./sourceVersion";
import { dtsSourceCapacity, dtsSourceCapacityProblem } from "../../../src/domain/dts/sourceCapacity";
import { withCanonicalSourceAttemptTransaction } from "./canonicalSourceAttemptTransaction";
import { provePrivateSharedConversion } from "./sharedConversion";
import { OVERLAY_ROLES, type ConfigSetRole } from "./types";
import { filterPreviouslySuspendedSourceBindings } from "./sourceManagedScope";
import { assertActiveInitialDtsIncludes, initialDtsOverlayOrder, insertInitialSharedIncludes, retargetProjectIncludes } from "./projectSourcePath";
import { buildDtsParsedIndex } from "./parseIndex";
import { loadReviewedProjectSourceDraft } from "./projectSourceDraft";
import { applyReviewedProjectSources } from "./projectSourceDraftApply";
import type { InitialSharedDtsiPin } from "./initialSharedDtsi";

export type MemberAdditionInput = {
  projectId: string; configSetId: string; candidateId?: string; fileId?: string;
  platformBaselineVersionId?: string;
  projectSourceDraftDigest?: string;
  sharedReference?: { resourceId: string; versionId: string; mountPath?: string; replaceVersionId?: string;
    convertPrivate?:{configRevisionId:string;fileId:string;fileVersionId:string} };
  removeSharedReference?: {resourceId:string;versionId:string};
  role: ConfigSetRole; sortOrder: number;
  setAsRoot?: boolean;
  initializeRoot?: boolean;
  pathCorrection?: string;
  jsonCorrection?: JsonInstanceMapping & { previousOccurrenceId: string };
  json?: { configurationSchemaId: string; rootPointer: string; mappings: Array<{ definitionId: string; pointer: string }> };
};
type Member = {
  fileId: string; fileVersionId: string; sourceName: string; format: "dts" | "json";
  role: string; sortOrder: number; checksum: string; sizeBytes: number;
};
type StoredMember = Member & { storageKey: string; currentVersionId: string; currentRole: string; currentOrder: number };
function assertConfigurationCapacity(members: readonly Pick<Member, "sizeBytes">[]) {
  const problem = dtsSourceCapacityProblem("项目配置", members.length, members.reduce((sum, member) => sum + member.sizeBytes, 0));
  if (problem) throw new ApiError("VALIDATION_FAILED", problem);
}
type Cohort = Awaited<ReturnType<typeof loadSourceBindingCohortReadOnly>>[number] & {
  fileId: string; fileVersionId: string; format: "dts" | "json"; logicalNodeId: string | null;
  propertyName: string; locator: Record<string, ContractJsonValue>; rootPointer: string | null;
};
type NewProperty = SourceRevisionNewProperty;
type Proof = {
  kind: "member_addition"; organizationId: string; projectId: string; configSetId: string; setAsRoot?: boolean; initializeRoot?: true;
  initialSharedPins?: InitialSharedDtsiPin[];
  platformBaseline?: PlatformBaselineSelection;
  projectSourceDraft?: { digest: string; reusePlatformSources: boolean; removed: Array<{ fileId: string; fileVersionId: string }>; versions: Array<{ fileId: string; fileVersionId: string }> };
  platformPackageMounts?: PlatformIncludeMounts;
  projectLayers?: ProjectSourceLayers;
  candidateId: string | null; fileId: string; baseConfigRevisionId: string | null; baseDigest: string; proposedDigest: string;
  entryFile: string | null; includeSearchPaths: string[]; overlayOrder: string[];
  declaredBuildInputs: DtsBuildInputs; preprocessing?: DtsPreprocessingReceipt;
  members: Member[]; cohort: Cohort[]; continuity: ReviewedSourceContinuity | null;
  targets: SourceRevisionTarget[]; newProperties: NewProperty[]; json: MemberAdditionInput["json"] | null;
  restorations?: SourceRestoration[];
  originTransfers: Array<{ bindingId: string; oldValueId: string; sourcePinId: string; fromFileId: string; toFileId: string }>;
  catalogRelease: { id: string; digest: string } | null; proofDigest: string;
  sharedReference?: { resourceId: string; versionId: string; memberId: string; version: number; digest: string };
  sharedComposition?: Array<{resourceId:string;versionId:string;version:number;name:string;digest:string;mountPath:string;direct:boolean;
    sources:Array<{memberId:string;fileId:string;fileVersionId:string;sourceName:string}>}>;
  sharedClosure?:ReturnType<typeof closureManifest>;
  sharedConversion?:NonNullable<MemberAdditionPreview["sharedConversion"]>;
  sharedRemoval?: {resourceId:string;versionId:string;name:string;version:number};
  sharedSwitch?: { beforeReferences: Array<{id:string;resourceId:string;versionId:string;mountPath:string;direct:boolean}>;
    beforeSources: Array<{fileId:string;fileVersionId:string;referenceId:string;memberId:string;sourceName:string}>;
    beforeFiles:Array<{fileId:string;fileVersionId:string}>; beforeMembers:Member[] };
  rootEdit?: { fileId: string; baseFileVersionId: string; sourceName: string; before: string; after: string };
  pathCorrection?: { from: string; to: string; references: ReturnType<typeof retargetProjectIncludes>["references"];
    versions: Array<{ fileId: string; fileVersionId: string; baseFileVersionId: string; contentChanged: boolean }> };
  jsonCorrection?: { previousOccurrenceId: string; subjectId: string; rootPointer: string;
    previousBindings: Array<{ bindingId: string; valueId: string }>;
    values: Array<{ definitionId: string; pointer: string; value: ContractJsonValue }> };
};
export type MemberAdditionPreview = {
  includeResolutions?: import("../contracts/dtoSchemas/canonicalMemberAddition").ProjectIncludeResolution[];
  platformBaseline?: PlatformBaselineSelection;
  proofToken: string; configSetId: string; fileName: string; format: "dts" | "json";
  members: Member[]; entryFile: string | null; includeSearchPaths: string[]; overlayOrder: string[];
  sharedReference?: Proof["sharedReference"];
  sharedComposition?: Proof["sharedComposition"];
  sharedSwitch?:SharedReferenceSwitchPreview;
  sharedConversion?:import("../contracts/dtoSchemas/canonicalMemberAddition").MemberAdditionPreviewResponse["item"]["sharedConversion"];
  sharedRemoval?:Proof["sharedRemoval"];
  rootEdit?: Proof["rootEdit"];
  pathCorrection?: Proof["pathCorrection"];
  values?: NonNullable<Proof["jsonCorrection"]>["values"];
  diagnostics: Array<{ severity: "error" | "warning"; code: string; message: string; rawMessage?:string } & Partial<Omit<SharedSwitchConflict,"message">>>;
  impact: { parameterChanges: number; nodeAdditions: number; nodeRemovals: number; retainedBindings: number; sourceReplacements: number; restoredParameters?: number };
};
function conflict(message: string): never { throw new ApiError("CONFLICT", message, { reason: "configuration-addition-stale" }); }
function rootDiagnosticMessage(code: string, message: string, fileName?: string): string {
  const labels: Record<string, string> = {
    "include-cycle": "文件存在循环引用", "include-missing": "找不到引用文件", "path-escape": "引用路径超出当前配置",
    "preprocess-include-ambiguous": "引用文件匹配多个搜索目录，请使用明确的相对路径或调整构建设置",
    "label-duplicate": "节点标签重复", "target-unresolved": "找不到引用的目标节点", "dangling-reference": "找不到覆盖目标节点",
    "source-proof-limit": "配置超过精确来源校验容量", "toolchain-unavailable": "DTS 校验工具不可用，请联系管理员检查工具链",
    "version-mismatch": "DTS 校验工具版本不匹配", "compile-failed": "DTS 编译失败，请检查文件语法与引用",
    "schema-failed": "DTS 规范校验失败", "timeout": "DTS 校验超时", "overlay-order": "覆盖文件顺序无效",
    "dtc-syntax": "DTS 语法错误", "dtc-duplicate-label": "节点标签重复", "dtc-duplicate-node": "节点名称重复",
    "dtc-duplicate-property": "属性名称重复", "dtc-unit-address": "节点单元地址与 reg 属性不匹配",
    "dtc-reg-format": "reg 属性格式无效", "dtc-ranges-format": "ranges 属性格式无效", "dtc-reference": "节点引用无效"
  };
  const missing = code === "include-missing" && /^Include target "([^"]+)" referenced from "[^"]+" was not found$/u.exec(message);
  const references = missing ? [missing[1]] : code === "preprocess-include-ambiguous" ? [] : [...message.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  return `${fileName ?? "配置"}：${labels[code] ?? "DTS 校验未通过"}${references.length ? `（${references.join("、")}）` : ""}。`;
}

async function inspect(tx: Database, storage: ObjectStore, auth: AuthContext, input: MemberAdditionInput,
  snapshot: CatalogSnapshot | null, snapshots: ReadonlyMap<string, CatalogSnapshot>, preparedSources?: import("../dts/cppSources").PreparedDtsSources) {
  await lockSharedDtsiReferences(tx,auth);
  await lockOrganizationModuleRecognition(tx, parameterOrganizationId(auth));
  if (snapshot) snapshot = await loadOrganizationCatalogSnapshot(tx, parameterOrganizationId(auth), snapshot);
  const set = (await tx.query<{ pins: InitialSharedDtsiPin[]; staged: boolean }>("select initial_shared_dtsi_pins as pins,project_source_draft is not null as staged from public.dts_config_set where id=$1 and organization_id=$2 and project_id=$3 for update nowait",
    [input.configSetId, parameterOrganizationId(auth), input.projectId])).rows[0];
  if (!set) throw new ApiError("NOT_FOUND", "目标配置不存在或不属于当前项目。");
  await tx.query("select id from public.project_parameter_files where organization_id=$1 and project_id=$2 and (config_set_id=$3 or id=$4) order by id for update nowait",
    [parameterOrganizationId(auth), input.projectId, input.configSetId, input.fileId ?? null]);
  const previous = (await tx.query<{ id: string; entry_file: string | null; include_search_paths: string[]; overlay_order: string[]; declared_build_inputs: DtsBuildInputs; preprocessing:DtsPreprocessingReceipt|null; platform_version_id: string | null; project_source_layers: ProjectSourceLayers | null }>(
    `select id,entry_file,include_search_paths,overlay_order,declared_build_inputs,preprocessing,platform_version_id,project_source_layers from public.dts_config_revisions
     where organization_id=$1 and project_id=$2 and config_set_id=$3 and status=any($4::text[])
     order by revision_number desc limit 1 for update nowait`,
    [parameterOrganizationId(auth), input.projectId, input.configSetId, [...CONTINUITY_BASELINE_STATUSES]])).rows[0];
  const selectingPlatform = input.platformBaselineVersionId !== undefined;
  const projectSourceDraft = selectingPlatform && (input.projectSourceDraftDigest || set.staged)
    ? await loadReviewedProjectSourceDraft(tx, parameterOrganizationId(auth), { projectId: input.projectId, configSetId: input.configSetId }, input.projectSourceDraftDigest) : null;
  const stagedOverlay = projectSourceDraft?.members.find(file => file.role === "overlay");
  if (projectSourceDraft && stagedOverlay?.fileId !== input.fileId) conflict("产品入口与当前项目源码草稿不一致，请重新预览。");
  if (selectingPlatform && (!input.fileId || input.role !== "overlay" || input.setAsRoot || input.initializeRoot || input.json || input.pathCorrection || input.jsonCorrection || input.sharedReference || input.removeSharedReference || input.candidateId))
    throw new ApiError("VALIDATION_FAILED", "请选择平台版本和项目中的产品 overlay。");
  const versionId = input.platformBaselineVersionId ?? previous?.platform_version_id;
  const platform = versionId ? await getDtsPlatformVersion(tx, auth, versionId) : null;
  if (platform && !selectingPlatform && (input.setAsRoot || input.sharedReference || input.removeSharedReference))
    conflict("请通过平台版本变更调整底树或共享包。");
  if (input.initializeRoot && previous) conflict("当前配置已建立修订，请刷新后核对根文件。");
  if (!previous) {
    if (!selectingPlatform && (!input.setAsRoot || !input.fileId || input.role !== "base" || input.candidateId || input.json
      || input.pathCorrection || input.jsonCorrection || input.sharedReference || input.removeSharedReference)) {
      conflict("配置尚无可构建的当前来源版本，请先完成配置初始化。");
    }
    const latest = (await tx.query<{ status: string }>(`select status from public.dts_config_revisions
      where organization_id=$1 and project_id=$2 and config_set_id=$3 order by revision_number desc limit 1`,
      [parameterOrganizationId(auth), input.projectId, input.configSetId])).rows[0];
    if (latest) conflict(latest.status === "resolving" ? "当前配置已有修订正在解析，请等待解析完成。" : "当前配置已有修订，请先处理现有修订的诊断。");
  }
  // Initial composition has no predecessor. Its source identities come from the locked live files.
  const revision = previous ?? { id: null, entry_file: null, include_search_paths: ["."], overlay_order: [],
    declared_build_inputs: { includeSearchPaths: ["."], defines: {} }, preprocessing: null };
  const members = previous ? (await tx.query<StoredMember>(
    `select member.file_id as "fileId",member.file_version_id as "fileVersionId",member.source_name as "sourceName",file.format,
      member.role,member.sort_order as "sortOrder",version.checksum,version.size_bytes::float8 as "sizeBytes",version.storage_key as "storageKey",
      file.current_version_id as "currentVersionId",file.config_set_role as "currentRole",file.config_set_sort_order as "currentOrder"
     from public.dts_config_revision_members member join public.project_parameter_files file on file.id=member.file_id
       and file.organization_id=$2 and file.project_id=$3 and file.config_set_id=$4
     join public.project_parameter_file_versions version on version.id=member.file_version_id and version.file_id=file.id
     where member.config_revision_id=$1 order by member.sort_order,member.file_id`,
    [previous.id, parameterOrganizationId(auth), input.projectId, input.configSetId])).rows :
    (await tx.query<StoredMember>(`select f.id as "fileId",v.id as "fileVersionId",f.file_name as "sourceName",f.format,
      coalesce(f.config_set_role,'misc') as role, f.config_set_sort_order as "sortOrder",
      v.checksum,v.size_bytes::float8 as "sizeBytes",v.storage_key as "storageKey",
      f.current_version_id as "currentVersionId",coalesce(f.config_set_role,'misc') as "currentRole",f.config_set_sort_order as "currentOrder"
      from public.project_parameter_files f join public.project_parameter_file_versions v on v.id=f.current_version_id and v.file_id=f.id
      where f.organization_id=$1 and f.project_id=$2 and f.config_set_id=$3 order by f.config_set_sort_order,f.id`,
      [parameterOrganizationId(auth), input.projectId, input.configSetId])).rows;
  const count = (await tx.query<{ count: number }>("select count(*)::int as count from public.project_parameter_files where organization_id=$1 and project_id=$2 and config_set_id=$3",
    [parameterOrganizationId(auth), input.projectId, input.configSetId])).rows[0]?.count;
  if ((!members.length && !stagedOverlay) || members.length !== count || members.some((row) => row.currentVersionId !== row.fileVersionId
    || (row.role === "include" ? "misc" : row.role) !== row.currentRole || row.sortOrder !== row.currentOrder)) conflict("当前配置成员已变化，请重新核对配置来源。");
  if (!previous) {
    assertConfigurationCapacity(members);
    if (members.some(row => normalizeManifestLogicalPath(row.sourceName) !== row.sourceName)
      || new Set(members.map(row => row.sourceName.normalize("NFC"))).size !== members.length) {
      throw new ApiError("VALIDATION_FAILED", "当前配置存在无效或重复的来源文件路径。");
    }
    await assertLegacySourceMutationAllowed(tx, members.map(row => row.fileId), input.configSetId);
  }
  const candidate = input.candidateId ? await getParameterFileCandidateByIdForUpdate(tx, { organizationId: parameterOrganizationId(auth),
    projectId: input.projectId, candidateId: input.candidateId }) : null;
  if (candidate?.status === "failed") throw new ApiError("VALIDATION_FAILED", "候选解析失败，请按诊断修正文件后重新上传；候选及当前配置会保留。", { diagnostics: candidate.diagnostics });
  if (input.candidateId && (!candidate || candidate.status !== "ready" || candidate.fileId || candidate.sourceRevisionContext
    || !candidate.storageKey || !candidate.checksum || candidate.sizeBytes === undefined)) conflict("请选择尚未激活、未绑定文件的上传候选；候选会保留以便修正。");
  const existing = input.fileId ? (await tx.query<{ id: string; fileName: string; format: "dts" | "json"; configSetId: string | null;
    fileVersionId: string; storageKey: string; checksum: string; sizeBytes: number }>(
    `select file.id,file.file_name as "fileName",file.format,file.config_set_id as "configSetId",version.id as "fileVersionId",
      version.storage_key as "storageKey",version.checksum,version.size_bytes::float8 as "sizeBytes"
     from public.project_parameter_files file join public.project_parameter_file_versions version on version.id=file.current_version_id and version.file_id=file.id
     where file.id=$1 and file.organization_id=$2 and file.project_id=$3`, [input.fileId, parameterOrganizationId(auth), input.projectId])).rows[0] : null;
  if (input.fileId && !existing && !stagedOverlay) throw new ApiError("NOT_FOUND", "待加入的项目文件或当前版本不存在。");
  const moving = input.pathCorrection === undefined ? undefined : members.find(row => row.fileId === input.fileId);
  if (input.pathCorrection !== undefined && !moving) throw new ApiError("NOT_FOUND", "项目文件不属于当前配置。");
  const correctingJson = input.jsonCorrection ? members.find(row => row.fileId === input.fileId && row.format === "json") : undefined;
  if (input.jsonCorrection && !correctingJson) throw new ApiError("NOT_FOUND", "项目 JSON 文件不属于当前配置。");
  const adjusting = moving ?? correctingJson;
  if (existing) await assertProjectSourceWritable(tx, existing.id);
  if (moving) {
    const path = input.pathCorrection!;
    const location = { sourceName: path, severity: "error" };
    const normalized = path.normalize("NFC");
    const privateLayers = previous?.project_source_layers;
    const currentNames = privateLayers ? [...Object.keys(privateLayers.files), ...members.filter(row => row.format === "json").map(row => row.sourceName)]
      : members.map(row => row.sourceName);
    if (currentNames.some(name => {
      const current = name.normalize("NFC");
      return current === normalized || current.startsWith(`${normalized}/`) || normalized.startsWith(`${current}/`);
    })) {
      const message = "目标路径已存在，请选择其他路径。";
      throw new ApiError("CONFLICT", message, { diagnostics: [{ ...location, code: "source-file-name-conflict", message }] });
    }
    if (normalizeManifestLogicalPath(path) !== path || /[\\:"<>?#]/u.test(path)
      || posixPath.extname(path).toLowerCase() !== posixPath.extname(moving.sourceName).toLowerCase()
      || !/\.(dts|dtsi|json)$/iu.test(path)) {
      throw new ApiError("VALIDATION_FAILED", "请输入规范的项目相对路径并保留原扩展名。", { diagnostics: [{ ...location, code: "source-path-invalid", message: "路径或扩展名无效。" }] });
    }
  }
  const currentReferences=(await tx.query<{id:string;resourceId:string;versionId:string;mountPath:string;direct:boolean}>(
    `select id,resource_id as "resourceId",revision_id as "versionId",mount_path as "mountPath",is_direct as direct
     from public.project_shared_dtsi_references where organization_id=$1 and project_id=$2 and config_set_id=$3 order by created_at,id`,
    [parameterOrganizationId(auth),input.projectId,input.configSetId])).rows;
  const replacing=input.sharedReference?.replaceVersionId;
  const removing=input.removeSharedReference;
  if(removing&&(input.role!=="misc"||input.setAsRoot||input.json))throw new ApiError("VALIDATION_FAILED","移除共享引用不能同时更换根文件、用途或 JSON 登记。");
  const recovering=Boolean(input.sharedReference&&(await tx.query(`select 1 from public.project_parameter_files file
    join public.dts_config_revision_members member on member.file_id=file.id
    join public.dts_config_revisions revision on revision.id=member.config_revision_id
    where file.organization_id=$1 and file.project_id=$2 and file.config_set_id is null and revision.config_set_id=$3
      and member.shared_reference->>'resourceId'=$4 limit 1`,[parameterOrganizationId(auth),input.projectId,input.configSetId,input.sharedReference.resourceId])).rowCount);
  const recomposing=Boolean(replacing||removing||recovering||selectingPlatform && previous);
  const replaced=currentReferences.find(row=>row.resourceId===(removing??input.sharedReference)?.resourceId);
  if(removing&&(!replaced||replaced.versionId!==removing.versionId))conflict("当前固定引用已变化，请重新核对配置组成后预览。");
  if(removing&&!replaced?.direct)
    throw new ApiError("CONFLICT","此引用是必要的间接依赖；请先处理直接引用，再重新预览。",{reason:"shared-removal-dependency"});
  if(replacing && (!replaced?.direct || replaced.versionId!==replacing || replacing===input.sharedReference?.versionId
    || input.sharedReference?.mountPath!==undefined && input.sharedReference.mountPath!==replaced.mountPath)) conflict("当前固定引用已变化；请选择直接引用的另一版本并重新预览。");
  const beforeSources=recomposing?(await tx.query<{fileId:string;fileVersionId:string;referenceId:string;memberId:string;sourceName:string}>(
    `select snapshot.file_id as "fileId",snapshot.file_version_id as "fileVersionId",snapshot.reference_id as "referenceId",
      snapshot.member_id as "memberId",case when ref.mount_path='' then member.source_name else ref.mount_path||'/'||member.source_name end as "sourceName" from public.project_shared_dtsi_snapshots snapshot
      join public.project_shared_dtsi_references ref on ref.id=snapshot.reference_id
      join public.shared_dtsi_revision_members member on member.revision_id=snapshot.revision_id and member.member_id=snapshot.member_id
      join public.project_parameter_files pf on pf.id=snapshot.file_id where ref.config_set_id=$1 order by pf.id`,[input.configSetId])).rows:[];
  for (const source of beforeSources) source.sourceName = members.find(member => member.fileId === source.fileId)!.sourceName;
  const pins=selectingPlatform ? platform!.pins : removing?currentReferences.filter(row=>row.direct&&row.resourceId!==removing.resourceId).map(({resourceId,versionId,mountPath})=>({resourceId,versionId,mountPath})):input.sharedReference ? [{resourceId:input.sharedReference.resourceId,versionId:input.sharedReference.versionId,mountPath:replaced?.mountPath??input.sharedReference.mountPath??""},
    ...(recomposing?currentReferences.filter(row=>row.direct&&row.resourceId!==input.sharedReference!.resourceId).map(({resourceId,versionId,mountPath})=>({resourceId,versionId,mountPath})):[])] : previous ? [] : set.pins;
  const initialShared = !previous && pins.length > 0;
  reportDtsStage("prepare", { resources: pins.length });
  const sharedResources=await loadSharedDtsiClosure(tx,auth,pins,undefined,{platformLayers:selectingPlatform});
  await assertSharedDtsiNewReferences(tx,auth,sharedResources,currentReferences);
  const previousPlatform = previous?.platform_version_id ? previous.platform_version_id === platform?.id ? platform : await getDtsPlatformVersion(tx,auth,previous.platform_version_id) : null;
  const priorMounts = await loadDtsPlatformMounts(tx, parameterOrganizationId(auth), previousPlatform?.id, previous?.id);
  let platformPackageMounts = priorMounts;
  const currentPins = previousPlatform?.pins ?? currentReferences.map(({resourceId, versionId, mountPath}) => ({resourceId, versionId, mountPath}));
  const currentResources = await loadSharedDtsiClosure(tx,auth,currentPins,undefined,{platformLayers:!!previous?.project_source_layers});
  const completeResources = recomposing ? sharedResources : [...currentResources,
    ...sharedResources.filter(resource => !currentResources.some(existing => existing.resourceId === resource.resourceId))];
  const layered = platform && (selectingPlatform || previous?.project_source_layers)
    ? platformSourceLayout(completeResources, platform.pins) : undefined;
  const packageSources = new Map<string, PackageMemberSource>();
  if (layered) for (const resource of completeResources) for (const member of resource.item.members) {
    packageSources.set(layered.names.get(resource.versionId)!.get(member.id)!, {
      logicalName: mountedSharedPath(resource.mountPath, member.sourceName), resourceName: resource.name, resourceVersion: resource.version,
      resourceId: resource.resourceId, versionId: resource.versionId, memberId: member.id,
    });
  }
  if (completeResources.length > sharedDtsiMaxClosureResources) throw new ApiError("VALIDATION_FAILED",
    `项目配置共引用 ${completeResources.length} 个共享资源，超过 ${sharedDtsiMaxClosureResources} 个资源的上限。`, { reason: "shared-dependency-conflict" });
  const converting=input.sharedReference?.convertPrivate;
  if(converting && (converting.configRevisionId!==revision.id || replacing || removing || input.setAsRoot || input.json))conflict("转换来源或当前修订已变化，请重新预览。");
  const conversion=converting?await provePrivateSharedConversion(tx,storage,auth,{...converting,projectId:input.projectId,configSetId:input.configSetId},sharedResources):null;
  if(removing&&sharedResources.some(resource=>resource.resourceId===removing.resourceId))
    throw new ApiError("CONFLICT","其他直接引用仍依赖此资源；请先移除或变更这些直接引用。",{reason:"shared-removal-dependency"});
  const retainedSources=recomposing?(await tx.query<{fileId:string;fileVersionId:string;resourceId:string;memberId:string}>(
    `select distinct file.id as "fileId",file.current_version_id as "fileVersionId",member.shared_reference->>'resourceId' as "resourceId",
       member.shared_reference->>'memberId' as "memberId" from public.project_parameter_files file
     join public.dts_config_revision_members member on member.file_id=file.id and member.shared_reference is not null
     join public.dts_config_revisions revision on revision.id=member.config_revision_id
     where file.organization_id=$1 and file.project_id=$2 and file.config_set_id is null and revision.config_set_id=$3`,
    [parameterOrganizationId(auth),input.projectId,input.configSetId])).rows:[];
  if(retainedSources.length)await tx.query("select id from public.project_parameter_files where id=any($1::text[]) order by id for update nowait",[retainedSources.map(row=>row.fileId)]);
  for(const retained of retainedSources)if(retainedSources.some(other=>other.resourceId===retained.resourceId&&other.memberId===retained.memberId&&other.fileId!==retained.fileId))
    conflict("同一共享成员存在多个历史项目文件锚点，请先完成身份核对。");
  const shared=sharedResources[0]?.item??null;
  const additionSortOrder=shared?Math.max(0,...members.filter(member=>!beforeSources.some(source=>source.fileId===member.fileId)).map(member=>member.sortOrder),
    ...projectSourceDraft?.members.map(member => member.sortOrder) ?? [])+1:input.sortOrder;
  if(shared && !initialShared && !selectingPlatform && (input.role!=="misc" || input.setAsRoot || input.json))throw new ApiError("VALIDATION_FAILED","共享资源以 include 用途加入完整配置。");
  const reused=new Set<string>();
  for(const resource of sharedResources) {
    const current=(await tx.query<{versionId:string;mountPath:string}>("select revision_id as \"versionId\",mount_path as \"mountPath\" from public.project_shared_dtsi_references where config_set_id=$1 and resource_id=$2",[input.configSetId,resource.resourceId])).rows[0];
    if(!current)continue;
    if(recomposing)continue;
    if(resource.direct || current.versionId!==resource.versionId || current.mountPath!==resource.mountPath)
      conflict(`${resource.name}：此配置已引用该资源，请通过引用版本变更处理重复版本或挂载。`);
    reused.add(resource.resourceId);
  }
  const sharedTargets=sharedResources.filter(resource=>!reused.has(resource.resourceId)).flatMap(resource=>resource.item.members.map(member=>({
    fileId:conversion?.files.find(source=>source.memberId===member.id&&source.resourceId===resource.resourceId)?.fileId
      ??beforeSources.find(source=>source.memberId===member.id&&currentReferences.find(ref=>ref.id===source.referenceId)?.resourceId===resource.resourceId)?.fileId
      ??retainedSources.find(source=>source.memberId===member.id&&source.resourceId===resource.resourceId)?.fileId??`shared_${sourceRevisionDigest([input.configSetId,resource.versionId,member.id])}`,
    fileVersionId:conversion?.files.find(source=>source.memberId===member.id&&source.resourceId===resource.resourceId)?.fileVersionId
      ?? `shared_version_${sourceRevisionDigest(selectingPlatform
        ? [input.configSetId, revision.id, resource.resourceId, resource.versionId, member.id]
        : [input.configSetId, resource.versionId, member.id])}`,
    sourceName:layered?.names.get(resource.versionId)?.get(member.id) ?? mountedSharedPath(resource.mountPath,member.sourceName),format:"dts" as const,storageKey:"",checksum:member.checksum,sizeBytes:member.sizeBytes,
    content:member.content,memberId:member.id,resourceId:resource.resourceId
  })));
  const storageName = (source: typeof sharedTargets[number]) => configurationSourceFileName(input.configSetId, layered
    ? platformMemberSourceName(source.memberId,source.resourceId,source.sourceName) : source.sourceName);
  const reusePlatformSources = Boolean(projectSourceDraft && previous?.project_source_layers && previous.platform_version_id === platform?.id);
  const priorById = new Map(members.map(member => [member.fileId, member]));
  if (reusePlatformSources) {
    const frozen = new Map(beforeSources.map(source => [source.fileId, source]));
    if (sharedTargets.length !== frozen.size) conflict("平台固定的共享成员清单与当前修订不一致，请核对后重新预览。");
    for (const source of sharedTargets) {
      const old = priorById.get(source.fileId), origin = frozen.get(source.fileId);
      if (!old || !origin || old.sourceName !== source.sourceName || origin.memberId !== source.memberId ||
        old.fileVersionId !== origin.fileVersionId || old.checksum !== source.checksum || old.sizeBytes !== source.sizeBytes) {
        conflict("共享成员的版本或路径已变化，请重新核对平台来源。");
      }
      source.fileVersionId = old.fileVersionId;
    }
  }
  const physicalCollisions=sharedTargets.length ? (await tx.query<{id:string;fileName:string}>(`select id,file_name as "fileName" from public.project_parameter_files
    where organization_id=$1 and project_id=$2 and file_name=any($3::text[])`,[parameterOrganizationId(auth),input.projectId,sharedTargets.map(storageName)])).rows:[];
  for(const collision of physicalCollisions)if(!sharedTargets.some(target=>target.fileId===collision.id && storageName(target)===collision.fileName))
    conflict("共享源码的目标位置已有文件，请调整挂载目录后重试；当前配置未改变。");
  if (selectingPlatform) {
    if (!stagedOverlay && (existing?.configSetId !== input.configSetId || existing.format !== "dts" || !members.some(row => row.fileId === existing.id)))
      throw new ApiError("VALIDATION_FAILED", "产品 overlay 必须是当前项目配置中的 DTS 文件。");
  } else if (input.setAsRoot) {
    if (input.candidateId || input.json || input.role !== "base" || existing?.format !== "dts"
      || existing.configSetId !== input.configSetId || !members.some((row) => row.fileId === existing.id && row.sourceName !== revision.entry_file)) {
      throw new ApiError("VALIDATION_FAILED", "请选择当前配置中尚未作为根文件的 DTS 文件。");
    }
  } else if (existing?.configSetId && !adjusting) conflict("该文件已属于一个配置，请先从原配置移除后再加入。");
  const target = (stagedOverlay ? { ...stagedOverlay, storageKey: "" } : adjusting) ?? (removing ? members.find(member=>member.sourceName===revision.entry_file&&member.role==="base"&&member.format==="dts")??null : candidate ? { fileId: `member_${candidate.id}`, fileVersionId: candidate.id, sourceName: candidate.fileName,
    format: candidate.format, storageKey: candidate.storageKey!, checksum: candidate.checksum!, sizeBytes: candidate.sizeBytes! }
    : existing ? { fileId: existing.id, fileVersionId: existing.fileVersionId,
      sourceName: input.setAsRoot || selectingPlatform ? members.find((row) => row.fileId === existing.id)!.sourceName : existing.fileName,
      format: existing.format, storageKey: existing.storageKey, checksum: existing.checksum, sizeBytes: existing.sizeBytes }
    : (converting?sharedTargets.find(member=>member.fileId===converting.fileId):sharedTargets[0])??null);
  if (!target || !["dts", "json"].includes(target.format)) throw new ApiError("VALIDATION_FAILED", "请选择 DTS/JSON 候选或已有文件。");
  const retainedMembers: Member[]=members.filter(member=>!beforeSources.some(source=>source.fileId===member.fileId) && !projectSourceDraft?.baseFileIds.has(member.fileId));
  if (projectSourceDraft) retainedMembers.push(...projectSourceDraft.members);
  if (normalizeManifestLogicalPath(target.sourceName) !== target.sourceName || !conversion && retainedMembers.some((row) => row.sourceName === target.sourceName && (!(adjusting||input.setAsRoot||removing||selectingPlatform) || row.fileId !== target.fileId))) {
    conflict("文件来源名称不合法或与已有成员重名，请使用不同文件名重新上传。");
  }
  if(sharedTargets.length && !conversion) {
    const names=new Set(retainedMembers.filter(row => !layered || row.format !== "dts").map(member=>member.sourceName.normalize("NFC")));
    for(const member of sharedTargets) {
      if(normalizeManifestLogicalPath(member.sourceName)!==member.sourceName || names.has(member.sourceName.normalize("NFC")))conflict(`${member.sourceName}：共享挂载路径与配置成员重复。`);
      names.add(member.sourceName.normalize("NFC"));
    }
    if(additionSortOrder+sharedTargets.length-1>100000)throw new ApiError("VALIDATION_FAILED","完整依赖的成员列表顺序超过 100000，请先整理成员顺序。");
  }
  if (platform && !selectingPlatform && !adjusting && (input.role === "base" || input.role === "overlay"))
    conflict("平台配置已固定 config.dts 和一个产品 overlay。请以其他用途加入文件，再通过平台选择更换产品 overlay。");
  if (target.format === "json" && input.role === "overlay") throw new ApiError("VALIDATION_FAILED", "JSON 文件不能作为 DTS 覆盖层。");
  if (target.format !== "json" && input.json) throw new ApiError("VALIDATION_FAILED", "只有 JSON 文件可指定配置规范及字段映射。");
  let afterMembers: Member[] = [...retainedMembers.map(({ fileId, fileVersionId, sourceName, format, role, sortOrder, checksum, sizeBytes }) =>
    ({ fileId, fileVersionId, sourceName, format, role, sortOrder, checksum, sizeBytes })),
  ...((!input.setAsRoot && !adjusting || initialShared) ? (removing||shared||selectingPlatform?sharedTargets:[target]).map((row,index)=>({ fileId: row.fileId, fileVersionId: row.fileVersionId, sourceName: row.sourceName, format: row.format,
    role: shared ? "include" : input.role, sortOrder: reusePlatformSources ? priorById.get(row.fileId)!.sortOrder : additionSortOrder+index,
    checksum: row.checksum, sizeBytes: row.sizeBytes })) : [])].sort((a, b) => a.sortOrder - b.sortOrder || a.fileId.localeCompare(b.fileId));
  if(conversion)afterMembers=members.map(({fileId,fileVersionId,sourceName,format,role,sortOrder,checksum,sizeBytes})=>({fileId,fileVersionId,sourceName,format,role,sortOrder,checksum,sizeBytes}));
  let platformBaseline: PlatformBaselineSelection | undefined;
  if (selectingPlatform && platform) {
    const configFileId = `platform_config_${sourceRevisionDigest(input.configSetId)}`;
    if (afterMembers.some(member => member.sourceName === "config.dts" && member.fileId !== configFileId && (!layered || member.format !== "dts" || sharedTargets.some(source => source.fileId === member.fileId))))
      conflict("平台入口 config.dts 与现有项目或共享成员同名，请先调整来源路径。");
    const samePlatform = previous?.platform_version_id === platform.id;
    const currentRoot = members.find(member => member.fileId === configFileId && member.sourceName === "config.dts" && member.role === "base");
    if (samePlatform && !currentRoot) conflict("当前配置缺少已固定的平台入口，请核对来源。");
    if (!projectSourceDraft && samePlatform && previous.overlay_order.length === 1 && previous.overlay_order[0] === target.sourceName)
      conflict("当前配置已使用选定的平台版本和产品 overlay。");
    const configFileVersionId = samePlatform ? currentRoot!.fileVersionId
      : `platform_version_${sourceRevisionDigest([input.configSetId, platform.id, revision.id])}`;
    platformBaseline = { versionId:platform.id, name:platform.name, version:platform.version, previousVersionId:previous?.platform_version_id ?? null,
      configFileId, configFileVersionId, overlayFileId:target.fileId, overlayFileVersionId:target.fileVersionId,
      ...(!previous && set.pins.length > 0 && !sameSourceRevision(set.pins, platform.pins) ? { replacedInitialPins: set.pins } : {}) };
    afterMembers = afterMembers.filter(member => member.fileId !== configFileId).map(member => {
      if (member.fileId === target.fileId) return { ...member, role:"overlay" };
      return member.format === "dts" && (member.role === "base" || member.role === "overlay") ? { ...member, role:"include" } : member;
    });
    afterMembers.unshift({ fileId:configFileId, fileVersionId:configFileVersionId, sourceName:"config.dts", format:"dts", role:"base",
      sortOrder:0, sizeBytes:Buffer.byteLength(platform.configSource), checksum:`sha256:${sourceRevisionDigest(Buffer.from(platform.configSource))}` });
  }
  let projectLayers = previous?.project_source_layers;
  if (layered && platform) {
    const oldPackageMembers = previous && !selectingPlatform ? (await tx.query<{ id: string }>(
      "select file_id as id from public.dts_config_revision_members where config_revision_id=$1 and shared_reference is not null", [previous.id])).rows : [];
    const packageIds = new Set([...oldPackageMembers.map(row => row.id), ...sharedTargets.map(member => member.fileId)]);
    const stagedIds = new Set(projectSourceDraft?.members.map(row => row.fileId));
    if (moving?.format === "dts") {
      afterMembers = afterMembers.map(row => row.fileId === moving.fileId ? {...row, sourceName:input.pathCorrection!} : row);
      stagedIds.add(moving.fileId);
    }
    const composition = projectSourceLayout(afterMembers, packageIds, layered.mounts, platform.projectProvidedPaths ?? [],
      projectSourceDraft?.requiredPrivatePaths ?? projectLayers?.requiredPrivatePaths ?? [], projectLayers, stagedIds);
    afterMembers = composition.members;
    projectLayers = composition.layers;
    platformPackageMounts = withProjectLayers(layered.mounts, projectLayers);
  }
  // Replacement/removal may shrink the root, and moving a file can shorten several include paths.
  // Their final byte count is checked again after the exact edits.
  const fixedBytes = moving ? 0 : afterMembers.reduce((sum, member) =>
    sum + (recomposing && member.sourceName === revision.entry_file ? 0 : member.sizeBytes), 0);
  if (afterMembers.length > dtsSourceCapacity.maxFiles || fixedBytes > dtsSourceCapacity.maxTotalBytes) assertConfigurationCapacity(afterMembers);
  if (!storage.getBounded) throw new ApiError("INTERNAL_ERROR", "Bounded source storage is required.");
  const contents = new Map<string, string>(), beforeContents=new Map<string,string>();
  for (const member of [...members, ...(shared?sharedTargets:stagedOverlay?[]:[target])]) {
    let bytes: Buffer;
    try { bytes = "content" in member ? Buffer.from(member.content as string) : await storage.getBounded(member.storageKey, MAX_PARAMETER_SOURCE_BYTES); }
    catch { conflict(`来源文件 ${member.sourceName} 不可读取，请恢复文件后重新预览；当前配置未改变。`); }
    if (bytes.length !== member.sizeBytes || sourceRevisionDigest(bytes) !== member.checksum.replace(/^sha256:/, "")) conflict("来源文件校验失败，未改变当前配置。");
    let text: string;
    try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
    catch { throw new ApiError("VALIDATION_FAILED", "来源文件必须为有效 UTF-8 文本，请重新上传。"); }
    if (member.format === "json") parseJsonSource(text);
    contents.set(member.fileId, text);
    if(!("content" in member))beforeContents.set(member.fileId,text);
  }
  for (const member of projectSourceDraft?.members ?? []) contents.set(member.fileId, member.content);
  if (platformBaseline) {
    contents.set(platformBaseline.configFileId, platform!.configSource);
    const product = contents.get(target.fileId)!;
    if (!isPluginOverlay(product))
      throw new ApiError("VALIDATION_FAILED", "选中的产品 overlay 需要声明 /plugin/;。");
  }
  let rootEdit: Proof["rootEdit"];
  let rootInsertion:{fileId:string;spans:{start:number;end:number}[]}|undefined;
  if ((shared||removing) && !conversion && !initialShared && !platform) {
    const root = members.find(member => member.sourceName === revision.entry_file && member.role === "base" && member.format === "dts");
    if (!root) throw new ApiError("VALIDATION_FAILED", "请先提供真实项目根文件并解析配置，再添加共享引用。");
    await assertProjectSourceWritable(tx, root.fileId);
    const before = contents.get(root.fileId)!;
    let rootSource=before;
    const retainedIncludes=new Set<string>();
    if(recomposing) {
      const existingFiles=new Map(members.map(member=>[member.sourceName,{content:beforeContents.get(member.fileId)!,fileVersionId:member.fileVersionId}]));
      const oldNames=new Set(beforeSources.map(source=>source.sourceName));
      const oldTokens=lexDts(before), edits:Array<{start:number;end:number;text:string}>=[];
      if(revision.preprocessing)for(const edge of inspectDtsCppIncludes({entryFile:root.sourceName,includeSearchPaths:revision.include_search_paths,
        overlayOrder:revision.overlay_order,preprocessing:revision.preprocessing,
        files:new Map(members.filter(member=>member.format==="dts").map(member=>[member.sourceName,existingFiles.get(member.sourceName)!]))})) {
        if(edge.sourceName!==root.sourceName||!oldNames.has(edge.target))continue;
        const lines=before.split("\n"),offset=lines.slice(0,edge.line-1).reduce((size,line)=>size+line.length+1,0)+edge.column-1;
        if(before[offset]!=="#")continue;
        const original=beforeSources.find(source=>source.sourceName===edge.target)!;
        const resourceId=currentReferences.find(reference=>reference.id===original.referenceId)!.resourceId;
        const next=sharedTargets.find(target=>target.resourceId===resourceId&&target.memberId===original.memberId);
        if(next)retainedIncludes.add(next.sourceName);
        if(next?.sourceName===edge.target)continue;
        const marker=oldTokens.findIndex(token=>token.span.start===offset),prefix=oldTokens[marker];
        const argument=oldTokens[marker+(prefix?.value==="#include"?1:prefix?.value==="#"&&oldTokens[marker+1]?.value==="include"?2:0)];
        const lineEnd=offset+lines[edge.line-1]!.length-edge.column+1;
        if(argument?.kind!=="string"||argument.span.end>lineEnd) {
          const message=`${root.sourceName}:${edge.line}:${edge.column}：此 CPP include 需更换入口路径，但原始指令不是可精确改写的单行带引号形式；请在目标版本保留兼容入口后重新预览。`;
          throw new ApiError("CONFLICT",message,{reason:"shared-cpp-include-retarget",diagnostics:[{severity:"error",code:"shared-cpp-include-retarget",message}]});
        }
        edits.push(next?{...argument.span,text:JSON.stringify(posixPath.relative(posixPath.dirname(root.sourceName),next.sourceName))}
          :{start:offset,end:argument.span.end,text:""});
      }
      for(let at=0;at<oldTokens.length;at++) if(oldTokens[at]?.value==="/include/"&&oldTokens[at+1]?.kind==="string") {
        const found=resolveIncludeTarget(root.sourceName,oldTokens[at+1]!.value.slice(1,-1),revision.include_search_paths,existingFiles);
        if(!found.ok||!oldNames.has(found.fileName))continue;
        const original=beforeSources.find(source=>source.sourceName===found.fileName)!;
        const resourceId=currentReferences.find(reference=>reference.id===original.referenceId)!.resourceId;
        const next=sharedTargets.find(target=>target.resourceId===resourceId&&target.memberId===original.memberId);
        if(next) {
          retainedIncludes.add(next.sourceName);
          if(next.sourceName!==found.fileName)edits.push({...oldTokens[at+1]!.span,text:JSON.stringify(posixPath.relative(posixPath.dirname(root.sourceName),next.sourceName))});
        } else edits.push({start:oldTokens[at]!.span.start,end:oldTokens[at+1]!.span.end,text:""});
      }
      for(const edit of edits.sort((a,b)=>b.start-a.start))rootSource=rootSource.slice(0,edit.start)+edit.text+rootSource.slice(edit.end);
    }
    const tokens = lexDts(rootSource), directive = tokens.findIndex(token => token.value === "/dts-v1/");
    if (directive < 0 || tokens[directive + 1]?.value !== ";") throw new ApiError("VALIDATION_FAILED", "项目根文件需要明确的 /dts-v1/; 声明，未修改配置。");
    const included=new Set(sharedResources.flatMap(resource=>resource.item.manifest.includeGraph.map(edge=>mountedSharedPath(resource.mountPath,edge.target))));
    const roots=[...sharedResources].reverse().flatMap(resource=>sharedTargets.filter(member=>member.resourceId===resource.resourceId && /\.dtsi?$/u.test(member.sourceName) && !included.has(member.sourceName)));
    const includes=roots.filter(member=>!retainedIncludes.has(member.sourceName)).map(member=>`/include/ ${JSON.stringify(posixPath.relative(posixPath.dirname(root.sourceName),member.sourceName))}`).join("\n");
    const existingSharedNames=new Set((await tx.query<{sourceName:string}>(`select source_name as "sourceName" from public.dts_config_revision_members
      where config_revision_id=$1 and shared_reference is not null`,[revision.id])).rows.map(member=>member.sourceName));
    const existingFiles=new Map(members.map(member=>[member.sourceName,{content:contents.get(member.fileId)!,fileVersionId:member.fileVersionId}]));
    let offset = tokens[directive + 1]!.span.end;
    for(let at=directive+2;tokens[at]?.value==="/include/" && tokens[at+1]?.kind==="string";at+=2) {
      const current=resolveIncludeTarget(root.sourceName,tokens[at+1]!.value.slice(1,-1),revision.include_search_paths,existingFiles);
      if(!current.ok || !existingSharedNames.has(current.fileName))break;
      offset=tokens[at+1]!.span.end;
    }
    const after = includes?`${rootSource.slice(0, offset)}\n${includes}\n${rootSource.slice(offset)}`:rootSource;
    if (Buffer.byteLength(after) > MAX_PARAMETER_SOURCE_BYTES) throw new ApiError("VALIDATION_FAILED", "项目根文件加入引用后超过源码容量。");
    rootEdit = { fileId: root.fileId, baseFileVersionId: root.fileVersionId, sourceName: root.sourceName, before, after };
    if(!recomposing&&includes)rootInsertion={fileId:root.fileId,spans:[{start:offset,end:offset+after.length-before.length}]};
    contents.set(root.fileId, after);
    afterMembers = afterMembers.map(member => member.fileId === root.fileId ? { ...member,
      fileVersionId: `shared_root_${sourceRevisionDigest([root.fileVersionId, shared?.id??removing])}`, checksum: `sha256:${sourceRevisionDigest(Buffer.from(after))}`, sizeBytes: Buffer.byteLength(after) } : member);
  }
  if (input.setAsRoot && !previous) {
    afterMembers = afterMembers.map(row => {
      if (row.fileId === target.fileId) return { ...row, role: "base", sortOrder: 0 };
      if (row.format === "dts" && row.role === "base") return { ...row, role: "overlay" };
      return row;
    }).sort((left, right) => left.sortOrder - right.sortOrder || left.sourceName.localeCompare(right.sourceName));
  } else if (input.setAsRoot) {
    const oldRoot = afterMembers.find((row) => row.format === "dts" && row.role === "base" && row.sourceName === revision.entry_file);
    if (!oldRoot || afterMembers.filter((row) => row.format === "dts" && row.role === "base").length !== 1) conflict("当前配置缺少唯一有效根文件，请重新核对来源。");
    const overlays = [oldRoot.sourceName, ...[...new Set([...revision.overlay_order,
      ...afterMembers.filter((row) => row.format === "dts" && row.role === "overlay").map((row) => row.sourceName)])]
      .filter((name) => name !== target.sourceName && name !== oldRoot.sourceName)];
    afterMembers = afterMembers.map((row) => row.fileId === target.fileId ? { ...row, role: "base", sortOrder: 0 }
      : overlays.includes(row.sourceName) && row.format === "dts" ? { ...row, role: "overlay", sortOrder: overlays.indexOf(row.sourceName) + 1 } : row)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.fileId.localeCompare(b.fileId));
  }
  const previousEntry = platform ? "config.dts" : input.setAsRoot ? target.sourceName : revision.entry_file ?? afterMembers.find((row) => row.format === "dts" && row.role === "base")?.sourceName ?? null;
  const declaredBuildInputs = platform?.buildInputs ?? revision.declared_build_inputs;
  const effectiveInputs = composeDtsBuildInputs(declaredBuildInputs, completeResources);
  const includeSearchPaths = afterMembers.some(member => member.format === "dts")
    ? normalizeIncludeSearchPaths(effectiveInputs.includeSearchPaths)
    : effectiveInputs.includeSearchPaths;
  if (!Array.isArray(includeSearchPaths)) {
    throw new ApiError("VALIDATION_FAILED", includeSearchPaths.message, { reason: includeSearchPaths.code });
  }
  const { defines } = effectiveInputs;
  const overlayNames = afterMembers
    .filter(row => row.format === "dts" && (previous ? row.role === "overlay" : OVERLAY_ROLES.has(row.role as ConfigSetRole)))
    .map(row => row.sourceName);
  if (!previous && !platform && input.setAsRoot && isPluginOverlay(contents.get(target.fileId)!)) {
    const files = new Map(afterMembers.filter(member => member.format === "dts").map(member => [member.sourceName, {
      content:contents.get(member.fileId)!, fileVersionId:member.fileVersionId
    }]));
    const authored = await resolveDtsConfigSetAsync({entryFile:target.sourceName, includeSearchPaths, defines, overlayOrder:[], files});
    const external = authored.diagnostics.filter(row => row.code === "dangling-reference" || row.code === "target-unresolved");
    if (external.length) throw new ApiError("VALIDATION_FAILED", "产品 overlay 待关联平台基线。请选择提供这些节点的已发布平台版本，再检查并预览。", {
      reason:"platform-baseline-required", diagnostics:external.map(row => ({...row, sourceName:row.fileName, severity:"error"}))
    });
  }
  if (initialShared && !platform) {
    const files = new Map(afterMembers.filter(member => member.format === "dts").map(member => [member.sourceName, {
      content: contents.get(member.fileId)!, fileVersionId: member.fileVersionId
    }]));
    const sharedEntries = dependencyFirstSharedResources(sharedResources, pins).flatMap(resource => sharedTargets
      .filter(member => member.resourceId === resource.resourceId && /\.dtsi?$/iu.test(member.sourceName)).map(member => member.sourceName));
    const source = { entryFile: target.sourceName, includeSearchPaths, defines, overlayOrder: [...overlayNames, ...sharedEntries], files };
    const entries = new Set(initialDtsOverlayOrder(source));
    const missing = sharedEntries.filter(name => entries.has(name));
    if (missing.length && isPluginOverlay(contents.get(target.fileId)!)) {
      throw new ApiError("VALIDATION_FAILED", "产品 overlay 待关联平台基线。请选择声明包引用顺序的已发布平台版本。", {
        reason:"platform-baseline-required", diagnostics:[{sourceName:target.sourceName,severity:"error",code:"platform-baseline-required",
          message:"产品 overlay 未显式包含这些固定成员，平台 config.dts 应声明实际入口。"}]
      });
    }
    if (missing.length) {
      const before = contents.get(target.fileId)!;
      const { after, spans } = insertInitialSharedIncludes(source, sharedEntries, missing);
      if (Buffer.byteLength(after) > MAX_PARAMETER_SOURCE_BYTES) throw new ApiError("VALIDATION_FAILED", "项目根文件加入引用后超过源码容量。");
      rootEdit = { fileId: target.fileId, baseFileVersionId: target.fileVersionId, sourceName: target.sourceName, before, after };
      rootInsertion = { fileId: target.fileId, spans };
      contents.set(target.fileId, after);
      afterMembers = afterMembers.map(member => member.fileId === target.fileId ? { ...member,
        fileVersionId: `shared_root_${sourceRevisionDigest([member.fileVersionId, after])}`, checksum: `sha256:${sourceRevisionDigest(Buffer.from(after))}`,
        sizeBytes: Buffer.byteLength(after) } : member);
    }
  }
  const previousOverlays = selectingPlatform ? [afterMembers.find(member => member.fileId === target.fileId)!.sourceName] : platform || adjusting ? revision.overlay_order
    : input.setAsRoot ? overlayNames : [...revision.overlay_order,...overlayNames.filter(name=>!revision.overlay_order.includes(name))];
  let pathCorrection: Proof["pathCorrection"];
  if (moving) {
    const from = moving.sourceName, to = projectLayers && moving.format === "dts" ? afterMembers.find(member => member.fileId === moving.fileId)!.sourceName : input.pathCorrection!;
    const files = new Map(members.filter(row => row.format === "dts").map(row => [row.sourceName, {
      content: contents.get(row.fileId)!, fileVersionId: row.fileVersionId
    }]));
    let retargeted: ReturnType<typeof retargetProjectIncludes> | undefined;
    if (moving.format === "dts" && previousEntry) {
      const sharedNames = projectLayers ? new Set(packageSources.keys()) : new Set(currentResources.flatMap(resource => resource.item.members.map(member => mountedSharedPath(resource.mountPath, member.sourceName))));
      if (platform) sharedNames.add("config.dts");
      try {
        retargeted = retargetProjectIncludes({ entryFile: previousEntry, overlayOrder: previousOverlays, includeSearchPaths, defines, files, platformPackageMounts: priorMounts }, from, to, sharedNames, platformPackageMounts);
      } catch (error) {
        if (!(error instanceof DtsPreprocessingError)) throw error;
        const prefix = files.get(error.fileName)?.content.slice(0, error.offset);
        throw new ApiError("VALIDATION_FAILED", error.message, { diagnostics: [{
          sourceName: error.fileName, line: prefix?.split("\n").length,
          severity: "error", code: error.code, message: error.message
        }] });
      }
    }
    const versions: NonNullable<Proof["pathCorrection"]>["versions"] = [];
    afterMembers = afterMembers.map(member => {
      const sourceName = member.fileId === moving.fileId ? to : member.sourceName;
      const before = contents.get(member.fileId)!;
      const after = retargeted?.files.get(sourceName)?.content ?? before;
      if ((member.fileId !== moving.fileId || !projectLayers) && sourceName === member.sourceName && before === after) return member;
      const fileVersionId = `path_${sourceRevisionDigest([member.fileVersionId, sourceName, after])}`;
      versions.push({ fileId: member.fileId, fileVersionId, baseFileVersionId: member.fileVersionId, contentChanged: before !== after });
      contents.set(member.fileId, after);
      return { ...member, sourceName, fileVersionId, checksum: `sha256:${sourceRevisionDigest(Buffer.from(after))}`, sizeBytes: Buffer.byteLength(after) };
    });
    pathCorrection = { from:projectLogicalSourceName(previous?.project_source_layers,from), to:input.pathCorrection!, versions, references: retargeted?.references ?? [] };
  }
  assertConfigurationCapacity(afterMembers);
  const renamed = (name: string | null) => moving && name === moving.sourceName ? afterMembers.find(member => member.fileId === moving.fileId)!.sourceName : name;
  const entryFile = renamed(previousEntry);
  let overlayOrder = previousOverlays.map(name => renamed(name)!);
  const dts = afterMembers.filter(row => row.format === "dts");
  let continuity: ReviewedSourceContinuity | null = null;
  let resolved: ReturnType<typeof resolveDtsConfigSet> | null = null;
  const observedIncludes: DtsIncludeResolution[] = [];
  const lineIndexes = new Map<string, ReturnType<typeof indexSourceLines>>();
  function linesFor(text: string) {
    let lines = lineIndexes.get(text);
    if (!lines) {
      lines = indexSourceLines(text);
      lineIndexes.set(text, lines);
    }
    return lines;
  }
  const switchSource=(message:string,sourceName:string,offset?:number,node?:string,property?:string,identity=false):SharedSwitchConflict=>{
    const sharedSource=sharedTargets.find(source=>source.sourceName===sourceName);
    const member = platform && sourceName === "config.dts" ? afterMembers.find(source => source.sourceName === sourceName)
      : members.find(source => source.sourceName === sourceName) ?? afterMembers.find(source => source.sourceName === sourceName);
    const historical=beforeSources.find(source=>source.sourceName===sourceName);
    const historicalReference=currentReferences.find(reference=>reference.id===historical?.referenceId);
    const mappedRoot=Boolean(rootInsertion&&member?.fileId===rootInsertion.fileId);
    const spans = mappedRoot ? rootInsertion!.spans : [];
    const inserted = offset !== undefined && spans.some(span => offset >= span.start && offset < span.end);
    const originalOffset = offset === undefined ? undefined : offset - spans.reduce((removed, span) => removed + (span.end <= offset ? span.end - span.start : 0), 0);
    const text=mappedRoot?rootEdit!.before:contents.get(sharedSource?.fileId??member?.fileId??"");
    return {message,sourceName:packageSources.get(sourceName)?.logicalName ?? projectLogicalSourceName(projectLayers,sourceName),...(originalOffset===undefined||inserted||text===undefined?{}:{line:linesFor(text).lineAt(originalOffset)}),
      ...(node?{node}:{}),...(property?{property}:{}),...(identity?{identity:true}:{}),
      ...(sharedSource?{resourceId:sharedSource.resourceId,versionId:sharedResources.find(resource=>resource.resourceId===sharedSource.resourceId)!.versionId,memberId:sharedSource.memberId}
        :historical&&historicalReference?{resourceId:historicalReference.resourceId,versionId:historicalReference.versionId,memberId:historical.memberId}
        :member&&!inserted?{fileId:member.fileId,fileVersionId:member.fileVersionId}:{})};
  };
  const refuseSwitch=(error:unknown,locations:SharedSwitchConflict[]):never=>{
    if(recomposing && error instanceof ApiError)throw new ApiError(error.code,error.message,{...error.details,switchConflicts:locations});
    if(error instanceof ApiError && locations.length && !Array.isArray(error.details.diagnostics)){
      const code=typeof error.details.reason==="string"?error.details.reason:"source-conflict";
      throw new ApiError(error.code,error.message,{...error.details,diagnostics:locations.map(location=>({...location,severity:"error",code}))});
    }
    throw error;
  };
  const nodeSource=(message:string,nodeLocator:string,propertyName?:string,identity=false)=>{
    const node=resolved?.effective.nodesByLocator.get(nodeLocator);
    const property=(propertyName?node?.properties.get(propertyName):undefined)??node?.properties.get("compatible")??node?.properties.get("reg")??node?.properties.values().next().value;
    const origin=property?.sourceChain.at(-1);
    return switchSource(message,origin?.fileName??node?.sourceChain.at(-1)?.fileName??entryFile??"配置",origin?.origin?.start,nodeLocator,propertyName,identity);
  };
  const diagnostics: MemberAdditionPreview["diagnostics"] = [];
  const restorationScope = { organizationId: parameterOrganizationId(auth), projectId: input.projectId, configSetId: input.configSetId };
  let anchors: Awaited<ReturnType<typeof matchingDeletedSourceAnchors>> = [];
  if (target.format === "json" && !input.json && !adjusting) diagnostics.push({ severity: "warning", code: "json-unregistered",
    message: "JSON 文件已校验；未登记为参数，将产生 0 个新 Binding。" });
  if (dts.length) {
    if (!entryFile || dts.filter((row) => row.role === "base").length !== 1
      || !dts.some((row) => row.sourceName === entryFile && row.role === "base")) conflict("DTS 配置需要唯一可用的基础入口，请检查文件用途。");
    const files = new Map(dts.map((row) => [row.sourceName, { content: contents.get(row.fileId)!, fileVersionId: row.fileVersionId }]));
    if (!previous && !platform) overlayOrder = initialDtsOverlayOrder({ entryFile, includeSearchPaths, defines, overlayOrder, files });
    reportDtsStage("resolve", { files: files.size });
    resolved = await resolveDtsConfigSetAsync({ preparedSources, entryFile, includeSearchPaths, defines, overlayOrder, requireExactOrigins: true, files, platformPackageMounts,
      collectSourceDiagnostics: Boolean(platform), onInclude: projectLayers ? edge => observedIncludes.push(edge) : undefined });
    const sourceProblems: SharedSwitchConflict[] = [];
    for (const { severity, code, message, fileName, offset } of resolved.diagnostics) {
      const source = switchSource(message, fileName, offset);
      const blocksPreview = severity === "error" || /dangling|unresolved/.test(code);
      diagnostics.push({ ...source, severity: blocksPreview ? "error" : severity, code, ...(code === "dangling-reference" && { rawMessage: message }),
        message: platform ? message : rootDiagnosticMessage(code, message, input.setAsRoot || removing ? fileName : undefined).replace(/^配置：/, "") });
      if (blocksPreview) {
        const copy = !platform && (removing || code === "preprocess-include-ambiguous")
          ? rootDiagnosticMessage(code, message).replace(/^配置：/, "") : message;
        sourceProblems.push({ ...source, message: copy });
      }
    }
    if (sourceProblems.length) {
      const summary = platform ? `本次预览发现 ${sourceProblems.length} 项源码问题，请按位置检查。`
        : removing ? "移除后仍有项目 include/overlay 使用该来源，请修正项目源码，再返回移除任务重新预览。"
        : "配置包含未解决的 include/overlay 引用，请修正来源后重试。";
      refuseSwitch(new ApiError("VALIDATION_FAILED", summary, { diagnostics }), sourceProblems);
    }
    if (!platform && !previous && resolved.preprocessing) {
      const configured = initialShared ? [...overlayNames, ...sharedTargets.map(member => member.sourceName)] : overlayNames;
      assertActiveInitialDtsIncludes({ entryFile, includeSearchPaths, defines, overlayOrder, files }, configured, resolved.preprocessing.sourceFiles);
    }
    if (!platform && initialShared) {
      const referenced = new Set(resolved.preprocessing?.declaredSourceFiles ?? resolved.sourceFiles);
      const unused = sharedTargets.filter(member => !referenced.has(member.sourceName));
      if (unused.length) throw new ApiError("VALIDATION_FAILED", "项目入口未引用完整的共享来源，请核对引用路径。", {
        diagnostics: unused.map(member => ({ sourceName: member.sourceName, severity: "error", code: "shared-source-unused",
          message: `项目源码未引用固定成员 ${member.sourceName}。` }))
      });
    }
    reportDtsStage("nodes", { nodes: resolved.effective.nodesByLocator.size });
    anchors = await matchingDeletedSourceAnchors(tx, restorationScope, resolved.effective.nodesByLocator, afterMembers);
    try { continuity = await prepareReviewedSourceContinuity(tx, { organizationId: parameterOrganizationId(auth), projectId: input.projectId,
      configSetId: input.configSetId, baseConfigRevisionId: revision.id, effectiveNodes: resolved.effective.nodesByLocator,
      sourceDigest: sourceRevisionDigest(afterMembers), restorationNodes: sourceRestorationNodes(anchors) });
    }catch(error){
      const candidates=error instanceof ApiError && Array.isArray(error.details.candidates)?error.details.candidates:[];
      refuseSwitch(error,candidates.filter((value):value is string=>typeof value==="string").map(locator=>nodeSource("原节点存在多个候选对应，尚未确认连续性。",locator,undefined,true)));
    }
  }
  const cohort: Cohort[] = [], targets: SourceRevisionTarget[] = [], newProperties: NewProperty[] = [], originTransfers: Proof["originTransfers"] = [];
  const scope = { organizationId: parameterOrganizationId(auth), projectId: input.projectId, configSetId: input.configSetId };
  let jsonCorrection: Proof["jsonCorrection"];
  let checkedJson: Awaited<ReturnType<typeof checkJsonInstanceMapping>> | undefined;
  if (input.jsonCorrection) {
    if (!snapshot) conflict("JSON 实例纠正需要已发布的配置规范。");
    const choice = input.jsonCorrection;
    const { items } = await readCurrentJsonInstances(tx, snapshot, { ...scope, fileId: target.fileId });
    const previous = items.find(row => row.occurrenceId === choice.previousOccurrenceId);
    if (!previous) conflict("当前 JSON 实例已变化，请重新选择。");
    checkedJson = await checkJsonInstanceMapping(tx, snapshot, scope.organizationId, choice, contents.get(target.fileId)!);
    const subjectId = checkedJson.subject.id;
    const collision = await tx.query(`
      select 1 from parameter_catalog.project_parameter_source_occurrences where organization_id=$1 and project_id=$2
        and config_set_id=$3 and file_id=$4 and occurrence_kind='json' and configuration_schema_subject_id=$5 and root_pointer=$6`,
    [scope.organizationId, scope.projectId, scope.configSetId, target.fileId, subjectId, choice.rootPointer]);
    if (collision.rowCount) conflict("目标配置规范和 JSON Pointer 已有实例，请选择其他目标。");
    jsonCorrection = { previousOccurrenceId: previous.occurrenceId, subjectId, rootPointer: choice.rootPointer,
      previousBindings: previous.bindings.map(({ bindingId, valueId }) => ({ bindingId, valueId })),
      values: checkedJson.values.map(({ definitionId, pointer, value }) => ({ definitionId, pointer, value })) };
  }
  const retainedCohort = await loadSourceBindingCohortReadOnly(tx, scope);
  if (!previous && retainedCohort.length) conflict("当前配置已有来源关联，请核对其历史修订。");
  const currentCohort = previous ? await filterPreviouslySuspendedSourceBindings(tx, { ...scope, baseConfigRevisionId: previous.id },
    retainedCohort) : [];
  const currentBindingIds = new Set(currentCohort.map(entry => entry.bindingId));
  const suspendedProperties = new Set<string>();
  const propertyProblems: Array<SharedSwitchConflict & {
    severity: "error"; code: "definition-value-constraint" | "dts-property-value" | "shared-version-identity" | "shared-version-conflict";
    definitionId?: string; definitionRevisionId?: string; bindingId?: string; rawMessage?: string;
  }> = [];
  const conflictingNodes = new Set<string>();
  function checkedPropertyPayload(nodeLocator: string, name: string, rawText: string, definition: DefinitionRevisionSnapshot) {
    const result = checkDtsPropertyValue(name, rawText, definition);
    if (result.ok) return result.payload;
    propertyProblems.push({
      ...nodeSource(result.message, nodeLocator, name), severity: "error", code: result.code,
      definitionId: definition.definitionId, definitionRevisionId: definition.id, projectCorrection: true,
      ...(result.rawMessage && { rawMessage: result.rawMessage }),
    });
  }
  for (const entry of retainedCohort) if (!currentBindingIds.has(entry.bindingId)) {
    const pin = await loadOwnedProjectValueSourcePin(tx, { ...scope, bindingId: entry.bindingId, projectValueId: entry.oldValueId });
    if (pin?.format === "dts" && pin.logicalNodeId && typeof pin.locator.propertyName === "string") {
      suspendedProperties.add(JSON.stringify([pin.logicalNodeId, pin.locator.propertyName]));
    }
  }
  const currentMemberVersions = new Map(members.map(row => [row.fileId,row.fileVersionId]));
  const logicalById = new Map(continuity?.nodes.map(row => [row.logicalNodeId,row]));
  const membersBySource = new Map(afterMembers.map(row => [row.sourceName,row]));
  for (const entry of currentCohort) {
    if (entry.sourceOccurrenceId === jsonCorrection?.previousOccurrenceId) continue;
    const pin = await loadOwnedProjectValueSourcePin(tx, { organizationId: parameterOrganizationId(auth), projectId: input.projectId, bindingId: entry.bindingId, projectValueId: entry.oldValueId });
    if (!pin || pin.configRevisionId !== revision.id || pin.valueState !== "present" || currentMemberVersions.get(pin.fileId) !== pin.fileVersionId) conflict("参数来源已变化，请重新预览。");
    const old = await readOwnedProjectValueIdentity(tx, { organizationId: parameterOrganizationId(auth), projectId: input.projectId, bindingId: entry.bindingId, projectValueId: entry.oldValueId });
    const current = await readOwnedCurrentBinding(tx, { organizationId: parameterOrganizationId(auth), projectId: input.projectId, bindingId: entry.bindingId });
    const pinned = snapshots.get(entry.catalogReleaseId);
    const definition = pinned?.getDefinitionRevision({ definitionId: ParameterDefinitionId(entry.definitionId), revisionId: DefinitionRevisionId(entry.effectiveRevisionId) });
    if (!old || current.status !== "current" || !definition || definition.status !== "found"
      || (await readSourceRegistrationAgreement(tx, { organizationId: parameterOrganizationId(auth), subjectId: current.binding.subjectId }))?.id !== current.binding.registrationId) conflict("参数定义或登记已变化，请重新预览。");
    const propertyName = typeof pin.locator.propertyName === "string" ? pin.locator.propertyName : "";
    cohort.push({ ...entry, fileId: pin.fileId, fileVersionId: pin.fileVersionId, format: pin.format,
      logicalNodeId: pin.logicalNodeId, propertyName, locator: pin.locator, rootPointer: pin.rootPointer });
    if (pin.format === "json") {
    if (typeof pin.locator.pointer !== "string" || !sameSourceRevision(readJsonSourceValue(contents.get(pin.fileId)!, pin.locator.pointer, pin.rootPointer ?? ""), old.value.payload.value)) conflict("JSON 参数与其当前文件不一致。");
      continue;
    }
    const logical = pin.logicalNodeId ? logicalById.get(pin.logicalNodeId) : undefined;
    const node = logical && resolved?.effective.nodesByLocator.get(logical.nodeLocator);
    const property = node?.properties.get(propertyName);
    const originName = property?.sourceChain.at(-1)?.fileName;
    const origin = originName ? membersBySource.get(originName) : undefined;
    if (node && !node.deleted && snapshot && resolveObservedSubject(snapshot, {
      compatibles: parseCompatibles(node.properties.get("compatible")?.rawText ?? null), nodeName: node.name,
      ownerCompatibles: nearestAncestorCompatibles(resolved!.effective.nodesByLocator, node.nodeLocator)
    })?.subjectId !== current.binding.subjectId) {
      if (!conflictingNodes.has(node.nodeLocator)) {
        conflictingNodes.add(node.nodeLocator);
        propertyProblems.push({ ...nodeSource("compatible 标识与原参数关联的主体不一致。", node.nodeLocator, "compatible", true),
          severity: "error", code: "shared-version-identity" });
      }
      continue;
    }
    if (!property || property.deleted || node?.deleted || !origin) {
      const previousLocator=logical?.nodeLocator??(await tx.query<{nodeLocator:string}>("select node_locator as \"nodeLocator\" from public.dts_logical_node_revisions where config_revision_id=$1 and logical_node_id=$2",[revision.id,pin.logicalNodeId])).rows[0]?.nodeLocator;
      const missingLocation=node?nodeSource("目标版本未保留此已关联参数；请修正项目声明或选择兼容版本。",logical!.nodeLocator,propertyName)
        :switchSource("目标版本移除了此参数的原始节点；请选择兼容版本，或先在项目源码中保留所需声明。",members.find(member=>member.fileId===pin.fileId)!.sourceName,undefined,previousLocator,propertyName);
      if (replacing) {
        propertyProblems.push({ ...missingLocation, severity: "error", code: "shared-version-conflict",
          bindingId: entry.bindingId, projectCorrection: true });
        continue;
      }
      targets.push({ bindingId: entry.bindingId, action: "delete", payload: old.value.payload, afterFileId: pin.fileId, propertyName });
    } else {
      const payload = checkedPropertyPayload(logical!.nodeLocator, propertyName, property.rawText, definition.revision);
      if (!payload) continue;
      if (!sameSourceRevision(payload, old.value.payload) || origin.fileId !== pin.fileId) targets.push({ bindingId: entry.bindingId, action: "set", payload, afterFileId: origin.fileId, propertyName });
      if (origin.fileId !== pin.fileId) originTransfers.push({ bindingId: entry.bindingId, oldValueId: entry.oldValueId,
        sourcePinId: pin.sourcePinId, fromFileId: pin.fileId, toFileId: origin.fileId });
    }
  }
  if (snapshot && resolved && continuity && !adjusting) {
    reportDtsStage("parameters", { nodes: continuity.nodes.length });
    const logicalByPath = new Map(continuity.nodes.map(row => [row.nodeLocator, row]));
    const existingProperties = new Set(cohort.map(entry => JSON.stringify([entry.logicalNodeId, entry.propertyName])));
    for await (const { node, name, property, subject, registration, definition } of
      registeredDtsProperties(tx, parameterOrganizationId(auth), snapshot, resolved.effective)) {
      if (conflictingNodes.has(node.nodeLocator)) continue;
      const member = membersBySource.get(property.sourceChain.at(-1)?.fileName ?? "");
      const logical = logicalByPath.get(node.nodeLocator)!;
      const key = JSON.stringify([logical.logicalNodeId, name]);
      if (!member || suspendedProperties.has(key) || existingProperties.has(key)) continue;
      const payload = checkedPropertyPayload(node.nodeLocator, name, property.rawText, definition.selectedRevision);
      if (!payload) continue;
      newProperties.push({ fileId: member.fileId, logicalNodeId: logical.logicalNodeId, nodeLocator: node.nodeLocator, propertyName: name,
        definitionId: definition.id, definitionRevisionId: definition.selectedRevision.id,
        registrationId: registration.id, subjectId: subject.subjectId, payload });
    }
  }
  // Defer native validation so preview and unreserved apply can release their locks.
  // An explicit reservation keeps the operation lock until the stop race is settled.
  let validate: ((runner: DtsToolchainRunner) => Promise<void>) | undefined;
  if (dts.length && entryFile) {
    const entry = entryFile;
    const files=new Map(dts.map(row=>[row.sourceName,{content:contents.get(row.fileId)!,fileVersionId:row.fileVersionId}]));
    const formerRootOverlayFiles = platform ? [] : await loadFormerRootOverlayFiles(tx, input.configSetId, afterMembers, overlayOrder);
    validate = async runner => {
      const validated = await runner.validate({ entryFile: entry, includeSearchPaths, defines, overlayOrder, files,
        platformPackageMounts, formerRootOverlayFiles, preparedSources: resolved?.preprocessing },
      { mode: "release", cacheScope: { organizationId: parameterOrganizationId(auth), projectId: input.projectId,
        configSetId: input.configSetId, platformVersionId: platform?.id } });
      const toolchainDiagnostics=validated.diagnostics.map((row) => {const source=sharedTargets.find(member=>member.sourceName===row.file)??afterMembers.find(member=>member.sourceName===row.file);
        const text=source?contents.get(source.fileId):undefined;
        const offset=row.line && text !== undefined ? linesFor(text).startOf(row.line) : undefined;
        const sourceName=source?row.file:"配置";
        const message=platform ? row.message : rootDiagnosticMessage(row.code??"toolchain","",input.setAsRoot&&source?`${sourceName}${row.line?`，第 ${row.line} 行`:""}`:undefined).replace(/^配置：/,"");
        return { ...switchSource(message,sourceName,offset),severity: row.severity, code: row.code ?? "toolchain",message };});
      const toolchainFailed = !validated.ok || validated.mode !== "release";
      if (toolchainFailed && !toolchainDiagnostics.some(row => row.severity === "error")) {
        toolchainDiagnostics.push({ ...switchSource("DTS 工具链未通过发布校验。", entryFile), severity: "error", code: "toolchain" });
      }
      const firstProblem = propertyProblems[0];
      if (firstProblem) {
        const { code, definitionId, definitionRevisionId, bindingId } = firstProblem;
        const problems = [...propertyProblems, ...toolchainDiagnostics.filter(row => row.severity === "error")];
        const error = new ApiError(code === "shared-version-identity" || code === "shared-version-conflict" ? "CONFLICT" : "VALIDATION_FAILED",
          `配置预览发现 ${problems.length} 项错误，请核对下列源码和参数定义。`,
          { reason: code, ...(definitionId && {definitionId, definitionRevisionId}), ...(bindingId && {bindingId}),
            diagnostics: [...diagnostics, ...propertyProblems, ...toolchainDiagnostics] });
        refuseSwitch(error, problems);
      }
      diagnostics.push(...toolchainDiagnostics);
      if (toolchainFailed) refuseSwitch(new ApiError("VALIDATION_FAILED", "DTS 工具链未通过，当前组成未改变。", { diagnostics }),
        toolchainDiagnostics.filter(row => row.severity === "error"));
    };
  }
  const restorations = await prepareSourceRestorations(tx, restorationScope, newProperties, anchors, snapshots);
  for (const restored of restorations) {
    cohort.push({ ...restored, format: "dts", locator: restored.locator as Record<string, ContractJsonValue>, rootPointer: null });
    targets.push({ bindingId: restored.bindingId, action: "set", payload: restored.payload, afterFileId: restored.fileId, propertyName: restored.propertyName });
  }
  if (input.json) {
    if (!snapshot) conflict("JSON 参数登记需要已发布的配置规范。");
    const subject = snapshot.resolveSubject({ driverCompatibles: [], nodeTypeFallback: { kind: "absent" }, configurationSchemaIds: [NormalizedConfigurationSchemaId(input.json.configurationSchemaId)] });
    if (subject.status !== "matched" || subject.subject.kind !== "configuration-schema"
      || !await readSourceRegistrationAgreement(tx, { organizationId: parameterOrganizationId(auth), subjectId: subject.subject.id })) conflict("请选择当前组织已登记的配置规范。");
    if (!input.json.mappings.length || new Set(input.json.mappings.map((row) => row.definitionId)).size !== input.json.mappings.length) throw new ApiError("VALIDATION_FAILED", "JSON 字段需明确、唯一的参数定义映射。");
    readJsonSourceValue(contents.get(target.fileId)!, input.json.rootPointer);
    for (const mapping of input.json.mappings) {
      const definition = snapshot.getDefinitionById(ParameterDefinitionId(mapping.definitionId));
      if (definition.status !== "found" || definition.definition.subjectId !== subject.subject.id) conflict("JSON 映射中的参数不属于选定配置规范。");
      assertCanonicalValueConstraints(definition.definition.selectedRevision, { kind: "json", value: readJsonSourceValue(contents.get(target.fileId)!, mapping.pointer, input.json.rootPointer) as ContractJsonValue });
    }
  }
  const beforeNodes = (await tx.query<{ id: string }>("select logical_node_id as id from public.dts_logical_node_revisions where config_revision_id=$1", [revision.id])).rows;
  let sharedConversion:Proof["sharedConversion"];
  if(conversion){
    const before=await resolveDtsConfigSetAsync({entryFile:revision.entry_file!,includeSearchPaths:revision.include_search_paths,
      overlayOrder:revision.overlay_order,preprocessing:revision.preprocessing??undefined,defines:composeDtsBuildInputs(declaredBuildInputs,currentResources).defines,
      requireExactOrigins:true,files:new Map(members.filter(member=>member.format==="dts").map(member=>[member.sourceName,{content:beforeContents.get(member.fileId)!,fileVersionId:member.fileVersionId}]))});
    if(!resolved || before.diagnostics.some(row=>row.severity==="error") || !isDeepStrictEqual(before.effective,resolved.effective)
      || !sameSourceRevision(includeSearchPaths,revision.include_search_paths) || !sameSourceRevision(resolved.preprocessing?.receipt??null,revision.preprocessing??null)
      || !continuity || continuity.nodes.length!==beforeNodes.length || beforeNodes.some(node=>!continuity.nodes.some(after=>after.logicalNodeId===node.id))
      || targets.length || newProperties.length || restorations.length)conflict("完整生效配置、原始来源或参数关联不同，转换已整批阻断。");
    sharedConversion={...conversion,semanticEqual:true,identitiesRetained:true,origins:cohort.map(pin=>({bindingId:pin.bindingId,sourcePinId:pin.sourcePinId,
      fileId:pin.fileId,fileVersionId:pin.fileVersionId,propertyName:pin.propertyName,locator:pin.locator}))};
  }
  if (adjusting && (targets.length || restorations.length || newProperties.length
    || beforeNodes.length !== (continuity?.nodes.length ?? 0)
    || beforeNodes.some(node => !continuity?.nodes.some(after => after.logicalNodeId === node.id)))) {
    conflict("路径更正改变了生效参数或节点身份，请修正引用后重新预览。");
  }
  const facts = { kind: "member_addition" as const, organizationId: parameterOrganizationId(auth), projectId: input.projectId, configSetId: input.configSetId,
    ...(projectSourceDraft ? { projectSourceDraft: { digest: projectSourceDraft.digest, reusePlatformSources, removed: projectSourceDraft.removed,
      versions: projectSourceDraft.members.filter(file => file.fileId !== target.fileId && file.fileVersionId !== file.previousFileVersionId)
        .map(({fileId,fileVersionId}) => ({fileId,fileVersionId})) } } : {}),
    ...(pathCorrection ? { pathCorrection } : {}),
    ...(jsonCorrection ? { jsonCorrection } : {}),
    ...(sharedConversion?{sharedConversion}:{}),
    ...(!previous ? { initializeRoot: true as const, administratorId: auth.user.id } : input.setAsRoot ? { setAsRoot: true } : {}),
    ...(platformBaseline ? { platformBaseline } : {}),
    ...(projectLayers ? {projectLayers} : {}),
    ...(!projectLayers && platform && platformPackageMounts && !isDeepStrictEqual(platformPackageMounts, platform.pins.map(pin => pin.mountPath))
      ? { platformPackageMounts } : {}),
    ...(!previous && (selectingPlatform || initialShared) ? { initialSharedPins: set.pins } : {}),
    ...(recomposing?{sharedSwitch:{beforeReferences:currentReferences,beforeSources,beforeMembers:members.map(({storageKey:_key,currentVersionId:_current,currentRole:_role,currentOrder:_order,...member})=>member),beforeFiles:[...beforeSources,...retainedSources.filter(source=>sharedTargets.some(target=>target.fileId===source.fileId))].map(({fileId,fileVersionId})=>({fileId,fileVersionId}))}}:{}),
    ...(removing?{sharedRemoval:{...removing,name:currentResources.find(resource=>resource.resourceId===removing.resourceId)!.name,version:currentResources.find(resource=>resource.resourceId===removing.resourceId)!.version},sharedClosure:closureManifest(sharedResources),sharedComposition:sharedResources.map(({item:_item,...resource})=>({...resource,sources:sharedTargets.filter(member=>member.resourceId===resource.resourceId).map(({memberId,fileId,fileVersionId,sourceName})=>({memberId,fileId,fileVersionId,sourceName}))})),rootEdit}:{}),
    ...((shared || selectingPlatform) && !removing ? { ...(shared && !initialShared && !selectingPlatform ? { sharedReference: { resourceId: shared.resourceId, versionId: shared.id, version: shared.version, memberId: sharedTargets.find(member=>member.fileId===target.fileId)!.memberId, digest: shared.digest } } : {}),
      sharedClosure:closureManifest(sharedResources),sharedComposition:sharedResources.filter(resource=>!reused.has(resource.resourceId)).map(({item:_item,...resource})=>({...resource,sources:sharedTargets.filter(member=>member.resourceId===resource.resourceId)
        .map(({memberId,fileId,fileVersionId,sourceName})=>({memberId,fileId,fileVersionId,sourceName}))})),...(rootEdit?{rootEdit}:{}) } : {}),
    candidateId: candidate?.id ?? null, fileId: target.fileId, baseConfigRevisionId: revision.id,
    baseDigest: sourceRevisionDigest(members.map(({ storageKey: _storage, currentVersionId: _version, currentRole: _role, currentOrder: _order, ...row }) => row)),
    proposedDigest: (removing||moving||initialShared?afterMembers.find(member=>member.fileId===target.fileId)!.checksum:target.checksum).replace(/^sha256:/, ""), entryFile, includeSearchPaths, overlayOrder, declaredBuildInputs,
    ...(resolved?.preprocessing?{preprocessing:resolved.preprocessing.receipt}:{}),
    members: afterMembers, cohort, continuity, targets, newProperties, ...(restorations.length ? { restorations } : {}), originTransfers, json: input.json ?? null,
    catalogRelease: snapshot ? { id: snapshot.release.id, digest: snapshot.release.digest } : null };
  const proof: Proof = { ...facts, proofDigest: sourceRevisionDigest(facts) };
  let switchPreview:SharedReferenceSwitchPreview|undefined;
  if((replacing||removing||selectingPlatform && previous)&&resolved&&entryFile) {
    const before=await resolveDtsConfigSetAsync({entryFile:revision.entry_file!,includeSearchPaths:revision.include_search_paths,overlayOrder:revision.overlay_order,
      preprocessing:revision.preprocessing??undefined,defines:composeDtsBuildInputs(revision.declared_build_inputs,currentResources).defines,
      platformPackageMounts:priorMounts,requireExactOrigins:true,
      files:new Map(members.filter(member=>member.format==="dts").map(member=>[member.sourceName,{content:beforeContents.get(member.fileId)!,fileVersionId:member.fileVersionId}]))});
    if(before.diagnostics.some(row=>row.severity==="error"))conflict("当前来源无法重现，请先修复来源证明后重新预览。");
    const oldNames=new Set(beforeSources.map(source=>source.sourceName)),nextNames=new Set(sharedTargets.map(source=>source.sourceName));
    if (previousPlatform) oldNames.add("config.dts");
    if (platform) nextNames.add("config.dts");
    const effective:SharedReferenceSwitchPreview["effective"]=[];
    for(const locator of new Set([...before.effective.nodesByLocator.keys(),...resolved.effective.nodesByLocator.keys()])) {
      const oldNode=before.effective.nodesByLocator.get(locator),nextNode=resolved.effective.nodesByLocator.get(locator);
      for(const property of new Set(["status",...oldNode?.properties.keys()??[],...nextNode?.properties.keys()??[]])) {
        const a=oldNode?.properties.get(property),b=nextNode?.properties.get(property);
        const oldShared=a?.sourceChain.filter(row=>oldNames.has(row.fileName)).at(-1),targetShared=b?.sourceChain.filter(row=>nextNames.has(row.fileName)).at(-1);
        const oldValue=oldNode&&!oldNode.deleted&&(!a?.deleted)?a?.rawText??(property==="status"?'"okay"':null):null;
        const nextValue=nextNode&&!nextNode.deleted&&(!b?.deleted)?b?.rawText??(property==="status"?'"okay"':null):null;
        const originBefore=a?.sourceChain.at(-1)?.fileName??null,originAfter=b?.sourceChain.at(-1)?.fileName??null;
        const localOverride=Boolean(targetShared&&originAfter&&!nextNames.has(originAfter));
        if(oldValue!==nextValue||oldShared?.rawText!==targetShared?.rawText||originBefore!==originAfter)
          effective.push({node:locator,property,oldShared:oldShared?.effect==="delete"?null:oldShared?.rawText??null,targetShared:targetShared?.effect==="delete"?null:targetShared?.rawText??null,
            before:oldValue,after:nextValue,originBefore,originAfter,localOverride});
      }
    }
    switchPreview={beforeVersion:selectingPlatform ? previousPlatform?.version ?? 0 : currentResources.find(resource=>resource.resourceId===(removing??shared)!.resourceId)!.version,afterVersion:platformBaseline?.version ?? (removing?null:shared!.version),
      dependencies:{before:currentResources.map(({name,version,mountPath})=>({name,version,mountPath})),after:sharedResources.map(({name,version,mountPath})=>({name,version,mountPath}))},
      sources:[...new Set([...members.map(member=>member.sourceName),...afterMembers.map(member=>member.sourceName)])].map(sourceName=>({sourceName,
        before:beforeContents.get(members.find(member=>member.sourceName===sourceName)?.fileId??"")??null,
        after:contents.get(afterMembers.find(member=>member.sourceName===sourceName)?.fileId??"")??null,
        projectOwned:!oldNames.has(sourceName)&&!nextNames.has(sourceName)})),effective,build:{mode:"release",passed:true,includeSearchPaths,defines}};
  }
  if (platformBaseline?.replacedInitialPins) {
    diagnostics.push({ severity: "warning", code: "platform-replaces-initial-pins",
      message: `确认关联后，项目暂存的 ${platformBaseline.replacedInitialPins.length} 项共享包依赖将替换为所选平台版本的依赖清单。` });
  }
  const preview: MemberAdditionPreview = { proofToken: proof.proofDigest, configSetId: input.configSetId, fileName: pathCorrection?.to ?? target.sourceName, format: target.format,
    ...(pathCorrection ? { pathCorrection } : {}),
    ...(jsonCorrection ? { values: jsonCorrection.values } : {}),
    ...(sharedConversion?{sharedConversion}:{}),
    ...(shared ? { sharedReference: proof.sharedReference,sharedComposition:proof.sharedComposition, rootEdit } : {}),
    ...(switchPreview?{sharedSwitch:switchPreview}:{}),
    ...(platformBaseline?{platformBaseline}:{}),
    ...(projectLayers ? {includeResolutions: projectIncludeResolutions(observedIncludes, projectLayers, afterMembers, packageSources)} : {}),
    ...(removing?{sharedRemoval:proof.sharedRemoval,sharedComposition:proof.sharedComposition,rootEdit}:{}),
    members: afterMembers, entryFile, includeSearchPaths, overlayOrder, diagnostics,
    impact: { parameterChanges: targets.length + newProperties.length + (input.json?.mappings.length ?? 0),
      nodeAdditions: continuity?.nodes.filter((node) => !beforeNodes.some((row) => row.id === node.logicalNodeId)).length ?? 0,
      nodeRemovals: beforeNodes.filter((row) => !continuity?.nodes.some((node) => node.logicalNodeId === row.id)).length,
      retainedBindings: cohort.length - targets.filter((row) => row.action === "delete").length - restorations.length,
      sourceReplacements: originTransfers.length, restoredParameters: restorations.length } };
  const sharedStorageNames = new Map(sharedTargets.map(source => [source.fileId, platformMemberSourceName(source.memberId,source.resourceId,source.sourceName)]));
  return { validate, proof, preview, contents, candidate, target, resolved, sharedStorageNames, checkedJson, projectSourceDraft, platformVersionId:platform?.id, organizationSnapshot: snapshot };
}

export async function previewCanonicalMemberAddition(db: Database, storage: ObjectStore, auth: AuthContext, input: MemberAdditionInput,
  security: CanonicalSourceSecurityContext, options: { toolchain?: DtsToolchainRunner } = {}): Promise<MemberAdditionPreview> {
  await requireCanonicalUserInvocation(auth, security, { projectId: input.projectId, operation: "configuration member addition preview", targetType: "dts-config-set", targetId: input.configSetId });
  const snapshot = await loadSnapshot(db), snapshots = await loadSourceRevisionCatalogSnapshots(db, input.projectId, parameterOrganizationId(auth), snapshot);
  try {
    const inspected = await db.transaction(async tx => {
      const current = await requireCurrentSourceAdministrator(tx, auth, input.projectId);
      return inspect(tx, storage, current, input, snapshot, snapshots);
    });
    await inspected.validate?.(options.toolchain ?? createDtsToolchainRunner());
    return inspected.preview;
  } catch (error) { rethrowSourceTransactionError(error); }
}

export async function applyCanonicalMemberAddition(db: Database, storage: ObjectStore, auth: AuthContext,
  input: MemberAdditionInput & { proofToken: string; reason: string; clientMutationId: string }, security: CanonicalSourceSecurityContext,
  options: { toolchain?: DtsToolchainRunner } = {}) {
  await requireCanonicalUserInvocation(auth, security, { projectId: input.projectId, operation: "configuration member addition apply", targetType: "dts-config-set", targetId: input.configSetId });
  const snapshot = await loadSnapshot(db), snapshots = await loadSourceRevisionCatalogSnapshots(db, input.projectId, parameterOrganizationId(auth), snapshot);
  const pin = createDtsValidationPin(options.toolchain);
  // Keep mutation replay checks ahead of validation in both passes. If another
  // request commits while we compile, its original receipt wins. No writes or
  // object uploads occur in the preparation pass.
  const run = (phase: "prepare" | "commit", prepared?: import("../dts/cppSources").PreparedDtsSources) =>
    withCanonicalSourceAttemptTransaction(db, storage, async (tx, attempt) => {
    await requireActiveOrganization(tx,parameterOrganizationId(auth),true);
    auth = await requireCurrentSourceAdministrator(tx, auth, input.projectId);
    await lockMemberAdditionOperation(tx,parameterOrganizationId(auth),input.projectId,auth.user.id,input.clientMutationId);
    await lockSharedDtsiReferences(tx, auth);
    const intent=(await tx.query<{id:string;config_set_id:string;status:string;mutation_id:string}>(`select id,config_set_id,status,mutation_id from public.member_addition_intents
      where organization_id=$1 and project_id=$2 and actor_user_id=$3 and mutation_id::text=$4`,
      [parameterOrganizationId(auth),input.projectId,auth.user.id,canonicalMemberMutationId(input.clientMutationId)])).rows[0];
    if(intent && (intent.config_set_id!==input.configSetId || intent.status==='stopped'))conflict("此操作已停止或目标配置不一致，请重新预览。");
    if(intent)input={...input,clientMutationId:intent.mutation_id};
    if(!intent && (await tx.query(`select 1 from public.member_addition_intents where organization_id=$1 and project_id=$2
      and config_set_id=$3 and actor_user_id=$4 and not acknowledged`,[parameterOrganizationId(auth),input.projectId,input.configSetId,auth.user.id])).rowCount)
      throw new ApiError("CONFLICT","此配置有待核对的操作，请先处理。",{reason:"member-operation-pending"});
    const mutationDigest = sourceRevisionDigest(input);
    const replay = (await tx.query<{ request_kind: string; source_revision_mutation_digest: string; applied_source_result: { requestId: string; fileId: string; fileVersionId: string; configRevisionId: string } }>(
      `select request_kind,source_revision_mutation_digest,applied_source_result from public.project_parameter_value_change_requests
       where organization_id=$1 and project_id=$2 and submitter_user_id=$3 and source_revision_mutation_id=$4`,
      [parameterOrganizationId(auth), input.projectId, auth.user.id, input.clientMutationId])).rows[0];
    if (replay) { if (replay.request_kind !== "member_addition" || replay.source_revision_mutation_digest !== mutationDigest || !replay.applied_source_result) conflict("此操作编号已用于不同的来源操作。"); return replay.applied_source_result; }
    if(intent?.status==='applied')conflict("此操作已应用，其历史回执已清理，不能重复应用。");
    // An explicitly reserved mutation and its stop command serialize on the
    // same operation lock. Never let stop overtake a reserved apply.
    const preparing = phase === "prepare" && !intent;
    const current = preparing ? snapshot?.release : await lockSourceCatalogGovernance(tx, parameterOrganizationId(auth));
    if (snapshot ? current?.id !== snapshot.release.id || current.digest !== snapshot.release.digest : current) conflict("参数目录已变化，请重新预览。");
    const inspected = await inspect(tx, storage, auth, input, snapshot, snapshots, prepared);
    const { proof, contents, candidate, target } = inspected;
    if (preparing) return { validate: inspected.validate, prepared: inspected.resolved?.preprocessing };
    await inspected.validate?.(phase === "prepare" ? pin.capture : pin.replay);
    if (proof.proofDigest !== input.proofToken) conflict("预览已过期，未改变当前配置；请重新预览。");
    const scope = { organizationId: parameterOrganizationId(auth), projectId: input.projectId, configSetId: input.configSetId };
    const nodes = proof.continuity?.nodes ?? [];
    reportDtsStage("permissions", { nodes: nodes.length });
    await assertTrustedRevisionNodesAllowed(tx, auth, { ...scope, invocation: security.invocation,
      requestId: security.requestId, refusalSink: security.refusalSink }, nodes);
    await lockSourceConfigurationBindings(tx, scope);
    const byFile = new Map(proof.members.map(member => [member.fileId, member]));
    const derived = proof.sharedComposition?.flatMap(resource => resource.sources.map(source => byFile.get(source.fileId)!)) ?? [];
    reportDtsStage("files", { total: derived.length, completed: 0 });
    if (derived.length) await prepareSharedSourceBatch(tx);
    if (candidate || proof.sharedReference && !proof.sharedConversion || (proof.initializeRoot || proof.platformBaseline) && derived.length) {
      const existing = new Set(proof.sharedSwitch?.beforeFiles.map(row => row.fileId));
      await insertProjectParameterFiles(tx, scope, (derived.length ? derived : [target])
        .filter(source => !existing.has(source.fileId))
        .map(source => ({ id: source.fileId, fileName: proof.sharedComposition
          ? configurationSourceFileName(input.configSetId, proof.projectLayers ? inspected.sharedStorageNames.get(source.fileId)! : source.sourceName)
          : source.sourceName, format: source.format })));
      if (candidate) await tx.query("update public.project_parameter_file_candidates set file_id=$2 where id=$1 and status='ready' and file_id is null", [candidate.id, target.fileId]);
    }
    const requestId = await freezeSourceRevisionRequest(tx, auth, proof, { projectId: input.projectId, reason: input.reason,
      assignedToUserId: null, clientMutationId: input.clientMutationId }, mutationDigest, "administrator_direct");
    const attribution = trustedDomainAttribution(security.invocation);
    if (inspected.projectSourceDraft) await applyReviewedProjectSources(tx, attempt.objectStore, parameterOrganizationId(auth), input,
      inspected.projectSourceDraft, proof.members, inspected.resolved, attribution);
    let fileVersionId = target.fileVersionId;
    const versionIds = new Map<string, string>();
    for (const file of proof.projectSourceDraft?.versions ?? []) versionIds.set(file.fileId,file.fileVersionId);
    if (proof.platformBaseline) {
      versionIds.set(proof.platformBaseline.configFileId,proof.platformBaseline.configFileVersionId);
      versionIds.set(target.fileId,target.fileVersionId);
    }
    if (proof.platformBaseline && proof.platformBaseline.versionId !== proof.platformBaseline.previousVersionId) {
      const { configFileId, configFileVersionId } = proof.platformBaseline;
      const member = proof.members.find(source => source.fileId === configFileId)!;
      const configSource = contents.get(configFileId)!;
      const stored = await attempt.objectStore.put({ organizationId:parameterOrganizationId(auth), fileName:`${randomUUID()}.dts`,
        contentType:"text/plain", bytes:Buffer.from(configSource) });
      if (sourceRevisionDigest(await attempt.objectStore.getBounded!(stored.storageKey, MAX_PARAMETER_SOURCE_BYTES)) !== member.checksum.replace(/^sha256:/, ""))
        conflict("平台入口快照写入校验失败，配置未改变。");
      await tx.query("select public.materialize_dts_platform_config($1,$2)", [requestId,stored.storageKey]);
      await ingestDtsFileVersion(tx,configFileVersionId,configSource,inspected.resolved?.preprocessing?.originalDocuments.get("config.dts"),
        inspected.resolved ? new Set(inspected.resolved.effective.nodesByLocator.keys()) : undefined);
    }
    for (const edit of proof.pathCorrection?.versions ?? []) {
      const member = proof.members.find(row => row.fileId === edit.fileId)!;
      const base = await getFileVersionById(tx, { versionId: edit.baseFileVersionId });
      if (!base || base.fileId !== edit.fileId) conflict("项目文件版本已变化，请重新预览。");
      const content = contents.get(edit.fileId)!;
      const stored = edit.contentChanged ? await attempt.objectStore.put({
        organizationId: parameterOrganizationId(auth), fileName: `${randomUUID()}.dts`, contentType: "text/plain", bytes: Buffer.from(content)
      }) : null;
      if (stored && sourceRevisionDigest(await attempt.objectStore.getBounded!(stored.storageKey, MAX_PARAMETER_SOURCE_BYTES)) !== member.checksum.replace(/^sha256:/, "")) {
        conflict("项目来源写入校验失败，配置未改变。");
      }
      const document = inspected.resolved?.preprocessing?.originalDocuments.get(member.sourceName);
      const parsedIndex = edit.contentChanged && !/\.(h|hpp)$/iu.test(member.sourceName)
        ? buildDtsParsedIndex(content, document) : base.parsedIndex;
      await insertFileVersion(tx, { id: edit.fileVersionId, fileId: edit.fileId, versionNumber: 0,
        storageKey: stored?.storageKey ?? base.storageKey, checksum: member.checksum,
        sizeBytes: member.sizeBytes, parsedIndex, origin: "writeback", attribution });
      if (member.format === "dts" && !/\.(h|hpp)$/iu.test(member.sourceName)) {
        await ingestDtsFileVersion(tx, edit.fileVersionId, content, document,
          inspected.resolved ? new Set(inspected.resolved.effective.nodesByLocator.keys()) : undefined);
      }
      const updated = await tx.query(`update public.project_parameter_files set current_version_id=$2, updated_at=now(),
        file_name=case when id=$4 then $5 else file_name end where id=$1 and current_version_id=$3`,
      [edit.fileId, edit.fileVersionId, edit.baseFileVersionId, target.fileId,
        configurationSourceFileName(input.configSetId, `private/${target.fileId}${posixPath.extname(member.sourceName).toLowerCase()}`)]);
      if (updated.rowCount !== 1) conflict("项目文件已变化，整次更正已回滚。");
      versionIds.set(edit.fileId, edit.fileVersionId);
      if (edit.fileId === target.fileId) fileVersionId = edit.fileVersionId;
    }
    const retainVersions = Boolean(proof.sharedConversion || proof.projectSourceDraft?.reusePlatformSources);
    if (retainVersions) for (const source of derived) versionIds.set(source.fileId, source.fileVersionId);
    const fresh = retainVersions ? [] : derived.length ? derived : candidate ? [target] : [];
    const stored = await storeSharedSources(attempt.objectStore, scope.organizationId, contents, proof.sharedComposition ? fresh : []);
    const bulk = !proof.sharedSwitch && !retainVersions && derived.length > 0;
    if (bulk) {
      await insertInitialFileVersions(tx, scope, attribution, derived.map(source => {
        const id = proof.platformBaseline ? source.fileVersionId : randomUUID();
        versionIds.set(source.fileId, id);
        return { id, fileId: source.fileId, storageKey: stored.get(source.fileId)!,
          checksum: source.checksum, sizeBytes: source.sizeBytes };
      }));
    }
    const used = new Set(inspected.resolved?.sourceFiles);
    const locators = inspected.resolved ? new Set(inspected.resolved.effective.nodesByLocator.keys()) : undefined;
    for (const [index, source] of fresh.entries()) {
      let id = versionIds.get(source.fileId);
      if (!bulk) {
        const versionId = proof.platformBaseline ? source.fileVersionId : randomUUID();
        const storageKey = stored.get(source.fileId) ?? target.storageKey;
        const version = proof.sharedSwitch
          ? (await tx.query<{id:string}>("select public.derive_shared_dtsi_switch_version($1,$2,$3,$4) as id",
            [requestId, source.fileId, versionId, storageKey])).rows[0]!
          : await insertFileVersion(tx, { id: versionId, fileId: source.fileId, versionNumber: 1, storageKey,
            checksum: source.checksum, sizeBytes: source.sizeBytes, parsedIndex: candidate?.parsedIndex, origin: "upload", attribution });
        id = version.id;
        versionIds.set(source.fileId, id);
        if (!proof.sharedSwitch) await setCurrentVersion(tx, { fileId: source.fileId, versionId: id });
      }
      if (!id) conflict("来源文件版本缺失，请重新预览。");
      if (source.fileId === target.fileId) fileVersionId = id;
      if ((!proof.platformBaseline || used.has(source.sourceName)) && source.format === "dts" && !/\.(h|hpp)$/u.test(source.sourceName))
        await ingestDtsFileVersion(tx, id, contents.get(source.fileId)!, inspected.resolved?.preprocessing?.originalDocuments.get(source.sourceName), locators);
      reportDtsStage("nodes", { completed: index + 1, total: fresh.length });
    }
    if (proof.rootEdit) {
      const root = proof.members.find(member => member.fileId === proof.rootEdit!.fileId)!;
      const stored = await attempt.objectStore.put({ organizationId: parameterOrganizationId(auth), fileName: `${randomUUID()}.dts`,
        contentType: "text/plain", bytes: Buffer.from(proof.rootEdit.after) });
      if (sourceRevisionDigest(await attempt.objectStore.getBounded!(stored.storageKey, MAX_PARAMETER_SOURCE_BYTES)) !== root.checksum.replace(/^sha256:/, "")) conflict("项目根文件写入校验失败，配置未改变。");
      const version = await insertFileVersion(tx, { id: randomUUID(), fileId: root.fileId, versionNumber: 1,
        storageKey: stored.storageKey, checksum: root.checksum, sizeBytes: root.sizeBytes, origin: "writeback", attribution });
      await ingestDtsFileVersion(tx, version.id, proof.rootEdit.after, inspected.resolved?.preprocessing?.originalDocuments.get(root.sourceName),
        inspected.resolved ? new Set(inspected.resolved.effective.nodesByLocator.keys()) : undefined);
      const updated = await tx.query("update public.project_parameter_files set current_version_id=$2,updated_at=now() where id=$1 and current_version_id=$3", [root.fileId, version.id, proof.rootEdit.baseFileVersionId]);
      if (updated.rowCount !== 1) conflict("项目根文件已变化，请重新预览。");
      versionIds.set(root.fileId, version.id);
      if(proof.sharedRemoval || proof.initializeRoot)fileVersionId=version.id;
    }
    if(proof.sharedSwitch && !proof.projectSourceDraft?.reusePlatformSources) {
      await tx.query("select public.apply_shared_dtsi_switch($1,$2::jsonb)",[requestId,JSON.stringify(derived.map(source=>({fileId:source.fileId,fileVersionId:versionIds.get(source.fileId)!})))]);
    }
    if (proof.sharedSwitch && !proof.platformBaseline || proof.sharedConversion || proof.pathCorrection || proof.jsonCorrection) {
      // Exact existing versions acquire an immutable upstream reference; no source or role is rewritten.
    } else if (input.setAsRoot || proof.platformBaseline) {
      const sharedIds = new Set(derived.map(source => source.fileId));
      await attachConfigurationMembers(tx, scope, proof.members
        .filter(member => member.fileId !== proof.platformBaseline?.configFileId && !(proof.sharedSwitch && sharedIds.has(member.fileId)))
        .map(member => ({ fileId: member.fileId, versionId: versionIds.get(member.fileId) ?? member.fileVersionId,
          role: member.role === "include" ? "misc" : member.role, sortOrder: member.sortOrder,
          previousConfigSetId: sharedIds.has(member.fileId) ? null : input.configSetId })));
    } else {
      for(const source of derived.length?derived:[target]) {
      const attached = await tx.query(`update public.project_parameter_files set config_set_id=$2,config_set_role=$3,config_set_sort_order=$4,updated_at=now()
      where id=$1 and organization_id=$5 and project_id=$6 and config_set_id is null and current_version_id=$7`,
    [source.fileId, input.configSetId, input.role,proof.members.find(member=>member.fileId===source.fileId)!.sortOrder, parameterOrganizationId(auth), input.projectId,versionIds.get(source.fileId)??fileVersionId]);
    if (attached.rowCount !== 1) conflict("文件归属或版本已变化，所有变更已回滚。");
      }
    }
    for(const shared of proof.sharedSwitch?[]:proof.sharedComposition??[]) {
      const referenceId = randomUUID();
      await tx.query(`insert into public.project_shared_dtsi_references(id,organization_id,project_id,config_set_id,resource_id,revision_id,created_by_user_id,mount_path,is_direct)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [referenceId, parameterOrganizationId(auth), input.projectId, input.configSetId, shared.resourceId, shared.versionId, auth.user.id,shared.mountPath,shared.direct]);
      await insertSharedDtsiSnapshots(tx, referenceId, shared.versionId, shared.sources, versionIds);
    }
    const members: ConfigRevisionManifestMember[] = proof.members.map((member) => ({ ...member, fileName: member.sourceName,
      fileVersionId: versionIds.get(member.fileId) ?? member.fileVersionId,
      role: member.role as ConfigRevisionMemberRole, content: contents.get(member.fileId)! }));
    let revisionId: string;
    if (proof.initialSharedPins) {
      // The private root may already contain every include. Its existing version still anchors the receipt.
      versionIds.set(target.fileId, fileVersionId);
      const consumed = await tx.query(`update public.dts_config_set set initial_shared_dtsi_pins='[]'::jsonb
        where id=$1 and organization_id=$2 and project_id=$3 and initial_shared_dtsi_pins=$4::jsonb`,
        [input.configSetId, parameterOrganizationId(auth), input.projectId, JSON.stringify(proof.initialSharedPins)]);
      if (consumed.rowCount !== 1) conflict("暂存共享引用已变化，请重新预览。");
    }
    if (proof.entryFile && proof.continuity) {
      reportDtsStage("nodes", { files: members.length, nodes: nodes.length });
      const revision = await ingestConfigRevisionInTransaction(tx, { organizationId: parameterOrganizationId(auth), projectId: input.projectId,
        configSetId: input.configSetId, entryFile: proof.entryFile, includeSearchPaths: proof.includeSearchPaths,
        overlayOrder: proof.overlayOrder, platformVersionId:inspected.platformVersionId, projectLayers:proof.projectLayers, preprocessing:proof.preprocessing, declaredBuildInputs:proof.declaredBuildInputs, members }, auth, { createdByUserId: auth.user.id, domain: attribution }, { reviewedSource: proof.continuity, preparedSources: inspected.resolved?.preprocessing });
      if (revision.status !== "resolved") conflict("文件组成无法构建，所有变更已回滚。");
      reportDtsStage("evidence", { nodes: nodes.length });
      if(snapshot)await produceDtsReviewEvidenceInTransaction(tx,db,storage,auth,revision.id);
      revisionId = revision.id;
    } else {
      revisionId = randomUUID();
      await insertConfigRevision(tx, { id: revisionId, organizationId: parameterOrganizationId(auth), projectId: input.projectId,
        configSetId: input.configSetId, revisionNumber: await nextConfigRevisionNumber(tx, input.configSetId), status: "resolved", attribution });
      await insertConfigRevisionMembers(tx, revisionId, members);
    }
    reportDtsStage("bindings", { retained: proof.cohort.length, total: proof.newProperties.length });
    const observed = proof.cohort.length ? await listObservedProperties(asValueClient(tx), revisionId) : [];
    // Preserve first-match lookup order for the exact observed source.
    const bySource = new Map(observed.map(row => [JSON.stringify([row.fileId,row.logicalNodeId,row.propertyKey]),row] as const).reverse());
    const restorationsByBinding = new Map(proof.restorations?.map(row => [row.bindingId,row] as const).reverse());
    const targetsByBinding = new Map(proof.targets.map(row => [row.bindingId,row] as const).reverse());
    const proposedVersions = new Map(proof.members.map(row => [row.fileId,row.fileVersionId]));
    const auditRef = randomUUID(), results = [];
    for (const entry of proof.cohort) {
      const restoration = restorationsByBinding.get(entry.bindingId);
      if (restoration) {
        const property = bySource.get(JSON.stringify([restoration.fileId,restoration.logicalNodeId,restoration.propertyName]));
        const pinned = snapshots.get(restoration.catalogReleaseId);
        if (!property || !pinned) conflict("恢复参数缺少实际来源或固定定义，所有变更已回滚。");
        const restored = await applySourceRestoration(tx, { organizationId: parameterOrganizationId(auth), projectId: input.projectId, configSetId: input.configSetId }, restoration,
          { requestId, configRevisionId: revisionId, auditRef }, pinned, property);
        results.push({ ...restored, kind: "changed" });
        await tx.query(`update public.project_parameter_value_change_targets set applied_value_id=$3,applied_history_event_id=$4,
          applied_source_pin_id=$5,applied_file_version_id=$6 where request_id=$1 and binding_id=$2`,
        [requestId,entry.bindingId,restored.newValueId,restored.historyEventId,restored.sourcePinId,restored.fileVersionId]);
        continue;
      }
      const currentBinding = await readOwnedCurrentBinding(tx, { organizationId: parameterOrganizationId(auth), projectId: input.projectId, bindingId: entry.bindingId, lock: true });
      const old = await readOwnedProjectValueIdentity(tx, { organizationId: parameterOrganizationId(auth), projectId: input.projectId, bindingId: entry.bindingId, projectValueId: entry.oldValueId });
      const pinned = snapshots.get(entry.catalogReleaseId);
      if (!old || currentBinding.status !== "current" || currentBinding.binding.currentValueId !== entry.oldValueId || !pinned) conflict("参数当前值已变化，所有变更已回滚。");
      const change = targetsByBinding.get(entry.bindingId), deleted = change?.action === "delete";
      const afterFileId = change?.afterFileId ?? entry.fileId;
      const afterFileVersionId = versionIds.get(afterFileId) ?? proposedVersions.get(afterFileId) ?? (deleted&&(proof.sharedRemoval||proof.platformBaseline)?entry.fileVersionId:undefined);
      if(!afterFileVersionId)conflict("参数来源缺少精确的文件版本，所有变更已回滚。");
      const property = entry.format === "dts" && !deleted ? bySource.get(JSON.stringify([afterFileId,entry.logicalNodeId,entry.propertyName])) : null;
      if (entry.format === "dts" && !deleted && !property) conflict("参数来源未完整生成，所有变更已回滚。");
      const payload = change?.payload ?? old.value.payload;
      const appended = await appendProjectValue(asValueClient(tx), { snapshot: pinned, binding: { ...currentBinding.binding, catalogRelease: pinned.release },
        definitionRevisionId: currentBinding.binding.effectiveRevisionId, expectedTip: ProjectValueId(entry.oldValueId),
        source: { sourceRef: old.value.source.sourceRef, configRevisionId: revisionId }, payload,
        valueState: deleted ? "deleted" : "present", sourceCommit: { requestId, auditRef, derived: !change } });
      if (!appended.ok) conflict(`参数同步失败：${appended.error.kind}；所有变更已回滚。`);
      const locator = entry.format === "json" ? entry.locator : deleted ? { kind: "dts-source-absence",
        basePropertyOccurrenceId: entry.locator.propertyOccurrenceId, baseNodeOccurrenceId: entry.locator.nodeOccurrenceId,
        baseFileVersionId: entry.fileVersionId, fileVersionId: afterFileVersionId, propertyName: entry.propertyName, logicalNodeId: entry.logicalNodeId! }
        : { kind: "dts-property", propertyOccurrenceId: property!.propertyOccurrenceId, nodeOccurrenceId: property!.nodeOccurrenceId,
          fileVersionId: afterFileVersionId, propertyName: entry.propertyName };
      const sourcePinId = randomUUID();
      let deletionProof = null;
      if (deleted) {
        const versions = (await tx.query<{before: string; after: string}>(`select before_version.checksum as before,after_version.checksum as after
          from parameter_catalog.project_value_source_pins prior
          join public.project_parameter_file_versions before_version on before_version.id=prior.file_version_id and before_version.file_id=prior.file_id
          join public.project_parameter_file_versions after_version on after_version.id=$2 and after_version.file_id=prior.file_id
          where prior.id=$1 and prior.file_version_id=$3 and prior.file_id=$4 and prior.binding_id=$5
            and prior.organization_id=$6 and prior.project_id=$7 and prior.value_state='present'`,
          [entry.sourcePinId,afterFileVersionId,entry.fileVersionId,afterFileId,entry.bindingId,parameterOrganizationId(auth),input.projectId])).rows[0];
        if (!versions) conflict("删除参数缺少精确的前后来源版本，所有变更已回滚。");
        deletionProof = { kind:"dts-source-absence-v1", scannerVersion:"dts-config-v1",
          beforeValueDigest:`sha256:${old.value.valueDigest.replace(/^sha256:/, "")}`,
          beforeSourceDigest:`sha256:${versions.before.replace(/^sha256:/, "")}`,
          afterSourceDigest:`sha256:${versions.after.replace(/^sha256:/, "")}` };
      }
      await tx.query(`insert into parameter_catalog.project_value_source_pins
        (id,project_value_id,binding_id,definition_id,organization_id,project_id,source_occurrence_id,config_revision_id,file_id,file_version_id,
         format,property_occurrence_id,locator,locator_digest,value_state,base_source_pin_id,delete_request_id,delete_proof)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,$16,$17,$18::jsonb)`,
        [sourcePinId, appended.value.currentTip, entry.bindingId, entry.definitionId, parameterOrganizationId(auth), input.projectId,
          entry.sourceOccurrenceId, revisionId, afterFileId, afterFileVersionId, entry.format, property?.propertyOccurrenceId ?? null,
          JSON.stringify(locator), `sha256:${sourceRevisionDigest(locator)}`, deleted ? "deleted" : "present", deleted ? entry.sourcePinId : null,
          deleted ? requestId : null, deletionProof ? JSON.stringify(deletionProof) : null]);
      const historyEventId = deriveHistoryEventId({ bindingId: entry.bindingId, oldCurrentValueId: entry.oldValueId, newCurrentValueId: appended.value.currentTip });
      results.push({ bindingId: entry.bindingId, oldValueId: entry.oldValueId, newValueId: appended.value.currentTip, sourcePinId,
        historyEventId, kind: deleted ? "deleted" : change ? "changed" : "derived" });
      if (change) await tx.query(`update public.project_parameter_value_change_targets set applied_value_id=$3,applied_history_event_id=$4,
        applied_source_pin_id=$5,applied_file_version_id=$6 where request_id=$1 and binding_id=$2`,
      [requestId, entry.bindingId, appended.value.currentTip, historyEventId, sourcePinId, afterFileVersionId]);
    }
    if (snapshot && proof.newProperties.length) await syncPublishedCatalogProjectValuesInTransaction(asValueClient(tx), snapshot, {
      organizationId: parameterOrganizationId(auth), projectId: input.projectId, configSetId: input.configSetId, configRevisionId: revisionId,
      onBatch: (completed, total) => reportDtsStage("bindings", { completed, total, retained: proof.cohort.length }),
      selectPropertyOccurrenceIds: rows => {
        const byIdentity = new Map(rows.map(row => [JSON.stringify([row.fileId, row.logicalNodeId, row.propertyKey]), row]));
        return proof.newProperties.map(planned => {
          const actual = byIdentity.get(JSON.stringify([planned.fileId, planned.logicalNodeId, planned.propertyName]));
          if (!actual || !sameSourceRevision(rawTextToPayload(actual.propertyKey, actual.rawText), planned.payload))
            conflict("新增参数与预览不一致。");
          return actual.propertyOccurrenceId;
        });
      }
    });
    if (proof.json && snapshot) await registerCanonicalJsonSource(tx, storage, auth, snapshot, { projectId: input.projectId,
      configSetId: input.configSetId, fileId: target.fileId, fileVersionId, ...proof.json,
      invocation: security.invocation, requestId: security.requestId, refusalSink: security.refusalSink });
    const jsonCorrection = proof.jsonCorrection && inspected.checkedJson && inspected.organizationSnapshot
      ? await writeCheckedJsonInstance(tx, inspected.organizationSnapshot, {
        organizationId: parameterOrganizationId(auth), projectId: input.projectId, configSetId: input.configSetId,
        fileId: target.fileId, fileVersionId, configRevisionId: revisionId, rootPointer: proof.jsonCorrection.rootPointer
      }, inspected.checkedJson).then(result => ({ previousOccurrenceId: proof.jsonCorrection!.previousOccurrenceId,
        successorOccurrenceId: result.occurrenceId, bindingIds: result.bindings.map(binding => binding.id) })) : undefined;
    const receipt = { requestId, configRevisionId: revisionId, fileId: target.fileId, fileVersionId,
      ...(proof.projectSourceDraft ? { projectSourceVersions: proof.projectSourceDraft.versions } : {}),
      ...(proof.pathCorrection ? { pathCorrection: proof.pathCorrection } : {}),
      ...(jsonCorrection ? { jsonCorrection } : {}),
      ...(proof.sharedComposition?{derivedSources:derived.map(source=>({fileId:source.fileId,fileVersionId:versionIds.get(source.fileId)!}))}:{}),
      ...(proof.platformBaseline ? { rootFileVersionId:proof.platformBaseline.configFileVersionId } : proof.rootEdit ? { rootFileVersionId: versionIds.get(proof.rootEdit.fileId) }
        : proof.initializeRoot && derived.length ? { rootFileVersionId: fileVersionId } : {}), sourceRevisionProofDigest: proof.proofDigest, results };
    await writeTrustedAuditEventInTx(asAuditTx(tx), { id: auditRef, invocation: security.invocation, app: "parameters", kind: "parameter-topology-governance",
      action: "value-change-applied", severity: "Medium", projectId: input.projectId, targetType: "project-parameter-value-change-request", targetId: requestId,
      metadata: { applicationMode: "administrator_direct", appliedByUserId: auth.user.id, requestKind: "member_addition", operation: proof.projectSourceDraft ? "apply_project_sources" : proof.platformBaseline ? proof.baseConfigRevisionId ? "switch_platform" : "initialize_platform" : proof.jsonCorrection ? "correct_json_instance" : proof.pathCorrection ? "correct_source_path" : proof.sharedConversion?"convert_private_shared":proof.sharedRemoval?"remove_shared_reference":proof.sharedSwitch?"switch_shared_version":proof.initializeRoot ? "initialize_root" : input.setAsRoot ? "set_root" : "add_member",
        restoredParameters: proof.restorations?.length ?? 0, configSetId: input.configSetId, result: receipt }, traceId: security.requestId });
    if (candidate) await tx.query("update public.project_parameter_file_candidates set status='active',activated_at=now(),activated_by_user_id=$2,activated_version_id=$3 where id=$1 and status='ready'",
      [candidate.id, auth.user.id, fileVersionId]);
    await tx.query(`update public.project_parameter_value_change_requests set status='approved',apply_outcome='committed',applied_at=now(),
      applied_audit_ref=$2,applied_file_version_ids=$3::jsonb,applied_source_result=$4::jsonb,updated_at=now() where id=$1 and status='pending'`,
    [requestId, auditRef, JSON.stringify([...versionIds.values()].length ? [...versionIds.values()] : [fileVersionId]), JSON.stringify(receipt)]);
    if (jsonCorrection) await tx.query(`insert into parameter_catalog.json_instance_corrections
      (previous_occurrence_id,successor_occurrence_id,request_id) values ($1,$2,$3)`,
    [jsonCorrection.previousOccurrenceId, jsonCorrection.successorOccurrenceId, requestId]);
    if(intent)await tx.query("update public.member_addition_intents set status='applied' where id=$1 and status='pending'",[intent.id]);
    reportDtsStage("commit", { files: members.length, nodes: nodes.length, bindings: proof.newProperties.length });
    return receipt;
  });
  try {
    const preparation = await run("prepare");
    if (!("validate" in preparation)) return preparation;
    await preparation.validate?.(pin.capture);
    const result = await run("commit", preparation.prepared);
    if ("validate" in result) throw new Error("Missing member addition receipt");
    return result;
  } catch (error) { rethrowSourceTransactionError(error); }
}
