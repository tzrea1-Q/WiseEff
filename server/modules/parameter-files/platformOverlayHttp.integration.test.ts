import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { TopologyTree } from "../../../src/domain/parameter-topology/types";
import { createWiseEffServer } from "../../app";
import { createPostgresDatabase } from "../../shared/database/client";
import { requestJson } from "../../test/testClient";
import { makeTestAuthContext } from "../../testing/authContext";
import { installDriverSourceFixture } from "../../testing/parameterCatalog/driverSource";
import { createEphemeralTestDatabase } from "../../testing/testDatabase";
import { loadDtsPlatformMounts } from "../parameter-topology/platformComposition";
import { createTrustedRefusalAuditSink } from "../audit/trustedRefusalSink";
import type { DtsPlatformDraft, DtsPlatformDraftRef, DtsPlatformSummary } from "../contracts/dtoSchemas/dtsPlatformVersions";
import { dropLabRuntimeLogins, provisionPublicationRuntimeLogins } from "../catalog-publication/runtime/provisionRuntimeLogins";
import type { ReloadCandidateDto, ReloadRunDto } from "../dts-reload/types";
import { createLocalObjectStore } from "../logs/objectStore";
import type { ExportConfigSetResult } from "./exportService";
import { addConfigSetFile, createConfigSet } from "./configSetService";
import { uploadProjectParameterFile } from "./service";
import type { SourceRevisionRequestDto } from "./sourceRevisionRoutes";
import type { SourceRevisionPreview } from "./sourceRevisionService";

const org = "platform-overlay-org";
const projectId = "platform-overlay-board";
const home = makeTestAuthContext({ organizationId:org, userId:"platform-product-admin", roles:[{roleId:"admin", projectId:null}] });
const registry = "/api/v2/dts-platform-versions";
const platforms = "/api/v2/dts-platforms";
const drafts = `${platforms}/draft`;
const draftRef = ({id,revision}: DtsPlatformDraft): DtsPlatformDraftRef => ({id,revision});
const board = '/dts-v1/;\n/plugin/;\n&rootparam { board_id = <24501>; iin_max = <42>; };\n';
const configSource = [
  "/dts-v1/;",
  '/include/ "./common/power.dtsi"',
  '/include/ "nanchang_gpio.dtsi"',
  '/include/ "nanchang_vdec.dtsi"',
  '/include/ "bus.dtsi"',
  '/include/ "nanchang/bus.dtsi"',
  '/ { model = "CMM"; compatible = "test,cmm"; };',
  "",
].join("\n");
type Pin = { resourceId:string; versionId:string; mountPath:string };
type Version = { id:string; version:number; name:string };
type Preview = {
  proofToken:string; entryFile:string; overlayOrder:string[];
  platformBaseline:{versionId:string; configFileId:string; overlayFileId:string};
};

describe("platform baselines and product overlays through the project workbench", () => {
  const guest = "platform-overlay-guest", foreign = "foreign-platform-owner", publisher = "platform-revoked-publisher";
  const runToken = `platform_anchors_${process.pid}`;
  let lane: Awaited<ReturnType<typeof createEphemeralTestDatabase>>;
  let db: ReturnType<typeof createPostgresDatabase>, api: ReturnType<typeof createPostgresDatabase>;
  let store: ReturnType<typeof createLocalObjectStore>, directory: string;
  let pins: Pin[];

  function call<T>(path: string, method = "GET", body?: unknown, userId = home.user.id) {
    const server = createWiseEffServer({db:api, objectStore:store, dtsReloadRefusalAuditSink:createTrustedRefusalAuditSink(db)});
    return requestJson<T>(server, path, {
      method, headers:{"x-wiseeff-user":userId}, ...(body === undefined ? {} : {body:JSON.stringify(body)}),
    });
  }

  async function publish(name: string, members: {sourceName:string; content:string}[], mountPath: string): Promise<Pin> {
    const created = await call<{item:{resourceId:string}}>("/api/v2/shared-dtsi", "POST", {name, members, changeDescription:name});
    expect(created.status, created.bodyText).toBe(201);
    const resourceId = created.body.item.resourceId;
    const preview = await call<{item:{id:string}}>(`/api/v2/shared-dtsi/${resourceId}/publication-preview`, "POST", {expectedRevision:1});
    expect(preview.status, preview.bodyText).toBe(201);
    const version = await call<{item:{id:string}}>(`/api/v2/shared-dtsi/${resourceId}/publications`, "POST", {
      previewId:preview.body.item.id, idempotencyKey:resourceId,
    });
    expect(version.status, version.bodyText).toBe(201);
    return {resourceId, versionId:version.body.item.id, mountPath};
  }

  beforeAll(async () => {
    lane = await createEphemeralTestDatabase("platform-overlay-http");
    db = createPostgresDatabase(lane.url);
    directory = await mkdtemp(join(tmpdir(), "wiseeff-overlay-http-"));
    store = createLocalObjectStore(directory);
    for (const [userId, organization, role] of [
      [home.user.id, org, "admin"], [guest, org, "guest"], [publisher, org, "admin"], [foreign, "other-platform-org", "admin"],
    ]) {
      await db.query("insert into organizations(id,name) values ($1,$1) on conflict do nothing", [organization]);
      await db.query("insert into users(id,organization_id,name,title,is_active) values ($1,$2,$1,'Test',true)", [userId, organization]);
      await db.query("insert into user_role_bindings(id,user_id,organization_id,role_id) values ($1,$1,$2,$3)", [userId, organization, role]);
    }
    await db.query("insert into projects(id,organization_id,name,code,status) values ($1,$2,$1,$1,'initialized')", [projectId, org]);
    await installDriverSourceFixture(db, home, {subjectId:"csub_acme_power", compatible:"acme,power",
      businessName:"Board power", driverName:"Charging", idempotencyKey:"platform-anchors-driver", reason:"Verify the product board override"});
    api = createPostgresDatabase((await provisionPublicationRuntimeLogins(lane.url, {mode:"lab", runToken})).apiUrl);
    pins = [
      await publish("common", [
        {sourceName:"common/power.dtsi", content:'/ { soc { rootparam: system-parameters { compatible = "acme,power"; iin_max = <36>; }; i2c6: i2c@6000 {}; }; };'},
        {sourceName:"common/bus.dtsi", content:'/ { common-bus {}; };'},
        {sourceName:"common/nanchang_vdec.dtsi", content:'/ { common-decoder {}; };'},
      ], ""),
      await publish("nanchang", [
        {sourceName:"bus.dtsi", content:'/ { platform-bus {}; };'},
        {sourceName:"nanchang/power.dtsi", content:'/ { soc { rootparam: other-board {}; i2c6: i2c@7000 {}; }; };'},
        {sourceName:"nanchang/unused.dtsi", content:'&only_on_another_product { enabled; };'},
        {sourceName:"nanchang/nanchang_gpio.dtsi", content:'/ { platform-gpio {}; };'},
        {sourceName:"nanchang/nanchang_vdec.dtsi", content:'/ { video-decoder {}; };'},
        {sourceName:"nanchang/bus.dtsi", content:'/ { directory-bus {}; };'},
      ], ""),
    ];
  }, 120_000);

  afterAll(async () => {
    await api?.close();
    if (lane) await dropLabRuntimeLogins(lane.url, runToken);
    await db?.close();
    await lane?.drop();
    if (directory) await rm(directory, {recursive:true, force:true});
  }, 120_000);

  it("publishes only authorized platform sources and gives concurrent versions distinct identities", async () => {
    const input = {name:"Platform publication concurrency", configSource, pins};
    const denied = await call(registry, "POST", input, guest);
    expect(denied.status, denied.bodyText).toBe(403);
    const foreignPublish = await call(registry, "POST", input, foreign);
    expect([403, 404]).toContain(foreignPublish.status);
    const writes = await Promise.all(["first", "second"].map(note =>
      call<{item:Version}>(registry, "POST", {...input, configSource:configSource + `// ${note}\n`})));
    for (const result of writes) expect(result.status, result.bodyText).toBe(201);
    expect(writes[0].body.item.id).not.toBe(writes[1].body.item.id);
    expect(writes.map(result => result.body.item.version).sort()).toEqual([1, 2]);
    const other = await call<{items:Version[]}>(registry, "GET", undefined, foreign);
    expect(other.status, other.bodyText).toBe(200);
    expect(other.body.items.some(version => version.name === input.name)).toBe(false);
    const versionPath = `${registry}/${writes[0].body.item.id}`;
    const foreignRead = await call(versionPath, "GET", undefined, foreign);
    expect(foreignRead.status, foreignRead.bodyText).toBe(404);
    expect(foreignRead.bodyText).not.toContain("common/power.dtsi");
    const owned = await call<{item:{configSource:string; pins:Pin[]}}>(versionPath);
    expect(owned.status, owned.bodyText).toBe(200);
    expect(owned.body.item).toMatchObject({configSource:configSource + "// first\n", pins});
  }, 120_000);

  it("publishes and binds two 512-file packages with six private includes and reopens the 1032-member revision", async () => {
    const members = (first: string) => Array.from({length:512}, (_, i) => ({
      sourceName:`part-${i}.dtsi`, content:i === 0 ? first : "/ {};",
    }));
    const shared = await publish("Capacity common", members("/ { board: device {}; };"), "common");
    const chip = await publish("Capacity nanchang", members("&board { platform-property; };"), "nanchang");
    const baseline = await call<{item:Version}>(registry, "POST", {name:"Capacity baseline", pins:[shared, chip],
      configSource:'/dts-v1/;\n/include/ "common/part-0.dtsi"\n/include/ "nanchang/part-0.dtsi"\n/ { compatible="test,capacity"; };'});
    expect(baseline.status, baseline.bodyText).toBe(201);
    const set = await createConfigSet(db, home, {projectId, name:"1032-source board"});
    const names = Array.from({length:6}, (_, i) => `private-${i}.dtsi`);
    for (const [i, name] of names.entries()) {
      const file = await uploadProjectParameterFile(db, store, home, {projectId, fileName:name, bytes:Buffer.from(`&board { input-${i}; };`)});
      await addConfigSetFile(db, home, {configSetId:set.id, fileId:file.file.id, role:"misc", sortOrder:i + 1});
    }
    const source = ['/dts-v1/;', '/plugin/;', ...names.map(name => `/include/ "${name}"`), '&board { board-id=<1>; };'].join("\n");
    const overlay = await uploadProjectParameterFile(db, store, home, {projectId, fileName:"capacity-overlay.dts", bytes:Buffer.from(source)});
    await addConfigSetFile(db, home, {configSetId:set.id, fileId:overlay.file.id, role:"overlay", sortOrder:0});
    const base = `/api/v1/projects/${projectId}/config-sets/${set.id}/member-addition`;
    const input = {fileId:overlay.file.id, role:"overlay", sortOrder:0, platformBaselineVersionId:baseline.body.item.id};
    const preview = await call<{item:Preview & {members:unknown[]}}>(`${base}/preview`, "POST", input);
    expect(preview.status, preview.bodyText).toBe(200);
    expect(preview.body.item.members).toHaveLength(1032);
    const applied = await call<{item:{configRevisionId:string}}>(`${base}/apply`, "POST", {
      ...input, proofToken:preview.body.item.proofToken, reason:"Freeze all platform and board sources", clientMutationId:randomUUID(),
    });
    expect(applied.status, applied.bodyText).toBe(200);
    const revision = applied.body.item.configRevisionId;
    const history = await call<{item:TopologyTree}>(`/api/v2/projects/${projectId}/config-sets/${set.id}/revisions/${revision}/topology`);
    expect(history.status, history.bodyText).toBe(200);
    const tree: TopologyTree = history.body.item;
    if (tree.view !== "effective") throw new Error("Expected the frozen effective board topology");
    expect(tree.nodes.map(node => node.locator)).toContain("/device");
    const manifest = await db.query("select source_name from dts_config_revision_members where config_revision_id=$1", [revision]);
    expect(manifest.rows).toHaveLength(1032);
    expect(manifest.rows).toEqual(expect.arrayContaining(names.map(source_name => ({source_name}))));
  }, 180_000);

  it("checks reachable include origins, distinct flat package priorities, and declared project inputs", async () => {
    const shared = await publish("compat-common", [
      {sourceName:"pin.dtsi",content:"/ { common_pin; };"},
      {sourceName:"dpu_mediadfx.dtsi",content:"/ { diagnostic_display; };"},
    ], "");
    const chip = await publish("compat-chip", [{sourceName:"pin.dtsi",content:"/ { chip_pin; };"}], "");
    const input = {name:"Checked platform", pins:[shared,chip],
      configSource:'/dts-v1/;\n/include/ "pin.dtsi"\n/include/ "dpu_mediadfx.dtsi"\n/include/ "board/required.dtsi"\n'};
    const inspect = async (body: typeof input & {projectProvidedPaths?:string[]}) =>
      call<{item: import("../contracts/dtoSchemas/dtsPlatformVersions").DtsPlatformCheck}>(platforms+"/preview","POST",body);
    const missing = await inspect(input);
    expect(missing.status, missing.bodyText).toBe(200);
    expect(missing.body.item.diagnostics).toEqual([expect.objectContaining({sourceName:"config.dts",line:4})]);
    const blocked = await call(registry, "POST",input);
    expect(blocked.status,blocked.bodyText).toBe(400);
    const ready = {...input,projectProvidedPaths:["board/required.dtsi"]};
    const checked = await inspect(ready);
    expect(checked.body.item).toMatchObject({complete:false,diagnostics:[],sources:[
      {line:2,requestedPath:"pin.dtsi",provider:{versionId:chip.versionId}},
      {line:3,requestedPath:"dpu_mediadfx.dtsi",provider:{versionId:shared.versionId}},
      {line:4,requestedPath:"board/required.dtsi",byProject:true},
    ]});
    const published = await call<{item:Version}>(registry,"POST",ready);
    expect(published.status,published.bodyText).toBe(201);
    const saved = await call<{item:DtsPlatformDraft}>(drafts,"PUT",{...input,expectedDraft:null,expectedBaseVersionId:published.body.item.id});
    expect(saved.body.item.projectProvidedPaths).toEqual(ready.projectProvidedPaths);
    const kept = await call<{item:DtsPlatformDraft}>(drafts,"PUT",{...input,expectedDraft:draftRef(saved.body.item),expectedBaseVersionId:published.body.item.id});
    expect(kept.body.item.projectProvidedPaths).toEqual(ready.projectProvidedPaths);
    const cleared = await call<{item:DtsPlatformDraft}>(drafts,"PUT",{...input,expectedDraft:draftRef(kept.body.item),
      expectedBaseVersionId:published.body.item.id,projectProvidedPaths:[]});
    expect(cleared.body.item.projectProvidedPaths).toEqual([]);
    expect((await call(platforms+"/preview","POST",ready,foreign)).status).toBe(404);
  });

  it("rechecks permission after waiting to publish a platform version", async () => {
    const name = "Queued publication";
    let pending!: ReturnType<typeof call>;
    await db.transaction(async tx => {
      // Role changes take the account row first, as in the user-management writer.
      await tx.query("select id from public.users where id=$1 and organization_id=$2 for update", [publisher, org]);
      pending = call(registry, "POST", {name, configSource, pins}, publisher);
      await vi.waitFor(async () => {
        const waiting = await tx.query("select 1 from pg_stat_activity where pg_backend_pid() = any(pg_blocking_pids(pid))");
        expect(waiting.rows).toHaveLength(1);
      }, {timeout:8000});
      await tx.query("update user_role_bindings set role_id='guest' where id=$1", [publisher]);
    });
    const result = await pending;
    expect(result.status, result.bodyText).toBe(403);
    expect((await db.query("select id from public.dts_platform_versions where organization_id=$1 and name=$2", [org, name])).rows).toEqual([]);
  }, 30_000);

  it("lists named platforms, draft-only platforms and immutable history within the operating organization", async () => {
    const name = "List_% / 南昌", other = `${name} 2`, query = new URLSearchParams({q:"list_%"});
    const first = await call<{item:Version}>(registry,"POST",{name,pins,configSource});
    const latest = await call<{item:Version}>(registry,"POST",{name,pins,configSource:configSource+"// latest"});
    expect([first.status,latest.status]).toEqual([201,201]);
    const input = {name:other,pins,configSource,expectedBaseVersionId:null,expectedDraft:null};
    const lookup = `${drafts}?${new URLSearchParams({name:other})}`;
    expect((await call(lookup)).body).toEqual({item:null});
    expect((await call(drafts,"PUT",{...input,expectedDraft:undefined})).status).toBe(400);
    expect((await call(drafts,"PUT",input,guest)).status).toBe(403);
    expect((await call(drafts,"PUT",input,foreign)).status).toBe(404);
    const created = await call<{item:DtsPlatformDraft}>(drafts,"PUT",input);
    expect(created.status,created.bodyText).toBe(200);
    const ref = draftRef(created.body.item);
    expect((await call(lookup,"GET",undefined,guest)).body).toEqual(created.body);
    expect((await call(lookup,"GET",undefined,foreign)).body).toEqual({item:null});
    expect((await call(drafts,"DELETE",ref,guest)).status).toBe(403);
    expect((await call(`${drafts}/publications`,"POST",ref,guest)).status).toBe(403);
    expect((await call(drafts,"DELETE",ref,foreign)).status).toBe(409);
    expect((await call(`${drafts}/publications`,"POST",ref,foreign)).status).toBe(409);

    const catalog = (offset:number, userId?:string) => call<{items:DtsPlatformSummary[];total:number}>(
      `${platforms}?${query}&limit=1&offset=${offset}`,"GET",undefined,userId);
    const head = await catalog(0,guest), tail = await catalog(1);
    expect(head.status,head.bodyText).toBe(200);
    expect(head.body).toMatchObject({total:2,items:[{name:other,currentVersion:null,draftRevision:1}]});
    expect(tail.body).toMatchObject({total:2,items:[{name,currentVersion:{id:latest.body.item.id},draftRevision:null}]});
    expect((await catalog(2)).body).toEqual({total:2,items:[]});
    expect((await catalog(0,foreign)).body).toEqual({total:0,items:[]});
    const history = `${registry}?${new URLSearchParams({name})}&limit=1`;
    expect((await call(history,"GET",undefined,guest)).body).toMatchObject({total:2,items:[{id:latest.body.item.id}]});
    expect((await call(`${history}&offset=1`)).body).toMatchObject({total:2,items:[{id:first.body.item.id}]});
    expect((await call(`${history}&offset=2`)).body).toEqual({total:2,items:[]});
    const discarded = await call(drafts,"DELETE",ref);
    expect(discarded.status,discarded.bodyText).toBe(200);
    expect((await call(lookup)).body).toEqual({item:null});
    expect((await catalog(0)).body).toMatchObject({total:1,items:[{name}]});
    const replacement = await call<{item:DtsPlatformDraft}>(drafts,"PUT",input);
    expect(replacement.body.item.id).not.toBe(ref.id);
    expect((await call(drafts,"DELETE",ref)).status).toBe(409);
    expect((await call(drafts,"PUT",{...input,expectedDraft:ref})).status).toBe(409);
    expect((await call(lookup)).body).toEqual(replacement.body);
  });

  it("keeps concurrent draft changes and direct workbench publications from overwriting each other", async () => {
    const name = "Independent nanchang baseline";
    const input = {name,configSource,pins,buildInputs:{includeSearchPaths:["nanchang"],defines:{BOARD:"24501"}},
      expectedDraft:null,expectedBaseVersionId:null};
    const saves = await Promise.all([1,2].map(() => call<{item:DtsPlatformDraft}>(drafts,"PUT",input)));
    expect(saves.map(response=>response.status).sort()).toEqual([200,409]);
    const first = saves.find(response=>response.status===200)!.body.item;
    expect(first).toMatchObject({revision:1,name,configSource,pins,buildInputs:input.buildInputs,baseVersionId:null});
    const current = await call<{item:DtsPlatformDraft}>(drafts,"PUT",{...input,expectedDraft:draftRef(first),configSource:configSource+"// local"});
    expect(current.status,current.bodyText).toBe(200);
    const ref = draftRef(current.body.item);
    expect(ref).toEqual({id:first.id,revision:2});
    expect((await call(`${drafts}/publications`,"POST",draftRef(first))).status).toBe(409);

    const outside = await call<{item:Version}>(registry,"POST",{name,configSource:configSource+"// direct",pins});
    expect(outside.status,outside.bodyText).toBe(201);
    expect((await call(`${drafts}/publications`,"POST",ref)).body).toMatchObject({error:{code:"CONFLICT",details:{reason:"platform-base-changed"}}});
    expect((await call(drafts,"PUT",{...input,expectedDraft:ref})).status).toBe(409);
    const lookup = `${drafts}?${new URLSearchParams({name})}`;
    expect((await call(lookup)).body).toEqual(current.body);
    const rebased = await call<{item:DtsPlatformDraft}>(drafts,"PUT",{...input,configSource:current.body.item.configSource,
      expectedDraft:ref,expectedBaseVersionId:outside.body.item.id});
    expect(rebased.status,rebased.bodyText).toBe(200);
    const publish = () => call<{item:Version}>(`${drafts}/publications`,"POST",draftRef(rebased.body.item));
    const deliveries = await Promise.all([publish(),publish()]);
    expect(deliveries.map(response=>response.status).sort()).toEqual([200,201]);
    const version = deliveries[0].body.item;
    expect(deliveries[1].body.item).toEqual(version);
    expect(version).toMatchObject({version:2,configSource:current.body.item.configSource,pins,buildInputs:input.buildInputs});
    expect((await call(lookup)).body).toEqual({item:null});
    expect((await call(`${registry}?${new URLSearchParams({name})}`)).body).toMatchObject({total:2,items:[{id:version.id},{id:outside.body.item.id}]});
    await call(drafts,"PUT",{...input,expectedBaseVersionId:version.id});
    expect((await publish()).body.item).toEqual(version);
    expect((await call<{item:DtsPlatformDraft}>(lookup)).body.item.id).not.toBe(first.id);
    const receipts = (await db.query<{action:string}>(`select action from public.audit_events
      where organization_id=$1 and target_type='dts-platform-draft' and target_id=$2 order by created_at,id`,[org,first.id])).rows;
    expect(receipts.map(row=>row.action)).toEqual(["create","update","update","publish"]);
  });

  it("retains the draft if a pinned shared package is retired before publication", async () => {
    const name = "Retired package in a platform draft";
    const pin = await publish("Later retired platform dependency", [{sourceName:"device.dtsi",content:"/ { device {}; };"}], "devices");
    const input = {name,configSource,pins:[pin],expectedDraft:null,expectedBaseVersionId:null};
    const saved = await call<{item:DtsPlatformDraft}>(drafts,"PUT",input);
    expect(saved.status,saved.bodyText).toBe(200);
    const retired = await call(`/api/v2/shared-dtsi/${pin.resourceId}/lifecycle`,"POST",{
      state:"retired",expectedLifecycleRevision:1,idempotencyKey:"retire-platform-pin",
    });
    expect(retired.status,retired.bodyText).toBe(200);
    const result = await call(`${drafts}/publications`,"POST",draftRef(saved.body.item));
    expect(result.status,result.bodyText).toBe(409);
    expect(result.body).toMatchObject({error:{details:{reason:"shared-resource-retired"}}});
    const query = new URLSearchParams({name});
    expect((await call(`${drafts}?${query}`)).body).toEqual(saved.body);
    expect((await call(`${registry}?${query}`)).body).toEqual({items:[],total:0});
    const revised = await call(drafts,"PUT",{...input,pins:[],expectedDraft:draftRef(saved.body.item)});
    expect(revised.status,revised.bodyText).toBe(200);
  });

  it.each([
    {directories:false, roots:["active", "chip"]},
    {directories:true, roots:["active", "active/common", "chip"]},
  ])("retains the historical directory policy ($directories) when republishing the same pins and source", async ({directories, roots}) => {
    const id = randomUUID(), name = `Historical CMM ${directories ? "single directory" : "mounts"}`;
    const mountedPins = [{...pins[0]!, mountPath:"active"}, {...pins[1]!, mountPath:"chip"}];
    const mountedSource = configSource.replace('"./common/power.dtsi"', '"./active/common/power.dtsi"');
    await db.query(`insert into public.dts_platform_versions
      (id, organization_id, name, version, config_source, pins, build_inputs, created_by_user_id,
       use_package_directories, use_mixed_package_directories)
      values ($1,$2,$3,1,$4,$5,'{"includeSearchPaths":[],"defines":{}}',$6,$7,false)`,
      [id, org, name, mountedSource, JSON.stringify(mountedPins), home.user.id, directories]);
    const input = {name, configSource:mountedSource, pins: mountedPins};
    const published = await call<{item:Version}>(registry, "POST", input);
    expect(published.status, published.bodyText).toBe(201);
    expect(published.body.item.version).toBe(2);
    expect(await loadDtsPlatformMounts(api, org, published.body.item.id)).toMatchObject({
      members: {"nanchang_vdec.dtsi":"chip/nanchang/nanchang_vdec.dtsi", "bus.dtsi":"chip/bus.dtsi"},
    });
    const repeated = await call<{item:Version}>(registry, "POST", input);
    expect(repeated.body.item.id).toBe(published.body.item.id);
    expect(await loadDtsPlatformMounts(api, org, id)).toEqual(roots);
  });

  it("records both exact source checksums when a platform upgrade removes a bound property from a retained file", async () => {
    const set = await createConfigSet(db,home,{projectId,name:"Retained root deletion"});
    const base = `/api/v1/projects/${projectId}/config-sets/${set.id}/member-addition`;
    const source = '/dts-v1/; / { model="Tombstone"; compatible="test,platform"; rootparam: power { compatible="acme,power"; iin_max=<37>; }; };';
    const overlay = await uploadProjectParameterFile(db,store,home,{projectId,fileName:"retained-product.dts",
      bytes:Buffer.from('/dts-v1/; /plugin/; &rootparam { board_id=<5>; };')});
    await addConfigSetFile(db,home,{configSetId:set.id,fileId:overlay.file.id,role:"overlay",sortOrder:0});
    for (const configSource of [source,source.replace('iin_max=<37>;','')]) {
      const platform = await call<{item:Version}>(registry,"POST",{name:"Tombstone provenance",configSource,pins:[]});
      expect(platform.status,platform.bodyText).toBe(201);
      const input = {fileId:overlay.file.id,role:"overlay",sortOrder:0,platformBaselineVersionId:platform.body.item.id};
      const preview = await call<{item:Preview}>(`${base}/preview`,"POST",input);
      expect(preview.status,preview.bodyText).toBe(200);
      const apply = await call(`${base}/apply`,"POST",{...input,proofToken:preview.body.item.proofToken,
        clientMutationId:randomUUID(),reason:"Review the platform property deletion"});
      expect(apply.status,apply.bodyText).toBe(200);
    }
    const tombstone = await db.query<{before:string;after:string;valid:boolean}>(`select prior_version.checksum as before,
      next_version.checksum as after,parameter_catalog.valid_source_revision_absence_pin(pin.id) as valid
      from parameter_catalog.project_value_source_pins pin
      join public.dts_config_revisions revision on revision.id=pin.config_revision_id
      join public.project_parameter_file_versions prior_version on prior_version.id=pin.locator->>'baseFileVersionId' and prior_version.file_id=pin.file_id
      join public.project_parameter_file_versions next_version on next_version.id=pin.locator->>'fileVersionId' and next_version.file_id=pin.file_id
      where revision.config_set_id=$1 and revision.revision_number=2 and pin.value_state='deleted' and pin.locator->>'propertyName'='iin_max'
        and pin.delete_proof->>'beforeSourceDigest'=prior_version.checksum and pin.delete_proof->>'afterSourceDigest'=next_version.checksum`,[set.id]);
    expect(tombstone.rows).toHaveLength(1);
    expect(tombstone.rows[0].valid).toBe(true);
    expect(tombstone.rows[0].before).not.toBe(tombstone.rows[0].after);
  },120_000);

  it.each(["ordered", "empty"] as const)("replaces staged dependencies only on confirmed association with an %s platform pin list", async kind => {
    const set = await createConfigSet(db, home, { projectId, name: `legacy-pins-${kind}` });
    const file = await uploadProjectParameterFile(db, store, home, {
      projectId, fileName: `legacy-${kind}.dts`, bytes: Buffer.from("/dts-v1/; /plugin/; &board { board_id = <42>; };"),
    });
    await addConfigSetFile(db, home, { configSetId: set.id, fileId: file.file.id, role: "overlay", sortOrder: 0 });
    const targetPins = kind === "ordered" ? pins : [];
    const platform = await call<{item: Version}>(registry, "POST", {
      name: `legacy-pins-${kind}`, configSource: '/dts-v1/; / { board: board {}; };', pins: targetPins,
    });
    expect(platform.status, platform.bodyText).toBe(201);
    const prefix = `/api/v1/projects/${projectId}/config-sets/${set.id}`;
    const draftsPath = `${prefix}/initial-configuration/shared-pins`;
    type Draft = { item: { pins: Pin[]; digest: string } };
    const stage = (expectedDigest: string, selected: Pin[]) => call<Draft>(draftsPath, "PUT", {
      expectedDigest, pins: selected, reason: "Stage an independent root configuration",
    });
    const selected = { fileId: file.file.id, role: "overlay", sortOrder: 0, platformBaselineVersionId: platform.body.item.id };
    const preview = () => call<{item: Preview}>(`${prefix}/member-addition/preview`, "POST", selected);
    const apply = (proofToken: string) => call(`${prefix}/member-addition/apply`, "POST", {
      ...selected, proofToken, reason: "Use the reviewed platform dependencies", clientMutationId: randomUUID(),
    });
    const references = async () => (await db.query<Pin>(`select resource_id as "resourceId", revision_id as "versionId", mount_path as "mountPath"
      from public.project_shared_dtsi_references where config_set_id=$1 order by resource_id`, [set.id])).rows;
    const empty = await call<Draft>(draftsPath);
    expect(empty.status, empty.bodyText).toBe(200);
    const staged = await stage(empty.body.item.digest, [...pins].reverse());
    expect(staged.status, staged.bodyText).toBe(200);
    const first = await preview();
    expect(first.status, first.bodyText).toBe(200);
    expect(first.body.item).toMatchObject({
      platformBaseline: { replacedInitialPins: staged.body.item.pins },
      diagnostics: expect.arrayContaining([expect.objectContaining({ severity: "warning", code: "platform-replaces-initial-pins" })]),
    });
    expect((await call<Draft>(draftsPath)).body.item).toEqual(staged.body.item);
    expect(await references()).toEqual([]);

    const changed = await stage(staged.body.item.digest, staged.body.item.pins.map((pin, index) => ({ ...pin, mountPath: `legacy/${index}` })));
    expect(changed.status, changed.bodyText).toBe(200);
    const stale = await apply(first.body.item.proofToken);
    expect(stale.status, stale.bodyText).toBe(409);
    expect((await call<Draft>(draftsPath)).body.item).toEqual(changed.body.item);
    expect(await references()).toEqual([]);
    expect((await db.query("select id from public.dts_config_revisions where config_set_id=$1", [set.id])).rows).toEqual([]);
    const refreshed = await preview();
    expect(refreshed.status, refreshed.bodyText).toBe(200);
    expect(refreshed.body.item.platformBaseline).toMatchObject({ replacedInitialPins: changed.body.item.pins });
    const confirmed = await apply(refreshed.body.item.proofToken);
    expect(confirmed.status, confirmed.bodyText).toBe(200);
    expect(await references()).toEqual([...targetPins].sort((a, b) => a.resourceId.localeCompare(b.resourceId)));
    const revisions = await db.query("select platform_version_id, overlay_order from public.dts_config_revisions where config_set_id=$1", [set.id]);
    expect(revisions.rows).toEqual([{ platform_version_id: platform.body.item.id, overlay_order: [file.file.fileName] }]);
    expect((await db.query("select initial_shared_dtsi_pins as pins from public.dts_config_set where id=$1", [set.id])).rows).toEqual([{ pins: [] }]);
  }, 120_000);

  it("associates an existing standalone revision with a published platform and keeps its old root, shared pin and product history", async () => {
    const set = await createConfigSet(db, home, { projectId, name: "standalone-to-platform" });
    const prefix = `/api/v1/projects/${projectId}/config-sets/${set.id}`;
    const legacy = await publish("Standalone peripheral", [{ sourceName: "peripheral.dtsi", content: "/ { old-peripheral {}; };" }], "legacy");
    const root = await uploadProjectParameterFile(db, store, home, { projectId, fileName: "standalone-base.dts",
      bytes: Buffer.from('/dts-v1/;\n/include/ "legacy/peripheral.dtsi"\n/ { chassis: chassis { variant = "standalone"; }; };') });
    const product = await uploadProjectParameterFile(db, store, home, { projectId, fileName: "standalone-product.dts",
      bytes: Buffer.from('/dts-v1/; /plugin/; &chassis { product = "CMM"; };') });
    await addConfigSetFile(db, home, { configSetId: set.id, fileId: root.file.id, role: "base", sortOrder: 0 });
    await addConfigSetFile(db, home, { configSetId: set.id, fileId: product.file.id, role: "overlay", sortOrder: 1 });
    const draft = await call<{item: { digest: string }}>(`${prefix}/initial-configuration/shared-pins`);
    const staged = await call(`${prefix}/initial-configuration/shared-pins`, "PUT", {
      expectedDigest: draft.body.item.digest, pins: [legacy], reason: "Use the standalone peripheral",
    });
    expect(staged.status, staged.bodyText).toBe(200);
    const initial = { fileId: root.file.id, role: "base", sortOrder: 0, setAsRoot: true, initializeRoot: true };
    const standalone = await call<{item: Preview}>(`${prefix}/member-addition/preview`, "POST", initial);
    expect(standalone.status, standalone.bodyText).toBe(200);
    const apply = (input: typeof initial | { fileId: string; role: string; sortOrder: number; platformBaselineVersionId: string }, proofToken: string) =>
      call<{item: { configRevisionId: string }}>(`${prefix}/member-addition/apply`, "POST", {
        ...input, proofToken, reason: "Confirm the reviewed project configuration", clientMutationId: randomUUID(),
      });
    const established = await apply(initial, standalone.body.item.proofToken);
    expect(established.status, established.bodyText).toBe(200);
    const members = async (revision: string) => (await db.query(`select source_name, file_version_id, role, shared_reference
      from public.dts_config_revision_members where config_revision_id=$1 order by source_name`, [revision])).rows;
    const priorMembers = await members(established.body.item.configRevisionId);
    expect(priorMembers).toEqual(expect.arrayContaining([
      expect.objectContaining({ source_name: root.file.fileName, role: "base" }),
      expect.objectContaining({ source_name: product.file.fileName, role: "overlay", file_version_id: product.version.id }),
      expect.objectContaining({ source_name: "legacy/peripheral.dtsi", shared_reference: expect.objectContaining({ versionId: legacy.versionId }) }),
    ]));
    const platform = await call<{item: Version}>(registry, "POST", {
      name: "Platform for existing standalone", configSource: '/dts-v1/;\n/include/ "bus.dtsi"\n/ { chassis: chassis { variant = "platform"; }; };',
      pins: [pins[1]],
    });
    expect(platform.status, platform.bodyText).toBe(201);
    const selection = { fileId: product.file.id, role: "overlay", sortOrder: 0, platformBaselineVersionId: platform.body.item.id };
    const refused = await call(`${prefix}/member-addition/preview`, "POST", { ...selection, fileId: root.file.id });
    expect(refused.status, refused.bodyText).toBe(400);
    expect(refused.bodyText).toContain("/plugin/;");
    const preview = await call<{item: Preview}>(`${prefix}/member-addition/preview`, "POST", selection);
    expect(preview.status, preview.bodyText).toBe(200);
    expect(preview.body.item).toMatchObject({
      entryFile: "config.dts", overlayOrder: [product.file.fileName],
      platformBaseline: { previousVersionId: null, versionId: platform.body.item.id },
      sharedSwitch: {
        dependencies: { before: [{ mountPath: legacy.mountPath }], after: [{ mountPath: pins[1]!.mountPath }] },
        effective: expect.arrayContaining([expect.objectContaining({ node: "/chassis", property: "variant", before: '"standalone"', after: '"platform"' })]),
      },
    });
    const refs = async () => (await db.query("select revision_id from public.project_shared_dtsi_references where config_set_id=$1", [set.id])).rows;
    expect(await refs()).toEqual([{ revision_id: legacy.versionId }]);
    const result = await apply(selection, preview.body.item.proofToken);
    expect(result.status, result.bodyText).toBe(200);
    expect(await refs()).toEqual([{ revision_id: pins[1]!.versionId }]);
    expect(await members(established.body.item.configRevisionId)).toEqual(priorMembers);
    expect(await members(result.body.item.configRevisionId)).toEqual(expect.arrayContaining([
      expect.objectContaining({ source_name: "config.dts", role: "base" }),
      expect.objectContaining({ source_name: root.file.fileName, role: "include", file_version_id: root.version.id }),
      expect.objectContaining({ source_name: product.file.fileName, role: "overlay", file_version_id: product.version.id }),
    ]));
    const revisions = await db.query("select entry_file, platform_version_id from public.dts_config_revisions where config_set_id=$1 order by revision_number", [set.id]);
    expect(revisions.rows).toEqual([
      { entry_file: root.file.fileName, platform_version_id: null }, { entry_file: "config.dts", platform_version_id: platform.body.item.id },
    ]);
  }, 120_000);

  it("saves the original overlay, establishes its real platform target and preflights a subsequent parameter edit", async () => {
    const set = await createConfigSet(db, home, {projectId, name:"CMM-24501"});
    const base = `/api/v1/projects/${projectId}/config-sets/${set.id}`;
    const file = await uploadProjectParameterFile(db, store, home, {projectId, fileName:"cmm-overlay.dts", bytes:Buffer.from(board.replace("24501","24500"))});
    await addConfigSetFile(db, home, {configSetId:set.id, fileId:file.file.id, role:"overlay", sortOrder:0});
    const saved = await call<{item:{fileVersionId:string}}>(`${base}/initial-configuration/source`, "POST", {
      fileId:file.file.id, expectedVersionId:file.version.id, sourceText:board, reason:"Record CMM 24501 before its platform arrives", clientMutationId:randomUUID(),
    });
    expect(saved.status, saved.bodyText).toBe(200);
    const content = (versionId: string) => call(`/api/v1/projects/${projectId}/parameter-files/${file.file.id}/versions/${versionId}/content`);
    expect((await content(saved.body.item.fileVersionId)).bodyText).toBe(board);
    expect((await db.query("select id from dts_config_revisions where config_set_id=$1", [set.id])).rows).toEqual([]);

    const missing = await call<{item:Version}>(registry, "POST", {name:"Missing product inputs", pins, projectProvidedPaths:["absent-peripheral.dtsi"],
      configSource:'/dts-v1/;\n/include/ "nanchang_gpio.dtsi"\n/include/ "absent-peripheral.dtsi"\n/ { model = "No target"; };'});
    expect(missing.status, missing.bodyText).toBe(201);
    const select = (versionId: string) => ({fileId:file.file.id, role:"overlay", sortOrder:0, platformBaselineVersionId:versionId});
    const bad = await call<{error:{details:{diagnostics:{code:string}[]}}}>(`${base}/member-addition/preview`, "POST", select(missing.body.item.id));
    expect(bad.status, bad.bodyText).toBe(400);
    expect(bad.bodyText).toContain("rootparam");
    expect(bad.body.error.details.diagnostics.filter(row => row.code === "include-missing")).toEqual([
      expect.objectContaining({sourceName:"config.dts", line:3, message:expect.stringContaining("absent-peripheral.dtsi")}),
    ]);
    const platform = await call<{item:Version}>(registry, "POST", {name:"CMM platform base", pins, configSource});
    expect(platform.status, platform.bodyText).toBe(201);
    const input = select(platform.body.item.id);
    const preview = await call<{item:Preview}>(`${base}/member-addition/preview`, "POST", input);
    expect(preview.status, preview.bodyText).toBe(200);
    expect(preview.body.item).toMatchObject({entryFile:"config.dts", overlayOrder:["cmm-overlay.dts"],
      platformBaseline:{versionId:platform.body.item.id, overlayFileId:file.file.id}});
    expect(preview.body.item.platformBaseline).not.toHaveProperty("replacedInitialPins");
    const wrongPlatform = await call(`${base}/member-addition/apply`, "POST", {
      ...select(missing.body.item.id), proofToken:preview.body.item.proofToken, reason:"A different platform", clientMutationId:randomUUID(),
    });
    expect([400, 409]).toContain(wrongPlatform.status);
    expect((await db.query("select id from dts_config_revisions where config_set_id=$1", [set.id])).rows).toEqual([]);
    const applied = await call<{item:{configRevisionId:string}}>(`${base}/member-addition/apply`, "POST", {
      ...input, proofToken:preview.body.item.proofToken, reason:"Bind the CMM product to its platform", clientMutationId:randomUUID(),
    });
    expect(applied.status, applied.bodyText).toBe(200);
    const members = await call<{items: {fileId: string; fileName: string; platformVersionId?: string}[]}>(
      `/api/v1/projects/${projectId}/config-sets/${set.id}/files`);
    expect(members.status, members.bodyText).toBe(200);
    expect(members.body.items.find(member => member.fileName === "config.dts")?.platformVersionId).toBe(platform.body.item.id);
    expect(members.body.items.find(member => member.fileId === file.file.id)).not.toHaveProperty("platformVersionId");
    const candidates = `/api/v1/projects/${projectId}/parameter-file-candidates`;
    const topology = await call<{item:TopologyTree}>(`/api/v2/projects/${projectId}/config-sets/${set.id}/revisions/${applied.body.item.configRevisionId}/topology`);
    expect(topology.status, topology.bodyText).toBe(200);
    const tree: TopologyTree = topology.body.item;
    if (tree.view !== "effective") throw new Error("Expected the applied effective topology");
    const locators = tree.nodes.map(row => row.locator);
    expect(locators).toEqual(expect.arrayContaining(["/platform-gpio", "/video-decoder", "/platform-bus", "/directory-bus"]));
    for (const unused of ["/common-bus", "/common-decoder", "/soc/other-board"]) expect(locators).not.toContain(unused);
    const node = tree.nodes.find(row => row.locator === "/soc/system-parameters");
    const occurrence = node?.effects.filter(row => row.propertyName === "iin_max").at(-1);
    expect(occurrence).toBeDefined();
    const prepared = await call<{item:{fileId:string; before:string; after:string; afterValue:string}}>(`${base}/local-override/prepare`, "POST", {
      expectedConfigRevisionId:applied.body.item.configRevisionId, logicalNodeId:node!.logicalNodeId,
      propertyOccurrenceId:occurrence!.propertyOccurrenceId, propertyName:"iin_max", action:"set", rawText:"<43>",
    });
    expect(prepared.status, prepared.bodyText).toBe(200);
    expect(prepared.body.item).toMatchObject({fileId:file.file.id, before:board, afterValue:"<43>"});
    const changed = prepared.body.item.after;
    expect(changed).toContain("board_id = <24501>");
    const edit = await call<{item:{id:string}}>(candidates, "POST", {
      intent:"source_revision", fileId:file.file.id, fileName:"cmm-overlay.dts", contentBase64:Buffer.from(changed).toString("base64"),
      expectedCurrentVersionId:saved.body.item.fileVersionId, expectedConfigRevisionId:applied.body.item.configRevisionId, clientMutationId:randomUUID(),
    });
    expect(edit.status, edit.bodyText).toBe(201);
    const revisionPath = `${candidates}/${edit.body.item.id}`;
    const reviewed = await call<{item:SourceRevisionPreview}>(`${revisionPath}/source-preview`);
    expect(reviewed.status, reviewed.bodyText).toBe(200);
    const committed = await call<{item:SourceRevisionRequestDto}>(`${revisionPath}/source-apply`, "POST", {
      expectedCurrentVersionId:saved.body.item.fileVersionId, expectedProofToken:reviewed.body.item.proofToken,
      clientMutationId:randomUUID(), reason:"Confirm the new board current",
    });
    expect(committed.status, committed.bodyText).toBe(200);
    const revision = committed.body.item.appliedSourceResult!;
    const revisions = await db.query<{platform_version_id:string}>(`select platform_version_id from dts_config_revisions
      where id = any($1::text[]) and config_set_id=$2 order by revision_number`, [[applied.body.item.configRevisionId, revision.configRevisionId], set.id]);
    expect(revisions.rows.map(row => row.platform_version_id)).toEqual([platform.body.item.id, platform.body.item.id]);
    expect((await content(revision.fileVersionId)).bodyText).toBe(changed);
    expect((await content(saved.body.item.fileVersionId)).bodyText).toBe(board);

    const exported = await call<ExportConfigSetResult>(`${base}/export`);
    expect(exported.status, exported.bodyText).toBe(200);
    expect(exported.body.manifest.validation).toMatchObject({ok:true, mode:"block", compiler:"dtc"});
    expect(exported.body.manifest.sourcePackage).toMatchObject({schemaVersion:"wiseeff-config-set/v2",
      platformVersionId:platform.body.item.id, platformPins:pins, entryFile:"config.dts", overlayOrder:["cmm-overlay.dts"]});
    expect(exported.body.files.find(source => source.name === "cmm-overlay.dts")?.content).toBe(changed);
    expect(exported.body.files.find(source => source.name === "config.dts")?.content).toBe(configSource);
    expect(exported.body.files.find(source => source.name === "nanchang/nanchang_vdec.dtsi")?.content).toContain("video-decoder");
    expect(exported.body.files.find(source => source.name === "bus.dtsi")?.content).toContain("platform-bus");
    expect(exported.body.files.find(source => source.name === "nanchang/bus.dtsi")?.content).toContain("directory-bus");

    const reload = `/api/v1/dts-reload/projects/${projectId}`;
    const available = await call<{items:ReloadCandidateDto[]}>(`${reload}/candidates`);
    expect(available.status, available.bodyText).toBe(200);
    const target = available.body.items.find(row => row.propertyKey === "iin_max");
    expect(target).toMatchObject({nodePath:"/soc/system-parameters", baselineValue:"<43>", debuggable:true,
      protectedReferencePin:{configRevisionId:revision.configRevisionId}});
    const run = await call<{item:ReloadRunDto}>(`${reload}/runs`, "POST", {targets:[{
      ...target!.protectedReferencePin, ...target!.writebackSourcePin, bindingId:target!.bindingId, debugValue:"<44>",
    }]});
    expect(run.status, run.bodyText).toBe(201);
    expect(run.body.item.status, JSON.stringify(run.body.item.diagnostics)).toBe("validated");
    expect(run.body.item.targets).toMatchObject([{nodePath:"/soc/system-parameters", baselineValue:"<43>", debugValue:"<44>"}]);
    expect(run.body.item.artifact?.sha256).toBeTruthy();

    const upgradeDraft = await call<{item:DtsPlatformDraft}>(drafts, "PUT", {
      name:platform.body.item.name, pins, configSource:configSource.replace('"CMM"', '"CMM revision 2"'),
      expectedDraft:null, expectedBaseVersionId:platform.body.item.id,
    });
    expect(upgradeDraft.status, upgradeDraft.bodyText).toBe(200);
    const upgrade = await call<{item:Version}>(`${drafts}/publications`,"POST",draftRef(upgradeDraft.body.item));
    expect(upgrade.status, upgrade.bodyText).toBe(201);
    const retained = await call<ExportConfigSetResult>(`${base}/export`);
    expect(retained.body.manifest.sourcePackage?.platformVersionId).toBe(platform.body.item.id);
    const next = select(upgrade.body.item.id);
    const nextPreview = await call<{item:Preview}>(`${base}/member-addition/preview`, "POST", next);
    expect(nextPreview.status, nextPreview.bodyText).toBe(200);
    expect(nextPreview.body.item.platformBaseline).toMatchObject({
      versionId:upgrade.body.item.id, previousVersionId:platform.body.item.id, overlayFileId:file.file.id,
    });
    const switched = await call<{item:{configRevisionId:string}}>(`${base}/member-addition/apply`, "POST", {
      ...next, proofToken:nextPreview.body.item.proofToken, reason:"Upgrade CMM platform", clientMutationId:randomUUID(),
    });
    expect(switched.status, switched.bodyText).toBe(200);
    const history = await db.query<{platform_version_id:string}>(`select platform_version_id from dts_config_revisions
      where config_set_id=$1 order by revision_number`, [set.id]);
    expect(history.rows.map(row => row.platform_version_id)).toEqual([platform.body.item.id, platform.body.item.id, upgrade.body.item.id]);
    expect((await content(revision.fileVersionId)).bodyText).toBe(changed);
  }, 120_000);
});
