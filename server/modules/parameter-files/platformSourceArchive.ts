import { createHash } from "node:crypto";
import { projectSourcesManifestName, projectSourcesManifestSchema } from "../../../src/domain/dts/projectSourcesArchive";
import { ApiError } from "../../shared/http/errors";
import { configSetPackageLimits as limits, configSetPackageManifestName, configSetSourcePackageSchema,
  type ConfigSetSourcePackage } from "../contracts/dtoSchemas/configSetPackage";
import type { ProjectSourceArchivePreview } from "../contracts/dtoSchemas/projectSourceDraft";
import { validateProjectSourceMembers } from "./projectSourceDraft";

type PlatformPackage = Exclude<ConfigSetSourcePackage, { schemaVersion: "wiseeff-config-set/v1" }>;
const invalid = (message: string): never => { throw new ApiError("VALIDATION_FAILED", message); };
export const sharedSourceArchiveName = (versionId: string, memberPath: string) => `shared/${versionId}/${memberPath}`;
export function decodeConfigSetText(bytes: Buffer, name: string) {
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { return invalid(`${name}：源码必须采用 UTF-8 编码。`); }
}

/** Validate the entire frozen inventory before exposing any editable file.
 * Only source text and logical paths enter a destination project. Frozen IDs
 * in an archive never grant access to a resource or create a new platform pin. */
export function projectArchiveContents(files: ReadonlyMap<string, Buffer>, manifest: PlatformPackage) {
  const count = files.size - Number(files.has(configSetPackageManifestName));
  if (count > limits.maxFiles || count !== manifest.members.length)
    invalid(`配置 ZIP 包含 ${count} 个源码，清单声明 ${manifest.members.length} 个，上限为 ${limits.maxFiles} 个。`);
  const overlays = manifest.overlayOrder;
  if (overlays.length !== 1 || !manifest.entryFile || overlays[0] === manifest.entryFile)
    invalid("平台配置包须有一个基础入口和一个独立的产品 overlay。");
  const expectedShared = new Map<string, {resourceId:string; filename:string; mountedName:string; checksum:string}>();
  const declaredPins = new Map(manifest.platformPins.map(pin => [pin.resourceId, pin]));
  if (declaredPins.size !== manifest.platformPins.length) invalid("归档的平台重复固定同一共享资源。");
  for (const resource of manifest.sharedClosure) {
    if (resource.direct) {
      const pin = declaredPins.get(resource.resourceId);
      if (pin?.versionId !== resource.versionId || pin.mountPath !== resource.mountPath) invalid("归档共享版本与平台固定版本不一致。");
      declaredPins.delete(resource.resourceId);
    }
    for (const member of resource.manifest.members) {
      const key = resource.versionId + "/" + member.id;
      if (expectedShared.has(key)) invalid("归档重复声明共享资源成员。");
      expectedShared.set(key, { resourceId:resource.resourceId, filename:member.sourceName, checksum:member.checksum,
        mountedName:resource.mountPath ? resource.mountPath + "/" + member.sourceName : member.sourceName });
    }
  }
  if (declaredPins.size) invalid("配置包缺少平台固定的共享资源。");
  const privateFiles: Array<{sourceName:string;content:string;role:"overlay"|"include"}> = [];
  const ignored: string[] = [], names = new Set<string>(), archived = new Set<string>();
  let base = false, overlay = false, total = 0;
  for (const member of manifest.members) {
    const scoped = "archivePath" in member ? member : undefined;
    const archivePath = scoped?.archivePath ?? member.sourceName;
    const archiveKey = archivePath.normalize("NFC"), sourceKey = member.sourceName.normalize("NFC");
    if (archived.has(archiveKey) || names.has(sourceKey) || archiveKey === configSetPackageManifestName)
      invalid(`${archivePath}：归档文件路径或编译来源路径重复。`);
    archived.add(archiveKey); names.add(sourceKey);
    const bytes = files.get(archivePath);
    if (!bytes) return invalid(`${archivePath}：归档缺少清单中的文件。`);
    total += bytes.length;
    if (bytes.length > limits.maxFileBytes || total > limits.maxTotalBytes)
      invalid(`${archivePath} 有 ${bytes.length} 字节（单个文件上限 ${limits.maxFileBytes}），已读取 ${total} 字节（源码总量上限 ${limits.maxTotalBytes}）。`);
    if (member.checksum !== `sha256:${createHash("sha256").update(bytes).digest("hex")}`)
      invalid(`${archivePath}：原始源码校验失败。`);
    const content = decodeConfigSetText(bytes, archivePath);
    let expectedName: string;
    if (member.shared) {
      const ref = member.shared, key = ref.versionId + "/" + ref.memberId, source = expectedShared.get(key);
      if (!source || source.checksum !== member.checksum || source.resourceId !== ref.resourceId || member.role === "base" ||
        member.sourceName === overlays[0] || member.format !== "dts" || scoped?.projectPath)
        return invalid(`${archivePath}：共享成员的来源、入口归属或校验与冻结资源不一致。`);
      if (!scoped && source.mountedName !== member.sourceName) invalid(`${archivePath}：共享成员挂载位置与归档不一致。`);
      expectedShared.delete(key);
      expectedName = sharedSourceArchiveName(ref.versionId, source.filename);
      ignored.push(archivePath);
    } else if (member.role === "base") {
      if (base || member.sourceName !== manifest.entryFile || member.format !== "dts" || scoped?.projectPath)
        invalid(`${archivePath}：平台基础入口归属冲突。`);
      base = true;
      expectedName = "platform/" + member.sourceName;
      ignored.push(archivePath);
    } else if (member.format === "json") {
      if (scoped?.projectPath || !member.sourceName.endsWith(".json")) invalid(`${archivePath}：附件格式与归属冲突。`);
      expectedName = "attachments/" + member.sourceName;
      ignored.push(archivePath);
    } else {
      const logical = scoped ? scoped.projectPath : member.sourceName;
      if (!logical) return invalid(`${archivePath}：缺少项目源码的原始相对路径。`);
      const isOverlay = member.sourceName === overlays[0];
      if (isOverlay && member.role !== "overlay") invalid(`${archivePath}：产品入口的清单角色不匹配。`);
      overlay ||= isOverlay;
      privateFiles.push({sourceName:logical, content, role:isOverlay ? "overlay" : "include"});
      expectedName = "project/" + logical;
    }
    if (scoped && archivePath !== expectedName) invalid(`${archivePath}：归档路径与来源归属不一致。`);
  }
  if (!base || !overlay || expectedShared.size) invalid("配置包缺少基础入口、产品 overlay 或已声明的共享成员。");
  const requiredPrivatePaths = manifest.schemaVersion === "wiseeff-config-set/v3" ? manifest.requiredPrivatePaths : [];
  validateProjectSourceMembers(privateFiles, requiredPrivatePaths);
  return {members:privateFiles, ignored, platformVersionId:manifest.platformVersionId, requiredPrivatePaths} satisfies ProjectSourceArchivePreview;
}

export function readPlatformProjectSourceArchive(files: Map<string, Buffer>) {
  const metadata = files.get(configSetPackageManifestName);
  if (!metadata || metadata.length > limits.maxManifestBytes) return invalid("配置 ZIP 的清单缺失或过大。");
  let json: unknown;
  try { json = JSON.parse(decodeConfigSetText(metadata, configSetPackageManifestName)); }
  catch { return invalid("配置导出清单不是有效 JSON。"); }
  const parsed = configSetSourcePackageSchema.safeParse((json as {sourcePackage?:unknown} | null)?.sourcePackage);
  if (!parsed.success) return invalid("配置包的来源清单无效，请重新导出原始源码。");
  if (parsed.data.schemaVersion === "wiseeff-config-set/v1") return invalid("此配置包采用独立入口，请在完整配置导入中打开。");
  return projectArchiveContents(files, parsed.data);
}

/** Source-only downloads can be staged before the first resolved revision. */
export function readPrivateProjectSourceArchive(files: ReadonlyMap<string, Buffer>) {
  const bytes = files.get(projectSourcesManifestName);
  if (!bytes || bytes.length > limits.maxManifestBytes) return invalid("项目源码清单缺失或过大。");
  let json: unknown;
  try { json = JSON.parse(decodeConfigSetText(bytes, projectSourcesManifestName)); }
  catch { return invalid("项目源码清单不是有效 JSON。"); }
  const parsed = projectSourcesManifestSchema.safeParse(json);
  if (!parsed.success) return invalid("项目源码清单中的相对路径、角色或平台版本无效。");
  const {members, requiredPrivatePaths, platformVersionId} = parsed.data;
  if (members.length + 1 !== files.size) invalid("项目源码 ZIP 的文件数量与清单不一致。");
  const restored = members.map(member => {
    const content = files.get(member.sourceName);
    if (!content || content.length > limits.maxFileBytes) return invalid(`${member.sourceName}：成员缺失或超过单文件上限。`);
    return {...member,content:decodeConfigSetText(content, member.sourceName)};
  });
  validateProjectSourceMembers(restored, requiredPrivatePaths);
  return {members:restored, ignored:[], requiredPrivatePaths, ...(platformVersionId && {platformVersionId})} satisfies ProjectSourceArchivePreview;
}
