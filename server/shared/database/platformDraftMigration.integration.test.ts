import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { dropLabRuntimeLogins, provisionPublicationRuntimeLogins } from "../../testing/labRuntimeLogins";
import { readCanonicalSchemaFingerprint, S2_SCH_0381_FINGERPRINT, S2_SCH_0383_FINGERPRINT } from "../../testing/parameterCatalog/database";
import { applyMigrations, migrationsDir, withTempDatabase } from "../../testing/tempDatabase";
import { isTestDatabaseAvailable } from "../../testing/testDatabase";
import { createPostgresDatabase } from "./client";

const migration = "0383_dts_platform_drafts.sql";
const available = await isTestDatabaseAvailable();

it.skipIf(!available)("upgrades populated platforms and limits draft edits to the API for both existing and provisioned logins", async () => {
  await withTempDatabase({ prefix: "platform_draft_upgrade", migrate: false }, async ({ db, connectionString }) => {
    await applyMigrations(db, migrationsDir, { before: migration });
    await db.query(`insert into organizations (id,name) values ('one','One'),('two','Two');
      insert into dts_platform_versions (id,organization_id,name,version,config_source,pins,build_inputs,created_by_user_id)
      values ('one-v1','one','nanchang',1,'/dts-v1/; / {};','[]','{}','owner'),
             ('other-name','one','other',1,'/dts-v1/; / {};','[]','{}','owner'),
             ('two-v1','two','nanchang',1,'/dts-v1/; / {};','[]','{}','owner')`);
    const versions = () => db.query("select * from dts_platform_versions order by id");
    const original = (await versions()).rows;
    const token = randomUUID().replaceAll("-", "").slice(0, 16);
    const runtime = await provisionPublicationRuntimeLogins(connectionString, { mode: "lab", runToken: token });
    const api = createPostgresDatabase(runtime.apiUrl);
    try {
      expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_0381_FINGERPRINT);
      expect(await applyMigrations(db, migrationsDir, { through: migration })).toEqual([migration]);
      expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_0383_FINGERPRINT);
      expect((await versions()).rows).toEqual(original);
      expect((await api.query("select id from dts_platform_drafts")).rows).toEqual([]);
      const draftPrivileges = async () => {
        for (const role of [runtime.workerRole, runtime.managerRole, "public"]) {
          const acl = await db.query(`select has_any_column_privilege($1,'dts_platform_drafts','SELECT,INSERT,UPDATE') as columns,
            has_table_privilege($1,'dts_platform_drafts','DELETE,TRUNCATE,TRIGGER') as table_access`, [role]);
          expect(acl.rows, role).toEqual([{ columns: false, table_access: false }]);
        }
        const acl = await api.query(`select has_table_privilege(current_user,'dts_platform_drafts','UPDATE,TRUNCATE') as full_update,
          has_column_privilege(current_user,'dts_platform_drafts','organization_id','UPDATE') as move_org,
          has_column_privilege(current_user,'dts_platform_drafts','id','UPDATE') as change_id,
          has_column_privilege(current_user,'dts_platform_drafts','name','UPDATE') as rename`);
        expect(acl.rows).toEqual([{ full_update: false, move_org: false, change_id: false, rename: false }]);
      };
      await draftPrivileges();
      await provisionPublicationRuntimeLogins(connectionString, { mode: "lab", runToken: token });
      await draftPrivileges();

      const insert = (organization: string, baseVersion: string | null) => api.query(`insert into dts_platform_drafts
        (id,organization_id,name,config_source,pins,build_inputs,base_version_id,updated_by_user_id)
        values ($1,$2,'nanchang','/ {};','[]','{}',$3,'owner')`, [randomUUID(), organization, baseVersion]);
      await expect(insert("one", "two-v1")).rejects.toMatchObject({ code: "23503" });
      await expect(insert("one", "other-name")).rejects.toMatchObject({ code: "23503" });
      await insert("one", "one-v1");
      await expect(insert("one", null)).rejects.toMatchObject({ code: "23505" });
      await insert("two", "two-v1");
      await expect(api.query(`update dts_platform_drafts set pins='[{"resourceId":"absent","versionId":"absent","mountPath":""}]'
        where organization_id='one'`)).rejects.toMatchObject({ code: "23514" });
      await api.query("update dts_platform_drafts set config_source='/ { updated; };', revision=revision+1 where organization_id='one'");
      await api.query("delete from dts_platform_drafts where organization_id='two'");
      expect((await api.query("select organization_id,revision from dts_platform_drafts")).rows)
        .toEqual([{ organization_id: "one", revision: 2 }]);
      await db.query("update organizations set status='suspended' where id='one'");
      await expect(api.query("delete from dts_platform_drafts where organization_id='one'")).rejects.toMatchObject({ code: "55000" });
      expect((await versions()).rows).toEqual(original);
    } finally {
      await api.close();
      expect((await dropLabRuntimeLogins(connectionString, token)).failed).toEqual([]);
    }
  });
}, 120_000);
