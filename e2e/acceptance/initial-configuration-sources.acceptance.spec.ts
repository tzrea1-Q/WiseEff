import "./helpers/loadAcceptanceEnvironment";
import { randomUUID } from "node:crypto";
import { expect } from "playwright/test";
import { createLocalObjectStore } from "../../server/modules/logs/objectStore";
import { addConfigSetFile, createConfigSet } from "../../server/modules/parameter-files/configSetService";
import { uploadProjectParameterFile } from "../../server/modules/parameter-files/service";
import { resolveParameterIdentityMode } from "../../server/modules/parameter-kernel/parameterIdentityMode";
import { createPostgresDatabase } from "../../server/shared/database/client";
import { makeTestAuthContext } from "../../server/testing/authContext";
import { ACCEPTANCE_ORGANIZATION, acceptanceCast } from "./helpers/cast";
import { assertNoPageOverflow, catalogJson, dismissXiaozeHint, signInCatalogActor } from "./helpers/catalogBrowser";
import { test } from "./helpers/catalogFixtureRuntime";
import { selectControlOption } from "./helpers/selectControl";

test.use({ catalogRuntimeScope: import.meta.url, catalogRuntimeDatabaseUrl: process.env.TEST_DATABASE_URL });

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
    await expect(sourcePane.getByRole("button", { name: "共享 DTSI 依赖", exact: true })).toBeEnabled();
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
    await page.getByRole("button", { name: "共享 DTSI 依赖", exact: true }).click();
    await selectControlOption(pins.getByRole("combobox", { name: "共享资源" }), resourceId);
    await selectControlOption(pins.getByRole("combobox", { name: "已发布版本" }), versionId);
    await pins.getByRole("textbox", { name: "挂载目录" }).fill("vendor");
    await pins.getByRole("button", { name: "添加到依赖列表" }).click();
    await pins.getByRole("textbox", { name: "修改原因" }).fill("固定供电库发布版本");
    await pins.getByRole("button", { name: "保存依赖" }).click();
    await expect(pins).toBeHidden();
    await page.reload();
    await page.getByRole("button", { name: "共享 DTSI 依赖", exact: true }).click();
    await expect(pins).toContainText("vendor");
    const staged = await catalogJson(page.request, "GET", `${prefix}/initial-configuration/shared-pins`);
    expect(staged.body).toMatchObject({ item: { pins: [{ resourceId, versionId, mountPath: "vendor" }] } });
    expect(await refs()).toEqual([]);
    expect((await revisionRows()).items).toEqual([]);
    await pins.getByRole("button", { name: "关闭", exact: true }).click();

    await initialize.click();
    const composition = preview.getByRole("region", { name: "本次修订的共享依赖" });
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
