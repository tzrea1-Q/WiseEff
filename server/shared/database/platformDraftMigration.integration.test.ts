import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { dropLabRuntimeLogins, provisionPublicationRuntimeLogins } from "../../testing/labRuntimeLogins";
import {
  readCanonicalSchemaFingerprint, S2_SCH_0381_FINGERPRINT, S2_SCH_0383_FINGERPRINT, S2_SCH_0388_FINGERPRINT,
  S2_SCH_0389_FINGERPRINT, S2_SCH_0390_FINGERPRINT,
} from "../../testing/parameterCatalog/database";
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
        (id,organization_id,name,config_source,pins,build_inputs,base_version_id)
        values ($1,$2,'nanchang','/ {};','[]','{}',$3)`, [randomUUID(), organization, baseVersion]);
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

it.skipIf(!available)("pins every private-source receipt migration and retains its catalog guard privileges", async () => {
  const addition = "parameter_catalog.assert_member_addition_receipt()";
  const privateGuards = [
    addition, "parameter_catalog.assert_removed_member_has_tombstone()", "parameter_catalog.protect_pinned_source_file()",
    "parameter_catalog.valid_source_revision_absence_pin(text)",
  ];
  const stages = [
    {name:"0388_project_private_source_draft.sql", fingerprint:S2_SCH_0388_FINGERPRINT, changed:privateGuards},
    {name:"0389_project_dts_source_layers.sql", fingerprint:S2_SCH_0389_FINGERPRINT, changed:[addition]},
    {name:"0390_platform_receipt_continuity.sql", fingerprint:S2_SCH_0390_FINGERPRINT, changed:[addition]},
  ];
  await withTempDatabase({prefix:"platform_receipt_upgrade", migrate:false}, async ({db, connectionString}) => {
    const functions = async () => (await db.query<{
      name:string; definition:string; owner:string; acl:string|null; definer:boolean; settings:string[]|null;
    }>(`select p.oid::regprocedure::text as name, encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex') as definition,
      p.proowner::regrole::text as owner, p.proacl::text as acl, p.prosecdef as definer, p.proconfig as settings
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='parameter_catalog' order by name`)).rows;
    await applyMigrations(db, migrationsDir, {before:stages[0]!.name});
    expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_0383_FINGERPRINT);
    let previous = await functions();
    const protectedRows = previous.filter(row => privateGuards.includes(row.name));
    expect(protectedRows.map(row => row.name)).toEqual(privateGuards);
    for (const row of protectedRows) expect(row).toMatchObject({
      owner:"catalog_migration_owner", acl:"{catalog_migration_owner=X/catalog_migration_owner}", definer:true,
    });
    for (const stage of stages) {
      expect(await applyMigrations(db, migrationsDir, {through:stage.name})).toEqual([stage.name]);
      expect(await readCanonicalSchemaFingerprint(connectionString), stage.name).toBe(stage.fingerprint);
      const current = await functions();
      const policy = ({definition: _definition, ...security}: typeof current[number]) => security;
      expect(current.map(policy), stage.name).toEqual(previous.map(policy));
      expect(current.filter((row, index) => row.definition !== previous[index]!.definition).map(row => row.name), stage.name)
        .toEqual(stage.changed);
      previous = current;
    }
    // A catalog definition changed outside the migration ledger must still fail the live schema check.
    await db.query("alter function parameter_catalog.assert_member_addition_receipt() cost 301");
    expect(await readCanonicalSchemaFingerprint(connectionString)).not.toBe(S2_SCH_0390_FINGERPRINT);
  });
}, 120_000);
