import "./helpers/loadAcceptanceEnvironment";
import { expect } from "playwright/test";
import { catalogAppUrl, test } from "./helpers/catalogFixtureRuntime";

import { installBrowserDiagnostics, useBrowserDiagnostics } from "./helpers/browserDiagnostics";
import { collectProposalOperationTrace, startCatalogScenarioRuntime, verifyCommittedProposalResponseFailure, verifyRealProposalConflict } from "./helpers/catalogConcurrency";
import {
  assertNoPageOverflow,
  CATALOG_EXPECTED_API_FAILURES,
  CATALOG_PAGE_PATH,
  catalogJson,
  catalogPage,
  catalogScreenshot,
  catalogUiCopy,
  confirmGovernanceDialog,
  dismissXiaozeHint,
  signInCatalogActor,
  openCatalogAt,
  waitForCatalogState
} from "./helpers/catalogBrowser";
import { createBearerTokenForUser } from "./helpers/bearerAuth";
import {
  CATALOG_ORG_B,
  CATALOG_ORG_B_ADMIN,
  countProposals,
  countSubjectRegistrations,
  ingestOpenReview,
  type CatalogAcceptanceFixture
} from "./helpers/catalogEvidence";

test.use({ viewport: { width: 1440, height: 900 }, catalogRuntimeScope: import.meta.url });

useBrowserDiagnostics(test, { expectedApiFailures: CATALOG_EXPECTED_API_FAILURES });

/**
 * Retired in the issue #847 UI loop: the 定义修订 (definition proposal) panel was
 * removed from /parameter-admin/specs by product decision — definition changes now
 * happen in the definition editor dialog, and the toolbar no longer offers
 * 提出定义修订/提交修订/撤回修订. These proposal-surface journeys therefore have no
 * page to drive; they are kept as fixme with the reason instead of being deleted
 * silently. The governed proposal API itself is unchanged and still covered by the
 * server suites.
 */
let fixture: CatalogAcceptanceFixture;

test.describe("canonical parameter catalog negative and responsive contract", () => {
  test.beforeAll(async ({ catalogAcceptanceRuntime }) => {
    fixture = catalogAcceptanceRuntime.fixture;
  });
  test("preserves conflict input, refreshes evidence, and requires reconfirmation without partial writes", async ({
    page
  }, testInfo) => {
    // @acceptance PCAT-UI-10
    // @operation PCAT-CONFLICT-RECONFIRM-001
    const before = await countProposals(fixture.pool);
    await ingestOpenReview(fixture.pool, fixture.chain.pinF.id);
    await signInCatalogActor(page, "org-admin", `${CATALOG_PAGE_PATH}?catalogReleaseId=${fixture.chain.pinF.id}&review=open`);
    const queue = page.getByRole("dialog", { name: "待审核事项", exact: true });
    await expect(queue).toBeVisible();
    // The open review dialog removes the background catalog from the accessibility tree.
    await expect(page.getByRole("region", { name: "参数定义目录", includeHidden: true }))
      .toHaveAttribute("data-catalog-state", "empty", { timeout: 30_000 });
    await queue.getByRole("button", { name: "处理审核" }).first().click();
    const dialog = page.getByRole("dialog", { name: "处理审核" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("radio", { name: "标为范围外", exact: true }).check();
    const reason = dialog.getByRole("textbox", { name: "原因" });
    await reason.fill("op08 conflict keep this reason");
    let resolveRequests = 0;
    await page.route("**/parameter-review-items/**/resolve", async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      resolveRequests += 1;
      await route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "CONFLICT",
            message: "Catalog release drifted.",
            details: { reason: "release-drift" }
          }
        })
      });
    });
    await dialog.getByRole("button", { name: "继续确认" }).click();
    await confirmGovernanceDialog(page, "确认处理");
    await expect(page.locator("[data-preserve-input='true']")).toBeVisible();
    await expect(reason).toHaveValue("op08 conflict keep this reason");
    await expect(page.getByRole("alert")).toContainText("审核状态已变化");
    await expect(dialog.getByRole("button", { name: "刷新证据" })).toHaveCount(0);
    const refreshed = page.waitForResponse((response) => response.request().method() === "GET"
      && /\/parameter-review-items\/[^/?]+$/.test(new URL(response.url()).pathname));
    await dialog.getByRole("button", { name: "继续确认" }).click();
    expect((await refreshed).status()).toBe(200);
    const confirmation = page.getByRole("dialog", { name: "确认处理审核" });
    await expect(confirmation).toBeVisible();
    await expect(confirmation.getByRole("checkbox")).not.toBeChecked();
    await expect(reason).toHaveValue("op08 conflict keep this reason");
    expect(resolveRequests).toBe(1);
    await confirmation.getByRole("button", { name: "返回修改" }).click();
    const after = await countProposals(fixture.pool);
    expect(after).toBe(before);
    await page.unroute("**/parameter-review-items/**/resolve");
    await catalogScreenshot(page, testInfo, "pcat-ui-10-conflict");
  });

  test("resolves legacy bookmarks to exact mapped, gone, conflict, unknown, and scope-hidden outcomes", async ({
    page
  }, testInfo) => {
    // @acceptance PCAT-UI-11
    // @operation PCAT-LEGACY-LINK-001
    await page.route("**/api/v1/agent/xiaoze/suggest", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: '{"suggestions":[]}' })
    );
    const mapped = await catalogJson(
      page.request,
      "GET",
      `/api/v2/catalog/legacy-identifiers/parameter-spec/${fixture.legacy.mapped}`
    );
    expect(mapped.status).toBe(200);
    const mappedBody = mapped.body as { item: { disposition: string; target: { kind: string; id: string } } };
    expect(mappedBody.item.disposition).toBe("mapped");
    expect(mappedBody.item.target.kind).toBe("parameter-definition");
    expect(mappedBody.item.target.id).toBe(fixture.xDefinitionId);

    await openCatalogAt(page, "org-admin", `?spec=${fixture.legacy.mapped}`);
    await expect(page).toHaveURL(new RegExp(`definitionId=${fixture.xDefinitionId}`));
    await expect(page).not.toHaveURL(/[?&]spec=/);
    await expect(page.getByRole("region", { name: "定义详情" })).toContainText("iin_max");

    const gone = await catalogJson(
      page.request,
      "GET",
      `/api/v2/catalog/legacy-identifiers/parameter-spec/${fixture.legacy.gone}`
    );
    expect(gone.status).toBe(410);
    expect(JSON.stringify(gone.body)).not.toMatch(/archive-op08-gone|candidate/i);

    await page.setViewportSize({ width: 1440, height: 900 });
    await signInCatalogActor(
      page,
      "org-admin",
      `/parameters?project=${encodeURIComponent(fixture.archivedLinkProjectId)}&parameter=${encodeURIComponent(fixture.legacy.goneBinding)}`
    );
    await dismissXiaozeHint(page);
    const archivedNotice = page.locator(".parameter-archived-link-banner");
    await expect(archivedNotice).toBeVisible({ timeout: 30_000 });
    await expect(archivedNotice).toContainText("该参数旧链接已归档");
    await expect(archivedNotice).toContainText(fixture.legacy.goneBinding);
    await expect(archivedNotice).toContainText("legacy-id-archived");
    await expect(archivedNotice).not.toContainText(/迁移证据|migration-evidence/);
    await expect(archivedNotice).not.toContainText(/archive-op08-gone|candidate/i);
    await expect(page.getByRole("dialog", { name: /参数详情$/ })).toHaveCount(0);
    await assertNoPageOverflow(page);
    await catalogScreenshot(page, testInfo, "pcat-ui-11-archived-notice-desktop");
    await archivedNotice.getByRole("button", { name: "知道了" }).click();
    await expect(archivedNotice).toHaveCount(0);

    const scopeHidden = await catalogJson(
      page.request,
      "GET",
      `/api/v2/catalog/legacy-identifiers/project-parameter-binding/${fixture.legacy.goneBinding}`,
      { actor: "org-b-admin" }
    );
    expect(scopeHidden.status).toBe(404);
    expect(JSON.stringify(scopeHidden.body)).not.toContain(fixture.legacy.goneEvidenceId);

    const orgBAuthorization = createBearerTokenForUser(
      CATALOG_ORG_B_ADMIN.userId,
      CATALOG_ORG_B_ADMIN.email,
      CATALOG_ORG_B_ADMIN.name,
      CATALOG_ORG_B.id
    );
    expect(orgBAuthorization).not.toBeNull();
    const scopeHiddenResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname === `/api/v2/catalog/legacy-identifiers/project-parameter-binding/${fixture.legacy.goneBinding}` &&
        response.request().headers().authorization === orgBAuthorization
    );
    await signInCatalogActor(
      page,
      "org-b-admin",
      `/parameters?project=${encodeURIComponent(fixture.archivedLinkOrgBProjectId)}&parameter=${encodeURIComponent(fixture.legacy.goneBinding)}`
    );
    expect((await scopeHiddenResponse).status()).toBe(404);
    await expect(page.locator(".parameter-archived-link-banner")).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: /参数详情$/ })).toHaveCount(0);
    await expect(page.getByText(fixture.legacy.goneEvidenceId)).toHaveCount(0);

    const conflict = await catalogJson(
      page.request,
      "GET",
      `/api/v2/catalog/legacy-identifiers/parameter-spec/${fixture.legacy.conflict}`
    );
    expect(conflict.status).toBe(409);
    expect(JSON.stringify(conflict.body)).not.toMatch(/pdef_acme_power_iin_min|candidate/i);

    const unknown = await catalogJson(
      page.request,
      "GET",
      `/api/v2/catalog/legacy-identifiers/parameter-spec/${fixture.legacy.unknown}`
    );
    expect(unknown.status).toBe(404);

    const hidden = await catalogJson(
      page.request,
      "GET",
      `/api/v2/catalog/legacy-identifiers/parameter-spec/${fixture.legacy.scopeHidden}`
    );
    expect(hidden.status).toBe(404);
    expect(JSON.stringify(hidden.body)).not.toMatch(new RegExp(fixture.xDefinitionId));

    await page.goto(catalogAppUrl(`${CATALOG_PAGE_PATH}?spec=${fixture.legacy.unknown}`));
    await expect(catalogPage(page)).toHaveAttribute("data-catalog-state", /error|conflict|retired/);
    await expect(page.getByText("iin_max")).toHaveCount(0);
    await catalogScreenshot(page, testInfo, "pcat-ui-11-legacy");
  });

  test("refuses the guest Catalog page and governance writes while preserving authorized API reads", async ({
    page
  }, testInfo) => {
    // @acceptance PCAT-UI-12
    // @operation PCAT-AGENT-READONLY-001
    // This is the guest UI/API portion only. Actual Agent execution is covered
    // separately by server/modules/agent/xiaoze/catalogBoundary.integration.test.ts.
    const before = await countSubjectRegistrations(fixture.pool, fixture.organizationId, fixture.sensorSubjectId);
    await signInCatalogActor(page, "guest");
    await expect(page.getByRole("heading", { name: "无权访问该页面" })).toBeVisible();
    await expect(catalogPage(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: catalogUiCopy.actionLabels["register-subject"] })).toHaveCount(0);
    await expect(page.getByRole("button", { name: catalogUiCopy.actionLabels["accept-proposal"] })).toHaveCount(0);
    const read = await catalogJson(page.request, "GET", "/api/v2/catalog", { actor: "guest" });
    expect(read.status).toBe(200);
    const write = await catalogJson(page.request, "POST", `/api/v2/organizations/${fixture.organizationId}/subject-registrations`, {
      actor: "guest",
      headers: {
        "X-WiseEff-Catalog-Release": fixture.chain.pinF.id,
        "Idempotency-Key": `pcat-ui-12:${Date.now()}`,
        "X-WiseEff-Role": "platform-admin",
        "X-WiseEff-Organization": fixture.organizationId,
        "X-WiseEff-Actor-Kind": "org-admin"
      },
      data: { subjectId: fixture.sensorSubjectId, placement: { mode: "use-default" }, reason: "spoofed guest write" }
    });
    expect(write.status).toBe(403);
    const after = await countSubjectRegistrations(fixture.pool, fixture.organizationId, fixture.sensorSubjectId);
    expect(after).toBe(before);
    await catalogScreenshot(page, testInfo, "pcat-ui-12-guest");
  });

  test("replays identical API and mock catalog states without extra mock governance authority", async ({
    page,
    browser
  }, testInfo) => {
    // @acceptance PCAT-UI-13
    // @operation PCAT-ADAPTER-PARITY-001
    const collectDigest = async (target: typeof page, label: string) => {
      const region = catalogPage(target);
      await expect(region).toBeVisible({ timeout: 30_000 });
      await expect(region).toHaveAttribute("data-catalog-state", "ready");
      // The workspace pins the resolved catalog release into the URL and reloads
      // once. Wait for that settled second read so the digest cannot catch the
      // transient loading state of the pin commit.
      await expect(target).toHaveURL(/catalogReleaseId=/);
      await expect(region).toHaveAttribute("data-catalog-state", "ready");
      const state = await region.getAttribute("data-catalog-state");
      const actions = await target.locator("[data-catalog-action]").evaluateAll((nodes) =>
        nodes.map((node) => ({
          action: node.getAttribute("data-catalog-action"),
          disabled: (node as HTMLButtonElement).disabled,
          label: node.textContent?.trim()
        }))
      );
      const digest = { label, state, actions };
      await testInfo.attach(`pcat-ui-13-${label}`, {
        body: Buffer.from(JSON.stringify(digest, null, 2)),
        contentType: "application/json"
      });
      return digest;
    };

    await openCatalogAt(page, "org-admin", `?catalogReleaseId=${fixture.chain.pinC.id}`);
    const apiDigest = await collectDigest(page, "api-org-admin");
    expect(apiDigest.actions.some((action) => action.action === "accept-proposal")).toBe(false);
    // Registration is scoped to an explicitly selected unregistered subject.
    expect(apiDigest.actions.some((action) => action.action === "register-subject")).toBe(false);

    const mock = await startCatalogScenarioRuntime("mock");
    const mockPage = await browser.newPage();
    let outcome: "success" | "failure" = "failure";
    try {
      await mockPage.goto(`${mock.runtime.frontendUrl}${CATALOG_PAGE_PATH}`, { waitUntil: "domcontentloaded" });
      const mockDigest = await collectDigest(mockPage, "mock-admin");
      expect(mockDigest.state).toBe(apiDigest.state);
      // The mock frontend runs with `VITE_WISEEFF_RUNTIME_MODE=mock`, so it has no
      // authenticated session and therefore no `catalog:author`/`catalog:publish`
      // permission; the permission gate itself is asserted in
      // `src/features/parameter-catalog/CatalogPage.test.tsx`. The signed-in API
      // page may therefore additionally expose the permission-gated publication
      // actions. Every other action must still match exactly, in order, with the
      // same disabled state, and the mock must never expose authority that the
      // API session does not have.
      const publicationGatedActions = new Set([
        "preview-publication",
        "publish-publication",
        "review-high-risk-publication"
      ]);
      const apiActions = apiDigest.actions.map((action) => ({
        action: action.action,
        disabled: action.disabled
      }));
      const mockActions = mockDigest.actions.map((action) => ({
        action: action.action,
        disabled: action.disabled
      }));
      expect(mockActions).toEqual(
        apiActions.filter((action) => action.action === null || !publicationGatedActions.has(action.action))
      );
      const apiActionNames = new Set(apiActions.map((action) => action.action));
      expect(
        mockActions.filter((action) => action.action === null || !apiActionNames.has(action.action))
      ).toEqual([]);
      expect(
        apiActions
          .filter((action) => !mockActions.some((mockAction) => mockAction.action === action.action))
          .every((action) => action.action !== null && publicationGatedActions.has(action.action))
      ).toBe(true);
      await catalogScreenshot(mockPage, testInfo, "pcat-ui-13-mock");
      outcome = "success";
    } finally {
      await mockPage.close();
      await mock.pool.end();
      await mock.runtime.dispose(outcome);
    }
    await openCatalogAt(page, "org-admin", `?catalogReleaseId=${fixture.chain.pinC.id}&subjectId=${fixture.powerSubjectId}`);
    await waitForCatalogState(page, "unregistered");
    await expect(page.locator('[data-catalog-action="register-subject"]')).toBeVisible();
    await catalogScreenshot(page, testInfo, "pcat-ui-13-api");
  });
});

test.fixme("real sessions reject stale Proposal ETag and require explicit reconfirmation after refresh at PC 1440x900", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await verifyRealProposalConflict(page, testInfo);
});

test.fixme("replays the original committed Proposal after a verified response-phase failure", async ({ browser }, testInfo) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const diagnostics = installBrowserDiagnostics(page, testInfo, {
    expectedApiFailures: [...CATALOG_EXPECTED_API_FAILURES, { method: "POST", path: "/api/v2/catalog/definition-proposals", status: 503 }],
  });
  try {
    await verifyCommittedProposalResponseFailure(page, testInfo);
    diagnostics.assertNoBrowserDiagnosticsFailures();
  } finally {
    await page.close();
  }
});

test.fixme("compares API and product mock runtime after each actual Proposal browser operation", async ({ page }, testInfo) => {
  const api = await collectProposalOperationTrace(page, testInfo, "api");
  const mock = await collectProposalOperationTrace(page, testInfo, "mock");
  expect(mock).toEqual(api);
});

test.fixme("refreshes a real installer release drift before explicitly withdrawing the historical Proposal", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await verifyRealProposalConflict(page, testInfo, true);
});
