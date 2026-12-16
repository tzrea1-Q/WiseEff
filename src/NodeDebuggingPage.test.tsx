import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps, ReactNode } from "react";
import { useEffect, useMemo, useReducer, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appReducer } from "@/application/state/appState";
import { createDebuggingRuntimeActions, debuggingRuntimeFailureNotification } from "./application/debugging/debuggingRuntime";
import type { DebuggingRuntimeActions } from "./application/debugging/debuggingRuntime";
import { ToastProvider } from "./components/common/toast/ToastProvider";
import type { DebuggingGateway, NodeOperationSnapshot, NodeReadResult } from "./application/ports/DebuggingGateway";
import { TopBarActionsContext } from "./components/layout";
import { NodeDebuggingPage } from "./NodeDebuggingPage";
import { initialState } from "@/infrastructure/mock/prototypeState";
import type { PrototypeState } from "./domain/prototype/types";
import type { DebugParameter } from "./domain/debugging/types";
import { resolveLocalBridgeHealthUrl } from "./infrastructure/http/localBridgeHttpUrl";
import { resolveWiseEffApiBaseUrl } from "./infrastructure/http/runtimeMode";
import * as bridgeLauncher from "./infrastructure/http/bridgeConnectLauncher";
import { createMockDebuggingBridgeSeams, createMockDebuggingGateway } from "./infrastructure/mock/mockDebuggingGateway";
import { createTestDebuggingGateway, renderApp } from "./test/harness";
import { createMockKnowledgeFixtures, createMockKnowledgeRepository } from "./infrastructure/mock/mockKnowledgeRepository";

/**
 * Bridge download links resolve against the configured API base (see
 * resolveDeviceBridgeDownloadUrl), so expectations must derive from the same
 * runtime config instead of hardcoding the default 127.0.0.1:8787 — otherwise
 * any VITE_WISEEFF_API_BASE_URL override (e.g. dead-port isolation) misfires.
 */
const expectedBridgeDownloadBase = resolveWiseEffApiBaseUrl().replace(/\/$/, "");

const userState = { ...initialState, activeRoleId: "user" };

// Each readable node adds a gateway read and a table update. Keep the real
// node metadata and runtime, with just the nodes involved in each scenario.
function withDebugNodes(...ids: string[]) {
  const debugParameters = userState.debugParameters.filter((node) => ids.includes(node.id));
  if (debugParameters.length !== ids.length) throw new Error(`Missing fixture for ${ids.join(", ")}`);
  return { ...userState, debugParameters };
}

const apiSession = {
  id: "api-session-1",
  projectId: userState.activeProjectId,
  deviceId: "api-device-1",
  targetId: "api-target-1",
  protocol: "hdc" as const,
  status: "active" as const,
  startedAt: "2026-05-27T09:00:00.000Z",
  endedAt: null
};
const apiTarget = { id: "api-target-1", deviceId: "api-device-1", protocol: "hdc" as const, label: "API Gateway Target" };
const adbSession = { ...apiSession, id: "api-session-adb-1", protocol: "adb" as const };
const adbTarget = { ...apiTarget, protocol: "adb" as const };

describe("debug-node related knowledge", () => {
  it.each(["no-definition", "no-permission"])("hides related knowledge for %s", async (state) => {
    const load = vi.fn(async () => []);
    const parameter: DebugParameter = { ...userState.debugParameters[0],
      definitionId: state === "no-definition" ? undefined : "definition-node" };
    renderNodeDebuggingPage({
      state: { ...userState, debugParameters: [parameter] },
      debuggingActions: createDebuggingActions(),
      relatedKnowledge: state === "no-permission" ? undefined : { load, onOpenEntry: vi.fn() }
    });
    fireEvent.click(await screen.findByRole("button", { name: /查看\/修改|查看详情/ }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByText("相关知识")).not.toBeInTheDocument();
    expect(load).not.toHaveBeenCalled();
  });

  it("shows published knowledge for the node definition and opens the entry", async () => {
    const fixtures = createMockKnowledgeFixtures();
    const entries = (["published", "draft", "archived"] as const).map((status) => ({
      ...fixtures.entries[0], id: status, title: `${status}知识`, status,
      parameterReferences: [{ kind: "definition" as const, definitionId: "definition-node", availability: "current" as const,
        lifecycle: "active" as const, propertyKey: null, displayName: null, driverModule: null,
        createdByUserId: null, createdAt: "2026-10-21T00:00:00Z" }]
    }));
    const knowledge = createMockKnowledgeRepository({}, { entries, revisions: [] });
    const load = vi.fn(async (id: string) => (await knowledge.relatedToDefinition(id)).items);
    const onOpenEntry = vi.fn();
    const parameter: DebugParameter = { ...userState.debugParameters[0], definitionId: "definition-node" };
    renderNodeDebuggingPage({
      state: { ...userState, debugParameters: [parameter] },
      debuggingActions: createDebuggingActions(), relatedKnowledge: { load, onOpenEntry }
    });
    fireEvent.click(await screen.findByRole("button", { name: /查看\/修改|查看详情/ }));
    fireEvent.click(await screen.findByRole("button", { name: /published知识/ }));
    expect(load).toHaveBeenCalledWith("definition-node");
    expect(onOpenEntry).toHaveBeenCalledWith("published");
    expect(screen.queryByText("draft知识")).not.toBeInTheDocument();
    expect(screen.queryByText("archived知识")).not.toBeInTheDocument();
  });
});

async function confirmHighRiskWriteIfPrompted() {
  const dialog = await screen.findByRole("dialog", { name: "确认高风险节点写入" });
  fireEvent.click(within(dialog).getByRole("button", { name: /^确认写入$/ }));
}

/** Connected-state label of the seeded mock gateway story (Mock Bridge · MOCK-AURORA-001). */
const mockStoryConnectedLabel = /已连接：Mock Bridge · MOCK-AURORA-001/;

function createDebuggingActions(overrides: Partial<DebuggingRuntimeActions> = {}): DebuggingRuntimeActions {
  const readValueForNode = (nodeId?: string) => (nodeId === "dbg-charge-input-current" ? "3651" : "12");

  return {
    refresh: vi.fn().mockResolvedValue(undefined),
    detectAndStartSession: vi.fn().mockResolvedValue({ session: apiSession, target: apiTarget }),
    readNode: vi.fn(async (input) => {
      const nodeId = input.nodeId ?? input.parameterId;
      const value = readValueForNode(nodeId);
      return {
        ok: true,
        value,
        stdout: `${value}\n`,
        durationMs: 7,
        operation: {
          id: `op-read-${nodeId}`,
          sessionId: apiSession.id,
          parameterId: nodeId,
          nodePath: input.nodePath,
          operationType: "read",
          status: "succeeded",
          readValue: value,
          verified: true,
          durationMs: 7,
          createdAt: "2026-05-27T09:00:01.000Z"
        }
      };
    }),
    writeNode: vi.fn().mockResolvedValue({
      ok: true,
      value: "3700",
      verified: true,
      writeResult: { ok: true, stdout: "write ok\n", durationMs: 8 },
      readResult: { ok: true, value: "3700", stdout: "3700\n", durationMs: 9 },
      operation: {
        id: "op-write-1",
        sessionId: apiSession.id,
        nodeId: "dbg-charge-input-current",
        nodePath: "/data/local/tmp/wiseeff_nodes/charger/input_current_limit_ma",
        operationType: "write",
        status: "succeeded",
        requestedValue: "3700",
        readbackValue: "3700",
        verified: true,
        durationMs: 17,
        createdAt: "2026-05-27T09:00:02.000Z"
      }
    }),
    pushValues: vi.fn(),
    rollbackSnapshot: vi.fn(),
    rollbackLastSnapshot: vi.fn(),
    connectDevice: vi.fn(),
    ...overrides
  };
}

function mockFetchSequence(responses: unknown[]) {
  vi.spyOn(globalThis, "fetch").mockImplementation(vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    // LocalDeviceBridgePanel probes local bridge health, lists registered bridges and
    // fetches the install manifest on mount. Answer these fixed endpoints directly so
    // they neither steal an hdc response from the queue nor receive a shape without
    // `items`.
    if (url.includes("/health")) {
      throw new TypeError("Failed to fetch");
    }
    if (url.includes("/api/v1/device-bridges/releases") || url.includes("/api/v1/device-bridges/mine")) {
      return new Response(JSON.stringify({ items: [] }));
    }
    const next = responses.shift();
    return new Response(JSON.stringify(next ?? { ok: true }));
  }) as typeof fetch);
}

function findRowByText(text: string, table = screen.getByRole("table")) {
  const row = Array.from(table.querySelectorAll("tbody tr")).find((item) =>
    item.textContent?.includes(text)
  );
  if (!row) {
    throw new Error(`Cannot find row containing ${text}`);
  }
  return row as HTMLElement;
}

function getNodeDetailDialog(name?: string) {
  return screen.getByRole("dialog", { name: name ?? /.+/ });
}

function currentValueCell(row: HTMLElement) {
  const cell = row.querySelector('[data-label="当前值"]');
  if (!cell) {
    throw new Error("Cannot find current value cell");
  }
  return cell as HTMLElement;
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

type NodeDebuggingPageProps = ComponentProps<typeof NodeDebuggingPage>;

function NodeDebuggingPageHarness({ pageProps }: { pageProps: NodeDebuggingPageProps }) {
  const [topBarActions, setTopBarActions] = useState<ReactNode | null>(null);
  const [topBarLeadingActions, setTopBarLeadingActions] = useState<ReactNode | null>(null);
  const context = useMemo(() => ({ setActions: setTopBarActions, setLeadingActions: setTopBarLeadingActions }), []);
  return (
    <ToastProvider>
      <TopBarActionsContext.Provider value={context}>
        <div className="topbar-page-actions">{topBarLeadingActions}{topBarActions}</div>
        <NodeDebuggingPage {...pageProps} />
      </TopBarActionsContext.Provider>
    </ToastProvider>
  );
}

function renderNodeDebuggingPage(pageProps: NodeDebuggingPageProps) {
  const view = render(<NodeDebuggingPageHarness pageProps={pageProps} />);
  return {
    ...view,
    rerender: (nextProps: NodeDebuggingPageProps) =>
      view.rerender(<NodeDebuggingPageHarness pageProps={nextProps} />)
  };
}

/**
 * Wires the page to the real app reducer and debugging runtime so the
 * write -> snapshot -> rollback chain is exercised through the same seams
 * production uses, instead of a pre-baked lastDebugSnapshot prop.
 */
function StatefulNodeDebuggingHarness({
  gateway,
  initialAppState,
  pageProps = {}
}: {
  gateway: DebuggingGateway;
  initialAppState: PrototypeState;
  pageProps?: Omit<NodeDebuggingPageProps, "state" | "debuggingActions">;
}) {
  const [state, dispatch] = useReducer(appReducer, initialAppState);
  const [store] = useState(() => {
    let current = initialAppState;
    return { getState: () => current, update: (next: PrototypeState) => { current = next; } };
  });
  useEffect(() => { store.update(state); }, [state, store]);
  const debuggingActions = useMemo(
    () =>
      createDebuggingRuntimeActions({
        mode: pageProps.runtimeMode ?? "api",
        gateway,
        dispatch,
        getState: store.getState
      }),
    [gateway, pageProps.runtimeMode, store]
  );
  return <NodeDebuggingPageHarness pageProps={{ ...pageProps, state, debuggingActions }} />;
}

beforeEach(() => {
  window.history.replaceState(null, "", "/node-debugging");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("/node-debugging", () => {
  it.each(["loading", "error"] as const)("blocks toolbar device writes when a connected catalog becomes %s", async (runtimeStatus) => {
    const debuggingActions = createDebuggingActions();
    const state: PrototypeState = { ...userState, debuggingActiveSessionId: apiSession.id, lastDebugSnapshot: {
      id: "snapshot-toolbar", createdAt: "2026-05-27T09:00:00.000Z", risk: "Low",
      entries: [{ parameterId: userState.debugParameters[0].id, previousValue: "3600", nextValue: "3700" }]
    } };
    const view = renderNodeDebuggingPage({ state, debuggingActions });
    await screen.findByText(/已连接：API Gateway Target/);
    fireEvent.click(within(findRowByText("charger.input_current_limit_ma")).getByRole("button", { name: /查看\/修改/ }));
    fireEvent.change(within(getNodeDetailDialog()).getByLabelText("目标写入值"), { target: { value: "3700" } });
    fireEvent.click(within(getNodeDetailDialog()).getByRole("button", { name: "暂存" }));
    expect(screen.getByRole("button", { name: /批量下发节点|下发选中/ })).toBeEnabled();
    expect(screen.getByRole("button", { name: "回滚快照" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "回滚快照" }));

    view.rerender({ state, debuggingActions, runtimeStatus, runtimeError: "节点目录不可用" });
    expect(screen.getByRole("button", { name: /批量下发节点|下发选中/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "回滚快照" })).toBeDisabled();
    const review = within(screen.getByRole("dialog", { name: "确认回滚到上次快照" }));
    expect(review.getByRole("button", { name: /确认回滚/ })).toBeDisabled();
    expect(review.getByRole("alert")).toHaveTextContent("调试状态或快照已变化");
    fireEvent.click(review.getByRole("button", { name: "取消" }));
    expect(debuggingActions.rollbackSnapshot).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: "节点操作记录" })).toBeInTheDocument();
  });

  it("blocks empty snapshots and rejects replacing a snapshot while its review is open", async () => {
    const debuggingActions = createDebuggingActions();
    const connected = { ...userState, debuggingActiveSessionId: apiSession.id };
    const empty = { id: "empty", createdAt: "2026-05-27T09:00:00.000Z", risk: "Low" as const, entries: [] };
    const view = renderNodeDebuggingPage({ state: { ...connected, lastDebugSnapshot: empty }, debuggingActions });
    await screen.findByText(/已连接：API Gateway Target/);
    expect(screen.getByRole("button", { name: "回滚快照" })).toBeDisabled();
    const current = { ...empty, id: "current", entries: [{ parameterId: "p", previousValue: "1", nextValue: "2" }] };
    view.rerender({ state: { ...connected, debuggingActiveSessionId: "another-session", lastDebugSnapshot: current }, debuggingActions });
    expect(screen.getByRole("button", { name: "回滚快照" })).toBeDisabled();
    view.rerender({ state: { ...connected, lastDebugSnapshot: current }, debuggingActions });
    fireEvent.click(screen.getByRole("button", { name: "回滚快照" }));
    view.rerender({ state: { ...connected, lastDebugSnapshot: { ...current, id: "replacement" } }, debuggingActions });
    const review = within(screen.getByRole("dialog", { name: "确认回滚到上次快照" }));
    expect(review.getByText("current")).toBeVisible();
    expect(review.getByRole("button", { name: /确认回滚/ })).toBeDisabled();
    expect(debuggingActions.rollbackSnapshot).not.toHaveBeenCalled();
  });

  it("keeps node tasks available when module navigation is collapsed and remembers the choice", async () => {
    const props = { state: userState, debuggingActions: createDebuggingActions() };
    const first = renderNodeDebuggingPage(props);
    await screen.findByText(/已连接：API Gateway Target/);

    const toolbar = screen.getByRole("group", { name: "工作台操作" });
    expect(within(toolbar).getByRole("button", { name: "批量下发节点" })).toBeDisabled();
    const task = screen.getByRole("region", { name: "节点调试任务" });
    expect(within(task).getByRole("table", { name: "调试节点读写" })).toBeInTheDocument();
    expect(findRowByText("charger.input_current_limit_ma").querySelector('[data-row-status]'))
      .toHaveTextContent("读取成功");
    expect(task).not.toContainElement(screen.getByRole("region", { name: "本地设备连接" }));
    fireEvent.click(screen.getByRole("button", { name: "收起模块导航" }));
    expect(screen.queryByRole("tree", { name: "调试节点模块树" })).not.toBeInTheDocument();
    expect(within(task).getByRole("table")).toBeVisible();

    first.unmount();
    renderNodeDebuggingPage(props);
    expect(screen.getByRole("button", { name: "展开模块导航" })).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(screen.getByRole("button", { name: "展开模块导航" }));
    expect(screen.getByRole("tree", { name: "调试节点模块树" })).toBeVisible();
  });

  it("explains an unreachable local Bridge and keeps its technical detail expandable", async () => {
    vi.spyOn(bridgeLauncher, "connectLocalBridge").mockResolvedValue({ reachable: true, ok: true, accepted: true });
    vi.spyOn(bridgeLauncher, "pollLocalBridgeHealth").mockResolvedValue(null);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/health")) throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify({ items: [], code: "123456", expiresAt: "2099-01-01T00:00:00Z" }));
    });
    renderNodeDebuggingPage({ state: userState, debuggingActions: createDebuggingActions() });

    const connect = await screen.findByRole("button", { name: "连接本机" });
    await waitFor(() => expect(connect).toBeEnabled());
    fireEvent.click(connect);

    const message = await screen.findByText("无法连接本地 Bridge，请确认本机 Bridge 已启动，然后刷新代理状态重试。");
    const alert = message.closest('[role="alert"]') as HTMLElement;
    expect(within(alert).getByRole("button", { name: "刷新代理状态" })).toBeEnabled();
    const detail = within(alert).getByText("Failed to fetch");
    const disclosure = detail.closest("details") as HTMLDetailsElement;
    expect(disclosure.open).toBe(false);
    fireEvent.click(within(alert).getByText("技术详情"));
    expect(disclosure.open).toBe(true);
  });

  it("uses API gateway actions to auto-detect and shows the returned target label", async () => {
    const debuggingActions = createDebuggingActions();
    renderNodeDebuggingPage({ state: userState, debuggingActions });

    await waitFor(() => expect(debuggingActions.detectAndStartSession).toHaveBeenCalledWith({ autoDetectProtocol: true }));
    expect(await screen.findByText(/已连接：API Gateway Target/)).toBeInTheDocument();
  });

  it("shows an empty-device alert with an online Bridge and clears it on redetection", async () => {
    const gateway = createTestDebuggingGateway({ detectTargets: vi.fn().mockResolvedValue([]) });
    render(<StatefulNodeDebuggingHarness
      gateway={gateway}
      initialAppState={userState}
      pageProps={createMockDebuggingBridgeSeams()}
    />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "未检测到设备，请检查 USB 连接与调试授权后重新检测。"
    );
    expect(gateway.createSession).not.toHaveBeenCalled();

    const detection = createDeferred<Awaited<ReturnType<DebuggingGateway["detectTargets"]>>>();
    vi.mocked(gateway.detectTargets).mockReturnValue(detection.promise);
    fireEvent.click(screen.getByRole("button", { name: "重新检测" }));
    await waitFor(() => expect(screen.getByText("检测中...")).toBeInTheDocument());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await act(async () => { detection.resolve([apiTarget]); });
    expect(await screen.findByText(/已连接：API Gateway Target/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps Bridge recovery guidance without a USB alert when the Bridge is offline", async () => {
    const gateway = createTestDebuggingGateway({ detectTargets: vi.fn().mockResolvedValue([]) });
    render(<StatefulNodeDebuggingHarness gateway={gateway} initialAppState={userState} pageProps={{
      ...createMockDebuggingBridgeSeams(),
      probeBridgeHealth: async () => ({ health: null, reachability: "offline" })
    }} />);

    await screen.findByText("未连接设备");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "连接本机" })).toBeInTheDocument();
  });

  it("automatically uses the discovered protocol without exposing protocol tabs", async () => {
    const debuggingActions = createDebuggingActions({
      detectAndStartSession: vi.fn().mockResolvedValue({ session: adbSession, target: adbTarget })
    });
    renderNodeDebuggingPage({ state: userState, debuggingActions });

    await screen.findByText(/已连接：API Gateway Target/);
    expect(screen.queryByRole("tablist", { name: "连接协议" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /HDC|ADB/ })).not.toBeInTheDocument();
    await waitFor(() => expect(debuggingActions.detectAndStartSession).toHaveBeenLastCalledWith({ autoDetectProtocol: true }));
    expect(screen.getByRole("region", { name: "节点调试参数" })).toBeInTheDocument();
    await waitFor(() => expect(debuggingActions.readNode).toHaveBeenCalledWith(expect.objectContaining({ sessionId: adbSession.id })));
  });

  it("refreshes runtime parameters for the automatically discovered protocol", async () => {
    const debuggingActions = createDebuggingActions({
      detectAndStartSession: vi.fn().mockResolvedValue({ session: adbSession, target: adbTarget })
    });
    renderNodeDebuggingPage({ state: userState, debuggingActions });

    await screen.findByText(/已连接：API Gateway Target/);
    await waitFor(() => expect(debuggingActions.refresh).toHaveBeenCalledWith({ protocol: "adb" }));
  });

  it("detects the replacement device automatically when detection is requested again", async () => {
    const debuggingActions = createDebuggingActions({
      detectAndStartSession: vi.fn()
        .mockResolvedValueOnce({ session: apiSession, target: apiTarget })
        .mockResolvedValue({ session: adbSession, target: adbTarget })
    });
    renderNodeDebuggingPage({ state: userState, debuggingActions });

    expect(await screen.findByText(/已连接：API Gateway Target/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "重新检测" }));

    await waitFor(() => expect(debuggingActions.detectAndStartSession).toHaveBeenLastCalledWith({ autoDetectProtocol: true }));
    expect(debuggingActions.detectAndStartSession).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/切换协议后需要重新检测设备/)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/已连接：API Gateway Target/)).toBeInTheDocument());
  });

  it("disables rows that are missing a binding for the selected protocol", () => {
    const missingBindingState = {
      ...userState,
      debugParameters: [{
        ...userState.debugParameters[0],
        nodePath: "",
        bindingStatus: "missing" as const,
        selectedProtocol: "adb" as const
      }]
    };
    const debuggingActions = createDebuggingActions({
      detectAndStartSession: vi.fn(() => new Promise<never>(() => undefined))
    });

    renderNodeDebuggingPage({ state: missingBindingState, debuggingActions });

    expect(screen.getByText("未配置该设备节点")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /选择/ })).toBeDisabled();
  });

  it("clears runtime read state when detecting a replacement device", async () => {
    let detectCallCount = 0;
    const debuggingActions = createDebuggingActions({
      detectAndStartSession: vi.fn(() => {
        detectCallCount += 1;
        if (detectCallCount === 1) {
          return Promise.resolve({ session: apiSession, target: apiTarget });
        }
        return new Promise<never>(() => undefined);
      })
    });
    renderNodeDebuggingPage({ state: userState, debuggingActions });

    await waitFor(() => expect(debuggingActions.readNode).toHaveBeenCalled());
    expect(await within(findRowByText("charger.input_current_limit_ma")).findByText("3651")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "重新检测" }));

    await waitFor(() => {
      expect(within(findRowByText("charger.input_current_limit_ma")).queryByText("3651")).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(within(findRowByText("charger.input_current_limit_ma")).getByText(/等待读取/)).toBeInTheDocument();
    });
  });

  it("ignores stale auto-read results that resolve after detecting a replacement device", async () => {
    let detectCallCount = 0;
    const pendingReads: Array<{ resolve: () => void }> = [];
    const debuggingActions = createDebuggingActions({
      detectAndStartSession: vi.fn(() => {
        detectCallCount += 1;
        if (detectCallCount === 1) {
          return Promise.resolve({ session: apiSession, target: apiTarget });
        }
        return new Promise<never>(() => undefined);
      }),
      readNode: vi.fn<DebuggingRuntimeActions["readNode"]>((input) => new Promise<NodeReadResult & { operation: NodeOperationSnapshot }>((resolve) => {
        pendingReads.push({
          resolve: () => {
            const nodeId = input.nodeId ?? input.parameterId;
            const value = nodeId === "dbg-charge-input-current" ? "3651" : "12";
            resolve({
              ok: true,
              value,
              stdout: `${value}\n`,
              durationMs: 7,
              operation: {
                id: `op-read-stale-${nodeId}`,
                sessionId: apiSession.id,
                parameterId: nodeId,
                nodePath: input.nodePath ?? "",
                operationType: "read",
                status: "succeeded",
                readValue: value,
                verified: true,
                durationMs: 7,
                createdAt: "2026-05-27T09:00:01.000Z"
              }
            });
          }
        });
      }))
    });
    renderNodeDebuggingPage({ state: userState, debuggingActions });

    await waitFor(() => expect(pendingReads.length).toBeGreaterThan(0));
    await userEvent.click(screen.getByRole("button", { name: "重新检测" }));

    await waitFor(() => {
      expect(within(findRowByText("charger.input_current_limit_ma")).getByText(/等待读取/)).toBeInTheDocument();
    });

    await act(async () => {
      for (const pending of [...pendingReads]) {
        pending.resolve();
      }
    });

    await waitFor(() => {
      expect(within(findRowByText("charger.input_current_limit_ma")).getByText(/等待读取/)).toBeInTheDocument();
    });
    expect(within(findRowByText("charger.input_current_limit_ma")).queryByText("3651")).not.toBeInTheDocument();
    expect(within(findRowByText("charger.input_current_limit_ma")).queryByText("读取成功")).not.toBeInTheDocument();
  });

  it("recomputes row binding availability for the automatically discovered protocol", async () => {
    const hdcOnlyParameter = {
      ...userState.debugParameters[0],
      nodePath: "/sys/hdc/input_current_limit",
      accessMode: "RW" as const,
      selectedProtocol: "hdc" as const,
      bindingStatus: "configured" as const,
      bindings: [{
        protocol: "hdc" as const,
        nodePath: "/sys/hdc/input_current_limit",
        accessMode: "RW" as const,
        enabled: true
      }]
    };
    const debuggingActions = createDebuggingActions({
      detectAndStartSession: vi.fn().mockResolvedValue({ session: adbSession, target: adbTarget })
    });

    renderNodeDebuggingPage({ state: { ...userState, debugParameters: [hdcOnlyParameter] }, debuggingActions });

    expect(screen.getByRole("checkbox", { name: /选择/ })).toBeEnabled();
    expect(await screen.findByText("未配置该设备节点")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /选择/ })).toBeDisabled();
  });

  it("does not reuse a selected binding from another protocol when full bindings are absent", async () => {
    const hdcSelectedParameter = {
      ...userState.debugParameters[0],
      nodePath: "/sys/hdc/input_current_limit",
      accessMode: "RW" as const,
      selectedProtocol: "hdc" as const,
      bindingStatus: "configured" as const
    };
    const debuggingActions = createDebuggingActions({
      detectAndStartSession: vi.fn().mockResolvedValue({ session: adbSession, target: adbTarget })
    });

    renderNodeDebuggingPage({ state: { ...userState, debugParameters: [hdcSelectedParameter] }, debuggingActions });

    expect(screen.getByRole("checkbox", { name: /选择/ })).toBeEnabled();
    expect(await screen.findByText("未配置该设备节点")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /选择/ })).toBeDisabled();
  });

  it("ignores stale detect results after requesting detection again", async () => {
    const hdcDetect = createDeferred<{ session: typeof apiSession; target: typeof apiTarget }>();
    const adbDetect = createDeferred<{ session: typeof apiSession; target: typeof apiTarget }>();
    let detectCallCount = 0;
    const debuggingActions = createDebuggingActions({
      detectAndStartSession: vi.fn(() => {
        detectCallCount += 1;
        return detectCallCount === 1 ? hdcDetect.promise : adbDetect.promise;
      }),
      readNode: vi.fn()
    });

    renderNodeDebuggingPage({ state: userState, debuggingActions });
    await waitFor(() => expect(debuggingActions.detectAndStartSession).toHaveBeenCalledWith({ autoDetectProtocol: true }));

    await userEvent.click(screen.getByRole("button", { name: "重新检测" }));
    await waitFor(() => expect(debuggingActions.detectAndStartSession).toHaveBeenCalledTimes(2));

    await act(async () => {
      hdcDetect.resolve({ session: apiSession, target: apiTarget });
      await hdcDetect.promise;
    });

    expect(screen.queryByText(/已连接：API Gateway Target/)).not.toBeInTheDocument();
    expect(screen.queryByText(/切换协议后需要重新检测设备/)).not.toBeInTheDocument();
    expect(debuggingActions.readNode).not.toHaveBeenCalled();
  });

  it("keeps automatic detection usable when protocol storage is unavailable", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("storage unavailable");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage unavailable");
    });
    const debuggingActions = createDebuggingActions({
      detectAndStartSession: vi.fn().mockResolvedValue({ session: adbSession, target: adbTarget })
    });

    renderNodeDebuggingPage({ state: userState, debuggingActions });

    expect(await screen.findByText(/已连接：API Gateway Target/)).toBeInTheDocument();
    await waitFor(() => expect(debuggingActions.refresh).toHaveBeenCalledWith({ protocol: "adb" }));
    expect(screen.queryByRole("tablist", { name: "连接协议" })).not.toBeInTheDocument();
  });

  it("uses API gateway actions to read initial readable node rows", async () => {
    const debuggingActions = createDebuggingActions();
    renderNodeDebuggingPage({ state: userState, debuggingActions });

    await waitFor(() => expect(debuggingActions.readNode).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: apiSession.id,
      nodeId: "dbg-charge-input-current",
      nodePath: "/data/local/tmp/wiseeff_nodes/charger/input_current_limit_ma"
    })));
    expect(debuggingActions.readNode).not.toHaveBeenCalledWith(expect.objectContaining({
      nodeId: "dbg-trickle-start"
    }));
    expect(await within(findRowByText("charger.input_current_limit_ma")).findByText("3651")).toBeInTheDocument();
  });

  it("shows read failure instead of staying on reading when API read rejects", async () => {
    const debuggingActions = createDebuggingActions({
      readNode: vi.fn().mockRejectedValue(new Error("Node read failed."))
    });
    renderNodeDebuggingPage({ state: userState, debuggingActions });

    await screen.findByText(/API Gateway Target/);
    const row = findRowByText("charger.input_current_limit_ma");
    await within(row).findByText("Node read failed.");
    expect(within(row).getByText(/^读取失败$/)).toBeInTheDocument();
    expect(currentValueCell(row)).not.toHaveTextContent("读取中...");
  });

  it("shows read failure when API read returns a failed result", async () => {
    const readNode = vi.fn().mockResolvedValue({
      ok: false,
      error: "node missing",
      stderr: "No such file"
    });
    const debuggingActions = createDebuggingActions({
      readNode
    });
    renderNodeDebuggingPage({ state: userState, debuggingActions });

    await screen.findByText(/API Gateway Target/);
    const row = findRowByText("charger.input_current_limit_ma");
    await within(row).findByText("节点不存在，请检查节点路径");
    expect(within(row).getByText(/^读取失败$/)).toBeInTheDocument();
    expect(currentValueCell(row)).not.toHaveTextContent("读取中...");
    expect(currentValueCell(row)).not.toHaveTextContent("等待读取");
    expect(within(row).getByText("读取失败")).toHaveClass("node-status-failed");
    await waitFor(() => expect(readNode).toHaveBeenCalledTimes(9));
    await userEvent.click(within(row).getByRole("button", { name: /查看\/修改/ }));
    const dialog = getNodeDetailDialog();
    readNode.mockResolvedValueOnce({ ok: true, value: "0" });
    const retry = within(dialog).getByRole("button", { name: "重新读取" });
    retry.focus();
    await userEvent.keyboard("{Enter}");
    await within(row).findByText("读取成功");
    expect(currentValueCell(row)).toHaveTextContent("0");
    expect(debuggingActions.writeNode).not.toHaveBeenCalled();
    expect(within(row).queryByText("node missing")).not.toBeInTheDocument();
  });

  it("shows the API error reason when read rejects with a runtime failure", async () => {
    const debuggingActions = createDebuggingActions({
      readNode: vi.fn().mockRejectedValue(
        Object.assign(new Error("ADB command failed: No such file or directory", { cause: new Error("adb read failed") }), {
          alreadyNotified: true,
          cause: new Error("adb read failed")
        })
      )
    });
    renderNodeDebuggingPage({ state: userState, debuggingActions });

    await screen.findByText(/API Gateway Target/);
    const row = findRowByText("charger.input_current_limit_ma");
    await within(currentValueCell(row)).findByText("节点不存在，请检查节点路径");
    expect(currentValueCell(row)).toHaveTextContent("未取得值");
    fireEvent.click(within(row).getByRole("button", { name: /查看\/修改/ }));
    expect(within(getNodeDetailDialog()).getByText("ADB command failed: No such file or directory")).toBeInTheDocument();
    expect(within(row).getByText(/^读取失败$/)).toBeInTheDocument();
    expect(currentValueCell(row)).not.toHaveTextContent(debuggingRuntimeFailureNotification);
  });

  it("syncs visible node rows when API hydration replaces debug parameters", () => {
    const apiParameter = {
      ...userState.debugParameters[0],
      id: "dbg-api-fast-charge-current",
      name: "Fast charge current",
      key: "fast_charge_current",
      currentValue: "3000",
      targetValue: "3100"
    };
    const debuggingActions = createDebuggingActions({
      detectAndStartSession: vi.fn(() => new Promise<never>(() => undefined))
    });
    const { rerender } = renderNodeDebuggingPage({ state: userState, debuggingActions });

    expect(findRowByText("charger.input_current_limit_ma")).toBeInTheDocument();

    rerender({
      state: { ...userState, debugParameters: [apiParameter] },
      debuggingActions
    });

    expect(findRowByText("fast_charge_current")).toBeInTheDocument();
    expect(screen.queryByText("charger.input_current_limit_ma")).not.toBeInTheDocument();
  });

  it("reads hydrated API rows when auto-detect resolves after parameter hydration", async () => {
    const apiParameter = {
      ...userState.debugParameters[0],
      id: "dbg-api-fast-charge-current",
      name: "Fast charge current",
      key: "fast_charge_current",
      nodePath: "/sys/class/power_supply/battery/constant_charge_current",
      currentValue: "3000",
      targetValue: "3100"
    };
    const detect = createDeferred<{ session: typeof apiSession; target: typeof apiTarget }>();
    const debuggingActions = createDebuggingActions({
      detectAndStartSession: vi.fn(() => detect.promise)
    });
    const { rerender } = renderNodeDebuggingPage({ state: userState, debuggingActions });

    rerender({
      state: { ...userState, debugParameters: [apiParameter] },
      debuggingActions
    });
    detect.resolve({ session: apiSession, target: apiTarget });

    await waitFor(() => expect(debuggingActions.readNode).toHaveBeenCalledWith(expect.objectContaining({
      nodeId: "dbg-api-fast-charge-current",
      nodePath: "/sys/class/power_supply/battery/constant_charge_current"
    })));
    expect(debuggingActions.readNode).not.toHaveBeenCalledWith(expect.objectContaining({
      nodeId: "dbg-charge-input-current"
    }));
  });

  it("keeps the detected API target while replacing stale pre-hydration reads", async () => {
    const apiParameter = {
      ...userState.debugParameters[0],
      id: "dbg-api-fast-charge-current",
      name: "Fast charge current",
      key: "fast_charge_current",
      nodePath: "/sys/class/power_supply/battery/constant_charge_current",
      currentValue: "3000",
      targetValue: "3100"
    };
    const debuggingActions = createDebuggingActions({
      readNode: vi.fn(async (input) => {
        const nodeId = input.nodeId ?? input.parameterId;
        if (nodeId === "dbg-api-fast-charge-current") {
          return {
            ok: true,
            value: "3000",
            stdout: "3000\n"
          };
        }

        throw new Error("Debug parameter was not found.");
      })
    });
    const { rerender } = renderNodeDebuggingPage({ state: userState, debuggingActions });

    await waitFor(() => expect(debuggingActions.readNode).toHaveBeenCalledWith(expect.objectContaining({
      nodeId: "dbg-charge-input-current"
    })));
    rerender({
      state: { ...userState, debugParameters: [apiParameter] },
      debuggingActions
    });

    expect(await screen.findByText(/API Gateway Target/)).toBeInTheDocument();
    await waitFor(() => expect(debuggingActions.readNode).toHaveBeenCalledWith(expect.objectContaining({
      nodeId: "dbg-api-fast-charge-current",
      nodePath: "/sys/class/power_supply/battery/constant_charge_current"
    })));
    expect(await within(findRowByText("fast_charge_current")).findByText("3000")).toBeInTheDocument();
  });

  it("writes edited writable rows through API gateway actions with session and readback context", async () => {
    const debuggingActions = createDebuggingActions();
    renderNodeDebuggingPage({ state: userState, debuggingActions });
    await screen.findByText(/已连接：API Gateway Target/);

    const row = findRowByText("charger.input_current_limit_ma");
    fireEvent.click(within(row).getByRole("button", { name: /查看\/修改/ }));
    const dialog = getNodeDetailDialog();
    fireEvent.change(within(dialog).getByLabelText("目标写入值"), { target: { value: "3700" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /写入并回读/ }));
    await confirmHighRiskWriteIfPrompted();

    await waitFor(() => expect(debuggingActions.writeNode).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: apiSession.id,
      nodeId: "dbg-charge-input-current",
      nodePath: "/data/local/tmp/wiseeff_nodes/charger/input_current_limit_ma",
      value: "3700",
      readBack: true,
      confirmationToken: "confirm-high-risk-write"
    })));
  });

  it("discards old snapshots and ignores late results when switching sessions", () => {
    const first = { ...userState, debuggingActiveSessionId: apiSession.id };
    const snapshot = { id: "s1", createdAt: apiSession.startedAt, sessionId: apiSession.id, status: "valid" as const, risk: "High" as const };
    const previous = appReducer(first, { type: "UPSERT_DEBUG_SNAPSHOT", snapshot });
    expect(previous.lastDebugSnapshot?.id).toBe("s1");
    const second = appReducer(previous, { type: "SET_DEBUG_ACTIVE_SESSION", session: adbSession, target: adbTarget });
    expect(second.lastDebugSnapshot).toBeNull();
    expect(appReducer(second, { type: "UPSERT_DEBUG_SNAPSHOT", snapshot }).lastDebugSnapshot).toBeNull();
    const consumed = { ...snapshot, status: "consumed" as const };
    const updated = appReducer(previous, { type: "UPSERT_DEBUG_SNAPSHOT", snapshot: { ...snapshot, id: "s2" } });
    expect(appReducer(updated, { type: "UPSERT_DEBUG_SNAPSHOT", snapshot: consumed }).lastDebugSnapshot?.id).toBe("s2");
  });

  it("activates the rollback snapshot safety net after a successful API write", async () => {
    const writeOperation = {
      id: "op-api-write-1",
      sessionId: "session-api-1",
      parameterId: "dbg-charge-input-current",
      nodePath: "/data/local/tmp/wiseeff_nodes/charger/input_current_limit_ma",
      operationType: "write" as const,
      status: "succeeded" as const,
      requestedValue: "3702",
      previousValue: "3600",
      readbackValue: "3702",
      verified: true,
      durationMs: 17,
      snapshotId: "snap-api-1",
      createdAt: "2026-05-27T09:00:02.000Z"
    };
    // Mirrors createHttpDebuggingGateway after a real write: the response only
    // carries the operation; the snapshot is referenced via operation.snapshotId.
    const gateway: DebuggingGateway = {
      listRuntimeNodes: vi.fn().mockResolvedValue(userState.debugParameters),
      listDevices: vi.fn().mockResolvedValue([
        { id: "device-api-1", name: "Live Device", transport: "hdc", firmware: "5.1.0", status: "online", lastSeenAt: null }
      ]),
      detectTargets: vi.fn().mockResolvedValue([
        { id: "target-api-1", deviceId: "device-api-1", protocol: "hdc", label: "Live API Target" }
      ]),
      createSession: vi.fn().mockResolvedValue({
        id: "session-api-1",
        deviceId: "device-api-1",
        targetId: "target-api-1",
        protocol: "hdc",
        status: "active",
        startedAt: "2026-05-27T09:00:00.000Z",
        endedAt: null
      }),
      listSessionEvents: vi.fn().mockResolvedValue([]),
      readNode: vi.fn().mockResolvedValue({ ok: true, value: "3600", stdout: "3600\n" }),
      writeNode: vi.fn().mockResolvedValue({
        ok: true,
        value: "3702",
        verified: true,
        writeResult: { ok: true, durationMs: 8 },
        readResult: { ok: true, value: "3702", durationMs: 9 },
        operation: writeOperation
      }),
      rollbackSnapshot: vi.fn().mockResolvedValue({
        snapshot: {
          id: "snap-api-1",
          sessionId: "session-api-1",
          status: "consumed",
          risk: "High",
          createdAt: "2026-05-27T09:00:02.000Z"
        },
        operations: []
      })
    };

    render(<StatefulNodeDebuggingHarness gateway={gateway} initialAppState={userState} />);
    await screen.findByText(/已连接：Live API Target/);
    expect(gateway.listRuntimeNodes).toHaveBeenCalledWith({ protocol: "hdc" });

    const rollbackButton = screen.getByRole("button", { name: /回滚快照/ });
    expect(rollbackButton).toBeDisabled();

    const row = findRowByText("charger.input_current_limit_ma");
    fireEvent.click(within(row).getByRole("button", { name: /查看\/修改/ }));
    const dialog = getNodeDetailDialog();
    fireEvent.change(within(dialog).getByLabelText("目标写入值"), { target: { value: "3702" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /写入并回读/ }));
    await confirmHighRiskWriteIfPrompted();

    await waitFor(() => expect(gateway.writeNode).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("button", { name: /回滚快照/ })).toBeEnabled());

    fireEvent.click(screen.getByRole("button", { name: /回滚快照/ }));
    const rollbackDialog = await screen.findByRole("dialog", { name: "确认回滚到上次快照" });
    expect(within(rollbackDialog).getByText("3600mA")).toBeInTheDocument();
    expect(within(rollbackDialog).getByText("3702mA")).toBeInTheDocument();

    fireEvent.click(within(rollbackDialog).getByRole("button", { name: /确认回滚 \(1 项\)/ }));

    await waitFor(() =>
      expect(gateway.rollbackSnapshot).toHaveBeenCalledWith({
        snapshotId: "snap-api-1",
        confirmationToken: "confirm-rollback"
      })
    );
    await waitFor(() => expect(rollbackDialog).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: /回滚快照/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /回滚快照/ }));
    expect(screen.queryByRole("dialog", { name: "确认回滚到上次快照" })).not.toBeInTheDocument();
    expect(gateway.rollbackSnapshot).toHaveBeenCalledTimes(1);
  });

  it("does not write a high-risk node when the confirmation dialog is cancelled", async () => {
    const debuggingActions = createDebuggingActions();
    renderNodeDebuggingPage({ state: userState, debuggingActions });
    await screen.findByText(/已连接：API Gateway Target/);

    const row = findRowByText("charger.input_current_limit_ma");
    fireEvent.click(within(row).getByRole("button", { name: /查看\/修改/ }));
    const dialog = getNodeDetailDialog();
    fireEvent.change(within(dialog).getByLabelText("目标写入值"), { target: { value: "3700" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /写入并回读/ }));
    const confirmDialog = await screen.findByRole("dialog", { name: /确认高风险节点写入/ });
    fireEvent.click(within(confirmDialog).getByRole("button", { name: /^取消$/ }));

    expect(debuggingActions.writeNode).not.toHaveBeenCalled();
  });

  it("shows write failure instead of staying on reading when API write rejects", async () => {
    const debuggingActions = createDebuggingActions({
      writeNode: vi.fn().mockRejectedValue(new Error("Debug parameter is not configured for the selected protocol."))
    });
    renderNodeDebuggingPage({ state: userState, debuggingActions });
    await screen.findByText(/已连接：API Gateway Target/);

    const row = findRowByText("charger.input_current_limit_ma");
    fireEvent.click(within(row).getByRole("button", { name: /查看\/修改/ }));
    const dialog = getNodeDetailDialog();
    fireEvent.change(within(dialog).getByLabelText("目标写入值"), { target: { value: "3700" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /写入并回读/ }));
    await confirmHighRiskWriteIfPrompted();

    await within(row).findByText(/^写入失败$/);
    expect(currentValueCell(row)).toHaveTextContent("该节点不支持");
    expect(currentValueCell(row)).not.toHaveTextContent("读取中...");
    expect(currentValueCell(row)).not.toHaveTextContent("写入中...");
  });

  it("shows write failure instead of staying on reading when API write returns a failed result", async () => {
    const debuggingActions = createDebuggingActions({
      writeNode: vi.fn().mockResolvedValue({
        ok: false,
        error: "Debug parameter is not configured for the selected protocol.",
        writeResult: { ok: false, stderr: "Debug parameter is not configured for the selected protocol." }
      })
    });
    renderNodeDebuggingPage({ state: userState, debuggingActions });
    await screen.findByText(/已连接：API Gateway Target/);

    const row = findRowByText("charger.input_current_limit_ma");
    fireEvent.click(within(row).getByRole("button", { name: /查看\/修改/ }));
    const dialog = getNodeDetailDialog();
    fireEvent.change(within(dialog).getByLabelText("目标写入值"), { target: { value: "3700" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /写入并回读/ }));
    await confirmHighRiskWriteIfPrompted();

    await within(row).findByText(/^写入失败$/);
    expect(currentValueCell(row)).toHaveTextContent("该节点不支持");
    expect(currentValueCell(row)).not.toHaveTextContent("读取中...");
  });

  it("shows a different API readback as an observation without failing the write", async () => {
    const debuggingActions = createDebuggingActions({
      writeNode: vi.fn().mockResolvedValue({
        ok: true,
        value: "3600",
        verified: null,
        writeOutcome: "executed",
        readbackOutcome: "observed",
        writeResult: { ok: true, stdout: "write ok\n" },
        readResult: { ok: true, value: "3600", stdout: "3600\n" },
        operation: {
          id: "op-write-mismatch",
          sessionId: apiSession.id,
          nodeId: "dbg-charge-input-current",
          nodePath: "/data/local/tmp/wiseeff_nodes/charger/input_current_limit_ma",
          operationType: "write",
          status: "succeeded",
          requestedValue: "3700",
          readbackValue: "3600",
          verified: null,
          writeOutcome: "executed",
          readbackOutcome: "observed",
          durationMs: 18,
          createdAt: "2026-05-27T09:00:02.000Z"
        }
      })
    });
    renderNodeDebuggingPage({ state: userState, debuggingActions });
    await screen.findByText(/已连接：API Gateway Target/);

    const row = findRowByText("charger.input_current_limit_ma");
    fireEvent.click(within(row).getByRole("button", { name: /查看\/修改/ }));
    const dialog = getNodeDetailDialog();
    fireEvent.change(within(dialog).getByLabelText("目标写入值"), { target: { value: "3700" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /写入并回读/ }));
    await confirmHighRiskWriteIfPrompted();

    await within(row).findByText(/^写入已回读$/);
    expect(currentValueCell(row)).toHaveTextContent("3600");
    expect(row).not.toHaveTextContent("readback mismatch");
  });

  it("shows readback failure separately and retries with a linked read without writing again", async () => {
    const baseActions = createDebuggingActions();
    const baseReadNode = baseActions.readNode;
    const readNode = vi.fn(async (input) => {
      if (input.relatedOperationId) {
        return {
          ok: true,
          value: "0x1",
          stdout: "0x1\n",
          operation: {
            id: "op-read-retry",
            sessionId: apiSession.id,
            nodeId: input.nodeId,
            nodePath: input.nodePath,
            operationType: "read" as const,
            status: "succeeded" as const,
            readValue: "0x1",
            verified: true,
            relatedOperationId: input.relatedOperationId,
            durationMs: 8,
            createdAt: "2026-05-27T09:00:03.000Z"
          }
        };
      }
      return baseReadNode(input);
    });
    const writeNode = vi.fn().mockResolvedValue({
      ok: true,
      verified: null,
      writeOutcome: "executed",
      readbackOutcome: "failed",
      error: "read timed out",
      writeResult: { ok: true, stdout: "write ok\n" },
      readResult: { ok: false, error: "read timed out" },
      operation: {
        id: "op-write-readback-failed",
        sessionId: apiSession.id,
        nodeId: "dbg-charge-input-current",
        nodePath: "/data/local/tmp/wiseeff_nodes/charger/input_current_limit_ma",
        operationType: "write",
        status: "succeeded",
        requestedValue: "1",
        verified: null,
        writeOutcome: "executed",
        readbackOutcome: "failed",
        failureReason: "read timed out",
        durationMs: 30,
        createdAt: "2026-05-27T09:00:02.000Z"
      }
    });
    const debuggingActions = createDebuggingActions({ readNode, writeNode });
    renderNodeDebuggingPage({ state: userState, debuggingActions });
    await screen.findByText(/已连接：API Gateway Target/);

    const row = findRowByText("charger.input_current_limit_ma");
    await within(row).findByText("3651");
    fireEvent.click(within(row).getByRole("button", { name: /查看\/修改/ }));
    const dialog = getNodeDetailDialog();
    fireEvent.change(within(dialog).getByLabelText("目标写入值"), { target: { value: "1" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /写入并回读/ }));
    await confirmHighRiskWriteIfPrompted();

    await within(row).findByText(/^回读失败$/);
    expect(currentValueCell(row)).toHaveTextContent("3651");
    expect(currentValueCell(row)).toHaveTextContent("上次读取值 · 待重新读取");
    expect(within(dialog).getAllByText("回读失败")).toHaveLength(2);

    fireEvent.click(within(dialog).getByRole("button", { name: "重新回读（不会再次写入）" }));

    await waitFor(() => expect(readNode).toHaveBeenCalledWith(expect.objectContaining({
      relatedOperationId: "op-write-readback-failed"
    })));
    expect(writeNode).toHaveBeenCalledOnce();
    await waitFor(() => expect(currentValueCell(row)).toHaveTextContent("0x1"));
    expect(currentValueCell(row)).not.toHaveTextContent("上次读取值 · 待重新读取");
  });

  it("keeps the write observation when a stale API auto-read resolves later", async () => {
    const delayedRead = createDeferred<Awaited<ReturnType<DebuggingRuntimeActions["readNode"]>> & { operation?: unknown }>();
    const debuggingActions = createDebuggingActions({
      readNode: vi.fn((input) => {
        const nodeId = input.nodeId ?? input.parameterId;
        if (nodeId === "dbg-charge-input-current") {
          return delayedRead.promise;
        }
        return Promise.resolve({
          ok: true,
          value: "12",
          stdout: "12\n"
        });
      }),
      writeNode: vi.fn().mockResolvedValue({
        ok: true,
        value: "3600",
        verified: null,
        writeOutcome: "executed",
        readbackOutcome: "observed",
        writeResult: { ok: true, stdout: "write ok\n" },
        readResult: { ok: true, value: "3600", stdout: "3600\n" },
        operation: {
          id: "op-write-mismatch",
          sessionId: apiSession.id,
          nodeId: "dbg-charge-input-current",
          nodePath: "/data/local/tmp/wiseeff_nodes/charger/input_current_limit_ma",
          operationType: "write",
          status: "succeeded",
          requestedValue: "3700",
          readbackValue: "3600",
          verified: null,
          writeOutcome: "executed",
          readbackOutcome: "observed",
          durationMs: 18,
          createdAt: "2026-05-27T09:00:02.000Z"
        }
      })
    });
    renderNodeDebuggingPage({ state: userState, debuggingActions });
    await screen.findByText(/API Gateway Target/);

    await waitFor(() => expect(debuggingActions.readNode).toHaveBeenCalledWith(expect.objectContaining({
      nodeId: "dbg-charge-input-current"
    })));
    const row = findRowByText("charger.input_current_limit_ma");
    fireEvent.click(within(row).getByRole("button", { name: /查看\/修改/ }));
    const dialog = getNodeDetailDialog();
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "3700" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /写入并回读/ }));
    await confirmHighRiskWriteIfPrompted();

    await within(row).findByText(/^写入已回读$/);
    expect(currentValueCell(row)).toHaveTextContent("3600");

    await act(async () => delayedRead.resolve({
      ok: true,
      value: "3651",
      stdout: "3651\n",
      operation: {
        id: "op-read-stale",
        sessionId: apiSession.id,
        nodeId: "dbg-charge-input-current",
        nodePath: "/data/local/tmp/wiseeff_nodes/charger/input_current_limit_ma",
        operationType: "read",
        status: "succeeded",
        readValue: "3651",
        verified: true,
        durationMs: 7,
        createdAt: "2026-05-27T09:00:03.000Z"
      }
    }));

    await waitFor(() => expect(screen.getByRole("button", { name: /节点操作记录/ })).toHaveTextContent("10 条"));
    expect(currentValueCell(row)).toHaveTextContent("3600");
    expect(within(row).getByText(/^写入已回读$/)).toBeInTheDocument();
    expect(within(row).queryByText(/^读取成功$/)).not.toBeInTheDocument();
  });

  it("records a diagnostic event when API detect rejects", async () => {
    const detectError = Object.assign(new Error("gateway session create failed"), {
      stderr: "ECONNRESET from debugging gateway",
      returncode: 52
    });
    const debuggingActions = createDebuggingActions({
      detectAndStartSession: vi.fn().mockRejectedValue(detectError)
    });
    renderNodeDebuggingPage({ state: userState, debuggingActions });

    await screen.findByText("未连接设备");
    expect(screen.queryByText(/gateway session create failed/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /节点操作记录/ }));

    const events = await screen.findByRole("list", { name: "节点操作事件列表" });
    expect(events).toHaveTextContent("检测失败");
    expect(events).toHaveTextContent("返回码 52");
    expect(events).toHaveTextContent("ECONNRESET from debugging gateway");
  });

  it("sends only pending writable rows during API bulk write", async () => {
    const debuggingActions = createDebuggingActions({
      writeNode: vi.fn<DebuggingRuntimeActions["writeNode"]>(async (input) => ({
        ok: true,
        value: input.value,
        verified: null,
        writeOutcome: "executed",
        readbackOutcome: "observed",
        operation: {
          id: `op-write-${input.nodeId ?? input.parameterId}`,
          sessionId: apiSession.id,
          parameterId: input.nodeId ?? input.parameterId,
          nodePath: input.nodePath,
          operationType: "write",
          status: "succeeded",
          requestedValue: input.value,
          verified: null,
          writeOutcome: "executed",
          readbackOutcome: "observed",
          durationMs: 11,
          createdAt: "2026-05-27T09:00:02.000Z"
        }
      }))
    });
    renderNodeDebuggingPage({ state: userState, debuggingActions });
    await screen.findByText(/已连接：API Gateway Target/);

    const pendingRwRow = findRowByText("charger.input_current_limit_ma");
    const syncedRwRow = findRowByText("battery.thermal_foldback_pct");
    fireEvent.click(within(pendingRwRow).getByRole("button", { name: /查看\/修改/ }));
    fireEvent.change(within(getNodeDetailDialog()).getByLabelText("目标写入值"), { target: { value: "3700" } });
    fireEvent.click(within(getNodeDetailDialog()).getByRole("button", { name: "暂存" }));
    fireEvent.click(within(syncedRwRow).getByRole("checkbox", { name: /选择 热降额触发点/ }));
    fireEvent.click(screen.getByRole("button", { name: /下发选中 \(1\)/ }));

    const aggregateDialog = await screen.findByRole("dialog", { name: /批量写入包含 1 个高风险节点/ });
    fireEvent.click(within(aggregateDialog).getByRole("button", { name: /确认写入（含 1 个高风险）/ }));

    await waitFor(() => expect(debuggingActions.writeNode).toHaveBeenCalledTimes(1));
    expect(debuggingActions.writeNode).toHaveBeenCalledWith(expect.objectContaining({
      nodeId: "dbg-charge-input-current",
      value: "3700",
      readBack: true
    }));
  });

  it("aggregates high-risk rows and reports mixed write and readback outcomes", async () => {
    const debuggingActions = createDebuggingActions({
      writeNode: vi.fn(async (input) =>
        input.nodeId === "dbg-cell-temp-limit"
          ? {
              ok: false,
              verified: null,
              writeOutcome: "failed" as const,
              readbackOutcome: "not_requested" as const,
              error: "写入失败",
              writeResult: { ok: false, durationMs: 5 }
            }
          : {
              ok: true,
              value: input.value,
              verified: null,
              writeOutcome: "executed" as const,
              readbackOutcome: "observed" as const,
              writeResult: { ok: true, durationMs: 5 },
              readResult: { ok: true, value: input.value, durationMs: 5 }
            }
      )
    });
    renderNodeDebuggingPage({ state: userState, debuggingActions });
    await screen.findByText(/已连接：API Gateway Target/);

    const toolbar = within(screen.getByRole("group", { name: "工作台操作" }));
    const stashTarget = (rowText: string, value: string) => {
      const row = findRowByText(rowText);
      fireEvent.click(within(row).getByRole("button", { name: /查看\/修改/ }));
      const dialog = getNodeDetailDialog();
      fireEvent.change(within(dialog).getByLabelText("目标写入值"), { target: { value } });
      fireEvent.click(within(dialog).getByRole("button", { name: "暂存" }));
    };
    stashTarget("charger.input_current_limit_ma", "3700");
    stashTarget("battery.cell_temp_limit_c", "42");

    fireEvent.click(toolbar.getByRole("button", { name: /下发选中 \(2\)/ }));

    // A single aggregate dialog lists every high-risk node; nothing is written yet.
    const aggregateDialog = await screen.findByRole("dialog", { name: /批量写入包含 2 个高风险节点/ });
    const highRiskList = within(aggregateDialog).getByRole("list", { name: "高风险节点清单" });
    expect(within(highRiskList).getByText("充电输入限流")).toBeInTheDocument();
    expect(within(highRiskList).getByText("电芯温度上限")).toBeInTheDocument();
    expect(within(highRiskList).getByText(/3700/)).toBeInTheDocument();
    expect(within(highRiskList).getByText(/42/)).toBeInTheDocument();
    expect(debuggingActions.writeNode).not.toHaveBeenCalled();

    // Cancel keeps the batch untouched and the selection intact.
    fireEvent.click(within(aggregateDialog).getByRole("button", { name: /^取消$/ }));
    expect(debuggingActions.writeNode).not.toHaveBeenCalled();
    expect(toolbar.getByRole("button", { name: /下发选中 \(2\)/ })).toBeEnabled();

    fireEvent.click(toolbar.getByRole("button", { name: /下发选中 \(2\)/ }));
    const reopened = await screen.findByRole("dialog", { name: /批量写入包含 2 个高风险节点/ });
    fireEvent.click(within(reopened).getByRole("button", { name: /确认写入（含 2 个高风险）/ }));

    await waitFor(() => expect(debuggingActions.writeNode).toHaveBeenCalledTimes(2));
    expect(debuggingActions.writeNode).toHaveBeenCalledWith(
      expect.objectContaining({ nodeId: "dbg-charge-input-current", confirmationToken: "confirm-high-risk-write" })
    );
    expect(debuggingActions.writeNode).toHaveBeenCalledWith(
      expect.objectContaining({ nodeId: "dbg-cell-temp-limit", confirmationToken: "confirm-high-risk-write" })
    );
    expect(await screen.findByText("批量写入完成：写入已执行 1 / 写入失败 1 / 写入结果未知 0；已回读 1 / 回读失败 0 / 不支持回读 1")).toBeInTheDocument();
    expect(toolbar.getByRole("button", { name: /下发选中 \(1\)/ })).toBeEnabled();
  });

  it("shows a Windows install CTA when the local bridge is missing", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    const debuggingActions = createDebuggingActions({
      detectAndStartSession: vi.fn(() => new Promise<never>(() => undefined))
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === resolveLocalBridgeHealthUrl()) {
        throw new Error("bridge offline");
      }
      if (url.endsWith("/api/v1/device-bridges/mine")) {
        return new Response(JSON.stringify({ items: [] }));
      }
      if (url.endsWith("/api/v1/device-bridges/releases")) {
        return new Response(JSON.stringify({
          recommendedVersion: "0.1.0",
          minCompatibleVersion: "0.1.0",
          items: [
            {
              platform: "windows",
              arch: "amd64",
              version: "0.1.0",
              artifactKind: "installer",
              downloadUrl: "/downloads/device-bridge/0.1.0/windows/amd64/WiseEffBridgeSetup_0.1.0.exe"
            },
            {
              platform: "windows",
              arch: "amd64",
              version: "0.1.0",
              artifactKind: "portable",
              downloadUrl: "/downloads/device-bridge/0.1.0/windows/amd64/wiseeff-bridge_0.1.0_windows_amd64.zip"
            }
          ]
        }));
      }
      if (url.endsWith("/api/v1/device-bridges/pairing-codes") && method === "POST") {
        return new Response(JSON.stringify({ code: "123456", expiresAt: "2026-06-24T12:00:00.000Z" }));
      }
      return new Response(JSON.stringify({ ok: true }));
    }) as typeof fetch);

    renderNodeDebuggingPage({ state: userState, debuggingActions });

    expect(screen.queryByRole("link", { name: "安装 Bridge（Windows）" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "安装指南" }));
    const guide = screen.getByRole("dialog", { name: "安装与连接本地 Bridge" });
    const downloadLink = await within(guide).findByRole("link", { name: "安装 Bridge（Windows）" });
    expect(downloadLink).toHaveAttribute(
      "href",
      `${expectedBridgeDownloadBase}/downloads/device-bridge/0.1.0/windows/amd64/WiseEffBridgeSetup_0.1.0.exe`
    );
    expect(screen.getByText("图形安装包（推荐）")).toBeInTheDocument();
    expect(within(guide).getByRole("combobox", { name: "安装环境" })).toHaveAttribute("data-value", "windows/amd64");

    fireEvent.click(screen.getByText("便携压缩包（zip / tar.gz）"));
    expect(screen.getByRole("link", { name: "下载 Windows Bridge（x64）" })).toHaveAttribute(
      "href",
      `${expectedBridgeDownloadBase}/downloads/device-bridge/0.1.0/windows/amd64/wiseeff-bridge_0.1.0_windows_amd64.zip`
    );
  });

  it("shows tools install CTA when bridge is connected but no debug tool is available", async () => {
    // @acceptance BRIDGE-TOOLS-001
    const debuggingActions = createDebuggingActions({
      detectAndStartSession: vi.fn(() => new Promise<never>(() => undefined))
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === resolveLocalBridgeHealthUrl()) {
        return new Response(JSON.stringify({
          ok: true,
          paired: true,
          connected: true,
          updatedAt: "2026-06-25T00:00:00.000Z",
          tools: {
            adb: { available: false, reason: "adb not found" },
            hdc: { available: false, reason: "hdc not found" }
          }
        }));
      }
      if (url.endsWith("/api/v1/device-bridges/mine")) {
        return new Response(JSON.stringify({ items: [{ id: "br-1", machineLabel: "Desk", platform: "darwin", arch: "arm64" }] }));
      }
      return new Response(JSON.stringify({ ok: true }));
    }) as typeof fetch);

    renderNodeDebuggingPage({ state: userState, debuggingActions });

    expect(await screen.findByText("调试工具待安装")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /安装调试工具/i })).toBeInTheDocument();
    expect(screen.queryByText(/未检测到本地 Bridge/)).not.toBeInTheDocument();
  });

  it("shows bridge ready state when local bridge health is already online", async () => {
    const debuggingActions = createDebuggingActions();
    vi.spyOn(globalThis, "fetch").mockImplementation(vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === resolveLocalBridgeHealthUrl()) {
        return new Response(JSON.stringify({
          ok: true,
          paired: true,
          connected: true,
          updatedAt: "2026-06-26T00:00:00.000Z",
          tools: {
            adb: { available: true, version: "adb version", source: "system" },
            hdc: { available: true, version: "hdc version 2.0.0", source: "system" }
          }
        }));
      }
      if (url.endsWith("/api/v1/device-bridges/mine")) {
        return new Response(JSON.stringify({ items: [{ id: "br-1", machineLabel: "Desk", platform: "darwin", arch: "arm64" }] }));
      }
      if (url.endsWith("/api/v1/device-bridges/releases")) {
        return new Response(JSON.stringify({
          recommendedVersion: "0.1.0",
          minCompatibleVersion: "0.1.0",
          items: [
            {
              platform: "darwin",
              arch: "arm64",
              version: "0.1.0",
              artifactKind: "installer",
              downloadUrl: "/downloads/device-bridge/0.1.0/darwin/arm64/WiseEffBridge_0.1.0_darwin_arm64.pkg"
            }
          ]
        }));
      }
      return new Response(JSON.stringify({ ok: true }));
    }) as typeof fetch);

    renderNodeDebuggingPage({ state: userState, debuggingActions });

    expect(await screen.findByText(/已连接 ·/)).toBeInTheDocument();
    expect(screen.getByText("管理设备代理")).toBeInTheDocument();
  });

  it("shows bridge target selection when adb detect returns multiple bridge-backed targets", async () => {
    const bridgeTargets = [
      {
        id: "bridge:br-1:adb:serial-123",
        deviceId: "bridge:br-1",
        protocol: "adb" as const,
        bridgeId: "br-1",
        bridgeMachineLabel: "MacBook",
        targetRef: "serial-123",
        label: "ADB serial-123"
      },
      {
        id: "bridge:br-2:adb:serial-456",
        deviceId: "bridge:br-2",
        protocol: "adb" as const,
        bridgeId: "br-2",
        bridgeMachineLabel: "Office-PC",
        targetRef: "serial-456",
        label: "ADB serial-456"
      }
    ];
    const adbSession = {
      ...apiSession,
      id: "api-session-adb-1",
      protocol: "adb" as const,
      targetId: bridgeTargets[0].id,
      deviceId: bridgeTargets[0].deviceId
    };
    const detectAndStartSession = vi.fn()
      .mockResolvedValueOnce({ session: apiSession, target: apiTarget })
      .mockResolvedValueOnce({ candidates: bridgeTargets })
      .mockResolvedValueOnce({ session: adbSession, target: bridgeTargets[0] });
    const debuggingActions = createDebuggingActions({
      detectAndStartSession
    });
    renderNodeDebuggingPage({ state: userState, debuggingActions });

    await screen.findByText(/已连接：API Gateway Target/);
    await userEvent.click(screen.getByRole("button", { name: "重新检测" }));

    const picker = await screen.findByRole("region", { name: "设备代理目标选择" });
    const selectTargetButton = within(picker).getByRole("button", { name: "连接 MacBook · serial-123" });
    fireEvent.click(selectTargetButton);

    await waitFor(() => expect(detectAndStartSession).toHaveBeenLastCalledWith({
      protocol: "adb",
      targetId: "bridge:br-1:adb:serial-123",
      bridgeId: "br-1"
    }));
    expect(await screen.findByText(/已连接：MacBook · serial-123/)).toBeInTheDocument();
  });

  it("supports bridge rename and revoke in the adb bridge management dialog", async () => {
    const debuggingActions = createDebuggingActions({
      detectAndStartSession: vi.fn()
        .mockResolvedValueOnce({ session: apiSession, target: apiTarget })
        .mockResolvedValue({ session: { ...apiSession, protocol: "adb" as const }, target: { ...apiTarget, protocol: "adb" as const } })
    });
    let currentBridge = {
      id: "br-1",
      machineLabel: "Laptop",
      platform: "windows",
      arch: "amd64",
      clientVersion: "0.1.0",
      capabilities: {},
      createdAt: "2026-06-23T00:00:00.000Z",
      lastSeenAt: "2026-06-23T00:05:00.000Z",
      revokedAt: null as string | null
    };
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === resolveLocalBridgeHealthUrl()) {
        return new Response(JSON.stringify({
          ok: true,
          paired: true,
          connected: true,
          bridgeId: "br-1",
          updatedAt: "2026-06-23T00:05:30.000Z"
        }));
      }
      if (url.endsWith("/api/v1/device-bridges/mine")) {
        return new Response(JSON.stringify({ items: [currentBridge] }));
      }
      if (url.endsWith("/api/v1/device-bridges/br-1") && method === "PATCH") {
        currentBridge = { ...currentBridge, machineLabel: "Desk-PC" };
        return new Response(JSON.stringify({ item: currentBridge }));
      }
      if (url.endsWith("/api/v1/device-bridges/br-1/revoke") && method === "POST") {
        currentBridge = { ...currentBridge, revokedAt: "2026-06-23T00:10:00.000Z" };
        return new Response(JSON.stringify({ item: currentBridge }));
      }
      return new Response(JSON.stringify({ ok: true }));
    }) as typeof fetch);

    renderNodeDebuggingPage({ state: userState, debuggingActions });
    await screen.findByText(/已连接：API Gateway Target/);
    await userEvent.click(screen.getByRole("button", { name: "重新检测" }));

    await userEvent.click(await screen.findByRole("button", { name: "管理设备代理" }));
    const renameInput = await screen.findByDisplayValue("Laptop");
    fireEvent.change(renameInput, { target: { value: "Desk-PC" } });
    fireEvent.click(screen.getByRole("button", { name: "保存名称" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/device-bridges/br-1"),
      expect.objectContaining({ method: "PATCH" })
    ));
    expect(await screen.findByDisplayValue("Desk-PC")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "撤销" }));
    const revokeConfirm = await screen.findByRole("dialog", { name: "撤销设备代理" });
    expect(within(revokeConfirm).getByText(/确认撤销设备代理「Desk-PC」吗？/)).toBeInTheDocument();
    fireEvent.click(within(revokeConfirm).getByRole("button", { name: "撤销" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/device-bridges/br-1/revoke"),
      expect.objectContaining({ method: "POST" })
    ));
    expect(await screen.findByText("已撤销")).toBeInTheDocument();
  });

  it("routes mock-mode node operations through the debugging gateway port without raw hdc fetches", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(vi.fn(async () => new Response(JSON.stringify({ ok: true }))) as typeof fetch);
    const gateway = createTestDebuggingGateway();
    renderApp({ initialAppState: withDebugNodes("dbg-charge-input-current"), runtimeMode: "mock", ports: { debuggingGateway: gateway } });
    await screen.findByText(mockStoryConnectedLabel);

    const row = findRowByText("charger.input_current_limit_ma");
    fireEvent.click(within(row).getByRole("button", { name: /查看\/修改/ }));
    const dialog = getNodeDetailDialog();
    fireEvent.change(within(dialog).getByLabelText("目标写入值"), { target: { value: "3700" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /写入并回读/ }));
    await confirmHighRiskWriteIfPrompted();

    await waitFor(() => expect(gateway.detectTargets).toHaveBeenCalledExactlyOnceWith({ bridgeId: "mock-bridge" }));
    expect(gateway.createSession).toHaveBeenCalledWith(expect.objectContaining({ protocol: "hdc" }));
    await waitFor(() => expect(gateway.readNode).toHaveBeenCalled());
    await waitFor(() => expect(gateway.writeNode).toHaveBeenCalledWith(expect.objectContaining({
      nodeId: "dbg-charge-input-current",
      value: "3700",
      readBack: true,
      confirmationToken: "confirm-high-risk-write"
    })));
    // The retired src/hdcClient.ts raw-fetch seam must stay gone (no /api/hdc traffic).
    const hdcCalls = fetchSpy.mock.calls.filter(([input]) => String(input).includes("/api/hdc/"));
    expect(hdcCalls).toEqual([]);
  });

  it("auto-detects hdc targets on entry", async () => {
    renderApp({ initialAppState: userState, runtimeMode: "mock" });

    expect(await screen.findByText(mockStoryConnectedLabel)).toBeInTheDocument();
  });

  it("moves hdc connection controls into the topbar and removes the standalone page header", async () => {
    // No target attached in this variant of the story: detect resolves empty.
    const gateway = createTestDebuggingGateway({ detectTargets: vi.fn().mockResolvedValue([]) });
    renderApp({ initialAppState: userState, runtimeMode: "mock", ports: { debuggingGateway: gateway } });

    await screen.findByText("未连接设备");

    const topbarActions = document.querySelector(".topbar-page-actions") as HTMLElement | null;
    expect(topbarActions).toBeInTheDocument();
    await waitFor(() => expect(topbarActions).toHaveTextContent("未连接设备"));
    expect(within(topbarActions as HTMLElement).getByRole("button", { name: "重新检测" })).toBeInTheDocument();
    expect(document.querySelector(".node-debugging-page > .page-header")).not.toBeInTheDocument();
  });

  it("does not show seeded values as current values before readable nodes are read", async () => {
    // No target attached in this variant of the story: detect resolves empty.
    const gateway = createTestDebuggingGateway({ detectTargets: vi.fn().mockResolvedValue([]) });
    renderApp({ initialAppState: userState, runtimeMode: "mock", ports: { debuggingGateway: gateway } });

    await screen.findByText("未连接设备");
    expect(screen.queryByText("hdc target detection failed")).not.toBeInTheDocument();

    const rwRow = findRowByText("charger.input_current_limit_ma");
    const roRow = findRowByText("battery.impedance_mohm");
    const woRow = findRowByText("charger.trickle_switch_soc");

    expect(currentValueCell(rwRow)).toHaveTextContent("等待读取");
    expect(currentValueCell(rwRow)).not.toHaveTextContent("3600");
    expect(currentValueCell(roRow)).toHaveTextContent("等待读取");
    expect(currentValueCell(roRow)).not.toHaveTextContent("68");
    expect(currentValueCell(woRow)).toHaveTextContent("安全写入不可用");
  });

  it("keeps the mixed selection keyboard-accessible without selecting unsafe nodes or writing", async () => {
    const user = userEvent.setup();
    const gateway = createTestDebuggingGateway();
    renderApp({ initialAppState: userState, runtimeMode: "mock", ports: { debuggingGateway: gateway } });
    await screen.findByText(mockStoryConnectedLabel);
    const table = screen.getByRole("table");
    const all = within(table).getByRole("checkbox", { name: "全选当前可写节点" });
    const writable = within(findRowByText("charger.input_current_limit_ma", table)).getByRole("checkbox");
    const readOnly = within(findRowByText("battery.impedance_mohm", table)).getByRole("checkbox");
    const writeOnly = within(findRowByText("charger.trickle_switch_soc", table)).getByRole("checkbox");

    writable.focus();
    await user.keyboard(" ");
    expect(writable).toBeChecked();
    expect(all).toBePartiallyChecked();
    all.focus();
    await user.keyboard(" ");
    expect(all).toBeChecked();
    expect(all).not.toBePartiallyChecked();
    for (const excluded of [readOnly, writeOnly]) {
      expect(excluded).toBeDisabled();
      expect(excluded).not.toBeChecked();
    }
    await user.keyboard(" ");
    expect(all).not.toBeChecked();
    expect(writable).not.toBeChecked();
    expect(gateway.writeNode).not.toHaveBeenCalled();
  });

  it("bounds rendered nodes and selects all matching writable nodes across pages", async () => {
    const node = userState.debugParameters.find((item) => item.key === "charger.input_current_limit_ma")!;
    const debugParameters = Array.from({ length: 102 }, (_, index) => ({
      ...node, id: `node-${index}`, key: `limit_${index}`, name: `Limit ${index}`
    }));
    const debuggingActions = createDebuggingActions({ detectAndStartSession: vi.fn().mockResolvedValue({ candidates: [] }) });
    await act(async () => {
      renderNodeDebuggingPage({ state: { ...userState, debugParameters }, debuggingActions });
    });
    const table = screen.getByRole("table") as HTMLTableElement;
    const pager = within(screen.getByRole("navigation", { name: "参数分页" }));
    expect(table.tBodies[0].rows).toHaveLength(100);
    expect(pager.getByText("第 1 / 2 页")).toBeVisible();
    fireEvent.click(pager.getByRole("button", { name: "下一页" }));
    expect(table.tBodies[0].rows).toHaveLength(2);
    const all = within(table).getByRole("checkbox", { name: "全选当前可写节点" });
    fireEvent.click(all);
    expect(screen.getByText("已选 102 项")).toBeVisible();

    fireEvent.change(screen.getByLabelText("搜索名称、Key、描述、模块或路径"), { target: { value: "limit_99" } });
    expect(table.tBodies[0].rows).toHaveLength(1);
    expect(within(table).getByRole("checkbox", { name: "选择 Limit 99" })).toBeChecked();
    fireEvent.click(all);
    expect(screen.getByText("已选 101 项")).toBeVisible();
    expect(debuggingActions.writeNode).not.toHaveBeenCalled();
  });

  it("auto-reads readable nodes after hdc detection", async () => {
    const gateway = createTestDebuggingGateway();
    renderApp({ initialAppState: userState, runtimeMode: "mock", ports: { debuggingGateway: gateway } });

    await screen.findByText(mockStoryConnectedLabel);
    // The seeded device story drifts from the catalog value (3600 -> 3651), so a
    // successful auto-read is visibly a device read, not the seeded default.
    const rwRow = await within(findRowByText("charger.input_current_limit_ma")).findByText("3651");
    expect(rwRow).toBeInTheDocument();
    // Every readable row is read exactly once (9 of 10 rows; the WO node is skipped).
    await waitFor(() => expect(gateway.readNode).toHaveBeenCalledTimes(9));
    expect(gateway.readNode).not.toHaveBeenCalledWith(expect.objectContaining({ nodeId: "dbg-trickle-start" }));
  });

  it("names the operation in status badges with distinct status classes", async () => {
    renderApp({ initialAppState: userState, runtimeMode: "mock" });

    await screen.findByText(mockStoryConnectedLabel);
    await within(findRowByText("charger.input_current_limit_ma")).findByText("读取成功");
    const successBadge = within(findRowByText("charger.input_current_limit_ma")).getByText("读取成功");
    const unavailableBadge = within(findRowByText("charger.trickle_switch_soc")).getByText("不可用");

    expect(successBadge).toHaveClass("node-status-badge", "node-status-success");
    expect(unavailableBadge).toHaveClass("node-status-badge", "node-status-unavailable");
    expect(screen.queryByText(/^成功$/)).not.toBeInTheDocument();
    expect(screen.queryByText("回读一致")).not.toBeInTheDocument();
    expect(screen.queryByText("回读不一致")).not.toBeInTheDocument();
  });

  it("does not expose node paths to normal users", async () => {
    renderApp({ initialAppState: userState, runtimeMode: "mock" });

    await screen.findByText(mockStoryConnectedLabel);
    expect(document.body).not.toHaveTextContent("/data/local/tmp/wiseeff_nodes");
  });

  it("omits risk filtering, risk column, and access mode filtering", async () => {
    renderApp({ initialAppState: userState, runtimeMode: "mock" });

    await screen.findByText(mockStoryConnectedLabel);

    expect(screen.queryByRole("button", { name: /风险等级/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "风险" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "筛选访问模式" })).not.toBeInTheDocument();
  });

  it("仅将状态筛选合并到表头，搜索框仍独立存在", async () => {
    renderApp({ initialAppState: withDebugNodes("dbg-charge-input-current", "dbg-trickle-start"), runtimeMode: "mock" });

    await screen.findByText(mockStoryConnectedLabel);

    expect(screen.getByRole("searchbox", { name: "搜索名称、Key、描述、模块或路径" })).toBeInTheDocument();
    expect(document.querySelector(".parameters-table-filters")).not.toBeInTheDocument();

    expect(screen.queryByRole("button", { name: "筛选访问模式" })).not.toBeInTheDocument();

    const header = within(screen.getByRole("table").querySelector("thead")!);
    const moduleHeader = header.getByRole("columnheader", { name: /模块/ });
    expect(within(moduleHeader).getByRole("button", { name: "筛选模块", expanded: false })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "模块筛选", expanded: false })).toBeInTheDocument();

    const statusFilter = header.getByRole("button", { name: "筛选状态" });
    fireEvent.click(statusFilter);
    fireEvent.click(header.getByRole("checkbox", { name: "不可用" }));

    expect(statusFilter).toHaveClass("active");
    expect(findRowByText("charger.trickle_switch_soc")).toBeInTheDocument();
    expect(screen.queryByText("charger.input_current_limit_ma")).not.toBeInTheDocument();
  });

  it("removes the access mode column while retaining access details in the inspector", async () => {
    renderApp({ initialAppState: userState, runtimeMode: "mock" });

    await screen.findByText(mockStoryConnectedLabel);

    expect(screen.queryByRole("columnheader", { name: "访问模式" })).not.toBeInTheDocument();
    expect(document.querySelector('[data-label="访问模式"]')).not.toBeInTheDocument();

    const row = findRowByText("charger.input_current_limit_ma");
    fireEvent.click(within(row).getByRole("button", { name: /查看\/修改/ }));
    expect(within(getNodeDetailDialog()).getByText("访问模式")).toBeInTheDocument();
  });

  it("仅支持从状态表头筛选节点参数", async () => {
    renderApp({ initialAppState: withDebugNodes("dbg-charge-input-current", "dbg-trickle-start"), runtimeMode: "mock" });

    await screen.findByText(mockStoryConnectedLabel);

    const header = within(screen.getByRole("table").querySelector("thead")!);
    const statusHeader = header.getByRole("columnheader", { name: /状态/ });
    const statusFilter = within(statusHeader).getByRole("button", { name: "筛选状态" });
    fireEvent.click(statusFilter);
    expect(within(statusHeader).getByRole("checkbox", { name: "不可用" })).toBeInTheDocument();
    fireEvent.click(statusFilter);
    expect(statusFilter).toHaveAttribute("aria-expanded", "false");

    expect(screen.queryAllByRole("button", { name: /^筛选(参数名称|访问模式|当前值|目标写入值|范围)$/ })).toHaveLength(0);

    fireEvent.click(statusFilter);
    fireEvent.click(within(statusHeader).getByRole("checkbox", { name: "不可用" }));

    expect(findRowByText("charger.trickle_switch_soc")).toBeInTheDocument();
    expect(screen.queryByText("charger.input_current_limit_ma")).not.toBeInTheDocument();
  });

  it("shows a hierarchical module column and filters rows by a selected module subtree", async () => {
    const debugParameters = withDebugNodes("dbg-charge-input-current", "dbg-battery-impedance", "dbg-thermal-foldback").debugParameters.map((parameter) => {
      const modulePath = parameter.module === "Charging Policy"
        ? ["Power", "Charging Policy"]
        : parameter.module === "Battery Safety"
          ? ["Power", "Battery Safety"]
          : ["Power", parameter.module];
      return {
        ...parameter,
        moduleId: `debug-${parameter.module.toLowerCase().replaceAll(" ", "-")}`,
        modulePath
      };
    });

    renderApp({ initialAppState: { ...userState, debugParameters }, runtimeMode: "mock" });

    await screen.findByText(mockStoryConnectedLabel);
    const moduleHeader = screen.getByRole("columnheader", { name: /模块/ });
    expect(within(moduleHeader).getByRole("button", { name: "筛选模块", expanded: false })).toBeInTheDocument();
    expect(findRowByText("charger.input_current_limit_ma").querySelector('[data-label="模块"]')).toHaveTextContent(
      "Power / Charging Policy"
    );

    fireEvent.click(within(moduleHeader).getByRole("button", { name: "筛选模块", expanded: false }));
    const tree = screen.getByRole("tree", { name: "所属模块筛选" });
    expect(within(tree).queryByText("Power")).not.toBeInTheDocument();
    fireEvent.click(within(tree).getByRole("checkbox", { name: "Charging Policy" }));

    expect(findRowByText("charger.input_current_limit_ma")).toBeInTheDocument();
    expect(screen.queryByText("battery.impedance_mohm")).not.toBeInTheDocument();
    expect(within(moduleHeader).getByRole("button", { name: "筛选模块" })).toHaveTextContent("1");
  });

  it("uses the module navigator to browse a selected module subtree", async () => {
    mockFetchSequence([]);
    const debugParameters = withDebugNodes("dbg-charge-input-current", "dbg-battery-impedance", "dbg-thermal-foldback").debugParameters.map((parameter) => {
      const modulePath = parameter.module === "Battery Safety"
        ? ["Power", "Charging Policy", "Battery Safety"]
        : ["Power", parameter.module];
      return {
        ...parameter,
        moduleId: `debug-${parameter.module.toLowerCase().replaceAll(" ", "-")}`,
        modulePath
      };
    });

    const { createPairingCode, ...bridgeSeams } = createMockDebuggingBridgeSeams();
    const renderWorkbench = () => render(<StatefulNodeDebuggingHarness
      gateway={createMockDebuggingGateway({ getDebugParameters: () => debugParameters })}
      initialAppState={{ ...userState, debugParameters }}
      pageProps={{ runtimeMode: "mock", ...bridgeSeams, createBridgePairingCode: createPairingCode }}
    />);
    const first = await act(async () => renderWorkbench());

    expect(screen.getByText(mockStoryConnectedLabel)).toBeInTheDocument();
    const panel = document.querySelector(".node-debugging-page") as HTMLElement;
    const table = within(panel).getByRole("table");
    const navigator = within(within(panel).getByRole("region", { name: "模块导航" }));
    const tree = navigator.getByRole("tree", { name: "调试节点模块树" });
    const chargingPolicy = within(tree).getByRole("treeitem", { name: /Charging Policy.*\d+ 个节点/ });
    expect(
      within(tree).getAllByRole("treeitem", { name: /Power.*\d+ 个节点/ })
        .find((item) => item.getAttribute("aria-level") === "1")
    ).toBeInTheDocument();

    fireEvent.click(chargingPolicy);

    expect(findRowByText("charger.input_current_limit_ma", table)).toBeInTheDocument();
    expect(findRowByText("battery.impedance_mohm", table)).toBeInTheDocument();
    expect(screen.queryByText("battery.thermal_foldback_pct")).not.toBeInTheDocument();
    expect(new URL(window.location.href).searchParams.get("moduleNode")).toBeTruthy();

    const selectedUrl = window.location.href;
    fireEvent.click(navigator.getByRole("button", { name: "收起模块导航" }));
    expect(window.location.href).toBe(selectedUrl);
    expect(findRowByText("charger.input_current_limit_ma", table)).toBeInTheDocument();
    fireEvent.click(navigator.getByRole("button", { name: "展开模块导航" }));
    expect(within(navigator.getByRole("tree", { name: "调试节点模块树" }))
      .getByRole("treeitem", { name: /Charging Policy.*\d+ 个节点/ })).toHaveAttribute("aria-selected", "true");

    first.unmount();
    await act(async () => renderWorkbench());
    expect(screen.getByText(mockStoryConnectedLabel)).toBeInTheDocument();
    const restoredPanel = document.querySelector(".node-debugging-page") as HTMLElement;
    const restored = within(within(restoredPanel).getByRole("tree", { name: "调试节点模块树" }))
      .getByRole("treeitem", { name: /Charging Policy.*\d+ 个节点/ });
    expect(restored).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByText("battery.thermal_foldback_pct")).not.toBeInTheDocument();
    fireEvent.click(restored);
    expect(findRowByText("battery.thermal_foldback_pct", within(restoredPanel).getByRole("table"))).toBeInTheDocument();
    expect(new URL(window.location.href).searchParams.has("moduleNode")).toBe(false);
  });

  it("restores Battery Health on reload and restores Fast charge current on reselect", async () => {
    const debugParameters = [
      { ...userState.debugParameters[0], id: "dbg-cycle-count", name: "Cycle count", module: "Battery Health",
        moduleId: "debug-battery-health", modulePath: ["Battery Health"] },
      { ...userState.debugParameters[1], id: "dbg-fast-charge-current", name: "Fast charge current", module: "Battery Charging",
        moduleId: "debug-battery-charging", modulePath: ["Battery Charging"] }
    ];
    const appState = { ...userState, debugParameters };
    const first = renderApp({ initialAppState: appState, runtimeMode: "mock" });
    await screen.findByText(mockStoryConnectedLabel);
    const table = screen.getByRole("table");
    expect(within(table).getByText("Fast charge current")).toBeInTheDocument();

    const health = within(screen.getByRole("tree", { name: "调试节点模块树" }))
      .getByRole("treeitem", { name: /Battery Health.*1 个节点/ });
    fireEvent.click(health);
    expect(health).toHaveAttribute("aria-selected", "true");
    expect(within(table).getByText("Cycle count")).toBeInTheDocument();
    expect(within(table).queryByText("Fast charge current")).not.toBeInTheDocument();
    const selectedId = new URL(window.location.href).searchParams.get("moduleNode");
    expect(selectedId).toBeTruthy();

    first.unmount();
    renderApp({ initialAppState: appState, runtimeMode: "mock" });
    await screen.findByText(mockStoryConnectedLabel);
    const restored = within(screen.getByRole("tree", { name: "调试节点模块树" }))
      .getByRole("treeitem", { name: /Battery Health.*1 个节点/ });
    const restoredTable = screen.getByRole("table");
    expect(restored).toHaveAttribute("aria-selected", "true");
    expect(new URL(window.location.href).searchParams.get("moduleNode")).toBe(selectedId);
    expect(within(restoredTable).getByText("Cycle count")).toBeInTheDocument();
    expect(within(restoredTable).queryByText("Fast charge current")).not.toBeInTheDocument();

    fireEvent.click(restored);
    expect(restored).toHaveAttribute("aria-selected", "false");
    expect(new URL(window.location.href).searchParams.has("moduleNode")).toBe(false);
    expect(within(restoredTable).getByText("Cycle count")).toBeInTheDocument();
    expect(within(restoredTable).getByText("Fast charge current")).toBeInTheDocument();
  });

  it("uses a detail sheet for node operations instead of row-level read and write controls", async () => {
    renderApp({ initialAppState: userState, runtimeMode: "mock" });
    await screen.findByText(mockStoryConnectedLabel);

    const roRow = findRowByText("battery.impedance_mohm");
    const woRow = findRowByText("charger.trickle_switch_soc");
    const rwRow = findRowByText("charger.input_current_limit_ma");

    expect(screen.queryByRole("button", { name: /^读取$/ })).not.toBeInTheDocument();
    expect(within(rwRow).queryByLabelText(/目标写入值/)).not.toBeInTheDocument();
    expect(within(roRow).getByRole("button", { name: /查看详情/ })).toBeInTheDocument();
    expect(within(roRow).queryByRole("button", { name: /写入/ })).not.toBeInTheDocument();
    expect(within(woRow).getByRole("button", { name: /查看详情/ })).toBeInTheDocument();
    expect(within(rwRow).getByRole("button", { name: /查看\/修改/ })).toBeInTheDocument();
  });

  it("shows read-only node details without a write input", async () => {
    renderApp({ initialAppState: withDebugNodes("dbg-battery-impedance"), runtimeMode: "mock" });
    await screen.findByText(mockStoryConnectedLabel);

    const row = findRowByText("battery.impedance_mohm");
    await within(row).findByText("68");
    fireEvent.click(within(row).getByRole("button", { name: /查看详情/ }));

    const dialog = getNodeDetailDialog();
    expect(within(dialog).getByRole("heading", { name: "电池内阻估算" })).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent("battery.impedance_mohm");
    expect(within(dialog).queryByRole("region", { name: "详细描述" })).not.toBeInTheDocument();
    expect(dialog).toHaveTextContent("68 mΩ");
    expect(within(dialog).queryByLabelText("目标写入值")).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: /写入/ })).not.toBeInTheDocument();
  });

  it("writes and observes RW nodes from the detail sheet", async () => {
    renderApp({ initialAppState: withDebugNodes("dbg-charge-input-current"), runtimeMode: "mock" });
    await screen.findByText(mockStoryConnectedLabel);

    const row = findRowByText("charger.input_current_limit_ma");
    fireEvent.click(within(row).getByRole("button", { name: /查看\/修改/ }));

    const dialog = getNodeDetailDialog();
    fireEvent.change(within(dialog).getByLabelText("目标写入值"), { target: { value: "3700" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /写入并回读/ }));
    await confirmHighRiskWriteIfPrompted();

    expect(screen.queryByRole("dialog", { name: "确认高风险节点写入" })).not.toBeInTheDocument();
    await within(row).findByText(/^写入已回读$/);
    expect(currentValueCell(row)).toHaveTextContent("3700");
  });

  it("stashes detail edits and writes selected pending nodes in bulk", async () => {
    const gateway = createTestDebuggingGateway();
    renderApp({ initialAppState: withDebugNodes("dbg-charge-input-current", "dbg-cell-temp-limit"), runtimeMode: "mock", ports: { debuggingGateway: gateway } });
    await screen.findByText(mockStoryConnectedLabel);

    const row = findRowByText("charger.input_current_limit_ma");
    fireEvent.click(within(row).getByRole("button", { name: /查看\/修改/ }));
    const dialog = getNodeDetailDialog();
    fireEvent.change(within(dialog).getByLabelText("目标写入值"), { target: { value: "3700" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "暂存" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(within(row).getByText("3700")).toBeInTheDocument();
    expect(within(row).getByText("待写入")).toHaveClass("node-status-pending");
    expect(within(row).getByRole("checkbox", { name: /选择 充电输入限流/ })).toBeChecked();
    expect(screen.getByText("已选 1 项")).toBeInTheDocument();

    const toolbar = within(screen.getByRole("group", { name: "工作台操作" }));
    fireEvent.click(toolbar.getByRole("button", { name: /下发选中 \(1\)/ }));

    // The selected node is High risk, so the same aggregate confirmation as API mode
    // gates the batch before anything is written (mock-mode behavior gain, ADR-0002).
    const aggregateDialog = await screen.findByRole("dialog", { name: /批量写入包含 1 个高风险节点/ });
    fireEvent.click(within(aggregateDialog).getByRole("button", { name: /确认写入（含 1 个高风险）/ }));

    await within(row).findByText(/^写入已回读$/);
    expect(gateway.writeNode).toHaveBeenLastCalledWith(expect.objectContaining({
      nodeId: "dbg-charge-input-current",
      value: "3700",
      confirmationToken: "confirm-high-risk-write"
    }));
  });

  it("keeps unsubmitted edits out of the queue and confirms before discarding them", async () => {
    const debuggingActions = createDebuggingActions();
    renderNodeDebuggingPage({ state: userState, debuggingActions });
    await screen.findByText(/已连接：API Gateway Target/);
    const row = findRowByText("charger.input_current_limit_ma");
    const open = () => fireEvent.click(within(row).getByRole("button", { name: /查看\/修改/ }));
    open();
    const details = within(getNodeDetailDialog());
    const editor = details.getByRole("textbox", { name: "目标写入值" });
    const original = (editor as HTMLTextAreaElement).value;
    fireEvent.change(editor, { target: { value: "3100" } });
    expect(row).not.toHaveTextContent("待写入");
    expect(screen.getByText("0 项节点等待写入")).toBeInTheDocument();
    expect(debuggingActions.writeNode).not.toHaveBeenCalled();

    fireEvent.click(details.getByRole("button", { name: "关闭节点详情" }));
    let confirmation = screen.getByRole("dialog", { name: "放弃未保存的修改？" });
    fireEvent.click(within(confirmation).getByRole("button", { name: "继续编辑" }));
    expect(editor).toHaveValue("3100");
    fireEvent.click(details.getByRole("button", { name: "取消" }));
    confirmation = screen.getByRole("dialog", { name: "放弃未保存的修改？" });
    fireEvent.click(within(confirmation).getByRole("button", { name: "放弃修改" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(row).not.toHaveTextContent("待写入");
    open();
    expect(within(getNodeDetailDialog()).getByLabelText("目标写入值")).toHaveValue(original);
  });

  it("protects unsaved edits before detecting a replacement device and keeps stashed values when a later edit is discarded", async () => {
    const debuggingActions = createDebuggingActions();
    renderNodeDebuggingPage({ state: userState, debuggingActions });
    const status = await screen.findByText(/已连接：API Gateway Target/);
    const row = findRowByText("charger.input_current_limit_ma");
    fireEvent.click(within(row).getByRole("button", { name: /查看\/修改/ }));
    const details = within(getNodeDetailDialog());
    fireEvent.change(details.getByLabelText("目标写入值"), { target: { value: "3100" } });
    await userEvent.click(within(status).getByRole("button", { name: "重新检测" }));
    const confirmation = screen.getByRole("dialog", { name: "放弃未保存的修改？" });
    fireEvent.click(within(confirmation).getByRole("button", { name: "继续编辑" }));
    expect(debuggingActions.detectAndStartSession).toHaveBeenCalledTimes(1);
    expect(details.getByLabelText("目标写入值")).toHaveValue("3100");
    fireEvent.click(details.getByRole("button", { name: "暂存" }));
    expect(row).toHaveTextContent("待写入");
    fireEvent.click(within(row).getByRole("button", { name: /查看\/修改/ }));
    const reopened = within(getNodeDetailDialog());
    fireEvent.change(reopened.getByLabelText("目标写入值"), { target: { value: "3200" } });
    fireEvent.click(reopened.getByRole("button", { name: "关闭节点详情" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "放弃未保存的修改？" })).getByRole("button", { name: "放弃修改" }));
    expect(row.querySelector('[data-label="目标写入值"]')).toHaveTextContent("3100");
    expect(row).toHaveTextContent("待写入");
  });

  it("keeps write format examples in an expandable detail section", async () => {
    renderApp({ initialAppState: userState, runtimeMode: "mock" });
    await screen.findByText(mockStoryConnectedLabel);

    const row = findRowByText("charger.input_current_limit_ma");
    fireEvent.click(within(row).getByRole("button", { name: /查看\/修改/ }));

    const dialog = getNodeDetailDialog();
    fireEvent.click(within(dialog).getByText("写入格式与示例"));
    const formatSection = within(dialog).getByRole("region", { name: "写入格式" });

    expect(formatSection).toHaveTextContent("写入格式");
    expect(formatSection).toHaveTextContent("示例");
    expect(formatSection).toHaveTextContent("3600");
    expect(dialog).toHaveTextContent("RW · 可读写");
    expect(dialog).toHaveTextContent("高风险 · 写入前需确认");
    expect(dialog).toHaveTextContent("/data/local/tmp/wiseeff_nodes/charger/input_current_limit_ma");
    expect(formatSection).not.toHaveTextContent("/data/local/tmp/wiseeff_nodes");
  });

  it("keeps path segments intact and copies the original path with explicit success and failure feedback", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    const nodePath = "/sys/class/power_supply/battery/constant_charge_current";
    const parameter = { ...userState.debugParameters[0], nodePath, bindings: undefined };
    renderNodeDebuggingPage({
      state: { ...userState, debugParameters: [parameter] },
      debuggingActions: createDebuggingActions()
    });
    await screen.findByText(/已连接：API Gateway Target/);
    await user.click(within(findRowByText("charger.input_current_limit_ma")).getByRole("button", { name: /查看\/修改/ }));
    const dialog = getNodeDetailDialog();
    const path = within(dialog).getByRole("region", { name: "节点路径" });
    expect(path.querySelector(".node-detail-path__value")?.textContent).toBe(nodePath);
    expect(within(path).getByText("/constant_charge_current")).toHaveClass("node-detail-path__segment");
    expect(path.querySelector("wbr")).not.toBeNull();
    expect(within(dialog).getByText("目标设备")).toBeInTheDocument();
    expect(within(dialog).getByText("API Gateway Target")).toBeInTheDocument();
    await user.click(within(path).getByRole("button", { name: "复制节点路径" }));
    expect(writeText).toHaveBeenCalledWith(nodePath);
    expect(await within(path).findByRole("status")).toHaveTextContent("已复制节点路径");
    writeText.mockRejectedValueOnce(new Error("clipboard unavailable"));
    await user.click(within(path).getByRole("button", { name: "复制节点路径" }));
    await waitFor(() => expect(within(path).getByRole("status")).toHaveTextContent("复制失败，请选中路径手动复制。"));
  });

  it("uses node metadata for the sidebar identity and hides internal ids from the body", async () => {
    const nodeId = "5f7c1a2e-4a3b-4e6d-9f8a-1234567890ab";
    const briefDescription = "限制适配器输入电流。";
    const detailedDescription = "用于限制适配器输入电流。\n写入前确认电源规格。";
    const writeFormatHint = "第一行说明。\n第二行说明。";
    const parameter = {
      ...userState.debugParameters[0],
      id: nodeId,
      key: nodeId,
      name: "充电输入节点",
      description: briefDescription,
      detailedDescription,
      writeFormatExample: "3100",
      writeFormatHint
    };

    renderNodeDebuggingPage({
      state: { ...userState, debugParameters: [parameter] },
      debuggingActions: createDebuggingActions()
    });
    await screen.findByText(/已连接：API Gateway Target/);

    const row = findRowByText("充电输入节点");
    fireEvent.click(within(row).getByRole("button", { name: /查看\/修改/ }));

    const dialog = screen.getByRole("dialog", { name: "充电输入节点" });
    expect(within(dialog).getByRole("heading", { name: "充电输入节点" })).toBeInTheDocument();
    expect(within(dialog).getAllByText(briefDescription, { exact: true })).toHaveLength(1);
    expect(within(dialog).getByText((_, element) => element?.textContent === detailedDescription)).toBeInTheDocument();
    expect(within(dialog).getByText((_, element) => element?.textContent === writeFormatHint)).toBeInTheDocument();
    expect(within(dialog).getAllByText("充电输入节点", { exact: true })).toHaveLength(1);
    expect(dialog).not.toHaveTextContent(nodeId);
    expect(screen.queryByRole("dialog", { name: /节点详情/ })).not.toBeInTheDocument();
  });

  it("places the multiline target value editor before the write format section", async () => {
    renderApp({ initialAppState: userState, runtimeMode: "mock" });
    await screen.findByText(mockStoryConnectedLabel);

    const row = findRowByText("charger.input_current_limit_ma");
    fireEvent.click(within(row).getByRole("button", { name: /查看\/修改/ }));

    const dialog = getNodeDetailDialog();
    fireEvent.click(within(dialog).getByText("写入格式与示例"));
    const formatSection = within(dialog).getByRole("region", { name: "写入格式" });
    const targetInput = within(dialog).getByLabelText("目标写入值");

    expect(targetInput.tagName).toBe("TEXTAREA");
    expect(targetInput).toHaveAttribute("rows", "3");
    expect(targetInput.compareDocumentPosition(formatSection) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("keeps write format examples stable while editing the target value", async () => {
    renderApp({ initialAppState: userState, runtimeMode: "mock" });
    await screen.findByText(mockStoryConnectedLabel);

    const row = findRowByText("charger.input_current_limit_ma");
    fireEvent.click(within(row).getByRole("button", { name: /查看\/修改/ }));

    const dialog = getNodeDetailDialog();
    fireEvent.click(within(dialog).getByText("写入格式与示例"));
    const formatSection = within(dialog).getByRole("region", { name: "写入格式" });

    expect(formatSection).toHaveTextContent("例如输入 3600");
    fireEvent.change(within(dialog).getByLabelText("目标写入值"), { target: { value: "3700" } });

    expect(formatSection).toHaveTextContent("例如输入 3600");
    expect(formatSection).not.toHaveTextContent("3700");
  });

  it("preserves long multiline pasted drafts for ordinary nodes after staging and reopening", async () => {
    const user = userEvent.setup();
    renderApp({ initialAppState: withDebugNodes("dbg-charge-input-current"), runtimeMode: "mock" });
    await screen.findByText(mockStoryConnectedLabel);
    const open = () => within(findRowByText("charger.input_current_limit_ma")).getByRole("button", { name: /查看\/修改/ });
    await user.click(open());
    const detail = within(getNodeDetailDialog());
    const editor = detail.getByLabelText("目标写入值");
    expect(editor.tagName).toBe("TEXTAREA");
    expect(editor).toHaveAttribute("rows", "3");
    expect(editor).toHaveAttribute("wrap", "soft");
    expect(editor).not.toHaveAttribute("maxlength");
    const value = Array.from({ length: 40 }, (_, index) => `  第 ${index + 1} 行：${"长文本 ".repeat(20)}'quoted'  `).join("\n");
    await user.clear(editor);
    await user.paste(value);
    expect(editor).toHaveValue(value);
    expect(editor).toHaveAttribute("rows", "16");
    await user.click(detail.getByRole("button", { name: "暂存" }));
    await user.click(open());
    expect(within(getNodeDetailDialog()).getByLabelText("目标写入值")).toHaveValue(value);
  });

  it("uses a multiline target value editor for complex writes", async () => {
    renderApp({ initialAppState: withDebugNodes("dbg-charge-policy-json"), runtimeMode: "mock" });
    await screen.findByText(mockStoryConnectedLabel);

    const row = findRowByText("charger.policy_overlay_json");
    fireEvent.click(within(row).getByRole("button", { name: /查看\/修改/ }));

    const dialog = getNodeDetailDialog();
    expect(dialog.closest(".node-complex-editor")).toBeInTheDocument();
    const targetEditor = within(dialog).getByLabelText("目标写入值");
    const multilineValue = "{\n  \"inputLimitMa\": 3700\n}";

    expect(targetEditor.tagName).toBe("TEXTAREA");
    expect(Number(targetEditor.getAttribute("rows"))).toBeGreaterThanOrEqual(6);
    expect(targetEditor).toHaveAttribute("wrap", "off");
    fireEvent.change(targetEditor, { target: { value: multilineValue } });
    expect(targetEditor).toHaveValue(multilineValue);
  });

  it("shows compact preview for complex read-only parameters in the table", async () => {
    const complexRo = userState.debugParameters.find((parameter) => parameter.id === "dbg-battery-health-dts");
    if (!complexRo) {
      throw new Error("missing complex read-only debug parameter");
    }

    const fullDts = complexRo.currentValue;
    const debuggingActions = createDebuggingActions({
      readNode: vi.fn(async (input) => {
        const nodeId = input.nodeId ?? input.parameterId;
        const value = nodeId === "dbg-battery-health-dts" ? fullDts : "12";
        return {
          ok: true,
          value,
          stdout: `${value}\n`,
          operation: {
            id: `op-read-${nodeId}`,
            sessionId: apiSession.id,
            parameterId: nodeId,
            nodePath: input.nodePath,
            operationType: "read",
            status: "succeeded",
            readValue: value,
            verified: true,
            durationMs: 7,
            createdAt: "2026-05-27T09:00:01.000Z",
            valueKind: nodeId === "dbg-battery-health-dts" ? "complex" : undefined,
            valueFormat: nodeId === "dbg-battery-health-dts" ? "dts" : undefined,
            valuePreview: nodeId === "dbg-battery-health-dts" ? `${fullDts.slice(0, 80)}…` : undefined
          }
        };
      })
    });
    renderNodeDebuggingPage({ state: userState, debuggingActions });
    await screen.findByText(/API Gateway Target/);

    const row = findRowByText("battery.health_dts_fragment");
    await waitFor(() => expect(within(row).getByText("DTS")).toBeInTheDocument());
    expect(currentValueCell(row).querySelector(".debug-value-preview")).toBeInTheDocument();
    expect(currentValueCell(row)).toHaveTextContent("…");
    expect(currentValueCell(row)).not.toHaveTextContent("alert-levels");
  });

  it("preserves line breaks in the current value table preview", async () => {
    const multilineValue = [
      `voltage=${"5V ".repeat(90)}`,
      "current=3A",
      "mode=turbo",
      "profile=balanced"
    ].join("\n");
    const debuggingActions = createDebuggingActions({
      readNode: vi.fn(async (input) => {
        const nodeId = input.nodeId ?? input.parameterId;
        const value = nodeId === "dbg-charge-input-current" ? multilineValue : "12";
        return {
          ok: true,
          value,
          stdout: `${value}\n`,
          durationMs: 7,
          operation: {
            id: `op-read-${nodeId}`,
            sessionId: apiSession.id,
            parameterId: nodeId,
            nodePath: input.nodePath,
            operationType: "read",
            status: "succeeded",
            readValue: value,
            verified: true,
            durationMs: 7,
            createdAt: "2026-05-27T09:00:01.000Z"
          }
        };
      })
    });
    renderNodeDebuggingPage({ state: userState, debuggingActions });
    await screen.findByText(/API Gateway Target/);

    const row = findRowByText("charger.input_current_limit_ma");
    const preview = await within(currentValueCell(row)).findByText((_, element) =>
      element?.classList.contains("debug-value-preview") ?? false
    );
    expect(preview.textContent).toBe(multilineValue);
    fireEvent.click(within(row).getByRole("button", { name: /查看\/修改/ }));
    const fullValue = within(getNodeDetailDialog()).getByLabelText("当前值", { exact: true });
    expect(fullValue.tagName).toBe("PRE");
    expect(fullValue.textContent).toBe(multilineValue);
    expect(fullValue).toHaveAttribute("tabindex", "0");
  });

  it("shows preview and digest for complex write events in operation history", async () => {
    const complexJson = userState.debugParameters.find((parameter) => parameter.id === "dbg-charge-policy-json")?.targetValue ?? "";
    const digest = "abc123deadbeef0123456789abcdef0123456789abcdef0123456789ab";
    const preview = '{"inputLimitMa": 3700';
    const debuggingActions = createDebuggingActions({
      writeNode: vi.fn().mockResolvedValue({
        ok: true,
        value: complexJson,
        verified: true,
        writeResult: { ok: true, stdout: "write ok\n", durationMs: 8 },
        readResult: { ok: true, value: complexJson, stdout: complexJson, durationMs: 9 },
        operation: {
          id: "op-write-complex",
          sessionId: apiSession.id,
          nodeId: "dbg-charge-policy-json",
          nodePath: "/data/local/tmp/wiseeff_nodes/charger/policy_overlay_json",
          operationType: "write",
          status: "succeeded",
          requestedValue: complexJson,
          readbackValue: complexJson,
          verified: true,
          durationMs: 17,
          createdAt: "2026-05-27T09:00:02.000Z",
          valueKind: "complex",
          valueFormat: "json",
          valuePreview: preview,
          requestedValueDigest: digest,
          readbackValueDigest: digest
        }
      })
    });
    renderNodeDebuggingPage({ state: withDebugNodes("dbg-charge-policy-json"), debuggingActions });
    await screen.findByText(/API Gateway Target/);

    const row = findRowByText("charger.policy_overlay_json");
    fireEvent.click(within(row).getByRole("button", { name: /查看\/修改/ }));
    fireEvent.click(within(getNodeDetailDialog()).getByRole("button", { name: /写入并回读/ }));
    await confirmHighRiskWriteIfPrompted();

    await waitFor(() => expect(debuggingActions.writeNode).toHaveBeenCalled());
    const history = within(screen.getByRole("region", { name: "节点操作记录" }));
    fireEvent.click(history.getByRole("button", { name: /节点操作记录/ }));
    const events = await history.findByRole("list", { name: "节点操作事件列表" });
    expect(events).toHaveTextContent(preview);
    expect(events).toHaveTextContent("abc123deadbe");
    expect(events).toHaveTextContent("JSON");
  });

  it("shows a loading skeleton instead of demo rows while the runtime hydrates", () => {
    renderNodeDebuggingPage({
      state: userState,
      debuggingActions: createDebuggingActions(),
      runtimeStatus: "loading"
    });

    expect(screen.getByRole("status", { name: "正在加载调试节点" })).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.queryByText("charger.input_current_limit_ma")).not.toBeInTheDocument();
  });

  it("shows a page-level error with retry when the runtime fails to load", () => {
    const onRuntimeRetry = vi.fn();
    renderNodeDebuggingPage({
      state: userState,
      debuggingActions: createDebuggingActions(),
      runtimeStatus: "error",
      runtimeError: "无法加载调试节点数据，请稍后重试。",
      onRuntimeRetry
    });

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("无法加载调试节点数据");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();

    expect(screen.getByRole("region", { name: "节点操作记录" })).toBeInTheDocument();
    fireEvent.click(within(alert).getByRole("button", { name: "重试" }));
    expect(onRuntimeRetry).toHaveBeenCalledTimes(1);
  });

  it("shows a dedicated empty state when no debug nodes are configured", async () => {
    mockFetchSequence([{ ok: false, targets: [], stderr: "hdc target detection failed" }]);
    renderNodeDebuggingPage({
      state: { ...userState, debugParameters: [] },
      debuggingActions: createDebuggingActions({ detectAndStartSession: vi.fn().mockResolvedValue({ candidates: [] }) })
    });

    expect(await screen.findByText("暂无调试节点")).toBeInTheDocument();
    expect(screen.getByText("调试节点由管理员在调试管理后台维护，配置后即可在此读写设备节点。")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "清除筛选条件" })).not.toBeInTheDocument();
  });

  it("shows a filter empty state with a clear-filters action when a search matches nothing", async () => {
    mockFetchSequence([{ ok: false, targets: [], stderr: "hdc target detection failed" }]);
    renderNodeDebuggingPage({
      state: userState,
      debuggingActions: createDebuggingActions({ detectAndStartSession: vi.fn().mockResolvedValue({ candidates: [] }) })
    });
    await screen.findByText("未连接设备");

    fireEvent.change(screen.getByLabelText("搜索名称、Key、描述、模块或路径"), { target: { value: "不存在的节点xyz" } });
    expect(screen.getByText("没有符合筛选条件的节点")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "清除筛选条件" }));
    expect(screen.queryByText("没有符合筛选条件的节点")).not.toBeInTheDocument();
    expect(findRowByText("charger.input_current_limit_ma")).toBeInTheDocument();
  });

  it("shows an alternate RW readback value without a mismatch state", async () => {
    const gateway = createTestDebuggingGateway({
      writeNode: vi.fn().mockResolvedValue({
        ok: true,
        verified: null,
        writeOutcome: "executed",
        readbackOutcome: "observed",
        value: "3600",
        writeResult: { ok: true, stdout: "write ok\n" },
        readResult: { ok: true, value: "3600", stdout: "3600\n" }
      })
    });
    renderApp({ initialAppState: withDebugNodes("dbg-charge-input-current"), runtimeMode: "mock", ports: { debuggingGateway: gateway } });
    await screen.findByText(mockStoryConnectedLabel);

    const row = findRowByText("charger.input_current_limit_ma");
    fireEvent.click(within(row).getByRole("button", { name: /查看\/修改/ }));
    const dialog = getNodeDetailDialog();
    fireEvent.change(within(dialog).getByLabelText("目标写入值"), { target: { value: "3700" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /写入并回读/ }));
    await confirmHighRiskWriteIfPrompted();

    await within(row).findByText(/^写入已回读$/);
    expect(currentValueCell(row)).toHaveTextContent("3600");
    expect(row).not.toHaveTextContent("回读不一致");
  });
});
