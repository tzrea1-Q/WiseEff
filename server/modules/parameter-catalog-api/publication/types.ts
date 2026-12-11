import type { CatalogReleasePin } from "../../parameter-catalog-contract/index";
import type { SubjectIdentityImpact } from "../../contracts/dtoSchemas/catalogSubjectIdentity";
import type { TrustedInvocationContext } from "../../auth/trustedInvocation";
import type { BackendPermission } from "../../auth/types";
import type { catalogPublicationCommandByRouteId } from "./mapping";
import type { planMarkdownImport } from "../../catalog-publication/import/markdownImport";
import type { OwnerDeclaration } from "../../catalog-publication/claimedOwners";
import type { UsageProjectScope } from "../../parameter-bindings/usage";
import type { PreviewPublicationValue } from "../../catalog-publication/preview";

export type PlacementHintWithWarnings = ReturnType<typeof planMarkdownImport>["placementHints"][number];

export type CatalogPublicationRouteId = keyof typeof catalogPublicationCommandByRouteId;

export type CatalogPublicationRequest = {
  readonly method: string;
  readonly path: string;
  readonly params: Record<string, string>;
  readonly query: Record<string, string | string[]>;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly requestId: string;
  readonly body: unknown;
};

export type CatalogPublicationResponse = {
  readonly status: number;
  readonly body: unknown;
  readonly headers: Readonly<Record<string, string>>;
};

export type TrustedPublicationActorKind =
  | "org-admin"
  | "platform-admin"
  | "org-member"
  | "agent"
  | "user";

export type TrustedPublicationScope = {
  readonly principalId: string;
  readonly organizationId: string;
  readonly actorKind: TrustedPublicationActorKind;
  readonly permissions: readonly BackendPermission[];
  readonly trustedActor: TrustedInvocationContext;
  readonly projectScope?: UsageProjectScope;
};

export type CatalogPublicationAuthResult =
  | { readonly ok: true; readonly scope: TrustedPublicationScope }
  | { readonly ok: false; readonly status: 401 | 403 };

export type PublicationCandidateView = {
  readonly id: string;
  readonly expectedBaseReleaseId: string;
  readonly expectedBaseReleaseDigest: string;
  readonly riskClass: "low" | "high";
  readonly impactSummary: {
    readonly addedDefinitionCount: number;
    readonly changedDefinitionCount: number;
    readonly addedSubjectCount: number;
    readonly addedSubjectIds?: readonly string[];
    readonly ownerDeclarations?: readonly OwnerDeclaration[];
    readonly ownerPublicationOnly?: boolean;
    readonly subjectIdentity?: SubjectIdentityImpact;
    readonly definitionDtsHotReloadChange?: PreviewPublicationValue["impactSummary"]["definitionDtsHotReloadChange"];
    readonly definitionSuccessorChange?: PreviewPublicationValue["impactSummary"]["definitionSuccessorChange"];
    readonly definitionReplacement?: PreviewPublicationValue["impactSummary"]["definitionReplacement"];
  };
  readonly capabilityContract: {
    readonly revision: string;
    readonly allowListId: string;
  };
  readonly authorOrganizationId: string;
};

export type PublicationJobView = {
  readonly id: string;
  readonly candidateId: string;
  readonly status:
    | "queued"
    | "running"
    | "active"
    | "needs-rebase"
    | "blocked"
    | "failed-retryable"
    | "failed-terminal"
    | "cancelled";
  readonly attemptCount: number;
  readonly effective: boolean;
  readonly isCurrent: boolean;
  readonly currentness: "active" | "active-superseded" | null;
  readonly failure: { readonly class: string; readonly reason: string } | null;
  readonly authorOrganizationId: string;
  readonly maintenanceRewrites?: readonly {
    readonly kind: "definition-erasure";
    readonly erasedAt: string;
    readonly previousArtifactDigest: string;
    readonly currentArtifactDigest: string;
    readonly originalApprovalRetained: true;
  }[];
};

export type PreviewPublicationCommand = {
  readonly trustedActor: TrustedInvocationContext;
  readonly organizationId: string;
  readonly principalId: string;
  readonly permissions: readonly BackendPermission[];
  readonly actorKind: TrustedPublicationActorKind;
  readonly projectScope?: UsageProjectScope;
  readonly catalogReleaseId: string;
  readonly changeSet?: unknown;
  readonly claimedOwners?: true;
  readonly markdownImport?: { readonly document: string; readonly fileName: string;
    readonly additionalDocuments?: { document: string; fileName: string }[];
    readonly organizationSubjectSelections?: { selector: string; subjectId: string }[] };
  readonly proposalId?: string;
  readonly proposalRevisionId?: string;
};

export type PublishPublicationCommand = {
  readonly trustedActor: TrustedInvocationContext;
  readonly organizationId: string;
  readonly principalId: string;
  readonly permissions: readonly BackendPermission[];
  readonly actorKind: TrustedPublicationActorKind;
  readonly catalogReleaseId: string;
  readonly candidateId: string;
  readonly idempotencyKey: string;
};

export type CatalogPublicationFailure = {
  readonly kind:
    | "not-found"
    | "forbidden"
    | "unauthenticated"
    | "validation"
    | "storage"
    | "reason";
  readonly reason?: string;
  readonly field?: string;
  readonly httpStatus?: number;
};

export type CatalogPublicationPorts = {
  readonly authenticate: (
    request: CatalogPublicationRequest,
  ) => Promise<CatalogPublicationAuthResult>;
  readonly currentRelease: () => Promise<CatalogReleasePin | null>;
  readonly previewCandidate: (
    command: PreviewPublicationCommand,
  ) => Promise<{ ok: true; value: PublicationCandidateView | { candidate: PublicationCandidateView | null; noChange: boolean } | { candidate: PublicationCandidateView | null; noChange: boolean; entries: ReturnType<typeof planMarkdownImport>["entries"]; source: { fileName: string; sha256: string; parserVersion: string }; placementHints: PlacementHintWithWarnings[] } } | { ok: false; error: CatalogPublicationFailure }>;
  readonly getCandidate: (input: Pick<TrustedPublicationScope, "organizationId" | "actorKind" | "permissions" | "projectScope" | "trustedActor"> & {
    readonly candidateId: string;
  }) => Promise<{ ok: true; value: PublicationCandidateView } | { ok: false; error: CatalogPublicationFailure }>;
  readonly publishCandidate: (
    command: PublishPublicationCommand,
  ) => Promise<{ ok: true; value: PublicationJobView; replayed: boolean } | { ok: false; error: CatalogPublicationFailure }>;
  readonly getPublication: (input: {
    readonly jobId: string;
    readonly organizationId: string;
    readonly actorKind: TrustedPublicationActorKind;
  }) => Promise<{ ok: true; value: PublicationJobView } | { ok: false; error: CatalogPublicationFailure }>;
  readonly getPublicationSurface: (input: {
    readonly organizationId: string;
    readonly actorKind: TrustedPublicationActorKind;
    readonly permissions: readonly BackendPermission[];
  }) => Promise<{ ok: true; value: PublicationSurfaceView } | { ok: false; error: CatalogPublicationFailure }>;
  readonly listPublications: (input: {
    readonly organizationId: string;
    readonly actorKind: TrustedPublicationActorKind;
    readonly permissions: readonly BackendPermission[];
    readonly limit?: number;
  }) => Promise<{ ok: true; value: readonly PublicationJobView[] } | { ok: false; error: CatalogPublicationFailure }>;
};

export type PublicationSurfaceView = {
  readonly publicationEnabled: boolean;
  readonly lowRiskSingleActorPublish: boolean;
  readonly policyRevision: number;
  readonly frozen: boolean;
  readonly adopted: boolean;
  readonly currentReleaseId: string | null;
  readonly authoringAllowed: boolean;
  readonly publishingAllowed: boolean;
  readonly reviewHighRiskAllowed: boolean;
  readonly blockers: readonly (
    | "publication-policy-disabled"
    | "publication-frozen"
    | "catalog-not-adopted"
    | "publication-capability-missing"
    | "publication-not-authorized"
  )[];
};
