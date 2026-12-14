import { expect, it } from "vitest";
import { createPostgresDatabase, type Database } from "../../shared/database/client";
import { createEphemeralTestDatabase } from "../../testing/testDatabase";
import { previewProjectDeletion } from "./deletionPreview";

// WISEEFF_PROJECT_PURGE_SCALE=1 npm run test:server -- projectPurgeScale
// Seed with the production constraints and lifecycle triggers enabled. Keep
// unrelated references live so empty child tables cannot mask missing indexes.
const large = process.env.WISEEFF_PROJECT_PURGE_SCALE === "1";
const scales = large ? [100_000, 1_000_000] : [12_000];

async function seedTree(db: Database, project: string, properties: number) {
  await db.query(`insert into projects(id,organization_id,name,code)
    values ($1,'scale-org',$1,upper($1))`, [project]);
  await db.query(`insert into project_parameter_files(id,organization_id,project_id,file_name,format)
    values ($1||'-file','scale-org',$1,'overlay.dts','dts')`, [project]);
  await db.query(`insert into project_parameter_file_versions
    (id,file_id,version_number,storage_key,checksum,size_bytes,origin,created_by_user_id)
    values ($1||'-version',$1||'-file',1,$1||'-key',repeat('a',64),512,'upload','scale-admin')`, [project]);
  await db.query(`update project_parameter_files set current_version_id=$1||'-version' where id=$1||'-file'`, [project]);
  await db.query(`insert into dts_nodes(id,file_version_id,name,node_path)
    select $1||'-node-'||i,$1||'-version','node'||i,'/node'||i
    from generate_series(0,($2::int-1)/20) i`, [project, properties]);
  await db.query(`insert into dts_properties(id,node_id,name,value_type,raw_text,normalized_value)
    select $1||'-prop-'||i,$1||'-node-'||(i/20),'p'||(i%20),'integer','<1>','1'
    from generate_series(0,$2::int-1) i`, [project, properties]);
  // Do not rely on an autovacuum cycle to refresh the ownership join plan
  // between the small retained fixture and the million-row import.
  await db.query("analyze dts_nodes, dts_properties");
  await db.query(`insert into dts_phandle_refs(id,from_property_id,target_label,resolved_target_node_id)
    select $1||'-ref-'||i,$1||'-prop-'||i,'target',$1||'-node-'||(i/20)
    from generate_series(0,$2::int-1,10) i`, [project, properties]);
}

it.each(scales)("purges %i DTS properties within budget and retains independent references", async properties => {
  const database = await createEphemeralTestDatabase("purgescale");
  const db = createPostgresDatabase(database.url);
  try {
    await db.query("insert into organizations(id,name) values ('scale-org','Scale')");
    await db.query("insert into users(id,organization_id,name,title,is_active) values ('scale-admin','scale-org','Admin','Admin',true)");
    await db.query("insert into user_role_bindings(id,user_id,organization_id,role_id) values ('scale-role','scale-admin','scale-org','admin')");
    await seedTree(db, "retained", 10_000);
    await seedTree(db, "target", properties);
    await db.query("analyze dts_nodes, dts_properties, dts_phandle_refs");
    // Check both incoming FK paths even on CI-sized trees where a sequential
    // scan might still slip under the time budget.
    expect((await db.query(`select a.attname from pg_attribute a
      where a.attrelid='public.dts_phandle_refs'::regclass
        and a.attname in ('from_property_id','resolved_target_node_id')
        and not exists (select 1 from pg_index i where i.indrelid=a.attrelid
          and i.indisvalid and i.indkey[0]=a.attnum)`)).rows).toEqual([]);

    const previewStart = performance.now();
    const impact = await previewProjectDeletion(db, "scale-org", "target", "scale-admin");
    expect(impact.executionAvailable).toBe(true);
    expect(impact.inventory).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "parsed-properties", count: properties }),
      expect.objectContaining({ key: "phandle-references", count: properties / 10 })
    ]));
    if (large) console.info(`deletion preview: ${properties} properties in ${Math.round(performance.now() - previewStart)} ms`);

    const start = performance.now();
    await db.transaction(async tx => {
      await tx.query("set local role parameter_governance_writer_role");
      await tx.query(large ? "set local statement_timeout='5min'" : "set local statement_timeout='10s'");
      await tx.query("select parameter_catalog.purge_project('scale-org','target','scale-admin',$1)", [impact.stateDigest]);
    });
    if (large) console.info(`purge_project: ${properties} properties in ${Math.round(performance.now() - start)} ms`);
    expect((await db.query(`select project_id, pending_object_refs from parameter_catalog.project_erasures
      where organization_id='scale-org'`)).rows).toEqual([{ project_id: "target", pending_object_refs: ["target-key"] }]);
    expect((await db.query(`select id from projects where organization_id='scale-org'`)).rows).toEqual([{ id: "retained" }]);
    expect((await db.query(`select n.file_version_id,count(distinct n.id)::int nodes,
        count(p.id)::int properties,count(r.resolved_target_node_id)::int refs
      from dts_nodes n left join dts_properties p on p.node_id=n.id
      left join dts_phandle_refs r on r.from_property_id=p.id
      where n.file_version_id in ('target-version','retained-version') group by n.file_version_id`)).rows)
      .toEqual([{ file_version_id: "retained-version", nodes: 500, properties: 10_000, refs: 1_000 }]);
  } finally {
    await db.close();
    await database.drop();
  }
}, large ? 900_000 : 60_000);
