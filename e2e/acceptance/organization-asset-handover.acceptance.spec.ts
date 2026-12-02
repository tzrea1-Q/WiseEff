import "./helpers/loadAcceptanceEnvironment";
import { randomUUID } from "node:crypto";
import { expect, test } from "playwright/test";
import { authHeadersForRole, authHeadersForUser, signInBrowserAsRole, signInBrowserAsUser } from "./helpers/bearerAuth";
import { seedAcceptanceRoleMatrix } from "./helpers/roleFixtures";
import { withPgClient } from "./helpers/database";
import { apiRoute } from "./helpers/runtime";
import { installBrowserDiagnostics, useBrowserDiagnostics } from "./helpers/browserDiagnostics";
import { prepareInteractionSurface } from "./helpers/interactionSurface";

test.use({ viewport: { width: 1440, height: 900 } });
useBrowserDiagnostics(test, { expectedApiFailures: [{ method: "GET", path: "/api/v1/knowledge/handovers", status: 503 }] });

test("takes over pending organization assets after departure and account deletion without transferring historical authorship", async ({ page, browser, contextOptions, baseURL, viewport }, testInfo) => {
  await seedAcceptanceRoleMatrix();
  const suffix = randomUUID().slice(0, 8), org = `handover-${suffix}`, departing = `departed-${suffix}`, successor = `successor-${suffix}`, title = `待交接知识-${suffix}`, feedbackTitle = `待交接反馈-${suffix}`, successorName = `接任工程师-${suffix}`;
  await withPgClient(async client => {
    await client.query("insert into organizations(id,name) values($1,'资产交接组织')", [org]);
    await client.query("insert into users(id,organization_id,name,title,is_active) values($1,$3,'原始作者','工程师',true),($2,$3,$4,'工程师',true)", [departing, successor, org, successorName]);
    for (const id of [departing, successor]) await client.query("insert into user_role_bindings(id,user_id,organization_id,role_id) values($1,$2,$3,'software-user')", [`role-${id}`, id, org]);
  });
  const headers = authHeadersForRole("platform-admin"), author = authHeadersForUser(departing, `${departing}@example.test`, "原始作者", org);
  const create = await page.request.post(apiRoute(`/api/v1/knowledge/entries?organizationId=${org}`), { headers: author, data: { title, contentForm: "markdown", tags: [], contentMarkdown: "离职前的组织业务草稿" } });
  expect(create.status(), await create.text()).toBe(201);
  const entry = (await create.json() as { item: { id: string } }).item;
  const feedback = await page.request.post(apiRoute(`/api/v1/product-feedback/drafts?organizationId=${org}`), { headers: author, data: { pageTitle: feedbackTitle, pagePath: "/knowledge", description: "原作者未提交的反馈" } });
  expect(feedback.status(), await feedback.text()).toBe(201);
  const feedbackId = (await feedback.json() as { item: { id: string } }).item.id;
  const batch = await page.request.post(apiRoute(`/api/v1/knowledge/imports?organizationId=${org}`), { headers: author, data: { tags: [] } });
  expect(batch.status()).toBe(201);
  const batchId = (await batch.json() as { item: { id: string } }).item.id;
  expect((await page.request.patch(apiRoute(`/api/v1/users/${departing}/activation?organizationId=${org}`), { headers, data: { isActive: false } })).status()).toBe(200);
  expect((await page.request.delete(apiRoute(`/api/v1/users/${departing}?organizationId=${org}`), { headers })).status()).toBe(204);
  let failList = true;
  await page.route(url => url.pathname === "/api/v1/knowledge/handovers", route => failList ? route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "INTERNAL_ERROR", message: "交接清单暂不可用" } }) }) : route.continue());
  await signInBrowserAsRole(page, "platform-admin", `/organization/members?organizationId=${org}`);
  await page.getByRole("link", { name: "业务交接", exact: true }).click();
  await expect(page.getByText("交接清单暂不可用", { exact: true })).toBeVisible(); failList = false;
  await page.getByRole("button", { name: "重试", exact: true }).click();
  const knowledge = page.getByRole("table", { name: "知识业务交接", exact: true }), feedbackTable = page.getByRole("table", { name: "反馈业务交接", exact: true });
  let row = knowledge.getByRole("row").filter({ hasText: title });
  await expect(row).toContainText("待交接"); await expect(feedbackTable).toContainText(feedbackTitle);
  await expect(feedbackTable).toContainText("原作者未提交的反馈");
  await expect(feedbackTable).toContainText(feedbackId);
  await page.screenshot({ path: testInfo.outputPath("organization-assets-pending-1440.png"), animations: "disabled" });
  await row.getByRole("button", { name: "继续处理", exact: true }).click();
  let editor = page.getByRole("dialog", { name: "编辑知识条目", exact: true });
  await editor.getByLabel("Markdown 内容", { exact: true }).fill("管理员先接管未分配的草稿");
  await editor.getByRole("button", { name: "保存为新修订", exact: true }).click(); await expect(editor).toHaveCount(0);
  await row.getByRole("button", { name: /更多$/ }).click(); await page.getByRole("menuitem", { name: "指定接任者", exact: true }).click();
  const assignment = page.getByRole("dialog", { name: "指定接任者", exact: true });
  await expect(assignment.getByRole("button", { name: "保存交接", exact: true })).toBeDisabled();
  await assignment.getByRole("combobox", { name: "接任者", exact: true }).click(); await page.getByRole("option", { name: successorName, exact: true }).click();
  await page.screenshot({ path: testInfo.outputPath("organization-assets-assignment-1440.png"), animations: "disabled" });
  await assignment.getByRole("button", { name: "保存交接", exact: true }).click(); await expect(assignment).toHaveCount(0); await expect(row).toHaveCount(0);
  await page.getByRole("checkbox", { name: "仅显示待交接", exact: true }).uncheck(); row = knowledge.getByRole("row").filter({ hasText: title }); await expect(row).toContainText(successorName);
  await feedbackTable.getByRole("row").filter({ hasText: feedbackTitle }).getByRole("button", { name: "继续处理", exact: true }).click();
  const compose = page.getByRole("dialog", { name: "问题反馈", exact: true });
  await compose.getByRole("textbox", { name: /描述/ }).fill("管理员接管后仍然保持为草稿");
  await compose.getByRole("button", { name: "保存草稿", exact: true }).click();
  await compose.getByRole("button", { name: "关闭", exact: true }).last().click(); await expect(compose).toHaveCount(0);
  const importRow = knowledge.getByRole("row").filter({ hasText: "未完成导入" }); await importRow.getByRole("button", { name: "继续处理", exact: true }).click();
  const report = page.getByRole("dialog", { name: "批量导入", exact: true }); await report.getByRole("button", { name: "完成批次汇总", exact: true }).click(); await report.getByRole("button", { name: "关闭", exact: true }).click();
  // A successor has separate browser storage; signing in must not replace the administrator's token.
  const successorContext = await browser.newContext({ ...contextOptions, baseURL, viewport });
  try {
    const successorPage = await successorContext.newPage();
    const successorDiagnostics = installBrowserDiagnostics(successorPage, testInfo);
    await signInBrowserAsUser(successorPage, successor, `${successor}@example.test`, successorName, `/knowledge?entryId=${entry.id}`, org);
    const detail = successorPage.getByRole("dialog", { name: `${title} 草稿 手动编写`, exact: true });
    await expect(detail).toBeVisible(); await detail.getByRole("button", { name: "编辑", exact: true }).click();
    editor = successorPage.getByRole("dialog", { name: "编辑知识条目", exact: true });
    await editor.getByLabel("Markdown 内容", { exact: true }).fill("接任者继续完成工作"); await editor.getByRole("button", { name: "保存为新修订", exact: true }).click(); await expect(editor).toHaveCount(0);
    await prepareInteractionSurface(successorPage); await successorPage.screenshot({ path: testInfo.outputPath("organization-assets-successor-1440.png"), animations: "disabled" });
    await withPgClient(async client => {
      const knowledgeRow = (await client.query("select organization_id,created_by_user_id,responsible_user_id,historical_attribution,head_revision_number from knowledge_entries where id=$1", [entry.id])).rows[0];
      expect(knowledgeRow).toMatchObject({ organization_id: org, created_by_user_id: null, responsible_user_id: successor, head_revision_number: 3, historical_attribution: { actors: { created_by_user_id: { id: departing, name: "原始作者" } } } });
      expect((await client.query("select description,submitted_at from product_feedback where id=$1", [feedbackId])).rows[0]).toEqual({ description: "管理员接管后仍然保持为草稿", submitted_at: null });
      expect((await client.query("select completed_at is not null as completed from knowledge_import_batches where id=$1", [batchId])).rows[0]).toEqual({ completed: true });
    });
    successorDiagnostics.assertNoBrowserDiagnosticsFailures();
  } finally { await successorContext.close(); }
});
