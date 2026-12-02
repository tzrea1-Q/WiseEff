import { selectControlOption } from "./helpers/selectControl";
import "./helpers/loadAcceptanceEnvironment";
import { expect, test, type Locator, type Page } from "playwright/test";

import { runNpmScript, withPgClient } from "./helpers/database";
import { apiRoute } from "./helpers/runtime";
import { authHeadersForRole, authHeadersForUser, signInBrowserAsRoleLabel } from "./helpers/bearerAuth";
import { acceptanceCast } from "./helpers/cast";
import { seedAcceptanceRoleMatrix } from "./helpers/roleFixtures";
import { useBrowserDiagnostics } from "./helpers/browserDiagnostics";
import { recordOperationEvidence, summarizeApiResponse } from "./helpers/operationEvidence";

useBrowserDiagnostics(test, {
  expectedApiFailures: [
    { method: "GET", path: "/api/v1/users", status: 403 },
    { method: "DELETE", path: "/api/v1/users/", status: 403 },
    { method: "GET", path: "/api/v1/parameters/projects/aurora/initialization", status: 404 },
    { method: "PATCH", path: "/api/v1/organization", status: 403 },
    { method: "PUT", path: "/api/v1/users/", status: 409 }
  ]
});

const databaseUrl = process.env.DATABASE_URL;
const apiAuthorization =
  process.env.VITE_WISEEFF_API_AUTHORIZATION?.trim() ||
  process.env.M5_SMOKE_AUTHORIZATION?.trim() ||
  process.env.WISEEFF_SMOKE_AUTHORIZATION?.trim();
const createdAcceptanceUsername = `chen.rui.acceptance.${Date.now()}`;
const acceptanceUserPassword = "WiseEff@2026";

async function preparePermissionsAcceptanceState() {
  if (!databaseUrl) {
    return;
  }

  runNpmScript("db:migrate");
  runNpmScript("db:seed:m0");

  await withPgClient(async (client) => {
    await client.query(
      `
      insert into users (id, organization_id, name, email, title, is_active)
      values ('u-tao-lin', 'org-chargelab', 'Tao Lin', 'tao@chargelab.cn', 'External Viewer', false)
      on conflict (id) do update set
        organization_id = excluded.organization_id,
        name = excluded.name,
        email = excluded.email,
        title = excluded.title,
        is_active = excluded.is_active
      `
    );
    await client.query(
      `
      insert into user_role_bindings (id, user_id, organization_id, project_id, role_id)
      values ('acceptance-u-tao-lin-guest', 'u-tao-lin', 'org-chargelab', null, 'guest')
      on conflict (id) do update set
        project_id = excluded.project_id,
        role_id = excluded.role_id
      `
    );
  });
}

async function setPrototypeRole(page: Page, roleName: string) {
  await signInBrowserAsRoleLabel(page, roleName, page.url() || "/organization");
}

async function saveMemberOrganizationRoles(page: Page, dialog: Locator, labels: string[]) {
  await dialog.getByRole("tab", { name: "访问权限", exact: true }).click();
  const roles = dialog.getByRole("group", { name: "组织角色选择" });
  for (const checkbox of await roles.getByRole("checkbox").all()) {
    await checkbox.setChecked(labels.includes((await checkbox.getAttribute("aria-label"))!));
  }
  const save = dialog.getByRole("form", { name: "组织角色设置" }).getByRole("button", { name: "保存组织角色", exact: true });
  if (await save.count()) {
    await save.click();
    await page.getByRole("dialog", { name: "确认调整用户角色" }).getByRole("button", { name: "确认调整" }).click();
    await expect(dialog.getByRole("status")).toHaveText("组织角色已保存。");
  }
}

/**
 * The accounts table is a paginated DataTable (10 rows per page), so a specific
 * user's row may sit on a later page. Narrow with the page's search filter first.
 */
async function filterUsersTo(page: Page, query: string) {
  await page.getByRole("search", { name: "用户筛选" }).getByRole("searchbox").fill(query);
}

async function apiExposesPermissionAudit(page: Page, userName: string, roleId: string) {
  if (!databaseUrl) {
    return false;
  }

  const response = await page.request.get(apiRoute("/api/v1/audit-events"));
  if (!response.ok()) {
    return false;
  }

  const body = (await response.json()) as {
    items: Array<{ kind: string; action: string; targetId: string | null; metadata?: Record<string, unknown> }>;
  };

  return body.items.some(
    (item) =>
      item.kind === "user-role-replace" &&
      item.targetId === userName &&
      Array.isArray(item.metadata?.roles) &&
      item.metadata.roles.some((role) => {
        if (typeof role === "string") return role === roleId;
        const item = role as { roleId?: unknown; role_id?: unknown };
        return item.roleId === roleId || item.role_id === roleId;
      })
  );
}

type GovernedUserApiItem = {
  id: string;
  name: string;
  email: string | null;
  username: string | null;
  isActive: boolean;
  roles: Array<{ projectId: string | null; roleId: string }>;
};

type AuditApiItem = {
  id?: string;
  kind: string;
  action: string;
  targetId: string | null;
  traceId?: string;
  metadata?: Record<string, unknown>;
};

async function expectSuccessfulApiGet<T>(page: Page, route: string) {
  const response = await page.request.get(apiRoute(route), {
    headers: apiAuthorization ? { Authorization: apiAuthorization } : undefined
  });
  expect(response.ok()).toBe(true);
  return { response, body: (await response.json()) as T };
}

async function seedDeletedUserHistory(userId: string) {
  if (!databaseUrl) return;
  await withPgClient(async (client) => {
    await client.query(
      `
      insert into audit_events (
        id, organization_id, actor_user_id, actor_type, app, kind, action, severity,
        target_type, target_id, metadata, trace_id
      ) values (
        $1, 'org-chargelab', $2, 'user', 'acceptance', 'parameter-update', 'update', 'Medium',
        'parameter', 'acceptance-parameter', '{}', 'acceptance-user-delete-history'
      )
      on conflict (id) do update set actor_user_id = excluded.actor_user_id
      `,
      [`acceptance-delete-history-${userId}`, userId]
    );
    await client.query(
      `
      insert into knowledge_entries (
        id, organization_id, title, content_form, status, source_type, source_session_id,
        created_by_user_id
      ) values (
        '00000000-0000-4000-8000-0000000000a1', 'org-chargelab',
        'Retained deleted-user knowledge', 'markdown', 'draft', 'agent',
        'acceptance-deleted-user-session', $1
      )
      on conflict (id) do update set
        source_type = excluded.source_type,
        source_session_id = excluded.source_session_id,
        created_by_user_id = excluded.created_by_user_id
      `,
      [userId]
    );
    await client.query(
      `
      insert into knowledge_revisions (
        id, entry_id, organization_id, revision_number, title, content_markdown, author_user_id
      ) values (
        '00000000-0000-4000-8000-0000000000a2',
        '00000000-0000-4000-8000-0000000000a1', 'org-chargelab', 1,
        'Retained deleted-user knowledge', '# retained', $1
      )
      on conflict (id) do update set author_user_id = excluded.author_user_id
      `,
      [userId]
    );
    await client.query(
      `
      update knowledge_entries
      set head_revision_id = '00000000-0000-4000-8000-0000000000a2', head_revision_number = 1
      where id = '00000000-0000-4000-8000-0000000000a1'
      `
    );
    await client.query(
      `
      insert into projects (id, organization_id, name, code, status)
      values (
        'acceptance-delete-project', 'org-chargelab',
        'Deleted user initialization', 'DEL-USER', 'initialized'
      )
      on conflict (id) do update set
        name = excluded.name,
        code = excluded.code,
        status = excluded.status
      `
    );
    await client.query(
      `
      insert into project_parameter_initialization_drafts (
        id, organization_id, project_id, project_name, project_code, owner_user_id,
        source_project_ids, primary_source_project_id, supplement_source_project_ids,
        selected_module_ids, selected_risks, selected_source_binding_ids, binding_snapshots,
        empty_library, notes, created_by_user_id
      ) values (
        'acceptance-delete-init-draft', 'org-chargelab', 'acceptance-delete-project',
        'Deleted user initialization', 'DEL-USER', $1,
        '[]', null, '[]', '[]', '[]', '[]', '[]', true, '', $1
      )
      on conflict (id) do update set
        owner_user_id = excluded.owner_user_id,
        created_by_user_id = excluded.created_by_user_id
      `,
      [userId]
    );
    await client.query(
      `
      insert into project_parameter_initialization_reviews (
        id, organization_id, project_id, draft_id, status, submitted_by_user_id, reviewed_by_user_id
      ) values (
        'acceptance-delete-init-review', 'org-chargelab', 'acceptance-delete-project',
        'acceptance-delete-init-draft', 'pending', $1, $1
      )
      on conflict (id) do update set
        status = 'pending',
        submitted_by_user_id = excluded.submitted_by_user_id,
        reviewed_by_user_id = excluded.reviewed_by_user_id
      `,
      [userId]
    );
  });
}

async function deletedUserDbSummary(input: { userId: string; userName: string; roleId: string }) {
  return withPgClient(async (client) => {
    const result = await client.query<{
      user_count: string;
      role_count: string;
      historical_actor_user_id: string | null;
      knowledge_creator_user_id: string | null;
      initialization_submitter_user_id: string | null;
      recorded_knowledge_creator_name: string | null;
      recorded_initialization_submitter_name: string | null;
    }>(
      `
      select
        (select count(*)::text from users where id = $1) as user_count,
        (select count(*)::text from user_role_bindings where user_id = $1 and role_id = $2) as role_count,
        (select actor_user_id from audit_events where id = $3) as historical_actor_user_id,
        (select created_by_user_id from knowledge_entries where id = '00000000-0000-4000-8000-0000000000a1') as knowledge_creator_user_id,
        (select submitted_by_user_id from project_parameter_initialization_reviews where id = 'acceptance-delete-init-review') as initialization_submitter_user_id,
        (select historical_attribution #>> '{actors,created_by_user_id,name}' from knowledge_entries where id = '00000000-0000-4000-8000-0000000000a1') as recorded_knowledge_creator_name,
        (select historical_attribution #>> '{actors,submitted_by_user_id,name}' from project_parameter_initialization_reviews where id = 'acceptance-delete-init-review') as recorded_initialization_submitter_name
      `,
      [input.userId, input.roleId, `acceptance-delete-history-${input.userId}`]
    );
    const row = result.rows[0];
    expect(row).toMatchObject({
      user_count: "0", role_count: "0", historical_actor_user_id: null,
      knowledge_creator_user_id: null, initialization_submitter_user_id: null,
      recorded_knowledge_creator_name: input.userName, recorded_initialization_submitter_name: input.userName
    });
    return {
      table: "users,user_role_bindings,audit_events",
      predicate: `deleted userId=${input.userId}; retained audit actor is null`,
      observed: `users=${row?.user_count ?? 0}; roles=${row?.role_count ?? 0}; historicalActor=${row?.historical_actor_user_id ?? "null"}; knowledgeCreator=${row?.knowledge_creator_user_id ?? "null"}; initializationSubmitter=${row?.initialization_submitter_user_id ?? "null"}; recordedKnowledgeCreator=${row?.recorded_knowledge_creator_name}; recordedInitializationSubmitter=${row?.recorded_initialization_submitter_name}`,
      rowCount: Number(row?.user_count ?? 0)
    };
  });
}

function userAuditSummaryFor(items: AuditApiItem[], match: { kind: string; targetId: string }) {
  const item = items.find((candidate) => candidate.kind === match.kind && candidate.targetId === match.targetId);
  expect(item).toBeTruthy();

  return {
    id: item?.id,
    kind: item!.kind,
    action: item!.action,
    targetId: item!.targetId,
    requestId: item?.traceId,
    metadataSummary: Object.keys(item?.metadata ?? {}).sort().join(",")
  };
}

test.describe("M5.4 manual flow H - permissions and user governance", () => {
  test.beforeAll(async () => {
    await preparePermissionsAcceptanceState();
    await seedAcceptanceRoleMatrix();
  });

  test.beforeEach(async ({ page }) => {
    await signInBrowserAsRoleLabel(page, "Admin", "/organization");
  });

  test("edits organization role sets, clears them and reloads conflicts through the real API", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const actor = authHeadersForUser(acceptanceCast.xuYun.userId, acceptanceCast.xuYun.email, acceptanceCast.xuYun.name);
    const created = await page.request.post(apiRoute("/api/v1/users"), { headers: actor, data: {
      name: "Role Set Member", username: `${createdAcceptanceUsername}.roles`, password: acceptanceUserPassword,
      title: "Engineer", roles: [{ projectId: null, roleId: "software-user" }]
    } });
    expect(created.status()).toBe(201);
    const { item } = await created.json() as { item: GovernedUserApiItem };
    const path = `/api/v1/users/${item.id}/organization-roles`;
    try {
      const projectGrant = await page.request.put(apiRoute(`/api/v1/projects/aurora/workflow-role-bindings/${item.id}`), {
        headers: actor, data: { roles: ["hardware-committer"], expectedRoles: [] }
      });
      expect(projectGrant.status()).toBe(200);
      await page.goto("/organization/members");
      await filterUsersTo(page, `${createdAcceptanceUsername}.roles`);
      const openMember = async () => {
        await page.getByRole("button", { name: "查看 Role Set Member 的成员资料" }).click();
        const dialog = page.getByRole("dialog", { name: "Role Set Member · 成员资料" });
        await dialog.getByRole("tab", { name: "访问权限", exact: true }).click();
        return dialog;
      };
      let dialog = await openMember();
      const softwareMde = dialog.getByRole("checkbox", { name: "软件MDE" });
      await softwareMde.focus();
      await page.keyboard.press("Space");
      await expect(softwareMde).toBeChecked();
      await saveMemberOrganizationRoles(page, dialog, ["软件开发", "软件MDE"]);
      await dialog.getByRole("button", { name: "关闭", exact: true }).click();
      await page.reload();
      dialog = await openMember();
      await expect(dialog.getByRole("checkbox", { name: "软件开发" })).toBeChecked();
      await expect(dialog.getByRole("checkbox", { name: "软件MDE" })).toBeChecked();
      const roleSetScreenshot = testInfo.outputPath("organization-role-set-1440.png");
      await page.screenshot({ path: roleSetScreenshot, fullPage: true, animations: "disabled" });
      await testInfo.attach("organization-role-set-1440", { path: roleSetScreenshot, contentType: "image/png" });
      await saveMemberOrganizationRoles(page, dialog, []);
      await dialog.getByRole("button", { name: "关闭", exact: true }).click();
      await page.reload();
      dialog = await openMember();
      await expect(dialog.getByRole("group", { name: "组织角色选择" }).locator("input:checked")).toHaveCount(0);
      await dialog.getByRole("tab", { name: "项目职责", exact: true }).click();
      await expect(dialog.getByRole("tabpanel", { name: "项目职责" })).toContainText("硬件审核");
      await dialog.getByRole("tab", { name: "访问权限", exact: true }).click();

      await dialog.getByRole("checkbox", { name: "软件开发" }).check();
      const raced = await page.request.put(apiRoute(path), { headers: actor, data: { roles: ["hardware-user"], expectedRoles: [] } });
      expect(raced.status()).toBe(200);
      await dialog.getByRole("form", { name: "组织角色设置" }).getByRole("button", { name: "保存组织角色", exact: true }).click();
      const confirm = page.getByRole("dialog", { name: "确认调整用户角色" });
      const staleResponse = page.waitForResponse((response) => new URL(response.url()).pathname === path && response.status() === 409);
      await confirm.getByRole("button", { name: "确认调整" }).click();
      await staleResponse;
      await expect(confirm.getByRole("alert")).toContainText("已被其他管理员修改");
      await expect(confirm).toContainText("当前组织角色：硬件开发");
      await expect(confirm.getByRole("button", { name: "确认调整" })).toBeDisabled();
      await confirm.getByRole("button", { name: "重新加载当前角色" }).click();
      await expect(confirm).toHaveCount(0);
      await expect(dialog.getByRole("checkbox", { name: "硬件开发" })).toBeChecked();
      await expect(dialog.getByRole("checkbox", { name: "软件开发" })).not.toBeChecked();
      await saveMemberOrganizationRoles(page, dialog, ["硬件开发", "软件开发"]);
      const users = await page.request.get(apiRoute("/api/v1/users"), { headers: actor });
      expect(users.status()).toBe(200);
      const persisted = ((await users.json()) as { items: GovernedUserApiItem[] }).items.find((user) => user.id === item.id)!;
      expect(persisted.roles).toEqual(expect.arrayContaining([
        { projectId: null, roleId: "hardware-user" }, { projectId: null, roleId: "software-user" },
        { projectId: "aurora", roleId: "hardware-committer" }
      ]));
    } finally {
      const removed = await page.request.delete(apiRoute(`/api/v1/users/${item.id}`), { headers: actor });
      expect(removed.status()).toBe(204);
    }
  });

  test("loads users, shows role/status, and gates user governance to Admin", async ({ page }, testInfo) => {
    // @acceptance PERM-GOV-001
    // @operation PERM-GOV-001
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/organization/members");

    await expect(page.getByRole("region", { name: "用户权限" })).toBeVisible();
    const table = page.getByRole("table", { name: "组织成员" });
    await expect(table).toBeVisible();
    await filterUsersTo(page, "Xu Yun");
    await expect(table.getByRole("row").filter({ hasText: "Xu Yun" })).toBeVisible();
    await filterUsersTo(page, "Tao Lin");
    await expect(table.getByRole("row").filter({ hasText: "Tao Lin" })).toBeVisible();

    await filterUsersTo(page, "Liu Min");
    const liuRow = table.getByRole("row").filter({ hasText: "Liu Min" });
    await liuRow.getByRole("button", { name: "查看 Liu Min 的成员资料" }).click();
    const liuDialog = page.getByRole("dialog", { name: "Liu Min · 成员资料" });
    const originalProfile = {
      name: await liuDialog.getByLabel("姓名", { exact: true }).inputValue(),
      title: await liuDialog.getByLabel("职务（选填）").inputValue()
    };
    const profileDialog = page.getByRole("dialog", { name: / · 成员资料$/ });
    for (const profile of [{ name: "Liu Min Updated", title: "Senior Engineer" }, originalProfile]) {
      await profileDialog.getByLabel("姓名", { exact: true }).fill(`  ${profile.name}  `);
      await profileDialog.getByLabel("职务（选填）").fill(`  ${profile.title}  `);
      const savedResponse = page.waitForResponse((response) => response.request().method() === "PATCH"
        && new URL(response.url()).pathname === "/api/v1/users/u-liu-min");
      await profileDialog.getByRole("button", { name: "保存基本资料", exact: true }).click();
      const response = await savedResponse;
      expect(response.status()).toBe(200);
      const saved = (await response.json()) as { item: { name: string; title: string } };
      expect(saved.item).toMatchObject(profile);
      await expect(profileDialog.getByRole("status")).toHaveText("成员资料已保存。");
      await expect(profileDialog.getByLabel("姓名", { exact: true })).toHaveValue(saved.item.name);
      await expect(profileDialog.getByLabel("职务（选填）")).toHaveValue(saved.item.title);
      await expect(profileDialog.getByRole("button", { name: "保存基本资料", exact: true })).toHaveCount(0);
      await profileDialog.getByRole("button", { name: "关闭", exact: true }).click();
      await expect(profileDialog).toHaveCount(0);
      await expect(page.getByRole("dialog", { name: "放弃未保存的更改？" })).toHaveCount(0);
      await liuRow.getByRole("button", { name: `查看 ${profile.name} 的成员资料` }).click();
    }
    await liuDialog.getByRole("tab", { name: "访问权限", exact: true }).click();
    await expect(liuDialog.getByRole("checkbox", { name: "软件开发" })).toBeChecked();
    await liuDialog.getByRole("button", { name: "关闭", exact: true }).click();
    await filterUsersTo(page, "Tao Lin");
    await table.getByRole("row").filter({ hasText: "Tao Lin" }).getByRole("button", { name: /：更多$/ }).click();
    await expect(page.getByRole("menuitem", { name: "启用", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");

    await filterUsersTo(page, "Xu Yun");
    const currentAdminRow = table.getByRole("row").filter({ hasText: "Xu Yun" });
    await currentAdminRow.getByRole("button", { name: "查看 Xu Yun 的成员资料" }).click();
    const currentAdminDialog = page.getByRole("dialog", { name: "Xu Yun · 成员资料" });
    await currentAdminDialog.getByRole("tab", { name: "访问权限", exact: true }).click();
    const ownAdminRole = currentAdminDialog.getByRole("checkbox", { name: "管理员", exact: true });
    const ownPlatformAdminRole = currentAdminDialog.getByRole("checkbox", { name: "平台超级管理员", exact: true });
    await expect(ownAdminRole).toBeChecked();
    await expect(ownPlatformAdminRole).toBeChecked();
    await expect(ownAdminRole).toBeEnabled();
    await ownAdminRole.uncheck();
    await expect(ownPlatformAdminRole).toBeEnabled();
    await ownAdminRole.check();
    await currentAdminDialog.getByRole("button", { name: "关闭", exact: true }).click();
    await currentAdminRow.getByRole("button", { name: /：更多$/ }).click();
    const selfDisable = page.getByRole("menuitem", { name: /^停用/ });
    await expect(selfDisable).toBeEnabled();
    await selfDisable.click();
    const selfDisableDialog = page.getByRole("dialog", { name: "确认停用用户" });
    await expect(selfDisableDialog).toContainText("操作成功后将退出当前账号。服务端会检查是否保留有效管理员。");
    await selfDisableDialog.getByRole("button", { name: "取消", exact: true }).click();
    await expect(selfDisableDialog).toHaveCount(0);

    await filterUsersTo(page, "Wang Jie");
    await table.getByRole("row").filter({ hasText: "Wang Jie" }).getByRole("button", { name: "查看 Wang Jie 的成员资料" }).click();
    const wangDialog = page.getByRole("dialog", { name: "Wang Jie · 成员资料" });
    await saveMemberOrganizationRoles(page, wangDialog, ["软件MDE"]);
    await expect(wangDialog.getByRole("checkbox", { name: "软件MDE" })).toBeChecked();
    await wangDialog.getByRole("button", { name: "关闭", exact: true }).click();

    const auditVisible = await apiExposesPermissionAudit(page, "u-wang-jie", "software-committer");
    if (!auditVisible && databaseUrl) {
      const { body } = await expectSuccessfulApiGet<{ items: AuditApiItem[] }>(page, "/api/v1/audit-events");
      expect(body.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "user-role-replace",
            action: "replace-roles",
            targetId: "u-wang-jie"
          })
        ])
      );
    }

    await setPrototypeRole(page, "Hardware User");
    await expect(page).toHaveURL(/\/parameter-home$/);
    await expect(page.getByRole("link", { name: "组织管理", exact: true })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "用户权限" })).toHaveCount(0);
    const deniedUsers = await page.request.get(apiRoute("/api/v1/users"), { headers: authHeadersForRole("hardware-user") });
    expect(deniedUsers.status()).toBe(403);
    await page.screenshot({ path: testInfo.outputPath("permissions-hardware-member-readonly-1440.png"), animations: "disabled" });

    await setPrototypeRole(page, "Admin");
    await page.goto("/organization/members");
    await expect(page.getByRole("region", { name: "用户权限" })).toBeVisible();

    await recordOperationEvidence({
      operationId: "PERM-GOV-001",
      title: "user governance admin only and self protection",
      status: "passed",
      page,
      testInfo,
      api: [summarizeApiResponse(deniedUsers, { method: "GET", path: "/api/v1/users", responseSummary: "non-Admin user directory denied with 403" })],
      notes: "Admin saw user governance and could prepare self-handoff with other active administrators. Self-disable confirmation explained sign-out and server-side administrator checks; cancelling retained the active account. Hardware User saw organization resource guidance without user governance and received 403 from the users API."
    });
  });

  test("lets Admin manage a non-self user in UI while denying non-Admin access", async ({ page }, testInfo) => {
    // @acceptance PERM-USER-MGMT-001
    // @operation PERM-USER-MGMT-001
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/organization/members");

    await expect(page.getByRole("region", { name: "用户权限" })).toBeVisible();
    const table = page.getByRole("table", { name: "组织成员" });
    await filterUsersTo(page, "Wang Jie");
    await table.getByRole("row").filter({ hasText: "Wang Jie" }).getByRole("button", { name: "查看 Wang Jie 的成员资料" }).click();
    const wangDialog = page.getByRole("dialog", { name: "Wang Jie · 成员资料" });
    await saveMemberOrganizationRoles(page, wangDialog, ["软件MDE"]);
    await expect(wangDialog.getByRole("checkbox", { name: "软件MDE" })).toBeChecked();
    await wangDialog.getByRole("button", { name: "关闭", exact: true }).click();

    await page.getByRole("button", { name: "添加成员" }).click();
    const directCreation = page.getByRole("button", { name: "直接创建账号", exact: true });
    if (await directCreation.isVisible()) await directCreation.click();
    const addUserDialog = page.getByRole("dialog", { name: "添加成员" });
    await expect(addUserDialog).toBeVisible();
    await addUserDialog.getByLabel("姓名").fill("Chen Rui");
    await addUserDialog.getByLabel("用户名").fill(createdAcceptanceUsername);
    await addUserDialog.getByLabel("职务").fill("Acceptance Test Engineer");
    await addUserDialog.getByLabel("初始密码").fill(acceptanceUserPassword);
    await addUserDialog.getByLabel("确认密码").fill(acceptanceUserPassword);
    await selectControlOption(addUserDialog.getByLabel("初始角色"), "software-user");
    await addUserDialog.getByRole("button", { name: "创建账号" }).click();
    await expect(addUserDialog).not.toBeVisible();

    await filterUsersTo(page, createdAcceptanceUsername);
    const chenRow = table.getByRole("row").filter({ hasText: createdAcceptanceUsername });
    await expect(chenRow).toBeVisible();
    await expect(chenRow).toContainText(createdAcceptanceUsername);
    await chenRow.getByRole("button", { name: "查看 Chen Rui 的成员资料" }).click();
    const chenDialog = page.getByRole("dialog", { name: "Chen Rui · 成员资料" });
    await chenDialog.getByRole("tab", { name: "访问权限", exact: true }).click();
    await expect(chenDialog.getByRole("checkbox", { name: "软件开发" })).toBeChecked();
    await chenDialog.getByRole("button", { name: "关闭", exact: true }).click();
    await chenRow.getByRole("button", { name: /：更多$/ }).click();
    await expect(page.getByRole("menuitem", { name: "停用", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");

    const usersApi = await expectSuccessfulApiGet<{ items: GovernedUserApiItem[] }>(page, "/api/v1/users");
    const createdUser = usersApi.body.items.find((user) => user.username === createdAcceptanceUsername);
    expect(createdUser).toBeTruthy();
    expect(createdUser).toMatchObject({
      name: "Chen Rui",
      username: createdAcceptanceUsername,
      isActive: true
    });
    expect(createdUser?.roles).toEqual(expect.arrayContaining([expect.objectContaining({ roleId: "software-user" })]));

    await seedDeletedUserHistory(createdUser!.id);
    const deleteResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "DELETE" &&
        new URL(response.url()).pathname === `/api/v1/users/${encodeURIComponent(createdUser!.id)}`
    );
    await chenRow.getByRole("button", { name: /：更多$/ }).click();
    await page.getByRole("menuitem", { name: "注销 Chen Rui" }).click();
    const deleteDialog = page.getByRole("dialog", { name: "确认注销用户" });
    await expect(deleteDialog).toContainText("业务与审计历史记录会保留");
    await expect(deleteDialog).toContainText("业务与审计历史记录会保留");
    await expect(deleteDialog).toContainText("既有历史署名不会改成接任者");
    await deleteDialog.getByRole("button", { name: "确认注销" }).click();
    const deleteResponse = await deleteResponsePromise;
    expect(deleteResponse.status()).toBe(204);
    await expect(deleteDialog).not.toBeVisible();
    await expect(chenRow).toHaveCount(0);

    await page.goto("/knowledge-admin");
    const retainedKnowledgeRow = page.getByRole("row").filter({ hasText: "Retained deleted-user knowledge" });
    await expect(retainedKnowledgeRow).toContainText(`创建人 ${createdUser!.name}`);
    await testInfo.attach("deleted-user-knowledge-attribution-1440", {
      body: await page.screenshot({ fullPage: true, animations: "disabled" }), contentType: "image/png"
    });

    await page.goto("/parameter-changes?scope=review&project=acceptance-delete-project&legacyRequest=acceptance-delete-init-review");
    const retainedInitializationRow = page.getByRole("row").filter({ hasText: "Deleted user initialization" });
    await expect(retainedInitializationRow).toContainText(createdUser!.name);
    await testInfo.attach("deleted-user-initialization-attribution-1440", {
      body: await page.screenshot({ fullPage: true, animations: "disabled" }), contentType: "image/png"
    });

    const usersAfterDeleteApi = await expectSuccessfulApiGet<{ items: GovernedUserApiItem[] }>(page, "/api/v1/users");
    expect(usersAfterDeleteApi.body.items.some((user) => user.id === createdUser!.id)).toBe(false);

    const auditApi = await expectSuccessfulApiGet<{ items: AuditApiItem[] }>(page, "/api/v1/audit-events");
    expect(auditApi.body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "user-create",
          action: "create",
          targetId: createdUser?.id
        }),
        expect.objectContaining({
          kind: "user-role-replace",
          action: "replace-roles",
          targetId: "u-wang-jie"
        }),
        expect.objectContaining({
          kind: "user-delete",
          action: "delete",
          targetId: createdUser?.id
        })
      ])
    );

    await page.goto("/organization/members");
    await setPrototypeRole(page, "Software User");
    await expect(page).toHaveURL(/\/parameter-home$/);
    await expect(page.getByRole("link", { name: "组织管理", exact: true })).toHaveCount(0);
    await expect(page.getByRole("table", { name: "组织成员" })).toHaveCount(0);

    const deniedDelete = await page.request.delete(apiRoute("/api/v1/users/u-wang-jie"), {
      headers: authHeadersForUser(
        acceptanceCast.liuMin.userId,
        acceptanceCast.liuMin.email,
        acceptanceCast.liuMin.name
      )
    });
    expect(deniedDelete.status()).toBe(403);

    await recordOperationEvidence({
      operationId: "PERM-USER-MGMT-001",
      title: "admin user management ui and non admin denial",
      status: "passed",
      page,
      testInfo,
      api: [
        summarizeApiResponse(usersApi.response, {
          method: "GET",
          path: "/api/v1/users",
          responseSummary: `created user ${createdUser?.id} listed with software-user role`
        }),
        summarizeApiResponse(auditApi.response, {
          method: "GET",
          path: "/api/v1/audit-events",
          responseSummary: "user-create, user-role-replace, and user-delete audit events visible"
        }),
        summarizeApiResponse(deleteResponse, {
          method: "DELETE",
          path: `/api/v1/users/${createdUser!.id}`,
          responseSummary: "204 permanent deletion"
        }),
        summarizeApiResponse(deniedDelete, {
          method: "DELETE",
          path: "/api/v1/users/u-wang-jie",
          responseSummary: "non-Admin deletion denied with 403"
        })
      ],
      db: [
        await deletedUserDbSummary({
          userId: createdUser!.id,
          userName: createdUser!.name,
          roleId: "software-user"
        })
      ],
      audit: [
        userAuditSummaryFor(auditApi.body.items, {
          kind: "user-create",
          targetId: createdUser!.id
        }),
        userAuditSummaryFor(auditApi.body.items, {
          kind: "user-role-replace",
          targetId: "u-wang-jie"
        }),
        userAuditSummaryFor(auditApi.body.items, {
          kind: "user-delete",
          targetId: createdUser!.id
        })
      ],
      notes:
        "Admin changed a non-self user's role, created a backend-governed user, and permanently deleted that user through the UI. The user and role rows were removed and live historical user associations detached; /knowledge-admin and /parameter-review retained the original creator and submitter names; and a non-Admin DELETE was denied with 403."
    });
  });

  test("lets Admin rename the home organization while denying non-Admin writes", async ({ page }, testInfo) => {
    // @acceptance ORG-ADMIN-RENAME-001
    // @operation ORG-ADMIN-RENAME-001
    await page.goto("/organization/settings");

    await expect(page.getByRole("region", { name: "组织档案" })).toBeVisible();
    const nameInput = page.getByLabel("显示名称");
    await expect(nameInput).toHaveValue("ChargeLab");
    const organizationId = page.getByRole("region", { name: "组织档案", exact: true }).locator("code");
    await expect(organizationId).toHaveText("org-chargelab");

    await page.route(/\/api\/v1\/organization(?:\?.*)?$/, async (route) => {
      if (route.request().method() === "PATCH") {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      await route.continue();
    });

    const renamed = `ChargeLab Acceptance ${Date.now()}`;
    await nameInput.fill(renamed);
    const renameResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" && new URL(response.url()).pathname === "/api/v1/organization"
    );
    await page.getByRole("button", { name: "保存组织名称", exact: true }).click();
    const renameResponse = await renameResponsePromise;
    expect(renameResponse.ok()).toBe(true);
    await expect(nameInput).toHaveValue(renamed);
    await expect(organizationId).toHaveText("org-chargelab");

    const orgApi = await expectSuccessfulApiGet<{ organization: { id: string; name: string; createdAt: string } }>(
      page,
      "/api/v1/organization"
    );
    expect(orgApi.body.organization).toMatchObject({ id: "org-chargelab", name: renamed });

    const meApi = await expectSuccessfulApiGet<{ organization: { id: string; name: string } }>(page, "/api/v1/me");
    expect(meApi.body.organization).toMatchObject({ id: "org-chargelab", name: renamed });

    const auditApi = await expectSuccessfulApiGet<{ items: AuditApiItem[] }>(page, "/api/v1/audit-events");
    expect(auditApi.body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "organization-update",
          action: "update",
          targetId: "org-chargelab"
        })
      ])
    );

    const restoreResponse = await page.request.patch(apiRoute("/api/v1/organization"), {
      headers: apiAuthorization ? { Authorization: apiAuthorization } : undefined,
      data: { name: "ChargeLab" }
    });
    expect(restoreResponse.ok()).toBe(true);

    const denied = await page.request.patch(apiRoute("/api/v1/organization"), {
      headers: authHeadersForUser(
        acceptanceCast.liuMin.userId,
        acceptanceCast.liuMin.email,
        acceptanceCast.liuMin.name
      ),
      data: { name: "Should Fail" }
    });
    expect(denied.status()).toBe(403);

    await recordOperationEvidence({
      operationId: "ORG-ADMIN-RENAME-001",
      title: "admin home organization rename and non admin denial",
      status: "passed",
      page,
      testInfo,
      api: [
        summarizeApiResponse(renameResponse, {
          method: "PATCH",
          path: "/api/v1/organization",
          responseSummary: "Admin rename completed before read-after-write verification"
        }),
        summarizeApiResponse(orgApi.response, {
          method: "GET",
          path: "/api/v1/organization",
          responseSummary: `home organization ${orgApi.body.organization.id} renamed`
        }),
        summarizeApiResponse(auditApi.response, {
          method: "GET",
          path: "/api/v1/audit-events",
          responseSummary: "organization-update audit event visible"
        }),
        summarizeApiResponse(denied, {
          method: "PATCH",
          path: "/api/v1/organization",
          responseSummary: "Software User rename rejected with 403"
        })
      ],
      db: databaseUrl
        ? [
            await withPgClient(async (client) => {
              const result = await client.query<{ id: string; name: string }>(
                `select id, name from organizations where id = $1`,
                ["org-chargelab"]
              );
              return {
                table: "organizations",
                predicate: "id=org-chargelab",
                observed: `name=${result.rows[0]?.name ?? "missing"}`,
                rowCount: result.rowCount ?? 0
              };
            })
          ]
        : undefined,
      audit: [
        userAuditSummaryFor(auditApi.body.items, {
          kind: "organization-update",
          targetId: "org-chargelab"
        })
      ],
      notes:
        "Admin renamed the home organization on /organization. Identifier stayed org-chargelab, /api/v1/me showed the new label, audit recorded organization-update, and Software User PATCH was rejected."
    });
  });

  test("protects API-mode user context with production bearer authentication", async ({ page }) => {
    test.skip(!databaseUrl, "DATABASE_URL is required to verify inactive API users.");

    const invalidResponse = await page.request.get(apiRoute("/api/v1/me"), {
      headers: { Authorization: "Bearer invalid.production-token" }
    });
    const invalidBody = (await invalidResponse.json()) as { error?: { code?: string; message?: string } };

    expect(invalidResponse.status()).toBe(401);
    expect(invalidBody.error).toMatchObject({
      code: "UNAUTHENTICATED"
    });

    test.skip(!apiAuthorization, "A production bearer token is required to verify API-mode protected access.");
    if (!apiAuthorization) throw new Error("A production bearer token is required after the skip guard.");

    const validResponse = await page.request.get(apiRoute("/api/v1/me"), {
      headers: { Authorization: apiAuthorization }
    });
    const validBody = (await validResponse.json()) as { user?: { id?: string; isActive?: boolean }; permissions?: string[] };

    expect(validResponse.ok()).toBe(true);
    expect(validBody.user).toMatchObject({ isActive: true });
    expect(validBody.permissions).toContain("admin:access");
  });
});
