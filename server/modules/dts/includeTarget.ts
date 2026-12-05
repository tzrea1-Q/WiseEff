import { posix } from "node:path";

type Target = { ok: true; fileName: string } | { ok: false; code: "include-missing" | "path-escape"; projectPath?: string };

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

/** Platform mounts overlay the same logical path in declaration order. Explicit paths keep their physical identity. */
export function resolveIncludeTarget(
  includingFile: string, requestedPath: string, searchPaths: readonly string[],
  files: Pick<ReadonlyMap<string, unknown>, "has">, platformPackageMounts?: PlatformIncludeMounts, quoted = true,
): Target {
  if (posix.isAbsolute(requestedPath) || /[:\\\u0000-\u001f\u007f]/u.test(requestedPath)) return { ok: false, code: "path-escape" };
  const locations = platformPackageMounts && "sourceOwners" in platformPackageMounts ? platformPackageMounts : undefined;
  const own = locations?.sourceOwners && Object.hasOwn(locations.sourceOwners, includingFile) ? locations.sourceOwners[includingFile] : undefined;
  const directory = posix.dirname(includingFile);
  const candidates: (string | {projectPath:string})[] = [];
  const pending = platformPackageMounts && "pendingProjectPaths" in platformPackageMounts ? platformPackageMounts.pendingProjectPaths : undefined;
  const considerProject = (logical:string) => {
    if (pending?.includes(logical)) candidates.push({projectPath:logical});
  };
  const physical = (name:string) => {
    considerProject(name);
    candidates.push(name);
  };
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
      considerProject(logical);
      if ("members" in platformPackageMounts && Object.hasOwn(platformPackageMounts.members, logical)) {
        physical(platformPackageMounts.members[logical]!);
      } else {
        for (const mount of fallbacks) physical(posix.join(mount, logical));
      }
    };
    if ((quoted || !locations) && (requestedPath.startsWith("./") || requestedPath.startsWith("../"))) {
      if (own && locations?.packageFiles) {
        const relative = posix.join(posix.dirname(own.path), requestedPath);
        const local = locations.packageFiles[own.versionId];
        if (relative === ".." || relative.startsWith("../")) return {ok:false, code:"path-escape"};
        considerProject(posix.join(posix.dirname(own.logicalPath ?? own.path), requestedPath));
        if (local && Object.hasOwn(local, relative)) physical(local[relative]!);
      }
      physical(posix.join(directory, requestedPath));
    }
    else if (owner(requestedPath)) physical(posix.normalize(requestedPath));
    else {
      if (quoted) {
        if (own) fromPackages(posix.join(posix.dirname(own.logicalPath ?? own.path), requestedPath));
        const mount = owner(directory);
        if (mount || mounts.includes("")) fromPackages(posix.join(posix.relative(mount || ".", directory), requestedPath));
        else physical(posix.join(directory, requestedPath));
      }
      fromPackages(requestedPath);
      for (const root of searchPaths) {
        const mount = owner(root);
        if (mount) fromPackages(posix.join(posix.relative(mount, root), requestedPath));
        else if (locations) fromPackages(posix.join(root,requestedPath));
        if (!mount || "members" in platformPackageMounts) physical(posix.join(root, requestedPath));
      }
      physical(posix.normalize(requestedPath));
    }
  }
  let escaped = false;
  for (const candidate of candidates) {
    if (typeof candidate !== "string") return {ok:false,code:"include-missing", projectPath:candidate.projectPath};
    if (candidate === ".." || candidate.startsWith("../") || posix.isAbsolute(candidate)) escaped = true;
    else if (files.has(candidate)) return { ok: true, fileName: candidate };
  }
  return { ok: false, code: escaped ? "path-escape" : "include-missing" };
}
