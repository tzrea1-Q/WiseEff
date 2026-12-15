import { buildTextDiffLines } from "@/domain/parameters/textDiff";
import type { SkillSpec } from "./types";

// Object key order is not a skill change. Array order remains significant.
export function specJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item, 2) ?? "";
}

function fields(a: Record<string, unknown>, b: Record<string, unknown>) {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].sort().flatMap((field) =>
    specJson(a[field]) === specJson(b[field]) ? [] : [{ field, before: a[field], after: b[field] }]);
}

type Definitions = ReadonlyMap<string, Record<string, unknown>>;

function diffDefinitions(before: Definitions, after: Definitions) {
  return [...new Set([...before.keys(), ...after.keys()])].flatMap((id) => {
    const left = before.get(id), right = after.get(id);
    const changes = fields(left ?? {}, right ?? {});
    const kind = !left ? "added" as const : !right ? "removed" as const : "changed" as const;
    return changes.length ? [{ id, kind, fields: changes }] : [];
  });
}

export function diffSkillSpecs(a: SkillSpec, b: SkillSpec) {
  const overview = fields({ description: a.description }, { description: b.description });
  const integration = fields({ modelOverride: a.modelOverride, protocolOverride: a.protocolOverride, stepBudget: a.stepBudget, tokenBudget: a.tokenBudget },
    { modelOverride: b.modelOverride, protocolOverride: b.protocolOverride, stepBudget: b.stepBudget, tokenBudget: b.tokenBudget });
  const procedure = fields({ procedure: a.procedure }, { procedure: b.procedure });
  const applicability = fields({ files: a.files }, { files: b.files });
  const knowledge = fields({ knowledgeEntryIds: a.knowledgeEntryIds ?? [] }, { knowledgeEntryIds: b.knowledgeEntryIds ?? [] });
  const testsBefore = new Map(a.parseTests?.map((test) => [test.id, test]));
  const testsAfter = new Map(b.parseTests?.map((test) => [test.id, test]));
  const testFacets = (test: NonNullable<SkillSpec["parseTests"]>[number] | undefined) => test ? {
    name: test.name, lines: test.lines, fileName: test.fileName, expectFields: test.expect.fields,
    expectSignals: test.expect.signals, exactSignals: test.expect.exactSignals
  } : {};
  const tests = [...new Set([...testsBefore.keys(), ...testsAfter.keys()])].flatMap((id) => {
    const left = testsBefore.get(id), right = testsAfter.get(id);
    const changes = fields(testFacets(left), testFacets(right));
    return changes.length ? [{ id, name: right?.name ?? left!.name,
      kind: !left ? "added" as const : !right ? "removed" as const : "changed" as const,
      facets: Object.keys(testFacets(right ?? left)).filter((field) => changes.some((change) => change.field === field)) }] : [];
  });
  const source = fields({ defaultSourceSnapshotId: a.defaultSourceSnapshotId, statementPatterns: a.source?.statementPatterns },
    { defaultSourceSnapshotId: b.defaultSourceSnapshotId, statementPatterns: b.source?.statementPatterns });
  const format = buildTextDiffLines(specJson(a.formatProfile), specJson(b.formatProfile));
  const rules = diffDefinitions(new Map(a.signalRules?.rules.map((rule) => [rule.id, rule])),
    new Map(b.signalRules?.rules.map((rule) => [rule.id, rule])));
  const signalSettings = fields({ mode: a.signalRules ? "custom" : "default", noHit: a.signalRules?.noHit, hitDefaults: a.signalRules?.hitDefaults, rulesOrder: a.signalRules?.rules.map((r) => r.id) },
    { mode: b.signalRules ? "custom" : "default", noHit: b.signalRules?.noHit, hitDefaults: b.signalRules?.hitDefaults, rulesOrder: b.signalRules?.rules.map((r) => r.id) });
  const parsingBefore = new Map(a.parsing?.extractors?.map((extractor) => [extractor.id, extractor]));
  const parsingAfter = new Map(b.parsing?.extractors?.map((extractor) => [extractor.id, extractor]));
  const parsing = diffDefinitions(parsingBefore, parsingAfter);
  // Extractors execute in sequence. Compare shared IDs so adding or removing one isn't a reorder.
  const parsingOrder = fields({ extractorOrder: [...parsingBefore.keys()].filter((id) => parsingAfter.has(id)) },
    { extractorOrder: [...parsingAfter.keys()].filter((id) => parsingBefore.has(id)) });
  const decoding = (["frames", "registers", "registerMaps"] as const).flatMap((type) =>
    diffDefinitions(new Map(Object.entries(a.parsing?.[type] ?? {})), new Map(Object.entries(b.parsing?.[type] ?? {})))
      .map((change) => ({ type, ...change })));
  return { overview, integration, procedure, applicability, knowledge, tests, source, format, rules, signalSettings, parsing, parsingOrder, decoding, counts: {
    parsing: parsing.length + parsingOrder.length,
    decoding: decoding.length,
    integration: integration.length,
    knowledge: knowledge.length,
    source: source.length, overview: overview.length, procedure: procedure.length, format: format.filter((line) => line.kind !== "equal").length,
    added: rules.filter((rule) => rule.kind === "added").length,
    changed: rules.filter((rule) => rule.kind === "changed").length,
    removed: rules.filter((rule) => rule.kind === "removed").length, signalSettings: signalSettings.length
  } };
}
