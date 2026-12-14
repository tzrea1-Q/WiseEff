import { createHash, randomUUID } from "node:crypto";
import { spawn as nodeSpawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, normalize, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { ApiError } from "../../shared/http/errors";
import { reportDtsStage } from "./dtsProgress";
import { DtsCacheMiss, DtsValidationCache } from "./dtsValidationCache";
import { withEphemeralDanglingAnchorStub } from "../dts/danglingAnchorStub";
import { lexDts } from "../dts/lexer";
import { includeMountsForDigest, type PlatformIncludeMounts } from "../dts/includeTarget";
import { stripDtsComments } from "../dts/preprocess";
import { nativeDtcInputs } from "./nativeDtcInputs";
import { DtsPreprocessingError, dtsPreprocessingInputDigest, pinnedDtsPreprocessor, prepareDtsSources, type DtsPreprocessingReceipt, type PreparedDtsSources } from "../dts/cppSources";

export { DtsCacheMiss };

export type DtsToolchainMode = "release" | "warn" | "off";

export type DtsToolchainToolProbe = {
  path: string | null;
  version: string | null;
};

export type DtsToolchainProbe = {
  dtc: DtsToolchainToolProbe;
  fdtoverlay: DtsToolchainToolProbe;
  dtschema: DtsToolchainToolProbe;
};

export type DtsToolchainVersions = {
  dtc: string | null;
  fdtoverlay: string | null;
  dtschema: string | null;
};

export type DtsToolchainFailureCode =
  | "toolchain-unavailable"
  | "version-mismatch"
  | "path-escape"
  | "overlay-order"
  | "compile-failed"
  | "schema-failed"
  | "timeout";

export type DtsToolchainDiagnostic = {
  file: string;
  line?: number;
  severity: "error" | "warning";
  code?: DtsToolchainFailureCode | string;
  message: string;
  stage?: "dtc" | "fdtoverlay" | "dt-validate" | "path" | "toolchain";
};

export type DtsToolchainArtifacts = {
  baseDtbSha256?: string;
  effectiveDtbSha256?: string;
  inputManifestSha256?: string;
  preprocessing?: DtsPreprocessingReceipt;
};

export type DtsToolchainResult = {
  ok: boolean;
  mode: DtsToolchainMode;
  compiler: DtsToolchainVersions;
  diagnostics: DtsToolchainDiagnostic[];
  artifacts: DtsToolchainArtifacts;
  failureCode?: DtsToolchainFailureCode;
};

export type DtsToolchainFile = {
  content: string;
};

export type DtsToolchainConfigSet = {
  /** Operation-owned CPP used by the native compiler. */
  preparedSources?: PreparedDtsSources;
  /** Explicit receipt from an immutable revision, including null for a native-only revision. */
  frozenPreprocessing?: DtsPreprocessingReceipt | null;
  platformPackageMounts?: PlatformIncludeMounts;
  defines?: Readonly<Record<string, string>>;
  entryFile: string;
  includeSearchPaths?: string[];
  overlayOrder: string[];
  /** Former base members explicitly identified by the configuration owner. */
  formerRootOverlayFiles?: string[];
  files: ReadonlyMap<string, DtsToolchainFile>;
};

export type DtsToolchainValidateOptions = {
  mode?: DtsToolchainMode;
  timeoutMs?: number;
  /** Server-selected identity, never taken from a request body. */
  cacheScope?: DtsValidationScope;
  /** Offline lint of Linux bindings. Project parameter types come from the subject's Catalog definition. */
  lintLinuxBindings?: boolean;
};

export type DtsValidationScope = {
  organizationId: string;
  projectId: string;
  configSetId: string;
  platformVersionId?: string | null;
};

export type PinnedDtsToolchainVersions = {
  dtc: { version: string; commit: string };
  dtschema: string;
};

type SpawnFn = typeof nodeSpawn;

type ProcessResult = {
  stdout: string;
  stderr: string;
  code: number | null;
  timedOut: boolean;
  spawnError?: NodeJS.ErrnoException;
};

export type CreateDtsToolchainRunnerDeps = {
  spawnFn?: SpawnFn;
  logStage?: (fields: Record<string, unknown>) => void;
  probeTools?: (includeSchema?: boolean) => Promise<DtsToolchainProbe>;
  tmpDirFactory?: () => string;
  pinnedVersions?: PinnedDtsToolchainVersions;
};

export interface DtsToolchainRunner {
  validate(configSet: DtsToolchainConfigSet, opts?: DtsToolchainValidateOptions): Promise<DtsToolchainResult>;
  probe(): Promise<DtsToolchainProbe>;
}

// One limit per invocation, including each overlay and the debug dry run.
export function stageTimeouts(override?: number) {
  function limit(value: string | undefined, fallback: number) {
    if (override !== undefined) return override;
    const ms = value && /^\d+$/.test(value.trim()) ? Number(value) : 0;
    return ms >= 1_000 && ms <= 900_000 ? ms : fallback;
  }
  return {
    base: limit(process.env.WISEEFF_DTS_BASE_TIMEOUT_MS, 120_000),
    overlay: limit(process.env.WISEEFF_DTS_OVERLAY_TIMEOUT_MS, 120_000),
    merge: limit(process.env.WISEEFF_DTS_MERGE_TIMEOUT_MS, 300_000),
    structure: limit(process.env.WISEEFF_DTS_STRUCTURE_TIMEOUT_MS, 120_000),
    schema: override ?? 30_000,
  };
}

function logStage(fields: Record<string, unknown>) {
  // Keep stdout free for JSON returned by CLI consumers.
  process.stderr.write(JSON.stringify(fields) + "\n");
}

const SKIPPED_FILE_LABEL = "<toolchain>";

const DIAGNOSTIC_LINE =
  /^(?<file>.+?):(?<line>\d+)(?:\.\d+(?:-\d+(?:\.\d+)?)?)?:\s*(?<severity>fatal error|error|warning)\b(?:\s*\((?<check>[a-z0-9_-]+)\))?[^:]*:\s*(?<message>.+)$/i;
const PREFIXED_DIAGNOSTIC_LINE =
  /^(?<severity>fatal error|error|warning):\s*(?<file>.+?):(?<line>\d+)(?:\.\d+(?:-\d+(?:\.\d+)?)?)?\s+(?<message>.+)$/i;

// Published codes whose names differ from the native dtc check.
const DTC_CHECK_ALIASES = new Map([
  ["duplicate_node_names", "dtc-duplicate-node"],
  ["duplicate_property_names", "dtc-duplicate-property"],
  ["unit_address_vs_reg", "dtc-unit-address"],
  ["phandle_references", "dtc-reference"],
  ["path_references", "dtc-reference"],
]);

function repoRootFromModule(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
}

export type DtsToolchainCommands = {
  dtc: string;
  fdtoverlay: string;
  dtschema: string;
};

export type ResolveDtsToolchainCommandsOptions = {
  rootDir?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
};

function projectToolchainBinDir(rootDir: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string {
  const configuredDir = env.WISEEFF_DTS_TOOLCHAIN_DIR?.trim();
  const toolchainDir = configuredDir || join(rootDir, ".wiseeff-tools", "dts-toolchain");
  return join(toolchainDir, platform === "win32" ? "Scripts" : "bin");
}

function projectCommandCandidate(binDir: string, command: string, platform: NodeJS.Platform): string {
  return join(binDir, platform === "win32" ? `${command}.exe` : command);
}

/**
 * Resolve every DTS binary through one deterministic policy shared by API and CLI checks.
 * Explicit overrides are returned verbatim so a typo fails closed instead of silently
 * falling back. Otherwise the ignored repository-local venv/toolchain wins over PATH.
 */
export function resolveDtsToolchainCommands(
  options: ResolveDtsToolchainCommandsOptions = {}
): DtsToolchainCommands {
  const rootDir = options.rootDir ?? repoRootFromModule();
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const localBin = projectToolchainBinDir(rootDir, platform, env);
  const managedDirConfigured = Boolean(env.WISEEFF_DTS_TOOLCHAIN_DIR?.trim());
  const resolveCommand = (input: {
    overrideKey: "WISEEFF_DTC_PATH" | "WISEEFF_FDTOVERLAY_PATH" | "WISEEFF_DT_VALIDATE_PATH";
    command: string;
  }) => {
    const override = env[input.overrideKey]?.trim();
    if (override) return override;
    const local = projectCommandCandidate(localBin, input.command, platform);
    return managedDirConfigured || existsSync(local) ? local : input.command;
  };

  return {
    dtc: resolveCommand({ overrideKey: "WISEEFF_DTC_PATH", command: "dtc" }),
    fdtoverlay: resolveCommand({ overrideKey: "WISEEFF_FDTOVERLAY_PATH", command: "fdtoverlay" }),
    dtschema: resolveCommand({ overrideKey: "WISEEFF_DT_VALIDATE_PATH", command: "dt-validate" })
  };
}

/** Committed Linux dt-schema bindings generated from WiseEff vendor/golden compatibles. */
export function resolveLinuxBindingsDir(rootDir: string = repoRootFromModule()): string | null {
  const fromEnv = process.env.WISEEFF_DT_SCHEMA_BINDINGS_DIR?.trim();
  if (fromEnv) {
    return existsSync(fromEnv) ? fromEnv : null;
  }
  const committed = join(rootDir, "schemas/dts/linux-bindings");
  return existsSync(committed) ? committed : null;
}

export function loadPinnedToolchainVersions(
  rootDir: string = repoRootFromModule()
): PinnedDtsToolchainVersions {
  const raw = readFileSync(join(rootDir, "tools/dts-toolchain/versions.json"), "utf8");
  const parsed = JSON.parse(raw) as PinnedDtsToolchainVersions;
  return {
    dtc: {
      version: parsed.dtc.version,
      commit: parsed.dtc.commit
    },
    dtschema: parsed.dtschema
  };
}

/** User-profile keys macOS Python (`dt-validate`) needs; never secrets or agent sockets. */
const MINIMAL_ENV_KEYS = ["PATH", "HOME", "USER", "LOGNAME"] as const;

/**
 * Restricted subprocess env. Copies PATH plus present user-profile identity vars
 * so `dt-validate --version` does not stall ~3s looking up a home directory when
 * HOME is stripped (issue #430). Omits unset keys rather than inventing values.
 * Secrets, SSH agent sockets, and the rest of `process.env` stay out.
 */
function minimalEnv(sourceEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of MINIMAL_ENV_KEYS) {
    const value = sourceEnv[key];
    if (value) {
      env[key] = value;
    }
  }
  return env;
}

function runProcess(
  spawnFn: SpawnFn,
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
  timeoutMs: number
): Promise<ProcessResult> {
  return new Promise((resolvePromise) => {
    const child = spawnFn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    const finish = (code: number | null, spawnError?: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({ stdout, stderr, code, timedOut, spawnError });
    };

    child.stdout?.on("data", (chunk: Buffer | string) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });

    child.on("error", (err: NodeJS.ErrnoException) => finish(null, err));
    child.on("close", (code) => finish(code));
  });
}

/**
 * Extract a semver-like `X.Y` / `X.Y.Z` token from toolchain `--version` output.
 * Returns null when the output is empty or unparseable (fail-closed for release pins).
 */
export function extractSemverLike(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const text = raw.trim();
  if (!text) return null;
  const match = text.match(/(\d+\.\d+(?:\.\d+)?)/);
  return match?.[1] ?? null;
}

function parseVersionToken(raw: string): string | null {
  return extractSemverLike(raw);
}

export type PinnedVersionCheckResult =
  | { ok: true }
  | { ok: false; tool: "dtc" | "fdtoverlay" | "dtschema"; actual: string | null; expected: string; reason: string };

/**
 * Compare probed toolchain versions against `tools/dts-toolchain/versions.json`.
 * `fdtoverlay` shares the pinned dtc version (same device-tree-compiler build).
 * Unparseable or mismatched versions fail closed.
 */
export function checkPinnedToolchainVersions(
  actual: DtsToolchainVersions,
  pinned: PinnedDtsToolchainVersions = loadPinnedToolchainVersions(),
  includeSchema = true
): PinnedVersionCheckResult {
  const checks: Array<{ tool: "dtc" | "fdtoverlay" | "dtschema"; actual: string | null; expected: string }> = [
    { tool: "dtc", actual: actual.dtc, expected: pinned.dtc.version },
    { tool: "fdtoverlay", actual: actual.fdtoverlay, expected: pinned.dtc.version },
    { tool: "dtschema", actual: actual.dtschema, expected: pinned.dtschema }
  ];

  for (const check of checks) {
    if (!includeSchema && check.tool === "dtschema") continue;
    const parsed = extractSemverLike(check.actual);
    if (!parsed) {
      return {
        ok: false,
        tool: check.tool,
        actual: check.actual,
        expected: check.expected,
        reason: `Unparseable ${check.tool} version (expected ${check.expected}).`
      };
    }
    if (parsed !== check.expected) {
      return {
        ok: false,
        tool: check.tool,
        actual: parsed,
        expected: check.expected,
        reason: `${check.tool} version ${parsed} does not match pinned ${check.expected}.`
      };
    }
  }
  return { ok: true };
}

async function probeCommand(
  spawnFn: SpawnFn,
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs = 3_000
): Promise<DtsToolchainToolProbe> {
  const result = await runProcess(spawnFn, command, args, { cwd: tmpdir(), env: minimalEnv(env) }, timeoutMs);
  if (result.spawnError || result.timedOut || result.code !== 0) {
    return { path: null, version: null };
  }
  return {
    path: command,
    version: parseVersionToken(result.stdout || result.stderr)
  };
}

export type DtsToolchainProcessResult = ProcessResult;

/**
 * Run one device-tree binary in a restricted subprocess (minimal env, hard timeout).
 * Exported so other modules that drive `dtc` / `fdtoverlay` directly do not re-implement
 * process spawning, timeout kill, and output capture.
 */
export function runDtsToolchainCommand(
  command: string,
  args: string[],
  options: { cwd: string; timeoutMs: number; spawnFn?: SpawnFn }
): Promise<DtsToolchainProcessResult> {
  return runProcess(
    options.spawnFn ?? nodeSpawn,
    command,
    args,
    { cwd: options.cwd, env: minimalEnv() },
    options.timeoutMs
  );
}

export async function probeDtsToolchain(
  spawnFn: SpawnFn = nodeSpawn,
  options: ResolveDtsToolchainCommandsOptions & { includeSchema?: boolean } = {}
): Promise<DtsToolchainProbe> {
  const env = options.env ?? process.env;
  const commands = resolveDtsToolchainCommands({ ...options, env });
  const [dtc, fdtoverlay, dtschema] = await Promise.all([
    probeCommand(spawnFn, commands.dtc, ["--version"], env),
    probeCommand(spawnFn, commands.fdtoverlay, ["--version"], env),
    options.includeSchema === false ? { path: null, version: null } : probeCommand(spawnFn, commands.dtschema, ["--version"], env)
  ]);
  return { dtc, fdtoverlay, dtschema };
}

function versionsFromProbe(probe: DtsToolchainProbe): DtsToolchainVersions {
  return {
    dtc: probe.dtc.version,
    fdtoverlay: probe.fdtoverlay.version,
    dtschema: probe.dtschema.version
  };
}

function failed(
  mode: DtsToolchainMode,
  failureCode: DtsToolchainFailureCode,
  versions: DtsToolchainVersions,
  diagnostics: DtsToolchainDiagnostic[],
  artifacts: DtsToolchainArtifacts = {}
): DtsToolchainResult {
  return {
    ok: false,
    mode,
    compiler: versions,
    diagnostics,
    artifacts,
    failureCode
  };
}

function softUnavailable(
  mode: DtsToolchainMode,
  versions: DtsToolchainVersions,
  diagnostics: DtsToolchainDiagnostic[]
): DtsToolchainResult {
  return {
    ok: true,
    mode,
    compiler: versions,
    diagnostics,
    artifacts: {},
    failureCode: "toolchain-unavailable"
  };
}

function isSafeLogicalPath(logicalPath: string): boolean {
  if (!logicalPath || logicalPath.includes("\0")) return false;
  if (logicalPath.startsWith("/") || /^[A-Za-z]:[\\/]/.test(logicalPath)) return false;
  const normalized = normalize(logicalPath).replace(/\\/g, "/");
  if (normalized.startsWith("../") || normalized === ".." || normalized.includes("/../")) return false;
  if (normalized.split("/").some((part) => part === "..")) return false;
  return true;
}

function assertWithinRoot(rootDir: string, candidatePath: string): boolean {
  const resolvedRoot = resolve(rootDir);
  const resolvedCandidate = resolve(candidatePath);
  const rel = relative(resolvedRoot, resolvedCandidate);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !rel.startsWith("../"));
}

function parseDtcStderr(stderr: string,root:string,original:DtsToolchainConfigSet,compiled:DtsToolchainConfigSet, stagedSourceNames?: ReadonlyMap<string, string>, originalLines = false): DtsToolchainDiagnostic[] {
  const diagnostics: DtsToolchainDiagnostic[] = [];
  for (const rawLine of stderr.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const located = DIAGNOSTIC_LINE.exec(line)?.groups;
    const fields = located ?? PREFIXED_DIAGNOSTIC_LINE.exec(line)?.groups;
    if (!fields) continue;
    const { file, line: lineNumber, severity, check: nativeCheck, message } = fields;
    const candidate=resolve(root,file.trim()),logical=relative(root,candidate).replace(/\\/g,"/");
    const name = stagedSourceNames?.get(logical) ?? logical;
    const source=assertWithinRoot(root,candidate)&&original.files.has(name)?name:SKIPPED_FILE_LABEL;
    const exact=source!==SKIPPED_FILE_LABEL && (originalLines || original.files.get(source)?.content===compiled.files.get(logical)?.content);
    const check = nativeCheck?.toLowerCase();
    const code = check ? DTC_CHECK_ALIASES.get(check) ?? `dtc-${check.replaceAll("_", "-")}`
      : !located && /^syntax error\b/i.test(message) ? "dtc-syntax" : undefined;
    diagnostics.push({
      file: source,
      ...(exact?{line:Number(lineNumber)}:{}),
      ...(code?{code}:{}),
      severity: severity.toLowerCase() === "warning" ? "warning" : "error",
      message: message.trim(),
      stage: "dtc"
    });
  }
  return diagnostics;
}

function parseSchemaStderr(stderr: string, fileLabel: string): DtsToolchainDiagnostic[] {
  const diagnostics: DtsToolchainDiagnostic[] = [];
  for (const rawLine of stderr.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    diagnostics.push({
      file: fileLabel,
      severity: "error",
      message: line,
      stage: "dt-validate",
      code: "schema-failed"
    });
  }
  if (diagnostics.length === 0 && stderr.trim()) {
    diagnostics.push({
      file: fileLabel,
      severity: "error",
      message: stderr.trim(),
      stage: "dt-validate",
      code: "schema-failed"
    });
  }
  return diagnostics;
}

function sha256Hex(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

type Manifest = Omit<DtsToolchainConfigSet, "files" | "preparedSources">;

function inputManifestHash(configSet: Manifest, entries: string[]): string {
  return sha256Hex(
    JSON.stringify({
      entryFile: configSet.entryFile,
      overlayOrder: configSet.overlayOrder,
      includeSearchPaths: configSet.includeSearchPaths ?? [],
      ...(configSet.platformPackageMounts !== undefined && { platformPackageMounts: includeMountsForDigest(configSet.platformPackageMounts) }),
      ...(configSet.defines && Object.keys(configSet.defines).length ? { defines: Object.fromEntries(Object.entries(configSet.defines).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) } : {}),
      ...(configSet.formerRootOverlayFiles?.length ? { formerRootOverlayFiles: [...configSet.formerRootOverlayFiles].sort() } : {}),
      files: entries.sort()
    })
  );
}

function sourceHash(configSet: DtsToolchainConfigSet) {
  return inputManifestHash(configSet, [...configSet.files].map(([name, file]) => `${name}\0${sha256Hex(file.content)}`));
}

// The persisted manifest stores projectLayers.packageMounts. A caller that
// overrides the lookup view must not reuse the canonical compiler result.
function reuseHash(manifest: string, mounts?: PlatformIncludeMounts) {
  if (!mounts || !("projectLayers" in mounts)
    || (!mounts.product && isDeepStrictEqual(mounts.packages, mounts.projectLayers.packageMounts))) return manifest;
  return sha256Hex(JSON.stringify([manifest, mounts.product, mounts.packages]));
}

function receiptIdentity(receipt?: DtsPreprocessingReceipt | null) {
  if (!receipt) return null;
  // PostgreSQL jsonb may reorder keys. Include even optional receipt fields.
  return Object.entries(receipt).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) =>
    [key, key === "defines" && value ? Object.entries(value).sort() : value]);
}

function cacheIdentity(scope: DtsValidationScope, manifest: string, receipt: DtsPreprocessingReceipt | null | undefined,
  probe: DtsToolchainProbe, pinned: PinnedDtsToolchainVersions, limits: ReturnType<typeof stageTimeouts>) {
  return sha256Hex(JSON.stringify([
    scope.organizationId, scope.projectId, scope.configSetId, scope.platformVersionId,
    manifest, receiptIdentity(receipt), pinnedDtsPreprocessor(), probe.dtc, probe.fdtoverlay, pinned, limits,
    process.env.PATH
  ]));
}

const projectValidations = new DtsValidationCache();
// Never serve a validation-only entry to a caller that requires the actual DTB.
const reloadCompilations = new DtsValidationCache();

/** Read only the evidence for a verified immutable DTS-only manifest. This
 * cannot populate the cache and is never used for a create/release command. */
export async function lookupDtsValidation(scope: DtsValidationScope, manifest: Manifest, checksums: Map<string,string>) {
  const probe = await probeDtsToolchain(undefined, { includeSchema: false });
  const pinned = loadPinnedToolchainVersions();
  if (!probe.dtc.path || !probe.fdtoverlay.path || !checkPinnedToolchainVersions(versionsFromProbe(probe), pinned, false).ok)
    throw new DtsCacheMiss();
  const hash = inputManifestHash(manifest, [...checksums].map(([name, checksum]) => `${name}\0${checksum}`));
  return projectValidations.run(cacheIdentity(scope, reuseHash(hash, manifest.platformPackageMounts),
    manifest.frozenPreprocessing, probe, pinned, stageTimeouts()));
}

function preparedOutputHash(prepared: PreparedDtsSources) {
  return "sha256:" + sha256Hex(JSON.stringify([...prepared.documents].map(([entry, document]) => [entry, document.text])));
}

/** The writer owns a single preflight result independently of TTL/eviction.
 * A change while acquiring locks must cause a conflict, never a locked cold compile. */
export function createDtsValidationPin(runner: DtsToolchainRunner = createDtsToolchainRunner()) {
  let evidence: { key: string; result: DtsToolchainResult } | undefined;
  const key = (config: DtsToolchainConfigSet, options: DtsToolchainValidateOptions = {}) => sha256Hex(JSON.stringify([
    reuseHash(sourceHash(config), config.platformPackageMounts), options, stageTimeouts(options.timeoutMs),
    resolveDtsToolchainCommands(), process.env.PATH, loadPinnedToolchainVersions(),
    pinnedDtsPreprocessor(), config.frozenPreprocessing !== undefined, receiptIdentity(config.frozenPreprocessing),
    receiptIdentity(config.preparedSources?.receipt), config.preparedSources && preparedOutputHash(config.preparedSources)
  ]));
  const capture: DtsToolchainRunner = {
    probe: () => runner.probe(),
    async validate(config, options) {
      evidence = undefined;
      const identity = key(config, options);
      const result = await runner.validate(config, options);
      if (result.ok && result.mode === "release" && !result.failureCode && !result.diagnostics.some(row => row.severity === "error"))
        evidence = { key: identity, result: structuredClone(result) };
      return result;
    }
  };
  const replay: DtsToolchainRunner = {
    probe: () => runner.probe(),
    async validate(config, options) {
      if (!evidence || evidence.key !== key(config, options))
        throw new ApiError("CONFLICT", "设备树校验输入已变化，请重新预览。", { reason: "configuration-addition-stale" });
      reportDtsStage("cache", { pinned: 1 });
      return structuredClone(evidence.result);
    }
  };
  return { capture, replay };
}

function writeLogicalTree(rootDir: string, configSet: DtsToolchainConfigSet): DtsToolchainDiagnostic[] {
  const diagnostics: DtsToolchainDiagnostic[] = [];
  for (const [logicalPath, file] of configSet.files) {
    if (!isSafeLogicalPath(logicalPath)) {
      diagnostics.push({
        file: logicalPath,
        severity: "error",
        code: "path-escape",
        stage: "path",
        message: `Logical path escapes the isolated toolchain workspace: ${logicalPath}`
      });
      continue;
    }
    const abs = join(rootDir, logicalPath);
    if (!assertWithinRoot(rootDir, abs)) {
      diagnostics.push({
        file: logicalPath,
        severity: "error",
        code: "path-escape",
        stage: "path",
        message: `Resolved path escapes the isolated toolchain workspace: ${logicalPath}`
      });
      continue;
    }
    mkdirSync(dirname(abs), { recursive: true });
    // Mask the encoding marker only in ephemeral compiler input, retaining source offsets.
    writeFileSync(abs, file.content.replace(/^\uFEFF/u, " "), "utf8");
  }
  return diagnostics;
}

/**
 * L2 compile companion only: merge an ephemeral empty-node stub into the entry file when
 * it references undefined `&label` targets (overlay-only project primaries). Never persists.
 */
export function withEphemeralEntryCompileStub(configSet: DtsToolchainConfigSet): DtsToolchainConfigSet {
  const entry = configSet.files.get(configSet.entryFile);
  if (!entry) return configSet;
  const stubbed = withEphemeralDanglingAnchorStub(entry.content);
  if (stubbed === entry.content) return configSet;
  const files = new Map(configSet.files);
  files.set(configSet.entryFile, { ...entry, content: stubbed });
  return { ...configSet, files };
}

/**
 * T2.4 compile companion: dtc 1.8.1 emits no overlay fragments from
 * `/plugin/; / { … }`, so fdtoverlay is a no-op. Wrap that body as
 * fragment@0 / target-path="/" / __overlay__ in the isolated compile tree only.
 * Never persist. Never run missingReferencedLabels on overlay members.
 */
export function wrapPluginRootOverlayForFdtoverlay(source: string): string {
  if (!/\/plugin\/\s*;/.test(stripDtsComments(source))) return source;
  if (/\b__overlay__\b/.test(source) || /fragment@\d+/.test(source)) return source;
  const pluginMatch = source.match(/\/plugin\/\s*;/);
  if (!pluginMatch || pluginMatch.index === undefined) return source;
  const header = source.slice(0, pluginMatch.index);
  const afterPlugin = source.slice(pluginMatch.index + pluginMatch[0].length);
  const rootMatch = afterPlugin.match(/\/\s*\{([\s\S]*)\}\s*;?\s*$/);
  if (!rootMatch) return source;
  const inner = rootMatch[1].trimEnd();
  return `${header}/plugin/;\n\n/ {\n\tfragment@0 {\n\t\ttarget-path = "/";\n\t\t__overlay__ {${inner}\n\t\t};\n\t};\n};\n`;
}

/** Apply wrapPluginRootOverlayForFdtoverlay to overlayOrder members only, never the entry. */
export function withEphemeralOverlayFragmentWrap(configSet: DtsToolchainConfigSet): DtsToolchainConfigSet {
  const files = new Map(configSet.files);
  let changed = false;
  for (const overlayName of configSet.overlayOrder) {
    if (overlayName === configSet.entryFile) continue;
    const file = files.get(overlayName);
    if (!file) continue;
    // A former base is a normal root DTS, not a plugin. Plain DTBs are a
    // fdtoverlay no-op. Clone its include tree into the compile workspace and
    // wrap each root declaration, preserving the entry's shared include bytes.
    let tokens;
    try { tokens = lexDts(file.content); } catch { continue; } // Native dtc reports malformed source.
    if (tokens.some((row) => row.value === "__overlay__" || /^fragment@/.test(row.value))) continue;
    if (!tokens.some((row) => row.kind === "directive" && row.value === "/plugin/")) {
      if (!configSet.formerRootOverlayFiles?.includes(overlayName)) continue;
      const prefix = `__wiseeff_overlay_${randomUUID()}`, cloned = new Map<string, string>();
      let fragment = 0;
      const clone = (name: string): string => {
        const cached = cloned.get(name);
        if (cached) return cached;
        const target = name === overlayName ? overlayName : posix.join(prefix, name), source = configSet.files.get(name)!.content;
        cloned.set(name, target);
        const parsed = lexDts(source), edits: Array<{ start: number; end: number; text: string }> = [];
        let depth = 0, root = false;
        for (const [index, token] of parsed.entries()) {
          if (depth === 0 && token.kind === "slash" && parsed[index + 1]?.kind === "lbrace") {
            root = true;
            edits.push({ ...token.span, text: `/ { fragment@${fragment++} { target-path = "/"; __overlay__ ` });
          }
          if (token.kind === "lbrace") depth++;
          if (token.kind === "rbrace" && --depth === 0 && root) {
            edits.push({ start: token.span.start, end: token.span.start, text: "}; }; " }); root = false;
          }
          const argument = parsed[index + 1];
          if (token.kind !== "directive" || token.value !== "/include/" || argument?.kind !== "string") continue;
          const requested = argument.value.slice(1, -1);
          const included = [posix.join(posix.dirname(name), requested), ...(configSet.includeSearchPaths ?? []).map((path) => posix.join(path, requested))]
            .map((path) => posix.normalize(path)).find((path) => isSafeLogicalPath(path) && configSet.files.has(path));
          if (included) edits.push({ ...argument.span, text: JSON.stringify(posix.relative(posix.dirname(target), clone(included))) });
        }
        if (name === overlayName) {
          const header = parsed.findIndex((row) => row.kind === "directive" && row.value === "/dts-v1/");
          const offset = header < 0 ? 0 : parsed[header + 1]?.kind === "semi" ? parsed[header + 1]!.span.end : parsed[header]!.span.end;
          edits.push({ start: offset, end: offset, text: `${header < 0 ? "/dts-v1/;" : ""}\n/plugin/;\n` });
        }
        let content = source;
        for (const edit of edits.sort((a, b) => b.start - a.start || b.end - a.end)) content = content.slice(0, edit.start) + edit.text + content.slice(edit.end);
        files.set(target, { content });
        return target;
      };
      clone(overlayName);
      changed = true;
      continue;
    }
    const wrapped = wrapPluginRootOverlayForFdtoverlay(file.content);
    if (wrapped === file.content) continue;
    files.set(overlayName, { ...file, content: wrapped });
    changed = true;
  }
  return changed ? { ...configSet, files } : configSet;
}

/**
 * Complete DTS config-set toolchain runner:
 * Compile native source and overlays, then check the merged tree's structure.
 * Offline binding lint can additionally run dt-validate.
 * Restricted subprocess: isolated tmpdir, minimal env, hard timeout, no network assumptions.
 */
export type DtsCompilationResult = DtsToolchainResult & { effectiveDtb?: Buffer };
export type ReloadCompilationScope = DtsValidationScope & { platformVersionId: string; configRevisionId: string };
export type PlatformDtsCompilation = DtsToolchainConfigSet & { platformPackageMounts: PlatformIncludeMounts };

export function createDtsToolchainRunner(deps: CreateDtsToolchainRunnerDeps = {}): DtsToolchainRunner & {
  compileEffectiveDtb(configSet: PlatformDtsCompilation, timeoutMs?: number, scope?: ReloadCompilationScope): Promise<DtsCompilationResult>;
} {
  const spawnFn = deps.spawnFn ?? nodeSpawn;
  const probeTools = deps.probeTools ?? ((includeSchema = true) => probeDtsToolchain(spawnFn, { includeSchema }));
  const tmpDirFactory = deps.tmpDirFactory ?? (() => mkdtempSync(join(tmpdir(), "dts-toolchain-")));
  const pinned = deps.pinnedVersions ?? loadPinnedToolchainVersions();
  // Injected compilers (including fixtures) must never seed production results.
  const isolated = deps.spawnFn || deps.probeTools || deps.pinnedVersions || deps.tmpDirFactory;
  const validationCache = isolated ? new DtsValidationCache() : projectValidations;
  const reloadCache = isolated ? new DtsValidationCache() : reloadCompilations;

  const pipeline = {
    async probe() {
      return probeTools();
    },

    async run(configSet: DtsToolchainConfigSet, opts: DtsToolchainValidateOptions = {}, compileOnly = false,
      reloadScope?: ReloadCompilationScope): Promise<DtsCompilationResult> {
      const mode = configSet.platformPackageMounts !== undefined ? "release" : opts.mode ?? "release";
      const limits = stageTimeouts(opts.timeoutMs);
      const lintBindings = opts.lintLinuxBindings === true;
      const manifestHash = sourceHash(configSet);
      const artifacts: DtsToolchainArtifacts = { inputManifestSha256: manifestHash };

      if (mode === "off") {
        return {
          ok: true,
          mode,
          compiler: { dtc: null, fdtoverlay: null, dtschema: null },
          diagnostics: [
            {
              file: SKIPPED_FILE_LABEL,
              severity: "warning",
              message: "DTS toolchain validation skipped (mode=off)."
            }
          ],
          artifacts
        };
      }

      const probe = await probeTools(lintBindings);
      const versions = versionsFromProbe(probe);
      if (!lintBindings) versions.dtschema = null;
      const toolsReady = Boolean(probe.dtc.path && probe.fdtoverlay.path && (!lintBindings || probe.dtschema.path));

      if (!toolsReady) {
        const diagnostics: DtsToolchainDiagnostic[] = [
          {
            file: SKIPPED_FILE_LABEL,
            severity: mode === "release" ? "error" : "warning",
            code: "toolchain-unavailable",
            stage: "toolchain",
            message: "DTS 校验工具不可用，请联系管理员。"
          }
        ];
        if (mode === "release") {
          return failed(mode, "toolchain-unavailable", versions, diagnostics, artifacts);
        }
        return softUnavailable(mode, versions, diagnostics);
      }

      const pinCheck = checkPinnedToolchainVersions(versions, pinned, lintBindings);
      if (!pinCheck.ok) {
        const diagnostics: DtsToolchainDiagnostic[] = [
          {
            file: SKIPPED_FILE_LABEL,
            severity: mode === "release" ? "error" : "warning",
            code: "version-mismatch",
            stage: "toolchain",
            message:
              `${pinCheck.reason} ` +
              `Pinned: dtc ${pinned.dtc.version} @ ${pinned.dtc.commit}${lintBindings ? `, dtschema ${pinned.dtschema}` : ""}.`
          }
        ];
        if (mode === "release") {
          return failed(mode, "version-mismatch", versions, diagnostics, artifacts);
        }
        return {
          ok: true,
          mode,
          compiler: versions,
          diagnostics,
          artifacts,
          failureCode: "version-mismatch"
        };
      }

      for (const name of [configSet.entryFile, ...configSet.overlayOrder, ...configSet.files.keys()]) {
        if (!isSafeLogicalPath(name)) {
          return failed(
            mode,
            "path-escape",
            versions,
            [
              {
                file: name,
                severity: "error",
                code: "path-escape",
                stage: "path",
                message: `Logical path escapes the isolated toolchain workspace: ${name}`
              }
            ],
            artifacts
          );
        }
      }

      for (const overlay of configSet.overlayOrder) {
        if (!configSet.files.has(overlay)) {
          return failed(
            mode,
            "overlay-order",
            versions,
            [
              {
                file: overlay,
                severity: "error",
                code: "overlay-order",
                stage: "path",
                message: `Overlay listed in overlayOrder is missing from the config-set manifest: ${overlay}`
              }
            ],
            artifacts
          );
        }
      }

      if (!configSet.files.has(configSet.entryFile)) {
        return failed(
          mode,
          "overlay-order",
          versions,
          [
            {
              file: configSet.entryFile,
              severity: "error",
              code: "overlay-order",
              stage: "path",
              message: `Entry file is missing from the config-set manifest: ${configSet.entryFile}`
            }
          ],
          artifacts
        );
      }

      const cache = compileOnly ? reloadCache : validationCache;
      const candidate = compileOnly ? reloadScope : opts.cacheScope;
      const frozen = reloadScope?.configRevisionId && reloadScope.platformVersionId && configSet.frozenPreprocessing !== undefined;
      const scope = (!compileOnly || frozen) && !lintBindings && mode === "release" && candidate?.organizationId
        && candidate.projectId && candidate.configSetId ? candidate : undefined;
      const manifest = reuseHash(manifestHash, configSet.platformPackageMounts);
      const keyHash = compileOnly ? sha256Hex(JSON.stringify([reloadScope?.configRevisionId, manifest])) : manifest;
      let prepared: PreparedDtsSources | null;
      try {
        const sourceInput = { ...configSet, includeSearchPaths: configSet.includeSearchPaths ?? [],
          files: new Map([...configSet.files].map(([name, file]) => [name, { ...file, fileVersionId: name }])) };
        const supplied = configSet.preparedSources;
        if (supplied) {
          const pin = pinnedDtsPreprocessor();
          if (supplied.receipt.inputDigest !== dtsPreprocessingInputDigest(sourceInput)
            || supplied.receipt.outputDigest !== preparedOutputHash(supplied)
            || supplied.receipt.image !== pin.image || supplied.receipt.platform !== pin.platform || supplied.receipt.compilerVersion !== pin.version) {
            throw new DtsPreprocessingError("preprocess-stale", "预处理证明不属于当前冻结输入或固定工具链，请重新预览。", configSet.entryFile);
          }
        }
        const prepare = () => prepareDtsSources(sourceInput);
        prepared = supplied ?? await (scope ? cache.prepare(cacheIdentity(scope, keyHash, null, probe, pinned, limits), prepare) : prepare());
        if (configSet.frozenPreprocessing !== undefined && !isDeepStrictEqual(configSet.frozenPreprocessing, prepared?.receipt ?? null))
          throw new DtsPreprocessingError("preprocess-stale", "当前预处理结果与固化修订不一致。", configSet.entryFile);
        if (prepared) artifacts.preprocessing = prepared.receipt;
      } catch (error) {
        if (!(error instanceof DtsPreprocessingError)) throw error;
        return failed(mode, "compile-failed", versions, [{ file: error.fileName, severity: "error", code: error.code, message: error.message, stage: "toolchain" }], artifacts);
      }

      // Every explicit request still probes its tools and verifies any supplied
      // or frozen CPP proof before it can join a native compilation.
      const compile = () => pipeline.compile(configSet, { prepared, versions, probe, mode, limits, artifacts, lintBindings, compileOnly });
      if (scope) {
        const key = cacheIdentity(scope, keyHash, prepared?.receipt, probe, pinned, limits);
        return cache.run(key, compile);
      }
      return compile();
    },

    async compile(configSet: DtsToolchainConfigSet, plan: {
      prepared: PreparedDtsSources | null; versions: DtsToolchainVersions; probe: DtsToolchainProbe;
      mode: DtsToolchainMode; limits: ReturnType<typeof stageTimeouts>; artifacts: DtsToolchainArtifacts;
      lintBindings: boolean; compileOnly: boolean;
    }): Promise<DtsCompilationResult> {
      const { prepared, versions, probe, mode, limits, artifacts, lintBindings, compileOnly } = plan;
      const tmpDir = tmpDirFactory();
      const diagnostics: DtsToolchainDiagnostic[] = [];
      let compileConfigSet: DtsToolchainConfigSet;
      let stagedSourceNames: ReadonlyMap<string, string> | undefined;
      let originalLines = false;
      try {
        const semanticConfigSet = prepared ? { ...configSet, files: new Map([...configSet.files].map(([name, file]) =>
          [name, { content: prepared.documents.get(name)?.text ?? file.content }])) } : configSet;
        const inputs = nativeDtcInputs(semanticConfigSet.files, [configSet.entryFile, ...configSet.overlayOrder], configSet.includeSearchPaths ?? [], configSet.platformPackageMounts);
        if (inputs.issue) {
          rmSync(tmpDir, { recursive: true, force: true });
          const {line,...issue} = inputs.issue;
          const result = failed(mode, issue.code === "path-escape" ? "path-escape" : "compile-failed", versions,
            [{...issue,...(prepared ? {} : {line}),stage:"dtc",severity:"error"}], artifacts);
          return mode === "warn" ? {...result, ok:true} : result;
        }
        stagedSourceNames = inputs.sourceNames;
        originalLines = Boolean(stagedSourceNames && !prepared);
        compileConfigSet = { ...semanticConfigSet, files:inputs.files, entryFile: inputs.entries[0]!, overlayOrder: inputs.entries.slice(1) };
        if (configSet.platformPackageMounts === undefined)
          compileConfigSet = withEphemeralOverlayFragmentWrap(withEphemeralEntryCompileStub(compileConfigSet));
      } catch (error) {
        rmSync(tmpDir, { recursive: true, force: true });
        if (!(error instanceof DtsPreprocessingError)) throw error;
        return failed(mode, "compile-failed", versions, [{ file: error.fileName, severity: "error", code: error.code, message: error.message, stage: "toolchain" }], artifacts);
      }

      try {
        const pathDiagnostics = writeLogicalTree(tmpDir, compileConfigSet);
        if (pathDiagnostics.length > 0) {
          const result = failed(mode, "path-escape", versions, pathDiagnostics, artifacts);
          return mode === "warn" ? { ...result, ok: true } : result;
        }

        const runId = randomUUID();
        const overlayCount = configSet.overlayOrder.length;
        const runStage = async (
          stage: keyof typeof limits, command: string, args: string[], output?: string, overlayIndex?: number
        ) => {
          const timeoutMs = limits[stage];
          reportDtsStage(stage, { overlayCount, ...(overlayIndex !== undefined && { overlayIndex }) });
          const start = performance.now();
          const result = await runProcess(spawnFn, command, args, { cwd: tmpDir, env: minimalEnv() }, timeoutMs);
          // Only report pinned version tokens and numeric metadata. Never log
          // the command, arguments, source names or tool output.
          try {
            const elapsedMs = Math.round(performance.now() - start);
            const status = result.timedOut ? "timeout" : result.spawnError ? "spawn-error"
              : result.code === 0 ? "passed" : "failed";
            const outputBytes = output && status === "passed" ? (await stat(output).catch(() => null))?.size : undefined;
            (deps.logStage ?? logStage)({
              event: "dts-toolchain-stage", runId, stage, status, elapsedMs, timeoutMs,
              exitCode: result.code, overlayCount, overlayIndex, outputBytes,
              dtc: extractSemverLike(versions.dtc), fdtoverlay: extractSemverLike(versions.fdtoverlay),
              dtschema: extractSemverLike(versions.dtschema),
            });
          } catch {
            // A diagnostic sink must not change validation or publication.
          }
          return result;
        };

        const baseSrc = join(tmpDir, compileConfigSet.entryFile);
        const baseDtb = join(tmpDir, "base.dtb");
        const baseCompile = await runStage(
          "base", probe.dtc.path!, ["-I", "dts", "-O", "dtb", "-o", baseDtb, "-@", baseSrc], baseDtb
        );

        if (baseCompile.timedOut) {
          diagnostics.push({
            file: configSet.entryFile,
            severity: "error",
            code: "timeout",
            stage: "dtc",
            message: `基础设备树编译超时（dtc，限时 ${limits.base / 1000} 秒）。后续校验未执行。`
          });
          const result = failed(mode, "timeout", versions, diagnostics, artifacts);
          return mode === "warn" ? { ...result, ok: true } : result;
        }
        if (baseCompile.spawnError || baseCompile.code !== 0) {
          diagnostics.push(...parseDtcStderr(baseCompile.stderr,tmpDir,configSet,compileConfigSet,stagedSourceNames,originalLines));
          if (!diagnostics.some(row => row.severity === "error")) {
            const failureText = diagnostics.length
              ? baseCompile.stderr.split(/\r?\n/).find(line => /^fatal error:/i.test(line))
              : baseCompile.stderr.trim();
            diagnostics.push({
              file: configSet.entryFile,
              severity: "error",
              code: "compile-failed",
              stage: "dtc",
              message:
                baseCompile.spawnError?.message ??
                (failureText?.replaceAll(tmpDir + sep, "") || "dtc failed to compile base.")
            });
          }
          const result = failed(mode, "compile-failed", versions, diagnostics, artifacts);
          return mode === "warn" ? { ...result, ok: true } : result;
        }
        diagnostics.push(...parseDtcStderr(baseCompile.stderr,tmpDir,configSet,compileConfigSet,stagedSourceNames,originalLines));
        // vite-env stubs require encoding; latin1 preserves DTB bytes for hashing/copy.
        artifacts.baseDtbSha256 = createHash("sha256")
          .update(readFileSync(baseDtb, "latin1"), "latin1")
          .digest("hex");

        const dtboPaths: string[] = [];
        for (const [index, overlayName] of configSet.overlayOrder.entries()) {
          const overlaySrc = join(tmpDir, compileConfigSet.overlayOrder[index]!);
          const dtboPath = join(tmpDir, `overlay-${index}.dtbo`);
          const overlayCompile = await runStage(
            "overlay", probe.dtc.path!, ["-I", "dts", "-O", "dtb", "-o", dtboPath, "-@", overlaySrc], dtboPath, index
          );

          if (overlayCompile.timedOut) {
            diagnostics.push({
              file: overlayName,
              severity: "error",
              code: "timeout",
              stage: "dtc",
              message: `基础设备树已编译。第 ${index + 1}/${overlayCount} 个 Overlay 编译超时（dtc，限时 ${limits.overlay / 1000} 秒）。未执行合并和结构校验。`
            });
            const result = failed(mode, "timeout", versions, diagnostics, artifacts);
            return mode === "warn" ? { ...result, ok: true } : result;
          }
          if (overlayCompile.spawnError || overlayCompile.code !== 0) {
            diagnostics.push(...parseDtcStderr(overlayCompile.stderr,tmpDir,configSet,compileConfigSet,stagedSourceNames,originalLines));
            if (!diagnostics.some((d) => d.file === overlayName && d.severity === "error")) {
              diagnostics.push({
                file: overlayName,
                severity: "error",
                code: "compile-failed",
                stage: "dtc",
                message:
                  overlayCompile.spawnError?.message ??
                  (overlayCompile.stderr.trim() || "dtc failed to compile overlay.")
              });
            }
            const result = failed(mode, "compile-failed", versions, diagnostics, artifacts);
            return mode === "warn" ? { ...result, ok: true } : result;
          }
          diagnostics.push(...parseDtcStderr(overlayCompile.stderr,tmpDir,configSet,compileConfigSet,stagedSourceNames,originalLines));
          dtboPaths.push(dtboPath);
        }

        const effectiveDtb = join(tmpDir, "effective.dtb");
        if (dtboPaths.length === 0) {
          copyFileSync(baseDtb, effectiveDtb);
        } else {
          const overlayApply = await runStage(
            "merge", probe.fdtoverlay.path!, ["-i", baseDtb, "-o", effectiveDtb, ...dtboPaths], effectiveDtb
          );

          if (overlayApply.timedOut) {
            diagnostics.push({
              file: SKIPPED_FILE_LABEL,
              severity: "error",
              code: "timeout",
              stage: "fdtoverlay",
              message: `设备树合并超时（fdtoverlay，限时 ${limits.merge / 1000} 秒）。基础设备树和 ${overlayCount} 个 Overlay 均已编译成功，未执行合并后的结构校验。`
            });
            const result = failed(mode, "timeout", versions, diagnostics, artifacts);
            return mode === "warn" ? { ...result, ok: true } : result;
          }
          if (overlayApply.spawnError || overlayApply.code !== 0) {
            diagnostics.push({
              file: SKIPPED_FILE_LABEL,
              severity: "error",
              code: "compile-failed",
              stage: "fdtoverlay",
              message:
                overlayApply.spawnError?.message ??
                (overlayApply.stderr.trim() || "fdtoverlay failed to apply overlays.")
            });
            const result = failed(mode, "compile-failed", versions, diagnostics, artifacts);
            return mode === "warn" ? { ...result, ok: true } : result;
          }
        }

        const bytes = await readFile(effectiveDtb);
        artifacts.effectiveDtbSha256 = createHash("sha256").update(bytes).digest("hex");
        if (dtboPaths.length) {
          // Overlay application can create structural errors absent from either input.
          // Keep compile warnings at their source locations. Check the final binary for fatal errors.
          const merged = await runStage(
            "structure", probe.dtc.path!, ["-q", "-I", "dtb", "-O", "null", effectiveDtb]
          );
          if (merged.timedOut || merged.spawnError || merged.code !== 0) {
            const code = merged.timedOut ? "timeout" : "compile-failed";
            const detail = merged.stderr.trim().replaceAll(effectiveDtb, "effective.dtb");
            diagnostics.push({
              file: "effective.dtb", severity: "error", stage: "dtc", code,
              message: merged.timedOut ? `设备树已编译并合并。合并后的结构校验超时（dtc，限时 ${limits.structure / 1000} 秒）。`
                : detail || "dtc could not validate the merged device tree."
            });
            const result = failed(mode, code, versions, diagnostics, artifacts);
            return mode === "warn" ? { ...result, ok: true } : result;
          }
        }
        if (!lintBindings) {
          if (mode === "release" && diagnostics.some(issue => issue.severity === "error")) {
            return failed(mode, "compile-failed", versions, diagnostics, artifacts);
          }
          return { ok: true, mode, compiler: versions, diagnostics, artifacts, ...(compileOnly && { effectiveDtb: bytes }) };
        }

        // Repository binding maintenance is an explicit offline operation.
        const schemaDir = resolveLinuxBindingsDir();
        const schemaArgs = schemaDir
          ? ["-s", schemaDir, "-c", effectiveDtb]
          : [effectiveDtb];
        const schema = await runStage("schema", probe.dtschema.path!, schemaArgs);

        if (schema.timedOut) {
          diagnostics.push({
            file: "effective.dtb",
            severity: "error",
            code: "timeout",
            stage: "dt-validate",
            message: `离线绑定校验超时（dt-validate，限时 ${limits.schema / 1000} 秒）。`
          });
          const result = failed(mode, "timeout", versions, diagnostics, artifacts);
          return mode === "warn" ? { ...result, ok: true } : result;
        }
        if (schema.spawnError) {
          diagnostics.push({
            file: "effective.dtb",
            severity: "error",
            code: "toolchain-unavailable",
            stage: "dt-validate",
            message: "DTS 校验工具不可用，请联系管理员。"
          });
          const result = failed(mode, "toolchain-unavailable", versions, diagnostics, artifacts);
          return mode === "warn" ? { ...result, ok: true } : result;
        }

        const schemaOutput = `${schema.stderr}\n${schema.stdout}`.trim();
        if (schema.code !== 0 || schema.stderr.trim()) {
          const fallback = schema.code === null ? "dt-validate was interrupted." : `dt-validate exited with status ${schema.code}.`;
          diagnostics.push(...parseSchemaStderr(schemaOutput || fallback, "effective.dtb"));
        }

        if (mode === "warn") {
          return { ok: true, mode, compiler: versions, diagnostics, artifacts };
        }

        const hasCompileError = diagnostics.some(
          (d) => d.severity === "error" && d.stage !== "dt-validate"
        );
        if (hasCompileError) {
          return failed(mode, "compile-failed", versions, diagnostics, artifacts);
        }

        const hasSchemaError = diagnostics.some(
          (d) => d.severity === "error" && d.stage === "dt-validate"
        );
        if (hasSchemaError) {
          return failed(mode, "schema-failed", versions, diagnostics, artifacts);
        }

        return {
          ok: true,
          mode,
          compiler: versions,
          diagnostics,
          artifacts
        };
      } finally {
        rmSync(tmpDir, { recursive: true, force: true });
      }
    }
  };

  const innerValidate = pipeline.run;
  const runner = { probe: pipeline.probe,
    validate: (configSet: DtsToolchainConfigSet, opts: DtsToolchainValidateOptions = {}) => innerValidate(configSet, opts),
    compileEffectiveDtb: (configSet: PlatformDtsCompilation, timeoutMs?: number, scope?: ReloadCompilationScope) =>
      pipeline.run(configSet, {timeoutMs}, true, scope) };
  runner.validate = async (configSet, opts = {}) => {
    const startedAt = Date.now();
    const mode = configSet.platformPackageMounts !== undefined ? "release" : opts.mode ?? "release";
    try {
      const result = await innerValidate(configSet, opts);
      const durationMs = Math.max(0, Date.now() - startedAt);
      const { defaultMetricsRegistry } = await import("../../observability/metrics");
      defaultMetricsRegistry.recordDtsPipelineResult({
        stage: "compile",
        status: result.ok ? "succeeded" : "failed",
        durationMs
      });
      if (result.diagnostics.some((d) => d.stage === "dt-validate" || d.code === "schema-failed")) {
        defaultMetricsRegistry.recordDtsPipelineResult({
          stage: "schema",
          status: result.failureCode === "schema-failed" ? "failed" : result.ok ? "succeeded" : "failed",
          durationMs
        });
      }
      defaultMetricsRegistry.recordConfigPublishResult({
        result: mode === "off" ? "bypassed" : result.ok ? "passed" : "failed"
      });
      return result;
    } catch (error) {
      const { defaultMetricsRegistry } = await import("../../observability/metrics");
      defaultMetricsRegistry.recordDtsPipelineResult({
        stage: "compile",
        status: "failed",
        durationMs: Math.max(0, Date.now() - startedAt)
      });
      throw error;
    }
  };

  return runner;
}

export function isReleaseToolchainMode(mode: DtsToolchainMode | string): boolean {
  return mode === "release" || mode === "block";
}

/** Map legacy validation modes onto toolchain modes. `block` ≡ production `release`. */
export function toToolchainMode(mode: string | undefined): DtsToolchainMode {
  if (mode === "warn" || mode === "off" || mode === "release") {
    return mode;
  }
  return "release";
}
