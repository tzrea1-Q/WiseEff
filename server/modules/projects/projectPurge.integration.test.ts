import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createWiseEffServer } from "../../app";
import { requestJson } from "../../test/testClient";
import { createEphemeralTestDatabase, withTestClusterRoleCatalogLock } from "../../testing/testDatabase";
import { createPostgresDatabase, getRootPostgresPool } from "../../shared/database/client";
import { createProject } from "./repository";
import { createLocalObjectStore, type ObjectStore } from "../logs/objectStore";
import { makeTestAuthContext } from "../../testing/authContext";
import { installConfigurationSourceFixture } from "../../testing/parameterCatalog/configurationSource";
import { loadPublishedCatalog } from "../parameter-bindings/catalogProjectValueSync";
import { uploadProjectParameterFile } from "../parameter-files/service";
import { addConfigSetFile, createConfigSet } from "../parameter-files/configSetService";
import { registerCanonicalJsonSource } from "../parameter-files/canonicalJsonSource";
import { createUserInvocation } from "../auth/trustedInvocation";
import { createTrustedRefusalAuditSink } from "../audit/trustedRefusalSink";
import { insertReleaseBaseline, insertReleaseBaselineMember } from "../parameter-files/baselineRepository";
import type { ProjectDeletionPreview, ProjectDeletionStatus } from "../../../src/domain/parameters/projectDeletionPreview";
import { setParameterIdentityMode } from "../parameter-kernel/parameterIdentityMode";
import { createDebugDeviceGatewayRegistry } from "../debugging/gatewayRegistry";
import { lockOrganizationModuleRecognition, lockProjectModuleRecognition } from "../parameter-modules/recognitionLock";

describe("confirmed project purge HTTP", () => {
  let database: Awaited<ReturnType<typeof createEphemeralTestDatabase>>;
  let db: ReturnType<typeof createPostgresDatabase>;
  let directory: string;
  let store: ObjectStore;
  const auth = makeTestAuthContext({ userId: "purge-admin", organizationId: "purge-org",
    permissions: ["parameter:view", "parameter:edit", "admin:access"] });
  beforeEach(() => setParameterIdentityMode("semantic"));
  beforeAll(async () => {
    database = await createEphemeralTestDatabase("projectpurge");
    db = createPostgresDatabase(database.url);
    setParameterIdentityMode("semantic");
    directory = await mkdtemp(join(tmpdir(), "wiseeff-project-purge-"));
    store = createLocalObjectStore(directory);
    await db.query("insert into organizations(id,name) values ('purge-org','Purge')");
    await db.query("insert into users(id,organization_id,name,title,is_active) values ('purge-admin','purge-org','Admin','Admin',true)");
    await db.query("insert into user_role_bindings(id,user_id,organization_id,role_id) values ('purge-role','purge-admin','purge-org','admin')");
    await installConfigurationSourceFixture(db, auth, { subjectId: "csub_project_purge", schemaId: "wiseeff.project.purge" });
  });
  afterAll(async () => { setParameterIdentityMode(null); await db?.close(); await database?.drop(); if (directory) await rm(directory, { recursive: true, force: true }); });
  const headers = { "X-WiseEff-User": "purge-admin" };
  const url = (id: string) => `/api/v1/parameters/admin/projects/${id}`;
  async function preview(id: string) {
    const response = await requestJson<{ item: ProjectDeletionPreview }>(createWiseEffServer({ db, objectStore: store }), `${url(id)}/deletion-preview`, { headers });
    expect(response.status).toBe(200);
    return response.body.item;
  }
  const purge = (id: string, digest: string, objectStore = store) => requestJson<{ item: ProjectDeletionStatus }>(
    createWiseEffServer({ db, objectStore }), `${url(id)}/purge`, { method: "POST", headers, body: JSON.stringify({ stateDigest: digest }) });

  it("reports a background purge, fences only its writers, deduplicates confirmations and recovers from cancellation", async () => {
    const id = "background-purge";
    await createProject(db, { organizationId: "purge-org", id, name: id, code: "BACKGROUND" });
    await createProject(db, { organizationId: "purge-org", id: "other-active", name: "Other", code: "OTHERACTIVE" });
    await db.query(`insert into log_source_snapshots(id,organization_id,version_label,storage_key,file_name,status)
      values ('live-index','purge-org','v1','live.zip','live.zip','ready')`);
    const impact = await preview(id);
    const server = createWiseEffServer({ db, objectStore: store });
    const submit = () => requestJson(server, `${url(id)}/purge`, { method: "POST", headers,
      body: JSON.stringify({ stateDigest: impact.stateDigest, background: true }) });
    const read = async () => (await requestJson<{ item: ProjectDeletionStatus }>(server, `${url(id)}/deletion-status`, { headers })).body.item;
    await db.query(`create function pause_project_purge() returns trigger language plpgsql as $$
      begin perform pg_sleep(30); return old; end $$;
      create trigger pause_project_purge before delete on projects for each row
        when (old.id='background-purge') execute function pause_project_purge()`);
    try {
      expect(await submit()).toMatchObject({ status: 200, body: { item: { database: "pending" } } });
      await expect.poll(async () => (await read()).phase, { timeout: 10_000 }).toBe("deleting");
      expect(await submit()).toMatchObject({ status: 200, body: { item: { phase: "deleting" } } });
      await db.transaction(async tx => {
        await tx.query("set local lock_timeout='500ms'");
        await lockProjectModuleRecognition(tx, "purge-org");
        await tx.query("update log_source_snapshots set status='indexing' where id='live-index'");
        await tx.query("update projects set name='Still writable' where id='other-active'");
        await tx.query("insert into project_modules(id,organization_id,project_id,name) values ('other-module','purge-org','other-active','Other')");
      });
      await expect(db.query("insert into project_modules(id,organization_id,project_id,name) values ('same-module','purge-org',$1,'Busy')", [id]))
        .rejects.toMatchObject({ code: "55P03" });
    } finally {
      await db.query(`select pg_cancel_backend(pid) from pg_stat_activity where datname=current_database()
        and state='active' and query like 'select parameter_catalog.purge_project(%'`);
      await db.query("drop trigger pause_project_purge on projects; drop function pause_project_purge()");
    }
    await expect.poll(read).toMatchObject({ phase: "failed", database: "pending", message: expect.stringContaining("超时或已取消") });
    expect((await preview(id)).stateDigest).toBe(impact.stateDigest);
    await submit();
    await expect.poll(read).toMatchObject({ database: "deleted", objects: "complete" });
    expect((await db.query("select count(*)::int n from audit_events where kind='project-purged' and target_id=$1", [id])).rows[0]).toEqual({ n: 1 });
  }, 60_000);

  it("commits bounded batches, protects concurrent references and resumes only the outstanding keys after interruption", async () => {
    const id = "purge-batches";
    await createProject(db, { organizationId: "purge-org", id, name: id, code: "BATCHES" });
    await db.query(`insert into dts_reload_runs(id,organization_id,project_id,status,overlay_source_storage_key)
      select 'batch-'||i,'purge-org',$1,'validated','source-'||i from generate_series(1,19) i`, [id]);
    const impact = await preview(id);
    const deleted = new Set<string>();
    const partial = { ...store, delete: async (key: string) => {
      if (deleted.size === 16) {
        const previous = await db.query<{ n: number }>("select cardinality(pending_object_refs) n from parameter_catalog.project_erasures where project_id=$1", [id]);
        if (previous.rows[0]?.n !== 3) throw new Error("Batch not committed");
      }
      if (deleted.size === 17) throw new Error("Store unavailable");
      deleted.add(key);
    } };
    expect(await purge(id, impact.stateDigest, partial)).toMatchObject({ body: { item: { pendingObjects: 2 } } });
    const [key] = (await db.query<{ k: string }>("select pending_object_refs[1] k from parameter_catalog.project_erasures where project_id=$1", [id])).rows;
    await db.query(`insert into log_source_snapshots(id,organization_id,version_label,storage_key,file_name,status)
      values ('retained-key','purge-org','v1',$1,'other.zip','ready')`, [key!.k]);
    const retried: string[] = [];
    const server = createWiseEffServer({ db, objectStore: { ...store, delete: async k => { retried.push(k); } } });
    await requestJson(server, `${url(id)}/purge`, { method: "POST", headers, body: JSON.stringify({ stateDigest: impact.stateDigest, background: true }) });
    await expect.poll(async () => (await requestJson<{ item: ProjectDeletionStatus }>(server, `${url(id)}/deletion-status`, { headers })).body.item)
      .toMatchObject({ database: "deleted", objects: "complete" });
    expect(retried).toHaveLength(1);
    expect(retried).not.toContain(key!.k);
    expect(deleted.has(retried[0]!)).toBe(false);
  });

  it.each(["purge", "delete"] as const)("serializes project %s with recognition validation", async operation => {
    const id = `${operation}-recognition`;
    await createProject(db, { organizationId: "purge-org", id, name: "Recognition", code: operation.toUpperCase() });
    const impact = operation === "purge" ? await preview(id) : null;
    let release!: () => void;
    let locked!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    const ready = new Promise<void>(resolve => { locked = resolve; });
    const holder = db.transaction(async tx => { await lockOrganizationModuleRecognition(tx, "purge-org"); locked(); await wait; });
    await ready;
    const pending = impact ? purge(id, impact.stateDigest)
      : requestJson(createWiseEffServer({ db, objectStore: store }), url(id), { method: "DELETE", headers });
    try {
      await expect.poll(async () => (await db.query<{ waiting: boolean }>(`select exists (
        select 1 from pg_catalog.pg_locks where locktype='advisory' and not granted
          and database=(select oid from pg_database where datname=current_database())) as waiting`)).rows[0]!.waiting).toBe(true);
      expect((await db.query("select id from public.projects where id=$1", [id])).rows).toHaveLength(1);
    } finally {
      release();
      await holder;
    }
    expect((await pending).status).toBe(200);
  });
  async function canonical(id: string, limit: number, objectStore = store) {
    await createProject(db, { organizationId: "purge-org", id, name: id, code: id.toUpperCase() });
    const set = await createConfigSet(db, auth, { projectId: id, name: "Canonical" });
    const file = await uploadProjectParameterFile(db, objectStore, auth, { projectId: id, fileName: "settings.json", bytes: Buffer.from(JSON.stringify({ limit })) });
    await addConfigSetFile(db, auth, { configSetId: set.id, fileId: file.file.id, role: "base", sortOrder: 0 });
    const snapshot = await loadPublishedCatalog(getRootPostgresPool(db)!);
    if (!snapshot) throw new Error("Published fixture unavailable");
    const registered = await db.transaction(tx => registerCanonicalJsonSource(tx, objectStore, auth, snapshot, {
      projectId: id, configSetId: set.id, fileId: file.file.id, fileVersionId: file.version.id,
      configurationSchemaId: "wiseeff.project.purge", rootPointer: "", mappings: [{ definitionId: "pdef_acme_power_iin_max", pointer: "/limit" }],
      invocation: createUserInvocation(auth), requestId: id, refusalSink: createTrustedRefusalAuditSink(db)
    }));
    const baseline = await insertReleaseBaseline(db, { id: `baseline-${id}`, organizationId: "purge-org", configSetId: set.id, name: "History", createdByUserId: "purge-admin" });
    await insertReleaseBaselineMember(db, { id: `member-${id}`, baselineId: baseline.id, fileId: file.file.id, fileVersionId: file.version.id, versionNumber: file.version.versionNumber });
    return { ...file, bindingId: registered.bindings[0]!.id };
  }
  it("requires the confirmed snapshot, deletes the project and retains an idempotent cleanup status", async () => {
    await createProject(db, { organizationId: "purge-org", id: "purge-empty", name: "Empty", code: "EMPTY" });
    const server = createWiseEffServer({ db });
    const url = "/api/v1/parameters/admin/projects/purge-empty";
    const preview = await requestJson<{ item: { stateDigest: string } }>(server, `${url}/deletion-preview`, { headers });
    expect(preview.status).toBe(200);
    const response = await requestJson(server, `${url}/purge`, {
      method: "POST", headers, body: JSON.stringify({ stateDigest: preview.body.item.stateDigest })
    });
    expect(response).toMatchObject({ status: 200, body: { item: { projectId: "purge-empty", database: "deleted", objects: "complete", pendingObjects: 0 } } });
    expect((await requestJson(server, url, { headers })).status).toBe(404);
    expect(await requestJson(server, `${url}/purge`, { method: "POST", headers, body: JSON.stringify({ stateDigest: preview.body.item.stateDigest }) })).toMatchObject({ status: 200, body: response.body });
    expect(await requestJson(server, `${url}/deletion-status`, { headers })).toMatchObject({ status: 200, body: response.body });
  });

  it("purges Canonical source, values and baselines while retaining shared objects and Catalog definitions", async () => {
    const first = await canonical("purge-canonical", 41);
    // Model a legacy deduplicating store without mutating immutable source pins.
    const retained = await canonical("purge-retained", 41, { ...store, put: async (input) => {
      const uploaded = await store.put(input);
      expect(uploaded.storageKey).not.toBe(first.version.storageKey);
      expect(uploaded.checksumSha256).toBe(first.version.checksum);
      return { ...uploaded, storageKey: first.version.storageKey };
    } });
    expect(first.version.storageKey).toBe(retained.version.storageKey);
    await db.query("insert into debug_nodes(id,organization_id,name,canonical_binding_id,canonical_project_id) values ('purge-kept-node','purge-org','Independent node',$1,'purge-canonical')", [first.bindingId]);
    const impact = await preview("purge-canonical");
    expect(impact.storage.sharedObjects).toBe(1);
    expect(impact.blockers).toEqual([]);
    expect(await purge("purge-canonical", impact.stateDigest)).toMatchObject({ status: 200, body: { item: { database: "deleted", objects: "complete" } } });
    const server = createWiseEffServer({ db, objectStore: store, debugGatewayRegistry: createDebugDeviceGatewayRegistry({}) });
    expect((await requestJson(server, url("purge-canonical"), { headers })).status).toBe(404);
    expect(await requestJson(server, url("purge-retained"), { headers })).toMatchObject({ status: 200, body: { item: { canonicalOwned: true, parameterCount: 1 } } });
    expect((await preview("purge-retained")).inventory).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "canonical-values", count: 2 }), expect.objectContaining({ key: "baselines", count: 1 })
    ]));
    expect((await requestJson(server, "/api/v2/catalog/definitions/pdef_acme_power_iin_max", { headers })).status).toBe(200);
    expect(await requestJson(server, "/api/v1/debugging/admin/nodes", { headers })).toMatchObject({ status: 200, body: {
      items: expect.arrayContaining([expect.objectContaining({ id: "purge-kept-node", name: "Independent node" })]) } });
    expect((await store.get(retained.version.storageKey)).toString()).toBe('{"limit":41}');
  });

  it("returns durable partial status after storage failure and retries without repeating database deletion or audit", async () => {
    const owned = await canonical("purge-storage", 57);
    const impact = await preview("purge-storage");
    const unavailable: ObjectStore = { ...store, delete: async () => { throw new Error("Store offline"); } };
    expect(await purge("purge-storage", impact.stateDigest, unavailable)).toMatchObject({ status: 200, body: { item: { database: "deleted", objects: "pending", pendingObjects: 1 } } });
    const server = createWiseEffServer({ db, objectStore: store });
    expect((await requestJson(server, url("purge-storage"), { headers })).status).toBe(404);
    expect(await requestJson(server, "/api/v1/parameters/admin/project-deletions", { headers })).toMatchObject({ status: 200,
      body: { items: expect.arrayContaining([expect.objectContaining({ projectId: "purge-storage", objects: "pending" })]) } });
    expect((await store.get(owned.version.storageKey)).toString()).toBe('{"limit":57}');
    expect(await purge("purge-storage", impact.stateDigest)).toMatchObject({ status: 200, body: { item: { objects: "complete", pendingObjects: 0 } } });
    await expect(store.get(owned.version.storageKey)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await db.query("select count(*)::int as count from audit_events where kind='project-purged' and target_id='purge-storage'")).rows).toEqual([{ count: 1 }]);
    await expect(uploadProjectParameterFile(db, store, auth, { projectId: "purge-storage", fileName: "late.json", bytes: Buffer.from("{}") })).rejects.toBeTruthy();
    await expect(createProject(db, { organizationId: "purge-org", id: "purge-storage", name: "Old worker", code: "OLD" })).rejects.toMatchObject({ code: "55000" });
  });

  it("requires a fresh preview and refuses ongoing configuration work", async () => {
    await createProject(db, { organizationId: "purge-org", id: "purge-stale", name: "Before", code: "STALE" });
    const impact = await preview("purge-stale");
    await db.query("update projects set name='After' where id='purge-stale'");
    expect(await purge("purge-stale", impact.stateDigest)).toMatchObject({ status: 409, body: { error: { details: { reason: "project-purge-preview-stale" } } } });
    const set = await createConfigSet(db, auth, { projectId: "purge-stale", name: "Busy" });
    await db.query("insert into dts_config_revisions(id,organization_id,project_id,config_set_id,revision_number,status) values ('purge-busy','purge-org','purge-stale',$1,1,'resolving')", [set.id]);
    const busy = await preview("purge-stale");
    expect(busy.executionAvailable).toBe(false);
    expect(await purge("purge-stale", busy.stateDigest)).toMatchObject({ status: 409, body: { error: { details: { reason: "project-purge-blocked" } } } });
  });

  it("invalidates project deletion previews when an operation intent changes",async()=>{
    const project="purge-intent";await createProject(db,{organizationId:"purge-org",id:project,name:"Intent",code:"INTENT"});
    const set=await createConfigSet(db,auth,{projectId:project,name:"Intent"});const before=await preview(project);
    const path=`/api/v1/projects/${project}/config-sets/${set.id}/member-addition/intents`,server=createWiseEffServer({db,objectStore:store});
    const reservation=await requestJson<{item:{id:string}}>(server,path,{method:"POST",headers,body:JSON.stringify({registrationId:"eaf3b44d-20f3-423d-99fd-e06de5018c47"})});
    expect(reservation.status,reservation.bodyText).toBe(200);const after=await preview(project);
    expect(after.stateDigest).not.toBe(before.stateDigest);
    expect(after.inventory).toContainEqual(expect.objectContaining({key:"member-addition-intents",count:1,disposition:"delete"}));
    expect((await purge(project,before.stateDigest)).status).toBe(409);
    const stopped=await requestJson(server,`${path}/${reservation.body.item.id}/stop`,{method:"POST",headers,body:"{}"});expect(stopped.status,stopped.bodyText).toBe(200);
    expect((await purge(project,after.stateDigest)).status).toBe(409);
    const final=await preview(project);expect((await purge(project,final.stateDigest)).status).toBe(200);
  },120_000);

  it("distinguishes platform protection, other guards and retained references without exposing database details", async () => {
    const id = "purge-guard";
    await createProject(db, { organizationId: "purge-org", id, name: "Guard", code: "GUARD" });
    const impact = await preview(id);
    await db.query(`create function reject_project_cleanup_test() returns trigger language plpgsql as $$
      begin
        if tg_argv[0]='legacy' then raise exception using errcode='55000',message='Platform config.dts is read-only'; end if;
        if tg_argv[0]='platform' then raise exception using errcode='55000',constraint='platform_config_delete_protected',message='private reason'; end if;
        raise exception using errcode=tg_argv[0],message='private reason';
      end $$`);
    try {
      for (const [kind, reason] of [
        ["legacy", "project-purge-platform-config-protected"],
        ["platform", "project-purge-platform-config-protected"],
        ["55000", "project-purge-protected-data"],
        ["23503", "project-purge-retained-reference"],
        ["57014", "project-purge-timeout"],
      ] as const) {
        await db.query(`create or replace trigger reject_project_cleanup_test before delete on projects
          for each row when (old.id='purge-guard') execute function reject_project_cleanup_test('${kind}')`);
        const result = await purge(id, impact.stateDigest);
        expect(result).toMatchObject({ status: 409, body: { error: { details: { reason } } } });
        expect(result.bodyText).not.toContain("private reason");
        if (kind === "legacy" || kind === "platform") expect(result.bodyText).toContain("config.dts");
      }
    } finally {
      await db.query("drop trigger if exists reject_project_cleanup_test on projects; drop function reject_project_cleanup_test()");
    }
    expect((await preview(id)).stateDigest).toBe(impact.stateDigest);
    expect((await purge(id, impact.stateDigest)).status).toBe(200);
  });

  it("rolls back the whole project when the audit cannot commit", async () => {
    const file = await canonical("purge-rollback", 62);
    const impact = await preview("purge-rollback");
    await db.query(`create function reject_project_purge_test() returns trigger language plpgsql as $$ begin
      if new.kind='project-purged' then raise exception 'Audit temporarily unavailable'; end if; return new; end $$;
      create trigger reject_project_purge_test before insert on audit_events for each row execute function reject_project_purge_test()`);
    try { expect((await purge("purge-rollback", impact.stateDigest)).status).toBe(500); }
    finally { await db.query("drop trigger reject_project_purge_test on audit_events; drop function reject_project_purge_test()"); }
    const after = await preview("purge-rollback");
    expect(after.stateDigest).toBe(impact.stateDigest);
    expect((await store.get(file.version.storageKey)).toString()).toBe('{"limit":62}');
    expect(await purge("purge-rollback", impact.stateDigest)).toMatchObject({ status: 200, body: { item: { objects: "complete" } } });
  });

  it("keeps the purge writer lock while another confirmation waits for the same project", async () => {
    const id = "purge-queued";
    await createProject(db, { organizationId: "purge-org", id, name: "Queued", code: "QUEUED" });
    const impact = await preview(id);
    const client = await getRootPostgresPool(db)!.connect();
    let queued: ReturnType<typeof purge> | undefined;
    try {
      await client.query("begin");
      await client.query("select parameter_catalog.lock_project_erasure('purge-org',$1,'purge-admin')", [id]);
      queued = purge(id, impact.stateDigest);
      const modes = () => client.query(`select mode, granted from pg_locks where locktype='advisory'
        and database=(select oid from pg_database where datname=current_database())
        and classid=40501 and objid=hashtext($1)::oid and objsubid=2
        and (pid=pg_backend_pid() or not granted)`, [id]).then(result => result.rows);
      await expect.poll(modes, { interval: 20, timeout: 1500 }).toEqual(expect.arrayContaining([
        { mode: "ExclusiveLock", granted: true }, { mode: "ShareLock", granted: true },
        { mode: "ExclusiveLock", granted: false }
      ]));
      await client.query("select parameter_catalog.purge_project('purge-org',$1,'purge-admin',$2)", [id, impact.stateDigest]);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
      await queued;
    }
    expect(await queued).toMatchObject({ status: 200, body: { item: { database: "deleted" } } });
  });

  it("serializes concurrent confirmations and rejects cross-organization and non-admin requests", async () => {
    await createProject(db, { organizationId: "purge-org", id: "purge-concurrent", name: "Concurrent", code: "CONCURRENT" });
    const impact = await preview("purge-concurrent");
    const results = await Promise.all([purge("purge-concurrent", impact.stateDigest), purge("purge-concurrent", impact.stateDigest)]);
    expect(results.map(result => result.status)).toEqual([200, 200]);
    expect((await db.query("select count(*)::int as count from audit_events where kind='project-purged' and target_id='purge-concurrent'")).rows).toEqual([{ count: 1 }]);
    await db.query("insert into organizations(id,name) values ('purge-foreign','Foreign')");
    await createProject(db, { organizationId: "purge-foreign", id: "purge-foreign", name: "Foreign", code: "FOREIGN" });
    expect((await purge("purge-foreign", impact.stateDigest)).status).toBe(404);
    await db.query("insert into users(id,organization_id,name,title,is_active) values ('purge-member','purge-org','Member','User',true)");
    await db.query("insert into user_role_bindings(id,user_id,organization_id,role_id) values ('purge-member-role','purge-member','purge-org','software-user')");
    expect((await requestJson(createWiseEffServer({ db }), `${url("purge-stale")}/purge`, {
      method: "POST", headers: { "X-WiseEff-User": "purge-member" }, body: JSON.stringify({ stateDigest: impact.stateDigest }) })).status).toBe(403);
  });

  it("purges offline archives, disposal and DTS reload evidence while retaining objects shared with another project", async () => {
    await createProject(db, { organizationId: "purge-org", id: "purge-protected", name: "Protected", code: "PROTECTED" });
    await createProject(db, { organizationId: "purge-org", id: "purge-evidence-shared", name: "Shared", code: "EVIDENCE-SHARED" });
    const object = await store.put({ organizationId: "purge-org", fileName: "offline.json", contentType: "application/json", bytes: Buffer.from('{"retained":true}') });
    const overlay = await store.put({ organizationId: "purge-org", fileName: "overlay.dts", contentType: "text/plain", bytes: Buffer.from("/dts-v1/;") });
    const artifact = await store.put({ organizationId: "purge-org", fileName: "overlay.dtbo", contentType: "application/octet-stream", bytes: Buffer.from("artifact") });
    await db.query(`insert into project_parameter_plane_archives(id,organization_id,project_id,scope,object_ref,content_digest,archive_digest,counts,created_by)
      values ('purge-archive','purge-org','purge-protected','legacy-parameter-plane',$1,$2,$2,'{}','purge-admin')`, [object.storageKey, `sha256:${"a".repeat(64)}`]);
    await db.query(`insert into parameter_catalog.plane_disposal_runs(id,organization_id,project_id,archive_id,archive_digest,approval_ref,phase,created_by)
      values ('purge-disposal','purge-org','purge-protected','purge-archive',$1,'owner-D1','residue-deleted','purge-admin')`, [`sha256:${"a".repeat(64)}`]);
    await db.query(`insert into dts_reload_runs(id,organization_id,project_id,status,overlay_source_storage_key,overlay_artifact_storage_key,overlay_artifact_bytes)
      values ('purge-reload','purge-org','purge-protected','validated',$1,$2,8),
        ('purge-reload-shared','purge-org','purge-evidence-shared','validated',$1,null,null)`, [overlay.storageKey, artifact.storageKey]);
    await db.query(`insert into dts_reload_device_residue(organization_id,device_id,project_id,source_run_id)
      values ('purge-org','purge-device','purge-protected','purge-reload')`);
    await db.query("insert into dts_reload_run_targets(id,reload_run_id,node_path,property_key,debug_value) values ('purge-target','purge-reload','/','limit','42')");
    let impact = await preview("purge-protected");
    expect(impact.blockers).toEqual([]);
    expect(impact.executionAvailable).toBe(true);
    expect(impact.inventory).toEqual(expect.arrayContaining(["offline-archives", "deployment-evidence", "deployment-targets", "device-residue", "plane-disposal"]
      .map(key => expect.objectContaining({ key, count: 1, disposition: "delete" }))));
    expect(impact.storage).toMatchObject({ exclusiveObjects: 2, sharedObjects: 1 });
    await db.query("update dts_reload_runs set diagnostics='[{\"message\":\"updated\"}]' where id='purge-reload'");
    expect(await purge("purge-protected", impact.stateDigest)).toMatchObject({ status: 409, body: { error: { details: { reason: "project-purge-preview-stale" } } } });
    impact = await preview("purge-protected");
    expect(await purge("purge-protected", impact.stateDigest, { ...store, delete: async () => { throw new Error("offline"); } }))
      .toMatchObject({ status: 200, body: { item: { database: "deleted", objects: "pending", pendingObjects: 2 } } });
    expect(await purge("purge-protected", impact.stateDigest)).toMatchObject({ status: 200, body: { item: { objects: "complete" } } });
    expect((await requestJson(createWiseEffServer({ db }), url("purge-protected"), { headers })).status).toBe(404);
    expect((await db.query("select id from dts_reload_runs where id='purge-reload'")).rows).toEqual([]);
    expect((await db.query("select id from dts_reload_run_targets where id='purge-target'")).rows).toEqual([]);
    expect((await db.query("select device_id from dts_reload_device_residue where project_id='purge-protected'")).rows).toEqual([]);
    expect((await db.query("select id from project_parameter_plane_archives where id='purge-archive'")).rows).toEqual([]);
    expect((await db.query("select id from parameter_catalog.plane_disposal_runs where id='purge-disposal'")).rows).toEqual([]);
    expect((await store.get(overlay.storageKey)).toString()).toBe("/dts-v1/;");
    await expect(store.get(object.storageKey)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(store.get(artifact.storageKey)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await db.query<{ metadata: unknown }>("select metadata from audit_events where kind='project-purged' and target_id='purge-protected'")).rows[0]?.metadata).toMatchObject({
      deletedEvidenceCounts: { "offline-archives": 1, "deployment-evidence": 1, "deployment-targets": 1, "device-residue": 1, "plane-disposal": 1 }
    });
    expect((await db.query("select count(*)::int as count from audit_events where kind='project-purged' and target_id='purge-protected'")).rows).toEqual([{ count: 1 }]);
  });

  it("keeps private tables inaccessible to a non-superuser runtime role while its authorized purge capability works", async () => {
    await createProject(db, { organizationId: "purge-org", id: "purge-runtime", name: "Runtime", code: "RUNTIME" });
    await db.query(`insert into project_parameter_plane_archives(id,organization_id,project_id,scope,object_ref,content_digest,archive_digest,counts,created_by)
      values ('runtime-archive','purge-org','purge-runtime','legacy-parameter-plane','runtime-evidence',$1,$1,'{}','purge-admin')`, [`sha256:${"b".repeat(64)}`]);
    await db.query(`insert into parameter_catalog.plane_disposal_runs(id,organization_id,project_id,archive_id,archive_digest,approval_ref,phase,created_by)
      values ('runtime-disposal','purge-org','purge-runtime','runtime-archive',$1,'owner-D1','residue-deleted','purge-admin')`, [`sha256:${"b".repeat(64)}`]);
    await db.query("insert into dts_reload_runs(id,organization_id,project_id,status) values ('runtime-reload','purge-org','purge-runtime','validated')");
    await db.query("insert into dts_reload_device_residue(organization_id,device_id,project_id,source_run_id) values ('purge-org','runtime-device','purge-runtime','runtime-reload')");
    const impact = await preview("purge-runtime");
    await withTestClusterRoleCatalogLock(async () => {
      const client = await getRootPostgresPool(db)!.connect();
      try {
        await client.query("begin");
        await client.query("create role admin1308_runtime nologin nosuperuser");
        await client.query("grant parameter_governance_writer_role to admin1308_runtime");
        await client.query("set local role admin1308_runtime");
        await client.query("select parameter_catalog.purge_project($1,$2,$3,$4)", ["purge-org", "purge-runtime", "purge-admin", impact.stateDigest]);
        expect((await client.query("select parameter_catalog.read_project_erasure($1,$2,$3) as item", ["purge-org", "purge-runtime", "purge-admin"])).rows[0]?.item).toMatchObject({ digest: impact.stateDigest, pending: ["runtime-evidence"] });
        await client.query("savepoint cross_tenant");
        await expect(client.query("select parameter_catalog.purge_project($1,$2,$3,$4)", ["purge-foreign", "purge-foreign", "purge-admin", impact.stateDigest])).rejects.toMatchObject({ code: "42501" });
        await client.query("rollback to cross_tenant");
        await expect(client.query("select * from parameter_catalog.project_parameter_values")).rejects.toMatchObject({ code: "42501" });
      } finally { await client.query("rollback"); client.release(); }
    });
  });

  it("waits for an in-flight writer, rejects its stale preview and prevents a late task from restoring deleted rows", async () => {
    await createProject(db, { organizationId: "purge-org", id: "purge-writer", name: "Writer", code: "WRITER" });
    const before = await preview("purge-writer");
    const writer = await getRootPostgresPool(db)!.connect();
    let request: ReturnType<typeof purge> | undefined;
    try {
      await writer.query("begin");
      await writer.query("insert into project_modules(id,organization_id,project_id,name) values ('purge-writer-module','purge-org','purge-writer','Concurrent module')");
      request = purge("purge-writer", before.stateDigest);
      let waiting = false;
      for (let attempt = 0; attempt < 40 && !waiting; attempt += 1) {
        waiting = (await db.query<{ waiting: boolean }>(`select exists(select 1 from pg_stat_activity where datname=current_database()
          and wait_event_type='Lock' and query like '%lock_project_erasure%') as waiting`)).rows[0]!.waiting;
        if (!waiting) await delay(20);
      }
      expect(waiting).toBe(true);
      await writer.query("commit");
      expect(await request).toMatchObject({ status: 409, body: { error: { details: { reason: "project-purge-preview-stale" } } } });
      const refreshed = await preview("purge-writer");
      expect(refreshed.inventory).toContainEqual(expect.objectContaining({ key: "modules", count: 1 }));
      expect((await purge("purge-writer", refreshed.stateDigest)).status).toBe(200);
      await expect(writer.query("insert into project_modules(id,organization_id,project_id,name) values ('purge-late-module','purge-org','purge-writer','Late task')"))
        .rejects.toMatchObject({ code: "23503" });
    } finally {
      await writer.query("rollback"); writer.release();
      await request;
    }
  });

  it("allows the normal create form to reuse a deleted project's code under a fresh identity", async () => {
    const server = createWiseEffServer({ db });
    const create = () => requestJson<{ item: { id: string; code: string } }>(server, "/api/v1/parameters/admin/projects", {
      method: "POST", headers, body: JSON.stringify({ name: "Reusable project", code: "REUSABLE" })
    });
    const first = await create();
    expect(first.status).toBe(201);
    const impact = await preview(first.body.item.id);
    expect((await purge(first.body.item.id, impact.stateDigest)).status).toBe(200);
    const next = await create();
    expect(next.status).toBe(201);
    expect(next.body.item.code).toBe("REUSABLE");
    expect(next.body.item.id).not.toBe(first.body.item.id);
    expect(await requestJson(server, "/api/v1/parameters/admin/projects", { method: "POST", headers,
      body: JSON.stringify({ id: first.body.item.id, name: "Old task", code: "EXPLICITOLD" }) })).toMatchObject({
      status: 409, body: { error: { details: { reason: "project-id-erased" } } }
    });
  });
});
