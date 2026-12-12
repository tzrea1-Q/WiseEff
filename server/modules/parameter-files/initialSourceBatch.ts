import type { Queryable } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import type { TrustedInvocationDomainAttribution } from "../auth/trustedInvocation";
import { assertLegacySourceMutationAllowed } from "./repository";
import type { InsertFileVersionInput, InsertProjectParameterFileInput } from "./types";

type Scope = { organizationId: string; projectId: string; configSetId: string };
type NewFile = Pick<InsertProjectParameterFileInput, "id" | "fileName" | "format">;
type NewVersion = Pick<InsertFileVersionInput, "id" | "fileId" | "storageKey" | "checksum" | "sizeBytes">;
type Membership = {
  fileId: string; versionId: string; role: string; sortOrder: number; previousConfigSetId: string | null;
};

function assertComplete(expected: number, result: { rowCount: number | null }) {
  if (result.rowCount !== expected) throw new ApiError("CONFLICT", "配置成员已变化，整批写入已回滚。请重新预览。");
}

// The provenance triggers perform indexed point lookups for every version.
// Avoid per-row native compilation on PostgreSQL builds with LLVM support.
// Keep the settings local to the caller's transaction, including on rollback.
export async function prepareSharedSourceBatch(tx: Queryable) {
  await tx.query(`select set_config('jit', 'off', true),
    set_config('join_collapse_limit', '1', true), set_config('from_collapse_limit', '1', true)`);
}

// All four operations run inside the source owner's transaction. The input is
// bounded by the composition limit. Keep ordinary DML and all row-level guards.
export async function insertProjectParameterFiles(tx: Queryable, scope: Scope, files: readonly NewFile[]) {
  if (!files.length) return;
  assertComplete(files.length, await tx.query(`
    insert into public.project_parameter_files (id, organization_id, project_id, file_name, format, enabled)
    select f.id, s.organization_id, s.project_id, f."fileName", f.format, true
    from public.dts_config_set s
    cross join jsonb_to_recordset($4::jsonb) f(id text, "fileName" text, format text)
    where s.organization_id=$1 and s.project_id=$2 and s.id=$3`,
  [scope.organizationId, scope.projectId, scope.configSetId, JSON.stringify(files)]));
}

/** Fresh, unattached shared files only. Existing/switch versions use their dedicated receipt paths. */
export async function insertInitialFileVersions(tx: Queryable, scope: Scope,
  attribution: TrustedInvocationDomainAttribution, versions: readonly NewVersion[]) {
  if (!versions.length) return;
  const fileIds = versions.map(row => row.fileId);
  await assertLegacySourceMutationAllowed(tx, fileIds);
  const inserted = await tx.query<{ id: string; file_id: string }>(`
    insert into public.project_parameter_file_versions (
      id, file_id, version_number, storage_key, checksum, size_bytes, parsed_index, origin,
      created_by_user_id, initiator_type, initiator_system_kind, initiator_system_name,
      initiator_session_id, initiator_tool_call_id, initiator_approval_id
    )
    select v.id, f.id, 1, v."storageKey", v.checksum, v."sizeBytes", '{}'::jsonb, 'upload', $4,$5,$6,$7,$8,$9,$10
    from jsonb_to_recordset($3::jsonb) v(id text, "fileId" text, "storageKey" text, checksum text, "sizeBytes" bigint)
    join public.project_parameter_files f on f.id=v."fileId"
    where f.organization_id=$1 and f.project_id=$2 and f.format='dts'
      and f.config_set_id is null and f.current_version_id is null
      and not exists (select 1 from public.project_parameter_file_versions prior where prior.file_id=f.id)
    returning id, file_id`,
  [scope.organizationId, scope.projectId, JSON.stringify(versions), attribution.userId, attribution.initiatorType,
    attribution.systemKind, attribution.systemName, attribution.sessionId, attribution.toolCallId, attribution.approvalId]);
  assertComplete(versions.length, inserted);
  assertComplete(versions.length, await tx.query(`
    update public.project_parameter_files f set current_version_id=v.id, updated_at=now()
    from jsonb_to_recordset($3::jsonb) v(file_id text, id text)
    where f.organization_id=$1 and f.project_id=$2 and f.id=v.file_id
      and f.config_set_id is null and f.current_version_id is null`,
  [scope.organizationId, scope.projectId, JSON.stringify(inserted.rows)]));
}

export async function attachConfigurationMembers(tx: Queryable, scope: Scope, members: readonly Membership[]) {
  if (!members.length) return;
  assertComplete(members.length, await tx.query(`
    update public.project_parameter_files f
      set config_set_id=s.id, config_set_role=m.role, config_set_sort_order=m."sortOrder", updated_at=now()
    from public.dts_config_set s
    cross join jsonb_to_recordset($4::jsonb) m("fileId" text, "versionId" text, role text, "sortOrder" integer, "previousConfigSetId" text)
    where s.id=$3 and s.organization_id=$1 and s.project_id=$2
      and f.organization_id=s.organization_id and f.project_id=s.project_id and f.id=m."fileId"
      and (f.config_set_id is null or f.config_set_id=s.id)
      and f.config_set_id is not distinct from m."previousConfigSetId" and f.current_version_id=m."versionId"`,
  [scope.organizationId, scope.projectId, scope.configSetId, JSON.stringify(members)]));
}

export async function insertSharedDtsiSnapshots(tx: Queryable, referenceId: string, revisionId: string,
  sources: ReadonlyArray<{ fileId: string; memberId: string }>, versionIds: ReadonlyMap<string, string>) {
  if (!sources.length) return;
  assertComplete(sources.length, await tx.query(`
    insert into public.project_shared_dtsi_snapshots (file_id, file_version_id, reference_id, revision_id, member_id)
    select s.file_id, s.version_id, $1, $2, s.member_id
    from unnest($3::text[], $4::text[], $5::text[]) s(file_id, version_id, member_id)`,
  [referenceId, revisionId, sources.map(source => source.fileId), sources.map(source => versionIds.get(source.fileId)),
    sources.map(source => source.memberId)]));
}
