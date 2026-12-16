/**
 * Frontend semantic contracts for topology-aware parameter management.
 * Property identity is parameterSpecId + immutable parameterSpecVersionId.
 * Project identity is projectParameterBindingId. Paths are locators only.
 *
 * Value fields stay separate: exampleValue / schemaDefault / policyTarget / effectiveValue.
 * Never invent or alias recommendedValue.
 */

export type ParameterSourceKind = "dts" | "json" | "manual";

export type SpecLifecycle = "draft" | "active" | "deprecated";

export type DtsCell =
  | { kind: "integer"; raw: string; value: string }
  | { kind: "phandle"; label: string };

export type DtsValueSegment =
  | { kind: "string"; raw: string; value: string }
  | { kind: "path-reference"; target: string }
  | { kind: "incbin"; path: string; raw: string; offset?: string; length?: string }
  | { kind: "cells"; bits: 8 | 16 | 32 | 64; cells: DtsCell[] };

export type DtsValue =
  | { kind: "boolean"; present: true }
  | { kind: "empty" }
  | { kind: "strings"; values: string[]; items?: Array<{ value: string; raw: string }> }
  | { kind: "cells"; bits: 8 | 16 | 32 | 64; groups: DtsCell[][] }
  | { kind: "bytes"; values: number[] }
  | { kind: "mixed"; segments: DtsValueSegment[] };

export type ContractJsonValue =
  | null
  | boolean
  | number
  | string
  | ContractJsonValue[]
  | { [key: string]: ContractJsonValue };

export type ParameterBindingValue =
  | DtsValue
  | { kind: "json"; value: ContractJsonValue };

export type MappingDecision<T> =
  | { kind: "matched"; value: T; evidence: string[] }
  | { kind: "unmatched"; evidence: string[] }
  | { kind: "ambiguous"; candidates: T[]; evidence: string[] };

export type SpecQuery = {
  q?: string;
  sourceKind?: ParameterSourceKind;
  lifecycle?: SpecLifecycle;
  attributionSubjectId?: string;
  propertyKey?: string;
  view?: "effective" | "governance";
};

export type SpecAttributionModule = {
  id: string;
  name: string;
  kind: "business" | "driver-group" | "node-type" | "unclassified";
  /** Root→leaf display names for the attribution tree. */
  path?: string[];
};

export type ParameterSpecCutoverSummary = {
  runId: string;
  status: "preparing" | "ready";
  fromVersionId: string;
  toVersionId: string;
  fromVersion: number;
  toVersion: number;
  impact: {
    pending: number;
    ready: number;
    incompatible: number;
    skipped: number;
    total: number;
  };
};

export type ParameterSpecSummary = {
  id: string;
  /** Null for platform-global specs (readable/bindable; not org-admin mutable). */
  organizationId?: string | null;
  sourceKind: ParameterSourceKind;
  specificationKey: string;
  propertyKey: string | null;
  driverModule: string | null;
  lifecycle: SpecLifecycle;
  currentVersionId: string | null;
  currentVersion: number | null;
  /** Present on list + detail for library scan columns. */
  valueShape: unknown | null;
  compatiblePatterns: string[] | null;
  /** Distinct attribution units observed via project bindings; empty = not yet observed. */
  attributionModules: SpecAttributionModule[];
  /** Stable attribution subject for mature catalog identity (ADR-0013). */
  attributionSubjectId?: string | null;
  /** Organization-scoped binding count for governance impact display. */
  referenceCount?: number;
  /** Server-selected effective scope; absent on legacy/mock rows. */
  effectiveScope?: "organization" | "platform" | "governance";
  /** Definition hidden by a higher-precedence active row. */
  overrideOfSpecId?: string | null;
  /** Declared taxonomy placement, distinct from observed binding modules. */
  declaredPlacement?: {
    moduleId: string;
    moduleName: string;
    categoryId: string | null;
    categoryName: string | null;
    path?: string[];
  } | null;
  observationState?: "observed" | "not-yet-observed" | "unclassified";
};

export type ParameterSpecDetail = ParameterSpecSummary & {
  displayName: string | null;
  description: string | null;
  /** From pinned schema version — not a recommendation. */
  schemaDefault: unknown | null;
  /** Illustrative only — must not be treated as enforced default. */
  exampleValue: unknown | null;
  schemaNamespace: string | null;
  units: string | null;
  constraints: Record<string, unknown> | null;
  documentation: string | null;
  /** Organization/product policy target — may participate in compliance. */
  policyTarget: unknown | null;
  /** Present when an open version cutover run exists (ADR-0014). */
  cutover?: ParameterSpecCutoverSummary;
};

/**
 * Read-only canonical Definition revision used by the DTS workbench.
 * It deliberately keeps Catalog identity separate from the retired Spec model.
 */
export type CanonicalDtsDefinitionDetail = {
  definitionId: string;
  revisionId: string;
  revisionNumber: number;
  propertyKey: string;
  contentDigest: string;
  displayName: string;
  valueShape: unknown;
  constraints: unknown;
  documentation: string | null;
  unit: string | null;
  examples?: readonly unknown[];
  dtsExamples?: readonly string[];
  supportsDtsHotReload?: boolean;
  recommendedDefinition?: { id: string; propertyKey: string; displayName: string };
  catalogReleaseId: string;
};

export type PropertyKeyCutoverStartBlocker = {
  code: "triple-collision" | "open-version-cutover" | "open-property-key-cutover";
  message: string;
  details?: Record<string, unknown>;
};

export type PropertyKeySourceLocationStatus =
  | "would-rewrite"
  | "already-new-key"
  | "missing-from-source"
  | "no-occurrence"
  | "conflict";

export type PropertyKeyCutoverItemStatus =
  | "pending"
  | "ready"
  | "incompatible"
  | "skipped"
  | "applied";

export type StagedPropertyKeyRewrite = {
  kind: "file-candidate";
  id: string;
  status: string;
};

export type PropertyKeyCutoverPreviewLocation = {
  projectId: string;
  bindingId: string;
  fileName: string | null;
  nodePath: string | null;
  status: PropertyKeySourceLocationStatus;
};

export type PropertyKeyCutoverPreview = {
  parameterSpecId: string;
  fromKey: string;
  toKey: string;
  referenceCount: number;
  writesCatalog: false;
  writesSource: false;
  inlineRenameEligible: boolean;
  startBlockers: PropertyKeyCutoverStartBlocker[];
  locations: PropertyKeyCutoverPreviewLocation[];
};

export type PropertyKeyCutoverItem = {
  id: string;
  bindingId: string;
  projectId: string | null;
  status: PropertyKeyCutoverItemStatus;
  locationStatus: PropertyKeySourceLocationStatus | null;
  incompatibilityCode: string | null;
  fileName: string | null;
  fileId: string | null;
  configSetId: string | null;
  nodePath: string | null;
  stagedRewrite: StagedPropertyKeyRewrite | null;
};

export type PropertyKeyCutoverRun = {
  id: string;
  parameterSpecId: string;
  fromKey: string;
  toKey: string;
  status: "preparing" | "ready" | "finalized" | "cancelled" | "failed";
  referenceCount: number;
  writesCatalog: boolean;
  writesSource: false;
  stagedSource: boolean;
  startBlockers: PropertyKeyCutoverStartBlocker[];
  items: PropertyKeyCutoverItem[];
};

export type BindingSchemaState = "valid" | "invalid" | "unreviewed";
export type BindingPolicyState = "pass" | "fail" | "not_applicable";

/**
 * Project property binding — identity is never path-derived.
 * locator/instanceName are display/location aids only.
 */
export type ProjectParameterBinding = {
  id: string;
  /** Projected definition on an enabled node, without an effective DTS declaration. */
  usesDriverDefault?: boolean;
  driverDefaultShape?: string;
  parameterSpecId: string;
  parameterSpecVersionId: string;
  definitionId?: string;
  definitionRevisionId?: string;
  /** Canonical wire alias used by project-value reads. */
  effectiveRevisionId?: string;
  currentValueId?: string;
  sourceFileId?: string | null;
  sourceNodePath?: string | null;
  sourceOccurrenceId?: string | null;
  projectId?: string;
  propertyKey: string;
  driverModule: string | null;
  logicalNodeId: string | null;
  instanceName: string | null;
  locator: string | null;
  effectiveValue: ParameterBindingValue;
  rawValue: string;
  schemaState: BindingSchemaState;
  policyState: BindingPolicyState;
  /** Durable v1 business module (phase 2, §5.1 read path) — browse source of truth. */
  moduleId: string;
  /** Presentation copy from the exact parameter spec version pinned by this revision. */
  displayName?: string | null;
  currentDisplayName?: string | null;
  description?: string | null;
  documentation?: string | null;
};

/**
 * One per-binding change entry, sourced from binding revisions only.
 * Adjacent revision raw values are mapped into from→to; newest-first.
 */
export type BindingHistoryEntry = {
  id: string;
  actor?: string | null;
  changedAt: string;
  fromRawValue?: string | null;
  toRawValue?: string | null;
  bindingId?: string;
  definitionId?: string;
  definitionRevisionId?: string;
  effectiveRevisionId?: string;
  currentValueId?: string | null;
  oldCurrentValueId?: string | null;
  newCurrentValueId?: string | null;
  valueState?: "present" | "deleted";
  eventType?: string;
  sourceOccurrenceId?: string | null;
  sourceIdentity?: string | null;
  sourceRef?: string | null;
  sourceLocator?: string | Record<string, unknown> | null;
  displayLocator?: string | null;
  fileName?: string | null;
  configSetId?: string | null;
  catalogReleaseId?: string | null;
  reason?: string | null;
};

/**
 * One cross-project compare peer for a binding. Peers share the source binding's
 * `parameter_spec_id` + `module_id` within the same organization (design lock).
 */
export type BindingCompareEntry = {
  /** Canonical project binding instance identity. Optional for legacy mock fixtures. */
  bindingId?: string;
  definitionId?: string;
  definitionRevisionId?: string | null;
  projectId: string;
  projectName: string;
  rawValue: string;
  /** Stable source occurrence identity for distinguishing sibling instances. */
  sourceIdentity?: string | null;
  sourceOccurrenceId?: string | null;
  sourceRef?: string | null;
  sourceLocator?: string | Record<string, unknown> | null;
  displayLocator?: string | null;
  fileName?: string | null;
  configSetId?: string | null;
  locator?: string | null;
  currentValueId?: string | null;
  effectiveRevisionId?: string | null;
  valueState?: "present" | "deleted" | null;
  moduleName?: string | null;
  driverModule?: string | null;
};

export const EFFECTIVE_TOPOLOGY_VIEW = "effective" as const;
export type TopologyView = "source" | typeof EFFECTIVE_TOPOLOGY_VIEW;

export type SourceTopologyProperty = {
  id: string;
  propertyName: string;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  contentHash: string;
  sourceOrder: number;
  /** Present when the topology API selects property raw text (used for status enablement). */
  rawText?: string;
};

export type EffectiveTopologyEffect = {
  id: string;
  propertyName: string | null;
  effectKind: "set" | "override" | "delete";
  nodeOccurrenceId: string | null;
  propertyOccurrenceId: string | null;
  sourceOrder: number;
  directive?: { kind: "delete-property" | "delete-node"; targetNodeLocator: string; redeclared?: true };
  /** Exact persisted original value; absent when no original occurrence is proven. */
  rawText?: string;
  /** Rendered frozen semantic value, which may differ from an original macro invocation. */
  valueText?: string;
  value?: DtsValue;
  source?: {
    fileId: string;
    fileVersionId: string;
    sourceName: string;
    /** Node path as written in this source file, including overlay references. */
    nodePath?: string;
    /** Missing for legacy deletion effects that retained only their owning node. */
    startLine?: number;
    startColumn?: number;
    endLine?: number;
    endColumn?: number;
    sharedReference?: {
      referenceId: string; resourceId: string; versionId: string; version: number;
      memberId: string; digest: string; readOnly: true;
    };
  };
};

/** Serializable node enablement attached to topology DTOs (ADR-0003). */
export type TopologyNodeEnablement = {
  selfEnabled: boolean;
  override: "unstated" | "force-enabled" | "force-disabled" | "nonstandard";
  rawStatus: string | null;
  rawToken: string | null;
  reachable: boolean;
  blockingAncestorId: string | null;
  blockingAncestorLabel: string | null;
};

export type SourceTopologyNode = {
  id: string;
  fileVersionId: string;
  /** Present when the topology API joins revision members / project files. */
  fileName?: string;
  parentOccurrenceId: string | null;
  name: string;
  unitAddress?: string;
  labels: string[];
  refTarget?: string;
  isOverlayRoot: boolean;
  nodePath: string;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  contentHash: string;
  sourceOrder: number;
  properties: SourceTopologyProperty[];
  /** Derived when source property raw text for `status` is available. */
  enablement?: TopologyNodeEnablement;
};

export type EffectiveTopologyNode = {
  id: string;
  logicalNodeId: string;
  locator: string;
  name: string;
  unitAddress?: string;
  compatible?: string;
  parentLogicalNodeId: string | null;
  effects: EffectiveTopologyEffect[];
  /** Derived from effective `status`; absent means unstated/enabled. */
  enablement?: TopologyNodeEnablement;
};

export type RevisionDtsSource = {
  fileId: string;
  fileVersionId: string;
  sourceName: string;
  versionNumber: number;
};

export type TopologyTree =
  | {
      view: "source";
      revisionId: string;
      configSetId: string;
      projectId: string;
      status?: string;
      incompleteBase?: boolean;
      diagnostics?: TopologyDiagnostic[];
      nodes: SourceTopologyNode[];
    }
  | {
      view: "effective";
      scope?: "managed" | "full";
      primaryDtsSource?: RevisionDtsSource;
      revisionId: string;
      configSetId: string;
      projectId: string;
      status?: string;
      incompleteBase?: boolean;
      diagnostics?: TopologyDiagnostic[];
      nodes: EffectiveTopologyNode[];
    };

export type IdentityMappingTaskKind = "identity-ambiguity" | "singleton-cardinality";

export type IdentityMappingTaskStatus = "open" | "resolved" | "dismissed" | "new_identity";

export type IdentityMappingCandidate = {
  logicalNodeId: string;
  nodeLocator?: string;
  name?: string;
  unitAddress?: string;
};

/**
 * Structured evidence from identity_mapping_tasks.evidence JSON.
 * `risk` may be omitted — UI derives high risk when candidates are ambiguous.
 */
export type IdentityMappingEvidence = {
  previousLogicalNodeId?: string | null;
  previousNodeLocator?: string | null;
  evidence?: string[];
  candidates?: IdentityMappingCandidate[];
  risk?: string | null;
  selectedLogicalNodeId?: string | null;
  selectedNodeLocator?: string | null;
  selectedName?: string | null;
  selectedUnitAddress?: string | null;
  continuityReusable?: boolean;
};

export type IdentityMappingTask = {
  id: string;
  projectId: string;
  configRevisionId: string;
  previousLogicalNodeId: string | null;
  candidateLogicalNodeIds: string[];
  evidence?: IdentityMappingEvidence | Record<string, unknown> | null;
  taskKind?: IdentityMappingTaskKind;
  status: IdentityMappingTaskStatus;
  reason?: string | null;
  createdAt: string;
  resolvedAt?: string | null;
  historicalOnly?: boolean;
  needsCanonicalDecision?: boolean;
  successor?: string;
};

export type SpecReviewTaskStatus = "open" | "resolved" | "dismissed";

export type SpecReviewTaskQuery = {
  status?: SpecReviewTaskStatus;
  limit?: number;
  cursor?: string;
};

export type SpecReviewTaskCandidate = {
  id: string;
  label: string;
  propertyKey?: string | null;
  driverModule?: string | null;
};

export type SpecReviewTask = {
  id: string;
  status: SpecReviewTaskStatus;
  parameterSpecId?: string | null;
  propertyKey: string | null;
  driverModule: string | null;
  evidence: string[];
  candidates: SpecReviewTaskCandidate[];
  ambiguous: boolean;
  projectCount: number;
  createdAt: string;
  resolvedAt?: string | null;
  reason?: string | null;
  historicalOnly?: boolean;
  needsCanonicalDecision?: boolean;
  successor?: string;
};

export type SpecReviewTaskListResult = {
  items: SpecReviewTask[];
  nextCursor: string | null;
};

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

/** Listed config-set revision identity for topology list/select. Never a teaching fallback. */
export type ConfigRevisionSummary = {
  id: string;
  configSetId: string;
  revisionNumber: number;
  platformVersionId?: string | null;
  entryFile?: string;
  overlayOrder?: string[];
  status: ConfigRevisionStatus;
  createdAt: string;
};

export type ValidationRunStatus = "passed" | "failed" | "running";

export type ValidationRun = {
  id: string;
  status: ValidationRunStatus;
  stage: string;
  /**
   * When true, baseline release stays blocked until ConfirmDialog acknowledgement.
   * Present for warn-mode / soft toolchain passes; omitted or false for a hard dtc pass.
   */
  requiresConfirmation?: boolean;
  artifactHashes?: Record<string, unknown>;
  diagnostics?: TopologyDiagnostic[];
};

export type TopologyDiagnostic = {
  severity?: string;
  code?: string;
  message: string;
  path?: string;
  startLine?: number;
  startColumn?: number;
  guidance?: string;
};

/**
 * Prefer policyTarget, else schemaDefault. Never treat exampleValue as enforced.
 */
export type InitializationSuggestion = {
  suggestion: unknown | null;
  source: "policyTarget" | "schemaDefault" | null;
  exampleValue: unknown | null;
  exampleEnforced: false;
};

export function buildInitializationSuggestion(input: {
  policyTarget?: unknown;
  schemaDefault?: unknown;
  exampleValue?: unknown;
}): InitializationSuggestion {
  if (input.policyTarget != null) {
    return {
      suggestion: input.policyTarget,
      source: "policyTarget",
      exampleValue: input.exampleValue ?? null,
      exampleEnforced: false
    };
  }
  if (input.schemaDefault != null) {
    return {
      suggestion: input.schemaDefault,
      source: "schemaDefault",
      exampleValue: input.exampleValue ?? null,
      exampleEnforced: false
    };
  }
  return {
    suggestion: null,
    source: null,
    exampleValue: input.exampleValue ?? null,
    exampleEnforced: false
  };
}
