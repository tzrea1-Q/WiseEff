import { SearchField } from "@/components/common/SearchField";
import { useState } from "react";
import { DataTable, type DataTableSort } from "@/components/admin/DataTable";
import { LibrarySelectFilter } from "@/components/admin/LibrarySelectFilter";
import { ModuleTreeSelect } from "@/components/common/ModuleTreeSelect";
import {
  filterDebugParameterLibrary,
  getDebugParameterCoverage,
  riskWeight,
  type DebugAdminSearch,
  type DebugParameterLibraryRow
} from "./debugAdminLibraryFilters";
import { getDebugValueFormatLabel } from "@/debugValueKind";
import type { FlatModuleNode } from "@/domain/modules/moduleTree";
import "@/components/admin/debug-admin-library-table.css";

const RISK_LABEL = {
  High: "高",
  Medium: "中",
  Low: "低"
} as const;

const RISK_OPTIONS = [
  { value: "all", label: "全部风险" },
  { value: "high", label: RISK_LABEL.High },
  { value: "medium", label: RISK_LABEL.Medium },
  { value: "low", label: RISK_LABEL.Low }
] as const;

const COVERAGE_LABEL: Record<DebugAdminSearch["coverage"], string> = {
  all: "全部",
  dual: "双协议",
  "hdc-only": "HDC 已配置",
  "adb-only": "ADB 已配置",
  "missing-binding": "缺 HDC / ADB",
  archived: "已归档",
  disabled: "已停用"
};

const COVERAGE_OPTIONS = (Object.keys(COVERAGE_LABEL) as DebugAdminSearch["coverage"][]).map(
  (value) => ({ value, label: COVERAGE_LABEL[value] })
);

function coverageLabel(parameter: DebugParameterLibraryRow) {
  return COVERAGE_LABEL[getDebugParameterCoverage(parameter)];
}

const LIBRARY_PAGE_SIZE = 50;

function parseLibrarySort(sort: string): DataTableSort {
  if (sort.endsWith("-desc")) {
    return { key: sort.slice(0, -5), direction: "desc" };
  }
  if (sort.endsWith("-asc")) {
    return { key: sort.slice(0, -4), direction: "asc" };
  }
  return { key: "name", direction: "asc" };
}

export type DebugParameterLibraryTableProps = {
  parameters: readonly DebugParameterLibraryRow[];
  moduleNodes: readonly FlatModuleNode[];
  runtimeMode: "mock" | "api";
  search: DebugAdminSearch;
  onUpdateSearch: (patch: Partial<DebugAdminSearch>) => void;
  onEditDefinition: (parameterId: string) => void;
  onEditBindings: (parameterId: string) => void;
  onArchive: (parameterId: string) => void;
  onCreate?: () => void;
  canEdit?: boolean;
  loading?: boolean;
};

export function DebugParameterLibraryTable({
  parameters,
  moduleNodes,
  runtimeMode,
  search,
  onUpdateSearch,
  onEditDefinition,
  onEditBindings,
  onArchive,
  onCreate,
  canEdit = true,
  loading = false
}: DebugParameterLibraryTableProps) {
  const [coverageOpen, setCoverageOpen] = useState(false);
  const mockMode = runtimeMode === "mock";
  const filtered = filterDebugParameterLibrary(parameters, search, moduleNodes);
  const filtersActive =
    search.q.trim().length > 0 ||
    search.risk !== "all" ||
    search.modules.length > 0 ||
    search.coverage !== "all";
  const tableSort = parseLibrarySort(search.sort);

  const clearFilters = () => {
    onUpdateSearch({
      q: "",
      risk: "all",
      modules: [],
      coverage: "all"
    });
  };

  const rowActionsDisabled = (parameter: DebugParameterLibraryRow) =>
    Boolean(parameter.archivedAt) || !canEdit;

  return (
    <section className="parameters-table param-admin-library-table debug-admin-library-table" aria-label="可调参数目录">
      <div className="parameters-table-heading">
        <div>
          <h2>可调参数目录</h2>
          <p>维护调试可调参数定义与 HDC / ADB 路径绑定，通过操作列进入弹窗编辑。</p>
        </div>
        <div className="param-admin-library-heading-actions">
          {onCreate ? (
            <button className="button subtle" type="button" onClick={onCreate}>
              新增参数
            </button>
          ) : null}
        </div>
      </div>

      <DataTable
        aria-label="可调参数目录"
        className="debug-admin-library-datatable"
        rows={loading ? [] : filtered}
        rowKey={(parameter) => parameter.id}
        pageSize={LIBRARY_PAGE_SIZE}
        sort={tableSort}
        onSort={(key) => {
          const nextDirection = tableSort.key === key && tableSort.direction === "asc" ? "desc" : "asc";
          onUpdateSearch({ sort: `${key}-${nextDirection}` });
        }}
        onRowClick={
          canEdit && !loading
            ? (parameter) => {
                if (!rowActionsDisabled(parameter)) {
                  onEditDefinition(parameter.id);
                }
              }
            : undefined
        }
        emptyState={
          loading ? (
            <p className="text-sm text-muted-foreground">加载中…</p>
          ) : (
            <div>
              <p className="text-sm text-muted-foreground">没有匹配的参数。</p>
              {filtersActive ? (
                <button type="button" className="button subtle" onClick={clearFilters}>
                  清除筛选条件
                </button>
              ) : null}
            </div>
          )
        }
        toolbar={
          <div className="parameters-table-toolbar">
            <SearchField
              value={search.q}
              onValueChange={(value) => onUpdateSearch({ q: value })}
              placeholder="搜索参数、Key、模块或说明"
              ariaLabel="搜索可调参数"
              disabled={loading}
            />
            <div className="parameters-table-filters param-admin-library-filters">
              <LibrarySelectFilter
                ariaLabel="风险等级"
                options={RISK_OPTIONS}
                value={search.risk}
                disabled={loading}
                onChange={(risk) => onUpdateSearch({ risk })}
              />
              <ModuleTreeSelect
                label="模块"
                mode="multi-filter"
                nodes={moduleNodes}
                value={search.modules}
                onChange={(modules) => onUpdateSearch({ modules: typeof modules === "string" ? [modules] : modules })}
                disabled={loading}
              />
              {!mockMode ? (
                <div className="dropdown-root">
                  <button
                    aria-expanded={coverageOpen}
                    aria-haspopup="listbox"
                    className="dropdown-trigger"
                    type="button"
                    onClick={() => setCoverageOpen((current) => !current)}
                    disabled={loading}
                  >
                    覆盖{search.coverage !== "all" ? ` · ${COVERAGE_LABEL[search.coverage]}` : ""} ▾
                  </button>
                  {coverageOpen ? (
                    <div className="dropdown-menu" role="listbox">
                      {COVERAGE_OPTIONS.map((option) => (
                        <label className="dropdown-item" key={option.value}>
                          <input
                            aria-label={option.label}
                            checked={search.coverage === option.value}
                            name="debug-coverage"
                            type="radio"
                            onChange={() => {
                              onUpdateSearch({ coverage: option.value });
                              setCoverageOpen(false);
                            }}
                          />
                          <span>{option.label}</span>
                        </label>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
              {filtersActive ? (
                <button aria-label="清除筛选" className="clear-filters" type="button" onClick={clearFilters}>
                  清除筛选
                </button>
              ) : null}
            </div>
            <span className="parameters-table-count">
              {filtered.length} / {parameters.length} 项
            </span>
          </div>
        }
        columns={[
          {
            key: "name",
            header: "参数名",
            sortAccessor: (parameter) => parameter.name,
            render: (parameter) => (
              <div className="debug-admin-library-name">
                <strong>{parameter.name}</strong>
                {parameter.description ? <small>{parameter.description}</small> : null}
              </div>
            )
          },
          {
            key: "risk",
            header: "风险",
            sortAccessor: (parameter) => riskWeight[parameter.risk],
            render: (parameter) => (
              <span className={`risk-badge ${parameter.risk.toLowerCase()}`}>{RISK_LABEL[parameter.risk]}</span>
            )
          },
          {
            key: "format",
            header: "格式",
            sortAccessor: (parameter) => getDebugValueFormatLabel(parameter),
            render: (parameter) => (
              <span className="debug-admin-format-badge">{getDebugValueFormatLabel(parameter)}</span>
            )
          },
          {
            key: "coverage",
            header: "覆盖",
            sortAccessor: coverageLabel,
            render: (parameter) => (
              <span className="debug-admin-coverage-badge">
                {coverageLabel(parameter)}
              </span>
            )
          }
        ]}
        renderRowActions={(parameter) => {
          const disabled = rowActionsDisabled(parameter) || loading;
          return (
            <div className="param-admin-row-actions">
              <button
                type="button"
                className="button subtle param-admin-row-action"
                disabled={disabled}
                onClick={() => onEditDefinition(parameter.id)}
              >
                修改
              </button>
              <button
                type="button"
                className="button subtle param-admin-row-action"
                disabled={disabled}
                onClick={() => onEditBindings(parameter.id)}
              >
                路径绑定
              </button>
              <button
                type="button"
                className="button danger param-admin-row-action"
                disabled={disabled}
                aria-label={`归档 ${parameter.name}`}
                onClick={() => onArchive(parameter.id)}
              >
                归档
              </button>
            </div>
          );
        }}
      />
    </section>
  );
}
