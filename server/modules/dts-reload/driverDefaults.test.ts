import { describe, expect, it } from "vitest";
import { assertDefaultReloadValue, defaultReloadRow, defaultReloadShape } from "./driverDefaults";
import { classifyReloadCandidate } from "./candidates";
import { parseDtsValue } from "../dts";

describe("DTS reload for an absent driver property", () => {
  it.each([
    [{ type: "integer" }, "cells"],
    [{ type: "array", items: { type: "integer" } }, "cells"],
    [{ type: "array", items: { type: "string" } }, "string-list"],
    [{ type: "boolean" }, "boolean"],
    [{ type: "null" }, "empty"],
    [{ type: "string" }, "string"]
  ] as const)("uses the declared schema %j for first assignment", (schema, kind) => {
    const shape = defaultReloadShape(schema);
    expect(shape?.kind).toBe(kind);
    const input = {
      bindingId: "default-1", projectId: "project", nodePath: "/charger",
      displayName: "Threshold", module: "power", propertyKey: "threshold",
      valueShape: shape, valueShapeKind: kind, constraints: {}, unit: null,
      baselineValue: null, usesDriverDefault: true as const, supportsDtsHotReload: true
    };
    expect(classifyReloadCandidate(input)).toMatchObject({ debuggable: true, baselineValue: null });
    expect(classifyReloadCandidate({ ...input, supportsDtsHotReload: false }).debuggable).toBe(false);
  });

  it("does not choose an encoding for an ambiguous definition", () => {
    expect(defaultReloadShape({ type: "array" })).toBeNull();
    expect(defaultReloadShape({ type: "object" })).toBeNull();
  });

  it("validates first assignments against the pinned array constraints", () => {
    const row = defaultReloadRow({
      binding_id: "default-1", project_id: "project", config_set_id: "config", config_revision_id: "revision",
      logical_node_id: "node", node_path: "/charger", compatible: "acme,power", definition_id: "pdef_threshold",
      definition_revision_id: "drev_threshold", property_key: "threshold", catalog_release_id: "crel_acme",
      module_id: null, module_name: "", definition_content: {
        valueSchema: { type: "array", minItems: 2, items: { type: "integer", maximum: 3 } }
      }
    });
    const check = (raw: string) => assertDefaultReloadValue(row, parseDtsValue(row.property_key, raw).value);
    expect(() => check("<1 2 3>")).not.toThrow();
    expect(() => check("<1>")).toThrow();
    expect(() => check("<1 2 4>")).toThrow();
  });
});
