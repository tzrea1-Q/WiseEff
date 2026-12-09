import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { buildDtsPowerSeed } from "../../../scripts/dts-power-seed";
import { seedM1DtsFiles } from "../../../scripts/seed-m1-parameters";
import type { ObjectStore } from "../../modules/logs/objectStore";
import type { Database, QueryResult } from "../../shared/database/client";
import { createMemoryObjectStore } from "../../testing/objectStore";
import { createInMemoryTestDatabase, isTestDatabaseAvailable } from "../../testing/testDatabase";

const root = path.dirname(path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url)))));
const databaseAvailable = await isTestDatabaseAvailable();
const baseSource = await readFile(path.join(root, "src/config/dts-seed/aurora-board.dts"), "utf8");

function createHarness() {
  const queries: Array<{ text: string; values: unknown[] }> = [];
  const puts: Array<{ organizationId: string; fileName: string; bytes: Buffer }> = [];
  const tx: Database = {
    transaction: async (fn) => fn(tx),
    async query<Row>(text: string, values: unknown[] = []): Promise<QueryResult<Row>> {
      queries.push({ text, values });
      if (text.includes("insert into dts_config_set")) {
        return { rows: [{ id: values[0] } as Row], rowCount: 1 };
      }
      if (text.includes("insert into project_parameter_files")) {
        return { rows: [{ id: values[0] } as Row], rowCount: 1 };
      }
      if (text.includes("select id, version_number") && text.includes("project_parameter_file_versions")) {
        return { rows: [], rowCount: 0 };
      }
      if (text.includes("next_version_number")) {
        return { rows: [{ next_version_number: 1 } as Row], rowCount: 1 };
      }
      if (text.includes("insert into dts_release_baseline")) {
        return { rows: [{ id: values[0] } as Row], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    }
  };
  const db: Database = {
    query: tx.query,
    transaction: async (fn) => fn(tx)
  };
  const objectStore: ObjectStore = {
    async put(input) {
      puts.push(input);
      const checksumSha256 = createHash("sha256").update(input.bytes).digest("hex");
      return {
        storageKey: `${input.organizationId}/${checksumSha256}-${input.fileName}`,
        fileName: input.fileName,
        contentType: input.contentType,
        fileSizeBytes: input.bytes.length,
        checksumSha256
      };
    },
    async get() {
      throw new Error("not used");
    }
  };
  return { db, objectStore, puts, queries };
}

describe("seedM1DtsFiles", () => {
  it("persists each project file, full structural model, and released seed baseline", async () => {
    const seed = buildDtsPowerSeed(baseSource);
    const { db, objectStore, puts, queries } = createHarness();

    await seedM1DtsFiles(db, objectStore, seed.projectFiles);

    expect(puts).toHaveLength(3);
    expect(puts.map((put) => put.fileName)).toEqual([
      "aurora-board.dts",
      "nebula-board.dts",
      "atlas-board.dts"
    ]);
    expect(queries.filter((call) => call.text.includes("insert into dts_config_set"))).toHaveLength(3);
    expect(queries.filter((call) => call.text.includes("insert into project_parameter_files"))).toHaveLength(3);
    expect(queries.filter((call) => call.text.includes("insert into project_parameter_file_versions"))).toHaveLength(3);
    const structuralRows = (table: string, dataArgument: number): unknown[] => queries
      .filter((call) => call.text.includes(`insert into ${table}(`))
      .flatMap((call) => JSON.parse(String(call.values[dataArgument])) as unknown[]);
    expect(structuralRows("dts_nodes", 1)).toHaveLength(174);
    expect(structuralRows("dts_properties", 0)).toHaveLength(660);
    expect(structuralRows("dts_phandle_refs", 0)).toHaveLength(54);
    expect(queries.filter((call) => call.text.includes("insert into dts_release_baseline ("))).toHaveLength(3);
    expect(queries.filter((call) => call.text.includes("insert into dts_release_baseline_members"))).toHaveLength(3);

    const versionInsert = queries.find((call) => call.text.includes("insert into project_parameter_file_versions"));
    expect(versionInsert?.values[6]).toContain('"charging_core/ichg_max"');
    const fileInsert = queries.find((call) => call.text.includes("insert into project_parameter_files"));
    expect(fileInsert?.values).toEqual(expect.arrayContaining(["base", "aurora-board.dts"]));
  });
  it.skipIf(!databaseAvailable)("keeps the released versions, original bytes and structural rows together in each project", async () => {
    const db = await createInMemoryTestDatabase();
    try {
      const { projectFiles } = buildDtsPowerSeed(baseSource);
      const store = createMemoryObjectStore();
      await db.query(`insert into organizations(id,name) values ('org-chargelab','ChargeLab') on conflict(id) do nothing;
        insert into users(id,organization_id,name,email,title,is_active)
          values ('u-xu-yun','org-chargelab','Seed author','seed@example.com','Engineer',true) on conflict(id) do nothing`);
      for (const file of projectFiles) {
        await db.query(`insert into projects(id,organization_id,name,code,status)
          values ($1,'org-chargelab',$1,$1,'initialized') on conflict(id) do nothing`, [file.projectId]);
      }
      await seedM1DtsFiles(db, store, projectFiles);
      expect(store.entries.size).toBe(3);

      for (const file of projectFiles) {
        const rows = await db.query<{ storage_key: string; checksum: string; nodes: number; properties: number; refs: number;
          start_offset: number; end_offset: number; raw_text: string; indexed: boolean }>(`
          select v.storage_key,v.checksum,v.parsed_index ? 'charging_core/ichg_max' as indexed,
            (select count(*)::int from dts_nodes n where n.file_version_id=v.id) as nodes,
            (select count(*)::int from dts_properties prop join dts_nodes n on n.id=prop.node_id where n.file_version_id=v.id) as properties,
            (select count(*)::int from dts_phandle_refs ref join dts_properties prop on prop.id=ref.from_property_id
              join dts_nodes n on n.id=prop.node_id where n.file_version_id=v.id) as refs,
            p.start_offset,p.end_offset,p.raw_text
          from project_parameter_files f
          join dts_config_set cs on cs.id=f.config_set_id and cs.project_id=f.project_id and cs.organization_id=f.organization_id
          join project_parameter_file_versions v on v.id=f.current_version_id and v.file_id=f.id
          join dts_release_baseline b on b.config_set_id=cs.id and b.organization_id=cs.organization_id and b.status='released'
          join dts_release_baseline_members bm on bm.baseline_id=b.id and bm.file_id=f.id and bm.file_version_id=v.id
            and bm.version_number=v.version_number
          join dts_nodes owner on owner.file_version_id=v.id and owner.node_path='charging_core'
          join dts_properties p on p.node_id=owner.id and p.name='ichg_max'
          where f.organization_id='org-chargelab' and f.project_id=$1 and f.file_name=$2 and f.config_set_role='base'
        `, [file.projectId, file.fileName]);
        expect(rows.rows).toHaveLength(1);
        const row = rows.rows[0]!;
        expect(row).toMatchObject({ nodes: 58, properties: 220, refs: 18, indexed: true,
          checksum: createHash("sha256").update(file.source).digest("hex") });
        expect(await store.get(row.storage_key)).toEqual(Buffer.from(file.source, "utf8"));
        expect(row.raw_text).toMatch(/^<[0-9]+>$/);
        expect(file.source.slice(row.start_offset, row.end_offset)).toContain(row.raw_text);
      }
    } finally {
      await db.rollback();
    }
  });

});
