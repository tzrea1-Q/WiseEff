import type { Queryable } from "../../shared/database/client";
import type {
  ConfigSetMemberFileDto,
  InsertReleaseBaselineInput,
  InsertReleaseBaselineMemberInput,
  ReleaseBaselineDto,
  ReleaseBaselineMemberDto
} from "./types";

type ReleaseBaselineRow = {
  id: string;
  organization_id: string;
  config_set_id: string;
  name: string;
  notes: string | null;
  status: "draft" | "released" | "historical";
  created_by_user_id: string | null;
  created_at: string | Date;
};

type ReleaseBaselineMemberRow = {
  id: string;
  baseline_id: string;
  file_id: string;
  file_version_id: string;
  version_number: number | string;
  source_name?: string | null;
};

type ConfigSetMemberFileRow = {
  platform_version_id: string | null;
  shared_reference: ConfigSetMemberFileDto["sharedReference"] | null;
  config_set_id: string;
  file_id: string;
  file_name: string;
  format: "dts" | "json";
  config_set_role: "base" | "overlay" | "charging" | "thermal" | "misc" | null;
  config_set_sort_order: number | string;
  current_version_id: string | null;
  version_number: number | string | null;
  storage_key: string | null;
};

function dateTimeToIso(value: string | Date) {
  return value instanceof Date ? value.toISOString() : value;
}

function toReleaseBaselineDto(row: ReleaseBaselineRow): ReleaseBaselineDto {
  return {
    id: row.id,
    organizationId: row.organization_id,
    configSetId: row.config_set_id,
    name: row.name,
    notes: row.notes ?? undefined,
    status: row.status,
    createdBy: row.created_by_user_id ?? undefined,
    createdAt: dateTimeToIso(row.created_at)
  };
}

function toReleaseBaselineMemberDto(row: ReleaseBaselineMemberRow): ReleaseBaselineMemberDto {
  return {
    baselineId: row.baseline_id,
    fileId: row.file_id,
    fileVersionId: row.file_version_id,
    ...(row.source_name ? { fileName: row.source_name } : {}),
    versionNumber: Number(row.version_number)
  };
}

function toConfigSetMemberFileDto(row: ConfigSetMemberFileRow): ConfigSetMemberFileDto {
  return {
    ...(row.platform_version_id ? { platformVersionId: row.platform_version_id } : {}),
    ...(row.shared_reference ? { sharedReference: row.shared_reference } : {}),
    configSetId: row.config_set_id,
    fileId: row.file_id,
    fileName: row.file_name,
    format: row.format,
    // Migration 0043 attached existing files to the default set before the
    // role column existed. Keep those members visible with an explicit,
    // non-semantic fallback instead of leaking a blank role to consumers.
    role: row.config_set_role ?? "misc",
    sortOrder: Number(row.config_set_sort_order),
    currentVersionId: row.current_version_id ?? undefined,
    currentVersionNumber: row.version_number === null || row.version_number === undefined
      ? undefined
      : Number(row.version_number),
    currentVersionStorageKey: row.storage_key ?? undefined
  };
}

export async function insertReleaseBaseline(
  db: Queryable,
  input: InsertReleaseBaselineInput
): Promise<ReleaseBaselineDto> {
  const result = await db.query<ReleaseBaselineRow>(
    `
    insert into dts_release_baseline (
      id, organization_id, config_set_id, name, notes, created_by_user_id, source_snapshot
    )
    values ($1, $2, $3, $4, $5, $6, $7::jsonb)
    returning *
    `,
    [input.id, input.organizationId, input.configSetId, input.name, input.notes ?? null, input.createdByUserId ?? null,
      input.sourceSnapshot ? JSON.stringify(input.sourceSnapshot) : null]
  );

  return toReleaseBaselineDto(result.rows[0]);
}

export async function getReleaseBaselineByConfigSetAndName(
  db: Queryable,
  query: { configSetId: string; name: string }
): Promise<ReleaseBaselineDto | null> {
  const result = await db.query<ReleaseBaselineRow>(
    `
    select *
    from dts_release_baseline
    where config_set_id = $1
      and name = $2
    limit 1
    `,
    [query.configSetId, query.name]
  );

  const row = result.rows[0];
  return row ? toReleaseBaselineDto(row) : null;
}

export async function getReleaseBaselineById(
  db: Queryable,
  query: { organizationId: string; baselineId: string }
): Promise<ReleaseBaselineDto | null> {
  const result = await db.query<ReleaseBaselineRow>(
    `
    select *
    from dts_release_baseline
    where organization_id = $1
      and id = $2
    limit 1
    `,
    [query.organizationId, query.baselineId]
  );

  const row = result.rows[0];
  return row ? toReleaseBaselineDto(row) : null;
}

export async function listReleaseBaselinesByConfigSet(
  db: Queryable,
  query: { configSetId: string }
): Promise<ReleaseBaselineDto[]> {
  const result = await db.query<ReleaseBaselineRow>(
    `
    select *
    from dts_release_baseline
    where config_set_id = $1
    order by created_at desc, id desc
    `,
    [query.configSetId]
  );

  return result.rows.map(toReleaseBaselineDto);
}

export async function insertReleaseBaselineMembers(db: Queryable, members: readonly InsertReleaseBaselineMemberInput[]) {
  if (!members.length) return;
  const result = await db.query(`
    insert into dts_release_baseline_members (id, baseline_id, file_id, file_version_id, version_number)
    select * from unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::integer[])
  `, [members.map(m => m.id), members.map(m => m.baselineId), members.map(m => m.fileId),
    members.map(m => m.fileVersionId), members.map(m => m.versionNumber)]);
  if (result.rowCount !== members.length) throw new Error("Incomplete baseline member write.");
}

export async function insertReleaseBaselineMember(
  db: Queryable,
  input: InsertReleaseBaselineMemberInput
): Promise<ReleaseBaselineMemberDto> {
  const result = await db.query<ReleaseBaselineMemberRow>(
    `
    insert into dts_release_baseline_members (
      id, baseline_id, file_id, file_version_id, version_number
    )
    values ($1, $2, $3, $4, $5)
    returning *
    `,
    [input.id, input.baselineId, input.fileId, input.fileVersionId, input.versionNumber]
  );

  return toReleaseBaselineMemberDto(result.rows[0]);
}

export async function listReleaseBaselineMembers(
  db: Queryable,
  query: { baselineId: string }
): Promise<ReleaseBaselineMemberDto[]> {
  const result = await db.query<ReleaseBaselineMemberRow>(
    `
    select saved.*, (
      select member.source_name from dts_config_revision_members member
      join dts_config_revisions revision on revision.id=member.config_revision_id
      where member.file_id=saved.file_id and member.file_version_id=saved.file_version_id
        and revision.config_set_id=baseline.config_set_id
        and (revision.id=baseline.source_snapshot->>'configRevisionId'
          or (baseline.source_snapshot is null and revision.created_at<=baseline.created_at))
      order by revision.revision_number desc limit 1
    ) as source_name
    from dts_release_baseline_members saved join dts_release_baseline baseline on baseline.id=saved.baseline_id
    where saved.baseline_id = $1
    order by saved.file_id asc
    `,
    [query.baselineId]
  );

  return result.rows.map(toReleaseBaselineMemberDto);
}

export async function listConfigSetMemberFiles(
  db: Queryable,
  configSetId: string
): Promise<ConfigSetMemberFileDto[]> {
  const result = await db.query<ConfigSetMemberFileRow>(
    `
    select
      pf.config_set_id as config_set_id,
      pf.id as file_id,
      coalesce(origin.source_name, pf.file_name) as file_name,
      origin.platform_version_id,
      pf.format as format,
      pf.config_set_role as config_set_role,
      pf.config_set_sort_order as config_set_sort_order,
      pf.current_version_id as current_version_id,
      v.version_number as version_number,
      v.storage_key as storage_key,
      (select jsonb_build_object('referenceId',r.id,'resourceId',r.resource_id,'versionId',r.revision_id,
        'version',upstream.version,'memberId',s.member_id,'digest',upstream.digest,'readOnly',true,'direct',r.is_direct)
        from public.project_shared_dtsi_snapshots s join public.project_shared_dtsi_references r on r.id=s.reference_id
        join public.shared_dtsi_revisions upstream on upstream.id=r.revision_id where s.file_id=pf.id) as shared_reference
    from project_parameter_files pf
    left join project_parameter_file_versions v on v.id = pf.current_version_id
    left join lateral (
      select member.source_name, case when member.role = 'base' and member.source_name = revision.entry_file
        then revision.platform_version_id end as platform_version_id
      from public.dts_config_revision_members member
      join public.dts_config_revisions revision on revision.id = member.config_revision_id
      where member.file_id = pf.id and member.file_version_id = pf.current_version_id
        and revision.organization_id = pf.organization_id and revision.project_id = pf.project_id
        and revision.config_set_id = pf.config_set_id
      order by revision.revision_number desc limit 1
    ) origin on true
    where pf.config_set_id = $1
    order by pf.config_set_sort_order asc, file_name asc, pf.id asc
    `,
    [configSetId]
  );

  return result.rows.map(toConfigSetMemberFileDto);
}

export async function updateBaselineStatus(
  db: Queryable,
  input: { baselineId: string; status: "draft" | "released" | "historical" }
): Promise<ReleaseBaselineDto> {
  const result = await db.query<ReleaseBaselineRow>(
    `
    update dts_release_baseline
    set status = $2
    where id = $1
    returning *
    `,
    [input.baselineId, input.status]
  );

  return toReleaseBaselineDto(result.rows[0]);
}

/** Demote every currently released tip in the config set except the kept baseline. */
export async function demoteReleasedBaselinesExcept(
  db: Queryable,
  input: { configSetId: string; keepBaselineId: string }
): Promise<number> {
  const result = await db.query<{ id: string }>(
    `
    update dts_release_baseline
    set status = 'historical'
    where config_set_id = $1
      and status = 'released'
      and id <> $2
    returning id
    `,
    [input.configSetId, input.keepBaselineId]
  );
  return result.rowCount ?? result.rows.length;
}
