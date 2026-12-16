import { deferred } from "@/test/deferred";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  XIAOZE_APPROVAL_DEFAULT_REJECT_REASON,
  XiaozeApprovalCardContent
} from "./XiaozeApprovalCardContent";

describe("XiaozeApprovalCard", () => {
  const proposal = {
    approvalId: "draft-a", toolCallId: "call-a", toolName: "action.createKnowledgeDraft",
    payload: { title: "分析", contentMarkdown: "内容".repeat(900) + "末行", sourceReloadRunId: "run-1" },
    citations: []
  };

  it("shows the full source and locks both decisions until the request fails or the proposal changes", async () => {
    const pending = deferred<void>();
    const resolve = vi.fn().mockReturnValueOnce(pending.promise);
    render(<XiaozeApprovalCardContent interrupt={proposal} resolve={resolve} />);
    expect(screen.getByText(/末行/)).toHaveTextContent(proposal.payload.contentMarkdown);
    expect(screen.getByText(/run-1/)).toBeVisible();
    fireEvent.change(screen.getByLabelText("草稿标题"), { target: { value: "已核对" } });
    const approve = screen.getByRole("button", { name: "批准" });
    fireEvent.click(approve);
    fireEvent.click(approve);
    fireEvent.click(screen.getByRole("button", { name: "拒绝" }));
    expect(resolve).toHaveBeenCalledTimes(1);
    // Flush the failed request and its focus effect before checking the alert.
    await act(async () => { pending.reject(new Error("network")); });
    expect(screen.getByRole("alert")).toHaveTextContent("重试");
    expect(screen.getByRole("alert")).toHaveFocus();
    expect(screen.getByLabelText("草稿标题")).toHaveValue("已核对");
    fireEvent.click(approve);
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(resolve.mock.calls[1]).toEqual(resolve.mock.calls[0]);
  });

  it("never carries a draft or a late failure into a new proposal and denies a revoked approval", async () => {
    const pending = deferred<void>();
    const resolve = vi.fn(() => pending.promise);
    const { rerender } = render(<XiaozeApprovalCardContent interrupt={proposal} resolve={resolve} />);
    fireEvent.change(screen.getByLabelText("拒绝理由"), { target: { value: "内容需要核实" } });
    fireEvent.click(screen.getByRole("button", { name: "拒绝" }));
    expect(resolve).toHaveBeenCalledWith({ decision: "reject", reason: "内容需要核实" });
    rerender(<XiaozeApprovalCardContent interrupt={{ ...proposal, approvalId: "draft-b" }}
      canApprove={false} resolve={resolve} />);
    pending.reject(new Error("late"));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("权限"));
    expect(screen.getByLabelText("拒绝理由")).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "批准" }));
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it("blocks expired proposals and returns focus on dismissal without resolving", () => {
    const resolve = vi.fn(), dismiss = vi.fn();
    const trigger = document.createElement("button");
    document.body.append(trigger);
    trigger.focus();
    const { unmount } = render(<XiaozeApprovalCardContent interrupt={proposal} resolve={resolve}
      expiresAt="2000-01-01T00:00:00Z" onDismiss={dismiss} />);
    expect(screen.getByRole("alert")).toHaveTextContent("过期");
    for (const name of ["批准", "拒绝"]) expect(screen.getByRole("button", { name })).toBeDisabled();
    fireEvent.keyDown(window, { key: "Escape", isComposing: true });
    expect(dismiss).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(dismiss).toHaveBeenCalledOnce();
    expect(resolve).not.toHaveBeenCalled();
    unmount();
    expect(trigger).toHaveFocus();
    trigger.remove();
  });

  it("resolves approve with edited value through the Chinese action buttons", async () => {
    const resolve = vi.fn();
    render(
      <XiaozeApprovalCardContent
        interrupt={{
          approvalId: "a1",
          toolCallId: "call-a1",
          toolName: "action.submitParameterChange",
          payload: { projectId: "p1", parameterId: "pd1", targetValue: "42" },
          citations: []
        }}
        resolve={resolve}
      />
    );
    fireEvent.change(screen.getByLabelText("目标值"), { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: "批准" }));
    expect(resolve).toHaveBeenCalledWith({
      decision: "approve",
      editedArgs: expect.objectContaining({ targetValue: "50" })
    });
    expect(screen.queryByRole("button", { name: /approve/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /reject/i })).not.toBeInTheDocument();
  });

  it("renders the AI change reason when the payload provides one", () => {
    render(
      <XiaozeApprovalCardContent
        interrupt={{
          approvalId: "a1",
          toolCallId: "call-a1",
          toolName: "action.submitParameterChange",
          payload: {
            projectId: "p1",
            parameterId: "pd1",
            targetValue: "42",
            reason: "快充温升超阈值，需要下调输入电流"
          },
          citations: []
        }}
        resolve={vi.fn()}
      />
    );

    const reasonBlock = screen.getByRole("note", { name: "变更理由" });
    expect(reasonBlock).toHaveTextContent("快充温升超阈值，需要下调输入电流");
  });

  it("omits the reason block when the payload has no reason", () => {
    render(
      <XiaozeApprovalCardContent
        interrupt={{
          approvalId: "a1",
          toolCallId: "call-a1",
          toolName: "action.submitParameterChange",
          payload: { projectId: "p1", parameterId: "pd1", targetValue: "42" },
          citations: []
        }}
        resolve={vi.fn()}
      />
    );

    expect(screen.queryByRole("note", { name: "变更理由" })).not.toBeInTheDocument();
  });

  it("sends the typed reject reason, falling back to the Chinese default", () => {
    const resolve = vi.fn();
    const { unmount } = render(
      <XiaozeApprovalCardContent
        interrupt={{
          approvalId: "a1",
          toolCallId: "call-a1",
          toolName: "action.submitParameterChange",
          payload: { projectId: "p1", parameterId: "pd1", targetValue: "42" },
          citations: []
        }}
        resolve={resolve}
      />
    );
    fireEvent.change(screen.getByLabelText("拒绝理由"), {
      target: { value: "目标值超出该项目安全范围" }
    });
    fireEvent.click(screen.getByRole("button", { name: "拒绝" }));
    expect(resolve).toHaveBeenCalledWith({
      decision: "reject",
      reason: "目标值超出该项目安全范围"
    });
    unmount();

    const fallbackResolve = vi.fn();
    render(
      <XiaozeApprovalCardContent
        interrupt={{
          approvalId: "a2",
          toolCallId: "call-a2",
          toolName: "action.submitParameterChange",
          payload: { projectId: "p1", parameterId: "pd1", targetValue: "42" },
          citations: []
        }}
        resolve={fallbackResolve}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "拒绝" }));
    expect(fallbackResolve).toHaveBeenCalledWith({
      decision: "reject",
      reason: XIAOZE_APPROVAL_DEFAULT_REJECT_REASON
    });
  });

  it("renders the knowledge-draft variant with draft fields and approves with the edited title", () => {
    const resolve = vi.fn();
    render(
      <XiaozeApprovalCardContent
        interrupt={{
          approvalId: "a2",
          toolCallId: "call-a2",
          toolName: "action.createKnowledgeDraft",
          payload: {
            title: "快充温控排查经验",
            contentMarkdown: "## 结论\n\n温度超过 45 度时降流。",
            tags: ["日志分析", "快充"],
            sourceLogId: "log-9"
          },
          citations: []
        }}
        resolve={resolve}
      />
    );

    expect(screen.getByText("确认创建知识草稿")).toBeInTheDocument();
    expect(screen.getByText(/批准只创建草稿/)).toBeInTheDocument();
    expect(screen.getByText(/日志分析、快充/)).toBeInTheDocument();
    expect(screen.getByText("log-9")).toBeInTheDocument();
    expect(screen.getByText(/温度超过 45 度时降流/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("草稿标题"), { target: { value: "快充温控排查经验(已审阅)" } });
    fireEvent.click(screen.getByRole("button", { name: "批准" }));
    expect(resolve).toHaveBeenCalledWith({
      decision: "approve",
      editedArgs: expect.objectContaining({ title: "快充温控排查经验(已审阅)", sourceLogId: "log-9" })
    });
  });
});
