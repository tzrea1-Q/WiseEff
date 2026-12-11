import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPostgresDatabase, getRootPostgresPool } from "../../shared/database/client";
import { createHttpServer } from "../../shared/http/server";
import { createRouter } from "../../shared/http/router";
import { requestJson } from "../../test/testClient";
import { makeTestAuthContext } from "../../testing/authContext";
import { createEphemeralTestDatabase } from "../../testing/testDatabase";
import { installDriverSourceFixture } from "../../testing/parameterCatalog/driverSource";
import { captureConfigurationSourceState } from "../../testing/parameterCatalog/configurationSource";
import { publishReloadDefinitionSuccessor, reloadDefinitionFixtureBundle } from "../../testing/parameterCatalog/reloadDefinition";
import { adoptProjectDtsDefinitionRevisions } from "../catalog-publication/jobs/projectRevisionAdoption";
import { createTrustedRefusalAuditSink } from "../audit/trustedRefusalSink";
import { provisionPublicationRuntimeLogins, dropLabRuntimeLogins } from "../catalog-publication/runtime/provisionRuntimeLogins";
import { createLocalObjectStore } from "../logs/objectStore";
import { asValueClient, exportCanonicalBindingSource, listCatalogBindingRowsForProject, loadPublishedCatalog, syncPublishedCatalogProjectValuesInTransaction, verifyCanonicalSourceReimport } from "../parameter-bindings/catalogProjectValueSync";
import { loadOwnedProjectValueSourcePin } from "../parameter-bindings/values";
import { ingestConfigRevision } from "../parameter-topology/ingestService";
import { createBaseline, type RestorePreviewResult } from "./baselineService";
import { createConfigSet, addConfigSetFile } from "./configSetService";
import { evaluateReleaseReadiness } from "./releaseReadinessService";
import { registerParameterFileRoutes } from "./routes";
import { uploadProjectParameterFile } from "./service";
import type { SourceRevisionPreview } from "./sourceRevisionService";

const ORG = "org-restore-dts", PROJECT = "project-restore-dts", USER = "user-restore-dts";
const auth = makeTestAuthContext({ organizationId: ORG,userId: USER,roles: [{ roleId: "admin",projectId: null }] });
const rootText = '/dts-v1/;\n/include/ "common.dtsi"\n/ { compatible = "test,board"; model = "snapshot restore"; };\n';
const includeText = '/ { charger: charger { compatible = "acme,power"; iin_max = <36>; }; };\n';
const overlayText = '/dts-v1/; /plugin/; &charger { iin_max = <48>; };\n';

describe("complete root/include/overlay snapshot restore",{ timeout: 120_000 },() => {
  let lane: Awaited<ReturnType<typeof createEphemeralTestDatabase>>, db: ReturnType<typeof createPostgresDatabase>, api: ReturnType<typeof createPostgresDatabase>;
  let directory: string,storage: ReturnType<typeof createLocalObjectStore>,configSetId: string,baselineId: string,bindingId: string;
  let overlayFileId: string;
  const token = `restore_dts_${process.pid}`;
  const route = () => { const router = createRouter(); registerParameterFileRoutes(router,{ db: api,objectStore: storage,getCurrentAuthContext: () => auth,
    refusalAuditSink: createTrustedRefusalAuditSink(db) }); return createHttpServer(router); };
  const post = <T,>(path: string,body: unknown) => requestJson<T>(route(),path,{ method: "POST",body: JSON.stringify(body) });
  const baselinePath = (operation: string, id = baselineId) => `/api/v1/projects/${PROJECT}/baselines/${id}/${operation}`;
  async function captureBaseline(client: typeof db, name: string) {
    const gate = await evaluateReleaseReadiness(client,auth,{ configSetId },{ objectStore: storage });
    expect(gate.canCreateBaseline,JSON.stringify(gate)).toBe(true);
    return createBaseline(client,auth,{ configSetId,name,gateToken: gate.gateToken,
      acknowledgedWarningIds: gate.warnings.filter((row) => row.acknowledgementRequired).map((row) => row.id) },{},{ objectStore: storage });
  }
  async function editDts(text: string,key: string) {
    const binding = (await listCatalogBindingRowsForProject(api,auth,{ projectId: PROJECT }))[0]!;
    const pin = await loadOwnedProjectValueSourcePin(api,{ organizationId: ORG,projectId: PROJECT,bindingId,projectValueId: binding.currentValueId });
    const candidate = await post<{ item: { id: string } }>(`/api/v1/projects/${PROJECT}/parameter-file-candidates`,{ fileId: overlayFileId,fileName: "limits.dts",
      intent: "source_revision",expectedCurrentVersionId: pin!.fileVersionId,expectedConfigRevisionId: pin!.configRevisionId,clientMutationId: `${key}-candidate`,contentBase64: Buffer.from(text).toString("base64") });
    expect(candidate.status,candidate.bodyText).toBe(201);
    const preview = await requestJson<{ item: SourceRevisionPreview }>(route(),`/api/v1/projects/${PROJECT}/parameter-file-candidates/${candidate.body.item.id}/source-preview`);
    expect(preview.status,preview.bodyText).toBe(200);
    const applied = await post(`/api/v1/projects/${PROJECT}/parameter-file-candidates/${candidate.body.item.id}/source-apply`,{
      expectedCurrentVersionId: pin!.fileVersionId,expectedProofToken: preview.body.item.proofToken,reason: "Exercise restored source continuity",clientMutationId: key });
    expect(applied.status,applied.bodyText).toBe(200);
  }
  beforeAll(async () => {
    lane = await createEphemeralTestDatabase("restore-dts"); db = createPostgresDatabase(lane.url);
    directory = await mkdtemp(join(tmpdir(),"wiseeff-restore-dts-")); storage = createLocalObjectStore(directory);
    await db.query("insert into organizations(id,name) values ($1,'Restore DTS')",[ORG]);
    await db.query("insert into users(id,organization_id,name,title,is_active) values ($1,$2,'Restore DTS','Admin',true)",[USER,ORG]);
    await db.query("insert into user_role_bindings(id,user_id,organization_id,role_id) values ('restore-dts-admin',$1,$2,'admin')",[USER,ORG]);
    await db.query("insert into projects(id,organization_id,name,code,status) values ($1,$2,'Restore DTS','RDTS','initialized')",[PROJECT,ORG]);
    await installDriverSourceFixture(db,auth,{ subjectId: "csub_acme_power",compatible: "acme,power",businessName: "Restore DTS",driverName: "Power",idempotencyKey: "restore-dts-register",reason: "Snapshot restore test" });
    configSetId = (await createConfigSet(db,auth,{ projectId: PROJECT,name: "Complete DTS" })).id;
    const definitions = [{ name: "board.dts",content: rootText,role: "base" as const },{ name: "common.dtsi",content: includeText,role: "include" as const },
      { name: "limits.dts",content: overlayText,role: "overlay" as const },{ name: "metadata.json",content: '{"unmapped":true}',role: "charging" as const }];
    const members = [];
    for (const [sortOrder,entry] of definitions.entries()) {
      const uploaded = await uploadProjectParameterFile(db,storage,auth,{ projectId: PROJECT,fileName: entry.name,bytes: Buffer.from(entry.content) });
      await addConfigSetFile(db,auth,{ configSetId,fileId: uploaded.file.id,role: entry.role === "include" ? "misc" : entry.role,sortOrder });
      members.push({ fileId: uploaded.file.id,fileVersionId: uploaded.version.id,fileName: entry.name,sourceName: entry.name,
        format: uploaded.file.format,content: entry.content,role: entry.role,sortOrder });
      if (entry.role === "overlay") overlayFileId = uploaded.file.id;
    }
    const revision = await ingestConfigRevision(db,{ organizationId: ORG,projectId: PROJECT,configSetId,entryFile: "board.dts",includeSearchPaths: ["."],overlayOrder: ["limits.dts"],members },auth);
    expect(revision.status).toBe("resolved");
    const catalog = await loadPublishedCatalog(getRootPostgresPool(db)!);
    await db.transaction((tx) => syncPublishedCatalogProjectValuesInTransaction(asValueClient(tx),catalog!,{ organizationId: ORG,projectId: PROJECT,configSetId,configRevisionId: revision.id }));
    baselineId = (await captureBaseline(db,"Complete source snapshot")).id;
    bindingId = (await listCatalogBindingRowsForProject(db,auth,{ projectId: PROJECT }))[0]!.id;
    const logins = await provisionPublicationRuntimeLogins(lane.url,{ mode: "lab",runToken: token }); api = createPostgresDatabase(logins.apiUrl);
  },120_000);
  afterAll(async () => { await api?.close(); if (lane) await dropLabRuntimeLogins(lane.url,token); await db?.close(); await lane?.drop();
    if (directory) await rm(directory,{ recursive: true,force: true }); });

  it("restores the actual include and overlay composition, preserving identity, historical read and export/reimport",async () => {
    const before = (await listCatalogBindingRowsForProject(api,auth,{ projectId: PROJECT }))[0]!;
    expect(before.rawValue).toBe("<48>");
    const pin = await loadOwnedProjectValueSourcePin(api,{ organizationId: ORG,projectId: PROJECT,bindingId,projectValueId: before.currentValueId });
    const edit = await post<{ item: { id: string } }>(`/api/v1/projects/${PROJECT}/parameter-file-candidates`,{ fileId: overlayFileId,fileName: "limits.dts",
      intent: "source_revision",expectedCurrentVersionId: pin!.fileVersionId,expectedConfigRevisionId: pin!.configRevisionId,
      clientMutationId: "restore-dts-edit",contentBase64: Buffer.from(overlayText.replace("<48>","<55>")).toString("base64") });
    expect(edit.status,edit.bodyText).toBe(201);
    const sourcePreview = await requestJson<{ item: SourceRevisionPreview }>(route(),`/api/v1/projects/${PROJECT}/parameter-file-candidates/${edit.body.item.id}/source-preview`);
    expect(sourcePreview.status,sourcePreview.bodyText).toBe(200);
    const applied = await post(`/api/v1/projects/${PROJECT}/parameter-file-candidates/${edit.body.item.id}/source-apply`,{
      expectedCurrentVersionId: pin!.fileVersionId,expectedProofToken: sourcePreview.body.item.proofToken,reason: "Edit before snapshot restore",clientMutationId: "restore-dts-edit-apply" });
    expect(applied.status,applied.bodyText).toBe(200);
    expect((await listCatalogBindingRowsForProject(api,auth,{ projectId: PROJECT }))[0]!.rawValue).toBe("<55>");
    const preview = await requestJson<{ item: RestorePreviewResult }>(route(),baselinePath("restore-preview"));
    expect(preview.status,preview.bodyText).toBe(200);
    expect(preview.body.item.canonical).toMatchObject({ canRestore: true,entryFile: "board.dts",includeSearchPaths: ["."],overlayOrder: ["limits.dts"],impact: { parameterChanges: 1 } });
    const body = { proofToken: preview.body.item.canonical!.proofToken,sourceConfigRevisionId: preview.body.item.canonical!.sourceConfigRevisionId,
      reason: "Restore complete root include overlay composition",confirmCompositionChanges: false,clientMutationId: "restore-dts-apply" };
    const restored = await post(baselinePath("rollback"),body);
    expect(restored.status,restored.bodyText).toBe(200);
    expect((await listCatalogBindingRowsForProject(api,auth,{ projectId: PROJECT }))[0]).toMatchObject({ id: bindingId,rawValue: "<48>" });
    expect(await loadOwnedProjectValueSourcePin(api,{ organizationId: ORG,projectId: PROJECT,bindingId,projectValueId: before.currentValueId })).toMatchObject({ sourcePinId: pin!.sourcePinId });
    const exported = await exportCanonicalBindingSource(api,storage,auth,{ projectId: PROJECT,bindingId });
    expect(await verifyCanonicalSourceReimport(api,storage,auth,{ projectId: PROJECT,bindingId,source: exported! })).toEqual(exported);
    const config = await requestJson<{ files: Array<{ name: string; content: string }> }>(route(),`/api/v1/projects/${PROJECT}/config-sets/${configSetId}/export`);
    expect(config.status,config.bodyText).toBe(200); expect(config.body.files).toContainEqual(expect.objectContaining({ name: "limits.dts",content: overlayText }));
  });
  it("rejects stale source and Catalog plans without any partial source or value writes",async () => {
    const preview = await requestJson<{ item: RestorePreviewResult }>(route(),baselinePath("restore-preview"));
    expect(preview.status,preview.bodyText).toBe(200);
    const before = await captureConfigurationSourceState(db,{ organizationId: ORG,projectId: PROJECT });
    const refused = await post(baselinePath("rollback"),{ proofToken: "0".repeat(64),sourceConfigRevisionId: preview.body.item.canonical!.sourceConfigRevisionId,
      reason: "Stale preview",confirmCompositionChanges: false,clientMutationId: "restore-dts-stale" });
    expect(refused.status,refused.bodyText).toBe(409);
    expect(await captureConfigurationSourceState(db,{ organizationId: ORG,projectId: PROJECT })).toEqual(before);
  });
  it("restores an explicitly reattached overlay origin and remains editable through a later ordinary source transaction",async () => {
    const removal = `/api/v1/projects/${PROJECT}/config-sets/${configSetId}/files/${overlayFileId}`;
    const removalPreview = await post<{ item: { proofToken: string } }>(`${removal}/removal-preview`,{});
    expect(removalPreview.status,removalPreview.bodyText).toBe(200);
    const removed = await post(`${removal}/removal-apply`,{ expectedProofToken: removalPreview.body.item.proofToken,reason: "Restore overlay membership from complete snapshot",clientMutationId: "restore-dts-remove-overlay" });
    expect(removed.status,removed.bodyText).toBe(200);
    expect((await listCatalogBindingRowsForProject(api,auth,{ projectId: PROJECT }))[0]!.rawValue).toBe("<36>");
    const preview = await requestJson<{ item: RestorePreviewResult }>(route(),baselinePath("restore-preview"));
    expect(preview.status,preview.bodyText).toBe(200); expect(preview.body.item.canonical!.requiresCompositionConfirmation).toBe(true);
    const restored = await post(baselinePath("rollback"),{ proofToken: preview.body.item.canonical!.proofToken,
      sourceConfigRevisionId: preview.body.item.canonical!.sourceConfigRevisionId,confirmCompositionChanges: true,
      reason: "Confirm saved overlay membership and actual property origin",clientMutationId: "restore-dts-reattach-overlay" });
    expect(restored.status,restored.bodyText).toBe(200);
    expect((await listCatalogBindingRowsForProject(api,auth,{ projectId: PROJECT }))[0]).toMatchObject({ id: bindingId,rawValue: "<48>" });
    await editDts(overlayText.replace("<48>","<50>"),"restore-dts-follow-on");
    const exported = await exportCanonicalBindingSource(api,storage,auth,{ projectId: PROJECT,bindingId });
    expect(await verifyCanonicalSourceReimport(api,storage,auth,{ projectId: PROJECT,bindingId,source: exported! })).toEqual(exported);
  });
  it("explicitly restores a deleted source value using the exact saved Binding, while ordinary source edits keep terminal-deletion guards",async () => {
    await editDts('/dts-v1/; /plugin/; &charger { /delete-property/ iin_max; };\n',"restore-dts-delete-value");
    expect(await listCatalogBindingRowsForProject(api,auth,{ projectId: PROJECT })).toHaveLength(0);
    const preview = await requestJson<{ item: RestorePreviewResult }>(route(),baselinePath("restore-preview"));
    expect(preview.status,preview.bodyText).toBe(200); expect(preview.body.item.canonical!.impact.restoredBindings).toBe(1);
    const restored = await post(baselinePath("rollback"),{ proofToken: preview.body.item.canonical!.proofToken,
      sourceConfigRevisionId: preview.body.item.canonical!.sourceConfigRevisionId,confirmCompositionChanges: false,
      reason: "Explicitly restore saved source parameter",clientMutationId: "restore-dts-deleted-value" });
    expect(restored.status,restored.bodyText).toBe(200);
    expect((await listCatalogBindingRowsForProject(api,auth,{ projectId: PROJECT }))[0]).toMatchObject({ id: bindingId,rawValue: "<48>" });
  });
  it("refuses a stale Catalog preview and restores a pre-adoption baseline after capturing the same sources with new value pins",async () => {
    const baseline = await captureBaseline(api,"Before automatic adoption");
    const [original] = await listCatalogBindingRowsForProject(api,auth,{ projectId: PROJECT });
    const scope = { organizationId: ORG,projectId: PROJECT,bindingId };
    const pin = await loadOwnedProjectValueSourcePin(api,{ ...scope,projectValueId: original!.currentValueId });
    const preview = await requestJson<{ item: RestorePreviewResult }>(route(),baselinePath("restore-preview",baseline.id));
    expect(preview.status,preview.bodyText).toBe(200);
    const published = await publishReloadDefinitionSuccessor(getRootPostgresPool(db)!, reloadDefinitionFixtureBundle(false), { supportsDtsHotReload: true });
    const before = await captureConfigurationSourceState(db,{ organizationId: ORG,projectId: PROJECT });
    const refused = await post(baselinePath("rollback",baseline.id),{ proofToken: preview.body.item.canonical!.proofToken,
      sourceConfigRevisionId: preview.body.item.canonical!.sourceConfigRevisionId,confirmCompositionChanges: false,
      reason: "Stale Catalog preview",clientMutationId: "restore-dts-catalog-stale" });
    expect(refused.status,refused.bodyText).toBe(409);
    expect(await captureConfigurationSourceState(db,{ organizationId: ORG,projectId: PROJECT })).toEqual(before);

    expect(await adoptProjectDtsDefinitionRevisions(db,scope)).toBe(1);
    const adopted = (await listCatalogBindingRowsForProject(api,auth,{ projectId: PROJECT }))[0]!;
    expect(adopted.effectiveRevisionId).toBe(published.revisionId);
    expect(adopted.currentValueId).not.toBe(original!.currentValueId);
    expect(await loadOwnedProjectValueSourcePin(api,{ ...scope,projectValueId: adopted.currentValueId }))
      .toMatchObject({ configRevisionId: pin!.configRevisionId,fileVersionId: pin!.fileVersionId });
    const later = await captureBaseline(api,"After automatic adoption");
    const snapshots = await db.query(`select source_snapshot from public.dts_release_baseline where id=any($1::text[])`,[[baseline.id,later.id]]);
    expect(snapshots.rows).toEqual(Array(2).fill({ source_snapshot: { configRevisionId: pin!.configRevisionId,sourcePinCount: 1 } }));

    await editDts(overlayText.replace("<48>","<60>"),"edit-after-adoption");
    const refreshed = await requestJson<{ item: RestorePreviewResult }>(route(),baselinePath("restore-preview",baseline.id));
    expect(refreshed.status,refreshed.bodyText).toBe(200);
    expect(refreshed.body.item.canonical).toMatchObject({ canRestore: true,impact: { parameterChanges: 1 } });
    const restored = await post(baselinePath("rollback",baseline.id),{ proofToken: refreshed.body.item.canonical!.proofToken,
      sourceConfigRevisionId: pin!.configRevisionId,confirmCompositionChanges: false,
      reason: "Restore snapshot captured before adoption",clientMutationId: "restore-before-adoption" });
    expect(restored.status,restored.bodyText).toBe(200);
    expect(await listCatalogBindingRowsForProject(api,auth,{ projectId: PROJECT })).toMatchObject([
      { id: bindingId,rawValue: "<48>",effectiveRevisionId: published.revisionId }
    ]);
  });
});
