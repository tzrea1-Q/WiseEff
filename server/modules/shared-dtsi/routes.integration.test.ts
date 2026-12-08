import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPostgresDatabase } from "../../shared/database/client";
import { createEphemeralTestDatabase, withTestClusterRoleCatalogLock } from "../../testing/testDatabase";
import { withAdminClient } from "../../testing/tempDatabase";
import { makeTestAuthContext } from "../../testing/authContext";
import { createRouter } from "../../shared/http/router";
import { createHttpServer } from "../../shared/http/server";
import { requestJson } from "../../test/testClient";
import { provisionPublicationRuntimeLogins, dropLabRuntimeLogins } from "../catalog-publication/runtime/provisionRuntimeLogins";
import { registerSharedDtsiRoutes } from "./routes";
import JSZip from "jszip";
import { installPublishedCatalogMatchChain } from "../catalog-kernel/runtime/catalogChain.fixture";
import { createWiseEffServer } from "../../app";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import { registerOperationsRoutes } from "../operations/routes";
import type { SharedDtsiPlatformInclude, SharedDtsiPublicationPreview, SharedDtsiVersion, SharedDtsiRecognition } from "../contracts/dtoSchemas/sharedDtsi";

const source = '/ { battery: battery { compatible = "test,battery"; status = "disabled"; }; };\n';
const auth = makeTestAuthContext({ organizationId: "org-shared-dtsi", userId: "user-shared-dtsi" });
type Draft = { id: string; resourceId: string; name: string; revision: number;
  members: { id: string; sourceName: string; content: string }[] };

describe("shared DTSI draft HTTP workflow (PostgreSQL API login)", () => {
  let lane: Awaited<ReturnType<typeof createEphemeralTestDatabase>>;
  let db: ReturnType<typeof createPostgresDatabase>;
  let api: ReturnType<typeof createPostgresDatabase>;
  let roles: {api:string;worker:string;manager:string};
  const token = `shared_dtsi_${process.pid}`;
  function server(actor = auth) {
    const router = createRouter();
    registerOperationsRoutes(router, { db: api });
    registerSharedDtsiRoutes(router, { db: api, getCurrentAuthContext: () => actor });
    return createHttpServer(router);
  }
  const call = (path: string, method = "GET", body?: unknown, actor = auth) =>
    requestJson<{ item: Draft; items: Draft[]; error: { code: string } }>(server(actor), `/api/v2/shared-dtsi${path}`, {
      method, ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
  const publicationCall = <T>(path: string, method = "GET", body?: unknown, actor = auth) =>
    requestJson<T>(server(actor), `/api/v2/shared-dtsi${path}`, {
      method, ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
  it("lists the member count of the current published version or, without one, the draft within its organization", async () => withTestClusterRoleCatalogLock(async () => {
    const lane = await createEphemeralTestDatabase("shared-dtsi-count");
    const db = createPostgresDatabase(lane.url);
    const token = `shared_dtsi_count_${process.pid}`;
    let api: ReturnType<typeof createPostgresDatabase> | undefined;
    const failures: unknown[] = [];
    try {
    await db.query("insert into organizations(id,name) values ('org-shared-dtsi','Shared source'),('org-other-dtsi','Other')");
    await db.query("insert into users(id,organization_id,name,title,is_active) values ('user-shared-dtsi','org-shared-dtsi','Source author','Admin',true)");
    await db.query("insert into user_role_bindings(id,user_id,organization_id,role_id) values ('shared-dtsi-role','user-shared-dtsi','org-shared-dtsi','admin')");
    const logins = await provisionPublicationRuntimeLogins(lane.url, { mode: "lab", runToken: token });
    api = createPostgresDatabase(logins.apiUrl);
    const server = (actor = auth) => { const router=createRouter();registerSharedDtsiRoutes(router,{db:api!,getCurrentAuthContext:()=>actor});return createHttpServer(router); };
    const call = (path:string, method="GET", body?:unknown, actor=auth) => requestJson<{item:Draft;items:Draft[];error:{code:string}}>(server(actor),`/api/v2/shared-dtsi${path}`,{method,...(body===undefined?{}:{body:JSON.stringify(body)})});
    const publicationCall = <T>(path:string, method="GET", body?:unknown, actor=auth) => requestJson<T>(server(actor),`/api/v2/shared-dtsi${path.startsWith("?")?`${path}&includeMemberCount=1`:path}`,{method,...(body===undefined?{}:{body:JSON.stringify(body)})});
    const { sharedDtsiListSchema, sharedDtsiResourceDetailSchema, sharedDtsiResourceSummarySchema } = await import("../contracts/dtoSchemas/sharedDtsi");
    const single = (await call("", "POST", { name: "CountTarget single", sourceName: "one.dtsi", content: source })).body.item;
    const multiple = (await call("", "POST", { name: "CountTarget draft", members: [
      { sourceName: "draft/a.dtsi", content: "/ { a {}; };" }, { sourceName: "draft/b.dtsi", content: "/ { b {}; };" }, { sourceName: "draft/value.h", content: "#define VALUE 1\n" }
    ] })).body.item;
    const versioned = (await call("", "POST", { name: "CountTarget published", changeDescription: "Initial", members: [
      { sourceName: "published/a.dtsi", content: '/ { a { compatible = "vendor,count-evidence"; }; };' }, { sourceName: "published/b.dtsi", content: "/ { b {}; };" }
    ] })).body.item;
    const preview = await publicationCall<{item:{id:string}}>(`/${versioned.resourceId}/publication-preview`, "POST", { expectedRevision: 1 });
    expect(preview.status, preview.bodyText).toBe(201);
    const published = await publicationCall<{item:{id:string}}>(`/${versioned.resourceId}/publications`, "POST", { previewId: preview.body.item.id, idempotencyKey: "count-publish" });
    expect(published.status, published.bodyText).toBe(201);
    const next = await call(`/${versioned.resourceId}/draft`, "POST", { baseVersionId: published.body.item.id });
    expect(next.status, next.bodyText).toBe(201);
    const saved = await call(`/${versioned.resourceId}/draft`, "PUT", { name: "CountTarget published", expectedRevision: 1, members: [
      { id: next.body.item.members[0]!.id, sourceName: "draft-only.dtsi", content: "/ { local {}; };" }
    ] });
    expect(saved.status, saved.bodyText).toBe(200);
    const list = await publicationCall<unknown>("?q=CountTarget");
    expect(list.status, list.bodyText).toBe(200);
    const result = sharedDtsiListSchema.parse(list.body);
    const legacy = await requestJson<{items:unknown[];total:number}>(server(),"/api/v2/shared-dtsi?q=CountTarget");
    const legacySummary = sharedDtsiResourceSummarySchema.omit({memberCount:true,memberCountScope:true});
    expect(legacy.status,legacy.bodyText).toBe(200);
    expect(legacy.body.items.every(item=>legacySummary.safeParse(item).success)).toBe(true);
    expect(legacy.body.items.every(item=>!("memberCount" in (item as object)))).toBe(true);
    expect(legacy.body.items.every(item=>!("memberCountScope" in (item as object)))).toBe(true);
    expect(sharedDtsiListSchema.parse(legacy.body).items.every(item=>!("memberCount" in item))).toBe(true);
    expect(result.total).toBe(3);
    expect(result.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ resourceId: single.resourceId, sourceName: "one.dtsi", memberCount: 1, memberCountScope:"draft" }),
      expect.objectContaining({ resourceId: multiple.resourceId, sourceName: "draft/a.dtsi", memberCount: 3, memberCountScope:"draft" }),
      expect.objectContaining({ resourceId: versioned.resourceId, sourceName: "published/a.dtsi", memberCount: 2, memberCountScope:"published" })
    ]));
    expect(sharedDtsiListSchema.parse((await publicationCall<unknown>("?limit=100")).body).items)
      .toContainEqual(expect.objectContaining({resourceId:multiple.resourceId,memberCount:3}));
    expect((await requestJson(server(),"/api/v2/shared-dtsi?includeMemberCount=0")).status).toBe(400);
    const pages = await Promise.all([0, 1, 2].map(offset => publicationCall<unknown>(`?q=CountTarget&offset=${offset}&limit=1`)));
    const paged = pages.map(page => sharedDtsiListSchema.parse(page.body));
    expect(paged.every(page => page.total === 3 && page.items.length === 1)).toBe(true);
    expect(new Set(paged.map(page => page.items[0]!.resourceId))).toEqual(new Set([single.resourceId, multiple.resourceId, versioned.resourceId]));
    for (const query of ["draft-only.dtsi", "vendor,count-evidence"]) {
      const search = sharedDtsiListSchema.parse((await publicationCall<unknown>(`?q=${encodeURIComponent(query)}`)).body);
      expect(search.items).toEqual([expect.objectContaining({ resourceId: versioned.resourceId, sourceName: "published/a.dtsi", memberCount: 2,memberCountScope:"published" })]);
    }
    const eligible=sharedDtsiListSchema.parse((await publicationCall<unknown>("?q=CountTarget&eligible=1&limit=1")).body);
    expect(eligible).toMatchObject({total:1,items:[{resourceId:versioned.resourceId,memberCount:2,memberCountScope:"published"}]});
    const excluded=sharedDtsiListSchema.parse((await publicationCall<unknown>(`?q=CountTarget&eligible=1&exclude=${versioned.resourceId}&limit=1`)).body);
    expect(excluded).toEqual({items:[],total:0});
    const detail = await publicationCall<unknown>(`/${versioned.resourceId}/detail`);
    const detailItem = sharedDtsiResourceDetailSchema.parse((detail.body as {item:unknown}).item);
    expect(detailItem).not.toHaveProperty("memberCount");expect(detailItem).not.toHaveProperty("memberCountScope");
    expect(sharedDtsiResourceDetailSchema.safeParse({...detailItem,memberCount:2}).success).toBe(false);
    expect(sharedDtsiResourceDetailSchema.safeParse({...detailItem,memberCountScope:"draft"}).success).toBe(false);
    expect(sharedDtsiResourceSummarySchema.safeParse({...result.items[0],memberCount:-1}).success).toBe(false);
    expect(sharedDtsiResourceSummarySchema.safeParse({...result.items[0],memberCountScope:"unknown"}).success).toBe(false);
    expect(sharedDtsiResourceSummarySchema.safeParse({...result.items[0],memberCount:undefined}).success).toBe(true);
    await db.query("insert into users(id,organization_id,name,title,is_active) values ('count-other-admin','org-other-dtsi','Other author','Admin',true)");
    await db.query("insert into user_role_bindings(id,user_id,organization_id,role_id) values ('count-other-role','count-other-admin','org-other-dtsi','admin')");
    const other = makeTestAuthContext({ organizationId: "org-other-dtsi", userId: "count-other-admin" });
    const otherDraft = await call("", "POST", { name: "CountTarget other organization", sourceName: "other.dtsi", content: source }, other);
    expect(otherDraft.status, otherDraft.bodyText).toBe(201);
    const otherList = await publicationCall<unknown>("?q=CountTarget", "GET", undefined, other);
    expect(sharedDtsiListSchema.parse(otherList.body)).toMatchObject({ total: 1, items: [{resourceId:otherDraft.body.item.resourceId,memberCount:1,memberCountScope:"draft"}] });
    expect(sharedDtsiListSchema.parse((await publicationCall<unknown>("?q=CountTarget")).body).total).toBe(3);
    expect((await publicationCall(`/${single.resourceId}/lifecycle`, "POST", { state: "retired", expectedLifecycleRevision: 1, idempotencyKey: "count-retire" })).status).toBe(200);
    expect(sharedDtsiListSchema.parse((await publicationCall<unknown>("?q=CountTarget%20single")).body).items[0]).toMatchObject({ state: "retired", memberCount: 1 });
    expect((await publicationCall("?q=CountTarget%20single&state=active")).body).toMatchObject({items:[],total:0});
    expect((await publicationCall("?q=CountTarget%20single&state=retired")).body).toMatchObject({items:[{resourceId:single.resourceId}],total:1});
    expect((await call(`/${single.resourceId}/draft`, "DELETE", { expectedRevision: 1 })).status).toBe(200);
    expect((await call(`/${versioned.resourceId}/draft`, "DELETE", { expectedRevision: 2 })).status).toBe(200);
    const afterDiscard = sharedDtsiListSchema.parse((await publicationCall<unknown>("?q=CountTarget")).body);
    expect(afterDiscard.total).toBe(2);
    expect(afterDiscard.items).toContainEqual(expect.objectContaining({ resourceId: versioned.resourceId, memberCount: 2 }));
    const secondDraft = await call(`/${versioned.resourceId}/draft`, "POST", {baseVersionId:published.body.item.id});
    expect(secondDraft.status, secondDraft.bodyText).toBe(201);
    const secondSaved = await call(`/${versioned.resourceId}/draft`, "PUT", {name:"CountTarget published",expectedRevision:1,changeDescription:"Second",members:[
      ...secondDraft.body.item.members,{sourceName:"published/c.dtsi",content:"/ { c {}; };"}
    ]});
    expect(secondSaved.status, secondSaved.bodyText).toBe(200);
    const secondPreview = await publicationCall<{item:{id:string}}>(`/${versioned.resourceId}/publication-preview`, "POST", {expectedRevision:2});
    expect(secondPreview.status, secondPreview.bodyText).toBe(201);
    const secondPublished = await publicationCall<{item:{id:string}}>(`/${versioned.resourceId}/publications`, "POST", {previewId:secondPreview.body.item.id,idempotencyKey:"count-publish-second"});
    expect(secondPublished.status, secondPublished.bodyText).toBe(201);
    const thirdDraft = await call(`/${versioned.resourceId}/draft`, "POST", {baseVersionId:secondPublished.body.item.id});
    expect(thirdDraft.status, thirdDraft.bodyText).toBe(201);
    const thirdSaved = await call(`/${versioned.resourceId}/draft`, "PUT", {name:"CountTarget published",expectedRevision:1,members:[{...thirdDraft.body.item.members[0],sourceName:"draft/recovery.dtsi"}]});
    expect(thirdSaved.status, thirdSaved.bodyText).toBe(200);
    expect(sharedDtsiListSchema.parse((await publicationCall<unknown>("?q=CountTarget%20published")).body).items[0]).toMatchObject({sourceName:"published/a.dtsi",memberCount:3});
    // Simulate a legacy empty revision without mutating immutable published members.
    const emptyVersionId = randomUUID();
    await db.query(`insert into public.shared_dtsi_revisions(id,resource_id,organization_id,version,name,draft_revision,change_description,manifest,digest,created_by_user_id)
      select $2,resource_id,organization_id,version+1,name,draft_revision,change_description,manifest - 'compatibleSelectors',digest,created_by_user_id
      from public.shared_dtsi_revisions where id=$1`, [secondPublished.body.item.id, emptyVersionId]);
    expect((await db.query<{count:string}>("select count(*) from public.shared_dtsi_revision_members where revision_id=$1",[emptyVersionId])).rows[0]!.count).toBe("0");
    expect(sharedDtsiListSchema.parse((await publicationCall<unknown>("?q=CountTarget%20published")).body).items[0])
      .toMatchObject({currentVersion:{id:emptyVersionId,version:3},sourceName:"draft/recovery.dtsi",memberCount:1,memberCountScope:"draft"});
    expect((await call(`/${versioned.resourceId}/draft`,"DELETE",{expectedRevision:2})).status).toBe(200);
    const emptyList=await publicationCall<unknown>("?limit=100");expect(emptyList.status,emptyList.bodyText).toBe(200);
    expect(sharedDtsiListSchema.parse(emptyList.body).items).toContainEqual(expect.objectContaining({resourceId:versioned.resourceId,sourceName:"",memberCount:0,memberCountScope:null}));
    const legacyEmpty=await requestJson<{items:unknown[]}>(server(),"/api/v2/shared-dtsi?limit=100");
    expect(legacyEmpty.status,legacyEmpty.bodyText).toBe(200);
    const legacyRow=legacyEmpty.body.items.find(item=>(item as {resourceId:string}).resourceId===versioned.resourceId);
    expect(legacySummary.parse(legacyRow)).toMatchObject({resourceId:versioned.resourceId,sourceName:""});
    expect((await publicationCall<unknown>("?q=absent-count-resource")).status).toBe(200);
    expect((await requestJson(server(),"/api/v2/shared-dtsi?q=absent-count-resource")).status).toBe(200);
    } catch (error) {
      failures.push(error);
    } finally {
      const cleanup = async (step: () => Promise<unknown>) => { try { await step(); } catch (error) { failures.push(error); } };
      await cleanup(async () => api?.close());
      await cleanup(async () => { const result = await dropLabRuntimeLogins(lane.url, token); if(result.failed.length) throw new Error(`Failed to remove ${result.failed.length} test role(s)`); });
      await cleanup(() => db.close());
      await cleanup(() => lane.drop());
    }
    if (failures.length) throw new AggregateError(failures,"Shared DTSI count test or cleanup failed");
  }), 180_000);

  describe("draft and publication workflows", () => {
  let releaseFixture: (() => void) | undefined;
  let fixtureLease: Promise<void> | undefined;
  beforeAll(async () => {
    lane = await createEphemeralTestDatabase("shared-dtsi-t01");
    db = createPostgresDatabase(lane.url);
    await db.query("insert into organizations(id,name) values ('org-shared-dtsi','Shared source'),('org-other-dtsi','Other')");
    await db.query("insert into users(id,organization_id,name,title,is_active) values ('user-shared-dtsi','org-shared-dtsi','Source author','Admin',true)");
    await db.query("insert into user_role_bindings(id,user_id,organization_id,role_id) values ('shared-dtsi-role','user-shared-dtsi','org-shared-dtsi','admin')");
  }, 180_000);
  afterAll(async () => {
    const failures: unknown[] = [];
    try { await db?.close(); } catch (error) { failures.push(error); }
    try { await lane?.drop(); } catch (error) { failures.push(error); }
    if (failures.length) throw new AggregateError(failures, "Shared DTSI database cleanup failed");
  }, 120_000);

  beforeEach(async () => {
    let ready!: () => void;
    let rejectReady!: (error: unknown) => void;
    const initialized = new Promise<void>((resolve, reject) => { ready = resolve; rejectReady = reject; });
    const untilTeardown = new Promise<void>((resolve) => { releaseFixture = resolve; });
    // The lab LOGIN roles are cluster-wide and migrations inspect them, so keep
    // the lease from provisioning through teardown, not only during role DDL.
    fixtureLease = withTestClusterRoleCatalogLock(async () => {
      const failures: unknown[] = [];
      try {
        const logins = await provisionPublicationRuntimeLogins(lane.url, { mode: "lab", runToken: token });
        roles = {api:logins.apiRole, worker:logins.workerRole, manager:logins.managerRole};
        api = createPostgresDatabase(logins.apiUrl);
        expect((await api.query<{ rolsuper: boolean; rolinherit: boolean }>("select rolsuper,rolinherit from pg_roles where rolname=current_user")).rows[0])
          .toEqual({ rolsuper: false, rolinherit: false });
        ready();
        await untilTeardown;
      } catch (error) {
        failures.push(error);
      } finally {
        const cleanup = async (step: () => Promise<unknown>) => { try { await step(); } catch (error) { failures.push(error); } };
        await cleanup(async () => api?.close());
        await cleanup(async () => { if (lane) {
          const result = await dropLabRuntimeLogins(lane.url, token);
          if (result.failed.length) throw new Error(`Failed to remove ${result.failed.length} test role(s)`);
        } });
      }
      if (failures.length) throw new AggregateError(failures, "Shared DTSI fixture setup or cleanup failed");
    });
    void fixtureLease.catch(rejectReady);
    await initialized;
  }, 180_000);
  afterEach(async () => { releaseFixture?.(); await fixtureLease; }, 120_000);

  it("holds the cluster role lease while the API login exists", async () => {
    await withAdminClient(async (observer) => {
      const result = await observer.query<{ acquired: boolean }>("select pg_try_advisory_lock($1) as acquired", [4_201_659]);
      try {
        expect(result.rows[0]?.acquired).toBe(false);
      } finally {
        if (result.rows[0]?.acquired) await observer.query("select pg_advisory_unlock($1)", [4_201_659]);
      }
    });
  });

  it("creates, reopens, updates and discards an exact source draft with stable member identity", async () => {
    const created = await call("", "POST", { name: "Battery common", sourceName: "battery.dtsi", content: source });
    expect(created.status, created.bodyText).toBe(201);
    const draft = created.body.item;
    expect(draft).toMatchObject({ name: "Battery common", revision: 1, members: [{ sourceName: "battery.dtsi", content: source }] });
    expect((await call("")).body.items).toEqual([expect.objectContaining({ resourceId: draft.resourceId, name: draft.name })]);
    expect((await call(`/${draft.resourceId}`)).body.item).toEqual(draft);
    const content = source.replace("disabled", "okay");
    const updated = await call(`/${draft.resourceId}/draft`, "PUT", { name: "Battery common", sourceName: "inc/battery.dtsi", content, expectedRevision: 1 });
    expect(updated.status, updated.bodyText).toBe(200);
    expect(updated.body.item).toMatchObject({ id: draft.id, resourceId: draft.resourceId, revision: 2,
      members: [{ id: draft.members[0]!.id, sourceName: "inc/battery.dtsi", content }] });
    expect((await call(`/${draft.resourceId}/draft`, "DELETE", { expectedRevision: 2 })).status).toBe(200);
    expect((await call(`/${draft.resourceId}`)).status).toBe(404);
  });

  it("filters eligible references before pagination within the authorized organization", async () => {
    const name="Picker scope", ids:string[]=[];
    for(let index=0;index<23;index++) {
      const created=await call("","POST",{name:`${name} ${index}`,sourceName:"picker.dtsi",content:source,changeDescription:"Picker"});
      expect(created.status,created.bodyText).toBe(201);ids.push(created.body.item.resourceId);
    }
    type List={items:{resourceId:string}[];total:number};
    const list=(query:string,actor=auth)=>publicationCall<List>(`?eligible=1&q=Picker%20scope&${query}`,"GET",undefined,actor);
    expect((await list("limit=20")).body).toEqual({items:[],total:0});
    for(const id of ids.slice(0,2)) {
      const preview=await publicationCall<{item:{id:string}}>(`/${id}/publication-preview`,"POST",{expectedRevision:1});
      expect(preview.status,preview.bodyText).toBe(201);
      const published=await publicationCall(`/${id}/publications`,"POST",{previewId:preview.body.item.id,idempotencyKey:`picker-${id}`});
      expect(published.status,published.bodyText).toBe(201);
    }
    await db.query("update public.shared_dtsi_resources set updated_at=updated_at+interval '24 hours' where id=any($1::text[])",[ids.slice(2)]);
    try {
      const unfiltered=await publicationCall<List>("?q=Picker%20scope&limit=20");
      expect(unfiltered.body.items).toHaveLength(20);
      expect(unfiltered.body.items.every(item=>!ids.slice(0,2).includes(item.resourceId))).toBe(true);
      const first=await list("limit=1&offset=0"),second=await list("limit=1&offset=1");
      expect(first.status).toBe(200);expect(first.body.total).toBe(2);expect(second.body.total).toBe(2);
      expect(new Set([...first.body.items,...second.body.items].map(item=>item.resourceId))).toEqual(new Set(ids.slice(0,2)));
      expect((await publicationCall<List>("?eligible=1&limit=100")).body).toMatchObject({total:2,items:expect.arrayContaining(ids.slice(0,2).map(resourceId=>expect.objectContaining({resourceId})))});
      const unfilteredFirst=await publicationCall<List>("?eligible=1&limit=1&offset=0"),unfilteredSecond=await publicationCall<List>("?eligible=1&limit=1&offset=1");
      expect(unfilteredFirst.body.total).toBe(2);expect(unfilteredSecond.body.total).toBe(2);
      expect(new Set([...unfilteredFirst.body.items,...unfilteredSecond.body.items].map(item=>item.resourceId))).toEqual(new Set(ids.slice(0,2)));
    } finally {
      await db.query("update public.shared_dtsi_resources set updated_at=updated_at-interval '24 hours' where id=any($1::text[])",[ids.slice(2)]);
    }
    expect((await list(`limit=20&exclude=${ids[0]}`)).body).toEqual({items:[expect.objectContaining({resourceId:ids[1]})],total:1});
    expect((await list(`limit=20&exclude=${ids.slice(0,2).join(",")}`)).body).toEqual({items:[],total:0});
    expect((await list(`limit=20&exclude=${Array(33).fill(ids[0]).join(",")}`)).status).toBe(200);
    expect((await list(`limit=20&exclude=${Array(34).fill(ids[0]).join(",")}`)).status).toBe(400);
    expect((await list("limit=20&exclude=invalid")).status).toBe(400);
    expect((await publicationCall<List>("?eligible=true")).status).toBe(400);
    const retired=await publicationCall(`/${ids[1]}/lifecycle`,"POST",{state:"retired",expectedLifecycleRevision:1,idempotencyKey:"picker-retire"});
    expect(retired.status,retired.bodyText).toBe(200);
    expect((await list("limit=20")).body).toEqual({items:[expect.objectContaining({resourceId:ids[0]})],total:1});
    const other=makeTestAuthContext({organizationId:"org-other-dtsi",userId:"user-other-dtsi"});
    expect((await list("limit=20",other)).body).toEqual({items:[],total:0});
    const forbidden={...auth,roles:[],permissions:[]};
    expect((await list("limit=20",forbidden)).status).toBe(403);
    expect((await publicationCall<List>("?q=Picker%20scope&limit=100")).body.total).toBe(23);
  });

  it("compares the exact published base with pending original files and ordered semantic changes before publication",async()=>{
    type Preview=import("../contracts/dtoSchemas/sharedDtsi").SharedDtsiPublicationPreview;
    const created=await call("","POST",{name:"Pending changes",members:[{sourceName:"battery.dtsi",content:source},{sourceName:"removed.dtsi",content:"/ { removed {}; };"}],changeDescription:"Initial declarations"});expect(created.status,created.bodyText).toBe(201);
    const id=created.body.item.resourceId;
    const first=await publicationCall<{item:Preview}>(`/${id}/publication-preview`,"POST",{expectedRevision:1});expect(first.status,first.bodyText).toBe(201);
    expect(first.body.item.comparison.before).toBeNull();expect(first.body.item.comparison.sources).toHaveLength(2);expect(first.body.item.comparison.sources.every(row=>row.before===null)).toBe(true);
    const published=await publicationCall<{item:{id:string;version:number}}>(`/${id}/publications`,"POST",{previewId:first.body.item.id,idempotencyKey:"pending-before"});expect(published.status,published.bodyText).toBe(201);
    const draft=await call(`/${id}/draft`,"POST",{baseVersionId:published.body.item.id});expect(draft.status,draft.bodyText).toBe(201);
    const member=draft.body.item.members.find(row=>row.sourceName==="battery.dtsi")!;
    const saved=await call(`/${id}/draft`,"PUT",{name:"Pending changes",members:[{...member,content:source.replace('"disabled"','"okay"').replace('status =','limit = <42>; status =')},{sourceName:"added.dtsi",content:"/ { added {}; };"}],expectedRevision:1,changeDescription:"Review before release"});expect(saved.status,saved.bodyText).toBe(200);
    const pending=await publicationCall<{item:Preview}>(`/${id}/publication-preview`,"POST",{expectedRevision:2});expect(pending.status,pending.bodyText).toBe(201);
    const delta=pending.body.item.comparison;
    expect(delta.before?.id).toBe(published.body.item.id);expect(delta.sources).toEqual(expect.arrayContaining([expect.objectContaining({before:null,after:{sourceName:"added.dtsi",content:"/ { added {}; };"}}),expect.objectContaining({before:{sourceName:"removed.dtsi",content:"/ { removed {}; };"},after:null})]));
    expect(delta.semantic.before).toContain('status = "disabled"');expect(delta.semantic.after).toContain('status = "okay"');expect(delta.semantic.after).toContain("limit = <42>");
    expect((await publicationCall(`/${id}/detail`)).body).toMatchObject({item:{currentVersion:{id:published.body.item.id,version:1},draftRevision:2}});
    // Leaving preview has no publication side effect; the same frozen intent can
    // subsequently be explicitly published while project references stay fixed.
    const released=await publicationCall<{item:{version:number}}>(`/${id}/publications`,"POST",{previewId:pending.body.item.id,idempotencyKey:"pending-after"});expect(released.status,released.bodyText).toBe(201);expect(released.body.item.version).toBe(2);
  });

  it("retires and restores the same resource with CAS, exact retry and immutable history", async () => {
    const created=await call("","POST",{name:"Lifecycle source",sourceName:"lifecycle.dtsi",content:source,changeDescription:"Published before retirement"});
    expect(created.status,created.bodyText).toBe(201);
    const resourceId=created.body.item.resourceId;
    const preview=await publicationCall<{item:{id:string}}>(`/${resourceId}/publication-preview`,"POST",{expectedRevision:1});
    expect(preview.status,preview.bodyText).toBe(201);
    const published=await publicationCall<{item:{id:string}}>(`/${resourceId}/publications`,"POST",{previewId:preview.body.item.id,idempotencyKey:"lifecycle-publish"});
    expect(published.status,published.bodyText).toBe(201);
    const transition={state:"retired",expectedLifecycleRevision:1,idempotencyKey:"lifecycle-retire"};
    const concurrent=await Promise.all([0,1].map(()=>publicationCall<{item:{resourceId:string;state:string;lifecycleRevision:number}}>(`/${resourceId}/lifecycle`,"POST",transition)));
    const retired=concurrent[0]!;
    expect(concurrent[1]!.status,concurrent[1]!.bodyText).toBe(200);expect(concurrent[1]!.body).toEqual(retired.body);
    expect(retired.status,retired.bodyText).toBe(200);
    expect(retired.body.item).toMatchObject({resourceId,state:"retired",lifecycleRevision:2});
    expect((await publicationCall(`/${resourceId}/lifecycle`,"POST",transition)).body).toEqual(retired.body);
    expect((await publicationCall(`/${resourceId}/versions/${published.body.item.id}`)).status).toBe(200);
    await expect(api.query("delete from public.shared_dtsi_resources where id=$1",[resourceId])).rejects.toMatchObject({code:"55000"});
    expect((await call(`/${resourceId}/draft`,"POST",{baseVersionId:published.body.item.id})).status).toBe(201);
    expect((await call(`/${resourceId}/draft`,"DELETE",{expectedRevision:1})).status).toBe(200);
    expect((await publicationCall(`/${resourceId}/versions/${published.body.item.id}`)).status).toBe(200);
    expect((await publicationCall(`/${resourceId}/lifecycle`,"POST",{state:"active",expectedLifecycleRevision:1,idempotencyKey:"lifecycle-stale"})).status).toBe(409);
    const restored=await publicationCall<{item:{resourceId:string;state:string;lifecycleRevision:number}}>(`/${resourceId}/lifecycle`,"POST",{state:"active",expectedLifecycleRevision:2,idempotencyKey:"lifecycle-restore"});
    expect(restored.status,restored.bodyText).toBe(200);
    expect(restored.body.item).toMatchObject({resourceId,state:"active",lifecycleRevision:3});
    // A late retry returns the original operation result without retiring the resource again.
    const retried=await publicationCall(`/${resourceId}/lifecycle`,"POST",transition);
    expect(retried.status,retried.bodyText).toBe(200);expect(retried.body).toEqual(retired.body);
    expect((await publicationCall(`/${resourceId}/detail`)).body).toMatchObject({item:{state:"active",lifecycleRevision:3}});
    expect((await publicationCall(`/${resourceId}/lifecycle`,"POST",{...transition,state:"active",expectedLifecycleRevision:2})).status).toBe(409);
    expect((await db.query<{count:number}>("select count(*)::int as count from public.audit_events where kind='shared-dtsi-lifecycle' and target_id=$1",[resourceId])).rows[0]!.count).toBe(2);
  });

  it("requires a current user administrator and rolls back lifecycle changes when audit fails",async()=>{
    const created=await call("","POST",{name:"Lifecycle authority",sourceName:"authority.dtsi",content:source});
    const resourceId=created.body.item.resourceId,input={state:"retired",expectedLifecycleRevision:1,idempotencyKey:"lifecycle-authority"};
    const reader=makeTestAuthContext({organizationId:auth.organization.id,userId:auth.user.id,roles:[{roleId:"hardware-user",projectId:null}]});
    expect((await publicationCall(`/${resourceId}/lifecycle`,"POST",input,reader)).status).toBe(403);
    await db.query("insert into public.users(id,organization_id,name,title,is_active) values ('other-lifecycle-admin','org-other-dtsi','Other admin','Admin',true)");
    await db.query("insert into public.user_role_bindings(id,user_id,organization_id,role_id) values ('other-lifecycle-role','other-lifecycle-admin','org-other-dtsi','admin')");
    expect((await publicationCall(`/${resourceId}/lifecycle`,"POST",input,makeTestAuthContext({organizationId:"org-other-dtsi",userId:"other-lifecycle-admin"}))).status).toBe(404);
    const {changeSharedDtsiLifecycle}=await import("./lifecycle"),{createAgentInvocation}=await import("../auth/trustedInvocation");
    await expect(changeSharedDtsiLifecycle(api,auth,resourceId,input as import("../contracts/dtoSchemas/sharedDtsi").SharedDtsiLifecycleInput,
      {invocation:createAgentInvocation(auth,{sessionId:"lifecycle",toolCallId:"retire",approval:{required:false}}),requestId:"lifecycle-agent"})).rejects.toMatchObject({code:"FORBIDDEN"});
    await db.query(`create function fail_shared_lifecycle_audit() returns trigger language plpgsql as $$begin
      if new.kind='shared-dtsi-lifecycle' then raise exception 'Injected lifecycle audit failure'; end if; return new; end $$`);
    await db.query("create trigger fail_shared_lifecycle_audit before insert on public.audit_events for each row execute function fail_shared_lifecycle_audit()");
    try{expect((await publicationCall(`/${resourceId}/lifecycle`,"POST",input)).status).toBe(500);}
    finally{await db.query("drop trigger fail_shared_lifecycle_audit on public.audit_events");await db.query("drop function fail_shared_lifecycle_audit()");}
    expect((await publicationCall(`/${resourceId}/detail`)).body).toMatchObject({item:{state:"active",lifecycleRevision:1}});
    expect((await publicationCall(`/${resourceId}/lifecycle`,"POST",input)).status).toBe(200);
    expect((await db.query<{count:number}>("select count(*)::int as count from public.audit_events where kind='shared-dtsi-lifecycle' and target_id=$1",[resourceId])).rows[0]!.count).toBe(1);
    await db.query("delete from public.user_role_bindings where id='shared-dtsi-role'");
    try{expect((await publicationCall(`/${resourceId}/lifecycle`,"POST",input)).status).toBe(403);}
    finally{await db.query("insert into public.user_role_bindings(id,user_id,organization_id,role_id) values ('shared-dtsi-role','user-shared-dtsi','org-shared-dtsi','admin')");}
  });

  it("reads compatible evidence from the exact authorized shared closure without inventing project observations", async () => {
    await installPublishedCatalogMatchChain((await import("../../shared/database/client")).getRootPostgresPool(db)!);
    const publish = async (name: string, sourceName: string, content: string, dependencies: unknown[] = []) => {
      const created = await call("", "POST", { name, sourceName, content, dependencies, changeDescription: "Recognition evidence" });
      expect(created.status, created.bodyText).toBe(201);
      const draft = created.body.item;
      const preview = await publicationCall<{item:{id:string}}>(`/${draft.resourceId}/publication-preview`, "POST", {expectedRevision:1});
      expect(preview.status, preview.bodyText).toBe(201);
      const result = await publicationCall<{item:import("../contracts/dtoSchemas/sharedDtsi").SharedDtsiVersion}>(`/${draft.resourceId}/publications`, "POST", {previewId:preview.body.item.id,idempotencyKey:`recognition-${draft.resourceId}`});
      expect(result.status, result.bodyText).toBe(201);
      return result.body.item;
    };
    const content = [
      '// compatible = "vendor,comment-only";',
      '/ { first: unit@1 { compatible = "acme,sensor", "invalid*selector", "acme,power", "acme,sensor"; };',
      'second: unit@2 { compatible = "invalid*selector", "vendor,shared-evidence"; };',
      'third: unit@3 { compatible = "vendor,shared-evidence"; };',
      'unit@4 { compatible = "invalid*selector"; };',
      'unit@5 { compatible = <1>; };',
      'unit@6 { compatible = "vendor,mixed-property", <1>; }; };',
    ].join("\n");
    const leaf = await publish("Recognition leaf", "instances.dts", content);
    expect(leaf.members[0]?.content).toBe(content);
    expect(leaf.manifest.compatibleSelectors).toEqual(["acme,power", "acme,sensor", "vendor,shared-evidence"]);
    const root = await publish("Recognition wrapper", "wrapper.dtsi", '/include/ "vendor/instances.dts"\n', [{resourceId:leaf.resourceId,versionId:leaf.id,mountPath:"vendor"}]);
    expect((await publicationCall(`/${leaf.resourceId}/versions/${leaf.id}/recognition`)).status).toBe(200);
    const catalogApp=createWiseEffServer({db:api,auth:{mode:"production",verifier:{verify:async()=>auth}}});
    const observations=()=>requestJson(catalogApp,`/api/v2/organizations/${auth.organization.id}/parameter-observations`,{headers:{authorization:"Bearer native-t21"}});
    const before=await observations();expect(before.status,before.bodyText).toBe(200);
    const response = await publicationCall<{items:{nodeLocator:string;labels:string[];compatibles:{compatible:string}[];source:{resourceId:string;versionId:string;memberId:string;sourceName:string;line:number}}[]}>(`/${root.resourceId}/versions/${root.id}/recognition`);
    expect(response.status, response.bodyText).toBe(200);
    expect(response.body.items).toEqual([
      expect.objectContaining({nodeLocator:"/unit@1",labels:["first"],candidate:{status:"ambiguous",subjectIds:expect.arrayContaining(["csub_acme_sensor","csub_acme_power"])},compatibles:[expect.objectContaining({compatible:"acme,sensor",status:"recognized",subjectIds:["csub_acme_sensor"]}),expect.objectContaining({compatible:"acme,power",status:"retired",subjectIds:["csub_acme_power"]})],source:expect.objectContaining({resourceId:leaf.resourceId,versionId:leaf.id,memberId:leaf.members[0]!.id,sourceName:"instances.dts",line:2})}),
      expect.objectContaining({nodeLocator:"/unit@2",labels:["second"],compatibles:[expect.objectContaining({compatible:"vendor,shared-evidence"})]}),
      expect.objectContaining({nodeLocator:"/unit@3",labels:["third"],compatibles:[expect.objectContaining({compatible:"vendor,shared-evidence"})]})
    ]);
    expect((await call("?q=vendor%2Cshared-evidence")).body.items).toEqual(expect.arrayContaining([expect.objectContaining({resourceId:root.resourceId}),expect.objectContaining({resourceId:leaf.resourceId})]));
    expect((await call("?q=vendor%2Ccomment-only")).body.items).toEqual([]);
    expect((await publicationCall(`/${root.resourceId}/versions/${leaf.id}/recognition`)).status).toBe(404);
    expect((await publicationCall(`/${root.resourceId}/versions/${root.id}/recognition`,"GET",undefined,makeTestAuthContext({organizationId:"org-other-dtsi"}))).status).toBe(404);
    expect((await observations()).body).toEqual(before.body);
    const catalogReleaseId=(await import("../catalog-publication/runtime")).captureCurrentCatalogPin;
    const pin=await catalogReleaseId((await import("../../shared/database/client")).getRootPostgresPool(api)!);
    const propose=(compatible:string,sourceNode="/unit@2",kind="create-subject",forged=false)=>requestJson<{item:{id:string;requestedChange:Record<string,unknown>}}>(catalogApp,"/api/v2/catalog/definition-proposals",{
      method:"POST",headers:{authorization:"Bearer native-t21","X-WiseEff-Catalog-Release":pin!.id,"Idempotency-Key":`source-${compatible}-${sourceNode}-${kind}-${forged}`},
      body:JSON.stringify({base:{catalogReleaseId:pin!.id},reason:"Review exact shared declaration",requestedChange:{kind,sourceReference:{resourceId:root.resourceId,versionId:root.id,nodeLocator:sourceNode,compatible},...(forged?{sourceEvidence:{trusted:true}}:{}),...(kind==="create-subject"?{changeSet:[{op:"create-subject",kind:"driver",canonicalKey:`driver:${compatible}`,nature:"physical-device",cardinality:"multiple",selector:{kind:"driver-compatible",value:compatible}}]}:{})}})});
    expect((await propose("vendor,forged")).status).toBe(400);
    expect((await propose("invalid*selector", "/unit@4", "source-recognition")).status).toBe(400);
    expect((await propose("vendor,mixed-property", "/unit@6", "source-recognition")).status).toBe(400);
    expect((await propose("vendor,shared-evidence","/unit@2","create-subject",true)).status).toBe(400);
    expect((await propose("acme,sensor","/unit@1")).status).toBe(409);
    const proposal=await propose("vendor,shared-evidence");
    expect(proposal.status,proposal.bodyText).toBe(201);
    expect(proposal.body.item.requestedChange).toMatchObject({sourceEvidence:{resourceId:leaf.resourceId,versionId:leaf.id,memberId:leaf.members[0]!.id,sourceName:"instances.dts",line:3,nodeLocator:"/unit@2",compatible:"vendor,shared-evidence"}});
    expect((await propose("vendor,shared-evidence")).body.item.id).toBe(proposal.body.item.id);
    const ambiguous=await propose("acme,sensor","/unit@1","source-recognition");
    expect(ambiguous.status,ambiguous.bodyText).toBe(201);
    expect(ambiguous.body.item.requestedChange).toMatchObject({kind:"source-recognition",sourceEvidence:{nodeLocator:"/unit@1",candidate:{status:"ambiguous"}}});
  });

  it("publishes repeated i2c6 siblings and recognizes all three USB-PD devices on the same bus", async () => {
    const sourceName = "huawei_usbpd.dtsi";
    const content = `amba {
  i2c6: i2c@FFD6A000 {
    fusb30x@22 { compatible = "fairchild,fusb302"; reg = <0x22>; status = "disabled"; };
    superswitch_fusb3601_i2c1@25 { compatible = "fairchild,fusb3601"; reg = <0x25>; status = "disabled"; };
  };
  i2c6: i2c@FFD6A000 {
    fusb30x_i2c6@22 { compatible = "fairchild,fusb302"; reg = <0x22>; status = "disabled"; };
  };
};`;
    const created = await call("", "POST", {name:"USB-PD", sourceName, content, changeDescription:"Import both i2c6 declarations"});
    expect(created.status, created.bodyText).toBe(201);
    const base = `/${created.body.item.resourceId}`;
    const preview = await publicationCall<{item:{id:string}}>(`${base}/publication-preview`, "POST", {expectedRevision:1});
    expect(preview.status, preview.bodyText).toBe(201);
    const version = await publicationCall<{item:Draft}>(`${base}/publications`, "POST", {
      previewId:preview.body.item.id, idempotencyKey:"usbpd-i2c6",
    });
    expect(version.status, version.bodyText).toBe(201);
    expect(version.body.item.members).toEqual([expect.objectContaining({sourceName, content})]);
    const result = await publicationCall<{items:unknown[]}>(`${base}/versions/${version.body.item.id}/recognition`);
    expect(result.status, result.bodyText).toBe(200);
    expect(result.body.items).toHaveLength(3);
    for (const [name, compatible, line] of [
      ["fusb30x@22", "fairchild,fusb302", 3],
      ["superswitch_fusb3601_i2c1@25", "fairchild,fusb3601", 4],
      ["fusb30x_i2c6@22", "fairchild,fusb302", 7],
    ] as const) {
      expect(result.body.items).toContainEqual(expect.objectContaining({
        nodeLocator:`/amba/i2c@FFD6A000/${name}`, unresolved:false,
        compatibles:[expect.objectContaining({compatible})], source:expect.objectContaining({sourceName, line}),
      }));
    }
  });

  it("publishes alternative I2C controllers and keeps ambiguous overlay evidence separate from real nodes", async () => {
    const members = [
      { sourceName: "nfc.dtsi", content: '/ { amba { i2c1: i2c@FDF0A000 { compatible = "test,nfc-bus"; }; }; };' },
      { sourceName: "usbpd.dtsi", content: '/ { amba { i2c1: i2c@FFD72000 { compatible = "test,pd-bus"; }; }; };' },
      { sourceName: "overlay.dts", content: [
        '/include/ "nfc.dtsi"', '&i2c1 { child { compatible = "test,child"; }; };', '/include/ "usbpd.dtsi"',
        '/ { i2c1 { compatible = "test,absolute-node"; }; };',
      ].join("\n") },
    ];
    const draft = await call("", "POST", { name: "Board variants", members, changeDescription: "Import board sources" });
    expect(draft.status, draft.bodyText).toBe(201);
    const base = `/${draft.body.item.resourceId}`;
    const preview = await publicationCall<{item:{id:string}}>(`${base}/publication-preview`, "POST", {expectedRevision:1});
    expect(preview.status, preview.bodyText).toBe(201);
    const published = await publicationCall<{item:Draft}>(`${base}/publications`, "POST", {previewId:preview.body.item.id,idempotencyKey:"alternative-buses"});
    expect(published.status, published.bodyText).toBe(201);
    expect(published.body.item.members).toEqual(expect.arrayContaining(members.map(member => expect.objectContaining(member))));
    const recognition = await publicationCall<{items:unknown[]}>(`${base}/versions/${published.body.item.id}/recognition`);
    expect(recognition.status, recognition.bodyText).toBe(200);
    const expected = [
      ["/amba/i2c@FDF0A000", "test,nfc-bus", "nfc.dtsi", ["i2c1"], false],
      ["/amba/i2c@FFD72000", "test,pd-bus", "usbpd.dtsi", ["i2c1"], false],
      ["&i2c1/child", "test,child", "overlay.dts", [], true],
      ["/i2c1", "test,absolute-node", "overlay.dts", [], false],
    ] as const;
    expect(recognition.body.items).toHaveLength(expected.length);
    for (const [nodeLocator, compatible, sourceName, labels, unresolved] of expected) {
      expect(recognition.body.items).toContainEqual(expect.objectContaining({ nodeLocator, labels, unresolved,
        source: expect.objectContaining({sourceName}), compatibles: [expect.objectContaining({compatible})] }));
    }
  });

  it("recognizes compatible evidence beneath an unresolved native path while project resolution stays strict",async()=>{
    if(!await (await import("../parameter-modules/recognitionSettings")).captureModuleRecognitionCatalog(db))
      await installPublishedCatalogMatchChain((await import("../../shared/database/client")).getRootPostgresPool(db)!);
    const content='// immutable external context\n&{/soc} { battery: battery { compatible = "acme,sensor"; }; };\n';
    const created=await call("","POST",{name:"Native external context",sourceName:"native.dtsi",content,changeDescription:"Original path context"});expect(created.status,created.bodyText).toBe(201);
    const id=created.body.item.resourceId;
    const preview=await publicationCall<{item:{id:string;manifest:{externalReferences:string[]}}}>(`/${id}/publication-preview`,"POST",{expectedRevision:1});expect(preview.status,preview.bodyText).toBe(201);expect(preview.body.item.manifest.externalReferences).toContain("&{/soc}");
    const published=await publicationCall<{item:{id:string;members:Draft["members"]}}>(`/${id}/publications`,"POST",{previewId:preview.body.item.id,idempotencyKey:"native-external-recognition"});expect(published.status,published.bodyText).toBe(201);
    const recognition=await publicationCall<{items:unknown[]}>(`/${id}/versions/${published.body.item.id}/recognition`);
    expect(recognition.status,recognition.bodyText).toBe(200);expect(recognition.body.items).toEqual([expect.objectContaining({nodeLocator:"&{/soc}/battery",unresolved:true,labels:["battery"],candidate:{status:"recognized",subjectIds:["csub_acme_sensor"]},source:{resourceId:id,versionId:published.body.item.id,memberId:published.body.item.members[0]!.id,sourceName:"native.dtsi",version:1,line:2}})]);
    const {resolveDtsConfigSet}=await import("../dts");
    const files=new Map([["native.dtsi",{content,fileVersionId:"native-immutable"}]]);
    expect(resolveDtsConfigSet({entryFile:"native.dtsi",overlayOrder:[],includeSearchPaths:[],files}).diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({code:"target-unresolved",severity:"error"})]));
  });

  it("indexes only the current validated draft and reads macro-compatible evidence at its original source location",async()=>{
    const members=[{sourceName:"macro.dtsi",content:'#include <identity.h>\n/ { component { compatible = DRIVER_ID; count = <LIMIT>; }; };\n'},
      {sourceName:"include/identity.h",content:'#define DRIVER_ID "t21,cpp-index-v1"\n#define LIMIT 42\n'}];
    const created=await call("","POST",{name:"Indexed macro source",members,buildInputs:{includeSearchPaths:["include"],defines:{}},changeDescription:"Exact CPP recognition"});
    expect(created.status,created.bodyText).toBe(201);const draft=created.body.item;
    expect((await call("?q=t21%2Ccpp-index-v1")).body.items).not.toContainEqual(expect.objectContaining({resourceId:draft.resourceId}));
    const preview=await publicationCall<{item:{id:string;manifest:{compatibleSelectors:string[]}}}>(`/${draft.resourceId}/publication-preview`,"POST",{expectedRevision:1});
    expect(preview.status,preview.bodyText).toBe(201);
    expect(preview.body.item.manifest.compatibleSelectors).toEqual(["t21,cpp-index-v1"]);
    const preparation=vi.spyOn(await import("../dts/cppSources"),"prepareDtsSources");
    try {
      for(let query=0;query<2;query++)expect((await call("?q=t21%2Ccpp-index-v1")).body.items).toContainEqual(expect.objectContaining({resourceId:draft.resourceId}));
      expect(preparation).not.toHaveBeenCalled();
    } finally {preparation.mockRestore();}
    const changed=draft.members.map(member=>({...member,content:member.content.replace("cpp-index-v1","cpp-index-v2")}));
    const saved=await call(`/${draft.resourceId}/draft`,"PUT",{name:draft.name,members:changed,buildInputs:{includeSearchPaths:["include"],defines:{}},changeDescription:"New selector",expectedRevision:1});
    expect(saved.status,saved.bodyText).toBe(200);
    expect((await call("?q=t21%2Ccpp-index-v1")).body.items).not.toContainEqual(expect.objectContaining({resourceId:draft.resourceId}));
    expect((await call("?q=t21%2Ccpp-index-v2")).body.items).not.toContainEqual(expect.objectContaining({resourceId:draft.resourceId}));
    const second=await publicationCall<{item:{id:string}}>(`/${draft.resourceId}/publication-preview`,"POST",{expectedRevision:2});
    expect(second.status,second.bodyText).toBe(201);
    const published=await publicationCall<{item:{id:string;members:Draft["members"]}}>(`/${draft.resourceId}/publications`,"POST",{previewId:second.body.item.id,idempotencyKey:"t21-cpp-index"});
    expect(published.status,published.bodyText).toBe(201);
    const evidence=await publicationCall<{items:unknown[]}>(`/${draft.resourceId}/versions/${published.body.item.id}/recognition`);
    expect(evidence.status,evidence.bodyText).toBe(200);
    expect(evidence.body.items).toEqual([expect.objectContaining({nodeLocator:"/component",compatibles:[expect.objectContaining({compatible:"t21,cpp-index-v2"})],source:expect.objectContaining({sourceName:"macro.dtsi",line:2})})]);
    expect(published.body.item.members).toEqual(expect.arrayContaining(changed.map(member=>expect.objectContaining(member))));
    expect((await call("?q=t21%2Ccpp-index-v2")).body.items).toContainEqual(expect.objectContaining({resourceId:draft.resourceId}));
    const fresh=await call(`/${draft.resourceId}/draft`,"POST",{baseVersionId:published.body.item.id});
    const third=fresh.body.item.members.map(member=>({...member,content:member.content.replace("cpp-index-v2","cpp-index-discarded")}));
    expect((await call(`/${draft.resourceId}/draft`,"PUT",{name:draft.name,members:third,expectedRevision:1,changeDescription:"Discarded verified selector",buildInputs:{includeSearchPaths:["include"],defines:{}}})).status).toBe(200);
    expect((await publicationCall(`/${draft.resourceId}/publication-preview`,"POST",{expectedRevision:2})).status).toBe(201);
    expect((await call("?q=t21%2Ccpp-index-discarded")).body.items).toContainEqual(expect.objectContaining({resourceId:draft.resourceId}));
    expect((await call(`/${draft.resourceId}/draft`,"DELETE",{expectedRevision:2})).status).toBe(200);
    expect((await call(`/${draft.resourceId}/draft`,"POST",{baseVersionId:published.body.item.id})).status).toBe(201);
    expect((await call(`/${draft.resourceId}/draft`,"PUT",{name:draft.name,members:changed,expectedRevision:1,changeDescription:"New draft at the same revision number",buildInputs:{includeSearchPaths:["include"],defines:{}}})).status).toBe(200);
    expect((await call("?q=t21%2Ccpp-index-discarded")).body.items).not.toContainEqual(expect.objectContaining({resourceId:draft.resourceId}));
  });
  it("publishes real headers, value/function macros and conditional source with frozen original bytes", async () => {
    const members = [{ sourceName: "common.dtsi", content: '\uFEFF// 🧪 original\r\n#include "defs.h"\r\n/ { battery: battery { compatible = "test,battery";\r\n#if ENABLED\r\n flags = <BIT(3)>;\r\n#else\r\n flags = <0>;\r\n#endif\r\n}; };\r\n' },
      { sourceName: "defs.h", content: '#define ENABLED 1\n#define BIT(x) (1U << (x))\n' }];
    const created = await call("", "POST", { name: "CPP original project", members, changeDescription: "固定头文件与宏输入" });
    expect(created.status, created.bodyText).toBe(201);
    const draft = created.body.item;
    type Preview = import("../contracts/dtoSchemas/sharedDtsi").SharedDtsiPublicationPreview;
    const preview = await publicationCall<{ item: Preview }>(`/${draft.resourceId}/publication-preview`, "POST", { expectedRevision: 1 });
    expect(preview.status, preview.bodyText).toBe(201);
    expect(preview.body.item.manifest.buildInputs.preprocessing).toMatchObject({ schemaVersion: "dts-cpp/v1", compilerVersion: "14.2.0", language: "c17", locale: "C" });
    expect(preview.body.item.manifest.includeGraph).toEqual([{ sourceName: "common.dtsi", target: "defs.h", line: 2, column: 1 }]);
    const repeated = await publicationCall<{ item: Preview }>(`/${draft.resourceId}/publication-preview`, "POST", { expectedRevision: 1 });
    expect(repeated.status, repeated.bodyText).toBe(201);
    expect(repeated.body.item.digest).toBe(preview.body.item.digest);
    const published = await publicationCall<{ item: import("../contracts/dtoSchemas/sharedDtsi").SharedDtsiVersion }>(`/${draft.resourceId}/publications`, "POST", { previewId: preview.body.item.id, idempotencyKey: "native-cpp-publication" });
    expect(published.status, published.bodyText).toBe(201);
    expect(published.body.item.members).toEqual(expect.arrayContaining(members.map(member => expect.objectContaining(member))));
    expect(published.body.item.manifest.buildInputs.preprocessing).toEqual(preview.body.item.manifest.buildInputs.preprocessing);
    expect((await publicationCall<{ item: unknown }>(`/${draft.resourceId}/versions/${published.body.item.id}`)).body.item).toEqual(published.body.item);
  });

  it("reports independent preview errors together, then publishes the corrected CoreSight source", async () => {
    const coreSight = [
      "etb1:etb@1,f9342000 {",
      '  compatible = "arm,coresight-tmc","arm,primecell";',
      "  reg = <0 0xf9342000 0 0x1000>;",
      "  #coresight-default-sink;",
      "};",
    ].join("\n");
    const members = [
      {sourceName:"board.dts", content:'/include/ "coresight.dtsi"'},
      {sourceName:"coresight.dtsi", content:coreSight.replace("};", "  value-a = ;\n  value-b = ;\n};")},
      {sourceName:"other.dtsi", content:'/include/ "absent-a.dtsi"\n/include/ "absent-b.dtsi"'},
    ];
    const created = await call("", "POST", {name:"CoreSight diagnostics", members, changeDescription:"Import trace buffer"});
    expect(created.status, created.bodyText).toBe(201);
    const draft = created.body.item;
    const base = `/${draft.resourceId}`;
    const check = await publicationCall<{error:{details:{diagnostics:{
      sourceName:string; line:number; column:number; message:string;
    }[]}}}>(`${base}/publication-preview`, "POST", {expectedRevision:1});
    expect(check.status, check.bodyText).toBe(400);
    const diagnostics = check.body.error.details.diagnostics;
    expect(diagnostics).toHaveLength(4);
    for (const [sourceName, line, message] of [
      ["coresight.dtsi", 5, "缺少值"], ["coresight.dtsi", 6, "缺少值"],
      ["other.dtsi", 1, "absent-a.dtsi"], ["other.dtsi", 2, "absent-b.dtsi"],
    ] as const) {
      expect(diagnostics).toContainEqual(expect.objectContaining({
        sourceName, line, column:expect.any(Number), message:expect.stringContaining(message),
      }));
    }
    expect((await call(base)).body.item).toEqual(draft);
    expect((await call(`${base}/versions`)).body.items).toEqual([]);
    const previews = await db.query("select id from public.shared_dtsi_publication_previews where resource_id=$1", [draft.resourceId]);
    expect(previews.rows).toEqual([]);

    const repaired = draft.members.map(member => {
      if (member.sourceName === "coresight.dtsi") return {...member, content:coreSight};
      if (member.sourceName === "other.dtsi") return {...member, content:"/ { bus {}; };"};
      return member;
    });
    const saved = await call(`${base}/draft`, "PUT", {name:draft.name, members:repaired, changeDescription:"Correct source", expectedRevision:1});
    expect(saved.status, saved.bodyText).toBe(200);
    type Preview = import("../contracts/dtoSchemas/sharedDtsi").SharedDtsiPublicationPreview;
    const preview = await publicationCall<{item:Preview}>(`${base}/publication-preview`, "POST", {expectedRevision:2});
    expect(preview.status, preview.bodyText).toBe(201);
    expect(preview.body.item.manifest.buildInputs.preprocessing).toBeUndefined();
    const published = await publicationCall<{item:Draft}>(`${base}/publications`, "POST", {
      previewId:preview.body.item.id, idempotencyKey:"repaired-coresight",
    });
    expect(published.status, published.bodyText).toBe(201);
    expect(published.body.item.members).toContainEqual(expect.objectContaining({sourceName:"coresight.dtsi", content:coreSight}));
    const recognition = await publicationCall<{items:unknown[]}>(`${base}/versions/${published.body.item.id}/recognition`);
    expect(recognition.status, recognition.bodyText).toBe(200);
    expect(recognition.body.items).toEqual([expect.objectContaining({nodeLocator:"/etb@1,f9342000", labels:["etb1"],
      source:expect.objectContaining({sourceName:"coresight.dtsi", line:2})})]);
  });

  it("publishes vendor aliases, binary references and literal node names with their original evidence", async () => {
    const sourceName = "vendor.dtsi";
    const content = [
      "/ {",
      "  aliases { i2c2 = &i2c2; i2c21 = &i2c21; serial0 = &serial0; };",
      "  i2c2: i2c@2 {};",
      '  mmccard: mmccard@ { compatible = "mmc-card"; broken-hpi; };',
      '  1861 { compatible = "white"; manufacturer_id = <0x8B6>; model = "HUFS_MODEL_ANY"; rev = "HUFS_REV_ANY"; };',
      "};",
      '&hm_overlay{ blob = /incbin/("hm_kernel.dtb"); /* hm_kernel dtb */ };',
      "",
    ].join("\r\n");
    const created = await call("", "POST", {
      name: "Hardware aliases and storage", sourceName, content, changeDescription: "Import product fragment",
    });
    expect(created.status, created.bodyText).toBe(201);
    const draft = created.body.item;
    const base = `/${draft.resourceId}`;
    type Preview = import("../contracts/dtoSchemas/sharedDtsi").SharedDtsiPublicationPreview;
    type Version = import("../contracts/dtoSchemas/sharedDtsi").SharedDtsiVersion;
    const preview = await publicationCall<{item:Preview}>(`${base}/publication-preview`, "POST", {expectedRevision:1});
    expect(preview.status, preview.bodyText).toBe(201);
    expect(preview.body.item.manifest).toMatchObject({
      externalReferences: ["hm_overlay", "i2c21", "serial0"],
      externalBinaryReferences: ["hm_kernel.dtb"],
      includeGraph: [],
    });
    expect(preview.body.item.manifest.buildInputs.preprocessing).toBeUndefined();
    expect(preview.body.item.comparison.semantic.after).toContain("serial0 = &serial0;");
    expect(preview.body.item.comparison.semantic.after).toContain('blob = /incbin/("hm_kernel.dtb");');
    const published = await publicationCall<{item:Version}>(`${base}/publications`, "POST", {
      previewId:preview.body.item.id, idempotencyKey:"publish-vendor-fragment",
    });
    expect(published.status, published.bodyText).toBe(201);
    const version = published.body.item;
    expect(version.members).toEqual([expect.objectContaining({id:draft.members[0]!.id, sourceName, content})]);
    expect(version.manifest).toEqual(preview.body.item.manifest);
    const versionPath = `${base}/versions/${version.id}`;
    const recognition = await publicationCall<{items:unknown[]}>(`${versionPath}/recognition`);
    expect(recognition.status, recognition.bodyText).toBe(200);
    expect(recognition.body.items).toHaveLength(2);
    for (const [nodeLocator, labels, compatible, line] of [
      ["/mmccard@", ["mmccard"], "mmc-card", 4], ["/1861", [], "white", 5],
    ] as const) {
      expect(recognition.body.items).toContainEqual(expect.objectContaining({
        nodeLocator, labels, unresolved:false, compatibles:[expect.objectContaining({compatible})],
        source:expect.objectContaining({sourceName, line, versionId:version.id, memberId:draft.members[0]!.id}),
      }));
    }

    const nextDraft = await call(`${base}/draft`, "POST", {baseVersionId:version.id});
    expect(nextDraft.status, nextDraft.bodyText).toBe(201);
    const saved = await call(`${base}/draft`, "PUT", {
      name:draft.name, sourceName, content:content.replace("hm_kernel.dtb", "next.dtb"),
      changeDescription:"Update binary filename", expectedRevision:nextDraft.body.item.revision,
    });
    expect(saved.status, saved.bodyText).toBe(200);
    const original = await publicationCall<{item:Version}>(versionPath);
    expect(original.status, original.bodyText).toBe(200);
    expect(original.body.item).toEqual(version);
  });

  it("formats each CPP diagnostic location once while retaining the exact header line", async () => {
    const sourceName="include/dt-bindings/power.h";
    const draft=(await call("","POST",{name:"Located CPP error",changeDescription:"Repair original header",members:[
      {sourceName:"main.dtsi",content:`#include "${sourceName}"\n/ { value = <VALUE>; };\n`},
      {sourceName,content:"// Original header\n#define VALUE __TIME__\n"}]})).body.item;
    const preview=await publicationCall<{error:{message:string;details:{diagnostics:{sourceName:string;line:number;column:number;message:string}[]}}}>(`/${draft.resourceId}/publication-preview`,"POST",{expectedRevision:1});
    expect(preview.status,preview.bodyText).toBe(400);
    expect(preview.body.error.message.startsWith(`${sourceName}:2:1：`)).toBe(true);
    expect(preview.body.error.message.split(sourceName)).toHaveLength(2);
    expect(preview.body.error.details.diagnostics).toEqual([expect.objectContaining({sourceName,line:2,column:1,message:expect.stringContaining("冻结")})]);
    expect(preview.body.error.details.diagnostics[0]!.message).not.toContain(sourceName);
    expect((await call(`/${draft.resourceId}`)).body.item).toEqual(draft);
  });

  it("attributes a located dependency failure to its authorized immutable member", async () => {
    const dependency=(await call("","POST",{name:"Located dependency",sourceName:"shared.dtsi",content:"/ { same: dependency {}; };",changeDescription:"First version"})).body.item;
    const preview=await publicationCall<{item:{id:string}}>(`/${dependency.resourceId}/publication-preview`,"POST",{expectedRevision:1});
    expect(preview.status,preview.bodyText).toBe(201);
    const released=await publicationCall<{item:{id:string;members:{id:string}[]}}>(`/${dependency.resourceId}/publications`,"POST",{previewId:preview.body.item.id,idempotencyKey:"diagnostic-dependency"});
    expect(released.status,released.bodyText).toBe(201);
    const dependencies=[{resourceId:dependency.resourceId,versionId:released.body.item.id,mountPath:"vendor"}];
    const consumer=(await call("","POST",{name:"Located consumer",sourceName:"consumer.dtsi",content:"/ { same: own {}; };",
      changeDescription:"Reuse the label from a pinned dependency",dependencies})).body.item;
    const accepted=await publicationCall(`/${consumer.resourceId}/publication-preview`,"POST",{expectedRevision:1});
    expect(accepted.status,accepted.bodyText).toBe(201);
    const saved=await call(`/${consumer.resourceId}/draft`,"PUT",{name:consumer.name,expectedRevision:1,dependencies,
      changeDescription:"Include the same labelled declaration twice",members:consumer.members.map(member=>({...member,
        content:'/include/ "vendor/shared.dtsi"\n/include/ "vendor/shared.dtsi"\n/ { local: a {}; local: b {}; };\n'}))});
    expect(saved.status,saved.bodyText).toBe(200);
    const result=await publicationCall<{error:{details:{diagnostics:{sourceName:string;line:number;source?:{resourceId:string;versionId:string;memberId:string}}[]}}}>(`/${consumer.resourceId}/publication-preview`,"POST",{expectedRevision:2});
    expect(result.status,result.bodyText).toBe(400);
    const diagnostics = result.body.error.details.diagnostics;
    expect(diagnostics).toHaveLength(2);
    expect(diagnostics).toContainEqual(expect.objectContaining({sourceName:"vendor/shared.dtsi",line:1,
      source:{resourceId:dependency.resourceId,versionId:released.body.item.id,memberId:released.body.item.members[0]!.id}}));
    const local = diagnostics.find(diagnostic => diagnostic.sourceName === "consumer.dtsi");
    expect(local).toMatchObject({line:3});
    expect(local).not.toHaveProperty("source");
    await db.query("insert into public.users(id,organization_id,name,title,is_active) values ('other-diagnostic-admin','org-other-dtsi','Other admin','Admin',true)");
    await db.query("insert into public.user_role_bindings(id,user_id,organization_id,role_id) values ('other-diagnostic-role','other-diagnostic-admin','org-other-dtsi','admin')");
    const other=makeTestAuthContext({organizationId:"org-other-dtsi",userId:"other-diagnostic-admin"});
    const denied=await publicationCall(`/${consumer.resourceId}/publication-preview`,"POST",{expectedRevision:2},other);
    expect(denied.status).toBe(404);
    expect(denied.bodyText).not.toContain(dependency.resourceId);
  });

  it("publishes an individually acknowledged platform include, replays its partial evidence and resolves it from an explicit frozen provider", async () => {
    const raw = '/include/ "dpu_mediadfx.dtsi"\n/ { display { compatible = "example,display"; }; };\n';
    const input = {name:"nanchang",changeDescription:"保留由平台提供的显示依赖",members:[
      {sourceName:"display.dtsi",content:raw},
      {sourceName:"independent.dtsi",content:'/ { aux { compatible = "example,aux"; }; };'},
    ]};
    const draft = (await call("", "POST", input)).body.item;
    const url = `/${draft.resourceId}`;
    const missing = await publicationCall<{error:{details:{diagnostics:{platformInclude:SharedDtsiPlatformInclude}[]}}}>(
      `${url}/publication-preview`, "POST",{expectedRevision:1});
    expect(missing.status,missing.bodyText).toBe(400);
    const platformIncludes = missing.body.error.details.diagnostics.map(issue => issue.platformInclude);
    expect(platformIncludes).toMatchObject([{memberId:draft.members[0]!.id,sourceName:"display.dtsi",line:1,column:1,offset:0,target:"dpu_mediadfx.dtsi"}]);
    const saved = await call(`${url}/draft`,"PUT",{...input,members:draft.members,expectedRevision:1,platformIncludes});
    expect(saved.status,saved.bodyText).toBe(200);
    const preview = (await publicationCall<{item:SharedDtsiPublicationPreview}>(`${url}/publication-preview`,"POST",{expectedRevision:2})).body.item;
    expect(preview.comparison.semantic.partialAfter).toEqual(["display.dtsi"]);
    expect(preview.comparison.semantic.after).not.toContain("example,display");
    const publication = await publicationCall<{item:SharedDtsiVersion}>(`${url}/publications`,"POST",{previewId:preview.id,idempotencyKey:"platform-provided"});
    expect(publication.status,publication.bodyText).toBe(201);
    const version = publication.body.item;
    expect(version.manifest.platformIncludes).toEqual(platformIncludes);
    expect(version.members.find(member=>member.sourceName==="display.dtsi")?.content).toBe(raw);
    const recognition = await publicationCall<SharedDtsiRecognition>(`${url}/versions/${version.id}/recognition`);
    expect(recognition.status,recognition.bodyText).toBe(200);
    expect(recognition.body.partialSemantics?.skippedEntries).toEqual(["display.dtsi"]);
    expect(recognition.body.items.map(item=>item.nodeLocator)).toEqual(["/aux"]);

    const common = (await call("","POST",{name:"common",changeDescription:"初版",sourceName:"dpu_mediadfx.dtsi",
      content:'/ { dpu { compatible = "example,dpu"; }; };'})).body.item;
    const commonPreview = (await publicationCall<{item:SharedDtsiPublicationPreview}>(`/${common.resourceId}/publication-preview`,"POST",{expectedRevision:1})).body.item;
    const commonVersion = (await publicationCall<{item:SharedDtsiVersion}>(`/${common.resourceId}/publications`,"POST",{previewId:commonPreview.id,idempotencyKey:"platform-provider"})).body.item;
    expect(commonVersion.manifest).not.toHaveProperty("platformIncludes");
    expect(commonVersion.manifest).not.toHaveProperty("partialSemantics");
    const pins = [{resourceId:draft.resourceId,versionId:version.id,mountPath:"platform"}];
    const consumerInput = {name:"fixed-consumer",changeDescription:"检查固定提供方",sourceName:"entry.dtsi",content:'/include/ "platform/display.dtsi"\n',
      buildInputs:{includeSearchPaths:["common"],defines:{}}};
    const consumer = (await call("","POST",{...consumerInput,dependencies:pins})).body.item;
    const inherited = await publicationCall<{item:SharedDtsiPublicationPreview}>(`/${consumer.resourceId}/publication-preview`,"POST",{expectedRevision:1});
    expect(inherited.status,inherited.bodyText).toBe(201);
    expect(inherited.body.item.manifest.partialSemantics?.skippedEntries).toEqual(["entry.dtsi"]);
    expect(inherited.body.item.manifest).not.toHaveProperty("platformIncludes");
    const fixed = await call(`/${consumer.resourceId}/draft`,"PUT",{...consumerInput,expectedRevision:1,dependencies:[
      ...pins,{resourceId:common.resourceId,versionId:commonVersion.id,mountPath:"common"}]});
    expect(fixed.status,fixed.bodyText).toBe(200);
    const complete = await publicationCall<{item:SharedDtsiPublicationPreview}>(`/${consumer.resourceId}/publication-preview`,"POST",{expectedRevision:2});
    expect(complete.status,complete.bodyText).toBe(201);
    expect(complete.body.item.manifest).not.toHaveProperty("partialSemantics");
    expect(complete.body.item.manifest.compatibleSelectors).toEqual(["example,aux","example,display","example,dpu"]);
    expect(complete.body.item.manifest.includeGraph).toContainEqual({
      sourceName:"platform/display.dtsi",target:"common/dpu_mediadfx.dtsi",line:1,column:1,
    });

    const next = await publicationCall<{item:Draft & {platformIncludes:SharedDtsiPlatformInclude[]}}>(`${url}/draft`,"POST",{baseVersionId:version.id});
    expect(next.status,next.bodyText).toBe(201);
    expect(next.body.item.platformIncludes).toEqual(platformIncludes);
    expect((await publicationCall<{item:SharedDtsiVersion}>(`${url}/versions/${version.id}`)).body.item).toEqual(version);
  });

  it("freezes declared include roots and external defines without flattening original header directories", async () => {
    const members = [{ sourceName: "lib/common.dtsi", content: '#include <dt-bindings/power.h>\n/ { battery {\n#if ENABLED\n limit = <POWER_LIMIT>;\n#else\n limit = <99>;\n#endif\n}; };\n' },
      { sourceName: "include/dt-bindings/power.h", content: "#define POWER_LIMIT 37\n" }];
    const buildInputs = { includeSearchPaths: ["include"], defines: { ENABLED: "1" } };
    const created = await call("", "POST", { name: "Declared CPP inputs", members, buildInputs, changeDescription: "保留原始构建输入" });
    expect(created.status, created.bodyText).toBe(201);
    expect(created.body.item).toMatchObject({ buildInputs });
    const draft = created.body.item;
    const preview = await publicationCall<{ item: import("../contracts/dtoSchemas/sharedDtsi").SharedDtsiPublicationPreview }>(`/${draft.resourceId}/publication-preview`, "POST", { expectedRevision: 1 });
    expect(preview.status, preview.bodyText).toBe(201);
    expect(preview.body.item.manifest.buildInputs).toMatchObject(buildInputs);
    expect(preview.body.item.manifest.buildInputs.preprocessing).toMatchObject({ defines: buildInputs.defines });
    const updated = await call(`/${draft.resourceId}/draft`, "PUT", { name: draft.name, members: draft.members, changeDescription: "改变条件输入", expectedRevision: 1,
      buildInputs: { ...buildInputs, defines: { ENABLED: "0" } } });
    expect(updated.status, updated.bodyText).toBe(200);
    expect((await publicationCall(`/${draft.resourceId}/publications`, "POST", { previewId: preview.body.item.id, idempotencyKey: "stale-build-inputs" })).status).toBe(409);
    const next = await publicationCall<{ item: import("../contracts/dtoSchemas/sharedDtsi").SharedDtsiPublicationPreview }>(`/${draft.resourceId}/publication-preview`, "POST", { expectedRevision: 2 });
    expect(next.status, next.bodyText).toBe(201);
    expect(next.body.item.digest).not.toBe(preview.body.item.digest);
    const published = await publicationCall<{ item: import("../contracts/dtoSchemas/sharedDtsi").SharedDtsiVersion }>(`/${draft.resourceId}/publications`, "POST", { previewId: next.body.item.id, idempotencyKey: "declared-build-inputs" });
    expect(published.status, published.bodyText).toBe(201);
    expect(published.body.item.members).toEqual(expect.arrayContaining(members.map(member => expect.objectContaining(member))));
    const reopened = await call(`/${draft.resourceId}/draft`, "POST", { baseVersionId: published.body.item.id });
    expect(reopened.status, reopened.bodyText).toBe(201);
    expect(reopened.body.item).toMatchObject({ buildInputs: { ...buildInputs, defines: { ENABLED: "0" } } });
    const consumer=await call("","POST",{name:"CPP dependency consumer",sourceName:"consumer.dtsi",content:'#include <dt-bindings/power.h>\n#include "vendor/lib/common.dtsi"\n',
      buildInputs:{includeSearchPaths:[],defines:{CONSUMER:"1"}},dependencies:[{resourceId:draft.resourceId,versionId:published.body.item.id,mountPath:"vendor"}],changeDescription:"Keep each resource declaration owned"});
    expect(consumer.status,consumer.bodyText).toBe(201);
    const combined=await publicationCall<{item:import("../contracts/dtoSchemas/sharedDtsi").SharedDtsiPublicationPreview}>(`/${consumer.body.item.resourceId}/publication-preview`,"POST",{expectedRevision:1});
    expect(combined.status,combined.bodyText).toBe(201);
    expect(combined.body.item.manifest.buildInputs).toMatchObject({includeSearchPaths:[],defines:{CONSUMER:"1"},preprocessing:{defines:{CONSUMER:"1",ENABLED:"0"}}});
    expect(combined.body.item.manifest.members.map(member=>member.sourceName)).toEqual(["consumer.dtsi"]);
    const combinedVersion=await publicationCall<{item:import("../contracts/dtoSchemas/sharedDtsi").SharedDtsiVersion}>(`/${consumer.body.item.resourceId}/publications`,"POST",{previewId:combined.body.item.id,idempotencyKey:"cpp-dependency-settings"});
    expect(combinedVersion.status,combinedVersion.bodyText).toBe(201);
    const ownDraft=await call(`/${consumer.body.item.resourceId}/draft`,"POST",{baseVersionId:combinedVersion.body.item.id});
    expect(ownDraft.body.item).toMatchObject({buildInputs:{includeSearchPaths:[],defines:{CONSUMER:"1"}}});
  });

  it("keeps real health responsive and refuses concurrent CPP work while a bounded native expansion runs", async () => {
    const header = ['#define G0 1', ...Array.from({ length: 28 }, (_, index) => `#define G${index + 1} G${index} G${index}`)].join("\n");
    const slowDraft = (await call("", "POST", { name: "Bounded CPP", changeDescription: "限制验证", members: [
      { sourceName: "slow.dtsi", content: '#include "defs.h"\n/ { node { value = <G28>; }; };\n' }, { sourceName: "defs.h", content: header }] })).body.item;
    const other = (await call("", "POST", { name: "Concurrent CPP", changeDescription: "稍后预览", sourceName: "other.dtsi", content: '#define V 7\n/ { node { value = <V>; }; };\n' })).body.item;
    let settled = false;
    const pending = publicationCall(`/${slowDraft.resourceId}/publication-preview`, "POST", { expectedRevision: 1 }).finally(() => { settled = true; });
    const run = promisify(execFile), deadline = performance.now() + 5000;
    let compilerRunning = false;
    while (!compilerRunning && !settled && performance.now() < deadline) {
      const result = await run("docker", ["ps", "--no-trunc", "--filter", `label=wiseeff.dts.cpp.owner=${process.pid}`, "--format", "{{.Command}}"], { timeout: 1000, maxBuffer: 8192 });
      compilerRunning = result.stdout.split("\n").some(line => line.includes("/usr/local/bin/gcc") && !line.includes("-fdirectives-only"));
    }
    expect(compilerRunning).toBe(true); expect(settled).toBe(false);
    const healthStarted = performance.now();
    const health = await requestJson(server(), "/health/live");
    const elapsed = performance.now() - healthStarted;
    expect(health.status, `${elapsed.toFixed(1)}ms`).toBe(200);
    const search=await call("?q=t21%2Ccpp-index-v2");
    expect(search.status,search.bodyText).toBe(200);
    console.info(`Native CPP health response: ${elapsed.toFixed(1)}ms`);
    expect(elapsed).toBeLessThan(1000); expect(settled).toBe(false);
    const busy = await publicationCall<{ error: { details: { reason: string } } }>(`/${other.resourceId}/publication-preview`, "POST", { expectedRevision: 1 });
    expect(busy.status, busy.bodyText).toBe(409);
    expect(busy.body.error.details.reason).toBe("preprocess-busy");
    const limited = await pending;
    expect(limited.status, limited.bodyText).toBe(400);
    expect((await call(`/${slowDraft.resourceId}`)).body.item).toEqual(slowDraft);
    expect((await call(`/${other.resourceId}`)).body.item).toEqual(other);
    const containers = await run("docker", ["ps", "-a", "--filter", `label=wiseeff.dts.cpp.owner=${process.pid}`, "--format", "{{.Names}}"], { timeout: 1000, maxBuffer: 8192 });
    expect(containers.stdout.trim()).toBe("");
  });

  it("imports a complete relative file set, publishes its closure and retains member identity on rename", async () => {
    const files = [{ sourceName: "lib/common.dtsi", content: '/include/ "parts/node.dtsi"\n&host { status = "okay"; };\n' },
      { sourceName: "lib/parts/node.dtsi", content: '/ { battery: battery { compatible = "test,battery"; }; };\r\n' },
      { sourceName: "include/constants.h", content: "#define VOLTAGE 42\r\n" }];
    const created = await call("", "POST", { name: "Complete library", members: files, changeDescription: "完整库依赖" });
    expect(created.status, created.bodyText).toBe(201);
    const draft = created.body.item;
    expect(draft.members).toEqual(expect.arrayContaining(files.map(file => expect.objectContaining(file))));
    const renamed = draft.members.map(member => ({ ...member,
      sourceName: member.sourceName === "lib/parts/node.dtsi" ? "lib/parts/renamed.dtsi" : member.sourceName,
      content: member.sourceName === "lib/common.dtsi" ? member.content.replace("node.dtsi", "renamed.dtsi") : member.content }));
    const saved = await call(`/${draft.resourceId}/draft`, "PUT", { name: draft.name, members: renamed, changeDescription: "保留身份重命名", expectedRevision: 1 });
    expect(saved.status, saved.bodyText).toBe(200);
    expect(saved.body.item.members.find(member => member.sourceName.endsWith("renamed.dtsi"))?.id)
      .toBe(draft.members.find(member => member.sourceName.endsWith("node.dtsi"))!.id);
    const preview = await publicationCall<{ item: { id: string; manifest: { members: { sourceName: string; role: string }[]; externalReferences: string[]; includeGraph: unknown[] } } }>(
      `/${draft.resourceId}/publication-preview`, "POST", { expectedRevision: 2 });
    expect(preview.status, preview.bodyText).toBe(201);
    expect(preview.body.item.manifest.externalReferences).toEqual(["host"]);
    expect(preview.body.item.manifest.members).toContainEqual(expect.objectContaining({sourceName:"include/constants.h",role:"header"}));
    expect(preview.body.item.manifest.includeGraph).toEqual([{sourceName:"lib/common.dtsi",target:"lib/parts/renamed.dtsi",line:1,column:1}]);
    const published = await publicationCall<{ item: { id: string; members: Draft["members"] } }>(`/${draft.resourceId}/publications`, "POST", {
      previewId: preview.body.item.id, idempotencyKey: "complete-library" });
    expect(published.status, published.bodyText).toBe(201);
    expect(published.body.item.members).toEqual(expect.arrayContaining(renamed.map(member=>expect.objectContaining(member))));
    expect((await call(`/${draft.resourceId}/draft`, "POST", { baseVersionId: published.body.item.id })).body.item.members)
      .toEqual(saved.body.item.members);
  });

  it("freezes an authorized transitive dependency closure and retains original source members", async () => {
    const publish=async(name:string,sourceName:string,content:string,dependencies:unknown[]=[])=>{
      const draft=await call("","POST",{name,sourceName,content,dependencies,changeDescription:"Fixed dependency"});
      expect(draft.status,draft.bodyText).toBe(201);
      const preview=await publicationCall<{item:{id:string}}>(`/${draft.body.item.resourceId}/publication-preview`,"POST",{expectedRevision:1});
      expect(preview.status,preview.bodyText).toBe(201);
      const version=await publicationCall<{item:{id:string;resourceId:string;manifest:{dependencies:unknown[];dependencyClosure:{name:string;mountPath:string}[]};members:{sourceName:string;content:string}[]}}>(`/${draft.body.item.resourceId}/publications`,"POST",{previewId:preview.body.item.id,idempotencyKey:`dep-${draft.body.item.resourceId}`});
      expect(version.status,version.bodyText).toBe(201);return version.body.item;
    };
    const leaf=await publish("Dependency leaf","leaf.dtsi",'/ { leaf: leaf { status = "okay"; }; };');
    const pin={resourceId:leaf.resourceId,versionId:leaf.id,mountPath:""};
    const middle=await publish("Dependency middle","middle.dtsi",'/include/ "leaf.dtsi"\n&leaf { value = <42>; };',[pin]);
    expect(middle.manifest.dependencies).toEqual([pin]);
    const root=await publish("Dependency root","root.dtsi",'/include/ "middle/middle.dtsi"\n',[{resourceId:middle.resourceId,versionId:middle.id,mountPath:"middle"}]);
    expect(root.members).toHaveLength(1);
    expect(root.members[0]!.content).toBe('/include/ "middle/middle.dtsi"\n');
    expect(root.manifest.dependencyClosure).toEqual(expect.arrayContaining([
      expect.objectContaining({name:"Dependency middle",mountPath:"middle"}),
      expect.objectContaining({name:"Dependency leaf",mountPath:"middle"})]));
    expect((await call(`/${root.resourceId}/draft`,"POST",{baseVersionId:root.id})).body.item).toHaveProperty("dependencies",[{resourceId:middle.resourceId,versionId:middle.id,mountPath:"middle"}]);
  });

  it("inspects a ZIP without persisting a draft and reports ignored auxiliary files", async () => {
    const query=`?q=${encodeURIComponent("导入预览")}`;
    const before=(await call(query)).body.items;
    const zip = new JSZip();
    zip.file("lib/main.dtsi", source);
    zip.file("README.md", "Notes");
    const input = {archive:{name:"sources.zip",contentBase64:await zip.generateAsync({type:"base64"})}};
    const result = await publicationCall<{item:{members:{sourceName:string;content:string}[];ignored:string[]}}>("/import-preview", "POST", input);
    expect(result.status, result.bodyText).toBe(200);
    expect(result.body.item.members).toEqual([{sourceName:"lib/main.dtsi",content:source}]);
    expect(result.body.item.ignored).toEqual(["README.md"]);
    expect((await call(query)).body.items).toEqual(before);
    const reader = { ...auth, roles: [], permissions: ["parameter:view"] as typeof auth.permissions };
    expect((await publicationCall("/import-preview", "POST", input, reader)).status).toBe(403);
    const headerOnly=new JSZip();headerOnly.file("defs.h","#define VALUE 1\n");headerOnly.file("inc/defs.hpp","#define OTHER 2\n");
    const headerArchive={name:"headers.zip",contentBase64:await headerOnly.generateAsync({type:"base64"})};
    const headerPreview=await publicationCall<{item:{members:{sourceName:string;content:string}[];ignored:string[]}}>("/import-preview","POST",{archive:headerArchive});
    expect(headerPreview.status,headerPreview.bodyText).toBe(200);
    expect(headerPreview.body.item.members).toEqual(expect.arrayContaining([{sourceName:"defs.h",content:"#define VALUE 1\n"},{sourceName:"inc/defs.hpp",content:"#define OTHER 2\n"}]));
    expect((await publicationCall("/import-preview","POST",{archive:headerArchive},reader)).status).toBe(403);
    expect((await call("","POST",{name:"Header only",archive:headerArchive})).status).toBe(400);
    const draft=(await call("","POST",{name:"Header replacement",sourceName:"main.dtsi",content:source})).body.item;
    expect((await call(`/${draft.resourceId}/draft`,"PUT",{name:draft.name,archive:headerArchive,expectedRevision:1})).status).toBe(400);
    expect((await call(`/${draft.resourceId}`)).body.item).toMatchObject({revision:1,members:draft.members});
    await db.query("insert into users(id,organization_id,name,title,is_active) values ('header-other-admin','org-other-dtsi','Other author','Admin',true)");
    await db.query("insert into user_role_bindings(id,user_id,organization_id,role_id) values ('header-other-role','header-other-admin','org-other-dtsi','admin')");
    const other=makeTestAuthContext({organizationId:"org-other-dtsi",userId:"header-other-admin"});
    expect((await call(`/${draft.resourceId}/draft`,"PUT",{name:draft.name,expectedRevision:1,members:[{sourceName:"main.dtsi",content:source},...headerPreview.body.item.members]},other)).status).toBe(404);
    const empty=new JSZip();
    expect((await publicationCall("/import-preview","POST",{archive:{name:"empty.zip",contentBase64:await empty.generateAsync({type:"base64"})}})).status).toBe(400);
    const badHeaderArchives=[new JSZip().file("bad.h",Buffer.from([0xff,0xfe])),new JSZip().file("bad:header.h","#define X 1"),
      new JSZip().file("café.h","a").file("cafe\u0301.h","b"),new JSZip().file("large.h",Buffer.alloc(2_097_153,0x41))];
    for(const archive of badHeaderArchives){
      const rejected=await publicationCall("/import-preview","POST",{archive:{name:"invalid-headers.zip",contentBase64:await archive.generateAsync({type:"base64",compression:"DEFLATE"})}});
      expect(rejected.status,rejected.bodyText).toBe(400);
    }
    const invalid=new JSZip();invalid.file("bad.dtsi",Buffer.from([0xff,0xfe,0xff]));
    const invalidResult=await publicationCall<{error:{message:string}}>("/import-preview","POST",{archive:{name:"invalid.zip",contentBase64:await invalid.generateAsync({type:"base64"})}});
    expect(invalidResult.status).toBe(400);expect(invalidResult.body.error.message).toContain("bad.dtsi");
    const unsafe=new JSZip();unsafe.file("valid.dtsi",source);unsafe.file("notes:bad.md","ignored");
    expect((await publicationCall("/import-preview","POST",{archive:{name:"unsafe.zip",contentBase64:await unsafe.generateAsync({type:"base64"})}})).status).toBe(400);
  });

  it("imports original ZIP bytes and refuses unsafe archives without saving a partial resource", async () => {
    const zip = new JSZip();
    zip.file("lib/main.dtsi", '/include/ "node.dtsi"\n');
    zip.file("lib/node.dtsi", source);
    zip.file("headers/voltage.h", "\uFEFF#define VALUE 42\r\n");
    const archive = { name:"source.zip", contentBase64:await zip.generateAsync({type:"base64",compression:"DEFLATE"}) };
    const created = await call("", "POST", {name:"ZIP library",archive,changeDescription:"原始归档"});
    expect(created.status,created.bodyText).toBe(201);
    expect(created.body.item.members).toContainEqual(expect.objectContaining({sourceName:"headers/voltage.h",content:"\uFEFF#define VALUE 42\r\n"}));
    for (const [path,options] of [["../escape.dtsi",{}],["/absolute.dtsi",{}],["link.dtsi",{unixPermissions:0o120777}],["nested.zip",{}],["a/./duplicate.dtsi",{}]] as const) {
      const unsafe=new JSZip();unsafe.file(path,source,options);
      const result=await call("","POST",{name:"Unsafe ZIP",archive:{name:"unsafe.zip",contentBase64:await unsafe.generateAsync({type:"base64",platform:"UNIX"})}});
      expect(result.status,result.bodyText).toBe(400);
    }
    expect((await call("?q=Unsafe%20ZIP")).body.items).toEqual([]);
  });

  it("retains incomplete drafts and rejects cycles, version/path collisions and inaccessible fixed dependencies",async()=>{
    const publish=async(name:string,content:string)=>{
      const draft=(await call("","POST",{name,sourceName:"shared.dtsi",content,changeDescription:"Dependency diagnostics"})).body.item;
      const preview=await publicationCall<{item:{id:string}}>(`/${draft.resourceId}/publication-preview`,"POST",{expectedRevision:1});
      expect(preview.status,preview.bodyText).toBe(201);
      const published=await publicationCall<{item:{id:string;resourceId:string}}>(`/${draft.resourceId}/publications`,"POST",{previewId:preview.body.item.id,idempotencyKey:draft.resourceId});
      expect(published.status,published.bodyText).toBe(201);return published.body.item;
    };
    const leaf=await publish("Diagnostic leaf",'/ { duplicate: leaf {}; };');
    const other=await publish("Diagnostic other",'/ { other: other {}; };');
    const pin={resourceId:leaf.resourceId,versionId:leaf.id,mountPath:"vendor"};
    const successorDraft=(await call(`/${leaf.resourceId}/draft`,"POST",{baseVersionId:leaf.id})).body.item;
    const successorSave=await call(`/${leaf.resourceId}/draft`,"PUT",{name:"Diagnostic leaf",members:successorDraft.members,expectedRevision:1,changeDescription:"Retain exact predecessor"});
    expect(successorSave.status,successorSave.bodyText).toBe(200);
    const successorPreview=await publicationCall<{item:{id:string}}>(`/${leaf.resourceId}/publication-preview`,"POST",{expectedRevision:2});
    const successor=await publicationCall<{item:{id:string}}>(`/${leaf.resourceId}/publications`,"POST",{previewId:successorPreview.body.item.id,idempotencyKey:"diagnostic-leaf-v2"});
    expect(successor.status,successor.bodyText).toBe(201);
    for(const [dependencies,content,match,early] of [
      [[pin,{...pin,mountPath:"different"}],'/ { root {}; };',"版本或挂载路径冲突",true],
      [[pin,{...pin,versionId:successor.body.item.id}],'/ { root {}; };',"版本或挂载路径冲突",true],
      [[pin,{resourceId:other.resourceId,versionId:other.id,mountPath:"vendor"}],'/ { root {}; };',"挂载路径重复",true],
      [[pin],'/ { duplicate: local {}; duplicate: second {}; };',"标签",false],
      [[{...pin,resourceId:"99999999-9999-4999-8999-999999999999"}],'/ { root {}; };',"不存在",true],
      [[pin],'/include/ "vendor/missing.dtsi"\n',"缺少依赖文件",false]
    ] as const) {
      const draft=await call("","POST",{name:"Incomplete dependency",sourceName:"root.dtsi",content,changeDescription:"Retain incomplete input"});
      expect(draft.status,draft.bodyText).toBe(201);
      const saved=await publicationCall<{item:Draft;error:{message:string}}>(`/${draft.body.item.resourceId}/draft`,"PUT",{name:"Incomplete dependency",members:draft.body.item.members,dependencies,expectedRevision:1,changeDescription:"Retain incomplete input"});
      if(early){expect([400,404]).toContain(saved.status);expect(saved.body.error.message).toContain(match);expect((await call(`/${draft.body.item.resourceId}`)).body.item).toEqual(draft.body.item);continue;}
      expect(saved.status,saved.bodyText).toBe(200);
      const preview=await publicationCall<{error:{message:string}}>(`/${draft.body.item.resourceId}/publication-preview`,"POST",{expectedRevision:2});
      expect([400,404]).toContain(preview.status);expect(preview.body.error.message).toContain(match);
      expect((await call(`/${draft.body.item.resourceId}`)).body.item).toEqual(saved.body.item);
      expect((await publicationCall<{items:unknown[]}>(`/${draft.body.item.resourceId}/versions`)).body.items).toEqual([]);
    }
    const editable=await call(`/${leaf.resourceId}/draft`,"POST",{baseVersionId:successor.body.item.id});
    const saved=await call(`/${leaf.resourceId}/draft`,"PUT",{name:"Diagnostic leaf",members:editable.body.item.members,expectedRevision:1,
      dependencies:[{...pin,mountPath:"self"}],changeDescription:"Cycle diagnostic"});
    expect(saved.status,saved.bodyText).toBe(400);expect(saved.bodyText).toContain("循环");
    expect((await call(`/${leaf.resourceId}`)).body.item).toEqual(editable.body.item);
  });

  it("bounds the complete resource dependency depth before publishing a partial closure",async()=>{
    let previous:{resourceId:string;versionId:string;mountPath:string}|undefined;
    for(let depth=0;depth<17;depth++) {
      const created=await call("","POST",{name:`Bounded resource ${depth}`,sourceName:`depth-${depth}.dtsi`,content:`/ { depth_${depth} {}; };`,
        changeDescription:"Bounded closure",dependencies:previous?[previous]:[]});
      if(depth===16){expect(created.status,created.bodyText).toBe(400);expect(created.bodyText).toContain("16 层");expect((await call("?q=Bounded%20resource%2016")).body.items).toEqual([]);break;}
      expect(created.status,created.bodyText).toBe(201);
      const preview=await publicationCall<{item:{id:string};error:{message:string}}>(`/${created.body.item.resourceId}/publication-preview`,"POST",{expectedRevision:1});
      expect(preview.status,preview.bodyText).toBe(201);
      const published=await publicationCall<{item:{id:string}}>(`/${created.body.item.resourceId}/publications`,"POST",{previewId:preview.body.item.id,idempotencyKey:`depth-${depth}`});
      expect(published.status,published.bodyText).toBe(201);previous={resourceId:created.body.item.resourceId,versionId:published.body.item.id,mountPath:""};
    }
  });

  it("replaces an existing draft from ZIP with CAS and matching member identity",async()=>{
    const draft=(await call("","POST",{name:"ZIP replacement",sourceName:"main.dtsi",content:source})).body.item;
    const zip=new JSZip();zip.file("main.dtsi",source.replace("disabled","okay"));zip.file("include/constants.h","#define V 42\n");
    const input={name:draft.name,archive:{name:"source.zip",contentBase64:await zip.generateAsync({type:"base64"})},expectedRevision:1};
    const saved=await call(`/${draft.resourceId}/draft`,"PUT",input);
    expect(saved.status,saved.bodyText).toBe(200);
    expect(saved.body.item).toMatchObject({revision:2,members:expect.arrayContaining([expect.objectContaining({id:draft.members[0]!.id,sourceName:"main.dtsi",content:source.replace("disabled","okay")})])});
    expect((await call(`/${draft.resourceId}/draft`,"PUT",input)).status).toBe(409);
    expect((await call(`/${draft.resourceId}`)).body.item).toEqual(saved.body.item);
  });

  it("publishes native external node-path requirements and distinguishes locally provided targets",async()=>{
    for(const [content,externalReferences] of [
      ['&{/soc} { clocks = <&{/soc/clock}>; status = "okay"; };',["&{/soc/clock}","&{/soc}"]],
      ['/ { soc { clock {}; }; };\n&{/soc} { clocks = <&{/soc/clock}>; };',[]]
    ] as const) {
      const draft=(await call("","POST",{name:"Native paths",sourceName:"paths.dtsi",content,changeDescription:"原生节点路径"})).body.item;
      const preview=await publicationCall<{item:{id:string;manifest:{externalReferences:string[]}}}>(`/${draft.resourceId}/publication-preview`,"POST",{expectedRevision:1});
      expect(preview.status,preview.bodyText).toBe(201);
      expect(preview.body.item.manifest.externalReferences).toEqual(externalReferences);
      const version=await publicationCall<{item:{members:{content:string}[]}}>(`/${draft.resourceId}/publications`,"POST",{
        previewId:preview.body.item.id,idempotencyKey:`path-${draft.resourceId}`});
      expect(version.status,version.bodyText).toBe(201);
      expect(version.body.item.members[0]!.content).toBe(content);
    }
    const draft=(await call("","POST",{name:"Invalid path",sourceName:"paths.dtsi",content:'// invalid\n&{/soc/../clock} { status = "okay"; };',changeDescription:"拒绝无效路径"})).body.item;
    const preview=await publicationCall<{error:{details:{diagnostics:{line:number;sourceName:string}[]}}}>(`/${draft.resourceId}/publication-preview`,"POST",{expectedRevision:1});
    expect(preview.status,preview.bodyText).toBe(400);
    expect(preview.body.error.details.diagnostics).toContainEqual(expect.objectContaining({sourceName:"paths.dtsi",line:2}));
    expect((await call(`/${draft.resourceId}`)).body.item).toEqual(draft);
  });

  it("locates dependency failures without discarding the editable library draft", async () => {
    const cases=[
      {members:[{sourceName:"lib.dtsi",content:'// original comment\n/include/ "missing.dtsi"\n'}],file:"lib.dtsi",line:2,match:"missing.dtsi"},
      {members:[{sourceName:"lib.dtsi",content:'/include/ "leaf.dtsi"\n/include/ "cycle.dtsi"\n'},{sourceName:"leaf.dtsi",content:source},
        {sourceName:"cycle.dtsi",content:'// cycle edge\n/include/ "lib.dtsi"\n'}],file:"lib.dtsi",line:2,match:"循环"},
      {members:[{sourceName:"lib.dtsi",content:'// escape\n/include/ "../outside.dtsi"\n'}],file:"lib.dtsi",line:2,match:"逃逸"},
      {members:[{sourceName:"lib.dtsi",content:'/include/ "leaf.dtsi"\n/include/ "leaf.dtsi"\n'},{sourceName:"leaf.dtsi",content:source}],file:"leaf.dtsi",line:1,match:"重复"},
      {members:[{sourceName:"lib.dtsi",content:'// header\n#include HEADER\n'},{sourceName:"header.h",content:"#define V 1\n"}],file:"lib.dtsi",line:2,match:"字面路径"},
      {members:[{sourceName:"lib.dtsi",content:'// original syntax error\n/ { value = %; };'}],file:"lib.dtsi",line:2,match:"Unexpected character"}
    ];
    for (const candidate of cases) {
      const created=await call("","POST",{name:"Repairable library",members:candidate.members,changeDescription:"依赖诊断"});
      expect(created.status,created.bodyText).toBe(201);
      const draft=created.body.item;
      const preview=await publicationCall<{error:{details:{diagnostics:{sourceName:string;line:number;message:string}[]}}}>(`/${draft.resourceId}/publication-preview`,"POST",{expectedRevision:1});
      expect(preview.status,preview.bodyText).toBe(400);
      expect(preview.body.error.details.diagnostics).toContainEqual(expect.objectContaining({sourceName:candidate.file,line:candidate.line,message:expect.stringContaining(candidate.match)}));
      expect((await call(`/${draft.resourceId}`)).body.item).toEqual(draft);
    }
  });

  it("bounds library include nesting and expanded bytes independently of source size",async()=>{
    const depthMembers=Array.from({length:17},(_,index)=>({sourceName:`depth-${String(index).padStart(2,"0")}.dtsi`,
      content:index===0?source:`/include/ "depth-${String(index-1).padStart(2,"0")}.dtsi"\n`}));
    const expansionMembers=[{sourceName:"root.dtsi",content:'/include/ "large.dtsi"\n'.repeat(17)},
      {sourceName:"large.dtsi",content:`/*${"x".repeat(2*1024*1024-32)}*/\n${'/ {};'}\n`}];
    for(const members of [depthMembers,expansionMembers]) {
      const created=await call("","POST",{name:"Bounded library",members,changeDescription:"限制依赖展开"});
      expect(created.status,created.bodyText).toBe(201);
      const response=await publicationCall(`/${created.body.item.resourceId}/publication-preview`,"POST",{expectedRevision:1});
      expect(response.status,response.bodyText).toBe(400);
    }
  });

  it("refuses foreign and ambiguous member identities while retaining the complete draft",async()=>{
    const original=(await call("","POST",{name:"Identity library",members:[{sourceName:"a.dtsi",content:source},{sourceName:"b.dtsi",content:"&battery { status = \"okay\"; };"}]})).body.item;
    const first=original.members[0]!;
    for(const members of [[{...first,id:"99999999-9999-4999-8999-999999999999"}],
      [{...first,sourceName:"renamed.dtsi"},{sourceName:first.sourceName,content:first.content}]]) {
      const result=await call(`/${original.resourceId}/draft`,"PUT",{name:original.name,members,expectedRevision:1});
      expect(result.status,result.bodyText).toBe(400);
      expect((await call(`/${original.resourceId}`)).body.item).toEqual(original);
    }
  });

  it("reads a pre-multifile immutable manifest with additive defaults",async()=>{
    const draft=(await call("","POST",{name:"Existing published library",sourceName:"legacy.dtsi",content:source})).body.item;
    const versionId="77777777-7777-4777-8777-777777777777",member=draft.members[0]!;
    // A persisted T02 revision is a compatibility fixture, not a write through the new publisher.
    const checksum=`sha256:${createHash("sha256").update(source).digest("hex")}`;
    const manifest={schemaVersion:"shared-dtsi/v1",members:[{id:member.id,sourceName:member.sourceName,checksum,sizeBytes:Buffer.byteLength(source),role:"include"}],externalReferences:[]};
    await db.query(`insert into public.shared_dtsi_revisions(id,resource_id,organization_id,version,name,draft_revision,change_description,manifest,digest,created_by_user_id)
      values ($1,$2,$3,1,$4,1,'Legacy source',$5::jsonb,'sha256:legacy-version',$6)`,[versionId,draft.resourceId,auth.organization.id,draft.name,JSON.stringify(manifest),auth.user.id]);
    await db.query(`insert into public.shared_dtsi_revision_members(revision_id,member_id,resource_id,organization_id,source_name,content,checksum,size_bytes)
      values($1,$2,$3,$4,$5,$6,$7,$8)`,[versionId,member.id,draft.resourceId,auth.organization.id,member.sourceName,member.content,checksum,Buffer.byteLength(source)]);
    const result=await publicationCall<{item:{manifest:unknown;digest:string}}>(`/${draft.resourceId}/versions/${versionId}`);
    expect(result.status,result.bodyText).toBe(200);
    expect(result.body.item).toMatchObject({digest:"sha256:legacy-version",manifest:{...manifest,includeGraph:[],buildInputs:{includeSearchPaths:[]}}});
  });

  it("publishes a frozen source version, reads history without a draft, and replays the same request", async () => {
    const created = await call("", "POST", { name: "Published battery", sourceName: "battery.dtsi", content: source,
      changeDescription: "首次发布电池公共声明" });
    expect(created.status, created.bodyText).toBe(201);
    const draft = created.body.item;
    const preview = await publicationCall<{ item: { id: string; draftRevision: number; changeDescription: string } }>(
      `/${draft.resourceId}/publication-preview`, "POST", { expectedRevision: draft.revision });
    expect(preview.status, preview.bodyText).toBe(201);
    expect(preview.body.item).toMatchObject({ draftRevision: 1, changeDescription: "首次发布电池公共声明" });
    const request = { previewId: preview.body.item.id, idempotencyKey: "publish-first-battery" };
    type Published = { item: { id: string; version: number; changeDescription: string; members: Draft["members"] } };
    const published = await publicationCall<Published>(`/${draft.resourceId}/publications`, "POST", request);
    expect(published.status, published.bodyText).toBe(201);
    expect(published.body.item).toMatchObject({ version: 1, changeDescription: "首次发布电池公共声明",
      members: [{ id: draft.members[0]!.id, sourceName: "battery.dtsi", content: source }] });
    expect((await call(`/${draft.resourceId}`)).status).toBe(404);
    const detail = await publicationCall<{ item: { draftRevision: number | null; currentVersion: { id: string } } }>(`/${draft.resourceId}/detail`);
    expect(detail.status).toBe(200);
    expect(detail.body.item).toMatchObject({ draftRevision: null, currentVersion: { id: published.body.item.id } });
    expect((await call("")).body.items).toContainEqual(expect.objectContaining({ resourceId: draft.resourceId, name: "Published battery" }));
    expect((await publicationCall<Published>(`/${draft.resourceId}/versions/${published.body.item.id}`)).body).toEqual(published.body);
    const replay = await publicationCall<Published>(`/${draft.resourceId}/publications`, "POST", request);
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(published.body);
    const history = await publicationCall<{ items: { id: string }[] }>(`/${draft.resourceId}/versions`);
    expect(history.body.items.map(item => item.id)).toEqual([published.body.item.id]);
  });

  it("refuses stale or unauthorized publication and serializes competing previews", async () => {
    const input={name:"Guarded publication",sourceName:"guarded.dtsi",content:source,changeDescription:"共享默认状态"};
    const draft=(await call("","POST",input)).body.item;
    type Preview={item:{id:string}};
    const first=await publicationCall<Preview>(`/${draft.resourceId}/publication-preview`,"POST",{expectedRevision:1});
    await call(`/${draft.resourceId}/draft`,"PUT",{...input,content:source.replace("disabled","okay"),expectedRevision:1});
    expect((await publicationCall(`/${draft.resourceId}/publications`,"POST",{previewId:first.body.item.id,idempotencyKey:"stale-publish"})).status).toBe(409);
    const next=await publicationCall<Preview>(`/${draft.resourceId}/publication-preview`,"POST",{expectedRevision:2});
    const reader={...auth,roles:[],permissions:["parameter:view"] as typeof auth.permissions};
    expect((await publicationCall(`/${draft.resourceId}/publications`,"POST",{previewId:next.body.item.id,idempotencyKey:"denied-publish"},reader)).status).toBe(403);
    const other=makeTestAuthContext({organizationId:"org-other-dtsi",userId:"user-other-dtsi"});
    expect((await publicationCall(`/${draft.resourceId}/publications`,"POST",{previewId:next.body.item.id,idempotencyKey:"foreign-publish"},other)).status).toBe(404);
    const competing=await publicationCall<Preview>(`/${draft.resourceId}/publication-preview`,"POST",{expectedRevision:2});
    const results=await Promise.all([next.body.item.id,competing.body.item.id].map((previewId,i)=>publicationCall(`/${draft.resourceId}/publications`,"POST",{previewId,idempotencyKey:`race-publish-${i}`})));
    expect(results.map(result=>result.status).sort()).toEqual([201,409]);
    const versions=await publicationCall<{items:{version:number}[]}>(`/${draft.resourceId}/versions`);
    expect(versions.body.items.map(item=>item.version)).toEqual([1]);
  });

  it("retains immutable published source after creating and discarding another draft", async () => {
    const draft=(await call("","POST",{name:"Retained history",sourceName:"history.dtsi",content:source,changeDescription:"保留公共历史"})).body.item;
    const preview=await publicationCall<{item:{id:string}}>(`/${draft.resourceId}/publication-preview`,"POST",{expectedRevision:1});
    type Version={item:{id:string;members:Draft["members"]}};
    const published=await publicationCall<Version>(`/${draft.resourceId}/publications`,"POST",{previewId:preview.body.item.id,idempotencyKey:"retained-history"});
    const newDraft=await publicationCall<{item:Draft}>(`/${draft.resourceId}/draft`,"POST",{baseVersionId:published.body.item.id});
    expect(newDraft.status,newDraft.bodyText).toBe(201);
    expect(newDraft.body.item.id).not.toBe(draft.id);
    expect(newDraft.body.item.members[0]!.id).toBe(draft.members[0]!.id);
    // A delete confirmed from the old list must not discard the new draft, also at revision 1.
    expect((await call(`/${draft.resourceId}/draft`,"DELETE",{expectedRevision:1,unpublishedOnly:true})).status).toBe(409);
    expect((await call(`/${draft.resourceId}/draft`,"DELETE",{expectedRevision:1,expectedDraftId:draft.id})).status).toBe(409);
    expect((await call(`/${draft.resourceId}`)).body.item.id).toBe(newDraft.body.item.id);
    const changed=await call(`/${draft.resourceId}/draft`,"PUT",{name:"Renamed draft",sourceName:"inc/renamed.dtsi",content:source.replace("disabled","okay"),changeDescription:"修改后续草稿",expectedRevision:1});
    expect(changed.status).toBe(200);
    expect(changed.body.item.members[0]!.id).toBe(draft.members[0]!.id);
    expect((await call(`/${draft.resourceId}/draft`,"DELETE",{expectedRevision:2,expectedDraftId:newDraft.body.item.id})).status).toBe(200);
    expect((await publicationCall<{item:{name:string}}>(`/${draft.resourceId}/detail`)).body.item.name).toBe("Retained history");
    expect((await publicationCall<Version>(`/${draft.resourceId}/versions/${published.body.item.id}`)).body).toEqual(published.body);
    await expect(api.query("update public.shared_dtsi_revisions set name='changed' where id=$1",[published.body.item.id])).rejects.toThrow();
    await expect(api.query("delete from public.shared_dtsi_resources where id=$1",[draft.resourceId])).rejects.toThrow();
    expect((await publicationCall<Version>(`/${draft.resourceId}/versions/${published.body.item.id}`)).body).toEqual(published.body);
    await publicationCall(`/${draft.resourceId}/draft`,"POST",{baseVersionId:published.body.item.id});
    await call(`/${draft.resourceId}/draft`,"PUT",{name:"Retained history",sourceName:"history.dtsi",content:source.replace("disabled","okay"),changeDescription:"更新默认状态",expectedRevision:1});
    const next=await publicationCall<{item:{id:string}}>(`/${draft.resourceId}/publication-preview`,"POST",{expectedRevision:2});
    const second=await publicationCall<Version>(`/${draft.resourceId}/publications`,"POST",{previewId:next.body.item.id,idempotencyKey:"retained-history-second"});
    expect(second.status,second.bodyText).toBe(201);
    type History={items:{id:string}[];total:number};
    const newest=await publicationCall<History>(`/${draft.resourceId}/versions?limit=1&offset=0`);
    const oldest=await publicationCall<History>(`/${draft.resourceId}/versions?limit=1&offset=1`);
    expect(newest.body).toMatchObject({items:[{id:second.body.item.id}],total:2});
    expect(oldest.body).toMatchObject({items:[{id:published.body.item.id}],total:2});
    expect((await publicationCall(`/${draft.resourceId}/versions?limit=101`)).status).toBe(400);
    const replay=await publicationCall<Version>(`/${draft.resourceId}/publications`,"POST",{previewId:preview.body.item.id,idempotencyKey:"retained-history"});
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(published.body);
    expect((await publicationCall<{item:{currentVersion:{id:string}}}>(`/${draft.resourceId}/detail`)).body.item.currentVersion.id).toBe(second.body.item.id);
  });

  it("serializes publication and discard without inverted source and preview locks",async()=>{
    const draft=(await call("","POST",{name:"Publication discard race",sourceName:"race.dtsi",content:source,changeDescription:"并发发布与丢弃"})).body.item;
    const preview=await publicationCall<{item:{id:string}}>(`/${draft.resourceId}/publication-preview`,"POST",{expectedRevision:1});
    const role=(await api.query<{role:string}>("select current_user as role")).rows[0]!.role;
    const waitForLockCount=(count:number)=>vi.waitFor(async()=>{
      const waiting=(await db.query<{count:string}>("select count(*) from pg_stat_activity where datname=current_database() and usename=$1 and wait_event_type='Lock'",[role])).rows[0]!.count;
      expect(Number(waiting)).toBeGreaterThanOrEqual(count);
    },{timeout:5000,interval:10});
    const requests:Promise<{status:number;bodyText:string}>[]=[];
    let results:PromiseSettledResult<{status:number;bodyText:string}>[]=[];
    try {
      await db.transaction(async gate=>{
        await gate.query("select id from public.shared_dtsi_publication_previews where id=$1 for update",[preview.body.item.id]);
        requests.push(publicationCall(`/${draft.resourceId}/publications`,"POST",{previewId:preview.body.item.id,idempotencyKey:"publish-discard-race"}));
        await waitForLockCount(1);
        requests.push(call(`/${draft.resourceId}/draft`,"DELETE",{expectedRevision:1}));
        await waitForLockCount(2);
      });
    } finally {results=await Promise.allSettled(requests);}
    expect(results.map(result=>result.status==="fulfilled"?result.value.status:-1)).toEqual([201,404]);
    expect((await publicationCall<{items:{version:number}[]}>(`/${draft.resourceId}/versions`)).body.items.map(version=>version.version)).toEqual([1]);
  },15_000);

  it("keeps drafts on invalid source or audit failure and allows a safe publication retry", async () => {
    for (const content of ["/ { broken {",'/include/ "missing.dtsi"\n/ {};', '#include "missing.h"\n/ {};', '# /**/ include "missing.h"\n/ {};', '/ { label: a {}; label: b {}; };']) {
      const draft=(await call("","POST",{name:"Invalid draft",sourceName:"invalid.dtsi",content,changeDescription:"检查语法与依赖"})).body.item;
      const rejected=await publicationCall(`/${draft.resourceId}/publication-preview`,"POST",{expectedRevision:1});
      expect(rejected.status,rejected.bodyText).toBe(400);
      expect((await call(`/${draft.resourceId}`)).body.item.members[0]!.content).toBe(content);
      await call(`/${draft.resourceId}/draft`,"DELETE",{expectedRevision:1});
    }
    const draft=(await call("","POST",{name:"Atomic publication",sourceName:"atomic.dtsi",content:source,changeDescription:"审计原子提交"})).body.item;
    const preview=await publicationCall<{item:{id:string}}>(`/${draft.resourceId}/publication-preview`,"POST",{expectedRevision:1});
    const request={previewId:preview.body.item.id,idempotencyKey:"atomic-publish"};
    await db.query(`create function public.reject_shared_publication_audit() returns trigger language plpgsql as $$begin
      if new.kind='shared-dtsi-publication' then raise exception 'Publication audit unavailable'; end if; return new; end$$;
      create trigger reject_shared_publication_audit before insert on public.audit_events for each row execute function public.reject_shared_publication_audit()`);
    try {
      expect((await publicationCall(`/${draft.resourceId}/publications`,"POST",request)).status).toBe(500);
      expect((await call(`/${draft.resourceId}`)).body.item).toEqual(draft);
      expect((await publicationCall<{items:unknown[]}>(`/${draft.resourceId}/versions`)).body.items).toEqual([]);
    } finally { await db.query("drop trigger reject_shared_publication_audit on public.audit_events; drop function public.reject_shared_publication_audit()"); }
    expect((await publicationCall(`/${draft.resourceId}/publications`,"POST",request)).status).toBe(201);
  });

  it("isolates resource reads and writes and denies read-only or inactive writers", async () => {
    const created = await call("", "POST", { name: "Private organization source", sourceName: "battery.dtsi", content: source });
    const draft = created.body.item;
    const other = makeTestAuthContext({ organizationId: "org-other-dtsi", userId: "user-other-dtsi" });
    expect((await call("", "GET", undefined, other)).body.items).toEqual([]);
    expect((await call(`/${draft.resourceId}`, "GET", undefined, other)).status).toBe(404);
    expect((await call(`/${draft.resourceId}/draft`, "DELETE", { expectedRevision: 1 }, other)).status).toBe(404);
    const reader = { ...auth, roles: [], permissions: ["parameter:view"] as typeof auth.permissions };
    expect((await call(`/${draft.resourceId}`, "GET", undefined, reader)).status).toBe(200);
    expect((await call("", "POST", { name: "Denied", sourceName: "denied.dtsi", content: "" }, reader)).status).toBe(403);
    expect((await call(`/${draft.resourceId}/draft`, "DELETE", { expectedRevision: 1 }, { ...auth, user: { ...auth.user, isActive: false } })).status).toBe(403);
    expect((await call(`/${draft.resourceId}`)).body.item).toEqual(draft);
    await call(`/${draft.resourceId}/draft`, "DELETE", { expectedRevision: 1 });
  });

  it("serializes competing updates and refuses stale saves and discards without losing source", async () => {
    const members = Array.from({length:1024}, (_, i) => ({sourceName:`part-${i}.dtsi`, content:source}));
    const draft = (await call("", "POST", { name: "Concurrent source", members })).body.item;
    const updates = await Promise.all(["first", "second"].map(name => call(`/${draft.resourceId}/draft`, "PUT", {
      name, members:draft.members.map(member => ({...member, content:`// ${name}\n${source}`})), expectedRevision: 1
    })));
    expect(updates.map(result => result.status).sort()).toEqual([200, 409]);
    const current = (await call(`/${draft.resourceId}`)).body.item;
    expect(current.revision).toBe(2);
    expect(current.members).toHaveLength(1024);
    expect(current.members.every(member => member.content === `// ${current.name}\n${source}`)).toBe(true);
    expect((await call(`/${draft.resourceId}/draft`, "DELETE", { expectedRevision: 1 })).status).toBe(409);
    expect((await call(`/${draft.resourceId}`)).body.item).toEqual(current);
    await call(`/${draft.resourceId}/draft`, "DELETE", { expectedRevision: 2 });
  });

  it("accepts incomplete draft text but rejects unsafe paths and undeclared fields", async () => {
    for (const sourceName of ["../battery.dtsi", "/battery.dtsi", "inc\\battery.dtsi", "battery.json"]) {
      expect((await call("", "POST", { name: "Invalid path", sourceName, content: source })).status).toBe(400);
    }
    expect((await call("", "POST", { name: "Forged scope", sourceName: "battery.dtsi", content: source, organizationId: "org-other-dtsi" })).status).toBe(400);
    const draft = (await call("", "POST", { name: "Incomplete source", sourceName: "battery.dtsi", content: "/ { unfinished {" })).body.item;
    expect((await call(`/${draft.resourceId}`)).body.item.members[0]!.content).toBe("/ { unfinished {");
    await call(`/${draft.resourceId}/draft`, "DELETE", { expectedRevision: 1 });
  });

  it("rolls back a source write when its audit fails and keeps suspended resources readable", async () => {
    await db.query(`create function public.reject_shared_dtsi_audit() returns trigger language plpgsql as $$begin
      if new.kind='shared-dtsi-draft' then raise exception 'Shared source audit unavailable'; end if; return new; end$$;
      create trigger reject_shared_dtsi_audit before insert on public.audit_events for each row execute function public.reject_shared_dtsi_audit()`);
    try {
      expect((await call("", "POST", { name: "Rollback probe", sourceName: "battery.dtsi", content: source })).status).toBe(500);
      const search=await call("?q=Rollback");
      expect(search.status,search.bodyText).toBe(200);
      expect(search.body.items).toEqual([]);
    } finally {
      await db.query("drop trigger reject_shared_dtsi_audit on public.audit_events; drop function public.reject_shared_dtsi_audit()");
    }
    const draft = (await call("", "POST", { name: "Suspended source", sourceName: "battery.dtsi", content: source })).body.item;
    await db.query("update organizations set status='suspended' where id='org-shared-dtsi'");
    try {
      expect((await call(`/${draft.resourceId}`)).status).toBe(200);
      expect((await call(`/${draft.resourceId}/draft`, "DELETE", { expectedRevision: 1 })).status).toBe(403);
    } finally { await db.query("update organizations set status='active' where id='org-shared-dtsi'"); }
    await call(`/${draft.resourceId}/draft`, "DELETE", { expectedRevision: 1 });
  });
  it("compares two chosen immutable versions using original files and ordered parsed semantics", async () => {
    const original='/ { same_a: first { compatible = "test,same"; value = <0x2a>; }; second { compatible = "test,same"; value = <7>; }; };\n';
    const created=await call("","POST",{name:"Compared source",members:[{sourceName:"lib/common.dtsi",content:original}],changeDescription:"Original"});
    const resourceId=created.body.item.resourceId;
    const publish=async(revision:number,key:string)=>{
      const preview=await publicationCall<{item:{id:string}}>(`/${resourceId}/publication-preview`,"POST",{expectedRevision:revision});
      expect(preview.status,preview.bodyText).toBe(201);
      const result=await publicationCall<{item:{id:string;members:Draft["members"]}}>(`/${resourceId}/publications`,"POST",{previewId:preview.body.item.id,idempotencyKey:key});
      expect(result.status,result.bodyText).toBe(201);return result.body.item;
    };
    const first=await publish(1,"compare-first");
    const next=await call(`/${resourceId}/draft`,"POST",{baseVersionId:first.id});
    expect(next.body.item.members).toEqual(first.members.map(({id,sourceName,content})=>({id,sourceName,content})));
    const changed=original.replace("<0x2a>","<43>").replace('value = <7>;','value = <8>; /delete-property/ value; value = <9>;');
    const saved=await call(`/${resourceId}/draft`,"PUT",{name:"Compared source",members:next.body.item.members.map(member=>({...member,content:changed})),changeDescription:"Two actual nodes",expectedRevision:1});
    expect(saved.status,saved.bodyText).toBe(200);
    const second=await publish(2,"compare-second");
    const compared=await publicationCall<{item:{before:{id:string;createdByName:string};after:{id:string};sources:{memberId:string;before:{sourceName:string;content:string};after:{content:string}}[];semantic:{before:string;after:string;scope:string}}}>(`/${resourceId}/comparison?before=${first.id}&after=${second.id}`);
    expect(compared.status,compared.bodyText).toBe(200);
    expect(compared.body.item.before).toMatchObject({id:first.id,createdByName:"Source author"});
    expect(compared.body.item.after.id).toBe(second.id);
    expect(compared.body.item.sources).toEqual([expect.objectContaining({memberId:first.members[0]!.id,before:{sourceName:"lib/common.dtsi",content:original},after:{sourceName:"lib/common.dtsi",content:changed}})]);
    expect(compared.body.item.semantic.scope).toBe("ordered-fragment-declarations");
    expect(compared.body.item.semantic.before).toContain('value = <42>');
    expect(compared.body.item.semantic.after).toContain('/delete-property/ value;');
    expect(compared.body.item.semantic.after.indexOf('/delete-property/ value;')).toBeLessThan(compared.body.item.semantic.after.indexOf('value = <9>'));
    expect((await publicationCall(`/${resourceId}/comparison?before=${first.id}&after=${first.id}`)).status).toBe(400);
    expect((await publicationCall(`/${resourceId}/comparison?before=${first.id}&after=${second.id}`,"GET",undefined,makeTestAuthContext({organizationId:"org-other-dtsi"}))).status).toBe(404);
    expect((await publicationCall<{item:{members:Draft["members"]}}>(`/${resourceId}/versions/${first.id}`)).body.item.members[0]!.content).toBe(original);
  });
  it("compares the exact frozen dependency versions rather than their current resource pointers",async()=>{
    type Version={id:string;resourceId:string;members:Draft["members"]};
    const publish=async(resource:string,revision:number)=>{
      const preview=await publicationCall<{item:{id:string}}>(`/${resource}/publication-preview`,"POST",{expectedRevision:revision});expect(preview.status,preview.bodyText).toBe(201);
      const result=await publicationCall<{item:Version}>(`/${resource}/publications`,"POST",{previewId:preview.body.item.id,idempotencyKey:`frozen-${resource}-${revision}`});expect(result.status,result.bodyText).toBe(201);return result.body.item;
    };
    const buildInputs={includeSearchPaths:["include"],defines:{}};
    const created=await call("","POST",{name:"Frozen leaf",members:[{sourceName:"leaf.dtsi",content:'/include/ "node.dtsi"\n'},
      {sourceName:"include/node.dtsi",content:'/ { clock { value = <42>; }; };'}],buildInputs,changeDescription:"Leaf one"});
    const leaf1=await publish(created.body.item.resourceId,1),pin={resourceId:leaf1.resourceId,versionId:leaf1.id,mountPath:"vendor"};
    const rootDraft=await call("","POST",{name:"Frozen owner",sourceName:"main.dtsi",content:'/include/ "vendor/leaf.dtsi"\n',dependencies:[pin],changeDescription:"Owner one"});
    const root1=await publish(rootDraft.body.item.resourceId,1);
    const leafDraft=await call(`/${leaf1.resourceId}/draft`,"POST",{baseVersionId:leaf1.id});
    await call(`/${leaf1.resourceId}/draft`,"PUT",{name:"Frozen leaf",members:leafDraft.body.item.members.map(member=>({...member,content:member.content.replace("42","43")})),buildInputs,changeDescription:"Leaf two",expectedRevision:1});
    const leaf2=await publish(leaf1.resourceId,2);
    const ownerDraft=await call(`/${root1.resourceId}/draft`,"POST",{baseVersionId:root1.id});
    expect(ownerDraft.body.item).toHaveProperty("dependencies",[pin]);
    await call(`/${root1.resourceId}/draft`,"PUT",{name:"Frozen owner",members:ownerDraft.body.item.members,dependencies:[{...pin,versionId:leaf2.id}],changeDescription:"Use exact leaf two",expectedRevision:1});
    const root2=await publish(root1.resourceId,2);
    const result=await publicationCall<{item:{sources:{resourceId:string;memberId:string;before:{sourceName:string;content:string};after:{content:string}}[];dependencies:{before:{versionId:string}[];after:{versionId:string}[]};semantic:{before:string;after:string}}}>(`/${root1.resourceId}/comparison?before=${root1.id}&after=${root2.id}`);
    expect(result.status,result.bodyText).toBe(200);
    expect(result.body.item.sources).toEqual([expect.objectContaining({resourceId:leaf1.resourceId,memberId:leaf1.members.find(member=>member.sourceName==="include/node.dtsi")!.id,before:{sourceName:"vendor/include/node.dtsi",content:'/ { clock { value = <42>; }; };'},after:{sourceName:"vendor/include/node.dtsi",content:'/ { clock { value = <43>; }; };'}})]);
    expect(result.body.item.dependencies.before[0]!.versionId).toBe(leaf1.id);expect(result.body.item.dependencies.after[0]!.versionId).toBe(leaf2.id);
    expect(result.body.item.semantic.before).toContain("value = <42>");expect(result.body.item.semantic.after).toContain("value = <43>");
  });
  it("compares frozen CPP originals with their actual expanded dependency and declared-build semantics",async()=>{
    type Version=import("../contracts/dtoSchemas/sharedDtsi").SharedDtsiVersion;
    type Comparison=import("../contracts/dtoSchemas/sharedDtsi").SharedDtsiComparison;
    const publish=async(resource:string,revision:number)=>{
      const preview=await publicationCall<{item:{id:string}}>(`/${resource}/publication-preview`,"POST",{expectedRevision:revision});expect(preview.status,preview.bodyText).toBe(201);
      const result=await publicationCall<{item:Version}>(`/${resource}/publications`,"POST",{previewId:preview.body.item.id,idempotencyKey:`cpp-compare-${preview.body.item.id}`});expect(result.status,result.bodyText).toBe(201);return result.body.item;
    };
    const members=[{sourceName:"lib/common.dtsi",content:'#include <dt-bindings/power.h>\n/ { battery {\n#if ENABLED\n limit = <POWER_LIMIT>;\n#else\n limit = <99>;\n#endif\n}; };\n'},
      {sourceName:"include/dt-bindings/power.h",content:"#define POWER_LIMIT 37\n"}];
    const leafDraft=await call("","POST",{name:"Compared CPP dependency",members,buildInputs:{includeSearchPaths:["include"],defines:{ENABLED:"1"}},changeDescription:"Original CPP dependency"});
    expect(leafDraft.status,leafDraft.bodyText).toBe(201);const leaf1=await publish(leafDraft.body.item.resourceId,1);
    const ownBuildInputs={includeSearchPaths:["headers"],defines:{ROOT_FLAG:"1"}};
    const original='#include <local.h>\n#include "vendor/lib/common.dtsi"\n/ { context { id = <ROOT_ID>; flag = <ROOT_FLAG>; }; };\n';
    const rootDraft=await call("","POST",{name:"Compared CPP owner",members:[{sourceName:"main.dtsi",content:original},{sourceName:"headers/local.h",content:"#define ROOT_ID 7\n"}],
      dependencies:[{resourceId:leaf1.resourceId,versionId:leaf1.id,mountPath:"vendor"}],buildInputs:ownBuildInputs,changeDescription:"Original owning inputs"});
    expect(rootDraft.status,rootDraft.bodyText).toBe(201);const first=await publish(rootDraft.body.item.resourceId,1);
    expect(first.manifest.buildInputs).toMatchObject(ownBuildInputs);
    expect(first.manifest.buildInputs.preprocessing?.defines).toEqual({ENABLED:"1",ROOT_FLAG:"1"});
    const leafNext=await call(`/${leaf1.resourceId}/draft`,"POST",{baseVersionId:leaf1.id});
    const leafSave=await call(`/${leaf1.resourceId}/draft`,"PUT",{name:leafNext.body.item.name,members:leafNext.body.item.members.map(member=>({...member,content:member.content.replace("37","43")})),
      buildInputs:{includeSearchPaths:["include"],defines:{ENABLED:"1"}},changeDescription:"Header macro changes",expectedRevision:1});expect(leafSave.status,leafSave.bodyText).toBe(200);
    const leaf2=await publish(leaf1.resourceId,2);
    const next=await call(`/${first.resourceId}/draft`,"POST",{baseVersionId:first.id});expect(next.body.item).toMatchObject({buildInputs:ownBuildInputs});
    const saved=await call(`/${first.resourceId}/draft`,"PUT",{name:next.body.item.name,members:next.body.item.members,buildInputs:ownBuildInputs,
      dependencies:[{resourceId:leaf2.resourceId,versionId:leaf2.id,mountPath:"vendor"}],changeDescription:"Exact successor dependency",expectedRevision:1});expect(saved.status,saved.bodyText).toBe(200);
    const second=await publish(first.resourceId,2);
    const compare=await publicationCall<{item:Comparison}>(`/${first.resourceId}/comparison?before=${first.id}&after=${second.id}`);
    expect(compare.status,compare.bodyText).toBe(200);
    expect(compare.body.item.sources).toEqual([expect.objectContaining({resourceId:leaf1.resourceId,memberId:leaf1.members.find(member=>member.sourceName.endsWith("power.h"))!.id,
      before:{sourceName:"vendor/include/dt-bindings/power.h",content:"#define POWER_LIMIT 37\n"},after:{sourceName:"vendor/include/dt-bindings/power.h",content:"#define POWER_LIMIT 43\n"}})]);
    expect(compare.body.item.semantic.before).toContain("limit = <37>");expect(compare.body.item.semantic.after).toContain("limit = <43>");
    expect(compare.body.item.semantic.before).toContain("flag = <1>");expect(compare.body.item.semantic.before).not.toContain("limit = <99>");
    const lastDraft=await call(`/${first.resourceId}/draft`,"POST",{baseVersionId:second.id});
    const changedInputs={...ownBuildInputs,defines:{ROOT_FLAG:"2"}};
    await call(`/${first.resourceId}/draft`,"PUT",{name:lastDraft.body.item.name,members:lastDraft.body.item.members,buildInputs:changedInputs,
      dependencies:[{resourceId:leaf2.resourceId,versionId:leaf2.id,mountPath:"vendor"}],changeDescription:"Only owning macro changes",expectedRevision:1});
    const third=await publish(first.resourceId,2);
    const inputDiff=await publicationCall<{item:Comparison}>(`/${first.resourceId}/comparison?before=${second.id}&after=${third.id}`);
    expect(inputDiff.status,inputDiff.bodyText).toBe(200);expect(inputDiff.body.item.sources).toEqual([]);
    expect(inputDiff.body.item.buildInputs).toEqual({before:ownBuildInputs,after:changedInputs});
    expect(inputDiff.body.item.semantic.before).toContain("flag = <1>");expect(inputDiff.body.item.semantic.after).toContain("flag = <2>");
    expect((await publicationCall<{item:Version}>(`/${first.resourceId}/versions/${first.id}`)).body.item).toEqual(first);
    expect((await publicationCall<{item:Version}>(`/${first.resourceId}/versions/${second.id}`)).body.item.members.find(member=>member.sourceName==="main.dtsi")!.content).toBe(original);
  },120_000);

  it("publishes immutable organization platform versions with exact source and ordered pins", async () => {
    type Platform = import("../contracts/dtoSchemas/dtsPlatformVersions").DtsPlatformVersion;
    const base = "/api/v2/dts-platform-versions";
    const privileges = async (role:string) => (await db.query(`select has_table_privilege($1,'public.dts_platform_versions','SELECT') as read,
      has_table_privilege($1,'public.dts_platform_versions','INSERT') as create,
      has_table_privilege($1,'public.dts_platform_versions','UPDATE,DELETE') as mutate,
      has_function_privilege($1,'public.materialize_dts_platform_config(text,text)','EXECUTE') as materialize`,[role])).rows[0];
    expect(await privileges(roles.api)).toEqual({read:true,create:true,mutate:false,materialize:true});
    expect(await privileges(roles.worker)).toEqual({read:false,create:false,mutate:false,materialize:false});
    expect(await privileges(roles.manager)).toEqual({read:true,create:false,mutate:false,materialize:false});
    const platform = (path = "", body?: unknown, actor = auth) => requestJson<{item:Platform;items:Platform[];total:number}>(server(actor),base + path,
      body === undefined ? {} : {method:"POST",body:JSON.stringify(body)});
    async function pin(name:string) {
      const draft = (await call("", "POST", {name,sourceName:`${name}.dtsi`,content:source,changeDescription:"platform package"})).body.item;
      const start = `/${draft.resourceId}`, preview = (await publicationCall<{item:{id:string}}>(`${start}/publication-preview`,"POST",{expectedRevision:1})).body.item;
      const release = await publicationCall<{item:{id:string}}>(`${start}/publications`,"POST",{previewId:preview.id,idempotencyKey:`publish-${name}`});
      expect(release.status,release.bodyText).toBe(201);
      return {resourceId:draft.resourceId,versionId:release.body.item.id,mountPath:name};
    }
    const pins = [await pin("soc"),await pin("board")];
    const input = {name:"test-platform",configSource:'/dts-v1/;\r\n/include/ "board/board.dtsi"\r\n',pins};
    const first = await platform("",input);
    expect(first.status,first.bodyText).toBe(201);
    expect(first.body.item).toMatchObject({...input,version:1,buildInputs:{includeSearchPaths:[],defines:{}}});
    expect((await platform("",input)).body.item.id).toBe(first.body.item.id);
    const second = await platform("",{...input,pins:[...pins].reverse(),buildInputs:{includeSearchPaths:["soc"],defines:{BOARD:"1"}}});
    expect(second.body.item).toMatchObject({version:2,pins:[...pins].reverse(),buildInputs:{defines:{BOARD:"1"}}});
    expect((await platform(`/${first.body.item.id}`)).body.item).toEqual(first.body.item);
    const list = (await platform("?limit=1")).body;
    expect(list.total).toBe(2);
    expect(list.items[0]?.id).toBe(second.body.item.id);
    expect(list.items[0]).not.toHaveProperty("configSource");
    expect((await platform(`/${first.body.item.id}`,undefined,makeTestAuthContext({organizationId:"org-other-dtsi",userId:"other"}))).status).toBe(404);
    expect((await platform("",{...input,pins:[pins[0],pins[0]]})).status).toBe(400);
    expect((await platform("",{...input,pins:[{...pins[0],versionId:randomUUID()}]})).status).toBe(404);
    await expect(db.query("update public.dts_platform_versions set config_source='changed' where id=$1",[first.body.item.id])).rejects.toThrow(/immutable/u);
    await expect(db.query("insert into public.dts_platform_versions(id,organization_id,name,version,config_source,pins,build_inputs,created_by_user_id) values ($1,'org-other-dtsi','foreign',1,'/ {};',$2,'{}','other')",[randomUUID(),JSON.stringify(pins)])).rejects.toThrow(/same organization/u);
    expect((await db.query("select id from audit_events where kind='dts-platform-version' and target_id=$1",[first.body.item.id])).rows).toHaveLength(1);
    const retired = await call(`/${pins[0]!.resourceId}/lifecycle`,"POST",{state:"retired",expectedLifecycleRevision:1,idempotencyKey:"retire-platform-source"});
    expect(retired.status,retired.bodyText).toBe(200);
    expect((await platform("",{...input,name:"retired-package"})).status).toBe(409);
    expect((await platform(`/${first.body.item.id}`)).body.item.pins).toEqual(pins);
    await db.query("delete from user_role_bindings where id='shared-dtsi-role'");
    try { expect((await platform("",{...input,name:"revoked"})).status).toBe(403); }
    finally { await db.query("insert into user_role_bindings(id,user_id,organization_id,role_id) values ('shared-dtsi-role','user-shared-dtsi','org-shared-dtsi','admin')"); }
  });
  });
});
