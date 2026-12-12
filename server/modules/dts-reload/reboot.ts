import { randomUUID } from "node:crypto";
import type { Database } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import { asAuditTx, writeTrustedAuditEventInTx, writeTrustedMilestoneAudit } from "../audit/auditedWrite";
import type { AuthContext } from "../auth/types";
import { acquireDebugDeviceLease, ensureDtsReloadLeaseSession, releaseDebugDeviceLease } from "../debugging/repository";
import { listBridgesForUser } from "../deviceBridge/repository";
import { bridgeCanonicalDeviceId, type DeployReloadDeps } from "./deploy";
import { requireCurrentReloadLifecycle } from "./lifecycle";
import {
  requireDtsReload, requireDtsReloadProjectMutation, requireDtsReloadUserInvocation,
  type DtsReloadInvocationContext
} from "./policy";
import { clearDeviceResidueIfSource, getDeviceResidue } from "./residue";

export async function rebootReloadTarget(
  db: Database, auth: AuthContext,
  input: { bridgeId: string; targetRef: string; runId: string; confirmationToken: string },
  deps: DeployReloadDeps, context: DtsReloadInvocationContext
) {
  const { bridgeId, targetRef, runId } = input;
  requireDtsReload(auth);
  const invocation = await requireDtsReloadUserInvocation(auth, { context, action: "reboot", runId });
  if (input.confirmationToken !== "confirm-hdc-reboot") {
    throw new ApiError("VALIDATION_FAILED", "请手动确认重启。");
  }
  const organizationId = auth.organization.id;
  const actorUserId = auth.user.id;
  const deviceId = bridgeCanonicalDeviceId(bridgeId);
  const bridges = await listBridgesForUser(db, { organizationId, userId: actorUserId });
  const bridge = bridges.find((item) => item.id === bridgeId && item.revokedAt === null);
  if (!bridge) throw new ApiError("NOT_FOUND", "未找到当前账号的调试主机。");
  const residue = await getDeviceResidue(db, { organizationId, deviceId });
  const stale = () => new ApiError("CONFLICT", "调试目标或运行记录已变化，请重新检测设备。");
  if (!residue || residue.sourceRunId !== runId || residue.protocol !== "hdc" || residue.targetRef !== targetRef) {
    throw stale();
  }
  const { projectId } = residue;
  requireDtsReloadProjectMutation(auth, projectId);
  await requireCurrentReloadLifecycle(db, organizationId, runId);
  if (!deps.bridgeConnectionPool.isConnected(bridgeId)) {
    throw new ApiError("DEVICE_UNAVAILABLE", "请先连接调试主机。");
  }
  const capabilities = await deps.bridgeRpcClient.call(bridgeId, "bridge.getCapabilities", {}, { timeoutMs: 5_000 })
    .catch(() => { throw new ApiError("DEVICE_UNAVAILABLE", "无法连接调试主机，请重新检测。"); });
  if (!Array.isArray(capabilities.methods) || !capabilities.methods.includes("debug.rebootHdcTarget")) {
    throw new ApiError("CONFLICT", "请将调试主机上的 Bridge 升级至 0.1.2 或更高版本，或手动重启设备。",
      { code: "bridge-upgrade-required" });
  }

  // Use a distinct lease holder per click. A deploy or another reboot must never share this lease.
  const sessionId = `dts-reload:reboot:${randomUUID()}`;
  const lease = { organizationId, deviceId, sessionId, actorUserId };
  const audit = {
    invocation, projectId, app: "dts-reload", severity: "High" as const, action: "reboot",
    targetType: "dts-reload-run", targetId: runId, traceId: context.requestId, metadata: { bridgeId, targetRef }
  };
  await db.transaction(async (tx) => {
    await ensureDtsReloadLeaseSession(tx, {
      ...lease, bridgeId, bridgeMachineLabel: bridge.machineLabel, targetRef, protocol: "hdc"
    });
    if (!await acquireDebugDeviceLease(tx, { ...lease, leaseTtlMs: 45_000 })) {
      throw new ApiError("CONFLICT", "设备正在调试，请稍后再试。");
    }
  });
  try {
    const current = await getDeviceResidue(db, { organizationId, deviceId });
    if (current?.sourceRunId !== runId || current.projectId !== projectId ||
        current.protocol !== "hdc" || current.targetRef !== targetRef) throw stale();
    await writeTrustedMilestoneAudit(db, { ...audit, kind: "dts-reload-reboot-requested" });
    const sent = await db.transaction(async (tx) => {
      await requireCurrentReloadLifecycle(tx, organizationId, runId);
      const result = await deps.bridgeRpcClient.call(bridgeId, "debug.rebootHdcTarget", { targetRef }, { timeoutMs: 20_000 })
        .catch(() => null);
      // HDC acknowledgement confirms dispatch only. A disconnect or timeout is ambiguous: never retry automatically.
      const ok = result?.ok === true;
      if (ok) await clearDeviceResidueIfSource(tx, { organizationId, deviceId, sourceRunId: runId });
      await writeTrustedAuditEventInTx(asAuditTx(tx), {
        ...audit, kind: ok ? "dts-reload-reboot-sent" : "dts-reload-reboot-unconfirmed"
      });
      return ok;
    });
    if (!sent) throw new ApiError("DEVICE_UNAVAILABLE", "未确认重启指令，请先查看设备状态。");
    return { sent: true };
  } finally {
    await releaseDebugDeviceLease(db, lease);
  }
}
