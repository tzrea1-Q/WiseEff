import { selectControlOption } from "./helpers/selectControl";
import "./helpers/loadAcceptanceEnvironment";
import { expect, test, type Page } from "playwright/test";

import { authHeadersForRole, signInBrowserAsRole } from "./helpers/bearerAuth";
import { useBrowserDiagnostics } from "./helpers/browserDiagnostics";
import { withPgClient } from "./helpers/database";
import { createPostgresDatabase } from "../../server/shared/database/client";
import { captureConfigurationSourceState } from "../../server/testing/parameterCatalog/configurationSource";
import {
  disposableRuntimeOutcomeFromTestInfo,
  type DisposablePostCutoverRuntime,
} from "./helpers/disposablePostCutoverRuntime";
import { CATALOG_EXPECTED_API_FAILURES } from "./helpers/catalogBrowser";
import { recordOperationEvidence } from "./helpers/operationEvidence";
import { dismissXiaozeToggleHint, prepareInteractionSurface } from "./helpers/interactionSurface";
import { apiRoute } from "./helpers/runtime";
import {
  assertPostCutoverIdentity,
  disposablePageUrl,
  integerCellTarget,
  numericCellDts,
  seedIsolatedBinding,
  startSwappedDisposablePostCutoverRuntime,
  type RestoreDisposablePostCutoverRuntime,
} from "./helpers/semanticBindingFixture";

test.use({ viewport: { width: 1440, height: 900 } });

useBrowserDiagnostics(test, {
  expectedApiFailures: [
    ...CATALOG_EXPECTED_API_FAILURES,
    { method: "GET", path: "/api/v2/catalog/subjects", status: 404 }
  ]
});

const projectId = "aurora";
const organizationId = "org-chargelab";
const databaseUrl = process.env.DATABASE_URL;
const importPropertyKey = "charge_voltage_limit_mv";

test.skip(!databaseUrl, "DATABASE_URL is required for disposable post-cutover import wizard acceptance.");

async function dismissXiaozeHint(page: Page) {
  await dismissXiaozeToggleHint(page);
}

test.describe("PARAM-ADMIN-002 parameter import wizard browser acceptance", () => {
  let disposableRuntime: DisposablePostCutoverRuntime;
  let restoreDisposable: RestoreDisposablePostCutoverRuntime | undefined;
  let sourceDatabase: ReturnType<typeof createPostgresDatabase> | undefined;

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    const baseDatabaseUrl = databaseUrl?.trim();
    if (!baseDatabaseUrl) {
      throw new Error("DATABASE_URL is required to create the disposable import-wizard post-cutover database.");
    }
    const started = await startSwappedDisposablePostCutoverRuntime(baseDatabaseUrl, {
      label: "imp_wizard",
      markerPurpose: "import-wizard"
    });
    disposableRuntime = started.runtime;
    restoreDisposable = started.restore;
    sourceDatabase = createPostgresDatabase(disposableRuntime.databaseUrl);
  });

  test.afterAll(async ({}, testInfo) => {
    test.setTimeout(60_000);
    await sourceDatabase?.close();
    await restoreDisposable?.(disposableRuntimeOutcomeFromTestInfo(testInfo));
  });

  test("runs the five-step import wizard through preview", async ({ page, request }, testInfo) => {
    // @acceptance PARAM-ADMIN-002
    // @operation PARAM-ADMIN-002
    test.setTimeout(180_000);
    const workflowStartedAt = new Date();

    await assertPostCutoverIdentity();
    expect(disposableRuntime.markerPurpose).toBe("import-wizard");

    const binding = await seedIsolatedBinding(request, {
      propertyKey: importPropertyKey,
      dts: numericCellDts(importPropertyKey, 2300),
      configSetName: "default",
      reason: "PARAM-ADMIN-002 disposable import wizard binding"
    });
    const bindingsRoute = `/api/v2/projects/${projectId}/parameter-bindings`;
    const beforeBindingsResponse = await request.get(apiRoute(bindingsRoute), { headers: authHeadersForRole("admin") });
    expect(beforeBindingsResponse.status(), await beforeBindingsResponse.text()).toBe(200);
    const beforeBindings = (await beforeBindingsResponse.json()).items;
    const beforeBinding = beforeBindings.find((item: { id: string }) => item.id === binding.bindingId);
    expect(beforeBinding).toBeTruthy();
    const beforeImport = await captureConfigurationSourceState(sourceDatabase!, { organizationId, projectId });
    const listed = await request.get(apiRoute(bindingsRoute), {
      headers: authHeadersForRole("admin")
    });
    expect(listed.ok(), await listed.text()).toBe(true);
    const listedBody = (await listed.json()) as {
      items: Array<{ id: string; propertyKey: string; rawValue: string; driverModule: string | null }>;
    };
    const seeded = listedBody.items.find((item) => item.id === binding.bindingId);
    expect(seeded, `missing hydrated binding ${binding.bindingId}`).toBeTruthy();
    expect(seeded!.driverModule).toBeTruthy();

    const importedCurrentValue = "<4350>";
    const importedRecommendedValue = "<4310>";
    expect(seeded!.rawValue).not.toBe(importedCurrentValue);

    const importPayload = JSON.stringify([
      {
        id: binding.bindingId,
        name: seeded!.propertyKey,
        module: seeded!.driverModule,
        risk: "High",
        unit: "mA",
        range: "4200 - 4500",
        currentValue: importedCurrentValue,
        recommendedValue: importedRecommendedValue,
        description: "Browser acceptance import wizard row"
      }
    ]);

    await signInBrowserAsRole(page, "admin", disposablePageUrl(disposableRuntime, "/parameter-admin/projects"));
    const openImport = page.getByRole("button", { name: "打开项目值批量导入" });
    await expect(openImport).toBeVisible({ timeout: 30_000 });
    await dismissXiaozeHint(page);
    await prepareInteractionSurface(page);
    await openImport.click();
    const wizard = page.getByRole("dialog", { name: "项目值批量导入" });
    await expect(wizard).toBeVisible();

    await expect(wizard.getByRole("heading", { level: 2, name: "项目值批量导入" })).toBeVisible();
    await expect(wizard.getByText("步骤 1 / 5", { exact: true })).toBeVisible();
    await expect(wizard.getByRole("region", { name: "选择来源与目标项目" })).toBeVisible();
    const projectSelect = wizard.getByRole("combobox", { name: "目标项目" });
    await expect(projectSelect).toBeVisible();
    await selectControlOption(projectSelect, projectId);
    await expect(projectSelect).toBeFocused();
    await projectSelect.press("ArrowDown");
    await expect(page.getByRole("dialog", { name: "目标项目选项" })).toBeVisible();
    await expect(page.getByRole("option", { name: "请选择目标项目" })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "目标项目选项" })).toBeHidden();
    await expect(wizard).toBeVisible();
    await expect(projectSelect).toBeFocused();
    await wizard.getByRole("button", { name: "粘贴 JSON / CSV / DTS 内容" }).click();
    const pasteDialog = page.getByRole("dialog", { name: "粘贴导入内容" });
    await expect(pasteDialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(pasteDialog).toBeHidden();
    await expect(wizard).toBeVisible();
    await expect(wizard.getByRole("button", { name: "粘贴 JSON / CSV / DTS 内容" })).toBeFocused();
    await wizard.getByRole("button", { name: "粘贴 JSON / CSV / DTS 内容" }).click();
    await pasteDialog.getByLabel("导入内容").fill(importPayload);
    await pasteDialog.getByRole("button", { name: "确认" }).click();
    await wizard.getByRole("button", { name: "下一步" }).click();

    const parseReport = wizard.getByRole("region", { name: "解析与校验" });
    await expect(parseReport).toBeVisible();
    await expect(parseReport).toContainText("总行数");
    await expect(parseReport).toContainText("1");
    await wizard.getByRole("button", { name: "下一步" }).click();

    const rowReview = wizard.getByRole("region", { name: "逐行核对" });
    await expect(rowReview).toBeVisible();
    await expect(rowReview).toContainText(seeded!.propertyKey);
    await wizard.getByRole("button", { name: "通过" }).click();
    await expect(wizard.getByRole("button", { name: "下一步" })).toBeEnabled();
    await wizard.getByRole("button", { name: "下一步" }).click();

    const batchPreview = wizard.getByRole("region", { name: "批次预览" });
    await expect(batchPreview).toBeVisible({ timeout: 30_000 });
    const previewRow = batchPreview.getByRole("row").filter({ hasText: seeded!.propertyKey });
    await expect(previewRow).toContainText("更新");
    await expect(previewRow.getByRole("checkbox", { name: `选择 ${seeded!.propertyKey}` })).toBeChecked();
    await expect(wizard.getByRole("button", { name: "下一步" })).toBeEnabled();
    await wizard.getByRole("button", { name: "下一步" }).click();

    const confirmApply = wizard.getByRole("region", { name: /确认(应用|暂存待提交)/ });
    await expect(confirmApply).toBeVisible();
    await expect(confirmApply).toContainText("AURORA");
    await expect(confirmApply).toContainText("更新");
    await confirmApply.getByRole("button", { name: /确认应用|暂存待提交/ }).click();
    const receipt = wizard.getByRole("region", { name: "导入处理回执" });
    await expect(receipt).toBeVisible({ timeout: 30_000 });
    await expect(wizard.getByText("导入处理完成", { exact: true })).toBeVisible();
    await expect(receipt.getByRole("heading", { name: "草稿已暂存", exact: true })).toBeVisible();
    await expect(receipt).toContainText("已暂存 1 条待提交草稿。当前值和源文件尚未改变");
    await expect(receipt).toContainText(seeded!.propertyKey);
    await expect(receipt.getByRole("list", { name: "本次选择的参数" }).getByRole("listitem"))
      .toHaveText([seeded!.propertyKey]);
    await expect(receipt.getByRole("button", { name: "查看草稿并继续提交审核", exact: true })).toBeVisible();
    await expect(receipt.locator("code")).toHaveText(/\S+/);
    const receiptBatchId = (await receipt.locator("code").textContent())!.trim();
    await expect(wizard.getByRole("button", { name: /^(确认应用|暂存待提交)$/ })).toHaveCount(0);
    await receipt.getByRole("button", { name: "完成", exact: true }).click();
    await expect(wizard).not.toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("dialog", { name: "退出批量导入向导？" })).toHaveCount(0);

    const applied = await withPgClient(async (client) => {
      const batchResult = await client.query<{
        id: string;
        status: string;
        summary: Record<string, number>;
        audit_id: string;
        audit_kind: string;
        audit_action: string;
        audit_target_id: string | null;
        audit_trace_id: string | null;
        audit_metadata: Record<string, unknown>;
      }>(
        `
        select
          b.id,
          b.status,
          b.summary,
          a.id as audit_id,
          a.kind as audit_kind,
          a.action as audit_action,
          a.target_id as audit_target_id,
          a.trace_id as audit_trace_id,
          a.metadata as audit_metadata
        from parameter_import_batches b
        left join audit_events a
          on a.organization_id = b.organization_id
         and a.kind = 'batch-import'
         and a.action in ('apply', 'preview', 'stage')
         and a.target_id = b.id
        where b.organization_id = $1
          and b.project_id = $2
          and b.source_name = 'pasted-import.txt'
          and b.created_at >= $3
        order by a.created_at desc
        limit 1
        `,
        [organizationId, projectId, workflowStartedAt]
      );
      const batch = batchResult.rows[0] ?? null;
      const audit = batch
        ? {
            id: batch.audit_id,
            kind: batch.audit_kind,
            action: batch.audit_action,
            target_id: batch.audit_target_id,
            trace_id: batch.audit_trace_id,
            metadata: batch.audit_metadata
          }
        : null;
      return {
        batch,
        audit,
      };
    });
    expect(applied.batch).toBeTruthy();
    expect(applied.batch!.id).toBe(receiptBatchId);
    expect(applied.batch).toMatchObject({ status: "staged", summary: { updated: 1 } });
    const afterBindingsResponse = await request.get(apiRoute(bindingsRoute), { headers: authHeadersForRole("admin") });
    expect(afterBindingsResponse.status(), await afterBindingsResponse.text()).toBe(200);
    expect((await afterBindingsResponse.json()).items, "staging must not change canonical Binding pins or effective values").toEqual(beforeBindings);
    const afterImport = await captureConfigurationSourceState(sourceDatabase!, { organizationId, projectId });
    expect(afterImport.bindings).toEqual(beforeImport.bindings);
    expect(afterImport.values).toEqual(beforeImport.values);
    expect(afterImport.history, "staging must not append committed value history").toEqual(beforeImport.history);
    const draftsResponse = await request.get(apiRoute(`/api/v2/projects/${projectId}/parameter-value-drafts`), {
      headers: authHeadersForRole("admin")
    });
    expect(draftsResponse.status(), await draftsResponse.text()).toBe(200);
    const drafts = (await draftsResponse.json()).items.filter((item: { bindingId: string }) => item.bindingId === binding.bindingId);
    expect(drafts, "canonical import must stage exactly one pinned tray draft").toHaveLength(1);
    expect(drafts[0]).toMatchObject({
      definitionId: beforeBinding.definitionId, targetValue: importedCurrentValue,
      sourcePinId: expect.any(String), candidateId: expect.any(String)
    });
    expect(afterImport.drafts.find((item) => item.id === drafts[0].id)?.target).toEqual(integerCellTarget("4350"));
    expect(applied.audit).toMatchObject({ kind: "batch-import", action: "stage", target_id: applied.batch!.id });

    await recordOperationEvidence({
      operationId: "PARAM-ADMIN-002",
      title: "parameter import wizard five-step preview flow",
      status: "passed",
      page,
      testInfo,
      assertions: ["ui", "audit"],
      db: [
        {
          table: "parameter_import_batches",
          predicate: `organizationId=${organizationId}; projectId=${projectId}; id=${applied.batch?.id}`,
          observed: `status=${applied.batch?.status}; updated=${applied.batch?.summary.updated ?? 0}`,
          rowCount: applied.batch ? 1 : 0
        },
        {
          table: "captureConfigurationSourceState value/history witness",
          predicate: `bindingId=${binding.bindingId}`,
          observed: `currentValueId=${beforeBinding.currentValueId}; unchanged=true; stagedDrafts=${drafts.length}`,
          rowCount: afterImport.values.filter((item) => item.bindingId === binding.bindingId).length
        }
      ],
      audit: [
        {
          id: applied.audit?.id,
          kind: applied.audit!.kind,
          action: applied.audit!.action,
          targetId: applied.audit?.target_id,
          requestId: applied.audit?.trace_id ?? undefined,
          metadataSummary: `batchId=${applied.batch?.id}; status=${applied.batch?.status}; bindingId=${binding.bindingId}`
        }
      ],
      notes: `Wizard staged the exact typed update for ${seeded!.propertyKey} on canonical Binding ${binding.bindingId}; current Project value and immutable history stayed unchanged pending review.`
    });
  });

  test("keeps unmatched import rows visible and ineligible instead of creating definitions", async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const unmatchedName = `t21_unmatched_ghost_param_${Date.now()}`;
    const unmatchedPayload = JSON.stringify([
      {
        name: unmatchedName,
        module: "Charging Policy",
        risk: "Low",
        unit: "mV",
        range: "0 - 1",
        currentValue: "<1>",
        recommendedValue: "<2>",
        description: "T2.1 unmatched import must not mint a Definition"
      }
    ]);

    await assertPostCutoverIdentity();
    await signInBrowserAsRole(page, "admin", disposablePageUrl(disposableRuntime, "/parameter-admin/projects"));
    const openImport = page.getByRole("button", { name: "打开项目值批量导入" });
    await expect(openImport).toBeVisible({ timeout: 30_000 });
    await dismissXiaozeHint(page);
    await prepareInteractionSurface(page);
    await openImport.click();
    const wizard = page.getByRole("dialog", { name: "项目值批量导入" });
    await expect(wizard).toBeVisible();
    await selectControlOption(wizard.getByRole("combobox", { name: "目标项目" }), projectId);
    await wizard.getByRole("button", { name: "粘贴 JSON / CSV / DTS 内容" }).click();
    const pasteDialog = page.getByRole("dialog", { name: "粘贴导入内容" });
    await pasteDialog.getByLabel("导入内容").fill(unmatchedPayload);
    await pasteDialog.getByRole("button", { name: "确认" }).click();
    await wizard.getByRole("button", { name: "下一步" }).click();

    const parseReport = wizard.getByRole("region", { name: "解析与校验" });
    await expect(parseReport).toBeVisible();
    const unmatchedSummary = parseReport.locator(".parameter-import-wizard-summary-item", { hasText: "未匹配（不会应用）" });
    await expect(unmatchedSummary).toBeVisible();
    await expect(unmatchedSummary.getByRole("definition")).toHaveText("1");
    await wizard.getByRole("button", { name: "下一步" }).click();

    const rowReview = wizard.getByRole("region", { name: "逐行核对" });
    await expect(rowReview).toBeVisible();
    const unmatchedCard = rowReview.getByRole("region", { name: `导入行 ${unmatchedName}` });
    await expect(unmatchedCard).toBeVisible();
    await expect(unmatchedCard.getByText("未匹配", { exact: true })).toBeVisible();
    await expect(unmatchedCard.getByText("不会应用")).toBeVisible();
    await expect(unmatchedCard.getByRole("status")).toContainText("导入不会创建定义或当前值");
    await expect(unmatchedCard.getByRole("button", { name: "预填并创建" })).toHaveCount(0);
    await expect(unmatchedCard.getByRole("button", { name: "通过" })).toHaveCount(0);
    const skipButton = unmatchedCard.getByRole("button", { name: "跳过" });
    await skipButton.focus();
    await expect(skipButton).toBeFocused();
    await expect(wizard.getByRole("button", { name: "下一步" })).toBeDisabled();

    await skipButton.click();
    await unmatchedCard.getByLabel("跳过原因").fill("T2.1 unmatched row is ineligible");
    await unmatchedCard.getByRole("button", { name: "确认跳过" }).click();
    await expect(wizard.getByRole("button", { name: "下一步" })).toBeEnabled();
    await wizard.getByRole("button", { name: "下一步" }).click();

    const batchPreview = wizard.getByRole("region", { name: "批次预览" });
    await expect(batchPreview).toBeVisible();
    await expect(batchPreview.getByRole("alert")).toContainText("没有可预览的导入项");
    await expect(wizard.getByRole("button", { name: "下一步" })).toBeDisabled();
    await expect(wizard.getByRole("button", { name: "确认应用" })).toHaveCount(0);

    const leftover = await withPgClient(async (client) => {
      const specs = await client.query<{ count: string }>(
        `select count(*)::text as count from parameter_specs where specification_key = $1`,
        [unmatchedName]
      );
      const batches = await client.query<{ count: string }>(
        `
        select count(*)::text as count
        from parameter_import_batches
        where organization_id = $1
          and project_id = $2
          and source_name = 'pasted-import.txt'
          and status = 'applied'
        `,
        [organizationId, projectId]
      );
      return { specCount: Number(specs.rows[0]?.count ?? 0), appliedCount: Number(batches.rows[0]?.count ?? 0) };
    });
    expect(leftover.specCount, "unmatched import must not mint a Definition").toBe(0);
    expect(leftover.appliedCount, "unmatched-only import must not apply a batch").toBe(0);

    await recordOperationEvidence({
      operationId: "PARAM-ADMIN-002",
      title: "unmatched import rows stay visible and do not mint definitions",
      status: "passed",
      page,
      testInfo,
      assertions: ["ui", "db"],
      db: [
        {
          table: "parameter_specs",
          predicate: `name=${unmatchedName}`,
          observed: `count=${leftover.specCount}`,
          rowCount: leftover.specCount
        }
      ],
      notes: "T21-12: unmatched preview is ineligible (不会应用); skip is the only action; empty preview stages zero drafts."
    });
  });
});
