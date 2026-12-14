import { expect, it } from "vitest";
import { createPostgresDatabase, type Database } from "../../shared/database/client";
import { createEphemeralTestDatabase } from "../../testing/testDatabase";
import { previewProjectDeletion, readProjectDeletionPreview } from "./deletionPreview";

// WISEEFF_PROJECT_PURGE_SCALE=1 npm run test:server -- projectPurgeOccurrences
// The large case puts the observed whole-database row estimates in ONE project.
// Parsed properties alone do not exercise protect_pinned_source_provenance.
const large = process.env.WISEEFF_PROJECT_PURGE_SCALE === "1";
const target = large
  ? { nodes: 103_586, properties: 487_513, refs: 40_865, logical: 75_308, occurrences: 103_795, attributes: 487_625, effects: 495_684 }
  : { nodes: 850, properties: 4_000, refs: 340, logical: 620, occurrences: 860, attributes: 4_010, effects: 4_080 };

async function seed(db: Database, project: string, size: typeof target) {
  await db.query("insert into projects(id,organization_id,name,code) values ($1,'org',$1,upper($1))", [project]);
  await db.query("insert into dts_config_set(id,organization_id,project_id,name) values ($1||'-set','org',$1,'Configuration')", [project]);
  await db.query(`insert into project_parameter_files(id,organization_id,project_id,file_name,format,config_set_id,config_set_role)
    values ($1||'-file','org',$1,'source.dts','dts',$1||'-set','base')`, [project]);
  await db.query(`insert into project_parameter_file_versions(id,file_id,version_number,storage_key,checksum,size_bytes,origin)
    values ($1||'-version',$1||'-file',1,$1||'-key',repeat('a',64),512,'upload')`, [project]);
  await db.query("update project_parameter_files set current_version_id=$1||'-version' where id=$1||'-file'", [project]);
  await db.query(`insert into dts_nodes(id,file_version_id,name,node_path)
    select $1||'-node-'||i,$1||'-version','node'||i,'/node'||i from generate_series(0,$2::int-1) i`, [project, size.nodes]);
  await db.query(`insert into dts_properties(id,node_id,name,value_type,raw_text,normalized_value)
    select $1||'-prop-'||i,$1||'-node-'||(i%$3),'p'||i,'integer','<1>','1'
    from generate_series(0,$2::int-1) i`, [project, size.properties, size.nodes]);
  await db.query("analyze dts_nodes, dts_properties");
  await db.query(`insert into dts_phandle_refs(id,from_property_id,target_label,resolved_target_node_id)
    select $1||'-ref-'||i,$1||'-prop-'||i,'target',$1||'-node-'||(i%$3)
    from generate_series(0,$2::int-1) i`, [project, size.refs, size.nodes]);

  await db.query(`insert into dts_config_revisions(id,organization_id,project_id,config_set_id,revision_number,status,entry_file,manifest_state)
    values ($1||'-revision','org',$1,$1||'-set',1,'resolved','source.dts','complete')`, [project]);
  await db.query(`insert into dts_config_revision_members(id,config_revision_id,file_id,file_version_id,role,source_name)
    values ($1||'-member',$1||'-revision',$1||'-file',$1||'-version','base','source.dts')`, [project]);
  await db.query(`insert into dts_logical_nodes(id,organization_id,project_id,config_set_id)
    select $1||'-logical-'||i,'org',$1,$1||'-set' from generate_series(0,$2::int-1) i`, [project, size.logical]);
  await db.query(`insert into dts_logical_node_revisions(id,logical_node_id,config_revision_id,node_locator,name)
    select $1||'-lr-'||i,$1||'-logical-'||i,$1||'-revision','/node'||i,'node'||i
    from generate_series(0,$2::int-1) i`, [project, size.logical]);
  await db.query(`insert into dts_node_occurrences(id,config_revision_id,file_version_id,name,node_path,
      start_offset,end_offset,start_line,start_column,end_line,end_column,raw_text,source_order)
    select $1||'-no-'||i,$1||'-revision',$1||'-version','node'||i,'/node'||i,
      i*10,i*10+9,i+1,1,i+1,10,'node {};',i from generate_series(0,$2::int-1) i`, [project, size.occurrences]);
  await db.query(`insert into dts_property_occurrences(id,config_revision_id,node_occurrence_id,file_version_id,property_name,
      start_offset,end_offset,start_line,start_column,end_line,end_column,raw_text,source_order)
    select $1||'-po-'||i,$1||'-revision',$1||'-no-'||(i%$3),$1||'-version','p'||i,
      i*10,i*10+9,i+1,1,i+1,10,'p = <1>;',i from generate_series(0,$2::int-1) i`, [project, size.attributes, size.occurrences]);
  await db.query(`insert into dts_occurrence_effects(id,config_revision_id,logical_node_revision_id,node_occurrence_id,
      property_occurrence_id,property_name,effect_kind,source_order)
    select $1||'-effect-'||i,$1||'-revision',$1||'-lr-'||(i%$3%$4%$5),$1||'-no-'||(i%$3%$4),
      $1||'-po-'||(i%$3),'p'||(i%$3),case when i<$3 then 'set' else 'override' end,i
    from generate_series(0,$2::int-1) i`, [project, size.effects, size.attributes, size.occurrences, size.logical]);
}

it("checks the revision graph again and purges it within the same database budget", async () => {
  const database = await createEphemeralTestDatabase("purgeoccurrences");
  const db = createPostgresDatabase(database.url);
  try {
    await db.query("insert into organizations(id,name) values ('org','Organization')");
    await db.query("insert into users(id,organization_id,name,title,is_active) values ('actor','org','Admin','Admin',true)");
    await db.query("insert into user_role_bindings(id,user_id,organization_id,role_id) values ('grant','actor','org','admin')");
    await seed(db, "keep", { nodes: 30, properties: 120, refs: 10, logical: 20, occurrences: 32, attributes: 125, effects: 130 });
    await seed(db, "target", target);
    await db.query(`analyze dts_nodes,dts_properties,dts_phandle_refs,dts_logical_nodes,dts_logical_node_revisions,
      dts_node_occurrences,dts_property_occurrences,dts_occurrence_effects`);
    const retained = await previewProjectDeletion(db, "org", "keep", "actor");
    const preview = await previewProjectDeletion(db, "org", "target", "actor");
    expect(preview.executionAvailable).toBe(true);
    expect(preview.inventory).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "property-occurrences", count: target.attributes }),
      expect.objectContaining({ key: "occurrence-effects", count: target.effects }),
      expect.objectContaining({ key: "parsed-properties", count: target.properties })
    ]));

    const budget = large ? 300_000 : 15_000;
    const start = performance.now();
    const measured = await db.transaction(async tx => {
      await tx.query("select parameter_catalog.lock_project_erasure('org','target','actor')");
      const current = await readProjectDeletionPreview(tx, "org", "target", "actor");
      expect(current.stateDigest).toBe(preview.stateDigest);
      const elapsed = Math.ceil(performance.now() - start);
      console.info(`Rechecked project deletion in ${elapsed} ms`);
      const remaining = budget - elapsed;
      expect(remaining).toBeGreaterThan(0);
      await tx.query("select set_config('statement_timeout',$1,true)", [String(remaining)]);
      await tx.query("set local role parameter_governance_writer_role");
      await tx.query("select parameter_catalog.purge_project('org','target','actor',$1)", [preview.stateDigest]);
      // Measure logical tuple reads in this transaction only. A scan of all
      // marks per trigger can regress even on a host fast enough to meet the
      // deadline. Allow headroom for variation in plans and FK order.
      const stats = await tx.query<{ marks: string; reads: string }>(`
        select n_tup_ins as marks, seq_tup_read + idx_tup_fetch as reads
        from pg_stat_xact_user_tables
        where schemaname='parameter_catalog' and relname='definition_purge_rows'`);
      return { marks: Number(stats.rows[0]!.marks), reads: Number(stats.rows[0]!.reads) };
    });
    const elapsed = performance.now() - start;
    console.info(`Recheck + purge + commit in ${Math.round(elapsed)} ms, ${measured.reads} tuple reads for ${measured.marks} marks`);
    expect(elapsed).toBeLessThan(budget);
    expect(measured.marks).toBeGreaterThanOrEqual(target.attributes + target.effects);
    expect(measured.reads).toBeLessThan(measured.marks * 50);
    expect((await db.query("select project_id,pending_object_refs from parameter_catalog.project_erasures where organization_id='org'")).rows)
      .toEqual([{ project_id: "target", pending_object_refs: ["target-key"] }]);
    expect((await db.query("select id from projects where organization_id='org'")).rows).toEqual([{ id: "keep" }]);
    expect((await previewProjectDeletion(db, "org", "keep", "actor")).stateDigest).toBe(retained.stateDigest);
  } finally {
    await db.close();
    await database.drop();
  }
}, large ? 1_200_000 : 60_000);
