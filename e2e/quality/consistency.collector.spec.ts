import { expect, test } from "playwright/test";
import { collectConsistencyMeasurements } from "./consistency-collector";
import { installConsistencyReadGuard } from "./consistency";
import { requirePrimaryActionColors } from "./primary-color";
import { requireViewSwitchStyles } from "./view-switch";
import { dismissXiaozeToggleHintIfPresent, expectUsablePage, prepareInteractionSurface, settleQualityRoute, waitForFontsAndNextPaint } from "./helpers";
import { requireReviewInboxStructure } from "./consistency-assertions";

test("settles the hint when a dialog hides it during dismissal", async ({ page }) => {
  await page.setContent(`<style>
    body:has([role="dialog"]) .xiaoze-toggle-hint { visibility: hidden; }
    .xiaoze-toggle-hint { animation: moving 5s linear infinite; }
    @keyframes moving { from { transform: translateX(0); } to { transform: translateX(100px); } }
  </style>
  <span data-testid="xiaoze-toggle-hint-readiness" data-state="revealed" hidden></span>
  <div class="xiaoze-toggle-hint" data-testid="xiaoze-toggle-hint"><button aria-label="不再提示">×</button></div>`);
  await page.evaluate(() => setTimeout(() => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.append(dialog);
  }, 200));
  await dismissXiaozeToggleHintIfPresent(page);
  await expect(page.getByRole("dialog")).toBeAttached();
  await expect(page.getByTestId("xiaoze-toggle-hint")).toBeHidden();
  await page.setContent(`<span data-testid="xiaoze-toggle-hint-readiness" data-state="revealed" hidden></span>
    <div data-testid="xiaoze-toggle-hint"><button aria-label="不再提示" onclick="this.parentElement.remove(); document.querySelector('[data-testid=xiaoze-toggle-hint-readiness]').dataset.state = 'suppressed'">×</button></div>`);
  await dismissXiaozeToggleHintIfPresent(page);
  await expect(page.getByTestId("xiaoze-toggle-hint-readiness")).toHaveAttribute("data-state", "suppressed");
  await expect(page.getByTestId("xiaoze-toggle-hint")).toBeHidden();
  await page.setContent(`<span data-testid="xiaoze-toggle-hint-readiness" data-state="revealed" hidden></span>
    <div data-testid="xiaoze-toggle-hint"><button aria-label="不再提示">×</button></div>
    <div style="position:fixed;inset:0"></div>`);
  await expect(dismissXiaozeToggleHintIfPresent(page)).rejects.toThrow();
  await expect(page.getByTestId("xiaoze-toggle-hint")).toBeVisible();
});

test("measures only the active governance task and keeps historical counts and empty states", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const task of [
    '<li data-canonical-subject-id="subject-one">规范主体</li>',
    '<li class="canonical-driver-discovery__item">发现记录</li>',
    '<table><tbody><tr><td>历史注册记录</td></tr></tbody></table>',
    '<p role="status" style="margin: 0">当前范围没有来源观察记录。</p>'
  ]) {
    await test.step("quality:navigation", () => page.setContent(`<style>
      .navigator-workbench__task > div:not([hidden]) { position: absolute; top: 240px; left: 600px; width: 600px; }
      .module-attribution-tree__count { display: block; }
    </style>
    <main><div class="parameter-module-mapping-panel"><div class="navigator-workbench" data-workbench-page="module-governance">
      <div class="navigator-workbench__body">
        <section class="navigator-workbench__navigator"><div class="navigator-workbench__navigation">
          <ul role="tree"><li role="treeitem" aria-level="1"><span class="module-attribution-tree__label">充电驱动</span>
            <span class="module-attribution-tree__count">14 定义</span></li></ul>
        </div></section>
        <section class="navigator-workbench__task"><div hidden><li data-canonical-subject-id="hidden-subject">隐藏主体</li></div>
          <div>${task}</div></section>
      </div>
    </div></div></main>`));
    const measurements = await test.step("quality:capture", () => page.evaluate(collectConsistencyMeasurements));
    expect(measurements.navigatorWorkbenches).toHaveLength(1);
    const measurement = measurements.navigatorWorkbenches[0];
    expect(measurement.firstRow?.left).toBeGreaterThanOrEqual(600);
    expect(measurement.firstRow?.left).toBeLessThan(610);
    expect(measurement.firstRow?.top).toBeGreaterThanOrEqual(240);
    expect(measurement.firstRow?.top).toBeLessThan(250);
    expect(measurement.firstRowClip?.width).toBe(measurement.firstRow?.width);
    expect(measurement.navigatorCounts.map((count) => count.text)).toEqual(["14 定义"]);
    expect(measurements.moduleTreeLabels).toEqual([
      expect.objectContaining({ depth: 1 })
    ]);
  }
});

test("resolves root switch signatures and catches scoped geometry or semantic drift", async ({ page }) => {
  await test.step("quality:navigation", () => page.setContent(`
    <style>
      :root {
        --space-10: 40px; --space-8: 32px; --space-6: 24px; --space-1: 4px;
        --radius-full: 999px; --radius-md: 8px; --radius-sm: 6px;
        --text-md: 14px; --text-base: 13px; --text-sm: 12px;
        --leading-md: 22px; --leading-base: 20px; --leading-sm: 18px;
        --view-switch-font-weight: 600;
        --surface: rgb(255, 255, 255); --surface-sunken: rgb(247, 249, 252);
        --nav-selected: rgb(0, 61, 155); --accent-soft: rgb(218, 226, 255);
      }
      button, nav a { display: inline-block; box-sizing: border-box; font-weight: var(--view-switch-font-weight); background: var(--surface); }
      nav :is(button, a) { height: var(--space-10); border-radius: var(--radius-full); font-size: var(--text-md); line-height: var(--leading-md); }
      [role="tab"] { height: var(--space-8); border-radius: var(--radius-md); font-size: var(--text-base); line-height: var(--leading-base); }
      [role="radio"] { height: calc(var(--space-6) + var(--space-1)); border-radius: var(--radius-sm); font-size: var(--text-sm); line-height: var(--leading-sm); background: var(--surface-sunken); }
      [aria-current="page"] { background: var(--nav-selected); }
      [aria-selected="true"] { background: var(--accent-soft); }
      [aria-checked="true"] { background: var(--surface); }
      .view-switch--toggle-outline [role="radio"] { background: var(--surface); }
      .view-switch--toggle-outline [aria-checked="true"] { background: var(--accent-soft); }
      .scoped { --space-10: 43px; }
    </style>
    <main>
      <nav aria-label="组织范围"><button class="view-switch__item" aria-current="page">组织管理</button><button class="view-switch__item">人员管理</button></nav>
      <div role="tablist"><button class="view-switch__item" role="tab" aria-selected="true">账号库</button><button class="view-switch__item" role="tab" aria-selected="false">注册申请</button></div>
      <div role="radiogroup"><button class="view-switch__item" role="radio" aria-checked="true">全部</button><button class="view-switch__item" role="radio" aria-checked="false">我的</button></div>
      <div hidden><button class="view-switch__item" role="tab">隐藏</button></div>
    </main>
  `));
  const measurements = await test.step("quality:capture", () => page.evaluate(collectConsistencyMeasurements));
  expect(measurements.viewSwitches).toHaveLength(6);
  expect(measurements.viewSwitchSignatures.map((style) => [style.variant, style.height])).toEqual([["section", 40], ["tabs", 32], ["toggle", 28], ["toggle-outline", 28], ["page", 40]]);
  expect(() => requireViewSwitchStyles({ ...measurements, viewSwitches: measurements.viewSwitches.filter((control) => control.role !== "radio") }, "/organization/members")).not.toThrow();
  expect(() => requireViewSwitchStyles({ ...measurements, viewSwitches: measurements.viewSwitches.filter((control) => control.role === "radio") }, "/parameter-home")).not.toThrow();
  await page.getByRole("radiogroup").evaluate((element) => element.classList.add("view-switch--toggle-outline"));
  const outlined = await test.step("quality:capture", () => page.evaluate(collectConsistencyMeasurements));
  expect(() => requireViewSwitchStyles({ ...outlined, viewSwitches: outlined.viewSwitches.filter((control) => control.role === "radio" || control.role === "tab") }, "/parameter-changes?scope=review")).not.toThrow();
  await page.locator("nav").evaluate((element) => element.classList.add("scoped"));
  const overridden = await test.step("quality:capture", () => page.evaluate(collectConsistencyMeasurements));
  expect(overridden.viewSwitchSignatures[0].height).toBe(40);
  expect(() => requireViewSwitchStyles({ ...overridden, viewSwitches: overridden.viewSwitches.filter((control) => control.role !== "radio") }, "/organization/members")).toThrow("matched 0");
  await page.locator("nav").evaluate((element) => element.classList.remove("scoped"));
  await page.locator("nav").evaluate((element) => {
    element.innerHTML = '<a class="view-switch__item" href="https://example.test/organization" aria-current="page">组织管理</a><a class="view-switch__item" href="https://example.test/organization/members">人员管理</a>';
  });
  const assertLinks = async (valid: boolean) => {
    const sample = await test.step("quality:capture", () => page.evaluate(collectConsistencyMeasurements));
    const assert = () => requireViewSwitchStyles({ ...sample, viewSwitches: sample.viewSwitches.filter((control) => control.role !== "radio") }, "/organization/members");
    if (valid) expect(assert).not.toThrow();
    else expect(assert).toThrow("matched 0");
  };
  await assertLinks(true);
  const current = page.locator('nav [aria-current="page"]');
  await current.evaluate((element) => element.setAttribute("href", "#"));
  await assertLinks(false);
  await current.evaluate((element) => {
    element.setAttribute("href", "https://example.test/organization");
    element.removeAttribute("aria-current");
  });
  await assertLinks(false);
  await page.getByRole("link", { name: "组织管理" }).evaluate((element) => element.setAttribute("aria-current", "page"));
  await page.locator("nav").evaluate((element) => element.setAttribute("role", "group"));
  await assertLinks(false);
  await page.locator("nav").evaluate((element) => element.removeAttribute("role"));
  await page.getByRole("tablist").evaluate((element) => {
    element.removeAttribute("role");
    element.querySelectorAll("button").forEach((button) => button.removeAttribute("role"));
  });
  const missingRoles = await test.step("quality:capture", () => page.evaluate(collectConsistencyMeasurements));
  expect(missingRoles.viewSwitches).toHaveLength(6);
  expect(() => requireViewSwitchStyles({ ...missingRoles, viewSwitches: missingRoles.viewSwitches.filter((control) => control.role !== "radio") }, "/organization/members")).toThrow("matched 0");
});

for (const [theme, primaryColor] of [["light", "rgb(0, 82, 204)"], ["dark", "rgb(76, 141, 255)"]]) {
  test(`resolves the root primary color without hiding scoped overrides (${theme})`, async ({ page }) => {
    await test.step("quality:navigation", () => page.setContent(`
      <style>
        :root { --primary: ${primaryColor}; }
        button, a { display: inline-block; height: 32px; }
        .primary, .is-primary, [data-variant="default"] { background: var(--primary); }
        :disabled, [aria-disabled="true"] { background: rgb(233, 238, 251); }
        .scoped { --primary: rgb(0, 61, 155); }
      </style>
      <main>
        <button class="button primary" disabled>提交</button>
        <button class="button primary" aria-disabled="true">不可用</button>
        <a class="button primary local-device-bridge-panel__install-cta" href="#">安装</a>
        <button data-slot="button" data-variant="default">检索</button>
        <button class="button is-primary">应用</button>
        <nav><button aria-current="page">选中导航</button></nav>
        <div hidden><button class="button primary">隐藏</button></div>
      </main>
    `));
    const measurements = await test.step("quality:capture", () => page.evaluate(collectConsistencyMeasurements));
    expect(measurements.primaryActions).toHaveLength(5);
    expect(measurements.primaryActions.map((action) => action.primaryColor)).toEqual(Array(5).fill(primaryColor));
    expect(measurements.primaryActions.map((action) => action.disabled)).toEqual([true, true, false, false, false]);
    expect(() => requirePrimaryActionColors(measurements, "/fixture")).not.toThrow();
    await page.locator("main").evaluate((element) => element.classList.add("scoped"));
    const overridden = await test.step("quality:capture", () => page.evaluate(collectConsistencyMeasurements));
    expect(() => requirePrimaryActionColors(overridden, "/fixture")).toThrow("must equal primary");
  });
}

test("collects visible view-switch signatures without enforcing a design", async ({ page }) => {
  await test.step("quality:navigation", () => page.setContent(`
    <style>
      button, a { display: inline-block; height: 32px; box-sizing: border-box; border-radius: 8px; font-size: 13px; }
      [aria-selected="true"], [aria-checked="true"], [aria-current="page"] { background: rgb(0, 61, 155); }
    </style>
    <main>
      <nav aria-label="模块"><a href="#" aria-current="page">目录</a></nav>
      <div role="tablist"><button role="tab" aria-selected="true">待审核</button><button role="tab" aria-selected="false">历史</button></div>
      <div role="radiogroup"><button role="radio" aria-checked="true">概览</button></div>
      <div class="protocol-switch"><button class="protocol-switch-button active">协议</button></div>
      <ol class="local-device-bridge-wizard__steps"><li data-active="true">安装</li></ol>
      <div hidden><button role="tab">隐藏</button></div>
    </main>
  `));

  const measurements = await test.step("quality:capture", () => page.evaluate(collectConsistencyMeasurements));
  expect(measurements.viewSwitches).toHaveLength(6);
  expect(measurements.viewSwitches).toEqual(expect.arrayContaining([
    expect.objectContaining({ role: "link", groupRole: "navigation", selected: true, height: 32, radius: "8px 8px 8px 8px", fontSize: "13px", background: "rgb(0, 61, 155)" }),
    expect.objectContaining({ role: "tab", groupRole: "tablist", selected: false }),
    expect.objectContaining({ role: "radio", groupRole: "radiogroup", selected: true }),
    expect.objectContaining({ role: "button", selected: true }),
    expect.objectContaining({ role: "listitem", selected: true })
  ]));
});

test("settles read-only Bridge routes without waiting for a POST-created pairing code", async ({ page }) => {
  await test.step("quality:navigation", () => page.setContent(`<main data-runtime-state="ready"><div class="local-device-bridge-panel__readiness" aria-busy="false">本地 Bridge 未运行</div><p>运行历史</p>
    <section aria-label="节点调试参数"><table><tbody><tr>
      <td data-label="参数名称"><strong>Fast charge current</strong></td>
    </tr></tbody></table></section></main>`));
  await test.step("quality:readiness", () => settleQualityRoute(page, "/node-debugging", { readOnly: true }));
  await test.step("quality:readiness", () => settleQualityRoute(page, "/dts-reload", { readOnly: true }));
});

test("settles a module-filtered debug table without requiring another module's row", async ({ page }) => {
  await test.step("quality:navigation", () => page.setContent(`<main data-runtime-state="ready"><div class="local-device-bridge-panel__readiness" aria-busy="false">本地 Bridge 未运行</div>
    <div role="tree" aria-label="调试节点模块树">
      <div role="treeitem" aria-selected="true">Battery Health 1 个节点</div>
    </div>
    <section aria-label="节点调试参数" style="margin-top: 1200px"><table><tbody><tr>
      <td data-label="参数名称"><strong>Cycle count</strong></td>
    </tr></tbody></table></section></main>`));
  await expect(page.getByText("Fast charge current")).toHaveCount(0);
  await test.step("quality:readiness", () => settleQualityRoute(page, "/node-debugging", { readOnly: true }));
  await expect(page.getByRole("treeitem")).toHaveAttribute("aria-selected", "true");
});

test("settles project review roles on its loaded governance content, not a DTS file", async ({ page }) => {
  await test.step("quality:navigation", () => page.setContent(`<main>
    <form aria-label="项目审核角色设置" aria-busy="false">
      <section><h2>极光 项目审核角色配置</h2>
        <div role="group" aria-label="审核职责候选池">
          <article><strong>硬件 MDE 池</strong><p>1 人就绪</p></article>
          <article><strong>软件 MDE 池</strong><p>1 人就绪</p></article>
          <article><strong>软件开发 (合入) 池</strong><p>1 人就绪</p></article>
        </div>
      </section>
      <section><h2>组织成员职责授权</h2>
        <table aria-label="组织成员职责授权"><thead><tr><th>成员</th></tr></thead>
          <tbody><tr><td>项目审核员</td></tr></tbody></table>
      </section>
    </form>
  </main>`));
  await test.step("quality:readiness", () => settleQualityRoute(page, "/parameter-admin/projects/aurora/review-roles", { readOnly: true }));
  await expect(page.getByText("aurora-board.dts")).toHaveCount(0);
});

for (const empty of [false, true]) {
  test(`settles the configuration workbench after the managed topology arrives (${empty ? "empty" : "populated"})`, async ({ page }) => {
    const path = "/parameter-admin/projects/aurora/configuration";
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const scopes: (string | null)[] = [];
    const sourceRequests: string[] = [];
    page.on("request", request => {
      const url = new URL(request.url());
      if (url.pathname.endsWith("/topology")) scopes.push(url.searchParams.get("scope"));
      if (/\/parameter-files\/[^/]+\/versions\/[^/]+\/(content|structure)$/.test(url.pathname)) sourceRequests.push(url.pathname);
    });
    await page.route(url => url.pathname.endsWith("/topology") && url.searchParams.get("scope") === "managed", async route => {
      const upstream = await route.fetch();
      expect(upstream.status()).toBe(200);
      const body = await upstream.json();
      expect(body.item.scope).toBe("managed");
      expect(body.item.nodes.length).toBeGreaterThan(0);
      await held;
      await route.fulfill(empty ? { response: upstream, json: { ...body, item: { ...body.item, nodes: [] } } } : { response: upstream });
    });
    await page.goto(path);
    const workbench = page.getByRole("region", { name: "项目配置工作台", exact: true });
    let settled = false;
    const settling = settleQualityRoute(page, path, { readOnly: true }).then(() => { settled = true; });
    try {
      await expect.poll(() => scopes.length).toBeGreaterThan(0);
      await expect(workbench.getByRole("radio", { name: "本项目纳管参数", exact: true })).toBeChecked();
      await expect(workbench.getByRole("status", { name: "正在加载生效配置…", exact: true })).toBeVisible();
      expect(settled).toBe(false);
    } finally {
      release();
      await settling;
    }
    if (empty) {
      await expect(workbench.getByRole("button", { name: "查看完整设备树", exact: true })).toBeVisible();
      await expect(workbench.getByRole("tree", { name: "生效设备树", exact: true })).toHaveCount(0);
    } else {
      await expect(workbench.getByRole("treeitem", { name: /^节点 .*battery_cccv/ }).first()).toBeVisible();
    }
    expect(new Set(scopes)).toEqual(new Set(["managed"]));
    expect(sourceRequests).toEqual([]);
    if (!empty) {
      const deepLink = `${path}?tab=effective&treeScope=full&node=%2Famba`;
      await page.goto(deepLink);
      await settleQualityRoute(page, deepLink, { readOnly: true });
      const detail = workbench.getByRole("main", { name: "生效配置", exact: true });
      await expect(detail.getByRole("heading", { name: "/amba", exact: true })).toBeVisible();
      const source = detail.getByRole("link", { name: /^aurora-board\.dts:\d+$/ }).first();
      await expect(source).toBeVisible();
      expect(scopes.at(-1)).toBe("full");
      await source.click();
      await expect(page).toHaveURL(url => url.searchParams.get("sourceMode") === "history" && Boolean(url.searchParams.get("version")));
      await settleQualityRoute(page, path, { readOnly: true });
      await expect(workbench.getByRole("main", { name: /DTS 源码$/ }).getByRole("heading", { name: "aurora-board.dts", exact: true })).toBeVisible();
    }
  });
}

test("settles the legacy structure link only after the source body is readable", async ({ page }) => {
  const path = "/parameter-admin/projects/aurora/structure";
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(url => /\/parameter-files\/[^/]+\/versions\/[^/]+\/content$/.test(url.pathname), async route => {
    const upstream = await route.fetch();
    expect(upstream.status()).toBe(200);
    await held;
    await route.fulfill({ response: upstream });
  });
  await page.goto(path);
  const canvas = page.getByRole("main", { name: /DTS 源码$/ });
  let settled = false;
  const settling = settleQualityRoute(page, path, { readOnly: true }).then(() => { settled = true; });
  try {
    await expect(canvas.getByRole("heading", { name: "aurora-board.dts", exact: true })).toBeVisible();
    await expect(canvas.getByText("正在加载活跃源码…", { exact: true })).toBeVisible();
    expect(settled).toBe(false);
  } finally {
    release();
    await settling;
  }
  await expect(canvas.getByLabel("DTS 源码", { exact: true })).toContainText("/dts-v1/;");
});

for (const [path, queue, width] of [["/parameter-changes?scope=review", "审阅队列", 1280], ["/parameter-changes?scope=mine", "我的提交", 1280], ["/parameter-changes?scope=review", "审阅队列", 1440]] as const) {
  test(`settles ${path} after its actual review API response, including an empty queue at ${width}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: width === 1280 ? 800 : 900 });
    let release!: () => void, received!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const arrived = new Promise<void>(resolve => { received = resolve; });
    let reads = 0;
    await page.route(url => /^\/api\/v2\/projects\/[^/]+\/parameter-value-change-requests$/.test(url.pathname), async route => {
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      reads += 1; received(); await held;
      await route.fulfill({ response });
    });
    await test.step("quality:navigation", () => page.goto(path));
    await expectUsablePage(page); await prepareInteractionSurface(page); await arrived;
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    const before = await page.evaluate(collectConsistencyMeasurements);
    await page.screenshot({ path: testInfo.outputPath(`review-inbox-held-${width}-dark.png`), animations: "disabled" });
    await testInfo.attach("held-review-structure", { body: JSON.stringify({ tabs: before.viewSwitches.filter(tab => tab.role === "tab"), visibleTableCount: before.visibleTableCount }), contentType: "application/json" });
    expect(before.visibleTableCount).toBe(0);
    expect(() => requireReviewInboxStructure(before, path)).toThrow("one visible queue");
    let settled = false;
    const settling = settleQualityRoute(page, path, { readOnly: true }).then(() => { settled = true; });
    try {
      await page.evaluate(() => Promise.resolve());
      expect(settled).toBe(false);
    } finally {
      release(); await settling;
      await expect(page.getByRole("table", { name: queue, exact: true })).toBeVisible();
    }
    expect(reads).toBeGreaterThan(0);
    requireReviewInboxStructure(await page.evaluate(collectConsistencyMeasurements), path);
    await page.screenshot({ path: testInfo.outputPath(`review-inbox-ready-${width}-dark.png`), animations: "disabled" });
  });
}

for (const path of ["/parameter-admin", "/parameter-admin/specs", "/parameter-admin/identity-mapping", "/parameter-admin/specs/identity-mapping"]) {
  test(`settles ${path} after catalog definitions even when mapping counts are already ready`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    let release!: () => void, received!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const arrived = new Promise<void>(resolve => { received = resolve; });
    await page.route(url => url.pathname === "/api/v2/catalog/definitions", async route => {
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      received();
      await held;
      await route.fulfill({ response });
    });
    let settling: Promise<void> | undefined;
    let settled = false;
    try {
      await test.step("quality:navigation", () => page.goto(path));
      await expectUsablePage(page);
      await prepareInteractionSurface(page);
      await arrived;
      await expect(page.getByTestId("organization-specs-readiness")).toHaveAttribute("data-state", "ready");
      const catalog = page.getByRole("region", { name: "参数定义目录", exact: true });
      await expect(catalog).toHaveAttribute("data-catalog-state", "loading");
      const before = await page.evaluate(collectConsistencyMeasurements);
      expect(before.navigatorWorkbenches).toHaveLength(1);
      expect(before.navigatorWorkbenches[0].firstRow).toBeNull();
      settling = settleQualityRoute(page, path, { readOnly: true }).then(() => { settled = true; });
      await waitForFontsAndNextPaint(page);
      expect(settled, "mapping counts cannot settle a still-loading catalog").toBe(false);
      release();
      await settling;
      await expect(catalog).toHaveAttribute("data-catalog-state", "ready");
      const after = await page.evaluate(collectConsistencyMeasurements);
      expect(after.navigatorWorkbenches[0].firstRow).not.toBeNull();
      expect(after.navigatorWorkbenches[0].firstRowClip).not.toBeNull();
      expect(after.visibleTableCount).toBeGreaterThan(0);
    } finally {
      release();
      await settling;
    }
  });
}

test("stubs Bridge pairing setup without sending a POST to the server", async ({ context, page }) => {
  const forwarded: string[] = [];
  await context.route("https://consistency.example/**", async (route) => {
    forwarded.push(route.request().method());
    await route.fulfill({ contentType: "text/html", body: "<main>只读</main>" });
  });
  const blocked = await installConsistencyReadGuard(context);
  await test.step("quality:navigation", () => page.goto("https://consistency.example/"));
  const response = await page.evaluate(async () => {
    const response = await fetch("/api/v1/device-bridges/pairing-codes", { method: "POST" });
    return { status: response.status, body: await response.json() };
  });
  expect(response.status).toBe(201);
  expect(response.body.code).toMatch(/^\d{6}$/);
  expect(Date.parse(response.body.expiresAt)).toBeGreaterThan(Date.now());
  expect(forwarded).toEqual(["GET"]);
  expect(blocked).toEqual([]);
});

test("includes topbar primary actions and only marked compact filters", async ({ page }) => {
  await test.step("quality:navigation", () => page.setContent(`
    <header><button class="button primary">上传</button></header>
    <main><select data-compact-control="filter" aria-label="项目筛选"><option>项目</option></select><div role="table"><div role="rowgroup"><div role="row"><span role="columnheader"><button class="parameters-column-filter__trigger">筛选模块</button></span></div></div></div></main>
  `));
  const measurements = await test.step("quality:capture", () => page.evaluate(collectConsistencyMeasurements));
  expect(measurements.primaryActions).toHaveLength(1);
  expect(measurements.filterControls).toHaveLength(1);
  expect(measurements.filterControls[0]).toMatchObject({ dom: "select", compactControl: "filter" });
});

test("blocks every non-GET request before it reaches the server", async ({ context, page }) => {
  const forwarded: string[] = [];
  await context.route("https://consistency.example/**", async (route) => {
    forwarded.push(route.request().method());
    await route.fulfill({ contentType: "text/html", body: "<main>只读</main>" });
  });
  const blocked = await installConsistencyReadGuard(context);
  await test.step("quality:navigation", () => page.goto("https://consistency.example/"));
  const results = await page.evaluate(async () => {
    const results: boolean[] = [];
    for (const method of ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]) {
      results.push(await fetch(`/probe?token=private`, { method }).then(() => true, () => false));
    }
    return results;
  });
  expect(results).toEqual([true, false, false, false, false, false, false]);
  expect(forwarded).toEqual(["GET", "GET"]);
  expect(blocked).toEqual(["HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"].map((method) => ({ method, pathname: "/probe" })));
  expect(JSON.stringify(blocked)).not.toContain("private");
});

test("collects primary colors, row geometry, overlays, tree anchors and control heights", async ({ page }) => {
  await test.step("quality:navigation", () => page.setContent(`
    <style>
      body { margin: 0; }
      .clip { position: absolute; left: 20px; top: 10px; width: 300px; height: 80px; overflow: hidden; }
      .data-table-scroll { position: absolute; top: 20px; width: 300px; height: 100px; overflow: auto; }
      [role="table"] { width: 400px; height: 240px; }
      [role="row"] { position: relative; width: 360px; height: 40px; }
      [role="cell"] { position: absolute; left: 330px; width: 80px; height: 40px; }
      .xiaoze-chat-toggle, .xiaoze-toggle-hint { position: fixed; right: 10px; bottom: 10px; width: 40px; height: 40px; }
      .xiaoze-toggle-hint { bottom: 60px; width: 180px; }
      .controls { position: absolute; top: 200px; }
      .sticky-actions { position: fixed; left: 20px; bottom: 100px; width: 300px; height: 40px; }
      select, button { box-sizing: border-box; height: 32px; }
      .library-sort { height: 28px; }
      .parameter-catalog__pagination button { height: 30px; }
      .button.primary { background: rgb(10, 20, 30); }
      .tree { position: absolute; top: 300px; }
      .dts-topology-navigator__label { display: block; margin-left: 32px; }
      [aria-level="2"] .dts-topology-navigator__label { margin-left: 48px; }
    </style>
    <main>
      <div class="clip"><div class="data-table-scroll"><div role="table"><div role="row"><span data-label="重要性" style="position: absolute; left: 200px; width: 60px">高</span><div role="cell" class="dts-parameter-workbench-table__actions"><button>编辑</button></div></div></div></div></div>
      <div class="controls">
        <button class="button primary">提交</button>
        <select data-compact-control="filter" aria-label="项目筛选"><option>项目</option></select>
        <select data-compact-control="sort" class="library-sort" aria-label="排序"><option>名称</option></select>
        <nav class="parameter-catalog__pagination"><button data-compact-control="pagination" aria-label="下一页">下一页</button></nav>
        <select data-compact-control="filter" hidden><option>隐藏</option></select>
      </div>
      <div class="sticky-actions"><button>提交变更</button></div>
      <div class="tree" role="tree"><div role="treeitem" aria-level="1"><span class="dts-topology-navigator__label">模块</span></div><div role="treeitem" aria-level="2"><span class="dts-topology-navigator__label">参数</span></div></div>
      <ul class="parameter-catalog__tree"><li class="parameter-catalog__tree-node"><span class="parameter-catalog__tree-label">旧模块</span><ul><li class="parameter-catalog__tree-node"><span class="parameter-catalog__tree-label">旧参数</span></li></ul></li></ul>
    </main>
    <button class="xiaoze-chat-toggle">小泽</button><div class="xiaoze-toggle-hint">提示</div>
  `));

  const measurements = await test.step("quality:capture", () => page.evaluate(collectConsistencyMeasurements));
  expect(measurements.primaryActions).toEqual([expect.objectContaining({ background: "rgb(10, 20, 30)" })]);
  expect(measurements.rowActions).toEqual([expect.objectContaining({
    cell: expect.objectContaining({ left: 350, right: 430, height: 40 }),
    row: expect.objectContaining({ left: 20, right: 380, height: 40 }),
    clip: { left: 20, right: 320 },
    scrollLeft: 0,
    actions: [expect.objectContaining({ rect: expect.objectContaining({ left: 350, height: 32 }) })],
    statuses: [expect.objectContaining({ rect: expect.objectContaining({ left: 220, right: 280 }) })]
  })]);
  expect(measurements.tableScrollports).toEqual([expect.objectContaining({ rect: { left: 20, top: 30, right: 320, bottom: 90, width: 300, height: 60 } })]);
  expect(measurements.xiaozeLaunchers).toEqual([expect.objectContaining({ rect: expect.objectContaining({ right: 1430, bottom: 890 }) })]);
  expect(measurements.xiaozeHints).toHaveLength(1);
  expect(measurements.stickyActionAreas).toEqual([expect.objectContaining({
    rect: { left: 20, top: 760, right: 320, bottom: 800, width: 300, height: 40 }
  })]);
  expect(measurements.moduleTreeLabels).toEqual(expect.arrayContaining([
    expect.objectContaining({ depth: 1, left: 32 }), expect.objectContaining({ depth: 2, left: 48 })
  ]));
  expect(measurements.moduleTreeLabels.map((label) => label.depth)).toEqual([1, 2, 1, 2]);
  expect(measurements.filterControls.map((control) => control.height)).toEqual([32]);
  expect(measurements.sortControls.map((control) => control.height)).toEqual([28]);
  expect(measurements.paginationControls.map((control) => control.height)).toEqual([30]);
  await page.locator(".data-table-scroll").evaluate((element) => { element.scrollLeft = 40; });
  expect((await test.step("quality:capture", () => page.evaluate(collectConsistencyMeasurements))).rowActions[0].scrollLeft).toBe(40);
});
