import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApiClient } from "@/infrastructure/http/apiClient";
import { WorkbenchDtsProgress } from "./WorkbenchDtsProgress";

describe("WorkbenchDtsProgress", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("delays and scopes stage polling, suspends hidden reads, and aborts on completion", async () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ item: { stage: "merge", elapsedMs: 45600, stageElapsedMs: 43000 } }))
      .mockResolvedValueOnce(Response.json({ item: { stage: "nodes", completed: 500, total: 2000, elapsedMs: 47600, stageElapsedMs: 500 } }))
      .mockImplementation(() => new Promise(() => {}));
    const client = createApiClient({ baseUrl: "", organizationId: "org", fetchImpl });
    const { unmount } = render(<WorkbenchDtsProgress client={client} projectId="p/1" configSetId="s/1"
      progressId="attempt" label="提交配置修订" />);
    expect(fetchImpl).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1200));
    expect(fetchImpl).toHaveBeenCalledWith(
      "/api/v1/projects/p%2F1/config-sets/s%2F1/member-addition/progress?progressId=attempt&organizationId=org",
      expect.objectContaining({ method: "GET" }));
    expect(screen.getByRole("status")).toHaveTextContent("合并设备树");
    expect(screen.getByRole("timer")).toHaveTextContent("已用 45 秒");
    hidden.mockReturnValue(true);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue(false);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(screen.getByRole("status")).toHaveTextContent("建立节点索引");
    expect(screen.getByRole("timer")).toHaveTextContent("500 / 2000");
    await act(() => vi.advanceTimersByTimeAsync(6000));
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    const signal = fetchImpl.mock.calls[2][1]?.signal;
    expect(signal?.aborted).toBe(false);
    unmount();
    expect(signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the operation visible when status reads fail without retrying a write", async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new Error("offline"));
    const client = createApiClient({ baseUrl: "", fetchImpl });
    render(<WorkbenchDtsProgress client={client} projectId="p" configSetId="s" progressId="id" label="预览平台关联" />);
    await act(() => vi.advanceTimersByTimeAsync(4000));
    expect(screen.getByRole("status")).toHaveTextContent("预览平台关联");
    expect(screen.getByRole("timer")).toHaveTextContent("已用 4 秒");
    expect(fetchImpl.mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "GET"]);
  });
});
