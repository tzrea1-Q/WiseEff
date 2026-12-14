import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ParameterRecord } from "@/domain/parameters/types";
import { declarationsFor, readStylesheet } from "../test/cssAssertions";
import { ParameterDraftDialog, type ParameterDraftDialogItem } from "./ParameterDraftDialog";

const parameter: ParameterRecord = {
  id: "aurora-fast-charge-current",
  name: "fast_charge_current_limit_ma",
  description: "限制快充阶段的最大充电电流。",
  explanation: "Keeps charging within thermal limits.",
  configFormat: "charging.fast_charge_current_limit_ma=3200",
  module: "Charging Policy",
  projectId: "aurora",
  currentValue: "3850",
  recommendedValue: "3200",
  range: "2500 - 4500",
  unit: "mA",
  risk: "High",
  valueKind: "scalar",
  updatedAt: "今天 08:12",
  updatedAtTs: "2026-05-23T00:12:00.000Z",
  history: []
};

const draft: ParameterDraftDialogItem = {
  parameterId: parameter.id,
  targetValue: "3200",
  reason: "",
  parameter
};

const dtsValue = `fast-charge-profile-matrix =
  "0", "5000", "1500", "40", "entry",
  "1", "9000", "3000", "43", "balanced",
  "2", "11000", "4200", "46", "burst";`;

const dtsParameter: ParameterRecord = {
  ...parameter,
  id: "aurora-dts-fast-charge-profile-matrix",
  name: "dts_fast_charge_profile_matrix",
  description: "DTS string-list fast charge profile matrix.",
  explanation: "Uses a device-tree string-list property.",
  configFormat: `DTS: ${dtsValue}`,
  currentValue: dtsValue,
  recommendedValue: dtsValue,
  range: "0 - 1",
  unit: "profile",
  risk: "Low",
  valueKind: "complex"
};

const dtsDraft: ParameterDraftDialogItem = {
  parameterId: dtsParameter.id,
  targetValue: dtsValue.replace('"burst"', '"boost"'),
  reason: "同步 DTS 矩阵",
  parameter: dtsParameter
};

function renderDialog(overrides: Partial<React.ComponentProps<typeof ParameterDraftDialog>> = {}) {
  const props = {
    open: true,
    title: "修改草稿",
    description: "点击编辑会加入草稿，提交参数后才会进入上方的本轮已修改参数表。",
    drafts: [draft],
    focusedParameterId: draft.parameterId,
    canEdit: true,
    onClose: vi.fn(),
    onClearAll: vi.fn(),
    onRemoveItem: vi.fn(),
    onUpdateDraft: vi.fn(),
    onSubmit: vi.fn(),
    onViewSubmissions: vi.fn(),
    ...overrides
  };

  render(<ParameterDraftDialog {...props} />);
  return props;
}

afterEach(() => {
  cleanup();
});

describe("ParameterDraftDialog", () => {
  it("renders as a centered modal shell with draft controls", () => {
    const props = renderDialog();

    const dialog = screen.getByRole("dialog", { name: "修改草稿" });
    expect(dialog).toHaveClass("parameter-draft-dialog");
    expect(dialog.querySelector(".workbench-sheet")).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("heading", { name: "修改草稿" })).not.toBeInTheDocument();
    expect(within(dialog).getByText("本轮提交 1 项")).toBeInTheDocument();
    expect(within(dialog).getByDisplayValue("3200")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "查看我的提交" }));
    expect(props.onViewSubmissions).toHaveBeenCalledTimes(1);
  });

  it("renders simple and complex drafts with distinct card layouts", () => {
    renderDialog({
      drafts: [draft, dtsDraft],
      focusedParameterId: draft.parameterId
    });

    const dialog = screen.getByRole("dialog", { name: "修改草稿" });
    const simpleCard = within(dialog).getByText("fast_charge_current_limit_ma").closest(".parameter-draft-card");
    const complexCard = within(dialog).getByText("dts_fast_charge_profile_matrix").closest(".parameter-draft-card");

    expect(simpleCard).toHaveClass("parameter-draft-card--simple");
    expect(complexCard).toHaveClass("parameter-draft-card--complex");
    expect(dialog).toHaveClass("parameter-draft-dialog--wide");
    expect(within(complexCard as HTMLElement).getByText("变更 diff")).toBeInTheDocument();
    expect(within(complexCard as HTMLElement).getByText("目标配置")).toBeInTheDocument();
    expect(within(complexCard as HTMLElement).getByText("复杂配置")).toBeInTheDocument();
    expect(within(complexCard as HTMLElement).queryByText("当前配置")).not.toBeInTheDocument();
    expect(complexCard!.querySelector(".submission-preview-diff")).toBeInTheDocument();
    expect(within(complexCard as HTMLElement).getByLabelText("目标值 dts_fast_charge_profile_matrix")).toHaveAttribute("wrap", "off");
    expect(within(complexCard as HTMLElement).queryByText(/Agent 建议调整/)).not.toBeInTheDocument();
  });

  it("updates, removes, clears, and submits drafts through button-like controls", () => {
    const props = renderDialog({ drafts: [{ ...draft, reason: "Reduce thermal risk." }] });
    const dialog = screen.getByRole("dialog", { name: "修改草稿" });

    fireEvent.change(within(dialog).getByLabelText("目标值"), { target: { value: "99999" } });
    expect(props.onUpdateDraft).toHaveBeenCalledWith(parameter, { targetValue: "99999" });

    fireEvent.click(within(dialog).getByRole("button", { name: "移除本项" }));
    expect(props.onRemoveItem).toHaveBeenCalledWith(parameter.id);

    fireEvent.click(within(dialog).getByRole("button", { name: "全部清空" }));
    expect(props.onClearAll).toHaveBeenCalledTimes(1);

    fireEvent.click(within(dialog).getByRole("button", { name: "提交参数" }));
    expect(props.onSubmit).toHaveBeenCalledTimes(1);
  });

  it("requires a non-empty reason before submitting parameters", () => {
    const props = renderDialog({ drafts: [{ ...draft, reason: "   " }] });
    const dialog = screen.getByRole("dialog", { name: "修改草稿" });
    const submitButton = within(dialog).getByRole("button", { name: "提交参数" });

    expect(submitButton).toBeDisabled();
    fireEvent.click(submitButton);

    expect(props.onSubmit).not.toHaveBeenCalled();
  });

  it("connects out-of-range warnings to the target editor", () => {
    const invalidDraft = { ...draft, targetValue: "99999" };
    renderDialog({ drafts: [invalidDraft] });

    const dialog = screen.getByRole("dialog", { name: "修改草稿" });
    const targetEditor = within(dialog).getByLabelText("目标值");
    const warning = within(dialog).getByText("超出 2500 - 4500 mA");

    expect(targetEditor).toHaveAttribute("aria-invalid", "true");
    expect(targetEditor).toHaveAttribute("aria-describedby", warning.id);
  });

  it("keeps draft action buttons visually styled as buttons", () => {
    renderDialog();
    expect(screen.getByRole("button", { name: "提交参数" })).toHaveClass("we-ant-btn-primary");
    expect(screen.getByRole("button", { name: "提交参数" })).toHaveAttribute("data-primary-action", "true");
    expect(screen.getByRole("button", { name: "移除本项" })).toHaveAttribute("data-variant", "outline");
    expect(screen.getByRole("button", { name: "保存" })).toHaveAttribute("data-variant", "secondary");
    // Keep the shared button geometry checks for the remaining legacy actions.
    const styles = readStylesheet("src/styles.css");
    const baseButtonRule = declarationsFor(styles, ".button");
    const baseSubtleRule = declarationsFor(styles, ".button.subtle");
    const baseSubtleHoverRule = declarationsFor(styles, ".button.subtle:hover:not(:disabled)");
    const tokens = declarationsFor(styles, ":root");
    expect(baseButtonRule["min-height"]).toBe("var(--space-8)");
    expect(tokens["--space-8"]).toBe("32px");
    expect(baseButtonRule.padding).toBe("0 var(--space-3)");
    expect(tokens["--space-3"]).toBe("12px");
    expect(baseButtonRule["border-radius"]).toBe("var(--radius-md)");
    expect(baseSubtleRule.background).toBe("var(--surface)");
    expect(baseSubtleRule["border-color"]).toBe("var(--border)");
    expect(baseSubtleHoverRule.background).toBe("var(--surface-sunken)");
  });

  it("locks every draft mutation in read-only mode while retaining navigation", () => {
    const props = renderDialog({ drafts: [dtsDraft], canEdit: false, onSaveDraft: vi.fn() });
    for (const editor of screen.getAllByRole("textbox")) expect(editor).toBeDisabled();
    for (const name of ["移除本项", "全部清空", "保存草稿", "保存", "提交参数"]) {
      const action = screen.getByRole("button", { name });
      expect(action).toBeDisabled();
      fireEvent.click(action);
    }
    expect(props.onRemoveItem).not.toHaveBeenCalled();
    expect(props.onClearAll).not.toHaveBeenCalled();
    expect(props.onSaveDraft).not.toHaveBeenCalled();
    expect(props.onSubmit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "关闭草稿" }));
    expect(props.onClose).toHaveBeenCalledOnce();
  });

  it("clears the saved notice when a multiline draft is edited again", () => {
    const props = renderDialog({ drafts: [dtsDraft], focusedParameterId: dtsDraft.parameterId, onSaveDraft: vi.fn() });
    fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
    expect(screen.getByRole("status")).toHaveTextContent("草稿已保存");
    const target = screen.getByLabelText("目标值");
    expect(target).toHaveClass("we-ant-input");
    fireEvent.change(target, { target: { value: dtsValue } });
    expect(props.onUpdateDraft).toHaveBeenCalledWith(dtsParameter, { targetValue: dtsValue });
    expect(screen.queryByText("草稿已保存")).not.toBeInTheDocument();
  });

  it("does not render when closed", () => {
    renderDialog({ open: false });

    expect(screen.queryByRole("dialog", { name: "修改草稿" })).not.toBeInTheDocument();
  });

  it("renders save button in footer and save draft button in card with saved/unsaved badges", () => {
    const onSaveDraft = vi.fn();
    renderDialog({
      drafts: [draft],
      savedParameterIds: new Set<string>(),
      onSaveDraft
    });

    const dialog = screen.getByRole("dialog", { name: "修改草稿" });
    expect(within(dialog).getByRole("button", { name: "保存" })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "保存草稿" })).toBeInTheDocument();
    expect(within(dialog).getByText("未保存")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(onSaveDraft).toHaveBeenCalledTimes(1);
    expect(within(dialog).getByText("草稿已保存")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "保存草稿" }));
    expect(onSaveDraft).toHaveBeenCalledWith(draft.parameterId);
  });

  it("displays saved badge when parameter id is in savedParameterIds", () => {
    renderDialog({
      drafts: [draft],
      savedParameterIds: new Set([draft.parameterId]),
      onSaveDraft: vi.fn()
    });

    const dialog = screen.getByRole("dialog", { name: "修改草稿" });
    expect(within(dialog).getByText("已保存")).toBeInTheDocument();
    expect(within(dialog).queryByText("未保存")).not.toBeInTheDocument();
  });
});
