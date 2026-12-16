import type { ReloadValueShape } from "./valueShape";

export type { ReloadValueShape } from "./valueShape";

export type DtsReloadCandidateBlockReason =
  | "definition-does-not-support-reload"
  | "no-node-path"
  | "unsupported-value-shape"
  | "no-baseline-value";

export type DtsReloadSensitiveMatch = {
  riskTier: "high" | "critical";
  requiredCapability: string;
  ruleId: string;
  matchType: "path" | "compatible";
  pattern: string;
  requiresElevatedCapability: true;
  requiresConfirmation: boolean;
};

export type DtsReloadCandidate = {
  bindingId: string;
  projectId: string;
  propertyKey: string;
  displayName: string;
  module: string;
  /** Parameter-module id when assigned; enables registry nesting in the module navigator. */
  moduleId?: string | null;
  nodePath: string | null;
  compatible?: string | null;
  baselineValue: string | null;
  usesDriverDefault?: boolean;
  /** Spec documentation, then description — shown as 参数含义 in the edit sheet. */
  description: string | null;
  /** Raw catalog shape kind, kept for display. */
  valueShapeKind: string | null;
  /**
   * Server-resolved reload value shape (see backend `ReloadValueShape`). Drives authoring
   * validation, input placeholders, and example tokens on this surface; the raw catalog
   * kind must not be used for those, because only the server can resolve the shape.
   */
  resolvedValueShape: ReloadValueShape;
  unit: string | null;
  constraints: Record<string, unknown>;
  debuggable: boolean;
  blockReason?: DtsReloadCandidateBlockReason;
  sensitiveMatch?: DtsReloadSensitiveMatch | null;
  /** Most recent reload attempt for this binding, when known. */
  lastReload?: DtsReloadLastReload | null;
  protectedReferencePin?: {
    kind: "canonical-pin";
    bindingId: string;
    configRevisionId?: string | null;
    definitionId?: string;
    definitionRevisionId?: string;
    currentValueId?: string;
    catalogReleaseId?: string;
    sourcePinId?: string;
    sourceOccurrenceId?: string;
    sourceFormat?: "dts" | "json";
    sourceLocator?: unknown;
  };
  writebackSourcePin?: {
    kind: "source-writeback";
    sourceRef: string;
    configRevisionId?: string | null;
    sourcePinId?: string;
    sourceOccurrenceId?: string;
    format?: "dts" | "json";
    locator?: unknown;
  };
};

export type DtsReloadLastReload = {
  runId: string;
  debugValue: string;
  attemptedAt: string;
  outcome: DtsReloadRunStatus;
  purpose: DtsReloadRunPurpose;
};

/** Confirmation token required when any selected target matches a critical-tier sensitive rule. */
export const SENSITIVE_RELOAD_CONFIRMATION_TOKEN = "confirm-sensitive-reload";

/** Always required before device deploy. Runtime code must never inject this. */
export const DTS_RELOAD_CONFIRMATION_TOKEN = "confirm-dts-reload";

export type DtsReloadRunStatus =
  | "pending"
  | "blocked"
  | "validated"
  | "deploying"
  | "unverifiable"
  | "verified"
  | "contradicted"
  | "failed";

/** ordinary debug values vs compensating restore-baseline (not an undo). */
export type DtsReloadRunPurpose = "ordinary" | "restore-baseline";

export type DtsReloadIntegrityCheck = "sha256" | "md5" | "byte-length";

export type DtsReloadKernelSignalCaptureStatus = "obtained" | "not-obtained";

export type DtsReloadKernelSignal = {
  command: string;
  captureStatus: DtsReloadKernelSignalCaptureStatus;
  captureError: string | null;
  rawText: string | null;
  truncated: boolean;
  matchedByParameter: Array<{
    parameterName: string;
    bindingId: string;
    lines: string[];
  }>;
  /** Legacy stub; prefer rawText. */
  excerpt: string | null;
};

export type DtsReloadParameterVerificationOutcome =
  | "verified"
  | "contradicted"
  | "unbound"
  | "read-failed";

export type DtsReloadParameterVerification = {
  bindingId: string;
  propertyKey: string;
  outcome: DtsReloadParameterVerificationOutcome;
  debugNodeId: string | null;
  nodePath: string | null;
  expectedValue: string;
  readValue: string | null;
  reason: string | null;
};

export type DtsReloadBehaviouralVerification = {
  outcomes: DtsReloadParameterVerification[];
};

export type DtsReloadSnapshot = {
  libraryBaselines: Array<{
    bindingId: string;
    propertyKey: string;
    nodePath: string;
    baselineValue: string | null;
  }>;
  artifactDigest: {
    sha256: string;
    onDeviceDigest: string | null;
    integrityCheck: DtsReloadIntegrityCheck | null;
  } | null;
  kernelSignal: DtsReloadKernelSignal | null;
  behaviouralVerification: DtsReloadBehaviouralVerification | null;
};

export type DtsReloadRun = {
  id: string;
  projectId: string;
  configRevisionId: string | null;
  status: DtsReloadRunStatus;
  purpose: DtsReloadRunPurpose;
  /** Present on restore-baseline runs — residue source this compensating reload targets. */
  restoresSourceRunId?: string | null;
  failureCode: string | null;
  targets: Array<{
    bindingId: string;
    nodePath: string;
    propertyKey: string;
    baselineValue: string | null;
    debugValue: string;
    usesDriverDefault?: boolean;
    canonicalBindingId?: string | null;
    canonicalDefinitionId?: string | null;
    canonicalDefinitionRevisionId?: string | null;
    canonicalCurrentValueId?: string | null;
    canonicalCatalogReleaseId?: string | null;
    canonicalSourcePinId?: string | null;
    canonicalSourceOccurrenceId?: string | null;
    canonicalConfigRevisionId?: string | null;
    canonicalSourceRef?: string | null;
    canonicalSourceFormat?: "dts" | "json" | null;
    canonicalSourceLocator?: unknown;
  }>;
  steps: Array<{
    step: string;
    outcome: "passed" | "failed" | "skipped" | "pending" | "running";
    error?: string;
  }>;
  diagnostics: Array<{
    severity?: "warning" | "error";
    stage: string;
    code: string;
    message: string;
    nodePath?: string;
    propertyName?: string;
  }>;
  toolVersions: { dtc: string | null; fdtoverlay: string | null };
  overlaySource: string | null;
  overlaySourceSha256: string | null;
  artifact: { fileName: string; sha256: string; sizeBytes: number } | null;
  deviceId?: string | null;
  bridgeId?: string | null;
  bridgeMachineLabel?: string | null;
  targetRef?: string | null;
  protocol?: string | null;
  integrityCheck?: DtsReloadIntegrityCheck | null;
  reloadSnapshot?: DtsReloadSnapshot | null;
  /** True when overlay blobs are past retention; digests remain, download reports expired. */
  artifactRetentionExpired?: boolean;
  createdAt: string;
  completedAt: string | null;
};

export type DtsReloadRunListItem = {
  id: string;
  projectId: string;
  deviceId: string | null;
  status: DtsReloadRunStatus;
  purpose: DtsReloadRunPurpose;
  failureCode: string | null;
  targetCount: number;
  propertyKeys: string[];
  artifact: { fileName: string; sha256: string; sizeBytes: number } | null;
  integrityCheck: DtsReloadIntegrityCheck | null;
  createdAt: string;
  completedAt: string | null;
};

export type DtsReloadRunListResult = {
  items: DtsReloadRunListItem[];
  nextCursor: string | null;
};

/**
 * Platform bookkeeping that a device was last left carrying debug values.
 * Not confirmed from the device; invalidated by reboot / reflash / out-of-band changes.
 */
export type DtsReloadResidue = {
  targetRef?: string;
  protocol?: string;
  deviceId: string;
  projectId: string;
  sourceRunId: string;
  parameters: Array<{
    bindingId: string;
    propertyKey: string;
    nodePath: string;
    baselineValue: string | null;
    debugValue: string;
  }>;
  recordedAt: string;
};

export type ReloadConfigurationContract = {
  destinationDirectory: string;
  destinationFilename: string;
  triggerNodePath: string;
  triggerPayload: string;
  kernelLogCommand: string;
};

export type OrganisationReloadConfiguration = ReloadConfigurationContract & {
  scope: "organisation";
  source: "seeded-default" | "organisation";
  updatedAt: string | null;
  updatedByUserId: string | null;
};

export type ReloadConfigurationAdminView = {
  organisation: OrganisationReloadConfiguration;
};

export const dtsReloadBlockReasonLabels: Record<DtsReloadCandidateBlockReason, string> = {
  "definition-does-not-support-reload": "项目采用的参数定义未声明支持 DTS 热重载",
  "no-node-path": "缺少绝对节点路径，无法作为 target-path",
  "unsupported-value-shape": "当前仅支持 u32/u8/u16 cell 数组（含 /bits/ 8）、单字符串、字符串列表、GPIO 风格 phandle 数组、裸 phandle 列表、布尔、空属性、mixed 与 /delete-property/",
  "no-baseline-value": "缺少库基线值，无法对比调试值"
};

export const dtsReloadStatusLabels: Record<DtsReloadRunStatus, string> = {
  pending: "等待中",
  blocked: "已阻断",
  validated: "预检通过（未部署）",
  deploying: "正在部署",
  unverifiable: "不可验证的重载",
  verified: "行为已验证",
  contradicted: "行为矛盾",
  failed: "部署失败"
};

export const dtsReloadPurposeLabels: Record<DtsReloadRunPurpose, string> = {
  ordinary: "普通重载",
  "restore-baseline": "恢复基线"
};

export const dtsReloadVerificationOutcomeLabels: Record<
  DtsReloadParameterVerificationOutcome,
  string
> = {
  verified: "已验证",
  contradicted: "矛盾",
  unbound: "缺少调试节点绑定",
  "read-failed": "读取失败"
};

/** Closed allowlist of exact kernel log commands — shared with bridge/server via device-command-core. */
export {
  KERNEL_LOG_COMMAND_ALLOWLIST,
  KERNEL_LOG_COMMAND_ALLOWLIST_PREFIXES,
  isStreamingKernelLogCommand
} from "@wiseeff/device-command-core/kernelLogCommand";
