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

export async function listDtsPlatformVersions(db:Database,auth:AuthContext,offset:number,limit:number) {
  requireRead(auth);
  const organization = parameterOrganizationId(auth);
  const items = (await db.query<SummaryRow>(`select ${summaryColumns} from public.dts_platform_versions
    where organization_id=$1 order by created_at desc,id desc limit $2 offset $3`,[organization,limit,offset])).rows.map(dto);
  const total = Number((await db.query<{n:string}>("select count(*) as n from public.dts_platform_versions where organization_id=$1",[organization])).rows[0]!.n);
  return {items,total};
}

export async function getDtsPlatformVersion(db:Database,auth:AuthContext,id:string):Promise<DtsPlatformVersion> {
  requireRead(auth);
  const row = (await db.query<VersionRow>(`select ${summaryColumns},config_source as "configSource" from public.dts_platform_versions
    where organization_id=$1 and id=$2`,[parameterOrganizationId(auth),id])).rows[0];
  if (!row) throw new ApiError("NOT_FOUND","平台版本不存在。");
  return dto(row);
}

export async function createDtsPlatformVersion(db:Database,auth:AuthContext,input:DtsPlatformVersionInput,context:WriteContext) {
  const organization = parameterOrganizationId(auth);
  const buildInputs = input.buildInputs ?? {includeSearchPaths:[],defines:{}};
  return db.transaction(async tx => {
    const invocation = await lockSharedDtsiWriter(tx,auth,context);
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
    // The organization reference lock serializes version numbering and identical retries.
    const current = (await tx.query<{id:string;version:number;matches:boolean}>(`select id,version,
      use_package_directories and config_source=$3 and pins=$4::jsonb and build_inputs=$5::jsonb as matches from public.dts_platform_versions
      where organization_id=$1 and name=$2 order by version desc limit 1`,[organization,input.name,input.configSource,pins,build])).rows[0];
    if (current?.matches) return getDtsPlatformVersion(tx,auth,current.id);
    const id = randomUUID(), version = (current?.version ?? 0) + 1;
    const created = (await tx.query<VersionRow>(`insert into public.dts_platform_versions
      (id,organization_id,name,version,config_source,pins,build_inputs,created_by_user_id)
      values ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8) returning ${summaryColumns},config_source as "configSource"`,
      [id,organization,input.name,version,input.configSource,pins,build,auth.user.id])).rows[0]!;
    await writeAuditEventInTx(asAuditTx(tx),invocation,{requestId:context.requestId},{app:"parameters",kind:"dts-platform-version",action:"create",severity:"Medium",
      projectId:null,targetType:"dts-platform-version",targetId:id,metadata:{name:input.name,version,pins:input.pins}});
    return dto(created);
  });
}
