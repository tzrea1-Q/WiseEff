import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { isRootDatabase, type Queryable } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import type { ObjectStore } from "../logs/objectStore";
import { loadExactSourceRevisionForProof, lockExactSourceRevisionsForProof, type ExactSourceRevisionIdentity } from "../parameter-files/sourceVersion";
import { parseDts, parseDtsValue, resolveDtsConfigSetAsync, type DtsNodeCst, type DtsValue } from "../dts";
import { indexSourceLines } from "../dts/offsetToLineColumn";
import { normalizePersistedManifest } from "./configRevisionManifest";
import { loadDtsPlatformMounts } from "./platformComposition";
import type { ConfigRevisionMemberRole } from "./types";

export type ExactDtsSourceIdentity = ExactSourceRevisionIdentity & {
  logicalNodeId: string; propertyOccurrenceId: string; nodeOccurrenceId: string; propertyName: string;
};
export type ExactDtsSourceProof = {
  value: DtsValue; sourceName: string; nodeLocator: string; sourceDigest: string; revisionDigest: string;
  fileId: string; fileVersionId: string; configRevisionId: string; propertyOccurrenceId: string;
  nodeOccurrenceId: string; logicalNodeId: string; propertyName: string; sourceSpan: { start: number; end: number };
};
type Effect = {
  id: string; sourceOrder: number; kind: string; propertyId: string | null; nodeId: string | null;
  fileVersionId: string | null; propertyFileVersionId: string | null; propertyNodeId: string | null;
  propertyName: string | null; rawText: string | null; start: number | null; end: number | null;
  nodeStart: number | null; nodeEnd: number | null; nodeName: string | null;
  refTarget: string | null; unitAddress: string | null;
  astJson: unknown;
};
function refuse(message: string): never { throw new ApiError("CONFLICT", message, { reason: "source-proof-invalid" }); }
const digest = (value: unknown) => `sha256:${createHash("sha256").update(JSON.stringify(value)).digest("hex")}`;

async function readProofRevision(tx: Queryable, objectStore: ObjectStore, input: ExactSourceRevisionIdentity, reviewEvidence: boolean) {
  const source = await loadExactSourceRevisionForProof(tx, objectStore, input);
  if (!["resolved", "validated", "compiled", "pending_approval"].includes(source.revision.status)
    && !(reviewEvidence && source.revision.status === "needs_mapping")) {
    refuse("DTS source revision has not completed resolution.");
  }
  const dtsMembers = source.members.filter((member) => member.format === "dts");
  if (!source.revision.entryFile || !Array.isArray(source.revision.includeSearchPaths) || !Array.isArray(source.revision.overlayOrder)
    || !source.revision.includeSearchPaths.every((path) => typeof path === "string")
    || !source.revision.overlayOrder.every((path) => typeof path === "string")) refuse("DTS source manifest is incomplete.");
  const normalized = normalizePersistedManifest({
    entryFile: source.revision.entryFile!, includeSearchPaths: source.revision.includeSearchPaths, overlayOrder: source.revision.overlayOrder,
    members: dtsMembers.map((member) => ({ ...member, fileName: member.sourceName, role: member.role as ConfigRevisionMemberRole })),
  });
  if (!normalized.ok) refuse("DTS source manifest is not resolvable.");
  const resolved = await resolveDtsConfigSetAsync({
    ...normalized.manifest,
    platformPackageMounts: await loadDtsPlatformMounts(tx, input.organizationId, source.revision.platformVersionId, input.configRevisionId),
    requireExactOrigins: true,
    preprocessing: source.revision.preprocessing,
    files: new Map(dtsMembers.map((member) => [member.sourceName, { fileVersionId: member.fileVersionId, content: member.content }])),
  });
  const busy = resolved.diagnostics.find(diagnostic => diagnostic.code === "preprocess-busy");
  if (busy) throw new ApiError("CONFLICT", busy.message, { reason: busy.code });
  if (resolved.diagnostics.some((diagnostic) => diagnostic.code === "source-proof-limit")) {
    throw new ApiError("CONFLICT", "Exact source proof exceeds its bounded capacity.", { reason: "source-proof-limit" });
  }
  // Only the supported self-anchored overlay warning keeps exact provenance; any other diagnostic refuses.
  if (resolved.diagnostics.some((diagnostic) =>
    !(diagnostic.severity === "warning" && diagnostic.code === "dangling-reference"))) {
    refuse("DTS source has unresolved or ambiguous provenance.");
  }
  const owners = new Map<string, Map<string, DtsNodeCst | null>>();
  const activeSources = source.revision.platformVersionId ? new Set(resolved.sourceFiles) : undefined;
  for (const member of dtsMembers) {
    if (activeSources && !activeSources.has(member.sourceName)) continue;
    if (resolved.preprocessing && /\.(h|hpp)$/u.test(member.sourceName)) continue;
    const spans = new Map<string, DtsNodeCst | null>();
    const visit = (node: DtsNodeCst) => {
      const key = `${node.span.start}:${node.span.end}`;
      spans.set(key, spans.has(key) ? null : node);
      for (const child of node.children) if (child.kind === "node") visit(child);
    };
    try {
      const document = resolved.preprocessing?.originalDocuments.get(member.sourceName) ?? parseDts(member.content);
      document.topLevel.forEach(visit);
    } catch { refuse("DTS source member cannot be parsed exactly."); }
    owners.set(member.fileVersionId, spans);
  }
  const revisionDigest = digest({ revision: source.revision, members: source.members.map(({ bytes: _bytes, content: _content, ...metadata }) => metadata) });
  const linesByVersion = new Map<string, ReturnType<typeof indexSourceLines>>();
  function sourceLineAt(member: typeof dtsMembers[number], offset: number) {
    let lines = linesByVersion.get(member.fileVersionId);
    if (!lines) {
      lines = indexSourceLines(member.content);
      linesByVersion.set(member.fileVersionId, lines);
    }
    return lines.lineAt(offset);
  }
  return { source, resolved, owners, revisionDigest, sourceLineAt, filesById: new Map(source.members.map(member => [member.fileId, member])),
    dtsByName: new Map(dtsMembers.map(member => [member.sourceName, member])) };
}

const verifiedRevision = Symbol("verified DTS review revision");
type ProofRevision = Awaited<ReturnType<typeof readProofRevision>>;
export type PreparedDtsReviewProof = {
  readonly [verifiedRevision]: { tx: Queryable; store: ObjectStore; scope: ExactSourceRevisionIdentity; revision: ProofRevision };
};

export function readPreparedDtsReviewProof(prepared: PreparedDtsReviewProof, tx: Queryable, store: ObjectStore, input: ExactSourceRevisionIdentity) {
  const binding = prepared[verifiedRevision];
  if (!binding || binding.tx !== tx || binding.store !== store || input.organizationId !== binding.scope.organizationId
    || input.projectId !== binding.scope.projectId || input.configSetId !== binding.scope.configSetId
    || input.configRevisionId !== binding.scope.configRevisionId
    || !input.fileVersionId || binding.revision.filesById.get(input.fileId)?.fileVersionId !== input.fileVersionId) {
    refuse("DTS review proof does not belong to this transaction and source revision member.");
  }
  return binding.revision;
}

/** Prepare once inside the producer transaction, after admission, while all exact source rows are locked. */
export async function prepareDtsReviewProof(tx: Queryable, store: ObjectStore, input: ExactSourceRevisionIdentity): Promise<PreparedDtsReviewProof> {
  if (isRootDatabase(tx)) refuse("A locked DTS review proof requires an open transaction.");
  await lockExactSourceRevisionsForProof(tx, [input]);
  const revision = await readProofRevision(tx, store, input, true);
  return { [verifiedRevision]: { tx, store, scope: { ...input }, revision } };
}

/** The caller already holds source-prefix and Binding/workflow locks in its owned transaction. */
export async function proveExactDtsProperty(tx: Queryable, objectStore: ObjectStore, input: ExactDtsSourceIdentity,
  options?: { purpose: "review-evidence"; prepared?: PreparedDtsReviewProof }): Promise<ExactDtsSourceProof> {
  const revision = options?.purpose === "review-evidence" && options.prepared
    ? readPreparedDtsReviewProof(options.prepared, tx, objectStore, input)
    : await readProofRevision(tx, objectStore, input, options?.purpose === "review-evidence");
  return (await proveProperties(tx, revision, [input]))[0]!;
}

/** Only compatible observations of one locked revision. Each member and effect chain still needs its own proof. */
export async function proveReviewCompatibles(tx: Queryable, store: ObjectStore, prepared: PreparedDtsReviewProof,
  inputs: readonly ExactDtsSourceIdentity[]): Promise<ExactDtsSourceProof[]> {
  if (!inputs.length) return [];
  for (const input of inputs) {
    if (input.propertyName !== "compatible") refuse("A compatible property is required.");
    readPreparedDtsReviewProof(prepared, tx, store, input);
  }
  return proveProperties(tx, prepared[verifiedRevision].revision, inputs);
}

async function proveProperties(tx: Queryable, revision: ProofRevision, inputs: readonly ExactDtsSourceIdentity[]) {
  const scope = inputs[0]!;
  const logical = (await tx.query<{ id: string; logicalNodeId: string; nodeLocator: string }>(
    `select revision.id,node.id as "logicalNodeId",revision.node_locator as "nodeLocator" from dts_logical_node_revisions revision
     join dts_logical_nodes node on node.id=revision.logical_node_id
     where revision.config_revision_id=$1 and node.id=any($2::text[]) and node.organization_id=$3 and node.project_id=$4 and node.config_set_id=$5`,
    [scope.configRevisionId,inputs.map(item => item.logicalNodeId),scope.organizationId,scope.projectId,scope.configSetId],
  )).rows;
  const byNode = new Map(logical.map(item => [item.logicalNodeId,item]));
  if (logical.length !== byNode.size || inputs.some(item => !byNode.has(item.logicalNodeId))) refuse("Logical source ownership is missing or ambiguous.");
  const rows = (await tx.query<Effect & { logicalRevisionId: string }>(
    `select effect.logical_node_revision_id as "logicalRevisionId",effect.id,effect.source_order as "sourceOrder",effect.effect_kind as kind,
      effect.property_occurrence_id as "propertyId",effect.node_occurrence_id as "nodeId",
      node.file_version_id as "fileVersionId",property.file_version_id as "propertyFileVersionId",
      property.node_occurrence_id as "propertyNodeId",property.property_name as "propertyName",
      property.raw_text as "rawText",property.start_offset as start,property.end_offset as end,
      property.ast_json as "astJson",
      node.start_offset as "nodeStart",node.end_offset as "nodeEnd",node.name as "nodeName",
      node.ref_target as "refTarget",node.unit_address as "unitAddress"
     from dts_occurrence_effects effect
     left join dts_node_occurrences node on node.id=effect.node_occurrence_id and node.config_revision_id=effect.config_revision_id
     left join dts_property_occurrences property on property.id=effect.property_occurrence_id and property.config_revision_id=effect.config_revision_id
     where effect.config_revision_id=$1 and effect.logical_node_revision_id=any($2::text[]) and effect.property_name=$3
     order by effect.logical_node_revision_id,effect.source_order,effect.id`, [scope.configRevisionId,logical.map(row => row.id),scope.propertyName],
  )).rows;
  const chains = new Map<string,Effect[]>();
  for (const row of rows) {
    const chain = chains.get(row.logicalRevisionId) ?? [];
    chain.push(row);
    chains.set(row.logicalRevisionId,chain);
  }
  return inputs.map(input => {
    const owner = byNode.get(input.logicalNodeId)!;
    return verifyProperty(revision,input,owner.nodeLocator,chains.get(owner.id) ?? []);
  });
}

function verifyProperty(revision: ProofRevision, input: ExactDtsSourceIdentity, nodeLocator: string, effects: Effect[]): ExactDtsSourceProof {
  const { source, resolved, owners, revisionDigest, filesById, dtsByName } = revision;
  const selected = filesById.get(input.fileId)!;
  if (selected.format !== "dts") refuse("A DTS source property is required.");
  const node = resolved.effective.nodesByLocator.get(nodeLocator);
  const property = node?.properties.get(input.propertyName);
  if (!node || node.deleted || !property || property.deleted || !property.sourceChain.length) refuse("DTS property is not a final active source value.");
  if (effects.length !== property.sourceChain.length) refuse("Stored DTS effect chain does not match the exact source.");
  let targetValue: DtsValue | undefined;
  for (let index = 0; index < effects.length; index += 1) {
    const effect = effects[index]!;
    const originEntry = property.sourceChain[index]!;
    const origin = originEntry.origin;
    const member = dtsByName.get(originEntry.fileName);
    if (!origin || !member || member.fileVersionId !== origin.fileVersionId || effect.kind !== originEntry.effect
      || (index > 0 && effects[index - 1]!.sourceOrder >= effect.sourceOrder)
      || !effect.nodeId || effect.fileVersionId !== member.fileVersionId) refuse("DTS effect has an ambiguous or changed original source.");
    const owner = owners.get(member.fileVersionId)?.get(`${effect.nodeStart}:${effect.nodeEnd}`);
    if (!owner || effect.nodeName !== (owner.isOverlayRoot ? "/" : owner.refTarget ?? owner.name)
      || (effect.refTarget ?? null) !== (owner.refTarget ?? null) || (effect.unitAddress ?? null) !== (owner.unitAddress ?? null)) refuse("DTS node occurrence disagrees with its exact CST.");
    const target = owner!.children.filter((child) => child.kind !== "node"
      && child.span.start === origin!.start && child.span.end === origin!.end && child.name === input.propertyName);
    if (target.length !== 1) refuse("DTS property origin does not belong to its recorded node.");
    if (effect.kind === "delete") {
      if (target[0]!.kind !== "delete-property" || effect.propertyId !== null) refuse("DTS delete provenance is invalid.");
      continue;
    }
    const exact = target[0]!;
    if (exact.kind !== "property" || effect.propertyNodeId !== effect.nodeId || effect.propertyFileVersionId !== member!.fileVersionId
      || effect.propertyName !== input.propertyName || effect.start !== origin!.start || effect.end !== origin!.end
      || effect.rawText !== exact.rawText) refuse("DTS property occurrence disagrees with source bytes.");
    let value: DtsValue;
    try {
      if (origin.mode === "expanded-v1") {
        // The adapter reruns the frozen compiler and proves the active original CST first.
        // A macro invocation is not equal to its expanded RHS under the legacy proof.
        if (!source.revision.preprocessing || !resolved.preprocessing
          || !isDeepStrictEqual(source.revision.preprocessing, resolved.preprocessing.receipt)) refuse("Expanded DTS evidence is stale or missing.");
        value = parseDtsValue(input.propertyName, originEntry.rawText).value;
        if (!isDeepStrictEqual(effect.astJson, value)) refuse("Expanded DTS semantic evidence differs from its frozen original source.");
      } else {
        if (resolved.preprocessing) refuse("Expanded DTS source cannot use legacy provenance.");
        value = parseDtsValue(input.propertyName, exact.rawText).value;
        if (JSON.stringify(value) !== JSON.stringify(parseDtsValue(input.propertyName, originEntry.rawText).value)) refuse("DTS resolution changed the lossless source value.");
      }
    } catch { refuse("DTS property does not have a lossless supported value."); }
    if (index === effects.length - 1) {
      if (effect.propertyId !== input.propertyOccurrenceId || effect.nodeId !== input.nodeOccurrenceId || member!.fileVersionId !== input.fileVersionId) refuse("Final DTS source identity differs from the requested occurrence.");
      targetValue = value!;
    }
  }
  if (!targetValue) refuse("DTS source has no proven final value.");
  const final = property.sourceChain.at(-1)!.origin!;
  return {
    value: targetValue!, sourceName: selected.sourceName, nodeLocator,
    sourceDigest: `sha256:${selected.checksum.replace(/^sha256:/, "")}`,
    revisionDigest,
    fileId: input.fileId, fileVersionId: input.fileVersionId, configRevisionId: input.configRevisionId,
    propertyOccurrenceId: input.propertyOccurrenceId, nodeOccurrenceId: input.nodeOccurrenceId,
    logicalNodeId: input.logicalNodeId, propertyName: input.propertyName,
    sourceSpan: { start: final.start, end: final.end },
  };
}
