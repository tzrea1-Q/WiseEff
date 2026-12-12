import type { GovernanceCatalogQueries } from "../../parameter-governance/queries";
import type { UsageProjectScope, UsageQueries } from "../../parameter-bindings/usage";
import type { CatalogReleasePin } from "../../parameter-catalog-contract/index";

import { mapPublicationFact } from "./dto";
import { CatalogProjectionError } from "./errors";
import { fingerprintIdSelection } from "./query";
import type {
  RegistrationProjectionPort,
  TimelineComposerPort,
  UsageProjectionPort,
} from "./types";

const emptySelection = { kind: "only" as const, ids: [] as const, fingerprint: fingerprintIdSelection([]) };

const fallbackPin = (input: { readonly observedRelease?: CatalogReleasePin }): CatalogReleasePin => {
  if (input.observedRelease) {
    return input.observedRelease;
  }
  throw new CatalogProjectionError({ kind: "query-unavailable", operation: "observedRelease" });
};

const requirePrincipal = (principalId: string | undefined, operation: string): string => {
  if (!principalId) {
    throw new CatalogProjectionError({ kind: "invalid-query", reason: "principalId", operation });
  }
  return principalId;
};

/** Test-only unregistered Catalog projection. Must not be the production pool default. */
export const unregisteredProjectionForTests: RegistrationProjectionPort = {
  async projectSubjects({ subjectIds }) {
    return new Map(subjectIds.map((id) => [id, { registration: { status: "unregistered" as const }, reviewCount: 0 }]));
  },
  async projectSubject() {
    return {
      registration: { status: "unregistered" },
      reviewCount: 0,
    };
  },
  async projectDefinition() {
    return { status: "unregistered" };
  },
  async selectSubjectIds({ registration }) {
    if (registration === "active" || registration === "retired") {
      return emptySelection;
    }
    return { kind: "all" };
  },
  async selectDefinitionIds({ registration }) {
    if (registration === "active" || registration === "retired") {
      return emptySelection;
    }
    return { kind: "all" };
  },
  async selectPlacementSubtreeSubjectIds({ organizationId, moduleId }) {
    return { moduleName: `${organizationId}:${moduleId}`, subjectIds: [] };
  },
};

/** @deprecated Test constructor. Use unregisteredProjectionForTests. */
export const unregisteredProjection = unregisteredProjectionForTests;

/** Test-only empty usage projection. Must not be the production pool default. */
export const zeroUsageProjectionForTests: UsageProjectionPort = {
  async summarizeMany({ definitionIds }) {
    return new Map(definitionIds.map((id) => [id, { policyCount: null, projectCount: 0, currentValueCount: 0 }]));
  },
  async summarize() {
    return { policyCount: null, projectCount: 0, currentValueCount: 0 };
  },
};

/** @deprecated Test constructor. Use zeroUsageProjectionForTests. */
export const zeroUsageProjection = zeroUsageProjectionForTests;

export const kernelOnlyTimelineComposer: TimelineComposerPort = {
  async compose({ facts, next }) {
    return {
      items: facts.map(mapPublicationFact),
      next,
    };
  },
};

export const unavailableRegistrationProjection: RegistrationProjectionPort = {
  async projectSubjects() {
    throw new CatalogProjectionError({ kind: "query-unavailable", operation: "projectSubjects" });
  },
  async projectSubject() {
    throw new CatalogProjectionError({ kind: "query-unavailable", operation: "projectSubject" });
  },
  async projectDefinition() {
    throw new CatalogProjectionError({ kind: "query-unavailable", operation: "projectDefinition" });
  },
  async selectSubjectIds() {
    throw new CatalogProjectionError({ kind: "query-unavailable", operation: "selectSubjectIds" });
  },
  async selectDefinitionIds() {
    throw new CatalogProjectionError({ kind: "query-unavailable", operation: "selectDefinitionIds" });
  },
  async selectPlacementSubtreeSubjectIds() {
    throw new CatalogProjectionError({
      kind: "query-unavailable",
      operation: "selectPlacementSubtreeSubjectIds",
    });
  },
};

export const unavailableUsageProjection: UsageProjectionPort = {
  async summarizeMany() {
    throw new CatalogProjectionError({ kind: "query-unavailable", operation: "summarizeUsage" });
  },
  async summarize() {
    throw new CatalogProjectionError({ kind: "query-unavailable", operation: "summarizeUsage" });
  },
};

export function createRegistrationProjectionFromQueries(
  queries: GovernanceCatalogQueries,
): RegistrationProjectionPort {
  return {
    async projectSubjects(input) {
      const principalId = requirePrincipal(input.principalId, "projectSubjects");
      const subjectIds = [...new Set(input.subjectIds)];
      if (subjectIds.length === 0) return new Map();
      const result = await queries.projectRegistrations({
        organizationId: input.organizationId,
        subjectIds,
        authScope: { organizationId: input.organizationId, principalId },
        observedRelease: fallbackPin(input),
      });
      if (!result.ok) throw new CatalogProjectionError(result.error);
      const projections = new Map(result.value.projections.map((projection) => [projection.subjectId, projection]));
      if (subjectIds.some((id) => !projections.has(id))) {
        throw new CatalogProjectionError({ kind: "query-unavailable", operation: "projectSubjects" });
      }
      return projections;
    },
    async projectSubject(input) {
      const principalId = requirePrincipal(input.principalId, "projectSubject");
      const result = await queries.projectRegistrations({
        organizationId: input.organizationId,
        subjectIds: [input.subjectId],
        authScope: { organizationId: input.organizationId, principalId },
        observedRelease: fallbackPin(input),
      });
      if (!result.ok) {
        throw new CatalogProjectionError(result.error);
      }
      const projection = result.value.projections.find((item) => item.subjectId === input.subjectId);
      if (!projection) throw new CatalogProjectionError({ kind: "query-unavailable", operation: "projectSubject" });
      return {
        registration: projection.registration,
        reviewCount: projection.reviewCount,
      };
    },
    async projectDefinition(input) {
      const principalId = requirePrincipal(input.principalId, "projectDefinition");
      const result = await queries.projectRegistrations({
        organizationId: input.organizationId,
        subjectIds: [input.subjectId],
        authScope: { organizationId: input.organizationId, principalId },
        observedRelease: fallbackPin(input),
      });
      if (!result.ok) {
        throw new CatalogProjectionError(result.error);
      }
      const projection = result.value.projections.find((item) => item.subjectId === input.subjectId);
      if (!projection) throw new CatalogProjectionError({ kind: "query-unavailable", operation: "projectDefinition" });
      return projection.registration;
    },
    async selectSubjectIds(input) {
      const principalId = requirePrincipal(input.principalId, "selectSubjectIds");
      const registration =
        input.registration === "active" ||
        input.registration === "retired" ||
        input.registration === "not-retired" ||
        input.registration === "unregistered"
          ? input.registration
          : undefined;
      if (input.registration && !registration) {
        throw new CatalogProjectionError({ kind: "invalid-query", reason: "registration" });
      }
      const result = await queries.selectSubjectIds({
        organizationId: input.organizationId,
        registration,
        catalogSubjectIds: input.catalogSubjectIds,
        authScope: { organizationId: input.organizationId, principalId },
      });
      if (!result.ok) {
        throw new CatalogProjectionError(result.error);
      }
      return result.value;
    },
    async selectDefinitionIds(input) {
      const principalId = requirePrincipal(input.principalId, "selectDefinitionIds");
      const registration =
        input.registration === "active" ||
        input.registration === "retired" ||
        input.registration === "not-retired" ||
        input.registration === "unregistered"
          ? input.registration
          : undefined;
      if (input.registration && !registration) {
        throw new CatalogProjectionError({ kind: "invalid-query", reason: "registration" });
      }
      const result = await queries.selectDefinitionIds({
        organizationId: input.organizationId,
        registration,
        catalogDefinitions: input.catalogDefinitions ?? [],
        authScope: { organizationId: input.organizationId, principalId },
      });
      if (!result.ok) {
        throw new CatalogProjectionError(result.error);
      }
      return result.value;
    },
    async selectPlacementSubtreeSubjectIds(input) {
      const principalId = requirePrincipal(input.principalId, "selectPlacementSubtreeSubjectIds");
      const result = await queries.selectPlacementSubtreeSubjectIds({
        organizationId: input.organizationId,
        moduleId: input.moduleId,
        includeRetired: input.includeRetired,
        authScope: { organizationId: input.organizationId, principalId },
      });
      if (!result.ok) {
        throw new CatalogProjectionError(result.error);
      }
      return result.value;
    },
  };
}

export function createUsageProjectionFromQueries(queries: UsageQueries, includeConfiguration = false): UsageProjectionPort {
  const summarizeMany: UsageProjectionPort["summarizeMany"] = async (input) => {
    const principalId = requirePrincipal(input.principalId, "summarizeUsage");
    const scope = input.projectScope;
    if (!scope || (scope.kind !== "all" && scope.kind !== "only") ||
      (scope.kind === "only" && (!Array.isArray(scope.ids) || scope.ids.some((id) => typeof id !== "string" || id.length === 0 || id.trim() !== id || /[\u0000-\u001F\u007F-\u009F]/u.test(id))))) {
      throw new CatalogProjectionError({ kind: "invalid-query", reason: "projectScope" });
    }
    const projectScope: UsageProjectScope = scope.kind === "all" ? { kind: "all" } : { kind: "only", ids: [...new Set(scope.ids)] };
    const definitionIds = [...new Set(input.definitionIds)];
    if (definitionIds.length === 0) return new Map();
    const loadConfiguration = includeConfiguration &&
      !(input.configurationAlreadySelected && input.configurationProjectId && scope.kind === "all");
    const result = await queries.summarize({
      organizationId: input.organizationId,
      definitionIds,
      projectScope,
      authScope: { organizationId: input.organizationId, principalId },
      ...(loadConfiguration ? { configurationProjectId: input.configurationProjectId ?? null } : {}),
    });
    if (!result.ok) throw new CatalogProjectionError(result.error);
    const summaries = new Map(result.value.summaries.map((summary) => [summary.definitionId, {
      policyCount: summary.policyCount,
      projectCount: summary.projectCount,
      currentValueCount: summary.currentValueCount,
      ...(loadConfiguration ? { configurationSummary: summary.configurationSummary ?? null } : {}),
    }]));
    if (definitionIds.some((id) => !summaries.has(id))) {
      throw new CatalogProjectionError({ kind: "query-unavailable", operation: "summarizeUsage" });
    }
    return summaries;
  };
  return {
    summarizeMany,
    async summarize(input) {
      const summaries = await summarizeMany({ ...input, definitionIds: [input.definitionId] });
      const summary = summaries.get(input.definitionId);
      if (!summary) throw new CatalogProjectionError({ kind: "query-unavailable", operation: "summarizeUsage" });
      return summary;
    },
  };
}
