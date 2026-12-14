import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { FormDialog } from "./FormDialog";

afterEach(cleanup);

it("names the dialog, blocks implicit disabled submits and supports read-only dismissal", async () => {
  const onDismiss = vi.fn();
  const submit = { label: "保存", pendingLabel: "正在保存…", disabled: true, onSubmit: vi.fn() };
  const props = { open: true, title: "组织设置", description: "配置组织信息。", saving: false, onDismiss };
  const view = render(<FormDialog {...props} submit={submit}>内容</FormDialog>);
  const dialog = screen.getByRole("dialog", { name: props.title });
  expect(dialog).toHaveAccessibleDescription(props.description);
  expect(dialog).toHaveFocus();
  expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
  fireEvent.submit(screen.getByRole("form"));
  view.rerender(<FormDialog {...props}>只读内容</FormDialog>);
  expect(screen.queryByRole("button", { name: "保存" })).not.toBeInTheDocument();
  fireEvent.submit(screen.getByRole("form"));
  expect(submit.onSubmit).not.toHaveBeenCalled();
  await userEvent.keyboard("{Escape}");
  expect(onDismiss).toHaveBeenCalledOnce();
});

it("serializes submits and blocks dismissal until the pending write completes", async () => {
  const onDismiss = vi.fn();
  let finish!: () => void;
  const write = new Promise<void>((resolve) => { finish = resolve; });
  const submit = { label: "保存", pendingLabel: "正在保存…", disabled: false, onSubmit: vi.fn(() => write) };
  const props = { open: true, title: "组织设置", onDismiss, submit };
  const view = render(<FormDialog {...props} saving={false}>内容</FormDialog>);
  const form = screen.getByRole("form");
  fireEvent.submit(form);
  fireEvent.submit(form);
  await userEvent.keyboard("{Escape}");
  view.rerender(<FormDialog {...props} saving>内容</FormDialog>);
  expect(form).toHaveAttribute("aria-busy", "true");
  expect(screen.getByRole("button", { name: "正在保存…" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "关闭" })).toBeDisabled();
  fireEvent.submit(form);
  await userEvent.keyboard("{Escape}");
  expect(onDismiss).not.toHaveBeenCalled();
  expect(submit.onSubmit).toHaveBeenCalledOnce();
  finish();
  await write;
  view.rerender(<FormDialog {...props} saving={false}>内容</FormDialog>);
  await userEvent.click(screen.getByRole("button", { name: "关闭" }));
  expect(onDismiss).toHaveBeenCalledOnce();
});
