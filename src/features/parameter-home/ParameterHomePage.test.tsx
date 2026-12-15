import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useMemo, useState, type ReactNode } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { DashboardState } from "@/application/parameters/dashboardState";
import type { DashboardSummary, DashboardHotspot } from "@/domain/parameters/dashboardTypes";
import { TopBarActionsContext } from "@/components/layout";
import { initialState } from "@/infrastructure/mock/prototypeState";
import { getPageByPath } from "@/appConfig";
import { PageRouter } from "@/app/routes";
import type { AppRuntime } from "@/app/appRuntime";
import { ParameterHomePage, type ParameterHomePageProps } from "./ParameterHomePage";

const summary: DashboardSummary = {
  window: "30d",
  windowLabel: "近 30 天",
  projectId: null,
  kpis: {
    totalParameters: 51,
    totalBindings: 51,
    totalDefinitions: 40,
    managedProjects: 3,
    changeFrequency: 19,
    activeContributors: 5,
    highRiskParameters: 12
  },
  trend: [{ bucketStart: "2026-07-01T00:00:00Z", label: "7/1", changeCount: 3, workflowEventCount: 1 }],
  personalKpis: {
    contributionCount: 0,
    workflowCount: 0,
    openItemCount: 0,
    pendingTodoCount: 0,
    highRiskTouchCount: null,
    riskAvailability: "unavailable"
  },
  personalTrend: [],
  riskBuckets: [
    {
      projectId: "aurora",
      projectCode: "AUR-Prod",
      projectName: "Aurora",
      high: 2,
      medium: 3,
      low: 1,
      total: 6
    }
  ],
  workbenchSignals: {
    reviewQueue: 4,
    myDrafts: 2,
    returnedChanges: 1,
    waitingMerge: 3,
    unappliedImportBatches: 1,
    inactiveAccounts: 1
  }
};

const hotspot: DashboardHotspot = {
  id: "project:aurora",
  kind: "project",
  title: "AUR-Prod",
  projectCode: "AUR-Prod",
  module: "项目参数",
  statusLabel: "需要关注",
  statusLevel: "watch",
  score: 180,
  scoreBreakdown: { frequency: 30, scope: 40, workflow: 25, collaboration: 15 },
  evidence: [
    "已有已提交变更记录的参数绑定 12 / 200（6%），含来源修订传播",
    "窗口内 8 次参数变更",
    "待处理流程 2 项 · 窗口内 3 项请求"
  ],
  trendDelta: 0,
  trendDirection: "flat",
  suggestedPath: "/parameters?project=aurora"
};

function buildDashboardState(over: Partial<DashboardState> = {}): DashboardState {
  return {
    window: "30d",
    dimension: "project",
    overviewScope: "personal",
    projectScope: null,
    summary: { status: "ready", data: summary, error: null },
    hotspots: { status: "ready", data: [hotspot], error: null },
    ...over
  };
}

function TopBarActionsHarness({ children }: { children: ReactNode }) {
  const [actions, setActions] = useState<ReactNode | null>(null);
  const [leadingActions, setLeadingActions] = useState<ReactNode | null>(null);
  const value = useMemo(() => ({ setActions, setLeadingActions }), []);

  return (
    <TopBarActionsContext.Provider value={value}>
      <div data-testid="topbar-leading">{leadingActions}</div>
      {children}
    </TopBarActionsContext.Provider>
  );
}

function renderPage(over: {
  roleId?: string;
  dashboardState?: DashboardState;
  onDashboardOverviewScopeChange?: ParameterHomePageProps["onDashboardOverviewScopeChange"];
  onNavigate?: ParameterHomePageProps["onNavigate"];
} = {}) {
  const loadSummary = vi.fn<ParameterHomePageProps["dashboardRuntime"]["loadSummary"]>().mockResolvedValue(undefined);
  const loadHotspots = vi.fn<ParameterHomePageProps["dashboardRuntime"]["loadHotspots"]>().mockResolvedValue(undefined);
  const onDashboardOverviewScopeChange = over.onDashboardOverviewScopeChange ?? vi.fn();

  render(
    <TopBarActionsHarness>
      <ParameterHomePage
        state={{ ...initialState, activeRoleId: over.roleId ?? "hardware-user" }}
        dashboardState={over.dashboardState ?? buildDashboardState()}
        dashboardRuntime={{ loadSummary, loadHotspots }}
        onDashboardWindowChange={vi.fn()}
        onDashboardDimensionChange={vi.fn()}
        onDashboardOverviewScopeChange={onDashboardOverviewScopeChange}
        onDashboardProjectChange={vi.fn()}
        onNavigate={over.onNavigate ?? vi.fn()}
        onNewProject={vi.fn()}
      />
    </TopBarActionsHarness>
  );

  return { loadSummary, loadHotspots, onDashboardOverviewScopeChange };
}

describe("ParameterHomePage", () => {
  // Match the app suite's route preloading. The first Ant module transform
  // should not consume the interaction wait for a paged result.
  beforeAll(async () => { await import("./components/ProjectDestinationDialog"); });

  it("drops revoked project scope for reads and actions without duplicate aggregate requests", async () => {
    const onNavigate = vi.fn();
    const onDashboardProjectChange = vi.fn();
    const runtime = { loadSummary: vi.fn(), loadHotspots: vi.fn() };
    const [first, second] = initialState.configDraft.projects;
    const page = (projectScope: string | null, allowed: string) => {
      const state = { ...initialState, activeRoleId: "hardware-user", users: initialState.users.map(user =>
        user.id === initialState.currentUserId ? { ...user, roles: [{ projectId: allowed, roleId: user.roleId }] } : user
      ) };
      return <TopBarActionsHarness>
        <ParameterHomePage state={state} dashboardState={buildDashboardState({ projectScope })}
          dashboardRuntime={runtime} onDashboardWindowChange={vi.fn()} onDashboardDimensionChange={vi.fn()}
          onDashboardOverviewScopeChange={vi.fn()} onDashboardProjectChange={onDashboardProjectChange} onNavigate={onNavigate} />
      </TopBarActionsHarness>;
    };
    const view = render(page(first!.id, first!.id));
    expect(runtime.loadSummary).toHaveBeenCalledWith(expect.objectContaining({ projectId: first!.id }));
    expect(runtime.loadHotspots).toHaveBeenCalledWith(expect.objectContaining({ projectId: first!.id }));
    view.rerender(page(first!.id, second!.id));
    expect(onDashboardProjectChange).toHaveBeenCalledExactlyOnceWith(null);
    expect(screen.getByRole("combobox", { name: "项目范围" })).toHaveTextContent("全部项目");
    view.rerender(page(null, second!.id));
    for (const load of [runtime.loadSummary, runtime.loadHotspots]) {
      expect(load).toHaveBeenCalledTimes(2);
      expect(load).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: undefined }));
    }
    fireEvent.click(screen.getByRole("button", { name: /补充被退回的参数修改/ }));
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith("/parameter-changes?scope=mine");
    fireEvent.click(screen.getByRole("button", { name: /继续未提交的参数草稿/ }));
    const dialog = await screen.findByRole("dialog", { name: "选择要查看的项目" });
    expect(within(dialog).queryByRole("button", { name: first!.name })).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: second!.name }));
    expect(onNavigate).toHaveBeenLastCalledWith(`/parameters?project=${second!.id}`);
  });

  it("shares the paged project search for aggregate drafts and isolates hotspot requests", async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();
    const runtime = { loadSummary: vi.fn(), loadHotspots: vi.fn() };
    const projects = Array.from({ length: 1001 }, (_, index) => ({
      ...initialState.configDraft.projects[0], id: `proj-${index}`, name: `测试项目 ${index}`, code: `CODE-${index}`
    }));
    const state = { ...initialState, activeRoleId: "hardware-user", configDraft: { ...initialState.configDraft, projects } };
    const page = (dimension: DashboardState["dimension"]) => <TopBarActionsHarness>
      <ParameterHomePage state={state} dashboardState={buildDashboardState({ dimension })}
        dashboardRuntime={runtime} onDashboardWindowChange={vi.fn()} onDashboardDimensionChange={vi.fn()}
        onDashboardOverviewScopeChange={vi.fn()} onDashboardProjectChange={vi.fn()} onNavigate={onNavigate} />
    </TopBarActionsHarness>;
    const view = render(page("project"));
    view.rerender(page("module"));
    expect(runtime.loadSummary).toHaveBeenCalledTimes(1);
    expect(runtime.loadHotspots).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole("button", { name: /继续未提交的参数草稿/ }));
    await user.click(await screen.findByRole("combobox", { name: "选择项目" }));
    expect(screen.getAllByRole("option")).toHaveLength(100);
    await user.type(screen.getByRole("searchbox"), "CODE-1000");
    await user.click(screen.getByRole("option", { name: "测试项目 1000" }));
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith("/parameters?project=proj-1000");
  });
  it.each([
    ["hardware-user", "org-selected", "补充被退回的参数修改", "/parameter-changes", "mine"],
    ["software-committer", "org-selected", "处理待审阅参数变更", "/parameter-changes", "review"],
    ["software-committer", undefined, "处理待审阅参数变更", "/parameter-changes", "review"],
    ["admin", "org-selected", "处理未应用的导入批次", "/parameter-admin", null]
  ])("preserves explicit organization on the %s home destination", async (roleId, operatingOrganizationId, action, pathname, scope) => {
    const navigate = vi.fn();
    render(<TopBarActionsHarness><PageRouter page={getPageByPath("/parameter-home")}
      state={{ ...initialState, activeRoleId: roleId }} dispatch={vi.fn()}
      search={operatingOrganizationId ? `?organizationId=${operatingOrganizationId}` : ""}
      runtime={{ operatingOrganizationId } as AppRuntime} runtimeMode="mock" onNavigate={navigate}
      dashboardState={buildDashboardState({ projectScope: "aurora" })}
      dashboardRuntime={{ loadSummary: vi.fn(), loadHotspots: vi.fn() } as never}
      onDashboardWindowChange={vi.fn()} onDashboardDimensionChange={vi.fn()} onDashboardOverviewScopeChange={vi.fn()}
      onDashboardProjectChange={vi.fn()} onFeedback={vi.fn()} DebuggingAdminPage={() => null} /></TopBarActionsHarness>);
    fireEvent.click(await screen.findByRole("button", { name: new RegExp(action!) }));
    const destination = new URL(navigate.mock.calls[0][0], "http://localhost");
    expect(destination.pathname).toBe(pathname);
    expect(destination.searchParams.get("scope")).toBe(scope);
    expect(destination.searchParams.get("organizationId")).toBe(operatingOrganizationId ?? null);
  });

  it.each([
    ["software-committer", /处理待审阅参数变更/, "review"],
    ["hardware-user", /补充被退回的参数修改/, "mine"]
  ] as const)("opens %s aggregate changes without forcing a project choice", (roleId, action, scope) => {
    const onNavigate = vi.fn();
    renderPage({ roleId, onNavigate });
    fireEvent.click(screen.getByRole("button", { name: action }));
    expect(screen.queryByRole("dialog", { name: "选择要查看的项目" })).not.toBeInTheDocument();
    expect(onNavigate).toHaveBeenCalledWith(`/parameter-changes?scope=${scope}`);
  });

  it("still requires a project choice before editing aggregate drafts", async () => {
    const onNavigate = vi.fn();
    renderPage({ roleId: "hardware-user", onNavigate });
    fireEvent.click(screen.getByRole("button", { name: /继续未提交的参数草稿/ }));
    expect(onNavigate).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog", { name: "选择要查看的项目" });
    const project = initialState.configDraft.projects[0];
    fireEvent.click(within(dialog).getByRole("button", { name: project.name }));
    expect(onNavigate).toHaveBeenCalledWith(`/parameters?project=${project.id}`);
  });
  it("defaults to the overview workbench page", () => {
    renderPage({ roleId: "hardware-user" });
    expect(screen.getByRole("region", { name: "个人工作台" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /参数更新趋势/ })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "热榜" })).not.toBeInTheDocument();
  });

  it("shows hotspot dimension controls only on the hotspot page", () => {
    renderPage({ roleId: "admin" });
    expect(screen.queryByRole("radiogroup", { name: "热榜维度" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: /热榜/ }));
    expect(screen.getByRole("radiogroup", { name: "热榜维度" })).toBeInTheDocument();
  });

  it("shows situation skeleton while summary is loading", () => {
    renderPage({
      dashboardState: buildDashboardState({
        summary: { status: "loading", data: null, error: null }
      })
    });
    expect(screen.getByText("加载态势指标", { selector: ".sr-only" })).toBeInTheDocument();
    expect(screen.getByText("加载待办事项", { selector: ".sr-only" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "待办事项" })).not.toBeInTheDocument();
  });

  it("retries summary load from situation error", () => {
    const { loadSummary } = renderPage({
      dashboardState: buildDashboardState({
        summary: { status: "error", data: null, error: "加载失败" }
      })
    });
    fireEvent.click(screen.getAllByRole("button", { name: "重试" })[0]);
    expect(screen.queryByRole("region", { name: "待办事项" })).not.toBeInTheDocument();
    expect(loadSummary).toHaveBeenCalledWith({
      projectId: undefined,
      window: "30d",
      perspectiveRoleId: "hardware-user"
    });
  });

  it("shows independent hotspot error", () => {
    renderPage({
      dashboardState: buildDashboardState({
        hotspots: { status: "error", data: [], error: "热榜失败" }
      }),
      roleId: "admin"
    });
    fireEvent.click(screen.getByRole("radio", { name: /热榜/ }));
    expect(screen.getByText("热榜失败")).toBeInTheDocument();
  });

  it("does not reuse stale hotspot recommendations while the scoped query fails", () => {
    renderPage({
      roleId: "hardware-user",
      dashboardState: buildDashboardState({
        hotspots: { status: "error", data: [hotspot], error: "热榜失败" }
      })
    });
    expect(screen.getByText("不可用", { selector: ".parameter-home__scenario-entry b" })).toBeInTheDocument();
    expect(screen.queryByText("查看热区所在项目：AUR-Prod")).not.toBeInTheDocument();
  });

  it("does not show review todos for guest", () => {
    renderPage({ roleId: "guest" });
    expect(screen.queryByText(/处理待审阅参数变更/)).not.toBeInTheDocument();
  });

  it("renders a single in-page context control bar", () => {
    renderPage({ roleId: "admin" });
    expect(screen.getAllByRole("radiogroup", { name: "时间窗口" })).toHaveLength(1);
    expect(screen.queryByRole("radiogroup", { name: "热榜维度" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: /热榜/ }));
    expect(screen.getAllByRole("radiogroup", { name: "热榜维度" })).toHaveLength(1);
  });

  it("switches between workbench overview and hotspot pages", () => {
    renderPage({ roleId: "admin" });

    expect(screen.getByRole("radiogroup", { name: "工作台视图" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "待办事项" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "热榜" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: /热榜/ }));
    expect(screen.getByRole("region", { name: "热榜" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "待办事项" })).not.toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: "热榜维度" })).toBeInTheDocument();
  });

  it("uses the shared summary strip, content grid and quick actions", () => {
    renderPage({ roleId: "admin" });
    expect(screen.getByRole("region", { name: "参数工作台概览" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "快捷操作" })).toContainElement(screen.getByRole("region", { name: "待办事项" }));
    expect(screen.getByRole("heading", { name: "概览", level: 2 })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "我的治理趋势" })).toBeInTheDocument();
  });

  it("defaults guest role to overall overview scope on mount", () => {
    const onDashboardOverviewScopeChange = vi.fn();
    renderPage({ roleId: "guest", onDashboardOverviewScopeChange });
    expect(onDashboardOverviewScopeChange).toHaveBeenCalledWith("overall");
  });

  it("defaults user role to personal overview scope on mount", () => {
    const onDashboardOverviewScopeChange = vi.fn();
    renderPage({ roleId: "hardware-user", onDashboardOverviewScopeChange });
    expect(onDashboardOverviewScopeChange).toHaveBeenCalledWith("personal");
  });

  it("shows overall KPI labels for guest role", () => {
    renderPage({
      roleId: "guest",
      dashboardState: buildDashboardState({ overviewScope: "overall" })
    });
    expect(screen.getByText("活跃 Binding", { selector: "dt" })).toBeInTheDocument();
    expect(screen.queryByText("我的变更", { selector: "dt" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "参数更新趋势" })).toBeInTheDocument();
  });

  it("shows personal KPI labels for user role", () => {
    renderPage({
      roleId: "hardware-user",
      dashboardState: buildDashboardState({
        overviewScope: "personal",
        summary: {
          status: "ready",
          data: {
            ...summary,
            personalKpis: {
              ...summary.personalKpis,
              contributionCount: 4
            }
          },
          error: null
        }
      })
    });
    expect(screen.getByText("我的变更", { selector: "dt" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "我的变更趋势" })).toBeInTheDocument();
  });
});
