import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as storage from "@/application/project-configuration/sourceDraftStorage";
import { createStructuredEditSession } from "@/application/project-configuration/structuredEditSession";
import { deferred } from "@/test/deferred";
import { useWorkbenchSourceDrafts } from "./useWorkbenchSourceDrafts";

const scope = { userId: "alice", organizationId: "org", projectId: "p", configSetId: "set", fileId: "file" };
const base = { fileVersionId: "v1", configRevisionId: "r1", sourceDigest: "digest" };

function setup(sessionDraftsDirty = false) {
  const write = vi.fn<storage.SourceDraftStorage["compareAndSet"]>(async (_, __, generation) => generation + 1);
  vi.spyOn(storage, "createSourceDraftStorage").mockReturnValue({
    load: async () => ({ generation: 0, draft: null }), compareAndSet: write, close: vi.fn()
  });
  const local = { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() };
  const structured = createStructuredEditSession({ storage: local });
  const discard = vi.spyOn(structured, "discard");
  const onNavigate = vi.fn();
  const view = renderHook((draftScope: string) => useWorkbenchSourceDrafts({
    structuredEditSession: structured, sessionDraftsDirty, draftScope, returnPath: "/projects", onNavigate
  }), { initialProps: "file-a" });
  return { ...view, source: view.result.current.sourceEditSession, onNavigate, structured, discard, write, local };
}

afterEach(() => vi.restoreAllMocks());

describe("workbench source draft lifecycle", () => {
  it("does not discard the next structured draft or navigate after a file round trip", async () => {
    const { result, source, rerender, discard, onNavigate } = setup(true);
    await act(async () => { await source.open({ scope, sourceText: "original", base }); });
    const pending = deferred<boolean>();
    vi.spyOn(source, "discard").mockReturnValueOnce(pending.promise);
    act(() => result.current.handleLeaveWorkbench());
    let done!: Promise<void>;
    act(() => { done = result.current.leaveDialogProps.onConfirmLeave(); });
    expect(result.current.leaveDialogProps.leavePending).toBe(true);
    rerender("file-b");
    rerender("file-a");
    expect(result.current.leaveDialogProps.leaveOpen).toBe(false);
    act(() => result.current.handleLeaveWorkbench());
    await act(async () => { pending.resolve(true); await done; });
    expect(discard).not.toHaveBeenCalled();
    expect(onNavigate).not.toHaveBeenCalled();
    expect(result.current.leaveDialogProps).toMatchObject({ leaveOpen: true, leavePending: false });
  });

  it("does not navigate when keeping drafts completes after unmount", async () => {
    const { result, source, unmount, onNavigate } = setup(true);
    const pending = deferred<boolean>();
    vi.spyOn(source, "flush").mockReturnValueOnce(pending.promise);
    act(() => result.current.handleLeaveWorkbench());
    let done!: Promise<void>;
    act(() => { done = result.current.leaveDialogProps.onKeepDraftsAndLeave(); });
    unmount();
    await act(async () => { pending.resolve(true); await done; });
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("requires successful local removal before leaving after a discard", async () => {
    const { result, local, structured, onNavigate } = setup(true);
    await structured.hydrate({ ...scope, baseVersionId: "v1" });
    local.removeItem.mockImplementationOnce(() => { throw new Error("denied"); });
    act(() => result.current.handleLeaveWorkbench());
    await act(() => result.current.leaveDialogProps.onConfirmLeave());
    expect(onNavigate).not.toHaveBeenCalled();
    expect(result.current.leaveDialogProps).toMatchObject({
      leaveOpen: true, leavePending: false, leaveError: expect.stringContaining("无法清理本地草稿")
    });
    await act(() => result.current.leaveDialogProps.onConfirmLeave());
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith("/projects");
  });

  it("guards unloading an uncommitted buffer and releases the listener on unmount", () => {
    const { result, unmount } = setup();
    const unload = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    expect(unload()).toBe(true);
    act(() => result.current.setSourceBufferDirty(true));
    expect(unload()).toBe(false);
    unmount();
    expect(unload()).toBe(true);
  });

  it("retains the latest buffer when saving fails and allows a retry", async () => {
    const { result, source, onNavigate } = setup();
    await act(async () => { await source.open({ scope, sourceText: "original", base }); });
    act(() => result.current.setSourceBufferDirty(true));
    result.current.sourceFlushRef.current = () => source.change(scope, "latest");
    act(() => result.current.handleLeaveWorkbench());
    vi.spyOn(source, "flush").mockResolvedValueOnce(false);
    await act(() => result.current.leaveDialogProps.onKeepDraftsAndLeave());
    expect(onNavigate).not.toHaveBeenCalled();
    expect(source.getFile(scope)).toMatchObject({ sourceText: "latest", dirty: true });
    expect(result.current.leaveDialogProps).toMatchObject({
      leaveOpen: true, leavePending: false, leaveError: expect.stringContaining("无法保存本地恢复草稿")
    });
    await act(() => result.current.leaveDialogProps.onKeepDraftsAndLeave());
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith("/projects");
  });

  it("blocks duplicate actions while keeping drafts and stays on structured storage failure", async () => {
    const { result, source, structured, discard, onNavigate } = setup(true);
    act(() => result.current.handleLeaveWorkbench());
    expect(result.current.leaveDialogProps.leaveOpen).toBe(true);
    const flush = vi.spyOn(source, "flush");
    vi.spyOn(structured, "getSnapshot").mockReturnValueOnce({ ...structured.getSnapshot(), storageError: "quota" });
    await act(async () => {
      const { onKeepDraftsAndLeave, onConfirmLeave } = result.current.leaveDialogProps;
      await Promise.all([onKeepDraftsAndLeave(), onConfirmLeave(), onKeepDraftsAndLeave()]);
    });
    expect(flush).toHaveBeenCalledOnce();
    expect(onNavigate).not.toHaveBeenCalled();
    expect(discard).not.toHaveBeenCalled();
    expect(result.current.leaveDialogProps).toMatchObject({
      leaveOpen: true, leavePending: false, leaveError: expect.stringContaining("参数恢复草稿保存失败")
    });
    await act(() => result.current.leaveDialogProps.onKeepDraftsAndLeave());
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith("/projects");
  });

  it("keeps the editor and structured drafts available after a failed discard and suppresses late edits after success", async () => {
    const { result, source, write, discard, onNavigate } = setup();
    await act(async () => {
      await source.open({ scope, sourceText: "original", base });
      source.change(scope, "edit");
      await source.flush();
    });
    const clear = vi.spyOn(result.current.editorCache, "clear");
    act(() => result.current.handleLeaveWorkbench());
    write.mockRejectedValueOnce(new Error("quota"));
    await act(() => result.current.leaveDialogProps.onConfirmLeave());
    expect(result.current.leaveDialogProps).toMatchObject({
      leaveOpen: true, leavePending: false, leaveError: expect.stringContaining("无法清除本地恢复副本")
    });
    expect(clear).not.toHaveBeenCalled();
    expect(discard).not.toHaveBeenCalled();
    expect(onNavigate).not.toHaveBeenCalled();
    act(() => source.change(scope, "new edit"));
    expect(source.getFile(scope)?.sourceText).toBe("new edit");
    await act(() => result.current.leaveDialogProps.onConfirmLeave());
    expect(clear).toHaveBeenCalledOnce();
    expect(discard).toHaveBeenCalledOnce();
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith("/projects");
    act(() => source.change(scope, "late unmount flush"));
    expect(source.getFile(scope)?.sourceText).toBe("original");
  });
});
