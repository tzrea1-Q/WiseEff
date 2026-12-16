import { describe, expect, it, vi } from "vitest";
import * as toolchain from "../parameter-files/dtsToolchain";

import { generateDebugOverlay } from "./debugOverlay";
import { runDebugOverlayPreflight } from "./preflight";
import { parseDtsValue } from "../dts";

/**
 * These tests drive the real pinned `dtc` / `fdtoverlay` on purpose. The gate exists because of
 * the tools' actual behaviour — in particular that a misspelled property merges silently — so a
 * stub would only re-assert our assumptions. Run `npm run dts:toolchain:bootstrap` if they fail
 * to find the toolchain.
 */

const BASE_SOURCE = `/dts-v1/;

/ {
	amba: amba {
		i2c@FDF5E000 {
			#address-cells = <1>;
			#size-cells = <0>;

			sc8562@6E {
				compatible = "sc8562";
				watchdog_time = <5000>;
			};
		};
	};
};
`;

const NODE_PATH = "/amba/i2c@FDF5E000/sc8562@6E";

function u32(raw: string) {
  return {
    kind: "cells" as const,
    bits: 32 as const,
    groups: [[{ kind: "integer" as const, raw, value: String(Number(raw)) }]]
  };
}

function target(nodePath: string, name: string, raw: string) {
  return { nodePath, properties: [{ name, value: u32(raw) }] };
}

describe("runDebugOverlayPreflight", () => {
  it("permits a proven first assignment only when the compiled base also lacks that property", async () => {
    const targets = [{ nodePath: NODE_PATH, properties: [
      { name: "new_value", value: u32("11"), usesDriverDefault: true as const },
      { name: "watchdog_time", value: u32("12") }
    ] }];
    const input = { targets, overlaySource: generateDebugOverlay(targets) };
    const added = await runDebugOverlayPreflight({ ...input, baseSource: BASE_SOURCE });
    expect(added.observedValues).toMatchObject([{ before: null, after: "<11>" }, { before: "<5000>", after: "<12>" }]);
    const drift = await runDebugOverlayPreflight({
      ...input, baseSource: BASE_SOURCE.replace("watchdog_time =", "new_value = <1>; watchdog_time =")
    });
    expect(drift.ok).toBe(false);
    expect(drift.diagnostics).toContainEqual(expect.objectContaining({ propertyName: "new_value", code: "property-value-mismatch" }));
    expect(drift.overlayBlob).toBeUndefined();
  });

  const platformConfig = {
    platformPackageMounts: ["chip", "product"], entryFile: "board.dts", includeSearchPaths: [],
    overlayOrder: ["z-first.dts", "a-second.dts"], frozenPreprocessing: null,
    files: new Map(Object.entries({
      "board.dts": '/dts-v1/;\n/include/ "bus.dtsi"\n',
      "chip/bus.dtsi": "/ { other_bus: inactive { value = <1>; }; };",
      "product/bus.dtsi": "/ { soc { bus: i2c@4000 { }; }; };",
      "unused.dtsi": "/ { phantom { value = <1>; }; };",
      "z-first.dts": "/dts-v1/; /plugin/; &bus { sensor@35 { value = <12>; }; };",
      "a-second.dts": '/dts-v1/; /plugin/; / { fragment@0 { target-path = "/soc/i2c@4000/sensor@35"; __overlay__ { value = <33>; }; }; };',
    }).map(([name,content]) => [name,{content}])),
  };
  it("reuses the frozen project merge across runs, while verifying each new debug value with stage limits", async () => {
    const reloadScope = { organizationId: "org", projectId: "project", configSetId: "set",
      platformVersionId: "platform", configRevisionId: "debug-test" };
    const log = vi.spyOn(process.stderr, "write");
    const commands = vi.spyOn(toolchain, "runDtsToolchainCommand");
    vi.stubEnv("WISEEFF_DTS_MERGE_TIMEOUT_MS", "310000");
    vi.stubEnv("WISEEFF_DTS_STRUCTURE_TIMEOUT_MS", "115000");
    vi.stubEnv("WISEEFF_DTS_OVERLAY_TIMEOUT_MS", "125000");
    try {
      for (const value of ["99", "101"]) {
        const targets = [target("/soc/i2c@4000/sensor@35", "value", value)];
        const result = await runDebugOverlayPreflight({ platformConfig, reloadScope, targets, overlaySource: generateDebugOverlay(targets) });
        expect(result.observedValues).toMatchObject([{ before: "<33>", after: `<${value}>` }]);
      }
      const merges = log.mock.calls.map(([line]) => String(line)).filter(line => line.includes('"stage":"merge"'));
      expect(merges).toHaveLength(1);
      expect(JSON.parse(merges[0])).toMatchObject({status: "passed", timeoutMs: 310000});
      expect(commands.mock.calls.map(([, , options]) => options.timeoutMs))
        .toEqual([115000, 125000, 310000, 115000, 115000, 125000, 310000, 115000]);
    } finally {
      commands.mockRestore();
      log.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("puts the blocking merge error before source warnings and skips the debug overlay", async () => {
    const targets = [target("/soc/i2c@4000/sensor@35", "value", "99")];
    const files = new Map(platformConfig.files);
    files.set("z-first.dts", {content: "/dts-v1/; /plugin/; &missing { sensor@35 { value = <12>; }; };"});
    const result = await runDebugOverlayPreflight({ platformConfig: { ...platformConfig, files }, targets, overlaySource: generateDebugOverlay(targets) });
    expect(result.diagnostics[0]).toMatchObject({ severity: "error", stage: "compile-base", message: expect.stringContaining("FDT_ERR_NOTFOUND") });
    expect(result.diagnostics.slice(1)).toContainEqual(expect.objectContaining({ severity: "warning", message: expect.stringContaining("z-first.dts:") }));
    expect(result.steps.slice(1).map(step => step.outcome)).toEqual(["skipped", "skipped", "skipped"]);
    expect(result.overlayBlob).toBeUndefined();
  });

  it("identifies a timed-out debug merge without misdiagnosing an invalid target", async () => {
    const native = toolchain.runDtsToolchainCommand;
    const commands = vi.spyOn(toolchain, "runDtsToolchainCommand");
    const targets = [target(NODE_PATH, "watchdog_time", "6000")];
    try {
      commands.mockImplementation((command, args, options) => args.includes("-i")
        ? Promise.resolve({ code: null, timedOut: true, stdout: "", stderr: "" })
        : native(command, args, options));
      const result = await runDebugOverlayPreflight({ baseSource: BASE_SOURCE, targets, timeoutMs: 5000, overlaySource: generateDebugOverlay(targets) });
      expect(result.diagnostics[0]).toMatchObject({ stage: "dry-run-merge", message: expect.stringContaining("限时 5 秒") });
      expect(result.overlayBlob).toBeUndefined();
    } finally { commands.mockRestore(); }
  });
  it("merges the debug DTBO onto the pinned platform and ordered product overlays at the actual bus address", async () => {
    const nodePath = "/soc/i2c@4000/sensor@35", targets = [target(nodePath, "value", "99")];
    const result = await runDebugOverlayPreflight({ platformConfig, targets, overlaySource: generateDebugOverlay(targets) });
    expect(result.diagnostics).toEqual([]);
    expect(result.observedValues).toEqual([{ nodePath, propertyName: "value", before: "<33>", after: "<99>" }]);
    expect(result.overlayBlob?.byteLength).toBeGreaterThan(0);
  });

  it("excludes unreferenced files and does not create missing platform anchor nodes", async () => {
    const targets = [target("/phantom", "value", "2")], overlaySource = generateDebugOverlay(targets);
    const phantom = await runDebugOverlayPreflight({ platformConfig, targets, overlaySource });
    expect(phantom.diagnostics).toContainEqual(expect.objectContaining({ code:"target-node-missing", nodePath:"/phantom" }));
    expect(phantom.overlayBlob).toBeUndefined();
    const files = new Map(platformConfig.files);
    files.set("board.dts", { content: platformConfig.files.get("board.dts")!.content + "\n&missing_bus { value = <1>; };" });
    const missing = await runDebugOverlayPreflight({ platformConfig: {...platformConfig, files}, targets, overlaySource });
    expect(missing.diagnostics).toContainEqual(expect.objectContaining({ stage:"compile-base", code:"base-compile-failed", message:expect.stringContaining("missing_bus") }));
    expect(missing.overlayBlob).toBeUndefined();
  });
  it("reports a binary input prerequisite before generating an overlay artifact", async () => {
    const result = await runDebugOverlayPreflight({
      baseSource:'/dts-v1/; / { blob = /incbin/("hm_kernel.dtb"); };',
      overlaySource:"/dts-v1/; /plugin/; / {};", targets:[],
    });
    expect(result).toMatchObject({ok:false, diagnostics:[{stage:"compile-base",message:expect.stringContaining("hm_kernel.dtb")}]});
    expect(result.overlayBlob).toBeUndefined();
  });
  it("passes an overlay that targets an existing node and property, and returns the compiled artifact", async () => {
    const targets = [target(NODE_PATH, "watchdog_time", "6000")];

    const result = await runDebugOverlayPreflight({
      baseSource: BASE_SOURCE,
      overlaySource: generateDebugOverlay(targets),
      targets
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.overlayBlob?.byteLength).toBeGreaterThan(0);
    expect(result.steps.map((step) => `${step.step}:${step.outcome}`)).toEqual([
      "compile-base:passed",
      "compile-overlay:passed",
      "dry-run-merge:passed",
      "assert-effect:passed"
    ]);
    expect(result.observedValues).toEqual([
      { nodePath: NODE_PATH, propertyName: "watchdog_time", before: "<5000>", after: "<6000>" }
    ]);
  });

  it("blocks a wrong-case unit address instead of shipping an overlay that cannot apply", async () => {
    const targets = [target("/amba/i2c@fdf5e000/sc8562@6E", "watchdog_time", "6000")];

    const result = await runDebugOverlayPreflight({
      baseSource: BASE_SOURCE,
      overlaySource: generateDebugOverlay(targets),
      targets
    });

    expect(result.ok).toBe(false);
    expect(result.overlayBlob).toBeUndefined();
    const diagnostic = result.diagnostics[0];
    expect(diagnostic?.code).toBe("target-node-missing");
    expect(diagnostic?.nodePath).toBe("/amba/i2c@fdf5e000/sc8562@6E");
    expect(diagnostic?.stage).toBe("dry-run-merge");
  });

  it("does not blame the missing symbol table, which fdtoverlay reports for every failure", async () => {
    const targets = [target("/nope", "watchdog_time", "6000")];

    const result = await runDebugOverlayPreflight({
      baseSource: BASE_SOURCE,
      overlaySource: generateDebugOverlay(targets),
      targets
    });

    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]?.code).toBe("target-node-missing");
    for (const diagnostic of result.diagnostics) {
      expect(diagnostic.message).not.toContain("__symbols__");
    }
  });

  it("blocks a misspelled property name, which fdtoverlay would otherwise merge silently", async () => {
    const targets = [target(NODE_PATH, "watchdog_tine", "6000")];

    const result = await runDebugOverlayPreflight({
      baseSource: BASE_SOURCE,
      overlaySource: generateDebugOverlay(targets),
      targets
    });

    expect(result.ok).toBe(false);
    expect(result.overlayBlob).toBeUndefined();
    const diagnostic = result.diagnostics[0];
    expect(diagnostic?.code).toBe("property-absent-in-base");
    expect(diagnostic?.propertyName).toBe("watchdog_tine");
    expect(diagnostic?.stage).toBe("assert-effect");
  });

  it("blocks an overlay whose merged value is not the requested debug value", async () => {
    const result = await runDebugOverlayPreflight({
      baseSource: BASE_SOURCE,
      overlaySource: generateDebugOverlay([target(NODE_PATH, "watchdog_time", "6000")]),
      targets: [target(NODE_PATH, "watchdog_time", "7000")]
    });

    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]?.code).toBe("property-value-mismatch");
  });

  it("reports a broken overlay source as a compile failure with the compiler's own message", async () => {
    const result = await runDebugOverlayPreflight({
      baseSource: BASE_SOURCE,
      overlaySource: "/dts-v1/;\n/plugin/;\n\n/ { fragment@0 { target-path = ; }; };\n",
      targets: [target(NODE_PATH, "watchdog_time", "6000")]
    });

    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]?.code).toBe("overlay-compile-failed");
    expect(result.diagnostics[0]?.message.length).toBeGreaterThan(0);
  });

  it("reports an unusable base device tree separately from the overlay", async () => {
    const targets = [target(NODE_PATH, "watchdog_time", "6000")];

    const result = await runDebugOverlayPreflight({
      baseSource: "/dts-v1/;\n\n/ { broken = ; };\n",
      overlaySource: generateDebugOverlay(targets),
      targets
    });

    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]?.code).toBe("base-compile-failed");
    expect(result.steps[0]).toMatchObject({ step: "compile-base", outcome: "failed" });
  });

  it("records the toolchain versions it actually used as run evidence", async () => {
    const targets = [target(NODE_PATH, "watchdog_time", "6000")];

    const result = await runDebugOverlayPreflight({
      baseSource: BASE_SOURCE,
      overlaySource: generateDebugOverlay(targets),
      targets
    });

    expect(result.toolVersions.dtc).toMatch(/\d+\.\d+\.\d+/);
    expect(result.toolVersions.fdtoverlay).toMatch(/\d+\.\d+\.\d+/);
  });

  it("asserts every property across every fragment in a multi-node batch", async () => {
    const multiBase = `/dts-v1/;

/ {
	amba: amba {
		i2c@FDF5E000 {
			#address-cells = <1>;
			#size-cells = <0>;

			sc8562@6E {
				compatible = "sc8562";
				watchdog_time = <5000>;
				vout_ovp_mv = <4000>;
			};
		};
		uart@FDF02000 {
			current-speed = <9600>;
		};
	};
};
`;
    const targets = [
      {
        nodePath: NODE_PATH,
        properties: [
          { name: "watchdog_time", value: u32("6000") },
          { name: "vout_ovp_mv", value: u32("5000") }
        ]
      },
      {
        nodePath: "/amba/uart@FDF02000",
        properties: [{ name: "current-speed", value: u32("115200") }]
      }
    ];

    const result = await runDebugOverlayPreflight({
      baseSource: multiBase,
      overlaySource: generateDebugOverlay(targets),
      targets
    });

    expect(result.ok).toBe(true);
    expect(result.observedValues).toEqual(
      expect.arrayContaining([
        { nodePath: NODE_PATH, propertyName: "watchdog_time", before: "<5000>", after: "<6000>" },
        { nodePath: NODE_PATH, propertyName: "vout_ovp_mv", before: "<4000>", after: "<5000>" },
        {
          nodePath: "/amba/uart@FDF02000",
          propertyName: "current-speed",
          before: "<9600>",
          after: "<115200>"
        }
      ])
    );
  });

  it("blocks a multi-fragment batch as a whole when one fragment cannot apply", async () => {
    const targets = [
      target(NODE_PATH, "watchdog_time", "6000"),
      target("/amba/uart@MISSING", "current-speed", "115200")
    ];

    const result = await runDebugOverlayPreflight({
      baseSource: BASE_SOURCE,
      overlaySource: generateDebugOverlay(targets),
      targets
    });

    expect(result.ok).toBe(false);
    expect(result.overlayBlob).toBeUndefined();
    expect(result.diagnostics.some((d) => d.code === "target-node-missing")).toBe(true);
  });

  it("asserts a multi-cell array and a string-list property", async () => {
    const shapedBase = `/dts-v1/;

/ {
	amba: amba {
		i2c@FDF5E000 {
			sc8562@6E {
				sense_r_config = <1 2 3>;
				compatible = "sc8562";
			};
		};
	};
};
`;
    const targets = [
      {
        nodePath: NODE_PATH,
        properties: [
          {
            name: "sense_r_config",
            value: {
              kind: "cells" as const,
              bits: 32 as const,
              groups: [
                [
                  { kind: "integer" as const, raw: "10", value: "10" },
                  { kind: "integer" as const, raw: "20", value: "20" },
                  { kind: "integer" as const, raw: "30", value: "30" }
                ]
              ]
            }
          },
          {
            name: "compatible",
            value: { kind: "strings" as const, values: ["sc8562", "sc8562-v2"] }
          }
        ]
      }
    ];

    const result = await runDebugOverlayPreflight({
      baseSource: shapedBase,
      overlaySource: generateDebugOverlay(targets),
      targets
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.observedValues).toEqual(
      expect.arrayContaining([
        {
          nodePath: NODE_PATH,
          propertyName: "sense_r_config",
          before: "<1 2 3>",
          after: "<10 20 30>"
        },
        {
          nodePath: NODE_PATH,
          propertyName: "compatible",
          before: '"sc8562"',
          after: '"sc8562", "sc8562-v2"'
        }
      ])
    );
  });

  it("passes a GPIO-style phandle cell overlay when the base carries /__symbols__", async () => {
    const gpioBase = `/dts-v1/;

/ {
	gpio13: gpio13 {
	};

	amba: amba {
		i2c@FDF5E000 {
			#address-cells = <1>;
			#size-cells = <0>;

			sc8562@6E {
				compatible = "sc8562";
				gpio_int = <&gpio13 29 0>;
			};
		};
	};
};
`;
    const value = {
      kind: "cells" as const,
      bits: 32 as const,
      groups: [
        [
          { kind: "phandle" as const, label: "gpio13" },
          { kind: "integer" as const, raw: "30", value: "30" },
          { kind: "integer" as const, raw: "0", value: "0" }
        ]
      ]
    };
    const targets = [{ nodePath: NODE_PATH, properties: [{ name: "gpio_int", value }] }];

    const result = await runDebugOverlayPreflight({
      baseSource: gpioBase,
      overlaySource: generateDebugOverlay(targets),
      targets
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.overlayBlob?.byteLength).toBeGreaterThan(0);
    expect(result.observedValues).toEqual([
      {
        nodePath: NODE_PATH,
        propertyName: "gpio_int",
        before: "<1 29 0>",
        after: "<1 30 0>"
      }
    ]);
  });

  it("passes a /bits/ 8 overlay and equates dtc square-bracket decompile spelling", async () => {
    const bitsBase = `/dts-v1/;

/ {
	amba: amba {
		i2c@FF24E000 {
			mt5788@2B {
				compatible = "mt,mt5788";
				prevfod1_product_list = /bits/ 8 <17>;
			};
		};
	};
};
`;
    const nodePath = "/amba/i2c@FF24E000/mt5788@2B";
    const value = {
      kind: "cells" as const,
      bits: 8 as const,
      groups: [[{ kind: "integer" as const, raw: "34", value: "34" }]]
    };
    const targets = [{ nodePath, properties: [{ name: "prevfod1_product_list", value }] }];

    const result = await runDebugOverlayPreflight({
      baseSource: bitsBase,
      overlaySource: generateDebugOverlay(targets),
      targets
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.overlayBlob?.byteLength).toBeGreaterThan(0);
    expect(result.observedValues).toEqual([
      {
        nodePath,
        propertyName: "prevfod1_product_list",
        before: "17",
        after: "34"
      }
    ]);
  });

  it("passes boolean, empty, bare phandle, mixed, and property-deletion overlays through the real toolchain", async () => {
    const base = `/dts-v1/;

/ {
	gic: interrupt-controller@0 {
		compatible = "arm,gic";
		interrupt-controller;
		#interrupt-cells = <3>;
	};

	amba: amba {
		i2c@FDF5E000 {
			#address-cells = <1>;
			#size-cells = <0>;

			sc8562@6E {
				compatible = "sc8562";
				keep-power;
				ranges;
				interrupt-parent = <&gic>;
				aux-map = "aux", <0 0>;
				watchdog_time = <5000>;
			};
		};
	};
};
`;

    const booleanTargets = [
      {
        nodePath: NODE_PATH,
        properties: [{ name: "keep-power", value: { kind: "boolean" as const, present: true as const } }]
      }
    ];
    const booleanResult = await runDebugOverlayPreflight({
      baseSource: base,
      overlaySource: generateDebugOverlay(booleanTargets),
      targets: booleanTargets
    });
    expect(booleanResult.diagnostics).toEqual([]);
    expect(booleanResult.ok).toBe(true);

    const emptyTargets = [
      {
        nodePath: NODE_PATH,
        properties: [{ name: "ranges", value: { kind: "empty" as const } }]
      }
    ];
    const emptyResult = await runDebugOverlayPreflight({
      baseSource: base,
      overlaySource: generateDebugOverlay(emptyTargets),
      targets: emptyTargets
    });
    expect(emptyResult.ok).toBe(true);

    const phandleTargets = [
      {
        nodePath: NODE_PATH,
        properties: [{ name: "interrupt-parent", value: parseDtsValue("interrupt-parent", "<&gic>").value }]
      }
    ];
    const phandleResult = await runDebugOverlayPreflight({
      baseSource: base,
      overlaySource: generateDebugOverlay(phandleTargets),
      targets: phandleTargets
    });
    expect(phandleResult.diagnostics).toEqual([]);
    expect(phandleResult.ok).toBe(true);

    const mixedTargets = [
      {
        nodePath: NODE_PATH,
        properties: [{ name: "aux-map", value: parseDtsValue("aux-map", '"aux", <1 0>').value }]
      }
    ];
    const mixedResult = await runDebugOverlayPreflight({
      baseSource: base,
      overlaySource: generateDebugOverlay(mixedTargets),
      targets: mixedTargets
    });
    expect(mixedResult.diagnostics).toEqual([]);
    expect(mixedResult.ok).toBe(true);
  });

  it("refuses /delete-property/ overlays that dtc compiles to a no-op instead of guessing another encoding", async () => {
    const deleteTargets = [
      {
        nodePath: NODE_PATH,
        properties: [{ name: "watchdog_time", value: { kind: "empty" as const }, deleteProperty: true }]
      }
    ];
    const deleteResult = await runDebugOverlayPreflight({
      baseSource: BASE_SOURCE,
      overlaySource: generateDebugOverlay(deleteTargets),
      targets: deleteTargets
    });
    expect(deleteResult.ok).toBe(false);
    expect(deleteResult.diagnostics[0]).toMatchObject({
      stage: "assert-effect",
      code: "property-value-mismatch",
      propertyName: "watchdog_time"
    });
    expect(deleteResult.diagnostics[0]?.message).toContain("empty overlay fragment");
  });
});
