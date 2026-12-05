import { posix } from "node:path";

type Target = { ok: true; fileName: string } | { ok: false; code: "include-missing" | "path-escape" };

export type PlatformIncludeMounts = readonly string[] | {
  directories: readonly string[];
  /** Preserve physical lookup for existing project files and transitive dependencies. */
  fallbackDirectories: readonly string[];
  /** Winning physical member for each package-relative path, in pin order. */
  members: Readonly<Record<string, string>>;
  /** Original package-relative location for scoped includes after two mounted filenames coincide. */
  sourceOwners?: Readonly<Record<string, { versionId: string; path: string; logicalPath?: string }>>;
  packageFiles?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** Standalone platform preview has no project members to substitute. */
  pendingProjectPaths?: readonly string[];
};

export function pendingPlatformInput(mounts: PlatformIncludeMounts | undefined, sourceName: string, target: string, quoted = true) {
  if (!mounts || !("pendingProjectPaths" in mounts) || !mounts.pendingProjectPaths?.length) return false;
  if (posix.isAbsolute(target) || /[:\\\u0000-\u001f\u007f]/u.test(target)) return false;
  const owner = mounts.sourceOwners && Object.hasOwn(mounts.sourceOwners, sourceName) ? mounts.sourceOwners[sourceName] : undefined;
  const location = owner?.logicalPath ?? owner?.path ?? sourceName;
  const normalized = posix.normalize(target);
  const relative = posix.join(posix.dirname(location), target);
  return (quoted && mounts.pendingProjectPaths.includes(relative)) || mounts.pendingProjectPaths.includes(normalized);
}

/** Platform mounts overlay the same logical path in declaration order. Explicit paths keep their physical identity. */
export function resolveIncludeTarget(
  includingFile: string, requestedPath: string, searchPaths: readonly string[],
  files: Pick<ReadonlyMap<string, unknown>, "has">, platformPackageMounts?: PlatformIncludeMounts, quoted = true,
): Target {
  if (posix.isAbsolute(requestedPath) || /[:\\\u0000-\u001f\u007f]/u.test(requestedPath)) return { ok: false, code: "path-escape" };
  if (pendingPlatformInput(platformPackageMounts, includingFile, requestedPath, quoted)) return {ok:false, code:"include-missing"};
  const locations = platformPackageMounts && "sourceOwners" in platformPackageMounts ? platformPackageMounts : undefined;
  const own = locations?.sourceOwners && Object.hasOwn(locations.sourceOwners, includingFile) ? locations.sourceOwners[includingFile] : undefined;
  const directory = posix.dirname(includingFile);
  const candidates: string[] = [];
  if (!platformPackageMounts) {
    candidates.push(posix.join(directory, requestedPath), ...searchPaths.map(root => posix.join(root, requestedPath)));
  } else {
    const mounts = [...("directories" in platformPackageMounts ? platformPackageMounts.directories : platformPackageMounts)].reverse();
    const fallbacks = "fallbackDirectories" in platformPackageMounts ? [...platformPackageMounts.fallbackDirectories].reverse() : mounts;
    const owner = (path: string) => {
      let longest: string | undefined;
      for (const mount of mounts) if (mount && (path === mount || path.startsWith(mount + "/"))
        && mount.length > (longest?.length ?? 0)) longest = mount;
      return longest;
    };
    const fromPackages = (name: string) => {
      const logical = posix.normalize(name);
      if ("members" in platformPackageMounts && Object.hasOwn(platformPackageMounts.members, logical)) {
        candidates.push(platformPackageMounts.members[logical]!);
      } else {
        for (const mount of fallbacks) candidates.push(posix.join(mount, logical));
      }
    };
    if (requestedPath.startsWith("./") || requestedPath.startsWith("../")) {
      if (own && locations?.packageFiles) {
        const relative = posix.join(posix.dirname(own.path), requestedPath);
        const local = locations.packageFiles[own.versionId];
        if (local && Object.hasOwn(local, relative)) candidates.push(local[relative]!);
        if (relative === ".." || relative.startsWith("../")) return {ok:false, code:"path-escape"};
      }
      candidates.push(posix.join(directory, requestedPath));
    }
    else if (owner(requestedPath)) candidates.push(posix.normalize(requestedPath));
    else {
      if (quoted) {
        if (own) fromPackages(posix.join(posix.dirname(own.logicalPath ?? own.path), requestedPath));
        const mount = owner(directory);
        if (mount || mounts.includes("")) fromPackages(posix.join(posix.relative(mount || ".", directory), requestedPath));
        else candidates.push(posix.join(directory, requestedPath));
      }
      fromPackages(requestedPath);
      for (const root of searchPaths) {
        const mount = owner(root);
        if (mount) fromPackages(posix.join(posix.relative(mount, root), requestedPath));
        if (!mount || "members" in platformPackageMounts) candidates.push(posix.join(root, requestedPath));
      }
      candidates.push(posix.normalize(requestedPath));
    }
  }
  let escaped = false;
  for (const candidate of candidates) {
    if (candidate === ".." || candidate.startsWith("../") || posix.isAbsolute(candidate)) escaped = true;
    else if (files.has(candidate)) return { ok: true, fileName: candidate };
  }
  return { ok: false, code: escaped ? "path-escape" : "include-missing" };
}
