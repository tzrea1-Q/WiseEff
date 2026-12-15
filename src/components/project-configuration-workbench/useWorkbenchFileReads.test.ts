import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type {
  ParameterFileSourceWorkflow,
  ProjectParameterFile,
  ProjectParameterFileVersion
} from "@/application/ports/ParameterFileRepository";
import type { DtsStructuralNode } from "@/application/ports/DtsStructuredRepository";
import { useWorkbenchFileVersions, useWorkbenchSourceWorkflows } from "./useWorkbenchFileReads";
import { indexWorkbenchStructure } from "./workbenchShellHelpers";

const scope = { principal: "alice", projectId: "example", configSetId: "default", refresh: 0 };
const files: ProjectParameterFile[] = Array.from({ length: 10 }, (_, i) => ({
  id: String(i), projectId: scope.projectId, format: "dts", fileName: i + ".dtsi", enabled: true, updatedAt: "today"
}));
const workflow = { canonical: true, bindingCount: 1, proofToken: "current" };

function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe("workbench file reads", () => {
  it("waits for member hydration, reads each file once in bounded parallel and publishes the complete batch", async () => {
    const first = pending<ParameterFileSourceWorkflow>();
    const getSourceWorkflow = vi.fn(async (_projectId: string, id: string) => {
      if (Number(id) < 4) return first.promise;
      if (id === "7") throw new Error("offline");
      return workflow;
    });
    const repository = { getSourceWorkflow, listVersions: vi.fn() };
    const inputs = { ...scope, repository, files: [...files, files[0]!], membersRetry: 0, memberVersions: "v1" };
    const { result, rerender } = renderHook((waiting: boolean) =>
      useWorkbenchSourceWorkflows({ ...inputs, waiting }), { initialProps: true });
    expect(getSourceWorkflow).not.toHaveBeenCalled();
    rerender(false);
    rerender(false);
    expect(getSourceWorkflow).toHaveBeenCalledTimes(4);
    expect(result.current.sourceWorkflowsByFileId).toEqual({});
    await act(async () => { first.resolve(workflow); });
    expect(getSourceWorkflow).toHaveBeenCalledTimes(10);
    expect(result.current.sourceWorkflowLoading).toBe(false);
    expect(Object.keys(result.current.sourceWorkflowsByFileId)).toHaveLength(9);
    expect(result.current.sourceWorkflowErrorsByFileId["7"]).toBeTruthy();
    rerender(true);
    expect(result.current.sourceWorkflowsByFileId).toEqual({});
    expect(result.current.sourceWorkflowErrorsByFileId).toEqual({});
  });

  it("abandons queued work and ignores late proofs even after switching back to the same principal", async () => {
    const prior = pending<ParameterFileSourceWorkflow>();
    const getSourceWorkflow = vi.fn<() => Promise<ParameterFileSourceWorkflow>>().mockReturnValue(prior.promise);
    const repository = { getSourceWorkflow, listVersions: vi.fn() };
    const { result, rerender } = renderHook((principal: string) =>
      useWorkbenchSourceWorkflows({ ...scope, principal, repository, files, waiting: false, membersRetry: 0, memberVersions: "v1" }),
      { initialProps: "alice" });
    rerender("bob");
    getSourceWorkflow.mockResolvedValue(workflow);
    rerender("alice");
    await waitFor(() => expect(result.current.sourceWorkflowLoading).toBe(false));
    await act(async () => { prior.resolve({ ...workflow, proofToken: "obsolete" }); });
    expect(getSourceWorkflow).toHaveBeenCalledTimes(4 + 4 + 10);
    expect(result.current.sourceWorkflowsByFileId["0"]?.proofToken).toBe("current");
  });

  it("retains versions during same-file navigation but hides old rows synchronously on file change and retry", async () => {
    const prior = pending<ProjectParameterFileVersion[]>();
    const version: ProjectParameterFileVersion = {
      id: "a1", fileId: "a", versionNumber: 1, checksum: "hash", sizeBytes: 1,
      parsedIndex: {}, origin: "upload", createdAt: "today"
    };
    const listVersions = vi.fn().mockResolvedValueOnce([version]).mockReturnValueOnce(prior.promise)
      .mockResolvedValueOnce([{ ...version, id: "a2", versionNumber: 2 }]).mockResolvedValue([]);
    const repository = { listVersions, getSourceWorkflow: vi.fn() };
    const { result, rerender } = renderHook((input: { fileId: string; refresh: number }) =>
      useWorkbenchFileVersions({ ...scope, repository, versionId: "v", ...input }),
      { initialProps: { fileId: "a", refresh: 0 } });
    await waitFor(() => expect(result.current.fileVersions).toEqual([version]));
    rerender({ fileId: "a", refresh: 0 });
    expect(listVersions).toHaveBeenCalledOnce();
    rerender({ fileId: "b", refresh: 0 });
    expect(result.current.fileVersions).toEqual([]);
    rerender({ fileId: "a", refresh: 0 });
    await waitFor(() => expect(result.current.fileVersions[0]?.id).toBe("a2"));
    await act(async () => { prior.resolve([{ ...version, id: "b1", fileId: "b" }]); });
    expect(result.current.fileVersions[0]?.id).toBe("a2");
    rerender({ fileId: "a", refresh: 1 });
    expect(result.current.fileVersions).toEqual([]);
    await waitFor(() => expect(result.current.versionsLoading).toBe(false));
  });
});

it("indexes 10,000 unsorted nodes without rescanning source locators while scrolling", () => {
  let reads = 0;
  const node = (i: number): DtsStructuralNode => ({
    name: String(i), nodePath: "/n" + i, properties: [], labels: [], phandleRefs: [],
    get source() {
      reads++;
      return { startLine: i * 2, endLine: i * 2, startOffset: 0, endOffset: 1, startColumn: 1, endColumn: 2 };
    }
  });
  const first = node(5);
  const index = indexWorkbenchStructure([first, ...Array.from({ length: 10000 }, (_, i) => node(10000 - i))]);
  expect(index.nearestNodeForLine(1)).toBeNull();
  expect(index.nearestNodeForLine(11)).toBe(first);
  expect(index.byPath("/n5")).toBe(first);
  const afterBuild = reads;
  for (let i = 1; i <= 10000; i += 101) {
    expect(index.nearestNodeForLine(i * 2 + 1)?.name).toBe(String(i));
  }
  expect(reads).toBe(afterBuild);
});
