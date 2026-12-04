import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createPostgresDatabase } from "./client";
import { applyMigrations, migrationsDir, withTempDatabase } from "../../testing/tempDatabase";
import { isTestDatabaseAvailable } from "../../testing/testDatabase";

const migration = "0382_dts_platform_directory_includes.sql";
const available = await isTestDatabaseAvailable();

describe.skipIf(!available)("platform directory include policy upgrade", () => {
  it("preserves bound versions, enables unbound and new versions, and retains immutable sources", async () => {
    await withTempDatabase({ prefix: "platform_dir_upgrade", migrate: false }, async ({ db, connectionString }) => {
      await applyMigrations(db, migrationsDir, { before: migration });
      await db.query(`insert into organizations (id,name) values ('active','Active'),('paused','Paused');
        insert into projects (id,organization_id,name,code) values
          ('board','paused','Board','BOARD'), ('active-board','active','Active board','ACTIVE');
        insert into dts_config_set (id,organization_id,project_id,name) values
          ('set','paused','board','Set'), ('active-set','active','active-board','Set')`);
      const insertPlatform = (id: string, org: string) => db.query(`insert into dts_platform_versions
        (id,organization_id,name,version,config_source,pins,build_inputs,created_by_user_id)
        values ($1,$2,$1,1,'/dts-v1/; / {};','[]','{"defines":{},"includeSearchPaths":[]}','owner')`, [id, org]);
      await insertPlatform("bound", "paused");
      await insertPlatform("never-bound", "paused");
      await insertPlatform("being-bound", "active");
      await db.query(`insert into dts_config_revisions
        (id,organization_id,project_id,config_set_id,revision_number,status,platform_version_id)
        values ('rev','paused','board','set',1,'validated','bound');
        update organizations set status='suspended' where id='paused'`);
      const original = await db.query("select to_jsonb(v) as source from dts_platform_versions v order by id");

      const connections = createPostgresDatabase(connectionString);
      let applying: Promise<string[]> | undefined;
      try {
        await connections.transaction(async writer => {
          await writer.query(`insert into dts_config_revisions
            (id,organization_id,project_id,config_set_id,revision_number,status,platform_version_id)
            values ('binding','active','active-board','active-set',1,'validated','being-bound')`);
          applying = applyMigrations(db, migrationsDir, { through: migration });
          await vi.waitFor(async () => {
            const running = await connections.query(`select 1 from pg_stat_activity where datname=current_database()
              and state='active' and query like 'do $migration$%'`);
            expect(running.rowCount).toBe(1);
          }, { timeout: 10_000 });
        });
        expect(await applying).toEqual([migration]);
      } finally {
        await applying?.catch(() => undefined);
        await connections.close();
      }
      expect((await db.query(`select to_jsonb(v) - 'use_package_directories' as source
        from dts_platform_versions v order by id`)).rows).toEqual(original.rows);
      await insertPlatform("new", "active");
      const policies = () => db.query("select id,use_package_directories from dts_platform_versions order by id");
      const expected = [
        { id: "being-bound", use_package_directories: false },
        { id: "bound", use_package_directories: false },
        { id: "never-bound", use_package_directories: true },
        { id: "new", use_package_directories: true },
      ];
      expect((await policies()).rows).toEqual(expected);
      await expect(db.query("update dts_platform_versions set use_package_directories=false where id='new'"))
        .rejects.toMatchObject({ code: "55000" });
      await expect(db.query("update dts_platform_versions set config_source='changed' where id='new'"))
        .rejects.toMatchObject({ code: "55000" });
      await expect(insertPlatform("suspended-write", "paused")).rejects.toThrow();
      await db.query(`insert into dts_config_revisions
        (id,organization_id,project_id,config_set_id,revision_number,status,platform_version_id)
        values ('later','active','active-board','active-set',2,'validated','new')`);
      const sql = await readFile(join(migrationsDir, migration), "utf8");
      await db.transaction(tx => tx.query(sql));
      expect((await policies()).rows).toEqual(expected);
    });
  }, 120_000);
});
