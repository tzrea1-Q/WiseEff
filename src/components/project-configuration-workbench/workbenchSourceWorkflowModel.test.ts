import { describe, expect, it } from "vitest";
import type { DtsConfigSetMemberFile } from "@/application/ports/DtsStructuredRepository";
import type { ProjectParameterFile } from "@/application/ports/ParameterFileRepository";
import { summarizeWorkbenchSources } from "./workbenchSourceWorkflowModel";

const canonical = { canonical: true, bindingCount: 1 };
const legacy = { canonical: false, bindingCount: 0 };
const first: DtsConfigSetMemberFile = {
  fileId: "a", configSetId: "set", fileName: "a.json", sortOrder: 0, role: "base", format: "json"
};
const second = { ...first, fileId: "b", fileName: "b.json" };
const files: ProjectParameterFile[] = ["a", "b", "c", "d", "e"].map(id => ({
  id, projectId: "project", fileName: id + ".json", format: "json", enabled: true, updatedAt: "2026-01-01"
}));

describe("workbench source proof summary", () => {
  it("separates selected members, files assigned elsewhere and files still awaiting proof", () => {
    const result = summarizeWorkbenchSources([first], files, {
      sourceWorkflowsByFileId: { a: canonical, b: { ...legacy, configSetId: "another" }, c: legacy, d: canonical },
      sourceWorkflowErrorsByFileId: {}
    });
    expect(result.ungroupedFiles.map(file => file.id)).toEqual(["c", "d", "e"]);
    expect(result.memberAddErrorsByFileId.c).toBe("");
    expect(result.memberAddErrorsByFileId.d).toContain("审核");
    expect(result.memberAddErrorsByFileId.e).toContain("校验");
    expect(result.sourceWorkflowByFileId.e).toBeNull();
    expect(result.membersVerified).toBe(true);
    expect(result.allCanonicalJson).toBe(false);
  });

  it("reports the first failed member in selection order and never treats a missing proof as ready", () => {
    const result = summarizeWorkbenchSources([first, second], files, {
      sourceWorkflowsByFileId: {}, sourceWorkflowErrorsByFileId: { b: "B", a: "A" }
    });
    expect(result.sourceWorkflowSetError).toBe("A");
    expect(result.membersVerified).toBe(false);
    const partial = summarizeWorkbenchSources([first, second], files, {
      sourceWorkflowsByFileId: { a: canonical }, sourceWorkflowErrorsByFileId: {}
    });
    expect(partial.membersVerified).toBe(false);
    expect(partial.sourceWorkflowSetCanonical).toBe(true);
    expect(partial.allCanonicalJson).toBe(false);
  });

  it("keeps the first base and requires every member in a multi-file JSON set to use canonical proof", () => {
    const snapshot = { sourceWorkflowsByFileId: { a: canonical, b: canonical }, sourceWorkflowErrorsByFileId: {} };
    const complete = summarizeWorkbenchSources([first, second], files, snapshot);
    expect(complete.projectRoot).toEqual({ fileId: "a", sourceName: "a.json" });
    expect(complete.allCanonicalJson).toBe(true);
    expect(summarizeWorkbenchSources([first, { ...second, format: "dts" }], files, snapshot).allCanonicalJson).toBe(false);
    expect(summarizeWorkbenchSources([first, second], files, {
      ...snapshot, sourceWorkflowsByFileId: { a: canonical, b: legacy }
    }).allCanonicalJson).toBe(false);
  });
});
