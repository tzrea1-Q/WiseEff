import posixPath from "node:path/posix";
import { ApiError } from "../../shared/http/errors";
import { lexDts, type DtsConfigSetInput } from "../dts";
import { resolveIncludeTarget } from "../dts/configSetResolver";
import { inspectDtsCppIncludeArguments, inspectDtsCppIncludes, requiresDtsPreprocessing } from "../dts/cppSources";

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

export function retargetProjectIncludes(
  input: { entryFile: string; includeSearchPaths: string[]; overlayOrder: string[]; defines: Record<string, string>; files: Files },
  from: string, to: string, sharedNames: ReadonlySet<string>
) {
  const rename = (name: string) => name === from ? to : name;
  const references: Reference[] = [];
  const affected = new Map<string, Array<{ start: number; end: number; text: string }>>();
  const files: Files = new Map([...input.files].map(([name, file]) => [rename(name), file]));
  const cpp = requiresDtsPreprocessing(input.files, input.defines);
  const refusal = (reference: Reference, message: string): never => {
    throw new ApiError("CONFLICT", message, { diagnostics: [{ ...reference, severity: "error", code: "include-path-correction", message }] });
  };
  const rewrite = (reference: Reference, span?: { start: number; end: number }) => {
    if (!span || sharedNames.has(reference.sourceName)) {
      refusal(reference, "无法安全改写此 include。请先在其所有者的源码中修正引用，再重新预览。");
    }
    const edits = affected.get(reference.sourceName) ?? [];
    const { start, end } = span!;
    const literal = JSON.stringify(posixPath.relative(posixPath.dirname(rename(reference.sourceName)), rename(reference.target)));
    const splices = cpp ? input.files.get(reference.sourceName)!.content.slice(start, end).match(/\\\r?\n/gu) : null;
    edits.push({ start, end, text: splices ? `"${splices.join("")}${literal.slice(1)}` : literal });
    affected.set(reference.sourceName, edits);
    references.push(reference);
  };
  const cppEdges = cpp ? inspectDtsCppIncludeArguments(input) : [];
  if (cpp) {
    for (const { argumentSpan, ...edge } of cppEdges) {
      if (edge.target !== from && posixPath.dirname(rename(edge.sourceName)) === posixPath.dirname(edge.sourceName)) continue;
      rewrite(edge, argumentSpan);
    }
  } else {
    for (const [sourceName, file] of input.files) {
      for (const { directive, argument, path } of nativeIncludeDirectives(file.content)) {
        const prior = resolveIncludeTarget(sourceName, path, input.includeSearchPaths, input.files);
        const updated = resolveIncludeTarget(rename(sourceName), path, input.includeSearchPaths, files);
        const prefix = file.content.slice(0, directive.span.start);
        const location = { sourceName, target: prior.ok ? prior.fileName : path, line: prefix.split("\n").length, column: prefix.length - prefix.lastIndexOf("\n") };
        if (!prior.ok) refusal(location, "当前 include 无法解析，请修正引用后重新预览。");
        if (!updated.ok || updated.fileName !== rename(location.target)) rewrite(location, argument.span);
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
  if (cpp) {
    const next = inspectDtsCppIncludes({ ...input, files, entryFile: rename(input.entryFile), overlayOrder: input.overlayOrder.map(rename) });
    const byLocation = new Map(next.map(edge => [JSON.stringify([edge.sourceName, edge.line, edge.column]), edge.target]));
    for (const { argumentSpan: _span, ...edge } of cppEdges) {
      if (byLocation.get(JSON.stringify([rename(edge.sourceName), edge.line, edge.column])) !== rename(edge.target)) {
        refusal(edge, "新路径改变了 include 的解析目标，请选择其他路径。");
      }
    }
  }
  return { files, references };
}
