import type { DtsCompilationResult } from "./dtsToolchain";
import type { PreparedDtsSources } from "../dts/cppSources";
import { reportDtsStage } from "./dtsProgress";

export class DtsCacheMiss extends Error {}

// structuredClone turns a Buffer into a Uint8Array. Never share writable
// binary storage between the cache, simultaneous callers or later reads.
function copyResult({ effectiveDtb, ...metadata }: DtsCompilationResult): DtsCompilationResult {
  return { ...structuredClone(metadata), ...(effectiveDtb && { effectiveDtb: Buffer.from(effectiveDtb) }) };
}

/** Only native compiler evidence is reusable. Authorization, Catalog checks,
 * warning acknowledgement, release gates and audits remain request-owned. */
export class DtsValidationCache {
  private readonly preparing = new Map<string, Promise<PreparedDtsSources | null>>();
  private readonly running = new Map<string, Promise<DtsCompilationResult>>();
  private readonly completed = new Map<string, { value: DtsCompilationResult; bytes: number; expires: number }>();
  private bytes = 0;

  constructor(
    private readonly maxEntries = 64,
    private readonly maxBytes = 16 * 1024 * 1024,
    private readonly ttlMs = 30 * 60_000
  ) {}

  // The sandbox permits only one CPP operation. Simultaneous validations
  // of the same input share that work, but no expanded sources are retained.
  async prepare(key: string, work: () => Promise<PreparedDtsSources | null>) {
    const pending = this.preparing.get(key);
    if (pending) return pending;
    const result = work();
    this.preparing.set(key, result);
    try { return await result; }
    finally { this.preparing.delete(key); }
  }

  private drop(key: string) {
    const previous = this.completed.get(key);
    if (previous) {
      this.completed.delete(key);
      this.bytes -= previous.bytes;
    }
  }

  private remember(key: string, value: DtsCompilationResult) {
    if (!value.ok || value.mode !== "release" || value.failureCode || !value.artifacts.effectiveDtbSha256
      || !value.artifacts.baseDtbSha256 || value.diagnostics.some(row => row.severity === "error")) return;
    const { effectiveDtb, ...metadata } = value;
    const bytes = Buffer.byteLength(JSON.stringify(metadata)) + (effectiveDtb?.byteLength ?? 0);
    if (bytes > this.maxBytes) return;
    while (this.completed.size && (this.completed.size >= this.maxEntries || this.bytes + bytes > this.maxBytes))
      this.drop(this.completed.keys().next().value!);
    this.completed.set(key, { value: copyResult(value), bytes, expires: performance.now() + this.ttlMs });
    this.bytes += bytes;
  }

  async run(key: string, compile?: () => Promise<DtsCompilationResult>): Promise<DtsCompilationResult> {
    const previous = this.completed.get(key);
    if (previous && previous.expires > performance.now()) {
      this.completed.delete(key);
      this.completed.set(key, previous);
      reportDtsStage("cache", { hit: 1 });
      return copyResult(previous.value);
    }
    this.drop(key);
    // Background reads must never wait behind a compiler or start one.
    if (!compile) throw new DtsCacheMiss();
    const pending = this.running.get(key);
    if (pending) {
      reportDtsStage("cache", { joined: 1 });
      return copyResult(await pending);
    }
    const result = Promise.resolve().then(compile);
    this.running.set(key, result);
    try {
      const value = await result;
      this.remember(key, value);
      return copyResult(value);
    } finally {
      this.running.delete(key);
    }
  }
}
