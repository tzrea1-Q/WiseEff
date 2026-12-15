import type { ReactNode } from "react";

import type {
  ConfigSetRole,
  DtsExportConfigSetResult,
  DtsSourceLocator,
  DtsStructuralNode
} from "@/application/ports/DtsStructuredRepository";
import type {
  ParameterFileRepository,
  ProjectParameterFile,
  ProjectParameterFileVersion
} from "@/application/ports/ParameterFileRepository";
import type { DtsViewerFocusSpan } from "@/components/parameter-topology/ProjectPrimaryDtsViewer";
import { projectSourcesManifestName, projectSourcesManifestSchema } from "@/domain/dts/projectSourcesArchive";
import { generateSourceZip } from "@/domain/dts/sourceZip";

export const ROLE_LABELS: Record<ConfigSetRole, string> = {
  base: "基础",
  overlay: "覆盖层",
  charging: "充电",
  thermal: "温控",
  misc: "其他"
};

export type PendingConfirmation = {
  key: string;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  pendingLabel: string;
  tone: "primary" | "danger";
  run: () => Promise<void>;
};

export async function downloadExportBundle(
  configSetName: string,
  result: Pick<DtsExportConfigSetResult, "manifest" | "files">
): Promise<void> {
  const manifestName = "wiseeff-config-set-export-manifest.json";
  if (!result?.manifest || typeof result.manifest !== "object" || Array.isArray(result.manifest)
    || !Array.isArray(result.files) || result.files.length >= 0xffff) {
    throw new Error("导出内容无效，无法生成 ZIP 文件。");
  }
  const names = new Set([manifestName]);
  const directories = new Set<string>();
  for (const file of result.files) {
    const parts = typeof file?.name === "string" ? file.name.split("/") : [];
    if (!parts.length || typeof file.content !== "string" || /^[a-z]:/i.test(file.name)
      || new TextEncoder().encode(file.name).length > 0xffff
      || parts.some((part) => !part || part === "." || part === ".." || /[\\\u0000\uD800-\uDFFF]/u.test(part))) {
      throw new Error(`导出文件路径或内容无效：${JSON.stringify(file?.name)}`);
    }
    const normalized = parts.map((part) => part.normalize("NFC").toLowerCase());
    const name = normalized.join("/");
    if (names.has(name) || directories.has(name)) {
      throw new Error(`导出文件路径重复或与清单冲突：${JSON.stringify(file.name)}`);
    }
    for (let index = 1; index < normalized.length; index += 1) {
      const parent = normalized.slice(0, index).join("/");
      if (names.has(parent)) throw new Error(`导出文件与目录路径冲突：${JSON.stringify(file.name)}`);
      directories.add(parent);
    }
    names.add(name);
  }
  const manifest = JSON.stringify(result.manifest);
  if (typeof manifest !== "string") throw new Error("导出清单无效，无法生成 ZIP 文件。");
  const bytes = await generateSourceZip([...result.files,{name:manifestName,content:manifest}], manifestName, "download");
  saveSourceZip(configSetName, "export", bytes);
}

export async function downloadProjectSourceArchive(input: {
  name:string; members:ReadonlyArray<{sourceName:string;content:string;role:"overlay"|"include"}>;
  requiredPrivatePaths:string[]; platformVersionId?:string;
}) {
  const manifest = projectSourcesManifestSchema.parse({schemaVersion:"wiseeff-project-sources/v1",requiredPrivatePaths:input.requiredPrivatePaths,
    members:input.members.map(({sourceName,role}) => ({sourceName,role})),platformVersionId:input.platformVersionId});
  const files = input.members.map(member => ({name:member.sourceName,content:member.content}));
  const bytes = await generateSourceZip([...files,{name:projectSourcesManifestName,content:JSON.stringify(manifest)}], projectSourcesManifestName, "download");
  saveSourceZip(input.name, "project-sources", bytes);
}

function saveSourceZip(name: string, suffix: string, bytes: Uint8Array<ArrayBuffer>) {
  const blob = new Blob([bytes], {type:"application/zip"});
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${name.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, "_").trim() || "config-set"}-${suffix}.zip`;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    URL.revokeObjectURL(url);
  }
}

export function defaultRoleForFile(file: ProjectParameterFile, hasMembers: boolean): ConfigSetRole {
  if (file.format === "json") return "misc";
  return hasMembers ? "overlay" : "base";
}

export {
  defaultConfigSet,
  formatWorkbenchPath,
  queryValue,
  type WorkbenchPathPatch
} from "@/application/project-configuration/workbenchPath";

export function decodeSourceBytes(bytes: Uint8Array) {
  return new TextDecoder().decode(bytes);
}

export async function triggerVersionDownload(
  fileRepository: ParameterFileRepository,
  projectId: string,
  fileId: string,
  version: ProjectParameterFileVersion,
  fileName: string
) {
  const result = await fileRepository.downloadVersion(projectId, fileId, version.id);
  const blob = new Blob([Uint8Array.from(result.bytes)], {
    type: result.contentType || "application/octet-stream"
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = result.fileName || `${fileName}.v${version.versionNumber}`;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function locatorToFocusSpan(source?: DtsSourceLocator): DtsViewerFocusSpan | null {
  if (!source) return null;
  return {
    startLine: source.startLine,
    endLine: source.endLine,
    startColumn: source.startColumn,
    endColumn: source.endColumn
  };
}


export function indexWorkbenchStructure(nodes: DtsStructuralNode[]) {
  const paths = new Map<string, DtsStructuralNode>();
  const lines = new Map<number, DtsStructuralNode>();
  for (const node of nodes) {
    // Duplicate locators and equal line numbers retain the first occurrence.
    if (!paths.has(node.nodePath)) paths.set(node.nodePath, node);
    const line = node.source?.startLine;
    if (line !== undefined && !lines.has(line)) lines.set(line, node);
  }
  const starts = Array.from(lines.keys()).sort((a, b) => a - b);
  return {
    byPath: (path: string) => paths.get(path),
    nearestNodeForLine(line: number) {
      let low = 0;
      let high = starts.length;
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (starts[mid]! <= line) low = mid + 1;
        else high = mid;
      }
      return low === 0 ? null : lines.get(starts[low - 1]!) ?? null;
    }
  };
}

