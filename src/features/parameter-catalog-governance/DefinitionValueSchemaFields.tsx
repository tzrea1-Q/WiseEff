import { Input } from "antd";
import { SelectControl } from "@/components/common/SelectControl";
import { DesignProvider } from "@/components/design-system/DesignProvider";

import {
  emptySchemaDraft, layer, maxArrayDepth, maxTypeDescription, shapeOptions, type SchemaDraft, type Shape
} from "./definitionSchema";

export function DefinitionValueSchemaFields({ draft, onChange, disabled, depth = 0 }: {
  draft: SchemaDraft | undefined;
  onChange: (value: SchemaDraft | undefined) => void;
  disabled: boolean;
  depth?: number;
}) {
  const label = depth === 0 ? "取值形状" : depth === 1 ? "数组元素类型" : `第 ${depth} 层数组元素类型`;
  const isArray = draft?.shape === "array";
  const hasBounds = isArray || draft?.shape === "integer" || draft?.shape === "number";
  const boundsLabel = isArray ? layer(depth) : depth ? "元素" : "";
  const descriptionLabel = depth ? "元素类型说明" : "类型说明";
  const options = shapeOptions.filter(option => option.value !== "array" || depth < maxArrayDepth || isArray);
  const update = (patch: Partial<Omit<SchemaDraft, "shape">>) => {
    if (draft) onChange({ ...draft, ...patch });
  };
  const changeShape = (shape: Shape | "unrestricted") => {
    if (shape === "unrestricted") {
      onChange(undefined);
    } else if ((draft?.shape === "integer" || draft?.shape === "number") && (shape === "integer" || shape === "number")) {
      onChange({ ...draft, shape });
    } else {
      onChange(emptySchemaDraft(shape));
    }
  };

  return <DesignProvider>
    <label className="definition-editor__field">
      <span className="definition-editor__field-label">{label}</span>
      <SelectControl
        ariaLabel={label}
        value={draft?.shape ?? "unrestricted"}
        options={depth ? [{ value: "unrestricted", label: "不限类型" }, ...options] : options}
        disabled={disabled}
        onValueChange={changeShape}
      />
    </label>
    {draft && hasBounds ? <div className="definition-editor__range-group">
      <label className="definition-editor__field">
        <span className="definition-editor__field-label">{boundsLabel}{isArray ? "最少项数" : "最小值"}</span>
        <Input className="definition-editor__text" disabled={disabled}
          inputMode={draft.shape === "number" ? "decimal" : "numeric"} value={draft.lower}
          onChange={event => update({ lower: event.target.value })} />
      </label>
      <label className="definition-editor__field">
        <span className="definition-editor__field-label">{boundsLabel}{isArray ? "最多项数" : "最大值"}</span>
        <Input className="definition-editor__text" disabled={disabled}
          inputMode={draft.shape === "number" ? "decimal" : "numeric"} value={draft.upper}
          onChange={event => update({ upper: event.target.value })} />
      </label>
    </div> : null}
    {draft?.shape === "mixed" ?
      <label className="definition-editor__field definition-editor__field--full">
        <span className="definition-editor__field-label">{descriptionLabel}</span>
        <Input className="definition-editor__text" disabled={disabled} value={draft.description} maxLength={maxTypeDescription} required
          onChange={event => update({ description: event.target.value })} />
      </label> : null}
    {isArray ? <div className="definition-editor__field--full definition-editor__fields definition-editor__array-items">
      <DefinitionValueSchemaFields draft={draft.items} depth={depth + 1} disabled={disabled}
        onChange={items => update({ items })} />
    </div> : null}
  </DesignProvider>;
}
