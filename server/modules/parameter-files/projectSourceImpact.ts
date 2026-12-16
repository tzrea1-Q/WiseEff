import { ApiError } from "../../shared/http/errors";
import type { DtsEffectiveNode, DtsEffectiveProperty } from "../dts";
import { isStructuralPropertyKey } from "../parameter-topology/parameterSurface";

type DefinitionMatch = { nodeLocator: string; propertyName: string; definitionId: string };
type ProjectSourceChange = {
  nodeLocator: string;
  kind: "node" | "status" | "parameter" | "structural";
  action: "add" | "change" | "remove";
  propertyName?: string;
  definitionId?: string;
};
export type ProjectSourceImpact = {
  changes: ProjectSourceChange[];
  totalChanges: number;
  unmatchedParameters: number;
};

const previewLimit = 100;
const statusValues = new Set(["ok", "okay", "disabled"]);

function live<T extends { deleted: boolean }>(entry: T | undefined) {
  return entry?.deleted ? undefined : entry;
}

function validStatus(property: DtsEffectiveProperty) {
  const value = property.value;
  return value?.kind === "strings" && value.values.length === 1 && statusValues.has(value.values[0]!);
}

/** Compare effective trees, including properties revealed by removing an overlay.
 * Only the caller's exact driver matches are eligible for a definition badge. */
export function projectSourceImpact(input: {
  before: ReadonlyMap<string, DtsEffectiveNode>;
  after: ReadonlyMap<string, DtsEffectiveNode>;
  definitions: Iterable<DefinitionMatch>;
}): ProjectSourceImpact {
  const byNode = new Map<string, Map<string, string>>();
  for (const match of input.definitions) {
    const properties = byNode.get(match.nodeLocator) ?? new Map<string, string>();
    properties.set(match.propertyName, match.definitionId);
    byNode.set(match.nodeLocator, properties);
  }
  const nodes: ProjectSourceChange[] = [];
  const statuses: ProjectSourceChange[] = [];
  const properties: ProjectSourceChange[] = [];
  const diagnostics: Array<{ severity: "error"; code: string; message: string }> = [];
  let totalChanges = 0;
  let unmatchedParameters = 0;
  for (const nodeLocator of new Set([...input.before.keys(), ...input.after.keys()])) {
    const before = live(input.before.get(nodeLocator));
    const after = live(input.after.get(nodeLocator));
    if (!before && !after) continue;
    if (!before || !after) {
      totalChanges++;
      if (nodes.length < previewLimit) nodes.push({ nodeLocator, kind: "node", action: after ? "add" : "remove" });
    }
    const names = new Set([...(before?.properties.keys() ?? []), ...(after?.properties.keys() ?? [])]);
    for (const propertyName of names) {
      const old = live(before?.properties.get(propertyName));
      const next = live(after?.properties.get(propertyName));
      if (old?.rawText === next?.rawText) continue;
      const action = !next ? "remove" : !old ? "add" : "change";
      const kind = propertyName === "status" ? "status" : isStructuralPropertyKey(propertyName) ? "structural" : "parameter";
      if (kind === "status" && next && !validStatus(next) && diagnostics.length < previewLimit) {
        diagnostics.push({ severity: "error", code: "invalid-node-status",
          message: `${nodeLocator} 的 status 必须是单个字符串 "ok"、"okay" 或 "disabled"。` });
      }
      const definitionId = kind === "parameter" ? byNode.get(nodeLocator)?.get(propertyName) : undefined;
      if (kind === "parameter" && next && !definitionId) unmatchedParameters++;
      totalChanges++;
      const group = kind === "status" ? statuses : properties;
      if (group.length < previewLimit) group.push({ nodeLocator, propertyName, kind, action, ...(definitionId && { definitionId }) });
    }
  }
  if (diagnostics.length) {
    throw new ApiError("VALIDATION_FAILED", "请修正驱动节点的 status。", { reason: "invalid-node-status", diagnostics });
  }
  // Never truncate validation. Prioritize node changes over their individual properties.
  return { changes: [...nodes, ...statuses, ...properties].slice(0, previewLimit), totalChanges, unmatchedParameters };
}
