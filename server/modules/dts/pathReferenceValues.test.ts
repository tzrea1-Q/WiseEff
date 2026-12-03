import { expect, it } from "vitest";
import { dtsValuesEquivalent } from "../../../src/domain/parameter-topology/dtsValueEquality";
import { validateDtsValue } from "../../../src/domain/dts/dtsValueClient";
import { dtsValueSchema } from "../parameter-topology/schemas";
import { inferReloadValueShape, resolveReloadValueShape, validateAuthoredDebugValue } from "../dts-reload/valueShape";
import { sharedDtsiDeclarationSemantics } from "../shared-dtsi/comparisonData";
import { parseDts, parseDtsValue, renderDtsValue, resolveDtsConfigSet } from "./index";
import { classifyDtsValue } from "./valueTyping";

it("preserves alias targets and distinguishes bare node paths from numeric phandle cells", () => {
  const source = '/ { aliases { i2c2 = &i2c2; serial0 = &{/soc/serial@1,0}; }; soc { i2c2:i2c {}; serial@1,0 {}; }; };';
  const result = resolveDtsConfigSet({ entryFile: "board.dts", overlayOrder: [], includeSearchPaths: [],
    files: new Map([["board.dts", { content: source, fileVersionId: "board" }]]) });
  expect(result.diagnostics).toEqual([]);
  const properties = result.effective.nodesByLocator.get("/aliases")!.properties;
  for (const [name, target] of [["i2c2", "i2c2"], ["serial0", "{/soc/serial@1,0}"]] as const) {
    const property = properties.get(name)!;
    expect(property.value).toEqual({ kind: "mixed", segments: [{ kind: "path-reference", target }] });
    expect(property.normalizedValue).toBe(`&${target}`);
    expect(renderDtsValue(property.value!)).toBe(property.rawText);
    expect(dtsValuesEquivalent(property.rawText, `<${property.rawText}>`)).toBe(false);
  }
  expect(sharedDtsiDeclarationSemantics(parseDts(source))).toContain("i2c2 = &i2c2;");
  expect(sharedDtsiDeclarationSemantics(parseDts(source))).toContain("serial0 = &{/soc/serial@1,0};");
});

it("round trips lists of path references alongside other property data", () => {
  const raw = '&target, /* path */ &{ /node@1,2 },"text",<&target>';
  const value = parseDtsValue("data", raw).value;
  expect(renderDtsValue(value, raw)).toBe(raw);
  expect(classifyDtsValue(raw, "data")).toEqual({ valueType: "mixed", normalizedValue: '&target, &{/node@1,2}, "text", <&target>' });
  expect(validateDtsValue(raw, "data")).toMatchObject({ valid: true, ...classifyDtsValue(raw, "data") });
  expect(dtsValueSchema.parse(value)).toEqual(value);
});

it.each(["&", "&1bad", "&label junk", "&{/../node}", "&{/missing", "&{/a}junk"])("rejects malformed path value %s", raw => {
  expect(() => parseDtsValue("serial0", raw)).toThrow();
  expect(validateDtsValue(raw, "serial0").valid).toBe(false);
});

it("rejects forged symbolic targets and file slices at both DTO and rendering boundaries", () => {
  for (const segment of [
    { kind: "path-reference", target: "a; injected" },
    { kind: "path-reference", target: "{../not-absolute}" },
    { kind: "incbin", path: "image", raw: 'other = /incbin/("image")' },
    { kind: "incbin", path: "a", raw: '/incbin/("b")' },
    { kind: "incbin", path: "a", raw: '/incbin/("a") // hides delimiter' },
    { kind: "incbin", path: "a", raw: '/incbin/("a", 0, 4)', offset: "0", length: "8" },
  ] as const) {
    const value = { kind: "mixed" as const, segments: [segment] };
    expect(dtsValueSchema.safeParse(value).success).toBe(false);
    expect(() => renderDtsValue(value)).toThrow();
  }
  for (const raw of ["&i2c2", '/incbin/("image")']) {
    expect(inferReloadValueShape(parseDtsValue("data", raw).value)).toBeNull();
    expect(resolveReloadValueShape({ kind: "cells", bits: 32 }, raw)).toBeNull();
    expect(validateAuthoredDebugValue("data", raw, { kind: "mixed" }).ok).toBe(false);
  }
});
