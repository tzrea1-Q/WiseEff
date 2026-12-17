import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { OrganizationProjectsPanel } from "./OrganizationProjectsPanel";
import { createUserGovernanceClient } from "@/infrastructure/http/userGovernanceClient";
import { createApiClient } from "@/infrastructure/http/apiClient";
import { requestSettingsLeave } from "@/application/settingsFormNavigation";
import type { ProjectPermissions } from "@/domain/users/projectPermissions";

afterEach(() => vi.unstubAllGlobals());
const person = (id: string, isActive = true) => ({ id, name: id, title: "Engineer", isActive, organizationId: "target", roles: [], createdAt: "2026-01-01", lastActiveAt: null });
const member = (userId: string, roles: string[]) => ({ userId, name: userId, username: null, title: "Engineer", isActive: true, roles });
const noPermissions: ProjectPermissions = { editAll: false, hardwareReview: false, software: "none" };
const editing: ProjectPermissions = { ...noPermissions, editAll: true };
const requested: ProjectPermissions = { editAll: true, hardwareReview: true, software: "merge" };
function setup(mode: "normal" | "retry" | "reviewer" | "unavailable" | "partial" = "normal", holdWrite?: () => Promise<void>) {
  let members = [member("Alice", ["hardware-user"])], writes = 0;
  const duties = new Map<string, string[]>();
  if (mode === "reviewer") duties.set("Alice", ["software-committer", "software-user"]);
  let workflowReads = 0;
  const bodies: unknown[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    expect(url.searchParams.get("organizationId")).toBe("target");
    let body: unknown;
    if (url.pathname.endsWith("project-candidates")) body = { items: [{ id: "project", name: "Target project" }] };
    else if (url.pathname.endsWith("/workflow-role-bindings")) {
      if (++workflowReads > 1 && mode === "unavailable") throw new TypeError("Failed to fetch");
      body = { projectId: "project", bindings: [...duties].map(([userId, roles]) => ({ userId, userName: userId, username: null, isActive: true, roles })) };
    }
    else if (url.pathname.endsWith("/teams")) body = { items: [{ id: "team", organizationId: "target", name: "Engineering", memberIds: ["Alice", "Bob", "Inactive", "Gone"] }] };
    else if (url.pathname.endsWith("/users")) body = { items: [person("Alice"), person("Bob"), person("Inactive", false)] };
    else if (init?.method === "PUT") {
      bodies.push(JSON.parse(String(init.body))); writes++;
      await holdWrite?.();
      const id = url.pathname.split("/").at(-1)!;
      if (mode === "retry" && writes === 1) {
        duties.set("Alice", ["software-committer"]);
        return new Response(JSON.stringify({ error: { code: "CONFLICT", message: "项目权限已更新，请刷新后重试。" } }), { status: 409 });
      }
      if (mode === "partial" && writes === 2) return new Response(JSON.stringify({ projectId: "project", members, workflowRoles: [] }));
      const { permissions } = JSON.parse(String(init.body)) as { permissions: ProjectPermissions };
      const workflowRoles = [
        ...(permissions.hardwareReview ? ["hardware-committer"] : []),
        ...(permissions.software === "review" ? ["software-committer"] : permissions.software === "merge" ? ["software-user"] : [])
      ];
      duties.set(id, workflowRoles);
      members = members.filter(item => item.userId !== id);
      if (permissions.editAll) members.push(member(id, ["parameter-editor"]));
      if (mode === "retry" && writes === 2) throw new TypeError("Failed to fetch");
      body = { projectId: "project", members, workflowRoles };
    } else body = { projectId: "project", members };
    return new Response(JSON.stringify(body), { status: 200 });
  });
  vi.stubGlobal("fetch", fetcher);
  const view = render(<OrganizationProjectsPanel client={createUserGovernanceClient(createApiClient({ baseUrl: "http://localhost" }), "target")} />);
  return { bodies, unmount: view.unmount };
}
async function preview(choices = ["全部参数", "有", "仅合入"]) {
  await userEvent.click(await screen.findByRole("button", { name: "批量授予项目权限" }));
  const dialog = screen.getByRole("dialog", { name: "批量授予项目权限" });
  await userEvent.click(await within(dialog).findByRole("combobox", { name: "选择来源团队" }));
  await userEvent.click(screen.getByRole("option", { name: "Engineering" }));
  expect(within(dialog).getByRole("button", { name: "预览授权" })).toBeDisabled();
  for (const name of choices) await userEvent.click(within(dialog).getByRole("radio", { name }));
  await userEvent.click(within(dialog).getByRole("button", { name: "预览授权" }));
  return dialog;
}
it("resets project roster filters together and returns focus to participant search", async () => {
  const { bodies } = setup();
  const user = userEvent.setup();
  expect(await screen.findByText("显示 1 / 1 条")).toBeVisible();
  expect(screen.getByRole("button", { name: "添加参与者" })).toHaveAttribute("data-primary-action", "true");
  const search = screen.getByRole("searchbox", { name: "搜索项目参与者" });
  await user.type(search, "alice");
  await user.click(screen.getByRole("combobox", { name: "筛选参与者账号状态" }));
  await user.click(screen.getByRole("option", { name: "已停用" }));
  expect(screen.getByText("显示 0 / 1 条")).toBeVisible();
  expect(screen.getByText("没有匹配的参与者")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "重置" }));
  expect(search).toHaveFocus();
  expect(search).toHaveValue("");
  expect(screen.getByRole("row", { name: /Alice/ })).toBeVisible();
  expect(screen.queryByRole("button", { name: "重置" })).not.toBeInTheDocument();
  expect(bodies).toEqual([]);
});
it("previews concrete team members and grants all three dimensions together", async () => {
  const { bodies } = setup();
  const dialog = await preview();
  const table = within(dialog).getByRole("table", { name: "批量项目授权结果" });
  expect(table).toHaveTextContent("Target project");
  expect(within(table).getByRole("row", { name: /Alice/ })).toHaveTextContent("编辑全部参数、硬件审核、软件合入");
  expect(within(table).getByRole("row", { name: /Inactive/ })).toHaveTextContent("已跳过：账号已停用");
  expect(within(table).getByRole("row", { name: /Gone/ })).toHaveTextContent("成员已不存在或不属于当前组织");
  await userEvent.click(within(dialog).getByRole("button", { name: "确认授予 2 人" }));
  expect(await within(dialog).findByText("已生效 2 人，需重试 0 人，已跳过 2 人")).toBeInTheDocument();
  expect(bodies).toEqual([
    { permissions: requested, expectedPermissions: editing },
    { permissions: requested, expectedPermissions: noPermissions }
  ]);
  expect(requestSettingsLeave()).toBe(true);
  await userEvent.click(within(dialog).getByRole("button", { name: "关闭" }));
  expect(dialog).not.toBeInTheDocument();
  expect(screen.getByRole("row", { name: /Bob/ })).toHaveTextContent("仅合入");
});
it("never downgrades reviewers or rewrites satisfied grants and supports merge-only members without editing", async () => {
  const { bodies } = setup("reviewer");
  const dialog = await preview(["仅合入"]);
  const alice = within(dialog).getByRole("row", { name: /Alice/ });
  expect(alice).toHaveTextContent("已核实生效");
  expect(within(alice).getAllByText("编辑全部参数、软件审核、软件合入")).toHaveLength(2);
  await userEvent.click(within(dialog).getByRole("button", { name: "确认授予 1 人" }));
  expect(await within(dialog).findByText("已生效 2 人，需重试 0 人，已跳过 2 人")).toBeInTheDocument();
  expect(bodies).toEqual([{ permissions: { ...noPermissions, software: "merge" }, expectedPermissions: noPermissions }]);
  await userEvent.click(within(dialog).getByRole("button", { name: "关闭" }));
  expect(screen.getByRole("row", { name: /Bob/ })).toHaveTextContent("仅合入");
  expect(screen.getByRole("row", { name: /Bob/ })).not.toHaveTextContent("全部参数");
});
it("does not assume empty duties if preview cannot refresh the current workflow bindings", async () => {
  const { bodies } = setup("unavailable");
  const dialog = await preview(["全部参数"]);
  expect(await within(dialog).findByText("网络连接失败，请稍后重试。")).toBeVisible();
  expect(within(dialog).queryByRole("button", { name: /确认授予/ })).not.toBeInTheDocument();
  expect(bodies).toEqual([]);
});
it("reconciles a mismatched success response without replaying a granted reviewer", async () => {
  const { bodies } = setup("partial");
  const dialog = await preview(["审核与合入"]);
  await userEvent.click(within(dialog).getByRole("button", { name: "确认授予 2 人" }));
  expect(await within(dialog).findByText("已生效 1 人，需重试 1 人，已跳过 2 人")).toBeInTheDocument();
  await userEvent.click(within(dialog).getByRole("button", { name: "重新核对可重试项" }));
  await userEvent.click(await within(dialog).findByRole("button", { name: "确认授予 1 人" }));
  expect(await within(dialog).findByText("已生效 2 人，需重试 0 人，已跳过 2 人")).toBeInTheDocument();
  expect(bodies).toEqual([
    { permissions: { ...editing, software: "review" }, expectedPermissions: editing },
    { permissions: { ...noPermissions, software: "review" }, expectedPermissions: noPermissions },
    { permissions: { ...noPermissions, software: "review" }, expectedPermissions: noPermissions }
  ]);
});
it("retains draft selections until the administrator confirms leaving", async () => {
  setup();
  await userEvent.click(await screen.findByRole("button", { name: "批量授予项目权限" }));
  const dialog = screen.getByRole("dialog", { name: "批量授予项目权限" });
  await userEvent.click(await within(dialog).findByRole("combobox", { name: "选择来源团队" }));
  await userEvent.click(screen.getByRole("option", { name: "Engineering" }));
  await userEvent.click(within(dialog).getByRole("button", { name: "关闭" }));
  const confirm = screen.getByRole("dialog", { name: "放弃未保存的更改？" });
  await userEvent.click(within(confirm).getByRole("button", { name: "继续编辑" }));
  expect(within(dialog).getByRole("button", { name: "选择实际授权成员 (4)" })).toHaveAccessibleDescription(/Alice.*Bob/);
  await userEvent.keyboard("{Escape}");
  await userEvent.click(within(screen.getByRole("dialog", { name: "放弃未保存的更改？" })).getByRole("button", { name: "放弃并离开" }));
  expect(dialog).not.toBeInTheDocument();
});
it("retains mixed results and reconciles conflict and uncertain writes before retrying only unfinished members", async () => {
  const { bodies } = setup("retry");
  const dialog = await preview();
  await userEvent.click(within(dialog).getByRole("button", { name: "确认授予 2 人" }));
  expect(await within(dialog).findByText("已生效 0 人，需重试 2 人，已跳过 2 人")).toBeInTheDocument();
  let leave: ReturnType<typeof requestSettingsLeave> | undefined;
  act(() => { leave = requestSettingsLeave(); });
  await userEvent.click(within(screen.getByRole("dialog", { name: "放弃未保存的更改？" })).getByRole("button", { name: "继续编辑" }));
  await expect(leave).resolves.toBe(false);
  expect(within(dialog).queryByRole("button", { name: "确认授予 2 人" })).not.toBeInTheDocument();
  await userEvent.click(within(dialog).getByRole("button", { name: "重新核对可重试项" }));
  expect(await within(dialog).findByText("已核实生效")).toBeInTheDocument();
  await userEvent.click(within(dialog).getByRole("button", { name: "确认授予 1 人" }));
  expect(await within(dialog).findByText("已生效 2 人，需重试 0 人，已跳过 2 人")).toBeInTheDocument();
  expect(bodies).toHaveLength(3);
  expect(bodies[2]).toEqual({ permissions: { ...requested, software: "review" }, expectedPermissions: { ...editing, software: "review" } });
});
it("stops the remaining batch when its target workspace is left during a pending write", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const { bodies, unmount } = setup("normal", () => held);
  const dialog = await preview();
  await userEvent.click(within(dialog).getByRole("button", { name: "确认授予 2 人" }));
  await vi.waitFor(() => expect(bodies).toHaveLength(1));
  expect(requestSettingsLeave()).toBe(false);
  unmount();
  await act(async () => { release(); await held; });
  expect(bodies).toHaveLength(1);
});
