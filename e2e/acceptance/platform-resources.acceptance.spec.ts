import "./helpers/loadAcceptanceEnvironment";
import { expect, type APIRequestContext, type Locator, type Page } from "playwright/test";
import type { DtsPlatformVersion } from "../../server/modules/contracts/dtoSchemas/dtsPlatformVersions";
import { catalogJson, dismissXiaozeHint, signInCatalogActor } from "./helpers/catalogBrowser";
import { catalogAppUrl, test } from "./helpers/catalogFixtureRuntime";
import { readSelectControlOptions, selectControlOption } from "./helpers/selectControl";

test.use({ catalogRuntimeScope: import.meta.url, catalogRuntimeDatabaseUrl: process.env.TEST_DATABASE_URL });

const resources = "/parameter-admin/sources";
const platformName = "nanchang";
const original = [
  "/dts-v1/;",
  '#include "vendor/common/common_power.dtsi"',
  '#include "nanchang_vdec.dtsi"',
  "",
  "/ {",
  '    model = "Nanchang reference";',
  "    board_id = <24501>;",
  "};",
  "",
].join("\n");

async function publishPackage(request: APIRequestContext, name: string, sourceName: string, content: string) {
  const base = "/api/v2/shared-dtsi";
  const created = await catalogJson(request, "POST", base, { data: { name, sourceName, content, changeDescription: "平台初始定义" } });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const { resourceId } = (created.body as { item: { resourceId: string } }).item;
  const preview = await catalogJson(request, "POST", `${base}/${resourceId}/publication-preview`, { data: { expectedRevision: 1 } });
  expect(preview.status, JSON.stringify(preview.body)).toBe(201);
  const { id: previewId } = (preview.body as { item: { id: string } }).item;
  const published = await catalogJson(request, "POST", `${base}/${resourceId}/publications`, {
    data: { previewId, idempotencyKey: `platform-fixture-${resourceId}` },
  });
  expect(published.status, JSON.stringify(published.body)).toBe(201);
  return { resourceId, versionId: (published.body as { item: { id: string } }).item.id };
}

async function addPin(dialog: Locator, pin: { resourceId: string; versionId: string }, mountPath: string) {
  await dialog.getByRole("button", { name: "添加依赖", exact: true }).click();
  await selectControlOption(dialog.getByRole("combobox", { name: "共享资源", exact: true }), pin.resourceId);
  await selectControlOption(dialog.getByRole("combobox", { name: "已发布版本", exact: true }), pin.versionId);
  await dialog.getByRole("textbox", { name: "挂载目录", exact: true }).fill(mountPath);
  await dialog.getByRole("button", { name: "添加到依赖列表", exact: true }).click();
}

async function publishDraft(page: Page) {
  await page.getByRole("button", { name: "复核并发布", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "发布平台版本？", exact: true });
  await expect(dialog).toContainText(platformName);
  const pending = page.waitForResponse(res => res.request().method() === "POST" && new URL(res.url()).pathname === "/api/v2/dts-platforms/draft/publications");
  await dialog.getByRole("button", { name: "发布版本", exact: true }).click();
  const response = await pending;
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json() as { item: DtsPlatformVersion }).item;
}

test("reviews a common include alongside a board-provided file before publishing the platform", async ({page,catalogAcceptanceRuntime},testInfo) => {
  void catalogAcceptanceRuntime;
  await page.setViewportSize({width:1440,height:900});
  const common = await publishPackage(page.request,"公共显示配置","dpu_mediadfx.dtsi","/ { display {}; };");
  await signInCatalogActor(page,"org-admin",resources);
  await dismissXiaozeHint(page);
  await page.getByRole("link",{name:"平台 config.dts",exact:true}).click();
  await page.getByRole("link",{name:"新建平台",exact:true}).click();
  await page.getByRole("textbox",{name:"平台名称"}).fill("nanchang 基线");
  await page.getByLabel("导入 config.dts 文件").setInputFiles({name:"config.dts",mimeType:"text/plain",
    buffer:Buffer.from('/dts-v1/;\n/include/ "dpu_mediadfx.dtsi"\n/include/ "pin.dtsi"\n')});
  await page.getByRole("textbox",{name:"由项目提供的源码"}).fill("pin.dtsi");
  await page.getByRole("button",{name:"配置共享包"}).click();
  const pins = page.getByRole("dialog");
  await addPin(pins,common,"");
  await pins.getByRole("button",{name:"使用此顺序",exact:true}).click();
  await page.getByRole("button",{name:"保存草稿"}).click();
  await page.getByRole("button",{name:"复核并发布"}).click();
  const dialog = page.getByRole("dialog",{name:"发布平台版本？"});
  await dialog.getByText("查看 2 处源码引用").click();
  await expect(dialog.getByText(/公共显示配置 · v1 \/ dpu_mediadfx/)).toBeVisible();
  await expect(dialog.getByText(/pin\.dtsi → 由项目提供/)).toBeVisible();
  await page.screenshot({path:testInfo.outputPath("platform-providers-1440.png")});
  await dialog.getByRole("button",{name:"发布版本",exact:true}).click();
  await expect(dialog).toBeHidden();
});

test("manages an organization baseline independently, retaining exact package pins and published versions for projects", async ({ page, catalogAcceptanceRuntime }, testInfo) => {
  void catalogAcceptanceRuntime;
  const failures: string[] = [];
  page.on("pageerror", error => failures.push(error.message));
  page.on("response", response => { if (response.status() >= 500) failures.push(`${response.status()} ${new URL(response.url()).pathname}`); });
  await page.setViewportSize({ width: 1440, height: 900 });
  const common = await publishPackage(page.request, "common", "common/common_power.dtsi", '/ { rootparam: rootparam { status = "okay"; }; };\n');
  const chip = await publishPackage(page.request, "nanchang", "nanchang/nanchang_vdec.dtsi", '/ { vdec: video-decoder { status = "disabled"; }; };\n');
  const pins = [{ ...common, mountPath: "vendor" }, { ...chip, mountPath: "" }];

  await signInCatalogActor(page, "org-admin", resources);
  await dismissXiaozeHint(page);
  const kinds = page.getByRole("navigation", { name: "设备树资源类型", exact: true });
  await expect(kinds.getByRole("link", { name: "DTSI 资源包" })).toHaveAttribute("aria-current", "page");
  await kinds.getByRole("link", { name: "平台 config.dts", exact: true }).click();
  await page.getByRole("link", { name: "新建平台", exact: true }).click();
  await page.getByRole("textbox", { name: "平台名称", exact: true }).fill(platformName);
  await page.getByLabel("导入 config.dts 文件", { exact: true }).setInputFiles({
    name: "config.dts", mimeType: "text/plain", buffer: Buffer.from(original),
  });
  await page.getByRole("textbox", { name: "包含文件搜索目录", exact: true }).fill("include");
  await page.getByRole("textbox", { name: "预处理宏", exact: true }).fill("DISPLAY_ENABLED=1");
  await page.getByRole("button", { name: "配置共享包", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "平台共享包和顺序", exact: true });
  await addPin(picker, chip, "");
  await addPin(picker, common, "vendor");
  await picker.getByRole("listitem").filter({ hasText: "common" }).getByRole("button", { name: "上移", exact: true }).click();
  await picker.getByRole("button", { name: "使用此顺序", exact: true }).click();
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  await expect(page).toHaveURL(/platform=nanchang/);
  await page.reload();
  await expect(page.getByRole("textbox", { name: "config.dts 源码", exact: true })).toContainText("24501");
  await expect(page.getByRole("textbox", { name: "预处理宏", exact: true })).toHaveValue("DISPLAY_ENABLED=1");
  await expect(page.getByRole("button", { name: "复核并发布", exact: true })).toBeEnabled();
  await expect(page.getByRole("region", { name: "DTSI 资源包", exact: true })).toContainText("common");
  await page.screenshot({ path: testInfo.outputPath("platform-editor-1440.png") });
  const v1 = await publishDraft(page);
  expect(v1).toMatchObject({ name: platformName, version: 1, pins, configSource: original, buildInputs: {
    includeSearchPaths: ["include"], defines: { DISPLAY_ENABLED: "1" },
  } });

  await page.getByRole("link", { name: "编辑平台配置", exact: true }).click();
  const revised = original.replace("24501", "24502");
  const editor = page.getByRole("textbox", { name: "config.dts 源码", exact: true });
  await editor.press("ControlOrMeta+a");
  await page.keyboard.insertText(revised);
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  const v2 = await publishDraft(page);
  expect(v2).toMatchObject({ name: platformName, version: 2, pins, configSource: revised });
  expect(v2.id).not.toBe(v1.id);
  await expect(page.getByRole("heading", { name: platformName, exact: true })).toBeVisible();
  await page.getByRole("link", { name: "版本历史", exact: true }).click();
  await page.getByRole("link", { name: "v1", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(v1.id));
  await expect(page.getByLabel("config.dts 源码", { exact: true })).toContainText("24501");
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByRole("region", { name: "固定 DTSI 资源包", exact: true })).toContainText("nanchang");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("platform-history-1280.png") });

  const config = await catalogJson(page.request, "POST", "/api/v1/projects/aurora/config-sets", { data: { name: "平台版本选择" } });
  expect(config.status, JSON.stringify(config.body)).toBe(201);
  const configSet = (config.body as { item: { id: string } }).item.id;
  const overlay = await catalogJson(page.request, "POST", "/api/v1/projects/aurora/parameter-files", { data: { fileName: "overlay.dts",
    contentBase64: Buffer.from('/dts-v1/;\n/plugin/;\n&rootparam { product = "CMM"; };\n').toString("base64") } });
  expect(overlay.status, JSON.stringify(overlay.body)).toBe(201);
  const fileId = (overlay.body as { item: { id: string } }).item.id;
  const added = await catalogJson(page.request, "POST", `/api/v1/projects/aurora/config-sets/${configSet}/files`,
    { data: { fileId, role: "overlay", sortOrder: 0 } });
  expect(added.status, JSON.stringify(added.body)).toBe(201);
  const projectConfiguration = `/api/v1/projects/aurora/config-sets/${configSet}`;
  const projectPinWrites: string[] = [];
  page.on("request", request => {
    if (request.method() !== "GET" && new URL(request.url()).pathname === `${projectConfiguration}/initial-configuration/shared-pins`) {
      projectPinWrites.push(request.method());
    }
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(catalogAppUrl(`/parameter-admin/projects/aurora/configuration?configSet=${configSet}&file=${fileId}&tab=source`));
  const source = page.getByRole("region", { name: "DTS 编辑工作区" });
  const associate = page.getByRole("button", { name: "关联平台基线", exact: true });
  await expect(associate).toBeEnabled();
  await expect(source.locator(".cm-content")).toContainText("&rootparam");
  await expect(source.getByRole("button", { name: "共享 DTSI 依赖", exact: true })).toHaveCount(0);
  await expect(source.getByRole("button", { name: "关联平台基线", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "配置", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "配置组成", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "关联平台基线", exact: true })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "共享 DTSI 依赖", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("project-platform-entry-1440.png") });
  await associate.press("Enter");
  const association = page.getByRole("dialog", { name: "关联平台基线", exact: true });
  await expect(association.getByRole("button", { name: "导入并发布平台基线" })).toHaveCount(0);
  await expect(association.getByRole("button", { name: "修改共享包和顺序" })).toHaveCount(0);
  const publishedChoices = association.getByRole("combobox", { name: "已发布平台版本", exact: true });
  expect(await readSelectControlOptions(publishedChoices)).toEqual(expect.arrayContaining([
    { value: v2.id, label: "nanchang · v2", disabled: false },
    { value: v1.id, label: "nanchang · v1", disabled: false },
  ]));
  await selectControlOption(publishedChoices, v2.id);
  await association.getByText("平台固定共享包（优先级从低到高）", { exact: true }).click();
  await expect(association.getByRole("listitem")).toHaveText([/common · v1.*vendor/, /nanchang · v1.*资源原路径/]);
  await association.getByRole("button", { name: "预览平台关联" }).click();
  const preview = association.getByRole("region", { name: "平台关联预览" });
  await expect(preview).toContainText("nanchang · v2");
  await expect(preview).toContainText("config.dts");
  await expect(preview).toContainText("overlay.dts");
  const confirm = association.getByRole("button", { name: "确认建立首条修订", exact: true });
  await expect(confirm).toBeDisabled();
  await preview.getByRole("textbox", { name: "变更原因" }).fill("使用 nanchang 平台版本及其固定资源包");
  await page.screenshot({ path: testInfo.outputPath("project-platform-association-1440.png") });
  await confirm.click();
  await expect(association).toBeHidden();
  await expect(page.getByRole("button", { name: "切换平台基线", exact: true })).toBeEnabled();
  const exported = await catalogJson(page.request, "GET", `${projectConfiguration}/export`);
  expect(exported.status, JSON.stringify(exported.body)).toBe(200);
  expect(exported.body).toMatchObject({
    manifest: { sourcePackage: { schemaVersion: "wiseeff-config-set/v3", platformVersionId: v2.id, platformPins: pins, entryFile: "config.dts", overlayOrder: ["overlay.dts"] } },
    files: expect.arrayContaining([
      expect.objectContaining({ name: "platform/config.dts", content: revised }),
      expect.objectContaining({ name: "project/overlay.dts" }),
      expect.objectContaining({ name: `shared/${common.versionId}/common/common_power.dtsi`, content: expect.stringContaining("rootparam:") }),
      expect.objectContaining({ name: `shared/${chip.versionId}/nanchang/nanchang_vdec.dtsi`, content: expect.stringContaining("vdec:") }),
    ]),
  });
  expect(projectPinWrites).toEqual([]);
  expect(failures).toEqual([]);
});

test("opens previously published platform sources and their package deep links for readers", async ({ page, catalogAcceptanceRuntime }) => {
  void catalogAcceptanceRuntime;
  const dependency = await publishPackage(page.request, "通用时钟", "common/clock.dtsi", "/ { clk: clock {}; };\n");
  const name = "保留的工作台平台";
  const configSource = '/dts-v1/;\n#include "clock.dtsi"\n/ { board_id = <17>; };\n';
  const published = await catalogJson(page.request, "POST", "/api/v2/dts-platform-versions",
    { data: { name, configSource, pins: [{ ...dependency, mountPath: "" }] } });
  expect(published.status, JSON.stringify(published.body)).toBe(201);

  await signInCatalogActor(page, "user", `${resources}?kind=platform`);
  await expect(page.getByRole("link", { name: "新建平台", exact: true })).toHaveCount(0);
  await page.getByRole("link", { name, exact: true }).click();
  const source = page.getByLabel("config.dts 源码", { exact: true });
  await expect(source).toContainText("board_id = <17>");
  await expect(source).toHaveAttribute("aria-readonly", "true");
  await expect(page.getByRole("link", { name: "编辑平台配置", exact: true })).toHaveCount(0);
  const link = page.getByRole("region", { name: "固定 DTSI 资源包" }).getByRole("link", { name: /通用时钟/ });
  const href = await link.getAttribute("href");
  expect(href).toContain(`resource=${dependency.resourceId}`);
  expect(href).toContain(`version=${dependency.versionId}`);
  const [packagePage] = await Promise.all([page.context().waitForEvent("page"), link.click()]);
  await expect(packagePage.getByLabel("已发布 DTSI 源码", { exact: true })).toContainText("clk: clock");
});
