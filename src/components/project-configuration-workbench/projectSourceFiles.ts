import { configSetPackageLimits, configSetPackageManifestName } from "@wiseeff/dto-schemas";
import { isPluginOverlay } from "@/domain/dts/isPluginOverlay";
import { isProjectSourcePath, projectOverlayExtension, projectSourceExtension } from "@/domain/dts/projectSourcePath";
import { dtsSourceCapacity, dtsSourceCapacityProblem } from "@/domain/dts/sourceCapacity";
import { projectSourcesManifestName, projectSourcesManifestSchema } from "@/domain/dts/projectSourcesArchive";
import { createGovernanceIdempotencyKey } from "@/features/parameter-catalog-governance/governanceState";
import { selectedMemberPath } from "@/features/shared-dtsi/sharedDtsiMembers";
import type { ProjectSourceDraft, ProjectSourceDraftSave } from "@/infrastructure/http/projectSourceDraftClient";

export type EditableProjectSource = ProjectSourceDraftSave["members"][number] & {key: string};
export type ImportedProjectSource = Pick<EditableProjectSource, "sourceName" | "content"> & {role?: "overlay" | "include"};

export function editableSources(draft: ProjectSourceDraft): EditableProjectSource[] {
  return draft.members.map(member => ({...member, key: member.id}));
}

/** Preserve stable file identities on replacement and keep ambiguous new paths editable until resolved. */
export function mergeProjectSources(current: EditableProjectSource[], incoming: ImportedProjectSource[]) {
  const slots = new Map(current.map((file, index) => [file.sourceName.normalize("NFC"), index]));
  const result = [...current];
  let firstKey = "", replaced = 0;
  for (const file of incoming) {
    const path = file.sourceName.normalize("NFC");
    const slot = slots.get(path);
    const previous = slot === undefined ? undefined : result[slot];
    const next: EditableProjectSource = {
      ...previous, sourceName: file.sourceName, content: file.content,
      role: file.role ?? previous?.role ?? "include", key: previous?.key ?? createGovernanceIdempotencyKey(),
    };
    firstKey ||= next.key;
    if (slot === undefined) result.push(next);
    else {
      result[slot] = next;
      slots.delete(path);
      replaced++;
    }
  }
  if (!result.some(file => file.role === "overlay")) {
    const entries = result.filter(file => projectOverlayExtension.test(file.sourceName) && isPluginOverlay(file.content));
    if (entries.length === 1) {
      const index = result.indexOf(entries[0]!);
      result[index] = {...result[index]!, role: "overlay"};
    }
  }
  return {members: result, firstKey, replaced};
}

function pathConflict(paths: Set<string>) {
  for (const path of paths) {
    for (let i = path.indexOf("/"); i !== -1; i = path.indexOf("/", i + 1)) {
      const parent = path.slice(0, i);
      if (paths.has(parent)) return parent + " 同时被用作文件和目录。";
    }
  }
  return "";
}

export function draftInputError(files: ImportedProjectSource[], required: string[]) {
  if (files.length > dtsSourceCapacity.maxFiles) return "本配置有 " + files.length + " 个项目源码文件，上限为 " + dtsSourceCapacity.maxFiles + " 个。";
  const seen = new Set<string>();
  for (const file of files) {
    if (!isProjectSourcePath(file.sourceName)) return "请为每个项目文件填写有效的 DTS、DTSI、DTSO 或头文件相对路径。";
    if (file.role === "overlay" && !projectOverlayExtension.test(file.sourceName)) return "产品入口须为 .dts 或 .dtso 文件。";
    const key = file.sourceName.normalize("NFC");
    if (seen.has(key)) return "项目文件路径重复，请为同名文件补齐各自的目录：" + file.sourceName;
    seen.add(key);
  }
  if (files.filter(file => file.role === "overlay").length > 1) return "请为本配置选择一个产品入口。";
  if (required.some(path => !isProjectSourcePath(path))) return "请检查项目必备文件的相对路径。";
  const requiredPaths = new Set(required);
  if (requiredPaths.size !== required.length) return "项目必备文件清单含有重复路径。";
  return pathConflict(seen) || pathConflict(requiredPaths);
}

export function directoryImportError(files: EditableProjectSource[], incoming: ImportedProjectSource[]) {
  const paths = new Set(incoming.map(file => file.sourceName));
  if (new Set(files.map(file => file.sourceName.normalize("NFC"))).size !== files.length) return "请先处理草稿中的重复路径。";
  const combined = [...files.filter(file => !paths.has(file.sourceName)), ...incoming];
  const problem = draftInputError(combined, []);
  if (problem) return problem;
  const encoder = new TextEncoder();
  const bytes = combined.reduce((sum, file) => sum + encoder.encode(file.content).byteLength, 0);
  return dtsSourceCapacityProblem("项目私有源码", combined.length, bytes);
}

export async function readProjectSourceSelection(files: File[], directory: boolean): Promise<{
  members: ImportedProjectSource[]; ignored: number; directoryName?: string; platformVersionId?: string; requiredPrivatePaths?: string[];
}> {
  const supported = files.filter(file => projectSourceExtension.test(file.name));
  const ignored = files.length - supported.length;
  const {maxFileBytes} = configSetPackageLimits;
  const size = supported.reduce((sum, file) => sum + file.size, 0);
  const oversized = supported.find(file => file.size > maxFileBytes);
  if (oversized) throw new Error(oversized.name + " 的大小为 " + oversized.size + " 字节，单文件上限为 " + maxFileBytes + " 字节。");
  const capacityProblem = dtsSourceCapacityProblem("项目私有源码", supported.length, size);
  if (capacityProblem) throw new Error(capacityProblem);
  const root = directory ? files[0]?.webkitRelativePath?.split("/")[0] ?? "" : undefined;
  const manifest = directory ? files.find(file => file.name === projectSourcesManifestName && selectedMemberPath(file, root) === projectSourcesManifestName) : undefined;
  if (directory && files.some(file => file.name === configSetPackageManifestName && selectedMemberPath(file, root) === configSetPackageManifestName)) {
    throw new Error("此目录含完整配置清单。请导入完整配置 ZIP，以按记录区分平台来源和私有文件。");
  }
  async function read(file: File) {
    const sourceName = selectedMemberPath(file, root);
    if (!sourceName || !isProjectSourcePath(sourceName)) throw new Error("无法识别相对路径：" + (file.webkitRelativePath || file.name));
    const bytes = await file.arrayBuffer();
    try {
      const content = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(bytes);
      return {sourceName, content};
    } catch {
      throw new Error(sourceName + " 不是有效的 UTF-8 源码文件。");
    }
  }
  const members: ImportedProjectSource[] = [];
  for (let index = 0; index < supported.length; index += 32) {
    members.push(...await Promise.all(supported.slice(index, index + 32).map(read)));
  }
  if (manifest) {
    if (manifest.size > configSetPackageLimits.maxManifestBytes) throw new Error("项目源码清单超过大小上限。");
    let json: unknown;
    try { json = JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(await manifest.arrayBuffer())); }
    catch {throw new Error("项目源码清单需要有效的 UTF-8 JSON。");}
    const parsed = projectSourcesManifestSchema.safeParse(json);
    if (!parsed.success) throw new Error("项目源码清单中的路径、文件用途或平台版本无效。");
    const byPath = new Map(members.map(member => [member.sourceName,member]));
    if (parsed.data.members.length !== members.length || new Set(parsed.data.members.map(item => item.sourceName)).size !== members.length)
      throw new Error("解压目录与项目源码清单的文件列表不一致。");
    const restored = parsed.data.members.map(row => {
      const member = byPath.get(row.sourceName);
      if (!member) throw new Error("解压目录中缺少清单文件：" + row.sourceName);
      return {...member, role:row.role};
    });
    return {members:restored, ignored:ignored - 1, requiredPrivatePaths:parsed.data.requiredPrivatePaths, platformVersionId:parsed.data.platformVersionId};
  }
  // A loose directory belongs to the project path. Only a restored manifest owns its root.
  if (directory && !root) throw new Error("未能读取所选目录名，请重新选择目录。");
  return {members, ignored, directoryName: root};
}
