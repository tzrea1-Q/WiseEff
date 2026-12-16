import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseDts, resolveDts, type ResolvedNode } from "../dts";
import { nativeDtcInputs } from "../parameter-files/nativeDtcInputs";
import {
  createDtsToolchainRunner,
  probeDtsToolchain,
  resolveDtsToolchainCommands,
  runDtsToolchainCommand,
  stageTimeouts,
  type PlatformDtsCompilation,
  type ReloadCompilationScope
} from "../parameter-files/dtsToolchain";
import type { DebugOverlayTarget } from "./debugOverlay";
import { canonicalizeMixedAsDtbCells, canonicalizeReloadValue, decimalCellText } from "./valueShape";

export type PreflightStepName = "compile-base" | "compile-overlay" | "dry-run-merge" | "assert-effect";

export type PreflightFailureCode =
  | "toolchain-unavailable"
  | "base-compile-failed"
  | "overlay-compile-failed"
  | "target-node-missing"
  | "overlay-not-applicable"
  | "property-absent-in-base"
  | "property-value-mismatch";

export interface PreflightDiagnostic {
  severity?: "warning" | "error";
  stage: PreflightStepName;
  code: PreflightFailureCode;
  message: string;
  nodePath?: string;
  propertyName?: string;
}

export interface PreflightStep {
  step: PreflightStepName;
  outcome: "passed" | "failed" | "skipped";
}

export interface PreflightObservedValue {
  nodePath: string;
  propertyName: string;
  /** Value in the compiled base device tree, normalised to decimal cells. */
  before: string | null;
  /** Value after the overlay was dry-run merged, normalised to decimal cells. */
  after: string;
}

export interface PreflightResult {
  ok: boolean;
  steps: PreflightStep[];
  diagnostics: PreflightDiagnostic[];
  /** Compiled overlay blob, present only when every step passed. */
  overlayBlob?: Buffer;
  observedValues: PreflightObservedValue[];
  toolVersions: { dtc: string | null; fdtoverlay: string | null };
}

export type ReloadBaseInput =
  | { baseSource: string; platformConfig?: never }
  | { platformConfig: PlatformDtsCompilation; reloadScope?: ReloadCompilationScope; baseSource?: never };
export type PreflightInput = ReloadBaseInput & {
  overlaySource: string;
  targets: readonly DebugOverlayTarget[];
  timeoutMs?: number;
};

/**
 * `fdtoverlay` appends this hint to unrelated failures, so it is never the cause of one.
 * Keeping it in a diagnostic would send engineers chasing a symbol table they do not need.
 */
const SYMBOLS_HINT = /^.*__symbols__.*$\n?/gm;

/**
 * Compile the debug overlay, dry-run merge it onto the project's base device tree, then decompile
 * the result and assert the overlay actually changed the properties it claimed to change.
 *
 * The final assertion is not redundant: `fdtoverlay` accepts a misspelled property name and
 * silently creates a new one, so a clean exit code alone does not mean the overlay does anything.
 * A run only produces a downloadable artifact when every step passes.
 */
export async function runDebugOverlayPreflight(input: PreflightInput): Promise<PreflightResult> {
  const limits = stageTimeouts(input.timeoutMs);
  const commands = resolveDtsToolchainCommands();
  // The platform compiler always probes and checks its pins, even on cache hits.
  const compiled = input.platformConfig
    ? await createDtsToolchainRunner().compileEffectiveDtb(input.platformConfig, input.timeoutMs, input.reloadScope)
    : undefined;
  const probe = compiled ? undefined : await probeDtsToolchain(undefined, { includeSchema: false });
  const versions = compiled?.compiler;
  const toolVersions = { dtc: versions?.dtc ?? probe?.dtc.version ?? null,
    fdtoverlay: versions?.fdtoverlay ?? probe?.fdtoverlay.version ?? null };

  if (probe && (probe.dtc.path === null || probe.fdtoverlay.path === null)) {
    return {
      ok: false,
      steps: [
        { step: "compile-base", outcome: "skipped" },
        { step: "compile-overlay", outcome: "skipped" },
        { step: "dry-run-merge", outcome: "skipped" },
        { step: "assert-effect", outcome: "skipped" }
      ],
      diagnostics: [
        {
          stage: "compile-base",
          code: "toolchain-unavailable",
          message:
            "The device-tree toolchain is unavailable. Bootstrap it with `npm run dts:toolchain:bootstrap`."
        }
      ],
      observedValues: [],
      toolVersions
    };
  }

  const workDir = await mkdtemp(join(tmpdir(), "wiseeff-reload-preflight-"));
  const steps: PreflightStep[] = [];
  const diagnostics: PreflightDiagnostic[] = [];

  const fail = (
    step: PreflightStepName,
    diagnostic: PreflightDiagnostic | PreflightDiagnostic[]
  ): PreflightResult => {
    steps.push({ step, outcome: "failed" });
    diagnostics.push(...(Array.isArray(diagnostic) ? diagnostic : [diagnostic]));
    for (const remaining of remainingSteps(step)) {
      steps.push({ step: remaining, outcome: "skipped" });
    }
    return { ok: false, steps, diagnostics, observedValues: [], toolVersions };
  };

  try {
    const baseDtsPath = join(workDir, "base.dts");
    const baseDtbPath = join(workDir, "base.dtb");
    const overlayDtsPath = join(workDir, "debug-overlay.dts");
    const overlayDtboPath = join(workDir, "debug-overlay.dtbo");
    const mergedDtbPath = join(workDir, "merged.dtb");

    const files = new Map([["debug-overlay.dts", {content:input.overlaySource}]]);
    if (compiled) {
      if (!compiled.ok || !compiled.effectiveDtb) {
        const code = compiled.failureCode === "toolchain-unavailable" ? "toolchain-unavailable" : "base-compile-failed";
        const issues = compiled.diagnostics.map<PreflightDiagnostic>(issue => ({
          stage: "compile-base", code, severity: issue.severity,
          message: issue.file === "<toolchain>" ? issue.message
            : `${issue.file}${issue.line ? ":" + issue.line : ""}：${issue.message}`
        }));
        // The first diagnostic also supplies the persisted failure code.
        const errors = issues.filter(issue => issue.severity === "error");
        if (!errors.length) errors.push({ stage: "compile-base", code, severity: "error", message: "未生成可用于调试的项目设备树。" });
        return fail("compile-base", [...errors, ...issues.filter(issue => issue.severity === "warning")]);
      }
      await writeFile(baseDtbPath, compiled.effectiveDtb);
    } else {
      files.set("base.dts", { content:input.baseSource! });
      const base = nativeDtcInputs(files, ["base.dts"]);
      if (base.issue) return fail("compile-base", {stage:"compile-base",code:"base-compile-failed",message:base.issue.message});
      for (const [name,file] of base.files) await writeFile(join(workDir,name), file.content, "utf8");
      const compileBase = await runDtsToolchainCommand(commands.dtc, ["-@", "-I", "dts", "-O", "dtb", "-o", baseDtbPath, baseDtsPath], {
        cwd: workDir, timeoutMs: limits.base
      });
      if (compileBase.timedOut) return fail("compile-base", {
        stage: "compile-base", code: "base-compile-failed", message: `基础设备树编译超时（限时 ${limits.base / 1000} 秒）。`
      });
      if (compileBase.code !== 0) return fail("compile-base", {
        stage: "compile-base", code: "base-compile-failed", message: toolMessage(compileBase.stderr, compileBase.stdout)
      });
    }

    const baseNodes = await decompileNodes(commands.dtc, baseDtbPath, workDir, limits.structure);
    if (!baseNodes || baseNodes === "timeout") {
      return fail("compile-base", {
        stage: "compile-base",
        code: "base-compile-failed",
        message: baseNodes === "timeout" ? `项目设备树回读超时（限时 ${limits.structure / 1000} 秒）。`
          : "The compiled base device tree could not be read back for verification."
      });
    }
    steps.push({ step: "compile-base", outcome: "passed" });

    const overlay = nativeDtcInputs(files, ["debug-overlay.dts"]);
    if (overlay.issue) return fail("compile-overlay", {stage:"compile-overlay",code:"overlay-compile-failed",message:overlay.issue.message});
    for (const [name,file] of overlay.files) await writeFile(join(workDir,name), file.content, "utf8");
    const compileOverlay = await runDtsToolchainCommand(
      commands.dtc,
      ["-@", "-I", "dts", "-O", "dtb", "-o", overlayDtboPath, overlayDtsPath],
      { cwd: workDir, timeoutMs: limits.overlay }
    );
    if (compileOverlay.timedOut) return fail("compile-overlay", {
      stage: "compile-overlay", code: "overlay-compile-failed", message: `调试 Overlay 编译超时（限时 ${limits.overlay / 1000} 秒）。`
    });
    if (compileOverlay.code !== 0) {
      return fail("compile-overlay", {
        stage: "compile-overlay",
        code: "overlay-compile-failed",
        message: toolMessage(compileOverlay.stderr, compileOverlay.stdout)
      });
    }
    steps.push({ step: "compile-overlay", outcome: "passed" });

    const merge = await runDtsToolchainCommand(
      commands.fdtoverlay,
      ["-i", baseDtbPath, "-o", mergedDtbPath, overlayDtboPath],
      { cwd: workDir, timeoutMs: limits.merge }
    );
    if (merge.timedOut) return fail("dry-run-merge", {
      stage: "dry-run-merge", code: "overlay-not-applicable",
      message: `调试 Overlay 试合并超时（fdtoverlay，限时 ${limits.merge / 1000} 秒）。未执行参数生效校验。`
    });
    if (merge.code !== 0) {
      return fail("dry-run-merge", mergeDiagnostics(merge.stderr, merge.stdout, input.targets, baseNodes));
    }

    const mergedNodes = await decompileNodes(commands.dtc, mergedDtbPath, workDir, limits.structure);
    if (!mergedNodes || mergedNodes === "timeout") {
      return fail("dry-run-merge", {
        stage: "dry-run-merge",
        code: "overlay-not-applicable",
        message: mergedNodes === "timeout" ? `调试合并结果回读超时（限时 ${limits.structure / 1000} 秒）。`
          : "The merged device tree could not be read back for verification."
      });
    }
    steps.push({ step: "dry-run-merge", outcome: "passed" });

    const assertion = assertOverlayEffect(input.targets, baseNodes, mergedNodes);
    if (assertion.diagnostics.length > 0) {
      return fail("assert-effect", assertion.diagnostics);
    }
    steps.push({ step: "assert-effect", outcome: "passed" });

    return {
      ok: true,
      steps,
      diagnostics,
      overlayBlob: await readFile(overlayDtboPath),
      observedValues: assertion.observedValues,
      toolVersions
    };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

const STEP_ORDER: PreflightStepName[] = [
  "compile-base",
  "compile-overlay",
  "dry-run-merge",
  "assert-effect"
];

function remainingSteps(after: PreflightStepName): PreflightStepName[] {
  return STEP_ORDER.slice(STEP_ORDER.indexOf(after) + 1);
}

function toolMessage(stderr: string, stdout: string): string {
  const text = `${stderr}\n${stdout}`.replace(SYMBOLS_HINT, "").trim();
  return text.length > 0 ? text : "The device-tree toolchain failed without a message.";
}

/**
 * `fdtoverlay` reports `FDT_ERR_NOTFOUND` when a fragment's `target-path` does not exist in the
 * base, and applies fragments atomically, so we can name the offending paths ourselves rather
 * than hand the raw error to the engineer.
 */
function mergeDiagnostics(
  stderr: string,
  stdout: string,
  targets: readonly DebugOverlayTarget[],
  baseNodes: Map<string, ResolvedNode>
): PreflightDiagnostic[] {
  const message = toolMessage(stderr, stdout);
  const missing = targets.filter((target) => !baseNodes.has(target.nodePath));

  if (missing.length > 0) {
    return missing.map((target) => ({
      stage: "dry-run-merge" as const,
      code: "target-node-missing" as const,
      message: `Node ${target.nodePath} does not exist in the project's base device tree.`,
      nodePath: target.nodePath
    }));
  }

  return [{ stage: "dry-run-merge", code: "overlay-not-applicable", message }];
}

function assertOverlayEffect(
  targets: readonly DebugOverlayTarget[],
  baseNodes: Map<string, ResolvedNode>,
  mergedNodes: Map<string, ResolvedNode>
): { diagnostics: PreflightDiagnostic[]; observedValues: PreflightObservedValue[] } {
  const diagnostics: PreflightDiagnostic[] = [];
  const observedValues: PreflightObservedValue[] = [];
  // Decompiled trees expose phandle numbers; debug overlays still carry `&label` cells.
  const labelPhandles = buildLabelPhandleMap(baseNodes);
  const resolvePhandle = (label: string) => labelPhandles.get(label) ?? null;

  for (const target of targets) {
    const baseNode = baseNodes.get(target.nodePath);
    const mergedNode = mergedNodes.get(target.nodePath);

    if (!baseNode || !mergedNode) {
      diagnostics.push({
        stage: "assert-effect",
        code: "target-node-missing",
        message: `Node ${target.nodePath} does not exist in the project's base device tree.`,
        nodePath: target.nodePath
      });
      continue;
    }

    for (const property of target.properties) {
      const before = baseNode.properties.find((candidate) => candidate.name === property.name);
      if (property.usesDriverDefault && (before || property.deleteProperty)) {
        diagnostics.push({
          stage: "assert-effect",
          code: "property-value-mismatch",
          message: `Property ${property.name} on ${target.nodePath} must be absent before its first assignment.`,
          nodePath: target.nodePath,
          propertyName: property.name
        });
        continue;
      }
      if (!before && (!property.usesDriverDefault || property.deleteProperty)) {
        diagnostics.push({
          stage: "assert-effect",
          code: "property-absent-in-base",
          message: `Property ${property.name} does not exist on ${target.nodePath}; the overlay would create a new property instead of changing the parameter.`,
          nodePath: target.nodePath,
          propertyName: property.name
        });
        continue;
      }

      if (property.deleteProperty && before) {
        const after = mergedNode.properties.find((candidate) => candidate.name === property.name);
        if (after) {
          diagnostics.push({
            stage: "assert-effect",
            code: "property-value-mismatch",
            message: `Property ${property.name} on ${target.nodePath} is still present after /delete-property/. dtc compiles plugin /delete-property/ to an empty overlay fragment, so fdtoverlay cannot apply the deletion.`,
            nodePath: target.nodePath,
            propertyName: property.name
          });
          continue;
        }
        observedValues.push({
          nodePath: target.nodePath,
          propertyName: property.name,
          before: canonicalizeReloadValue(before.cst.value, before.rawText, resolvePhandle),
          after: ""
        });
        continue;
      }

      const after = mergedNode.properties.find((candidate) => candidate.name === property.name);
      const expected =
        property.value.kind === "mixed"
          ? canonicalizeMixedAsDtbCells(property.value, resolvePhandle)
          : canonicalizeReloadValue(property.value, property.name, resolvePhandle);
      const observed = after
        ? canonicalizeReloadValue(after.cst.value, after.rawText, resolvePhandle)
        : null;

      if (observed === null || expected === null || observed !== expected) {
        diagnostics.push({
          stage: "assert-effect",
          code: "property-value-mismatch",
          message: `Property ${property.name} on ${target.nodePath} is ${observed ?? "absent"} after applying the overlay, but the debug value is ${expected}.`,
          nodePath: target.nodePath,
          propertyName: property.name
        });
        continue;
      }

      observedValues.push({
        nodePath: target.nodePath,
        propertyName: property.name,
        before: before ? canonicalizeReloadValue(before.cst.value, before.rawText, resolvePhandle) : null,
        after: observed
      });
    }
  }

  return { diagnostics, observedValues };
}

async function decompileNodes(
  dtc: string,
  dtbPath: string,
  cwd: string,
  timeoutMs: number
): Promise<Map<string, ResolvedNode> | "timeout" | null> {
  const decompiled = await runDtsToolchainCommand(dtc, ["-I", "dtb", "-O", "dts", dtbPath], {
    cwd,
    timeoutMs
  });
  if (decompiled.timedOut) return "timeout";
  if (decompiled.code !== 0) {
    return null;
  }

  try {
    const resolved = resolveDts(parseDts(decompiled.stdout));
    // `resolveDts` reports root-relative paths ("" for the root); device-tree targets are absolute.
    return new Map(resolved.nodes.map((node) => [`/${node.nodePath}`, node]));
  } catch {
    // Real vendor trees can decompile to forms our DTS lexer does not yet accept (for example
    // bare byte arrays). Treat that as an unreadable tree rather than crashing the run request.
    return null;
  }
}

function buildLabelPhandleMap(nodes: Map<string, ResolvedNode>): Map<string, string> {
  const map = new Map<string, string>();
  for (const node of nodes.values()) {
    const phandleProp = node.properties.find((property) => property.name === "phandle");
    const phandleValue = phandleProp?.cst.value;
    if (!phandleValue || phandleValue.kind !== "cells") continue;
    const cell = phandleValue.groups[0]?.[0];
    if (!cell || cell.kind !== "integer") continue;
    const numeric = decimalCellText(cell);
    for (const label of node.labels) {
      map.set(label, numeric);
    }
  }
  return map;
}
