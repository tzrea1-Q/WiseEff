import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requestSettingsLeave } from "@/application/settingsFormNavigation";
import type { UserAccount } from "@/domain/users/types";
import type { ProjectWorkflowRoleBindingItem, ProjectWorkflowRoleBindingsDto } from "@/infrastructure/http/userGovernanceClient";
import { OrganizationProjectsPanel, type ProjectMembershipClient } from "./OrganizationProjectsPanel";

afterEach(cleanup);

function account(name: string): UserAccount {
  return { id: name.toLowerCase(), name, title: "工程师", isActive: true, roleId: "hardware-user", createdAt: "2026-01-01", lastActive: "today" };
}
const alice = account("Alice"), bob = account("Bob"), carol = account("Carol");
const none = { editAll: false, hardwareReview: false, software: "none" };
function duty(user: UserAccount, ...roles: ProjectWorkflowRoleBindingItem["roles"]): ProjectWorkflowRoleBindingItem {
  return { userId: user.id, name: user.name, username: null, email: null, title: user.title, isActive: user.isActive, roles };
}
function workflow(...bindings: ProjectWorkflowRoleBindingItem[]): ProjectWorkflowRoleBindingsDto {
  return { projectId: "alpha", ready: false, missingRoles: [], bindings };
}
function clientWith(...bindings: ProjectWorkflowRoleBindingItem[]) {
  return {
    listProjectCandidates: vi.fn().mockResolvedValue([{ id: "alpha", name: "Alpha" }, { id: "beta", name: "Beta" }]),
    getProjectMembers: vi.fn().mockResolvedValue({ projectId: "alpha", members: [] }),
    getProjectWorkflowRoleBindings: vi.fn().mockResolvedValue(workflow(...bindings)),
    listUsers: vi.fn().mockResolvedValue([alice, bob, carol]),
    updateProjectMember: vi.fn(), listTeams: vi.fn(), updateProjectWorkflowRoleBindings: vi.fn()
  } satisfies ProjectMembershipClient;
}
async function openDialog(client: ProjectMembershipClient) {
  render(<OrganizationProjectsPanel client={client} search="?projectId=alpha&tab=review" />);
  await screen.findByRole("group", { name: "审核与合入" });
  await userEvent.click(screen.getByRole("button", { name: "添加参与者" }));
  return screen.getByRole("dialog", { name: "项目权限配置" });
}
const chooseMember = async (name: string) => {
  await userEvent.click(screen.getByRole("combobox", { name: "选择参与成员" }));
  await userEvent.click(screen.getByRole("option", { name }));
};
const radio = (name: string) => screen.getByRole("radio", { name });
const button = (name: string) => screen.getByRole("button", { name });
const confirm = async () => {
  await userEvent.click(button("保存"));
  await userEvent.click(button("确认保存"));
};
const discard = async () => {
  await userEvent.click(button("取消"));
  await userEvent.click(screen.getByRole("button", { name: "放弃并离开" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
};

describe("project permission changes across members", () => {
  it("ignores an earlier project response and counts active reviewers in both software pools", async () => {
    let complete!: (data: ProjectWorkflowRoleBindingsDto) => void;
    const first = new Promise<ProjectWorkflowRoleBindingsDto>(resolve => { complete = resolve; });
    const client = clientWith();
    client.getProjectWorkflowRoleBindings.mockReturnValueOnce(first).mockResolvedValueOnce({
      ...workflow(duty(bob, "software-committer"), duty({ ...carol, isActive: false }, "hardware-committer")), projectId: "beta"
    });
    const view = render(<OrganizationProjectsPanel client={client} search="?projectId=alpha" />);
    await waitFor(() => expect(client.getProjectWorkflowRoleBindings).toHaveBeenCalledWith("alpha"));
    view.rerender(<OrganizationProjectsPanel client={client} search="?projectId=beta" />);
    const pools = await screen.findByRole("group", { name: "审核与合入" });
    await act(async () => { complete(workflow(duty(alice, "hardware-committer"))); await first; });
    expect(client.getProjectWorkflowRoleBindings).toHaveBeenLastCalledWith("beta");
    expect(within(pools).getAllByRole("article")).toHaveLength(3);
    expect(within(pools).getByRole("article", { name: "硬件审核" })).toHaveTextContent("暂无已启用成员");
    expect(pools).not.toHaveTextContent("参数草稿无法提交");
    for (const name of ["软件审核", "软件合入"]) expect(within(pools).getByRole("article", { name })).toHaveTextContent("Bob");
  });

  it("preserves keyboard edits across empty searches and discards the entire draft after one leave decision", async () => {
    const client = clientWith();
    const users = Array.from({ length: 12 }, (_, index) => account("成员" + (index + 1)));
    client.listUsers.mockResolvedValue([...users, { ...bob, isActive: false }]);
    const dialog = await openDialog(client);
    await chooseMember("成员12");
    const reviewer = radio("审核与合入");
    reviewer.focus();
    await userEvent.keyboard("[Space]");
    expect(reviewer).toBeChecked();
    await userEvent.click(screen.getByRole("combobox", { name: "选择参与成员" }));
    expect(screen.getByRole("option", { name: /Bob/ })).toBeDisabled();
    const search = screen.getByRole("searchbox", { name: "搜索选择参与成员" });
    await userEvent.type(search, "无匹配");
    expect(screen.getByText("没有匹配项。")).toBeVisible();
    await userEvent.clear(search);
    await userEvent.click(screen.getByRole("option", { name: "成员1" }));
    expect(radio("审核与合入")).not.toBeChecked();
    await userEvent.click(radio("有"));
    await userEvent.click(within(dialog).getByRole("button", { name: "成员12" }));
    expect(reviewer).toBeChecked();
    await discard();
    expect(client.updateProjectMember).not.toHaveBeenCalled();
    expect(screen.getByRole("article", { name: "软件审核" })).toHaveTextContent("参数草稿无法提交");
  });

  it("updates one named member and keeps peers and their roles out of the confirmation and write", async () => {
    const client = clientWith(duty(alice, "hardware-committer"), duty(bob, "software-committer"));
    client.updateProjectMember.mockResolvedValue({ projectId: "alpha", members: [], workflowRoles: ["hardware-committer", "software-user"] });
    render(<OrganizationProjectsPanel client={client} search="?projectId=alpha" />);
    await userEvent.click(await screen.findByRole("button", { name: "配置 Alice 的项目权限" }));
    const dialog = screen.getByRole("dialog", { name: "项目权限配置" });
    expect(within(dialog).queryByRole("combobox")).not.toBeInTheDocument();
    expect(dialog).not.toHaveTextContent("Bob");
    await userEvent.click(radio("仅合入"));
    await userEvent.click(button("保存"));
    const confirmation = screen.getByRole("dialog", { name: "确认更新项目权限" });
    expect(confirmation).toHaveTextContent("硬件审核 → 硬件审核、软件合入");
    expect(confirmation).not.toHaveTextContent("Bob");
    expect(client.updateProjectMember).not.toHaveBeenCalled();
    await userEvent.click(button("确认保存"));
    expect(client.updateProjectMember).toHaveBeenCalledExactlyOnceWith("alpha", "alice", {
      permissions: { ...none, hardwareReview: true, software: "merge" },
      expectedPermissions: { ...none, hardwareReview: true }
    });
    expect(await screen.findByRole("article", { name: "软件审核" })).toHaveTextContent("Bob");
    expect(client.listUsers).not.toHaveBeenCalled();
  });

  it("confirms both edits, saves a replacement reviewer first and retries only the failed removal", async () => {
    const client = clientWith(duty(alice, "software-committer"));
    client.updateProjectMember.mockResolvedValueOnce({ projectId: "alpha", members: [], workflowRoles: ["software-committer"] })
      .mockRejectedValueOnce(new Error("网络中断"))
      .mockResolvedValueOnce({ projectId: "alpha", members: [], workflowRoles: ["software-user"] });
    await openDialog(client);
    await chooseMember("Alice");
    await userEvent.click(radio("仅合入"));
    await chooseMember("Bob");
    await userEvent.click(radio("审核与合入"));
    await userEvent.click(button("保存"));
    const summary = screen.getByRole("dialog", { name: "确认更新项目权限" });
    expect(summary).toHaveTextContent("Alpha · 2 人");
    expect(summary).toHaveTextContent("Alice");
    expect(summary).toHaveTextContent("Bob");
    expect(summary).not.toHaveTextContent("移除最后一名软件审核人");
    expect(client.updateProjectMember).not.toHaveBeenCalled();
    await userEvent.click(button("确认保存"));
    const alert = await screen.findByRole("alert", { name: "保存错误摘要" });
    expect(alert).toHaveTextContent("已保存 1 人。Alice 的权限未保存");
    expect(radio("仅合入")).toBeChecked();
    expect(screen.queryByRole("button", { name: "Bob" })).not.toBeInTheDocument();
    await confirm();
    expect(client.updateProjectMember.mock.calls.map(call => call[1])).toEqual(["bob", "alice", "alice"]);
    expect(await screen.findByRole("article", { name: "软件审核" })).toHaveTextContent("Bob");
    expect(screen.getByRole("article", { name: "软件审核" })).not.toHaveTextContent("Alice");
    expect(screen.getByRole("article", { name: "软件合入" })).toHaveTextContent("Alice");
  });

  it("retains saved coverage when unsaved changes are discarded after a partial failure", async () => {
    const client = clientWith(duty(alice, "hardware-committer"));
    client.updateProjectMember.mockResolvedValueOnce({ projectId: "alpha", members: [], workflowRoles: ["hardware-committer", "software-committer"] })
      .mockRejectedValueOnce(new Error("网络中断"));
    await openDialog(client);
    await chooseMember("Alice");
    await userEvent.click(radio("审核与合入"));
    await chooseMember("Bob");
    await userEvent.click(radio("有"));
    await confirm();
    await screen.findByRole("alert", { name: "保存错误摘要" });
    await discard();
    for (const name of ["硬件审核", "软件审核", "软件合入"]) {
      const pool = screen.getByRole("article", { name });
      expect(pool).toHaveTextContent("Alice");
      expect(pool).not.toHaveTextContent("Bob");
    }
    expect(client.updateProjectMember).toHaveBeenCalledTimes(2);
  });

  it("guards navigation through a conflict, refreshes clean drafts and preserves other pending comparisons", async () => {
    const client = clientWith();
    let complete!: (data: ProjectWorkflowRoleBindingsDto) => void;
    const refreshed = new Promise<ProjectWorkflowRoleBindingsDto>(resolve => { complete = resolve; });
    client.getProjectWorkflowRoleBindings.mockResolvedValueOnce(workflow()).mockReturnValueOnce(refreshed);
    client.updateProjectMember.mockRejectedValueOnce({ details: { code: "role-bindings-stale" } })
      .mockResolvedValueOnce({ projectId: "alpha", members: [], workflowRoles: ["hardware-committer"] });
    await openDialog(client);
    await chooseMember("Carol");
    await chooseMember("Alice");
    await userEvent.click(radio("审核与合入"));
    await chooseMember("Bob");
    await userEvent.click(radio("有"));
    await confirm();
    await waitFor(() => expect(client.getProjectWorkflowRoleBindings).toHaveBeenCalledTimes(2));
    expect(requestSettingsLeave()).toBe(false);
    await act(async () => { complete(workflow(duty(carol, "software-committer"), duty(bob, "software-user"))); await refreshed; });
    const alert = await screen.findByRole("alert", { name: "保存错误摘要" });
    expect(alert).toHaveTextContent("Alice 的权限未保存");
    expect(radio("审核与合入")).not.toBeChecked();
    await chooseMember("Carol");
    expect(radio("审核与合入")).toBeChecked();
    expect(screen.queryByRole("button", { name: "Carol" })).not.toBeInTheDocument();
    await userEvent.click(button("Bob"));
    expect(radio("有")).toBeChecked();
    await confirm();
    expect(client.updateProjectMember).toHaveBeenLastCalledWith("alpha", "bob", {
      permissions: { ...none, hardwareReview: true }, expectedPermissions: none
    });
    expect(client.updateProjectMember).toHaveBeenCalledTimes(2);
  });

  it("reports a failed conflict refresh without losing any pending selection", async () => {
    const client = clientWith();
    client.getProjectWorkflowRoleBindings.mockResolvedValueOnce(workflow()).mockRejectedValueOnce(new Error("读取失败"));
    client.updateProjectMember.mockRejectedValueOnce({ code: "CONFLICT" });
    await openDialog(client);
    await chooseMember("Alice");
    await userEvent.click(radio("审核与合入"));
    await chooseMember("Bob");
    await userEvent.click(radio("有"));
    await confirm();
    const alert = await screen.findByRole("alert", { name: "保存错误摘要" });
    expect(alert).toHaveTextContent("Alice 的权限未保存");
    expect(alert).toHaveTextContent("刷新失败");
    expect(alert).toHaveTextContent("读取失败");
    expect(alert).not.toHaveTextContent("已加载最新权限");
    expect(radio("审核与合入")).toBeChecked();
    await userEvent.click(button("Bob"));
    expect(radio("有")).toBeChecked();
    expect(button("保存")).toBeEnabled();
    expect(client.updateProjectMember).toHaveBeenCalledTimes(1);
  });

  it("blocks a newly inactive member's grant but allows withdrawing it without losing other drafts", async () => {
    const client = clientWith();
    client.listUsers.mockResolvedValueOnce([alice, bob, carol]).mockResolvedValueOnce([alice, { ...bob, isActive: false }, carol]);
    client.updateProjectMember.mockRejectedValueOnce({ code: "CONFLICT" });
    const dialog = await openDialog(client);
    await chooseMember("Alice");
    await userEvent.click(radio("审核与合入"));
    await chooseMember("Bob");
    await userEvent.click(radio("有"));
    await chooseMember("Carol");
    await userEvent.click(radio("仅合入"));
    await confirm();
    await screen.findByRole("alert", { name: "保存错误摘要" });
    expect(dialog).toHaveTextContent("Bob 的账号已不可用");
    expect(button("保存")).toBeDisabled();
    await userEvent.click(button("Bob"));
    expect(radio("有")).toBeChecked();
    await userEvent.click(button("撤销当前成员修改"));
    expect(radio("有")).not.toBeChecked();
    expect(radio("有")).toBeDisabled();
    await userEvent.click(button("Carol"));
    expect(radio("仅合入")).toBeChecked();
    expect(button("保存")).toBeEnabled();
    expect(client.updateProjectMember).toHaveBeenCalledTimes(1);
  });
});
