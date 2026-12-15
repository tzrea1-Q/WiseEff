import { StrictMode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useSharedDtsiRead } from "./sharedDtsiRead";

it("coalesces overlapping reads only within the same view and drops late replies", async () => {
  let release!: (value: string) => void;
  const first = vi.fn(() => new Promise<string>(resolve => { release = resolve; }));
  const second = vi.fn(async () => "current");
  const view = renderHook((read: () => Promise<string>) => useSharedDtsiRead(read), {
    initialProps: first, wrapper: StrictMode
  });
  expect(first).toHaveBeenCalledOnce();
  view.rerender(second);
  await waitFor(() => expect(view.result.current.result).toEqual({ ok: true, value: "current" }));
  await act(async () => release("former user"));
  expect(view.result.current.result).toEqual({ ok: true, value: "current" });
  view.rerender(first);
  expect(view.result.current.result).toBeNull();
  expect(first).toHaveBeenCalledTimes(2);
  view.unmount();
  await act(async () => release("after unmount"));
});

it("starts a fresh read on retry, including after a failed response", async () => {
  const failure = new Error("failed");
  const read = vi.fn(async () => "success").mockRejectedValueOnce(failure);
  const { result } = renderHook(() => useSharedDtsiRead(read), { wrapper: StrictMode });
  await waitFor(() => expect(result.current.result).toEqual({ ok: false, cause: failure }));
  act(() => result.current.retry());
  expect(result.current.result).toBeNull();
  await waitFor(() => expect(result.current.result).toEqual({ ok: true, value: "success" }));
  expect(read).toHaveBeenCalledTimes(2);
});
