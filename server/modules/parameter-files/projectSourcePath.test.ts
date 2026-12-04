import { describe, expect, it } from "vitest";
import type { DtsConfigSetInput } from "../dts/configSetResolver";
import { assertActiveInitialDtsIncludes, initialDtsOverlayOrder, retargetProjectIncludes } from "./projectSourcePath";

describe("conditional includes when initializing a DTS revision", () => {
  function inferRoot(active: boolean) {
    const configuredOverlays = ["tuning.dtsi"];
    const input: DtsConfigSetInput = {
      entryFile: "board.dts",
      includeSearchPaths: ["."],
      overlayOrder: configuredOverlays,
      files: new Map([
        ["board.dts", {
          fileVersionId: "board-v1",
          content: [
            "/dts-v1/;",
            "/ { charger: charger { iin_max = <36>; }; };",
            active ? "#if 1" : "#if 0",
            '#include "tuning.dtsi"',
            "#endif"
          ].join("\n")
        }],
        ["tuning.dtsi", { fileVersionId: "tuning-v1", content: "&charger { iin_max = <43>; };" }]
      ])
    };
    return { input: { ...input, overlayOrder: initialDtsOverlayOrder(input) }, configuredOverlays };
  }

  it("identifies the inactive include when an omitted overlay would change the effective value", () => {
    const { input, configuredOverlays } = inferRoot(false);
    expect(input.overlayOrder).toEqual([]);
    expect(() => assertActiveInitialDtsIncludes(input, configuredOverlays, ["board.dts"])).toThrowError(expect.objectContaining({
      status: 400, code: "VALIDATION_FAILED",
      details: expect.objectContaining({ diagnostics: [expect.objectContaining({
        sourceName: "board.dts", line: 4, severity: "error", code: "inactive-overlay-include",
        message: expect.stringContaining("tuning.dtsi")
      })] })
    }));
  });

  it("accepts the included fragment once when the compiler visited it", () => {
    const { input, configuredOverlays } = inferRoot(true);
    expect(input.overlayOrder).toEqual([]);
    expect(() => assertActiveInitialDtsIncludes(input, configuredOverlays, ["board.dts", "tuning.dtsi"])).not.toThrow();
  });
});

describe("path correction on a platform revision", () => {
  const source = (content: string) => ({fileVersionId:"v1",content});
  const input = {
    entryFile:"config.dts", overlayOrder:["product.dts"], includeSearchPaths:[], defines:{}, platformPackageMounts:["common","board"],
    files:new Map([
      ["config.dts",source('/dts-v1/;\n/include/ "part.dtsi"')],
      ["product.dts",source('/dts-v1/; /plugin/;\n/include/ "local.dtsi"')],
      ["common/part.dtsi",source('/include/ "unavailable.dtsi"')],
      ["board/part.dtsi",source('/ { platform {}; };')],
      ["local.dtsi",source('/ { project {}; };')]
    ])
  };
  it("rewrites the actual project include while leaving unused platform packages untouched", () => {
    const result = retargetProjectIncludes(input,"local.dtsi","overlay/local.dtsi",new Set(["config.dts","common/part.dtsi","board/part.dtsi"]));
    expect(result.references.map(row => row.sourceName)).toEqual(["product.dts"]);
    expect(result.files.get("product.dts")?.content).toContain('/include/ "./overlay/local.dtsi"');
    expect(result.files.get("config.dts")).toEqual(input.files.get("config.dts"));
    expect(result.files.get("common/part.dtsi")).toEqual(input.files.get("common/part.dtsi"));
  });
});
