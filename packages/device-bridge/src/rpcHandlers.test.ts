import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import type { AdbCommandRunner } from "@wiseeff/device-command-core/adbRunner";
import type { HdcCommandRunner } from "@wiseeff/device-command-core/hdcRunner";

import { createRpcHandlers, RpcRequestError } from "./rpcHandlers";

function makeRunner(
  results: Array<{ code: number | null; stdout: string; stderr: string; durationMs: number; timedOut?: boolean }>
) {
  const calls: string[][] = [];
  const runner = vi.fn(async (args: string[]) => {
    calls.push(args);
    const result = results.shift();
    if (!result) {
      throw new Error("Unexpected command");
    }
    return result;
  });
  return { runner: runner as AdbCommandRunner & HdcCommandRunner, calls };
}

describe("device bridge rpc handlers", () => {
  it("reboots only the explicitly selected, freshly detected HDC target", async () => {
    const success = { code: 0, stdout: "", stderr: "", durationMs: 1 };
    const hdc = makeRunner([{ ...success, stdout: "other\nchosen\n" }, success]);
    const rpc = createRpcHandlers({ hdcRunner: hdc.runner });
    expect(await rpc.handle("debug.rebootHdcTarget", { targetRef: "chosen" })).toEqual({ ok: true });
    expect(hdc.calls).toEqual([["list", "targets"], ["-t", "chosen", "shell", "reboot"]]);
  });

  it("rejects extra arguments, a missing target and a failed reboot without retrying", async () => {
    const list = { code: 0, stdout: "other\n", stderr: "", durationMs: 1 };
    const hdc = makeRunner([list, list, { ...list, code: 1 }]);
    const rpc = createRpcHandlers({ hdcRunner: hdc.runner });
    for (const params of [{}, { targetRef: "-t" }, { targetRef: "other", command: "extra" }]) {
      await expect(rpc.handle("debug.rebootHdcTarget", params)).rejects.toBeInstanceOf(RpcRequestError);
    }
    expect(await rpc.handle("debug.rebootHdcTarget", { targetRef: "absent" })).toMatchObject({ ok: false });
    expect(await rpc.handle("debug.rebootHdcTarget", { targetRef: "other" })).toMatchObject({ ok: false });
    expect(hdc.calls).toEqual([["list", "targets"], ["list", "targets"], ["-t", "other", "shell", "reboot"]]);
  });

  it("reports adb and hdc availability from version probes", async () => {
    const adb = makeRunner([
      { code: 0, stdout: "Android Debug Bridge version 1.0.41\n", stderr: "", durationMs: 5 },
      { code: 0, stdout: "List of devices attached\n", stderr: "", durationMs: 5 }
    ]);
    const hdc = makeRunner([
      { code: 0, stdout: "hdc version 2.0.0\n", stderr: "", durationMs: 6 },
      { code: 0, stdout: "AURORA-001\n", stderr: "", durationMs: 6 }
    ]);
    const rpc = createRpcHandlers({ adbRunner: adb.runner, hdcRunner: hdc.runner });

    const capabilities = await rpc.handle("bridge.getCapabilities", {});
    expect(capabilities.protocols).toEqual({
      adb: { available: true, version: "Android Debug Bridge version 1.0.41" },
      hdc: { available: true, version: "hdc version 2.0.0" }
    });
    expect(capabilities.debugWriteOutcomeVersion).toBe(2);
    expect(adb.calls).toEqual([["version"]]);
    expect(hdc.calls).toEqual([["version"]]);
  });

  it("reports unavailable protocols when version probe fails", async () => {
    const adb = makeRunner([{ code: 0, stdout: "Android Debug Bridge version 1.0.41\n", stderr: "", durationMs: 5 }]);
    const hdc = makeRunner([{ code: 1, stdout: "", stderr: "hdc not found", durationMs: 4 }]);
    const rpc = createRpcHandlers({ adbRunner: adb.runner, hdcRunner: hdc.runner });

    const capabilities = await rpc.handle("bridge.getCapabilities", {});
    expect(capabilities.protocols).toEqual({
      adb: { available: true, version: "Android Debug Bridge version 1.0.41" },
      hdc: { available: false, reason: "hdc not found" }
    });
  });

  it("detects adb targets via adb devices", async () => {
    const adb = makeRunner([
      { code: 0, stdout: "List of devices attached\nemulator-5554\tdevice\n", stderr: "", durationMs: 12 }
    ]);
    const hdc = makeRunner([]);
    const rpc = createRpcHandlers({ adbRunner: adb.runner, hdcRunner: hdc.runner });

    const result = await rpc.handle("debug.detectTargets", { protocol: "adb" });
    expect(result).toEqual({
      ok: true,
      targets: [{ targetRef: "emulator-5554", label: "emulator-5554", online: true }],
      durationMs: 12
    });
    expect(adb.calls).toEqual([["devices"]]);
  });

  it("detects hdc targets via hdc list targets", async () => {
    const adb = makeRunner([]);
    const hdc = makeRunner([
      { code: 0, stdout: "\nAURORA-001\n  lab target 2  \n\n", stderr: "", durationMs: 14 }
    ]);
    const rpc = createRpcHandlers({ adbRunner: adb.runner, hdcRunner: hdc.runner });

    const result = await rpc.handle("debug.detectTargets", { protocol: "hdc" });
    expect(result).toEqual({
      ok: true,
      targets: [
        { targetRef: "AURORA-001", label: "AURORA-001", online: true },
        { targetRef: "lab target 2", label: "lab target 2", online: true }
      ],
      durationMs: 14
    });
    expect(hdc.calls).toEqual([["list", "targets"]]);
  });

  it("ignores HDC [Empty] placeholder output when no device is attached", async () => {
    const adb = makeRunner([]);
    const hdc = makeRunner([{ code: 0, stdout: "[Empty]\n", stderr: "", durationMs: 5 }]);
    const rpc = createRpcHandlers({ adbRunner: adb.runner, hdcRunner: hdc.runner });

    const result = await rpc.handle("debug.detectTargets", { protocol: "hdc" });
    expect(result).toEqual({ ok: true, targets: [], durationMs: 5 });
  });

  it("reads nodes over adb and hdc with gateway argv patterns", async () => {
    const adb = makeRunner([
      { code: 0, stdout: "42\n", stderr: "", durationMs: 8 }
    ]);
    const hdc = makeRunner([
      { code: 0, stdout: "hello\n", stderr: "", durationMs: 9 }
    ]);
    const rpc = createRpcHandlers({ adbRunner: adb.runner, hdcRunner: hdc.runner });

    const adbRead = await rpc.handle("debug.readNode", {
      protocol: "adb",
      targetRef: "emulator-5554",
      nodePath: "/sys/node"
    });
    const hdcRead = await rpc.handle("debug.readNode", {
      protocol: "hdc",
      targetRef: "AURORA-001",
      nodePath: "/sys/node"
    });

    expect(adbRead).toMatchObject({ ok: true, value: "42" });
    expect(hdcRead).toMatchObject({ ok: true, value: "hello" });
    expect(adb.calls).toEqual([["-s", "emulator-5554", "shell", "cat", "/sys/node"]]);
    expect(hdc.calls).toEqual([["-t", "AURORA-001", "shell", "cat '/sys/node'"]]);
  });

  it("treats shell diagnostics as read failures even when hdc exits 0", async () => {
    const hdc = makeRunner([
      {
        code: 0,
        stdout: "/bin/sh: cat: /sys/class/power_supply/battery/constant_charge_current: No such file or directory\n",
        stderr: "",
        durationMs: 9
      }
    ]);
    const rpc = createRpcHandlers({ hdcRunner: hdc.runner, adbRunner: makeRunner([]).runner });

    const result = await rpc.handle("debug.readNode", {
      protocol: "hdc",
      targetRef: "AURORA-001",
      nodePath: "/sys/class/power_supply/battery/constant_charge_current"
    });

    expect(result).toMatchObject({
      ok: false,
      error:
        "HDC command failed: /bin/sh: cat: /sys/class/power_supply/battery/constant_charge_current: No such file or directory"
    });
  });

  it("treats shell diagnostics as read failures even when adb exits 0", async () => {
    const adb = makeRunner([
      {
        code: 0,
        stdout: "/bin/sh: cat: /sys/missing-node: No such file or directory\n",
        stderr: "",
        durationMs: 8
      }
    ]);
    const rpc = createRpcHandlers({ adbRunner: adb.runner, hdcRunner: makeRunner([]).runner });

    const result = await rpc.handle("debug.readNode", {
      protocol: "adb",
      targetRef: "emulator-5554",
      nodePath: "/sys/missing-node"
    });

    expect(result).toMatchObject({
      ok: false,
      error: "ADB command failed: /bin/sh: cat: /sys/missing-node: No such file or directory"
    });
  });

  it("treats shell diagnostics as write failures even when hdc exits 0", async () => {
    const hdc = makeRunner([
      {
        code: 0,
        stdout: "/bin/sh: /sys/node: Read-only file system\n",
        stderr: "",
        durationMs: 10
      }
    ]);
    const rpc = createRpcHandlers({ hdcRunner: hdc.runner, adbRunner: makeRunner([]).runner });

    const result = await rpc.handle("debug.writeNode", {
      protocol: "hdc",
      targetRef: "AURORA-001",
      nodePath: "/sys/node",
      value: "updated",
      readBack: false
    });

    expect(result).toMatchObject({
      ok: false,
      error: "HDC command failed: /bin/sh: /sys/node: Read-only file system"
    });
  });

  it("reports write execution and readback observation independently for hdc", async () => {
    const hdc = makeRunner([
      { code: 0, stdout: "", stderr: "", durationMs: 10 },
      { code: 0, stdout: "0x1\n", stderr: "", durationMs: 11 }
    ]);
    const rpc = createRpcHandlers({ hdcRunner: hdc.runner, adbRunner: makeRunner([]).runner });

    const result = await rpc.handle("debug.writeNode", {
      protocol: "hdc",
      targetRef: "AURORA-001",
      nodePath: "/sys/node",
      value: "1",
      readBack: true
    });

    expect(result).toMatchObject({
      ok: true,
      verified: false,
      writeOutcome: "executed",
      readbackOutcome: "observed",
      value: "0x1"
    });
    expect(hdc.calls).toEqual([
      ["-t", "AURORA-001", "shell", "printf %s '1' > '/sys/node'"],
      ["-t", "AURORA-001", "shell", "cat '/sys/node'"]
    ]);
  });

  it("rejects unsupported protocols", async () => {
    const rpc = createRpcHandlers({
      adbRunner: makeRunner([]).runner,
      hdcRunner: makeRunner([]).runner
    });

    await expect(rpc.handle("debug.detectTargets", { protocol: "ssh" })).rejects.toMatchObject({
      code: "UNSUPPORTED_PROTOCOL"
    });
    expect(rpc.toRpcError(new RpcRequestError("UNSUPPORTED_PROTOCOL", "bad protocol"))).toEqual({
      code: "UNSUPPORTED_PROTOCOL",
      message: "bad protocol"
    });
  });

  it("advertises methods from the shared BRIDGE_RPC_METHODS declaration", async () => {
    const { BRIDGE_RPC_METHODS } = await import("@wiseeff/device-command-core/bridgeRpcMethods");
    const rpc = createRpcHandlers({
      adbRunner: makeRunner([
        { code: 0, stdout: "Android Debug Bridge version 1.0.41\n", stderr: "", durationMs: 5 }
      ]).runner,
      hdcRunner: makeRunner([{ code: 0, stdout: "hdc version 2.0.0\n", stderr: "", durationMs: 5 }]).runner
    });

    const capabilities = await rpc.handle("bridge.getCapabilities", {});
    expect(capabilities.methods).toEqual([...BRIDGE_RPC_METHODS]);
  });

  it("mounts the writable target via hdc target mount", async () => {
    const hdc = makeRunner([{ code: 0, stdout: "", stderr: "", durationMs: 20 }]);
    const rpc = createRpcHandlers({ hdcRunner: hdc.runner, adbRunner: makeRunner([]).runner });

    const result = await rpc.handle("debug.mountTarget", {
      protocol: "hdc",
      targetRef: "AURORA-001"
    });

    expect(result).toMatchObject({ ok: true, durationMs: 20 });
    expect(hdc.calls).toEqual([["-t", "AURORA-001", "target", "mount"]]);
  });

  it("pushes a file with hdc file send and returns a sha256 on-device digest", async () => {
    const content = Buffer.from("dtbo-bytes");
    const contentSha256 = createHash("sha256").update(content).digest("hex");
    const hdc = makeRunner([
      { code: 0, stdout: "", stderr: "", durationMs: 12 },
      {
        code: 0,
        stdout: `${contentSha256}  /vendor/firmware/power_dts_overlay.dtbo\n`,
        stderr: "",
        durationMs: 8
      }
    ]);
    const rpc = createRpcHandlers({ hdcRunner: hdc.runner, adbRunner: makeRunner([]).runner });

    const result = await rpc.handle("debug.pushFile", {
      protocol: "hdc",
      targetRef: "AURORA-001",
      destinationDirectory: "/vendor/firmware/",
      destinationFilename: "power_dts_overlay.dtbo",
      contentBase64: content.toString("base64"),
      contentSha256
    });

    expect(result).toMatchObject({
      ok: true,
      localDigest: contentSha256,
      remoteDigest: contentSha256,
      integrityCheck: "sha256"
    });
    expect(hdc.calls[0]?.slice(0, 3)).toEqual(["-t", "AURORA-001", "file"]);
    expect(hdc.calls[0]?.[3]).toBe("send");
    expect(hdc.calls[0]?.[5]).toBe("/vendor/firmware/power_dts_overlay.dtbo");
    expect(hdc.calls[1]).toEqual([
      "-t",
      "AURORA-001",
      "shell",
      "sha256sum '/vendor/firmware/power_dts_overlay.dtbo'"
    ]);
  });

  it("probes digest tools in sha256sum → md5sum → wc -c order and caches the result", async () => {
    const content = Buffer.from("dtbo-bytes-md5");
    const contentSha256 = createHash("sha256").update(content).digest("hex");
    const contentMd5 = createHash("md5").update(content).digest("hex");
    const hdc = makeRunner([
      // first push: sha256 missing, md5 works
      { code: 0, stdout: "", stderr: "", durationMs: 5 },
      { code: 127, stdout: "", stderr: "sha256sum: not found", durationMs: 3 },
      { code: 0, stdout: `${contentMd5}  /vendor/firmware/a.dtbo\n`, stderr: "", durationMs: 4 },
      // second push: cache should skip straight to md5
      { code: 0, stdout: "", stderr: "", durationMs: 5 },
      { code: 0, stdout: `${contentMd5}  /vendor/firmware/a.dtbo\n`, stderr: "", durationMs: 4 }
    ]);
    const rpc = createRpcHandlers({ hdcRunner: hdc.runner, adbRunner: makeRunner([]).runner });
    const params = {
      protocol: "hdc" as const,
      targetRef: "AURORA-001",
      destinationDirectory: "/vendor/firmware/",
      destinationFilename: "a.dtbo",
      contentBase64: content.toString("base64"),
      contentSha256
    };

    const first = await rpc.handle("debug.pushFile", params);
    const second = await rpc.handle("debug.pushFile", params);

    expect(first).toMatchObject({ ok: true, integrityCheck: "md5", remoteDigest: contentMd5 });
    expect(second).toMatchObject({ ok: true, integrityCheck: "md5", remoteDigest: contentMd5 });
    expect(hdc.calls.filter((args) => args.some((part) => part.includes("sha256sum")))).toHaveLength(1);
    expect(hdc.calls.filter((args) => args.some((part) => part.includes("md5sum")))).toHaveLength(2);
  });

  it("falls back to byte-length integrity when digest tools are unavailable", async () => {
    const content = Buffer.from("length-only");
    const contentSha256 = createHash("sha256").update(content).digest("hex");
    const hdc = makeRunner([
      { code: 0, stdout: "", stderr: "", durationMs: 5 },
      { code: 127, stdout: "", stderr: "sha256sum: not found", durationMs: 2 },
      { code: 127, stdout: "", stderr: "md5sum: not found", durationMs: 2 },
      { code: 0, stdout: `${content.length} /vendor/firmware/a.dtbo\n`, stderr: "", durationMs: 2 }
    ]);
    const rpc = createRpcHandlers({ hdcRunner: hdc.runner, adbRunner: makeRunner([]).runner });

    const result = await rpc.handle("debug.pushFile", {
      protocol: "hdc",
      targetRef: "AURORA-001",
      destinationDirectory: "/vendor/firmware/",
      destinationFilename: "a.dtbo",
      contentBase64: content.toString("base64"),
      contentSha256
    });

    expect(result).toMatchObject({
      ok: true,
      integrityCheck: "byte-length",
      remoteDigest: String(content.length)
    });
    expect(hdc.calls.at(-1)).toEqual([
      "-t",
      "AURORA-001",
      "shell",
      "wc -c < '/vendor/firmware/a.dtbo'"
    ]);
  });

  it("reads kernel log via an allowlisted command and returns capped raw text", async () => {
    const logText = "watchdog_time applied\noverlay reload ok\n";
    const hdc = makeRunner([{ code: 0, stdout: logText, stderr: "", durationMs: 9 }]);
    const rpc = createRpcHandlers({ hdcRunner: hdc.runner, adbRunner: makeRunner([]).runner });

    const result = await rpc.handle("debug.readKernelLog", {
      protocol: "hdc",
      targetRef: "AURORA-001",
      command: "dmesg"
    });

    expect(result).toMatchObject({
      ok: true,
      text: logText,
      truncated: false,
      byteLength: Buffer.byteLength(logText, "utf8"),
      maxBytes: 256 * 1024
    });
    expect(hdc.calls).toEqual([["-t", "AURORA-001", "shell", "dmesg"]]);
  });

  it("keeps the newest lines when an oversized dmesg dump is truncated", async () => {
    const evidence = "overlay reload applied for wireless\n";
    const oversized = "boot noise line\n".repeat(30_000) + evidence;
    const hdc = makeRunner([{ code: 0, stdout: oversized, stderr: "", durationMs: 20 }]);
    const rpc = createRpcHandlers({ hdcRunner: hdc.runner, adbRunner: makeRunner([]).runner });

    const result = await rpc.handle("debug.readKernelLog", {
      protocol: "hdc",
      targetRef: "AURORA-001",
      command: "dmesg"
    });

    expect(result.ok).toBe(true);
    expect(result.truncated).toBe(true);
    expect(typeof result.text).toBe("string");
    expect((result.text as string).endsWith(evidence)).toBe(true);
    expect(result.byteLength).toBeLessThanOrEqual(256 * 1024);
  });

  it("refuses non-allowlisted kernel log commands without invoking the runner", async () => {
    const hdc = makeRunner([]);
    const rpc = createRpcHandlers({ hdcRunner: hdc.runner, adbRunner: makeRunner([]).runner });

    await expect(
      rpc.handle("debug.readKernelLog", {
        protocol: "hdc",
        targetRef: "AURORA-001",
        command: "bash -c id"
      })
    ).rejects.toMatchObject({
      code: "COMMAND_NOT_ALLOWED",
      message: expect.stringMatching(/allowlist/i)
    });
    expect(hdc.calls).toEqual([]);
  });

  it("executes dmesg -T and cat /proc/kmsg as exact allowlisted shell commands", async () => {
    const adb = makeRunner([
      { code: 0, stdout: "line\n", stderr: "", durationMs: 3 },
      { code: 0, stdout: "kmsg\n", stderr: "", durationMs: 4 }
    ]);
    const rpc = createRpcHandlers({ adbRunner: adb.runner, hdcRunner: makeRunner([]).runner });

    await rpc.handle("debug.readKernelLog", {
      protocol: "adb",
      targetRef: "emulator-5554",
      command: "dmesg -T"
    });
    await rpc.handle("debug.readKernelLog", {
      protocol: "adb",
      targetRef: "emulator-5554",
      command: "cat /proc/kmsg"
    });

    expect(adb.calls).toEqual([
      ["-s", "emulator-5554", "shell", "dmesg -T"],
      ["-s", "emulator-5554", "shell", "cat /proc/kmsg"]
    ]);
  });

  it("keeps kernel log text that looks like tool diagnostics as successful capture evidence", async () => {
    const logText = [
      "[Fail] overlay reload reported by kernel",
      "[E123456] driver probe failed",
      "sh: something Permission denied in a log line",
      "watchdog_time applied"
    ].join("\n");
    const hdc = makeRunner([{ code: 1, stdout: logText, stderr: "", durationMs: 11, timedOut: true }]);
    const rpc = createRpcHandlers({ hdcRunner: hdc.runner, adbRunner: makeRunner([]).runner });

    const result = await rpc.handle("debug.readKernelLog", {
      protocol: "hdc",
      targetRef: "AURORA-001",
      command: "dmesg"
    });

    expect(result).toMatchObject({
      ok: true,
      text: logText,
      truncated: false
    });
  });

  it("reports capture failure only when kernel log stdout is empty", async () => {
    const hdc = makeRunner([
      { code: 1, stdout: "", stderr: "sh: dmesg: not found", durationMs: 4 }
    ]);
    const rpc = createRpcHandlers({ hdcRunner: hdc.runner, adbRunner: makeRunner([]).runner });

    const result = await rpc.handle("debug.readKernelLog", {
      protocol: "hdc",
      targetRef: "AURORA-001",
      command: "dmesg"
    });

    expect(result).toMatchObject({
      ok: false,
      text: ""
    });
    expect(result.error).toEqual(expect.any(String));
  });
});
