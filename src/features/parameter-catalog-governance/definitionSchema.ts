import type { PublicationValueSchema } from "./publicationState";

export const shapeOptions = [
  { value: "integer", label: "整数" },
  { value: "number", label: "数值" },
  { value: "string", label: "字符串" },
  { value: "boolean", label: "布尔值" },
  { value: "empty", label: "空属性" },
  { value: "array", label: "数组" },
  { value: "mixed", label: "混合类型" },
] as const;

export type Shape = (typeof shapeOptions)[number]["value"];
export type SchemaDraft = { shape: Shape; lower: string; upper: string; description: string; items?: SchemaDraft };

export const maxArrayDepth = 4;
const maxItemCount = 4096;
export const maxTypeDescription = 512;

export const emptySchemaDraft = (shape: Shape): SchemaDraft => ({ shape, lower: "", upper: "", description: "" });

export function definitionSchemaDraftOf(schema: PublicationValueSchema): SchemaDraft {
  if ("type" in schema) {
    switch (schema.type) {
      case "array":
        return {
          shape: "array",
          lower: schema.minItems?.toString() ?? "",
          upper: schema.maxItems?.toString() ?? "",
          description: schema.description ?? "",
          ...(schema.items ? { items: definitionSchemaDraftOf(schema.items) } : {}),
        };
      case "integer":
      case "number":
        return {
          ...emptySchemaDraft(schema.type),
          lower: schema.minimum?.toString() ?? "",
          upper: schema.maximum?.toString() ?? "",
        };
      case "null":
        return emptySchemaDraft("empty");
      case "string":
      case "boolean":
        return emptySchemaDraft(schema.type);
    }
  }
  return { ...emptySchemaDraft("mixed"), description: "description" in schema ? schema.description ?? "" : "" };
}

export const layer = (depth: number) => depth === 0 ? "" : `第 ${depth + 1} 层`;

function parseBound(input: string, label: string, shape: "integer" | "number" | "array") {
  if (!input.trim()) return undefined;
  const value = Number(input);
  if (!Number.isFinite(value) || Object.is(value, -0) || (shape !== "number" && !Number.isInteger(value)) ||
    (shape === "array" && (value < 0 || value > maxItemCount))) {
    throw new Error(shape === "array" ? `${label}须为 0 至 ${maxItemCount} 的整数。` : `${label}须为有效的${shape === "integer" ? "整数" : "数值"}。`);
  }
  return value;
}

export function definitionSchemaOf(draft: SchemaDraft, depth = 0): PublicationValueSchema {
  switch (draft.shape) {
    case "array": {
      if (depth >= maxArrayDepth) throw new Error(`数组最多嵌套 ${maxArrayDepth} 层。`);
      const minItems = parseBound(draft.lower, `${layer(depth)}最少项数`, "array");
      const maxItems = parseBound(draft.upper, `${layer(depth)}最多项数`, "array");
      if (minItems !== undefined && maxItems !== undefined && minItems > maxItems) {
        throw new Error(`${layer(depth)}最少项数不能大于最多项数。`);
      }
      return {
        type: "array",
        ...(draft.description.trim() ? { description: draft.description } : {}),
        ...(minItems === undefined ? {} : { minItems }),
        ...(maxItems === undefined ? {} : { maxItems }),
        ...(draft.items ? { items: definitionSchemaOf(draft.items, depth + 1) } : {}),
      };
    }
    case "integer":
    case "number": {
      const minimum = parseBound(draft.lower, `${depth ? "元素" : ""}最小值`, draft.shape);
      const maximum = parseBound(draft.upper, `${depth ? "元素" : ""}最大值`, draft.shape);
      if (minimum !== undefined && maximum !== undefined && minimum > maximum) {
        throw new Error(`${depth ? "元素" : ""}最小值不能大于最大值。`);
      }
      return {
        type: draft.shape,
        ...(minimum === undefined ? {} : { minimum }),
        ...(maximum === undefined ? {} : { maximum }),
      };
    }
    case "mixed":
      if (!draft.description.trim()) throw new Error(`请填写${depth ? "元素" : ""}类型说明。`);
      return { description: draft.description };
    case "empty":
      return { type: "null" };
    case "string":
    case "boolean":
      return { type: draft.shape };
  }
}


export function resolveDefinitionSchema(draft: SchemaDraft) {
  try {
    return { schema: definitionSchemaOf(draft), error: "" };
  } catch (error) {
    return { schema: undefined, error: error instanceof Error ? error.message : "取值约束无效。" };
  }
}
