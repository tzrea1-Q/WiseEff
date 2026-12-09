import { randomUUID } from "node:crypto";
import type { Queryable } from "../../shared/database/client";
import { indexSourceLines } from "../dts/offsetToLineColumn";
import type { ResolvedDts } from "../dts/resolver";
import { dtsReferencePath } from "../../../src/domain/dts/reference";

export type StructuralInsertCounts = {
  nodes: number;
  properties: number;
  phandleRefs: number;
};

/** Replace the occurrence-independent, file-version structural search model. */
export async function replaceDtsStructuralModel(
  db: Queryable,
  fileVersionId: string,
  resolved: ResolvedDts,
  source: string,
): Promise<StructuralInsertCounts> {
  // Remove incoming and outgoing references before replacing their original nodes.
  await db.query(`
    delete from dts_phandle_refs
    where from_property_id in (
      select p.id from dts_properties p join dts_nodes n on n.id=p.node_id where n.file_version_id=$1
    ) or resolved_target_node_id in (select id from dts_nodes where file_version_id=$1)
  `, [fileVersionId]);
  await db.query("delete from dts_nodes where file_version_id=$1", [fileVersionId]);

  const lines = indexSourceLines(source);
  const locate = ({ start, end }: { start: number; end: number }) => {
    const startLine = lines.lineAt(start), endLine = lines.lineAt(end);
    return { start_offset: start, end_offset: end, start_line: startLine, end_line: endLine,
      start_column: start - lines.startOf(startLine)! + 1, end_column: end - lines.startOf(endLine)! + 1 };
  };
  const sorted = resolved.nodes.map(node => ({ node, depth: node.nodePath.split("/").filter(Boolean).length }))
    .sort((a, b) => a.depth - b.depth || a.node.nodePath.localeCompare(b.node.nodePath));
  // Retain resolver order when an ambiguous spelling can denote multiple nodes.
  const targetPaths = new Map<string, string>();
  for (const node of resolved.nodes) {
    for (const key of [...node.labels, node.nodePath, node.name]) {
      if (!targetPaths.has(key)) targetPaths.set(key, node.nodePath);
    }
  }
  const pathToId = new Map<string, string>();
  const nodes = [], properties = [], references = [];
  for (const { node } of sorted) {
    const id = randomUUID();
    pathToId.set(node.nodePath, id);
    const slash = node.nodePath.lastIndexOf("/");
    const parentId = slash < 0 ? null : pathToId.get(node.nodePath.slice(0, slash)) ?? null;
    nodes.push({ id, parent_id: parentId, name: node.name, unit_address: node.unitAddress, labels: node.labels,
      is_overlay_root: node.name === "/", node_path: node.nodePath, compatible: node.compatible, status: node.status,
      sort_order: nodes.length, ...locate(node.cst.span) });

    const refsByProperty = new Map<string, string[]>();
    for (const ref of node.phandleRefs) {
      const labels = refsByProperty.get(ref.fromProperty) ?? [];
      labels.push(ref.targetLabel);
      refsByProperty.set(ref.fromProperty, labels);
    }
    for (const [order, property] of node.properties.entries()) {
      const propertyId = randomUUID();
      properties.push({ id: propertyId, node_id: id, name: property.name, value_type: property.valueType,
        raw_text: property.rawText, normalized_value: property.normalizedValue, sort_order: order, ...locate(property.cst.span) });
      for (const targetLabel of refsByProperty.get(property.name) ?? []) {
        const absolutePath = dtsReferencePath(targetLabel);
        const path = absolutePath === null ? targetPaths.get(targetLabel) : absolutePath.slice(1);
        references.push({ id: randomUUID(), from_property_id: propertyId, target_label: targetLabel,
          resolved_target_node_id: path === undefined ? null : pathToId.get(path) ?? null });
      }
    }
  }

  // Parents precede children and nodes precede properties and references. Bound
  // each statement while keeping the caller's original transaction and FK checks.
  const batchSize = 1000;
  for (let i = 0; i < nodes.length; i += batchSize) {
    await db.query(`
      insert into dts_nodes(id,file_version_id,parent_id,name,unit_address,labels,is_overlay_root,node_path,
        compatible,status,sort_order,start_offset,end_offset,start_line,start_column,end_line,end_column)
      select id,$1,parent_id,name,unit_address,labels,is_overlay_root,node_path,compatible,status,
        sort_order,start_offset,end_offset,start_line,start_column,end_line,end_column
      from jsonb_to_recordset($2::jsonb) n(id text,parent_id text,name text,unit_address text,labels jsonb,
        is_overlay_root boolean,node_path text,compatible text,status text,sort_order integer,
        start_offset integer,end_offset integer,start_line integer,start_column integer,end_line integer,end_column integer)
    `, [fileVersionId, JSON.stringify(nodes.slice(i, i + batchSize))]);
  }
  for (let i = 0; i < properties.length; i += batchSize) {
    await db.query(`
      insert into dts_properties(id,node_id,name,value_type,raw_text,normalized_value,sort_order,
        start_offset,end_offset,start_line,start_column,end_line,end_column)
      select * from jsonb_to_recordset($1::jsonb) p(id text,node_id text,name text,value_type text,raw_text text,
        normalized_value text,sort_order integer,start_offset integer,end_offset integer,start_line integer,
        start_column integer,end_line integer,end_column integer)
    `, [JSON.stringify(properties.slice(i, i + batchSize))]);
  }
  for (let i = 0; i < references.length; i += batchSize) {
    await db.query(`
      insert into dts_phandle_refs(id,from_property_id,target_label,resolved_target_node_id)
      select * from jsonb_to_recordset($1::jsonb) r(id text,from_property_id text,target_label text,resolved_target_node_id text)
    `, [JSON.stringify(references.slice(i, i + batchSize))]);
  }
  return { nodes: nodes.length, properties: properties.length, phandleRefs: references.length };
}
