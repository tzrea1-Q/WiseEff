import type {
  CatalogDefinitionPublicationFact,
  CatalogSnapshot,
  CatalogSubjectDetailSnapshot,
  CatalogSubjectSnapshot,
  DefinitionRevisionSnapshot,
  ParameterDefinitionSnapshot,
  SubjectAliasSnapshot,
} from "../../catalog-kernel/interface";
import {
  catalogDefinitionDtoSchema,
  catalogDefinitionRevisionDtoSchema,
  catalogDocumentDtoSchema,
  catalogSubjectDtoSchema,
  catalogTimelineFactDtoSchema,
} from "../../contracts/dtoSchemas/parameterCatalog";
import { ParameterDefinitionId, type CatalogCursor, type OptionalValue } from "../../parameter-catalog-contract/index";
import type {
  CatalogDocumentFacts,
  CatalogRegistrationProjection,
  CatalogUsageSummary,
  ComposedTimelineFact,
  LoadedCatalogSnapshot,
} from "./types";

const optionalString = (value: { kind: "present"; value: string } | { kind: "absent" }): string | null =>
  value.kind === "present" ? value.value : null;

const aliasValue = (alias: SubjectAliasSnapshot): string => alias.selector.value;

const subjectAliases = (subject: CatalogSubjectSnapshot): readonly string[] => {
  if (!("aliases" in subject) || !Array.isArray(subject.aliases)) {
    return [];
  }
  return (subject.aliases as readonly SubjectAliasSnapshot[]).map(aliasValue);
};

const subjectDefinitionCounts = (
  subject: CatalogSubjectSnapshot,
): { active: number; deprecated: number; retired: number } => {
  if ("definitionCounts" in subject && subject.definitionCounts) {
    return subject.definitionCounts as { active: number; deprecated: number; retired: number };
  }
  return { active: 0, deprecated: 0, retired: 0 };
};

export function mapCatalogDocument(
  snapshot: LoadedCatalogSnapshot,
  facts: CatalogDocumentFacts,
): ReturnType<typeof catalogDocumentDtoSchema.parse> {
  const fingerprint =
    snapshot.snapshotKind === "current"
      ? snapshot.materializationFingerprint
      : facts.materializationFingerprint;
  return catalogDocumentDtoSchema.parse({
    catalogReleaseId: snapshot.release.id,
    releaseName: snapshot.release.version,
    releaseSequence: facts.releaseSequence,
    publishedAt: facts.publishedAt,
    materializedAt: facts.materializedAt,
    status: "ready",
    digest: snapshot.release.digest,
    materializationFingerprint: fingerprint,
    links: {
      subjects: "/api/v2/catalog/subjects",
      definitions: "/api/v2/catalog/definitions",
    },
  });
}

export function mapCatalogSubject(
  subject: CatalogSubjectSnapshot | CatalogSubjectDetailSnapshot,
  registration: CatalogRegistrationProjection,
  options: { readonly reviewCount?: number; readonly availableActions?: ReadonlyArray<"register">; readonly organizationOwnership?: boolean } = {},
): ReturnType<typeof catalogSubjectDtoSchema.parse> {
  const ownerSubjectId = (options.organizationOwnership && registration.status !== "unregistered" ? registration.placement?.ownerSubjectId : undefined) ?? subject.owner;
  const aliases = "aliases" in subject ? subject.publishedAliases ?? subject.aliases : [];
  const selector = subject.membership.selector;
  const recognitionSelectors = (selector.kind === "driver-compatible" ? selector.values : [selector.value])
    .filter(value => String(value) !== String(subject.canonicalKey));
  return catalogSubjectDtoSchema.parse({
    id: subject.id,
    ...(ownerSubjectId ? { ownerSubjectId } : {}),
    type: subject.kind,
    ...(subject.canonicalKind && subject.canonicalKind !== subject.kind ? { canonicalType: subject.canonicalKind } : {}),
    canonicalName: subject.canonicalKey,
    aliases: subjectAliases(subject),
    ...(recognitionSelectors.length ? { recognitionSelectors } : {}),
    ...(aliases.length ? { formalAliases: aliases.map(alias => ({ selector: aliasValue(alias), status: alias.membership.lifecycle })) } : {}),
    membership: {
      status: subject.membership.lifecycle,
      catalogReleaseId: subject.membership.release.id,
    },
    registration,
    definitionCounts: subjectDefinitionCounts(subject),
    ...(options.reviewCount !== undefined ? { reviewCount: options.reviewCount } : {}),
    ...(options.availableActions && options.availableActions.length > 0
      ? { availableActions: [...options.availableActions] }
      : {}),
  });
}

export function mapDefinitionRevision(
  revision: DefinitionRevisionSnapshot,
): ReturnType<typeof catalogDefinitionRevisionDtoSchema.parse> {
  return catalogDefinitionRevisionDtoSchema.parse({
    id: revision.id,
    definitionId: revision.definitionId,
    revisionNumber: revision.revisionNumber,
    contentDigest: revision.contentDigest,
    ...(revision.content.successorDefinitionId ? { successorDefinitionId: revision.content.successorDefinitionId } : {}),
    displayName: revision.content.displayName ?? "",
    ...(revision.content.description.kind === "present" ? { description: revision.content.description.value } : {}),
    valueShape: revision.content.valueShape,
    constraints: revision.content.constraints,
    documentation: optionalString(revision.content.documentation),
    unit: revision.content.unit.kind === "present" ? revision.content.unit.value : null,
    examples: revision.content.examples,
    supportsDtsHotReload: revision.content.supportsDtsHotReload === true,
    ...(revision.content.dtsExamples !== undefined ? { dtsExamples: revision.content.dtsExamples } : {}),
    publishedInCatalogReleaseId: revision.publishedIn.id,
  });
}

export function definitionLifecycle(definition: ParameterDefinitionSnapshot) {
  return definition.selectedRevision.content.lifecycle;
}

function recommendedDefinition(snapshot: CatalogSnapshot, definition: ParameterDefinitionSnapshot) {
  if (definitionLifecycle(definition) !== "deprecated") return;
  const visited = new Set<string>([definition.id]);
  let successorId = definition.selectedRevision.content.successorDefinitionId;
  while (successorId && !visited.has(successorId)) {
    visited.add(successorId);
    const successor = snapshot.getDefinitionById(ParameterDefinitionId(successorId));
    if (successor.status !== "found") return;
    const { id, propertyKey, selectedRevision, subjectId } = successor.definition;
    if (selectedRevision.content.lifecycle === "active") {
      if (snapshot.getSubject(subjectId).status !== "found") return;
      return { id, propertyKey, displayName: selectedRevision.content.displayName || propertyKey };
    }
    successorId = selectedRevision.content.successorDefinitionId;
  }
}

export function mapCatalogDefinition(
  snapshot: CatalogSnapshot,
  definition: ParameterDefinitionSnapshot,
  registration: CatalogRegistrationProjection,
  usage: CatalogUsageSummary,
): ReturnType<typeof catalogDefinitionDtoSchema.parse> | null {
  if (!definition.selectedRevision?.content) {
    return null;
  }
  const owner = snapshot.getSubject(definition.subjectId);
  if (owner.status !== "found" && owner.status !== "retired") {
    return null;
  }
  const subject = owner.subject;
  const recommendation = recommendedDefinition(snapshot, definition);
  return catalogDefinitionDtoSchema.parse({
    id: definition.id,
    subject: {
      id: subject.id,
      type: subject.kind,
      canonicalName: subject.canonicalKey,
    },
    propertyKey: definition.propertyKey,
    lifecycle: definition.selectedRevision.content.lifecycle,
    currentRevision: mapDefinitionRevision(definition.selectedRevision),
    ...(recommendation ? { recommendedDefinition: recommendation } : {}),
    registration,
    usageSummary: { policyCount: usage.policyCount, projectCount: usage.projectCount, currentValueCount: usage.currentValueCount },
    links: {
      revisions: `/api/v2/catalog/definitions/${definition.id}/revisions`,
      timeline: `/api/v2/catalog/definitions/${definition.id}/timeline`,
    },
  });
}

export function mapPublicationFact(fact: CatalogDefinitionPublicationFact): ComposedTimelineFact {
  return catalogTimelineFactDtoSchema.parse({
    id: fact.id,
    kind: "catalog-publication",
    definitionId: fact.definitionId,
    revisionId: fact.revisionId,
    revisionNumber: fact.revisionNumber,
    catalogReleaseId: fact.release.id,
    publishedAt: fact.publishedAt,
    changes: [...fact.changes],
  });
}

export function nextCursorValue(next: OptionalValue<CatalogCursor>): string | null {
  return next.kind === "present" ? next.value : null;
}

export function emptyReasonFor(
  itemCount: number,
  kind: "subjects" | "definitions" | "revisions" | "timeline",
  filtered: boolean,
  options?: { readonly noRegistrations?: boolean },
): "no-definitions" | "no-filter-match" | "no-registrations" | undefined {
  if (itemCount > 0) {
    return undefined;
  }
  if (options?.noRegistrations) {
    return "no-registrations";
  }
  if (filtered) {
    return "no-filter-match";
  }
  return kind === "definitions" ? "no-definitions" : "no-filter-match";
}
