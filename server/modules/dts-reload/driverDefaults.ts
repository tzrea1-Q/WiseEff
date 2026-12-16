import type { Queryable } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import type { DtsValue } from "../dts";
import { DefinitionRevisionId, ParameterDefinitionId } from "../parameter-catalog-contract";
import { dtsValueToPayload } from "../parameter-bindings/catalogProjectValueSync";
import { listDriverDefaults, readDefinitionContent, type DriverDefault } from "../parameter-bindings/queries/driverDefaults";
import { assertCanonicalValueConstraints } from "../parameter-bindings/values/service";
import { canonicalizeLogicalNodeCompatible } from "../parameter-topology/writeLock";
import { getReloadCandidateRow } from "./repository";
import type { CandidateValueShape } from "./valueShape";

type Scope = { organizationId: string; projectId: string };

/** No property exists to infer a shape from. Only offer encodings determined by the definition. */
export function defaultReloadShape(schema: unknown): CandidateValueShape {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return null;
  const { type, items } = schema as Record<string, unknown>;
  switch (type) {
    case "integer":
    case "number": return { kind: "cells", bits: 32, cellsPerGroup: 1, groups: 1 };
    case "boolean": return { kind: "boolean" };
    case "null": return { kind: "empty" };
    case "string": return { kind: "string" };
    case "array": {
      const item = defaultReloadShape(items);
      if (item?.kind === "string") return { kind: "string-list" };
      if (item?.kind === "cells") return { kind: "cells", bits: 32 };
      return null;
    }
    default: return null;
  }
}

export function defaultReloadRow(row: DriverDefault) {
  const content = row.definition_content;
  const compatible = canonicalizeLogicalNodeCompatible(row.compatible);
  return {
    ...row,
    compatible,
    usesDriverDefault: true as const,
    current_value_id: undefined,
    source_pin_id: undefined,
    source_occurrence_id: undefined,
    source_ref: `config-set:${row.config_set_id}`,
    source_locator: { kind: "driver-default", logicalNodeId: row.logical_node_id, compatible },
    source_format: "dts" as const,
    display_name: typeof content.displayName === "string" ? content.displayName : row.property_key,
    value_shape: defaultReloadShape(content.valueSchema),
    constraints: content.constraints
  };
}

export type DefaultReloadRow = ReturnType<typeof defaultReloadRow>;

export async function listDefaultReloadRows(db: Queryable, scope: Scope, bindingIds?: readonly string[]) {
  const rows = await listDriverDefaults(db, { ...scope, reloadOnly: true, bindingIds });
  return rows.map(defaultReloadRow);
}

/** Resolve one fresh project snapshot per batch, including each separate deploy-time pin check. */
export async function reloadTargetReader(db: Queryable, scope: Scope, targets: readonly { bindingId: string }[]) {
  const ids = targets.map(target => target.bindingId).filter(id => id.startsWith("default-"));
  const defaults = ids.length ? await listDefaultReloadRows(db, scope, ids) : [];
  const byId = new Map(defaults.map(row => [row.binding_id, row]));
  return (bindingId: string) => bindingId.startsWith("default-")
    ? byId.get(bindingId) ?? null
    : getReloadCandidateRow(db, { ...scope, bindingId });
}

export function assertDefaultReloadValue(row: DefaultReloadRow, value: DtsValue, deleteProperty?: boolean) {
  if (deleteProperty) {
    throw new ApiError("VALIDATION_FAILED", "该属性尚未配置，请输入要调试的值。", {
      code: "reload-default-delete", bindingId: row.binding_id
    });
  }
  assertCanonicalValueConstraints({
    id: DefinitionRevisionId(row.definition_revision_id),
    definitionId: ParameterDefinitionId(row.definition_id),
    content: readDefinitionContent(row.definition_content)
  }, dtsValueToPayload(value), true);
}
