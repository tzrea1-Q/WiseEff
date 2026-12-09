import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { dropLabRuntimeLogins, provisionPublicationRuntimeLogins } from "../../testing/labRuntimeLogins";
import { applyMigrations, migrationsDir, withTempDatabase } from "../../testing/tempDatabase";
import { isTestDatabaseAvailable } from "../../testing/testDatabase";
import {
  readCanonicalSchemaFingerprint, S2_SCH_0390_FINGERPRINT,
  S2_SCH_0391_FINGERPRINT, S2_SCH_0392_FINGERPRINT, S2_SCH_0393_FINGERPRINT, S2_SCH_0394_FINGERPRINT,
} from "../../testing/parameterCatalog/database";
import { indexFileOccurrences } from "../../modules/parameter-topology/fileOccurrenceIndex";
import { createPostgresDatabase, type Queryable } from "./client";

const migration = "0391_file_occurrence_indexes.sql";
const available = await isTestDatabaseAvailable();

it.skipIf(!available)("recognizes each managed DTS migration when upgrading a 0390 catalog", async () => {
  await withTempDatabase({ prefix: "managed_dts_schema", migrate: false }, async ({ db, connectionString }) => {
    await applyMigrations(db, migrationsDir, { before: migration });
    expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_0390_FINGERPRINT);
    const stages = [
      [migration, S2_SCH_0391_FINGERPRINT],
      ["0392_managed_dts_topology_read.sql", S2_SCH_0392_FINGERPRINT],
      ["0393_managed_dts_revision_scope.sql", S2_SCH_0393_FINGERPRINT],
      ["0394_managed_dts_pin_lookup.sql", S2_SCH_0394_FINGERPRINT],
    ] as const;
    for (const [name, fingerprint] of stages) {
      expect(await applyMigrations(db, migrationsDir, { through: name })).toEqual([name]);
      expect(await readCanonicalSchemaFingerprint(connectionString), name).toBe(fingerprint);
    }
  });
}, 120_000);

it.skipIf(!available)("keeps legacy inline source and grants immutable file indexes to existing and newly provisioned API logins", async () => {
  await withTempDatabase({ prefix: "file_occurrence_upgrade", migrate: false }, async ({ db, connectionString }) => {
    await applyMigrations(db, migrationsDir, { before: migration });
    await db.query(`insert into organizations(id,name) values ('upgrade-org','Upgrade');
      insert into projects(id,organization_id,name,code,status) values ('upgrade-proj','upgrade-org','Upgrade','UPG','initialized');
      insert into dts_config_set(id,organization_id,project_id,name) values ('upgrade-set','upgrade-org','upgrade-proj','Test');
      insert into project_parameter_files(id,organization_id,project_id,file_name,format,config_set_id)
        values ('upgrade-file','upgrade-org','upgrade-proj','board.dts','dts','upgrade-set');
      insert into project_parameter_file_versions(id,file_id,version_number,storage_key,checksum,size_bytes,parsed_index,origin)
        values ('upgrade-version','upgrade-file',1,'old','legacy',7,'{}','upload');
      insert into dts_config_revisions(id,organization_id,project_id,config_set_id,revision_number,status)
        values ('upgrade-rev','upgrade-org','upgrade-proj','upgrade-set',1,'resolved');
      insert into dts_node_occurrences(id,config_revision_id,file_version_id,name,node_path,start_offset,end_offset,
        start_line,start_column,end_line,end_column,raw_text)
        values ('upgrade-node','upgrade-rev','upgrade-version','old','/old',0,7,1,1,1,8,'old {};')`);
    const token = randomUUID().replaceAll("-", "").slice(0, 16);
    const runtime = await provisionPublicationRuntimeLogins(connectionString, { mode: "lab", runToken: token });
    const publishers = createPostgresDatabase(runtime.apiUrl);
    try {
      expect(await applyMigrations(db, migrationsDir, { through: migration })).toEqual([migration]);
      const checkAccess = async () => {
        for (const role of [runtime.apiRole, runtime.workerRole, runtime.managerRole, "public"]) {
          for (const table of ["dts_occurrence_sources", "dts_file_occurrence_indexes"]) {
            const acl = await db.query(`select has_table_privilege($1,$2,'SELECT') as read,
              has_table_privilege($1,$2,'INSERT') as append, has_table_privilege($1,$2,'UPDATE') as edit,
              has_table_privilege($1,$2,'DELETE') as remove`, [role, "parameter_catalog." + table]);
            expect(acl.rows).toEqual([{ read: role === runtime.apiRole, append: role === runtime.apiRole, edit: false, remove: false }]);
          }
        }
      };
      await checkAccess();
      await provisionPublicationRuntimeLogins(connectionString, { mode: "lab", runToken: token });
      await checkAccess();
      const historical = await db.query(`select n.id,n.raw_text,n.source_index_id,public.dts_node_occurrence_source_text(n) as source
        from public.dts_node_occurrences n where n.id='upgrade-node'`);
      expect(historical.rows).toEqual([{ id: "upgrade-node", raw_text: "old {};", source_index_id: null, source: "old {};" }]);

      await db.query(`insert into dts_config_revisions(id,organization_id,project_id,config_set_id,revision_number,status)
        values ('new-a','upgrade-org','upgrade-proj','upgrade-set',2,'resolved'),('new-b','upgrade-org','upgrade-proj','upgrade-set',3,'resolved');
        insert into dts_config_revision_members(id,config_revision_id,file_id,file_version_id,source_name,role,sort_order)
        values ('member-a','new-a','upgrade-file','upgrade-version','board.dts','base',0),
               ('member-b','new-b','upgrade-file','upgrade-version','board.dts','base',0)`);
      let waiting = 0;
      let release!: () => void;
      const bothCacheMisses = new Promise<void>(resolve => { release = resolve; });
      const publish = (revision: string) => publishers.transaction(async tx => {
        const simultaneous: Queryable = { query: async <Row>(sql: string, values?: unknown[]) => {
          const result = await tx.query<Row>(sql, values);
          if (sql.includes("select idx.id as index_id")) {
            if (++waiting === 2) release();
            await bothCacheMisses;
          }
          return result;
        } };
        await indexFileOccurrences(simultaneous, revision, "upgrade-version", "/ { limit = <4>; };");
      });
      await Promise.all([publish("new-a"), publish("new-b")]);
      expect((await db.query(`select count(*)::int as rows,count(distinct n.source_index_id)::int as indexes,
        count(distinct p.id)::int as properties from dts_node_occurrences n
        join dts_property_occurrences p on p.node_occurrence_id=n.id and p.config_revision_id=n.config_revision_id
        where n.config_revision_id in ('new-a','new-b') and p.raw_text='<4>'`)).rows)
        .toEqual([{ rows: 2, indexes: 1, properties: 2 }]);
      await expect(publishers.transaction(tx => indexFileOccurrences(tx, "new-a", "unrelated-version", "/ {};")))
        .rejects.toThrow("exact configuration revision member");

      // Dropping revision-owned rows keeps the reusable file evidence until
      // the owning original file version itself can be erased.
      await db.query("delete from dts_config_revisions where config_set_id='upgrade-set'");
      expect((await db.query("select id from parameter_catalog.dts_file_occurrence_indexes")).rows).toHaveLength(1);
      await db.query("delete from project_parameter_file_versions where id='upgrade-version'");
      expect((await db.query("select id from parameter_catalog.dts_file_occurrence_indexes")).rows).toHaveLength(0);
      expect((await db.query("select file_version_id from parameter_catalog.dts_occurrence_sources")).rows).toHaveLength(0);
    } finally {
      await publishers.close();
      expect((await dropLabRuntimeLogins(connectionString, token)).failed).toEqual([]);
    }
  });
}, 120_000);
