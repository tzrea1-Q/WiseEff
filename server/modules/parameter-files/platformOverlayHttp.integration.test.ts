import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import JSZip from "jszip";
import type { TopologyTree } from "../../../src/domain/parameter-topology/types";
import { createWiseEffServer } from "../../app";
import { createPostgresDatabase } from "../../shared/database/client";
import { requestJson } from "../../test/testClient";
import { makeTestAuthContext } from "../../testing/authContext";
import { captureConfigurationSourceState } from "../../testing/parameterCatalog/configurationSource";
import { captureDtsReviewEvidenceStateFixture } from "../../testing/parameterCatalog/dtsObservationSource";
import { installDriverSourceFixture } from "../../testing/parameterCatalog/driverSource";
import { createEphemeralTestDatabase } from "../../testing/testDatabase";
import { loadDtsPlatformMounts } from "../parameter-topology/platformComposition";
import { parseDtsValue } from "../dts";
import { createTrustedRefusalAuditSink } from "../audit/trustedRefusalSink";
import type { DtsPlatformDraft, DtsPlatformDraftRef, DtsPlatformSummary } from "../contracts/dtoSchemas/dtsPlatformVersions";
import { parameterManagedPageResponseSchema, parameterTopologyResponseSchema } from "../contracts/dtoSchemas/dtsStructure";
import type { ProjectIncludeResolution } from "../contracts/dtoSchemas/canonicalMemberAddition";
import type { ProjectSourceArchivePreview, ProjectSourceDraft, ProjectSourceDraftSave } from "../contracts/dtoSchemas/projectSourceDraft";
import { configSetPackageManifestName } from "../contracts/dtoSchemas/configSetPackage";
import { dropLabRuntimeLogins, provisionPublicationRuntimeLogins } from "../catalog-publication/runtime/provisionRuntimeLogins";
import type { ReloadCandidateDto, ReloadRunDto } from "../dts-reload/types";
import { getReloadCandidateRow } from "../dts-reload/repository";
import { rowToCandidate } from "../dts-reload/service";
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
      reloadDefinitionId:"pdef_acme_power_iin_max",
      businessName:"Board power", driverName:"Charging", idempotencyKey:"platform-anchors-driver", reason:"Verify the product board override",
      additionalDrivers: [
        {subjectId:"csub_temperature_cells", compatible:"example,temperature-cells", definition:{propertyKey:"temp_para", itemType:"integer", supportsDtsHotReload:true}},
        {subjectId:"csub_temperature_strings", compatible:"example,temperature-strings", definition:{propertyKey:"temp_para", itemType:"string"}},
        {subjectId:"csub_temperature_spare", compatible:"example,temperature-spare"},
      ]});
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

  it.each(["native", "cpp"] as const)("saves inherited parameter drafts into the product overlay and reviews subsequent edits against the same binding (%s)", async mode => {
    const sharedSource = [
      "/ {",
      '  wireless_charger: wireless_charger { compatible = "acme,power"; iin_max = <36>; };',
      '  secondary { compatible = "acme,power"; iin_max = <27>; };',
      "};",
    ].join("\n");
    const shared = await publish(`Inherited charger settings ${mode}`, [{ sourceName: "huawei_charger.dtsi", content: sharedSource }], "");
    const platform = await call<{ item: Version }>(registry, "POST", { name: `Inherited charger platform ${mode}`, pins: [shared],
      configSource: '/dts-v1/;\n/include/ "huawei_charger.dtsi"\n/ { model = "Board"; compatible = "test,cmm"; };' });
    expect(platform.status, platform.bodyText).toBe(201);
    const boardValue = mode === "cpp" ? "BOARD_ONLY" : "9";
    const macro = mode === "cpp" ? "#define BOARD_ONLY 9\n" : "";
    const boardDeclaration = `board-only = <${boardValue}>;`;
    const overlaySource = `/dts-v1/;\n/plugin/;\n${macro}&wireless_charger { ${boardDeclaration} };\n`;
    async function initialize(product: string) {
      await db.query("insert into projects(id,organization_id,name,code,status) values ($1,$2,$1,$1,'initialized')", [product, org]);
      const set = await createConfigSet(db, home, { projectId: product, name: "Product overlay" });
      const prefix = `/api/v1/projects/${product}/config-sets/${set.id}`;
      const draft = await call<{ item: ProjectSourceDraft }>(`${prefix}/project-sources`);
      const staged = await call<{ item: ProjectSourceDraft }>(`${prefix}/project-sources`, "PUT", { baseDigest: draft.body.item.digest,
        requiredPrivatePaths: [], members: [{ sourceName: "overlay.dts", content: overlaySource, role: "overlay" }] });
      expect(staged.status, staged.bodyText).toBe(200);
      const input = { fileId: staged.body.item.members[0]!.id, role: "overlay", sortOrder: 0,
        projectSourceDraftDigest: staged.body.item.digest, platformBaselineVersionId: platform.body.item.id };
      const preview = await call<{ item: Preview }>(`${prefix}/member-addition/preview`, "POST", input);
      expect(preview.status, preview.bodyText).toBe(200);
      const applied = await call<{ item: { configRevisionId: string } }>(`${prefix}/member-addition/apply`, "POST",
        { ...input, proofToken: preview.body.item.proofToken, reason: "Use shared charger defaults", clientMutationId: randomUUID() });
      expect(applied.status, applied.bodyText).toBe(200);
      const readSources = async () => {
        const exported = await call<ExportConfigSetResult>(`${prefix}/export`);
        expect(exported.status, exported.bodyText).toBe(200);
        return exported.body;
      };
      return { product, setId: set.id, overlayId: input.fileId, revisionId: applied.body.item.configRevisionId, readSources };
    }
    const boardA = await initialize(`inherited-board-a-${mode}`);
    const boardB = await initialize(`inherited-board-b-${mode}`);
    const editor = `inherited-parameter-editor-${mode}`, reviewer = `inherited-parameter-reviewer-${mode}`;
    for (const [id, role] of [[editor, "hardware-user"], [reviewer, "software-committer"]]) {
      await db.query("insert into users(id,organization_id,name,title,is_active) values ($1,$2,$1,'Engineer',true)", [id, org]);
      await db.query("insert into user_role_bindings(id,user_id,organization_id,project_id,role_id) values ($1,$1,$2,$3,$4)", [id, org, boardA.product, role]);
      await db.query("insert into project_members(organization_id,project_id,user_id,roles) values ($1,$2,$3,array[$4]::text[])", [org, boardA.product, id, role]);
    }
    const first = await boardA.readSources(), other = await boardB.readSources();
    const prefix = `/api/v2/projects/${boardA.product}`;
    const readBindings = async (revisionId: string) => {
      const listed = await call<{ items: { id: string; logicalNodeId: string; rawValue: string; sourceFileId: string; sourceOccurrenceId: string }[] }>(
        `${prefix}/parameter-bindings?revisionId=${revisionId}`, "GET", undefined, editor);
      expect(listed.status, listed.bodyText).toBe(200);
      return listed.body.items;
    };
    const bindings = await readBindings(boardA.revisionId);
    const inherited = bindings.find(row => row.rawValue === "<36>")!, sibling = bindings.find(row => row.rawValue === "<27>")!;
    const sharedMember = first.manifest.members.find(member => member.sharedReference?.resourceId === shared.resourceId)!;
    expect(inherited).toMatchObject({ sourceFileId: sharedMember.fileId });
    expect(sibling).toMatchObject({ sourceFileId: sharedMember.fileId });
    const overlayOrigin = async () => (await api.query<{ inherited: boolean; sibling: boolean }>(
      `select parameter_catalog.source_origin_matches($1,$2,$3) as inherited,
              parameter_catalog.source_origin_matches($1,$4,$3) as sibling`,
      [inherited.id, inherited.sourceOccurrenceId, boardA.overlayId, sibling.sourceOccurrenceId])).rows[0];
    let currentRevision = boardA.revisionId, currentOverlay = overlaySource, currentValue = "<36>";
    const bindingPath = `${prefix}/parameter-bindings/${inherited.id}`;
    for (const desired of ["<41>", "<48>"]) {
      const draft = await call<{ item: { draftId: string } }>(`${bindingPath}/drafts`, "POST",
        { baseRevisionId: currentRevision, reason: "Adjust project charger limit", targetValue: parseDtsValue("iin_max", desired).value }, editor);
      expect(draft.status, draft.bodyText).toBe(201);
      const saved = await call(`${prefix}/parameter-value-drafts`, "GET", undefined, editor);
      expect(saved.body).toMatchObject({ items: [expect.objectContaining({ id: draft.body.item.draftId, bindingId: inherited.id, targetValue: desired })] });
      const submitted = await call<{ item: { id: string } }>(`${prefix}/parameter-value-drafts/${draft.body.item.draftId}/submit`,
        "POST", { assignedToUserId: reviewer }, editor);
      expect(submitted.status, submitted.bodyText).toBe(201);
      const change = `${prefix}/parameter-value-change-requests/${submitted.body.item.id}`;
      const diff = await call<{ item: { sourceName: string; before: string; after: string } }>(`${change}/source-diff`, "GET", undefined, reviewer);
      expect(diff.status, diff.bodyText).toBe(200);
      expect(diff.body.item).toMatchObject({ sourceName: "overlay.dts", before: currentOverlay, targetIdentity: { beforeText: currentValue } });
      expect(diff.body.item.after).toContain(boardDeclaration);
      if (mode === "cpp") expect(diff.body.item.after).toContain(macro);
      expect(diff.body.item.after.match(/\biin_max\s*=/g)).toHaveLength(1);
      expect(diff.body.item.after).toContain(desired);
      expect((await boardA.readSources()).files.find(file => file.name === "project/overlay.dts")?.content).toBe(currentOverlay);
      expect(await overlayOrigin()).toEqual({ inherited: currentRevision !== boardA.revisionId, sibling: false });
      const approved = await call(`${change}/review`, "POST", { decision: "approve" }, reviewer);
      expect(approved.status, approved.bodyText).toBe(200);
      expect(await overlayOrigin()).toEqual({ inherited: true, sibling: false });
      const historicalDiff = await call(`${change}/source-diff`, "GET", undefined, reviewer);
      expect(historicalDiff.status, historicalDiff.bodyText).toBe(200);
      expect(historicalDiff.body).toEqual(diff.body);
      currentRevision = (await db.query<{ id: string }>("select id from dts_config_revisions where config_set_id=$1 order by revision_number desc limit 1", [boardA.setId])).rows[0]!.id;
      currentOverlay = diff.body.item.after;
      currentValue = desired;
      const current = await boardA.readSources();
      expect(current.files.find(file => file.name === "project/overlay.dts")?.content).toBe(currentOverlay);
      expect(current.manifest.sourcePackage).toMatchObject({ schemaVersion: "wiseeff-config-set/v3", platformVersionId: platform.body.item.id });
      expect(current.manifest.members.filter(member => member.fileId !== boardA.overlayId)).toEqual(first.manifest.members.filter(member => member.fileId !== boardA.overlayId));
      expect(current.files.filter(file => file.name !== "project/overlay.dts")).toEqual(first.files.filter(file => file.name !== "project/overlay.dts"));
      expect(await readBindings(currentRevision)).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: inherited.id, logicalNodeId: inherited.logicalNodeId, rawValue: desired, sourceFileId: boardA.overlayId }),
        expect.objectContaining({ id: sibling.id, logicalNodeId: sibling.logicalNodeId, rawValue: "<27>", sourceFileId: sharedMember.fileId }),
      ]));
      const reload = await call<{ items: ReloadCandidateDto[] }>(`/api/v1/dts-reload/projects/${boardA.product}/candidates`);
      expect(reload.status, reload.bodyText).toBe(200);
      expect(reload.body.items.find(row => row.bindingId === inherited.id)).toMatchObject({
        nodePath: "/wireless_charger", compatible: "acme,power", baselineValue: desired,
      });
    }
    expect(await readBindings(boardA.revisionId)).toEqual(bindings);
    const untouched = await boardB.readSources();
    expect(untouched.files).toEqual(other.files);
    expect(untouched.manifest.members).toEqual(other.manifest.members);
  }, 120_000);

  it("saves incomplete board sources then atomically applies, renames and removes exact private versions", async () => {
    const set = await createConfigSet(db,home,{projectId,name:"Private source stage"});
    const prefix = `/api/v1/projects/${projectId}/config-sets/${set.id}`;
    const sources = `${prefix}/project-sources`, addition = `${prefix}/member-addition`;
    const published = await call<{item:Version}>(registry, "POST", {name:"Private stage platform", pins:[], configSource:
      '/dts-v1/; / { model="Test"; compatible="test,cmm"; rootparam: power { compatible="acme,power"; }; };'});
    expect(published.status,published.bodyText).toBe(201);
    const get = () => call<{item:ProjectSourceDraft}>(sources);
    const put = (body: ProjectSourceDraftSave) => call<{item:ProjectSourceDraft}>(sources,"PUT",body);
    const select = (draft: ProjectSourceDraft) => ({ fileId:draft.members.find(file => file.role === "overlay")!.id,
      projectSourceDraftDigest:draft.digest, platformBaselineVersionId:published.body.item.id, role:"overlay", sortOrder:0 });
    const preview = (draft: ProjectSourceDraft) => call<{item:Preview}>(`${addition}/preview`,"POST",select(draft));
    const apply = (draft: ProjectSourceDraft, proofToken:string, clientMutationId=randomUUID()) => call<{item:{configRevisionId:string}}>(
      `${addition}/apply`,"POST",{...select(draft),proofToken,clientMutationId,reason:"Review project sources together"});
    const empty = await get();
    expect(empty.status,empty.bodyText).toBe(200);
    expect(empty.body.item).toMatchObject({hasChanges:false,members:[],baseRevisionId:null});
    expect((await call(sources,"GET",undefined,guest)).status).toBe(403);
    expect([403,404]).toContain((await call(sources,"GET",undefined,foreign)).status);
    const overlay = {sourceName:"overlay.dts",role:"overlay" as const,content:'/dts-v1/;\n/plugin/;\n/include/ "power-local.dtsi"\n'};
    const partial = await put({baseDigest:empty.body.item.digest,members:[overlay],requiredPrivatePaths:[]});
    expect(partial.status,partial.bodyText).toBe(200);
    expect((await get()).body.item).toEqual(partial.body.item);
    expect((await preview(partial.body.item)).status).toBe(400);
    expect((await db.query("select id from dts_config_revisions where config_set_id=$1",[set.id])).rows).toEqual([]);
    const edit = {baseDigest:partial.body.item.digest,requiredPrivatePaths:["power-local.dtsi"],members:[
      ...partial.body.item.members,{sourceName:"power-local.dtsi",role:"include" as const,content:"&rootparam { iin_max=<51>; };"}
    ]};
    const full = await put(edit);
    expect(full.status,full.bodyText).toBe(200);
    expect((await put(edit)).body.item.digest).toBe(full.body.item.digest);
    expect((await put({...edit,requiredPrivatePaths:[]})).status).toBe(409);
    const reviewed = await preview(full.body.item);
    expect(reviewed.status,reviewed.bodyText).toBe(200);
    expect((await apply(partial.body.item,reviewed.body.item.proofToken)).status).toBe(409);
    const mutation = randomUUID();
    const readGeneration = async () => (await db.query<{generation:number}>(
      "select project_source_draft_generation::int as generation from dts_config_set where id=$1",[set.id])).rows[0]!.generation;
    const beforeApply = await readGeneration();
    const first = await apply(full.body.item,reviewed.body.item.proofToken,mutation);
    expect(first.status,first.bodyText).toBe(200);
    expect(await readGeneration()).toBe(beforeApply + 1);
    expect((await apply(full.body.item,reviewed.body.item.proofToken,mutation)).body.item).toEqual(first.body.item);
    expect(await readGeneration()).toBe(beforeApply + 1);
    expect((await put(edit)).status).toBe(409);
    const current = await get();
    expect(current.body.item).toMatchObject({baseRevisionId:first.body.item.configRevisionId,hasChanges:false,
      requiredPrivatePaths:["power-local.dtsi"]});
    const source = current.body.item.members.find(file => file.sourceName === "power-local.dtsi")!;
    const root = current.body.item.members.find(file => file.sourceName === "overlay.dts")!;
    const renamed = await put({baseDigest:current.body.item.digest,requiredPrivatePaths:["board/power.dtsi"],members:[
      {...root,content:root.content.replace("power-local.dtsi","board/power.dtsi")}, {...source,sourceName:"board/power.dtsi",content:"&rootparam { iin_max=<62>; };"}
    ]});
    expect(renamed.status,renamed.bodyText).toBe(200);
    const confirmed = await preview(renamed.body.item);
    expect(confirmed.status,confirmed.bodyText).toBe(200);
    const second = await apply(renamed.body.item,confirmed.body.item.proofToken);
    expect(second.status,second.bodyText).toBe(200);
    const history = await db.query<{source_name:string;file_version_id:string}>(`select source_name,file_version_id
      from dts_config_revision_members where file_id=$1 and config_revision_id=any($2::text[]) order by source_name`,
      [source.id,[first.body.item.configRevisionId,second.body.item.configRevisionId]]);
    expect(history.rows.map(row => row.source_name)).toEqual(["board/power.dtsi","power-local.dtsi"]);
    expect(new Set(history.rows.map(row => row.file_version_id)).size).toBe(2);
    const later = (await get()).body.item;
    const remove = await put({baseDigest:later.digest,requiredPrivatePaths:[],members:[
      {...root,content:'/dts-v1/; /plugin/; &rootparam { board_id=<63>; };'}
    ]});
    const finalProof = await preview(remove.body.item);
    expect(finalProof.status,finalProof.bodyText).toBe(200);
    const final = await apply(remove.body.item,finalProof.body.item.proofToken);
    expect(final.status,final.bodyText).toBe(200);
    expect((await db.query("select config_set_id from project_parameter_files where id=$1",[source.id])).rows).toEqual([{config_set_id:null}]);
    expect((await db.query("select file_version_id from dts_config_revision_members where config_revision_id=$1 and file_id=$2",
      [second.body.item.configRevisionId,source.id])).rowCount).toBe(1);
    expect((await db.query(`select parameter_catalog.valid_source_revision_absence_pin(id) as valid from parameter_catalog.project_value_source_pins
      where config_revision_id=$1 and file_id=$2 and value_state='deleted'`,[final.body.item.configRevisionId,source.id])).rows).toEqual([{valid:true}]);
  },120_000);

  it("keeps 205 unknown nodes out of the first platform revision queue until explicitly discovered", async () => {
    const project = "platform-evidence-board";
    await db.query("insert into projects(id,organization_id,name,code,status) values ($1,$2,$1,$1,'initialized')", [project,org]);
    const set = await createConfigSet(db, home, {projectId:project, name:"Example sensor board"});
    const prefix = `/api/v1/projects/${project}/config-sets/${set.id}`;
    const platform = await call<{item:Version}>(registry, "POST", {name:"Example sensor bus", pins:[],
      configSource:'/dts-v1/; / { sensors: sensors {}; };'});
    expect(platform.status,platform.bodyText).toBe(201);
    const draft = await call<{item:ProjectSourceDraft}>(`${prefix}/project-sources`);
    expect(draft.status,draft.bodyText).toBe(200);
    const compatibles = Array.from({length:205}, (_, index) => `example,fixture-sensor-${index}`);
    const nodes = compatibles.map((compatible, index) => `  sensor-${index} { compatible = "${compatible}"; };`);
    const staged = await call<{item:ProjectSourceDraft}>(`${prefix}/project-sources`, "PUT", {
      baseDigest:draft.body.item.digest, requiredPrivatePaths:[], members:[{sourceName:"overlay.dts", role:"overlay",
        content:["/dts-v1/;", "/plugin/;", "&sensors {", ...nodes, "};"].join("\n")}],
    });
    expect(staged.status,staged.bodyText).toBe(200);
    const selection = {fileId:staged.body.item.members[0]!.id, role:"overlay", sortOrder:0,
      platformBaselineVersionId:platform.body.item.id, projectSourceDraftDigest:staged.body.item.digest};
    const evidenceState = () => captureDtsReviewEvidenceStateFixture(db, {organizationId:org, projectId:project});
    const revisions = async () => (await db.query(
      "select id,revision_number,platform_version_id from public.dts_config_revisions where config_set_id=$1", [set.id])).rows;
    const before = await evidenceState();
    expect(before.observations).toEqual([]);
    const preview = await call<{item:Preview}>(`${prefix}/member-addition/preview`, "POST", selection);
    expect(preview.status,preview.bodyText).toBe(200);
    expect(await evidenceState()).toEqual(before);
    expect(await revisions()).toEqual([]);

    const confirmation = {...selection, proofToken:preview.body.item.proofToken, clientMutationId:randomUUID(), reason:"Review the sensor board"};
    const apply = () => call<{item:{configRevisionId:string}}>(`${prefix}/member-addition/apply`, "POST", confirmation);
    const applied = await apply();
    expect(applied.status,applied.bodyText).toBe(200);
    expect(await evidenceState()).toEqual(before);
    const scan = await call<{item:{candidateCount:number;newEvidenceCount:number}}>(
      `/api/v2/projects/${project}/config-sets/${set.id}/revisions/${applied.body.item.configRevisionId}/driver-discovery`, "POST", {});
    expect(scan.status,scan.bodyText).toBe(200);
    expect(scan.body.item).toMatchObject({candidateCount:205,newEvidenceCount:205});
    const after = await evidenceState();
    const observations = new Set(after.observations.map(row => row.id));
    const evidence = after.evidence.filter(row => row.observationId && observations.has(row.observationId));
    expect(observations.size).toBe(compatibles.length);
    expect(after.evidence.length - before.evidence.length).toBe(compatibles.length);
    expect(evidence).toHaveLength(compatibles.length);
    expect(new Set(evidence.map(row => row.observationId))).toEqual(observations);
    expect(new Set(evidence.map(row => row.evidence?.payload.compatible))).toEqual(new Set(compatibles));
    expect(after.items.length - before.items.length).toBe(compatibles.length);
    const firstRevision = [{id:applied.body.item.configRevisionId, revision_number:1, platform_version_id:platform.body.item.id}];
    expect(await revisions()).toEqual(firstRevision);

    const replay = await apply();
    expect(replay.status,replay.bodyText).toBe(200);
    expect(replay.body).toEqual(applied.body);
    expect(await revisions()).toEqual(firstRevision);
    expect(await evidenceState()).toEqual(after);
  },120_000);

  it("preserves source-only compatible values and uses the exact Catalog selectors from a mixed list", async () => {
    const project = "platform-selector-board";
    await db.query("insert into projects(id,organization_id,name,code,status) values ($1,$2,$1,$1,'initialized')", [project,org]);
    const set = await createConfigSet(db, home, {projectId:project, name:"Example selector board"});
    const prefix = `/api/v1/projects/${project}/config-sets/${set.id}`;
    const platform = await call<{item:Version}>(registry, "POST", {name:"Example selector platform", pins:[],
      configSource:"/dts-v1/; / { devices: devices {}; };"});
    expect(platform.status,platform.bodyText).toBe(201);
    const source = `/dts-v1/;
/plugin/;
&devices {
  unmanaged { compatible = "acme,power ", "acme,p*"; iin_max = "private"; };
  mixed { compatible = "acme,power ", "acme,p*", "acme,power", "example,unlisted"; iin_max = <36>; };
  numeric { compatible = <7>; iin_max = "private"; };
};
`;
    const readSource = () => call<{item:ProjectSourceDraft}>(`${prefix}/project-sources`);
    const stage = async (content:string) => {
      const draft = await readSource();
      expect(draft.status,draft.bodyText).toBe(200);
      const staged = await call<{item:ProjectSourceDraft}>(`${prefix}/project-sources`, "PUT", {
        baseDigest:draft.body.item.digest, requiredPrivatePaths:[],
        members:[{id:draft.body.item.members[0]?.id, sourceName:"overlay.dts", role:"overlay", content}],
      });
      expect(staged.status,staged.bodyText).toBe(200);
      return {fileId:staged.body.item.members[0]!.id, role:"overlay", sortOrder:0, platformBaselineVersionId:platform.body.item.id,
        projectSourceDraftDigest:staged.body.item.digest};
    };
    const selection = await stage(source);
    const preview = await call<{item:Preview}>(`${prefix}/member-addition/preview`, "POST", selection);
    expect(preview.status,preview.bodyText).toBe(200);
    const applied = await call<{item:{configRevisionId:string}}>(`${prefix}/member-addition/apply`, "POST", {...selection,
      proofToken:preview.body.item.proofToken, clientMutationId:randomUUID(), reason:"Use the board's exact registered fallback"});
    expect(applied.status,applied.bodyText).toBe(200);
    const saved = await readSource();
    expect(saved.status,saved.bodyText).toBe(200);
    expect(saved.body.item).toMatchObject({baseRevisionId:applied.body.item.configRevisionId, hasChanges:false,
      members:[{sourceName:"overlay.dts", content:source}]});
    const bindings = await call<{items:Array<{definitionId:string; rawValue:string; locator:string}>}>(`/api/v2/projects/${project}/parameter-bindings`);
    expect(bindings.status,bindings.bodyText).toBe(200);
    expect(bindings.body.items).toMatchObject([{definitionId:"pdef_acme_power_iin_max", rawValue:"<36>", locator:"/devices/mixed"}]);
    const activated = await captureDtsReviewEvidenceStateFixture(db, {organizationId:org, projectId:project});
    expect(activated.observations).toHaveLength(1);
    expect(activated.evidence.filter(row => activated.observations.some(observation => observation.id===row.observationId))).toEqual([]);
    const scan = await call<{item:{newEvidenceCount:number}}>(
      `/api/v2/projects/${project}/config-sets/${set.id}/revisions/${applied.body.item.configRevisionId}/driver-discovery`, "POST", {});
    expect(scan.status,scan.bodyText).toBe(200);
    expect(scan.body.item.newEvidenceCount).toBe(1);
    const state = await captureDtsReviewEvidenceStateFixture(db, {organizationId:org, projectId:project});
    const observations = new Set(state.observations.map(row => row.id));
    const evidence = state.evidence.filter(row => row.observationId && observations.has(row.observationId));
    expect(evidence.map(row => row.evidence?.payload.compatible)).toEqual(["example,unlisted"]);
    type Candidate = {compatible:string; candidate:{kind:string; registrationId?:string; reviewItemIds?:string[]}};
    const discovery = await call<{status:string; items:Array<{compatibles:Candidate[]}>}>(
      `/api/v2/organizations/${org}/driver-compatible-discovery?projectId=${project}`);
    expect(discovery.status,discovery.bodyText).toBe(200);
    expect(discovery.body.status,discovery.bodyText).toBe("ready");
    expect(discovery.body.items.flatMap(item => item.compatibles)).toMatchObject([
      {compatible:"acme,power", candidate:{kind:"recognized", registrationId:expect.any(String)}},
      {compatible:"example,unlisted", candidate:{kind:"review-required", reviewItemIds:[expect.any(String)]}},
    ]);

    const invalid = await stage(source.replace("iin_max = <36>", 'iin_max = "invalid"'));
    const rejected = await call<{error:{details:{diagnostics:Array<{code:string; property?:string; node?:string}>}}}>(
      `${prefix}/member-addition/preview`, "POST", invalid);
    expect(rejected.status,rejected.bodyText).toBe(400);
    expect(rejected.body.error.details.diagnostics).toContainEqual(expect.objectContaining({
      code:"definition-value-constraint", node:"/devices/mixed", property:"iin_max",
    }));
  },120_000);

  it("reports all catalog mismatches and independent compiler errors in a platform preview", async () => {
    const boardProjectId = "platform-constraint-diagnostics";
    await db.query("insert into projects(id,organization_id,name,code,status) values ($1,$2,$1,$1,'initialized')", [boardProjectId,org]);
    const set = await createConfigSet(db, home, {projectId:boardProjectId, name:"Platform constraint diagnostics"});
    const prefix = `/api/v1/projects/${boardProjectId}/config-sets/${set.id}`;
    const sourcePath = `${prefix}/project-sources`, addition = `${prefix}/member-addition`;
    const platform = await call<{item:Version}>(registry, "POST", {name:"Constraint diagnostics", pins:[], configSource:[
      "/dts-v1/;",
      '/ { model="Diagnostic board"; compatible="test,board"; #address-cells=<1>; #size-cells=<1>;',
      '  left: charger@1 { compatible="acme,power"; reg=<1 1>; };',
      '  right: charger@2 { compatible="acme,power"; reg=<2 1>; };',
      "};",
    ].join("\n")});
    expect(platform.status,platform.bodyText).toBe(201);
    const readDraft = () => call<{item:ProjectSourceDraft}>(sourcePath);
    async function stage(content:string) {
      const {body} = await readDraft();
      const staged = await call<{item:ProjectSourceDraft}>(sourcePath, "PUT", {
        baseDigest:body.item.digest, requiredPrivatePaths:[], members:[{
          id:body.item.members[0]?.id, sourceName:"overlay.dts", role:"overlay", content,
        }],
      });
      expect(staged.status,staged.bodyText).toBe(200);
      return {fileId:staged.body.item.members[0]!.id, role:"overlay", sortOrder:0,
        projectSourceDraftDigest:staged.body.item.digest, platformBaselineVersionId:platform.body.item.id};
    }
    type Diagnostic = {code:string; sourceName:string; line?:number; node?:string; property?:string; message:string};
    async function reject(left:string, right:string, extraLines:string[] = []) {
      const input = await stage(["/dts-v1/;", "/plugin/;", "&left {", left, "};",
        "&right {", right, ...extraLines, "};"].join("\n"));
      const scope = {organizationId:org, projectId:boardProjectId};
      const before = await captureConfigurationSourceState(db, scope);
      const rejected = await call<{error:{details:{reason?:string; diagnostics:Diagnostic[]}}}>(`${addition}/preview`, "POST", input);
      expect(rejected.status,rejected.bodyText).toBe(400);
      expect(rejected.body).not.toHaveProperty("item");
      expect((await readDraft()).body.item.digest).toBe(input.projectSourceDraftDigest);
      expect(await captureConfigurationSourceState(db, scope)).toMatchObject({
        bindings:before.bindings, values:before.values, pins:before.pins, revisions:before.revisions,
        members:before.members, files:before.files, versions:before.versions,
      });
      return rejected.body.error.details;
    }
    function checkConstraints(diagnostics:Diagnostic[]) {
      const constraints = diagnostics.filter(issue => issue.code === "definition-value-constraint");
      expect(constraints).toHaveLength(2);
      for (const [node,line,actual] of [["/charger@1",4,"true"],["/charger@2",7,"fast"]] as const) {
        const issue = constraints.find(row => row.node === node);
        expect(issue).toMatchObject({sourceName:"overlay.dts",line,property:"iin_max"});
        expect(issue!.message).toContain("iin_max");
        expect(issue!.message).toContain("整数");
        expect(issue!.message).toContain(actual);
      }
    }

    const first = await reject("iin_max;", 'iin_max = "fast";', ["phandle = <1 2>;"]);
    checkConstraints(first.diagnostics);
    expect(first.diagnostics).toContainEqual(expect.objectContaining({sourceName:"overlay.dts",line:8,
      message:expect.stringContaining("bad length (8) phandle property")}));

    const valid = await stage(`/dts-v1/;
/plugin/;
&left {
  iin_max = <42>;
  #address-cells = <1>; #size-cells = <0>;
  bk96285@33 { compatible = "bk,bk96285"; reg = <0x33>; temp_para = <0 100 5000 10 100 999 1500 0>; };
  mt5788@2B { compatible = "mt,mt5788"; reg = <0x2b>; temp_para = <0 100 5000 10 100 999 3000 0>; };
  slot2_wl2868c_regulators@2f {
    compatible = "qcom,slot2_wl2868c"; reg = <0x2f>;
    slot2_wl2868c_ldo1@0x03 { reg = /bits/ 16 <0x03>; regulator-name = "slot2_wl2868c_l1"; };
  };
};`);
    const reviewed = await call<{item:Preview}>(`${addition}/preview`, "POST", valid);
    expect(reviewed.status,reviewed.bodyText).toBe(200);
    const applied = await call(`${addition}/apply`, "POST", {...valid, proofToken:reviewed.body.item.proofToken,
      clientMutationId:randomUUID(), reason:"Establish one bound charging limit"});
    expect(applied.status,applied.bodyText).toBe(200);
    const revised = await reject("iin_max;", 'iin_max = "fast";');
    checkConstraints(revised.diagnostics);
    expect(revised.reason).toBe("definition-value-constraint");
    const malformed = await reject("iin_max = [zz];", "iin_max;");
    expect(malformed.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({code:"dts-property-value",sourceName:"overlay.dts",line:4,node:"/charger@1",property:"iin_max"}),
      expect.objectContaining({code:"definition-value-constraint",sourceName:"overlay.dts",line:7,node:"/charger@2",property:"iin_max"}),
    ]));
    const syntax = await reject("bad_left = ;", "bad_right = ;");
    expect(syntax.diagnostics.filter(issue => issue.code === "source-syntax")).toEqual([
      expect.objectContaining({sourceName:"overlay.dts",line:4,message:expect.stringContaining("缺少值")}),
      expect.objectContaining({sourceName:"overlay.dts",line:7,message:expect.stringContaining("缺少值")}),
    ]);
  },120_000);

  it("checks homonymous vendor properties on their own registered subjects and keeps other properties unmanaged", async ({ annotate }) => {
    const scopedProjectId = "platform-subject-scoped";
    await db.query("insert into projects(id,organization_id,name,code,status) values ($1,$2,$1,$1,'initialized')", [scopedProjectId,org]);
    const set = await createConfigSet(db, home, {projectId:scopedProjectId, name:"Subject-scoped platform"});
    const prefix = `/api/v1/projects/${scopedProjectId}/config-sets/${set.id}`;
    const platform = await call<{item:Version}>(registry, "POST", {name:"Subject-scoped vendor properties", pins:[], configSource:`/dts-v1/;
/ {
  cells: cell-table { compatible = "example,temperature-cells"; };
  strings: text-table { compatible = "example,temperature-strings"; };
  spare: spare-table { compatible = "example,temperature-spare"; };
  receiver: receiver { compatible = "mt,mt5788"; };
};`});
    expect(platform.status,platform.bodyText).toBe(201);
    async function stage(cells:string, strings:string) {
      const sourcePath = `${prefix}/project-sources`;
      const draft = (await call<{item:ProjectSourceDraft}>(sourcePath)).body.item;
      const content = `/dts-v1/;
/plugin/;
&cells { temp_para = ${cells}; };
&strings { temp_para = ${strings}; };
&spare { temp_para = [ff 00 81]; };
&receiver {
  unmanaged_calibration = [ff 00 81];
  channel@4 { reg = /bits/ 16 <4>; };
};`;
      const staged = await call<{item:ProjectSourceDraft}>(sourcePath,"PUT",{baseDigest:draft.digest, requiredPrivatePaths:[],
        members:[{id:draft.members[0]?.id, sourceName:"overlay.dts", role:"overlay", content}]});
      expect(staged.status,staged.bodyText).toBe(200);
      return {fileId:staged.body.item.members[0]!.id, role:"overlay", sortOrder:0,
        projectSourceDraftDigest:staged.body.item.digest, platformBaselineVersionId:platform.body.item.id};
    }
    type Issue = {code:string; severity:string; node?:string; property?:string; line?:number; sourceName:string; message:string};
    const rejected = await call<{error:{details:{diagnostics:Issue[]}}}>(`${prefix}/member-addition/preview`, "POST",
      await stage('"007"', "<7>"));
    expect(rejected.status,rejected.bodyText).toBe(400);
    const errors = rejected.body.error.details.diagnostics.filter(issue => issue.severity === "error");
    expect(errors,rejected.bodyText).toHaveLength(2);
    for (const [node,line] of [["/cell-table",3],["/text-table",4]] as const) {
      expect(errors).toContainEqual(expect.objectContaining({code:"definition-value-constraint", node, property:"temp_para", sourceName:"overlay.dts", line}));
    }

    const singletons = await call(`${prefix}/member-addition/preview`, "POST", await stage("<7>", '"007"'));
    expect(singletons.status,singletons.bodyText).toBe(200);
    const input = await stage("<0 100 5000 10>", '"007", "5000"');
    const preview = await call<{item:Preview & {diagnostics:Issue[]}}>(`${prefix}/member-addition/preview`, "POST", input);
    expect(preview.status,preview.bodyText).toBe(200);
    expect(preview.body.item.diagnostics.some(issue => /temp_para|unmanaged_calibration/.test(issue.message))).toBe(false);
    const applied = await call<{item: {configRevisionId: string}}>(`${prefix}/member-addition/apply`, "POST", {...input,
      proofToken:preview.body.item.proofToken, clientMutationId:randomUUID(), reason:"Review each driver's own temperature table"});
    expect(applied.status,applied.bodyText).toBe(200);
    // A focus refresh can reuse the exact preview even after provisional IDs
    // have become persisted members. It must not re-read individual objects.
    const getSource = vi.spyOn(store, "get");
    try {
      const background = await requestJson<{ item: { gateToken: string } | null }>(
        createWiseEffServer({ db: api, objectStore: store }), `${prefix}/release-readiness`, {
          method: "GET", headers: { "x-wiseeff-user": home.user.id, "x-wiseeff-cached-only": "1" }
        });
      expect(background.status, background.bodyText).toBe(200);
      expect(background.body.item?.gateToken, background.bodyText).toBeTruthy();
      expect(getSource).not.toHaveBeenCalled();
      const explicit = await call<{item:{gateToken:string}}>(`${prefix}/release-readiness`);
      expect(explicit.status, explicit.bodyText).toBe(200);
      expect(explicit.body.item.gateToken).toEqual(background.body.item?.gateToken);
      expect(getSource).toHaveBeenCalled();
    } finally { getSource.mockRestore(); }
    const saved = await call<{item:ProjectSourceDraft}>(`${prefix}/project-sources`);
    expect(saved.body.item.members[0]?.content).toContain("&spare { temp_para = [ff 00 81]; };");
    expect(saved.body.item.members[0]?.content).toContain("reg = /bits/ 16 <4>;");
    const bindings = await call<{items:Array<{id:string; definitionId:string; effectiveValue:unknown}>}>(
      `/api/v2/projects/${scopedProjectId}/parameter-bindings`);
    expect(bindings.status,bindings.bodyText).toBe(200);
    expect(bindings.body.items).toHaveLength(2);
    expect(bindings.body.items).toEqual(expect.arrayContaining([
      expect.objectContaining({definitionId:"pdef_csub_temperature_cells_temp_para", rawValue:"<0 100 5000 10>",
        effectiveValue:expect.objectContaining({kind:"cells"})}),
      expect.objectContaining({definitionId:"pdef_csub_temperature_strings_temp_para",
        effectiveValue:expect.objectContaining({kind:"strings", values:["007","5000"]})}),
    ]));

    const reload = `/api/v1/dts-reload/projects/${scopedProjectId}`;
    const candidates = await call<{items:ReloadCandidateDto[]}>(`${reload}/candidates`);
    expect(candidates.status, candidates.bodyText).toBe(200);
    expect(candidates.body.items).toEqual([expect.objectContaining({
      propertyKey:"temp_para", nodePath:"/cell-table", debuggable:true,
      bindingId:bindings.body.items.find(row => row.definitionId === "pdef_csub_temperature_cells_temp_para")!.id,
    })]);
    const stringBinding = bindings.body.items.find(row => row.definitionId === "pdef_csub_temperature_strings_temp_para")!;
    const row = await getReloadCandidateRow(db, {organizationId:org, projectId:scopedProjectId, bindingId:stringBinding.id});
    const {candidate} = rowToCandidate(row!);
    const denied = await call(`${reload}/runs`, "POST", { targets:[{
      ...candidate.protectedReferencePin, ...candidate.writebackSourcePin,
      bindingId:stringBinding.id, debugValue:'"100", "200"',
    }] });
    expect(denied.status, denied.bodyText).toBe(400);
    expect(denied.body).toMatchObject({error:{code:"VALIDATION_FAILED",
      details:{bindingId:stringBinding.id, blockReason:"definition-does-not-support-reload"}}});

    type EffectiveTree = Extract<TopologyTree, {view: "effective"}>;
    const topology = `/api/v2/projects/${scopedProjectId}/config-sets/${set.id}/revisions/${applied.body.item.configRevisionId}/topology`;
    const [full, managed] = await Promise.all([
      call<{item: EffectiveTree}>(topology),
      call<{item: EffectiveTree}>(`${topology}?scope=managed`),
    ]);
    expect(full.status, full.bodyText).toBe(200);
    expect(managed.status, managed.bodyText).toBe(200);
    expect(parameterTopologyResponseSchema.parse(managed.body)).toEqual(managed.body);
    expect(parameterTopologyResponseSchema.parse(full.body)).toEqual(full.body);
    expect(full.body.item.nodes).toHaveLength(6);
    expect(full.body.item.nodes.flatMap(node => node.effects)).toHaveLength(9);
    expect(managed.body.item.nodes.map(node => node.locator).sort()).toEqual(["/", "/cell-table", "/text-table"]);
    expect(managed.body.item.nodes.flatMap(node => node.effects.map(effect => effect.propertyName))).toEqual(["temp_para", "temp_para"]);
    const pages = `/api/v2/projects/${scopedProjectId}/config-sets/${set.id}/revisions`;
    const page = (id: string, offset: number) => call<{item: {
      tree: EffectiveTree; total: number; offset: number; bindings: typeof bindings.body.items;
    }}>(`${pages}/${id}/managed-page?offset=${offset}&limit=1&organizationId=${encodeURIComponent(org)}`);
    const first = await page("current", 0);
    expect(first.status, first.bodyText).toBe(200);
    const pinned = first.body.item.tree.revisionId;
    expect(pinned).toBe(applied.body.item.configRevisionId);
    const second = await page(pinned, 1);
    expect(second.status, second.bodyText).toBe(200);
    for (const [offset, response] of [first, second].entries()) {
      expect(parameterManagedPageResponseSchema.parse(response.body)).toEqual(response.body);
      const item = response.body.item;
      expect(item).toMatchObject({ offset, total: 2, tree: { revisionId: pinned, scope: "managed", projectId: scopedProjectId } });
      expect(item.bindings).toHaveLength(1);
      expect(item.tree.nodes).toHaveLength(2);
      expect(item.tree.nodes.flatMap(node => node.effects)).toHaveLength(1);
      expect(item.bindings[0]).toEqual([...bindings.body.items].sort((a,b) => a.id.localeCompare(b.id))[offset]);
    }
    expect((await page(pinned, 2)).body.item).toMatchObject({total:2, offset:2, bindings:[], tree:{nodes:[]}});
    expect((await page("unknown-revision", 0)).status).toBe(404);
    expect((await call(`${pages.replace(scopedProjectId, projectId)}/${pinned}/managed-page`)).status).toBe(404);
    const fullBytes = Buffer.byteLength(full.bodyText);
    const managedBytes = Buffer.byteLength(managed.bodyText);
    expect(managedBytes).toBeLessThan(fullBytes);
    await annotate(`Full topology ${fullBytes} bytes, managed topology ${managedBytes} bytes, ${bindings.body.items.length} bindings.`);
  },120_000);

  it("creates a second private source revision after validating its platform predecessor", async () => {
    const set = await createConfigSet(db, home, {projectId,name:"Validated board source"});
    const prefix = `/api/v1/projects/${projectId}/config-sets/${set.id}`;
    const sources = `${prefix}/project-sources`;
    const read = () => call<{item:ProjectSourceDraft}>(sources);
    const shared = await publish("Validated board pins",[{sourceName:"board/pin.dtsi",content:"/ { platform-pin {}; };"}],"");
    const platform = await call<{item:Version}>(registry,"POST",{name:"Validated private platform",pins:[shared],configSource:
      '/dts-v1/;\n/include/ "board/pin.dtsi"\n/ { model="Test board"; compatible="wiseeff,test-board"; #address-cells=<1>; #size-cells=<1>; board: options {}; receiver { compatible="mt,mt5788"; private_calibration=[ff 00 81]; }; };'});
    expect(platform.status,platform.bodyText).toBe(201);
    const saveAndApply = async (current:ProjectSourceDraft, members:ProjectSourceDraftSave["members"]) => {
      const staged = await call<{item:ProjectSourceDraft}>(sources,"PUT",{
        baseDigest:current.digest,members,requiredPrivatePaths:["board/pin.dtsi"]});
      expect(staged.status,staged.bodyText).toBe(200);
      const input = {fileId:staged.body.item.members.find(file=>file.role==="overlay")!.id,role:"overlay",sortOrder:0,
        platformBaselineVersionId:platform.body.item.id,projectSourceDraftDigest:staged.body.item.digest};
      const preview = await call<{item:Preview}>(`${prefix}/member-addition/preview`,"POST",input);
      expect(preview.status,preview.bodyText).toBe(200);
      const confirmed = await call<{item:{configRevisionId:string}}>(`${prefix}/member-addition/apply`,"POST",{
        ...input,proofToken:preview.body.item.proofToken,clientMutationId:randomUUID(),reason:"Update validated project source"});
      expect(confirmed.status,confirmed.bodyText).toBe(200);
      return confirmed.body.item.configRevisionId;
    };
    const first = await saveAndApply((await read()).body.item,[
      {sourceName:"overlay.dts",role:"overlay",content:'/dts-v1/;\n/plugin/;\n/include/ "board/pin.dtsi"\n'},
      {sourceName:"board/pin.dtsi",role:"include",content:'&board { status="okay"; };'},
    ]);
    const validation = await call<{item:{status:string}}>(`/api/v2/projects/${projectId}/config-revisions/${first}/validate`,"POST",{});
    expect(validation.status,validation.bodyText).toBe(200);
    expect(validation.body.item.status,validation.bodyText).toBe("passed");
    const readiness = await call<{item:{gateToken:string}}>(`${prefix}/release-readiness`);
    expect(readiness.status,readiness.bodyText).toBe(200);
    const snapshot = await call<{item:{id:string}}>(`${prefix}/baselines`,"POST",{
      name:"Validated board pins",gateToken:readiness.body.item.gateToken});
    expect(snapshot.status,snapshot.bodyText).toBe(201);
    const frozenSnapshot = async () => (await db.query<{source_snapshot:{configRevisionId:string}}>(
      "select source_snapshot from public.dts_release_baseline where id=$1",[snapshot.body.item.id])).rows[0]!.source_snapshot;
    const originalSnapshot = await frozenSnapshot();
    expect(originalSnapshot).toMatchObject({configRevisionId:first});
    const current = (await read()).body.item;
    expect(current).toMatchObject({hasChanges:false,baseRevisionId:first,requiredPrivatePaths:["board/pin.dtsi"]});
    const second = await saveAndApply(current,current.members.map(file=> file.role==="include"
      ? {...file,content:'&board { status="disabled"; };'} : file));
    const revisions = await db.query<{id:string;status:string}>(`select id,status from public.dts_config_revisions
      where config_set_id=$1 order by revision_number`,[set.id]);
    expect(revisions.rows).toEqual([{id:first,status:"validated"},{id:second,status:"resolved"}]);
    expect((await read()).body.item).toMatchObject({hasChanges:false,baseRevisionId:second,
      members:expect.arrayContaining([expect.objectContaining({sourceName:"board/pin.dtsi",content:'&board { status="disabled"; };'})])});
    const currentValidation = await call<{item:{status:string}}>(`/api/v2/projects/${projectId}/config-revisions/${second}/validate`,"POST",{});
    expect(currentValidation.body.item.status,currentValidation.bodyText).toBe("passed");
    const baselinePath = `/api/v1/projects/${projectId}/baselines/${snapshot.body.item.id}`;
    const review = await call<{item:{canonical:{canRestore:boolean;sourceConfigRevisionId:string;proofToken:string}}}>(`${baselinePath}/restore-preview`);
    expect(review.status,review.bodyText).toBe(200);
    expect(review.body.item.canonical).toMatchObject({canRestore:true,sourceConfigRevisionId:first});
    const confirmation = {sourceConfigRevisionId:first,proofToken:review.body.item.canonical.proofToken,
      confirmCompositionChanges:true,reason:"Restore verified pins",clientMutationId:randomUUID()};
    expect((await call(`${baselinePath}/rollback`,"POST",confirmation,guest)).status).toBe(403);
    expect([403,404]).toContain((await call(`${baselinePath}/rollback`,"POST",confirmation,foreign)).status);
    const restore = await call<{item:{configRevisionId:string}}>(`${baselinePath}/rollback`,"POST",confirmation);
    expect(restore.status,restore.bodyText).toBe(200);
    const restored = restore.body.item.configRevisionId;
    expect((await read()).body.item).toMatchObject({baseRevisionId:restored,requiredPrivatePaths:["board/pin.dtsi"],
      members:expect.arrayContaining([expect.objectContaining({sourceName:"board/pin.dtsi",content:'&board { status="okay"; };'})])});
    const historicalOrigins = async (id:string) => (await db.query<{include_resolutions:ProjectIncludeResolution[]}>(
      "select include_resolutions from public.dts_config_revisions where id=$1",[id])).rows[0]!.include_resolutions;
    for (const revision of [first,restored]) expect(await historicalOrigins(revision)).toEqual(expect.arrayContaining([
      expect.objectContaining({sourceName:"config.dts",requestedPath:"board/pin.dtsi",origin:"platform",versionId:shared.versionId}),
      expect.objectContaining({sourceName:"overlay.dts",requestedPath:"board/pin.dtsi",origin:"project"}),
    ]));
    expect(await frozenSnapshot()).toEqual(originalSnapshot);
  },120_000);

  it("serializes conflicting drafts, rejects foreign file identities and discards only a reviewed generation", async () => {
    const set = await createConfigSet(db,home,{projectId,name:"Concurrent private drafts"});
    const path = `/api/v1/projects/${projectId}/config-sets/${set.id}/project-sources`;
    const original = await call<{item:ProjectSourceDraft}>(path);
    for (const file of [{id:"outside-this-configuration",sourceName:"pin.dtsi"}, {sourceName:"../escape.dtsi"}]) {
      const denied = await call(path,"PUT",{baseDigest:original.body.item.digest,
        members:[{...file,content:"",role:"include"}],requiredPrivatePaths:[]});
      expect(denied.status,denied.bodyText).toBe(400);
    }
    const requests = ["one.dtsi","two.dtsi"].map(sourceName => ({
      baseDigest:original.body.item.digest,members:[{sourceName,content:"/* pending */",role:"include"}],requiredPrivatePaths:[] }));
    const save = (body:typeof requests[number]) => call<{item:ProjectSourceDraft}>(path,"PUT",body);
    const writes = await Promise.all(requests.map(save));
    expect(writes.map(res=>res.status).sort()).toEqual([200,409]);
    const index = writes.findIndex(res=>res.status===200);
    const accepted = writes[index]!.body.item, acceptedRequest = requests[index]!;
    expect((await save(acceptedRequest)).body.item).toEqual(accepted);
    const stale = await call(path,"DELETE",{baseDigest:original.body.item.digest});
    expect(stale.status,stale.bodyText).toBe(409);
    const discarded = await call<{item:ProjectSourceDraft}>(path,"DELETE",{baseDigest:accepted.digest});
    expect(discarded.status,discarded.bodyText).toBe(200);
    expect(discarded.body.item.digest).not.toBe(original.body.item.digest);
    expect(discarded.body.item).toEqual({...original.body.item,digest:discarded.body.item.digest});
    expect((await save(acceptedRequest)).status).toBe(409);
    expect((await call<{item:ProjectSourceDraft}>(path)).body.item).toEqual(discarded.body.item);
    const emptyDiscard = await call<{item:ProjectSourceDraft}>(path,"DELETE",{baseDigest:discarded.body.item.digest});
    expect(emptyDiscard.body.item).toEqual(discarded.body.item);
    const next = {...acceptedRequest, baseDigest:discarded.body.item.digest};
    const nextWrite = await save(next);
    expect(nextWrite.status,nextWrite.bodyText).toBe(200);
    expect(nextWrite.body.item.digest).not.toBe(accepted.digest);
    expect((await save(next)).body.item).toEqual(nextWrite.body.item);
    expect((await save(acceptedRequest)).status).toBe(409);
    expect((await call(path,"DELETE",{baseDigest:accepted.digest})).status).toBe(409);
    expect((await call<{item:ProjectSourceDraft}>(path)).body.item).toEqual(nextWrite.body.item);
  });

  it("preflights two projects against the same frozen platform and each product's six private sources", async () => {
    const common = await publish("Private fixture common", [{sourceName:"pin.dtsi",content:"/ { common-pin {}; };"}], "");
    const chip = await publish("Private fixture chip", [
      {sourceName:"pin.dtsi",content:"/ { platform-pin {}; };"},
      {sourceName:"overlay.dts",content:"/ { unused-platform-file {}; };"}
    ], "");
    const baseline = await call<{item:Version}>(registry,"POST",{name:"Six board sources platform",pins:[common,chip],
      configSource:'/dts-v1/;\n/include/ "pin.dtsi"\n/ { model="Board"; compatible="test,cmm"; soc { rootparam: power { compatible="acme,power"; }; }; };'});
    expect(baseline.status,baseline.bodyText).toBe(201);
    const names = ["overlay_battery.dtsi","pin.dtsi","modem_pin.dtsi","lcdkit3.0/default/devkit_lcd_kit.dtsi",
      "lcdkit3.0/cmm/devkit_lcd_kit.dtsi","hi11xx_connectivity_dto.dtsi"];
    const overlay = ["/dts-v1/;","/plugin/;",...names.map(path => `/include/ "${path}"`),""].join("\n");
    const results: Array<{fileId:string; revisionId:string}> = [];
    for (const [project, value] of [["product-a",53],["product-b",72]] as const) {
      await db.query("insert into projects(id,organization_id,name,code,status) values ($1,$2,$1,$1,'initialized')",[project,org]);
      const set = await createConfigSet(db,home,{projectId:project,name:"Review sources"});
      const prefix = `/api/v1/projects/${project}/config-sets/${set.id}`;
      const read = await call<{item:ProjectSourceDraft}>(`${prefix}/project-sources`);
      const draft = await call<{item:ProjectSourceDraft}>(`${prefix}/project-sources`,"PUT",{baseDigest:read.body.item.digest,
        requiredPrivatePaths:names,members:[{sourceName:"overlay.dts",content:overlay,role:"overlay"},
          ...names.map((sourceName,index) => ({sourceName,role:"include",
            content: `&rootparam { ${sourceName === "pin.dtsi" ? "iin_max" : "fixture-" + index}=<${value}>; };`}))]});
      expect(draft.status,draft.bodyText).toBe(200);
      const productPin = draft.body.item.members.find(file => file.sourceName === "pin.dtsi")!;
      const input = {fileId:draft.body.item.members.find(file => file.role === "overlay")!.id,role:"overlay",sortOrder:0,
        projectSourceDraftDigest:draft.body.item.digest,platformBaselineVersionId:baseline.body.item.id};
      const preview = await call<{item:Preview & {includeResolutions?:{sourceName:string;targetSourceName:string;origin:string;targetFileId:string}[]}}>(
        `${prefix}/member-addition/preview`,"POST",input);
      expect(preview.status,preview.bodyText).toBe(200);
      expect(preview.body.item.includeResolutions).toEqual(expect.arrayContaining([
        expect.objectContaining({sourceName:"config.dts",line:2,requestedPath:"pin.dtsi",origin:"platform",versionId:chip.versionId}),
        ...draft.body.item.members.filter(file=>file.role==="include").map(file=>expect.objectContaining({
          sourceName:"overlay.dts",line:names.indexOf(file.sourceName)+3,requestedPath:file.sourceName,origin:"project",targetFileId:file.id
        }))
      ]));
      const applied = await call<{item:{configRevisionId:string}}>(`${prefix}/member-addition/apply`,"POST",{...input,
        proofToken:preview.body.item.proofToken,clientMutationId:randomUUID(),reason:"Verify per-project parameter provenance"});
      expect(applied.status,applied.bodyText).toBe(200);
      const revisionId = applied.body.item.configRevisionId;
      const summary = await call(`/api/v2/projects/${project}/config-sets/${set.id}/revisions/${revisionId}/topology?scope=managed`);
      expect(summary.body).toMatchObject({item:{primaryDtsSource:{fileId:input.fileId,sourceName:"overlay.dts"}}});
      const graph = await call<{item:TopologyTree}>(`/api/v2/projects/${project}/config-sets/${set.id}/revisions/${revisionId}/topology`);
      expect(graph.status,graph.bodyText).toBe(200);
      const tree: TopologyTree = graph.body.item;
      if (tree.view !== "effective") throw new Error("Expected an effective project device tree");
      const nodes = tree.nodes.map(node=>node.locator);
      expect(nodes).toContain("/platform-pin");
      expect(nodes).not.toContain("/common-pin");
      expect(tree.nodes.find(node=>node.locator==="/soc/power")?.effects.filter(row=>row.propertyName==="iin_max").at(-1))
        .toMatchObject({source:{fileId:productPin.id}});
      const reload = `/api/v1/dts-reload/projects/${project}`;
      const available = await call<{items:ReloadCandidateDto[]}>(`${reload}/candidates`);
      const target = available.body.items.find(row=>row.propertyKey==="iin_max");
      expect(target).toMatchObject({nodePath:"/soc/power",baselineValue:`<${value}>`,debuggable:true,protectedReferencePin:{configRevisionId:revisionId}});
      const run = await call<{item:ReloadRunDto}>(`${reload}/runs`,"POST",{targets:[{
        ...target!.protectedReferencePin,...target!.writebackSourcePin,bindingId:target!.bindingId,debugValue:"<68>"}]});
      expect(run.status,run.bodyText).toBe(201);
      expect(run.body.item.status,JSON.stringify(run.body.item.diagnostics)).toBe("validated");
      expect(run.body.item.artifact?.sha256).toBeTruthy();
      const exported = await call<ExportConfigSetResult>(`${prefix}/export`);
      expect(exported.status,exported.bodyText).toBe(200);
      if (project === "product-b") {
        const mismatched = await call<{error:{code:string}}>(`/api/v1/projects/product-a/config-sets/${set.id}/export`);
        expect(mismatched.status, mismatched.bodyText).toBe(404);
        expect(mismatched.body.error.code).toBe("NOT_FOUND");
        expect(mismatched.body).not.toHaveProperty("files");
      }
      expect(exported.body.manifest.validation?.ok).toBe(true);
      expect(exported.body.manifest.sourcePackage).toMatchObject({schemaVersion:"wiseeff-config-set/v3",platformVersionId:baseline.body.item.id,
        includeResolutions:expect.arrayContaining([expect.objectContaining({origin:"project",sourceName:"overlay.dts",targetFileId:productPin.id})])});
      const archive = new JSZip();
      archive.file(configSetPackageManifestName, JSON.stringify(exported.body.manifest));
      for (const file of exported.body.files) archive.file(file.name,file.content,{createFolders:false});
      const restoredSet = await createConfigSet(db,home,{projectId:project,name:"Round-trip project sources"});
      const restore = `/api/v1/projects/${project}/config-sets/${restoredSet.id}/project-sources`;
      const inspected = await call<ProjectSourceArchivePreview>(`${restore}/archive-preview`,"POST",{archive:{
        name:"complete.zip",contentBase64:await archive.generateAsync({type:"base64"})}});
      expect(inspected.status,inspected.bodyText).toBe(200);
      expect(inspected.body.platformVersionId).toBe(baseline.body.item.id);
      expect(inspected.body.ignored).toHaveLength(4);
      const empty = await call<{item:ProjectSourceDraft}>(restore);
      const saved = await call<{item:ProjectSourceDraft}>(restore,"PUT",{baseDigest:empty.body.item.digest,
        members:inspected.body.members,requiredPrivatePaths:inspected.body.requiredPrivatePaths});
      expect(saved.status,saved.bodyText).toBe(200);
      expect(saved.body.item.baseRevisionId).toBeNull();
      expect(new Set(saved.body.item.requiredPrivatePaths)).toEqual(new Set(names));
      expect(new Map(saved.body.item.members.map(row=>[row.sourceName,row.content])))
        .toEqual(new Map(draft.body.item.members.map(row=>[row.sourceName,row.content])));
      if (project === "product-a") {
        const snapshots = () => db.query(`select s.file_id,s.file_version_id,s.reference_id from project_shared_dtsi_snapshots s
          join project_shared_dtsi_references r on r.id=s.reference_id where r.config_set_id=$1 order by s.file_id`, [set.id]);
        const before = (await snapshots()).rows;
        expect(before).toHaveLength(3);
        const current = (await call<{item:ProjectSourceDraft}>(`${prefix}/project-sources`)).body.item;
        const missing = await call<{item:ProjectSourceDraft}>(`${prefix}/project-sources`,"PUT",{baseDigest:current.digest,
          members:current.members.filter(file=>file.id!==productPin.id),requiredPrivatePaths:names});
        const missingPreview = await call(`${prefix}/member-addition/preview`,"POST",{...input,projectSourceDraftDigest:missing.body.item.digest});
        expect(missingPreview.status,missingPreview.bodyText).toBe(400);
        expect(missingPreview.bodyText).toContain("pin.dtsi");
        const edited = await call<{item:ProjectSourceDraft}>(`${prefix}/project-sources`,"PUT",{baseDigest:missing.body.item.digest,
          members:current.members.map(file => file.id === productPin.id ? {...file,content:"&rootparam { iin_max=<54>; };"} : file),
          requiredPrivatePaths:names});
        expect(edited.status,edited.bodyText).toBe(200);
        const update = {...input,projectSourceDraftDigest:edited.body.item.digest};
        const review = await call<{item:Preview}>(`${prefix}/member-addition/preview`,"POST",update);
        expect(review.status,review.bodyText).toBe(200);
        const next = await call(`${prefix}/member-addition/apply`,"POST",{...update,proofToken:review.body.item.proofToken,
          clientMutationId:randomUUID(),reason:"Update only the project pin"});
        expect(next.status,next.bodyText).toBe(200);
        expect((await snapshots()).rows).toEqual(before);
      }
      results.push({fileId:productPin.id,revisionId});
    }
    expect(results[0]!.fileId).not.toBe(results[1]!.fileId);
    expect(results[0]!.revisionId).not.toBe(results[1]!.revisionId);
  },120_000);

  it("purges only the confirmed project's platform copy while preserving the shared baseline and sibling", async () => {
    const pin = await publish("Purge fixture", [{sourceName:"board.dtsi", content:"/ { board: board {}; };"}], "");
    const configSource = '/dts-v1/;\n/include/ "board.dtsi"\n/ { model = "Shared board"; };';
    const platform = await call<{item:Version}>(registry, "POST", {name:"Purge baseline", pins:[pin], configSource});
    expect(platform.status, platform.bodyText).toBe(201);
    async function attach(project: string) {
      await db.query("insert into projects(id,organization_id,name,code,status) values ($1,$2,$1,$1,'initialized')", [project,org]);
      const set = await createConfigSet(db, home, {projectId:project, name:"Board"});
      const overlay = await uploadProjectParameterFile(db, store, home, {projectId:project, fileName:"overlay.dts",
        bytes:Buffer.from('/dts-v1/;\n/plugin/;\n&board { product = "' + project + '"; };')});
      await addConfigSetFile(db, home, {configSetId:set.id, fileId:overlay.file.id, role:"overlay", sortOrder:0});
      const path = `/api/v1/projects/${project}/config-sets/${set.id}`;
      const input = {fileId:overlay.file.id, role:"overlay", sortOrder:0, platformBaselineVersionId:platform.body.item.id};
      const preview = await call<{item:Preview}>(`${path}/member-addition/preview`, "POST", input);
      expect(preview.status, preview.bodyText).toBe(200);
      const applied = await call(`${path}/member-addition/apply`, "POST", {...input,
        proofToken:preview.body.item.proofToken, clientMutationId:randomUUID(), reason:"Use the shared board"});
      expect(applied.status, applied.bodyText).toBe(200);
      return {path, fileId:preview.body.item.platformBaseline.configFileId};
    }
    const target = await attach("erase-board");
    const sibling = await attach("keep-board");
    const versions = async (file: string) => (await db.query(
      "select id,checksum from project_parameter_file_versions where file_id=$1", [file])).rows;
    const retained = await versions(sibling.fileId);
    expect(retained).toHaveLength(1);
    expect(await versions(target.fileId)).toHaveLength(1);
    const root = "/api/v1/parameters/admin/projects/erase-board";
    const preview = await call<{item:{stateDigest:string; blockers:unknown[]}}>(`${root}/deletion-preview`);
    expect(preview.status, preview.bodyText).toBe(200);
    expect(preview.body.item.blockers).toEqual([]);
    const body = {stateDigest:preview.body.item.stateDigest};
    expect((await call(`${root}/purge`, "POST", body, guest)).status).toBe(403);
    expect((await call(`${root}/purge`, "POST", body, foreign)).status).toBe(404);
    await expect(db.query("update project_parameter_files set enabled=false where id=$1", [target.fileId]))
      .rejects.toMatchObject({code:"55000"});
    await expect(db.query("delete from project_parameter_files where id=$1", [target.fileId]))
      .rejects.toMatchObject({code:"55000", constraint:"platform_config_delete_protected"});
    await expect(db.query("delete from project_parameter_file_versions where file_id=$1", [target.fileId]))
      .rejects.toMatchObject({code:"55000", constraint:"platform_config_delete_protected"});
    const erased = await call(`${root}/purge`, "POST", body);
    expect(erased.status, erased.bodyText).toBe(200);
    expect(erased.body).toMatchObject({item:{database:"deleted", objects:"complete"}});
    expect((await call(`${root}/purge`, "POST", body)).body).toEqual(erased.body);
    expect((await db.query("select id from project_parameter_files where project_id='erase-board'")).rows).toEqual([]);
    expect(await versions(target.fileId)).toEqual([]);
    expect(await versions(sibling.fileId)).toEqual(retained);
    expect((await db.query("select config_source from dts_platform_versions where id=$1", [platform.body.item.id])).rows)
      .toEqual([{config_source:configSource}]);
    expect((await call(`/api/v2/shared-dtsi/${pin.resourceId}/versions/${pin.versionId}`)).status).toBe(200);
    const exported = await call<ExportConfigSetResult>(`${sibling.path}/export`);
    expect(exported.status, exported.bodyText).toBe(200);
    expect(exported.body.manifest.sourcePackage?.platformVersionId).toBe(platform.body.item.id);
  });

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

  it("publishes and binds two 512-file packages with six private includes, reopens the revision and releases all 1032 members", async () => {
    const members = (first: string) => Array.from({length:512}, (_, i) => ({
      sourceName:`part-${i}.dtsi`, content:i === 0 ? first : "/ {};",
    }));
    const instances = Number(process.env.WISEEFF_CAPACITY_INSTANCES ?? 0);
    expect([0, 128, 1024, 3072]).toContain(instances);
    const sensors = Array.from({length:instances}, (_, i) =>
      `battery-sensor-${i} { compatible="example,temperature-cells"; temp_para=<0 100 5000 ${i}>; };`).join(" ");
    const shared = await publish("Capacity common", members(`/ { board: device {}; ${sensors}};`), "common");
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
    const start = performance.now();
    const applied = await call<{item:{configRevisionId:string}}>(`${base}/apply`, "POST", {
      ...input, proofToken:preview.body.item.proofToken, reason:"Freeze all platform and board sources", clientMutationId:randomUUID(),
    });
    expect(applied.status, applied.bodyText).toBe(200);
    const revision = applied.body.item.configRevisionId;
    const applyMs = Math.round(performance.now() - start);
    const history = await call<{item:TopologyTree}>(`/api/v2/projects/${projectId}/config-sets/${set.id}/revisions/${revision}/topology`);
    expect(history.status, history.bodyText).toBe(200);
    const tree: TopologyTree = history.body.item;
    if (tree.view !== "effective") throw new Error("Expected the frozen effective board topology");
    expect(tree.nodes.map(node => node.locator)).toContain("/device");
    const manifest = await db.query<{source_name:string; file_id:string; file_version_id:string}>(
      "select source_name,file_id,file_version_id from dts_config_revision_members where config_revision_id=$1", [revision]);
    expect(manifest.rows).toHaveLength(1032);
    expect(manifest.rows.map(row => row.source_name)).toEqual(expect.arrayContaining(names));

    const config = `/api/v1/projects/${projectId}/config-sets/${set.id}`;
    const readiness = () => call<{item:{gateToken:string;canCreateBaseline:boolean;canRelease:boolean;level:string}}>(`${config}/release-readiness`);
    const initial = await readiness();
    expect(initial.status, initial.bodyText).toBe(200);
    expect(initial.body.item.canCreateBaseline, initial.bodyText).toBe(true);
    const draft = await call<{item:{id:string;status:string}}>(`${config}/baselines`, "POST", {
      name:"Full board configuration", gateToken:initial.body.item.gateToken
    });
    expect(draft.status, draft.bodyText).toBe(201);
    expect(draft.body.item.status).toBe("draft");
    const baselinePath = `/api/v1/projects/${projectId}/baselines/${draft.body.item.id}`;
    const ready = await readiness();
    expect(ready.body.item.canRelease, ready.bodyText).toBe(true);
    const reads = vi.spyOn(store, "get");
    const released = await call<{item:{status:string};gate:{ok:boolean}}>(`${baselinePath}/release`, "POST", {
      gateToken:ready.body.item.gateToken
    });
    const keys = reads.mock.calls.map(([key]) => key);
    reads.mockRestore();
    expect(keys).toHaveLength(1032);
    expect(new Set(keys).size).toBe(keys.length);
    expect(released.status, released.bodyText).toBe(200);
    expect(released.body).toMatchObject({item:{status:"released"}, gate:{ok:true}});
    const saved = await call<{item:{status:string};members:Array<{fileId:string;fileVersionId:string}>}>(baselinePath);
    expect(saved.status, saved.bodyText).toBe(200);
    expect(saved.body.item.status).toBe("released");
    const primary = await call(`/api/v2/projects/${projectId}/config-sets/${set.id}/revisions/current/topology?scope=managed`);
    expect(primary.body).toMatchObject({item:{revisionId:revision,primaryDtsSource:{
      fileId:overlay.file.id,fileVersionId:overlay.version.id,sourceName:overlay.file.fileName
    }}});
    expect(saved.body.members.map(row => [row.fileId,row.fileVersionId]).sort())
      .toEqual(manifest.rows.map(row => [row.file_id,row.file_version_id]).sort());
    expect((await readiness()).body.item.level).toBe("in-sync");
    if (instances) {
      const pageStart = performance.now();
      const first = await call(`/api/v2/projects/${projectId}/config-sets/${set.id}/revisions/current/managed-page`);
      const pageMs = Math.round(performance.now() - pageStart);
      expect(first.status, first.bodyText).toBe(200);
      const page = parameterManagedPageResponseSchema.parse(first.body).item;
      expect(page).toMatchObject({ total: instances, offset: 0, tree: { revisionId: revision } });
      expect(page.bindings).toHaveLength(100);
      expect(page.tree.nodes).toHaveLength(101);
      expect(page.tree.nodes.flatMap(node => node.effects)).toHaveLength(100);
      const readsMs: number[] = [];
      for (let round = 0; round < 3; round++) {
        const begin = performance.now();
        const bindings = await call<{items:unknown[]}>(`/api/v2/projects/${projectId}/parameter-bindings?revisionId=${revision}`);
        readsMs.push(Math.round(performance.now() - begin));
        expect(bindings.status).toBe(200);
        expect(bindings.body.items).toHaveLength(instances);
      }
      console.info(JSON.stringify({event:"capacity-sample",instances,applyMs,pageMs,pageBytes:Buffer.byteLength(first.bodyText),
        readsMs,releaseReads:keys.length}));
    }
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

  it("records the shared file version shown in preview on first association, upgrade and return", async () => {
    const set = await createConfigSet(db, home, {projectId, name:"Shared version receipts"});
    const base = `/api/v1/projects/${projectId}/config-sets/${set.id}/member-addition`;
    const pin = await publish("Shared version receipts", [{sourceName:"port.dtsi", content:"/ { port: port {}; };"}], "");
    const platformIds: string[] = [];
    for (const version of [1, 2]) {
      const platform = await call<{item:Version}>(registry, "POST", {name:"Shared version receipts", pins:[pin],
        configSource:`/dts-v1/;\n/include/ "port.dtsi"\n/ { model="Ports"; compatible="test,ports"; version=<${version}>; };\n`});
      expect(platform.status,platform.bodyText).toBe(201);
      platformIds.push(platform.body.item.id);
    }
    const overlay = await uploadProjectParameterFile(db,store,home,{projectId,fileName:"ports-product.dts",
      bytes:Buffer.from('/dts-v1/; /plugin/; &port { enabled; };')});
    await addConfigSetFile(db,home,{configSetId:set.id,fileId:overlay.file.id,role:"overlay",sortOrder:0});
    const receipts = new Map<string,ProjectIncludeResolution[]>();
    for (const platformBaselineVersionId of [platformIds[0], platformIds[1], platformIds[0]]) {
      const input = {fileId:overlay.file.id, role:"overlay", sortOrder:0, platformBaselineVersionId};
      const preview = await call<{item:Preview & {includeResolutions:ProjectIncludeResolution[]}}>(`${base}/preview`, "POST", input);
      expect(preview.status,preview.bodyText).toBe(200);
      const shown = preview.body.item.includeResolutions;
      expect(shown).toEqual([expect.objectContaining({origin:"platform", requestedPath:"port.dtsi", versionId:pin.versionId})]);
      const confirm = {...input, proofToken:preview.body.item.proofToken, clientMutationId:randomUUID(), reason:"Confirm the reviewed port version"};
      const applied = await call<{item:{configRevisionId:string}}>(`${base}/apply`, "POST", confirm);
      expect(applied.status,applied.bodyText).toBe(200);
      const replay = await call(`${base}/apply`, "POST", confirm);
      expect(replay.status,replay.bodyText).toBe(200);
      expect(replay.body).toEqual(applied.body);
      receipts.set(applied.body.item.configRevisionId, shown);
    }
    const reviewed = [...receipts.values()].map(edges => edges[0]!);
    expect(new Set(reviewed.map(edge => edge.targetFileId)).size).toBe(1);
    expect(new Set(reviewed.map(edge => edge.targetFileVersionId)).size).toBe(3);
    for (const [revisionId, shown] of receipts) {
      const history = await call<{item:{includeResolutions:ProjectIncludeResolution[]}}>(
        `/api/v2/projects/${projectId}/config-sets/${set.id}/revisions/${revisionId}/include-resolutions`);
      expect(history.status,history.bodyText).toBe(200);
      expect(history.body.item.includeResolutions).toEqual(shown);
      const member = await db.query<{id:string}>(`select version.id from public.dts_config_revision_members member
        join public.project_parameter_file_versions version on version.file_id=member.file_id and version.id=member.file_version_id
        where member.config_revision_id=$1 and member.file_id=$2`, [revisionId,shown[0]!.targetFileId]);
      expect(member.rows).toEqual([{id:shown[0]!.targetFileVersionId}]);
    }
  },120_000);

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
    for (const [revisionId, expectedVersion] of [
      [applied.body.item.configRevisionId, saved.body.item.fileVersionId],
      [revision.configRevisionId, revision.fileVersionId]
    ]) {
      const summary = await call(`/api/v2/projects/${projectId}/config-sets/${set.id}/revisions/${revisionId}/topology?scope=managed`);
      expect(summary.status, summary.bodyText).toBe(200);
      expect(parameterTopologyResponseSchema.parse(summary.body).item).toMatchObject({
        revisionId, primaryDtsSource: { fileId: file.file.id, fileVersionId: expectedVersion, sourceName: "cmm-overlay.dts" }
      });
    }

    const exported = await call<ExportConfigSetResult>(`${base}/export`);
    expect(exported.status, exported.bodyText).toBe(200);
    expect(exported.body.manifest.validation).toMatchObject({ok:true, mode:"block", compiler:"dtc"});
    expect(exported.body.manifest.sourcePackage).toMatchObject({schemaVersion:"wiseeff-config-set/v3",
      platformVersionId:platform.body.item.id, platformPins:pins, entryFile:"config.dts", overlayOrder:["cmm-overlay.dts"]});
    const originals = new Map(exported.body.files.map(source => [source.name, source.content]));
    const chipSources = `shared/${pins[1]!.versionId}`;
    expect(originals.get("project/cmm-overlay.dts")).toBe(changed);
    expect(originals.get("platform/config.dts")).toBe(configSource);
    expect(originals.get(`${chipSources}/nanchang/nanchang_vdec.dtsi`)).toContain("video-decoder");
    expect(originals.get(`${chipSources}/bus.dtsi`)).toContain("platform-bus");
    expect(originals.get(`${chipSources}/nanchang/bus.dtsi`)).toContain("directory-bus");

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
