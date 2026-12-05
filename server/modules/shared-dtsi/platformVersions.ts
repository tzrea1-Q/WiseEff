import { randomUUID } from "node:crypto";
import type { Database } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import { asAuditTx, writeAuditEventInTx } from "../audit/auditedWrite";
import type { AuthContext } from "../auth/types";
import { parameterOrganizationId } from "../parameters/operatingScope";
import type { DtsPlatformVersion, DtsPlatformVersionInput, DtsPlatformVersionSummary } from "../contracts/dtoSchemas/dtsPlatformVersions";
import { composeDtsBuildInputs, loadSharedDtsiClosure, mountedSharedPath } from "./dependencies";
import { assertSharedDtsiNewReferences, lockSharedDtsiWriter } from "./lifecycle";
import { requireRead, type WriteContext } from "./service";
import { dtsSourceCapacityProblem } from "../../../src/domain/dts/sourceCapacity";

const summaryColumns = `id,name,version,pins,build_inputs as "buildInputs",created_at as "createdAt"`;
type SummaryRow = Omit<DtsPlatformVersionSummary,"createdAt"> & {createdAt:Date};
type VersionRow = SummaryRow & {configSource:string};
function dto<T extends SummaryRow>(row:T) { return {...row,createdAt:row.createdAt.toISOString()}; }

export async function listDtsPlatformVersions(db:Database,auth:AuthContext,offset:number,limit:number,name?:string) {
  requireRead(auth);
  const order = name === undefined ? '"createdAt" desc,id desc' : "version desc";
  const rows = (await db.query<SummaryRow & {total:number}>(`
    with matching as not materialized (
      select ${summaryColumns} from public.dts_platform_versions
      where organization_id=$1 and ($2::text is null or name=$2)
    )
    select page.*,counts.total from (select count(*)::int as total from matching) counts
    left join (select * from matching order by ${order} limit $3 offset $4) page on true
    order by ${order}`, [parameterOrganizationId(auth),name ?? null,limit,offset])).rows;
  return {items: rows.flatMap(({total, ...row}) => row.id ? [dto(row)] : []), total: rows[0]!.total};
}

export async function getDtsPlatformVersion(db:Database,auth:AuthContext,id:string):Promise<DtsPlatformVersion> {
  requireRead(auth);
  const row = (await db.query<VersionRow>(`select ${summaryColumns},config_source as "configSource" from public.dts_platform_versions
    where organization_id=$1 and id=$2`,[parameterOrganizationId(auth),id])).rows[0];
  if (!row) throw new ApiError("NOT_FOUND","平台版本不存在。");
  return dto(row);
}

export async function createDtsPlatformVersion(db:Database,auth:AuthContext,input:DtsPlatformVersionInput,context:WriteContext) {
  return db.transaction(async tx => {
    const invocation = await lockSharedDtsiWriter(tx,auth,context);
    return publishLockedDtsPlatformVersion(tx,auth,input,{...context,invocation});
  });
}

/** Called by both publishers inside the transaction holding the organization reference lock. */
export async function publishLockedDtsPlatformVersion(tx:Database,auth:AuthContext,input:DtsPlatformVersionInput,context:WriteContext) {
  const organization = parameterOrganizationId(auth);
  const buildInputs = input.buildInputs ?? {includeSearchPaths:[],defines:{}};
  const closure = await loadSharedDtsiClosure(tx,auth,input.pins);
  await assertSharedDtsiNewReferences(tx,auth,closure);
  composeDtsBuildInputs(buildInputs,closure);
  let fileCount = 1, bytes = Buffer.byteLength(input.configSource);
  for (const resource of closure) for (const member of resource.item.members) {
    if (mountedSharedPath(resource.mountPath,member.sourceName) === "config.dts")
      throw new ApiError("VALIDATION_FAILED","共享资源的挂载路径与平台根文件 config.dts 冲突。");
    fileCount++; bytes += member.sizeBytes;
  }
  const overCapacity = dtsSourceCapacityProblem("平台配置及其共享资源", fileCount,bytes);
  if (overCapacity) throw new ApiError("VALIDATION_FAILED",overCapacity);
  const pins = JSON.stringify(input.pins), build = JSON.stringify(buildInputs);
  const current = (await tx.query<{id:string;version:number;matches:boolean}>(`select id,version,
    use_package_directories and use_mixed_package_directories and config_source=$3
      and pins=$4::jsonb and build_inputs=$5::jsonb as matches from public.dts_platform_versions
    where organization_id=$1 and name=$2 order by version desc limit 1`,[organization,input.name,input.configSource,pins,build])).rows[0];
  if (current?.matches) return getDtsPlatformVersion(tx,auth,current.id);
  const id = randomUUID(), version = (current?.version ?? 0) + 1;
  const created = (await tx.query<VersionRow>(`insert into public.dts_platform_versions
    (id,organization_id,name,version,config_source,pins,build_inputs,created_by_user_id)
    values ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8) returning ${summaryColumns},config_source as "configSource"`,
    [id,organization,input.name,version,input.configSource,pins,build,auth.user.id])).rows[0]!;
  await writeAuditEventInTx(asAuditTx(tx),context.invocation,{requestId:context.requestId},{app:"parameters",kind:"dts-platform-version",action:"create",severity:"Medium",
    projectId:null,targetType:"dts-platform-version",targetId:id,metadata:{name:input.name,version,pins:input.pins}});
  return dto(created);
}
