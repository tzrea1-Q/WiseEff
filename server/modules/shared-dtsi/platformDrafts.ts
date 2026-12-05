import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Database } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import { asAuditTx, writeAuditEventInTx } from "../audit/auditedWrite";
import type { AuthContext } from "../auth/types";
import type { DtsPlatformDraft, DtsPlatformDraftInput, DtsPlatformDraftRef, DtsPlatformSummary } from "../contracts/dtoSchemas/dtsPlatformVersions";
import { parameterOrganizationId } from "../parameters/operatingScope";
import { loadSharedDtsiClosure } from "./dependencies";
import { assertSharedDtsiNewReferences, lockSharedDtsiWriter } from "./lifecycle";
import { getDtsPlatformVersion, publishLockedDtsPlatformVersion } from "./platformVersions";
import { requireRead, type WriteContext } from "./service";

const draftColumns = `id, revision, name, config_source as "configSource", pins, build_inputs as "buildInputs",
  project_provided_paths as "projectProvidedPaths", base_version_id as "baseVersionId", updated_at as "updatedAt"`;
type DraftRow = Omit<DtsPlatformDraft, "updatedAt"> & { updatedAt: Date };
const draftDto = (row: DraftRow): DtsPlatformDraft => ({ ...row, updatedAt: row.updatedAt.toISOString() });

export async function listDtsPlatforms(db: Database, auth: AuthContext, query: { q: string; offset: number; limit: number }) {
  requireRead(auth);
  type ListRow = Omit<DtsPlatformSummary, "name" | "updatedAt"> & { name: string | null; updatedAt: Date; total: number };
  const rows = (await db.query<ListRow>(`
    with latest as (
      select distinct on (name) name,id,created_at from public.dts_platform_versions
      where organization_id=$1 and strpos(lower(name),lower($2)) > 0 order by name,version desc
    ), drafts as (
      select name,revision,updated_at from public.dts_platform_drafts
      where organization_id=$1 and strpos(lower(name),lower($2)) > 0
    ), platforms as (
      select name,latest.id,drafts.revision,greatest(latest.created_at,drafts.updated_at) as updated_at
      from latest full join drafts using (name)
    ), page as (
      select * from platforms order by updated_at desc,name limit $3 offset $4
    )
    select page.name,page.revision as "draftRevision",page.updated_at as "updatedAt",
      case when v.id is not null then to_jsonb(v) end as "currentVersion", counts.total
    from (select count(*)::int as total from platforms) counts left join page on true
    left join lateral (
      select id,name,version,pins,build_inputs as "buildInputs",project_provided_paths as "projectProvidedPaths",created_at as "createdAt"
      from public.dts_platform_versions where organization_id=$1 and id=page.id
    ) v on true order by page.updated_at desc,page.name`,
    [parameterOrganizationId(auth), query.q, query.limit, query.offset])).rows;
  return {
    items: rows.flatMap(({name, updatedAt, draftRevision, currentVersion}) => name === null ? [] : [{
      name, draftRevision, updatedAt: updatedAt.toISOString(),
      currentVersion: currentVersion && {...currentVersion, createdAt: new Date(currentVersion.createdAt).toISOString()},
    }]),
    total: rows[0]!.total,
  };
}

export async function getDtsPlatformDraft(db: Database, auth: AuthContext, name: string) {
  requireRead(auth);
  const row = (await db.query<DraftRow>(`select ${draftColumns} from public.dts_platform_drafts
    where organization_id=$1 and name=$2`, [parameterOrganizationId(auth), name])).rows[0];
  return row ? draftDto(row) : null;
}

function draftChanged() {
  return new ApiError("CONFLICT", "平台草稿已变化，请重新载入并核对当前草稿。", {reason:"platform-draft-changed"});
}

async function checkBaseVersion(tx: Database, organization: string, name: string, expected: string | null) {
  const result = await tx.query<{id:string; projectPaths:string[]}>(`select id,project_provided_paths as "projectPaths" from public.dts_platform_versions
    where organization_id=$1 and name=$2 order by version desc limit 1`, [organization, name]);
  const current = result.rows[0]?.id ?? null;
  if (current !== expected) throw new ApiError("CONFLICT", "平台已发布版本有变化，请核对最新版本后再保存草稿。",
    {reason:"platform-base-changed", currentVersionId:current});
  return result.rows[0]?.projectPaths ?? [];
}

function auditDraft(tx: Database, context: WriteContext, draft: DtsPlatformDraftRef & {name:string}, action: string, versionId?: string) {
  return writeAuditEventInTx(asAuditTx(tx), context.invocation, {requestId:context.requestId}, {
    ...(versionId ? {id:publicationReceiptId(draft.id)} : {}),
    app:"parameters", kind:"dts-platform-draft", action, severity:"Medium", projectId:null,
    targetType:"dts-platform-draft", targetId:draft.id, metadata:{name:draft.name, revision:draft.revision, ...(versionId ? {versionId} : {})},
  });
}

export async function saveDtsPlatformDraft(db: Database, auth: AuthContext, input: DtsPlatformDraftInput, context: WriteContext) {
  const organization = parameterOrganizationId(auth);
  return db.transaction(async tx => {
    const invocation = await lockSharedDtsiWriter(tx, auth, context);
    const previous = (await tx.query<Pick<DtsPlatformDraft,"id" | "revision" | "pins" | "projectProvidedPaths">>(`select id,revision,pins,project_provided_paths as "projectProvidedPaths"
      from public.dts_platform_drafts where organization_id=$1 and name=$2`, [organization, input.name])).rows[0];
    if (previous?.id !== input.expectedDraft?.id || previous?.revision !== input.expectedDraft?.revision) throw draftChanged();
    const inheritedProjectPaths = await checkBaseVersion(tx, organization, input.name, input.expectedBaseVersionId);
    // Edits to source text can keep the exact pins already admitted for this draft.
    const retainedPins = previous?.pins ?? [];
    if (!isDeepStrictEqual(input.pins, retainedPins)) {
      await assertSharedDtsiNewReferences(tx, auth, await loadSharedDtsiClosure(tx, auth, input.pins,undefined,{platformLayers:true}),
        await loadSharedDtsiClosure(tx, auth, retainedPins,undefined,{platformLayers:true}));
    }
    const row = (await tx.query<DraftRow>(`insert into public.dts_platform_drafts as d
      (id,organization_id,name,config_source,pins,build_inputs,base_version_id,project_provided_paths)
      values ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8::jsonb)
      on conflict (organization_id,name) do update set revision=d.revision+1,config_source=excluded.config_source,
        pins=excluded.pins,build_inputs=excluded.build_inputs,base_version_id=excluded.base_version_id,
        project_provided_paths=excluded.project_provided_paths,updated_at=clock_timestamp()
      returning ${draftColumns}`, [previous?.id ?? randomUUID(), organization, input.name, input.configSource,
      JSON.stringify(input.pins), JSON.stringify(input.buildInputs ?? {includeSearchPaths:[],defines:{}}),
      input.expectedBaseVersionId, JSON.stringify(input.projectProvidedPaths ?? previous?.projectProvidedPaths ?? inheritedProjectPaths)])).rows[0]!;
    await auditDraft(tx, {...context,invocation}, row, previous ? "update" : "create");
    return draftDto(row);
  });
}

export async function discardDtsPlatformDraft(db: Database, auth: AuthContext, ref: DtsPlatformDraftRef, context: WriteContext) {
  return db.transaction(async tx => {
    const invocation = await lockSharedDtsiWriter(tx, auth, context);
    const draft = (await tx.query<DtsPlatformDraftRef & {name:string}>(`delete from public.dts_platform_drafts
      where organization_id=$1 and id=$2 and revision=$3 returning id,revision,name`,
      [parameterOrganizationId(auth), ref.id, ref.revision])).rows[0];
    if (!draft) throw draftChanged();
    await auditDraft(tx, {...context,invocation}, draft, "discard");
    return {ok:true};
  });
}

// A server-generated, non-UUID audit key identifies this publication even after the draft has been deleted.
const publicationReceiptId = (draftId: string) => `dts-platform-draft-publication:${draftId}`;

export async function publishDtsPlatformDraft(db: Database, auth: AuthContext, ref: DtsPlatformDraftRef, context: WriteContext) {
  const organization = parameterOrganizationId(auth);
  return db.transaction(async tx => {
    const invocation = await lockSharedDtsiWriter(tx, auth, context);
    const row = (await tx.query<DraftRow>(`select ${draftColumns} from public.dts_platform_drafts
      where organization_id=$1 and id=$2 and revision=$3`, [organization, ref.id, ref.revision])).rows[0];
    if (!row) {
      const receipt = (await tx.query<{versionId:string}>(`select metadata->>'versionId' as "versionId" from public.audit_events
        where id=$1 and organization_id=$2 and actor_user_id=$3 and kind='dts-platform-draft' and action='publish'
          and target_id=$4 and metadata->>'revision'=$5`,
        [publicationReceiptId(ref.id), organization, auth.user.id, ref.id, String(ref.revision)])).rows[0];
      if (!receipt) throw draftChanged();
      return {item:await getDtsPlatformVersion(tx, auth, receipt.versionId), replayed:true};
    }
    await checkBaseVersion(tx, organization, row.name, row.baseVersionId);
    const lockedContext = {...context,invocation};
    const version = await publishLockedDtsPlatformVersion(tx, auth, row, lockedContext);
    await tx.query("delete from public.dts_platform_drafts where organization_id=$1 and id=$2 and revision=$3",
      [organization, ref.id, ref.revision]);
    await auditDraft(tx, lockedContext, row, "publish", version.id);
    return {item:version, replayed:false};
  });
}
