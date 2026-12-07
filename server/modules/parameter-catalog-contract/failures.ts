import type {
  CatalogReleaseDigest,
  CatalogReleaseId,
  CatalogSubjectId
} from "./ids";
import type { CatalogKernelOperation } from "./operations";
import type {
  CatalogReleaseIdentity,
  CatalogReleasePin,
  OptionalValue
} from "./results";

const freezeRegistry = <const Values extends readonly unknown[]>(values: Values): Values => {
  Object.freeze(values);
  return values;
};

export const catalogReleaseViolationCodes = freezeRegistry([
  "manifest-unreadable",
  "entry-missing",
  "entry-unlisted",
  "unsafe-entry-path",
  "file-digest-mismatch",
  "aggregate-digest-mismatch",
  "schema-invalid",
  "normalization-nondeterministic",
  "duplicate-stable-identity",
  "stable-key-reassigned",
  "alias-collision",
  "alias-owner-mismatch",
  "alias-chain-forbidden",
  "predecessor-mismatch",
  "membership-omitted",
  "lifecycle-tombstone-mismatch",
  "definition-snapshot-incomplete",
  "revision-derivation-invalid"
]);
export type CatalogReleaseViolationCode = (typeof catalogReleaseViolationCodes)[number];

export interface CatalogReleaseViolation {
  readonly code: CatalogReleaseViolationCode;
  readonly location: OptionalValue<string>;
  readonly subjectId: OptionalValue<CatalogSubjectId>;
  readonly detail: string;
}

export const catalogDriftViolationCodes = freezeRegistry([
  "release-identity-mismatch",
  "materialization-fingerprint-mismatch",
  "subject-root-mismatch",
  "subject-membership-mismatch",
  "alias-owner-mismatch",
  "alias-membership-mismatch",
  "definition-identity-mismatch",
  "definition-revision-mismatch",
  "definition-head-mismatch",
  "release-head-provenance-mismatch",
  "unexpected-catalog-row",
  "organization-owned-catalog-row",
  "current-pointer-mismatch"
]);
export type CatalogDriftViolationCode = (typeof catalogDriftViolationCodes)[number];

export interface CatalogDriftViolation {
  readonly code: CatalogDriftViolationCode;
  readonly relation: string;
  readonly identity: string;
  readonly detail: string;
}

export type CatalogKernelError =
  | {
      readonly kind: "invalid-release";
      readonly phase: "source" | "compile" | "lineage" | "install-preflight";
      readonly violations: readonly CatalogReleaseViolation[];
    }
  | {
      readonly kind: "drift";
      readonly scope: "current" | "pinned" | "candidate-install";
      readonly expected: CatalogReleasePin;
      readonly actual: CatalogReleaseIdentity | null;
      readonly violations: readonly CatalogDriftViolation[];
    }
  | {
      readonly kind: "release-mismatch";
      readonly expected: CatalogReleasePin;
      readonly actual: CatalogReleaseIdentity | null;
    }
  | {
      readonly kind: "digest-conflict";
      readonly releaseId: CatalogReleaseId;
      readonly expected: CatalogReleaseDigest;
      readonly actual: CatalogReleaseDigest;
    }
  | {
      readonly kind: "unsupported-lineage";
      readonly installed: CatalogReleaseIdentity | null;
      readonly target: CatalogReleaseIdentity;
      readonly reason: "gap" | "wrong-predecessor" | "stale-expected-current";
    }
  | {
      readonly kind: "synchronization-busy";
      readonly retryable: true;
    }
  | {
      readonly kind: "historical-release-unavailable";
      readonly pin: CatalogReleasePin;
    }
  | {
      readonly kind: "switch-back-forbidden";
      readonly reason:
        | "traffic-observed"
        | "candidate-write-observed"
        | "previous-projection-invalid"
        | "migration-incompatible";
    }
  | {
      readonly kind: "invalid-selector";
      readonly field:
        | "driver-compatible"
        | "node-type-name"
        | "configuration-schema-id"
        | "property-key";
    }
  | {
      readonly kind: "permission-denied";
      readonly operation: CatalogKernelOperation;
    }
  | {
      readonly kind: "storage-failure";
      readonly operation: CatalogKernelOperation;
      readonly retryable: boolean;
    };

export const catalogCurrentGuardFailureCodes = freezeRegistry([
  "PCAT-GUARD-RELEASE-MISMATCH",
  "PCAT-GUARD-SUBJECT-NOT-PUBLISHED",
  "PCAT-GUARD-SUBJECT-RETIRED",
  "PCAT-GUARD-DRIFT",
  "PCAT-GUARD-SYNCHRONIZATION-BUSY"
]);
export type CatalogCurrentGuardFailureCode =
  (typeof catalogCurrentGuardFailureCodes)[number];

export const apiFailureReasons = freezeRegistry([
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
]);
export type ApiFailureReason = (typeof apiFailureReasons)[number];

export const databaseVerificationGateIds = freezeRegistry([
  "PCAT-DB-V01",
  "PCAT-DB-V02",
  "PCAT-DB-V03",
  "PCAT-DB-V04",
  "PCAT-DB-V05",
  "PCAT-DB-V06",
  "PCAT-DB-V07",
  "PCAT-DB-V08",
  "PCAT-DB-V09",
  "PCAT-DB-V10",
  "PCAT-DB-V11",
  "PCAT-DB-V12",
  "PCAT-DB-V13",
  "PCAT-DB-V14",
  "PCAT-DB-V15",
  "PCAT-DB-V16",
  "PCAT-DB-V17"
]);
export type DatabaseVerificationGateId = (typeof databaseVerificationGateIds)[number];

export const databaseVerificationFailureCodes = freezeRegistry([
  "PCAT-VRF-V01-DUPLICATE-CURRENT-DEFINITION",
  "PCAT-VRF-V02-CURRENT-REVISION-CARDINALITY",
  "PCAT-VRF-V03-OWNER-SCOPE-MISMATCH",
  "PCAT-VRF-V04-SUBJECT-MEMBERSHIP-MISSING",
  "PCAT-VRF-V05-PLACEMENT-CARDINALITY",
  "PCAT-VRF-V06-BINDING-DEFINITION-MISMATCH",
  "PCAT-VRF-V07-PROJECT-VALUE-REVISION-MISMATCH",
  "PCAT-VRF-V08-PROTECTED-ID-UNMAPPED",
  "PCAT-VRF-V09-SOURCE-CONSERVATION",
  "PCAT-VRF-V10-R6-R8-IDENTITY-MERGE",
  "PCAT-VRF-V11-ARCHIVE-INTEGRITY",
  "PCAT-VRF-V12-CATALOG-MATERIALIZATION-DRIFT",
  "PCAT-VRF-V13-LEGACY-WRITER-REACHABLE",
  "PCAT-VRF-V14-BINDING-TIP-CONSERVATION",
  "PCAT-VRF-V15-AUDIT-CONTINUITY",
  "PCAT-VRF-V16-ORGANIZATION-STRUCTURAL-CATALOG",
  "PCAT-VRF-V17-MODE-RESULT-MISMATCH"
]);
export type DatabaseVerificationFailureCode =
  (typeof databaseVerificationFailureCodes)[number];

export const migrationVerificationGateIds = freezeRegistry([
  "PCAT-DB-M01",
  "PCAT-DB-M02",
  "PCAT-DB-M03",
  "PCAT-DB-M04"
]);
export type MigrationVerificationGateId = (typeof migrationVerificationGateIds)[number];

export const migrationVerificationFailureCodes = freezeRegistry([
  "PCAT-MIG-PACKAGE-INVENTORY-DRIFT",
  "PCAT-MIG-APPLIED-FILE-MISSING",
  "PCAT-MIG-HISTORICAL-ALIAS-INVALID",
  "PCAT-SCHEMA-MIGRATION-RESULT-MISMATCH"
]);
export type MigrationVerificationFailureCode =
  (typeof migrationVerificationFailureCodes)[number];

export const privilegeVerificationGateIds = freezeRegistry([
  "PCAT-DB-P01",
  "PCAT-DB-P02"
]);
export type PrivilegeVerificationGateId = (typeof privilegeVerificationGateIds)[number];

export const privilegeVerificationFailureCodes = freezeRegistry([
  "PCAT-PRIV-CATALOG-IMMUTABILITY-BYPASS",
  "PCAT-PRIV-LEGACY-WRITER-BYPASS"
]);
export type PrivilegeVerificationFailureCode =
  (typeof privilegeVerificationFailureCodes)[number];

export const comparisonVerificationGateIds = freezeRegistry([
  "PCAT-CMP-D01",
  "PCAT-CMP-D02",
  "PCAT-CMP-D03",
  "PCAT-CMP-D04",
  "PCAT-CMP-D05",
  "PCAT-CMP-D06",
  "PCAT-CMP-D07",
  "PCAT-CMP-D08",
  "PCAT-CMP-D09"
]);
export type ComparisonVerificationGateId = (typeof comparisonVerificationGateIds)[number];

export const comparisonVerificationFailureCodes = freezeRegistry([
  "PCAT-CMP-D01-DEFINITION-SEMANTICS",
  "PCAT-CMP-D02-SUBJECT-IDENTITY",
  "PCAT-CMP-D03-REGISTRATION-PLACEMENT",
  "PCAT-CMP-D04-BINDING-HISTORY",
  "PCAT-CMP-D05-PROJECT-VALUE-PIN",
  "PCAT-CMP-D06-REVIEW-PROPOSAL-OBSERVATION",
  "PCAT-CMP-D07-PROTECTED-CONSUMER-REFERENCE",
  "PCAT-CMP-D08-SOURCE-WRITEBACK",
  "PCAT-CMP-D09-LEGACY-OPERATOR-OUTCOME"
]);
export type ComparisonVerificationFailureCode =
  (typeof comparisonVerificationFailureCodes)[number];

export const comparatorFailureCodes = freezeRegistry([
  "PCAT-CMP-CORPUS-COVERAGE",
  "PCAT-CMP-UNEXPLAINED-DIFFERENCE",
  "PCAT-CMP-UNQUERYABLE-PROTECTED-REFERENCE",
  "PCAT-CMP-EXPECTED-DIFFERENCE-EVIDENCE",
  "PCAT-CMP-REPORT-INTEGRITY"
]);
export type ComparatorFailureCode = (typeof comparatorFailureCodes)[number];

export const reportFailureCodes = freezeRegistry(["PCAT-REPORT-NONDETERMINISTIC"]);
export type ReportFailureCode = (typeof reportFailureCodes)[number];

export const catalogUpgradeFailureCodes = freezeRegistry([
  "PCAT-UPG-CANDIDATE-DIGEST-MISMATCH"
]);
export type CatalogUpgradeFailureCode = (typeof catalogUpgradeFailureCodes)[number];

export const parameterCatalogFailureFamilies = freezeRegistry([
  "PCAT-ART-*",
  "PCAT-MIG-*",
  "PCAT-SCHEMA-*",
  "PCAT-SYNC-*",
  "PCAT-CLASS-*",
  "PCAT-MAP-*",
  "PCAT-REG-*",
  "PCAT-BIND-*",
  "PCAT-ARCH-*",
  "PCAT-VRF-*",
  "PCAT-CMP-*",
  "PCAT-API-*",
  "PCAT-AUTH-*",
  "PCAT-UI-*",
  "PCAT-UPG-*",
  "PCAT-WRITER-*",
  "PCAT-RP-*",
  "PCAT-RESTORE-*",
  "PCAT-RET-*"
]);
export type ParameterCatalogFailureFamily =
  (typeof parameterCatalogFailureFamilies)[number];
