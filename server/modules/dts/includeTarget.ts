import { posix } from "node:path";
import { serializeContract, type ContractJsonValue } from "../parameter-catalog-contract";

type Target = { ok: true; fileName: string } | { ok: false; code: "include-missing" | "path-escape"; projectPath?: string };

export type PlatformPackageMounts = readonly string[] | {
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

export type ProjectSourceLayers = {
  schemaVersion: "dts-project-layers/v1";
  /** Project-authorized logical path to immutable revision member name. */
  files: Record<string, string>;
  projectProvidedPaths: string[];
  requiredPrivatePaths: string[];
  packageMounts: PlatformPackageMounts;
};

export type PlatformIncludeMounts = PlatformPackageMounts | {
  packages: PlatformPackageMounts;
  projectLayers: ProjectSourceLayers;
  product?: boolean;
};

type ProjectIndex = {
  logicalNames: Map<string, string>;
  basePaths: Set<string>;
  requiredPaths: Set<string>;
};
const projectIndexes = new WeakMap<ProjectSourceLayers, ProjectIndex>();

function projectIndex(layers: ProjectSourceLayers): ProjectIndex {
  let index = projectIndexes.get(layers);
  if (!index) {
    index = {
      logicalNames: new Map(Object.entries(layers.files).map(([logical, physical]) => [physical, logical])),
      basePaths: new Set(layers.projectProvidedPaths),
      requiredPaths: new Set([...layers.projectProvidedPaths, ...layers.requiredPrivatePaths]),
    };
    projectIndexes.set(layers, index);
  }
  return index;
}

export function projectLogicalSourceName(layers: ProjectSourceLayers | null | undefined, physical: string): string {
  return layers ? projectIndex(layers).logicalNames.get(physical) ?? physical : physical;
}

export function withProjectLayers(packages: PlatformPackageMounts, layers?: ProjectSourceLayers | null): PlatformIncludeMounts {
  return layers ? { packages: layers.packageMounts, projectLayers: layers } : packages;
}

/** JSONB reorders object keys when persisted. Preserve historical digest encoding for the legacy policy. */
export function includeMountsForDigest(mounts: PlatformIncludeMounts) {
  return "projectLayers" in mounts ? serializeContract(mounts.projectLayers as unknown as ContractJsonValue) : mounts;
}

export function mountsForEntry(mounts: PlatformIncludeMounts | undefined, product: boolean) {
  return mounts && "projectLayers" in mounts && product ? { ...mounts, product: true } : mounts;
}

/** Platform mounts overlay the same logical path in declaration order. Explicit paths keep their physical identity. */
export function resolveIncludeTarget(
  includingFile: string, requestedPath: string, searchPaths: readonly string[],
  files: Pick<ReadonlyMap<string, unknown>, "has">, includeMounts?: PlatformIncludeMounts, quoted = true,
): Target {
  if (posix.isAbsolute(requestedPath) || /[:\\\u0000-\u001f\u007f]/u.test(requestedPath)) return { ok: false, code: "path-escape" };
  const scoped = includeMounts && "projectLayers" in includeMounts ? includeMounts : undefined;
  const platformPackageMounts = includeMounts && "projectLayers" in includeMounts ? includeMounts.packages : includeMounts;
  const project = scoped && projectIndex(scoped.projectLayers);
  const privateSource = project?.logicalNames.get(includingFile);
  const locations = platformPackageMounts && "sourceOwners" in platformPackageMounts ? platformPackageMounts : undefined;
  const explicit = (quoted || !locations) && (requestedPath.startsWith("./") || requestedPath.startsWith("../"));
  const own = privateSource === undefined && locations?.sourceOwners && Object.hasOwn(locations.sourceOwners, includingFile) ? locations.sourceOwners[includingFile] : undefined;
  const directory = posix.dirname(privateSource ?? includingFile);
  const candidates: (string | {projectPath:string})[] = [];
  const pending = platformPackageMounts && "pendingProjectPaths" in platformPackageMounts ? platformPackageMounts.pendingProjectPaths : undefined;
  const considerProject = (logical:string) => {
    if (scoped && project) {
      // Explicit package-relative includes bind within their package. For each
      // ordinary search location, test private then package before advancing.
      if (scoped.product ? own && explicit : !project.basePaths.has(logical)) return;
      const defined = Object.hasOwn(scoped.projectLayers.files, logical) && files.has(scoped.projectLayers.files[logical]!);
      if (defined || project.requiredPaths.has(logical)) candidates.push({projectPath:logical});
    } else if (pending?.includes(logical)) candidates.push({projectPath:logical});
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
    if (explicit) {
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
        if (privateSource !== undefined) fromPackages(posix.join(directory, requestedPath));
        else if (mount || mounts.includes("")) fromPackages(posix.join(posix.relative(mount || ".", directory), requestedPath));
        else physical(posix.join(directory, requestedPath));
      }
      fromPackages(requestedPath);
      for (const root of searchPaths) {
        const mount = owner(root);
        if (mount) fromPackages(posix.join(posix.relative(mount, root), requestedPath));
        else if (locations) fromPackages(posix.join(root, requestedPath));
        if (!mount || "members" in platformPackageMounts) physical(posix.join(root, requestedPath));
      }
      physical(posix.normalize(requestedPath));
    }
  }
  let escaped = false;
  for (const candidate of candidates) {
    if (typeof candidate !== "string") {
      if (scoped && Object.hasOwn(scoped.projectLayers.files, candidate.projectPath)) {
        const physicalName = scoped.projectLayers.files[candidate.projectPath]!;
        if (files.has(physicalName)) return {ok:true, fileName:physicalName};
      }
      return {ok:false, code:"include-missing", projectPath:candidate.projectPath};
    }
    if (candidate === ".." || candidate.startsWith("../") || posix.isAbsolute(candidate)) escaped = true;
    else if (!project?.logicalNames.has(candidate) && files.has(candidate)) return { ok: true, fileName: candidate };
  }
  return { ok: false, code: escaped ? "path-escape" : "include-missing" };
}
