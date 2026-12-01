import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPostgresDatabase } from "../../shared/database/client";
import { createRouter } from "../../shared/http/router";
import { createHttpServer } from "../../shared/http/server";
import { requestJson } from "../../test/testClient";
import { makeTestAuthContext } from "../../testing/authContext";
import { createEphemeralTestDatabase } from "../../testing/testDatabase";
import { createTrustedRefusalAuditSink } from "../audit/trustedRefusalSink";
import { dropLabRuntimeLogins, provisionPublicationRuntimeLogins } from "../catalog-publication/runtime/provisionRuntimeLogins";
import { createLocalObjectStore } from "../logs/objectStore";
import { addConfigSetFile, createConfigSet } from "./configSetService";
import { registerParameterFileRoutes } from "./routes";
import { uploadProjectParameterFile } from "./service";

const org = "org-initial-source", project = "project-initial-source", actor = "admin-initial-source";
const admin = makeTestAuthContext({ organizationId: org, userId: actor, roles: [{ roleId: "admin", projectId: null }] });
const initial = "/dts-v1/; / { model = \"original\"; };";
const unresolved = '/dts-v1/;\r\n/include/ "missing-board.dtsi"\r\n&missing_charger { label = "待补充"; };\r\n';

describe("editing unresolved private DTS in the initial configuration", () => {
  let lane: Awaited<ReturnType<typeof createEphemeralTestDatabase>>;
  let db: ReturnType<typeof createPostgresDatabase>, api: ReturnType<typeof createPostgresDatabase>;
  let storage: ReturnType<typeof createLocalObjectStore>, directory: string;
  const token = `initial_source_${process.pid}`;
  function server() {
    const router = createRouter();
    registerParameterFileRoutes(router, { db: api, objectStore: storage, getCurrentAuthContext: () => admin,
      refusalAuditSink: createTrustedRefusalAuditSink(db) });
    return createHttpServer(router);
  }
  const post = (path: string, body: unknown) => requestJson<{ item: { fileId: string; fileVersionId: string } }>(
    server(), path, { method: "POST", body: JSON.stringify(body) });

  beforeAll(async () => {
    lane = await createEphemeralTestDatabase("initial-source");
    db = createPostgresDatabase(lane.url);
    directory = await mkdtemp(join(tmpdir(), "wiseeff-initial-source-"));
    storage = createLocalObjectStore(directory);
    await db.query("insert into organizations(id,name) values ($1,$1)", [org]);
    await db.query("insert into users(id,organization_id,name,title,is_active) values ($1,$2,$1,'Admin',true)", [actor, org]);
    await db.query("insert into projects(id,organization_id,name,code,status) values ($1,$2,$1,$1,'initialized')", [project, org]);
    await db.query("insert into user_role_bindings(id,user_id,organization_id,role_id) values ('initial-source-admin',$1,$2,'admin')", [actor, org]);
    const logins = await provisionPublicationRuntimeLogins(lane.url, { mode: "lab", runToken: token });
    api = createPostgresDatabase(logins.apiUrl);
  }, 120_000);
  afterAll(async () => {
    await api?.close();
    if (lane) await dropLabRuntimeLogins(lane.url, token);
    await db?.close(); await lane?.drop();
    if (directory) await rm(directory, { recursive: true, force: true });
  }, 120_000);

  async function seed(fileName: string) {
    const set = await createConfigSet(db, admin, { projectId: project, name: fileName });
    const upload = await uploadProjectParameterFile(db, storage, admin, { projectId: project, fileName, bytes: Buffer.from(initial) });
    const fileId = upload.file.id, expectedVersionId = upload.version.id;
    await addConfigSetFile(db, admin, { configSetId: set.id, fileId, role: "overlay", sortOrder: 0 });
    return { fileId, expectedVersionId, setId: set.id,
      path: `/api/v1/projects/${project}/config-sets/${set.id}/initial-configuration/source`,
      body: { fileId, expectedVersionId, sourceText: unresolved, reason: "Edit before the board dependency is available", clientMutationId: randomUUID() } };
  }

  it("saves missing includes and labels exactly, appends a version once and leaves the configuration unbuilt", async () => {
    const f = await seed("overlay.dts");
    const [saved, repeat] = await Promise.all([post(f.path, f.body), post(f.path, f.body)]);
    expect(saved.status, saved.bodyText).toBe(200);
    expect(repeat.status, repeat.bodyText).toBe(200);
    expect(repeat.body).toEqual(saved.body);
    expect(saved.body.item.fileId).toBe(f.fileId);
    const versionId = saved.body.item.fileVersionId;
    expect(versionId).not.toBe(f.expectedVersionId);
    const content = (id: string) => requestJson(server(), `/api/v1/projects/${project}/parameter-files/${f.fileId}/versions/${id}/content`);
    expect((await content(f.expectedVersionId)).bodyText).toBe(initial);
    expect((await content(versionId)).bodyText).toBe(unresolved);
    expect((await db.query("select current_version_id,config_set_role from project_parameter_files where id=$1", [f.fileId])).rows)
      .toEqual([{ current_version_id: versionId, config_set_role: "overlay" }]);
    expect((await db.query("select version_number from project_parameter_file_versions where file_id=$1 order by version_number", [f.fileId])).rows)
      .toEqual([{ version_number: 1 }, { version_number: 2 }]);
    expect((await db.query("select id from dts_config_revisions where config_set_id=$1", [f.setId])).rows).toEqual([]);
    expect((await db.query("select actor_user_id,metadata from audit_events where kind='initial-configuration-source' and target_id=$1", [f.fileId])).rows)
      .toEqual([{ actor_user_id: actor, metadata: expect.objectContaining({ configSetId: f.setId, reason: f.body.reason, expectedVersionId: f.expectedVersionId,
        result: { fileId: f.fileId, fileVersionId: versionId } }) }]);

    const changedInput = await post(f.path, { ...f.body, sourceText: "different" });
    expect(changedInput.status, changedInput.bodyText).toBe(409);
    const stale = await post(f.path, { ...f.body, clientMutationId: randomUUID() });
    expect(stale.status, stale.bodyText).toBe(409);
    const race = await Promise.all(["first", "second"].map(reason => post(f.path, { ...f.body, expectedVersionId: versionId,
      clientMutationId: randomUUID(), reason, sourceText: unresolved.replace("待补充", reason) })));
    expect(race.map(response => response.status).sort()).toEqual([200, 409]);
    await db.query(`insert into dts_config_revisions (id,organization_id,project_id,config_set_id,revision_number,status)
      values ($1,$2,$3,$4,1,'resolving')`, [randomUUID(), org, project, f.setId]);
    expect((await post(f.path, f.body)).body).toEqual(saved.body);
    const successor = await post(f.path, { ...f.body, expectedVersionId: race.find(response => response.status === 200)!.body.item.fileVersionId, clientMutationId: randomUUID() });
    expect(successor.status, successor.bodyText).toBe(409);
  });

  it("enforces configuration membership, current administrator rights, and UTF-8 before writing", async () => {
    const f = await seed("private-overlay.dts"), other = await seed("other-project-member.dts");
    const mismatch = await post(other.path, f.body);
    expect(mismatch.status, mismatch.bodyText).toBe(404);
    const wrongProject = await post(f.path.replace(project, "unrelated-project"), f.body);
    expect(wrongProject.status, wrongProject.bodyText).toBe(404);
    const invalid = await post(f.path, { ...f.body, sourceText: "\ud800" });
    expect(invalid.status, invalid.bodyText).toBe(400);
    await db.query("update user_role_bindings set role_id='guest' where id='initial-source-admin'");
    try {
      const denied = await post(f.path, f.body);
      expect(denied.status, denied.bodyText).toBe(403);
    } finally {
      await db.query("update user_role_bindings set role_id='admin' where id='initial-source-admin'");
    }
    expect((await db.query("select id from project_parameter_file_versions where file_id=$1", [f.fileId])).rows).toEqual([{ id: f.expectedVersionId }]);
  });

  it("rolls the file version back with a failed audit and accepts the same request on retry", async () => {
    const f = await seed("retry.dts");
    await db.query(`create function refuse_initial_source_audit() returns trigger language plpgsql as $$
      begin if new.kind='initial-configuration-source' then raise exception 'synthetic audit failure'; end if; return new; end $$;
      create trigger refuse_initial_source_audit before insert on audit_events for each row execute function refuse_initial_source_audit()`);
    try {
      const refused = await post(f.path, f.body);
      expect(refused.status, refused.bodyText).toBe(500);
      expect((await db.query("select id from project_parameter_file_versions where file_id=$1", [f.fileId])).rows).toEqual([{ id: f.expectedVersionId }]);
    } finally {
      await db.query("drop trigger refuse_initial_source_audit on audit_events; drop function refuse_initial_source_audit()");
    }
    const saved = await post(f.path, f.body);
    expect(saved.status, saved.bodyText).toBe(200);
    expect(saved.body.item.fileId).toBe(f.fileId);
  });

  it("preserves a shared snapshot and the existing source-mutation guard even in a set with no revisions", async () => {
    const f = await seed("shared.dtsi");
    const privateFile = await uploadProjectParameterFile(db, storage, admin, { projectId: project, fileName: "private.dts", bytes: Buffer.from(initial) });
    await addConfigSetFile(db, admin, { configSetId: f.setId, fileId: privateFile.file.id, role: "overlay", sortOrder: 1 });
    const resourceId = randomUUID(), memberId = randomUUID(), revisionId = randomUUID(), referenceId = randomUUID();
    await db.transaction(async tx => {
      await tx.query("insert into shared_dtsi_resources(id,organization_id,name) values ($1,$2,'Shared board')", [resourceId, org]);
      await tx.query("insert into shared_dtsi_members(id,resource_id,organization_id) values ($1,$2,$3)", [memberId, resourceId, org]);
      await tx.query(`insert into shared_dtsi_revisions(id,resource_id,organization_id,version,name,draft_revision,change_description,manifest,digest,created_by_user_id)
        values ($1,$2,$3,1,'Shared board',1,'Board source','{}','fixture',$4)`, [revisionId, resourceId, org, actor]);
      await tx.query(`insert into shared_dtsi_revision_members(revision_id,member_id,resource_id,organization_id,source_name,content,checksum,size_bytes)
        select $1,$2,$3,$4,'shared.dtsi',$5,checksum,size_bytes from project_parameter_file_versions where id=$6`,
        [revisionId, memberId, resourceId, org, initial, f.expectedVersionId]);
      await tx.query(`insert into project_shared_dtsi_references(id,organization_id,project_id,config_set_id,resource_id,revision_id,created_by_user_id)
        values ($1,$2,$3,$4,$5,$6,$7)`, [referenceId, org, project, f.setId, resourceId, revisionId, actor]);
      await tx.query(`insert into project_shared_dtsi_snapshots(file_id,file_version_id,reference_id,revision_id,member_id)
        values ($1,$2,$3,$4,$5)`, [f.fileId, f.expectedVersionId, referenceId, revisionId, memberId]);
    });
    const shared = await post(f.path, f.body);
    expect(shared.status, shared.bodyText).toBe(409);
    expect(shared.bodyText).toContain("shared-reference-readonly");
    const guarded = await post(f.path, { ...f.body, fileId: privateFile.file.id, expectedVersionId: privateFile.version.id });
    expect(guarded.status, guarded.bodyText).toBe(409);
    expect(guarded.bodyText).toContain("canonical-source-transaction-required");
    expect((await db.query("select file_version_id from project_shared_dtsi_snapshots where file_id=$1", [f.fileId])).rows)
      .toEqual([{ file_version_id: f.expectedVersionId }]);
  });
});
