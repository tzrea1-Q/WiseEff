import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createInMemoryTestDatabase, type InMemoryTestDatabase } from "../../testing/testDatabase";

describe("project erasure primary key scope", () => {
  let db: InMemoryTestDatabase;
  const purge = "select parameter_catalog.purge_project('keys-org','keys-target','keys-admin','preview')";
  beforeEach(async () => {
    db = await createInMemoryTestDatabase();
    await db.query(`
      insert into public.organizations(id,name) values ('keys-org','Keys');
      insert into public.users(id,organization_id,name,title,is_active) values ('keys-admin','keys-org','Admin','Admin',true);
      insert into public.user_role_bindings(id,user_id,organization_id,role_id) values ('keys-role','keys-admin','keys-org','admin');
      insert into public.projects(id,organization_id,name,code) values
        ('keys-target','keys-org','Target','TARGET'), ('keys-keep','keys-org','Keep','KEEP');
      insert into public.project_modules(id,organization_id,project_id,name) values
        ('keys-module','keys-org','keys-target','Module'), ('keys-other','keys-org','keys-keep','Other');
    `);
  });
  afterEach(async () => { await db?.rollback(); });

  it("matches C-collated trigger inputs only for the exact private transaction, relation, key and operation", async () => {
    await db.query(`insert into parameter_catalog.definition_purge_rows(transaction_id,relation_name,row_key,operation) values
      (txid_current(),'public.dts_property_occurrences','{"id":"p1"}','DELETE'),
      (txid_current()-1,'public.dts_property_occurrences','{"id":"foreign"}','DELETE'),
      (txid_current(),'public.project_members','{"organization_id":"org","project_id":"p1","user_id":"u1"}','UPDATE')`);
    const allowed = async (table: string, row: object, operation = "DELETE") => (await db.query<{ ok: boolean }>(
      `select parameter_catalog.definition_purge_allows_change('public' collate "C",$1::text collate "C",
         $2::jsonb,$3::text collate "C") as ok`, [table, JSON.stringify(row), operation])).rows[0]?.ok;
    const table = "dts_property_occurrences";
    expect(await allowed(table, { id: "p1", raw_text: "value" })).toBe(true);
    expect(await allowed(table, { id: "p2" })).toBe(false);
    expect(await allowed(table, { id: "foreign" })).toBe(false);
    expect(await allowed(table, { id: "p1" }, "UPDATE")).toBe(false);
    expect(await allowed("dts_occurrence_effects", { id: "p1" })).toBe(false);
    const member = { organization_id: "org", project_id: "p1", user_id: "u1" };
    expect(await allowed("project_members", member, "UPDATE")).toBe(true);
    expect(await allowed("project_members", { ...member, user_id: "u2" }, "UPDATE")).toBe(false);
    expect(await allowed("project_members", { ...member, organization_id: "other" }, "UPDATE")).toBe(false);
    expect(await allowed("project_members", member)).toBe(false);
  });

  it("ignores caller-owned temporary tables and clears private marks before returning", async () => {
    await db.query(`
      set local role parameter_governance_writer_role;
      create temporary table projects(id text);
      create temporary table definition_purge_rows(transaction_id bigint, relation_name text, row_key jsonb, operation text);
      insert into definition_purge_rows values (txid_current(),'public.projects','{"id":"keys-keep"}','DELETE');
    `);
    await db.query(purge);
    await db.query("reset role");
    expect((await db.query("select id from public.projects where organization_id='keys-org'")).rows).toEqual([{ id: "keys-keep" }]);
    expect((await db.query("select id from public.project_modules where organization_id='keys-org'")).rows).toEqual([{ id: "keys-other" }]);
    expect((await db.query("select 1 from parameter_catalog.definition_purge_rows where transaction_id=txid_current()")).rows).toEqual([]);
  });

  it("rejects unrelated private marks on the same table from an enclosing maintenance operation", async () => {
    await db.query(`select parameter_catalog.definition_purge_mark('public.projects','[{"id":"keys-keep"}]','DELETE')`);
    await expect(db.transaction(tx => tx.query(purge))).rejects.toThrow("Conflicting project erasure scope");
    expect((await db.query("select id from public.projects where organization_id='keys-org'")).rows).toHaveLength(2);
  });

  it("retries a reversed FK on upgrade, but rolls everything back on an external reference", async () => {
    await db.query(`
      alter table public.project_modules add column legacy_run text references public.dts_reload_runs(id) on delete restrict;
      insert into public.dts_reload_runs(id,organization_id,project_id,status) values ('keys-run','keys-org','keys-target','validated');
      update public.project_modules set legacy_run='keys-run' where id='keys-module';
      create table public.retained_reference(project_id text references public.projects(id) on delete restrict);
      insert into public.retained_reference values ('keys-target');
    `);
    await expect(db.transaction(tx => tx.query(purge))).rejects.toMatchObject({ code: "23503" });
    expect((await db.query("select id from public.dts_reload_runs where id='keys-run'")).rows).toHaveLength(1);
    expect((await db.query("select id from public.project_modules where id='keys-module'")).rows).toHaveLength(1);
    expect((await db.query("select 1 from parameter_catalog.project_erasures where project_id='keys-target'")).rows).toEqual([]);
    await db.query("delete from public.retained_reference where project_id='keys-target'");
    await db.query(purge);
    expect((await db.query("select id from public.dts_reload_runs where id='keys-run'")).rows).toEqual([]);
    expect((await db.query("select id from public.projects where organization_id='keys-org'")).rows).toEqual([{ id: "keys-keep" }]);
  });
});
