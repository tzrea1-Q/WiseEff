import { describe, expect, it, vi } from "vitest";

import type { DebugSessionSnapshot, DeviceTarget, NodeOperationSnapshot } from "@/application/ports/DebuggingGateway";
import type { DebugParameter } from "@/domain/prototype/types";
import type { LocalBridgeProbeResult } from "@/infrastructure/http/bridgeConnectLauncher";

import {
  createNodeDebuggingSession,
  NODE_DEBUGGING_HIGH_RISK_WRITE_TOKEN,
  type NodeDebuggingSessionActions
} from "./nodeDebuggingSession";

describe("rollback consent", () => {
  const snapshot = {
    id: "snapshot", createdAt: "2026-05-27T09:00:00.000Z", risk: "High" as const,
    entries: [{ parameterId: "parameter", previousValue: "10", nextValue: "20" }]
  };

  it("rejects missing consent, changed evidence and consent predating a new detection", async () => {
    const actions = createActions();
    const session = createNodeDebuggingSession();
    await session.detect(actions, offlineProbe);
    await session.confirmRollback(actions, snapshot);
    session.requestRollback(snapshot);
    await session.confirmRollback(actions, { ...snapshot, entries: [] });
    await session.detect(actions, offlineProbe);
    expect(session.getSnapshot().rollbackPreview).toBeNull();
    await session.confirmRollback(actions, snapshot);
    expect(actions.rollbackSnapshot).not.toHaveBeenCalled();
  });

  it("locks duplicate submissions, handles an unknown result and requires fresh review", async () => {
    const rollbackSnapshot = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
    const actions = createActions({ rollbackSnapshot });
    const session = createNodeDebuggingSession();
    await session.detect(actions, offlineProbe);
    session.requestRollback(snapshot);
    const first = session.confirmRollback(actions, snapshot);
    expect(session.getSnapshot().rollingBack).toBe(true);
    session.cancelRollback();
    session.requestRollback(snapshot);
    await session.confirmRollback(actions, snapshot);
    await first;
    expect(session.getSnapshot().rollbackError).toContain("核对调试目标");
    await session.confirmRollback(actions, snapshot);
    expect(rollbackSnapshot).toHaveBeenCalledExactlyOnceWith({ snapshotId: snapshot.id, confirmationToken: "confirm-rollback" });
    session.cancelRollback();
    session.requestRollback(snapshot);
    await session.confirmRollback(actions, snapshot);
    expect(rollbackSnapshot).toHaveBeenCalledTimes(2);
    expect(session.getSnapshot().rollbackPreview).toBeNull();
  });
});

describe("automatic protocol selection", () => {
  it("ignores an empty-device failure when a newer detection finishes during its health probe", async () => {
    const health = { ok: true as const, paired: true, connected: true, bridgeId: "bridge-1", updatedAt: "2026-10-22T00:00:00Z" };
    let finishProbe!: (result: LocalBridgeProbeResult) => void;
    const probePending = new Promise<LocalBridgeProbeResult>((resolve) => { finishProbe = resolve; });
    const probe = vi.fn().mockResolvedValue({ health, reachability: "ok" })
      .mockResolvedValueOnce({ health, reachability: "ok" })
      .mockImplementationOnce(() => probePending);
    const actions = createActions({ detectAndStartSession: vi.fn()
      .mockRejectedValueOnce(new Error("No debug target detected."))
      .mockResolvedValue({ session: sessionSnapshot, target: deviceTarget }) });
    const session = createNodeDebuggingSession();
    const oldDetection = session.detect(actions, probe, { autoDetectProtocol: true });
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(2));

    await session.detect(actions, probe, { autoDetectProtocol: true });
    finishProbe({ health, reachability: "ok" });
    await oldDetection;

    expect(session.getSnapshot().connected).toBe(true);
    expect(session.getSnapshot().noDeviceDetected).toBe(false);
    expect(session.getSnapshot().events).not.toContainEqual(expect.objectContaining({ status: "检测失败" }));
  });

  it("uses the refreshed catalog before reading without waiting for a UI render", async () => {
    const newParameter = parameter({ id: "adb-only-node", nodePath: "/device/new-node" });
    const actions = createActions({
      refresh: vi.fn().mockResolvedValue([newParameter]),
      detectAndStartSession: vi.fn().mockResolvedValue({
        session: { ...sessionSnapshot, protocol: "adb" }, target: { ...deviceTarget, protocol: "adb" }
      })
    });
    const session = createNodeDebuggingSession({ initialParameters: [parameter({ id: "old-node" })], initialProtocol: "hdc" });
    await session.detect(actions, offlineProbe, { autoDetectProtocol: true });
    expect(session.getSnapshot().rows.map((row) => row.id)).toEqual(["adb-only-node"]);
    expect(actions.readNode).toHaveBeenCalledWith(expect.objectContaining({
      nodeId: "adb-only-node", sessionId: "session-1"
    }));
    expect(actions.readNode).not.toHaveBeenCalledWith(expect.objectContaining({ nodeId: "old-node" }));
  });

  it("retries catalog refresh after a detected protocol change fails", async () => {
    const actions = createActions({
      detectAndStartSession: vi.fn().mockResolvedValue({
        session: { ...sessionSnapshot, protocol: "adb" }, target: { ...deviceTarget, protocol: "adb" }
      }),
      refresh: vi.fn().mockRejectedValueOnce(new Error("catalog unavailable")).mockResolvedValue(undefined)
    });
    const session = createNodeDebuggingSession({ initialParameters: [parameter()], initialProtocol: "hdc" });
    await session.detect(actions, offlineProbe, { autoDetectProtocol: true });
    expect(session.getSnapshot().activeSessionId).toBeUndefined();
    expect(session.getSnapshot().protocol).toBe("hdc");
    await session.detect(actions, offlineProbe, { autoDetectProtocol: true });
    expect(actions.refresh).toHaveBeenCalledTimes(2);
    expect(actions.refresh).toHaveBeenLastCalledWith({ protocol: "adb" });
    expect(session.getSnapshot().protocol).toBe("adb");
    expect(session.getSnapshot().activeSessionId).toBe("session-1");
    expect(session.getSnapshot().detecting).toBe(false);
  });

  it("does not restore an older selected device after newer detection finishes", async () => {
    let finishRefresh!: () => void;
    const refreshPending = new Promise<void>((resolve) => { finishRefresh = resolve; });
    const oldTarget = { ...deviceTarget, id: "old-target", protocol: "adb" as const };
    const actions = createActions({
      refresh: vi.fn().mockImplementationOnce(() => refreshPending).mockResolvedValue(undefined),
      detectAndStartSession: vi.fn()
        .mockResolvedValueOnce({ session: { ...sessionSnapshot, id: "old-session", protocol: "adb" }, target: oldTarget })
        .mockResolvedValueOnce({ session: { ...sessionSnapshot, id: "new-session" }, target: deviceTarget })
    });
    const session = createNodeDebuggingSession({ initialParameters: [parameter()], initialProtocol: "hdc" });
    const selecting = session.selectBridgeTarget(oldTarget, actions);
    await vi.waitFor(() => expect(actions.refresh).toHaveBeenCalled());
    await session.detect(actions, offlineProbe, { autoDetectProtocol: true });
    finishRefresh();
    await selecting;
    expect(session.getSnapshot().activeSessionId).toBe("new-session");
    expect(session.getSnapshot().activeTargetId).toBe(deviceTarget.id);
    expect(session.getSnapshot().protocol).toBe("hdc");
    expect(session.getSnapshot().detecting).toBe(false);
  });
});

const sessionSnapshot: DebugSessionSnapshot = {
  id: "session-1",
  deviceId: "device-1",
  targetId: "target-1",
  protocol: "hdc",
  status: "active",
  startedAt: "2026-05-27T09:00:00.000Z",
  endedAt: null
};

const deviceTarget: DeviceTarget = {
  id: "target-1",
  deviceId: "device-1",
  protocol: "hdc",
  label: "Lab Target"
};

const offlineProbe: () => Promise<LocalBridgeProbeResult> = async () => ({
  health: null,
  reachability: "offline"
});

function parameter(overrides: Partial<DebugParameter> = {}): DebugParameter {
  return {
    id: "dbg-charge-input-current",
    name: "Charge input current",
    key: "charger.input_current_limit_ma",
    description: "",
    module: "charger",
    currentValue: "3600",
    targetValue: "3600",
    unit: "mA",
    range: "",
    risk: "Low",
    status: "已同步",
    nodePath: "/data/local/tmp/wiseeff_nodes/charger/input_current_limit_ma",
    accessMode: "RW",
    ...overrides
  };
}

function createActions(overrides: Partial<NodeDebuggingSessionActions> = {}): NodeDebuggingSessionActions {
  return {
    refresh: vi.fn().mockResolvedValue(undefined),
    detectAndStartSession: vi.fn().mockResolvedValue({ session: sessionSnapshot, target: deviceTarget }),
    readNode: vi.fn().mockResolvedValue({ ok: true, value: "3600" }),
    writeNode: vi.fn().mockResolvedValue({
      ok: true,
      verified: null,
      writeOutcome: "executed",
      readbackOutcome: "observed",
      value: "3700"
    }),
    rollbackSnapshot: vi.fn().mockResolvedValue(undefined),
    ...overrides
  };
}

function operation(overrides: Partial<NodeOperationSnapshot> = {}): NodeOperationSnapshot {
  return {
    id: "operation-write-1",
    sessionId: "session-1",
    nodeId: "dbg-charge-input-current",
    nodePath: "/data/local/tmp/wiseeff_nodes/charger/input_current_limit_ma",
    operationType: "write",
    status: "succeeded",
    verified: null,
    writeOutcome: "executed",
    readbackOutcome: "observed",
    durationMs: 10,
    createdAt: "2026-05-27T09:01:00.000Z",
    ...overrides
  };
}

describe("nodeDebuggingSession", () => {
  it.each([
    { ok: true, value: "cat: /sys/current: Permission denied", stdout: "cat: /sys/current: Permission denied" },
    { ok: true, value: "cat: /sys/current: Permission denied", stdout: "" },
    { ok: true, value: "", operation: operation({ operationType: "read", status: "failed", failureReason: "read denied" }) }
  ])("does not report automatic reads as successful when failure evidence exists: %j", async (result) => {
    const actions = createActions({ readNode: vi.fn().mockResolvedValue(result) });
    const session = createNodeDebuggingSession({ initialParameters: [parameter()], initialProtocol: "hdc" });
    await session.detect(actions, offlineProbe);
    await vi.waitFor(() => expect(session.getSnapshot().rows[0].activeOperation).toBeUndefined());
    expect(session.getSnapshot().rows[0].runtimeStatus).toBe("读取失败");
    expect(session.getSnapshot().rows[0].error).toBeTruthy();
  });

  it("keeps staged writes and the busy state through hydration, read failure and read retry", async () => {
    let completeRead!: (result: { ok: boolean; error: string }) => void;
    const actions = createActions({ readNode: vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { completeRead = resolve; }))
      .mockResolvedValue({ ok: true, value: "3700" }) });
    const session = createNodeDebuggingSession({ initialParameters: [parameter()], initialProtocol: "hdc" });
    await session.detect(actions, offlineProbe);
    session.setDraftValue(parameter().id, "3800");
    session.stashRow(parameter().id);
    session.syncParameters([parameter()]);
    expect(session.getSnapshot().rows[0]).toMatchObject({ runtimeStatus: "读取中", activeOperation: "read", pendingWrite: true });
    completeRead({ ok: false, error: "read denied" });
    await vi.waitFor(() => expect(session.getSnapshot().rows[0].runtimeStatus).toBe("读取失败"));
    expect(session.getSnapshot().pendingRows).toHaveLength(1);
    await session.retryRead(parameter().id, actions);
    expect(session.getSnapshot().rows[0]).toMatchObject({ runtimeStatus: "读取成功", pendingWrite: true, draftValue: "3800" });
    expect(session.getSnapshot().pendingRows).toHaveLength(1);
    expect(actions.writeNode).not.toHaveBeenCalled();
  });

  it("keeps an earlier value explicitly stale when a later read fails, then recovers", async () => {
    const actions = createActions();
    const session = createNodeDebuggingSession({ initialParameters: [parameter()], initialProtocol: "hdc" });
    await session.detect(actions, offlineProbe);
    await vi.waitFor(() => expect(session.getSnapshot().rows[0].runtimeStatus).toBe("读取成功"));
    vi.mocked(actions.readNode).mockRejectedValueOnce(new Error("read timeout"));
    await session.retryRead(parameter().id, actions);
    expect(session.getSnapshot().rows[0]).toMatchObject({ runtimeStatus: "读取失败", lastReadValue: "3600", currentValueStale: true });
    await session.retryRead(parameter().id, actions);
    expect(session.getSnapshot().rows[0]).toMatchObject({ runtimeStatus: "读取成功", currentValueStale: false, error: undefined });
  });

  it.each(["", "0"])("treats the readable value %j as a successful observation", async (value) => {
    const actions = createActions({ readNode: vi.fn().mockResolvedValue({ ok: true, value }) });
    const session = createNodeDebuggingSession({ initialParameters: [parameter()], initialProtocol: "hdc" });
    await session.detect(actions, offlineProbe);
    await vi.waitFor(() => expect(session.getSnapshot().rows[0].runtimeStatus).toBe("读取成功"));
    expect(session.getSnapshot().rows[0]).toMatchObject({ lastReadValue: value, runtimeCurrentValue: value, currentValueStale: false });
  });

  it("does not relabel a failed write as executed after a successful read", async () => {
    const actions = createActions({ writeNode: vi.fn().mockResolvedValue({
      ok: false, writeOutcome: "failed", readbackOutcome: "not_requested",
      operation: operation({ status: "failed", writeOutcome: "failed", readbackOutcome: "not_requested" })
    }) });
    const session = createNodeDebuggingSession({ initialParameters: [parameter()], initialProtocol: "hdc" });
    await session.detect(actions, offlineProbe);
    await vi.waitFor(() => expect(session.getSnapshot().rows[0].runtimeStatus).toBe("读取成功"));
    session.setDraftValue(parameter().id, "3800");
    await session.requestWrite(parameter().id, actions);
    expect(session.getSnapshot().rows[0].runtimeStatus).toBe("写入失败");
    await session.retryRead(parameter().id, actions);
    expect(session.getSnapshot().rows[0]).toMatchObject({ runtimeStatus: "读取成功", writeOutcome: "failed", readbackOutcome: "not_requested", pendingWrite: true });
    expect(actions.readNode).toHaveBeenLastCalledWith(expect.not.objectContaining({ relatedOperationId: expect.any(String) }));
    expect(actions.writeNode).toHaveBeenCalledOnce();
  });

  it("stores the detected session id and target and passes that session id on later writes", async () => {
    const actions = createActions();
    const session = createNodeDebuggingSession({
      initialParameters: [parameter()],
      readProtocol: () => "hdc",
      writeProtocol: () => undefined
    });

    await session.detect(actions, offlineProbe);

    const snapshot = session.getSnapshot();
    expect(snapshot.activeSessionId).toBe("session-1");
    expect(snapshot.activeTargetId).toBe("target-1");
    expect(snapshot.target).toBe("Lab Target");
    expect(snapshot.connected).toBe(true);

    session.setDraftValue("dbg-charge-input-current", "3700");
    await session.requestWrite("dbg-charge-input-current", actions);

    expect(actions.writeNode).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "session-1",
        target: "target-1",
        nodeId: "dbg-charge-input-current",
        value: "3700"
      })
    );
  });

  it("clears the active session on protocol switch so the next detect uses the new protocol", async () => {
    const actions = createActions();
    const session = createNodeDebuggingSession({
      initialParameters: [parameter()],
      readProtocol: () => "hdc",
      writeProtocol: () => undefined
    });

    await session.detect(actions, offlineProbe);
    expect(session.getSnapshot().activeSessionId).toBe("session-1");

    session.setProtocol("adb", actions);
    await Promise.resolve();

    expect(session.getSnapshot().activeSessionId).toBeUndefined();
    expect(session.getSnapshot().activeTargetId).toBeUndefined();
    expect(session.getSnapshot().target).toBeUndefined();
    expect(session.getSnapshot().protocol).toBe("adb");
    expect(actions.refresh).toHaveBeenCalledWith({ protocol: "adb" });
    expect(actions.detectAndStartSession).toHaveBeenCalledTimes(1);

    await session.detect(actions, offlineProbe);

    expect(actions.detectAndStartSession).toHaveBeenLastCalledWith({ protocol: "adb" });
    expect(actions.detectAndStartSession).toHaveBeenCalledTimes(2);
  });

  it("does not call gateway write when a high-risk write is cancelled", async () => {
    const actions = createActions();
    const session = createNodeDebuggingSession({
      initialParameters: [parameter({ risk: "High" })],
      readProtocol: () => "hdc",
      writeProtocol: () => undefined
    });

    await session.detect(actions, offlineProbe);
    await session.requestWrite("dbg-charge-input-current", actions);

    expect(session.getSnapshot().pendingHighRiskWrite?.id).toBe("dbg-charge-input-current");
    expect(actions.writeNode).not.toHaveBeenCalled();

    session.cancelWrite();

    expect(session.getSnapshot().pendingHighRiskWrite).toBeNull();
    expect(actions.writeNode).not.toHaveBeenCalled();
  });

  it("attaches the high-risk confirmation token only after confirmWrite", async () => {
    const actions = createActions();
    const session = createNodeDebuggingSession({
      initialParameters: [parameter({ risk: "High" })],
      readProtocol: () => "hdc",
      writeProtocol: () => undefined
    });

    await session.detect(actions, offlineProbe);
    await session.requestWrite("dbg-charge-input-current", actions);
    await session.confirmWrite(actions);

    expect(actions.writeNode).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "session-1",
        confirmationToken: NODE_DEBUGGING_HIGH_RISK_WRITE_TOKEN
      })
    );
  });

  it("treats 1 to 0x1 as an executed write with an observed value", async () => {
    const actions = createActions({
      writeNode: vi.fn().mockResolvedValue({
        ok: true,
        verified: null,
        writeOutcome: "executed",
        readbackOutcome: "observed",
        value: "0x1",
        operation: operation({ requestedValue: "1", readbackValue: "0x1" })
      })
    });
    const session = createNodeDebuggingSession({
      initialParameters: [parameter()],
      readProtocol: () => "hdc",
      writeProtocol: () => undefined
    });

    await session.detect(actions, offlineProbe);
    session.setDraftValue("dbg-charge-input-current", "1");
    await expect(session.requestWrite("dbg-charge-input-current", actions)).resolves.toBe(true);

    expect(session.getSnapshot().rows[0]).toMatchObject({
      runtimeStatus: "写入已回读",
      runtimeCurrentValue: "0x1",
      lastReadValue: "0x1",
      writeOutcome: "executed",
      readbackOutcome: "observed",
      currentValueStale: false,
      error: undefined
    });
    expect(session.getSnapshot().events.at(-1)?.status).toBe("已回读");
  });

  it("retains complete complex output and command diagnostics for expandable history", async () => {
    const fullValue = JSON.stringify({ values: Array.from({ length: 80 }, (_, index) => index) });
    const actions = createActions({
      readNode: vi.fn().mockResolvedValue({
        ok: true,
        value: fullValue,
        stdout: `${fullValue}\n`,
        stderr: "read warning",
        operation: operation({ operationType: "read", readValue: fullValue, valueKind: "complex", valueFormat: "json" })
      }),
      writeNode: vi.fn().mockResolvedValue({
        ok: true,
        writeOutcome: "executed",
        readbackOutcome: "observed",
        value: fullValue,
        writeResult: { ok: true, stdout: "write complete\n", stderr: "write warning" },
        readResult: { ok: true, stdout: `${fullValue}\n`, stderr: "readback warning" },
        operation: operation({ requestedValue: fullValue, readbackValue: fullValue, valueKind: "complex", valueFormat: "json" })
      })
    });
    const session = createNodeDebuggingSession({
      initialParameters: [parameter({ valueKind: "complex", valueFormat: "json", targetValue: fullValue })],
      readProtocol: () => "hdc",
      writeProtocol: () => undefined
    });
    await session.detect(actions, offlineProbe);
    await vi.waitFor(() => expect(session.getSnapshot().events.some((event) => event.stdout === `${fullValue}\n`)).toBe(true));
    expect(session.getSnapshot().events.find((event) => event.action === "read")?.stderr).toBe("read warning");
    await session.requestWrite("dbg-charge-input-current", actions);
    const event = session.getSnapshot().events.at(-1);
    expect(event?.stdout).toContain("write complete\n");
    expect(event?.stdout).toContain(`${fullValue}\n`);
    expect(event?.stderr).toBe("write warning\nreadback warning");
    expect(event?.valuePreview).toBeDefined();
  });

  it("preserves the previous current value after readback failure and retries with a linked read only", async () => {
    const readNode = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: "3600" })
      .mockResolvedValueOnce({
        ok: true,
        value: "0x1",
        operation: operation({
          id: "operation-read-2",
          operationType: "read",
          readValue: "0x1",
          relatedOperationId: "operation-write-1",
          writeOutcome: undefined,
          readbackOutcome: undefined,
          verified: true
        })
      });
    const writeNode = vi.fn().mockResolvedValue({
      ok: true,
      verified: null,
      writeOutcome: "executed",
      readbackOutcome: "failed",
      error: "read timed out",
      operation: operation({ readbackOutcome: "failed", failureReason: "read timed out" })
    });
    const actions = createActions({ readNode, writeNode });
    const session = createNodeDebuggingSession({
      initialParameters: [parameter()],
      readProtocol: () => "hdc",
      writeProtocol: () => undefined
    });

    await session.detect(actions, offlineProbe);
    await vi.waitFor(() => expect(readNode).toHaveBeenCalledOnce());
    session.setDraftValue("dbg-charge-input-current", "1");
    await session.requestWrite("dbg-charge-input-current", actions);

    expect(session.getSnapshot().rows[0]).toMatchObject({
      runtimeStatus: "回读失败",
      runtimeCurrentValue: "3600",
      lastReadValue: "3600",
      readbackOutcome: "failed",
      currentValueStale: true,
      lastWriteOperationId: "operation-write-1"
    });

    await session.retryRead("dbg-charge-input-current", actions);

    expect(readNode).toHaveBeenLastCalledWith(expect.objectContaining({ relatedOperationId: "operation-write-1" }));
    expect(writeNode).toHaveBeenCalledOnce();
    expect(session.getSnapshot().rows[0]).toMatchObject({
      runtimeCurrentValue: "0x1",
      currentValueStale: false,
      readbackOutcome: "observed"
    });
  });

  it("keeps unknown writes distinct from failures and marks the current value stale", async () => {
    const actions = createActions({
      writeNode: vi.fn().mockResolvedValue({
        ok: false,
        verified: null,
        writeOutcome: "unknown",
        readbackOutcome: "unknown",
        error: "Device Bridge result did not include outcome details; upgrade the Bridge and read the node again.",
        operation: operation({
          status: "unknown",
          writeOutcome: "unknown",
          readbackOutcome: "unknown",
          failureReason: "Device Bridge result did not include outcome details; upgrade the Bridge and read the node again."
        })
      })
    });
    const session = createNodeDebuggingSession({
      initialParameters: [parameter()],
      readProtocol: () => "hdc",
      writeProtocol: () => undefined
    });

    await session.detect(actions, offlineProbe);
    await session.requestWrite("dbg-charge-input-current", actions);

    expect(session.getSnapshot().rows[0]).toMatchObject({
      runtimeStatus: "写入结果未知",
      writeOutcome: "unknown",
      readbackOutcome: "unknown",
      currentValueStale: true,
      error: "写入结果未知，请升级 Device Bridge 后重新读取节点"
    });
    expect(session.getSnapshot().events.at(-1)).toMatchObject({
      status: "写入结果未知",
      stderr: "写入结果未知，请升级 Device Bridge 后重新读取节点"
    });
    await session.retryRead(parameter().id, actions);
    expect(session.getSnapshot().rows[0]).toMatchObject({
      runtimeStatus: "写入结果未知", writeOutcome: "unknown", readbackOutcome: "observed", currentValueStale: false
    });
    expect(actions.writeNode).toHaveBeenCalledOnce();
  });

  it("surfaces unsupported readback without turning the executed write into a failure", async () => {
    const actions = createActions({
      writeNode: vi.fn().mockResolvedValue({
        ok: true,
        verified: null,
        writeOutcome: "executed",
        readbackOutcome: "unsupported",
        operation: operation({ readbackOutcome: "unsupported" })
      })
    });
    const session = createNodeDebuggingSession({
      initialParameters: [parameter()],
      readProtocol: () => "hdc",
      writeProtocol: () => undefined
    });

    await session.detect(actions, offlineProbe);
    await session.requestWrite("dbg-charge-input-current", actions);

    expect(session.getSnapshot().rows[0]).toMatchObject({
      runtimeStatus: "写入已执行",
      writeOutcome: "executed",
      readbackOutcome: "unsupported",
      currentValueStale: true,
      error: undefined
    });
    expect(session.getSnapshot().events.at(-1)?.status).toBe("不支持回读");
  });
});
