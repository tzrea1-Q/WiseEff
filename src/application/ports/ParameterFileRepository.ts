import type { HistoricalAttribution } from "@/domain/identity/historicalAttribution";

export type ParameterFileFormat = "dts" | "json";
export type ParameterFileVersionOrigin = "upload" | "writeback" | "rollback";

export type ParameterFileParsedIndexEntry = {
  value: string;
  line?: number;
};

export type ParameterFileParsedIndex = Record<string, ParameterFileParsedIndexEntry>;

export type ProjectParameterFile = {
  id: string;
  projectId: string;
  fileName: string;
  format: ParameterFileFormat;
  moduleHint?: string;
  enabled: boolean;
  currentVersionId?: string;
  currentVersionNumber?: number;
  updatedAt: string;
};

export type ProjectParameterFileVersion = {
  id: string;
  fileId: string;
  versionNumber: number;
  checksum: string;
  sizeBytes: number;
  parsedIndex: ParameterFileParsedIndex;
  origin: ParameterFileVersionOrigin;
  createdAt: string;
  createdByUserId?: string | null;
  createdByDisplayName?: string | null;
  historicalAttribution?: HistoricalAttribution;
};

export type UploadParameterFileInput = {
  fileName: string;
  contentBase64: string;
};

export type ParameterFileProtectedReferencePin = {
  kind: "canonical-pin";
  bindingId: string;
  definitionRevisionId?: string;
  currentValueId?: string;
};

export type ParameterFileWritebackSourcePin = {
  kind: "source-writeback";
  sourceRef: string;
  configRevisionId?: string;
  sourceFileName?: string;
  sourceNodePath?: string;
};

export type FileSyncSummary = {
  draftsCreated: number;
  unchanged: number;
  unmatched: number;
  skipped: boolean;
  /** Canonical source checks are review-gated and do not create file drafts. */
  sourceWorkflow?: "canonical";
  message?: string;
  /** Count of sync keys matched via (name, module) fallback rather than source_* bind. */
  identityFallbackUses?: number;
  protectedReferencePin?: ParameterFileProtectedReferencePin;
  writebackSourcePin?: ParameterFileWritebackSourcePin;
};

export type ParameterFileConflictStatus = "open" | "resolved_file" | "resolved_ui";

/** Source span for locating a conflict in DTS/text (mirrors server FileSyncConflictSourceLocator). */
export type ParameterFileConflictSourceLocator = {
  startOffset: number;
  endOffset: number;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
};

export type ParameterFileSyncConflict = {
  id: string;
  organizationId: string;
  projectId: string;
  projectParameterValueId: string;
  parameterDefinitionId: string;
  parameterName?: string;
  parameterModule?: string;
  fileVersionId: string;
  fileDraftId: string;
  uiDraftId: string;
  fileValue: string;
  uiDraftValue: string;
  status: ParameterFileConflictStatus;
  resolvedByUserId?: string;
  resolvedAt?: string;
  createdAt: string;
  /** Shared base / committed value before file sync and UI draft diverged. */
  baseValue?: string;
  fileVersionNumber?: number;
  /** Human-readable version label (e.g. `v12`). */
  fileVersionLabel?: string;
  fileVersionCreatedAt?: string;
  fileDraftUpdatedAt?: string;
  uiDraftUpdatedAt?: string;
  fileId?: string;
  fileName?: string;
  configSetId?: string;
  nodePath?: string;
  propertyName?: string;
  sourceNodePath?: string;
  source?: ParameterFileConflictSourceLocator;
};

export type RollbackParameterFileVersionResult = {
  item: ProjectParameterFileVersion;
  file: ProjectParameterFile;
};

export type DownloadParameterFileVersionResult = {
  contentType: string;
  fileName?: string;
  bytes: Uint8Array;
};

export type ParameterFileConflictResolution = "file" | "ui";

export type ResolveParameterFileConflictInput = {
  resolution: ParameterFileConflictResolution;
  reason?: string;
};

export type ParameterFileConflictBulkIneligibleReason =
  | "not_found"
  | "already_resolved"
  | "wrong_project"
  | "missing_values";

export type ParameterFileConflictBulkIneligible = {
  conflict: Pick<ParameterFileSyncConflict, "id"> & Partial<ParameterFileSyncConflict>;
  reason: ParameterFileConflictBulkIneligibleReason;
};

export type ParameterFileConflictBulkPreview = {
  resolution: ParameterFileConflictResolution;
  eligible: ParameterFileSyncConflict[];
  ineligible: ParameterFileConflictBulkIneligible[];
  impact: {
    eligibleCount: number;
    ineligibleCount: number;
    parameterNames: string[];
    fileIds: string[];
  };
};

export type ParameterFileConflictBulkResolveResult = {
  resolved: ParameterFileSyncConflict[];
  skipped: ParameterFileConflictBulkIneligible[];
};

export type PreviewBulkConflictResolutionInput = {
  resolution: ParameterFileConflictResolution;
  conflictIds?: string[];
};

export type ResolveConflictsBulkInput = {
  resolution: ParameterFileConflictResolution;
  conflictIds: string[];
  reason?: string;
};

/** One-shot DTS upload comparison against registered drivers (ADR-0007). */
export type IngestDriverSummary = {
  matchedRegistered: string[];
  newUnregistered: string[];
  matchedRegisteredCount: number;
  newUnregisteredCount: number;
};

export type UploadParameterFileResult = {
  item: ProjectParameterFile;
  version: ProjectParameterFileVersion;
  driverSummary?: IngestDriverSummary;
};

export type UploadParameterFileVersionResult = {
  item: ProjectParameterFileVersion;
  driverSummary?: IngestDriverSummary;
};

export type ParameterFileCandidateStatus =
  | "uploading"
  | "parsing"
  | "ready"
  | "blocked"
  | "failed"
  | "abandoned"
  | "stale"
  | "active";

export type ParameterFileCandidateDiagnostic = {
  severity: "error" | "warning" | "info";
  code: string;
  message: string;
  line?: number;
  file?: string;
  column?: number;
};

export type ParameterFileCandidateBlocker = {
  code: string;
  message: string;
};

export type ParameterFileCandidateStructuralChange =
  | { kind: "node_added" | "node_removed"; nodePath: string }
  | {
      kind: "prop_added" | "prop_removed" | "prop_changed";
      nodePath: string;
      prop: string;
      before?: string;
      after?: string;
    };

export type ParameterFileCandidateImpact = {
  textDiff?: string;
  structuralDiff?: ParameterFileCandidateStructuralChange[];
  diagnostics?: ParameterFileCandidateDiagnostic[];
  coverage?: IngestDriverSummary;
  conflicts?: Array<{
    id: string;
    parameterName?: string;
    parameterModule?: string;
    status: string;
    fileValue?: string;
    uiDraftValue?: string;
  }>;
  blockers?: ParameterFileCandidateBlocker[];
};

export type ParameterFileCandidate = {
  id: string;
  organizationId?: string;
  projectId: string;
  fileId?: string;
  fileName: string;
  format: ParameterFileFormat;
  status: ParameterFileCandidateStatus;
  baseVersionId?: string;
  checksum?: string;
  sizeBytes?: number;
  parsedIndex?: ParameterFileParsedIndex;
  diagnostics: ParameterFileCandidateDiagnostic[];
  impact: ParameterFileCandidateImpact;
  blockers: ParameterFileCandidateBlocker[];
  createdAt: string;
  updatedAt: string;
  createdByUserId?: string;
  abandonedAt?: string;
  abandonedByUserId?: string;
  activatedAt?: string;
  activatedByUserId?: string;
  activatedVersionId?: string;
};

export type CreateParameterFileCandidateInput = {
  fileName: string;
  contentBase64: string;
  fileId?: string;
  intent?: "source_revision";
  projectSourceEdit?: true;
  localOverride?: ProjectLocalOverrideInput;
  expectedCurrentVersionId?: string;
  expectedConfigRevisionId?: string;
  clientMutationId?: string;
};

export type ProjectLocalOverrideInput = {
  driverDefaultId?: string;
  expectedConfigRevisionId: string; logicalNodeId: string; propertyName: string;
  action: "set" | "remove-override" | "delete-property" | "enable-node" | "disable-node" | "remove-status-override" | "delete-node";
  rawText?: string; propertyOccurrenceId?: string; targetFileId?: string;
};
export type ProjectLocalOverrideDraft = {
  fileId: string; fileName: string; baseVersionId: string; configRevisionId: string;
  before: string; after: string; beforeValue: string | null; afterValue: string | null;
  action: ProjectLocalOverrideInput["action"];
  localOverride?: ProjectLocalOverrideInput;
};

export type ActivateParameterFileCandidateInput = {
  expectedCurrentVersionId?: string | null;
  configSetId?: string;
  role?: "base" | "overlay" | "charging" | "thermal" | "misc";
};

export type ActivateParameterFileCandidateResult = {
  item: ParameterFileCandidate;
  file: ProjectParameterFile;
  version: ProjectParameterFileVersion;
};

export type DownloadParameterFileCandidateResult = {
  contentType: string;
  fileName?: string;
  bytes: Uint8Array;
};

export type ParameterFileSourceReviewStatus = "pending" | "approved" | "rejected" | "withdrawn";

export type ParameterFileSourceWorkflow = {
  canonical: boolean;
  configSetId?: string;
  reason?: string;
  bindingCount: number;
  /** Server-frozen cohort/source-pin proof; present for canonical workflows. */
  proofToken?: string;
};

export type ParameterFileSourcePreview = {
  kind: "legacy" | "canonical" | "source_revision";
  canSubmit: boolean;
  reason?: string;
  candidateId: string;
  fileId?: string;
  format: string;
  baseVersionId?: string;
  bindingId?: string;
  definitionId?: string;
  baseCurrentValueId?: string;
  configRevisionId?: string;
  sourcePinId?: string;
  locator?: string;
  baseDigest?: string;
  proposedDigest?: string;
  configSetId?: string;
  diagnostics?: ParameterFileCandidateDiagnostic[];
  impact?: { parameterChanges: number; nodeAdditions: number; nodeRemovals: number; restoredParameters?: number };
  projectImpact?: {
    totalChanges: number;
    unmatchedParameters: number;
    changes: Array<{ nodeLocator: string; propertyName?: string; definitionId?: string;
      kind: "node" | "status" | "structural" | "parameter"; action: "add" | "change" | "remove" }>;
  };
  reviewers?: Array<{ userId: string; name: string }>;
  /** Server-frozen cohort/source-pin proof; present for canonical previews. */
  proofToken?: string;
  cohortProofToken?: string;
  before?: string;
  after?: string;
  bindings?: Array<{
    bindingId: string;
    definitionId: string;
    baseCurrentValueId: string;
    configRevisionId: string;
    sourcePinId: string;
    locator: string;
    displayPath?: string;
    baseDigest: string;
    proposedDigest: string;
    action: "set" | "delete";
    beforeText: string;
    afterText?: string;
  }>;
  request?: {
    id: string;
    status: ParameterFileSourceReviewStatus;
    kind: "single" | "batch" | "source_revision";
  };
};

export type ParameterFileSourceReviewResult = {
  requestId: string;
  status: ParameterFileSourceReviewStatus;
  replayed: boolean;
};

export type SubmitParameterFileSourceReviewInput = {
  expectedCurrentVersionId: string;
  expectedProofToken: string;
  expectedWorkflowProofToken?: string;
  assignedToUserId?: string;
  reason: string;
  clientMutationId?: string;
};

export type ApplyParameterFileSourceInput = {
  expectedCurrentVersionId: string;
  expectedProofToken: string;
  reason: string;
  clientMutationId: string;
};

export type SourceRevisionRequest = {
  id: string;
  projectId: string;
  candidateId: string;
  fileId: string;
  fileName: string;
  configSetId: string;
  status: ParameterFileSourceReviewStatus;
  applicationMode: "separate_review" | "administrator_direct";
  reason: string;
  submitterUserId: string | null;
  assignedToUserId: string | null;
  reviewerUserId: string | null;
  submitterName?: string | null;
  assignedToName?: string | null;
  reviewerName?: string | null;
  organizationName?: string | null;
  reviewerNote: string | null;
  createdAt: string;
  updatedAt: string;
  proofDigest: string;
  impact: { parameterChanges: number; nodeAdditions: number; nodeRemovals: number; restoredParameters?: number };
  before?: string;
  after?: string;
  appliedSourceResult?: { configRevisionId: string; fileVersionId: string } | null;
  canAdminister?: boolean;
  eligibleReviewers?: Array<{ userId: string; name: string }>;
  cancellation?: { userId: string | null; name: string | null; reason: string } | null;
};

export type RollbackParameterFileSourceReviewInput = {
  versionId: string;
  expectedCurrentVersionId: string;
  expectedProofToken: string;
  reason: string;
};


export interface ParameterFileRepository {
  applyCandidateSourceRevision?(projectId: string, candidateId: string, input: ApplyParameterFileSourceInput): Promise<SourceRevisionRequest>;
  listSourceRevisionRequests?(projectId: string, query?: { mine?: boolean; status?: string }): Promise<SourceRevisionRequest[]>;
  getSourceRevisionRequest?(projectId: string, requestId: string): Promise<SourceRevisionRequest>;
  reviewSourceRevisionRequest?(projectId: string, requestId: string, input: {
    decision: "approve" | "reject"; proofDigest: string; note?: string;
  }): Promise<SourceRevisionRequest>;
  withdrawSourceRevisionRequest?(projectId: string, requestId: string): Promise<SourceRevisionRequest>;
  cancelSourceRevisionRequest?(projectId: string, requestId: string, input: {
    proofDigest: string; expectedAssignedToUserId: string | null; reason: string;
  }): Promise<SourceRevisionRequest>;
  reassignSourceRevisionRequest?(projectId: string, requestId: string, input: {
    proofDigest: string; expectedAssignedToUserId: string | null; assignedToUserId: string;
  }): Promise<SourceRevisionRequest>;
  listFiles(projectId: string): Promise<ProjectParameterFile[]>;
  uploadFile(projectId: string, input: UploadParameterFileInput): Promise<UploadParameterFileResult>;
  uploadVersion(
    projectId: string,
    fileId: string,
    input: UploadParameterFileInput
  ): Promise<UploadParameterFileVersionResult>;
  listVersions(projectId: string, fileId: string): Promise<ProjectParameterFileVersion[]>;
  rollbackVersion(
    projectId: string,
    fileId: string,
    versionId: string
  ): Promise<RollbackParameterFileVersionResult>;
  downloadVersion(projectId: string, fileId: string, versionId: string): Promise<DownloadParameterFileVersionResult>;
  syncFile(projectId: string, fileId: string): Promise<FileSyncSummary>;
  getSourceWorkflow(projectId: string, fileId: string): Promise<ParameterFileSourceWorkflow>;
  listConflicts(projectId: string): Promise<ParameterFileSyncConflict[]>;
  resolveConflict(
    projectId: string,
    conflictId: string,
    input: ResolveParameterFileConflictInput
  ): Promise<ParameterFileSyncConflict>;
  previewBulkConflictResolution(
    projectId: string,
    input: PreviewBulkConflictResolutionInput
  ): Promise<ParameterFileConflictBulkPreview>;
  resolveConflictsBulk(
    projectId: string,
    input: ResolveConflictsBulkInput
  ): Promise<ParameterFileConflictBulkResolveResult>;
  listCandidates(projectId: string, options?: { fileId?: string; includeAbandoned?: boolean }): Promise<ParameterFileCandidate[]>;
  createCandidate(projectId: string, input: CreateParameterFileCandidateInput): Promise<ParameterFileCandidate>;
  prepareProjectLocalOverride?(projectId: string, configSetId: string, input: ProjectLocalOverrideInput): Promise<ProjectLocalOverrideDraft>;
  getCandidate(projectId: string, candidateId: string): Promise<ParameterFileCandidate>;
  getCandidateImpact(projectId: string, candidateId: string): Promise<{ item: ParameterFileCandidate; impact: ParameterFileCandidateImpact }>;
  downloadCandidate(projectId: string, candidateId: string): Promise<DownloadParameterFileCandidateResult>;
  abandonCandidate(projectId: string, candidateId: string): Promise<ParameterFileCandidate>;
  recomputeCandidate(projectId: string, candidateId: string): Promise<ParameterFileCandidate>;
  activateCandidate(
    projectId: string,
    candidateId: string,
    input: ActivateParameterFileCandidateInput
  ): Promise<ActivateParameterFileCandidateResult>;
  getCandidateSourcePreview(projectId: string, candidateId: string): Promise<ParameterFileSourcePreview>;
  submitCandidateSourceReview(
    projectId: string,
    candidateId: string,
    input: SubmitParameterFileSourceReviewInput
  ): Promise<ParameterFileSourceReviewResult>;
  rollbackVersionThroughSourceReview(
    projectId: string,
    fileId: string,
    input: RollbackParameterFileSourceReviewInput
  ): Promise<ParameterFileSourceReviewResult>;
}
