import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MultiSelectDropdown } from "./MultiSelectDropdown";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

afterEach(() => {
  cleanup();
});

describe("MultiSelectDropdown", () => {
  it("limits flat rendering, selects across matched pages, and retains other and unavailable IDs on clear", async () => {
    const user = userEvent.setup();
    const options = Array.from({ length: 1000 }, (_, i) => ({
      value: String(i), label: `成员 ${i}`, keywords: i < 51 ? ["上海"] : ["北京"]
    }));
    const onChange = vi.fn();
    function Harness() {
      const [value, setValue] = useState(["missing", "52", "1"]);
      return <MultiSelectDropdown label="成员" value={value} options={options} searchable allowBulk
        onChange={ids => { setValue(ids); onChange(ids); }} />;
    }
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "成员 (3)" });
    await user.click(trigger);
    expect(screen.getAllByRole("checkbox")).toHaveLength(50);
    await user.click(screen.getByRole("button", { name: "下一页" }));
    expect(screen.getByRole("checkbox", { name: "成员 52" })).toBeChecked();
    expect(screen.getByRole("group", { name: "成员" })).toHaveFocus();
    await user.keyboard("{PageUp}{ArrowDown}");
    expect(screen.getByRole("checkbox", { name: "成员 0" })).toHaveFocus();
    await user.keyboard("{PageDown}");
    await user.type(screen.getByRole("searchbox"), "上海");
    expect(screen.getByText("第 1 / 2 页")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "全选匹配项" }));
    const expected = ["missing", "52", "1", ...options.slice(0, 51).filter(item => item.value !== "1").map(item => item.value)];
    expect(onChange).toHaveBeenLastCalledWith(expected);
    expect(screen.getByRole("group", { name: "成员" })).toHaveFocus();
    expect(screen.getByText("已选 53 · 匹配 51 项")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "清除匹配项" }));
    expect(onChange).toHaveBeenLastCalledWith(["missing", "52"]);
    await user.keyboard("{Escape}");
    expect(trigger).toHaveAccessibleDescription("missing、成员 52");
  });

  it("keeps roles and grouped options out of bulk actions", async () => {
    const props = { label: "角色", options: [{ value: "admin", label: "管理员" }], value: [], onChange: vi.fn() };
    const view = render(<MultiSelectDropdown {...props} searchable />);
    await userEvent.click(screen.getByRole("button", { name: "角色" }));
    expect(screen.queryByRole("button", { name: "全选" })).not.toBeInTheDocument();
    view.rerender(<MultiSelectDropdown {...props} allowBulk renderOptions={(options, renderOption) => options.map(renderOption)} />);
    expect(screen.getByRole("checkbox", { name: "管理员" })).not.toBeChecked();
    expect(screen.queryByRole("button", { name: "全选" })).not.toBeInTheDocument();
    expect(props.onChange).not.toHaveBeenCalled();
  });

  it("opens with the keyboard, handles arrow keys and Home/End, and preserves IME composition", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<MultiSelectDropdown label="成员" value={[]} searchable
      options={[{ value: "a", label: "Alice" }, { value: "b", label: "Bob" }]} onChange={onChange} />);
    const trigger = screen.getByRole("button", { name: "成员" });
    trigger.focus();
    await user.keyboard("{ArrowDown}");
    const search = screen.getByRole("searchbox");
    expect(search).toHaveFocus();
    fireEvent.keyDown(search, { key: "ArrowDown", isComposing: true });
    expect(search).toHaveFocus();
    await user.keyboard("{ArrowDown}{End}");
    expect(screen.getByRole("checkbox", { name: "Bob" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledExactlyOnceWith(["b"]);
    await user.keyboard("{Home}{ArrowUp}");
    expect(search).toHaveFocus();
    await user.type(search, "Al");
    fireEvent.keyDown(search, { key: "Escape", isComposing: true });
    expect(screen.getByRole("searchbox")).toHaveValue("Al");
    expect(search).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(trigger).toHaveFocus();
  });

  it("searches options without dropping a hidden selection and closes when disabled", async () => {
    const onChange = vi.fn();
    const props = { label: "成员", value: ["a"], options: [{ value: "a", label: "Alice" }, { value: "b", label: "Bob" }], onChange, searchable: true };
    const view = render(<MultiSelectDropdown {...props} />);
    await userEvent.click(screen.getByRole("button", { name: "成员 (1)" }));
    await userEvent.type(screen.getByRole("searchbox", { name: "搜索成员" }), "Bob");
    expect(screen.queryByRole("checkbox", { name: "Alice" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("checkbox", { name: "Bob" }));
    expect(onChange).toHaveBeenCalledWith(["a", "b"]);
    view.rerender(<MultiSelectDropdown {...props} disabled />);
    expect(screen.getByRole("button", { name: "成员 (1)" })).toBeDisabled();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });
  it("returns focus on Escape and does not submit its parent form from option search", async () => {
    const onSubmit = vi.fn((event) => event.preventDefault());
    render(<form onSubmit={onSubmit}><MultiSelectDropdown label="团队" searchable value={[]} options={[{ value: "a", label: "A" }]} onChange={vi.fn()} /></form>);
    const trigger = screen.getByRole("button", { name: "团队" });
    await userEvent.click(trigger);
    await userEvent.type(screen.getByRole("searchbox", { name: "搜索团队" }), "A{Enter}");
    expect(onSubmit).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
  it("opts into the shared compact filter contract without changing multiselect behavior", () => {
    const onChange = vi.fn();
    render(<MultiSelectDropdown compact label="类型" value={[]} options={[{ value: "business", label: "业务分类" }]} onChange={onChange} />);
    const trigger = screen.getByRole("button", { name: /类型/ });
    expect(trigger).toHaveAttribute("data-compact-control", "filter");
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("checkbox", { name: "业务分类" }));
    expect(onChange).toHaveBeenCalledWith(["business"]);
  });
  it("shows the selected count in the trigger", () => {
    render(
      <MultiSelectDropdown
        label="模块"
        value={["a", "b"]}
        options={[
          { value: "a", label: "A" },
          { value: "b", label: "B" },
          { value: "c", label: "C" }
        ]}
        onChange={vi.fn()}
      />
    );

    expect(screen.getByRole("button", { name: /模块 \(2\)/ })).toBeInTheDocument();
  });

  it("opens the menu and checks an option", () => {
    const onChange = vi.fn();
    render(
      <MultiSelectDropdown
        label="模块"
        value={[]}
        options={[
          { value: "a", label: "A" },
          { value: "b", label: "B" }
        ]}
        onChange={onChange}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /模块/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: "A" }));

    expect(onChange).toHaveBeenCalledWith(["a"]);
  });

  it("unchecks an already selected option", () => {
    const onChange = vi.fn();
    render(
      <MultiSelectDropdown
        label="模块"
        value={["a"]}
        options={[{ value: "a", label: "A" }]}
        onChange={onChange}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /模块/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: "A" }));

    expect(onChange).toHaveBeenCalledWith([]);
  });
});
