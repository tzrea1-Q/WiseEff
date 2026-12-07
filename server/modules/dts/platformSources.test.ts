import { describe, expect, it } from "vitest";
import { resolveDtsConfigSetAsync, type DtsConfigSetInput, type DtsIncludeResolution } from "./configSetResolver";
import { resolveIncludeTarget } from "./includeTarget";
import { dtsPreprocessingInputDigest, inspectDtsCppIncludes, requiresConfigSetPreprocessing } from "./cppSources";

function project(base: string, overlay: string, sources: Record<string, string> = {}): DtsConfigSetInput {
  const files = new Map(Object.entries({ "platform/config.dts": base, "product/overlay.dts": overlay, ...sources })
    .map(([name, content]) => [name, { fileVersionId: `version:${name}`, content }]));
  return {entryFile: "platform/config.dts", overlayOrder: ["product/overlay.dts"], includeSearchPaths: [],
    platformPackageMounts: ["common", "nanchang"], requireExactOrigins: true, files};
}

describe("platform base and product sources", () => {
  const common = "/ { bus: i2c@1 { status = \"disabled\"; }; };";
  const selected = "/* 🧪 */ / { bus: i2c@2 { status = \"disabled\"; }; };";
  const board = "/dts-v1/; /plugin/; / { board_id = <42>; }; &bus { status = \"okay\"; };";

  it("reports independent native syntax and include errors in just the selected sources", async () => {
    const base = '/dts-v1/;\n/include/ "device.dtsi"\n/include/ "absent.dtsi"\n/ { bus: i2c {}; };';
    const device = "/* 🧪 */\r\n/ { pins {\r\n a = ;\r\n b = ;\r\n §;\r\n}; };";
    const product = '/dts-v1/;\n/plugin/;\n&bus {\n x = ;\n y = ;\n};';
    const input = project(base, product, {
      "nanchang/device.dtsi":device, "common/device.dtsi":"#error unselected variant",
      "nanchang/unrelated.dtsi":"/ { unrelated = ; };",
    });
    const result = await resolveDtsConfigSetAsync({...input, collectSourceDiagnostics:true});
    const locations = result.diagnostics.map(row => [row.code, row.fileName, row.offset]);
    expect(locations).toHaveLength(6);
    expect(locations).toEqual(expect.arrayContaining([
      ["include-missing", input.entryFile, base.indexOf('/include/ "absent')],
      ...["a = ;", "b = ;"].map(statement => ["source-syntax", "nanchang/device.dtsi", device.indexOf(statement) + 4]),
      ["source-syntax", "nanchang/device.dtsi", device.indexOf("§")],
      ...["x = ;", "y = ;"].map(statement => ["source-syntax", "product/overlay.dts", product.indexOf(statement) + 4]),
    ]));
    expect(result.effective.nodesByLocator.size).toBe(0);
    expect(result.preprocessing).toBeUndefined();
  });

  it("retains CPP input limits and reports independent invalid build macros", async () => {
    const input = project("/ { bus: i2c {}; };", board);
    const invalid = await resolveDtsConfigSetAsync({...input, collectSourceDiagnostics:true, defines:{CLOCK:"__TIME__", DAY:"__DATE__"}});
    expect(invalid.diagnostics).toEqual(["CLOCK", "DAY"].map(name => expect.objectContaining({
      code:"preprocess-input", fileName:input.entryFile, message:expect.stringContaining(name),
    })));
    expect(invalid.preprocessing).toBeUndefined();
    expect(invalid.effective.nodesByLocator.size).toBe(0);
    const oversized = project('#include "large.dtsi"', board, {"nanchang/large.dtsi":" ".repeat(2 * 1024 * 1024 + 1)});
    const limited = await resolveDtsConfigSetAsync({...oversized, collectSourceDiagnostics:true});
    expect(limited.diagnostics).toEqual([expect.objectContaining({code:"preprocess-input", fileName:"nanchang/large.dtsi"})]);
    expect(limited.effective.nodesByLocator.size).toBe(0);
  });

  it("reports a missing include together with overlay and property targets absent from the parsed sources", async () => {
    const input = project('/include/ "absent-peripheral.dtsi"\n/ { bus: i2c {}; };',
      '/dts-v1/; /plugin/; &bus { pins = <&missing_pin>; }; &rootparam {};');
    const result = await resolveDtsConfigSetAsync({...input, collectSourceDiagnostics:true});
    expect(result.diagnostics).toEqual([
      expect.objectContaining({code:"include-missing", fileName:input.entryFile}),
      expect.objectContaining({code:"target-unresolved", message:expect.stringContaining("&rootparam")}),
      expect.objectContaining({code:"target-unresolved", message:expect.stringContaining("&missing_pin")}),
    ]);
    expect(result.effective.nodesByLocator.size).toBe(0);
  });

  it("stops native syntax recovery at its diagnostic budget and retains the problems already found", async () => {
    const input = project("/ {\n" + "p = ;\n".repeat(20_000) + "};", board);
    const result = await resolveDtsConfigSetAsync({...input, collectSourceDiagnostics:true});
    expect(result.diagnostics[0]).toMatchObject({code:"source-syntax", fileName:input.entryFile});
    expect(result.diagnostics.at(-1)).toMatchObject({code:"source-proof-limit", message:expect.stringContaining("1 MiB")});
    expect(result.effective.nodesByLocator.size).toBe(0);
  });

  it("selects nested package-relative includes by priority and retains both sources of a product override", async () => {
    const input = project('/dts-v1/; /include/ "nodes/entry.dtsi"', board, {
      "common/nodes/entry.dtsi": '/include/ "bus.dtsi"', "common/nodes/bus.dtsi": common, "nanchang/nodes/bus.dtsi": selected,
      "nanchang/unselected.dtsi": '#include "missing.h"\n#error another board\n/ { invalid',
    });
    expect(requiresConfigSetPreprocessing(input)).toBe(false);
    const result = await resolveDtsConfigSetAsync(input);
    expect(await resolveDtsConfigSetAsync({...input, collectSourceDiagnostics:true})).toEqual(result);
    expect(result.diagnostics).toEqual([]);
    expect(result.preprocessing).toBeUndefined();
    expect(result.sourceFiles).toEqual(["platform/config.dts", "common/nodes/entry.dtsi", "nanchang/nodes/bus.dtsi", "product/overlay.dts"]);
    expect(result.effective.nodesByLocator.get("/")?.properties.has("board_id")).toBe(false);
    expect(result.effective.nodesByLocator.has("/i2c@1")).toBe(false);
    const chain = result.effective.nodesByLocator.get("/i2c@2")!.properties.get("status")!.sourceChain;
    expect(chain.map(effect => [effect.fileName, effect.origin!.fileVersionId,
      input.files.get(effect.fileName)!.content.slice(effect.origin!.start, effect.origin!.end)]))
      .toEqual([["nanchang/nodes/bus.dtsi", "version:nanchang/nodes/bus.dtsi", '"disabled"'],
        ["product/overlay.dts", "version:product/overlay.dts", '"okay"']]);
    expect(dtsPreprocessingInputDigest(input)).not.toBe(dtsPreprocessingInputDigest({...input, platformPackageMounts:["nanchang","common"]}));
  });

  it("lets a higher package override a source from a lower package mounted at the root", async () => {
    const input = project('/dts-v1/; /include/ "nodes/bus.dtsi"', board, {"nodes/bus.dtsi":common, "nanchang/nodes/bus.dtsi":selected});
    const files = new Map(input.files);
    files.set("config.dts", files.get(input.entryFile)!);
    files.delete(input.entryFile);
    const result = await resolveDtsConfigSetAsync({...input, entryFile:"config.dts", files, platformPackageMounts:["", "nanchang"]});
    expect(result.diagnostics).toEqual([]);
    expect(result.sourceFiles).toEqual(["config.dts", "nanchang/nodes/bus.dtsi", "product/overlay.dts"]);
  });

  it("honors explicit physical paths, rejects two active definitions on different nodes, and never invents a target", async () => {
    const input = project('/dts-v1/; /include/ "common/nodes/entry.dtsi"', board, {
      "common/nodes/entry.dtsi": '/include/ "./bus.dtsi"', "common/nodes/bus.dtsi": common, "nanchang/nodes/bus.dtsi": selected,
    });
    expect((await resolveDtsConfigSetAsync(input)).effective.nodesByLocator.has("/i2c@1")).toBe(true);
    // Both declarations are ordinary source inputs when both are explicitly included by the platform.
    const files = new Map(input.files);
    files.set(input.entryFile, {fileVersionId:"v2", content:'/dts-v1/; /include/ "common/nodes/bus.dtsi" /include/ "nanchang/nodes/bus.dtsi"'});
    expect((await resolveDtsConfigSetAsync({...input, files})).diagnostics).toContainEqual(expect.objectContaining({code:"label-duplicate", fileName:"nanchang/nodes/bus.dtsi"}));
    const missing = await resolveDtsConfigSetAsync(project("/dts-v1/; / {};", board));
    expect(missing.diagnostics).toContainEqual(expect.objectContaining({code:"target-unresolved", severity:"error", fileName:"product/overlay.dts"}));
    expect(missing.effective.nodesByLocator.has("/bus")).toBe(false);
    const alias = await resolveDtsConfigSetAsync(project('/dts-v1/; / { aliases { i2c = &missing; }; };', '/dts-v1/; /plugin/; / {};'));
    expect(alias.diagnostics).toContainEqual(expect.objectContaining({code:"target-unresolved", fileName:"platform/config.dts"}));
  });

  it("applies target-path and phandle fragments and keeps their metadata out of the base tree", async () => {
    const overlay = '/dts-v1/; /plugin/; / { board_id = <4>; fragment@0 { target = <&bus>; __overlay__ { first; }; }; fragment@1 { target-path = "/i2c@1"; __overlay__ { second; }; }; };';
    const result = await resolveDtsConfigSetAsync(project(common, overlay));
    expect(result.diagnostics).toEqual([]);
    expect([...result.effective.nodesByLocator.keys()]).toEqual(["/", "/i2c@1"]);
    expect([...result.effective.nodesByLocator.get("/i2c@1")!.properties.keys()]).toEqual(["status", "first", "second"]);
    const unsupported = await resolveDtsConfigSetAsync(project(common, overlay.replace("<&bus>", "<1>")));
    expect(unsupported.diagnostics).toContainEqual(expect.objectContaining({ code:"source-syntax", fileName:"product/overlay.dts" }));
  });

  it("preflights only declared platform include candidates; GCC selects their active conditional branches", () => {
    const input = project('#if BOARD\n#include "drv.h"\n#else\n#include "absent.h"\n#endif\n/ {};', board,
      {"common/drv.h":"#define REG 1", "nanchang/drv.h":"#define REG 2", "unselected.dtsi":'#include "../outside.h"'});
    expect(requiresConfigSetPreprocessing(input)).toBe(true);
    expect(inspectDtsCppIncludes(input)).toEqual([expect.objectContaining({ sourceName:input.entryFile, target:"nanchang/drv.h" })]);
  });
});

describe("native pinned CPP platform selection", () => {
  it("collects active syntax and compiler failures across base and product entries", async () => {
    const device = "/ { n {\n a = ;\n b = ;\n}; };";
    const header = "#error first failure\n#error second failure";
    const input = project('#if 1\n#include "broken.dtsi"\n#else\n#include "inactive.dtsi"\n#endif',
      '#include "product.h"\n/ {};', {
        "nanchang/broken.dtsi": device, "nanchang/product.h": header, "nanchang/inactive.dtsi": "#error inactive",
      });
    const result = await resolveDtsConfigSetAsync({...input, collectSourceDiagnostics:true});
    expect(result.diagnostics.map(row => [row.code,row.fileName,row.offset])).toEqual([
      ["preprocess-origin","nanchang/broken.dtsi",device.indexOf("a = ;") + 4],
      ["preprocess-origin","nanchang/broken.dtsi",device.indexOf("b = ;") + 4],
      ["preprocess-failed","nanchang/product.h",0],
      ["preprocess-failed","nanchang/product.h",header.indexOf("#error second")],
    ]);
    expect(result.effective.nodesByLocator.size).toBe(0);
    expect(result.preprocessing).toBeUndefined();
  });

  it("reserves only matching project inputs for quoted and angle includes", () => {
    const mounts = {directories:[],fallbackDirectories:[],members:{},pendingProjectPaths:["dir/board.h"]};
    const files = new Map();
    expect(resolveIncludeTarget("dir/parent.dtsi","board.h",[],files,mounts,true)).toHaveProperty("projectPath","dir/board.h");
    expect(resolveIncludeTarget("dir/parent.dtsi","board.h",[],files,mounts,false)).not.toHaveProperty("projectPath");
    expect(resolveIncludeTarget("dir/parent.dtsi","dir/board.h",[],files,mounts,false)).toHaveProperty("projectPath","dir/board.h");
    expect(resolveIncludeTarget("config.dts","board.h",["dir"],files,mounts,false)).toHaveProperty("projectPath","dir/board.h");
    files.set("board.h",{});
    expect(resolveIncludeTarget("config.dts","board.h",["dir"],files,{...mounts,members:{"board.h":"board.h"}},false)).toEqual({ok:true,fileName:"board.h"});
  });
  const base = [
    '/dts-v1/;', '#include "defs.h"', '#if BOARD == 2', '#include "nodes/bus.dtsi"',
    '#else', '#include "missing-when-active.h"', '#include "unused-broken.h"', '#endif',
  ].join("\n");
  const sources = {
    "common/defs.h": "#define BOARD 1\n",
    "nanchang/defs.h": "#define BOARD 2\n",
    "common/nodes/bus.dtsi": '/ { bus: i2c@1 { chosen = <1>; }; };',
    "nanchang/nodes/bus.dtsi": '/ { bus: i2c@2 { chosen = <BOARD>; }; };',
    "common/unused-broken.h": '#line 100 "unavailable.h"\n',
  };
  it("preprocesses the winning files in active branches and keeps original source offsets", async () => {
    const input = project(base, '/dts-v1/; /plugin/; &bus { enabled; };', sources);
    const active: DtsIncludeResolution[] = [];
    const result = await resolveDtsConfigSetAsync({...input,onInclude:edge => active.push(edge)});
    expect(active.map(edge => [edge.line,edge.requestedPath,edge.targetSourceName])).toEqual([
      [2,"defs.h","nanchang/defs.h"], [4,"nodes/bus.dtsi","nanchang/nodes/bus.dtsi"],
    ]);
    expect(result.diagnostics).toEqual([]);
    expect(result.sourceFiles.sort()).toEqual(["nanchang/defs.h", "nanchang/nodes/bus.dtsi", "platform/config.dts", "product/overlay.dts"]);
    const cell = result.effective.nodesByLocator.get("/i2c@2")!.properties.get("chosen")!;
    expect(cell.value).toMatchObject({ kind: "cells", groups: [[{ value: "2" }]] });
    const origin = cell.sourceChain[0]!.origin!;
    expect(origin.fileVersionId).toBe("version:nanchang/nodes/bus.dtsi");
    expect(sources["nanchang/nodes/bus.dtsi"].slice(origin.start, origin.end)).toBe("<BOARD>");
  });
  it("reports a now-active missing file at its original include", async () => {
    const input = project(base, "/dts-v1/; /plugin/; / {};", sources);
    const result = await resolveDtsConfigSetAsync({...input, platformPackageMounts:["nanchang","common"]});
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ severity:"error",fileName:"platform/config.dts",
      offset:base.indexOf('#include "missing-when-active.h"'), message:expect.stringContaining("missing-when-active.h") }));
  });
});
