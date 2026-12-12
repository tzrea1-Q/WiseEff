import type { Queryable } from "../../shared/database/client";
import {
  listCanonicalInitializationBindingCandidates,
  payloadToBindingView,
} from "../parameter-bindings/catalogProjectValueSync";
import { ApiError } from "../../shared/http/errors";
import type { InitializationBindingCandidate } from "./mergeInitializationBindings";
import type { InitializationRiskLevel } from "./initializationTypes";

function normalizeRisk(value: string | null): InitializationBindingCandidate["risk"] {
  if (value === "High" || value === "Medium" || value === "Low") return value;
  return null;
}

/**
 * Load latest-revision binding candidates from source projects for snapshot preview.
 */
export async function listSourceBindingCandidates(
  db: Queryable,
  input: {
    organizationId: string;
    projectIds: string[];
    bindingIds?: string[];
    moduleIds?: string[];
    risks?: InitializationRiskLevel[];
  }
): Promise<InitializationBindingCandidate[]> {
  if (input.projectIds.length === 0) return [];
  const rows = await listCanonicalInitializationBindingCandidates(db, input);

  return rows.map((row) => {
    const view = payloadToBindingView(row.payload, row.sourceFormat);
    return {
      sourceProjectId: row.sourceProjectId,
      sourceBindingId: row.sourceBindingId,
      sourceProjectValueId: row.currentValueId,
      parameterSpecId: row.definitionId,
      parameterSpecVersionId: row.effectiveRevisionId,
      propertyKey: row.propertyKey,
      displayName: row.displayName ?? undefined,
      moduleId: row.moduleId ?? "",
      risk: normalizeRisk(row.risk),
      effectiveValue: view.typedValue,
      rawValue: view.rawValue,
      sourceConfigSetId: row.sourceConfigSetId,
      sourceConfigRevisionId: row.sourceConfigRevisionId,
      sourceOccurrenceId: row.sourceOccurrenceId,
      sourceFormat: row.sourceFormat,
      sourceName: row.sourceName ?? undefined,
      sourceLocatorLabel: row.sourceLocatorLabel ?? undefined
    };
  });
}

/** Reject cross-tenant or missing source projects before reading canonical rows. */
export async function assertSourceProjectsOwned(
  db: Queryable,
  input: { organizationId: string; projectIds: string[] }
): Promise<void> {
  const projectIds = [...new Set(input.projectIds.filter(Boolean))];
  if (projectIds.length === 0) return;
  const result = await db.query<{ id: string }>(
    `select id from projects where organization_id=$1 and id=any($2::text[])`,
    [input.organizationId, projectIds]
  );
  if (result.rows.length !== projectIds.length) {
    throw new ApiError("FORBIDDEN", "Every initialization source project must belong to the current organization.");
  }
}
