import { z } from "zod";
import { projectSourceExtension } from "../../../src/domain/dts/projectSourcePath";
import { projectSourcesManifestName } from "../../../src/domain/dts/projectSourcesArchive";
import { readPrivateProjectSourceArchive } from "./platformSourceArchive";
import type { Database } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import type { RouteRequest, WiseEffRouter } from "../../shared/http/router";
import type { TrustedRefusalAuditSink } from "../audit/trustedRefusalSink";
import { createUserInvocation } from "../auth/trustedInvocation";
import type { AuthContext } from "../auth/types";
import { configSetPackageLimits, configSetPackageManifestName } from "../contracts/dtoSchemas/configSetPackage";
import { projectSourceArchiveInputSchema, projectSourceDraftDiscardSchema, projectSourceDraftSaveSchema,
  type ProjectSourceArchivePreview } from "../contracts/dtoSchemas/projectSourceDraft";
import { analysisCaseArchiveLimits, AnalysisCaseArchiveError, readBoundedZipArchive } from "../logs/analysisCaseArchive";
import type { ObjectStore } from "../logs/objectStore";
import { parameterInvocation, parameterOrganizationId, parameterRequestAccess } from "../parameters/operatingScope";
import { requireCanonicalUserInvocation } from "./canonicalSource";
import { readPlatformProjectSourceArchive } from "./configSetPackage";
import { editProjectSourceDraft, validateProjectSourceMembers } from "./projectSourceDraft";
import { requireCurrentSourceAdministrator } from "./sourceRevisionService";

export async function inspectProjectSourceArchive(archive: z.infer<typeof projectSourceArchiveInputSchema>["archive"]): Promise<ProjectSourceArchivePreview> {
  let files: Map<string, Buffer>;
  try {
    files = await readBoundedZipArchive(Buffer.from(archive.contentBase64, "base64"), { ...analysisCaseArchiveLimits,
      maxFiles: configSetPackageLimits.maxFiles + 1, maxFileBytes: configSetPackageLimits.maxManifestBytes,
      maxCompressedBytes: configSetPackageLimits.maxArchiveBytes,
      maxUnpackedBytes: configSetPackageLimits.maxTotalBytes + configSetPackageLimits.maxManifestBytes });
  } catch (error) {
    if (error instanceof AnalysisCaseArchiveError) throw new ApiError("VALIDATION_FAILED", error.message, { problems: error.problems });
    throw error;
  }
  if (files.has(configSetPackageManifestName)) return readPlatformProjectSourceArchive(files);
  if (files.has(projectSourcesManifestName)) return readPrivateProjectSourceArchive(files);
  const members: ProjectSourceArchivePreview["members"] = [], ignored: string[] = [];
  let total = 0;
  for (const [sourceName, bytes] of files) {
    if (/\.zip$/iu.test(sourceName)) throw new ApiError("VALIDATION_FAILED", `${sourceName}：不支持嵌套 ZIP。`);
    total += bytes.length;
    if (!projectSourceExtension.test(sourceName)) { ignored.push(sourceName); continue; }
    let content: string;
    try { content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
    catch { throw new ApiError("VALIDATION_FAILED", `${sourceName} 必须采用 UTF-8 编码。`); }
    members.push({ sourceName, content });
  }
  if (!members.length || members.length > configSetPackageLimits.maxFiles || total > configSetPackageLimits.maxTotalBytes) {
    throw new ApiError("VALIDATION_FAILED", `ZIP 包含 ${members.length} 个源码和 ${total} 字节，须有 1 至 ${configSetPackageLimits.maxFiles} 个源码且解压后最多 ${configSetPackageLimits.maxTotalBytes} 字节。`);
  }
  validateProjectSourceMembers(members.map(member => ({ ...member, role: "include" })), []);
  return { members, ignored };
}

export function registerProjectSourceDraftRoutes(router: WiseEffRouter, options: {
  db?: Database; objectStore?: ObjectStore; getCurrentAuthContext: (request: RouteRequest) => Promise<AuthContext> | AuthContext;
}, sink?: TrustedRefusalAuditSink) {
  const route = "/api/v1/projects/:projectId/config-sets/:configSetId/project-sources";
  async function handle(request: RouteRequest, operation: "read" | "save" | "discard" | "archive") {
    if (!options.db || !options.objectStore || !sink) throw new ApiError("INTERNAL_ERROR", "Configuration source storage and refusal auditing are required.");
    const scope = z.object({ projectId: z.string().min(1), configSetId: z.string().min(1) }).parse(request.params);
    const auth = await parameterRequestAccess(options.db, createUserInvocation(await options.getCurrentAuthContext(request)), request);
    const security = { invocation: parameterInvocation(auth) ?? createUserInvocation(auth), requestId: request.requestId, refusalSink: sink };
    if (operation === "archive") {
      const body = projectSourceArchiveInputSchema.safeParse(request.body);
      if (!body.success) throw new ApiError("VALIDATION_FAILED", "请选择大小在限制内的 ZIP 文件。");
      await requireCanonicalUserInvocation(auth, security, { projectId: scope.projectId, operation: "project source archive preview",
        targetType: "dts-config-set", targetId: scope.configSetId });
      await options.db.transaction(async tx => {
        await requireCurrentSourceAdministrator(tx, auth, scope.projectId);
        if (!(await tx.query("select 1 from public.dts_config_set where organization_id=$1 and project_id=$2 and id=$3",
          [parameterOrganizationId(auth), scope.projectId, scope.configSetId])).rowCount) throw new ApiError("NOT_FOUND", "目标配置不存在或不属于当前项目。");
      });
      return { status: 200, body: await inspectProjectSourceArchive(body.data.archive) };
    }
    const parsed = operation === "save" ? projectSourceDraftSaveSchema.safeParse(request.body)
      : operation === "discard" ? projectSourceDraftDiscardSchema.safeParse(request.body) : undefined;
    if (parsed && !parsed.success) throw new ApiError("VALIDATION_FAILED", "项目源码草稿输入无效，请核对文件、路径及数量。", { issues: parsed.error.issues });
    const item = await editProjectSourceDraft(options.db, options.objectStore, auth, scope, security, parsed?.data);
    return { status: 200, body: { item } };
  }
  router.get(route, request => handle(request, "read"));
  router.put(route, request => handle(request, "save"));
  router.delete(route, request => handle(request, "discard"));
  router.post(`${route}/archive-preview`, request => handle(request, "archive"));
}
