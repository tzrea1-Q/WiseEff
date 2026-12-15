import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ParameterPageActions } from "@/app/routes";
import { ToastProvider } from "@/components/common/toast/ToastProvider";
import type { ParameterModuleRegistryRepository } from "@/application/ports/ParameterModuleRegistryRepository";
import type { ParameterTopologyRepository } from "@/application/ports/ParameterTopologyRepository";
import { fillPasteImportContent } from "@/test/fillPasteImportContent";
import { createMockParameterModuleRegistryRepository } from "@/infrastructure/mock/mockParameterModuleRegistryRepository";
import { initialState } from "@/infrastructure/mock/prototypeState";
import { ParameterAdminNextPage, type ParameterAdminNextPageProps } from "./ParameterAdminNextPage";
import { ParameterAdminNav } from "@/components/parameter-admin-next/ParameterAdminNav";
import { ParameterAdminProvider } from "@/components/parameter-admin-next/ParameterAdminProvider";
import { initialParameterAdminState } from "@/application/parameters/parameterAdminState";
import { createMockCatalogPorts } from "@/application/parameter-catalog";
import { CATALOG_ORGANIZATION_ID, catalogPlacement, catalogRegistration } from "@/application/parameter-catalog/fixtures";
import { createTestParameterTopologyRepository, withPortSpies } from "./test/harness";
import type { AppRuntime } from "@/app/appRuntime";
import * as dtsStructuredRuntime from "@/application/parameters/dtsStructuredRuntime";
import * as parameterTopologyResolve from "@/application/parameters/parameterTopologyResolve";

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/parameter-admin");
});

function createRepository(overrides: Partial<ParameterTopologyRepository> = {}) {
  return createTestParameterTopologyRepository(overrides);
}

function createModuleRegistry(overrides: Partial<ParameterModuleRegistryRepository> = {}) {
  return withPortSpies(
    createMockParameterModuleRegistryRepository(),
    overrides
  );
}

function createParameterActions(overrides: Partial<ParameterPageActions> = {}): ParameterPageActions {
  return {
    submitChanges: vi.fn().mockResolvedValue(undefined),
    stashChanges: vi.fn().mockResolvedValue(undefined),
    discardDrafts: vi.fn().mockResolvedValue(undefined),
    withdrawSubmissionRound: vi.fn().mockResolvedValue(undefined),
    reviewChange: vi.fn().mockResolvedValue(undefined),
    createImportPreview: vi.fn().mockResolvedValue({
      id: "api-import-batch",
      projectId: initialState.activeProjectId,
      sourceName: "pasted-import.txt",
      status: "previewed",
      createdAt: "2026-05-25T08:00:00.000Z",
      summary: { added: 1, updated: 0, unchanged: 0, conflict: 0, highRisk: 0 },
      items: [
        {
          id: "preview-item-1",
          name: "next_import_limit",
          module: "Charging Policy",
          risk: "High",
          unit: "mA",
          range: "0 - 5000",
          currentValue: "3200",
          recommendedValue: "3400",
          classification: "added",
          riskFlag: true
        }
      ]
    }),
    applyImportBatch: vi.fn().mockResolvedValue(undefined),
    parseDtsImport: vi.fn().mockResolvedValue({ format: "dts-full", rows: [] }),
    refresh: vi.fn().mockResolvedValue(undefined),
    ...overrides
  };
}

function renderPage(options: {
  path?: string;
  repository?: ParameterTopologyRepository;
  moduleRegistry?: ParameterModuleRegistryRepository;
  onNavigate?: ReturnType<typeof vi.fn<ParameterAdminNextPageProps["onNavigate"]>>;
  area?: "organization" | "projects";
  parameterActions?: ParameterPageActions;
  dispatch?: ReturnType<typeof vi.fn<NonNullable<ParameterAdminNextPageProps["dispatch"]>>>;
  runtimeMode?: "mock" | "api";
  parameterFileRepository?: import("@/application/ports/ParameterFileRepository").ParameterFileRepository;
  dtsStructuredRepository?: import("@/application/ports/DtsStructuredRepository").DtsStructuredRepository;
  configurationWorkbenchEnabled?: boolean;
  state?: typeof initialState;
  runtime?: AppRuntime;
  catalogOrganizationId?: string;
  sessionRoles?: ParameterAdminNextPageProps["sessionRoles"];
  sessionPermissions?: ParameterAdminNextPageProps["sessionPermissions"];
} = {}) {
  const path = options.path ?? "/parameter-admin/specs";
  window.history.replaceState(null, "", path);
  const onNavigate = options.onNavigate ?? vi.fn();
  const repository = options.repository ?? createRepository();
  const moduleRegistry = options.moduleRegistry ?? createModuleRegistry();
  const dispatch = options.dispatch ?? vi.fn();
  const parameterActions = options.parameterActions;
  const area =
    options.area ??
    (path.startsWith("/parameter-admin/projects") ? "projects" : "organization");
  const search = path.includes("?") ? path.slice(path.indexOf("?") + 1) : "";
  const pathname = path.includes("?") ? path.slice(0, path.indexOf("?")) : path;

  const page = (nextPath: string) => (
    <ToastProvider>
      <ParameterAdminNextPage
        area={area}
        onNavigate={onNavigate}
        search={nextPath.includes("?") ? nextPath.slice(nextPath.indexOf("?") + 1) : ""}
        pathname={nextPath.includes("?") ? nextPath.slice(0, nextPath.indexOf("?")) : nextPath}
        runtimeMode={options.runtimeMode ?? "mock"}
        parameterTopologyRepository={repository}
        parameterModuleRegistryRepository={moduleRegistry}
        parameterFileRepository={options.parameterFileRepository}
        dtsStructuredRepository={options.dtsStructuredRepository}
        configurationWorkbenchEnabled={options.configurationWorkbenchEnabled}
        projects={(options.state ?? initialState).configDraft.projects}
        parameters={(options.state ?? initialState).parameters}
        activeProjectId={(options.state ?? initialState).activeProjectId}
        dispatch={dispatch}
        parameterActions={parameterActions}
        state={options.state ?? initialState}
        runtime={options.runtime}
        catalogOrganizationId={options.catalogOrganizationId}
        sessionRoles={options.sessionRoles}
        sessionPermissions={options.sessionPermissions}
      />
    </ToastProvider>
  );

  const { rerender: rerenderPage } = render(page(`${pathname}${search ? `?${search}` : ""}`));

  return {
    onNavigate,
    repository,
    moduleRegistry,
    dispatch,
    parameterActions,
    /** Re-render at a new route, as the app router would on navigation. */
    rerender: (nextPath: string) => {
      window.history.replaceState(null, "", nextPath);
      rerenderPage(page(nextPath));
    }
  };
}

describe("ParameterAdminNextPage · shell", () => {
  it.each([
    { nav: "参数管理后台导航", first: "参数定义", second: "模块", key: "{ArrowRight}", path: "/parameter-admin/modules" },
    { nav: "参数管理后台导航", first: "参数定义", second: "设备树资源", key: "{End}{ArrowLeft}", path: "/parameter-admin/sources" },
    { nav: "参数定义管理子视图", first: "定义库", second: "节点对应", key: "{End}", path: "/parameter-admin/specs/identity-mapping?project=aurora" }
  ])("preserves the destination and query contract of $nav by keyboard", async ({ nav, first, second, key, path }) => {
    const user = userEvent.setup();
    const { onNavigate } = renderPage({ path: "/parameter-admin/specs?project=aurora", runtimeMode: "api",
      repository: createRepository({ listMappingTasks: vi.fn().mockRejectedValue(new Error("任务计数不可用")) }) });
    const navigation = screen.getByRole("navigation", { name: nav });
    within(navigation).getByRole("button", { name: first }).focus();
    await user.keyboard(key);
    expect(within(navigation).getByRole("button", { name: new RegExp(second) })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(onNavigate).toHaveBeenCalledWith(path);
    if (nav === "参数定义管理子视图") {
      await waitFor(() => expect(within(navigation).getByRole("button", { name: /节点对应/ })).toHaveAccessibleName(/节点对应任务计数加载失败/));
      expect(within(navigation).getByRole("button", { name: /节点对应/ })).toHaveAttribute("title", "任务计数不可用");
    }
  });

  it.each([
    ["/parameter-admin", "参数定义"],
    ["/parameter-admin/specs", "参数定义"],
    ["/parameter-admin/specs/identity-mapping", "参数定义"],
    ["/parameter-admin/modules?tab=queue", "模块"],
    ["/parameter-admin/modules?tab=registry", "模块"],
    ["/parameter-admin/sources", "设备树资源"],
    ["/parameter-admin/projects", "项目"],
    ["/parameter-admin/projects/aurora/review-roles", "项目"]
  ])("keeps all four destinations with one current page on %s", (path, currentLabel) => {
    renderPage({ path });
    const nav = within(screen.getByRole("navigation", { name: "参数管理后台导航" }));
    expect(nav.getAllByRole("button").map((button) => button.textContent)).toEqual(["参数定义", "模块", "设备树资源", "项目"]);
    expect(nav.getAllByRole("button", { current: "page" })).toEqual([nav.getByRole("button", { name: currentLabel })]);
  });

  it("shows the combined queue count and opens each canonical destination", () => {
    const onNavigate = vi.fn();
    render(
      <ParameterAdminProvider topology={createRepository()} moduleRegistry={createModuleRegistry()}
        initialState={{ ...initialParameterAdminState, queueCounts: { ...initialParameterAdminState.queueCounts, specReview: 2, identityMapping: 3 } }}>
        <ParameterAdminNav active="modules" onNavigate={onNavigate} />
      </ParameterAdminProvider>
    );
    const nav = within(screen.getByRole("navigation", { name: "参数管理后台导航" }));
    expect(within(nav.getByRole("group", { name: "组织级" })).getByRole("button", { name: "参数定义 待处理 5" })).toHaveTextContent("5");
    expect(within(nav.getByRole("group", { name: "项目级" })).getByRole("button", { name: "项目" })).toBeInTheDocument();
    nav.getAllByRole("button").forEach((button) => fireEvent.click(button));
    expect(onNavigate.mock.calls).toEqual([
      ["/parameter-admin/specs"], ["/parameter-admin/modules"], ["/parameter-admin/sources"], ["/parameter-admin/projects"]
    ]);
  });

  it("hides the page navigation in API mode without admin access", () => {
    renderPage({ path: "/parameter-admin/sources", runtimeMode: "api", sessionPermissions: ["parameter:view"] });
    expect(screen.queryByRole("navigation", { name: "参数管理后台导航" })).not.toBeInTheDocument();
  });

  it("keeps existing DTSI links and switches resource types within the same organization", async () => {
    const user = userEvent.setup();
    const base = "/parameter-admin/sources?organizationId=org-a";
    const { onNavigate, rerender } = renderPage({ path: "/parameter-admin/specs?organizationId=org-a" });
    const adminNav = within(screen.getByRole("navigation", { name: "参数管理后台导航" }));
    await user.click(adminNav.getByRole("button", { name: "设备树资源" }));
    expect(onNavigate).toHaveBeenLastCalledWith(base);
    rerender(`${base}&resource=old-resource&version=old-version&tab=source`);
    expect(screen.getByRole("heading", { name: "共享 DTSI" })).toBeVisible();
    expect(screen.queryByRole("navigation", { name: "设备树资源类型" })).not.toBeInTheDocument();
    rerender(base);
    const types = within(screen.getByRole("navigation", { name: "设备树资源类型" }));
    expect(types.getByRole("link", { name: "DTSI 资源包", current: "page" })).toHaveAttribute("href", base);
    const platformPath = `${base}&kind=platform`;
    await user.click(types.getByRole("link", { name: "平台 config.dts" }));
    expect(onNavigate).toHaveBeenCalledWith(platformPath);
    rerender(`${platformPath}&platform=nanchang&version=another-version`);
    expect(types.getByRole("link", { name: "平台 config.dts", current: "page" })).toBeVisible();
    await user.click(types.getByRole("link", { name: "DTSI 资源包" }));
    expect(onNavigate).toHaveBeenLastCalledWith(base);
  });

  it("opens the project area as its own destination", async () => {
    renderPage({
      path: "/parameter-admin/projects",
      area: "projects",
      state: initialState
    });

    const nav = screen.getByRole("navigation", { name: "参数管理后台导航" });
    expect(within(nav).getByRole("button", { name: "项目" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("region", { name: "项目" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "项目清单" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "参数定义库" })).not.toBeInTheDocument();
  });
});

describe("ParameterAdminNextPage · organization sub-routes", () => {
  it("withdraws mock identity-task navigation while canonical Catalog remains usable", async () => {
    const ports = createMockCatalogPorts({ scenario: "ready" });
    const repository = createRepository({
      listMappingTasks: vi.fn().mockResolvedValue([{
        id: "withdrawn-mock-task",
        projectId: "project-teaching",
        configRevisionId: "revision-teaching-1",
        previousLogicalNodeId: "previous-node",
        candidateLogicalNodeIds: ["candidate-node"],
        status: "open",
        createdAt: "2026-10-09T00:00:00.000Z"
      }])
    });
    const { onNavigate } = renderPage({
      path: "/parameter-admin/specs",
      runtimeMode: "mock",
      repository,
      runtime: {
        parameterCatalogRepository: ports.catalog,
        parameterCatalogGovernanceRepository: ports.governance
      } as AppRuntime,
      catalogOrganizationId: CATALOG_ORGANIZATION_ID
    });

    expect(await screen.findByRole("region", { name: "参数定义目录" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /节点对应确认/ })).not.toBeInTheDocument();
    expect(repository.listMappingTasks).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "模块" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "模块" }));
    expect(onNavigate).toHaveBeenCalledWith("/parameter-admin/modules");
  });

  it("does not fall back to the primary actor before API role hydration", async () => {
    const ports = createMockCatalogPorts({ scenario: "ready" });
    const listReviewItems = vi.spyOn(ports.governance, "listReviewItems");
    renderPage({
      path: "/parameter-admin/specs?review=open",
      runtimeMode: "api",
      state: { ...initialState, activeRoleId: "admin" },
      runtime: {
        parameterCatalogRepository: ports.catalog,
        parameterCatalogGovernanceRepository: ports.governance
      } as AppRuntime,
      catalogOrganizationId: CATALOG_ORGANIZATION_ID
    });

    expect(await screen.findByRole("region", { name: "参数定义目录" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /待审核事项/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/Platform 权限不能代替组织审核权限/)).not.toBeInTheDocument();
    expect(listReviewItems).not.toHaveBeenCalled();
  });

  it("passes hydrated dual-role authority to the Organization Review Queue", async () => {
    const ports = createMockCatalogPorts({ scenario: "ready" });
    const listReviewItems = vi.spyOn(ports.governance, "listReviewItems");
    await act(async () => {
      renderPage({
        path: "/parameter-admin/specs?review=open",
        runtimeMode: "api",
        state: { ...initialState, activeRoleId: "platform-admin" },
        sessionRoles: [{ roleId: "platform-admin", projectId: null }, { roleId: "admin", projectId: null }],
        runtime: {
          parameterCatalogRepository: ports.catalog,
          parameterCatalogGovernanceRepository: ports.governance
        } as AppRuntime,
        catalogOrganizationId: CATALOG_ORGANIZATION_ID
      });
    });

    expect(await screen.findByRole("button", { name: /待审核事项/ })).toBeVisible();
    expect(screen.queryByText(/Platform 权限不能代替组织审核权限/)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "处理审核" })).toBeEnabled());
    expect(listReviewItems).toHaveBeenCalledWith(CATALOG_ORGANIZATION_ID);
  });

  it.each<{ sessionRoles: ParameterAdminNextPageProps["sessionRoles"]; editable: boolean }>([
    { sessionRoles: [{ roleId: "platform-admin", projectId: null }, { roleId: "admin", projectId: null }], editable: true },
    { sessionRoles: [{ roleId: "admin", projectId: null }], editable: true },
    { sessionRoles: [{ roleId: "platform-admin", projectId: null }], editable: true },
    { sessionRoles: [{ roleId: "platform-admin", projectId: "aurora" }], editable: false },
    { sessionRoles: [{ roleId: "admin", projectId: "aurora" }], editable: false },
    { sessionRoles: [{ roleId: "hardware-user", projectId: null }], editable: false },
    { sessionRoles: [], editable: false },
    { sessionRoles: null, editable: false },
    { sessionRoles: undefined, editable: false }
  ])("uses hydrated organization authority for module subjects ($editable, $sessionRoles)", async ({ sessionRoles, editable }) => {
    const ports = createMockCatalogPorts({ scenario: "ready" });
    vi.spyOn(ports.governance, "getRegistration").mockResolvedValue({
      item: { ...catalogRegistration, impact: { bindingCount: 0, projectCount: 0 } }
    });
    vi.spyOn(ports.governance, "getPlacement").mockImplementation(async () => ({ item: catalogPlacement, etag: "placement-etag" }));
    renderPage({
      path: "/parameter-admin/modules",
      runtimeMode: "api",
      state: { ...initialState, activeRoleId: "platform-admin" },
      sessionRoles,
      runtime: { parameterCatalogRepository: ports.catalog, parameterCatalogGovernanceRepository: ports.governance } as AppRuntime,
      catalogOrganizationId: CATALOG_ORGANIZATION_ID
    });
    await screen.findByRole("list", { name: "规范主体列表" });
    const notice = "此页仅可查看；登记主体和调整归属需要组织管理员权限。";
    if (editable) {
      expect(screen.queryByText(notice)).not.toBeInTheDocument();
      const action = await screen.findByRole("button", { name: /^编辑主体：/ });
      expect(action).toBeEnabled();
      await userEvent.click(action);
      expect(await screen.findByRole("dialog")).toBeVisible();
      expect(screen.getByRole("tab", { name: "归属" })).toBeEnabled();
      await userEvent.click(screen.getByRole("tab", { name: "归属" }));
      expect(await screen.findByRole("tabpanel", { name: "归属" })).toBeVisible();
    } else {
      expect(screen.getByText(notice)).toBeVisible();
      expect(screen.queryByRole("button", { name: /^编辑主体：/ })).not.toBeInTheDocument();
      await userEvent.click(await screen.findByRole("button", { name: /^查看主体：/ }));
      expect(await screen.findByRole("tabpanel", { name: "识别规则" })).toBeVisible();
      expect(screen.queryByRole("tab", { name: "归属" })).not.toBeInTheDocument();
    }
  });

  it("marks a withdrawn mock identity-task deep link unavailable without loading legacy tasks", async () => {
    const ports = createMockCatalogPorts({ scenario: "ready" });
    const repository = createRepository();
    renderPage({
      path: "/parameter-admin/specs/identity-mapping",
      runtimeMode: "mock",
      repository,
      runtime: {
        parameterCatalogRepository: ports.catalog,
        parameterCatalogGovernanceRepository: ports.governance
      } as AppRuntime,
      catalogOrganizationId: CATALOG_ORGANIZATION_ID
    });

    expect(screen.getByText("Mock 模式不提供旧节点对应任务。请使用 API 模式的规范审核队列。"))
      .toHaveAttribute("role", "status");
    expect(await screen.findByRole("region", { name: "参数定义目录" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "节点对应确认" })).not.toBeInTheDocument();
    expect(repository.listMappingTasks).not.toHaveBeenCalled();
  });

  it("keeps the identity route and project scope while pinning Catalog context and selecting modules", async () => {
    const ports = createMockCatalogPorts({ scenario: "ready" });
    const repository = createRepository({ listMappingTasks: vi.fn().mockResolvedValue([{
      id: "unresolved-history", projectId: "aurora", configRevisionId: "revision-1",
      previousLogicalNodeId: "previous-node", candidateLogicalNodeIds: [], status: "open",
      createdAt: "2026-10-09T00:00:00.000Z"
    }]) });
    const { onNavigate } = renderPage({
      path: "/parameter-admin/specs/identity-mapping?project=aurora&projectId=project-1", runtimeMode: "api", repository,
      runtime: { parameterCatalogRepository: ports.catalog, parameterCatalogGovernanceRepository: ports.governance } as AppRuntime,
      catalogOrganizationId: CATALOG_ORGANIZATION_ID
    });
    await screen.findByRole("region", { name: "节点对应确认" });
    await waitFor(() => expect(onNavigate).toHaveBeenCalled());
    const pinned = new URL(onNavigate.mock.calls.at(-1)![0], window.location.origin);
    expect(pinned.pathname).toBe("/parameter-admin/specs/identity-mapping");
    expect(pinned.searchParams.get("project")).toBe("aurora");
    expect(pinned.searchParams.get("projectId")).toBe("project-1");
    expect(pinned.searchParams.get("catalogReleaseId")).toBeTruthy();
    const navigator = screen.getByRole("region", { name: "模块导航" });
    await userEvent.click(await within(navigator).findByRole("button", { name: /^充电策略/ }));
    const selected = new URL(onNavigate.mock.calls.at(-1)![0], window.location.origin);
    expect(selected.pathname).toBe("/parameter-admin/specs/identity-mapping");
    expect(selected.searchParams.get("project")).toBe("aurora");
    expect(selected.searchParams.get("moduleNodeId")).toBe("mod-charging");
  });

  it("redirects the organization entry to the specs sub-route while preserving query", () => {
    const { onNavigate } = renderPage({
      path: "/parameter-admin?q=gpio&lifecycle=active&spec=spec-sc8562-gpio-int"
    });

    expect(onNavigate).toHaveBeenCalledWith(
      "/parameter-admin/specs?q=gpio&lifecycle=active&spec=spec-sc8562-gpio-int"
    );
  });

  it("does not revive legacy Spec governance when Catalog ports are unavailable", async () => {
    const repository = createRepository();
    renderPage({ repository, path: "/parameter-admin/specs" });

    expect(repository.listMappingTasks).not.toHaveBeenCalled();
    expect(repository).not.toHaveProperty("listSpecs");
    expect(repository).not.toHaveProperty("listSpecReviewTasks");
    expect(screen.queryByRole("region", { name: "参数定义库" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "定义匹配审核队列" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "模块归属" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "节点对应确认" })).not.toBeInTheDocument();
  });

  it("renders CatalogPage on /parameter-admin/specs when catalog ports are injected", async () => {
    const ports = createMockCatalogPorts();
    renderPage({
      path: "/parameter-admin/specs",
      runtime: {
        parameterCatalogRepository: ports.catalog,
        parameterCatalogGovernanceRepository: ports.governance
      } as AppRuntime,
      catalogOrganizationId: CATALOG_ORGANIZATION_ID
    });

    expect(await screen.findByRole("region", { name: "参数定义目录" })).toHaveAttribute(
      "data-catalog-page",
      "true"
    );
    expect(screen.queryByRole("region", { name: "参数定义库" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "节点对应确认" })).not.toBeInTheDocument();
  });

  it("opens the canonical Review Queue from review=open through the real page and fake session ports", async () => {
    const ports = createMockCatalogPorts({ scenario: "ready" });
    const listReviewItems = vi.spyOn(ports.governance, "listReviewItems");
    const resolveReviewItem = vi.spyOn(ports.governance, "resolveReviewItem");
    renderPage({
      path: "/parameter-admin/specs?projectId=project-teaching&review=open",
      state: { ...initialState, activeRoleId: "admin" },
      sessionRoles: [{ roleId: "admin", projectId: null }],
      runtimeMode: "api",
      runtime: {
        parameterCatalogRepository: ports.catalog,
        parameterCatalogGovernanceRepository: ports.governance
      } as AppRuntime,
      catalogOrganizationId: CATALOG_ORGANIZATION_ID
    });

    const dialog = await screen.findByRole("dialog", { name: "待审核事项" });
    const queue = await within(dialog).findByRole("region", { name: "待审核事项" });
    expect(await within(queue).findByText("识别不唯一")).toBeInTheDocument();
    expect(within(queue).getByText("gpio-int")).toBeInTheDocument();
    expect(within(queue).getByRole("button", { name: "处理审核" })).toBeEnabled();
    expect(listReviewItems).toHaveBeenCalledWith(CATALOG_ORGANIZATION_ID);
    expect(resolveReviewItem).not.toHaveBeenCalled();
  });

  it("hides Organization review work from a non-admin session without the Platform-only explanation", async () => {
    const ports = createMockCatalogPorts({ scenario: "ready" });
    const listReviewItems = vi.spyOn(ports.governance, "listReviewItems");
    const resolveReviewItem = vi.spyOn(ports.governance, "resolveReviewItem");
    renderPage({
      path: "/parameter-admin/specs?review=open",
      state: { ...initialState, activeRoleId: "hardware-user" },
      sessionRoles: [{ roleId: "hardware-user", projectId: null }],
      runtimeMode: "api",
      runtime: {
        parameterCatalogRepository: ports.catalog,
        parameterCatalogGovernanceRepository: ports.governance
      } as AppRuntime,
      catalogOrganizationId: CATALOG_ORGANIZATION_ID
    });

    expect(await screen.findByRole("region", { name: "参数定义目录" })).toBeVisible();
    expect(screen.queryByText(/Platform 权限不能代替组织审核权限/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /待审核事项/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "待审核事项" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "处理审核" })).not.toBeInTheDocument();
    expect(listReviewItems).not.toHaveBeenCalled();
    expect(resolveReviewItem).not.toHaveBeenCalled();
  });

  it("redirects legacy /spec-review to /specs while preserving query", () => {
    const { onNavigate } = renderPage({
      path: "/parameter-admin/spec-review?q=gpio&lifecycle=active"
    });

    expect(onNavigate).toHaveBeenCalledWith("/parameter-admin/specs?q=gpio&lifecycle=active");
  });

  it("redirects legacy /identity-mapping to /specs/identity-mapping while preserving query", () => {
    const { onNavigate } = renderPage({
      path: "/parameter-admin/identity-mapping?status=open"
    });

    expect(onNavigate).toHaveBeenCalledWith(
      "/parameter-admin/specs/identity-mapping?status=open"
    );
  });

  it("marks the active organization sub-view and navigates between peers", async () => {
    const { onNavigate } = renderPage({ path: "/parameter-admin/modules" });

    const orgNav = await screen.findByRole("group", { name: "组织级" });
    expect(within(orgNav).getByRole("button", { name: "模块" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    expect(within(orgNav).getByRole("button", { name: /参数定义/ })).not.toHaveAttribute(
      "aria-current"
    );

    fireEvent.click(within(orgNav).getByRole("button", { name: /参数定义/ }));
    expect(onNavigate).toHaveBeenCalledWith("/parameter-admin/specs");
  });
});

describe("ParameterAdminNextPage · organization module tree and driver mapping", () => {
  async function loadedModulePanel() {
    const panel = await screen.findByRole("region", { name: "模块归属" });
    // The toolbar mounts before the registry resolves. Only the loaded panel has a tree.
    await within(panel).findByRole("tree", { name: "模块归属树" });
    return panel;
  }

  it("keeps API mode unavailable when canonical dependencies are missing instead of loading legacy hints", async () => {
    const moduleRegistry = createModuleRegistry();
    renderPage({ moduleRegistry, path: "/parameter-admin/modules", runtimeMode: "api" });
    expect(await screen.findByRole("alert")).toHaveTextContent("规范目录发现服务不可用");
    expect(moduleRegistry).not.toHaveProperty("getDiscoveryHints");
  });
  it("loads the module registry through the injected module registry port", async () => {
    const moduleRegistry = createModuleRegistry();
    renderPage({ moduleRegistry, path: "/parameter-admin/modules" });

    const panel = await loadedModulePanel();
    expect(within(panel).getAllByText("充电策略").length).toBeGreaterThan(0);
    expect(within(panel).queryByRole("button", { name: "全量重算" })).not.toBeInTheDocument();
    expect(moduleRegistry.getRegistry).toHaveBeenCalled();
  });

  it("creates, renames, moves, and deletes modules with governance audit", async () => {
    const moduleRegistry = createModuleRegistry();
    renderPage({ moduleRegistry, path: "/parameter-admin/modules" });

    const panel = await loadedModulePanel();

    const create = within(panel).getByRole("button", { name: "新建模块" });
    expect(create).toBeEnabled();
    fireEvent.click(create);
    const createDialog = screen.getByRole("dialog", { name: "新增根模块" });
    fireEvent.change(within(createDialog).getByLabelText("模块名称"), {
      target: { value: "电源路径" }
    });
    fireEvent.change(within(createDialog).getByLabelText("模块展示描述"), {
      target: { value: "路径说明" }
    });
    fireEvent.change(within(createDialog).getByLabelText("适用范围"), {
      target: { value: "组织" }
    });
    fireEvent.click(within(createDialog).getByRole("button", { name: "创建" }));

    await waitFor(() =>
      expect(moduleRegistry.createModule).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "电源路径",
          description: "路径说明",
          scope: "组织",
          kind: "business"
        })
      )
    );
    await waitFor(() =>
      expect(within(panel).getByRole("button", { name: "修改模块 电源路径" })).toBeInTheDocument()
    );

    fireEvent.click(within(panel).getByRole("button", { name: "修改模块 电源路径" }));
    const editDialog = screen.getByRole("dialog", { name: "电源路径" });
    fireEvent.change(within(editDialog).getByLabelText("模块名称"), {
      target: { value: "电源路径组" }
    });
    fireEvent.click(within(editDialog).getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(moduleRegistry.updateModule).toHaveBeenCalledWith(
        "mod-mock-1",
        expect.objectContaining({ name: "电源路径组" })
      )
    );
    await waitFor(() =>
      expect(within(panel).getByRole("button", { name: "修改模块 电源路径组" })).toBeInTheDocument()
    );

    fireEvent.click(within(panel).getByRole("button", { name: "电源路径组 更多操作" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "调整上级模块 电源路径组" }));
    const moveDialog = screen.getByRole("dialog", { name: "移动「电源路径组」" });
    fireEvent.click(within(moveDialog).getByRole("button", { name: /根级（无父模块）|目标业务分类/ }));
    fireEvent.click(within(moveDialog).getByRole("button", { name: "充电策略" }));
    fireEvent.click(within(moveDialog).getByRole("button", { name: "确认移动" }));
    await waitFor(() =>
      expect(moduleRegistry.updateModule).toHaveBeenCalledWith("mod-mock-1", {
        parentId: "mod-charging"
      })
    );

    const deleteButton = await within(panel).findByRole("button", { name: "删除模块 电源路径组" });
    await waitFor(() => expect(deleteButton).toBeEnabled());
    fireEvent.click(deleteButton);
    // Deletion is irreversible and now requires an impact confirmation first.
    expect(moduleRegistry.deleteModule).not.toHaveBeenCalled();
    const deleteConfirm = await screen.findByRole("dialog", { name: "删除模块「电源路径组」" });
    fireEvent.click(within(deleteConfirm).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(moduleRegistry.deleteModule).toHaveBeenCalledWith("mod-mock-1"));
    await waitFor(() =>
      expect(within(panel).queryByRole("button", { name: "电源路径组 更多操作" })).not.toBeInTheDocument()
    );
  });

  it("keeps the module edit dialog open when the update request is rejected", async () => {
    const moduleRegistry = createModuleRegistry();
    const nextRegistry = await moduleRegistry.getRegistry();
    const updateModule = vi.mocked(moduleRegistry.updateModule);
    updateModule
      .mockReset()
      .mockRejectedValueOnce(new Error('relation "parameter_definitions" does not exist'))
      .mockResolvedValueOnce(nextRegistry);
    renderPage({ moduleRegistry, path: "/parameter-admin/modules" });

    const panel = await loadedModulePanel();
    fireEvent.click(within(panel).getByRole("button", { name: "修改模块 充电策略" }));
    const editDialog = screen.getByRole("dialog", { name: "充电策略" });
    fireEvent.change(within(editDialog).getByLabelText("模块名称"), {
      target: { value: "充电策略 Updated" }
    });
    fireEvent.click(within(editDialog).getByRole("button", { name: "保存" }));

    await waitFor(() => expect(updateModule).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("dialog", { name: "充电策略" })).toBeInTheDocument();
    expect(within(screen.getByRole("dialog", { name: "充电策略" })).getByLabelText("模块名称")).toHaveValue(
      "充电策略 Updated"
    );
    expect(within(screen.getByRole("dialog", { name: "充电策略" })).getByRole("alert")).toHaveTextContent(
      "保存模块失败，请重试。"
    );

    const retryDialog = screen.getByRole("dialog", { name: "充电策略" });
    await waitFor(() => expect(within(retryDialog).getByRole("button", { name: "保存" })).toBeEnabled());
    fireEvent.click(within(retryDialog).getByRole("button", { name: "保存" }));

    await waitFor(() => expect(updateModule).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "充电策略" })).not.toBeInTheDocument());
  });





  it("withdraws the mock discovery sub-nav while keeping business taxonomy", async () => {
    const moduleRegistry = createModuleRegistry();
    renderPage({ moduleRegistry, path: "/parameter-admin/modules" });

    const panel = await loadedModulePanel();
    expect(within(panel).queryByRole("navigation", { name: "模块管理子视图" })).not.toBeInTheDocument();
    expect(within(panel).queryByRole("region", { name: "未登记驱动" })).not.toBeInTheDocument();
    expect(within(panel).getByRole("tree", { name: "模块归属树" })).toBeInTheDocument();
  });

  it("behaves identically when backed by the mock module registry adapter", async () => {
    const moduleRegistry = createMockParameterModuleRegistryRepository();
    renderPage({ moduleRegistry, path: "/parameter-admin/modules" });

    const panel = await loadedModulePanel();
    expect(within(panel).getAllByText("充电策略").length).toBeGreaterThan(0);

    const create = within(panel).getByRole("button", { name: "新建模块" });
    expect(create).toBeEnabled();
    fireEvent.click(create);
    const createDialog = screen.getByRole("dialog", { name: "新增根模块" });
    fireEvent.change(within(createDialog).getByLabelText("模块名称"), {
      target: { value: "Mock 模块" }
    });
    fireEvent.click(within(createDialog).getByRole("button", { name: "创建" }));
    await waitFor(() =>
      expect(within(panel).getByRole("button", { name: "修改模块 Mock 模块" })).toBeInTheDocument()
    );
  });
});

describe("ParameterAdminNextPage · project-value bulk import", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(["specs", "modules", "sources", "projects/aurora/configuration"])("omits the import action on %s", (route) => {
    renderPage({ path: `/parameter-admin/${route}`, parameterActions: createParameterActions() });
    expect(screen.queryByRole("button", { name: "打开项目值批量导入" })).not.toBeInTheDocument();
  });

  it("opens the import wizard from the project list", async () => {
    renderPage({ path: "/parameter-admin/projects", parameterActions: createParameterActions() });

    const importRegion = await screen.findByRole("region", { name: "项目值批量导入" });
    fireEvent.click(within(importRegion).getByRole("button", { name: "打开项目值批量导入" }));

    const dialog = screen.getByRole("dialog", { name: "项目值批量导入" });
    expect(within(dialog).getByLabelText("目标项目")).toHaveAttribute("data-value", initialState.activeProjectId);
    expect(dialog.querySelector('input[type="file"]')).toHaveAttribute(
      "accept",
      ".xlsx,.csv,.json,.dts,.dtsi,.txt"
    );
  });

  it("parses JSON through preview and apply with governance audit", async () => {
    vi.spyOn(dtsStructuredRuntime, "resolveDtsStructuredRepository").mockReturnValue({
      listConfigSets: vi.fn().mockResolvedValue([{ id: "cs-1", name: "default" }])
    } as never);
    vi.spyOn(parameterTopologyResolve, "resolveParameterTopologyRepository").mockReturnValue({
      getTopology: vi.fn().mockResolvedValue({ revisionId: "rev-1" }),
      listBindings: vi.fn().mockResolvedValue([
        {
          id: "canonical-charge-current-binding",
          propertyKey: "fast_charge_current_limit_ma",
          driverModule: "Charging Policy",
          rawValue: "3200"
        }
      ])
    } as never);
    const parameterActions = createParameterActions();
    renderPage({ path: "/parameter-admin/projects", parameterActions, runtimeMode: "api" });

    fireEvent.click(await screen.findByRole("button", { name: "打开项目值批量导入" }));
    const dialog = screen.getByRole("dialog", { name: "项目值批量导入" });

    fillPasteImportContent(
      dialog,
      JSON.stringify([
        {
          name: "fast_charge_current_limit_ma",
          module: "Charging Policy",
          currentValue: "3200",
          recommendedValue: "3400",
          range: "2500 - 4500",
          unit: "mA",
          risk: "High"
        }
      ])
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "下一步" }));

    await within(dialog).findByRole("region", { name: "解析与校验" });
    fireEvent.click(within(dialog).getByRole("button", { name: "下一步" }));
    await within(dialog).findByRole("region", { name: "逐行核对" });
    fireEvent.click(within(dialog).getByRole("button", { name: "通过" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "下一步" }));

    await waitFor(() => expect(parameterActions.createImportPreview).toHaveBeenCalled());
    await waitFor(() => expect(within(dialog).getByRole("region", { name: "批次预览" })).toBeInTheDocument());
    fireEvent.click(within(dialog).getByRole("button", { name: "下一步" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "确认应用" }));

    await waitFor(() =>
      expect(parameterActions.applyImportBatch).toHaveBeenCalledWith(
        expect.objectContaining({ batchId: "api-import-batch" })
      )
    );
    expect(await within(dialog).findByRole("region", { name: "导入处理回执" })).toHaveTextContent("api-import-batch");
    expect(screen.getByRole("dialog", { name: "项目值批量导入" })).toBeVisible();
    fireEvent.click(within(dialog).getByRole("button", { name: "完成" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "项目值批量导入" })).not.toBeInTheDocument()
    );
  });

  it("parses CSV paste into the review step", async () => {
    renderPage({ path: "/parameter-admin/projects", parameterActions: createParameterActions() });

    fireEvent.click(await screen.findByRole("button", { name: "打开项目值批量导入" }));
    const dialog = screen.getByRole("dialog", { name: "项目值批量导入" });

    fillPasteImportContent(
      dialog,
      "name,module,currentValue,recommendedValue,range,unit,risk\ncsv_param,Charging Policy,1,2,0 - 10,unit,Low\n"
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "下一步" }));

    const summary = await within(dialog).findByRole("region", { name: "解析与校验" });
    expect(within(summary).getByText("总行数").nextElementSibling).toHaveTextContent("1");
  });

  it("surfaces clear messages for rejected /include/ and oversized DTS sources", async () => {
    const parseDtsImport = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error("DTS /include/ 暂不支持，请提供展开后的文件。"), {
          details: { code: "dts-include-unsupported" }
        })
      )
      .mockRejectedValueOnce(
        Object.assign(new Error("DTS import source exceeds the 2097152 byte limit."), {
          details: { maxBytes: 2097152, sizeBytes: 3000000 }
        })
      );
    renderPage({ path: "/parameter-admin/projects", parameterActions: createParameterActions({ parseDtsImport }) });

    fireEvent.click(await screen.findByRole("button", { name: "打开项目值批量导入" }));
    let dialog = screen.getByRole("dialog", { name: "项目值批量导入" });

    fillPasteImportContent(dialog, '/dts-v1/;\n/include/ "pin.dtsi"\n/ { board_id = <0>; };\n');
    expect(within(dialog).getByRole("status")).toHaveTextContent("将使用服务端解析");
    fireEvent.click(within(dialog).getByRole("button", { name: "下一步" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("/include/");

    fireEvent.click(within(dialog).getByRole("button", { name: "关闭" }));
    // Parse progress exists, so closing now routes through the discard guard.
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "退出批量导入向导？" })).getByRole("button", { name: "丢弃并退出" })
    );
    fireEvent.click(screen.getByRole("button", { name: "打开项目值批量导入" }));
    dialog = screen.getByRole("dialog", { name: "项目值批量导入" });

    fillPasteImportContent(dialog, `/dts-v1/;\n/ { oversized = <${"1 ".repeat(20)}>; };\n`);
    fireEvent.click(within(dialog).getByRole("button", { name: "下一步" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(/2097152 字节|超出/);
  });
});

describe("ParameterAdminNextPage · organization identity mapping governance", () => {
  const OPEN_MAPPING_TASK = {
    id: "map-admin-1",
    projectId: "project-teaching",
    configRevisionId: "revision-teaching-1",
    previousLogicalNodeId: "logical-sc8562-old",
    candidateLogicalNodeIds: ["logical-sc8562", "logical-mt5788"],
    evidence: {
      previousNodeLocator: "/amba/i2c@FDF5E000/sc8562@6E",
      evidence: ["unit address matched", "compatible ambiguous"],
      candidates: [
        {
          logicalNodeId: "logical-sc8562",
          nodeLocator: "/amba/i2c@FDF5E000/sc8562@6E",
          name: "sc8562",
          unitAddress: "6E"
        },
        {
          logicalNodeId: "logical-mt5788",
          nodeLocator: "/amba/i2c@FDF5E000/mt5788@55",
          name: "mt5788",
          unitAddress: "55"
        }
      ],
      risk: "high"
    },
    status: "open" as const,
    historicalOnly: true,
    needsCanonicalDecision: true,
    successor: "/api/v2/organizations/org-teaching/parameter-review-items",
    createdAt: "2026-07-14T10:00:00.000Z"
  };

  it("loads the identity mapping queue with evidence through the topology port", async () => {
    const listMappingTasks = vi.fn().mockResolvedValue([OPEN_MAPPING_TASK]);
    renderPage({
      repository: createRepository({ listMappingTasks }),
      runtimeMode: "api",
      path: "/parameter-admin/specs/identity-mapping"
    });

    const region = await screen.findByRole("region", { name: "节点对应确认" });
    expect(within(region).getByText("/amba/i2c@FDF5E000/sc8562@6E")).toBeInTheDocument();
    expect(within(region).getByText("unit address matched")).toBeInTheDocument();
    await waitFor(() => expect(listMappingTasks).toHaveBeenCalledTimes(2));
    await act(async () => {
      await Promise.resolve();
    });
    expect(listMappingTasks).toHaveBeenCalledTimes(2);
  });

  it("keeps prior-node continuity choices as read-only evidence needing a canonical decision", async () => {
    const listMappingTasks = vi.fn().mockResolvedValue([OPEN_MAPPING_TASK]);
    const repository = createRepository({ listMappingTasks });
    const { onNavigate } = renderPage({
      repository,
      runtimeMode: "api",
      path: "/parameter-admin/specs/identity-mapping"
    });

    const review = await screen.findByRole("region", { name: "节点对应审核" });
    expect(within(review).getByText("logical-sc8562")).toBeInTheDocument();
    expect(within(review).getByText("logical-mt5788")).toBeInTheDocument();
    expect(within(review).getByText("compatible ambiguous")).toBeInTheDocument();
    expect(within(review).queryAllByRole("combobox")).toHaveLength(0);
    expect(within(review).queryAllByRole("textbox")).toHaveLength(0);
    expect(within(review).queryAllByRole("button")).toHaveLength(0);
    expect(screen.getByRole("status")).toHaveTextContent("不会自动迁移为审核项");
    expect(screen.getByRole("link", { name: "打开规范审核队列" })).toHaveAttribute(
      "href", "/parameter-admin/specs?review=open"
    );
    expect(repository).not.toHaveProperty("resolveMapping");
    expect(repository).not.toHaveProperty("reopenMapping");
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("keeps API open evidence and dismissed history unchanged through the fake read port", async () => {
    const repository = createRepository({
      listMappingTasks: vi.fn().mockResolvedValue([
        OPEN_MAPPING_TASK,
        {
          ...OPEN_MAPPING_TASK,
          id: "map-admin-history",
          status: "dismissed",
          needsCanonicalDecision: true,
          reason: "Recorded historical rejection"
        }
      ])
    });
    const before = await repository.listMappingTasks();
    renderPage({
      repository,
      runtimeMode: "api",
      path: "/parameter-admin/specs/identity-mapping"
    });

    const review = await screen.findByRole("region", { name: "节点对应审核" });
    expect(within(review).getByText("unit address matched")).toBeInTheDocument();
    expect(within(review).getByRole("heading", { name: "历史决议" })).toBeInTheDocument();
    expect(within(review).getByText("原因：Recorded historical rejection")).toBeInTheDocument();
    expect(within(review).queryAllByRole("combobox")).toHaveLength(0);
    expect(within(review).queryAllByRole("textbox")).toHaveLength(0);
    expect(within(review).queryAllByRole("button")).toHaveLength(0);
    expect(repository).not.toHaveProperty("resolveMapping");
    expect(repository).not.toHaveProperty("reopenMapping");
    expect(await repository.listMappingTasks()).toEqual(before);
  });

  it("retains resolved-only history and opens the canonical queue only after explicit navigation", async () => {
    const ports = createMockCatalogPorts({ scenario: "ready" });
    const repository = createRepository({
      listMappingTasks: vi.fn().mockResolvedValue([
        { ...OPEN_MAPPING_TASK, status: "resolved", needsCanonicalDecision: false }
      ])
    });
    const page = renderPage({
      path: "/parameter-admin/specs/identity-mapping?project=aurora&projectId=project-teaching",
      repository,
      state: { ...initialState, activeRoleId: "admin" },
      sessionRoles: [{ roleId: "admin", projectId: null }],
      runtimeMode: "api",
      runtime: {
        parameterCatalogRepository: ports.catalog,
        parameterCatalogGovernanceRepository: ports.governance
      } as AppRuntime,
      catalogOrganizationId: CATALOG_ORGANIZATION_ID
    });
    const destination = "/parameter-admin/specs?project=aurora&projectId=project-teaching&review=open";
    expect(await screen.findByRole("region", { name: "节点对应确认" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("organization-specs-readiness")).toHaveAttribute("data-state", "ready"));
    expect(page.onNavigate).not.toHaveBeenCalledWith(expect.stringContaining("review=open"));
    expect(screen.getByRole("link", { name: "打开规范审核队列" })).toHaveAttribute("href", "/parameter-admin/specs?review=open");
    page.rerender(destination);
    await waitFor(() => {
      const pinned = new URL(window.location.href);
      expect(pinned.pathname).toBe("/parameter-admin/specs");
      expect(pinned.searchParams.get("catalogReleaseId")).toBeTruthy();
      expect(pinned.searchParams.get("project")).toBe("aurora");
      expect(pinned.searchParams.get("projectId")).toBe("project-teaching");
      expect(pinned.searchParams.get("review")).toBe("open");
    });
    await waitFor(() => expect(screen.getByRole("region", { name: "参数定义目录" }))
      .toHaveAttribute("data-catalog-state", "ready"));

    const dialog = await screen.findByRole("dialog", { name: "待审核事项" });
    const queue = await within(dialog).findByRole("region", { name: "待审核事项" });
    expect(await within(queue).findByText("gpio-int")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "节点对应确认" })).not.toBeInTheDocument();
    expect(repository).not.toHaveProperty("resolveMapping");
    expect(repository).not.toHaveProperty("reopenMapping");
  });
});

describe("ParameterAdminNextPage · project-scoped routes and parameter files", () => {
  it("restores project list controls and rows from q, status, and sort query state", async () => {
    const { onNavigate, rerender } = renderPage({
      path: "/parameter-admin/projects?q=Aurora&status=initialized&sort=name-desc",
      area: "projects"
    });

    const table = await screen.findByRole("table", { name: "项目管理列表" });
    expect(screen.getByRole("searchbox", { name: "搜索项目" })).toHaveValue("Aurora");
    expect(screen.getByRole("button", { name: "筛选状态" })).toHaveTextContent("1");
    expect(within(table).getByRole("columnheader", { name: /项目名称/ })).toHaveAttribute(
      "aria-sort",
      "descending"
    );
    expect(within(table).getByText("Aurora 量产平台")).toBeInTheDocument();
    expect(within(table).queryByText("Nebula 高频调试项目")).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole("searchbox", { name: "搜索项目" }), {
      target: { value: "Nebula" }
    });
    expect(onNavigate).toHaveBeenCalledWith(
      "/parameter-admin/projects?q=Nebula&status=initialized&sort=name-desc"
    );

    rerender("/parameter-admin/projects?q=Nebula&status=initialized&sort=name-asc");
    expect(screen.getByRole("searchbox", { name: "搜索项目" })).toHaveValue("Nebula");
    expect(within(screen.getByRole("table", { name: "项目管理列表" })).getByRole(
      "columnheader",
      { name: /项目名称/ }
    )).toHaveAttribute("aria-sort", "ascending");
  });

  it("opens the Configuration workbench from the project list", async () => {
    const { onNavigate } = renderPage({
      path: "/parameter-admin/projects",
      area: "projects"
    });

    expect(await screen.findByRole("region", { name: "项目清单" })).toBeInTheDocument();
    const firstOpen = screen.getAllByRole("button", { name: /配置工作台/ })[0]!;
    fireEvent.click(firstOpen);

    expect(onNavigate).toHaveBeenCalledWith(
      expect.stringMatching(/^\/parameter-admin\/projects\/[^/]+\/configuration$/)
    );
  });

  it("renders the canonical Configuration workbench through the real mock runtime ports", async () => {
    const projectId = initialState.configDraft.projects[0]!.id;
    renderPage({
      path: `/parameter-admin/projects/${projectId}/configuration`,
      area: "projects"
    });

    expect(await screen.findByRole("region", { name: "项目配置工作台" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "参数管理后台导航" })).not.toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: /\.dts$/ })).toBeInTheDocument();
    expect(screen.getByRole("tree", { name: /配置文件$/ })).toBeInTheDocument();
  });

  it("redirects legacy /files deep links to the canonical workbench with file inspector context", async () => {
    const projectId = initialState.configDraft.projects[0]!.id;
    const { onNavigate } = renderPage({
      path: `/parameter-admin/projects/${projectId}/files?file=file-1&node=soc/gpio&q=gpio`,
      area: "projects"
    });

    await waitFor(() =>
      expect(onNavigate).toHaveBeenCalledWith(
        `/parameter-admin/projects/${projectId}/configuration?file=file-1&node=soc%2Fgpio&q=gpio&inspector=file`
      )
    );
    expect(within(screen.getByRole("navigation", { name: "参数管理后台导航" })).getByRole("button", { name: "项目" }))
      .toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("redirects legacy config-sets, structure, and conflicts routes to workbench contexts", async () => {
    const projectId = initialState.configDraft.projects[0]!.id;

    const configSets = renderPage({
      path: `/parameter-admin/projects/${projectId}/config-sets?configSet=cs-default`,
      area: "projects"
    });
    await waitFor(() =>
      expect(configSets.onNavigate).toHaveBeenCalledWith(
        `/parameter-admin/projects/${projectId}/configuration?configSet=cs-default&inspector=config-set&tab=source`
      )
    );
    cleanup();

    const structure = renderPage({
      path: `/parameter-admin/projects/${projectId}/structure?file=f1&node=board&property=model`,
      area: "projects"
    });
    await waitFor(() =>
      expect(structure.onNavigate).toHaveBeenCalledWith(
        `/parameter-admin/projects/${projectId}/configuration?file=f1&node=board&property=model&tab=structure&sourceMode=working`
      )
    );
    cleanup();

    const conflicts = renderPage({
      path: `/parameter-admin/projects/${projectId}/conflicts`,
      area: "projects"
    });
    await waitFor(() =>
      expect(conflicts.onNavigate).toHaveBeenCalledWith(
        `/parameter-admin/projects/${projectId}/configuration?tasks=conflicts`
      )
    );
  });

  it("keeps the workbench open even when the retired flag prop is false", async () => {
    const projectId = initialState.configDraft.projects[0]!.id;
    const { onNavigate } = renderPage({
      path: `/parameter-admin/projects/${projectId}/configuration`,
      area: "projects",
      configurationWorkbenchEnabled: false
    });

    expect(await screen.findByRole("region", { name: "项目配置工作台" })).toBeInTheDocument();
    expect(onNavigate).not.toHaveBeenCalledWith(`/parameter-admin/projects/${projectId}/files`);
  });

  it("edits a project from the list", async () => {
    const dispatch = vi.fn();
    renderPage({ path: "/parameter-admin/projects", area: "projects", dispatch });

    const projectName = initialState.configDraft.projects[0]!.name;
    await userEvent.click(screen.getByRole("button", { name: `${projectName}操作：更多` }));
    await userEvent.click(screen.getByRole("menuitem", { name: `编辑 ${projectName}` }));
    const editDialog = await screen.findByRole("dialog", { name: "编辑项目详情" });
    fireEvent.change(within(editDialog).getByLabelText("项目名称"), {
      target: { value: `${projectName} Updated` }
    });
    fireEvent.click(within(editDialog).getByRole("button", { name: "保存修改" }));

    await waitFor(() => expect(dispatch).toHaveBeenCalled());
  });

  it("reports an unknown project id as not found instead of titling the page with it", async () => {
    const { onNavigate } = renderPage({
      path: "/parameter-admin/projects/does-not-exist-999/configuration",
      area: "projects"
    });

    const notFound = await screen.findByRole("region", { name: "项目不存在" });
    expect(within(notFound).getByText(/does-not-exist-999/)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "does-not-exist-999" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "项目配置工作台" })).not.toBeInTheDocument();

    fireEvent.click(within(notFound).getByRole("button", { name: "返回项目清单" }));
    expect(onNavigate).toHaveBeenCalledWith("/parameter-admin/projects");
  });
});
