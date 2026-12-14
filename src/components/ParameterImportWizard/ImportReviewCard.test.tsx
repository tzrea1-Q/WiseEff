import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { selectControlOption } from "@/test/selectControlOption";
import { StepRowReview } from "./steps/StepRowReview";
import { ImportReviewCard } from "./ImportReviewCard";
import { ModalDialog } from "@/components/common/ModalDialog";
import type { ReviewedImportRow } from "@/application/parameters/import/types";
import type { ParameterRecord, Project } from "@/domain/prototype/types";
import type { PowerManagementParameterTemplate } from "@/powerManagementConfig";

const projects: Project[] = [{ id: "aurora", name: "Aurora", code: "AUR" }];
const moduleNames = ["Charging Policy"];
const libraryParameters: PowerManagementParameterTemplate[] = [];

const existingParameter: ParameterRecord = {
  id: "aurora-fast-charge-current",
  name: "fast_charge_current_limit_ma",
  description: "快充限流",
  explanation: "限制快充电流上限",
  configFormat: "",
  module: "Charging Policy",
  projectId: "aurora",
  currentValue: "3000",
  recommendedValue: "3200",
  range: "2500 - 4000",
  unit: "mA",
  risk: "Medium",
  valueKind: "scalar",
  updatedAt: "2026-01-01",
  updatedAtTs: "2026-01-01T00:00:00Z",
  history: []
};

function buildRow(overrides: Partial<ReviewedImportRow> = {}): ReviewedImportRow {
  return {
    name: "fast_charge_current_limit_ma",
    module: "Charging Policy",
    currentValue: "3200",
    recommendedValue: "3400",
    range: "2500 - 4500",
    unit: "mA",
    risk: "High",
    sourceFormat: "spreadsheet",
    rowId: "import-row-1",
    matchKey: "fast_charge_current_limit_ma::Charging Policy",
    status: "pending",
    ...overrides
  };
}

function renderCard(overrides: Partial<Parameters<typeof ImportReviewCard>[0]> = {}) {
  const onApprove = vi.fn();
  const onSkip = vi.fn();
  const onUpdate = vi.fn();
  const onConfirmNew = vi.fn();
  const utils = render(
    <ImportReviewCard
      row={buildRow()}
      projects={projects}
      moduleNames={moduleNames}
      libraryParameters={libraryParameters}
      onApprove={onApprove}
      onSkip={onSkip}
      onUpdate={onUpdate}
      onConfirmNew={onConfirmNew}
      {...overrides}
    />,
    { wrapper: ({ children }) => <ModalDialog open className="confirm-dialog" onDismiss={() => undefined}>
      {({ titleId }) => <><h2 id={titleId}>项目值批量导入</h2>{children}</>}
    </ModalDialog> }
  );
  return { ...utils, onApprove, onSkip, onUpdate, onConfirmNew };
}

describe("ImportReviewCard", () => {
  it("keeps unsaved edits when paging and finds unresolved rows outside the current page", () => {
    const onUpdate = vi.fn();
    const reviewedRows = Array.from({ length: 51 }, (_, index) => buildRow({
      name: `param-${index}`, rowId: `row-${index}`, status: index === 0 ? "conflict" : "approved"
    }));
    render(<StepRowReview reviewedRows={reviewedRows} projects={projects} moduleNames={moduleNames}
      libraryParameters={libraryParameters} onApproveRow={vi.fn()} onSkipRow={vi.fn()}
      onUpdateRow={onUpdate} onConfirmNewRow={vi.fn()} onBack={vi.fn()} onNext={vi.fn()} />);
    expect(screen.queryByText("param-50")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    fireEvent.change(screen.getByLabelText("编辑参数名"), { target: { value: "new-name" } });
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    expect(screen.getByText("param-50")).toBeVisible();
    expect(screen.queryByLabelText("编辑参数名")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "下一步" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "定位首个待核对项" }));
    expect(screen.getByRole("region", { name: "导入行 param-0" })).toHaveFocus();
    expect(screen.getByLabelText("编辑参数名")).toHaveValue("new-name");
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(onUpdate).toHaveBeenCalledWith("row-0", expect.objectContaining({ name: "new-name" }));
  });

  it("exposes the complete multiline import comparison as keyboard-scrollable values", () => {
    const currentValue = `first line ${"x".repeat(300)}\nlast line`;
    renderCard({ row: buildRow({ currentValue, existingParameter: { ...existingParameter, currentValue: "old first\nold last" } }) });
    expect(screen.getByLabelText("当前值：库中值").textContent).toBe("old first\nold last");
    const imported = screen.getByLabelText("当前值：导入值");
    expect(imported.textContent).toBe(currentValue);
    expect(imported).toHaveAttribute("tabindex", "0");
  });

  it("preserves multiline current and recommended values through editing and saving", () => {
    const currentValue = "first current line\nsecond current line";
    const recommendedValue = "first recommended line\nsecond recommended line";
    const { onUpdate } = renderCard({ row: buildRow({ currentValue, recommendedValue, existingParameter }) });
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    expect(screen.getByRole("textbox", { name: "编辑当前值" })).toHaveValue(currentValue);
    expect(screen.getByRole("textbox", { name: "编辑推荐值" })).toHaveValue(recommendedValue);
    fireEvent.change(screen.getByRole("textbox", { name: "编辑当前值" }), { target: { value: `${currentValue}\nthird current line` } });
    fireEvent.change(screen.getByRole("textbox", { name: "编辑推荐值" }), { target: { value: `${recommendedValue}\nthird recommended line` } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(onUpdate).toHaveBeenCalledWith("import-row-1", expect.objectContaining({
      currentValue: `${currentValue}\nthird current line`, recommendedValue: `${recommendedValue}\nthird recommended line`
    }));
  });

  it("shows a diff table comparing imported values against the existing parameter", () => {
    renderCard({ row: buildRow({ existingParameter }) });

    const table = screen.getByRole("table", { name: "字段差异" });
    const rows = within(table).getAllByRole("row");
    const currentValueRow = rows.find((row) => within(row).queryByText("当前值"));
    expect(currentValueRow).toBeDefined();
    expect(within(currentValueRow!).getByText("3000")).toBeInTheDocument();
    expect(within(currentValueRow!).getByText("3200")).toBeInTheDocument();
  });

  it("approves a pending row matched to an existing parameter", () => {
    const { onApprove } = renderCard({ row: buildRow({ existingParameter }) });

    fireEvent.click(screen.getByRole("button", { name: "通过" }));

    expect(onApprove).toHaveBeenCalledWith("import-row-1");
  });

  it("skips a row after entering a reason", () => {
    const { onSkip } = renderCard({ row: buildRow({ existingParameter }) });

    fireEvent.click(screen.getByRole("button", { name: "跳过" }));
    fireEvent.change(screen.getByLabelText("跳过原因"), { target: { value: "本次不导入该项" } });
    fireEvent.click(screen.getByRole("button", { name: "确认跳过" }));

    expect(onSkip).toHaveBeenCalledWith("import-row-1", "本次不导入该项");
  });

  it("shows unmatched rows as visible and ineligible instead of create-new", () => {
    renderCard({ row: buildRow({ name: "brand_new_param", status: "unmatched", existingParameter: undefined }) });

    expect(screen.getByText("不会应用")).toBeInTheDocument();
    expect(screen.getByText(/未匹配到当前 Catalog 绑定/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "跳过" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "预填并创建" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "通过" })).not.toBeInTheDocument();
  });

  it("does not confirm new-parameter creation from an unmatched row", () => {
    const { onConfirmNew } = renderCard({
      row: buildRow({ name: "brand_new_param", status: "unmatched", recommendedValue: "42", existingParameter: undefined })
    });

    expect(screen.queryByRole("dialog", { name: "预填并创建" })).not.toBeInTheDocument();
    expect(onConfirmNew).not.toHaveBeenCalled();
  });

  it("requires a module before it can be confirmed for needs-module rows", async () => {
    const { onUpdate } = renderCard({ row: buildRow({ module: "", status: "needs-module", existingParameter: undefined }) });

    expect(screen.getByRole("button", { name: "确认模块" })).toBeDisabled();

    await selectControlOption(screen.getByLabelText("补全模块"), "Charging Policy");
    fireEvent.click(screen.getByRole("button", { name: "确认模块" }));

    expect(onUpdate).toHaveBeenCalledWith("import-row-1", { module: "Charging Policy" });
  });

  it("only allows edit or skip for conflicting rows", () => {
    renderCard({ row: buildRow({ status: "conflict", existingParameter: undefined }) });

    expect(screen.queryByRole("button", { name: "通过" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "编辑" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "跳过" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    expect(screen.getByLabelText("编辑参数名")).toBeInTheDocument();
  });
});
