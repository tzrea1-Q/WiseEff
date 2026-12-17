import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { createAuthClient } from "@/infrastructure/http/authClient";
import { createPlatformOrganizationsClient, type OrganizationErasure, type PlatformOrganization } from "@/infrastructure/http/platformOrganizationsClient";
import { OrganizationProjectsPanel, type ProjectMembershipClient } from "./OrganizationProjectsPanel";
import { OrganizationProjectBulkGrants } from "./OrganizationProjectBulkGrants";
import { OrganizationAssetHandoverPanel } from "./OrganizationAssetHandoverPanel";
import { OrganizationProjectHandoverPanel } from "./OrganizationProjectHandoverPanel";
import { PlatformOrganizationsPage } from "./PlatformOrganizationsPage";
import { OrganizationAdministratorControls } from "./OrganizationAdministratorControls";
import { OrganizationErasureDialog } from "./OrganizationErasureDialog";
import { ExperienceRegistrationSettings } from "./ExperienceRegistrationSettings";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const organization: PlatformOrganization = { id: "target", name: "目标组织", status: "active", createdAt: "2026-10-01T00:00:00Z", administrators: [{ id: "admin", name: "管理员", isActive: true, canLogin: true }] };
const authentication = { provider: "local" as const, selfRegisterEnabled: false, hasLocalAdmin: true, evaluationOrganizationName: null };
const person = { id: "alice", name: "Alice", title: "工程师", roleId: "software-user" as const, roles: [], isActive: true, createdAt: "2026-10-01", lastActive: "never" };
const noPermissions = { editAll: false, hardwareReview: false, software: "none" as const };
const editor = { userId: "alice", name: "Alice", username: "alice", title: "工程师", isActive: true };
function projectClient(): ProjectMembershipClient {
  return { listProjectCandidates: vi.fn().mockResolvedValue([{ id: "alpha", name: "Alpha" }, { id: "beta", name: "Beta" }]), getProjectMembers: vi.fn().mockResolvedValue({ projectId: "beta", members: [] }),
    getProjectWorkflowRoleBindings: vi.fn().mockResolvedValue({ bindings: [] }), updateProjectWorkflowRoleBindings: vi.fn(),
    listUsers: vi.fn().mockResolvedValue([person]), listTeams: vi.fn().mockResolvedValue([]), updateProjectMember: vi.fn().mockResolvedValue({
      projectId: "beta", members: [{ ...editor, roles: ["parameter-editor"] }], workflowRoles: []
    }) };
}

it("restores the URL project, preserves the organization and supports browser history changes", async () => {
  const client = projectClient(), onNavigate = vi.fn();
  const view = render(<OrganizationProjectsPanel client={client} search="?organizationId=target&projectId=beta&keep=yes" organizationId="target" onNavigate={onNavigate} />);
  await waitFor(() => expect(client.getProjectMembers).toHaveBeenLastCalledWith("beta"));
  expect(client.getProjectMembers).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("combobox", { name: "选择项目" })).toHaveTextContent("Beta");
  expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("combobox", { name: "选择项目" }));
  await userEvent.click(screen.getByRole("option", { name: "Alpha" }));
  expect(onNavigate).toHaveBeenCalledWith("/organization/projects?organizationId=target&projectId=alpha&keep=yes");
  view.rerender(<OrganizationProjectsPanel client={client} search="?organizationId=target&projectId=beta" organizationId="target" onNavigate={onNavigate} />);
  await waitFor(() => expect(client.getProjectMembers).toHaveBeenLastCalledWith("beta"));
  expect(screen.getByRole("combobox", { name: "选择项目" })).toHaveTextContent("Beta");
});

it("filters project participation by platform without changing the active project until a leaf is chosen", async () => {
  const client = projectClient(), onNavigate = vi.fn();
  vi.mocked(client.listProjectCandidates).mockResolvedValue([
    { id: "alpha", name: "Alpha", platformNames: ["芯片甲"] },
    { id: "beta", name: "Beta", platformNames: ["芯片乙"] }
  ]);
  render(<OrganizationProjectsPanel client={client} search="?projectId=alpha" onNavigate={onNavigate} />);
  const trigger = await screen.findByRole("combobox", { name: "选择项目" });
  await userEvent.click(trigger);
  await userEvent.type(screen.getByRole("searchbox", { name: "搜索选择项目" }), "芯片乙");
  expect(trigger).toHaveTextContent("芯片甲 / Alpha");
  expect(screen.queryByRole("option", { name: "Alpha" })).not.toBeInTheDocument();
  expect(onNavigate).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("option", { name: "Beta" }));
  expect(onNavigate).toHaveBeenCalledWith("/organization/projects?projectId=beta");
  expect(client.getProjectMembers).toHaveBeenLastCalledWith("beta");
});

it("shows the project, participant label and fixed creation action before a draft exists", async () => {
  const client = projectClient();
  render(<OrganizationProjectsPanel client={client} search="?projectId=beta" />);
  await userEvent.click(await screen.findByRole("button", { name: "添加参与者" }));
  const dialog = screen.getByRole("dialog", { name: "项目权限配置" });
  expect(within(dialog).getByText("项目：Beta")).toBeInTheDocument();
  expect(within(dialog).getByText("参与成员")).toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: "保存" })).toBeDisabled();
  expect(within(dialog).queryByRole("button", { name: "移除项目编辑角色" })).not.toBeInTheDocument();
  await waitFor(() => expect(within(dialog).getByRole("combobox", { name: "选择参与成员" })).toBeEnabled());
  await userEvent.click(within(dialog).getByRole("combobox", { name: "选择参与成员" }));
  await userEvent.click(screen.getByRole("option", { name: "Alice" }));
  expect(within(dialog).getAllByRole("radiogroup")).toHaveLength(3);
  expect(within(dialog).getAllByRole("radio", { name: "无", checked: true })).toHaveLength(3);
  expect(within(dialog).queryByRole("checkbox")).not.toBeInTheDocument();
  await userEvent.click(within(dialog).getByRole("radio", { name: "全部参数" }));
  await userEvent.click(within(dialog).getByRole("button", { name: "保存" }));
  await waitFor(() => expect(client.updateProjectMember).toHaveBeenCalledWith("beta", "alice", {
    permissions: { ...noPermissions, editAll: true }, expectedPermissions: noPermissions
  }));
});

it("shows project participation without write controls in read-only mode", async () => {
  const client = projectClient();
  render(<OrganizationProjectsPanel client={client} onNavigate={vi.fn()} readOnly />);
  await screen.findByText("暂无项目参与者");
  expect(screen.queryByRole("button", { name: "添加参与者" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "批量授予项目权限" })).not.toBeInTheDocument();
  expect(screen.queryByRole("tab", { name: "审核与合入" })).not.toBeInTheDocument();
});

it("keeps editing available and distinguishes an unread review roster from an unassigned duty", async () => {
  const client = projectClient();
  vi.mocked(client.getProjectMembers).mockResolvedValue({ projectId: "alpha", members: [{
    userId: "alice", name: "Alice", username: "alice", title: "工程师", isActive: true, roles: ["software-committer"]
  }] });
  vi.mocked(client.getProjectWorkflowRoleBindings).mockRejectedValueOnce(new Error("暂时无法读取审核职责"));
  render(<OrganizationProjectsPanel client={client} />);
  const row = await screen.findByRole("row", { name: /Alice/ });
  expect(within(row).getByText("全部参数")).toBeVisible();
  expect(within(row).getAllByText("暂不可用")).toHaveLength(2);
  expect(within(row).getByRole("button", { name: "配置 Alice 的项目权限" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "批量授予项目权限" })).toBeDisabled();
  await userEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "重试" }));
  expect(await within(row).findAllByText("无")).toHaveLength(2);
  expect(client.getProjectMembers).toHaveBeenCalledTimes(1);
});

it("does not send assumed workflow grants when only the editing roster is available", async () => {
  const client = projectClient();
  vi.mocked(client.getProjectWorkflowRoleBindings).mockRejectedValueOnce(new Error("暂时无法读取审核职责"));
  render(<OrganizationProjectsPanel client={client} search="?projectId=beta" />);
  await userEvent.click(await screen.findByRole("button", { name: "添加参与者" }));
  const dialog = screen.getByRole("dialog", { name: "项目权限配置" });
  await userEvent.click(within(dialog).getByRole("combobox", { name: "选择参与成员" }));
  await userEvent.click(screen.getByRole("option", { name: "Alice" }));
  for (const name of ["硬件审核权限", "软件权限"]) {
    const group = within(dialog).getByRole("radiogroup", { name });
    expect(within(group).queryByRole("radio", { checked: true })).not.toBeInTheDocument();
    within(group).getAllByRole("radio").forEach(radio => expect(radio).toBeDisabled());
  }
  await userEvent.click(within(dialog).getByRole("radio", { name: "全部参数" }));
  await userEvent.click(within(dialog).getByRole("button", { name: "保存" }));
  expect(client.updateProjectMember).toHaveBeenCalledWith("beta", "alice", { roles: ["parameter-editor"], expectedRoles: [] });
  expect(client.updateProjectWorkflowRoleBindings).not.toHaveBeenCalled();
});

it("includes reviewers without edit grants and grants editing without changing review duties", async () => {
  const client = projectClient();
  vi.mocked(client.updateProjectMember).mockResolvedValue({ projectId: "beta", members: [{ ...editor, roles: ["parameter-editor"] }],
    workflowRoles: ["software-committer", "software-user"] });
  vi.mocked(client.getProjectWorkflowRoleBindings).mockResolvedValue({
    projectId: "beta", ready: false, missingRoles: ["hardware-committer"],
    bindings: [{ ...editor, email: null, roles: ["software-user", "software-committer"] }]
  });
  render(<OrganizationProjectsPanel client={client} search="?projectId=beta" onNavigate={vi.fn()} />);
  const row = await screen.findByRole("row", { name: /Alice/ });
  expect(within(row).getAllByText("无")).toHaveLength(2);
  expect(within(row).getByText("审核与合入")).toBeVisible();
  expect(screen.getByRole("article", { name: "软件合入" })).toHaveTextContent("1 人");
  await userEvent.click(within(row).getByRole("button", { name: "配置 Alice 的项目权限" }));
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByText("Alice")).toBeVisible();
  expect(client.listUsers).not.toHaveBeenCalled();
  expect(within(dialog).queryByRole("button", { name: "移除项目编辑角色" })).not.toBeInTheDocument();
  expect(within(dialog).getByRole("radio", { name: "审核与合入" })).toBeChecked();
  expect(within(dialog).getByRole("radio", { name: "仅合入" })).not.toBeChecked();
  await userEvent.click(within(dialog).getByRole("radio", { name: "全部参数" }));
  await userEvent.click(within(dialog).getByRole("button", { name: "保存" }));
  expect(client.updateProjectMember).toHaveBeenCalledWith("beta", "alice", {
    permissions: { ...noPermissions, editAll: true, software: "review" }, expectedPermissions: { ...noPermissions, software: "review" }
  });
  expect(client.updateProjectWorkflowRoleBindings).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.getByRole("row", { name: /Alice/ })).toHaveTextContent("全部参数");
  expect(screen.getByRole("row", { name: /Alice/ })).toHaveTextContent("审核与合入");
});

it("rechecks both sources on conflict and requires a fresh choice before saving", async () => {
  const client = projectClient();
  vi.mocked(client.getProjectMembers).mockResolvedValueOnce({ projectId: "beta", members: [{ ...editor, roles: ["hardware-user"] }] });
  vi.mocked(client.getProjectWorkflowRoleBindings)
    .mockResolvedValueOnce({ projectId: "beta", ready: false, missingRoles: ["hardware-committer"], bindings: [
      { ...editor, email: null, roles: ["software-committer"] }
    ] })
    .mockResolvedValueOnce({ projectId: "beta", ready: false, missingRoles: ["software-committer"], bindings: [
      { ...editor, email: null, roles: ["hardware-committer"] }
    ] });
  vi.mocked(client.updateProjectMember).mockRejectedValueOnce({ code: "CONFLICT" });
  render(<OrganizationProjectsPanel client={client} search="?projectId=beta" />);
  await userEvent.click(await screen.findByRole("button", { name: "配置 Alice 的项目权限" }));
  const dialog = screen.getByRole("dialog", { name: "项目权限配置" });
  await userEvent.click(within(dialog).getByRole("radio", { name: "仅合入" }));
  expect(within(dialog).getByRole("radio", { name: "审核与合入" })).not.toBeChecked();
  await userEvent.click(within(dialog).getByRole("button", { name: "保存" }));
  expect(screen.getByRole("dialog", { name: "确认更新项目权限" })).toHaveTextContent("移除最后一名软件审核人");
  await userEvent.click(screen.getByRole("button", { name: "确认保存" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("你原计划设为「编辑全部参数、软件合入」");
  expect(client.getProjectMembers).toHaveBeenCalledTimes(2);
  expect(client.getProjectWorkflowRoleBindings).toHaveBeenCalledTimes(2);
  expect(within(dialog).getByRole("radio", { name: "有" })).toBeChecked();
  expect(within(dialog).getByRole("radio", { name: "全部参数" })).not.toBeChecked();
  expect(within(dialog).getByRole("radio", { name: "仅合入" })).not.toBeChecked();
  expect(within(dialog).getByRole("button", { name: "保存" })).toBeDisabled();
});

it("only allows revoking existing grants from an inactive account", async () => {
  const client = projectClient();
  vi.mocked(client.getProjectWorkflowRoleBindings).mockResolvedValue({
    projectId: "beta", ready: false, missingRoles: ["hardware-committer","software-committer","software-user"],
    bindings: [{ ...editor, isActive: false, email: null, roles: ["software-user"] }]
  });
  render(<OrganizationProjectsPanel client={client} search="?projectId=beta" />);
  await userEvent.click(await screen.findByRole("button", { name: "配置 Alice 的项目权限" }));
  const dialog = screen.getByRole("dialog", { name: "项目权限配置" });
  for (const name of ["有", "全部参数", "审核与合入"]) {
    expect(within(dialog).getByRole("radio", { name })).toBeDisabled();
  }
  expect(within(dialog).getByRole("radio", { name: "仅合入" })).toBeChecked();
  const software = within(dialog).getByRole("radiogroup", { name: "软件权限" });
  await userEvent.click(within(software).getByRole("radio", { name: "无" }));
  expect(within(dialog).getByRole("button", { name: "保存" })).toBeEnabled();
});

it("keeps a scoped review deep link on the requested project and sanitizes the return path", async () => {
  const client = projectClient(), onNavigate = vi.fn();
  const search = "?projectId=beta&tab=review&returnTo=" + encodeURIComponent("/parameter-admin/projects?q=test&page=2&organizationId=other");
  render(<OrganizationProjectsPanel client={client} search={search} organizationId="target" onNavigate={onNavigate} />);
  expect(await screen.findByRole("group", { name: "审核与合入" })).toBeVisible();
  expect(client.getProjectWorkflowRoleBindings).toHaveBeenCalledWith("beta");
  expect(client.getProjectMembers).toHaveBeenCalledWith("beta");
  await userEvent.click(screen.getByRole("button", { name: "返回项目列表" }));
  expect(onNavigate).toHaveBeenCalledWith("/parameter-admin/projects?q=test&page=2&organizationId=target");
});

it("does not substitute another project for an unavailable target or enable a suspended review form", async () => {
  const client = projectClient(), onNavigate = vi.fn();
  const view = render(<OrganizationProjectsPanel client={client} search="?projectId=missing&tab=review" onNavigate={onNavigate} />);
  expect(await screen.findByText("项目不可用")).toBeVisible();
  expect(client.getProjectMembers).not.toHaveBeenCalled();
  expect(client.getProjectWorkflowRoleBindings).not.toHaveBeenCalled();
  view.rerender(<OrganizationProjectsPanel client={client} search="?projectId=beta&tab=review" onNavigate={onNavigate} readOnly />);
  await screen.findByText("暂无项目参与者");
  expect(screen.queryByRole("form", { name: "项目审核角色设置" })).not.toBeInTheDocument();
  expect(client.listUsers).not.toHaveBeenCalled();
});

it("fills a review gap and retries an atomic update without exposing a partial grant", async () => {
  const client = projectClient();
  vi.mocked(client.updateProjectMember).mockRejectedValueOnce(new Error("暂时无法保存"))
    .mockResolvedValue({ projectId: "beta", members: [{ ...editor, roles: ["parameter-editor"] }], workflowRoles: ["software-committer"] });
  render(<OrganizationProjectsPanel client={client} search="?projectId=beta" />);
  await userEvent.click(await screen.findByRole("button", { name: "指定软件审核人" }));
  const dialog = screen.getByRole("dialog", { name: "项目权限配置" });
  await userEvent.click(within(dialog).getByRole("combobox", { name: "选择参与成员" }));
  await userEvent.click(screen.getByRole("option", { name: "Alice" }));
  expect(within(dialog).getByRole("radio", { name: "审核与合入" })).toBeChecked();
  const editRadio = within(dialog).getByRole("radio", { name: "全部参数" });
  expect(editRadio).not.toBeChecked();
  await userEvent.click(editRadio);
  for (const attempt of [1, 2]) {
    await userEvent.click(within(dialog).getByRole("button", { name: "保存" }));
    await userEvent.click(screen.getByRole("button", { name: "确认保存" }));
    expect(client.updateProjectMember).toHaveBeenCalledTimes(attempt);
    expect(client.updateProjectWorkflowRoleBindings).not.toHaveBeenCalled();
    if (attempt === 1) {
      expect(await within(dialog).findByRole("alert")).toHaveTextContent("Alice 的权限未保存");
      expect(editRadio).toBeChecked();
      expect(screen.queryByRole("row", { name: /Alice/ })).not.toBeInTheDocument();
    }
  }
  expect(client.updateProjectMember).toHaveBeenCalledWith("beta", "alice", {
    permissions: { ...noPermissions, editAll: true, software: "review" }, expectedPermissions: noPermissions
  });
  expect(await screen.findByRole("row", { name: /Alice/ })).toHaveTextContent("审核与合入");
  for (const name of ["软件审核", "软件合入"]) expect(screen.getByRole("article", { name })).toHaveTextContent("Alice");
});

it("requires confirmation for another person's pending edit and lets the operator undo it", async () => {
  const client = projectClient();
  vi.mocked(client.listUsers).mockResolvedValue([person, { ...person, id: "bob", name: "Bob" }]);
  render(<OrganizationProjectsPanel client={client} search="?projectId=beta" />);
  await screen.findByText("暂无项目参与者");
  await userEvent.click(screen.getByRole("button", { name: "添加参与者" }));
  const dialog = screen.getByRole("dialog");
  for (const name of ["Alice", "Bob"]) {
    await userEvent.click(within(dialog).getByRole("combobox", { name: "选择参与成员" }));
    await userEvent.click(screen.getByRole("option", { name }));
    if (name === "Alice") await userEvent.click(within(dialog).getByRole("radio", { name: "全部参数" }));
  }
  expect(within(dialog).getByRole("radio", { name: "全部参数" })).not.toBeChecked();
  await userEvent.click(within(dialog).getByRole("button", { name: "保存" }));
  expect(screen.getByRole("dialog", { name: "确认更新项目权限" })).toHaveTextContent("Alice");
  expect(client.updateProjectMember).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "返回修改" }));
  await userEvent.click(within(dialog).getByRole("button", { name: "Alice" }));
  await userEvent.click(within(dialog).getByRole("button", { name: "撤销当前成员修改" }));
  expect(within(dialog).getByRole("button", { name: "保存" })).toBeDisabled();
});

it("allows direct member selection when no teams exist", async () => {
  const client = projectClient();
  render(<OrganizationProjectBulkGrants client={client} projectId="beta" projectName="Beta" onUpdated={vi.fn()} onDuties={vi.fn()} onClose={vi.fn()} />);
  await screen.findByRole("combobox", { name: "选择来源团队" });
  await userEvent.click(screen.getByRole("button", { name: "选择实际授权成员" }));
  expect(screen.getByRole("checkbox", { name: /Alice/ })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("checkbox", { name: /Alice/ }));
  await userEvent.keyboard("{Escape}");
  await userEvent.click(screen.getByRole("radio", { name: "全部参数" }));
  expect(screen.getByRole("button", { name: "预览授权" })).toBeEnabled();
});

it("keeps feedback work available when the knowledge handover service fails", async () => {
  let failKnowledge = true;
  const fetcher = vi.fn<typeof fetch>(async input => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path.includes("knowledge/handovers") && failKnowledge) return new Response(JSON.stringify({ error: { code: "INTERNAL_ERROR", message: "知识清单暂不可用" } }), { status: 503 });
    return new Response(JSON.stringify(path.includes("product-feedback/handovers") ? { items: [{ id: "feedback", kind: "feedback-draft", title: "待交接反馈", responsibleUserId: null, responsibleUserName: null, pending: true }], candidates: [] } : { items: [], candidates: [] }));
  });
  vi.stubGlobal("fetch", fetcher);
  render(<OrganizationAssetHandoverPanel enabled currentUserId="admin" onNavigate={vi.fn()} />);
  expect(await screen.findByText("知识清单暂不可用")).toBeInTheDocument();
  expect(await screen.findByRole("table", { name: "反馈业务交接" })).toHaveTextContent("待交接反馈");
  failKnowledge = false;
  await userEvent.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(screen.queryByText("知识清单暂不可用")).not.toBeInTheDocument());
  expect(fetcher.mock.calls.filter(([url]) => String(url).includes("product-feedback/handovers"))).toHaveLength(1);
});

it("combines all three empty handover groups into a single empty state", async () => {
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => new Response(JSON.stringify({ items: [], candidates: [] }))));
  render(<OrganizationAssetHandoverPanel enabled currentUserId="admin" onNavigate={vi.fn()} />);
  expect(await screen.findByText("暂无待交接事项")).toBeInTheDocument();
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
  expect(screen.getByText("交接规则").closest("details")).not.toHaveAttribute("open");
});

it("identifies same-page feedback in the assignment dialog and saves only changed responsibility", async () => {
  const first = { id: "feedback-1", kind: "feedback-work", title: "知识库", summary: "搜索结果缺失", responsibleUserId: null, responsibleUserName: null, pending: true };
  const second = { ...first, id: "feedback-2", summary: "目录无法展开" };
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (init?.method === "PATCH") return new Response(null, { status: 204 });
    return new Response(JSON.stringify(path.endsWith("product-feedback/handovers")
      ? { items: [first, second], candidates: [{ id: "admin", name: "管理员", canTriage: true }] }
      : { items: [], candidates: [] }));
  });
  vi.stubGlobal("fetch", fetcher);
  render(<OrganizationAssetHandoverPanel enabled organizationId="target" currentUserId="admin" onNavigate={vi.fn()} />);
  const table = await screen.findByRole("table", { name: "反馈业务交接" });
  expect(table).toHaveTextContent(first.summary);
  expect(table).toHaveTextContent(second.summary);
  await userEvent.click(within(table).getByRole("button", { name: "反馈编号：feedback-2：更多" }));
  await userEvent.click(screen.getByRole("menuitem", { name: "指定接任者" }));
  const dialog = screen.getByRole("dialog", { name: "指定接任者" });
  expect(dialog).toHaveAccessibleDescription(/知识库.*目录无法展开.*feedback-2/);
  const save = within(dialog).getByRole("button", { name: "保存交接" });
  expect(save).toBeDisabled();
  await userEvent.click(within(dialog).getByRole("combobox", { name: "接任者" }));
  await userEvent.click(screen.getByRole("option", { name: "管理员" }));
  expect(save).toBeEnabled();
  await userEvent.click(save);
  await waitFor(() => expect(dialog).not.toBeInTheDocument());
  const patches = fetcher.mock.calls.filter(([, init]) => init?.method === "PATCH");
  expect(patches).toHaveLength(1);
  expect(String(patches[0][0])).toContain("/product-feedback/handovers/feedback-2");
  expect(JSON.parse(String(patches[0][1]?.body))).toEqual({ responsibleUserId: "admin", expectedResponsibleUserId: null });
});

it("offers a single assignment action for a non-draft project handover", async () => {
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => new Response(JSON.stringify({ items: [{ id: "review", kind: "hardware-review", projectId: "beta", projectName: "Beta", title: "审核任务", responsibleUserId: null, responsibleUserName: null, pending: true, version: "1", historicalAttribution: { actors: {} }, candidates: [] }] }))));
  render(<OrganizationProjectHandoverPanel currentUserId="admin" pendingOnly onNavigate={vi.fn()} refreshSignal={0} />);
  await screen.findByRole("button", { name: "指派处理人" });
  await userEvent.click(screen.getByRole("button", { name: "审核任务：更多" }));
  expect(screen.queryByRole("menuitem", { name: "指定接任者" })).not.toBeInTheDocument();
  expect(screen.getByRole("menuitem", { name: "打开项目业务" })).toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await userEvent.click(screen.getByRole("button", { name: "指派处理人" }));
  expect(screen.getByRole("button", { name: "保存项目交接" })).toBeDisabled();
});

it("keeps creation pending until the write settles and clears credentials on cancel", async () => {
  let fail!: (error: Error) => void;
  const request = new Promise<PlatformOrganization>((_, reject) => { fail = reject; });
  const client = { ...createPlatformOrganizationsClient(), list: vi.fn().mockResolvedValue([organization]), create: vi.fn().mockReturnValue(request) };
  const authClient = { ...createAuthClient(), getLocalAuthConfig: vi.fn().mockResolvedValue(authentication) };
  const user = userEvent.setup();
  render(<PlatformOrganizationsPage client={client} authClient={authClient} onNavigate={vi.fn()} />);
  await screen.findByRole("table", { name: "平台组织目录" });
  const create = screen.getByRole("button", { name: "创建组织" });
  expect(create).toHaveAttribute("data-primary-action", "true");
  await user.click(create);
  const form = screen.getByRole("form", { name: "创建组织" });
  const fields = within(form);
  for (const [label, value] of [["组织名称", " 新组织 "], ["初始管理员姓名", " 新成员 "], ["管理员用户名", "demo"], ["管理员初始密码", "sample-value"]]) {
    fireEvent.change(fields.getByLabelText(label), { target: { value } });
  }
  fields.getByRole("button", { name: "创建组织及管理员" }).focus();
  await user.keyboard("{Enter}{Escape}");
  expect(fields.getByRole("button", { name: "取消" })).toBeDisabled();
  expect(fields.getByLabelText("组织名称")).toBeDisabled();
  fireEvent.submit(form);
  expect(client.create).toHaveBeenCalledOnce();
  expect(client.create).toHaveBeenCalledWith({ name: "新组织", initialAdministrator: { name: "新成员", username: "demo", password: "sample-value" } });
  fail(new Error("保存失败"));
  await fields.findByRole("alert");
  expect(fields.getByLabelText("组织名称")).toHaveValue(" 新组织 ");
  await user.click(fields.getByRole("button", { name: "取消" }));
  expect(form).not.toBeInTheDocument();
  await user.click(create);
  expect(screen.getByLabelText("管理员初始密码")).toHaveValue("");
  expect(client.create).toHaveBeenCalledOnce();
});

it("keeps the directory and direct entry usable when authentication metadata fails", async () => {
  const client = { ...createPlatformOrganizationsClient(), list: vi.fn().mockResolvedValue([organization]) }, onNavigate = vi.fn();
  const authClient = { ...createAuthClient(), getLocalAuthConfig: vi.fn().mockRejectedValue(new Error("登录配置暂不可用")) };
  render(<PlatformOrganizationsPage client={client} authClient={authClient} onNavigate={onNavigate} />);
  expect(await screen.findByRole("table", { name: "平台组织目录" })).toHaveTextContent("目标组织");
  expect(screen.getByRole("alert")).toHaveTextContent("登录配置暂不可用");
  expect(screen.getByRole("button", { name: "创建组织" })).toBeDisabled();
  await userEvent.click(screen.getByRole("button", { name: "进入组织" }));
  expect(onNavigate).toHaveBeenCalledWith("/organization?organizationId=target");
  await userEvent.click(screen.getByRole("button", { name: "目标组织操作：更多" }));
  await userEvent.click(screen.getByRole("menuitem", { name: "查看资料" }));
  await userEvent.click(within(screen.getByRole("dialog", { name: "组织资料" })).getByRole("button", { name: "停用组织" }));
  const confirmation = screen.getByRole("dialog", { name: "停用组织" });
  expect(confirmation).toHaveAccessibleDescription(/目标组织.*target/);
});

it("keeps emergency administrator controls collapsed and names additive grants accurately", async () => {
  const client = { ...createPlatformOrganizationsClient(), getAdministratorRecovery: vi.fn().mockResolvedValue({ members: [{ id: "alice", name: "Alice", isActive: true }], usableAdministratorIds: ["admin"] }) };
  render(<OrganizationAdministratorControls organization={organization} authentication={authentication} client={client} onUpdated={vi.fn()} onPendingChange={vi.fn()} />);
  await screen.findByRole("button", { name: "增授管理员角色" });
  expect(screen.getByText("紧急停用管理员")).not.toBeVisible();
  await userEvent.click(screen.getByText("紧急操作"));
  expect(screen.getByRole("button", { name: "紧急停用管理员" })).toBeVisible();
});

it("keeps emergency disable available when login configuration cannot be read", async () => {
  const client = { ...createPlatformOrganizationsClient(), getAdministratorRecovery: vi.fn().mockResolvedValue({ members: [], usableAdministratorIds: ["admin"] }), emergencyDisableAdministrator: vi.fn().mockResolvedValue(organization) };
  render(<OrganizationAdministratorControls organization={organization} authentication={null} client={client} onUpdated={vi.fn()} onPendingChange={vi.fn()} />);
  expect(await screen.findByRole("button", { name: "增授管理员角色" })).toBeDisabled();
  await userEvent.click(screen.getByText("紧急操作"));
  await userEvent.click(screen.getByRole("button", { name: "紧急停用管理员" }));
  await userEvent.click(screen.getByRole("combobox", { name: "紧急停用的管理员" }));
  await userEvent.click(screen.getByRole("option", { name: "管理员" }));
  await userEvent.type(screen.getByRole("textbox", { name: "紧急停用原因" }), "管理员离职");
  await userEvent.click(screen.getByRole("button", { name: "确认紧急停用" }));
  await waitFor(() => expect(client.emergencyDisableAdministrator).toHaveBeenCalledWith("target", "admin", "管理员离职"));
});

it("requires the exact organization ID and keeps cancellation separate from erasure", async () => {
  const preview = { organizationId: "target", organizationName: "目标组织", status: "active" as const, generatedAt: "2026-10-23",
    stateDigest: "a".repeat(64), inventory: [], platformAccounts: [], survivingPlatformAdministrators: 1, producers: [],
    experienceRegistration: { isTarget: false, enabled: false }, storage: { exclusiveObjects: 0, sharedObjects: 0 },
    blockers: [], admissionAvailable: true, executionAvailable: true, notes: [] };
  const client = { listErasures: vi.fn(), startErasure: vi.fn(), retryErasure: vi.fn() };
  const onClose = vi.fn();
  render(<OrganizationErasureDialog client={client} preview={preview} onClose={onClose} onUpdated={vi.fn()} />);
  const input = screen.getByLabelText("输入组织编号确认");
  const confirm = screen.getByRole("button", { name: "确认彻底删除" });
  expect(confirm).toHaveAttribute("data-destructive", "true");
  fireEvent.change(input, { target: { value: "target " } });
  expect(confirm).toBeDisabled();
  fireEvent.submit(input.closest("form")!);
  fireEvent.change(input, { target: { value: "target" } });
  expect(confirm).toBeEnabled();
  await userEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(onClose).toHaveBeenCalledOnce();
  expect(client.startErasure).not.toHaveBeenCalled();
});

it("does not retry a running cleanup and keeps a failed retry beside its own record", async () => {
  const record: OrganizationErasure = { id: "running", targetOrganizationId: "running-org", actorUserId: "admin", status: "running", stage: "domains", counts: {}, domains: {}, attempts: 1, errorCode: null, createdAt: "2026-10-01", updatedAt: "2026-10-01", completedAt: null };
  const client = { listErasures: vi.fn().mockResolvedValue([record, { ...record, id: "failed", targetOrganizationId: "failed-org", status: "failed" }]), startErasure: vi.fn(), retryErasure: vi.fn().mockRejectedValue(new Error("任务尚未就绪，请刷新进度。")) };
  render(<OrganizationErasureDialog client={client} onClose={vi.fn()} onUpdated={vi.fn()} />);
  const running = await screen.findByRole("region", { name: "组织 running-org 清理" });
  expect(within(running).queryByRole("button", { name: "继续清理" })).not.toBeInTheDocument();
  const failed = screen.getByRole("region", { name: "组织 failed-org 清理" });
  await userEvent.click(within(failed).getByRole("button", { name: "继续清理" }));
  expect(await within(failed).findByRole("alert")).toHaveTextContent("任务尚未就绪，请刷新进度。");
  expect(screen.getByRole("region", { name: "组织 running-org 清理" })).toBeInTheDocument();
  expect(client.retryErasure).toHaveBeenCalledWith("failed");
});

it("saves experience registration only when changed and prevents choosing a suspended organization", async () => {
  const settings = { enabled: false, available: false, organizationId: "target", organizationName: "目标组织", source: "platform" as const };
  const client = { ...createPlatformOrganizationsClient(), list: vi.fn().mockResolvedValue([organization, { ...organization, id: "suspended", name: "停用组织", status: "suspended" }]),
    getExperienceRegistration: vi.fn().mockResolvedValue(settings), updateExperienceRegistration: vi.fn().mockImplementation(async (payload) => ({ ...settings, ...payload, available: payload.enabled })) };
  render(<ExperienceRegistrationSettings client={client} local onClose={vi.fn()} />);
  const save = await screen.findByRole("button", { name: "保存设置" });
  await waitFor(() => expect(screen.queryByText("正在加载体验注册设置")).not.toBeInTheDocument());
  expect(save).toBeDisabled();
  await userEvent.click(screen.getByRole("combobox", { name: "体验目标组织" }));
  expect(screen.getByRole("option", { name: "停用组织（不可接纳新成员）" })).toHaveAttribute("data-disabled");
  await userEvent.keyboard("{Escape}");
  await userEvent.click(screen.getByRole("checkbox", { name: "开启公开体验注册" }));
  expect(save).toBeEnabled();
  await userEvent.click(save);
  expect(await screen.findByText("体验注册设置已保存。")).toBeInTheDocument();
  expect(client.updateExperienceRegistration).toHaveBeenCalledWith({ enabled: true, organizationId: "target" });
  expect(save).toBeDisabled();
});

it("keeps the registration draft after load and save retries, including a cancelled leave", async () => {
  const settings = { enabled: false, available: false, organizationId: null, organizationName: null, source: "platform" };
  const client = { ...createPlatformOrganizationsClient(), list: vi.fn().mockResolvedValue([organization]),
    getExperienceRegistration: vi.fn().mockRejectedValueOnce(new Error("load")).mockResolvedValue(settings),
    updateExperienceRegistration: vi.fn().mockRejectedValueOnce(new Error("save")).mockResolvedValue({
      ...settings, enabled: true, available: true, organizationId: "target", organizationName: "目标组织"
    }) };
  const onClose = vi.fn();
  render(<ExperienceRegistrationSettings client={client} local onClose={onClose} />);
  await userEvent.click(await screen.findByRole("button", { name: "重试" }));
  const checkbox = await screen.findByRole("checkbox", { name: "开启公开体验注册" });
  await userEvent.click(checkbox);
  const save = screen.getByRole("button", { name: "保存设置" });
  expect(save).toBeDisabled();
  fireEvent.submit(screen.getByRole("form", { name: "公开体验注册" }));
  expect(client.updateExperienceRegistration).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("combobox", { name: "体验目标组织" }));
  await userEvent.click(screen.getByRole("option", { name: "目标组织" }));
  await userEvent.click(save);
  expect(await screen.findByRole("alert")).toHaveTextContent("体验注册设置保存失败，请重试。");
  await userEvent.keyboard("{Escape}");
  await userEvent.click(await screen.findByRole("button", { name: "继续编辑" }));
  expect(onClose).not.toHaveBeenCalled();
  expect(checkbox).toBeChecked();
  await userEvent.click(save);
  expect(await screen.findByText("体验注册设置已保存。")).toBeInTheDocument();
  expect(client.updateExperienceRegistration).toHaveBeenCalledTimes(2);
  expect(client.updateExperienceRegistration).toHaveBeenLastCalledWith({ enabled: true, organizationId: "target" });
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
});

it("keeps non-local registration settings read-only even on an implicit submit", async () => {
  const client = { ...createPlatformOrganizationsClient(), list: vi.fn().mockResolvedValue([]),
    getExperienceRegistration: vi.fn().mockResolvedValue({ enabled: false, available: false, organizationId: null, source: "platform" }),
    updateExperienceRegistration: vi.fn() };
  render(<ExperienceRegistrationSettings client={client} local={false} onClose={vi.fn()} />);
  expect(await screen.findByText(/当前认证方式不支持本地密码公开注册/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "保存设置" })).not.toBeInTheDocument();
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  fireEvent.submit(screen.getByRole("form", { name: "公开体验注册" }));
  expect(client.updateExperienceRegistration).not.toHaveBeenCalled();
});
