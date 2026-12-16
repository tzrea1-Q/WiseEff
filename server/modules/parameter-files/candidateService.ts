import { parameterOrganizationId, parameterInvocation, parameterScopeInvocation } from "../parameters/operatingScope";
import { createHash, randomUUID } from "node:crypto";

import { asAuditTx, writeAuditEventInTx, writeTrustedAuditEventInTx, type AuditTx } from "../audit/auditedWrite";
import type { AuditCorrelationContext } from "../audit/types";
import type { AuthContext } from "../auth/types";
import {
  createUserInvocation,
  trustedAccountableUser,
  trustedDomainAttribution,
  TrustedInvocationContextError,
  type TrustedInvocationContext
} from "../auth/trustedInvocation";
import type { ObjectStore } from "../logs/objectStore";
import { listRegisteredCompatibles } from "../parameter-modules/repository";
import { lockProjectModuleRecognition } from "../parameter-modules/recognitionLock";
import { buildIngestDriverSummary } from "../parameter-modules/ingestDriverSummary";
import { listOpenConflicts } from "../parameters/fileSyncConflictRepository";
import { canAdminParameters, canEditParameters, canViewParameters } from "../parameter-kernel/policy";
import type { Database, Queryable } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import { diffResolvedDts } from "./baselineDiff";
import {
  abandonParameterFileCandidate,
  getParameterFileCandidateById,
  getParameterFileCandidateByIdForUpdate,
  insertParameterFileCandidate,
  listParameterFileCandidates,
  markParameterFileCandidateActive,
  markParameterFileCandidateStale,
  updateParameterFileCandidateParseResult
} from "./candidateRepository";
import { buildDtsParsedIndex, buildJsonParsedIndex } from "./parseIndex";
import { offsetToLineColumn, resolveDtsConfigSetAsync } from "../dts";
import { prepareProjectLocalOverride } from "./projectLocalOverride";
import { getRevisionPrimaryDtsSource } from "../parameter-topology/repository";
import type { SourceRevisionCandidateContext } from "./types";
import { getCanonicalSourceWorkflow } from "./canonicalFileWorkflow";
import {
  assertLegacySourceMutationAllowed,
  assertProjectSourceWritable,
  getFileVersionById,
  getProjectParameterFileById,
  getProjectParameterFileByName,
  insertFileVersion,
  insertProjectParameterFile,
  setCurrentVersion
} from "./repository";
import { getConfigSetById, setFileConfigSetMembership } from "./configSetRepository";
import { detectFormat, extractCompatiblesFromDtsSource, MAX_FILE_BYTES, maybeIngestSemanticConfigRevision } from "./service";
import { ingestDtsFileVersion } from "./structuralIngest";
import { isDtsStructuralIngestEnabled } from "./structuralFlag";
import { DtsPreprocessingError } from "../dts/cppSources";
import { loadConfigSetSnapshot } from "./configSetSnapshot";
import { syncFileVersion } from "./syncService";
import type {
  CandidateBlocker,
  CandidateDiagnostic,
  CandidateImpact,
  CandidateStatus,
  ConfigSetRole,
  ParameterFileFormat,
  ProjectParameterFileCandidateDto,
  ProjectParameterFileDto,
  ProjectParameterFileVersionDto
} from "./types";

/** Legacy correlation-only context for candidate mutations outside #614 creation. */
export type CandidateServiceContext = AuditCorrelationContext;

/** Trusted provenance is intentionally accepted only by candidate creation. */
export type CandidateCreationContext = CandidateServiceContext & {
  invocation?: TrustedInvocationContext;
};

function normalizeCandidateCreationContext(
  auth: AuthContext,
  context: CandidateCreationContext,
  operation: string
): CandidateCreationContext {
  if (!context.invocation) return context;
  if (typeof context.requestId !== "string" || context.requestId.trim().length === 0) {
    throw new TrustedInvocationContextError("trusted candidate audit requires a non-empty requestId");
  }
  return {
    ...context,
    invocation: parameterScopeInvocation(auth, context.invocation, operation),
    requestId: context.requestId.trim()
  };
}

function rejectTrustedContextForUnmigratedCandidateMutation(
  context: CandidateServiceContext,
  operation: string
): CandidateServiceContext {
  if ((context as CandidateCreationContext).invocation) {
    throw new TrustedInvocationContextError(
      `${operation} does not accept trusted invocation until its user attribution and nested audits are migrated`
    );
  }
  return context;
}

export type CreateCandidateInput = {
  projectId: string;
  fileName: string;
  bytes: Buffer;
  fileId?: string;
  intent?: "source_revision";
  projectSourceEdit?: true;
  localOverride?: NonNullable<SourceRevisionCandidateContext["localOverride"]>["input"];
  expectedCurrentVersionId?: string;
  expectedConfigRevisionId?: string;
  clientMutationId?: string;
};

function requireCandidateAdmin(auth: AuthContext) {
  if (!canAdminParameters(auth)) {
    throw new ApiError("FORBIDDEN", "Forbidden.", { permission: "admin:access" });
  }
}

function requireCandidateViewer(auth: AuthContext) {
  if (!canViewParameters(auth) && !canAdminParameters(auth)) {
    throw new ApiError("FORBIDDEN", "Forbidden.", { permission: "parameter:view" });
  }
}

async function assertNoCanonicalWorkflowMutation(
  db: Queryable,
  candidate: ProjectParameterFileCandidateDto,
  organizationId: string,
  projectId: string
) {
  const linkedRequestId = candidate.impact?.canonicalSourceWorkflow?.requestId;
  const result = await db.query<{ id: string; status: string }>(
    `select id, status
       from project_parameter_value_change_requests
      where organization_id = $1
        and project_id = $2
        and status not in ('rejected', 'withdrawn')
        and (candidate_id = $3 or batch_upload_candidate_id = $3
          or ($4::text is not null and id = $4))
      order by (status <> 'pending')
      limit 1`,
    [organizationId, projectId, candidate.id, linkedRequestId ?? null]
  );
  if (result.rows.length > 0) {
    throw new ApiError("CONFLICT", "Candidate is linked to a canonical source review and cannot be mutated.", {
      reason: result.rows[0]!.status === "pending" ? "canonical-source-review-pending" : "canonical-source-review-linked",
      candidateId: candidate.id,
      requestId: result.rows[0]!.id,
      status: result.rows[0]!.status
    });
  }
}

function contentTypeForFormat(format: ParameterFileFormat) {
  return format === "json" ? "application/json" : "text/plain";
}

function buildParsedIndex(format: ParameterFileFormat, bytes: Buffer) {
  return format === "json" ? buildJsonParsedIndex(bytes) : buildDtsParsedIndex(bytes.toString("utf8"));
}

export function buildUnifiedTextDiff(before: string, after: string, beforeLabel: string, afterLabel: string): string {
  const leftLines = before.split("\n");
  const rightLines = after.split("\n");
  const max = Math.max(leftLines.length, rightLines.length);
  const out: string[] = [`--- ${beforeLabel}`, `+++ ${afterLabel}`];
  for (let i = 0; i < max; i += 1) {
    const a = leftLines[i];
    const b = rightLines[i];
    if (a === b) {
      if (a !== undefined) out.push(` ${a}`);
      continue;
    }
    if (a !== undefined) out.push(`-${a}`);
    if (b !== undefined) out.push(`+${b}`);
  }
  return out.join("\n");
}

function writeCandidateAudit(
  tx: AuditTx,
  auth: AuthContext,
  input: {
    projectId: string;
    candidate: ProjectParameterFileCandidateDto;
    action: "create" | "abandon" | "recompute" | "activate" | "stale";
    kind: string;
    metadata?: Record<string, unknown>;
  },
  context: CandidateServiceContext | CandidateCreationContext = {}
) {
  const invocation = (context as CandidateCreationContext).invocation;
  if (invocation) {
    if (typeof context.requestId !== "string" || context.requestId.trim().length === 0) {
      throw new TrustedInvocationContextError("trusted candidate audit requires a non-empty requestId");
    }
    return writeTrustedAuditEventInTx(tx, {
      invocation,
      ...(invocation.initiator === "system" ? { organizationId: parameterOrganizationId(auth) } : {}),
      app: "parameters",
      kind: input.kind,
      action: input.action,
      severity: "Medium",
      projectId: input.projectId,
      targetType: "project-parameter-file-candidate",
      targetId: input.candidate.id,
      metadata: {
        fileName: input.candidate.fileName,
        fileId: input.candidate.fileId ?? null,
        status: input.candidate.status,
        sizeBytes: input.candidate.sizeBytes ?? null,
        ...(input.metadata ?? {})
      },
      traceId: context.requestId.trim()
    });
  }
  // requestId fallback survives only until candidate contexts become mandatory (ADR-0027).
  return writeAuditEventInTx(tx, parameterInvocation(auth) ?? createUserInvocation(auth), { requestId: context.requestId ?? randomUUID() }, {
    app: "parameters",
    kind: input.kind,
    action: input.action,
    severity: "Medium",
    projectId: input.projectId,
    targetType: "project-parameter-file-candidate",
    targetId: input.candidate.id,
    metadata: {
      fileName: input.candidate.fileName,
      fileId: input.candidate.fileId ?? null,
      status: input.candidate.status,
      sizeBytes: input.candidate.sizeBytes ?? null,
      ...(input.metadata ?? {})
    }
  });
}

export async function computeCandidateImpact(input: {
  format: ParameterFileFormat;
  candidateSource: string;
  baseSource: string | null;
  baseLabel: string;
  candidateLabel: string;
  registeredCompatibles: string[];
  canonicalSourceWorkflow?: boolean;
  semanticCandidateSource?: string;
  semanticBaseSource?: string;
  openConflicts: Array<{
    id: string;
    parameterName?: string;
    parameterModule?: string;
    status: string;
    fileValue: string;
    uiDraftValue: string;
  }>;
}): Promise<{
  impact: CandidateImpact;
  diagnostics: CandidateDiagnostic[];
  blockers: CandidateBlocker[];
  status: Exclude<CandidateStatus, "uploading" | "parsing" | "abandoned">;
}> {
  const diagnostics: CandidateDiagnostic[] = [];
  const blockers: CandidateBlocker[] = [];

  let parsedIndexOk = true;
  try {
    if (input.format === "json") {
      buildJsonParsedIndex(input.candidateSource);
    } else {
      buildDtsParsedIndex(input.semanticCandidateSource ?? input.candidateSource);
    }
  } catch (error) {
    parsedIndexOk = false;
    diagnostics.push({
      severity: "error",
      code: "parse-failed",
      message: error instanceof Error ? error.message : "Failed to parse candidate content."
    });
  }

  if (!parsedIndexOk) {
    return {
      status: "failed",
      diagnostics,
      blockers,
      impact: { diagnostics, blockers }
    };
  }

  const textDiff = buildUnifiedTextDiff(
    input.baseSource ?? "",
    input.candidateSource,
    input.baseLabel,
    input.candidateLabel
  );

  let structuralDiff: CandidateImpact["structuralDiff"] = [];
  if (input.format === "dts") {
    try {
      structuralDiff = diffResolvedDts(input.semanticBaseSource ?? input.baseSource ?? "", input.semanticCandidateSource ?? input.candidateSource);
    } catch (error) {
      diagnostics.push({
        severity: "error",
        code: "structural-diff-failed",
        message: error instanceof Error ? error.message : "Failed to compute structural diff."
      });
      blockers.push({
        code: "structural-diff-failed",
        message: "Structural comparison could not be completed for this candidate."
      });
    }
  }

  const coverage =
    input.format === "dts"
      ? buildIngestDriverSummary({
          observedCompatibles: extractCompatiblesFromDtsSource(input.semanticCandidateSource ?? input.candidateSource),
          registeredCompatibles: new Set(input.registeredCompatibles)
        })
      : undefined;

  if (coverage && coverage.newUnregisteredCount > 0) {
    diagnostics.push({
      severity: "warning",
      code: "unregistered-compatibles",
      message: `${coverage.newUnregisteredCount} compatible string(s) are not registered.`
    });
  }

  const conflicts = input.openConflicts.map((conflict) => ({
    id: conflict.id,
    parameterName: conflict.parameterName,
    parameterModule: conflict.parameterModule,
    status: conflict.status,
    fileValue: conflict.fileValue,
    uiDraftValue: conflict.uiDraftValue
  }));

  for (const conflict of input.canonicalSourceWorkflow ? [] : conflicts) {
    blockers.push({
      code: "open-conflict",
      message: `Open file/UI conflict ${conflict.id}${conflict.parameterName ? ` (${conflict.parameterName})` : ""} must be resolved before activation.`
    });
  }

  const impact: CandidateImpact = {
    textDiff,
    structuralDiff,
    diagnostics,
    ...(coverage ? { coverage } : {}),
    conflicts,
    blockers
  };

  return {
    status: blockers.length > 0 ? "blocked" : "ready",
    diagnostics,
    blockers,
    impact
  };
}

export async function createCandidate(
  db: Database,
  objectStore: ObjectStore,
  auth: AuthContext,
  input: CreateCandidateInput,
  context: CandidateCreationContext = {}
): Promise<ProjectParameterFileCandidateDto> {
  return createCandidateInScope(db, objectStore, auth, input, context, false);
}

/** Caller holds the outer source transaction and owns its attempt object store. */
export async function createCandidateInTransaction(
  tx: Database,
  objectStore: ObjectStore,
  auth: AuthContext,
  input: CreateCandidateInput,
  context: CandidateCreationContext = {}
): Promise<ProjectParameterFileCandidateDto> {
  return createCandidateInScope(tx, objectStore, auth, input, context, true);
}

async function createCandidateInScope(
  db: Database,
  objectStore: ObjectStore,
  auth: AuthContext,
  input: CreateCandidateInput,
  context: CandidateCreationContext,
  callerOwnsTransaction: boolean
): Promise<ProjectParameterFileCandidateDto> {
  const trustedContext = normalizeCandidateCreationContext(auth, context, "parameter file candidate creation");
  if (input.projectSourceEdit && (input.intent !== "source_revision" || input.localOverride)) {
    throw new ApiError("VALIDATION_FAILED", "项目主 DTS 修改不能与单项覆盖或文件上传混用。");
  }
  if (!(input.intent === "source_revision" && (input.localOverride || input.projectSourceEdit))) requireCandidateAdmin(auth);

  const sourceRevision = input.intent === "source_revision";
  const mutationDigest = sourceRevision ? createHash("sha256").update(JSON.stringify({
    fileId: input.fileId, fileName: input.fileName, baseVersionId: input.expectedCurrentVersionId,
    baseConfigRevisionId: input.expectedConfigRevisionId,
    ...(input.projectSourceEdit ? { projectSourceEdit: true } : {}),
    content: createHash("sha256").update(input.bytes).digest("hex"), ...(input.localOverride ? { localOverride: input.localOverride } : {})
  })).digest("hex") : undefined;
  const replay = async (tx: Queryable) => {
    if (!sourceRevision) return null;
    const row = (await tx.query<{ id: string; client_mutation_digest: string }>(
      `select id,client_mutation_digest from public.project_parameter_file_candidates
       where organization_id=$1 and project_id=$2 and created_by_user_id=$3 and client_mutation_id=$4`,
      [parameterOrganizationId(auth), input.projectId, auth.user.id, input.clientMutationId])).rows[0];
    if (!row) return null;
    if (row.client_mutation_digest !== mutationDigest) throw new ApiError("CONFLICT", "Candidate mutation key was already used for different source content.");
    return getParameterFileCandidateById(tx, { organizationId: parameterOrganizationId(auth), projectId: input.projectId, candidateId: row.id });
  };
  if (sourceRevision) {
    if (!canEditParameters(auth, input.projectId)) throw new ApiError("FORBIDDEN", "Project edit permission is required.");
    if (!input.fileId || !input.expectedCurrentVersionId || !input.expectedConfigRevisionId
      || !input.clientMutationId?.trim() || input.clientMutationId.length > 160) {
      throw new ApiError("VALIDATION_FAILED", "Whole-source candidates require file/config base versions and a mutation key.");
    }
    try { new TextDecoder("utf-8", { fatal: true }).decode(input.bytes); }
    catch { throw new ApiError("VALIDATION_FAILED", "DTS source must be valid UTF-8."); }
    const previous = await replay(db);
    if (previous) return previous;
  }

  const fileName = input.fileName.trim();
  if (!fileName) {
    throw new ApiError("VALIDATION_FAILED", "Candidate fileName is required.");
  }
  const format = detectFormat(fileName);
  if (sourceRevision && format !== "dts") throw new ApiError("VALIDATION_FAILED", "Whole-source editing supports DTS files only.");
  const sizeBytes = input.bytes.byteLength;
  if (sizeBytes > MAX_FILE_BYTES) {
    throw new ApiError("VALIDATION_FAILED", "Project parameter file exceeds the 2MB limit.", {
      maxBytes: MAX_FILE_BYTES,
      sizeBytes
    });
  }

  // Strict JSON must be valid before any object or candidate is persisted.
  let validatedJsonIndex: ReturnType<typeof buildJsonParsedIndex> | undefined;
  if (format === "json") {
    try {
      validatedJsonIndex = buildJsonParsedIndex(input.bytes);
    } catch (error) {
      throw new ApiError("VALIDATION_FAILED", "Invalid strict JSON source.", {
        reason: error instanceof Error ? error.message : "JSON parsing failed."
      });
    }
  }

  let fileId = input.fileId;
  let baseVersionId: string | undefined;
  let baseStorageKey: string | undefined;
  let existingFileName = fileName;

  if (fileId) {
    const file = await getProjectParameterFileById(db, {
      organizationId: parameterOrganizationId(auth),
      fileId
    });
    if (!file || file.projectId !== input.projectId) {
      throw new ApiError("NOT_FOUND", "Project parameter file was not found.", { fileId });
    }
    await assertProjectSourceWritable(db, fileId);
    if (input.projectSourceEdit) {
      const primary = await getRevisionPrimaryDtsSource(db, input.expectedConfigRevisionId!);
      if (primary?.fileId !== fileId || primary.fileVersionId !== input.expectedCurrentVersionId ||
          (fileName !== primary.sourceName && fileName !== file.fileName)) {
        throw new ApiError("FORBIDDEN", "仅允许编辑当前项目修订的唯一主 DTS 文件。");
      }
    }
    existingFileName = file.fileName;
    if (!input.projectSourceEdit && fileName !== file.fileName) {
      throw new ApiError("VALIDATION_FAILED", "fileName must match the existing file when fileId is provided.", {
        fileId,
        fileName,
        existingFileName: file.fileName
      });
    }
    baseVersionId = file.currentVersionId;
    if (baseVersionId) {
      const baseVersion = await getFileVersionById(db, { versionId: baseVersionId });
      baseStorageKey = baseVersion?.storageKey;
    }
  } else {
    const existing = await getProjectParameterFileByName(db, {
      organizationId: parameterOrganizationId(auth),
      projectId: input.projectId,
      fileName
    });
    if (existing) {
      fileId = existing.id;
      existingFileName = existing.fileName;
      baseVersionId = existing.currentVersionId;
      if (baseVersionId) {
        const baseVersion = await getFileVersionById(db, { versionId: baseVersionId });
        baseStorageKey = baseVersion?.storageKey;
      }
    }
  }

  const candidateId = randomUUID();
  const source = input.bytes.toString("utf8");
  const verifyLocalOverride = async (tx: Database, configSetId: string) => {
    const prepared = await prepareProjectLocalOverride(tx, objectStore, auth, { ...input.localOverride!, projectId: input.projectId, configSetId }, undefined, true);
    if ((!prepared.binding && !prepared.nodeOperation && !prepared.driverDefault) || prepared.after !== source || prepared.fileId !== fileId
      || prepared.baseVersionId !== input.expectedCurrentVersionId || prepared.configRevisionId !== input.expectedConfigRevisionId) {
      throw new ApiError("FORBIDDEN", "仅允许服务器证明的单属性或单节点操作，不能夹带其他源码修改。", { reason: "local-override-patch-mismatch" });
    }
    return { input: input.localOverride!, ...prepared.binding, ...(prepared.nodeOperation ? { nodeOperation: true as const } : {}),
      ...(prepared.driverDefault ? { driverDefault: prepared.driverDefault } : {}), authorUserId: auth.user.id };
  };
  if (input.localOverride) {
    const file = (await db.query<{ config_set_id: string }>("select config_set_id from public.project_parameter_files where id=$1 and organization_id=$2 and project_id=$3", [fileId, parameterOrganizationId(auth), input.projectId])).rows[0];
    if (!file?.config_set_id) throw new ApiError("NOT_FOUND", "Project override target was not found.");
    await db.transaction(tx => verifyLocalOverride(tx, file.config_set_id));
  }
  const storageFileName = `candidate-${candidateId}.${format}`;
  const stored = await objectStore.put({
    organizationId: parameterOrganizationId(auth),
    fileName: storageFileName,
    contentType: contentTypeForFormat(format),
    bytes: input.bytes
  });

  const persist = async (tx: Database) => {
    let sourceRevisionContext: ProjectParameterFileCandidateDto["sourceRevisionContext"];
    if (sourceRevision) {
      await tx.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [
        `source-revision-candidate:${parameterOrganizationId(auth)}:${input.projectId}:${auth.user.id}:${input.clientMutationId}`
      ]);
      const previous = await replay(tx);
      if (previous) return previous;
      const current = (await tx.query<{ config_set_id: string; current_version_id: string }>(
        `select file.config_set_id,file.current_version_id from public.project_parameter_files file
         join public.dts_config_set config on config.id=file.config_set_id and config.organization_id=file.organization_id
           and config.project_id=file.project_id
         where file.id=$1 and file.organization_id=$2 and file.project_id=$3 for update of config,file`,
        [fileId, parameterOrganizationId(auth), input.projectId])).rows[0];
      const revision = current ? (await tx.query<{ id: string; preprocessing: unknown }>(
        `select id,preprocessing from public.dts_config_revisions where config_set_id=$1 and organization_id=$2 and project_id=$3
         and status in ('resolved','validated','compiled','pending_approval') order by revision_number desc limit 1`,
        [current.config_set_id, parameterOrganizationId(auth), input.projectId])).rows[0] : undefined;
      if (!current || current.current_version_id !== input.expectedCurrentVersionId || revision?.id !== input.expectedConfigRevisionId) {
        throw new ApiError("CONFLICT", "The file or configuration changed since editing started.", { reason: "source-revision-base-stale" });
      }
      baseVersionId = current.current_version_id;
      sourceRevisionContext = { kind: "source_revision", configSetId: current.config_set_id,
        baseVersionId, baseConfigRevisionId: input.expectedConfigRevisionId!, clientMutationId: input.clientMutationId!,
        ...(input.projectSourceEdit ? { projectSourceEdit: { authorUserId: auth.user.id } } : {}),
        ...(input.localOverride ? { localOverride: await verifyLocalOverride(tx, current.config_set_id) } : {}) };
    }
    const uploading = await insertParameterFileCandidate(tx, {
      id: candidateId,
      organizationId: parameterOrganizationId(auth),
      projectId: input.projectId,
      fileId,
      fileName: existingFileName,
      format,
      status: "uploading",
      baseVersionId,
      storageKey: stored.storageKey,
      checksum: stored.checksumSha256,
      sizeBytes: stored.fileSizeBytes,
      sourceRevisionContext,
      clientMutationId: sourceRevision ? input.clientMutationId : undefined,
      clientMutationDigest: mutationDigest,
      createdByUserId: trustedContext.invocation
        ? trustedAccountableUser(trustedContext.invocation)?.id
        : auth.user.id,
      attribution: trustedContext.invocation
        ? trustedDomainAttribution(trustedContext.invocation)
        : undefined
    });

    await updateParameterFileCandidateParseResult(tx, {
      candidateId: uploading.id,
      status: "parsing"
    });

    let parsedIndex = {};
    let editedSourceName: string | undefined;
    try {
      if (sourceRevisionContext) {
        const snapshot = await loadConfigSetSnapshot(tx, objectStore, sourceRevisionContext.configSetId);
        const name = (await tx.query<{ sourceName: string }>("select source_name as \"sourceName\" from public.dts_config_revision_members where config_revision_id=$1 and file_id=$2",
          [sourceRevisionContext.baseConfigRevisionId, fileId])).rows[0]?.sourceName;
        if (!name || !snapshot.entryFile) throw new ApiError("CONFLICT", "完整原始工程来源已变化，请重新打开源码编辑器。");
        editedSourceName = name;
        const files = new Map([...snapshot.toolchainFiles].map(([key, file]) => [key, { ...file, fileVersionId: key }]));
        const manifest = { entryFile: snapshot.entryFile, includeSearchPaths: snapshot.includeSearchPaths, overlayOrder: snapshot.overlayOrder,
          files, defines: snapshot.preprocessing?.defines, platformPackageMounts: snapshot.platformPackageMounts };
        files.set(name, { content: source, fileVersionId: candidateId });
        const after = await resolveDtsConfigSetAsync({ ...manifest, requireExactOrigins: true });
        const failure = after.diagnostics.find(row => row.severity === "error");
        if (failure) throw new DtsPreprocessingError(failure.code === "preprocess-busy" ? "preprocess-busy" : "preprocess-input", failure.message, failure.fileName, failure.offset);
        parsedIndex = Object.fromEntries([...after.effective.nodesByLocator.values()].flatMap(node => [...node.properties]
          .filter(([, property]) => !node.deleted && !property.deleted && property.sourceChain.at(-1)?.fileName === name)
          .map(([key, property]) => [node.nodeLocator === "/" ? key : `${node.nodeLocator.slice(1)}/${key}`, { value: property.normalizedValue }])));
      } else parsedIndex = validatedJsonIndex ?? buildParsedIndex(format, input.bytes);
    } catch (error) {
      if (error instanceof DtsPreprocessingError && error.code === "preprocess-busy") throw error;
      const parseDiagnostics: CandidateDiagnostic[] = [
        {
          severity: "error",
          code: "parse-failed",
          ...(error instanceof DtsPreprocessingError && error.hasSourceOffset && error.fileName === editedSourceName
            ? { line: offsetToLineColumn(source, error.offset).line } : {}),
          message: error instanceof Error ? error.message : "Failed to parse candidate content."
        }
      ];
      const failed = await updateParameterFileCandidateParseResult(tx, {
        candidateId: uploading.id,
        status: "failed",
        parsedIndex: {},
        diagnostics: parseDiagnostics,
        impact: { diagnostics: parseDiagnostics, blockers: [] },
        blockers: []
      });
      if (!failed) {
        throw new ApiError("INTERNAL_ERROR", "Failed to persist candidate parse failure.");
      }
      await writeCandidateAudit(
        asAuditTx(tx),
        auth,
        { projectId: input.projectId, candidate: failed, action: "create", kind: "parameter-file-candidate-create" },
        trustedContext
      );
      return failed;
    }

    const baseSource = baseStorageKey ? (await objectStore.get(baseStorageKey)).toString("utf8") : null;
    const registered = format === "dts" ? await listRegisteredCompatibles(tx, parameterOrganizationId(auth)) : [];
    const openConflicts =
      fileId != null
        ? (
            await listOpenConflicts(tx, {
              organizationId: parameterOrganizationId(auth),
              projectId: input.projectId
            })
          ).filter((conflict) => conflict.fileVersionId === baseVersionId)
        : [];

    // Whole-source candidates resolve only with their exact complete manifest:
    // a valid reference into an included member is unresolved in isolation.
    const computed = sourceRevision ? { status: "ready" as const, diagnostics: [], impact: {}, blockers: [] } : await computeCandidateImpact({
      canonicalSourceWorkflow: openConflicts.length > 0 && fileId != null
        && (await getCanonicalSourceWorkflow(tx, auth, { projectId: input.projectId, fileId })).canonical,
      format,
      candidateSource: source,
      baseSource,
      baseLabel: baseVersionId ? `active:${baseVersionId}` : "/dev/null",
      candidateLabel: `candidate:${uploading.id}`,
      registeredCompatibles: registered,
      openConflicts: openConflicts.map((conflict) => ({
        id: conflict.id,
        status: conflict.status,
        fileValue: conflict.fileValue,
        uiDraftValue: conflict.uiDraftValue
      }))
    });

    const updated = await updateParameterFileCandidateParseResult(tx, {
      candidateId: uploading.id,
      status: computed.status,
      parsedIndex,
      diagnostics: computed.diagnostics,
      impact: computed.impact,
      blockers: computed.blockers
    });
    if (!updated) {
      throw new ApiError("INTERNAL_ERROR", "Failed to persist candidate impact.");
    }

    await writeCandidateAudit(
      asAuditTx(tx),
      auth,
      { projectId: input.projectId, candidate: updated, action: "create", kind: "parameter-file-candidate-create" },
      trustedContext
    );
    return updated;
  };
  try { return await (callerOwnsTransaction ? persist(db) : db.transaction(persist)); }
  catch (error) {
    if (error instanceof DtsPreprocessingError && error.code === "preprocess-busy") {
      const ownedKey = objectStore.planKey?.({ organizationId: parameterOrganizationId(auth), fileName: storageFileName,
        contentType: contentTypeForFormat(format), bytes: input.bytes });
      if (!callerOwnsTransaction && ownedKey === stored.storageKey) await objectStore.delete?.(ownedKey).catch(() => undefined);
      throw new ApiError("CONFLICT", error.message, { reason: error.code });
    }
    throw error;
  }
}

function mayReadCandidate(auth: AuthContext, candidate: ProjectParameterFileCandidateDto) {
  const edit = candidate.sourceRevisionContext?.projectSourceEdit;
  return !edit || (edit.authorUserId === auth.user.id && canEditParameters(auth, candidate.projectId));
}

export async function getCandidate(
  db: Queryable,
  auth: AuthContext,
  input: { projectId: string; candidateId: string }
): Promise<ProjectParameterFileCandidateDto> {
  requireCandidateViewer(auth);
  const candidate = await getParameterFileCandidateById(db, {
    organizationId: parameterOrganizationId(auth),
    projectId: input.projectId,
    candidateId: input.candidateId
  });
  if (!candidate) {
    throw new ApiError("NOT_FOUND", "Candidate file version was not found.", {
      candidateId: input.candidateId
    });
  }
  if (!mayReadCandidate(auth, candidate)) throw new ApiError("FORBIDDEN", "仅修改人可读取项目源码候选。");
  return candidate;
}

export async function listCandidates(
  db: Queryable,
  auth: AuthContext,
  input: { projectId: string; fileId?: string; includeAbandoned?: boolean }
): Promise<ProjectParameterFileCandidateDto[]> {
  requireCandidateViewer(auth);
  const candidates = await listParameterFileCandidates(db, {
    organizationId: parameterOrganizationId(auth),
    projectId: input.projectId,
    fileId: input.fileId,
    includeAbandoned: input.includeAbandoned
  });
  return candidates.filter(candidate => mayReadCandidate(auth, candidate));
}

export async function getCandidateImpact(
  db: Queryable,
  auth: AuthContext,
  input: { projectId: string; candidateId: string }
): Promise<{ candidate: ProjectParameterFileCandidateDto; impact: CandidateImpact }> {
  const candidate = await getCandidate(db, auth, input);
  return { candidate, impact: candidate.impact ?? {} };
}

export async function getCandidateContent(
  db: Queryable,
  objectStore: ObjectStore,
  auth: AuthContext,
  input: { projectId: string; candidateId: string }
): Promise<{ candidate: ProjectParameterFileCandidateDto; bytes: Buffer; contentType: string }> {
  const candidate = await getCandidate(db, auth, input);
  if (!candidate.storageKey) {
    throw new ApiError("VALIDATION_FAILED", "Candidate has no stored content.", {
      candidateId: candidate.id,
      status: candidate.status
    });
  }
  const bytes = await objectStore.get(candidate.storageKey);
  return {
    candidate,
    bytes,
    contentType: contentTypeForFormat(candidate.format)
  };
}

export async function abandonCandidate(
  db: Database,
  auth: AuthContext,
  input: { projectId: string; candidateId: string },
  context: CandidateServiceContext = {}
): Promise<ProjectParameterFileCandidateDto> {
  const trustedContext = rejectTrustedContextForUnmigratedCandidateMutation(
    context,
    "parameter file candidate abandonment"
  );
  requireCandidateAdmin(auth);
  const existing = await getParameterFileCandidateById(db, {
    organizationId: parameterOrganizationId(auth),
    projectId: input.projectId,
    candidateId: input.candidateId
  });
  if (!existing) {
    throw new ApiError("NOT_FOUND", "Candidate file version was not found.", {
      candidateId: input.candidateId
    });
  }
  if (!mayReadCandidate(auth, existing)) throw new ApiError("FORBIDDEN", "不能放弃他人的项目源码候选。");
  await assertNoCanonicalWorkflowMutation(db, existing, parameterOrganizationId(auth), input.projectId);
  if (!["ready", "blocked", "failed", "stale"].includes(existing.status)) {
    throw new ApiError("VALIDATION_FAILED", "Only ready, blocked, failed, or stale candidates can be abandoned.", {
      candidateId: existing.id,
      status: existing.status
    });
  }

  return db.transaction(async (tx) => {
    const locked = await getParameterFileCandidateByIdForUpdate(tx, {
      organizationId: parameterOrganizationId(auth),
      projectId: input.projectId,
      candidateId: existing.id
    });
    if (!locked) throw new ApiError("NOT_FOUND", "Candidate file version was not found.", { candidateId: existing.id });
    await assertNoCanonicalWorkflowMutation(tx, locked, parameterOrganizationId(auth), input.projectId);
    const abandoned = await abandonParameterFileCandidate(tx, {
      candidateId: locked.id,
      abandonedByUserId: auth.user.id
    });
    if (!abandoned) {
      throw new ApiError("VALIDATION_FAILED", "Candidate could not be abandoned from its current status.", {
        candidateId: existing.id,
        status: existing.status
      });
    }
    await writeCandidateAudit(
      asAuditTx(tx),
      auth,
      {
        projectId: input.projectId,
        candidate: abandoned,
        action: "abandon",
        kind: "parameter-file-candidate-abandon"
      },
      trustedContext
    );
    return abandoned;
  });
}

export async function recomputeCandidateImpact(
  db: Database,
  objectStore: ObjectStore,
  auth: AuthContext,
  input: { projectId: string; candidateId: string },
  context: CandidateServiceContext = {}
): Promise<ProjectParameterFileCandidateDto> {
  const trustedContext = rejectTrustedContextForUnmigratedCandidateMutation(
    context,
    "parameter file candidate recompute"
  );
  requireCandidateAdmin(auth);
  const existing = await getParameterFileCandidateById(db, {
    organizationId: parameterOrganizationId(auth),
    projectId: input.projectId,
    candidateId: input.candidateId
  });
  if (!existing) {
    throw new ApiError("NOT_FOUND", "Candidate file version was not found.", {
      candidateId: input.candidateId
    });
  }
  if (existing.sourceRevisionContext) throw new ApiError("CONFLICT", "Create a new whole-source candidate to revalidate an editor revision.", { reason: "source-revision-workflow-required" });
  await assertNoCanonicalWorkflowMutation(db, existing, parameterOrganizationId(auth), input.projectId);
  if (!["ready", "blocked", "failed", "stale"].includes(existing.status)) {
    throw new ApiError("VALIDATION_FAILED", "Only ready, blocked, failed, or stale candidates can be recomputed.", {
      status: existing.status
    });
  }
  if (!existing.storageKey) {
    throw new ApiError("VALIDATION_FAILED", "Candidate has no stored content to recompute.");
  }

  let baseVersionId = existing.baseVersionId;
  let baseSource: string | null = null;

  if (existing.fileId) {
    const file = await getProjectParameterFileById(db, {
      organizationId: parameterOrganizationId(auth),
      fileId: existing.fileId
    });
    if (file?.currentVersionId) {
      baseVersionId = file.currentVersionId;
      const baseVersion = await getFileVersionById(db, { versionId: file.currentVersionId });
      if (baseVersion?.storageKey) {
        baseSource = (await objectStore.get(baseVersion.storageKey)).toString("utf8");
      }
    }
  } else if (existing.baseVersionId) {
    const baseVersion = await getFileVersionById(db, { versionId: existing.baseVersionId });
    if (baseVersion?.storageKey) {
      baseSource = (await objectStore.get(baseVersion.storageKey)).toString("utf8");
    }
  }

  const candidateSource = (await objectStore.get(existing.storageKey)).toString("utf8");
  const registered =
    existing.format === "dts" ? await listRegisteredCompatibles(db, parameterOrganizationId(auth)) : [];
  const openConflicts =
    existing.fileId != null
      ? (
          await listOpenConflicts(db, {
            organizationId: parameterOrganizationId(auth),
            projectId: input.projectId
          })
        ).filter((conflict) => conflict.fileVersionId === baseVersionId)
      : [];

  const computed = await computeCandidateImpact({
    canonicalSourceWorkflow: openConflicts.length > 0 && existing.fileId != null
      && (await getCanonicalSourceWorkflow(db, auth, { projectId: input.projectId, fileId: existing.fileId })).canonical,
    format: existing.format,
    candidateSource,
    baseSource,
    baseLabel: baseVersionId ? `active:${baseVersionId}` : "/dev/null",
    candidateLabel: `candidate:${existing.id}`,
    registeredCompatibles: registered,
    openConflicts: openConflicts.map((conflict) => ({
      id: conflict.id,
      status: conflict.status,
      fileValue: conflict.fileValue,
      uiDraftValue: conflict.uiDraftValue
    }))
  });

  return db.transaction(async (tx) => {
    const locked = await getParameterFileCandidateByIdForUpdate(tx, {
      organizationId: parameterOrganizationId(auth),
      projectId: input.projectId,
      candidateId: existing.id
    });
    if (!locked) throw new ApiError("NOT_FOUND", "Candidate file version was not found.", { candidateId: existing.id });
    await assertNoCanonicalWorkflowMutation(tx, locked, parameterOrganizationId(auth), input.projectId);
    const updated = await updateParameterFileCandidateParseResult(tx, {
      candidateId: existing.id,
      status: computed.status,
      diagnostics: computed.diagnostics,
      impact: computed.impact,
      blockers: computed.blockers,
      baseVersionId: baseVersionId ?? null
    });
    if (!updated) {
      throw new ApiError("INTERNAL_ERROR", "Failed to persist recomputed candidate impact.");
    }
    await writeCandidateAudit(
      asAuditTx(tx),
      auth,
      {
        projectId: input.projectId,
        candidate: updated,
        action: "recompute",
        kind: "parameter-file-candidate-recompute"
      },
      trustedContext
    );
    return updated;
  });
}

export type ActivateCandidateInput = {
  projectId: string;
  candidateId: string;
  /** Version identity the Admin reviewed; null/undefined for a new-file candidate with no base. */
  expectedCurrentVersionId?: string | null;
  configSetId?: string;
  role?: ConfigSetRole;
};

export type ActivateCandidateResult = {
  candidate: ProjectParameterFileCandidateDto;
  file: ProjectParameterFileDto;
  version: ProjectParameterFileVersionDto;
};

export async function activateCandidate(
  db: Database,
  objectStore: ObjectStore,
  auth: AuthContext,
  input: ActivateCandidateInput,
  context: CandidateServiceContext = {},
  producerRoot?: Database,
): Promise<ActivateCandidateResult> {
  const trustedContext = rejectTrustedContextForUnmigratedCandidateMutation(
    context,
    "parameter file candidate activation"
  );
  requireCandidateAdmin(auth);

  const existing = await getParameterFileCandidateById(db, {
    organizationId: parameterOrganizationId(auth),
    projectId: input.projectId,
    candidateId: input.candidateId
  });
  if (!existing) {
    throw new ApiError("NOT_FOUND", "Candidate file version was not found.", {
      candidateId: input.candidateId
    });
  }
  if (existing.sourceRevisionContext) throw new ApiError("CONFLICT", "Whole-source editor candidates require source review.", { reason: "source-revision-workflow-required" });
  if (existing.status !== "ready") {
    throw new ApiError("VALIDATION_FAILED", "Only ready candidates can be activated.", {
      candidateId: existing.id,
      status: existing.status
    });
  }
  if ((existing.blockers?.length ?? 0) > 0) {
    throw new ApiError("VALIDATION_FAILED", "Candidate has unresolved blockers and cannot be activated.", {
      candidateId: existing.id,
      blockers: existing.blockers
    });
  }
  if (!existing.storageKey || !existing.checksum || existing.sizeBytes == null) {
    throw new ApiError("VALIDATION_FAILED", "Candidate has no stored content to activate.", {
      candidateId: existing.id
    });
  }

  const isNewFile = !existing.fileId;
  if (isNewFile) {
    if (!input.configSetId || !input.role) {
      throw new ApiError(
        "VALIDATION_FAILED",
        "Activating a new file requires an explicit configSetId and member role.",
        { candidateId: existing.id }
      );
    }
  }

  const expectedCurrentVersionId =
    input.expectedCurrentVersionId === undefined ? null : input.expectedCurrentVersionId;

  try {
    return await runActivationTransaction();
  } catch (error) {
    if (!(error instanceof StaleBaseDetected)) {
      throw error;
    }
    // The activation transaction rolled back without touching anything; flip
    // the candidate to stale (and audit it) in its own committed transaction
    // so the state the 409 reports is the state the database keeps.
    const actualCurrentVersionId = error.actualCurrentVersionId;
    const stale = await db.transaction(async (tx) => {
      const marked = await markParameterFileCandidateStale(tx, { candidateId: input.candidateId });
      if (!marked) {
        throw new ApiError("CONFLICT", "Candidate base changed and could not be marked stale.", {
          reason: "stale-base",
          candidateId: input.candidateId,
          expectedCurrentVersionId,
          actualCurrentVersionId
        });
      }
      await writeCandidateAudit(
        asAuditTx(tx),
        auth,
        {
          projectId: input.projectId,
          candidate: marked,
          action: "stale",
          kind: "parameter-file-candidate-stale",
          metadata: {
            expectedCurrentVersionId,
            actualCurrentVersionId,
            preservedWorkingConfiguration: true
          }
        },
        trustedContext
      );
      return marked;
    });
    throw new ApiError(
      "CONFLICT",
      "Candidate base is stale; Working configuration was preserved. Recompute impact before activating.",
      {
        reason: "stale-base",
        candidate: stale,
        expectedCurrentVersionId,
        actualCurrentVersionId
      }
    );
  }

  function runActivationTransaction(): Promise<ActivateCandidateResult> {
    return db.transaction(async (tx) => {
    await lockProjectModuleRecognition(tx, parameterOrganizationId(auth));
    const locked = await getParameterFileCandidateById(tx, {
      organizationId: parameterOrganizationId(auth),
      projectId: input.projectId,
      candidateId: input.candidateId
    });
    if (!locked || locked.status !== "ready") {
      throw new ApiError("VALIDATION_FAILED", "Only ready candidates can be activated.", {
        candidateId: input.candidateId,
        status: locked?.status
      });
    }

    let file: ProjectParameterFileDto | null = null;
    if (locked.fileId) {
      file = await getProjectParameterFileById(tx, {
        organizationId: parameterOrganizationId(auth),
        fileId: locked.fileId
      });
      if (!file || file.projectId !== input.projectId) {
        throw new ApiError("NOT_FOUND", "Project parameter file was not found.", {
          fileId: locked.fileId
        });
      }
    } else {
      const raced = await getProjectParameterFileByName(tx, {
        organizationId: parameterOrganizationId(auth),
        projectId: input.projectId,
        fileName: locked.fileName
      });
      if (raced) {
        file = raced;
      }
    }

    await assertLegacySourceMutationAllowed(tx,file ? [file.id] : [],isNewFile ? input.configSetId : undefined);
    if (file) file = await getProjectParameterFileById(tx,{ organizationId: parameterOrganizationId(auth),fileId: file.id });
    const actualCurrentVersionId = file?.currentVersionId ?? null;
    const casMatches =
      (actualCurrentVersionId ?? null) === (expectedCurrentVersionId ?? null) &&
      (locked.baseVersionId ?? null) === (expectedCurrentVersionId ?? null);

    if (!casMatches) {
      // Do not mark stale here: this transaction is about to abort, which
      // would roll the status flip and its audit back while the 409 response
      // still claims the candidate went stale. Signal the caller instead.
      throw new StaleBaseDetected(actualCurrentVersionId);
    }

    if (isNewFile) {
      const configSet = await getConfigSetById(tx, {
        organizationId: parameterOrganizationId(auth),
        configSetId: input.configSetId!
      });
      if (!configSet || configSet.projectId !== input.projectId) {
        throw new ApiError("NOT_FOUND", "Config set not found.", { configSetId: input.configSetId });
      }
    }

    const source = (await objectStore.get(locked.storageKey!)).toString("utf8");

    if (!file) {
      file = await insertProjectParameterFile(tx, {
        id: randomUUID(),
        organizationId: parameterOrganizationId(auth),
        projectId: input.projectId,
        fileName: locked.fileName,
        format: locked.format
      });
    }

    const version = await insertFileVersion(tx, {
      id: randomUUID(),
      fileId: file.id,
      versionNumber: (file.currentVersionNumber ?? 0) + 1,
      storageKey: locked.storageKey!,
      checksum: locked.checksum!,
      sizeBytes: locked.sizeBytes!,
      parsedIndex: locked.parsedIndex ?? {},
      origin: "upload",
      createdByUserId: auth.user.id
    });

    await setCurrentVersion(tx, { fileId: file.id, versionId: version.id });

    if (isNewFile) {
      await setFileConfigSetMembership(tx, {
        fileId: file.id,
        configSetId: input.configSetId!,
        role: input.role!,
        sortOrder: 0
      });
    }

    if (locked.format === "dts" && isDtsStructuralIngestEnabled()) {
      await ingestDtsFileVersion(tx, version.id, source);
    }
    if (locked.format === "dts") {
      await syncFileVersion(asAuditTx(tx), auth, { fileId: file.id, versionId: version.id });
      await maybeIngestSemanticConfigRevision(tx, objectStore, auth, {
        fileId: file.id,
        frozenVersionId: version.id,
        frozenSource: source
      }, producerRoot);
    }

    const activated = await markParameterFileCandidateActive(tx, {
      candidateId: locked.id,
      activatedByUserId: auth.user.id,
      activatedVersionId: version.id,
      fileId: file.id,
      baseVersionId: expectedCurrentVersionId
    });
    if (!activated) {
      throw new ApiError("CONFLICT", "Candidate could not be activated from its current status.", {
        candidateId: locked.id
      });
    }

    await writeCandidateAudit(
      asAuditTx(tx),
      auth,
      {
        projectId: input.projectId,
        candidate: activated,
        action: "activate",
        kind: "parameter-file-candidate-activate",
        metadata: {
          activatedVersionId: version.id,
          previousVersionId: expectedCurrentVersionId,
          configSetId: input.configSetId ?? null,
          role: input.role ?? null
        }
      },
      trustedContext
    );

    return {
      candidate: activated,
      file: {
        ...file,
        currentVersionId: version.id,
        currentVersionNumber: version.versionNumber
      },
      version
    };
    });
  }
}

/**
 * Control-flow signal thrown inside the activation transaction when the CAS
 * check fails: the surrounding transaction must roll back untouched, and the
 * stale flip + audit then commit in their own transaction.
 */
class StaleBaseDetected {
  constructor(readonly actualCurrentVersionId: string | null) {}
}
