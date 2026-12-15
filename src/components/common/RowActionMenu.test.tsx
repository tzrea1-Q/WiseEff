import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RowActionMenu } from "./RowActionMenu";
import { ModalDialog } from "./ModalDialog";

afterEach(cleanup);

describe("RowActionMenu", () => {
  it("omits an empty menu and respects a disabled visible action", async () => {
    const user = userEvent.setup();
    const view = vi.fn();
    render(<RowActionMenu label="项目 A 操作" primaryAction={{ id: "view", label: "查看", disabled: true, onSelect: view }} items={[]} />);
    expect(screen.getByRole("button", { name: "查看" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "查看" }));
    expect(view).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /更多/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("exposes outlined row buttons and a keyboard-operated, labelled ARIA menu", async () => {
    const user = userEvent.setup();
    const edit = vi.fn();
    render(<ModalDialog open className="confirm-dialog" onDismiss={() => undefined}>
      {({ titleId }) => <><h2 id={titleId}>项目操作</h2><RowActionMenu label="项目 A 操作" triggerLabel="项目操作：A" triggerText="操作" primaryAction={{ id: "view", label: "查看", onSelect: vi.fn() }} items={[
      { id: "disabled", label: "不可用", disabled: true, onSelect: vi.fn() },
      { id: "edit", label: "编辑", onSelect: edit },
      { id: "copy", label: "复制", onSelect: vi.fn() }
    ]} /></>}
    </ModalDialog>);
    const group = screen.getByRole("group", { name: "项目 A 操作" });
    expect(within(group).getAllByRole("button").map((button) => button.textContent)).toEqual(["查看", "操作"]);
    for (const button of within(group).getAllByRole("button")) expect(button).toHaveAttribute("data-variant", "outline");
    const trigger = screen.getByRole("button", { name: "项目操作：A" });
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    await user.tab();
    await user.tab();
    await user.keyboard("{ArrowDown}");
    const menu = screen.getByRole("menu", { name: "项目操作：A" });
    expect(menu).toHaveClass("row-action-menu__content--modal");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(within(menu).getByRole("menuitem", { name: "不可用" })).toHaveAttribute("aria-disabled", "true");
    expect(within(menu).getByRole("menuitem", { name: "编辑" })).toHaveFocus();
    await user.keyboard("{End}");
    expect(within(menu).getByRole("menuitem", { name: "复制" })).toHaveFocus();
    await user.keyboard("{Home}{Enter}");
    expect(edit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    await user.keyboard("{Enter}{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("requires confirmation for destructive items and restores focus on cancellation", async () => {
    const user = userEvent.setup();
    const remove = vi.fn();
    render(<RowActionMenu label="项目 A 操作" items={[{
      id: "delete", label: "删除", destructive: true, onSelect: remove,
      confirmation: { title: "删除项目 A", description: "将删除项目 A 及其配置，此操作不可撤销。", confirmLabel: "确认删除" }
    }]} />);
    const trigger = screen.getByRole("button", { name: "项目 A 操作：更多" });
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "删除" }));
    expect(remove).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    const dialog = screen.getByRole("dialog", { name: "删除项目 A" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAccessibleDescription("将删除项目 A 及其配置，此操作不可撤销。");
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(remove).not.toHaveBeenCalled();
    await user.keyboard("{ArrowDown}{Enter}");
    await user.click(screen.getByRole("button", { name: "确认删除" }));
    expect(remove).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("keeps failed confirmations open and prevents repeated writes while pending", async () => {
    const user = userEvent.setup();
    let finish!: () => void;
    const remove = vi.fn().mockRejectedValueOnce(new Error("项目仍被引用"))
      .mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    render(<RowActionMenu label="项目 A 操作" items={[{
      id: "delete", label: "删除", destructive: true, onSelect: remove,
      confirmation: { title: "删除项目 A", description: "将永久删除项目 A。", confirmLabel: "确认删除" }
    }]} />);
    await user.click(screen.getByRole("button", { name: "项目 A 操作：更多" }));
    await user.click(screen.getByRole("menuitem", { name: "删除" }));
    await user.click(screen.getByRole("button", { name: "确认删除" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("项目仍被引用");
    expect(screen.getByRole("dialog", { name: "删除项目 A" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "确认删除" }));
    expect(screen.getByRole("button", { name: "取消" })).toBeDisabled();
    await user.keyboard("{Escape}{Enter}");
    expect(screen.getByRole("dialog", { name: "删除项目 A" })).toBeVisible();
    expect(remove).toHaveBeenCalledTimes(2);
    await act(async () => finish());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "项目 A 操作：更多" })).toHaveFocus();
  });

  it("separates adjacent destructive actions as one group and leaves focus in the requested dialog", async () => {
    const user = userEvent.setup();
    function Preview() {
      const [show, setShow] = useState(false);
      return <>
        <RowActionMenu label="项目操作" items={[
          { id: "edit", label: "编辑", onSelect: vi.fn() },
          { id: "archive", label: "归档", destructive: true, disabled: true, onRequestConfirmation: vi.fn() },
          { id: "delete", label: "删除", destructive: true, onRequestConfirmation: () => setShow(true) }
        ]} />
        <ModalDialog open={show} className="confirm-dialog" onDismiss={() => setShow(false)}>
          {({ titleId }) => <h2 id={titleId}>删除影响预览</h2>}
        </ModalDialog>
      </>;
    }
    render(<Preview />);
    const trigger = screen.getByRole("button", { name: "项目操作：更多" });
    await user.click(trigger);
    expect(within(screen.getByRole("menu")).getAllByRole("separator")).toHaveLength(1);
    await user.keyboard("{Home}{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: "删除" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("dialog", { name: "删除影响预览" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(trigger).toHaveFocus();
  });

  it("locks the row through a pending action, reports failures and allows a keyboard retry", async () => {
    const user = userEvent.setup();
    let reject!: (failure: Error) => void;
    const run = vi.fn().mockImplementationOnce(() => new Promise<void>((_, fail) => { reject = fail; }));
    const view = vi.fn();
    render(<RowActionMenu label="分析操作" primaryAction={{ id: "view", label: "查看", onSelect: view }}
      items={[{ id: "run", label: "运行", onSelect: run }]} />);
    const trigger = screen.getByRole("button", { name: "分析操作：更多" });
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "运行" }));
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{ArrowDown}{Enter}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "查看" }));
    expect(view).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledTimes(1);
    await act(async () => reject(new Error("服务暂时不可用")));
    expect(screen.getByRole("alert")).toHaveTextContent("服务暂时不可用");
    expect(trigger).not.toHaveAttribute("aria-disabled");
    await user.tab();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(run).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("blocks confirmation if a row action becomes disabled or is removed", async () => {
    const user = userEvent.setup();
    const remove = vi.fn();
    const item = { id: "delete", label: "删除", destructive: true as const, onSelect: remove,
      confirmation: { title: "删除项目 A", description: "不可撤销。", confirmLabel: "确认删除" } };
    const view = render(<RowActionMenu label="项目操作" items={[item]} />);
    await user.click(screen.getByRole("button", { name: "项目操作：更多" }));
    await user.click(screen.getByRole("menuitem", { name: "删除" }));
    for (const items of [[{ ...item, disabled: true }], [], [item]]) {
      view.rerender(<RowActionMenu label="项目操作" items={items} />);
      expect(screen.getByRole("alert")).toHaveTextContent("当前操作已不可用");
      const confirm = screen.getByRole("button", { name: "确认删除" });
      expect(confirm).toBeDisabled();
      await user.click(confirm);
      expect(remove).not.toHaveBeenCalled();
    }
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "项目操作：更多" }));
    await user.click(screen.getByRole("menuitem", { name: "删除" }));
    await user.click(screen.getByRole("button", { name: "确认删除" }));
    expect(remove).toHaveBeenCalledOnce();
  });

  it("expires a pending confirmation when access is lost, even if restored before the write fails", async () => {
    const user = userEvent.setup();
    let reject!: (error: Error) => void;
    const remove = vi.fn(() => new Promise<void>((_, fail) => { reject = fail; }));
    const menu = (disabled: boolean) => <RowActionMenu label="操作" items={[{
      id: "delete", label: "删除", destructive: true, disabled, onSelect: remove,
      confirmation: { title: "删除条目", description: "不可撤销。", confirmLabel: "确认删除" }
    }]} />;
    const view = render(menu(false));
    await user.click(screen.getByRole("button", { name: "操作：更多" }));
    await user.click(screen.getByRole("menuitem", { name: "删除" }));
    await user.click(screen.getByRole("button", { name: "确认删除" }));
    view.rerender(menu(true));
    view.rerender(menu(false));
    expect(screen.getByRole("button", { name: "取消" })).toBeDisabled();
    await act(async () => reject(new Error("写入失败")));
    expect(screen.getByRole("alert")).toHaveTextContent("写入失败");
    expect(screen.getByRole("alert")).toHaveTextContent("当前操作已不可用");
    const confirm = screen.getByRole("button", { name: "确认删除" });
    expect(confirm).toBeDisabled();
    await user.click(confirm);
    expect(remove).toHaveBeenCalledOnce();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "操作：更多" })).toHaveFocus();
  });

  it("requires a fresh choice if the destructive impact changes under the same title", async () => {
    const user = userEvent.setup();
    const remove = vi.fn();
    const menu = (count: number) => <RowActionMenu label="操作" items={[{
      id: "delete", label: "删除", destructive: true, onSelect: remove,
      confirmation: { title: "删除条目", description: `永久删除 ${count} 个修订`, confirmLabel: "确认删除" }
    }]} />;
    const view = render(menu(1));
    await user.click(screen.getByRole("button", { name: "操作：更多" }));
    await user.click(screen.getByRole("menuitem", { name: "删除" }));
    view.rerender(menu(2));
    expect(screen.getByRole("button", { name: "确认删除" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("当前操作已不可用");
    expect(remove).not.toHaveBeenCalled();
  });

  it("keeps an interrupted menu closed after the actions return", async () => {
    const user = userEvent.setup();
    const item = { id: "view", label: "查看", onSelect: vi.fn() };
    const menu = <RowActionMenu label="操作" items={[item]} />;
    const view = render(menu);
    await user.click(screen.getByRole("button", { name: "操作：更多" }));
    expect(screen.getByRole("menu")).toBeVisible();
    view.rerender(<RowActionMenu label="操作" items={[]} />);
    view.rerender(menu);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByRole("button")).toHaveAttribute("aria-expanded", "false");
  });
});
