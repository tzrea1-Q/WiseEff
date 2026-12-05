import { createHash } from "node:crypto";
import { ApiError } from "../../shared/http/errors";
import type { ProjectIncludeResolution } from "../contracts/dtoSchemas/canonicalMemberAddition";
import type { DtsIncludeResolution } from "../dts/configSetResolver";
import { projectLogicalSourceName, type PlatformPackageMounts, type ProjectSourceLayers } from "../dts/includeTarget";

type Member = { fileId: string; fileVersionId: string; sourceName: string; format: string };
export type PackageMemberSource = {
  logicalName: string; resourceId: string; versionId: string; memberId: string; resourceName: string; resourceVersion: number;
};

/** Storage and compiler inputs require unique names; project directives keep their authored logical paths. */
export function projectSourceLayout<T extends Member>(members: T[], packageIds: ReadonlySet<string>, packages: PlatformPackageMounts,
  projectProvidedPaths: string[], requiredPrivatePaths: string[], previous?: ProjectSourceLayers | null, stagedIds?: ReadonlySet<string>) {
  const privateSource = (row: T) => row.format === "dts" && !packageIds.has(row.fileId) && !row.fileId.startsWith("platform_config_");
  const used = new Set(members.filter(row => !privateSource(row)).map(row => row.sourceName.normalize("NFC")));
  const paths = new Map<string, string>();
  const next = members.map(row => {
    if (!privateSource(row)) return row;
    const logical = stagedIds?.has(row.fileId) ? row.sourceName : projectLogicalSourceName(previous, row.sourceName);
    if (paths.has(logical)) throw new ApiError("CONFLICT", `项目私有源码路径重复：${logical}。`);
    const oldPhysical = previous?.files[logical];
    let physical = oldPhysical && oldPhysical !== logical ? oldPhysical : logical;
    if (used.has(physical.normalize("NFC"))) {
      physical = `.wiseeff/project/${createHash("sha256").update(row.fileId).digest("hex")}${logical.match(/\.[^./]+$/u)?.[0] ?? ""}`;
    }
    if (used.has(physical.normalize("NFC"))) throw new ApiError("CONFLICT", `来源路径与内部存储位置重复：${logical}。`);
    used.add(physical.normalize("NFC"));
    paths.set(logical, physical);
    return physical === row.sourceName ? row : { ...row, sourceName: physical };
  });
  const layers: ProjectSourceLayers = { schemaVersion: "dts-project-layers/v1", files: Object.fromEntries(paths), projectProvidedPaths, requiredPrivatePaths, packageMounts: packages };
  return { members: next, layers };
}

export function projectIncludeResolutions(edges: DtsIncludeResolution[], layers: ProjectSourceLayers, members: readonly Member[],
  shared: ReadonlyMap<string, PackageMemberSource>): ProjectIncludeResolution[] {
  const files = new Map(members.map(member => [member.sourceName, member]));
  const logical = (name: string) => shared.get(name)?.logicalName ?? projectLogicalSourceName(layers, name);
  const active = new Map<string, ProjectIncludeResolution>();
  for (const edge of edges) {
    if (!edge.targetSourceName) continue;
    const target = files.get(edge.targetSourceName);
    if (!target) throw new ApiError("CONFLICT", "活动 include 无法对应到冻结修订中的文件。");
    const origin = shared.get(edge.targetSourceName);
    const { logicalName: _logical, ...reference } = origin ?? { logicalName: "" };
    active.set(JSON.stringify([edge.entryFile, edge.sourceName, edge.line, edge.requestedPath, edge.targetSourceName]), {
      entryFile: logical(edge.entryFile), sourceName: logical(edge.sourceName), line: edge.line, requestedPath: edge.requestedPath,
      targetSourceName: logical(edge.targetSourceName), targetFileId: target.fileId, targetFileVersionId: target.fileVersionId,
      origin: origin || target.fileId.startsWith("platform_config_") ? "platform" : "project", ...reference,
    });
  }
  return [...active.values()];
}
