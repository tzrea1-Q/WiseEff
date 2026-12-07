import "./helpers/loadAcceptanceEnvironment";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect } from "playwright/test";
import { createLocalObjectStore } from "../../server/modules/logs/objectStore";
import { addConfigSetFile, createConfigSet } from "../../server/modules/parameter-files/configSetService";
import { uploadProjectParameterFile } from "../../server/modules/parameter-files/service";
import { resolveParameterIdentityMode } from "../../server/modules/parameter-kernel/parameterIdentityMode";
import { createPostgresDatabase } from "../../server/shared/database/client";
import { makeTestAuthContext } from "../../server/testing/authContext";
import { ACCEPTANCE_ORGANIZATION, acceptanceCast } from "./helpers/cast";
import { assertNoPageOverflow, catalogAuthHeaders, catalogJson, dismissXiaozeHint, signInCatalogActor } from "./helpers/catalogBrowser";
import { apiRoute } from "./helpers/runtime";
import { test } from "./helpers/catalogFixtureRuntime";
import { selectControlOption } from "./helpers/selectControl";

test.use({ catalogRuntimeScope: import.meta.url, catalogRuntimeDatabaseUrl: process.env.TEST_DATABASE_URL });

test("stages a project's private source directory, supplements a missing file and freezes the product include origins", async ({page, catalogAcceptanceRuntime}, testInfo) => {
  void catalogAcceptanceRuntime;
  test.setTimeout(180_000);
  await page.setViewportSize({width:1440,height:900});
  const config = await catalogJson(page.request, "POST", "/api/v1/projects/aurora/config-sets", {data:{name:"CMM · AL10 VA"}});
  expect(config.status, JSON.stringify(config.body)).toBe(201);
  const set = (config.body as {item:{id:string}}).item.id;
  const path = "/api/v1/projects/aurora/config-sets/" + set;
  const platform = await catalogJson(page.request, "POST", "/api/v2/dts-platform-versions", {data:{
    name:"nanchang", configSource:'/dts-v1/;\n/ { model = "Nanchang"; compatible = "example,nanchang"; rootparam: rootparam {}; };\n', pins:[],
  }});
  expect(platform.status, JSON.stringify(platform.body)).toBe(201);
  await signInCatalogActor(page, "org-admin", "/parameter-admin/projects/aurora/configuration?configSet=" + set + "&tab=source");
  await dismissXiaozeHint(page);
  const open = page.getByRole("button",{name:"项目源码",exact:true});
  await open.click();
  const draft = page.getByRole("dialog",{name:"项目源码",exact:true});
  const members = [
    "overlay_battery.dtsi", "pin.dtsi", "modem_pin.dtsi", "lcdkit3.0/default/devkit_lcd_kit.dtsi",
    "lcdkit3.0/cmm/devkit_lcd_kit.dtsi", "hi11xx_connectivity_dto.dtsi",
  ];
  const selectedDirectory = testInfo.outputPath("CMM");
  const overlay = ['/dts-v1/;', '/plugin/;', ...members.map(name => '/include/ "' + name + '"'), ""].join("\n");
  const pinSource = "&rootparam { pin-value = <42>; };\n";
  for (const [name, content] of [["overlay.dts", overlay], ...members.filter(name => name !== "pin.dtsi").map((name, i) => [name, "&rootparam { board-setting-" + i + " = <1>; };\n"])]) {
    const target = join(selectedDirectory, name!);
    await mkdir(dirname(target), {recursive:true}); await writeFile(target, content!);
  }
  await draft.getByLabel("选择项目源码目录").setInputFiles(selectedDirectory);
  await draft.getByText(/由本项目提供的必备文件/).click();
  await draft.getByRole("textbox",{name:"必备相对路径（每行一个）"}).fill("pin.dtsi");
  await draft.getByRole("button",{name:"保存草稿",exact:true}).click();
  await expect(draft).toContainText("项目源码草稿已保存。");
  await page.reload();
  await open.click();
  await expect(draft).toContainText("项目文件（6）");
  await draft.getByLabel("选择项目源码文件").setInputFiles({name:"pin.dtsi",mimeType:"text/plain",buffer:Buffer.from(pinSource)});
  await draft.getByRole("button",{name:"保存草稿",exact:true}).click();
  await expect(draft).toContainText("项目源码草稿已保存。");
  await draft.getByRole("button",{name:"overlay.dts 产品入口",exact:true}).click();
  await expect(draft.getByRole("textbox",{name:"源码",exact:true})).toHaveValue(overlay);
  await assertNoPageOverflow(page);
  await page.screenshot({path:testInfo.outputPath("project-private-sources-1440.png")});
  const frozenDraft = await catalogJson(page.request, "GET", path + "/project-sources");
  expect(frozenDraft.status).toBe(200);
  expect(frozenDraft.body).toMatchObject({item:{hasChanges:true,requiredPrivatePaths:["pin.dtsi"],
    members:expect.arrayContaining(members.map(sourceName => expect.objectContaining({sourceName,role:"include"})))}});
  await draft.getByRole("button",{name:"前往平台预览"}).click();
  const association = page.getByRole("dialog",{name:"关联平台基线"});
  await selectControlOption(association.getByRole("combobox",{name:"已发布平台版本"}), {label:"nanchang · v1"});
  await association.getByRole("button",{name:"预览平台关联"}).click();
  await expect(association.getByRole("region",{name:"平台关联预览"})).toBeVisible();
  await association.getByText("实际引用来源（6）").click();
  await expect(association.getByRole("row").filter({hasText:"overlay.dts:4"})).toContainText("本项目");
  expect(await association.locator("table").evaluate(table => table.getBoundingClientRect().right <= table.closest('[role="dialog"]')!.getBoundingClientRect().right)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("project-private-include-origins-1440.png")});
  await association.getByRole("textbox",{name:"变更原因"}).fill("固定 CMM 产品源码和平台版本");
  const committed = page.waitForResponse(response => response.url().endsWith("/member-addition/apply"), {timeout:75_000});
  await association.getByRole("button",{name:"确认建立首条修订"}).click();
  const receipt = await committed;
  expect(receipt.ok(), await receipt.text()).toBe(true);
  await expect(association).toBeHidden();
  const {item:{configRevisionId}} = await receipt.json() as {item:{configRevisionId:string}};
  const historyPath = "/api/v2/projects/aurora/config-sets/" + set + "/revisions/" + configRevisionId + "/include-resolutions";
  const history = await catalogJson(page.request, "GET", historyPath);
  expect(history.status).toBe(200);
  expect(history.body).toMatchObject({item:{includeResolutions:expect.arrayContaining([
    expect.objectContaining({entryFile:"overlay.dts",sourceName:"overlay.dts",line:4,requestedPath:"pin.dtsi",origin:"project"}),
  ])}});
  const edges = (history.body as {item:{includeResolutions:{requestedPath:string;targetFileId:string;targetFileVersionId:string}[]}}).item.includeResolutions;
  const pin = edges.find(edge => edge.requestedPath === "pin.dtsi")!;
  const original = await page.request.get(apiRoute("/api/v1/projects/aurora/parameter-files/" + pin.targetFileId + "/versions/" + pin.targetFileVersionId + "/content"),
    {headers:catalogAuthHeaders("org-admin")});
  expect(original.status()).toBe(200);
  expect(await original.text()).toBe(pinSource);
  const otherSet = await catalogJson(page.request, "GET", historyPath.replace(set, "other-config"));
  expect(otherSet.status).toBe(404);
  const otherOrg = await catalogJson(page.request, "GET", historyPath, {actor:"org-b-admin"});
  expect([403,404]).toContain(otherOrg.status);
  const applied = await catalogJson(page.request, "GET", path + "/project-sources");
  expect(applied.body).toMatchObject({item:{hasChanges:false, members:expect.arrayContaining([
    expect.objectContaining({sourceName:"pin.dtsi",content:pinSource}),
  ])}});
});

test("repairs an unresolved initialization overlay and pins a published include before the first revision", async ({ page, catalogAcceptanceRuntime }, testInfo) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { runtime } = catalogAcceptanceRuntime;
  const db = createPostgresDatabase(runtime.databaseUrl);
  const store = createLocalObjectStore(runtime.objectStoreRoot);
  const auth = makeTestAuthContext({ organizationId: ACCEPTANCE_ORGANIZATION.id, userId: acceptanceCast.acceptanceAdmin.userId });
  const projectId = "cmm";
  const rawSource = '/dts-v1/;\n/include/ "old-board.dtsi"\n/include/ "vendor/power.dtsi"\n'
    + '/ { compatible = "example,cmm"; model = "CMM"; };\n&charger { status = "okay"; };\n';
  const editedSource = rawSource.replace('/include/ "old-board.dtsi"\n', "").replace('model = "CMM"', 'model = "CMM board"');
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await resolveParameterIdentityMode(db);
    await db.query("insert into projects(id,organization_id,name,code,status) values ($1,$2,$3,$4,'initialized')",
      [projectId, auth.organization.id, "CMM 电源控制", "CMM"]);
    const config = await createConfigSet(db, auth, { projectId, name: "default" });
    const { file } = await uploadProjectParameterFile(db, store, auth, { projectId, fileName: "overlay.dts", bytes: Buffer.from(rawSource) });
    await addConfigSetFile(db, auth, { configSetId: config.id, fileId: file.id, role: "overlay", sortOrder: 0 });
    const post = async (path: string, data: unknown) => {
      const result = await catalogJson(page.request, "POST", path, { data });
      expect(result.status, JSON.stringify(result.body)).toBe(201);
      return (result.body as { item: { id: string; resourceId: string } }).item;
    };
    const { resourceId } = await post("/api/v2/shared-dtsi", { name: "CMM 电源定义", sourceName: "power.dtsi",
      content: '/ { charger: charger { compatible = "example,power"; status = "disabled"; }; };\n', changeDescription: "提供 CMM 硬件定义" });
    const publication = await post(`/api/v2/shared-dtsi/${resourceId}/publication-preview`, { expectedRevision: 1 });
    const { id: versionId } = await post(`/api/v2/shared-dtsi/${resourceId}/publications`, { previewId: publication.id, idempotencyKey: randomUUID() });
    const prefix = `/api/v1/projects/${projectId}/config-sets/${config.id}`;
    const refs = async () => (await db.query(`select resource_id, revision_id, mount_path from project_shared_dtsi_references where config_set_id=$1`, [config.id])).rows;
    const revisionRows = async () => (await catalogJson(page.request, "GET", `/api/v2/projects/${projectId}/config-sets/${config.id}/revisions`)).body as { items: { status: string }[] };
    const currentVersion = async () => {
      const result = await db.query<{ version_number: number; storage_key: string }>(
        "select v.version_number, v.storage_key from project_parameter_files f join project_parameter_file_versions v on v.id=f.current_version_id where f.id=$1", [file.id]);
      const row = result.rows[0];
      return { number: row.version_number, source: (await store.get(row.storage_key)).toString("utf8") };
    };
    const selectedSource = `/parameter-admin/projects/${projectId}/configuration?configSet=${config.id}&file=${file.id}&tab=source`;
    const initialize = page.getByRole("button", { name: "以此文件建立首条修订" });
    const preview = page.getByRole("dialog", { name: "建立首条配置修订" });
    await signInCatalogActor(page, "org-admin", selectedSource);
    await dismissXiaozeHint(page);
    const sourcePane = page.getByRole("region", { name: "DTS 编辑工作区" });
    await expect(sourcePane.getByRole("radio", { name: "编辑", exact: true })).toBeEnabled();
    await expect(sourcePane.getByRole("button", { name: "共享 DTSI 依赖", exact: true })).toHaveCount(0);
    await expect(initialize).toBeEnabled();
    await expect(sourcePane.locator(".cm-content")).toContainText("old-board.dtsi");
    await assertNoPageOverflow(page);
    await page.screenshot({ path: testInfo.outputPath("initial-dts-sources.png") });
    await initialize.click();
    await preview.getByRole("textbox", { name: "初始化原因" }).fill("检查入口依赖");
    await expect(preview.getByRole("alert")).toBeVisible();
    await expect(preview).toContainText("old-board.dtsi");
    await expect(preview.getByRole("button", { name: "确认建立首条修订" })).toBeDisabled();
    await preview.getByRole("button", { name: "编辑初始化源码" }).click();

    const editor = page.getByRole("dialog", { name: "编辑初始化源码" });
    const rawText = editor.locator(".cm-content");
    await expect(rawText).toContainText("old-board.dtsi");
    await rawText.fill(editedSource);
    await editor.getByRole("textbox", { name: "修改原因" }).fill("移除过期的开发板依赖，并修正型号");
    await editor.getByRole("button", { name: "保存源码版本" }).click();
    await expect(editor).toBeHidden();
    await expect.poll(currentVersion).toEqual({ number: 2, source: editedSource });
    await page.reload();
    await expect(page.getByRole("region", { name: "DTS 编辑工作区" }).locator(".cm-content")).toContainText("CMM board");
    expect(await currentVersion()).toEqual({ number: 2, source: editedSource });
    expect((await revisionRows()).items).toEqual([]);

    const pins = page.getByRole("dialog", { name: "初始化共享 DTSI 依赖" });
    await initialize.click();
    const initialReason = preview.getByRole("textbox", { name: "初始化原因" });
    await initialReason.fill("使用当前入口和固定的供电库版本");
    await expect(preview.getByRole("alert")).toBeVisible();
    await expect(preview).toContainText("vendor/power.dtsi");
    await preview.getByRole("button", { name: "共享 DTSI 依赖", exact: true }).click();
    await expect(pins.getByText("尚未选择共享依赖。")).toBeVisible();
    const add = pins.getByRole("button", { name: "添加依赖", exact: true });
    const savePins = pins.getByRole("button", { name: "保存依赖" });
    await expect(pins.getByRole("combobox", { name: "共享资源" })).toHaveCount(0);
    await expect(savePins).toBeDisabled();
    await page.screenshot({ path: testInfo.outputPath("initial-pins-empty-1440.png") });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.screenshot({ path: testInfo.outputPath("initial-pins-empty-1280.png") });
    await page.setViewportSize({ width: 1440, height: 900 });
    await add.press("Enter");
    const picker = pins.getByRole("region", { name: "选择依赖版本" });
    const search = picker.getByRole("searchbox", { name: "搜索共享资源" });
    await expect(search).toBeFocused();
    await search.fill("CMM 电源定义");
    await selectControlOption(picker.getByRole("combobox", { name: "共享资源" }), resourceId);
    const stage = picker.getByRole("button", { name: "添加到依赖列表" });
    await expect(stage).toBeDisabled();
    await selectControlOption(picker.getByRole("combobox", { name: "已发布版本" }), versionId);
    const mount = picker.getByRole("textbox", { name: "挂载目录" });
    await mount.fill("../vendor");
    await expect(picker.getByRole("alert")).toContainText("相对目录");
    await expect(stage).toBeDisabled();
    await mount.fill("vendor");
    await page.screenshot({ path: testInfo.outputPath("initial-pins-picker-1440.png") });
    await page.setViewportSize({ width: 1280, height: 800 });
    await assertNoPageOverflow(page);
    await expect(savePins).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath("initial-pins-picker-1280.png") });
    await stage.press("Enter");
    const change = pins.getByRole("button", { name: "更改依赖", exact: true });
    await expect(change).toBeFocused();
    await expect(pins.getByRole("list", { name: "直接依赖" })).toContainText("CMM 电源定义 · v1");
    await expect(savePins).toBeDisabled();
    const pinsPath = `${prefix}/initial-configuration/shared-pins`;
    expect((await catalogJson(page.request, "GET", pinsPath)).body).toMatchObject({ item: { pins: [] } });
    const reason = pins.getByRole("textbox", { name: "修改原因" });
    await reason.fill("固定供电库发布版本");
    await page.screenshot({ path: testInfo.outputPath("initial-pins-staged-1280.png") });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: testInfo.outputPath("initial-pins-staged-1440.png") });
    await savePins.click();
    await expect(pins).toBeHidden();
    const composition = preview.getByRole("region", { name: "本次修订的共享依赖" });
    await expect(composition).toContainText("vendor/power.dtsi");
    await expect(initialReason).toHaveValue("使用当前入口和固定的供电库版本");
    await expect(preview.getByRole("button", { name: "确认建立首条修订" })).toBeEnabled();
    await page.reload();
    await initialize.click();
    await preview.getByRole("button", { name: "共享 DTSI 依赖", exact: true }).click();
    const savedList = pins.getByRole("list", { name: "直接依赖" });
    await expect(savedList).toContainText("vendor");
    await expect(savedList).toContainText("CMM 电源定义 · v1");
    const staged = await catalogJson(page.request, "GET", pinsPath);
    expect(staged.body).toMatchObject({ item: { pins: [{ resourceId, versionId, mountPath: "vendor" }] } });
    expect(await refs()).toEqual([]);
    expect((await revisionRows()).items).toEqual([]);
    await pins.getByRole("button", { name: "关闭", exact: true }).click();

    await expect(composition).toContainText("CMM 电源定义 · v1");
    await expect(composition).toContainText("vendor/power.dtsi");
    await preview.getByRole("textbox", { name: "初始化原因" }).fill("使用当前入口和固定的供电库版本");
    await preview.getByRole("button", { name: "确认建立首条修订" }).click();
    await expect(preview).toBeHidden();
    await expect(initialize).toBeHidden();
    expect((await revisionRows()).items).toMatchObject([{ status: "resolved" }]);
    expect(await refs()).toEqual([{ resource_id: resourceId, revision_id: versionId, mount_path: "vendor" }]);
    expect(await currentVersion()).toEqual({ number: 2, source: editedSource });

    const resolved = page.getByRole("region", { name: "DTS 编辑工作区" });
    await resolved.getByRole("radio", { name: "编辑", exact: true }).click();
    const cm = resolved.locator(".cm-content");
    await expect(cm).not.toHaveAttribute("aria-readonly", "true");
    await cm.click();
    await cm.press("Control+End");
    await page.keyboard.insertText("/* resolved editor */");
    await resolved.getByRole("button", { name: "保存修改" }).click();
    const save = page.getByRole("dialog", { name: "保存 DTS 修改" });
    await save.getByRole("textbox", { name: "DTS 修改原因" }).fill("核对已解析的源码保存流程");
    await save.getByRole("button", { name: "直接应用修改" }).click();
    await expect(save).toBeHidden();
    await expect.poll(currentVersion).toEqual({ number: 3, source: editedSource + "/* resolved editor */" });
    expect(errors).toEqual([]);
  } finally {
    await db.close();
  }
});
