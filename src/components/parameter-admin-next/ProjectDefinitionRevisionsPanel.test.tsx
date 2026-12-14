import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import type { ProjectRevisionCandidate } from "@/infrastructure/http/projectRevisionAdoptionClient";
import { ProjectDefinitionRevisionsPanel } from "./ProjectDefinitionRevisionsPanel";

const candidate: ProjectRevisionCandidate = {
  definitionId: "d1", bindingId: "b1", propertyKey: "iin_max", subjectName: "charger",
  nodePath: "/charger", currentValue: "<4500>", currentValueId: "v1", sourcePinId: "p1",
  fromRevisionId: "r1", toRevisionId: "r2", fromRevisionNumber: 1, toRevisionNumber: 2,
  changedFields: ["unit"], changes: [{ field: "unit", before: "mA", after: "A" }],
  unitBefore: "mA", unitAfter: "A", blockReason: null
};
const blocked = { ...candidate, bindingId: "b2", nodePath: "/aux", blockReason: "当前值超过新定义的上限。" };
const page = (items: ProjectRevisionCandidate[], nextCursor: string | null = null) => ({
  items, catalogReleaseId: "release-2", nextCursor
});
const setup = (preview = vi.fn().mockResolvedValue(page([candidate, blocked])), apply = vi.fn()) => {
  render(<ProjectDefinitionRevisionsPanel projectId="cmm" projectName="CMM" client={{ preview, apply }} onBack={vi.fn()} />);
  return { preview, apply };
};

describe("project definition adoption", () => {
  it("supports partial page selection and keyboard toggles without selecting blocked rows", async () => {
    const user = userEvent.setup();
    setup(vi.fn().mockResolvedValue(page([candidate, { ...candidate, bindingId: "b3", nodePath: "/secondary" }, blocked])));
    const first = await screen.findByRole("checkbox", { name: "选择 iin_max /charger" });
    const all = screen.getByRole("checkbox", { name: "选择本页可采用项" });
    first.focus();
    await user.keyboard("[Space]");
    expect(all).toBePartiallyChecked();
    all.focus();
    await user.keyboard("[Space]");
    expect(all).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "选择 iin_max /aux" })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "采用所选修订（2）" })).toHaveAttribute("data-primary-action", "true");
    await user.keyboard("[Space]");
    expect(first).not.toBeChecked();
    expect(screen.getByRole("button", { name: "采用所选修订" })).toBeDisabled();
  });

  it("shows both sides, blocks incompatible values and confirms the exact selection and unit change", async () => {
    const user = userEvent.setup();
    const changed = { ...candidate, changedFields: [...candidate.changedFields, "supportsDtsHotReload"],
      changes: [...candidate.changes, { field: "supportsDtsHotReload", before: null, after: "true" }] };
    const preview = vi.fn().mockResolvedValueOnce(page([changed, blocked])).mockResolvedValue(page([blocked]));
    const apply = vi.fn().mockResolvedValue({ adopted: 1, replayed: false });
    setup(preview, apply);
    const table = await screen.findByRole("table", { name: "待人工采用的项目参数" });
    expect(within(table).getByText(blocked.blockReason)).toBeVisible();
    expect(within(table).getByRole("checkbox", { name: "选择 iin_max /aux" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "采用所选修订" })).toBeDisabled();
    await user.click(within(table).getByText("单位、支持 DTS 热重载", { selector: "summary" }));
    expect(within(table).getAllByText(/原：mA/)[0]).toBeVisible();
    expect(within(table).getByText(/原：否新：是/)).toBeVisible();
    await user.click(within(table).getByRole("checkbox", { name: "选择本页可采用项" }));
    await user.click(screen.getByRole("button", { name: /采用所选修订/ }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "确认采用" })).toBeDisabled();
    await user.click(within(dialog).getByRole("checkbox"));
    await user.click(within(dialog).getByRole("button", { name: "确认采用" }));
    expect(apply).toHaveBeenCalledWith("cmm", { catalogReleaseId: "release-2", targets: [{
      definitionId: "d1", bindingId: "b1", fromRevisionId: "r1", toRevisionId: "r2", currentValueId: "v1", sourcePinId: "p1"
    }] });
    expect(await screen.findByText("已采用 1 项定义修订。")).toBeVisible();
    expect(await screen.findByRole("checkbox", { name: "选择 iin_max /aux" })).toBeDisabled();
  });

  it("reloads a stale preview and requires a new selection", async () => {
    const user = userEvent.setup();
    const row = { ...candidate, unitBefore: "mA", unitAfter: "mA", changedFields: ["valueSchema"],
      changes: [{ field: "valueSchema", before: "0…10", after: "0…20" }] };
    const preview = vi.fn().mockResolvedValueOnce(page([row])).mockResolvedValue(page([{ ...row, currentValueId: "v3" }]));
    const apply = vi.fn().mockRejectedValue(new WiseEffApiError("CONFLICT", "预览已失效。", {}, "request", 409));
    setup(preview, apply);
    await user.click(await screen.findByRole("checkbox", { name: "选择本页可采用项" }));
    await user.click(screen.getByRole("button", { name: /采用所选修订/ }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "确认采用" }));
    expect(await screen.findByText(/请核对最新预览并重新勾选/)).toBeVisible();
    expect(screen.getByRole("checkbox", { name: "选择 iin_max /charger" })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "采用所选修订" })).toBeDisabled();
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("clears selections from earlier pages when the catalog release changes", async () => {
    const user = userEvent.setup();
    const preview = vi.fn().mockResolvedValueOnce(page([candidate], "b1"))
      .mockResolvedValueOnce({ ...page([blocked]), catalogReleaseId: "release-3" });
    const { apply } = setup(preview);
    await user.click(await screen.findByRole("checkbox", { name: "选择 iin_max /charger" }));
    await user.click(screen.getByRole("button", { name: "下一页" }));
    expect(await screen.findByText("目录版本已变化，请按最新差异重新勾选。")).toBeVisible();
    expect(screen.getByRole("button", { name: "采用所选修订" })).toBeDisabled();
    expect(apply).not.toHaveBeenCalled();
  });

  it("keeps a selection across cursor pages and lets a new search start a fresh selection", async () => {
    const user = userEvent.setup();
    const preview = vi.fn().mockResolvedValueOnce(page([candidate], "b1"))
      .mockResolvedValueOnce(page([blocked])).mockResolvedValueOnce(page([]));
    setup(preview);
    await user.click(await screen.findByRole("checkbox", { name: "选择 iin_max /charger" }));
    await user.click(screen.getByRole("button", { name: "下一页" }));
    expect(await screen.findByText(blocked.blockReason)).toBeVisible();
    expect(screen.getByRole("button", { name: "采用所选修订（1）" })).toBeEnabled();
    expect(preview).toHaveBeenNthCalledWith(2, "cmm", "", "b1", expect.any(AbortSignal));
    await user.type(screen.getByRole("searchbox", { name: "搜索待采用参数" }), "other");
    await user.click(screen.getByRole("button", { name: "查询" }));
    expect(await screen.findByText("当前查询没有匹配的参数。")).toBeVisible();
    expect(screen.getByRole("button", { name: "采用所选修订" })).toBeDisabled();
  });
});
