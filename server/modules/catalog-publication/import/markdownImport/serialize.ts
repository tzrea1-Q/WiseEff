import type { CatalogReleaseNode } from "../../../catalog-kernel/compiler/types";
import { IMPORT_FIELDS as F } from "./content";
import { formatValueType, unwrapArraySchema } from "./schema";
import { parseMarkdown } from "./parse";
import { planMarkdownImport } from "./plan";
import { DEFINITION_IMPORT_GUIDE } from "../../../../../src/domain/parameter-catalog/definitionImportTemplate";

/** Serialize existing definition heads in the vocabulary understood by the importer. */
function serialize(snapshot: CatalogReleaseNode, definitionIds: readonly string[], documentationOnly = false): string {
  const selected = new Set(definitionIds);
  const blocks: string[] = [];
  for (const subject of snapshot.documents) {
    if (subject.kind !== "subject") continue;
    const definitions = snapshot.documents.filter((item) => item.kind === "definition"
      && item.content.subjectId === subject.content.id && selected.has(item.content.id));
    if (!definitions.length) continue;
    const name = { driver: "Driver", "node-type": "NodeType", "configuration-schema": "ConfigurationSchema" }[subject.content.kind];
    blocks.push(`# ${name} \`${subject.content.selector.value}\``);
    if (subject.content.kind === "driver" && "nature" in subject.content.subtype) {
      blocks.push(`nature: ${subject.content.subtype.nature} · cardinality: ${subject.content.subtype.cardinality.kind}`);
    }
    if (subject.content.ownerSubjectId) {
      const owner = snapshot.documents.find((item) => item.kind === "subject" && item.content.id === subject.content.ownerSubjectId);
      if (owner?.kind === "subject") blocks.push(`parent: ${owner.content.selector.value}`);
    }
    for (const definition of definitions) {
      if (definition.kind !== "definition") continue;
      const { revision, propertyKey } = definition.content;
      const schema = revision.valueSchema as Record<string, unknown>;
      const { item } = unwrapArraySchema(schema);
      const type = formatValueType(schema);
      const rows: [string, string][] = [[F.operation, "修订"], [F.type, documentationOnly ? "string" : type]];
      if (!documentationOnly) {
        if (subject.content.kind !== "configuration-schema") {
          rows.push([F.supportsDtsHotReload, revision.supportsDtsHotReload ? "是" : "否"]);
        }
        if (item.description !== undefined) rows.push([F.typeDescription, String(item.description)]);
        for (const [label, value] of [[F.unit, revision.unit], [F.minimum, item.minimum], [F.maximum, item.maximum],
          [F.minItems, schema.minItems], [F.maxItems, schema.maxItems]] as const) {
          if (value !== undefined) rows.push([label, String(value)]);
        }
        for (const example of revision.examples ?? []) rows.push([F.example, type === "string" ? String(example) : JSON.stringify(example)]);
        if (revision.description !== undefined) rows.push([F.description, revision.description]);
      }
      if (revision.documentation === "-") rows.push([F.documentation, revision.documentation]);
      const escape = (value: string) => value === "-" ? "\\-" : value.replace(/\\/gu, "\\\\").replace(/\|/gu, "\\|");
      const body = revision.documentation === "-" ? "" : revision.documentation;
      const dtsExamples = !documentationOnly && revision.dtsExamples?.length ? ["### DTS 示例", ...revision.dtsExamples.map((example) => {
        const fence = "`".repeat(Math.max(2, ...(example.match(/`+/gu) ?? []).map((run) => run.length)) + 1);
        return `${fence}dts\n${example}\n${fence}`;
      })].join("\n\n") : "";
      blocks.push(`## \`${propertyKey}\` ${revision.displayName}\n| 字段 | 值 |\n| --- | --- |\n${rows.map(([key, value]) => `| ${key} | ${escape(value)} |`).join("\n")}\n\n${[body, dtsExamples].filter(Boolean).join("\n\n")}`);
    }
  }
  return `${blocks.join("\n\n")}\n`;
}

export function serializeMarkdownRevision(snapshot: CatalogReleaseNode, definitionIds: readonly string[]) {
  const allowed: string[] = [];
  const skipped: { definitionId: string; reason: "documentation-not-expressible" | "not-round-trippable" }[] = [];
  const subjects = new Map(snapshot.documents.filter(item => item.kind === "subject").map(item => [item.content.id, item]));
  const definitions = new Map(snapshot.documents.filter(item => item.kind === "definition").map(item => [item.content.id, item]));
  for (const definitionId of definitionIds) {
    const definition = definitions.get(definitionId);
    const subject = definition && subjects.get(definition.content.subjectId);
    if (!subject || !definition) {
      skipped.push({ definitionId, reason: "not-round-trippable" });
      continue;
    }
    const owner = subject.content.ownerSubjectId && subjects.get(subject.content.ownerSubjectId);
    const single = { ...snapshot, documents: owner ? [owner, subject, definition] : [subject, definition] };
    const block = serialize(single, [definitionId]);
    // An unclosed code fence would absorb the next parameter or subject when blocks are joined.
    const syntax = parseMarkdown(serialize(single, [definitionId], true) + "\n# Driver `boundary`\n");
    const parsed = syntax.subjects[0]?.definitions[0];
    if (definition.content.revision.documentation !== "-"
      && (syntax.subjects.length !== 2 || syntax.subjects[0]?.definitions.length !== 1
        || parsed?.documentation !== definition.content.revision.documentation)) {
      skipped.push({ definitionId, reason: "documentation-not-expressible" });
      continue;
    }
    const plan = planMarkdownImport(block, "export.md", snapshot);
    if (!plan.noChange || plan.entries.length !== 1 || plan.entries[0]?.definitionId !== definitionId) {
      skipped.push({ definitionId, reason: "not-round-trippable" });
      continue;
    }
    allowed.push(definitionId);
  }
  const document = serialize(snapshot, allowed);
  return { document: allowed.length ? `${DEFINITION_IMPORT_GUIDE}\n> 导出时的目录版本：\`${snapshot.manifest.release.id}\`。\n> 下方为所选现行定义的修订数据。原样导入会跳过无变化项；按上面的修订规则编辑后，再核对预览。\n\n${document}` : document, skipped };
}
