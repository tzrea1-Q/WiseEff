import { useId, useState, type ReactNode } from "react";
import { Input } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import type { ModuleImportance } from "@/domain/parameter-topology/moduleRegistry";
import type { ParameterModuleDraft } from "@/powerManagementConfig";
import { shouldShowFieldError } from "@/components/common/fieldValidation";
import { SelectControl } from "@/components/common/SelectControl";

const IMPORTANCE_OPTIONS: Array<{ value: ModuleImportance; label: string }> = [
  { value: "high", label: "高" },
  { value: "medium", label: "中" },
  { value: "low", label: "低" }
];

export function ModuleDefinitionForm({
  module,
  existingNames,
  currentName,
  onChange,
  readOnly = false,
  showErrors = false,
  showImportance = false,
  importance = "medium",
  onImportanceChange,
  leading = null,
  trailing = null
}: {
  module: ParameterModuleDraft;
  existingNames: readonly string[];
  currentName?: string;
  onChange: (patch: Partial<ParameterModuleDraft>) => void;
  readOnly?: boolean;
  showErrors?: boolean;
  /** When true, show business-module importance (parameter attribution only). */
  showImportance?: boolean;
  importance?: ModuleImportance;
  onImportanceChange?: (value: ModuleImportance) => void;
  /** Extra fields rendered inside the same styled form (e.g. create kind / parent). */
  leading?: ReactNode;
  trailing?: ReactNode;
}) {
  const [nameTouched, setNameTouched] = useState(false);
  const nameErrorId = useId();
  const descriptionId = useId();
  const scopeId = useId();
  const nameError = getModuleNameError(module.name, existingNames, currentName);
  const visibleNameError = shouldShowFieldError(nameError, { touched: nameTouched, submitted: showErrors });
  const importanceVisible = showImportance;

  return (
    <DesignProvider><form className="param-module-def-form" onSubmit={(event) => {
      event.preventDefault();
      event.stopPropagation();
    }}>
      {leading}
      <label>
        模块名称
        <Input
          status={visibleNameError ? "error" : undefined}
          aria-describedby={visibleNameError ? nameErrorId : undefined}
          aria-invalid={visibleNameError ? "true" : "false"}
          aria-label="模块名称"
          value={module.name}
          readOnly={readOnly}
          onBlur={() => setNameTouched(true)}
          onChange={readOnly ? undefined : (event) => onChange({ name: event.target.value })}
        />
        {visibleNameError ? <span id={nameErrorId} role="alert" className="field-error">{nameError}</span> : null}
      </label>
      {importanceVisible ? (
        <label>
          重要性
          <SelectControl
            ariaLabel="模块重要性"
            value={importance}
            disabled={readOnly}
            onValueChange={(value) => onImportanceChange?.(value)}
            options={IMPORTANCE_OPTIONS}
          />
        </label>
      ) : null}
      <label htmlFor={descriptionId}>
        展示描述
        <Input.TextArea
          id={descriptionId}
          aria-label="模块展示描述"
          rows={2}
          value={module.description}
          readOnly={readOnly}
          onChange={readOnly ? undefined : (event) => onChange({ description: event.target.value })}
        />
      </label>
      <label htmlFor={scopeId}>
        适用范围
        <Input.TextArea
          id={scopeId}
          aria-label="适用范围"
          rows={2}
          placeholder="说明该模块覆盖的业务范围与治理边界"
          value={module.scope}
          readOnly={readOnly}
          onChange={readOnly ? undefined : (event) => onChange({ scope: event.target.value })}
        />
      </label>
      {trailing}
    </form></DesignProvider>
  );
}

export function getModuleNameError(name: string, existingNames: readonly string[], currentName?: string) {
  const trimmed = name.trim();
  if (!trimmed) {
    return "模块名称不能为空";
  }
  if (trimmed !== currentName && existingNames.includes(trimmed)) {
    return "已存在同名模块";
  }
  return null;
}

export function canSubmitModuleDraft(module: ParameterModuleDraft, existingNames: readonly string[], currentName?: string) {
  return !getModuleNameError(module.name, existingNames, currentName);
}
