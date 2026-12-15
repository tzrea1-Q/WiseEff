import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { SpecRelatedKnowledgeSection } from "./ParameterSpecDetail";

afterEach(cleanup);

it("keeps knowledge references readable without entry or linking controls when no actions are supplied", async () => {
  const load = vi.fn(async () => [{ entryId: "knowledge-1", title: "调试参考", excerpt: "已发布的调试经验摘要。", updatedAt: "2026-10-23T00:00:00Z" }]);
  const view = render(<SpecRelatedKnowledgeSection specId="definition-1" source={{ load }} allowLink />);
  const section = within(screen.getByTestId("spec-related-knowledge"));
  expect(await section.findByText("调试参考")).toBeVisible();
  expect(section.getByText("已发布的调试经验摘要。")).toBeVisible();
  expect(section.queryByRole("button")).not.toBeInTheDocument();
  expect(section.queryByRole("link")).not.toBeInTheDocument();
  expect(load).toHaveBeenCalledWith("definition-1");

  const onOpenEntry = vi.fn();
  view.rerender(<SpecRelatedKnowledgeSection specId="definition-1" source={{ load, onOpenEntry }} />);
  fireEvent.click(await section.findByRole("button", { name: /调试参考/ }));
  expect(onOpenEntry).toHaveBeenCalledWith("knowledge-1");
});

it("clears stale search hits on failure, retries in place and restores keyboard focus", async () => {
  const user = userEvent.setup();
  const search = vi.fn().mockResolvedValueOnce([{ entryId: "old", title: "旧条目" }])
    .mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([{ entryId: "new", title: "新条目" }]);
  const add = vi.fn();
  render(<SpecRelatedKnowledgeSection specId="d1" source={{ load: async () => [], link: { search, add } }} allowLink />);
  const trigger = screen.getByRole("button", { name: "关联已有知识" });
  await user.click(trigger);
  await screen.findByRole("button", { name: "旧条目" });
  const field = screen.getByRole("searchbox", { name: "搜索已有知识" });
  expect(field).toHaveFocus();
  await user.type(field, "新{Enter}");
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(screen.queryByText("旧条目")).not.toBeInTheDocument();
  expect(field).toHaveValue("新");
  await user.click(screen.getByRole("button", { name: "搜索" }));
  expect(await screen.findByRole("button", { name: "新条目" })).toBeVisible();
  expect(field).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(trigger).toHaveFocus();
  expect(add).not.toHaveBeenCalled();
});

it("isolates an in-flight link from the next definition and drops access immediately", async () => {
  let release!: () => void;
  const add = vi.fn(() => new Promise<void>(resolve => { release = resolve; }));
  const source = { load: async () => [], link: { search: async () => [{ entryId: "k1", title: "已有条目" }], add } };
  const view = render(<SpecRelatedKnowledgeSection specId="d1" source={source} allowLink />);
  fireEvent.click(screen.getByRole("button", { name: "关联已有知识" }));
  const item = await screen.findByRole("button", { name: "已有条目" });
  fireEvent.click(item);
  fireEvent.click(item);
  expect(add).toHaveBeenCalledExactlyOnceWith("k1", "d1");
  expect(screen.getByRole("button", { name: "取消" })).toBeDisabled();
  view.rerender(<SpecRelatedKnowledgeSection specId="d2" source={source} allowLink />);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "关联已有知识" }));
  await screen.findByRole("button", { name: "已有条目" });
  await act(async () => release());
  expect(screen.getByRole("dialog")).toBeVisible();
  view.rerender(<SpecRelatedKnowledgeSection specId="d2" source={source} />);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "关联已有知识" })).not.toBeInTheDocument();
});
