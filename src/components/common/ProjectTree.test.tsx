import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { groupProjects, ProjectPlatformProvider, ProjectSelectControl } from "./ProjectTree";

describe("platform project directory", () => {
  it("retains the original leaf order and distinguishes missing, unbound and combined platforms", () => {
    const items = [["Z", "A", "A"], undefined, [], ["A", "Z"], ["A + Z"], ["未绑定平台"]];
    const groups = groupProjects(items, names => names);
    expect(groups).toHaveLength(5);
    expect(groups.find(group => group.items.length === 2)?.items).toEqual([items[0], items[3]]);
    expect(groups.slice(-2).map(group => group.label)).toEqual(["未绑定平台", "平台信息不可用"]);
  });

  it("opens the selected branch, searches only authorized projects and commits the original ID", async () => {
    const user = userEvent.setup();
    const changed = vi.fn();
    const projects = Array.from({ length: 16 }, (_, i) => ({
      id: "p-" + i, name: "项目 " + i, code: "Code-" + i, platformNames: [i < 8 ? "南昌" : "杭州"]
    }));
    const options = projects.slice(0, 15).map(item => ({ value: item.id, label: item.name }));
    render(<ProjectPlatformProvider projects={projects}>
      <ProjectSelectControl value="p-2" ariaLabel="当前项目" onValueChange={changed}
        options={[{ value: "", label: "全部项目" }, ...options]} />
    </ProjectPlatformProvider>);
    const trigger = screen.getByRole("combobox", { name: "当前项目" });
    expect(trigger).toHaveTextContent("南昌 / 项目 2");
    await user.click(trigger);
    const menu = within(screen.getByRole("dialog", { name: "当前项目选项" }));
    expect(menu.getByRole("button", { name: /南昌/ })).toHaveAttribute("aria-expanded", "true");
    expect(menu.getByRole("button", { name: /杭州/ })).toHaveAttribute("aria-expanded", "false");
    await user.click(menu.getByRole("button", { name: /南昌/ }));
    expect(menu.queryByRole("option", { name: "项目 2" })).toBeNull();
    expect(changed).not.toHaveBeenCalled();
    const input = screen.getByRole("searchbox");
    await user.type(input, "杭州");
    expect(menu.queryByRole("option", { name: "项目 15" })).toBeNull();
    expect(menu.getAllByRole("option")).toHaveLength(8);
    await user.clear(input);
    await user.type(input, "code-14");
    expect(trigger).toHaveTextContent("南昌 / 项目 2");
    await user.keyboard("{ArrowDown}{End}{Enter}");
    expect(changed).toHaveBeenCalledExactlyOnceWith("p-14");
  });

  it("keeps clear actions independent of projects, including a project literally named all", async () => {
    const user = userEvent.setup();
    const changed = vi.fn();
    render(<ProjectSelectControl value="all" onValueChange={changed} options={[
      { value: "", label: "不关联" }, { value: "all", label: "项目 A", platformNames: [] }
    ]} />);
    await user.click(screen.getByRole("combobox"));
    await user.type(screen.getByRole("searchbox"), "无匹配");
    expect(screen.getByRole("status")).toHaveTextContent("没有匹配项");
    await user.keyboard("{Escape}");
    expect(changed).not.toHaveBeenCalled();
    await user.click(screen.getByRole("combobox"));
    expect(screen.getByRole("option", { name: "项目 A" })).toHaveAttribute("aria-selected", "true");
    await user.click(screen.getByRole("option", { name: "不关联" }));
    expect(changed).toHaveBeenCalledExactlyOnceWith("");
  });

  it("supports keyboard disclosure, closes when disabled and accepts a single search result", async () => {
    const user = userEvent.setup();
    const changed = vi.fn();
    const picker = (disabled: boolean) => <ProjectSelectControl value="" disabled={disabled} onValueChange={changed}
      options={[{ value: "", label: "全部项目" }, { value: "a", label: "唯一项目", platformNames: ["南昌"] }]} />;
    const view = render(picker(false));
    await user.click(screen.getByRole("combobox"));
    const branch = screen.getByRole("button", { name: /南昌/ });
    branch.focus();
    await user.keyboard("{ArrowLeft}");
    expect(branch).toHaveAttribute("aria-expanded", "false");
    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(screen.getByRole("option", { name: "唯一项目" })).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(branch).toHaveFocus();
    view.rerender(picker(true));
    view.rerender(picker(false));
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("combobox"));
    await user.type(screen.getByRole("searchbox"), "南昌{Enter}");
    expect(changed).toHaveBeenCalledExactlyOnceWith("a");
  });
});
