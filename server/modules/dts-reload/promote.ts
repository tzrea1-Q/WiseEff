import {
  evaluateDtsReloadPromotionEligibility,
  type DtsReloadPromotionRejection
} from "../../../src/domain/dtsReload/promotionGuard";
import { writeTrustedMilestoneAudit } from "../audit/auditedWrite";
import type { AuthContext } from "../auth/types";
import { canEditParameters } from "../parameter-kernel/policy";
import { isDeepStrictEqual } from "node:util";
import { createCanonicalValueDraft } from "../parameter-bindings/drafts/service";
import type { CanonicalValueDraftRow } from "../parameter-bindings/drafts/repository";
import { loadOwnedProjectValueSourcePin } from "../parameter-bindings/values";
import { lockCanonicalSourceCohort } from "../parameter-files/canonicalSource";
import type { Database, Queryable } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import type { ObjectStore } from "../logs/objectStore";
import {
  assertDtsReloadInvocationContext,
  requireDtsReloadPromote,
  requireDtsReloadProjectMutation,
  requireDtsReloadUserInvocation,
  type DtsReloadInvocationContext
} from "./policy";
import {
  getReloadCandidateRow,
  getReloadRunRow,
  listReloadRunTargets,
  type ReloadCandidateRow
} from "./repository";
import { validateAuthoredDebugValue } from "./valueShape";
import type {
  ParameterVerificationOutcome,
  ReloadRunPurpose,
  ReloadRunStatus,
  ReloadSnapshotDto
} from "./types";
import type { ReloadRunTargetDto } from "./types";
import { rowToCandidate } from "./service";

export type PromoteReloadRunToDraftsInput = {
  runId: string;
  bindingIds: string[];
  unverifiableAcknowledged?: boolean;
};

export type PromotedDraftItem = {
  bindingId: string;
  draftId: string;
  outcome: "created" | "updated" | "unchanged";
};

export type PromoteReloadRunToDraftsResult = {
  runId: string;
  status: ReloadRunStatus;
  drafts: PromotedDraftItem[];
  workbenchHref: string;
};

export type PromoteReloadRunToDraftsContext = DtsReloadInvocationContext & {
  objectStore?: ObjectStore;
};

export function reloadPromoteWorkbenchHref(projectId: string): string {
  return `/parameters?project=${encodeURIComponent(projectId)}`;
}

export function encodePromoteDraftReason(input: {
  runId: string;
  baselineValue: string | null;
  debugValue: string;
  verification: ParameterVerificationOutcome | "unbound";
}): string {
  return `reload-promote sourceReloadRunId=${input.runId} baseline=${input.baselineValue ?? ""} debug=${input.debugValue} verification=${input.verification}`;
}

function uniqueBindingIds(bindingIds: string[]): string[] {
  return [...new Set(bindingIds.map((id) => id.trim()).filter(Boolean))];
}

function asReloadPurpose(value: unknown): ReloadRunPurpose {
  return value === "restore-baseline" ? "restore-baseline" : "ordinary";
}

function verificationForBinding(snapshot: unknown, bindingId: string): ParameterVerificationOutcome | "unbound" {
  if (!snapshot || typeof snapshot !== "object") {
    return "unbound";
  }
  const outcomes = (snapshot as ReloadSnapshotDto).behaviouralVerification?.outcomes;
  const match = outcomes?.find((item) => item.bindingId === bindingId);
  return match?.outcome ?? "unbound";
}

function serverPromotionRejectionMessage(rejection: DtsReloadPromotionRejection): string {
  switch (rejection.reason) {
    case "restore-baseline":
      return "restore-baseline runs cannot be promoted; those values are already the library baseline.";
    case "unverifiable-ack-required":
      return "Unverifiable reload runs require unverifiableAcknowledged: true before promotion.";
    case "status-ineligible":
      return `Reload run status ${rejection.details.status} cannot be promoted to parameter drafts.`;
  }
}

function assertRunPromotionEligible(input: {
  status: ReloadRunStatus;
  purpose: ReloadRunPurpose;
  unverifiableAcknowledged?: boolean;
}): void {
  const eligibility = evaluateDtsReloadPromotionEligibility(input);
  if (eligibility.allowed) return;

  throw new ApiError(
    "CONFLICT",
    serverPromotionRejectionMessage(eligibility),
    eligibility.details
  );
}

async function listOpenDraftsForBinding(
  db: Queryable,
  input: { organizationId: string; projectId: string; bindingId: string }
): Promise<CanonicalValueDraftRow[]> {
  const result = await db.query<CanonicalValueDraftRow>(
    `
    select *
    from project_parameter_value_drafts
    where organization_id = $1
      and project_id = $2
      and binding_id = $3
    `,
    [input.organizationId, input.projectId, input.bindingId]
  );
  return result.rows;
}

async function hasInFlightChangeRequest(
  db: Queryable,
  input: { organizationId: string; projectId: string; bindingId: string }
): Promise<boolean> {
  const result = await db.query<{ id: string }>(
    `
    select id
    from project_parameter_value_change_requests
    where organization_id = $1
      and project_id = $2
      and binding_id = $3
      and status = 'pending'
    limit 1
    `,
    [input.organizationId, input.projectId, input.bindingId]
  );
  return result.rows.length > 0;
}

function assertExactRunTarget(candidate: ReloadCandidateRow, target: ReloadRunTargetDto) {
  assertNodePathUnchanged(candidate, target.nodePath, target.bindingId);
  if (target.canonicalBindingId !== candidate.binding_id ||
      target.canonicalDefinitionId !== candidate.definition_id ||
      target.canonicalDefinitionRevisionId !== candidate.definition_revision_id ||
      target.canonicalCurrentValueId !== candidate.current_value_id ||
      target.canonicalCatalogReleaseId !== candidate.catalog_release_id ||
      target.canonicalSourcePinId !== candidate.source_pin_id ||
      target.canonicalSourceOccurrenceId !== candidate.source_occurrence_id ||
      target.canonicalConfigRevisionId !== candidate.config_revision_id ||
      target.canonicalSourceRef !== candidate.source_ref ||
      target.canonicalSourceFormat !== "dts" || candidate.source_format !== "dts" ||
      target.propertyKey !== candidate.property_key ||
      !isDeepStrictEqual(target.canonicalSourceLocator, candidate.source_locator)) {
    throw new ApiError("CONFLICT", "Reload target no longer matches its exact canonical value and DTS source.", {
      code: "reload-promote-pin-drift", bindingId: target.bindingId
    });
  }
}

export async function promoteReloadRunToDrafts(
  db: Database,
  auth: AuthContext,
  input: PromoteReloadRunToDraftsInput,
  context: PromoteReloadRunToDraftsContext
): Promise<PromoteReloadRunToDraftsResult> {
  const trustedContext = assertDtsReloadInvocationContext(auth, context);
  const bindingIds = uniqueBindingIds(input.bindingIds);
  if (bindingIds.length === 0) {
    throw new ApiError("VALIDATION_FAILED", "bindingIds must contain at least one binding.", {
      code: "reload-promote-empty-selection"
    });
  }

  requireDtsReloadPromote(auth);

  const row = await getReloadRunRow(db, { organizationId: auth.organization.id, runId: input.runId });
  if (!row) {
    throw new ApiError("NOT_FOUND", "Reload run was not found.", { runId: input.runId });
  }

  requireDtsReloadProjectMutation(auth, row.project_id);

  if (!canEditParameters(auth, row.project_id)) {
    throw new ApiError("FORBIDDEN", "Missing permission: parameter:edit.", { permission: "parameter:edit" });
  }

  await requireDtsReloadUserInvocation(auth, {
    context: trustedContext,
    action: "promote",
    projectId: row.project_id,
    runId: row.id,
  });

  const purpose = asReloadPurpose(row.purpose);
  assertRunPromotionEligible({
    status: row.status,
    purpose,
    unverifiableAcknowledged: input.unverifiableAcknowledged
  });

  if (!context.objectStore) {
    throw new ApiError("INTERNAL_ERROR", "Reload promotion requires canonical source object storage.");
  }
  return db.transaction(async (tx) => {
    await tx.query("select id from dts_reload_runs where id=$1 and organization_id=$2 for update", [row.id, auth.organization.id]);
    const runTargets = await listReloadRunTargets(tx, row.id);
    const targetByBinding = new Map(runTargets.map((target) => [target.bindingId, target]));
    const drafts: PromotedDraftItem[] = [];

    // Fence every source before taking Binding locks, matching the source owner.
    // The transaction also makes a failed multi-target promotion leave no drafts.
    const sources = [];
    for (const bindingId of [...bindingIds].sort()) {
      const runTarget = targetByBinding.get(bindingId);
      if (!runTarget) {
        throw new ApiError("VALIDATION_FAILED", "Selected binding is not a target of this reload run.", {
          code: "reload-promote-unknown-target",
          bindingId,
          runId: row.id
        });
      }

      if (runTarget.usesDriverDefault) {
        throw new ApiError("CONFLICT", "请在「项目参数」中为未配置的属性首次设值并提交审核。", {
          code: "reload-promote-driver-default", bindingId
        });
      }
      const candidate = await getReloadCandidateRow(tx, {
        organizationId: auth.organization.id,
        projectId: row.project_id,
        bindingId
      });
      if (!candidate) {
        throw new ApiError("CONFLICT", "Parameter binding is no longer available in the project.", {
          code: "reload-promote-binding-missing",
          bindingId
        });
      }
      assertExactRunTarget(candidate, runTarget);
      const source = await loadOwnedProjectValueSourcePin(tx, {
        organizationId: auth.organization.id, projectId: row.project_id,
        bindingId, projectValueId: candidate.current_value_id
      });
      if (!source || source.sourcePinId !== candidate.source_pin_id) {
        throw new ApiError("CONFLICT", "Reload source pin is unavailable.", { code: "reload-promote-pin-drift", bindingId });
      }
      sources.push(source);
    }
    sources.sort((left, right) => left.configSetId.localeCompare(right.configSetId));
    for (const source of sources) await lockCanonicalSourceCohort(tx, source);
    for (const bindingId of [...bindingIds].sort()) {
      await tx.query("select id from parameter_catalog.project_parameter_bindings where id=$1 and organization_id=$2 and project_id=$3 for update",
        [bindingId, auth.organization.id, row.project_id]);
    }

    for (const bindingId of bindingIds) {
      const runTarget = targetByBinding.get(bindingId)!;
      const candidate = await getReloadCandidateRow(tx, { organizationId: auth.organization.id, projectId: row.project_id, bindingId });
      if (!candidate) throw new ApiError("CONFLICT", "Reload binding is no longer available.", { code: "reload-promote-binding-missing", bindingId });
      assertExactRunTarget(candidate, runTarget);
      const { resolvedShape } = rowToCandidate(candidate);
      const validated = validateAuthoredDebugValue(candidate.property_key, runTarget.debugValue, resolvedShape);
      if (!validated.ok) {
        throw new ApiError("VALIDATION_FAILED", "Stored debug value no longer conforms to the current reload value shape.", {
          code: "reload-promote-value-shape",
          bindingId,
          debugValue: runTarget.debugValue
        });
      }

      if (await hasInFlightChangeRequest(tx, { organizationId: auth.organization.id, projectId: row.project_id, bindingId })) {
        throw new ApiError("CONFLICT", "An in-flight change request already exists for this binding.", {
          code: "reload-promote-in-flight-cr",
          bindingId
        });
      }

      const verification = verificationForBinding(row.reload_snapshot, bindingId);
      const reason = encodePromoteDraftReason({ runId: row.id, baselineValue: runTarget.baselineValue,
        debugValue: runTarget.debugValue, verification });
      const openDrafts = await listOpenDraftsForBinding(tx, {
        organizationId: auth.organization.id,
        projectId: row.project_id,
        bindingId
      });
      const idempotent = openDrafts.length === 1 && openDrafts.find((draft) =>
        draft.user_id === auth.user.id && draft.action === "set" && draft.reason === reason &&
        draft.base_current_value_id === candidate.current_value_id &&
        draft.definition_revision_id === candidate.definition_revision_id &&
        draft.config_revision_id === candidate.config_revision_id && draft.source_pin_id === candidate.source_pin_id &&
        draft.source_ref === candidate.source_ref && isDeepStrictEqual(draft.target_value, validated.parsed));
      if (idempotent) {
        drafts.push({ bindingId, draftId: idempotent.id, outcome: "unchanged" });
        continue;
      }
      if (openDrafts.length > 0) {
        throw new ApiError("CONFLICT", "An open draft already exists for this binding.", {
          code: "reload-promote-open-draft",
          bindingId,
          draftId: openDrafts[0]!.id
        });
      }

      const baseRevisionId = candidate.config_revision_id;
      if (!baseRevisionId) {
        throw new ApiError("CONFLICT", "Binding has no current config revision to stage a draft against.", {
          code: "reload-promote-revision-missing",
          bindingId
        });
      }

      const created = await createCanonicalValueDraft(
        tx,
        auth,
        {
          projectId: row.project_id,
          bindingId,
          baseRevisionId,
          baseCurrentValueId: candidate.current_value_id,
          targetValue: validated.parsed,
          action: "set",
          reason
        },
        { objectStore: context.objectStore, ...trustedContext }
      );
      drafts.push({
        bindingId,
        draftId: created.id,
        outcome: "created"
      });
    }

    const createdBindingIds = drafts.filter((item) => item.outcome === "created").map((item) => item.bindingId);
    if (createdBindingIds.length > 0) {
      await writeTrustedMilestoneAudit(tx, {
        invocation: trustedContext.invocation,
        ...(trustedContext.invocation.initiator === "system" ? { organizationId: auth.organization.id } : {}),
        projectId: row.project_id,
        app: "dts-reload",
        kind: "reload-value-promoted-to-draft",
        action: "promote",
        severity: "Medium",
        targetType: "dts-reload-run",
        targetId: row.id,
        metadata: {
          runId: row.id,
          status: row.status,
          purpose,
          bindingIds: createdBindingIds,
          draftIds: drafts.filter((item) => item.outcome === "created").map((item) => item.draftId)
        },
        traceId: trustedContext.requestId
      });
    }

    return {
      runId: row.id,
      status: row.status,
      drafts,
      workbenchHref: reloadPromoteWorkbenchHref(row.project_id)
    };
  });
}

function assertNodePathUnchanged(candidate: ReloadCandidateRow, recordedNodePath: string, bindingId: string) {
  if ((candidate.node_path ?? "") !== recordedNodePath) {
    throw new ApiError(
      "CONFLICT",
      "Selected target now resolves to a different device-tree node than when its debug value was written.",
      {
        code: "reload-promote-node-drift",
        bindingId,
        recordedNodePath,
        currentNodePath: candidate.node_path
      }
    );
  }
}
