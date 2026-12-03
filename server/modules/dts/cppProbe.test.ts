import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pinnedDtsPreprocessor, prepareDtsSources, probeDtsPreprocessor } from "./cppSources";
import { requirePinnedDtsPreprocessor } from "../../../scripts/bootstrap-dts-toolchain";

describe("preprocessing sandbox probe diagnostics", () => {
  const originalPath = process.env.PATH;
  const directory = mkdtempSync(join(tmpdir(), "dts-probe-"));
  afterEach(() => { process.env.PATH = originalPath; rmSync(directory, { recursive: true, force: true }); });

  it("identifies the failed check without exposing Docker output", async () => {
    writeFileSync(join(directory, "docker"), '#!/bin/sh\nif [ "$1" = image ]; then echo linux/amd64; else echo secret >&2; exit 1; fi\n');
    chmodSync(join(directory, "docker"), 0o755);
    process.env.PATH = directory;
    const result = await probeDtsPreprocessor();
    expect(result).toMatchObject({ available: false, diagnostic: "docker-info:exit-nonzero" });
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("distinguishes a timed-out image inspection", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dts-probe-timeout-"));
    try {
      writeFileSync(join(dir, "docker"), "#!/bin/sh\nwhile :; do :; done\n");
      chmodSync(join(dir, "docker"), 0o755);
      process.env.PATH = dir;
      expect(await probeDtsPreprocessor()).toMatchObject({ available: false, diagnostic: "image-inspect:timeout" });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 8000);

  it("keeps the runtime deadline while allowing a slow, valid bootstrap probe", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dts-probe-slow-"));
    try {
      writeFileSync(join(dir, "docker"), '#!/bin/sh\nif [ "$1" = image ]; then echo linux/amd64; else /bin/sleep 6; echo "true true true"; fi\n');
      chmodSync(join(dir, "docker"), 0o755);
      process.env.PATH = dir;
      expect(await probeDtsPreprocessor()).toMatchObject({ available: false, diagnostic: "docker-info:timeout" });
      await expect(requirePinnedDtsPreprocessor()).resolves.toBeUndefined();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 22000);

  it("refuses bootstrap when a resource limit is missing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dts-probe-limits-"));
    try {
      writeFileSync(join(dir, "docker"), '#!/bin/sh\nif [ "$1" = image ]; then echo linux/amd64; else echo "true false true"; fi\n');
      chmodSync(join(dir, "docker"), 0o755);
      process.env.PATH = dir;
      await expect(requirePinnedDtsPreprocessor()).rejects.toThrow("docker-info:unexpected-result");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("bounds bootstrap when Docker info never finishes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dts-probe-hang-"));
    const marker = join(dir, "started");
    try {
      writeFileSync(join(dir, "docker"), `#!/bin/sh\nif [ "$1" = image ]; then echo linux/amd64; else /usr/bin/touch '${marker}'; exec /bin/sleep 120; fi\n`);
      chmodSync(join(dir, "docker"), 0o755);
      process.env.PATH = dir;
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const result = requirePinnedDtsPreprocessor();
      const rejected = expect(result).rejects.toThrow("docker-info:timeout");
      const deadline = Date.now() + 3000;
      while (!existsSync(marker) && Date.now() < deadline) await new Promise(resolve => setImmediate(resolve));
      expect(existsSync(marker)).toBe(true);
      let settled = false;
      void result.then(() => { settled = true; }, () => { settled = true; });
      await vi.advanceTimersByTimeAsync(29_999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await rejected;
    } finally { vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }); }
  });
});

it.each([
  { platform: "darwin", compilerExit: 0, cleanupExit: 0, error: null, checkRecovery: true },
  { platform: "linux", compilerExit: 0, cleanupExit: 0, error: null },
  { platform: "darwin", compilerExit: 137, cleanupExit: 0, error: "preprocess-limit" },
  { platform: "linux", compilerExit: 137, cleanupExit: 0, error: "preprocess-limit" },
  { platform: "darwin", compilerExit: 0, cleanupExit: 1, error: "preprocess-failed", preview: true },
  { platform: "darwin", compilerExit: 137, cleanupExit: 1, error: "preprocess-limit" },
  { platform: "darwin", compilerExit: 0, cleanupExit: 0, launchExit: 125, error: "preprocess-failed" },
  { platform: "darwin", compilerExit: 0, cleanupExit: 0, launchExit: 1, error: "preprocess-failed", preview: true },
  { platform: "linux", compilerExit: 1, cleanupExit: 0, error: "preprocess-failed", preview: true },
])("runs and cleans up CPP on $platform (compiler $compilerExit, cleanup $cleanupExit, expected $error)", async ({ platform, compilerExit, cleanupExit, error, checkRecovery, launchExit = 0, preview = false }) => {
  const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform")!;
  const originalPath = process.env.PATH;
  const dir = mkdtempSync(join(tmpdir(), "dts-cleanup-"));
  const callsFile = join(dir, "calls");
  const orphanId = "a".repeat(64);
  const orphanName = "wiseeff-cpp-abcd0000-abcd-abcd-abcd-abcd00000000";
  const image = pinnedDtsPreprocessor().image;
  try {
    const previous = checkRecovery ? spawnSync(process.execPath, ["-e", "process.kill(process.pid, 'SIGKILL')"]) : null;
    if (checkRecovery) expect(previous).toMatchObject({ signal: "SIGKILL" });
    writeFileSync(join(dir, "docker"), `#!/bin/sh
case "$1" in
  image) echo linux/amd64 ;;
  info) echo "true true true" ;;
  ps)
    ${checkRecovery ? `[ "$5" = status=exited ] && [ "$9" = status=created ] || exit 1
    scope=${"$"}{7#label=wiseeff.dts.cpp.macos-cleanup-scope=}
    printf '%s\\t%s\\t%s\\t%s\\t%s\\n' '${orphanId}' '${orphanName}' '${image}' '${previous?.pid}' "$scope"
    printf '%s\\t%s\\t%s\\t%s\\t%s\\n' '${"b".repeat(64)}' '${orphanName}' '${image}' '${process.pid}' "$scope"
    printf '%s\\t%s\\t%s\\t%s\\t%s\\n' '${"c".repeat(64)}' '${orphanName}' 'different-image' '${previous?.pid}' "$scope"
    printf '%s\\t%s\\t%s\\t%s\\t%s\\n' '${"d".repeat(64)}' '${orphanName}' '${image}' '${previous?.pid}' 'different-scope'
    printf '%s\\t%s\\t%s\\t%s\\t%s\\n' '${"e".repeat(64)}' 'other-container' '${image}' '${previous?.pid}' "$scope"` : ":"}
    ;;
  run|exec)
    printf '%s\\n' "$*" >> '${callsFile}'
    if [ "$1" = run ] && [ "$2" = -d ]; then
      if [ ${launchExit} -ne 0 ]; then echo "board.dts:1:1: error: startup diagnostic" >&2; fi
      exit ${launchExit}
    fi
    printf '%s\\n' '# 2 "board.dts"' '/ {};'
    if [ ${compilerExit} -ne 0 ]; then echo "original compiler diagnostic" >&2; fi
    exit ${compilerExit}
    ;;
  rm)
    printf '%s\\n' "$*" >> '${callsFile}'
    exit ${cleanupExit}
    ;;
esac
`, { mode: 0o755 });
    Object.defineProperty(process, "platform", { value: platform });
    process.env.PATH = dir;
    const files = new Map([["board.dts", { fileVersionId: "board-v1", content: "#define UNUSED 1\n/ {};\n" }]]);
    if (preview) files.set("overlay.dts", { fileVersionId: "overlay-v1", content: "/ {};" });
    const onDiagnostic = vi.fn();
    const result = prepareDtsSources({ entryFile: "board.dts", overlayOrder: preview ? ["overlay.dts"] : [],
      includeSearchPaths: [], files }, preview ? onDiagnostic : undefined);
    if (error) await expect(result).rejects.toMatchObject({ code: error });
    else await expect(result).resolves.toMatchObject({ receipt: { schemaVersion: "dts-cpp/v1" } });
    if (compilerExit) await expect(result).rejects.toThrow("original compiler diagnostic");
    if (launchExit) await expect(result).rejects.toThrow("startup diagnostic");
    if (cleanupExit) await expect(result).rejects.toThrow("临时预处理容器清理失败");
    expect(onDiagnostic).not.toHaveBeenCalled();

    const calls = readFileSync(callsFile, "utf8").trim().split("\n");
    const runs = calls.filter(call => call.startsWith("run ")).map(call => call.split(" "));
    expect(runs).toHaveLength(error ? 1 : 2);
    const names = runs.map(args => {
      expect(args.includes("--rm")).toBe(platform === "linux");
      expect(args.includes("-d")).toBe(platform === "darwin");
      expect(args).toEqual(expect.arrayContaining(["--network=none", "--read-only", "--pids-limit=8", "--memory=512m", "--memory-swap=512m", image]));
      if (platform === "darwin") expect(args.slice(-3)).toEqual(["--entrypoint=/bin/sleep", image, "10"]);
      else expect(args[args.indexOf(image) - 1]).toBe("--entrypoint=/usr/bin/timeout");
      const name = args[args.indexOf("--name") + 1];
      expect(name).toMatch(/^wiseeff-cpp-/u);
      return name;
    });
    expect(new Set(names).size).toBe(runs.length);
    const execs = calls.filter(call => call.startsWith("exec ")).map(call => call.split(" "));
    expect(execs).toHaveLength(platform === "darwin" && !launchExit ? names.length : 0);
    const compilers = platform === "darwin" ? execs.map((args, index) => {
      expect(args.slice(0, 3)).toEqual(["exec", names[index], "/usr/bin/timeout"]);
      return args.slice(3);
    }) : runs.map(args => args.slice(args.indexOf(image) + 1));
    for (const [index, args] of compilers.entries()) {
      expect(args.slice(0, 4)).toEqual(["--signal=KILL", "5s", "/usr/local/bin/gcc", "-E"]);
      expect(args.at(-1)).toBe("./board.dts");
      expect(args.includes("-fdirectives-only")).toBe(index === 0);
    }
    expect(calls.filter(call => call.startsWith("rm "))).toEqual([
      ...(checkRecovery ? [`rm ${orphanId}`] : []),
      ...(platform === "darwin" || compilerExit !== 0 ? names.map(name => `rm --force ${name}`) : []),
    ]);
  } finally {
    Object.defineProperty(process, "platform", platformDescriptor);
    process.env.PATH = originalPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

it("shares the macOS startup and compiler client deadline", async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const dir = mkdtempSync(join(tmpdir(), "dts-cpp-deadline-"));
  const started = join(dir, "started"), release = join(dir, "release"), executing = join(dir, "executing"), cleaned = join(dir, "cleaned");
  const originalPath = process.env.PATH;
  const waitForFile = async (file: string) => {
    const deadline = performance.now() + 3000;
    while (!existsSync(file) && performance.now() < deadline) await new Promise(resolve => setImmediate(resolve));
    expect(existsSync(file)).toBe(true);
  };
  try {
    writeFileSync(join(dir, "docker"), `#!/bin/sh
case "$1" in
  image) echo linux/amd64 ;;
  info) echo "true true true" ;;
  run) /usr/bin/touch '${started}'; while [ ! -f '${release}' ]; do /bin/sleep .01; done ;;
  exec) /usr/bin/touch '${executing}'; exec /bin/sleep 120 ;;
  rm) /usr/bin/touch '${cleaned}' ;;
esac
`, { mode: 0o755 });
    Object.defineProperty(process, "platform", { value: "darwin" });
    process.env.PATH = dir;
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const result = prepareDtsSources({
      entryFile: "board.dts", overlayOrder: [], includeSearchPaths: [],
      files: new Map([["board.dts", { fileVersionId: "board-v1", content: "#define UNUSED 1\n/ {};\n" }]]),
    });
    const rejected = expect(result).rejects.toMatchObject({ code: "preprocess-limit" });
    await waitForFile(started);
    await vi.advanceTimersByTimeAsync(8000);
    writeFileSync(release, "");
    await waitForFile(executing);
    await vi.advanceTimersByTimeAsync(1999);
    expect(existsSync(cleaned)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await rejected;
    expect(existsSync(cleaned)).toBe(true);
  } finally {
    vi.useRealTimers();
    Object.defineProperty(process, "platform", platform);
    process.env.PATH = originalPath;
    rmSync(dir, { recursive: true, force: true });
  }
});
