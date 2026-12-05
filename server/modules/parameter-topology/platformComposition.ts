import type { Queryable } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import type { DtsBuildInputs } from "../contracts/dtoSchemas/dtsPreprocessing";
import { dtsPlatformVersionInputSchema } from "../contracts/dtoSchemas/dtsPlatformVersions";
import type { SharedDtsiManifest } from "../contracts/dtoSchemas/sharedDtsi";
import { withProjectLayers, type ProjectSourceLayers, type PlatformPackageMounts } from "../dts/includeTarget";

type Pin = NonNullable<SharedDtsiManifest["dependencies"]>[number];
type PlatformInputs = { pins: Pin[]; configSource: string; buildInputs: DtsBuildInputs; projectProvidedPaths: string[] };
type PlatformLookup = { pins: Pin[]; usePackageDirectories: boolean; useMixedPackageDirectories: boolean };

/** Older directory imports kept the picker folder. Individual files in the same version kept their bare names. */
function mixedImportDirectory(members: readonly string[], resourceName: string) {
  const directories = new Set(members.filter(name => name.includes("/")).map(name => name.split("/", 1)[0]!));
  if (directories.has(resourceName)) return resourceName;
  if (directories.size !== 1) return undefined;
  const [directory] = directories;
  const paths = new Set(members);
  return members.some(name => paths.has(directory + "/" + name)) ? directory : undefined;
}

export function platformMemberDirectory(members: readonly string[], name?: string) {
  const first = members[0] ?? "", slash = first.indexOf("/");
  const folder = slash < 0 ? undefined : first.slice(0, slash);
  const common = folder && members.every(path => path.startsWith(folder + "/")) ? folder : undefined;
  const mixed = !common && name ? mixedImportDirectory(members, name) : undefined;
  return { directory: common ?? mixed, mixed };
}

/** Include roots stay in increasing pin priority. Member paths and file identities stay physical. */
export function platformIncludeMounts(pins: Pin[], membersByVersion: ReadonlyMap<string, readonly string[]>,
  packageNames?: ReadonlyMap<string, string>): PlatformPackageMounts {
  const packages = pins.map(({versionId, mountPath}) => {
    const members = membersByVersion.get(versionId);
    if (!members?.length) throw new ApiError("CONFLICT", "固定平台版本的共享源码成员不可用。");
    return {mountPath, members, ...platformMemberDirectory(members, packageNames?.get(versionId))};
  });
  function searchDirectories(includeMixed: boolean) {
    const physical = new Set<string>();
    const roots = packages.map(({mountPath, directory, mixed}) => {
      if (!directory || (mixed && !includeMixed)) return mountPath;
      if (mountPath || mixed) physical.add(mountPath);
      return mountPath ? mountPath + "/" + directory : directory;
    });
    return [...physical].filter(mount => !roots.includes(mount)).concat(roots);
  }
  const directories = searchDirectories(true);
  if (!packages.some(pkg => pkg.mixed)) return directories;

  // Different unmounted pins share the physical root. Rank only members actually owned by each pin.
  const members = new Map<string, string>();
  for (const pkg of packages) {
    const prefix = pkg.directory && pkg.directory + "/";
    const mounted = (path: string) => pkg.mountPath ? pkg.mountPath + "/" + path : path;
    if (prefix) for (const path of pkg.members) {
      if (path.startsWith(prefix)) members.set(path.slice(prefix.length), mounted(path));
    }
    // A real root member wins over the picker-folder alias within this same revision.
    for (const path of pkg.members) members.set(path, mounted(path));
  }
  return { directories, fallbackDirectories: searchDirectories(false), members: Object.fromEntries(members) };
}

async function packageMountsFor(db: Queryable, organizationId: string, row: PlatformLookup | undefined) {
  if (!row || !dtsPlatformVersionInputSchema.shape.pins.safeParse(row.pins).success) {
    throw new ApiError("CONFLICT", "配置修订引用的平台基线版本不可用。", { reason: "platform-version-unavailable" });
  }
  if (!row.usePackageDirectories || row.pins.length === 0) return row.pins.map(pin => pin.mountPath);
  const versions = await db.query<{id:string; name:string; memberPaths:string[]}>(`select id,name,
    array(select member->>'sourceName' from jsonb_array_elements(manifest->'members') member) as "memberPaths"
    from public.shared_dtsi_revisions where organization_id=$1 and id=any($2::text[])`,
    [organizationId, row.pins.map(pin => pin.versionId)]);
  return platformIncludeMounts(row.pins, new Map(versions.rows.map(version => [version.id, version.memberPaths])),
    row.useMixedPackageDirectories ? new Map(versions.rows.map(version => [version.id, version.name])) : undefined);
}

/** The caller has authorized the project revision. Resolve its immutable, same-organization pin. */
export async function readPinnedDtsPlatform(db: Queryable, organizationId: string, versionId?: string | null) {
  if (!versionId) return undefined;
  const result = await db.query<PlatformInputs & PlatformLookup>(`select pins,config_source as "configSource",
    build_inputs as "buildInputs",project_provided_paths as "projectProvidedPaths",use_package_directories as "usePackageDirectories",use_mixed_package_directories as "useMixedPackageDirectories"
    from public.dts_platform_versions where organization_id=$1 and id=$2`, [organizationId, versionId]);
  const row = result.rows[0];
  const packageMounts = await packageMountsFor(db, organizationId, row);
  return { ...row!, packageMounts };
}

export async function loadDtsPlatformMounts(db: Queryable, organizationId: string, versionId?: string | null, configRevisionId?: string | null) {
  if (!versionId) return undefined;
  if (configRevisionId) {
    const frozen = (await db.query<{ layers: ProjectSourceLayers | null }>(
      `select project_source_layers as layers from public.dts_config_revisions
       where organization_id=$1 and id=$2 and platform_version_id=$3`, [organizationId, configRevisionId, versionId])).rows[0];
    if (!frozen) throw new ApiError("CONFLICT", "配置修订与固定平台版本不一致。");
    if (frozen.layers) return withProjectLayers(frozen.layers.packageMounts, frozen.layers);
  }
  const result = await db.query<PlatformLookup>(`select pins,use_package_directories as "usePackageDirectories",use_mixed_package_directories as "useMixedPackageDirectories"
    from public.dts_platform_versions where organization_id=$1 and id=$2`, [organizationId, versionId]);
  return packageMountsFor(db, organizationId, result.rows[0]);
}

type MountedResource = Pin & { direct: boolean; manifest: SharedDtsiManifest };

/** SQL row order is not package precedence. Replay the same traversal as the pinned resource loader. */
export function orderPlatformResources<T extends MountedResource>(pins: Pin[], resources: T[]): T[] {
  const byId = new Map(resources.map(resource => [resource.resourceId, resource]));
  const ordered = new Map<string, T>();
  const stale = () => new ApiError("CONFLICT", "当前挂载的共享资源与固定平台版本不一致，请重新预览平台基线。", { reason: "platform-pins-stale" });
  const directIds = new Set(pins.map(pin => pin.resourceId));
  if (resources.some(resource => resource.direct !== directIds.has(resource.resourceId))) throw stale();
  function visit(pin: Pin) {
    const resource = byId.get(pin.resourceId);
    if (!resource || resource.versionId !== pin.versionId || resource.mountPath !== pin.mountPath) throw stale();
    if (ordered.has(pin.resourceId)) return;
    ordered.set(pin.resourceId, resource);
    for (const child of resource.manifest.dependencies ?? []) {
      const mountPath = [pin.mountPath, child.mountPath].filter(Boolean).join("/");
      visit({ ...child, mountPath });
    }
  }
  for (const pin of pins) visit(pin);
  if (ordered.size !== resources.length) throw stale();
  return [...ordered.values()];
}
