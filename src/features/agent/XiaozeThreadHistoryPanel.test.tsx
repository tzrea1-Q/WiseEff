import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { XiaozeThreadHistoryPanel } from "./XiaozeThreadHistoryPanel";
import { resetXiaozeThreadStoreForTests, XiaozeThreadProvider } from "./XiaozeThreadContext";
import type { XiaozeThreadRecord } from "./xiaozeThreadTypes";

function renderPanel(options?: {
  threads?: XiaozeThreadRecord[];
  activeThreadId?: string;
  onDeleteThread?: (threadId: string) => void;
}) {
  const thread: XiaozeThreadRecord = {
    id: "thread-1",
    title: "charge 参数",
    preview: "相关参数有…",
    createdAt: "2026-06-24T08:00:00.000Z",
    updatedAt: "2026-06-24T08:05:00.000Z",
    messages: [{ id: "m1", role: "user", content: "charge 参数有哪些？" }]
  };

  resetXiaozeThreadStoreForTests({
    activeThreadId: options?.activeThreadId ?? "thread-1",
    threads: options?.threads ?? [thread]
  });

  const onDeleteThread = options?.onDeleteThread ?? vi.fn();
  const onSelectThread = vi.fn();

  render(
    <XiaozeThreadProvider>
      <XiaozeThreadHistoryPanel
        activeThreadId={options?.activeThreadId ?? "thread-1"}
        onSelectThread={onSelectThread}
        onDeleteThread={onDeleteThread}
      />
    </XiaozeThreadProvider>
  );

  return { onDeleteThread, thread, onSelectThread };
}

describe("XiaozeThreadHistoryPanel", () => {
  it("renders delete control for each historical thread", () => {
    renderPanel();
    expect(screen.getByTestId("xiaoze-thread-delete-thread-1")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "删除对话：charge 参数" })).toBeInTheDocument();
  });

  it("invokes delete handler without selecting the thread", async () => {
    const user = userEvent.setup();
    const onDeleteThread = vi.fn();
    const { onSelectThread } = renderPanel({ onDeleteThread });

    await user.click(screen.getByTestId("xiaoze-thread-delete-thread-1"));
    expect(onDeleteThread).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "取消" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.getByTestId("xiaoze-thread-delete-thread-1")).toHaveFocus();
    expect(onDeleteThread).not.toHaveBeenCalled();
    await user.click(screen.getByTestId("xiaoze-thread-delete-thread-1"));
    await user.click(screen.getByRole("button", { name: "确认删除" }));
    expect(onDeleteThread).toHaveBeenCalledWith("thread-1");
    expect(onSelectThread).not.toHaveBeenCalled();
  });

  it("keeps a failed archive available for explicit retry", async () => {
    const onDeleteThread = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(undefined);
    renderPanel({ onDeleteThread });
    await userEvent.click(screen.getByTestId("xiaoze-thread-delete-thread-1"));
    await userEvent.click(screen.getByRole("button", { name: "确认删除" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("删除失败");
    await userEvent.click(screen.getByRole("button", { name: "确认删除" }));
    expect(onDeleteThread).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
