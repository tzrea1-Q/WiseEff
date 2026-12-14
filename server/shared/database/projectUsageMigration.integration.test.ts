import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { firstReleaseBundle } from "../../modules/catalog-kernel/runtime/catalogChain.fixture";
import { seedCanonicalParameterFixture } from "../../modules/dts-reload/testing/canonicalReloadFixture";
import { createUsageQueries } from "../../modules/parameter-bindings/usage";
import { ParameterDefinitionId } from "../../modules/parameter-catalog-contract";
import { dropLabRuntimeLogins, provisionPublicationRuntimeLogins } from "../../testing/labRuntimeLogins";
import { createMemoryObjectStore } from "../../testing/objectStore";
import {
  readCanonicalSchemaFingerprint, S2_SCH_0398_FINGERPRINT, S2_SCH_0400_FINGERPRINT, S2_SCH_0401_FINGERPRINT, S2_SCH_0402_FINGERPRINT,
  S2_SCH_0403_FINGERPRINT,
  S2_SCH_0404_FINGERPRINT,
  S2_SCH_0405_FINGERPRINT,
  S2_SCH_0406_FINGERPRINT,
  S2_SCH_0407_FINGERPRINT,
  S2_SCH_0408_FINGERPRINT,
} from "../../testing/parameterCatalog/database";
import { applyMigrations, migrationsDir, withTempDatabase } from "../../testing/tempDatabase";
import { isTestDatabaseAvailable } from "../../testing/testDatabase";
import { createPostgresDatabase, getRootPostgresPool } from "./client";

it.skipIf(!(await isTestDatabaseAvailable()))("rebuilds existing usage on first read with an already provisioned API login", async () => {
  await withTempDatabase({ prefix: "usage_upgrade", migrate: false }, async ({ db, connectionString }) => {
    const migration = "0400_project_usage_epochs.sql";
    await applyMigrations(db, migrationsDir, { before: migration });
    expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_0398_FINGERPRINT);
    const token = randomUUID().replaceAll("-", "").slice(0, 16);
    const runtime = await provisionPublicationRuntimeLogins(connectionString, { mode: "lab", runToken: token });
    const root = createPostgresDatabase(connectionString);
    const api = createPostgresDatabase(runtime.apiUrl);
    try {
      const fixture = await seedCanonicalParameterFixture(root, createMemoryObjectStore(), firstReleaseBundle());
      const pool = getRootPostgresPool(api)!;
      const input = {
        organizationId: fixture.organizationId, definitionIds: [ParameterDefinitionId(fixture.definitionId)],
        projectScope: { kind: "all" } as const, configurationProjectId: null,
        authScope: { organizationId: fixture.organizationId, principalId: "admin" },
      };
      const client = await pool.connect();
      let expected;
      try {
        expected = await createUsageQueries(client).summarize(input);
        expect(expected).toMatchObject({ ok: true, value: { summaries: [{ projectCount: 1, currentValueCount: 1 }] } });
      } finally { client.release(); }

      for (const [through, fingerprint] of [
        [migration, S2_SCH_0400_FINGERPRINT], ["0401_initial_revision_write.sql", S2_SCH_0401_FINGERPRINT],
        ["0402_pinned_revision_seek.sql", S2_SCH_0402_FINGERPRINT],
        ["0403_platform_config_project_erasure.sql", S2_SCH_0403_FINGERPRINT],
        ["0404_project_purge_keys.sql", S2_SCH_0404_FINGERPRINT],
        ["0405_project_erasure_fences.sql", S2_SCH_0405_FINGERPRINT],
        ["0406_project_erasure_indexes.sql", S2_SCH_0406_FINGERPRINT],
        ["0407_project_erasure_tasks.sql", S2_SCH_0407_FINGERPRINT],
        ["0408_project_purge_provenance.sql", S2_SCH_0408_FINGERPRINT],
      ] as const) {
        expect(await applyMigrations(db, migrationsDir, { through })).toEqual([through]);
        expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(fingerprint);
        expect((await pool.query("select * from parameter_catalog.project_usage_epochs")).rows).toEqual([]);
        expect(await createUsageQueries(pool).summarize(input)).toEqual(expected);
      }
      await expect(pool.query("delete from parameter_catalog.project_usage_epochs")).rejects.toMatchObject({ code: "42501" });
      expect((await pool.query("select * from public.project_erasure_tasks")).rows).toEqual([]);
      const checkProgressGrants = async () => {
        for (const role of [runtime.workerRole, runtime.managerRole, "public"]) {
          const acl = await db.query(`select has_any_column_privilege($1,'public.project_erasure_tasks','SELECT,INSERT,UPDATE,REFERENCES') as columns,
            has_table_privilege($1,'public.project_erasure_tasks','DELETE,TRUNCATE,TRIGGER') as table_access`, [role]);
          expect(acl.rows, role).toEqual([{ columns: false, table_access: false }]);
        }
        const acl = await pool.query(`select bool_and(has_table_privilege(current_user,'public.project_erasure_tasks',privilege)) as dml,
          has_table_privilege(current_user,'public.project_erasure_tasks','TRUNCATE,TRIGGER,REFERENCES') as extra
          from unnest(array['SELECT','INSERT','UPDATE','DELETE']) privilege`);
        expect(acl.rows).toEqual([{ dml: true, extra: false }]);
      };
      await checkProgressGrants();
      await provisionPublicationRuntimeLogins(connectionString, { mode: "lab", runToken: token });
      await checkProgressGrants();
    } finally {
      await api.close();
      await root.close();
      expect((await dropLabRuntimeLogins(connectionString, token)).failed).toEqual([]);
    }
  });
}, 120_000);
