import { expect, test, type Page } from "playwright/test";
import {
  cleanupQualityVisualReviewFixture,
  closeXiaozePopupIfOpen,
  dismissCopilotDevOverlays,
  dismissXiaozeToggleHintIfPresent,
  expectUsablePage,
  focusViaKeyboard,
  openXiaozePopup,
  prepareInteractionSurface,
  seedQualityRuntime,
  seedQualityVisualReviewFixture,
  settleAppToasts,
  settleQualityRoute,
  settleXiaozePopupClosed,
  stableMasks,
  stabilizeOrganizationVisualClock,
  visualReviewFixtureAllowed,
  waitForFontsAndNextPaint
} from "./helpers";
import {
  annotateFailureRoute,
  VISUAL_INTERACTION_FAILURE_ROUTE,
  VISUAL_XIAOZE_FAILURE_ROUTE
} from "../shared/failureRouteMetadata";
import { signInBrowserAsRole } from "../acceptance/helpers/bearerAuth";

const allowVisualReviewFixture = visualReviewFixtureAllowed();

const archetypeVisualPaths = new Set<string>([
  "/parameters",
  "/parameter-admin/projects",
  "/parameter-home",
  "/organization",
  "/parameter-changes?scope=review"
]);

const stableRoutes = [
  { path: "/", name: "home-shell" },
  { path: "/parameters", name: "parameters-workbench" },
  { path: "/parameter-changes?scope=review", name: "parameter-review-workbench" },
  { path: "/parameter-admin", name: "parameter-admin-workbench" },
  { path: "/parameter-admin/projects", name: "projects-admin-list" },
  { path: "/logs", name: "logs-workbench" },
  { path: "/debugging", name: "debugging-simulator" },
  { path: "/organization", name: "organization" },
  { path: "/organization/members", name: "organization-members" },
  // FA-25 expansion: dashboard, config workbench deep link, API-mode reload
  // workbench, feedback triage, and node debugging join the visual gate.
  { path: "/parameter-home", name: "parameter-home-workbench" },
  { path: "/parameter-admin/projects/aurora/configuration", name: "project-configuration-workbench" },
  { path: "/dts-reload", name: "dts-reload-workbench" },
  { path: "/feedback-admin", name: "feedback-admin-workbench" },
  { path: "/node-debugging", name: "node-debugging-workbench" }
] as const;

async function expectLocalizedVisualReviewFixture(page: Page) {
  const title = "将 Aurora 电池 CCCV 起始电压从 4500 调整为 4600";
  const queue = page.getByRole("table", { name: "审阅队列" });
  const request = queue.getByRole("row").filter({ hasText: title });
  await expect(request).toHaveCount(1);
  await request.getByRole("button", { name: `cccv_0，查看 ${title} 提交详情`, exact: true }).click();
  await expect(request).toHaveAttribute("aria-selected", "true");
  const review = page.getByRole("complementary", { name: "审阅详情" });
  await expect(review.getByRole("heading", { name: "cccv_0", exact: true })).toBeVisible();
  await expect(review.getByText(`修改原因：${title}`, { exact: true })).toBeVisible();
  await expect(review.getByRole("region", { name: "固定源修改片段" }).locator('[data-kind="add"] code')).toContainText("<4600 0>");
  const queuePanel = page.getByRole("region", { name: "审阅队列", exact: true });
  const queueHeight = await queuePanel.evaluate(element => element.clientHeight);
  const detailHeight = await review.evaluate(element => element.clientHeight);
  await review.getByText("查看完整源文件", { exact: true }).click();
  await expect(review.getByLabel("固定源变更前")).toContainText("<4500 0>");
  await expect(review.getByLabel("固定源变更后")).toContainText("<4600 0>");
  await expect.poll(() => review.evaluate(element => element.clientHeight)).toBeGreaterThan(detailHeight);
  expect(await queuePanel.evaluate(element => element.clientHeight)).toBe(queueHeight);
  await review.getByText("查看完整源文件", { exact: true }).click();
  const main = page.locator("main, .main-content").first();
  await main.evaluate(element => element.scrollTo({ top: 0, behavior: "instant" }));
  await expect(page.getByRole("tab", { name: "待处理", exact: true })).toBeInViewport();
  const provenance = review.locator("details").filter({ has: page.getByText("溯源信息", { exact: true }) });
  await expect(provenance).toHaveCount(1);
  await expect(provenance).toHaveJSProperty("open", false);
  for (const label of ["请求 ID", "bindingId", "sourcePinId", "candidateId"]) {
    await expect(review.getByRole("term").filter({ hasText: new RegExp(`^${label}$`) })).toHaveCount(0);
  }
  const requestId = new URL(page.url()).searchParams.get("request") ?? "";
  expect(requestId).not.toBe("");
  await expect(review).not.toContainText(requestId);
}

test.describe("M5.11 visual quality gate", () => {
  test.beforeAll(() => {
    seedQualityRuntime();
    if (allowVisualReviewFixture) {
      seedQualityVisualReviewFixture();
    }
  });

  test.afterAll(() => {
    if (allowVisualReviewFixture) {
      cleanupQualityVisualReviewFixture();
    }
  });

  for (const { route, theme } of stableRoutes.flatMap((route) =>
    (archetypeVisualPaths.has(route.path) ? ["light", "dark"] as const : ["light"] as const)
      .map((theme) => ({ route, theme }))
  )) {
    test(`keeps stable visual baseline for ${route.path} (${theme})`, async ({ page }) => {
      test.skip(
        route.path === "/parameter-changes?scope=review" && !allowVisualReviewFixture,
        "planned target-synthetic skip: populated review visual requires an explicitly isolated fixture database"
      );
      if (route.path === "/organization") {
        await stabilizeOrganizationVisualClock(page);
      }
      if (route.path === "/parameter-changes?scope=review" && allowVisualReviewFixture) {
        await signInBrowserAsRole(page, "software-committer", `${route.path}&project=aurora`);
      } else {
        await test.step("quality:navigation", () => page.goto(route.path));
      }
      await test.step("quality:readiness", () => expectUsablePage(page));
      await test.step("quality:readiness", () => settleQualityRoute(page, route.path));
      if (route.path === "/organization") {
        await test.step("quality:readiness", () =>
          expect(page.getByRole("region", { name: "ChargeLab概览", exact: true })).toBeVisible());
      }
      await test.step("quality:readiness", () => closeXiaozePopupIfOpen(page));
      await test.step("quality:readiness", () => settleXiaozePopupClosed(page));
      await test.step("quality:readiness", () => dismissXiaozeToggleHintIfPresent(page));
      if (route.path === "/") {
        await dismissCopilotDevOverlays(page);
      }
      await test.step("quality:readiness", () => settleAppToasts(page));
      if (route.path === "/parameters") {
        const moduleTree = page.getByRole("tree", { name: "业务模块树" });
        await expect(moduleTree.getByRole("treeitem").first()).toBeVisible();
        await expect(
          page.locator('.dts-parameter-workbench-table__body [role="row"]').first()
        ).toBeVisible();
      }
      if (route.path === "/parameter-changes?scope=review") {
        await expectLocalizedVisualReviewFixture(page);
      }
      if (route.path === "/parameter-admin/projects") {
        await expect(page.getByRole("table", { name: "项目管理列表" }).getByRole("row").filter({ hasText: "aurora" })).toBeVisible();
      }
      await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
      await test.step("quality:readiness", () => waitForFontsAndNextPaint(page));

      const masks = await stableMasks(page, route.path);
      if (route.path === "/parameter-admin/projects" || route.path === "/feedback-admin") {
        const mask = masks.at(-1)!;
        await expect(mask.first()).toBeVisible();
        await expect(mask).toHaveCount(route.path === "/parameter-admin/projects" ? 3 : 1);
        for (const cell of await mask.all()) {
          await expect(cell).toBeVisible();
        }
      }
      if (route.path === "/parameter-changes?scope=review") {
        // Processing timestamps are inside the closed record disclosure.
        expect(masks.slice(-1)).toHaveLength(1);
        for (const mask of masks.slice(-1)) {
          await expect(mask).toHaveCount(1);
          await expect(mask).toBeVisible();
        }
      }
      await test.step("quality:capture", () => expect(page.locator("main, .main-content").first()).toHaveScreenshot(`${route.name}${theme === "dark" ? "-dark" : ""}.png`, {
        mask: masks
      }));
    });
  }

  test("keeps stable visual baseline for the Xiaoze popup", async ({ page }, testInfo) => {
    annotateFailureRoute(testInfo, VISUAL_XIAOZE_FAILURE_ROUTE);
    const popup = await openXiaozePopup(page);
    // The modeless popup captures its background too. Wait for the business
    // registry and select one seeded Binding so random IDs cannot reorder it.
    await expect(page.getByRole("tree", { name: "业务模块树" }).getByRole("treeitem", { name: /Battery Gauge/ })).toBeVisible();
    await page.getByRole("searchbox", { name: "搜索 DTS 参数" }).fill("battery_board_type");
    const rows = page.locator('.dts-parameter-workbench-table__body [role="row"]');
    await expect(rows).toHaveCount(1);
    await expect(rows.first().getByText("battery_board_type", { exact: true })).toBeVisible();
    await expect(rows.first().locator('[data-label="所属模块"]').getByText("Battery Gauge", { exact: true })).toBeVisible();
    await page.getByRole("searchbox", { name: "搜索 DTS 参数" }).blur();
    await test.step("quality:readiness", () => settleAppToasts(page));

    await test.step("quality:capture", () => { return expect.soft(popup).toHaveScreenshot("xiaoze-popup-open.png"); });

    const dragHandle = page.getByRole("button", { name: "拖动小泽窗口" });
    const handleBox = await dragHandle.boundingBox();
    if (!handleBox) {
      throw new Error("Xiaoze drag handle has no visual bounding box.");
    }
    await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(handleBox.x - 180, handleBox.y + 100, { steps: 8 });
    await page.mouse.up();
    await expect(page.getByRole("button", { name: "恢复小泽默认位置和大小" })).toBeVisible();
    await test.step("quality:capture", () => expect.soft(popup).toHaveScreenshot("xiaoze-popup-moved.png", { maxDiffPixelRatio: 0.05 }));
  });
});

/**
 * FA-25 interaction-state snapshots: hover / focus-visible states of the
 * shared Button, ModalDialog, and DataTable primitives. All states are staged
 * on /organization/members because that route hosts every primitive on seeded,
 * deterministic data (it already carries an unmasked full-page baseline).
 * Element-level shots target stable containers (toolbar strip, header row)
 * rather than the control itself so the 2px/2px-offset `--ring` outline is
 * not clipped by the element's own bounding box.
 */
test.describe("M5.11 interaction-state visual gate", () => {
  test.beforeAll(() => {
    seedQualityRuntime();
  });

  async function openUserPermissions(page: Page) {
    await test.step("quality:navigation", () => page.goto("/organization/members"));
    await test.step("quality:readiness", () => expectUsablePage(page));
    await test.step("quality:readiness", () => prepareInteractionSurface(page));
    await expect(page.getByRole("table", { name: "组织成员" })).toBeVisible({ timeout: 20_000 });
    await test.step("quality:readiness", () => settleAppToasts(page));
  }

  async function expectProductionFirstUser(page: Page) {
    const firstRow = page.getByRole("table", { name: "组织成员" }).locator("tbody tr").first();
    await expect(firstRow).toContainText("Chen Na");
    await expect(firstRow).toContainText("chen.na");
    await expect(firstRow).not.toContainText("chen@chargelab.cn");
    return firstRow;
  }

  test("captures the primary button hover state", async ({ page }, testInfo) => {
    annotateFailureRoute(testInfo, VISUAL_INTERACTION_FAILURE_ROUTE);
    await openUserPermissions(page);

    const addUser = page.getByRole("button", { name: "添加成员", exact: true });
    await addUser.hover();

    const toolbar = page.locator(".user-permissions-toolbar");
    await expect(toolbar.getByRole("button", { name: "添加成员", exact: true })).toBeVisible();
    await test.step("quality:capture", async () => expect(toolbar).toHaveScreenshot("state-button-primary-hover.png", {
      mask: await stableMasks(page)
    }));
  });

  test("captures the primary button keyboard focus-visible state", async ({ page }, testInfo) => {
    annotateFailureRoute(testInfo, VISUAL_INTERACTION_FAILURE_ROUTE);
    await openUserPermissions(page);

    const addUser = page.getByRole("button", { name: "添加成员", exact: true });
    await focusViaKeyboard(page, addUser);

    const toolbar = page.locator(".user-permissions-toolbar");
    await expect(toolbar.getByRole("button", { name: "添加成员", exact: true })).toBeFocused();
    await test.step("quality:capture", async () => expect(toolbar).toHaveScreenshot("state-button-primary-focus-visible.png", {
      mask: await stableMasks(page)
    }));
  });

  test("captures the ModalDialog open state with backdrop", async ({ page }, testInfo) => {
    annotateFailureRoute(testInfo, VISUAL_INTERACTION_FAILURE_ROUTE);
    await openUserPermissions(page);

    await page.getByRole("button", { name: "添加成员", exact: true }).click();
    const directCreate = page.getByRole("button", { name: "直接创建账号", exact: true });
    if (await directCreate.count()) await directCreate.click();
    await expect(page.getByRole("dialog", { name: "添加成员", exact: true })).toBeVisible();
    await expect(page.locator(".modal-backdrop")).toBeVisible();
    // Full-page shot includes sidebar/title chrome; wait out the API sync banner
    // (not aria-live, so stableMasks will not cover it) and CJK font swap.
    await expect(page.locator(".api-runtime-sync-banner")).toHaveCount(0, { timeout: 20_000 });
    await test.step("quality:readiness", () => settleAppToasts(page));
    await test.step("quality:readiness", () => waitForFontsAndNextPaint(page));

    await test.step("quality:capture", async () => expect(page).toHaveScreenshot("state-dialog-modal-open.png", {
      mask: await stableMasks(page)
    }));
  });

  test("captures the data-table row hover state", async ({ page }, testInfo) => {
    annotateFailureRoute(testInfo, VISUAL_INTERACTION_FAILURE_ROUTE);
    await openUserPermissions(page);

    const firstRow = await expectProductionFirstUser(page);
    // Hover the first (user) cell: the row background still activates via
    // `tbody tr:hover`, while the role-select cell's capability tooltip
    // (mouseenter on the role control) stays closed.
    await firstRow.locator("td").first().hover();

    await test.step("quality:capture", async () => expect(firstRow).toHaveScreenshot("state-table-row-hover.png", {
      mask: await stableMasks(page)
    }));
  });

  test("captures the data-table sort header keyboard focus state", async ({ page }, testInfo) => {
    annotateFailureRoute(testInfo, VISUAL_INTERACTION_FAILURE_ROUTE);
    await openUserPermissions(page);

    const table = page.getByRole("table", { name: "组织成员" });
    await expectProductionFirstUser(page);
    const sortButton = table.getByRole("button", { name: "用户", exact: true });
    await focusViaKeyboard(page, sortButton);
    await expect(table.locator("thead th").first()).toHaveAttribute("aria-sort", "ascending");

    await test.step("quality:capture", async () => expect(table.locator("thead tr")).toHaveScreenshot("state-table-sort-header-focus.png", {
      mask: await stableMasks(page)
    }));
  });
});
