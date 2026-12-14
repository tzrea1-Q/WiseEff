import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ColumnFilter } from "./ColumnFilter";

describe("ColumnFilter", () => {
  it("keeps flat checkbox and clear actions keyboard accessible in a form", async () => {
    const user = userEvent.setup();
    const submit = vi.fn();
    const onToggle = vi.fn();
    const onClear = vi.fn();
    render(<form onSubmit={submit}>
      <ColumnFilter compact label="状态" groupLabel="状态筛选" values={["open", "done"]} selectedValues={["open"]}
        renderLabel={value => value === "open" ? "待处理" : "已完成"} onToggle={onToggle} onClear={onClear} />
    </form>);

    const trigger = screen.getByRole("button", { name: "筛选状态" });
    expect(trigger).toHaveAttribute("data-compact-control", "filter");
    trigger.focus();
    await user.keyboard("{ArrowDown}");
    await user.tab();
    expect(screen.getByRole("button", { name: "清除" })).toHaveFocus();
    await user.tab();
    const option = screen.getByRole("checkbox", { name: "待处理" });
    expect(option).toBeChecked();
    expect(option).toHaveFocus();
    await user.keyboard(" ");
    expect(onToggle).toHaveBeenCalledExactlyOnceWith("open");
    await user.tab({ shift: true });
    await user.keyboard("{Enter}");
    expect(onClear).toHaveBeenCalledOnce();
    expect(trigger).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(submit).not.toHaveBeenCalled();
  });

  it("opens a compact header menu and toggles checkbox values", async () => {
    const onToggle = vi.fn();
    const onClear = vi.fn();

    render(
      <ColumnFilter
        label="模块"
        groupLabel="模块筛选"
        values={["Charging Policy", "Battery Safety"]}
        selectedValues={["Battery Safety"]}
        onToggle={onToggle}
        onClear={onClear}
      />
    );

    const trigger = screen.getByRole("button", { name: "筛选模块" });
    expect(trigger).toHaveClass("active");

    await userEvent.click(trigger);
    const menu = screen.getByRole("group", { name: "模块筛选" });

    await userEvent.click(within(menu).getByRole("checkbox", { name: "Charging Policy" }));
    await userEvent.click(within(menu).getByRole("button", { name: "清除" }));

    expect(onToggle).toHaveBeenCalledWith("Charging Policy");
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("renders hierarchical options and returns canonical selected roots", async () => {
    const user = userEvent.setup();
    const onTreeChange = vi.fn();

    render(
      <ColumnFilter
        label="所属模块"
        groupLabel="所属模块筛选"
        mode="tree"
        treeNodes={[
          { id: "power", label: "电源", parentId: null, path: "电源" },
          { id: "charging", label: "充电", parentId: "power", path: "电源 / 充电" }
        ]}
        selectedTreeIds={[]}
        onTreeChange={onTreeChange}
        onClear={vi.fn()}
        treeHideSingleRoot={false}
      />
    );

    await user.click(screen.getByRole("button", { name: "筛选所属模块" }));
    const menu = screen.getByRole("group", { name: "所属模块筛选" });
    await user.click(within(menu).getByRole("checkbox", { name: "电源" }));

    expect(onTreeChange).toHaveBeenCalledWith(["power"]);
    expect(within(menu).getByRole("tree")).toBeInTheDocument();
  });

  it("hides a sole root, keeps branches collapsed, and omits module paths", async () => {
    const user = userEvent.setup();

    render(
      <ColumnFilter
        label="所属模块"
        groupLabel="所属模块筛选"
        mode="tree"
        treeNodes={[
          { id: "power", label: "电源", parentId: null, path: "电源" },
          { id: "battery", label: "电池", parentId: "power", path: "电源 / 电池" },
          { id: "health", label: "健康", parentId: "battery", path: "电源 / 电池 / 健康" }
        ]}
        selectedTreeIds={[]}
        onTreeChange={() => undefined}
        onClear={() => undefined}
      />
    );

    await user.click(screen.getByRole("button", { name: "筛选所属模块" }));
    const menu = screen.getByRole("group", { name: "所属模块筛选" });
    const tree = within(menu).getByRole("tree");
    expect(within(tree).queryByRole("treeitem", { name: "电源" })).not.toBeInTheDocument();
    expect(within(tree).getByRole("treeitem", { name: "电池" })).toHaveAttribute("aria-level", "1");
    expect(within(tree).queryByRole("treeitem", { name: "健康" })).not.toBeInTheDocument();
    expect(within(menu).queryByText("电源 / 电池")).not.toBeInTheDocument();
  });

  it("keeps long expanded module names available without ellipsis", async () => {
    const user = userEvent.setup();
    const longModuleName = "direct_charge_combination_current_limit_configuration";

    render(
      <ColumnFilter
        label="所属模块"
        groupLabel="所属模块筛选"
        mode="tree"
        treeNodes={[
          { id: "power", label: "电源", parentId: null },
          { id: "direct", label: "直充", parentId: "power" },
          { id: "long", label: longModuleName, parentId: "direct" }
        ]}
        selectedTreeIds={[]}
        onTreeChange={() => undefined}
        onClear={() => undefined}
        treeHideSingleRoot={false}
      />
    );

    await user.click(screen.getByRole("button", { name: "筛选所属模块" }));
    const menu = screen.getByRole("group", { name: "所属模块筛选" });
    const tree = within(menu).getByRole("tree");
    const power = within(tree).getByRole("treeitem", { name: "电源" });
    await user.click(within(power).getByRole("button", { name: "展开" }));
    const direct = within(tree).getByRole("treeitem", { name: "直充" });
    await user.click(within(direct).getByRole("button", { name: "展开" }));

    const label = within(menu).getByText(longModuleName, { selector: ".parameters-column-filter-label-text" });
    expect(label).toHaveAttribute("title", longModuleName);
    expect(label).toHaveTextContent(longModuleName);
  });

  it("closes on Escape and restores focus to the funnel trigger", async () => {
    const user = userEvent.setup();
    render(
      <ColumnFilter
        label="模块"
        groupLabel="模块筛选"
        mode="tree"
        treeNodes={[{ id: "power", label: "电源", parentId: null }]}
        selectedTreeIds={[]}
        onTreeChange={() => undefined}
        onClear={() => undefined}
      />
    );

    const trigger = screen.getByRole("button", { name: "筛选模块" });
    await user.click(trigger);
    fireEvent.keyDown(window, { key: "Escape" });

    expect(screen.queryByRole("group", { name: "模块筛选" })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});
