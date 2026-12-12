import { describe, expect, it, vi } from "vitest";
import { createHttpParameterInitializationRepository } from "./parameterInitializationClient";

describe("createHttpParameterInitializationRepository", () => {
  it("only previews binding and full-copy selections without creating a draft or review", async () => {
    const post = vi.fn().mockResolvedValueOnce({ items: [{ id: "snap-1" }] })
      .mockResolvedValueOnce({ items: [], configSnapshots: [{ digest: "pinned" }] });
    const repo = createHttpParameterInitializationRepository({ post } as never);
    expect(Object.keys(repo).sort()).toEqual(["previewCompleteCopy", "previewSnapshot"]);

    const items = await repo.previewSnapshot({
      projectId: "nova",
      primarySourceProjectId: "aurora",
      supplementSourceProjectIds: ["borealis"]
    });
    expect(post).toHaveBeenCalledWith(
      "/api/v1/parameters/projects/nova/initialization/preview",
      expect.objectContaining({
        primarySourceProjectId: "aurora",
        supplementSourceProjectIds: ["borealis"]
      })
    );
    expect(items).toEqual([{ id: "snap-1" }]);

    const copied = await repo.previewCompleteCopy?.({
      projectId: "nova/new", primarySourceProjectId: "aurora", supplementSourceProjectIds: []
    });
    expect(post).toHaveBeenLastCalledWith("/api/v1/parameters/projects/nova%2Fnew/initialization/copy-preview", {
      primarySourceProjectId: "aurora", supplementSourceProjectIds: []
    });
    expect(copied?.configSnapshots[0]?.digest).toBe("pinned");
    expect(post).toHaveBeenCalledTimes(2);
  });
});
