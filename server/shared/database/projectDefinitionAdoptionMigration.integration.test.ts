import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { firstReleaseBundle } from "../../modules/catalog-kernel/runtime/catalogChain.fixture";
import { startProjectRevisionAdoptionLoop } from "../../modules/catalog-publication/jobs/projectRevisionAdoption";
import { seedCanonicalParameterFixture } from "../../modules/dts-reload/testing/canonicalReloadFixture";
import { dropLabRuntimeLogins, provisionPublicationRuntimeLogins } from "../../testing/labRuntimeLogins";
import { createMemoryObjectStore } from "../../testing/objectStore";
import {
  readCanonicalSchemaFingerprint, S2_SCH_0395_FINGERPRINT, S2_SCH_0396_FINGERPRINT,
  S2_SCH_0397_FINGERPRINT, S2_SCH_0398_FINGERPRINT,
} from "../../testing/parameterCatalog/database";
import { publishReloadDefinitionSuccessor } from "../../testing/parameterCatalog/reloadDefinition";
import { applyMigrations, migrationsDir, withTempDatabase } from "../../testing/tempDatabase";
import { isTestDatabaseAvailable } from "../../testing/testDatabase";
import { createPostgresDatabase, getRootPostgresPool } from "./client";

const adoptionMigration = "0396_project_dts_definition_adoption.sql";
const historyMigration = "0397_historical_definition_adoption_pins.sql";
const reviewedAdoptionMigration = "0398_reviewed_project_definition_adoption.sql";

it.skipIf(!(await isTestDatabaseAvailable()))("catches up a populated 0395 project using its existing publication manager", async () => {
  await withTempDatabase({ prefix: "dts_adoption_upgrade", migrate: false }, async ({ db, connectionString }) => {
    await applyMigrations(db, migrationsDir, { before: adoptionMigration });
    expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_0395_FINGERPRINT);
    const token = randomUUID().replaceAll("-", "").slice(0, 16);
    const runtime = await provisionPublicationRuntimeLogins(connectionString, { mode: "lab", runToken: token });
    const root = createPostgresDatabase(connectionString);
    const manager = createPostgresDatabase(runtime.managerUrl);
    try {
      const legacy = firstReleaseBundle();
      const fixture = await seedCanonicalParameterFixture(root, createMemoryObjectStore(), legacy);
      const enabled = await publishReloadDefinitionSuccessor(getRootPostgresPool(root)!, legacy, { supportsDtsHotReload: true });
      const current = async () => (await db.query<{ revision: string; value_id: string }>(
        `select effective_revision_id as revision, current_value_id as value_id
           from parameter_catalog.project_parameter_bindings where id=$1`, [fixture.bindingId],
      )).rows[0]!;
      const before = await current();
      expect(before).toEqual({ revision: fixture.definitionRevisionId, value_id: fixture.currentValueId });

      for (const [name, fingerprint] of [
        [adoptionMigration, S2_SCH_0396_FINGERPRINT], [historyMigration, S2_SCH_0397_FINGERPRINT],
        [reviewedAdoptionMigration, S2_SCH_0398_FINGERPRINT],
      ] as const) {
        expect(await applyMigrations(db, migrationsDir, { through: name })).toEqual([name]);
        expect(await readCanonicalSchemaFingerprint(connectionString), name).toBe(fingerprint);
      }
      expect(await current()).toEqual(before);

      const stop = startProjectRevisionAdoptionLoop(manager, () => {});
      try {
        await vi.waitFor(async () => expect((await current()).revision).toBe(enabled.revisionId), { timeout: 10_000 });
      } finally { stop(); }
      const result = await db.query(`select previous.value = adopted.value as same_value,
               original.file_version_id = copied.file_version_id as same_file_version,
               original.property_occurrence_id = copied.property_occurrence_id as same_dts_property,
               parameter_catalog.is_definition_adoption_value(event.binding_id, adopted.id) as audited
          from parameter_catalog.binding_history_events event
          join parameter_catalog.project_parameter_values previous on previous.id=event.old_current_value_id
          join parameter_catalog.project_parameter_values adopted on adopted.id=event.new_current_value_id
          join parameter_catalog.project_value_source_pins original on original.project_value_id=previous.id
          join parameter_catalog.project_value_source_pins copied on copied.project_value_id=adopted.id
         where event.binding_id=$1 and previous.id=$2 and adopted.id=$3`,
      [fixture.bindingId, before.value_id, (await current()).value_id]);
      expect(result.rows).toEqual([{ same_value: true, same_file_version: true, same_dts_property: true, audited: true }]);
    } finally {
      await manager.close();
      await root.close();
      expect((await dropLabRuntimeLogins(connectionString, token)).failed).toEqual([]);
    }
  });
}, 120_000);
