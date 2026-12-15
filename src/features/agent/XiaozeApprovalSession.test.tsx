import { act, fireEvent, render, screen } from "@testing-library/react";
import type { AgentSubscriber } from "@ag-ui/client";
import { expect, it, vi } from "vitest";
import { XiaozeApprovalCard } from "./XiaozeApprovalCard";

const session = vi.hoisted(() => {
  const subscriber = { current: {} as AgentSubscriber };
  const proposal = {
    id: "a1", metadata: {
      approvalId: "a1", toolCallId: "tool", toolName: "action.submitParameterChange",
      payload: { projectId: "project", parameterId: "param", targetValue: "<200>" }, citations: []
    }
  };
  return {
    subscriber,
    runAgent: vi.fn(async () => ({ newMessages: [] })),
    agent: {
      threadId: "one",
      pendingInterrupts: [proposal],
      subscribe(handler: AgentSubscriber) {
        subscriber.current = handler;
        return { unsubscribe: () => { subscriber.current = {}; } };
      }
    }
  };
});

vi.mock("@copilotkit/react-core/v2", () => ({
  useCopilotKit: () => ({ copilotkit: { runAgent: session.runAgent } }),
  useCopilotChatConfiguration: () => ({ isModalOpen: true }),
  useAgent: () => ({ agent: session.agent })
}));

function view(threadId: string, permissions: string[]) {
  return <XiaozeApprovalCard threadId={threadId} permissions={permissions}>
    {review => review ?? <span>可以发送</span>}
  </XiaozeApprovalCard>;
}

it("uses the active interrupt, preserves failed decisions and drops stale thread completions", async () => {
  const { rerender } = render(view("one", ["parameter:edit"]));
  const done = session.subscriber.current.onRunFinalized!;
  const first = { input: { threadId: "one" } } as Parameters<typeof done>[0];
  await act(async () => {
    await done(first);
    await import("./XiaozeApprovalCardContent");
  });
  const target = await screen.findByLabelText("目标值");
  fireEvent.change(target, { target: { value: "<300>" } });
  const approve = screen.getByRole("button", { name: "批准" });
  fireEvent.click(approve);
  expect(await screen.findByRole("alert")).toHaveTextContent("未确认提交结果");
  expect(session.runAgent).toHaveBeenCalledWith(expect.objectContaining({
    forwardedProps: { command: {
      resume: { decision: "approve", editedArgs: expect.objectContaining({ targetValue: "<300>" }) },
      interruptEvent: session.agent.pendingInterrupts[0].metadata
    } }
  }));
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByText("可以发送")).not.toBeInTheDocument();
  fireEvent.click(await screen.findByText("继续审阅小泽的提案"));
  expect(screen.getByLabelText("目标值")).toHaveValue("<300>");
  rerender(view("one", []));
  expect(screen.getByRole("button", { name: "批准" })).toBeDisabled();
  session.agent.threadId = "two";
  rerender(view("two", ["parameter:edit"]));
  act(() => {
    void done(first);
    void session.subscriber.current.onRunFinalized?.(first);
  });
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByText("可以发送")).toBeInTheDocument();
  expect(session.runAgent).toHaveBeenCalledTimes(1);
});
