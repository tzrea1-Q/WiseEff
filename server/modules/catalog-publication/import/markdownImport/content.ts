import type { ContractJsonValue } from "../../../parameter-catalog-contract/index";
import type { CatalogReleaseDefinitionDocument } from "../../../catalog-kernel/compiler/types";
import { CATALOG_CAPABILITY_ALLOW_LIST, validateDtsExamples, validateSupportedDefinitionContent } from "../../builder/capabilities";
import { MAX_DEFINITION_UNIT_CHARS, type SupportedDefinitionContent, type SupportedValueSchema } from "../../builder/types";
import { dtsExampleMessages } from "../../../../../src/domain/parameter-catalog/dtsExamples";
import { diagnostic, type Definition, type Field, type ImportDiagnostic, type Subject } from "./types";
import { formatValueType, unwrapArraySchema } from "./schema";

export const IMPORT_FIELDS = {
  operation: "操作", type: "类型", typeConstraints: "类型约束", typeDescription: "类型说明", unit: "单位", minimum: "最小值", maximum: "最大值",
  minItems: "最少项数", maxItems: "最多项数", example: "示例", description: "简述", documentation: "说明",
  supportsDtsHotReload: "支持 DTS 热重载",
} as const;
const ALLOWED_FIELDS = new Set<string>(Object.values(IMPORT_FIELDS));

export const isRevisionEntry = (definition: Definition) =>
  definition.fields.some((field) => field.name === IMPORT_FIELDS.operation && field.value === "修订");

/** Build supported definition content and locate field validation errors. */
export function buildContent(section: Subject, definition: Definition, current?: CatalogReleaseDefinitionDocument["content"]["revision"]): {
  content: SupportedDefinitionContent | null;
  diagnostics: ImportDiagnostic[];
} {
  const diagnostics: ImportDiagnostic[] = [];
  const fields = new Map<string, Field[]>();
  const problem = (field: string, message: string, line: number) => {
    diagnostics.push(diagnostic(section, definition, field, message, line));
  };
  for (const field of definition.fields) {
    if (!ALLOWED_FIELDS.has(field.name)) {
      problem(field.name, "暂不支持该字段；如需说明，请写入定义正文。", field.line);
      continue;
    }
    const values = fields.get(field.name) ?? [];
    if (values.length && field.name !== "示例") problem(field.name, "字段不可重复。", field.line);
    values.push(field);
    fields.set(field.name, values);
  }
  const first = (field: string) => fields.get(field)?.[0];
  const revision = isRevisionEntry(definition);
  const clears = (field: Field | undefined) => field?.value === "-" && !field.literalDash;
  const operation = first("操作");
  if (operation && operation.value !== "新建" && operation.value !== "修订") problem("操作", "操作须为新建或修订。", operation.line);
  const reloadField = first(IMPORT_FIELDS.supportsDtsHotReload);
  if (reloadField) {
    if (reloadField.value !== "是" && reloadField.value !== "否") {
      problem(reloadField.name, "请填写“是”或“否”。", reloadField.line);
    } else if (reloadField.value === "是" && section.kind === "configuration-schema") {
      problem(reloadField.name, "仅 Driver 和 NodeType 参数可声明支持 DTS 热重载。", reloadField.line);
    }
  }
  if (first("说明") && definition.documentationLine !== undefined) {
    problem("说明", "说明字段与正文不能同时填写。", first("说明")!.line);
  }
  const typeField = first(IMPORT_FIELDS.type);
  const typeConstraints = first(IMPORT_FIELDS.typeConstraints);
  const replaceSchema = typeConstraints?.value === "替换";
  if (typeConstraints) {
    if (!replaceSchema) problem(IMPORT_FIELDS.typeConstraints, "类型约束只能填写替换。", typeConstraints.line);
    else if (!revision) problem(IMPORT_FIELDS.typeConstraints, "替换类型约束仅可用于修订。", typeConstraints.line);
    else if (!typeField?.value) problem(IMPORT_FIELDS.typeConstraints, "替换类型约束时必须填写类型。", typeConstraints.line);
  }
  const baseSchema = current && !replaceSchema ? structuredClone(current.valueSchema) as Record<string, unknown> : undefined;
  const { arrays: currentArrays, item: currentItem } = unwrapArraySchema(baseSchema ?? {});
  const currentType = current ? formatValueType(current.valueSchema as Record<string, unknown>) : "";
  const type = typeField?.value ?? currentType;
  const unknownRevisionType = !current && revision && !typeField;
  let itemType = type;
  let depth = 0;
  const maxDepth = CATALOG_CAPABILITY_ALLOW_LIST.budgets.maxArraySchemaDepth ?? 0;
  while (depth <= maxDepth && itemType.startsWith("array<") && itemType.endsWith(">")) {
    depth += 1;
    itemType = itemType.slice(6, -1);
  }
  if (!unknownRevisionType && (!["integer", "number", "string", "boolean", "null", "mixed"].includes(itemType) || depth > maxDepth)) {
    problem("类型", `类型须为 integer、number、string、boolean、null、mixed 或 array<…>；数组最多嵌套 ${maxDepth} 层。`, typeField?.line ?? definition.line);
  }
  const description = first("类型说明");
  if (itemType === "mixed" && (!(description?.value ?? (typeof currentItem.description === "string" ? currentItem.description : "")).trim() || (revision && clears(description)))) {
    problem("类型说明", "mixed 必须填写类型说明。", description?.line ?? typeField?.line ?? definition.line);
  } else if (!unknownRevisionType && itemType !== "mixed" && description) {
    problem("类型说明", "类型说明仅适用于 mixed。", description.line);
  }
  if (typeField && currentArrays.slice(depth).some((array) => Object.keys(array).some((key) => key !== "type" && key !== "items"))) {
    problem("类型", "更改数组嵌套层数可能丢失现有约束。确认替换时请将「类型约束」填为「替换」，并填写目标类型和约束。", typeField.line);
  }
  let valueSchema: Record<string, unknown> = baseSchema ? currentItem
    : itemType === "mixed" ? { description: description?.value ?? "" } : { type: itemType };
  for (let i = Math.min(depth, maxDepth + 1) - 1; i >= 0; i -= 1) {
    valueSchema = { ...(currentArrays[i] ?? { type: "array" }), items: valueSchema };
  }
  const { item: itemSchema } = unwrapArraySchema(valueSchema);
  if (baseSchema && typeField) {
    if (itemType === "mixed") delete itemSchema.type;
    else itemSchema.type = itemType;
  }
  if (description && itemType === "mixed") itemSchema.description = description.value;
  for (const [field, property] of [["最小值", "minimum"], ["最大值", "maximum"]] as const) {
    const row = first(field);
    if (!row) continue;
    if (revision && clears(row)) { delete itemSchema[property]; continue; }
    const value = Number(row.value);
    if (!row.value || !Number.isFinite(value) || Object.is(value, -0)
      || (itemType === "integer" && !Number.isInteger(value)) || (!unknownRevisionType && itemType !== "integer" && itemType !== "number")) {
      problem(field, "数值边界无效。", row.line);
    } else {
      itemSchema[property] = value;
    }
  }
  for (const [field, property] of [["最少项数", "minItems"], ["最多项数", "maxItems"]] as const) {
    const row = first(field);
    if (!row) continue;
    if (revision && clears(row)) { delete valueSchema[property]; continue; }
    const value = Number(row.value);
    if ((!unknownRevisionType && !depth) || !row.value || !Number.isInteger(value) || value < 0
      || value > (CATALOG_CAPABILITY_ALLOW_LIST.budgets.maxItemsBound ?? 0) || Object.is(value, -0)) {
      problem(field, `项数须为 0 至 ${CATALOG_CAPABILITY_ALLOW_LIST.budgets.maxItemsBound} 的整数，且仅适用于数组。`, row.line);
    } else valueSchema[property] = value;
  }
  if (typeof valueSchema.minItems === "number" && typeof valueSchema.maxItems === "number"
    && valueSchema.minItems > valueSchema.maxItems) {
    problem("最少项数", "最少项数不能大于最多项数。", first("最少项数")?.line ?? first("最多项数")?.line ?? definition.line);
  }
  const examples: ContractJsonValue[] = [];
  const exampleLines: number[] = [];
  if (revision && (fields.get("示例")?.length ?? 0) > 1 && fields.get("示例")?.some(clears)) {
    const row = fields.get("示例")!.find(clears)!;
    problem("示例", "清空示例时不能同时填写其他示例。", row.line);
  }
  for (const row of fields.get("示例") ?? []) {
    if (unknownRevisionType) continue;
    if (revision && clears(row)) continue;
    try {
      examples.push(type === "string" ? row.value : JSON.parse(row.value, (_key, value: unknown) => {
        if (typeof value === "number" && !Number.isFinite(value)) throw new Error("invalid number");
        return value;
      }) as ContractJsonValue);
    } catch {
      problem("示例", "示例与类型不匹配。", row.line);
      continue;
    }
    exampleLines.push(row.line);
  }
  const dtsSection = definition.dtsExamples;
  const dtsExamples = dtsSection?.clearLine !== undefined ? null : dtsSection?.blocks.map((block) => block.text);
  const content: SupportedDefinitionContent = {
    displayName: definition.displayName,
    documentation: first("说明") ? (current && clears(first("说明")) ? "" : first("说明")!.value)
      : definition.documentationLine === undefined && current ? current.documentation : current && definition.documentation === "-" ? "" : definition.documentation,
    ...((clears(first("简述")) && current) ? { description: null } : (first("简述") || current?.description != null) ? { description: first("简述")?.value ?? current?.description } : {}),
    ...((clears(first("单位")) && current) ? { unit: null } : (first("单位") || current?.unit != null) ? { unit: first("单位")?.value ?? current?.unit } : {}),
    valueSchema: valueSchema as SupportedValueSchema,
    ...(reloadField ? { supportsDtsHotReload: reloadField.value === "是" } : {}),
    ...(examples.length ? { examples } : current && fields.has("示例") ? { examples: null } : current?.examples != null ? { examples: current.examples } : {}),
    ...(dtsExamples !== undefined ? { dtsExamples } : {}),
  };
  const checked = validateSupportedDefinitionContent(content, "content");
  let dtsSchema = checked.ok ? checked.value.valueSchema : undefined;
  if (fields.get("示例") && fields.get("示例")!.length > 8) {
    problem("示例", "最多填写 8 个示例。", fields.get("示例")![8]!.line);
  }
  if (!checked.ok) {
    const baseline = { displayName: "名称", documentation: "", valueSchema: { type: "string" } };
    const keys = ["displayName", "documentation", "description", "unit", "valueSchema"] as const;
    const labels = { displayName: "显示名", documentation: "正文", description: "简述", unit: "单位", valueSchema: "类型" };
    let schemaValid = false;
    for (const key of keys) {
      if (key === "valueSchema" && unknownRevisionType) continue;
      const result = validateSupportedDefinitionContent({ ...baseline, [key]: content[key] }, "content");
      if (key === "valueSchema" && result.ok) {
        schemaValid = true;
        dtsSchema = result.value.valueSchema;
      }
      if (!result.ok && content[key] !== undefined) {
        const path = result.error.kind === "unsupported-catalog-capability" ? result.error.path : "";
        const label = path.endsWith(".minimum") ? "最小值"
          : path.endsWith(".maximum") ? "最大值"
          : path.endsWith(".minItems") ? "最少项数"
          : path.endsWith(".maxItems") ? "最多项数"
          : key === "valueSchema" && itemType === "mixed" && description ? "类型说明" : labels[key];
        const line = label === "正文" ? definition.documentationLine ?? definition.line
          : first(label)?.line ?? definition.line;
        const message = key === "unit" ? `单位须为 1 至 ${MAX_DEFINITION_UNIT_CHARS} 个字符，且不能包含控制字符。`
          : "内容不符合目录支持的格式或长度限制。";
        if (!diagnostics.some((item) => item.field === label && item.line === line)) problem(label, message, line);
      }
    }
    if (schemaValid) {
      for (const [index, example] of (content.examples ?? []).entries()) {
        const result = validateSupportedDefinitionContent({ ...baseline, valueSchema, examples: [example] }, "content");
        if (!result.ok) {
          const line = exampleLines[index];
          problem("示例", line === undefined ? "已发布的示例不符合新类型或约束，请更新或清空示例。" : "示例不符合类型、边界或数量限制。",
            line ?? typeField?.line ?? definition.line);
        }
      }
    }
  }
  const { maxDtsExamples, maxDtsExampleChars } = CATALOG_CAPABILITY_ALLOW_LIST.budgets;
  const effectiveDtsExamples = dtsExamples === undefined ? current?.dtsExamples : dtsExamples;
  if (dtsSection && section.kind === "configuration-schema") {
    problem("DTS 示例", dtsExampleMessages["dts-examples-require-dts-subject"], dtsSection.line);
  } else if (dtsSection?.clearLine !== undefined && !revision) {
    problem("DTS 示例", "仅可在修订时清空 DTS 示例。", dtsSection.clearLine);
  } else if (effectiveDtsExamples) {
    if (maxDtsExamples !== undefined && effectiveDtsExamples.length > maxDtsExamples) {
      problem("DTS 示例", `最多填写 ${maxDtsExamples} 个 DTS 示例。`, dtsSection?.blocks[maxDtsExamples]?.line ?? definition.line);
    }
    for (const [index, example] of effectiveDtsExamples.slice(0, maxDtsExamples).entries()) {
      const result = validateDtsExamples([example], "content.dtsExamples", CATALOG_CAPABILITY_ALLOW_LIST, {
        propertyKey: definition.propertyKey, subjectKind: section.kind, schema: dtsSchema,
      });
      if (!result.ok && result.error.kind === "unsupported-catalog-capability") {
        const detail = result.error.detail;
        const message = detail === "resource-budget-exceeded" ? `每个 DTS 示例最多 ${maxDtsExampleChars} 字符。`
          : dtsExampleMessages[detail as keyof typeof dtsExampleMessages] ?? dtsExampleMessages["invalid-dts-example"];
        problem("DTS 示例", message, dtsSection?.blocks[index]?.contentLine ?? first("类型")?.line ?? definition.line);
      }
    }
  }
  return { content: checked.ok ? checked.value : null, diagnostics };
}
