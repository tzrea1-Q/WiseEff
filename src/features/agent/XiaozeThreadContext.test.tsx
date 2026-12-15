import { deferred } from "@/test/deferred";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { XiaozeThreadController } from "./XiaozeThreadController";
import { XiaozeThreadProvider, useXiaozeThreads } from "./XiaozeThreadContext";

const api = vi.hoisted(() => ({
  list: vi.fn(),
  archive: vi.fn(),
  detail: vi.fn(),
  agent: {
    isRunning: false,
    threadId: "a",
    messages: [] as unknown[],
    setMessages: vi.fn((next: unknown[]) => { api.agent.messages = next; })
  }
}));

vi.mock("@/infrastructure/http/runtimeMode", () => ({ wiseEffRuntimeMode: "api" }));
vi.mock("@/infrastructure/http/defaultApiClient", () => ({ createDefaultApiClient: () => ({}) }));
vi.mock("@/infrastructure/http/xiaozeThreadsClient", () => ({
  listXiaozeThreads: api.list, archiveXiaozeThread: api.archive, getXiaozeThread: api.detail
}));
vi.mock("@copilotkit/react-core/v2", () => ({
  UseAgentUpdate: { OnMessagesChanged: "messages", OnRunStatusChanged: "status" },
  useAgent: () => ({ agent: api.agent })
}));
vi.mock("./xiaozeHttpAgent", () => ({ clearXiaozeAgentPendingTurn: vi.fn() }));

const items = ["a", "b"].map(id => ({ id, title: id, preview: id, messageCount: 1 }));
const messages = (id: string) => [{ id, role: "user", content: id }];
function wrapper({ children }: { children: ReactNode }) {
  return <XiaozeThreadProvider scopeKey="test"><XiaozeThreadController />{children}</XiaozeThreadProvider>;
}

describe("Xiaoze API thread isolation", () => {
  beforeEach(() => {
    sessionStorage.setItem("wiseeff.xiaoze.active-thread:test", "a");
    api.agent.threadId = "a";
    api.agent.messages = [];
    api.agent.isRunning = false;
    api.agent.setMessages.mockClear();
    api.list.mockReset().mockResolvedValue(items);
    api.detail.mockReset().mockImplementation(async (id: string) => ({ messages: messages(id) }));
    api.archive.mockReset();
  });

  it("ignores late details after a second switch and avoids persisting the previous messages", async () => {
    const late = deferred<{ messages: unknown[] }>();
    api.detail.mockReturnValueOnce(late.promise);
    const { result } = renderHook(useXiaozeThreads, { wrapper });
    await waitFor(() => expect(api.detail).toHaveBeenCalledTimes(1));
    act(() => result.current.selectThread("b", []));
    await waitFor(() => expect(api.agent.messages).toEqual(messages("b")));
    await act(async () => late.resolve({ messages: messages("a") }));
    expect(api.agent.messages).toEqual(messages("b"));
    expect(result.current.threads.map(thread => thread.id)).toEqual(["a", "b"]);
    expect(api.list).toHaveBeenCalledTimes(1);
  });

  it("preserves a newer selection and its open history after an archive and failed refresh", async () => {
    const removal = deferred<void>();
    api.archive.mockReturnValueOnce(removal.promise);
    const { result } = renderHook(useXiaozeThreads, { wrapper });
    await waitFor(() => expect(api.agent.messages).toEqual(messages("a")));
    act(() => {
      void result.current.deleteThread("a", []);
      void result.current.deleteThread("a", []);
      result.current.selectThread("b", []);
      result.current.setHistoryOpen(true);
    });
    await waitFor(() => expect(api.agent.messages).toEqual(messages("b")));
    expect(api.archive).toHaveBeenCalledTimes(1);
    api.list.mockRejectedValueOnce(new Error("offline"));
    await act(async () => removal.resolve());
    expect(result.current.historyError).toBe(true);
    expect(result.current.activeThreadId).toBe("b");
    expect(result.current.threads.map(thread => thread.id)).toEqual(["b"]);
    expect(result.current.historyOpen).toBe(true);
    api.list.mockResolvedValueOnce(items.slice(1));
    await act(async () => result.current.refreshThreads());
    expect(result.current.historyError).toBe(false);
    expect(api.agent.messages).toEqual(messages("b"));
  });

  it("refreshes history after streaming settles instead of requesting each token", async () => {
    const { rerender } = renderHook(useXiaozeThreads, { wrapper });
    await waitFor(() => expect(api.agent.messages).toEqual(messages("a")));
    api.agent.isRunning = true;
    for (const token of ["one", "two", "three"]) {
      api.agent.messages = messages(token);
      rerender();
    }
    expect(api.list).toHaveBeenCalledTimes(1);
    api.agent.isRunning = false;
    rerender();
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    expect(api.agent.messages).toEqual(messages("three"));
  });
});
