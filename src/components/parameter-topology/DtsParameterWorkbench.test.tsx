import { selectControlOption } from "@/test/selectControlOption";
import { DtsParameterWorkbenchTable } from "./DtsParameterWorkbenchTable";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  EffectiveTopologyNode,
  SourceTopologyNode,
  TopologyView
} from "@/domain/parameter-topology/types";
import type { DtsParameterWorkbenchRow } from "@/domain/parameter-topology/workbenchTypes";
import {
  allSelectors,
  declarationFor,
  declarationsFor,
  hasAtRule,
  hasRule,
  readStylesheet
} from "@/test/cssAssertions";

import { DtsParameterWorkbench } from "./DtsParameterWorkbench";
import { resetUnsavedParameterWork, unsavedParameterWorkCount } from "@/application/parameters/unsavedParameterWork";

const sourceNodes: SourceTopologyNode[] = [
  sourceNode("source-root", null, "/"),
  sourceNode("source-amba", "source-root", "amba"),
  sourceNode("source-i2c", "source-amba", "i2c", "FDF5E000"),
  sourceNode("source-sc8562", "source-i2c", "sc8562-source", "6E"),
  sourceNode("source-sensor", "source-sc8562", "sensor", "1A"),
  sourceNode("source-mt5788", "source-i2c", "mt5788-source", "2B")
];

const effectiveNodes: EffectiveTopologyNode[] = [
  effectiveNode("effective-root", "logical-root", null, "/"),
  effectiveNode("effective-amba", "logical-amba", "logical-root", "amba"),
  effectiveNode("effective-i2c", "logical-i2c", "logical-amba", "i2c", "FDF5E000"),
  effectiveNode(
    "effective-sc8562",
    "logical-sc8562",
    "logical-i2c",
    "sc8562",
    "6E",
    "sc8562"
  ),
  effectiveNode(
    "effective-sensor",
    "logical-sensor",
    "logical-sc8562",
    "sensor",
    "1A",
    "vendor,sensor"
  ),
  effectiveNode(
    "effective-mt5788",
    "logical-mt5788",
    "logical-i2c",
    "mt5788",
    "2B",
    "mt,mt5788"
  )
];

const rowDefinitions = [
  {
    bindingId: "binding-gpio-int",
    propertyKey: "gpio_int",
    driverModule: "sc8562",
    rawValue: "<&gpio13 29 0>",
    governanceState: "attention" as const,
    effectiveNodeId: "effective-sc8562",
    sourceNodeId: "source-sc8562",
    effectivePath: "/amba/i2c@FDF5E000/sc8562@6E",
    sourcePath: "/amba/i2c@FDF5E000/sc8562-source@6E"
  },
  {
    bindingId: "binding-watchdog",
    propertyKey: "watchdog_time",
    driverModule: "sc8562",
    rawValue: "<5000>",
    governanceState: "valid" as const,
    effectiveNodeId: "effective-sc8562",
    sourceNodeId: "source-sc8562",
    effectivePath: "/amba/i2c@FDF5E000/sc8562@6E",
    sourcePath: "/amba/i2c@FDF5E000/sc8562-source@6E"
  },
  {
    bindingId: "binding-sensor-limit",
    propertyKey: "vendor,limit",
    driverModule: "sensor",
    rawValue: "<42>",
    governanceState: "blocked" as const,
    effectiveNodeId: "effective-sensor",
    sourceNodeId: "source-sensor",
    effectivePath: "/amba/i2c@FDF5E000/sc8562@6E/sensor@1A",
    sourcePath: "/amba/i2c@FDF5E000/sc8562-source@6E/sensor@1A"
  },
  {
    bindingId: "binding-rx-fod",
    propertyKey: "rx_fod_cond",
    driverModule: "mt5788",
    rawValue: "\"0\", \"-1\"",
    governanceState: "valid" as const,
    effectiveNodeId: "effective-mt5788",
    sourceNodeId: "source-mt5788",
    effectivePath: "/amba/i2c@FDF5E000/mt5788@2B",
    sourcePath: "/amba/i2c@FDF5E000/mt5788-source@2B"
  }
];

const effectiveRows = rowDefinitions.map((definition) => row(definition, "effective"));
const sourceRows = rowDefinitions.map((definition) => row(definition, "source"));

function sourceNode(
  id: string,
  parentOccurrenceId: string | null,
  name: string,
  unitAddress?: string
): SourceTopologyNode {
  return {
    id,
    fileVersionId: "file-version",
    fileName: "board.dts",
    parentOccurrenceId,
    name,
    unitAddress,
    labels: [],
    isOverlayRoot: false,
    nodePath: `/${id}`,
    startLine: 1,
    startColumn: 1,
    endLine: 2,
    endColumn: 1,
    contentHash: `hash-${id}`,
    sourceOrder: 1,
    properties: []
  };
}

function effectiveNode(
  id: string,
  logicalNodeId: string,
  parentLogicalNodeId: string | null,
  name: string,
  unitAddress?: string,
  compatible?: string
): EffectiveTopologyNode {
  return {
    id,
    logicalNodeId,
    locator: `/${id}`,
    name,
    unitAddress,
    compatible,
    parentLogicalNodeId,
    effects: []
  };
}

function row(
  definition: (typeof rowDefinitions)[number],
  view: TopologyView
): DtsParameterWorkbenchRow {
  const topologyNodeId = view === "source" ? definition.sourceNodeId : definition.effectiveNodeId;
  const topologyPath = view === "source" ? definition.sourcePath : definition.effectivePath;
  return {
    bindingId: definition.bindingId,
    parameterSpecId: `spec-${definition.bindingId}`,
    parameterSpecVersionId: `spec-version-${definition.bindingId}`,
    logicalNodeId: definition.effectiveNodeId.replace("effective-", "logical-"),
    propertyKey: definition.propertyKey,
    driverModule: definition.driverModule,
    compatible: `vendor,${definition.driverModule}`,
    instanceName: topologyPath.split("/").at(-1) ?? null,
    moduleId: `driver:${definition.driverModule}`,
    moduleName: `未分类 · ${definition.driverModule}`,
    modulePath: [`未分类 · ${definition.driverModule}`],
    importance: "medium",
    moduleSortOrder: Number.MAX_SAFE_INTEGER,
    moduleMapped: false,
    unitAddress: topologyPath.split("@").at(-1) ?? null,
    topologyPath,
    topologyNodeId,
    sourceOccurrenceId: definition.sourceNodeId,
    sourceFileName: "board.dts",
    sourceNodePath: definition.sourcePath,
    sourceLine: 20,
    rawValue: definition.rawValue,
    effectiveValue: definition.propertyKey === "gpio_int"
      ? {
          kind: "cells",
          bits: 32,
          groups: [[
            { kind: "phandle", label: "gpio13" },
            { kind: "integer", raw: "29", value: "29" },
            { kind: "integer", raw: "0", value: "0" }
          ]]
        }
      : {
          kind: "cells",
          bits: 32,
          groups: [[{ kind: "integer", raw: "1", value: "1" }]]
        },
    valueShapeSummary: definition.propertyKey === "gpio_int"
      ? "phandle-list · 32 bit · 3 cells"
      : "cell-array · 32 bit · 1 cell",
    schemaState: definition.governanceState === "blocked" ? "invalid" : "valid",
    policyState: "pass",
    mappingOpen: definition.governanceState === "attention",
    governanceState: definition.governanceState,
    effects: [],
    searchText: [
      definition.propertyKey,
      definition.driverModule,
      topologyPath,
      definition.rawValue,
      definition.governanceState
    ].join(" ").toLocaleLowerCase(),
    view,
    nodeEnablement: null,
    nodeEnablementNotice: null
  };
}

/**
 * TD-073 audited component seam: this presentational workbench accepts typed,
 * precomputed rows and callbacks, so its focused scenarios intentionally do
 * not assemble App ports or duplicate an IO repository.
 */
function renderWorkbench(overrides?: Partial<React.ComponentProps<typeof DtsParameterWorkbench>>) {
  const props: React.ComponentProps<typeof DtsParameterWorkbench> = {
    sourceRows,
    effectiveRows,
    sourceNodes,
    effectiveNodes,
    draftBindingIds: new Set(["binding-gpio-int"]),
    canEdit: true,
    onSelectBinding: vi.fn(),
    onEditBinding: vi.fn(),
    onCreateDraft: vi.fn().mockResolvedValue({ valid: true, diagnostics: [] }),
    ...overrides
  };
  return { ...render(<DtsParameterWorkbench {...props} />), props };
}

function visibleBindingRows(): HTMLElement[] {
  return screen.getAllByRole("row").filter((element) => element.dataset.bindingId);
}

function selectModuleDevice(moduleLabel: RegExp, deviceLabel: RegExp) {
  const moduleNode = screen.getByRole("treeitem", { name: moduleLabel });
  fireEvent.keyDown(moduleNode, { key: "ArrowRight" });
  return screen.getByRole("treeitem", { name: deviceLabel });
}

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, "", "/parameters");
});
afterEach(() => window.history.replaceState(null, "", "/"));

function paginationRows(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    ...effectiveRows[0]!,
    bindingId: `paged-${index + 1}`,
    propertyKey: `paged-${String(index + 1).padStart(4, "0")}`
  }));
}

it("shows partial selection and lets the keyboard select only draft bindings", async () => {
  const user = userEvent.setup();
  const draftBindingIds = new Set(effectiveRows.slice(0, 2).map(row => row.bindingId));
  const onSelectedBindingIdsChange = vi.fn();
  renderWorkbench({ draftBindingIds, selectedBindingIds: new Set([effectiveRows[0]!.bindingId]), onSelectedBindingIdsChange });
  const all = screen.getByRole("checkbox", { name: "全选已修改项" });
  expect(all).toBePartiallyChecked();
  all.focus();
  await user.keyboard("[Space]");
  expect(onSelectedBindingIdsChange).toHaveBeenCalledWith(draftBindingIds);
});

it("bounds the 4000-binding DTS fixture to 100 DOM rows", () => {
  const { container } = renderWorkbench({ effectiveRows: paginationRows(4000) });
  expect(container.querySelectorAll("[data-binding-id]")).toHaveLength(100);
});

it("pages DTS rows, keeps bulk selection across pages, and resets on search and tree filter", async () => {
  const rows = paginationRows(250);
  const { container } = renderWorkbench({ effectiveRows: rows, draftBindingIds: new Set(rows.map((row) => row.bindingId)) });
  const bindingRows = () => container.querySelectorAll<HTMLElement>("[data-binding-id]");
  const pager = within(screen.getByRole("navigation", { name: "参数分页" }));
  const header = within(screen.getAllByRole("rowgroup")[0]!);
  expect(bindingRows()).toHaveLength(100);
  fireEvent.click(header.getByRole("checkbox", { name: "全选已修改项" }));
  fireEvent.click(pager.getByRole("button", { name: "下一页" }));
  expect(pager.getByText("第 2 / 3 页")).toBeVisible();
  expect(within(bindingRows()[0]!).getByRole("checkbox")).toBeChecked();
  await selectControlOption(pager.getByRole("combobox", { name: "每页条数" }), "200");
  expect(bindingRows()).toHaveLength(200);
  fireEvent.click(pager.getByRole("button", { name: "下一页" }));
  fireEvent.change(screen.getByRole("searchbox", { name: "搜索 DTS 参数" }), { target: { value: "paged" } });
  expect(pager.getByText("第 1 / 2 页")).toBeVisible();
  fireEvent.click(pager.getByRole("button", { name: "下一页" }));
  fireEvent.click(screen.getByRole("treeitem", { name: /未分类 · sc8562/ }));
  expect(pager.getByText("第 1 / 2 页")).toBeVisible();
  fireEvent.click(pager.getByRole("button", { name: "下一页" }));
  fireEvent.click(header.getByRole("button", { name: "按参数名排序" }));
  expect(pager.getByText("第 1 / 2 页")).toBeVisible();
}, 20_000);

it("lands a DTS binding request on page two and opens its details", () => {
  const { container } = renderWorkbench({ effectiveRows: paginationRows(250), requestedBindingId: "paged-180" });
  expect(container.querySelector('[data-binding-id="paged-180"]')).toHaveAttribute("aria-selected", "true");
  expect(screen.getByText("第 2 / 3 页")).toBeInTheDocument();
  expect(screen.getByRole("dialog", { name: "paged-0180 · 参数详情" })).toBeInTheDocument();
});

it("re-renders only the affected DTS rows when details selection or draft status changes", () => {
  const rows = paginationRows(250);
  const reads = rows.map((row) => {
    const state = row.governanceState;
    const read = vi.fn(() => state);
    Object.defineProperty(row, "governanceState", { get: read });
    return read;
  });
  const props = { rows, canEdit: true, draftBindingIds: new Set<string>(), onSelectBinding: vi.fn() };
  const view = render(<DtsParameterWorkbenchTable {...props} selectedBindingId="paged-1" />);
  reads.forEach((read) => read.mockClear());
  view.rerender(<DtsParameterWorkbenchTable {...props} selectedBindingId="paged-2" />);
  expect(reads.flatMap((read, index) => read.mock.calls.length ? [index] : [])).toEqual([0, 1]);
  reads.forEach((read) => read.mockClear());
  view.rerender(<DtsParameterWorkbenchTable {...props} selectedBindingId="paged-2" draftBindingIds={new Set(["paged-3"])} />);
  expect(reads.flatMap((read, index) => read.mock.calls.length ? [index] : [])).toEqual([2]);
});

describe("DtsParameterWorkbench", () => {
  it("removes an acknowledged saved receipt when its server draft is removed", async () => {
    const view = renderWorkbench({ draftBindingIds: new Set(), pendingDrafts: [] });
    fireEvent.click(screen.getByRole("button", { name: /参数详情 gpio_int/ }));
    fireEvent.change(screen.getByLabelText("目标值"), { target: { value: "<&gpio13 30 0>" } });
    fireEvent.change(screen.getByLabelText("修改原因"), { target: { value: "调整引脚" } });
    fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
    await screen.findByText("草稿已保存，待提交审核。");
    const pending = {
      draftId: "draft-gpio", candidateRevisionId: "candidate-exact", projectId: "project-source",
      projectParameterBindingId: "binding-gpio-int", parameterSpecId: "spec-binding-gpio-int",
      rawText: "<&gpio13 30 0>", reason: "调整引脚", action: "set" as const,
      currentRawValue: "<&gpio13 29 0>", moduleName: "充电策略",
      writeTarget: { role: "project-overlay", propertyKey: "gpio_int" },
      overlayFileId: "overlay-exact", overlayFileName: "project-overlay.dts"
    };
    view.rerender(<DtsParameterWorkbench {...view.props} pendingDrafts={[pending]} draftBindingIds={new Set(["binding-gpio-int"])} />);
    fireEvent.click(screen.getByRole("button", { name: "关闭参数详情" }));
    view.rerender(<DtsParameterWorkbench {...view.props} pendingDrafts={[]} draftBindingIds={new Set()} />);
    fireEvent.click(screen.getByRole("button", { name: /参数详情 gpio_int/ }));
    expect(screen.getByLabelText("目标值")).toHaveValue("<&gpio13 29 0>");
    expect(screen.getByLabelText("修改原因")).toHaveValue("");
    expect(screen.getByRole("button", { name: "保存草稿" })).toBeDisabled();
    expect(screen.queryByText("已保存草稿 · 待提交")).not.toBeInTheDocument();
    expect(screen.getByText("当前生效配置")).toBeInTheDocument();
  });

  it("loads the selected binding's exact source file when locating it from the inspector", async () => {
    const loadPrimaryDtsSource = vi.fn().mockResolvedValue({ fileName: "board.dts", versionNumber: 3,
      text: Array.from({ length: 30 }, (_, index) => `line-${index + 1}`).join("\n") });
    renderWorkbench({ loadPrimaryDtsSource });
    fireEvent.click(screen.getByRole("button", { name: /参数详情 gpio_int/ }));
    fireEvent.mouseDown(screen.getByRole("tab", { name: "配置来源" }));
    fireEvent.click(screen.getByRole("button", { name: "在源码中定位" }));
    await waitFor(() => expect(loadPrimaryDtsSource).toHaveBeenCalledWith("board.dts"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(await within(screen.getByRole("tabpanel", { name: "DTS 源码" })).findByLabelText("DTS 源码")).toBeInTheDocument();
    expect(screen.getByText("board.dts")).toBeVisible();
  });

  it("uses one parameter entry without creating unsaved work just by opening it", () => {
    resetUnsavedParameterWork();
    renderWorkbench();
    const entry = screen.getByRole("button", { name: /参数详情 gpio_int/ });
    fireEvent.click(entry);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByLabelText("目标值")).toHaveValue("<&gpio13 29 0>");
    expect(unsavedParameterWorkCount()).toBe(0);
    expect(screen.queryByRole("button", { name: /^编辑 gpio_int/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存草稿" })).toBeDisabled();
  });

  it("keeps an open source location tied to its binding when the selected revision changes", async () => {
    const loadPrimaryDtsSource = vi.fn(async (fileName?: string) => ({ fileName: fileName!, text: fileName! }));
    const { props, rerender } = renderWorkbench({ revisionId: "first", loadPrimaryDtsSource });
    fireEvent.click(screen.getByRole("button", { name: /参数详情 gpio_int/ }));
    fireEvent.mouseDown(screen.getByRole("tab", { name: "配置来源" }));
    fireEvent.click(screen.getByRole("button", { name: "在源码中定位" }));
    await waitFor(() => expect(loadPrimaryDtsSource).toHaveBeenCalledWith("board.dts"));
    const nextRows = props.effectiveRows.map(row => ({ ...row, sourceFileName: "overlays/new.dtso" }));
    rerender(<DtsParameterWorkbench {...props} revisionId="second" effectiveRows={nextRows} />);
    await waitFor(() => expect(loadPrimaryDtsSource).toHaveBeenCalledWith("overlays/new.dtso"));
    rerender(<DtsParameterWorkbench {...props} revisionId="third" effectiveRows={[]} />);
    expect(await screen.findByText("当前配置修订没有此参数的已核实来源文件。")).toBeVisible();
    expect(loadPrimaryDtsSource).toHaveBeenCalledTimes(2);
  });

  it("preserves a real local edit across close, another parameter, and detail tabs", () => {
    resetUnsavedParameterWork();
    renderWorkbench();
    fireEvent.click(screen.getByRole("button", { name: /参数详情 gpio_int/ }));
    fireEvent.change(screen.getByLabelText("目标值"), { target: { value: "<&gpio13 30 0>" } });
    fireEvent.change(screen.getByLabelText("修改原因"), { target: { value: "调整引脚" } });
    expect(unsavedParameterWorkCount()).toBe(1);
    fireEvent.mouseDown(screen.getByRole("tab", { name: "变更历史" }));
    fireEvent.mouseDown(screen.getByRole("tab", { name: "配置" }));
    expect(screen.getByLabelText("目标值")).toHaveValue("<&gpio13 30 0>");
    fireEvent.click(screen.getByRole("button", { name: "关闭参数详情" }));
    fireEvent.click(screen.getByRole("button", { name: /参数详情 watchdog_time/ }));
    fireEvent.click(screen.getByRole("button", { name: "关闭参数详情" }));
    fireEvent.click(screen.getByRole("button", { name: /参数详情 gpio_int/ }));
    expect(screen.getByLabelText("目标值")).toHaveValue("<&gpio13 30 0>");
    expect(screen.getByLabelText("修改原因")).toHaveValue("调整引脚");
  });

  it("collapses the shared navigator without changing module scope, search or project URL", async () => {
    window.history.replaceState(null, "", "/parameters?project=atlas");
    renderWorkbench();
    fireEvent.click(screen.getByRole("treeitem", { name: /未分类 · sc8562/ }));
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索 DTS 参数" }), { target: { value: "watchdog" } });
    const href = window.location.href;
    expect(visibleBindingRows()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "收起模块导航" }));
    expect(window.location.href).toBe(href);
    expect(visibleBindingRows()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "展开模块导航" }));
    expect(screen.getByRole("treeitem", { name: /未分类 · sc8562/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("searchbox", { name: "搜索 DTS 参数" })).toHaveValue("watchdog");
  });
  it("shows the revision display name above the unchanged monospace key without replacing the binding description", () => {
    const displayName = "GPIO 中断配置的完整显示名称";
    renderWorkbench({
      effectiveRows: effectiveRows.map((item) => item.bindingId === "binding-gpio-int"
        ? { ...item, displayName, description: "项目中的展示描述" }
        : item),
    });
    const bindingRow = visibleBindingRows().find((item) => item.dataset.bindingId === "binding-gpio-int")!;
    const nameCell = bindingRow.querySelector('[data-label="参数名"]')!;
    const name = within(nameCell as HTMLElement).getByText(displayName);
    const key = within(nameCell as HTMLElement).getByText("gpio_int");
    expect(name.tagName).toBe("STRONG");
    expect(name).toHaveAttribute("title", displayName);
    expect(key.tagName).toBe("CODE");
    expect(key).toHaveAttribute("title", "gpio_int");
    expect(name.compareDocumentPosition(key) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(bindingRow.querySelector('[data-label="展示描述"]')).toHaveTextContent("项目中的展示描述");
    expect(within(nameCell as HTMLElement).getByTestId("draft-binding-gpio-int")).toBeVisible();
  });

  it("prefers the current head display name and finds it through workbench search", () => {
    renderWorkbench({ effectiveRows: [{ ...effectiveRows[0]!,
      displayName: "旧中断名称", currentDisplayName: "当前中断名称"
    }] });
    expect(screen.getByText("当前中断名称")).toHaveAttribute("title", "当前中断名称");
    expect(screen.queryByText("旧中断名称")).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索 DTS 参数" }), {
      target: { value: "当前中断名称" }
    });
    expect(visibleBindingRows()).toHaveLength(1);
  });

  it.each([undefined, null, "", "  ", "gpio_int", " gpio_int "])("shows only the key when the name is absent or duplicates it: %s", (displayName) => {
    renderWorkbench({ effectiveRows: [{ ...effectiveRows[0]!, displayName }] });
    const nameCell = visibleBindingRows()[0]!.querySelector('[data-label="参数名"]')!;
    expect(within(nameCell as HTMLElement).getAllByText("gpio_int")).toHaveLength(1);
    expect(nameCell.querySelector("code")).toHaveAttribute("title", "gpio_int");
    expect(nameCell.querySelector("strong")).toBeNull();
  });

  it("bounds long names, keys and node notices to two single-line groups with full tooltips", () => {
    const displayName = "很长的中文参数显示名称".repeat(8);
    const propertyKey = "vendor,very-long-property-key-".repeat(8);
    const notice = "所属节点不可达".repeat(8);
    renderWorkbench({ effectiveRows: [{ ...effectiveRows[0]!, displayName, propertyKey, nodeEnablementNotice: notice }] });
    const nameCell = visibleBindingRows()[0]!.querySelector('[data-label="参数名"]')!;
    expect(nameCell.children).toHaveLength(2);
    expect(within(nameCell as HTMLElement).getByText(displayName)).toHaveAttribute("title", displayName);
    expect(within(nameCell as HTMLElement).getByText(propertyKey)).toHaveAttribute("title", propertyKey);
    expect(nameCell.querySelector(".dts-parameter-workbench-table__enablement-notice")).toHaveAttribute("title", notice);
  });

  it("matches the display name as well as the unchanged key in the workbench search field", () => {
    renderWorkbench({
      effectiveRows: effectiveRows.map((item) => item.bindingId === "binding-gpio-int"
        ? { ...item, displayName: "GPIO 中断配置" }
        : item),
    });
    const search = screen.getByRole("searchbox", { name: "搜索 DTS 参数" });
    fireEvent.change(search, { target: { value: "中断配置" } });
    expect(visibleBindingRows().map((item) => item.dataset.bindingId)).toEqual(["binding-gpio-int"]);
    expect(within(visibleBindingRows()[0]!).getByText("GPIO 中断配置")).toBeVisible();
    fireEvent.change(search, { target: { value: "gpio_int" } });
    expect(visibleBindingRows().map((item) => item.dataset.bindingId)).toEqual(["binding-gpio-int"]);
    fireEvent.change(search, { target: { value: "未定义的参数名" } });
    expect(screen.getByText("当前筛选范围内没有参数。")).toBeVisible();
    fireEvent.change(search, { target: { value: "" } });
    expect(visibleBindingRows()).toHaveLength(effectiveRows.length);
  });

  it("shows every hydrated row on a fresh reload without inventing a module scope", () => {
    const view = renderWorkbench({ sourceRows: [], effectiveRows: [] });
    const partialRows = effectiveRows.filter((row) => row.driverModule === "sc8562");
    view.rerender(<DtsParameterWorkbench {...view.props} effectiveRows={partialRows} />);
    expect(visibleBindingRows()).toHaveLength(2);
    expect(new URL(window.location.href).searchParams.has("moduleNode")).toBe(false);
    expect(screen.queryByRole("treeitem", { selected: true })).not.toBeInTheDocument();

    view.rerender(<DtsParameterWorkbench {...view.props} sourceRows={sourceRows} effectiveRows={effectiveRows} />);
    expect(visibleBindingRows()).toHaveLength(4);
    expect(new URL(window.location.href).searchParams.has("moduleNode")).toBe(false);
    expect(screen.queryByRole("treeitem", { selected: true })).not.toBeInTheDocument();
    view.unmount();

    renderWorkbench();
    expect(visibleBindingRows()).toHaveLength(4);
    expect(new URL(window.location.href).searchParams.has("moduleNode")).toBe(false);
    expect(screen.getByRole("tab", { name: "参数列表" })).toHaveAttribute("aria-selected", "true");
  });

  it("keeps a URL-selected module through loading and restores its subtree after reload", () => {
    window.history.replaceState(null, "", "/parameters?moduleNode=module%3Adriver%3Asc8562");
    const view = renderWorkbench({
      sourceRows: sourceRows.filter((row) => row.driverModule !== "sc8562"),
      effectiveRows: effectiveRows.filter((row) => row.driverModule !== "sc8562")
    });
    expect(new URL(window.location.href).searchParams.get("moduleNode")).toBe("module:driver:sc8562");
    view.rerender(<DtsParameterWorkbench {...view.props} sourceRows={sourceRows} effectiveRows={effectiveRows} />);
    expect(screen.getByRole("treeitem", { name: /未分类 · sc8562/ })).toHaveAttribute("aria-selected", "true");
    expect(visibleBindingRows()).toHaveLength(2);
    view.unmount();
    renderWorkbench();
    const selected = screen.getByRole("treeitem", { name: /未分类 · sc8562/ });
    expect(selected).toHaveAttribute("aria-selected", "true");
    fireEvent.click(selected);
    expect(visibleBindingRows()).toHaveLength(4);
    expect(new URL(window.location.href).searchParams.has("moduleNode")).toBe(false);
  });

  it("exposes scoped mature-workbench regions for topology, list and current edits", () => {
    renderWorkbench({
      currentEdits: <div data-testid="current-edits-slot">当前已修改</div>
    });

    const workbench = screen.getByRole("region", { name: "DTS 参数工作台" });
    expect(workbench).toHaveClass("dts-parameter-workbench");
    expect(within(workbench).getByRole("region", { name: "模块导航" })).toHaveAttribute(
      "aria-label",
      "模块导航"
    );
    expect(workbench.querySelector(".dts-workbench-list")).toHaveAttribute(
      "aria-label",
      "DTS 参数列表"
    );
    expect(workbench.querySelector(".dts-draft-tray")).toHaveAttribute(
      "aria-label",
      "本轮已修改"
    );
    expect(workbench.querySelectorAll("svg").length).toBeGreaterThan(5);
  });

  it("keeps the responsive visual contract scoped to the DTS workbench", () => {
    const styles = readStylesheet("src/styles.css");
    const layoutStyles = readStylesheet("src/components/layout/navigator-workbench.css");

    [
      ".dts-parameter-workbench",
      ".dts-workbench-topology",
      ".dts-draft-tray"
    ].forEach((selector) => expect(hasRule(styles, selector)).toBe(true));
    [1200, 820, 480].forEach((width) => {
      expect(hasAtRule(styles, `@media (max-width: ${width}px)`)).toBe(true);
    });
    expect(
      allSelectors(styles).some(
        (selector) => selector.startsWith(".dts-parameter-workbench") && selector.includes(":focus-visible")
      )
    ).toBe(true);

    expect(hasRule(layoutStyles, ".navigator-workbench__task.dts-workbench-list")).toBe(true);
    expect(declarationsFor(styles, ":root")["--navigator-workbench-pane-height"]).toBe("min(670px, calc(100vh - 230px))");
    expect(declarationFor(layoutStyles, ".navigator-workbench__task.dts-workbench-list", "height")).toBe(
      "var(--navigator-workbench-pane-height)"
    );
    expect(declarationFor(styles, ".dts-parameter-workbench", "--dts-workbench-muted")).toBe(
      "var(--dts-palette-muted)"
    );
    expect(declarationFor(styles, ":root", "--dts-palette-muted")).toBe("#52657d");
  });

  it("renders module-first headers and module navigator by default", () => {
    renderWorkbench();

    const workbench = screen.getByRole("region", { name: "DTS 参数工作台" });
    expect(within(workbench).getByRole("searchbox", { name: "搜索 DTS 参数" })).toBeVisible();
    expect(screen.getByRole("tree", { name: "业务模块树" })).toBeInTheDocument();
    const headers = within(workbench).getAllByRole("columnheader").map((header) => header.textContent);
    expect(headers).toEqual([
      expect.stringContaining(""),
      expect.stringContaining("参数名"),
      expect.stringContaining("所属模块"),
      "器件 / 驱动",
      expect.stringContaining("当前值"),
      expect.stringContaining("重要性"),
      "操作"
    ]);
    expect(headers[0]).toContain(""); // checkbox column
    expect(visibleBindingRows()).toHaveLength(4);
  });

  it("omits the legacy parameter count and debugging handoff from the parameter toolbar", () => {
    renderWorkbench({ projectId: "project-1" });

    const workbench = screen.getByRole("region", { name: "DTS 参数工作台" });
    expect(within(workbench).queryByText(/显示\s+\d+\s*\/\s*\d+\s*个参数/)).not.toBeInTheDocument();
    expect(within(workbench).queryByRole("button", { name: /带到参数调试/ })).not.toBeInTheDocument();
    expect(within(workbench).getByRole("searchbox", { name: "搜索 DTS 参数" })).toBeVisible();
    const modes = within(workbench).getByRole("tablist", { name: "结果模式" });
    const list = within(modes).getByRole("tab", { name: "参数列表", selected: true });
    expect(within(modes).getByRole("tab", { name: "DTS 源码", selected: false })).toBeInTheDocument();
    expect(list).toHaveAttribute("aria-controls", screen.getByRole("tabpanel", { name: "参数列表" }).id);
  });

  it("shows each parameter display description as a dedicated list column", () => {
    const describedRows = effectiveRows.map((item, index) => ({
      ...item,
      description: index === 0 ? "SC8562 中断 GPIO 展示描述。" : null
    }));
    renderWorkbench({ effectiveRows: describedRows });

    const workbench = screen.getByRole("region", { name: "DTS 参数工作台" });
    expect(within(workbench).getByRole("columnheader", { name: "展示描述" })).toBeInTheDocument();
    const describedRow = within(workbench).getByRole("row", { name: /gpio_int/ });
    expect(within(describedRow).getByRole("cell", { name: /SC8562 中断 GPIO 展示描述/ })).toBeInTheDocument();
    const emptyDescriptionRow = within(workbench).getByRole("row", { name: /watchdog_time/ });
    expect(within(emptyDescriptionRow).getByRole("cell", { name: "—" })).toHaveAttribute("data-label", "展示描述");
  });

  it("hides an all-empty description column, including after filtering the current result", () => {
    renderWorkbench({ effectiveRows: effectiveRows.map((item, index) => ({
      ...item, description: index === 0 ? "中断说明" : "  "
    })) });
    expect(screen.getByRole("columnheader", { name: "展示描述" })).toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索 DTS 参数" }), {
      target: { value: "watchdog_time" }
    });
    expect(screen.queryByRole("columnheader", { name: "展示描述" })).not.toBeInTheDocument();
    expect(document.querySelector('[data-label="展示描述"]')).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索 DTS 参数" }), {
      target: { value: "" }
    });
    expect(screen.getByRole("columnheader", { name: "展示描述" })).toBeInTheDocument();
  });

  it("searches precomputed semantic search text and clears the query back to the full result", () => {
    renderWorkbench();

    fireEvent.change(screen.getByRole("searchbox", { name: "搜索 DTS 参数" }), {
      target: { value: "gpio13" }
    });

    expect(visibleBindingRows()).toHaveLength(1);
    expect(visibleBindingRows()[0]).toHaveAttribute("data-binding-id", "binding-gpio-int");

    fireEvent.change(screen.getByRole("searchbox", { name: "搜索 DTS 参数" }), {
      target: { value: "" }
    });
    expect(screen.getByRole("searchbox", { name: "搜索 DTS 参数" })).toHaveValue("");
    expect(visibleBindingRows()).toHaveLength(4);
  });

  it("filters by the selected module subtree using binding identity", () => {
    renderWorkbench();

    const moduleNode = screen.getByRole("treeitem", { name: /未分类 · sc8562/ });
    fireEvent.click(moduleNode);

    expect(visibleBindingRows().map((element) => element.dataset.bindingId)).toEqual([
      "binding-gpio-int",
      "binding-watchdog"
    ]);
    expect(screen.queryByText("rx_fod_cond")).not.toBeInTheDocument();
  });

  it("shows per-instance device nodes under each module navigator root", () => {
    renderWorkbench();

    const moduleNode = screen.getByRole("treeitem", { name: /未分类 · sc8562/ });
    fireEvent.keyDown(moduleNode, { key: "ArrowRight" });
    expect(screen.getByRole("treeitem", { name: /sc8562@6E/ })).toBeInTheDocument();
  });

  it("keeps module filter scoped to parameters mode and does not filter the DTS source pane", async () => {
    const loadPrimaryDtsSource = vi.fn().mockResolvedValue({
      fileName: "aurora-board.dts",
      versionNumber: 2,
      text: "/ {\n  board_id = \"aurora\";\n};"
    });
    renderWorkbench({ loadPrimaryDtsSource });

    const moduleNode = screen.getByRole("treeitem", { name: /未分类 · sc8562/ });
    fireEvent.click(moduleNode);
    expect(visibleBindingRows()).toHaveLength(2);

    fireEvent.mouseDown(screen.getByRole("tab", { name: "DTS 源码" }));
    await waitFor(() => expect(loadPrimaryDtsSource).toHaveBeenCalled());
    expect(within(screen.getByRole("tabpanel", { name: "DTS 源码" })).getByLabelText("DTS 源码")).toBeInTheDocument();
    expect(screen.queryByRole("row", { name: /gpio_int/ })).not.toBeInTheDocument();
    expect(screen.getByRole("tree", { name: "业务模块树" })).toBeInTheDocument();
  });

  it("treats a stale selected module node as unselected when module tree data refreshes", () => {
    const { props, rerender } = renderWorkbench();
    fireEvent.click(screen.getByRole("treeitem", { name: /未分类 · sc8562/ }));
    expect(visibleBindingRows()).toHaveLength(2);

    const refreshedRows = effectiveRows.filter((row) => row.driverModule !== "sc8562");
    rerender(<DtsParameterWorkbench {...props} effectiveRows={refreshedRows} />);
    expect(visibleBindingRows()).toHaveLength(2);

    rerender(<DtsParameterWorkbench {...props} />);
    expect(visibleBindingRows()).toHaveLength(4);
  });

  it("filters the list with the 所属模块 ColumnFilter instead of sorting", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    expect(screen.queryByRole("button", { name: "按所属模块排序" })).not.toBeInTheDocument();
    const trigger = screen.getByRole("button", { name: "筛选所属模块" });
    await user.click(trigger);

    const menu = screen.getByRole("group", { name: "所属模块筛选" });
    await user.click(within(menu).getByRole("checkbox", { name: "未分类 · sc8562" }));

    expect(visibleBindingRows().map((element) => element.dataset.bindingId)).toEqual([
      "binding-gpio-int",
      "binding-watchdog"
    ]);
    expect(trigger).toHaveClass("active");
    expect(trigger).toHaveTextContent("1");

    await user.click(within(menu).getByRole("checkbox", { name: "未分类 · mt5788" }));
    expect(visibleBindingRows()).toHaveLength(3);
    expect(trigger).toHaveTextContent("2");

    await user.click(within(menu).getByRole("button", { name: "清除" }));
    expect(visibleBindingRows()).toHaveLength(4);
  });

  it("selects a registered business module and includes its descendant rows", async () => {
    const user = userEvent.setup();
    renderWorkbench({
      moduleRegistry: {
        modules: [
          {
            id: "business-power",
            name: "电源",
            parentId: null,
            sortOrder: 1,
            description: "",
            scope: "",
            importance: "medium",
            kind: "business",
            origin: "curated",
            sourceKey: null,
            effectiveImportance: "medium",
            parameterCount: 3,
            definitionCount: 3
          },
          {
            id: "driver:sc8562",
            name: "sc8562",
            parentId: "business-power",
            sortOrder: 2,
            description: "",
            scope: "",
            importance: "medium",
            kind: "driver-group",
            origin: "auto",
            sourceKey: null,
            effectiveImportance: "medium",
            parameterCount: 2,
            definitionCount: 2
          },
          {
            id: "driver:sensor",
            name: "sensor",
            parentId: "business-power",
            sortOrder: 3,
            description: "",
            scope: "",
            importance: "medium",
            kind: "node-type",
            origin: "auto",
            sourceKey: null,
            effectiveImportance: "medium",
            parameterCount: 1,
            definitionCount: 1
          },
          {
            id: "driver:mt5788",
            name: "mt5788",
            parentId: null,
            sortOrder: 4,
            description: "",
            scope: "",
            importance: "medium",
            kind: "driver-group",
            origin: "auto",
            sourceKey: null,
            effectiveImportance: "medium",
            parameterCount: 1,
            definitionCount: 1
          }
        ],
        mappings: []
      }
    });

    await user.click(screen.getByRole("button", { name: "筛选所属模块" }));
    const menu = screen.getByRole("group", { name: "所属模块筛选" });
    const powerModule = within(menu).getByRole("treeitem", { name: "电源" });
    await user.click(within(powerModule).getByRole("button", { name: "展开" }));
    expect(within(menu).queryByText("电源 / sc8562")).not.toBeInTheDocument();
    await user.click(within(menu).getByRole("checkbox", { name: "电源" }));

    expect(visibleBindingRows().map((element) => element.dataset.bindingId)).toEqual([
      "binding-gpio-int",
      "binding-watchdog",
      "binding-sensor-limit"
    ]);
  });

  it("reserves the table budget with a bounded shared navigator independent of long module names", () => {
    const tokens = declarationsFor(readStylesheet("src/styles.css"), ":root");
    expect(tokens["--navigator-workbench-navigator-width"]).toBe("18rem");
    expect(declarationFor(readStylesheet("src/components/layout/navigator-workbench.css"), ".navigator-workbench__body", "grid-template-columns"))
      .toBe("min(var(--navigator-workbench-navigator-width), var(--navigator-workbench-navigator-cap)) minmax(0, 1fr)");
  });

  it("reserves one shared detail-action track in header and rows, with or without draft selection", () => {
    const styles = readStylesheet("src/styles.css");
    const tokens = declarationsFor(styles, ":root");
    expect(tokens["--dts-workbench-table-min-width"]).toBe("680px");
    expect(tokens["--dts-workbench-scrollbar-width"]).toBe("var(--space-3)");
    expect(tokens["--space-3"]).toBe("12px");
    expect(tokens["--space-8"]).toBe("32px");
    expect(tokens["--space-1"]).toBe("4px");
    expect(tokens["--space-16"]).toBe("64px");
    expect(tokens["--dts-workbench-table-columns"]).toBe(
      "calc(var(--space-8) + var(--space-1)) var(--dts-workbench-table-columns-without-selection)"
    );
    expect(tokens["--dts-workbench-table-columns-without-selection"]).toBe(
      "minmax(0, .9fr) minmax(0, 1.2fr) minmax(0, .9fr) minmax(0, 1.15fr) calc(var(--space-16) + var(--space-1)) var(--dts-workbench-table-actions-width)"
    );
    for (const columns of ["--dts-workbench-table-columns", "--dts-workbench-table-columns-without-selection"]) {
      expect(tokens[columns].replace(
        "var(--dts-workbench-table-columns-without-selection)",
        tokens["--dts-workbench-table-columns-without-selection"]
      )).toMatch(/var\(--dts-workbench-table-actions-width\)$/);
    }
    expect(tokens["--dts-workbench-table-actions-width"])
      .toBe("var(--space-10)");
  });

  it("renders importance as the primary column and only surfaces anomaly governance badges", () => {
    renderWorkbench();

    expect(screen.getByRole("button", { name: "按重要性排序" })).toBeInTheDocument();
    expect(screen.getAllByLabelText("重要性：中")).toHaveLength(4);
    expect(screen.queryByLabelText("治理状态：valid")).not.toBeInTheDocument();
    expect(screen.getByLabelText("治理状态：attention")).toBeInTheDocument();
    expect(screen.getByLabelText("治理状态：blocked")).toBeInTheDocument();
    expect(screen.getByTestId("draft-binding-gpio-int")).toHaveTextContent("草稿");
    expect(screen.queryByRole("combobox", { name: "治理状态" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "重要性" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "清除全部筛选" })).not.toBeInTheDocument();
  });

  it("keeps module navigator and shows DTS source in tech view", async () => {
    const loadPrimaryDtsSource = vi.fn().mockResolvedValue({
      fileName: "aurora-board.dts",
      versionNumber: 2,
      text: "/ {\n  board_id = \"aurora\";\n};"
    });
    renderWorkbench({ loadPrimaryDtsSource });

    expect(screen.getByRole("tree", { name: "业务模块树" })).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "DTS 源码" }));

    await waitFor(() => expect(loadPrimaryDtsSource).toHaveBeenCalled());
    expect(screen.getByRole("tree", { name: "业务模块树" })).toBeInTheDocument();
    expect(screen.queryByRole("tree", { name: "生效 DTS 拓扑" })).not.toBeInTheDocument();
    expect(within(screen.getByRole("tabpanel", { name: "DTS 源码" })).getByLabelText("DTS 源码")).toBeInTheDocument();
  });

  it("always exposes details while canEdit only controls the edit entry", () => {
    const onSelectBinding = vi.fn();
    const onEditBinding = vi.fn();
    renderWorkbench({ canEdit: false, onSelectBinding, onEditBinding });

    fireEvent.click(screen.getByRole("button", {
      name: "参数详情 gpio_int（未分类 · sc8562 · sc8562@6E · sc8562）"
    }));
    expect(onSelectBinding).toHaveBeenCalledWith("binding-gpio-int");
    expect(screen.queryByRole("button", { name: /编辑 gpio_int/ })).not.toBeInTheDocument();
    expect(document.querySelector('[data-binding-id="binding-gpio-int"]')).toHaveAttribute("aria-selected", "true");
  });

  it("selects an exact Binding deep link after rows load", async () => {
    const { props } = renderWorkbench({ projectId: "aurora", requestedBindingId: "binding-watchdog", canEdit: false });

    await waitFor(() => expect(document.querySelector('[data-binding-id="binding-watchdog"]'))
      .toHaveAttribute("aria-selected", "true"));
    expect(props.onSelectBinding).toHaveBeenCalledWith("binding-watchdog");
  });

  it("opens the selected semantic binding in the read-only detail dialog", () => {
    renderWorkbench({ canEdit: false });

    fireEvent.click(screen.getByRole("button", {
      name: "参数详情 gpio_int（未分类 · sc8562 · sc8562@6E · sc8562）"
    }));

    const dialog = screen.getByRole("dialog", { name: "gpio_int · 参数详情" });
    expect(within(dialog).getByRole("heading", { name: "参数定义" })).toBeInTheDocument();
    expect(within(dialog).queryByRole("heading", { name: "类型化编辑" })).not.toBeInTheDocument();
    expect(within(dialog).queryByText("来源链")).not.toBeInTheDocument();
    expect(within(dialog).queryByText("技术身份")).not.toBeInTheDocument();
  });

  it("loads peers only on the first visit to the comparison tab", async () => {
    const loadBindingCompare = vi.fn().mockResolvedValue([
      {
        projectId: "project-aurora",
        projectName: "Aurora",
        rawValue: "<1>",
        moduleName: "充电策略",
        driverModule: "sc8562"
      }
    ]);
    renderWorkbench({ canEdit: false, loadBindingCompare, projectId: "project-source" });

    fireEvent.click(screen.getByRole("button", {
      name: "参数详情 gpio_int（未分类 · sc8562 · sc8562@6E · sc8562）"
    }));

    expect(loadBindingCompare).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "gpio_int · 参数详情" });
    fireEvent.mouseDown(within(dialog).getByRole("tab", { name: "跨项目对比" }));
    expect(await within(dialog).findByRole("combobox", { name: "对比目标配置实例" })).toBeInTheDocument();
    expect(loadBindingCompare).toHaveBeenCalledWith("binding-gpio-int");
    fireEvent.mouseDown(within(dialog).getByRole("tab", { name: "配置" }));
    fireEvent.mouseDown(within(dialog).getByRole("tab", { name: "跨项目对比" }));
    expect(loadBindingCompare).toHaveBeenCalledOnce();
    expect(within(dialog).getByText("项目概览")).toBeInTheDocument();
  });

  it("requests the selected canonical definition revision with both identities", async () => {
    const loadParameterSpec = vi.fn().mockResolvedValue({
      id: "spec-binding-gpio-int",
      organizationId: null,
      sourceKind: "dts",
      specificationKey: "gpio_int",
      propertyKey: "gpio_int",
      driverModule: "sc8562",
      lifecycle: "active",
      currentVersionId: "spec-version-binding-gpio-int",
      currentVersion: 1,
      valueShape: null,
      compatiblePatterns: null,
      attributionModules: [],
      displayName: "GPIO 中断",
      description: null,
      schemaDefault: null,
      exampleValue: null,
      schemaNamespace: null,
      units: null,
      constraints: null,
      documentation: "canonical",
      policyTarget: null
    });
    const canonicalRows = effectiveRows.map((item) => item.bindingId === "binding-gpio-int"
      ? {
          ...item,
          definitionId: "definition-gpio-int",
          effectiveRevisionId: "effective-revision-gpio-int"
        }
      : item);
    const { props, rerender } = renderWorkbench({ canEdit: false, effectiveRows: canonicalRows, loadParameterSpec });

    fireEvent.click(screen.getByRole("button", {
      name: "参数详情 gpio_int（未分类 · sc8562 · sc8562@6E · sc8562）"
    }));

    await waitFor(() => expect(loadParameterSpec).toHaveBeenCalledWith(
      "definition-gpio-int",
      "effective-revision-gpio-int",
      "gpio_int"
    ));
    // Refreshing other bindings does not invalidate the selected definition.
    rerender(<DtsParameterWorkbench {...props} effectiveRows={canonicalRows.map((item) => ({ ...item }))} />);
    expect(loadParameterSpec).toHaveBeenCalledTimes(1);
    rerender(<DtsParameterWorkbench {...props} effectiveRows={canonicalRows.map((item) =>
      item.bindingId === "binding-gpio-int" ? { ...item, effectiveRevisionId: "revision-next" } : item
    )} />);
    await waitFor(() => expect(loadParameterSpec).toHaveBeenLastCalledWith(
      "definition-gpio-int", "revision-next", "gpio_int"
    ));
  });

  it("surfaces canonical detail failures and retries the exact revision request", async () => {
    const loadParameterSpec = vi.fn()
      .mockRejectedValueOnce(new Error("definition revision unavailable"))
      .mockResolvedValueOnce({
        definitionId: "definition-gpio-int",
        revisionId: "revision-3",
        revisionNumber: 3,
        propertyKey: "gpio_int",
        contentDigest: "sha256:revision-3",
        displayName: "GPIO 中断（修订 3）",
        valueShape: { kind: "json-schema", schema: { type: "string" } },
        constraints: { kind: "none" },
        documentation: "精确修订 3 的说明。",
        unit: "mA",
        catalogReleaseId: "release-3"
      });
    const user = userEvent.setup();
    renderWorkbench({ canEdit: false, loadParameterSpec });

    await user.click(screen.getByRole("button", {
      name: "参数详情 gpio_int（未分类 · sc8562 · sc8562@6E · sc8562）"
    }));

    const detail = await screen.findByRole("dialog", { name: "gpio_int · 参数详情" });
    await waitFor(() => expect(within(detail).getByRole("alert", { name: "规格详情加载失败" })).toBeInTheDocument());
    await user.click(within(detail).getByRole("button", { name: "重试规格详情" }));

    await waitFor(() => {
      expect(loadParameterSpec).toHaveBeenCalledTimes(2);
      expect(within(detail).getByText("精确修订 3 的说明。")).toBeInTheDocument();
    });
  });

  it("shows history and compare failures with independent retry actions", async () => {
    const loadBindingHistory = vi.fn()
      .mockRejectedValueOnce(new Error("history failed"))
      .mockResolvedValueOnce([{
        id: "history-1",
        changedAt: "2026-09-23T01:00:00.000Z",
        fromRawValue: "<0>",
        toRawValue: "<1>"
      }]);
    const loadBindingCompare = vi.fn()
      .mockRejectedValueOnce(new Error("compare failed"))
      .mockResolvedValueOnce([{
        bindingId: "binding-nebula-gpio-int",
        projectId: "project-nebula",
        projectName: "Nebula",
        rawValue: "<2>"
      }]);
    const user = userEvent.setup();
    renderWorkbench({ canEdit: false, loadBindingHistory, loadBindingCompare });

    await user.click(screen.getByRole("button", {
      name: "参数详情 gpio_int（未分类 · sc8562 · sc8562@6E · sc8562）"
    }));

    const detail = await screen.findByRole("dialog", { name: "gpio_int · 参数详情" });
    expect(loadBindingHistory).not.toHaveBeenCalled();
    await user.click(within(detail).getByRole("tab", { name: "变更历史" }));
    await waitFor(() => expect(within(detail).getByRole("alert", { name: "历史加载失败" })).toBeInTheDocument());
    await user.click(within(detail).getByRole("button", { name: "重试历史" }));
    await waitFor(() => expect(within(detail).getByText("<1>")).toBeInTheDocument());
    await user.click(within(detail).getByRole("tab", { name: "跨项目对比" }));
    await waitFor(() => expect(within(detail).getByRole("alert", { name: "对比加载失败" })).toBeInTheDocument());
    await user.click(within(detail).getByRole("button", { name: "重试对比" }));

    await waitFor(() => {
      expect(loadBindingHistory).toHaveBeenCalledTimes(2);
      expect(loadBindingCompare).toHaveBeenCalledTimes(2);
      expect(within(detail).getByRole("combobox", { name: "对比目标配置实例" })).toBeInTheDocument();
    });
  });

  it("seeds the local draft bag from a compare peer target value", async () => {
    const user = userEvent.setup();
    const loadBindingCompare = vi.fn().mockResolvedValue([
      {
        projectId: "project-aurora",
        projectName: "Aurora",
        rawValue: "<99>",
        moduleName: "充电策略"
      }
    ]);
    renderWorkbench({ loadBindingCompare, projectId: "project-source" });

    await user.click(screen.getByRole("button", {
      name: "参数详情 gpio_int（未分类 · sc8562 · sc8562@6E · sc8562）"
    }));
    await user.click(screen.getByRole("tab", { name: "跨项目对比" }));
    await waitFor(() => expect(loadBindingCompare).toHaveBeenCalled());
    await user.click(await screen.findByRole("button", { name: "使用该项目配置加入草稿" }));

    const draftDialog = screen.getByRole("dialog", { name: "gpio_int · 参数详情" });
    expect(within(draftDialog).getByRole("textbox", { name: "目标值" })).toHaveValue("<99>");
    expect(within(draftDialog).getByRole("textbox", { name: "修改原因" })).toHaveValue(
      "参考 Aurora 当前配置生成草稿"
    );
  });

  it("keeps editing inside the same detail dialog with keyboard-accessible fields", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await user.click(screen.getByRole("button", {
      name: "参数详情 gpio_int（未分类 · sc8562 · sc8562@6E · sc8562）"
    }));

    const dialog = screen.getByRole("dialog", { name: "gpio_int · 参数详情" });
    expect(within(dialog).getByRole("textbox", { name: "目标值" })).toBeEnabled();
    expect(within(dialog).getByRole("button", { name: "保存草稿" })).toBeDisabled();
  });

  it("closes only the selected binding and restores the opener without clearing filters or draft identity", async () => {
    const user = userEvent.setup();
    renderWorkbench();
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索 DTS 参数" }), {
      target: { value: "gpio13" }
    });
    const opener = screen.getByRole("button", {
      name: "参数详情 gpio_int（未分类 · sc8562 · sc8562@6E · sc8562）"
    });

    await user.click(opener);
    await user.click(within(screen.getByRole("dialog", { name: "gpio_int · 参数详情" }))
      .getByRole("button", { name: "关闭参数详情" }));

    await waitFor(() => expect(opener).toHaveFocus());
    expect(screen.queryByRole("dialog", { name: "gpio_int · 参数详情" })).not.toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: "搜索 DTS 参数" })).toHaveValue("gpio13");
    expect(screen.getByTestId("draft-binding-gpio-int")).toHaveTextContent("草稿");
    expect(visibleBindingRows()).toHaveLength(1);
  });

  it("does not render an inert edit action when its handler is absent", () => {
    renderWorkbench({ canEdit: true, onEditBinding: undefined });

    expect(screen.getByRole("button", { name: /参数详情 gpio_int/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /编辑 gpio_int/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /继续编辑 gpio_int/ })).not.toBeInTheDocument();
  });

  it("disambiguates repeated property actions and names draft actions as continue editing", () => {
    const secondNode = effectiveNode(
      "effective-sc8562-secondary",
      "logical-sc8562-secondary",
      "logical-i2c",
      "sc8562",
      "6F",
      "sc8562"
    );
    const secondGpioRow: DtsParameterWorkbenchRow = {
      ...effectiveRows[0],
      bindingId: "binding-gpio-int-secondary",
      parameterSpecId: "spec-gpio-int-secondary",
      parameterSpecVersionId: "spec-version-gpio-int-secondary",
      logicalNodeId: "logical-sc8562-secondary",
      instanceName: "sc8562@6F",
      topologyNodeId: secondNode.id,
      topologyPath: "/amba/i2c@FDF5E000/sc8562@6F",
      rawValue: "<&gpio14 30 0>"
    };
    renderWorkbench({
      effectiveRows: [...effectiveRows, secondGpioRow],
      effectiveNodes: [...effectiveNodes, secondNode]
    });

    expect(screen.getByRole("button", {
      name: "参数详情 gpio_int（未分类 · sc8562 · sc8562@6E · sc8562）"
    })).toBeInTheDocument();
    expect(screen.getByRole("button", {
      name: "参数详情 gpio_int（未分类 · sc8562 · sc8562@6F · sc8562）"
    })).toBeInTheDocument();
    expect(screen.getByTestId("draft-binding-gpio-int")).toHaveTextContent("草稿");
    expect(screen.getByRole("button", { name: "参数详情 gpio_int（未分类 · sc8562 · sc8562@6E · sc8562）" })).toHaveAttribute("title", "查看并继续编辑草稿");
    expect(screen.queryByRole("button", { name: /^编辑 gpio_int/ })).not.toBeInTheDocument();
  });

  it("uses neutral row/card and navigator containers without accessibility violations", async () => {
    const { container } = renderWorkbench();
    const workbench = screen.getByRole("region", { name: "DTS 参数工作台" });

    expect(within(workbench).queryByRole("complementary")).not.toBeInTheDocument();
    expect(visibleBindingRows().every((rowElement) => rowElement.tagName === "DIV")).toBe(true);
    const results = await axe.run(container, {
      rules: { "color-contrast": { enabled: false } }
    });
    expect(results.violations).toEqual([]);
  });

  it("uses the binding id as row identity and never renders legacy recommendation vocabulary", () => {
    renderWorkbench();

    for (const element of visibleBindingRows()) {
      expect(element.dataset.bindingId).toMatch(/^binding-/);
    }
    expect(screen.queryByText(/推荐值|recommendedValue/i)).not.toBeInTheDocument();
  });

  it("focuses the smallest positive sourceLine when a module is selected in tech view", async () => {
    const rowsWithLines = effectiveRows.map((entry) => {
      if (entry.bindingId === "binding-gpio-int") return { ...entry, sourceFileName: "aurora-board.dts", sourceLine: 12 };
      if (entry.bindingId === "binding-watchdog") return { ...entry, sourceFileName: "aurora-board.dts", sourceLine: 8 };
      return { ...entry, sourceFileName: "aurora-board.dts" };
    });
    const loadPrimaryDtsSource = vi.fn().mockResolvedValue({
      fileName: "aurora-board.dts",
      versionNumber: 2,
      text: Array.from({ length: 20 }, (_, index) => `line-${index + 1}`).join("\n")
    });
    const { container } = renderWorkbench({ effectiveRows: rowsWithLines, loadPrimaryDtsSource });

    fireEvent.mouseDown(screen.getByRole("tab", { name: "DTS 源码" }));
    await waitFor(() => expect(loadPrimaryDtsSource).toHaveBeenCalled());
    await waitFor(() => {
      expect(within(screen.getByRole("tabpanel", { name: "DTS 源码" })).getByLabelText("DTS 源码")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("treeitem", { name: /未分类 · sc8562/ }));
    expect(container.querySelector('[data-line="8"]')).toHaveClass("is-focused");
  });

  it("shows module jump status when the selected module has no sourceLine", async () => {
    const rowsWithoutLines = effectiveRows.map((entry) => ({ ...entry, sourceLine: null }));
    const loadPrimaryDtsSource = vi.fn().mockResolvedValue({
      fileName: "aurora-board.dts",
      versionNumber: 1,
      text: "/ { };"
    });
    renderWorkbench({ effectiveRows: rowsWithoutLines, loadPrimaryDtsSource });

    fireEvent.mouseDown(screen.getByRole("tab", { name: "DTS 源码" }));
    await waitFor(() => expect(loadPrimaryDtsSource).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("treeitem", { name: /未分类 · sc8562/ }));

    expect(screen.getByRole("status", { name: "源码查找状态" })).toHaveTextContent("当前模块暂无源码行定位");
  });

  it("does not show DTS file meta in the header actions", async () => {
    const loadPrimaryDtsSource = vi.fn().mockResolvedValue({
      fileName: "aurora-board.dts",
      versionNumber: 2,
      text: "/ { };"
    });
    renderWorkbench({ loadPrimaryDtsSource });

    fireEvent.mouseDown(screen.getByRole("tab", { name: "DTS 源码" }));
    await waitFor(() => expect(loadPrimaryDtsSource).toHaveBeenCalled());

    const downloadButton = await screen.findByRole("button", { name: "下载 DTS" });
    expect(downloadButton).not.toBeDisabled();
    const headerActions = downloadButton.closest('[aria-label="工作台操作"]') as HTMLElement;
    expect(within(headerActions).queryByText("aurora-board.dts · v2")).not.toBeInTheDocument();
    expect(screen.queryByText("aurora-board.dts · v2")).not.toBeInTheDocument();
  });

  it("surfaces the loadPrimaryDtsSource rejection message in tech view", async () => {
    const loadPrimaryDtsSource = vi.fn().mockRejectedValue(
      new Error("未找到可用的项目主 DTS 文件")
    );
    renderWorkbench({ loadPrimaryDtsSource });

    fireEvent.mouseDown(screen.getByRole("tab", { name: "DTS 源码" }));
    await waitFor(() => expect(loadPrimaryDtsSource).toHaveBeenCalled());

    expect(screen.getByRole("alert")).toHaveTextContent("无法加载 DTS 源码。");
    expect(screen.getByText("未找到可用的项目主 DTS 文件")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
  });

  it("uses DTS find semantics for the search control in tech view", async () => {
    const loadPrimaryDtsSource = vi.fn().mockResolvedValue({
      fileName: "aurora-board.dts",
      versionNumber: 1,
      text: "alpha\nbeta-gamma\nomega"
    });
    renderWorkbench({ loadPrimaryDtsSource });

    fireEvent.mouseDown(screen.getByRole("tab", { name: "DTS 源码" }));
    await waitFor(() => expect(loadPrimaryDtsSource).toHaveBeenCalled());

    const searchbox = await screen.findByRole("searchbox", { name: "在 DTS 源码中查找" });
    expect(searchbox).toHaveAttribute("placeholder", "在 DTS 文本中查找");
    fireEvent.change(searchbox, { target: { value: "gamma" } });
    expect(screen.getByRole("status", { name: "源码查找状态" })).toHaveTextContent(/匹配/);
  });

});
