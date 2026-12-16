import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { upsertSessionDraftBucket } from "./sessionDraftStorage";
import { useStructuredEditSession } from "./useStructuredEditSession";

const scope = {
  userId: "u", organizationId: "org", projectId: "p", configSetId: "config", fileId: "board", baseVersionId: "v1"
};

function draftStorage() {
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); }
  };
  upsertSessionDraftBucket({
    scope, drafts: { "board::node::model": { rawText: '"New"', normalizedValue: "New", valid: true } },
    selectedKeys: [], reason: "edit", updatedAt: "2026-10-19T00:00:00.000Z"
  }, storage);
  return storage;
}

it("keeps recovery callbacks scoped to the active storage without replacing a session for callback changes", async () => {
  const storage = draftStorage(), first = vi.fn(), updated = vi.fn(), next = vi.fn();
  const { result, rerender, unmount } = renderHook(useStructuredEditSession, {
    initialProps: { storage, onDraftsRecovered: first }
  });
  const original = result.current.session;
  rerender({ storage, onDraftsRecovered: updated });
  expect(result.current.session).toBe(original);
  await act(() => original.hydrate(scope));
  expect(first).not.toHaveBeenCalled();
  expect(updated).toHaveBeenCalledOnce();

  rerender({ storage: draftStorage(), onDraftsRecovered: next });
  const replacement = result.current.session;
  expect(replacement).not.toBe(original);
  await act(() => original.hydrate(scope));
  expect(updated).toHaveBeenCalledOnce();
  expect(next).not.toHaveBeenCalled();
  await act(() => replacement.hydrate(scope));
  expect(next).toHaveBeenCalledOnce();
  unmount();
  await replacement.hydrate(scope);
  expect(next).toHaveBeenCalledOnce();
});
