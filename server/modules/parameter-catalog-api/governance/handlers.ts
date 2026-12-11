import { createHash } from "node:crypto";
import { registrationRecognitionEtag } from "../../parameter-modules/recognitionSettings";
import { decodeCatalogCursor, encodeCatalogCursor, fingerprintCatalogQuery } from "../../catalog-kernel/runtime/cursors";
import {
  catalogAcceptProposalRequestSchema,
  catalogBatchRegistrationRequestSchema,
  catalogContinueReplacementRequestSchema,
  catalogCreateProposalRequestSchema,
  catalogCreateReplacementRequestSchema,
  catalogRegisterSubjectRequestSchema,
  catalogRejectProposalRequestSchema,
  catalogReplacementPreviewRequestSchema,
  catalogResolveReviewItemRequestSchema,
  catalogRestoreRegistrationRequestSchema,
  catalogChangeRegistrationOwnerRequestSchema,
  catalogRetireRegistrationRequestSchema,
  catalogSubmitProposalRequestSchema,
  catalogUpdatePlacementRequestSchema,
  catalogRegistrationRecognitionUpdateSchema,
  catalogWithdrawProposalRequestSchema,
} from "../../contracts/dtoSchemas/parameterCatalog";
import {
  CatalogSubjectId,
  DefinitionProposalId,
  DefinitionRevisionId,
  ParameterDefinitionId,
  ReviewItemEtag,
  ReviewItemId,
  SubjectPlacementId,
  SubjectRegistrationId,
  reviewReasons,
  type CatalogReleasePin,
  type CatalogSubjectKind,
  type PlacementIntent,
  type ReviewReason,
} from "../../parameter-catalog-contract/index";
import type {
  AcceptProposalCommand,
  CreateDraftProposalCommand,
  ProposalTrustedContext,
  PublicationReference,
  SubmitExistingProposalCommand,
} from "../../parameter-governance/proposals/command";
import type { RegistrationCommand } from "../../parameter-governance/registration/command";
import type { RegistrationFailure } from "../../parameter-governance/registration/failures";
import type { DefinitionReplacementFailure } from "../../parameter-catalog-migration/types";
import type { SupportedDefinitionContent } from "../../catalog-publication/builder/types";
import type { ReviewQueueFailure, ReviewQueueTrustedContext } from "../../parameter-governance/review/types";
import type { ResolveReviewItemCommand } from "../../parameter-governance/resolveReviewItem/command";
import type { GovernanceFailure } from "../../parameter-governance/resolveReviewItem/failures";
import type { ProposalCommand } from "../../parameter-governance/proposals/command";
import type { ProposalFailure } from "../../parameter-governance/proposals/failures";
import {
  catalogDefinitionReplacementCommandByRouteId,
  catalogBatchRegistrationCommandByRouteId,
  catalogBatchRegistrationRoutes,
  catalogBatchRegistrationWriteRouteIds,
  catalogDefinitionReplacementIfMatchRouteIds,
  catalogDefinitionReplacementRoutes,
  catalogDefinitionReplacementWriteRouteIds,
  catalogGovernanceCommandByRouteId,
  catalogGovernanceIfMatchRouteIds,
  catalogGovernanceRoutes,
  catalogGovernanceWriteRouteIds,
  catalogRecognitionCommandByRouteId,
  catalogRecognitionRoutes,
  catalogModuleStructureCommandByRouteId,
  catalogModuleStructureRoutes,
  type CatalogGovernanceCommandName,
} from "./mapping";
import {
  listEnvelope,
  mapDefinitionReplacement,
  mapDefinitionReplacementPreview,
  mapObservation,
  mapPlacement,
  mapProposalRecord,
  mapProposalResult,
  mapRegistrationRecord,
  mapRegistrationResult,
  mapReviewItem,
  mapReviewResolution,
  placementEtag,
  proposalEtag,
  registrationEtag,
  replacementEtag,
  reviewEtag,
} from "./dto";
import {
  CatalogGovernanceQueryError,
  catalogGovernanceOk,
  catalogGovernanceError,
  catalogNotReady,
  conflict,
  forbidden,
  mapGovernanceQueryError,
  notFound,
  releaseDrift,
  revisionConflict,
  selfApprovalForbidden,
  subjectNotPublished,
  unauthenticated,
  validationFailed,
} from "./errors";
import {
  catalogReleaseHeader,
  idempotencyKeyHeader,
  ifMatchHeader,
  parseEtagVersion,
  queryValue,
  stripSpoofHeaders,
  unquoteEtag,
} from "./query";
import type {
  CatalogGovernancePorts,
  CatalogGovernanceRequest,
  CatalogGovernanceResponse,
  CatalogGovernanceRouteId,
  RegistrationRecord,
  TrustedGovernanceScope,
} from "./types";

const ifMatchRequired = new Set<string>([
  "catalog.updateRegistrationRecognition",
  ...catalogGovernanceIfMatchRouteIds,
  ...catalogDefinitionReplacementIfMatchRouteIds,
]);
const writeRoutes = new Set<string>([
  "catalog.updateRegistrationRecognition",
  ...catalogGovernanceWriteRouteIds,
  ...catalogDefinitionReplacementWriteRouteIds,
  ...catalogBatchRegistrationWriteRouteIds,
]);
const reviewReasonSet = new Set<string>(reviewReasons);

const allGovernanceRoutes = [...catalogGovernanceRoutes, ...catalogDefinitionReplacementRoutes, ...catalogBatchRegistrationRoutes, ...catalogRecognitionRoutes, ...catalogModuleStructureRoutes];

const catalogGovernanceRouteTable = allGovernanceRoutes
  .map((route) => {
    const segments = route.path.split("/").filter(Boolean);
    return {
      id: route.id as CatalogGovernanceRouteId,
      method: route.method,
      path: route.path,
      segments,
      staticCount: segments.filter((segment) => !segment.startsWith(":")).length,
    };
  })
  .sort(
    (left, right) =>
      right.segments.length - left.segments.length || right.staticCount - left.staticCount,
  );

export function matchCatalogGovernanceRoute(
  method: string,
  path: string,
): { readonly id: CatalogGovernanceRouteId; readonly params: Record<string, string> } | null {
  const pathSegments = path.split("/").filter(Boolean);
  for (const route of catalogGovernanceRouteTable) {
    if (route.method !== method.toUpperCase()) {
      continue;
    }
    if (route.segments.length !== pathSegments.length) {
      continue;
    }
    const params: Record<string, string> = {};
    let matched = true;
    for (let index = 0; index < route.segments.length; index += 1) {
      const expected = route.segments[index]!;
      const actual = pathSegments[index]!;
      if (expected.startsWith(":")) {
        try {
          params[expected.slice(1)] = decodeURIComponent(actual);
        } catch {
          matched = false;
          break;
        }
      } else if (expected !== actual) {
        matched = false;
        break;
      }
    }
    if (matched) {
      return { id: route.id, params };
    }
  }
  return null;
}

function asCommandName(id: CatalogGovernanceRouteId): CatalogGovernanceCommandName {
  if (id in catalogModuleStructureCommandByRouteId) return catalogModuleStructureCommandByRouteId[id as keyof typeof catalogModuleStructureCommandByRouteId];
  if (id in catalogRecognitionCommandByRouteId) return catalogRecognitionCommandByRouteId[id as keyof typeof catalogRecognitionCommandByRouteId];
  if (id in catalogBatchRegistrationCommandByRouteId) {
    return catalogBatchRegistrationCommandByRouteId[id as keyof typeof catalogBatchRegistrationCommandByRouteId];
  }
  if (id in catalogGovernanceCommandByRouteId) {
    return catalogGovernanceCommandByRouteId[id as keyof typeof catalogGovernanceCommandByRouteId];
  }
  return catalogDefinitionReplacementCommandByRouteId[
    id as keyof typeof catalogDefinitionReplacementCommandByRouteId
  ];
}

function reviewContext(scope: TrustedGovernanceScope): ReviewQueueTrustedContext {
  if (scope.actorKind === "org-admin") {
    return {
      actorKind: "org-admin",
      principalId: scope.principalId,
      organizationId: scope.organizationId,
    };
  }
  if (scope.actorKind === "platform-admin") {
    return { actorKind: "platform-admin", principalId: scope.principalId };
  }
  if (scope.actorKind === "agent") {
    return { actorKind: "agent", principalId: scope.principalId };
  }
  return {
    actorKind: "org-member",
    principalId: scope.principalId,
    organizationId: scope.organizationId,
  };
}

function registrationContext(
  scope: TrustedGovernanceScope,
  requestId: string,
): Extract<import("../../parameter-governance/registration/command").TrustedInvocationContext, { actorKind: "org-admin" | "platform-admin" }> | null {
  if (scope.actorKind !== "org-admin" && scope.actorKind !== "platform-admin") {
    return null;
  }
  return { actorKind: scope.actorKind, principalId: scope.principalId,
    ...(scope.trustedActor?.initiator === "user" ? { invocation: scope.trustedActor, requestId } : {}) };
}

function proposalAuthorContext(scope: TrustedGovernanceScope): ProposalTrustedContext | null {
  if (scope.actorKind !== "org-admin") {
    return null;
  }
  return { actorKind: "org-admin", principalId: scope.principalId,
    ...(scope.trustedActor?.initiator === "user" ? {invocation:scope.trustedActor} : {}) };
}

function proposalReviewerContext(scope: TrustedGovernanceScope): ProposalTrustedContext | null {
  if (scope.actorKind !== "platform-admin") {
    return null;
  }
  return { actorKind: "platform-admin", principalId: scope.principalId };
}

function queryScope(
  scope: TrustedGovernanceScope,
  request: CatalogGovernanceRequest,
  pin: CatalogReleasePin,
) {
  return {
    organizationId: request.params.organizationId ?? scope.organizationId,
    catalogReleaseId: pin.id,
    principalId: scope.principalId,
  };
}

async function resolveSubjectKind(
  ports: CatalogGovernancePorts,
  scope: TrustedGovernanceScope,
  subjectId: string,
): Promise<CatalogSubjectKind | null> {
  if (ports.resolveSubjectKind) {
    return ports.resolveSubjectKind(subjectId);
  }
  return scope.defaultSubjectKind;
}

async function resolveDestinationModuleId(
  ports: CatalogGovernancePorts,
  scope: TrustedGovernanceScope,
  input: {
    readonly organizationId: string;
    readonly subjectKind: CatalogSubjectKind;
    readonly placement: PlacementIntent;
    readonly destinationModuleId?: string;
  },
): Promise<string | null> {
  if (ports.resolveDestinationModuleId) {
    return ports.resolveDestinationModuleId(input);
  }
  if (input.destinationModuleId !== undefined) return null;
  return scope.defaultDestinationModuleId || null;
}

function parsePlacement(value: unknown): PlacementIntent | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const record = value as { mode?: unknown; parentPlacementId?: unknown; displayName?: unknown };
  if (record.mode === "use-default") {
    return { mode: "use-default" };
  }
  if (
    record.mode === "choose-parent" &&
    typeof record.parentPlacementId === "string" &&
    typeof record.displayName === "string"
  ) {
    try {
      return {
        mode: "choose-parent",
        parentPlacementId: SubjectPlacementId(record.parentPlacementId),
        displayName: record.displayName,
      };
    } catch {
      return null;
    }
  }
  return null;
}

async function requirePin(
  ports: CatalogGovernancePorts,
  request: CatalogGovernanceRequest,
  options: { readonly requireHeader: boolean },
): Promise<
  | { ok: true; pin: CatalogReleasePin; offered: string | undefined }
  | { ok: false; response: CatalogGovernanceResponse }
> {
  const pin = await ports.currentRelease();
  if (!pin) {
    return { ok: false, response: catalogNotReady(request.requestId) };
  }
  const offered = catalogReleaseHeader(request.headers);
  if (options.requireHeader && !offered) {
    return { ok: false, response: validationFailed(request.requestId, "X-WiseEff-Catalog-Release") };
  }
  if (offered && offered !== pin.id) {
    return { ok: false, response: releaseDrift(request.requestId, offered, pin.id) };
  }
  return { ok: true, pin, offered };
}

function requireWriteHeaders(
  request: CatalogGovernanceRequest,
  routeId: CatalogGovernanceRouteId,
): CatalogGovernanceResponse | null {
  if (!writeRoutes.has(routeId)) {
    return null;
  }
  if (routeId !== "catalog.createRegistration" && routeId !== "catalog.createProposal") {
    if (!catalogReleaseHeader(request.headers)) {
      return validationFailed(request.requestId, "X-WiseEff-Catalog-Release");
    }
  } else if (!catalogReleaseHeader(request.headers)) {
    return validationFailed(request.requestId, "X-WiseEff-Catalog-Release");
  }
  if (!idempotencyKeyHeader(request.headers)) {
    return revisionConflict(request.requestId);
  }
  if (ifMatchRequired.has(routeId) && !ifMatchHeader(request.headers)) {
    return revisionConflict(request.requestId);
  }
  return null;
}

function authorizeRead(
  scope: TrustedGovernanceScope,
  request: CatalogGovernanceRequest,
): CatalogGovernanceResponse | null {
  if (!scope.canReadGovernance) {
    return forbidden(request.requestId);
  }
  const organizationId = request.params.organizationId;
  if (organizationId && organizationId !== scope.organizationId && scope.actorKind !== "platform-admin") {
    return notFound(request.requestId);
  }
  return null;
}

function authorizeOrganizationWrite(
  scope: TrustedGovernanceScope,
  request: CatalogGovernanceRequest,
): CatalogGovernanceResponse | null {
  if ((scope.actorKind !== "org-admin" && scope.actorKind !== "platform-admin") || !scope.canMutateOrganization) {
    return forbidden(request.requestId);
  }
  const organizationId = request.params.organizationId ?? scope.organizationId;
  if (organizationId !== scope.organizationId) {
    return forbidden(request.requestId);
  }
  return null;
}

function authorizeProposalReview(
  scope: TrustedGovernanceScope,
  request: CatalogGovernanceRequest,
): CatalogGovernanceResponse | null {
  if (scope.actorKind !== "platform-admin" || !scope.canReviewProposals) {
    return forbidden(request.requestId);
  }
  return null;
}

function mapRegistrationFailure(
  error: RegistrationFailure,
  requestId: string,
): CatalogGovernanceResponse {
  switch (error.kind) {
    case "release-drift":
    case "catalog-drift":
      return releaseDrift(requestId, error.kind === "release-drift" ? error.expected.id : "current", "current");
    case "subject-not-published":
      return subjectNotPublished(requestId);
    case "subject-retired":
      return conflict(requestId, "subject-retired");
    case "synchronization-busy":
      return catalogNotReady(requestId);
    case "placement-conflict":
      return conflict(requestId, "placement-conflict");
    case "placement-occupied":
      return conflict(requestId, "placement-occupied");
    case "revision-conflict":
    case "registration-conflict":
      return revisionConflict(requestId);
    case "auto-restore-forbidden":
    case "restore-required":
      return conflict(requestId, "registration-required");
    case "permission-denied":
      return forbidden(requestId);
    case "invalid-command":
      if (["请登记其所属驱动", "请操作其所属驱动", "请调整其所属驱动的归属"].includes(error.reason)) {
        return catalogGovernanceError({ status: 400, code: "VALIDATION_FAILED", message: error.reason, requestId, details: { retryable: false } });
      }
      return validationFailed(requestId, error.reason);
    case "registration-not-found":
      return notFound(requestId);
    case "invalid-placement-parent":
      return conflict(requestId, "invalid-placement-parent");
  }
}

function mapReviewFailure(error: ReviewQueueFailure, requestId: string): CatalogGovernanceResponse {
  switch (error.kind) {
    case "permission-denied":
      return forbidden(requestId);
    case "stale-candidate":
      return releaseDrift(
        requestId,
        error.capturedRelease.id,
        error.currentRelease?.id ?? "current",
      );
    case "duplicate-group":
      return revisionConflict(requestId);
    case "review-item-not-found":
      return notFound(requestId);
    case "invalid-query":
      return validationFailed(requestId, error.reason);
  }
}

function mapGovernanceFailure(error: GovernanceFailure, requestId: string): CatalogGovernanceResponse {
  if ("sqlstate" in error || "registrationId" in error || error.kind === "invalid-command") {
    return mapRegistrationFailure(error as RegistrationFailure, requestId);
  }
  if (error.kind === "review-item-not-found") {
    return notFound(requestId);
  }
  if (error.kind === "revision-conflict") {
    return revisionConflict(requestId);
  }
  if (error.kind === "permission-denied") {
    return forbidden(requestId);
  }
  return mapRegistrationFailure(error, requestId);
}

function mapProposalFailure(error: ProposalFailure, requestId: string): CatalogGovernanceResponse {
  switch (error.kind) {
    case "proposal-replay-unavailable":
      return catalogGovernanceError({ status: 503, code: "SERVICE_UNAVAILABLE", message: "The original proposal response is unavailable.", requestId, reason: "proposal-replay-unavailable", details: { retryable: false } });
    case "proposal-stale":
      return conflict(requestId, "proposal-stale");
    case "proposal-self-approval-forbidden":
      return selfApprovalForbidden(requestId);
    case "permission-denied":
      return forbidden(requestId);
    case "revision-conflict":
      return revisionConflict(requestId);
    case "invalid-command":
      return validationFailed(requestId, error.reason);
    case "proposal-not-found":
      return notFound(requestId);
    case "invalid-transition":
      return revisionConflict(requestId);
  }
}

function mapDefinitionReplacementFailure(
  error: DefinitionReplacementFailure,
  requestId: string,
): CatalogGovernanceResponse {
  switch (error.kind) {
    case "not-found":
      return notFound(requestId);
    case "permission-denied":
      return forbidden(requestId);
    case "current-project-references":
      return catalogGovernanceError({ status: 409, code: "CONFLICT", requestId, reason: "candidate-stale",
        message: "This Definition has current project references. Select the actual projects and use the migration workflow.",
        details: { replacement: error.kind, currentReferenceCount: error.currentReferenceCount, retryable: false } });
    case "replacement-target-unavailable":
      return catalogGovernanceError({ status: 409, code: "CONFLICT", requestId, reason: "candidate-stale",
        message: "The published replacement identity is no longer available in the current Catalog. Refresh and inspect its history.",
        details: { replacement: error.kind, retryable: false } });
    case "invalid-command":
      return validationFailed(requestId, error.reason);
    case "release-drift":
      return releaseDrift(requestId, error.expected.id, error.actual.id);
    case "synchronization-busy":
      return catalogNotReady(requestId);
    case "stale-preview":
      return catalogGovernanceError({
        status: 409,
        code: "CONFLICT",
        message: "The preview is stale. Refresh and reconfirm before continuing.",
        reason: "revision-conflict",
        requestId,
        details: {
          expectedFingerprint: error.expectedFingerprint,
          actualFingerprint: error.actualFingerprint,
          retryable: false,
        },
      });
    case "revision-conflict":
      return catalogGovernanceError({
        status: 409,
        code: "CONFLICT",
        message: "The resource changed. Refresh and reconfirm before continuing.",
        reason: "revision-conflict",
        requestId,
        details: {
          storedFingerprint: error.storedFingerprint,
          attemptedFingerprint: error.attemptedFingerprint,
          retryable: false,
        },
      });
    case "target-identity-conflict":
      return catalogGovernanceError({ status: 409, code: "CONFLICT", requestId, reason: "candidate-stale",
        message: "The target identity already exists. Open the existing Definition or choose a different identity.",
        details: { replacement: error.kind, identityConflict: error.reason,
          ...(error.existingDefinitionId ? { existingDefinitionId: error.existingDefinitionId, subjectId: error.subjectId } : {}), retryable: false } });
    case "registration-required":
      return conflict(requestId, "registration-required");
    case "preview-unavailable":
      if (error.reason === "publication-frozen" || error.reason === "publication-policy-disabled" ||
          error.reason === "publication-self-approval-forbidden") {
        return catalogGovernanceError({ status: error.reason === "publication-frozen" ? 409 : 403,
          code: error.reason === "publication-frozen" ? "CONFLICT" : "FORBIDDEN", requestId,
          reason: error.reason, message: "Current publication policy blocks this replacement." });
      }
      return catalogGovernanceError({
        status: 409,
        code: "CONFLICT",
        message: "The preview cannot be produced for this request.",
        reason: "candidate-stale",
        requestId,
        details: { preview: error.reason, retryable: false },
      });
    case "publication-unavailable":
      return catalogNotReady(requestId);
    case "one-current-successor":
    case "replacement-chain":
      return revisionConflict(requestId);
    case "incompatible-value":
    case "pending-work-conflict":
    case "unsupported-source-format":
    case "missing-source-provenance":
    case "ambiguous-source-match":
    case "coupled-source-impact":
      return catalogGovernanceError({
        status: 409,
        code: "CONFLICT",
        message: "The replacement was refused for the affected project.",
        reason: "registration-required",
        requestId,
        details: { ...error, retryable: false },
      });
  }
}

function placementFromResult(
  result: { placementId: string; moduleId?: string | null },
): RegistrationRecord["placement"] {
  return {
    id: result.placementId,
    ...(result.moduleId ? { moduleId: result.moduleId } : {}),
    displayName: result.moduleId ?? "未设置模块 (unset)",
    parentPlacementId: null,
  };
}

function parseReviewReason(value: string): ReviewReason | null {
  return reviewReasonSet.has(value) ? (value as ReviewReason) : null;
}

async function handleCreateRegistration(
  ports: CatalogGovernancePorts,
  scope: TrustedGovernanceScope,
  request: CatalogGovernanceRequest,
): Promise<CatalogGovernanceResponse> {
  const denied = authorizeOrganizationWrite(scope, request);
  if (denied) return denied;
  const parsed = catalogRegisterSubjectRequestSchema.safeParse(request.body);
  if (!parsed.success) {
    return validationFailed(request.requestId, "body");
  }
  const pin = await requirePin(ports, request, { requireHeader: true });
  if (!pin.ok) return pin.response;
  const idempotencyKey = idempotencyKeyHeader(request.headers);
  if (!idempotencyKey) return revisionConflict(request.requestId);
  const placement = parsePlacement(parsed.data.placement);
  if (!placement) return validationFailed(request.requestId, "placement");
  let subjectId: ReturnType<typeof CatalogSubjectId>;
  try {
    subjectId = CatalogSubjectId(parsed.data.subjectId);
  } catch {
    return validationFailed(request.requestId, "subjectId");
  }
  const context = registrationContext(scope, request.requestId);
  if (!context) return forbidden(request.requestId);
  const organizationId = request.params.organizationId ?? scope.organizationId;
  const subjectKind = await resolveSubjectKind(ports, scope, subjectId);
  if (!subjectKind) return validationFailed(request.requestId, "subjectId");
  const destinationModuleId = parsed.data.status === "retired" ? undefined : parsed.data.newDestination
    ? `pmod_canonical_${createHash("sha256").update(JSON.stringify([organizationId, subjectId, idempotencyKey])).digest("hex").slice(0, 32)}`
    : await resolveDestinationModuleId(ports, scope, {
    organizationId,
    subjectKind,
    placement,
    destinationModuleId: parsed.data.destinationModuleId,
  });
  if (parsed.data.status !== "retired" && !destinationModuleId) return validationFailed(request.requestId, "destinationModuleId");
  const command: RegistrationCommand = parsed.data.status === "retired" ? {
    kind: "retire-unregistered", organizationId, subjectId, expectedRelease: pin.pin,
    idempotencyKey, context, reason: parsed.data.reason!.trim(),
  } : {
    kind: "register",
    organizationId,
    subjectId,
    subjectKind,
    expectedRelease: pin.pin,
    placement,
    destinationModuleId: destinationModuleId!,
    ...(parsed.data.newDestination ? { newDestination: parsed.data.newDestination } : {}),
    method: "explicit",
    proof: { reason: parsed.data.reason ?? "explicit-registration", ...(parsed.data.newDestination ? { newDestination: parsed.data.newDestination } : {}) },
    idempotencyKey,
    context,
  };
  const result = await ports.executeRegistration(command);
  if (!result.ok) return mapRegistrationFailure(result.error, request.requestId);
  const placementDto = placementFromResult(result.value);
  return catalogGovernanceOk({
    status: 201,
    body: { item: mapRegistrationResult(result.value, placementDto) },
    requestId: request.requestId,
    catalogReleaseId: result.value.release.id,
    etag: registrationEtag(result.value),
  });
}

async function handleRetireOrRestore(
  ports: CatalogGovernancePorts,
  scope: TrustedGovernanceScope,
  request: CatalogGovernanceRequest,
  kind: "retire" | "restore" | "change-owner",
): Promise<CatalogGovernanceResponse> {
  const denied = authorizeOrganizationWrite(scope, request);
  if (denied) return denied;
  const schema =
    kind === "change-owner" ? catalogChangeRegistrationOwnerRequestSchema : kind === "retire" ? catalogRetireRegistrationRequestSchema : catalogRestoreRegistrationRequestSchema;
  const parsed = schema.safeParse(request.body);
  if (!parsed.success) return validationFailed(request.requestId, "body");
  const pin = await requirePin(ports, request, { requireHeader: true });
  if (!pin.ok) return pin.response;
  const idempotencyKey = idempotencyKeyHeader(request.headers);
  if (!idempotencyKey) return revisionConflict(request.requestId);
  let registrationId: ReturnType<typeof SubjectRegistrationId>;
  try {
    registrationId = SubjectRegistrationId(request.params.registrationId ?? "");
  } catch {
    return validationFailed(request.requestId, "registrationId");
  }
  const context = registrationContext(scope, request.requestId);
  if (!context) return forbidden(request.requestId);
  const offered = ifMatchHeader(request.headers) ?? "";
  const prefix = `${registrationId}:`;
  const token = unquoteEtag(offered);
  const expectedRegistrationVersion = token.startsWith(prefix) ? token.slice(prefix.length) : "";
  if (!/^(active|retired):\d+$/.test(expectedRegistrationVersion) || offered !== `"${prefix}${expectedRegistrationVersion}"`) {
    return revisionConflict(request.requestId);
  }
  const base = {
    organizationId: request.params.organizationId ?? scope.organizationId,
    registrationId,
    expectedRelease: pin.pin,
    expectedRegistrationVersion,
    idempotencyKey,
    context,
    reason: parsed.data.reason,
  };
  const command: RegistrationCommand = kind === "change-owner"
    ? { ...base, kind, ownerSubjectId: CatalogSubjectId(catalogChangeRegistrationOwnerRequestSchema.parse(request.body).ownerSubjectId) }
    : { ...base, kind };
  const result = await ports.executeRegistration(command);
  if (!result.ok) return mapRegistrationFailure(result.error, request.requestId);
  const placementDto = placementFromResult(result.value);
  return catalogGovernanceOk({
    body: { item: mapRegistrationResult(result.value, placementDto) },
    requestId: request.requestId,
    catalogReleaseId: result.value.release.id,
    etag: registrationEtag(result.value),
  });
}

async function handleUpdatePlacement(
  ports: CatalogGovernancePorts,
  scope: TrustedGovernanceScope,
  request: CatalogGovernanceRequest,
): Promise<CatalogGovernanceResponse> {
  const denied = authorizeOrganizationWrite(scope, request);
  if (denied) return denied;
  const parsed = catalogUpdatePlacementRequestSchema.safeParse(request.body);
  if (!parsed.success) return validationFailed(request.requestId, "body");
  const pin = await requirePin(ports, request, { requireHeader: true });
  if (!pin.ok) return pin.response;
  const idempotencyKey = idempotencyKeyHeader(request.headers);
  if (!idempotencyKey) return revisionConflict(request.requestId);
  let registrationId: ReturnType<typeof SubjectRegistrationId>;
  try {
    registrationId = SubjectRegistrationId(request.params.registrationId ?? "");
  } catch {
    return validationFailed(request.requestId, "registrationId");
  }
  const placementUpdate = "placement" in parsed.data ? parsed.data : undefined;
  const context = registrationContext(scope, request.requestId);
  if (!context) return forbidden(request.requestId);
  const organizationId = request.params.organizationId ?? scope.organizationId;
  const existing = await ports.getRegistration({
    ...queryScope(scope, request, pin.pin),
    registrationId,
  });
  if (!existing) return notFound(request.requestId);
  const offered = ifMatchHeader(request.headers) ?? "";
  const prefix = `${existing.placement.id}:`;
  const token = unquoteEtag(offered);
  const expectedPlacementVersion = token.startsWith(prefix) ? token.slice(prefix.length) : "";
  if (!/^\d+$/.test(expectedPlacementVersion) || offered !== placementEtag(existing.placement.id, expectedPlacementVersion)) {
    return revisionConflict(request.requestId);
  }
  let displayAlias: Extract<RegistrationCommand, { kind: "move-placement" }>["displayAlias"];
  if (parsed.data.displayAlias) {
    const { registrationEtag, value } = parsed.data.displayAlias;
    const registrationPrefix = `${registrationId}:`;
    const registrationToken = unquoteEtag(registrationEtag);
    const expectedRegistrationVersion = registrationToken.startsWith(registrationPrefix) ? registrationToken.slice(registrationPrefix.length) : "";
    if (!/^active:\d+$/.test(expectedRegistrationVersion) || registrationEtag !== `"${registrationPrefix}${expectedRegistrationVersion}"`) {
      return revisionConflict(request.requestId);
    }
    displayAlias = { value, expectedRegistrationVersion };
  }
  let destinationModuleId: string | undefined;
  if (placementUpdate) {
    const placement = parsePlacement(placementUpdate.placement);
    if (!placement) return validationFailed(request.requestId, "placement");
    const subjectKind = await resolveSubjectKind(ports, scope, existing.subjectId);
    if (!subjectKind) return validationFailed(request.requestId, "subjectId");
    destinationModuleId = placementUpdate.newDestination
      ? `pmod_canonical_${createHash("sha256").update(JSON.stringify([organizationId, registrationId, idempotencyKey])).digest("hex").slice(0, 32)}`
      : await resolveDestinationModuleId(ports, scope, { organizationId, subjectKind, placement, destinationModuleId: placementUpdate.destinationModuleId }) ?? undefined;
    if (!destinationModuleId) return validationFailed(request.requestId, "destinationModuleId");
  }
  let replacement: Extract<RegistrationCommand, { kind: "move-placement" }>["replacement"];
  if (placementUpdate?.replacement) {
    const choice = placementUpdate.replacement;
    if (choice.registrationId === registrationId) return validationFailed(request.requestId, "replacement");
    const displaced = await ports.getRegistration({
      ...queryScope(scope, request, pin.pin),
      registrationId: choice.registrationId,
    });
    if (!displaced || displaced.id !== choice.registrationId || displaced.organizationId !== organizationId) return notFound(request.requestId);
    const placementPrefix = `${displaced.placement.id}:`;
    const placementToken = unquoteEtag(choice.placementEtag);
    const displacedPlacementVersion = placementToken.startsWith(placementPrefix) ? placementToken.slice(placementPrefix.length) : "";
    const registrationPrefix = `${displaced.id}:`;
    const registrationToken = unquoteEtag(choice.registrationEtag);
    const displacedRegistrationVersion = registrationToken.startsWith(registrationPrefix) ? registrationToken.slice(registrationPrefix.length) : "";
    if (!/^\d+$/.test(displacedPlacementVersion)
      || choice.placementEtag !== placementEtag(displaced.placement.id, displacedPlacementVersion)
      || !/^(active|retired):\d+$/.test(displacedRegistrationVersion)
      || choice.registrationEtag !== `"${registrationPrefix}${displacedRegistrationVersion}"`) {
      return revisionConflict(request.requestId);
    }
    // Pass the captured versions, including on a replay. Only the transaction
    // owner can validate both placements and atomically displace the old owner.
    replacement = {
      registrationId: SubjectRegistrationId(displaced.id),
      placementId: SubjectPlacementId(displaced.placement.id),
      expectedPlacementVersion: displacedPlacementVersion,
      expectedRegistrationVersion: displacedRegistrationVersion,
      reason: choice.reason,
    };
  }
  const command: RegistrationCommand = {
    kind: "move-placement",
    organizationId,
    registrationId,
    expectedRelease: pin.pin,
    destinationModuleId,
    ...(displayAlias ? { displayAlias } : {}),
    ...(placementUpdate?.newDestination ? { newDestination: placementUpdate.newDestination } : {}),
    expectedPlacementVersion,
    ...(replacement ? { replacement } : {}),
    idempotencyKey,
    context,
  };
  const result = await ports.executeRegistration(command);
  if (!result.ok) return mapRegistrationFailure(result.error, request.requestId);
  const placementDto = placementUpdate ? placementFromResult(result.value) : existing.placement;
  return catalogGovernanceOk({
    body: { item: mapPlacement(placementDto) },
    requestId: request.requestId,
    catalogReleaseId: result.value.release.id,
    etag: placementEtag(result.value.placementId, result.value.placementVersion),
  });
}

async function handleListRegistrations(
  ports: CatalogGovernancePorts,
  scope: TrustedGovernanceScope,
  request: CatalogGovernanceRequest,
): Promise<CatalogGovernanceResponse> {
  const denied = authorizeRead(scope, request);
  if (denied) return denied;
  const pin = await requirePin(ports, request, { requireHeader: false });
  if (!pin.ok) return pin.response;
  const offeredRelease = queryValue(request.query, "catalogReleaseId");
  if (offeredRelease !== undefined && offeredRelease !== pin.pin.id) {
    return releaseDrift(request.requestId, offeredRelease, pin.pin.id);
  }
  const rawLimit = queryValue(request.query, "limit");
  const limit = rawLimit === undefined ? undefined : Number(rawLimit);
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)) {
    return validationFailed(request.requestId, "limit");
  }
  const query = queryScope(scope, request, pin.pin);
  const queryFingerprint = fingerprintCatalogQuery({ route: "catalog.listRegistrations", organizationId: query.organizationId, principalId: scope.principalId });
  const offeredCursor = queryValue(request.query, "cursor");
  let cursor: string | undefined;
  if (offeredCursor !== undefined) {
    const decoded = decodeCatalogCursor(offeredCursor);
    if ("malformed" in decoded || decoded.queryFingerprint !== queryFingerprint || decoded.last.length !== 1
      || typeof decoded.last[0] !== "string" || !decoded.last[0].trim()) {
      return validationFailed(request.requestId, "cursor");
    }
    if (decoded.releaseId !== pin.pin.id || decoded.digest !== pin.pin.digest) {
      return releaseDrift(request.requestId, decoded.releaseId, pin.pin.id);
    }
    cursor = decoded.last[0];
  }
  const page = await ports.listRegistrations({ ...query, limit, cursor });
  const nextCursor = page.nextCursor === null ? null : encodeCatalogCursor({
    releaseId: pin.pin.id, digest: pin.pin.digest, queryFingerprint, last: [page.nextCursor],
  });
  return catalogGovernanceOk({
    body: { items: page.items.map(mapRegistrationRecord), totalCount: page.totalCount, nextCursor,
      hasMore: nextCursor !== null, catalogReleaseId: pin.pin.id,
      ...(page.emptyReason ? { emptyReason: page.emptyReason } : {}) },
    requestId: request.requestId,
    catalogReleaseId: pin.pin.id,
  });
}

async function handleGetRegistration(
  ports: CatalogGovernancePorts,
  scope: TrustedGovernanceScope,
  request: CatalogGovernanceRequest,
): Promise<CatalogGovernanceResponse> {
  const denied = authorizeRead(scope, request);
  if (denied) return denied;
  const pin = await requirePin(ports, request, { requireHeader: false });
  if (!pin.ok) return pin.response;
  const record = await ports.getRegistration({
    ...queryScope(scope, request, pin.pin),
    registrationId: request.params.registrationId ?? "",
  });
  if (!record) return notFound(request.requestId);
  return catalogGovernanceOk({
    body: { item: mapRegistrationRecord({ ...record, impact: scope.canMutateOrganization ? record.impact : undefined }) },
    requestId: request.requestId,
    catalogReleaseId: pin.pin.id,
    etag: registrationEtag(record),
  });
}

async function handleGetPlacement(
  ports: CatalogGovernancePorts,
  scope: TrustedGovernanceScope,
  request: CatalogGovernanceRequest,
): Promise<CatalogGovernanceResponse> {
  const denied = authorizeRead(scope, request);
  if (denied) return denied;
  const pin = await requirePin(ports, request, { requireHeader: false });
  if (!pin.ok) return pin.response;
  const placement = await ports.getPlacement({
    ...queryScope(scope, request, pin.pin),
    registrationId: request.params.registrationId ?? "",
  });
  if (!placement) return notFound(request.requestId);
  return catalogGovernanceOk({
    body: { item: mapPlacement(placement) },
    requestId: request.requestId,
    catalogReleaseId: pin.pin.id,
    etag: placementEtag(placement.id, placement.version),
  });
}

async function handleListObservations(
  ports: CatalogGovernancePorts,
  scope: TrustedGovernanceScope,
  request: CatalogGovernanceRequest,
): Promise<CatalogGovernanceResponse> {
  const denied = authorizeRead(scope, request);
  if (denied) return denied;
  const pin = await requirePin(ports, request, { requireHeader: false });
  if (!pin.ok) return pin.response;
  const items = await ports.listObservations(queryScope(scope, request, pin.pin));
  return catalogGovernanceOk({
    body: listEnvelope(items.map(mapObservation), pin.pin.id, "no-filter-match"),
    requestId: request.requestId,
    catalogReleaseId: pin.pin.id,
  });
}

async function handleGetObservation(
  ports: CatalogGovernancePorts,
  scope: TrustedGovernanceScope,
  request: CatalogGovernanceRequest,
): Promise<CatalogGovernanceResponse> {
  const denied = authorizeRead(scope, request);
  if (denied) return denied;
  const pin = await requirePin(ports, request, { requireHeader: false });
  if (!pin.ok) return pin.response;
  const record = await ports.getObservation({
    ...queryScope(scope, request, pin.pin),
    observationId: request.params.observationId ?? "",
  });
  if (!record) return notFound(request.requestId);
  return catalogGovernanceOk({
    body: { item: mapObservation(record) },
    requestId: request.requestId,
    catalogReleaseId: pin.pin.id,
  });
}

async function handleListReviewItems(
  ports: CatalogGovernancePorts,
  scope: TrustedGovernanceScope,
  request: CatalogGovernanceRequest,
): Promise<CatalogGovernanceResponse> {
  const denied = authorizeRead(scope, request);
  if (denied) return denied;
  const pin = await requirePin(ports, request, { requireHeader: false });
  if (!pin.ok) return pin.response;
  const status = queryValue(request.query, "status");
  if (status !== undefined && status !== "out-of-scope") return validationFailed(request.requestId, "status");
  const result = await ports.listReviewQueue({
    organizationId: request.params.organizationId ?? scope.organizationId,
    capturedRelease: pin.pin,
    context: reviewContext(scope),
    ...(status ? { status } : {}),
  });
  if (!result.ok) return mapReviewFailure(result.error, request.requestId);
  const details = await ports.readReviewItemDetails?.({
    ...queryScope(scope, request, pin.pin), items: result.value.items, pin: pin.pin,
  });
  return catalogGovernanceOk({
    body: listEnvelope(
      result.value.items.map((item) => mapReviewItem(item, details?.get(item.id))),
      result.value.catalogRelease.id,
      result.value.emptyReason,
    ),
    requestId: request.requestId,
    catalogReleaseId: result.value.catalogRelease.id,
  });
}

async function handleGetReviewItem(
  ports: CatalogGovernancePorts,
  scope: TrustedGovernanceScope,
  request: CatalogGovernanceRequest,
): Promise<CatalogGovernanceResponse> {
  const denied = authorizeRead(scope, request);
  if (denied) return denied;
  const pin = await requirePin(ports, request, { requireHeader: false });
  if (!pin.ok) return pin.response;
  let reviewItemId: ReturnType<typeof ReviewItemId>;
  try {
    reviewItemId = ReviewItemId(request.params.reviewItemId ?? "");
  } catch {
    return validationFailed(request.requestId, "reviewItemId");
  }
  const result = await ports.getReviewItem({
    organizationId: request.params.organizationId ?? scope.organizationId,
    capturedRelease: pin.pin,
    context: reviewContext(scope),
    reviewItemId,
  });
  if (!result.ok) return mapReviewFailure(result.error, request.requestId);
  const details = await ports.readReviewItemDetails?.({
    ...queryScope(scope, request, pin.pin), items: [result.value], pin: pin.pin,
  });
  return catalogGovernanceOk({
    body: { item: mapReviewItem(result.value, details?.get(result.value.id)) },
    requestId: request.requestId,
    catalogReleaseId: result.value.catalogReleaseId,
    etag: reviewEtag(result.value.etag),
  });
}

async function handleResolveReviewItem(
  ports: CatalogGovernancePorts,
  scope: TrustedGovernanceScope,
  request: CatalogGovernanceRequest,
): Promise<CatalogGovernanceResponse> {
  const denied = authorizeOrganizationWrite(scope, request);
  if (denied) return denied;
  const parsed = catalogResolveReviewItemRequestSchema.safeParse(request.body);
  if (!parsed.success) return validationFailed(request.requestId, "body");
  const pin = await requirePin(ports, request, { requireHeader: true });
  if (!pin.ok) return pin.response;
  const idempotencyKey = idempotencyKeyHeader(request.headers);
  const etagHeader = ifMatchHeader(request.headers);
  if (!idempotencyKey || !etagHeader) return revisionConflict(request.requestId);
  let reviewItemId: ReturnType<typeof ReviewItemId>;
  let etag: ReturnType<typeof ReviewItemEtag>;
  try {
    reviewItemId = ReviewItemId(request.params.reviewItemId ?? "");
    etag = ReviewItemEtag(unquoteEtag(etagHeader));
  } catch {
    return validationFailed(request.requestId, "reviewItemId");
  }
  const organizationId = request.params.organizationId ?? scope.organizationId;
  const reason = parseReviewReason(parsed.data.reason) ?? "unknown";
  const resolution = parsed.data.resolution;
  const writeContext = registrationContext(scope, request.requestId);
  if (!writeContext) return forbidden(request.requestId);
  const base = {
    ...(writeContext.invocation ? { invocation: writeContext.invocation, requestId: writeContext.requestId } : {}),
    organizationId,
    reviewItemId,
    expectedRelease: pin.pin,
    etag,
    idempotencyKey,
    context: {
      actorKind: writeContext.actorKind,
      principalId: writeContext.principalId,
      organizationId,
    },
    reason,
  };
  let command: ResolveReviewItemCommand;
  if (resolution.type === "register-subject") {
    const placement = parsePlacement(resolution.placement);
    if (!placement) return validationFailed(request.requestId, "placement");
    let subjectId: ReturnType<typeof CatalogSubjectId>;
    try {
      subjectId = CatalogSubjectId(resolution.subjectId);
    } catch {
      return validationFailed(request.requestId, "subjectId");
    }
    const subjectKind = await resolveSubjectKind(ports, scope, subjectId);
    if (!subjectKind) return validationFailed(request.requestId, "subjectId");
    const destinationModuleId = await resolveDestinationModuleId(ports, scope, {
      organizationId,
      subjectKind,
      placement,
      destinationModuleId: resolution.destinationModuleId,
    });
    if (!destinationModuleId) return validationFailed(request.requestId, "destinationModuleId");
    command = {
      ...base,
      resolution: "register-subject",
      subjectId,
      subjectKind,
      placement,
      destinationModuleId,
    };
  } else if (resolution.type === "restore-registration") {
    let registrationId: ReturnType<typeof SubjectRegistrationId>;
    try {
      registrationId = SubjectRegistrationId(resolution.registrationId);
    } catch {
      return validationFailed(request.requestId, "registrationId");
    }
    command = {
      ...base,
      resolution: "restore-registration",
      registrationId,
    };
  } else if (resolution.type === "mark-out-of-scope") {
    command = {
      ...base,
      resolution: "mark-out-of-scope",
      outOfScopeReason: parsed.data.reason,
    };
  } else if (resolution.type === "reopen-out-of-scope") {
    command = { ...base, resolution: "reopen-out-of-scope", correctionReason: parsed.data.reason.trim() };
  } else {
    command = {
      ...base,
      resolution: "open-definition-proposal",
      proposal: { reason: parsed.data.reason },
    };
  }
  const result = await ports.resolveReviewItem(command);
  if (!result.ok) return mapGovernanceFailure(result.error, request.requestId);
  const placementDto =
    result.value.placementId && result.value.registrationId
      ? placementFromResult({
          placementId: result.value.placementId,
        })
      : undefined;
  return catalogGovernanceOk({
    body: { item: mapReviewResolution(result.value, placementDto) },
    requestId: request.requestId,
    catalogReleaseId: result.value.release.id,
    etag: reviewEtag(result.value.etag),
  });
}

async function handleListProposals(
  ports: CatalogGovernancePorts,
  scope: TrustedGovernanceScope,
  request: CatalogGovernanceRequest,
): Promise<CatalogGovernanceResponse> {
  const denied = authorizeRead(scope, request);
  if (denied) return denied;
  const pin = await requirePin(ports, request, { requireHeader: false });
  if (!pin.ok) return pin.response;
  const items = await ports.listProposals(queryScope(scope, request, pin.pin));
  return catalogGovernanceOk({
    body: listEnvelope(items.map(mapProposalRecord), pin.pin.id, "no-filter-match"),
    requestId: request.requestId,
    catalogReleaseId: pin.pin.id,
  });
}

async function handleGetProposal(
  ports: CatalogGovernancePorts,
  scope: TrustedGovernanceScope,
  request: CatalogGovernanceRequest,
): Promise<CatalogGovernanceResponse> {
  const denied = authorizeRead(scope, request);
  if (denied) return denied;
  const pin = await requirePin(ports, request, { requireHeader: false });
  if (!pin.ok) return pin.response;
  const record = await ports.getProposal({
    ...queryScope(scope, request, pin.pin),
    proposalId: request.params.proposalId ?? "",
  });
  if (!record) return notFound(request.requestId);
  return catalogGovernanceOk({
    body: { item: mapProposalRecord(record) },
    requestId: request.requestId,
    catalogReleaseId: pin.pin.id,
    etag: record.etag.startsWith('"') ? record.etag : proposalEtag(record.id, record.version),
  });
}

async function handleCreateProposal(
  ports: CatalogGovernancePorts,
  scope: TrustedGovernanceScope,
  request: CatalogGovernanceRequest,
): Promise<CatalogGovernanceResponse> {
  const denied = authorizeOrganizationWrite(scope, request);
  if (denied) return denied;
  const parsed = catalogCreateProposalRequestSchema.safeParse(request.body);
  if (!parsed.success) return validationFailed(request.requestId, "body");
  const pin = await requirePin(ports, request, { requireHeader: true });
  if (!pin.ok) return pin.response;
  const idempotencyKey = idempotencyKeyHeader(request.headers);
  if (!idempotencyKey) return revisionConflict(request.requestId);
  const context = proposalAuthorContext(scope);
  if (!context) return forbidden(request.requestId);
  const definitionIdRaw = parsed.data.base.definitionId;
  const revisionIdRaw = parsed.data.base.definitionRevisionId;
  if (Boolean(definitionIdRaw) !== Boolean(revisionIdRaw)) {
    return validationFailed(
      request.requestId,
      definitionIdRaw ? "base.definitionRevisionId" : "base.definitionId",
    );
  }
  let baseDefinitionId: ReturnType<typeof ParameterDefinitionId> | undefined;
  let baseDefinitionRevisionId: ReturnType<typeof DefinitionRevisionId> | undefined;
  if (definitionIdRaw && revisionIdRaw) {
    try {
      baseDefinitionId = ParameterDefinitionId(definitionIdRaw);
      baseDefinitionRevisionId = DefinitionRevisionId(revisionIdRaw);
    } catch {
      return validationFailed(request.requestId, "base.definitionId");
    }
  }
  const command: CreateDraftProposalCommand = {
    kind: "create-draft",
    organizationId: scope.organizationId,
    baseRelease: pin.pin,
    currentRelease: pin.pin,
    claimedBaseReleaseId: parsed.data.base.catalogReleaseId,
    ...(baseDefinitionId ? { baseDefinitionId } : {}),
    ...(baseDefinitionRevisionId ? { baseDefinitionRevisionId } : {}),
    payload: parsed.data.requestedChange as import("../../parameter-governance/proposals/command").ProposalPayload,
    reason: parsed.data.reason,
    evidenceRefs: parsed.data.evidenceRefs ?? [],
    idempotencyKey,
    context,
  };
  const result = await ports.executeProposal(command);
  if (!result.ok) return mapProposalFailure(result.error, request.requestId);
  return catalogGovernanceOk({
    status: 201,
    body: { item: mapProposalResult(result.value) },
    requestId: request.requestId,
    catalogReleaseId: result.value.baseCatalogReleaseId,
    etag: proposalEtag(result.value.proposalId, result.value.etagVersion),
  });
}

async function handleSubmitProposal(
  ports: CatalogGovernancePorts,
  scope: TrustedGovernanceScope,
  request: CatalogGovernanceRequest,
): Promise<CatalogGovernanceResponse> {
  const denied = authorizeOrganizationWrite(scope, request);
  if (denied) return denied;
  const parsed = catalogSubmitProposalRequestSchema.safeParse(request.body ?? {});
  if (!parsed.success) return validationFailed(request.requestId, "body");
  const pin = await requirePin(ports, request, { requireHeader: true });
  if (!pin.ok) return pin.response;
  const idempotencyKey = idempotencyKeyHeader(request.headers);
  const etagHeader = ifMatchHeader(request.headers);
  if (!idempotencyKey || !etagHeader) return revisionConflict(request.requestId);
  const expectedEtag = parseEtagVersion(etagHeader);
  if (!expectedEtag) return revisionConflict(request.requestId);
  const context = proposalAuthorContext(scope);
  if (!context) return forbidden(request.requestId);
  let proposalId: ReturnType<typeof DefinitionProposalId>;
  try {
    proposalId = DefinitionProposalId(request.params.proposalId ?? "");
  } catch {
    return validationFailed(request.requestId, "proposalId");
  }
  if (etagHeader !== proposalEtag(proposalId, expectedEtag)) return revisionConflict(request.requestId);
  const command: SubmitExistingProposalCommand = {
    kind: "submit-existing",
    organizationId: scope.organizationId,
    proposalId,
    expectedEtag,
    ...(parsed.data.reason === undefined ? {} : { reason: parsed.data.reason }),
    currentRelease: pin.pin,
    idempotencyKey,
    context,
  };
  const result = await ports.executeProposal(command);
  if (!result.ok) return mapProposalFailure(result.error, request.requestId);
  return catalogGovernanceOk({
    body: { item: mapProposalResult(result.value) },
    requestId: request.requestId,
    catalogReleaseId: result.value.baseCatalogReleaseId,
    etag: proposalEtag(result.value.proposalId, result.value.etagVersion),
  });
}

async function handleWithdrawProposal(
  ports: CatalogGovernancePorts,
  scope: TrustedGovernanceScope,
  request: CatalogGovernanceRequest,
): Promise<CatalogGovernanceResponse> {
  const denied = authorizeOrganizationWrite(scope, request);
  if (denied) return denied;
  const parsed = catalogWithdrawProposalRequestSchema.safeParse(request.body ?? {});
  if (!parsed.success) return validationFailed(request.requestId, "body");
  const pin = await requirePin(ports, request, { requireHeader: true });
  if (!pin.ok) return pin.response;
  const idempotencyKey = idempotencyKeyHeader(request.headers);
  const etagHeader = ifMatchHeader(request.headers);
  if (!idempotencyKey || !etagHeader) return revisionConflict(request.requestId);
  const expectedEtag = parseEtagVersion(etagHeader);
  if (!expectedEtag) return revisionConflict(request.requestId);
  let proposalId: ReturnType<typeof DefinitionProposalId>;
  try {
    proposalId = DefinitionProposalId(request.params.proposalId ?? "");
  } catch {
    return validationFailed(request.requestId, "proposalId");
  }
  const context = proposalAuthorContext(scope);
  if (!context) return forbidden(request.requestId);
  if (etagHeader !== proposalEtag(proposalId, expectedEtag)) return revisionConflict(request.requestId);
  const command: ProposalCommand = {
    kind: "withdraw",
    organizationId: scope.organizationId,
    proposalId,
    expectedEtag,
    ...(parsed.data.reason === undefined ? {} : { reason: parsed.data.reason }),
    idempotencyKey,
    context,
  };
  const result = await ports.executeProposal(command);
  if (!result.ok) return mapProposalFailure(result.error, request.requestId);
  return catalogGovernanceOk({
    body: { item: mapProposalResult(result.value) },
    requestId: request.requestId,
    catalogReleaseId: pin.pin.id,
    etag: proposalEtag(result.value.proposalId, result.value.etagVersion),
  });
}

function acceptProposalCommandFromBody(
  body: {
    repositoryReference?: string;
    publicationReference?: PublicationReference;
  },
  base: Omit<AcceptProposalCommand, "kind" | "repositoryReference" | "publicationReference">,
): AcceptProposalCommand {
  return {
    kind: "accept",
    ...base,
    ...(body.publicationReference ? { publicationReference: body.publicationReference } : {}),
    ...(body.repositoryReference !== undefined
      ? { repositoryReference: body.repositoryReference }
      : {}),
  };
}

async function handleAcceptOrRejectProposal(
  ports: CatalogGovernancePorts,
  scope: TrustedGovernanceScope,
  request: CatalogGovernanceRequest,
  kind: "accept" | "reject",
): Promise<CatalogGovernanceResponse> {
  const denied = authorizeProposalReview(scope, request);
  if (denied) return denied;
  const schema = kind === "accept" ? catalogAcceptProposalRequestSchema : catalogRejectProposalRequestSchema;
  const parsed = schema.safeParse(request.body);
  if (!parsed.success) return validationFailed(request.requestId, "body");
  const pin = await requirePin(ports, request, { requireHeader: true });
  if (!pin.ok) return pin.response;
  const idempotencyKey = idempotencyKeyHeader(request.headers);
  const etagHeader = ifMatchHeader(request.headers);
  if (!idempotencyKey || !etagHeader) return revisionConflict(request.requestId);
  const expectedEtag = parseEtagVersion(etagHeader);
  if (!expectedEtag) return revisionConflict(request.requestId);
  let proposalId: ReturnType<typeof DefinitionProposalId>;
  try {
    proposalId = DefinitionProposalId(request.params.proposalId ?? "");
  } catch {
    return validationFailed(request.requestId, "proposalId");
  }
  const context = proposalReviewerContext(scope);
  if (!context) return forbidden(request.requestId);
  if (etagHeader !== proposalEtag(proposalId, expectedEtag)) return revisionConflict(request.requestId);
  const command: ProposalCommand =
    kind === "accept"
      ? acceptProposalCommandFromBody(
          parsed.data as {
            repositoryReference?: string;
            publicationReference?:
              | { kind: "repository"; repositoryReference: string }
              | { kind: "candidate"; candidateId: string };
          },
          {
            organizationId: scope.organizationId,
            proposalId,
            expectedEtag,
            currentRelease: pin.pin,
            idempotencyKey,
            context,
          },
        )
      : {
          kind: "reject",
          organizationId: scope.organizationId,
          proposalId,
          expectedEtag,
          currentRelease: pin.pin,
          reason: (parsed.data as { reason: string }).reason,
          idempotencyKey,
          context,
        };
  const result = await ports.executeProposal(command);
  if (!result.ok) return mapProposalFailure(result.error, request.requestId);
  return catalogGovernanceOk({
    body: { item: mapProposalResult(result.value) },
    requestId: request.requestId,
    catalogReleaseId: pin.pin.id,
    etag: proposalEtag(result.value.proposalId, result.value.etagVersion),
  });
}

function migrationContext(
  scope: TrustedGovernanceScope,
  organizationId: string,
): import("../../parameter-catalog-migration/types").TrustedMigrationContext | null {
  if (scope.actorKind === "platform-admin") return { actorKind: "platform-admin", principalId: scope.principalId };
  if (scope.actorKind !== "org-admin") {
    return null;
  }
  return { actorKind: "org-admin", principalId: scope.principalId, organizationId };
}

function supportedContentFromPreview(
  parsed: {
    displayName: string;
    documentation: string;
    description?: string;
    unit?: string;
    valueSchema: unknown;
    examples?: unknown[];
    dtsExamples?: string[];
    supportsDtsHotReload?: boolean;
  },
): SupportedDefinitionContent {
  return {
    displayName: parsed.displayName,
    documentation: parsed.documentation,
    ...(parsed.description === undefined ? {} : { description: parsed.description }),
    ...(parsed.unit === undefined ? {} : { unit: parsed.unit }),
    valueSchema: parsed.valueSchema as SupportedDefinitionContent["valueSchema"],
    ...(parsed.examples === undefined
      ? {}
      : { examples: parsed.examples as SupportedDefinitionContent["examples"] }),
    ...(parsed.supportsDtsHotReload === undefined ? {} : { supportsDtsHotReload: parsed.supportsDtsHotReload }),
    ...(parsed.dtsExamples === undefined ? {} : { dtsExamples: parsed.dtsExamples }),
  };
}

async function handlePreviewDefinitionReplacement(
  ports: CatalogGovernancePorts,
  scope: TrustedGovernanceScope,
  request: CatalogGovernanceRequest,
): Promise<CatalogGovernanceResponse> {
  const denied = scope.actorKind === "platform-admin" &&
    (request.params.organizationId === undefined || request.params.organizationId === scope.organizationId)
    ? null : authorizeOrganizationWrite(scope, request);
  if (denied) return denied;
  const migration = ports.definitionMigration;
  if (!migration) return catalogNotReady(request.requestId);
  const parsed = catalogReplacementPreviewRequestSchema.safeParse(request.body);
  if (!parsed.success) return validationFailed(request.requestId, "body");
  const pin = await requirePin(ports, request, { requireHeader: true });
  if (!pin.ok) return pin.response;
  const organizationId = request.params.organizationId ?? scope.organizationId;
  const context = migrationContext(scope, organizationId);
  if (!context) return forbidden(request.requestId);
  const result = await migration.previewDefinitionReplacement({
    organizationId,
    ...(scope.trustedActor?.initiator === "user" ? { authorOrganizationId: scope.trustedActor.principal.organization.id } : {}),
    oldDefinitionId: parsed.data.oldDefinitionId,
    newSubjectId: parsed.data.newSubjectId,
    newPropertyKey: parsed.data.newPropertyKey,
    proposedContent: supportedContentFromPreview(parsed.data),
    projectIds: parsed.data.projectIds,
    mergeIntoDefinitionId: parsed.data.mergeIntoDefinitionId,
    mergeChoices: parsed.data.mergeChoices,
    reason: parsed.data.reason,
    expectedRelease: pin.pin,
    context,
  });
  if (!result.ok) return mapDefinitionReplacementFailure(result.error, request.requestId);
  return catalogGovernanceOk({
    status: 201,
    body: { item: mapDefinitionReplacementPreview(result.value) },
    requestId: request.requestId,
    catalogReleaseId: result.value.catalogReleaseId,
  });
}

// `catalog.createDefinitionReplacement` dispatches executeDefinitionReplacement:
// confirm one frozen preview and mint the replacement identity through the
// existing publication path.
async function handleExecuteDefinitionReplacement(
  ports: CatalogGovernancePorts,
  scope: TrustedGovernanceScope,
  request: CatalogGovernanceRequest,
): Promise<CatalogGovernanceResponse> {
  const denied = scope.actorKind === "platform-admin" &&
    (request.params.organizationId === undefined || request.params.organizationId === scope.organizationId)
    ? null : authorizeOrganizationWrite(scope, request);
  if (denied) return denied;
  const migration = ports.definitionMigration;
  if (!migration) return catalogNotReady(request.requestId);
  const parsed = catalogCreateReplacementRequestSchema.safeParse(request.body);
  if (!parsed.success) return validationFailed(request.requestId, "body");
  const pin = await requirePin(ports, request, { requireHeader: true });
  if (!pin.ok) return pin.response;
  const offered = ifMatchHeader(request.headers);
  if (!offered || unquoteEtag(offered) !== parsed.data.previewFingerprint) {
    return revisionConflict(request.requestId);
  }
  const organizationId = request.params.organizationId ?? scope.organizationId;
  const context = migrationContext(scope, organizationId);
  if (!context) return forbidden(request.requestId);
  const result = await migration.createDefinitionReplacement({
    organizationId,
    previewId: parsed.data.previewId,
    previewFingerprint: parsed.data.previewFingerprint,
    idempotencyKey: parsed.data.idempotencyKey,
    expectedRelease: pin.pin,
    context,
    ...(scope.trustedActor ? { trustedActor: scope.trustedActor } : {}),
  });
  if (!result.ok) return mapDefinitionReplacementFailure(result.error, request.requestId);
  return catalogGovernanceOk({
    status: 202,
    body: { item: mapDefinitionReplacement(result.value) },
    requestId: request.requestId,
    catalogReleaseId: result.value.catalogReleaseId,
    etag: replacementEtag(result.value.id, result.value.version),
  });
}

async function handleGetDefinitionReplacement(
  ports: CatalogGovernancePorts,
  scope: TrustedGovernanceScope,
  request: CatalogGovernanceRequest,
): Promise<CatalogGovernanceResponse> {
  const denied = authorizeRead(scope, request);
  if (denied) return denied;
  const migration = ports.definitionMigration;
  if (!migration) return catalogNotReady(request.requestId);
  const pin = await requirePin(ports, request, { requireHeader: false });
  if (!pin.ok) return pin.response;
  const result = await migration.getDefinitionReplacement({
    organizationId: request.params.organizationId ?? scope.organizationId,
    replacementId: request.params.replacementId ?? "",
  });
  if (!result.ok) return mapDefinitionReplacementFailure(result.error, request.requestId);
  return catalogGovernanceOk({
    body: { item: mapDefinitionReplacement(result.value) },
    requestId: request.requestId,
    catalogReleaseId: result.value.catalogReleaseId,
    etag: replacementEtag(result.value.id, result.value.version),
  });
}

async function handleListDefinitionReplacements(
  ports: CatalogGovernancePorts,
  scope: TrustedGovernanceScope,
  request: CatalogGovernanceRequest,
): Promise<CatalogGovernanceResponse> {
  const denied = authorizeRead(scope, request);
  if (denied) return denied;
  const migration = ports.definitionMigration;
  if (!migration) return catalogNotReady(request.requestId);
  const pin = await requirePin(ports, request, { requireHeader: false });
  if (!pin.ok) return pin.response;
  const result = await migration.listDefinitionReplacements({
    organizationId: request.params.organizationId ?? scope.organizationId,
  });
  if (!result.ok) return mapDefinitionReplacementFailure(result.error, request.requestId);
  return catalogGovernanceOk({
    body: listEnvelope(result.value.items.map(mapDefinitionReplacement), pin.pin.id),
    requestId: request.requestId,
    catalogReleaseId: pin.pin.id,
  });
}

async function handleContinueDefinitionReplacement(
  ports: CatalogGovernancePorts,
  scope: TrustedGovernanceScope,
  request: CatalogGovernanceRequest,
): Promise<CatalogGovernanceResponse> {
  const denied = scope.actorKind === "platform-admin" &&
    (request.params.organizationId === undefined || request.params.organizationId === scope.organizationId)
    ? null : authorizeOrganizationWrite(scope, request);
  if (denied) return denied;
  const migration = ports.definitionMigration;
  if (!migration) return catalogNotReady(request.requestId);
  const parsed = catalogContinueReplacementRequestSchema.safeParse(request.body);
  if (!parsed.success) return validationFailed(request.requestId, "body");
  const pin = await requirePin(ports, request, { requireHeader: true });
  if (!pin.ok) return pin.response;
  const offered = ifMatchHeader(request.headers);
  if (!offered) return revisionConflict(request.requestId);
  const organizationId = request.params.organizationId ?? scope.organizationId;
  const context = migrationContext(scope, organizationId);
  if (!context) return forbidden(request.requestId);
  const replacementId = request.params.replacementId ?? "";
  const expectedVersion = parseEtagVersion(offered);
  if (expectedVersion === null || unquoteEtag(offered) !== unquoteEtag(replacementEtag(replacementId, expectedVersion))) {
    return revisionConflict(request.requestId);
  }
  const result = await migration.continueDefinitionReplacement({
    organizationId,
    replacementId,
    projectIds: parsed.data.projectIds ?? null,
    idempotencyKey: parsed.data.idempotencyKey,
    expectedRelease: pin.pin,
    context,
    expectedVersion,
    ...(scope.trustedActor ? { trustedActor: scope.trustedActor } : {}),
  });
  if (!result.ok) return mapDefinitionReplacementFailure(result.error, request.requestId);
  return catalogGovernanceOk({
    status: 202,
    body: { item: mapDefinitionReplacement(result.value) },
    requestId: request.requestId,
    catalogReleaseId: result.value.catalogReleaseId,
    etag: replacementEtag(result.value.id, result.value.version),
  });
}

export async function handleCatalogGovernance(
  ports: CatalogGovernancePorts,
  rawRequest: CatalogGovernanceRequest,
): Promise<CatalogGovernanceResponse> {
  const request: CatalogGovernanceRequest = {
    ...rawRequest,
    headers: stripSpoofHeaders(rawRequest.headers),
  };
  const matched = matchCatalogGovernanceRoute(request.method, request.path);
  if (!matched) {
    return notFound(request.requestId);
  }
  const headerError = requireWriteHeaders(request, matched.id);
  if (headerError) {
    if (matched.id === "catalog.updateRegistrationRecognition") return catalogGovernanceError({ status: headerError.status,
      code: headerError.status === 409 ? "CONFLICT" : "VALIDATION_FAILED", message: "缺少更新凭据，请刷新后重试。", requestId: request.requestId });
    return headerError;
  }
  const auth = await ports.authenticate(request);
  if (!auth.ok) {
    if (matched.id === "catalog.getRegistrationRecognition" || matched.id === "catalog.updateRegistrationRecognition") {
      return catalogGovernanceError({ status: auth.status, code: auth.status === 401 ? "UNAUTHENTICATED" : "FORBIDDEN",
        message: auth.status === 401 ? "请先登录。" : "无权访问此主体的识别规则。", requestId: request.requestId });
    }
    return auth.status === 401 ? unauthenticated(request.requestId) : forbidden(request.requestId);
  }
  const scopedRequest = { ...request, params: { ...request.params, ...matched.params } };
  void asCommandName(matched.id);
  try {
  switch (matched.id) {
    case "catalog.publishModuleStructureDrivers": {
      const denied = authorizeOrganizationWrite(auth.scope, scopedRequest);
      if (denied) return denied;
      if (!auth.scope.canReadGovernance || !auth.scope.canReadOrganizationSettings || auth.scope.trustedActor?.initiator !== "user") return forbidden(request.requestId);
      if (!ports.publishModuleStructureDrivers) return catalogNotReady(request.requestId);
      return { status: 200, body: await ports.publishModuleStructureDrivers(scopedRequest.params.organizationId!, auth.scope.trustedActor, request.requestId, request.body),
        headers: { "X-Request-Id": request.requestId } };
    }
    case "catalog.applyModuleStructure": {
      const denied = authorizeOrganizationWrite(auth.scope, scopedRequest);
      if (denied) return denied;
      if (!auth.scope.canReadGovernance || !auth.scope.canReadOrganizationSettings || auth.scope.trustedActor?.initiator !== "user") return forbidden(request.requestId);
      if (!ports.applyModuleStructure) return catalogNotReady(request.requestId);
      return { status: 200, body: await ports.applyModuleStructure(scopedRequest.params.organizationId!, auth.scope.trustedActor, request.requestId, request.body),
        headers: { "X-Request-Id": request.requestId } };
    }
    case "catalog.previewModuleStructure": {
      const denied = authorizeOrganizationWrite(auth.scope, scopedRequest);
      if (denied) return denied;
      if (!auth.scope.canReadGovernance || !auth.scope.canReadOrganizationSettings || auth.scope.trustedActor?.initiator !== "user") return forbidden(request.requestId);
      if (!ports.previewModuleStructure) return catalogNotReady(request.requestId);
      return { status: 200, body: await ports.previewModuleStructure(scopedRequest.params.organizationId!, auth.scope.trustedActor, request.body),
        headers: { "X-Request-Id": request.requestId } };
    }
    case "catalog.exportModuleStructure": {
      const denied = authorizeOrganizationWrite(auth.scope, scopedRequest);
      if (denied) return denied;
      if (!auth.scope.canReadGovernance || !auth.scope.canReadOrganizationSettings || auth.scope.trustedActor?.initiator !== "user") return forbidden(request.requestId);
      if (request.body !== undefined && (request.body === null || typeof request.body !== "object" || Array.isArray(request.body) || Object.keys(request.body).length !== 0)) return validationFailed(request.requestId, "body");
      if (!ports.exportModuleStructure) return catalogNotReady(request.requestId);
      return { status: 200, body: await ports.exportModuleStructure(scopedRequest.params.organizationId!, auth.scope.trustedActor, request.requestId),
        headers: { "X-Request-Id": request.requestId } };
    }
    case "catalog.getRegistrationRecognition":
    case "catalog.updateRegistrationRecognition": {
      const denied = matched.id === "catalog.updateRegistrationRecognition"
        ? authorizeOrganizationWrite(auth.scope, scopedRequest) : authorizeRead(auth.scope, scopedRequest);
      if (denied) return catalogGovernanceError({ status: denied.status, code: denied.status === 404 ? "NOT_FOUND" : "FORBIDDEN",
        message: denied.status === 404 ? "未找到主体登记。" : "无权访问此主体的识别规则。", requestId: request.requestId });
      const organizationId = scopedRequest.params.organizationId!;
      const registrationId = scopedRequest.params.registrationId!;
      const pin = await requirePin(ports, request, { requireHeader: matched.id === "catalog.updateRegistrationRecognition" });
      if (!pin.ok) return pin.response;
      if (matched.id === "catalog.getRegistrationRecognition") {
        if (!ports.readRegistrationRecognition) return catalogNotReady(request.requestId);
        const item = await ports.readRegistrationRecognition(organizationId, registrationId);
        return item ? catalogGovernanceOk({ status: 200, body: { item }, requestId: request.requestId, catalogReleaseId: pin.pin.id,
          etag: registrationRecognitionEtag(item) }) : catalogGovernanceError({ status: 404, code: "NOT_FOUND", message: "未找到主体登记。", requestId: request.requestId });
      }
      const parsed = catalogRegistrationRecognitionUpdateSchema.safeParse(request.body);
      if (!parsed.success) return catalogGovernanceError({ status: 400, code: "VALIDATION_FAILED", message: "识别规则格式无效。", requestId: request.requestId });
      if (!ports.updateRegistrationRecognition) return catalogNotReady(request.requestId);
      if (!auth.scope.trustedActor || auth.scope.trustedActor.initiator !== "user") return catalogGovernanceError({ status: 403,
        code: "FORBIDDEN", message: "只有组织管理员可以修改识别规则。", requestId: request.requestId });
      const item = await ports.updateRegistrationRecognition({ organizationId, registrationId, body: parsed.data,
        invocation: auth.scope.trustedActor, requestId: request.requestId, ifMatch: ifMatchHeader(request.headers)!,
        idempotencyKey: idempotencyKeyHeader(request.headers)!, catalogReleaseId: pin.pin.id });
      return item ? catalogGovernanceOk({ status: 200, body: { item }, requestId: request.requestId, catalogReleaseId: pin.pin.id,
        etag: registrationRecognitionEtag(item) }) : catalogGovernanceError({ status: 404, code: "NOT_FOUND", message: "未找到主体登记。", requestId: request.requestId });
    }
    case "catalog.createBatchRegistration": {
      const denied = authorizeOrganizationWrite(auth.scope, scopedRequest);
      if (denied) return denied;
      const parsed = catalogBatchRegistrationRequestSchema.safeParse(request.body);
      if (!parsed.success) return validationFailed(request.requestId, "rows (1-128)");
      const pin = await requirePin(ports, request, { requireHeader: true });
      if (!pin.ok) return pin.response;
      const context = registrationContext(auth.scope, request.requestId);
      if (!context || !context.invocation || auth.scope.trustedActor?.initiator !== "user") return forbidden(request.requestId);
      if (!ports.executeBatchRegistration) return catalogNotReady(request.requestId);
      const result = await ports.executeBatchRegistration({ organizationId: scopedRequest.params.organizationId!, rows: parsed.data.rows,
        expectedRelease: pin.pin, idempotencyKey: idempotencyKeyHeader(request.headers)!, actorKind: context.actorKind,
        principalId: context.principalId, invocation: context.invocation, requestId: request.requestId });
      if (!result.ok) return catalogGovernanceError({ status: 409, code: "CONFLICT",
        message: result.error.some((item) => item.code === "owned-child") ? "请登记其所属驱动" : "Batch registration failed.",
        requestId: request.requestId, details: { rows: result.error } });
      return catalogGovernanceOk({ status: 201, body: { batchId: result.batchId,
        items: result.items.map((item) => mapRegistrationResult(item, placementFromResult(item))) }, requestId: request.requestId, catalogReleaseId: pin.pin.id });
    }
    case "catalog.listUnregisteredSubjects": {
      const denied = authorizeRead(auth.scope, scopedRequest);
      if (denied) return denied;
      if (scopedRequest.params.organizationId !== auth.scope.organizationId) return forbidden(request.requestId);
      const source = queryValue(request.query, "source") ?? "organization";
      if (source !== "organization" && source !== "all") return validationFailed(request.requestId, "source");
      const pin = await requirePin(ports, request, { requireHeader: false });
      if (!pin.ok) return pin.response;
      if (!ports.listUnregisteredSubjects) return catalogNotReady(request.requestId);
      const body = await ports.listUnregisteredSubjects(scopedRequest.params.organizationId!, pin.pin.id, source);
      return catalogGovernanceOk({ status: 200, body, requestId: request.requestId, catalogReleaseId: pin.pin.id });
    }
    case "catalog.listRegistrations":
      return await handleListRegistrations(ports, auth.scope, scopedRequest);
    case "catalog.createRegistration":
      return handleCreateRegistration(ports, auth.scope, scopedRequest);
    case "catalog.getRegistration":
      return handleGetRegistration(ports, auth.scope, scopedRequest);
    case "catalog.retireRegistration":
      return handleRetireOrRestore(ports, auth.scope, scopedRequest, "retire");
    case "catalog.restoreRegistration":
      return handleRetireOrRestore(ports, auth.scope, scopedRequest, "restore");
    case "catalog.changeRegistrationOwner":
      return handleRetireOrRestore(ports, auth.scope, scopedRequest, "change-owner");
    case "catalog.getPlacement":
      return handleGetPlacement(ports, auth.scope, scopedRequest);
    case "catalog.updatePlacement":
      return handleUpdatePlacement(ports, auth.scope, scopedRequest);
    case "catalog.listObservations":
      return handleListObservations(ports, auth.scope, scopedRequest);
    case "catalog.getObservation":
      return handleGetObservation(ports, auth.scope, scopedRequest);
    case "catalog.listReviewItems":
      return handleListReviewItems(ports, auth.scope, scopedRequest);
    case "catalog.getReviewItem":
      return handleGetReviewItem(ports, auth.scope, scopedRequest);
    case "catalog.resolveReviewItem":
      return handleResolveReviewItem(ports, auth.scope, scopedRequest);
    case "catalog.listProposals":
      return handleListProposals(ports, auth.scope, scopedRequest);
    case "catalog.createProposal":
      return handleCreateProposal(ports, auth.scope, scopedRequest);
    case "catalog.getProposal":
      return handleGetProposal(ports, auth.scope, scopedRequest);
    case "catalog.submitProposal":
      return handleSubmitProposal(ports, auth.scope, scopedRequest);
    case "catalog.withdrawProposal":
      return handleWithdrawProposal(ports, auth.scope, scopedRequest);
    case "catalog.acceptProposal":
      return handleAcceptOrRejectProposal(ports, auth.scope, scopedRequest, "accept");
    case "catalog.rejectProposal":
      return handleAcceptOrRejectProposal(ports, auth.scope, scopedRequest, "reject");
    case "catalog.previewDefinitionReplacement":
      return handlePreviewDefinitionReplacement(ports, auth.scope, scopedRequest);
    case "catalog.createDefinitionReplacement":
      return handleExecuteDefinitionReplacement(ports, auth.scope, scopedRequest);
    case "catalog.getDefinitionReplacement":
      return handleGetDefinitionReplacement(ports, auth.scope, scopedRequest);
    case "catalog.listDefinitionReplacements":
      return handleListDefinitionReplacements(ports, auth.scope, scopedRequest);
    case "catalog.continueDefinitionReplacement":
      return handleContinueDefinitionReplacement(ports, auth.scope, scopedRequest);
  }
  return notFound(request.requestId);
  } catch (error) {
    if (error instanceof CatalogGovernanceQueryError) {
      return mapGovernanceQueryError(error, request.requestId);
    }
    throw error;
  }
}

export { catalogGovernanceCommandByRouteId, catalogGovernanceRouteIds } from "./mapping";
