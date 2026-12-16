import { describe, expect, it } from "vitest";
import { parseWorkbenchRoute } from "./useWorkbenchPanels";

describe("workbench panel routing", () => {
  it("keeps explicit tabs ahead of older dock links without closing the task dock", () => {
    const route = parseWorkbenchRoute("?tab=effective&dock=conflicts&node=%2Fcpu&treeScope=all", true);
    expect(route).toMatchObject({
      contentTab: "effective", conflictDock: true, requestedEffectiveNode: "/cpu", requestedTreeScope: "all"
    });
    const canvas = new URLSearchParams(route.canvasSearch);
    expect(canvas.get("tab")).toBe("source");
    expect(canvas.get("node")).toBe("/cpu");
    expect(parseWorkbenchRoute("tasks=conflicts", true).contentTab).toBe("conflicts");
    expect(parseWorkbenchRoute("tab=structure&tasks=conflicts", true).contentTab).toBe("source");
  });

  it("prefers the effective configuration only when no source destination is requested", () => {
    expect(parseWorkbenchRoute("", false).contentTab).toBe("source");
    expect(parseWorkbenchRoute("?revision=head", true)).toMatchObject({ contentTab: "effective", currentEffective: true });
    for (const query of ["file=overlay", "sourceMode=working", "inspector=versions", "inspector=candidates"]) {
      expect(parseWorkbenchRoute(query, true).contentTab).toBe("source");
    }
  });

  it("preserves the first pinned location, revision and legacy comparison mode", () => {
    const route = parseWorkbenchRoute("sourceMode=side-by-side&line=35&line=9&revision=rv1&version=v3", true);
    expect(route).toMatchObject({
      canvasMode: "unified-diff", currentEffective: false, effectiveRevision: "rv1",
      historyVersionId: "v3", hasLine: true, focusLine: 35
    });
    expect(parseWorkbenchRoute("line=-1", true)).toMatchObject({ hasLine: true, focusLine: null });
    expect(parseWorkbenchRoute("", true)).toMatchObject({ hasLine: false, focusLine: null });
  });
});
