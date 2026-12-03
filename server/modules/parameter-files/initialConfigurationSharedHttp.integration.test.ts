import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPostgresDatabase } from "../../shared/database/client";
import { createHttpServer } from "../../shared/http/server";
import { createRouter } from "../../shared/http/router";
import { requestJson } from "../../test/testClient";
import { makeTestAuthContext } from "../../testing/authContext";
import { installDriverSourceFixture } from "../../testing/parameterCatalog/driverSource";
import { createEphemeralTestDatabase } from "../../testing/testDatabase";
import { createTrustedRefusalAuditSink } from "../audit/trustedRefusalSink";
import { dropLabRuntimeLogins, provisionPublicationRuntimeLogins } from "../catalog-publication/runtime/provisionRuntimeLogins";
import { createLocalObjectStore } from "../logs/objectStore";
import { listCatalogBindingRowsForProject } from "../parameter-bindings/catalogProjectValueSync";
import { registerSharedDtsiRoutes } from "../shared-dtsi/routes";
import type { MemberAdditionPreview } from "./canonicalMemberAddition";
import { addConfigSetFile, createConfigSet } from "./configSetService";
import { registerParameterFileRoutes } from "./routes";
import { uploadProjectParameterFile } from "./service";

const organizationId = "initial-pins-org";
const admin = makeTestAuthContext({ organizationId, userId: "initial-pins-owner", roles: [{ roleId: "admin", projectId: null }] });
const foreign = makeTestAuthContext({ organizationId: "initial-pins-foreign", userId: "foreign-pins-owner", roles: [{ roleId: "admin", projectId: null }] });
const guest = makeTestAuthContext({ organizationId, userId: "initial-pins-viewer", roles: [{ roleId: "guest", projectId: null }] });
const board = '/dts-v1/;\n/ { compatible = "test,board"; model = "Initial pins"; };\n&charger { iin_max = <43>; };\n';
const withInclude = board.replace("/dts-v1/;\n", '/dts-v1/;\n/include/ "fleet.dtsi"\n');
type Pin = { resourceId: string; versionId: string; mountPath: string };
type PinState = { item: { pins: Pin[]; digest: string } };
type Applied = { item: { configRevisionId: string; fileId: string; fileVersionId: string } };

describe("staged shared DTSI pins in a configuration without revisions", () => {
  let lane: Awaited<ReturnType<typeof createEphemeralTestDatabase>>;
  let db: ReturnType<typeof createPostgresDatabase>, api: ReturnType<typeof createPostgresDatabase>;
  let storage: ReturnType<typeof createLocalObjectStore>, directory: string;
  let power: Pin, fleet: Pin, sibling: Pin;
  const runToken = `initial_pins_${process.pid}`;

  function call<T>(url: string, method = "GET", body?: unknown, auth = admin) {
    const router = createRouter();
    const dependencies = { db: api, objectStore: storage, getCurrentAuthContext: () => auth };
    registerSharedDtsiRoutes(router, dependencies);
    registerParameterFileRoutes(router, { ...dependencies, refusalAuditSink: createTrustedRefusalAuditSink(db) });
    return requestJson<T>(createHttpServer(router), url, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  }

  async function publish(name: string, source: string | { sourceName: string; content: string }[], dependencies: Pin[] = [], auth = admin): Promise<Pin> {
    const draft = await call<{ item: { resourceId: string } }>("/api/v2/shared-dtsi", "POST", {
      name, ...(typeof source === "string" ? { sourceName: name, content: source } : { members: source }),
      dependencies, changeDescription: "Verify the initial project configuration"
    }, auth);
    expect(draft.status, draft.bodyText).toBe(201);
    const resourceId = draft.body.item.resourceId;
    const preview = await call<{ item: { id: string } }>(`/api/v2/shared-dtsi/${resourceId}/publication-preview`, "POST", { expectedRevision: 1 }, auth);
    expect(preview.status, preview.bodyText).toBe(201);
    const version = await call<{ item: { id: string } }>(`/api/v2/shared-dtsi/${resourceId}/publications`, "POST", {
      previewId: preview.body.item.id, idempotencyKey: resourceId
    }, auth);
    expect(version.status, version.bodyText).toBe(201);
    return { resourceId, versionId: version.body.item.id, mountPath: "" };
  }

  beforeAll(async () => {
    lane = await createEphemeralTestDatabase("initial-pins");
    db = createPostgresDatabase(lane.url);
    directory = await mkdtemp(join(tmpdir(), "wiseeff-initial-pins-"));
    storage = createLocalObjectStore(directory);
    for (const actor of [admin, foreign, guest]) {
      await db.query("insert into organizations(id,name) values ($1,$1) on conflict do nothing", [actor.organization.id]);
      await db.query("insert into users(id,organization_id,name,title,is_active) values ($1,$2,$1,'Test',true)", [actor.user.id, actor.organization.id]);
      await db.query("insert into user_role_bindings(id,user_id,organization_id,role_id) values ($1,$1,$2,$3)",
        [actor.user.id, actor.organization.id, actor === guest ? "guest" : "admin"]);
    }
    await installDriverSourceFixture(db, admin, { subjectId: "csub_acme_power", compatible: "acme,power", businessName: "Initial pin",
      driverName: "Initial charger", idempotencyKey: "initial-pins-driver", reason: "Verify effective shared source values" });
    api = createPostgresDatabase((await provisionPublicationRuntimeLogins(lane.url, { mode: "lab", runToken })).apiUrl);
    power = { ...await publish("power.dtsi", '/ { charger: charger { compatible = "acme,power"; iin_max = <36>; }; };'), mountPath: "vendor" };
    fleet = await publish("fleet.dtsi", '/include/ "vendor/power.dtsi"\n/ { fleet { generation = <1>; }; };', [power]);
    sibling = await publish("sibling.dtsi", '&charger { spare = <2>; };', [power]);
  }, 120_000);

  afterAll(async () => {
    await api?.close();
    if (lane) await dropLabRuntimeLogins(lane.url, runToken);
    await db?.close();
    await lane?.drop();
    if (directory) await rm(directory, { recursive: true, force: true });
  }, 120_000);

  async function fixture(projectId: string, source: string) {
    await db.query("insert into projects(id,organization_id,name,code,status) values ($1,$2,$1,$1,'initialized')", [projectId, organizationId]);
    const configSet = await createConfigSet(db, admin, { projectId, name: "default" });
    const file = await uploadProjectParameterFile(db, storage, admin, { projectId, fileName: "overlay.dts", bytes: Buffer.from(source) });
    await addConfigSetFile(db, admin, { configSetId: configSet.id, fileId: file.file.id, role: "overlay", sortOrder: 0 });
    const url = `/api/v1/projects/${projectId}/config-sets/${configSet.id}`;
    const pins = `${url}/initial-configuration/shared-pins`;
    const empty = await call<PinState>(pins);
    expect(empty.status, empty.bodyText).toBe(200);
    expect(empty.body.item.pins).toEqual([]);
    const root = { fileId: file.file.id, role: "base", sortOrder: 0, setAsRoot: true, initializeRoot: true };
    return {
      projectId, configSetId: configSet.id, url, pins, fileId: root.fileId, versionId: file.version.id, empty: empty.body.item,
      stage: (expectedDigest: string, selected: Pin[], auth = admin) =>
        call<PinState>(pins, "PUT", { expectedDigest, pins: selected, reason: "Prepare shared board sources" }, auth),
      preview: () => call<{ item: MemberAdditionPreview }>(`${url}/member-addition/preview`, "POST", root),
      apply: (proofToken: string, clientMutationId: string) => call<Applied>(`${url}/member-addition/apply`, "POST", {
        ...root, proofToken, clientMutationId, reason: "Confirm the project entry and reviewed library versions"
      })
    };
  }

  async function references(configSetId: string) {
    return (await db.query<{ resourceId: string; versionId: string; direct: boolean }>(`select resource_id as "resourceId",
      revision_id as "versionId", is_direct as direct from project_shared_dtsi_references where config_set_id=$1 order by resource_id`, [configSetId])).rows;
  }

  describe("a project closure larger than one shared upload", () => {
    const sourceComment = `/*${"x".repeat(129 * 1024)}*/\n`;
    const members = (group: string, count: number) => Array.from({length:count}, (_, index) => ({
      sourceName:`${group}/part-${index}.dtsi`,
      content:`${sourceComment}/ { ${group}-${index} { status = "okay"; }; };\n`,
    }));
    const leftMembers = members("left", 64), rightMembers = members("right", 65);
    let left: Pin, right: Pin;

    beforeAll(async () => {
      expect([...leftMembers, ...rightMembers].reduce((sum, member) => sum + Buffer.byteLength(member.content), 0))
        .toBeGreaterThan(16 * 1024 * 1024);
      left = await publish("Left component revisions", leftMembers, [power]);
      right = await publish("Right component revisions", rightMembers, [power]);
    }, 120_000);

    it.each(["initial", "canonical"] as const)("composes both published components through %s selection and exports each source once", async selection => {
      const project = await fixture(`large-shared-${selection}`, board);
      const directPins = selection === "initial" ? [left, right] : [left];
      const staged = await project.stage(project.empty.digest, directPins);
      expect(staged.status, staged.bodyText).toBe(200);
      expect((await call<PinState>(project.pins)).body.item).toEqual(staged.body.item);
      const preview = await project.preview();
      expect(preview.status, preview.bodyText).toBe(200);
      const expectedMembers = ["overlay.dts", "vendor/power.dtsi", ...leftMembers.map(m => m.sourceName), ...rightMembers.map(m => m.sourceName)].sort();
      if (selection === "initial") expect(preview.body.item.members.map(m => m.sourceName).sort()).toEqual(expectedMembers);
      const first = await project.apply(preview.body.item.proofToken, `large-${selection}-root`);
      expect(first.status, first.bodyText).toBe(200);

      if (selection === "canonical") {
        const endpoint = `${project.url}/member-addition`;
        const addition = { sharedReference:right, role:"misc", sortOrder:1 };
        const second = await call<{item: MemberAdditionPreview}>(`${endpoint}/preview`, "POST", addition);
        expect(second.status, second.bodyText).toBe(200);
        expect(second.body.item.members.map(m => m.sourceName).sort()).toEqual(expectedMembers);
        const applied = await call<Applied>(`${endpoint}/apply`, "POST", {
          ...addition, proofToken:second.body.item.proofToken, clientMutationId:"large-reference-addition", reason:"Add the second published component",
        });
        expect(applied.status, applied.bodyText).toBe(200);
      }

      const refs = await references(project.configSetId);
      expect(refs).toHaveLength(3);
      for (const pin of [power, left, right]) expect(refs).toContainEqual({
        resourceId:pin.resourceId, versionId:pin.versionId, direct:pin !== power,
      });
      const files = await call<{items:{fileName:string}[]}>(`${project.url}/files`);
      expect(files.status, files.bodyText).toBe(200);
      expect(files.body.items.map(file => file.fileName).sort()).toEqual(expectedMembers);
      const exported = await call<{files:{name:string; content:string}[]}>(`${project.url}/export`);
      expect(exported.status, exported.bodyText).toBe(200);
      expect(exported.body.files.map(file => file.name).sort()).toEqual(expectedMembers);
      const originals = new Map(exported.body.files.map(file => [file.name, file.content]));
      for (const member of [...leftMembers, ...rightMembers]) expect(originals.get(member.sourceName)).toBe(member.content);
      const values = await listCatalogBindingRowsForProject(api, admin, { projectId:project.projectId });
      expect(values.map(value => value.rawValue)).toEqual(["<43>"]);
    }, 120_000);
  });

  it("keeps a source correction and exact pins staged, then promotes the explicitly included original private file", async () => {
    const project = await fixture("initial-pins-explicit", withInclude.replace("<43>", "<40>"));
    const edited = await call<{ item: { fileId: string; fileVersionId: string } }>(`${project.url}/initial-configuration/source`, "POST", {
      fileId: project.fileId, expectedVersionId: project.versionId, sourceText: withInclude,
      reason: "Correct board current before the shared dependency is available", clientMutationId: "correct-initial-board"
    });
    expect(edited.status, edited.bodyText).toBe(200);
    expect(edited.body.item.fileId).toBe(project.fileId);
    expect(edited.body.item.fileVersionId).not.toBe(project.versionId);
    const missing = await project.preview();
    expect(missing.status, missing.bodyText).toBe(400);
    expect(missing.body).toMatchObject({ error: { details: { diagnostics: expect.arrayContaining([
      expect.objectContaining({ code: "include-missing", sourceName: "overlay.dts", message: expect.stringContaining("找不到引用文件（fleet.dtsi）") })
    ]) } } });
    const staged = await project.stage(project.empty.digest, [fleet]);
    expect(staged.status, staged.bodyText).toBe(200);
    expect(staged.body.item.pins).toEqual([fleet]);
    await expect(db.query(`insert into public.dts_config_revisions
      (id, organization_id, project_id, config_set_id, revision_number, status)
      values ('unreviewed-first-revision', $1, $2, $3, 1, 'resolved')`,
      [organizationId, project.projectId, project.configSetId])).rejects.toMatchObject({
      code: "23514", message: "Pending initial shared DTSI pins require the reviewed first-root operation"
    });
    expect((await call<PinState>(project.pins)).body.item).toEqual(staged.body.item);
    const preview = await project.preview();
    expect(preview.status, preview.bodyText).toBe(200);
    expect(preview.body.item.members.map(member => member.sourceName).sort()).toEqual(["fleet.dtsi", "overlay.dts", "vendor/power.dtsi"]);
    expect(await references(project.configSetId)).toEqual([]);
    expect((await db.query("select id from dts_config_revisions where config_set_id=$1", [project.configSetId])).rows).toEqual([]);
    await db.query(`create function reject_initial_pin_audit() returns trigger language plpgsql as $$begin
      if new.metadata->>'operation'='initialize_root' then raise exception 'Simulated audit failure'; end if; return new; end$$;
      create trigger reject_initial_pin_audit before insert on audit_events for each row execute function reject_initial_pin_audit()`);
    try {
      const failed = await project.apply(preview.body.item.proofToken, "feature-initial-pins-explicit");
      expect(failed.status, failed.bodyText).toBe(500);
    } finally {
      await db.query("drop trigger reject_initial_pin_audit on audit_events; drop function reject_initial_pin_audit()");
    }
    expect((await call<PinState>(project.pins)).body.item).toEqual(staged.body.item);
    expect(await references(project.configSetId)).toEqual([]);
    expect((await db.query("select id,current_version_id from project_parameter_files where config_set_id=$1", [project.configSetId])).rows)
      .toEqual([{ id: project.fileId, current_version_id: edited.body.item.fileVersionId }]);
    const applied = await project.apply(preview.body.item.proofToken, "feature-initial-pins-explicit");
    expect(applied.status, applied.bodyText).toBe(200);
    expect(applied.body.item).toMatchObject({ fileId: project.fileId, fileVersionId: edited.body.item.fileVersionId });
    expect((await project.apply(preview.body.item.proofToken, "feature-initial-pins-explicit")).body).toEqual(applied.body);
    expect((await db.query("select revision_number,status,entry_file from dts_config_revisions where config_set_id=$1", [project.configSetId])).rows)
      .toEqual([{ revision_number: 1, status: "resolved", entry_file: "overlay.dts" }]);
    expect(await references(project.configSetId)).toEqual(expect.arrayContaining([
      { resourceId: fleet.resourceId, versionId: fleet.versionId, direct: true }, { resourceId: power.resourceId, versionId: power.versionId, direct: false }
    ]));
    const exported = await call<{ files: { name: string; content: string }[] }>(`${project.url}/export`);
    expect(exported.status, exported.bodyText).toBe(200);
    expect(exported.body.files).toContainEqual(expect.objectContaining({ name: "overlay.dts", content: withInclude }));
    const values = await listCatalogBindingRowsForProject(api, admin, { projectId: project.projectId });
    expect(values.map(value => value.rawValue)).toEqual(["<43>"]);
  }, 120_000);

  it.each([["implicit", board], ["partial", withInclude]])("resolves labels with %s project includes and materializes an overlapping dependency once", async (kind, source) => {
    const project = await fixture(`initial-pins-label-${kind}`, source);
    const first = await project.stage(project.empty.digest, [fleet]);
    expect(first.status, first.bodyText).toBe(200);
    const original = await project.preview();
    expect(original.status, original.bodyText).toBe(200);
    const second = await project.stage(first.body.item.digest, [fleet, sibling]);
    expect(second.status, second.bodyText).toBe(200);
    const stale = await project.apply(original.body.item.proofToken, "stale-pin-proof");
    expect(stale.status, stale.bodyText).toBe(409);
    expect(await references(project.configSetId)).toEqual([]);
    const preview = await project.preview();
    expect(preview.status, preview.bodyText).toBe(200);
    expect(preview.body.item.members.map(member => member.sourceName).sort()).toEqual(["fleet.dtsi", "overlay.dts", "sibling.dtsi", "vendor/power.dtsi"]);
    const applied = await project.apply(preview.body.item.proofToken, "promote-overlapping-pins");
    expect(applied.status, applied.bodyText).toBe(200);
    expect(applied.body.item.fileId).toBe(project.fileId);
    const refs = await references(project.configSetId);
    expect(refs).toHaveLength(3);
    expect(refs.find(ref => ref.resourceId === power.resourceId)).toEqual({ resourceId: power.resourceId, versionId: power.versionId, direct: false });
    const values = await listCatalogBindingRowsForProject(api, admin, { projectId: project.projectId });
    expect(values.map(value => value.rawValue)).toEqual(["<43>"]);
    const late = await project.stage(second.body.item.digest, []);
    expect(late.status, late.bodyText).toBe(409);
    expect(late.body).toMatchObject({ error: { details: { reason: "initial-configuration-already-initialized" } } });
  }, 120_000);

  it("scopes the draft to the project and rejects foreign resources, unauthorized writers and concurrent stale edits", async () => {
    const project = await fixture("initial-pins-guard", board);
    const secret = await publish("other-org-private.dtsi", '/ { private {}; };', [], foreign);
    const otherOrg = await project.stage(project.empty.digest, [secret]);
    expect(otherOrg.status, otherOrg.bodyText).toBe(404);
    expect(otherOrg.bodyText).not.toContain("other-org-private.dtsi");
    const denied = await project.stage(project.empty.digest, [fleet], guest);
    expect(denied.status, denied.bodyText).toBe(403);
    const otherConfig = await fixture("initial-pins-sibling", board);
    const misplaced = await call<PinState>(project.pins.replace(project.projectId, otherConfig.projectId));
    expect(misplaced.status, misplaced.bodyText).toBe(404);
    const updates = await Promise.all([project.stage(project.empty.digest, [fleet]), project.stage(project.empty.digest, [sibling])]);
    expect(updates.map(update => update.status).sort(), updates.map(update => update.bodyText).join("\n")).toEqual([200, 409]);
    expect(updates.find(update => update.status === 409)?.body).toMatchObject({ error: { details: { reason: "initial-shared-pins-stale" } } });
    expect((await call<PinState>(project.pins)).body.item).toEqual(updates.find(update => update.status === 200)!.body.item);
    expect((await call<PinState>(otherConfig.pins)).body.item).toEqual(otherConfig.empty);
    expect(await references(project.configSetId)).toEqual([]);
  }, 120_000);
});
