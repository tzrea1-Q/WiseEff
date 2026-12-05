import { createHash } from "node:crypto";
import { posix } from "node:path";
import { ApiError } from "../../shared/http/errors";
import type { PlatformPackageMounts } from "../dts/includeTarget";
import { platformIncludeMounts, platformMemberDirectory } from "../parameter-topology/platformComposition";
import { dependencyFirstSharedResources, mountedSharedPath, type SharedDtsiClosureResource } from "./dependencies";

type PlatformPin = Pick<SharedDtsiClosureResource, "resourceId" | "versionId" | "mountPath">;

export function platformMemberSourceName(memberId: string, resourceId: string, sourceName: string) {
  const identity = createHash("sha256").update(resourceId + "/" + memberId).digest("hex");
  return `.wiseeff/shared/${identity}${posix.extname(sourceName)}`;
}

/** Keep both immutable sources when two packages offer the same mounted filename. */
export function platformSourceLayout(closure: (PlatformPin & {name:string; item:{
  members: {id:string; sourceName:string}[]; manifest:{dependencies?:PlatformPin[]}
}})[], pins: PlatformPin[]) {
  const ordered = dependencyFirstSharedResources(closure, pins);
  const paths = new Map(ordered.map(r => [r.versionId, r.item.members.map(m => m.sourceName)]));
  const oldMounts = platformIncludeMounts(ordered, paths, new Map(ordered.map(r => [r.versionId, r.name])));
  const names = new Map<string, Map<string, string>>();
  const winners = new Map<string, string>();
  for (const r of ordered) for (const m of r.item.members) winners.set(mountedSharedPath(r.mountPath, m.sourceName), r.versionId);
  const occupied = new Set(winners.keys());
  const logical = new Map<string, string>();
  const owners = new Map<string, {versionId: string; path: string; logicalPath: string}>();
  const packageFiles = new Map<string, Record<string, string>>();
  for (const r of ordered) {
    const byId = new Map<string, string>();
    const local = new Map<string, string>();
    const directory = platformMemberDirectory(paths.get(r.versionId)!, r.name).directory;
    for (const m of r.item.members) {
      const original = mountedSharedPath(r.mountPath, m.sourceName);
      let name = original;
      if (winners.get(original) !== r.versionId) {
        name = platformMemberSourceName(m.id, r.resourceId, m.sourceName);
        if (occupied.has(name)) throw new ApiError("VALIDATION_FAILED", name + "：与同名共享成员的内部路径冲突。");
        occupied.add(name);
      }
      byId.set(m.id, name);
      local.set(m.sourceName, name);
      const logicalPath = directory && m.sourceName.startsWith(directory + "/") ? m.sourceName.slice(directory.length+1) : m.sourceName;
      owners.set(name, {versionId:r.versionId, path:m.sourceName, logicalPath});
    }
    if (directory) for (const [path, name] of local) {
      if (path.startsWith(directory + "/")) logical.set(path.slice(directory.length + 1), name);
    }
    for (const [path, name] of local) {
      logical.set(path, name);
      logical.set(mountedSharedPath(r.mountPath, path), name);
    }
    packageFiles.set(r.versionId, Object.fromEntries(local));
    names.set(r.versionId, byId);
  }
  const directories = "directories" in oldMounts ? oldMounts.directories : oldMounts;
  const mounts: PlatformPackageMounts = { directories,
    fallbackDirectories: "fallbackDirectories" in oldMounts ? oldMounts.fallbackDirectories : directories,
    members: Object.fromEntries(logical), sourceOwners: Object.fromEntries(owners), packageFiles: Object.fromEntries(packageFiles) };
  return {names, mounts};
}
