import type {
  CatalogDefinitionPublicationFact,
  CatalogRuntime,
  CurrentCatalogSnapshot,
  PinnedCatalogSnapshot,
  PropertyKey,
} from "../../catalog-kernel/interface";
import type { parameterCatalogKernelReadByRouteId } from "../../contracts/dtoSchemas/parameterCatalog";
import type { CatalogReleaseNode } from "../../catalog-kernel/compiler/types";
import type { UsageProjectScope } from "../../parameter-bindings/usage";
import type {
  CatalogCursor,
  CatalogReleasePin,
  CatalogSubjectId,
  OptionalValue,
  ParameterDefinitionId,
} from "../../parameter-catalog-contract/index";

export type CatalogIdSelection<Id extends string = string> =
  | { readonly kind: "all" }
  | { readonly kind: "only"; readonly ids: readonly Id[]; readonly fingerprint: string };

export type CatalogReadRouteId = keyof typeof parameterCatalogKernelReadByRouteId;

export type CatalogReadRequest = {
  readonly method: "GET";
  readonly path: string;
  readonly params: Record<string, string>;
  readonly query: Record<string, string | string[]>;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly requestId: string;
};

export type CatalogReadResponse = {
  readonly status: number;
  readonly body: unknown;
  readonly headers: Readonly<Record<string, string>>;
};

export type TrustedCatalogActorKind = "user" | "org-admin" | "platform-admin" | "agent";

export type TrustedCatalogScope = {
  readonly principalId: string;
  readonly organizationId: string;
  readonly actorKind: TrustedCatalogActorKind;
  readonly canReadCatalog: boolean;
  readonly canRegister: boolean;
  readonly projectScope: UsageProjectScope;
  readonly subjects: CatalogIdSelection<CatalogSubjectId>;
  readonly definitions: CatalogIdSelection<ParameterDefinitionId>;
};

export type CatalogReadAuthResult =
  | { readonly ok: true; readonly scope: TrustedCatalogScope }
  | { readonly ok: false; readonly status: 401 | 403 };

export type CatalogDocumentFacts = {
  readonly pin: CatalogReleasePin;
  readonly snapshotKind: "current" | "pinned";
  readonly releaseSequence: number;
  readonly publishedAt: string;
  readonly materializedAt: string;
  readonly materializationFingerprint: string;
};

export type CatalogReadinessResult =
  | { readonly status: "ready"; readonly document: CatalogDocumentFacts }
  | { readonly status: "unpublished" }
  | { readonly status: "not-ready"; readonly retryAfterSeconds: number }
  | { readonly status: "unknown" };

export type CatalogReadinessPort = {
  current(): Promise<CatalogReadinessResult>;
  named(catalogReleaseId: string, expectedDigest?: string): Promise<CatalogReadinessResult>;
};

export type CatalogRegistrationProjection =
  | { readonly status: "unregistered" }
  | {
      readonly status: "active" | "retired";
      readonly id: string;
      readonly displayAlias?: string;
      readonly method?: "explicit" | "automatic" | "review";
      readonly placement?: {
        readonly id: string;
        readonly displayName: string;
        readonly parentPlacementId: string | null;
        readonly ownerSubjectId?: string;
        readonly structural?: true;
      };
    };

export type RegistrationProjectionPort = {
  projectSubjects(input: {
    readonly organizationId: string;
    readonly subjectIds: readonly CatalogSubjectId[];
    readonly canRegister: boolean;
    readonly principalId?: string;
    readonly observedRelease?: CatalogReleasePin;
  }): Promise<ReadonlyMap<CatalogSubjectId, {
    readonly registration: CatalogRegistrationProjection;
    readonly reviewCount: number;
  }>>;
  projectSubject(input: {
    readonly organizationId: string;
    readonly subjectId: CatalogSubjectId;
    readonly canRegister: boolean;
    readonly principalId?: string;
    readonly observedRelease?: CatalogReleasePin;
  }): Promise<{
    readonly registration: CatalogRegistrationProjection;
    readonly reviewCount: number;
  }>;
  projectDefinition(input: {
    readonly organizationId: string;
    readonly subjectId: CatalogSubjectId;
    readonly principalId?: string;
    readonly observedRelease?: CatalogReleasePin;
  }): Promise<CatalogRegistrationProjection>;
  selectSubjectIds(input: {
    readonly organizationId: string;
    readonly registration?: string;
    readonly principalId?: string;
    readonly catalogSubjectIds?: readonly CatalogSubjectId[];
  }): Promise<CatalogIdSelection<CatalogSubjectId>>;
  /**
   * Resolve an organization module subtree to the subjects placed at or below
   * it. This must run before pagination so a module selection filters the
   * complete result set rather than the first loaded page.
   */
  selectPlacementSubtreeSubjectIds(input: {
    readonly organizationId: string;
    readonly moduleId: string;
    readonly includeRetired?: boolean;
    readonly principalId?: string;
  }): Promise<{ readonly subjectIds: readonly CatalogSubjectId[]; readonly moduleName: string | null }>;
  selectDefinitionIds(input: {
    readonly organizationId: string;
    readonly registration?: string;
    readonly principalId?: string;
    readonly catalogDefinitions?: ReadonlyArray<{
      readonly id: ParameterDefinitionId;
      readonly subjectId: CatalogSubjectId;
    }>;
  }): Promise<CatalogIdSelection<ParameterDefinitionId>>;
};

export type CatalogUsageSummary = {
  readonly policyCount: number | null;
  readonly projectCount: number;
  readonly currentValueCount: number;
  readonly configurationSummary?: { readonly configuredProjectCount: number; readonly configuredInstanceCount: number } | null;
};

export type UsageProjectionPort = {
  summarizeMany(input: {
    readonly organizationId: string;
    readonly definitionIds: readonly ParameterDefinitionId[];
    readonly principalId?: string;
    readonly projectScope: UsageProjectScope;
    readonly configurationProjectId?: string;
    /** Server-side project filter already verified the complete candidate set. */
    readonly configurationAlreadySelected?: boolean;
  }): Promise<ReadonlyMap<ParameterDefinitionId, CatalogUsageSummary>>;
  summarize(input: {
    readonly organizationId: string;
    readonly definitionId: ParameterDefinitionId;
    readonly principalId?: string;
    readonly projectScope: UsageProjectScope;
  }): Promise<CatalogUsageSummary>;
};

export type ComposedTimelineFact = {
  readonly id: string;
  readonly kind: "catalog-publication" | "history" | "audit";
  readonly definitionId: string;
  readonly revisionId: string | null;
  readonly revisionNumber: number | null;
  readonly catalogReleaseId: string | null;
  readonly publishedAt: string;
  readonly changes?: ReadonlyArray<"introduced" | "content" | "documentation" | "lifecycle">;
  readonly summary?: string;
};

export type TimelineComposerPort = {
  compose(input: {
    readonly definitionId: ParameterDefinitionId;
    readonly facts: readonly CatalogDefinitionPublicationFact[];
    readonly next: OptionalValue<CatalogCursor>;
    readonly scope: TrustedCatalogScope;
  }): Promise<{
    readonly items: readonly ComposedTimelineFact[];
    readonly next: OptionalValue<CatalogCursor>;
  }>;
};

export type CatalogReadPorts = {
  readonly runtime: CatalogRuntime;
  /** Apply current organization recognition only after resolving the trusted read scope. */
  readonly projectOrganizationRecognition?: (organizationId: string, snapshot: CurrentCatalogSnapshot) => Promise<CurrentCatalogSnapshot>;
  readonly readiness: CatalogReadinessPort;
  readonly registration: RegistrationProjectionPort;
  readonly usage: UsageProjectionPort;
  readonly selectConfiguredDefinitions?: (organizationId: string, definitionIds: readonly string[], projectId?: string) => Promise<ReadonlyMap<string, { configuredProjectCount: number; configuredInstanceCount: number }>>;
  readonly timeline: TimelineComposerPort;
  readonly authenticate: (request: CatalogReadRequest) => Promise<CatalogReadAuthResult>;
  readonly loadRevisionExportSnapshot?: (pin: CatalogReleasePin) => Promise<CatalogReleaseNode | null>;
};

export type LoadedCatalogSnapshot = CurrentCatalogSnapshot | PinnedCatalogSnapshot;

export type CatalogListQuery = {
  readonly view?: "library";
  readonly cursor: OptionalValue<CatalogCursor>;
  readonly limit: number;
  readonly type?: "driver" | "node-type" | "configuration-schema";
  readonly lifecycle?: string;
  /** Optional owner membership lifecycle filter for definition collections. */
  readonly subjectLifecycle?: "active" | "retired";
  readonly registration?: string;
  readonly search?: string;
  readonly subjectId?: CatalogSubjectId;
  /** Trusted multi-subject scope, applied before pagination. */
  readonly subjectIds?: readonly CatalogSubjectId[];
  /** Organization module subtree filter, resolved to subjects before pagination. */
  readonly placementModuleId?: string;
  readonly placementScope?: "library";
  readonly propertyKey?: PropertyKey;
  readonly usageProjectId?: string;
};
