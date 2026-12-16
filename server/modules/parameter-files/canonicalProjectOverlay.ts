import type { Queryable } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import { parseDts, resolveDtsConfigSetAsync, type DtsDocument, type DtsNodeCst } from "../dts";
import { indentDtsRawValueForWriteback } from "../dts/rawValueWriteback";
import { loadDtsPlatformMounts } from "../parameter-topology/platformComposition";
import { isStructuralPropertyKey } from "../parameter-topology/parameterSurface";
import type { CanonicalSourceManifest, loadPinnedDtsProperty } from "./canonicalSource";
import { DTS_OVERLAY_ROLES } from "./sourceVersion";

type Member = CanonicalSourceManifest["members"][number];

function targetRequired(): never {
  throw new ApiError("CONFLICT", "请在此项目配置中添加可写的 DTS 覆盖文件，并将它加入覆盖顺序后再保存草稿。", {
    reason: "project-override-target-required"
  });
}

/** Choose from the frozen product build, never from a project-wide filename search. */
export function writableParameterFile<T extends Pick<Member, "role" | "format" | "sourceName" | "sharedReference">>(
  manifest: { members: readonly T[]; entryFile: string | null; overlayOrder: readonly string[]; platformVersionId?: string | null },
  origin?: T
): T {
  const overlays = manifest.overlayOrder.flatMap(name => manifest.members.filter(member =>
    member.sourceName === name && DTS_OVERLAY_ROLES.has(member.role) && member.format === "dts"
    && !member.sharedReference && /\.dts$/iu.test(member.sourceName)));
  const target = overlays.find(member => member === origin) ?? overlays.at(-1);
  if (target) return target;
  const base = origin ?? manifest.members.find(member => member.sourceName === manifest.entryFile);
  if (!base || base.sharedReference || manifest.platformVersionId || manifest.overlayOrder.length
    || base.sourceName !== manifest.entryFile || base.role !== "base" || base.format !== "dts" || !/\.dts$/iu.test(base.sourceName)) targetRequired();
  return base;
}

export function projectParameterOverlay(manifest: CanonicalSourceManifest): Member | undefined {
  if (manifest.format !== "dts") return undefined;
  const origin = manifest.members.find(member => member.fileId === manifest.fileId);
  const file = writableParameterFile(manifest, origin);
  if (file.role !== "base") return file;
  if (!origin) targetRequired();
  return undefined;
}

export function nextOverlayFragment(roots: readonly DtsNodeCst[]) {
  const occupied = new Set(roots.filter(root => root.isOverlayRoot).flatMap(root => root.children.flatMap(child =>
    child.kind === "node" && child.name === "fragment" ? [child.unitAddress] : [])));
  let index = roots.length; // dtc also numbers the shorthand references from zero.
  while (occupied.has(String(index))) index++;
  return index;
}

export function appendProjectParameter(source: string, nodePath: string, declaration: string, fragment?: number) {
  // The effective logical path distinguishes instances with the same compatible and property name.
  if (fragment === undefined) return source + `\n&{${nodePath}} {\n\t${declaration}\n};\n`;
  return source + `\n/ {\n\tfragment@${fragment} {\n\t\ttarget-path = ${JSON.stringify(nodePath)};\n\t\t__overlay__ {\n\t\t\t${declaration}\n\t\t};\n\t};\n};\n`;
}

export function canonicalDraftMembers(manifest: CanonicalSourceManifest, overlay?: Member) {
  const fileId = overlay?.fileId ?? manifest.fileId;
  return manifest.members.map(member => ({
    ...member, configSetId: manifest.configSetId, isCandidateFile: member.fileId === fileId,
    ...(member.fileId === overlay?.fileId ? { projectParameterOverlay: true as const } : {})
  })).sort((left, right) => left.fileId < right.fileId ? -1 : left.fileId > right.fileId ? 1 : 0);
}

/** Unmarked requests predate this write mode or came from the original pinned-file workflow. */
export function frozenProjectParameterOverlay(manifest: CanonicalSourceManifest, members: unknown): Member | undefined {
  if (!Array.isArray(members) || !members.some(member => member?.projectParameterOverlay === true)) return undefined;
  return projectParameterOverlay(manifest) ?? targetRequired();
}

function stale(): never {
  throw new ApiError("CONFLICT", "参数来源与当前修订不一致，请刷新配置来源后重新保存。", { reason: "override-origin-ambiguous" });
}

/** Reconstruct the same one-property patch from immutable inputs at save and review. */
export async function renderProjectParameterOverlay(db: Queryable, manifest: CanonicalSourceManifest,
  contents: ReadonlyArray<{ content: string }>, overlay: Member, rawText: string,
  pinned: Awaited<ReturnType<typeof loadPinnedDtsProperty>>) {
  const name = pinned.property_name;
  if (isStructuralPropertyKey(name)) {
    throw new ApiError("VALIDATION_FAILED", "此属性需要通过节点操作或项目源码编辑。", { reason: "structural-property" });
  }
  const declaration = rawText ? `${name} = ${rawText};` : `${name};`;
  let probe: DtsDocument;
  try {
    probe = parseDts(`/ { ${declaration} };`);
  } catch {
    throw new ApiError("VALIDATION_FAILED", "请输入单个有效的 DTS 属性值。");
  }
  const item = probe.topLevel[0]?.children[0];
  if (probe.topLevel.length !== 1 || probe.directives.length || probe.topLevel[0]!.children.length !== 1
    || item?.kind !== "property" || item.name !== name || item.rawText !== rawText) {
    throw new ApiError("VALIDATION_FAILED", "请输入单个有效的 DTS 属性值。");
  }
  if (!manifest.entryFile || !pinned.logical_node_locator.startsWith("/")) stale();
  const files = new Map(manifest.members.flatMap((member, index) => member.format === "dts" ? [[member.sourceName,
    { content: contents[index]!.content, fileVersionId: member.fileVersionId }] as const] : []));
  const platformPackageMounts = await loadDtsPlatformMounts(db, manifest.organizationId, manifest.platformVersionId, manifest.configRevisionId);
  const input = { entryFile: manifest.entryFile, includeSearchPaths: manifest.includeSearchPaths, overlayOrder: manifest.overlayOrder,
    defines: manifest.preprocessing?.defines ?? manifest.declaredBuildInputs?.defines, platformPackageMounts, requireExactOrigins: true, files };
  let nextFragment: number | undefined;
  const before = await resolveDtsConfigSetAsync({ ...input, preprocessing: manifest.preprocessing,
    onExplicitOverlay(fileName, roots) {
      if (fileName !== overlay.sourceName) return;
      nextFragment = nextOverlayFragment(roots);
    }
  });
  const node = before.effective.nodesByLocator.get(pinned.logical_node_locator);
  const property = node?.properties.get(name);
  const origin = property?.sourceChain.at(-1);
  const originMember = manifest.members.find(member => member.fileId === manifest.fileId && member.fileVersionId === manifest.fileVersionId);
  if (before.diagnostics.some(issue => issue.severity === "error") || !node || node.deleted || !property || property.deleted
    || !origin || !originMember || origin.fileName !== originMember.sourceName) stale();
  const span = origin.origin;
  if (!span || span.fileVersionId !== originMember.fileVersionId || span.start !== pinned.start_offset || span.end !== pinned.end_offset) stale();
  const source = files.get(overlay.sourceName)!.content;
  let after: string;
  if (originMember.fileId === overlay.fileId) {
    // Splice only the exact value. In particular, keep macros and comments elsewhere in this overlay byte-identical.
    const original = source.slice(span.start, span.end);
    if (!property.rawText || !rawText) {
      if (!property.rawText && !rawText) after = source;
      else if (!property.rawText && original.trim() === name) after = source.slice(0, span.end) + ` = ${rawText}` + source.slice(span.end);
      else throw new ApiError("CONFLICT", "属性声明形式已变化，请在项目源码中核对。", { reason: "override-origin-ambiguous" });
    } else {
      if (span.mode === "expanded-v1" && original !== property.rawText) stale();
      after = source.slice(0, span.start) + indentDtsRawValueForWriteback(rawText, source, span.start, original) + source.slice(span.end);
    }
  } else {
    after = appendProjectParameter(source, node.nodeLocator, declaration, nextFragment);
  }
  files.set(overlay.sourceName, { content: after, fileVersionId: overlay.fileVersionId });
  const resolved = await resolveDtsConfigSetAsync(input);
  const updatedNode = resolved.effective.nodesByLocator.get(node.nodeLocator);
  const updated = updatedNode?.properties.get(name);
  if (resolved.diagnostics.some(issue => issue.severity === "error") || !updatedNode || updatedNode.deleted || !updated || updated.deleted
    || updated.sourceChain.at(-1)?.fileName !== overlay.sourceName || updated.normalizedValue !== item.normalizedValue) {
    throw new ApiError("CONFLICT", "项目覆盖未产生预期的参数值，请核对配置修订和覆盖顺序。", { reason: "project-override-ineffective" });
  }
  return { after, document: resolved.preprocessing?.originalDocuments.get(overlay.sourceName),
    nodePaths: new Set(resolved.effective.nodesByLocator.keys()) };
}
