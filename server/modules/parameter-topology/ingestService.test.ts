import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AuthContext } from "../auth/types";
import type { InMemoryTestDatabase } from "../../testing/testDatabase";
import { createInMemoryTestDatabase, isTestDatabaseAvailable } from "../../testing/testDatabase";
import { makeTestAuthContext } from "../../testing/authContext";
import { ingestConfigRevision } from "./ingestService";
import { indexFileOccurrences } from "./fileOccurrenceIndex";
import { insertConfigRevision, insertConfigRevisionMembers } from "./repository";
import { parseDts, parseDtsValue } from "../dts";
import type { ConfigRevisionManifest } from "./types";
import { setParameterIdentityMode } from "../parameter-kernel/parameterIdentityMode";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const seedDir = join(root, "src/config/dts-seed");
const primarySource = readFileSync(join(seedDir, "aurora-board.dts"), "utf8");
const overlayFragment = readFileSync(join(seedDir, "aurora-power-overlay.dts"), "utf8");
const baseSource = readFileSync(join(root, "server/modules/dts/fixtures/synthetic-power-base.dts"), "utf8");

const ORG_ID = "org-topo-ingest";
const PROJECT_ID = "project-topo-ingest";
const USER_ID = "user-topo-ingest";
const CONFIG_SET_ID = "dcs-topo-ingest";
const SC8562_LOCATOR = "/amba/i2c@FDF5E000/sc8562@6E";
const MT5788_LOCATOR = "/amba/i2c@FF24E000/mt5788@2B";

const databaseAvailable = await isTestDatabaseAvailable();

function makeAuth(): AuthContext {
  return makeTestAuthContext({
    userId: USER_ID,
    organizationId: ORG_ID,
    name: "Topo Ingest Admin",
    email: "topo-ingest@example.com",
    organizationName: "Topo Ingest Org",
    permissions: ["parameter:view", "parameter:edit", "parameter:review", "admin:access"],
  });
}

/** Label stubs only — keeps the manifest complete without adding base property rows. */
function buildLabelStubBase(source: string): string {
  const labels = [...source.matchAll(/^&([A-Za-z_][A-Za-z0-9_]*)\s*\{/gm)].map((match) => match[1]);
  const unique = [...new Set(labels)];
  return `/dts-v1/;\n/ {\n${unique.map((label) => `\t${label}: ${label} {};\n`).join("")}};\n`;
}

async function seedGraph(db: InMemoryTestDatabase) {
  await db.query(
    `insert into organizations (id, name) values ($1, 'Topo Ingest Org')
     on conflict (id) do update set name = excluded.name`,
    [ORG_ID],
  );
  await db.query(
    `
    insert into users (id, organization_id, name, email, title, is_active)
    values ($1, $2, 'Topo Ingest Admin', 'topo-ingest@example.com', 'Admin', true)
    on conflict (id) do update set organization_id = excluded.organization_id
    `,
    [USER_ID, ORG_ID],
  );
  await db.query(
    `
    insert into projects (id, organization_id, name, code, status)
    values ($1, $2, 'Topo Ingest', 'TPI', 'initialized')
    on conflict (id) do update set name = excluded.name
    `,
    [PROJECT_ID, ORG_ID],
  );
  await db.query(
    `
    insert into dts_config_set (id, organization_id, project_id, name, description)
    values ($1, $2, $3, 'golden-power', 'Task 5 ingest fixture')
    on conflict (id) do update set name = excluded.name
    `,
    [CONFIG_SET_ID, ORG_ID, PROJECT_ID],
  );
}

async function insertPinnedMember(
  db: InMemoryTestDatabase,
  input: {
    fileId: string;
    fileName: string;
    versionId: string;
    content: string;
    role: "base" | "overlay";
    sortOrder: number;
  },
) {
  const checksum = createHash("sha256").update(input.content, "utf8").digest("hex");
  await db.query(
    `
    insert into project_parameter_files (
      id, organization_id, project_id, file_name, format, enabled,
      config_set_id, config_set_role, config_set_sort_order
    ) values ($1, $2, $3, $4, 'dts', true, $5, $6, $7)
    `,
    [input.fileId, ORG_ID, PROJECT_ID, input.fileName, CONFIG_SET_ID, input.role, input.sortOrder],
  );
  await db.query(
    `
    insert into project_parameter_file_versions (
      id, file_id, version_number, storage_key, checksum, size_bytes, parsed_index, origin, created_by_user_id
    ) values ($1, $2, 1, $3, $4, $5, '{}'::jsonb, 'upload', $6)
    `,
    [
      input.versionId,
      input.fileId,
      `${ORG_ID}/${checksum}-${input.fileName}`,
      checksum,
      Buffer.byteLength(input.content, "utf8"),
      USER_ID,
    ],
  );
  await db.query(`update project_parameter_files set current_version_id = $1 where id = $2`, [
    input.versionId,
    input.fileId,
  ]);
}

function goldenManifest(options?: { useRealBase?: boolean }): ConfigRevisionManifest {
  const primaryFileId = "file-primary-topo";
  const primaryVersionId = "fv-primary-topo";
  const primaryContent = options?.useRealBase
    ? primarySource
    : mergePrimaryForTest(buildLabelStubBase(overlayFragment), overlayFragment);
  return {
    organizationId: ORG_ID,
    projectId: PROJECT_ID,
    configSetId: CONFIG_SET_ID,
    entryFile: "aurora-board.dts",
    includeSearchPaths: ["."],
    overlayOrder: [],
    members: [
      {
        fileId: primaryFileId,
        fileVersionId: primaryVersionId,
        fileName: "aurora-board.dts",
        role: "base",
        sortOrder: 0,
        content: primaryContent,
      },
    ],
  };
}

function mergePrimaryForTest(baseContent: string, overlayContent: string): string {
  const strip = (source: string) =>
    source
      .replace(/^\/dts-v1\/;\s*\n?/gm, "")
      .replace(/^\/plugin\/;\s*\n?/gm, "")
      .trim();
  return `/dts-v1/;\n\n${strip(baseContent)}\n\n${strip(overlayContent)}\n`;
}

async function bindingForNodeProperty(
  db: InMemoryTestDatabase,
  configRevisionId: string,
  nodeLocator: string,
  propertyKey: string,
) {
  const result = await db.query<{
    binding_id: string;
    logical_node_id: string;
    parameter_spec_id: string;
  }>(
    `
    select b.id as binding_id, b.logical_node_id, b.parameter_spec_id
    from project_parameter_bindings b
    inner join project_parameter_binding_revisions br
      on br.binding_id = b.id and br.config_revision_id = $1
    inner join dts_logical_node_revisions lnr
      on lnr.logical_node_id = b.logical_node_id and lnr.config_revision_id = $1
    inner join parameter_specs ps on ps.id = b.parameter_spec_id
    left join dts_property_specs dps on dps.parameter_spec_id = b.parameter_spec_id
    where lnr.node_locator = $2
      and coalesce(dps.property_key, nullif(split_part(ps.specification_key, '/', 2), ''), '') = $3
    limit 1
    `,
    [configRevisionId, nodeLocator, propertyKey],
  );
  const row = result.rows[0];
  return row
    ? {
        bindingId: row.binding_id,
        logicalNodeId: row.logical_node_id,
        parameterSpecId: row.parameter_spec_id,
      }
    : null;
}

async function countTable(
  db: InMemoryTestDatabase,
  table: string,
  configRevisionId: string,
): Promise<number> {
  const result = await db.query<{ count: string }>(
    `select count(*)::text as count from ${table} where config_revision_id = $1`,
    [configRevisionId],
  );
  return Number(result.rows[0]?.count ?? 0);
}

async function effectiveProperty(
  db: InMemoryTestDatabase,
  configRevisionId: string,
  nodeLocator: string,
  propertyName: string,
) {
  const result = await db.query<{ property_name: string; raw_text: string }>(
    `
    select po.property_name, po.raw_text
    from dts_occurrence_effects oe
    inner join dts_logical_node_revisions lnr on lnr.id = oe.logical_node_revision_id
    inner join dts_property_occurrences po on po.id = oe.property_occurrence_id
    where oe.config_revision_id = $1
      and lnr.node_locator = $2
      and oe.property_name = $3
      and oe.effect_kind in ('set', 'override')
    order by oe.source_order desc
    limit 1
    `,
    [configRevisionId, nodeLocator, propertyName],
  );
  const row = result.rows[0];
  return row ? { propertyName: row.property_name, rawText: row.raw_text } : null;
}

describe.skipIf(!databaseAvailable)("ingestConfigRevision", () => {
  let db: InMemoryTestDatabase | undefined;
  let auth: AuthContext;

  beforeEach(async () => {
    db = await createInMemoryTestDatabase();
    await seedGraph(db);
    auth = makeAuth();
  });

  afterEach(async () => {
    await db?.rollback();
  });

  it(
    "persists 176 golden property occurrences and effective gpio_int in one revision",
    async () => {
      const manifest = goldenManifest();
      for (const member of manifest.members) {
        await insertPinnedMember(db!, {
          fileId: member.fileId,
          fileName: member.fileName,
          versionId: member.fileVersionId,
          content: member.content,
          role: member.role === "base" ? "base" : "overlay",
          sortOrder: member.sortOrder,
        });
      }

      const revision = await ingestConfigRevision(db!, manifest, auth);

      expect(revision.status).toBe("resolved");
      expect(await countTable(db!, "dts_property_occurrences", revision.id)).toBe(176);
      expect(
        await effectiveProperty(db!, revision.id, "/amba/i2c@FDF5E000/sc8562@6E", "gpio_int"),
      ).toMatchObject({ propertyName: "gpio_int", rawText: "<&gpio13 29 0>" });

      const lineCol = await db!.query<{ start_line: number; start_column: number }>(
        `
        select start_line, start_column
        from dts_property_occurrences
        where config_revision_id = $1 and property_name = 'gpio_int' and raw_text = '<&gpio13 29 0>'
        limit 1
        `,
        [revision.id],
      );
      expect(lineCol.rows[0]?.start_line).toBeGreaterThan(0);
      expect(lineCol.rows[0]?.start_column).toBeGreaterThan(0);

      // ADR-0003: status is node enablement — never a review task or binding.
      const statusReviews = await db!.query<{ count: string }>(
        `
        select count(*)::text as count
        from parameter_spec_review_tasks
        where organization_id = $1
          and status = 'open'
          and coalesce(source_evidence->>'propertyKey', '') = 'status'
        `,
        [ORG_ID],
      );
      expect(Number(statusReviews.rows[0]?.count ?? 0)).toBe(0);
      expect(await bindingForNodeProperty(db!, revision.id, "/amba/i2c@FDF5E000/sc8562@6E", "status")).toBeNull();
    },
    60_000
  );

  it("leaves no partial occurrence rows when an include fails", async () => {
    const baseFileId = randomUUID();
    const baseVersionId = randomUUID();
    const broken = `/dts-v1/;\n/include/ "missing-pins.dtsi";\n/ { board_id = <1>; };\n`;
    await insertPinnedMember(db!, {
      fileId: baseFileId,
      fileName: "board.dts",
      versionId: baseVersionId,
      content: broken,
      role: "base",
      sortOrder: 0,
    });

    const revision = await ingestConfigRevision(
      db!,
      {
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        configSetId: CONFIG_SET_ID,
        entryFile: "board.dts",
        includeSearchPaths: ["."],
        overlayOrder: [],
        members: [
          {
            fileId: baseFileId,
            fileVersionId: baseVersionId,
            fileName: "board.dts",
            role: "base",
            sortOrder: 0,
            content: broken,
          },
        ],
      },
      auth,
    );

    expect(revision.status).toBe("invalid");
    expect(await countTable(db!, "dts_property_occurrences", revision.id)).toBe(0);
    expect(await countTable(db!, "dts_node_occurrences", revision.id)).toBe(0);
    expect(await countTable(db!, "dts_occurrence_effects", revision.id)).toBe(0);

    const diagnostics = await db!.query<{ code: string }>(
      `
      select d.code
      from dts_validation_diagnostics d
      inner join dts_validation_runs r on r.id = d.validation_run_id
      where r.config_revision_id = $1
      `,
      [revision.id],
    );
    expect(diagnostics.rows.map((row) => row.code)).toContain("include-missing");
  });

  it(
    "never mutates a previous revision when ingesting again",
    async () => {
      const manifest = goldenManifest();
      for (const member of manifest.members) {
        await insertPinnedMember(db!, {
          fileId: member.fileId,
          fileName: member.fileName,
          versionId: member.fileVersionId,
          content: member.content,
          role: member.role === "base" ? "base" : "overlay",
          sortOrder: member.sortOrder,
        });
      }

      const first = await ingestConfigRevision(db!, manifest, auth);
      const second = await ingestConfigRevision(db!, manifest, auth);

      expect(first.id).not.toBe(second.id);
      expect(second.revisionNumber).toBe(first.revisionNumber + 1);

      const firstStatus = await db!.query<{ status: string }>(
        `select status from dts_config_revisions where id = $1`,
        [first.id],
      );
      expect(firstStatus.rows[0]?.status).toBe("resolved");
      expect(await countTable(db!, "dts_property_occurrences", first.id)).toBe(176);
      expect(await countTable(db!, "dts_property_occurrences", second.id)).toBe(176);
    },
    60_000
  );

  it(
    "preserves node continuity and separate property occurrences without legacy bindings",
    async () => {
      const manifest = goldenManifest({ useRealBase: true });
      for (const member of manifest.members) {
        await insertPinnedMember(db!, {
          fileId: member.fileId,
          fileName: member.fileName,
          versionId: member.fileVersionId,
          content: member.content,
          role: member.role === "base" ? "base" : "overlay",
          sortOrder: member.sortOrder,
        });
      }

      const first = await ingestConfigRevision(db!, manifest, auth);
      const second = await ingestConfigRevision(db!, manifest, auth);

      expect(first.status).toBe("resolved");
      expect(second.status).toBe("resolved");
      expect(second.revisionNumber).toBe(first.revisionNumber + 1);

      const firstGpio = await bindingForNodeProperty(db!, first.id, SC8562_LOCATOR, "gpio_int");
      const secondGpio = await bindingForNodeProperty(db!, second.id, SC8562_LOCATOR, "gpio_int");
      const mt5788First = await bindingForNodeProperty(db!, first.id, MT5788_LOCATOR, "gpio_int");
      expect([firstGpio, secondGpio, mt5788First]).toEqual([null, null, null]);
      const nodes = async (revisionId: string) => (await db!.query<{logical_node_id: string; node_locator: string}>(
        `select logical_node_id,node_locator from dts_logical_node_revisions
         where config_revision_id=$1 and node_locator=any($2::text[]) order by node_locator`,
        [revisionId, [SC8562_LOCATOR, MT5788_LOCATOR]],
      )).rows;
      const firstNodes = await nodes(first.id);
      expect(firstNodes).toHaveLength(2);
      expect(await nodes(second.id)).toEqual(firstNodes);
      expect(firstNodes[0]!.logical_node_id).not.toBe(firstNodes[1]!.logical_node_id);
      expect(await effectiveProperty(db!, second.id, SC8562_LOCATOR, "gpio_int")).toBeTruthy();
      expect(await effectiveProperty(db!, second.id, MT5788_LOCATOR, "gpio_int")).toBeTruthy();
    },
    60_000
  );

  it("persists and reloads entryFile, includeSearchPaths, overlay order, and member roles", async () => {
    const base = `/dts-v1/;
/include/ "inc/shared.dtsi"
/ {
	charging_core: charging_core {
		compatible = "wiseeff,charging_core";
		iin_max = <2300>;
	};
};
`;
    const include = `/dts-v1/;
/ {
	shared: shared {};
};
`;
    const overlayA = `/dts-v1/;
/plugin/;
&charging_core { iin_max = <2400>; };
`;
    const overlayB = `/dts-v1/;
/plugin/;
&charging_core { iin_max = <2500>; };
`;

    const members = [
      {
        fileId: "mf-base",
        fileVersionId: "mfv-base",
        fileName: "board.dts",
        role: "base" as const,
        sortOrder: 0,
        content: base,
      },
      {
        fileId: "mf-inc",
        fileVersionId: "mfv-inc",
        fileName: "inc/shared.dtsi",
        role: "include" as const,
        sortOrder: 1,
        content: include,
      },
      {
        fileId: "mf-ov-a",
        fileVersionId: "mfv-ov-a",
        fileName: "ov-a.dts",
        role: "overlay" as const,
        sortOrder: 2,
        content: overlayA,
      },
      {
        fileId: "mf-ov-b",
        fileVersionId: "mfv-ov-b",
        fileName: "ov-b.dts",
        role: "overlay" as const,
        sortOrder: 3,
        content: overlayB,
      },
    ];

    for (const member of members) {
      await insertPinnedMember(db!, {
        fileId: member.fileId,
        fileName: member.fileName,
        versionId: member.fileVersionId,
        content: member.content,
        role: member.role === "base" ? "base" : "overlay",
        sortOrder: member.sortOrder,
      });
    }

    const revision = await ingestConfigRevision(
      db!,
      {
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        configSetId: CONFIG_SET_ID,
        entryFile: "board.dts",
        includeSearchPaths: ["inc", "."],
        overlayOrder: ["ov-b.dts", "ov-a.dts"],
        members,
      },
      auth,
    );

    expect(revision.entryFile).toBe("board.dts");
    expect(revision.includeSearchPaths).toEqual(["inc", "."]);
    expect(revision.overlayOrder).toEqual(["ov-b.dts", "ov-a.dts"]);

    const reloaded = await db!.query<{
      entry_file: string;
      include_search_paths: unknown;
      overlay_order: unknown;
    }>(
      `select entry_file, include_search_paths, overlay_order from dts_config_revisions where id = $1`,
      [revision.id],
    );
    expect(reloaded.rows[0]).toMatchObject({
      entry_file: "board.dts",
      include_search_paths: ["inc", "."],
      overlay_order: ["ov-b.dts", "ov-a.dts"],
    });

    const roles = await db!.query<{ file_name: string; role: string; sort_order: number }>(
      `
      select f.file_name, m.role, m.sort_order
      from dts_config_revision_members m
      join project_parameter_files f on f.id = m.file_id
      where m.config_revision_id = $1
      order by m.sort_order asc
      `,
      [revision.id],
    );
    expect(roles.rows.map((row) => ({ name: row.file_name, role: row.role, sort: Number(row.sort_order) }))).toEqual([
      { name: "board.dts", role: "base", sort: 0 },
      { name: "inc/shared.dtsi", role: "include", sort: 1 },
      { name: "ov-a.dts", role: "overlay", sort: 2 },
      { name: "ov-b.dts", role: "overlay", sort: 3 },
    ]);
  });

  it("reuses unchanged file indexes and reconstructs exact Unicode source across publish, edit and restore", async () => {
    const shared = '/ { /* 原始🚀 */ bus { sensor { label = "电源🌱"; reg = <1>; }; }; };';
    const board = '/dts-v1/;\r\n/include/ "shared.dtsi"\r\n/ { board { limit = <4>; }; };';
    const members: ConfigRevisionManifest["members"] = [
      { fileId: "index-board", fileVersionId: "index-board-1", fileName: "board.dts", role: "base", sortOrder: 0, content: board },
      { fileId: "index-shared", fileVersionId: "index-shared-1", fileName: "shared.dtsi", role: "include", sortOrder: 1, content: shared },
    ];
    for (const member of members) {
      await insertPinnedMember(db!, { fileId: member.fileId, versionId: member.fileVersionId, fileName: member.fileName,
        content: member.content, role: member.role === "base" ? "base" : "overlay", sortOrder: member.sortOrder });
    }
    const manifest: ConfigRevisionManifest = { organizationId: ORG_ID, projectId: PROJECT_ID, configSetId: CONFIG_SET_ID,
      entryFile: "board.dts", includeSearchPaths: ["."], overlayOrder: [], members };
    const publish = (selection: ConfigRevisionManifest["members"]) => ingestConfigRevision(db!, { ...manifest, members: selection }, auth);
    const old = await publish(members), unchanged = await publish(members);
    const edited = board.replace("<4>", "<9>");
    const checksum = createHash("sha256").update(edited).digest("hex");
    await db!.query(`insert into project_parameter_file_versions
      (id,file_id,version_number,storage_key,checksum,size_bytes,parsed_index,origin,created_by_user_id)
      values ('index-board-2','index-board',2,$1,$2,$3,'{}','upload',$4)`,
    [ORG_ID + "/" + checksum + "-board.dts", checksum, Buffer.byteLength(edited), USER_ID]);
    const updated = await publish([{ ...members[0]!, fileVersionId: "index-board-2", content: edited }, members[1]!]);
    const restored = await publish(members);
    const versions = [old, unchanged, updated, restored];
    expect(versions.map(row => row.status)).toEqual(Array(4).fill("resolved"));
    const expectedSources = new Map([["index-board-1", board], ["index-board-2", edited], ["index-shared-1", shared]]);
    const raw = await db!.query<{ file_version_id: string; source_index_id: string; start_offset: number; end_offset: number;
      actual: string; raw_text: string | null; content_hash: string; id: string }>(
      `select n.id,n.file_version_id,n.source_index_id,n.start_offset,n.end_offset,n.raw_text,n.content_hash,
        public.dts_node_occurrence_source_text(n) as actual from dts_node_occurrences n
       where config_revision_id=any($1::text[])`, [versions.map(row => row.id)]);
    expect(raw.rows.length).toBe(20);
    expect(new Set(raw.rows.map(row => row.id)).size).toBe(20);
    expect(new Set(raw.rows.map(row => row.source_index_id)).size).toBe(3);
    for (const node of raw.rows) {
      const original = expectedSources.get(node.file_version_id)!.slice(node.start_offset, node.end_offset);
      expect(node.raw_text).toBeNull();
      expect(node.actual).toBe(original);
      expect(node.content_hash).toBe(createHash("sha256").update(original).digest("hex"));
    }
    const physical = (await db!.query<{ sources: number; variants: number; bytes: number }>(
      `select count(*)::int as sources, sum(octet_length(source_bytes))::int as bytes,
        (select count(*)::int from parameter_catalog.dts_file_occurrence_indexes where file_version_id=any($1::text[])) as variants
        from parameter_catalog.dts_occurrence_sources where file_version_id=any($1::text[])`, [[...expectedSources.keys()]])).rows[0]!;
    expect(physical).toEqual({ sources: 3, variants: 3, bytes: [...expectedSources.values()].reduce((n, s) => n + Buffer.byteLength(s), 0) });
    expect(raw.rows.reduce((n, row) => n + Buffer.byteLength(row.actual), 0)).toBeGreaterThan(2 * physical.bytes);
    const proof = await db!.query<{ config_revision_id: string; raw_text: string; id: string }>(
      `select e.config_revision_id,p.raw_text,p.id from dts_occurrence_effects e
       join dts_property_occurrences p on p.id=e.property_occurrence_id and p.config_revision_id=e.config_revision_id
       join dts_node_occurrences n on n.id=e.node_occurrence_id and n.id=p.node_occurrence_id and n.config_revision_id=e.config_revision_id
       where e.property_name='limit' and e.config_revision_id=any($1::text[])`, [versions.map(row => row.id)]);
    expect(new Set(proof.rows.map(row => row.id)).size).toBe(4);
    expect(versions.map(v => proof.rows.find(row => row.config_revision_id === v.id)?.raw_text)).toEqual(["<4>", "<4>", "<9>", "<4>"]);
  });

  it("separates macro values and active branches of one file version while retaining original text and old inline nodes", async () => {
    const content = "/ { node {\n  limit = <TOKEN>;\n  other = <2>;\n}; };";
    const member = { fileId: "index-macro", fileVersionId: "index-macro-1", fileName: "macro.dts", role: "base" as const, sortOrder: 0, content };
    await insertPinnedMember(db!, { ...member, versionId: member.fileVersionId });
    const buildVariant = (value: number, otherActive: boolean) => {
      // Prepared CPP input retains original spans/raw tokens alongside the expanded typed AST.
      const document = parseDts(otherActive ? content : content.replace("other = <2>;", "            "));
      const owner = document.topLevel[0]!.children[0]!;
      if (owner.kind !== "node") throw new Error("expected source owner");
      const property = owner.children[0]!;
      if (property.kind !== "property") throw new Error("expected original property");
      property.value = parseDtsValue("limit", `<${value}>`).value;
      return document;
    };
    const filters = [[1, true], [3, true], [3, false], [1, true]] as const;
    const revisions: string[] = [];
    for (const [i, [value, otherActive]] of filters.entries()) {
      const revision = await insertConfigRevision(db!, { id: randomUUID(), organizationId: ORG_ID, projectId: PROJECT_ID,
        configSetId: CONFIG_SET_ID, revisionNumber: i + 1, status: "resolved", entryFile: member.fileName, createdByUserId: USER_ID });
      await insertConfigRevisionMembers(db!, revision.id, [member]);
      await indexFileOccurrences(db!, revision.id, member.fileVersionId, content, buildVariant(value, otherActive));
      revisions.push(revision.id);
    }
    const templates = await db!.query<{ id: string }>(`select i.id from parameter_catalog.dts_file_occurrence_indexes i
      where file_version_id=$1`, [member.fileVersionId]);
    expect(templates.rows).toHaveLength(3);
    expect((await db!.query("select id from dts_node_occurrences where file_version_id=$1", [member.fileVersionId])).rows).toHaveLength(8);
    expect((await db!.query("select file_version_id from parameter_catalog.dts_occurrence_sources where file_version_id=$1", [member.fileVersionId])).rows).toHaveLength(1);
    for (const [i, [value, otherActive]] of filters.entries()) {
      const props = (await db!.query<{ property_name: string; raw_text: string; ast_json: unknown }>(`
        select property_name,raw_text,ast_json from dts_property_occurrences where config_revision_id=$1 order by source_order`, [revisions[i]])).rows;
      expect(props[0]).toEqual({ property_name: "limit", raw_text: "<TOKEN>", ast_json: parseDtsValue("limit", `<${value}>`).value });
      expect(props.length).toBe(otherActive ? 2 : 1);
    }
    await expect(db!.transaction(tx => tx.query("update parameter_catalog.dts_file_occurrence_indexes set nodes='[]' where id=$1", [templates.rows[0]!.id])))
      .rejects.toThrow("immutable");
    await db!.query(`insert into dts_node_occurrences(id,config_revision_id,file_version_id,name,node_path,
      start_offset,end_offset,start_line,start_column,end_line,end_column,raw_text)
      values ('pre-index-row',$1,$2,'old','/old',0,7,1,1,1,8,'old {};')`, [revisions[0], member.fileVersionId]);
    expect((await db!.query("select public.dts_node_occurrence_source_text(n) as source from dts_node_occurrences n where id='pre-index-row'")).rows)
      .toEqual([{ source: "old {};" }]);
  });

  it("fail-closes ingest when role=base is missing", async () => {
    await insertPinnedMember(db!, {
      fileId: "only-ov",
      fileName: "only-overlay.dts",
      versionId: "only-ov-v",
      content: `/dts-v1/;
/plugin/;
&root { status = "okay"; };
`,
      role: "overlay",
      sortOrder: 0,
    });

    await expect(
      ingestConfigRevision(
        db!,
        {
          organizationId: ORG_ID,
          projectId: PROJECT_ID,
          configSetId: CONFIG_SET_ID,
          entryFile: "only-overlay.dts",
          includeSearchPaths: ["."],
          overlayOrder: ["only-overlay.dts"],
          members: [
            {
              fileId: "only-ov",
              fileVersionId: "only-ov-v",
              fileName: "only-overlay.dts",
              role: "overlay",
              sortOrder: 0,
              content: `/dts-v1/;
/plugin/;
&root { status = "okay"; };
`,
            },
          ],
        },
        auth,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      details: expect.objectContaining({ reason: "missing-base" }),
    });
  });

  it("keeps unknown source occurrences without legacy reviews, definitions or bindings", async () => {
    setParameterIdentityMode("semantic");
    const content = `/dts-v1/;
/ {
	unknown_driver: unknown_driver {
		compatible = "wiseeff,unknown-driver-649";
		mystery_property_649 = <1>;
	};
};
`;
    await insertPinnedMember(db!, {
      fileId: "unknown-driver-file",
      fileName: "unknown-driver.dts",
      versionId: "unknown-driver-version",
      content,
      role: "base",
      sortOrder: 0,
    });

    const revision = await ingestConfigRevision(
      db!,
      {
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        configSetId: CONFIG_SET_ID,
        entryFile: "unknown-driver.dts",
        includeSearchPaths: ["."],
        overlayOrder: [],
        members: [
          {
            fileId: "unknown-driver-file",
            fileVersionId: "unknown-driver-version",
            fileName: "unknown-driver.dts",
            role: "base",
            sortOrder: 0,
            content,
          },
        ],
      },
      auth,
    );

    expect(revision.status).toBe("resolved");
    const review = await db!.query<{ count: string }>(
      `
      select count(*)::text as count
      from parameter_spec_review_tasks
      where organization_id = $1
        and status = 'open'
        and source_evidence->>'propertyKey' = 'mystery_property_649'
      `,
      [ORG_ID],
    );
    expect(Number(review.rows[0]?.count ?? 0)).toBe(0);
    expect(await effectiveProperty(db!, revision.id, "/unknown_driver", "mystery_property_649"))
      .toMatchObject({ propertyName: "mystery_property_649", rawText: "<1>" });

    const bindings = await db!.query<{ count: string }>(
      `
      select count(*)::text as count
      from project_parameter_binding_revisions br
      inner join project_parameter_bindings b on b.id = br.binding_id
      where b.organization_id = $1 and br.config_revision_id = $2
      `,
      [ORG_ID, revision.id],
    );
    expect(Number(bindings.rows[0]?.count ?? 0)).toBe(0);

    const definitions = await db!.query<{ count: string }>(
      `
      select count(*)::text as count
      from parameter_specs ps
      where ps.organization_id = $1 and ps.property_key = 'mystery_property_649'
      `,
      [ORG_ID],
    );
    expect(Number(definitions.rows[0]?.count ?? 0)).toBe(0);
  });
});
