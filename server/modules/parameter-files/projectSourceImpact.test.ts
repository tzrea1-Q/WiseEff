import { describe, expect, it } from "vitest";
import { resolveDtsConfigSet } from "../dts";
import { projectSourceImpact } from "./projectSourceImpact";

function tree(source: string, overlay?: string) {
  const files = new Map([["board.dts", { fileVersionId: "base", content: `/dts-v1/; / { ${source} };` }]]);
  if (overlay) files.set("overlay.dtso", { fileVersionId: "overlay", content: overlay });
  const result = resolveDtsConfigSet({ entryFile: "board.dts", files, includeSearchPaths: [],
    overlayOrder: overlay ? ["overlay.dtso"] : [] });
  expect(result.diagnostics).toEqual([]);
  return result.effective.nodesByLocator;
}

describe("project source impact", () => {
  it("reports effective subtree removal, driver addition and exact property matches without values", () => {
    const before = tree('old { child { limit = <300>; }; }; kept { status = "disabled"; };');
    const after = tree('kept { status = "okay"; limit = <400>; }; chip { compatible = "vendor,chip"; limit = "private"; };');
    const impact = projectSourceImpact({ before, after, definitions: [
      { nodeLocator: "/kept", propertyName: "limit", definitionId: "kept-limit" },
    ] });
    expect(impact).toMatchObject({ totalChanges: 8, unmatchedParameters: 1 });
    expect(impact.changes).toEqual(expect.arrayContaining([
      { nodeLocator: "/old", kind: "node", action: "remove" },
      { nodeLocator: "/old/child", kind: "node", action: "remove" },
      { nodeLocator: "/old/child", propertyName: "limit", kind: "parameter", action: "remove" },
      { nodeLocator: "/chip", kind: "node", action: "add" },
      { nodeLocator: "/chip", propertyName: "compatible", kind: "structural", action: "add" },
      { nodeLocator: "/chip", propertyName: "limit", kind: "parameter", action: "add" },
      { nodeLocator: "/kept", propertyName: "limit", kind: "parameter", action: "add", definitionId: "kept-limit" },
      { nodeLocator: "/kept", propertyName: "status", kind: "status", action: "change" },
    ]));
    expect(JSON.stringify(impact)).not.toContain("private");
  });

  it("distinguishes deleted properties and nodes from an override reverting to an inherited value", () => {
    const base = 'dev: dev { limit = <1>; enabled; child {}; };';
    const before = tree(base, "&dev { limit = <2>; };");
    const after = tree(base, "&dev { /delete-property/ enabled; /delete-node/ child; };");
    const impact = projectSourceImpact({ before, after, definitions: [] });
    expect(impact.changes).toEqual([
      { nodeLocator: "/dev/child", kind: "node", action: "remove" },
      { nodeLocator: "/dev", propertyName: "limit", kind: "parameter", action: "change" },
      { nodeLocator: "/dev", propertyName: "enabled", kind: "parameter", action: "remove" },
    ]);
  });

  it.each(["ok", "okay", "disabled"])("accepts %s and leaves unrelated legacy status intact", status => {
    const legacy = 'legacy { status = "vendor-specific"; };';
    const before = tree(legacy + 'chip { status = "fail"; };');
    const after = tree(legacy + `chip { status = "${status}"; };`);
    expect(projectSourceImpact({ before, after, definitions: [] }).totalChanges).toBe(1);
    expect(projectSourceImpact({ before: after, after: tree(legacy + "chip {};"), definitions: [] }).changes)
      .toEqual([{ nodeLocator: "/chip", kind: "status", propertyName: "status", action: "remove" }]);
  });

  it("reports all invalid statuses without disclosing source values", () => {
    const before = tree('dev { status = "okay"; };');
    const after = tree('dev { status = "typo"; }; numeric { status = <1>; }; flag { status; }; multi { status = "ok", "x"; };');
    expect(() => projectSourceImpact({ before, after, definitions: [] })).toThrowError(expect.objectContaining({
      code: "VALIDATION_FAILED",
      details: { reason: "invalid-node-status", diagnostics: ["/dev", "/numeric", "/flag", "/multi"].map(path =>
        expect.objectContaining({ message: expect.stringContaining(path), code: "invalid-node-status" })) },
    }));
  });

  it("caps preview rows without losing counts or skipping validation at the tail", () => {
    const before = tree("chip {};");
    const source = `chip { ${Array.from({ length: 110 }, (_, index) => `feature${index};`).join(" ")} };`;
    const impact = projectSourceImpact({ before, after: tree(source + "extra {};"), definitions: [] });
    expect(impact.changes).toHaveLength(100);
    expect(impact.changes[0]).toEqual({ kind: "node", action: "add", nodeLocator: "/extra" });
    expect(impact).toMatchObject({ totalChanges: 111, unmatchedParameters: 110 });
    expect(() => projectSourceImpact({ before, after: tree(source + 'extra { status = "invalid"; };'), definitions: [] }))
      .toThrow(/status/);
  });
});
