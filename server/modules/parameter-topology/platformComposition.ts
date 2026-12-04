import type { Queryable } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import type { DtsBuildInputs } from "../contracts/dtoSchemas/dtsPreprocessing";
import { dtsPlatformVersionInputSchema } from "../contracts/dtoSchemas/dtsPlatformVersions";
import type { SharedDtsiManifest } from "../contracts/dtoSchemas/sharedDtsi";

type Pin = NonNullable<SharedDtsiManifest["dependencies"]>[number];
type PlatformInputs = { pins: Pin[]; configSource: string; buildInputs: DtsBuildInputs };
type PlatformLookup = { pins: Pin[]; usePackageDirectories: boolean };

/** Include roots stay in increasing pin priority. Member paths and file identities stay physical. */
export function platformIncludeMounts(pins: Pin[], membersByVersion: ReadonlyMap<string, readonly string[]>) {
  const physicalFallbacks = new Set<string>();
  const roots = pins.map(pin => {
    const members = membersByVersion.get(pin.versionId);
    if (!members?.length) throw new ApiError("CONFLICT", "固定平台版本的共享源码成员不可用。");
    const first = members[0]!;
    const slash = first.indexOf("/");
    if (slash < 1) return pin.mountPath;
    const folder = first.slice(0, slash);
    if (!members.every(name => name.startsWith(folder + "/"))) return pin.mountPath;
    if (pin.mountPath) physicalFallbacks.add(pin.mountPath);
    return pin.mountPath ? pin.mountPath + "/" + folder : folder;
  });
  // Look up the logical name in every package before trying paths that include the wrapper.
  return [...physicalFallbacks].filter(mount => !roots.includes(mount)).concat(roots);
}

async function packageMountsFor(db: Queryable, organizationId: string, row: PlatformLookup | undefined) {
  if (!row || !dtsPlatformVersionInputSchema.shape.pins.safeParse(row.pins).success) {
    throw new ApiError("CONFLICT", "配置修订引用的平台基线版本不可用。", { reason: "platform-version-unavailable" });
  }
  if (!row.usePackageDirectories || row.pins.length === 0) return row.pins.map(pin => pin.mountPath);
  const versions = await db.query<{id:string; memberPaths:string[]}>(`select id,
    array(select member->>'sourceName' from jsonb_array_elements(manifest->'members') member) as "memberPaths"
    from public.shared_dtsi_revisions where organization_id=$1 and id=any($2::text[])`,
    [organizationId, row.pins.map(pin => pin.versionId)]);
  return platformIncludeMounts(row.pins, new Map(versions.rows.map(version => [version.id, version.memberPaths])));
}

/** The caller has authorized the project revision. Resolve its immutable, same-organization pin. */
export async function readPinnedDtsPlatform(db: Queryable, organizationId: string, versionId?: string | null) {
  if (!versionId) return undefined;
  const result = await db.query<PlatformInputs & PlatformLookup>(`select pins,config_source as "configSource",
    build_inputs as "buildInputs",use_package_directories as "usePackageDirectories"
    from public.dts_platform_versions where organization_id=$1 and id=$2`, [organizationId, versionId]);
  const row = result.rows[0];
  const packageMounts = await packageMountsFor(db, organizationId, row);
  return { ...row!, packageMounts };
}

export async function loadDtsPlatformMounts(db: Queryable, organizationId: string, versionId?: string | null) {
  if (!versionId) return undefined;
  const result = await db.query<PlatformLookup>(`select pins,use_package_directories as "usePackageDirectories"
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
