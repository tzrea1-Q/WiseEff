import type { CatalogReleaseNode } from "../../catalog-kernel/compiler/types";
import { serializeMarkdownRevision } from "../../catalog-publication/import/markdownImport";
import { unwrapArraySchema } from "../../catalog-publication/import/markdownImport/schema";
import type { TrustedCatalogScope } from "./types";

const referenceReasons = {
  retired: "驱动、子节点或参数已退役",
  deprecated: "参数已弃用",
  "documentation-not-expressible": "说明无法在修订格式中表达",
  "not-round-trippable": "参数无法无损回导",
};

/** The editable table represents leaf type/description/bounds and the outermost array length. */
function needsSchemaReference(schema: Record<string, unknown>) {
  const { arrays, item } = unwrapArraySchema(schema);
  return Object.keys(item).some(key => !["type", "description", "minimum", "maximum"].includes(key)) ||
    arrays.some((array, index) => Object.keys(array).some(key => key !== "type" && key !== "items" &&
      !(index === 0 && (key === "minItems" || key === "maxItems"))));
}

/** Export canonical ownership from the pinned artifact, within the caller's read scope. */
export function exportDriverDocument(source: CatalogReleaseNode, driverId: string, scope: Pick<TrustedCatalogScope, "subjects" | "definitions">) {
  const visibleSubjects = scope.subjects.kind === "only" ? new Set<string>(scope.subjects.ids) : null;
  const visibleDefinitions = scope.definitions.kind === "only" ? new Set<string>(scope.definitions.ids) : null;
  const subjects = source.documents.filter(item => item.kind === "subject").filter(({ content }) =>
    (!visibleSubjects || visibleSubjects.has(content.id)) && (content.id === driverId ||
      (content.kind === "node-type" && content.ownerSubjectId === driverId)));
  const bySubject = new Map(subjects.map(subject => [subject.content.id, subject.content]));
  const driver = bySubject.get(driverId);
  if (driver?.kind !== "driver") return null;

  const definitions = source.documents.filter(item => item.kind === "definition").filter(({ content }) =>
    bySubject.has(content.subjectId) && (!visibleDefinitions || visibleDefinitions.has(content.id)));
  const reasons = new Map<string, keyof typeof referenceReasons>();
  const editable: string[] = [];
  for (const { content } of definitions) {
    if (driver.lifecycle === "retired" || bySubject.get(content.subjectId)?.lifecycle === "retired") {
      reasons.set(content.id, "retired");
    } else if (content.revision.lifecycle !== "active") {
      reasons.set(content.id, content.revision.lifecycle);
    } else {
      editable.push(content.id);
    }
  }
  // Compiled primary selectors are unique within their canonical owner, including against aliases.
  const serialized = serializeMarkdownRevision({ ...source, documents: [...subjects, ...definitions] }, editable);
  for (const { definitionId, reason } of serialized.skipped) reasons.set(definitionId, reason);

  const notes = [`驱动 \`${driver.selector.value}\` · 目录版本 \`${source.manifest.release.id}\``];
  if (!definitions.length) notes.push("此驱动及其所属子节点没有可见参数。");
  for (const { content: { id, subjectId, propertyKey, revision } } of definitions) {
    const reason = reasons.get(id);
    const { displayName, lifecycle, valueSchema, unit, description, documentation, examples, dtsExamples } = revision;
    if (!reason && !needsSchemaReference(valueSchema)) continue;
    const label = reason ? `仅供查阅，${referenceReasons[reason]}` : "完整类型约束，仅供查阅；可在下方正文中修订参数";
    const fields = reason ? { displayName, lifecycle, valueSchema, unit, description, documentation, examples, dtsExamples,
      supportsDtsHotReload: revision.supportsDtsHotReload ?? false } : { valueSchema };
    notes.push(`**${bySubject.get(subjectId)!.selector.value} / \`${propertyKey}\`**（${label}）`,
      "```json\n" + JSON.stringify(fields, null, 2) + "\n```");
  }
  const document = notes.join("\n\n").split(/\r\n?|\n/u).map(line => `> ${line}`).join("\n") + "\n\n" + serialized.document;
  return { document, skipped: [...reasons].map(([id, reason]) => ({ id, reason })) };
}
