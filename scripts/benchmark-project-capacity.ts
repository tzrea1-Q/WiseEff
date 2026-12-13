// Use only an isolated test cluster. The harness provisions lab roles and a disposable database.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createWiseEffServer } from "../server/app";
import { createPostgresDatabase } from "../server/shared/database/client";
import { createLocalObjectStore } from "../server/modules/logs/objectStore";
import { createTrustedRefusalAuditSink } from "../server/modules/audit/trustedRefusalSink";
import { addConfigSetFile, createConfigSet } from "../server/modules/parameter-files/configSetService";
import { uploadProjectParameterFile } from "../server/modules/parameter-files/service";
import { makeTestAuthContext } from "../server/testing/authContext";
import { installDriverSourceFixture } from "../server/testing/parameterCatalog/driverSource";
import { withTempDatabase } from "../server/testing/tempDatabase";
import { dropLabRuntimeLogins, provisionPublicationRuntimeLogins } from "../server/testing/labRuntimeLogins";
import { measureProjectCapacity } from "./project-capacity-workload";

const projects = Number(process.argv[2] ?? 1);
assert(Number.isInteger(projects) && projects >= 1 && projects <= 100);
assert(process.env.TEST_DATABASE_URL?.trim(), "A disposable TEST_DATABASE_URL is required");
const organizationId = "capacity-org";
const userId = "capacity-user";
const home = makeTestAuthContext({ organizationId, userId, roles: [{ roleId: "admin", projectId: null }] });
const drivers = Array.from({ length: 100 }, (_, i) =>
  i
    ? { subjectId: "csub_capacity_" + i, compatible: "capacity,device-" + i }
    : { subjectId: "csub_acme_power", compatible: "acme,power" },
);
const report = (data: object) => console.log(JSON.stringify({ event: "capacity", ...data }));
type Target = { projectId: string; configSetId: string };
await withTempDatabase({ prefix: "projectload", migrate: true }, async ({ connectionString }) => {
  const db = createPostgresDatabase(connectionString);
  const runToken = randomUUID().replaceAll("-", "").slice(0, 16);
  const directory = await mkdtemp(join(tmpdir(), "capacity-"));
  const objectStore = createLocalObjectStore(directory);
  const roles = await provisionPublicationRuntimeLogins(connectionString, { mode: "lab", runToken });
  const api = createPostgresDatabase(roles.apiUrl);
  const server = createWiseEffServer({
    db: api,
    objectStore,
    dtsReloadRefusalAuditSink: createTrustedRefusalAuditSink(db),
  });
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert(address && typeof address !== "string");
    const url = "http://127.0.0.1:" + address.port;
    async function request<T>(path: string, body?: object) {
      const start = performance.now();
      const response = await fetch(url + path, {
        method: body ? "POST" : "GET",
        headers: { "x-wiseeff-user": userId, "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(180000),
      });
      const raw = await response.text();
      if (!response.ok) throw new Error(path + " " + response.status + " " + raw.slice(0, 500));
      return {
        data: JSON.parse(raw) as T,
        ms: Math.round(performance.now() - start),
        bytes: Buffer.byteLength(raw),
      };
    }
    await db.query("insert into organizations(id,name) values ($1,$1)", [organizationId]);
    await db.query(
      "insert into users(id,organization_id,name,title,is_active) values ($1,$2,$1,'Benchmark',true)",
      [userId, organizationId],
    );
    await db.query(
      "insert into user_role_bindings(id,user_id,organization_id,role_id) values ($1,$1,$2,'admin')",
      [userId, organizationId],
    );
    await installDriverSourceFixture(db, home, {
      ...drivers[0]!,
      additionalDrivers: drivers.slice(1),
      capacityPropertiesPerDriver: 100,
      businessName: "Capacity",
      driverName: "Devices",
      idempotencyKey: "capacity-drivers",
      reason: "Capacity benchmark",
    });
    const catalog = (await request<{ item: { catalogReleaseId: string } }>("/api/v2/catalog?view=library")).data
      .item;
    const definitions =
      "/api/v2/catalog/definitions?view=library&limit=50&subjectLifecycle=active&catalogReleaseId=" +
      catalog.catalogReleaseId;
    assert.equal((await request<{ totalCount: number }>(definitions)).data.totalCount, 10000);
    const resource = (
      await request<{ item: { resourceId: string } }>("/api/v2/shared-dtsi", {
        name: "Capacity",
        members: [{ sourceName: "base.dtsi", content: "/ { board: device {}; };" }],
        changeDescription: "Capacity",
      })
    ).data.item.resourceId;
    const root = "/api/v2/shared-dtsi/" + resource;
    const previewId = (
      await request<{ item: { id: string } }>(root + "/publication-preview", { expectedRevision: 1 })
    ).data.item.id;
    const versionId = (
      await request<{ item: { id: string } }>(root + "/publications", { previewId, idempotencyKey: resource })
    ).data.item.id;
    const platformBaselineVersionId = (
      await request<{ item: { id: string } }>("/api/v2/dts-platform-versions", {
        name: "Capacity platform",
        pins: [{ resourceId: resource, versionId, mountPath: "common" }],
        configSource: '/dts-v1/;\n/include/ "common/base.dtsi"\n/ { compatible="test,capacity"; };',
      })
    ).data.item.id;
    const targets: Target[] = [];
    for (let i = 0; i < projects; i++) {
      const start = performance.now();
      const projectId = "capacity-" + i;
      await db.query(
        "insert into projects(id,organization_id,name,code,status) values ($1,$2,$1,$1,'initialized')",
        [projectId, organizationId],
      );
      const { id: configSetId } = await createConfigSet(db, home, { projectId, name: "Capacity" });
      const nodes = Array.from({ length: 30 }, (_, n) => {
        const driver = drivers[(n + i) % drivers.length]!;
        const props = Array.from(
          { length: 100 },
          (_, k) => "capacity_" + k + " = <" + (30 + (i % 10)) + ">;",
        ).join("\n");
        return "sensor-" + n + ' { compatible="' + driver.compatible + '";\n' + props + "\n};";
      });
      const source = "/dts-v1/;\n/plugin/;\n&board {\n" + nodes.join("\n") + "\n};";
      const overlay = await uploadProjectParameterFile(db, objectStore, home, {
        projectId,
        fileName: "overlay.dts",
        bytes: Buffer.from(source),
      });
      const fileId = overlay.file.id;
      await addConfigSetFile(db, home, { configSetId, fileId, role: "overlay", sortOrder: 0 });
      const base = "/api/v1/projects/" + projectId + "/config-sets/" + configSetId + "/member-addition/";
      const input = { fileId, role: "overlay", sortOrder: 0, platformBaselineVersionId };
      const preview = await request<{ item: { proofToken: string } }>(base + "preview", input);
      const apply = await request(base + "apply", {
        ...input,
        proofToken: preview.data.item.proofToken,
        reason: "Capacity",
        clientMutationId: randomUUID(),
      });
      targets.push({ projectId, configSetId });
      report({ project: i + 1, applyMs: apply.ms, totalMs: Math.round(performance.now() - start) });
    }
    const counts = await db.query<{ project_id: string; n: number }>(
      "select project_id,count(*)::int n from parameter_catalog.current_project_parameter_bindings where organization_id=$1 group by project_id",
      [organizationId],
    );
    assert.equal(counts.rows.length, projects);
    for (const row of counts.rows) assert.equal(row.n, 3000);
    const coverage = await db.query<{ n: number }>(
      "select count(distinct definition_id)::int n from parameter_catalog.current_project_parameter_bindings where organization_id=$1",
      [organizationId],
    );
    if (projects === 100) assert.equal(coverage.rows[0]!.n, 10000);
    await db.query("analyze");
    report({ projects: targets.length, instances: projects * 3000, definitions: 10000 });
    await measureProjectCapacity(db, roles.apiUrl, objectStore, targets, definitions, organizationId);
  } finally {
    server.close();
    await api.close();
    await db.close();
    await dropLabRuntimeLogins(connectionString, runToken);
    await rm(directory, { recursive: true, force: true });
  }
});
