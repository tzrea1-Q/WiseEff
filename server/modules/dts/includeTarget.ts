import { posix } from "node:path";

type Target = { ok: true; fileName: string } | { ok: false; code: "include-missing" | "path-escape" };

/** Platform mounts overlay the same logical path in declaration order. Explicit paths keep their physical identity. */
export function resolveIncludeTarget(
  includingFile: string, requestedPath: string, searchPaths: readonly string[],
  files: Pick<ReadonlyMap<string, unknown>, "has">, platformPackageMounts?: readonly string[], quoted = true,
): Target {
  if (posix.isAbsolute(requestedPath) || /[:\\\u0000-\u001f\u007f]/u.test(requestedPath)) return { ok: false, code: "path-escape" };
  const directory = posix.dirname(includingFile);
  const candidates: string[] = [];
  if (!platformPackageMounts) {
    candidates.push(posix.join(directory, requestedPath), ...searchPaths.map(root => posix.join(root, requestedPath)));
  } else {
    const mounts = [...platformPackageMounts].reverse();
    const owner = (path: string) => {
      let longest: string | undefined;
      for (const mount of mounts) if (mount && (path === mount || path.startsWith(mount + "/"))
        && mount.length > (longest?.length ?? 0)) longest = mount;
      return longest;
    };
    const fromPackages = (name: string) => {
      for (const mount of mounts) candidates.push(posix.join(mount, name));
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
        else candidates.push(posix.join(root, requestedPath));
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
