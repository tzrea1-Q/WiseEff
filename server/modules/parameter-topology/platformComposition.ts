import type { Queryable } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import type { DtsBuildInputs } from "../contracts/dtoSchemas/dtsPreprocessing";
import { dtsPlatformVersionInputSchema } from "../contracts/dtoSchemas/dtsPlatformVersions";
import type { SharedDtsiManifest } from "../contracts/dtoSchemas/sharedDtsi";

type Pin = NonNullable<SharedDtsiManifest["dependencies"]>[number];
type PlatformInputs = { pins: Pin[]; configSource: string; buildInputs: DtsBuildInputs };

/** The caller has authorized the project revision. Resolve its immutable, same-organization pin. */
export async function readPinnedDtsPlatform(db: Queryable, organizationId: string, versionId?: string | null) {
  if (!versionId) return undefined;
  const result = await db.query<PlatformInputs>(`select pins,config_source as "configSource",build_inputs as "buildInputs"
    from public.dts_platform_versions where organization_id=$1 and id=$2`, [organizationId, versionId]);
  const row = result.rows[0];
  if (!row || !dtsPlatformVersionInputSchema.shape.pins.safeParse(row.pins).success) {
    throw new ApiError("CONFLICT", "配置修订引用的平台基线版本不可用。", { reason: "platform-version-unavailable" });
  }
  return row;
}

export async function loadDtsPlatformMounts(db: Queryable, organizationId: string, versionId?: string | null) {
  const platform = await readPinnedDtsPlatform(db, organizationId, versionId);
  return platform?.pins.map(pin => pin.mountPath);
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
