import { describe, expect, it } from "vitest";
import { inspectDtsCppIncludes, dtsPreprocessingInputDigest } from "../dts/cppSources";
import { resolveDtsConfigSetAsync, type DtsIncludeResolution } from "../dts/configSetResolver";
import { mountsForEntry, resolveIncludeTarget, withProjectLayers, type ProjectSourceLayers } from "../dts/includeTarget";
import { platformSourceLayout } from "../shared-dtsi/platformSourceLayout";
import { nativeDtcInputs } from "./nativeDtcInputs";
import { retargetProjectIncludes } from "./projectSourcePath";
import { projectIncludeResolutions, projectSourceLayout } from "./projectSourceLayout";

const platform = { name: "nanchang", resourceId: "platform", versionId: "v3", mountPath: "",
  item: { manifest: {}, members: [{ id:"platform-pin", sourceName:"pin.dtsi" }, { id:"bridge", sourceName:"bridge.dtsi" }] } };
const packages = platformSourceLayout([platform], [platform]);

function fixture(board: string, projectValue: number, provided: string[] = [], required: string[] = []) {
  const member = (fileId: string, sourceName: string, content: string) => ({ fileId, fileVersionId: fileId + "-v1", sourceName, format: "dts", content });
  const inputs = [
    member("platform_config_platform", "config.dts", '/dts-v1/;\n/ { core: board {}; };\n/include/ "bridge.dtsi"'),
    member("bridge", "bridge.dtsi", '/include/ "pin.dtsi"'),
    member("platform-pin", "pin.dtsi", '&core { count = <1>; };'),
    member(board + "-root", "overlay.dts", '/dts-v1/;\n/plugin/;\n/include/ "bridge.dtsi"\n/include/ "lcdkit3.0/default/panel.dtsi"\n/include/ "lcdkit3.0/cmm/panel.dtsi"'),
    member(board + "-pin", "pin.dtsi", '&core { count = <' + projectValue + '>; };'),
    member(board + "-default", "lcdkit3.0/default/panel.dtsi", '&core { default-panel {}; };'),
    member(board + "-panel", "lcdkit3.0/cmm/panel.dtsi", '&core { cmm-panel {}; };'),
  ];
  const { members, layers } = projectSourceLayout(inputs, new Set(["platform-pin","bridge"]), packages.mounts, provided, required);
  const files = new Map(members.map(row => [row.sourceName, row]));
  const input = { entryFile:"config.dts", overlayOrder:["overlay.dts"], includeSearchPaths:["."], platformPackageMounts:withProjectLayers(packages.mounts, layers),
    files, requireExactOrigins:true };
  return { members, layers, input };
}

describe("project and platform include namespaces", () => {
  it.each([["CMM", 41], ["CMS", 52]] as const)("freezes the effective value and original version for project %s", async (board, value) => {
    const {input,layers,members} = fixture(board, value);
    const edges: DtsIncludeResolution[] = [];
    const result = await resolveDtsConfigSetAsync({ ...input, onInclude: edge => edges.push(edge) });
    expect(result.diagnostics).toEqual([]);
    const count = result.effective.nodesByLocator.get("/board")?.properties.get("count");
    expect(count?.sourceChain.map(source => [source.rawText, source.origin?.fileVersionId])).toEqual([
      ["<1>", "platform-pin-v1"], [`<${value}>`, board + "-pin-v1"],
    ]);
    expect(result.effective.nodesByLocator.has("/board/default-panel")).toBe(true);
    expect(result.effective.nodesByLocator.has("/board/cmm-panel")).toBe(true);
    const shared = { logicalName:"pin.dtsi", memberId:"platform-pin", resourceId:"platform", versionId:"v3", resourceName:"nanchang", resourceVersion:3 };
    const provenance = projectIncludeResolutions(edges, layers, members, new Map([["pin.dtsi", shared]]));
    expect(provenance.filter(row => row.sourceName === "bridge.dtsi")).toMatchObject([
      { entryFile:"config.dts", line:1, origin:"platform", memberId:"platform-pin", targetSourceName:"pin.dtsi" },
      { entryFile:"overlay.dts", line:1, origin:"project", targetFileId:board+"-pin", targetSourceName:"pin.dtsi" },
    ]);
    const native = nativeDtcInputs(input.files, [input.entryFile,...input.overlayOrder], [], input.platformPackageMounts);
    expect(native.issue).toBeUndefined();
    expect(native.files.get("unit-0/bridge.dtsi")?.content).toBe('/include/ "pin.dtsi"');
    expect(native.files.get("unit-1/bridge.dtsi")?.content).toBe('/include/ "'+layers.files["pin.dtsi"]+'"');
    expect(input.files.get("bridge.dtsi")?.content).toBe('/include/ "pin.dtsi"');
    const cpp = inspectDtsCppIncludes(input);
    expect(cpp.filter(edge => edge.sourceName === "bridge.dtsi").map(edge => edge.target)).toEqual(["pin.dtsi", layers.files["pin.dtsi"]]);
  });

  it("requires only active project-supplied paths and honors a base declaration", async () => {
    const { input, layers } = fixture("CMM", 77, ["pin.dtsi"], ["unused.dtsi"]);
    const file = layers.files["pin.dtsi"]!;
    const result = await resolveDtsConfigSetAsync(input);
    expect(result.diagnostics).toEqual([]);
    expect(result.effective.nodesByLocator.get("/board")?.properties.get("count")?.sourceChain.map(row=>row.fileName)).toEqual([file,file]);
    input.files.delete(file);
    expect((await resolveDtsConfigSetAsync(input)).diagnostics.filter(row=>row.code === "include-missing")).toHaveLength(2);
    const onlyProduct = fixture("CMS", 78, [], ["pin.dtsi"]);
    onlyProduct.input.files.delete(onlyProduct.layers.files["pin.dtsi"]!);
    const edges: DtsIncludeResolution[] = [];
    const missing = await resolveDtsConfigSetAsync({ ...onlyProduct.input, onInclude: edge => edges.push(edge) });
    expect(missing.diagnostics.filter(row=>row.code === "include-missing")).toHaveLength(1);
    expect(edges.filter(row=>row.sourceName === "bridge.dtsi").map(row=>row.targetSourceName)).toEqual(["pin.dtsi",undefined]);
  });

  it.each(["/include/", "#include"])("corrects project paths without rewriting the base %s or leaking storage names", directive => {
    const { input, layers } = fixture("CMM", 23);
    const product = input.files.get("overlay.dts")!;
    input.files.set("overlay.dts", { ...product, content:`/dts-v1/;\n/plugin/;\n${directive} "pin.dtsi"\n` });
    const from = layers.files["pin.dtsi"]!, to = "board/new-pin.dtsi";
    const paths: Record<string, string> = { ...layers.files, [to]:to };
    delete paths["pin.dtsi"];
    const next = withProjectLayers(packages.mounts, { ...layers, files:paths });
    const sharedNames = new Set(["config.dts","bridge.dtsi","pin.dtsi"]);
    const corrected = retargetProjectIncludes({ ...input, defines:{} }, from, to, sharedNames, next);
    expect(corrected.files.get("overlay.dts")?.content).toContain(directive + ' "./board/new-pin.dtsi"');
    expect(corrected.files.get("bridge.dtsi")?.content).toBe('/include/ "pin.dtsi"');
    expect(corrected.references).toHaveLength(1);
  });

  it("uses the first matching search location before applying its private or package priority", async () => {
    const resource = { ...platform, item:{manifest:{}, members:[
      {id:"root-pin",sourceName:"pin.dtsi"}, {id:"consumer",sourceName:"dir/consumer.dtsi"}, {id:"root-header",sourceName:"board.h"},
    ]}};
    const mounts = platformSourceLayout([resource], [resource]).mounts;
    const files = new Map([
      ["config.dts",{fileVersionId:"set", content:'/dts-v1/;\n/include/ "pin.dtsi"'}],
      ["pin.dtsi",{fileVersionId:"published", content:'/ { platform-pin {}; };'}],
      ["dir/consumer.dtsi",{fileVersionId:"consumer", content:'/ {};'}],
      ["board.h",{fileVersionId:"root-header", content:"#define VALUE 3"}],
      ["board/private-pin.dtsi",{fileVersionId:"private", content:'/ { project-pin {}; };'}],
      ["board/private-header.h",{fileVersionId:"private-header", content:"#define VALUE 4"}],
    ]);
    const basePaths = ["include/pin.dtsi","dir/board.h"];
    const layers: ProjectSourceLayers = {schemaVersion:"dts-project-layers/v1", projectProvidedPaths:basePaths, requiredPrivatePaths:[],
      files:{"include/pin.dtsi":"board/private-pin.dtsi","dir/board.h":"board/private-header.h"}, packageMounts:mounts};
    const lookup = withProjectLayers(mounts,layers);
    // Older manifests record only physical mount directories. Keep their exact previous angle lookup.
    expect(resolveIncludeTarget("dir/consumer.dtsi","./board.h",[],new Map([["dir/board.h",true],["board.h",true]]),[""],false))
      .toEqual({ok:true,fileName:"dir/board.h"});
    const input = {entryFile:"config.dts", overlayOrder:[], files, includeSearchPaths:["include"], platformPackageMounts:lookup};
    expect((await resolveDtsConfigSetAsync(input)).sourceFiles).toEqual(["config.dts","pin.dtsi"]);
    for (const scoped of [lookup, mountsForEntry(lookup,true)]) {
      expect(resolveIncludeTarget("dir/consumer.dtsi","board.h",["include"],files,scoped,true)).toEqual({ok:true,fileName:"board/private-header.h"});
      expect(resolveIncludeTarget("dir/consumer.dtsi","board.h",["include"],files,scoped,false)).toEqual({ok:true,fileName:"board.h"});
      expect(resolveIncludeTarget("dir/consumer.dtsi","./board.h",["include"],files,scoped,false)).toEqual({ok:true,fileName:"board.h"});
      expect(resolveIncludeTarget("config.dts","pin.dtsi",["include"],files,scoped,true)).toEqual({ok:true,fileName:"pin.dtsi"});
    }
    files.delete("pin.dtsi");
    expect((await resolveDtsConfigSetAsync(input)).sourceFiles).toEqual(["config.dts","board/private-pin.dtsi"]);
    files.delete("board/private-pin.dtsi");
    expect((await resolveDtsConfigSetAsync(input)).diagnostics[0]).toMatchObject({code:"include-missing", fileName:"config.dts", message:expect.stringContaining("include/pin.dtsi")});
  });

  it("looks up logical search directories inside legacy picker folders in new layered revisions", () => {
    const resource = {...platform, item:{manifest:{}, members:[{id:"old-header",sourceName:"nanchang/include/clock.h"}]}};
    const {mounts} = platformSourceLayout([resource], [resource]);
    const files = new Map([["nanchang/include/clock.h", true]]);
    const frozen: ProjectSourceLayers = {schemaVersion:"dts-project-layers/v1", files:{}, requiredPrivatePaths:[], projectProvidedPaths:[], packageMounts:mounts};
    expect(resolveIncludeTarget("config.dts","clock.h",["include"],files,withProjectLayers(mounts, frozen),false))
      .toEqual({ok:true,fileName:"nanchang/include/clock.h"});
  });

  it("tracks active controlled CPP includes separately for base and product, including prepared replay", async () => {
    const {input, layers} = fixture("CMM", 23);
    const bridge = input.files.get("bridge.dtsi")!;
    input.files.set("bridge.dtsi", { ...bridge, content: '#if 0\n#include "absent.dtsi"\n#endif\n#include "pin.dtsi"\n' });
    const edges: DtsIncludeResolution[] = [];
    const result = await resolveDtsConfigSetAsync({ ...input, onInclude: edge => edges.push(edge) });
    expect(result.diagnostics).toEqual([]);
    expect(result.preprocessing).toBeDefined();
    expect(edges.filter(edge => edge.sourceName === "bridge.dtsi").map(edge => [edge.entryFile, edge.line, edge.targetSourceName])).toEqual([
      ["config.dts",4,"pin.dtsi"], ["overlay.dts",4,layers.files["pin.dtsi"]],
    ]);
    expect(edges.some(edge => edge.requestedPath === "absent.dtsi")).toBe(false);
    const replay: DtsIncludeResolution[] = [];
    const restored = await resolveDtsConfigSetAsync({ ...input, preparedSources:result.preprocessing, onInclude: edge => replay.push(edge) });
    expect(restored.diagnostics).toEqual([]);
    expect(replay).toEqual(edges);
    const count = restored.effective.nodesByLocator.get("/board")?.properties.get("count");
    expect(count?.sourceChain.map(source => source.origin?.fileVersionId)).toEqual(["platform-pin-v1","CMM-pin-v1"]);
  });

  it("hashes the same lookup rules after JSONB reorders maps", () => {
    const { input, layers } = fixture("CMM", 12);
    const reordered = JSON.parse(JSON.stringify(layers, (_key, value: unknown) => value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).reverse()) : value)) as ProjectSourceLayers;
    expect(dtsPreprocessingInputDigest({ ...input, platformPackageMounts:withProjectLayers(reordered.packageMounts,reordered) }))
      .toBe(dtsPreprocessingInputDigest(input));
  });
});
