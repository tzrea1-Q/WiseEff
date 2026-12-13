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
import { captureConfigurationSourceState, installConfigurationSourceFixture } from "../../testing/parameterCatalog/configurationSource";
import { createTrustedRefusalAuditSink } from "../audit/trustedRefusalSink";
import { provisionPublicationRuntimeLogins, dropLabRuntimeLogins } from "../catalog-publication/runtime/provisionRuntimeLogins";
import { createLocalObjectStore } from "../logs/objectStore";
import { asValueClient, listCatalogBindingRowsForProject, loadPublishedCatalog, readCanonicalBindingChangeHistory, syncPublishedCatalogProjectValuesInTransaction } from "../parameter-bindings/catalogProjectValueSync";
import { registerCatalogProjectValueConsumerRoutes } from "../parameter-bindings/catalogProjectValueRoutes";
import { ingestConfigRevision } from "../parameter-topology/ingestService";
import { addConfigSetFile, createConfigSet } from "./configSetService";
import { registerParameterFileRoutes } from "./routes";
import { uploadProjectParameterFile } from "./service";
import { applyCanonicalMemberAddition, previewCanonicalMemberAddition, type MemberAdditionPreview } from "./canonicalMemberAddition";
import { createDtsToolchainRunner, type DtsToolchainRunner } from "./dtsToolchain";
import type { SourceRevisionPreview } from "./sourceRevisionService";
import { createUserInvocation } from "../auth/trustedInvocation";
import { registerCanonicalJsonSource } from "./canonicalJsonSource";
import { loadOwnedProjectValueSourcePin, readOwnedProjectValueIdentity } from "../parameter-bindings/values";

const ORG = "org-member-add", PROJECT = "project-member-add", ADMIN = "user-member-add";
const admin = makeTestAuthContext({ organizationId: ORG, userId: ADMIN, roles: [{ roleId: "admin", projectId: null }] });
const source = '/dts-v1/; / { compatible = "test,board"; model = "member addition"; charger: charger { compatible = "acme,power"; iin_max = <36>; }; };';

describe("Canonical member addition through the real API role", () => {
  let lane: Awaited<ReturnType<typeof createEphemeralTestDatabase>>;
  let db: ReturnType<typeof createPostgresDatabase>, api: ReturnType<typeof createPostgresDatabase>;
  let storage: ReturnType<typeof createLocalObjectStore>, directory: string, configSetId: string, baseFileId: string;
  const token = `member_add_${process.pid}`;
  function server(auth = admin) {
    const router = createRouter();
    registerCatalogProjectValueConsumerRoutes(router, { db: api, objectStore: storage, getCurrentAuthContext: () => auth });
    registerParameterFileRoutes(router, { db: api, objectStore: storage, getCurrentAuthContext: () => auth,
      refusalAuditSink: createTrustedRefusalAuditSink(db) });
    return createHttpServer(router);
  }
  const post = <T,>(path: string, body: unknown, auth = admin) => requestJson<T>(server(auth), path,
    { method: "POST", body: JSON.stringify(body) });
  const path = () => `/api/v1/projects/${PROJECT}/config-sets/${configSetId}/member-addition`;
  beforeAll(async () => {
    lane = await createEphemeralTestDatabase("member-add");
    db = createPostgresDatabase(lane.url);
    directory = await mkdtemp(join(tmpdir(), "wiseeff-member-add-")); storage = createLocalObjectStore(directory);
    await db.query("insert into organizations(id,name) values ($1,'Member addition')", [ORG]);
    await db.query("insert into users(id,organization_id,name,title,is_active) values ($1,$2,'Member admin','Admin',true)", [ADMIN, ORG]);
    await db.query("insert into projects(id,organization_id,name,code,status) values ($1,$2,'Member project','MEMBERADD','initialized')", [PROJECT, ORG]);
    await db.query("insert into user_role_bindings(id,user_id,organization_id,role_id) values ('member-add-role',$1,$2,'admin')", [ADMIN, ORG]);
    await installDriverSourceFixture(db, admin, { subjectId: "csub_acme_power", compatible: "acme,power", businessName: "Member addition",
      driverName: "Member charger", idempotencyKey: "member-add-register", reason: "Synthetic member addition acceptance" });
    configSetId = (await createConfigSet(db, admin, { projectId: PROJECT, name: "Member addition" })).id;
    const uploaded = await uploadProjectParameterFile(db, storage, admin, { projectId: PROJECT, fileName: "board.dts", bytes: Buffer.from(source) });
    baseFileId = uploaded.file.id;
    await addConfigSetFile(db, admin, { configSetId, fileId: baseFileId, role: "base", sortOrder: 0 });
    const revision = await ingestConfigRevision(db, { organizationId: ORG, projectId: PROJECT, configSetId, entryFile: "board.dts",
      includeSearchPaths: ["."], overlayOrder: [], members: [{ fileId: baseFileId, fileVersionId: uploaded.version.id,
        fileName: "board.dts", sourceName: "board.dts", role: "base", sortOrder: 0, content: source }] }, admin);
    const snapshot = await loadPublishedCatalog(getRootPostgresPool(db)!);
    if (!snapshot) throw new Error("Missing member addition Catalog fixture");
    await db.transaction((tx) => syncPublishedCatalogProjectValuesInTransaction(asValueClient(tx), snapshot,
      { organizationId: ORG, projectId: PROJECT, configSetId, configRevisionId: revision.id }));
    const logins = await provisionPublicationRuntimeLogins(lane.url, { mode: "lab", runToken: token });
    api = createPostgresDatabase(logins.apiUrl);
  }, 120_000);
  afterAll(async () => {
    await api?.close(); if (lane) await dropLabRuntimeLogins(lane.url, token);
    await db?.close(); await lane?.drop(); if (directory) await rm(directory, { recursive: true, force: true });
  }, 120_000);

  async function activateInitialOverlay(projectId: string) {
    await db.query("insert into projects(id,organization_id,name,code,status) values ($1,$2,$1,$1,'initialized')", [projectId, ORG]);
    const target = await createConfigSet(db, admin, { projectId, name: "default" });
    const candidatesPath = `/api/v1/projects/${projectId}/parameter-file-candidates`;
    const created = await post<{ item: { id: string } }>(candidatesPath, {
      fileName: "overlay.dts", contentBase64: Buffer.from(source).toString("base64")
    });
    expect(created.status, created.bodyText).toBe(201);
    const activated = await post<{ file: { id: string }; version: { id: string } }>(`${candidatesPath}/${created.body.item.id}/activate`, {
      configSetId: target.id, role: "overlay", expectedCurrentVersionId: null
    });
    expect(activated.status, activated.bodyText).toBe(200);
    const fileId = activated.body.file.id;
    const memberPath = `/api/v1/projects/${projectId}/config-sets/${target.id}/member-addition`;
    return {
      fileId, fileVersionId: activated.body.version.id, configSetId: target.id, memberPath, candidatesPath,
      setRoot: { fileId, role: "base", sortOrder: 0, setAsRoot: true, initializeRoot: true },
      state: () => captureConfigurationSourceState(db, { organizationId: ORG, projectId })
    };
  }

  it("releases the configuration and actor before native validation and rechecks access before writing", async () => {
    const projectId = "initial-dts-locks";
    const f = await activateInitialOverlay(projectId);
    const before = await f.state();
    const input = { ...f.setRoot, projectId, configSetId: f.configSetId, role: "base" as const };
    const security = { invocation: createUserInvocation(admin), requestId: "initial-locks", refusalSink: createTrustedRefusalAuditSink(db) };
    const native = createDtsToolchainRunner();
    let calls = 0;
    const toolchain: DtsToolchainRunner = {
      probe: () => native.probe(),
      async validate(config, options) {
        await db.transaction(async tx => {
          await tx.query("select id from public.users where id=$1 for update nowait", [ADMIN]);
          await tx.query("select id from public.dts_config_set where id=$1 for update nowait", [f.configSetId]);
          if (++calls === 2) await tx.query("update public.users set is_active=false where id=$1", [ADMIN]);
        });
        return native.validate(config, options);
      }
    };
    try {
      const preview = await previewCanonicalMemberAddition(api, storage, admin, input, security, { toolchain });
      await expect(applyCanonicalMemberAddition(api, storage, admin, {
        ...input, proofToken: preview.proofToken, reason: "Recheck access after compilation", clientMutationId: "initial-locks"
      }, security, { toolchain })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(calls).toBe(2);
      expect(await f.state()).toEqual(before);
    } finally {
      await db.query("update public.users set is_active=true where id=$1", [ADMIN]);
    }
  });

  it("rolls the first revision back if any planned source lacks an exact binding witness", async () => {
    const projectId = "initial-dts-witness";
    const f = await activateInitialOverlay(projectId);
    const before = await f.state();
    const input = { ...f.setRoot, projectId, configSetId: f.configSetId, role: "base" as const };
    const security = { invocation: createUserInvocation(admin), requestId: projectId, refusalSink: createTrustedRefusalAuditSink(db) };
    const preview = await previewCanonicalMemberAddition(api, storage, admin, input, security);
    // Preserve the actual tuple and add another for the same definition and
    // file. A count or definition-only check cannot prove the missing node.
    await db.query(`create function public.inject_missing_witness() returns trigger language plpgsql as $$begin
      new.source_revision_context := jsonb_insert(new.source_revision_context, '{newProperties,0}',
        jsonb_set(new.source_revision_context #> '{newProperties,0}', '{logicalNodeId}', '"missing-node"'), true);
      return new; end$$;
      create trigger inject_missing_witness before insert on public.project_parameter_value_change_requests
        for each row when (new.project_id='initial-dts-witness') execute function public.inject_missing_witness()`);
    try {
      await expect(applyCanonicalMemberAddition(api, storage, admin, {
        ...input, proofToken: preview.proofToken, reason: "Verify source witnesses", clientMutationId: projectId,
      }, security)).rejects.toMatchObject({
        code: "23514", message: "Member addition did not materialize every new source parameter",
      });
      expect(await f.state()).toEqual(before);
    } finally {
      await db.query("drop trigger inject_missing_witness on public.project_parameter_value_change_requests; drop function public.inject_missing_witness()");
    }
  });

  it("makes a lone activated overlay editable by creating revision one from its existing version", async () => {
    const projectId = "initial-dts-recovery";
    const f = await activateInitialOverlay(projectId);
    const before = await f.state();
    expect(before).toMatchObject({ revisions: [], versions: [f.fileVersionId], files: [{ id: f.fileId, currentVersionId: f.fileVersionId }] });
    const preview = await post<{ item: MemberAdditionPreview }>(`${f.memberPath}/preview`, f.setRoot);
    expect(preview.status, preview.bodyText).toBe(200);
    expect(preview.body.item).toMatchObject({
      entryFile: "overlay.dts", overlayOrder: [], members: [{ fileId: f.fileId, fileVersionId: f.fileVersionId, role: "base" }]
    });
    expect(await f.state()).toEqual(before);
    expect((await db.query("select config_set_role from project_parameter_files where id=$1", [f.fileId])).rows)
      .toEqual([{ config_set_role: "overlay" }]);

    const confirm = { ...f.setRoot, reason: "Use original project initialization DTS", proofToken: preview.body.item.proofToken };
    const mutations = ["initial-root-a", "initial-root-b"].map(clientMutationId => ({ ...confirm, clientMutationId }));
    const readerId = "initial-root-reader";
    await db.query("insert into users(id,organization_id,name,title,is_active) values ($1,$2,'Reader','Viewer',true)", [readerId, ORG]);
    await db.query("insert into user_role_bindings(id,user_id,organization_id,role_id) values ($1,$1,$2,'guest')", [readerId, ORG]);
    const reader = makeTestAuthContext({ organizationId: ORG, userId: readerId, roles: [{ roleId: "guest", projectId: null }] });
    const unauthorized = await post(`${f.memberPath}/apply`, mutations[0], reader);
    expect(unauthorized.status, unauthorized.bodyText).toBe(403);
    type Receipt = { item: { fileId: string; fileVersionId: string; configRevisionId: string } };
    const results = await Promise.all(mutations.map(input => post<Receipt>(`${f.memberPath}/apply`, input)));
    expect(results.map(result => result.status).sort(), results.map(result => result.bodyText).join("\n")).toEqual([200, 409]);
    const winner = results.findIndex(result => result.status === 200);
    const receipt = results[winner]!.body;
    expect(receipt.item).toMatchObject({ fileId: f.fileId, fileVersionId: f.fileVersionId });
    const after = await f.state();
    expect(after).toMatchObject({ files: before.files, versions: before.versions, revisions: [receipt.item.configRevisionId] });
    expect((await db.query(`select r.revision_number,r.status,r.entry_file,m.file_id,m.file_version_id,m.role,f.config_set_role
      from dts_config_revisions r join dts_config_revision_members m on m.config_revision_id=r.id
      join project_parameter_files f on f.id=m.file_id where r.config_set_id=$1`, [f.configSetId])).rows).toEqual([{
      revision_number: 1, status: "resolved", entry_file: "overlay.dts", file_id: f.fileId,
      file_version_id: f.fileVersionId, role: "base", config_set_role: "base"
    }]);
    const replay = await post<Receipt>(`${f.memberPath}/apply`, mutations[winner]);
    expect(replay.status, replay.bodyText).toBe(200);
    expect(replay.body).toEqual(receipt);
    expect(await f.state()).toEqual(after);

    const edited = await post<{ item: { id: string } }>(f.candidatesPath, {
      fileId: f.fileId, fileName: "overlay.dts", intent: "source_revision", expectedCurrentVersionId: f.fileVersionId,
      expectedConfigRevisionId: receipt.item.configRevisionId, clientMutationId: "stage-recovered-dts",
      contentBase64: Buffer.from(source.replace("<36>", "<41>")).toString("base64")
    });
    expect(edited.status, edited.bodyText).toBe(201);
    const editPreview = await requestJson<{ item: SourceRevisionPreview }>(server(), `${f.candidatesPath}/${edited.body.item.id}/source-preview`);
    expect(editPreview.status, editPreview.bodyText).toBe(200);
    const appliedEdit = await post(`${f.candidatesPath}/${edited.body.item.id}/source-apply`, {
      expectedCurrentVersionId: f.fileVersionId, expectedProofToken: editPreview.body.item.proofToken,
      clientMutationId: "apply-recovered-dts", reason: "Save the first source edit"
    });
    expect(appliedEdit.status, appliedEdit.bodyText).toBe(200);
  }, 120_000);

  it("refuses a stale first-root preview and reports missing DTS dependencies without initializing the set", async () => {
    const projectId = "stale-initial-dts";
    const f = await activateInitialOverlay(projectId);
    const preview = await post<{ item: MemberAdditionPreview }>(`${f.memberPath}/preview`, f.setRoot);
    expect(preview.status, preview.bodyText).toBe(200);
    const versionsPath = `/api/v1/projects/${projectId}/parameter-files/${f.fileId}/versions`;
    const update = await post(versionsPath, { contentBase64: Buffer.from(source.replace("<36>", "<40>")).toString("base64") });
    expect(update.status, update.bodyText).toBe(201);
    const stale = await post(`${f.memberPath}/apply`, {
      ...f.setRoot, proofToken: preview.body.item.proofToken, reason: "Old version", clientMutationId: "stale-initial-root"
    });
    expect(stale.status, stale.bodyText).toBe(409);
    const broken = await post(versionsPath, { contentBase64: Buffer.from('/dts-v1/;\n/include/ "missing.dtsi"\n/ {};').toString("base64") });
    expect(broken.status, broken.bodyText).toBe(201);
    const refused = await post(`${f.memberPath}/preview`, f.setRoot);
    expect(refused.status, refused.bodyText).toBe(400);
    expect(refused.bodyText).toContain("missing.dtsi");
    expect((await f.state()).revisions).toEqual([]);
    expect((await db.query("select config_set_role from project_parameter_files where id=$1", [f.fileId])).rows)
      .toEqual([{ config_set_role: "overlay" }]);
  }, 120_000);

  it("includes referenced fragments once and applies a standalone misc DTSI in the first revision", async () => {
    const projectId = "multi-source-initial-dts";
    await db.query("insert into projects(id,organization_id,name,code,status) values ($1,$2,$1,$1,'initialized')", [projectId, ORG]);
    const target = await createConfigSet(db, admin, { projectId, name: "default" });
    const add = async (fileName: string, text: string, role: "overlay" | "misc", sortOrder: number) => {
      const upload = await uploadProjectParameterFile(db, storage, admin, { projectId, fileName, bytes: Buffer.from(text) });
      await addConfigSetFile(db, admin, { configSetId: target.id, fileId: upload.file.id, role, sortOrder });
      return { fileId: upload.file.id, fileVersionId: upload.version.id };
    };
    const root = await add("board.dts", '/dts-v1/;\n/include/ "board-types.dtsi"\n/ { compatible = "test,board"; model = "Multi-file board"; };', "overlay", 0);
    const include = await add("board-types.dtsi", '/ { charger: charger { compatible = "acme,power"; iin_max = <36>; }; };', "misc", 1);
    const overlay = await add("tuning.dtsi", '/dts-v1/; /plugin/; &charger { iin_max = <43>; };', "misc", 2);
    const memberPath = `/api/v1/projects/${projectId}/config-sets/${target.id}/member-addition`;
    const setRoot = { fileId: root.fileId, setAsRoot: true, initializeRoot: true, role: "base", sortOrder: 0 };
    const preview = await post<{ item: MemberAdditionPreview }>(`${memberPath}/preview`, setRoot);
    expect(preview.status, preview.bodyText).toBe(200);
    expect(preview.body.item.overlayOrder).toEqual(["tuning.dtsi"]);
    expect(preview.body.item.members.map(({ fileId, fileVersionId }) => ({ fileId, fileVersionId })))
      .toEqual(expect.arrayContaining([root, include, overlay]));
    const applied = await post(`${memberPath}/apply`, { ...setRoot, proofToken: preview.body.item.proofToken,
      reason: "Initialize board and retain its file composition", clientMutationId: "initial-multi-source" });
    expect(applied.status, applied.bodyText).toBe(200);
    const values = await listCatalogBindingRowsForProject(api, admin, { projectId });
    expect(values.map(binding => binding.rawValue)).toEqual(["<43>"]);
  }, 120_000);

  it("keeps an uploaded overlay staged until its exact composition preview is confirmed", async () => {
    const before = await listCatalogBindingRowsForProject(api, admin, { projectId: PROJECT });
    expect(before).toHaveLength(1);
    const created = await post<{ item: { id: string; status: string } }>(`/api/v1/projects/${PROJECT}/parameter-file-candidates`, {
      fileName: "limits-overlay.dts", contentBase64: Buffer.from('/dts-v1/; /plugin/; &charger { iin_max = <42>; };').toString("base64") });
    expect(created.status, created.bodyText).toBe(201);
    const body = { candidateId: created.body.item.id, role: "overlay", sortOrder: 1 };
    const preview = await post<{ item: { proofToken: string; members: unknown[]; impact: { parameterChanges: number } } }>(`${path()}/preview`, body);
    expect(preview.status, preview.bodyText).toBe(200);
    expect(preview.body.item.members).toHaveLength(2);
    expect(preview.body.item.impact.parameterChanges).toBeGreaterThan(0);
    expect((await listCatalogBindingRowsForProject(api, admin, { projectId: PROJECT }))[0]).toMatchObject({ currentValueId: before[0]!.currentValueId, rawValue: "<36>" });
    const applyBody = { ...body, proofToken: preview.body.item.proofToken, reason: "Add reviewed charger overlay", clientMutationId: "add-overlay" };
    const applied = await post<{ item: { configRevisionId: string; fileId: string } }>(`${path()}/apply`, applyBody);
    expect(applied.status, applied.bodyText).toBe(200);
    const files = await requestJson<{ items: Array<{ fileId: string }> }>(server(), `/api/v1/projects/${PROJECT}/config-sets/${configSetId}/files`);
    expect(files.body.items.map((file) => file.fileId)).toEqual(expect.arrayContaining([baseFileId, applied.body.item.fileId]));
    const after = await listCatalogBindingRowsForProject(api, admin, { projectId: PROJECT });
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: before[0]!.id, rawValue: "<42>" });
    expect((await post(`${path()}/apply`, applyBody)).body).toEqual(applied.body);
    const workflow = await requestJson<{ item: { canonical: boolean } }>(server(), `/api/v1/projects/${PROJECT}/parameter-files/${applied.body.item.fileId}/source-workflow`);
    expect(workflow.status, workflow.bodyText).toBe(200); expect(workflow.body.item.canonical).toBe(true);
    const canonicalState = async () => Promise.all((await listCatalogBindingRowsForProject(api, admin, { projectId: PROJECT })).map(async binding => {
      const owner = { organizationId: ORG, projectId: PROJECT, bindingId: binding.id };
      const history = await readCanonicalBindingChangeHistory(getRootPostgresPool(api)!, { ...owner, limit: 200 });
      expect(history).not.toBeNull();
      const valueIds = [...new Set([binding.currentValueId, ...history!.flatMap(event =>
        [event.oldCurrentValueId, event.newCurrentValueId].filter((id): id is string => id !== null))])];
      return { binding, history, values: await Promise.all(valueIds.map(async projectValueId => ({
        identity: await readOwnedProjectValueIdentity(api, { ...owner, projectValueId }),
        pin: await loadOwnedProjectValueSourcePin(api, { ...owner, projectValueId })
      }))) };
    }));
    const beforeUpload = await canonicalState();
    const unrelated = await post(`/api/v1/projects/${PROJECT}/parameter-files`, {
      fileName: "unrelated-upload.dts", contentBase64: Buffer.from(source).toString("base64") });
    expect(unrelated.status, unrelated.bodyText).toBe(201);
    expect(await canonicalState()).toEqual(beforeUpload);
    const edited = await post<{ item: { id: string } }>(`/api/v1/projects/${PROJECT}/parameter-file-candidates`, {
      fileId: applied.body.item.fileId, fileName: "limits-overlay.dts", intent: "source_revision",
      expectedCurrentVersionId: (applied.body.item as { fileVersionId?: string }).fileVersionId,
      expectedConfigRevisionId: applied.body.item.configRevisionId, clientMutationId: "edit-added-overlay",
      contentBase64: Buffer.from('/dts-v1/; /plugin/; &charger { iin_max = <43>; };').toString("base64") });
    expect(edited.status, edited.bodyText).toBe(201);
    const sourcePreview = await requestJson<{ item: SourceRevisionPreview }>(server(), `/api/v1/projects/${PROJECT}/parameter-file-candidates/${edited.body.item.id}/source-preview`);
    expect(sourcePreview.status, sourcePreview.bodyText).toBe(200);
    const committed = await post(`/api/v1/projects/${PROJECT}/parameter-file-candidates/${edited.body.item.id}/source-apply`, {
      expectedCurrentVersionId: sourcePreview.body.item.baseVersionId, expectedProofToken: sourcePreview.body.item.proofToken,
      clientMutationId: "edit-added-overlay-apply", reason: "Edit newly joined effective source" });
    expect(committed.status, committed.bodyText).toBe(200);
    expect((await listCatalogBindingRowsForProject(api, admin, { projectId: PROJECT }))[0]).toMatchObject({ id: before[0]!.id, rawValue: "<43>" });
    const exported = await requestJson<{ members?: unknown[] }>(server(), `/api/v1/projects/${PROJECT}/config-sets/${configSetId}/export`);
    expect(exported.status, exported.bodyText).toBe(200);
  });

  it("previews an atomic root swap, preserves identities and then removes the old root", async () => {
    const before = await listCatalogBindingRowsForProject(api, admin, { projectId: PROJECT });
    const uploaded = await post<{ item: { id: string } }>(`/api/v1/projects/${PROJECT}/parameter-file-candidates`, {
      fileName: "replacement.dts", contentBase64: Buffer.from(source.replace("<36>", "<50>")).toString("base64") });
    const add = { candidateId: uploaded.body.item.id, role: "misc", sortOrder: 4 };
    const joinedPreview = await post<{ item: MemberAdditionPreview }>(`${path()}/preview`, add);
    expect(joinedPreview.status, joinedPreview.bodyText).toBe(200);
    const joined = await post<{ item: { fileId: string } }>(`${path()}/apply`, { ...add, proofToken: joinedPreview.body.item.proofToken,
      reason: "Add replacement root", clientMutationId: "replacement-add" });
    expect(joined.status, joined.bodyText).toBe(200);
    const body = { fileId: joined.body.item.fileId, setAsRoot: true, role: "base", sortOrder: 0 };
    const initial = await captureConfigurationSourceState(db, { organizationId: ORG, projectId: PROJECT });
    const preview = await post<{ item: MemberAdditionPreview }>(`${path()}/preview`, body);
    expect(preview.status, preview.bodyText).toBe(200);
    expect(preview.body.item).toMatchObject({ entryFile: "replacement.dts", overlayOrder: ["board.dts", "limits-overlay.dts"] });
    expect(preview.body.item.members.filter((member) => member.role === "base").map((member) => member.fileId)).toEqual([body.fileId]);
    expect(await captureConfigurationSourceState(db, { organizationId: ORG, projectId: PROJECT })).toEqual(initial);
    const apply = { ...body, proofToken: preview.body.item.proofToken, reason: "Replace root", clientMutationId: "replace-root" };
    expect((await post(`${path()}/apply`, { ...apply, proofToken: "0".repeat(64) })).status).toBe(409);
    await db.query(`create function public.refuse_root_swap_audit() returns trigger language plpgsql as $$begin
      if new.metadata->>'operation'='set_root' then raise exception 'synthetic audit failure'; end if; return new; end$$;
      create trigger refuse_root_swap_audit before insert on public.audit_events for each row execute function public.refuse_root_swap_audit()`);
    try { expect((await post(`${path()}/apply`, apply)).status).toBe(500); }
    finally { await db.query("drop trigger refuse_root_swap_audit on public.audit_events; drop function public.refuse_root_swap_audit()"); }
    expect(await captureConfigurationSourceState(db, { organizationId: ORG, projectId: PROJECT })).toEqual(initial);
    const applied = await post(`${path()}/apply`, apply);
    expect(applied.status, applied.bodyText).toBe(200);
    expect((await post(`${path()}/apply`, apply)).body).toEqual(applied.body);
    const removalPath = `/api/v1/projects/${PROJECT}/config-sets/${configSetId}/files/${baseFileId}`;
    const removal = await post<{ item: { proofToken: string } }>(`${removalPath}/removal-preview`, {});
    expect(removal.status, removal.bodyText).toBe(200);
    const removed = await post(`${removalPath}/removal-apply`, { expectedProofToken: removal.body.item.proofToken,
      reason: "Remove former root", clientMutationId: "remove-former-root" });
    expect(removed.status, removed.bodyText).toBe(200);
    const after = await listCatalogBindingRowsForProject(api, admin, { projectId: PROJECT });
    expect(after.map((binding) => binding.id)).toEqual(before.map((binding) => binding.id));
    const members = (await db.query<{ file_id: string; role: string }>(`select file_id,role from public.dts_config_revision_members
      where config_revision_id=(select id from public.dts_config_revisions where config_set_id=$1 order by revision_number desc limit 1)`, [configSetId])).rows;
    expect(members.some((member) => member.file_id === baseFileId)).toBe(false);
    expect(members.filter((member) => member.role === "base")).toEqual([{ file_id: body.fileId, role: "base" }]);
  });

  it("rejects invalid roles, unresolved references and stale previews while preserving candidates; concurrent additions have one winner", async () => {
    const uploaded = await post<{ item: { id: string } }>(`/api/v1/projects/${PROJECT}/parameter-file-candidates`, {
      fileName: "next-overlay.dts", contentBase64: Buffer.from('/dts-v1/; /plugin/; &charger { iin_max = <45>; };').toString("base64") });
    expect(uploaded.status).toBe(201);
    const body = { candidateId: uploaded.body.item.id, role: "overlay", sortOrder: 2 };
    expect((await post(`${path()}/preview`, { ...body, role: "unknown" })).status).toBe(400);
    expect((await post(`${path()}/preview`, { ...body, role: "base" })).status).toBe(409);
    const preview = await post<{ item: MemberAdditionPreview }>(`${path()}/preview`, body);
    expect(preview.status, preview.bodyText).toBe(200);
    const stale = await post(`${path()}/apply`, { ...body, sortOrder: 3, proofToken: preview.body.item.proofToken, clientMutationId: "stale-add", reason: "Stale composition" });
    expect(stale.status, stale.bodyText).toBe(409);
    const retained = await requestJson<{ item: { status: string; fileId?: string } }>(server(), `/api/v1/projects/${PROJECT}/parameter-file-candidates/${body.candidateId}`);
    expect(retained.body.item).toMatchObject({ status: "ready" }); expect(retained.body.item.fileId).toBeUndefined();
    await db.query("insert into user_role_bindings(id,user_id,organization_id,role_id) values ('member-add-reader',$1,$2,'guest')", [ADMIN, ORG]);
    await db.query("delete from user_role_bindings where id='member-add-role'");
    try { expect((await post(`${path()}/apply`, { ...body, proofToken: preview.body.item.proofToken, clientMutationId: "revoked-add", reason: "Role was revoked" })).status).toBe(403); }
    finally { await db.query("insert into user_role_bindings(id,user_id,organization_id,role_id) values ('member-add-role',$1,$2,'admin')", [ADMIN, ORG]); await db.query("delete from user_role_bindings where id='member-add-reader'"); }
    const results = await Promise.all(["one", "two"].map((suffix) => post(`${path()}/apply`, { ...body, proofToken: preview.body.item.proofToken,
      clientMutationId: `race-add-${suffix}`, reason: "Exactly one composition wins" })));
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    const before = await listCatalogBindingRowsForProject(api, admin, { projectId: PROJECT });
    const unresolved = await post<{ item: { id: string } }>(`/api/v1/projects/${PROJECT}/parameter-file-candidates`, {
      fileName: "unresolved.dts", contentBase64: Buffer.from('/dts-v1/; /plugin/; &unknown { iin_max = <50>; };').toString("base64") });
    expect((await post(`${path()}/preview`, { candidateId: unresolved.body.item.id, role: "overlay", sortOrder: 3 })).status).toBe(400);
    expect(await listCatalogBindingRowsForProject(api, admin, { projectId: PROJECT })).toEqual(before);
    const foreign = makeTestAuthContext({ organizationId: "foreign-org", userId: "foreign-admin", roles: [{ roleId: "admin", projectId: null }] });
    expect((await post(`${path()}/preview`, body, foreign)).status).toBe(403);
  }, 120_000);

  it("materializes an assigned upload only in its own configuration even when another sorts first", async () => {
    const before = await listCatalogBindingRowsForProject(api, admin, { projectId: PROJECT });
    const target = await post<{ item: { id: string } }>(`/api/v1/projects/${PROJECT}/config-sets`, { name: "zzz-upload-target" });
    expect(target.status, target.bodyText).toBe(201);
    const body = { fileName: "target-upload.dts", contentBase64: Buffer.from(source).toString("base64") };
    const first = await post<{ item: { id: string } }>(`/api/v1/projects/${PROJECT}/parameter-files`, body);
    expect(first.status, first.bodyText).toBe(201);
    const joined = await post(`/api/v1/projects/${PROJECT}/config-sets/${target.body.item.id}/files`, {
      fileId: first.body.item.id, role: "base", sortOrder: 0 });
    expect(joined.status, joined.bodyText).toBe(201);
    const uploaded = await post<{ version: { id: string } }>(`/api/v1/projects/${PROJECT}/parameter-files`, body);
    expect(uploaded.status, uploaded.bodyText).toBe(201);
    const bindings = await listCatalogBindingRowsForProject(api, admin, { projectId: PROJECT });
    expect(bindings.filter(binding => before.some(old => old.id === binding.id))).toEqual(before);
    const createdBindings = bindings.filter(binding => !before.some(old => old.id === binding.id));
    expect(createdBindings).toHaveLength(1);
    expect(await loadOwnedProjectValueSourcePin(api, { organizationId: ORG, projectId: PROJECT,
      bindingId: createdBindings[0]!.id, projectValueId: createdBindings[0]!.currentValueId })).toMatchObject({
      fileId: first.body.item.id, fileVersionId: uploaded.body.version.id, configSetId: target.body.item.id,
      sourceOccurrenceId: createdBindings[0]!.sourceOccurrenceId
    });
  });
});

describe("JSON and mixed Canonical membership additions", () => {
  let lane: Awaited<ReturnType<typeof createEphemeralTestDatabase>>;
  let db: ReturnType<typeof createPostgresDatabase>, api: ReturnType<typeof createPostgresDatabase>;
  let storage: ReturnType<typeof createLocalObjectStore>, directory: string, configSetId: string;
  const organizationId = "org-json-add", projectId = "project-json-add", userId = "user-json-add", schemaId = "wiseeff.member.limits";
  const auth = makeTestAuthContext({ organizationId, userId, roles: [{ roleId: "admin", projectId: null }] });
  const token = `json_add_${process.pid}`, definitionId = "pdef_acme_power_iin_max";
  function server() {
    const router = createRouter(); registerParameterFileRoutes(router, { db: api, objectStore: storage,
      getCurrentAuthContext: () => auth, refusalAuditSink: createTrustedRefusalAuditSink(db) }); return createHttpServer(router);
  }
  const post = <T,>(path: string, body: unknown) => requestJson<T>(server(), path, { method: "POST", body: JSON.stringify(body) });
  const path = () => `/api/v1/projects/${projectId}/config-sets/${configSetId}/member-addition`;
  beforeAll(async () => {
    lane = await createEphemeralTestDatabase("json-add"); db = createPostgresDatabase(lane.url);
    directory = await mkdtemp(join(tmpdir(), "wiseeff-json-add-")); storage = createLocalObjectStore(directory);
    await db.query("insert into organizations(id,name) values ($1,'JSON member addition')", [organizationId]);
    await db.query("insert into users(id,organization_id,name,title,is_active) values ($1,$2,'JSON admin','Admin',true)", [userId, organizationId]);
    await db.query("insert into projects(id,organization_id,name,code,status) values ($1,$2,'JSON project','JSONADD','initialized')", [projectId, organizationId]);
    await db.query("insert into user_role_bindings(id,user_id,organization_id,role_id) values ('json-add-role',$1,$2,'admin')", [userId, organizationId]);
    await installConfigurationSourceFixture(db, auth, { subjectId: "csub_member_json", schemaId });
    configSetId = (await createConfigSet(db, auth, { projectId, name: "JSON addition" })).id;
    const uploaded = await uploadProjectParameterFile(db, storage, auth, { projectId, fileName: "initial.json", bytes: Buffer.from('{"limit":10}') });
    await addConfigSetFile(db, auth, { configSetId, fileId: uploaded.file.id, role: "thermal", sortOrder: 0 });
    const snapshot = await loadPublishedCatalog(getRootPostgresPool(db)!); if (!snapshot) throw new Error("Missing JSON Catalog");
    await db.transaction((tx) => registerCanonicalJsonSource(tx, storage, auth, snapshot, { projectId, configSetId,
      fileId: uploaded.file.id, fileVersionId: uploaded.version.id, configurationSchemaId: schemaId, rootPointer: "",
      mappings: [{ definitionId, pointer: "/limit" }], invocation: createUserInvocation(auth), requestId: "json-add-initial",
      refusalSink: createTrustedRefusalAuditSink(db) }));
    const logins = await provisionPublicationRuntimeLogins(lane.url, { mode: "lab", runToken: token }); api = createPostgresDatabase(logins.apiUrl);
  }, 120_000);
  afterAll(async () => { await api?.close(); if (lane) await dropLabRuntimeLogins(lane.url, token); await db?.close(); await lane?.drop(); if (directory) await rm(directory, { recursive: true, force: true }); });
  it("adds an existing JSON file, rolls back an audit failure, then atomically joins a new DTS base to the JSON configuration", async () => {
    const existing = await uploadProjectParameterFile(db, storage, auth, { projectId, fileName: "additional.json", bytes: Buffer.from('{"limit":20}') });
    const body = { fileId: existing.file.id, role: "charging", sortOrder: 1,
      json: { configurationSchemaId: schemaId, rootPointer: "", mappings: [{ definitionId, pointer: "/limit" }] } };
    const preview = await post<{ item: MemberAdditionPreview }>(`${path()}/preview`, body);
    expect(preview.status, preview.bodyText).toBe(200);
    const before = await captureConfigurationSourceState(db, { organizationId, projectId });
    await db.query(`create function public.refuse_member_add_audit() returns trigger language plpgsql as $$begin
      if new.action='value-change-applied' and new.metadata->>'requestKind'='member_addition' then raise exception 'synthetic audit sink failure'; end if; return new; end$$;
      create trigger refuse_member_add_audit before insert on public.audit_events for each row execute function public.refuse_member_add_audit()`);
    const apply = { ...body, proofToken: preview.body.item.proofToken, reason: "Add a separate JSON instance", clientMutationId: "json-existing-add" };
    try { expect((await post(`${path()}/apply`, apply)).status).toBe(500); }
    finally { await db.query("drop trigger refuse_member_add_audit on public.audit_events; drop function public.refuse_member_add_audit()"); }
    expect(await captureConfigurationSourceState(db, { organizationId, projectId })).toEqual(before);
    const joined = await post(`${path()}/apply`, apply); expect(joined.status, joined.bodyText).toBe(200);
    const bindings = await listCatalogBindingRowsForProject(api, auth, { projectId });
    expect(bindings).toHaveLength(2); expect(bindings.map((row) => row.rawValue).sort()).toEqual(["10\n", "20\n"]);
    const staged = await post<{ item: { id: string } }>(`/api/v1/projects/${projectId}/parameter-file-candidates`, {
      fileName: "mixed-board.dts", contentBase64: Buffer.from('/dts-v1/; / { compatible = "test,mixed"; model = "mixed configuration"; };').toString("base64") });
    const mixed = { candidateId: staged.body.item.id, role: "base", sortOrder: 2 };
    const mixedPreview = await post<{ item: MemberAdditionPreview }>(`${path()}/preview`, mixed);
    expect(mixedPreview.status, mixedPreview.bodyText).toBe(200); expect(mixedPreview.body.item.members).toHaveLength(3);
    const applied = await post<{ item: { fileId: string; fileVersionId: string } }>(`${path()}/apply`, { ...mixed, proofToken: mixedPreview.body.item.proofToken, reason: "Add mixed DTS base", clientMutationId: "mixed-base-add" });
    expect(applied.status, applied.bodyText).toBe(200);
    const after = await listCatalogBindingRowsForProject(api, auth, { projectId });
    expect(after.map((row) => row.id).sort()).toEqual(bindings.map((row) => row.id).sort());
    expect(after.map((row) => row.rawValue).sort()).toEqual(["10\n", "20\n"]);
    const newJson = await post<{ item: { id: string } }>(`/api/v1/projects/${projectId}/parameter-file-candidates`, {
      fileName: "mixed-added.json", contentBase64: Buffer.from('{"limit":30}').toString("base64") });
    const jsonBody = { candidateId: newJson.body.item.id, role: "thermal", sortOrder: 3, json: body.json };
    const jsonPreview = await post<{ item: MemberAdditionPreview }>(`${path()}/preview`, jsonBody);
    expect(jsonPreview.status, jsonPreview.bodyText).toBe(200);
    const jsonApply = await post(`${path()}/apply`, { ...jsonBody, proofToken: jsonPreview.body.item.proofToken, reason: "Join JSON into mixed configuration", clientMutationId: "mixed-json-add" });
    expect(jsonApply.status, jsonApply.bodyText).toBe(200);
    const final = await listCatalogBindingRowsForProject(api, auth, { projectId });
    expect(final.map((row) => row.rawValue).sort()).toEqual(["10\n", "20\n", "30\n"]);
    expect(final.map((row) => row.id)).toEqual(expect.arrayContaining(bindings.map((row) => row.id)));
    const invalid = await post<{ error: { code: string; message: string } }>(`/api/v1/projects/${projectId}/parameter-file-candidates`, {
      fileName: "invalid.json", contentBase64: Buffer.from('{"incomplete":').toString("base64") });
    expect(invalid.status, invalid.bodyText).toBe(400);
    expect(invalid.body.error).toMatchObject({ code: "VALIDATION_FAILED", message: "Invalid strict JSON source." });
    expect(await listCatalogBindingRowsForProject(api, auth, { projectId })).toEqual(final);
    const unmappedSource = '{"build":{"channel":"development"},"metadata":[1,2]}';
    const unmapped = await post<{ item: { id: string } }>(`/api/v1/projects/${projectId}/parameter-file-candidates`, {
      fileName: "metadata.json", contentBase64: Buffer.from(unmappedSource).toString("base64") });
    const unmappedBody = { candidateId: unmapped.body.item.id, role: "base", sortOrder: 4 };
    const unmappedPreview = await post<{ item: MemberAdditionPreview }>(`${path()}/preview`, unmappedBody);
    expect(unmappedPreview.status, unmappedPreview.bodyText).toBe(200);
    expect(unmappedPreview.body.item.diagnostics).toContainEqual(expect.objectContaining({ code: "json-unregistered", message: expect.stringContaining("0 个新 Binding") }));
    expect(unmappedPreview.body.item.impact.parameterChanges).toBe(0);
    const unmappedApply = await post<{ item: { configRevisionId: string } }>(`${path()}/apply`, { ...unmappedBody, proofToken: unmappedPreview.body.item.proofToken, reason: "Join metadata without parameter admission", clientMutationId: "metadata-json-add" });
    expect(unmappedApply.status, unmappedApply.bodyText).toBe(200);
    expect((await listCatalogBindingRowsForProject(api, auth, { projectId })).map((row) => row.id).sort()).toEqual(final.map((row) => row.id).sort());
    const exported = await requestJson<{ files: Array<{ name: string; content: string }> }>(server(), `/api/v1/projects/${projectId}/config-sets/${configSetId}/export`);
    expect(exported.status, exported.bodyText).toBe(200);
    expect(exported.body.files.find((file) => file.name === "metadata.json")?.content).toBe(unmappedSource);
    const editedSource = '/dts-v1/; / { compatible = "test,mixed"; model = "mixed configuration"; };\n/* edit DTS while retaining governed JSON values */\n';
    const edited = await post<{ item: { id: string } }>(`/api/v1/projects/${projectId}/parameter-file-candidates`, {
      fileId: applied.body.item.fileId, fileName: "mixed-board.dts", intent: "source_revision", expectedCurrentVersionId: applied.body.item.fileVersionId,
      expectedConfigRevisionId: unmappedApply.body.item.configRevisionId, clientMutationId: "edit-mixed-source", contentBase64: Buffer.from(editedSource).toString("base64") });
    expect(edited.status, edited.bodyText).toBe(201);
    const next = await requestJson<{ item: SourceRevisionPreview }>(server(), `/api/v1/projects/${projectId}/parameter-file-candidates/${edited.body.item.id}/source-preview`);
    expect(next.status, next.bodyText).toBe(200);
    const commitBody = { expectedCurrentVersionId: next.body.item.baseVersionId, expectedProofToken: next.body.item.proofToken,
      reason: "Keep JSON in the common source revision", clientMutationId: "apply-mixed-source" };
    const jsonPin = await loadOwnedProjectValueSourcePin(api, { organizationId, projectId, bindingId: final[0]!.id, projectValueId: final[0]!.currentValueId });
    const jsonKey = (await db.query<{ storage_key: string }>("select storage_key from project_parameter_file_versions where id=$1", [jsonPin!.fileVersionId])).rows[0]!.storage_key;
    const beforeFault = await captureConfigurationSourceState(db, { organizationId, projectId }), readObject = storage.getBounded!;
    storage.getBounded = async (key, limit) => key === jsonKey ? Buffer.from('{"limit":999}') : readObject(key, limit);
    try {
      const refused = await post(`/api/v1/projects/${projectId}/parameter-file-candidates/${edited.body.item.id}/source-apply`, commitBody);
      expect(refused.status, refused.bodyText).toBe(409);
    } finally { storage.getBounded = readObject; }
    const afterFault = await captureConfigurationSourceState(db, { organizationId, projectId });
    expect({ ...afterFault, audits: beforeFault.audits }).toEqual(beforeFault);
    expect(afterFault.audits.filter(row => !beforeFault.audits.some(previous => previous.id === row.id)).every(row => row.action !== "value-change-applied")).toBe(true);
    const committed = await post(`/api/v1/projects/${projectId}/parameter-file-candidates/${edited.body.item.id}/source-apply`, commitBody);
    expect(committed.status, committed.bodyText).toBe(200);
    const editedBindings = await listCatalogBindingRowsForProject(api, auth, { projectId });
    expect(editedBindings.map(row => [row.id, row.rawValue]).sort()).toEqual(final.map(row => [row.id, row.rawValue]).sort());
    const pins = await Promise.all(editedBindings.map(row => loadOwnedProjectValueSourcePin(api, { organizationId, projectId, bindingId: row.id, projectValueId: row.currentValueId })));
    expect(pins.every(pin => pin?.format === "json")).toBe(true);
    expect(new Set(pins.map(pin => pin?.configRevisionId)).size).toBe(1);
    expect(pins[0]?.configRevisionId).not.toBe(unmappedApply.body.item.configRevisionId);
    for (const previous of final) expect(await loadOwnedProjectValueSourcePin(api, { organizationId, projectId, bindingId: previous.id, projectValueId: previous.currentValueId })).not.toBeNull();
    const reexported = await requestJson<{ files: Array<{ name: string; content: string }> }>(server(), `/api/v1/projects/${projectId}/config-sets/${configSetId}/export`);
    expect(reexported.status, reexported.bodyText).toBe(200);
    expect(reexported.body.files.find(file => file.name === "mixed-board.dts")?.content).toBe(editedSource);
    expect(reexported.body.files.filter(file => file.name.endsWith(".json"))).toEqual(exported.body.files.filter(file => file.name.endsWith(".json")));
  }, 120_000);
});
