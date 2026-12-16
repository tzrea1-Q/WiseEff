import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";

import type { DtsReloadCandidate } from "@/domain/dtsReload/types";
import {
  DtsReloadCandidateTable,
  DTS_RELOAD_CANDIDATE_PAGE_SIZE
} from "./DtsReloadCandidateTable";

function candidate(overrides: Partial<DtsReloadCandidate> = {}): DtsReloadCandidate {
  return {
    bindingId: "binding-1",
    projectId: "project-1",
    propertyKey: "watchdog_time",
    displayName: "Watchdog",
    module: "charger",
    nodePath: "/amba/i2c@1/dev@6E",
    baselineValue: "<6000>",
    description: "Watchdog timeout.",
    valueShapeKind: "cells",
    resolvedValueShape: { kind: "cells", bits: 32, cellsPerGroup: 1, groups: 1 },
    unit: "ms",
    constraints: {},
    debuggable: true,
    ...overrides
  };
}

const compatible = candidate({
  bindingId: "binding-2",
  propertyKey: "compatible",
  displayName: "Compatible",
  module: "uart",
  nodePath: "/amba/uart@2",
  baselineValue: '"sc8562"',
  valueShapeKind: "string-list",
  resolvedValueShape: { kind: "string-list" }
});

function renderTable(
  overrides: Partial<ComponentProps<typeof DtsReloadCandidateTable>> = {}
) {
  const rows = overrides.rows ?? [candidate(), compatible];
  return render(
    <DtsReloadCandidateTable
      rows={rows}
      selectedBindingIds={[]}
      nameQuery=""
      onNameQueryChange={vi.fn()}
      listedCount={rows.length}
      totalCount={rows.length}
      moduleFilterOptions={["charger", "uart"]}
      selectedModuleFilters={[]}
      onToggleModuleFilter={vi.fn()}
      onClearModuleFilter={vi.fn()}
      onToggle={vi.fn()}
      onEdit={vi.fn()}
      {...overrides}
    />
  );
}

describe("DtsReloadCandidateTable", () => {
  it("disambiguates the same property on two enabled instances before selecting either", async () => {
    const configured = candidate({ nodePath: "/bus/a" });
    const missing = candidate({ bindingId: "default-b", nodePath: "/bus/b", baselineValue: null, usesDriverDefault: true });
    const onEdit = vi.fn();
    renderTable({ rows: [configured, missing], onEdit });
    expect(screen.getByText("/bus/a")).toBeVisible();
    expect(screen.getByText("/bus/b")).toBeVisible();
    const row = screen.getByRole("row", { name: /驱动默认值/ });
    await userEvent.setup().click(within(row).getByRole("button", { name: "编辑 Watchdog · /bus/b" }));
    expect(onEdit).toHaveBeenCalledWith(missing);
  });

  it("pairs the parameter display name with its property key, never the driver path", () => {
    renderTable({ rows: [candidate({ displayName: " 看门狗超时 " }), { ...compatible, displayName: "compatible" }] });
    const row = screen.getByRole("row", { name: /看门狗超时/ });
    expect(within(row).getByText("看门狗超时")).toBeVisible();
    expect(within(row).getByText("watchdog_time")).toBeVisible();
    expect(screen.queryByText(/\/amba\//)).not.toBeInTheDocument();
    expect(screen.getAllByText("compatible")).toHaveLength(1);
  });

  it("lets an observer inspect an eligible parameter without adding it to a batch", async () => {
    const onEdit = vi.fn();
    renderTable({ canSelect: false, onEdit });
    expect(screen.getByRole("checkbox", { name: "选择 Watchdog" })).toBeDisabled();
    await userEvent.setup().click(screen.getByRole("button", { name: "编辑 Watchdog" }));
    expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ bindingId: "binding-1" }));
  });

  it("shows baseline and changed debug values in the selected row", () => {
    renderTable({ rows: [candidate()], selectedBindingIds: ["binding-1"], debugValues: { "binding-1": "<7000>" } });
    expect(screen.getByText("<6000>")).toBeInTheDocument();
    expect(screen.getByText("→ <7000>")).toBeInTheDocument();
    expect(screen.getByText("本轮已修改")).toBeInTheDocument();
  });

  it("distinguishes an empty project from no filter matches and clears all filters", async () => {
    const onClearFilters = vi.fn();
    const { rerender } = renderTable({ rows: [], hasActiveFilters: true, onClearFilters });
    expect(screen.getByText("没有符合当前筛选条件的参数。")).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "清除全部筛选" }));
    expect(onClearFilters).toHaveBeenCalledOnce();
    rerender(<DtsReloadCandidateTable rows={[]} selectedBindingIds={[]} nameQuery="" onNameQueryChange={vi.fn()} listedCount={0} totalCount={0} onClearModuleFilter={vi.fn()} onToggle={vi.fn()} onEdit={vi.fn()} />);
    expect(screen.getByText("当前项目暂无支持 DTS 热重载并满足调试条件的参数。")).toBeInTheDocument();
  });

  it("renders the DataTable shell with sort, filter, and actions", () => {
    renderTable();

    const table = screen.getByRole("table", { name: "可调试参数" });
    expect(within(table).getByRole("columnheader", { name: /参数/ })).toHaveAttribute("aria-sort", "none");
    expect(within(table).getByRole("columnheader", { name: /模块/ })).toHaveAttribute("aria-sort", "none");
    expect(within(table).getByRole("columnheader", { name: /库基线/ })).toHaveAttribute("aria-sort", "none");
    expect(within(table).getByRole("columnheader", { name: "操作" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "筛选模块" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "编辑 Watchdog" })).toBeInTheDocument();
  });

  it("sorts by 参数 and sets aria-sort on the column header", async () => {
    const user = userEvent.setup();
    renderTable();

    const parameterHeader = screen.getByRole("columnheader", { name: /参数/ });
    await user.click(within(parameterHeader).getByRole("button", { name: /参数/ }));

    expect(parameterHeader).toHaveAttribute("aria-sort", "ascending");
    const bodyRows = screen.getAllByRole("row").slice(1);
    expect(within(bodyRows[0]!).getByText("Compatible")).toBeInTheDocument();
    expect(within(bodyRows[1]!).getByText("Watchdog")).toBeInTheDocument();
  });

  it("paginates when the candidate list exceeds the page size", async () => {
    const user = userEvent.setup();
    const rows = Array.from({ length: DTS_RELOAD_CANDIDATE_PAGE_SIZE + 2 }, (_, index) =>
      candidate({
        bindingId: `binding-${index + 1}`,
        displayName: `参数 ${String(index + 1).padStart(2, "0")}`,
        propertyKey: `param_${index + 1}`
      })
    );
    renderTable({ rows, listedCount: rows.length, totalCount: rows.length, pageSize: 10 });

    expect(screen.getByText("参数 01")).toBeInTheDocument();
    expect(screen.queryByText("参数 11")).not.toBeInTheDocument();
    expect(screen.getByText(/1 \/ 2/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "下一页" }));
    expect(screen.getByText("参数 11")).toBeInTheDocument();
    expect(screen.queryByText("参数 01")).not.toBeInTheDocument();
  });

  it("only toggles the batch selection when its checkbox is clicked", async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    renderTable({ onToggle });

    const watchdogRow = screen.getByRole("row", { name: /Watchdog/ });
    expect(watchdogRow).not.toHaveAttribute("tabindex");

    await user.click(within(watchdogRow).getByText("Watchdog"));
    expect(onToggle).not.toHaveBeenCalled();

    await user.click(within(watchdogRow).getByRole("checkbox", { name: "选择 Watchdog" }));
    expect(onToggle).toHaveBeenCalledWith("binding-1");
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("keeps keyboard entry on the binding input and toggles once with Space", async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    const onEdit = vi.fn();
    renderTable({ onToggle, onEdit, rows: [candidate()], selectedBindingIds: ["binding-1"] });
    const input = screen.getByRole("checkbox", { name: "选择 Watchdog" });
    expect(input).toHaveAttribute("data-binding-id", "binding-1");
    expect(input).toBeChecked();
    input.focus();
    await user.keyboard(" ");
    expect(input).toHaveFocus();
    expect(onToggle).toHaveBeenCalledExactlyOnceWith("binding-1");
    expect(onEdit).not.toHaveBeenCalled();
  });

  it("does not toggle when the edit action is clicked", async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    const onEdit = vi.fn();
    renderTable({ onToggle, onEdit, rows: [candidate()] });

    await user.click(screen.getByRole("button", { name: "编辑 Watchdog" }));
    expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ bindingId: "binding-1" }));
    expect(onToggle).not.toHaveBeenCalled();
  });
});
