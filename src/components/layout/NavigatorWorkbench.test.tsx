import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NavigatorWorkbench } from "./NavigatorWorkbench";

const slots = {
  pageKey: "parameters",
  toolbar: <button>搜索</button>,
  primaryAction: <button>导出</button>,
  context: <button>项目上下文</button>,
  notice: <p role="status">待审阅</p>,
  navigator: <button aria-pressed="true">充电模块</button>,
  navigatorLabel: "模块导航",
  taskLabel: "参数列表",
  inspector: <button>参数详情</button>,
  inspectorLabel: "参数检查器",
  children: <button>编辑参数</button>
};

describe("NavigatorWorkbench", () => {
  beforeEach(() => localStorage.clear());

  it("resizes by keyboard, remembers the width and preserves it across collapse", () => {
    const view = render(<NavigatorWorkbench {...slots} resizableNavigator />);
    const separator = screen.getByRole("separator", { name: "调整模块导航宽度" });
    fireEvent.keyDown(separator, { key: "ArrowRight" });
    expect(separator).toHaveAttribute("aria-valuenow", "296");
    expect(localStorage.getItem("wiseeff.navigator-workbench.width:parameters")).toBe("296");
    fireEvent.click(screen.getByRole("button", { name: "收起模块导航" }));
    expect(screen.queryByRole("separator")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "展开模块导航" }));
    expect(screen.getByRole("separator")).toHaveAttribute("aria-valuenow", "296");
    view.unmount();
    render(<NavigatorWorkbench {...slots} resizableNavigator />);
    expect(screen.getByRole("separator")).toHaveAttribute("aria-valuenow", "296");
    fireEvent.keyDown(screen.getByRole("separator"), { key: "Home" });
    expect(screen.getByRole("separator")).toHaveAttribute("aria-valuenow", "288");
  });

  it("drags within its bounds and persists only the finished gesture", () => {
    render(<NavigatorWorkbench {...slots} resizableNavigator />);
    const separator = screen.getByRole("separator");
    const navigation = screen.getByRole("region", { name: "模块导航" });
    vi.spyOn(navigation, "getBoundingClientRect").mockReturnValue({ ...navigation.getBoundingClientRect(), width: 288 });
    fireEvent.pointerDown(separator, { pointerId: 1, button: 0, clientX: 100 });
    fireEvent.pointerMove(separator, { pointerId: 1, clientX: 180 });
    expect(separator).toHaveAttribute("aria-valuenow", "368");
    expect(localStorage.getItem("wiseeff.navigator-workbench.width:parameters")).toBeNull();
    fireEvent.pointerUp(separator, { pointerId: 1 });
    expect(localStorage.getItem("wiseeff.navigator-workbench.width:parameters")).toBe("368");
    fireEvent.keyDown(separator, { key: "End" });
    expect(separator.getAttribute("aria-valuenow")).toBe(separator.getAttribute("aria-valuemax"));
    fireEvent.keyDown(separator, { key: "ArrowRight" });
    expect(separator.getAttribute("aria-valuenow")).toBe(separator.getAttribute("aria-valuemax"));
  });

  it("enables resizing by default, ignores invalid preferences and allows an explicit opt-out", () => {
    localStorage.setItem("wiseeff.navigator-workbench.width:parameters", "NaN");
    const view = render(<NavigatorWorkbench {...slots} />);
    expect(screen.getByRole("separator")).toHaveAttribute("aria-valuenow", "288");
    view.rerender(<NavigatorWorkbench {...slots} resizableNavigator={false} />);
    expect(screen.queryByRole("separator")).not.toBeInTheDocument();
  });

  it("reserves both gaps and only a docked inspector, then restores the preferred width", () => {
    const key = "wiseeff.navigator-workbench.width:parameters";
    localStorage.setItem(key, "400");
    const view = render(<NavigatorWorkbench {...slots} />);
    const separator = screen.getByRole("separator");
    const body = separator.parentElement!;
    const inspector = screen.getByRole("region", { name: "参数检查器" });
    body.style.columnGap = "16px";
    vi.spyOn(body, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1000, 600));
    vi.spyOn(inspector, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 340, 600));
    fireEvent(window, new Event("resize"));
    expect(separator).toHaveAttribute("aria-valuemax", "308");
    expect(separator).toHaveAttribute("aria-valuenow", "308");
    vi.mocked(body.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 700, 600));
    fireEvent(window, new Event("resize"));
    expect(body).toHaveAttribute("data-inspector-position", "below");
    expect(separator).toHaveAttribute("aria-valuenow", "364");
    vi.mocked(body.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 1000, 600));
    fireEvent(window, new Event("resize"));
    expect(body).toHaveAttribute("data-inspector-position", "side");
    expect(separator).toHaveAttribute("aria-valuenow", "308");
    view.rerender(<NavigatorWorkbench {...slots} inspectorHidden />);
    expect(separator).toHaveAttribute("aria-valuenow", "400");
    view.rerender(<NavigatorWorkbench {...slots} />);
    expect(separator).toHaveAttribute("aria-valuenow", "308");
    view.rerender(<NavigatorWorkbench {...slots} inspectorOverlay />);
    expect(separator).toHaveAttribute("aria-valuenow", "400");
    view.rerender(<NavigatorWorkbench {...slots} inspector={null} />);
    expect(separator).toHaveAttribute("aria-valuenow", "400");
    expect(localStorage.getItem(key)).toBe("400");
  });

  it("keeps page widths independent and resets only the current page on double click", () => {
    const view = render(<NavigatorWorkbench {...slots} pageKey="node-debugging" />);
    const divider = () => screen.getByRole("separator");
    fireEvent.keyDown(divider(), { key: "ArrowRight", shiftKey: true });
    view.rerender(<NavigatorWorkbench {...slots} pageKey="dts-reload" />);
    expect(divider()).toHaveAttribute("aria-valuenow", "288");
    fireEvent.keyDown(divider(), { key: "ArrowLeft" });
    view.rerender(<NavigatorWorkbench {...slots} pageKey="node-debugging" />);
    expect(divider()).toHaveAttribute("aria-valuenow", "320");
    fireEvent.doubleClick(divider());
    expect(divider()).toHaveAttribute("aria-valuenow", "288");
    expect(localStorage.getItem("wiseeff.navigator-workbench.width:dts-reload")).toBe("280");
  });

  it("synchronizes committed widths between mounted DTS and JSON panels", () => {
    render(<>
      <NavigatorWorkbench {...slots} navigatorLabel="DTS" />
      <NavigatorWorkbench {...slots} navigatorLabel="JSON" />
    </>);
    const dts = screen.getByRole("separator", { name: "调整DTS宽度" });
    const json = screen.getByRole("separator", { name: "调整JSON宽度" });
    fireEvent.keyDown(json, { key: "ArrowRight" });
    expect(dts).toHaveAttribute("aria-valuenow", "296");
    fireEvent.keyDown(dts, { key: "Home" });
    expect(json).toHaveAttribute("aria-valuenow", "288");
  });

  it("hides its inspector without unmounting it", () => {
    const view = render(<NavigatorWorkbench {...slots} />);
    const inspector = screen.getByRole("region", { name: "参数检查器" });
    view.rerender(<NavigatorWorkbench {...slots} inspectorHidden />);
    expect(inspector).toHaveAttribute("hidden");
    expect(inspector).not.toBeVisible();
    expect(screen.queryByRole("button", { name: "参数详情" })).not.toBeInTheDocument();
    view.rerender(<NavigatorWorkbench {...slots} />);
    expect(screen.getByRole("region", { name: "参数检查器" })).toBe(inspector);
    expect(inspector).toBeVisible();
  });

  it("keeps the named inspector in its slot when the source requires an overlay", () => {
    const view = render(<NavigatorWorkbench {...slots} inspectorOverlay />);
    expect(screen.getByRole("region", { name: "参数检查器" })).toHaveAttribute("data-overlay", "true");
    view.rerender(<NavigatorWorkbench {...slots} inspectorOverlay={false} />);
    expect(screen.getByRole("region", { name: "参数检查器" })).toHaveAttribute("data-overlay", "false");
  });

  it("keeps the task scrollport keyboard-accessible without tabbable content", () => {
    render(<NavigatorWorkbench {...slots}><div role="tree" aria-label="结构树">
      <div role="treeitem" tabIndex={-1} aria-selected="false">节点</div>
    </div></NavigatorWorkbench>);
    const task = screen.getByRole("region", { name: "参数列表" });
    expect(task).toHaveAttribute("tabindex", "0");
    task.focus();
    expect(task).toHaveFocus();
  });

  it("names its regions and orders toolbar, context, notice, navigator, task and inspector", () => {
    const { container } = render(<NavigatorWorkbench {...slots} />);
    expect(screen.getByRole("region", { name: "模块导航" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "参数列表" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "参数检查器" })).toBeInTheDocument();
    expect([...container.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
      "搜索", "导出", "项目上下文", "收起模块导航", "充电模块", "编辑参数", "参数详情"
    ]);
    const notice = screen.getByRole("status");
    expect(screen.getByText("项目上下文").compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(notice.compareDocumentPosition(screen.getByRole("region", { name: "模块导航" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("persists collapse per page key without unmounting the selected module or changing the URL", () => {
    const view = render(<NavigatorWorkbench {...slots} />);
    const selection = screen.getByRole("button", { name: "充电模块" });
    const href = window.location.href;
    fireEvent.click(screen.getByRole("button", { name: "收起模块导航" }));
    expect(screen.getByRole("button", { name: "展开模块导航" })).toHaveAttribute("aria-expanded", "false");
    expect(selection).not.toBeVisible();
    expect(selection).toHaveAttribute("aria-pressed", "true");
    expect(window.location.href).toBe(href);
    view.rerender(<NavigatorWorkbench {...slots} pageKey="catalog" />);
    expect(screen.getByRole("button", { name: "收起模块导航" })).toHaveAttribute("aria-expanded", "true");
    view.rerender(<NavigatorWorkbench {...slots} />);
    expect(screen.getByRole("button", { name: "展开模块导航" })).toHaveAttribute("aria-expanded", "false");
    view.unmount();
    render(<NavigatorWorkbench {...slots} />);
    fireEvent.click(screen.getByRole("button", { name: "展开模块导航" }));
    expect(screen.getByRole("button", { name: "充电模块" })).toHaveAttribute("aria-pressed", "true");
  });

  it("renders shared loading, empty and retryable error states inside the task region", () => {
    const retry = vi.fn();
    const view = render(<NavigatorWorkbench {...slots} taskState={{ kind: "loading", message: "正在加载参数" }} />);
    expect(within(screen.getByRole("region", { name: "参数列表" })).getByRole("status")).toHaveTextContent("正在加载参数");
    expect(screen.queryByRole("button", { name: "编辑参数" })).not.toBeInTheDocument();
    view.rerender(<NavigatorWorkbench {...slots} taskState={{ kind: "empty", message: "暂无参数" }} />);
    expect(within(screen.getByRole("region", { name: "参数列表" })).getByText("暂无参数")).toBeInTheDocument();
    view.rerender(<NavigatorWorkbench {...slots} taskState={{ kind: "error", message: "无法加载参数", onRetry: retry }} />);
    const task = within(screen.getByRole("region", { name: "参数列表" }));
    expect(task.getByRole("alert")).toHaveTextContent("无法加载参数");
    fireEvent.click(task.getByRole("button", { name: "重试" }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it("keeps collapse usable when browser storage is unavailable", () => {
    const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    try {
      render(<NavigatorWorkbench {...slots} />);
      fireEvent.click(screen.getByRole("button", { name: "收起模块导航" }));
      expect(screen.getByRole("button", { name: "展开模块导航" })).toHaveAttribute("aria-expanded", "false");
    } finally {
      read.mockRestore();
      write.mockRestore();
    }
  });
});
