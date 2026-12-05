import { expect, it } from "vitest";
import { parseDts } from "../dts/parser";
import { sharedDtsiPublicationSource } from "./source";
import { SharedDtsiDiagnostics } from "./diagnostics";
import { sharedDtsiPlatformIncludeSchema, type SharedDtsiPlatformInclude } from "../contracts/dtoSchemas/sharedDtsi";
import { ApiError } from "../../shared/http/errors";

function draftWithFiles(files: Record<string, string>): Parameters<typeof sharedDtsiPublicationSource>[0] {
  return {
    id: "11111111-1111-4111-8111-111111111111", resourceId: "22222222-2222-4222-8222-222222222222",
    name: "PMIC", revision: 1, updatedAt: "2026-10-30T00:00:00Z", changeDescription: "Import PMIC fragments",
    members: Object.entries(files).map(([sourceName, content], i) => ({
      id: `33333333-3333-4333-8333-${String(i).padStart(12, "0")}`, sourceName, content,
    })),
  };
}

async function missingIncludes(input: ReturnType<typeof draftWithFiles>): Promise<SharedDtsiPlatformInclude[]> {
  try { await sharedDtsiPublicationSource(input); }
  catch (error) {
    if (!(error instanceof ApiError) || !Array.isArray(error.details.diagnostics)) throw error;
    return error.details.diagnostics.flatMap(diagnostic => {
      const occurrence = sharedDtsiPlatformIncludeSchema.safeParse(diagnostic.platformInclude);
      return occurrence.success ? [occurrence.data] : [];
    });
  }
  throw new Error("Expected missing source diagnostics");
}

it("requires each original include occurrence and withholds semantic claims for its translation unit", async () => {
  const raw = '/* platform file */\r\n  /include/ "dpu_mediadfx.dtsi"\r\n/include/ "dpu_mediadfx.dtsi"\r\n/ { node { compatible = "example,partial"; }; };';
  const draft = draftWithFiles({"entry.dtsi": '/include/ "display.dtsi"', "display.dtsi":raw,
    "independent.dtsi": '/ { other { compatible = "example,checked"; }; };'});
  const missing = await missingIncludes(draft);
  expect(missing).toMatchObject([
    {memberId:draft.members[1]!.id, sourceName:"display.dtsi",directive:"/include/",target:"dpu_mediadfx.dtsi",quoted:true,line:2,column:3,offset:raw.indexOf("/include/")},
    {memberId:draft.members[1]!.id, sourceName:"display.dtsi",directive:"/include/",target:"dpu_mediadfx.dtsi",quoted:true,line:3,column:1,offset:raw.lastIndexOf("/include/")},
  ]);
  expect(await missingIncludes({...draft,platformIncludes:missing.slice(0,1)})).toEqual(missing.slice(1));
  const result=await sharedDtsiPublicationSource({...draft,platformIncludes:missing});
  expect(result.manifest.platformIncludes).toEqual(missing);
  expect(result.manifest.partialSemantics).toEqual({skippedEntries:["entry.dtsi"]});
  expect(result.manifest.compatibleSelectors).toEqual(["example,checked"]);
  expect(result.members[1]!.content).toBe(raw);
  draft.members[1]!.content = '\n' + raw;
  await expect(sharedDtsiPublicationSource({...draft,platformIncludes:missing})).rejects.toMatchObject({
    details:{diagnostics:expect.arrayContaining([expect.objectContaining({message:expect.stringContaining("此前确认")})])},
  });
});

it("defers an external CPP header without evaluating conditions that depend on its macros", async () => {
  const raw = '/*原文*/\r\n   #include <board-values.h>\r\n#if EXTERNAL_LIMIT\n/ { limit = <17>; };\n#else\n/ { wrong { compatible = "bad,assumption"; }; };\n#endif';
  const draft = draftWithFiles({"conditional.dtsi":raw,"native.dtsi":'/ { partial: test { compatible = "ok,checked"; }; };'});
  const includes = await missingIncludes(draft);
  expect(includes).toMatchObject([{directive:"#include",target:"board-values.h",quoted:false,offset:raw.indexOf("#"),line:2,column:4}]);
  const result = await sharedDtsiPublicationSource({...draft,platformIncludes:includes});
  expect(result.preprocessing).toBeNull();
  expect(result.manifest.buildInputs.preprocessing).toBeUndefined();
  expect(result.manifest.compatibleSelectors).toEqual(["ok,checked"]);
  expect(result.manifest.partialSemantics?.skippedEntries).toEqual(["conditional.dtsi"]);
});

it("never offers platform acknowledgement for escaping, computed or ambiguous include paths", async () => {
  const draft = draftWithFiles({"board.dtsi": '#include "../outside.h"\n#include FILE_MACRO\n#include <ambiguous.h>\n',
    "root1/ambiguous.h":"#define A 4","root2/ambiguous.h":"#define A 5"});
  draft.buildInputs = { includeSearchPaths:["root1","root2"], defines:{} };
  expect(await missingIncludes(draft)).toEqual([]);
  expect(await missingIncludes(draftWithFiles({"board.dtsi":'/include/ "../outside.dtsi"'}))).toEqual([]);
});

it.each(["/include/", "#include"])("imports digit-leading display-port properties through %s", async directive => {
  const content = `/ {
    display-port {
      1st_connection /* preferred */ = "dfp_d";
      2nd_connection = "dfp_d";
    };
  };`;
  const draft = draftWithFiles({
    "board.dts": `${directive} "display-port.dtsi"\n`,
    "display-port.dtsi": content,
  });
  const { members } = await sharedDtsiPublicationSource(draft);
  const imported = members.find(member => member.sourceName === "display-port.dtsi")!;
  expect(imported.content).toBe(content);
  expect(parseDts(imported.content).topLevel[0]?.children).toMatchObject([{
    name: "display-port",
    children: [
      { kind: "property", name: "1st_connection", value: { kind: "strings", values: ["dfp_d"] } },
      { kind: "property", name: "2nd_connection", value: { kind: "strings", values: ["dfp_d"] } },
    ],
  }]);
});

it("resolves local aliases and reports external labels and absolute paths in property data", async () => {
  const source = '/ { aliases { i2c2 = &i2c2; serial0 = &serial0; }; i2c2: bus@1,0 {}; device { routes = &i2c2,&serial0,&{/bus@1,0},&{/soc/external@2,0}; }; };';
  const result = await sharedDtsiPublicationSource(draftWithFiles({ "lib.dtsi": source }));
  expect(result.members[0]?.content).toBe(source);
  expect(result.manifest.externalReferences).toEqual(["&{/soc/external@2,0}", "serial0"]);
});

it.each(["loose members", "included members"])("accepts repeated labels on the same node in %s", async mode => {
  const files: Record<string, string> = {
    "rtc.dtsi": '/ { spmi: spmi { pmic: pmic@0 { rtc { compatible = "vendor,rtc"; interrupt-parent = <&pmic>; }; }; }; };',
    "gpio.dtsi": '/ { spmi: spmi { pmic: pmic@0 { gpio { compatible = "vendor,gpio"; clocks = <&ext_clk>; }; }; }; };',
  };
  if (mode === "included members") files["board.dts"] = '/dts-v1/;\n/include/ "rtc.dtsi"\n/include/ "gpio.dtsi"';
  const draft = draftWithFiles(files);
  const { manifest, members } = await sharedDtsiPublicationSource(draft);
  expect(manifest.compatibleSelectors).toEqual(["vendor,gpio", "vendor,rtc"]);
  expect(manifest.externalReferences).toEqual(["ext_clk"]);
  expect(members).toMatchObject(draft.members);
});

it.each(["separate roots", "/include/", "#include"])("keeps both board-specific I2C declarations for %s", async mode => {
  const files: Record<string, string> = {
    "huawei_nfc.dtsi": '/ { amba { i2c1: i2c@FDF0A000 { pn547_nfc: nfc@28 { status = "disabled"; }; }; }; };',
    "huawei_usbpd.dtsi": '/ { amba { i2c1: i2c@FFD72000 { fusb30x_i2c1@22 { compatible = "fairchild,fusb302"; reg = <0x22>; status = "disabled"; }; }; }; };',
  };
  if (mode !== "separate roots") files["overlay.dts"] = `${mode} "huawei_nfc.dtsi"\n${mode} "huawei_usbpd.dtsi"`;
  const draft = draftWithFiles(files);
  const result = await sharedDtsiPublicationSource(draft);
  expect(result.members).toMatchObject(draft.members);
  expect(result.ambiguousLabels).toEqual(new Set(["i2c1"]));
  expect(result.manifest.compatibleSelectors).toEqual(["fairchild,fusb302"]);
});

it.each([0, 1])("uses only the I2C binding selected by the board macro NFC=%i", async nfc => {
  const draft = draftWithFiles({
    "overlay.dts": '#if NFC\n#include "nfc.dtsi"\n#else\n#include "usbpd.dtsi"\n#endif\n&i2c1 { status = "okay"; };',
    "nfc.dtsi": '/ { amba { i2c1: i2c@FDF0A000 { compatible = "test,nfc"; }; }; };',
    "usbpd.dtsi": '/ { amba { i2c1: i2c@FFD72000 { compatible = "test,usbpd"; }; }; };',
  });
  draft.buildInputs = { includeSearchPaths: [], defines: { NFC: String(nfc) } };
  const result = await sharedDtsiPublicationSource(draft);
  expect(result.ambiguousLabels.size).toBe(0);
  expect(result.manifest.externalReferences).toEqual([]);
  expect(result.manifest.compatibleSelectors).toEqual([nfc ? "test,nfc" : "test,usbpd"]);
});

it("locates a same-file conflict in the included file and identifies both node paths", async () => {
  const draft = draftWithFiles({
    "board.dts": '/dts-v1/;\n/include/ "pmic.dtsi"',
    "pmic.dtsi": "/ { spmi: spmi { pmic: pmic@0 {};\n  pmic: pmic@1 {};\n}; };",
  });
  await expect(sharedDtsiPublicationSource(draft)).rejects.toMatchObject({
    details: { diagnostics: [{ sourceName: "pmic.dtsi", line: 2, column: 3,
      message: expect.stringMatching(/pmic.*\/spmi\/pmic@0.*\/spmi\/pmic@1/u) }] },
  });
});

it("detects the same declaration expanded twice in one entry, even through different include chains", async () => {
  const draft = draftWithFiles({
    "board.dts": '/include/ "first.dtsi"\n/include/ "second.dtsi"',
    "first.dtsi": '/include/ "common.dtsi"',
    "second.dtsi": '/ { spmi: spmi {}; };\n/include/ "common.dtsi"',
    "common.dtsi": "/ {\n  spmi: spmi {};\n};",
  });
  await expect(sharedDtsiPublicationSource(draft)).rejects.toMatchObject({
    details: { diagnostics: [{ sourceName: "common.dtsi", line: 2, column: 3,
      message: expect.stringContaining("重复") }] },
  });
});

it("allows separate entries to include the same labelled source once each", async () => {
  const draft = draftWithFiles({
    "first.dts": '/include/ "common.dtsi"',
    "second.dts": '/include/ "common.dtsi"',
    "common.dtsi": '/ { spmi: spmi { clock = <&external>; }; };',
  });
  const { manifest } = await sharedDtsiPublicationSource(draft);
  expect(manifest.externalReferences).toEqual(["external"]);
});

it.each(["/include/", "#include"])("reopens a labelled sibling at the same absolute path through %s", async directive => {
  const content = '/ { amba { i2c6: i2c@FFD6A000 {}; i2c6: i2c@FFD6A000 {}; }; };';
  const draft = draftWithFiles({
    "overlay.dts": `${directive} "huawei_usbpd.dtsi"\n&i2c6 { status = "okay"; };`,
    "huawei_usbpd.dtsi": content,
  });
  const result = await sharedDtsiPublicationSource(draft);
  expect(result.members).toMatchObject(draft.members);
  expect(result.ambiguousLabels.size).toBe(0);
  expect(result.manifest.externalReferences).toEqual([]);
});

it("rejects repeated labels whose parent paths cannot be resolved", async () => {
  const content = "&first { dev: device {}; }; &second { dev: device {}; };";
  await expect(sharedDtsiPublicationSource(draftWithFiles({ "shared.dtsi": content }))).rejects.toMatchObject({
    code: "VALIDATION_FAILED", details: { diagnostics: [expect.objectContaining({ sourceName: "shared.dtsi", line: 1 })] },
  });
});

it.each(["/include/", "#include"])("locates a missing property name inside a %s member", async directive => {
  const draft = draftWithFiles({
    "board.dts": `/dts-v1/;\n${directive} "parts/device.dtsi"\n`,
    "parts/device.dtsi": "/ {\n  device {\n    = <1>;\n  };\n};\n",
  });
  await expect(sharedDtsiPublicationSource(draft)).rejects.toMatchObject({
    code: "VALIDATION_FAILED",
    details: { diagnostics: [expect.objectContaining({
      sourceName: "parts/device.dtsi", line: 3, column: 5, message: expect.stringContaining("属性名"),
    })] },
  });
});

it("locates the original line when a macro removes the property name", async () => {
  const draft = draftWithFiles({
    "board.dts": '#include "parts/device.dtsi"\n',
    "parts/device.dtsi": "#define EMPTY\n/ {\n    EMPTY = <1>;\n};\n",
  });
  await expect(sharedDtsiPublicationSource(draft)).rejects.toMatchObject({
    details: { diagnostics: [expect.objectContaining({
      sourceName: "parts/device.dtsi", line: 3, column: 1, message: expect.stringMatching(/属性名.*行首/u),
    })] },
  });
});

it("reports an empty assignment at its real source location", async () => {
  const draft: Parameters<typeof sharedDtsiPublicationSource>[0] = {
    id:"11111111-1111-4111-8111-111111111111", resourceId:"22222222-2222-4222-8222-222222222222",
    name:"shared",revision:1,updatedAt:"2026-10-30T00:00:00Z",changeDescription:"首次发布",
    members:[{id:"33333333-3333-4333-8333-333333333333",sourceName:"shared.dtsi",content:"/ {\n  node { status = ; };\n};\n"}]
  };
  await expect(sharedDtsiPublicationSource(draft)).rejects.toMatchObject({
    message: expect.stringMatching(/^shared\.dtsi:2:\d+：属性赋值缺少值。$/),
    details: {diagnostics:[expect.objectContaining({sourceName:"shared.dtsi",line:2,message:"属性赋值缺少值。"})]}
  });
});

it("does not invent a source position for a build setting error", async () => {
  const draft: Parameters<typeof sharedDtsiPublicationSource>[0] = {
    id:"11111111-1111-4111-8111-111111111111", resourceId:"22222222-2222-4222-8222-222222222222",
    name:"shared",revision:1,updatedAt:"2026-10-30T00:00:00Z",changeDescription:"首次发布",
    members:[{id:"33333333-3333-4333-8333-333333333333",sourceName:"shared.dtsi",content:"/ { node {}; };"}],
    buildInputs:{includeSearchPaths:[],defines:{DANGEROUS:"__TIME__"}}
  };
  await expect(sharedDtsiPublicationSource(draft)).rejects.toMatchObject({
    message:expect.stringMatching(/^构建宏 DANGEROUS/),details:{reason:"preprocess-input"}
  });
});

it("does not invent line one for a file-wide preprocessing check", async () => {
  const draft: Parameters<typeof sharedDtsiPublicationSource>[0] = {
    id:"11111111-1111-4111-8111-111111111111", resourceId:"22222222-2222-4222-8222-222222222222",
    name:"shared",revision:1,updatedAt:"2026-10-30T00:00:00Z",changeDescription:"首次发布",
    members:[{id:"33333333-3333-4333-8333-333333333333",sourceName:"shared.dtsi",content:'#define ENABLED 1\n/ { node { text = "??"; }; };\n'}]
  };
  await expect(sharedDtsiPublicationSource(draft)).rejects.toMatchObject({
    message:expect.stringMatching(/^shared\.dtsi：/),details:{reason:"preprocess-input"}
  });
});

it("uses the parser offset instead of matching location-like source text", async () => {
  const draft: Parameters<typeof sharedDtsiPublicationSource>[0] = {
    id:"11111111-1111-4111-8111-111111111111", resourceId:"22222222-2222-4222-8222-222222222222",
    name:"shared",revision:1,updatedAt:"2026-10-30T00:00:00Z",changeDescription:"首次发布",
    members:[{id:"33333333-3333-4333-8333-333333333333",sourceName:"shared.dtsi",content:'/ "at 0" { node {}; };'}]
  };
  await expect(sharedDtsiPublicationSource(draft)).rejects.toMatchObject({
    details:{diagnostics:[expect.objectContaining({sourceName:"shared.dtsi",line:1,column:3})]}
  });
});

it("deduplicates recovered syntax diagnostics at original CRLF locations across two roots", async () => {
  const input = draftWithFiles({
    "a.dts": '/include/ "part.dtsi"',
    "b.dts": '/include/ "part.dtsi"',
    "part.dtsi": '/ {\r\n  first = ;\r\n  second = ;\r\n};',
  });
  await expect(sharedDtsiPublicationSource(input)).rejects.toMatchObject({ details: { diagnostics: [
    {sourceName:"part.dtsi",line:2,column:11,message:"属性赋值缺少值。"},
    {sourceName:"part.dtsi",line:3,column:12,message:"属性赋值缺少值。"},
  ] } });
});

it("reports native errors alongside independent CPP preflight failures", async () => {
  const input = draftWithFiles({
    "trace.dtsi": '#line 1 "elsewhere.dtsi"\n#include "missing.h"\n',
    "native.dtsi": "/ { first = ; second = ; };",
  });
  await expect(sharedDtsiPublicationSource(input)).rejects.toMatchObject({ details: { diagnostics: [
    expect.objectContaining({sourceName:"trace.dtsi",line:1}),
    expect.objectContaining({sourceName:"trace.dtsi",line:2}),
    expect.objectContaining({sourceName:"native.dtsi",line:1,column:13}),
    expect.objectContaining({sourceName:"native.dtsi",line:1,column:24}),
  ] } });
});

it("checks independent #include roots when another CPP root has an invalid directive", async () => {
  const input = draftWithFiles({
    "broken.dtsi": "#line 200\n",
    "board.dts": '#include "trace.dtsi"\n',
    "trace.dtsi": "/ { sink = ; };",
  });
  await expect(sharedDtsiPublicationSource(input)).rejects.toMatchObject({ details: { diagnostics: [
    expect.objectContaining({sourceName:"broken.dtsi",line:1}),
    expect.objectContaining({sourceName:"trace.dtsi",line:1,column:12}),
  ] } });
});

it("stops with an explicit diagnostic when unique diagnostic text exceeds its budget", () => {
  const diagnostics = new SharedDtsiDiagnostics(new Map());
  expect(() => {
    for (let i = 0; i < 2048; i++) diagnostics.add(undefined, undefined, `${i} ${"x".repeat(1024)}`);
  }).toThrow(expect.objectContaining({ details: { diagnostics: expect.arrayContaining([
    expect.objectContaining({message:expect.stringContaining("1 MiB")}),
  ]) } }));
});

it("preserves binary references as distinct source literals and reports malformed incbin once", async () => {
  const files = {
    "lib.dtsi": '/ { device { a = /incbin/("blobs/a.dtb"); b = /incbin/("b.bin", 0, 4); c = /incbin/("b.bin"); note = "/incbin/(example)"; }; };',
  };
  const {manifest, members} = await sharedDtsiPublicationSource(draftWithFiles(files));
  expect(members[0]?.content).toBe(files["lib.dtsi"]);
  expect(manifest.externalBinaryReferences).toEqual(["b.bin", "blobs/a.dtb"]);
  expect(manifest.includeGraph).toEqual([]);
  expect(manifest.externalReferences).toEqual([]);
  await expect(sharedDtsiPublicationSource(draftWithFiles({
    "lib.dtsi": '/ { device {\n  blob = /incbin/("a.bin", 2);\n}; };',
  }))).rejects.toMatchObject({details:{diagnostics:[
    {sourceName:"lib.dtsi",line:2,message:expect.stringContaining("/incbin/")},
  ]}});
});

it("inventories only the #include build's active binary references", async () => {
  const draft = draftWithFiles({
    "board.dts": '#include "trace.dtsi"',
    "trace.dtsi": '/ { device {\n#if ACTIVE\n  blob = /incbin/("active.dtb");\n#else\n  blob = /incbin/("inactive.dtb");\n#endif\n}; };',
  });
  draft.buildInputs = {includeSearchPaths:[], defines:{ACTIVE:"1"}};
  const source = await sharedDtsiPublicationSource(draft);
  expect(source.manifest.externalBinaryReferences).toEqual(["active.dtb"]);
  expect(source.preprocessing?.receipt).toBeDefined();
});
