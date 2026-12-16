import { isDeepStrictEqual } from "node:util";
import { mountsForEntry, resolveIncludeTarget, type PlatformIncludeMounts } from "./includeTarget";
export { resolveIncludeTarget } from "./includeTarget";

import { DtsParseError, parseDts, parseDtsForDiagnostics } from "./parser";
import { stripDtsComments } from "./preprocess";
import { lexDts } from "./lexer";
import { DtsPreprocessingError, dtsPreprocessingInputDigest, prepareDtsSources, requiresConfigSetPreprocessing, type PreparedDtsSources, type DtsPreprocessingReceipt, type DtsPreprocessingFailureCode } from "./cppSources";
import { dtsActualPathTarget,dtsReferencePath,DtsPathReferenceError,isDtsReferenceTarget } from "../../../src/domain/dts/reference";
import { dtsMaxExpandedUnitBytes, dtsSourceCapacity } from "../../../src/domain/dts/sourceCapacity";
import type { DtsDeleteNodeCst, DtsDeletePropertyCst, DtsNodeCst, DtsPropertyCst, DtsValue, DtsValueType } from "./types";

/**
 * Multi-file DTS config-set resolver. Locked in
 * `docs/exec-plans/active/2026-07-16-parameter-topology-schema-management.md` § Task 3.
 *
 * Resolves `/include/` (before overlays), then applies overlays in `overlayOrder` on top of the
 * expanded base, tracking an ordered per-property `sourceChain` of provenance so no source
 * occurrence is ever overwritten in place.
 */

export type DtsConfigSetFile = {
  fileVersionId: string;
  content: string;
};

export type DtsIncludeResolution = {entryFile: string; sourceName: string; line: number; requestedPath: string; targetSourceName?: string; quoted?: boolean; projectPath?: string};

export type DtsConfigSetInput = {
  entryFile: string;
  includeSearchPaths: string[];
  /** Platform library locations in increasing override priority. Absent on legacy configurations. */
  platformPackageMounts?: PlatformIncludeMounts;
  onInclude?: (edge: DtsIncludeResolution) => void;
  /** Expanded overlay roots, including native includes and active preprocessor branches. */
  onExplicitOverlay?: (fileName: string, roots: readonly DtsNodeCst[]) => void;
  /** Preview may recover syntax for diagnostics only. An invalid source set has no effective tree. */
  collectSourceDiagnostics?: boolean;
  defines?: Readonly<Record<string, string>>;
  overlayOrder: string[];
  files: ReadonlyMap<string, DtsConfigSetFile>;
  /** Strict, bounded provenance entry used for canonical source proofs. */
  requireExactOrigins?: boolean;
  preprocessing?: DtsPreprocessingReceipt | null;
  /** Server-owned result prepared asynchronously from these exact frozen inputs. */
  preparedSources?: PreparedDtsSources;
  /** Library inspection only: exact frozen external requirements, never project context. */
  libraryExternalReferences?: ReadonlySet<string>;
  /** Shared-source inspection cannot bind a reference to one of several candidate nodes. */
  libraryAmbiguousLabels?: ReadonlySet<string>;
};

export type DtsResolutionDiagnosticCode =
  | "include-missing"
  | "include-cycle"
  | "path-escape"
  | "target-unresolved"
  | "dangling-reference"
  | "label-duplicate"
  | "source-proof-limit" | "source-syntax" | DtsPreprocessingFailureCode;

export class SourceProofLimit extends Error {}

export type DtsResolutionDiagnostic = {
  code: DtsResolutionDiagnosticCode;
  severity: "error" | "warning";
  fileName: string;
  message: string;
  requestedPath?: string;
  offset?: number;
  line?: number;
};

class PreviewSourceDiagnostics {
  readonly items: DtsResolutionDiagnostic[] = [];
  hasUnparsedSource = false;
  private readonly seen = new Set<string>();
  private bytes = 0;

  add(issue: DtsResolutionDiagnostic) {
    const key = JSON.stringify(issue);
    if (this.seen.has(key)) return;
    this.bytes += Buffer.byteLength(key);
    if (this.bytes > 1024 * 1024) throw new SourceProofLimit("源码诊断达到 1 MiB，本次检查已停止。请先修正列出的问题后再预览。");
    this.seen.add(key);
    this.items.push(issue);
    if (issue.code === "source-syntax" || issue.code === "target-unresolved") this.hasUnparsedSource = true;
  }
}

export type DtsSourceEffect = "set" | "override" | "delete";

export interface DtsSourceChainEntry {
  fileName: string;
  nodeLocator: string;
  propertyName: string;
  effect: DtsSourceEffect;
  rawText: string;
  /** Original UTF-16 property span; null when expansion crosses source segments. */
  origin: { fileVersionId: string; start: number; end: number; mode?: "expanded-v1" } | null;
}

export type DtsNodeEffect = "create" | "delete";

export interface DtsNodeSourceChainEntry {
  fileName: string;
  nodeLocator: string;
  effect: DtsNodeEffect;
  /** Exact original delete directive, never a synthetic property occurrence. */
  origin?: DtsSourceChainEntry["origin"];
  deletedNodeLocator?: string;
}

export interface DtsEffectiveProperty {
  name: string;
  valueType: DtsValueType;
  value?: DtsValue;
  rawText: string;
  normalizedValue: string;
  /** `true` once removed by `/delete-property/`; the property stays addressable for provenance. */
  deleted: boolean;
  sourceChain: DtsSourceChainEntry[];
}

export interface DtsEffectiveNode {
  /** An unresolved external label is context, never an actual absolute node identity. */
  isLabelStub?: true;
  nodeLocator: string;
  name: string;
  unitAddress?: string;
  labels: string[];
  /** `true` once removed by `/delete-node/`; the node stays addressable for provenance. */
  deleted: boolean;
  properties: Map<string, DtsEffectiveProperty>;
  sourceChain: DtsNodeSourceChainEntry[];
}

export interface DtsEffectiveConfigSet {
  nodesByLocator: Map<string, DtsEffectiveNode>;
}

export interface DtsConfigSetResult {
  effective: DtsEffectiveConfigSet;
  diagnostics: DtsResolutionDiagnostic[];
  /** Actual files expanded from the real entry and ordered overlays. */
  sourceFiles: string[];
  preprocessing?: PreparedDtsSources;
}

interface MutableProperty {
  name: string;
  valueType: DtsValueType;
  value?: DtsValue;
  rawText: string;
  normalizedValue: string;
  deleted: boolean;
  sourceChain: DtsSourceChainEntry[];
}

interface MutableNode {
  /** Path without leading slash; `""` denotes the root. */
  locator: string;
  name: string;
  unitAddress?: string;
  labels: Set<string>;
  deleted: boolean;
  isLabelStub: boolean;
  properties: Map<string, MutableProperty>;
  sourceChain: DtsNodeSourceChainEntry[];
}

interface Segment {
  fileName: string;
  start: number;
  end: number;
  sourceStart: number;
}

interface Builder {
  text: string;
  unitBytes: number;
  segments: Segment[];
  sourceFiles: Set<string>;
  proofBudget?: { expandedBytes: number; entries: number; metadataBytes: number };
}

interface WalkContext {
  requireRealTargets: boolean;
  productOverlay: boolean;
  libraryExternalReferences?: ReadonlySet<string>;
  libraryAmbiguousLabels?: ReadonlySet<string>;
  fileForOffset: (offset: number) => string;
  originForSpan: (span: { start: number; end: number }) => DtsSourceChainEntry["origin"];
  visitEntry: () => void;
  retainMetadata: (...fields: string[]) => void;
  diagnostics: DtsResolutionDiagnostic[];
  byLocator: Map<string, MutableNode>;
  byLabel: Map<string, MutableNode>;
}

function displayLocator(locator: string): string {
  return locator === "" ? "/" : `/${locator}`;
}

function segmentFor(node: Pick<DtsNodeCst, "name" | "unitAddress" | "isOverlayRoot">): string {
  if (node.isOverlayRoot) return "";
  if (node.unitAddress !== undefined) return `${node.name}@${node.unitAddress}`;
  return node.name;
}

function joinLocator(parent: string, segment: string): string {
  if (!segment) return parent;
  if (!parent) return segment;
  return `${parent}/${segment}`;
}


function appendText(builder: Builder, text: string, fileName: string, sourceStart: number): void {
  if (text.length === 0) return;
  if (builder.proofBudget) {
    const bytes = Buffer.byteLength(text);
    builder.unitBytes += bytes;
    builder.proofBudget.expandedBytes += bytes;
    if (builder.unitBytes > dtsMaxExpandedUnitBytes)
      throw new SourceProofLimit(`单入口 include 展开超过 ${dtsMaxExpandedUnitBytes / (1024 * 1024)} MiB。`);
    if (builder.proofBudget.expandedBytes > dtsSourceCapacity.maxTotalBytes)
      throw new SourceProofLimit(`完整配置各入口累计展开超过 ${dtsSourceCapacity.maxTotalBytes / (1024 * 1024)} MiB。`);
  }
  const start = builder.text.length;
  builder.text += text;
  const end = builder.text.length;
  const last = builder.segments[builder.segments.length - 1];
  if (last && last.fileName === fileName && last.end === start && last.sourceStart + last.end - last.start === sourceStart) {
    last.end = end;
  } else {
    builder.segments.push({ fileName, start, end, sourceStart });
  }
}

/**
 * Textually expand `/include/ "path"` directives depth-first, appending each file's own text
 * (minus its include directives) into `builder` so the combined text can be parsed as one
 * document while still letting every offset be traced back to its origin file.
 *
 * Uses a fresh regex per call so recursive expansion cannot clobber `lastIndex` on a shared
 * global pattern (which would re-match the same include forever).
 */
function expandFile(
  fileName: string,
  stack: readonly string[],
  files: ReadonlyMap<string, DtsConfigSetFile>,
  includeSearchPaths: readonly string[],
  report: (issue: DtsResolutionDiagnostic) => void,
  builder: Builder,
  requireExactOrigins = false,
  reportLexError?: (fileName: string, offset: number, message: string) => void,
  platformPackageMounts?: PlatformIncludeMounts,
  onInclude?: DtsConfigSetInput["onInclude"],
): void {
  if (requireExactOrigins && stack.length >= 64) throw new SourceProofLimit(fileName + "：原生 include 嵌套超过 64 层。");
  if (stack.includes(fileName)) {
    report({
      code: "include-cycle",
      severity: "error",
      fileName,
      message: `Include cycle detected while expanding "${fileName}" (chain: ${[...stack, fileName].join(" -> ")})`,
    });
    return;
  }
  const file = files.get(fileName);
  if (file) builder.sourceFiles.add(fileName);
  if (!file) {
    report({
      code: "include-missing",
      severity: "error",
      fileName,
      message: `File "${fileName}" was not found in the config set manifest`,
    });
    return;
  }

  const nextStack = [...stack, fileName];
  // Expand against comment-stripped text so commented `/include/` lines are ignored.
  // `stripDtsComments` preserves length (comments → spaces), so spans stay aligned with
  // the original file while the combined document remains parseable.
  const cleaned = stripDtsComments(file.content);
  let cursor = 0;
  let tokens:ReturnType<typeof lexDts>;
  try {tokens=lexDts(cleaned, reportLexError && ((offset, message) => reportLexError(fileName, offset, message)));}catch(error){if(error instanceof DtsPathReferenceError)error.sourceName=fileName;throw error;}
  let line = 1, nextNewline = cleaned.indexOf("\n");
  for (let i=0;i<tokens.length;i++) {
    const token=tokens[i]!;
    if (token.kind!=="directive" || token.value!=="/include/" || tokens[i+1]?.kind!=="string") continue;
    const argument=tokens[i+1]!;
    const matchIndex = token.span.start;
    appendText(builder, cleaned.slice(cursor, matchIndex), fileName, cursor);
    const requestedPath = argument.value.slice(1,-1);
    const resolution = resolveIncludeTarget(fileName, requestedPath, includeSearchPaths, files, platformPackageMounts);
    if (onInclude) {
      while (nextNewline >= 0 && nextNewline < matchIndex) { line++; nextNewline = cleaned.indexOf("\n", nextNewline + 1); }
      onInclude({entryFile:stack[0] ?? fileName, sourceName:fileName, line, requestedPath,
        ...(resolution.ok ? {targetSourceName:resolution.fileName} : resolution.projectPath && {projectPath:resolution.projectPath})});
    }
    if (resolution.ok) {
      expandFile(resolution.fileName, nextStack, files, includeSearchPaths, report, builder, requireExactOrigins, reportLexError, platformPackageMounts, onInclude);
    } else {
      report({
        code: resolution.code,
        severity: "error",
        fileName,
        offset: matchIndex,
        requestedPath,
        ...(onInclude && {line}),
        message:
          resolution.code === "path-escape"
            ? `Include path "${requestedPath}" in "${fileName}" resolves outside the config set`
            : resolution.projectPath ? `当前引用要求项目提供 ${resolution.projectPath}，请在项目私有源码中补充该文件。`
            : `Include target "${requestedPath}" referenced from "${fileName}" was not found`,
      });
    }
    cursor = tokens[i+2]?.kind==="semi" ? tokens[i+2]!.span.end : argument.span.end;
  }
  appendText(builder, cleaned.slice(cursor), fileName, cursor);
}

/** Bounded native include expansion with original source spans, also usable by reusable libraries. */
export function expandDtsIncludes(input: Pick<DtsConfigSetInput,"entryFile"|"files"|"includeSearchPaths"|"platformPackageMounts"|"onInclude">,
  reportLexError?: (fileName: string, offset: number, message: string) => void) {
  const builder: Builder = {text:"",unitBytes:0,segments:[],sourceFiles:new Set(),proofBudget:{expandedBytes:0,entries:0,metadataBytes:0}};
  const diagnostics: DtsResolutionDiagnostic[] = [];
  expandFile(input.entryFile,[],input.files,input.includeSearchPaths,issue => diagnostics.push(issue),builder,true,reportLexError,input.platformPackageMounts,input.onInclude);
  return {text:builder.text,diagnostics,originAt(offset:number) {
    return originalSourcePosition(builder.segments, offset, input.entryFile);
  }};
}

function originalSourcePosition(segments: readonly Segment[], offset: number, fallbackFile: string) {
  let low = 0, high = segments.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (segments[mid]!.end <= offset) low = mid + 1;
    else high = mid;
  }
  const segment = segments[low] ?? segments.at(-1);
  return segment ? { fileName:segment.fileName, offset:segment.sourceStart + Math.max(0, offset - segment.start) }
    : { fileName:fallbackFile, offset:0 };
}

function resolveSegment(segments: readonly Segment[], offset: number): string {
  for (const seg of segments) {
    if (offset >= seg.start && offset < seg.end) return seg.fileName;
  }
  return segments.length > 0 ? segments[segments.length - 1].fileName : "";
}

function ensureNode(ctx: WalkContext, locator: string, name: string, unitAddress: string | undefined, fileName: string,isLabelStub=false): MutableNode {
  const existing = ctx.byLocator.get(locator);
  if (existing) {
    if (!isLabelStub) {
      existing.isLabelStub = false;
      if (existing.deleted) {
        existing.deleted = false;
        existing.properties.clear();
        existing.labels.clear();
        existing.sourceChain.push({ fileName, nodeLocator: displayLocator(locator), effect: "create" });
      }
    }
    return existing;
  }
  ctx.retainMetadata(locator, name, fileName);
  const node: MutableNode = {
    locator,
    name,
    unitAddress,
    labels: new Set(),
    deleted: false,
    isLabelStub,
    properties: new Map(),
    sourceChain: [{ fileName, nodeLocator: displayLocator(locator), effect: "create" }],
  };
  ctx.byLocator.set(locator, node);
  return node;
}

function registerLabel(ctx: WalkContext, label: string, node: MutableNode, fileName: string, declarationStart: number): void {
  if (ctx.libraryAmbiguousLabels?.has(label)) {
    node.labels.add(label);
    return;
  }
  const existing = ctx.byLabel.get(label);
  if (existing && existing !== node) {
    ctx.diagnostics.push({
      code: "label-duplicate",
      severity: "error",
      fileName,
      ...(ctx.requireRealTargets && { offset: ctx.originForSpan({start:declarationStart,end:declarationStart})?.start }),
      message: `Label "${label}" already resolves to node "${displayLocator(existing.locator)}"; ignoring duplicate binding to "${displayLocator(node.locator)}"`,
    });
    return;
  }
  node.labels.add(label);
  ctx.byLabel.set(label, node);
}

function overlaySyntaxDiagnostic(ctx: WalkContext, offset: number, message: string) {
  ctx.diagnostics.push({ code: "source-syntax", severity: "error", fileName: ctx.fileForOffset(offset),
    offset: ctx.originForSpan({ start: offset, end: offset })?.start, message });
}

const isOverlayPayload = (child: DtsNodeCst["children"][number]): child is DtsNodeCst =>
  child.kind === "node" && child.name === "__overlay__";

/** fdtoverlay applies the __overlay__ payload of each root child. Other root data remains DTBO metadata. */
function walkOverlayFragments(ctx: WalkContext, root: DtsNodeCst) {
  for (const fragment of root.children) {
    if (fragment.kind !== "node") continue;
    const payloads = fragment.children.filter(isOverlayPayload);
    if (!payloads.length) continue;
    const targets = fragment.children.filter((child): child is DtsPropertyCst => child.kind === "property"
      && (child.name === "target" || child.name === "target-path"));
    const target = targets[0], value = target?.value;
    let reference: string | undefined;
    if (target?.name === "target-path" && value?.kind === "strings" && value.values.length === 1) reference = `{${value.values[0]}}`;
    if (target?.name === "target" && value?.kind === "cells" && value.bits === 32 && value.groups.length === 1 && value.groups[0]?.length === 1) {
      const cell = value.groups[0][0];
      if (cell?.kind === "phandle") reference = cell.label;
    }
    if (payloads.length !== 1 || targets.length !== 1 || !reference || !isDtsReferenceTarget(reference)) {
      if (ctx.requireRealTargets) overlaySyntaxDiagnostic(ctx, fragment.span.start, "平台 overlay 片段需要唯一的 __overlay__ 与 target = <&label> 或 target-path 绝对路径。");
      continue;
    }
    if (!ctx.requireRealTargets) {
      // Standalone fragments can refer to an external base. Only a target
      // identified in this project establishes the subject owning its properties.
      const path = dtsReferencePath(reference);
      const node = path === null ? ctx.byLabel.get(reference) : dtsActualPathTarget(ctx.byLocator, path.slice(1));
      if (!node || node.deleted || node.isLabelStub) continue;
    }
    walkNode(ctx, { ...payloads[0]!, refTarget: reference }, "");
  }
}

function walkProperty(ctx: WalkContext, node: MutableNode, cst: DtsPropertyCst, fileName: string): void {
  ctx.visitEntry();
  const existing = node.properties.get(cst.name);
  const effect: DtsSourceEffect = existing && !existing.deleted ? "override" : "set";
  const entry: DtsSourceChainEntry = {
    fileName,
    nodeLocator: displayLocator(node.locator),
    propertyName: cst.name,
    effect,
    rawText: cst.rawText,
    origin: ctx.originForSpan(cst.span),
  };
  ctx.retainMetadata(entry.fileName, entry.nodeLocator, entry.propertyName, entry.origin?.fileVersionId ?? "");
  if (existing) {
    existing.valueType = cst.valueType;
    existing.value = cst.value;
    existing.rawText = cst.rawText;
    existing.normalizedValue = cst.normalizedValue;
    existing.deleted = false;
    existing.sourceChain.push(entry);
    return;
  }
  node.properties.set(cst.name, {
    name: cst.name,
    valueType: cst.valueType,
    value: cst.value,
    rawText: cst.rawText,
    normalizedValue: cst.normalizedValue,
    deleted: false,
    sourceChain: [entry],
  });
}

function walkDeleteProperty(ctx: WalkContext, node: MutableNode, cst: DtsDeletePropertyCst, fileName: string): void {
  ctx.visitEntry();
  const entry: DtsSourceChainEntry = {
    fileName,
    nodeLocator: displayLocator(node.locator),
    propertyName: cst.name,
    effect: "delete",
    rawText: "",
    origin: ctx.originForSpan(cst.span),
  };
  ctx.retainMetadata(entry.fileName, entry.nodeLocator, entry.propertyName, entry.origin?.fileVersionId ?? "");
  const existing = node.properties.get(cst.name);
  if (existing) {
    existing.deleted = true;
    existing.sourceChain.push(entry);
    return;
  }
  node.properties.set(cst.name, {
    name: cst.name,
    valueType: "empty",
    rawText: "",
    normalizedValue: "",
    deleted: true,
    sourceChain: [entry],
  });
}

function walkDeleteNode(ctx: WalkContext, parent: MutableNode, cst: DtsDeleteNodeCst, fileName: string): void {
  const segment = cst.unitAddress !== undefined ? `${cst.name}@${cst.unitAddress}` : cst.name;
  const locator = joinLocator(parent.locator, segment);
  const target = ctx.byLocator.get(locator);
  if (!target) {
    ctx.diagnostics.push({
      code: "target-unresolved",
      severity: "error",
      fileName,
      message: `/delete-node/ target "${segment}" under "${displayLocator(parent.locator)}" does not resolve to any node`,
    });
    return;
  }
  const deletedNodeLocator = displayLocator(target.locator);
  for (const node of ctx.byLocator.values()) {
    if (node.locator !== target.locator && !node.locator.startsWith(`${target.locator}/`)) continue;
    node.deleted = true;
    for (const label of node.labels) if (ctx.byLabel.get(label) === node) ctx.byLabel.delete(label);
    node.labels.clear();
    node.sourceChain.push({ fileName, nodeLocator: displayLocator(node.locator), effect: "delete",
      origin: ctx.originForSpan(cst.span), deletedNodeLocator });
  }
}

function walkNode(ctx: WalkContext, cst: DtsNodeCst, parentLocator: string): void {
  ctx.visitEntry();
  const fileName = ctx.fileForOffset(cst.span.start);
  let node: MutableNode;

  if (cst.refTarget) {
    const path=dtsReferencePath(cst.refTarget);
    const offset = ctx.originForSpan({ start: cst.span.start, end: cst.span.start })?.start;
    const target = path!==null?dtsActualPathTarget(ctx.byLocator,path.slice(1)):ctx.byLabel.get(cst.refTarget);
    if((!target || target.deleted) && (ctx.requireRealTargets || path!==null && !ctx.libraryExternalReferences?.has(`&${cst.refTarget}`))) {
      ctx.diagnostics.push({code:"target-unresolved",severity:"error",fileName,offset,
        message:`Overlay target "&${cst.refTarget}" is not defined in the uploaded file set`});
      return;
    }
    if (!target) {
      const ambiguous = ctx.libraryAmbiguousLabels?.has(cst.refTarget);
      // Self-anchoring overlay: the referenced label is not defined anywhere in the
      // uploaded file set. Dropping the fragment would silently lose its business
      // parameters, and failing the whole ingest would leave the project unusable.
      // Instead, synthesize a virtual anchor node keyed by the label so the fragment's
      // properties still surface and round-trip on writeback (which locates them from the
      // uploaded text alone). Full-tree linkage / phandle / L2 toolchain correctness stays
      // a separate, optional concern that a later context upload or export can satisfy.
      ctx.diagnostics.push({
        code: "dangling-reference",
        severity: "warning",
        fileName,
        offset,
        message: ambiguous
          ? `Overlay target "&${cst.refTarget}" has multiple declarations in the shared resource; the target remains unresolved`
          : `Overlay target "&${cst.refTarget}" is not defined in the uploaded file set; its properties are attached to a synthetic anchor node so parameters stay manageable (full-tree resolution unavailable until the definition is provided)`,
      });
      const anchor = ambiguous ? `&${cst.refTarget}` : cst.refTarget;
      node = ensureNode(ctx, anchor, cst.refTarget, undefined, fileName,true);
      if(path===null)registerLabel(ctx, cst.refTarget, node, fileName, cst.span.start);
    } else {
      node = target;
    }
  } else {
    const locator = joinLocator(parentLocator, segmentFor(cst));
    node = ensureNode(ctx, locator, cst.isOverlayRoot ? "/" : cst.name, cst.unitAddress, fileName);
    for (const label of cst.labels) {
      registerLabel(ctx, label, node, fileName, cst.span.start);
    }
  }

  for (const child of cst.children) {
    const childFileName = ctx.fileForOffset(child.span.start);
    if (ctx.productOverlay && (child.kind === "delete-property" || child.kind === "delete-node")) {
      overlaySyntaxDiagnostic(ctx, child.span.start, "无法将 DTBO 源码中的删除指令证明为对平台基础树的更改。");
      continue;
    }
    if (child.kind === "property") {
      walkProperty(ctx, node, child, childFileName);
    } else if (child.kind === "node") {
      walkNode(ctx, child, node.locator);
    } else if (child.kind === "delete-property") {
      walkDeleteProperty(ctx, node, child, childFileName);
    } else if (child.kind === "delete-node") {
      ctx.visitEntry();
      walkDeleteNode(ctx, node, child, childFileName);
    }
  }
}

function ingestDocument(
  fileName: string,
  input: DtsConfigSetInput,
  diagnostics: DtsResolutionDiagnostic[],
  byLocator: Map<string, MutableNode>,
  byLabel: Map<string, MutableNode>,
  sourceFiles: Set<string>,
  proofBudget?: Builder["proofBudget"],
  preprocessing?: PreparedDtsSources,
  sourceDiagnostics?: PreviewSourceDiagnostics,
): void {
  const builder: Builder = { text: "", unitBytes: 0, segments: [], sourceFiles, proofBudget };
  const reportSource = (issue: DtsResolutionDiagnostic) => sourceDiagnostics ? sourceDiagnostics.add(issue) : diagnostics.push(issue);

  let topLevel: DtsNodeCst[];
  try {
    if (preprocessing) {
      topLevel = preprocessing.documents.get(fileName)!.document.topLevel;
      for (const source of preprocessing.sourceFiles) sourceFiles.add(source);
    } else {
      const reportSyntax = sourceDiagnostics && ((source: string, offset: number, message: string) =>
        sourceDiagnostics.add({ code:"source-syntax", severity:"error", fileName:source, offset, message:message.replace(/ at offset \d+$/u, "") }));
      expandFile(fileName, [], input.files, input.includeSearchPaths, reportSource, builder, input.requireExactOrigins, reportSyntax, mountsForEntry(input.platformPackageMounts, fileName !== input.entryFile), input.onInclude);
      topLevel = reportSyntax ? parseDtsForDiagnostics(builder.text, (offset, message) => {
        const origin = originalSourcePosition(builder.segments, offset, fileName);
        reportSyntax(origin.fileName, origin.offset, message);
      }).topLevel : parseDts(builder.text).topLevel;
    }
    // An unavailable include still permits checking the statements that parsed. A
    // recovered syntax tree cannot establish nodes or support checks on later overlays.
    if (sourceDiagnostics?.hasUnparsedSource) return;
  } catch (error) {
    if (error instanceof SourceProofLimit) throw error;
    if(error instanceof DtsPathReferenceError)reportSource({code:"target-unresolved",severity:"error",fileName:error.sourceName??fileName,offset:error.offset,message:error.message});
    else if ((input.platformPackageMounts || input.requireExactOrigins) && error instanceof DtsParseError) {
      reportSource({code:"source-syntax", severity:"error", ...originalSourcePosition(builder.segments, error.offset, fileName), message:error.diagnostic});
    } else reportSource({ code: "source-syntax", severity: "error", fileName,
      message: error instanceof Error ? error.message : "设备树源码语法不受支持，请在原始源码中修正。" });
    return;
  }

  const ctx: WalkContext = {
    requireRealTargets: input.platformPackageMounts !== undefined,
    productOverlay: input.platformPackageMounts !== undefined && fileName !== input.entryFile,
    libraryExternalReferences:input.platformPackageMounts ? undefined : input.libraryExternalReferences,
    libraryAmbiguousLabels:input.platformPackageMounts ? undefined : input.libraryAmbiguousLabels,
    fileForOffset: (offset) => preprocessing
      ? preprocessing.documents.get(fileName)!.originForSpan({ start: offset, end: offset })?.sourceName ?? fileName
      : resolveSegment(builder.segments, offset),
    visitEntry: () => { if (proofBudget && ++proofBudget.entries > 100_000) throw new SourceProofLimit(); },
    retainMetadata: (...fields) => {
      if (!proofBudget) return;
      proofBudget.metadataBytes += fields.reduce((size, field) => size + Buffer.byteLength(field), 24);
      if (proofBudget.metadataBytes > 8 * 1024 * 1024) throw new SourceProofLimit();
    },
    originForSpan: (span) => {
      if (preprocessing) {
        const origin = preprocessing.documents.get(fileName)!.originForSpan(span);
        const file = origin && input.files.get(origin.sourceName);
        return origin && file ? { fileVersionId: file.fileVersionId, start: origin.start, end: origin.end, mode: "expanded-v1" } : null;
      }
      const segment = builder.segments.find((entry) => span.start >= entry.start && span.start < entry.end && span.end <= entry.end);
      const file = segment && input.files.get(segment.fileName);
      return segment && file ? {
        fileVersionId: file.fileVersionId,
        start: segment.sourceStart + span.start - segment.start,
        end: segment.sourceStart + span.end - segment.start,
      } : null;
    },
    diagnostics,
    byLocator,
    byLabel,
  };
  const explicitFragments = fileName !== input.entryFile && topLevel.some(root => root.isOverlayRoot &&
    root.children.some(fragment => fragment.kind === "node" && fragment.children.some(isOverlayPayload)));
  if (explicitFragments) input.onExplicitOverlay?.(fileName, topLevel);
  for (const node of topLevel) {
    if ((ctx.productOverlay || explicitFragments) && node.isOverlayRoot) walkOverlayFragments(ctx, node);
    else walkNode(ctx, node, "");
  }
}

function finalize(byLocator: Map<string, MutableNode>): Map<string, DtsEffectiveNode> {
  const out = new Map<string, DtsEffectiveNode>();
  for (const node of byLocator.values()) {
    const properties = new Map<string, DtsEffectiveProperty>();
    for (const [name, prop] of node.properties) {
      properties.set(name, { ...prop, sourceChain: [...prop.sourceChain] });
    }
    out.set(displayLocator(node.locator), {
      ...(node.isLabelStub ? { isLabelStub: true as const } : {}),
      nodeLocator: displayLocator(node.locator),
      name: node.name,
      unitAddress: node.unitAddress,
      labels: [...node.labels],
      deleted: node.deleted,
      properties,
      sourceChain: [...node.sourceChain],
    });
  }
  return out;
}

function invalidSourceSet(diagnostics: DtsResolutionDiagnostic[]): DtsConfigSetResult {
  return { effective: { nodesByLocator: new Map() }, sourceFiles: [], diagnostics };
}

/**
 * Resolve a complete DTS config set: expand includes for the base and every overlay, then apply
 * overlays in `overlayOrder` on top of the expanded base, recording per-property provenance.
 * Never throws; unresolvable includes/targets/labels become diagnostics and the rest of the set
 * still resolves as far as possible.
 */
export function resolveDtsConfigSet(input: DtsConfigSetInput): DtsConfigSetResult {
  const diagnostics: DtsResolutionDiagnostic[] = [];
  const sourceDiagnostics = input.collectSourceDiagnostics ? new PreviewSourceDiagnostics() : undefined;
  const byLocator = new Map<string, MutableNode>();
  const byLabel = new Map<string, MutableNode>();
  const sourceFiles = new Set<string>();
  const proofBudget = input.requireExactOrigins ? { expandedBytes: 0, entries: 0, metadataBytes: 0 } : undefined;

  if (!input.files.has(input.entryFile)) {
    diagnostics.push({
      code: "include-missing",
      severity: "error",
      fileName: input.entryFile,
      message: `Entry file "${input.entryFile}" was not found in the config set manifest`,
    });
    return { effective: { nodesByLocator: finalize(byLocator) }, diagnostics, sourceFiles: [] };
  }

  try {
    const preprocessing = input.preparedSources;
    if (!preprocessing && requiresConfigSetPreprocessing(input)) throw new DtsPreprocessingError("preprocess-unavailable", "原始工程需要通过受控异步预处理入口解析。", input.entryFile);
    if (preprocessing && preprocessing.receipt.inputDigest !== dtsPreprocessingInputDigest(input)) throw new DtsPreprocessingError("preprocess-stale", "预处理证明不属于当前冻结输入，请重新预览。", input.entryFile);
    if (input.preprocessing && !isDeepStrictEqual(input.preprocessing, preprocessing?.receipt)) {
      throw new DtsPreprocessingError("preprocess-stale", "冻结的预处理输入或工具身份已经变化，请重新预览。", input.entryFile);
    }
    ingestDocument(input.entryFile, input, diagnostics, byLocator, byLabel, sourceFiles, proofBudget, preprocessing, sourceDiagnostics);

    for (const overlayFile of input.overlayOrder) {
      if (!input.files.has(overlayFile)) {
        const missing: DtsResolutionDiagnostic = {
          code: "include-missing",
          severity: "error",
          fileName: overlayFile,
          message: `Overlay file "${overlayFile}" was not found in the config set manifest`,
        };
        if (sourceDiagnostics) sourceDiagnostics.add(missing);
        else diagnostics.push(missing);
        continue;
      }
      ingestDocument(overlayFile, input, diagnostics, byLocator, byLabel, sourceFiles, proofBudget, preprocessing, sourceDiagnostics);
    }

    if (sourceDiagnostics?.hasUnparsedSource) return invalidSourceSet([...sourceDiagnostics.items, ...diagnostics]);
    for(const node of byLocator.values())for(const property of node.properties.values()) {
      if(node.deleted || property.deleted)continue;
      const tokens = lexDts(property.rawText);
      for (const [index, token] of tokens.entries()) {
        const name = token.kind === "path-ref" ? token.value : input.platformPackageMounts && token.kind === "amp"
          && tokens[index + 1]?.kind === "ident" ? tokens[index + 1]!.value : undefined;
        if (!name) continue;
        const path = dtsReferencePath(name), target = path === null ? byLabel.get(name) : dtsActualPathTarget(byLocator, path.slice(1));
        if (target && !target.deleted || !input.platformPackageMounts && input.libraryExternalReferences?.has(`&${name}`)) continue;
        const source = property.sourceChain.at(-1)!;
        diagnostics.push({ code:"target-unresolved", severity:"error", fileName:source.fileName,
          ...(source.origin && { offset: source.origin.mode === "expanded-v1" ? source.origin.start : source.origin.start + token.span.start }),
          message:`Property reference "&${name}" is not defined in the uploaded file set` });
      }
    }
    if (sourceDiagnostics?.items.length) return invalidSourceSet([...sourceDiagnostics.items, ...diagnostics]);
    return { effective: { nodesByLocator: finalize(byLocator) }, diagnostics, sourceFiles: [...sourceFiles], ...(preprocessing ? { preprocessing } : {}) };
  } catch (error) {
    if (error instanceof DtsPreprocessingError) return { effective: { nodesByLocator: new Map() }, sourceFiles: [], diagnostics: [{
      code: error.code, severity: "error", fileName: error.fileName, offset: error.offset, message: error.message,
    }] };
    if (!(error instanceof SourceProofLimit)) throw error;
    return invalidSourceSet([...(sourceDiagnostics?.items ?? []), {
      code: "source-proof-limit",severity: "error",fileName: input.entryFile,message: error.message || "Exact source proof exceeds its bounded capacity.",
    }]);
  }
}

/** The API source owner awaits native work; the existing pure resolver stays synchronous. */
export async function resolveDtsConfigSetAsync(input: DtsConfigSetInput): Promise<DtsConfigSetResult> {
  const sourceDiagnostics = input.collectSourceDiagnostics ? new PreviewSourceDiagnostics() : undefined;
  try {
    const supplied = input.onInclude && !input.preparedSources?.includeResolutions ? undefined : input.preparedSources;
    const preparedSources = supplied ?? await prepareDtsSources(input, sourceDiagnostics && (error => sourceDiagnostics.add({
      code:error.code, severity:"error", fileName:error.fileName, ...(error.hasSourceOffset && {offset:error.offset}), message:error.message,
    }))) ?? undefined;
    if (sourceDiagnostics?.items.length) return invalidSourceSet(sourceDiagnostics.items);
    if (supplied && input.onInclude) for (const edge of supplied.includeResolutions!) input.onInclude(edge);
    return resolveDtsConfigSet({ ...input, preparedSources });
  } catch (error) {
    if (sourceDiagnostics && error instanceof SourceProofLimit) return invalidSourceSet([...sourceDiagnostics.items, {
      code:"source-proof-limit", severity:"error", fileName:input.entryFile, message:error.message,
    }]);
    if (!(error instanceof DtsPreprocessingError)) throw error;
    return invalidSourceSet([...(sourceDiagnostics?.items ?? []), { code: error.code, severity: "error",
      fileName: error.fileName, ...((!sourceDiagnostics || error.hasSourceOffset) && {offset:error.offset}), message: error.message }]);
  }
}
