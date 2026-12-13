import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createWiseEffServer } from "../../app";
import { createPostgresDatabase, getRootPostgresPool, type RootDatabase } from "../../shared/database/client";
import { createDisposableParameterCatalogDatabase, type ParameterCatalogDatabase } from "../../testing/parameterCatalog";
import { firstReleaseBundle, compileOrThrow, refreshReleaseSource } from "../catalog-kernel/runtime/catalogChain.fixture";
import type { CatalogReleaseNode } from "../catalog-kernel/compiler/types";
import { createCatalogInstaller } from "../catalog-kernel/install/installer";
import { createCatalogKernel, jsonCatalogReleaseSource } from "../catalog-kernel/interface";
import { CatalogSubjectId, DefinitionRevisionId, ParameterDefinitionId } from "../parameter-catalog-contract/index";
import { createRegistrationService } from "../parameter-governance/registration/index";
import { createSourceBackedBindingService } from "../parameter-bindings/binding/__fixtures__/sourceBackedBinding";
import type { AuthContext, RoleBinding } from "../auth/types";
import { createRouter } from "../../shared/http/router";
import { createHttpServer } from "../../shared/http/server";
import { requestJson } from "../../test/testClient";
import { registerParameterCatalogApi } from "./productionWire";
import { createUsageQueries } from "../parameter-bindings/usage";
import { createUsageProjectionFromQueries } from "./read/ports";
import { bindingCompareListResponseSchema, catalogDefinitionListResponseSchema, catalogDefinitionResponseSchema, catalogProjectConfigurationsResponseSchema } from "../contracts/dtoSchemas/parameterCatalog";
import { parameterListResponseSchema } from "../contracts/dtoSchemas/parameters";
import { createLocalObjectStore } from "../logs/objectStore";
import { classifyOrganizationRecognitionQuery, type OrganizationRecognitionQuery } from "./__fixtures__/organizationRecognitionSql";

const definitionId = ParameterDefinitionId("pdef_acme_power_iin_max");
const revisionId = DefinitionRevisionId("drev_acme_power_iin_max_1");
const failureReasonSchema = z.object({ error: z.object({ details: z.object({ reason: z.string() }) }) });
type Mutable<T> = T extends readonly (infer U)[] ? Mutable<U>[] : T extends object ? { -readonly [K in keyof T]: Mutable<T[K]> } : T;
const actors: { id: string; organizationId: string; roles: RoleBinding[]; projects: number; current: number }[] = [
  { id: "only-a", organizationId: "scope-org-a", roles: [{ roleId: "software-user", projectId: "scope-project-a" }], projects: 2, current: 3 },
  { id: "guest-b", organizationId: "scope-org-a", roles: [{ roleId: "guest", projectId: "scope-project-b" }], projects: 2, current: 3 },
  { id: "union", organizationId: "scope-org-a", roles: [{ roleId: "hardware-user", projectId: "scope-project-a" }, { roleId: "software-user", projectId: "scope-project-b" }, { roleId: "guest", projectId: "scope-project-a" }], projects: 2, current: 3 },
  { id: "global-guest", organizationId: "scope-org-a", roles: [{ roleId: "guest", projectId: null }], projects: 2, current: 3 },
  { id: "global-software", organizationId: "scope-org-a", roles: [{ roleId: "software-user", projectId: null }], projects: 2, current: 3 },
  { id: "scoped-admin", organizationId: "scope-org-a", roles: [{ roleId: "admin", projectId: "scope-project-a" }], projects: 2, current: 3 },
  { id: "scoped-platform", organizationId: "scope-org-a", roles: [{ roleId: "platform-admin", projectId: "scope-project-a" }], projects: 2, current: 3 },
  { id: "mixed", organizationId: "scope-org-a", roles: [{ roleId: "guest", projectId: null }, { roleId: "software-user", projectId: "scope-project-a" }], projects: 2, current: 3 },
  { id: "other-org", organizationId: "scope-org-b", roles: [{ roleId: "software-user", projectId: "scope-project-c" }], projects: 1, current: 4 },
  { id: "no-role", organizationId: "scope-org-a", roles: [], projects: 2, current: 3 },
];

describe("R2-SCOPE actual role bindings → root HTTP → PostgreSQL usage", () => {
  let database: ParameterCatalogDatabase;
  let root: RootDatabase;
  let server: Server;
  let storageDirectory: string;
  let baseUrl: string;
  let releaseId: string;
  let measuring = false;
  let businessSql: string[] = [];
  let usageEpochOrganizations: unknown[] = [];
  const observedOrganizations = new Set<string>();
  let recognitionSql: { operation: OrganizationRecognitionQuery; sql: string; parameters: unknown }[] = [];
  let usageParameters: { definitions: unknown; projects: unknown }[] = [];
  let pauseSummary: { reached: () => void; resume: Promise<void> } | undefined;
  let pauseListUsage: { reached: () => void; resume: Promise<void> } | undefined;
  const records: unknown[] = [];
  const actualRoleBindings = new Map<string, unknown>();
  const bindingIds = new Map<string, string>();

  beforeAll(async () => {
    database = await createDisposableParameterCatalogDatabase("r2scope");
    storageDirectory = await mkdtemp(path.join(tmpdir(), "parlib-http-"));
    const storage = createLocalObjectStore(storageDirectory);
    root = createPostgresDatabase(database.url);
    const pool = getRootPostgresPool(root);
    if (!pool) throw new Error("real PostgreSQL pool required");
    pool.on("connect", (client) => {
      const query = client.query;
      client.query = function (this: PoolClient, ...args: unknown[]) {
        const input = args[0];
        const sql = typeof input === "string" ? input : input && typeof input === "object" && "text" in input ? String(input.text) : "";
        const isUsageSummary = /count\(distinct binding\.project_id\)::text as project_count/.test(sql);
        const isUsageEpoch = sql.includes("parameter_catalog.project_usage_epochs");
        if (measuring && isUsageEpoch) usageEpochOrganizations.push(Array.isArray(args[1]) ? args[1][0] : undefined);
        const recognitionOperation = classifyOrganizationRecognitionQuery(sql);
        if (measuring && recognitionOperation) recognitionSql.push({ operation: recognitionOperation, sql, parameters: args[1] });
        if (measuring && !recognitionOperation && /parameter_catalog\.(organization_subject_registrations|subject_placements|parameter_review_evidence|parameter_review_items|current_project_parameter_bindings|project_parameter_bindings|project_parameter_values)\b/.test(sql)) {
          businessSql.push(sql);
          if (isUsageSummary) {
            const values = args[1] as unknown;
            usageParameters.push({ definitions: Array.isArray(values) ? values[1] : undefined, projects: Array.isArray(values) ? values[3] : undefined });
          }
        }
        if (pauseSummary && /md5\(coalesce\(string_agg/.test(sql)) {
          const pause = pauseSummary;
          pauseSummary = undefined;
          pause.reached();
          return pause.resume.then(() => Reflect.apply(query, this, args));
        }
        if (pauseListUsage && isUsageEpoch) {
          const pause = pauseListUsage;
          pauseListUsage = undefined;
          pause.reached();
          return pause.resume.then(() => Reflect.apply(query, this, args));
        }
        return Reflect.apply(query, this, args);
      } as typeof query;
    });
    const bundle = firstReleaseBundle();
    const release = bundle.releases[0] as Mutable<CatalogReleaseNode>;
    const template = release.documents.find((document) => document.kind === "definition");
    if (!template || template.kind !== "definition") throw new Error("Expected a definition fixture");
    const earlier = structuredClone(template);
    Object.assign(earlier.content, { id: "pdef_scope_earlier", propertyKey: "aaa_scope_unused" });
    Object.assign(earlier.content.revision, { id: "drev_scope_earlier_1", matching: { ...earlier.content.revision.matching, sourceProperty: "aaa_scope_unused" } });
    release.documents.push(earlier);
    refreshReleaseSource(release);
    const compiled = compileOrThrow(bundle);
    const installed = await createCatalogInstaller(pool).installPublishedRelease({ mode: "bootstrap", source: jsonCatalogReleaseSource(bundle), expectedTargetDigest: compiled.aggregateDigest });
    if (!installed.ok) throw new Error("fixture install failed");
    const pin = { id: compiled.release.id, digest: compiled.release.digest };
    releaseId = pin.id;
    await pool.query("insert into public.organizations(id,name) values ('scope-org-a','Scope A'),('scope-org-b','Scope B')");
    await pool.query("insert into public.projects(id,organization_id,name,code) values ('scope-project-a','scope-org-a','A','A'),('scope-project-b','scope-org-a','B','B'),('scope-project-c','scope-org-b','C','C')");
    for (const actor of actors) {
      await pool.query("insert into public.users(id,organization_id,name,email,title,is_active) values ($1,$2,$1,$3,'Scope fixture',true)", [actor.id, actor.organizationId, `${actor.id}@scope.test`]);
      for (const [index, role] of actor.roles.entries()) {
        await pool.query("insert into public.user_role_bindings(id,user_id,organization_id,project_id,role_id) values ($1,$2,$3,$4,$5)", [`scope-role-${actor.id}-${index}`, actor.id, actor.organizationId, role.projectId, role.roleId]);
      }
      actualRoleBindings.set(actor.id, (await pool.query("select role_id, project_id from public.user_role_bindings where user_id=$1 and organization_id=$2 order by role_id,project_id", [actor.id, actor.organizationId])).rows);
    }
    const loaded = await createCatalogKernel(pool).loadCurrentCatalog(pin);
    if (!loaded.ok) throw new Error("fixture snapshot unavailable");
    for (const organizationId of ["scope-org-a", "scope-org-b"]) {
      await pool.query("insert into public.attribution_subjects(id,organization_id,subject_kind,display_name,source_key) values ($1,$2,'driver-registration','Scope driver','compatible:acme,power')", [`attr-${organizationId}`, organizationId]);
      await pool.query("insert into public.driver_registrations(attribution_subject_id,driver_nature,instance_cardinality) values ($1,'physical-device','multiple')", [`attr-${organizationId}`]);
      await pool.query("insert into public.parameter_modules(id,organization_id,name,path,depth,kind,origin) values ($1,$2,'Scope driver',$1,1,'business','curated')", [`module-${organizationId}`, organizationId]);
      const registration = await createRegistrationService(pool).execute({ kind: "register", organizationId, subjectId: CatalogSubjectId("csub_acme_power"), subjectKind: "driver", expectedRelease: pin, placement: { mode: "use-default" }, destinationModuleId: `module-${organizationId}`, method: "explicit", proof: { reason: "scope fixture" }, idempotencyKey: `registration-${organizationId}`, context: { actorKind: "org-admin", principalId: `fixture-${organizationId}` } });
      if (!registration.ok) throw new Error(`fixture registration failed: ${JSON.stringify(registration.error)}`);
      // Independent distribution: A=1 current, B=2 current, other-org C=4 current.
      // Every real binding has two history entries; each project also has a placeholder.
      const projects = organizationId === "scope-org-a" ? [["scope-project-a", 1], ["scope-project-b", 2]] as const : [["scope-project-c", 4]] as const;
      for (const [projectId, currentCount] of projects) {
        for (let index = 0; index <= currentCount; index += 1) {
          if (index === currentCount) continue;
          const binding = await createSourceBackedBindingService(pool, { objectStore: storage,
            sourceRawValue: projectId === "scope-project-b" && index === 0 ? "<(1000 + 1)>" : "<0x3e9>",
            initialPayload: { kind: "number", value: 1001 } }).stabilize({ snapshot: loaded.value, organizationId, projectId, logicalNodeId: `${projectId}-node-${index}`, registrationId: registration.value.registrationId, definitionId, effectiveRevisionId: revisionId, expectedEffectiveRevisionId: null });
          if (!binding.ok) throw new Error("fixture binding failed");
          bindingIds.set(projectId, binding.value.binding.id);
        }
      }
    }
    server = createWiseEffServer({ db: root, objectStore: storage, auth: { mode: "production", verifier: { verify: async (authorization): Promise<AuthContext> => {
      const actor = actors.find((candidate) => authorization === `Bearer scope-${candidate.id}`);
      if (!actor) throw new Error("invalid fixture token");
      // Only the identity-provider response is deterministic. Product auth loads
      // actual PostgreSQL roles; forged identity-provider roles cannot grant access.
      return { user: { id: actor.id, organizationId: actor.organizationId, name: actor.id, email: `${actor.id}@scope.test`, emailVerified: true, title: "Admin", isActive: true }, organization: { id: actor.organizationId, name: actor.organizationId }, roles: [{ roleId: "admin", projectId: null }], permissions: ["parameter:view"] };
    } } } });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    measuring = false;
    if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await root?.close();
    await database?.close();
    if (storageDirectory) await rm(storageDirectory, { recursive: true, force: true });
    const directory = process.env.WISEEFF_CATALOG_SCOPE_EVIDENCE_DIR;
    if (directory) {
      await mkdir(directory, { recursive: true });
      await writeFile(path.join(directory, "scope-results.json"), JSON.stringify(records, null, 2));
    }
  });

  it.each(actors)("R2-SCOPE-01 $id reads Organization counts in list and detail", async (actor) => {
    const headers = { authorization: `Bearer scope-${actor.id}` };
    businessSql = [];
    usageEpochOrganizations = [];
    recognitionSql = [];
    usageParameters = [];
    measuring = true;
    const listed = await fetch(`${baseUrl}/api/v2/catalog/definitions?registration=active&limit=25`, { headers });
    const body = catalogDefinitionListResponseSchema.parse(await listed.json());
    measuring = false;
    const item = body.items?.find((entry: { id: string }) => entry.id === definitionId);
    if (!item) throw new Error("Expected the installed definition in the Catalog response");
    records.push({ actor: actor.id, actualDatabaseRoleBindings: actualRoleBindings.get(actor.id), organizationId: actor.organizationId, expected: { projectCount: actor.projects, currentValueCount: actor.current }, actual: item?.usageSummary, status: listed.status, businessQueryCount: businessSql.length + usageEpochOrganizations.length, usageEpochOrganizations, recognitionQueryCount: recognitionSql.length, recognitionSql, usageParameters });
    expect(listed.status).toBe(200);
    expect(item?.usageSummary).toMatchObject({ policyCount: null, projectCount: actor.projects, currentValueCount: actor.current });
    expect(item?.configurationSummary).toEqual({ configuredProjectCount: actor.projects, configuredInstanceCount: actor.current });
    const refreshes = observedOrganizations.has(actor.organizationId) ? 0 : 1;
    observedOrganizations.add(actor.organizationId);
    expect(usageEpochOrganizations).toEqual([actor.organizationId]);
    expect(businessSql).toHaveLength(4 + refreshes);
    expect(recognitionSql.map(query => query.operation).sort()).toEqual(["owners", "owners-schema", "rules", "rules-schema"]);
    for (const query of recognitionSql.filter(query => query.operation === "rules" || query.operation === "owners")) {
      expect(query.parameters).toEqual([actor.organizationId]);
      expect(query.sql).toMatch(/where (rule\.)?organization_id\s*=\s*\$1\b/);
    }
    expect(usageParameters).toHaveLength(refreshes);
    const detail = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}`, { headers });
    expect(detail.status).toBe(200);
    expect(catalogDefinitionResponseSchema.parse(await detail.json()).item).toEqual(item);
    const named = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}`, { headers: { ...headers, "X-WiseEff-Catalog-Release": releaseId } });
    expect(named.status).toBe(200);
    expect(catalogDefinitionResponseSchema.parse(await named.json()).item.usageSummary).toEqual(item.usageSummary);
    // One installed release: named=current, not historical-release evidence.
    expect(getRootPostgresPool(root)?.waitingCount).toBe(0);
  });

  it("R2-SCOPE-02 request fields cannot widen the authenticated Organization", async () => {
    const response = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}`, { headers: { authorization: "Bearer scope-only-a", "X-Role": "admin", "X-Project-Id": "scope-project-b", "X-Project-Scope": "all", "X-Actor-Kind": "platform-admin" } });
    expect(response.status).toBe(200);
    expect(catalogDefinitionResponseSchema.parse(await response.json()).item.usageSummary).toMatchObject({ policyCount: null, projectCount: 2, currentValueCount: 3 });
    const foreign = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}?organizationId=scope-org-b`, { headers: { authorization: "Bearer scope-only-a" } });
    expect(foreign.status).toBe(403);
  });

  it("R2-SCOPE-03 a roleless Organization reader sees the same configuration usage", async () => {
    const response = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}`, { headers: { authorization: "Bearer scope-no-role" } });
    expect(response.status).toBe(200);
    expect(catalogDefinitionResponseSchema.parse(await response.json()).item.usageSummary).toMatchObject({ policyCount: null, projectCount: 2, currentValueCount: 3 });
  });

  it("R2-SCOPE-04 an explicit empty project selection returns true zero through the real usage port", async () => {
    const pool = getRootPostgresPool(root);
    if (!pool) throw new Error("real PostgreSQL pool required");
    const usage = createUsageProjectionFromQueries(createUsageQueries(pool));
    usageParameters = [];
    measuring = true;
    const summary = await usage.summarize({ organizationId: "scope-org-a", principalId: "only-a", projectScope: { kind: "only", ids: [] }, definitionId });
    measuring = false;
    expect(summary).toMatchObject({ projectCount: 0, currentValueCount: 0 });
    expect(usageParameters).toEqual([{ definitions: [definitionId], projects: [] }]);
    // A deliberately narrower trusted query scope; this is real-PG port evidence,
    // separate from the authenticated root HTTP matrix above.
  });

  it("R2-SCOPE-05 changing a project role does not restrict Organization usage", async () => {
    const pool = getRootPostgresPool(root);
    if (!pool) throw new Error("real PostgreSQL pool required");
    await pool.query("update public.user_role_bindings set project_id='scope-project-b' where id='scope-role-only-a-0'");
    try {
      const response = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}`, { headers: { authorization: "Bearer scope-only-a" } });
      expect(response.status).toBe(200);
      expect(catalogDefinitionResponseSchema.parse(await response.json()).item.usageSummary).toMatchObject({ policyCount: null, projectCount: 2, currentValueCount: 3 });
    } finally {
      await pool.query("update public.user_role_bindings set project_id='scope-project-a' where id='scope-role-only-a-0'");
    }
  });

  it("reads a nonparticipant project but refuses foreign projects and writes", async () => {
    const headers = { authorization: "Bearer scope-only-a", "content-type": "application/json" };
    const local = await fetch(`${baseUrl}/api/v1/parameters?projectId=scope-project-b`, { headers });
    expect(local.status).toBe(200);
    expect(parameterListResponseSchema.parse(await local.json()).items).toEqual(expect.arrayContaining([expect.objectContaining({ id: bindingIds.get("scope-project-b"), projectId: "scope-project-b" })]));
    const foreign = await fetch(`${baseUrl}/api/v1/parameters?projectId=scope-project-c`, { headers });
    expect(foreign.status).toBe(404);
    const foreignBinding = await fetch(`${baseUrl}/api/v1/parameters/${bindingIds.get("scope-project-c")}`, { headers });
    expect(foreignBinding.status).toBe(404);
    for (const path of ["/api/v1/parameter-drafts", "/api/v1/parameter-submission-rounds"]) {
      const body = path.endsWith("drafts")
        ? { projectId: "scope-project-b", parameterId: bindingIds.get("scope-project-b"), targetValue: "9", reason: "scope test" }
        : { projectId: "scope-project-b", items: [{ parameterId: bindingIds.get("scope-project-b"), targetValue: "9", reason: "scope test" }] };
      const denied = await fetch(`${baseUrl}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
      expect(denied.status).toBe(403);
    }
  });

  it("reads every current instance of a definition across the authorized organization", async () => {
    const response = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations`, {
      headers: { authorization: "Bearer scope-only-a" },
    });
    expect(response.status).toBe(200);
    const body = catalogProjectConfigurationsResponseSchema.parse(await response.json());
    expect(body.summary).toEqual({ configuredProjectCount: 2, configuredInstanceCount: 3 });
    expect(body.totalCount).toBe(3);
    expect(Number.isNaN(Date.parse(body.readAt))).toBe(false);
    expect(body.items).toHaveLength(3);
    expect(body.items.filter((item: { projectId: string }) => item.projectId === "scope-project-b")).toHaveLength(2);
    const instances = body.items.filter((item) => item.kind === "instance");
    // Previews keep each pinned source spelling of the same value 1001.
    expect(instances.map((item) => item.valuePreview).sort()).toEqual(["<(1000 + 1)>", "<0x3e9>", "<0x3e9>"]);
    const bindingId = instances[0]!.bindingId;
    const selected = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations?selectedBindingId=${bindingId}&limit=1`, {
      headers: { authorization: "Bearer scope-only-a" },
    });
    const first = catalogProjectConfigurationsResponseSchema.parse(await selected.json());
    expect(first.selected?.rawValue).toBe("<0x3e9>");
    const target = first.selected!;
    const handoff = new URLSearchParams({ selectedBindingId: bindingId, hintProjectId: target.projectId, hintConfigSetId: target.configSetId });
    const exact = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations?${handoff}`, { headers: { authorization: "Bearer scope-only-a" } });
    expect(exact.status).toBe(200);
    expect(catalogProjectConfigurationsResponseSchema.parse(await exact.json()).selected).toMatchObject({ bindingId, projectId: target.projectId, configSetId: target.configSetId });
    for (const [key, value] of [["hintProjectId", "scope-project-c"], ["hintConfigSetId", "wrong-set"]]) {
      const mismatch = new URLSearchParams(handoff);
      mismatch.set(key!, value!);
      const rejected = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations?${mismatch}`, { headers: { authorization: "Bearer scope-only-a" } });
      expect(rejected.status).toBe(404);
    }
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).toEqual(expect.any(String));
    const lookup = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations?valueState=present&excludeProjectId=scope-project-a&limit=1&baselineBindingId=${bindingId}`, {
      headers: { authorization: "Bearer scope-only-a" },
    });
    expect(lookup.status).toBe(200);
    const otherProject = catalogProjectConfigurationsResponseSchema.parse(await lookup.json());
    expect(otherProject.summary).toEqual({ configuredProjectCount: 1, configuredInstanceCount: 2 });
    expect(otherProject.items).toHaveLength(1);
    expect(otherProject.items[0]).toMatchObject({ projectId: "scope-project-b", valueState: "present" });
    expect(otherProject.baseline).toMatchObject({ bindingId, projectId: "scope-project-a", rawValue: "<0x3e9>" });
    expect(otherProject.nextCursor).toEqual(expect.any(String));
    const wrongFilter = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations?valueState=present&excludeProjectId=scope-project-a&cursor=${first.nextCursor}`, { headers: { authorization: "Bearer scope-only-a" } });
    expect(wrongFilter.status).toBe(400);
    expect(failureReasonSchema.parse(await wrongFilter.json()).error.details.reason).toBe("invalid-cursor");
    const wrongState = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations?excludeProjectId=scope-project-a&cursor=${otherProject.nextCursor}`, { headers: { authorization: "Bearer scope-only-a" } });
    expect(wrongState.status).toBe(400);
    expect(failureReasonSchema.parse(await wrongState.json()).error.details.reason).toBe("invalid-cursor");
    const second = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations?cursor=${first.nextCursor}&limit=1`, {
      headers: { authorization: "Bearer scope-only-a" },
    });
    const secondPage = catalogProjectConfigurationsResponseSchema.parse(await second.json());
    expect(secondPage.items[0]).not.toEqual(first.items[0]);
    const third = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations?cursor=${secondPage.nextCursor}&limit=1`, {
      headers: { authorization: "Bearer scope-only-a" },
    });
    const thirdPage = catalogProjectConfigurationsResponseSchema.parse(await third.json());
    expect(thirdPage.continuedProjectId).toBe("scope-project-b");
    const pool = getRootPostgresPool(root)!;
    await pool.query("update public.projects set name='Changed' where id='scope-project-b'");
    try {
      const stale = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations?cursor=${first.nextCursor}`, { headers: { authorization: "Bearer scope-only-a" } });
      expect(stale.status).toBe(400);
      expect(failureReasonSchema.parse(await stale.json()).error.details.reason).toBe("invalid-cursor");
    } finally {
      await pool.query("update public.projects set name='B' where id='scope-project-b'");
    }
    const invalid = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations?cursor=missing`, {
      headers: { authorization: "Bearer scope-only-a" },
    });
    expect(invalid.status).toBe(400);
    const foreign = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations?selectedBindingId=${bindingIds.get("scope-project-c")}`, {
      headers: { authorization: "Bearer scope-only-a" },
    });
    expect(foreign.status).toBe(404);
    const compare = await fetch(`${baseUrl}/api/v2/projects/${body.items[0].projectId}/bindings/${bindingId}/compare`, {
      headers: { authorization: "Bearer scope-only-a" },
    });
    expect(compare.status).toBe(200);
    expect(bindingCompareListResponseSchema.parse(await compare.json()).items.map((item) => item.bindingId).sort())
      .toEqual(instances.slice(1).map((item) => item.bindingId).sort());
  });

  it("filters configurations without confusing unmatched rows with unconfigured projects", async () => {
    const pool = getRootPostgresPool(root)!;
    await pool.query("insert into public.projects(id,organization_id,name,code) values ('scope-empty','scope-org-a','Empty','EMPTY')");
    try {
      const headers = { authorization: "Bearer scope-only-a" };
      const read = async (query: string) => {
        const response = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations?${query}`, { headers });
        expect(response.status).toBe(200);
        return catalogProjectConfigurationsResponseSchema.parse(await response.json());
      };
      const coverage = await read("includeUnconfigured=true");
      expect(coverage.summary).toEqual({ configuredProjectCount: 2, configuredInstanceCount: 3 });
      expect(coverage.totalCount).toBe(4);
      const present = await read("includeUnconfigured=true&valueState=present");
      expect(present.summary).toEqual(coverage.summary);
      expect(present.totalCount).toBe(3);
      expect(present.items.every(item => item.kind === "instance" && item.valueState === "present")).toBe(true);
      expect(coverage.items).toContainEqual({ kind: "project-status", projectId: "scope-empty", projectName: "Empty", status: "unconfigured" });
      const filtered = await read("includeUnconfigured=true&search=no-such-source");
      expect(filtered.summary.configuredInstanceCount).toBe(3);
      expect(filtered.totalCount).toBe(0);
      const project = await read("projectId=scope-project-b");
      expect(project.summary).toEqual({ configuredProjectCount: 1, configuredInstanceCount: 2 });
      expect(project.totalCount).toBe(2);
      expect(project.items.every((item) => item.projectId === "scope-project-b")).toBe(true);
      const set = project.items.find((item) => item.kind === "instance");
      if (!set || set.kind !== "instance") throw new Error("Expected configured instance");
      const selectedSet = await read(`projectId=scope-project-b&configSetId=${set.configSetId}`);
      expect(selectedSet.summary).toEqual({ configuredProjectCount: 1, configuredInstanceCount: 1 });
      expect(selectedSet.totalCount).toBe(1);
      const noMatch = await read(`projectId=scope-project-b&configSetId=${set.configSetId}&search=no-such-source&includeUnconfigured=true`);
      expect(noMatch.summary).toEqual(selectedSet.summary);
      expect(noMatch.totalCount).toBe(0);
      await pool.query("insert into public.dts_config_set(id,organization_id,project_id,name) values ('scope-empty-set','scope-org-a','scope-project-b','Empty set')");
      try {
        const emptySet = await read("configSetId=scope-empty-set&includeUnconfigured=true");
        expect(emptySet.summary).toEqual({ configuredProjectCount: 0, configuredInstanceCount: 0 });
        expect(emptySet.items).toEqual([{ kind: "project-status", projectId: "scope-project-b", projectName: "B", status: "unconfigured" }]);
        expect(emptySet.totalCount).toBe(1);
        expect((await read("configSetId=scope-empty-set")).items).toEqual([]);
      } finally { await pool.query("delete from public.dts_config_set where id='scope-empty-set'"); }
      const wrongOwner = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations?projectId=scope-project-a&configSetId=${set.configSetId}`, { headers });
      expect(wrongOwner.status).toBe(404);
      const first = await read("limit=1");
      const retargeted = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations?limit=1&projectId=scope-project-b&cursor=${first.nextCursor}`, { headers });
      expect(retargeted.status).toBe(400);
    } finally {
      await pool.query("delete from public.projects where id='scope-empty'");
    }
  });

  it("applies project usage before definition pagination and ignores the removed configured filter", async () => {
    const headers = { authorization: "Bearer scope-only-a" };
    const unfiltered = await fetch(`${baseUrl}/api/v2/catalog/definitions?limit=1`, { headers });
    const unfilteredBody = catalogDefinitionListResponseSchema.parse(await unfiltered.json());
    expect(unfilteredBody.items.map((item) => item.id)).not.toContain(definitionId);
    const legacy = await fetch(`${baseUrl}/api/v2/catalog/definitions?limit=1&configured=true`, { headers });
    expect(legacy.status).toBe(200);
    const legacyBody = catalogDefinitionListResponseSchema.parse(await legacy.json());
    expect(legacyBody.items).toEqual(unfilteredBody.items);
    expect(legacyBody.totalCount).toBe(unfilteredBody.totalCount);
    const response = await fetch(`${baseUrl}/api/v2/catalog/definitions?limit=1&usageProjectId=scope-project-b`, { headers });
    expect(response.status).toBe(200);
    const body = catalogDefinitionListResponseSchema.parse(await response.json());
    expect(body.items.map((item) => item.id)).toEqual([definitionId]);
    expect(body.totalCount).toBe(1);
    expect(body.items[0]?.configurationSummary).toEqual({ configuredProjectCount: 1, configuredInstanceCount: 2 });
    expect(body.items[0]?.usageSummary).toEqual({ policyCount: null, projectCount: 2, currentValueCount: 3 });
    const foreign = await fetch(`${baseUrl}/api/v2/catalog/definitions?usageProjectId=scope-project-c`, { headers });
    expect(foreign.status).toBe(404);
  });

  it("keeps filtered definitions and their configuration counts consistent during a concurrent removal", async () => {
    let resume!: () => void;
    let reached!: () => void;
    const paused = new Promise<void>((resolve) => { reached = resolve; });
    pauseListUsage = { reached, resume: new Promise<void>((resolve) => { resume = resolve; }) };
    const pending = fetch(`${baseUrl}/api/v2/catalog/definitions?usageProjectId=scope-project-b&limit=1`, { headers: { authorization: "Bearer scope-only-a" } });
    await paused;
    const pool = getRootPostgresPool(root)!;
    try {
      await pool.query("update parameter_catalog.organization_subject_registrations set status='retired' where organization_id='scope-org-a'");
      resume();
      const response = await pending;
      expect(response.status).toBe(200);
      const body = catalogDefinitionListResponseSchema.parse(await response.json());
      expect(body.items.map((item) => item.id)).toEqual([definitionId]);
      expect(body.items[0]?.configurationSummary).toEqual({ configuredProjectCount: 1, configuredInstanceCount: 2 });
    } finally {
      resume(); pauseListUsage = undefined;
      await pool.query("update parameter_catalog.organization_subject_registrations set status='active' where organization_id='scope-org-a'");
    }
  });

  it("keeps another Organization visible when a registration retires and restores", async () => {
    const pool = getRootPostgresPool(root)!;
    const a = { authorization: "Bearer scope-only-a" };
    const b = { authorization: "Bearer scope-other-org" };
    const projectA = "/api/v2/projects/scope-project-b/parameter-bindings";
    const projectB = "/api/v2/projects/scope-project-c/parameter-bindings";
    const binding = bindingIds.get("scope-project-b")!;
    const compare = `/api/v2/projects/scope-project-b/bindings/${binding}/compare`;
    const configurations = `/api/v2/catalog/definitions/${definitionId}/project-configurations`;
    const read = async (path: string, headers: Record<string, string>) => {
      const response = await fetch(`${baseUrl}${path}`, { headers });
      return { status: response.status, body: await response.json() as { items: unknown[] } };
    };
    const check = async (retired: boolean) => {
      const currentA = await read(projectA, a);
      const currentB = await read(projectB, b);
      expect(currentA.status).toBe(200);
      expect(currentB.status).toBe(200);
      expect(currentA.body.items).toHaveLength(retired ? 0 : 2);
      expect(currentB.body.items).toHaveLength(4);
      const summaryA = await read(configurations, a);
      const summaryB = await read(configurations, b);
      expect(summaryA.status).toBe(200);
      expect(summaryB.status).toBe(200);
      expect(catalogProjectConfigurationsResponseSchema.parse(summaryA.body).summary)
        .toEqual({ configuredProjectCount: retired ? 0 : 2, configuredInstanceCount: retired ? 0 : 3 });
      expect(catalogProjectConfigurationsResponseSchema.parse(summaryB.body).summary)
        .toEqual({ configuredProjectCount: 1, configuredInstanceCount: 4 });
      for (const [headers, projectCount, currentValueCount, configuredProjects, configuredInstances] of [
        [a, 2, 3, retired ? 0 : 2, retired ? 0 : 3],
        [b, 1, 4, 1, 4],
      ] as const) {
        const list = await read("/api/v2/catalog/definitions?limit=50", headers);
        const detail = await read(`/api/v2/catalog/definitions/${definitionId}`, headers);
        const item = catalogDefinitionListResponseSchema.parse(list.body).items.find((entry) => entry.id === definitionId);
        const single = catalogDefinitionResponseSchema.parse(detail.body).item;
        expect(item?.usageSummary).toEqual(single.usageSummary);
        expect(single.usageSummary).toEqual({ policyCount: null, projectCount, currentValueCount });
        expect(item?.configurationSummary).toEqual(single.configurationSummary);
        expect(single.configurationSummary).toEqual({
          configuredProjectCount: configuredProjects, configuredInstanceCount: configuredInstances,
        });
      }
      expect((await read(compare, a)).status).toBe(retired ? 404 : 200);
    };
    await check(false);
    await pool.query("update parameter_catalog.organization_subject_registrations set status='retired' where organization_id='scope-org-a'");
    try { await check(true); }
    finally { await pool.query("update parameter_catalog.organization_subject_registrations set status='active' where organization_id='scope-org-a'"); }
    await check(false);
  });

  it("compares explicitly selected current Bindings across pages without widening scope", async () => {
    const headers = { authorization: "Bearer scope-only-a" };
    const base = bindingIds.get("scope-project-b")!;
    const target = bindingIds.get("scope-project-a")!;
    const response = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations?limit=1&baselineBindingId=${base}&targetBindingId=${target}`, { headers });
    expect(response.status).toBe(200);
    const body = catalogProjectConfigurationsResponseSchema.parse(await response.json());
    expect(body.baseline).toMatchObject({ bindingId: base, rawValue: "<0x3e9>" });
    expect(body.target).toMatchObject({ bindingId: target, rawValue: "<0x3e9>", comparison: { status: "same", delta: 0 } });
    expect(body.totalCount).toBe(3);
    expect(body.items).toHaveLength(1);
    const all = catalogProjectConfigurationsResponseSchema.parse(await (await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations`, { headers })).json());
    const expression = all.items.find((item) => item.kind === "instance" && item.projectId === "scope-project-b" && item.bindingId !== base)!;
    if (expression.kind !== "instance") throw new Error("Expected instance");
    const complex = catalogProjectConfigurationsResponseSchema.parse(await (await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations?baselineBindingId=${base}&targetBindingId=${expression.bindingId}`, { headers })).json());
    expect(complex.target?.comparison).toMatchObject({ status: "unsupported", reason: "complex-dts" });
    expect(complex.target?.comparison?.delta).toBeUndefined();
    const focus = all.items.find((item) => item.kind === "instance" && item.bindingId === target);
    if (!focus || focus.kind !== "instance") throw new Error("Expected target");
    const filtered = catalogProjectConfigurationsResponseSchema.parse(await (await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations?baselineBindingId=${base}&targetBindingId=${target}&projectId=${focus.projectId}&configSetId=${focus.configSetId}&search=${encodeURIComponent(focus.fileName)}&includeUnconfigured=true`, { headers })).json());
    expect(filtered.baseline?.bindingId).toBe(base);
    expect(filtered.target?.bindingId).toBe(target);
    expect(filtered.summary).toEqual({ configuredProjectCount: 1, configuredInstanceCount: 1 });
    expect(filtered.totalCount).toBe(1);
    expect(filtered.items).toEqual([expect.objectContaining({ bindingId: target, comparison: expect.objectContaining({ status: "same" }) })]);
    const foreign = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations?baselineBindingId=${bindingIds.get("scope-project-c")}`, { headers });
    expect(foreign.status).toBe(404);
    for (const query of [`selectedBindingId=${target}`, `baselineBindingId=${base}`, `baselineBindingId=${bindingIds.get("scope-project-c")}&targetBindingId=${target}`]) {
      const recipient = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations?${query}`, { headers: { authorization: "Bearer scope-other-org" } });
      expect(recipient.status).toBe(404);
      const denied = await recipient.json();
      expect(denied).not.toHaveProperty("summary");
      expect(denied).not.toHaveProperty("baseline");
      expect(denied).not.toHaveProperty("target");
    }
  });

  it("classifies complete value-pinned revision content rather than DTO projections", async () => {
    const pool = getRootPostgresPool(root)!;
    const base = bindingIds.get("scope-project-a")!;
    const target = bindingIds.get("scope-project-b")!;
    const headers = { authorization: "Bearer scope-only-a" };
    await pool.query(`insert into parameter_catalog.catalog_releases
      (id, release_sequence, release_version, release_digest, predecessor_release_id, compiled_model_digest, toolchain_digest, published_at)
      select 'parlib-compare-release', release_sequence + 1, 'parlib-compare', 'parlib-compare-digest', id, compiled_model_digest, toolchain_digest, now()
      from parameter_catalog.catalog_releases where id=$1`, [releaseId]);
    await pool.query(`insert into parameter_catalog.definition_revisions(id, definition_id, revision_number, catalog_release_id, content_digest, content)
      select 'parlib-compare-revision', definition_id, 999999, 'parlib-compare-release', 'parlib-compare-content', content
      from parameter_catalog.definition_revisions where id=$1`, [revisionId]);
    await pool.query("alter table parameter_catalog.project_parameter_values disable trigger all");
    await pool.query("alter table parameter_catalog.definition_revisions disable trigger all");
    try {
      await pool.query(`update parameter_catalog.project_parameter_values set definition_revision_id='parlib-compare-revision'
        where id=(select current_value_id from parameter_catalog.project_parameter_bindings where id=$1)`, [target]);
      for (const [field, value, expected] of [
        ["documentation", "A documentation-only change", "same"],
        ["unit", "A", "different-semantics"],
        ["valueSchema", { type: "integer", minimum: 99 }, "different-semantics"],
        ["matching", { sourceProperty: "other", selectorKind: "driver-compatible" }, "different-semantics"],
        ["lifecycle", "deprecated", "different-semantics"],
        ["matching", null, "unavailable"],
      ] as const) {
        await pool.query(`update parameter_catalog.definition_revisions set content=(select content from parameter_catalog.definition_revisions where id=$1) || jsonb_build_object($2::text, $3::jsonb)
          where id='parlib-compare-revision'`, [revisionId, field, JSON.stringify(value)]);
        const response = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations?baselineBindingId=${base}&targetBindingId=${target}`, { headers });
        expect(response.status).toBe(200);
        const body = catalogProjectConfigurationsResponseSchema.parse(await response.json());
        expect(body.target?.comparison).toMatchObject({ status: expected, revisionChanged: true });
        if (expected !== "same") expect(body.target?.comparison?.delta).toBeUndefined();
        expect(body.target?.definitionRevisionId).toBe("parlib-compare-revision");
      }
    } finally {
      await pool.query(`update parameter_catalog.project_parameter_values set definition_revision_id=$2
        where id=(select current_value_id from parameter_catalog.project_parameter_bindings where id=$1)`, [target, revisionId]);
      await pool.query("alter table parameter_catalog.project_parameter_values enable trigger all");
      await pool.query("alter table parameter_catalog.definition_revisions enable trigger all");
    }
  });

  it("fails explicitly when a current instance loses its owned source pin", async () => {
    const pool = getRootPostgresPool(root)!;
    const bindingId = bindingIds.get("scope-project-b")!;
    await pool.query("alter table parameter_catalog.project_value_source_pins disable trigger all");
    try {
      await pool.query("update parameter_catalog.project_value_source_pins set definition_id='forged-definition' where binding_id=$1", [bindingId]);
      const response = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations`, { headers: { authorization: "Bearer scope-only-a" } });
      expect(response.status).toBe(409);
      expect(failureReasonSchema.parse(await response.json()).error.details.reason).toBe("invalid-source-pin");
      for (const query of ["projectId=scope-project-b", `projectId=scope-project-a&baselineBindingId=${bindingId}`]) {
        const scoped = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations?${query}`, { headers: { authorization: "Bearer scope-only-a" } });
        expect(scoped.status).toBe(409);
      }
      const compare = await fetch(`${baseUrl}/api/v2/projects/scope-project-a/bindings/${bindingIds.get("scope-project-a")}/compare`, { headers: { authorization: "Bearer scope-only-a" } });
      expect(compare.status).toBe(409);
      const detail = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}`, { headers: { authorization: "Bearer scope-only-a" } });
      expect(catalogDefinitionResponseSchema.parse(await detail.json()).item.configurationSummary).toBeNull();
      const list = await fetch(`${baseUrl}/api/v2/catalog/definitions?registration=active`, { headers: { authorization: "Bearer scope-only-a" } });
      const listed = catalogDefinitionListResponseSchema.parse(await list.json()).items.find((item) => item.id === definitionId);
      expect(listed?.configurationSummary).toBeNull();
      expect(listed?.usageSummary).toEqual({ policyCount: null, projectCount: 2, currentValueCount: 3 });
      const filtered = await fetch(`${baseUrl}/api/v2/catalog/definitions?usageProjectId=scope-project-b`, { headers: { authorization: "Bearer scope-only-a" } });
      expect(filtered.status).toBe(409);
    } finally {
      await pool.query("update parameter_catalog.project_value_source_pins set definition_id=$2 where binding_id=$1", [bindingId, definitionId]);
      await pool.query("alter table parameter_catalog.project_value_source_pins enable trigger all");
    }
  });

  it("rejects a current pin with a forged locator digest", async () => {
    const pool = getRootPostgresPool(root)!;
    const bindingId = bindingIds.get("scope-project-b")!;
    const original = (await pool.query<{ locator_digest: string }>("select locator_digest from parameter_catalog.project_value_source_pins where binding_id=$1", [bindingId])).rows[0]!.locator_digest;
    await pool.query("alter table parameter_catalog.project_value_source_pins disable trigger all");
    try {
      await pool.query("update parameter_catalog.project_value_source_pins set locator_digest='sha256:' || repeat('0',64) where binding_id=$1", [bindingId]);
      const response = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations`, { headers: { authorization: "Bearer scope-only-a" } });
      expect(response.status).toBe(409);
      expect(failureReasonSchema.parse(await response.json()).error.details.reason).toBe("invalid-source-pin");
    } finally {
      await pool.query("update parameter_catalog.project_value_source_pins set locator_digest=$2 where binding_id=$1", [bindingId, original]);
      await pool.query("alter table parameter_catalog.project_value_source_pins enable trigger all");
    }
  });

  it("refuses a full source value when the pinned source disagrees with its ProjectValue", async () => {
    const pool = getRootPostgresPool(root)!;
    const bindingId = bindingIds.get("scope-project-b")!;
    await pool.query("alter table parameter_catalog.project_parameter_values disable trigger all");
    try {
      await pool.query(`update parameter_catalog.project_parameter_values set value='1002'::jsonb
        where id=(select current_value_id from parameter_catalog.project_parameter_bindings where id=$1)`, [bindingId]);
      const response = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations?selectedBindingId=${bindingId}`, { headers: { authorization: "Bearer scope-only-a" } });
      expect(response.status).toBe(409);
      expect(failureReasonSchema.parse(await response.json()).error.details.reason).toBe("source-value-disagreement");
    } finally {
      await pool.query(`update parameter_catalog.project_parameter_values set value='1001'::jsonb
        where id=(select current_value_id from parameter_catalog.project_parameter_bindings where id=$1)`, [bindingId]);
      await pool.query("alter table parameter_catalog.project_parameter_values enable trigger all");
    }
  });

  it("does not treat a forged identity marker as a legitimate unset value", async () => {
    const pool = getRootPostgresPool(root)!;
    const bindingId = bindingIds.get("scope-project-b")!;
    const original = (await pool.query<{ source_ref: string }>(`select value.source_ref from parameter_catalog.project_parameter_values value
      join parameter_catalog.project_parameter_bindings binding on binding.current_value_id=value.id where binding.id=$1`, [bindingId])).rows[0]!.source_ref;
    await pool.query("alter table parameter_catalog.project_parameter_values disable trigger all");
    try {
      await pool.query(`update parameter_catalog.project_parameter_values set source_ref='canonical-binding-identity'
        where id=(select current_value_id from parameter_catalog.project_parameter_bindings where id=$1)`, [bindingId]);
      const response = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations`, { headers: { authorization: "Bearer scope-only-a" } });
      expect(response.status).toBe(409);
      expect(failureReasonSchema.parse(await response.json()).error.details.reason).toBe("invalid-source-pin");
    } finally {
      await pool.query(`update parameter_catalog.project_parameter_values set source_ref=$2
        where id=(select current_value_id from parameter_catalog.project_parameter_bindings where id=$1)`, [bindingId, original]);
      await pool.query("alter table parameter_catalog.project_parameter_values enable trigger all");
    }
  });

  it("returns a missing-current-value failure instead of a zero count", async () => {
    const pool = getRootPostgresPool(root)!;
    const bindingId = bindingIds.get("scope-project-b")!;
    const currentValueId = (await pool.query<{ current_value_id: string }>("select current_value_id from parameter_catalog.project_parameter_bindings where id=$1", [bindingId])).rows[0]!.current_value_id;
    await pool.query("alter table parameter_catalog.project_parameter_bindings disable trigger all");
    try {
      await pool.query("update parameter_catalog.project_parameter_bindings set current_value_id='parlib-missing-value' where id=$1", [bindingId]);
      const response = await fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations`, { headers: { authorization: "Bearer scope-only-a" } });
      expect(response.status).toBe(409);
      expect(failureReasonSchema.parse(await response.json()).error.details.reason).toBe("missing-current-value");
    } finally {
      await pool.query("update parameter_catalog.project_parameter_bindings set current_value_id=$2 where id=$1", [bindingId, currentValueId]);
      await pool.query("alter table parameter_catalog.project_parameter_bindings enable trigger all");
    }
  });


  it("keeps counts and rows in one snapshot during a concurrent project change", async () => {
    let resume!: () => void;
    let reached!: () => void;
    const paused = new Promise<void>((resolve) => { reached = resolve; });
    pauseSummary = { reached, resume: new Promise<void>((resolve) => { resume = resolve; }) };
    const pending = fetch(`${baseUrl}/api/v2/catalog/definitions/${definitionId}/project-configurations`, { headers: { authorization: "Bearer scope-only-a" } });
    await paused;
    const pool = getRootPostgresPool(root)!;
    try {
      await pool.query("update public.projects set name='Concurrent name' where id='scope-project-b'");
      resume();
      const response = await pending;
      expect(response.status).toBe(200);
      const body = catalogProjectConfigurationsResponseSchema.parse(await response.json());
      expect(body.summary).toEqual({ configuredProjectCount: 2, configuredInstanceCount: 3 });
      expect(body.items.filter((item: { projectId: string }) => item.projectId === "scope-project-b").map((item: { projectName: string }) => item.projectName)).toEqual(["B", "B"]);
    } finally {
      resume(); pauseSummary = undefined;
      await pool.query("update public.projects set name='B' where id='scope-project-b'");
    }
  });

  it("rejects an inactive account despite a previously valid token", async () => {
    const pool = getRootPostgresPool(root)!;
    await pool.query("update public.users set is_active=false where id='only-a'");
    try {
      for (const path of [`/api/v2/catalog/definitions/${definitionId}`, `/api/v2/catalog/definitions/${definitionId}/project-configurations`, "/api/v1/parameters?projectId=scope-project-b"]) {
        const response = await fetch(`${baseUrl}${path}`, { headers: { authorization: "Bearer scope-only-a" } });
        expect([401, 403]).toContain(response.status);
      }
    } finally {
      await pool.query("update public.users set is_active=true where id='only-a'");
    }
  });
});

describe("R2-SCOPE controlled composition rejection, pure boundary evidence", () => {
  it("denies Catalog usage when the trusted resolver withholds parameter:view", async () => {
    const router = createRouter();
    const noView = { user: { id: "no-view", organizationId: "org-a", name: "Reader", title: "Reader", isActive: true }, organization: { id: "org-a", name: "A" }, roles: [], permissions: [] } as AuthContext;
    registerParameterCatalogApi(router, { resolveAuth: () => noView });
    const response = await router.handle({ method: "GET", path: `/api/v2/catalog/definitions/${definitionId}`, params: {}, query: {}, headers: {}, body: undefined, requestId: "no-view" });
    expect(response.status).toBe(403);
    const configurations = await requestJson(createHttpServer(router), `/api/v2/catalog/definitions/${definitionId}/project-configurations`);
    expect(configurations.status).toBe(403);
  });

  it.each([undefined, "", " padded", "bad\u0000id", "bad\u009fid"])("malformed role projectId %j cannot become a global grant", async (projectId) => {
    const router = createRouter();
    // Deliberately malformed resolver input tests fail-closed validation; this
    // controlled unit is not presented as authenticated Agent or PG evidence.
    const malformed = { user: { id: "malformed-user", organizationId: "org-a", name: "Malformed", title: "Admin", isActive: true }, organization: { id: "org-a", name: "A" }, roles: [{ roleId: "admin", projectId }], permissions: ["parameter:view"] } as AuthContext;
    registerParameterCatalogApi(router, { resolveAuth: () => malformed });
    const response = await router.handle({ method: "GET", path: `/api/v2/catalog/definitions/${definitionId}`, params: {}, query: {}, headers: {}, body: undefined, requestId: "controlled-scope" });
    expect(response.status).toBe(403);
  });
});
