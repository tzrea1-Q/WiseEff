import "./helpers/loadAcceptanceEnvironment";
import { expect } from "playwright/test";
import { test } from "./helpers/catalogFixtureRuntime";
import { catalogJson, catalogScreenshot, openCatalogAt, CATALOG_EXPECTED_API_FAILURES } from "./helpers/catalogBrowser";
import { useBrowserDiagnostics } from "./helpers/browserDiagnostics";
import { acceptanceCast } from "./helpers/cast";
import { growDefinitionRevisionHistory } from "./helpers/definitionRevisionHistory";
import { retiredPowerSubjectSuccessorBundle } from "../../server/modules/catalog-kernel/runtime/catalogChain.fixture";
import { adoptPreexistingCatalog } from "../../server/modules/catalog-publication/runtime/adoption";
import { revisePublicationPolicy } from "../../server/modules/catalog-publication/authorization/policy";
import { MANAGED_INSTANCE_POLICY_CONFIRMATION } from "../../server/modules/catalog-publication/authorization/types";
import { collectPublicationPolicyInstanceSnapshot } from "../../server/modules/catalog-publication/authorization/instanceSnapshot";
import { CATALOG_CAPABILITY_CONTRACT_REVISION } from "../../server/modules/catalog-publication/builder/types";
import { createUserInvocation } from "../../server/modules/auth/trustedInvocation";
import { getAuthContext } from "../../server/modules/auth/repository";
import { createPostgresDatabase, getRootPostgresPool, type RootDatabase } from "../../server/shared/database/client";
import { createCatalogInstaller } from "../../server/modules/catalog-kernel/install/installer";
import { runPublicationManagerOnce } from "../../server/modules/catalog-publication/jobs/manager";
import {
  catalogDefinitionListResponseSchema, catalogDefinitionResponseSchema,
  catalogPublicationCandidateResponseSchema, catalogPublicationJobResponseSchema,
} from "../../server/modules/contracts/dtoSchemas/parameterCatalog";

test.use({ catalogRuntimeScope: import.meta.url });
const candidatePath = "/api/v2/catalog/publication-candidates";
useBrowserDiagnostics(test, { expectedApiFailures: [...CATALOG_EXPECTED_API_FAILURES,
  { method: "POST", path: candidatePath, status: 409, exact: true }] });

function activateNext(db: RootDatabase) {
  const pool = getRootPostgresPool(db)!;
  return runPublicationManagerOnce({ db, pool, installer: createCatalogInstaller(pool),
    resolvePublisherActor: async (principalId) => createUserInvocation(await getAuthContext(db, principalId)),
    ownerId: "definition-content-browser-manager" });
}

test.beforeAll(async ({ catalogAcceptanceRuntime }) => {
  const { runtime, fixture } = catalogAcceptanceRuntime;
  const db = createPostgresDatabase(runtime.databaseUrl);
  const pool = getRootPostgresPool(db)!;
  const actorId = acceptanceCast.acceptanceAdmin.userId;
  const actor = createUserInvocation(await getAuthContext(db, actorId));
  try {
    // Only this fixture-owned database is adopted and enabled. Missing publication
    // capability is a setup failure, never a conditional pass or skip.
    const verification = await pool.query<{ compiled_fingerprint: string }>(
      "select compiled_fingerprint from parameter_catalog.catalog_materializations where release_id = $1", [fixture.chain.pinF.id]);
    expect(verification.rows[0]?.compiled_fingerprint).toMatch(/^sha256:[a-f0-9]{64}$/u);
    const adopted = await adoptPreexistingCatalog(pool, {
      expectedCurrent: fixture.chain.pinF, actorPrincipalId: actorId,
      sourceBytes: Buffer.from(JSON.stringify(retiredPowerSubjectSuccessorBundle())),
      artifactDigest: fixture.chain.pinF.digest, evidenceKind: "synthetic-fixture",
      adoptionEvidence: { source_bundle_digest: fixture.chain.pinF.digest,
        verification_digest: verification.rows[0]!.compiled_fingerprint, data_mode: "fresh",
        collected_at: new Date().toISOString(), approved_by: actorId },
    });
    expect(adopted.ok).toBe(true);
    const snapshot = await collectPublicationPolicyInstanceSnapshot(db);
    const enabled = await revisePublicationPolicy(db, { trustedActor: actor, publicationEnabled: true,
      lowRiskSingleActorPublish: true, capabilityContractRevision: CATALOG_CAPABILITY_CONTRACT_REVISION,
      mode: "execute", managedInstance: { confirmation: MANAGED_INSTANCE_POLICY_CONFIRMATION,
        expectedDatabaseOid: snapshot.databaseOid, expectedCurrentId: fixture.chain.pinF.id,
        expectedCurrentDigest: fixture.chain.pinF.digest, expectedPolicyRevision: snapshot.policyRevision,
        expectedFrozen: snapshot.frozen, expectedAdopted: snapshot.adopted } });
    expect(enabled.ok).toBe(true);
  } finally {
    await db.close();
  }
});

test("#1298 administrator clears optional content and round-trips DTS examples after refresh", async ({ page, catalogAcceptanceRuntime }, testInfo) => {
  const verifyGiBHistory = process.env.WISEEFF_TEST_GIB_CATALOG === "1";
  test.setTimeout(verifyGiBHistory ? 45 * 60_000 : 180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { runtime, fixture } = catalogAcceptanceRuntime;
  const db = createPostgresDatabase(runtime.databaseUrl);
  const activate = () => activateNext(db);
  try {
    await openCatalogAt(page, "org-admin");
    const surface = await catalogJson(page.request, "GET", "/api/v2/catalog/publication-surface");
    expect(surface.status).toBe(200);
    expect(surface.body).toMatchObject({ item: { authoringAllowed: true, publishingAllowed: true } });

    const propertyKey = `clear_content_${Date.now().toString(36)}`;
    const created = await catalogJson(page.request, "POST", "/api/v2/catalog/publication-candidates", {
      headers: { "X-WiseEff-Catalog-Release": fixture.chain.pinF.id },
      data: { changeSet: [{ op: "create-definition", subjectId: fixture.chargerSubjectId, propertyKey,
        content: { displayName: "可清空的电流定义", documentation: "原有说明", description: "保留的隐藏描述",
          unit: "mA", valueSchema: { type: "integer", minimum: 0 }, examples: [100, 200] } }] },
    });
    expect(created.status).toBe(201);
    const candidateId = (created.body as { item: { id: string } }).item.id;
    const published = await catalogJson(page.request, "POST", `/api/v2/catalog/publication-candidates/${candidateId}/publish`, {
      headers: { "X-WiseEff-Catalog-Release": fixture.chain.pinF.id }, data: { idempotencyKey: propertyKey },
    });
    expect(published.status).toBe(201);
    expect(await activate()).toBe("claimed");
    const listed = await catalogJson(page.request, "GET", `/api/v2/catalog/subjects/${fixture.chargerSubjectId}/definitions`);
    expect(listed.status).toBe(200);
    const definition = catalogDefinitionListResponseSchema.parse(listed.body).items.find((item) => item.propertyKey === propertyKey);
    expect(definition).toBeDefined();
    const definitionId = definition!.id;
    const route = `?subjectId=${fixture.chargerSubjectId}&definitionId=${definitionId}`;
    await openCatalogAt(page, "org-admin", route);
    const editor = page.getByRole("region", { name: "定义详情" });
    await expect(editor.getByLabel("单位")).toHaveValue("mA");
    const examples = editor.getByLabel("示例（DTS 或 JSON）");
    await expect(examples).toHaveValue("[100,200]");
    await examples.fill("[invalid");
    await editor.getByLabel("修改原因").fill("清除错误的单位与示例");
    await editor.getByRole("button", { name: "保存内容修订" }).click();
    await expect(editor.getByText("示例格式无效，请填写 DTS 属性语句、DTS 取值或 JSON 示例数组。当前输入已保留。")).toBeVisible();
    await expect(examples).toHaveValue("[invalid");
    await editor.getByLabel("单位").focus();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.press("Backspace");
    await examples.focus();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.press("Backspace");
    await expect(editor.getByText(/本次将移除：单位、示例/)).toBeVisible();
    await catalogScreenshot(page, testInfo, "issue1298-optional-content-removal-preview");
    const draftDisplayName = "实验室充电电流限制";
    const latestDocumentation = "另一位编辑者已补充电流限制的测量条件";
    const reviewedRelease = await test.step("Recover the draft against a concurrently published revision in the open editor", async () => {
      await editor.getByLabel("显示名").fill(draftDisplayName);
      const previousRelease = definition!.currentRevision.publishedInCatalogReleaseId;
      const headers = { "X-WiseEff-Catalog-Release": previousRelease };
      const remote = await catalogJson(page.request, "POST", candidatePath, { headers, data: { changeSet: [{
        op: "revise-definition", definitionId, class: "documentation",
        content: { displayName: "台架充电电流限制", documentation: latestDocumentation,
          valueSchema: definition!.currentRevision.valueShape.schema },
      }] } });
      expect(remote.status, JSON.stringify(remote.body)).toBe(201);
      const remoteId = (remote.body as { item: { id: string } }).item.id;
      const remoteJob = await catalogJson(page.request, "POST", `${candidatePath}/${remoteId}/publish`,
        { headers, data: { idempotencyKey: remoteId } });
      expect(remoteJob.status).toBe(201);
      expect(await activate()).toBe("claimed");
      const latestRelease = (await collectPublicationPolicyInstanceSnapshot(db)).currentReleaseId;
      expect(latestRelease).not.toBe(previousRelease);

      const writes: string[] = [];
      page.on("request", request => {
        const path = new URL(request.url()).pathname;
        if (request.method() === "POST" && path.startsWith(candidatePath)) writes.push(path);
      });
      const refused = page.waitForResponse(response =>
        response.request().method() === "POST" && new URL(response.url()).pathname === candidatePath);
      const save = editor.getByRole("button", { name: "保存内容修订" });
      await save.click();
      const response = await refused;
      expect(response.status()).toBe(409);
      expect(await response.json()).toMatchObject({ error: { details: { reason: "release-drift",
        expectedCatalogReleaseId: previousRelease, currentCatalogReleaseId: latestRelease } } });
      await expect(editor.getByText(/目录版本已变化/u).first()).toBeVisible();
      await expect(save).toBeDisabled();
      await editor.getByRole("button", { name: "加载最新修订" }).press("Enter");
      const review = editor.getByRole("region", { name: "核对最新修订" });
      const confirm = review.getByRole("button", { name: "确认并继续编辑" });
      await expect(confirm).toBeDisabled();
      const conflictingName = review.getByRole("group", { name: "显示名" });
      await expect(conflictingName).toContainText(draftDisplayName);
      await expect(conflictingName).toContainText("台架充电电流限制");
      await conflictingName.getByRole("radio", { name: "使用我的输入" }).check();
      await expect(confirm).toBeEnabled();
      await confirm.scrollIntoViewIfNeeded();
      await catalogScreenshot(page, testInfo, "definition-release-drift-review");
      await confirm.press("Enter");
      await expect(page).toHaveURL(url => url.searchParams.get("catalogReleaseId") === latestRelease &&
        url.searchParams.get("definitionId") === definitionId);
      await expect(editor.getByLabel("显示名")).toHaveValue(draftDisplayName);
      await expect(editor.getByLabel("说明", { exact: true })).toHaveValue(latestDocumentation);
      await expect(editor.getByLabel("单位")).toHaveValue("");
      await expect(examples).toHaveValue("");
      await expect(editor.getByLabel("修改原因")).toHaveValue("清除错误的单位与示例");
      await expect(save).toBeEnabled();
      expect(writes).toEqual([candidatePath]);
      return latestRelease;
    });
    const revised = page.waitForRequest(request => request.method() === "POST" && new URL(request.url()).pathname === candidatePath);
    const queued = page.waitForResponse((response) => response.request().method() === "POST" && /\/publication-candidates\/[^/]+\/publish$/u.test(new URL(response.url()).pathname));
    await editor.getByRole("button", { name: "保存内容修订" }).click();
    const request = await revised;
    expect(request.headers()["x-wiseeff-catalog-release"]).toBe(reviewedRelease);
    expect(request.postDataJSON()).toMatchObject({ changeSet: [{
      op: "revise-definition", definitionId, reason: "清除错误的单位与示例",
      content: { displayName: draftDisplayName, documentation: latestDocumentation, unit: null, examples: null },
    }] });
    expect((await queued).status()).toBe(201);
    expect(await activate()).toBe("claimed");
    await expect(editor.getByRole("region", { name: "内容修订结果" })).toContainText("已生效", { timeout: 30_000 });
    await page.reload();
    await expect(editor.getByLabel("单位")).toHaveValue("");
    await expect(editor.getByLabel("示例（DTS 或 JSON）")).toHaveValue("");
    const read = await catalogJson(page.request, "GET", `/api/v2/catalog/definitions/${definitionId}`);
    expect(read.status).toBe(200);
    const current = catalogDefinitionResponseSchema.parse(read.body).item;
    expect(current.currentRevision).toMatchObject({ revisionNumber: 3, displayName: draftDisplayName,
      unit: null, examples: [], documentation: latestDocumentation });
    const history = await catalogJson(page.request, "GET", `/api/v2/catalog/definitions/${definitionId}/revisions/${definition!.currentRevision.id}`);
    expect(history.status).toBe(200);
    expect(history.body).toMatchObject({ item: { revisionNumber: 1, unit: { symbol: "mA" }, examples: [100, 200] } });
    await catalogScreenshot(page, testInfo, "issue1298-optional-content-removal-reread");

    const currentPin = await collectPublicationPolicyInstanceSnapshot(db);
    const stringList = await catalogJson(page.request, "POST", "/api/v2/catalog/publication-candidates", {
      headers: { "X-WiseEff-Catalog-Release": currentPin.currentReleaseId! },
      data: { changeSet: [{ op: "create-definition", subjectId: fixture.chargerSubjectId, propertyKey: "trx_plim",
        content: { displayName: "收发功率限制参数", documentation: "字符串列表示例回读检查",
          valueSchema: { type: "array", items: { type: "string" } } } }] },
    });
    expect(stringList.status).toBe(201);
    const stringCandidateId = (stringList.body as { item: { id: string } }).item.id;
    const stringPublished = await catalogJson(page.request, "POST", `/api/v2/catalog/publication-candidates/${stringCandidateId}/publish`, {
      headers: { "X-WiseEff-Catalog-Release": currentPin.currentReleaseId! }, data: { idempotencyKey: "trx-plim-fixture" },
    });
    expect(stringPublished.status).toBe(201);
    expect(await activate()).toBe("claimed");
    const stringDefinitions = await catalogJson(page.request, "GET", `/api/v2/catalog/subjects/${fixture.chargerSubjectId}/definitions`);
    expect(stringDefinitions.status).toBe(200);
    const stringDefinition = catalogDefinitionListResponseSchema.parse(stringDefinitions.body).items.find((item) => item.propertyKey === "trx_plim")!;
    expect(stringDefinition).toBeDefined();
    if (verifyGiBHistory) await growDefinitionRevisionHistory(db, page.request, fixture.chargerSubjectId, activate);
    const stringParent = await collectPublicationPolicyInstanceSnapshot(db);
    await openCatalogAt(page, "org-admin", `?subjectId=${fixture.chargerSubjectId}&definitionId=${stringDefinition.id}`);
    const values = ["5017", "5500", "1200", "-1", "2", "-1", "-1", "-1",
      "12000", "12000", "2300", "-1", "6|9|10", "-1", "3", "-1",
      "12000", "12000", "2300", "-1", "255", "-1", "3|4", "-1"];
    const commentedRows = [0, 8, 16].map((start, row) =>
      `${values.slice(start, start + 8).map((value) => JSON.stringify(value)).join(", ")}${row < 2 ? "," : ";"} /* row ${row + 1}: 6|9|10, >; */`);
    await editor.getByLabel("示例（DTS 或 JSON）").fill(`/* power limits */ trx_plim =\n\t${commentedRows.join("\n\t")} // end`);
    await editor.getByLabel("修改原因").fill("补充完整 DTS 字符串列表示例");
    await catalogScreenshot(page, testInfo, "dts-string-list-example-input");
    const stringQueued = page.waitForResponse((response) => response.request().method() === "POST" && /\/publication-candidates\/[^/]+\/publish$/u.test(new URL(response.url()).pathname));
    await editor.getByRole("button", { name: "保存内容修订" }).click();
    const stringResponse = await stringQueued;
    expect(stringResponse.status()).toBe(201);
    const stringJobId = (await stringResponse.json()).item.id as string;
    expect(await activate()).toBe("claimed");
    await expect(editor.getByRole("region", { name: "内容修订结果" })).toContainText("已生效", { timeout: 30_000 });
    await page.reload();
    await expect(editor.getByLabel("示例（DTS 或 JSON）")).toHaveValue(JSON.stringify([values]));
    const stringRead = await catalogJson(page.request, "GET", `/api/v2/catalog/definitions/${stringDefinition.id}`);
    expect(stringRead.status).toBe(200);
    const stringRevision = catalogDefinitionResponseSchema.parse(stringRead.body).item.currentRevision;
    expect(stringRevision).toMatchObject({ examples: [values], revisionNumber: stringDefinition.currentRevision.revisionNumber + 1 });
    expect(stringRevision.id).not.toBe(stringDefinition.currentRevision.id);
    const stringReceipt = await db.query<{ release_id: string; predecessor_release_id: string; storage_format: string }>(`
      select r.release_id, r.predecessor_release_id, a.storage_format
        from parameter_catalog.catalog_activation_receipts r join catalog_publication.release_artifacts a
          on a.artifact_digest=r.release_digest
       where r.publication_job_id=$1 and r.kind='online-publication'`, [stringJobId]);
    expect(stringReceipt.rows).toEqual([{ release_id: stringRevision.publishedInCatalogReleaseId,
      predecessor_release_id: stringParent.currentReleaseId, storage_format: "successor-v1" }]);
  } finally {
    await db.close();
  }
});

test("recovers a queued definition revision after another publication, editor close and tab reload", async ({ page, catalogAcceptanceRuntime }, testInfo) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { runtime, fixture } = catalogAcceptanceRuntime;
  const db = createPostgresDatabase(runtime.databaseUrl);
  const keyA = "queued_current_limit";
  const keyB = "queued_voltage_limit";
  const draftA = "恒流阶段的测量条件";
  const reasonA = "补充恒流阶段的验证步骤";
  const draftB = "恒压阶段的测量条件";
  const reasonB = "补充恒压阶段的验证步骤";
  try {
    const parent = await collectPublicationPolicyInstanceSnapshot(db);
    const headers = { "X-WiseEff-Catalog-Release": parent.currentReleaseId! };
    const seeded = await catalogJson(page.request, "POST", candidatePath, { headers, data: { changeSet: [keyA, keyB].map(propertyKey => ({
      op: "create-definition", subjectId: fixture.chargerSubjectId, propertyKey,
      content: { displayName: propertyKey, documentation: "初始测量条件", valueSchema: { type: "integer" } },
    })) } });
    expect(seeded.status, JSON.stringify(seeded.body)).toBe(201);
    const seedId = catalogPublicationCandidateResponseSchema.parse(seeded.body).item.id;
    const published = await catalogJson(page.request, "POST", `${candidatePath}/${seedId}/publish`,
      { headers, data: { idempotencyKey: seedId } });
    expect(published.status).toBe(201);
    expect(await activateNext(db)).toBe("claimed");
    const list = await catalogJson(page.request, "GET", `/api/v2/catalog/subjects/${fixture.chargerSubjectId}/definitions`);
    const { items, catalogReleaseId: base } = catalogDefinitionListResponseSchema.parse(list.body);
    const definitionA = items.find(item => item.propertyKey === keyA)!;
    const definitionB = items.find(item => item.propertyKey === keyB)!;

    await openCatalogAt(page, "org-admin", `?subjectId=${fixture.chargerSubjectId}&q=queued_`);
    const editor = page.getByRole("region", { name: "定义详情" });
    const documentation = editor.getByLabel("说明", { exact: true });
    const reason = editor.getByLabel("修改原因");
    const save = editor.getByRole("button", { name: "保存内容修订" });
    const load = editor.getByRole("button", { name: "加载最新修订", exact: true });
    const open = (key: string) => page.getByRole("button", { name: `编辑 ${key}`, exact: true }).click();
    const close = async () => {
      await page.getByRole("dialog", { name: /^编辑 /u }).getByRole("button", { name: "关闭", exact: true }).first().click();
      await expect(editor).toBeHidden();
    };
    const submit = async (definitionId: string, releaseId: string, edit: string, editReason: string) => {
      const [candidate, queued] = await Promise.all([
        page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === candidatePath),
        page.waitForResponse(r => r.request().method() === "POST" && /\/publication-candidates\/[^/]+\/publish$/u.test(new URL(r.url()).pathname)),
        save.click(),
      ]);
      expect(candidate.status()).toBe(201);
      expect(candidate.request().headers()["x-wiseeff-catalog-release"]).toBe(releaseId);
      expect(candidate.request().postDataJSON()).toMatchObject({
        changeSet: [{ definitionId, reason: editReason, content: { documentation: edit } }],
      });
      expect(queued.status()).toBe(201);
      const job = catalogPublicationJobResponseSchema.parse(await queued.json()).item;
      expect(job.status).toBe("queued");
      await expect(editor.getByRole("region", { name: "内容修订结果" })).toContainText("入队");
      return job.id;
    };
    const readRevision = async (id: string) => {
      const read = await catalogJson(page.request, "GET", `/api/v2/catalog/definitions/${id}`);
      expect(read.status).toBe(200);
      return catalogDefinitionResponseSchema.parse(read.body).item.currentRevision;
    };

    await open(keyA);
    await documentation.fill(draftA);
    await reason.fill(reasonA);
    await submit(definitionA.id, base, draftA, reasonA);
    await close();
    await open(keyB);
    await documentation.fill(draftB);
    await reason.fill(reasonB);
    const staleJobId = await submit(definitionB.id, base, draftB, reasonB);

    const writes: string[] = [];
    page.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (request.method() === "POST" && path.startsWith(candidatePath)) writes.push(path);
    });
    expect(await activateNext(db)).toBe("claimed");
    const activeA = await readRevision(definitionA.id);
    expect(activeA).toMatchObject({ revisionNumber: 2, documentation: draftA });
    expect(await activateNext(db)).toBe("claimed");
    const staleJob = await catalogJson(page.request, "GET", `/api/v2/catalog/publications/${staleJobId}`);
    expect(staleJob.body).toMatchObject({ item: { status: "needs-rebase", effective: false } });
    expect(await readRevision(definitionB.id)).toMatchObject({ revisionNumber: 1, documentation: "初始测量条件" });
    await expect(load).toBeVisible({ timeout: 30_000 });
    await expect(editor.getByRole("status").filter({ hasText: "目录版本已变化，本次修订尚未生效" })).toBeVisible();
    await expect(page).toHaveURL(url => url.searchParams.get("catalogReleaseId") === base && url.searchParams.get("definitionId") === definitionB.id);
    await expect(documentation).toHaveValue(draftB);
    await expect(reason).toHaveValue(reasonB);
    await load.scrollIntoViewIfNeeded();
    await catalogScreenshot(page, testInfo, "queued-definition-needs-rebase");

    await close();
    await expect(page).toHaveURL(url => url.searchParams.get("catalogReleaseId") === activeA.publishedInCatalogReleaseId, { timeout: 30_000 });
    await open(keyB);
    await expect(documentation).toHaveValue(draftB);
    await expect(reason).toHaveValue(reasonB);
    await page.reload();
    await expect(documentation).toHaveValue(draftB);
    await expect(reason).toHaveValue(reasonB);
    await load.click();
    const review = editor.getByRole("region", { name: "核对最新修订" });
    await expect(review).toContainText("这条参数的修订没有变化");
    const confirm = review.getByRole("button", { name: "确认并继续编辑" });
    await confirm.scrollIntoViewIfNeeded();
    await catalogScreenshot(page, testInfo, "queued-definition-draft-recovered");
    await confirm.click();
    await expect(save).toBeEnabled();
    await expect(documentation).toHaveValue(draftB);
    await expect(reason).toHaveValue(reasonB);
    expect(writes).toEqual([]);

    await submit(definitionB.id, activeA.publishedInCatalogReleaseId, draftB, reasonB);
    expect(await activateNext(db)).toBe("claimed");
    await expect(editor.getByRole("region", { name: "内容修订结果" })).toContainText("已生效", { timeout: 30_000 });
    expect(await readRevision(definitionA.id)).toEqual(activeA);
    expect(await readRevision(definitionB.id)).toMatchObject({ revisionNumber: 2, documentation: draftB });
    expect(writes).toHaveLength(2);
  } finally {
    await db.close();
  }
});
