import { Button, Checkbox } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { ParameterTablePager } from "@/components/ParameterTablePager";
import { useWorkbenchPagination } from "./useWorkbenchPagination";
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CircleX,
  ArrowUpRight,
  TriangleAlert
} from "lucide-react";

import { ColumnFilter } from "@/components/ColumnFilter";
import type { ModuleImportance } from "@/domain/parameter-topology/moduleRegistry";
import type { TreeFilterNode } from "@/domain/tree-filter/treeFilter";
import { DRIVER_DEFAULT_LABEL, formatDtsValueForUi } from "@/domain/parameter-topology/formatDtsRawValueForUi";
import type { DtsParameterWorkbenchRow } from "@/domain/parameter-topology/workbenchTypes";

export type DtsWorkbenchSortKey = "propertyKey" | "importance";

export type DtsWorkbenchSort = {
  key: DtsWorkbenchSortKey;
  dir: "asc" | "desc";
};

export type RemoteParameterPage = {
  offset: number;
  limit: number;
  total: number;
  onChange: (offset: number, limit: number) => void;
  onLoadAll: () => void;
};

export type DtsParameterWorkbenchTableProps = {
  remotePage?: RemoteParameterPage;
  rows: DtsParameterWorkbenchRow[];
  scopeKey?: string;
  /** Legacy flat filter options for callers that have not migrated to tree mode. */
  moduleFilterOptions?: readonly string[];
  /** Legacy selected module names; empty means no column filter. */
  moduleFilterSelected?: readonly string[];
  onModuleFilterToggle?: (moduleName: string) => void;
  onModuleFilterClear?: () => void;
  /** Hierarchical module options and canonical selected root ids. */
  moduleFilterNodes?: readonly TreeFilterNode[];
  onModuleFilterChange?: (next: string[]) => void;
  selectedBindingId: string | null;
  draftBindingIds: ReadonlySet<string>;
  selectedBindingIds?: ReadonlySet<string>;
  canEdit: boolean;
  onSelectBinding: (bindingId: string) => void;
  onEditBinding?: (bindingId: string) => void;
  onStartDtsReload?: (bindingId: string) => void;
  onSelectedBindingIdsChange?: (next: Set<string>) => void;
};

const governanceLabels = {
  attention: "待处理",
  blocked: "阻断"
} as const;

const importanceLabels: Record<ModuleImportance, string> = {
  high: "高",
  medium: "中",
  low: "低"
};

const importanceRank: Record<ModuleImportance, number> = {
  high: 3,
  medium: 2,
  low: 1
};

function DeviceIdentity({ row }: { row: DtsParameterWorkbenchRow }) {
  return (
    <span className="dts-parameter-workbench-table__identity">
      <strong>{row.driverModule ?? row.compatible ?? "未关联驱动"}</strong>
      {row.instanceName ? <code>{row.instanceName}</code> : null}
      {row.compatible && row.compatible !== row.driverModule ? (
        <small>{row.compatible}</small>
      ) : null}
    </span>
  );
}

/** Importance is the primary signal; governance only surfaces actionable anomalies. */
function ImportanceCell({ row }: { row: DtsParameterWorkbenchRow }) {
  const anomaly =
    row.governanceState === "attention" || row.governanceState === "blocked"
      ? row.governanceState
      : null;

  return (
    <span className="dts-parameter-workbench-table__importance">
      <strong aria-label={`重要性：${importanceLabels[row.importance]}`}>
        {importanceLabels[row.importance]}
      </strong>
      {anomaly ? (
        <span
          className={`dts-parameter-workbench-table__governance-badge is-${anomaly}`}
          aria-label={`治理状态：${anomaly}`}
        >
          {anomaly === "attention" ? (
            <TriangleAlert size={13} strokeWidth={2} aria-hidden="true" />
          ) : (
            <CircleX size={13} strokeWidth={2} aria-hidden="true" />
          )}
          {governanceLabels[anomaly]}
        </span>
      ) : null}
    </span>
  );
}

function bindingActionContext(row: DtsParameterWorkbenchRow): string {
  const context = [...new Set([row.moduleName, row.instanceName, row.driverModule])]
    .filter((value): value is string => Boolean(value));
  return context.length > 0
    ? `${row.propertyKey}（${context.join(" · ")}）`
    : row.propertyKey;
}

function compareRows(
  left: DtsParameterWorkbenchRow,
  right: DtsParameterWorkbenchRow,
  sort: DtsWorkbenchSort
): number {
  let result = 0;
  switch (sort.key) {
    case "propertyKey":
      result = left.propertyKey.localeCompare(right.propertyKey, "zh-Hans-CN");
      break;
    case "importance":
      result = importanceRank[left.importance] - importanceRank[right.importance];
      break;
    default:
      result = 0;
  }
  return sort.dir === "asc" ? result : -result;
}

function SortableHeader({
  label,
  sortKey,
  sort,
  onSort
}: {
  label: string;
  sortKey: DtsWorkbenchSortKey;
  sort: DtsWorkbenchSort | null;
  onSort: (key: DtsWorkbenchSortKey) => void;
}) {
  const active = sort?.key === sortKey;
  const Icon = !active ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <Button
      type="text" size="small"
      className={`dts-parameter-workbench-table__sort${active ? " is-active" : ""}`}
      aria-label={`按${label}排序`}
      onClick={() => onSort(sortKey)}
    >
      {label}
      <Icon size={12} strokeWidth={2} aria-hidden="true" />
    </Button>
  );
}

/**
 * One semantic row structure serves both the desktop grid and the responsive card layout.
 * Primary columns stay business-first; DTS path / type stay out of the main grid.
 */
export function DtsParameterWorkbenchTable({
  remotePage,
  rows,
  scopeKey,
  moduleFilterOptions,
  moduleFilterSelected: controlledModuleFilterSelected,
  onModuleFilterToggle,
  onModuleFilterClear,
  moduleFilterNodes,
  onModuleFilterChange,
  selectedBindingId,
  draftBindingIds,
  selectedBindingIds,
  onSelectBinding,
  onSelectedBindingIdsChange
}: DtsParameterWorkbenchTableProps) {
  const [sort, setSort] = useState<DtsWorkbenchSort | null>(remotePage ? null : {
    key: "importance",
    dir: "desc"
  });
  const [uncontrolledModuleFilter, setUncontrolledModuleFilter] = useState<string[]>([]);
  const moduleFilterControlled =
    controlledModuleFilterSelected != null &&
    onModuleFilterToggle != null &&
    onModuleFilterClear != null;
  const treeModuleFilterControlled =
    moduleFilterNodes != null &&
    controlledModuleFilterSelected != null &&
    onModuleFilterChange != null;
  const moduleFilterSelected = useMemo(
    () => (treeModuleFilterControlled || moduleFilterControlled
      ? [...(controlledModuleFilterSelected ?? [])]
      : uncontrolledModuleFilter),
    [controlledModuleFilterSelected, moduleFilterControlled, treeModuleFilterControlled, uncontrolledModuleFilter]
  );
  const selectionEnabled = Boolean(onSelectedBindingIdsChange && selectedBindingIds);
  const moduleValues = useMemo(() => {
    const source = moduleFilterOptions ?? rows.map((row) => row.moduleName);
    return Array.from(new Set(source.map((name) => name.trim()).filter(Boolean))).sort((left, right) =>
      left.localeCompare(right, "zh-Hans-CN")
    );
  }, [moduleFilterOptions, rows]);
  const activeModuleFilter = useMemo(
    () => (treeModuleFilterControlled ? [] : moduleFilterSelected.filter((name) => moduleValues.includes(name))),
    [moduleFilterSelected, moduleValues, treeModuleFilterControlled]
  );
  const filteredRows = useMemo(() => {
    // When the parent controls the filter, `rows` are already filtered.
    if (moduleFilterControlled || treeModuleFilterControlled) return rows;
    if (activeModuleFilter.length === 0) return rows;
    const selected = new Set(activeModuleFilter);
    return rows.filter((row) => selected.has(row.moduleName));
  }, [activeModuleFilter, moduleFilterControlled, rows, treeModuleFilterControlled]);
  const sortedRows = useMemo(() => {
    if (!sort) return filteredRows;
    return [...filteredRows].sort((left, right) => compareRows(left, right, sort));
  }, [filteredRows, sort]);
  const draftRows = useMemo(
    () => filteredRows.filter((row) => draftBindingIds.has(row.bindingId)),
    [draftBindingIds, filteredRows]
  );
  const focusIndex = useMemo(() => sortedRows.findIndex((row) => row.bindingId === selectedBindingId), [sortedRows, selectedBindingId]);
  const { start, end, pager } = useWorkbenchPagination(sortedRows.length, JSON.stringify([scopeKey, moduleFilterSelected, sort]), selectedBindingId, focusIndex);
  const showDescription = filteredRows.some((row) => Boolean(row.description?.trim()));

  const updateSort = (key: DtsWorkbenchSortKey) => {
    remotePage?.onLoadAll();
    setSort((current) => {
      if (!current || current.key !== key) {
        return { key, dir: key === "importance" ? "desc" : "asc" };
      }
      if (current.dir === "asc") return { key, dir: "desc" };
      return null;
    });
  };

  const toggleModuleFilter = (value: string) => {
    if (moduleFilterControlled) {
      onModuleFilterToggle(value);
      return;
    }
    setUncontrolledModuleFilter((current) =>
      current.includes(value) ? current.filter((item) => item !== value) : [...current, value]
    );
  };

  const clearModuleFilter = () => {
    if (treeModuleFilterControlled) {
      onModuleFilterChange?.([]);
      return;
    }
    if (moduleFilterControlled) {
      onModuleFilterClear();
      return;
    }
    setUncontrolledModuleFilter([]);
  };

  const allDraftSelected =
    draftRows.length > 0 &&
    draftRows.every((row) => selectedBindingIds?.has(row.bindingId));

  const toggleAllDrafts = () => {
    if (!onSelectedBindingIdsChange || !selectedBindingIds) return;
    const next = new Set(selectedBindingIds);
    if (allDraftSelected) {
      for (const row of draftRows) next.delete(row.bindingId);
    } else {
      for (const row of draftRows) next.add(row.bindingId);
    }
    onSelectedBindingIdsChange(next);
  };

  const rowSelection = useRef({ onSelectedBindingIdsChange, selectedBindingIds, draftBindingIds });
  useLayoutEffect(() => {
    rowSelection.current = { onSelectedBindingIdsChange, selectedBindingIds, draftBindingIds };
  }, [onSelectedBindingIdsChange, selectedBindingIds, draftBindingIds]);
  const toggleRow = useCallback((bindingId: string) => {
    const { onSelectedBindingIdsChange, selectedBindingIds, draftBindingIds } = rowSelection.current;
    if (!onSelectedBindingIdsChange || !selectedBindingIds) return;
    if (!draftBindingIds.has(bindingId)) return;
    const next = new Set(selectedBindingIds);
    if (next.has(bindingId)) next.delete(bindingId);
    else next.add(bindingId);
    onSelectedBindingIdsChange(next);
  }, []);

  return (
    <DesignProvider>
      <div role="table" aria-label="DTS 参数列表" className={`dts-parameter-workbench-table dts-parameter-workbench-table--surface-mvp${showDescription ? "" : " dts-parameter-workbench-table--without-description"}`}>
        <div role="rowgroup" className="dts-parameter-workbench-table__head">
          <div role="row" className="dts-parameter-workbench-table__header-row">
            {selectionEnabled ? (
              <span role="columnheader" className="dts-parameter-workbench-table__select">
                <Checkbox
                  indeterminate={!allDraftSelected && draftRows.some(row => selectedBindingIds?.has(row.bindingId))}
                  aria-label="全选已修改项"
                  checked={allDraftSelected}
                  disabled={draftRows.length === 0}
                  onChange={toggleAllDrafts}
                />
              </span>
            ) : null}
            <span role="columnheader">
              <SortableHeader label="参数名" sortKey="propertyKey" sort={sort} onSort={updateSort} />
            </span>
            {showDescription ? <span role="columnheader">展示描述</span> : null}
            <span role="columnheader" className="dts-parameter-workbench-table__module-filter-col">
              <span className="dts-parameter-workbench-table__head-cell">
                <span>所属模块</span>
              {treeModuleFilterControlled ? (
                <ColumnFilter
                  label="所属模块"
                  groupLabel="所属模块筛选"
                  mode="tree"
                  treeNodes={moduleFilterNodes ?? []}
                  selectedTreeIds={moduleFilterSelected}
                  onTreeChange={(next) => onModuleFilterChange?.(next)}
                  onClear={clearModuleFilter}
                  treeSearchable
                />
              ) : (
                <ColumnFilter
                  label="所属模块"
                  groupLabel="所属模块筛选"
                  values={moduleValues}
                  selectedValues={activeModuleFilter}
                  onToggle={toggleModuleFilter}
                  onClear={clearModuleFilter}
                />
              )}
              </span>
            </span>
            <span role="columnheader" className="dts-parameter-workbench-table__driver-col">
              <span className="dts-parameter-workbench-table__driver-col-label">器件 / 驱动</span>
            </span>
            <span role="columnheader">当前值</span>
            <span role="columnheader">
              <SortableHeader label="重要性" sortKey="importance" sort={sort} onSort={updateSort} />
            </span>
            <span role="columnheader" className="dts-parameter-workbench-table__actions-col">
              操作
            </span>
          </div>
        </div>
        <div role="rowgroup" className="dts-parameter-workbench-table__body">
          {(remotePage ? sortedRows : sortedRows.slice(start, end)).map((row) => (
            <WorkbenchRow key={row.bindingId} row={row} isDraft={draftBindingIds.has(row.bindingId)}
              isSelected={selectedBindingId === row.bindingId} isChecked={selectedBindingIds?.has(row.bindingId) ?? false}
              selectionEnabled={selectionEnabled} showDescription={showDescription}
              toggleRow={toggleRow} onSelectBinding={onSelectBinding} />
          ))}
        </div>
      </div>
      {remotePage ? <ParameterTablePager
        page={Math.floor(remotePage.offset / remotePage.limit) + 1}
        pageCount={Math.ceil(remotePage.total / remotePage.limit)}
        pageSize={remotePage.limit}
        onPageChange={page => remotePage.onChange((page - 1) * remotePage.limit, remotePage.limit)}
        onPageSizeChange={size => remotePage.onChange(0, size)}
      /> : sortedRows.length > 50 ? <ParameterTablePager {...pager} /> : null}
    </DesignProvider>
  );
}

const WorkbenchRow = memo(function WorkbenchRow({
  row, isDraft, isSelected, isChecked, selectionEnabled, showDescription, toggleRow, onSelectBinding
}: {
  row: DtsParameterWorkbenchRow;
  isDraft: boolean;
  isSelected: boolean;
  isChecked: boolean;
  selectionEnabled: boolean;
  showDescription: boolean;
  toggleRow: (id: string) => void;
  onSelectBinding: (id: string) => void;
}) {
  const actionContext = bindingActionContext(row);
  const displayRaw = useMemo(() => row.usesDriverDefault ? DRIVER_DEFAULT_LABEL
    : formatDtsValueForUi(row.rawValue, row.effectiveValue), [row.rawValue, row.effectiveValue, row.usesDriverDefault]);
  const displayLines = displayRaw.split("\n");
  const displayName = row.currentDisplayName?.trim() || row.displayName?.trim();
  const hasDisplayName = Boolean(displayName && displayName !== row.propertyKey);
  return (
    <div
      role="row"
      data-binding-id={row.bindingId}
      aria-selected={isSelected}
      className={`dts-parameter-workbench-table__row dts-parameter-workbench-table__card is-${row.governanceState}${isDraft ? " is-draft" : ""}${isSelected ? " is-selected" : ""}`}
    >
      {selectionEnabled ? (
        <span role="cell" data-label="选择" className="dts-parameter-workbench-table__select">
          {isDraft ? (
            <Checkbox
              aria-label={`选择 ${actionContext}`}
              checked={isChecked}
              onChange={() => toggleRow(row.bindingId)}
            />
          ) : (
            <span aria-hidden="true" />
          )}
        </span>
      ) : null}
      <span role="cell" data-label="参数名" className="dts-parameter-workbench-table__property">
        <span className="dts-parameter-workbench-table__property-primary">
          {hasDisplayName ? (
            <strong title={displayName}>{displayName}</strong>
          ) : (
            <code title={row.propertyKey}>{row.propertyKey}</code>
          )}
          {isDraft ? (
            <span
              className="dts-parameter-workbench-table__draft-badge"
              data-testid={`draft-${row.bindingId}`}
            >
              草稿
            </span>
          ) : null}
        </span>
        {hasDisplayName || row.nodeEnablementNotice ? (
          <span className="dts-parameter-workbench-table__property-secondary">
            {hasDisplayName ? <code title={row.propertyKey}>{row.propertyKey}</code> : null}
            {row.nodeEnablementNotice ? (
              <small
                className="dts-parameter-workbench-table__enablement-notice"
                title={row.nodeEnablementNotice}
              >
                {row.nodeEnablementNotice}
                {row.topologyPath ? (
                  <span className="dts-parameter-workbench-table__enablement-path">
                    {" "}
                    · {row.topologyPath}
                  </span>
                ) : null}
              </small>
            ) : null}
          </span>
        ) : null}
      </span>
      {showDescription ? <span
        role="cell"
        data-label="展示描述"
        className="dts-parameter-workbench-table__description"
        title={row.description?.trim() || undefined}
      >
        {row.description?.trim() || "—"}
      </span> : null}
      <span role="cell" data-label="所属模块">
        <span className="dts-parameter-workbench-table__module">
          <strong className={row.moduleName === "unset" ? "module-badge module-tone-2" : undefined}
            title={row.moduleName === "unset" ? "未分配模块，请重新归类" : row.modulePath.join(" / ")}>{row.moduleName === "unset" ? "unset（未分配）" : row.moduleName}</strong>
          <small className="dts-parameter-workbench-table__instance" title={row.sourceNodePath || row.topologyPath || row.instanceName || undefined}>{row.sourceNodePath || row.topologyPath || row.instanceName}</small>
        </span>
      </span>
      <span role="cell" data-label="器件 / 驱动" className="dts-parameter-workbench-table__driver-col">
        <DeviceIdentity row={row} />
      </span>
      <span role="cell" data-label="当前值">
        {displayLines.length > 1 ? (
          <span className="dts-parameter-workbench-table__value-summary" title={row.rawValue ?? displayRaw}>
            <code>{displayRaw.replace(/\s+/g, " ")}</code>
            <small>共 {displayLines.length} 行</small>
          </span>
        ) : <code title={displayRaw}>{displayRaw}</code>}
      </span>
      <span role="cell" data-label="重要性">
        <ImportanceCell row={row} />
      </span>
      <span
        role="cell"
        data-label="操作"
        className="dts-parameter-workbench-table__actions dts-parameter-workbench-table__actions-col"
      >
        <Button
          className="dts-parameter-workbench-table__icon-action"
          icon={<ArrowUpRight size={16} strokeWidth={1.9} aria-hidden="true" />}
          aria-label={`参数详情 ${actionContext}`}
          title={isDraft ? "查看并继续编辑草稿" : "参数详情"}
          onClick={() => onSelectBinding(row.bindingId)}
        />
      </span>
    </div>
  );
});
