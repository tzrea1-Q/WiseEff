import { Button, Checkbox } from "antd";
import { actionStyle } from "@/components/design-system/actionStyle";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { Pencil } from "lucide-react";
import { SearchField } from "@/components/common/SearchField";

import { DataTable, type Column } from "@/components/admin/DataTable";
import { ColumnFilter } from "@/components/ColumnFilter";
import type { DtsReloadCandidate } from "@/domain/dtsReload/types";
import type { TreeFilterNode } from "@/domain/tree-filter/treeFilter";
import { candidateModuleLabel } from "@/features/dts-reload/dtsReloadPresentation";
import { hasMeaningfulDebugChange } from "@/domain/dtsReload/debugValue";
import { DRIVER_DEFAULT_LABEL } from "@/domain/parameter-topology/formatDtsRawValueForUi";

import "./dts-reload-candidate-table.css";

export const DTS_RELOAD_CANDIDATE_PAGE_SIZE = 10;

export type DtsReloadCandidateTableProps = {
  rows: DtsReloadCandidate[];
  selectedBindingIds: readonly string[];
  loading?: boolean;
  canSelect?: boolean;
  debugValues?: Readonly<Record<string, string>>;
  hasActiveFilters?: boolean;
  filterSummary?: string;
  onClearFilters?: () => void;
  nameQuery: string;
  onNameQueryChange: (value: string) => void;
  listedCount: number;
  totalCount: number;
  moduleFilterOptions?: readonly string[];
  selectedModuleFilters?: readonly string[];
  onToggleModuleFilter?: (value: string) => void;
  onClearModuleFilter: () => void;
  moduleFilterNodes?: readonly TreeFilterNode[];
  selectedModuleFilterIds?: readonly string[];
  onChangeModuleFilter?: (next: string[]) => void;
  onToggle: (bindingId: string) => void;
  onEdit: (candidate: DtsReloadCandidate) => void;
  pageSize?: number;
};

function candidateName(candidate: DtsReloadCandidate) {
  return candidate.displayName.trim() || candidate.propertyKey;
}

export function DtsReloadCandidateTable({
  rows,
  selectedBindingIds,
  loading = false,
  canSelect = true,
  debugValues = {},
  hasActiveFilters = false,
  filterSummary,
  onClearFilters,
  nameQuery,
  onNameQueryChange,
  listedCount,
  totalCount,
  moduleFilterOptions = [],
  selectedModuleFilters = [],
  onToggleModuleFilter = () => undefined,
  onClearModuleFilter,
  moduleFilterNodes,
  selectedModuleFilterIds,
  onChangeModuleFilter,
  onToggle,
  onEdit,
  pageSize = DTS_RELOAD_CANDIDATE_PAGE_SIZE
}: DtsReloadCandidateTableProps) {
  const firstPath = new Map<string, string>();
  const multiplePaths = new Set<string>();
  for (const row of rows) {
    if (!row.nodePath) continue;
    if (!firstPath.has(row.propertyKey)) firstPath.set(row.propertyKey, row.nodePath);
    else if (firstPath.get(row.propertyKey) !== row.nodePath) multiplePaths.add(row.propertyKey);
  }
  const instance = (candidate: DtsReloadCandidate) =>
    multiplePaths.has(candidate.propertyKey) ? candidate.nodePath : null;
  const actionName = (candidate: DtsReloadCandidate) =>
    [candidateName(candidate), instance(candidate)].filter(Boolean).join(" · ");
  const columns: Column<DtsReloadCandidate>[] = [
    {
      key: "select",
      header: "选择",
      align: "center",
      widthClass: "dts-reload-candidate-table__select",
      render: (candidate) => (
        <Checkbox
          data-binding-id={candidate.bindingId}
          aria-label={`选择 ${actionName(candidate)}`}
          checked={selectedBindingIds.includes(candidate.bindingId)}
          disabled={!canSelect}
          onChange={() => onToggle(candidate.bindingId)}
          onClick={(event) => event.stopPropagation()}
        />
      )
    },
    {
      key: "parameter",
      header: "参数",
      sortAccessor: (candidate) => candidateName(candidate),
      className: "dts-reload-candidate-table__param",
      render: (candidate) => (
        <div className="dts-reload-candidate-table__identity">
          <strong title={candidateName(candidate)}>{candidateName(candidate)}</strong>
          {candidateName(candidate) !== candidate.propertyKey ? (
            <small title={candidate.propertyKey}>{candidate.propertyKey}</small>
          ) : null}
        </div>
      )
    },
    {
      key: "module",
      header: "模块",
      sortAccessor: (candidate) => candidateModuleLabel(candidate),
      className: "dts-reload-candidate-table__module",
      headerFilter: moduleFilterNodes && selectedModuleFilterIds && onChangeModuleFilter ? (
        <ColumnFilter
          label="模块"
          groupLabel="模块筛选"
          mode="tree"
          treeNodes={moduleFilterNodes}
          selectedTreeIds={selectedModuleFilterIds}
          onTreeChange={onChangeModuleFilter}
          onClear={onClearModuleFilter}
          treeSearchable
        />
      ) : (
        <ColumnFilter
          label="模块"
          groupLabel="模块筛选"
          values={[...moduleFilterOptions]}
          selectedValues={[...selectedModuleFilters]}
          onToggle={onToggleModuleFilter}
          onClear={onClearModuleFilter}
        />
      ),
      render: (candidate) => {
        const label = candidateModuleLabel(candidate);
        const path = instance(candidate);
        return path ? <div className="dts-reload-candidate-table__identity">
          <span title={label}>{label}</span>
          <small title={path} dir="rtl"><bdi dir="ltr">{path}</bdi></small>
        </div> : <span title={label}>{label}</span>;
      }
    },
    {
      key: "baseline",
      header: "库基线 / 本轮调试",
      sortAccessor: (candidate) => candidate.baselineValue ?? "",
      className: "dts-reload-candidate-table__baseline",
      render: (candidate) => {
        const selected = selectedBindingIds.includes(candidate.bindingId);
        const debugValue = debugValues[candidate.bindingId] ?? candidate.baselineValue ?? "";
        const changed = selected && hasMeaningfulDebugChange(debugValue, candidate.baselineValue, candidate.resolvedValueShape);
        return <div className="dts-reload-candidate-table__values">
          <code title={candidate.baselineValue ?? undefined}>{candidate.usesDriverDefault ? DRIVER_DEFAULT_LABEL : candidate.baselineValue ?? "—"}</code>
          {selected ? <>
            <code title={debugValue} className={changed ? "is-changed" : undefined}>→ {debugValue || (candidate.usesDriverDefault ? "待输入" : "（空属性）")}</code>
            <small>{changed ? "本轮已修改" : "本轮未修改"}</small>
          </> : null}
        </div>;
      }
    }
  ];

  return (
    <DesignProvider><section className="parameters-table dts-reload-candidate-table-wrap" aria-label="可调试参数">
      <DataTable
        aria-label="可调试参数"
        className="dts-reload-candidate-table"
        tableClassName="dts-reload-candidate-table__grid"
        rows={loading ? [] : rows}
        rowKey={(candidate) => candidate.bindingId}
        columns={columns}
        pageSize={pageSize}
        selectedRowKeys={selectedBindingIds}
        emptyMessage={hasActiveFilters || nameQuery.trim() ? "没有符合当前筛选条件的参数。" : "当前项目暂无支持 DTS 热重载并满足调试条件的参数。"}
        emptyState={loading ? <p role="status" className="text-sm text-muted-foreground">正在加载项目参数…</p> : undefined}
        toolbar={
          <div className="parameters-table-toolbar dts-reload-candidates-toolbar">
            <SearchField
              value={nameQuery}
              onValueChange={onNameQueryChange}
              placeholder="搜索参数名、描述、模块或路径"
              ariaLabel="按名称搜索参数"
            />
            <span className="parameters-table-count">
              显示 {listedCount} / {totalCount} 项
            </span>
            {hasActiveFilters || nameQuery.trim() ? <div className="dts-reload-active-filters" role="status">
              <span>{filterSummary || "已应用筛选"}</span>
              {onClearFilters ? <Button {...actionStyle("outline")} htmlType="button" onClick={onClearFilters}>清除全部筛选</Button> : null}
            </div> : null}
          </div>
        }
        renderRowActions={(candidate) => (
            <Button {...actionStyle("outline")} htmlType="button"
              className="dts-parameter-workbench-table__icon-action dts-reload-candidate-table__edit"
              aria-label={`编辑 ${actionName(candidate)}`}
              title="编辑参数"
              onClick={(event) => {
                event.currentTarget.focus();
                onEdit(candidate);
              }}
            >
              <Pencil size={16} strokeWidth={1.9} aria-hidden="true" />
            </Button>
        )}
      />
    </section></DesignProvider>
  );
}
