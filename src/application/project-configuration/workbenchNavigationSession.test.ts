import { describe, expect, it, vi } from "vitest";

import type { DtsStructuralNode } from "@/application/ports/DtsStructuredRepository";
import { createWorkbenchNavigationSession } from "./workbenchNavigationSession";

const configSets = [
  {
    id: "cs-b",
    projectId: "proj",
    organizationId: "org",
    name: "other",
    createdAt: "2026-01-02T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z"
  },
  {
    id: "cs-a",
    projectId: "proj",
    organizationId: "org",
    name: "default",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z"
  }
] as const;

describe("WorkbenchNavigationSession", () => {
  it("keeps source-following tree selection separate from an explicit source focus target", () => {
    const session = createWorkbenchNavigationSession();
    session.setStructureSelection("soc/charger", null);
    const focus = session.sourceFocusTarget;
    expect(focus).toEqual({ nodePath: "soc/charger", propertyName: null });
    session.applyNodePropertyFromUrl({ search: "?node=soc%2Fcharger", structureNodes: [], structureLoading: true, structureError: "" });
    expect(session.sourceFocusTarget).toBe(focus);
    session.setStructureSelection("soc", null, false);
    expect(session.selectedNodePath).toBe("soc");
    expect(session.sourceFocusTarget).toBe(focus);
    session.setStructureSelection("soc/charger", null);
    expect(session.sourceFocusTarget).toEqual(focus);
    expect(session.sourceFocusTarget).not.toBe(focus);
    session.setStructureSelection("soc/battery", "status");
    expect(session.sourceFocusTarget).toEqual({ nodePath: "soc/battery", propertyName: "status" });
    session.applyNodePropertyFromUrl({ search: "", structureNodes: [], structureLoading: false, structureError: "" });
    expect(session.sourceFocusTarget).toBeNull();
  });

  it("propagates organization navigation scope to project search", async () => {
    const session = createWorkbenchNavigationSession();
    const search = vi.fn().mockResolvedValue({ hits: [] });
    session.setSearchDraft(" charger ");
    await session.runSearch("proj", { search }, { navigationScope: "organization" });
    expect(search).toHaveBeenCalledExactlyOnceWith("proj", { q: "charger", navigationScope: "organization" });
  });

  it("distinguishes a completed empty search from the initial state and clears it with the input", async () => {
    const session = createWorkbenchNavigationSession();
    expect(session.searchQuery).toBeNull();
    session.setSearchDraft("missing");
    await session.runSearch("proj", { search: vi.fn().mockResolvedValue({ hits: [] }) });
    expect(session.searchQuery).toBe("missing");
    expect(session.searchHits).toEqual([]);
    expect(session.searchLoading).toBe(false);
    session.setSearchDraft("");
    expect(session.searchQuery).toBeNull();
    expect(session.findQuery).toBe("");
    expect(session.searchError).toBe("");
  });

  it("ignores an older search after a newer search completes or input is cleared", async () => {
    const session = createWorkbenchNavigationSession();
    let finishOld!: (result: { hits: [] }) => void;
    const oldResult = new Promise<{ hits: [] }>((resolve) => { finishOld = resolve; });
    session.setSearchDraft("old");
    const oldSearch = session.runSearch("proj", { search: vi.fn().mockReturnValue(oldResult) });
    session.setSearchDraft("new");
    await session.runSearch("proj", { search: vi.fn().mockResolvedValue({ hits: [] }) });
    finishOld({ hits: [] });
    await oldSearch;
    expect(session.searchQuery).toBe("new");
    expect(session.findQuery).toBe("new");
    session.setSearchDraft("pending");
    let failPending!: (error: Error) => void;
    const pending = new Promise((_, reject) => { failPending = reject; });
    const pendingSearch = session.runSearch("proj", { search: vi.fn().mockReturnValue(pending) });
    session.setSearchDraft("");
    failPending(new Error("late failure"));
    await pendingSearch;
    expect(session.searchQuery).toBeNull();
    expect(session.searchError).toBe("");
    expect(session.searchLoading).toBe(false);
  });

  it("resolves named default config set and write-backs missing configSet query", () => {
    const session = createWorkbenchNavigationSession();
    const selected = session.resolveSelectedConfigSet({
      search: "",
      configSets: [...configSets]
    });
    expect(selected?.id).toBe("cs-a");
    const path = session.applyConfigSetUrl({
      projectId: "proj",
      search: "",
      configSetsLoading: false,
      selectedConfigSet: selected
    });
    expect(path).toContain("configSet=cs-a");
  });

  it("preserves non-member project file targets once members finished loading", () => {
    const session = createWorkbenchNavigationSession();
    const selected = session.resolveSelectedMember(
      {
        search: "?configSet=cs-a&file=orphan",
        projectId: "proj",
        configSets: [...configSets],
        selectedMembers: [],
        projectFiles: [
          {
            id: "orphan",
            projectId: "proj",
            fileName: "orphan.dts",
            format: "dts",
            currentVersionId: "v1",
            currentVersionNumber: 1,
            enabled: true,
            updatedAt: "2026-01-01T00:00:00.000Z"
          }
        ],
        membersLoading: false,
        membersError: ""
      },
      configSets[1]
    );
    expect(selected?.fileId).toBe("orphan");
    expect(
      session.applyFileUrl({
        projectId: "proj",
        search: "?configSet=cs-a&file=orphan",
        membersLoading: false,
        filesLoading: false,
        selectedConfigSet: configSets[1],
        selectedMemberFileId: "orphan",
        selectedMembers: [],
        projectFiles: [
          {
            id: "orphan",
            projectId: "proj",
            fileName: "orphan.dts",
            format: "dts",
            currentVersionId: "v1",
            currentVersionNumber: 1,
            enabled: true,
            updatedAt: "2026-01-01T00:00:00.000Z"
          }
        ]
      })
    ).toBeNull();
  });

  it("keeps URL node while structure is still loading", () => {
    const session = createWorkbenchNavigationSession();
    session.applyNodePropertyFromUrl({
      search: "?node=/soc&property=status",
      structureNodes: [],
      structureLoading: true,
      structureError: ""
    });
    expect(session.selectedNodePath).toBe("/soc");
    expect(session.selectedPropertyName).toBe("status");
  });

  it("round-trips the source root and resolves physical paths without merging siblings", () => {
    const session = createWorkbenchNavigationSession();
    const nodes: DtsStructuralNode[] = ["", "bus/device@1", "bus/device@2", "/legacy"].map((nodePath) => ({
      nodePath, name: nodePath, labels: [], phandleRefs: [],
      properties: [{ name: "limit", valueType: "u32-array", rawText: "<1>", normalizedValue: "1" }]
    }));
    const path = session.selectStructureTarget("proj", "", { configSetId: "cs", fileId: "f",
      nodePath: "", propertyName: "limit", sourceMode: "history", versionId: "v" });
    expect(new URL(path, "https://wiseeff.test").searchParams.get("node")).toBe("/");
    for (const [requested, physical] of [["/", ""], ["/bus/device@2", "bus/device@2"], ["/legacy", "/legacy"]]) {
      session.applyNodePropertyFromUrl({ search: new URLSearchParams({ node: requested!, property: "limit" }).toString(),
        structureNodes: nodes, structureLoading: false, structureError: "" });
      expect(session.sourceFocusTarget).toEqual({ nodePath: physical, propertyName: "limit" });
    }
  });

  it("locates merged label declarations only at unambiguous coordinates of the pinned file", () => {
    const session = createWorkbenchNavigationSession();
    const nodes: DtsStructuralNode[] = ["bus/device@1", "bus/device@2", "&label"].map((nodePath, index) => ({
      nodePath, name: nodePath, labels: [], phandleRefs: [],
      properties: [{ name: "limit", valueType: "u32-array", rawText: "<1>", normalizedValue: "1",
        source: { startLine: 8, startColumn: 1 + index * 8, endLine: 8, endColumn: 7 + index * 8, startOffset: index * 8, endOffset: index * 8 + 6 } }]
    }));
    const select = (search: string) => {
      session.applyNodePropertyFromUrl({ search, structureNodes: nodes, structureLoading: false, structureError: "" });
      return session.sourceFocusTarget;
    };
    const pinned = "?sourceMode=history&version=v&file=f&line=8&property=limit";
    expect(select(`${pinned}&node=%2F%26label&column=9`)).toEqual({ nodePath: "bus/device@2", propertyName: "limit" });
    expect(select(`${pinned}&node=%2Funknown`)).toBeNull();
    expect(select(`${pinned}&node=%2F%26label&column=35`)).toBeNull();
    expect(select("?sourceMode=working&file=f&node=%2Funknown&line=8&column=9&property=limit")).toBeNull();
  });

  it("runs search and builds selectSearchHit path with pending focus line", async () => {
    const session = createWorkbenchNavigationSession();
    session.setSearchDraft("status");
    const search = vi.fn(async () => ({
      hits: [
        {
          fileId: "f1",
          fileName: "board.dts",
          versionId: "v1",
          nodePath: "/soc",
          propertyName: "status",
          source: { startOffset: 10, endOffset: 11, startLine: 12, endLine: 12, startColumn: 1, endColumn: 2 }
        }
      ]
    }));
    await session.runSearch("proj", { search });
    expect(session.searchHits).toHaveLength(1);
    expect(session.findQuery).toBe("status");
    const path = session.selectSearchHit("proj", "?configSet=cs-a", {
      configSetId: "cs-a",
      hit: session.searchHits[0]!,
      sourceMode: null,
      versionId: null
    });
    expect(path).toContain("file=f1");
    expect(path).toContain("node=%2Fsoc");
    expect(session.consumePendingFocusLine()).toBe(12);
  });

  it("selectConfigSet clears file/node/mode and selectMember clears mode when switching files", () => {
    const session = createWorkbenchNavigationSession();
    expect(session.selectConfigSet("proj", "?configSet=cs-a&file=f1&sourceMode=history", "cs-b")).toBe(
      "/parameter-admin/projects/proj/configuration?configSet=cs-b"
    );
    const switched = new URL(session.selectConfigSet("proj", "?organization=org&tab=effective&configSet=cs-a&file=f1&node=board&property=model&sourceMode=candidate&candidate=candidate-a&baseline=baseline-a&version=v9&revision=rev-a&line=12&inspector=release", "cs-b"), "https://wiseeff.test");
    expect(switched.searchParams.get("configSet")).toBe("cs-b");
    expect(switched.searchParams.get("organization")).toBe("org");
    expect(switched.searchParams.get("tab")).toBe("effective");
    expect(switched.searchParams.get("inspector")).toBe("release");
    for (const key of ["file", "node", "property", "sourceMode", "candidate", "baseline", "version", "revision", "line"]) {
      expect(switched.searchParams.has(key)).toBe(false);
    }
    expect(
      session.selectMember("proj", "?configSet=cs-a&file=f1&sourceMode=history&version=v9&revision=rev-a&line=12", {
        configSetId: "cs-a",
        fileId: "f2",
        currentFileId: "f1",
        sourceMode: "history",
        versionId: "v9",
        workingMode: false
      })
    ).toBe("/parameter-admin/projects/proj/configuration?configSet=cs-a&file=f2");
  });

  it("retains a complete effective-node selection while assigning the default source member", () => {
    const session=createWorkbenchNavigationSession();
    const path=session.applyFileUrl({projectId:"proj",search:"?configSet=c&tab=effective&node=%2Finherited&property=limit",membersLoading:false,filesLoading:false,
      selectedConfigSet:{...configSets[0]!,id:"c"},selectedMemberFileId:"private",selectedMembers:[],projectFiles:[]});
    expect(new URL(path!,"https://example.test").searchParams.get("node")).toBe("/inherited");
    expect(new URL(path!,"https://example.test").searchParams.get("property")).toBe("limit");
  });

  it("retains a pinned location during URL normalization and clears it when explicitly returning to current source", () => {
    const session = createWorkbenchNavigationSession();
    const search = "?configSet=cs-a&revision=rev-a&line=12&tab=effective";
    const normalized = new URL(session.applyFileUrl({ projectId: "proj", search, membersLoading: false, filesLoading: false,
      selectedConfigSet: { ...configSets[0]!, id: "cs-a" }, selectedMemberFileId: "f1", selectedMembers: [], projectFiles: [] })!, "https://wiseeff.test");
    expect(normalized.searchParams.get("revision")).toBe("rev-a");
    expect(normalized.searchParams.get("line")).toBe("12");
    const historical = "?configSet=cs-a&file=f1&sourceMode=history&version=v9&revision=rev-a&line=12&column=7";
    const preserved = new URL(session.selectMember("proj", historical, { configSetId: "cs-a", fileId: "f1", currentFileId: "f1",
      sourceMode: "history", versionId: "v9", workingMode: false }), "https://wiseeff.test");
    expect(preserved.searchParams.get("revision")).toBe("rev-a");
    expect(preserved.searchParams.get("line")).toBe("12");
    expect(preserved.searchParams.get("column")).toBe("7");
    for (const workingMode of [true, false]) {
      const changed = new URL(session.selectMember("proj", historical, { configSetId: "cs-a", fileId: "f1", currentFileId: "f1",
        sourceMode: workingMode ? null : "history", versionId: workingMode ? "v9" : "v10", workingMode }), "https://wiseeff.test");
      expect(changed.searchParams.has("revision")).toBe(false);
      expect(changed.searchParams.has("line")).toBe(false);
      expect(changed.searchParams.has("column")).toBe(false);
    }
  });
});
