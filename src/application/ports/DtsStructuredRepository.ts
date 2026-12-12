export type DtsValueType =
  | "u32-array"
  | "bytes"
  | "string-list"
  | "phandle-list"
  | "mixed"
  | "bool"
  | "empty";

export type DtsSourceLocator = {
  startOffset: number;
  endOffset: number;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
};

export type DtsStructuralProperty = {
  name: string;
  valueType: DtsValueType;
  rawText: string;
  normalizedValue: string;
  source?: DtsSourceLocator;
};

export type DtsStructuralPhandleRef = {
  fromProperty: string;
  targetLabel: string;
  resolvedTargetPath?: string;
};

export type DtsStructuralNode = {
  nodePath: string;
  name: string;
  unitAddress?: string;
  labels: string[];
  compatible?: string;
  status?: string;
  properties: DtsStructuralProperty[];
  phandleRefs: DtsStructuralPhandleRef[];
  source?: DtsSourceLocator;
};

export type DtsNavigationScope = { navigationScope?: "organization" };

export type DtsStructureNavigation =
  | { status: "ready"; catalogReleaseId: string; managedNodePaths: string[] }
  | { status: "unavailable"; reason: "catalog-unavailable" | "registration-unavailable" };

export type DtsStructureResult = {
  nodes: DtsStructuralNode[];
  navigation?: DtsStructureNavigation;
};

export type DtsSearchBy = "path" | "address" | "label" | "compatible" | "value" | "file";

export type DtsSearchQuery = {
  q: string;
  by?: DtsSearchBy;
} & DtsNavigationScope;

export type DtsSearchHit = {
  fileId: string;
  fileName: string;
  versionId: string;
  nodePath: string;
  propertyName?: string;
  snippet?: string;
  source?: DtsSourceLocator;
};

export type DtsSearchResult = {
  hits: DtsSearchHit[];
};

export type ConfigSetRole = "base" | "overlay" | "charging" | "thermal" | "misc";

export type DtsConfigSet = {
  id: string;
  organizationId: string;
  projectId: string;
  name: string;
  description?: string;
  derivedFromId?: string;
  createdAt: string;
  updatedAt: string;
};

export type CreateConfigSetInput = {
  name: string;
  description?: string;
  derivedFromId?: string;
};

export type DtsConfigSetFile = {
  configSetId: string;
  fileId: string;
  role: ConfigSetRole;
  sortOrder: number;
};

export type DtsConfigSetMemberFile = DtsConfigSetFile & {
  platformVersionId?: string;
  sharedReference?: { referenceId: string; resourceId: string; versionId: string; version: number; memberId: string; digest: string; readOnly: true; direct?:boolean };
  fileName: string;
  format: "dts" | "json";
  currentVersionId?: string;
  currentVersionNumber?: number;
};

export type AddConfigSetFileInput = {
  fileId: string;
  role: ConfigSetRole;
  sortOrder?: number;
};

export type BaselineStatus = "draft" | "released" | "historical";

export type DtsReleaseBaseline = {
  id: string;
  organizationId: string;
  configSetId: string;
  name: string;
  notes?: string;
  errata?: Array<{ id: string; note: string; source: string; actorName: string; createdAt: string }>;
  status: BaselineStatus;
  createdBy?: string;
  createdAt: string;
};

export type CreateBaselineInput = {
  name: string;
  notes?: string;
  gateToken: string;
  acknowledgedWarningIds?: string[];
};

export type ReleaseBaselineInput = {
  gateToken: string;
  acknowledgedWarningIds?: string[];
};

export type DtsReleaseReadinessLevel = "blocked" | "warning" | "ready" | "in-sync";

export type DtsReleaseReadinessRemediationKind =
  | "assign-member-version"
  | "resolve-conflict"
  | "complete-pending-change"
  | "fix-validation"
  | "resolve-governance-task"
  | "acknowledge-warning"
  | "retry-evaluation";

export type DtsReleaseReadinessIssue = {
  id: string;
  severity: "blocker" | "warning";
  code: string;
  message: string;
  target?: {
    fileId?: string;
    fileName?: string;
    nodePath?: string;
    propertyName?: string;
    source?: DtsSourceLocator;
    conflictId?: string;
    changeRequestId?: string;
    configRevisionId?: string;
  };
  remediation: {
    kind: DtsReleaseReadinessRemediationKind;
    label: string;
    href?: string;
  };
  acknowledgementRequired?: boolean;
  acknowledged?: boolean;
};

export type DtsReleaseReadiness = {
  available: boolean;
  level: DtsReleaseReadinessLevel;
  blockers: DtsReleaseReadinessIssue[];
  warnings: DtsReleaseReadinessIssue[];
  gateToken: string;
  evaluatedAt: string;
  configSetId: string;
  projectId: string;
  releasedBaselineId?: string;
  canCreateBaseline: boolean;
  canRelease: boolean;
  unavailableReason?: string;
};

export type DtsStructuralChange =
  | { kind: "node_added" | "node_removed"; nodePath: string }
  | {
      kind: "prop_added" | "prop_removed" | "prop_changed";
      nodePath: string;
      prop: string;
      before?: string;
      after?: string;
    };

export type BaselineMemberCompareStatus = "unchanged" | "version_changed" | "file_added" | "file_removed";

export type DtsBaselineMemberComparison = {
  fileId: string;
  fileName?: string;
  status: BaselineMemberCompareStatus;
  baselineVersionId?: string;
  currentVersionId?: string;
  structuralDiff?: DtsStructuralChange[];
};

export type DtsCompareBaselineResult = {
  baselineId: string;
  against?: "working" | "released";
  againstBaselineId?: string;
  members: DtsBaselineMemberComparison[];
};

export type CompareBaselineOptions = {
  against?: "working" | "released";
};

export type DtsRollbackBaselineResult = {
  baselineId: string;
  restored: number;
};

export type DtsRestorePreviewMember = {
  fileId: string;
  canonicalOwned: boolean;
  fileName?: string;
  fromVersionId: string | null;
  fromVersionNumber?: number;
  toVersionId: string;
  toVersionNumber: number;
  action: "noop" | "rollback-pointer";
};

export type DtsRestorePreviewResult = {
  baselineId: string;
  configSetId: string;
  releasedBaselineId?: string;
  releasedBaselineUnchanged: true;
  members: DtsRestorePreviewMember[];
  driftedCount: number;
  canonical?: {
    canRestore: boolean; proofToken?: string; sourceConfigRevisionId?: string; missingInformation: string[];
    historicalRevisions: Array<{ id: string; revisionNumber: number }>; editorHref: string; requiresCompositionConfirmation: boolean;
    members: Array<{ fileId: string; fileName: string; fromVersionId: string | null; toVersionId: string; versionNumber: number;
      role: string; sortOrder: number; action: "restore" | "reattach" | "retain-added" | "unchanged"; compositionChanged: boolean }>;
    entryFile: string | null; includeSearchPaths: string[]; overlayOrder: string[];
    sharedDependencies?: Array<{ resourceId: string; name: string; beforeVersion: number | null; targetVersion: number; mountPath: string }>;
    impact: { parameterChanges: number; retainedBindings: number; restoredBindings: number; sourceReplacements: number };
  };
};

export type DtsCanonicalBaselineRestoreInput = { sourceConfigRevisionId?: string; proofToken: string;
  confirmCompositionChanges: boolean; reason: string; clientMutationId: string };

export type DtsValidationGateResult = {
  ok: boolean;
  mode: "block" | "warn" | "off";
  requiresConfirmation: boolean;
  diagnostics: Array<{
    file?: string;
    line?: number;
    severity: "error" | "warning" | "info";
    message: string;
  }>;
  compiler: "dtc" | "unavailable";
};

export type DtsReleaseBaselineResult = {
  item: DtsReleaseBaseline;
  gate: DtsValidationGateResult;
};

export type DtsExportConfigSetManifestMember = {
  fileId: string;
  fileName: string;
  role: ConfigSetRole;
  sortOrder: number;
  versionNumber: number;
  format: "dts" | "json";
};

export type DtsExportConfigSetManifest = {
  sourcePackage?: import("@wiseeff/dto-schemas").ConfigSetSourcePackage;
  configSetId: string;
  name: string;
  projectId: string;
  exportedAt: string;
  validation?: {
    ok: boolean;
    mode: "block" | "warn" | "off";
    compiler: "dtc" | "unavailable";
    requiresConfirmation: boolean;
  };
  members: DtsExportConfigSetManifestMember[];
};

export type DtsExportConfigSetFile = {
  name: string;
  format: "dts" | "json";
  content: string;
};

export type DtsExportConfigSetResult = {
  manifest: DtsExportConfigSetManifest;
  files: DtsExportConfigSetFile[];
};

/** One structured DTS property edit submitted through the existing change-request flow. */
export type DtsStructuredEditUnit = {
  fileId: string;
  nodePath: string;
  propertyName: string;
  /** CST-preserving property text; becomes CR targetValue / writeback payload. */
  rawText: string;
  reason?: string;
};

export type DtsSubmitStructuredEditsInput = {
  edits: DtsStructuredEditUnit[];
  reason?: string;
  assignees?: {
    hardwareCommitterId: string;
    softwareCommitterId: string;
    softwareUserId: string;
  };
};

export type DtsStructuredSubmissionItem = {
  requestId?: string;
  parameterId: string;
  name?: string;
  module?: string;
  currentValue?: string;
  targetValue: string;
  reason: string;
};

export type DtsStructuredSubmissionRound = {
  id: string;
  projectId: string;
  projectName?: string;
  submitter?: string;
  createdAt?: string;
  status: string;
  summary?: string;
  items: DtsStructuredSubmissionItem[];
};

/**
 * Structured DTS + config-set/baseline surface for P3 / P3.1.
 * New UI must consume this port; do not call HTTP clients directly from panels.
 */
export interface DtsStructuredRepository {
  getStructure(projectId: string, fileId: string, versionId: string, options?: DtsNavigationScope): Promise<DtsStructureResult>;
  search(projectId: string, query: DtsSearchQuery): Promise<DtsSearchResult>;

  listConfigSets(projectId: string): Promise<DtsConfigSet[]>;
  listConfigSetFiles(projectId: string, configSetId: string): Promise<DtsConfigSetMemberFile[]>;
  createConfigSet(projectId: string, input: CreateConfigSetInput): Promise<DtsConfigSet>;
  addConfigSetFile(projectId: string, configSetId: string, input: AddConfigSetFileInput): Promise<DtsConfigSetFile>;
  removeConfigSetFile(projectId: string, configSetId: string, fileId: string): Promise<void>;

  listBaselines(projectId: string, configSetId: string): Promise<DtsReleaseBaseline[]>;
  getBaseline(
    projectId: string,
    baselineId: string
  ): Promise<{ item: DtsReleaseBaseline; members: Array<{ baselineId: string; fileId: string; fileName?: string; fileVersionId: string; versionNumber: number }> }>;
  getReleaseReadiness(
    projectId: string,
    configSetId: string,
    options?: { acknowledgedWarningIds?: string[]; progressId?: string; cachedOnly?: boolean }
  ): Promise<DtsReleaseReadiness>;
  createBaseline(projectId: string, configSetId: string, input: CreateBaselineInput): Promise<DtsReleaseBaseline>;
  compareBaseline(
    projectId: string,
    baselineId: string,
    options?: CompareBaselineOptions
  ): Promise<DtsCompareBaselineResult>;
  previewRestoreBaseline(projectId: string, baselineId: string, input?: { sourceConfigRevisionId: string }): Promise<DtsRestorePreviewResult>;
  rollbackBaseline(projectId: string, baselineId: string, input?: DtsCanonicalBaselineRestoreInput): Promise<DtsRollbackBaselineResult>;
  releaseBaseline(
    projectId: string,
    baselineId: string,
    input: ReleaseBaselineInput
  ): Promise<DtsReleaseBaselineResult>;

  exportConfigSet(projectId: string, configSetId: string): Promise<DtsExportConfigSetResult>;

  /** Submit structured edits as a change-request round (rawText fidelity). */
  submitStructuredEdits(
    projectId: string,
    input: DtsSubmitStructuredEditsInput
  ): Promise<DtsStructuredSubmissionRound>;
}
