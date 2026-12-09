import { createHash } from "node:crypto";
import type { Queryable } from "../../shared/database/client";
import { parseDts, type DtsNodeCst } from "../dts";
import { indexSourceLines } from "../dts/offsetToLineColumn";

type SourceSpan = { start: number; end: number };
type Coordinates = {
  start_offset: number; end_offset: number;
  start_line: number; start_column: number; end_line: number; end_column: number;
};
type IndexedNode = Coordinates & {
  ord: number; parent_ord: number | null; name: string; unit_address?: string;
  ref_target?: string; is_overlay_root: boolean; labels: string[]; node_path: string;
  content_hash: string; byte_start: number; byte_end: number;
};
type IndexedProperty = Coordinates & {
  ord: number; node_ord: number; name: string; raw_text: string; ast: unknown; content_hash: string;
};
type IndexedDeletion = { node_ord: number; name: string; start_offset: number; end_offset: number };

export type SourceOccurrence = { nodeOccurrenceId: string; propertyOccurrenceId: string | null };
export const originKey = (fileVersionId: string, span: SourceSpan, name: string) =>
  JSON.stringify([fileVersionId, span.start, span.end, name]);

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

function buildIndex(source: string, document: ReturnType<typeof parseDts>) {
  const lines = indexSourceLines(source);
  const coordinates = ({ start, end }: SourceSpan): Coordinates => {
    const startLine = lines.lineAt(start), endLine = lines.lineAt(end);
    return { start_offset: start, end_offset: end, start_line: startLine, end_line: endLine,
      start_column: start - lines.startOf(startLine)! + 1, end_column: end - lines.startOf(endLine)! + 1 };
  };
  const nodes: IndexedNode[] = [], properties: IndexedProperty[] = [], deletions: IndexedDeletion[] = [];
  function visit(node: DtsNodeCst, parentOrd: number | null, parentPath: string) {
    const segment = node.refTarget || (node.isOverlayRoot ? "" : node.name +
      (node.unitAddress === undefined ? "" : "@" + node.unitAddress));
    const path = [parentPath, segment].filter(Boolean).join("/");
    const ord = nodes.length;
    nodes.push({ ord, parent_ord: parentOrd, name: node.isOverlayRoot ? "/" : node.refTarget ?? node.name, unit_address: node.unitAddress,
      ref_target: node.refTarget, is_overlay_root: node.isOverlayRoot, labels: node.labels,
      node_path: path.startsWith("/") ? path : "/" + path, ...coordinates(node.span),
      content_hash: sha256(source.slice(node.span.start, node.span.end)), byte_start: 0, byte_end: 0 });
    for (const child of node.children) {
      if (child.kind === "node") visit(child, ord, path);
      if (child.kind === "property") properties.push({ ord: properties.length, node_ord: ord, name: child.name,
        ...coordinates(child.span), raw_text: child.rawText,
        ast: child.value ?? { kind: "raw", valueType: child.valueType }, content_hash: sha256(child.rawText) });
      if (child.kind === "delete-property") deletions.push({ node_ord: ord, name: child.name,
        start_offset: child.span.start, end_offset: child.span.end });
    }
  }
  for (const node of document.topLevel) visit(node, null, "");
  // CST locations are UTF-16 offsets. PostgreSQL slices the stored original
  // bytes. Scan each interval once, including astral characters and comments.
  const byteOffsets = new Map<number, number>();
  const boundaries = new Set(nodes.flatMap(node => [node.start_offset, node.end_offset]));
  let previous = 0, bytes = 0;
  for (const offset of [...boundaries].sort((a, b) => a - b)) {
    bytes += Buffer.byteLength(source.slice(previous, offset), "utf8");
    byteOffsets.set(offset, bytes);
    previous = offset;
  }
  for (const node of nodes) {
    node.byte_start = byteOffsets.get(node.start_offset)!;
    node.byte_end = byteOffsets.get(node.end_offset)!;
  }
  return { nodes, properties, deletions };
}

type OriginRow = {
  node_id: string; property_id: string | null; name: string; start_offset: number; end_offset: number;
};

/** Install exact, revision-owned occurrence IDs from an immutable original-file index. */
export async function indexFileOccurrences(
  db: Queryable, revisionId: string, fileVersionId: string, source: string,
  preparedDocument?: ReturnType<typeof parseDts>,
): Promise<Map<string, SourceOccurrence>> {
  // The same original bytes can produce different declarations and different
  // typed values. Only this file's active, expanded CST contributes to its key.
  // Bump the format tag if extraction or parser semantics change.
  const sourceHash = sha256(source);
  const context = createHash("sha256").update("dts-file-occurrence-v1\0").update(sourceHash)
    .update(preparedDocument ? "\0cpp\0" + JSON.stringify(preparedDocument.topLevel) : "\0source").digest("hex");
  const key = [fileVersionId, context];
  const member = await db.query<{ index_id: string | null }>(`
    select idx.id as index_id from public.dts_config_revision_members member
    left join parameter_catalog.dts_file_occurrence_indexes idx
      on idx.file_version_id=member.file_version_id and idx.context_hash=$2
    where member.file_version_id=$1 and member.config_revision_id=$3
  `, [...key, revisionId]);
  if (member.rows.length !== 1) throw new Error("DTS file index requires one exact configuration revision member.");
  if (!member.rows[0]!.index_id) {
    const index = buildIndex(source, preparedDocument ?? parseDts(source));
    // ON CONFLICT waits for a concurrent publisher; the projection's fresh
    // READ COMMITTED statement sees the winning row after it commits.
    await db.query(`insert into parameter_catalog.dts_occurrence_sources (file_version_id, source_hash, source_bytes)
      values ($1,$2,$3) on conflict (file_version_id, source_hash) do nothing`, [fileVersionId, sourceHash, Buffer.from(source, "utf8")]);
    await db.query(`insert into parameter_catalog.dts_file_occurrence_indexes
      (file_version_id, context_hash, source_hash, nodes, properties, deletions)
      values ($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb)
      on conflict (file_version_id, context_hash) do nothing`, [
      ...key, sourceHash, JSON.stringify(index.nodes),
      JSON.stringify(index.properties), JSON.stringify(index.deletions),
    ]);
  }

  const origins = await db.query<OriginRow>(`
    with idx as materialized (
      select id, nodes, properties, deletions from parameter_catalog.dts_file_occurrence_indexes
      where file_version_id=$1 and context_hash=$2
    ), nodes as materialized (
      select gen_random_uuid()::text as id, idx.id as index_id, n.*
      from idx cross join lateral jsonb_to_recordset(idx.nodes) n(
        ord integer, parent_ord integer, name text, unit_address text, labels jsonb,
        ref_target text, is_overlay_root boolean, node_path text, start_offset integer, end_offset integer,
        start_line integer, start_column integer, end_line integer, end_column integer, content_hash text)
    ), written_nodes as (
      insert into public.dts_node_occurrences (
        id, config_revision_id, file_version_id, parent_occurrence_id, name, unit_address,
        labels, ref_target, is_overlay_root, node_path, start_offset, end_offset,
        start_line, start_column, end_line, end_column, source_index_id, ast_json, source_order, content_hash)
      select n.id, $3, $1, parent.id, n.name, n.unit_address, n.labels, n.ref_target, n.is_overlay_root,
        n.node_path, n.start_offset, n.end_offset, n.start_line, n.start_column, n.end_line, n.end_column,
        n.index_id, jsonb_strip_nulls(jsonb_build_object('kind','node','labels',n.labels,
          'refTarget',n.ref_target,'isOverlayRoot',n.is_overlay_root)), n.ord, n.content_hash
      from nodes n left join nodes parent on parent.ord=n.parent_ord
      returning id, source_order
    ), written_properties as (
      insert into public.dts_property_occurrences (
        id, config_revision_id, node_occurrence_id, file_version_id, property_name, start_offset, end_offset,
        start_line, start_column, end_line, end_column, raw_text, ast_json, source_order, content_hash)
      select gen_random_uuid()::text, $3, owner.id, $1, p.name, p.start_offset, p.end_offset,
        p.start_line, p.start_column, p.end_line, p.end_column, p.raw_text, p.ast, p.ord, p.content_hash
      from idx cross join lateral jsonb_to_recordset(idx.properties) p(
        ord integer, node_ord integer, name text, start_offset integer, end_offset integer,
        start_line integer, start_column integer, end_line integer, end_column integer,
        raw_text text, ast jsonb, content_hash text)
      join written_nodes owner on owner.source_order=p.node_ord
      returning id, node_occurrence_id, property_name, start_offset, end_offset
    )
    select node_occurrence_id as node_id, id as property_id, property_name as name, start_offset, end_offset
      from written_properties
    union all
    select owner.id, null, d.name, d.start_offset, d.end_offset
      from idx cross join lateral jsonb_to_recordset(idx.deletions) d(
        node_ord integer, name text, start_offset integer, end_offset integer)
      join written_nodes owner on owner.source_order=d.node_ord
    `, [...key, revisionId]);
  return new Map(origins.rows.map(row => [
    originKey(fileVersionId, { start: row.start_offset, end: row.end_offset }, row.name),
    { nodeOccurrenceId: row.node_id, propertyOccurrenceId: row.property_id },
  ]));
}
