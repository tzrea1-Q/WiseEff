import { z } from "zod";
import { subjectIdentityChangeSchema, subjectIdentityImpactSchema } from "./catalogSubjectIdentity";
import { moduleStructureExportSchema, moduleStructurePreviewRequestSchema, moduleStructurePreviewResponseSchema, moduleStructureApplyRequestSchema, moduleStructureReceiptSchema } from "./moduleStructure";
import { dtsBuildInputsSchema, dtsPreprocessingReceiptSchema } from "./dtsPreprocessing";

import {
  catalogSubjectKinds,
  definitionLifecycles,
  definitionProposalStatuses,
  emptyReasons,
  legacyLookupIdentifierTypes,
  parseCanonicalCompatibleSelector,
  registrationStatuses,
  reviewItemStatuses,
  reviewReasons,
  reviewResolutionTypes,
  subjectLifecycles
} from "../../parameter-catalog-contract/index";
import { itemEnvelopeSchema } from "./envelopes";
import { canonicalBatchRollbackPrepareResponseSchema } from "./canonicalBatchRollback";
import { bindingCompareEntryDtoSchema, bindingHistoryEntryDtoSchema } from "../../parameter-topology/schemas";

export const pcatApiGates = [
  "PCAT-API-01",
  "PCAT-API-02",
  "PCAT-API-03",
  "PCAT-API-04",
  "PCAT-API-05",
  "PCAT-API-06",
  "PCAT-API-07",
  "PCAT-API-08",
  "PCAT-API-09",
  "PCAT-API-10",
  "PCAT-API-11",
  "PCAT-API-12",
  "PCAT-API-13"
] as const;
export type PcatApiGate = (typeof pcatApiGates)[number];

export const catalogApiFailureReasons = [
  "catalog-not-ready",
  "release-drift",
  "subject-not-published",
  "subject-retired",
  "subject-selector-occupied",
  "definition-not-found",
  "definition-already-exists",
  "definition-retired",
  "registration-required",
  "placement-conflict",
  "placement-occupied",
  "invalid-placement-parent",
  "observation-ambiguous",
  "proposal-stale",
  "proposal-replay-unavailable",
  "proposal-self-approval-forbidden",
  "revision-conflict",
  "legacy-id-archived",
  "legacy-surface-retired",
  "legacy-id-ambiguous",
  "forbidden",
  "migration-diagnostics-not-public",
  "publication-not-authorized",
  "publication-capability-missing",
  "publication-self-approval-forbidden",
  "publication-policy-disabled",
  "publication-frozen",
  "candidate-stale",
  "candidate-tampered",
  "needs-rebase",
  "unsupported-catalog-capability",
  "unsupported-consumer-capability-revision",
  "publication-authorization-revoked",
  "idempotency-key-conflict",
  "artifact-missing",
  "artifact-unreadable",
  "artifact-scalar-too-large",
  "artifact-too-large",
  "artifact-read-failed",
  "predecessor-incomplete",
  "activation-timeout",
  "activation-receipt-mismatch",
  "adoption-evidence-invalid",
  "catalog-not-adopted",
  "registration-followup-failed"
] as const;
export type CatalogApiFailureReason = (typeof catalogApiFailureReasons)[number];

export const catalogFailureClientBehaviors = {
  "catalog-not-ready": "disable-writes-retry-after",
  "release-drift": "refresh-and-reconfirm",
  "subject-not-published": "show-not-found-no-create",
  "subject-retired": "show-lifecycle-no-restore",
  "subject-selector-occupied": "edit-selector-keep-input",
  "definition-not-found": "show-not-found",
  "definition-already-exists": "edit-existing-definition-keep-input",
  "definition-retired": "historical-read-block-mutation",
  "registration-required": "offer-explicit-registration",
  "placement-conflict": "refresh-placement-reconfirm",
  "placement-occupied": "inspect-target-and-confirm-replacement",
  "invalid-placement-parent": "keep-review-unresolved",
  "observation-ambiguous": "open-review-item",
  "proposal-stale": "rebase-proposal",
  "proposal-replay-unavailable": "inspect-proposal-no-retry",
  "proposal-self-approval-forbidden": "require-other-platform-admin",
  "revision-conflict": "refresh-no-silent-retry",
  "legacy-id-archived": "historical-unavailable",
  "legacy-surface-retired": "migrate-to-successor-no-retry",
  "legacy-id-ambiguous": "no-candidate-disclosure",
  forbidden: "hide-out-of-scope",
  "migration-diagnostics-not-public": "treat-as-not-found",
  "publication-not-authorized": "require-catalog-publish-capability",
  "publication-capability-missing": "require-catalog-capability",
  "publication-self-approval-forbidden": "require-other-publisher",
  "publication-policy-disabled": "publication-disabled",
  "publication-frozen": "wait-unfreeze-no-retry",
  "candidate-stale": "rebuild-candidate",
  "candidate-tampered": "rebuild-candidate",
  "needs-rebase": "rebase-candidate",
  "unsupported-catalog-capability": "remove-unsupported-change",
  "unsupported-consumer-capability-revision": "remove-unsupported-change",
  "publication-authorization-revoked": "reauthorize-no-busy-retry",
  "idempotency-key-conflict": "new-idempotency-key",
  "artifact-missing": "restore-predecessor-artifact",
  "artifact-unreadable": "inspect-artifact-and-lineage",
  "artifact-scalar-too-large": "inspect-oversized-artifact-field",
  "artifact-too-large": "inspect-publication-storage",
  "artifact-read-failed": "inspect-publication-storage",
  "predecessor-incomplete": "rebuild-complete-successor",
  "activation-timeout": "follow-publication-job-status",
  "activation-receipt-mismatch": "inspect-receipt-no-retry",
  "adoption-evidence-invalid": "inspect-adoption-evidence",
  "catalog-not-adopted": "inspect-adoption-evidence",
  "registration-followup-failed": "retry-registration-keep-catalog"
} as const satisfies Record<CatalogApiFailureReason, string>;
export type CatalogFailureClientBehavior =
  (typeof catalogFailureClientBehaviors)[CatalogApiFailureReason];

export const catalogApiErrorCodes = [
  "UNAUTHENTICATED",
  "FORBIDDEN",
  "NOT_FOUND",
  "VALIDATION_FAILED",
  "CONFLICT",
  "GONE",
  "SERVICE_UNAVAILABLE",
  "INTERNAL_ERROR"
] as const;

export const CATALOG_RELEASE_HEADER = "X-WiseEff-Catalog-Release";
export const CATALOG_IF_MATCH_HEADER = "If-Match";
export const CATALOG_IDEMPOTENCY_HEADER = "Idempotency-Key";
export const CATALOG_ETAG_HEADER = "ETag";
export const CATALOG_RETRY_AFTER_HEADER = "Retry-After";
export const CATALOG_DEPRECATION_HEADER = "Deprecation";
export const CATALOG_SUNSET_HEADER = "Sunset";
export const CATALOG_LINK_HEADER = "Link";
export const CATALOG_WARNING_HEADER = "Warning";
export const CATALOG_LEGACY_CONTRACT_HEADER = "X-WiseEff-Legacy-Contract";

export const catalogForbiddenSpoofHeaders = [
  "X-WiseEff-Role",
  "X-WiseEff-Organization",
  "X-WiseEff-Actor-Kind",
  "X-WiseEff-Agent"
] as const;

export const catalogMappingTargetKinds = [
  "catalog-subject",
  "parameter-definition",
  "definition-revision",
  "subject-registration",
  "subject-placement",
  "parameter-binding",
  "project-value",
  "binding-history-event",
  "parameter-observation",
  "observation-match",
  "review-evidence",
  "review-item",
  "review-resolution",
  "definition-proposal",
  "definition-proposal-revision",
  "publication-intent",
  "policy",
  "audit-event",
  "migration-history"
] as const;

export const catalogKernelReadOperations = [
  "loadCurrentCatalog",
  "listSubjects",
  "getSubject",
  "listDefinitions",
  "getDefinitionById",
  "listDefinitionRevisions",
  "getDefinitionRevision",
  "listDefinitionTimelineFacts"
] as const;

const camelLegacySpecKey = ["parameter", "Spec", "Id"].join("");
const snakeLegacySpecKey = ["parameter", "spec", "id"].join("_");

function rejectLegacySpecKeys(value: unknown, ctx: z.RefinementCtx) {
  if (!value || typeof value !== "object") {
    return;
  }
  const visit = (entry: unknown) => {
    if (!entry || typeof entry !== "object") {
      return;
    }
    if (Array.isArray(entry)) {
      for (const item of entry) visit(item);
      return;
    }
    const record = entry as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(record, camelLegacySpecKey)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "canonical catalog wire rejects legacy spec identity"
      });
    }
    if (Object.prototype.hasOwnProperty.call(record, snakeLegacySpecKey)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "canonical catalog wire rejects legacy spec identity"
      });
    }
    for (const nested of Object.values(record)) visit(nested);
  };
  visit(value);
}

function catalogObject<Shape extends z.ZodRawShape>(shape: Shape) {
  return z.object(shape).strict().superRefine(rejectLegacySpecKeys);
}

function closedEnum<T extends string>(values: readonly T[]) {
  return z.enum(values as [T, ...T[]]);
}

export const catalogApiFailureReasonSchema = closedEnum(catalogApiFailureReasons);
export const catalogSubjectTypeSchema = closedEnum(catalogSubjectKinds);
export const catalogSubjectLifecycleSchema = closedEnum(subjectLifecycles);
export const catalogDefinitionLifecycleSchema = closedEnum(definitionLifecycles);
export const catalogRegistrationStatusSchema = closedEnum(registrationStatuses);
export const catalogEmptyReasonSchema = closedEnum(emptyReasons);
export const catalogReviewItemStatusSchema = closedEnum(reviewItemStatuses);
export const catalogReviewReasonSchema = closedEnum(reviewReasons);
export const catalogReviewResolutionTypeSchema = closedEnum(reviewResolutionTypes);
export const catalogProposalStatusSchema = closedEnum(definitionProposalStatuses);
export const catalogLegacyIdentifierTypeSchema = closedEnum(legacyLookupIdentifierTypes);
export const catalogMappingTargetKindSchema = closedEnum(catalogMappingTargetKinds);
export const catalogRegistrationMethodSchema = z.enum(["explicit", "automatic", "review"]);
export const catalogReadinessStatusSchema = z.enum(["ready"]);

export const catalogPlacementIntentSchema = z.union([
  catalogObject({ mode: z.literal("use-default") }),
  catalogObject({
    mode: z.literal("choose-parent"),
    parentPlacementId: z.string(),
    displayName: z.string()
  })
]);

export const catalogCursorQuerySchema = catalogObject({
  cursor: z.string().optional(),
  limit: z.number().int().positive().optional()
});

function catalogItemsEnvelopeSchema<T extends z.ZodTypeAny>(itemSchema: T) {
  return catalogObject({
    items: z.array(itemSchema),
    nextCursor: z.string().nullable(),
    catalogReleaseId: z.string(),
    /**
     * Truthful scoped count for the filtered query, before paging. A missing
     * count is an unavailable state for the UI, never a zero result.
     */
    totalCount: z.number().int().nonnegative(),
    hasMore: z.boolean(),
    /** Resolved organization module name when a module subtree filter applied. */
    placementModuleName: z.string().optional(),
    emptyReason: catalogEmptyReasonSchema.optional()
  });
}

export const catalogReleasePinSchema = catalogObject({
  id: z.string(),
  digest: z.string()
});

export const catalogDocumentDtoSchema = catalogObject({
  catalogReleaseId: z.string(),
  releaseName: z.string(),
  releaseSequence: z.number().int(),
  publishedAt: z.string(),
  materializedAt: z.string(),
  status: catalogReadinessStatusSchema,
  digest: z.string(),
  materializationFingerprint: z.string(),
  links: catalogObject({
    subjects: z.string(),
    definitions: z.string()
  })
});

export const catalogPlacementDtoSchema = catalogObject({
  id: z.string(),
  displayName: z.string(),
  parentPlacementId: z.string().nullable(),
  /**
   * Organization module the placement points at, so a module-subtree collection
   * filter can name the module rather than the retained placement. Optional so
   * a projection that cannot name the module stays valid; the read surface then
   * falls back to the placement identity rather than inventing a module.
   */
  moduleId: z.string().optional(),
  ownerSubjectId: z.string().optional(),
  structural: z.literal(true).optional()
});

export const catalogRegistrationProjectionSchema = z.union([
  catalogObject({ status: z.literal("unregistered") }),
  catalogObject({
    status: catalogRegistrationStatusSchema,
    id: z.string(),
    method: catalogRegistrationMethodSchema.optional(),
    displayAlias: z.string().optional(),
    placement: catalogPlacementDtoSchema.optional()
  })
]);

export const catalogSubjectDtoSchema = catalogObject({
  id: z.string(),
  ownerSubjectId: z.string().optional(),
  type: catalogSubjectTypeSchema,
  canonicalType: catalogSubjectTypeSchema.optional(),
  canonicalName: z.string(),
  aliases: z.array(z.string()),
  recognitionSelectors: z.array(z.string()).optional(),
  formalAliases: z.array(catalogObject({ selector: z.string(), status: catalogSubjectLifecycleSchema })).optional(),
  membership: catalogObject({
    status: catalogSubjectLifecycleSchema,
    catalogReleaseId: z.string()
  }),
  registration: catalogRegistrationProjectionSchema,
  definitionCounts: catalogObject({
    active: z.number().int().nonnegative(),
    deprecated: z.number().int().nonnegative(),
    retired: z.number().int().nonnegative()
  }),
  reviewCount: z.number().int().nonnegative().optional(),
  availableActions: z.array(z.literal("register")).optional()
});

export const catalogValueShapeSchema = catalogObject({
  kind: z.literal("json-schema"),
  schema: z.record(z.string(), z.unknown())
});

export const catalogConstraintsSchema = catalogObject({
  kind: z.literal("none")
});

export const catalogDefinitionRevisionDtoSchema = catalogObject({
  id: z.string(),
  definitionId: z.string(),
  revisionNumber: z.number().int().positive(),
  contentDigest: z.string(),
  successorDefinitionId: z.string().optional(),
  /** Editable display name; empty string means the author left it unset. */
  displayName: z.string(),
  description: z.string().optional(),
  valueShape: catalogValueShapeSchema,
  constraints: catalogConstraintsSchema,
  documentation: z.string().nullable(),
  /** Symbol unit descriptor, absent when the definition declares no unit. */
  unit: catalogObject({ kind: z.literal("symbol"), symbol: z.string() }).nullable(),
  /** Published examples, available for lossless content editing. */
  examples: z.array(z.lazy(() => catalogJsonValueSchema)).optional(),
  dtsExamples: z.array(z.string()).optional(),
  supportsDtsHotReload: z.boolean().optional(),
  publishedInCatalogReleaseId: z.string()
});

export const catalogDefinitionDtoSchema = catalogObject({
  id: z.string(),
  subject: catalogObject({
    id: z.string(),
    type: catalogSubjectTypeSchema,
    canonicalName: z.string()
  }),
  propertyKey: z.string(),
  lifecycle: catalogDefinitionLifecycleSchema,
  currentRevision: catalogDefinitionRevisionDtoSchema,
  recommendedDefinition: catalogObject({ id: z.string(), propertyKey: z.string(), displayName: z.string() }).optional(),
  registration: catalogRegistrationProjectionSchema,
  usageSummary: catalogObject({
    policyCount: z.number().int().nonnegative().nullable(),
    projectCount: z.number().int().nonnegative(),
    currentValueCount: z.number().int().nonnegative()
  }),
  configurationSummary: catalogObject({
    configuredProjectCount: z.number().int().nonnegative(),
    configuredInstanceCount: z.number().int().nonnegative()
  }).nullable().optional(),
  links: catalogObject({
    revisions: z.string(),
    timeline: z.string()
  })
});

const catalogInstanceComparisonSchema = catalogObject({
  status: z.enum(["same", "different", "different-semantics", "unsupported", "unavailable"]),
  reason: z.enum(["typed-values", "revision-semantics", "revision-unavailable", "unset", "complex-dts"]),
  revisionChanged: z.boolean(), delta: z.number().optional(),
});

export const catalogProjectConfigurationInstanceSchema = catalogObject({
  kind: z.literal("instance"), bindingId: z.string(), projectId: z.string(), projectName: z.string(),
  configSetId: z.string(), configSetName: z.string(), sourceOccurrenceId: z.string(), sourceFormat: z.enum(["dts", "json"]),
  fileId: z.string(), fileVersionId: z.string(), fileName: z.string(), sourceLocator: z.record(z.string(), z.unknown()), sourceLocation: z.string(),
  currentValueId: z.string(), definitionRevisionId: z.string(), definitionRevisionNumber: z.string(), effectiveRevisionId: z.string(),
  unit: z.string().nullable(), definitionLifecycle: z.enum(["active", "deprecated", "retired"]),
  valueState: z.enum(["present", "unset"]), valueKind: z.enum(["string", "number", "boolean", "string-array", "number-array", "json"]),
  valuePreview: z.string(), valuePreviewTruncated: z.boolean(), rawValue: z.string().optional(), comparison: catalogInstanceComparisonSchema.optional(),
});

export const catalogProjectConfigurationsResponseSchema = catalogObject({
  items: z.array(z.union([catalogProjectConfigurationInstanceSchema, catalogObject({
    kind: z.literal("project-status"), projectId: z.string(), projectName: z.string(), status: z.literal("unconfigured")
  })])),
  summary: catalogObject({ configuredProjectCount: z.number().int().nonnegative(), configuredInstanceCount: z.number().int().nonnegative() }),
  projects: z.array(catalogObject({ id: z.string(), name: z.string(), platformNames: z.array(z.string()).optional() })).optional(),
  configSets: z.array(catalogObject({ id: z.string(), name: z.string(), projectId: z.string() })).optional(),
  totalCount: z.number().int().nonnegative(), readAt: z.string(),
  nextCursor: z.string().nullable(), continuedProjectId: z.string().nullable(), selected: catalogProjectConfigurationInstanceSchema.nullable(),
  baseline: catalogProjectConfigurationInstanceSchema.nullable().optional(), target: catalogProjectConfigurationInstanceSchema.nullable().optional(),
});

export const catalogTimelineFactDtoSchema = catalogObject({
  id: z.string(),
  kind: z.enum(["catalog-publication", "history", "audit"]),
  definitionId: z.string(),
  revisionId: z.string().nullable(),
  revisionNumber: z.number().int().positive().nullable(),
  catalogReleaseId: z.string().nullable(),
  publishedAt: z.string(),
  changes: z.array(z.enum(["introduced", "content", "documentation", "lifecycle"])).optional(),
  summary: z.string().optional()
});

export const catalogRegistrationDtoSchema = catalogObject({
  id: z.string(),
  organizationId: z.string(),
  subjectId: z.string(),
  displayAlias: z.string().optional(),
  ownerSubjectId: z.string().optional(),
  structural: z.literal(true).optional(),
  status: catalogRegistrationStatusSchema,
  method: catalogRegistrationMethodSchema,
  placement: catalogPlacementDtoSchema,
  impact: catalogObject({
    bindingCount: z.number().int().nonnegative(),
    projectCount: z.number().int().nonnegative(),
    projects: z.array(catalogObject({ id: z.string(), name: z.string(), bindingCount: z.number().int().nonnegative() })).max(50).optional()
  }).optional(),
  catalogReleaseId: z.string()
});

export const catalogRegisterSubjectRequestSchema = catalogObject({
  subjectId: z.string(),
  status: z.literal("retired").optional(),
  placement: catalogPlacementIntentSchema,
  destinationModuleId: z.string().min(1).optional(),
  newDestination: catalogObject({
    parentModuleId: z.string().trim().min(1),
    name: z.string().trim().min(1).max(120).regex(/^[^\u0000-\u001f\u007f-\u009f]+$/u)
  }).optional(),
  reason: z.string().optional()
}).superRefine((value, context) => {
  if (value.status === "retired" && (value.placement.mode !== "use-default" || value.destinationModuleId || value.newDestination ||
      !value.reason?.trim() || value.reason.trim().length > 1000 || /[\u0000-\u001f\u007f-\u009f]/u.test(value.reason))) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Retiring an unregistered subject requires a reason and no module destination." });
  }
  if (value.newDestination && (value.destinationModuleId || value.placement.mode !== "use-default")) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "A new destination requires an explicit business parent and no existing destination." });
  }
});

export const catalogBatchRegistrationRequestSchema = catalogObject({
  rows: z.array(catalogObject({
    subjectId: z.string().trim().min(1),
    displayAlias: z.string().trim().min(1).max(128).regex(/^[^\u0000-\u001f\u007f-\u009f]+$/u).optional(),
    target: catalogObject({ type: z.literal("existing-module"), moduleId: z.string().trim().min(1) })
  })).min(1).max(128)
});
export const catalogBatchRegistrationResponseSchema = catalogObject({
  batchId: z.string(), items: z.array(catalogRegistrationDtoSchema)
});
export const catalogBatchRegistrationFailureResponseSchema = z.object({
  error: z.object({ code: z.string(), message: z.string(), requestId: z.string(),
    details: z.object({ retryable: z.boolean(), rows: z.array(z.object({ index: z.number().int().nonnegative(), subjectId: z.string(), code: z.enum(["category-missing", "name-invalid", "already-registered", "subject-inactive", "owned-child", "release-drift", "conflict"]), field: z.enum(["category", "name", "subject"]) })).optional() }).passthrough() })
});
export const catalogUnregisteredSubjectsResponseSchema = catalogObject({
  catalogReleaseId: z.string(),
  items: z.array(catalogObject({ id: z.string(), canonicalName: z.string(), kind: z.enum(["driver", "node-type", "configuration-schema"]), availableModuleIds: z.array(z.string()), childCount: z.number().int().nonnegative().optional() })),
  modules: z.array(catalogObject({ id: z.string(), name: z.string(), parentId: z.string().nullable(), kind: z.string(), occupied: z.boolean() }))
});

export const catalogRetireRegistrationRequestSchema = catalogObject({
  reason: z.string()
});

export const catalogRestoreRegistrationRequestSchema = catalogObject({
  reason: z.string()
});

export const catalogChangeRegistrationOwnerRequestSchema = catalogObject({
  ownerSubjectId: z.string().trim().min(1),
  reason: z.string().trim().min(1).max(1000)
});

export const catalogRegistrationRecognitionUpdateSchema = catalogObject({
  compatibles: z.array(z.string()).max(128).optional(),
  driverNature: z.enum(["physical-device", "logical-service"]).optional(),
  instanceCardinality: z.enum(["multiple", "singleton-per-project"]).optional(),
  nodeTypeName: z.string().optional(),
});
export const catalogRegistrationRecognitionResponseSchema = itemEnvelopeSchema(catalogObject({
  kind: z.enum(["driver", "node-type"]), recognitionSubjectId: z.string().nullable(),
  compatibles: z.array(z.string()), driverNature: z.enum(["physical-device", "logical-service"]).nullable(),
  instanceCardinality: z.enum(["multiple", "singleton-per-project"]).nullable(),
  nodeTypeName: z.string().nullable(), overridden: z.boolean(),
}));

const catalogDisplayAliasUpdateSchema = catalogObject({
  value: z.string().min(1).refine(value => value === value.trim() && [...value].length <= 128 && !/[\u0000-\u001f\u007f-\u009f]/u.test(value)).nullable(),
  registrationEtag: z.string().min(1)
});

const catalogPlacementUpdateSchema = catalogObject({
  placement: catalogPlacementIntentSchema,
  displayAlias: catalogDisplayAliasUpdateSchema.optional(),
  destinationModuleId: z.string().min(1).optional(),
  newDestination: catalogObject({
    parentModuleId: z.string().trim().min(1),
    name: z.string().trim().min(1).max(120).regex(/^[^\u0000-\u001f\u007f-\u009f]+$/u)
  }).optional(),
  replacement: catalogObject({
    registrationId: z.string().trim().min(1),
    placementEtag: z.string().trim().min(1),
    registrationEtag: z.string().trim().min(1),
    reason: z.string().trim().min(1).max(1000)
  }).optional()
}).superRefine((value, context) => {
  if (value.newDestination && (value.destinationModuleId || value.replacement || value.placement.mode !== "use-default")) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "A new destination requires an explicit business parent and no existing destination." });
  }
  if (value.replacement && (!value.destinationModuleId || value.placement.mode !== "use-default")) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "A placement replacement requires an explicit destination module." });
  }
});

export const catalogUpdatePlacementRequestSchema = z.union([
  catalogPlacementUpdateSchema,
  catalogObject({ displayAlias: catalogDisplayAliasUpdateSchema })
]);

export const catalogObservationDtoSchema = catalogObject({
  id: z.string(),
  organizationId: z.string(),
  propertyKey: z.string(),
  sourceRef: catalogObject({
    kind: z.string(),
    id: z.string()
  }),
  recognition: z.enum(["unknown", "ambiguous", "matched", "retired"]),
  reviewItemId: z.string().nullable()
});

export const catalogReviewCandidateDtoSchema = catalogObject({
  subjectId: z.string(),
  canonicalName: z.string().optional(),
  kind: catalogSubjectTypeSchema.optional(),
  evidence: z.array(z.string())
});

export const catalogReviewSourceDtoSchema = catalogObject({
  status: z.enum(["available", "unavailable"]),
  evidenceCount: z.number().int().nonnegative(),
  observationId: z.string().optional(),
  projectId: z.string().optional(),
  projectName: z.string().optional(),
  fileId: z.string().optional(),
  fileName: z.string().optional(),
  configRevisionId: z.string().optional(),
  nodeLocator: z.string().optional(),
  compatible: z.string().optional(),
  nodeType: z.string().optional(),
  propertyKey: z.string().optional()
});

export const catalogReviewItemDtoSchema = catalogObject({
  id: z.string(),
  organizationId: z.string(),
  reason: catalogReviewReasonSchema,
  status: catalogReviewItemStatusSchema,
  etag: z.string(),
  catalogReleaseId: z.string(),
  observation: catalogObject({
    id: z.string(),
    propertyKey: z.string(),
    sourceRef: catalogObject({
      kind: z.string(),
      id: z.string()
    })
  }).optional(),
  candidates: z.array(catalogReviewCandidateDtoSchema),
  sourceSummary: catalogReviewSourceDtoSchema.optional(),
  sources: z.array(catalogReviewSourceDtoSchema).optional(),
  restorableRegistrations: z.array(catalogObject({
    id: z.string(),
    subjectId: z.string(),
    canonicalName: z.string(),
    placementDisplayName: z.string()
  })).optional(),
  allowedResolutions: z.array(z.union([catalogReviewResolutionTypeSchema, z.literal("reopen-out-of-scope")])),
  decision: catalogObject({ id: z.string(), type: catalogReviewResolutionTypeSchema, reason: z.string().nullable() }).optional(),
  reopenedFrom: catalogObject({ id: z.string(), reason: z.string() }).optional(),
  reopenedReviewItemId: z.string().optional(),
  candidateState: z.union([
    catalogObject({
      status: z.literal("current"),
      capturedRelease: catalogReleasePinSchema
    }),
    catalogObject({
      status: z.literal("stale"),
      capturedRelease: catalogReleasePinSchema,
      currentRelease: catalogReleasePinSchema.nullable()
    })
  ])
});

export const catalogResolveReviewItemRequestSchema = catalogObject({
  resolution: z.union([
    catalogObject({
      type: z.literal("register-subject"),
      subjectId: z.string(),
      placement: catalogPlacementIntentSchema,
      destinationModuleId: z.string().min(1).optional()
    }),
    catalogObject({
      type: z.literal("restore-registration"),
      registrationId: z.string()
    }),
    catalogObject({
      type: z.literal("mark-out-of-scope")
    }),
    catalogObject({
      type: z.literal("open-definition-proposal")
    }),
    catalogObject({
      type: z.literal("reopen-out-of-scope")
    })
  ]),
  reason: z.string()
});

export const catalogReviewResolutionDtoSchema = catalogObject({
  reviewItem: catalogObject({
    id: z.string(),
    status: z.enum(["resolved", "out-of-scope"])
  }),
  registration: catalogObject({
    id: z.string(),
    subjectId: z.string(),
    placement: catalogPlacementDtoSchema
  }).optional(),
  proposalId: z.string().optional(),
  reopenedReviewItemId: z.string().optional(),
  catalogReleaseId: z.string()
});

export const catalogProposalDtoSchema = catalogObject({
  id: z.string(),
  organizationId: z.string(),
  status: catalogProposalStatusSchema,
  etag: z.string(),
  base: catalogObject({
    catalogReleaseId: z.string(),
    definitionId: z.string().nullable(),
    definitionRevisionId: z.string().nullable()
  }),
  requestedChange: z.object({ kind: z.string() }).passthrough(),
  submittedByPersonId: z.string().nullable(),
  acceptedByPersonId: z.string().nullable(),
  publicationIntentRef: z.string().nullable(),
  /**
   * Creation time, present on list projections. A command result reports the
   * proposal it just wrote and omits it; the list is ordered newest first by it
   * whenever it is present.
   */
  createdAt: z.string().optional(),
  version: z.number().int().positive()
});

export const catalogCreateProposalRequestSchema = catalogObject({
  base: catalogObject({
    catalogReleaseId: z.string(),
    definitionId: z.string().optional(),
    definitionRevisionId: z.string().optional()
  }),
  requestedChange: z.object({ kind: z.string() }).passthrough(),
  reason: z.string(),
  evidenceRefs: z.array(z.string()).optional()
});

export const catalogSubmitProposalRequestSchema = catalogObject({
  reason: z.string().optional()
});

export const catalogWithdrawProposalRequestSchema = catalogObject({
  reason: z.string().optional()
});

export const catalogPublicationReferenceSchema = z.union([
  catalogObject({
    kind: z.literal("repository"),
    repositoryReference: z.string()
  }),
  catalogObject({
    kind: z.literal("candidate"),
    candidateId: z.string()
  })
]);

export const catalogAcceptProposalRequestSchema = catalogObject({
  repositoryReference: z.string().optional(),
  publicationReference: catalogPublicationReferenceSchema.optional()
}).superRefine((value, ctx) => {
  if (value.publicationReference?.kind === "candidate") {
    if (value.repositoryReference !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["repositoryReference"],
        message: "candidate reference must not include repositoryReference"
      });
    }
    return;
  }
  if (value.publicationReference?.kind === "repository") {
    return;
  }
  if (value.repositoryReference === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["repositoryReference"],
      message: "repositoryReference"
    });
  }
});

export const catalogRejectProposalRequestSchema = catalogObject({
  reason: z.string()
});

export const catalogPublicationJobStatuses = [
  "queued",
  "running",
  "active",
  "needs-rebase",
  "blocked",
  "failed-retryable",
  "failed-terminal",
  "cancelled"
] as const;

export const catalogPublicationRiskClasses = ["low", "high"] as const;

export const catalogPublicationCurrentness = ["active", "active-superseded"] as const;

const catalogJsonValueSchema: z.ZodType<unknown> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(catalogJsonValueSchema),
    z.record(z.string(), catalogJsonValueSchema)
  ])
);

type CatalogSupportedValueSchema =
  | { readonly type: "integer"; readonly minimum?: number; readonly maximum?: number }
  | { readonly type: "number"; readonly minimum?: number; readonly maximum?: number }
  | { readonly type: "string" }
  | { readonly type: "boolean" }
  | { readonly type: "null" }
  | {
      readonly type: "array";
      readonly description?: string;
      readonly minItems?: number;
      readonly maxItems?: number;
      readonly items?: CatalogSupportedValueSchema;
    }
  | { readonly description: string };

export const catalogSupportedValueSchemaSchema: z.ZodType<CatalogSupportedValueSchema> = z.lazy(() =>
  z.union([
    catalogObject({
      type: z.literal("integer"),
      minimum: z.number().optional(),
      maximum: z.number().optional()
    }),
    catalogObject({
      type: z.literal("number"),
      minimum: z.number().optional(),
      maximum: z.number().optional()
    }),
    catalogObject({
      type: z.literal("string")
    }),
    catalogObject({
      type: z.literal("boolean")
    }),
    catalogObject({
      type: z.literal("null")
    }),
    catalogObject({
      type: z.literal("array"),
      description: z.string().optional(),
      minItems: z.number().int().nonnegative().optional(),
      maxItems: z.number().int().nonnegative().optional(),
      items: catalogSupportedValueSchemaSchema.optional()
    }),
    catalogObject({
      description: z.string().min(1)
    })
  ])
);

export const catalogSupportedDefinitionContentSchema = catalogObject({
  displayName: z.string(),
  documentation: z.string(),
  /** Omitted optional content retains the old value; null explicitly removes it. */
  description: z.string().max(512).nullable().optional(),
  unit: z.string().min(1).max(32).nullable().optional(),
  valueSchema: catalogSupportedValueSchemaSchema,
  examples: z.array(catalogJsonValueSchema).nullable().optional(),
  dtsExamples: z.array(z.string()).nullable().optional(),
  supportsDtsHotReload: z.boolean().optional()
});

export const catalogNestedDefinitionDraftSchema = catalogObject({
  propertyKey: z.string(),
  content: catalogSupportedDefinitionContentSchema
});

const catalogSubjectCreationFields = {
  kind: z.enum(["driver", "node-type"]),
  canonicalKey: z.string(),
  ownerSubjectId: z.string().min(1).optional(),
  selector: catalogObject({
    kind: z.enum(["driver-compatible", "node-type-name"]),
    value: z.string()
  }),
  nature: z.enum(["physical-device", "logical-service"]).optional(),
  cardinality: z.enum(["multiple", "singleton-per-project"]).optional()
};

export const catalogCreateSubjectWithDefinitionsChangeSchema = catalogObject({
  op: z.literal("create-subject-with-definitions"),
  ...catalogSubjectCreationFields,
  definitions: z.array(catalogNestedDefinitionDraftSchema).min(1).max(32)
});

export const catalogReviseDefinitionChangeSchema = catalogObject({
  op: z.literal("revise-definition"),
  definitionId: z.string(),
  class: z.enum(["documentation", "semantic"]),
  content: catalogSupportedDefinitionContentSchema.optional(),
  successorDefinitionId: z.string().min(1).nullable().optional(),
  reason: z.string().min(1).max(512).optional()
}).refine(change => change.content !== undefined || change.successorDefinitionId !== undefined);

export const catalogCreateSubjectChangeSchema = catalogObject({
  op: z.literal("create-subject"),
  ...catalogSubjectCreationFields,
  kind: z.enum(["driver", "node-type", "configuration-schema"]),
  selector: catalogObject({
    kind: z.enum(["driver-compatible", "node-type-name", "configuration-schema-id"]),
    value: z.string()
  })
});

export const catalogCreateDefinitionChangeSchema = catalogObject({
  op: z.literal("create-definition"),
  subjectId: z.string(),
  propertyKey: z.string(),
  /**
   * Lifecycle intent for a newly minted definition. `retired` is rejected by the
   * builder; the field exists so a create and a restore share one contract.
   */
  lifecycle: z.enum(["active"]).optional(),
  content: catalogSupportedDefinitionContentSchema
});

/**
 * Reversible definition lifecycle. Decision 10 of #847 maps the historical
 * deprecate action to canonical soft retirement: `retire-definition` publishes
 * `retired` for the same identity and key, and `restore-definition` publishes
 * `active` for the same identity and key. Neither rewrites history or the
 * permanent identity, and `deprecated` stays a distinct existing state.
 */
export const catalogRetireDefinitionChangeSchema = catalogObject({
  op: z.literal("retire-definition"),
  definitionId: z.string(),
  class: z.enum(["documentation", "semantic"]).optional(),
  reason: z.string().min(1).max(512).optional(),
  content: catalogSupportedDefinitionContentSchema
});

export const catalogRestoreDefinitionChangeSchema = catalogObject({
  op: z.literal("restore-definition"),
  definitionId: z.string(),
  class: z.enum(["documentation", "semantic"]).optional(),
  reason: z.string().min(1).max(512).optional(),
  content: catalogSupportedDefinitionContentSchema
});

export const catalogChangeSchema = z.union([
  subjectIdentityChangeSchema,
  catalogCreateSubjectChangeSchema,
  catalogCreateDefinitionChangeSchema,
  catalogCreateSubjectWithDefinitionsChangeSchema,
  catalogReviseDefinitionChangeSchema,
  catalogRetireDefinitionChangeSchema,
  catalogRestoreDefinitionChangeSchema
]);

export const catalogTypedPublicationCandidateRequestSchema = catalogObject({
  changeSet: z.array(catalogChangeSchema).min(1).max(1024),
  proposalId: z.string().optional(),
  proposalRevisionId: z.string().optional()
});
export const catalogMarkdownImportRequestSchema = catalogObject({
  markdownImport: catalogObject({ document: z.string().max(1_048_576), fileName: z.string().min(1).max(255),
    additionalDocuments: z.array(catalogObject({ document: z.string().max(1_048_576),
      fileName: z.string().min(1).max(255) })).max(19).optional(),
    organizationSubjectSelections: z.array(catalogObject({ selector: z.string().min(1).max(255), subjectId: z.string().min(1).max(255) }))
      .max(1024).refine(items => new Set(items.map(item => item.selector)).size === items.length).optional()
  }).refine(input => [input, ...(input.additionalDocuments ?? [])].reduce((size, item) => size + new TextEncoder().encode(item.document).byteLength, 0) <= 1_048_576,
    "整批 Markdown 内容不能超过 1 MiB。")
});
export const catalogCreatePublicationCandidateRequestSchema = z.union([
  catalogTypedPublicationCandidateRequestSchema, catalogMarkdownImportRequestSchema,
  catalogObject({ claimedOwners: z.literal(true) })
]);

export const catalogPublishPublicationCandidateRequestSchema = catalogObject({
  idempotencyKey: z.string().min(1)
});

export const catalogOwnerDeclarationSchema = catalogObject({
  subjectId: z.string(), subjectName: z.string(), ownerSubjectId: z.string(), ownerName: z.string()
});

export const catalogDefinitionSuccessorChangeSummarySchema = catalogObject({
  definitionId: z.string(),
  successorDefinitionId: z.string().nullable(),
  successorLabel: z.string().nullable(),
  reason: z.string().nullable()
});

export const catalogDefinitionReplacementSummarySchema = catalogObject({
  definitionId: z.string(),
  propertyKey: z.string(),
  subjectId: z.string()
});

export const catalogDefinitionDtsHotReloadChangeSummarySchema = catalogObject({
  definitionId: z.string(), before: z.boolean(), after: z.boolean()
});

export const catalogPublicationImpactSummaryDtoSchema = catalogObject({
  definitionDtsHotReloadChange: catalogDefinitionDtsHotReloadChangeSummarySchema.optional(),
  addedDefinitionCount: z.number().int().nonnegative(),
  changedDefinitionCount: z.number().int().nonnegative(),
  addedSubjectCount: z.number().int().nonnegative(),
  addedSubjectIds: z.array(z.string()).optional(),
  ownerDeclarations: z.array(catalogOwnerDeclarationSchema).optional(),
  ownerPublicationOnly: z.boolean().optional(),
  subjectIdentity: subjectIdentityImpactSchema.optional(),
  definitionSuccessorChange: catalogDefinitionSuccessorChangeSummarySchema.optional(),
  definitionReplacement: catalogDefinitionReplacementSummarySchema.optional()
});

export const catalogPublicationCapabilityContractDtoSchema = catalogObject({
  revision: z.string(),
  allowListId: z.string()
});

export const catalogPublicationCandidateDtoSchema = catalogObject({
  id: z.string(),
  expectedBaseReleaseId: z.string(),
  expectedBaseReleaseDigest: z.string(),
  riskClass: closedEnum(catalogPublicationRiskClasses),
  impactSummary: catalogPublicationImpactSummaryDtoSchema,
  capabilityContract: catalogPublicationCapabilityContractDtoSchema
});

export const catalogPublicationFailureDtoSchema = catalogObject({
  class: z.string(),
  reason: catalogApiFailureReasonSchema
});

export const catalogPublicationJobDtoSchema = catalogObject({
  id: z.string(),
  candidateId: z.string(),
  status: closedEnum(catalogPublicationJobStatuses),
  attemptCount: z.number().int().nonnegative(),
  effective: z.boolean(),
  isCurrent: z.boolean(),
  currentness: closedEnum(catalogPublicationCurrentness).nullable(),
  failure: catalogPublicationFailureDtoSchema.nullable(),
  maintenanceRewrites: z.array(catalogObject({
    kind: z.literal("definition-erasure"),
    erasedAt: z.string().datetime(),
    previousArtifactDigest: z.string(),
    currentArtifactDigest: z.string(),
    originalApprovalRetained: z.literal(true)
  })).optional(),
  createdAt: z.string().optional(),
  sourceKind: z.string().optional()
});

export const catalogPublicationBlockerSchema = closedEnum([
  "publication-policy-disabled",
  "publication-frozen",
  "catalog-not-adopted",
  "publication-capability-missing",
  "publication-not-authorized"
] as const);

export const catalogPublicationSurfaceDtoSchema = catalogObject({
  publicationEnabled: z.boolean(),
  lowRiskSingleActorPublish: z.boolean(),
  policyRevision: z.number().int(),
  frozen: z.boolean(),
  adopted: z.boolean(),
  currentReleaseId: z.string().nullable(),
  authoringAllowed: z.boolean(),
  publishingAllowed: z.boolean(),
  reviewHighRiskAllowed: z.boolean(),
  blockers: z.array(catalogPublicationBlockerSchema)
});

export const catalogLegacyIdentifierDtoSchema = catalogObject({
  legacyType: catalogLegacyIdentifierTypeSchema,
  legacyId: z.string(),
  disposition: z.literal("mapped"),
  target: catalogObject({
    kind: catalogMappingTargetKindSchema,
    id: z.string(),
    href: z.string()
  }),
  historicalOnly: z.boolean()
});

export const catalogLegacySpecRevisionDtoSchema = catalogObject({
  ...catalogLegacyIdentifierDtoSchema.innerType().shape,
  legacyType: z.literal("parameter-spec-version"),
  revision: catalogDefinitionRevisionDtoSchema
});

export const catalogLegacySpecDtoSchema = catalogObject({
  ...catalogLegacyIdentifierDtoSchema.innerType().shape,
  legacyType: z.literal("parameter-spec"),
  definition: catalogDefinitionDtoSchema,
  revisions: z.array(catalogLegacySpecRevisionDtoSchema)
});

export const catalogLegacySpecDispositionDtoSchema = z.union([
  catalogLegacyIdentifierDtoSchema,
  catalogObject({
    legacyType: catalogLegacyIdentifierTypeSchema,
    legacyId: z.string(),
    disposition: z.enum(["archived", "ambiguous", "not-found"]),
    historicalOnly: z.literal(true)
  })
]);

export const catalogLegacySpecListResponseSchema = catalogObject({
  items: z.array(catalogLegacySpecDtoSchema),
  historicalItems: z.array(catalogLegacySpecDispositionDtoSchema)
});

export const catalogLegacySpecResponseSchema = itemEnvelopeSchema(
  z.union([catalogLegacySpecDtoSchema, catalogLegacySpecDispositionDtoSchema])
);

export const catalogLegacyGoneResponseSchema = catalogObject({
  error: catalogObject({
    code: z.literal("GONE"),
    message: z.string(),
    details: catalogObject({
      reason: z.literal("legacy-surface-retired"),
      successor: z.string(),
      retryable: z.literal(false)
    }),
    requestId: z.string()
  })
});

export const catalogProjectBindingDtoSchema = catalogObject({
  id: z.string(),
  projectId: z.string(),
  logicalNodeId: z.string(),
  subjectRegistrationId: z.string(),
  definitionId: z.string(),
  effectiveRevisionId: z.string(),
  currentValueId: z.string(),
  recognizedAgainstCatalogReleaseId: z.string(),
  currentDisplayName: z.string().nullable().optional()
});

export const catalogBindingHistoryEntryDtoSchema = catalogObject({
  ...bindingHistoryEntryDtoSchema.shape,
  bindingId: z.string(),
  definitionId: z.string(),
  effectiveRevisionId: z.string(),
  recordedAt: z.string()
});

export const catalogBindingCompareEntryDtoSchema = catalogObject({
  ...bindingCompareEntryDtoSchema.shape,
  bindingId: z.string(),
  definitionId: z.string(),
  definitionRevisionId: z.string(),
  effectiveRevisionId: z.string(),
  currentValueId: z.string()
});

export const catalogCreateBindingDraftRequestSchema = catalogObject({
  definitionId: z.string(),
  effectiveRevisionId: z.string(),
  currentValueId: z.string().optional(),
  targetValue: z.string(),
  reason: z.string()
});

export const catalogBindingDraftDtoSchema = catalogObject({
  id: z.string(),
  bindingId: z.string(),
  definitionId: z.string(),
  effectiveRevisionId: z.string(),
  currentValueId: z.string().nullable(),
  action: closedEnum(["set", "delete"]),
  targetValue: z.string(),
  sourceFormat: closedEnum(["dts", "json"]),
  sourceTarget: catalogObject({ format: z.literal("json"),sourceText: z.string() }).optional(),
  baseRevisionId: z.string(), sourcePinId: z.string().nullable(), candidateId: z.string().nullable(),
  // Issue #849: the pending-draft list feeds the workbench draft tray, which shows
  // the author's reason. Without it here the tray could only render an empty
  // reason after a reload, because the canonical owner never exposes it.
  reason: z.string(),
  // The tray orders and labels drafts by recency, so the timestamp has to be part
  // of the list contract rather than inferred from request order.
  updatedAt: z.string()
}).superRefine((draft, context) => {
  if (draft.action === "delete" && (draft.targetValue !== "" || draft.sourceTarget !== undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "A property deletion has no replacement target." });
  }
});

export const catalogBindingChangeHistoryEntryDtoSchema = catalogObject({
  id: z.string(),
  bindingId: z.string(),
  definitionId: z.string(),
  oldDefinitionRevisionId: z.string().nullable(),
  newDefinitionRevisionId: z.string().nullable(),
  oldCurrentValueId: z.string().nullable(),
  newCurrentValueId: z.string().nullable(),
  valueState: closedEnum(["present", "deleted"]).nullable(),
  reason: z.string(),
  successAuditRef: z.string(),
  catalogReleaseId: z.string(),
  createdAt: z.string()
});

export const catalogBindingChangeHistoryListResponseSchema = catalogObject({
  items: z.array(catalogBindingChangeHistoryEntryDtoSchema)
});

export const catalogBindingExportFileSchema = catalogObject({
  name: z.string(),
  format: closedEnum(["dts", "json"]),
  versionNumber: z.number().int(),
  content: z.string()
});

const sourceProofDigestSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const sourceDeleteProofSchema = z.union([
  catalogObject({
    kind: z.literal("dts-delete-v1"), scannerVersion: z.literal("dts-cst-v1"),
    nodeOccurrenceId: z.string().min(1), propertyName: z.string().min(1),
    beforeValueDigest: sourceProofDigestSchema, beforeSourceDigest: sourceProofDigestSchema,
    afterSourceDigest: sourceProofDigestSchema,
  }),
  catalogObject({
    kind: z.literal("json-delete-v1"), scannerVersion: z.literal("json-span-v1"),
    rootPointer: z.string(), pointer: z.string(), parentPointer: z.string(), memberKey: z.string(),
    beforeValueDigest: sourceProofDigestSchema, beforeSourceDigest: sourceProofDigestSchema,
    afterSourceDigest: sourceProofDigestSchema,
  }),
  catalogObject({
    kind: z.literal("dts-source-absence-v1"), scannerVersion: z.literal("dts-config-v1"),
    beforeValueDigest: sourceProofDigestSchema, beforeSourceDigest: sourceProofDigestSchema,
    afterSourceDigest: sourceProofDigestSchema,
  }),
]);

export const canonicalSourceManifestSchema = catalogObject({
  organizationId: z.string(), projectId: z.string(), bindingId: z.string(), definitionId: z.string(),
  projectValueId: z.string(), sourcePinId: z.string(), sourceOccurrenceId: z.string(),
  configSetId: z.string(), configRevisionId: z.string(), fileId: z.string(), fileVersionId: z.string(),
  format: closedEnum(["dts", "json"]),
  valueState: closedEnum(["present", "deleted"]),
  baseSourcePinId: z.string().min(1).nullable(), deleteRequestId: z.string().min(1).nullable(),
  deleteProof: sourceDeleteProofSchema.nullable(),
  logicalNodeId: z.string().nullable(), configurationInstanceId: z.string().nullable(),
  configurationSchemaSubjectId: z.string().nullable(), rootPointer: z.string().nullable(),
  entryFile: z.string().nullable(), includeSearchPaths: z.array(z.string()), overlayOrder: z.array(z.string()),
  preprocessing: dtsPreprocessingReceiptSchema.optional(),
  declaredBuildInputs: dtsBuildInputsSchema.optional(),
  locator: z.union([
    catalogObject({ kind: z.literal("json-pointer"), pointer: z.string() }),
    catalogObject({ kind: z.literal("dts-property"), propertyOccurrenceId: z.string(), nodeOccurrenceId: z.string(),
      fileVersionId: z.string(), propertyName: z.string() }),
    catalogObject({ kind: z.literal("dts-delete"), nodeOccurrenceId: z.string(), fileVersionId: z.string(), propertyName: z.string() }),
    catalogObject({ kind: z.literal("dts-source-absence"), basePropertyOccurrenceId: z.string().min(1),
      baseNodeOccurrenceId: z.string().min(1), baseFileVersionId: z.string().min(1), fileVersionId: z.string().min(1),
      propertyName: z.string().min(1), logicalNodeId: z.string().min(1) }),
    catalogObject({ kind: z.literal("json-delete"), rootPointer: z.string(), pointer: z.string(),
      parentPointer: z.string(), memberKey: z.string(), fileVersionId: z.string() }),
  ]),
  members: z.array(catalogObject({
    memberId: z.string(), fileId: z.string(), fileVersionId: z.string(), sourceName: z.string().min(1),
    format: closedEnum(["dts", "json"]), role: z.string(), sortOrder: z.number().int(),
    checksum: z.string(), sizeBytes: z.number().int().nonnegative()
  }))
}).superRefine((manifest, context) => {
  const deleted = manifest.valueState === "deleted";
  const wholeSourceAbsence = deleted && manifest.format === "dts" && manifest.locator.kind === "dts-source-absence";
  const expectedKind = wholeSourceAbsence ? "dts-source-absence" : deleted ? `${manifest.format}-delete` : manifest.format === "dts" ? "dts-property" : "json-pointer";
  const expectedProofKind = wholeSourceAbsence ? "dts-source-absence-v1" : `${manifest.format}-delete-v1`;
  if (manifest.locator.kind !== expectedKind || (deleted
    ? !manifest.baseSourcePinId || !manifest.deleteRequestId || manifest.deleteProof?.kind !== expectedProofKind
    : manifest.baseSourcePinId !== null || manifest.deleteRequestId !== null || manifest.deleteProof !== null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Source value state must match its exact pin and deletion proof." });
  }
  const locator = manifest.locator;
  const proof = manifest.deleteProof;
  if (locator.kind === "dts-source-absence" && (locator.fileVersionId !== manifest.fileVersionId
    || locator.logicalNodeId !== manifest.logicalNodeId)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Whole-source absence proof must match its file version and logical node." });
  }
  if (locator.kind === "dts-delete" && proof?.kind === "dts-delete-v1"
    && (locator.fileVersionId !== manifest.fileVersionId || locator.nodeOccurrenceId !== proof.nodeOccurrenceId
      || locator.propertyName !== proof.propertyName)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "DTS deletion proof must match its source locator." });
  }
  if (locator.kind === "json-delete" && proof?.kind === "json-delete-v1"
    && (locator.fileVersionId !== manifest.fileVersionId || locator.rootPointer !== manifest.rootPointer
      || locator.rootPointer !== proof.rootPointer || locator.pointer !== proof.pointer
      || locator.parentPointer !== proof.parentPointer || locator.memberKey !== proof.memberKey)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "JSON deletion proof must match its source locator." });
  }
});

export const catalogBindingExportDtoSchema = catalogObject({
  bindingId: z.string(),
  projectId: z.string(),
  definitionId: z.string(),
  definitionRevisionId: z.string(),
  catalogReleaseId: z.string(),
  configRevisionId: z.string(),
  currentValueId: z.string(),
  valueState: closedEnum(["present", "deleted"]),
  configSetId: z.string(),
  sourceRef: z.string(),
  files: z.array(catalogBindingExportFileSchema),
  manifest: canonicalSourceManifestSchema
}).superRefine((item, context) => {
  if (item.valueState !== item.manifest.valueState) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Export state must match its source manifest." });
  }
});

export const catalogBindingExportResponseSchema = itemEnvelopeSchema(
  catalogBindingExportDtoSchema
).superRefine(rejectLegacySpecKeys);

export const projectValueDraftListResponseSchema = catalogObject({
  items: z.array(catalogBindingDraftDtoSchema)
});

export const catalogValueChangeRequestDtoSchema = catalogObject({
  id: z.string(),
  projectId: z.string(),
  draftId: z.string().nullable(),
  bindingId: z.string(),
  definitionId: z.string(),
  effectiveRevisionId: z.string(),
  status: closedEnum(["pending", "approved", "rejected", "withdrawn"]),
  action: closedEnum(["set", "delete"]),
  targetValue: z.string(),
  sourceFormat: closedEnum(["dts", "json"]),
  sourceTarget: catalogObject({ format: z.literal("json"),sourceText: z.string() }).optional(),
  baseRevisionId: z.string(), baseCurrentValueId: z.string(),
  reason: z.string(),
  submitterUserId: z.string().nullable(),
  assignedToUserId: z.string().nullable(),
  reviewerUserId: z.string().nullable(),
  submitterName: z.string().nullable().optional(),
  assignedToName: z.string().nullable().optional(),
  reviewerName: z.string().nullable().optional(),
  reviewerNote: z.string().nullable(),
  appliedValueId: z.string().nullable(),
  applyOutcome: closedEnum(["committed", "replayed"]).nullable(),
  sourcePinId: z.string().nullable(), candidateId: z.string().nullable(),
  appliedSourceResult: z.record(z.string(), z.unknown()).nullable(),
  createdAt: z.string(),
  updatedAt: z.string()
}).superRefine((request, context) => {
  if (request.action === "delete" && (request.targetValue !== "" || request.sourceTarget !== undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "A property deletion has no replacement target." });
  }
});

export const catalogValueChangeRequestResponseSchema = itemEnvelopeSchema(
  catalogValueChangeRequestDtoSchema
).superRefine(rejectLegacySpecKeys);
export const catalogValueChangeRequestListResponseSchema = catalogObject({
  items: z.array(catalogValueChangeRequestDtoSchema)
});
export const catalogBatchCompositionProofSchema = catalogObject({
    kind: z.literal("canonical-batch-draft-composition"),
    organizationId: z.string(), projectId: z.string(), format: closedEnum(["json", "dts"]),
    fileId: z.string(), baseVersionId: z.string(), configSetId: z.string(),
    cohortProofToken: z.string(),
    uploadCandidateId: z.string(), composedCandidateId: z.string(),
    uploadObject: catalogObject({ storageKey: z.string(), sha256: z.string().regex(/^[0-9a-f]{64}$/),
      sizeBytes: z.number().int().nonnegative(), proofToken: z.string() }),
    composedObject: catalogObject({ storageKey: z.string(), sha256: z.string().regex(/^[0-9a-f]{64}$/),
      sizeBytes: z.number().int().nonnegative(), proofToken: z.string() }),
    batchProofDigest: z.string().regex(/^[0-9a-f]{64}$/),
    draftImpactDigest: z.string().regex(/^[0-9a-f]{64}$/),
    decisionProofDigest: z.string().regex(/^[0-9a-f]{64}$/),
    members: canonicalBatchRollbackPrepareResponseSchema.shape.item.shape.members,
    cohort: canonicalBatchRollbackPrepareResponseSchema.shape.item.shape.cohort,
    targetDecisions: z.array(catalogObject({
      ordinal: z.number().int().nonnegative(), bindingId: z.string(),
      choice: closedEnum(["file", "draft"]),
      action: closedEnum(["set", "delete"]), locator: z.record(z.string(), z.unknown()),
      targetValue: z.unknown(), targetText: z.string().nullable(),
      draft: catalogObject({ id: z.string(), authorUserId: z.string().nullable(),
        frozenFingerprint: z.string().regex(/^[0-9a-f]{64}$/), baseCurrentValueId: z.string(),
        sourcePinId: z.string().nullable(), configRevisionId: z.string(),
        candidateStorageKey: z.string(), candidateSha256: z.string().regex(/^[0-9a-f]{64}$/),
        candidateSizeBytes: z.number().int().nonnegative() }).nullable()
    })).min(2)
});
const catalogBatchDraftImpactSchema = z.array(catalogObject({
  ordinal: z.number().int().nonnegative(), bindingId: z.string(),
  role: closedEnum(["target", "sibling"]), decision: closedEnum(["file", "draft", "re-pin"]),
  selectedDraftId: z.string().optional(),
  baseCurrentValueId: z.string(), sourcePinId: z.string(), configRevisionId: z.string(),
  drafts: z.array(catalogObject({
    draftId: z.string(), authorUserId: z.string().nullable(), reason: z.string(),
    action: closedEnum(["set", "delete"]), targetValue: z.unknown(),
    baseCurrentValueId: z.string(), sourcePinId: z.string().nullable(), configRevisionId: z.string(),
    currentlyStale: z.boolean(), expectedEffect: z.literal("preserved-stale"),
    frozenFingerprint: z.string().regex(/^[0-9a-f]{64}$/)
  }))
}));
export const catalogBatchValueChangeRequestDtoSchema = catalogObject({
  id: z.string(), projectId: z.string(), candidateId: z.string(),
  batchProofDigest: z.string().regex(/^[0-9a-f]{64}$/), cohortCount: z.number().int().positive(),
  draftImpactDigest: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  uploadCandidateId: z.string().nullable(),
  decisionProofDigest: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  compositionProof: catalogBatchCompositionProofSchema.nullable(),
  draftImpact: catalogBatchDraftImpactSchema.nullable(),
  status: closedEnum(["pending", "approved", "rejected", "withdrawn"]), reason: z.string(),
  submitterUserId: z.string().nullable(), assignedToUserId: z.string().nullable(),
  reviewerUserId: z.string().nullable(), reviewerNote: z.string().nullable(),
  submitterName: z.string().nullable().optional(), assignedToName: z.string().nullable().optional(),
  reviewerName: z.string().nullable().optional(),
  sourceProofToken: z.string(), cohortProofToken: z.string(),
  fileId: z.string(), baseVersionId: z.string(), configSetId: z.string(),
  appliedAt: z.string().nullable(), appliedAuditRef: z.string().nullable(),
  createdAt: z.string().optional(), updatedAt: z.string().optional(),
  targets: z.array(catalogObject({
    ordinal: z.number().int().nonnegative(), draftId: z.string().nullable(),
    decision: closedEnum(["file", "draft", "unverified-draft"]),
    bindingId: z.string(), definitionId: z.string(), definitionRevisionId: z.string(),
    catalogReleaseId: z.string(), baseCurrentValueId: z.string(),
    configRevisionId: z.string(), sourceRef: z.string(), sourcePinId: z.string(),
    action: closedEnum(["set", "delete"]), targetValue: z.unknown(), targetText: z.string().nullable(),
    appliedValueId: z.string().nullable(), appliedHistoryEventId: z.string().nullable(),
    appliedSourcePinId: z.string().nullable(), appliedFileVersionId: z.string().nullable()
  })).min(2)
});
export const catalogBatchValueChangeRequestResponseSchema = itemEnvelopeSchema(catalogBatchValueChangeRequestDtoSchema);
export const catalogBatchValueChangeRequestListResponseSchema = catalogObject({
  items: z.array(catalogBatchValueChangeRequestDtoSchema)
});
export const catalogMemberRemovalProofSchema = catalogObject({
  kind: z.literal("canonical-member-removal"),
  organizationId: z.string(), projectId: z.string(), configSetId: z.string(),
  fileId: z.string(), fileVersionId: z.string(), configRevisionId: z.string(),
  members: z.array(catalogObject({
    fileId: z.string(), fileVersionId: z.string(), sourceName: z.string(),
    format: z.literal("json"), role: z.string(), sortOrder: z.number().int(),
    checksum: z.string(), sizeBytes: z.number().nonnegative()
  })).min(2),
  cohort: z.array(catalogObject({
    bindingId: z.string(), oldValueId: z.string(), sourcePinId: z.string(),
    sourceOccurrenceId: z.string(), definitionId: z.string(), effectiveRevisionId: z.string(),
    catalogReleaseId: z.string(), fileId: z.string(), fileVersionId: z.string(),
    locator: z.record(z.string(), z.unknown()), valueDigest: z.string()
  })).min(2),
  proofDigest: z.string().regex(/^[0-9a-f]{64}$/)
});
export const catalogMemberRemovalRequestDtoSchema = catalogObject({
  id: z.string(), projectId: z.string(), configSetId: z.string(),
  fileId: z.string(), fileVersionId: z.string(), proofDigest: z.string().regex(/^[0-9a-f]{64}$/),
  frozenProof: catalogMemberRemovalProofSchema,
  status: closedEnum(["pending", "approved", "rejected", "withdrawn"]),
  reason: z.string(), submitterUserId: z.string(), assignedToUserId: z.string(),
  reviewerUserId: z.string().nullable(), reviewerNote: z.string().nullable(),
  submitterName: z.string().nullable().optional(), assignedToName: z.string().nullable().optional(),
  reviewerName: z.string().nullable().optional(),
  appliedSourceResult: catalogObject({
    tombstoneId: z.string(), successorConfigRevisionId: z.string()
  }).nullable(),
  createdAt: z.string(), updatedAt: z.string()
});
export const catalogMemberRemovalRequestResponseSchema = itemEnvelopeSchema(catalogMemberRemovalRequestDtoSchema);
export const catalogMemberRemovalRequestListResponseSchema = catalogObject({
  items: z.array(catalogMemberRemovalRequestDtoSchema)
});
export const catalogValueChangeReviewResponseSchema = itemEnvelopeSchema(z.union([
  catalogValueChangeRequestDtoSchema, catalogBatchValueChangeRequestDtoSchema,
  catalogMemberRemovalRequestDtoSchema
]));
export const catalogValueChangeWithdrawalResponseSchema = itemEnvelopeSchema(z.union([
  catalogValueChangeRequestDtoSchema, catalogBatchValueChangeRequestDtoSchema,
  catalogMemberRemovalRequestDtoSchema
]));
const catalogValueChangeSourceBindingSchema = catalogObject({
  bindingId: z.string(),oldValueId: z.string(),sourcePinId: z.string(),sourceOccurrenceId: z.string(),
  definitionId: z.string(),effectiveRevisionId: z.string(),catalogReleaseId: z.string(),
  locator: z.record(z.string(),z.unknown()),valueKind: z.string(),valueDigest: z.string(),configSetId: z.string()
});
const catalogSingleValueChangeSourceDiffSchema = catalogObject({
  requestId: z.string(),bindingId: z.string(),format: closedEnum(["dts", "json"]),sourceName: z.string(),
  sourcePinId: z.string(),candidateId: z.string(),baseDigest: z.string(),proposedDigest: z.string(),diffDigest: z.string(),
  before: z.string(),after: z.string(),
  targetIdentity: catalogObject({ path: z.string(), beforeText: z.string() }).optional(),
  bindings: z.array(catalogValueChangeSourceBindingSchema)
});
const catalogBatchValueChangeSourceDiffSchema = catalogObject({
  kind: z.literal("batch"), requestId: z.string(), candidateId: z.string(),
  uploadCandidateId: z.string().nullable(), decisionProofDigest: z.string().nullable(),
  batchProofDigest: z.string().regex(/^[0-9a-f]{64}$/), format: closedEnum(["json", "dts"]),
  sourceName: z.string(), baseDigest: z.string(), proposedDigest: z.string(), diffDigest: z.string(),
  before: z.string(), after: z.string(), bindings: z.array(catalogValueChangeSourceBindingSchema),
  uploadAfter: z.string().nullable().optional(),
  draftImpact: catalogBatchDraftImpactSchema.nullable().optional(),
  targets: z.array(catalogObject({
    ordinal: z.number().int().nonnegative(), bindingId: z.string(), sourcePinId: z.string(),
    action: closedEnum(["set", "delete"]), beforeText: z.string(), afterText: z.string().optional(),
    path: z.string().optional(),
    decision: closedEnum(["file", "draft"]), draftId: z.string().nullable()
  })).min(2)
});
export const catalogValueChangeSourceDiffResponseSchema = itemEnvelopeSchema(z.union([
  catalogSingleValueChangeSourceDiffSchema, catalogBatchValueChangeSourceDiffSchema
]));
export const catalogRegisterConfigurationInstancesRequestSchema = catalogObject({
  configSetId: z.string().min(1),
  fileVersionId: z.string().min(1),
  configurationSchemaId: z.string().min(1),
  rootPointer: z.string(),
  mappings: z.array(catalogObject({
    definitionId: z.string().min(1),
    pointer: z.string()
  })).min(1)
});
export const catalogSubmitValueChangeRequestSchema = catalogObject({
  assignedToUserId: z.string().nullable().optional()
});
export const catalogSubmitMemberRemovalRequestSchema = catalogObject({
  configSetId: z.string().min(1), fileId: z.string().min(1),
  reason: z.string().trim().min(1), assignedToUserId: z.string().min(1)
});
export const catalogSubmitBatchValueChangeRequestSchema = catalogObject({
  candidateId: z.string().min(1), expectedProofToken: z.string().min(1),
  reason: z.string().trim().min(1), assignedToUserId: z.string().min(1),
  selectedDrafts: z.array(catalogObject({ bindingId: z.string().min(1), draftId: z.string().min(1) })).optional(),
  targetDecisions: z.array(catalogObject({ bindingId: z.string().min(1),
    choice: closedEnum(["file", "draft"]), draftId: z.string().min(1).optional(),
    expectedConflictProofs: z.array(catalogObject({ draftId: z.string().min(1),
      decisionProofDigest: z.string().regex(/^[0-9a-f]{64}$/) })).optional() })).optional()
});
export const catalogReviewMemberRemovalRequestSchema = catalogObject({
  decision: closedEnum(["approve", "reject"]),
  note: z.string().nullable().optional(),
  memberProofDigest: z.string().regex(/^[0-9a-f]{64}$/)
});
export const catalogReviewValueChangeRequestSchema = catalogObject({
  decision: closedEnum(["approve", "reject"]),
  note: z.string().nullable().optional(),
  batchProofDigest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  draftImpactDigest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  decisionProofDigest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  memberProofDigest: z.string().regex(/^[0-9a-f]{64}$/).optional()
});

export const catalogCreateNodeEnablementDraftRequestSchema = catalogObject({
  logicalNodeId: z.string(),
  definitionId: z.string(),
  effectiveRevisionId: z.string(),
  enabled: z.boolean(),
  reason: z.string()
});
export const catalogNodeEnablementDraftDtoSchema = catalogObject({
  id: z.string(),
  logicalNodeId: z.string(),
  definitionId: z.string(),
  effectiveRevisionId: z.string(),
  enabled: z.boolean()
});

export const catalogDocumentResponseSchema = z.union([
  itemEnvelopeSchema(catalogDocumentDtoSchema),
  catalogObject({ item: z.null(), publicationState: z.literal("unpublished") }),
]).superRefine(rejectLegacySpecKeys);
export const catalogRevisionDocumentResponseSchema = itemEnvelopeSchema(catalogObject({
  document: z.string(), skipped: z.array(catalogObject({ id: z.string(), reason: z.enum([
    "retired", "deprecated", "not-visible", "unknown", "documentation-not-expressible", "not-round-trippable"
  ]) }))
}));
export const catalogSubjectListResponseSchema = catalogItemsEnvelopeSchema(catalogSubjectDtoSchema);
export const catalogSubjectResponseSchema = itemEnvelopeSchema(catalogSubjectDtoSchema).superRefine(
  rejectLegacySpecKeys
);
export const catalogDefinitionListResponseSchema = catalogItemsEnvelopeSchema(catalogDefinitionDtoSchema);
export const catalogDefinitionResponseSchema = itemEnvelopeSchema(catalogDefinitionDtoSchema).superRefine(
  rejectLegacySpecKeys
);
export const catalogDefinitionRevisionListResponseSchema = catalogItemsEnvelopeSchema(
  catalogDefinitionRevisionDtoSchema
);
export const catalogDefinitionRevisionResponseSchema = itemEnvelopeSchema(
  catalogDefinitionRevisionDtoSchema
).superRefine(rejectLegacySpecKeys);
export const catalogDefinitionTimelineResponseSchema = catalogItemsEnvelopeSchema(
  catalogTimelineFactDtoSchema
);
export const catalogRegistrationListResponseSchema = catalogItemsEnvelopeSchema(
  catalogRegistrationDtoSchema
);
export const catalogRegistrationResponseSchema = itemEnvelopeSchema(catalogRegistrationDtoSchema).superRefine(
  rejectLegacySpecKeys
);
export const catalogPlacementResponseSchema = itemEnvelopeSchema(catalogPlacementDtoSchema).superRefine(
  rejectLegacySpecKeys
);
export const catalogObservationListResponseSchema = catalogItemsEnvelopeSchema(catalogObservationDtoSchema);
export const catalogDriverCompatibleDiscoveryResponseSchema = z.union([
  catalogObject({
    status: z.literal("unavailable"),
    reason: closedEnum(["catalog-unavailable", "release-drift", "review-evidence-limit", "review-evidence-invalid"])
  }),
  catalogObject({
    status: z.literal("ready"),
    catalogRelease: catalogReleasePinSchema,
    matcherRevision: z.string(),
    items: z.array(catalogObject({
      observationId: z.string(), projectId: z.string(), logicalNodeId: z.string(),
      configRevisionId: z.string(), observedCatalogReleaseId: z.string(),
      observedMatcherRevision: z.string(),
      source: z.union([
        catalogObject({status: z.literal("unavailable"), reason: z.string()}),
        catalogObject({status: z.literal("historical"), currentConfigRevisionId: z.string(),
          historicalCompatibles: z.array(z.string())}),
        catalogObject({status: z.literal("current"), configSetId: z.string(), sourceName: z.string(),
          fileVersionId: z.string(), sourceDigest: z.string(), revisionDigest: z.string(),
          location:catalogObject({fileId:z.string(),nodeLocator:z.string(),line:z.number().int().positive()}).optional()})
      ]),
      compatibles: z.array(catalogObject({
        compatible: z.string().refine(value => parseCanonicalCompatibleSelector(value).ok),
        candidate: z.union([
          catalogObject({kind: z.literal("recognized"), subjectId: z.string(), registrationId: z.string().nullable()}),
          catalogObject({kind: z.literal("review-required"),
            reason: closedEnum(["unknown", "ambiguous", "retired"]),
            reviewItemIds: z.array(z.string()).nullable()})
        ])
      }))
    })),
    nextCursor: z.string().nullable(), ignoredReviewItemCount: z.number().int().nonnegative().nullable(),
    emptyReason: z.literal("no-observations").optional()
  })
]);
export const catalogObservationResponseSchema = itemEnvelopeSchema(catalogObservationDtoSchema).superRefine(
  rejectLegacySpecKeys
);
export const catalogReviewItemListResponseSchema = catalogItemsEnvelopeSchema(catalogReviewItemDtoSchema);
export const catalogReviewItemResponseSchema = itemEnvelopeSchema(catalogReviewItemDtoSchema).superRefine(
  rejectLegacySpecKeys
);
export const catalogReviewResolutionResponseSchema = itemEnvelopeSchema(
  catalogReviewResolutionDtoSchema
).superRefine(rejectLegacySpecKeys);
export const catalogProposalListResponseSchema = catalogItemsEnvelopeSchema(catalogProposalDtoSchema);
export const catalogProposalResponseSchema = itemEnvelopeSchema(catalogProposalDtoSchema).superRefine(
  rejectLegacySpecKeys
);
export const catalogPublicationCandidateResponseSchema = itemEnvelopeSchema(
  catalogPublicationCandidateDtoSchema
).superRefine(rejectLegacySpecKeys);
const catalogMarkdownSubjectMatchSchema = catalogObject({
  subjectId: z.string(), canonicalName: z.string(),
  source: z.enum(["catalog-primary", "catalog-alias", "organization-compatible"]),
});
export const catalogMarkdownImportResponseSchema = itemEnvelopeSchema(catalogObject({
  candidate: catalogPublicationCandidateDtoSchema.nullable(),
  noChange: z.boolean(),
  placementHints: z.array(catalogObject({ fileName: z.string().optional(), kind: z.string(), selector: z.string(), subjectId: z.string().optional(),
    categoryPath: z.string().optional(), displayAlias: z.string().optional(), line: z.number().int().positive(),
    warnings: z.array(catalogObject({ message: z.string(), line: z.number().int().positive() })) })),
  entries: z.array(catalogObject({
    fileName: z.string().optional(),
    subjectHeading: z.string(), definitionHeading: z.string(),
    selector: z.string(), propertyKey: z.string(), displayName: z.string(),
    match: catalogMarkdownSubjectMatchSchema.optional(),
    matchCandidates: z.array(catalogMarkdownSubjectMatchSchema).optional(),
    outcome: z.enum(["create", "revise", "skip", "conflict", "error"]),
    revisionClass: z.enum(["documentation", "semantic"]).optional(),
    riskClass: z.enum(["low", "high"]).optional(),
    usageSummary: catalogObject({ policyCount: z.number().int().nonnegative().nullable(), projectCount: z.number().int().nonnegative(), currentValueCount: z.number().int().nonnegative() }).optional(),
    diffs: z.array(catalogObject({ field: z.string(), oldValue: catalogJsonValueSchema, newValue: catalogJsonValueSchema })).optional(),
    diagnostics: z.array(catalogObject({
      subjectHeading: z.string(), definitionHeading: z.string(), field: z.string(), message: z.string(),
      line: z.number().int().positive()
    }))
  })),
  source: catalogObject({ fileName: z.string(), sha256: z.string(), parserVersion: z.string(),
    files: z.array(catalogObject({ fileName: z.string(), sha256: z.string() })).optional() })
}));
export const catalogClaimedOwnersResponseSchema = itemEnvelopeSchema(catalogObject({
  candidate: catalogPublicationCandidateDtoSchema.nullable(), noChange: z.boolean()
}));
export const catalogPublicationPreviewResponseSchema = z.union([
  catalogPublicationCandidateResponseSchema, catalogMarkdownImportResponseSchema, catalogClaimedOwnersResponseSchema
]);
export const catalogPublicationJobResponseSchema = itemEnvelopeSchema(
  catalogPublicationJobDtoSchema
).superRefine(rejectLegacySpecKeys);
export const catalogPublicationJobListResponseSchema = catalogItemsEnvelopeSchema(
  catalogPublicationJobDtoSchema
);
export const catalogPublicationSurfaceResponseSchema = itemEnvelopeSchema(
  catalogPublicationSurfaceDtoSchema
).superRefine(rejectLegacySpecKeys);
export const catalogLegacyIdentifierResponseSchema = itemEnvelopeSchema(
  catalogLegacyIdentifierDtoSchema
).superRefine(rejectLegacySpecKeys);
export const projectParameterBindingListResponseSchema = catalogItemsEnvelopeSchema(
  catalogProjectBindingDtoSchema
);
export const bindingHistoryListResponseSchema = catalogObject({
  items: z.array(catalogBindingHistoryEntryDtoSchema)
});
export const bindingCompareListResponseSchema = catalogObject({
  items: z.array(catalogBindingCompareEntryDtoSchema)
});
export const bindingDraftResponseSchema = itemEnvelopeSchema(catalogBindingDraftDtoSchema).superRefine(
  rejectLegacySpecKeys
);
export const nodeEnablementDraftResponseSchema = itemEnvelopeSchema(
  catalogNodeEnablementDraftDtoSchema
).superRefine(rejectLegacySpecKeys);

export const catalogProposalUnavailableResponseSchema = z.object({
  error: z.object({
    code: z.literal("SERVICE_UNAVAILABLE"),
    message: z.string(),
    requestId: z.string(),
    details: z.union([
      z.object({ reason: z.literal("catalog-not-ready"), retryable: z.literal(true) }).passthrough(),
      z.object({ reason: z.literal("proposal-replay-unavailable"), retryable: z.literal(false) }).passthrough()
    ])
  })
});

// ---------------------------------------------------------------------------
// Definition identity correction migration (#847 decisions 12-17, S2).
// One high-level governance contract: preview, create, read, continue, list.
// It coordinates the existing authoring/publication/binding/value/audit
// capabilities and never authors Catalog truth directly.
// ---------------------------------------------------------------------------

export const catalogReplacementStatusSchema = z.enum([
  "pending",
  "executing",
  "completed",
  "blocked",
  "failed"
]);

export const catalogReplacementProjectStatusSchema = z.enum([
  "completed",
  "blocked",
  "failed",
  "pending"
]);

export const catalogReplacementIdentitySchema = catalogObject({
  definitionId: z.string(),
  subjectId: z.string(),
  subjectName: z.string(),
  propertyKey: z.string(),
  revisionId: z.string()
});

export const catalogReplacementProjectDtoSchema = catalogObject({
  projectId: z.string(),
  projectName: z.string(),
  status: catalogReplacementProjectStatusSchema,
  blockerReason: z.string().nullable(),
  oldBindingId: z.string(),
  oldValueId: z.string(),
  newBindingId: z.string().nullable(),
  newValueId: z.string().nullable(),
  valueKind: z.string(),
  compatible: z.boolean(),
  attemptCount: z.number().int().nonnegative(),
  registrationRequired: z.boolean(),
  mergeConflict: catalogObject({
    targetBindingId: z.string(),
    targetValueId: z.string(),
    sourceRevisionId: z.string(),
    targetRevisionId: z.string(),
    sourceValue: catalogJsonValueSchema,
    targetValue: catalogJsonValueSchema,
    choice: z.enum(["source", "target"]).nullable(),
    targetUpdateRequired: z.boolean().optional()
  }).optional()
});

export const catalogReplacementPreviewRequestSchema = catalogObject({
  oldDefinitionId: z.string(),
  newSubjectId: z.string(),
  newPropertyKey: z.string(),
  displayName: z.string(),
  documentation: z.string(),
  description: z.string().max(512).optional(),
  unit: z.string().min(1).max(32).optional(),
  valueSchema: catalogSupportedValueSchemaSchema,
  examples: z.array(catalogJsonValueSchema).optional(),
  dtsExamples: z.array(z.string()).optional(),
  supportsDtsHotReload: z.boolean().optional(),
  projectIds: z.array(z.string()).max(200),
  mergeIntoDefinitionId: z.string().min(1).optional(),
  mergeChoices: z.record(z.string(), z.enum(["source", "target"])).optional(),
  reason: z.string().min(1).max(512)
});

export const catalogCreateReplacementRequestSchema = catalogObject({
  previewId: z.string(),
  previewFingerprint: z.string(),
  idempotencyKey: z.string().min(1),
  confirmationNote: z.string().max(512).optional()
});

export const catalogContinueReplacementRequestSchema = catalogObject({
  idempotencyKey: z.string().min(1),
  projectIds: z.array(z.string()).min(1).max(200).optional(),
  reason: z.string().max(512).optional()
});

export const catalogReplacementDtoSchema = catalogObject({
  id: z.string(),
  status: catalogReplacementStatusSchema,
  organizationId: z.string(),
  oldIdentity: catalogReplacementIdentitySchema,
  newIdentity: catalogReplacementIdentitySchema,
  previewFingerprint: z.string(),
  catalogReleaseId: z.string(),
  candidateId: z.string().nullable(),
  publicationJobId: z.string().nullable(),
  authorizationId: z.string().nullable(),
  reason: z.string(),
  etag: z.string(),
  version: z.number().int().positive(),
  projects: z.array(catalogReplacementProjectDtoSchema),
  retirementEvidence: catalogObject({
    scope: z.literal("platform"),
    remainingCurrentReferenceCount: z.number().int().nonnegative(),
    authoritative: z.literal(true)
  }).optional(),
  createdAt: z.string()
});

export const catalogReplacementPreviewDtoSchema = catalogObject({
  previewId: z.string(),
  previewFingerprint: z.string(),
  organizationId: z.string(),
  oldIdentity: catalogReplacementIdentitySchema,
  newIdentity: catalogReplacementIdentitySchema,
  catalogReleaseId: z.string(),
  publicationCandidateId: z.string().optional(),
  impact: catalogObject({
    selectedProjectCount: z.number().int().nonnegative(),
    compatibleProjectCount: z.number().int().nonnegative(),
    blockedProjectCount: z.number().int().nonnegative(),
    coupledDefinitionCount: z.number().int().nonnegative(),
    sourceFormatSupported: z.boolean(),
    oldDefinitionLifecycle: catalogDefinitionLifecycleSchema,
    oldDefinitionCurrentReferenceCount: z.number().int().nonnegative(),
    targetRegistrationRequired: z.boolean()
  }),
  blockers: z.array(z.string()),
  projects: z.array(catalogReplacementProjectDtoSchema),
  remainingProjects: z.array(catalogObject({ id: z.string(), name: z.string() })).optional(),
  merge: catalogObject({
    source: catalogObject({ valueType: z.string().nullable(), unit: z.string().nullable() }),
    target: catalogObject({ valueType: z.string().nullable(), unit: z.string().nullable() })
  }).optional(),
  expiresAt: z.string().nullable()
});

export const catalogReplacementResponseSchema = itemEnvelopeSchema(
  catalogReplacementDtoSchema
).superRefine(rejectLegacySpecKeys);
export const catalogReplacementPreviewResponseSchema = itemEnvelopeSchema(
  catalogReplacementPreviewDtoSchema
).superRefine(rejectLegacySpecKeys);
export const catalogReplacementListResponseSchema = catalogItemsEnvelopeSchema(
  catalogReplacementDtoSchema
);



export const projectValueDraftRemovedResponseSchema = itemEnvelopeSchema(
  catalogObject({ id: z.string() })
);

export const parameterCatalogDtoSchemaCatalog = {
  ModuleStructureExport: moduleStructureExportSchema,
  ModuleStructurePreviewRequest: moduleStructurePreviewRequestSchema,
  ModuleStructurePreviewResponse: moduleStructurePreviewResponseSchema,
  ModuleStructureApplyRequest: moduleStructureApplyRequestSchema,
  ModuleStructureReceipt: moduleStructureReceiptSchema,
  CatalogLegacySpecListResponse: catalogLegacySpecListResponseSchema,
  CatalogLegacySpecResponse: catalogLegacySpecResponseSchema,
  CatalogProposalUnavailableResponse: catalogProposalUnavailableResponseSchema,
  CatalogDocumentResponse: catalogDocumentResponseSchema,
  CatalogRevisionDocumentResponse: catalogRevisionDocumentResponseSchema,
  CatalogSubjectListResponse: catalogSubjectListResponseSchema,
  CatalogSubjectResponse: catalogSubjectResponseSchema,
  CatalogDefinitionListResponse: catalogDefinitionListResponseSchema,
  CatalogDefinitionResponse: catalogDefinitionResponseSchema,
  CatalogProjectConfigurationsResponse: catalogProjectConfigurationsResponseSchema,
  CatalogDefinitionRevisionListResponse: catalogDefinitionRevisionListResponseSchema,
  CatalogDefinitionRevisionResponse: catalogDefinitionRevisionResponseSchema,
  CatalogDefinitionTimelineResponse: catalogDefinitionTimelineResponseSchema,
  CatalogRegistrationListResponse: catalogRegistrationListResponseSchema,
  CatalogRegisterSubjectRequest: catalogRegisterSubjectRequestSchema,
  CatalogBatchRegistrationRequest: catalogBatchRegistrationRequestSchema,
  CatalogBatchRegistrationResponse: catalogBatchRegistrationResponseSchema,
  CatalogBatchRegistrationFailureResponse: catalogBatchRegistrationFailureResponseSchema,
  CatalogUnregisteredSubjectsResponse: catalogUnregisteredSubjectsResponseSchema,
  CatalogRegistrationResponse: catalogRegistrationResponseSchema,
  CatalogRetireRegistrationRequest: catalogRetireRegistrationRequestSchema,
  CatalogRestoreRegistrationRequest: catalogRestoreRegistrationRequestSchema,
  CatalogChangeRegistrationOwnerRequest: catalogChangeRegistrationOwnerRequestSchema,
  CatalogPlacementResponse: catalogPlacementResponseSchema,
  CatalogRegistrationRecognitionUpdate: catalogRegistrationRecognitionUpdateSchema,
  CatalogRegistrationRecognitionResponse: catalogRegistrationRecognitionResponseSchema,
  CatalogUpdatePlacementRequest: catalogUpdatePlacementRequestSchema,
  CatalogObservationListResponse: catalogObservationListResponseSchema,
  CatalogDriverCompatibleDiscoveryResponse: catalogDriverCompatibleDiscoveryResponseSchema,
  CatalogObservationResponse: catalogObservationResponseSchema,
  CatalogReviewItemListResponse: catalogReviewItemListResponseSchema,
  CatalogReviewItemResponse: catalogReviewItemResponseSchema,
  CatalogResolveReviewItemRequest: catalogResolveReviewItemRequestSchema,
  CatalogReviewResolutionResponse: catalogReviewResolutionResponseSchema,
  CatalogProposalListResponse: catalogProposalListResponseSchema,
  CatalogCreateProposalRequest: catalogCreateProposalRequestSchema,
  CatalogProposalResponse: catalogProposalResponseSchema,
  CatalogSubmitProposalRequest: catalogSubmitProposalRequestSchema,
  CatalogWithdrawProposalRequest: catalogWithdrawProposalRequestSchema,
  CatalogAcceptProposalRequest: catalogAcceptProposalRequestSchema,
  CatalogRejectProposalRequest: catalogRejectProposalRequestSchema,
  CatalogCreatePublicationCandidateRequest: catalogCreatePublicationCandidateRequestSchema,
  CatalogPublicationCandidateResponse: catalogPublicationCandidateResponseSchema,
  CatalogMarkdownImportResponse: catalogMarkdownImportResponseSchema,
  CatalogPublicationPreviewResponse: catalogPublicationPreviewResponseSchema,
  CatalogPublishPublicationCandidateRequest: catalogPublishPublicationCandidateRequestSchema,
  CatalogPublicationJobResponse: catalogPublicationJobResponseSchema,
  CatalogPublicationJobListResponse: catalogPublicationJobListResponseSchema,
  CatalogPublicationSurfaceResponse: catalogPublicationSurfaceResponseSchema,
  CatalogReplacementPreviewRequest: catalogReplacementPreviewRequestSchema,
  CatalogCreateReplacementRequest: catalogCreateReplacementRequestSchema,
  CatalogContinueReplacementRequest: catalogContinueReplacementRequestSchema,
  CatalogReplacementResponse: catalogReplacementResponseSchema,
  CatalogReplacementPreviewResponse: catalogReplacementPreviewResponseSchema,
  CatalogReplacementListResponse: catalogReplacementListResponseSchema,
  CatalogLegacyIdentifierResponse: catalogLegacyIdentifierResponseSchema,
  CatalogLegacyGoneResponse: catalogLegacyGoneResponseSchema,
  ProjectParameterBindingListResponse: projectParameterBindingListResponseSchema,
  ProjectValueDraftListResponse: projectValueDraftListResponseSchema,
  BindingChangeHistoryListResponse: catalogBindingChangeHistoryListResponseSchema,
  BindingExportResponse: catalogBindingExportResponseSchema,
  BindingExportRequest: catalogBindingExportDtoSchema,
  ValueChangeSourceDiffResponse: catalogValueChangeSourceDiffResponseSchema,
  RegisterConfigurationInstancesRequest: catalogRegisterConfigurationInstancesRequestSchema,
  ProjectValueDraftRemovedResponse: projectValueDraftRemovedResponseSchema,
  ProjectValueChangeRequestResponse: catalogValueChangeRequestResponseSchema,
  ProjectValueBatchChangeRequestResponse: catalogBatchValueChangeRequestResponseSchema,
  ProjectValueBatchChangeRequestListResponse: catalogBatchValueChangeRequestListResponseSchema,
  SubmitProjectValueBatchChangeRequest: catalogSubmitBatchValueChangeRequestSchema,
  MemberRemovalRequestResponse: catalogMemberRemovalRequestResponseSchema,
  MemberRemovalRequestListResponse: catalogMemberRemovalRequestListResponseSchema,
  SubmitMemberRemovalRequest: catalogSubmitMemberRemovalRequestSchema,
  ProjectValueChangeReviewResponse: catalogValueChangeReviewResponseSchema,
  ProjectValueChangeWithdrawalResponse: catalogValueChangeWithdrawalResponseSchema,
  ProjectValueChangeRequestListResponse: catalogValueChangeRequestListResponseSchema,
  SubmitProjectValueChangeRequest: catalogSubmitValueChangeRequestSchema,
  ReviewProjectValueChangeRequest: catalogReviewValueChangeRequestSchema,
  BindingHistoryListResponse: bindingHistoryListResponseSchema,
  BindingCompareListResponse: bindingCompareListResponseSchema,
  CreateBindingDraftRequest: catalogCreateBindingDraftRequestSchema,
  BindingDraftResponse: bindingDraftResponseSchema,
  CreateNodeEnablementDraftRequest: catalogCreateNodeEnablementDraftRequestSchema,
  NodeEnablementDraftResponse: nodeEnablementDraftResponseSchema
} as const;

const catalogReleaseRequestHeader = {
  name: CATALOG_RELEASE_HEADER,
  in: "header" as const,
  required: true,
  description: "Catalog release observed by the client."
};

const catalogIdempotencyHeader = {
  name: CATALOG_IDEMPOTENCY_HEADER,
  in: "header" as const,
  required: true,
  description: "Idempotency key for governance writes."
};

const catalogIfMatchHeader = {
  name: CATALOG_IF_MATCH_HEADER,
  in: "header" as const,
  required: true,
  description: "ETag of the mutable catalog resource."
};

const catalogReleaseResponseHeader = {
  name: CATALOG_RELEASE_HEADER,
  required: true,
  description: "Catalog release that produced this response."
};

const catalogEtagResponseHeader = {
  name: CATALOG_ETAG_HEADER,
  required: true,
  description: "Opaque ETag for If-Match on the next mutation."
};

const pageQueryParameters = [
  {
    name: "cursor",
    in: "query" as const,
    required: false,
    description: "Opaque catalog cursor bound to the release."
  },
  {
    name: "limit",
    in: "query" as const,
    required: false,
    schema: { type: "integer" as const },
    description: "Bounded page size."
  }
];

export const parameterCatalogCanonicalRoutes = [
  { id: "catalog.get", method: "GET", path: "/api/v2/catalog", module: "catalog", stability: "mvp" },
  { id: "catalog.exportRevisionDocument", method: "GET", path: "/api/v2/catalog/revision-document", module: "catalog", stability: "mvp" },
  { id: "catalog.listSubjects", method: "GET", path: "/api/v2/catalog/subjects", module: "catalog", stability: "mvp" },
  {
    id: "catalog.getSubject",
    method: "GET",
    path: "/api/v2/catalog/subjects/:subjectId",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.listSubjectDefinitions",
    method: "GET",
    path: "/api/v2/catalog/subjects/:subjectId/definitions",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.listDefinitions",
    method: "GET",
    path: "/api/v2/catalog/definitions",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.getDefinition",
    method: "GET",
    path: "/api/v2/catalog/definitions/:definitionId",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.getProjectConfigurations",
    method: "GET",
    path: "/api/v2/catalog/definitions/:definitionId/project-configurations",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.listDefinitionRevisions",
    method: "GET",
    path: "/api/v2/catalog/definitions/:definitionId/revisions",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.getDefinitionRevision",
    method: "GET",
    path: "/api/v2/catalog/definitions/:definitionId/revisions/:revisionId",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.listDefinitionTimeline",
    method: "GET",
    path: "/api/v2/catalog/definitions/:definitionId/timeline",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.listUnregisteredSubjects",
    method: "GET",
    path: "/api/v2/organizations/:organizationId/unregistered-subjects",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.createBatchRegistration",
    method: "POST",
    path: "/api/v2/organizations/:organizationId/subject-registrations/batch",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.listRegistrations",
    method: "GET",
    path: "/api/v2/organizations/:organizationId/subject-registrations",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.createRegistration",
    method: "POST",
    path: "/api/v2/organizations/:organizationId/subject-registrations",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.getRegistration",
    method: "GET",
    path: "/api/v2/organizations/:organizationId/subject-registrations/:registrationId",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.retireRegistration",
    method: "POST",
    path: "/api/v2/organizations/:organizationId/subject-registrations/:registrationId/retire",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.restoreRegistration",
    method: "POST",
    path: "/api/v2/organizations/:organizationId/subject-registrations/:registrationId/restore",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.changeRegistrationOwner",
    method: "PATCH",
    path: "/api/v2/organizations/:organizationId/subject-registrations/:registrationId/owner",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.getPlacement",
    method: "GET",
    path: "/api/v2/organizations/:organizationId/subject-registrations/:registrationId/placement",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.updatePlacement",
    method: "PATCH",
    path: "/api/v2/organizations/:organizationId/subject-registrations/:registrationId/placement",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.exportModuleStructure", method: "POST",
    path: "/api/v2/organizations/:organizationId/module-structure/exports",
    module: "catalog", stability: "mvp"
  },
  {
    id: "catalog.previewModuleStructure", method: "POST",
    path: "/api/v2/organizations/:organizationId/module-structure/previews",
    module: "catalog", stability: "mvp"
  },
  { id: "catalog.applyModuleStructure", method: "POST", path: "/api/v2/organizations/:organizationId/module-structure/applies", module: "catalog", stability: "mvp" },
  { id: "catalog.publishModuleStructureDrivers", method: "POST", path: "/api/v2/organizations/:organizationId/module-structure/driver-publications", module: "catalog", stability: "mvp" },
  {
    id: "catalog.getRegistrationRecognition", method: "GET",
    path: "/api/v2/organizations/:organizationId/subject-registrations/:registrationId/recognition",
    module: "catalog", stability: "mvp"
  },
  {
    id: "catalog.updateRegistrationRecognition", method: "PATCH",
    path: "/api/v2/organizations/:organizationId/subject-registrations/:registrationId/recognition",
    module: "catalog", stability: "mvp"
  },
  {
    id: "catalog.listObservations",
    method: "GET",
    path: "/api/v2/organizations/:organizationId/parameter-observations",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.getObservation",
    method: "GET",
    path: "/api/v2/organizations/:organizationId/parameter-observations/:observationId",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.listDriverCompatibleDiscovery",
    method: "GET",
    path: "/api/v2/organizations/:organizationId/driver-compatible-discovery",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.listReviewItems",
    method: "GET",
    path: "/api/v2/organizations/:organizationId/parameter-review-items",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.getReviewItem",
    method: "GET",
    path: "/api/v2/organizations/:organizationId/parameter-review-items/:reviewItemId",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.resolveReviewItem",
    method: "POST",
    path: "/api/v2/organizations/:organizationId/parameter-review-items/:reviewItemId/resolve",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.listProposals",
    method: "GET",
    path: "/api/v2/catalog/definition-proposals",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.createProposal",
    method: "POST",
    path: "/api/v2/catalog/definition-proposals",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.getProposal",
    method: "GET",
    path: "/api/v2/catalog/definition-proposals/:proposalId",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.submitProposal",
    method: "POST",
    path: "/api/v2/catalog/definition-proposals/:proposalId/submit",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.withdrawProposal",
    method: "POST",
    path: "/api/v2/catalog/definition-proposals/:proposalId/withdraw",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.acceptProposal",
    method: "POST",
    path: "/api/v2/catalog/definition-proposals/:proposalId/accept",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.rejectProposal",
    method: "POST",
    path: "/api/v2/catalog/definition-proposals/:proposalId/reject",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.createPublicationCandidate",
    method: "POST",
    path: "/api/v2/catalog/publication-candidates",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.getPublicationCandidate",
    method: "GET",
    path: "/api/v2/catalog/publication-candidates/:candidateId",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.publishPublicationCandidate",
    method: "POST",
    path: "/api/v2/catalog/publication-candidates/:candidateId/publish",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.getPublicationSurface",
    method: "GET",
    path: "/api/v2/catalog/publication-surface",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.listPublications",
    method: "GET",
    path: "/api/v2/catalog/publications",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.getPublication",
    method: "GET",
    path: "/api/v2/catalog/publications/:jobId",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.getLegacyIdentifier",
    method: "GET",
    path: "/api/v2/catalog/legacy-identifiers/:legacyType/:legacyId",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.previewDefinitionReplacement",
    method: "POST",
    path: "/api/v2/catalog/definition-replacements/preview",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.listDefinitionReplacements",
    method: "GET",
    path: "/api/v2/catalog/definition-replacements",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.createDefinitionReplacement",
    method: "POST",
    path: "/api/v2/catalog/definition-replacements",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.getDefinitionReplacement",
    method: "GET",
    path: "/api/v2/catalog/definition-replacements/:replacementId",
    module: "catalog",
    stability: "mvp"
  },
  {
    id: "catalog.continueDefinitionReplacement",
    method: "POST",
    path: "/api/v2/catalog/definition-replacements/:replacementId/continue",
    module: "catalog",
    stability: "mvp"
  }
] as const;

export type ParameterCatalogCanonicalRouteId =
  (typeof parameterCatalogCanonicalRoutes)[number]["id"];

export const parameterCatalogRouteGates: Record<
  ParameterCatalogCanonicalRouteId,
  readonly PcatApiGate[]
> = {
  "catalog.get": ["PCAT-API-01", "PCAT-API-11"],
  "catalog.exportRevisionDocument": ["PCAT-API-02", "PCAT-API-11"],
  "catalog.listSubjects": ["PCAT-API-02", "PCAT-API-11"],
  "catalog.getSubject": ["PCAT-API-02", "PCAT-API-11"],
  "catalog.listSubjectDefinitions": ["PCAT-API-02", "PCAT-API-11"],
  "catalog.listDefinitions": ["PCAT-API-02", "PCAT-API-11"],
  "catalog.getDefinition": ["PCAT-API-02", "PCAT-API-11"],
  "catalog.getProjectConfigurations": ["PCAT-API-02", "PCAT-API-11"],
  "catalog.listDefinitionRevisions": ["PCAT-API-03", "PCAT-API-11"],
  "catalog.getDefinitionRevision": ["PCAT-API-03", "PCAT-API-11"],
  "catalog.listDefinitionTimeline": ["PCAT-API-03", "PCAT-API-11"],
  "catalog.listRegistrations": ["PCAT-API-04"],
  "catalog.listUnregisteredSubjects": ["PCAT-API-04"],
  "catalog.createBatchRegistration": ["PCAT-API-04", "PCAT-API-10"],
  "catalog.createRegistration": ["PCAT-API-04", "PCAT-API-10"],
  "catalog.getRegistration": ["PCAT-API-04"],
  "catalog.retireRegistration": ["PCAT-API-04", "PCAT-API-10"],
  "catalog.restoreRegistration": ["PCAT-API-04", "PCAT-API-10"],
  "catalog.changeRegistrationOwner": ["PCAT-API-04", "PCAT-API-10"],
  "catalog.getPlacement": ["PCAT-API-04"],
  "catalog.updatePlacement": ["PCAT-API-04", "PCAT-API-10"],
  "catalog.getRegistrationRecognition": ["PCAT-API-04"],
  "catalog.exportModuleStructure": ["PCAT-API-04", "PCAT-API-10"],
  "catalog.previewModuleStructure": ["PCAT-API-04", "PCAT-API-10"],
  "catalog.publishModuleStructureDrivers": ["PCAT-API-04", "PCAT-API-10"],
  "catalog.applyModuleStructure": ["PCAT-API-04", "PCAT-API-10"],
  "catalog.updateRegistrationRecognition": ["PCAT-API-04", "PCAT-API-10"],
  "catalog.listObservations": ["PCAT-API-05"],
  "catalog.getObservation": ["PCAT-API-05"],
  "catalog.listDriverCompatibleDiscovery": ["PCAT-API-05"],
  "catalog.listReviewItems": ["PCAT-API-05"],
  "catalog.getReviewItem": ["PCAT-API-05"],
  "catalog.resolveReviewItem": ["PCAT-API-05", "PCAT-API-10"],
  "catalog.listProposals": ["PCAT-API-06"],
  "catalog.createProposal": ["PCAT-API-06", "PCAT-API-10"],
  "catalog.getProposal": ["PCAT-API-06"],
  "catalog.submitProposal": ["PCAT-API-06", "PCAT-API-10"],
  "catalog.withdrawProposal": ["PCAT-API-06", "PCAT-API-10"],
  "catalog.acceptProposal": ["PCAT-API-06", "PCAT-API-09", "PCAT-API-10"],
  "catalog.rejectProposal": ["PCAT-API-06", "PCAT-API-09", "PCAT-API-10"],
  "catalog.createPublicationCandidate": ["PCAT-API-10", "PCAT-API-11"],
  "catalog.getPublicationCandidate": ["PCAT-API-11"],
  "catalog.publishPublicationCandidate": ["PCAT-API-10", "PCAT-API-11"],
  "catalog.getPublicationSurface": ["PCAT-API-11"],
  "catalog.listPublications": ["PCAT-API-11"],
  "catalog.getPublication": ["PCAT-API-11"],
  "catalog.previewDefinitionReplacement": ["PCAT-API-13"],
  "catalog.listDefinitionReplacements": ["PCAT-API-13"],
  "catalog.createDefinitionReplacement": ["PCAT-API-13"],
  "catalog.getDefinitionReplacement": ["PCAT-API-13"],
  "catalog.continueDefinitionReplacement": ["PCAT-API-13"],
  "catalog.getLegacyIdentifier": ["PCAT-API-07"]
};

export const parameterCatalogKernelReadByRouteId = {
  "catalog.get": "loadCurrentCatalog",
  "catalog.exportRevisionDocument": "getDefinitionById",
  "catalog.listSubjects": "listSubjects",
  "catalog.getSubject": "getSubject",
  "catalog.listSubjectDefinitions": "listDefinitions",
  "catalog.listDefinitions": "listDefinitions",
  "catalog.getDefinition": "getDefinitionById",
  "catalog.listDefinitionRevisions": "listDefinitionRevisions",
  "catalog.getDefinitionRevision": "getDefinitionRevision",
  "catalog.listDefinitionTimeline": "listDefinitionTimelineFacts"
} as const;

export const parameterCatalogClientMethodByRouteId = {
  "catalog.get": "getCatalog",
  "catalog.exportRevisionDocument": "exportRevisionDocument",
  "catalog.listSubjects": "listSubjects",
  "catalog.getSubject": "getSubject",
  "catalog.listSubjectDefinitions": "listSubjectDefinitions",
  "catalog.listDefinitions": "listDefinitions",
  "catalog.getDefinition": "getDefinition",
  "catalog.getProjectConfigurations": "getProjectConfigurations",
  "catalog.listDefinitionRevisions": "listDefinitionRevisions",
  "catalog.getDefinitionRevision": "getDefinitionRevision",
  "catalog.listDefinitionTimeline": "listDefinitionTimeline",
  "catalog.listRegistrations": "listRegistrations",
  "catalog.listUnregisteredSubjects": "listUnregisteredSubjects",
  "catalog.createBatchRegistration": "createBatchRegistration",
  "catalog.createRegistration": "createRegistration",
  "catalog.getRegistration": "getRegistration",
  "catalog.retireRegistration": "retireRegistration",
  "catalog.restoreRegistration": "restoreRegistration",
  "catalog.changeRegistrationOwner": "changeRegistrationOwner",
  "catalog.getPlacement": "getPlacement",
  "catalog.updatePlacement": "updatePlacement",
  "catalog.getRegistrationRecognition": "getRegistrationRecognition",
  "catalog.exportModuleStructure": "exportModuleStructure",
  "catalog.previewModuleStructure": "previewModuleStructure",
  "catalog.publishModuleStructureDrivers": "publishModuleStructureDrivers",
  "catalog.applyModuleStructure": "applyModuleStructure",
  "catalog.updateRegistrationRecognition": "updateRegistrationRecognition",
  "catalog.listObservations": "listObservations",
  "catalog.getObservation": "getObservation",
  "catalog.listDriverCompatibleDiscovery": "listDriverCompatibleDiscovery",
  "catalog.listReviewItems": "listReviewItems",
  "catalog.getReviewItem": "getReviewItem",
  "catalog.resolveReviewItem": "resolveReviewItem",
  "catalog.listProposals": "listProposals",
  "catalog.createProposal": "createProposal",
  "catalog.getProposal": "getProposal",
  "catalog.submitProposal": "submitProposal",
  "catalog.withdrawProposal": "withdrawProposal",
  "catalog.acceptProposal": "acceptProposal",
  "catalog.rejectProposal": "rejectProposal",
  "catalog.createPublicationCandidate": "createPublicationCandidate",
  "catalog.getPublicationCandidate": "getPublicationCandidate",
  "catalog.publishPublicationCandidate": "publishPublicationCandidate",
  "catalog.getPublicationSurface": "getPublicationSurface",
  "catalog.listPublications": "listPublications",
  "catalog.getPublication": "getPublication",
  "catalog.getLegacyIdentifier": "getLegacyIdentifier",
  "catalog.previewDefinitionReplacement": "previewDefinitionReplacement",
  "catalog.listDefinitionReplacements": "listDefinitionReplacements",
  "catalog.createDefinitionReplacement": "createDefinitionReplacement",
  "catalog.getDefinitionReplacement": "getDefinitionReplacement",
  "catalog.continueDefinitionReplacement": "continueDefinitionReplacement"
} as const satisfies Record<ParameterCatalogCanonicalRouteId, string>;

export const parameterCatalogProjectBindingRouteIds = [
  "parameterTopology.listBindings",
  "parameterTopology.getBindingHistory",
  "parameterTopology.getBindingCompare",
  "parameterTopology.createBindingDraft",
  "parameterTopology.createNodeEnablementDraft"
] as const;

export const parameterCatalogBoundedLegacyReadRouteIds = [
  "parameterSpecs.list",
  "parameterSpecs.get",
  "parameterSpecs.listReviewTasks",
  "parameterTopology.listIdentityMappingTasks",
  "parameterModules.getRegistry",
  "parameterModules.discoveryHints",
  "parameterModules.listDriverRegistry"
] as const;

export const parameterCatalogLegacyWriteRouteIds = [
  "parameterSpecs.create",
  "parameterSpecs.update",
  "parameterSpecs.activate",
  "parameterSpecs.deprecate",
  "parameterSpecs.restore",
  "parameterSpecs.reattribute",
  "parameterSpecs.renamePropertyKey",
  "parameterSpecs.getCutover",
  "parameterSpecs.prepareCutover",
  "parameterSpecs.finalizeCutover",
  "parameterSpecs.resolveReviewTask",
  "parameterSpecs.getPropertyKeyCutover",
  "parameterSpecs.previewPropertyKeyCutover",
  "parameterSpecs.startPropertyKeyCutover",
  "parameterSpecs.preparePropertyKeyCutover",
  "parameterSpecs.finalizePropertyKeyCutover",
  "parameterSpecs.listOrganizationDriverSchemas",
  "parameterSpecs.getOrganizationDriverSchema",
  "parameterSpecs.createOrganizationDriverSchema",
  "parameterSpecs.updateOrganizationDriverSchema",
  "parameterSpecs.activateOrganizationDriverSchema",
  "parameterSpecs.previewOrganizationDriverSchemaDeprecation",
  "parameterSpecs.deprecateOrganizationDriverSchema",
  "parameterSpecs.listPromotionCandidates",
  "parameterSpecs.promoteDriverSchemaOverlay",
  "parameterSpecs.revertDriverSchemaPromotion",
  "parameterTopology.resolveIdentityMappingTask",
  "parameterTopology.reopenIdentityMappingTask",
  "parameterModules.dismissCompatible",
  "parameterModules.restoreCompatible",
  "parameterModules.previewMapping",
  "parameterModules.createMapping",
  "parameterModules.deleteMapping",
  "parameterModules.recomputeBindings",
  "parameterModules.registerDriver",
  "parameterModules.updateDriverRegistration",
  "parameterModules.updateDriverRegistrationDefault",
  "parameterModules.replayDriverPlacement"
] as const;

export const parameterCatalogCoveredRouteIds = [
  ...parameterCatalogCanonicalRoutes.map((route) => route.id),
  ...parameterCatalogProjectBindingRouteIds,
  ...parameterCatalogLegacyWriteRouteIds
] as const;

const catalogReadErrors = {
  "401": "ErrorResponse",
  "403": "ErrorResponse",
  "404": "ErrorResponse",
  "503": "ErrorResponse"
} as const;

const catalogWriteErrors = {
  "401": "ErrorResponse",
  "403": "ErrorResponse",
  "404": "ErrorResponse",
  "409": "ErrorResponse",
  "503": "ErrorResponse"
} as const;

const catalogPublicationWriteErrors = {
  ...catalogWriteErrors,
  "400": "ErrorResponse",
  "422": "ErrorResponse"
} as const;

const proposalWriteErrors = { ...catalogWriteErrors, "503": "CatalogProposalUnavailableResponse" } as const;

export const parameterCatalogSchemaRegistry = {
  "catalog.previewDefinitionReplacement": {
    summary:
      "Preview a definition identity correction: exact impact, compatibility, project manifest and blockers",
    tags: ["catalog"],
    requestBody: "CatalogReplacementPreviewRequest",
    responseBody: "CatalogReplacementPreviewResponse",
    additionalResponses: catalogWriteErrors,
    successHeaders: [catalogReleaseResponseHeader],
    requiresCatalogReleaseHeader: true
  },
  "catalog.listDefinitionReplacements": {
    summary: "List definition replacements owned by the caller's organization",
    tags: ["catalog"],
    responseBody: "CatalogReplacementListResponse",
    additionalResponses: catalogReadErrors,
    requestParameters: [{ name: "catalogReleaseId", in: "query" }],
    successHeaders: [catalogReleaseResponseHeader]
  },
  "catalog.createDefinitionReplacement": {
    summary:
      "Execute an approved replacement: publish the replacement identity then migrate the selected projects",
    tags: ["catalog"],
    requestBody: "CatalogCreateReplacementRequest",
    responseBody: "CatalogReplacementResponse",
    additionalResponses: catalogWriteErrors,
    successHeaders: [catalogReleaseResponseHeader, catalogEtagResponseHeader],
    requiresCatalogReleaseHeader: true,
    requiresIdempotencyKeyHeader: true
  },
  "catalog.getDefinitionReplacement": {
    summary: "Read one definition replacement with its per-project progress",
    tags: ["catalog"],
    responseBody: "CatalogReplacementResponse",
    additionalResponses: catalogReadErrors,
    successHeaders: [catalogReleaseResponseHeader]
  },
  "catalog.continueDefinitionReplacement": {
    summary: "Continue blocked projects of an approved replacement",
    tags: ["catalog"],
    requestBody: "CatalogContinueReplacementRequest",
    responseBody: "CatalogReplacementResponse",
    additionalResponses: catalogWriteErrors,
    successHeaders: [catalogReleaseResponseHeader, catalogEtagResponseHeader],
    requiresCatalogReleaseHeader: true,
    requiresIfMatchHeader: true,
    requiresIdempotencyKeyHeader: true
  },
  "catalog.get": {
    summary: "Get the current catalog readiness document",
    tags: ["catalog"],
    responseBody: "CatalogDocumentResponse",
    additionalResponses: catalogReadErrors,
    requestParameters: [{ name: "catalogReleaseId", in: "query" }],
    successHeaders: [catalogReleaseResponseHeader]
  },
  "catalog.exportRevisionDocument": {
    summary: "Export selected definitions or one driver and its owned nodes as a Markdown revision document",
    tags: ["catalog"], responseBody: "CatalogRevisionDocumentResponse", additionalResponses: catalogReadErrors,
    requestParameters: [{ name: "catalogReleaseId", in: "query", required: true },
      { name: "definitionId", in: "query", schema: { type: "array", items: { type: "string" } },
        description: "Repeat for up to 128 definition IDs. Supply these IDs or one driverSubjectId." },
      { name: "driverSubjectId", in: "query", description: "One canonical driver. Includes all visible driver and owned node parameters, with read-only references for those that cannot be revised. Mutually exclusive with definitionId." },
      { name: "catalogReleaseDigest", in: "query", description: "Required with driverSubjectId. Pins every document in a directory export to the same current release contents." }],
    successHeaders: [catalogReleaseResponseHeader]
  },
  "catalog.listSubjects": {
    summary: "List catalog subjects in the current or pinned release",
    tags: ["catalog"],
    responseBody: "CatalogSubjectListResponse",
    additionalResponses: catalogReadErrors,
    requestParameters: [
      { name: "catalogReleaseId", in: "query" },
      {
        name: "type",
        in: "query",
        schema: { type: "string", enum: [...catalogSubjectKinds] }
      },
      {
        name: "lifecycle",
        in: "query",
        schema: { type: "string" },
        description: "Comma-separated subject lifecycles: active, retired. Omitted defaults to active."
      },
      { name: "registration", in: "query" },
      {
        name: "placementModuleId",
        in: "query",
        schema: { type: "string" },
        description:
          "Organization module id; selects subjects placed at or below the module subtree before pagination."
      },
      { name: "placementScope", in: "query", schema: { type: "string", enum: ["library"] }, description: "Include retired registrations and unregistered owned node types in the module subtree." },
      { name: "search", in: "query" },
      ...pageQueryParameters
    ],
    successHeaders: [catalogReleaseResponseHeader]
  },
  "catalog.getSubject": {
    summary: "Get one catalog subject with registration projection",
    tags: ["catalog"],
    responseBody: "CatalogSubjectResponse",
    additionalResponses: catalogReadErrors,
    successHeaders: [catalogReleaseResponseHeader]
  },
  "catalog.listSubjectDefinitions": {
    summary: "List current-release definitions for one subject",
    tags: ["catalog"],
    responseBody: "CatalogDefinitionListResponse",
    additionalResponses: catalogReadErrors,
    requestParameters: [
      {
        name: "subjectLifecycle",
        in: "query",
        schema: { type: "string", enum: [...subjectLifecycles] },
        description: "Optional owner membership lifecycle filter, applied before pagination. Omitted includes both active and retired owners."
      },
      ...pageQueryParameters
    ],
    successHeaders: [catalogReleaseResponseHeader]
  },
  "catalog.listDefinitions": {
    summary: "List current catalog definitions",
    tags: ["catalog"],
    responseBody: "CatalogDefinitionListResponse",
    additionalResponses: catalogReadErrors,
    requestParameters: [
      { name: "catalogReleaseId", in: "query" },
      { name: "subjectId", in: "query" },
      { name: "type", in: "query", schema: { type: "string", enum: [...catalogSubjectKinds] },
        description: "Filter definitions by subject type before pagination." },
      {
        name: "subjectLifecycle",
        in: "query",
        schema: { type: "string", enum: [...subjectLifecycles] },
        description: "Optional owner membership lifecycle filter, applied before pagination. Omitted includes both active and retired owners."
      },
      {
        name: "subjectIds",
        in: "query",
        schema: { type: "array", items: { type: "string" } },
        description:
          "Explicit trusted multi-subject scope, applied before pagination. Repeated query parameter."
      },
      {
        name: "placementModuleId",
        in: "query",
        schema: { type: "string" },
        description:
          "Organization module id; selects definitions of subjects placed at or below the module subtree before pagination."
      },
      { name: "placementScope", in: "query", schema: { type: "string", enum: ["library"] }, description: "Include retired registrations and unregistered owned node types in the module subtree." },
      { name: "propertyKey", in: "query" },
      { name: "usageProjectId", in: "query", description: "Select definitions configured in this current-Organization project before pagination." },
      { name: "registration", in: "query" },
      {
        name: "lifecycle",
        in: "query",
        schema: { type: "string" },
        description: "Comma-separated definition lifecycles: active, deprecated, retired. Omitted defaults to active."
      },
      { name: "search", in: "query" },
      ...pageQueryParameters
    ],
    successHeaders: [catalogReleaseResponseHeader]
  },
  "catalog.getDefinition": {
    summary: "Get one catalog definition and its selected revision",
    tags: ["catalog"],
    responseBody: "CatalogDefinitionResponse",
    additionalResponses: catalogReadErrors,
    successHeaders: [catalogReleaseResponseHeader]
  },
  "catalog.getProjectConfigurations": {
    summary: "Read current project configuration instances for a definition",
    tags: ["catalog"],
    responseBody: "CatalogProjectConfigurationsResponse",
    additionalResponses: catalogReadErrors,
    requestParameters: [
      { name: "cursor", in: "query" }, { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100 } },
      { name: "selectedBindingId", in: "query" }, { name: "baselineBindingId", in: "query" }, { name: "targetBindingId", in: "query" },
      { name: "projectId", in: "query" }, { name: "excludeProjectId", in: "query" },
      { name: "valueState", in: "query", schema: { type: "string", enum: ["present"] } }, { name: "configSetId", in: "query" },
      { name: "search", in: "query" }, { name: "includeUnconfigured", in: "query" }
    ]
  },
  "catalog.listDefinitionRevisions": {
    summary: "List immutable definition revisions in reverse chronological order",
    tags: ["catalog"],
    responseBody: "CatalogDefinitionRevisionListResponse",
    additionalResponses: catalogReadErrors,
    requestParameters: pageQueryParameters,
    successHeaders: [catalogReleaseResponseHeader]
  },
  "catalog.getDefinitionRevision": {
    summary: "Get an exact definition revision without current/latest fallback",
    tags: ["catalog"],
    responseBody: "CatalogDefinitionRevisionResponse",
    additionalResponses: catalogReadErrors,
    successHeaders: [catalogReleaseResponseHeader]
  },
  "catalog.listDefinitionTimeline": {
    summary: "List composed definition timeline facts for the caller",
    tags: ["catalog"],
    responseBody: "CatalogDefinitionTimelineResponse",
    additionalResponses: catalogReadErrors,
    requestParameters: pageQueryParameters,
    successHeaders: [catalogReleaseResponseHeader]
  },
  "catalog.listRegistrations": {
    summary: "List organization subject registrations",
    tags: ["catalog"],
    responseBody: "CatalogRegistrationListResponse",
    additionalResponses: catalogReadErrors,
    requestParameters: pageQueryParameters,
    successHeaders: [catalogReleaseResponseHeader]
  },
  "catalog.listUnregisteredSubjects": {
    summary: "List current unregistered organization subjects and placement candidates",
    tags: ["catalog"], responseBody: "CatalogUnregisteredSubjectsResponse", additionalResponses: catalogReadErrors,
    requestParameters: [{ name: "source", in: "query", required: false, schema: { type: "string", enum: ["organization", "all"] } }],
    successHeaders: [catalogReleaseResponseHeader]
  },
  "catalog.createBatchRegistration": {
    summary: "Register subjects atomically in one organization",
    tags: ["catalog"], requestBody: "CatalogBatchRegistrationRequest", responseBody: "CatalogBatchRegistrationResponse",
    successStatus: 201, additionalResponses: { ...catalogWriteErrors, "400": "ErrorResponse", "409": "CatalogBatchRegistrationFailureResponse" },
    requestParameters: [catalogReleaseRequestHeader, catalogIdempotencyHeader], successHeaders: [catalogReleaseResponseHeader]
  },
  "catalog.createRegistration": {
    summary: "Register one active current-release subject with an explicit placement intent",
    tags: ["catalog"],
    requestBody: "CatalogRegisterSubjectRequest",
    responseBody: "CatalogRegistrationResponse",
    successStatus: 201,
    additionalResponses: catalogWriteErrors,
    requestParameters: [catalogReleaseRequestHeader, catalogIdempotencyHeader],
    successHeaders: [catalogReleaseResponseHeader, catalogEtagResponseHeader]
  },
  "catalog.getRegistration": {
    summary: "Get one organization subject registration",
    tags: ["catalog"],
    responseBody: "CatalogRegistrationResponse",
    additionalResponses: catalogReadErrors,
    successHeaders: [catalogReleaseResponseHeader, catalogEtagResponseHeader]
  },
  "catalog.retireRegistration": {
    summary: "Retire a subject registration while retaining placement and history",
    tags: ["catalog"],
    requestBody: "CatalogRetireRegistrationRequest",
    responseBody: "CatalogRegistrationResponse",
    additionalResponses: catalogWriteErrors,
    requestParameters: [catalogReleaseRequestHeader, catalogIdempotencyHeader, catalogIfMatchHeader],
    successHeaders: [catalogReleaseResponseHeader, catalogEtagResponseHeader]
  },
  "catalog.restoreRegistration": {
    summary: "Restore a retired subject registration onto its retained placement",
    tags: ["catalog"],
    requestBody: "CatalogRestoreRegistrationRequest",
    responseBody: "CatalogRegistrationResponse",
    additionalResponses: catalogWriteErrors,
    requestParameters: [catalogReleaseRequestHeader, catalogIdempotencyHeader, catalogIfMatchHeader],
    successHeaders: [catalogReleaseResponseHeader, catalogEtagResponseHeader]
  },
  "catalog.changeRegistrationOwner": {
    summary: "Change an owned node type's driver in this organization while retaining identity and history",
    tags: ["catalog"], requestBody: "CatalogChangeRegistrationOwnerRequest", responseBody: "CatalogRegistrationResponse",
    additionalResponses: catalogWriteErrors,
    requestParameters: [catalogReleaseRequestHeader, catalogIdempotencyHeader, catalogIfMatchHeader],
    successHeaders: [catalogReleaseResponseHeader, catalogEtagResponseHeader]
  },
  "catalog.getPlacement": {
    summary: "Get the retained placement for a subject registration",
    tags: ["catalog"],
    responseBody: "CatalogPlacementResponse",
    additionalResponses: catalogReadErrors,
    successHeaders: [catalogReleaseResponseHeader, catalogEtagResponseHeader]
  },
  "catalog.updatePlacement": {
    summary: "Update the retained placement or organization display alias using the applicable ETags",
    tags: ["catalog"],
    requestBody: "CatalogUpdatePlacementRequest",
    responseBody: "CatalogPlacementResponse",
    additionalResponses: catalogWriteErrors,
    requestParameters: [catalogReleaseRequestHeader, catalogIdempotencyHeader, catalogIfMatchHeader],
    successHeaders: [catalogReleaseResponseHeader, catalogEtagResponseHeader]
  },
  "catalog.getRegistrationRecognition": {
    summary: "Get organization recognition rules for a subject registration", tags: ["catalog"],
    responseBody: "CatalogRegistrationRecognitionResponse", additionalResponses: catalogReadErrors,
    successHeaders: [catalogReleaseResponseHeader, catalogEtagResponseHeader]
  },
  "catalog.exportModuleStructure": {
    summary: "Export the complete organization module structure", tags: ["catalog"],
    responseBody: "ModuleStructureExport", additionalResponses: catalogWriteErrors
  },
  "catalog.previewModuleStructure": {
    summary: "Preview an organization module structure update", tags: ["catalog"],
    requestBody: "ModuleStructurePreviewRequest", responseBody: "ModuleStructurePreviewResponse", additionalResponses: catalogWriteErrors
  },
  "catalog.applyModuleStructure": { summary: "Apply a reviewed module structure update", tags: ["catalog"], requestBody: "ModuleStructureApplyRequest", responseBody: "ModuleStructureReceipt", additionalResponses: catalogWriteErrors },
  "catalog.publishModuleStructureDrivers": { summary: "Publish reviewed new drivers before applying module structure", tags: ["catalog"], requestBody: "ModuleStructureApplyRequest", responseBody: "ModuleStructurePreviewResponse", additionalResponses: catalogWriteErrors },
  "catalog.updateRegistrationRecognition": {
    summary: "Update organization recognition rules for a subject registration", tags: ["catalog"],
    requestBody: "CatalogRegistrationRecognitionUpdate", responseBody: "CatalogRegistrationRecognitionResponse",
    additionalResponses: catalogWriteErrors,
    requestParameters: [catalogReleaseRequestHeader, catalogIdempotencyHeader, catalogIfMatchHeader],
    successHeaders: [catalogReleaseResponseHeader, catalogEtagResponseHeader]
  },
  "catalog.listObservations": {
    summary: "List organization parameter observations",
    tags: ["catalog"],
    responseBody: "CatalogObservationListResponse",
    additionalResponses: catalogReadErrors,
    requestParameters: pageQueryParameters,
    successHeaders: [catalogReleaseResponseHeader]
  },
  "catalog.getObservation": {
    summary: "Get one parameter observation",
    tags: ["catalog"],
    responseBody: "CatalogObservationResponse",
    additionalResponses: catalogReadErrors,
    successHeaders: [catalogReleaseResponseHeader]
  },
  "catalog.listDriverCompatibleDiscovery": {
    summary: "Discover source-proven Driver compatibles for authorized projects",
    tags: ["catalog"],
    responseBody: "CatalogDriverCompatibleDiscoveryResponse",
    additionalResponses: { ...catalogReadErrors, "400": "ErrorResponse", "409": "ErrorResponse" },
    requestParameters: [
      { name: "projectId", in: "query" },
      { name: "observationId", in: "query" },
      ...pageQueryParameters,
      { ...catalogReleaseRequestHeader, required: false,
        description: "Required with cursor; must match the first page's catalog release." }
    ],
    successHeaders: [{ ...catalogReleaseResponseHeader, required: false,
      description: "Present on ready pages; unavailable pages have no proven release pin." }]
  },
  "catalog.listReviewItems": {
    summary: "List the organization parameter review queue",
    tags: ["catalog"],
    responseBody: "CatalogReviewItemListResponse",
    additionalResponses: catalogReadErrors,
    requestParameters: [...pageQueryParameters, { name: "status", in: "query", schema: { type: "string", enum: ["out-of-scope"] } }],
    successHeaders: [catalogReleaseResponseHeader]
  },
  "catalog.getReviewItem": {
    summary: "Get one review item with allowed resolutions",
    tags: ["catalog"],
    responseBody: "CatalogReviewItemResponse",
    additionalResponses: catalogReadErrors,
    successHeaders: [catalogReleaseResponseHeader, catalogEtagResponseHeader]
  },
  "catalog.resolveReviewItem": {
    summary: "Resolve a review item or reopen an out-of-scope decision",
    tags: ["catalog"],
    requestBody: "CatalogResolveReviewItemRequest",
    responseBody: "CatalogReviewResolutionResponse",
    additionalResponses: catalogWriteErrors,
    requestParameters: [catalogReleaseRequestHeader, catalogIdempotencyHeader, catalogIfMatchHeader],
    successHeaders: [catalogReleaseResponseHeader, catalogEtagResponseHeader]
  },
  "catalog.listProposals": {
    summary: "List role-scoped definition proposals",
    tags: ["catalog"],
    responseBody: "CatalogProposalListResponse",
    additionalResponses: catalogReadErrors,
    requestParameters: pageQueryParameters,
    successHeaders: [catalogReleaseResponseHeader]
  },
  "catalog.createProposal": {
    summary: "Create an organization-authored definition proposal draft",
    tags: ["catalog"],
    requestBody: "CatalogCreateProposalRequest",
    responseBody: "CatalogProposalResponse",
    successStatus: 201,
    additionalResponses: proposalWriteErrors,
    requestParameters: [catalogReleaseRequestHeader, catalogIdempotencyHeader],
    successHeaders: [catalogReleaseResponseHeader, catalogEtagResponseHeader]
  },
  "catalog.getProposal": {
    summary: "Get one definition proposal",
    tags: ["catalog"],
    responseBody: "CatalogProposalResponse",
    additionalResponses: catalogReadErrors,
    successHeaders: [catalogReleaseResponseHeader, catalogEtagResponseHeader]
  },
  "catalog.submitProposal": {
    summary: "Submit a definition proposal for platform review",
    tags: ["catalog"],
    requestBody: "CatalogSubmitProposalRequest",
    responseBody: "CatalogProposalResponse",
    additionalResponses: proposalWriteErrors,
    requestParameters: [catalogReleaseRequestHeader, catalogIdempotencyHeader, catalogIfMatchHeader],
    successHeaders: [catalogReleaseResponseHeader, catalogEtagResponseHeader]
  },
  "catalog.withdrawProposal": {
    summary: "Withdraw a definition proposal",
    tags: ["catalog"],
    requestBody: "CatalogWithdrawProposalRequest",
    responseBody: "CatalogProposalResponse",
    additionalResponses: proposalWriteErrors,
    requestParameters: [catalogReleaseRequestHeader, catalogIdempotencyHeader, catalogIfMatchHeader],
    successHeaders: [catalogReleaseResponseHeader, catalogEtagResponseHeader]
  },
  "catalog.acceptProposal": {
    summary: "Accept a definition proposal as publication intent",
    tags: ["catalog"],
    requestBody: "CatalogAcceptProposalRequest",
    responseBody: "CatalogProposalResponse",
    additionalResponses: proposalWriteErrors,
    requestParameters: [catalogReleaseRequestHeader, catalogIdempotencyHeader, catalogIfMatchHeader],
    successHeaders: [catalogReleaseResponseHeader, catalogEtagResponseHeader]
  },
  "catalog.rejectProposal": {
    summary: "Reject a definition proposal",
    tags: ["catalog"],
    requestBody: "CatalogRejectProposalRequest",
    responseBody: "CatalogProposalResponse",
    additionalResponses: proposalWriteErrors,
    requestParameters: [catalogReleaseRequestHeader, catalogIdempotencyHeader, catalogIfMatchHeader],
    successHeaders: [catalogReleaseResponseHeader, catalogEtagResponseHeader]
  },
  "catalog.createPublicationCandidate": {
    summary: "Preview a typed ChangeSet or Markdown definition import",
    tags: ["catalog"],
    requestBody: "CatalogCreatePublicationCandidateRequest",
    responseBody: "CatalogPublicationPreviewResponse",
    successStatus: 201,
    additionalSuccessResponses: { "200": "CatalogMarkdownImportResponse" },
    additionalResponses: catalogPublicationWriteErrors,
    requestParameters: [catalogReleaseRequestHeader],
    successHeaders: [catalogReleaseResponseHeader]
  },
  "catalog.getPublicationCandidate": {
    summary: "Get one frozen publication candidate in the caller scope",
    tags: ["catalog"],
    responseBody: "CatalogPublicationCandidateResponse",
    additionalResponses: catalogReadErrors,
    successHeaders: [catalogReleaseResponseHeader]
  },
  "catalog.publishPublicationCandidate": {
    summary: "Authorize and enqueue publication of a frozen candidate; returns a job, not a definition",
    tags: ["catalog"],
    requestBody: "CatalogPublishPublicationCandidateRequest",
    responseBody: "CatalogPublicationJobResponse",
    successStatus: 201,
    additionalResponses: catalogPublicationWriteErrors,
    requestParameters: [catalogReleaseRequestHeader],
    successHeaders: [catalogReleaseResponseHeader]
  },
  "catalog.getPublicationSurface": {
    summary: "Read instance publication policy, adoption, freeze, and session-capable actions",
    tags: ["catalog"],
    responseBody: "CatalogPublicationSurfaceResponse",
    additionalResponses: catalogReadErrors,
    successHeaders: [catalogReleaseResponseHeader]
  },
  "catalog.listPublications": {
    summary: "List publication jobs visible in the caller organization",
    tags: ["catalog"],
    responseBody: "CatalogPublicationJobListResponse",
    additionalResponses: catalogReadErrors,
    requestParameters: pageQueryParameters,
    successHeaders: [catalogReleaseResponseHeader]
  },
  "catalog.getPublication": {
    summary: "Get one publication job, including verified Receipt effectiveness and currentness",
    tags: ["catalog"],
    responseBody: "CatalogPublicationJobResponse",
    additionalResponses: catalogReadErrors,
    successHeaders: [catalogReleaseResponseHeader]
  },
  "catalog.getLegacyIdentifier": {
    summary: "Look up an exact authorized legacy identifier mapping",
    tags: ["catalog"],
    responseBody: "CatalogLegacyIdentifierResponse",
    additionalResponses: {
      "401": "ErrorResponse",
      "403": "ErrorResponse",
      "404": "ErrorResponse",
      "409": "ErrorResponse",
      "410": "ErrorResponse"
    },
    successHeaders: [
      catalogReleaseResponseHeader,
      { name: CATALOG_DEPRECATION_HEADER, required: true },
      { name: CATALOG_SUNSET_HEADER, required: true },
      { name: CATALOG_LINK_HEADER, required: true },
      { name: CATALOG_WARNING_HEADER, required: true },
      { name: CATALOG_LEGACY_CONTRACT_HEADER, required: true }
    ]
  },
  "catalog.retireDefinition": {
    summary: "Soft-retire one canonical definition identity in one publication",
    tags: ["catalog"],
    requestBody: "CatalogDefinitionLifecycleChangeRequest",
    responseBody: "CatalogDefinitionLifecycleChangeResponse",
    successStatus: 201,
    additionalResponses: catalogPublicationWriteErrors,
    requestParameters: [catalogReleaseRequestHeader, catalogIdempotencyHeader],
    successHeaders: [catalogReleaseResponseHeader, catalogEtagResponseHeader]
  },
  "catalog.restoreDefinition": {
    summary: "Restore a soft-retired canonical definition identity to active",
    tags: ["catalog"],
    requestBody: "CatalogDefinitionLifecycleChangeRequest",
    responseBody: "CatalogDefinitionLifecycleChangeResponse",
    successStatus: 201,
    additionalResponses: catalogPublicationWriteErrors,
    requestParameters: [catalogReleaseRequestHeader, catalogIdempotencyHeader],
    successHeaders: [catalogReleaseResponseHeader, catalogEtagResponseHeader]
  }
} as const;
