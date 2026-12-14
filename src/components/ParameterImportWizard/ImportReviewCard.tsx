import { Button, Input } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { useEffect, useId, useState } from "react";
import { RiskPicker } from "@/components/RiskPicker";
import { SelectControl } from "@/components/common/SelectControl";
import type { ParsedImportRow, ReviewedImportRow } from "@/application/parameters/import/types";
import type { Project } from "@/domain/prototype/types";
import type { PowerManagementParameterTemplate } from "@/powerManagementConfig";

export type ImportReviewCardProps = {
  row: ReviewedImportRow;
  drafts?: Map<string, ReviewDraft>;
  issueRef?: (node: HTMLElement | null) => void;
  projects: Project[];
  moduleNames: string[];
  libraryParameters: PowerManagementParameterTemplate[];
  onApprove: (rowId: string) => void;
  onSkip: (rowId: string, reason: string) => void;
  onUpdate: (rowId: string, patch: Partial<ParsedImportRow>) => void;
  onConfirmNew: (rowId: string, patch: Partial<ParsedImportRow>) => void;
};

type EditableFields = Pick<
  ParsedImportRow,
  | "name"
  | "module"
  | "currentValue"
  | "recommendedValue"
  | "range"
  | "unit"
  | "risk"
  | "description"
  | "explanation"
  | "configFormat"
>;

export type ReviewDraft = {
  mode: "view" | "editing" | "skipping";
  draft: EditableFields;
  skipReason: string;
  moduleInput: string;
};

type DiffField = {
  key: "currentValue" | "recommendedValue" | "range" | "unit" | "risk";
  label: string;
};

const DIFF_FIELDS: DiffField[] = [
  { key: "currentValue", label: "当前值" },
  { key: "recommendedValue", label: "推荐值" },
  { key: "range", label: "范围" },
  { key: "unit", label: "单位" },
  { key: "risk", label: "风险" }
];

const STATUS_LABEL: Record<ReviewedImportRow["status"], string> = {
  pending: "待核对",
  approved: "已通过",
  skipped: "已跳过",
  "needs-module": "待补全模块",
  conflict: "冲突",
  "new-confirmed": "已创建",
  unmatched: "未匹配"
};

function buildModuleOptions(modules: readonly string[], currentModule: string) {
  const moduleSet = new Set(modules.map((moduleName) => moduleName.trim()).filter(Boolean));
  if (currentModule.trim()) {
    moduleSet.add(currentModule.trim());
  }
  return Array.from(moduleSet).sort((left, right) => left.localeCompare(right));
}

function ImportModuleSelect({
  value,
  onChange,
  moduleNames,
  ariaLabel
}: {
  value: string;
  onChange: (value: string) => void;
  moduleNames: string[];
  ariaLabel: string;
}) {
  const options = buildModuleOptions(moduleNames, value);

  return (
    <label className="import-review-module-select">
      <span>模块</span>
      <SelectControl ariaLabel={ariaLabel} value={value} onValueChange={onChange} options={[
        { value: "", label: "请选择模块", disabled: true },
        ...options.map((moduleName) => ({ value: moduleName, label: moduleName }))
      ]} />
    </label>
  );
}

function toEditableFields(row: ReviewedImportRow): EditableFields {
  return {
    name: row.name,
    module: row.module,
    currentValue: row.currentValue ?? "",
    recommendedValue: row.recommendedValue ?? "",
    range: row.range ?? "",
    unit: row.unit ?? "",
    risk: row.risk ?? "Medium",
    description: row.description ?? "",
    explanation: row.explanation ?? "",
    configFormat: row.configFormat ?? ""
  };
}

export function ImportReviewCard({
  row,
  drafts,
  issueRef,
  moduleNames,
  onApprove,
  onSkip,
  onUpdate
}: ImportReviewCardProps) {
  const fieldId = useId();
  const [initial] = useState(() => drafts?.get(row.rowId));
  const [mode, setMode] = useState<ReviewDraft["mode"]>(initial?.mode ?? "view");
  const [draft, setDraft] = useState<EditableFields>(() => initial?.draft ?? toEditableFields(row));
  const [skipReason, setSkipReason] = useState(initial?.skipReason ?? row.skipReason ?? "");
  const [moduleInput, setModuleInput] = useState(initial?.moduleInput ?? row.module);
  const isUnmatched = row.status === "unmatched";

  useEffect(() => {
    if (mode === "view" && (row.status !== "needs-module" || moduleInput === row.module)) {
      drafts?.delete(row.rowId);
    } else {
      drafts?.set(row.rowId, { mode, draft, skipReason, moduleInput });
    }
  }, [drafts, row.rowId, row.status, row.module, mode, draft, skipReason, moduleInput]);

  const startEdit = () => {
    setDraft(toEditableFields(row));
    setMode("editing");
  };

  const cancelEdit = () => setMode("view");

  const saveEdit = () => {
    onUpdate(row.rowId, { ...draft, name: draft.name.trim(), module: draft.module.trim() });
    setMode("view");
  };

  const startSkip = () => {
    setSkipReason(row.skipReason ?? "");
    setMode("skipping");
  };

  const cancelSkip = () => setMode("view");

  const confirmSkip = () => {
    onSkip(row.rowId, skipReason.trim());
    setMode("view");
  };

  const confirmModule = () => {
    if (!moduleInput.trim()) {
      return;
    }
    onUpdate(row.rowId, { module: moduleInput.trim() });
  };

  const renderActions = () => {
    if (mode === "editing") {
      return (
        <div className="import-review-edit-form">
          <div className="parameter-import-wizard-grid">
            <label>
              <span>参数名</span>
              <Input aria-label="编辑参数名" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
            </label>
            <ImportModuleSelect
              ariaLabel="编辑模块"
              value={draft.module}
              moduleNames={moduleNames}
              onChange={(module) => setDraft({ ...draft, module })}
            />
            <label htmlFor={`${fieldId}-current`}>
              <span>当前值</span>
              <Input.TextArea id={`${fieldId}-current`} aria-label="编辑当前值" rows={4} value={draft.currentValue ?? ""} onChange={(event) => setDraft({ ...draft, currentValue: event.target.value })} />
            </label>
            <label htmlFor={`${fieldId}-recommended`}>
              <span>推荐值</span>
              <Input.TextArea id={`${fieldId}-recommended`}
                aria-label="编辑推荐值"
                rows={4}
                value={draft.recommendedValue ?? ""}
                onChange={(event) => setDraft({ ...draft, recommendedValue: event.target.value })}
              />
            </label>
            <label>
              <span>范围</span>
              <Input aria-label="编辑范围" value={draft.range ?? ""} onChange={(event) => setDraft({ ...draft, range: event.target.value })} />
            </label>
            <label>
              <span>单位</span>
              <Input aria-label="编辑单位" value={draft.unit ?? ""} onChange={(event) => setDraft({ ...draft, unit: event.target.value })} />
            </label>
            <div className="parameter-import-wizard-field">
              <span>风险</span>
              <RiskPicker value={draft.risk ?? "Medium"} onChange={(risk) => setDraft({ ...draft, risk })} />
            </div>
          </div>
          <div className="dialog-actions">
            <Button {...actionStyle("outline")} htmlType="button" onClick={cancelEdit}>
              取消
            </Button>
            <Button {...actionStyle("primary")} htmlType="button" onClick={saveEdit}>
              保存
            </Button>
          </div>
        </div>
      );
    }

    if (mode === "skipping") {
      return (
        <div className="import-review-skip-form">
          <label htmlFor={`${fieldId}-skip`}>
            <span>跳过原因</span>
            <Input.TextArea id={`${fieldId}-skip`} aria-label="跳过原因" rows={2} value={skipReason} onChange={(event) => setSkipReason(event.target.value)} />
          </label>
          <div className="dialog-actions">
            <Button {...actionStyle("outline")} htmlType="button" onClick={cancelSkip}>
              取消
            </Button>
            <Button {...actionStyle("primary")} htmlType="button" onClick={confirmSkip}>
              确认跳过
            </Button>
          </div>
        </div>
      );
    }

    switch (row.status) {
      case "needs-module":
        return (
          <div className="import-review-module-form">
            <p className="import-review-message" role="alert">
              该行缺少模块信息，请填写模块后再通过。
            </p>
            <ImportModuleSelect
              ariaLabel="补全模块"
              value={moduleInput}
              moduleNames={moduleNames}
              onChange={setModuleInput}
            />
            <div className="dialog-actions">
              <Button {...actionStyle("outline")} htmlType="button" onClick={startSkip}>
                跳过
              </Button>
              <Button {...actionStyle("primary")} htmlType="button" disabled={!moduleInput.trim()} onClick={confirmModule}>
                确认模块
              </Button>
            </div>
          </div>
        );
      case "conflict":
        return (
          <div className="import-review-conflict">
            <p className="import-review-message" role="alert">
              该行的参数名 + 模块组合与本批次其他行重复，请编辑修改后再通过，或选择跳过。
            </p>
            <div className="dialog-actions">
              <Button {...actionStyle("outline")} htmlType="button" onClick={startSkip}>
                跳过
              </Button>
              <Button {...actionStyle("primary")} htmlType="button" onClick={startEdit}>
                编辑
              </Button>
            </div>
          </div>
        );
      case "approved":
        return <p className="import-review-status-summary">已通过，将在应用阶段更新到参数库。</p>;
      case "skipped":
        return <p className="import-review-status-summary">跳过原因：{row.skipReason || "（未填写原因）"}</p>;
      case "new-confirmed":
        return <p className="import-review-status-summary">已确认新增，将在应用阶段创建到参数库。</p>;
      case "unmatched":
        return (
          <div className="import-review-unmatched">
            <p className="import-review-message" role="status">
              该行未匹配到当前 Catalog 绑定，导入不会创建定义或当前值。请在参数工作台对已有绑定做类型化编辑，或在定义工作区走受治理的登记／编写。
            </p>
            <div className="dialog-actions">
              <Button {...actionStyle("outline")} htmlType="button" onClick={startSkip}>
                跳过
              </Button>
            </div>
          </div>
        );
      case "pending":
      default:
        return (
          <div className="dialog-actions">
            <Button {...actionStyle("outline")} htmlType="button" onClick={startSkip}>
              跳过
            </Button>
            <Button {...actionStyle("outline")} htmlType="button" onClick={startEdit}>
              编辑
            </Button>
            <Button {...actionStyle("primary")} htmlType="button" onClick={() => onApprove(row.rowId)}>
              通过
            </Button>
          </div>
        );
    }
  };

  return (
    <DesignProvider><section className="import-review-card" ref={issueRef} tabIndex={issueRef ? -1 : undefined} aria-label={`导入行 ${row.name || "未命名参数"}`}>
      <header className="import-review-card-header">
        <div className="import-review-card-heading">
          <strong>{row.name || "（未命名）"}</strong>
          <span className="import-review-card-module">{row.module || "（未填写模块）"}</span>
        </div>
        <div className="import-review-card-badges">
          <span className="import-review-status-badge">{STATUS_LABEL[row.status]}</span>
          {isUnmatched ? <span className="import-review-badge-new">不会应用</span> : null}
        </div>
      </header>

      {row.existingParameter ? (
        <table className="import-review-diff-table" aria-label="字段差异">
          <thead>
            <tr>
              <th>字段</th>
              <th>库中值</th>
              <th>导入值</th>
            </tr>
          </thead>
          <tbody>
            {DIFF_FIELDS.map(({ key, label }) => {
              const existingValue = String(row.existingParameter?.[key] ?? "");
              const importedValue = String(row[key] ?? "");
              const changed = existingValue !== importedValue;
              return (
                <tr key={key} className={changed ? "import-review-diff-row import-review-diff-row--changed" : "import-review-diff-row"}>
                  <td>{label}</td>
                  <td><pre className="parameter-value-content" aria-label={`${label}：库中值`} tabIndex={0 /* eslint-disable-line jsx-a11y/no-noninteractive-tabindex -- Complete import values support keyboard scrolling. */}>{existingValue || "—"}</pre></td>
                  <td><pre className="parameter-value-content" aria-label={`${label}：导入值`} tabIndex={0 /* eslint-disable-line jsx-a11y/no-noninteractive-tabindex -- Complete import values support keyboard scrolling. */}>{importedValue || "—"}</pre></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : null}

      {renderActions()}
    </section></DesignProvider>
  );
}
