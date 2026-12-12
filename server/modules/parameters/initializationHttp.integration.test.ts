import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createEphemeralTestDatabase } from "../../testing/testDatabase";
import { createPostgresDatabase, getRootPostgresPool } from "../../shared/database/client";
import { makeTestAuthContext } from "../../testing/authContext";
import { captureConfigurationSourceState, countLegacyProjectBindings, installConfigurationSourceFixture, seedIncompleteCurrentValueProbe } from "../../testing/parameterCatalog/configurationSource";
import { ParameterDefinitionId } from "../parameter-catalog-contract";
import { requestJson } from "../../test/testClient";
import { createWiseEffServer } from "../../app";
import { createLocalAuthService } from "../auth/localAuth";
import { hashLocalAccountPassword } from "../auth/localAccountCredentials";
import { createUserInvocation } from "../auth/trustedInvocation";
import { createTrustedRefusalAuditSink } from "../audit/trustedRefusalSink";
import { createLocalObjectStore } from "../logs/objectStore";
import { createConfigSet, addConfigSetFile } from "../parameter-files/configSetService";
import { uploadProjectParameterFile } from "../parameter-files/service";
import { registerCanonicalJsonSource } from "../parameter-files/canonicalJsonSource";
import { loadPublishedCatalog } from "../parameter-bindings/catalogProjectValueSync";
import { catalogBindingExportResponseSchema } from "../contracts/dtoSchemas/parameterCatalog";
import type { InitializationSnapshotItemDto } from "./initializationTypes";
import { createProjectWithSeed } from "./initializationService";
import { provisionPublicationRuntimeLogins, dropLabRuntimeLogins } from "../catalog-publication/runtime/provisionRuntimeLogins";

const ORG = "org-init-http";
const SOURCE = "source-init-http";
const TARGET = "target-init-http";
const AUTHOR = "author-init-http";
const REVIEWER = "reviewer-init-http";
const GUEST = "guest-init-http";
const BYTES = '{"limits":{"limit":36.5},"untouched":[1,2]}\n';
let database: Awaited<ReturnType<typeof createEphemeralTestDatabase>>;
let db: ReturnType<typeof createPostgresDatabase>;
let directory: string;
let server: ReturnType<typeof createWiseEffServer>;
const tokens: string[] = [];
let sourceBindingId: string;
let storage: ReturnType<typeof createLocalObjectStore>;
let runtimeDb: ReturnType<typeof createPostgresDatabase>;
const runtimeToken = `init_t19_${process.pid}`;

function api<T>(actor: number, path: string, body?: unknown, method = "POST") {
  return requestJson<T>(server, path, {
    headers: { Authorization: `Bearer ${tokens[actor]}` },
    ...(body === undefined ? {} : { method, body: JSON.stringify(body) })
  });
}
async function exportBinding(projectId: string, bindingId: string) {
  const result = await api(0, `/api/v2/projects/${projectId}/parameter-bindings/${bindingId}/export`);
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return catalogBindingExportResponseSchema.parse(result.body).item;
}
async function changeValue(projectId: string, bindingId: string, sourceText: string) {
  const before = await exportBinding(projectId, bindingId);
  const draft = await api<{ item: { draftId: string } }>(0,
    `/api/v2/projects/${projectId}/parameter-bindings/${bindingId}/drafts`, {
      baseRevisionId: before.manifest.configRevisionId,
      sourceTarget: { format: "json", sourceText }, reason: "Verify independent initialized source"
    });
  expect(draft.status, JSON.stringify(draft.body)).toBe(201);
  const submitted = await api<{ item: { id: string } }>(0,
    `/api/v2/projects/${projectId}/parameter-value-drafts/${draft.body.item.draftId}/submit`,
    { assignedToUserId: REVIEWER });
  expect(submitted.status, JSON.stringify(submitted.body)).toBe(201);
  const reviewed = await api<{ item: { status: string } }>(1,
    `/api/v2/projects/${projectId}/parameter-value-change-requests/${submitted.body.item.id}/review`,
    { decision: "approve" });
  expect(reviewed.status, JSON.stringify(reviewed.body)).toBe(200);
  expect(reviewed.body.item.status).toBe("approved");
  return exportBinding(projectId, bindingId);
}

beforeAll(async () => {
  database = await createEphemeralTestDatabase("init902http");
  db = createPostgresDatabase(database.url);
  directory = await mkdtemp(join(tmpdir(), "wiseeff-init902-http-"));
  storage = createLocalObjectStore(directory);
  await db.query("insert into organizations(id,name) values ($1,'Initialization HTTP')", [ORG]);
  const password = randomUUID();
  for (const id of [AUTHOR, REVIEWER, GUEST]) {
    await db.query("insert into users(id,organization_id,name,title,is_active) values ($1,$2,$1,'Admin',true)", [id, ORG]);
    await db.query("insert into user_role_bindings(id,user_id,organization_id,project_id,role_id) values ($1,$1,$2,null,$3)", [id, ORG, id === GUEST ? "guest" : "admin"]);
    await db.query("insert into user_password_credentials(user_id,username,password_hash) values ($1,$1,$2)", [id, await hashLocalAccountPassword(password)]);
  }
  await db.query("insert into organizations(id,name) values ('org-init-foreign','Foreign')");
  await db.query("insert into projects(id,organization_id,name,code,status) values ('source-init-foreign','org-init-foreign','Foreign','FOREIGN','initialized')");
  const auth = makeTestAuthContext({ userId: AUTHOR, organizationId: ORG, roles: [{ roleId: "admin", projectId: null }] });
  await db.query("insert into projects(id,organization_id,name,code,status,initialization_status) values ($1,$2,'Canonical source','SRC','initialized','initialized')", [SOURCE, ORG]);
  await db.query("insert into user_role_bindings(id,user_id,organization_id,project_id,role_id) values ('init-http-source-reviewer',$1,$2,$3,'software-committer')", [REVIEWER, ORG, SOURCE]);
  await installConfigurationSourceFixture(db, auth, {
    subjectId: "csub_init_http", schemaId: "wiseeff.init.http",
    additionalDefinitionWithSameName: { definitionId: "pdef_init_http_other", revisionId: "drev_init_http_other_1", propertyKey: "other_limit" }
  });
  const set = await createConfigSet(db, auth, { projectId: SOURCE, name: "default" });
  const file = await uploadProjectParameterFile(db, storage, auth, { projectId: SOURCE, fileName: "settings.json", bytes: Buffer.from(BYTES) });
  await addConfigSetFile(db, auth, { configSetId: set.id, fileId: file.file.id, role: "base", sortOrder: 0 });
  const snapshot = await loadPublishedCatalog(getRootPostgresPool(db)!);
  if (!snapshot) throw new Error("Missing local fixture Catalog");
  const registered = await db.transaction((tx) => registerCanonicalJsonSource(tx, storage, auth, snapshot, {
    projectId: SOURCE, configSetId: set.id, fileId: file.file.id, fileVersionId: file.version.id,
    configurationSchemaId: "wiseeff.init.http", rootPointer: "/limits",
    mappings: [{ definitionId: "pdef_acme_power_iin_max", pointer: "/limits/limit" }],
    invocation: createUserInvocation(auth), requestId: "init902-source", refusalSink: createTrustedRefusalAuditSink(db)
  }));
  sourceBindingId = registered.bindings[0]!.id;
  runtimeDb = createPostgresDatabase((await provisionPublicationRuntimeLogins(database.url, { mode: "lab", runToken: runtimeToken })).apiUrl);
  expect((await runtimeDb.query("select rolsuper,rolinherit from pg_roles where rolname=current_user")).rows[0]).toEqual({ rolsuper: false, rolinherit: false });
  server = createWiseEffServer({ db: runtimeDb, objectStore: storage, auth: { mode: "production" }, localAuthService: createLocalAuthService(runtimeDb) });
  for (const username of [AUTHOR, REVIEWER, GUEST]) {
    const login = await requestJson<{ token: string }>(server, "/api/v1/auth/login", { method: "POST", body: JSON.stringify({ username, password }) });
    expect(login.status).toBe(200);
    tokens.push(login.body.token);
  }
}, 60_000);

const projectPath = "/api/v1/parameters/admin/projects";
async function prepareCopy(projectId: string) {
  const code = projectId.replace("target-init-", "").toUpperCase();
  const path = `/api/v1/parameters/projects/${projectId}/initialization`;
  const preview = await api<{ items: InitializationSnapshotItemDto[] }>(0, `${path}/preview`, {
    primarySourceProjectId: SOURCE, supplementSourceProjectIds: []
  });
  expect(preview.status).toBe(200);
  const seed = {
    projectName: projectId, projectCode: code, ownerUserId: AUTHOR,
    sourceProjectIds: [SOURCE], primarySourceProjectId: SOURCE, supplementSourceProjectIds: [],
    selectedModuleIds: [], selectedRisks: [], selectedSourceBindingIds: [sourceBindingId],
    bindingSnapshots: preview.body.items, emptyLibrary: false, notes: "Failure boundary"
  };
  return { id: projectId, name: projectId, code, seed };
}

async function expectNoMaterializedTarget(projectId: string, queryable: Pick<typeof db, "query"> = db) {
  const counts = await queryable.query(`select
    (select count(*)::int from parameter_catalog.current_project_parameter_bindings where organization_id=$1 and project_id=$2) as bindings,
    (select count(*)::int from project_parameter_files where organization_id=$1 and project_id=$2) as files,
    (select count(*)::int from project_parameter_initialization_reviews where organization_id=$1 and project_id=$2) as reviews,
    (select count(*)::int from dts_config_set where organization_id=$1 and project_id=$2) as sets,
    (select count(*)::int from projects where id=$2 and organization_id=$1) as projects`, [ORG, projectId]);
  expect(counts.rows[0]).toEqual({ bindings: 0, files: 0, reviews: 0, projects: 0, sets: 0 });
}

it("previews and creates a complete private configuration copy without requiring a Binding", async () => {
  const sourceId = "source-init-zero-binding";
  const targetId = "target-init-full-copy";
  const auth = makeTestAuthContext({ userId: AUTHOR, organizationId: ORG, roles: [{ roleId: "admin", projectId: null }] });
  await db.query("insert into projects(id,organization_id,name,code,status,initialization_status) values ($1,$2,$1,'ZERO','initialized','initialized')", [sourceId, ORG]);
  const config = await createConfigSet(db, auth, { projectId: sourceId, name: "Raw settings" });
  const source = await uploadProjectParameterFile(db, storage, auth, { projectId: sourceId, fileName: "raw.json", bytes: Buffer.from('{"unmanaged":17}\n') });
  await addConfigSetFile(db, auth, { configSetId: config.id, fileId: source.file.id, role: "base", sortOrder: 0 });
  const preview = await api<{ items: InitializationSnapshotItemDto[]; configSnapshots: Array<{ sourceConfigSetId: string; digest: string }> }>(0,
    `/api/v1/parameters/projects/${targetId}/initialization/copy-preview`, { primarySourceProjectId: sourceId, supplementSourceProjectIds: [] });
  expect(preview.status, JSON.stringify(preview.body)).toBe(200);
  expect(preview.body.items).toEqual([]);
  expect(preview.body.configSnapshots).toEqual([expect.objectContaining({ sourceConfigSetId: config.id, digest: expect.any(String) })]);
  const created = await api(0, projectPath, { id: targetId, name: targetId, code: "FULLCOPY", seed: {
    projectName: targetId, projectCode: "FULLCOPY", ownerUserId: AUTHOR,
    sourceProjectIds: [sourceId], primarySourceProjectId: sourceId, supplementSourceProjectIds: [], selectedModuleIds: [], selectedRisks: [], selectedSourceBindingIds: [],
    bindingSnapshots: [], sourceConfigSnapshots: preview.body.configSnapshots, emptyLibrary: false, notes: "Complete independent copy" } });
  expect(created.status, created.bodyText).toBe(201);
  const files = await api<{ items: Array<{ id: string; currentVersionId: string }> }>(0, `/api/v1/projects/${targetId}/parameter-files`);
  expect(files.status, JSON.stringify(files.body)).toBe(200);
  expect(files.body.items).toHaveLength(1);
  expect(files.body.items[0]!.id).not.toBe(source.file.id);
  const exported = await api<{ content: string }>(0, `/api/v1/projects/${targetId}/parameter-files/${files.body.items[0]!.id}/versions/${files.body.items[0]!.currentVersionId}/content`);
  expect(exported.status, JSON.stringify(exported.body)).toBe(200);
  expect(exported.bodyText).toBe('{"unmanaged":17}\n');
}, 60_000);

it("copies a complete governed JSON configuration with a new exact source occurrence and Binding", async () => {
  const projectId = "target-init-full-json", path = `/api/v1/parameters/projects/${projectId}/initialization`;
  const original = await exportBinding(SOURCE, sourceBindingId);
  const preview = await api<{ items: InitializationSnapshotItemDto[]; configSnapshots: unknown[] }>(0, `${path}/copy-preview`, {
    primarySourceProjectId: SOURCE, supplementSourceProjectIds: [] });
  expect(preview.status, preview.bodyText).toBe(200); expect(preview.body.items).toHaveLength(1);
  const created = await api(0, projectPath, { id: projectId, name: projectId, code: "FULLJSON", seed: {
    projectName: projectId, projectCode: "FULLJSON", ownerUserId: AUTHOR,
    sourceProjectIds: [SOURCE], primarySourceProjectId: SOURCE, supplementSourceProjectIds: [], selectedModuleIds: [], selectedRisks: [],
    selectedSourceBindingIds: [sourceBindingId], bindingSnapshots: preview.body.items, sourceConfigSnapshots: preview.body.configSnapshots,
    emptyLibrary: false, notes: "Complete governed JSON" } });
  expect(created.status, created.bodyText).toBe(201);
  const values = await api<{ items: Array<{ id: string }> }>(0, `/api/v2/projects/${projectId}/parameter-bindings`);
  expect(values.status).toBe(200); expect(values.body.items).toHaveLength(1); expect(values.body.items[0]!.id).not.toBe(sourceBindingId);
  const copied = await exportBinding(projectId, values.body.items[0]!.id);
  expect(copied.files).toEqual(original.files);
  for (const field of ["configSetId", "configRevisionId", "fileId", "fileVersionId", "sourceOccurrenceId"] as const)
    expect(copied.manifest[field]).not.toBe(original.manifest[field]);
});

it("requires a new whole-source preview when current registration admission changes even with zero Bindings", async () => {
  const sourceId = "source-init-admission", projectId = "target-init-admission", path = `/api/v1/parameters/projects/${projectId}/initialization`;
  const auth = makeTestAuthContext({ userId: AUTHOR, organizationId: ORG, roles: [{ roleId: "admin", projectId: null }] });
  await db.query("insert into projects(id,organization_id,name,code,status,initialization_status) values ($1,$2,$1,'ADMISSION','initialized','initialized')", [sourceId, ORG]);
  const config = await createConfigSet(db, auth, { projectId: sourceId, name: "Private zero Binding" });
  const source = await uploadProjectParameterFile(db, storage, auth, { projectId: sourceId, fileName: "private.json", bytes: Buffer.from('{"private":true}\n') });
  await addConfigSetFile(db, auth, { configSetId: config.id, fileId: source.file.id, role: "base", sortOrder: 0 });
  const preview = await api<{ items: InitializationSnapshotItemDto[]; configSnapshots: Array<{ catalogReleaseId: string }> }>(0, `${path}/copy-preview`, { primarySourceProjectId: sourceId, supplementSourceProjectIds: [] });
  expect(preview.status, preview.bodyText).toBe(200); expect(preview.body.items).toEqual([]);
  const seed = { projectName: projectId, projectCode: "ADMISSION", ownerUserId: AUTHOR,
    sourceProjectIds: [sourceId], primarySourceProjectId: sourceId, supplementSourceProjectIds: [], selectedModuleIds: [], selectedRisks: [], selectedSourceBindingIds: [],
    bindingSnapshots: [], sourceConfigSnapshots: preview.body.configSnapshots, emptyLibrary: false, notes: "Current admission proof" };
  const registrations = await api<{ items: Array<{ id: string }> }>(0, `/api/v2/organizations/${ORG}/subject-registrations`);
  expect(registrations.status, registrations.bodyText).toBe(200); const registrationPath = `/api/v2/organizations/${ORG}/subject-registrations/${registrations.body.items[0]!.id}`;
  const registration = await api(0, registrationPath);
  const changed = await requestJson(server, `${registrationPath}/retire`, { method: "POST", headers: { Authorization: `Bearer ${tokens[0]}`,
    "X-WiseEff-Catalog-Release": preview.body.configSnapshots[0]!.catalogReleaseId, "If-Match": registration.headers.get("ETag")!, "Idempotency-Key": "initialization-admission-retire" }, body: JSON.stringify({ reason: "Revalidate current source admission" }) });
  expect(changed.status, changed.bodyText).toBe(200);
  try {
    const created = await api(0, projectPath, { id: projectId, name: projectId, code: "ADMISSION", seed });
    expect(created.status, created.bodyText).toBe(409);
    await expectNoMaterializedTarget(projectId);
  } finally {
    const restored = await requestJson(server, `${registrationPath}/restore`, { method: "POST", headers: { Authorization: `Bearer ${tokens[0]}`,
      "X-WiseEff-Catalog-Release": preview.body.configSnapshots[0]!.catalogReleaseId, "If-Match": changed.headers.get("ETag")!, "Idempotency-Key": "initialization-admission-restore" }, body: JSON.stringify({ reason: "Restore fixture admission" }) });
    expect(restored.status, restored.bodyText).toBe(200);
  }
});

it("rolls back a failed source copy and retries the same copy exactly once", async () => {
  const projectId = "target-init-retry";
  const pending = await prepareCopy(projectId);
  const sourceBefore = await exportBinding(SOURCE, sourceBindingId);
  const put = vi.spyOn(storage, "put").mockRejectedValueOnce(new Error("injected local object store failure"));
  try {
    expect((await api(0, projectPath, pending)).status).toBe(500);
    expect(put).toHaveBeenCalledTimes(1);
    await expectNoMaterializedTarget(projectId);
    expect(await exportBinding(SOURCE, sourceBindingId)).toEqual(sourceBefore);
  } finally {
    put.mockRestore();
  }
  const results = [await api(0, projectPath, pending), await api(0, projectPath, pending)];
  expect(results.map((result) => result.status)).toEqual([201, 409]);
  expect((await db.query<{ count: number }>("select count(*)::int as count from parameter_catalog.current_project_parameter_bindings where organization_id=$1 and project_id=$2", [ORG, projectId])).rows[0]!.count).toBe(1);
}, 60_000);

it("refuses source drift after preview without materializing any target state", async () => {
  const projectId = "target-init-drift";
  const pending = await prepareCopy(projectId);
  await changeValue(SOURCE, sourceBindingId, "73");
  const refused = await api(0, projectPath, pending);
  expect(refused.status, JSON.stringify(refused.body)).toBe(409);
  await expectNoMaterializedTarget(projectId);
}, 60_000);

it("preserves primary and supplement selections with same-name Definitions and repeated Definition instances", async () => {
  const primary = "source-init-multiple-primary";
  const secondary = "source-init-multiple-secondary";
  const projectId = "target-init-multiple";
  const auth = makeTestAuthContext({ userId: AUTHOR, organizationId: ORG, roles: [{ roleId: "admin", projectId: null }] });
  for (const sourceProjectId of [primary, secondary]) {
    await db.query("insert into projects(id,organization_id,name,code,status,initialization_status) values ($1,$2,$1,$1,'initialized','initialized')", [sourceProjectId, ORG]);
  }
  const snapshot = await loadPublishedCatalog(getRootPostgresPool(db)!);
  if (!snapshot) throw new Error("Missing local fixture Catalog");
  const names = ["pdef_acme_power_iin_max", "pdef_init_http_other"].map((id) => {
    const definition = snapshot.getDefinitionById(ParameterDefinitionId(id));
    if (definition.status !== "found") throw new Error("Missing canonical Definition fixture");
    return definition.definition.selectedRevision.content.displayName;
  });
  expect(names).toHaveLength(2);
  expect(new Set(names).size).toBe(1);
  const sources: Array<{ projectId: string; bindingId: string; definitionId: string; value: number }> = [];
  for (const [sourceProjectId, definitionId, value] of [
    [primary, "pdef_acme_power_iin_max", 11],
    [primary, "pdef_acme_power_iin_max", 22],
    [secondary, "pdef_acme_power_iin_max", 33],
    [secondary, "pdef_init_http_other", 44]
  ] as const) {
    const set = await createConfigSet(db, auth, { projectId: sourceProjectId, name: `instance-${value}` });
    const file = await uploadProjectParameterFile(db, storage, auth, {
      projectId: sourceProjectId, fileName: `instance-${value}.json`, bytes: Buffer.from(`{"limits":{"limit":${value}}}\n`)
    });
    await addConfigSetFile(db, auth, { configSetId: set.id, fileId: file.file.id, role: "base", sortOrder: 0 });
    const registered = await db.transaction((tx) => registerCanonicalJsonSource(tx, storage, auth, snapshot, {
      projectId: sourceProjectId, configSetId: set.id, fileId: file.file.id, fileVersionId: file.version.id,
      configurationSchemaId: "wiseeff.init.http", rootPointer: "/limits",
      mappings: [{ definitionId, pointer: "/limits/limit" }], invocation: createUserInvocation(auth),
      requestId: `init-http-instance-${value}`, refusalSink: createTrustedRefusalAuditSink(db)
    }));
    expect(registered.bindings).toHaveLength(1);
    sources.push({ projectId: sourceProjectId, bindingId: registered.bindings[0]!.id, definitionId, value });
  }
  expect(await countLegacyProjectBindings(db, { organizationId: ORG, projectIds: [primary, secondary] })).toBe(0);
  const path = `/api/v1/parameters/projects/${projectId}/initialization`;
  const selectedSourceBindingIds = sources.map((source) => source.bindingId);
  const preview = await api<{ items: InitializationSnapshotItemDto[] }>(0, `${path}/preview`, {
    primarySourceProjectId: primary, supplementSourceProjectIds: [secondary], selectedSourceBindingIds
  });
  expect(preview.status, JSON.stringify(preview.body)).toBe(200);
  expect(preview.body.items).toHaveLength(4);
  expect(preview.body.items.map((item) => item.sourceProjectParameterBindingId).sort()).toEqual([...selectedSourceBindingIds].sort());
  expect(new Set(preview.body.items.map((item) => item.sourceProjectValueId)).size).toBe(4);
  const sourceExports: Awaited<ReturnType<typeof exportBinding>>[] = [];
  for (const source of sources) sourceExports.push(await exportBinding(source.projectId, source.bindingId));
  for (const [index, source] of sources.entries()) {
    expect(sourceExports[index]!.manifest.definitionId).toBe(source.definitionId);
    expect(preview.body.items.find((item) => item.sourceProjectParameterBindingId === source.bindingId)).toMatchObject({
      sourceProjectId: source.projectId, sourceProjectValueId: sourceExports[index]!.currentValueId,
      effectiveValue: { kind: "json", value: source.value },
      sourceRole: source.projectId === primary ? "primary" : "supplement"
    });
  }
  const created = await api(0, projectPath, { id: projectId, name: projectId, code: "MULTIPLE", seed: {
    projectName: projectId, projectCode: "MULTIPLE", ownerUserId: AUTHOR,
    sourceProjectIds: [primary, secondary], primarySourceProjectId: primary, supplementSourceProjectIds: [secondary],
    selectedModuleIds: [], selectedRisks: [], selectedSourceBindingIds,
    bindingSnapshots: preview.body.items, emptyLibrary: false, notes: "Preserve canonical source instances"
  } });
  expect(created.status, created.bodyText).toBe(201);
  const audit = (await db.query<{ metadata: { sourceBindingIds: string[]; sourceValueIds: string[] } }>(
    "select metadata from audit_events where project_id=$1 and kind='project-source-copied'", [projectId])).rows[0]!.metadata;
  expect(audit.sourceBindingIds.sort()).toEqual([...selectedSourceBindingIds].sort());
  expect(audit.sourceValueIds.sort()).toEqual(sourceExports.map(item => item.currentValueId).sort());
  await db.query("insert into user_role_bindings(id,user_id,organization_id,project_id,role_id) values ('init-http-multiple-reviewer',$1,$2,$3,'software-committer')", [REVIEWER, ORG, projectId]);
  const targets = (await db.query<{ id: string; definition_id: string; logical_node_id: string | null; source_occurrence_id: string; current_value_id: string }>(
    "select id,definition_id,logical_node_id,source_occurrence_id,current_value_id from parameter_catalog.current_project_parameter_bindings where organization_id=$1 and project_id=$2", [ORG, projectId]
  )).rows;
  expect(targets).toHaveLength(4);
  expect(targets.filter((target) => target.definition_id === "pdef_acme_power_iin_max")).toHaveLength(3);
  expect(targets.map((target) => target.logical_node_id)).toEqual([null, null, null, null]);
  for (const key of ["id", "source_occurrence_id", "current_value_id"] as const) {
    expect(new Set(targets.map((target) => target[key])).size).toBe(4);
  }
  const targetFiles = (await db.query<{ file_name: string; storage_key: string }>(
    `select file.file_name,version.storage_key from project_parameter_files file
      join project_parameter_file_versions version on version.id=file.current_version_id
      where file.organization_id=$1 and file.project_id=$2`, [ORG, projectId]
  )).rows;
  expect(targetFiles).toHaveLength(4);
  for (const file of targetFiles) {
    expect(file.file_name).toMatch(/^initialization-[0-9a-f-]{36}-instance-(11|22|33|44)\.json$/);
    expect(file.storage_key).toContain("canonical-source-attempt-");
  }
  const targetExports: Awaited<ReturnType<typeof exportBinding>>[] = [];
  for (const target of targets) targetExports.push(await exportBinding(projectId, target.id));
  for (const [index, source] of sources.entries()) {
    const sourceExport = sourceExports[index]!;
    const targetExport = targetExports.find((item) => item.files[0]!.content === sourceExport.files[0]!.content);
    expect(targetExport).toBeDefined();
    expect(targetExport!.manifest.definitionId).toBe(source.definitionId);
    expect(targetExport!.manifest.projectId).toBe(projectId);
    expect(targetExport!.currentValueId).not.toBe(sourceExport.currentValueId);
    for (const key of ["bindingId", "configSetId", "configRevisionId", "fileId", "fileVersionId", "sourceOccurrenceId"] as const) {
      expect(targetExport!.manifest[key]).not.toBe(sourceExport.manifest[key]);
      expect(new Set(targetExports.map((item) => item.manifest[key])).size).toBe(4);
    }
  }
  const changed = await changeValue(projectId, targets[0]!.id, "99");
  expect(changed.files[0]!.content).toContain("99");
  for (const [index, target] of targets.entries()) {
    if (index !== 0) expect(await exportBinding(projectId, target.id)).toEqual(targetExports[index]);
  }
  for (const [index, source] of sources.entries()) {
    expect(await exportBinding(source.projectId, source.bindingId)).toEqual(sourceExports[index]);
  }
  expect(await countLegacyProjectBindings(db, { organizationId: ORG, projectIds: [primary, secondary, projectId] })).toBe(0);
}, 60_000);

it.each(["missing-value", "missing-pin"] as const)("refuses creation when the selected source Binding has a %s in PostgreSQL", async (name) => {
  const projectId = `target-init-${name}`;
  const pending = await prepareCopy(projectId);
  const sourceBefore = await captureConfigurationSourceState(db, { organizationId: ORG, projectId: SOURCE });
  const auth = makeTestAuthContext({ userId: REVIEWER, organizationId: ORG, roles: [{ roleId: "admin", projectId: null }] });
  const catalogSnapshot = await loadPublishedCatalog(getRootPostgresPool(db)!);
  if (!catalogSnapshot) throw new Error("Missing local fixture Catalog");
  const valueId = randomUUID();
  const rollback = new Error("Roll back the deliberately incomplete source fixture before COMMIT");
  const put = vi.spyOn(storage, "put");
  try {
    await expect(db.transaction(async (tx) => {
      const probe = await seedIncompleteCurrentValueProbe(tx, {
        organizationId: ORG, projectId: SOURCE, bindingId: sourceBindingId, valueId, kind: name
      });
      if (name === "missing-pin") expect(probe.inserted).toEqual([{ id: valueId }]);
      expect(probe.updated).toEqual([{ id: sourceBindingId }]);
      expect(probe.current).toEqual([{ current_value_id: valueId, value_id: name === "missing-pin" ? valueId : null, pin_id: null }]);
      if (name === "missing-pin") pending.seed.bindingSnapshots[0]!.sourceProjectValueId = valueId;
      await expect(createProjectWithSeed(tx, auth, pending, {
        requestId: `init-http-refuse-${name}`, invocation: createUserInvocation(auth),
        refusalSink: createTrustedRefusalAuditSink(db), objectStore: storage, catalogSnapshot
      })).rejects.toMatchObject({
        code: "CONFLICT",
        message: "A selected source Binding has no current canonical value and exact source pin."
      });
      expect(put).not.toHaveBeenCalled();
      await expectNoMaterializedTarget(projectId, tx);
      const target = await captureConfigurationSourceState(tx, { organizationId: ORG, projectId });
      expect(target).toMatchObject({ bindings: [], values: [], pins: [], files: [], versions: [], revisions: [], members: [] });
      throw rollback;
    })).rejects.toBe(rollback);
    await expectNoMaterializedTarget(projectId);
    expect(await captureConfigurationSourceState(db, { organizationId: ORG, projectId: SOURCE })).toEqual(sourceBefore);
  } finally {
    put.mockRestore();
  }
}, 60_000);

afterAll(async () => {
  await runtimeDb?.close();
  if (database) await dropLabRuntimeLogins(database.url, runtimeToken);
  await db?.close();
  await database?.drop();
  if (directory) await rm(directory, { recursive: true, force: true });
});

it("keeps canonical source pins inaccessible to the governance runtime role", async () => {
  await expect(db.transaction(async (tx) => {
    await tx.query("set local role parameter_governance_writer_role");
    await tx.query("select id from parameter_catalog.project_value_source_pins limit 1");
  })).rejects.toMatchObject({ code: "42501" });
});

it("initializes from canonical-only JSON over authenticated HTTP, then independently reviews both sources", async () => {
  expect((await db.query<{ count: number }>("select count(*)::int as count from public.project_parameter_bindings where organization_id=$1", [ORG])).rows[0]!.count).toBe(0);
  const initPath = `/api/v1/parameters/projects/${TARGET}/initialization`;
  expect((await api(0, `${initPath}/preview`, { primarySourceProjectId: "source-init-foreign", supplementSourceProjectIds: [] })).status).toBe(403);
  const preview = await api<{ items: InitializationSnapshotItemDto[] }>(0, `${initPath}/preview`, { primarySourceProjectId: SOURCE, supplementSourceProjectIds: [] });
  expect(preview.status, JSON.stringify(preview.body)).toBe(200);
  expect(preview.body.items).toHaveLength(1);
  const sourceBefore = await exportBinding(SOURCE, sourceBindingId);
  expect(preview.body.items[0]!.sourceProjectValueId).toBe(sourceBefore.currentValueId);
  expect(preview.body.items[0]!.displayName).toBe("Input current limit");
  expect(preview.body.items[0]!.effectiveValue).toEqual({ kind: "json", value: JSON.parse(sourceBefore.files[0]!.content).limits.limit });
  // This Catalog Definition does not supply a parameter risk classification.
  expect(preview.body.items[0]!.risk).toBeNull();
  const input = {
    projectName: "Independent target", projectCode: "TARGET", ownerUserId: AUTHOR,
    sourceProjectIds: [SOURCE], primarySourceProjectId: SOURCE, supplementSourceProjectIds: [],
    selectedModuleIds: [], selectedRisks: [], selectedSourceBindingIds: [sourceBindingId],
    bindingSnapshots: preview.body.items, emptyLibrary: false, notes: "Canonical-only inheritance"
  };
  const missingPin = { ...input, bindingSnapshots: input.bindingSnapshots.map(({ sourceProjectValueId: _pin, ...rest }) => rest) };
  const create = (actor: number, seed: unknown) => api(actor, projectPath, { id: TARGET, name: "Independent target", code: "TARGET", seed });
  expect((await create(0, missingPin)).status).toBe(400);
  expect((await create(2, input)).status).toBe(403);
  await expectNoMaterializedTarget(TARGET);
  const created = await create(0, { ...input,
    bindingSnapshots: input.bindingSnapshots.map((item) => ({ ...item, rawValue: "999", effectiveValue: 999 }))
  });
  expect(created.status, created.bodyText).toBe(201);
  expect(created.body).toMatchObject({ item: { id: TARGET, status: "initialized" } });
  expect((await create(0, input)).status).toBe(409);
  await db.query("insert into user_role_bindings(id,user_id,organization_id,project_id,role_id) values ('init-http-target-reviewer',$1,$2,$3,'software-committer')", [REVIEWER, ORG, TARGET]);
  const targets = (await db.query<{ id: string }>("select id from parameter_catalog.current_project_parameter_bindings where organization_id=$1 and project_id=$2", [ORG, TARGET])).rows;
  expect(targets).toHaveLength(1);
  const targetId = targets[0]!.id;
  const targetBefore = await exportBinding(TARGET, targetId);
  expect(targetBefore.files[0]!.content).toBe(sourceBefore.files[0]!.content);
  expect(targetBefore.manifest.projectId).toBe(TARGET);
  for (const key of ["configSetId", "configRevisionId", "fileId", "fileVersionId", "sourceOccurrenceId"] as const) {
    expect(targetBefore.manifest[key]).not.toBe(sourceBefore.manifest[key]);
  }
  const changedTarget = await changeValue(TARGET, targetId, "91.25");
  expect(changedTarget.files[0]!.content).toContain("91.25");
  expect(await exportBinding(SOURCE, sourceBindingId)).toEqual(sourceBefore);
  const changedSource = await changeValue(SOURCE, sourceBindingId, "72");
  expect(changedSource.files[0]!.content).toContain("72");
  expect(await exportBinding(TARGET, targetId)).toEqual(changedTarget);
  expect((await db.query<{ count: number }>("select count(*)::int as count from public.project_parameter_bindings where organization_id=$1", [ORG])).rows[0]!.count).toBe(0);
}, 60_000);
