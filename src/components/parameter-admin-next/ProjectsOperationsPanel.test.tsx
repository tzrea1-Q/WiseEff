import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initialState } from "@/mockData";
import { ParameterAdminNextPage } from "@/ParameterAdminNextPage";
import { createTestParameterTopologyRepository } from "@/test/harness";
import { createMockParameterModuleRegistryRepository } from "@/infrastructure/mock/mockParameterModuleRegistryRepository";
import * as adminClient from "@/infrastructure/http/parameterAdminClient";

vi.mock("@/components/project-configuration-workbench/ProjectConfigurationWorkbench", () => ({
  ProjectConfigurationWorkbench: () => <p>配置内容已加载</p>
}));
vi.mock("./ProjectReviewRolesPanel", () => ({
  ProjectReviewRolesPanel: ({ projectName, backLabel = "返回项目列表", onBack }: { projectName: string; backLabel?: string; onBack: () => void }) => <>
    <h2>{projectName} 项目审核角色配置</h2><button onClick={onBack}>{backLabel}</button>
  </>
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
    await screen.findByText(view === "configuration" ? "配置内容已加载" : `${item.name} 项目审核角色配置`);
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
    await screen.findByRole("heading", { name: `${item.name} 项目审核角色配置` });
    fireEvent.click(screen.getByRole("button", { name: "返回项目列表" }));
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith(returnTo));
  });

  it("shows the platform path on a direct project review link", async () => {
    setup("/parameter-admin/projects/aurora/review-roles", vi.fn().mockResolvedValue([{ ...item, platformNames: ["nanchang"] }]));
    expect(await screen.findByRole("heading", { name: `nanchang / ${item.name} 项目审核角色配置` })).toBeVisible();
  });

  it("returns from review configuration to the exact participation project in the operating organization", async () => {
    const { onNavigate } = setup("/parameter-admin/projects/aurora/review-roles?organizationId=target&from=project-participation");
    await userEvent.click(await screen.findByRole("button", { name: "返回项目参与" }));
    expect(onNavigate).toHaveBeenCalledWith("/organization/projects?projectId=aurora&organizationId=target");
  });
});
