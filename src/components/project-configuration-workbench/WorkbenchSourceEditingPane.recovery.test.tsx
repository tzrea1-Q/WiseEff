import { webcrypto } from "node:crypto";
import { EditorView } from "@codemirror/view";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { WorkbenchSourceEditingPane } from "./WorkbenchSourceEditingPane";
import { createSourceEditSession } from "@/application/project-configuration/sourceEditSession";
import type { SourceDraftStorage, StoredSourceDraft } from "@/application/project-configuration/sourceDraftStorage";
import type { ParameterFileRepository } from "@/application/ports/ParameterFileRepository";

beforeAll(() => {
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
});
afterEach(() => vi.unstubAllGlobals());

it("binds the project draft to its preview and locks editing while independent review is pending", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const scope = { userId: "u", organizationId: "o", projectId: "p", configSetId: "c", fileId: "f", projectSourceEdit: true as const };
  const source = "/ { limit = <1>; };";
  const after = "/ { limit = <2>; };";
  const storage: SourceDraftStorage = {
    load: async () => ({ generation: 0, draft: null }),
    compareAndSet: async (_scope, _draft, generation) => generation + 1, close() {}
  };
  const session = createSourceEditSession({ storage });
  const preview = { kind: "source_revision", candidateId: "id", fileId: "f", configSetId: "c", configRevisionId: "c3",
    baseVersionId: "v3", before: source, after, canSubmit: true, proofToken: "proof",
    reviewers: [{ userId: "other", name: "Reviewer" }], impact: { parameterChanges: 1 },
    projectImpact: { changes: [], totalChanges: 0, unmatchedParameters: 0 } };
  const repository = {
    createCandidate: vi.fn().mockResolvedValue({ id: "id", status: "ready", diagnostics: [] }),
    getCandidateSourcePreview: vi.fn().mockResolvedValueOnce({ ...preview, configRevisionId: "old" }).mockResolvedValue(preview),
    applyCandidateSourceRevision: vi.fn(), submitCandidateSourceReview: vi.fn().mockResolvedValue({ requestId: "request" }),
    getSourceRevisionRequest: vi.fn().mockResolvedValue({ status: "pending" })
  };
  const dirty = vi.fn();
  const view = render(<WorkbenchSourceEditingPane scope={scope} session={session} editorSessions={new Map()}
    fileName="board.dts" baseVersionId="v3" configRevisionId="c3" source={source}
    repository={repository as unknown as ParameterFileRepository} canEdit visible legacyDraftsDirty={false}
    onOpenLegacyDrafts={() => {}} onDirtyChange={dirty} onRefresh={() => {}}
    focusSpan={null} focusLine={null} findQuery="" findNextToken={0} onVisibleLineChange={() => {}} />);
  const edit = screen.getByRole("radio", { name: "编辑" });
  await waitFor(() => expect(edit).toBeEnabled());
  fireEvent.click(edit);
  const editor = await screen.findByRole("textbox", { name: "DTS 源码" });
  await waitFor(() => expect(editor).toHaveAttribute("aria-readonly", "false"));
  const cm = EditorView.findFromDOM(editor)!;
  act(() => cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: after } }));
  fireEvent.click(screen.getByRole("button", { name: "校验并预览" }));
  await screen.findByText(/预览与当前项目主 DTS 不一致/);
  expect(screen.getByRole("button", { name: "提交审核" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "重新校验" }));
  await screen.findByRole("textbox", { name: "DTS 修改差异源码" });
  expect(repository.createCandidate).toHaveBeenCalledWith("p", expect.objectContaining({ projectSourceEdit: true, fileId: "f" }));
  expect(screen.queryByRole("button", { name: "直接应用修改" })).toBeNull();
  fireEvent.change(screen.getByRole("textbox", { name: "DTS 修改原因" }), { target: { value: "adjust" } });
  fireEvent.click(screen.getByRole("button", { name: "提交审核" }));
  await screen.findByText("已提交审核 · 工作配置尚未更新");
  expect(repository.submitCandidateSourceReview).toHaveBeenCalledWith("p", "id",
    expect.objectContaining({ expectedProofToken: "proof", assignedToUserId: "other" }));
  expect(repository.applyCandidateSourceRevision).not.toHaveBeenCalled();
  expect(dirty).toHaveBeenLastCalledWith(false);
  expect(editor).toHaveAttribute("aria-readonly", "true");
  expect(screen.getByRole("button", { name: "放弃修改" })).toBeDisabled();
  repository.getSourceRevisionRequest.mockResolvedValue({ status: "approved", after,
    appliedSourceResult: { fileVersionId: "v4", configRevisionId: "c4" } });
  fireEvent.click(screen.getByRole("button", { name: "检查审核结果" }));
  // The approved version arrives before the parent refreshes its source prop.
  await screen.findByText("当前工作配置");
  expect(dirty).toHaveBeenLastCalledWith(false);
  expect(cm.state.doc.toString()).toBe(after);
  act(() => cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: source } }));
  expect(screen.getByText("未保存修改")).toBeInTheDocument();
  expect(dirty).toHaveBeenLastCalledWith(true);
  view.unmount();
  await session.close();
});

it("retains recovered stale source when the initial readonly editor blurs before its recovery reset", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const scope = { userId: "u", organizationId: "o", projectId: "p", configSetId: "c", fileId: "f" };
  const source = "/ { server_v3; };";
  const recovered = "/ { draft_v2; };";
  let resolve!: (value: StoredSourceDraft) => void;
  const storage: SourceDraftStorage = {
    load: () => new Promise((done) => { resolve = done; }),
    compareAndSet: vi.fn(async (_scope, _draft, generation) => generation + 1), close() {}
  };
  const session = createSourceEditSession({ storage });
  let initialEditor: HTMLElement | undefined;
  let blurred = false;
  const unsubscribe = session.subscribe(() => {
    if (blurred || !initialEditor || session.getFile(scope)?.loading !== false) return;
    // A native blur can arrive after storage recovery but before React resets CodeMirror.
    blurred = true;
    expect(initialEditor.textContent).toContain("server_v3");
    fireEvent.blur(initialEditor);
  });
  const view = render(<WorkbenchSourceEditingPane scope={scope} session={session} editorSessions={new Map()}
    fileName="board.dts" baseVersionId="v3" configRevisionId="c3" source={source}
    repository={{} as ParameterFileRepository} canEdit visible legacyDraftsDirty={false}
    onOpenLegacyDrafts={() => {}} onDirtyChange={() => {}} onRefresh={() => {}}
    focusSpan={null} focusLine={null} findQuery="" findNextToken={0} onVisibleLineChange={() => {}} />);
  initialEditor = await screen.findByRole("textbox", { name: "DTS 源码" });
  await waitFor(() => expect(resolve).toBeTypeOf("function"));
  await act(async () => resolve({ generation: 1, draft: {
    version: 1, scope, base: { fileVersionId: "v1", configRevisionId: "c1", sourceDigest: "old" },
    sourceText: recovered, baseSourceText: "/ { server_v1; };", generation: 1,
    position: { anchor: 0, head: 0, firstVisibleLine: 1, scrollTop: 0, scrollLeft: 0 }, updatedAt: "2026-10-25T00:00:00Z"
  } }));
  expect(blurred).toBe(true);
  expect(session.getFile(scope)?.sourceText).toBe(recovered);
  expect(session.getFile(scope)?.recoveryStatus).toBe("stale-base");
  expect(screen.getByRole("textbox", { name: "DTS 源码" })).toHaveTextContent("draft_v2");
  expect(screen.getByRole("button", { name: "保存修改" })).toBeDisabled();
  unsubscribe();
  view.unmount();
  await session.close();
});
