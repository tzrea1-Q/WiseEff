import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createCatalogKernel } from "../../catalog-kernel/interface";
import { firstAcmePredecessor } from "../../catalog-publication/builder/predecessorHarness";
import { planMarkdownImport } from "../../catalog-publication/import/markdownImport";
import { CatalogSubjectId, ParameterDefinitionId } from "../../parameter-catalog-contract/index";
import { seedCompiledCatalogProjection } from "../../catalog-kernel/runtime/currentSnapshot";
import {
  CATALOG_RELEASE_HEADER,
  catalogDefinitionListResponseSchema,
  catalogDefinitionResponseSchema,
  catalogDefinitionRevisionListResponseSchema,
  catalogDefinitionRevisionResponseSchema,
  catalogDefinitionTimelineResponseSchema,
  catalogDocumentResponseSchema,
  catalogRevisionDocumentResponseSchema,
  catalogSubjectListResponseSchema,
  catalogSubjectResponseSchema,
} from "../../contracts/dtoSchemas/parameterCatalog";
import {
  createDisposableParameterCatalogDatabase,
  type ParameterCatalogDatabase,
} from "../../../testing/parameterCatalog";
import { requestJson } from "../../../test/testClient";
import { createCatalogReadHttpServer } from "./http";
import { kernelOnlyTimelineComposer, unregisteredProjection, zeroUsageProjection } from "./ports";
import type { CatalogReadPorts, TrustedCatalogScope } from "./types";

const scope: TrustedCatalogScope = {
  principalId: "user-org-admin",
  organizationId: "org-s8-read",
  actorKind: "org-admin",
  canReadCatalog: true,
  projectScope: { kind: "all" },
  canRegister: true,
  subjects: { kind: "all" },
  definitions: { kind: "all" },
};

describe("S8-READ HTTP against a real catalog snapshot", () => {
  let database: ParameterCatalogDatabase;
  let pool: pg.Pool;
  let ports: CatalogReadPorts;
  let releaseId: string;
  let releaseDigest: string;
  let previousReleaseId: string;

  beforeAll(async () => {
    database = await createDisposableParameterCatalogDatabase("s8read");
    const pins = await seedCompiledCatalogProjection(database.url);
    pool = new pg.Pool({ connectionString: database.url, max: 4 });
    const runtime = createCatalogKernel(pool);
    const loaded = await runtime.loadCurrentCatalog(pins.current);
    if (!loaded.ok) {
      throw new Error("seeded current catalog must load");
    }
    releaseId = loaded.value.release.id;
    releaseDigest = loaded.value.release.digest;
    previousReleaseId = pins.previous.id;
    const document = {
      pin: pins.current,
      snapshotKind: "current" as const,
      releaseSequence: 2,
      publishedAt: "2026-09-02T00:00:00Z",
      materializedAt: "2026-09-02T00:01:00Z",
      materializationFingerprint: loaded.value.materializationFingerprint,
    };
    ports = {
      runtime,
      readiness: {
        async current() {
          return { status: "ready", document };
        },
        async named(catalogReleaseId) {
          if (catalogReleaseId === pins.current.id) {
            return { status: "ready", document };
          }
          if (catalogReleaseId === pins.previous.id) {
            return {
              status: "ready",
              document: {
                ...document,
                pin: pins.previous,
                snapshotKind: "pinned",
                releaseSequence: 1,
                publishedAt: "2026-09-01T00:00:00Z",
              },
            };
          }
          return { status: "unknown" };
        },
      },
      registration: unregisteredProjection,
      usage: zeroUsageProjection,
      timeline: kernelOnlyTimelineComposer,
      authenticate: async () => ({ ok: true, scope }),
      loadRevisionExportSnapshot: async (pin) => pin.id === pins.current.id ? { ...firstAcmePredecessor().first,
        manifest: { ...firstAcmePredecessor().first.manifest, release: { ...firstAcmePredecessor().first.manifest.release, id: pins.current.id } } } : null,
    };
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await database?.close();
  });

  it("filters configuration schema subjects and multiple definition lifecycles over HTTP", async () => {
    const server = createCatalogReadHttpServer(ports);
    const schemas = await requestJson(server, "/api/v2/catalog/subjects?type=configuration-schema");
    expect(schemas.status).toBe(200);
    expect(catalogSubjectListResponseSchema.parse(schemas.body).items.every((item) => item.type === "configuration-schema")).toBe(true);
    const combined = await requestJson(server, "/api/v2/catalog/definitions?lifecycle=active,retired");
    const active = await requestJson(server, "/api/v2/catalog/definitions?lifecycle=active");
    const retired = await requestJson(server, "/api/v2/catalog/definitions?lifecycle=retired");
    expect(combined.status).toBe(200);
    expect(catalogDefinitionListResponseSchema.parse(combined.body).totalCount).toBe(
      catalogDefinitionListResponseSchema.parse(active.body).totalCount! + catalogDefinitionListResponseSchema.parse(retired.body).totalCount!
    );
    expect((await requestJson(server, "/api/v2/catalog/definitions?lifecycle=active,invalid")).status).toBe(400);
  });

  it("applies the subject type to the full definition collection", async () => {
    const server = createCatalogReadHttpServer(ports);
    const schemas = await requestJson(server, "/api/v2/catalog/definitions?type=configuration-schema");
    expect(schemas.status).toBe(200);
    expect(catalogDefinitionListResponseSchema.parse(schemas.body).items.every((item) => item.subject.type === "configuration-schema")).toBe(true);
    const drivers = await requestJson(server, "/api/v2/catalog/definitions?type=driver");
    const driverItems = catalogDefinitionListResponseSchema.parse(drivers.body).items;
    expect(driverItems.length).toBeGreaterThan(0);
    expect(driverItems.every((item) => item.subject.type === "driver")).toBe(true);
  });

  it("exports only visible active definitions for the current release and refuses a historical pin", async () => {
    const active = "pdef_acme_power_iin_max";
    const hidden = "pdef_acme_power_iin_min";
    const request = (readPorts: CatalogReadPorts) => requestJson<{ item: { document: string; skipped: { id: string; reason: string }[] } }>(
      createCatalogReadHttpServer(readPorts),
      `/api/v2/catalog/revision-document?catalogReleaseId=${releaseId}&definitionId=${active}&definitionId=${hidden}&definitionId=unknown`,
    );
    const limited: CatalogReadPorts = { ...ports, authenticate: async () => ({ ok: true, scope: { ...scope,
      definitions: { kind: "only", ids: [ParameterDefinitionId(active)], fingerprint: "limited" } } }) };
    const exported = await request(limited);
    expect(exported.status).toBe(200);
    expect(exported.body.item.document).toContain("## `iin_max`");
    expect(exported.body.item.document).not.toContain("## `iin_min`");
    expect(exported.body.item.skipped).toEqual([{ id: hidden, reason: "not-visible" }, { id: "unknown", reason: "not-visible" }]);
    const stale = await requestJson(createCatalogReadHttpServer(ports),
      `/api/v2/catalog/revision-document?catalogReleaseId=${previousReleaseId}&definitionId=${active}`);
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ error: { details: { reason: "release-drift" } } });
    const forbidden = await request({ ...ports, authenticate: async () => ({ ok: true, scope: { ...scope, canReadCatalog: false } }) });
    expect(forbidden.status).toBe(403);
    const agent = await request({ ...limited, authenticate: async () => ({ ok: true, scope: { ...scope, actorKind: "agent",
      definitions: { kind: "only", ids: [ParameterDefinitionId(active)], fingerprint: "limited" } } }) });
    expect(agent.status).toBe(200);
    expect(agent.body.item).toEqual(exported.body.item);
    const atLimit = await requestJson(createCatalogReadHttpServer(ports),
      `/api/v2/catalog/revision-document?catalogReleaseId=${releaseId}&${Array.from({ length: 128 }, () => `definitionId=${active}`).join("&")}`);
    expect(atLimit.status).toBe(200);
    const tooMany = await requestJson(createCatalogReadHttpServer(ports),
      `/api/v2/catalog/revision-document?catalogReleaseId=${releaseId}&${Array.from({ length: 129 }, () => `definitionId=${active}`).join("&")}`);
    expect(tooMany.status).toBe(400);
    const drift = await requestJson(createCatalogReadHttpServer(ports),
      `/api/v2/catalog/revision-document?catalogReleaseId=${previousReleaseId}&definitionId=${active}`,
      { headers: { [CATALOG_RELEASE_HEADER]: releaseId } });
    expect(drift.status).toBe(409);
  });

  it("exports a whole visible driver with editable child definitions and lossless read-only references", async () => {
    const source = firstAcmePredecessor().first;
    const driver = source.documents.find(item => item.kind === "subject")!;
    const definition = source.documents.find(item => item.kind === "definition")!;
    const driverId = driver.content.id;
    const child = (id: string, ownerSubjectId?: string, name = "port") => ({ ...driver, content: { ...driver.content, id,
      kind: "node-type" as const, ownerSubjectId, selector: { ...driver.content.selector, kind: "node-type-name" as const, value: name } } });
    const entry = (key: string, subjectId = driverId, revision: Partial<typeof definition.content.revision> = {}) => ({ ...definition,
      content: { ...definition.content, id: `pdef_${key}`, subjectId, propertyKey: key, revision: { ...definition.content.revision, ...revision } } });
    const port = child("csub_port", driverId);
    const hiddenChild = child("csub_private", driverId, "private-port");
    const standalone = child("csub_independent");
    const editable = Array.from({ length: 129 }, (_, index) => entry(`limit_${index}`));
    const childEntry = entry("port_limit", port.content.id);
    const note = "First line\n## `forged` Second heading";
    const reference = entry("reference", port.content.id, { documentation: note, examples: [17] });
    const deprecated = entry("old_limit", driverId, { lifecycle: "deprecated", successorDefinitionId: "pdef_hidden" });
    const retired = entry("retired_limit", driverId, { lifecycle: "retired" });
    const blocked = [entry("hidden"), entry("hidden_node", hiddenChild.content.id), entry("independent_limit", standalone.content.id)];
    const all = [...editable, childEntry, reference, deprecated, retired, ...blocked];
    const pinned = { ...source, manifest: { ...source.manifest, release: { ...source.manifest.release, id: releaseId } },
      documents: [driver, port, standalone, hiddenChild, ...all] };
    const restricted: TrustedCatalogScope = { ...scope,
      subjects: { kind: "only", ids: [driverId, port.content.id, standalone.content.id].map(CatalogSubjectId), fingerprint: "subjects" },
      definitions: { kind: "only", ids: all.filter(item => item !== blocked[0]).map(item => ParameterDefinitionId(item.content.id)), fingerprint: "defs" } };
    const request = (auth: TrustedCatalogScope, id = driverId, pin = releaseId, extra = "", digest = releaseDigest) => requestJson(createCatalogReadHttpServer({ ...ports,
      authenticate: async () => ({ ok: true, scope: auth }), loadRevisionExportSnapshot: async () => pinned }),
    `/api/v2/catalog/revision-document?catalogReleaseId=${pin}&driverSubjectId=${id}&catalogReleaseDigest=${digest}${extra}`);
    const response = await request(restricted);
    expect(response.status).toBe(200);
    const { item } = catalogRevisionDocumentResponseSchema.parse(response.body);
    expect(item.document).toContain("# NodeType `port`\n\nparent: acme,power");
    expect(item.document).toContain(JSON.stringify(note));
    expect(item.document).toContain('"examples": [\n>     17');
    expect(item.skipped).toEqual(expect.arrayContaining([{ id: reference.content.id, reason: "documentation-not-expressible" },
      { id: retired.content.id, reason: "retired" }, { id: deprecated.content.id, reason: "deprecated" }]));
    expect(item.skipped).toHaveLength(3);
    for (const row of blocked) expect(JSON.stringify(item)).not.toContain(row.content.propertyKey);
    const reimport = planMarkdownImport(item.document, "acme,power.md", pinned);
    expect(reimport.noChange).toBe(true);
    expect(reimport.entries.map(row => row.definitionId).sort()).toEqual([...editable, childEntry].map(row => row.content.id).sort());
    expect((await request({ ...restricted, canReadCatalog: false })).status).toBe(403);
    expect((await request(restricted, hiddenChild.content.id)).status).toBe(404);
    expect((await request(restricted, port.content.id)).status).toBe(404);
    expect((await request({ ...restricted, subjects: { kind: "only", ids: [], fingerprint: "none" } })).status).toBe(404);
    expect((await request(restricted, driverId, previousReleaseId)).status).toBe(409);
    expect((await request(restricted, driverId, releaseId, "", `sha256:${"0".repeat(64)}`)).status).toBe(409);
    expect((await request(restricted, driverId, releaseId, "", "")).status).toBe(400);
    for (const extra of ["&definitionId=pdef_limit_0", `&driverSubjectId=${driverId}`]) {
      expect((await request(restricted, driverId, releaseId, extra)).status).toBe(400);
    }
    const empty = await request({ ...restricted, definitions: { kind: "only", ids: [], fingerprint: "none" } });
    expect(catalogRevisionDocumentResponseSchema.parse(empty.body).item).toEqual({ document: expect.stringContaining("没有可见参数"), skipped: [] });
  });

  it("skips individually when documentation or another field cannot round trip", async () => {
    const source = firstAcmePredecessor().first;
    const definition = source.documents.find((item) => item.kind === "definition");
    if (!definition || definition.kind !== "definition") throw new Error("fixture missing");
    for (const [revision, reason] of [
      [{ documentation: "第一段\n\n## 文档标题" }, "documentation-not-expressible"],
      [{ documentation: "说明\n```\n未闭合" }, "documentation-not-expressible"],
      [{ description: "第一行\n第二行" }, "not-round-trippable"],
    ] as const) {
      const changed = { ...source, manifest: { ...source.manifest, release: { ...source.manifest.release, id: releaseId } }, documents: source.documents.map((item) => item === definition
        ? { ...definition, content: { ...definition.content, revision: { ...definition.content.revision, ...revision } } } : item) };
      const readPorts = { ...ports, loadRevisionExportSnapshot: async () => changed };
      const response = await requestJson<{ item: { document: string; skipped: { id: string; reason: string }[] } }>(
        createCatalogReadHttpServer(readPorts),
        `/api/v2/catalog/revision-document?catalogReleaseId=${releaseId}&definitionId=${definition.content.id}`,
      );
      expect(response.status).toBe(200);
      expect(response.body.item.document).not.toContain("## `iin_max`");
      expect(response.body.item.skipped).toEqual([{ id: definition.content.id, reason }]);
    }
  });

  it("exports valid entries alongside an unrepresentable definition", async () => {
    const source = firstAcmePredecessor().first;
    const original = source.documents.find((item) => item.kind === "definition");
    if (!original || original.kind !== "definition") throw new Error("fixture missing");
    const invalid = { ...original, content: { ...original.content, revision: { ...original.content.revision, documentation: "## 标题" } } };
    const valid = { ...original, content: { ...original.content, id: "pdef_acme_power_iin_min", propertyKey: "iin_min" } };
    const changed = { ...source, manifest: { ...source.manifest, release: { ...source.manifest.release, id: releaseId } },
      documents: [...source.documents.filter((item) => item !== original), invalid, valid] };
    const readPorts = { ...ports, loadRevisionExportSnapshot: async () => changed };
    const response = await requestJson<{ item: { document: string; skipped: { id: string; reason: string }[] } }>(
      createCatalogReadHttpServer(readPorts),
      `/api/v2/catalog/revision-document?catalogReleaseId=${releaseId}&definitionId=${invalid.content.id}&definitionId=${valid.content.id}&definitionId=unknown`,
    );
    expect(response.status).toBe(200);
    expect(response.body.item.document).toContain("## `iin_min`");
    expect(response.body.item.document).not.toContain("## `iin_max`");
    expect(response.body.item.skipped).toEqual([{ id: invalid.content.id, reason: "documentation-not-expressible" },
      { id: "unknown", reason: "unknown" }]);
  });

  it("closes all nine GET routes through Kernel over HTTP with the release header", async () => {
    const server = createCatalogReadHttpServer(ports);

    const catalog = await requestJson(server, "/api/v2/catalog");
    expect(catalog.status).toBe(200);
    expect(catalog.headers.get(CATALOG_RELEASE_HEADER)).toBe(releaseId);
    const document = catalogDocumentResponseSchema.parse(catalog.body);
    if (!document.item) throw new Error("expected published catalog");
    expect(document.item.status).toBe("ready");
    expect(document.item.catalogReleaseId).toBe(releaseId);
    expect(document.item.digest).toMatch(/^sha256:/);
    expect(document.item.materializationFingerprint).toMatch(/^sha256:/);

    const subjects = await requestJson(server, "/api/v2/catalog/subjects");
    expect(subjects.status).toBe(200);
    expect(subjects.headers.get(CATALOG_RELEASE_HEADER)).toBe(releaseId);
    const subjectList = catalogSubjectListResponseSchema.parse(subjects.body);
    expect(subjectList.items.some((item) => item.id === "csub_acme_power")).toBe(true);
    expect(subjectList.items[0]?.registration.status).toBe("unregistered");

    const subject = await requestJson(server, "/api/v2/catalog/subjects/csub_acme_power");
    expect(subject.status).toBe(200);
    const subjectBody = catalogSubjectResponseSchema.parse(subject.body);
    expect(subjectBody.item.canonicalName).toContain("acme");
    expect(subjectBody.item.definitionCounts.active).toBeGreaterThan(0);

    const subjectDefinitions = await requestJson(
      server,
      `/api/v2/catalog/subjects/csub_acme_power/definitions?catalogReleaseId=${previousReleaseId}`,
    );
    expect(subjectDefinitions.status, JSON.stringify(subjectDefinitions.body)).toBe(200);
    const subjectDefinitionList = catalogDefinitionListResponseSchema.parse(subjectDefinitions.body);
    expect(subjectDefinitionList.items.length).toBeGreaterThan(0);

    const definitions = await requestJson(
      server,
      `/api/v2/catalog/definitions?catalogReleaseId=${previousReleaseId}`,
    );
    expect(definitions.status).toBe(200);
    const definitionList = catalogDefinitionListResponseSchema.parse(definitions.body);
    const firstDefinition = definitionList.items[0];
    expect(firstDefinition).toBeDefined();

    const currentDefinition = await requestJson(
      server,
      "/api/v2/catalog/definitions/pdef_acme_power_iin_min",
    );
    expect(currentDefinition.status).toBe(200);
    catalogDefinitionResponseSchema.parse(currentDefinition.body);

    const definition = await requestJson(
      server,
      `/api/v2/catalog/definitions/${firstDefinition!.id}?catalogReleaseId=${previousReleaseId}`,
    );
    expect(definition.status).toBe(200);
    const definitionBody = catalogDefinitionResponseSchema.parse(definition.body);
    expect(definitionBody.item.currentRevision.id).toBeTruthy();

    const revisions = await requestJson(
      server,
      `/api/v2/catalog/definitions/${firstDefinition!.id}/revisions?catalogReleaseId=${previousReleaseId}`,
    );
    expect(revisions.status).toBe(200);
    const revisionList = catalogDefinitionRevisionListResponseSchema.parse(revisions.body);
    expect(revisionList.items[0]?.id).toBe(definitionBody.item.currentRevision.id);

    const revision = await requestJson(
      server,
      `/api/v2/catalog/definitions/${firstDefinition!.id}/revisions/${definitionBody.item.currentRevision.id}?catalogReleaseId=${previousReleaseId}`,
    );
    expect(revision.status).toBe(200);
    const revisionBody = catalogDefinitionRevisionResponseSchema.parse(revision.body);
    expect(revisionBody.item.id).toBe(definitionBody.item.currentRevision.id);

    const missingRevision = await requestJson(
      server,
      `/api/v2/catalog/definitions/${firstDefinition!.id}/revisions/drev_does_not_exist?catalogReleaseId=${previousReleaseId}`,
    );
    expect(missingRevision.status).toBe(404);
    expect(
      (missingRevision.body as { error: { details: { reason: string } } }).error.details.reason,
    ).toBe("definition-not-found");

    const currentRevisions = await requestJson(
      server,
      "/api/v2/catalog/definitions/pdef_acme_power_iin_min/revisions",
    );
    expect(currentRevisions.status).toBe(200);
    catalogDefinitionRevisionListResponseSchema.parse(currentRevisions.body);

    const timeline = await requestJson(
      server,
      `/api/v2/catalog/definitions/${firstDefinition!.id}/timeline?catalogReleaseId=${previousReleaseId}`,
    );
    expect(timeline.status).toBe(200);
    const timelineBody = catalogDefinitionTimelineResponseSchema.parse(timeline.body);
    expect(timelineBody.items.every((item) => item.kind === "catalog-publication")).toBe(true);

    const unknown = await requestJson(server, "/api/v2/catalog/subjects/csub_missing");
    expect(unknown.status).toBe(404);
    expect((unknown.body as { error: { details: { reason: string } } }).error.details.reason).toBe(
      "subject-not-published",
    );

    const stale = await requestJson(server, "/api/v2/catalog/subjects", {
      headers: { [CATALOG_RELEASE_HEADER]: "crel_stale" },
    });
    expect(stale.status).toBe(409);
    expect((stale.body as { error: { details: { reason: string } } }).error.details.reason).toBe(
      "release-drift",
    );
  });
});
