import { Button, Checkbox } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import type { ReactNode } from "react";
import { DataTable, type Column } from "@/components/admin";
import type { CatalogDefinitionResponse } from "@/infrastructure/http/parameterCatalogDtos";
import { catalogLifecycleLabel } from "./catalogPresentation";
import { catalogDefinitionsLabel } from "./copy";

type Definition = CatalogDefinitionResponse["item"];

export function DefinitionTable({ rows, columns, compact, selectedDefinitionId, onOpen, canEdit, ownerStatusLabel,
  renderActions, emptyState, selectedIds, onSelectionChange }: {
  rows: Definition[];
  columns: Column<Definition>[];
  compact: boolean;
  selectedDefinitionId?: string;
  onOpen: (definition: Definition) => void;
  canEdit: (definition: Definition) => boolean;
  ownerStatusLabel: (definition: Definition) => string | null;
  renderActions: (definition: Definition) => ReactNode;
  emptyState?: ReactNode;
  selectedIds?: readonly string[];
  onSelectionChange?: (definition: Definition, selected: boolean) => void;
}) {
  // Keep label clicks as well as keyboard toggles out of the row's open action.
  const checkbox = (row: Definition) => onSelectionChange ? <span role="presentation" onClick={(event) => event.stopPropagation()}>
    <Checkbox aria-label={`选择 ${row.propertyKey}`} checked={selectedIds?.includes(row.id) ?? false}
      onChange={(event) => onSelectionChange(row, event.target.checked)} />
  </span> : null;
  if (compact) return <DesignProvider><div className="parameter-catalog__cards parameter-catalog__table-wrap--mobile">
    {rows.map((item) => <div key={item.id} className="parameter-catalog__card-row">
      {checkbox(item)}
      <Button {...actionStyle("outline")} htmlType="button" className="parameter-catalog__card" aria-pressed={item.id === selectedDefinitionId}
        onClick={() => onOpen(item)}>
        <code className="parameter-catalog__subject-name">{item.propertyKey}</code>
        <span>{item.currentRevision.displayName || "—"}</span>
        <span className="parameter-catalog__subject-meta">{item.subject.canonicalName} · {catalogLifecycleLabel(item.lifecycle)}{ownerStatusLabel(item) ? ` · ${ownerStatusLabel(item)}` : ""}</span>
      </Button>
      <Button {...actionStyle("outline", "sm")} htmlType="button" aria-label={`${canEdit(item) ? "编辑" : "查看"} ${item.propertyKey}`}
        data-catalog-row-action={canEdit(item) ? "edit" : "read"} onClick={() => onOpen(item)}>{canEdit(item) ? "编辑" : "查看"}</Button>
      {renderActions(item)}
    </div>)}
  </div></DesignProvider>;
  return <DesignProvider><div className="parameter-catalog__table-wrap--desktop">
    <DataTable rows={rows} rowKey={(row) => row.id}
      columns={onSelectionChange ? [{ key: "selection", header: "选择", render: checkbox }, ...columns] : columns}
      tableClassName="parameter-catalog__table" selectedRowKey={selectedDefinitionId} onRowClick={onOpen}
      aria-label={catalogDefinitionsLabel} pageSize={Math.max(rows.length, 1)} renderRowActions={renderActions} emptyState={emptyState} />
  </div></DesignProvider>;
}
