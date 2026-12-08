import { spawn as nodeSpawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { resolveDtsToolchainCommands } from "./dtsToolchain";
import { nativeDtcInputs } from "./nativeDtcInputs";

export type ValidationMode = "block" | "warn" | "off";

export interface DtcDiagnostic {
  file: string;
  line?: number;
  severity: "error" | "warning";
  message: string;
}

export interface DtcValidationResult {
  ok: boolean;
  mode: ValidationMode;
  diagnostics: DtcDiagnostic[];
  compiler: "dtc" | "unavailable";
}

export interface DtcValidatorFile {
  name: string;
  content: string;
}

export interface DtcValidateOptions {
  mode?: ValidationMode;
  timeoutMs?: number;
}

export interface DtcValidator {
  validate(files: DtcValidatorFile[], opts?: DtcValidateOptions): Promise<DtcValidationResult>;
}

const DEFAULT_MODE: ValidationMode = "block";
const DEFAULT_TIMEOUT_MS = 10_000;
const SKIPPED_FILE_LABEL = "<validation>";

export function readDtsValidationMode(env: NodeJS.ProcessEnv = process.env): ValidationMode {
  const raw = env.DTS_VALIDATION_MODE;
  if (raw === "block" || raw === "warn" || raw === "off") {
    return raw;
  }
  return DEFAULT_MODE;
}

export function createStubDtcValidator(
  handler: (
    files: DtcValidatorFile[],
    opts: DtcValidateOptions
  ) => DtcValidationResult | Promise<DtcValidationResult>
): DtcValidator {
  return {
    async validate(files, opts = {}) {
      return handler(files, opts);
    }
  };
}

/**
 * Loosely parses dtc stderr diagnostic lines. Handles both the plain
 * "file:line: severity: message" shape and real dtc's
 * "file:line.col-col: Severity (check-name): message" shape.
 */
const DIAGNOSTIC_LINE = /^(.+?):(\d+)(?:\.\d+(?:-\d+)?)?:\s*(fatal error|error|warning)\b[^:]*:\s*(.+)$/i;

function parseDtcStderr(stderr: string): DtcDiagnostic[] {
  const diagnostics: DtcDiagnostic[] = [];
  for (const rawLine of stderr.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const match = DIAGNOSTIC_LINE.exec(line);
    if (!match) continue;

    const [, file, lineNumber, severityRaw, message] = match;
    diagnostics.push({
      file: file.trim(),
      line: Number(lineNumber),
      severity: severityRaw.toLowerCase() === "warning" ? "warning" : "error",
      message: message.trim()
    });
  }
  return diagnostics;
}

function isOverlayFile(file: DtcValidatorFile): boolean {
  return file.name.endsWith(".dtso") || file.content.includes("/plugin/");
}

const MINIMAL_ENV_KEYS = ["PATH", "HOME", "USER", "LOGNAME"] as const;

/**
 * Restricted subprocess env. Copies PATH plus present user-profile identity vars
 * supported by the toolchain. Unset keys and secrets stay out.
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

type SpawnFn = typeof nodeSpawn;

type ProcessResult = {
  stdout: string;
  stderr: string;
  code: number | null;
  timedOut: boolean;
  spawnError?: NodeJS.ErrnoException;
};

function runProcess(
  spawnFn: SpawnFn,
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
  timeoutMs: number
): Promise<ProcessResult> {
  return new Promise((resolve) => {
    const child = spawnFn(command, args, { cwd: options.cwd, env: options.env });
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
      resolve({ stdout, stderr, code, timedOut, spawnError });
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

function createDefaultWhichDtc(spawnFn: SpawnFn): () => Promise<string | null> {
  return async () => {
    const dtcPath = resolveDtsToolchainCommands().dtc;
    const result = await runProcess(spawnFn, dtcPath, ["--version"], { cwd: tmpdir(), env: minimalEnv() }, 3_000);
    return result.spawnError || result.code !== 0 ? null : dtcPath;
  };
}

export interface CreateSubprocessDtcValidatorDeps {
  spawnFn?: SpawnFn;
  whichDtc?: () => Promise<string | null>;
  tmpDirFactory?: () => string;
}

/**
 * Restricted subprocess implementation of DtcValidator (legacy file-by-file path).
 * Prefer `createDtsToolchainRunner` / `dtsToolchain.ts` for complete config-set
 * validation (base `dtc -@` → overlay DTBO → `fdtoverlay` → merged-tree structural checks).
 *
 * Security posture is unchanged: isolated tmpdir, minimal env, hard timeout,
 * best-effort cleanup. mode=off never invokes whichDtc/spawn.
 */
export function createSubprocessDtcValidator(deps: CreateSubprocessDtcValidatorDeps = {}): DtcValidator {
  const spawnFn = deps.spawnFn ?? nodeSpawn;
  const whichDtc = deps.whichDtc ?? createDefaultWhichDtc(spawnFn);
  const tmpDirFactory = deps.tmpDirFactory ?? (() => mkdtempSync(join(tmpdir(), "dtc-validate-")));

  return {
    async validate(files, opts = {}) {
      const mode = opts.mode ?? readDtsValidationMode(process.env);
      const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

      if (mode === "off") {
        return {
          ok: true,
          mode,
          compiler: "unavailable",
          diagnostics: [
            { file: SKIPPED_FILE_LABEL, severity: "warning", message: "DTS validation skipped (mode=off)." }
          ]
        };
      }

      const dtcPath = await whichDtc();
      if (!dtcPath) {
        return {
          ok: mode !== "block",
          mode,
          compiler: "unavailable",
          diagnostics: [
            {
              file: SKIPPED_FILE_LABEL,
              severity: "warning",
              message: "dtc compiler is unavailable; validation was skipped and requires human confirmation."
            }
          ]
        };
      }

      const inputs = nativeDtcInputs(new Map(files.map(file => [file.name,file])), files.map(file => file.name));
      if (inputs.issue) return { ok:mode === "warn", mode, compiler:"dtc", diagnostics:[{...inputs.issue,severity:"error"}] };
      const tmpDir = tmpDirFactory();
      const diagnostics: DtcDiagnostic[] = [];
      try {
        for (const [name,file] of inputs.files) {
          const filePath = join(tmpDir, name);
          mkdirSync(dirname(filePath),{recursive:true});
          writeFileSync(filePath, file.content, "utf8");
        }
        for (const file of files) {
          const filePath = join(tmpDir, file.name);
          const outPath = join(tmpDir, `${file.name}.dtb`);
          const args = ["-I", "dts", "-O", "dtb", "-o", outPath, ...(isOverlayFile(file) ? ["-@"] : []), filePath];

          const result = await runProcess(spawnFn, dtcPath, args, { cwd: tmpDir, env: minimalEnv() }, timeoutMs);

          if (result.timedOut) {
            diagnostics.push({ file: file.name, severity: "error", message: "dtc validation timed out." });
            continue;
          }
          if (result.spawnError) {
            diagnostics.push({
              file: file.name,
              severity: "error",
              message: `Failed to run dtc: ${result.spawnError.message}`
            });
            continue;
          }

          const parsed = parseDtcStderr(result.stderr);
          diagnostics.push(...parsed);
          // Real dtc syntax failures often look like "Error: file:line.col-col syntax error"
          // without the "severity: message" shape parseDtcStderr expects. Honor exit codes.
          if (result.code !== 0 && !parsed.some((diagnostic) => diagnostic.severity === "error")) {
            diagnostics.push({
              file: file.name,
              severity: "error",
              message: result.stderr.trim() || `dtc exited with code ${result.code}.`
            });
          }
        }
      } finally {
        rmSync(tmpDir, { recursive: true, force: true });
      }

      const ok = mode === "warn" ? true : !diagnostics.some((diagnostic) => diagnostic.severity === "error");

      return { ok, mode, compiler: "dtc", diagnostics };
    }
  };
}
