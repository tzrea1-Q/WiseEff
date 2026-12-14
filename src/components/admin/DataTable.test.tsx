import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { declarationsFor, readStylesheet } from "../../test/cssAssertions";
import { DataTable, type Column, type DataTableColumn } from "./DataTable";
import { ColumnFilter } from "../ColumnFilter";

type Row = {
  id: string;
  name: string;
  status: "Complete" | "Failed";
  confidence: number;
};

const rows: Row[] = [
  { id: "r1", name: "charging_thermal_trace.log", status: "Complete", confidence: 92 },
  { id: "r2", name: "thermal_snapshot.bin", status: "Failed", confidence: 0 }
];

const columns: DataTableColumn<Row>[] = [
  { key: "name", header: "文件名", render: (row) => row.name },
  { key: "status", header: "状态", render: (row) => row.status },
  { key: "confidence", header: "置信度", render: (row) => `${row.confidence}%`, align: "right" }
];

describe("DataTable", () => {
  it("adds the fluid scroll modifier only when requested", () => {
    const { rerender } = render(<DataTable columns={columns} rows={rows} rowKey={(row) => row.id} />);
    expect(screen.getByRole("table").closest(".data-table-scroll")).not.toHaveClass("data-table-scroll--fluid");
    rerender(<DataTable fluid columns={columns} rows={rows} rowKey={(row) => row.id} />);
    expect(screen.getByRole("table").closest(".data-table-scroll")).toHaveClass("data-table-scroll--fluid");
    rerender(<DataTable columns={columns} rows={rows} rowKey={(row) => row.id} />);
    expect(screen.getByRole("table").closest(".data-table-scroll")).not.toHaveClass("data-table-scroll--fluid");
  });

  it("renders table headers and cells", () => {
    render(<DataTable ariaLabel="日志分析记录" columns={columns} rows={rows} rowKey={(row) => row.id} />);

    const table = screen.getByRole("table", { name: "日志分析记录" });
    expect(within(table).getByRole("columnheader", { name: "文件名" })).toBeInTheDocument();
    expect(within(table).getByText("charging_thermal_trace.log")).toBeInTheDocument();
    expect(within(table).getByText("thermal_snapshot.bin")).toBeInTheDocument();
  });

  it("renders empty state when no rows", () => {
    render(
      <DataTable
        ariaLabel="日志分析记录"
        columns={columns}
        rows={[]}
        rowKey={(row) => row.id}
        emptyMessage="暂无记录"
      />
    );

    expect(screen.getByText("暂无记录")).toBeInTheDocument();
    expect(screen.getByRole("cell").querySelector('[data-slot="empty-icon"]')).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /刷新/ })).not.toBeInTheDocument();
  });

  it("calls onRowClick when a row is clicked", async () => {
    const onRowClick = vi.fn();

    render(<DataTable ariaLabel="日志分析记录" columns={columns} rows={rows} rowKey={(row) => row.id} onRowClick={onRowClick} />);
    await userEvent.click(screen.getByRole("row", { name: /thermal_snapshot\.bin/ }));

    expect(onRowClick).toHaveBeenCalledWith(rows[1]);
  });

  it("supports sortable columns", async () => {
    const onSort = vi.fn();

    render(
      <DataTable
        ariaLabel="日志分析记录"
        columns={[{ ...columns[0], sortable: true }, columns[1]]}
        rows={rows}
        rowKey={(row) => row.id}
        sort={{ key: "name", direction: "asc" }}
        onSort={onSort}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: /文件名/ }));

    expect(onSort).toHaveBeenCalledWith("name");
    // aria-sort belongs on the columnheader, not the sort button (axe aria-allowed-attr).
    expect(screen.getByRole("columnheader", { name: /文件名/ })).toHaveAttribute("aria-sort", "ascending");
    expect(screen.getByRole("button", { name: /文件名/ })).not.toHaveAttribute("aria-sort");
  });

  it("renders selected row with aria-selected", () => {
    render(
      <DataTable
        ariaLabel="日志分析记录"
        columns={columns}
        rows={rows}
        rowKey={(row) => row.id}
        selectedRowKey="r2"
      />
    );

    expect(screen.getByRole("row", { name: /thermal_snapshot\.bin/ })).toHaveAttribute("aria-selected", "true");
  });

  it("highlights multiple selected rows", () => {
    render(
      <DataTable
        ariaLabel="日志分析记录"
        columns={columns}
        rows={rows}
        rowKey={(row) => row.id}
        selectedRowKeys={["r1", "r2"]}
      />
    );

    expect(screen.getByRole("row", { name: /charging_thermal_trace\.log/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("row", { name: /thermal_snapshot\.bin/ })).toHaveAttribute("aria-selected", "true");
  });

  it("supports custom row actions", () => {
    render(
      <DataTable
        ariaLabel="日志分析记录"
        columns={columns}
        rows={rows}
        rowKey={(row) => row.id}
        renderRowActions={(row) => <button type="button">查看 {row.id}</button>}
      />
    );

    expect(screen.getByRole("button", { name: "查看 r1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "查看 r2" })).toBeInTheDocument();
  });

  it("derives responsive cell labels from string headers and labels row actions", () => {
    render(
      <DataTable
        ariaLabel="日志分析记录"
        columns={columns}
        rows={rows}
        rowKey={(row) => row.id}
        renderRowActions={(row) => <button type="button">查看 {row.id}</button>}
      />
    );

    const firstRow = screen.getByRole("row", { name: /charging_thermal_trace\.log/ });
    expect(within(firstRow).getByText("charging_thermal_trace.log").closest("td")).toHaveAttribute(
      "data-label",
      "文件名"
    );
    expect(within(firstRow).getByText("Complete").closest("td")).toHaveAttribute("data-label", "状态");
    expect(within(firstRow).getByRole("button", { name: "查看 r1" }).closest("td")).toHaveAttribute(
      "data-label",
      "操作"
    );
  });

  it("does not activate the row when a row action is used", async () => {
    const onRowClick = vi.fn();

    render(
      <DataTable
        ariaLabel="日志分析记录"
        columns={columns}
        rows={rows}
        rowKey={(row) => row.id}
        onRowClick={onRowClick}
        renderRowActions={(row) => <button type="button">查看 {row.id}</button>}
      />
    );

    await userEvent.click(screen.getByRole("button", { name: "查看 r2" }));
    expect(onRowClick).not.toHaveBeenCalled();

    await userEvent.keyboard("{Enter}");
    expect(onRowClick).not.toHaveBeenCalled();
  });
});

type SimpleRow = { id: string; name: string; score: number };

const simpleRows: SimpleRow[] = [
  { id: "r1", name: "Alpha", score: 30 },
  { id: "r2", name: "Bravo", score: 10 },
  { id: "r3", name: "Charlie", score: 20 }
];

const simpleColumns: Column<SimpleRow>[] = [
  { key: "name", header: "Name", render: (row) => row.name, sortAccessor: (row) => row.name },
  { key: "score", header: "Score", render: (row) => row.score, sortAccessor: (row) => row.score, align: "right" }
];

describe("DataTable planned API", () => {
  it("supports keyboard sorting, group expansion and pagination without submitting the containing form", async () => {
    const user = userEvent.setup();
    const submit = vi.fn();
    render(<form onSubmit={submit}>
      <DataTable compactControls rows={simpleRows} rowKey={row => row.id} columns={simpleColumns} pageSize={2}
        groupRows={items => [{ key: "all", label: "项目", items }]} />
    </form>);
    const sort = screen.getByRole("button", { name: "Score" });
    expect(sort).toHaveAttribute("data-compact-control", "sort");
    sort.focus();
    await user.keyboard("{Enter}");
    expect(sort.closest("th")).toHaveAttribute("aria-sort", "ascending");
    expect(screen.queryByText("Alpha")).not.toBeInTheDocument();
    const group = screen.getByRole("button", { name: /项目/ });
    group.focus();
    await user.keyboard(" ");
    expect(group).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Bravo")).not.toBeInTheDocument();
    await user.keyboard("{Enter}");
    expect(screen.getByText("Bravo")).toBeVisible();
    expect(screen.getByRole("button", { name: "上一页" })).toBeDisabled();
    const next = screen.getByRole("button", { name: "下一页" });
    expect(next).toHaveAttribute("data-compact-control", "pagination");
    next.focus();
    await user.keyboard("{Enter}");
    expect(next).toBeDisabled();
    expect(screen.getByText("Alpha")).toBeVisible();
    expect(submit).not.toHaveBeenCalled();
  });

  it("renders all rows with columns", () => {
    render(<DataTable aria-label="t" rows={simpleRows} rowKey={(row) => row.id} columns={simpleColumns} />);

    expect(screen.getByText("Alpha")).toBeInTheDocument();
    expect(screen.getByText("Bravo")).toBeInTheDocument();
    expect(screen.getByText("Charlie")).toBeInTheDocument();
  });

  it("renders empty state when no rows", () => {
    render(
      <DataTable
        aria-label="t"
        rows={[]}
        rowKey={(row: SimpleRow) => row.id}
        columns={simpleColumns}
        emptyState={<div>没有记录</div>}
      />
    );

    expect(screen.getByText("没有记录")).toBeInTheDocument();
  });

  it("sorts ascending then descending on column header click", async () => {
    render(<DataTable aria-label="t" rows={simpleRows} rowKey={(row) => row.id} columns={simpleColumns} />);
    const scoreHeader = screen.getByRole("button", { name: /Score/ });

    await userEvent.click(scoreHeader);
    let tableRows = screen.getAllByRole("row").slice(1);
    expect(within(tableRows[0]).getByText("Bravo")).toBeInTheDocument();
    expect(within(tableRows[2]).getByText("Alpha")).toBeInTheDocument();

    await userEvent.click(scoreHeader);
    tableRows = screen.getAllByRole("row").slice(1);
    expect(within(tableRows[0]).getByText("Alpha")).toBeInTheDocument();
    expect(within(tableRows[2]).getByText("Bravo")).toBeInTheDocument();
  });

  it("sets aria-sort on active column", async () => {
    render(<DataTable aria-label="t" rows={simpleRows} rowKey={(row) => row.id} columns={simpleColumns} />);
    const scoreHeader = screen.getByRole("columnheader", { name: /Score/ });

    expect(scoreHeader).toHaveAttribute("aria-sort", "none");
    await userEvent.click(within(scoreHeader).getByRole("button"));

    expect(scoreHeader).toHaveAttribute("aria-sort", "ascending");
  });

  it("triggers onRowClick with the row data", async () => {
    const onRowClick = vi.fn();

    render(
      <DataTable
        aria-label="t"
        rows={simpleRows}
        rowKey={(row) => row.id}
        columns={simpleColumns}
        onRowClick={onRowClick}
      />
    );
    await userEvent.click(screen.getByText("Bravo"));

    expect(onRowClick).toHaveBeenCalledWith(expect.objectContaining({ id: "r2" }));
  });

  it("applies selected row highlight via data-selected", () => {
    render(
      <DataTable
        aria-label="t"
        rows={simpleRows}
        rowKey={(row) => row.id}
        columns={simpleColumns}
        selectedRowKey="r2"
        onRowClick={() => {}}
      />
    );

    expect(screen.getByText("Bravo").closest("tr")).toHaveAttribute("data-selected", "true");
  });

  it("paginates with pageSize=2", () => {
    render(<DataTable aria-label="t" rows={simpleRows} rowKey={(row) => row.id} columns={simpleColumns} pageSize={2} />);
    const bodyRows = screen.getAllByRole("row").slice(1);

    expect(bodyRows).toHaveLength(2);
    expect(screen.getByText(/1 \/ 2/)).toBeInTheDocument();
  });

  it("goes to next page on next button", async () => {
    render(<DataTable aria-label="t" rows={simpleRows} rowKey={(row) => row.id} columns={simpleColumns} pageSize={2} />);

    await userEvent.click(screen.getByRole("button", { name: /下一页|Next/i }));

    expect(screen.getByText("Charlie")).toBeInTheDocument();
  });

  it("renders toolbar slot above the table", () => {
    render(
      <DataTable
        aria-label="t"
        rows={simpleRows}
        rowKey={(row) => row.id}
        columns={simpleColumns}
        toolbar={<div>TOOLBAR</div>}
      />
    );

    expect(screen.getByText("TOOLBAR")).toBeInTheDocument();
  });

  it("renders filter controls inside matching column headers", async () => {
    const onToggle = vi.fn();

    render(
      <DataTable
        aria-label="t"
        rows={simpleRows}
        rowKey={(row) => row.id}
        columns={[
          simpleColumns[0],
          {
            ...simpleColumns[1],
            headerFilter: (
              <ColumnFilter
                label="分数"
                groupLabel="分数筛选"
                values={["10", "20", "30"]}
                selectedValues={["20"]}
                onToggle={onToggle}
                onClear={() => undefined}
              />
            )
          }
        ]}
      />
    );

    const scoreHeader = screen.getByRole("columnheader", { name: /Score/ });
    await userEvent.click(within(scoreHeader).getByRole("button", { name: "筛选分数" }));
    await userEvent.click(within(scoreHeader).getByRole("checkbox", { name: "10" }));

    expect(within(scoreHeader).getByRole("button", { name: "筛选分数" })).toHaveClass("active");
    expect(onToggle).toHaveBeenCalledWith("10");
  });

  it("can generate and apply header filters from column config", async () => {
    render(
      <DataTable
        aria-label="t"
        rows={simpleRows}
        rowKey={(row) => row.id}
        columns={[
          simpleColumns[0],
          {
            ...simpleColumns[1],
            headerFilter: {
              label: "分数",
              groupLabel: "分数筛选",
              values: ["10", "20", "30"],
              getValue: (row) => String(row.score)
            }
          }
        ]}
      />
    );

    const scoreHeader = screen.getByRole("columnheader", { name: /Score/ });
    await userEvent.click(within(scoreHeader).getByRole("button", { name: "筛选分数" }));
    await userEvent.click(within(scoreHeader).getByRole("checkbox", { name: "10" }));

    expect(within(scoreHeader).getByRole("button", { name: "筛选分数" })).toHaveClass("active");
    expect(screen.getByText("Bravo")).toBeInTheDocument();
    expect(screen.queryByText("Alpha")).not.toBeInTheDocument();
    expect(screen.queryByText("Charlie")).not.toBeInTheDocument();
  });

  it("keeps header filters visible when a filter leaves no matching rows", async () => {
    render(
      <DataTable
        aria-label="t"
        rows={simpleRows}
        rowKey={(row) => row.id}
        columns={[
          {
            ...simpleColumns[0],
            headerFilter: {
              label: "Name",
              values: ["Missing"],
              getValue: (row) => row.name
            }
          },
          simpleColumns[1]
        ]}
      />
    );

    const nameHeader = screen.getByRole("columnheader", { name: /Name/ });
    await userEvent.click(within(nameHeader).getByRole("button", { name: "筛选Name" }));
    await userEvent.click(within(nameHeader).getByRole("checkbox", { name: "Missing" }));

    expect(screen.getByRole("table", { name: "t" })).toBeInTheDocument();
    expect(within(nameHeader).getByRole("button", { name: "筛选Name" })).toHaveClass("active");
    expect(screen.getByText("当前筛选条件下没有数据。")).toBeInTheDocument();
  });

  it("keeps data table header filters adjacent to header labels", () => {
    const styles = readStylesheet("src/styles.css");
    const dataFilterRule = declarationsFor(styles, ".data-table-column-filter");

    expect(dataFilterRule["margin-left"]).toBe("var(--space-1)");
  });

  it("keeps the table scrollport overflow-x auto when header filters are present", () => {
    const { container } = render(
      <DataTable
        aria-label="t"
        rows={simpleRows}
        rowKey={(row) => row.id}
        columns={[
          {
            ...simpleColumns[0],
            headerFilter: {
              label: "Name",
              values: ["Alpha"],
              getValue: (row) => row.name
            }
          },
          simpleColumns[1]
        ]}
      />
    );
    const scrollport = container.querySelector(".data-table-scroll");
    const shell = scrollport?.parentElement;
    expect(scrollport).toBeInTheDocument();
    expect(scrollport).not.toHaveClass("overflow-visible");
    expect(shell).not.toHaveClass("overflow-visible");
  });

  it("opts into the shared visible horizontal rail without changing the default", () => {
    const { container, rerender } = render(
      <DataTable aria-label="t" rows={simpleRows} rowKey={(row) => row.id} columns={simpleColumns} />
    );
    expect(container.querySelector(".horizontal-drag-scroll-rail")).not.toBeInTheDocument();

    rerender(
      <DataTable
        aria-label="t"
        rows={simpleRows}
        rowKey={(row) => row.id}
        columns={simpleColumns}
        visibleScrollRail
      />
    );
    expect(container.querySelector(".horizontal-drag-scroll-rail")).toBeInTheDocument();
  });

  it("supports aria-label on the table element", () => {
    render(<DataTable aria-label="Records" rows={simpleRows} rowKey={(row) => row.id} columns={simpleColumns} />);

    expect(screen.getByRole("table")).toHaveAttribute("aria-label", "Records");
  });
});
