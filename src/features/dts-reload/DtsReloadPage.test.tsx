import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useMemo, useState, type ComponentProps, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DtsReloadRepository } from "@/application/ports/DtsReloadRepository";
import type { KnowledgeRepository } from "@/application/ports/KnowledgeRepository";
import type { KnowledgeCapability } from "@/domain/knowledge/rules";
import type { KnowledgeEntry } from "@/domain/knowledge/types";
import type { DtsReloadCandidate, DtsReloadRun } from "@/domain/dtsReload/types";
import { DTS_RELOAD_CONFIRMATION_TOKEN } from "@/domain/dtsReload/types";
import { DtsReloadPage, type DtsReloadReachableTarget } from "./DtsReloadPage";
import { getRequiredRoleForPage } from "@/app/permissions";
import { TopBarActionsContext } from "@/components/layout";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import { DEVICE_UNAVAILABLE_MESSAGE } from "@/infrastructure/http/userErrorMessage";
import * as bridgeClient from "@/infrastructure/http/deviceBridgeClient";
import * as bridgeLauncher from "@/infrastructure/http/bridgeConnectLauncher";
import { requestSettingsLeave } from "@/application/settingsFormNavigation";
import { createMockKnowledgeFixtures, createMockKnowledgeRepository } from "@/infrastructure/mock/mockKnowledgeRepository";

vi.mock("@/infrastructure/http/bridgeConnectLauncher", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/infrastructure/http/bridgeConnectLauncher")>();
  return {
    ...actual,
    probeLocalBridgeHealth: vi.fn(async () => null),
    probeLocalBridgeHealthDetailed: vi.fn(async () => ({
      health: null,
      reachability: "offline" as const
    }))
  };
});

vi.mock("@/infrastructure/http/deviceBridgeClient", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/infrastructure/http/deviceBridgeClient")>();
  return {
    ...actual,
    listMyBridges: vi.fn(async () => []),
    listReleases: vi.fn(async () => ({
      recommendedVersion: "0.0.0",
      minCompatibleVersion: "0.0.0",
      items: []
    })),
    createPairingCode: vi.fn(async () => ({
      code: "123456",
      expiresAt: new Date(Date.now() + 60_000).toISOString()
    })),
    renameBridge: vi.fn(async (id: string, machineLabel: string) => ({
      id,
      machineLabel,
      platform: "darwin" as const,
      arch: "arm64",
      clientVersion: null,
      capabilities: {},
      createdAt: "1970-01-01T00:00:00.000Z",
      lastSeenAt: null,
      revokedAt: null
    })),
    revokeBridge: vi.fn(async (id: string) => ({
      id,
      machineLabel: "revoked",
      platform: "darwin" as const,
      arch: "arm64",
      clientVersion: null,
      capabilities: {},
      createdAt: "1970-01-01T00:00:00.000Z",
      lastSeenAt: null,
      revokedAt: new Date().toISOString()
    }))
  };
});

const testBridges = [{ id: "bridge-1", machineLabel: "Lab Mac" }];

function candidate(overrides: Partial<DtsReloadCandidate> = {}): DtsReloadCandidate {
  return {
    bindingId: "binding-1",
    projectId: "project-1",
    propertyKey: "watchdog_time",
    displayName: "Watchdog",
    module: "charger",
    nodePath: "/amba/i2c@1/dev@6E",
    baselineValue: "<6000>",
    description: "Watchdog timeout for charger safety.",
    valueShapeKind: "cells",
    resolvedValueShape: { kind: "cells", bits: 32, cellsPerGroup: 1, groups: 1 },
    unit: "ms",
    constraints: { min: 0, max: 20000, cells: 1 },
    debuggable: true,
    ...overrides
  };
}

function run(overrides: Partial<DtsReloadRun> = {}): DtsReloadRun {
  return {
    id: "run-1",
    projectId: "project-1",
    configRevisionId: null,
    status: "validated",
    purpose: "ordinary",
    restoresSourceRunId: null,
    failureCode: null,
    targets: [
      {
        bindingId: "binding-1",
        nodePath: "/amba/i2c@1/dev@6E",
        propertyKey: "watchdog_time",
        baselineValue: "<6000>",
        debugValue: "<7000>"
      }
    ],
    steps: [
      { step: "compile-base", outcome: "passed" },
      { step: "compile-overlay", outcome: "passed" },
      { step: "dry-run-merge", outcome: "passed" },
      { step: "assert-effect", outcome: "passed" }
    ],
    diagnostics: [],
    toolVersions: { dtc: "1.7.0", fdtoverlay: "1.7.0" },
    overlaySource:
      '/dts-v1/;\n/plugin/;\n\n/ {\n\tfragment@0 {\n\t\ttarget-path = "/amba/i2c@1/dev@6E";\n\t};\n};\n',
    overlaySourceSha256: "sha",
    artifact: { fileName: "debug-overlay-run-1.dtbo", sha256: "sha-art", sizeBytes: 32 },
    createdAt: "2026-08-10T00:00:00.000Z",
    completedAt: "2026-08-10T00:00:01.000Z",
    ...overrides
  };
}

function createRepository(overrides: Partial<DtsReloadRepository> = {}): DtsReloadRepository {
  return {
    listCandidates: vi.fn(async () => ({ items: [candidate()] })),
    listRuns: vi.fn(async () => ({ items: [], nextCursor: null })),
    startRun: vi.fn(async () => run()),
    restoreBaseline: vi.fn(async () =>
      run({
        id: "run-restore",
        purpose: "restore-baseline",
        targets: [
          {
            bindingId: "binding-1",
            nodePath: "/amba/i2c@1/dev@6E",
            propertyKey: "watchdog_time",
            baselineValue: "<6000>",
            debugValue: "<6000>"
          }
        ]
      })
    ),
    getResidue: vi.fn(async () => null),
    deployRun: vi.fn(async () =>
      run({
        status: "unverifiable",
        purpose: "ordinary",
        steps: [
          { step: "compile-base", outcome: "passed" },
          { step: "compile-overlay", outcome: "passed" },
          { step: "dry-run-merge", outcome: "passed" },
          { step: "assert-effect", outcome: "passed" },
          { step: "mount-target", outcome: "passed" },
          { step: "transfer-artifact", outcome: "passed" },
          { step: "trigger-reload", outcome: "passed" }
        ],
        deviceId: "bridge:bridge-1",
        bridgeId: "bridge-1",
        bridgeMachineLabel: "Lab Mac",
        targetRef: "device-serial-1",
        protocol: "hdc",
        integrityCheck: "byte-length",
        reloadSnapshot: {
          libraryBaselines: [
            {
              bindingId: "binding-1",
              propertyKey: "watchdog_time",
              nodePath: "/amba/i2c@1/dev@6E",
              baselineValue: "<6000>"
            }
          ],
          artifactDigest: {
            sha256: "sha-art",
            onDeviceDigest: "32",
            integrityCheck: "byte-length"
          },
          kernelSignal: {
            command: "dmesg",
            captureStatus: "obtained",
            captureError: null,
            rawText: "kernel: watchdog_time applied\nkernel: overlay reload ok\n",
            truncated: false,
            matchedByParameter: [
              {
                parameterName: "watchdog_time",
                bindingId: "binding-1",
                lines: ["kernel: watchdog_time applied"]
              }
            ],
            excerpt: null
          },
          behaviouralVerification: {
            outcomes: [
              {
                bindingId: "binding-1",
                propertyKey: "watchdog_time",
                outcome: "unbound",
                debugNodeId: null,
                nodePath: null,
                expectedValue: "<7000>",
                readValue: null,
                reason: "No readable debug-node binding for this parameter and protocol."
              }
            ]
          }
        }
      })
    ),
    getRun: vi.fn(async () => run()),
    downloadArtifact: vi.fn(async () => new Blob([Uint8Array.from([1, 2, 3])])),
    promoteToDrafts: vi.fn(async () => ({
      runId: "run-1",
      status: "verified" as const,
      drafts: [{ bindingId: "binding-1", draftId: "draft-1", outcome: "created" as const }],
      workbenchHref: "/parameters?project=project-1"
    })),
    getReloadConfiguration: vi.fn(),
    updateOrganisationReloadConfiguration: vi.fn(),
    ...overrides
  };
}

function renderPage(repository: DtsReloadRepository, overrides: Partial<ComponentProps<typeof DtsReloadPage>> = {}) {
  return render(
    <DtsReloadPage
      projects={[{ id: "project-1", name: "Demo" }]}
      repository={repository}
      canStartRun
      bridges={testBridges}
      probeBridgeHealth={async () => ({ connected: true, bridgeId: "bridge-1" })}
      initialTargetRef="device-serial-1"
      moduleRegistryRepository={null}
      {...overrides}
    />
  );
}

describe("reload-run related knowledge", () => {
  it.each(["no-definition", "no-permission"])("hides related knowledge for %s", async (state) => {
    const load = vi.fn(async () => []);
    const storedRun = run();
    if (state === "no-permission") storedRun.targets[0].canonicalDefinitionId = "definition-run";
    renderPage(createRepository({
      getRun: vi.fn(async () => storedRun),
      listCandidates: vi.fn(async () => ({ items: [candidate({ protectedReferencePin: {
        kind: "canonical-pin", bindingId: "binding-1", definitionId: "newer-definition"
      } })] }))
    }), {
      initialRunId: "run-1",
      relatedKnowledge: state === "no-permission" ? undefined : { load, onOpenEntry: vi.fn() }
    });
    await screen.findByRole("heading", { name: "本次参数变更 · 1 项" });
    expect(screen.queryByText("相关知识")).not.toBeInTheDocument();
    expect(load).not.toHaveBeenCalled();
  });

  it("shows only published knowledge for each stored target definition and opens the entry", async () => {
    const fixtures = createMockKnowledgeFixtures();
    const entries = (["published", "draft", "archived"] as const).map((status) => ({
      ...fixtures.entries[0], id: status, title: `${status}知识`, status,
      parameterReferences: [{ kind: "definition" as const, definitionId: "definition-run", availability: "current" as const,
        lifecycle: "active" as const, propertyKey: null, displayName: null, driverModule: null,
        createdByUserId: null, createdAt: "2026-10-21T00:00:00Z" }]
    }));
    const knowledge = createMockKnowledgeRepository({}, { entries, revisions: [] });
    const load = vi.fn(async (id: string) => (await knowledge.relatedToDefinition(id)).items);
    const onOpenEntry = vi.fn();
    const storedRun = run();
    storedRun.targets[0].canonicalDefinitionId = "definition-run";
    storedRun.targets.push({ ...storedRun.targets[0], bindingId: "binding-2", propertyKey: "other", canonicalDefinitionId: "definition-empty" });
    renderPage(createRepository({ getRun: vi.fn(async () => storedRun) }), {
      initialRunId: "run-1", relatedKnowledge: { load, onOpenEntry }
    });
    fireEvent.click(await screen.findByRole("button", { name: /published知识/ }));
    expect(onOpenEntry).toHaveBeenCalledWith("published");
    expect(load).toHaveBeenCalledWith("definition-run");
    expect(load).toHaveBeenCalledWith("definition-empty");
    expect(await screen.findByText("暂无引用该定义的已发布知识条目。")).toBeInTheDocument();
    expect(screen.queryByText("draft知识")).not.toBeInTheDocument();
    expect(screen.queryByText("archived知识")).not.toBeInTheDocument();
  });
});

function DtsReloadTopBarHarness({
  pageProps
}: {
  pageProps: ComponentProps<typeof DtsReloadPage>;
}) {
  const [topBarActions, setTopBarActions] = useState<ReactNode | null>(null);
  const [topBarLeadingActions, setTopBarLeadingActions] = useState<ReactNode | null>(null);
  const context = useMemo(
    () => ({ setActions: setTopBarActions, setLeadingActions: setTopBarLeadingActions }),
    []
  );

  return (
    <TopBarActionsContext.Provider value={context}>
      <div className="topbar-page-actions">
        {topBarLeadingActions}
        {topBarActions}
      </div>
      <DtsReloadPage {...pageProps} />
    </TopBarActionsContext.Provider>
  );
}

function renderPageWithTopBar(
  repository: DtsReloadRepository,
  overrides: Partial<ComponentProps<typeof DtsReloadPage>> = {}
) {
  return render(
    <DtsReloadTopBarHarness
      pageProps={{
        projects: [{ id: "project-1", name: "Demo" }],
        repository,
        canStartRun: true,
        bridges: testBridges,
        probeBridgeHealth: async () => ({ connected: true, bridgeId: "bridge-1" }),
        initialTargetRef: "",
        moduleRegistryRepository: null,
        ...overrides
      }}
    />
  );
}

async function fillDeployFields(_user: ReturnType<typeof userEvent.setup>) {
  // Deploy target comes from Bridge detect / initialTargetRef — no manual field.
}

async function setDebugValueInTray(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
  value: string
) {
  const name = label.replace(/ 调试值$/, "");
  const edit = screen.queryByRole("button", { name: `编辑本轮 ${name}` })
    ?? await screen.findByRole("button", { name: `编辑 ${name}` });
  await user.click(edit);
  const dialog = await screen.findByRole("dialog", { name });
  const input = within(dialog).getByLabelText(label);
  await user.clear(input);
  await user.paste(value);
  await user.click(within(dialog).getByRole("button", { name: /更新本轮|加入本轮重载/ }));
}

async function setWatchdogDebugValue(
  user: ReturnType<typeof userEvent.setup>,
  value = "<7000>"
) {
  await setDebugValueInTray(user, "Watchdog 调试值", value);
}

afterEach(() => {
  vi.restoreAllMocks();
  const url = new URL(window.location.href);
  url.searchParams.delete("run");
  url.searchParams.delete("runId");
  url.searchParams.delete("uiPreview");
  url.searchParams.delete("bindingIds");
  url.searchParams.delete("project");
  url.searchParams.delete("moduleNode");
  window.history.replaceState({}, "", `${url.pathname}${url.search}`);
});

describe("DtsReloadPage", () => {
  it("adopts a late initial project without replacing the user's project or staged values", async () => {
    const repository = createRepository({ listCandidates: vi.fn(async (projectId) => ({ items: [candidate({ projectId })] })) });
    const props = { repository, canStartRun: true, bridges: testBridges, initialTargetRef: "device-serial-1", initialBindingIds: ["binding-1"], moduleRegistryRepository: null };
    const view = render(<DtsReloadPage {...props} projects={[]} initialProjectId="" />);
    expect(repository.listCandidates).not.toHaveBeenCalled();
    const projects = [{ id: "project-1", name: "Demo" }, { id: "project-2", name: "Other" }, { id: "project-3", name: "Later default" }];
    view.rerender(<DtsReloadPage {...props} projects={projects} initialProjectId="project-1" />);
    await waitFor(() => expect(repository.listCandidates).toHaveBeenCalledWith("project-1"));
    expect(screen.getByRole("status", { name: "工作台带入的参数" })).toHaveTextContent("已从参数工作台带入 1 个参数");
    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByRole("combobox", { name: "选择项目" }));
    await user.click(screen.getByRole("option", { name: "Other" }));
    await waitFor(() => expect(repository.listCandidates).toHaveBeenCalledWith("project-2"));
    await setWatchdogDebugValue(user);
    view.rerender(<DtsReloadPage {...props} projects={projects} initialProjectId="project-3" />);
    expect(screen.getByRole("combobox", { name: "选择项目" })).toHaveTextContent("Other");
    expect(screen.getByLabelText("Watchdog 值变更")).toHaveTextContent("<7000>");
    expect(repository.listCandidates).not.toHaveBeenCalledWith("project-3");
  });

  it("protects staged values across project changes, navigation and reload until discard is confirmed", async () => {
    const user = userEvent.setup({ delay: null });
    const repository = createRepository({ listCandidates: vi.fn(async (projectId) => ({ items: [candidate({ projectId })] })) });
    renderPage(repository, { projects: [{ id: "project-1", name: "Demo" }, { id: "project-2", name: "Other" }] });
    await setWatchdogDebugValue(user);
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    let decision: boolean | Promise<boolean> = true;
    act(() => { decision = requestSettingsLeave(); });
    await user.click(screen.getByRole("button", { name: "继续编辑" }));
    expect(await decision).toBe(false);
    expect(screen.getByLabelText("Watchdog 值变更")).toHaveTextContent("<7000>");
    await user.click(screen.getByRole("combobox", { name: "选择项目" }));
    await user.click(screen.getByRole("option", { name: "Other" }));
    expect(repository.listCandidates).not.toHaveBeenCalledWith("project-2");
    await user.click(screen.getByRole("button", { name: "继续编辑" }));
    expect(screen.getByRole("combobox", { name: "选择项目" })).toHaveTextContent("Demo");
    await user.click(screen.getByRole("combobox", { name: "选择项目" }));
    await user.click(screen.getByRole("option", { name: "Other" }));
    await user.click(screen.getByRole("button", { name: "放弃修改" }));
    await waitFor(() => expect(repository.listCandidates).toHaveBeenCalledWith("project-2"));
    expect(screen.queryByRole("region", { name: "本轮重载" })).not.toBeInTheDocument();
    const cleanUnload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(cleanUnload);
    expect(cleanUnload.defaultPrevented).toBe(false);
  });

  it("keeps an authoritative run deep link intact while initial device discovery is pending", async () => {
    let complete!: (value: DtsReloadRun) => void;
    const pending = new Promise<DtsReloadRun>((resolve) => { complete = resolve; });
    const repository = createRepository({ getRun: vi.fn(() => pending) });
    const detectTargets = vi.fn(async (protocol?: "hdc" | "adb") => !protocol || protocol === "hdc"
      ? [{ bridgeId: "bridge-1", targetRef: "device-serial-1", protocol: "hdc" as const }]
      : []);
    renderPage(repository, { initialRunId: "run-history", detectTargets });
    await screen.findAllByText("正在加载运行详情…");
    expect(detectTargets).not.toHaveBeenCalled();
    await act(async () => { complete(run({ id: "run-history", bridgeId: "bridge-1", targetRef: "device-serial-1", protocol: "hdc" })); await pending; });
    expect(await screen.findByRole("region", { name: "本次参数变更" })).toBeInTheDocument();
    expect(new URL(window.location.href).searchParams.get("runId")).toBe("run-history");
    await waitFor(() => expect(detectTargets).toHaveBeenCalled());
  });

  it.each(["沉淀为知识", "晋升为草稿"])("asks only once before %s navigates with an unchanged batch", async (actionLabel) => {
    const user = userEvent.setup({ delay: null });
    let leaveDecision: boolean | Promise<boolean> = false;
    const onNavigate = vi.fn(() => { leaveDecision = requestSettingsLeave(); });
    const repository = createRepository({ getRun: vi.fn(async () => run({ id: "run-verified", status: "verified" })) });
    const knowledgeRepository = { distillFromReloadRun: vi.fn(async () => ({ id: "kb-draft" })) } as unknown as KnowledgeRepository;
    renderPage(repository, {
      initialRunId: "run-verified", canPromoteToDrafts: true, onNavigate,
      knowledgeRepository,
      knowledgeCapability: { userId: "u-1", canView: true, canEdit: true, canManage: false }
    });
    await screen.findByRole("button", { name: actionLabel });
    await setWatchdogDebugValue(user);
    await user.click(screen.getByRole("button", { name: actionLabel }));
    await user.click(screen.getByRole("button", { name: "放弃修改" }));
    await waitFor(() => expect(onNavigate).toHaveBeenCalled());
    expect(leaveDecision).toBe(true);
    expect(screen.queryByRole("dialog", { name: "放弃未保存的修改？" })).not.toBeInTheDocument();
  });

  it.each([
    ["沉淀为知识", "edit"], ["晋升为草稿", "edit"],
    ["沉淀为知识", "project"], ["晋升为草稿", "project"]
  ] as const)("preserves a newer batch after pending %s when the user changes %s", async (actionLabel, change) => {
    const user = userEvent.setup({ delay: null });
    let complete!: () => void;
    const pending = new Promise<void>((resolve) => { complete = resolve; });
    const repository = createRepository({
      getRun: vi.fn(async () => run({ id: "run-verified", status: "verified" })),
      listCandidates: vi.fn(async (projectId) => ({ items: [candidate({ projectId })] })),
      promoteToDrafts: vi.fn(async () => {
        await pending;
        return { runId: "run-verified", status: "verified" as const, drafts: [], workbenchHref: "/parameters?project=project-1" };
      })
    });
    const knowledgeRepository = {
      distillFromReloadRun: vi.fn(async () => { await pending; return { id: "kb-draft" }; })
    } as unknown as KnowledgeRepository;
    let leaveDecision: boolean | Promise<boolean> = false;
    const onNavigate = vi.fn(() => { leaveDecision = requestSettingsLeave(); });
    renderPage(repository, {
      projects: [{ id: "project-1", name: "Demo" }, { id: "project-2", name: "Other" }],
      initialRunId: "run-verified", canPromoteToDrafts: true, onNavigate,
      knowledgeRepository,
      knowledgeCapability: { userId: "u-1", canView: true, canEdit: true, canManage: false }
    });
    await screen.findByRole("button", { name: actionLabel });
    await setWatchdogDebugValue(user);
    await user.click(screen.getByRole("button", { name: actionLabel }));
    await user.click(screen.getByRole("button", { name: "放弃修改" }));
    await waitFor(() => expect(actionLabel === "沉淀为知识" ? knowledgeRepository.distillFromReloadRun : repository.promoteToDrafts).toHaveBeenCalledTimes(1));
    if (change === "project") {
      await user.click(screen.getByRole("combobox", { name: "选择项目" }));
      await user.click(screen.getByRole("option", { name: "Other" }));
      await user.click(screen.getByRole("button", { name: "放弃修改" }));
      await waitFor(() => expect(repository.listCandidates).toHaveBeenCalledWith("project-2"));
    }
    const nextValue = change === "project" ? "<7000>" : "<7500>";
    await setWatchdogDebugValue(user, nextValue);
    await act(async () => { complete(); await pending; });
    await waitFor(() => expect(onNavigate).toHaveBeenCalledTimes(1));
    expect(leaveDecision).toBeInstanceOf(Promise);
    expect(screen.getByLabelText("Watchdog 值变更")).toHaveTextContent(nextValue);
    await user.click(within(await screen.findByRole("dialog", { name: "放弃未保存的修改？" })).getByRole("button", { name: "继续编辑" }));
    expect(await leaveDecision).toBe(false);
    expect(screen.getByLabelText("Watchdog 值变更")).toHaveTextContent(nextValue);
    expect(screen.getByRole("combobox", { name: "选择项目" })).toHaveTextContent(change === "project" ? "Other" : "Demo");
  });

  it.each(["success", "failure"])("discards an in-flight device detection %s when opening history", async (outcome) => {
    const user = userEvent.setup({ delay: null });
    let completeRun!: (value: DtsReloadRun) => void;
    const runPending = new Promise<DtsReloadRun>((resolve) => { completeRun = resolve; });
    let finishDetection!: (value: DtsReloadReachableTarget[]) => void;
    let failDetection!: (reason: Error) => void;
    const detectionPending = new Promise<DtsReloadReachableTarget[]>((resolve, reject) => { finishDetection = resolve; failDetection = reject; });
    const detectTargets = vi.fn((protocol?: "hdc" | "adb"): Promise<DtsReloadReachableTarget[]> => Promise.resolve(!protocol || protocol === "hdc"
      ? [{ bridgeId: "bridge-1", targetRef: "device-serial-1", protocol: "hdc" }]
      : [])).mockImplementationOnce(() => detectionPending);
    const repository = createRepository({
      listRuns: vi.fn(async () => ({ items: [{ ...run({ id: "history-late" }), deviceId: null, targetCount: 1, propertyKeys: ["watchdog_time"], integrityCheck: null }], nextCursor: null })),
      getRun: vi.fn(() => runPending)
    });
    renderPage(repository, { detectTargets });
    await waitFor(() => expect(detectTargets.mock.calls.map(([protocol]) => protocol)).toEqual([undefined]));
    await user.click(screen.getByText("运行历史", { exact: true }));
    await user.click(within(screen.getByLabelText("运行历史")).getByRole("button", { name: /预检通过/ }));
    await waitFor(() => expect(repository.getRun).toHaveBeenCalledWith("history-late"));
    await act(async () => {
      if (outcome === "success") finishDetection([{ bridgeId: "bridge-1", targetRef: "late-device" }]);
      else failDetection(new Error("过期检测失败"));
      await detectionPending.catch(() => undefined);
    });
    expect(screen.getAllByText("正在加载运行详情…").length).toBeGreaterThan(0);
    await act(async () => { completeRun(run({ id: "history-late", bridgeId: "bridge-1", targetRef: "device-serial-1", protocol: "hdc" })); await runPending; });
    expect(await screen.findByRole("region", { name: "本次参数变更" })).toBeInTheDocument();
    expect(new URL(window.location.href).searchParams.get("runId")).toBe("history-late");
    expect(screen.queryByText("过期检测失败")).not.toBeInTheDocument();
  });

  it("shows unknown residue with a retry instead of enabling restoration on stale data", async () => {
    const user = userEvent.setup({ delay: null });
    const getResidue = vi.fn().mockRejectedValue(new Error("查询失败"));
    renderPage(createRepository({ getResidue }));
    expect(await screen.findByText(/残留状态未知/)).toHaveTextContent("查询失败");
    expect(screen.queryByRole("button", { name: /恢复基线（补偿性重载）/ })).not.toBeInTheDocument();
    getResidue.mockResolvedValue(null);
    await user.click(screen.getByRole("button", { name: "重试查询残留" }));
    await waitFor(() => expect(screen.queryByText(/残留状态未知/)).not.toBeInTheDocument());
  });

  it("restores a selected module after candidates reload and clears it on reselect", async () => {
    const user = userEvent.setup({ delay: null });
    const repository = createRepository();
    const first = renderPage(repository);
    await screen.findByRole("button", { name: /编辑 Watchdog/ });
    const module = within(screen.getByRole("tree", { name: "业务模块树" })).getByRole("treeitem", { name: /charger/ });
    await user.click(module);
    expect(new URL(window.location.href).searchParams.get("moduleNode")).toBeTruthy();
    first.unmount();
    renderPage(repository);
    await screen.findByRole("button", { name: /编辑 Watchdog/ });
    const restored = within(screen.getByRole("tree", { name: "业务模块树" })).getByRole("treeitem", { name: /charger/ });
    expect(restored).toHaveAttribute("aria-selected", "true");
    await user.click(restored);
    expect(restored).toHaveAttribute("aria-selected", "false");
    expect(new URL(window.location.href).searchParams.has("moduleNode")).toBe(false);
  });

  it("explains an unreachable local Bridge with expandable details and a working retry", async () => {
    const user = userEvent.setup({ delay: null });
    vi.spyOn(bridgeLauncher, "connectLocalBridge").mockResolvedValue({ reachable: true, ok: true, accepted: true });
    vi.spyOn(bridgeLauncher, "pollLocalBridgeHealth").mockResolvedValue(null);
    vi.spyOn(bridgeLauncher, "probeLocalBridgeHealthDetailed")
      .mockResolvedValueOnce({ health: null, reachability: "offline", error: new TypeError("Failed to fetch") })
      .mockResolvedValueOnce({ health: null, reachability: "offline", error: new TypeError("Failed to fetch") })
      .mockResolvedValue({ health: null, reachability: "ok" });
    renderPage(createRepository(), { bridges: undefined, probeBridgeHealth: undefined });

    const connect = await screen.findByRole("button", { name: "连接本机" });
    await waitFor(() => expect(connect).toBeEnabled());
    await user.click(connect);

    const message = await screen.findByText("无法连接本地 Bridge，请确认本机 Bridge 已启动，然后刷新代理状态重试。");
    const alert = message.closest('[role="alert"]') as HTMLElement;
    const detail = within(alert).getByText("Failed to fetch");
    const disclosure = detail.closest("details") as HTMLDetailsElement;
    expect(disclosure.open).toBe(false);
    await user.click(within(alert).getByText("技术详情"));
    expect(disclosure.open).toBe(true);
    await user.click(within(alert).getByRole("button", { name: "刷新代理状态" }));
    await waitFor(() => expect(message).not.toBeInTheDocument());
    expect(screen.queryByText("Failed to fetch")).not.toBeInTheDocument();
  });

  it("does not query the default project while opening a run deep link", async () => {
    let resolveRun: ((value: DtsReloadRun) => void) | undefined;
    const getRun = vi.fn(
      () =>
        new Promise<DtsReloadRun>((resolve) => {
          resolveRun = resolve;
        })
    );
    const repository = createRepository({ getRun });

    const view = renderPage(repository, { initialRunId: "run-history", projects: [], initialProjectId: "" });

    await waitFor(() => expect(getRun).toHaveBeenCalledWith("run-history"));
    view.rerender(<DtsReloadPage projects={[{ id: "project-2", name: "Late default" }]} initialProjectId="project-2" repository={repository} canStartRun initialRunId="run-history" moduleRegistryRepository={null} />);
    expect(repository.listCandidates).not.toHaveBeenCalled();
    expect(repository.listRuns).not.toHaveBeenCalled();

    resolveRun?.(run({ id: "run-history", projectId: "project-1" }));
    await waitFor(() => expect(repository.listCandidates).toHaveBeenCalledWith("project-1"));
    await waitFor(() =>
      expect(repository.listRuns).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: "project-1" })
      )
    );
  });

  it.each([
    { otherCount: 0, revokeOther: false, revokeFails: false },
    { otherCount: 1, revokeOther: false, revokeFails: false },
    { otherCount: 1, revokeOther: true, revokeFails: false },
    { otherCount: 0, revokeOther: false, revokeFails: true }
  ])("handles bridge revoke and re-pair without restarting the page: %j", async ({ otherCount, revokeOther, revokeFails }) => {
    const user = userEvent.setup({ delay: null });
    const currentBridge: bridgeClient.DeviceBridgeRecord = {
      id: "bridge-old", machineLabel: "Lab PC", platform: "windows", arch: "amd64",
      clientVersion: "0.1.0", capabilities: {}, createdAt: "2026-09-15T00:00:00Z",
      lastSeenAt: "2026-09-15T00:00:00Z", revokedAt: null
    };
    const otherBridges = otherCount ? [{ ...currentBridge, id: "bridge-other", machineLabel: "Other PC" }] : [];
    let activeBridges = [currentBridge, ...otherBridges];
    let health: bridgeClient.LocalBridgeHealthState = {
      ok: true, paired: true, connected: true, bridgeId: currentBridge.id,
      updatedAt: "2026-09-15T00:00:00Z", tools: { adb: { available: true }, hdc: { available: true } }
    };
    vi.spyOn(bridgeClient, "listMyBridges").mockImplementation(async () => activeBridges);
    vi.spyOn(bridgeLauncher, "probeLocalBridgeHealthDetailed").mockImplementation(async () => ({ health, reachability: "ok" }));
    vi.spyOn(bridgeClient, "revokeBridge").mockImplementation(async (id) => {
      if (revokeFails) throw new Error("撤销失败");
      const revoked = activeBridges.find((bridge) => bridge.id === id)!;
      activeBridges = activeBridges.filter((bridge) => bridge.id !== id);
      return { ...revoked, revokedAt: "2026-09-15T00:01:00Z" };
    });
    const connect = vi.spyOn(bridgeLauncher, "connectLocalBridge").mockImplementation(async () => {
      const replacement = { ...currentBridge, id: "bridge-new" };
      activeBridges = [replacement, ...otherBridges];
      health = { ...health, bridgeId: replacement.id, updatedAt: "2026-09-15T00:02:00Z" };
      return { reachable: true, ok: true };
    });
    const poll = vi.spyOn(bridgeLauncher, "pollLocalBridgeHealth").mockImplementation(async () => health);
    const detectTargets = vi.fn(async (protocol?: "hdc" | "adb", bridgeId?: string) => !protocol || protocol === "hdc" ? [
      { targetRef: "HDC-LAB", label: "Lab device", bridgeId, protocol: "hdc" as const }
    ] : []);
    renderPageWithTopBar(createRepository(), { bridges: undefined, probeBridgeHealth: undefined, detectTargets });
    await waitFor(() => expect(detectTargets).toHaveBeenCalledWith(undefined, "bridge-old"));
    await user.click(screen.getByText("管理设备代理"));
    const currentRow = screen.getByDisplayValue(revokeOther ? "Other PC" : "Lab PC").closest("li")!;
    await user.click(within(currentRow).getByRole("button", { name: "撤销" }));
    await user.click(within(await screen.findByRole("dialog", { name: "撤销设备代理" })).getByRole("button", { name: "撤销" }));
    await screen.findByText(revokeFails ? "撤销失败" : "已撤销");
    await user.click(screen.getByRole("button", { name: "关闭设备代理管理" }));
    if (revokeOther || revokeFails) {
      expect(screen.queryByRole("button", { name: "连接本机" })).not.toBeInTheDocument();
      detectTargets.mockClear();
      await user.click(screen.getByRole("button", { name: "重新检测" }));
      expect(detectTargets).toHaveBeenCalledWith(undefined, "bridge-old");
      expect(detectTargets).not.toHaveBeenCalledWith("adb", "bridge-old");
      expect(connect).not.toHaveBeenCalled();
      return;
    }
    detectTargets.mockClear();
    const repairButton = await screen.findByRole("button", { name: "连接本机" });
    expect(screen.queryByRole("button", { name: "重新检测设备" })).not.toBeInTheDocument();
    expect(detectTargets).not.toHaveBeenCalled();
    await waitFor(() => expect(repairButton).toBeEnabled());
    await user.click(repairButton);
    expect(connect).toHaveBeenCalledWith(expect.objectContaining({ code: "123456" }));
    expect(poll).toHaveBeenCalledWith(expect.objectContaining({ excludeBridgeId: "bridge-old" }));
    await waitFor(() => expect(detectTargets).toHaveBeenCalledWith(undefined, "bridge-new"));
    expect(await screen.findByText("已连接 · Lab PC")).toBeInTheDocument();
    expect(screen.queryByText("本地 Device Bridge 未连接，请先连接本机后重新检测。")).not.toBeInTheDocument();
  });

  it("rebinds a local bridge owned by another account without reporting pairing expiry", async () => {
    const user = userEvent.setup({ delay: null });
    let activeBridges: bridgeClient.DeviceBridgeRecord[] = [];
    let health: bridgeClient.LocalBridgeHealthState = {
      ok: true,
      paired: true,
      connected: true,
      bridgeId: "br-A",
      updatedAt: "2026-09-16T00:00:00Z",
      tools: { adb: { available: true }, hdc: { available: true } }
    };
    vi.spyOn(bridgeClient, "listMyBridges").mockImplementation(async () => activeBridges);
    vi.spyOn(bridgeLauncher, "probeLocalBridgeHealthDetailed").mockImplementation(async () => ({
      health,
      reachability: "ok"
    }));
    const connect = vi.spyOn(bridgeLauncher, "connectLocalBridge").mockImplementation(async () => {
      activeBridges = [
        {
          id: "br-B",
          machineLabel: "本机",
          platform: "darwin",
          arch: "arm64",
          clientVersion: "0.1.1",
          capabilities: {},
          createdAt: "2026-09-16T00:01:00Z",
          lastSeenAt: "2026-09-16T00:01:00Z",
          revokedAt: null
        }
      ];
      health = { ...health, bridgeId: "br-B", updatedAt: "2026-09-16T00:01:00Z" };
      return { reachable: true, ok: true, accepted: true };
    });
    const poll = vi.spyOn(bridgeLauncher, "pollLocalBridgeHealth").mockImplementation(async () => health);
    const detectTargets = vi.fn(async (protocol?: "hdc" | "adb", bridgeId?: string) => !protocol || protocol === "hdc" ? [
      { targetRef: "HDC-LAB", label: "Lab device", bridgeId, protocol: "hdc" as const }
    ] : []);
    renderPageWithTopBar(createRepository(), { bridges: undefined, probeBridgeHealth: undefined, detectTargets });
    const repairButton = await screen.findByRole("button", { name: "连接本机" });
    expect(screen.getByText(/其他账号/)).toBeInTheDocument();
    expect(screen.queryByText(/配对已失效/)).not.toBeInTheDocument();
    await waitFor(() => expect(repairButton).toBeEnabled());
    await user.click(repairButton);
    expect(connect).toHaveBeenCalledWith(expect.objectContaining({ code: "123456" }));
    expect(poll).toHaveBeenCalledWith(expect.objectContaining({ excludeBridgeId: "br-A" }));
    await waitFor(() => expect(detectTargets).toHaveBeenCalledWith(undefined, "br-B"));
    expect(screen.queryByText(/配对已失效/)).not.toBeInTheDocument();
  });

  it("requires committer role for the page", () => {
    expect(getRequiredRoleForPage("dts-reload")).toBe("hardware-committer");
  });

  it("does not render device-unavailable copy as a detect banner", async () => {
    const detectTargets = vi.fn().mockRejectedValue(new Error(DEVICE_UNAVAILABLE_MESSAGE));
    renderPage(createRepository(), {
      bridges: [{ id: "bridge-1", machineLabel: "Lab Mac", lastSeenAt: new Date().toISOString() }],
      probeBridgeHealth: async () => ({ connected: true, bridgeId: "bridge-1" }),
      detectTargets
    });
    await waitFor(() => expect(detectTargets).toHaveBeenCalled());
    expect(screen.queryByText(DEVICE_UNAVAILABLE_MESSAGE)).not.toBeInTheDocument();
  });

  it("does not render the device-unavailable API copy as a page-level danger banner", async () => {
    const listCandidates = vi.fn().mockRejectedValue(new Error(DEVICE_UNAVAILABLE_MESSAGE));
    renderPage(
      createRepository({
        listCandidates
      })
    );

    await waitFor(() => expect(listCandidates).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText("加载中…")).not.toBeInTheDocument());
    expect(screen.queryByText(DEVICE_UNAVAILABLE_MESSAGE)).not.toBeInTheDocument();
  });

  it("keeps other page-level run-session errors visible", async () => {
    const genericMessage = "参数候选加载失败，请稍后重试。";
    renderPage(
      createRepository({
        listCandidates: vi.fn().mockRejectedValue(new Error(genericMessage))
      })
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(genericMessage);
  });

  it("exposes workbench landmarks without asking users to choose a protocol", async () => {
    const repository = createRepository();
    renderPage(repository);
    expect(await screen.findByRole("region", { name: "可调试参数" })).toBeInTheDocument();
    expect(screen.queryByRole("tablist", { name: "连接协议" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tabpanel")).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "本地设备连接" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "部署目标" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "模块导航" })).toBeInTheDocument();
    expect(screen.getByRole("tree", { name: "业务模块树" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: /模块/ })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "操作" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "筛选模块" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /编辑 Watchdog/ })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "本轮重载" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /启动预检/ })).toBeDisabled();
    expect(screen.queryByLabelText("DTS 重载启动操作栏")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "已选调试值" })).not.toBeInTheDocument();
    const history = screen.getByLabelText("运行历史");
    expect(history.tagName.toLowerCase()).toBe("details");
    expect(history).not.toHaveAttribute("open");
  });

  it("puts the collapsible reload tray before candidates and remembers module navigation collapse", async () => {
    const repository = createRepository();
    const first = renderPage(repository);
    await screen.findByRole("button", { name: /编辑 Watchdog/ });
    const task = screen.getByRole("region", { name: "DTS 重载任务" });
    const table = within(task).getByRole("table", { name: "可调试参数" });
    expect(task).not.toContainElement(screen.getByRole("region", { name: "本地设备连接" }));
    const toolbar = screen.getByRole("group", { name: "工作台操作" });
    expect(within(toolbar).getByRole("combobox", { name: "选择项目" })).toBeInTheDocument();
    expect(within(toolbar).getByRole("button", { name: "启动预检（0）" })).toBeDisabled();
    fireEvent.click(within(table).getByRole("checkbox", { name: "选择 Watchdog" }));
    const tray = await screen.findByRole("region", { name: "本轮重载" });
    expect(task).toContainElement(tray);
    expect(tray.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(toolbar).getByRole("button", { name: /启动预检/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "收起模块导航" }));
    expect(screen.queryByRole("tree", { name: "业务模块树" })).not.toBeInTheDocument();
    expect(table).toBeVisible();
    expect(tray).toBeVisible();

    first.unmount();
    renderPage(repository);
    expect(screen.getByRole("button", { name: "展开模块导航" })).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(screen.getByRole("button", { name: "展开模块导航" }));
    expect(await screen.findByRole("tree", { name: "业务模块树" })).toBeVisible();
  });

  it("publishes device connection status and redetection to the topbar", async () => {
    const user = userEvent.setup({ delay: null });
    const detectTargets = vi.fn(async () => []);
    renderPageWithTopBar(createRepository(), { detectTargets });

    const topbarActions = document.querySelector(".topbar-page-actions") as HTMLElement;
    await waitFor(() => expect(topbarActions).toHaveTextContent("未连接设备"));

    detectTargets.mockClear();
    await user.click(within(topbarActions).getByRole("button", { name: "重新检测" }));
    await waitFor(() => expect(detectTargets).toHaveBeenCalledWith(undefined, "bridge-1"));

    expect(detectTargets).not.toHaveBeenCalledWith("adb", "bridge-1");
    expect(screen.queryByRole("tablist", { name: "连接协议" })).not.toBeInTheDocument();
  });

  it("passes the health-confirmed HDC bridge to detection and displays the returned target", async () => {
    const detectTargets = vi.fn(async (protocol?: "hdc" | "adb", bridgeId?: string) => !protocol || protocol === "hdc" ? [
      {
        targetRef: "HDC-SERIAL-001",
        protocol: "hdc" as const,
        label: `Lab Mac · HDC-SERIAL-001`,
        bridgeId
      }
    ] : []);
    renderPageWithTopBar(createRepository(), { detectTargets });

    const topbarActions = document.querySelector(".topbar-page-actions") as HTMLElement;
    await waitFor(() => expect(detectTargets).toHaveBeenCalledWith(undefined, "bridge-1"));
    await waitFor(() => expect(topbarActions).toHaveTextContent("已连接：Lab Mac · HDC-SERIAL-001"));
  });

  it("does not send a stale bridge id while offline and explains how to recover", async () => {
    const user = userEvent.setup({ delay: null });
    const detectTargets = vi.fn(async () => []);
    renderPageWithTopBar(createRepository(), {
      detectTargets,
      probeBridgeHealth: async () => ({ connected: false, bridgeId: undefined }),
      initialTargetRef: "STALE-HDC-TARGET"
    });

    const topbarActions = document.querySelector(".topbar-page-actions") as HTMLElement;
    await waitFor(() => expect(topbarActions).toHaveTextContent("未连接设备"));
    expect(detectTargets).not.toHaveBeenCalled();

    await user.click(within(topbarActions).getByRole("button", { name: "重新检测" }));

    expect(detectTargets).not.toHaveBeenCalled();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "本地 Device Bridge 未连接，请先连接本机后重新检测。"
    );
  });

  it("detects both transports after connecting without reporting an empty Bridge offline", async () => {
    let connected = false;
    let finishRefresh!: () => void;
    const refreshPending = new Promise<void>((resolve) => { finishRefresh = resolve; });
    const health = () => ({ ok: true as const, paired: true, connected, bridgeId: "bridge-1", updatedAt: "2026-10-19T00:00:00Z" });
    vi.spyOn(bridgeLauncher, "launchBridgeSchemeForConnect").mockImplementation(() => undefined);
    vi.spyOn(bridgeLauncher, "connectLocalBridge").mockImplementation(async () => {
      connected = true;
      return { reachable: true, ok: true };
    });
    vi.spyOn(bridgeLauncher, "pollLocalBridgeHealth").mockImplementation(async () => health());
    const detectTargets = vi.fn(async () => []);
    renderPageWithTopBar(createRepository(), {
      detectTargets,
      bridges: undefined,
      listBridges: async () => {
        if (connected) await refreshPending;
        return testBridges;
      },
      probeBridgeHealth: async () => health()
    });
    const connect = await screen.findByRole("button", { name: "连接本机" });
    await waitFor(() => expect(connect).toBeEnabled());
    fireEvent.click(connect);
    await waitFor(() => expect(detectTargets).toHaveBeenCalledWith(undefined, "bridge-1"));
    expect(detectTargets).not.toHaveBeenCalledWith("adb", "bridge-1");
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("未检测到设备，请检查 USB 连接与调试授权后重新检测。"));
    await act(async () => { finishRefresh(); });
    await waitFor(() => expect(bridgeLauncher.pollLocalBridgeHealth).toHaveBeenCalled());
    expect(screen.queryByText("本地 Device Bridge 未连接，请先连接本机后重新检测。")).not.toBeInTheDocument();
  });

  it("shows a bounded empty-target error instead of silently clearing the page", async () => {
    const detectTargets = vi.fn(async () => []);
    renderPage(createRepository(), { detectTargets, initialTargetRef: "STALE-HDC-TARGET" });

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "未检测到设备，请检查 USB 连接与调试授权后重新检测。"
    );
    expect(screen.queryByText("STALE-HDC-TARGET")).not.toBeInTheDocument();
  });

  it("keeps non-optional detection failures visible with their request id", async () => {
    const detectTargets = vi.fn(async () => {
      throw new WiseEffApiError("FORBIDDEN", "Device access denied.", {}, "req-protocol-1");
    });
    renderPage(createRepository(), { detectTargets });

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "当前角色没有执行该操作的权限。（请求编号 req-prot）"
    );
  });

  it("clears the previous target while redetecting a replacement device", async () => {
    const user = userEvent.setup({ delay: null });
    let resolveAdb: ((targets: DtsReloadReachableTarget[]) => void) | undefined;
    let redetecting = false;
    const detectTargets = vi.fn((_requestedProtocol?: "hdc" | "adb", _bridgeId?: string) => {
      if (!redetecting) {
        return Promise.resolve([
          { targetRef: "HDC-TARGET", label: "HDC target", bridgeId: "bridge-1", protocol: "hdc" as const }
        ]);
      }
      return new Promise<DtsReloadReachableTarget[]>((resolve) => {
        resolveAdb = resolve;
      });
    });
    renderPageWithTopBar(createRepository(), { detectTargets });

    const topbarActions = document.querySelector(".topbar-page-actions") as HTMLElement;
    await waitFor(() => expect(topbarActions).toHaveTextContent("已连接：HDC target"));

    redetecting = true;
    await user.click(within(topbarActions).getByRole("button", { name: "重新检测" }));
    await waitFor(() => expect(detectTargets.mock.calls.map(([protocol]) => protocol)).toEqual([undefined, undefined]));

    expect(topbarActions).not.toHaveTextContent("HDC target");
    expect(screen.queryByText("HDC-TARGET")).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "模块导航" })).toBeInTheDocument();
    expect(screen.queryByRole("tablist", { name: "连接协议" })).not.toBeInTheDocument();

    await act(async () => { resolveAdb?.([{ targetRef: "ADB-TARGET", label: "Replacement device", bridgeId: "bridge-1", protocol: "adb" }]); });
    await waitFor(() => expect(topbarActions).toHaveTextContent("已连接：Replacement device"));
    expect(topbarActions).not.toHaveTextContent("HDC target");
  });

  it("ignores a detection response that resolves after the bridge disconnects", async () => {
    let resolveFirstDetection: ((targets: DtsReloadReachableTarget[]) => void) | undefined;
    const detectTargets = vi.fn((_protocol?: "hdc" | "adb", _bridgeId?: string) => {
      if (detectTargets.mock.calls.length === 1) {
        return new Promise<DtsReloadReachableTarget[]>((resolve) => {
          resolveFirstDetection = resolve;
        });
      }
      return Promise.resolve([]);
    });
    let probeBridgeHealth: (() => Promise<{ connected: boolean; bridgeId?: string } | null>) = async () => ({
      connected: true,
      bridgeId: "bridge-1"
    });
    const initialPageProps: ComponentProps<typeof DtsReloadPage> = {
      projects: [{ id: "project-1", name: "Demo" }],
      repository: createRepository(),
      canStartRun: true,
      bridges: [{ id: "bridge-1", machineLabel: "Lab Mac" }],
      probeBridgeHealth,
      initialTargetRef: "",
      moduleRegistryRepository: null,
      detectTargets
    };
    const { rerender } = render(<DtsReloadTopBarHarness pageProps={initialPageProps} />);
    const topbarActions = document.querySelector(".topbar-page-actions") as HTMLElement;

    await waitFor(() => expect(detectTargets).toHaveBeenCalledWith(undefined, "bridge-1"));

    probeBridgeHealth = async () => ({ connected: false, bridgeId: undefined });
    rerender(
      <DtsReloadTopBarHarness
        pageProps={{ ...initialPageProps, probeBridgeHealth }}
      />
    );
    await waitFor(() => expect(topbarActions).toHaveTextContent("未连接设备"));

    resolveFirstDetection?.([
      { targetRef: "STALE-HDC-TARGET", label: "Stale HDC target", bridgeId: "bridge-1" }
    ]);
    await waitFor(() => expect(topbarActions).not.toHaveTextContent("Stale HDC target"));

    probeBridgeHealth = async () => ({ connected: true, bridgeId: "bridge-1" });
    rerender(
      <DtsReloadTopBarHarness
        pageProps={{ ...initialPageProps, probeBridgeHealth }}
      />
    );
    await waitFor(() => expect(detectTargets.mock.calls.map(([protocol]) => protocol)).toEqual([undefined, undefined]));
    expect(topbarActions).not.toHaveTextContent("Stale HDC target");
  });

  it("reruns against a replacement bridge and removes the previous target", async () => {
    const detectTargets = vi.fn(async (protocol?: "hdc" | "adb", bridgeId?: string) => !protocol || protocol === "hdc" ? [
      {
        targetRef: `${bridgeId}-HDC-TARGET`,
        protocol: "hdc" as const,
        label: `Target from ${bridgeId}`,
        bridgeId
      }
    ] : []);
    let probeBridgeHealth: (() => Promise<{ connected: boolean; bridgeId?: string } | null>) = async () => ({
      connected: true,
      bridgeId: "bridge-1"
    });
    const initialPageProps: ComponentProps<typeof DtsReloadPage> = {
      projects: [{ id: "project-1", name: "Demo" }],
      repository: createRepository(),
      canStartRun: true,
      bridges: [{ id: "bridge-1", machineLabel: "Lab Mac" }],
      probeBridgeHealth,
      initialTargetRef: "",
      moduleRegistryRepository: null,
      detectTargets
    };
    const { rerender } = render(
      <DtsReloadTopBarHarness pageProps={initialPageProps} />
    );

    const topbarActions = document.querySelector(".topbar-page-actions") as HTMLElement;
    await waitFor(() => expect(topbarActions).toHaveTextContent("已连接：Target from bridge-1"));

    probeBridgeHealth = async () => ({ connected: true, bridgeId: "bridge-2" });
    rerender(
      <DtsReloadTopBarHarness
        pageProps={{
          ...initialPageProps,
          bridges: [
            { id: "bridge-1", machineLabel: "Lab Mac" },
            { id: "bridge-2", machineLabel: "Windows Lab" }
          ],
          probeBridgeHealth
        }}
      />
    );

    await waitFor(() => expect(detectTargets).toHaveBeenCalledWith(undefined, "bridge-2"));
    expect(detectTargets).not.toHaveBeenCalledWith("adb", "bridge-2");
    await waitFor(() => expect(topbarActions).toHaveTextContent("已连接：Target from bridge-2"));
    expect(topbarActions).not.toHaveTextContent("bridge-1");
  });

  it("preserves string-list rows and alignment across the editor, preview and batch", async () => {
    const user = userEvent.setup({ delay: null });
    const source = '"0", "5",  "2",   "0x2240",\r\n\t\t"1", "5",  "3",   "0x1025"';
    const baseline = source.replace("\r\n\t\t", "\n");
    const item = candidate({
      propertyKey: "fod_status_new", displayName: "异物检测状态", baselineValue: source,
      resolvedValueShape: { kind: "string-list" }, valueShapeKind: "string-list", constraints: {}, unit: null
    });
    const repository = createRepository({ listCandidates: vi.fn(async () => ({ items: [item] })) });
    renderPage(repository);
    await user.click(await screen.findByRole("button", { name: "编辑 异物检测状态" }));
    const dialog = within(screen.getByRole("dialog", { name: "异物检测状态" }));
    const input = dialog.getByRole("textbox", { name: "异物检测状态 调试值" });
    expect(input).toHaveValue(baseline);
    for (const name of ["库基线", "语法参照"]) {
      expect(dialog.getByRole("region", { name }).textContent).toBe(baseline);
    }
    expect(dialog.getByRole("list", { name: "值未改变" }).textContent).toBe(baseline);
    const add = dialog.getByRole("button", { name: "加入本轮重载" });
    fireEvent.change(input, { target: { value: baseline.replace(/,\s*/g, ", ") } });
    expect(add).toBeDisabled();
    expect(dialog.getByText("取值未变")).toBeVisible();
    expect(dialog.getByRole("list", { name: "值未改变" }).textContent).toBe(baseline);
    const changed = baseline.replace("0x1025", "0x1026");
    fireEvent.change(input, { target: { value: changed } });
    expect(add).toBeEnabled();
    await user.click(add);
    expect(screen.getByLabelText("异物检测状态 值变更").textContent).toContain(changed.split("\n")[1]);
    await user.click(screen.getByRole("button", { name: "编辑本轮 异物检测状态" }));
    expect(screen.getByLabelText("异物检测状态 调试值")).toHaveValue(changed);
    expect(repository.startRun).not.toHaveBeenCalled();
  });

  it("uses the project parameter inspector to edit a candidate into the reload batch", async () => {
    const user = userEvent.setup({ delay: null });
    const repository = createRepository();
    renderPage(repository);

    await user.click(await screen.findByRole("button", { name: /编辑 Watchdog/ }));
    const dialog = await screen.findByRole("dialog", { name: "Watchdog" });
    expect(dialog).toHaveClass("parameter-inspector");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(within(dialog).queryByLabelText("修改原因")).not.toBeInTheDocument();
    expect(within(dialog).getByRole("heading", { name: "参数含义" })).toBeInTheDocument();
    expect(within(dialog).getByText("Watchdog timeout for charger safety.")).toBeInTheDocument();
    expect(within(dialog).queryByText("暂无上次重载记录。")).not.toBeInTheDocument();
    expect(within(dialog).getByLabelText("Watchdog 调试值")).toHaveValue("<6000>");
    expect(within(dialog).getByRole("button", { name: "加入本轮重载" })).toBeDisabled();

    const valueInput = within(dialog).getByLabelText("Watchdog 调试值");
    await user.clear(valueInput);
    expect(within(dialog).getByRole("button", { name: "加入本轮重载" })).toBeDisabled();
    await user.paste("<7000>");
    await user.click(within(dialog).getByRole("tab", { name: "技术信息" }));
    expect(within(dialog).getByText("/amba/i2c@1/dev@6E")).toBeVisible();
    await user.click(within(dialog).getByRole("tab", { name: "参数调试" }));
    expect(valueInput).toHaveValue("<7000>");
    expect(within(dialog).getByRole("button", { name: "加入本轮重载" })).toBeEnabled();
    await user.click(within(dialog).getByRole("button", { name: "加入本轮重载" }));

    expect(screen.queryByRole("dialog", { name: "Watchdog" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "本轮重载" })).toBeInTheDocument();
    expect(screen.getByLabelText("Watchdog 值变更")).toHaveTextContent("<7000>");
  });

  it("keeps the reload batch empty until the user selects a candidate", async () => {
    renderPage(createRepository());
    expect(await screen.findByRole("button", { name: /编辑 Watchdog/ })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "本轮重载" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /启动预检/ })).toBeDisabled();
  });

  it("asks before discarding an editor draft and only adds confirmed values to the batch", async () => {
    const user = userEvent.setup({ delay: null });
    renderPage(createRepository());
    await user.click(await screen.findByRole("button", { name: "编辑 Watchdog" }));
    const dialog = await screen.findByRole("dialog", { name: "Watchdog" });
    const input = within(dialog).getByLabelText("Watchdog 调试值");
    await user.clear(input);
    await user.paste("<7100>");
    await user.keyboard("{Escape}");
    expect(await screen.findByRole("dialog", { name: "放弃未保存的修改？" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "放弃未保存的修改？" })).not.toBeInTheDocument();
    expect(dialog).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "关闭参数编辑" }));
    const confirm = await screen.findByRole("dialog", { name: "放弃未保存的修改？" });
    await user.click(within(confirm).getByRole("button", { name: "继续编辑" }));
    expect(input).toHaveValue("<7100>");
    expect(screen.queryByRole("region", { name: "本轮重载" })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    await user.click(within(screen.getByRole("dialog", { name: "放弃未保存的修改？" })).getByRole("button", { name: "放弃修改" }));
    expect(screen.queryByRole("dialog", { name: "Watchdog" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "编辑 Watchdog" }));
    expect(within(screen.getByRole("dialog", { name: "Watchdog" })).getByLabelText("Watchdog 调试值")).toHaveValue("<6000>");
  });

  it("protects unsaved values when switching candidates or projects from behind the dialog", async () => {
    const user = userEvent.setup({ delay: null });
    const repository = createRepository({
      listCandidates: vi.fn(async () => ({ items: [candidate(), candidate({ bindingId: "binding-2", displayName: "Second parameter" })] }))
    });
    renderPage(repository, { projects: [{ id: "project-1", name: "Demo" }, { id: "project-2", name: "Second project" }] });
    await user.click(await screen.findByRole("button", { name: "编辑 Watchdog" }));
    const input = within(screen.getByRole("dialog", { name: "Watchdog" })).getByLabelText("Watchdog 调试值");
    await user.clear(input);
    await user.paste("<7200>");
    await user.click(screen.getByRole("button", { name: "编辑 Second parameter" }));
    await user.click(within(await screen.findByRole("dialog", { name: "放弃未保存的修改？" })).getByRole("button", { name: "继续编辑" }));
    expect(input).toHaveValue("<7200>");
    expect(screen.queryByRole("dialog", { name: "Second parameter" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "编辑 Second parameter" }));
    await user.click(within(screen.getByRole("dialog", { name: "放弃未保存的修改？" })).getByRole("button", { name: "放弃修改" }));
    const secondInput = within(await screen.findByRole("dialog", { name: "Second parameter" })).getByLabelText("Second parameter 调试值");
    await user.clear(secondInput);
    await user.paste("<7300>");
    await user.click(screen.getByRole("combobox", { name: "选择项目" }));
    await user.click(await screen.findByRole("option", { name: "Second project" }));
    const confirm = await screen.findByRole("dialog", { name: "放弃未保存的修改？" });
    expect(repository.listCandidates).not.toHaveBeenCalledWith("project-2");
    await user.click(within(confirm).getByRole("button", { name: "继续编辑" }));
    expect(secondInput).toHaveValue("<7300>");
    expect(screen.getByRole("combobox", { name: "选择项目" })).toHaveAttribute("data-value", "project-1");
    await user.click(screen.getByRole("combobox", { name: "选择项目" }));
    await user.click(await screen.findByRole("option", { name: "Second project" }));
    await user.click(within(screen.getByRole("dialog", { name: "放弃未保存的修改？" })).getByRole("button", { name: "放弃修改" }));
    await waitFor(() => expect(repository.listCandidates).toHaveBeenCalledWith("project-2"));
    expect(screen.queryByRole("dialog", { name: "Second parameter" })).not.toBeInTheDocument();
  });

  it("edits the reload batch in a workbench-style tray with remove and reset actions", async () => {
    const user = userEvent.setup({ delay: null });
    const repository = createRepository({
      listCandidates: vi.fn(async () => ({
        items: [
          candidate(),
          candidate({
            bindingId: "binding-2",
            propertyKey: "compatible",
            displayName: "Compatible",
            module: "uart",
            nodePath: "/amba/uart@2",
            baselineValue: '"sc8562"',
            valueShapeKind: "string-list",
            resolvedValueShape: { kind: "string-list" },
            constraints: {}
          })
        ]
      }))
    });
    renderPage(repository);

    await user.click(await screen.findByRole("checkbox", { name: "选择 Watchdog" }));
    expect(await screen.findByRole("region", { name: "本轮重载" })).toBeInTheDocument();
    expect(screen.getByText("本轮重载 · 1 项")).toBeInTheDocument();
    expect(screen.getByText("本轮重载 · 1 项").closest("summary")).toHaveTextContent("修改调试值后启动预检");
    const watchdogDiff = screen.getByLabelText("Watchdog 值变更");
    expect(watchdogDiff).toHaveTextContent("<6000>");
    expect(watchdogDiff.querySelector("[data-kind='remove']")).toBeNull();
    expect(watchdogDiff.querySelector("[data-kind='add']")).toBeNull();

    await user.click(screen.getByRole("checkbox", { name: "选择 Compatible" }));
    expect(screen.getByText("本轮重载 · 2 项")).toBeInTheDocument();

    await setDebugValueInTray(user, "Compatible 调试值", '"debug"');
    expect(screen.getByText("本轮重载 · 2 项").closest("summary")).toHaveTextContent("核对调试值后启动预检");
    const compatibleDiff = screen.getByLabelText("Compatible 值变更");
    expect(compatibleDiff.querySelector(".submission-preview-diff--scalar")).toHaveAttribute("data-kind", "changed");
    expect(compatibleDiff.querySelector(".submission-preview-diff-row[data-kind='remove'] code")).toHaveTextContent('"sc8562"');
    expect(compatibleDiff.querySelector(".submission-preview-diff-row[data-kind='add'] code")).toHaveTextContent('"debug"');

    await user.click(screen.getByRole("button", { name: "重置为基线" }));
    await user.click(screen.getByRole("button", { name: "放弃修改" }));
    expect(screen.getByLabelText("Compatible 值变更")).toHaveTextContent('"sc8562"');

    await user.click(screen.getByRole("button", { name: "移出本轮重载 Compatible" }));
    expect(screen.getByText("本轮重载 · 1 项")).toBeInTheDocument();
    expect(screen.queryByLabelText("Compatible 调试值")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "清空本轮" }));
    expect(screen.queryByRole("region", { name: "本轮重载" })).not.toBeInTheDocument();
  });

  it("restores focus after removing the last batch item and clearing the tray", async () => {
    const user = userEvent.setup({ delay: null });
    renderPage(createRepository());
    const checkbox = await screen.findByRole("checkbox", { name: "选择 Watchdog" });
    await user.click(checkbox);
    await user.click(await screen.findByRole("button", { name: "移出本轮重载 Watchdog" }));
    await waitFor(() => expect(checkbox).toHaveFocus());
    expect(screen.queryByRole("region", { name: "本轮重载" })).not.toBeInTheDocument();
    await user.click(checkbox);
    await user.click(await screen.findByRole("button", { name: "清空本轮" }));
    await waitFor(() => expect(screen.getByRole("searchbox", { name: "按名称搜索参数" })).toHaveFocus());
    expect(screen.queryByRole("region", { name: "本轮重载" })).not.toBeInTheDocument();
  });

  it("restores focus to the latest candidate trigger after switching dialogs", async () => {
    const user = userEvent.setup({ delay: null });
    renderPage(createRepository({
      listCandidates: vi.fn(async () => ({ items: [candidate(), candidate({ bindingId: "binding-2", displayName: "Second parameter" })] }))
    }));
    await user.click(await screen.findByRole("button", { name: "编辑 Watchdog" }));
    const nextTrigger = screen.getByRole("button", { name: "编辑 Second parameter" });
    await user.click(nextTrigger);
    const dialog = await screen.findByRole("dialog", { name: "Second parameter" });
    await user.click(within(dialog).getByRole("button", { name: "关闭参数编辑" }));
    await waitFor(() => expect(nextTrigger).toHaveFocus());
  });

  it("hides a blocked binding from the table and the module tree even with a stale client response", async () => {
    const repository = createRepository({
      listCandidates: vi.fn(async () => ({
        items: [candidate(), candidate({
          bindingId: "blocked", module: "启动配置", displayName: "Boot-only",
          debuggable: false, blockReason: "definition-does-not-support-reload"
        })]
      }))
    });
    renderPage(repository);
    expect(await screen.findByRole("checkbox", { name: "选择 Watchdog" })).toBeInTheDocument();
    expect(screen.queryByText("Boot-only")).not.toBeInTheDocument();
    expect(screen.queryByText("启动配置")).not.toBeInTheDocument();
    expect(screen.getByText("显示 1 / 1 项")).toBeInTheDocument();
  });

  it("rechecks eligibility on return and discards an open editor value authored for an older pin", async () => {
    const pinned = (revision: string) => candidate({ protectedReferencePin: {
      kind: "canonical-pin", bindingId: "binding-1", definitionRevisionId: revision
    } });
    const listCandidates = vi.fn().mockResolvedValueOnce({ items: [pinned("one")] })
      .mockResolvedValueOnce({ items: [pinned("two")] }).mockResolvedValue({ items: [] });
    renderPage(createRepository({ listCandidates }));
    const user = userEvent.setup({ delay: null });
    await user.click(await screen.findByRole("button", { name: "编辑 Watchdog" }));
    const input = screen.getByRole("textbox", { name: "Watchdog 调试值" });
    await user.clear(input);
    await user.paste("<7000>");
    act(() => window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Watchdog 调试值" })).toHaveValue("<6000>"));
    expect(screen.getByRole("button", { name: "加入本轮重载" })).toBeDisabled();
    act(() => window.dispatchEvent(new CustomEvent("wiseeff:canonical-requests-changed", { detail: { projectId: "project-1" } })));
    await screen.findByText("当前项目暂无支持 DTS 热重载并满足调试条件的参数。");
    expect(screen.queryByRole("dialog", { name: "Watchdog" })).not.toBeInTheDocument();
  });

  it("filters the candidate table to workbench hand-off ids and does not auto-fill the tray", async () => {
    const user = userEvent.setup({ delay: null });
    const repository = createRepository({
      listCandidates: vi.fn(async () => ({
        items: [
          candidate({ bindingId: "binding-1", displayName: "Watchdog" }),
          candidate({
            bindingId: "binding-2",
            displayName: "Keep Power",
            propertyKey: "keep-power",
            baselineValue: "",
            resolvedValueShape: { kind: "boolean" },
            valueShapeKind: "boolean"
          })
        ]
      }))
    });
    renderPage(repository, { initialBindingIds: ["binding-2"] });
    expect(await screen.findByText("Keep Power")).toBeInTheDocument();
    expect(screen.queryByText("Watchdog")).not.toBeInTheDocument();
    expect(screen.getByRole("status", { name: "工作台带入的参数" })).toHaveTextContent("已从参数工作台带入 1 个参数");
    expect(screen.queryByRole("region", { name: "本轮重载" })).not.toBeInTheDocument();
    expect(screen.getByText("显示 1 / 1 项")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "显示全部" }));
    expect(await screen.findByText("Watchdog")).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "工作台带入的参数" })).not.toBeInTheDocument();
  });

  it("filters candidates with the 模块 ColumnFilter multi-select", async () => {
    const user = userEvent.setup({ delay: null });
    const repository = createRepository({
      listCandidates: vi.fn(async () => ({
        items: [
          candidate(),
          candidate({
            bindingId: "binding-2",
            propertyKey: "compatible",
            displayName: "Compatible",
            module: "uart",
            nodePath: "/amba/uart@2",
            baselineValue: '"sc8562"',
            valueShapeKind: "string-list",
            resolvedValueShape: { kind: "string-list" },
            constraints: {}
          })
        ]
      }))
    });
    renderPage(repository);

    expect(await screen.findByRole("checkbox", { name: "选择 Watchdog" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "选择 Compatible" })).toBeInTheDocument();

    const trigger = screen.getByRole("button", { name: "筛选模块" });
    await user.click(trigger);
    const menu = screen.getByRole("group", { name: "模块筛选" });
    await user.click(within(menu).getByRole("checkbox", { name: "uart" }));

    expect(screen.queryByRole("checkbox", { name: "选择 Watchdog" })).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "选择 Compatible" })).toBeInTheDocument();
    expect(screen.getByText("显示 1 / 2 项")).toBeInTheDocument();
    expect(trigger).toHaveClass("active");
    expect(trigger).toHaveTextContent("1");

    await user.click(within(menu).getByRole("button", { name: "清除" }));
    expect(screen.getByRole("checkbox", { name: "选择 Watchdog" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "选择 Compatible" })).toBeInTheDocument();
    expect(screen.getByText("显示 2 / 2 项")).toBeInTheDocument();
  });

  it("keeps legacy candidates with the same module label independently selectable", async () => {
    const user = userEvent.setup({ delay: null });
    const repository = createRepository({
      listCandidates: vi.fn(async () => ({
        items: [
          candidate({ bindingId: "binding-legacy-a", module: "legacy" }),
          candidate({ bindingId: "binding-legacy-b", module: "legacy", displayName: "Second legacy" })
        ]
      }))
    });
    renderPage(repository);

    const trigger = await screen.findByRole("button", { name: "筛选模块" });
    await user.click(trigger);
    const menu = screen.getByRole("group", { name: "模块筛选" });
    const legacyOptions = within(menu).getAllByRole("checkbox", { name: "legacy" });
    expect(legacyOptions).toHaveLength(2);
    await user.click(legacyOptions[0]!);

    expect(screen.getByText("显示 1 / 2 项")).toBeInTheDocument();
    expect(trigger).toHaveTextContent("1");
  });

  it("sorts the candidate DataTable and exposes aria-sort", async () => {
    const user = userEvent.setup({ delay: null });
    const repository = createRepository({
      listCandidates: vi.fn(async () => ({
        items: [
          candidate(),
          candidate({
            bindingId: "binding-2",
            propertyKey: "compatible",
            displayName: "Compatible",
            module: "uart",
            nodePath: "/amba/uart@2",
            baselineValue: '"sc8562"',
            valueShapeKind: "string-list",
            resolvedValueShape: { kind: "string-list" },
            constraints: {}
          })
        ]
      }))
    });
    renderPage(repository);

    const table = await screen.findByRole("table", { name: "可调试参数" });
    const parameterHeader = within(table).getByRole("columnheader", { name: /参数/ });
    expect(parameterHeader).toHaveAttribute("aria-sort", "none");

    await user.click(within(parameterHeader).getByRole("button", { name: /参数/ }));
    expect(parameterHeader).toHaveAttribute("aria-sort", "ascending");
    const bodyRows = within(table).getAllByRole("row").slice(1);
    expect(within(bodyRows[0]!).getByText("Compatible")).toBeInTheDocument();
    expect(within(bodyRows[1]!).getByText("Watchdog")).toBeInTheDocument();
  });

  it("paginates the candidate DataTable and toggles a row from its checkbox", async () => {
    const user = userEvent.setup({ delay: null });
    const repository = createRepository({
      listCandidates: vi.fn(async () => ({
        items: Array.from({ length: 12 }, (_, index) =>
          candidate({
            bindingId: `binding-${index + 1}`,
            displayName: `参数 ${String(index + 1).padStart(2, "0")}`,
            propertyKey: `param_${index + 1}`,
            baselineValue: `<${index + 1}>`
          })
        )
      }))
    });
    renderPage(repository);

    const table = await screen.findByRole("table", { name: "可调试参数" });
    expect(within(table).getByText("参数 01")).toBeInTheDocument();
    expect(within(table).queryByText("参数 11")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "下一页" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "下一页" }));
    expect(within(table).getByText("参数 11")).toBeInTheDocument();

    const row = within(table).getByRole("row", { name: /参数 11/ });
    expect(row).not.toHaveAttribute("tabindex");
    await user.click(within(row).getByText("参数 11"));
    expect(screen.queryByRole("region", { name: "本轮重载" })).not.toBeInTheDocument();

    await user.click(within(row).getByRole("checkbox", { name: "选择 参数 11" }));
    expect(screen.getByRole("region", { name: "本轮重载" })).toBeInTheDocument();
    expect(screen.getByText("本轮重载 · 1 项")).toBeInTheDocument();
  });

  it("lists candidates, starts a batch run, shows overlay source, and downloads the artifact", async () => {
    const user = userEvent.setup({ delay: null });
    let completeStart!: (value: DtsReloadRun) => void;
    const startedRun = new Promise<DtsReloadRun>((resolve) => {
      completeStart = resolve;
    });
    let completeDownload!: (value: Blob) => void;
    const downloadedArtifact = new Promise<Blob>((resolve) => {
      completeDownload = resolve;
    });
    const repository = createRepository({
      startRun: vi.fn(() => startedRun),
      downloadArtifact: vi.fn(() => downloadedArtifact),
      listCandidates: vi.fn(async () => ({
        items: [
          candidate(),
          candidate({
            bindingId: "binding-2",
            propertyKey: "compatible",
            displayName: "Compatible",
            description: "UART compatible string.",
            module: "uart",
            nodePath: "/amba/uart@2",
            baselineValue: '"sc8562"',
            valueShapeKind: "string-list",
            resolvedValueShape: { kind: "string-list" },
            constraints: {}
          }),
          candidate({
            bindingId: "binding-blocked",
            displayName: "Blocked",
            nodePath: "/amba",
            debuggable: false,
            blockReason: "no-baseline-value"
          })
        ]
      }))
    });
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:overlay");
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);

    renderPage(repository);

    expect((await screen.findAllByText("Watchdog")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Blocked")).not.toBeInTheDocument();

    const moduleTree = screen.getByRole("tree", { name: "业务模块树" });
    const uartModule = within(moduleTree).getByRole("treeitem", {
      name: (_name, element) =>
        element.getAttribute("aria-level") === "1" &&
        Boolean(element.querySelector(".dts-topology-navigator__label")?.textContent?.match(/^uart$/i))
    });
    await user.click(uartModule);
    expect(screen.queryByRole("checkbox", { name: "选择 Watchdog" })).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "选择 Compatible" })).toBeInTheDocument();
    await user.click(uartModule);
    expect(screen.getByRole("checkbox", { name: "选择 Watchdog" })).toBeInTheDocument();

    await user.click(screen.getByLabelText("按名称搜索参数"));
    await user.paste("Watch");
    expect(screen.getByRole("checkbox", { name: "选择 Watchdog" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "选择 Compatible" })).not.toBeInTheDocument();
    await user.clear(screen.getByLabelText("按名称搜索参数"));

    await user.click(screen.getByLabelText("选择 Watchdog"));
    await user.click(screen.getByLabelText("选择 Compatible"));
    expect(screen.getByText("本轮重载 · 2 项")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "编辑本轮 Watchdog" }));
    const editor = screen.getByRole("dialog", { name: "Watchdog" });
    const watchdogInput = within(editor).getByLabelText("Watchdog 调试值");
    await user.clear(watchdogInput);
    await user.paste("<99999>");
    expect(within(editor).getByRole("alert")).toHaveTextContent(/最大值/);
    await user.click(within(editor).getByRole("button", { name: "更新本轮" }));
    expect(within(editor).getByRole("alert")).toHaveTextContent(/最大值/);
    expect(repository.startRun).not.toHaveBeenCalled();

    await user.clear(watchdogInput);
    await user.paste("<7000>");
    await user.click(within(editor).getByRole("button", { name: "更新本轮" }));
    await setDebugValueInTray(user, "Compatible 调试值", '"sc8562", "sc8562-v2"');
    await user.click(screen.getByRole("button", { name: /启动预检/ }));

    expect(repository.startRun).toHaveBeenCalledWith({
      projectId: "project-1",
      targets: [
        { bindingId: "binding-1", debugValue: "<7000>" },
        { bindingId: "binding-2", debugValue: '"sc8562", "sc8562-v2"' }
      ]
    });
    expect(repository.deployRun).not.toHaveBeenCalled();

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await act(async () => {
      completeStart(run());
      await startedRun;
    });
    const dialog = screen.getByRole("dialog");
    expect((within(dialog).getByLabelText("部署确认 Overlay 源码") as HTMLTextAreaElement).value).toContain(
      "target-path"
    );
    expect(within(dialog).getByText(/<6000>/)).toBeInTheDocument();
    expect(within(dialog).getByText(/<7000>/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "取消" }));

    const overlay = screen.getByLabelText("Overlay 源码");
    expect((overlay as HTMLTextAreaElement).value).toContain("target-path");
    expect(screen.getByRole("region", { name: "本次参数变更" })).toHaveTextContent("Watchdog");
    await user.click(screen.getByRole("button", { name: /下载编译产物/ }));
    expect(repository.downloadArtifact).toHaveBeenCalledWith("run-1");
    expect(createObjectURL).not.toHaveBeenCalled();
    await act(async () => {
      completeDownload(new Blob([Uint8Array.from([1, 2, 3])]));
      await downloadedArtifact;
    });
    expect(createObjectURL).toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:overlay");
  });

  it("keeps a fully excluded handoff empty until the user explicitly clears it", async () => {
    const user = userEvent.setup({ delay: null });
    renderPage(createRepository(), { initialBindingIds: ["stale-id"] });
    const handoff = await screen.findByRole("status", { name: "工作台带入的参数" });
    expect(handoff).toHaveTextContent("已从参数工作台带入 0 个参数，另有 1 个当前不符合热重载条件或已不存在");
    expect(screen.queryByRole("checkbox", { name: "选择 Watchdog" })).not.toBeInTheDocument();
    expect(screen.getByText("显示 0 / 0 项")).toBeInTheDocument();
    await user.click(within(handoff).getByRole("button", { name: "显示全部" }));
    expect(screen.getByRole("checkbox", { name: "选择 Watchdog" })).toBeInTheDocument();
  });

  it("marks sensitive candidates before start and requires critical confirmation token", async () => {
    const user = userEvent.setup({ delay: null });
    const repository = createRepository({
      listCandidates: vi.fn(async () => ({
        items: [
          candidate({
            displayName: "Safety Watchdog",
            sensitiveMatch: {
              riskTier: "critical",
              requiredCapability: "parameter:edit-critical",
              ruleId: "rule-1",
              matchType: "path",
              pattern: "/amba/i2c@1/dev@6E",
              requiresElevatedCapability: true,
              requiresConfirmation: true
            }
          }),
          candidate({
            bindingId: "binding-high",
            displayName: "High Param",
            propertyKey: "high_param",
            nodePath: "/amba/uart@2",
            sensitiveMatch: {
              riskTier: "high",
              requiredCapability: "parameter:edit-critical",
              ruleId: "rule-2",
              matchType: "path",
              pattern: "/amba/uart@2",
              requiresElevatedCapability: true,
              requiresConfirmation: false
            }
          })
        ]
      }))
    });

    renderPage(repository);

    const safetyCheckbox = await screen.findByRole("checkbox", { name: "选择 Safety Watchdog" });
    expect(safetyCheckbox).not.toBeChecked();
    await user.click(safetyCheckbox);
    expect(screen.getAllByText("敏感 · 关键风险").length).toBeGreaterThan(0);

    await user.click(screen.getByRole("checkbox", { name: "选择 High Param" }));
    expect(screen.getAllByText("敏感 · 高风险").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/parameter:edit-critical/).length).toBeGreaterThan(0);
    await user.click(screen.getByRole("checkbox", { name: "选择 High Param" }));

    const startButton = screen.getByRole("button", { name: /启动预检/ });
    expect(startButton).toBeDisabled();

    await fillDeployFields(user);
    await setDebugValueInTray(user, "Safety Watchdog 调试值", "<7000>");
    await user.click(screen.getByLabelText("确认关键风险参数重载"));
    expect(startButton).toBeEnabled();
    await user.click(startButton);

    await waitFor(() =>
      expect(repository.startRun).toHaveBeenCalledWith({
        projectId: "project-1",
        targets: [{ bindingId: "binding-1", debugValue: "<7000>" }],
        confirmationToken: "confirm-sensitive-reload"
      })
    );
    expect(repository.deployRun).not.toHaveBeenCalled();
  });

  it.each(["hdc", "adb"] as const)("automatically discovers a device with only %s available and deploys over that transport after confirmation", async (protocol) => {
    const user = userEvent.setup({ delay: null });
    const repository = createRepository();
    const detectTargets = vi.fn(async (requestedProtocol?: "hdc" | "adb", bridgeId?: string) => {
      if (requestedProtocol && requestedProtocol !== protocol) {
        throw new WiseEffApiError("PROTOCOL_UNSUPPORTED", "Optional tool is not installed.", {}, "req-optional");
      }
      return [{ targetRef: "device-serial-1", label: "Connected device", bridgeId, protocol }];
    });

    renderPage(repository, { detectTargets, initialTargetRef: "" });
    await screen.findAllByText("Watchdog");
    await waitFor(() => expect(detectTargets).toHaveBeenCalledWith(undefined, "bridge-1"));
    expect(detectTargets).not.toHaveBeenCalledWith("adb", "bridge-1");
    await waitFor(() => expect(screen.getByText("已连接 · Lab Mac")).toBeInTheDocument());
    expect(screen.queryByRole("tablist", { name: "连接协议" })).not.toBeInTheDocument();
    await fillDeployFields(user);
    await setWatchdogDebugValue(user);
    await user.click(screen.getByRole("button", { name: /启动预检/ }));

    await waitFor(() => expect(repository.startRun).toHaveBeenCalled());
    expect(repository.deployRun).not.toHaveBeenCalled();

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("确认部署到设备")).toBeInTheDocument();
    expect(within(dialog).getByText("调试主机")).toBeVisible();
    expect(within(dialog).getByText("调试目标")).toBeVisible();
    expect(within(dialog).getByRole("region", { name: "参数变更" })).toBeVisible();
    expect(within(dialog).getByLabelText("部署确认 Overlay 源码")).toHaveAttribute("wrap", "off");
    expect(within(dialog).getByText(/Lab Mac/)).toBeInTheDocument();
    expect(within(dialog).getByText(/bridge:bridge-1/)).toBeInTheDocument();
    expect(within(dialog).getByText(/device-serial-1/)).toBeInTheDocument();
    expect((within(dialog).getByLabelText("部署确认 Overlay 源码") as HTMLTextAreaElement).value).toContain(
      "target-path"
    );
    expect(within(dialog).getByText(/<6000>/)).toBeInTheDocument();
    expect(within(dialog).getByText(/<7000>/)).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "确认部署" }));

    await waitFor(() =>
      expect(repository.deployRun).toHaveBeenCalledWith({
        runId: "run-1",
        deviceId: "bridge:bridge-1",
        bridgeId: "bridge-1",
        targetRef: "device-serial-1",
        protocol,
        confirmationTokens: [DTS_RELOAD_CONFIRMATION_TOKEN]
      })
    );
    await waitFor(() => expect(repository.deployRun).toHaveBeenCalledTimes(1));
    expect(screen.getByText("不可验证的重载")).toBeInTheDocument();
    expect(screen.getAllByText(/仅长度校验/).length).toBeGreaterThan(0);
    expect(screen.getByText(/重载快照/)).toBeInTheDocument();
    expect(screen.getByText(/挂载目标/)).toBeInTheDocument();
    expect(screen.getByLabelText("行为验证结果")).toBeInTheDocument();
    expect(screen.getByLabelText("行为验证结果")).toHaveTextContent("缺少调试节点绑定");
    expect(screen.getByLabelText("行为验证结果")).toHaveTextContent(/不是读取失败/);
    expect(screen.getByLabelText("内核日志证据")).toBeInTheDocument();
    expect(screen.getByText(/内核日志证据（未判定）/)).toBeInTheDocument();
    expect(screen.getByLabelText("内核日志证据")).toHaveTextContent(/没有/);
    expect(screen.getByLabelText("内核日志证据")).toHaveTextContent(/推断重载成功或失败/);
    expect(screen.getByLabelText("按参数名分组的匹配行")).toHaveTextContent("watchdog_time");
    expect(screen.getByLabelText("按参数名分组的匹配行")).toHaveTextContent("kernel: watchdog_time applied");
    await user.click(screen.getByText("查看未过滤的完整采集"));
    expect(screen.getByLabelText("未过滤的内核日志采集")).toHaveTextContent("overlay reload ok");
  });

  it("shows per-parameter behavioural verification outcomes including missing bindings", async () => {
    const user = userEvent.setup({ delay: null });
    const repository = createRepository({
      deployRun: vi.fn(async () =>
        run({
          status: "verified",
          steps: [
            { step: "compile-base", outcome: "passed" },
            { step: "compile-overlay", outcome: "passed" },
            { step: "dry-run-merge", outcome: "passed" },
            { step: "assert-effect", outcome: "passed" },
            { step: "mount-target", outcome: "passed" },
            { step: "transfer-artifact", outcome: "passed" },
            { step: "trigger-reload", outcome: "passed" }
          ],
          reloadSnapshot: {
            libraryBaselines: [
              {
                bindingId: "binding-1",
                propertyKey: "watchdog_time",
                nodePath: "/amba/i2c@1/dev@6E",
                baselineValue: "<6000>"
              }
            ],
            artifactDigest: {
              sha256: "sha-art",
              onDeviceDigest: "sha-art",
              integrityCheck: "sha256"
            },
            kernelSignal: null,
            behaviouralVerification: {
              outcomes: [
                {
                  bindingId: "binding-1",
                  propertyKey: "watchdog_time",
                  outcome: "verified",
                  debugNodeId: "dbg-1",
                  nodePath: "/sys/class/power_supply/battery/watchdog_time",
                  expectedValue: "<7000>",
                  readValue: "7000",
                  reason: null
                }
              ]
            }
          }
        })
      )
    });

    renderPage(repository);
    await screen.findAllByText("Watchdog");
    await fillDeployFields(user);
    await setWatchdogDebugValue(user);
    await user.click(screen.getByRole("button", { name: /启动预检/ }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认部署" }));

    await waitFor(() => expect(screen.getByText("行为已验证")).toBeInTheDocument());
    expect(screen.getByLabelText("行为验证结果")).toHaveTextContent("已验证");
    expect(screen.getByLabelText("行为验证结果")).toHaveTextContent("读回：7000");
  });

  it("distinguishes capture failure from obtained-with-no-matches in the evidence panel", async () => {
    const user = userEvent.setup({ delay: null });
    const failedRepo = createRepository({
      deployRun: vi.fn(async () =>
        run({
          status: "unverifiable",
          steps: [
            { step: "compile-base", outcome: "passed" },
            { step: "compile-overlay", outcome: "passed" },
            { step: "dry-run-merge", outcome: "passed" },
            { step: "assert-effect", outcome: "passed" },
            { step: "mount-target", outcome: "passed" },
            { step: "transfer-artifact", outcome: "passed" },
            { step: "trigger-reload", outcome: "passed" }
          ],
          reloadSnapshot: {
            libraryBaselines: [
              {
                bindingId: "binding-1",
                propertyKey: "watchdog_time",
                nodePath: "/amba/i2c@1/dev@6E",
                baselineValue: "<6000>"
              }
            ],
            artifactDigest: {
              sha256: "sha-art",
              onDeviceDigest: "32",
              integrityCheck: "byte-length"
            },
            kernelSignal: {
              command: "dmesg",
              captureStatus: "not-obtained",
              captureError: "HDC exited with 1.",
              rawText: null,
              truncated: false,
              matchedByParameter: [],
              excerpt: null
            },
            behaviouralVerification: null
          }
        })
      )
    });

    renderPage(failedRepo);
    await screen.findAllByText("Watchdog");
    await fillDeployFields(user);
    await setWatchdogDebugValue(user);
    await user.click(screen.getByRole("button", { name: /启动预检/ }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认部署" }));
    await waitFor(() => expect(screen.getByText(/未获得内核日志信号/)).toBeInTheDocument());
    expect(screen.getByText(/HDC exited with 1/)).toBeInTheDocument();
    expect(screen.getByText("不可验证的重载")).toBeInTheDocument();
  });

  it("shows residue bookkeeping copy and opens compensating restore confirmation", async () => {
    const user = userEvent.setup({ delay: null });
    const residue = {
      deviceId: "bridge:bridge-1",
      projectId: "project-1",
      sourceRunId: "run-residue",
      parameters: [
        {
          bindingId: "binding-1",
          propertyKey: "watchdog_time",
          nodePath: "/amba/i2c@1/dev@6E",
          baselineValue: "<6000>",
          debugValue: "<7000>"
        }
      ],
      recordedAt: "2026-08-10T00:00:00.000Z"
    };
    const repository = createRepository({
      getResidue: vi.fn(async () => residue)
    });

    renderPage(repository);
    await screen.findByLabelText("重载残留指示");
    expect(screen.getByLabelText("重载残留指示")).toHaveTextContent(/平台根据运行历史做的记账/);
    expect(screen.getByLabelText("重载残留指示")).toHaveTextContent(/无法从设备侧确认/);
    expect(screen.getByLabelText("重载残留指示")).toHaveTextContent(/重启、重新刷机/);
    expect(screen.getByLabelText("重载残留指示")).toHaveTextContent(/run-residue/);
    expect(screen.getByLabelText("重载残留指示")).toHaveTextContent(/watchdog_time/);

    await user.click(screen.getByRole("button", { name: /恢复基线（补偿性重载）/ }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(/补偿性重载/);
    expect(dialog).toHaveTextContent(/不是撤销/);
    expect(dialog).toHaveTextContent(/无法卸载/);

    await user.click(within(dialog).getByRole("button", { name: "启动补偿性恢复" }));
    await waitFor(() => expect(repository.restoreBaseline).toHaveBeenCalledWith({
      projectId: "project-1",
      deviceId: "bridge:bridge-1"
    }));
    const deployDialog = await screen.findByRole("dialog");
    expect(deployDialog).toHaveTextContent(/补偿性恢复基线部署|补偿性重载/);
    expect(deployDialog).toHaveTextContent(/不是撤销/);
    expect(deployDialog).toHaveTextContent(/平台根据运行历史做的记账/);
  });

  it("shows run history and last-reload state; view-only users can open details but not start", async () => {
    const user = userEvent.setup({ delay: null });
    const historyRun = run({
      id: "run-history",
      status: "failed",
      purpose: "ordinary",
      failureCode: "transfer-failed"
    });
    const restoreHistory = run({
      id: "run-restore-history",
      status: "verified",
      purpose: "restore-baseline",
      restoresSourceRunId: "run-history"
    });
    const repository = createRepository({
      listCandidates: vi.fn(async () => ({
        items: [
          candidate({
            lastReload: {
              runId: "run-history",
              debugValue: "<7000>",
              attemptedAt: "2026-08-10T11:00:00.000Z",
              outcome: "failed",
              purpose: "ordinary"
            }
          })
        ]
      })),
      listRuns: vi.fn(async () => ({
        items: [
          {
            id: "run-restore-history",
            projectId: "project-1",
            deviceId: "bridge:bridge-1",
            status: "verified" as const,
            purpose: "restore-baseline" as const,
            failureCode: null,
            targetCount: 1,
            propertyKeys: ["watchdog_time"],
            artifact: { fileName: "debug-overlay-run-restore-history.dtbo", sha256: "sha", sizeBytes: 32 },
            integrityCheck: "sha256" as const,
            createdAt: "2026-08-10T12:00:00.000Z",
            completedAt: "2026-08-10T12:00:03.000Z"
          },
          {
            id: "run-history",
            projectId: "project-1",
            deviceId: "bridge:bridge-1",
            status: "failed" as const,
            purpose: "ordinary" as const,
            failureCode: "transfer-failed",
            targetCount: 1,
            propertyKeys: ["watchdog_time"],
            artifact: null,
            integrityCheck: null,
            createdAt: "2026-08-10T11:00:00.000Z",
            completedAt: "2026-08-10T11:00:02.000Z"
          },
          {
            id: "run-blocked",
            projectId: "project-1",
            deviceId: null,
            status: "blocked" as const,
            purpose: "ordinary" as const,
            failureCode: "preflight-failed",
            targetCount: 1,
            propertyKeys: ["watchdog_time"],
            artifact: null,
            integrityCheck: null,
            createdAt: "2026-08-10T10:00:00.000Z",
            completedAt: "2026-08-10T10:00:01.000Z"
          }
        ],
        nextCursor: null
      })),
      getRun: vi.fn(async (runId: string) => (runId === "run-restore-history" ? restoreHistory : historyRun))
    });

    renderPage(repository, { canStartRun: false });
    await screen.findByText("运行历史");
    expect(screen.getByText(/仅有调试查看权限/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /启动预检/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "上次重载" })).not.toBeInTheDocument();

    await user.click(await screen.findByRole("button", { name: /编辑 Watchdog/ }));
    const dialog = await screen.findByRole("dialog", { name: "Watchdog" });
    await user.click(within(dialog).getByText(/^上次重载 ·/));
    expect(within(dialog).getByRole("heading", { name: "上次重载" })).toBeInTheDocument();
    expect(within(dialog).getByRole("region", { name: "上次重载" })).toHaveTextContent("<7000>");
    expect(within(dialog).getByRole("button", { name: "查看该次运行详情" })).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "关闭" }));

    expect(screen.getAllByText(/恢复基线/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/已阻断|部署失败/).length).toBeGreaterThan(0);

    const historyRegion = screen.getByLabelText("运行历史");
    const deviceFilter = within(historyRegion).getByRole("checkbox", { name: /仅显示当前设备的运行/ });
    await waitFor(() => expect(deviceFilter).toBeEnabled());
    expect(within(historyRegion).getByText(/仅当前设备（bridge:bridge-1）/)).toBeInTheDocument();

    vi.mocked(repository.listRuns).mockClear();
    await user.click(deviceFilter);
    await waitFor(() =>
      expect(repository.listRuns).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: "project-1", deviceId: "bridge:bridge-1", limit: 10 })
      )
    );

    await user.click(within(historyRegion).getByRole("button", { name: /恢复基线/ }));
    await waitFor(() => expect(repository.getRun).toHaveBeenCalledWith("run-restore-history"));
    const summary = await screen.findByLabelText("运行摘要");
    expect(within(summary).getByText("目的")).toBeInTheDocument();
    expect(within(summary).getByText(/恢复基线/)).toBeInTheDocument();
  });

  it("disables the device-only history filter until a device id is available", async () => {
    const repository = createRepository({
      listRuns: vi.fn(async () => ({ items: [], nextCursor: null }))
    });
    renderPage(repository, { bridges: [], canStartRun: true });
    await screen.findByText("运行历史");
    const historyRegion = screen.getByLabelText("运行历史");
    expect(within(historyRegion).getByRole("checkbox", { name: /仅显示当前设备的运行/ })).toBeDisabled();
    expect(within(historyRegion).getByText(/先连接并选择设备/)).toBeInTheDocument();
  });

  it("reuses LocalDeviceBridgePanel readiness states for unpaired, paired-offline, and connected", async () => {
    const repository = createRepository();
    const { rerender } = renderPage(repository, {
      bridges: [],
      probeBridgeHealth: async () => null,
      initialTargetRef: ""
    });
    expect(await screen.findByRole("region", { name: "本地设备连接" })).toBeInTheDocument();
    expect(await screen.findByText("未检测到本地 Bridge")).toHaveAttribute("title", expect.stringMatching(/未检测到本地 Bridge/));

    rerender(
      <DtsReloadPage
        projects={[{ id: "project-1", name: "Demo" }]}
        repository={repository}
        canStartRun
        bridges={[{ id: "bridge-1", machineLabel: "Lab Mac", lastSeenAt: null }]}
        probeBridgeHealth={async () => ({ connected: false, bridgeId: undefined })}
        initialTargetRef=""
        moduleRegistryRepository={null}
      />
    );
    expect(await screen.findByText("Bridge 尚未连接服务器")).toHaveAttribute("title", "Bridge 已配对，但尚未连接到服务器。");

    rerender(
      <DtsReloadPage
        projects={[{ id: "project-1", name: "Demo" }]}
        repository={repository}
        canStartRun
        bridges={[{ id: "bridge-1", machineLabel: "Lab Mac", lastSeenAt: new Date().toISOString() }]}
        probeBridgeHealth={async () => ({ connected: true, bridgeId: "bridge-1" })}
        initialTargetRef=""
        moduleRegistryRepository={null}
      />
    );
    expect(await screen.findByText("已连接 · Lab Mac")).toHaveAttribute("title", "Bridge 在线，请插入 USB 设备并授权调试。");
  });

  it("does not treat recent lastSeen as connected when health probe reports offline", async () => {
    const repository = createRepository();
    renderPage(repository, {
      bridges: [{ id: "bridge-1", machineLabel: "Lab Mac", lastSeenAt: new Date().toISOString() }],
      probeBridgeHealth: async () => ({ connected: false, bridgeId: undefined }),
      initialTargetRef: ""
    });
    expect(await screen.findByText("Bridge 尚未连接服务器")).toHaveAttribute("title", "Bridge 已配对，但尚未连接到服务器。");
    expect(screen.queryByText(/已连接 ·/)).not.toBeInTheDocument();
  });

  it("does not mark a different bridge connected when health is bound to another id", async () => {
    const repository = createRepository();
    renderPage(repository, {
      bridges: [{ id: "bridge-1", machineLabel: "Lab Mac", lastSeenAt: new Date().toISOString() }],
      probeBridgeHealth: async () => ({ connected: true, bridgeId: "bridge-other" }),
      initialTargetRef: ""
    });
    expect(await screen.findByRole("button", { name: "连接本机" })).toBeInTheDocument();
    expect(screen.getByText(/其他账号/)).toBeInTheDocument();
    expect(screen.queryByText(/配对已失效/)).not.toBeInTheDocument();
  });

  it.each(["hdc", "adb"] as const)("automatically uses %s when selecting one of several discovered devices", async (protocol) => {
    const user = userEvent.setup({ delay: null });
    const repository = createRepository();
    renderPage(repository, {
      bridges: [{ id: "bridge-1", machineLabel: "Lab Mac", lastSeenAt: new Date().toISOString() }],
      probeBridgeHealth: async () => ({ connected: true, bridgeId: "bridge-1" }),
      initialTargetRef: "",
      detectTargets: async (requestedProtocol) => !requestedProtocol || requestedProtocol === protocol ? [
        { targetRef: "AURORA-001", label: "Lab Mac · AURORA-001", bridgeId: "bridge-1", protocol },
        { targetRef: "AURORA-002", label: "Lab Mac · AURORA-002", bridgeId: "bridge-1", protocol }
      ] : []
    });

    const targetList = await screen.findByLabelText("设备代理目标选择");
    expect(within(targetList).getByRole("button", { name: /AURORA-001/ })).toBeInTheDocument();
    await user.click(within(targetList).getByRole("button", { name: /AURORA-002/ }));
    expect(within(targetList).getByRole("button", { name: /AURORA-002/ })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await setWatchdogDebugValue(user);
    await user.click(screen.getByRole("button", { name: /启动预检/ }));
    const confirmation = await screen.findByRole("dialog", { name: "确认部署到设备" });
    expect(within(confirmation).getByText(/AURORA-002/)).toBeInTheDocument();
    expect(repository.deployRun).not.toHaveBeenCalled();
    await user.click(within(confirmation).getByRole("button", { name: "确认部署" }));
    await waitFor(() => expect(repository.deployRun).toHaveBeenCalledWith({
      runId: "run-1",
      deviceId: "bridge:bridge-1",
      bridgeId: "bridge-1",
      targetRef: "AURORA-002",
      protocol,
      confirmationTokens: [DTS_RELOAD_CONFIRMATION_TOKEN]
    }));
  });

  it.each(["沉淀为知识", "晋升为草稿"])("protects unsaved editing before %s creates a draft and navigates", async (actionLabel) => {
    const user = userEvent.setup({ delay: null });
    const repository = createRepository({ getRun: vi.fn(async () => run({ id: "run-terminal", status: "verified" })) });
    const knowledgeRepository = { distillFromReloadRun: vi.fn(async () => ({ id: "kb-draft" })) } as unknown as KnowledgeRepository;
    const onNavigate = vi.fn();
    renderPage(repository, {
      knowledgeRepository,
      knowledgeCapability: { userId: "u-1", canView: true, canEdit: true, canManage: false },
      canPromoteToDrafts: true,
      onNavigate,
      initialRunId: "run-terminal"
    });
    const actionButton = await screen.findByRole("button", { name: actionLabel });
    await user.click(await screen.findByRole("button", { name: "编辑 Watchdog" }));
    const input = within(screen.getByRole("dialog", { name: "Watchdog" })).getByLabelText("Watchdog 调试值");
    await user.clear(input);
    await user.paste("<7400>");
    await user.click(actionButton);
    await user.click(within(await screen.findByRole("dialog", { name: "放弃未保存的修改？" })).getByRole("button", { name: "继续编辑" }));
    expect(input).toHaveValue("<7400>");
    expect(repository.promoteToDrafts).not.toHaveBeenCalled();
    expect(knowledgeRepository.distillFromReloadRun).not.toHaveBeenCalled();
    expect(onNavigate).not.toHaveBeenCalled();
    await user.click(actionButton);
    await user.click(within(screen.getByRole("dialog", { name: "放弃未保存的修改？" })).getByRole("button", { name: "放弃修改" }));
    await waitFor(() => expect(onNavigate).toHaveBeenCalledTimes(1));
    if (actionLabel === "沉淀为知识") expect(knowledgeRepository.distillFromReloadRun).toHaveBeenCalledWith("run-terminal");
    else expect(repository.promoteToDrafts).toHaveBeenCalledWith({ runId: "run-terminal", bindingIds: ["binding-1"] });
  });

  it("offers 沉淀为知识 on a terminal history run for knowledge editors and hands off to /knowledge", async () => {
    const user = userEvent.setup({ delay: null });
    const terminalRun = run({
      id: "run-terminal",
      status: "unverifiable",
      deviceId: "bridge:bridge-1",
      targetRef: "device-serial-1"
    });
    const repository = createRepository({
      getRun: vi.fn(async () => terminalRun)
    });
    const draftEntry = { id: "kb-entry-1" } as KnowledgeEntry;
    const knowledgeRepository = {
      distillFromReloadRun: vi.fn(async () => draftEntry)
    } as unknown as KnowledgeRepository;
    const capability: KnowledgeCapability = { userId: "u-1", canView: true, canEdit: true, canManage: false };
    const onNavigate = vi.fn();

    renderPage(repository, {
      knowledgeRepository,
      knowledgeCapability: capability,
      onNavigate,
      initialRunId: "run-terminal"
    });

    // The deep link opens the run detail, where the terminal run offers the affordance.
    await waitFor(() => expect(repository.getRun).toHaveBeenCalledWith("run-terminal"));
    const distilButton = await screen.findByRole("button", { name: "沉淀为知识" });
    await user.click(distilButton);

    await waitFor(() => expect(knowledgeRepository.distillFromReloadRun).toHaveBeenCalledWith("run-terminal"));
    expect(onNavigate).toHaveBeenCalledWith("/knowledge?entryId=kb-entry-1");
  });

  it("keeps terminal-run knowledge references readable without distillation when knowledge is unpublished", async () => {
    const terminalRun = run({ id: "run-terminal", status: "failed", failureCode: "transfer-failed" });
    terminalRun.targets[0].canonicalDefinitionId = "definition-run";
    const knowledgeRepository = { distillFromReloadRun: vi.fn() } as unknown as KnowledgeRepository;
    renderPage(createRepository({ getRun: vi.fn(async () => terminalRun) }), {
      knowledgeRepository,
      knowledgeCapability: { userId: "u-1", canView: true, canEdit: true, canManage: false },
      canOpenKnowledge: false,
      onNavigate: vi.fn(),
      initialRunId: "run-terminal",
      relatedKnowledge: { load: async () => [{ entryId: "entry-1", title: "重载排查参考", excerpt: "传输失败时检查设备连接。", updatedAt: "2026-10-23T00:00:00Z" }] }
    });
    expect(await screen.findByText("重载排查参考")).toBeVisible();
    expect(screen.getByText("传输失败时检查设备连接。")).toBeVisible();
    expect(screen.queryByRole("button", { name: /重载排查参考/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "沉淀为知识" })).not.toBeInTheDocument();
    expect(knowledgeRepository.distillFromReloadRun).not.toHaveBeenCalled();
  });

  it("hides 沉淀为知识 for non-terminal runs and for users without knowledge:edit", async () => {
    const user = userEvent.setup({ delay: null });
    const knowledgeRepository = {
      distillFromReloadRun: vi.fn()
    } as unknown as KnowledgeRepository;
    const editorCapability: KnowledgeCapability = { userId: "u-1", canView: true, canEdit: true, canManage: false };
    const viewerCapability: KnowledgeCapability = { userId: "u-2", canView: true, canEdit: false, canManage: false };

    // Non-terminal (validated) run: no affordance even for editors.
    const { unmount } = renderPage(createRepository(), {
      knowledgeRepository,
      knowledgeCapability: editorCapability,
      onNavigate: vi.fn()
    });
    await screen.findAllByText("Watchdog");
    await setWatchdogDebugValue(user);
    await user.click(screen.getByRole("button", { name: /启动预检/ }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    await screen.findByLabelText("产物与操作");
    expect(screen.queryByRole("button", { name: "沉淀为知识" })).not.toBeInTheDocument();
    unmount();

    // Terminal run but without knowledge:edit: no affordance.
    const terminalRepo = createRepository({
      getRun: vi.fn(async () => run({ id: "run-terminal", status: "failed", failureCode: "transfer-failed" }))
    });
    renderPage(terminalRepo, {
      knowledgeRepository,
      knowledgeCapability: viewerCapability,
      onNavigate: vi.fn(),
      initialRunId: "run-terminal"
    });
    await waitFor(() => expect(terminalRepo.getRun).toHaveBeenCalledWith("run-terminal"));
    await screen.findByLabelText("运行摘要");
    expect(screen.queryByRole("button", { name: "沉淀为知识" })).not.toBeInTheDocument();
  });

  it("hides promotion when parameter management is unpublished while preserving the run result", async () => {
    const repository = createRepository({ getRun: vi.fn(async () => run({ id: "run-verified", status: "verified" })) });
    renderPage(repository, {
      canPromoteToDrafts: true,
      canOpenParameters: false,
      onNavigate: vi.fn(),
      initialRunId: "run-verified"
    });
    expect(await screen.findByRole("heading", { name: "本次参数变更 · 1 项" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "晋升为草稿" })).not.toBeInTheDocument();
    expect(repository.promoteToDrafts).not.toHaveBeenCalled();
  });

  it("offers 晋升为草稿 on a verified ordinary run and hands off to the workbench", async () => {
    const user = userEvent.setup({ delay: null });
    const verifiedRun = run({
      id: "run-verified",
      status: "verified",
      deviceId: "bridge:bridge-1",
      targetRef: "device-serial-1"
    });
    const repository = createRepository({
      getRun: vi.fn(async () => verifiedRun),
      promoteToDrafts: vi.fn(async () => ({
        runId: "run-verified",
        status: "verified" as const,
        drafts: [{ bindingId: "binding-1", draftId: "draft-1", outcome: "created" as const }],
        workbenchHref: "/parameters?project=project-1"
      }))
    });
    const onNavigate = vi.fn();

    renderPage(repository, {
      canPromoteToDrafts: true,
      onNavigate,
      initialRunId: "run-verified"
    });

    await waitFor(() => expect(repository.getRun).toHaveBeenCalledWith("run-verified"));
    await user.click(await screen.findByRole("button", { name: "晋升为草稿" }));

    await waitFor(() =>
      expect(repository.promoteToDrafts).toHaveBeenCalledWith({
        runId: "run-verified",
        bindingIds: ["binding-1"]
      })
    );
    expect(onNavigate).toHaveBeenCalledWith("/parameters?project=project-1");
  });

  it("asks for acknowledgement before promoting an unverifiable run", async () => {
    const user = userEvent.setup({ delay: null });
    const unverifiableRun = run({
      id: "run-unverifiable",
      status: "unverifiable"
    });
    const repository = createRepository({
      getRun: vi.fn(async () => unverifiableRun),
      promoteToDrafts: vi.fn(async () => ({
        runId: "run-unverifiable",
        status: "unverifiable" as const,
        drafts: [{ bindingId: "binding-1", draftId: "draft-1", outcome: "created" as const }],
        workbenchHref: "/parameters?project=project-1"
      }))
    });
    const onNavigate = vi.fn();

    renderPage(repository, {
      canPromoteToDrafts: true,
      onNavigate,
      initialRunId: "run-unverifiable"
    });

    await user.click(await screen.findByRole("button", { name: "晋升为草稿" }));
    const dialog = await screen.findByRole("dialog");
    expect(repository.promoteToDrafts).not.toHaveBeenCalled();
    const confirm = within(dialog).getByRole("button", { name: "晋升为草稿" });
    expect(confirm).toBeDisabled();
    await user.click(within(dialog).getByRole("checkbox"));
    await user.click(confirm);

    await waitFor(() =>
      expect(repository.promoteToDrafts).toHaveBeenCalledWith({
        runId: "run-unverifiable",
        bindingIds: ["binding-1"],
        unverifiableAcknowledged: true
      })
    );
    expect(onNavigate).toHaveBeenCalledWith("/parameters?project=project-1");
  });

  it("hides 晋升为草稿 for contradicted, failed, restore-baseline, and users without promote permission", async () => {
    const onNavigate = vi.fn();

    const { unmount } = renderPage(
      createRepository({
        getRun: vi.fn(async () => run({ id: "run-contradicted", status: "contradicted" }))
      }),
      { canPromoteToDrafts: true, onNavigate, initialRunId: "run-contradicted" }
    );
    await waitFor(() => expect(screen.getByRole("region", { name: "本次参数变更" })).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "晋升为草稿" })).not.toBeInTheDocument();
    unmount();

    const failedRepo = createRepository({
      getRun: vi.fn(async () => run({ id: "run-failed", status: "failed", failureCode: "transfer-failed" }))
    });
    const failedView = renderPage(failedRepo, {
      canPromoteToDrafts: true,
      onNavigate,
      initialRunId: "run-failed"
    });
    await waitFor(() => expect(failedRepo.getRun).toHaveBeenCalledWith("run-failed"));
    expect(screen.queryByRole("button", { name: "晋升为草稿" })).not.toBeInTheDocument();
    failedView.unmount();

    const restoreRepo = createRepository({
      getRun: vi.fn(async () =>
        run({ id: "run-restore", status: "verified", purpose: "restore-baseline" })
      )
    });
    const restoreView = renderPage(restoreRepo, {
      canPromoteToDrafts: true,
      onNavigate,
      initialRunId: "run-restore"
    });
    await waitFor(() => expect(restoreRepo.getRun).toHaveBeenCalledWith("run-restore"));
    expect(screen.queryByRole("button", { name: "晋升为草稿" })).not.toBeInTheDocument();
    restoreView.unmount();

    const verifiedRepo = createRepository({
      getRun: vi.fn(async () => run({ id: "run-verified", status: "verified" }))
    });
    renderPage(verifiedRepo, { canPromoteToDrafts: false, onNavigate, initialRunId: "run-verified" });
    await waitFor(() => expect(verifiedRepo.getRun).toHaveBeenCalledWith("run-verified"));
    expect(screen.queryByRole("button", { name: "晋升为草稿" })).not.toBeInTheDocument();
  });

  it("surfaces a promotion failure without navigating away", async () => {
    const user = userEvent.setup({ delay: null });
    const repository = createRepository({
      getRun: vi.fn(async () => run({ id: "run-verified", status: "verified" })),
      promoteToDrafts: vi.fn(async () => {
        throw new Error("该参数已有未提交草稿");
      })
    });
    const onNavigate = vi.fn();

    renderPage(repository, {
      canPromoteToDrafts: true,
      onNavigate,
      initialRunId: "run-verified"
    });

    await user.click(await screen.findByRole("button", { name: "晋升为草稿" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/晋升为草稿失败:该参数已有未提交草稿/);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("surfaces a distillation failure without navigating away", async () => {
    const user = userEvent.setup({ delay: null });
    const repository = createRepository({
      getRun: vi.fn(async () => run({ id: "run-terminal", status: "contradicted" }))
    });
    const knowledgeRepository = {
      distillFromReloadRun: vi.fn(async () => {
        throw new Error("重载运行不可读");
      })
    } as unknown as KnowledgeRepository;
    const onNavigate = vi.fn();

    renderPage(repository, {
      knowledgeRepository,
      knowledgeCapability: { userId: "u-1", canView: true, canEdit: true, canManage: false },
      onNavigate,
      initialRunId: "run-terminal"
    });

    await user.click(await screen.findByRole("button", { name: "沉淀为知识" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/沉淀为知识失败:重载运行不可读/);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("renders a navigable upgrade control when deploy fails with bridge-upgrade-required", async () => {
    const user = userEvent.setup({ delay: null });
    const { WiseEffApiError } = await import("@/infrastructure/http/apiClient");
    const repository = createRepository({
      deployRun: vi.fn(async () => {
        throw new WiseEffApiError(
          "VALIDATION_FAILED",
          "Device bridge is missing required RPC methods. Upgrade from /api/v1/device-bridges/releases.",
          {
            code: "bridge-upgrade-required",
            releasesPath: "/api/v1/device-bridges/releases"
          },
          "req-upgrade"
        );
      })
    });
    renderPage(repository);
    await screen.findAllByText("Watchdog");
    await fillDeployFields(user);
    await setWatchdogDebugValue(user);
    await user.click(screen.getByRole("button", { name: /启动预检/ }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认部署" }));
    const upgradeLink = await screen.findByRole("link", { name: /下载或升级 Bridge/ });
    expect(upgradeLink).toHaveAttribute("href", "/node-debugging");
    expect(within(dialog).getByText("/api/v1/device-bridges/releases")).toBeInTheDocument();
  });
});
