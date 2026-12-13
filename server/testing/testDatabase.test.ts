import { afterEach, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import ts from "typescript";

import type { QueryResult } from "../shared/database/client";
import { applyMigrations } from "../shared/database/migrations";
import { provisionPublicationRuntimeLogins } from "../modules/catalog-publication/runtime/provisionRuntimeLogins";
import { provisionPublicationRuntimeLogins as provisionLabRuntimeLogins } from "./labRuntimeLogins";
import { isEphemeralTestDatabaseName } from "../modules/catalog-publication/authorization";
import { applyTestMigrations, migrationsDir, withAdminClient, withTempDatabase } from "./tempDatabase";
import { readCanonicalSchemaFingerprint } from "./parameterCatalog";
import {
  createEphemeralTestDatabase,
  createInMemoryTestDatabase,
  createSerializedTestQueryable,
  dropTestDatabase,
  hasTestClusterRoleCatalogLock,
  isTestDatabaseAvailable,
  testDatabasePrefixPattern,
  withTestClusterRoleCatalogLock,
  type InMemoryTestDatabase
} from "./testDatabase";

describe("test database query scheduling", () => {
  it("routes server test migration imports through the cluster lease wrapper", () => {
    expect(applyMigrations).toBe(applyTestMigrations);
    expect(provisionPublicationRuntimeLogins).toBe(provisionLabRuntimeLogins);
  });

  it("serializes concurrent service queries on the transaction client", async () => {
    let activeQueries = 0;
    let maximumConcurrentQueries = 0;
    const execute = async <Row,>(text: string): Promise<QueryResult<Row>> => {
      activeQueries += 1;
      maximumConcurrentQueries = Math.max(maximumConcurrentQueries, activeQueries);
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      activeQueries -= 1;
      return { rows: [{ text }] as Row[], rowCount: 1 };
    };
    const queryable = createSerializedTestQueryable(execute);

    const results = await Promise.all([
      queryable.query<{ text: string }>("first"),
      queryable.query<{ text: string }>("second"),
      queryable.query<{ text: string }>("third")
    ]);

    expect(maximumConcurrentQueries).toBe(1);
    expect(results.map((result) => result.rows[0]?.text)).toEqual(["first", "second", "third"]);
  });
});

const databaseAvailable = await isTestDatabaseAvailable();

describe("fresh database fixture policy", () => {
  it("enumerates migration replay, role guard, concurrency, and database lifecycle callers", async () => {
    const fresh: Record<string, string[]> = {};
    const manual: string[] = [];
    const root = path.dirname(path.dirname(migrationsDir));
    for (const directory of ["server", "scripts", "e2e"]) {
      for (const file of (await fs.readdir(path.join(root, directory), { recursive: true }))
        .filter((name) => /\.(test|spec)\.ts$/.test(name))) {
        const relative = `${directory}/${file}`;
        const source = ts.createSourceFile(relative, await fs.readFile(path.join(root, relative), "utf8"), ts.ScriptTarget.Latest, true);
        const helpers = source.statements.filter(ts.isImportDeclaration).flatMap((statement) => {
          const bindings = statement.importClause?.namedBindings;
          return ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text.endsWith("/tempDatabase")
            && bindings && ts.isNamedImports(bindings)
            ? bindings.elements.filter((element) => (element.propertyName ?? element.name).text === "withTempDatabase")
              .map((element) => element.name.text)
            : [];
        });
        let createsFresh = false;
        const visit = (node: ts.Node) => {
          if (ts.isCallExpression(node)) {
            if (ts.isIdentifier(node.expression) && helpers.includes(node.expression.text)) {
              const options = node.arguments[0];
              expect(ts.isObjectLiteralExpression(options)).toBe(true);
              if (ts.isObjectLiteralExpression(options)) {
                const properties = options.properties.filter(ts.isPropertyAssignment);
                const mode = properties.find((property) => property.name.getText(source) === "migrate")?.initializer;
                if (mode?.kind === ts.SyntaxKind.TrueKeyword || mode?.kind === ts.SyntaxKind.FalseKeyword) {
                  const prefix = properties.find((property) => property.name.getText(source) === "prefix")?.initializer;
                  expect(prefix && ts.isStringLiteral(prefix)).toBe(true);
                  if (prefix && ts.isStringLiteral(prefix)) (fresh[relative] ??= []).push(`${prefix.text}:${mode.getText(source)}`);
                }
              }
            }
            const sql = node.arguments[0];
            if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "query" && sql) {
              const text = ts.isStringLiteralLike(sql) ? sql.text : ts.isTemplateExpression(sql) ? sql.head.text : "";
              if (/^create database /i.test(text.trimStart())) createsFresh = true;
            }
          }
          ts.forEachChild(node, visit);
        };
        visit(source);
        if (createsFresh) manual.push(relative);
      }
    }
    for (const prefixes of Object.values(fresh)) prefixes.sort();
    expect(fresh).toEqual({
      "scripts/wayfinder/parameter-catalog-rehearsal.integration.test.ts": [
        "wayfinder671_checksums:false", "wayfinder671_external_source:false", "wayfinder671_external_target_source:false",
        "wayfinder671_fdw_secret:false", "wayfinder671_import_cleanup:false", "wayfinder671_import_rollback:false",
        "wayfinder671_legacy_twin:false", "wayfinder671_log_scan:false", "wayfinder671_nonempty:false",
        "wayfinder671_psql_gexec:false", "wayfinder671_psql_lexer:false", "wayfinder671_rollback:false",
        "wayfinder671_source:false", "wayfinder671_unknown:false", "wayfinder671_zero_source:false"
      ],
      "server/modules/agent/xiaoze/checkpointOwnership.integration.test.ts": ["checkpointupgrade:false"],
      "server/modules/agent/xiaoze/durableAgentResume.integration.test.ts": ["xiaoze_concurrent_admission:true", "xiaoze_owned_backend_loss:true"],
      // Replay the pre-snapshot schema with populated, pinned parameter history.
      "server/modules/audit/historicalAttributionUpgrade.integration.test.ts": ["history_upgrade:false"],
      "server/modules/catalog-kernel/schema/catalogSchemaPrivileges.integration.test.ts": ["pcat_compat:false", "pcat_floor:false", "pcat_fresh:false", "pcat_privileges:true", "pcat_upgrade:false"],
      "server/modules/catalog-kernel/security/catalogRoles.integration.test.ts": ["pcat_rbac_0138_replay:false", "pcat_rbac_0170_upgrade:false", "pcat_rbac_0179:false", "pcat_rbac_0179_v1:false", "pcat_rbac_floor:false", "pcat_rbac_fresh:true", "pcat_rbac_missing:false", "pcat_rbac_upgrade:false"],
      "server/modules/catalog-kernel/security/retainedDismissedIdentities.integration.test.ts": ["retainedfresh:true", "retainedids:false"],
      // Freeze a pending publication on the pre-checkpoint schema before applying 0376.
      "server/modules/catalog-publication/persistence/activationCheckpoint.integration.test.ts": ["catproofupgrade:false"],
      "server/modules/catalog-publication/persistence/markdownSourceUpgrade.integration.test.ts": ["md_source_upgrade:false"],
      "server/modules/catalog-publication/persistence/schema.integration.test.ts": ["cp02pop:false"],
      "server/modules/catalog-publication/previewGrowth.integration.test.ts": ["previewgrowth:false"],
      // The cleanup upgrade must create its API LOGIN before the erasure routines exist.
      "server/modules/catalog-publication/runtime/definitionCleanupUpgrade.integration.test.ts": ["cleanup_acl_upgrade:false"],
      "server/modules/catalog-publication/runtime/draftReadUpgrade.integration.test.ts": ["draft_acl_upgrade:false", "structure_baseline_upgrade:false"],
      "server/modules/catalog-publication/runtime/sourceSuspensionUpgrade.integration.test.ts": ["scope_acl_upgrade:false"],
      // Replay 0331 with existing API logins before replacing the bounded read RPC.
      // Install a legacy release and receipt before testing the first checkpoint prewarm.
      "server/modules/catalog-publication/runtime/prewarmCheckpoint.integration.test.ts": ["prewarmupgrade:false"],
      "server/modules/catalog-publication/runtime/sourceSuspensionReadUpgrade.integration.test.ts": ["suspension_read_upgrade:false"],
      // Replay pre-0260 authors and published revisions to prove truthful backfill.
      "server/modules/knowledge/historicalAttribution.migration.integration.test.ts": ["history1386upgrade:false"],
      "server/modules/logs/sourceIndexWorker.integration.test.ts": ["stmtupgrade:false"],
      "server/modules/logs/webhookMigration.acl.integration.test.ts": ["whacl:false"],
      "server/modules/parameter-bindings/binding/propertyDeleteMigration.integration.test.ts": ["deleteupgrade:false"],
      "server/modules/parameter-bindings/binding/sourceOccurrenceMigration.integration.test.ts": ["src_occ_0151:false"],
      // Seed the published Catalog before replaying the subject-identity migration.
      "server/modules/parameter-catalog-api/publication/subjectIdentity.integration.test.ts": ["identity1577:false"],
      "server/modules/parameter-catalog-migration/sourceOccurrenceGuard.integration.test.ts": ["srcintegrityupgrade:false"],
      "server/modules/parameter-files/canonicalJsonSource.integration.test.ts": ["json_digest_upgrade:false"],
      "server/modules/parameter-files/memberAdditionIntentUpgrade.integration.test.ts": ["intentupgrade:false"],
      // Provision an API LOGIN on 0334, then replay its bounded 0335 grants.
      "server/modules/parameter-governance/moduleStructure/driverPublicationMigration.integration.test.ts": ["module_driver_upgrade:false"],
      "server/modules/parameter-kernel/parameterIdentityMode.integration.test.ts": ["test_t1080ci2_identity:false"],
      "server/modules/parameter-specs/specReviewTenantEvidence.integration.test.ts": ["mig0055:false"],
      "server/modules/parameter-topology/manifestBackfillMigration.test.ts": ["mig0054:false"],
      "server/modules/parameter-topology/declaredBuildInputsUpgrade.integration.test.ts": ["cppinputupgrade:false"],
      "server/modules/parameter-topology/migration.test.ts": ["mig14-provenance-matrix:false", "mig14-red-constraints:false", "mig14-upgrade:false"],
      "server/modules/parameter-topology/schemaMigration.test.ts": ["schema_mig:false"],
      "server/modules/parameters/initializationService.test.ts": ["initretire:false"],
      "server/modules/parameters/moduleParentRepairMigration.test.ts": ["mig0109:false"],
      // Replay populated project memberships and the pre-cutover edit policy.
      "server/modules/projects/members.authorization.integration.test.ts": ["membercutover:false"],
      "server/modules/projects/members.migration.integration.test.ts": ["projectmembers:false"],
      "server/modules/release-verification/core/migration.integration.test.ts": ["s10per:false"],
      "server/modules/shared-dtsi/organizationErasure.integration.test.ts": ["orgdtsiupgrade:false"],
      // Replay existing API LOGIN grants before the durable cleanup boundary exists.
      "server/modules/users/organizationErasure.integration.test.ts": ["erasureupgrade:false"],
      "server/modules/users/organizationLifecycle.integration.test.ts": ["lifecycleupgrade:false"],
      // Backend termination must own its database and physical connections.
      "server/shared/database/clientConnectionRecovery.integration.test.ts": ["client_pool_recovery:false", "client_tx_recovery:false"],
      "server/shared/database/migrationCompatibility.integration.test.ts": ["purge_bounds:false", "purge_cutover:false", "purge_existing:false", "purge_retry:false"],
      // Upgrade pre-0382 published platform versions with and without an existing project revision.
      "server/shared/database/platformDirectoryIncludesMigration.integration.test.ts": ["platform_dir_upgrade:false"],
      // Replay the DTS migrations against their historical schema, inline source and pre-existing API logins.
      "server/shared/database/fileOccurrenceIndexMigration.integration.test.ts": ["file_occurrence_upgrade:false", "managed_dts_schema:false"],
      // Exercise the already provisioned API LOGIN and immutable platform history before adding their drafts.
      "server/shared/database/platformDraftMigration.integration.test.ts": ["platform_draft_upgrade:false", "platform_receipt_upgrade:false"],
      "server/shared/database/projectDefinitionAdoptionMigration.integration.test.ts": ["dts_adoption_upgrade:false"],
      "server/shared/database/projectUsageMigration.integration.test.ts": ["usage_upgrade:false"],
      // Replay 0335, verify compatible comma-spaces in 0336, then restore the old Catalog predicate.
      "server/testing/parameterCatalog/compatibleCommaSpacesMigration.integration.test.ts": ["compatible_spaces:false"],
      // Compare exact Catalog changes and restore the historical projection around 0335.
      "server/testing/parameterCatalog/driverPublicationFingerprint.integration.test.ts": ["driver_catalog:false"],
      // Replay 0337→0338 and restore the prior property predicate to verify the Catalog fingerprint.
      "server/testing/parameterCatalog/longPropertyKeyMigration.integration.test.ts": ["long_property_key:false"],
      // Compare the Catalog projection before and after replaying migration 0334.
      "server/testing/parameterCatalog/receiptMigration.integration.test.ts": ["receipt_catalog:false"],
      "server/testing/testDatabase.test.ts": ["cleanup_race:false", "emptycompare:false", "freshcompare:true", "freshguard:true", "role_lease_a:false", "role_lease_b:false"]
    });
    expect(manual.sort()).toEqual([
      "scripts/wayfinder/parameter-catalog-rehearsal.integration.test.ts",
      "server/modules/parameter-specs/populatedUpgrade.integration.test.ts",
      "server/shared/database/migrations.test.ts",
      "server/testing/parameterCatalog/database.test.ts"
    ]);
  });
});

describe("literal test database namespace isolation", () => {
  it.each([
    { prefix: "t1080ci2_qglj", token: "r1234567", foreign: ["p1234567", "qglj"] },
    { prefix: "t1080ci2_f_x66", token: "f", foreign: ["b"] }
  ])("preserves foreign runs during setup and teardown of token $token in lane $prefix", async ({ prefix, token, foreign }) => {
    vi.stubEnv("WISEEFF_TEST_DATABASE_PREFIX", prefix);
    vi.resetModules();
    const databases: Awaited<ReturnType<typeof createEphemeralTestDatabase>>[] = [];
    try {
      const { createEphemeralTestDatabase: createLaneDatabase, setupTestDatabaseRun, teardownTestDatabaseRun } = await import("./testDatabase");
      for (const runToken of foreign) {
        vi.stubEnv("WISEEFF_TEST_RUN_TOKEN", runToken);
        databases.push(await createLaneDatabase("foreign"));
      }
      const foreignNames = databases.map((database) => new URL(database.url).pathname.slice(1));
      await setupTestDatabaseRun();
      await withAdminClient(async (admin) => {
        expect((await admin.query("select datname from pg_database where datname = any($1)", [foreignNames]))
          .rows.map((row) => row.datname).sort()).toEqual([...foreignNames].sort());
      });
      vi.stubEnv("WISEEFF_TEST_RUN_TOKEN", token);
      const owned = await createLaneDatabase("owned");
      databases.push(owned);
      const names = [...foreignNames, new URL(owned.url).pathname.slice(1)];
      await teardownTestDatabaseRun();
      await withAdminClient(async (admin) => {
        const remaining = await admin.query<{ datname: string }>("select datname from pg_database where datname = any($1)", [names]);
        expect(remaining.rows.map((row) => row.datname).sort()).toEqual(foreignNames.sort());
      });
    } finally {
      for (const database of databases) await database.drop();
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it("preserves unique suffixes within PostgreSQL's identifier limit for a maximum-length lane", async () => {
    vi.stubEnv("WISEEFF_TEST_DATABASE_PREFIX", "t1080ci2_maximum");
    vi.stubEnv("WISEEFF_TEST_RUN_TOKEN", "r1234567");
    vi.resetModules();
    let database: Awaited<ReturnType<typeof createEphemeralTestDatabase>> | undefined;
    let second: Awaited<ReturnType<typeof createEphemeralTestDatabase>> | undefined;
    try {
      const { createEphemeralTestDatabase: createMaximumLaneDatabase, teardownTestDatabaseRun } = await import("./testDatabase");
      database = await createMaximumLaneDatabase("longlabel");
      const name = new URL(database.url).pathname.slice(1);
      expect(name.length).toBeLessThanOrEqual(63);
      expect(isEphemeralTestDatabaseName(name)).toBe(true);
      second = await createMaximumLaneDatabase("longlabel");
      expect(second.url).not.toBe(database.url);
      expect(new URL(second.url).pathname.slice(1).length).toBeLessThanOrEqual(63);
      const client = new pg.Client({ connectionString: database.url });
      await client.connect();
      try {
        expect((await client.query("select current_database() as name")).rows).toEqual([{ name }]);
      } finally {
        await client.end();
      }
      await teardownTestDatabaseRun();
      await withAdminClient(async (admin) => {
        expect((await admin.query("select datname from pg_database where datname = any($1)",
          [[name, new URL(second!.url).pathname.slice(1)]])).rows).toEqual([]);
      });
    } finally {
      await second?.drop();
      await database?.drop();
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it("keeps maximum-length worker names within PostgreSQL's identifier limit before DDL", async () => {
    vi.stubEnv("WISEEFF_TEST_DATABASE_PREFIX", "t1080ci2_maximum");
    vi.stubEnv("WISEEFF_TEST_RUN_TOKEN", "r1234567");
    vi.stubEnv("VITEST_POOL_ID", "1234567");
    vi.resetModules();
    const original = pg.Client.prototype.query;
    let workerName: string | undefined;
    const spy = vi.spyOn(pg.Client.prototype, "query").mockImplementation(function (this: pg.Client, sql: unknown, values?: unknown) {
      if (typeof sql === "string" && sql.startsWith("create database wiseeff_test_wk_g_t1080ci2_maximum_")) {
        workerName = sql.split(" ")[2];
        return Promise.reject(new Error("stop before worker DDL"));
      }
      return Reflect.apply(original, this, [sql, values]);
    } as typeof original);
    try {
      const { resolveWorkerDatabaseUrl } = await import("./testDatabase");
      await expect(resolveWorkerDatabaseUrl()).rejects.toThrow("stop before worker DDL");
      expect(workerName).toBeDefined();
      expect(workerName!.length).toBeLessThanOrEqual(63);
    } finally {
      spy.mockRestore();
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it("keeps lane-isolated database names eligible for the unchanged publication test policy", async () => {
    const database = await createEphemeralTestDatabase("policy");
    try {
      const name = new URL(database.url).pathname.slice(1);
      const prefix = process.env.WISEEFF_TEST_DATABASE_PREFIX?.trim() || "wiseeff";
      expect(isEphemeralTestDatabaseName(name)).toBe(true);
      expect(name.length).toBeLessThanOrEqual(63);
      const namespace = `wiseeff_test_wk_${prefix.length.toString(36)}_${prefix}_`;
      expect(name.startsWith(namespace)).toBe(true);
      const foreign = name.replace(namespace, `wiseeff_test_wk_${(prefix.length + 2).toString(36)}_${prefix}_x_`);
      await withAdminClient(async (admin) => {
        expect((await admin.query("select datname from unnest($1::text[]) as fixture(datname) where datname like $2",
          [[name, foreign], testDatabasePrefixPattern(namespace)])).rows).toEqual([{ datname: name }]);
      });
    } finally {
      await database.drop();
    }
  });

  it.each(["tpl", "wk"])("matches only the literal %s namespace on PostgreSQL", async (kind) => {
    expect(databaseAvailable).toBe(true);
    const prefix = process.env.WISEEFF_TEST_DATABASE_PREFIX?.trim() || "wiseeff";
    const owned = `${prefix}_a_b_test_${kind}_probe`;
    const foreign = `${prefix}_axb_test_${kind}_probe`;
    await withAdminClient(async (admin) => {
      const result = await admin.query<{ datname: string }>(
        "select datname from unnest($1::text[]) as fixture(datname) where datname like $2 order by datname",
        [[owned, foreign], testDatabasePrefixPattern(`${prefix}_a_b_test_${kind}_`)],
      );
      expect(result.rows).toEqual([{ datname: owned }]);
    });
  });

  it("keeps temporary template builds in the configured namespace before any DDL", async () => {
    expect(databaseAvailable).toBe(true);
    const prefix = process.env.WISEEFF_TEST_DATABASE_PREFIX?.trim() || "wiseeff";
    const original = pg.Client.prototype.query;
    let buildName: string | undefined;
    const spy = vi.spyOn(pg.Client.prototype, "query").mockImplementation(function (this: pg.Client, sql: unknown, values?: unknown) {
      if (typeof sql === "string" && Array.isArray(values)) {
        if (sql.includes("select true as ok from pg_database") && String(values[0]).startsWith(`${prefix}_test_tpl_`)) {
          return Promise.resolve({ rows: [], rowCount: 0 });
        }
        if (sql.includes("from pg_stat_activity where datname = $1") && String(values[0]).includes("_test_tplbuild_")) {
          buildName = String(values[0]);
          return Promise.reject(new Error("stop before template DDL"));
        }
      }
      return Reflect.apply(original, this, [sql, values]);
    } as typeof original);
    try {
      await expect(createEphemeralTestDatabase("prefix")).rejects.toThrow("stop before template DDL");
      expect(buildName).toBe(`${prefix}_test_tplbuild_${process.pid}`);
    } finally {
      spy.mockRestore();
    }
  });
});

describe.skipIf(!databaseAvailable)("test database fixture transactions", () => {
  let db: InMemoryTestDatabase | undefined;

  afterEach(async () => {
    await db?.rollback();
    db = undefined;
  });

  it("commits nested transactions and rolls back only the failing inner scope", async () => {
    db = await createInMemoryTestDatabase();
    await db.query(`create temporary table fixture_tx_rows (label text) on commit drop`);

    await db.transaction(async (tx) => {
      await tx.query(`insert into fixture_tx_rows (label) values ('outer')`);
      await tx
        .transaction(async (inner) => {
          await inner.query(`insert into fixture_tx_rows (label) values ('inner')`);
          throw new Error("inner failure");
        })
        .catch(() => undefined);
      await tx.query(`insert into fixture_tx_rows (label) values ('after')`);
    });

    const rows = await db.query<{ label: string }>(`select label from fixture_tx_rows order by label`);
    expect(rows.rows.map((row) => row.label)).toEqual(["after", "outer"]);
  });

  it("rolls back a failed service transaction without aborting the fixture session", async () => {
    db = await createInMemoryTestDatabase();
    await db.query(`create temporary table fixture_tx_rows (label text) on commit drop`);

    await expect(
      db.transaction(async (tx) => {
        await tx.query(`insert into fixture_tx_rows (label) values ('doomed')`);
        // Force a real Postgres error so the transaction enters the aborted state.
        await tx.query(`select * from fixture_missing_table`);
      })
    ).rejects.toThrow();

    // The savepoint rollback must recover the session: further queries succeed
    // and the doomed write is gone.
    const rows = await db.query<{ label: string }>(`select label from fixture_tx_rows`);
    expect(rows.rows).toEqual([]);
  });

  it("keeps ephemeral committed writes off the shared worker rollback fixture", async () => {
    const ephemeral = await createEphemeralTestDatabase("pollute");
    const client = new pg.Client({ connectionString: ephemeral.url });
    await client.connect();
    try {
      await client.query(
        `insert into organizations (id, name) values ('org-eph-leak', 'Eph Leak')`
      );
    } finally {
      await client.end();
    }

    db = await createInMemoryTestDatabase();
    try {
      const leaked = await db.query<{ id: string }>(
        `select id from organizations where id = 'org-eph-leak'`
      );
      expect(leaked.rows).toEqual([]);
    } finally {
      await ephemeral.drop();
    }
  });

  it("waits for a closing client before dropping its ephemeral database", async () => {
    const ephemeral = await createEphemeralTestDatabase("closing");
    const client = new pg.Client({ connectionString: ephemeral.url });
    const errors: string[] = [];
    client.on("error", (error) => errors.push((error as Error & { code?: string }).code ?? error.message));
    await client.connect();
    const close = new Promise<void>((resolve, reject) => {
      setTimeout(() => void client.end().then(resolve, reject), 200);
    });

    try {
      await ephemeral.drop();
      await close;
      expect(errors).toEqual([]);
    } finally {
      await close;
      await ephemeral.drop();
    }
  });

  it("waits for a closing client in the temporary database helper", async () => {
    const errors: string[] = [];
    let close: Promise<void> | undefined;
    await withTempDatabase({ prefix: "cleanup_race", migrate: false }, async ({ connectionString }) => {
      const client = new pg.Client({ connectionString });
      client.on("error", (error) => errors.push((error as Error & { code?: string }).code ?? error.message));
      await client.connect();
      close = new Promise<void>((resolve, reject) => {
        setTimeout(() => void client.end().then(resolve, reject), 200);
      });
    });
    await close;
    expect(errors).toEqual([]);
  });

  it("reports the blocking connection and permits a later safe drop", async () => {
    const ephemeral = await createEphemeralTestDatabase("timeout");
    const client = new pg.Client({ connectionString: ephemeral.url });
    await client.connect();
    const pid = (await client.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0].pid;
    try {
      await expect(ephemeral.drop()).rejects.toThrow(new RegExp(`Timed out waiting to drop test database .*${pid}`));
      expect((await client.query("select 1")).rowCount).toBe(1);
    } finally {
      await client.end();
      await ephemeral.drop();
    }
  });

  it("reports a connection that arrives between observation and drop", async () => {
    const ephemeral = await createEphemeralTestDatabase("lateconn");
    const name = new URL(ephemeral.url).pathname.slice(1);
    const adminUrl = new URL(ephemeral.url);
    adminUrl.pathname = "/postgres";
    const admin = new pg.Client({ connectionString: adminUrl.toString() });
    const late = new pg.Client({ connectionString: ephemeral.url });
    await admin.connect();
    let injected = false;
    let latePid = 0;
    let close: Promise<void> | undefined;
    const gatedAdmin = {
      query: async <Row extends pg.QueryResultRow,>(text: string, values?: unknown[]) => {
        if (text.startsWith("drop database") && !injected) {
          injected = true;
          await late.connect();
          latePid = (await late.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0].pid;
          close = new Promise<void>((resolve, reject) => {
            setTimeout(() => void late.end().then(resolve, reject), 6_000);
          });
        }
        return admin.query<Row>(text, values);
      }
    } as pg.Client;
    try {
      const dropError = await dropTestDatabase(gatedAdmin, name).then(() => null, (error: Error) => error);
      expect(dropError?.message).toMatch(new RegExp(`Timed out waiting to drop test database .*${latePid}`));
      expect(injected).toBe(true);
    } finally {
      await close;
      await admin.end();
      await ephemeral.drop();
    }
  });

  it("retries a transient late connection within the cleanup deadline", async () => {
    const ephemeral = await createEphemeralTestDatabase("lateclose");
    const name = new URL(ephemeral.url).pathname.slice(1);
    const adminUrl = new URL(ephemeral.url);
    adminUrl.pathname = "/postgres";
    const admin = new pg.Client({ connectionString: adminUrl.toString() });
    const late = new pg.Client({ connectionString: ephemeral.url });
    await admin.connect();
    let injected = false;
    let close: Promise<void> | undefined;
    const gatedAdmin = {
      query: async <Row extends pg.QueryResultRow,>(text: string, values?: unknown[]) => {
        if (text.startsWith("drop database") && !injected) {
          injected = true;
          await late.connect();
          close = new Promise<void>((resolve, reject) => {
            setTimeout(() => void late.end().then(resolve, reject), 200);
          });
          throw Object.assign(new Error("database is being accessed by other users"), { code: "55006" });
        }
        return admin.query<Row>(text, values);
      }
    } as pg.Client;
    try {
      await dropTestDatabase(gatedAdmin, name);
      expect(injected).toBe(true);
    } finally {
      await close;
      await admin.end();
      await ephemeral.drop();
    }
  });
});

describe.skipIf(!databaseAvailable)("explicit migrated template fixtures", () => {
  it("releases the clone lock before a role callback so a second ready clone can complete", async () => {
    const applicationName = `clone_callback_${process.pid}`;
    const thirdApplicationName = `${applicationName}_third`;
    vi.stubEnv("PGAPPNAME", applicationName);
    let releaseFirst!: () => void;
    let firstEntered!: () => void;
    let releaseThird!: () => void;
    let thirdCopied!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const firstReady = new Promise<void>((resolve) => { firstEntered = resolve; });
    const thirdGate = new Promise<void>((resolve) => { releaseThird = resolve; });
    const thirdReady = new Promise<void>((resolve) => { thirdCopied = resolve; });
    let third: ReturnType<typeof createEphemeralTestDatabase> | undefined;
    let restoreQuery: (() => void) | undefined;
    let cleanupFailure: PromiseRejectedResult | undefined;
    const first = withTestClusterRoleCatalogLock(() => withTempDatabase({ prefix: "parallelfirst" }, async () => {
      firstEntered();
      await firstGate;
    }));
    try {
      await Promise.race([firstReady, first]);
      await withTempDatabase({ prefix: "parallelsecond" }, async ({ db }) => {
        expect((await db.query<{ n: number }>("select count(*)::int as n from schema_migrations")).rows[0].n).toBeGreaterThan(0);
        const original = pg.Client.prototype.query;
        const spy = vi.spyOn(pg.Client.prototype, "query").mockImplementation(function (this: pg.Client, sql: unknown, values?: unknown) {
          const result = Reflect.apply(original, this, [sql, values]);
          if (typeof sql === "string" && sql.startsWith("create database ")) {
            // Keep a third real clone's copy lock held while observing the completed callbacks.
            return result.then(async (value: unknown) => { thirdCopied(); await thirdGate; return value; });
          }
          return result;
        } as typeof original);
        restoreQuery = () => spy.mockRestore();
        vi.stubEnv("PGAPPNAME", thirdApplicationName);
        third = createEphemeralTestDatabase("third");
        await Promise.race([thirdReady, third]);
        vi.stubEnv("PGAPPNAME", applicationName);
        await withAdminClient(async (observer) => {
          expect((await observer.query(`
            select application_name as owner, objid::int as lock from pg_locks locks
              join pg_stat_activity activity on activity.pid = locks.pid
             where locktype = 'advisory' and database = (select oid from pg_database where datname = 'postgres')
               and classid = 0 and objid = any($1::oid[]) and objsubid = 1 and granted
               and application_name = any($2::text[])
             order by application_name, objid
          `, [[4_201_659, 4_201_660], [applicationName, thirdApplicationName]])).rows).toEqual([
            { owner: applicationName, lock: 4_201_659 },
            { owner: thirdApplicationName, lock: 4_201_660 }
          ]);
        });
      });
    } finally {
      releaseThird();
      releaseFirst();
      const outcomes = await Promise.allSettled([first, third?.then((database) => database.drop())]);
      restoreQuery?.();
      vi.unstubAllEnvs();
      cleanupFailure = outcomes.find((outcome): outcome is PromiseRejectedResult => outcome.status === "rejected");
    }
    if (cleanupFailure) throw cleanupFailure.reason;
  });
  it("defaults to a complete clone and releases the template lock before the callback", async () => {
    const applicationName = `template_callback_${process.pid}`;
    vi.stubEnv("PGAPPNAME", applicationName);
    try {
      const receipts = await withTempDatabase({ prefix: "tplcontrol", migrate: "template" }, async ({ db }) =>
        (await db.query("select name, checksum, applied_at from schema_migrations order by name")).rows
      );
      await withTempDatabase({ prefix: "tpldefault" }, async ({ db, connectionString }) => {
        expect(isEphemeralTestDatabaseName(new URL(connectionString).pathname.slice(1))).toBe(true);
        expect((await db.query<{ count: number }>("select count(*)::int as count from schema_migrations")).rows[0].count).toBeGreaterThan(0);
        expect((await db.query("select name, checksum, applied_at from schema_migrations order by name")).rows)
          .toEqual(receipts);
        expect(await applyTestMigrations(db, migrationsDir)).toEqual([]);
        await withAdminClient(async (observer) => {
          expect((await observer.query(`
            select count(*)::int as count from pg_locks locks
              join pg_stat_activity activity on activity.pid = locks.pid
             where locktype = 'advisory' and database = (select oid from pg_database where datname = 'postgres')
               and classid = 0 and objid = any($1::oid[]) and objsubid = 1 and granted and application_name = $2
          `, [[4_201_659, 4_201_660], applicationName])).rows).toEqual([{ count: 0 }]);
        });
      });
    } finally { vi.unstubAllEnvs(); }
  });

  it("uses a new fingerprint for changed SQL and never publishes a failed build", async () => {
    const worker = await createInMemoryTestDatabase();
    const workerIdentity = (await worker.query("select oid from pg_database where datname = current_database()")).rows;
    await worker.rollback();
    const prefix = process.env.WISEEFF_TEST_DATABASE_PREFIX?.trim() || "wiseeff";
    const last = (await fs.readdir(migrationsDir)).filter((name) => name.endsWith(".sql")).sort().at(-1)!;
    const sqlPath = path.join(migrationsDir, last);
    const readFile = fs.readFile;
    let originalUrl = "";
    const original = await createEphemeralTestDatabase("fingerprintold");
    originalUrl = original.url;
    await original.drop();
    for (const [suffix, fails] of [["\n-- test fingerprint successor\n", false], ["\nselect * from template_build_failure_probe;\n", true]] as const) {
      const hash = createHash("sha256");
      for (const file of (await fs.readdir(migrationsDir)).filter((name) => name.endsWith(".sql")).sort()) {
        hash.update(file).update("\0").update(await readFile(path.join(migrationsDir, file), "utf8"));
        if (file === last) hash.update(suffix);
        hash.update("\0");
      }
      const fingerprint = hash.digest("hex").slice(0, 12);
      const ownedNames = [`${prefix}_test_tpl_${fingerprint}`, `${prefix}_test_tplbuild_${process.pid}`];
      if (fails) await withAdminClient(async (admin) => {
        expect((await admin.query("select datname from pg_database where datname=any($1::text[])", [ownedNames])).rows).toEqual([]);
      });
      const spy = vi.spyOn(fs, "readFile").mockImplementation(async (...args: Parameters<typeof readFile>) => {
        const result = await readFile(...args);
        return args[0] === sqlPath && args[1] === "utf8" ? `${result}${suffix}` : result;
      });
      vi.resetModules();
      try {
        const { createEphemeralTestDatabase: changed } = await import("./testDatabase");
        if (fails) {
          await expect(changed("fingerprintbad")).rejects.toMatchObject({ code: "42P01" });
          await withAdminClient(async (admin) => {
            expect((await admin.query("select datname from pg_database where datname=any($1::text[])", [ownedNames])).rows).toEqual([]);
            expect((await admin.query("select pid from pg_stat_activity where datname=any($1::text[])", [ownedNames])).rows).toEqual([]);
          });
        } else {
          const next = await changed("fingerprintnew");
          try {
            const subsequent = await createInMemoryTestDatabase();
            try {
              expect((await subsequent.query("select oid from pg_database where datname = current_database()")).rows)
                .toEqual(workerIdentity);
            } finally { await subsequent.rollback(); }
            expect(new URL(next.url).pathname).toContain(`_${fingerprint}_`);
            expect(new URL(originalUrl).pathname).not.toContain(`_${fingerprint}_`);
            const client = new pg.Client({ connectionString: next.url });
            await client.connect();
            try { expect((await client.query("select name from schema_migrations order by name desc limit 1")).rows).toEqual([{ name: last }]); }
            finally { await client.end(); }
          } finally { await next.drop(); }
        }
      } finally { spy.mockRestore(); vi.resetModules(); }
    }
  });

  it("keeps real fresh execution and the empty upgrade path distinct from a complete clone", async () => withTestClusterRoleCatalogLock(async () => {
    let cloneReceipts: unknown[] = [];
    let cloneOrganizations: unknown[] = [];
    let cloneAcl: unknown[] = [];
    let cloneSchema = "";
    const acl = async (db: { query: (sql: string) => Promise<{ rows: unknown[] }> }) => (await db.query(`
      select 'relation' as kind, n.nspname::text as schema, c.relname::text as name,
             pg_get_userbyid(c.relowner) as owner, c.relacl::text as acl
        from pg_class c join pg_namespace n on n.oid=c.relnamespace
       where n.nspname in ('public','parameter_catalog','catalog_publication')
      union all
      select 'function', n.nspname, p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
             pg_get_userbyid(p.proowner), p.proacl::text
        from pg_proc p join pg_namespace n on n.oid=p.pronamespace
       where n.nspname in ('public','parameter_catalog','catalog_publication')
      union all
      select 'column', n.nspname, c.relname || '.' || a.attname,
             pg_get_userbyid(c.relowner), a.attacl::text
        from pg_attribute a join pg_class c on c.oid=a.attrelid join pg_namespace n on n.oid=c.relnamespace
       where n.nspname in ('public','parameter_catalog','catalog_publication') and a.attnum>0 and not a.attisdropped
      union all
      select 'schema', n.nspname, '', pg_get_userbyid(n.nspowner), n.nspacl::text
        from pg_namespace n where n.nspname in ('public','parameter_catalog','catalog_publication')
      union all
      select 'database', '', '', pg_get_userbyid(d.datdba), d.datacl::text
        from pg_database d where d.datname=current_database()
      union all
      select 'default', coalesce(n.nspname,''), pg_get_userbyid(d.defaclrole) || ':' || d.defaclobjtype::text,
             pg_get_userbyid(d.defaclrole), d.defaclacl::text
        from pg_default_acl d left join pg_namespace n on n.oid=d.defaclnamespace
      union all
      select 'constraint', n.nspname, c.relname || '.' || k.conname,
             pg_get_userbyid(c.relowner), pg_get_constraintdef(k.oid)
        from pg_constraint k join pg_class c on c.oid=k.conrelid join pg_namespace n on n.oid=c.relnamespace
       where n.nspname in ('public','parameter_catalog','catalog_publication')
      union all
      select 'trigger', n.nspname, c.relname || '.' || case when t.tgisinternal
               then coalesce(k.conname,t.tgname) || ':' || p.proname || ':' || t.tgtype::text else t.tgname end,
             pg_get_userbyid(c.relowner), case when t.tgisinternal
               then replace(pg_get_triggerdef(t.oid), quote_ident(t.tgname), quote_ident('internal_' || coalesce(k.conname,t.tgname) || '_' || p.proname || '_' || t.tgtype::text))
               else pg_get_triggerdef(t.oid) end
        from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
        join pg_proc p on p.oid=t.tgfoid left join pg_constraint k on k.oid=t.tgconstraint
       where n.nspname in ('public','parameter_catalog','catalog_publication')
      order by 1,2,3,4,5
    `)).rows;
    await withTempDatabase({ prefix: "tplcompare", migrate: "template" }, async ({ db, connectionString }) => {
      cloneReceipts = (await db.query("select name, checksum from schema_migrations order by name")).rows;
      cloneOrganizations = (await db.query("select id,name from organizations order by id")).rows;
      cloneAcl = await acl(db);
      const constraintNames = (await db.query<{ name: string }>(`
        select c.relname::text || '.' || k.conname::text as name
          from pg_constraint k join pg_class c on c.oid=k.conrelid join pg_namespace n on n.oid=c.relnamespace
         where n.nspname='catalog_publication' order by name
      `)).rows.map(({ name }) => name);
      expect(constraintNames.some((name) => name.length > 63)).toBe(true);
      expect((cloneAcl as { kind: string; schema: string; name: string }[])
        .filter((row) => row.kind === "constraint" && row.schema === "catalog_publication")
        .map(({ name }) => name)).toEqual(constraintNames);
      cloneSchema = await readCanonicalSchemaFingerprint(connectionString);
    });
    await withTempDatabase({ prefix: "freshcompare", migrate: true }, async ({ db, connectionString }) => {
      expect((await db.query("select name, checksum from schema_migrations order by name")).rows).toEqual(cloneReceipts);
      expect((await db.query("select id,name from organizations order by id")).rows).toEqual(cloneOrganizations);
      expect(await acl(db)).toEqual(cloneAcl);
      expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(cloneSchema);
    });
    await withTempDatabase({ prefix: "emptycompare", migrate: false }, async ({ db, connectionString }) => {
      expect((await db.query("select to_regclass('public.schema_migrations') as migrations")).rows).toEqual([{ migrations: null }]);
      expect(await applyTestMigrations(db, migrationsDir, { through: "0001_m0_foundation.sql" })).toEqual(["0001_m0_foundation.sql"]);
      expect((await applyTestMigrations(db, migrationsDir)).length).toBeGreaterThan(0);
      expect((await db.query("select name, checksum from schema_migrations order by name")).rows).toEqual(cloneReceipts);
      expect(await acl(db)).toEqual(cloneAcl);
      expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(cloneSchema);
    });
  }), 300_000);

  it("gives two complete fixtures separate committed business state", async () => {
    await withTempDatabase({ prefix: "tplfirst", migrate: "template" }, async ({ db: first, connectionString: firstUrl }) => {
      await first.query("insert into organizations (id,name) values ('tpl-owned','first clone')");
      await withTempDatabase({ prefix: "tplsecond", migrate: "template" }, async ({ db: second, connectionString: secondUrl }) => {
        expect(secondUrl).not.toBe(firstUrl);
        expect((await second.query("select id from organizations where id='tpl-owned'")).rows).toEqual([]);
        expect((await first.query("select id from organizations where id='tpl-owned'")).rows).toEqual([{ id: "tpl-owned" }]);
      });
    });
  });

  it("cleans an exclusive clone after callback and connection setup failures", async () => {
    let name = "";
    await expect(withTempDatabase({ prefix: "tplthrow", migrate: "template" }, async ({ db, connectionString }) => {
      name = new URL(connectionString).pathname.slice(1);
      await db.query("insert into organizations (id,name) values ('tpl-throw','must not leak')");
      throw new Error("template callback probe");
    })).rejects.toThrow("template callback probe");
    await withAdminClient(async (admin) => {
      expect((await admin.query("select datname from pg_database where datname=$1", [name])).rows).toEqual([]);
      expect((await admin.query("select pid from pg_stat_activity where datname=$1", [name])).rows).toEqual([]);
    });
    const original = pg.Client.prototype.connect;
    const spy = vi.spyOn(pg.Client.prototype, "connect").mockImplementation(function (this: pg.Client) {
      // A longer database prefix leaves less room for the fixture label.
      if (this.database && /_es_[a-z0-9]+$/.test(this.database)) {
        name = this.database;
        return Promise.reject(new Error("template connect probe"));
      }
      return (original as (this: pg.Client) => Promise<pg.Client>).call(this);
    });
    try {
      await expect(withTempDatabase({ prefix: "s", migrate: "template" }, async () => {
        throw new Error("callback must not run");
      })).rejects.toThrow("template connect probe");
    } finally { spy.mockRestore(); }
    await withAdminClient(async (admin) => {
      expect((await admin.query("select datname from pg_database where datname=$1", [name])).rows).toEqual([]);
      expect((await admin.query("select pid from pg_stat_activity where datname=$1", [name])).rows).toEqual([]);
    });
  });

  it("borrows only the active outer lease without unlocking it or permitting nested lifecycles", async () => {
    await withTestClusterRoleCatalogLock(async () => {
      await Promise.all(["outertpl1", "outertpl2"].map((prefix) =>
        withTempDatabase({ prefix, migrate: "template" }, async ({ db }) => {
          expect((await db.query<{ n: number }>("select count(*)::int as n from schema_migrations")).rows[0].n).toBeGreaterThan(0);
        })
      ));
      await expect(withTestClusterRoleCatalogLock(async () => undefined)).rejects.toThrow("Nested test cluster role catalog lease");
      await withAdminClient(async (observer) => {
        expect((await observer.query("select pg_try_advisory_lock($1) as acquired", [4_201_659])).rows).toEqual([{ acquired: false }]);
      });
    });
    await expect(withTestClusterRoleCatalogLock(async () => "released")).resolves.toBe("released");
  });

  it("preserves explicit fresh role guards when a cluster role is invalid", async () => {
    await withTestClusterRoleCatalogLock(async () => {
      await withAdminClient(async (admin) => {
        await admin.query("alter role catalog_legacy_identity_reader_role login");
        try {
          await expect(withTempDatabase({ prefix: "freshguard", migrate: true }, async () => {
            throw new Error("callback must not run");
          })).rejects.toMatchObject({ code: "P0001" });
        } finally { await admin.query("alter role catalog_legacy_identity_reader_role nologin"); }
        expect((await admin.query("select rolcanlogin from pg_roles where rolname='catalog_legacy_identity_reader_role'")).rows).toEqual([{ rolcanlogin: false }]);
        expect((await admin.query("select datname from pg_database where datname like 'wiseeff_freshguard_%'")).rows).toEqual([]);
      });
    });
  });

  it("lets a ready clone with an expired inherited lease bypass unrelated role work", async () => {
    let resume!: () => void;
    let inherited!: Promise<void>;
    let entered = false;
    const gate = new Promise<void>((resolve) => { resume = resolve; });
    await withTestClusterRoleCatalogLock(async () => {
      inherited = gate.then(() => withTempDatabase({ prefix: "expiredtpl", migrate: "template" }, async () => {
        entered = true;
      }));
    });
    await withTestClusterRoleCatalogLock(async () => {
      resume();
      await inherited;
      expect(entered).toBe(true);
      await withAdminClient(async (observer) => {
        expect((await observer.query("select pg_try_advisory_lock($1) as acquired", [4_201_659])).rows).toEqual([{ acquired: false }]);
      });
    });
    await inherited;
    expect(entered).toBe(true);
  });

  it("retains the outer lease through an in-flight copy and its queued successor", async () => {
    let copied!: () => void, releaseFirst!: () => void, secondLookup!: () => void;
    const firstReady = new Promise<void>((resolve) => { copied = resolve; });
    const firstReturn = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const secondReached = new Promise<void>((resolve) => { secondLookup = resolve; });
    let secondCreated = false;
    let first!: ReturnType<typeof createEphemeralTestDatabase>, second!: ReturnType<typeof createEphemeralTestDatabase>;
    const original = pg.Client.prototype.query;
    const spy = vi.spyOn(pg.Client.prototype, "query").mockImplementation(function (this: pg.Client, sql: unknown, values?: unknown) {
      if (typeof sql === "string" && /^create database \w+_ea_[a-z0-9]+ template /u.test(sql)) {
        copied();
        return firstReturn.then(() => Reflect.apply(original, this, [sql, values]));
      }
      const result = Reflect.apply(original, this, [sql, values]);
      if (typeof sql === "string" && sql.includes("pg_database") && Array.isArray(values) && typeof values[0] === "string"
        && /_eb_[a-z0-9]+$/.test(values[0])) {
        return result.then((value: unknown) => { secondLookup(); return value; });
      }
      if (typeof sql === "string" && /^create database \w+_eb_[a-z0-9]+ template /u.test(sql)) secondCreated = true;
      return result;
    } as typeof original);
    try {
      let outerEnded = false;
      const outer = withTestClusterRoleCatalogLock(async () => {
        first = createEphemeralTestDatabase("a");
        await firstReady;
        second = createEphemeralTestDatabase("b");
        await secondReached;
        await new Promise<void>((resolve) => setImmediate(resolve));
      }).then(() => { outerEnded = true; });
      await secondReached;
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(outerEnded).toBe(false);
      expect(secondCreated).toBe(false);
      await withAdminClient(async (observer) => {
        expect((await observer.query("select pg_try_advisory_lock($1) as acquired", [4_201_659])).rows).toEqual([{ acquired: false }]);
      });
      releaseFirst();
      await outer;
      await second;
      expect(secondCreated).toBe(true);
    } finally {
      releaseFirst();
      spy.mockRestore();
      await (await first)?.drop();
      await (await second)?.drop();
    }
  });
});

describe.skipIf(!databaseAvailable)("cluster role lifecycle lease", () => {
  it("queues contending leases in PostgreSQL so a later caller cannot bypass a waiter", async () => {
    const order: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    await withAdminClient(async (holder) => {
      await holder.query("select pg_advisory_lock($1)", [4_201_659]);
      const firstLabel = `lease_first_${process.pid}`;
      const secondLabel = `lease_second_${process.pid}`;
      vi.stubEnv("PGAPPNAME", firstLabel);
      const first = withTestClusterRoleCatalogLock(async () => {
        order.push("first");
        await firstGate;
      });
      let second: Promise<void> | undefined;
      const waitForQueue = async (label: string) => {
        await vi.waitFor(async () => {
          const waiting = await holder.query<{ count: number }>(
            `select count(*)::int as count from pg_locks locks
             join pg_stat_activity activity on activity.pid = locks.pid
             where locktype = 'advisory' and database = (select oid from pg_database where datname = 'postgres')
               and classid = 0 and objid = $1 and objsubid = 1 and not granted
               and application_name = $2`,
            [4_201_659, label],
          );
          expect(waiting.rows[0].count).toBe(1);
        });
      };
      try {
        await waitForQueue(firstLabel);
        vi.stubEnv("PGAPPNAME", secondLabel);
        second = withTestClusterRoleCatalogLock(async () => { order.push("second"); });
        await waitForQueue(secondLabel);
        await holder.query("select pg_advisory_unlock($1)", [4_201_659]);
        await vi.waitFor(() => { expect(order).toEqual(["first"]); });
      } finally {
        await holder.query("select pg_advisory_unlock($1)", [4_201_659]);
        releaseFirst();
        try { await Promise.all([first, second]); }
        finally { vi.unstubAllEnvs(); }
      }
    });
    expect(order).toEqual(["first", "second"]);
  });

  it("serializes role migrations across databases while ordinary queries remain parallel", async () => {
    await withTempDatabase({ prefix: "role_lease_a", migrate: false }, async ({ db: a }) => {
      await withTempDatabase({ prefix: "role_lease_b", migrate: false }, async ({ db: b }) => {
        let release!: () => void;
        let entered!: () => void;
        const held = new Promise<void>((resolve) => { release = resolve; });
        const acquired = new Promise<void>((resolve) => { entered = resolve; });
        const first = withTestClusterRoleCatalogLock(async () => {
          entered();
          await expect(withTestClusterRoleCatalogLock(async () => undefined))
            .rejects.toThrow("Nested test cluster role catalog lease");
          await held;
        });
        await acquired;
        let secondEntered = false;
        const second = withTestClusterRoleCatalogLock(async () => { secondEntered = true; });
        try {
          expect((await Promise.all([a.query("select 1"), b.query("select 1")])).map((r) => r.rows))
            .toEqual([[{ "?column?": 1 }], [{ "?column?": 1 }]]);
          await new Promise((resolve) => setTimeout(resolve, 100));
          expect(secondEntered).toBe(false);
        } finally {
          release();
          await Promise.all([first, second]);
        }
        expect(secondEntered).toBe(true);
        const applied = await Promise.all([
          applyTestMigrations(a, migrationsDir, { through: "0180_mod_d02_offline_capture.sql" }),
          applyTestMigrations(b, migrationsDir, { through: "0180_mod_d02_offline_capture.sql" }),
        ]);
        expect(applied.map((names) => names.at(-1))).toEqual([
          "0180_mod_d02_offline_capture.sql",
          "0180_mod_d02_offline_capture.sql",
        ]);
        await withTestClusterRoleCatalogLock(async () => {
          expect(await applyTestMigrations(a, migrationsDir, { through: "0180_mod_d02_offline_capture.sql" }))
            .toEqual([]);
        });
      });
    });
  }, 180_000);

  it("releases the lease after a callback throws", async () => {
    await expect(withTestClusterRoleCatalogLock(async () => {
      throw new Error("lease probe");
    })).rejects.toThrow("lease probe");
    await expect(withTestClusterRoleCatalogLock(async () => "acquired")).resolves.toBe("acquired");
    let releaseProbe!: () => void;
    const gate = new Promise<void>((resolve) => { releaseProbe = resolve; });
    let inheritedContext!: Promise<boolean>;
    await withTestClusterRoleCatalogLock(async () => {
      inheritedContext = gate.then(() => hasTestClusterRoleCatalogLock());
    });
    releaseProbe();
    expect(await inheritedContext).toBe(false);
  });
});
