import { expect, it } from "vitest";
import { DtsIncbinError } from "../../../src/domain/dts/incbin";
import { dtsValuesEquivalent } from "../../../src/domain/parameter-topology/dtsValueEquality";
import { inspectDtsCppIncludes, prepareDtsSources } from "./cppSources";
import { parseDtsForDiagnostics } from "./parser";
import { parseDtsValue, renderDtsValue } from "./valueAst";

it("preserves an external binary reference and slice syntax without requiring the file", () => {
  const raw = '/incbin/ /* 片段 */ ("fw,dir/hm_kernel.dtb", (1 << 3), 0x10)';
  const parsed = parseDtsValue("data", raw);
  expect(parsed.value).toEqual({ kind: "mixed", segments: [
    { kind: "incbin", path: "fw,dir/hm_kernel.dtb", raw, offset: "8", length: "16" },
  ] });
  expect(renderDtsValue(parsed.value)).toBe(raw);
  expect(dtsValuesEquivalent(raw, '/incbin/("fw,dir/hm_kernel.dtb", 8, 16)')).toBe(true);
  expect(dtsValuesEquivalent(raw, '/incbin/("fw,dir/hm_kernel.dtb", 8, 15)')).toBe(false);
  expect(dtsValuesEquivalent(raw, '/incbin/("fw,dir/hm_kernel.dtb")')).toBe(false);
  expect(parseDtsValue("data", '<1>, /incbin/("image.bin"), <2>').value).toMatchObject({ kind: "mixed", segments: [
    { kind: "cells" }, { kind: "incbin", path: "image.bin" }, { kind: "cells" },
  ] });
});

it.each(['()', '(image.dtb)', '("")', '("a", 1)', '("a", , 1)', '("a", 1, 2, 3)', '("a", (1 << 64), 2)'])(
  "rejects a malformed binary reference %s", tail => {
    expect(() => parseDtsValue("data", "/incbin/" + tail)).toThrow(DtsIncbinError);
  },
);

it("decodes dtc filename escapes once and retains the source spelling", () => {
  const raw = String.raw`/incbin/("foo\-bar\\dir\x2ek\145rnel.dtb")`;
  const value = parseDtsValue("data", raw).value;
  expect(value).toMatchObject({ segments: [{ kind: "incbin", path: "foo-bar\\dir.kernel.dtb", raw }] });
  expect(renderDtsValue(value)).toBe(raw);
  expect(() => parseDtsValue("data", String.raw`/incbin/("foo\x-bar")`)).toThrow(DtsIncbinError);
});

it("reports a misplaced binary reference once and continues with later nodes", () => {
  const diagnostics: string[] = [];
  const document = parseDtsForDiagnostics('/incbin/("image.bin"); / { other; };', (_, message) => diagnostics.push(message));
  expect(diagnostics).toEqual(["/incbin/ 只能用于属性赋值。"]);
  expect(document.topLevel[0]?.children[0]).toMatchObject({ name: "other" });
});

it("keeps the binary reference outside the CPP include graph and proves its original property span", async () => {
  const content = '#define IMAGE "hm_kernel.dtb"\n/ { data = /incbin/(IMAGE); };\n';
  const files = new Map([["board.dts", { fileVersionId: "board", content }]]);
  const input = { entryFile: "board.dts", files, includeSearchPaths: [], overlayOrder: [] };
  expect(inspectDtsCppIncludes(input)).toEqual([]);
  const result = await prepareDtsSources(input);
  const prepared = result!.documents.get("board.dts")!;
  const property = prepared.document.topLevel[0]!.children[0]!;
  expect(property).toMatchObject({ name: "data", value: { kind: "mixed", segments: [{ kind: "incbin", path: "hm_kernel.dtb" }] } });
  const start = content.indexOf("/incbin/");
  expect(prepared.originForSpan(property.span)).toEqual({ sourceName: "board.dts", start, end: start + "/incbin/(IMAGE)".length });
  expect(result!.sourceFiles).toEqual(["board.dts"]);
});
