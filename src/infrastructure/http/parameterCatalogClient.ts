import type { ZodTypeAny, z } from "zod";

import {
  moduleStructureExportSchema,
  moduleStructurePreviewRequestSchema,
  moduleStructurePreviewResponseSchema,
  moduleStructureApplyRequestSchema,
  moduleStructureReceiptSchema,
  catalogBatchRegistrationRequestSchema,
  catalogBatchRegistrationResponseSchema,
  catalogUnregisteredSubjectsResponseSchema,
  catalogDefinitionErasureListResponseSchema,
  catalogDefinitionDeletionPreviewResponseSchema,
  catalogDeleteDefinitionRequestSchema,
  catalogDefinitionDeletedResponseSchema,
  bindingDraftResponseSchema,
  canonicalSourceConflictDecisionResponseSchema,
  bindingCompareListResponseSchema,
  bindingHistoryListResponseSchema,
  catalogBindingExportResponseSchema,
  catalogAcceptProposalRequestSchema,
  catalogCreateBindingDraftRequestSchema,
  catalogCreateNodeEnablementDraftRequestSchema,
  catalogCreateProposalRequestSchema,
  catalogCreatePublicationCandidateRequestSchema,
  catalogMarkdownImportResponseSchema,
  catalogClaimedOwnersResponseSchema,
  catalogRevisionDocumentResponseSchema,
  catalogCreateReplacementRequestSchema,
  catalogContinueReplacementRequestSchema,
  catalogReplacementListResponseSchema,
  catalogReplacementPreviewRequestSchema,
  catalogReplacementPreviewResponseSchema,
  catalogReplacementResponseSchema,
  catalogPublishPublicationCandidateRequestSchema,
  catalogPublicationCandidateResponseSchema,
  catalogPublicationJobListResponseSchema,
  catalogPublicationJobResponseSchema,
  catalogPublicationSurfaceResponseSchema,
  catalogDefinitionListResponseSchema,
  catalogDefinitionResponseSchema,
  catalogProjectConfigurationsResponseSchema,
  catalogDefinitionRevisionListResponseSchema,
  catalogDefinitionRevisionResponseSchema,
  catalogDefinitionTimelineResponseSchema,
  catalogDocumentResponseSchema,
  catalogFailureClientBehaviors,
  catalogForbiddenSpoofHeaders,
  catalogApiFailureReasonSchema,
  catalogLegacyGoneResponseSchema,
  catalogLegacyIdentifierResponseSchema,
  catalogLegacyIdentifierTypeSchema,
  catalogObservationListResponseSchema,
  catalogDriverCompatibleDiscoveryResponseSchema,
  catalogObservationResponseSchema,
  catalogPlacementResponseSchema,
  catalogProposalListResponseSchema,
  catalogProposalResponseSchema,
  catalogRegisterSubjectRequestSchema,
  catalogRegistrationListResponseSchema,
  catalogRegistrationResponseSchema,
  catalogRegistrationRecognitionUpdateSchema,
  catalogRegistrationRecognitionResponseSchema,
  catalogRejectProposalRequestSchema,
  catalogResolveReviewItemRequestSchema,
  catalogRestoreRegistrationRequestSchema,
  catalogChangeRegistrationOwnerRequestSchema,
  catalogRetireRegistrationRequestSchema,
  catalogReviewItemListResponseSchema,
  catalogReviewItemResponseSchema,
  catalogReviewResolutionResponseSchema,
  catalogSubjectListResponseSchema,
  catalogSubjectResponseSchema,
  catalogSubmitProposalRequestSchema,
  catalogUpdatePlacementRequestSchema,
  catalogWithdrawProposalRequestSchema,
  CATALOG_IDEMPOTENCY_HEADER,
  CATALOG_IF_MATCH_HEADER,
  CATALOG_RELEASE_HEADER,
  nodeEnablementDraftResponseSchema,
  parameterCatalogCanonicalRoutes,
  parameterCatalogClientMethodByRouteId,
  parameterCatalogLegacyWriteRouteIds,
  projectParameterBindingListResponseSchema,
  projectBindingDtoSchema,
  itemsEnvelopeSchema,
  projectValueDraftListResponseSchema,
  projectValueDraftRemovedResponseSchema,
  catalogSubmitValueChangeRequestSchema,
  catalogReviewValueChangeRequestSchema,
  catalogBatchValueChangeRequestResponseSchema,
  catalogBatchValueChangeRequestListResponseSchema,
  catalogSubmitBatchValueChangeRequestSchema,
  catalogValueChangeReviewResponseSchema,
  catalogValueChangeRequestListResponseSchema,
  catalogValueChangeRequestResponseSchema,
  catalogValueChangeWithdrawalResponseSchema,
  catalogMemberRemovalRequestResponseSchema,
  catalogMemberRemovalRequestListResponseSchema,
  catalogSubmitMemberRemovalRequestSchema,
  catalogReviewMemberRemovalRequestSchema,
  catalogValueChangeSourceDiffResponseSchema,
  catalogBindingChangeHistoryListResponseSchema,
  type CatalogApiFailureReason,
  type CatalogFailureClientBehavior,
  type ParameterCatalogCanonicalRouteId
} from "@wiseeff/dto-schemas";
import type {
  CatalogBatchRegistrationRequest,
  CatalogMarkdownImportRequest,
  CatalogContinueReplacementRequest,
  CatalogDeleteDefinitionRequest,
  CatalogCreateReplacementRequest,
  CatalogReplacementPreviewRequest
} from "./parameterCatalogDtos";
import { WiseEffApiError } from "./apiClient";
import { parseContractDto } from "./parseContractDto";
import { withOrganizationScope } from "./organizationScope";
import type {
  CatalogAcceptProposalRequest,
  CatalogCreateBindingDraftRequest,
  CatalogCreateNodeEnablementDraftRequest,
  CatalogCreateProposalRequest,
  CatalogCreatePublicationCandidateRequest,
  CatalogPublishPublicationCandidateRequest,
  CatalogListQuery,
  CatalogDriverCompatibleDiscoveryQuery,
  CatalogRegisterSubjectRequest,
  CatalogRegistrationRecognitionUpdate,
  CatalogRejectProposalRequest,
  CatalogResolveReviewItemRequest,
  CatalogRestoreRegistrationRequest,
  CatalogRetireRegistrationRequest,
  CatalogSubmitProposalRequest,
  CatalogUpdatePlacementRequest,
  CatalogWithdrawProposalRequest
} from "./parameterCatalogDtos";

export type CatalogWriteContext = {
  catalogReleaseId: string;
  idempotencyKey: string;
  ifMatch?: string;
};

/**
 * Governance envelopes carry their conditional-write token beside `item`.
 * The shared DTO schema intentionally validates the item envelope only, so
 * the HTTP owner preserves this response metadata after DTO parsing.
 */
export type CatalogResponseWithEtag<T> = T & {
  etag?: string;
};

type CatalogRequestInit = {
  body?: unknown;
  context?: Partial<CatalogWriteContext>;
  requestId?: string;
  preserveEtag?: boolean;
};

type CatalogClientOptions = {
  /** Project resources and read-side organization projections use the target; shared commands remain global. */
  organizationId?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  authorization?: string;
  getAuthorization?: () => string | undefined | Promise<string | undefined>;
};

const routeById = Object.fromEntries(
  parameterCatalogCanonicalRoutes.map((route) => [route.id, route])
) as {
  [Id in ParameterCatalogCanonicalRouteId]: (typeof parameterCatalogCanonicalRoutes)[number];
};

const forbiddenSpoofHeaderSet = new Set<string>(
  catalogForbiddenSpoofHeaders.map((header) => header.toLowerCase())
);

function fillPath(path: string, params: Record<string, string> = {}) {
  return path.replace(/:([^/]+)/g, (_, name: string) => {
    const value = params[name];
    if (!value) {
      throw new Error(`Missing path parameter ${name}`);
    }
    return encodeURIComponent(value);
  });
}

function appendQuery(path: string, query?: CatalogListQuery) {
  if (!query) return path;
  const params = new URLSearchParams();
  if (query.view) params.set("view", query.view);
  if (query.status) params.set("status", query.status);
  if (query.cursor) params.set("cursor", query.cursor);
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  if (query.type) params.set("type", query.type);
  if (query.lifecycle) params.set("lifecycle", query.lifecycle);
  if (query.subjectLifecycle) params.set("subjectLifecycle", query.subjectLifecycle);
  if (query.registration) params.set("registration", query.registration);
  if (query.search) params.set("search", query.search);
  if (query.subjectId) params.set("subjectId", query.subjectId);
  for (const subjectId of query.subjectIds ?? []) {
    params.append("subjectIds", subjectId);
  }
  if (query.placementModuleId) params.set("placementModuleId", query.placementModuleId);
  if (query.placementScope) params.set("placementScope", query.placementScope);
  if (query.propertyKey) params.set("propertyKey", query.propertyKey);
  if (query.usageProjectId) params.set("usageProjectId", query.usageProjectId);
  if (query.catalogReleaseId) params.set("catalogReleaseId", query.catalogReleaseId);
  const encoded = params.toString();
  return encoded ? `${path}?${encoded}` : path;
}

function appendDiscoveryQuery(path: string, query?: CatalogDriverCompatibleDiscoveryQuery) {
  if (!query) return path;
  const params = new URLSearchParams();
  if (query.projectId !== undefined) params.set("projectId", query.projectId);
  if (query.observationId !== undefined) params.set("observationId", query.observationId);
  if (query.cursor !== undefined) params.set("cursor", query.cursor);
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  const encoded = params.toString();
  return encoded ? `${path}?${encoded}` : path;
}

export function catalogFailureReason(error: WiseEffApiError): CatalogApiFailureReason | "unknown" {
  const parsed = catalogApiFailureReasonSchema.safeParse(error.details.reason);
  return parsed.success ? parsed.data : "unknown";
}

export function catalogFailureClientBehavior(
  reason: CatalogApiFailureReason
): CatalogFailureClientBehavior {
  return catalogFailureClientBehaviors[reason];
}

export function createParameterCatalogClient(options: CatalogClientOptions = {}) {
  const baseUrl = options.baseUrl ?? "";
  const fetchImpl = options.fetchImpl ?? fetch;

  async function resolveAuthorization() {
    if (!options.getAuthorization) {
      return options.authorization;
    }
    return (await options.getAuthorization()) || options.authorization;
  }

  async function request<T extends ZodTypeAny>(
    method: string,
    path: string,
    schema: T,
    schemaName: string,
    init: CatalogRequestInit = {}
  ): Promise<CatalogResponseWithEtag<z.infer<T>>> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (init.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    const authorization = await resolveAuthorization();
    if (authorization?.trim()) {
      headers.Authorization = authorization;
    }
    if (init.context?.catalogReleaseId) {
      headers[CATALOG_RELEASE_HEADER] = init.context.catalogReleaseId;
    }
    if (init.context?.idempotencyKey) {
      headers[CATALOG_IDEMPOTENCY_HEADER] = init.context.idempotencyKey;
    }
    if (init.requestId) headers["X-Request-Id"] = init.requestId;
    if (init.context?.ifMatch) {
      headers[CATALOG_IF_MATCH_HEADER] = init.context.ifMatch;
    }
    for (const headerName of Object.keys(headers)) {
      if (forbiddenSpoofHeaderSet.has(headerName.toLowerCase())) {
        delete headers[headerName];
      }
    }

    const pathname = path.split("?")[0]!;
    const organizationProjection = method === "GET" && /^\/api\/v2\/catalog\/(subjects|definitions|revision-document)(\/|$)/.test(pathname)
      && !pathname.endsWith("/deletion-preview");
    const scopedCatalogOperation = /^\/api\/v2\/catalog\/(definition-replacements|publication-candidates|publication-surface|publications)(\/|$)/.test(pathname);
    const resourcePath = path.startsWith("/api/v2/projects/") || organizationProjection || scopedCatalogOperation
      ? withOrganizationScope(path, options.organizationId) : path;
    const response = await fetchImpl(`${baseUrl}${resourcePath}`, {
      method,
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined
    });
    const text = await response.text();
    const body = text ? JSON.parse(text) : null;
    if (!response.ok) {
      const error = body?.error ?? {};
      throw new WiseEffApiError(
        error.code ?? "INTERNAL_ERROR",
        error.message ?? "Request failed.",
        error.details ?? {},
        error.requestId ?? ""
      );
    }
    const parsed = parseContractDto(schema, body, schemaName);
    const changedRequest = method === "POST"
      ? path.match(/^\/api\/v2\/projects\/([^/]+)\/parameter-value-change-requests\/[^/]+\/(?:review|withdraw)$/)
      : null;
    if (changedRequest && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("wiseeff:canonical-requests-changed", {
        detail: { projectId: decodeURIComponent(changedRequest[1]!) }
      }));
    }
    if (!init.preserveEtag) {
      return parsed;
    }
    const envelopeEtag =
      body && typeof body === "object" && typeof (body as { etag?: unknown }).etag === "string"
        ? (body as { etag: string }).etag.trim()
        : "";
    const headerEtag = response.headers.get("ETag")?.trim() ?? "";
    const etag = envelopeEtag || headerEtag;
    return etag ? { ...parsed, etag } : parsed;
  }

  function canonical<Id extends ParameterCatalogCanonicalRouteId>(
    id: Id,
    params?: Record<string, string>,
    query?: CatalogListQuery
  ) {
    return appendQuery(fillPath(routeById[id].path, params), query);
  }

  const client = {
    exportRevisionDocument: (selection: string[] | { driverSubjectId: string; catalogReleaseDigest: string }, query: { catalogReleaseId: string }) => {
      const params = new URLSearchParams({ catalogReleaseId: query.catalogReleaseId });
      if (Array.isArray(selection)) {
        for (const id of selection) params.append("definitionId", id);
      } else {
        params.set("driverSubjectId", selection.driverSubjectId);
        params.set("catalogReleaseDigest", selection.catalogReleaseDigest);
      }
      return request("GET", `${canonical("catalog.exportRevisionDocument")}?${params}`, catalogRevisionDocumentResponseSchema,
        "CatalogRevisionDocumentResponse");
    },
    listUnregisteredSubjects: (organizationId: string, source: "organization" | "all", catalogReleaseId: string) =>
      request("GET", `${canonical("catalog.listUnregisteredSubjects", { organizationId })}?source=${source}`,
        catalogUnregisteredSubjectsResponseSchema, "CatalogUnregisteredSubjectsResponse", { context: { catalogReleaseId } }),
    exportModuleStructure: (organizationId: string) =>
      request("POST", canonical("catalog.exportModuleStructure", { organizationId }), moduleStructureExportSchema, "ModuleStructureExport", { body: {} }),
    previewModuleStructure: (organizationId: string, body: z.input<typeof moduleStructurePreviewRequestSchema>) =>
      request("POST", canonical("catalog.previewModuleStructure", { organizationId }), moduleStructurePreviewResponseSchema, "ModuleStructurePreviewResponse", { body: moduleStructurePreviewRequestSchema.parse(body) }),
    applyModuleStructure: (organizationId: string, body: z.input<typeof moduleStructureApplyRequestSchema>) =>
      request("POST", canonical("catalog.applyModuleStructure", { organizationId }), moduleStructureReceiptSchema, "ModuleStructureReceipt", { body: moduleStructureApplyRequestSchema.parse(body) }),
    publishModuleStructureDrivers: (organizationId: string, body: z.input<typeof moduleStructureApplyRequestSchema>) =>
      request("POST", canonical("catalog.publishModuleStructureDrivers", { organizationId }), moduleStructurePreviewResponseSchema, "ModuleStructurePreviewResponse", { body: moduleStructureApplyRequestSchema.parse(body) }),
    createBatchRegistration: (organizationId: string, body: CatalogBatchRegistrationRequest, context: CatalogWriteContext) =>
      request("POST", canonical("catalog.createBatchRegistration", { organizationId }), catalogBatchRegistrationResponseSchema,
        "CatalogBatchRegistrationResponse", { body: catalogBatchRegistrationRequestSchema.parse(body), context }),
    getCatalog: (query?: CatalogListQuery) =>
      request(
        "GET",
        canonical("catalog.get", {}, query),
        catalogDocumentResponseSchema,
        "CatalogDocumentResponse"
      ),
    listSubjects: (query?: CatalogListQuery) =>
      request(
        "GET",
        canonical("catalog.listSubjects", {}, query),
        catalogSubjectListResponseSchema,
        "CatalogSubjectListResponse"
      ),
    getSubject: (subjectId: string, query?: CatalogListQuery) =>
      request(
        "GET",
        canonical("catalog.getSubject", { subjectId }, query),
        catalogSubjectResponseSchema,
        "CatalogSubjectResponse"
      ),
    listSubjectDefinitions: (subjectId: string, query?: CatalogListQuery) =>
      request(
        "GET",
        canonical("catalog.listSubjectDefinitions", { subjectId }, query),
        catalogDefinitionListResponseSchema,
        "CatalogDefinitionListResponse"
      ),
    listDefinitions: (query?: CatalogListQuery) =>
      request(
        "GET",
        canonical("catalog.listDefinitions", {}, query),
        catalogDefinitionListResponseSchema,
        "CatalogDefinitionListResponse"
      ),
    getDefinition: (definitionId: string, query?: CatalogListQuery) =>
      request(
        "GET",
        canonical("catalog.getDefinition", { definitionId }, query),
        catalogDefinitionResponseSchema,
        "CatalogDefinitionResponse"
      ),
    getProjectConfigurations: (definitionId: string, query?: { cursor?: string; limit?: number; selectedBindingId?: string; baselineBindingId?: string; targetBindingId?: string; projectId?: string; excludeProjectId?: string; valueState?: "present"; configSetId?: string; search?: string; includeUnconfigured?: boolean; hintProjectId?: string; hintConfigSetId?: string }) => {
      const params = new URLSearchParams();
      if (query?.cursor) params.set("cursor", query.cursor);
      if (query?.limit !== undefined) params.set("limit", String(query.limit));
      if (query?.selectedBindingId) params.set("selectedBindingId", query.selectedBindingId);
      if (query?.baselineBindingId) params.set("baselineBindingId", query.baselineBindingId);
      if (query?.targetBindingId) params.set("targetBindingId", query.targetBindingId);
      if (query?.projectId) params.set("projectId", query.projectId);
      if (query?.excludeProjectId) params.set("excludeProjectId", query.excludeProjectId);
      if (query?.valueState) params.set("valueState", query.valueState);
      if (query?.configSetId) params.set("configSetId", query.configSetId);
      if (query?.search) params.set("search", query.search);
      if (query?.includeUnconfigured) params.set("includeUnconfigured", "true");
      if (query?.hintProjectId) params.set("hintProjectId", query.hintProjectId);
      if (query?.hintConfigSetId) params.set("hintConfigSetId", query.hintConfigSetId);
      return request("GET", `/api/v2/catalog/definitions/${encodeURIComponent(definitionId)}/project-configurations?${params}`,
        catalogProjectConfigurationsResponseSchema, "CatalogProjectConfigurationsResponse");
    },
    previewDefinitionDeletion: (definitionId: string) => request(
      "GET", `/api/v2/catalog/definitions/${encodeURIComponent(definitionId)}/deletion-preview`,
      catalogDefinitionDeletionPreviewResponseSchema, "CatalogDefinitionDeletionPreviewResponse"
    ),
    listDefinitionErasures: () => request("GET", "/api/v2/catalog/definition-erasures",
      catalogDefinitionErasureListResponseSchema, "CatalogDefinitionErasureListResponse"),
    retryDefinitionCleanup: (definitionId: string) => request("POST",
      `/api/v2/catalog/definition-erasures/${encodeURIComponent(definitionId)}/retry-cleanup`,
      catalogDefinitionDeletedResponseSchema, "CatalogDefinitionDeletedResponse"),
    deleteDefinition: (definitionId: string, body: CatalogDeleteDefinitionRequest) => request(
      "DELETE", `/api/v2/catalog/definitions/${encodeURIComponent(definitionId)}`,
      catalogDefinitionDeletedResponseSchema, "CatalogDefinitionDeletedResponse",
      { body: catalogDeleteDefinitionRequestSchema.parse(body) }
    ),
    listDefinitionRevisions: (definitionId: string, query?: CatalogListQuery) =>
      request(
        "GET",
        canonical("catalog.listDefinitionRevisions", { definitionId }, query),
        catalogDefinitionRevisionListResponseSchema,
        "CatalogDefinitionRevisionListResponse"
      ),
    getDefinitionRevision: (
      definitionId: string,
      revisionId: string,
      query?: CatalogListQuery
    ) =>
      request(
        "GET",
        canonical("catalog.getDefinitionRevision", { definitionId, revisionId }, query),
        catalogDefinitionRevisionResponseSchema,
        "CatalogDefinitionRevisionResponse"
      ),
    listDefinitionTimeline: (definitionId: string, query?: CatalogListQuery) =>
      request(
        "GET",
        canonical("catalog.listDefinitionTimeline", { definitionId }, query),
        catalogDefinitionTimelineResponseSchema,
        "CatalogDefinitionTimelineResponse"
      ),
    listRegistrations: (organizationId: string, query?: CatalogListQuery) =>
      request(
        "GET",
        canonical("catalog.listRegistrations", { organizationId }, query),
        catalogRegistrationListResponseSchema,
        "CatalogRegistrationListResponse"
      ),
    createRegistration: (
      organizationId: string,
      body: CatalogRegisterSubjectRequest,
      context: CatalogWriteContext
    ) =>
      request(
        "POST",
        canonical("catalog.createRegistration", { organizationId }),
        catalogRegistrationResponseSchema,
        "CatalogRegistrationResponse",
        {
          body: catalogRegisterSubjectRequestSchema.parse(body),
          context
        }
      ),
    getRegistration: (organizationId: string, registrationId: string) =>
      request(
        "GET",
        canonical("catalog.getRegistration", { organizationId, registrationId }),
        catalogRegistrationResponseSchema,
        "CatalogRegistrationResponse",
        { preserveEtag: true }
      ),
    retireRegistration: (
      organizationId: string,
      registrationId: string,
      body: CatalogRetireRegistrationRequest,
      context: CatalogWriteContext
    ) =>
      request(
        "POST",
        canonical("catalog.retireRegistration", { organizationId, registrationId }),
        catalogRegistrationResponseSchema,
        "CatalogRegistrationResponse",
        {
          body: catalogRetireRegistrationRequestSchema.parse(body),
          context
        }
      ),
    restoreRegistration: (
      organizationId: string,
      registrationId: string,
      body: CatalogRestoreRegistrationRequest,
      context: CatalogWriteContext
    ) =>
      request(
        "POST",
        canonical("catalog.restoreRegistration", { organizationId, registrationId }),
        catalogRegistrationResponseSchema,
        "CatalogRegistrationResponse",
        {
          body: catalogRestoreRegistrationRequestSchema.parse(body),
          context
        }
      ),
    changeRegistrationOwner: (organizationId: string, registrationId: string,
      body: z.infer<typeof catalogChangeRegistrationOwnerRequestSchema>, context: CatalogWriteContext) =>
      request("PATCH", canonical("catalog.changeRegistrationOwner", { organizationId, registrationId }),
        catalogRegistrationResponseSchema, "CatalogRegistrationResponse",
        { body: catalogChangeRegistrationOwnerRequestSchema.parse(body), context, preserveEtag: true }),
    getPlacement: (organizationId: string, registrationId: string) =>
      request(
        "GET",
        canonical("catalog.getPlacement", { organizationId, registrationId }),
        catalogPlacementResponseSchema,
        "CatalogPlacementResponse",
        { preserveEtag: true }
      ),
    getRegistrationRecognition: (organizationId: string, registrationId: string) =>
      request("GET", canonical("catalog.getRegistrationRecognition", { organizationId, registrationId }),
        catalogRegistrationRecognitionResponseSchema, "CatalogRegistrationRecognitionResponse", { preserveEtag: true }),
    updateRegistrationRecognition: (organizationId: string, registrationId: string, body: CatalogRegistrationRecognitionUpdate, context: CatalogWriteContext) =>
      request("PATCH", canonical("catalog.updateRegistrationRecognition", { organizationId, registrationId }),
        catalogRegistrationRecognitionResponseSchema, "CatalogRegistrationRecognitionResponse",
        { body: catalogRegistrationRecognitionUpdateSchema.parse(body), context, preserveEtag: true }),
    updatePlacement: (
      organizationId: string,
      registrationId: string,
      body: CatalogUpdatePlacementRequest,
      context: CatalogWriteContext
    ) =>
      request(
        "PATCH",
        canonical("catalog.updatePlacement", { organizationId, registrationId }),
        catalogPlacementResponseSchema,
        "CatalogPlacementResponse",
        {
          body: catalogUpdatePlacementRequestSchema.parse(body),
          context,
          preserveEtag: true
        }
      ),
    listObservations: (organizationId: string, query?: CatalogListQuery) =>
      request(
        "GET",
        canonical("catalog.listObservations", { organizationId }, query),
        catalogObservationListResponseSchema,
        "CatalogObservationListResponse"
      ),
    listDriverCompatibleDiscovery: async (
      organizationId: string,
      query?: CatalogDriverCompatibleDiscoveryQuery,
      expectedRelease?: { id: string; digest: string }
    ) => {
      if (query?.cursor !== undefined && !expectedRelease) {
        throw new WiseEffApiError("VALIDATION_FAILED", "A discovery cursor requires its catalog release pin.",
          { reason: "release-pin-required" }, "");
      }
      const page = await request("GET",
        appendDiscoveryQuery(canonical("catalog.listDriverCompatibleDiscovery", { organizationId }), query),
        catalogDriverCompatibleDiscoveryResponseSchema,
        "CatalogDriverCompatibleDiscoveryResponse",
        { context: expectedRelease ? { catalogReleaseId: expectedRelease.id } : undefined });
      if (expectedRelease && page.status === "ready" &&
          (page.catalogRelease.id !== expectedRelease.id || page.catalogRelease.digest !== expectedRelease.digest)) {
        throw new WiseEffApiError("CONFLICT", "The catalog release changed. Refresh before continuing.",
          { reason: "release-drift", expectedCatalogReleaseId: expectedRelease.id,
            currentCatalogReleaseId: page.catalogRelease.id }, "");
      }
      return page;
    },
    getObservation: (organizationId: string, observationId: string) =>
      request(
        "GET",
        canonical("catalog.getObservation", { organizationId, observationId }),
        catalogObservationResponseSchema,
        "CatalogObservationResponse"
      ),
    listReviewItems: (organizationId: string, query?: CatalogListQuery) =>
      request(
        "GET",
        canonical("catalog.listReviewItems", { organizationId }, query),
        catalogReviewItemListResponseSchema,
        "CatalogReviewItemListResponse"
      ),
    getReviewItem: (organizationId: string, reviewItemId: string) =>
      request(
        "GET",
        canonical("catalog.getReviewItem", { organizationId, reviewItemId }),
        catalogReviewItemResponseSchema,
        "CatalogReviewItemResponse"
      ),
    resolveReviewItem: (
      organizationId: string,
      reviewItemId: string,
      body: CatalogResolveReviewItemRequest,
      context: CatalogWriteContext
    ) =>
      request(
        "POST",
        canonical("catalog.resolveReviewItem", { organizationId, reviewItemId }),
        catalogReviewResolutionResponseSchema,
        "CatalogReviewResolutionResponse",
        {
          body: catalogResolveReviewItemRequestSchema.parse(body),
          context
        }
      ),
    listProposals: (query?: CatalogListQuery) =>
      request(
        "GET",
        canonical("catalog.listProposals", {}, query),
        catalogProposalListResponseSchema,
        "CatalogProposalListResponse"
      ),
    createProposal: (body: CatalogCreateProposalRequest, context: CatalogWriteContext) =>
      request(
        "POST",
        canonical("catalog.createProposal"),
        catalogProposalResponseSchema,
        "CatalogProposalResponse",
        {
          body: catalogCreateProposalRequestSchema.parse(body),
          context
        }
      ),
    getProposal: (proposalId: string) =>
      request(
        "GET",
        canonical("catalog.getProposal", { proposalId }),
        catalogProposalResponseSchema,
        "CatalogProposalResponse"
      ),
    submitProposal: (
      proposalId: string,
      body: CatalogSubmitProposalRequest,
      context: CatalogWriteContext
    ) =>
      request(
        "POST",
        canonical("catalog.submitProposal", { proposalId }),
        catalogProposalResponseSchema,
        "CatalogProposalResponse",
        {
          body: catalogSubmitProposalRequestSchema.parse(body),
          context
        }
      ),
    withdrawProposal: (
      proposalId: string,
      body: CatalogWithdrawProposalRequest,
      context: CatalogWriteContext
    ) =>
      request(
        "POST",
        canonical("catalog.withdrawProposal", { proposalId }),
        catalogProposalResponseSchema,
        "CatalogProposalResponse",
        {
          body: catalogWithdrawProposalRequestSchema.parse(body),
          context
        }
      ),
    acceptProposal: (
      proposalId: string,
      body: CatalogAcceptProposalRequest,
      context: CatalogWriteContext
    ) =>
      request(
        "POST",
        canonical("catalog.acceptProposal", { proposalId }),
        catalogProposalResponseSchema,
        "CatalogProposalResponse",
        {
          body: catalogAcceptProposalRequestSchema.parse(body),
          context
        }
      ),
    rejectProposal: (
      proposalId: string,
      body: CatalogRejectProposalRequest,
      context: CatalogWriteContext
    ) =>
      request(
        "POST",
        canonical("catalog.rejectProposal", { proposalId }),
        catalogProposalResponseSchema,
        "CatalogProposalResponse",
        {
          body: catalogRejectProposalRequestSchema.parse(body),
          context
        }
      ),
    createPublicationCandidate: (
      body: CatalogCreatePublicationCandidateRequest,
      context: Pick<CatalogWriteContext, "catalogReleaseId">
    ) =>
      request(
        "POST",
        canonical("catalog.createPublicationCandidate"),
        catalogPublicationCandidateResponseSchema,
        "CatalogPublicationCandidateResponse",
        {
          body: catalogCreatePublicationCandidateRequestSchema.parse(body),
          context
        }
      ),
    previewClaimedOwners: (context: Pick<CatalogWriteContext, "catalogReleaseId">) =>
      request("POST", canonical("catalog.createPublicationCandidate"), catalogClaimedOwnersResponseSchema,
        "CatalogPublicationPreviewResponse", { body: { claimedOwners: true }, context }),
    previewMarkdownImport: (
      body: CatalogMarkdownImportRequest,
      context: Pick<CatalogWriteContext, "catalogReleaseId">
    ) => request("POST", canonical("catalog.createPublicationCandidate"), catalogMarkdownImportResponseSchema,
      "CatalogPublicationPreviewResponse", { body: catalogCreatePublicationCandidateRequestSchema.parse(body), context }),
    getPublicationCandidate: (candidateId: string) =>
      request(
        "GET",
        canonical("catalog.getPublicationCandidate", { candidateId }),
        catalogPublicationCandidateResponseSchema,
        "CatalogPublicationCandidateResponse"
      ),
    publishPublicationCandidate: (
      candidateId: string,
      body: CatalogPublishPublicationCandidateRequest,
      context: Pick<CatalogWriteContext, "catalogReleaseId">
    ) =>
      request(
        "POST",
        canonical("catalog.publishPublicationCandidate", { candidateId }),
        catalogPublicationJobResponseSchema,
        "CatalogPublicationJobResponse",
        {
          body: catalogPublishPublicationCandidateRequestSchema.parse(body),
          context
        }
      ),
    getPublication: (jobId: string) =>
      request(
        "GET",
        canonical("catalog.getPublication", { jobId }),
        catalogPublicationJobResponseSchema,
        "CatalogPublicationJobResponse"
      ),
    getPublicationSurface: () =>
      request(
        "GET",
        canonical("catalog.getPublicationSurface"),
        catalogPublicationSurfaceResponseSchema,
        "CatalogPublicationSurfaceResponse"
      ),
    listPublications: (query?: CatalogListQuery) =>
      request(
        "GET",
        appendQuery(canonical("catalog.listPublications"), query),
        catalogPublicationJobListResponseSchema,
        "CatalogPublicationJobListResponse"
      ),
    getLegacyIdentifier: (legacyType: string, legacyId: string) =>
      request(
        "GET",
        canonical("catalog.getLegacyIdentifier", {
          legacyType: catalogLegacyIdentifierTypeSchema.parse(legacyType),
          legacyId
        }),
        catalogLegacyIdentifierResponseSchema,
        "CatalogLegacyIdentifierResponse"
      ),
    listProtectedProjectBindings: (projectId: string) =>
      request(
        "GET",
        `/api/v2/projects/${encodeURIComponent(projectId)}/parameter-bindings`,
        itemsEnvelopeSchema(projectBindingDtoSchema),
        "CatalogProtectedProjectBindingListResponse"
      ),
    listProjectBindings: (projectId: string, query?: CatalogListQuery) =>
      request(
        "GET",
        appendQuery(`/api/v2/projects/${encodeURIComponent(projectId)}/parameter-bindings`, query),
        projectParameterBindingListResponseSchema,
        "ProjectParameterBindingListResponse"
      ),
    getCanonicalBindingExport: (projectId: string, bindingId: string, projectValueId?: string) =>
      request(
        "GET",
        `/api/v2/projects/${encodeURIComponent(projectId)}/parameter-bindings/${encodeURIComponent(bindingId)}/export${projectValueId === undefined ? "" : `?${new URLSearchParams({ projectValueId })}`}`,
        catalogBindingExportResponseSchema,
        "CatalogBindingExportResponse"
      ),
    listProjectValueDrafts: (projectId: string) =>
      request(
        "GET",
        `/api/v2/projects/${encodeURIComponent(projectId)}/parameter-value-drafts`,
        projectValueDraftListResponseSchema,
        "ProjectValueDraftListResponse"
      ),
    /**
     * Canonical pending-draft removal. The legacy `DELETE /api/v1/parameter-drafts/:id`
     * targets a different table, so a tray that removed a canonical draft through it
     * silently left the draft alive on the server.
     */
    /**
     * The route enforces auth and project edit permission but no catalog-release or
     * idempotency header (unlike the publication routes), so the context is optional
     * and the request layer simply omits the headers when it is absent.
     */
    deleteProjectValueDraft: (
      projectId: string,
      draftId: string,
      context: Partial<CatalogWriteContext> = {}
    ) =>
      request(
        "DELETE",
        `/api/v2/projects/${encodeURIComponent(projectId)}/parameter-value-drafts/${encodeURIComponent(draftId)}`,
        projectValueDraftRemovedResponseSchema,
        "ProjectValueDraftRemovedResponse",
        { context }
      ),
    submitProjectValueDraft: (
      projectId: string,
      draftId: string,
      body: { assignedToUserId?: string | null } = {},
      context: CatalogWriteContext
    ) =>
      request(
        "POST",
        `/api/v2/projects/${encodeURIComponent(projectId)}/parameter-value-drafts/${encodeURIComponent(draftId)}/submit`,
        catalogValueChangeRequestResponseSchema,
        "ProjectValueChangeRequestResponse",
        { body: catalogSubmitValueChangeRequestSchema.parse(body), context }
      ),
    listProjectValueChangeRequests: (projectId: string, query?: { status?: string; mine?: boolean }) =>
      request(
        "GET",
        `/api/v2/projects/${encodeURIComponent(projectId)}/parameter-value-change-requests${query?.status || query?.mine !== undefined ? `?${new URLSearchParams({ ...(query?.status ? { status: query.status } : {}), ...(query?.mine !== undefined ? { mine: String(query.mine) } : {}) })}` : ""}`,
        catalogValueChangeRequestListResponseSchema,
        "ProjectValueChangeRequestListResponse"
      ),
    submitProjectValueBatchChangeRequest: (
      projectId: string,
      body: z.infer<typeof catalogSubmitBatchValueChangeRequestSchema>,
      context: CatalogWriteContext
    ) => request(
      "POST",
      `/api/v2/projects/${encodeURIComponent(projectId)}/parameter-value-change-requests/batches`,
      catalogBatchValueChangeRequestResponseSchema,
      "ProjectValueBatchChangeRequestResponse",
      // Source batches deduplicate by the HTTP request ID.
      { body: catalogSubmitBatchValueChangeRequestSchema.parse(body), context, requestId: context.idempotencyKey }
    ),
    listProjectValueBatchChangeRequests: (projectId: string, query?: { status?: string; mine?: boolean }) =>
      request(
        "GET",
        `/api/v2/projects/${encodeURIComponent(projectId)}/parameter-value-change-requests/batches${query?.status || query?.mine !== undefined ? `?${new URLSearchParams({ ...(query?.status ? { status: query.status } : {}), ...(query?.mine !== undefined ? { mine: String(query.mine) } : {}) })}` : ""}`,
        catalogBatchValueChangeRequestListResponseSchema,
        "ProjectValueBatchChangeRequestListResponse"
      ),
    getProjectValueBatchChangeRequest: (projectId: string, requestId: string) =>
      request(
        "GET",
        `/api/v2/projects/${encodeURIComponent(projectId)}/parameter-value-change-requests/${encodeURIComponent(requestId)}/batch`,
        catalogBatchValueChangeRequestResponseSchema,
        "ProjectValueBatchChangeRequestResponse"
      ),
    submitMemberRemovalRequest: (
      projectId: string,
      body: z.infer<typeof catalogSubmitMemberRemovalRequestSchema>,
      context: CatalogWriteContext
    ) => request(
      "POST",
      `/api/v2/projects/${encodeURIComponent(projectId)}/parameter-value-change-requests/member-removals`,
      catalogMemberRemovalRequestResponseSchema,
      "MemberRemovalRequestResponse",
      { body: catalogSubmitMemberRemovalRequestSchema.parse(body), context }
    ),
    listMemberRemovalRequests: (projectId: string, query?: { status?: string; mine?: boolean }) =>
      request(
        "GET",
        `/api/v2/projects/${encodeURIComponent(projectId)}/parameter-value-change-requests/member-removals${query?.status || query?.mine !== undefined ? `?${new URLSearchParams({ ...(query?.status ? { status: query.status } : {}), ...(query?.mine !== undefined ? { mine: String(query.mine) } : {}) })}` : ""}`,
        catalogMemberRemovalRequestListResponseSchema,
        "MemberRemovalRequestListResponse"
      ),
    getMemberRemovalRequest: (projectId: string, requestId: string) => request(
      "GET",
      `/api/v2/projects/${encodeURIComponent(projectId)}/parameter-value-change-requests/${encodeURIComponent(requestId)}/member-removal`,
      catalogMemberRemovalRequestResponseSchema,
      "MemberRemovalRequestResponse"
    ),
    reviewMemberRemovalRequest: (
      projectId: string,
      requestId: string,
      body: z.infer<typeof catalogReviewMemberRemovalRequestSchema>,
      context: CatalogWriteContext
    ) => request(
      "POST",
      `/api/v2/projects/${encodeURIComponent(projectId)}/parameter-value-change-requests/${encodeURIComponent(requestId)}/review`,
      catalogMemberRemovalRequestResponseSchema,
      "MemberRemovalRequestResponse",
      { body: catalogReviewMemberRemovalRequestSchema.parse(body), context }
    ),
    withdrawMemberRemovalRequest: (
      projectId: string,
      requestId: string,
      context: CatalogWriteContext
    ) => request(
      "POST",
      `/api/v2/projects/${encodeURIComponent(projectId)}/parameter-value-change-requests/${encodeURIComponent(requestId)}/withdraw`,
      catalogMemberRemovalRequestResponseSchema,
      "MemberRemovalRequestResponse",
      { context }
    ),
    reviewProjectValueChangeRequest: (
      projectId: string,
      requestId: string,
      body: { decision: "approve" | "reject"; note?: string | null; batchProofDigest?: string;
        draftImpactDigest?: string; decisionProofDigest?: string },
      context: CatalogWriteContext
    ) =>
      request(
        "POST",
        `/api/v2/projects/${encodeURIComponent(projectId)}/parameter-value-change-requests/${encodeURIComponent(requestId)}/review`,
        catalogValueChangeReviewResponseSchema,
        "ProjectValueChangeReviewResponse",
        { body: catalogReviewValueChangeRequestSchema.parse(body), context }
      ),
    getProjectValueChangeSourceDiff: (projectId: string, requestId: string) =>
      request(
        "GET",
        `/api/v2/projects/${encodeURIComponent(projectId)}/parameter-value-change-requests/${encodeURIComponent(requestId)}/source-diff`,
        catalogValueChangeSourceDiffResponseSchema,
        "CatalogValueChangeSourceDiffResponse"
      ),
    getProjectValueConflictDecision: (projectId: string, requestId: string) =>
      request(
        "GET",
        `/api/v2/projects/${encodeURIComponent(projectId)}/parameter-value-change-requests/${encodeURIComponent(requestId)}/conflict-decision`,
        canonicalSourceConflictDecisionResponseSchema,
        "CanonicalSourceConflictDecisionResponse"
      ),
    withdrawProjectValueChangeRequest: (
      projectId: string,
      requestId: string,
      context: CatalogWriteContext
    ) =>
      request(
        "POST",
        `/api/v2/projects/${encodeURIComponent(projectId)}/parameter-value-change-requests/${encodeURIComponent(requestId)}/withdraw`,
        catalogValueChangeWithdrawalResponseSchema,
        "ProjectValueChangeWithdrawalResponse",
        { context }
      ),
    getCanonicalBindingChangeHistory: (projectId: string, bindingId: string, limit?: number) =>
      request(
        "GET",
        `/api/v2/projects/${encodeURIComponent(projectId)}/parameter-bindings/${encodeURIComponent(bindingId)}/change-history${
          limit === undefined ? "" : `?limit=${encodeURIComponent(String(limit))}`
        }`,
        catalogBindingChangeHistoryListResponseSchema,
        "BindingChangeHistoryListResponse"
      ),
    getBindingHistory: (projectId: string, bindingId: string, query?: CatalogListQuery) =>
      request(
        "GET",
        appendQuery(
          `/api/v2/projects/${encodeURIComponent(projectId)}/bindings/${encodeURIComponent(bindingId)}/history`,
          query
        ),
        bindingHistoryListResponseSchema,
        "BindingHistoryListResponse"
      ),
    getBindingCompare: (projectId: string, bindingId: string) =>
      request(
        "GET",
        `/api/v2/projects/${encodeURIComponent(projectId)}/bindings/${encodeURIComponent(bindingId)}/compare`,
        bindingCompareListResponseSchema,
        "BindingCompareListResponse"
      ),
    createBindingDraft: (
      projectId: string,
      bindingId: string,
      body: CatalogCreateBindingDraftRequest,
      context: CatalogWriteContext
    ) =>
      request(
        "POST",
        `/api/v2/projects/${encodeURIComponent(projectId)}/parameter-bindings/${encodeURIComponent(bindingId)}/drafts`,
        bindingDraftResponseSchema,
        "BindingDraftResponse",
        {
          body: catalogCreateBindingDraftRequestSchema.parse(body),
          context
        }
      ),

    previewDefinitionReplacement: (
      body: CatalogReplacementPreviewRequest,
      context: CatalogWriteContext
    ) =>
      request(
        "POST",
        canonical("catalog.previewDefinitionReplacement"),
        catalogReplacementPreviewResponseSchema,
        "CatalogReplacementPreviewResponse",
        { body: catalogReplacementPreviewRequestSchema.parse(body), context }
      ),
    listDefinitionReplacements: (query?: CatalogListQuery) =>
      request(
        "GET",
        appendQuery(canonical("catalog.listDefinitionReplacements"), query),
        catalogReplacementListResponseSchema,
        "CatalogReplacementListResponse"
      ),
    createDefinitionReplacement: (
      body: CatalogCreateReplacementRequest,
      context: CatalogWriteContext
    ) =>
      request(
        "POST",
        canonical("catalog.createDefinitionReplacement"),
        catalogReplacementResponseSchema,
        "CatalogReplacementResponse",
        { body: catalogCreateReplacementRequestSchema.parse(body), context }
      ),
    getDefinitionReplacement: (replacementId: string) =>
      request(
        "GET",
        canonical("catalog.getDefinitionReplacement", { replacementId }),
        catalogReplacementResponseSchema,
        "CatalogReplacementResponse"
      ),
    continueDefinitionReplacement: (
      replacementId: string,
      body: CatalogContinueReplacementRequest,
      context: CatalogWriteContext
    ) =>
      request(
        "POST",
        canonical("catalog.continueDefinitionReplacement", { replacementId }),
        catalogReplacementResponseSchema,
        "CatalogReplacementResponse",
        { body: catalogContinueReplacementRequestSchema.parse(body), context }
      ),
    createNodeEnablementDraft: (
      projectId: string,
      body: CatalogCreateNodeEnablementDraftRequest,
      context: CatalogWriteContext
    ) =>
      request(
        "POST",
        `/api/v2/projects/${encodeURIComponent(projectId)}/node-enablement-drafts`,
        nodeEnablementDraftResponseSchema,
        "NodeEnablementDraftResponse",
        {
          body: catalogCreateNodeEnablementDraftRequestSchema.parse(body),
          context
        }
      ),
    invokeRetiredLegacyRoute: async (routeId: (typeof parameterCatalogLegacyWriteRouteIds)[number]) => {
      void routeId;
      const gone = await request(
        "POST",
        "/api/v2/parameter-specs",
        catalogLegacyGoneResponseSchema,
        "CatalogLegacyGoneResponse"
      );
      return gone;
    }
  };

  const _methodCoverage: typeof parameterCatalogClientMethodByRouteId = {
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
    "catalog.exportModuleStructure": "exportModuleStructure",
    "catalog.previewModuleStructure": "previewModuleStructure",
    "catalog.applyModuleStructure": "applyModuleStructure",
    "catalog.publishModuleStructureDrivers": "publishModuleStructureDrivers",
    "catalog.createRegistration": "createRegistration",
    "catalog.getRegistration": "getRegistration",
    "catalog.retireRegistration": "retireRegistration",
    "catalog.restoreRegistration": "restoreRegistration",
    "catalog.changeRegistrationOwner": "changeRegistrationOwner",
    "catalog.getPlacement": "getPlacement",
    "catalog.updatePlacement": "updatePlacement",
    "catalog.getRegistrationRecognition": "getRegistrationRecognition",
    "catalog.updateRegistrationRecognition": "updateRegistrationRecognition",
    "catalog.listObservations": "listObservations",
    "catalog.listDriverCompatibleDiscovery": "listDriverCompatibleDiscovery",
    "catalog.getObservation": "getObservation",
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
    "catalog.getPublication": "getPublication",
    "catalog.getPublicationSurface": "getPublicationSurface",
    "catalog.listPublications": "listPublications",
    "catalog.getLegacyIdentifier": "getLegacyIdentifier",
    "catalog.previewDefinitionReplacement": "previewDefinitionReplacement",
    "catalog.listDefinitionReplacements": "listDefinitionReplacements",
    "catalog.createDefinitionReplacement": "createDefinitionReplacement",
    "catalog.getDefinitionReplacement": "getDefinitionReplacement",
    "catalog.continueDefinitionReplacement": "continueDefinitionReplacement"
  };
  void _methodCoverage;

  return client;
}

export type ParameterCatalogClient = ReturnType<typeof createParameterCatalogClient>;
