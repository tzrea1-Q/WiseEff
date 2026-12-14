import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ProjectAdminFormDialog } from "./ProjectAdminFormDialog";

describe("ProjectAdminFormDialog", () => {
  it("shows immutable project metadata and closes an unchanged edit without writing", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const onClose = vi.fn();
    render(<ProjectAdminFormDialog open mode="edit" initialProjectId="project-alpha" initialName="Alpha"
      initialCode="ALPHA" initialStatus="archived" onSubmit={onSubmit} onClose={onClose} />);
    const projectId = screen.getByRole("textbox", { name: "项目 ID" });
    expect(projectId).toHaveValue("project-alpha");
    expect(projectId).toHaveAttribute("readonly");
    const status = screen.getByRole("textbox", { name: "项目状态" });
    expect(status).toHaveValue("已归档");
    expect(status).toHaveAttribute("readonly");
    await user.click(screen.getByRole("button", { name: "完成" }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("allows a status-only edit for an active project", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<ProjectAdminFormDialog open mode="edit" initialName="Alpha" initialCode="ALPHA"
      initialStatus="initialized" onSubmit={onSubmit} onClose={vi.fn()} />);
    await user.click(screen.getByRole("combobox", { name: "项目状态" }));
    await user.click(screen.getByRole("option", { name: "维护" }));
    await user.click(screen.getByRole("button", { name: "保存修改" }));
    expect(onSubmit).toHaveBeenCalledWith({ name: "Alpha", code: "ALPHA", status: "maintenance" });
  });

  it("serializes create submissions and preserves the draft after a failed save", async () => {
    const user = userEvent.setup();
    let resolve!: () => void;
    const onSubmit = vi.fn(() => new Promise<void>((done) => { resolve = done; }));
    const props = { open: true, mode: "create" as const, onSubmit, onClose: vi.fn() };
    const { rerender } = render(<ProjectAdminFormDialog {...props} />);
    expect(screen.getByRole("button", { name: "创建项目" })).toBeDisabled();
    const name = screen.getByRole("textbox", { name: "项目名称" });
    const code = screen.getByRole("textbox", { name: "项目代号" });
    await user.type(name, " Beta ");
    await user.type(code, "beta");
    const form = screen.getByRole("form", { name: "新建项目" });
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith({ name: "Beta", code: "BETA", status: undefined });
    rerender(<ProjectAdminFormDialog {...props} loading />);
    expect(name).toBeDisabled();
    expect(code).toBeDisabled();
    expect(screen.getByRole("button", { name: "取消" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(props.onClose).not.toHaveBeenCalled();
    await act(async () => resolve());
    rerender(<ProjectAdminFormDialog {...props} error="代号重复" />);
    expect(screen.getByRole("alert")).toHaveTextContent("代号重复");
    expect(name).toHaveValue(" Beta ");
    expect(code).toHaveValue("BETA");
    expect(screen.getByRole("button", { name: "创建项目" })).toBeEnabled();
  });
});
