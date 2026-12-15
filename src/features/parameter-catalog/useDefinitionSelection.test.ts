import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { activeDefinition } from "@/application/parameter-catalog/fixtures";
import { createMockParameterCatalogRepository } from "@/application/parameter-catalog/mockAdapter";
import { mergeSelection, useDefinitionSelection } from "./useDefinitionSelection";

it("merges two ten-thousand-definition selections in linear ID reads and replaces stale records", () => {
  let reads = 0;
  const items = (offset: number) => Array.from({ length: 10_000 }, (_, index) => ({
    ...activeDefinition,
    get id() { reads += 1; return "definition-" + (index + offset); }
  }));
  const previous = items(0);
  const incoming = items(5_000);
  const merged = mergeSelection(previous, incoming);
  expect(merged).toHaveLength(15_000);
  expect(merged[4_999]).toBe(previous[4_999]);
  expect(merged[5_000]).toBe(incoming[0]);
  expect(reads).toBeLessThanOrEqual(2 * (previous.length + incoming.length));
});

it.each(["scope", "subject", "clear"] as const)("stops a late selection at the page boundary after %s changes", async change => {
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const repository = createMockParameterCatalogRepository();
  const read = vi.spyOn(repository, "listSubjectDefinitions").mockImplementation(async (_, query) => {
    await gate;
    return { items: [activeDefinition], totalCount: 2, hasMore: !query?.cursor, nextCursor: query?.cursor ? null : "next", catalogReleaseId: "release" };
  });
  const initialProps = { scope: {}, subjectId: "alpha" };
  const { result, rerender } = renderHook(({ scope, subjectId }) =>
    useDefinitionSelection(repository, scope, subjectId, "release"), { initialProps });
  let pending!: Promise<void>;
  act(() => {
    pending = result.current.selectAll();
    void result.current.selectAll();
  });
  expect(read).toHaveBeenCalledTimes(1);
  expect(result.current.pending).toBe(true);
  if (change === "clear") act(() => result.current.clear());
  else rerender(change === "subject" ? { ...initialProps, subjectId: "beta" } : { ...initialProps, scope: {} });
  await act(async () => { resume(); await pending; });
  expect(read).toHaveBeenCalledTimes(1);
  expect(result.current.items).toEqual([]);
  expect(result.current.pending).toBe(false);
});
