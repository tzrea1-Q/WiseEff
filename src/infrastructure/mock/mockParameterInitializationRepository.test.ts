import { describe, expect, it } from "vitest";
import { createMockParameterInitializationRepository } from "./mockParameterInitializationRepository";

describe("project creation source previews", () => {
  const input = { projectId: "nova", primarySourceProjectId: "aurora", supplementSourceProjectIds: [] };

  it("does not return candidates without a source project", async () => {
    const repo = createMockParameterInitializationRepository();
    expect(await repo.previewSnapshot({ ...input, primarySourceProjectId: null })).toEqual([]);
    expect(Object.keys(repo)).toEqual(["previewSnapshot"]);
  });

  it("respects source selection and returns a fresh snapshot on each preview", async () => {
    const repo = createMockParameterInitializationRepository();
    const snapshots = await repo.previewSnapshot(input);
    expect(snapshots[0]).toMatchObject({ sourceProjectId: "aurora", sourceProjectParameterBindingId: "binding-aurora" });
    snapshots[0]!.sourceProjectId = "modified";
    expect((await repo.previewSnapshot(input))[0]?.sourceProjectId).toBe("aurora");
    expect(await repo.previewSnapshot({ ...input, selectedSourceBindingIds: ["binding-other"] })).toEqual([]);
  });
});
