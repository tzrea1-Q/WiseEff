import { parameterOrganizationId, parameterScopeInvocation } from "../parameters/operatingScope";
import { createHash, randomUUID } from "node:crypto";
import type { Queryable } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import type { ObjectStore } from "../logs/objectStore";
import { MAX_PARAMETER_SOURCE_BYTES, deleteJsonSourceMember, parseJsonSource, patchJsonSource, proveJsonSourceMemberAbsent } from "./jsonSource";
import type { AuthContext } from "../auth/types";
import { assertTrustedMutationInvocation, TrustedInvocationContextError, trustedDomainAttribution, type TrustedInvocationContext } from "../auth/trustedInvocation";
import { canEditParameters, canMergeParameters } from "../parameter-kernel/policy";
import { asAuditTx, writeTrustedAuditEventInTx } from "../audit/auditedWrite";
import { assertTrustedRefusalAuditSink, type TrustedRefusalAuditSink } from "../audit/trustedRefusalSink";
import { assertTrustedSensitiveNodeWriteAllowed } from "../parameter-kernel/sensitiveNode";
import { parseDts, parseDtsValue, renderDtsValue, type DtsDocument, type DtsPropertyCst } from "../dts";
import { resolveDtsConfigSetAsync } from "../dts/configSetResolver";
import { ensureOverlayProperty } from "../parameter-topology/overlayWriteback";
import { canonicalizeLogicalNodeCompatible, resolveEnablementWriteLock, verifyEnablementWriteLock } from "../parameter-topology/writeLock";
import { getChangeRequestEnablementWriteLock } from "../parameter-drafts/repository";
import { ingestConfigRevisionInTransaction } from "../parameter-topology/ingestService";
import { loadDtsPlatformMounts } from "../parameter-topology/platformComposition";
import { assertProjectSourceWritable, insertFileVersion } from "./repository";
import type { ConfigRevisionMemberRole } from "../parameter-topology/types";
import { insertParameterFileCandidate } from "./candidateRepository";
import { buildDtsParsedIndex, buildJsonParsedIndex } from "./parseIndex";
import { serializeContract, type ContractJsonValue } from "../parameter-catalog-contract/index";
import { loadExactSourceRevisionForProof, lockExactSourceRevisionsForProof, rethrowSourceTransactionError } from "./sourceVersion";
import { loadCanonicalBindingPins } from "../parameter-bindings/drafts/repository";
import { asValueClient, listObservedProperties, rawTextToPayload } from "../parameter-bindings/catalogProjectValueSync";
import { casNodeEnablementSourceTip, deriveHistoryEventId, deriveProjectValueId, insertBindingHistoryEvent, insertProjectValue, loadBindingById, loadProjectValueById } from "../parameter-bindings/values/repositories";
import type { ProjectValueKind } from "../parameter-bindings/values";
import { requireApprovedParameterInvocation } from "../agent/approvedParameterInvocation";
import { discoverCurrentSourceRevisionPins, discoverDeletedSourceRevisionPins, loadDeletedSourceAnchors, loadSourceBindingCohort, loadSourceBindingCohortReadOnly, loadOwnedProjectValueSourcePin, isCurrentGovernedSourceValue,
  type CanonicalValueSourcePin, type CanonicalSourceBindingPin } from "../parameter-bindings/values";
import type { ConfigSetRole } from "./types";
import { filterPreviouslySuspendedSourceBindings } from "./sourceManagedScope";
import { canonicalDraftMembers, projectParameterOverlay, renderProjectParameterOverlay } from "./canonicalProjectOverlay";
export type { CanonicalSourceBindingPin } from "../parameter-bindings/values";

export type CanonicalSourceManifest = CanonicalValueSourcePin & {
  platformVersionId?: string;
  preprocessing?: import("../dts/cppSources").DtsPreprocessingReceipt;
  declaredBuildInputs?: import("../contracts/dtoSchemas/dtsPreprocessing").DtsBuildInputs;
  members: Array<{
    memberId: string; fileId: string; fileVersionId: string; sourceName: string;
    format: "dts" | "json"; role: string; sortOrder: number; checksum: string; sizeBytes: number;
    sharedReference?: import("./types").ConfigSetMemberFileDto["sharedReference"];
  }>;
};

export type CanonicalSourceCurrentMember = {
  id: string;
  current_version_id: string | null;
  config_set_role: string | null;
  config_set_sort_order: number;
  format: string;
};

/** Map only the DTS revision include role to its persisted config-set role. */
export function canonicalSourceConfigSetRole(role: string): ConfigSetRole {
  if (role === "include") return "misc";
  if (role === "base" || role === "overlay" || role === "charging" || role === "thermal" || role === "misc") {
    return role;
  }
  throw new ApiError("CONFLICT", "Canonical source member has an unsupported role.", { role });
}

export function canonicalSourceMemberMatchesCurrentFile(
  member: Pick<CanonicalSourceManifest["members"][number], "fileId" | "fileVersionId" | "role" | "sortOrder" | "format">,
  current: CanonicalSourceCurrentMember,
): boolean {
  return member.fileId === current.id
    && member.fileVersionId === current.current_version_id
    && canonicalSourceConfigSetRole(member.role) === current.config_set_role
    && member.sortOrder === current.config_set_sort_order
    && member.format === current.format;
}

/** Fence the whole current cohort before any Binding lock or authoritative source read. */
export async function lockCanonicalSourceCohort(db: Queryable, source: CanonicalValueSourcePin) {
  const scope = { organizationId: source.organizationId,projectId: source.projectId,configSetId: source.configSetId };
  const before = await discoverCurrentSourceRevisionPins(db,scope);
  const deleted = await discoverDeletedSourceRevisionPins(db,scope);
  await lockExactSourceRevisionsForProof(db,[source,...before,...deleted]);
  if (JSON.stringify(await discoverCurrentSourceRevisionPins(db,scope)) !== JSON.stringify(before)
    || JSON.stringify(await discoverDeletedSourceRevisionPins(db,scope)) !== JSON.stringify(deleted)) {
    throw new ApiError("CONFLICT", "Source cohort changed during lock acquisition.", { reason: "source-proof-busy" });
  }
  const included = await filterPreviouslySuspendedSourceBindings(db, { ...scope, baseConfigRevisionId: source.configRevisionId },
    await loadSourceBindingCohortReadOnly(db, scope));
  const pins = await Promise.all(included.map(entry => loadOwnedProjectValueSourcePin(db, {
    ...scope, bindingId: entry.bindingId, projectValueId: entry.oldValueId,
  })));
  if (pins.some(pin => !pin)) throw new ApiError("CONFLICT", "Source cohort contains an unpinned Binding.");
  if (new Set(pins.map((pin) => pin!.configRevisionId)).size > 1) {
    throw new ApiError("CONFLICT", "Source cohort spans different historical revisions.", { reason: "mixed-source-revisions" });
  }
  if (pins.some((pin) => pin!.configRevisionId !== source.configRevisionId)) {
    throw new ApiError("CONFLICT", "Source request base value is stale.", { reason: "stale-base-value" });
  }
}

export type CanonicalSourceSecurityContext = {
  invocation: TrustedInvocationContext;
  requestId: string;
  refusalSink: TrustedRefusalAuditSink;
};

/** Validate the private invocation/refusal seam before any canonical-source read or write. */
export async function requireCanonicalUserInvocation(
  auth: AuthContext,
  context: CanonicalSourceSecurityContext,
  input: { projectId: string; operation: string; targetType: string; targetId: string }
): Promise<TrustedInvocationContext> {
  if (!context.requestId.trim()) {
    throw new TrustedInvocationContextError(`${input.operation} requires a non-empty requestId`);
  }
  assertTrustedRefusalAuditSink(context.refusalSink);
  const invocation = assertTrustedMutationInvocation(
    parameterScopeInvocation(auth, context.invocation, input.operation),
    input.operation,
  );
  if (invocation.initiator === "user") return invocation;
  await context.refusalSink.write({
    invocation,
    ...(invocation.initiator === "system" ? { organizationId: parameterOrganizationId(auth) } : {}),
    projectId: input.projectId,
    app: "parameter-management",
    kind: "parameter-source-user-required",
    action: "deny",
    severity: "High",
    targetType: input.targetType,
    targetId: input.targetId,
    metadata: {
      code: "parameter-source-user-required",
      operation: input.operation,
      initiator: invocation.initiator,
      requireHuman: true
    },
    traceId: context.requestId.trim()
  });
  throw new ApiError("FORBIDDEN", "Canonical source changes require a user-initiated invocation.", {
    code: "parameter-source-user-required",
    initiator: invocation.initiator,
    requireHuman: true
  });
}

/** Durable audit for user permission refusals, including guards reached in a transaction. */
export async function recordCanonicalPermissionRefusal(
  context: CanonicalSourceSecurityContext,
  input: { projectId: string; operation: string; targetType: string; targetId: string; details?: Record<string, unknown> }
) {
  assertTrustedRefusalAuditSink(context.refusalSink);
  await context.refusalSink.write({
    invocation: context.invocation,
    projectId: input.projectId,
    app: "parameter-management",
    kind: "parameter-source-permission-denied",
    action: "deny",
    severity: "High",
    targetType: input.targetType,
    targetId: input.targetId,
    metadata: {
      code: "parameter-source-permission-denied",
      operation: input.operation,
      ...input.details
    },
    traceId: context.requestId.trim()
  });
}

/** The caller holds config-set/member locks before locking this complete cohort. */
export async function loadCanonicalSourceCohort(db: Queryable, input: {
  organizationId: string; projectId: string; configSetId: string; baseConfigRevisionId?: string;
}) {
  const rows = await loadSourceBindingCohort(db,input);
  if (rows.some((row) => !row.sourcePinId || !row.locator || !row.valueDigest)) throw new ApiError("CONFLICT", "Source cohort contains an unpinned Binding.");
  return input.baseConfigRevisionId ? filterPreviouslySuspendedSourceBindings(db,
    { ...input, baseConfigRevisionId: input.baseConfigRevisionId }, rows) : rows;
}

/** Owner-side read: IDs select immutable provenance, never source_ref or current file tips. */
export async function loadCanonicalSourceSnapshot(
  db: Queryable,
  objectStore: ObjectStore,
  input: { organizationId: string; projectId: string; bindingId: string; projectValueId: string },
) {
  const pin = await loadOwnedProjectValueSourcePin(db,input);
  if (!pin) throw new ApiError("CONFLICT", "Project value is missing an exact owned source pin.");
  const source = await loadExactSourceRevisionForProof(db, objectStore, pin);
  const files: Array<{ name: string; format: "dts" | "json"; versionNumber: number; content: string }> = [];
  const declared = source.revision.declaredBuildInputs;
  const manifest: CanonicalSourceManifest = { ...pin, ...(source.revision.preprocessing ? { preprocessing: source.revision.preprocessing } : {}),
    ...(source.revision.platformVersionId ? { platformVersionId: source.revision.platformVersionId } : {}),
    ...(Object.keys(declared.defines).length || JSON.stringify(declared.includeSearchPaths) !== JSON.stringify(source.revision.includeSearchPaths) ? { declaredBuildInputs: declared } : {}), members: [] };
  for (const member of source.members) {
    if (member.format === "json") parseJsonSource(member.bytes);
    files.push({ name: member.sourceName, format: member.format, versionNumber: member.versionNumber, content: member.content });
    const { id, fileId, fileVersionId, sourceName, format, role, sortOrder, checksum, sizeBytes } = member;
    manifest.members.push({ memberId: id, fileId, fileVersionId, sourceName, format, role, sortOrder, checksum, sizeBytes,
      ...(member.sharedReference ? { sharedReference: member.sharedReference } : {}) });
  }
  return { manifest, files };
}

function dtsProperties(document: DtsDocument): DtsPropertyCst[] {
  const properties: DtsPropertyCst[] = [];
  const visit = (nodes: DtsDocument["topLevel"]) => {
    for (const node of nodes) for (const child of node.children) {
      if (child.kind === "property") properties.push(child);
      else if (child.kind === "node") visit([child]);
    }
  };
  visit(document.topLevel);
  return properties;
}

function dtsNonTargetShape(document: DtsDocument, targetIndex: number): string {
  let index = 0;
  return JSON.stringify({ directives: document.directives, nodes: document.topLevel }, (key, value) => {
    if (key === "span") return undefined;
    if (value?.kind === "property" && index++ === targetIndex) {
      return { ...value, rawText: null, normalizedValue: null, value: null, valueType: null };
    }
    return value;
  });
}

/** Prepare-time proof for terminal deleted anchors; ingest repeats the exact effect check. */
async function assertPreparedDeletedAnchorsRemainAbsent(
  db: Queryable,
  input: { manifest: CanonicalSourceManifest; files: Array<{ content: string }>; candidateFileId: string; candidateAfter: string },
) {
  const deleted = await loadDeletedSourceAnchors(db,input.manifest);
  const members = input.manifest.members;
  const resolved = deleted.some((anchor) => anchor.format === "dts") ? await resolveDtsConfigSetAsync({
    platformPackageMounts: await loadDtsPlatformMounts(db, input.manifest.organizationId, input.manifest.platformVersionId, input.manifest.configRevisionId),
    defines: input.manifest.preprocessing?.defines,
    entryFile: input.manifest.entryFile!, includeSearchPaths: input.manifest.includeSearchPaths,
    overlayOrder: input.manifest.overlayOrder, requireExactOrigins: true,
    files: new Map(members.flatMap((member, index) => member.format === "dts" ? [[member.sourceName, {
      fileVersionId: member.fileVersionId,
      content: member.fileId === input.candidateFileId ? input.candidateAfter : input.files[index]!.content,
    }] as const] : [])),
  }) : null;
  if (resolved?.diagnostics.some((diagnostic) => diagnostic.severity === "error")) {
    throw new ApiError("CONFLICT", "Deleted DTS anchors require an exactly resolved source manifest.");
  }
  for (const anchor of deleted) {
    const member = members.find((entry) => entry.fileId === anchor.fileId);
    if (!member) throw new ApiError("CONFLICT", "Deleted source anchor is outside the prepared member set.");
    const index = members.indexOf(member);
    const content = anchor.fileId === input.candidateFileId ? input.candidateAfter : input.files[index]!.content;
    if (anchor.format === "json") {
      if (anchor.locator.kind !== "json-delete" || typeof anchor.locator.pointer !== "string" || typeof anchor.locator.rootPointer !== "string") {
        throw new ApiError("CONFLICT", "Deleted JSON anchor has no exact absence proof.");
      }
      proveJsonSourceMemberAbsent(content,anchor.locator.pointer,anchor.locator.rootPointer);
      continue;
    }
    if (anchor.locator.kind === "dts-source-absence" && typeof anchor.locator.propertyName === "string" && anchor.nodeLocator) {
      const node = resolved?.effective.nodesByLocator.get(anchor.nodeLocator);
      const property = node?.properties.get(anchor.locator.propertyName);
      if (node && !node.deleted && property && !property.deleted && property.sourceChain.at(-1)?.fileName === member.sourceName) {
        throw new ApiError("CONFLICT", "Source revision would resurrect a terminal deleted source occurrence.");
      }
      continue;
    }
    if (anchor.locator.kind !== "dts-delete" || typeof anchor.locator.propertyName !== "string" || !anchor.nodeLocator) {
      throw new ApiError("CONFLICT", "Deleted DTS anchor has no exact absence proof.");
    }
    const node = resolved?.effective.nodesByLocator.get(anchor.nodeLocator);
    const property = node?.properties.get(anchor.locator.propertyName);
    const last = property?.sourceChain.at(-1);
    if (!node || node.deleted || !property?.deleted || last?.effect !== "delete" || last.fileName !== member.sourceName) {
      throw new ApiError("CONFLICT", "Deleted DTS anchor is not retained at its exact node and source file.");
    }
  }
}

export async function loadPinnedDtsProperty(db: Queryable, manifest: CanonicalSourceManifest) {
  const property = await db.query<{ start_offset: number; end_offset: number; raw_text: string; property_name: string; node_locator: string; logical_node_locator: string; compatible: string | null }>(
    `select property.start_offset,property.end_offset,property.raw_text,property.property_name,coalesce(nullif(node.ref_target,''),node.node_path) as node_locator,
       logical.node_locator as logical_node_locator,logical.compatible
     from dts_property_occurrences property join dts_node_occurrences node on node.id=property.node_occurrence_id
     join dts_occurrence_effects effect on effect.property_occurrence_id=property.id
       and effect.node_occurrence_id=node.id and effect.config_revision_id=property.config_revision_id
     join dts_logical_node_revisions logical on logical.id=effect.logical_node_revision_id
       and logical.config_revision_id=property.config_revision_id and logical.logical_node_id=$5
     where property.id=$1 and property.config_revision_id=$2 and property.file_version_id=$3
       and node.id=$4 and node.config_revision_id=property.config_revision_id and node.file_version_id=property.file_version_id
       and property.property_name=$6 and effect.property_name=property.property_name and effect.effect_kind in ('set','override')
       and not exists (select 1 from dts_occurrence_effects later where later.config_revision_id=effect.config_revision_id
         and later.logical_node_revision_id=effect.logical_node_revision_id and later.property_name=effect.property_name
         and later.source_order>effect.source_order)`,
    [manifest.locator.propertyOccurrenceId, manifest.configRevisionId, manifest.fileVersionId, manifest.locator.nodeOccurrenceId, manifest.logicalNodeId, manifest.locator.propertyName],
  );
  if (property.rows.length !== 1) throw new ApiError("CONFLICT", "DTS property pin is missing.");
  return property.rows[0]!;
}

/** Exact DTS pin guard shared by prepare, approval and direct owner callers. */
export async function assertPinnedCanonicalSensitiveNodeWriteAllowed(
  db: Queryable,
  auth: AuthContext,
  manifest: CanonicalSourceManifest,
  context: CanonicalSourceSecurityContext,
  authorization?: "review",
) {
  if (manifest.format !== "dts") return;
  const row = await loadPinnedDtsProperty(db, manifest);
  for (const nodePath of new Set([row.node_locator, row.logical_node_locator])) {
    try {
      await assertTrustedSensitiveNodeWriteAllowed(db, auth, {
        organizationId: manifest.organizationId, projectId: manifest.projectId, nodePath,
        sourcePath: { kind: "node-locator", value: nodePath },
        compatible: canonicalizeLogicalNodeCompatible(row.compatible), compatibleIsAuthoritative: true,
        authorization, invocation: context.invocation, requestId: context.requestId, refusalSink: context.refusalSink
      });
    } catch (error) {
      if (error instanceof ApiError && error.code === "FORBIDDEN" && context.invocation.initiator === "user") {
        await recordCanonicalPermissionRefusal(context, {
          projectId: manifest.projectId, operation: "parameter-sensitive-node-write",
          targetType: "sensitive-node", targetId: manifest.sourcePinId, details: { ...error.details, nodePath }
        });
      }
      throw error;
    }
  }
  return row;
}

/** Return the exact target token after proving every non-target DTS semantic is unchanged. */
export async function readPinnedDtsSourceChange(
  db: Queryable,
  manifest: CanonicalSourceManifest,
  beforeText: string,
  afterText: string,
) {
  await assertDtsStructuredOrigin(db, manifest.configRevisionId);
  const row = await loadPinnedDtsProperty(db, manifest);
  const before = parseDts(beforeText);
  const properties = dtsProperties(before);
  const targetIndex = properties.findIndex((entry) => entry.name === row.property_name && entry.span.start === row.start_offset && entry.span.end === row.end_offset);
  if (targetIndex < 0 || properties[targetIndex]!.rawText !== row.raw_text) throw new ApiError("CONFLICT", "DTS property span is stale.");
  const after = parseDts(afterText);
  const target = dtsProperties(after)[targetIndex];
  if (!target || dtsNonTargetShape(before, targetIndex) !== dtsNonTargetShape(after, targetIndex)) {
    throw new ApiError("CONFLICT", "DTS patch changed non-target semantics.");
  }
  return { rawText: target.rawText, value: parseDtsValue(target.name, target.rawText).value };
}

/** Rebuild a multi-property candidate from exact pinned spans before exposing its targets. */
export async function readPinnedDtsSourceBatchChanges(
  db: Queryable,
  manifests: readonly CanonicalSourceManifest[],
  beforeText: string,
  afterText: string,
) {
  for (const revisionId of new Set(manifests.map(manifest => manifest.configRevisionId))) await assertDtsStructuredOrigin(db, revisionId);
  const propertyPaths = (document: DtsDocument) => {
    const properties: Array<{ property: DtsPropertyCst; path: number[] }> = [];
    const visit = (node: DtsDocument["topLevel"][number], path: number[]) => {
      node.children.forEach((child, index) => {
        if (child.kind === "property") properties.push({ property: child, path: [...path, index] });
        else if (child.kind === "node") visit(child, [...path, index]);
      });
    };
    document.topLevel.forEach((node, index) => visit(node, [index]));
    return properties;
  };
  const statementAt = (document: DtsDocument, path: readonly number[]) => {
    let statement: DtsDocument["topLevel"][number] | DtsDocument["topLevel"][number]["children"][number] | undefined = document.topLevel[path[0]!];
    for (const index of path.slice(1)) {
      if (statement?.kind !== "node") return undefined;
      statement = statement.children[index];
    }
    return statement;
  };
  const beforeProperties = propertyPaths(parseDts(beforeText));
  const after = parseDts(afterText);
  const propertyIndex = new Map(beforeProperties.map(({ property }, index) =>
    [`${property.name}:${property.span.start}:${property.span.end}`, index] as const));
  const targets: Array<{
    sourcePinId: string;
    index: number;
    path: number[];
    row: Awaited<ReturnType<typeof loadPinnedDtsProperty>>;
    action: "set" | "delete";
    rawText?: string;
    value?: ReturnType<typeof parseDtsValue>["value"];
  }> = [];
  for (const manifest of manifests) {
    const row = await loadPinnedDtsProperty(db, manifest);
    const index = propertyIndex.get(`${row.property_name}:${row.start_offset}:${row.end_offset}`);
    if (index === undefined || beforeProperties[index]!.property.rawText !== row.raw_text) {
      throw new ApiError("CONFLICT", "DTS batch has a stale property pin.");
    }
    const path = beforeProperties[index]!.path;
    const statement = statementAt(after, path);
    if (!statement || (statement.kind !== "property" && statement.kind !== "delete-property")
      || statement.name !== row.property_name) {
      throw new ApiError("CONFLICT", "DTS batch changed its target structure.");
    }
    targets.push({ sourcePinId: manifest.sourcePinId, index, path, row,
      action: statement.kind === "delete-property" ? "delete" as const : "set" as const,
      ...(statement.kind === "property" ? {
        rawText: statement.rawText,
        value: parseDtsValue(row.property_name, statement.rawText).value
      } : {}) });
  }
  if (new Set(targets.map((target) => target.index)).size !== targets.length) {
    throw new ApiError("CONFLICT", "DTS batch has duplicate target properties.");
  }
  let reconstructed = beforeText;
  // ponytail: reparsing for each target costs O(targets × file size); batch CST edits if large cohorts need it.
  for (const target of targets.filter((entry) => entry.action === "delete" || beforeProperties[entry.index]!.property.rawText !== entry.rawText)
    .sort((left, right) => left.index - right.index)) {
    const current = statementAt(parseDts(reconstructed), target.path);
    if (!current || current.kind !== "property" || current.name !== target.row.property_name) {
      throw new ApiError("CONFLICT", "DTS batch target moved during reconstruction.");
    }
    reconstructed = ensureOverlayProperty(reconstructed, {
      propertyKey: target.row.property_name,
      rawText: target.action === "delete" ? "" : renderDtsValue(target.value!),
      action: target.action,
      targetRef: target.row.node_locator,
      expectedChecksum: createHash("sha256").update(reconstructed).digest("hex"),
      occurrenceSpan: { start: current.span.start, end: current.span.end },
    });
  }
  if (reconstructed !== afterText) {
    throw new ApiError("CONFLICT", "DTS batch changed bytes outside its pinned properties.");
  }
  return new Map(targets.filter((entry) => entry.action === "delete" || beforeProperties[entry.index]!.property.rawText !== entry.rawText)
    .map((entry) => [entry.sourcePinId, { action: entry.action, rawText: entry.rawText, value: entry.value }] as const));
}

/** Repeat the immutable-base patch proof at preparation and at actual apply. */
export async function validatePinnedDtsSourceChange(db: Queryable, manifest: CanonicalSourceManifest, beforeText: string, afterText: string) {
  return (await readPinnedDtsSourceChange(db, manifest, beforeText, afterText)).value;
}

export async function preparePinnedNodeEnablementSourceChange(
  db: Queryable,
  objectStore: ObjectStore,
  auth: AuthContext,
  input: { projectId: string; logicalNodeId: string; changeRequestId: string; mergedValue: string; action: "set" | "delete" },
  security: CanonicalSourceSecurityContext,
) {
  try {
    const invocation = await requireCanonicalUserInvocation(auth, security, {
      projectId: input.projectId, operation: "node enablement source prepare", targetType: "parameter-change-request", targetId: input.changeRequestId,
    });
    if (!canMergeParameters(auth, input.projectId)) throw new ApiError("FORBIDDEN", "Project merge authorization is required.");
    const persisted = await getChangeRequestEnablementWriteLock(db, { organizationId: parameterOrganizationId(auth), requestId: input.changeRequestId });
    if (!persisted) throw new ApiError("CONFLICT", "Enablement request has no immutable source lock.");
    const lock = await resolveEnablementWriteLock(db, auth, { projectId: input.projectId, logicalNodeId: input.logicalNodeId, baseRevisionId: persisted.baseConfigRevisionId });
    await assertProjectSourceWritable(db, lock.overlayFileId);
    if (lock.sourceFileVersionId !== persisted.sourceFileVersionId || lock.expectedChecksum !== persisted.expectedChecksum
      || lock.propertyOccurrenceId !== persisted.propertyOccurrenceId || lock.occurrenceSpan?.start !== persisted.occurrenceSpan?.start
      || lock.occurrenceSpan?.end !== persisted.occurrenceSpan?.end) {
      throw new ApiError("CONFLICT", "Enablement request source lock is stale.", { reason: "stale-write-lock" });
    }
    const revision = (await db.query<{ config_set_id: string }>(
      `select config_set_id from dts_config_revisions where id=$1 and organization_id=$2 and project_id=$3`,
      [lock.baseConfigRevisionId, parameterOrganizationId(auth), input.projectId],
    )).rows[0];
    if (!revision) throw new ApiError("CONFLICT", "Enablement source revision is stale.");
    const scope = { organizationId: parameterOrganizationId(auth), projectId: input.projectId, configSetId: revision.config_set_id };
    const sourceIdentity = { ...scope, configRevisionId: lock.baseConfigRevisionId, fileId: lock.overlayFileId, fileVersionId: lock.sourceFileVersionId };
    const pins = await discoverCurrentSourceRevisionPins(db, scope);
    const deleted = await discoverDeletedSourceRevisionPins(db, scope);
    await lockExactSourceRevisionsForProof(db, [sourceIdentity, ...pins, ...deleted]);
    if (JSON.stringify(await discoverCurrentSourceRevisionPins(db, scope)) !== JSON.stringify(pins)
      || JSON.stringify(await discoverDeletedSourceRevisionPins(db, scope)) !== JSON.stringify(deleted)) {
      throw new ApiError("CONFLICT", "Enablement source cohort changed during lock acquisition.", { reason: "source-proof-busy" });
    }
    await verifyEnablementWriteLock(db, lock);
    const request = (await db.query(`select id from parameter_change_requests where id=$1 and organization_id=$2 and project_id=$3
      and status='software_merge' and edit_subject_kind='node-enablement' and logical_node_id=$4
      and project_parameter_binding_id is null and target_value=$5 and action=$6
      and base_config_revision_id=$7 and source_file_version_id=$8
      and (assigned_to_user_id=$9 or $10)
      and exists (select 1 from parameter_review_decisions decision where decision.request_id=parameter_change_requests.id
        and decision.decision='advance' and decision.from_status='hardware_review' and decision.to_status='software_review' and decision.initiator_type='user')
      and exists (select 1 from parameter_review_decisions decision where decision.request_id=parameter_change_requests.id
        and decision.decision='advance' and decision.from_status='software_review' and decision.to_status='software_merge' and decision.initiator_type='user') for update`,
    [input.changeRequestId, parameterOrganizationId(auth), input.projectId, input.logicalNodeId, input.mergedValue, input.action,
      lock.baseConfigRevisionId, lock.sourceFileVersionId, auth.user.id, auth.roles.some((role) => role.roleId === "admin")])).rows;
    if (request.length !== 1) throw new ApiError("CONFLICT", "An assigned, human-reviewed enablement request is required.");
    await assertTrustedSensitiveNodeWriteAllowed(db, auth, { organizationId: scope.organizationId, projectId: input.projectId,
      nodePath: `${lock.sourceNodePath}/status`, sourceFileName: lock.overlayFileName, sourceFileVersionId: lock.sourceFileVersionId,
      sourcePath: { kind: "property-path", value: `${lock.sourceNodePath}/status` }, compatible: lock.compatible, compatibleIsAuthoritative: true, ...security });
    const source = await loadExactSourceRevisionForProof(db, objectStore, sourceIdentity);
    const current = await db.query<CanonicalSourceCurrentMember>(
      `select id,current_version_id,config_set_role,config_set_sort_order,format from project_parameter_files where config_set_id=$1 order by id`, [scope.configSetId]);
    if (current.rows.length !== source.members.length || current.rows.some((file) => !source.members.some((member) => canonicalSourceMemberMatchesCurrentFile(member, file)))) {
      throw new ApiError("CONFLICT", "Enablement source members are stale.", { reason: "stale-file-version" });
    }
    const sourceShape = (content: string, format: "dts" | "json") => format === "json" ? content : JSON.stringify(parseDts(content), (key, value) => {
      if (key === "span" || key === "source") return undefined;
      if (key === "children" || key === "topLevel") return value.filter((child: DtsDocument["topLevel"][number]["children"][number]) =>
        !(["property", "delete-property"].includes(child.kind) && child.name === "status")
        && !(child.kind === "node" && child.refTarget && child.children.every((entry) => ["property", "delete-property"].includes(entry.kind) && entry.name === "status")));
      return value;
    });
    const cohort = await loadCanonicalSourceCohort(db, { ...scope, baseConfigRevisionId: lock.baseConfigRevisionId });
    for (const binding of cohort) {
      const pinned = await loadCanonicalSourceSnapshot(db, objectStore, { ...scope, bindingId: binding.bindingId, projectValueId: binding.oldValueId });
      if (pinned.manifest.members.length !== source.members.length || pinned.manifest.members.some((member, index) => {
        const actual = source.members.find((candidate) => candidate.fileId === member.fileId && candidate.sourceName === member.sourceName
          && candidate.format === member.format && candidate.role === member.role && candidate.sortOrder === member.sortOrder);
        return !actual || sourceShape(actual.content, actual.format) !== sourceShape(pinned.files[index]!.content, member.format);
      })) throw new ApiError("CONFLICT", "Structural source changes must preserve the pinned parameter source.");
      if (pinned.manifest.format === "dts") {
        const content = pinned.files[pinned.manifest.members.findIndex((member) => member.fileId === pinned.manifest.fileId)]!.content;
        await validatePinnedDtsSourceChange(db, pinned.manifest, content, content);
      }
    }
    const member = source.members.find((entry) => entry.fileId === lock.overlayFileId)!;
    const after = ensureOverlayProperty(member.content, { propertyKey: "status", rawText: input.action === "delete" ? null : input.mergedValue,
      action: input.action, targetRef: lock.targetRef, expectedChecksum: lock.expectedChecksum,
      occurrenceSpan: lock.occurrenceSpan ?? undefined, expectedRawText: lock.expectedRawText, nodeSpan: lock.nodeSpan });
    if (sourceShape(after, "dts") !== sourceShape(member.content, "dts")) throw new ApiError("CONFLICT", "Enablement changed non-status source semantics.");
    if (Buffer.byteLength(after) > MAX_PARAMETER_SOURCE_BYTES) throw new ApiError("VALIDATION_FAILED", "Patched source exceeds the size limit.");
    return { source, member, after, cohort, invocation, attribution: trustedDomainAttribution(invocation) };
  } catch (error) { rethrowSourceTransactionError(error); }
}

export async function commitPinnedNodeEnablementSourceChange(
  db: Queryable,
  objectStore: ObjectStore,
  auth: AuthContext,
  input: Parameters<typeof preparePinnedNodeEnablementSourceChange>[3],
  security: CanonicalSourceSecurityContext,
) {
  const prepared = await preparePinnedNodeEnablementSourceChange(db, objectStore, auth, input, security);
  const { source, member, after, cohort, invocation, attribution } = prepared;
  const bytes = Buffer.from(after);
  const checksum = createHash("sha256").update(bytes).digest("hex");
  const stored = await objectStore.put({ organizationId: parameterOrganizationId(auth), fileName: `canonical-source-${randomUUID()}.dts`, contentType: "text/plain", bytes });
  if (stored.checksumSha256 !== checksum || stored.fileSizeBytes !== bytes.length) throw new ApiError("CONFLICT", "Prepared object metadata disagrees with the source.");
  const version = await insertFileVersion(db, { id: randomUUID(), fileId: member.fileId, versionNumber: 0, storageKey: stored.storageKey,
    checksum, sizeBytes: bytes.length, parsedIndex: buildDtsParsedIndex(after), origin: "writeback", attribution });
  const revision = await ingestConfigRevisionInTransaction(db, {
    organizationId: parameterOrganizationId(auth), projectId: member.projectId, configSetId: member.configSetId,
    entryFile: source.revision.entryFile!, includeSearchPaths: source.revision.includeSearchPaths, overlayOrder: source.revision.overlayOrder,
    members: source.members.map((entry) => ({ fileId: entry.fileId, fileVersionId: entry.fileId === member.fileId ? version.id : entry.fileVersionId,
      fileName: entry.sourceName, sourceName: entry.sourceName, format: entry.format, role: entry.role as ConfigRevisionMemberRole,
      sortOrder: entry.sortOrder, content: entry.fileId === member.fileId ? after : entry.content })),
  }, auth, { createdByUserId: attribution.userId, domain: attribution }, { sourceCommit: { baseConfigRevisionId: member.configRevisionId } });
  if (revision.status !== "resolved") throw new ApiError("CONFLICT", "Prepared enablement source has unresolved syntax or identity.");
  const client = asValueClient(db);
  const observed = await listObservedProperties(client, revision.id);
  const auditRef = randomUUID();
  const successors = [];
  for (const entry of cohort) {
    const binding = await loadBindingById(client, entry.bindingId, "none");
    const old = await loadProjectValueById(client, entry.oldValueId);
    const pin = await loadOwnedProjectValueSourcePin(db, {
      organizationId: parameterOrganizationId(auth), projectId: input.projectId, bindingId: entry.bindingId, projectValueId: entry.oldValueId
    });
    if (!binding || !old || !pin || binding.current_value_id !== old.id || old.value_state !== "present"
      || old.definition_revision_id !== binding.effective_revision_id) {
      throw new ApiError("CONFLICT", "Enablement source cohort lost its exact current value.");
    }
    const nextMember = source.members.find((candidate) => candidate.fileId === pin.fileId);
    if (!nextMember) throw new ApiError("CONFLICT", "Enablement successor source is outside the pinned member set.");
    let locator = pin.locator;
    if (pin.format === "dts") {
      const properties = observed.filter((property) => property.logicalNodeId === pin.logicalNodeId
        && property.fileId === pin.fileId && property.propertyKey === pin.locator.propertyName);
      if (properties.length !== 1) throw new ApiError("CONFLICT", "Enablement successor has no exact unchanged property.");
      const property = properties[0]!;
      const payload = rawTextToPayload(property.propertyKey, property.rawText);
      if (payload.kind !== old.value_kind || serializeContract(payload.value) !== serializeContract(old.value as ContractJsonValue)) {
        throw new ApiError("CONFLICT", "Enablement successor changed a canonical parameter value.");
      }
      locator = { kind: "dts-property", nodeOccurrenceId: property.nodeOccurrenceId,
        propertyOccurrenceId: property.propertyOccurrenceId, fileVersionId: property.fileVersionId, propertyName: property.propertyKey };
    }
    const fileVersionId = pin.fileId === member.fileId ? version.id : nextMember.fileVersionId;
    const valueId = deriveProjectValueId({ bindingId: binding.id, definitionRevisionId: old.definition_revision_id,
      sourceRef: old.source_ref, configRevisionId: revision.id, valueKind: old.value_kind, valueDigest: old.value_digest, expectedTip: old.id });
    const inserted = await insertProjectValue(client, { id: valueId, bindingId: binding.id, definitionId: old.definition_id,
      definitionRevisionId: old.definition_revision_id, sourceRef: old.source_ref, configRevisionId: revision.id,
      valueDigest: old.value_digest, valueKind: old.value_kind as ProjectValueKind, valueJson: JSON.stringify(old.value) });
    if (!inserted) throw new ApiError("CONFLICT", "Enablement successor value already exists.");
    const pinId = randomUUID();
    await db.query(`insert into parameter_catalog.project_value_source_pins
      (id,project_value_id,binding_id,definition_id,organization_id,project_id,source_occurrence_id,config_revision_id,file_id,file_version_id,format,locator,locator_digest,property_occurrence_id)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14)`,
    [pinId,valueId,binding.id,binding.definition_id,parameterOrganizationId(auth),input.projectId,binding.source_occurrence_id,
      revision.id,pin.fileId,fileVersionId,pin.format,JSON.stringify(locator),
      `sha256:${createHash("sha256").update(serializeContract(locator)).digest("hex")}`,pin.format === "dts" ? locator.propertyOccurrenceId : null]);
    const advanced = await casNodeEnablementSourceTip(client, { bindingId: binding.id, expectedTip: old.id,
      nextTip: valueId, requestId: input.changeRequestId, baseConfigRevisionId: member.configRevisionId, baseFileVersionId: member.fileVersionId });
    if (!advanced) throw new ApiError("CONFLICT", "Enablement successor lost its reviewed compare-and-swap.");
    await insertBindingHistoryEvent(client, { id: deriveHistoryEventId({ bindingId: binding.id, oldCurrentValueId: old.id, newCurrentValueId: valueId }),
      bindingId: binding.id, effectiveRevisionId: binding.effective_revision_id, oldCurrentValueId: old.id, newCurrentValueId: valueId,
      successAuditRef: auditRef, catalogReleaseId: binding.catalog_release_id, reason: "source-revision-propagation" });
    successors.push({ bindingId: binding.id, oldValueId: old.id, newValueId: valueId, sourcePinId: pinId });
  }
  await writeTrustedAuditEventInTx(asAuditTx(db), { id: auditRef, invocation, app: "parameters", kind: "parameter-topology-governance",
    action: "node-enablement-source-applied", severity: "Medium", projectId: input.projectId,
    targetType: "parameter-change-request", targetId: input.changeRequestId,
    metadata: { configRevisionId: revision.id, successors }, traceId: security.requestId });
  const moved = await db.query(`update project_parameter_files set current_version_id=$2,updated_at=now() where id=$1 and current_version_id=$3`,
    [member.fileId, version.id, member.fileVersionId]);
  if (moved.rowCount !== 1) throw new ApiError("CONFLICT", "Enablement source file tip moved.");
  return { fileId: member.fileId, fileVersionId: version.id, versionNumber: version.versionNumber, candidateRevisionId: revision.id };
}

/** Reproduce the exact pinned-span removal, preserving all non-target bytes. */
export async function validatePinnedDtsSourceDeletion(db: Queryable, manifest: CanonicalSourceManifest, beforeText: string, afterText: string) {
  await assertDtsStructuredOrigin(db, manifest.configRevisionId);
  const row = await loadPinnedDtsProperty(db, manifest);
  const before = parseDts(beforeText);
  const properties = dtsProperties(before);
  const targetIndex = properties.findIndex((entry) => entry.name === row.property_name && entry.span.start === row.start_offset && entry.span.end === row.end_offset);
  if (targetIndex < 0 || properties[targetIndex]!.rawText !== row.raw_text) throw new ApiError("CONFLICT", "DTS property span is stale.");
  const expected = ensureOverlayProperty(beforeText, {
    propertyKey: row.property_name, rawText: "", action: "delete", targetRef: row.node_locator,
    expectedChecksum: createHash("sha256").update(beforeText).digest("hex"),
    occurrenceSpan: { start: row.start_offset, end: row.end_offset },
  });
  if (afterText !== expected) throw new ApiError("CONFLICT", "DTS deletion changed bytes outside its exact pinned property.");
  parseDts(afterText);
}

/** Macro definitions can have many consumers; structured writes never guess their target. */
async function assertDtsStructuredOrigin(db: Queryable, revisionId: string) {
  const row = (await db.query<{ preprocessing: unknown }>("select preprocessing from public.dts_config_revisions where id=$1", [revisionId])).rows[0];
  if (row?.preprocessing) throw new ApiError("CONFLICT", "此来源使用宏或条件编译，不能通过旧式属性写回猜测修改位置。请打开原始源码编辑器修正，或在项目中添加明确的本地覆盖。", { reason: "expanded-source-requires-original-edit" });
}

/** Prepare only. The caller owns the audited transaction; no current pointer moves. */
export async function preparePinnedSourceChange(
  db: Queryable,
  objectStore: ObjectStore,
  auth: AuthContext,
  input: {
    projectId: string; bindingId: string; expectedValueId: string;
    target: { format: "dts" | "json"; sourceText: string };
    action?: "set" | "delete";
    projectParameterEdit?: boolean;
    invocation: TrustedInvocationContext; requestId: string; refusalSink: TrustedRefusalAuditSink;
  },
) {
  try {
  const security = { invocation: input.invocation, requestId: input.requestId, refusalSink: input.refusalSink } satisfies CanonicalSourceSecurityContext;
  const operation = { projectId: input.projectId, operation: "canonical source prepare", targetType: "project-parameter-binding", targetId: input.bindingId };
  let invocation: TrustedInvocationContext;
  let approvedAgent: Awaited<ReturnType<typeof requireApprovedParameterInvocation>> | undefined;
  if (!input.requestId.trim()) {
    throw new TrustedInvocationContextError("canonical source prepare requires a non-empty requestId");
  }
  assertTrustedRefusalAuditSink(input.refusalSink);
  if (input.invocation.initiator === "agent" && input.action === "delete") {
    // The approved Agent payload has no delete pin; never let a set approval
    // authorize a different source operation.
    await requireCanonicalUserInvocation(auth, security, operation);
    throw new TrustedInvocationContextError("approved Agent source deletion is not supported");
  }
  if (input.invocation.initiator === "agent") {
    try {
      approvedAgent = await requireApprovedParameterInvocation(db, auth, {
        invocation: input.invocation,
        projectId: input.projectId,
        bindingId: input.bindingId,
        target: input.target,
        expectedValueId: input.expectedValueId
      });
      invocation = approvedAgent.invocation;
    } catch (error) {
      if (!(error instanceof TrustedInvocationContextError)) throw error;
      // Keep invalid or unapproved Agent calls on the existing durable refusal
      // path; only the helper-proven Agent may reach source preparation.
      await requireCanonicalUserInvocation(auth, security, operation);
      throw error;
    }
  } else {
    invocation = await requireCanonicalUserInvocation(auth, security, operation);
  }
  if (!canEditParameters(auth, input.projectId)) {
    await recordCanonicalPermissionRefusal(security, {
      projectId: input.projectId, operation: "canonical source prepare", targetType: "project-parameter-binding", targetId: input.bindingId,
      details: { permission: "parameter:edit" }
    });
    throw new ApiError("FORBIDDEN", "Project parameter editor authorization is required.");
  }
  const action = input.action ?? "set";
  if (!input.requestId.trim() || Buffer.byteLength(input.target.sourceText) > MAX_PARAMETER_SOURCE_BYTES) {
    throw new ApiError("VALIDATION_FAILED", "A bounded source target and request identity are required.");
  }
  if (!await isCurrentGovernedSourceValue(db,{ organizationId: parameterOrganizationId(auth),projectId: input.projectId,
    bindingId: input.bindingId,projectValueId: input.expectedValueId })) throw new ApiError("CONFLICT", "Canonical source base is stale or unavailable.");
  const sourceIdentity = await loadOwnedProjectValueSourcePin(db,{ organizationId: parameterOrganizationId(auth),projectId: input.projectId,
    bindingId: input.bindingId,projectValueId: input.expectedValueId });
  if (!sourceIdentity) throw new ApiError("CONFLICT", "Source value has no exact owned pin.");
  if (input.invocation.initiator === "agent") {
    if (!approvedAgent) throw new TrustedInvocationContextError("approved Agent proof is missing");
    const currentPins = await loadCanonicalBindingPins(db, {
      organizationId: parameterOrganizationId(auth),
      projectId: input.projectId,
      bindingId: input.bindingId
    });
    const pins = approvedAgent.pins;
    if (!currentPins || currentPins.organizationId !== parameterOrganizationId(auth)
      || currentPins.projectId !== input.projectId
      || currentPins.bindingId !== input.bindingId
      || currentPins.currentValueId !== input.expectedValueId
      || currentPins.definitionId !== pins.definitionId
      || currentPins.definitionRevisionId !== pins.definitionRevisionId
      || currentPins.catalogReleaseId !== pins.catalogReleaseId
      || currentPins.configRevisionId !== pins.configRevisionId
      || currentPins.sourceRef !== pins.sourceRef
      || currentPins.sourceFormat !== pins.sourceFormat
      || sourceIdentity.sourcePinId !== pins.sourcePinId
      || sourceIdentity.format !== pins.sourceFormat) {
      throw new ApiError("CONFLICT", "Approved Agent source pins are stale or inconsistent.", { reason: "approved-source-pin-mismatch" });
    }
  }
  await lockCanonicalSourceCohort(db,sourceIdentity);
  const { manifest, files } = await loadCanonicalSourceSnapshot(db, objectStore, {
    organizationId: parameterOrganizationId(auth), projectId: input.projectId, bindingId: input.bindingId, projectValueId: input.expectedValueId,
  });
  if (manifest.format !== input.target.format) throw new ApiError("VALIDATION_FAILED", "Source target format disagrees with its pin.");
  if (input.invocation.initiator === "agent" && (!approvedAgent || approvedAgent.pins.projectId !== manifest.projectId
    || approvedAgent.pins.bindingId !== manifest.bindingId
    || approvedAgent.pins.expectedValueId !== manifest.projectValueId
    || approvedAgent.pins.configRevisionId !== manifest.configRevisionId
    || approvedAgent.pins.sourcePinId !== manifest.sourcePinId
    || approvedAgent.pins.sourceFormat !== manifest.format)) {
    throw new ApiError("CONFLICT", "Approved Agent source manifest is stale or inconsistent.", { reason: "approved-source-pin-mismatch" });
  }
  const pinnedProperty = await assertPinnedCanonicalSensitiveNodeWriteAllowed(db, auth, manifest, security);
  const currentMembers = await db.query<CanonicalSourceCurrentMember>(
    `select id,current_version_id,config_set_role,config_set_sort_order,format from project_parameter_files where config_set_id=$1 order by id for update nowait`, [manifest.configSetId],
  );
  if (currentMembers.rows.length !== manifest.members.length || currentMembers.rows.some((current) =>
    !manifest.members.some((member) => canonicalSourceMemberMatchesCurrentFile(member, current)))) {
    throw new ApiError("CONFLICT", "Configuration membership or file versions changed; prepare from the current source.");
  }
  const bindings = await loadCanonicalSourceCohort(db, { organizationId: parameterOrganizationId(auth), projectId: input.projectId,
    configSetId: manifest.configSetId, baseConfigRevisionId: manifest.configRevisionId });
  const targetBinding = bindings.find((entry) => entry.bindingId === input.bindingId);
  if (!targetBinding || targetBinding.oldValueId !== input.expectedValueId || targetBinding.sourcePinId !== manifest.sourcePinId
    || (input.invocation.initiator === "agent" && (!approvedAgent
      || targetBinding.definitionId !== approvedAgent.pins.definitionId
      || targetBinding.effectiveRevisionId !== approvedAgent.pins.definitionRevisionId
      || targetBinding.catalogReleaseId !== approvedAgent.pins.catalogReleaseId
      || targetBinding.configSetId !== manifest.configSetId))) {
    throw new ApiError("CONFLICT", "Source cohort changed during preparation.");
  }
  const overlay = input.projectParameterEdit && invocation.initiator === "user" && action === "set"
    ? projectParameterOverlay(manifest) : undefined;
  const writeFileId = overlay?.fileId ?? manifest.fileId;
  const writeVersionId = overlay?.fileVersionId ?? manifest.fileVersionId;
  const sourceIndex = manifest.members.findIndex(member => member.fileId === writeFileId && member.fileVersionId === writeVersionId);
  await assertProjectSourceWritable(db, writeFileId);
  const source = files[sourceIndex]!;
  const base = Buffer.from(source.content);
  let patched: Buffer;
  let overlayPatch: Awaited<ReturnType<typeof renderProjectParameterOverlay>> | undefined;
  if (overlay) {
    if (!pinnedProperty) throw new ApiError("CONFLICT", "项目覆盖缺少已核实的参数来源。");
    overlayPatch = await renderProjectParameterOverlay(db, manifest, files, overlay, input.target.sourceText, pinnedProperty);
    patched = Buffer.from(overlayPatch.after);
  } else if (manifest.format === "json") {
    if (manifest.locator.kind !== "json-pointer" || typeof manifest.locator.pointer !== "string" || manifest.rootPointer === null) {
      throw new ApiError("CONFLICT", "JSON source locator is invalid.");
    }
    patched = action === "delete"
      ? deleteJsonSourceMember(base, manifest.locator.pointer, manifest.rootPointer).bytes
      : patchJsonSource(base, manifest.locator.pointer, input.target.sourceText, manifest.rootPointer);
  } else {
    const row = await loadPinnedDtsProperty(db, manifest);
    const targetValue = action === "set" ? parseDtsValue(row.property_name, input.target.sourceText).value : null;
    const content = ensureOverlayProperty(source.content, {
      propertyKey: row.property_name, rawText: input.target.sourceText, action, targetRef: row.node_locator,
      expectedChecksum: manifest.members[sourceIndex]!.checksum.replace(/^sha256:/, ""),
      occurrenceSpan: { start: row.start_offset, end: row.end_offset },
    });
    if (action === "set" && renderDtsValue(await validatePinnedDtsSourceChange(db, manifest, source.content, content)) !== renderDtsValue(targetValue!)) {
      throw new ApiError("CONFLICT", "DTS patch changed non-target semantics or failed target readback.");
    }
    if (action === "delete") await validatePinnedDtsSourceDeletion(db, manifest, source.content, content);
    patched = Buffer.from(content);
  }
  await assertPreparedDeletedAnchorsRemainAbsent(db, {
    manifest,
    files,
    candidateFileId: writeFileId,
    candidateAfter: patched.toString(),
  });
  if (patched.length > MAX_PARAMETER_SOURCE_BYTES) throw new ApiError("VALIDATION_FAILED", "Patched source exceeds the size limit.");
  const parsedIndex = manifest.format === "json" ? buildJsonParsedIndex(patched)
    : buildDtsParsedIndex(patched.toString(), overlayPatch?.document, overlayPatch?.nodePaths);
  const baseDigest = createHash("sha256").update(base).digest("hex");
  const proposedDigest = createHash("sha256").update(patched).digest("hex");
  const diff = { before: source.content, after: patched.toString(), sourcePinId: manifest.sourcePinId, bindings };
  const diffDigest = createHash("sha256").update(serializeContract(diff)).digest("hex");
  const stored = await objectStore.put({ organizationId: parameterOrganizationId(auth), fileName: `canonical-source-${randomUUID()}.${manifest.format}`, contentType: manifest.format === "json" ? "application/json" : "text/plain", bytes: patched });
  if (stored.checksumSha256 !== proposedDigest || stored.fileSizeBytes !== patched.length) throw new ApiError("CONFLICT", "Prepared object metadata disagrees with the source.");
  const candidate = await insertParameterFileCandidate(db, {
    id: randomUUID(), organizationId: parameterOrganizationId(auth), projectId: input.projectId,
    fileId: writeFileId, fileName: source.name, format: manifest.format, status: "ready",
    baseVersionId: writeVersionId, storageKey: stored.storageKey, checksum: proposedDigest,
    sizeBytes: patched.length, parsedIndex, attribution: trustedDomainAttribution(invocation),
  });
  const members = canonicalDraftMembers(manifest, overlay);
  await db.query(`update project_parameter_file_candidates set base_digest=$2,proposed_digest=$3,diff_digest=$4,frozen_member_manifest=$5::jsonb,frozen_binding_manifest=$6::jsonb where id=$1`,
    [candidate.id, baseDigest, proposedDigest, diffDigest, JSON.stringify(members), JSON.stringify(bindings)]);
  await writeTrustedAuditEventInTx(asAuditTx(db), {
    invocation, app: "parameters", kind: "parameter-file-candidate-create", action: "create", severity: "Medium",
    projectId: input.projectId, targetType: "project-parameter-file-candidate", targetId: candidate.id,
    metadata: { bindingId: input.bindingId, sourcePinId: manifest.sourcePinId, baseDigest, proposedDigest, diffDigest }, traceId: input.requestId,
  });
  return { candidateId: candidate.id, sourcePinId: manifest.sourcePinId, baseDigest, proposedDigest, diffDigest, members, bindings, diff };
  } catch (error) { rethrowSourceTransactionError(error); }
}
