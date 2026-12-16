import { useCallback, useEffect, useState } from "react";
import { detectDeviceTargets } from "@/application/bridge/detectDeviceTargets";
import type { DtsReloadRunSession, DtsReloadRunSessionSnapshot } from "@/application/dts-reload/dtsReloadRunSession";
import { useScopeKey } from "@/hooks/useScopeKey";
import { DEVICE_UNAVAILABLE_MESSAGE, toUserErrorMessage } from "@/infrastructure/http/userErrorMessage";
import type { DtsReloadPageProps, DtsReloadReachableTarget } from "./DtsReloadPage";

function currentBridge({ bridgeHealth, bridges }: Pick<DtsReloadRunSessionSnapshot, "bridgeHealth" | "bridges">) {
  const id = bridgeHealth?.connected && bridgeHealth.bridgeId?.trim();
  return id && bridges.some((bridge) => bridge.id === id) ? id : "";
}

function busy(snapshot: DtsReloadRunSessionSnapshot) {
  return snapshot.historyRunLoading || snapshot.starting || snapshot.deploying || snapshot.restoring;
}

type Result = { scope: number; targets: DtsReloadReachableTarget[]; error: string };

export function useDtsReloadTargetDetection(
  session: DtsReloadRunSession,
  detectTargets: DtsReloadPageProps["detectTargets"],
  snapshot: DtsReloadRunSessionSnapshot
) {
  const connectedBridgeId = currentBridge(snapshot);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  const scope = useScopeKey(session, connectedBridgeId, detectTargets, snapshot.historyRunLoading, attempt);
  // Capture readiness at the time of discovery. Completing a deployment should
  // not trigger another scan or silently replace the target just deployed to.
  const eligible = Boolean(connectedBridgeId && detectTargets && !busy(snapshot));
  const [request, setRequest] = useState({ scope, enabled: eligible, bridgeId: connectedBridgeId, disconnected: false });
  if (request.scope !== scope) {
    setRequest({ scope, enabled: eligible, bridgeId: connectedBridgeId,
      disconnected: Boolean(request.bridgeId && !connectedBridgeId) });
  }

  const runDetectTargets = useCallback(() => {
    // The connection wizard can keep this handler while bridge health changes.
    const current = session.getSnapshot();
    if (!detectTargets || busy(current)) return;
    if (!currentBridge(current)) {
      if (current.targetRef.trim()) session.setTargetRef("");
      setResult({ scope, targets: [], error: "本地 Device Bridge 未连接，请先连接本机后重新检测。" });
      return;
    }
    setAttempt((value) => value + 1);
  }, [session, detectTargets, scope]);

  useEffect(() => {
    if (snapshot.historyRunLoading) return;
    if (!request.enabled || !detectTargets) {
      if (!connectedBridgeId && (detectTargets || request.disconnected) && session.getSnapshot().targetRef.trim()) {
        session.setTargetRef("");
      }
      return;
    }
    let cancelled = false;
    if (session.getSnapshot().targetRef.trim()) session.setTargetRef("");
    const accept = () => {
      const current = session.getSnapshot();
      return !cancelled && !busy(current) && currentBridge(current) === connectedBridgeId;
    };
    void detectDeviceTargets(() => detectTargets(undefined, connectedBridgeId)).then((found) => {
      if (!accept()) return;
      const targets = found.filter((target) => !target.bridgeId || target.bridgeId === connectedBridgeId);
      setResult({ scope, targets, error: targets.length ? "" : "未检测到设备，请检查 USB 连接与调试授权后重新检测。" });
      const currentTarget = session.getSnapshot().targetRef.trim();
      if (currentTarget && !targets.some((target) => target.targetRef.trim() === currentTarget)) session.setTargetRef("");
      if (targets.length === 1) {
        const target = targets[0]!;
        if (target.protocol) session.setProtocol(target.protocol);
        const ref = target.targetRef.trim();
        if (ref && session.getSnapshot().targetRef !== ref) session.setTargetRef(ref);
      }
    }).catch((error) => {
      if (!accept()) return;
      if (session.getSnapshot().targetRef.trim()) session.setTargetRef("");
      const message = toUserErrorMessage(error, "设备检测失败，请稍后重试。");
      setResult({ scope, targets: [], error: message.startsWith(DEVICE_UNAVAILABLE_MESSAGE) ? "" : message });
    }).finally(() => {
      if (!cancelled) setResult((value) => value?.scope === scope ? value : { scope, targets: [], error: "" });
    });
    return () => { cancelled = true; };
  }, [connectedBridgeId, detectTargets, request, scope, session, snapshot.historyRunLoading]);

  const current = result?.scope === scope ? result : null;
  return {
    connectedBridgeId,
    runDetectTargets,
    detectingTargets: request.enabled && !current,
    targetsForSelectedBridge: current?.targets ?? [],
    targetDetectionError: current?.error ?? (request.disconnected ? "本地 Device Bridge 已断开，请重新连接后再检测。" : "")
  };
}
