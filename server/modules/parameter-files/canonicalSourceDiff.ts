import { parameterOrganizationId } from "../parameters/operatingScope";
import { createHash } from "node:crypto";
import type { Queryable } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import type { AuthContext } from "../auth/types";
import type { ObjectStore } from "../logs/objectStore";
import { canViewParameters } from "../parameter-kernel/policy";
import { getCanonicalValueChangeRequest } from "../parameter-bindings/drafts/changeRepository";
import { serializeContract, type ContractJsonValue } from "../parameter-catalog-contract";
import { loadCanonicalSourceSnapshot, loadPinnedDtsProperty, readPinnedDtsSourceBatchChanges } from "./canonicalSource";
import { canonicalDraftMembers, frozenProjectParameterOverlay } from "./canonicalProjectOverlay";
import { MAX_PARAMETER_SOURCE_BYTES, proveJsonSourceMemberAbsent, readJsonSourceText } from "./jsonSource";

const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const same = (left: unknown, right: unknown) => serializeContract(left as ContractJsonValue) === serializeContract(right as ContractJsonValue);

/** Read the submitted artifact, including after apply. Never rebuild it from current tips. */
export async function readCanonicalSourceDiff(
  db: Queryable, storage: ObjectStore, auth: AuthContext,
  input: { projectId: string; requestId: string },
) {
  if (!auth.user.isActive || !canViewParameters(auth)) throw new ApiError("FORBIDDEN", "Parameter view permission is required.");
  const request = await getCanonicalValueChangeRequest(db,{ organizationId: parameterOrganizationId(auth),...input });
  if (!request) throw new ApiError("NOT_FOUND", "Source change request was not found.");
  if (!request.source_pin_id || !request.candidate_id || !request.candidate_binding_manifest
    || !request.candidate_member_manifest) throw new ApiError("CONFLICT", "Submitted source proof is missing.");
  const base = await loadCanonicalSourceSnapshot(db,storage,{
    organizationId: parameterOrganizationId(auth),projectId: input.projectId,bindingId: request.binding_id,projectValueId: request.base_current_value_id,
  });
  const manifest = base.manifest;
  const overlay = frozenProjectParameterOverlay(manifest, request.candidate_member_manifest);
  const writeTarget = overlay ?? manifest;
  const members = canonicalDraftMembers(manifest, overlay);
  const candidate = (await db.query<{
    file_id: string; base_version_id: string; format: string; storage_key: string; checksum: string; size_bytes: number;
    base_digest: string; proposed_digest: string; diff_digest: string; frozen_member_manifest: unknown; frozen_binding_manifest: unknown;
  }>(`select *,size_bytes::float8 as size_bytes from project_parameter_file_candidates
    where id=$1 and organization_id=$2 and project_id=$3`, [request.candidate_id,parameterOrganizationId(auth),input.projectId])).rows[0];
  if (!candidate || request.source_pin_id !== manifest.sourcePinId || request.config_revision_id !== manifest.configRevisionId
    || candidate.file_id !== writeTarget.fileId || candidate.base_version_id !== writeTarget.fileVersionId || candidate.format !== manifest.format
    || candidate.base_digest !== request.candidate_base_digest || candidate.proposed_digest !== request.candidate_proposed_digest
    || candidate.diff_digest !== request.candidate_diff_digest || !same(request.candidate_member_manifest,members)
    || !same(candidate.frozen_member_manifest,members) || !same(candidate.frozen_binding_manifest,request.candidate_binding_manifest)) {
    throw new ApiError("CONFLICT", "Submitted source proof is inconsistent.");
  }
  if (!storage.getBounded || !Number.isSafeInteger(candidate.size_bytes) || candidate.size_bytes < 0 || candidate.size_bytes > MAX_PARAMETER_SOURCE_BYTES) {
    throw new ApiError("CONFLICT", "Bounded source storage is required.");
  }
  let bytes: Buffer;
  let after: string;
  try {
    bytes = await storage.getBounded(candidate.storage_key,MAX_PARAMETER_SOURCE_BYTES);
    after = new TextDecoder("utf-8",{ fatal: true,ignoreBOM: true }).decode(bytes);
  } catch {
    throw new ApiError("CONFLICT", "Submitted source object is missing or unreadable.");
  }
  const source = base.files[manifest.members.findIndex((member) => member.fileId === writeTarget.fileId && member.fileVersionId === writeTarget.fileVersionId)]!;
  const before = source.content;
  const bindings = request.candidate_binding_manifest;
  if (bytes.length !== candidate.size_bytes || digest(bytes) !== candidate.checksum.replace(/^sha256:/,"")
    || digest(bytes) !== candidate.proposed_digest || digest(before) !== candidate.base_digest
    || digest(serializeContract({ before,after,sourcePinId: manifest.sourcePinId,bindings } as ContractJsonValue)) !== candidate.diff_digest) {
    throw new ApiError("CONFLICT", "Submitted source diff failed integrity verification.");
  }
  const property = manifest.format === "dts" ? await loadPinnedDtsProperty(db, manifest) : null;
  const targetIdentity = property
    ? { path: `${property.node_locator} · ${property.property_name}`, beforeText: property.raw_text }
    : { path: String(manifest.locator.pointer), beforeText: readJsonSourceText(before,
      String(manifest.locator.pointer), manifest.rootPointer!) };
  return {
    requestId: request.id,bindingId: request.binding_id,format: manifest.format,sourceName: source.name,
    sourcePinId: manifest.sourcePinId,candidateId: request.candidate_id,
    baseDigest: candidate.base_digest,proposedDigest: candidate.proposed_digest,diffDigest: candidate.diff_digest,
    before,after,bindings,targetIdentity,
  };
}

/** Submitted batch artifact; reads its immutable base instead of any current Binding or file tip. */
export async function readCanonicalBatchSourceDiff(
  db: Queryable, storage: ObjectStore, auth: AuthContext,
  input: { projectId: string; requestId: string }
) {
  if (!auth.user.isActive || !canViewParameters(auth)) throw new ApiError("FORBIDDEN", "Parameter view permission is required.");
  const request = (await db.query<{
    id: string; candidate_id: string; batch_file_id: string; batch_base_version_id: string;
    batch_config_set_id: string; batch_proof_digest: string; batch_target_count: number;
    candidate_base_digest: string; candidate_proposed_digest: string; candidate_diff_digest: string;
    candidate_member_manifest: unknown; candidate_binding_manifest: unknown;
  }>(`select * from public.project_parameter_value_change_requests
     where id=$1 and organization_id=$2 and project_id=$3 and request_kind='batch'`,
    [input.requestId, parameterOrganizationId(auth), input.projectId])).rows[0];
  if (!request || !Array.isArray(request.candidate_binding_manifest)) {
    throw new ApiError("NOT_FOUND", "Batch source request was not found.");
  }
  const bindings = request.candidate_binding_manifest as Array<{
    bindingId: string; oldValueId: string; sourcePinId: string; locator: Record<string, unknown>;
  }>;
  const first = bindings[0];
  if (!first) throw new ApiError("CONFLICT", "Batch source cohort is empty.");
  const base = await loadCanonicalSourceSnapshot(db, storage, {
    organizationId: parameterOrganizationId(auth), projectId: input.projectId,
    bindingId: first.bindingId, projectValueId: first.oldValueId
  });
  const manifest = base.manifest;
  const members = manifest.members.map((member) => ({
    ...member, configSetId: manifest.configSetId, isCandidateFile: member.fileId === request.batch_file_id
  })).sort((left, right) => left.fileId.localeCompare(right.fileId));
  if (manifest.configSetId !== request.batch_config_set_id
    || !same(members, request.candidate_member_manifest)
    || request.candidate_diff_digest !== request.batch_proof_digest) {
    throw new ApiError("CONFLICT", "Submitted batch source proof is inconsistent.");
  }
  const candidate = (await db.query<{
    file_id: string; base_version_id: string; format: string; storage_key: string;
    checksum: string; size_bytes: number; base_digest: string; proposed_digest: string;
    diff_digest: string; frozen_member_manifest: unknown; frozen_binding_manifest: unknown;
  }>(`select *,size_bytes::float8 as size_bytes from public.project_parameter_file_candidates
     where id=$1 and organization_id=$2 and project_id=$3`,
    [request.candidate_id, parameterOrganizationId(auth), input.projectId])).rows[0];
  if (!candidate || candidate.file_id !== request.batch_file_id
    || candidate.base_version_id !== request.batch_base_version_id
    || candidate.format !== manifest.format
    || candidate.base_digest !== request.candidate_base_digest
    || candidate.proposed_digest !== request.candidate_proposed_digest
    || candidate.diff_digest !== request.batch_proof_digest
    || !same(candidate.frozen_member_manifest, members)
    || !same(candidate.frozen_binding_manifest, bindings)
    || !storage.getBounded || !Number.isSafeInteger(candidate.size_bytes)
    || candidate.size_bytes < 0 || candidate.size_bytes > MAX_PARAMETER_SOURCE_BYTES) {
    throw new ApiError("CONFLICT", "Submitted batch candidate is inconsistent.");
  }
  const index = manifest.members.findIndex((member) => member.fileId === request.batch_file_id
    && member.fileVersionId === request.batch_base_version_id);
  if (index < 0) throw new ApiError("CONFLICT", "Submitted batch base member is missing.");
  const source = base.files[index]!;
  const before = source.content;
  let bytes: Buffer;
  let after: string;
  try {
    bytes = await storage.getBounded(candidate.storage_key, MAX_PARAMETER_SOURCE_BYTES);
    after = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new ApiError("CONFLICT", "Submitted batch source object is missing or unreadable.");
  }
  if (bytes.length !== candidate.size_bytes || digest(bytes) !== candidate.checksum.replace(/^sha256:/, "")
    || digest(before) !== candidate.base_digest || digest(bytes) !== candidate.proposed_digest) {
    throw new ApiError("CONFLICT", "Submitted batch source bytes failed integrity verification.");
  }
  const targetRows = (await db.query<{
    ordinal: number; binding_id: string; source_pin_id: string; action: "set" | "delete";
    target_value: unknown; target_text: string | null; base_digest: string; proposed_digest: string;
  }>(`select ordinal,binding_id,source_pin_id,action,target_value,target_text,base_digest,proposed_digest
      from public.project_parameter_value_change_targets
      where request_id=$1 and organization_id=$2 and project_id=$3 order by ordinal`,
    [request.id, parameterOrganizationId(auth), input.projectId])).rows;
  if (targetRows.length !== request.batch_target_count || targetRows.some((target, ordinal) =>
    target.ordinal !== ordinal || target.base_digest !== candidate.base_digest
    || target.proposed_digest !== candidate.proposed_digest
    || !bindings.some((binding) => binding.bindingId === target.binding_id && binding.sourcePinId === target.source_pin_id))) {
    throw new ApiError("CONFLICT", "Submitted batch targets are inconsistent.");
  }
  const targets = [];
  if (candidate.format === "dts") {
    const pinned = [];
    const beforeTexts = [];
    const paths = [];
    for (const target of targetRows) {
      const frozen = bindings.find((binding) => binding.bindingId === target.binding_id);
      const source = await loadCanonicalSourceSnapshot(db, storage, {
        organizationId: parameterOrganizationId(auth), projectId: input.projectId,
        bindingId: target.binding_id, projectValueId: frozen!.oldValueId
      });
      const locator = source.manifest.locator;
      if (source.manifest.configRevisionId !== manifest.configRevisionId
        || source.manifest.sourcePinId !== target.source_pin_id
        || source.manifest.fileId !== request.batch_file_id
        || source.manifest.fileVersionId !== request.batch_base_version_id
        || source.manifest.format !== "dts" || locator.kind !== "dts-property"
        || typeof locator.propertyName !== "string" || !same(locator, frozen!.locator)) {
        throw new ApiError("CONFLICT", "Submitted batch target lost its exact DTS locator.");
      }
      const property = await loadPinnedDtsProperty(db, source.manifest);
      if (property.property_name !== locator.propertyName) {
        throw new ApiError("CONFLICT", "Submitted batch target changed its DTS property.");
      }
      pinned.push(source.manifest);
      beforeTexts.push(property.raw_text);
      paths.push(`${property.node_locator} · ${property.property_name}`);
    }
    const changes = await readPinnedDtsSourceBatchChanges(db, pinned, before, after);
    if (changes.size !== targetRows.length) throw new ApiError("CONFLICT", "Submitted DTS batch target set is incomplete.");
    for (const [ordinal, target] of targetRows.entries()) {
      const change = changes.get(target.source_pin_id);
      if (!change || change.action !== target.action || (change.rawText ?? null) !== target.target_text
        || (target.action === "set" ? !change.value || !same(change.value, target.target_value)
          : !same(target.target_value, ""))) {
        throw new ApiError("CONFLICT", "Submitted DTS batch target differs from frozen source bytes.");
      }
      targets.push({ ordinal: target.ordinal, bindingId: target.binding_id,
        sourcePinId: target.source_pin_id, action: target.action,
        path: paths[ordinal]!, beforeText: beforeTexts[ordinal]!, ...(change.rawText === undefined ? {} : { afterText: change.rawText }) });
    }
  } else if (candidate.format === "json") {
    for (const target of targetRows) {
      const pinned = await loadCanonicalSourceSnapshot(db, storage, {
        organizationId: parameterOrganizationId(auth), projectId: input.projectId,
        bindingId: target.binding_id,
        projectValueId: bindings.find((binding) => binding.bindingId === target.binding_id)!.oldValueId
      });
      const locator = pinned.manifest.locator;
      if (pinned.manifest.configRevisionId !== manifest.configRevisionId
        || pinned.manifest.sourcePinId !== target.source_pin_id
        || pinned.manifest.fileId !== request.batch_file_id
        || pinned.manifest.rootPointer === null || locator.kind !== "json-pointer"
        || typeof locator.pointer !== "string") {
        throw new ApiError("CONFLICT", "Submitted batch target lost its exact JSON locator.");
      }
      const pointer = locator.pointer;
      const rootPointer = pinned.manifest.rootPointer;
      const beforeText = readJsonSourceText(before, pointer, rootPointer);
      let afterText: string | undefined;
      if (target.action === "delete") {
        if (target.target_text !== null) throw new ApiError("CONFLICT", "Deleted batch target has replacement text.");
        proveJsonSourceMemberAbsent(after, pointer, rootPointer);
      } else {
        afterText = readJsonSourceText(after, pointer, rootPointer);
        if (target.target_text !== afterText) throw new ApiError("CONFLICT", "Submitted batch target differs from frozen source bytes.");
      }
      targets.push({
        ordinal: target.ordinal, bindingId: target.binding_id,
        sourcePinId: target.source_pin_id, action: target.action,
        path: pointer, beforeText, ...(afterText === undefined ? {} : { afterText })
      });
    }
  } else throw new ApiError("CONFLICT", "Submitted batch format is unsupported.");
  return {
    kind: "batch" as const, requestId: request.id, candidateId: request.candidate_id,
    batchProofDigest: request.batch_proof_digest, format: candidate.format,
    sourceName: source.name, baseDigest: candidate.base_digest,
    proposedDigest: candidate.proposed_digest, diffDigest: candidate.diff_digest,
    before, after, bindings,
    targets
  };
}
