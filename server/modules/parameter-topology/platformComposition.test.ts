import { describe, expect, it } from "vitest";
import { inspectDtsCppIncludes } from "../dts/cppSources";
import { resolveDtsConfigSetAsync } from "../dts/configSetResolver";
import { nativeDtcInputs } from "../parameter-files/nativeDtcInputs";
import { platformIncludeMounts } from "./platformComposition";

const decoder = "nanchang_vdec.dtsi";
const nativeEntry = '/dts-v1/;\n' + '\n'.repeat(6) + '/include/ "' + decoder + '"\n/ {};';

describe("directory imports in a pinned platform", () => {
  it.each([
    ["", "", decoder, "nanchang/" + decoder],
    ["", "", "common/" + decoder, decoder],
    ["", "", "common/" + decoder, "nanchang/" + decoder],
    ["common", "nanchang", decoder, "nanchang/" + decoder],
  ])("selects the higher package for mounts [%s, %s] and members [%s, %s]", async (low, high, first, second) => {
    const pins = [{resourceId:"a", versionId:"v1", mountPath:low}, {resourceId:"b", versionId:"v2", mountPath:high}];
    const platformPackageMounts = platformIncludeMounts(pins, new Map([["v1", [first]], ["v2", [second]]]));
    const other = [low, first].filter(Boolean).join("/");
    const selected = [high, second].filter(Boolean).join("/");
    const files = new Map([
      ["config.dts", {content:nativeEntry, fileVersionId:"config"}],
      [other, {content:"/ { common-decoder {}; };", fileVersionId:"common"}],
      [selected, {content:"/ { platform-decoder {}; };", fileVersionId:"platform"}],
    ]);
    const input = {entryFile:"config.dts", files, platformPackageMounts, includeSearchPaths:[], overlayOrder:[]};
    const semantic = await resolveDtsConfigSetAsync(input);
    expect(semantic.diagnostics).toEqual([]);
    expect(semantic.sourceFiles).toEqual(["config.dts", selected]);
    const native = nativeDtcInputs(files, [input.entryFile], [], platformPackageMounts);
    expect(native.issue).toBeUndefined();
    expect([...native.files.keys()]).toEqual(["config.dts", selected]);
    files.set("config.dts", {content:'#include "' + decoder + '"\n', fileVersionId:"cpp"});
    expect(inspectDtsCppIncludes(input)).toEqual([expect.objectContaining({target:selected})]);
  });

  it("keeps physical paths and package-relative siblings and only unwraps one shared top-level directory", async () => {
    const pins = [{resourceId:"a", versionId:"folder", mountPath:"vendor"}, {resourceId:"b", versionId:"mixed", mountPath:"other"}];
    const names = ["nanchang/video/main.dtsi", "nanchang/video/decoder.dtsi"];
    const platformPackageMounts = platformIncludeMounts(pins, new Map([["folder", names], ["mixed", ["a/missing.dtsi", "b/unused.dtsi"]]]));
    const files = new Map(Object.entries({
      "config.dts": '/dts-v1/; /include/ "video/main.dtsi" /include/ "missing.dtsi" / {};',
      "vendor/nanchang/video/main.dtsi": '/include/ "./decoder.dtsi"',
      "vendor/nanchang/video/decoder.dtsi": "/ { decoder {}; };",
      "other/a/missing.dtsi": "/ { unrelated {}; };", "other/b/unused.dtsi": "/ {};",
    }).map(([name, content]) => [name, {content, fileVersionId:name}] as const));
    const input = {entryFile:"config.dts", files, platformPackageMounts, includeSearchPaths:[], overlayOrder:[]};
    expect((await resolveDtsConfigSetAsync(input)).diagnostics).toEqual([expect.objectContaining({code:"include-missing", fileName:"config.dts"})]);
    for (const path of ["video/main.dtsi", "vendor/nanchang/video/main.dtsi", "nanchang/video/main.dtsi"]) {
      files.set("config.dts", {content:'/dts-v1/; /include/ "' + path + '" / {};', fileVersionId:"config"});
      const result = await resolveDtsConfigSetAsync(input);
      expect(result.diagnostics).toEqual([]);
      expect(result.sourceFiles).toEqual(["config.dts", ...names.map(name => "vendor/" + name)]);
    }
  });

  it("resolves each mixed member by pin and keeps root, explicit and missing includes distinct", async () => {
    const pins = ["low", "middle", "high"].map(id => ({resourceId:id, versionId:id, mountPath:""}));
    const paths = new Map([
      ["low", ["bus.dtsi"]],
      ["middle", ["common/bus.dtsi", "common/clock.dtsi"]],
      ["high", ["fastboot.dtsi", "nanchang/fastboot.dtsi", "nanchang/" + decoder, "nanchang/clock.dtsi",
        "headers/isolated.h", "regs/ctrl.h", "nanchang/regs/ctrl.h"]],
    ]);
    const names = new Map([["low", "generic"], ["middle", "common"], ["high", "nanchang"]]);
    const platformPackageMounts = platformIncludeMounts(pins, paths, names);
    const requested = ["fastboot.dtsi", "nanchang/fastboot.dtsi", decoder, "clock.dtsi", "bus.dtsi"];
    const expected = ["fastboot.dtsi", "nanchang/fastboot.dtsi", "nanchang/" + decoder, "nanchang/clock.dtsi", "common/bus.dtsi"];
    const files = new Map([...paths.values()].flat().map(name => [name, {content:"/ {};", fileVersionId:name}]));
    files.set("config.dts", {content:"/dts-v1/;\n" + requested.map(name => '/include/ "' + name + '"').join("\n"), fileVersionId:"config"});
    const input = {entryFile:"config.dts", files, platformPackageMounts, includeSearchPaths:[], overlayOrder:[]};
    const resolved = await resolveDtsConfigSetAsync(input);
    expect(resolved.diagnostics).toEqual([]);
    expect(resolved.sourceFiles).toEqual(["config.dts", ...expected]);
    const native = nativeDtcInputs(files, [input.entryFile], [], platformPackageMounts);
    expect(native.issue).toBeUndefined();
    expect(new Set(native.files.keys())).toEqual(new Set(resolved.sourceFiles));

    files.set("config.dts", {content:requested.map(name => '#include "' + name + '"').join("\n"), fileVersionId:"cpp"});
    expect(inspectDtsCppIncludes(input).map(edge => edge.target)).toEqual(expected);
    files.set("config.dts", {content:"#include <regs/ctrl.h>\n#include <regs/./ctrl.h>", fileVersionId:"angle"});
    expect(inspectDtsCppIncludes(input).map(edge => edge.target)).toEqual(["regs/ctrl.h", "regs/ctrl.h"]);
    files.set("nanchang/private.dtsi", {content:"/ {};", fileVersionId:"private"});
    files.set("config.dts", {content:'/dts-v1/;\n/include/ "isolated.h"\n/include/ "private.dtsi"\n/ {};', fileVersionId:"missing"});
    expect((await resolveDtsConfigSetAsync(input)).diagnostics.map(({code, fileName}) => [code, fileName]))
      .toEqual([["include-missing", "config.dts"], ["include-missing", "config.dts"]]);
    files.set("config.dts", {content:'/dts-v1/; /include/ "private.dtsi" / {};', fileVersionId:"explicit-search"});
    expect((await resolveDtsConfigSetAsync({...input, includeSearchPaths:["nanchang"]})).sourceFiles)
      .toEqual(["config.dts", "nanchang/private.dtsi"]);
  });

  it("recognizes one picker directory evidenced by duplicate paths without flattening genuine subdirectories", async () => {
    const pins = [{resourceId:"board", versionId:"v3", mountPath:"vendor"}];
    const paths = ["fastboot.dtsi", "board/fastboot.dtsi", "board/drivers/" + decoder, "board/drivers/clock.dtsi"];
    const files = new Map(paths.map(path => ["vendor/" + path, {content:"/ {};", fileVersionId:path}]));
    files.set("vendor/board/drivers/" + decoder, {content:'/include/ "./clock.dtsi"', fileVersionId:decoder});
    files.set("config.dts", {content:'/dts-v1/; /include/ "drivers/' + decoder + '" / {};', fileVersionId:"config"});
    const input = {entryFile:"config.dts", files, includeSearchPaths:[], overlayOrder:[]};
    const members = new Map([["v3", paths]]);
    const legacy = await resolveDtsConfigSetAsync({...input, platformPackageMounts:platformIncludeMounts(pins, members)});
    expect(legacy.diagnostics.map(row => row.code)).toEqual(["include-missing"]);
    const platformPackageMounts = platformIncludeMounts(pins, members, new Map([["v3", "My board"]]));
    const result = await resolveDtsConfigSetAsync({...input, platformPackageMounts});
    expect(result.diagnostics).toEqual([]);
    expect(result.sourceFiles).toEqual(["config.dts", "vendor/board/drivers/" + decoder, "vendor/board/drivers/clock.dtsi"]);
    files.set("config.dts", {content:nativeEntry, fileVersionId:"config"});
    expect((await resolveDtsConfigSetAsync({...input, platformPackageMounts})).diagnostics.map(row => row.code)).toEqual(["include-missing"]);
  });

  it("runs the pinned preprocessor on the selected directory member", async () => {
    const pins = [{resourceId:"a", versionId:"flat", mountPath:""}, {resourceId:"b", versionId:"directory", mountPath:""}];
    const names = new Map([["flat", ["decoder.h"]], ["directory", ["nanchang/decoder.h", "extra.dtsi"]]]);
    const files = new Map(Object.entries({
      "config.dts": '/dts-v1/;\n#include <decoder.h>\n/ { video-decoder { clock-id = <CLOCK_ID>; }; };',
      "decoder.h": "#define CLOCK_ID 1\n", "nanchang/decoder.h": "#define CLOCK_ID 2\n", "extra.dtsi": "/ {};",
    }).map(([name, content]) => [name, {content, fileVersionId:name}] as const));
    const result = await resolveDtsConfigSetAsync({entryFile:"config.dts", includeSearchPaths:[], overlayOrder:[],
      platformPackageMounts:platformIncludeMounts(pins, names, new Map([["directory", "nanchang"]])), files});
    expect(result.diagnostics).toEqual([]);
    expect(result.sourceFiles).toContain("nanchang/decoder.h");
    expect(result.sourceFiles).not.toContain("decoder.h");
    expect(result.effective.nodesByLocator.get("/video-decoder")?.properties.get("clock-id")?.value)
      .toMatchObject({kind:"cells", groups:[[{value:"2"}]]});
  });
});
