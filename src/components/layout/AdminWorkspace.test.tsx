import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AdminWorkspace } from "./AdminWorkspace";

describe("AdminWorkspace", () => {
  it("hands navigation and sizing to the configuration workbench without resetting the task", () => {
    const page = (configurationWorkbench: boolean) => (
      <AdminWorkspace navigation={<nav aria-label="后台切换" />} configurationWorkbench={configurationWorkbench}>
        <main aria-label="工作区" />
      </AdminWorkspace>
    );
    const { rerender } = render(page(false));
    const task = screen.getByRole("main");
    expect(task.previousElementSibling).toBe(screen.getByRole("navigation"));
    expect(task.parentElement).toHaveClass("param-admin-shell");
    rerender(page(true));
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    expect(screen.getByRole("main")).toBe(task);
    expect(task.parentElement).toHaveClass("param-admin-shell--configuration-workbench");
    rerender(page(false));
    expect(task.parentElement).not.toHaveClass("param-admin-shell--configuration-workbench");
    expect(task.previousElementSibling).toBe(screen.getByRole("navigation"));
  });
});
