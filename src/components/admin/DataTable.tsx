import { useScopeChanged } from "@/hooks/useScopeKey";
import { Button } from "antd";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ChevronsUpDown } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { HorizontalDragScroll } from "@/components/HorizontalDragScroll";
import { SectionEmpty } from "@/components/common/SectionState";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { cn } from "@/lib/utils";
import { ColumnFilter } from "../ColumnFilter";
import {
  isHeaderFilterConfig,
  rowMatchesHeaderFilters,
  toggleFilterValue,
  uniqueFilterValues,
  type HeaderFilterConfig,
  type HeaderFilterState
} from "../tableFilterUtils";

export type Column<T> = {
  key: string;
  header: ReactNode;
  headerFilter?: ReactNode | HeaderFilterConfig<T>;
  render: (row: T) => ReactNode;
  sortAccessor?: (row: T) => string | number;
  align?: "left" | "center" | "right";
  widthClass?: string;
  className?: string;
};

export type DataTableColumn<TData> = Column<TData> & {
  header: string;
  sortable?: boolean;
};

export type DataTableSort = {
  key: string;
  direction: "asc" | "desc";
};

export type DataTableProps<TData> = {
  rows: TData[];
  /** Partition sorted rows into disjoint groups. Page size counts data rows only. */
  groupRows?: (sorted: TData[]) => Array<{ key: string; label: string; items: TData[] }>;
  groupResetKey?: string;
  rowKey: (row: TData) => string;
  columns: Array<Column<TData> | DataTableColumn<TData>>;
  onRowClick?: (row: TData) => void;
  selectedRowKey?: string;
  selectedRowKeys?: readonly string[];
  toolbar?: ReactNode;
  emptyState?: ReactNode;
  emptyMessage?: string;
  pageSize?: number;
  page?: number;
  onPageChange?: (page: number) => void;
  ariaLabel?: string;
  "aria-label"?: string;
  sort?: DataTableSort;
  onSort?: (key: string) => void;
  renderRowActions?: (row: TData) => ReactNode;
  className?: string;
  tableClassName?: string;
  /** Fit the available width instead of enforcing the default 720px minimum. */
  fluid?: boolean;
  visibleScrollRail?: boolean;
  compactControls?: boolean;
};

type SortState = { key: string; dir: "asc" | "desc" } | null;

const alignClass = {
  left: "text-left",
  center: "text-center",
  right: "text-right"
} as const;

function getColumnAccessor<TData>(column: Column<TData> | DataTableColumn<TData>) {
  if (column.sortAccessor) {
    return column.sortAccessor;
  }
  if ("sortable" in column && column.sortable) {
    return (row: TData) => {
      const value = (row as Record<string, unknown>)[column.key];
      return typeof value === "number" || typeof value === "string" ? value : "";
    };
  }
  return undefined;
}

function TableSection({ label, count, start, end, firstPage, currentPage, changePage, columnCount, children }: {
  label?: string; count: number; start: number; end: number; firstPage: number;
  currentPage: number; changePage: (page: number) => void; columnCount: number; children: ReactNode;
}) {
  const [collapsedPage, setCollapsedPage] = useState<number>();
  if (label === undefined) return <tbody>{children}</tbody>;
  const expanded = start < end && collapsedPage !== currentPage;
  return (
    <tbody>
      <tr className="border-y border-border bg-muted/40">
        <th colSpan={columnCount} scope="rowgroup" className="text-left">
          <Button
            {...actionStyle("ghost", "sm")}
            htmlType="button"
            aria-expanded={expanded}
            className="data-table-group"
            onClick={() => {
              setCollapsedPage(expanded ? currentPage : undefined);
              if (start >= end) changePage(firstPage);
            }}
          >
            {expanded ? <ChevronDown aria-hidden className="size-4 shrink-0" /> : <ChevronRight aria-hidden className="size-4 shrink-0" />}
            <span className="whitespace-normal break-all font-semibold">{label}</span>
            <span className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground">
              {expanded && end - start < count ? `${start + 1}–${end} / ` : ""}{count} 项
            </span>
          </Button>
        </th>
      </tr>
      {expanded ? children : null}
    </tbody>
  );
}

export function DataTable<TData>({
  rows,
  groupRows,
  groupResetKey,
  rowKey,
  columns,
  onRowClick,
  selectedRowKey,
  selectedRowKeys,
  toolbar,
  emptyState,
  emptyMessage = "当前筛选条件下没有数据。",
  pageSize = 10,
  page: controlledPage,
  onPageChange,
  ariaLabel,
  "aria-label": ariaLabelProp,
  sort: controlledSort,
  onSort,
  renderRowActions,
  className,
  tableClassName,
  fluid = false,
  visibleScrollRail = false,
  compactControls = false
}: DataTableProps<TData>) {
  const [sort, setSort] = useState<SortState>(null);
  const [generatedFilters, setGeneratedFilters] = useState<HeaderFilterState>({});
  const [page, setPage] = useState(1);
  const rowsSignature = useMemo(() => rows.map(rowKey).join("\0"), [rowKey, rows]);
  if (useScopeChanged(rowsSignature)) setPage(1);
  const activeSort = useMemo(() => controlledSort
    ? { key: controlledSort.key, dir: controlledSort.direction }
    : sort, [controlledSort, sort]);
  const tableLabel = ariaLabelProp ?? ariaLabel;
  const hasActions = Boolean(renderRowActions);
  const columnCount = columns.length + (hasActions ? 1 : 0);
  const generatedFilterConfigs = useMemo(
    () =>
      columns.flatMap((column) =>
        isHeaderFilterConfig(column.headerFilter)
          ? [{ key: column.key, ...column.headerFilter }]
          : []
      ),
    [columns]
  );

  const filteredRows = useMemo(
    () => rows.filter((row) => rowMatchesHeaderFilters(row, generatedFilters, generatedFilterConfigs)),
    [generatedFilterConfigs, generatedFilters, rows]
  );

  const sortedRows = useMemo(() => {
    if (!activeSort) {
      return filteredRows;
    }
    const column = columns.find((candidate) => candidate.key === activeSort.key);
    const accessor = column ? getColumnAccessor(column) : undefined;

    if (!accessor) {
      return filteredRows;
    }

    return [...filteredRows].sort((a, b) => {
      const av = accessor(a);
      const bv = accessor(b);
      const compared =
        typeof av === "string" && typeof bv === "string"
          ? av.localeCompare(bv, "zh-CN")
          : av < bv
            ? -1
            : av > bv
              ? 1
              : 0;
      return activeSort.dir === "asc" ? compared : -compared;
    });
  }, [activeSort, columns, filteredRows]);

  const totalPages = Math.max(1, Math.ceil(sortedRows.length / pageSize));
  const currentPage = Math.max(1, Math.min(controlledPage ?? page, totalPages));
  const changePage = (nextPage: number) => {
    if (onPageChange) onPageChange(nextPage);
    else setPage(nextPage);
  };
  const sections = useMemo(() => {
    const groups = groupRows && sortedRows.length
      ? groupRows(sortedRows)
      : [{ key: "", label: undefined, items: sortedRows }];
    // Keep every group reachable, even if a single large group spans several pages.
    let offset = 0;
    const result = [];
    for (const { key, label, items } of groups) {
      const firstPage = Math.floor(offset / pageSize) + 1;
      const start = Math.max(0, (currentPage - 1) * pageSize - offset);
      const end = Math.max(0, Math.min(items.length, currentPage * pageSize - offset));
      offset += items.length;
      result.push({ key, label, count: items.length, firstPage, start, end, pageRows: items.slice(start, end) });
    }
    return result;
  }, [currentPage, groupRows, pageSize, sortedRows]);

  const handleSort = (column: Column<TData> | DataTableColumn<TData>) => {
    const accessor = getColumnAccessor(column);
    if (!accessor) {
      return;
    }
    if (onSort) {
      setPage(1);
      onSort(column.key);
      return;
    }
    changePage(1);
    setSort((previous) => {
      if (!previous || previous.key !== column.key) {
        return { key: column.key, dir: "asc" };
      }
      if (previous.dir === "asc") {
        return { key: column.key, dir: "desc" };
      }
      return null;
    });
  };

  const toggleGeneratedFilter = (key: string, value: string) => {
    changePage(1);
    setGeneratedFilters((current) => ({
      ...current,
      [key]: toggleFilterValue(current[key] ?? [], value)
    }));
  };

  const clearGeneratedFilter = (key: string) => {
    changePage(1);
    setGeneratedFilters((current) => ({ ...current, [key]: [] }));
  };

  const renderHeaderFilter = (column: Column<TData> | DataTableColumn<TData>) => {
    if (!column.headerFilter) {
      return null;
    }

    if (!isHeaderFilterConfig(column.headerFilter)) {
      return column.headerFilter;
    }

    const config = column.headerFilter;
    const label = config.label;
    const selectedValues = config.selectedValues ?? generatedFilters[column.key] ?? [];

    return (
      <ColumnFilter
        compact={compactControls}
        label={label}
        groupLabel={config.groupLabel ?? `${label}筛选`}
        values={config.values ?? uniqueFilterValues(rows, config.getValue)}
        selectedValues={selectedValues}
        renderLabel={config.renderLabel}
        onToggle={config.onToggle ?? ((value) => toggleGeneratedFilter(column.key, value))}
        onClear={config.onClear ?? (() => clearGeneratedFilter(column.key))}
        align={config.align ?? (column.align === "right" ? "right" : "left")}
      />
    );
  };

  const ariaSortOf = (column: Column<TData> | DataTableColumn<TData>): "none" | "ascending" | "descending" => {
    if (!activeSort || activeSort.key !== column.key) {
      return "none";
    }
    return activeSort.dir === "asc" ? "ascending" : "descending";
  };

  return (
    <DesignProvider><div className={cn("overflow-hidden rounded-lg border border-border bg-card", className)}>
      {toolbar ? <div className="border-b border-border p-3">{toolbar}</div> : null}
      <HorizontalDragScroll className={cn("data-table-scroll", fluid && "data-table-scroll--fluid")} visibleRail={visibleScrollRail}>
        {/* M7 note: narrow screens use horizontal overflow; card-style row folding belongs in a later dedicated spec. */}
        <table aria-label={tableLabel} className={cn("w-full min-w-[720px] border-collapse text-sm", tableClassName)}>
          <thead>
            <tr className="border-b border-border bg-muted/40">
              {columns.map((column) => {
                const alignment = column.align ?? "left";
                const accessor = getColumnAccessor(column);
                const sortState = ariaSortOf(column);

                return (
                  <th
                    key={column.key}
                    scope="col"
                    aria-sort={sortState}
                    className={cn(
                      "px-4 py-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground",
                      alignClass[alignment],
                      column.widthClass,
                      column.className
                    )}
                  >
                    {accessor ? (
                      <Button
                        {...actionStyle("ghost", compactControls ? "default" : "sm")}
                        htmlType="button"
                        data-compact-control={compactControls ? "sort" : undefined}
                        onClick={() => handleSort(column)}
                        className={cn(
                          "data-table-sort",
                          compactControls && "compact-filter-control",
                          alignment === "right" && "justify-end"
                        )}
                      >
                        <span>{column.header}</span>
                        {sortState === "ascending" ? (
                          <ChevronUp className="size-3" />
                        ) : sortState === "descending" ? (
                          <ChevronDown className="size-3" />
                        ) : (
                          <ChevronsUpDown className="size-3 opacity-50" />
                        )}
                      </Button>
                    ) : (
                      <span>{column.header}</span>
                    )}
                    {column.headerFilter ? <span className="data-table-column-filter">{renderHeaderFilter(column)}</span> : null}
                  </th>
                );
              })}
              {hasActions ? (
                <th scope="col" aria-sort="none" className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  操作
                </th>
              ) : null}
            </tr>
          </thead>
          {sections.map(({ key, pageRows, ...section }) => (
            <TableSection key={JSON.stringify([groupResetKey, key])} {...section}
              currentPage={currentPage} changePage={changePage} columnCount={columnCount}>
              {section.count > 0 ? (
                pageRows.map((row) => {
                  const key = rowKey(row);
                  const selected = selectedRowKeys ? selectedRowKeys.includes(key) : selectedRowKey === key;
                  const clickable = Boolean(onRowClick);

                  return (
                    <tr
                      key={key}
                      aria-selected={selected}
                      data-selected={selected ? "true" : "false"}
                      tabIndex={clickable ? 0 : undefined}
                      className={cn(
                        "border-b border-border last:border-b-0",
                        selected && "bg-primary/5",
                        clickable &&
                          "cursor-pointer transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      )}
                      onClick={() => onRowClick?.(row)}
                      onKeyDown={(event) => {
                        if (!clickable || event.target !== event.currentTarget) {
                          return;
                        }
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          onRowClick?.(row);
                        }
                      }}
                    >
                      {columns.map((column) => {
                        const alignment = column.align ?? "left";

                        return (
                          <td
                            key={column.key}
                            data-label={typeof column.header === "string" ? column.header : undefined}
                            className={cn("px-4 py-3 align-middle text-foreground", alignClass[alignment], column.className)}
                          >
                            {column.render(row)}
                          </td>
                        );
                      })}
                      {renderRowActions ? (
                        <td
                          data-label="操作"
                          className="px-4 py-3 text-right align-middle"
                          onClick={(event) => event.stopPropagation()}
                        >
                          {renderRowActions(row)}
                        </td>
                      ) : null}
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={columnCount} className="p-8 text-center">
                    {emptyState ?? <SectionEmpty message={emptyMessage} />}
                  </td>
                </tr>
              )}
            </TableSection>
          ))}
        </table>
      </HorizontalDragScroll>
      {totalPages > 1 ? (
        <div className="flex items-center justify-between border-t border-border px-4 py-2.5 text-xs text-muted-foreground">
          <span>
            第 {currentPage} / {totalPages} 页 · 共 {sortedRows.length} 条
          </span>
          <div className="flex items-center gap-1">
            <Button
              {...actionStyle("outline")}
              htmlType="button"
              aria-label="上一页"
              className="button subtle"
              data-compact-control="pagination"
              disabled={currentPage === 1}
              onClick={() => changePage(Math.max(1, currentPage - 1))}
              icon={<ChevronLeft className="size-3.5" aria-hidden />}
            />
            <Button
              {...actionStyle("outline")}
              htmlType="button"
              aria-label="下一页"
              className="button subtle"
              data-compact-control="pagination"
              disabled={currentPage >= totalPages}
              onClick={() => changePage(Math.min(totalPages, currentPage + 1))}
              icon={<ChevronRight className="size-3.5" aria-hidden />}
            />
          </div>
        </div>
      ) : null}
    </div></DesignProvider>
  );
}
