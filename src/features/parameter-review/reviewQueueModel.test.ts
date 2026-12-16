import { describe, expect, it, vi } from "vitest";
import { initialState } from "@/infrastructure/mock/prototypeState";
import type { ReviewInboxRow } from "./ReviewInbox";
import { indexLegacyReviewParameters } from "./legacyReviewIndex";
import { indexReviewParameters, reviewProjectLabels } from "./reviewQueueModel";

const first = { ...initialState.parameters[0], id: "shared", projectId: "a", module: "充电" };
const second = { ...first, projectId: "b" };
const duplicate = { ...first, name: "第二条" };

describe("review metadata lookups", () => {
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
