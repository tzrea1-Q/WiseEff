import type { ConfigSetRole } from "../parameter-files/types";
import type { DtsSourceEffect } from "../dts";

export type ConfigRevisionStatus =
  | "draft"
  | "resolving"
  | "needs_mapping"
  | "invalid"
  | "resolved"
  | "validated"
  | "validation_failed"
  | "compiled"
  | "pending_approval";

export type ConfigRevisionManifestState = "complete" | "needs_review";

export type ConfigRevisionMemberRole = ConfigSetRole | "base" | "overlay" | "include";

export type ConfigRevisionManifestMember = {
  fileId: string;
  fileVersionId: string;
  fileName: string;
  /** Frozen parser/export alias; a new ingest may establish it from its supplied fileName. */
  sourceName?: string;
  role: ConfigRevisionMemberRole;
  sortOrder: number;
  content: string;
  /** Explicit source kind for mixed canonical revisions; old DTS callers default to DTS. */
  format?: "dts" | "json";
};

/**
 * Complete config-set manifest required for semantic ingest.
 * Isolated DTS members without entry/overlays/includes must not call ingest.
 */
export type ConfigRevisionManifest = {
  projectLayers?: import("../dts/includeTarget").ProjectSourceLayers | null;
  platformVersionId?: string | null;
  preprocessing?: import("../dts/cppSources").DtsPreprocessingReceipt;
  defines?: Record<string, string>;
  declaredBuildInputs?: import("../contracts/dtoSchemas/dtsPreprocessing").DtsBuildInputs;
  organizationId: string;
  projectId: string;
  configSetId: string;
  entryFile: string;
  includeSearchPaths: string[];
  overlayOrder: string[];
  members: ConfigRevisionManifestMember[];
};

export type DtsConfigRevisionDto = {
  platformVersionId?: string | null;
  id: string;
  organizationId: string;
  projectId: string;
  configSetId: string;
  revisionNumber: number;
  status: ConfigRevisionStatus;
  entryFile?: string;
  includeSearchPaths?: string[];
  overlayOrder?: string[];
  preprocessing?: import("../dts/cppSources").DtsPreprocessingReceipt | null;
  declaredBuildInputs?: import("../contracts/dtoSchemas/dtsPreprocessing").DtsBuildInputs;
  manifestState?: ConfigRevisionManifestState;
  createdByUserId?: string;
  createdAt: string;
  resolvedAt?: string;
};

export type LineColumn = {
  line: number;
  column: number;
};

export type PersistedNodeOccurrence = {
  id: string;
  fileVersionId: string;
  parentOccurrenceId: string | null;
  name: string;
  unitAddress?: string;
  labels: string[];
  refTarget?: string;
  isOverlayRoot: boolean;
  nodePath: string;
  startOffset: number;
  endOffset: number;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  rawText: string;
  astJson: unknown;
  sourceOrder: number;
  contentHash: string;
};

export type PersistedPropertyOccurrence = {
  id: string;
  nodeOccurrenceId: string;
  fileVersionId: string;
  propertyName: string;
  startOffset: number;
  endOffset: number;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  rawText: string;
  astJson: unknown;
  sourceOrder: number;
  contentHash: string;
};

export type PersistedOccurrenceEffect = {
  id: string;
  logicalNodeRevisionId: string;
  propertyName: string | null;
  effectKind: DtsSourceEffect;
  nodeOccurrenceId: string | null;
  propertyOccurrenceId: string | null;
  sourceOrder: number;
  sourceDirective?: {
    kind: "delete-property" | "delete-node"; fileVersionId: string; targetNodeLocator: string; redeclared?: true;
    startOffset: number; endOffset: number; startLine: number; startColumn: number;
    endLine: number; endColumn: number; rawText: string;
  };
};

export type PersistedLogicalNodeRevision = {
  id: string;
  logicalNodeId: string;
  nodeLocator: string;
  name: string;
  unitAddress?: string;
  compatible?: string;
  driverSchemaVersionId?: string | null;
  parentLogicalNodeId: string | null;
};

export type PersistedValidationDiagnostic = {
  id: string;
  code: string;
  severity: "error" | "warning" | "info";
  stage: string;
  message: string;
  fileName: string;
  startLine?: number;
  startColumn?: number;
  guidance?: string;
};
