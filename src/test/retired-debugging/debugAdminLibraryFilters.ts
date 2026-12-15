import { bindingForProtocol } from "@/debugAdminDraft";
import { debugNodeModuleId } from "@/debugAdminModules";
import type { DebugParameter } from "@/domain/debugging/types";
import { collectSubtreeModuleIds, type FlatModuleNode } from "@/domain/modules/moduleTree";
import { FIELD_WEIGHT, filterItems, type SearchProfile } from "@/lib/search";
import type { RiskLevel } from "@/domain/parameters/types";

export type DebugAdminSearch = {
  q: string;
  risk: "all" | "high" | "medium" | "low";
  modules: string[];
  coverage: "all" | "dual" | "hdc-only" | "adb-only" | "missing-binding" | "archived" | "disabled";
  sort: string;
  id?: string;
};

export type DebugParameterLibraryRow = Pick<DebugParameter,
  | "id" | "name" | "key" | "module" | "moduleId" | "risk" | "bindings" | "enabled"
  | "archivedAt" | "valueKind" | "valueFormat" | "normalizationMode"
> & { description?: string };

const debugParameterLibrarySearchProfile: SearchProfile<DebugParameterLibraryRow> = {
  fields: [
    { name: "name", weight: FIELD_WEIGHT.identity, getValues: (item) => [item.name] },
    { name: "key", weight: FIELD_WEIGHT.identity, getValues: (item) => [item.key] },
    { name: "description", weight: FIELD_WEIGHT.explanation, getValues: (item) => [item.description] },
    { name: "module", weight: FIELD_WEIGHT.attribution, getValues: (item) => [item.module] }
  ]
};

const riskToFilter = {
  High: "high",
  Medium: "medium",
  Low: "low"
} as const;

export function getDebugParameterCoverage(row: DebugParameterLibraryRow): Exclude<DebugAdminSearch["coverage"], "all"> {
  if (row.archivedAt) {
    return "archived";
  }
  if (row.enabled === false) {
    return "disabled";
  }
  const hdc = bindingForProtocol(row.bindings, "hdc").enabled;
  const adb = bindingForProtocol(row.bindings, "adb").enabled;
  if (hdc && adb) {
    return "dual";
  }
  if (hdc) {
    return "hdc-only";
  }
  if (adb) {
    return "adb-only";
  }
  return "missing-binding";
}

export function filterDebugParameterLibrary(
  rows: readonly DebugParameterLibraryRow[],
  search: DebugAdminSearch,
  moduleNodes: readonly FlatModuleNode[] = []
) {
  const allowedModuleIds =
    search.modules.length > 0 ? collectSubtreeModuleIds(moduleNodes, search.modules) : null;
  const searched = search.q.trim() ? filterItems(rows, search.q, debugParameterLibrarySearchProfile) : rows;

  return searched.filter((row) => {
    if (search.risk !== "all" && riskToFilter[row.risk] !== search.risk) {
      return false;
    }

    if (allowedModuleIds && !allowedModuleIds.has(debugNodeModuleId(row))) {
      return false;
    }

    if (search.coverage !== "all" && getDebugParameterCoverage(row) !== search.coverage) {
      return false;
    }

    return true;
  });
}

export const riskWeight: Record<RiskLevel, number> = { High: 3, Medium: 2, Low: 1 };

export function sortDebugParameterLibrary(rows: readonly DebugParameterLibraryRow[], sort: string) {
  return [...rows].sort((a, b) => {
    const byRisk = sort === "risk-desc" ? riskWeight[b.risk] - riskWeight[a.risk] : 0;
    return byRisk || a.name.localeCompare(b.name);
  });
}
