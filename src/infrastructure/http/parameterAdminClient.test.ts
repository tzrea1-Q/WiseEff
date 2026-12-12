import { describe, expect, it, vi } from "vitest";
import { createParameterAdminClient } from "./parameterAdminClient";

describe("project lifecycle status writes", () => {
  it("sends project identity and selected source pins in one create request", async () => {
    const post = vi.fn().mockResolvedValue({ item: { id: "nova", status: "initialized" } });
    const client = createParameterAdminClient({ post } as never);
    const seed = {
      projectName: "Nova", projectCode: "NOVA", ownerUserId: "user-1", notes: "Copy board sources",
      sourceProjectIds: ["aurora"], primarySourceProjectId: "aurora", supplementSourceProjectIds: [],
      selectedModuleIds: [], selectedRisks: [], selectedSourceBindingIds: [], bindingSnapshots: [], emptyLibrary: false,
      sourceConfigSnapshots: [{ sourceProjectId: "aurora", sourceConfigSetId: "source", sourceConfigRevisionId: "rev-2",
        name: "board", ownership: "private" as const, digest: "a".repeat(64), catalogReleaseId: "release", members: [] }]
    };
    const input = { id: "nova", name: "Nova", code: "NOVA", seed };
    await expect(client.createProject(input)).resolves.toEqual({ id: "nova", status: "initialized" });
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("/api/v1/parameters/admin/projects", input);
  });

  it.each(["archived", "initialized"])("uses the existing status PATCH for %s without deletion", async (status) => {
    const patch = vi.fn().mockResolvedValue({ item: { id: "project/1", status } });
    const deleteProject = vi.fn();
    const client = createParameterAdminClient({ patch, delete: deleteProject } as never);
    await expect(client.updateProject("project/1", { status })).resolves.toEqual({ id: "project/1", status });
    expect(patch).toHaveBeenCalledWith("/api/v1/parameters/admin/projects/project%2F1", { status });
    expect(deleteProject).not.toHaveBeenCalled();
  });
});
