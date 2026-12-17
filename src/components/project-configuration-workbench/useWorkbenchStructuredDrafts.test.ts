import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DtsStructuralNode } from "@/application/ports/DtsStructuredRepository";
import type { CatalogDefinitionRevisionResponse } from "@/application/ports/ParameterCatalogRepository";
import { useStructuredEditSession } from "@/application/project-configuration/useStructuredEditSession";
import { createWorkbenchWorkspaceLoadSession } from "@/application/project-configuration/workbenchWorkspaceLoadSession";
import { deferred } from "@/test/deferred";
import { useWorkbenchPropertyEditor, useWorkbenchStructuredDrafts } from "./useWorkbenchStructuredDrafts";

afterEach(cleanup);

const board: DtsStructuralNode = {
  nodePath: "/board", name: "board", labels: [], phandleRefs: [],
  properties: [
    { name: "limit", valueType: "u32-array", rawText: "<20>", normalizedValue: "20",
      source: { startOffset: 0, endOffset: 5, startLine: 7, endLine: 7, startColumn: 1, endColumn: 6 } },
    { name: "other", valueType: "u32-array", rawText: "<30>", normalizedValue: "30" }
  ]
};
const change = { rawText: "<42>", valueType: "u32-array" as const, normalizedValue: "42", valid: true };
const initial = { propertyName: "limit", fileId: "file", version: "v1", editable: true, canEditCritical: true, nodeIndex: 0 };

function setup(node = board, withDefinition = false, extraNodes: DtsStructuralNode[] = []) {
  const memory = new Map<string, string>();
  const storage = {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => memory.set(key, value),
    removeItem: (key: string) => memory.delete(key)
  };
  const definition = deferred<CatalogDefinitionRevisionResponse>();
  const topologyRepository = {
    listBindings: vi.fn().mockResolvedValue([{
      projectId: "p", sourceFileId: "file", sourceNodePath: "/board", propertyKey: "limit",
      definitionId: "def", definitionRevisionId: "rev"
    }]),
    listConfigRevisions: vi.fn(), createBindingDraft: vi.fn()
  };
  const catalogRepository = { getDefinitionRevision: vi.fn(() => definition.promise) };
  const dtsRepository = { submitStructuredEdits: vi.fn().mockResolvedValue({ id: "round" }) };
  const workspace = { session: createWorkbenchWorkspaceLoadSession(), structureNodes: [node, ...extraNodes] };
  const refresh = vi.spyOn(workspace.session, "retryMembers");
  const hook = renderHook(({ fileId, version, propertyName, editable, canEditCritical, nodeIndex }) => {
    const edits = useStructuredEditSession({ storage });
    const target = {
      projectId: "p", revisionId: "revision", member: { fileId, fileName: "board.dts", currentVersionId: version },
      editable, canEditCritical, ...(withDefinition ? { topologyRepository, catalogRepository } : {})
    };
    const tasks = useWorkbenchStructuredDrafts({
      edits, target, userId: "alice", organizationId: "org", configSetId: "set", workspace, dtsRepository
    });
    const { inspectorProps } = useWorkbenchPropertyEditor({ edits, target, node: workspace.structureNodes[nodeIndex], propertyName });
    return { ...tasks, inspectorProps };
  }, { initialProps: initial });
  return { ...hook, refresh, dtsRepository, definition, catalogRepository };
}

describe("structured workbench drafts", () => {
  it("keeps the subset across properties, scopes recovery by file and locks a stale base", () => {
    const { result, rerender } = setup();
    act(() => result.current.inspectorProps.onStructuredValueChange(change));
    const [row] = result.current.taskProps.sessionDraftRows;
    expect(result.current.markers).toEqual([{ propertyIdentity: row.identity, startLine: 7 }]);
    rerender({ ...initial, propertyName: "other" });
    expect(result.current.inspectorProps.activePropertyDraft).toBeUndefined();
    act(() => result.current.inspectorProps.onStructuredValueChange(change));
    const other = result.current.taskProps.sessionDraftRows[1];
    act(() => result.current.taskProps.onToggleDraftKey(row.key));
    rerender(initial);
    expect(result.current.taskProps.selectedDraftKeys).toEqual(new Set([other.key]));
    expect(result.current.taskProps.sessionDraftRows).toHaveLength(2);
    rerender({ ...initial, fileId: "another-file" });
    expect(result.current.taskProps.sessionDraftRows).toEqual([]);
    rerender({ ...initial, version: "v2" });
    expect(result.current.inspectorProps).toMatchObject({
      staleDraftLocked: true, editorLocked: true, activePropertyDraft: { rawText: "<42>" }
    });
    act(() => result.current.inspectorProps.onStructuredValueChange({ ...change, rawText: "<55>" }));
    expect(result.current.inspectorProps.activePropertyDraft?.rawText).toBe("<42>");
  });

  it("protects critical node input and blocks submit after edit access is lost", async () => {
    const { result, rerender, dtsRepository } = setup({ ...board, nodePath: "/thermal" });
    rerender({ ...initial, canEditCritical: false });
    expect(result.current.inspectorProps.criticalLocked).toBe(true);
    act(() => result.current.inspectorProps.onStructuredValueChange(change));
    expect(result.current.taskProps.sessionDraftRows).toHaveLength(0);
    rerender(initial);
    act(() => {
      result.current.inspectorProps.onStructuredValueChange(change);
      result.current.taskProps.onSubmitReasonChange("test");
    });
    rerender({ ...initial, editable: false });
    await act(() => result.current.taskProps.onSubmitSelected());
    expect(dtsRepository.submitStructuredEdits).not.toHaveBeenCalled();
    expect(result.current.taskProps.sessionDraftRows).toHaveLength(1);
  });

  it("checks the complete selection after critical access is revoked, including restored drafts", async () => {
    const { result, rerender, dtsRepository } = setup(board, false, [{ ...board, nodePath: "/regulator" }]);
    act(() => result.current.inspectorProps.onStructuredValueChange(change));
    rerender({ ...initial, nodeIndex: 1 });
    act(() => {
      result.current.inspectorProps.onStructuredValueChange(change);
      result.current.taskProps.onSubmitReasonChange("mixed");
    });
    const ordinary = { ...initial, canEditCritical: false };
    rerender(ordinary);
    expect(result.current.inspectorProps.editorLocked).toBe(false);
    await act(() => result.current.taskProps.onSubmitSelected());
    expect(dtsRepository.submitStructuredEdits).not.toHaveBeenCalled();
    rerender({ ...ordinary, fileId: "other" });
    rerender(ordinary);
    expect(result.current.taskProps.criticalSelectionLocked).toBe(true);
    expect(result.current.taskProps.selectedDraftKeys.size).toBe(2);
    await act(() => result.current.taskProps.onSubmitSelected());
    expect(dtsRepository.submitStructuredEdits).not.toHaveBeenCalled();
    const key = result.current.taskProps.sessionDraftRows[1].key;
    act(() => result.current.taskProps.onToggleDraftKey(key));
    expect(result.current.taskProps.criticalSelectionLocked).toBe(false);
    await act(() => result.current.taskProps.onSubmitSelected());
    expect(dtsRepository.submitStructuredEdits).toHaveBeenCalledExactlyOnceWith("p", expect.objectContaining({
      reason: "mixed", edits: [expect.objectContaining({ nodePath: "/board" })]
    }));
    expect(result.current.taskProps.sessionDraftRows.map(row => row.nodePath)).toEqual(["/regulator"]);
  });

  it("revalidates the latest text when its pinned constraint arrives", async () => {
    const { result, definition, catalogRepository } = setup(board, true);
    await waitFor(() => expect(catalogRepository.getDefinitionRevision).toHaveBeenCalledWith("def", "rev"));
    act(() => result.current.inspectorProps.onStructuredValueChange(change));
    act(() => result.current.inspectorProps.onStructuredValueChange({ ...change, rawText: "<70>", normalizedValue: "70" }));
    act(() => result.current.taskProps.onToggleDraftKey(result.current.taskProps.sessionDraftRows[0].key));
    expect(result.current.taskProps.selectedDraftKeys.size).toBe(0);
    await act(async () => {
      definition.resolve({ item: {
        id: "rev", definitionId: "def", revisionNumber: 1, displayName: "limit", contentDigest: "digest",
        valueShape: { kind: "json-schema", schema: { type: "integer", maximum: 50 } },
        constraints: { kind: "none" }, documentation: null, unit: null, publishedInCatalogReleaseId: "release"
      } });
    });
    expect(result.current.inspectorProps.activePropertyDraft).toMatchObject({
      rawText: "<70>", valid: false, error: expect.stringContaining("50")
    });
    expect(result.current.taskProps.selectedDraftKeys.size).toBe(0);
  });

  it("keeps failed edits for retry and refreshes only after success", async () => {
    const { result, dtsRepository, refresh } = setup();
    dtsRepository.submitStructuredEdits.mockRejectedValueOnce(new Error("未提交"));
    act(() => {
      result.current.inspectorProps.onStructuredValueChange(change);
      result.current.taskProps.onSubmitReasonChange("test");
    });
    await act(() => result.current.taskProps.onSubmitSelected());
    expect(result.current.taskProps.submitError).toBe("未提交");
    expect(refresh).not.toHaveBeenCalled();
    expect(result.current.taskProps.sessionDraftRows).toHaveLength(1);
    await act(() => result.current.taskProps.onSubmitSelected());
    expect(refresh).toHaveBeenCalledOnce();
    expect(result.current.taskProps.sessionDraftRows).toHaveLength(0);
  });
});
