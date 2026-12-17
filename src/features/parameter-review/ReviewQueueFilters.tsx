import { memo, useMemo, type Dispatch, type SetStateAction } from "react";
import { ColumnFilter } from "@/components/ColumnFilter";
import { SelectControl } from "@/components/common/SelectControl";
import { toggleFilterValue, uniqueFilterValues, type HeaderFilterState } from "@/components/tableFilterUtils";
import type { TreeFilterNode } from "@/domain/tree-filter/treeFilter";
import type { ReviewInboxRow } from "./ReviewInbox";
import { reviewTypeLabels } from "./ReviewQueueRow";

const typeOptions = Object.entries(reviewTypeLabels).map(([value, label]) => ({ value, label }));

// Mount only while expanded. The inbox owns applied filters so closing this
// panel discards open popovers and search text, never the selected criteria.
export const ReviewQueueFilters = memo(function ReviewQueueFilters({ rows, type, onType, projectId, projectLabel, moduleNodes,
  mineOnly, disabled, filters, setFilters }: {
  rows: readonly ReviewInboxRow[];
  type: string;
  onType: (value: string) => void;
  projectId: string;
  projectLabel?: (id: string) => string;
  moduleNodes: readonly TreeFilterNode[];
  mineOnly: boolean;
  disabled: boolean;
  filters: HeaderFilterState;
  setFilters: Dispatch<SetStateAction<HeaderFilterState>>;
}) {
  const options = useMemo(() => ({
    multipleModules: rows.some(row => row.module !== rows[0].module),
    // Missing project IDs still warrant a picker, even if it has no options.
    projects: projectLabel && rows.some(row => row.projectId !== projectId)
      ? uniqueFilterValues(rows, row => row.projectId) : null,
    submitters: mineOnly ? [] : uniqueFilterValues(rows, row => row.submitter),
    statuses: uniqueFilterValues(rows, row => row.status)
  }), [rows, mineOnly, projectId, projectLabel]);

  function flat(field: "projectId" | "submitter" | "status", label: string, values: string[]) {
    const project = field === "projectId";
    return <div><span>{label}</span><ColumnFilter label={label} groupLabel={`${label}筛选`}
      groupByPlatform={project} renderLabel={project ? projectLabel : undefined}
      values={values} selectedValues={filters[field] ?? []}
      onToggle={value => setFilters(current => ({ ...current, [field]: toggleFilterValue(current[field] ?? [], value) }))}
      onClear={() => setFilters(current => ({ ...current, [field]: [] }))} /></div>;
  }

  return <>
    <legend className="sr-only">按字段筛选</legend>
    <label>类型<SelectControl size="filter" disabled={disabled} ariaLabel="变更类型" value={type}
      onValueChange={onType} options={typeOptions} /></label>
    {options.projects ? flat("projectId", "项目", options.projects) : null}
    {options.multipleModules || filters.module?.length ? <div><span>模块</span>
      <ColumnFilter label="模块" groupLabel="模块筛选" mode="tree" treeNodes={moduleNodes}
        treeSearchable selectedTreeIds={filters.module ?? []}
        onTreeChange={values => setFilters(current => ({ ...current, module: values }))}
        onClear={() => setFilters(current => ({ ...current, module: [] }))} />
    </div> : null}
    {!mineOnly && (options.submitters.length > 1 || filters.submitter?.length)
      ? flat("submitter", "提交人", options.submitters) : null}
    {options.statuses.length > 1 || filters.status?.length ? flat("status", "状态", options.statuses) : null}
  </>;
});
