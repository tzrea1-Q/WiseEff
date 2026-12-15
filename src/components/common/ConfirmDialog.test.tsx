import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmDialog } from "./ConfirmDialog";

afterEach(cleanup);

describe("ConfirmDialog", () => {
  it("keeps footer actions outside the scroll region when description content is very tall (TD-084)", () => {
    const tallDescription = (
      <div data-testid="tall-content">
        {Array.from({ length: 120 }, (_, index) => (
          <p key={index}>补偿性恢复参数行 {index + 1}</p>
        ))}
      </div>
    );

    render(
      <ConfirmDialog
        open
        title="确认部署"
        description={tallDescription}
        confirmLabel="确认部署"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    const dialog = screen.getByRole("dialog", { name: "确认部署" });
    const scrollRegion = dialog.querySelector(".confirm-dialog__scroll");
    const footer = dialog.querySelector(".dialog-actions");

    expect(scrollRegion).not.toBeNull();
    expect(footer).not.toBeNull();
    expect(scrollRegion).toContainElement(screen.getByTestId("tall-content"));
    expect(footer).toContainElement(screen.getByRole("button", { name: "确认部署" }));
    expect(footer).toContainElement(screen.getByRole("button", { name: "取消" }));
    expect(scrollRegion?.contains(footer ?? null)).toBe(false);
  });

  it("still confirms and cancels through the footer actions", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();

    render(
      <ConfirmDialog
        open
        title="删除草稿"
        description="此操作不可撤销。"
        confirmLabel="确认删除"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onCancel).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("keeps header navigation and focus mounted while new evidence clears acknowledgement", () => {
    const props = { open: true, title: "编辑节点", description: "当前组织归属", confirmLabel: "确认调整",
      acknowledgement: "确认影响", onConfirm: vi.fn(), onCancel: vi.fn(), headerExtra: <button type="button">归属</button> };
    const view = render(<ConfirmDialog {...props} acknowledgementKey="before" />);
    const navigation = screen.getByRole("button", { name: "归属" });
    fireEvent.click(screen.getByRole("checkbox"));
    navigation.focus();
    view.rerender(<ConfirmDialog {...props} acknowledgementKey="after" />);
    expect(screen.getByRole("button", { name: "归属" })).toBe(navigation);
    expect(navigation).toHaveFocus();
    expect(screen.getByRole("checkbox")).not.toBeChecked();
    expect(screen.getByRole("button", { name: "确认调整" })).toBeDisabled();
    expect(screen.getByRole("dialog").querySelector(".confirm-dialog__scroll")).not.toContainElement(navigation);
  });

  it("requires renewed consent after changing the risk, hiding it or closing the dialog", () => {
    const props = {
      open: true, title: "恢复版本", description: "将替换配置。", confirmLabel: "确认恢复",
      acknowledgement: "已核对影响", onConfirm: vi.fn(), onCancel: vi.fn()
    };
    const view = render(<ConfirmDialog {...props} />);
    const check = () => fireEvent.click(screen.getByRole("checkbox"));
    const confirm = () => screen.getByRole("button", { name: "确认恢复" });
    check();
    expect(confirm()).toBeEnabled();
    view.rerender(<ConfirmDialog {...props} acknowledgement="已核对新增依赖" />);
    expect(confirm()).toBeDisabled();
    view.rerender(<ConfirmDialog {...props} />);
    expect(confirm()).toBeDisabled();
    check();
    view.rerender(<ConfirmDialog {...props} acknowledgement={null} />);
    view.rerender(<ConfirmDialog {...props} />);
    expect(screen.getByRole("checkbox")).not.toBeChecked();
    check();
    view.rerender(<ConfirmDialog {...props} open={false} />);
    view.rerender(<ConfirmDialog {...props} />);
    expect(confirm()).toBeDisabled();
    expect(props.onConfirm).not.toHaveBeenCalled();
  });

  it("keeps focus inside during a destructive write and exposes the error without losing the audit reason", async () => {
    const user = userEvent.setup();
    const props = {
      open: true, title: "移除文件", description: "当前项目将不再引用此文件。", confirmLabel: "确认移除",
      tone: "danger" as const, acknowledgement: "已了解影响", pendingLabel: "正在移除",
      extra: <input aria-label="原因" />, onConfirm: vi.fn(), onCancel: vi.fn()
    };
    const view = render(<ConfirmDialog {...props} />);
    const dialog = screen.getByRole("dialog");
    const confirm = screen.getByRole("button", { name: "确认移除" });
    expect(confirm).toHaveAttribute("data-destructive", "true");
    expect(confirm).not.toHaveAttribute("data-primary-action");
    expect(confirm).toBeDisabled();
    await user.type(screen.getByLabelText("原因"), "版本变更");
    await user.click(screen.getByRole("checkbox"));
    confirm.focus();
    await user.keyboard("{Enter}");
    view.rerender(<ConfirmDialog {...props} pending />);
    expect(dialog).toHaveFocus();
    expect(screen.getByRole("button", { name: "正在移除" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "取消" })).toBeDisabled();
    expect(screen.getByRole("checkbox")).toBeDisabled();
    await user.keyboard("{Enter}{Escape}");
    fireEvent.pointerDown(dialog.parentElement!);
    fireEvent.pointerUp(dialog.parentElement!);
    expect(props.onCancel).not.toHaveBeenCalled();
    expect(props.onConfirm).toHaveBeenCalledOnce();

    view.rerender(<ConfirmDialog {...props} error="保存失败，请重试。" />);
    expect(screen.getByRole("alert")).toHaveTextContent("保存失败，请重试。");
    expect(confirm).toHaveAccessibleDescription("保存失败，请重试。");
    expect(screen.getByLabelText("原因")).toHaveValue("版本变更");
    expect(screen.getByRole("checkbox")).toBeChecked();
    await user.tab({ shift: true });
    expect(confirm).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(props.onConfirm).toHaveBeenCalledTimes(2);
  });
});
