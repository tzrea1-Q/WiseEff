import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initialState } from "@/infrastructure/mock/prototypeState";
import { ParameterAdminNextPage } from "@/ParameterAdminNextPage";
import { createTestParameterTopologyRepository } from "@/test/harness";
import { createMockParameterModuleRegistryRepository } from "@/infrastructure/mock/mockParameterModuleRegistryRepository";
import * as adminClient from "@/infrastructure/http/parameterAdminClient";

vi.mock("@/components/project-configuration-workbench/ProjectConfigurationWorkbench", () => ({
  ProjectConfigurationWorkbench: () => <p>配置内容已加载</p>
}));
vi.mock("./useRefreshParameterAdminRecentAudits", () => ({ useRefreshParameterAdminRecentAudits: () => vi.fn().mockResolvedValue(undefined) }));

afterEach(() => vi.restoreAllMocks());
const item = { id: "aurora", name: "Aurora 旗舰项目", code: "AUR", status: "initialized",
  moduleCount: 0, parameterCount: 0, openConflictCount: 0, releasedBaselineCount: 0, updatedAt: "2026-10-15T00:00:00Z" };

function setup(path: string, listProjects = vi.fn().mockResolvedValue([item]), updateProject = vi.fn().mockResolvedValue(item), client: Partial<adminClient.ParameterAdminClient> = {},
  sessionRoles?: Array<{ roleId: string; projectId: string | null }>) {
  vi.spyOn(adminClient, "createParameterAdminClient").mockReturnValue({ listProjects, updateProject, ...client } as unknown as adminClient.ParameterAdminClient);
  const onNavigate = vi.fn();
  const url = new URL(path, "http://localhost");
  render(<ParameterAdminNextPage area="projects" pathname={url.pathname} search={url.search}
    onNavigate={onNavigate} runtimeMode="api" state={initialState} dispatch={vi.fn()} sessionRoles={sessionRoles}
    parameterTopologyRepository={createTestParameterTopologyRepository()}
    parameterModuleRegistryRepository={createMockParameterModuleRegistryRepository()} />);
  return { onNavigate };
}

describe("project operations recovery and navigation", () => {
  const receipt = { projectId: "deleted-project-with-a-long-identifier", stateDigest: "digest", database: "deleted" as const, objects: "complete" as const, pendingObjects: 0 };

  it.each(["resolve", "reject"])("does not refetch on shell hydration or apply stale admin results (%s)", async outcome => {
    let resolve!: (rows: Array<typeof item>) => void;
    let reject!: (error: Error) => void;
    const pending = new Promise<Array<typeof item>>((ok, fail) => { resolve = ok; reject = fail; });
    const listProjects = vi.fn().mockReturnValueOnce(pending).mockResolvedValue([item]);
    const listProjectDeletions = vi.fn().mockResolvedValue([]);
    vi.spyOn(adminClient, "createParameterAdminClient").mockReturnValue({
      listProjects, listProjectDeletions
    } as unknown as adminClient.ParameterAdminClient);
    const ports = {
      parameterTopologyRepository: createTestParameterTopologyRepository(),
      parameterModuleRegistryRepository: createMockParameterModuleRegistryRepository()
    };
    const page = (projects: typeof initialState.configDraft.projects, hydrated: boolean, revision = 0) =>
      <ParameterAdminNextPage area="projects" pathname="/parameter-admin/projects/aurora/review-roles" search=""
        onNavigate={vi.fn()} runtimeMode="api" dispatch={vi.fn()} projectCreationRevision={revision} {...ports}
        state={{ ...initialState, configDraft: { ...initialState.configDraft, projects },
          projectParameterStatuses: hydrated ? {} : undefined }} />;
    const { rerender } = render(page([], false));
    await waitFor(() => expect(listProjects).toHaveBeenCalledTimes(1));
    const existing = outcome === "resolve" ? [] : [{ ...initialState.configDraft.projects[0]!, id: "existing" }];
    rerender(page(existing, true));
    rerender(page([], false));
    expect(listProjects).toHaveBeenCalledTimes(1);
    // Adding a project must refresh the table, even for an initially empty organization.
    rerender(page([...existing, { ...initialState.configDraft.projects[0]!, id: item.id }], true, 1));
    const title = await screen.findByText(`正在进入 ${item.name} 的项目权限…`);
    expect(listProjects).toHaveBeenCalledTimes(2);
    await act(async () => {
      if (outcome === "resolve") resolve([]);
      else reject(new Error("late request"));
      await pending.catch(() => undefined);
    });
    expect(title).toBeVisible();
    expect(screen.queryByText("项目列表加载失败，请稍后重试。")).not.toBeInTheDocument();
    expect(listProjectDeletions).toHaveBeenCalledTimes(1);
  });

  it.each([["aurora", "返回项目列表"], ["missing", "返回项目清单"]])("preserves the outer organization and allowed filters for %s", async (id, name) => {
    const returnTo = "/parameter-admin/projects?q=Aurora&page=2&organizationId=other";
    const { onNavigate } = setup(`/parameter-admin/projects/${id}/review-roles?organizationId=target&returnTo=${encodeURIComponent(returnTo)}`);
    if (id === "aurora") {
      await waitFor(() => expect(onNavigate).toHaveBeenCalledWith(
        "/organization/projects?projectId=aurora&tab=review&organizationId=target&returnTo=%2Fparameter-admin%2Fprojects%3Fq%3DAurora%26page%3D2",
        { replace: true }
      ));
      return;
    }
    await userEvent.click(await screen.findByRole("button", { name }));
    expect(onNavigate).toHaveBeenCalledWith("/parameter-admin/projects?q=Aurora&page=2&organizationId=target");
  });

  it("refreshes the admin table after creation in the import wizard without retrying a committed write", async () => {
    const nova = { ...item, id: "nova", code: "NOVA", name: "Nova" };
    const listProjects = vi.fn().mockResolvedValueOnce([item]).mockResolvedValue([item, nova]);
    const createProject = vi.fn().mockResolvedValue(nova);
    setup("/parameter-admin/projects", listProjects, undefined, { createProject });
    await screen.findByText(item.name);
    await userEvent.click(screen.getByRole("button", { name: "打开项目值批量导入" }));
    await userEvent.click(await screen.findByRole("button", { name: "+ 新建项目" }));
    const form = within(await screen.findByRole("dialog", { name: "新建项目" }));
    fireEvent.change(form.getByLabelText("项目名称"), { target: { value: nova.name } });
    fireEvent.change(form.getByLabelText("项目代号"), { target: { value: nova.code } });
    await userEvent.click(form.getByRole("button", { name: "创建项目" }));
    expect(await screen.findByText("Nova 已创建，项目列表尚未同步。请刷新页面，无需重复创建。")).toBeVisible();
    expect(screen.queryByRole("dialog", { name: "新建项目" })).not.toBeInTheDocument();
    expect(createProject).toHaveBeenCalledTimes(1);
    expect(listProjects).toHaveBeenCalledTimes(2);
    expect(screen.getByText(nova.name)).toBeInTheDocument();
  });

  it("keeps background cleanup visible after closing and recovers from a failed progress read without resubmitting", async () => {
    const job = { ...receipt, projectId: item.id, database: "pending", objects: "pending", phase: "deleting" };
    const purgeProject = vi.fn().mockResolvedValue(job);
    const previewProjectDeletion = vi.fn().mockResolvedValue({
      projectId: item.id, projectName: item.name, stateDigest: receipt.stateDigest, executionAvailable: true,
      inventory: [], storage: { exclusiveObjects: 1, sharedObjects: 0, totalBytes: 10 }, blockers: [], notes: []
    });
    const getProjectDeletionStatus = vi.fn().mockRejectedValueOnce(new Error("Unavailable"))
      .mockResolvedValueOnce({ ...receipt, projectId: item.id });
    setup("/parameter-admin/projects", undefined, undefined, {
      listProjectDeletions: vi.fn().mockResolvedValue([]), previewProjectDeletion, purgeProject, getProjectDeletionStatus
    });
    await userEvent.click(await screen.findByRole("button", { name: `${item.name}操作：更多` }));
    await userEvent.click(screen.getByRole("menuitem", { name: `彻底删除… ${item.name}` }));
    await userEvent.click(await screen.findByRole("button", { name: "彻底删除" }));
    const dialog = () => within(screen.getByRole("dialog", { name: "项目清理状态" }));
    expect(dialog().getByRole("status")).toHaveTextContent("清理项目数据");
    expect(dialog().queryByRole("button", { name: "彻底删除" })).not.toBeInTheDocument();
    await userEvent.click(dialog().getByRole("button", { name: "关闭" }));
    const table = screen.getByRole("table", { name: "项目清理记录" });
    expect(table).toHaveTextContent("未完成");
    expect(screen.getByText(item.name)).toBeVisible();
    vi.useFakeTimers();
    try {
      fireEvent.click(within(table).getByRole("button", { name: "查看详情" }));
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(dialog().getByRole("alert")).toBeVisible();
      await act(() => vi.advanceTimersByTimeAsync(3000));
      expect(dialog().getByText(/项目彻底删除已完成/)).toBeVisible();
      expect(screen.queryByText(item.name)).not.toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(6000));
      expect(getProjectDeletionStatus).toHaveBeenCalledTimes(2);
      expect(purgeProject).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it("updates a resumed task on the list without reopening the dialog or polling after completion", async () => {
    const job = { ...receipt, projectId: item.id, database: "pending", objects: "pending", phase: "checking" };
    const listProjectDeletions = vi.fn().mockResolvedValueOnce([job]).mockResolvedValue([{ ...receipt, projectId: item.id }]);
    vi.useFakeTimers();
    try {
      await act(async () => { setup("/parameter-admin/projects", undefined, undefined, { listProjectDeletions }); });
      const table = screen.getByRole("table", { name: "项目清理记录" });
      expect(table).toHaveTextContent("核对删除范围");
      await act(() => vi.advanceTimersByTimeAsync(3000));
      expect(table).toHaveTextContent("清理完成");
      expect(screen.queryByText(item.name)).not.toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(6000));
      expect(listProjectDeletions).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it("keeps a completed deletion out of an older list response while retaining new projects", async () => {
    const job = { ...receipt, projectId: item.id, database: "pending", objects: "pending", phase: "checking" };
    const listProjectDeletions = vi.fn().mockResolvedValueOnce([job]).mockResolvedValue([{ ...receipt, projectId: item.id }]);
    let finish!: (rows: Array<typeof item>) => void;
    const pending = new Promise<Array<typeof item>>((resolve) => { finish = resolve; });
    const listProjects = vi.fn().mockResolvedValueOnce([item]).mockReturnValueOnce(pending);
    vi.spyOn(adminClient, "createParameterAdminClient").mockReturnValue({
      listProjects, listProjectDeletions
    } as unknown as adminClient.ParameterAdminClient);
    const props = {
      parameterTopologyRepository: createTestParameterTopologyRepository(),
      parameterModuleRegistryRepository: createMockParameterModuleRegistryRepository(),
      onNavigate: vi.fn(), state: initialState, dispatch: vi.fn()
    };
    const page = (revision: number) => <ParameterAdminNextPage {...props} area="projects" pathname="/parameter-admin/projects"
      search="" runtimeMode="api" projectCreationRevision={revision} />;
    vi.useFakeTimers();
    try {
      const view = render(page(0));
      await act(async () => { await Promise.resolve(); });
      expect(screen.getByText(item.name)).toBeVisible();
      view.rerender(page(1));
      expect(listProjects).toHaveBeenCalledTimes(2);
      await act(() => vi.advanceTimersByTimeAsync(3000));
      expect(listProjectDeletions).toHaveBeenCalledTimes(2);
      await act(async () => {
        finish([item, { ...item, id: "nova", name: "Nova", code: "NOVA" }]);
        await pending;
      });
      expect(screen.getByText("Nova")).toBeVisible();
      expect(screen.queryByText(item.name)).not.toBeInTheDocument();
      expect(screen.getByRole("table", { name: "项目清理记录" })).toHaveTextContent("清理完成");
      await act(() => vi.advanceTimersByTimeAsync(6000));
      expect(listProjectDeletions).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it("uses a newer receipt when a project disappears between the two initial reads", async () => {
    setup("/parameter-admin/projects", undefined, undefined, {
      listProjectDeletions: vi.fn().mockResolvedValue([{ ...receipt, projectId: item.id }])
    });
    expect(await screen.findByRole("table", { name: "项目清理记录" })).toHaveTextContent("清理完成");
    expect(screen.queryByText(item.name)).not.toBeInTheDocument();
  });

  it("paginates cleanup receipts and opens a completed record with a concise action", async () => {
    const records = Array.from({ length: 11 }, (_, index) => ({ ...receipt, projectId: `${receipt.projectId}-${index}` }));
    const previewProjectDeletion = vi.fn();
    setup("/parameter-admin/projects", undefined, undefined, {
      listProjectDeletions: vi.fn().mockResolvedValue(records), previewProjectDeletion
    });
    const table = await screen.findByRole("table", { name: "项目清理记录" });
    expect(within(table).getAllByRole("button", { name: "查看详情" })).toHaveLength(10);
    expect(within(table).queryByText(records[10]!.projectId)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "下一页" }));
    expect(within(table).getByText(records[10]!.projectId)).toBeVisible();
    await userEvent.click(within(table).getByRole("button", { name: "查看详情" }));
    expect(screen.getByRole("dialog", { name: "项目清理状态" })).toHaveTextContent(records[10]!.projectId);
    expect(previewProjectDeletion).not.toHaveBeenCalled();
  });

  it.each(["configuration", "review-roles"])("keeps cleanup records outside the %s subpage", async (view) => {
    const listProjectDeletions = vi.fn().mockResolvedValue([receipt]);
    setup(`/parameter-admin/projects/aurora/${view}`, undefined, undefined, {
      listProjectDeletions
    });
    await screen.findByText(view === "configuration" ? "配置内容已加载" : `正在进入 ${item.name} 的项目权限…`);
    await waitFor(() => expect(listProjectDeletions).toHaveBeenCalled());
    expect(screen.queryByRole("region", { name: "项目清理记录" })).not.toBeInTheDocument();
    expect(screen.queryByText(receipt.projectId)).not.toBeInTheDocument();
  });

  it("retries a failed cleanup read from the project list", async () => {
    const listProjectDeletions = vi.fn().mockRejectedValueOnce(new Error("Unavailable")).mockResolvedValueOnce([receipt]);
    setup("/parameter-admin/projects", undefined, undefined, { listProjectDeletions });
    const region = await screen.findByRole("region", { name: "项目清理记录" });
    await userEvent.click(within(region).getByRole("button", { name: "重试清理记录" }));
    expect(await within(region).findByText(receipt.projectId)).toBeVisible();
    expect(within(region).queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([["initialized", "归档", "确认归档", "archived"], ["archived", "恢复项目", "恢复项目", "initialized"]])("confirms %s project lifecycle changes through the existing status API", async (status, label, confirmLabel, nextStatus) => {
    const updateProject = vi.fn().mockResolvedValue({ ...item, status: nextStatus });
    setup(`/parameter-admin/projects${status === "archived" ? "?status=archived" : ""}`, vi.fn().mockResolvedValue([{ ...item, status }]), updateProject);
    await screen.findByText(item.name);
    await userEvent.click(screen.getByRole("button", { name: `${item.name}操作：更多` }));
    await userEvent.click(screen.getByRole("menuitem", { name: `${label} ${item.name}` }));
    expect(updateProject).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toHaveTextContent("规范历史");
    fireEvent.click(screen.getByRole("button", { name: confirmLabel }));
    await waitFor(() => expect(updateProject).toHaveBeenCalledWith(item.id, { status: nextStatus }));
  });
  it("stops follow-up reads when the user changes during an archive write", async () => {
    let finish!: (value: typeof item) => void;
    const pending = new Promise<typeof item>((resolve) => { finish = resolve; });
    const updateProject = vi.fn().mockReturnValue(pending);
    const listProjects = vi.fn().mockResolvedValueOnce([item]).mockResolvedValue([]);
    vi.spyOn(adminClient, "createParameterAdminClient").mockReturnValue({
      listProjects, updateProject
    } as unknown as adminClient.ParameterAdminClient);
    const props = {
      parameterTopologyRepository: createTestParameterTopologyRepository(),
      parameterModuleRegistryRepository: createMockParameterModuleRegistryRepository(),
      onNavigate: vi.fn(), dispatch: vi.fn()
    };
    const page = (currentUserId: string) => <ParameterAdminNextPage {...props} area="projects" pathname="/parameter-admin/projects"
      search="" runtimeMode="api" state={{ ...initialState, currentUserId }} />;
    const view = render(page(initialState.currentUserId));
    await userEvent.click(await screen.findByRole("button", { name: `${item.name}操作：更多` }));
    await userEvent.click(screen.getByRole("menuitem", { name: `归档 ${item.name}` }));
    fireEvent.click(screen.getByRole("button", { name: "确认归档" }));
    await waitFor(() => expect(updateProject).toHaveBeenCalledOnce());
    view.rerender(page("another-user"));
    await waitFor(() => expect(listProjects).toHaveBeenCalledTimes(2));
    await act(async () => { finish({ ...item, status: "archived" }); await pending; });
    expect(listProjects).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(item.name)).not.toBeInTheDocument();
  });

  it("offers a retry on API failure without falsely reporting a missing project", async () => {
    const listProjects = vi.fn().mockRejectedValueOnce(new Error("Connection unavailable")).mockResolvedValueOnce([item]);
    setup("/parameter-admin/projects/aurora/configuration", listProjects);
    await screen.findByText("项目列表加载失败，请稍后重试。");
    expect(screen.queryByRole("heading", { name: "找不到这个项目" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重试项目列表" }));
    await screen.findByText("配置内容已加载");
    expect(listProjects).toHaveBeenCalledTimes(2);
  });

  it("carries the filtered list URL into project navigation", async () => {
    const returnTo = "/parameter-admin/projects?q=Aurora&sort=updated-desc&page=2";
    const { onNavigate } = setup(returnTo);
    await screen.findByText(item.name);
    await userEvent.click(screen.getByRole("button", { name: `配置工作台 ${item.name}` }));
    expect(onNavigate).toHaveBeenCalledWith(`/parameter-admin/projects/aurora/configuration?returnTo=${encodeURIComponent(returnTo)}`);
  });

  it("opens definition revision adoption for the selected project and organization", async () => {
    const { onNavigate } = setup("/parameter-admin/projects?organizationId=org-cmm", undefined, undefined, {},
      [{ roleId: "admin", projectId: null }]);
    await userEvent.click(await screen.findByRole("button", { name: `${item.name}操作：更多` }));
    await userEvent.click(screen.getByRole("menuitem", { name: `采用定义修订 ${item.name}` }));
    expect(onNavigate).toHaveBeenCalledWith("/parameter-admin/projects/aurora/definition-revisions?organizationId=org-cmm");
  });

  it("rejects direct adoption navigation for a project-scoped role", async () => {
    setup("/parameter-admin/projects/aurora/definition-revisions", undefined, undefined, {},
      [{ roleId: "admin", projectId: "aurora" }]);
    expect(await screen.findByText("采用定义修订需要使用管理员账号进入项目后台。")).toBeVisible();
    expect(screen.queryByRole("button", { name: "刷新预览" })).not.toBeInTheDocument();
  });

  it("shows the project name in review roles and returns to the originating list", async () => {
    const returnTo = "/parameter-admin/projects?q=Aurora&page=2";
    const { onNavigate } = setup(`/parameter-admin/projects/aurora/review-roles?returnTo=${encodeURIComponent(returnTo)}`);
    await screen.findByText(`正在进入 ${item.name} 的项目权限…`);
    expect(onNavigate).toHaveBeenCalledWith(
      `/organization/projects?projectId=aurora&tab=review&returnTo=${encodeURIComponent(returnTo)}`, { replace: true });
  });

  it("shows the platform path on a direct project review link", async () => {
    setup("/parameter-admin/projects/aurora/review-roles", vi.fn().mockResolvedValue([{ ...item, platformNames: ["nanchang"] }]));
    expect(await screen.findByText(`正在进入 nanchang / ${item.name} 的项目权限…`)).toBeVisible();
  });

  it("returns from review configuration to the exact participation project in the operating organization", async () => {
    const { onNavigate } = setup("/parameter-admin/projects/aurora/review-roles?organizationId=target&from=project-participation");
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith("/organization/projects?projectId=aurora&tab=review&organizationId=target", { replace: true }));
  });

  it("opens the unified project permissions roster with scoped return filters", async () => {
    const { onNavigate } = setup("/parameter-admin/projects?q=Aurora&organizationId=target");
    await userEvent.click(await screen.findByRole("button", { name: `${item.name}操作：更多` }));
    expect(screen.queryByRole("menuitem", { name: /审核角色/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("menuitem", { name: `项目权限 ${item.name}` }));
    expect(onNavigate).toHaveBeenCalledWith("/organization/projects?projectId=aurora&organizationId=target&returnTo=%2Fparameter-admin%2Fprojects%3Fq%3DAurora");
  });
});
