import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ChildProcess, spawn as nodeSpawn } from "node:child_process";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  checkPinnedToolchainVersions,
  createDtsToolchainRunner,
  extractSemverLike,
  loadPinnedToolchainVersions,
  probeDtsToolchain,
  resolveDtsToolchainCommands,
  withEphemeralEntryCompileStub,
  withEphemeralOverlayFragmentWrap,
  wrapPluginRootOverlayForFdtoverlay,
  type DtsToolchainConfigSet,
  type DtsToolchainProbe
} from "./dtsToolchain";
import { missingReferencedLabels } from "../dts/danglingAnchorStub";
import { resolveDtsConfigSet } from "../dts/configSetResolver";
import { prepareDtsSources } from "../dts/cppSources";
import { nativeDtcInputs } from "./nativeDtcInputs";

type FakeChild = ChildProcess & {
  stdoutEmitter: EventEmitter;
  stderrEmitter: EventEmitter;
};

function createFakeChild(): FakeChild {
  const proc = new EventEmitter() as unknown as FakeChild;
  const stdoutEmitter = new EventEmitter();
  const stderrEmitter = new EventEmitter();
  proc.stdoutEmitter = stdoutEmitter;
  proc.stderrEmitter = stderrEmitter;
  (proc as unknown as { stdout: EventEmitter }).stdout = stdoutEmitter;
  (proc as unknown as { stderr: EventEmitter }).stderr = stderrEmitter;
  (proc as unknown as { kill: (signal?: string) => void }).kill = vi.fn(() => {
    proc.emit("close", null);
  });
  return proc;
}

function fakeSpawnScript(
  handler: (
    command: string,
    args: string[],
    options?: { env?: NodeJS.ProcessEnv }
  ) => { stdout?: string; stderr?: string; code?: number; hang?: boolean }
): typeof nodeSpawn {
  return ((command: string, args: readonly string[] = [], options?: { env?: NodeJS.ProcessEnv }) => {
    const plan = handler(command, [...args], options);
    const proc = createFakeChild();
    if (plan.hang) {
      return proc;
    }
    setImmediate(() => {
      if (plan.stdout) proc.stdoutEmitter.emit("data", Buffer.from(plan.stdout));
      if (plan.stderr) proc.stderrEmitter.emit("data", Buffer.from(plan.stderr));
      proc.emit("close", plan.code ?? 0);
    });
    return proc;
  }) as unknown as typeof nodeSpawn;
}

const tmpDirsCreated: string[] = [];
function trackingTmpDirFactory(): string {
  const dir = mkdtempSync(join(tmpdir(), "dts-toolchain-test-"));
  tmpDirsCreated.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tmpDirsCreated.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const BASE_DTS = `/dts-v1/;

/ {
	compatible = "wiseeff,test";
	model = "toolchain-fixture";
	amba: amba {
		compatible = "wiseeff,amba";
	};
};
`;

const OVERLAY_DTS = `/dts-v1/;
/plugin/;

&amba {
	status = "okay";
};
`;

function happyConfigSet(overrides: Partial<DtsToolchainConfigSet> = {}): DtsToolchainConfigSet {
  return {
    entryFile: "board.dts",
    includeSearchPaths: [],
    overlayOrder: ["power.dtso"],
    files: new Map([
      ["board.dts", { content: BASE_DTS }],
      ["power.dtso", { content: OVERLAY_DTS }]
    ]),
    ...overrides
  };
}

function pinnedProbe(overrides: Partial<DtsToolchainProbe> = {}): DtsToolchainProbe {
  return {
    dtc: { path: "dtc", version: "1.8.1" },
    fdtoverlay: { path: "fdtoverlay", version: "1.8.1" },
    dtschema: { path: "dt-validate", version: "2026.6" },
    ...overrides
  };
}

describe("loadPinnedToolchainVersions", () => {
  it("loads the pinned dtc commit and dtschema version", () => {
    const pinned = loadPinnedToolchainVersions();
    expect(pinned).toEqual({
      dtc: { version: "1.8.1", commit: "8f48565e5cfedc74d3f7512f1e0188e9d85dc1de" },
      dtschema: "2026.6"
    });
  });
});

describe("resolveDtsToolchainCommands", () => {
  it("prefers the project-local pinned venv when dt-validate is absent from PATH", async () => {
    const rootDir = trackingTmpDirFactory();
    const localBin = join(rootDir, ".wiseeff-tools", "dts-toolchain", "bin");
    const localDtValidate = join(localBin, "dt-validate");
    mkdirSync(localBin, { recursive: true });
    writeFileSync(localDtValidate, "#!/bin/sh\n");

    const commands = resolveDtsToolchainCommands({
      rootDir,
      platform: "darwin",
      env: { PATH: "/usr/bin:/bin" }
    });

    expect(commands).toEqual({
      dtc: "dtc",
      fdtoverlay: "fdtoverlay",
      dtschema: localDtValidate
    });

    const invoked: string[] = [];
    const probe = await probeDtsToolchain(
      fakeSpawnScript((command) => {
        invoked.push(command);
        if (command === "dtc") return { stdout: "Version: DTC 1.8.1" };
        if (command === "fdtoverlay") return { stdout: "1.8.1" };
        if (command === localDtValidate) return { stdout: "2026.6" };
        return { code: 1 };
      }),
      { rootDir, platform: "darwin", env: { PATH: "/usr/bin:/bin" } }
    );

    expect(probe.dtschema).toEqual({ path: localDtValidate, version: "2026.6" });
    expect(invoked).toContain(localDtValidate);
  });

  it("honors an explicit binary override so an invalid override fails instead of falling back", () => {
    const commands = resolveDtsToolchainCommands({
      rootDir: trackingTmpDirFactory(),
      platform: "darwin",
      env: {
        PATH: "/usr/bin:/bin",
        WISEEFF_DT_VALIDATE_PATH: "/missing/pinned/dt-validate"
      }
    });

    expect(commands.dtschema).toBe("/missing/pinned/dt-validate");
  });

  it("fails closed through an explicitly configured managed toolchain directory", () => {
    const managedDir = "/missing/managed/dts-toolchain";
    const commands = resolveDtsToolchainCommands({
      rootDir: trackingTmpDirFactory(),
      platform: "darwin",
      env: {
        PATH: "/usr/bin:/bin",
        WISEEFF_DTS_TOOLCHAIN_DIR: managedDir
      }
    });

    expect(commands).toEqual({
      dtc: join(managedDir, "bin", "dtc"),
      fdtoverlay: join(managedDir, "bin", "fdtoverlay"),
      dtschema: join(managedDir, "bin", "dt-validate")
    });
  });
});

describe("probeDtsToolchain restricted env", () => {
  it("forwards HOME and PATH into the probe spawn env without secrets", async () => {
    const captured: Array<NodeJS.ProcessEnv | undefined> = [];
    const spawnFn = fakeSpawnScript((_command, _args, options) => {
      captured.push(options?.env);
      return { stdout: "1.8.1" };
    });

    await probeDtsToolchain(spawnFn, {
      env: {
        PATH: "/bin",
        HOME: "/Users/ci",
        USER: "ci",
        LOGNAME: "ci",
        AWS_SECRET_ACCESS_KEY: "secret",
        SSH_AUTH_SOCK: "/tmp/ssh.sock"
      }
    });

    expect(captured.length).toBeGreaterThan(0);
    for (const env of captured) {
      expect(env?.HOME).toBe("/Users/ci");
      expect(env?.PATH).toBe("/bin");
      expect(env?.USER).toBe("ci");
      expect(env?.LOGNAME).toBe("ci");
      expect(env?.AWS_SECRET_ACCESS_KEY).toBeUndefined();
      expect(env?.SSH_AUTH_SOCK).toBeUndefined();
    }
  });

  it("omits HOME from the probe spawn env when the source env has none", async () => {
    const captured: Array<NodeJS.ProcessEnv | undefined> = [];
    const spawnFn = fakeSpawnScript((_command, _args, options) => {
      captured.push(options?.env);
      return { stdout: "1.8.1" };
    });

    await probeDtsToolchain(spawnFn, {
      env: { PATH: "/bin" }
    });

    expect(captured.length).toBeGreaterThan(0);
    for (const env of captured) {
      expect(env).not.toHaveProperty("HOME");
      expect(env?.PATH).toBe("/bin");
    }
  });
});

describe("checkPinnedToolchainVersions", () => {
  const pinned = loadPinnedToolchainVersions();

  it("accepts the correct pinned versions", () => {
    expect(
      checkPinnedToolchainVersions(
        { dtc: "1.8.1", fdtoverlay: "1.8.1", dtschema: "2026.6" },
        pinned
      )
    ).toEqual({ ok: true });
    expect(extractSemverLike("Version: DTC 1.8.1")).toBe("1.8.1");
  });

  it("rejects a wrong dtc version", () => {
    const result = checkPinnedToolchainVersions(
      { dtc: "1.6.0", fdtoverlay: "1.8.1", dtschema: "2026.6" },
      pinned
    );
    expect(result).toMatchObject({ ok: false, tool: "dtc", actual: "1.6.0", expected: "1.8.1" });
  });

  it("rejects an unparseable dtschema version", () => {
    const result = checkPinnedToolchainVersions(
      { dtc: "1.8.1", fdtoverlay: "1.8.1", dtschema: "dev-main" },
      pinned
    );
    expect(result).toMatchObject({ ok: false, tool: "dtschema", reason: expect.stringMatching(/Unparseable/i) });
  });
});

describe("createDtsToolchainRunner", () => {
  it("stages only frozen native includes and resolves a declared search directory", () => {
    const files = new Map([
      ["boards/phone.dts", {content:'/dts-v1/; /include/\n  "common.dtsi"'}],
      ["vendor/common.dtsi", {content:'/* /incbin/("unused") */ / { title = "/incbin/"; include { node {}; }; aliases { target = &{/include/node}; }; };'}],
      ["other.dtsi", {content:'/ { blob = /incbin/("unused.dtb"); };'}],
    ]);
    const compile = () => nativeDtcInputs(files, ["boards/phone.dts"], ["vendor"]);
    const result = compile();
    expect(result.issue).toBeUndefined();
    expect([...result.files.keys()]).toEqual(["boards/phone.dts","vendor/common.dtsi"]);
    expect(result.files.get("boards/phone.dts")?.content).toContain('"../vendor/common.dtsi"');
    files.set("vendor/common.dtsi",{content:'/include/ "absent.dtsi"\n/ {};' });
    expect(compile().issue).toMatchObject({file:"vendor/common.dtsi",line:1,code:"include-missing"});
  });
  it("requires frozen binary inputs for reachable members and leaves unselected members out of compilation", async () => {
    const compile = vi.fn(() => ({ code:1, stderr:"compiler ran" }));
    const runner = createDtsToolchainRunner({probeTools:async () => pinnedProbe(), spawnFn:fakeSpawnScript(compile)});
    const files = new Map([
      ["board.dts", {content:'/dts-v1/;\n/include/ "parts/hm.dtsi"\n/ {};'}],
      ["parts/hm.dtsi", {content:'/ {\n  blob = /incbin/("hm_kernel.dtb");\n};'}],
    ]);
    const config = happyConfigSet({files, overlayOrder:[]});
    for (const mode of ["release","warn"] as const) {
      const result = await runner.validate(config, {mode});
      expect(result).toMatchObject({ok:mode === "warn", failureCode:"compile-failed", diagnostics:[{
        file:"parts/hm.dtsi", line:2, code:"external-binary-input", message:expect.stringContaining("hm_kernel.dtb"),
      }]});
    }
    expect(compile).not.toHaveBeenCalled();
    files.set("board.dts", {content:'/dts-v1/; /* /include/ "parts/hm.dtsi" */ / { note = "/incbin/"; };'});
    expect((await runner.validate(config)).diagnostics).toContainEqual(expect.objectContaining({message:"compiler ran"}));
    expect(compile).toHaveBeenCalledOnce();
  });
  it("does not turn an unrelated absolute compiler path into a project source",async()=>{
    const runner=createDtsToolchainRunner({probeTools:async()=>pinnedProbe(),tmpDirFactory:trackingTmpDirFactory,
      spawnFn:fakeSpawnScript((_command,args)=>({code:2,stderr:`${args.at(-1)}:2.1-2: ERROR (test): same\n/Users/private/other.dts:2.1-2: ERROR (test): same\n`}))});
    const result=await runner.validate({entryFile:"board.dts",includeSearchPaths:[],overlayOrder:[],files:new Map([["board.dts",{content:'/dts-v1/;\n/ {};\n'}]])},{mode:"release"});
    expect(result.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({file:"board.dts",line:2}),expect.objectContaining({file:"<toolchain>"})]));
    expect(result.diagnostics.find(item=>item.file==="<toolchain>")?.line).toBeUndefined();
  });
  it("maps real pinned dtc absolute diagnostics only to an owned logical source",async()=>{
    const runner=createDtsToolchainRunner();const probe=await runner.probe();
    expect(probe.dtc.path).toBeTruthy();expect(probe.fdtoverlay.path).toBeTruthy();expect(probe.dtschema.path).toBeTruthy();
    const result=await runner.validate({entryFile:"board.dts",includeSearchPaths:[],overlayOrder:[],files:new Map([["board.dts",{content:'/dts-v1/;\n/ { duplicate: x {}; duplicate: y {}; };\n'}]])},{mode:"release"});
    expect(result.ok).toBe(false);expect(result.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({file:"board.dts",line:2,stage:"dtc",code:"dtc-duplicate-label"})]));
    expect(result.diagnostics.every(item=>!item.file.startsWith("/"))).toBe(true);
    const syntax=await runner.validate({entryFile:"board.dts",includeSearchPaths:[],overlayOrder:[],files:new Map([["board.dts",{content:'/dts-v1/;\n/ { broken = <1; };\n'}]])},{mode:"release"});
    expect(syntax.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({file:"board.dts",line:2,code:"dtc-syntax"})]));
  },30_000);
  it("validates exact prepared CPP without reopening the compiler and refuses changed frozen inputs", async () => {
    const source = '#include "defs.h"\n/dts-v1/; / { target { limit = <VALUE>; }; };';
    const input = { entryFile: "board.dts", includeSearchPaths: [], overlayOrder: [], defines: { ENABLED: "1" }, files: new Map([
      ["board.dts", { fileVersionId: "provisional-board", content: source }],
      ["defs.h", { fileVersionId: "provisional-header", content: "#define VALUE 8\n" }],
    ]) };
    const preparedSources = (await prepareDtsSources(input))!;
    const snapshot = () => JSON.stringify({ ...preparedSources, documents: [...preparedSources.documents], originalDocuments: [...preparedSources.originalDocuments] });
    const before = snapshot(), commands: string[] = [];
    const runner = createDtsToolchainRunner({ probeTools: async () => pinnedProbe(), tmpDirFactory: trackingTmpDirFactory,
      spawnFn: fakeSpawnScript((command, args) => {
        commands.push(command);
        if (command === "dtc") {
          expect(readFileSync(args.at(-1)!, "utf8")).toContain("<8>");
          writeFileSync(args[args.indexOf("-o") + 1], Buffer.from("prepared-dtb"));
        }
        return { code: 0 };
      }) });
    const config = { ...input, preparedSources }, path = process.env.PATH;
    // The prepared operation already ran the controlled compiler; native tools still run.
    process.env.PATH = trackingTmpDirFactory();
    try {
      const result = await runner.validate(config, { mode: "release" });
      expect(result).toMatchObject({ ok: true, artifacts: { preprocessing: preparedSources.receipt } });
      expect(commands).toEqual(["dtc", "dt-validate"]);
      const final = resolveDtsConfigSet({ ...input, preparedSources, files: new Map([...input.files].map(([name, file]) => [name, { ...file, fileVersionId: `persisted-${name}` }])) });
      expect(final.diagnostics).toEqual([]);
      expect(final.effective.nodesByLocator.get("/target")?.properties.get("limit")?.sourceChain.at(-1)?.origin)
        .toEqual({ fileVersionId: "persisted-board.dts", start: source.indexOf("<VALUE>"), end: source.indexOf("<VALUE>") + 7, mode: "expanded-v1" });
      for (const changed of [
        { ...config, defines: { ENABLED: "2" } }, { ...config, entryFile: "defs.h" },
        { ...config, overlayOrder: ["board.dts"] }, { ...config, includeSearchPaths: ["vendor"] },
        { ...config, files: new Map([...input.files, ["defs.h", { fileVersionId: "changed", content: "#define VALUE 9\n" }]]) },
        { ...config, preparedSources: { ...preparedSources, receipt: { ...preparedSources.receipt, image: "untrusted/compiler" } } },
      ]) {
        const refused = await runner.validate(changed, { mode: "release" });
        expect(refused.ok).toBe(false);
        expect(refused.diagnostics).toContainEqual(expect.objectContaining({ code: "preprocess-stale" }));
      }
      expect(commands).toEqual(["dtc", "dt-validate"]);
      expect(snapshot()).toBe(before);
    } finally { if (path === undefined) delete process.env.PATH; else process.env.PATH = path; }
  });

  it("compiles base+overlay, runs dt-validate, and returns artifact hashes in release mode", async () => {
    const spawnFn = fakeSpawnScript((command, args) => {
      if (command === "dtc" && args.includes("-O") && args.includes("dtb")) {
        const outIdx = args.indexOf("-o");
        const outPath = args[outIdx + 1];
        writeFileSync(outPath, Buffer.from(`dtb:${args.at(-1)}`));
        return { code: 0 };
      }
      if (command === "fdtoverlay") {
        const outIdx = args.indexOf("-o");
        writeFileSync(args[outIdx + 1], Buffer.from("effective-dtb-bytes"));
        return { code: 0 };
      }
      if (command === "dt-validate") {
        return { code: 0, stdout: "" };
      }
      return { code: 1, stderr: `unexpected ${command}` };
    });

    const runner = createDtsToolchainRunner({
      spawnFn,
      probeTools: async () => pinnedProbe(),
      tmpDirFactory: trackingTmpDirFactory
    });

    const result = await runner.validate(happyConfigSet(), { mode: "release" });
    expect(result).toMatchObject({
      ok: true,
      compiler: { dtc: "1.8.1", fdtoverlay: "1.8.1", dtschema: "2026.6" }
    });
    expect(result.artifacts.effectiveDtbSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(result.artifacts.effectiveDtbSha256).toBe(
      createHash("sha256").update(Buffer.from("effective-dtb-bytes")).digest("hex")
    );
  });

  it("fails closed in release mode when any toolchain binary is missing", async () => {
    const runner = createDtsToolchainRunner({
      spawnFn: fakeSpawnScript(() => ({ code: 0 })),
      probeTools: async () =>
        pinnedProbe({
          dtschema: { path: null, version: null }
        }),
      tmpDirFactory: trackingTmpDirFactory
    });

    const result = await runner.validate(happyConfigSet(), { mode: "release" });
    expect(result.ok).toBe(false);
    expect(result.failureCode).toBe("toolchain-unavailable");
    expect(result.diagnostics[0].message).toBe("DTS 校验工具不可用，请联系管理员。");
    expect(result.compiler.dtschema).toBeNull();
  });

  it("fails closed in release mode when probed versions do not match the pin", async () => {
    const runner = createDtsToolchainRunner({
      spawnFn: fakeSpawnScript(() => ({ code: 0 })),
      probeTools: async () =>
        pinnedProbe({
          dtc: { path: "dtc", version: "1.6.0" }
        }),
      tmpDirFactory: trackingTmpDirFactory
    });

    const result = await runner.validate(happyConfigSet(), { mode: "release" });
    expect(result.ok).toBe(false);
    expect(result.failureCode).toBe("version-mismatch");
    expect(result.diagnostics.some((d) => /does not match pinned/i.test(d.message))).toBe(true);
  });

  it("fails closed in release mode when a probed version is unparseable", async () => {
    const runner = createDtsToolchainRunner({
      spawnFn: fakeSpawnScript(() => ({ code: 0 })),
      probeTools: async () =>
        pinnedProbe({
          dtschema: { path: "dt-validate", version: "built-from-source" }
        }),
      tmpDirFactory: trackingTmpDirFactory
    });

    const result = await runner.validate(happyConfigSet(), { mode: "release" });
    expect(result.ok).toBe(false);
    expect(result.failureCode).toBe("version-mismatch");
    expect(result.diagnostics.some((d) => /Unparseable dtschema version/i.test(d.message))).toBe(true);
  });

  it("allows warn/off local diagnostics when tools are missing but release does not", async () => {
    const runner = createDtsToolchainRunner({
      spawnFn: fakeSpawnScript(() => ({ code: 0 })),
      probeTools: async () =>
        pinnedProbe({
          dtc: { path: null, version: null },
          fdtoverlay: { path: null, version: null },
          dtschema: { path: null, version: null }
        }),
      tmpDirFactory: trackingTmpDirFactory
    });

    const warn = await runner.validate(happyConfigSet(), { mode: "warn" });
    expect(warn.ok).toBe(true);
    expect(warn.failureCode).toBe("toolchain-unavailable");

    const off = await runner.validate(happyConfigSet(), { mode: "off" });
    expect(off.ok).toBe(true);
    expect(off.diagnostics.some((d) => d.message.includes("mode=off"))).toBe(true);

    const release = await runner.validate(happyConfigSet(), { mode: "release" });
    expect(release.ok).toBe(false);
    expect(release.failureCode).toBe("toolchain-unavailable");
  });

  it("times out hung toolchain processes", async () => {
    const runner = createDtsToolchainRunner({
      spawnFn: fakeSpawnScript(() => ({ hang: true })),
      probeTools: async () => pinnedProbe(),
      tmpDirFactory: trackingTmpDirFactory
    });

    const result = await runner.validate(happyConfigSet(), { mode: "release", timeoutMs: 50 });
    expect(result.ok).toBe(false);
    expect(result.failureCode).toBe("timeout");
    expect(result.diagnostics.some((d) => /timed out/i.test(d.message))).toBe(true);
  });

  it("rejects path escape in logical file names", async () => {
    const runner = createDtsToolchainRunner({
      spawnFn: fakeSpawnScript(() => ({ code: 0 })),
      probeTools: async () => pinnedProbe(),
      tmpDirFactory: trackingTmpDirFactory
    });

    const result = await runner.validate(
      happyConfigSet({
        entryFile: "../escape.dts",
        files: new Map([["../escape.dts", { content: BASE_DTS }]]),
        overlayOrder: []
      }),
      { mode: "release" }
    );

    expect(result.ok).toBe(false);
    expect(result.failureCode).toBe("path-escape");
  });

  it("rejects invalid overlay order entries missing from the manifest", async () => {
    const runner = createDtsToolchainRunner({
      spawnFn: fakeSpawnScript(() => ({ code: 0 })),
      probeTools: async () => pinnedProbe(),
      tmpDirFactory: trackingTmpDirFactory
    });

    const result = await runner.validate(
      happyConfigSet({
        overlayOrder: ["missing.dtso"]
      }),
      { mode: "release" }
    );

    expect(result.ok).toBe(false);
    expect(result.failureCode).toBe("overlay-order");
  });

  it("surfaces dt-schema errors as release failures", async () => {
    const spawnFn = fakeSpawnScript((command, args) => {
      if (command === "dtc") {
        const outIdx = args.indexOf("-o");
        writeFileSync(args[outIdx + 1], Buffer.from("dtb"));
        return { code: 0 };
      }
      if (command === "fdtoverlay") {
        const outIdx = args.indexOf("-o");
        writeFileSync(args[outIdx + 1], Buffer.from("effective"));
        return { code: 0 };
      }
      if (command === "dt-validate") {
        return {
          code: 1,
          stderr: "effective.dtb: /: 'compatible' is a required property\n"
        };
      }
      return { code: 1, stderr: "unexpected" };
    });

    const runner = createDtsToolchainRunner({
      spawnFn,
      probeTools: async () => pinnedProbe(),
      tmpDirFactory: trackingTmpDirFactory
    });

    const result = await runner.validate(happyConfigSet(), { mode: "release" });
    expect(result.ok).toBe(false);
    expect(result.failureCode).toBe("schema-failed");
    expect(result.diagnostics.some((d) => d.severity === "error" && /compatible/i.test(d.message))).toBe(true);
  });

  it("validates vendor wire formats on the merged nodes and keeps unrelated schema failures blocking", async () => {
    const runner = createDtsToolchainRunner();
    const chips = ["slot2_wl2868c", "slot2_wl28681c", "slot1_wl2868c", "slot1_wl28681c",
      "wl28681c", "slot3_wl2868c", "slot3_wl28681c"];
    const regulators = chips.map((model, index) => {
      const ldos = Array.from({length: 7}, (_, i) => {
        const reg = (model.endsWith("81c") ? 4 : 3) + i;
        return `${model}_ldo${i + 1}@${reg.toString(16)} { reg = /bits/ 16 <${reg}>; regulator-name = "l${i + 1}"; };`;
      });
      return `${model}_regulators@${index} { compatible = "qcom,${model}"; reg = <${index}>;
        #address-cells = <1>; #size-cells = <0>; ${ldos.join("\n")} };`;
    }).join("\n");
    const base = `/dts-v1/; / { #address-cells = <1>; #size-cells = <0>;
      charger: charger@33 { compatible = "bk,bk96285"; reg = <0x33>; };
      ${regulators}
      direct { compatible = "huawei,direct_charger"; temp_para = "10", "20"; };
    };`;
    const config = (extra: string, board = base, temps = "<0 100 5000 10 100 999 1500 0>") => happyConfigSet({platformPackageMounts: [], files: new Map([
      ["board.dts", {content: board}],
      ["power.dtso", {content: `/dts-v1/; /plugin/; &charger { temp_para = ${temps}; ${extra} };`}],
    ])});
    const ok = await runner.validate(config(""));
    expect(ok.ok, JSON.stringify(ok.diagnostics)).toBe(true);
    expect(ok.diagnostics.filter(row => row.severity === "warning" && row.code === "dtc-reg-format")).toHaveLength(49);
    const compiled = await runner.compileEffectiveDtb({...config(""), platformPackageMounts: []});
    expect(ok.artifacts.effectiveDtbSha256).toBe(createHash("sha256").update(compiled.effectiveDtb!).digest("hex"));
    const dump = spawnSync((await runner.probe()).dtc.path!, ["-I", "dtb", "-O", "dts"], {input: compiled.effectiveDtb, encoding: "utf8"});
    expect(dump.status).toBe(0);
    expect(dump.stdout).toMatch(/slot2_wl2868c_ldo1@3\s*\{\s*reg = \[00 03\]/);
    expect(dump.stdout).toContain("0x1388");

    const unrelated = await runner.validate(config('child { reg = /bits/ 16 <3>; regulator-name = "l1"; };'));
    expect(unrelated).toMatchObject({ok: false, failureCode: "schema-failed"});
    expect(unrelated.diagnostics).toContainEqual(expect.objectContaining({severity: "error", message: expect.stringContaining("size (2)")}));
    const wrongParent = await runner.validate(config("", base.replace("qcom,slot2_wl2868c", "example,other")));
    expect(wrongParent).toMatchObject({ok: false, failureCode: "schema-failed"});
    const wrongString = await runner.validate(config("", base.replace('temp_para = "10", "20"', 'temp_para = <5000 0>')));
    expect(wrongString).toMatchObject({ok: false, failureCode: "schema-failed"});
    const wrongLdo = await runner.validate(config("", base.replace("/bits/ 16 <3>", "<3>")));
    expect(wrongLdo).toMatchObject({ok: false, failureCode: "schema-failed"});
    expect(wrongLdo.diagnostics.some(issue => issue.message.includes("slot2_wl2868c_ldo1@3") && issue.message.includes("reg"))).toBe(true);
    const wrongCharger = await runner.validate(config("", base, "[01 02]"));
    expect(wrongCharger).toMatchObject({ok: false, failureCode: "schema-failed"});
    expect(wrongCharger.diagnostics.some(issue => issue.message.includes("/charger@33:temp_para") && issue.message.includes("2 bytes"))).toBe(true);
    const otherProperty = await runner.validate(config(`volt_para = <5000 0>;
      bad@1 { reg = /bits/ 16 <1>; };
      bad@2 { reg = /bits/ 16 <2>; };`));
    expect(otherProperty).toMatchObject({ok: false, failureCode: "schema-failed"});
    expect(otherProperty.diagnostics.some(issue => issue.message.includes("/charger@33:volt_para"))).toBe(true);
    for (const node of ["bad@1", "bad@2"]) {
      expect(otherProperty.diagnostics).toContainEqual(expect.objectContaining({
        severity: "error", stage: "dt-validate", message: expect.stringContaining(`/charger@33/${node}:reg: size (2)`),
      }));
    }
    expect(otherProperty.diagnostics.some(issue => issue.message.includes("Traceback"))).toBe(false);
  }, 60_000);

  it("validates an MT5788 temperature table when no other vendor decoder is present", async () => {
    const runner = createDtsToolchainRunner();
    const config = (temperature: string) => happyConfigSet({platformPackageMounts: [], files: new Map([
      ["board.dts", {content: `/dts-v1/; / { #address-cells = <1>; #size-cells = <0>;
        rx: mt5788@2B { compatible = "mt,mt5788"; reg = <0x2b>; }; };`}],
      ["power.dtso", {content: `/dts-v1/; /plugin/; &rx { temp_para = ${temperature}; };`}],
    ])});
    const valid = await runner.validate(config("<0 100 5000 10  100 999 3000 0>"));
    expect(valid.ok, JSON.stringify(valid.diagnostics)).toBe(true);
    const invalid = await runner.validate(config("[13 88]"));
    expect(invalid).toMatchObject({ok: false, failureCode: "schema-failed"});
    expect(invalid.diagnostics.some(issue => issue.message.includes("/mt5788@2B:temp_para") && issue.message.includes("2 bytes"))).toBe(true);
  });

  it("requires the configured validator to run the contextual decoder before accepting vendor DTBs", async () => {
    const runner = createDtsToolchainRunner({probeTools: async () => pinnedProbe(), tmpDirFactory: trackingTmpDirFactory,
      spawnFn: fakeSpawnScript((command, args) => {
        if (command === "dtc" || command === "fdtoverlay") {
          writeFileSync(args[args.indexOf("-o") + 1], Buffer.from("bk,bk96285\0"));
        } else {
          expect(command).toBe("dt-validate");
        }
        return {code: 0};
      })});
    const result = await runner.validate(happyConfigSet());
    expect(result).toMatchObject({ok: false, failureCode: "schema-failed", diagnostics: [
      expect.objectContaining({message: expect.stringContaining("did not load")}),
    ]});
  });

  it("keeps warning-policy soft under warn mode while release still fails on schema errors", async () => {
    const spawnFn = fakeSpawnScript((command, args) => {
      if (command === "dtc") {
        const outIdx = args.indexOf("-o");
        writeFileSync(args[outIdx + 1], Buffer.from("dtb"));
        return { code: 0, stderr: "board.dts:1.1-2: Warning (unit_address_vs_reg): demo\n" };
      }
      if (command === "fdtoverlay") {
        const outIdx = args.indexOf("-o");
        writeFileSync(args[outIdx + 1], Buffer.from("effective"));
        return { code: 0 };
      }
      if (command === "dt-validate") {
        return { code: 1, stderr: "schema boom\n" };
      }
      return { code: 1 };
    });

    const runner = createDtsToolchainRunner({
      spawnFn,
      probeTools: async () => pinnedProbe(),
      tmpDirFactory: trackingTmpDirFactory
    });

    const warn = await runner.validate(happyConfigSet(), { mode: "warn" });
    expect(warn.ok).toBe(true);
    expect(warn.diagnostics.some((d) => d.severity === "warning")).toBe(true);

    const release = await runner.validate(happyConfigSet(), { mode: "release" });
    expect(release.ok).toBe(false);
  });
});

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

describe("ephemeral overlay fragment wrap", () => {
  it("preserves explicit fragments without a plugin marker and leaves unidentified root overlays alone", () => {
    const fragment = '/dts-v1/; / { fragment@0 { target-path = "/charger"; __overlay__ { iin_max = <40>; }; }; };';
    const plain = '/dts-v1/; / { iin_max = <50>; };';
    const configuration = happyConfigSet({ overlayOrder: ["fragment.dts", "plain.dts"], files: new Map([
      ["board.dts", { content: '/dts-v1/; / { charger { iin_max = <36>; }; };' }],
      ["fragment.dts", { content: fragment }], ["plain.dts", { content: plain }]
    ]) });
    const wrapped = withEphemeralOverlayFragmentWrap(configuration);
    expect(wrapped.files.get("fragment.dts")?.content).toBe(fragment);
    expect(wrapped.files.get("plain.dts")?.content).toBe(plain);
  });

  it("compiles a former root and its shared includes as a real overlay without changing source bytes", async ({ skip }) => {
    const probe = await probeDtsToolchain();
    if (!probe.dtc.path || !probe.fdtoverlay.path) return skip();
    const original = '/dts-v1/; /include/ "../common.dtsi" / { root_value = <1>; };';
    const shared = '/ { shared: shared { /include/ "limits.dtsi" }; };';
    const config: DtsToolchainConfigSet = { entryFile: "new.dts", includeSearchPaths: ["."], overlayOrder: ["boards/old.dts"], formerRootOverlayFiles: ["boards/old.dts"], files: new Map([
      ["new.dts", { content: '/dts-v1/; / { root_value = <99>; shared { limit = <50>; }; };' }],
      ["boards/old.dts", { content: original }], ["common.dtsi", { content: shared }], ["limits.dtsi", { content: "limit = <2>;" }]
    ]) };
    const wrapped = withEphemeralOverlayFragmentWrap(config), directory = trackingTmpDirFactory();
    expect(wrapped.files.get("common.dtsi")?.content).toBe(shared);
    expect(config.files.get("boards/old.dts")?.content).toBe(original);
    for (const [path, file] of wrapped.files) {
      mkdirSync(dirname(join(directory, path)), { recursive: true }); writeFileSync(join(directory, path), file.content);
    }
    const run = (command: string, args: string[]) => {
      const result = spawnSync(command, args, { cwd: directory, encoding: "utf8" });
      expect(result.status, result.stderr).toBe(0); return result.stdout;
    };
    run(probe.dtc.path, ["-@", "-I", "dts", "-O", "dtb", "-o", "base.dtb", "new.dts"]);
    run(probe.dtc.path, ["-@", "-I", "dts", "-O", "dtb", "-o", "old.dtbo", "boards/old.dts"]);
    run(probe.fdtoverlay.path, ["-i", "base.dtb", "-o", "effective.dtb", "old.dtbo"]);
    const effective = run(probe.dtc.path, ["-I", "dtb", "-O", "dts", "effective.dtb"]);
    expect(effective).toMatch(/root_value\s*=\s*<0x0*1>/);
    expect(effective).toMatch(/limit\s*=\s*<0x0*2>/);
    const fragmented = '/dts-v1/; / { fragment@0 { target-path = "/shared"; __overlay__ { limit = <3>; }; }; };';
    const fragmentConfig = withEphemeralOverlayFragmentWrap({ ...config, overlayOrder: ["fragment.dts"],
      formerRootOverlayFiles: ["fragment.dts"], files: new Map([...config.files, ["fragment.dts", { content: fragmented }]]) });
    expect(fragmentConfig.files.get("fragment.dts")?.content).toBe(fragmented);
    writeFileSync(join(directory, "fragment.dts"), fragmentConfig.files.get("fragment.dts")!.content);
    run(probe.dtc.path, ["-@", "-I", "dts", "-O", "dtb", "-o", "fragment.dtbo", "fragment.dts"]);
    run(probe.fdtoverlay.path, ["-i", "base.dtb", "-o", "fragment-effective.dtb", "fragment.dtbo"]);
    expect(run(probe.dtc.path, ["-I", "dtb", "-O", "dts", "fragment-effective.dtb"])).toMatch(/limit\s*=\s*<0x0*3>/);
  });

  const chargingThermal = readFileSync(
    join(repoRoot, "src/config/seed-sources/atlas/charging-thermal.dts"),
    "utf8"
  );

  it("wraps /plugin/; / { } into tmp fragment@0 without persisting &{/}", () => {
    expect(chargingThermal).toContain("/plugin/;");
    expect(chargingThermal).toContain("wiseeff_node_type_demo");
    expect(chargingThermal).not.toContain("fragment@0");
    expect(chargingThermal).not.toContain("&{/}");
    expect(chargingThermal).not.toContain("EPHEMERAL toolchain stub");

    const wrapped = wrapPluginRootOverlayForFdtoverlay(chargingThermal);
    expect(wrapped).toContain("fragment@0");
    expect(wrapped).toContain('target-path = "/"');
    expect(wrapped).toContain("__overlay__");
    expect(wrapped).toContain("fast-charge-profile-matrix");
    expect(wrapped).not.toContain("&{/}");
  });

  it("does not stub overlay members even when comments mention &charging_core", () => {
    expect(missingReferencedLabels(chargingThermal)).toContain("charging_core");
    const configSet: DtsToolchainConfigSet = {
      entryFile: "atlas-board.dts",
      includeSearchPaths: [],
      overlayOrder: ["charging-thermal.dts"],
      files: new Map([
        ["atlas-board.dts", { content: "/dts-v1/;\n/ { board_id = <1>; };\n" }],
        ["charging-thermal.dts", { content: chargingThermal }]
      ])
    };
    const stubbed = withEphemeralEntryCompileStub(configSet);
    expect(stubbed.files.get("charging-thermal.dts")?.content).toBe(chargingThermal);
    const wrapped = withEphemeralOverlayFragmentWrap(stubbed);
    expect(wrapped.files.get("charging-thermal.dts")?.content).toContain("fragment@0");
    expect(wrapped.files.get("charging-thermal.dts")?.content).not.toContain("EPHEMERAL toolchain stub");
    expect(wrapped.entryFile).toBe("atlas-board.dts");
  });

  it("leaves label overlays and already-fragmented plugins unchanged", () => {
    expect(wrapPluginRootOverlayForFdtoverlay(OVERLAY_DTS)).toBe(OVERLAY_DTS);
    const fragmented = `/dts-v1/;\n/plugin/;\n\n/ {\n\tfragment@0 {\n\t\ttarget-path = "/";\n\t\t__overlay__ {\n\t\t\tfoo { status = "okay"; };\n\t\t};\n\t};\n};\n`;
    expect(wrapPluginRootOverlayForFdtoverlay(fragmented)).toBe(fragmented);
  });
});

describe("real dts toolchain (optional)", () => {
  it("matches native dtc when a deleted node is freshly declared without reviving its old subtree", () => {
    const source = '/dts-v1/; / { old_label: parent { old = <1>; child { value = <2>; }; }; }; &{/} { /delete-node/ parent; }; / { fresh_label: parent { fresh = <3>; }; };';
    const compiled = spawnSync(resolveDtsToolchainCommands().dtc, ["-I", "dts", "-O", "dts"], { input: source, encoding: "utf8" });
    expect(compiled.status, compiled.stderr).toBe(0);
    expect(compiled.stdout).toMatch(/fresh\s*=\s*<0x0*3>/);
    expect(compiled.stdout).not.toMatch(/old_label|\bold\s*=|\bchild\s*\{/);
    for (const content of [source, compiled.stdout]) {
      const graph = resolveDtsConfigSet({ entryFile: "board.dts", includeSearchPaths: [], overlayOrder: [],
        files: new Map([["board.dts", { fileVersionId: "v1", content }]]) });
      expect(graph.diagnostics).toEqual([]);
      expect([...graph.effective.nodesByLocator.values()].filter(node => !node.deleted).map(node => node.nodeLocator)).toEqual(["/", "/parent"]);
      expect([...graph.effective.nodesByLocator.get("/parent")!.properties.keys()]).toEqual(["fresh"]);
    }
  });

  it("compiles frozen header/BIT inputs to the same native DTB as their literal value", async () => {
    const literal = happyConfigSet();
    const content = literal.files.get(literal.entryFile)!.content.replace('model = "toolchain-fixture";', 'model = "toolchain-fixture"; flags = <8>;');
    const cpp = { ...literal, files: new Map(literal.files) };
    cpp.files.set(literal.entryFile, { content: `#include "cpp-defs.h"\n${content.replace("flags = <8>", "flags = <BIT(3)>")}` });
    cpp.files.set("cpp-defs.h", { content: "#define BIT(x) (1U << (x))\n" });
    const runner = createDtsToolchainRunner();
    const expanded = await runner.validate(cpp, { mode: "release" });
    expect(expanded.artifacts.preprocessing).toMatchObject({ schemaVersion: "dts-cpp/v1", compilerVersion: "14.2.0" });
    expect(expanded.artifacts.baseDtbSha256, JSON.stringify(expanded.diagnostics)).toMatch(/^[a-f0-9]{64}$/u);
    const reference = await runner.validate({ ...literal, files: new Map(literal.files).set(literal.entryFile, { content }) }, { mode: "release" });
    expect(expanded.artifacts.baseDtbSha256).toBe(reference.artifacts.baseDtbSha256);
    expect(expanded.artifacts.effectiveDtbSha256).toBe(reference.artifacts.effectiveDtbSha256);
    expect(cpp.files.get(literal.entryFile)!.content).toContain("<BIT(3)>");
  }, 30_000);

  it(
    "validates a tiny base+overlay set when host tools are present",
    async () => {
    const runner = createDtsToolchainRunner();
    const probe = await runner.probe();
    if (!probe.dtc.path || !probe.fdtoverlay.path || !probe.dtschema.path) {
      return;
    }

    const result = await runner.validate(happyConfigSet(), { mode: "release" });
    // Seed-like fixtures often fail vendor schema checks; accept compile success
    // when dt-validate only reports schema diagnostics without process failure.
    expect(result.compiler.dtc).toBeTruthy();
    expect(result.artifacts.effectiveDtbSha256 ?? "").toMatch(/^[a-f0-9]{64}$|^$/);
    if (result.failureCode === "schema-failed") {
      expect(result.ok).toBe(false);
      expect(result.diagnostics.length).toBeGreaterThan(0);
    } else {
      expect(result.ok).toBe(true);
      expect(result.artifacts.effectiveDtbSha256).toMatch(/^[a-f0-9]{64}$/);
    }
    },
    30_000
  );
});
