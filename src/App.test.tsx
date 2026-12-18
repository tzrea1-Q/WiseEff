import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";

vi.mock("@/features/agent/XiaozeRuntimeSlot", () => ({ XiaozeRuntimeSlot: () => null }));
vi.mock("@/features/agent/XiaozeInsightsBanner", () => ({
  XiaozeProactiveInsights: () => null
}));

vi.mock("@copilotkit/react-core/v2", () => ({
  useAgentContext: vi.fn()
}));

// These shell tests keep publication open; workflowPublicationRouting tests its policy.
vi.mock("@/infrastructure/http/workflowPublicationClient", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/infrastructure/http/workflowPublicationClient")>();
  const { createMockWorkflowPublicationClient } = await import("@/infrastructure/mock/mockWorkflowPublicationClient");
  return { ...actual, createWorkflowPublicationClient: createMockWorkflowPublicationClient };
});

import { existsSync, readFileSync } from "node:fs";
import * as XLSX from "xlsx";
import App from "./App";
import * as appRuntime from "./app/appRuntime";
import * as appRoutes from "./app/routes";
import { currentSharedOperationSession } from "@/application/project-configuration/sharedOperationSession";
import { reportUnsavedParameterWork, resetUnsavedParameterWork } from "@/application/parameters/unsavedParameterWork";
import { appReducer } from "@/application/state/appState";
import { initialState } from "@/infrastructure/mock/prototypeState";
import { platformRoles } from "@/domain/users/types";
import {
  declarationFor,
  declarationsFor,
  hasAtRule,
  hasRule,
  readStylesheet,
  rulesFor
} from "./test/cssAssertions";
import { expandModuleTreeNode, selectModuleTreeFilter } from "./test/moduleTreeTestHelpers";
import { selectControlOption } from "./test/selectControlOption";
import { preloadRoutePages } from "./test/preloadRoutePages";
import { RoutePageBoundary } from "@/app/routes";
import { lazy, type ReactElement } from "react";
import {
  TEST_ADMIN_AUTH,
  createTestAuthClient,
  createTestAppPorts,
  createTestConfigSetList,
  createTestDebuggingGateway,
  createTestLogAnalysisRepository,
  createTestParameterRepository,
  createTestParameterTopologyRepository,
  createTestUserGovernanceActions,
  renderApp
} from "./test/harness";
import { createApiClient, WiseEffApiError } from "@/infrastructure/http/apiClient";
import type { ParameterTopologyRepository } from "@/application/ports/ParameterTopologyRepository";
import { clearLocalAuthToken, createAuthClient, readLocalAuthToken, writeLocalAuthToken } from "@/infrastructure/http/authClient";
import * as projectAdminClient from "@/infrastructure/http/parameterAdminClient";
import { createDebuggingAdminClient } from "@/infrastructure/http/debuggingAdminClient";
import { SettingsFormPage } from "@/components/layout/SettingsFormPage";
import { ModalDialog } from "@/components/common/ModalDialog";

const userState = { ...initialState, activeRoleId: "user", changeRequests: [] };
const committerState = { ...initialState, activeRoleId: "committer" };
const adminState = { ...initialState, activeRoleId: "admin" };

beforeAll(preloadRoutePages, 60_000);

it.each([
  ["/parameter-submissions", "mine"],
  ["/parameter-review", "review"]
])("replaces a legacy %s bookmark without losing its encoded context", async (path, scope) => {
  const query = "projectId=missing%20project&module=A%2FB&request=req%2B1&memberRequest=file%2F1&legacyRequest=old%3D1&view=history&status=done&type=dts&organizationId=org%2B1";
  window.history.replaceState(null, "", `${path}?${query}&scope=wrong#detail%20anchor`);
  const historyLength = window.history.length;
  renderApp({ initialAppState: adminState });
  await waitFor(() => expect(window.location.pathname + window.location.search + window.location.hash)
    .toBe(`/parameter-changes?${query}&scope=${scope}#detail%20anchor`));
  expect(window.history.length).toBe(historyLength);
});

it("replaces an old history entry and restores it on forward navigation", async () => {
  window.history.replaceState(null, "", "/parameter-home");
  renderApp({ initialAppState: adminState });
  act(() => {
    window.history.pushState(null, "", "/parameter-review?project=aurora&request=missing#detail");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await waitFor(() => expect(window.location.pathname + window.location.search + window.location.hash)
    .toBe("/parameter-changes?project=aurora&request=missing&scope=review#detail"));
  window.history.back();
  await waitFor(() => expect(window.location.pathname).toBe("/parameter-home"));
  window.history.forward();
  await waitFor(() => expect(window.location.pathname + window.location.hash).toBe("/parameter-changes#detail"));
  expect(new URLSearchParams(window.location.search).get("request")).toBe("missing");
  expect(new URLSearchParams(window.location.search).get("scope")).toBe("review");
});

it("replaces legacy module bookmarks and restores governance tabs on browser Back", async () => {
  window.history.replaceState(null, "", "/parameter-admin/modules/queue?q=power");
  const historyLength = window.history.length;
  render(<App runtimeMode="mock" initialAppState={adminState} />);
  await screen.findByRole("tab", { name: "来源识别" }, { timeout: 4_000 });
  await waitFor(() => expect(window.location.pathname + window.location.search).toBe("/parameter-admin/modules?q=power&tab=queue"));
  expect(window.history.length).toBe(historyLength);
  expect(screen.getByRole("tab", { name: "来源识别" })).toHaveAttribute("aria-selected", "true");
  await userEvent.click(screen.getByRole("tab", { name: "历史注册表" }));
  await waitFor(() => expect(window.location.search).toBe("?q=power&tab=registry"));
  expect(window.history.length).toBe(historyLength + 1);
  window.history.back();
  await waitFor(() => {
    expect(window.location.search).toBe("?q=power&tab=queue");
    expect(screen.getByRole("tab", { name: "来源识别" })).toHaveAttribute("aria-selected", "true");
  });
});

it("waits for the settings leave dialog before changing a shell route", async () => {
  window.history.replaceState(null, "", "/organization/settings");
  renderApp({ initialAppState: adminState });
  render(<SettingsFormPage label="未保存设置" dirty onSave={vi.fn()} onDiscard={vi.fn()}>未保存的草稿</SettingsFormPage>);
  fireEvent.click(within(screen.getByRole("navigation", { name: "主导航" })).getByRole("link", { name: "项目参数" }));
  expect(window.location.pathname).toBe("/organization/settings");
  fireEvent.click(within(screen.getByRole("dialog", { name: "放弃未保存的更改？" })).getByRole("button", { name: "继续编辑" }));
  expect(window.location.pathname).toBe("/organization/settings");
  fireEvent.click(within(screen.getByRole("navigation", { name: "主导航" })).getByRole("link", { name: "项目参数" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "放弃并离开" }));
  await waitFor(() => expect(window.location.pathname).toBe("/parameters"));
});

it("keeps the current page until an asynchronous browser-back guard is resolved", async () => {
  window.history.replaceState(null, "", "/organization/settings");
  renderApp({ initialAppState: adminState });
  fireEvent.click(await screen.findByRole("link", { name: "成员与权限" }));
  render(<SettingsFormPage label="未保存设置" dirty onSave={vi.fn()} onDiscard={vi.fn()}>未保存的草稿</SettingsFormPage>);
  window.history.back();
  const dialog = await screen.findByRole("dialog", { name: "放弃未保存的更改？" });
  expect(screen.getByRole("table", { name: "组织成员" })).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole("button", { name: "继续编辑" }));
  await waitFor(() => expect(window.location.pathname).toBe("/organization/members"));
  window.history.back();
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "放弃并离开" }));
  await screen.findByRole("region", { name: "组织档案" });
  expect(window.location.pathname).toBe("/organization/settings");
});

it("restores the settings URL after cancelling Back across a history entry created without navigation metadata", async () => {
  window.history.replaceState(null, "", "/organization/settings");
  renderApp({ initialAppState: adminState });
  fireEvent.click(await screen.findByRole("link", { name: "成员与权限" }));
  window.history.pushState(null, "", "/organization/members?search=member");
  fireEvent.click(within(screen.getByRole("navigation", { name: "组织管理范围" })).getByRole("link", { name: "组织资料" }));
  await screen.findByRole("region", { name: "组织档案" });
  render(<SettingsFormPage label="未保存设置" dirty onSave={vi.fn()} onDiscard={vi.fn()}>保留未保存的草稿</SettingsFormPage>);

  window.history.back();
  const dialog = await screen.findByRole("dialog", { name: "放弃未保存的更改？" });
  expect(window.location.search).toBe("?search=member");
  fireEvent.click(within(dialog).getByRole("button", { name: "继续编辑" }));

  await waitFor(() => expect(window.location.pathname + window.location.search).toBe("/organization/settings"));
  expect(screen.getByRole("region", { name: "组织档案" })).toBeInTheDocument();
  expect(screen.getByText("保留未保存的草稿")).toBeInTheDocument();
});

it("lets a newer browser Back supersede shell navigation waiting on the same leave dialog", async () => {
  window.history.replaceState(null, "", "/organization/settings?previous=1");
  renderApp({ initialAppState: adminState });
  fireEvent.click(await screen.findByRole("link", { name: "成员与权限" }));
  const dirtyForm = render(<SettingsFormPage label="未保存设置" dirty onSave={vi.fn()} onDiscard={vi.fn()}>未保存的草稿</SettingsFormPage>);
  fireEvent.click(within(screen.getByRole("navigation", { name: "组织管理范围" })).getByRole("link", { name: "组织资料" }));
  const dialog = screen.getByRole("dialog", { name: "放弃未保存的更改？" });

  window.history.back();
  await waitFor(() => expect(window.location.search).toBe("?previous=1"));
  fireEvent.click(within(dialog).getByRole("button", { name: "放弃并离开" }));

  await screen.findByRole("region", { name: "组织档案" });
  expect(window.location.pathname + window.location.search).toBe("/organization/settings?previous=1");
  dirtyForm.unmount();
  window.history.forward();
  await screen.findByRole("table", { name: "组织成员" });
  expect(window.location.pathname).toBe("/organization/members");
});

it("guards synthetic route synchronization and preserves the next native Back guard", async () => {
  window.history.replaceState(null, "", "/organization/settings");
  renderApp({ initialAppState: adminState });
  await screen.findByRole("region", { name: "组织档案" });
  render(<SettingsFormPage label="未保存设置" dirty onSave={vi.fn()} onDiscard={vi.fn()}>未保存的草稿</SettingsFormPage>);
  window.history.pushState(null, "", "/organization/members");
  window.dispatchEvent(new PopStateEvent("popstate"));
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "继续编辑" }));
  await waitFor(() => expect(window.location.pathname).toBe("/organization/settings"));
  expect(screen.getByRole("region", { name: "组织档案" })).toBeInTheDocument();

  window.history.pushState(null, "", "/organization/members");
  window.dispatchEvent(new PopStateEvent("popstate"));
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "放弃并离开" }));
  await screen.findByRole("table", { name: "组织成员" });
  window.history.back();
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "继续编辑" }));
  await waitFor(() => expect(window.location.pathname).toBe("/organization/members"));
});

it("keeps pending synthetic navigation guarded when another push changes its query", async () => {
  window.history.replaceState(null, "", "/organization/settings");
  renderApp({ initialAppState: adminState });
  await screen.findByRole("region", { name: "组织档案" });
  render(<SettingsFormPage label="未保存设置" dirty onSave={vi.fn()} onDiscard={vi.fn()}>保留未保存的草稿</SettingsFormPage>);
  act(() => {
    window.history.pushState(null, "", "/organization/members");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  const dialog = await screen.findByRole("dialog", { name: "放弃未保存的更改？" });
  act(() => {
    window.history.pushState(null, "", "/organization/members?second=1");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  expect(screen.getByRole("region", { name: "组织档案" })).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole("button", { name: "继续编辑" }));
  await waitFor(() => expect(window.location.pathname + window.location.search).toBe("/organization/settings"));
  expect(screen.getByText("保留未保存的草稿")).toBeInTheDocument();
});

it("keeps the current route when a settings form rejects shell navigation", async () => {
  window.history.replaceState(null, "", "/organization/settings");
  renderApp({ initialAppState: adminState });
  const rejectLeave = (event: Event) => event.preventDefault();
  window.addEventListener("wiseeff:settings-before-leave", rejectLeave);
  try {
    fireEvent.click(await screen.findByRole("link", { name: "成员与权限" }));
    expect(window.location.pathname).toBe("/organization/settings");
  } finally {
    window.removeEventListener("wiseeff:settings-before-leave", rejectLeave);
  }
});

it("restores browser history when a settings form rejects back navigation", async () => {
  window.history.replaceState(null, "", "/organization/settings");
  renderApp({ initialAppState: adminState });
  fireEvent.click(await screen.findByRole("link", { name: "成员与权限" }));
  expect(window.location.pathname).toBe("/organization/members");
  const rejectLeave = (event: Event) => event.preventDefault();
  window.addEventListener("wiseeff:settings-before-leave", rejectLeave);
  const go = vi.spyOn(window.history, "go");
  try {
    window.history.back();
    await waitFor(() => expect(go).toHaveBeenCalledWith(1));
    await waitFor(() => expect(window.location.pathname).toBe("/organization/members"));
    expect(screen.getByRole("table", { name: "组织成员" })).toBeInTheDocument();
  } finally {
    window.removeEventListener("wiseeff:settings-before-leave", rejectLeave);
  }
});

it("loads live projects without querying project initialization state", async () => {
  window.history.replaceState(null, "", "/parameters");
  let resolveProjects!: (projects: typeof initialState.configDraft.projects) => void;
  const projects = new Promise<typeof initialState.configDraft.projects>((resolve) => { resolveProjects = resolve; });
  const repository = createTestParameterRepository({ listProjects: vi.fn(() => projects) });
  const previewSnapshot = vi.fn();
  render(<App runtimeMode="api" initialAppState={userState}
    authClient={createTestAuthClient("user")} parameterRepository={repository}
    parameterCatalogRepository={createTestAppPorts().parameterCatalogRepository}
    logAnalysisRepository={createTestLogAnalysisRepository()}
    parameterInitializationRepository={{ previewSnapshot }} />);
  await waitFor(() => expect(repository.listProjects).toHaveBeenCalled());
  expect(previewSnapshot).not.toHaveBeenCalled();
  await act(async () => {
    resolveProjects([{ ...initialState.configDraft.projects[0], id: "live-only-project" }]);
    await projects;
  });
  await waitFor(() => expect(screen.getByRole("combobox", { name: "项目" })).toBeInTheDocument());
  expect(previewSnapshot).not.toHaveBeenCalled();
});

it.each(["available", "refresh-failed", "not-visible"])("resyncs authorized projects after creation in the same session (%s)", async (outcome) => {
  const created = { id: "nova", name: "Nova", code: "NOVA" };
  const existing = { id: "aurora", name: "Aurora", code: "AUR" };
  const projects = [existing];
  const createProject = vi.fn(async () => {
    if (outcome === "available") projects.push(created);
    return created;
  });
  const listProjects = vi.fn(async () => {
    if (createProject.mock.calls.length && outcome === "refresh-failed") throw new Error("offline");
    return [...projects];
  });
  const parameterRepository = createTestParameterRepository({ listProjects, listDrafts: vi.fn().mockResolvedValue([]) });
  const parameterCatalogRepository = createTestAppPorts().parameterCatalogRepository;
  const adminClient = vi.spyOn(projectAdminClient, "createParameterAdminClient").mockReturnValue({
    createProject, listProjects: vi.fn(async () => projects.map(project => ({ ...project, status: "initialized" })))
  } as unknown as projectAdminClient.ParameterAdminClient);
  try {
    renderApp({ path: "/parameter-admin/projects", runtimeMode: "api", initialAppState: adminState,
      ports: { authClient: createTestAuthClient("admin"), parameterRepository, parameterCatalogRepository,
        parameterTopologyRepository: createManagedProjectTopology("aurora") } });
    const actions = await screen.findByRole("group", { name: "项目清单操作" });
    fireEvent.click(within(actions).getByRole("button", { name: "新建项目" }));
    const form = within(await screen.findByRole("dialog", { name: "新项目参数初始化" }));
    fireEvent.change(form.getByLabelText("项目名称"), { target: { value: "Nova" } });
    fireEvent.change(form.getByLabelText("项目代号"), { target: { value: "NOVA" } });
    fireEvent.click(form.getByRole("button", { name: "下一步" }));
    fireEvent.click(form.getByLabelText(/^从零开始/));
    fireEvent.click(form.getByRole("button", { name: "下一步" }));
    const before = listProjects.mock.calls.length;
    fireEvent.click(form.getByRole("button", { name: "确认创建项目" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "新项目参数初始化" })).not.toBeInTheDocument());
    expect(createProject).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ...created, seed: expect.objectContaining({ emptyLibrary: true, bindingSnapshots: [] })
    }));
    expect(listProjects.mock.calls.length).toBeGreaterThan(before);
    if (outcome !== "available") {
      expect(await screen.findByText("Nova 已创建，项目列表尚未同步。请刷新页面，无需重复创建。")).toBeInTheDocument();
      expect(parameterRepository.listDrafts).not.toHaveBeenCalledWith("nova");
      return;
    }
    expect(await screen.findByRole("button", { name: "配置工作台 Nova" })).toBeVisible();
    fireEvent.click(within(screen.getByRole("navigation", { name: "主导航" })).getByRole("link", { name: "项目参数" }));
    await changeSelectValue(await screen.findByRole("combobox", { name: "项目" }), "Nova");
    await waitFor(() => expect(parameterRepository.listDrafts).toHaveBeenCalledWith("nova"));
    await waitFor(() => expect(parameterCatalogRepository.listProtectedProjectBindings).toHaveBeenCalledWith("nova"));
  } finally {
    adminClient.mockRestore();
  }
});

it("does not request source previews on login or logout", async () => {
  window.history.replaceState(null, "", "/parameters");
  const previewSnapshot = vi.fn();
  const authClient = { getCurrentAuthContext: vi.fn(async () => ({
    user: { id: "u-xu-yun", organizationId: "org-chargelab", name: "Xu Yun", title: "Owner", isActive: true },
    organization: { id: "org-chargelab", name: "ChargeLab" }, roles: [{ projectId: null, roleId: "admin" }],
    permissions: ["admin:access", "parameter:view", "parameter:review"]
  })), logout: vi.fn(async () => {}) };
  render(<App runtimeMode="api" initialAppState={adminState} authClient={authClient}
    parameterRepository={createTestParameterRepository()} parameterCatalogRepository={createTestAppPorts().parameterCatalogRepository}
    logAnalysisRepository={createTestLogAnalysisRepository()}
    parameterInitializationRepository={{ previewSnapshot }} />);
  fireEvent.click(await screen.findByRole("button", { name: /打开用户菜单$/ }));
  fireEvent.click(screen.getByRole("button", { name: "退出登录" }));
  expect(await screen.findByRole("heading", { name: "登录雷泽" })).toBeInTheDocument();
  expect(previewSnapshot).not.toHaveBeenCalled();
});

it("checks the new session when an older logout finishes after a new login", async () => {
  let finishLogout!: () => void;
  const revocation = new Promise<void>(resolve => { finishLogout = resolve; });
  const authClient = { ...createTestAuthClient("admin"), logout: vi.fn(() => revocation) };
  writeLocalAuthToken("previous-session");
  try {
    renderApp({ path: "/parameter-home", runtimeMode: "api", initialAppState: adminState, ports: { authClient } });
    fireEvent.click(await screen.findByRole("button", { name: /打开用户菜单$/ }));
    fireEvent.click(screen.getByRole("button", { name: "退出登录" }));
    expect(authClient.logout).toHaveBeenCalledOnce();
    const previousChecks = vi.mocked(authClient.getCurrentAuthContext).mock.calls.length;
    writeLocalAuthToken("next-session");
    await act(async () => finishLogout());
    await waitFor(() => expect(vi.mocked(authClient.getCurrentAuthContext).mock.calls.length).toBeGreaterThan(previousChecks));
    expect(readLocalAuthToken()).toBe("next-session");
    expect(await screen.findByRole("button", { name: /打开用户菜单$/ })).toBeInTheDocument();
  } finally {
    finishLogout();
    clearLocalAuthToken();
  }
});

function parameterAdminNavGroup(sidebar: HTMLElement): HTMLElement {
  const label = Array.from(sidebar.querySelectorAll(".nav-group-label")).find((node) => node.textContent === "参数管理");
  const group = label?.closest(".nav-group");
  if (!(group instanceof HTMLElement)) {
    throw new Error("parameter management nav group not found");
  }
  return group;
}

const apiParameter = {
  ...initialState.parameters[0],
  id: `${initialState.activeProjectId}-api-runtime-param`,
  projectId: initialState.activeProjectId,
  name: "api_runtime_voltage_limit"
};
const apiProject = {
  id: initialState.activeProjectId,
  name: "API Runtime Project",
  code: "API-RUN"
};
const apiDebugDevice = {
  id: "api-debug-device",
  name: "API Debug Device",
  firmware: "v1.0.0",
  status: "online" as const,
  lastSeenAt: "2026-05-25T08:00:00.000Z"
};
const apiDebugParameter = {
  ...initialState.debugParameters[0],
  id: "api-debug-param",
  name: "api_debug_runtime_parameter",
  projectId: initialState.activeProjectId
};

/** Mount the one seeded DTS fixture on the app project under test. */
function createManagedProjectTopology(projectId: string): ParameterTopologyRepository {
  const fixture = createTestParameterTopologyRepository();
  return createTestParameterTopologyRepository({
    getTopology: vi.fn<ParameterTopologyRepository["getTopology"]>(async (requestedProject, configSetId, revision, view, options) => {
      const owner = requestedProject === projectId ? "project-teaching" : requestedProject;
      const tree = await fixture.getTopology(owner, configSetId, revision, view, options);
      return { ...tree, projectId: requestedProject };
    }),
    listBindings: vi.fn<ParameterTopologyRepository["listBindings"]>(async (requestedProject, revision) => {
      if (requestedProject !== projectId || revision !== "revision-teaching-1") return [];
      return fixture.listBindings("project-teaching", revision);
    })
  });
}

function createAppDebuggingGateway(
  overrides: Parameters<typeof createTestDebuggingGateway>[0] = {}
) {
  const gateway = createTestDebuggingGateway({
    listDevices: vi.fn().mockResolvedValue([apiDebugDevice]),
    listParameters: vi.fn().mockResolvedValue([apiDebugParameter]),
    ...overrides
  });
  // Historical App-shell API stubs omitted listRuntimeNodes, so hydration used
  // listParameters. Keep that unless a test explicitly supplies the newer method.
  if (!Object.prototype.hasOwnProperty.call(overrides, "listRuntimeNodes")) {
    delete gateway.listRuntimeNodes;
  }
  return gateway;
}

function createAppDebuggingAdminApiMock() {
  const seedNode = {
    id: "node-1",
    projectId: "aurora",
    name: "Fast charge current",
    description: "Node",
    module: "Battery",
    enabled: true,
    bindings: [{ protocol: "hdc", nodePath: "/sys/hdc/current", accessMode: "RW", enabled: true }]
  };

  return {
    seedNode,
    get: vi.fn().mockResolvedValue({ items: [seedNode] }),
    post: vi.fn().mockResolvedValue({ item: seedNode }),
    patch: vi.fn().mockResolvedValue({ item: seedNode }),
    put: vi.fn()
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  localStorage.removeItem("wiseeff.sidebar.collapsed");
  localStorage.removeItem("wiseeff.localAuthToken");
  window.history.replaceState(null, "", "/");
});

function unauthenticatedProbeError(message: string) {
  return new WiseEffApiError("UNAUTHENTICATED", message, {}, "req-auth-probe");
}

function expectSelectValue(trigger: HTMLElement, value: string) {
  expect(trigger).toHaveAttribute("data-value", value);
}

async function changeSelectValue(trigger: HTMLElement, optionName: string | RegExp) {
  await userEvent.click(trigger);
  const option = screen.getAllByRole("option").find((item) => typeof optionName === "string"
    ? item.textContent === optionName || item.getAttribute("data-value") === optionName
    : optionName.test(item.textContent ?? ""));
  expect(option).toBeDefined();
  await userEvent.click(option!);
}

function findTableRowByText(text: string) {
  return Array.from(screen.getByRole("table").querySelectorAll<HTMLTableRowElement>("tbody tr")).find((row) =>
    row.textContent?.includes(text)
  ) as HTMLTableRowElement | undefined;
}

function stateForCurrentPath() {
  switch (window.location.pathname) {
    case "/parameter-review":
      return committerState;
    case "/parameter-admin":
    case "/parameter-admin/projects":
    case "/log-admin":
    case "/log-dashboard":
    case "/debugging-admin":
    case "/debugging-admin/nodes":
      return adminState;
    case "/logs":
    case "/debugging":
    case "/node-debugging":
    case "/parameter-submissions":
      return userState;
    default:
      return initialState;
  }
}

function renderAppForCurrentPath() {
  return renderApp({ initialAppState: stateForCurrentPath() });
}

describe("WiseEff app shell", { timeout: 20_000 }, () => {
  it.each(["/log-dashboard", "/log-dashboard?tab=records"])("redirects %s to the default log overview", async (path) => {
    window.history.replaceState(null, "", path);
    render(<App runtimeMode="mock" initialAppState={adminState} />);

    expect(await screen.findByTestId("log-admin-overview")).toBeInTheDocument();
    expect(window.location.pathname).toBe("/log-admin");
    expect(window.location.search).toBe("");
    expect(screen.getByRole("tab", { name: "概览" })).toHaveAttribute("aria-selected", "true");
  });

  it("keeps the former dashboard bookmark behind the log back-office administrator gate", () => {
    window.history.replaceState(null, "", "/log-dashboard");
    render(<App runtimeMode="mock" initialAppState={userState} />);

    expect(window.location.pathname).toBe("/log-admin");
    expect(screen.queryByTestId("log-admin-overview")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "无权访问该页面" })).toBeInTheDocument();
    expect(screen.getByText(/所需角色：管理员/)).toBeInTheDocument();
  });

  it.each(["/log-admin/skills/skill-charging", "/log-admin/skills/skill-charging/"])("leaves %s with its own workspace header", async (path) => {
    window.history.replaceState(null, "", path);
    render(<App runtimeMode="mock" initialAppState={adminState} />);
    expect(await screen.findByRole("heading", { name: "充电诊断", level: 1 }, { timeout: 4_000 })).toBeInTheDocument();
    const topbar = screen.getByRole("banner", { name: "页面栏" });
    expect(topbar.querySelector(".topbar-title")).not.toBeInTheDocument();
    expect(topbar.querySelector(".topbar-subtitle")).not.toBeInTheDocument();
    expect(within(topbar).getByRole("button", { name: /打开用户菜单$/ })).toBeInTheDocument();
    expect(screen.queryByText("编辑草稿、发布与查看版本")).not.toBeInTheDocument();
  });

  it("declares the WiseEff favicon assets in the document shell", () => {
    const indexHtml = readFileSync("index.html", "utf8");

    expect(indexHtml).toContain('<link rel="icon" type="image/svg+xml" href="/favicon.svg" />');
    expect(indexHtml).toContain('<link rel="apple-touch-icon" href="/wiseeff-icon.svg" />');
    expect(indexHtml).toContain('<meta name="theme-color" content="#003D9B" />');
    expect(existsSync("public/favicon.svg")).toBe(true);
    expect(existsSync("public/wiseeff-icon.svg")).toBe(true);

    const favicon = readFileSync("public/favicon.svg", "utf8");
    const fullIcon = readFileSync("public/wiseeff-icon.svg", "utf8");

    expect(favicon).toContain('aria-label="雷泽 favicon"');
    expect(favicon).toContain("#003D9B");
    expect(favicon).toContain('stroke-linecap="round"');
    expect(favicon).not.toContain("wiseeff-icon-spark");

    expect(fullIcon).toContain('aria-label="雷泽闪电水泽图标"');
    expect(fullIcon).toContain("wiseeff-icon-bolt");
    expect(fullIcon).toContain("wiseeff-icon-marsh-wave-tertiary");
    expect(fullIcon).toContain("#50DCFF");
  });

  it("does not render WiseAgent FAB in api mode", () => {
    window.history.replaceState(null, "", "/parameters");

    render(
      <App
        authClient={createTestAuthClient()}
        parameterRepository={createTestParameterRepository()}
        parameterTopologyRepository={createTestParameterTopologyRepository()}
        listParameterConfigSets={createTestConfigSetList()}
        runtimeMode="api"
      />
    );

    expect(screen.queryByLabelText("打开 WiseAgent")).not.toBeInTheDocument();
  });

  it("does not render Xiaoze or WiseAgent controls in mock mode", () => {
    renderApp({ initialAppState: userState, runtimeMode: "mock" });

    expect(screen.queryByLabelText("打开 WiseAgent")).not.toBeInTheDocument();
    expect(document.querySelector(".xiaoze-chat-toggle-anchor")).not.toBeInTheDocument();
  });

  it("shows the page loading fallback until a route chunk resolves", async () => {
    let resolvePage: (module: { default: () => ReactElement }) => void = () => undefined;
    const DeferredPage = lazy(() => new Promise<{ default: () => ReactElement }>((resolve) => { resolvePage = resolve; }));

    render(<RoutePageBoundary><DeferredPage /></RoutePageBoundary>);

    expect(screen.getByRole("status", { name: "正在加载页面…" })).toBeVisible();
    await act(async () => resolvePage({ default: () => <main aria-label="已加载页面" /> }));
    expect(screen.getByRole("main", { name: "已加载页面" })).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "正在加载页面…" })).not.toBeInTheDocument();
  });

  it("renders the WiseEff platform homepage on the home route after loading", async () => {
    window.history.replaceState(null, "", "/");

    renderAppForCurrentPath();

    expect(await screen.findByRole("main", { name: "雷泽首页" })).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "正在加载页面…" })).not.toBeInTheDocument();
    const homeRoot = document.querySelector(".linear-template-home");
    expect(screen.getAllByRole("main")).toHaveLength(1);
    expect(homeRoot).toBeInTheDocument();
    expect(homeRoot).toHaveClass("light-homepage");
    expect(homeRoot).toHaveAttribute("data-theme", "light");
    expect(homeRoot?.querySelector(".linear-logo-link .wiseeff-icon")).toBeInTheDocument();
    expect(homeRoot?.querySelector(".linear-logo-link .wiseeff-icon-bolt")).toBeInTheDocument();
    expect(homeRoot?.querySelector(".linear-logo-link .wiseeff-icon-marsh-wave-secondary")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "让业务流程更智能、更高效、更可控" })).toBeInTheDocument();
    expect(screen.queryByText("智能参数管理")).not.toBeInTheDocument();
    expect(document.querySelector(".topbar")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("打开 WiseAgent")).not.toBeInTheDocument();
  });

  it("hydrates the active user and role from the API auth context", async () => {
    window.history.replaceState(null, "", "/parameter-home");

    render(
      <App
        authClient={{
          getCurrentAuthContext: async () => ({
            user: {
              id: "u-api-admin",
              organizationId: "org-chargelab",
              name: "API Admin",
              email: "api-admin@chargelab.cn",
              title: "API Platform Owner",
              isActive: true
            },
            organization: { id: "org-chargelab", name: "ChargeLab" },
            roles: [{ projectId: null, roleId: "admin" }],
            permissions: ["admin:access"]
          })
        }}
        initialAppState={initialState}
        parameterRepository={createTestParameterRepository()}
        runtimeMode="api"
      />
    );

    expect(await screen.findByText("API Admin")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /打开用户菜单$/ }));
    expect(within(screen.getByRole("dialog", { name: "用户菜单" })).getByLabelText("当前用户角色")).toHaveTextContent("管理员");
  });

  it("shows local login when API auth context is unauthenticated and enters the app after login", async () => {
    const previousSession = currentSharedOperationSession();
    window.history.replaceState(null, "", "/parameter-home");
    window.localStorage.setItem("wiseeff.localAuthToken", "expired-token");
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes("/api/v1/me")) return Response.json({error:{code:"UNAUTHENTICATED",message:"Session is not active."}}, {status:401});
      if (String(url).includes("/api/v1/auth/local-config")) return Response.json({provider:"local",selfRegisterEnabled:false,hasLocalAdmin:true,evaluationOrganizationName:null});
      if (String(url).includes("/api/v1/auth/login")) return Response.json({
        token: "we_local_test",
        expiresAt: "2026-06-19T00:00:00.000Z",
        auth: {
          user: {
            id: "u-local",
            organizationId: "org-local",
            name: "Local Admin",
            username: "local.admin",
            title: "Owner",
            isActive: true
          },
          organization: { id: "org-local", name: "Local Org" },
          roles: [{ projectId: null, roleId: "admin" }],
          permissions: ["admin:access", "users:manage"]
        }
      });
      throw new Error(`Unexpected request: ${url}`);
    });
    const authClient = createAuthClient(createApiClient({baseUrl:"",fetchImpl:fetchImpl as typeof fetch}));

    renderApp({
      runtimeMode: "api",
      initialAppState: initialState,
      ports: { authClient, parameterRepository: createTestParameterRepository() }
    });

    expect(await screen.findByRole("heading", { name: "登录雷泽" })).toBeInTheDocument();
    const rejectedSession = currentSharedOperationSession();
    expect(rejectedSession).toBeGreaterThan(previousSession);
    expect(window.localStorage.getItem("wiseeff.localAuthToken")).toBeNull();
    fireEvent.change(screen.getByLabelText("用户名"), { target: { value: "local.admin" } });
    fireEvent.change(screen.getByLabelText("密码"), { target: { value: "strong-password" } });
    fireEvent.click(screen.getByRole("button", { name: "登录" }));

    expect(await screen.findByText("Local Admin")).toBeInTheDocument();
    expect(currentSharedOperationSession()).toBeGreaterThan(rejectedSession);
    expect(window.localStorage.getItem("wiseeff.localAuthToken")).toBe("we_local_test");
    expect(fetchImpl).toHaveBeenCalledWith(expect.stringContaining("/api/v1/auth/login"),expect.objectContaining({method:"POST",body:JSON.stringify({username:"local.admin",password:"strong-password"})}));
  });

  it("shows registration guidance only while the registration form is active", async () => {
    window.history.replaceState(null, "", "/parameter-home");
    const authClient = {
      getCurrentAuthContext: vi.fn().mockRejectedValue(unauthenticatedProbeError("Session is not active.")),
      getLocalAuthConfig: vi.fn(async () => ({
        provider: "local" as const,
        selfRegisterEnabled: true,
        hasLocalAdmin: true,
        evaluationOrganizationName: "ChargeLab"
      })),
      register: vi.fn()
    };

    renderApp({
      runtimeMode: "api",
      initialAppState: initialState,
      ports: { authClient, parameterRepository: createTestParameterRepository() }
    });

    expect(await screen.findByRole("heading", { name: "登录雷泽" })).toBeInTheDocument();
    expect(screen.queryByText(/新账号将加入体验组织/)).not.toBeInTheDocument();
    expect(screen.queryByText("3–64 个字符，仅限字母、数字、点、下划线和连字符。")).not.toBeInTheDocument();
    expect(screen.getByLabelText("用户名")).not.toHaveAttribute("aria-describedby", "local-auth-username-hint");

    await userEvent.click(await screen.findByRole("tab", { name: "注册" }));

    expect(screen.getByText(/新账号将加入体验组织「ChargeLab」/)).toBeInTheDocument();
    expect(screen.getByText("3–64 个字符，仅限字母、数字、点、下划线和连字符。")).toBeInTheDocument();
    expect(screen.getByLabelText("用户名")).toHaveAttribute("aria-describedby", "local-auth-username-hint");
  });

  it("clears the stored token and shows login when the auth probe is rejected as unauthenticated", async () => {
    window.history.replaceState(null, "", "/parameter-home");
    window.localStorage.setItem("wiseeff.localAuthToken", "stale-token");
    const authClient = {
      getCurrentAuthContext: vi.fn().mockRejectedValue(unauthenticatedProbeError("Session is not active."))
    };

    renderApp({
      runtimeMode: "api",
      initialAppState: initialState,
      ports: { authClient, parameterRepository: createTestParameterRepository() }
    });

    expect(await screen.findByRole("heading", { name: "登录雷泽" })).toBeInTheDocument();
    expect(screen.queryByLabelText("页脚信息", { selector: "footer" })).not.toBeInTheDocument();
    expect(window.localStorage.getItem("wiseeff.localAuthToken")).toBeNull();
  });

  it("keeps the token and recovers through retry when the auth probe hits a network error", async () => {
    const previousSession = currentSharedOperationSession();
    window.history.replaceState(null, "", "/parameter-home");
    window.localStorage.setItem("wiseeff.localAuthToken", "live-token");
    const getCurrentAuthContext = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({
        user: {
          id: "u-api-admin",
          organizationId: "org-chargelab",
          name: "API Admin",
          email: "api-admin@chargelab.cn",
          title: "API Platform Owner",
          isActive: true
        },
        organization: { id: "org-chargelab", name: "ChargeLab" },
        roles: [{ projectId: null, roleId: "admin" }],
        permissions: ["admin:access"]
      });

    render(
      <App
        authClient={{ getCurrentAuthContext }}
        initialAppState={initialState}
        parameterRepository={createTestParameterRepository()}
        runtimeMode="api"
      />
    );

    expect(await screen.findByRole("heading", { name: "无法连接服务" })).toBeInTheDocument();
    expect(screen.queryByLabelText("页脚信息", { selector: "footer" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("用户名")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "登录" })).not.toBeInTheDocument();
    expect(window.localStorage.getItem("wiseeff.localAuthToken")).toBe("live-token");
    expect(currentSharedOperationSession()).toBe(previousSession);

    fireEvent.click(screen.getByRole("button", { name: "重试" }));

    expect(await screen.findByText("API Admin")).toBeInTheDocument();
    expect(window.localStorage.getItem("wiseeff.localAuthToken")).toBe("live-token");
    expect(getCurrentAuthContext).toHaveBeenCalledTimes(2);
  });

  it("shows the session-restore screen instead of an interactive login form while the probe is pending", () => {
    window.history.replaceState(null, "", "/parameter-home");
    const authClient = {
      getCurrentAuthContext: vi.fn().mockReturnValue(new Promise<never>(() => undefined))
    };

    renderApp({
      runtimeMode: "api",
      ports: { authClient, parameterRepository: createTestParameterRepository() }
    });

    expect(screen.queryByLabelText("用户名")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("密码")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "登录" })).not.toBeInTheDocument();
    expect(screen.getByRole("status", { name: "正在进入工作台" })).toBeInTheDocument();
    expect(document.querySelector(".app-shell-skeleton")).toBeInTheDocument();
    expect(screen.queryByLabelText("页脚信息", { selector: "footer" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "登录雷泽" })).not.toBeInTheDocument();
    expect(screen.queryByText("Xu Yun")).not.toBeInTheDocument();
    expect(screen.queryByText("Liu Min")).not.toBeInTheDocument();
  });

  it("shows a retryable connection error instead of the login form when the session probe fails at the network level", async () => {
    window.history.replaceState(null, "", "/parameter-home");
    const getCurrentAuthContext = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({
        user: {
          id: "u-api-admin",
          organizationId: "org-chargelab",
          name: "API Admin",
          email: "api-admin@chargelab.cn",
          title: "API Platform Owner",
          isActive: true
        },
        organization: { id: "org-chargelab", name: "ChargeLab" },
        roles: [{ projectId: null, roleId: "admin" }],
        permissions: ["admin:access"]
      });

    render(
      <App
        authClient={{ getCurrentAuthContext }}
        initialAppState={initialState}
        parameterRepository={createTestParameterRepository()}
        runtimeMode="api"
      />
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("无法连接服务");
    expect(screen.queryByRole("heading", { name: "登录雷泽" })).not.toBeInTheDocument();

    fireEvent.click(within(alert).getByRole("button", { name: "重试" }));

    expect(await screen.findByText("API Admin")).toBeInTheDocument();
    expect(getCurrentAuthContext).toHaveBeenCalledTimes(2);
  });

  it("routes structured auth rejections to the login form, not the connection-error state", async () => {
    window.history.replaceState(null, "", "/parameter-home");
    const authClient = {
      getCurrentAuthContext: vi
        .fn()
        .mockRejectedValue(new WiseEffApiError("UNAUTHENTICATED", "Session is not active.", {}, "req-auth-1"))
    };

    renderApp({
      runtimeMode: "api",
      initialAppState: initialState,
      ports: { authClient, parameterRepository: createTestParameterRepository() }
    });

    expect(await screen.findByRole("heading", { name: "登录雷泽" })).toBeInTheDocument();
    expect(screen.queryByText("无法连接服务")).not.toBeInTheDocument();
  });

  it("registers a local user account from the auth screen", async () => {
    window.history.replaceState(null, "", "/parameter-home");
    const authClient = {
      getCurrentAuthContext: vi.fn().mockRejectedValue(unauthenticatedProbeError("Authorization bearer token is required.")),
      register: vi.fn(async () => ({
        token: "we_local_registered",
        expiresAt: "2026-06-19T00:00:00.000Z",
        auth: {
          user: {
            id: "u-new-admin",
            organizationId: "org-chargelab",
            name: "New Admin",
            username: "new.admin",
            title: "software-user",
            isActive: true
          },
          organization: { id: "org-chargelab", name: "ChargeLab" },
          roles: [{ projectId: null, roleId: "software-user" }],
          permissions: ["parameter:edit"]
        }
      }))
    };

    renderApp({
      runtimeMode: "api",
      initialAppState: initialState,
      ports: { authClient, parameterRepository: createTestParameterRepository() }
    });

    await userEvent.click(await screen.findByRole("tab", { name: "注册" }));
    expect(screen.queryByRole("combobox", { name: "组织" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("姓名"), { target: { value: "New Admin" } });
    await changeSelectValue(screen.getByRole("combobox", { name: "角色" }), "Software User");
    fireEvent.change(screen.getByLabelText("用户名"), { target: { value: "new.admin" } });
    fireEvent.change(screen.getByLabelText("密码"), { target: { value: "strong-password" } });
    fireEvent.change(screen.getByLabelText("确认密码"), { target: { value: "strong-password" } });
    fireEvent.click(screen.getByRole("button", { name: "注册" }));

    expect(await screen.findByText("New Admin")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /打开用户菜单$/ }));
    expect(within(screen.getByRole("dialog", { name: "用户菜单" })).getByLabelText("当前用户角色")).toHaveTextContent("软件开发");
    expect(authClient.register).toHaveBeenCalledWith({
      name: "New Admin",
      username: "new.admin",
      roleId: "software-user",
      password: "strong-password"
    });
  });

  it("keeps committer self-registration on the auth screen while approval is pending", async () => {
    window.history.replaceState(null, "", "/parameter-home");
    const parameterRepository = createTestParameterRepository();
    const authClient = {
      getCurrentAuthContext: vi.fn().mockRejectedValue(unauthenticatedProbeError("Authorization bearer token is required.")),
      register: vi.fn(async () => ({
        status: "pending_approval" as const,
        user: {
          id: "u-new-committer",
          organizationId: "org-chargelab",
          name: "New Committer",
          username: "new.committer",
          title: "hardware-user",
          isActive: false
        },
        organization: { id: "org-chargelab", name: "ChargeLab" },
        requestedRoleId: "hardware-committer",
        assignedRoleId: "hardware-user"
      }))
    };

    render(<App authClient={authClient} initialAppState={initialState} parameterRepository={parameterRepository} runtimeMode="api" />);

    await userEvent.click(await screen.findByRole("tab", { name: "注册" }));
    fireEvent.change(screen.getByLabelText("姓名"), { target: { value: "New Committer" } });
    await changeSelectValue(screen.getByRole("combobox", { name: "角色" }), "Hardware Committer");
    fireEvent.change(screen.getByLabelText("用户名"), { target: { value: "new.committer" } });
    fireEvent.change(screen.getByLabelText("密码"), { target: { value: "strong-password" } });
    fireEvent.change(screen.getByLabelText("确认密码"), { target: { value: "strong-password" } });
    fireEvent.click(screen.getByRole("button", { name: "注册" }));

    const pendingNotice = (await screen.findByRole("heading", { name: "注册申请已提交" })).closest("section");
    expect(pendingNotice).not.toBeNull();
    expect(within(pendingNotice as HTMLElement).getAllByText(/Hardware Committer/).length).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { name: "注册雷泽" })).toBeInTheDocument();
    expect(screen.queryByLabelText("组织")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("姓名")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("角色")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("用户名")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("密码")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "注册" })).not.toBeInTheDocument();
    expect(screen.queryByText("New Committer")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /打开用户菜单$/ })).not.toBeInTheDocument();
    expect(parameterRepository.listProjects).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("tab", { name: "登录" }));
    expect(screen.getByRole("button", { name: "登录" })).toBeInTheDocument();
    expect(authClient.register).toHaveBeenCalledWith({
      name: "New Committer",
      username: "new.committer",
      roleId: "hardware-committer",
      password: "strong-password"
    });
  });

  it("does not offer Admin as a self-service registration role", async () => {
    window.history.replaceState(null, "", "/parameter-home");
    const authClient = {
      getCurrentAuthContext: vi.fn().mockRejectedValue(unauthenticatedProbeError("Authorization bearer token is required.")),
      register: vi.fn()
    };

    renderApp({
      runtimeMode: "api",
      initialAppState: initialState,
      ports: { authClient, parameterRepository: createTestParameterRepository() }
    });

    await userEvent.click(await screen.findByRole("tab", { name: "注册" }));
    const roleSelector = screen.getByRole("combobox", { name: "角色" });
    await userEvent.click(roleSelector);
    const roleLabels = screen.getAllByRole("option").map((option) => option.textContent);

    expect(roleLabels).toContain("Hardware Committer");
    expect(roleLabels).toContain("Software Committer");
    expect(roleLabels).not.toContain("Admin");
  });

  it("hides the register tab when local self-registration is disabled", async () => {
    window.history.replaceState(null, "", "/parameter-home");
    const authClient = {
      getCurrentAuthContext: vi.fn().mockRejectedValue(unauthenticatedProbeError("Authorization bearer token is required.")),
      getLocalAuthConfig: vi.fn(async () => ({
        provider: "local" as const,
        selfRegisterEnabled: false,
        hasLocalAdmin: true,
        evaluationOrganizationName: "ChargeLab"
      })),
      register: vi.fn()
    };

    renderApp({
      runtimeMode: "api",
      initialAppState: initialState,
      ports: { authClient, parameterRepository: createTestParameterRepository() }
    });

    expect(await screen.findByRole("heading", { name: "登录雷泽" })).toBeInTheDocument();
    // The login heading can render before the config effect runs; assert the hidden tab only after the config loaded.
    await waitFor(() => expect(authClient.getLocalAuthConfig).toHaveBeenCalled());
    expect(screen.queryByText(/新账号将加入体验组织/)).not.toBeInTheDocument();
    expect(screen.queryByText("3–64 个字符，仅限字母、数字、点、下划线和连字符。")).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "注册" })).not.toBeInTheDocument();
  });

  it("shows a bootstrap hint when no local Admin exists", async () => {
    window.history.replaceState(null, "", "/parameter-home");
    const authClient = {
      getCurrentAuthContext: vi.fn().mockRejectedValue(unauthenticatedProbeError("Authorization bearer token is required.")),
      getLocalAuthConfig: vi.fn(async () => ({
        provider: "local" as const,
        selfRegisterEnabled: true,
        hasLocalAdmin: false,
        evaluationOrganizationName: "ChargeLab"
      }))
    };

    renderApp({
      runtimeMode: "api",
      initialAppState: initialState,
      ports: { authClient, parameterRepository: createTestParameterRepository() }
    });

    expect(await screen.findByRole("heading", { name: "还没有管理员账号" })).toBeInTheDocument();
    expect(screen.getByText(/npm run admin:bootstrap/)).toBeInTheDocument();
  });

  it("changes the current password from the profile dialog", async () => {
    window.history.replaceState(null, "", "/parameter-home");
    const authClient = {
      getCurrentAuthContext: vi.fn(async () => ({
        user: {
          id: "u-api-admin",
          organizationId: "org-chargelab",
          name: "API Admin",
          email: "api-admin@chargelab.cn",
          title: "API Platform Owner",
          isActive: true
        },
        organization: { id: "org-chargelab", name: "ChargeLab" },
        roles: [{ projectId: null, roleId: "admin" }],
        permissions: ["admin:access", "users:manage"]
      })),
      updateCurrentUserProfile: vi.fn(async () => ({
        user: {
          id: "u-api-admin",
          organizationId: "org-chargelab",
          name: "API Admin",
          email: "api-admin@chargelab.cn",
          title: "API Platform Owner",
          isActive: true
        },
        organization: { id: "org-chargelab", name: "ChargeLab" },
        roles: [{ projectId: null, roleId: "admin" }],
        permissions: ["admin:access", "users:manage"]
      })),
      changePassword: vi.fn(async () => ({ ok: true as const }))
    };

    renderApp({
      runtimeMode: "api",
      initialAppState: adminState,
      ports: { authClient, parameterRepository: createTestParameterRepository() }
    });

    fireEvent.click(await screen.findByRole("button", { name: /打开用户菜单$/ }));
    fireEvent.click(screen.getByRole("button", { name: "个人资料" }));
    fireEvent.change(await screen.findByLabelText("当前密码"), { target: { value: "strong-password" } });
    fireEvent.change(screen.getByLabelText("新密码"), { target: { value: "newer-password" } });
    fireEvent.change(screen.getByLabelText("确认新密码"), { target: { value: "newer-password" } });
    fireEvent.click(screen.getByRole("button", { name: "更新密码" }));

    expect(await screen.findByText("密码已更新，其它会话已退出")).toBeInTheDocument();
    expect(authClient.changePassword).toHaveBeenCalledWith({
      currentPassword: "strong-password",
      newPassword: "newer-password"
    });
  });

  it("updates the current profile and logs out from the topbar menu", async () => {
    window.history.replaceState(null, "", "/parameter-home");
    sessionStorage.setItem("wiseeff.shared-switch:user:org:project:config","sensitive reason");
    sessionStorage.setItem("unrelated-session-value","keep");
    const authClient = {
      getCurrentAuthContext: vi.fn(async () => ({
        user: {
          id: "u-api-admin",
          organizationId: "org-chargelab",
          name: "API Admin",
          email: "api-admin@chargelab.cn",
          title: "API Platform Owner",
          isActive: true
        },
        organization: { id: "org-chargelab", name: "ChargeLab" },
        roles: [{ projectId: null, roleId: "admin" }],
        permissions: ["admin:access", "users:manage"]
      })),
      updateCurrentUserProfile: vi.fn(async () => ({
        user: {
          id: "u-api-admin",
          organizationId: "org-chargelab",
          name: "Renamed Admin",
          email: "api-admin@chargelab.cn",
          title: "Owner",
          isActive: true
        },
        organization: { id: "org-chargelab", name: "ChargeLab" },
        roles: [{ projectId: null, roleId: "admin" }],
        permissions: ["admin:access", "users:manage"]
      })),
      logout: vi.fn(async () => undefined)
    };

    renderApp({
      runtimeMode: "api",
      initialAppState: adminState,
      ports: { authClient, parameterRepository: createTestParameterRepository() }
    });

    fireEvent.click(await screen.findByRole("button", { name: /打开用户菜单$/ }));
    fireEvent.click(screen.getByRole("button", { name: "个人资料" }));
    const dialog = await screen.findByRole("dialog", { name: "个人资料" });
    expect(screen.queryByLabelText("用户菜单")).not.toBeInTheDocument();
    expect(dialog.closest(".topbar")).toBeNull();
    expect(screen.getByRole("button", { name: "取消" })).toHaveClass("profile-dialog__button--secondary");
    expect(screen.getByRole("button", { name: "保存" })).toHaveClass("profile-dialog__button--primary");
    expect(dialog).not.toHaveTextContent("显示称谓");
    fireEvent.change(screen.getByLabelText("姓名"), { target: { value: "Renamed Admin" } });
    fireEvent.change(screen.getByLabelText("职务"), { target: { value: "Owner" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(await screen.findAllByText("Renamed Admin")).not.toHaveLength(0);
    expect(authClient.updateCurrentUserProfile).toHaveBeenCalledWith({ name: "Renamed Admin", title: "Owner" });
    await waitFor(() => expect(screen.getByRole("button", { name: /打开用户菜单$/ })).toHaveFocus());

    fireEvent.click(screen.getByRole("button", { name: /打开用户菜单$/ }));
    fireEvent.click(screen.getByRole("button", { name: "退出登录" }));
    expect(await screen.findByRole("heading", { name: "登录雷泽" })).toBeInTheDocument();
    expect(authClient.logout).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem("wiseeff.shared-switch:user:org:project:config")).toBeNull();
    expect(sessionStorage.getItem("unrelated-session-value")).toBe("keep");sessionStorage.removeItem("unrelated-session-value");
  });

  it("continues logout when session storage access is denied",async()=>{
    window.history.replaceState(null,"","/parameter-home");
    const authClient={getCurrentAuthContext:vi.fn(async()=>({user:{id:"u-api-admin",organizationId:"org-chargelab",name:"API Admin",title:"Owner",isActive:true},organization:{id:"org-chargelab",name:"ChargeLab"},roles:[{projectId:null,roleId:"admin"}],permissions:["admin:access"]})),logout:vi.fn(async()=>undefined)};
    renderApp({runtimeMode:"api",initialAppState:adminState,ports:{authClient,parameterRepository:createTestParameterRepository()}});
    fireEvent.click(await screen.findByRole("button",{name:/打开用户菜单$/}));
    window.localStorage.setItem("wiseeff.localAuthToken","temporary-test-token");window.localStorage.setItem("unrelated-logout-test","keep");
    const denied=vi.spyOn(window,"sessionStorage","get").mockImplementation(()=>{throw new DOMException("denied","SecurityError");});
    try{fireEvent.click(screen.getByRole("button",{name:"退出登录"}));expect(await screen.findByRole("heading",{name:"登录雷泽"})).toBeInTheDocument();
      expect(authClient.logout).toHaveBeenCalledOnce();expect(window.localStorage.getItem("wiseeff.localAuthToken")).toBeNull();expect(window.localStorage.getItem("unrelated-logout-test")).toBe("keep");
    }finally{denied.mockRestore();window.localStorage.removeItem("unrelated-logout-test");}
  });

  it("routes user governance page mutations through injected API-mode actions", async () => {
    window.history.replaceState(null, "", "/user-permissions?foo=1");
    const userGovernanceActions = createTestUserGovernanceActions();

    render(
      <App
        initialAppState={adminState}
        runtimeMode="api"
        authClient={{
          getCurrentAuthContext: vi.fn(async () => ({
            user: {
              id: "u-xu-yun",
              organizationId: "org-chargelab",
              name: "Xu Yun",
              email: "xu@chargelab.cn",
              title: "Platform Owner",
              isActive: true
            },
            organization: { id: "org-chargelab", name: "ChargeLab" },
            roles: [{ projectId: null, roleId: "admin" }],
            permissions: ["admin:access", "users:manage"]
          }))
        }}
        parameterRepository={createTestParameterRepository()}
        parameterTopologyRepository={createTestParameterTopologyRepository()}
        listParameterConfigSets={createTestConfigSetList()}
        userGovernanceActions={userGovernanceActions}
      />
    );

    await waitFor(() => expect(window.location.pathname).toBe("/organization/members"));
    expect(window.location.search).toBe("?foo=1");

    const row = await screen.findByText("Liu Min").then((cell) => cell.closest("tr")!);
    fireEvent.click(within(row).getByRole("button", { name: "查看 Liu Min 的成员资料" }));
    const memberDialog = await screen.findByRole("dialog", { name: "Liu Min · 成员资料" });
    await userEvent.click(within(memberDialog).getByRole("tab", { name: "访问权限" }));
    await userEvent.click(within(memberDialog).getByRole("checkbox", { name: "软件开发" }));
    await userEvent.click(within(memberDialog).getByRole("checkbox", { name: "软件MDE" }));
    fireEvent.click(within(within(memberDialog).getByRole("form", { name: "组织角色设置" })).getByRole("button", { name: "保存组织角色" }));
    const confirmDialog = await screen.findByRole("dialog", { name: "确认调整用户角色" });
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "确认调整" }));
    await waitFor(() => expect(userGovernanceActions.updateOrganizationRoles).toHaveBeenCalledWith("u-liu-min", {
      roles: ["software-committer"], expectedRoles: ["software-user"]
    }));
  });

  it("hydrates backend governed users before rendering API-mode user governance", async () => {
    window.history.replaceState(null, "", "/user-permissions");
    const userGovernanceActions = createTestUserGovernanceActions({
      listUsers: vi.fn().mockResolvedValue([
        {
          id: "u-backend-governed",
          name: "Backend Governed User",
          email: "backend-governed@chargelab.cn",
          title: "Backend Operator",
          roleId: "software-user",
          isActive: true,
          createdAt: "2026-06-02T00:00:00.000Z",
          lastActive: "never"
        }
      ])
    });

    render(
      <App
        initialAppState={adminState}
        runtimeMode="api"
        authClient={{
          getCurrentAuthContext: vi.fn(async () => ({
            user: {
              id: "u-xu-yun",
              organizationId: "org-chargelab",
              name: "Xu Yun",
              email: "xu@chargelab.cn",
              title: "Platform Owner",
              isActive: true
            },
            organization: { id: "org-chargelab", name: "ChargeLab" },
            roles: [{ projectId: null, roleId: "admin" }],
            permissions: ["admin:access", "users:manage"]
          }))
        }}
        parameterRepository={createTestParameterRepository()}
        userGovernanceActions={userGovernanceActions}
      />
    );

    expect(await screen.findByText("Backend Governed User")).toBeInTheDocument();
    expect(userGovernanceActions.listUsers).toHaveBeenCalledTimes(1);
  });

  it("does not hydrate backend governed users on non-user-governance API pages", async () => {
    window.history.replaceState(null, "", "/parameters");
    const userGovernanceActions = createTestUserGovernanceActions({
      listUsers: vi.fn().mockResolvedValue([
        {
          id: "u-backend-governed",
          name: "Backend Governed User",
          email: "backend-governed@chargelab.cn",
          title: "Backend Operator",
          roleId: "software-user",
          isActive: true,
          createdAt: "2026-06-02T00:00:00.000Z",
          lastActive: "never"
        }
      ])
    });
    const parameterTopologyRepository = createManagedProjectTopology(initialState.activeProjectId);
    const listParameterConfigSets = createTestConfigSetList();

    render(
      <App
        initialAppState={adminState}
        runtimeMode="api"
        authClient={{
          getCurrentAuthContext: vi.fn(async () => ({
            user: {
              id: "u-xu-yun",
              organizationId: "org-chargelab",
              name: "Xu Yun",
              email: "xu@chargelab.cn",
              title: "Platform Owner",
              isActive: true
            },
            organization: { id: "org-chargelab", name: "ChargeLab" },
            roles: [{ projectId: null, roleId: "admin" }],
            permissions: ["admin:access", "users:manage"]
          }))
        }}
        parameterRepository={createTestParameterRepository()}
        parameterTopologyRepository={parameterTopologyRepository}
        listParameterConfigSets={listParameterConfigSets}
        userGovernanceActions={userGovernanceActions}
      />
    );

    await act(() => vi.dynamicImportSettled());
    expect(await screen.findAllByText("gpio_int")).not.toHaveLength(0);
    expect(screen.getByLabelText("DTS 参数工作台")).toBeInTheDocument();
    expect(screen.queryByLabelText("项目拓扑工作区")).not.toBeInTheDocument();
    expect(parameterTopologyRepository.getTopology).toHaveBeenCalledWith(
      initialState.activeProjectId,
      "config-set-teaching",
      "current",
      "effective",
      { scope: "managed" }
    );
    expect(listParameterConfigSets).toHaveBeenCalledWith(initialState.activeProjectId);
    expect(userGovernanceActions.listUsers).not.toHaveBeenCalled();
  });

  it("does not rehydrate API auth context after local route changes", async () => {
    window.history.replaceState(null, "", "/parameter-home");
    const authClient = {
      getCurrentAuthContext: vi.fn(async () => ({
        user: {
          id: "u-xu-yun",
          organizationId: "org-chargelab",
          name: "Xu Yun",
          email: "xu@chargelab.cn",
          title: "Platform Owner",
          isActive: true
        },
        organization: { id: "org-chargelab", name: "ChargeLab" },
        roles: [{ projectId: null, roleId: "admin" }],
        permissions: ["admin:access", "users:manage"]
      }))
    };

    render(
      <App
        initialAppState={adminState}
        runtimeMode="api"
        authClient={authClient}
        parameterRepository={createTestParameterRepository()}
      />
    );

    expect(await screen.findByText("Xu Yun")).toBeInTheDocument();
    window.history.pushState(null, "", "/debugging");
    window.dispatchEvent(new PopStateEvent("popstate"));

    await waitFor(() => expect(window.location.pathname).toBe("/debugging"));
    expect(authClient.getCurrentAuthContext).toHaveBeenCalledTimes(1);
  });

  it("reuses project drafts within a scope and opens DTS without prefetching whole-project bindings", async () => {
    const firstId = initialState.activeProjectId;
    const secondId = initialState.configDraft.projects.find((project) => project.id !== firstId)!.id;
    window.history.replaceState(null, "", `/parameters?project=${firstId}`);
    const parameterRepository = createTestParameterRepository();
    const parameterTopologyRepository = createManagedProjectTopology(firstId);
    const parameterCatalogRepository = createTestAppPorts().parameterCatalogRepository;
    const listParameterConfigSets = createTestConfigSetList();

    const app = (
      <App
        authClient={{
          getCurrentAuthContext: async () => ({
            user: {
              id: "u-api-user",
              organizationId: "org-chargelab",
              name: "API User",
              email: "api-user@chargelab.cn",
              title: "API Parameter User",
              isActive: true
            },
            organization: { id: "org-chargelab", name: "ChargeLab" },
            roles: [{ projectId: null, roleId: "user" }],
            permissions: ["parameter:edit"]
          })
        }}
        initialAppState={{ ...initialState, activeRoleId: "user" }}
        parameterRepository={parameterRepository}
        parameterTopologyRepository={parameterTopologyRepository}
        parameterCatalogRepository={parameterCatalogRepository}
        listParameterConfigSets={listParameterConfigSets}
        runtimeMode="api"
      />
    );
    const { rerender } = render(app);

    expect(await screen.findAllByText("gpio_int")).not.toHaveLength(0);
    expect(screen.getByLabelText("DTS 参数工作台")).toBeInTheDocument();
    expect(screen.queryByLabelText("项目拓扑工作区")).not.toBeInTheDocument();
    expect(parameterRepository.listProjects).toHaveBeenCalled();
    expect(parameterRepository.listParameters).not.toHaveBeenCalled();
    expect(parameterCatalogRepository.listProtectedProjectBindings).not.toHaveBeenCalled();
    expect(parameterTopologyRepository.listBindings).toHaveBeenCalledTimes(1);
    expect(parameterTopologyRepository.listBindings).toHaveBeenCalledWith(firstId, "revision-teaching-1", true);
    // Legacy history is no longer prefetched organization-wide; consumers load it through scoped calls.
    expect(parameterRepository.listChangeRequests).not.toHaveBeenCalled();
    expect(parameterRepository.listSubmissionRounds).not.toHaveBeenCalled();
    expect(parameterRepository.listDrafts).toHaveBeenCalledExactlyOnceWith(firstId);
    expect(parameterTopologyRepository.getTopology).toHaveBeenCalledExactlyOnceWith(
      firstId, "config-set-teaching", "current", "effective", { scope: "managed" }
    );
    expect(listParameterConfigSets).toHaveBeenCalledWith(initialState.activeProjectId);

    await changeSelectValue(screen.getByRole("combobox", { name: "项目" }), secondId);
    await waitFor(() => expect(listParameterConfigSets).toHaveBeenCalledWith(secondId));
    // The second project has no managed DTS data, so it loads its own JSON workspace.
    await waitFor(() => expect(parameterCatalogRepository.listProtectedProjectBindings).toHaveBeenCalledExactlyOnceWith(secondId));
    expect(screen.queryByText("gpio_int")).not.toBeInTheDocument();
    await changeSelectValue(screen.getByRole("combobox", { name: "项目" }), firstId);
    expect(await screen.findAllByText("gpio_int")).not.toHaveLength(0);
    expect(parameterCatalogRepository.listProtectedProjectBindings).toHaveBeenCalledExactlyOnceWith(secondId);
    expect(vi.mocked(parameterRepository.listDrafts).mock.calls).toEqual([[firstId], [secondId]]);

    const replacementRepository = createTestParameterRepository();
    const replacementCatalog = createTestAppPorts().parameterCatalogRepository;
    rerender(<App {...app.props} parameterRepository={replacementRepository} parameterCatalogRepository={replacementCatalog} />);

    expect(await screen.findAllByText("gpio_int")).not.toHaveLength(0);
    expect(replacementRepository.listProjects).toHaveBeenCalledTimes(1);
    expect(replacementCatalog.listProtectedProjectBindings).not.toHaveBeenCalled();
    expect(replacementRepository.listDrafts).toHaveBeenCalledExactlyOnceWith(firstId);
  });

  it("hydrates debugging runtime data from the API gateway after auth", async () => {
    window.localStorage.setItem("wiseeff.nodeDebugging.protocol", "hdc");
    window.history.replaceState(null, "", "/node-debugging");
    const debuggingGateway = createAppDebuggingGateway();

    render(
      <App
        authClient={{
          getCurrentAuthContext: async () => ({
            user: {
              id: "u-api-debug",
              organizationId: "org-chargelab",
              name: "API Debugger",
              email: "api-debugger@chargelab.cn",
              title: "API Debug Engineer",
              isActive: true
            },
            organization: { id: "org-chargelab", name: "ChargeLab" },
            roles: [{ projectId: null, roleId: "admin" }],
            permissions: ["admin:access", "debugging:use"]
          })
        }}
        debuggingGateway={debuggingGateway}
        initialAppState={adminState}
        parameterRepository={createTestParameterRepository()}
        runtimeMode="api"
      />
    );

    expect(await screen.findByText("api_debug_runtime_parameter")).toBeInTheDocument();
    expect(debuggingGateway.listDevices).toHaveBeenCalled();
    await waitFor(() => expect(debuggingGateway.listParameters).toHaveBeenCalledWith({ protocol: "hdc" }));
  });

  it("refreshes debugging runtime when navigating back to node debugging", async () => {
    window.localStorage.setItem("wiseeff.nodeDebugging.protocol", "hdc");
    window.history.replaceState(null, "", "/debugging-admin/nodes");
    const debuggingGateway = createAppDebuggingGateway({
      listRuntimeNodes: vi.fn().mockResolvedValue([apiDebugParameter])
    });

    render(
      <App
        authClient={{
          getCurrentAuthContext: async () => ({
            user: {
              id: "u-api-debug",
              organizationId: "org-chargelab",
              name: "API Debugger",
              email: "api-debugger@chargelab.cn",
              title: "API Debug Engineer",
              isActive: true
            },
            organization: { id: "org-chargelab", name: "ChargeLab" },
            roles: [{ projectId: null, roleId: "admin" }],
            permissions: ["admin:access", "debugging:use"]
          })
        }}
        debuggingGateway={debuggingGateway}
        initialAppState={adminState}
        parameterRepository={createTestParameterRepository()}
        runtimeMode="api"
      />
    );

    await screen.findByRole("table", { name: "可调节点目录" });
    expect(debuggingGateway.listRuntimeNodes).toHaveBeenCalledTimes(1);

    fireEvent.click(
      within(screen.getByRole("navigation", { name: "主导航" })).getByRole("link", { name: "节点调试" })
    );

    await waitFor(() => expect(debuggingGateway.listRuntimeNodes).toHaveBeenCalledTimes(2));
    expect(debuggingGateway.listRuntimeNodes).toHaveBeenLastCalledWith({
      protocol: "hdc"
    });
  });

  it.each(["/dts-reload", "/node-debugging"])("denies a review-only session at %s without loading devices", async (path) => {
    const debuggingGateway = createAppDebuggingGateway();
    renderApp({ path, runtimeMode: "api", ports: {
      authClient: createTestAuthClient({ ...TEST_ADMIN_AUTH,
        roles: [{ projectId: "aurora", roleId: "software-committer" }], permissions: ["parameter:view", "parameter:review"] }),
      debuggingGateway
    } });
    expect(await screen.findByText(/仅有项目审核或合入职责无法调试/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "参数调试" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "节点调试" })).not.toBeInTheDocument();
    expect(debuggingGateway.listDevices).not.toHaveBeenCalled();
  });

  it("denies the logs route for a project reviewer without log access", async () => {
    const logAnalysisRepository = createTestLogAnalysisRepository([]);
    renderApp({ path: "/logs", runtimeMode: "api", ports: {
      authClient: createTestAuthClient({ ...TEST_ADMIN_AUTH,
        roles: [{ projectId: "aurora", roleId: "software-committer" }], permissions: ["parameter:view", "parameter:review"] }),
      logAnalysisRepository
    } });
    expect(await screen.findByRole("heading", { name: "无权访问该页面" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "智能分析" })).not.toBeInTheDocument();
    expect(logAnalysisRepository.listLogs).not.toHaveBeenCalled();
  });

  it("skips logs and debugging runtime hydration for parameter-only sessions", async () => {
    const logAnalysisRepository = createTestLogAnalysisRepository([]);
    const parameterRepository = createTestParameterRepository();
    window.history.replaceState(null, "", "/parameters");
    const debuggingGateway = createAppDebuggingGateway();

    render(
      <App
        authClient={{
          getCurrentAuthContext: async () => ({
            user: {
              id: "u-api-guest",
              organizationId: "org-chargelab",
              name: "API Guest",
              email: "api-guest@chargelab.cn",
              title: "External Viewer",
              isActive: true
            },
            organization: { id: "org-chargelab", name: "ChargeLab" },
            roles: [{ projectId: null, roleId: "guest" }],
            permissions: ["parameter:view"]
          })
        }}
        debuggingGateway={debuggingGateway}
        initialAppState={{ ...initialState, activeRoleId: "guest" }}
        parameterRepository={parameterRepository}
        logAnalysisRepository={logAnalysisRepository}
        runtimeMode="api"
      />
    );

    expect(await screen.findByText("API Guest")).toBeInTheDocument();
    await waitFor(() => expect(parameterRepository.listProjects).toHaveBeenCalled());
    expect(logAnalysisRepository.listLogs).not.toHaveBeenCalled();
    expect(debuggingGateway.listDevices).not.toHaveBeenCalled();
    expect(debuggingGateway.listParameters).not.toHaveBeenCalled();
  });

  it("does not read mock node parameters before API debugging hydration on node debugging routes", async () => {
    window.history.replaceState(null, "", "/node-debugging");
    const debuggingGateway = createAppDebuggingGateway({
      listParameters: vi.fn(() => new Promise<never>(() => undefined)),
      detectTargets: vi.fn().mockResolvedValue([
        { id: "api-target", deviceId: apiDebugDevice.id, label: "API Debug Target" }
      ]),
      createSession: vi.fn().mockResolvedValue({
        id: "api-node-session",
        deviceId: apiDebugDevice.id,
        targetId: "api-target",
        status: "active",
        startedAt: "2026-06-01T00:00:00.000Z",
        endedAt: null
      }),
      readNode: vi.fn().mockResolvedValue({ ok: true, value: "3000" })
    });

    render(
      <App
        authClient={createTestAuthClient("admin")}
        debuggingGateway={debuggingGateway}
        initialAppState={userState}
        parameterRepository={createTestParameterRepository()}
        runtimeMode="api"
      />
    );

    await waitFor(() => expect(debuggingGateway.listParameters).toHaveBeenCalledWith({ protocol: "hdc" }));
    expect(debuggingGateway.detectTargets).not.toHaveBeenCalled();
    expect(debuggingGateway.readNode).not.toHaveBeenCalled();
  });

  it("hydrates node debugging parameters for the persisted selected protocol", async () => {
    window.history.replaceState(null, "", "/node-debugging");
    window.localStorage.setItem("wiseeff.nodeDebugging.protocol", "adb");
    const debuggingGateway = createAppDebuggingGateway();

    render(
      <App
        authClient={createTestAuthClient("admin")}
        debuggingGateway={debuggingGateway}
        initialAppState={userState}
        parameterRepository={createTestParameterRepository()}
        runtimeMode="api"
      />
    );

    await waitFor(() => expect(debuggingGateway.listParameters).toHaveBeenCalledWith({
      protocol: "adb"
    }));
  });

  it("keeps debugging runtime hydration independent when parameter refresh fails", async () => {
    window.localStorage.setItem("wiseeff.nodeDebugging.protocol", "hdc");
    window.history.replaceState(null, "", "/node-debugging");
    const debuggingGateway = createAppDebuggingGateway();
    const parameterRepository = createTestParameterRepository({
      listProjects: vi.fn().mockRejectedValue(new Error("parameter API unavailable"))
    });

    render(
      <App
        authClient={{
          getCurrentAuthContext: async () => ({
            user: {
              id: "u-api-debug-independent",
              organizationId: "org-chargelab",
              name: "API Debug Independent",
              email: "api-debug-independent@chargelab.cn",
              title: "API Debug Engineer",
              isActive: true
            },
            organization: { id: "org-chargelab", name: "ChargeLab" },
            roles: [{ projectId: null, roleId: "admin" }],
            permissions: ["admin:access", "debugging:use"]
          })
        }}
        debuggingGateway={debuggingGateway}
        initialAppState={adminState}
        parameterRepository={parameterRepository}
        runtimeMode="api"
      />
    );

    expect(await screen.findByText("api_debug_runtime_parameter")).toBeInTheDocument();
    expect(parameterRepository.listProjects).toHaveBeenCalledTimes(1);
    expect(debuggingGateway.listDevices).toHaveBeenCalled();
    expect(debuggingGateway.listParameters).toHaveBeenCalledWith({ protocol: "hdc" });
  });

  it("threads debugging runtime props through debugging route cases", () => {
    const routesSource = readFileSync("src/app/routes.tsx", "utf8");
    const debuggingCase = routesSource.slice(
      routesSource.indexOf('case "debugging":'),
      routesSource.indexOf('case "node-debugging":')
    );
    const nodeDebuggingCase = routesSource.slice(
      routesSource.indexOf('case "node-debugging":'),
      routesSource.indexOf('case "debugging-admin":')
    );

    expect(debuggingCase).toContain("RetiredNotice");
    expect(debuggingCase).not.toContain("DebuggingPageWithRuntimeProps");
    // Both runtime modes route through the same debugging actions (the gateway behind
    // them is mode-selected by resolveDebuggingGateway); mock mode adds bridge seams.
    expect(nodeDebuggingCase).toContain("debuggingActions={debuggingActions!}");
    expect(nodeDebuggingCase).toContain("mockDebuggingBridgeSeams()");
    expect(nodeDebuggingCase).not.toContain("debuggingGateway={debuggingGateway}");
  });

  it("does not revive a legacy software-merge task in the canonical API queue", async () => {
    window.history.replaceState(null, "", "/parameter-review");
    const mergeRequest = {
      ...initialState.changeRequests.find((request) => request.status === "软件User合入")!,
      id: "merge-link-required"
    };
    const reviewChange = vi.fn().mockResolvedValue({ ...mergeRequest, status: "已合入" as const });
    const parameterRepository = createTestParameterRepository({
      listChangeRequests: vi.fn().mockResolvedValue([mergeRequest]),
      reviewChange
    });

    render(
      <App
        parameterCatalogRepository={{ listProtectedProjectBindings: vi.fn().mockResolvedValue({ items: [] }) } as never}
        authClient={{
          getCurrentAuthContext: async () => ({
            user: {
              id: "u-chen-na",
              organizationId: "org-chargelab",
              name: "Chen Na",
              email: "chen@chargelab.cn",
              title: "Software Integrator",
              isActive: true
            },
            organization: { id: "org-chargelab", name: "ChargeLab" },
            roles: [{ projectId: apiProject.id, roleId: "software-user" }],
            permissions: ["parameter:view", "parameter:edit"]
          })
        }}
        initialAppState={{ ...initialState, activeRoleId: "software-user", changeRequests: [mergeRequest] }}
        parameterRepository={parameterRepository}
        runtimeMode="api"
      />
    );

    await waitFor(() => expect(parameterRepository.listChangeRequests).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "确认合入" })).not.toBeInTheDocument();
    expect(screen.queryByText(mergeRequest.title)).not.toBeInTheDocument();
    expect(reviewChange).not.toHaveBeenCalled();
  });

  it("shows one verified merge link and the recorded outcome after software merge", async () => {
    window.history.replaceState(null, "", "/parameter-review");
    const merged = {
      ...initialState.changeRequests.find((request) => request.status === "已合入")!,
      id: "merged-with-link",
      projectId: "aurora",
      status: "已合入" as const,
      reviewerNote: "https://example.com/mr/99"
    };
    const parameterRepository = createTestParameterRepository({
      listChangeRequests: vi.fn().mockResolvedValue([merged])
    });

    render(
      <App
        parameterCatalogRepository={{ listProtectedProjectBindings: vi.fn().mockResolvedValue({ items: [] }) } as never}
        authClient={{
          getCurrentAuthContext: async () => ({
            user: {
              id: "u-chen-na",
              organizationId: "org-chargelab",
              name: "Chen Na",
              email: "chen@chargelab.cn",
              title: "Software Integrator",
              isActive: true
            },
            organization: { id: "org-chargelab", name: "ChargeLab" },
            roles: [{ projectId: apiProject.id, roleId: "software-user" }],
            permissions: ["parameter:view", "parameter:edit"]
          })
        }}
        initialAppState={{ ...initialState, activeRoleId: "software-user", changeRequests: [merged] }}
        parameterRepository={parameterRepository}
        runtimeMode="api"
      />
    );

    await userEvent.click(await screen.findByRole("tab", { name: "已处理" }));
    await screen.findByRole("complementary", { name: "审阅详情" });
    // Prefer selecting the merged row if the queue does not auto-select it
    const row = within(screen.getByRole("table")).getByText(merged.title);
    fireEvent.click(row.closest("tr") ?? row);

    const reviewDetail = screen.getByRole("complementary", { name: "审阅详情" });
    fireEvent.click(within(reviewDetail).getByText("处理记录", { selector: "summary" }));
    const timeline = reviewDetail.querySelector(".vertical-timeline") as HTMLElement;
    expect(within(timeline).getByText("已合入", { exact: true })).toBeVisible();
    expect(timeline).toHaveTextContent("此记录已结束本阶段审阅。");
    const links = within(reviewDetail).getAllByRole("link", { name: "https://example.com/mr/99" });
    expect(links).toHaveLength(1);
    for (const link of links) {
      expect(link).toHaveAttribute("href", "https://example.com/mr/99");
      expect(link).toHaveAttribute("target", "_blank");
      const rel = link.getAttribute("rel") ?? "";
      expect(rel).toContain("noopener");
      expect(rel).toContain("noreferrer");
    }
    expect(within(reviewDetail).getByText("合入链接", { selector: ".merge-link-card * , .section-label span" })).toBeTruthy();
  });

  it("does not show merge link surfaces without a valid reviewerNote URL", async () => {
    window.history.replaceState(null, "", "/parameter-review");
    const merged = {
      ...initialState.changeRequests.find((request) => request.status === "已合入")!,
      id: "merged-without-link",
      projectId: "aurora",
      status: "已合入" as const,
      reviewerNote: "legacy free-text note"
    };
    const parameterRepository = createTestParameterRepository({
      listChangeRequests: vi.fn().mockResolvedValue([merged])
    });

    render(
      <App
        parameterCatalogRepository={{ listProtectedProjectBindings: vi.fn().mockResolvedValue({ items: [] }) } as never}
        authClient={{
          getCurrentAuthContext: async () => ({
            user: {
              id: "u-chen-na",
              organizationId: "org-chargelab",
              name: "Chen Na",
              email: "chen@chargelab.cn",
              title: "Software Integrator",
              isActive: true
            },
            organization: { id: "org-chargelab", name: "ChargeLab" },
            roles: [{ projectId: apiProject.id, roleId: "software-user" }],
            permissions: ["parameter:view", "parameter:edit"]
          })
        }}
        initialAppState={{ ...initialState, activeRoleId: "software-user", changeRequests: [merged] }}
        parameterRepository={parameterRepository}
        runtimeMode="api"
      />
    );

    await userEvent.click(await screen.findByRole("tab", { name: "已处理" }));
    await screen.findByRole("complementary", { name: "审阅详情" });
    const row = within(screen.getByRole("table")).getByText(merged.title);
    fireEvent.click(row.closest("tr") ?? row);
    await waitFor(() => expect(within(screen.getByRole("complementary", { name: "审阅详情" }))
      .getByRole("heading", { name: merged.title })).toBeVisible());
    const reviewDetail = screen.getByRole("complementary", { name: "审阅详情" });
    expect(within(reviewDetail).queryByRole("link", { name: /https?:\/\// })).toBeNull();
    expect(reviewDetail.querySelector(".merge-link-card")).toBeNull();
  });

  it("keeps an API-hydrated legacy hardware review out of current canonical work", async () => {
    window.history.replaceState(null, "", "/parameter-review");
    const apiReview = {
      ...initialState.changeRequests[0],
      id: "api-review-with-version",
      parameterId: apiParameter.id,
      projectId: apiProject.id,
      status: "硬件Committer检视" as const,
      baseVersion: 7
    };
    const parameterRepository = createTestParameterRepository({
      listChangeRequests: vi.fn().mockResolvedValue([apiReview]),
      reviewChange: vi.fn().mockResolvedValue({ ...apiReview, status: "软件Committer检视" })
    });

    render(
      <App
        parameterCatalogRepository={{ listProtectedProjectBindings: vi.fn().mockResolvedValue({ items: [] }) } as never}
        authClient={{
          getCurrentAuthContext: async () => ({
            user: {
              id: "u-api-reviewer",
              organizationId: "org-chargelab",
              name: "API Reviewer",
              email: "api-reviewer@chargelab.cn",
              title: "API Reviewer",
              isActive: true
            },
            organization: { id: "org-chargelab", name: "ChargeLab" },
            roles: [{ projectId: apiProject.id, roleId: "hardware-committer" }],
            permissions: ["parameter:review"]
          })
        }}
        initialAppState={{ ...initialState, activeRoleId: "hardware-committer" }}
        parameterRepository={parameterRepository}
        runtimeMode="api"
      />
    );

    await waitFor(() => expect(parameterRepository.listChangeRequests).toHaveBeenCalled());
    expect(screen.queryByText(apiReview.title)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "通过检视" })).not.toBeInTheDocument();
    expect(parameterRepository.reviewChange).not.toHaveBeenCalled();
  });

  it("hydrates parameter runtime state while preserving unrelated local state", () => {
    const state = {
      ...initialState,
      activeProjectId: "aurora",
      activeRoleId: "admin",
      notifications: ["keep this notification"]
    };
    const apiDraft = {
      id: "api-draft-1",
      projectId: apiProject.id,
      parameterId: apiParameter.id,
      targetValue: "4200",
      reason: "Hold for review",
      updatedAt: "2026-05-25T08:30:00.000Z"
    };
    const next = appReducer(state, {
      type: "HYDRATE_PARAMETER_RUNTIME",
      projects: [apiProject],
      parameters: [apiParameter],
      changeRequests: [],
      parameterSubmissionRounds: [],
      parameterDrafts: [apiDraft]
    });

    expect(next.parameters).toEqual([apiParameter]);
    expect(next.changeRequests).toEqual([]);
    expect(next.parameterDrafts).toEqual([apiDraft]);
    // API drafts retain their owner identity and never become legacy rounds.
    expect(next.parameterSubmissionRounds).toEqual([]);
    expect(next.configDraft.projects).toEqual([apiProject]);
    expect(next.activeProjectId).toBe(state.activeProjectId);
    expect(next.activeRoleId).toBe(state.activeRoleId);
    expect(next.notifications).toBe(state.notifications);
    expect(next.logs).toBe(state.logs);
    expect(next.debugParameters).toBe(state.debugParameters);
    expect(next.users).toBe(state.users);
  });

  it("repoints activeProjectId at server data when the demo project id is unknown", () => {
    const state = { ...initialState, activeProjectId: "demo-only-project" };
    const next = appReducer(state, {
      type: "HYDRATE_PARAMETER_RUNTIME",
      projects: [apiProject],
      parameters: [apiParameter],
      changeRequests: [],
      parameterSubmissionRounds: [],
      parameterDrafts: []
    });

    expect(next.activeProjectId).toBe(apiProject.id);
  });

  it("clears each API runtime domain to empty business slices instead of demo records", () => {
    const parametersCleared = appReducer(initialState, {
      type: "CLEAR_API_RUNTIME_DOMAIN",
      domain: "parameters"
    });
    expect(parametersCleared.parameters).toEqual([]);
    expect(parametersCleared.changeRequests).toEqual([]);
    expect(parametersCleared.parameterSubmissionRounds).toEqual([]);
    expect(parametersCleared.parameterDrafts).toEqual([]);
    expect(parametersCleared.configDraft.projects).toEqual([]);
    expect(parametersCleared.logs).toBe(initialState.logs);

    const logsCleared = appReducer(initialState, {
      type: "CLEAR_API_RUNTIME_DOMAIN",
      domain: "logs"
    });
    expect(logsCleared.logs).toEqual([]);
    expect(logsCleared.archivedLogIds).toEqual([]);
    expect(logsCleared.parameters).toBe(initialState.parameters);

    const debuggingCleared = appReducer(initialState, {
      type: "CLEAR_API_RUNTIME_DOMAIN",
      domain: "debugging"
    });
    expect(debuggingCleared.devices).toEqual([]);
    expect(debuggingCleared.debugParameters).toEqual([]);
    expect(debuggingCleared.configDraft.debugParameters).toEqual([]);
  });

  it("waits for the catalog owner while optional device discovery remains pending", async () => {
    let completeModules!: (value: { items: { name: string; scope: string; description: string }[] }) => void;
    let releaseDevices!: () => void;
    const modules = new Promise<{ items: { name: string; scope: string; description: string }[] }>((resolve) => { completeModules = resolve; });
    const devices = new Promise<never[]>((resolve) => { releaseDevices = () => resolve([]); });
    const api = createAppDebuggingAdminApiMock();
    api.get.mockImplementation((path: string) => path === "/api/v1/debugging/admin/modules" ? modules : Promise.resolve({ items: [api.seedNode] }));
    const { container } = renderApp({ path: "/debugging-admin/nodes", runtimeMode: "api", ports: {
      authClient: createTestAuthClient("admin"), debuggingAdminClient: createDebuggingAdminClient(api as never),
      debuggingGateway: createAppDebuggingGateway({ listDevices: vi.fn(() => devices) })
    } });
    try {
      await waitFor(() => expect(api.get).toHaveBeenCalledWith("/api/v1/debugging/admin/modules"));
      const shell = container.querySelector("#main-content");
      const catalog = container.querySelector('main[aria-label="节点调试"]');
      expect(shell).toHaveAttribute("data-runtime-state", "ready");
      expect(catalog).toHaveAttribute("data-runtime-state", "loading");
      expect(catalog).toHaveAttribute("inert");
      await act(async () => { completeModules({ items: [{ name: "Battery Charging", description: "", scope: "" }] }); });
      await waitFor(() => expect(catalog).toHaveAttribute("data-runtime-state", "ready"));
      expect(catalog).not.toHaveAttribute("inert");
      expect(screen.getByRole("button", { name: /^新增节点$/ })).toBeEnabled();
    } finally {
      await act(async () => { completeModules({ items: [] }); releaseDevices(); });
    }
  });

  it.each(["/parameter-home", "/parameters"])("keeps initial interaction unavailable until its domain settles without waiting for unrelated devices (%s)", async (path) => {
    let completeProjects!: (projects: typeof initialState.configDraft.projects) => void;
    let failDevices!: (error: Error) => void;
    const projects = new Promise<typeof initialState.configDraft.projects>((resolve) => { completeProjects = resolve; });
    const devices = new Promise<never>((_, reject) => { failDevices = reject; });
    const parameterRepository = createTestParameterRepository({ listProjects: vi.fn(() => projects) });
    const { container } = renderApp({
      path,
      runtimeMode: "api",
      ports: {
        authClient: createTestAuthClient("admin"),
        parameterRepository,
        debuggingGateway: createAppDebuggingGateway({ listDevices: vi.fn(() => devices) })
      }
    });
    try {
      await waitFor(() => expect(parameterRepository.listProjects).toHaveBeenCalled());
      const main = screen.getByRole("main");
      expect(main).toHaveAttribute("data-runtime-state", "loading");
      expect(main).toHaveAttribute("aria-busy", "true");
      expect(container.querySelector(".page-content")).toHaveAttribute("inert");
      if (path === "/parameters") {
        expect(container.querySelector(".page-content")).not.toBeVisible();
        expect(screen.getByRole("combobox", { name: "项目" })).toBeDisabled();
        expect(screen.getByRole("combobox", { name: "项目" })).toHaveTextContent("正在加载项目…");
      }
      await act(async () => { completeProjects([apiProject]); });
      await waitFor(() => expect(main).toHaveAttribute("data-runtime-state", "ready"));
      expect(main).toHaveAttribute("aria-busy", "false");
      expect(container.querySelector(".page-content")).not.toHaveAttribute("inert");
      expect(container.querySelector(".page-content")).toBeVisible();
      await act(async () => { failDevices(new Error("optional devices unavailable")); });
      expect(main).toHaveAttribute("data-runtime-state", "ready");
      expect(container.querySelector(".api-runtime-error-banner")).not.toBeInTheDocument();
    } finally {
      await act(async () => { completeProjects([apiProject]); failDevices(new Error("test settled")); });
    }
  });

  it("does not join a pre-revocation project read or recreate open editors on a grant change", async () => {
    let completeOld!: (response: Response) => void;
    const old = new Promise<Response>(resolve => { completeOld = resolve; });
    const fetchImpl = vi.fn<typeof fetch>().mockReturnValueOnce(old).mockResolvedValueOnce(Response.json([apiProject]));
    const client = createApiClient({ baseUrl: "", authorization: "Bearer fixture", fetchImpl });
    const authClient = createTestAuthClient("admin");
    const original = appRuntime.createAppRuntime;
    const factory = vi.spyOn(appRuntime, "createAppRuntime").mockImplementation((mode, deps, ports) => ({
      ...original(mode, deps, ports), parameterApiClient: client
    }));
    const grants = { ...TEST_ADMIN_AUTH, permissions: ["admin:access"] };
    const router = vi.spyOn(appRoutes, "PageRouter").mockImplementation(({ onAuthContextRefresh, state }) => (
      <div>
        <button onClick={() => onAuthContextRefresh?.(grants)}>更新权限</button>
        <output>{state.configDraft.projects.map(project => project.name).join(",")}</output>
      </div>
    ));
    try {
      renderApp({
        path: "/parameter-home", runtimeMode: "api", reactStrictMode: true,
        ports: { authClient, parameterRepository: createTestParameterRepository({
          listProjects: () => client.get("/api/v1/projects")
        }) }
      });
      await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
      expect(authClient.getCurrentAuthContext).toHaveBeenCalledOnce();
      const created = factory.mock.calls.length;
      fireEvent.click(screen.getByText("更新权限"));
      await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
      expect(factory).toHaveBeenCalledTimes(created);
      expect(await screen.findByText(apiProject.name, { selector: "output" })).toBeVisible();
      await act(async () => { completeOld(Response.json([{ ...apiProject, name: "已撤回项目" }])); });
      expect(screen.getByText(apiProject.name, { selector: "output" })).toBeVisible();
      expect(screen.queryByText("已撤回项目")).toBeNull();
    } finally {
      router.mockRestore();
      factory.mockRestore();
    }
  });

  it("shows a persistent no-data banner when API refresh fails and recovers via retry", async () => {
    window.history.replaceState(null, "", "/parameter-home");
    let releaseDevices!: () => void;
    const devices = new Promise<never[]>((resolve) => { releaseDevices = () => resolve([]); });
    const listProjects = vi.fn()
      .mockRejectedValueOnce(new Error("api down"))
      .mockRejectedValueOnce(new Error("api still down"))
      .mockResolvedValue([apiProject]);
    const parameterRepository = createTestParameterRepository({ listProjects });
    const logAnalysisRepository = createTestLogAnalysisRepository([]);
    const listDevices = vi.fn(() => devices);

    render(
      <App
        authClient={createTestAuthClient("admin")}
        initialAppState={initialState}
        parameterRepository={parameterRepository}
        parameterCatalogRepository={createTestAppPorts().parameterCatalogRepository}
        logAnalysisRepository={logAnalysisRepository}
        debuggingGateway={createAppDebuggingGateway({ listDevices })}
        runtimeMode="api"
      />
    );

    try {
      await waitFor(() => {
        expect(document.querySelector(".api-runtime-error-banner")).toBeInTheDocument();
      });
      const banner = document.querySelector(".api-runtime-error-banner") as HTMLElement;
      expect(banner).toHaveAttribute("role", "alert");
      expect(banner).toHaveTextContent("无法连接雷泽参数 API，当前无数据");
      expect(banner).toHaveTextContent("不展示演示数据");
      expect(screen.getByRole("main")).toHaveAttribute("data-runtime-state", "error");

      fireEvent.click(within(banner).getByRole("button", { name: "重试" }));

      await waitFor(() => expect(listProjects).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(screen.getByRole("main")).toHaveAttribute("data-runtime-state", "error"));
      const retry = within(document.querySelector(".api-runtime-error-banner") as HTMLElement).getByRole("button");
      expect(retry).toBeEnabled();
      fireEvent.click(retry);
      await waitFor(() => {
        expect(document.querySelector(".api-runtime-error-banner")).not.toBeInTheDocument();
      });
      expect(listProjects).toHaveBeenCalledTimes(3);
      expect(logAnalysisRepository.listLogs).toHaveBeenCalledOnce();
      expect(listDevices).toHaveBeenCalledOnce();
      expect(screen.getByRole("main")).toHaveAttribute("data-runtime-state", "ready");
    } finally {
      await act(async () => { releaseDevices(); });
    }
  });

  it("dismisses the newest notification and leaves the rest of the queue", () => {
    const state = { ...initialState, notifications: ["latest", "older"] };

    const next = appReducer(state, { type: "DISMISS_NOTIFICATION" });

    expect(next.notifications).toEqual(["older"]);
  });

  it("ignores notification dismissal when the queue is already empty", () => {
    const state = { ...initialState, notifications: [] };

    const next = appReducer(state, { type: "DISMISS_NOTIFICATION" });

    expect(next).toBe(state);
  });

  it("clears cached API parameter drafts when hydrating a different authenticated user", () => {
    const apiDraft = {
      id: "api-draft-1",
      projectId: apiProject.id,
      parameterId: apiParameter.id,
      targetValue: "4200",
      reason: "Previous user draft",
      updatedAt: "2026-05-25T08:30:00.000Z"
    };
    const draftRound = {
      ...initialState.parameterSubmissionRounds[0],
      id: "draft-api-draft-1",
      status: "已暂存" as const
    };
    const submittedRound = {
      ...initialState.parameterSubmissionRounds[0],
      id: "api-runtime-round",
      status: "硬件Committer检视" as const
    };
    const state = {
      ...initialState,
      currentUserId: "u-zhao-heng",
      activeRoleId: "hardware-user",
      parameterDrafts: [apiDraft],
      parameterSubmissionRounds: [draftRound, submittedRound]
    };
    const next = appReducer(state, {
      type: "HYDRATE_AUTH_CONTEXT",
      user: {
        id: "u-liu-min",
        name: "Liu Min",
        email: "liu@chargelab.cn",
        username: "liu.min",
        title: "Software Engineer",
        roleId: "software-user",
        isActive: true,
        createdAt: "2025-02-03T08:04:00.000Z",
        lastActive: "just now"
      },
      roleId: "software-user"
    });

    expect(next.currentUserId).toBe("u-liu-min");
    expect(next.parameterDrafts).toEqual([]);
    expect(next.parameterSubmissionRounds).toEqual([submittedRound]);
  });

  it("hydrates debugging runtime state and mirrors parameters into the config draft", () => {
    const state = {
      ...adminState,
      debugParameters: initialState.debugParameters,
      configDraft: {
        ...adminState.configDraft,
        debugParameters: initialState.debugParameters
      }
    };
    const next = appReducer(state, {
      type: "HYDRATE_DEBUG_RUNTIME",
      devices: [
        {
          id: apiDebugDevice.id,
          name: apiDebugDevice.name,
          firmware: apiDebugDevice.firmware,
          status: "已连接",
          lastSeen: apiDebugDevice.lastSeenAt
        }
      ],
      debugParameters: [apiDebugParameter]
    });

    expect(next.devices).toEqual([
      expect.objectContaining({
        id: apiDebugDevice.id,
        name: apiDebugDevice.name
      })
    ]);
    expect(next.debugParameters).toEqual([apiDebugParameter]);
    expect(next.configDraft.debugParameters).toEqual([apiDebugParameter]);
  });

  it("stores API debug sessions, operation events, and valid snapshot summaries", () => {
    const startedAt = "2026-05-25T08:01:00.000Z";
    const writeOperation = {
      id: "op-write-1",
      sessionId: "session-1",
      parameterId: initialState.debugParameters[0].id,
      nodePath: initialState.debugParameters[0].nodePath ?? "/sys/node",
      operationType: "write" as const,
      status: "succeeded" as const,
      requestedValue: "4200",
      previousValue: "3600",
      readbackValue: "4200",
      verified: true,
      durationMs: 12,
      snapshotId: "snapshot-valid",
      createdAt: "2026-05-25T08:02:00.000Z"
    };
    const sessionState = appReducer(adminState, {
      type: "SET_DEBUG_ACTIVE_SESSION",
      session: {
        id: "session-1",
        deviceId: apiDebugDevice.id,
        targetId: "target-1",
        status: "active",
        startedAt,
        endedAt: null
      },
      target: { id: "target-1", deviceId: apiDebugDevice.id, label: "API Target" }
    });
    const operationState = appReducer(sessionState, {
      type: "UPSERT_DEBUG_NODE_OPERATION",
      operation: writeOperation
    });
    const invalidSnapshotState = appReducer(operationState, {
      type: "UPSERT_DEBUG_SNAPSHOT",
      snapshot: {
        id: "snapshot-invalid",
        sessionId: "session-1",
        status: "invalid",
        risk: "High",
        createdAt: "2026-05-25T08:02:00.000Z"
      }
    });
    const validSnapshotState = appReducer(invalidSnapshotState, {
      type: "UPSERT_DEBUG_SNAPSHOT",
      snapshot: {
        id: "snapshot-valid",
        sessionId: "session-1",
        status: "valid",
        risk: "High",
        createdAt: "2026-05-25T08:03:00.000Z"
      },
      operation: writeOperation
    });

    expect(sessionState.debuggingSessionStartedAt).toBe(startedAt);
    expect(sessionState.debuggingActiveSessionId).toBe("session-1");
    expect(operationState.debugEvents.at(-1)).toMatchObject({
      kind: "push",
      snapshotId: "snapshot-valid",
      parameterIds: [initialState.debugParameters[0].id]
    });
    expect(invalidSnapshotState.lastDebugSnapshot).toBeNull();
    expect(validSnapshotState.lastDebugSnapshot).toEqual({
      id: "snapshot-valid",
      createdAt: "2026-05-25T08:03:00.000Z",
      risk: "High",
      entries: [
        {
          parameterId: initialState.debugParameters[0].id,
          previousValue: "3600",
          nextValue: "4200"
        }
      ]
    });
  });

  it("preserves summary-only snapshots without inventing a rollback diff", () => {
    const next = appReducer({ ...initialState, debuggingActiveSessionId: "session-1" }, {
      type: "UPSERT_DEBUG_SNAPSHOT",
      snapshot: {
        id: "snapshot-summary-only",
        sessionId: "session-1",
        status: "valid",
        risk: "High",
        createdAt: "2026-05-25T08:03:00.000Z"
      }
    });

    expect(next.lastDebugSnapshot).toEqual({
      id: "snapshot-summary-only",
      createdAt: "2026-05-25T08:03:00.000Z",
      risk: "High",
      entries: []
    });
  });

  it("defaults mock parameter workflow assignees to concrete eligible users instead of global admin", () => {
    const next = appReducer({ ...initialState, activeRoleId: "admin" }, {
      type: "ADD_CHANGE_REQUEST",
      parameterId: initialState.parameters[0].id,
      targetValue: "3200",
      reason: "Validate workflow assignee defaults"
    });

    expect(next.changeRequests[0].workflowAssignees).toEqual({
      hardwareCommitterId: "u-wang-jie",
      softwareCommitterId: "u-sun-mei",
      softwareUserId: "u-liu-min"
    });
    expect(next.changeRequests[0].assignedTo).toBe("u-wang-jie");
  });

  it("keeps the platform homepage inside the app scroll container", () => {
    window.history.replaceState(null, "", "/");

    renderAppForCurrentPath();

    expect(screen.getByRole("main", { name: "雷泽首页" }).closest(".main-content.home-content")).toBeInTheDocument();
  });

  it("provides two parameter-home workbench shortcuts plus the sub-app card entry", () => {
    window.history.replaceState(null, "", "/");

    renderAppForCurrentPath();

    const workbenchShortcut = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href="/parameter-home"]')).filter(
      (link) => link.className.includes("linear-button") || link.getAttribute("aria-label") === "进入雷泽工作台"
    );

    expect(workbenchShortcut).toHaveLength(2);

    const subAppPrimary = document.querySelectorAll<HTMLAnchorElement>('a.sub-app-card-primary[href="/parameter-home"]');
    expect(subAppPrimary).toHaveLength(1);

    expect(document.querySelector('a[href="/parameters"]')).not.toBeInTheDocument();
  });

  it("adds a parameter management homepage without replacing the platform homepage", async () => {
    window.history.replaceState(null, "", "/parameter-home");

    renderAppForCurrentPath();

    expect(screen.getByRole("main", { name: "参数管理首页" })).toBeInTheDocument();
    expect(screen.getAllByRole("main")).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "智能参数管理" })).not.toBeInTheDocument();
    expect(screen.queryByText("参数运营中枢")).not.toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: "工作台视图" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "热榜" })).not.toBeInTheDocument();
    expect(await screen.findByRole("region", { name: "个人工作台" })).toBeInTheDocument();
    expect(await screen.findByRole("region", { name: "待办事项" })).toBeInTheDocument();
    expect(await screen.findByRole("region", { name: "主要功能" })).toBeInTheDocument();
    expect(screen.queryByText("管理视角")).not.toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /打开 管理后台/ })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /打开 新建项目/ })).toBeInTheDocument();
    expect(screen.queryByText("我要治理")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "概览" })).toBeInTheDocument();
    expect(screen.queryByText("各项目参数风险分布")).not.toBeInTheDocument();
    expect(screen.queryByText("关键参数变化")).not.toBeInTheDocument();
    expect(screen.queryByText("审核合入情况")).not.toBeInTheDocument();
    expect(document.querySelector(".topbar")).toBeInTheDocument();
    const topbar = document.querySelector(".topbar") as HTMLElement;

    expect(topbar.querySelector(".topbar-title")).toHaveTextContent("我的工作台");
    expect(topbar.querySelector(".topbar-subtitle")).toBeNull();
    expect(within(topbar).getByRole("radiogroup", { name: "工作台视图" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "进入 项目参数" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "进入 变更审阅" })).not.toBeInTheDocument();
    expect(within(topbar).queryByRole("navigation", { name: "参数管理快捷入口" })).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "参数管理快捷入口" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "对比分析" })).not.toBeInTheDocument();
    expect(within(topbar).queryByRole("combobox", { name: "时间范围" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("radiogroup", { name: "时间窗口" }).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByRole("button", { name: "看板" })).not.toBeInTheDocument();
    expect(within(screen.getByRole("navigation", { name: "主导航" })).getByRole("link", { name: "我的工作台", current: "page" })).toHaveClass("active");
  });

  it("resets the dashboard scope before rendering a different organization with overlapping projects", async () => {
    const createRuntime = appRuntime.createAppRuntime;
    const scopedReads: Array<string | undefined> = [];
    vi.spyOn(appRuntime, "createAppRuntime").mockImplementation((mode, deps, overrides) => {
      const runtime = createRuntime(mode, deps, overrides);
      if (!deps.organizationId) return runtime;
      const organization = { id: deps.organizationId, name: "ChargeLab" };
      const dashboard = runtime.parameterDashboardRepository;
      return {
        ...runtime,
        organizationWorkspaceClient: {
          forOrganization: vi.fn(),
          enterOperatingContext: async () => ({ organization, actor: {
            user: { id: initialState.currentUserId, name: "Admin", title: "", organizationId: organization.id, isActive: true },
            organization, roles: [], permissions: []
          } })
        },
        parameterDashboardRepository: {
          listDashboardSummary: input => { scopedReads.push(input.projectId); return dashboard.listDashboardSummary(input); },
          listDashboardHotspots: input => { scopedReads.push(input.projectId); return dashboard.listDashboardHotspots(input); }
        }
      };
    });
    window.history.replaceState(null, "", "/parameter-home");
    renderAppForCurrentPath();
    const range = () => screen.getByRole("combobox", { name: "项目范围" });
    const project = initialState.configDraft.projects[0]!;
    await selectControlOption(await screen.findByRole("combobox", { name: "项目范围" }), project.id);
    await waitFor(() => expect(range()).toHaveTextContent(project.name));
    const previousControl = range();
    await act(async () => {
      window.history.pushState(null, "", "/parameter-home?organizationId=org-chargelab");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await waitFor(() => expect(range()).toHaveTextContent("全部项目"));
    expect(previousControl).not.toBeInTheDocument();
    expect(scopedReads).toEqual([undefined, undefined]);
    await selectControlOption(range(), project.id);
    expect(range()).toHaveTextContent(project.name);
    expect(scopedReads).toEqual([undefined, undefined, project.id, project.id]);
  });

  it("updates parameter homepage analytics from the in-page time window controls", async () => {
    window.history.replaceState(null, "", "/parameter-home");

    renderAppForCurrentPath();

    expect(await screen.findByText("近 30 天", { selector: ".parameter-home__panel-subtitle" })).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole("radio", { name: "近 7 天" })[0]!);

    expect(await screen.findByText("近 7 天", { selector: ".parameter-home__panel-subtitle" })).toBeInTheDocument();
    expect(screen.queryByText("近 30 天", { selector: ".parameter-home__panel-subtitle" })).not.toBeInTheDocument();
  });

  it("shows overview scope toggle on parameter homepage", async () => {
    window.history.replaceState(null, "", "/parameter-home");

    renderAppForCurrentPath();

    expect(await screen.findByRole("radiogroup", { name: "概览视角" })).toBeInTheDocument();
    expect(screen.getAllByRole("radio", { name: "个人" }).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByRole("radio", { name: "整体" }).length).toBeGreaterThanOrEqual(1);
  });

  it("keeps the WiseEff workbench shell on non-home routes", () => {
    window.history.replaceState(null, "", "/parameters");

    renderAppForCurrentPath();

    const workbenchBrand = document.querySelector(".brand-mark .wiseeff-icon");
    expect(workbenchBrand).toBeInTheDocument();
    expect(workbenchBrand).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("雷泽")).toBeInTheDocument();
    expect(screen.queryByText("Driven by AI")).not.toBeInTheDocument();
    expect(screen.queryByText("AI 驱动的企业业务效率平台")).not.toBeInTheDocument();
    expect(document.querySelector(".topbar")).toBeInTheDocument();
    expect(screen.queryByLabelText("打开 WiseAgent")).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "项目参数" })).toBeInTheDocument();
  });

  it("does not offer project creation on the project parameters page", async () => {
    window.history.replaceState(null, "", "/parameters");

    renderAppForCurrentPath();

    expect(await screen.findByRole("region", { name: "项目参数" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^新建项目$/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "新项目参数初始化" })).not.toBeInTheDocument();
  });

  it("does not show project initialization on the parameter review page", () => {
    window.history.replaceState(null, "", "/parameter-review");

    renderAppForCurrentPath();

    const topbar = document.querySelector(".topbar") as HTMLElement;
    expect(topbar).toBeInTheDocument();
    expect(within(topbar).queryByRole("button", { name: "新建项目" })).not.toBeInTheDocument();
  });

  it("hides project initialization from Guest parameter routes", () => {
    window.history.replaceState(null, "", "/parameters");

    renderApp({ initialAppState: { ...initialState, activeRoleId: "guest" } });

    const topbar = document.querySelector(".topbar") as HTMLElement;
    expect(topbar).toBeInTheDocument();
    expect(within(topbar).queryByRole("button", { name: "新建项目" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "新项目参数初始化" })).not.toBeInTheDocument();
  });

  it("does not allow switching roles from the topbar user menu", () => {
    window.history.replaceState(null, "", "/debugging-admin");

    renderApp({ initialAppState: { ...initialState, activeRoleId: "guest" } });

    expect(screen.getByRole("heading", { name: "无权访问该页面" })).toBeInTheDocument();

    const topbar = document.querySelector(".topbar") as HTMLElement;
    fireEvent.click(within(topbar).getByRole("button", { name: /打开用户菜单$/ }));

    expect(within(topbar).queryByRole("combobox", { name: "Prototype role" })).not.toBeInTheDocument();
    expect(within(screen.getByRole("dialog", { name: "用户菜单" })).getByLabelText("当前用户角色")).toHaveTextContent("访客");
    expect(screen.getByRole("heading", { name: "无权访问该页面" })).toBeInTheDocument();
  });

  it.each([true, false])("includes the visible account name in the menu trigger when available=%s", (available) => {
    window.history.replaceState(null, "", "/parameter-review");
    const name = available ? "审阅者甲" : "账户信息暂不可用";
    const users = committerState.users.flatMap((user) => user.id !== committerState.currentUserId ? [user]
      : available ? [{ ...user, name }] : []);
    renderApp({ initialAppState: { ...committerState, users } });
    expect(screen.getByRole("button", { name: `${name}，打开用户菜单` })).toHaveTextContent(name);
  });

  it("closes the account popover with Escape, an outside click and browser navigation", async () => {
    window.history.replaceState(null, "", "/parameter-review");
    renderAppForCurrentPath();
    const trigger = screen.getByRole("button", { name: /打开用户菜单$/ });
    await userEvent.click(trigger);
    expect(screen.getByRole("dialog", { name: "用户菜单" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "用户菜单" })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    await userEvent.click(trigger);
    await userEvent.click(screen.getByText("变更中心", { selector: ".topbar-title" }));
    expect(screen.queryByRole("dialog", { name: "用户菜单" })).not.toBeInTheDocument();
    await userEvent.click(trigger);
    act(() => {
      window.history.pushState(null, "", "/parameter-submissions");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "用户菜单" })).not.toBeInTheDocument());
  });

  it.each(["/parameter-review", "/parameter-submissions"])("keeps %s focused on work and moves version metadata into the account popover", async (path) => {
    window.history.replaceState(null, "", path);
    renderAppForCurrentPath();
    expect(screen.getByLabelText("页脚信息", { selector: "footer" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "问题反馈" })).toHaveLength(2);
    expect(screen.queryByText("Driven by AI")).not.toBeInTheDocument();
    expect(document.querySelector(".topbar-subtitle")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /打开用户菜单$/ }));
    expect(within(screen.getByRole("dialog", { name: "用户菜单" })).getByLabelText("版本信息")).toHaveTextContent("版本 v0.1.0");
  });

  it.each(["hardware-user", "admin"])("hides submissions from the sidebar while retaining its direct route for %s", async (activeRoleId) => {
    window.history.replaceState(null, "", "/parameter-submissions");
    renderApp({ initialAppState: { ...initialState, activeRoleId } });
    const nav = screen.getByRole("navigation", { name: "主导航" });
    expect(within(nav).queryByRole("link", { name: "我的提交" })).not.toBeInTheDocument();
    expect(await screen.findByRole("table", { name: "我的提交" })).toBeInTheDocument();
    if (activeRoleId === "hardware-user") expect(within(nav).queryByRole("link", { name: "变更审阅" })).not.toBeInTheDocument();
  });

  it.each(["project", "projectId"])("keeps the %s link to project parameters but opens the change center across all projects", (key) => {
    const project = initialState.configDraft.projects.find((item) => item.id !== initialState.activeProjectId)!;
    window.history.replaceState(null, "", `/parameter-review?${key}=${encodeURIComponent(project.id)}`);
    renderApp({ initialAppState: adminState });
    const nav = screen.getByRole("navigation", { name: "主导航" });
    const parameters = within(nav).getByRole("link", { name: "项目参数" });
    expect(parameters).toHaveAttribute("href", `/parameters?project=${encodeURIComponent(project.id)}`);
    expect(within(nav).getByRole("link", { name: "我的工作台" })).toHaveAttribute("href", "/parameter-home");
    fireEvent.click(parameters);
    expect(new URLSearchParams(window.location.search).get("project")).toBe(project.id);
    expect(within(nav).getByRole("link", { name: "变更中心" })).toHaveAttribute("href", "/parameter-changes");
  });

  it("keeps the operating Organization in native sidebar links and SPA navigation", () => {
    window.history.replaceState(null, "", "/parameter-review?project=aurora&organizationId=org-chargelab");
    renderApp({ initialAppState: adminState });
    const navigation = within(screen.getByRole("navigation", { name: "主导航" }));
    const parameters = navigation.getByRole("link", { name: "项目参数" });
    expect(parameters).toHaveAttribute("href", "/parameters?project=aurora&organizationId=org-chargelab");
    expect(navigation.getByRole("link", { name: "我的工作台" })).toHaveAttribute("href", "/parameter-home?organizationId=org-chargelab");
    expect(within(screen.getByRole("navigation", { name: "平台管理" })).getByRole("link", { name: "审计中心" })).toHaveAttribute("href", "/audit?organizationId=org-chargelab");
    fireEvent.click(parameters);
    expect(window.location.pathname + window.location.search).toBe("/parameters?project=aurora&organizationId=org-chargelab");
  });

  it("exposes the allowlisted sub-app entries on the homepage main region", () => {
    window.history.replaceState(null, "", "/");

    renderAppForCurrentPath();

    const homepage = screen.getByRole("main", { name: "雷泽首页" });

    expect(within(homepage).getByRole("heading", { name: "参数管理", level: 3 })).toBeInTheDocument();
    expect(within(homepage).getByRole("heading", { name: "调试平台", level: 3 })).toBeInTheDocument();
    expect(within(homepage).getByRole("heading", { name: "日志分析", level: 3 })).toBeInTheDocument();

    expect(within(homepage).getByRole("link", { name: /进入参数首页/ })).toHaveAttribute("href", "/parameter-home");
    expect(within(homepage).getByRole("link", { name: /进入日志分析/ })).toHaveAttribute("href", "/logs");
    expect(within(homepage).getByRole("link", { name: /进入节点调试/ })).toHaveAttribute("href", "/node-debugging");

    expect(within(homepage).getByRole("heading", { name: "一条可审阅工作流，四种场景接入" })).toBeInTheDocument();
    expect(within(homepage).getByRole("link", { name: /进入知识库/ })).toHaveAttribute("href", "/knowledge");

    expect(within(homepage).queryByRole("heading", { name: "不是另一个后台系统" })).not.toBeInTheDocument();
    expect(within(homepage).queryByRole("heading", { name: "参数流转，从查询到审阅" })).not.toBeInTheDocument();
    expect(within(homepage).queryByRole("heading", { name: "日志分析，不只给结论" })).not.toBeInTheDocument();
    expect(within(homepage).queryByRole("heading", { name: "调试动作，保留控制权" })).not.toBeInTheDocument();

    expect(homepage).toHaveTextContent("参数目录");
    expect(homepage).not.toHaveTextContent(/Aurora|Nebula|Atlas|ChargeLab_X01|charging_thermal_trace|battery_pack_temp|关键温度/);
  });

  it("links the localized homepage CTAs into the WiseEff parameter homepage", () => {
    window.history.replaceState(null, "", "/");

    renderAppForCurrentPath();

    expect(screen.getAllByRole("link", { name: /打开我的工作台|进入雷泽工作台/ }).every((link) => link.getAttribute("href") === "/parameter-home")).toBe(true);
    expect(screen.getByRole("link", { name: "查看演示" })).toHaveAttribute("href", "#platform-flow");
    expect(document.body).not.toHaveTextContent("Linear is a better way");
    expect(document.body).not.toHaveTextContent("Powering the world's best product teams.");
  });

  it("switches the platform flow tabs across WiseEff applications", () => {
    window.history.replaceState(null, "", "/");

    renderAppForCurrentPath();

    expect(screen.getByRole("tab", { name: "参数管理" })).toHaveAttribute("aria-selected", "true");
    expect(within(screen.getByRole("tabpanel")).getByText("参数目录")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "调试平台" }));
    expect(screen.getByRole("tab", { name: "调试平台" })).toHaveAttribute("aria-selected", "true");
    expect(within(screen.getByRole("tabpanel")).getByText("调试场景")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "日志分析" }));
    expect(screen.getByRole("tab", { name: "日志分析" })).toHaveAttribute("aria-selected", "true");
  });

  it("moves the platform flow tab selection by keyboard", () => {
    window.history.replaceState(null, "", "/");

    renderAppForCurrentPath();

    const firstTab = screen.getByRole("tab", { name: "参数管理" });

    firstTab.focus();
    fireEvent.keyDown(firstTab, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "调试平台" })).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(screen.getByRole("tab", { name: "调试平台" }), { key: "ArrowLeft" });
    expect(firstTab).toHaveAttribute("aria-selected", "true");
  });

  it("navigates from parameter homepage entries into parameter management routes", async () => {
    window.history.replaceState(null, "", "/parameter-home");

    renderAppForCurrentPath();

    expect(screen.queryByRole("navigation", { name: "参数管理快捷入口" })).not.toBeInTheDocument();

    fireEvent.click(await screen.findByRole("button", { name: /打开 管理后台/ }));
    expect(window.location.pathname).toBe("/parameter-admin/specs");

    window.history.replaceState(null, "", "/parameter-home");
    cleanup();
    renderAppForCurrentPath();

    expect(screen.queryByRole("navigation", { name: "参数管理快捷入口" })).not.toBeInTheDocument();

    fireEvent.click(await screen.findByRole("button", { name: /打开 新建项目/ }));
    expect(await screen.findByRole("dialog", { name: "新项目参数初始化" })).toBeInTheDocument();
    expect(screen.getByLabelText("项目信息")).toHaveClass("project-init-form-card");
  });

  it("renders parameter homepage hotspots as leaderboard with score panel instead of legacy cards", async () => {
    window.history.replaceState(null, "", "/parameter-home");

    renderAppForCurrentPath();

    fireEvent.click(await screen.findByRole("radio", { name: /热榜/ }));

    expect(document.querySelector(".hotspot-card")).not.toBeInTheDocument();
    expect(within(document.body).queryByRole("button", { name: /查看评分/ })).not.toBeInTheDocument();
    expect(document.querySelector(".parameter-home__hotspot-row")).toBeInTheDocument();
    expect(document.querySelector(".parameter-home__hotspot-list")).toBeInTheDocument();
    expect(document.querySelector(".parameter-home__hotspot-row-enter")).toBeNull();
    expect(screen.queryByRole("region", { name: /热榜详情/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getAllByRole("button", { name: /展开热区 #1 / })[0]);
    expect(screen.getByRole("region", { name: /热榜详情/ })).toBeInTheDocument();
  });

  it("keeps a scoped project switch in its organization and returns focus when cancelled", async () => {
    window.history.replaceState(null, "", "/parameters?organizationId=org%2B1&project=aurora");
    renderAppForCurrentPath();
    const project = screen.getByRole("combobox", { name: "项目" });
    reportUnsavedParameterWork("shell-test", 2);
    try {
      await changeSelectValue(project, /Nebula/);
      const dialog = screen.getByRole("dialog", { name: "切换项目" });
      expect(dialog).toHaveTextContent("2 项未保存");
      expect(dialog).toHaveFocus();
      await userEvent.keyboard("{Escape}");
      expect(project).toHaveFocus();
      expectSelectValue(project, "aurora");
      await changeSelectValue(project, /Nebula/);
      await userEvent.click(screen.getByRole("button", { name: "丢弃并切换" }));
      expect(new URLSearchParams(window.location.search).get("organizationId")).toBe("org+1");
      expect(new URLSearchParams(window.location.search).get("project")).toBe("nebula");
      expectSelectValue(project, "nebula");
    } finally {
      resetUnsavedParameterWork();
    }
  });

  it("does not commit an active project when a second leave guard vetoes navigation", async () => {
    window.history.replaceState(null, "", "/parameters");
    renderAppForCurrentPath();
    render(<SettingsFormPage dirty label="未保存设置" onSave={vi.fn()} onDiscard={vi.fn()}>保留编辑</SettingsFormPage>);
    const project = screen.getByRole("combobox", { name: "项目" });
    await changeSelectValue(project, /Nebula/);
    await userEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    expectSelectValue(project, "aurora");
    expect(window.location.search).toBe("");
  });

  it("closes scoped feedback on organization change without reopening it on return", async () => {
    window.history.replaceState(null, "", "/parameter-home");
    renderAppForCurrentPath();
    await userEvent.click(screen.getAllByRole("button", { name: "问题反馈" })[0]);
    expect(await screen.findByRole("dialog", { name: "问题反馈" })).toBeVisible();
    for (const href of ["/parameter-home?organizationId=org%2B1", "/parameter-home"]) {
      act(() => {
        window.history.pushState(null, "", href);
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
      expect(screen.queryByRole("dialog", { name: "问题反馈" })).not.toBeInTheDocument();
    }
  });

  it("uses the TopBar project selector and operation-bar risk/module filters", async () => {
    window.history.replaceState(null, "", "/parameters");

    renderAppForCurrentPath();

    const getTableRow = (parameterName: string) =>
      Array.from(screen.getByRole("table").querySelectorAll<HTMLElement>("tbody tr")).find((row) =>
        row.textContent?.includes(parameterName)
      );
    const projectSelect = screen.getByRole("combobox", { name: "项目" });

    expectSelectValue(projectSelect, "aurora");
    expect(screen.queryByRole("complementary", { name: "参数筛选" })).not.toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: "搜索参数名、描述、模块或路径" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "筛选重要性" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "筛选模块" })).toBeInTheDocument();

    selectModuleTreeFilter("Charging Policy", ["Power", "Charging"]);

    expect(within(screen.getByRole("table")).getByText("fast_charge_current_limit_ma")).toBeInTheDocument();
    expect(within(screen.getByRole("table")).queryByText("battery_health_guard_enable")).not.toBeInTheDocument();

    await changeSelectValue(projectSelect, /Nebula/);

    expectSelectValue(projectSelect, "nebula");
    expect(screen.getByRole("button", { name: "筛选模块" })).toBeInTheDocument();
    expect(getTableRow("fast_charge_current_limit_ma")).toHaveTextContent("4200");
  });

  it("exports the currently filtered project parameters as an Excel-readable file", async () => {
    window.history.replaceState(null, "", "/parameters");
    const createObjectUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:project-parameters");
    const revokeObjectUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const clickAnchor = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

    renderAppForCurrentPath();

    selectModuleTreeFilter("Charging Policy", ["Power", "Charging"]);
    fireEvent.click(screen.getByRole("button", { name: "导出 Excel" }));

    const exportedBlob = createObjectUrl.mock.calls[0]?.[0] as Blob;
    const exportedBytes = await new Promise<Uint8Array>((resolve, reject) => {
      const reader = new FileReader();
      reader.addEventListener("load", () => resolve(new Uint8Array(reader.result as ArrayBuffer)));
      reader.addEventListener("error", () => reject(reader.error));
      reader.readAsArrayBuffer(exportedBlob);
    });

    expect(exportedBlob.type).toContain("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(exportedBytes[0]).toBe(0x50);
    expect(exportedBytes[1]).toBe(0x4b);

    const workbook = XLSX.read(exportedBytes, { type: "array" });
    const sheet = workbook.Sheets[workbook.SheetNames[0] ?? ""];
    const exportedRows = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1 });
    const exportedText = exportedRows.flat().join("\n");

    expect(exportedText).toContain("属性键");
    expect(exportedText).toContain("fast_charge_current_limit_ma");
    expect(exportedText).toContain("charge_voltage_limit_mv");
    expect(exportedText).not.toContain("battery_health_reserve_pct");
    expect(clickAnchor).toHaveBeenCalled();
    expect(revokeObjectUrl).toHaveBeenCalledWith("blob:project-parameters");
  });

  it("labels the parameter value column as a current-to-recommended diff", () => {
    window.history.replaceState(null, "", "/parameters");

    renderAppForCurrentPath();

    expect(screen.getByRole("columnheader", { name: "当前 → 推荐" })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "推荐值" })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Recommended" })).not.toBeInTheDocument();
  });

  it("consumes parameter route context from query strings", () => {
    window.history.replaceState(
      null,
      "",
      "/parameters?project=nebula&module=Battery%20Safety&parameter=nebula-battery-temp-target"
    );

    renderAppForCurrentPath();

    const projectSelect = screen.getByRole("combobox", { name: "项目" });

    expectSelectValue(projectSelect, "nebula");
    expect(screen.getByRole("button", { name: /模块 \(1\)/ })).toBeInTheDocument();
    expect(within(screen.getByRole("table")).getByText("battery_temp_target_c")).toBeInTheDocument();
    expect(within(screen.getByRole("table")).queryByText("fast_charge_current_limit_ma")).not.toBeInTheDocument();
  });

  it("keeps the parameter example value aligned inside a normal table cell", () => {
    window.history.replaceState(null, "", "/parameters");

    renderAppForCurrentPath();

    const fastChargeRow = Array.from(screen.getByRole("table").querySelectorAll<HTMLTableRowElement>("tbody tr")).find(
      (row) => row.textContent?.includes("fast_charge_current_limit_ma")
    );
    const exampleCell = fastChargeRow?.querySelector<HTMLTableCellElement>("td[data-label='当前 → 推荐']");

    expect(exampleCell).toBeInTheDocument();
    expect(exampleCell).toHaveTextContent("3200");
    expect(exampleCell?.querySelector(".parameter-value-diff")).toBeInTheDocument();
  });

  it("removes the parameter page header subtitle and submit-change shortcut", () => {
    window.history.replaceState(null, "", "/parameters");

    renderAppForCurrentPath();

    expect(screen.queryByText(/当前项目：/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "提交变更" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /提交本轮|鎻愴氦鏈疆/ })).not.toBeInTheDocument();
  });

  it("keeps personal submissions available through their route without a sidebar entry", () => {
    window.history.replaceState(null, "", "/parameter-submissions");

    renderApp({ initialAppState: userState });

    expect(window.location.pathname).toBe("/parameter-changes");
    expect(new URLSearchParams(window.location.search).get("scope")).toBe("mine");
    expect(screen.getByRole("table", { name: "我的提交" })).toBeInTheDocument();
    const submissionStatus = screen.getByRole("tablist", { name: "提交状态" });
    expect(within(submissionStatus).getByRole("tab", { name: "审核中" })).toHaveAttribute("aria-selected", "true");
    expect(within(submissionStatus).getByRole("tab", { name: "已结束" })).toBeInTheDocument();
    expect(screen.queryByRole("tablist", { name: "审阅视角" })).not.toBeInTheDocument();
    expect(document.querySelector(".workspace-header")).not.toBeInTheDocument();
    const topbar = document.querySelector(".topbar") as HTMLElement;
    expect(within(topbar).queryByRole("button", { name: "返回参数修改" })).not.toBeInTheDocument();
    expect(topbar).toHaveTextContent("变更中心");
    expect(within(topbar).queryByRole("button", { name: "新建项目" })).not.toBeInTheDocument();
    expect(within(screen.getByRole("navigation", { name: "主导航" })).queryByRole("link", { name: "我的提交" })).not.toBeInTheDocument();
  });

  it("submits a round with multiple parameter changes and shows it in personal history", async () => {
    window.history.replaceState(null, "", "/parameters");

    renderApp({ initialAppState: userState });

    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.click(screen.getByRole("button", { name: /编辑 charge_voltage_limit_mv/ }));
    fireEvent.change(screen.getByLabelText("目标值"), { target: { value: "4310" } });
    fireEvent.change(screen.getByLabelText("修改原因"), { target: { value: "验证多参数提交" } });
    fireEvent.change(screen.getByLabelText("修改原因 fast_charge_current_limit_ma"), { target: { value: "验证首个参数提交" } });
    fireEvent.click(screen.getByRole("button", { name: "提交参数" }));

    fireEvent.click(screen.getAllByRole("button", { name: /提交本轮/ })[0]);

    const dialog = screen.getByRole("dialog", { name: "参数提交预览" });
    expect(within(dialog).getByText(/本轮提交包含\s*2\s*个参数修改/)).toBeInTheDocument();
    expect(within(dialog).getByText("fast_charge_current_limit_ma")).toBeInTheDocument();
    expect(within(dialog).getByText("charge_voltage_limit_mv")).toBeInTheDocument();
    expect(within(dialog).getByText(/4310/)).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "确认提交" }));
    act(() => {
      window.history.pushState(null, "", "/parameter-submissions");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

    expect(await screen.findByRole("table", { name: "我的提交" })).toBeInTheDocument();
    expect(document.querySelector(".workspace-header")).not.toBeInTheDocument();
    // Scope to the page content: the transient global toast legitimately
    // announces the submitted round id, but the history list must not leak it.
    const historyContent = document.querySelector("main.main-content") as HTMLElement;
    expect(within(historyContent).queryByText(/PRS-/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/本轮提交包含\s*2\s*项变更/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("fast_charge_current_limit_ma")).toBeInTheDocument();
    expect(screen.getByText("charge_voltage_limit_mv")).toBeInTheDocument();
  });

  it("shows API-created submission rounds for the current user display name", () => {
    window.history.replaceState(null, "", "/parameter-submissions");
    const simpleParameter = initialState.parameters.find((parameter) => parameter.name === "fast_charge_current_limit_ma");
    expect(simpleParameter).toBeDefined();
    const zhaoRound = {
      ...initialState.parameterSubmissionRounds[0],
      id: "api-zhao-round",
      projectId: simpleParameter!.projectId,
      projectName: "Aurora 量产平台",
      submitter: "Zhao Heng",
      createdAt: "刚刚",
      status: "硬件Committer检视" as const,
      summary: "Hardware User API 提交。",
      items: [
        {
          requestId: "api-zhao-request",
          parameterId: simpleParameter!.id,
          name: simpleParameter!.name,
          module: simpleParameter!.module,
          currentValue: "3850",
          targetValue: "3200",
          unit: simpleParameter!.unit,
          risk: simpleParameter!.risk,
          reason: "验证 API 提交按用户展示"
        }
      ]
    };

    render(
      <App
        initialAppState={{
          ...initialState,
          currentUserId: "u-zhao-heng",
          activeRoleId: "hardware-user",
          parameterSubmissionRounds: [zhaoRound]
        }}
      />
    );

    const historyPanel = screen.getByRole("table", { name: "我的提交" });
    expect(within(historyPanel).queryByRole("columnheader", { name: "提交人" })).not.toBeInTheDocument();
    expect(within(historyPanel).getByTitle(/^提交人：Zhao Heng/)).toHaveTextContent("我");
    expect(within(historyPanel).getAllByRole("row")).toHaveLength(2);
    expect(screen.getByText("fast_charge_current_limit_ma")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "提交轮次详情" })).toHaveTextContent("Zhao Heng");
    expect(screen.queryByText("当前还没有你的历史提交。")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "撤回本轮提交" })).toBeEnabled();
  });

  it("withdraws a submission round only after the confirm dialog is accepted", async () => {
    window.history.replaceState(null, "", "/parameter-submissions");
    const simpleParameter = initialState.parameters.find((parameter) => parameter.name === "fast_charge_current_limit_ma");
    expect(simpleParameter).toBeDefined();
    const zhaoRound = {
      ...initialState.parameterSubmissionRounds[0],
      id: "api-zhao-withdraw-round",
      projectId: simpleParameter!.projectId,
      projectName: "Aurora 量产平台",
      submitter: "Zhao Heng",
      createdAt: "刚刚",
      status: "硬件Committer检视" as const,
      summary: "待撤回轮次。",
      items: [
        {
          requestId: "api-zhao-withdraw-request",
          parameterId: simpleParameter!.id,
          name: simpleParameter!.name,
          module: simpleParameter!.module,
          currentValue: "3850",
          targetValue: "3200",
          unit: simpleParameter!.unit,
          risk: simpleParameter!.risk,
          reason: "验证撤回确认"
        }
      ]
    };

    render(
      <App
        initialAppState={{
          ...initialState,
          currentUserId: "u-zhao-heng",
          activeRoleId: "hardware-user",
          parameterSubmissionRounds: [zhaoRound]
        }}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "撤回本轮提交" }));
    // Nothing is withdrawn before confirmation.
    expect(screen.getByRole("region", { name: "提交轮次详情" })).not.toHaveTextContent("已撤回");
    const confirmDialog = await screen.findByRole("dialog", { name: "确认撤回本轮提交" });
    expect(confirmDialog).toHaveTextContent("待撤回轮次。");
    expect(confirmDialog).toHaveTextContent(/1 项变更，该轮请求将退出评审流程/);
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "确认撤回" }));

    await waitFor(() => {
      expect(screen.getByRole("region", { name: "提交轮次详情" })).toHaveTextContent("已撤回");
    });
  });

  it("formats ISO submission timestamps on the personal history page", () => {
    window.history.replaceState(null, "", "/parameter-submissions");
    const simpleParameter = initialState.parameters.find((parameter) => parameter.name === "fast_charge_current_limit_ma");
    expect(simpleParameter).toBeDefined();
    const zhaoRound = {
      ...initialState.parameterSubmissionRounds[0],
      id: "api-zhao-round-iso",
      projectId: simpleParameter!.projectId,
      projectName: "Aurora 量产平台",
      submitter: "Zhao Heng",
      createdAt: "2026-06-17T03:10:21.456Z",
      status: "硬件Committer检视" as const,
      summary: "Hardware User API 提交。",
      items: [
        {
          requestId: "api-zhao-request-iso",
          parameterId: simpleParameter!.id,
          name: simpleParameter!.name,
          module: simpleParameter!.module,
          currentValue: "3850",
          targetValue: "3200",
          unit: simpleParameter!.unit,
          risk: simpleParameter!.risk,
          reason: "验证时间格式"
        }
      ]
    };

    render(
      <App
        initialAppState={{
          ...initialState,
          currentUserId: "u-zhao-heng",
          activeRoleId: "hardware-user",
          parameterSubmissionRounds: [zhaoRound]
        }}
      />
    );

    expect(screen.queryByText("2026-06-17T03:10:21.456Z")).not.toBeInTheDocument();
    expect(screen.getAllByText(/分钟前|小时前|天前|2026/).length).toBeGreaterThan(0);
  });

  it("does not show role-owned submission rounds as personal history when a current user is known", () => {
    window.history.replaceState(null, "", "/parameter-submissions");
    const simpleParameter = initialState.parameters.find((parameter) => parameter.name === "fast_charge_current_limit_ma");
    expect(simpleParameter).toBeDefined();
    const roleOwnedRound = {
      ...initialState.parameterSubmissionRounds[0],
      id: "legacy-role-round",
      projectId: simpleParameter!.projectId,
      projectName: "Aurora 量产平台",
      submitter: "Hardware User",
      createdAt: "刚刚",
      items: [
        {
          requestId: "legacy-role-request",
          parameterId: simpleParameter!.id,
          name: simpleParameter!.name,
          module: simpleParameter!.module,
          currentValue: "3850",
          targetValue: "3200",
          unit: simpleParameter!.unit,
          risk: simpleParameter!.risk,
          reason: "旧角色名提交不应进入个人历史"
        }
      ]
    };

    render(
      <App
        initialAppState={{
          ...initialState,
          currentUserId: "u-zhao-heng",
          activeRoleId: "hardware-user",
          parameterSubmissionRounds: [roleOwnedRound]
        }}
      />
    );

    const emptyQueue = screen.getByRole("table", { name: "我的提交" });
    expect(within(emptyQueue).getAllByRole("row")).toHaveLength(1);
    expect(within(emptyQueue).queryByRole("columnheader")).not.toBeInTheDocument();
    expect(within(emptyQueue).getByRole("button", { name: "前往参数修改" })).toBeInTheDocument();
    expect(screen.queryByText("fast_charge_current_limit_ma")).not.toBeInTheDocument();
    expect(screen.getByText("暂无审核中的提交")).toBeInTheDocument();
  });

  it("keeps submission round detail copy to a single prompt line and a single-row timeline", async () => {
    window.history.replaceState(null, "", "/parameters");

    renderApp({ initialAppState: userState });

    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.click(screen.getByRole("button", { name: /编辑 charge_voltage_limit_mv/ }));
    fireEvent.change(screen.getByLabelText("目标值"), { target: { value: "4310" } });
    fireEvent.change(screen.getByLabelText("修改原因"), { target: { value: "验证提交轮次详情" } });
    fireEvent.change(screen.getByLabelText("修改原因 fast_charge_current_limit_ma"), { target: { value: "验证提交轮次首项" } });
    fireEvent.click(screen.getByRole("button", { name: "提交参数" }));
    fireEvent.click(screen.getAllByRole("button", { name: /提交本轮/ })[0]);

    const dialog = screen.getByRole("dialog", { name: "参数提交预览" });
    fireEvent.click(within(dialog).getByRole("button", { name: "确认提交" }));
    act(() => {
      window.history.pushState(null, "", "/parameter-submissions");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

    const detail = await screen.findByRole("region", { name: "提交轮次详情" });
    expect(within(detail).getAllByText(/本轮提交包含\s*\d+\s*项变更/)).toHaveLength(1);
  });

  it("renders complex DTS values in personal submission history without stretching the detail layout", () => {
    window.history.replaceState(null, "", "/parameter-submissions");
    const dtsParameter = initialState.parameters.find((parameter) => parameter.name === "dts_fast_charge_profile_matrix");
    expect(dtsParameter).toBeDefined();
    const complexRound = {
      ...initialState.parameterSubmissionRounds[0],
      id: "PRS-complex",
      projectId: dtsParameter!.projectId,
      projectName: "Aurora 量产平台",
      submitter: "Zhao Heng",
      createdAt: "刚刚",
      items: [
        {
          requestId: "PRQ-complex",
          parameterId: dtsParameter!.id,
          name: dtsParameter!.name,
          module: dtsParameter!.module,
          currentValue: dtsParameter!.currentValue,
          targetValue: dtsParameter!.currentValue.replace('"burst"', '"boost"'),
          unit: dtsParameter!.unit,
          risk: dtsParameter!.risk,
          valueKind: dtsParameter!.valueKind,
          reason: "同步 DTS 矩阵配置"
        }
      ]
    };

    render(
      <App
        initialAppState={{
          ...initialState,
          currentUserId: "u-zhao-heng",
          activeRoleId: "hardware-user",
          parameterSubmissionRounds: [complexRound]
        }}
      />
    );

    const detail = document.querySelector<HTMLElement>(".submission-round-detail");
    expect(detail).not.toBeNull();
    const complexCard = within(detail!).getByText("dts_fast_charge_profile_matrix").closest(".submission-diff-card");
    expect(complexCard).toHaveClass("submission-diff-card--history-complex");
    expect(complexCard!.querySelector(".diff-values")).not.toBeInTheDocument();
    expect(complexCard!.querySelector(".history-submission-code-grid")).not.toBeInTheDocument();

    const diff = complexCard!.querySelector<HTMLElement>(".history-submission-diff");
    expect(diff).toBeInTheDocument();
    expect(diff).toHaveClass("submission-preview-diff");
    expect(diff!.querySelectorAll(".submission-preview-diff-row[data-kind='remove']")).toHaveLength(1);
    expect(diff!.querySelectorAll(".submission-preview-diff-row[data-kind='add']")).toHaveLength(1);
    expect(diff!.querySelector(".submission-preview-diff-row[data-kind='remove'] code")).toHaveTextContent('"burst"');
    expect(diff!.querySelector(".submission-preview-diff-row[data-kind='add'] code")).toHaveTextContent('"boost"');
  });

  it("uses the same history card structure for simple values and compacts the submission metrics", () => {
    window.history.replaceState(null, "", "/parameter-submissions");
    const simpleParameter = initialState.parameters.find((parameter) => parameter.name === "fast_charge_current_limit_ma");
    expect(simpleParameter).toBeDefined();
    const simpleRound = {
      ...initialState.parameterSubmissionRounds[0],
      id: "PRS-simple",
      projectId: simpleParameter!.projectId,
      projectName: "Aurora 量产平台",
      submitter: "Zhao Heng",
      createdAt: "刚刚",
      items: [
        {
          requestId: "PRQ-simple",
          parameterId: simpleParameter!.id,
          name: simpleParameter!.name,
          module: simpleParameter!.module,
          currentValue: "3850",
          targetValue: "3200",
          unit: simpleParameter!.unit,
          risk: simpleParameter!.risk,
          reason: "同步推荐电流限制"
        }
      ]
    };

    render(
      <App
        initialAppState={{
          ...initialState,
          currentUserId: "u-zhao-heng",
          activeRoleId: "hardware-user",
          parameterSubmissionRounds: [simpleRound]
        }}
      />
    );

    const detail = screen.getByRole("region", { name: "提交轮次详情" });
    const simpleCard = within(detail).getByText("fast_charge_current_limit_ma").closest(".submission-diff-card");

    expect(simpleCard).toHaveClass("submission-diff-card--history");
    expect(simpleCard).not.toHaveClass("submission-diff-card--history-complex");
    expect(simpleCard!.querySelector(".diff-values")).not.toBeInTheDocument();
    expect(simpleCard!.querySelector(".history-submission-code-grid")).not.toBeInTheDocument();
    expect(within(simpleCard as HTMLElement).getAllByText("数值配置")).toHaveLength(1);
    expect(simpleCard!.querySelector(".history-submission-meta-row")).not.toBeInTheDocument();

    const diff = simpleCard!.querySelector<HTMLElement>(".history-submission-diff");
    expect(diff).toBeInTheDocument();
    expect(diff!.querySelector(".submission-preview-diff-row[data-kind='remove'] code")).toHaveTextContent("3850 mA");
    expect(diff!.querySelector(".submission-preview-diff-row[data-kind='add'] code")).toHaveTextContent("3200 mA");
  });

  it("withdraws legacy mock row detail while keeping parameter editing and no standalone comparison action", () => {
    window.history.replaceState(null, "", "/parameters");

    renderAppForCurrentPath();

    const topbar = document.querySelector(".topbar") as HTMLElement;
    expect(within(topbar).queryByRole("button", { name: /跨项目对比/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "对比参数" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "跨项目对比" })).not.toBeInTheDocument();

    const table = screen.getByRole("table");
    expect(within(table).getByText("fast_charge_current_limit_ma")).toBeInTheDocument();
    expect(within(table).getByRole("button", { name: "编辑 fast_charge_current_limit_ma" })).toBeInTheDocument();
    expect(within(table).queryByRole("button", { name: /^查看 / })).not.toBeInTheDocument();

    expect(window.location.pathname).toBe("/parameters");
    expect(screen.queryByRole("dialog", { name: /fast_charge_current_limit_ma/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "跨项目对比" })).not.toBeInTheDocument();
  });

  it("renders a no-entry state for the retired standalone comparison route without redirecting", () => {
    window.history.replaceState(null, "", "/parameter-comparison?project=nebula&module=Battery%20Safety");

    renderAppForCurrentPath();

    expect(window.location.pathname).toBe("/parameter-comparison");
    expect(screen.getByRole("region", { name: "页面不可用" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "页面不可用" })).toBeInTheDocument();
    expect(screen.queryByLabelText("打开 WiseAgent")).not.toBeInTheDocument();

    expect(screen.getByRole("link", { name: "参数工作台" })).toHaveAttribute("href", "/parameters");
    fireEvent.click(screen.getByRole("link", { name: "参数工作台" }));

    expect(window.location.pathname).toBe("/parameters");
  });

  it("requires a rejection reason when an admin sends a parameter request back", async () => {
    window.history.replaceState(null, "", "/parameter-review");

    renderApp({ initialAppState: adminState });
    fireEvent.click(screen.getByRole("button", { name: "查看 快充输入电流调整 提交详情" }));

    const reviewDetail = screen.getByRole("complementary", { name: "审阅详情" });
    const advanceButton = within(reviewDetail).getByRole("button", { name: "通过检视" });
    const rejectButton = within(reviewDetail).getByRole("button", { name: "打回修改" });

    expect(advanceButton).not.toHaveClass("full");
    expect(rejectButton).not.toHaveClass("full");

    fireEvent.click(rejectButton);

    const dialog = screen.getByRole("dialog", { name: "打回修改" });
    expect(within(dialog).getByRole("button", { name: "提交打回" })).toBeDisabled();
    const reasonInput = within(dialog).getByLabelText("打回原因");
    fireEvent.change(reasonInput, { target: { value: "热测试数据缺少高温工况说明，需要补充后再提交。" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "提交打回" }));

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "打回修改" })).not.toBeInTheDocument());
    await waitFor(() => expect(window.location.search).toContain("view=history"));
    await waitFor(() => expect(screen.getByRole("complementary", { name: "审阅详情" })).toHaveTextContent("已打回"));
    expect(screen.getByRole("complementary", { name: "审阅详情" })).toHaveTextContent("热测试数据缺少高温工况说明，需要补充后再提交。");
  });

  it("does not restore legacy pending initialization entries or actions in the review queue", async () => {
    const legacy = { ...adminState,
      parameterInitializationReviews: [{ id: "retired", projectId: "aurora", status: "pending", draftId: "old" }],
      parameterInitializationDrafts: [{ id: "old", projectId: "aurora", projectName: "Zephyr", parameterSnapshots: [] }]
    };
    renderApp({ path: "/parameter-changes?scope=review&project=aurora", initialAppState: legacy });
    await screen.findByRole("tab", { name: /待处理/ });
    expect(screen.queryByText("Zephyr 初始化")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "通过初始化" })).not.toBeInTheDocument();
  });

  it("shows a newly created project in the parameters selector immediately", async () => {
    const submittedState = appReducer({ ...initialState, activeRoleId: "admin" }, {
      type: "CREATE_PROJECT_FROM_SELECTION",
      draft: {
        projectName: "Zephyr",
        projectCode: "ZEP",
        ownerUserId: "u-xu-yun",
        sourceProjectIds: ["aurora", "nebula"],
        primarySourceProjectId: "aurora",
        supplementSourceProjectIds: ["nebula"],
        selectedModules: ["Battery Safety"],
        selectedRisks: ["Medium"],
        selectedParameterIds: ["battery-temp-target"],
        notes: "Initialize from Aurora"
      }
    });

    window.history.replaceState(null, "", "/parameters");

    render(<App initialAppState={{ ...submittedState, activeRoleId: "user" }} />);

    const projectSelect = screen.getByRole("combobox", { name: "项目" });
    await changeSelectValue(projectSelect, "Zephyr");

    expectSelectValue(projectSelect, "zep");
    expect(window.location.search).toContain("project=zep");
    expect(within(screen.getByRole("table")).getByText("battery_temp_target_c")).toBeInTheDocument();
    expect(within(screen.getByRole("table")).getByText("待项目确认")).toBeInTheDocument();
  });

  it("keeps newly created project queries on the retired comparison no-entry route", () => {
    const submittedState = appReducer({ ...initialState, activeRoleId: "admin" }, {
      type: "CREATE_PROJECT_FROM_SELECTION",
      draft: {
        projectName: "Zephyr",
        projectCode: "ZEP",
        ownerUserId: "u-xu-yun",
        sourceProjectIds: ["aurora", "nebula"],
        primarySourceProjectId: "aurora",
        supplementSourceProjectIds: ["nebula"],
        selectedModules: ["Battery Safety"],
        selectedRisks: ["Medium"],
        selectedParameterIds: ["battery-temp-target"],
        notes: "Initialize from Aurora"
      }
    });
    const createdProjectId = submittedState.configDraft.projects.find((project) => project.code === "ZEP")!.id;

    window.history.replaceState(null, "", `/parameter-comparison?project=${createdProjectId}`);

    render(<App initialAppState={{ ...submittedState, activeRoleId: "user" }} />);

    expect(window.location.pathname).toBe("/parameter-comparison");
    expect(window.location.search).toContain(`project=${createdProjectId}`);
    expect(screen.getByRole("region", { name: "页面不可用" })).toBeInTheDocument();
  });

  it("renders each recorded review decision once and excludes another request's audit", () => {
    window.history.replaceState(null, "", `/parameter-review?legacyRequest=${initialState.changeRequests[0].id}`);

    const decision = { id: "review-record", requestId: initialState.changeRequests[0].id, reviewerUserId: "u-wang-jie",
      decision: "advance" as const, fromStatus: "待审阅", toStatus: "硬件Committer检视", createdAt: "2026-05-11T12:00:00Z" };
    renderApp({ initialAppState: { ...initialState, activeRoleId: "committer", parameterReviewDecisions: [decision,
      { ...decision, id: "unrelated-record", requestId: "unrelated-request", reviewerUserId: "u-sun-mei" }] } });

    const reviewDetail = screen.getByRole("complementary", { name: "审阅详情" });

    fireEvent.click(within(reviewDetail).getByText("处理记录", { selector: "summary" }));
    const timeline = reviewDetail.querySelector(".vertical-timeline") as HTMLElement;
    expect(within(timeline).getAllByText("通过检视")).toHaveLength(1);
    expect(timeline).toHaveTextContent("Wang Jie：待审阅 → 硬件MDE检视");
    expect(within(timeline).getByText("提交变更")).toBeInTheDocument();
    expect(timeline).not.toHaveTextContent("Sun Mei");
    expect(timeline).not.toHaveTextContent("软件MDE检视");
    expect(timeline).not.toHaveTextContent("软件开发人员合入");
    expect(reviewDetail).not.toHaveTextContent("Committer");
    expect(reviewDetail).not.toHaveTextContent("User");
    expect(reviewDetail).toHaveTextContent("指定处理人 Wang Jie");
  });

  it("keeps the current assignment in the header without fabricating a recorded workflow step", () => {
    window.history.replaceState(null, "", `/parameter-review?legacyRequest=${initialState.changeRequests[0].id}`);

    renderAppForCurrentPath();

    const reviewDetail = screen.getByRole("complementary", { name: "审阅详情" });
    fireEvent.click(within(reviewDetail).getByText("处理记录", { selector: "summary" }));
    const timeline = reviewDetail.querySelector(".vertical-timeline") as HTMLElement;
    expect(within(timeline).getAllByText("提交变更")).toHaveLength(1);
    expect(timeline.querySelectorAll(".vertical-timeline-item")).toHaveLength(1);
    expect(timeline.querySelector(".vertical-timeline-item--current")).not.toBeInTheDocument();
    expect(within(reviewDetail).getByText("硬件MDE检视", { selector: ".status-badge" })).toBeVisible();
    expect(reviewDetail).not.toHaveTextContent("硬件Committer检视");
    expect(reviewDetail).toHaveTextContent("指定处理人 Wang Jie");
    expect(within(reviewDetail).queryByText("当前流程")).not.toBeInTheDocument();
  });

  it("consumes parameter review context from project and module query strings", () => {
    window.history.replaceState(null, "", "/parameter-review?project=aurora&module=Battery%20Safety");

    renderAppForCurrentPath();

    const reviewDetail = screen.getByRole("complementary", { name: "审阅详情" });

    expect(reviewDetail).toHaveTextContent("Battery Safety");
    expect(reviewDetail).toHaveTextContent("电池目标温度下调");
    expect(reviewDetail).not.toHaveTextContent(/PRQ-\d+/);
  });

  it("falls back to module-only matching for parameter review query strings", () => {
    window.history.replaceState(null, "", "/parameter-review?module=Charging%20Policy");

    renderAppForCurrentPath();

    const reviewDetail = screen.getByRole("complementary", { name: "审阅详情" });

    expect(reviewDetail).toHaveTextContent("Charging Policy");
    const oldestMatchingRequest = initialState.changeRequests
      .filter((request) => request.module === "Charging Policy" && request.status === "硬件Committer检视")
      .sort((left, right) => Date.parse(left.createdAtTs) - Date.parse(right.createdAtTs))[0];
    expect(reviewDetail).toHaveTextContent(oldestMatchingRequest.title);
    expect(reviewDetail).not.toHaveTextContent(/PRQ-\d+/);
  });

  it("omits the duplicate in-page header on the parameter review workbench", () => {
    window.history.replaceState(null, "", "/parameter-review");

    renderAppForCurrentPath();

    expect(document.querySelector(".workbench-page > .page-header")).not.toBeInTheDocument();
    expect(document.querySelector(".topbar-title")).toHaveTextContent("变更中心");
  });

  it("keeps parameter review filters together above the compact table", () => {
    window.history.replaceState(null, "", "/parameter-review");

    renderAppForCurrentPath();

    const table = screen.getByRole("table");
    const filters = document.querySelector(".review-inbox__filters") as HTMLElement;

    fireEvent.click(within(filters).getByRole("button", { name: "筛选" }));
    expect(document.querySelector(".review-queue-filters")).not.toBeInTheDocument();
    expect(within(filters).getByRole("button", { name: "筛选模块" })).toBeInTheDocument();
    expect(within(filters).getByRole("button", { name: "筛选提交人" })).toBeInTheDocument();
    expect(within(table).queryByRole("button", { name: /筛选/ })).not.toBeInTheDocument();

    fireEvent.click(within(filters).getByRole("button", { name: "筛选提交人" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "H. Zhao" }));

    expect(within(filters).getByRole("button", { name: "筛选提交人" })).toHaveClass("active");
    expect(within(table).getByText("快充输入电流调整")).toBeInTheDocument();
    expect(within(table).queryByText("电池目标温度下调")).not.toBeInTheDocument();
  });

  it("keeps three review data columns and the project, module, submitter, and status filters", () => {
    window.history.replaceState(null, "", "/parameter-review");

    // Status filtering is offered only when the queue contains multiple statuses.
    renderApp({ initialAppState: adminState });

    const table = screen.getByRole("table");
    const filters = document.querySelector(".review-inbox__filters") as HTMLElement;
    fireEvent.click(within(filters).getByRole("button", { name: "筛选" }));
    const checks: Array<[string, string]> = [
      ["筛选模块", "Charging Policy"],
      ["筛选提交人", "H. Zhao"],
      ["筛选状态", "硬件MDE检视"]
    ];
    expect(within(table).getAllByRole("columnheader").map((header) => header.textContent).filter(Boolean)).toEqual(["变更", "提交时间", "状态"]);
    expect(within(filters).getByRole("searchbox", { name: "搜索审阅请求" })).toBeInTheDocument();

    for (const [buttonName, optionName] of checks) {
      fireEvent.click(within(filters).getByRole("button", { name: buttonName }));
      if (buttonName === "筛选模块") {
        expandModuleTreeNode("Power");
        expandModuleTreeNode("Charging");
      }
      expect(screen.getByRole("checkbox", { name: optionName })).toBeInTheDocument();
      fireEvent.click(within(filters).getByRole("button", { name: buttonName }));
    }

    expect(screen.queryByRole("button", { name: "筛选请求编号" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "筛选变更" })).not.toBeInTheDocument();

    fireEvent.click(within(filters).getByRole("button", { name: "筛选状态" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "硬件MDE检视" }));
    const visibleBodyRows = Array.from(table.querySelectorAll("tbody tr"));
    expect(visibleBodyRows.length).toBeGreaterThan(0);
    expect(visibleBodyRows.every((row) => row.textContent?.includes("硬件MDE检视"))).toBe(true);
    expect(within(table).getByText("快充输入电流调整")).toBeInTheDocument();
  });

  it("does not expose request identifiers in the parameter review UI", () => {
    window.history.replaceState(null, "", "/parameter-review");

    renderAppForCurrentPath();

    const requestIdPattern = /PRQ-\d+|PRS-\d+/;

    expect(screen.queryByRole("columnheader", { name: "请求编号" })).not.toBeInTheDocument();
    expect(screen.getByRole("table")).not.toHaveTextContent(requestIdPattern);
    expect(screen.getByRole("complementary", { name: "审阅详情" })).not.toHaveTextContent(requestIdPattern);
  });

  it("keeps Excel-style header filters next to their header labels", () => {
    const styles = readStylesheet("src/styles.css") + readStylesheet("src/features/parameter-review/parameter-review.css");
    const reviewHeader = declarationsFor(styles, ".review-column-filter-head");
    expect(reviewHeader.gap).toBe("var(--space-1)");
  });

  it("switches the review table between pending requests and role-specific review history", () => {
    window.history.replaceState(null, "", "/parameter-review");

    renderAppForCurrentPath();

    const pendingTab = screen.getByRole("tab", { name: "待处理" });
    const historyTab = screen.getByRole("tab", { name: "已处理" });
    const pendingTable = screen.getByRole("table");

    expect(pendingTab).toHaveAttribute("aria-selected", "true");
    expect(within(pendingTable).getByText("快充输入电流调整")).toBeInTheDocument();
    expect(within(pendingTable).queryByText("无线充热降额比例调整")).not.toBeInTheDocument();

    fireEvent.mouseDown(historyTab, { button: 0, ctrlKey: false });

    const historyTable = screen.getByRole("table");
    expect(historyTab).toHaveAttribute("aria-selected", "true");
    expect(within(historyTable).getByText("无线充热降额比例调整")).toBeInTheDocument();
    expect(within(historyTable).queryByText("快充输入电流调整")).not.toBeInTheDocument();

    fireEvent.click(within(historyTable).getByText("无线充热降额比例调整"));

    const reviewDetail = screen.getByRole("complementary", { name: "审阅详情" });
    expect(reviewDetail).toHaveTextContent("无线充热降额比例调整");
    expect(reviewDetail).not.toHaveTextContent(/PRQ-\d+/);
    expect(within(reviewDetail).queryByRole("button", { name: "通过检视" })).not.toBeInTheDocument();
    expect(within(reviewDetail).queryByRole("button", { name: "打回修改" })).not.toBeInTheDocument();

    fireEvent.mouseDown(pendingTab, { button: 0, ctrlKey: false });

    expect(pendingTab).toHaveAttribute("aria-selected", "true");
    expect(historyTab).toHaveAttribute("aria-selected", "false");
    const restoredPendingTable = screen.getByRole("table");
    expect(within(restoredPendingTable).getByText("快充输入电流调整")).toBeInTheDocument();
    expect(within(restoredPendingTable).queryByText("无线充热降额比例调整")).not.toBeInTheDocument();
  });

  it("labels and aligns the review change column", () => {
    window.history.replaceState(null, "", "/parameter-review");

    renderAppForCurrentPath();

    expect(screen.getByRole("columnheader", { name: "变更" })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "建议变更" })).not.toBeInTheDocument();

    const changeCell = screen.getByRole("table").querySelector<HTMLTableCellElement>("td.change-cell");

    expect(changeCell).toBeInTheDocument();
    expect(changeCell?.firstElementChild).toHaveClass("review-inbox__project");
    expect(changeCell?.firstElementChild?.nextElementSibling).toHaveClass("review-inbox__summary");
    expect(within(changeCell!).getByRole("button")).toHaveAttribute("data-size", "sm");
  });

  it("shows frozen scalar evidence inline from the review table change column", () => {
    window.history.replaceState(null, "", "/parameter-review");

    renderAppForCurrentPath();

    const row = screen.getByRole("row", { name: /快充输入电流调整/ });
    fireEvent.click(within(row).getByRole("button", { name: "查看 快充输入电流调整 提交详情" }));
    const detail = screen.getByRole("complementary", { name: "审阅详情" });
    expect(detail).toHaveFocus();
    expect(screen.queryByRole("dialog", { name: "提交详情" })).not.toBeInTheDocument();
    expect(within(detail).queryByRole("button", { name: "展开完整对比" })).not.toBeInTheDocument();
    const evidence = within(detail).getByRole("region", { name: "本条变更" });
    expect(evidence).toHaveTextContent("fast_charge_current_limit_ma");
    expect(detail).not.toHaveTextContent(/PRQ-\d+|PRS-\d+/);
    expect(evidence.querySelector(".diff-values")).not.toBeInTheDocument();
    expect(evidence.querySelector(".history-submission-diff")).toBeInTheDocument();
    expect(evidence.querySelector(".submission-preview-diff-row[data-kind='remove'] code")).toHaveTextContent("3800 mA");
    expect(evidence.querySelector(".submission-preview-diff-row[data-kind='add'] code")).toHaveTextContent("3200 mA");
  });

  it("summarizes complex parameter changes in the review table instead of flattening config values", () => {
    window.history.replaceState(null, "", "/parameter-review");
    const complexParameter = initialState.parameters.find((parameter) => parameter.name === "dts_fast_charge_profile_matrix");
    expect(complexParameter).toBeDefined();
    const complexTargetValue = complexParameter!.currentValue.replace('"burst"', '"boost"');
    const complexRequest = {
      ...initialState.changeRequests[0],
      id: "PRQ-complex-table",
      submissionRoundId: "PRS-complex-table",
      projectId: complexParameter!.projectId,
      parameterId: complexParameter!.id,
      module: complexParameter!.module,
      title: complexParameter!.name,
      currentValue: complexParameter!.currentValue,
      targetValue: complexTargetValue,
      valueKind: "complex" as const,
      submitter: "Xu Yun",
      status: "硬件Committer检视" as const
    };

    render(
      <App
        initialAppState={{
          ...initialState,
          activeRoleId: "admin",
          changeRequests: [complexRequest, ...initialState.changeRequests]
        }}
      />
    );

    const row = screen.getByRole("row", { name: /dts_fast_charge_profile_matrix/ });
    const summary = row.querySelector(".review-inbox__summary");

    expect(summary).toBeInTheDocument();
    expect(summary).toHaveTextContent("dts_fast_charge_profile_matrix");
    expect(summary).toHaveTextContent("复杂配置");
    expect(summary).toHaveTextContent("4 行 · 当前与目标不同");
    const preview = row.querySelector(".review-change-complex-summary__meta");
    expect(preview).toHaveAttribute("title");
    expect(preview?.getAttribute("title")).not.toContain('"burst"');
    expect(preview?.getAttribute("title")).not.toContain('"boost"');
    expect(row).not.toHaveTextContent('"burst"');
    expect(row).not.toHaveTextContent('"boost"');
  });

  it("summarizes flattened complex review changes when valueKind is missing on the request", () => {
    window.history.replaceState(null, "", "/parameter-review");
    const complexParameter = initialState.parameters.find((parameter) => parameter.name === "battery_thermal_derate_curve");
    expect(complexParameter).toBeDefined();
    const flattenedCurrent =
      "battery-thermal-derate-curve = < 0 38 3800 4350 1 42 3200 4320 2 45 2600 4280 >;";
    const flattenedTarget =
      "battery-thermal-derate-curve = < 0 38 3800 4350 1 42 3200 4320 2 45 2600 4380 >;";
    const complexRequest = {
      ...initialState.changeRequests[0],
      id: "PRQ-complex-flattened",
      submissionRoundId: "PRS-complex-flattened",
      projectId: complexParameter!.projectId,
      parameterId: complexParameter!.id,
      module: complexParameter!.module,
      title: complexParameter!.name,
      currentValue: flattenedCurrent,
      targetValue: flattenedTarget,
      submitter: "Xu Yun",
      status: "硬件Committer检视" as const
    };

    render(
      <App
        initialAppState={{
          ...initialState,
          activeRoleId: "admin",
          changeRequests: [complexRequest, ...initialState.changeRequests]
        }}
      />
    );

    const row = screen.getByRole("row", { name: /battery_thermal_derate_curve/ });
    const summary = row.querySelector(".review-inbox__summary");

    expect(summary).toBeInTheDocument();
    expect(summary).toHaveTextContent("battery_thermal_derate_curve");
    expect(summary).toHaveTextContent("复杂配置");
    expect(summary).toHaveTextContent("当前与目标不同");
    expect(row).not.toHaveTextContent("4280 >;");
    expect(row).not.toHaveTextContent("4380 >;");
  });

  it("renders a structured review detail summary for complex parameters", () => {
    window.history.replaceState(null, "", "/parameter-review");
    const complexParameter = initialState.parameters.find((parameter) => parameter.name === "battery_thermal_derate_curve");
    expect(complexParameter).toBeDefined();
    const flattenedCurrent =
      "battery-thermal-derate-curve = < 0 38 3800 4350 1 42 3200 4320 2 45 2600 4280 >;";
    const flattenedTarget =
      "battery-thermal-derate-curve = < 0 38 3800 4350 1 42 3200 4320 2 45 2600 4380 >;";
    const complexRequest = {
      ...initialState.changeRequests[0],
      id: "PRQ-complex-detail-summary",
      submissionRoundId: "PRS-complex-detail-summary",
      projectId: complexParameter!.projectId,
      parameterId: complexParameter!.id,
      module: complexParameter!.module,
      title: complexParameter!.name,
      currentValue: flattenedCurrent,
      targetValue: flattenedTarget,
      aiSummary: `${complexParameter!.name} changes from ${flattenedCurrent} to ${flattenedTarget}.`,
      submitter: "Xu Yun",
      status: "硬件Committer检视" as const
    };

    render(
      <App
        initialAppState={{
          ...initialState,
          activeRoleId: "admin",
          changeRequests: [complexRequest, ...initialState.changeRequests]
        }}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "查看 battery_thermal_derate_curve 提交详情" }));

    const reviewDetail = screen.getByRole("complementary", { name: "审阅详情" });
    expect(within(reviewDetail).getByRole("heading", { name: "battery_thermal_derate_curve" })).toBeInTheDocument();
    expect(within(reviewDetail).getByRole("button", { name: "展开完整对比" })).toBeInTheDocument();
    expect(reviewDetail).not.toHaveTextContent("changes from");
    expect(reviewDetail.querySelector(".review-detail-hero")).not.toHaveTextContent("4280 >;");
    expect(reviewDetail.querySelector(".history-submission-diff")).toHaveTextContent(flattenedCurrent);
    expect(reviewDetail.querySelector(".history-submission-diff")).toHaveTextContent(flattenedTarget);
    expect(reviewDetail).not.toHaveTextContent("Risk level:");

    fireEvent.click(within(reviewDetail).getByRole("button", { name: "展开完整对比" }));
    const dialog = screen.getByRole("dialog", { name: "完整对比" });
    expect(dialog).toHaveTextContent(flattenedCurrent);
    expect(dialog).toHaveTextContent(flattenedTarget);
  });

  it("keeps scalar review changes with trailing whitespace in the simple value layout", () => {
    window.history.replaceState(null, "", "/parameter-review");
    const scalarParameter = initialState.parameters.find((parameter) => parameter.name === "battery_health_reserve_pct");
    expect(scalarParameter).toBeDefined();
    const scalarRequest = {
      ...initialState.changeRequests[0],
      id: "PRQ-scalar-whitespace",
      submissionRoundId: "PRS-scalar-whitespace",
      projectId: scalarParameter!.projectId,
      parameterId: scalarParameter!.id,
      module: scalarParameter!.module,
      title: scalarParameter!.name,
      currentValue: "15",
      targetValue: "13\n",
      submitter: "Xu Yun",
      status: "硬件Committer检视" as const
    };

    render(
      <App
        initialAppState={{
          ...initialState,
          activeRoleId: "admin",
          changeRequests: [scalarRequest, ...initialState.changeRequests]
        }}
      />
    );

    const row = screen.getByRole("row", { name: /battery_health_reserve_pct/ });
    const changeButton = within(row).getByRole("button", { name: "查看 battery_health_reserve_pct 提交详情" });

    expect(changeButton.querySelector(".parameter-value-summary")).not.toBeInTheDocument();
    expect(changeButton.querySelector(".review-change-complex-summary")).not.toBeInTheDocument();
    const values = row.querySelector<HTMLElement>(".review-inbox__change-preview .value-change__values");
    expect(values).toHaveTextContent("15");
    expect(values).toHaveTextContent("13");
    expect(changeButton).not.toContainElement(values);
    expect(row).not.toHaveTextContent("复杂配置");
  });

  it("renders mixed simple and complex review submission details with the history diff layout", () => {
    window.history.replaceState(null, "", "/parameter-review");
    const simpleParameter = initialState.parameters.find((parameter) => parameter.name === "soc_estimation_smoothing");
    const complexParameter = initialState.parameters.find((parameter) => parameter.name === "dts_fast_charge_profile_matrix");
    expect(simpleParameter).toBeDefined();
    expect(complexParameter).toBeDefined();
    const complexTargetValue = complexParameter!.currentValue.replace('"burst"', '"boost"');
    const mixedRound = {
      ...initialState.parameterSubmissionRounds[0],
      id: "PRS-mixed",
      projectId: complexParameter!.projectId,
      projectName: "Aurora 量产平台",
      submitter: "Admin",
      createdAt: "刚刚",
      status: "硬件Committer检视" as const,
      summary: "本轮提交包含 2 个参数修改。",
      items: [
        {
          requestId: "PRQ-mixed-complex",
          parameterId: complexParameter!.id,
          name: complexParameter!.name,
          module: complexParameter!.module,
          currentValue: complexParameter!.currentValue,
          targetValue: complexTargetValue,
          unit: complexParameter!.unit,
          risk: complexParameter!.risk,
          valueKind: complexParameter!.valueKind,
          reason: "同步 DTS 矩阵配置"
        },
        {
          requestId: "PRQ-mixed-simple",
          parameterId: simpleParameter!.id,
          name: simpleParameter!.name,
          module: simpleParameter!.module,
          currentValue: "0.82",
          targetValue: "0.88",
          unit: simpleParameter!.unit,
          risk: simpleParameter!.risk,
          valueKind: simpleParameter!.valueKind,
          reason: "同步 SOC 平滑系数"
        }
      ]
    };
    const mixedRequests = mixedRound.items.map((item, index) => ({
      ...initialState.changeRequests[index],
      id: item.requestId,
      submissionRoundId: mixedRound.id,
      projectId: mixedRound.projectId,
      parameterId: item.parameterId,
      module: item.module,
      title: item.name,
      currentValue: item.currentValue,
      targetValue: item.targetValue,
      submitter: mixedRound.submitter,
      status: "硬件Committer检视" as const
    }));

    render(
      <App
        initialAppState={{
          ...initialState,
          activeRoleId: "admin",
          parameterSubmissionRounds: [mixedRound, ...initialState.parameterSubmissionRounds],
          changeRequests: [...mixedRequests, ...initialState.changeRequests]
        }}
      />
    );

    const row = screen.getByRole("row", { name: /dts_fast_charge_profile_matrix/ });
    fireEvent.click(within(row).getByRole("button", { name: "查看 dts_fast_charge_profile_matrix 提交详情" }));
    fireEvent.click(screen.getByRole("button", { name: "查看本轮其他 1 项" }));

    const dialog = screen.getByRole("dialog", { name: "本轮变更" });
    expect(dialog).toHaveClass("submission-dialog--wide");
    expect(within(dialog).getByText("dts_fast_charge_profile_matrix")).toBeInTheDocument();
    expect(within(dialog).getByText("soc_estimation_smoothing")).toBeInTheDocument();
    expect(dialog.querySelector(".diff-values")).not.toBeInTheDocument();
    expect(dialog.querySelectorAll(".history-submission-diff")).toHaveLength(2);
    expect(dialog.querySelector(".submission-preview-diff-row[data-kind='remove'] code")).toHaveTextContent('"burst"');
    expect(dialog.querySelector(".submission-preview-diff-row[data-kind='add'] code")).toHaveTextContent('"boost"');
    expect(dialog).toHaveTextContent("0.82 ratio");
    expect(dialog).toHaveTextContent("0.88 ratio");
  });

  it("keeps synthesized scalar evidence inline when a review row has no stored submission round", () => {
    window.history.replaceState(null, "", "/parameter-review");

    renderAppForCurrentPath();

    const row = screen.getByRole("row", { name: /预充阶段电压上限微调/ });
    fireEvent.click(within(row).getByRole("button", { name: "查看 预充阶段电压上限微调 提交详情" }));
    const detail = screen.getByRole("complementary", { name: "审阅详情" });
    const request = initialState.changeRequests.find((item) => item.title === "预充阶段电压上限微调")!;
    const evidence = within(detail).getByRole("region", { name: "本条变更" });
    expect(detail).toHaveTextContent("预充阶段电压上限微调");
    expect(detail).not.toHaveTextContent(/PRQ-\d+|PRS-\d+/);
    expect(evidence.querySelector(".submission-preview-diff-row[data-kind='remove'] code")).toHaveTextContent(request.currentValue);
    expect(evidence.querySelector(".submission-preview-diff-row[data-kind='add'] code")).toHaveTextContent(request.targetValue);
    expect(within(detail).queryByRole("button", { name: "展开完整对比" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens the log upload dialog only after upload simulation", async () => {
    window.history.replaceState(null, "", "/logs");

    renderAppForCurrentPath();

    const upload = await screen.findByRole("button", { name: /上传新日志/ });
    expect(screen.queryByRole("dialog", { name: "上传日志" })).not.toBeInTheDocument();

    fireEvent.click(upload);

    expect(screen.getByRole("dialog", { name: "上传日志" })).toBeInTheDocument();
  });

  it("keeps the log upload action available while API log hydration is empty", async () => {
    window.history.replaceState(null, "", "/logs?project=aurora");

    render(
      <App
        initialAppState={{ ...userState, activeProjectId: "aurora", logs: [], archivedLogIds: [] }}
        runtimeMode="api"
        authClient={createTestAuthClient("admin")}
        parameterRepository={createTestParameterRepository()}
        logAnalysisRepository={createTestLogAnalysisRepository([])}
        debuggingGateway={createAppDebuggingGateway()}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "上传日志" })).toBeEnabled();
    });
    fireEvent.click(screen.getByRole("button", { name: "上传日志" }));
    expect(screen.getByRole("dialog", { name: "上传日志" })).toBeInTheDocument();
  });

  it("switches log analysis content from clickable history records", () => {
    window.history.replaceState(null, "", "/logs");

    renderAppForCurrentPath();

    const history = screen.getByRole("complementary", { name: "历史日志记录" });
    expect(within(history).getByRole("button", { name: /charging_thermal_trace_20260504\.log/ })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(screen.getByRole("heading", { name: "正在分析…" })).toBeInTheDocument();
    expect(screen.queryByText("快充阶段电池包温升过快，触发热降额链路。")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "日志分析证据链" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "分析结果" })).not.toBeInTheDocument();

    fireEvent.click(within(history).getByRole("button", { name: /usb_pd_negotiation_20260503\.log/ }));

    expect(screen.getByText("PD 协商在 9V/3A 档位稳定完成，未出现握手重试。")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "日志分析证据链" })).toBeInTheDocument();
    expect(screen.getByText("建议：保留 9V/3A 充电档位")).toBeInTheDocument();
    expect(screen.getAllByText(/PD_CTRL Accept profile 9V\/3A/)).toHaveLength(2);

    fireEvent.click(within(history).getByRole("button", { name: /thermal_snapshot\.bin/ }));

    expect(screen.getByText("日志处理失败")).toBeInTheDocument();
    expect(screen.getByText("二进制格式不支持。请导出 .log / .txt / .csv / .json 文本日志。")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "日志分析证据链" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "分析结果" })).not.toBeInTheDocument();
  });

  it("shows a log analysis evidence chain instead of suggested actions", () => {
    window.history.replaceState(null, "", "/logs?logId=log-auth");

    renderAppForCurrentPath();

    const analysis = screen.getByRole("region", { name: "分析结果" });
    expect(within(analysis).getByText("原始日志")).toBeInTheDocument();
    expect(within(analysis).getByText("日志分析证据链")).toBeInTheDocument();
    expect(within(analysis).getByText("证据 01")).toBeInTheDocument();
    expect(within(analysis).getByText("证据 02")).toBeInTheDocument();
    expect(within(analysis).getByText("证据 03")).toBeInTheDocument();
    expect(within(analysis).getByText("SourceCap includes 5V/3A, 9V/3A, 12V/2.25A")).toBeInTheDocument();
    expect(within(analysis).getByText(/#9 09:18:11 INFO \[PD_CTRL\]/)).toBeInTheDocument();
    expect(within(analysis).getByText("适配器上报的 SourceCap 覆盖目标档位，具备稳定协商基础。")).toBeInTheDocument();
    expect(within(analysis).queryByText("建议动作")).not.toBeInTheDocument();
    expect(within(analysis).queryByText("应用缓解措施")).not.toBeInTheDocument();
  });

  it("uses Chinese visible copy on every page surface", async () => {
    const pageChecks = [
      {
        path: "/",
        present: [
          "让业务流程更智能、更高效、更可控",
          "雷泽把参数管理、设备调试、日志分析和知识库连接成一条可审阅工作流",
          "参数管理",
          "调试平台"
        ],
        absent: ["WiseEff Prototype", "Linear is a better way", "Powering the world's best product teams", "Issue tracking you'll enjoy using"]
      },
      {
        path: "/parameter-home",
        present: ["热榜", "概览", "项目参数", "变更中心"],
        absent: [
          "推荐依据",
          "保留原看板指标，用来解释工作台行动排序",
          "参数总量",
          "管理项目总数",
          "修改频次",
          "开发人员总数",
          "WiseEff Prototype",
          "Linear is a better way",
          "Powering the world's best product teams",
          "Issue tracking you'll enjoy using",
          "热门模块",
          "关键参数变化",
          "审核合入情况",
          "对比分析"
        ]
      },
      {
        path: "/parameters",
        present: ["重要性", "参数名称", "当前 → 推荐", "范围 / 单位", "更新时间"],
        absent: ["Filters", "All", "Current", "Range / Unit", "Importance", "Updated"]
      },
      {
        path: "/parameter-comparison",
        present: ["页面不可用", "参数工作台"],
        absent: [
          "Parameters",
          "Comparison",
          "AUR-Prod",
          "NEB-RD",
          "差异参数",
          "高重要性差异",
          "仅看差异",
          "当前选择 AUR-Prod",
          "当前选择 NEB-RD",
          "需要审阅后同步",
          "WiseAgent 已生成风险说明",
          "生产 vs 预发",
          "Export",
          "Sync Selected",
          "Parameter Key",
          "OpsAgent",
          "OpsAgent Insights",
          "View Historical Latency"
        ]
      },
      {
        path: "/parameter-review",
        present: ["待处理", "已处理", "变更", "处理记录", "前后对比", "提交人"],
        absent: ["Filter Queue", "Pending Requests", "Req ID", "Submitter", "Proposed Change", "Change History", "Targeting module"]
      },
      {
        path: "/parameter-admin",
        present: ["参数管理后台", "组织级", "项目级", "参数定义", "模块导航", "设备树资源"],
        absent: ["项目参数 Admin", "items", "events", "建设中", "目录发布", "项目值批量导入"]
      },
      {
        path: "/logs?logId=log-auth",
        present: ["上传新日志", "分析结果", "原始日志", "日志分析证据链"],
        absent: ["Unsupported Log Format", "Drag and drop log files here", "Analysis Results", "Suggested Actions", "Apply Mitigation", "建议动作", "应用缓解措施"]
      },
      {
        path: "/log-admin",
        present: ["日志分析管理后台", "概览", "降级到规则", "通用分析"],
        absent: ["日志分析 Admin", "Failed", "Complete", "Processing"]
      },
      {
        path: "/debugging",
        present: ["页面暂时不可用"],
        absent: ["实时可调参数"]
      },
      {
        path: "/debugging-admin",
        present: ["调试管理后台", "参数调试", "节点调试", "DTS 重载配置"],
        absent: ["参数调试 Admin", "Ready"]
      },
      {
        path: "/debugging-admin/nodes",
        present: ["调试管理后台", "参数调试", "节点调试", "可调节点"],
        absent: ["参数调试 Admin", "Ready"]
      }
    ];

    for (const { path, present, absent } of pageChecks) {
      cleanup();
      window.history.replaceState(null, "", path);
      renderAppForCurrentPath();

      await waitFor(() => {
        for (const text of present) expect(document.body).toHaveTextContent(text);
        for (const text of absent) expect(document.body).not.toHaveTextContent(text);
      });
    }
  });

  it("uses Chinese helper copy in the global chrome", () => {
    window.history.replaceState(null, "", "/parameters");

    renderAppForCurrentPath();

    expect(screen.getByText("雷泽")).toBeInTheDocument();
    expect(screen.queryByText("Driven by AI")).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("Context-Aware Insight");
    expect(screen.queryByPlaceholderText("Ask OpsAgent...")).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("OpsAgent");
  });

  it("renders the parameter debugging workspace route as unavailable", () => {
    window.history.replaceState(null, "", "/debugging");

    renderAppForCurrentPath();

    expect(screen.getByRole("heading", { level: 2, name: "页面暂时不可用" })).toBeInTheDocument();
    expect(screen.queryByText("实时可调参数")).not.toBeInTheDocument();
    const replacement = within(screen.getByRole("main")).getByRole("link", { name: "节点调试" });
    expect(replacement).toHaveAttribute("href", "/node-debugging");
    fireEvent.click(replacement);
    expect(window.location.pathname).toBe("/node-debugging");
  });

  it("uses the shell project selector for parameters and local filtering for the change center", () => {
    window.history.replaceState(null, "", "/parameters");
    renderAppForCurrentPath();
    const topbar = document.querySelector<HTMLElement>(".topbar");
    expect(topbar).not.toBeNull();
    expect(within(topbar as HTMLElement).getByRole("combobox", { name: "项目" })).toHaveClass("topbar-project-select");

    cleanup();
    window.history.replaceState(null, "", "/parameter-review");
    renderAppForCurrentPath();
    expect(screen.getByRole("combobox", { name: "项目" })).toHaveTextContent("全部项目");
    expect(document.querySelector(".topbar-project-select")).not.toBeInTheDocument();

    ["/parameter-home", "/parameter-admin", "/parameter-admin/projects", "/logs", "/log-admin", "/node-debugging", "/debugging-admin", "/debugging-admin/nodes"].forEach((path) => {
      cleanup();
      window.history.replaceState(null, "", path);
      renderAppForCurrentPath();

      const topbar = document.querySelector<HTMLElement>(".topbar");
      expect(topbar).not.toBeNull();
      expect(within(topbar as HTMLElement).queryByRole("combobox", { name: "项目" })).not.toBeInTheDocument();
    });
  });

  it("keeps the platform homepage as the root surface", () => {
    renderAppForCurrentPath();

    expect(screen.getByRole("heading", { name: "让业务流程更智能、更高效、更可控" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "智能参数管理" })).not.toBeInTheDocument();
    const footers = screen.getAllByRole("contentinfo");
    expect(footers).toHaveLength(1);
    expect(footers[0]).toHaveTextContent("版本 v0.1.0");
  });

  it("ends a normal authenticated page with one shared footer and current-page feedback", async () => {
    window.history.replaceState(null, "", "/parameter-home");

    renderAppForCurrentPath();

    const main = screen.getByRole("main", { name: "参数管理首页" });
    const footer = screen.getByLabelText("页脚信息", { selector: "footer" });
    expect(main).toContainElement(footer);
    expect(footer).toHaveTextContent("©");
    expect(footer).toHaveTextContent("版本 v0.1.0");

    fireEvent.click(within(footer).getByRole("button", { name: "问题反馈" }));
    const dialog = await screen.findByRole("dialog", { name: "问题反馈" });
    expect(within(dialog).getByText("我的工作台")).toBeInTheDocument();
    expect(within(dialog).getByText("/parameter-home")).toBeInTheDocument();
  });

  it("keeps feedback available in a footer below the full-height project configuration workbench", () => {
    window.history.replaceState(null, "", "/parameter-admin/projects/project-1/configuration");

    renderAppForCurrentPath();

    expect(screen.getByLabelText("页脚信息", { selector: "footer" })).toBeInTheDocument();
  });

  it.each(platformRoles)("keeps a persistent feedback button for $id when the sidebar is expanded or collapsed", async ({ id }) => {
    window.history.replaceState(null, "", "/parameter-home");
    renderApp({ initialAppState: { ...initialState, activeRoleId: id } });

    const sidebar = screen.getByRole("complementary", { name: "主导航侧边栏" });
    const feedbackEntry = within(sidebar).getByRole("button", { name: "问题反馈" });
    expect(sidebar.querySelector(".nav-scroll")).not.toContainElement(feedbackEntry);
    fireEvent.click(within(sidebar).getByRole("button", { name: "收起侧边栏" }));
    expect(within(sidebar).getByRole("button", { name: "问题反馈" })).toBeEnabled();
    fireEvent.click(feedbackEntry);
    const dialog = await screen.findByRole("dialog", { name: "问题反馈" });
    expect(within(dialog).getByText("/parameter-home")).toBeInTheDocument();
  });

  it("provides sidebar and footer entries to the same internal testing feedback dialog", async () => {
    window.history.replaceState(null, "", "/parameter-home");

    renderAppForCurrentPath();

    const sidebar = screen.getByRole("complementary", { name: "主导航侧边栏" });
    const feedbackEntry = within(screen.getByLabelText("页脚信息", { selector: "footer" })).getByRole("button", { name: "问题反馈" });
    expect(feedbackEntry).toBeInTheDocument();
    expect(within(sidebar).getByRole("button", { name: "问题反馈" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "问题反馈" })).toHaveLength(2);
    expect(within(sidebar).queryByRole("link", { name: "我的反馈" })).not.toBeInTheDocument();

    fireEvent.click(feedbackEntry);

    const dialog = await screen.findByRole("dialog", { name: "问题反馈" });
    expect(within(dialog).getByLabelText("反馈类型")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("问题描述")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "提交反馈" })).toBeDisabled();

    fireEvent.change(within(dialog).getByLabelText("问题描述"), { target: { value: "导出按钮需要提示成功状态" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "提交反馈" }));

    expect(await screen.findByText("反馈已记录，可在我的反馈中查看处理进展。")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "查看我的反馈" }));
    expect(within(dialog).getByRole("tab", { name: /我的反馈/ })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(await within(dialog).findByRole("button", { name: "查看反馈：导出按钮需要提示成功状态" }));
    expect(await within(dialog).findByRole("heading", { name: "导出按钮需要提示成功状态" })).toBeInTheDocument();
    expect(window.location.pathname).toBe("/parameter-home");
  });

  it("only describes collapsed navigation links with keyboard hints and retains their focus", async () => {
    window.history.replaceState(null, "", "/parameters");
    renderAppForCurrentPath();
    const link = within(screen.getByRole("navigation", { name: "主导航" })).getByRole("link", { name: "项目参数" });
    act(() => link.focus());
    expect(link).not.toHaveAttribute("aria-describedby");
    fireEvent.click(screen.getByRole("button", { name: "收起侧边栏" }));
    expect(link).toHaveFocus();
    act(() => { link.blur(); link.focus(); });
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip).toHaveTextContent("项目参数");
    expect(link).toHaveAttribute("aria-describedby", tooltip.id);
    fireEvent.keyDown(link, { key: "Escape" });
    expect(link).not.toHaveAttribute("aria-describedby");
    expect(link).toHaveFocus();
  });

  it("toggles and remembers the app sidebar collapsed state", () => {
    window.history.replaceState(null, "", "/parameters");

    const { unmount } = renderAppForCurrentPath();

    const sidebar = screen.getByRole("complementary", { name: "主导航侧边栏" });
    expect(sidebar).toHaveClass("sidebar-expanded");
    expect(screen.getByText("雷泽")).toBeInTheDocument();

    const collapseButton = screen.getByRole("button", { name: "收起侧边栏" });
    fireEvent.click(collapseButton);

    expect(sidebar).toHaveClass("sidebar-collapsed");
    expect(localStorage.getItem("wiseeff.sidebar.collapsed")).toBe("true");
    expect(screen.getByRole("button", { name: "展开侧边栏" })).toBeInTheDocument();

    unmount();
    renderAppForCurrentPath();

    expect(screen.getByRole("complementary", { name: "主导航侧边栏" })).toHaveClass("sidebar-collapsed");
    expect(localStorage.getItem("wiseeff.sidebar.collapsed")).toBe("true");
  });

  it("exposes shell destinations as links and marks the current platform management page", () => {
    window.history.replaceState(null, "", "/parameters");
    renderApp({ initialAppState: adminState });

    const navigation = within(screen.getByRole("navigation", { name: "主导航" }));
    const parameters = navigation.getByRole("link", { name: "项目参数", current: "page" });
    expect(parameters).toHaveAttribute("href", "/parameters");
    const management = within(screen.getByRole("navigation", { name: "平台管理" }));
    const organization = management.getByRole("link", { name: "组织管理" });
    expect(organization).toHaveAttribute("href", "/organization");
    expect(management.getByRole("link", { name: "反馈管理" })).toHaveAttribute("href", "/feedback-admin");
    expect(management.getByRole("link", { name: "审计中心" })).toHaveAttribute("href", "/audit");

    expect(fireEvent.click(organization)).toBe(false);
    expect(window.location.pathname).toBe("/organization");
    expect(organization).toHaveAttribute("aria-current", "page");
    expect(parameters).not.toHaveAttribute("aria-current");
  });

  it("leaves modified sidebar link clicks to the browser without opening the settings leave dialog", () => {
    window.history.replaceState(null, "", "/organization");
    renderApp({ initialAppState: adminState });
    render(<SettingsFormPage label="未保存设置" dirty onSave={vi.fn()} onDiscard={vi.fn()}>未保存的草稿</SettingsFormPage>);
    const parameters = within(screen.getByRole("navigation", { name: "主导航" })).getByRole("link", { name: "项目参数" });
    const preventedByRouter: boolean[] = [];
    const stopNativeTestNavigation = (event: MouseEvent) => {
      preventedByRouter.push(event.defaultPrevented);
      event.preventDefault();
    };
    window.addEventListener("click", stopNativeTestNavigation);
    try {
      for (const modifier of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
        fireEvent.click(parameters, modifier);
      }
      expect(preventedByRouter).toEqual([false, false, false, false, false]);
      expect(window.location.pathname).toBe("/organization");
      expect(screen.queryByRole("dialog", { name: "放弃未保存的更改？" })).not.toBeInTheDocument();
    } finally {
      window.removeEventListener("click", stopNativeTestNavigation);
    }
  });

  it("keeps platform management destinations reachable from the short-window menu", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(max-height: 820px)", media: query,
      addEventListener: vi.fn(), removeEventListener: vi.fn()
    }));
    try {
      window.history.replaceState(null, "", "/parameters");
      renderApp({ initialAppState: { ...adminState, activeRoleId: "platform-admin", currentUserId: "u-platform-admin" } });
      const managementTrigger = screen.getByRole("button", { name: "平台管理" });
      expect(screen.queryByRole("navigation", { name: "平台管理" })).not.toBeInTheDocument();
      await userEvent.click(managementTrigger);
      expect(screen.getByRole("dialog", { name: "平台管理" })).toBeInTheDocument();
      const management = within(screen.getByRole("navigation", { name: "平台管理" }));
      expect(management.getByRole("link", { name: "工作流发布" })).toHaveAttribute("href", "/workflow-publication");
      expect(management.getByRole("link", { name: "反馈管理" })).toHaveAttribute("href", "/feedback-admin");
      expect(management.getByRole("link", { name: "审计中心" })).toHaveAttribute("href", "/audit");
      await userEvent.click(management.getByRole("link", { name: "组织管理" }));
      expect(window.location.pathname).toBe("/platform/organizations");
      expect(screen.queryByRole("navigation", { name: "平台管理" })).not.toBeInTheDocument();
      await userEvent.click(managementTrigger);
      expect(within(screen.getByRole("navigation", { name: "平台管理" })).getByRole("link", { name: "组织管理", current: "page" })).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("closes the drawer when leaving the mobile breakpoint and keeps it closed on return", () => {
    const mobile = { matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    vi.stubGlobal("matchMedia", (query: string) => query === "(max-width: 768px)" ? mobile : {
      matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()
    });
    try {
      window.history.replaceState(null, "", "/parameters");
      renderAppForCurrentPath();
      const toggle = screen.getByRole("button", { name: "打开导航菜单" });
      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute("aria-expanded", "true");
      const resize = mobile.addEventListener.mock.calls.at(-1)![1];
      act(() => { mobile.matches = false; resize(); });
      expect(toggle).toHaveAttribute("aria-expanded", "false");
      act(() => { mobile.matches = true; resize(); });
      expect(toggle).toHaveAttribute("aria-expanded", "false");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("gives a stacked modal Escape priority, then closes the drawer despite a mounted floating dialog", () => {
    window.history.replaceState(null, "", "/parameters");
    renderAppForCurrentPath();
    const toggle = screen.getByRole("button", { name: "打开导航菜单" });
    fireEvent.click(toggle);
    expect(document.getElementById("app-sidebar")).toContainElement(document.activeElement as HTMLElement);
    const dismiss = vi.fn();
    const modal = render(<ModalDialog open className="confirm-dialog" onDismiss={dismiss}>
      {({ titleId }) => <h2 id={titleId}>确认更改</h2>}
    </ModalDialog>);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(dismiss).toHaveBeenCalledOnce();
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    modal.unmount();
    const assistant = render(<div role="dialog" aria-modal="true" aria-label="移动助手" />);
    expect(fireEvent.keyDown(window, { key: "Escape" })).toBe(true);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    assistant.rerender(<div role="dialog" aria-modal="true" aria-label="移动助手" hidden />);
    render(<div role="dialog" aria-modal="false" aria-label="后台浮窗" />);
    fireEvent.keyDown(window, { key: "Escape", isComposing: true });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveFocus();
  });

  it("opens and closes the mobile navigation drawer from the topbar hamburger", () => {
    window.history.replaceState(null, "", "/parameters");

    renderAppForCurrentPath();

    const shell = document.querySelector(".app-shell");
    const hamburger = screen.getByRole("button", { name: "打开导航菜单" });
    expect(hamburger).toHaveAttribute("aria-controls", "app-sidebar");
    expect(hamburger).toHaveAttribute("aria-expanded", "false");
    expect(shell).not.toHaveClass("mobile-nav-open");
    expect(document.querySelector(".sidebar-drawer-backdrop")).not.toBeInTheDocument();

    // Open: shell gains the drawer state and the dimmed backdrop appears.
    fireEvent.click(hamburger);
    expect(shell).toHaveClass("mobile-nav-open");
    expect(hamburger).toHaveAttribute("aria-expanded", "true");
    const backdrop = document.querySelector(".sidebar-drawer-backdrop");
    expect(backdrop).toBeInTheDocument();

    // Backdrop click closes the drawer.
    fireEvent.click(backdrop!);
    expect(shell).not.toHaveClass("mobile-nav-open");
    expect(document.querySelector(".sidebar-drawer-backdrop")).not.toBeInTheDocument();

    // Escape closes the drawer.
    fireEvent.click(hamburger);
    expect(shell).toHaveClass("mobile-nav-open");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(shell).not.toHaveClass("mobile-nav-open");

    // Navigating from the drawer closes it automatically.
    fireEvent.click(hamburger);
    expect(shell).toHaveClass("mobile-nav-open");
    const sidebar = screen.getByRole("complementary", { name: "主导航侧边栏" });
    fireEvent.click(within(sidebar).getByRole("link", { name: "节点调试" }));
    expect(shell).not.toHaveClass("mobile-nav-open");
    expect(window.location.pathname).toBe("/node-debugging");
  });

  it("resets the main content scroll position when the route changes", () => {
    window.history.replaceState(null, "", "/parameter-home");

    renderAppForCurrentPath();

    const mainContent = document.querySelector<HTMLElement>(".main-content");
    expect(mainContent).not.toBeNull();
    mainContent!.scrollTop = 480;

    fireEvent.click(within(screen.getByRole("navigation", { name: "主导航" })).getByRole("link", { name: "节点调试" }));

    expect(window.location.pathname).toBe("/node-debugging");
    expect(mainContent!.scrollTop).toBe(0);
  });

  it("keeps the drawer and rail styles on one owner in the stylesheet", () => {
    const css = readStylesheet("src/styles.css");
    expect(
      declarationFor(css, ".sidebar-drawer-backdrop", "z-index", { within: "(max-width: 768px)" })
    ).toBe("var(--z-drawer-backdrop)");
  });

  it("keeps the description primary and screenshot evidence optional", async () => {
    window.history.replaceState(null, "", "/parameter-home");

    renderAppForCurrentPath();

    const footer = screen.getByLabelText("页脚信息", { selector: "footer" });
    fireEvent.click(within(footer).getByRole("button", { name: "问题反馈" }));

    const dialog = await screen.findByRole("dialog", { name: "问题反馈" });
    expect(dialog).toHaveClass("feedback-dialog");
    expect(within(dialog).getByLabelText("问题描述")).toHaveAttribute("maxLength", "4000");
    expect(within(dialog).getByRole("heading", { name: "粘贴上传截图 （可选）" })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "选择图片" })).toBeInTheDocument();
  });

  it("includes responsive and reduced-motion styles for the log analysis workbench", () => {
    const css = readStylesheet("src/styles.css") + readStylesheet("src/features/log-analysis/log-analysis.css");

    expect(hasRule(css, ".logs-v2")).toBe(true);
    expect(hasAtRule(css, "@media (max-width: 1100px)")).toBe(true);
    expect(hasAtRule(css, "@media (max-width: 520px)")).toBe(true);
    expect(hasAtRule(css, "@media (prefers-reduced-motion: reduce)")).toBe(true);
    expect(
      rulesFor(css, ".log-timeline__step--current span", {
        within: "@media (prefers-reduced-motion: reduce)"
      }).length
    ).toBeGreaterThan(0);
  });

  it("resolves direct tutorial urls back to the home surface", () => {
    window.history.replaceState(null, "", "/tutorial/parameters");

    renderAppForCurrentPath();

    expect(screen.getByRole("heading", { name: "让业务流程更智能、更高效、更可控" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "项目参数演示脚本" })).not.toBeInTheDocument();
    expect(window.location.pathname).toBe("/");
  });

  it("provides 12 power-management parameters for every project", () => {
    const parameterCountsByProject = initialState.parameters.reduce<Record<string, number>>(
      (counts, parameter) => {
        counts[parameter.projectId] = (counts[parameter.projectId] ?? 0) + 1;
        return counts;
      },
      {}
    );

    expect(parameterCountsByProject).toEqual({
      atlas: 12,
      aurora: 12,
      nebula: 12
    });
  });

  it("renders the parameter admin projects workspace without hanging", () => {
    window.history.replaceState(null, "", "/parameter-admin/projects");

    renderApp({ initialAppState: adminState });

    const topbar = document.querySelector(".topbar") as HTMLElement;
    const pageNav = screen.getByRole("navigation", { name: "参数管理后台导航" });

    expect(within(pageNav).getByRole("button", { name: "项目" })).toHaveAttribute("aria-current", "page");
    expect(within(topbar).getByRole("button", { name: "打开项目值批量导入" })).toBeInTheDocument();
    expect(
      within(parameterAdminNavGroup(screen.getByRole("complementary", { name: "主导航侧边栏" }))).getByRole("link", {
        name: /^参数后台$/
      })
    ).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("table", { name: "项目管理列表" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "项目清单" })).toBeInTheDocument();
    expect(within(topbar).queryByRole("button", { name: "新建项目" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新建项目" })).toBeInTheDocument();
    expect(document.querySelector(".project-admin-detail")).not.toBeInTheDocument();
  });

  it("serves organization governance on the canonical admin route", async () => {
    window.history.replaceState(null, "", "/parameter-admin");

    renderApp({ initialAppState: adminState });

    const pageNav = screen.getByRole("navigation", { name: "参数管理后台导航" });
    expect(within(pageNav).getByRole("button", { name: "参数定义" })).toHaveAttribute("aria-current", "page");
    const topbar = document.querySelector(".topbar") as HTMLElement;
    expect(within(topbar).queryByRole("button", { name: "打开项目值批量导入" })).not.toBeInTheDocument();
    expect(await screen.findByRole("region", { name: "参数定义目录" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "参数定义目录" })).toHaveAttribute("data-catalog-page", "true");
    expect(screen.queryByRole("region", { name: "参数定义库" })).not.toBeInTheDocument();
    expect(screen.queryByText("项目共享参数库")).not.toBeInTheDocument();
  });

  it("mounts CatalogPage on /parameter-admin/specs and keeps project operations on ParameterAdminNextPage", async () => {
    window.history.replaceState(null, "", "/parameter-admin/specs");
    renderApp({ initialAppState: adminState });

    expect(await screen.findByRole("region", { name: "参数定义目录" })).toHaveAttribute("data-catalog-page", "true");
    expect(screen.getByRole("navigation", { name: "参数管理后台导航" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "参数定义库" })).not.toBeInTheDocument();
    cleanup();

    window.history.replaceState(null, "", "/parameter-admin/projects");
    renderApp({ initialAppState: adminState });
    expect(screen.getByRole("region", { name: "项目清单" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "参数定义目录" })).not.toBeInTheDocument();
  });

  it("withdraws legacy mock identity-mapping tasks while keeping the canonical Catalog", async () => {
    window.history.replaceState(null, "", "/parameter-admin/specs/identity-mapping");
    renderApp({ initialAppState: adminState, runtimeMode: "mock" });

    expect(await screen.findByRole("region", { name: "参数定义目录" })).toHaveAttribute("data-catalog-page", "true");
    expect(screen.getByText("Mock 模式不提供旧节点对应任务。请使用 API 模式的规范审核队列。")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("region", { name: "节点对应确认" })).not.toBeInTheDocument();
  });

  it("shows all launched workflows in sidebar discovery", () => {
    window.history.replaceState(null, "", "/parameter-home");

    renderApp({ initialAppState: adminState });

    const sidebar = screen.getByRole("complementary", { name: "主导航侧边栏" });
    const groupLabels = Array.from(screen.getByRole("navigation", { name: "主导航" }).querySelectorAll(".nav-group-label")).map((node) => node.textContent);
    expect(groupLabels).toEqual(["平台总览", "参数管理", "调试平台", "日志分析", "知识库"]);
    expect(within(sidebar).getByRole("link", { name: "智能分析" })).toBeInTheDocument();
    expect(within(sidebar).getByRole("link", { name: "知识库" })).toBeInTheDocument();
    expect(within(sidebar).getByRole("link", { name: "知识后台" })).toBeInTheDocument();
    expect(within(sidebar).getByRole("link", { name: "日志后台" })).toBeInTheDocument();
    const logGroup = Array.from(sidebar.querySelectorAll(".nav-group")).find((group) =>
      group.querySelector(".nav-group-label")?.textContent === "日志分析"
    );
    expect(within(logGroup as HTMLElement).getAllByRole("link").map((link) => link.getAttribute("aria-label")))
      .toEqual(["智能分析", "日志后台"]);
    expect(within(sidebar).getByRole("link", { name: "节点调试" })).toBeInTheDocument();
  });

  it("exposes a single parameter admin sidebar entry for the four page destinations", () => {
    window.history.replaceState(null, "", "/parameter-home");

    renderApp({ initialAppState: adminState });

    const sidebar = screen.getByRole("complementary", { name: "主导航侧边栏" });
    const parameterGroup = parameterAdminNavGroup(sidebar);
    expect(within(parameterGroup).getByRole("link", { name: /^参数后台$/ })).toBeInTheDocument();
    expect(within(parameterGroup).queryByRole("link", { name: /^(参数定义|模块|共享 DTSI|项目)$/ })).not.toBeInTheDocument();
  });

  it("keeps the sidebar admin entry active on project-scoped deep links", async () => {
    window.history.replaceState(null, "", "/parameter-admin/projects");

    renderApp({ initialAppState: adminState });

    const sidebar = screen.getByRole("complementary", { name: "主导航侧边栏" });
    expect(within(parameterAdminNavGroup(sidebar)).getByRole("link", { name: /^参数后台$/ })).toHaveAttribute(
      "aria-current",
      "page"
    );
    const pageNav = await screen.findByRole("navigation", { name: "参数管理后台导航" });
    expect(within(pageNav).getByRole("button", { name: "项目" })).toHaveAttribute("aria-current", "page");
  });

  it("keeps the project shared parameter library list breathable and scannable", () => {
    const css = readStylesheet("src/styles.css");
    const listBlock = declarationsFor(css, ".project-parameter-library-list");
    const rowBlock = declarationsFor(css, '[data-slot="button"].project-parameter-list-row');
    const selectedBlock = declarationsFor(css, '[data-slot="button"].project-parameter-list-row.selected');
    const nameBlock = declarationsFor(css, ".project-parameter-list-row strong");

    expect(listBlock.gap).toBe("var(--space-2)");
    expect(rowBlock["border-radius"]).toBe("var(--radius-md)");
    expect(selectedBlock["box-shadow"]).toBe("inset 3px 0 0 var(--app-primary)");
    expect(nameBlock["font-size"]).toBe("var(--text-md)");
  });

  it("does not render WiseAgent actions on parameter admin in mock mode", () => {
    window.history.replaceState(null, "", "/parameter-admin");

    renderAppForCurrentPath();

    expect(screen.queryByLabelText("打开 WiseAgent")).not.toBeInTheDocument();
  });

  it("does not expose local JSON save actions on parameter admin", () => {
    window.history.replaceState(null, "", "/parameter-admin");

    renderApp({ initialAppState: adminState });

    expect(screen.queryByRole("button", { name: "保存到 JSON 文件" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /导出 JSON/ })).not.toBeInTheDocument();
  });

  it("does not show API mode guidance on parameter admin", async () => {
    window.history.replaceState(null, "", "/parameter-admin");

    render(
      <App
        authClient={createTestAuthClient("admin")}
        initialAppState={adminState}
        runtimeMode="api"
        parameterRepository={createTestParameterRepository()}
      />
    );

    expect(screen.queryByText("API 模式下参数库修改通过导入批次或审阅流程写入。")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "保存到 JSON 文件" })).not.toBeInTheDocument();
  });

  it("edits debug node config from the debugging admin catalog", async () => {
    window.history.replaceState(null, "", "/debugging-admin/nodes");

    renderApp({ initialAppState: adminState, runtimeMode: "mock" });

    const catalog = screen.getByRole("table", { name: "可调节点目录" });
    const chargerRow = within(catalog).getByRole("row", { name: /充电输入限流/ });
    await userEvent.click(within(chargerRow).getByRole("button", { name: "编辑" }));
    const editedPath = "/data/local/tmp/wiseeff_nodes/charger/input_current_limit_ma_edited";
    fireEvent.change(screen.getByLabelText("HDC 节点路径"), {
      target: { value: editedPath }
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await userEvent.click(within(chargerRow).getByRole("button", { name: "编辑" }));

    expect(screen.getByLabelText("HDC 节点路径")).toHaveValue(editedPath);
  });

  it("adds and disables debug nodes from the debugging admin catalog", async () => {
    window.history.replaceState(null, "", "/debugging-admin/nodes");
    const nextName = "新调试节点";

    renderApp({ initialAppState: adminState, runtimeMode: "mock" });

    fireEvent.click(screen.getByRole("button", { name: "新增节点" }));
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: nextName } });
    await userEvent.click(within(screen.getByRole("dialog", { name: "创建节点" })).getByRole("button", { name: "模块" }));
    await userEvent.click(screen.getByRole("button", { name: "Charging Policy" }));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    const createdRow = screen.getByRole("row", { name: new RegExp(nextName) });
    expect(createdRow).toBeInTheDocument();

    await userEvent.click(within(createdRow).getByRole("button", { name: /：更多$/ }));
    await userEvent.click(screen.getByRole("menuitem", { name: new RegExp(`禁用 ${nextName}`) }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "禁用" }));

    expect(within(createdRow).getByText("已禁用")).toBeInTheDocument();
  });

  it("renders the debugging admin context in a normalized workspace header", () => {
    window.history.replaceState(null, "", "/debugging-admin/nodes");

    renderApp({ initialAppState: stateForCurrentPath(), runtimeMode: "mock" });

    const topbar = document.querySelector(".topbar") as HTMLElement;
    expect(topbar).toHaveTextContent("可调节点");
    expect(topbar).not.toHaveTextContent("在线设备");
    expect(topbar.querySelectorAll(".debug-admin-strip--topbar .debug-admin-stat")).toHaveLength(0);
    expect(document.querySelector(".workspace-header")).not.toBeInTheDocument();
    expect(within(topbar).queryByRole("heading", { level: 1, name: "参数调试管理后台" })).not.toBeInTheDocument();
  });

  it("keeps the debugging admin shell using the parameter-admin main surface layout", () => {
    const styles = readStylesheet("src/styles.css");

    expect(hasRule(styles, ".debug-admin-shell")).toBe(true);
  });

  it("does not expose mock JSON export controls in API mode", async () => {
    window.history.replaceState(null, "", "/debugging-admin/nodes");
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true })
    });
    vi.stubGlobal("fetch", fetchMock);
    const apiClient = createAppDebuggingAdminApiMock();

    render(
      <App
        authClient={createTestAuthClient("admin")}
        debuggingAdminClient={createDebuggingAdminClient(apiClient as never)}
        initialAppState={adminState}
        runtimeMode="api"
        parameterRepository={createTestParameterRepository()}
      />
    );

    expect(await screen.findByText("Fast charge current")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /配置源预览/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "保存到 JSON 文件" })).not.toBeInTheDocument();

    expect(fetchMock.mock.calls.some(([url]) => url === "/api/power-management-config")).toBe(false);
    expect(document.body).not.toHaveTextContent("API 模式下参数库修改通过导入批次或审阅流程写入。");
  });

  it("does not save debug admin catalog without debugging:admin permission in API mode", async () => {
    window.history.replaceState(null, "", "/debugging-admin/nodes");
    const apiClient = createAppDebuggingAdminApiMock();

    render(
      <App
        authClient={{
          getCurrentAuthContext: vi.fn(async () => ({
            user: {
              id: "u-api-admin-readonly",
              organizationId: "org-chargelab",
              name: "API Admin Readonly",
              email: "api-admin-readonly@chargelab.cn",
              title: "API Platform Owner",
              isActive: true
            },
            organization: { id: "org-chargelab", name: "ChargeLab" },
            roles: [{ projectId: null, roleId: "admin" }],
            permissions: ["admin:access", "debugging:view"]
          }))
        }}
        debuggingAdminClient={createDebuggingAdminClient(apiClient as never)}
        initialAppState={adminState}
        parameterRepository={createTestParameterRepository()}
        runtimeMode="api"
      />
    );

    expect(await screen.findByText("Fast charge current")).toBeInTheDocument();
    expect(screen.getByText("缺少 debugging:admin 权限，目录仅可查看。")).toBeInTheDocument();

    const catalog = screen.getByRole("table", { name: "可调节点目录" });
    expect(within(catalog).getByRole("button", { name: "编辑" })).toBeDisabled();
    expect(apiClient.patch).not.toHaveBeenCalled();
  });

  it("removes reset-to-code-version actions from both config admin pages", () => {
    window.history.replaceState(null, "", "/parameter-admin");

    renderAppForCurrentPath();

    expect(screen.queryByRole("button", { name: "重置为代码版本" })).not.toBeInTheDocument();

    cleanup();
    window.history.replaceState(null, "", "/debugging-admin");
    renderAppForCurrentPath();

    expect(screen.queryByRole("button", { name: "重置为代码版本" })).not.toBeInTheDocument();
  });

  it("keeps browser history navigation synced with rendered pages", async () => {
    window.history.replaceState(null, "", "/parameters");

    renderApp({ initialAppState: userState });
    expect(screen.getByRole("region", { name: "项目参数" })).toBeInTheDocument();

    window.history.pushState(null, "", "/logs");
    fireEvent.popState(window);

    expect(await screen.findByRole("button", { name: "上传新日志" })).toBeInTheDocument();
  });
});
