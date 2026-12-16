import { useMemo, type ReactNode } from "react";
import { Button, Tag } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { ListFilters } from "@/components/design-system/ListFilters";
import { actionStyle } from "@/components/design-system/actionStyle";
import { groupProjects } from "@/components/common/ProjectTree";
import { filterItems } from "@/lib/search";
import { projectAdminSearchProfile } from "@/lib/search/profiles";
import type { ParamAdminProjectsSearch } from "@/hooks/useParamAdminProjectsSearch";
import { PROJECT_ADMIN_STATUS_LABELS, type ParameterAdminProjectRow } from "@/parameterAdminProjects";
import { AdminListPage } from "@/components/layout/AdminListPage";
import { projectDeleteConfirmation } from "./DeleteProjectDialog";
import type { Column, DataTableSort } from "./DataTable";

type ProjectAdminTableProps = {
  rows: ParameterAdminProjectRow[];
  search: ParamAdminProjectsSearch;
  onUpdateSearch: (patch: Partial<ParamAdminProjectsSearch>) => void;
  onCreateProject: () => void;
  onEditProject: (projectId: string) => void;
  onDeleteProject: (projectId: string) => void | Promise<void>;
  onManageFiles: (projectId: string) => void;
  onOpenProjectPermissions?: (projectId: string) => void;
  onAdoptDefinitions?: (projectId: string) => void;
  onArchiveProject?: (projectId: string, archive: boolean) => void;
  onPreviewDeletion?: (projectId: string) => void;
  primaryActionLabel?: string;
  detailDrawer?: ReactNode;
};

const statusValues = Object.keys(PROJECT_ADMIN_STATUS_LABELS);

function groupByPlatform(rows: ParameterAdminProjectRow[]) {
  return groupProjects(rows, row => row.platformNames);
}

function tableSortFromSearch(sort: string): DataTableSort {
  switch (sort) {
    case "name-desc":
      return { key: "name", direction: "desc" };
    case "updated-asc":
      return { key: "updated", direction: "asc" };
    case "updated-desc":
      return { key: "updated", direction: "desc" };
    case "parameters-asc":
      return { key: "parameters", direction: "asc" };
    case "parameters-desc":
      return { key: "parameters", direction: "desc" };
    case "name-asc":
    default:
      return { key: "name", direction: "asc" };
  }
}

function nextSearchSort(key: string, current: DataTableSort) {
  const defaultDirection = key === "name" ? "asc" : "desc";
  const direction = current.key === key
    ? current.direction === "asc" ? "desc" : "asc"
    : defaultDirection;
  return `${key}-${direction}`;
}

export function ProjectAdminTable({
  rows,
  search,
  onUpdateSearch,
  onCreateProject,
  onEditProject,
  onDeleteProject,
  onManageFiles,
  onOpenProjectPermissions,
  onAdoptDefinitions,
  onArchiveProject,
  onPreviewDeletion,
  primaryActionLabel = "管理文件",
  detailDrawer
}: ProjectAdminTableProps) {
  const selectedStatuses = useMemo(() => search.statuses ?? [], [search.statuses]);
  const filteredRows = useMemo(
    () => {
      const searched = filterItems(rows, search.q, projectAdminSearchProfile);
      return searched.filter((row) => selectedStatuses.length === 0 ? row.status !== "archived" : selectedStatuses.includes(row.status));
    },
    [rows, search.q, selectedStatuses]
  );
  const filtersActive = search.q.trim().length > 0 || selectedStatuses.length > 0;
  const resetFilters = () => onUpdateSearch({ q: "", statuses: [] });
  const tableSort = tableSortFromSearch(search.sort);
  const toggleStatus = (value: string) => {
    const next = selectedStatuses.includes(value)
      ? selectedStatuses.filter((item) => item !== value)
      : [...selectedStatuses, value];
    onUpdateSearch({ statuses: next });
  };

  const columns: Column<ParameterAdminProjectRow>[] = [
    {
      key: "name",
      header: "项目名称",
      sortAccessor: (row) => row.name,
      render: (row) => <strong className="pl-5" title={row.name}>{row.name}</strong>
    },
    {
      key: "code",
      header: "项目代号",
      render: (row) => <span className="mono">{row.code}</span>
    },
    {
      key: "status",
      header: "状态",
      align: "center",
      headerFilter: {
        label: "状态",
        groupLabel: "状态筛选",
        values: statusValues,
        selectedValues: selectedStatuses,
        getValue: (row) => row.status,
        renderLabel: (value) => PROJECT_ADMIN_STATUS_LABELS[value] ?? value,
        onToggle: toggleStatus,
        onClear: () => onUpdateSearch({ statuses: [] })
      },
      render: (row) => (
        <Tag color={row.status === "initialized" ? "success" : row.status === "maintenance" ? "processing" : "default"}>
          {row.statusLabel}
        </Tag>
      )
    },
    {
      key: "conflicts",
      header: "冲突",
      align: "center",
      className: "tabular-nums",
      render: (row) =>
        row.openConflictCount > 0 ? (
          <Tag color="warning">{row.openConflictCount}</Tag>
        ) : (
          <span className="text-muted-foreground">0</span>
        )
    },
    {
      key: "baseline",
      header: "基线",
      align: "center",
      render: (row) => (
        <span
          className={
            row.releasedBaselineCount > 0
              ? "text-[var(--success)] font-semibold tabular-nums"
              : "text-muted-foreground tabular-nums"
          }
        >
          {row.baselineLabel}
        </span>
      )
    },
    {
      key: "modules",
      header: "模块",
      align: "center",
      className: "tabular-nums",
      render: (row) => row.moduleCount
    },
    {
      key: "parameters",
      header: "参数",
      align: "center",
      className: "tabular-nums",
      sortAccessor: (row) => row.parameterCount,
      render: (row) => row.parameterCount
    },
    {
      key: "updated",
      header: "最近更新",
      align: "center",
      className: "tabular-nums",
      sortAccessor: (row) => row.updatedAt,
      render: (row) => row.updatedAtLabel
    }
  ];

  return (
    <DesignProvider><AdminListPage
      label="项目清单"
      detailDrawer={detailDrawer}
      headerActions={<Button {...actionStyle("primary")} htmlType="button" onClick={onCreateProject}>新建项目</Button>}
      headerContent={<>
        <p>展开平台查看项目，按项目名称、参数数量或更新时间在平台内排序。</p>
        {rows.some((row) => row.canonicalOwned) ?
          <p id="canonical-project-retention-policy">{onPreviewDeletion ? "彻底删除前请打开删除影响预览，核对范围与保留资源。" : "项目需保留规范历史，不能删除；可归档后从默认清单收起。"}</p> : null}
      </>}
      table={{
        ariaLabel: "项目管理列表", rows: filteredRows, rowKey: (row) => row.id, columns, pageSize: 10,
        groupRows: groupByPlatform, groupResetKey: JSON.stringify([search.q, selectedStatuses]),
        page: search.page ?? 1, onPageChange: (page) => onUpdateSearch({ page }), sort: tableSort,
        onSort: (key) => onUpdateSearch({ sort: nextSearchSort(key, tableSort) }),
        onRowClick: (row) => onManageFiles(row.id)
      }}
      filterBar={<ListFilters
        search={{ value: search.q, onValueChange: (value) => onUpdateSearch({ q: value }),
          placeholder: "搜索平台、项目、代号或 ID", ariaLabel: "搜索项目" }}
        active={filtersActive} onReset={resetFilters} matched={filteredRows.length} total={rows.length}
      />}
      emptyState={{ message: filtersActive ? "没有匹配的项目。" : "暂无项目。",
        actionLabel: filtersActive ? "清除筛选条件" : "新建项目",
        onAction: filtersActive ? resetFilters : onCreateProject }}
      rowActions={(row) => ({
        label: `${row.name}操作`,
        primaryAction: { id: "configure", label: primaryActionLabel, ariaLabel: `${primaryActionLabel} ${row.name}`, onSelect: () => onManageFiles(row.id) },
        items: [
          ...(onAdoptDefinitions && row.status !== "archived" ? [{ id: "adopt-definitions", label: "采用定义修订",
            ariaLabel: `采用定义修订 ${row.name}`, onSelect: () => onAdoptDefinitions(row.id) }] : []),
          ...(onOpenProjectPermissions ? [{ id: "permissions", label: "项目权限", ariaLabel: `项目权限 ${row.name}`, onSelect: () => onOpenProjectPermissions(row.id) }] : []),
          { id: "edit", label: "编辑", ariaLabel: `编辑 ${row.name}`, onSelect: () => onEditProject(row.id) },
          ...(onArchiveProject ? [{ id: "archive", label: row.status === "archived" ? "恢复项目" : "归档",
            ariaLabel: `${row.status === "archived" ? "恢复项目" : "归档"} ${row.name}`,
            onSelect: () => onArchiveProject(row.id, row.status !== "archived") }] : []),
          ...(onPreviewDeletion ? [{ id: "deletion-preview", label: "彻底删除…", ariaLabel: `彻底删除… ${row.name}`,
            destructive: true as const, onRequestConfirmation: () => onPreviewDeletion(row.id) }] : []),
          ...(!onPreviewDeletion ? [{ id: "delete", label: "删除", ariaLabel: `删除 ${row.name}`, disabled: row.canonicalOwned,
            descriptionId: row.canonicalOwned ? "canonical-project-retention-policy" : undefined,
            destructive: true as const, confirmation: projectDeleteConfirmation(row), onSelect: () => onDeleteProject(row.id) }] : [])
        ]
      })}
    /></DesignProvider>
  );
}
