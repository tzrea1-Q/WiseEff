import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ListFilters } from "./ListFilters";

describe("ListFilters", () => {
  it("leaves filter state to its caller and keeps keyboard focus after reset", async () => {
    const user = userEvent.setup();
    const reset = vi.fn();
    const change = vi.fn();
    const submit = vi.fn();
    const filters = (value: string) => (
      <form onSubmit={event => { event.preventDefault(); submit(); }}>
        <ListFilters search={{ value, onValueChange: change, ariaLabel: "搜索项目" }}
          active={Boolean(value)} matched={value ? 1 : 3} total={3} onReset={reset}>
          <span>额外筛选项</span>
        </ListFilters>
      </form>
    );
    const { rerender } = render(filters("A"));
    const input = screen.getByRole("searchbox", { name: "搜索项目" });
    expect(screen.getByText("额外筛选项")).toBeVisible();
    await user.type(input, "B");
    expect(change).toHaveBeenCalledWith("AB");
    expect(input).toHaveValue("A");
    screen.getByRole("button", { name: "重置" }).focus();
    await user.keyboard("{Enter}");
    expect(reset).toHaveBeenCalledTimes(1);
    expect(submit).not.toHaveBeenCalled();
    rerender(filters(""));
    expect(input).toHaveFocus();
    expect(screen.queryByRole("button", { name: "重置" })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("显示 3 / 3 条");
  });

  it("announces the latest results after refresh, including a zero match count", () => {
    const props = { search: { value: "a", onValueChange: vi.fn() }, active: true, total: 4, onReset: vi.fn() };
    const { rerender } = render(<ListFilters {...props} matched={2} loading />);
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-busy", "true");
    expect(status).toHaveTextContent("显示 2 / 4 条 · 正在更新");
    rerender(<ListFilters {...props} matched={0} />);
    expect(status).not.toHaveAttribute("aria-busy");
    expect(status).toHaveTextContent(/^显示 0 \/ 4 条$/);
  });
});
