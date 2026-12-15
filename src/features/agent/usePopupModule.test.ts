import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { deferred } from "@/test/deferred";
import { usePopupModule } from "./usePopupModule";

describe("popup slot loading", () => {
  it("publishes the module on resolution and reuses the slot across streaming renders", async () => {
    const pending = deferred<{ label: string }>();
    const load = vi.fn(() => pending.promise);
    const slot = renderHook(() => usePopupModule(load));
    expect(slot.result.current).toBeUndefined();
    await act(async () => { pending.resolve({ label: "标题" }); });
    slot.rerender();
    expect(slot.result.current?.label).toBe("标题");
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("isolates a late completion and permits another attempt after a failed load", async () => {
    const first = deferred<{ label: string }>();
    const load = vi.fn(() => Promise.resolve({ label: "新会话" }))
      .mockReturnValueOnce(first.promise).mockRejectedValueOnce(new Error("加载失败"));
    renderHook(() => usePopupModule(load)).unmount();
    const failed = renderHook(() => usePopupModule(load));
    await act(async () => { first.resolve({ label: "旧会话" }); });
    expect(failed.result.current).toBeNull();
    failed.unmount();
    const current = renderHook(() => usePopupModule(load));
    await act(async () => { await Promise.resolve(); });
    expect(current.result.current?.label).toBe("新会话");
  });
});

it("retries the failed module without remounting its owner", async () => {
  const load = vi.fn(async () => ({ label: "小泽" })).mockRejectedValueOnce(new Error("加载失败"));
  const slot = renderHook((attempt: number) => usePopupModule(load, attempt), { initialProps: 0 });
  await act(async () => { await Promise.resolve(); });
  expect(slot.result.current).toBeNull();
  slot.rerender(0);
  expect(load).toHaveBeenCalledTimes(1);
  await act(async () => { slot.rerender(1); });
  expect(slot.result.current?.label).toBe("小泽");
  expect(load).toHaveBeenCalledTimes(2);
});
