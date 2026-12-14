import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ParameterFileRepository, SourceRevisionRequest } from "@/application/ports/ParameterFileRepository";
import { SourceRevisionReviewPanel } from "./SourceRevisionReviewPanel";

const pending: SourceRevisionRequest = { id: "request", projectId: "project", candidateId: "candidate", fileId: "file", fileName: "board.dts",
  configSetId: "set", status: "pending", applicationMode: "separate_review", reason: "保留源码表达", submitterUserId: "author", assignedToUserId: "reviewer", reviewerUserId: null,
  reviewerNote: null, createdAt: "2026-10-19T00:00:00Z", updatedAt: "2026-10-19T00:00:00Z", proofDigest: "a".repeat(64),
  impact: { parameterChanges: 0, nodeAdditions: 0, nodeRemovals: 0 },
  before: '/ { names = "", "same", "same"; values = /bits/ 64 <9007199254740993>; };\n',
  after: '/ { names = "", "same", "same"; values = /bits/ 64 <9007199254740993>; }; // comment\n' };

afterEach(cleanup);

function setup() {
  const { before: _before, after: _after, ...summary } = pending;
  const get = vi.fn(async () => pending);
  const review = vi.fn(async (_project: string, _id: string, input: { decision: "approve" | "reject"; proofDigest: string; note?: string }) => ({
    ...summary, status: input.decision === "approve" ? "approved" : "rejected", reviewerNote: input.note ?? null
  } as SourceRevisionRequest));
  const withdraw = vi.fn(async () => ({ ...summary, status: "withdrawn" } as SourceRevisionRequest));
  const repository = { getSourceRevisionRequest: get, reviewSourceRevisionRequest: review, withdrawSourceRevisionRequest: withdraw } as unknown as ParameterFileRepository;
  const changed = vi.fn(), busy = vi.fn();
  const element = (options: { userId?: string; canReview?: boolean; requestId?: string; refreshVersion?: number } = {}) => <SourceRevisionReviewPanel
    projectId="project" requestId={options.requestId ?? pending.id} repository={repository} currentUserId={options.userId ?? "reviewer"}
    canReview={options.canReview ?? true} canViewOrganization={false} refreshVersion={options.refreshVersion ?? 0} onRequestsChanged={changed} onBusyChange={busy} />;
  return { get, review, withdraw, changed, busy, repository, element };
}

describe("whole-DTS source review", () => {
  it("offers only currently eligible reviewers and reassigns without signing a review", async () => {
    const f = setup();
    f.get.mockResolvedValue({ ...pending,canAdminister: true,eligibleReviewers: [{ userId: "new-reviewer",name: "新审核人" }] });
    const reassign = vi.fn(async () => ({ ...pending,assignedToUserId: "new-reviewer",assignedToName: "新审核人",canAdminister: true }));
    Object.assign(f.repository,{ reassignSourceRevisionRequest: reassign });
    render(f.element({ userId: "administrator",canReview: false }));
    const button = await screen.findByRole("button",{ name: "重新指派审核人" });
    expect(button).toBeDisabled();
    fireEvent.click(screen.getByRole("combobox",{ name: "新的源码审核人" }));
    fireEvent.click(await screen.findByRole("option",{ name: "新审核人" }));
    fireEvent.click(button);
    await waitFor(() => expect(reassign).toHaveBeenCalledWith("project","request",{
      proofDigest: pending.proofDigest,expectedAssignedToUserId: "reviewer",assignedToUserId: "new-reviewer" }));
    expect(await screen.findByText(/审核人：新审核人/)).toBeInTheDocument();
    expect(f.review).not.toHaveBeenCalled();
  });
  it("lets an administrator cancel an orphaned request with a reason while preserving the frozen source", async () => {
    const f = setup();
    f.get.mockResolvedValue({ ...pending,canAdminister: true,eligibleReviewers: [] } as SourceRevisionRequest);
    const cancel = vi.fn(async () => ({ ...pending,status: "withdrawn",reviewerUserId: null,
      cancellation: { userId: "administrator",name: "管理员",reason: "双方已离职，解除配置阻塞" } } as SourceRevisionRequest));
    Object.assign(f.repository,{ cancelSourceRevisionRequest: cancel });
    render(f.element({ userId: "administrator",canReview: false }));
    const button = await screen.findByRole("button",{ name: "取消源码请求" });
    expect(button).toBeDisabled();
    expect(screen.queryByRole("button",{ name: "批准并应用 DTS" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox",{ name: "取消源码请求的理由" }),{ target: { value: "  双方已离职，解除配置阻塞  " } });
    fireEvent.click(button);
    await waitFor(() => expect(cancel).toHaveBeenCalledWith("project","request",{
      proofDigest: pending.proofDigest,expectedAssignedToUserId: "reviewer",reason: "双方已离职，解除配置阻塞" }));
    expect(await screen.findByText("管理员取消：管理员 · 双方已离职，解除配置阻塞")).toBeInTheDocument();
    expect(screen.getByLabelText("DTS 来源变更后").textContent).toBe(pending.after);
    expect(f.review).not.toHaveBeenCalled();
  });
  it("labels an administrator's own application honestly without naming a separate reviewer", async () => {
    const f = setup();
    f.get.mockResolvedValue({ ...pending, status: "approved", applicationMode: "administrator_direct", assignedToUserId: null, submitterName: "管理员" });
    render(f.element({ userId: "author" }));
    expect(await screen.findByText("管理员本人直接应用 · 未经过独立审核")).toBeInTheDocument();
    expect(screen.queryByText(/指定软件审核人/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "批准并应用 DTS" })).not.toBeInTheDocument();
  });
  it("submits the exact frozen proof and trimmed note, preserving verified source after a summary-only receipt", async () => {
    const f = setup(); render(f.element());
    const approve = await screen.findByRole("button", { name: "批准并应用 DTS" });
    expect(screen.getByLabelText("DTS 来源变更后")).toHaveTextContent("9007199254740993");
    fireEvent.change(screen.getByLabelText("DTS 审核说明"), { target: { value: "  已核对固定差异  " } });
    fireEvent.click(approve);
    await waitFor(() => expect(f.review).toHaveBeenCalledWith("project", "request", { decision: "approve", proofDigest: pending.proofDigest, note: "已核对固定差异" }));
    await waitFor(() => expect(f.changed).toHaveBeenCalledOnce());
    expect(screen.getByLabelText("DTS 来源变更后").textContent).toBe(pending.after);
    expect(screen.queryByText("固定来源差异不可用，不能批准。")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "批准并应用 DTS" })).not.toBeInTheDocument();
  });

  it.each([{ userId: "viewer", canReview: false }, { userId: "unassigned", canReview: true }, { userId: "author", canReview: true }])("shows review actions only to a separate assigned reviewer: %o", async (options) => {
    const f = setup(); render(f.element(options));
    await screen.findByRole("heading", { name: "board.dts" });
    expect(screen.queryByRole("button", { name: "批准并应用 DTS" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "驳回" })).not.toBeInTheDocument();
    expect(f.review).not.toHaveBeenCalled();
    if (options.userId === "author") {
      fireEvent.click(screen.getByRole("button", { name: "撤回审核" }));
      await waitFor(() => expect(f.withdraw).toHaveBeenCalledWith("project", "request"));
      await waitFor(() => expect(f.changed).toHaveBeenCalledOnce());
      expect(screen.getByLabelText("DTS 来源变更后").textContent).toBe(pending.after);
    } else expect(screen.queryByRole("button", { name: "撤回审核" })).not.toBeInTheDocument();
  });

  it("allows explicit rejection but disables approval when verified before/after bytes are unavailable", async () => {
    const f = setup(); f.get.mockResolvedValue({ ...pending, before: undefined, after: undefined });
    render(f.element());
    expect(await screen.findByRole("button", { name: "批准并应用 DTS" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "驳回" }));
    await waitFor(() => expect(f.review).toHaveBeenCalledWith("project", "request", { decision: "reject", proofDigest: pending.proofDigest, note: undefined }));
  });

  it("locks review controls until a failed write settles and retries with the same note and proof", async () => {
    const f = setup();
    let fail!: (reason: Error) => void;
    f.review.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    render(f.element());
    const note = await screen.findByRole("textbox", { name: "DTS 审核说明" });
    const approve = screen.getByRole("button", { name: "批准并应用 DTS" });
    expect(approve).toHaveAttribute("data-primary-action", "true");
    expect(approve).toHaveAttribute("type", "button");
    fireEvent.change(note, { target: { value: "  已核对  " } });
    fireEvent.click(approve);
    expect(note).toBeDisabled();
    expect(approve).toBeDisabled();
    expect(screen.getByRole("button", { name: "刷新状态" })).toBeDisabled();
    fireEvent.click(approve);
    expect(f.review).toHaveBeenCalledOnce();
    await act(async () => { fail(new Error("network error")); });
    expect(screen.getByRole("alert")).toBeVisible();
    expect(note).toBeEnabled();
    expect(note).toHaveValue("  已核对  ");
    expect(f.changed).not.toHaveBeenCalled();
    fireEvent.click(approve);
    await waitFor(() => expect(f.changed).toHaveBeenCalledOnce());
    expect(f.review).toHaveBeenCalledTimes(2);
    expect(f.review.mock.calls[1]).toEqual(f.review.mock.calls[0]);
    expect(f.review).toHaveBeenLastCalledWith("project", "request", {
      decision: "approve", proofDigest: pending.proofDigest, note: "已核对"
    });
  });

  it("unlocks a refreshed scope while an older operation is pending and ignores its late response", async () => {
    const f = setup();
    let resolveReview!: (request: SourceRevisionRequest) => void;
    f.review.mockImplementationOnce(() => new Promise((resolve) => { resolveReview = resolve; }));
    const mounted = render(f.element());
    fireEvent.click(await screen.findByRole("button", { name: "批准并应用 DTS" }));
    expect(screen.getByRole("button", { name: "处理中…" })).toBeDisabled();
    f.get.mockResolvedValue({ ...pending, id: "second", fileName: "second.dts", proofDigest: "b".repeat(64) });
    mounted.rerender(f.element({ requestId: "second", refreshVersion: 1 }));
    expect(await screen.findByRole("heading", { name: "second.dts" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "批准并应用 DTS" })).toBeEnabled();
    await act(async () => { resolveReview({ ...pending, status: "approved" }); });
    expect(screen.getByRole("heading", { name: "second.dts" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "批准并应用 DTS" })).toBeEnabled();
    expect(f.changed).not.toHaveBeenCalled();
  });
});
