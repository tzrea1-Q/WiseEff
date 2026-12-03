import type { Database } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import { asAuditTx, writeTrustedAuditEventInTx } from "../audit/auditedWrite";
import { requireActiveOrganization } from "../auth/organizationLifecycle";
import type { AuthContext } from "../auth/types";
import { sharedDtsiDependencySchema } from "../contracts/dtoSchemas/sharedDtsi";
import { canViewParameters, parameterUsageProjectScope } from "../parameter-kernel/policy";
import { parameterOrganizationId } from "../parameters/operatingScope";
import { composeDtsBuildInputs, loadSharedDtsiClosure, mountedSharedPath } from "../shared-dtsi/dependencies";
import { assertSharedDtsiNewReferences, lockSharedDtsiReferences } from "../shared-dtsi/lifecycle";
import { requireCanonicalUserInvocation, type CanonicalSourceSecurityContext } from "./canonicalSource";
import { requireCurrentSourceAdministrator, sourceRevisionDigest } from "./sourceRevisionService";
import { dtsSourceCapacityProblem } from "../../../src/domain/dts/sourceCapacity";

type Target = { projectId: string; configSetId: string };
export type InitialSharedDtsiPin = { resourceId: string; versionId: string; mountPath: string };
const pinList = sharedDtsiDependencySchema.array().max(32);

async function currentPins(db: Database, organizationId: string, target: Target, lock: boolean) {
  type PinRow = { pins: InitialSharedDtsiPin[] };
  const params = [target.configSetId, target.projectId, organizationId];
  const result = lock
    ? await db.query<PinRow>(`select initial_shared_dtsi_pins as pins from public.dts_config_set
        where id=$1 and project_id=$2 and organization_id=$3 for update`, params)
    : await db.query<PinRow>(`select initial_shared_dtsi_pins as pins from public.dts_config_set
        where id=$1 and project_id=$2 and organization_id=$3`, params);
  const set = result.rows[0];
  if (!set) throw new ApiError("NOT_FOUND", "目标配置不存在或不属于当前项目。");
  if ((await db.query("select 1 from public.dts_config_revisions where config_set_id=$1 limit 1", [target.configSetId])).rowCount) {
    throw new ApiError("CONFLICT", "配置已建立修订，请刷新后通过配置组成管理共享引用。", { reason: "initial-configuration-already-initialized" });
  }
  return { pins: set.pins, digest: sourceRevisionDigest(set.pins) };
}

export async function getInitialSharedDtsiPins(db: Database, auth: AuthContext, target: Target) {
  const scope = parameterUsageProjectScope(auth);
  if (!auth.user.isActive || !canViewParameters(auth) || !scope || (scope.kind === "only" && !scope.ids.includes(target.projectId))) {
    throw new ApiError("FORBIDDEN", "需要当前项目的参数查看权限。");
  }
  return currentPins(db, parameterOrganizationId(auth), target, false);
}

export async function replaceInitialSharedDtsiPins(db: Database, auth: AuthContext,
  input: Target & { pins: InitialSharedDtsiPin[]; expectedDigest: string; reason: string }, security: CanonicalSourceSecurityContext) {
  const invocation = await requireCanonicalUserInvocation(auth, security, {
    projectId: input.projectId, operation: "stage initial shared DTSI pins", targetType: "dts-config-set", targetId: input.configSetId
  });
  const parsed = pinList.safeParse(input.pins);
  if (!parsed.success || new Set(input.pins.map(pin => pin.resourceId)).size !== input.pins.length || !input.reason.trim()) {
    throw new ApiError("VALIDATION_FAILED", "请选择至多 32 个不同的固定共享版本，核对挂载路径并填写原因。");
  }
  const pins = parsed.data, digest = sourceRevisionDigest(pins), organizationId = parameterOrganizationId(auth);
  return db.transaction(async tx => {
    await requireActiveOrganization(tx, organizationId, true);
    auth = await requireCurrentSourceAdministrator(tx, auth, input.projectId);
    await lockSharedDtsiReferences(tx, auth);
    const before = await currentPins(tx, organizationId, input, true);
    if (before.digest === digest) return before;
    if (before.digest !== input.expectedDigest) {
      throw new ApiError("CONFLICT", "共享依赖草稿已变化，请刷新后重新核对。", { reason: "initial-shared-pins-stale" });
    }
    const closure = await loadSharedDtsiClosure(tx, auth, pins);
    await assertSharedDtsiNewReferences(tx, auth, closure);
    composeDtsBuildInputs({ includeSearchPaths: ["."], defines: {} }, closure);
    const privateMembers = (await tx.query<{ name: string; sizeBytes: number }>(`select file.file_name as name,
      coalesce(version.size_bytes,0)::float8 as "sizeBytes" from public.project_parameter_files file
      left join public.project_parameter_file_versions version on version.id=file.current_version_id and version.file_id=file.id
      where file.config_set_id=$1 and file.project_id=$2 and file.organization_id=$3`, [input.configSetId, input.projectId, organizationId])).rows;
    const names = new Set(privateMembers.map(file => file.name.normalize("NFC")));
    let memberCount = privateMembers.length;
    let totalBytes = privateMembers.reduce((sum, member) => sum + member.sizeBytes, 0);
    for (const resource of closure) for (const member of resource.item.members) {
      const name = mountedSharedPath(resource.mountPath, member.sourceName).normalize("NFC");
      if (names.has(name)) throw new ApiError("CONFLICT", `${name}：共享来源与项目文件同名，请调整挂载目录。`);
      names.add(name);
      memberCount++;
      totalBytes += member.sizeBytes;
    }
    const problem = dtsSourceCapacityProblem("项目配置", memberCount, totalBytes);
    if (problem) throw new ApiError("VALIDATION_FAILED", problem);
    await tx.query(`update public.dts_config_set set initial_shared_dtsi_pins=$1::jsonb,updated_at=now()
      where id=$2 and project_id=$3 and organization_id=$4`, [JSON.stringify(pins), input.configSetId, input.projectId, organizationId]);
    await writeTrustedAuditEventInTx(asAuditTx(tx), { invocation, app: "parameters", kind: "config-set", action: "initial_shared_pins_changed",
      severity: "Medium", projectId: input.projectId, targetType: "dts-config-set", targetId: input.configSetId, traceId: security.requestId,
      metadata: { reason: input.reason, beforePins: before.pins, pins } });
    return { pins, digest };
  });
}
