import { describe, expect, it, vi } from "vitest";
import { initialState } from "@/infrastructure/mock/prototypeState";
import type { ReviewInboxRow } from "./ReviewInbox";
import { indexLegacyReviewParameters } from "./legacyReviewIndex";
import { indexBatchSelection, indexReviewParameters, reviewProjectLabels } from "./reviewQueueModel";

const first = { ...initialState.parameters[0], id: "shared", projectId: "a", module: "充电" };
const second = { ...first, projectId: "b" };
const duplicate = { ...first, name: "第二条" };

describe("review metadata lookups", () => {
  it("counts sparse selections without rereading candidates and resolves in request order on demand", () => {
    const read = vi.fn();
    const requests = Array.from({ length: 10000 }, (_, index) => ({
      get id() { read(); return `request-${index}`; }
    }));
    const selection = indexBatchSelection(requests);
    read.mockClear();
    const selected = new Set(["request-9999", "hidden", "request-2"]);
    expect(selection.count(selected)).toBe(2);
    expect(selection.has("hidden")).toBe(false);
    expect(selection.count(new Set())).toBe(0);
    expect(read).not.toHaveBeenCalled();
    expect(selection.targets(selected)).toEqual([requests[2], requests[9999]]);
  });

  it("keeps the displayed count equal to the confirmation when many checked items are hidden", () => {
    const selection = indexBatchSelection([{ id: "a" }, { id: "b" }]);
    const selected = new Set(["c", "d", "b"]);
    expect(selection.count(selected)).toBe(1);
    expect(selection.targets(selected)).toEqual([{ id: "b" }]);
  });

  it("reuses unfiltered candidates and matches only legacy rows without parsing IDs", () => {
    const candidates = [{ id: "r1" }, { id: "r2" }, { id: "r3" }, { id: "r4" }];
    const index = indexBatchSelection(candidates);
    const all = index.toggleAll(new Set());
    expect(index.targets(all)).toEqual(candidates);
    expect(index.forRows([]).targets(all)).toEqual([]);
    const filtered = index.forRows([
      { kind: "source", id: "r1" }, { kind: "legacy", id: "r4" },
      { kind: "legacy", id: "r2\nr3" }, { kind: "legacy", id: "r2" }
    ]);
    expect(filtered.targets(all)).toEqual([candidates[1], candidates[3]]);
    expect(filtered.toggleAll(new Set(["r1"]))).toEqual(new Set(["r2", "r4"]));
    expect(filtered.toggleAll(all)).toEqual(new Set());
  });

  it("counts each eligible request once even for repeated matching rows and IDs", () => {
    const requests = [{ id: "a" }, { id: "b" }, { id: "a" }];
    const selection = indexBatchSelection(requests).forRows([
      { kind: "legacy", id: "a" }, { kind: "legacy", id: "a" }, { kind: "member", id: "b" }
    ]);
    const selected = selection.toggleAll(new Set());
    expect(selection.size).toBe(2);
    expect(selection.count(selected)).toBe(2);
    expect(selection.targets(selected)).toEqual([requests[0], requests[2]]);
  });

  it("skips unrelated parameters and preserves first matching legacy records", () => {
    const unrelated = { ...first, id: "other" };
    const lookup = indexLegacyReviewParameters([first, second, duplicate, unrelated], [{ parameterId: first.id }]);
    expect(lookup("shared")).toBe(first);
    expect(lookup("shared", "a")).toBe(first);
    expect(lookup("shared", "b")).toBe(second);
    expect(lookup("shared", "missing")).toBeUndefined();
    expect(lookup("other")).toBeUndefined();
  });

  it("builds only the requested indexes, once per snapshot and within scope", () => {
    const project = vi.fn(() => first.projectId);
    const id = vi.fn(() => first.id);
    const moduleName = vi.fn(() => first.module);
    const item = { ...first, get projectId() { return project(); }, get id() { return id(); },
      get module() { return moduleName(); } };
    const index = indexReviewParameters([item, duplicate, second], ["a"]);
    expect(index.get("b")).toBeUndefined();
    expect(project).not.toHaveBeenCalled();
    const scoped = index.get("a")!;
    expect(scoped.list).toHaveLength(2);
    expect(id).not.toHaveBeenCalled();
    expect(moduleName).not.toHaveBeenCalled();
    expect(scoped.byId.get("shared")).toBe(duplicate);
    expect(scoped.byId.get("shared")).toBe(duplicate);
    expect(id).toHaveBeenCalledTimes(1);
    expect(moduleName).not.toHaveBeenCalled();
    expect(scoped.byModule.get("充电")).toBe(item);
    expect(index.get("a")).toBe(scoped);
    expect(indexReviewParameters([second], ["b"]).get("b")?.byId.get("shared")).toBe(second);
  });

  it("disambiguates names across views and keeps the first name per project", () => {
    const row: ReviewInboxRow = { id: "req", projectId: "a", project: "同名", kind: "legacy", module: "模块",
      submitter: "甲", title: "标题", createdAt: "", status: "待审核", view: "pending" };
    const labels = reviewProjectLabels([row, { ...row, projectId: "b", view: "history" },
      { ...row, project: "改名" }, { ...row, projectId: "c", project: "独立" }]);
    expect(labels.names.get("a")).toBe("同名");
    expect(labels.option("a")).toBe("同名（a）");
    expect(labels.option("b")).toBe("同名（b）");
    expect(labels.option("c")).toBe("独立");
  });
});
