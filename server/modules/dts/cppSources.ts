import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { stripDtsComments } from "./preprocess";
import { includeMountsForDigest, mountsForEntry, resolveIncludeTarget } from "./includeTarget";
import { lexDts } from "./lexer";
import type { DtsConfigSetInput, DtsIncludeResolution } from "./configSetResolver";
import { DtsParseError, parseDts, parseDtsForDiagnostics } from "./parser";
import { parseDtsValue } from "./valueAst";
import { DtsIncbinError } from "../../../src/domain/dts/incbin";
import { dtsMaxExpandedUnitBytes, dtsSourceCapacity, dtsSourceCapacityProblem } from "../../../src/domain/dts/sourceCapacity";
import type { DtsDocument, DtsNodeCst, DtsPropertyCst } from "./types";
import { dtsDefinesSchema } from "../contracts/dtoSchemas/dtsPreprocessing";

const PREFIX = "__wiseeff_dts_hash_property__";
// Reserved in original sources and build definitions. Only the platform check stages these directives.
const TRACE_UNKNOWN = `${PREFIX}unknown_input`;
const TRACE_ISSUE = `#pragma ${PREFIX}input_issue`;
const hashPropertyPrefix = new RegExp(`^\\s*${PREFIX} `, "u");
const MAX_OUTPUT = dtsMaxExpandedUnitBytes;
const MAX_STATEMENTS = 100_000;
const sha = (value: string) => `sha256:${createHash("sha256").update(value).digest("hex")}`;
const CPP_OWNER_LABEL = "wiseeff.dts.cpp.owner";
const MAC_CPP_SCOPE_LABEL = "wiseeff.dts.cpp.macos-cleanup-scope";
const macCppScope = () => sha(JSON.stringify([hostname(), process.getuid?.(), fileURLToPath(import.meta.url)]));
// Match UTF-16 code units so masked astral characters retain their original CST offsets.
const blank = (text: string) => text.replace(/[^\r\n]+/g, run => " ".repeat(run.length));

/** CPP headers also have character literals; comment delimiters inside them are data. */
function stripCppComments(text: string, preserveUnterminated = false) {
  return text.replace(/"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\r\n]*/gu,
    token => token.startsWith('"') || token.startsWith("'") || (preserveUnterminated && token.startsWith("/*") && token.indexOf("*/", 2) < 0)
      ? token : blank(token));
}

/** Extra trace directives must not split a source comment. CPP joins spliced physical lines before removing comments. */
function platformTraceText(text: string) {
  if (!text.includes("\\\n")) return stripCppComments(text, true);
  const segments = text.split("\\\n");
  const clean = stripCppComments(segments.join(""), true);
  let offset = 0;
  return segments.map(segment => {
    const start = offset;
    offset += segment.length;
    return clean.slice(start, offset);
  }).join("\\\n");
}

/** A DTS property name is adjacent to the hash and is followed by '=' or ';'. */
function startsHashProperty(lines: readonly string[], index: number, header = false) {
  const line = lines[index]!;
  // Headers remain definition-only. Keep existing assignment shielding for frozen inputs.
  if (header) return /^\s*#[\w-]+\s*=/u.test(line);
  const name = /^\s*#[A-Za-z0-9_,.+#-]+/u.exec(line);
  if (!name) return false;
  let tail = line.slice(name[0].length).trimStart();
  // CPP directives such as a standalone #endif can precede the next DTS delimiter.
  const directive = /^#(?:if|ifdef|ifndef|elif|else|endif|define|undef|include|include_next|pragma|line|error|warning|embed|\d+)$/u.test(name[0].trimStart());
  if (directive) return tail.startsWith("=");
  while (!tail && ++index < lines.length) tail = lines[index]!.trimStart();
  return tail.startsWith("=") || tail.startsWith(";");
}

export type DtsPreprocessingFailureCode = "preprocess-input" | "preprocess-include-ambiguous" | "preprocess-limit" | "preprocess-origin" | "preprocess-failed" | "preprocess-unavailable" | "preprocess-stale" | "preprocess-busy" | "path-escape";
export type DtsLiteralInclude = { directive: "#include" | "/include/"; target: string; quoted: boolean; offset: number };
export class DtsPreprocessingError extends Error {
  missingInclude?: Omit<DtsIncludeResolution, "entryFile">;
  public readonly offset: number;
  public readonly hasSourceOffset: boolean;
  constructor(public readonly code: DtsPreprocessingFailureCode, message: string, public readonly fileName: string, offset?: number,
      public readonly unresolvedLiteral?: DtsLiteralInclude) {
    super(message); this.offset = offset ?? 0; this.hasSourceOffset = offset !== undefined;
  }
}
class CppCompilerFailure extends DtsPreprocessingError {
  constructor(entry: string, message: string, readonly stderr: string, readonly stdout: string) { super("preprocess-failed", message, entry); }
}
export type DtsPreprocessingReceipt = {
  schemaVersion: "dts-cpp/v1";
  image: string;
  platform: "linux/amd64";
  compilerVersion: "14.2.0";
  language: "c17";
  encoding: "UTF-8";
  locale: "C";
  defines?: Record<string, string>;
  inputDigest: string;
  outputDigest: string;
};
type Segment = { start: number; end: number; sourceName: string; sourceStart: number };
type IncludeEdge = { sourceName: string; target: string; line: number; column: number };
export type PreparedDtsDocument = { text: string; document: DtsDocument; originalDocument: DtsDocument;
  originForSpan: (span: { start: number; end: number }) => { sourceName: string; start: number; end: number } | null };
export type PreparedDtsSources = { includeResolutions?: DtsIncludeResolution[]; receipt: DtsPreprocessingReceipt; documents: Map<string, PreparedDtsDocument>;
  originalDocuments: Map<string, DtsDocument>; sourceFiles: string[]; declaredSourceFiles: string[] };

export function pinnedDtsPreprocessor() {
  const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
  return (JSON.parse(readFileSync(join(root, "tools/dts-toolchain/versions.json"), "utf8")) as {
    preprocessing: { image: string; version: "14.2.0"; platform: "linux/amd64" }
  }).preprocessing;
}

/** A missing sandbox is unavailable; request handling never pulls images or uses host CPP. */
export async function probeDtsPreprocessor(mode: "runtime" | "bootstrap" = "runtime") {
  const pin = pinnedDtsPreprocessor();
  if (!pin) return { available: false, version: null, reason: "Pinned preprocessing capability is unavailable.", diagnostic: "pin:missing" };
  const probe = await boundedDocker(["image", "inspect", pin.image, "--format", "{{.Os}}/{{.Architecture}}"], 5000, 8192);
  const limits = probe.status === 0 ? await boundedDocker(["info", "--format", "{{.MemoryLimit}} {{.SwapLimit}} {{.PidsLimit}}"], mode === "runtime" ? 5000 : 30000, 8192) : null;
  const available = probe.status === 0 && probe.stdout.trim() === pin.platform && limits?.status === 0 && limits.stdout.trim() === "true true true";
  const failure = (result: NonNullable<typeof limits>) => result.limitReason ?? (result.error ? "launch-error" : result.status !== 0 ? "exit-nonzero" : "unexpected-result");
  const diagnostic = available ? null : probe.status !== 0 || probe.stdout.trim() !== pin.platform
    ? `image-inspect:${failure(probe)}` : `docker-info:${failure(limits!)}`;
  return { available, version: pin.version,
    reason: available ? null : "受控预处理工具或内存隔离不可用；请联系管理员配置固定工具链，或继续编辑原始源码。", diagnostic };
}
function dockerEnvironment(): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH, HOME: process.env.HOME, LC_ALL: "C", LANG: "C" };
}

function boundedDocker(args: string[], timeoutMs: number, maxBytes: number): Promise<{
  stdout: string; stderr: string; status: number | null; error?: Error; limited: boolean; limitReason: "timeout" | "output-limit" | null; bytes: number;
}> {
  if (timeoutMs <= 0) return Promise.resolve({ stdout: "", stderr: "", status: null, limited: true, limitReason: "timeout", bytes: 0 });
  return new Promise(resolve => {
    const child = spawn("docker", args, { env: dockerEnvironment(), stdio: ["ignore", "pipe", "pipe"] });
    const stdout: Buffer[] = [], stderr: Buffer[] = [];
    let size = 0, limited = false, settled = false, limitReason: "timeout" | "output-limit" | null = null;
    const timer = setTimeout(() => { limited = true; limitReason = "timeout"; child.kill("SIGKILL"); }, timeoutMs);
    const finish = (status: number | null, error?: Error) => {
      if (settled) return; settled = true; clearTimeout(timer);
      resolve({ stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8"), status, error, limited, limitReason, bytes: size });
    };
    const consume = (target: Buffer[], chunk: Buffer) => {
      if (settled || limited) return;
      size += chunk.length;
      if (size > maxBytes) { limited = true; limitReason = "output-limit"; child.kill("SIGKILL"); return; }
      target.push(chunk);
    };
    child.stdout.on("data", (chunk: Buffer) => consume(stdout, chunk));
    child.stderr.on("data", (chunk: Buffer) => consume(stderr, chunk));
    child.on("error", error => finish(null, error));
    child.on("close", status => finish(status));
  });
}

type ReportCppDiagnostic = (error: DtsPreprocessingError) => void;

function throwDiagnostic(error: DtsPreprocessingError): never { throw error; }

export function checkedDtsDefines(value: unknown, entry: string, report: ReportCppDiagnostic = throwDiagnostic) {
  const defines = normalizeDtsDefines(value,entry);
  for (const [name, replacement] of Object.entries(defines)) {
    const tokens = stripCppComments(replacement).replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/gu, "");
    if (/\b__(?:DATE|TIME|TIMESTAMP|FILE|BASE_FILE|COUNTER|INCLUDE_LEVEL)__\b|\b__has_(?:include|embed|builtin|feature|extension|attribute)\b|\b_Pragma\b|##/u.test(tokens) || tokens.includes(PREFIX))
      report(new DtsPreprocessingError("preprocess-input", "构建宏 " + name + " 包含未冻结时间、环境探测或编译器指令；请修改构建设置。", entry));
  }
  return defines;
}

function checkedInputs(input: DtsConfigSetInput, report: ReportCppDiagnostic = throwDiagnostic, includesOnly = false) {
  const transformed = new Map<string, string>(), directiveLines = new Map<string, Set<number>>();
  const edges = new Map<string, string[]>();
  const includeGraph: Array<IncludeEdge & { argumentSpan: { start: number; end: number } }> = [];
  const platform = input.platformPackageMounts !== undefined;
  // Only an active compiler directive can report its frozen diagnostic.
  const deferred = new Map<string, DtsPreprocessingError>();
  const includeOccurrences = new Map<string, Omit<DtsIncludeResolution, "entryFile">>();
  let invalidFile: DtsPreprocessingError | undefined;
  let total = 0;
  for (const [name, file] of input.files) {
    const bytes = Buffer.byteLength(file.content);
    if (bytes > 2 * 1024 * 1024)
      throw new DtsPreprocessingError("preprocess-input", `${name}：预处理单个原始文件超过 2 MiB 上限。 请在原始源码中修正后重新预览。`, name);
    total += bytes;
  }
  const capacity = dtsSourceCapacityProblem("受控预处理输入", input.files.size, total);
  if (capacity) throw new DtsPreprocessingError("preprocess-limit", capacity, input.entryFile);
  const defines = checkedDtsDefines(input.defines ?? input.preprocessing?.defines,input.entryFile,report);
  let indexedSource = "", lineOffsets = [0];
  const lineOffset = (index: number) => {
    while (lineOffsets.length <= index) {
      const newline = indexedSource.indexOf("\n", lineOffsets.at(-1)!);
      if (newline === -1) return indexedSource.length;
      lineOffsets.push(newline + 1);
    }
    return lineOffsets[index]!;
  };
  const fail = (name: string, line: number | undefined, message: string, code: DtsPreprocessingFailureCode = "preprocess-input") => {
    const place = line === undefined ? name : `${name}:${line}`;
    const error = new DtsPreprocessingError(code, `${place}：${message} 请在原始源码中修正后重新预览。`, name,
      line === undefined ? undefined : lineOffset(line - 1));
    if (platform) invalidFile ??= error;
    else report(error);
  };
  const safePath = (name: string) => name !== "." && name === posix.normalize(name) && !name.startsWith("/") && name !== ".."
    && !name.startsWith("../") && !/[:\\\u0000-\u001f\u007f]/u.test(name);
  if (input.includeSearchPaths.some(root => root !== "." && !safePath(root))) throw new DtsPreprocessingError("path-escape", "预处理搜索目录必须在冻结清单内。", input.entryFile);
  const literalTarget = (name: string, line: number, literal: DtsLiteralInclude) => {
    const { target, quoted } = literal;
    if (target.startsWith("/") || /[:\\\u0000-\u001f\u007f]/u.test(target)) return fail(name, line, "include 不能读取绝对路径或宿主文件。");
    const roots = quoted ? [posix.dirname(name), ...input.includeSearchPaths, "."] : [...input.includeSearchPaths, "."];
    let found: string | undefined;
    for (const [index, root] of roots.entries()) {
      const candidate = posix.join(root, target);
      if (!safePath(candidate)) { if (!found) return fail(name, line, "include 搜索会先逃逸冻结清单。"); continue; }
      if (!input.files.has(candidate)) continue;
      if (quoted && index === 0) return candidate;
      if (found && found !== candidate) return fail(name, line, `依赖 ${target} 同时匹配多个搜索目录；请使用明确的相对路径或调整构建设置。`, "preprocess-include-ambiguous");
      found = candidate;
    }
    if (!found) report(new DtsPreprocessingError("preprocess-input",
      `${name}:${line}：缺少冻结依赖 ${target}。 请在原始源码中修正后重新预览。`, name, lineOffset(line - 1), literal));
    return found;
  };
  const sources = new Set(platform ? [input.entryFile, ...input.overlayOrder] : input.files.keys());
  for (const name of sources) {
    const file = input.files.get(name);
    if (!file) throw new DtsPreprocessingError("preprocess-input", `缺少冻结入口 ${name}。`, name);
    invalidFile = undefined;
    if (!safePath(name)) throw new DtsPreprocessingError("path-escape", "预处理文件必须使用清单内的相对路径。", name);
    if (Buffer.from(file.content).toString("utf8") !== file.content) fail(name, undefined, "源码不是完整 UTF-8 文本。");
    if (file.content.includes(PREFIX) || file.content.includes("??") || file.content.includes("%:") || file.content.includes("\0")) fail(name, undefined, "源码含不支持的预处理保留标记、替代指令字符或空字符。");
    const header = /\.(h|hpp)$/u.test(name);
    const normalized = file.content.replace(/\r\n/gu, "\n").replace(/^\uFEFF/u, " ");
    const traceText = includesOnly ? platformTraceText(normalized) : undefined;
    const clean = stripCppComments(traceText ?? normalized);
    // Spliced directives are checked as one logical line, including dead conditional branches.
    const lines = clean.split("\n");
    indexedSource = file.content;
    lineOffsets = [0];
    let rewrittenLines = traceText?.split("\n") ?? (file.content.startsWith("\uFEFF") ? file.content.replace(/^\uFEFF/u, " ").split("\n") : undefined);
    const editableLines = () => rewrittenLines ??= file.content.split("\n");
    const masked = new Set<number>(), dependencies: string[] = [];
    const includeTarget = (literal: DtsLiteralInclude, first: number, last: number) => {
      const { target, quoted } = literal;
      if (!platform) return literalTarget(name, first + 1, literal);
      const result = resolveIncludeTarget(name, target, input.includeSearchPaths, input.files, input.platformPackageMounts, quoted);
      const occurrence = {sourceName:name, line:first + 1, requestedPath:target, quoted,
        ...(result.ok ? {targetSourceName:result.fileName} : result.projectPath && {projectPath:result.projectPath})};
      if (input.onInclude) includeOccurrences.set(JSON.stringify([name, first + 1]), occurrence);
      const rewrite = editableLines();
      if (result.ok && !/["\\]/u.test(result.fileName)) {
        rewrite[first] = `#include "${posix.relative(posix.dirname(name), result.fileName)}"`;
        sources.add(result.fileName);
      } else {
        const code = !result.ok && result.code === "path-escape" ? "path-escape" : "preprocess-input";
        const failure = new DtsPreprocessingError(code,
          `${name}:${first + 1}：${!result.ok && result.projectPath
            ? `请在项目私有源码中补充 ${result.projectPath}。` : `include 无法在冻结的平台输入中定位 ${target}。`}`, name, lineOffset(first));
        if (code === "preprocess-input") failure.missingInclude = occurrence;
        deferred.set(JSON.stringify([name, first + 1]), failure);
        rewrite[first] = includesOnly
          ? `${TRACE_ISSUE}\n#define ${TRACE_UNKNOWN} 1\n#line ${first + 2}`
          : "#error WISEEFF_FROZEN_INPUT";
      }
      for (let index = first + 1; index <= last; index++) rewrite[index] = "";
      return result.ok ? result.fileName : undefined;
    };
    for (let index = 0; index < lines.length; index++) {
      const first = index;
      const logicalStarts = [0];
      let line = lines[index]!;
      while (line.endsWith("\\") && index + 1 < lines.length) {
        logicalStarts.push(line.length - 1);
        line = line.slice(0, -1) + lines[++index]!;
      }
      const tokens = line.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/gu, "");
      if (tokens.includes("##") || tokens.includes(PREFIX)) fail(name, first + 1, "当前冻结合约不支持 token-pasting 或预处理保留标记。");
      if (/\b__(?:DATE|TIME|TIMESTAMP|FILE|BASE_FILE|COUNTER|INCLUDE_LEVEL)__\b/u.test(tokens)) fail(name, first + 1, "时间、路径或环境宏未声明为冻结输入，不能发布。");
      if (/\b__has_(?:include|embed|builtin|feature|extension|attribute)\b/u.test(tokens)) fail(name, first + 1, "当前冻结合约不支持环境探测宏。");
      if (/\b_Pragma\b/u.test(tokens)) fail(name, first + 1, "当前冻结合约不支持计算生成的编译器指令。");
      const directive = /^\s*#\s*([A-Za-z_][A-Za-z_0-9]*|\d+)/u.exec(line);
      if (!directive || startsHashProperty(lines, first, header)) continue;
      for (let cursor = first; cursor <= index; cursor++) masked.add(cursor + 1);
      if (includesOnly) {
        // A missing header can affect every subsequent macro. Keep branches GCC already entered,
        // but do not evaluate any new conditional group or macro definition with guessed inputs.
        // Reset after the outer #endif as GCC ignores #line inside skipped groups.
        const kind = directive[1];
        if (kind === "if" || kind === "ifdef" || kind === "ifndef" || kind === "define" || kind === "undef") {
          const rewrite = editableLines();
          rewrite[first] = `#ifndef ${TRACE_UNKNOWN}\n#line ${first + 1}\n${rewrite[first]}`;
          if (kind === "define" || kind === "undef") rewrite[index] += `\n#endif\n#line ${index + 2}`;
        } else if (kind === "endif") editableLines()[index] += `\n#endif\n#line ${index + 2}`;
      }
      if (!["include", "define", "undef", "if", "ifdef", "ifndef", "elif", "else", "endif", "error", "warning"].includes(directive[1]!)) fail(name, first + 1, `不支持 #${directive[1]} 指令（包括源码位置重映射）。`);
      if (directive[1] === "include") {
        const include = /^\s*#\s*include\s*("([^"\n]+)"|<([^>\n]+)>)\s*$/du.exec(line);
        if (!include) { fail(name, first + 1, "include 必须是明确的清单内字面路径；不支持宏计算文件名。"); continue; }
        const target = include[2] ?? include[3]!;
        const physicalOffset = (logicalOffset: number) => {
          const segment = logicalStarts.findLastIndex(offset => offset <= logicalOffset);
          return lineOffset(first + segment) + logicalOffset - logicalStarts[segment]!;
        };
        const found = includeTarget({ directive: "#include", target, quoted: Boolean(include[2]), offset: physicalOffset(line.indexOf("#")) }, first, index);
        if (!found) continue;
        const [start, end] = include.indices![1]!;
        dependencies.push(found!);
        includeGraph.push({ sourceName: name, target: found!, line: first + 1, column: line.indexOf("#") + 1,
          argumentSpan: { start: physicalOffset(start), end: physicalOffset(end - 1) + 1 } });
      }
    }
    for (let index = 0; index < lines.length; index++) {
      if (masked.has(index + 1)) continue;
      const native = /^\s*\/include\/\s*("([^"\n]+)")\s*;?\s*$/du.exec(lines[index]!);
      if (native) {
        const target = native[2]!;
        const found = includeTarget({ directive: "/include/", target, quoted: true, offset: lineOffset(index) + lines[index]!.indexOf("/include/") }, index, index);
        if (!found) continue;
        dependencies.push(found!); masked.add(index + 1);
        const [start, end] = native.indices![1]!;
        const offset = lineOffset(index);
        includeGraph.push({ sourceName: name, target: found!, line: index + 1, column: lines[index]!.indexOf("/include/") + 1,
          argumentSpan: { start: offset + start, end: offset + end } });
        if (!platform) editableLines()[index] = `#include "${target}"`;
      } else if (lines[index]!.includes("/include/")) fail(name, index + 1, "启用 C 预处理时，原生 include 必须独占一行。");
      else if (startsHashProperty(lines, index, header)) {
        const hash = lines[index]!.indexOf("#");
        const original = editableLines(), sourceLine = original[index]!;
        original[index] = `${sourceLine.slice(0, hash)}${PREFIX} ${sourceLine.slice(hash)}`;
      }
    }
    if (invalidFile) {
      deferred.set(JSON.stringify([name, 1]), invalidFile);
      transformed.set(name, includesOnly ? `${TRACE_ISSUE}\n#define ${TRACE_UNKNOWN} 1\n` : "#error WISEEFF_FROZEN_INPUT\n");
    } else transformed.set(name, rewrittenLines?.join("\n") ?? file.content);
    directiveLines.set(name, masked); edges.set(name, dependencies);
  }
  const depths = new Map<string, number>();
  const visit = (name: string, stack: string[]): number => {
    if (stack.includes(name) || stack.length >= 16) { fail(name, undefined, "include 循环或嵌套超过 16 层。"); return 0; }
    const known = depths.get(name); if (known !== undefined) return known;
    let depth = 1;
    for (const target of edges.get(name) ?? []) depth = Math.max(depth, 1 + visit(target, [...stack, name]));
    if (depth > 16) fail(name, undefined, "include 嵌套超过 16 层。");
    depths.set(name, depth); return depth;
  };
  // The sandbox enforces include depth during actual platform compilation, including conditional guards.
  if (!platform) for (const name of input.files.keys()) visit(name, []);
  return { transformed, directiveLines, edges, includeGraph, defines, deferred, includeOccurrences };
}

export function normalizeDtsDefines(value: unknown, entryFile: string): Record<string, string> {
  const parsed = dtsDefinesSchema.safeParse(value ?? {});
  if (!parsed.success) throw new DtsPreprocessingError("preprocess-input", "构建宏必须是最多 32 个 NAME=value；名称不能覆盖保留宏，值不能含控制字符或超过 256 字符。", entryFile);
  return Object.fromEntries(Object.entries(parsed.data).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}

function hasCppDirective(name: string, content: string) {
  return !/\.(h|hpp)$/u.test(name) && content.includes("#") && stripCppComments(content).split("\n")
    .some((line, index, lines) => /^\s*#/u.test(line) && !startsHashProperty(lines, index));
}
export function requiresDtsPreprocessing(files: DtsConfigSetInput["files"], defines?: Readonly<Record<string, string>>) {
  return Boolean(defines && Object.keys(defines).length) || [...files].some(([name, file]) => hasCppDirective(name, file.content));
}

/** A header or another board in the same published library does not enable CPP in this build. */
export function requiresConfigSetPreprocessing(input: DtsConfigSetInput) {
  const defines = input.defines ?? input.preprocessing?.defines;
  if (!input.platformPackageMounts) return requiresDtsPreprocessing(input.files, defines);
  if (defines && Object.keys(defines).length) return true;
  return inputsByTranslationUnit(input).some(unit => hasReachableDirective(unit));
}

function inputsByTranslationUnit(input: DtsConfigSetInput): DtsConfigSetInput[] {
  if (!input.platformPackageMounts || !("projectLayers" in input.platformPackageMounts)) return [input];
  return [input.entryFile, ...input.overlayOrder].map(entry => ({ ...input, entryFile: entry, overlayOrder: [],
    platformPackageMounts: mountsForEntry(input.platformPackageMounts, entry !== input.entryFile) }));
}

function hasReachableDirective(input: DtsConfigSetInput) {
  const pending = new Set([input.entryFile, ...input.overlayOrder]);
  for (const name of pending) {
    const file = input.files.get(name);
    if (!file) continue;
    if (hasCppDirective(name, file.content)) return true;
    if (!file.content.includes("/include/")) continue;
    const tokens = lexDts(file.content, () => {});
    for (const [index, token] of tokens.entries()) {
      const argument = tokens[index + 1];
      if (token.kind !== "directive" || token.value !== "/include/" || argument?.kind !== "string") continue;
      const target = resolveIncludeTarget(name, argument.value.slice(1, -1), input.includeSearchPaths, input.files, input.platformPackageMounts);
      if (target.ok) pending.add(target.fileName);
    }
  }
  return false;
}

export function inspectDtsCppIncludeArguments(input: DtsConfigSetInput) { return inputsByTranslationUnit(input).flatMap(unit => checkedInputs(unit).includeGraph); }

export function inspectDtsCppIncludes(input: DtsConfigSetInput, onDiagnostic?: ReportCppDiagnostic): IncludeEdge[] {
  return inputsByTranslationUnit(input).flatMap(unit => checkedInputs(unit, onDiagnostic).includeGraph).map(({ argumentSpan: _span, ...edge }) => edge);
}

export function dtsPreprocessingInputDigest(input: DtsConfigSetInput) {
  const defines = normalizeDtsDefines(input.defines ?? input.preprocessing?.defines, input.entryFile);
  return sha(JSON.stringify({ entryFile: input.entryFile, overlayOrder: input.overlayOrder, includeSearchPaths: input.includeSearchPaths,
    ...(input.platformPackageMounts && {platformPackageMounts:includeMountsForDigest(input.platformPackageMounts)}),
    ...(Object.keys(defines).length ? { defines } : {}),
    files: [...input.files].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([name, file]) => [name, sha(file.content)]) }));
}

let nextMacRecovery = 0;
async function recoverMacCppContainers(image: string) {
  const now = Date.now();
  if (process.platform !== "darwin" || now < nextMacRecovery) return;
  nextMacRecovery = now + 30_000;
  const scope = macCppScope();
  const listed = await boundedDocker(["ps", "--all", "--no-trunc", "--filter", "status=exited",
    "--filter", `label=${MAC_CPP_SCOPE_LABEL}=${scope}`, "--filter", "status=created",
    "--format", `{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.Label "${CPP_OWNER_LABEL}"}}\t{{.Label "${MAC_CPP_SCOPE_LABEL}"}}`], 1000, 8192);
  if (listed.status !== 0 || listed.limited) return;
  const ownedStopped = listed.stdout.split("\n").flatMap(row => {
    const [id, name, candidateImage, owner, candidateScope] = row.split("\t");
    if (!id || !/^[a-f0-9]{64}$/u.test(id) || !/^wiseeff-cpp-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(name ?? "")
      || candidateImage !== image || candidateScope !== scope || !owner || !/^[1-9][0-9]*$/u.test(owner)) return [];
    try { process.kill(Number(owner), 0); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return [id]; }
    return [];
  });
  // Use immutable IDs without force, so a container restarted after listing is left alone.
  if (ownedStopped.length) await boundedDocker(["rm", ...ownedStopped], 2000, 8192);
}

/** Run only the pinned Linux image with a read-only, operation-owned manifest mount. */
async function runCpp(root: string, entry: string, roots: string[], defines: Record<string, string>, directivesOnly: boolean, deadline: number, traceIncludes = false): Promise<string> {
  const started = Date.now();
  if (deadline <= started) throw new DtsPreprocessingError("preprocess-limit", "完整工程预处理超过 30 秒上限。", entry);
  const clientDeadline = Math.min(deadline, started + 10_000);
  const pin = pinnedDtsPreprocessor(), name = `wiseeff-cpp-${randomUUID()}`;
  // Docker Desktop can stall starting an attached container; attach only to the compiler exec.
  const explicitCleanup = process.platform === "darwin";
  const containerArgs = ["--pull=never", "--name", name, "--label", `${CPP_OWNER_LABEL}=${process.pid}`, "--platform", pin.platform,
    "--network=none", "--read-only", "--log-driver=none", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=8", "--memory=512m", "--memory-swap=512m",
    `--user=${process.getuid?.() || 65534}:${process.getgid?.() || 65534}`, "--ulimit=cpu=5:5", "--ulimit=fsize=33554432:33554432", "--workdir=/source", "--env=LC_ALL=C", "--env=LANG=C",
    "--mount", `type=bind,source=${root},target=/source,readonly`];
  const compile = ["--signal=KILL", "5s", "/usr/local/bin/gcc", "-E", "-x", "c", "-std=c17", "-nostdinc", "-undef", "-Werror", "-D__DTS__=1", "-finput-charset=UTF-8", "-fexec-charset=UTF-8",
    ...Object.entries(defines).flatMap(([name, value]) => ["-D", `${name}=${value}`]),
    "-fmax-include-depth=16", "-ftrack-macro-expansion=0", ...roots.flatMap(path => ["-I", path]), "-I", ".",
    ...(directivesOnly ? ["-fdirectives-only"] : []), ...(traceIncludes ? ["-dI"] : []), `./${entry}`];
  let result, invokedCompiler = !explicitCleanup;
  if (explicitCleanup) {
    const launch = await boundedDocker(["run", "-d", "--label", `${MAC_CPP_SCOPE_LABEL}=${macCppScope()}`, ...containerArgs,
      "--entrypoint=/bin/sleep", pin.image, "10"], clientDeadline - Date.now(), MAX_OUTPUT);
    result = launch;
    if (!launch.error && !launch.limited && launch.status === 0) {
      invokedCompiler = true;
      result = await boundedDocker(["exec", name, "/usr/bin/timeout", ...compile], clientDeadline - Date.now(), MAX_OUTPUT - launch.bytes);
      result.stderr = launch.stderr + result.stderr;
    }
  } else {
    result = await boundedDocker(["run", "--rm", ...containerArgs, "--entrypoint=/usr/bin/timeout", pin.image, ...compile], clientDeadline - Date.now(), MAX_OUTPUT);
  }
  const failed = result.error || result.limited || result.status !== 0;
  let cleanupDiagnostic = "";
  if (explicitCleanup || failed) {
    // Killing a Docker client does not kill its container. Reap only this exact owned name.
    const cleanup = await boundedDocker(["rm", "--force", name], 3000, 8192);
    if (cleanup.error || cleanup.limited || (cleanup.status !== 0 && !cleanup.stderr.includes(`No such container: ${name}`))) {
      const reason = cleanup.error ? "无法启动 Docker 客户端" : cleanup.limited ? "Docker 客户端超时或超过输出限制" : `Docker 退出状态 ${cleanup.status}`;
      cleanupDiagnostic = `临时预处理容器清理失败（${reason}）。`;
    }
  }
  if (failed) {
    const limited = result.limited || [124, 137, 152].includes(result.status ?? 0)
      || /^gcc: fatal error: Killed signal terminated program cc1$/mu.test(result.stderr ?? "");
    const diagnostic = `${entry}：受控预处理失败或超过输出/时间/内存上限。${result.stderr.slice(0, 4096)}`;
    if (invokedCompiler && !limited && !cleanupDiagnostic && result.status === 1) throw new CppCompilerFailure(entry, diagnostic, result.stderr, result.stdout);
    throw new DtsPreprocessingError(limited ? "preprocess-limit" : "preprocess-failed",
      cleanupDiagnostic ? `${diagnostic}\n${cleanupDiagnostic}` : diagnostic, entry);
  }
  if (cleanupDiagnostic) throw new DtsPreprocessingError("preprocess-failed", `${entry}：${cleanupDiagnostic}`, entry);
  return result.stdout;
}

let activeOperation = false;
export function assertDtsPreprocessingAvailable(entryFile:string) {
  if (activeOperation) throw new DtsPreprocessingError("preprocess-busy", "当前有工程正在预处理；请保留输入并稍后重新预览。", entryFile);
}
type InspectPreparedEntry = (entry: string, document: PreparedDtsDocument) => void;

export async function prepareDtsSources(input: DtsConfigSetInput, onDiagnostic?: ReportCppDiagnostic, onDocument?: InspectPreparedEntry): Promise<PreparedDtsSources | null> {
  return runFrozenSources(input,onDiagnostic,onDocument,false);
}

/** Checking standalone includes only needs GCC's active directives, even for a partial platform. */
export async function inspectActivePlatformCppIncludes(input: DtsConfigSetInput, onDiagnostic: ReportCppDiagnostic) {
  await runFrozenSources(input,onDiagnostic,undefined,true);
}

async function runFrozenSources(input: DtsConfigSetInput, onDiagnostic: ReportCppDiagnostic | undefined, onDocument: InspectPreparedEntry | undefined, includesOnly: boolean) {
  if (!requiresConfigSetPreprocessing(input)) return null;
  assertDtsPreprocessingAvailable(input.entryFile);
  activeOperation = true;
  try { return await prepareOriginalSources(input, onDiagnostic, onDocument, includesOnly); }
  finally { activeOperation = false; }
}

async function prepareOriginalSources(input: DtsConfigSetInput, onDiagnostic: ReportCppDiagnostic | undefined, onDocument: InspectPreparedEntry | undefined, includesOnly: boolean): Promise<PreparedDtsSources | null> {
  const deadline = Date.now() + 30_000;
  let errors = 0;
  const report = (error: DtsPreprocessingError) => {
    if (!onDiagnostic) throw error;
    errors++;
    onDiagnostic(error);
  };
  const includeResolutions: DtsIncludeResolution[] = [];
  const units = inputsByTranslationUnit(input).map(unit => {
    const checked = checkedInputs(unit, report, includesOnly);
    const reached = new Set([unit.entryFile, ...unit.overlayOrder]);
    for (const name of reached) for (const child of checked.edges.get(name) ?? []) reached.add(child);
    return { ...checked, roots: [unit.entryFile, ...unit.overlayOrder], reached };
  });
  if (errors) return null;
  const { defines } = units[0]!;
  const declared = new Set(units.flatMap(unit => [...unit.reached]));
  let { directiveLines, includeOccurrences, deferred } = units[0]!;
  const probe = await probeDtsPreprocessor();
  if (!probe.available) throw new DtsPreprocessingError("preprocess-unavailable", probe.reason!, input.entryFile);
  const pin = pinnedDtsPreprocessor();
  await recoverMacCppContainers(pin.image);
  const root = mkdtempSync(join(tmpdir(), "wiseeff-cpp-"));
  const documents = new Map<string, PreparedDtsDocument>(), originalDocuments = new Map<string, DtsDocument>();
  const activeLines = new Map<string, Set<number>>(), sourceFiles = new Set<string>();
  const semanticProperties = new Map<string, DtsPropertyCst>();
  let statements = 0, totalOriginalBytes = 0, totalExpandedBytes = 0;
  const originError = (name: string, message: string, offset?: number) => new DtsPreprocessingError("preprocess-origin",
    `${name}：${message} 请编辑原始源码，或在项目中添加明确的本地覆盖。`, name, offset);
  const fail = (name: string, message: string): never => { throw originError(name, message); };
  const countStatement = (entry: string) => {
    if (++statements > MAX_STATEMENTS) throw new DtsPreprocessingError("preprocess-limit", `${entry}：展开声明超过 100000 项上限。`, entry);
  };
  const sourceLines = new Map<string, { lines: string[]; clean: string[]; starts: number[] }>();
  const linesFor = (name: string) => {
    const cached = sourceLines.get(name);
    if (cached) return cached;
    const content = input.files.get(name)!.content;
    const lines = content.split("\n");
    const clean = content.includes("/*") || content.includes("//") ? stripDtsComments(content).split("\n") : lines;
    let offset = 0;
    const starts = lines.map(line => { const start = offset; offset += line.length + 1; return start; });
    const located = { lines, clean, starts };
    sourceLines.set(name, located);
    return located;
  };
  function* outputLines(output: string, traceEntry?: string) {
    let sourceName = "", sourceLine = 0;
    for (const [index, line] of output.split("\n").entries()) {
      const marker = /^# (\d+) "([^"\\]+)"(?: [1-4])*$/u.exec(line);
      if (marker) {
        sourceName = posix.normalize(marker[2]!); sourceLine = Number(marker[1]);
        if (!sourceName.startsWith("<") && !input.files.has(sourceName)) fail(input.entryFile, "编译器返回清单外的源码位置。");
        if (input.files.has(sourceName)) sourceFiles.add(sourceName);
        continue;
      }
      if (!input.files.has(sourceName)) continue;
      const number = sourceLine++;
      if (includesOnly && traceEntry && line === TRACE_ISSUE) {
        const issue = deferred.get(JSON.stringify([sourceName, number]));
        if (!issue) throw originError(traceEntry, "编译器返回无法定位的预检诊断。");
        if (issue.missingInclude) input.onInclude?.({entryFile:traceEntry, ...issue.missingInclude});
        report(issue);
        continue;
      }
      if (traceEntry && /^#include\s/u.test(line)) {
        const occurrence = includeOccurrences.get(JSON.stringify([sourceName, number]));
        if (occurrence) {
          const edge = { entryFile: traceEntry, ...occurrence };
          includeResolutions.push(edge);
          input.onInclude?.(edge);
        }
        continue;
      }
      if (/^\s*#\s*(?:define|undef)\b/u.test(line) || directiveLines.get(sourceName)!.has(number)) continue;
      yield { index, sourceName, number, content: line.replace(hashPropertyPrefix, "") };
    }
  }
  const outputText = (output: string, original: boolean, entry: string, previousBytes: number) => {
    const segments: Segment[] = [];
    let text = "", bytes = 0;
    const append = (line: string) => {
      bytes += Buffer.byteLength(line) + 1;
      if (bytes > MAX_OUTPUT) throw new DtsPreprocessingError("preprocess-limit", `${entry}：单入口展开超过 ${MAX_OUTPUT / (1024 * 1024)} MiB。`, entry);
      if (previousBytes + bytes > dtsSourceCapacity.maxTotalBytes) throw new DtsPreprocessingError("preprocess-limit",
        `完整配置各入口累计展开超过 ${dtsSourceCapacity.maxTotalBytes / (1024 * 1024)} MiB。`, entry);
      text += line + "\n";
    };
    const clean = original ? stripDtsComments(output).split("\n") : [];
    for (const { index, sourceName, number, content } of outputLines(output, original && input.onInclude ? entry : undefined)) {
      if (!content.trim()) { append(""); continue; }
      const located = linesFor(sourceName);
      if (!original) {
        const sourceStart = located.starts[number - 1];
        if (sourceStart !== undefined) segments.push({ start:text.length, end:text.length + content.length, sourceName, sourceStart });
        append(content);
        continue;
      }
      const source = located.lines[number - 1];
      if (source === undefined) fail(sourceName, "展开位置超出原始成员。");
      const expected = located.clean[number - 1]!.replace(/^\uFEFF/u, " ").trim().replace(/\s+/gu, " ");
      const actual = clean[index]!.replace(hashPropertyPrefix, "").trim().replace(/\s+/gu, " ");
      if (expected !== actual) fail(sourceName, "活动源码与冻结原始行不一致，无法证明唯一写入位置。");
      if (/\.(h|hpp)$/u.test(sourceName) && actual) fail(sourceName, "头文件只能提供预处理定义；请将设备树声明保留在 .dtsi 原始成员中。");
      let active = activeLines.get(sourceName); if (!active) { active = new Set(); activeLines.set(sourceName, active); } active.add(number);
      const start = text.length;
      append(source!.replace(/^\uFEFF/u, " "));
      segments.push({ start, end: text.length - 1, sourceName, sourceStart: located.starts[number - 1]! });
    }
    const segmentAt = (offset: number) => {
      let low = 0, high = segments.length - 1;
      while (low <= high) {
        const middle = (low + high) >>> 1, segment = segments[middle]!;
        if (offset < segment.start) high = middle - 1;
        else if (offset > segment.end) low = middle + 1;
        else return segment;
      }
      return undefined;
    };
    const origin = (span: { start: number; end: number }) => {
      const first = segmentAt(span.start), last = segmentAt(span.end);
      return first && last && first.sourceName === last.sourceName ? { sourceName: first.sourceName,
        start: first.sourceStart + span.start - first.start, end: last.sourceStart + span.end - last.start } : null;
    };
    return { text, origin, segmentAt, bytes };
  };
  try {
    const prepareEntry = async (entry: string, workspace: string) => {
      const errorsAtStart = errors;
      const directives = await runCpp(workspace, entry, input.includeSearchPaths, defines, true, deadline, Boolean(input.onInclude));
      if (includesOnly) {
        for (const _line of outputLines(directives, entry)) { /* Consume only actual includes in this translation unit. */ }
        return;
      }
      const active = outputText(directives, true, entry, totalOriginalBytes);
      totalOriginalBytes += active.bytes;
      const expandedOutput = await runCpp(workspace, entry, input.includeSearchPaths, defines, false, deadline);
      const expanded = outputText(expandedOutput, false, entry, totalExpandedBytes);
      totalExpandedBytes += expanded.bytes;
      const rawErrors = new Map<string, number>();
      const parsePrepared = (source: typeof active, lineOnly = false): DtsDocument => {
        const syntaxError = (offset: number | undefined, message: string) => {
          const origin = offset === undefined ? undefined : source.segmentAt(offset);
          const detail = onDiagnostic ? message.replace(/ at (?:offset )?\d+$/u, "") : message;
          const key = JSON.stringify([origin?.sourceName, origin?.sourceStart, detail]);
          const occurrences = rawErrors.get(key) ?? 0;
          if (lineOnly && occurrences) { rawErrors.set(key, occurrences - 1); return; }
          if (!lineOnly) rawErrors.set(key, occurrences + 1);
          const hint = lineOnly && origin ? " 定位到宏展开所在原始行的行首。" : "";
          const name = origin?.sourceName ?? entry;
          const sourceOffset = origin && offset !== undefined ? origin.sourceStart + (lineOnly ? 0 : offset - origin.start) : undefined;
          report(originError(name, `预处理后仍有不支持的设备树语法：${detail}${hint}`, sourceOffset));
        };
        const text = source.text;
        if (onDiagnostic) return parseDtsForDiagnostics(text, syntaxError);
        try { return parseDts(text); }
        catch (error) {
          const message = error instanceof DtsParseError ? error.diagnostic : error instanceof Error ? error.message : "解析失败";
          syntaxError(error instanceof DtsParseError ? error.offset : undefined, message);
          throw error;
        }
      };
      const originalDocument = parsePrepared(active);
      const document = parsePrepared(expanded, true);
      if (errors !== errorsAtStart) return;
      const origins = new Map<string, { sourceName: string; start: number; end: number }>();
      const entryProperties = new Map<string, DtsPropertyCst>();
      const proofError = (message: string, offset?: number) => {
        const source = offset === undefined ? null : active.origin({ start:offset, end:offset });
        report(originError(source?.sourceName ?? entry, message, source?.start));
      };
      if (!document.topLevel.length) fail(entry, "预处理后没有设备树声明，不能将空图视为成功。");
      const compare = (raw: DtsNodeCst[], semantic: DtsNodeCst[]) => {
        if (raw.length !== semantic.length) return proofError("宏生成了节点声明，不能猜测其原始写入目标。");
        for (let index = 0; index < raw.length; index++) {
          const before = raw[index]!, after = semantic[index]!;
          const nodeOrigin = active.origin({ start: before.span.start, end: before.span.start });
          if (nodeOrigin) origins.set(JSON.stringify({ start: after.span.start, end: after.span.start }), nodeOrigin);
          countStatement(entry);
          if (before.name !== after.name || before.refTarget !== after.refTarget || before.unitAddress !== after.unitAddress || JSON.stringify(before.labels) !== JSON.stringify(after.labels)
            || before.children.length !== after.children.length) {
            proofError("宏改变了节点或属性声明，无法证明唯一原始来源。", before.span.start);
            continue;
          }
          for (let childIndex = 0; childIndex < before.children.length; childIndex++) {
            const original = before.children[childIndex]!, value = after.children[childIndex]!;
            countStatement(entry);
            if (original.kind !== value.kind || original.name !== value.name) {
              proofError("宏生成或改名了声明，不能猜测写入目标。", original.span.start);
              continue;
            }
            if (original.kind === "node" && value.kind === "node") { compare([original], [value]); continue; }
            const origin = active.origin(original.span);
            if (!origin) { proofError("属性跨越不同原始成员，无法证明唯一写入范围。", original.span.start); continue; }
            if (original.kind === "property") {
              const exact = input.files.get(origin.sourceName)!.content.slice(origin.start, origin.end);
              if (original.rawText ? exact !== original.rawText : stripDtsComments(exact).trim() !== original.name) {
                proofError("属性值跨越预处理指令或其他成员，不能猜测原始写入范围。", original.span.start);
                continue;
              }
            }
            origins.set(JSON.stringify(value.span), origin);
            origins.set(JSON.stringify({ start: value.span.start, end: value.span.start }), origin);
            if (value.kind === "property") {
              try { value.value = parseDtsValue(value.name, value.rawText).value; }
              catch (error) {
                proofError(error instanceof DtsIncbinError ? error.message : `属性 ${value.name} 的展开值不受支持。`, original.span.start);
                continue;
              }
              const key = JSON.stringify([origin.sourceName, origin.start, origin.end, value.name]);
              const previous = entryProperties.get(key) ?? semanticProperties.get(key);
              if (previous && JSON.stringify(previous.value) !== JSON.stringify(value.value)) {
                proofError(`属性 ${value.name} 在多个宏上下文中产生不同结果，来源不唯一。`, original.span.start);
                continue;
              }
              entryProperties.set(key, value);
            }
          }
        }
      };
      compare(originalDocument.topLevel, document.topLevel);
      if (errors !== errorsAtStart) return;
      for (const [key, value] of entryProperties) semanticProperties.set(key, value);
      const prepared: PreparedDtsDocument = { text: expanded.text, document, originalDocument, originForSpan: span => origins.get(JSON.stringify(span)) ?? null };
      documents.set(entry, prepared);
      onDocument?.(entry, prepared);
    };
    for (const [unitIndex, unit] of units.entries()) {
      const workspace = join(root, String(unitIndex));
      // The same package file may include the platform pin in config.dts and a private
      // pin in overlay.dts. Each entry receives only its own rewritten source view.
      for (const name of unit.reached) {
        const content = unit.transformed.get(name);
        if (content === undefined) continue;
        const path = join(workspace, name);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, content, { mode: 0o444 });
      }
      ({ directiveLines, includeOccurrences, deferred } = unit);
      for (const entry of unit.roots) {
        try { await prepareEntry(entry, workspace); }
        catch (error) {
          if ((onDiagnostic || input.platformPackageMounts) && error instanceof CppCompilerFailure) {
            // Even when an active #error aborts GCC, earlier directives in this unit still have evidence.
            if (includesOnly) for (const _line of outputLines(error.stdout, entry)) { /* Consume evidenced include sites. */ }
            const before = errors;
            for (const line of error.stderr.split("\n")) {
              const located = /^(.+?):(\d+):(?:\d+:)? (?:fatal )?error: (.+)$/u.exec(line);
              if (!located) continue;
              const name = posix.normalize(located[1]!);
              const frozen = unit.deferred.get(JSON.stringify([name, Number(located[2])]));
              if (frozen && located[3]!.includes("#error WISEEFF_FROZEN_INPUT")) {
                if (frozen.missingInclude) input.onInclude?.({entryFile:entry, ...frozen.missingInclude});
                report(frozen);
                continue;
              }
              const offset = input.files.has(name) ? linesFor(name).starts[Number(located[2]) - 1] : undefined;
              if (offset !== undefined) report(new DtsPreprocessingError("preprocess-failed",
                `${name}：受控预处理失败：${located[3]}（定位到原始行的行首）。`, name, offset));
            }
            if (errors > before) continue;
          }
          if (error instanceof DtsPreprocessingError && error.code === "preprocess-origin") report(error);
          else throw error;
        }
      }
    }
    if (errors || includesOnly) return null;
    for (const [name, file] of input.files) {
      if (/\.(h|hpp)$/u.test(name)) continue;
      const active = activeLines.get(name);
      if (!active) {
        originalDocuments.set(name, { source: blank(file.content), topLevel: [], directives: [] });
        continue;
      }
      const masked = linesFor(name).lines.map((line, index) => active.has(index + 1) ? line : blank(line)).join("\n");
      try {
        const originalDocument = parseDts(masked.replace(/^\uFEFF/u, " "));
        const enrich = (nodes: DtsNodeCst[]) => { for (const node of nodes) for (const child of node.children) {
          if (child.kind === "node") enrich([child]);
          else if (child.kind === "property") {
            const semantic = semanticProperties.get(JSON.stringify([name, child.span.start, child.span.end, child.name]));
            if (!semantic) fail(name, `属性 ${child.name} 缺少展开来源证明。`);
            child.value = semantic!.value; child.valueType = semantic!.valueType; child.normalizedValue = semantic!.normalizedValue;
          }
        } };
        enrich(originalDocument.topLevel); originalDocuments.set(name, originalDocument);
      }
      catch { report(originError(name, "原始成员不能作为完整语法声明定位；请保留节点和属性声明，宏仅用于值。")); }
    }
    if (errors) return null;
    const receipt: DtsPreprocessingReceipt = { schemaVersion: "dts-cpp/v1", image: pin.image, platform: pin.platform, compilerVersion: pin.version,
      language: "c17", encoding: "UTF-8", locale: "C", ...(Object.keys(defines).length ? { defines } : {}), inputDigest: dtsPreprocessingInputDigest(input),
      outputDigest: sha(JSON.stringify([...documents].map(([entry, document]) => [entry, document.text]))) };
    if (Date.now() > deadline) throw new DtsPreprocessingError("preprocess-limit", "完整工程预处理超过 30 秒上限。", input.entryFile);
    return { receipt, documents, originalDocuments, ...(input.onInclude && { includeResolutions }), sourceFiles: [...sourceFiles], declaredSourceFiles: [...(input.platformPackageMounts ? sourceFiles : declared)] };
  } finally { rmSync(root, { recursive: true, force: true }); }
}
