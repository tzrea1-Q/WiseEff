import { mountsForEntry, projectLogicalSourceName, type PlatformIncludeMounts } from "../dts/includeTarget";
import posixPath from "node:path/posix";
import { ApiError } from "../../shared/http/errors";
import { lexDts, type DtsConfigSetInput } from "../dts";
import { resolveIncludeTarget } from "../dts/configSetResolver";
import { DtsPreprocessingError, inspectDtsCppIncludeArguments, inspectDtsCppIncludes, requiresConfigSetPreprocessing, requiresDtsPreprocessing } from "../dts/cppSources";
import { stripDtsComments } from "../dts/preprocess";

type Files = Map<string, { content: string; fileVersionId: string }>;
type Reference = { sourceName: string; target: string; line: number; column: number };

function* nativeIncludeDirectives(content: string) {
  const tokens = lexDts(content);
  for (const [index, directive] of tokens.entries()) {
    const argument = tokens[index + 1];
    if (directive.kind === "directive" && directive.value === "/include/" && argument?.kind === "string") {
      yield { directive, argument, path: argument.value.slice(1, -1) };
    }
  }
}

/** Legacy roles do not distinguish an included fragment from an independently applied overlay. */
export function initialDtsOverlayOrder(input: DtsConfigSetInput): string[] {
  if (!input.overlayOrder.length) return [];
  const included = new Set<string>();
  const dependencies = new Map<string, Set<string>>();
  const record = (source: string, target: string) => {
    const targets = dependencies.get(source) ?? new Set<string>();
    targets.add(target);
    dependencies.set(source, targets);
    included.add(target);
  };
  try {
    if (requiresDtsPreprocessing(input.files, input.defines)) {
      for (const edge of inspectDtsCppIncludes(input)) record(edge.sourceName, edge.target);
    } else {
      for (const [name, file] of input.files) {
        for (const { path } of nativeIncludeDirectives(file.content)) {
          const target = resolveIncludeTarget(name, path, input.includeSearchPaths, input.files);
          if (target.ok) record(name, target.fileName);
        }
      }
    }
  } catch {
    // Let the canonical resolver diagnose the offending original source and location.
    return input.overlayOrder;
  }
  const roots = input.overlayOrder.filter(name => !included.has(name));
  const reachable = new Set([input.entryFile, ...roots]);
  for (const source of reachable) {
    for (const target of dependencies.get(source) ?? []) reachable.add(target);
  }
  // Keep disconnected cycles as inputs so the resolver reports them instead of dropping members.
  return input.overlayOrder.filter(name => !included.has(name) || !reachable.has(name));
}

/** A CPP include in an inactive branch cannot prove that its target was actually applied. */
export function assertActiveInitialDtsIncludes(input: DtsConfigSetInput, configuredOverlays: readonly string[], activeSourceFiles: readonly string[]): void {
  const applied = new Set([...input.overlayOrder, ...activeSourceFiles]);
  const omitted = new Set(configuredOverlays.filter(name => /\.dtsi?$/iu.test(name) && !applied.has(name)));
  if (!omitted.size) return;
  const diagnostics = inspectDtsCppIncludes(input)
    .filter(edge => omitted.has(edge.target))
    .map(({ sourceName, target, line, column }) => ({ sourceName, line, column, severity: "error", code: "inactive-overlay-include",
      message: `${sourceName}:${line}：当前构建条件未包含 ${target}，无法确定是否应将它作为独立覆盖文件。请启用此引用，或移除引用并保留独立覆盖文件，再重新预览。` }));
  throw new ApiError("VALIDATION_FAILED", "部分配置成员仅由未启用的条件分支引用，请核对覆盖文件后重新预览。", { diagnostics });
}

/** Merge missing entries around the leading explicit includes without moving or replacing user source. */
export function insertInitialSharedIncludes(input: DtsConfigSetInput, orderedNames: string[], missing: string[]) {
  const before = input.files.get(input.entryFile)!.content, masked = stripDtsComments(before);
  const header = /^\s*\/dts-v1\/\s*;(?:\s*\/plugin\/\s*;)?/u.exec(masked);
  if (!header) throw new ApiError("VALIDATION_FAILED", "请在项目根文件中显式引用共享入口，或将 /dts-v1/; 放在源码开头后重新预览。",
    { diagnostics: missing.map(name => ({ sourceName: input.entryFile, code: "shared-entry-include", severity: "error", message: `请引用共享入口 ${name}。` })) });
  const cppTargets = new Map<number, string>();
  if (requiresDtsPreprocessing(input.files, input.defines)) {
    try {
      for (const edge of inspectDtsCppIncludes(input)) if (edge.sourceName === input.entryFile) cppTargets.set(edge.line, edge.target);
    }
    catch (error) {
      if (!(error instanceof DtsPreprocessingError)) throw error;
      throw new ApiError("VALIDATION_FAILED", error.message, { diagnostics: [{ severity: "error", code: error.code, sourceName: error.fileName,
        line: input.files.get(error.fileName)?.content.slice(0, error.offset).split("\n").length, message: error.message }] });
    }
  }
  const rank = new Map(orderedNames.map((name, index) => [name, index]));
  const prefix: { end: number; rank: number }[] = [];
  const directive = /\s*(?:\/include\/\s*"([^"\r\n]+)"(?:[ \t]*;)?|#[ \t]*include[ \t]*(?:"([^"\r\n]+)"|<([^>\r\n]+)>)[ \t]*(?=\r?\n|$))/uy;
  let cursor = header[0].length;
  let line = header[0].split("\n").length;
  for (;;) {
    directive.lastIndex = cursor;
    const match = directive.exec(masked);
    if (!match) break;
    cursor = directive.lastIndex;
    const literal = match[1] ?? match[2] ?? match[3]!;
    if (cppTargets.size) line += match[0].split("\n").length - 1;
    const native = resolveIncludeTarget(input.entryFile, literal, input.includeSearchPaths, input.files);
    const target = cppTargets.get(line) ?? (native.ok ? native.fileName : literal);
    prefix.push({ end: cursor, rank: rank.get(target) ?? -1 });
  }
  const additions = new Map<number, string[]>();
  for (const name of missing) {
    const next = prefix.findIndex(item => item.rank > rank.get(name)!);
    const offset = next === 0 ? header[0].length : prefix[next < 0 ? prefix.length - 1 : next - 1]?.end ?? header[0].length;
    const lines = additions.get(offset) ?? [];
    lines.push(`/include/ ${JSON.stringify(posixPath.relative(posixPath.dirname(input.entryFile), name))}`);
    additions.set(offset, lines);
  }
  const spans: { start: number; end: number }[] = [];
  let after = "", consumed = 0;
  for (const [at, lines] of [...additions].sort(([left], [right]) => left - right)) {
    after += before.slice(consumed, at);
    const start = after.length;
    after += `\n${lines.join("\n")}\n`;
    spans.push({ start, end: after.length });
    consumed = at;
  }
  return { after: after + before.slice(consumed), spans };
}

export function retargetProjectIncludes(
  input: { entryFile: string; includeSearchPaths: string[]; overlayOrder: string[]; defines: Record<string, string>; files: Files; platformPackageMounts?: DtsConfigSetInput["platformPackageMounts"] },
  from: string, to: string, sharedNames: ReadonlySet<string>, nextMounts = input.platformPackageMounts
) {
  const rename = (name: string) => name === from ? to : name;
  const logical = (mounts: PlatformIncludeMounts | undefined, physical: string) => {
    if (!mounts || !("projectLayers" in mounts)) return physical;
    const owner = "sourceOwners" in mounts.packages ? mounts.packages.sourceOwners?.[physical] : undefined;
    return owner?.logicalPath ?? projectLogicalSourceName(mounts.projectLayers, physical);
  };
  const currentLogical = (name: string) => logical(input.platformPackageMounts, name);
  const nextLogical = (name: string) => logical(nextMounts, rename(name));
  const units = input.platformPackageMounts && "projectLayers" in input.platformPackageMounts
    ? [input.entryFile, ...input.overlayOrder].map((entry,index) => ({
      entryFile:entry, overlayOrder:[], before:mountsForEntry(input.platformPackageMounts,index>0), after:mountsForEntry(nextMounts,index>0),
    })) : [{entryFile:input.entryFile,overlayOrder:input.overlayOrder,before:input.platformPackageMounts,after:nextMounts}];
  const references: Reference[] = [];
  const affected = new Map<string, Array<{ start: number; end: number; text: string }>>();
  const files: Files = new Map([...input.files].map(([name, file]) => [rename(name), file]));
  const cpp = requiresConfigSetPreprocessing(input);
  const refusal = (reference: Reference, message: string): never => {
    throw new ApiError("CONFLICT", message, { diagnostics: [{ ...reference, severity: "error", code: "include-path-correction", message }] });
  };
  const rewrite = (reference: Reference, span?: { start: number; end: number }) => {
    if (!span || sharedNames.has(reference.sourceName)) {
      refusal(reference, "无法安全改写此 include。请先在其所有者的源码中修正引用，再重新预览。");
    }
    const edits = affected.get(reference.sourceName) ?? [];
    const { start, end } = span!;
    const relative = posixPath.relative(posixPath.dirname(nextLogical(reference.sourceName)), nextLogical(reference.target));
    const literal = JSON.stringify(input.platformPackageMounts && !relative.startsWith("../") ? `./${relative}` : relative);
    const splices = cpp ? input.files.get(reference.sourceName)!.content.slice(start, end).match(/\\\r?\n/gu) : null;
    const text = splices ? `"${splices.join("")}${literal.slice(1)}` : literal;
    const existing = edits.find(edit => edit.start === start && edit.end === end);
    if (existing?.text === text) return;
    if (existing) refusal(reference, "基础入口与产品入口需要不同的 include 更正，请分别修改其来源。");
    edits.push({start, end, text});
    affected.set(reference.sourceName, edits);
    references.push(reference);
  };
  const cppByUnit = units.map(unit => ({unit, edges:cpp ? inspectDtsCppIncludeArguments({...input, ...unit, platformPackageMounts:unit.before}) : []}));
  for (const {unit, edges:cppEdges} of cppByUnit) {
    if (cpp) {
      for (const { argumentSpan, ...edge } of cppEdges) {
        if (edge.target !== from && posixPath.dirname(nextLogical(edge.sourceName)) === posixPath.dirname(currentLogical(edge.sourceName))) continue;
        rewrite(edge, argumentSpan);
      }
    } else {
      const sources = new Set(unit.before ? [unit.entryFile, ...unit.overlayOrder] : input.files.keys());
      for (const sourceName of sources) {
        const file = input.files.get(sourceName);
        if (!file) continue;
        for (const { directive, argument, path } of nativeIncludeDirectives(file.content)) {
          const prior = resolveIncludeTarget(sourceName, path, input.includeSearchPaths, input.files, unit.before);
          const updated = resolveIncludeTarget(rename(sourceName), path, input.includeSearchPaths, files, unit.after);
          if (unit.before && prior.ok) sources.add(prior.fileName);
          const prefix = file.content.slice(0, directive.span.start);
          const location = { sourceName, target: prior.ok ? prior.fileName : path, line: prefix.split("\n").length, column: prefix.length - prefix.lastIndexOf("\n") };
          if (!prior.ok) refusal(location, "当前 include 无法解析，请修正引用后重新预览。");
          if (!updated.ok || updated.fileName !== rename(location.target)) rewrite(location, argument.span);
        }
      }
    }
  }
  for (const [name, edits] of affected) {
    const file = files.get(rename(name))!;
    let content = file.content;
    for (const edit of edits.sort((a, b) => b.start - a.start)) {
      content = content.slice(0, edit.start) + edit.text + content.slice(edit.end);
    }
    files.set(rename(name), { ...file, content });
  }
  if (cpp) for (const {unit, edges:cppEdges} of cppByUnit) {
    const next = inspectDtsCppIncludeArguments({ ...input, entryFile:rename(unit.entryFile), overlayOrder:unit.overlayOrder.map(rename), files, platformPackageMounts:unit.after });
    const byLocation = new Map(next.map(edge => [JSON.stringify([edge.sourceName, edge.line, edge.column]), edge.target]));
    for (const { argumentSpan: _span, ...edge } of cppEdges) {
      if (byLocation.get(JSON.stringify([rename(edge.sourceName), edge.line, edge.column])) !== rename(edge.target)) {
        refusal(edge, "新路径改变了 include 的解析目标，请选择其他路径。");
      }
    }
  }
  return { files, references };
}
