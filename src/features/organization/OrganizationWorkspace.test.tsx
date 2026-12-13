import { act, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { OrganizationWorkspace } from "./OrganizationWorkspace";
import { ProjectPlatformProvider } from "@/components/common/ProjectTree";
import { createPrototypeState } from "@/infrastructure/mock/prototypeState";
import type { AuthContextDto } from "@/infrastructure/http/authClient";
import { createOrganizationWorkspaceClient } from "@/infrastructure/http/userGovernanceClient";

const state = { ...createPrototypeState(), activeRoleId: "platform-admin" as const };
const actor: AuthContextDto = { user: { id: state.currentUserId, organizationId: "home", name: "Platform actor", title: "Administrator", isActive: true }, organization: { id: "home", name: "Home organization" }, roles: [{ projectId: null, roleId: "platform-admin" }], permissions: ["users:manage", "platform:access"] };
function response(body: unknown) { return new Response(JSON.stringify(body), { status: 200 }); }
afterEach(() => { vi.unstubAllGlobals(); });

describe("organization workspace target ownership", () => {
  it.each([
    { role: "admin", status: "suspended", allowAssignment: false },
    { role: "platform-admin", status: "suspended", allowAssignment: true },
    { role: "admin", status: "active", allowAssignment: true }
  ] as const)("exposes only authorized handover actions for $role in a $status organization", async ({ role, status, allowAssignment }) => {
    const member = { ...actor, roles: [{ projectId: null, roleId: role }], permissions: role === "admin" ? ["users:manage", "admin:access"] : [...actor.permissions, "admin:access"] };
    const currentOrganization = { ...actor.organization, status };
    const work = { responsibleUserId: null, responsibleUserName: null, pending: true };
    const onNavigate = vi.fn();
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname.endsWith("operating-scope")) return response({ actor: member, organization: currentOrganization });
      expect(url.searchParams.get("organizationId")).toBe("home");
      if (url.pathname.endsWith("/knowledge/handovers")) return response({
        items: [{ ...work, id: "draft", kind: "entry", title: "知识草稿" }], candidates: []
      });
      if (url.pathname.endsWith("/product-feedback/handovers")) return response({ items: [], candidates: [] });
      if (url.pathname.endsWith("/project-handovers")) return response({
        items: [{ ...work, id: "review", kind: "hardware-review", projectId: "beta", projectName: "Beta", platformNames: ["平台甲"], title: "审核任务", version: "1", historicalAttribution: { actors: {} }, candidates: [] }]
      });
      throw new Error(`Unexpected request ${url.pathname}`);
    }));
    render(<OrganizationWorkspace state={{ ...state, activeRoleId: role }} dispatch={vi.fn()} onNavigate={onNavigate} area="handovers" search="?organizationId=home" workspaceClient={createOrganizationWorkspaceClient()} />);
    const knowledge = within(await screen.findByRole("table", { name: "知识业务交接" }));
    const project = within(await screen.findByRole("table", { name: "项目业务交接" }));
    expect(project.getByText("平台甲 / Beta")).toBeInTheDocument();
    if (status === "suspended") {
      await userEvent.click(knowledge.getByRole("button", { name: "查看详情" }));
      expect(onNavigate).toHaveBeenCalledWith("/knowledge?entryId=draft&organizationId=home");
      await userEvent.click(project.getByRole("button", { name: "打开项目业务" }));
      expect(onNavigate.mock.lastCall?.[0]).toContain("legacyRequest=review");
      expect(onNavigate.mock.lastCall?.[0]).toContain("organizationId=home");
      expect(project.queryByRole("button", { name: "指派处理人" })).not.toBeInTheDocument();
    } else {
      expect(knowledge.getByRole("button", { name: "继续处理" })).toBeInTheDocument();
      expect(project.getByRole("button", { name: "指派处理人" })).toBeInTheDocument();
    }
    const more = knowledge.queryByRole("button", { name: "知识草稿：更多" });
    if (allowAssignment) {
      await userEvent.click(more!);
      await userEvent.click(screen.getByRole("menuitem", { name: "指定接任者" }));
      expect(screen.getByRole("dialog", { name: "指定接任者" })).toBeInTheDocument();
    } else {
      expect(more).not.toBeInTheDocument();
      expect(project.queryByRole("button", { name: "审核任务：更多" })).not.toBeInTheDocument();
    }
  });

  it("keeps the scoped navigation focused through implicit-home normalization and members loading", async () => {
    const enterRequests = vi.fn();
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/v1/me") {
        enterRequests();
        return response(actor);
      }
      if (url.pathname.endsWith("operating-scope")) {
        enterRequests();
        return response({ actor, organization: actor.organization });
      }
      if (url.pathname.endsWith("project-candidates")) return new Promise<Response>(() => {});
      throw new Error(`Unexpected request ${url.pathname}`);
    }));
    const onNavigate = vi.fn(), props = { state, dispatch: vi.fn(), onNavigate, homeOrganizationId: "home", workspaceClient: createOrganizationWorkspaceClient() };
    const view = render(<OrganizationWorkspace {...props} area="overview" search="" />);
    const nav = await screen.findByRole("navigation", { name: "组织管理范围" });
    const members = within(nav).getByRole("link", { name: "成员与权限" });
    expect(members).toHaveAttribute("href", "/organization/members?organizationId=home");
    members.focus();
    await userEvent.keyboard("{Enter}");
    expect(onNavigate).toHaveBeenCalledWith("/organization/members?organizationId=home");
    view.rerender(<OrganizationWorkspace {...props} area="members" search="?organizationId=home" />);
    expect(screen.getByRole("status", { name: "正在加载组织成员工作区" })).toBeInTheDocument();
    expect(members).toHaveFocus();
    expect(members).toHaveAttribute("aria-current", "page");
    expect(enterRequests).toHaveBeenCalledTimes(1);
    await userEvent.tab();
    expect(within(nav).getByRole("link", { name: "邀请" })).toHaveFocus();
  });

  it("enters through the explicit scope endpoint when a home-organization link opens the workspace", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname.endsWith("operating-scope")) return response({ actor, organization: actor.organization });
      throw new Error(`Unexpected request ${url.pathname}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const props = { state, dispatch: vi.fn(), onNavigate: vi.fn(), homeOrganizationId: "home", workspaceClient: createOrganizationWorkspaceClient() };
    const view = render(<OrganizationWorkspace {...props} area="resources" search="?organizationId=home" />);
    expect(await screen.findByRole("navigation", { name: "组织管理范围" })).toBeInTheDocument();
    const [[url, init]] = fetchMock.mock.calls;
    expect(String(url)).toContain("/api/v1/organization/operating-scope");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ organizationId: "home" });
    view.rerender(<OrganizationWorkspace {...props} area="resources" search="" />);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("leaves management without showing target data when the resolved session has lost management permission", async () => {
    const revoked = { ...actor, permissions: [] };
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => response({ actor: revoked, organization: { id: "target", name: "Secret target" } })));
    const onAuthorityLost = vi.fn();
    render(<OrganizationWorkspace state={state} dispatch={vi.fn()} onNavigate={vi.fn()} search="?organizationId=target" area="profile" workspaceClient={createOrganizationWorkspaceClient()} onAuthorityLost={onAuthorityLost} />);
    await vi.waitFor(() => expect(onAuthorityLost).toHaveBeenCalledWith(revoked));
    expect(screen.queryByText("Secret target")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("显示名称")).not.toBeInTheDocument();
  });
  it("shows editable target participants with their exact roles and inactive status", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname.endsWith("operating-scope")) return response({ actor, organization: { id: "target", name: "Target organization" } });
      expect(url.searchParams.get("organizationId")).toBe("target");
      if (url.pathname.endsWith("project-candidates")) return response({ items: [{ id: "project-one", name: "Target project" }, { id: "project-empty", name: "Empty project" }] });
      if (url.pathname === "/api/v1/projects/project-one/members") return response({ projectId: "project-one", members: [
        { userId: "editor", name: "Existing editor", username: "editor", title: "Engineer", isActive: true, roles: ["hardware-user", "software-committer"] },
        { userId: "inactive", name: "Inactive editor", username: null, title: "Engineer", isActive: false, roles: ["software-user"] }
      ] });
      if (url.pathname === "/api/v1/projects/project-empty/members") return response({ projectId: "project-empty", members: [] });
      if (url.pathname.endsWith("/workflow-role-bindings")) return response({
        bindings: url.pathname.includes("/project-one/") ? [{ userId: "inactive", userName: "Inactive editor", isActive: false, roles: ["software-committer"] }] : []
      });
      throw new Error(`Unexpected request ${url.pathname}`);
    }));
    render(<ProjectPlatformProvider projects={[{ id: "project-one", name: "Home project", platformNames: ["Home platform"] }]}>
      <OrganizationWorkspace state={state} dispatch={vi.fn()} onNavigate={vi.fn()} search="?organizationId=target" area="projects" workspaceClient={createOrganizationWorkspaceClient()} />
    </ProjectPlatformProvider>);
    const table = await screen.findByRole("table", { name: "项目参与名单" });
    const editor = within(table).getByRole("row", { name: /Existing editor/ });
    expect(within(editor).getByText("硬件开发、软件MDE")).toBeInTheDocument();
    expect(await within(editor).findByText("未配置审核职责")).toBeInTheDocument();
    expect(within(editor).getByText("已启用")).toBeInTheDocument();
    expect(within(editor).getByRole("button", { name: "修改 Existing editor 的项目编辑角色" })).toBeEnabled();
    const inactive = within(table).getByRole("row", { name: /Inactive editor/ });
    expect(within(inactive).getByText("软件开发")).toBeInTheDocument();
    expect(within(inactive).getByText("软件审核与合入")).toBeInTheDocument();
    expect(within(inactive).getByText("已停用")).toBeInTheDocument();
    expect(within(inactive).getByRole("button", { name: "修改 Inactive editor 的项目编辑角色" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "批量授予项目角色" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("combobox", { name: "选择项目" }));
    expect(screen.queryByText(/Home platform/)).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "平台信息不可用" })).toHaveTextContent("Target project");
    await userEvent.click(await screen.findByRole("option", { name: "Empty project" }));
    expect(await screen.findByText("暂无项目参与者")).toBeInTheDocument();
    expect(screen.queryByText("Existing editor")).not.toBeInTheDocument();
  });
  it("binds device governance and resource navigation to the visible target and ignores a prior target's late inventory", async () => {
    let completeOld!: (value: Response) => void;
    const bridge = (id: string) => ({ id, ownerUserId: `${id}-owner`, ownerName: `${id} owner`, machineLabel: `${id} PC`, platform: "linux", arch: "amd64", clientVersion: "1.0", createdAt: "2026-01-01T00:00:00Z", lastSeenAt: null, revokedAt: null, online: false });
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname.endsWith("operating-scope")) { const id = JSON.parse(String(init?.body)).organizationId; return response({ actor, organization: { id, name: `${id} organization` } }); }
      if (url.pathname === "/api/v1/device-bridges/organization") {
        if (url.searchParams.get("organizationId") === "old") return new Promise(resolve => { completeOld = resolve; });
        return response({ items: [bridge("current")] });
      }
      throw new Error(`Unexpected request ${url.pathname}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const onNavigate = vi.fn(), props = { state, dispatch: vi.fn(), onNavigate, area: "bridges" as const, workspaceClient: createOrganizationWorkspaceClient() };
    const view = render(<OrganizationWorkspace {...props} search="?organizationId=old" />);
    await vi.waitFor(() => expect(completeOld).toBeDefined());
    view.rerender(<OrganizationWorkspace {...props} search="?organizationId=current" />);
    expect(await screen.findByText("current PC")).toBeInTheDocument();
    await act(async () => completeOld(response({ items: [bridge("old")] })));
    expect(screen.queryByText("old PC")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "集成凭据" }));
    expect(onNavigate).toHaveBeenLastCalledWith("/organization/integrations?organizationId=current");
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes("device-bridges/organization")).every(([input]) => new URL(String(input), "http://localhost").searchParams.has("organizationId"))).toBe(true);
  });

  it("fails closed when a legacy home-only connection receives an explicit target", () => {
    render(<OrganizationWorkspace state={state} dispatch={vi.fn()} onNavigate={vi.fn()} search="?organizationId=foreign" />);
    expect(screen.getByText("当前组织管理连接不支持切换组织。")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("显示名称")).not.toBeInTheDocument();
  });
  it("shows the target and home identity and keeps navigation explicitly scoped", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname.endsWith("operating-scope")) return response({ actor, organization: { id: "target", name: "Target organization" } });
      if (url.pathname === "/api/v1/organization") return response({ organization: { id: "target", name: "Target organization", createdAt: "2026-01-01T00:00:00Z" } });
      throw new Error(`Unexpected request ${url.pathname} ${init?.method}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const navigate = vi.fn();
    render(<OrganizationWorkspace state={state} dispatch={vi.fn()} onNavigate={navigate} search="?organizationId=target" area="profile" workspaceClient={createOrganizationWorkspaceClient()} />);
    const scope = await screen.findByRole("region", { name: "当前操作组织" });
    expect(within(scope).getByText("Target organization")).toBeInTheDocument();
    expect(within(scope).getByText("所属组织：Home organization")).toBeInTheDocument();
    expect(await screen.findByLabelText("显示名称")).toHaveValue("Target organization");
    await userEvent.click(screen.getByRole("link", { name: "成员与权限" }));
    expect(navigate).toHaveBeenLastCalledWith("/organization/members?organizationId=target");
    await userEvent.click(screen.getByRole("button", { name: "返回所属组织" }));
    expect(navigate).toHaveBeenLastCalledWith("/organization");
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/api/v1/organization?organizationId=target"))).toBe(true);
  });

  it("ignores a late entry response after changing target without hydrating the home shell", async () => {
    let completeOld!: (value: Response) => void;
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname.endsWith("operating-scope")) {
        const target = JSON.parse(String(init?.body)).organizationId;
        if (target === "old") return new Promise((resolve) => { completeOld = resolve; });
        return response({ actor, organization: { id: target, name: "Current organization" } });
      }
      return response({ organization: { id: "current", name: "Current organization", createdAt: "2026-01-01T00:00:00Z" } });
    }));
    const dispatch = vi.fn(), props = { state, dispatch, onNavigate: vi.fn(), area: "profile" as const, workspaceClient: createOrganizationWorkspaceClient() };
    const view = render(<OrganizationWorkspace {...props} search="?organizationId=old" />);
    view.rerender(<OrganizationWorkspace {...props} search="?organizationId=current" />);
    expect(await screen.findByLabelText("显示名称")).toHaveValue("Current organization");
    await act(async () => { completeOld(response({ actor, organization: { id: "old", name: "Late old organization" } })); });
    expect(screen.getByLabelText("显示名称")).toHaveValue("Current organization");
    expect(screen.queryByText("Late old organization")).not.toBeInTheDocument();
    expect(dispatch).not.toHaveBeenCalled();
  });
});
