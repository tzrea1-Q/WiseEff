import { posix } from "node:path";

type Target = { ok: true; fileName: string } | { ok: false; code: "include-missing" | "path-escape" };

export type PlatformIncludeMounts = readonly string[] | {
  directories: readonly string[];
  /** Preserve physical lookup for existing project files and transitive dependencies. */
  fallbackDirectories: readonly string[];
  /** Winning physical member for each package-relative path, in pin order. */
  members: Readonly<Record<string, string>>;
};

/** Platform mounts overlay the same logical path in declaration order. Explicit paths keep their physical identity. */
export function resolveIncludeTarget(
  includingFile: string, requestedPath: string, searchPaths: readonly string[],
  files: Pick<ReadonlyMap<string, unknown>, "has">, platformPackageMounts?: PlatformIncludeMounts, quoted = true,
): Target {
  if (posix.isAbsolute(requestedPath) || /[:\\\u0000-\u001f\u007f]/u.test(requestedPath)) return { ok: false, code: "path-escape" };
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
    if (requestedPath.startsWith("./") || requestedPath.startsWith("../")) candidates.push(posix.join(directory, requestedPath));
    else if (owner(requestedPath)) candidates.push(posix.normalize(requestedPath));
    else {
      if (quoted) {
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
