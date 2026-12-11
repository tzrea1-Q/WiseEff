import pg from "pg";
import { z } from "zod";
import type { Database } from "../../../shared/database/client";
import { ApiError } from "../../../shared/http/errors";
import type { RouteRequest, WiseEffRouter } from "../../../shared/http/router";
import { createUserInvocation } from "../../auth/trustedInvocation";
import type { AuthContext } from "../../auth/types";
import { PARAMETER_GOVERNANCE_WRITER_ROLE, quoteIdent } from "../../catalog-kernel/security/catalogRoleManifest";
import { projectRevisionAdoptionApplyRequestSchema, projectRevisionAdoptionRoutes } from "../../contracts/dtoSchemas/projectRevisionAdoption";
import { parameterOrganizationId, parameterRequestAccess } from "../../parameters/operatingScope";
import { lockUserById } from "../../users/repository";
import { readReviewRows, reviewItems, type Scope } from "./preview";

const previewQuery = z.object({
  organizationId: z.string().min(1).max(200).optional(), after:z.string().min(1).max(512).optional(),
  search:z.string().trim().max(200).optional(), limit:z.coerce.number().int().min(1).max(100).default(50),
}).strict();
const applyQuery = previewQuery.pick({organizationId:true});
const writerRole = `set local role ${quoteIdent(PARAMETER_GOVERNANCE_WRITER_ROLE)}`;

function stale() {
  return new ApiError("CONFLICT", "预览中的绑定、项目值或目录修订已变化，请刷新后重新选择。", { reason: "project-definition-adoption-stale" });
}
function mapConflict(error: unknown): never {
  if (error instanceof pg.DatabaseError) {
    if (error.code === "42501") throw new ApiError("FORBIDDEN","需要当前项目所属组织的有效管理员权限。");
    if (error.code === "40001" && error.message === "organization-suspended") {
      throw new ApiError("CONFLICT", "操作组织或管理员所属组织已停用，恢复后可采用修订。", { reason: "organization-suspended" });
    }
    if (error.code === "40001" && error.message === "publication-frozen") {
      throw new ApiError("CONFLICT", "目录发布处于维护冻结，请在解冻后刷新预览。", { reason: "publication-frozen" });
    }
    if (error.code === "40001" && error.message === "definition-adoption-preview-changed" && error.detail) {
      // This one DB function returns diagnostics for the authenticated selection.
      const issues = z.array(z.object({ bindingId: z.string(), reason: z.string() }).strict()).safeParse(JSON.parse(error.detail));
      if (issues.success) throw new ApiError("CONFLICT", "所选绑定的状态已变化，请刷新预览。", {
        reason: "project-definition-adoption-stale", bindings: issues.data,
      });
    }
    if (["40001", "40P01", "55P03", "PCA05"].includes(error.code ?? "")) throw stale();
    if (error.code === "22023") throw new ApiError("VALIDATION_FAILED","所选修订或绑定无效。");
  }
  throw error;
}
async function projectScope(db: Database, auth: AuthContext, request: RouteRequest): Promise<Scope> {
  if (!auth.user.isActive || !auth.roles.some(role=>role.projectId===null && (role.roleId==="admin" || role.roleId==="platform-admin"))) {
    throw new ApiError("FORBIDDEN","项目定义修订采用仅对组织管理员和平台管理员开放。");
  }
  const principal = await parameterRequestAccess(db,createUserInvocation(auth),request);
  const organizationId = parameterOrganizationId(principal);
  const projectId = request.params.projectId!;
  if (!(await db.query("select 1 from public.projects where organization_id=$1 and id=$2",[organizationId,projectId])).rows.length) {
    throw new ApiError("NOT_FOUND","未找到此项目。");
  }
  return {organizationId,projectId,actorId:auth.user.id};
}

export function registerProjectRevisionAdoptionRoutes(router: WiseEffRouter, options: {
  db?: Database; resolveAuth: (request: RouteRequest) => Promise<AuthContext> | AuthContext;
}) {
  function database() {
    if (!options.db) throw new ApiError("INTERNAL_ERROR","项目定义修订采用需要数据库。");
    return options.db;
  }

  router.get(projectRevisionAdoptionRoutes[0].path,async request=>{
    const auth = await options.resolveAuth(request);
    const query = previewQuery.safeParse(request.query);
    if (!query.success) throw new ApiError("VALIDATION_FAILED","项目修订筛选或分页参数无效。");
    return database().transaction(async tx=>{
      const scope = await projectScope(tx,auth,request);
      const releaseId = (await tx.query<{id:string}>("select current_catalog_release_id as id from parameter_catalog.catalog_state where singleton")).rows[0]?.id ?? null;
      const page = releaseId ? await readReviewRows(tx,{scope,releaseId,after:query.data.after,search:query.data.search,limit:query.data.limit+1}) : [];
      await tx.query(writerRole);
      const items = await reviewItems(tx,scope,releaseId,page.slice(0,query.data.limit));
      return {status:200,body:{items,catalogReleaseId:releaseId,nextCursor:page.length>items.length ? items.at(-1)!.bindingId : null}};
    }).catch(mapConflict);
  });

  router.post(projectRevisionAdoptionRoutes[1].path,async request=>{
    const auth = await options.resolveAuth(request);
    const body = projectRevisionAdoptionApplyRequestSchema.safeParse(request.body);
    if (!body.success || !applyQuery.safeParse(request.query).success) throw new ApiError("VALIDATION_FAILED","请选择 1 至 100 项并提交完整的修订预览。");
    const {catalogReleaseId,targets} = body.data;
    const bindingIds = targets.map(target=>target.bindingId);
    if (new Set(bindingIds).size !== targets.length) throw new ApiError("VALIDATION_FAILED","请勿重复选择同一绑定。");
    const pins = targets.map(target=>({bindingId:target.bindingId,definitionId:target.definitionId,
      effectiveRevisionId:target.fromRevisionId,targetRevisionId:target.toRevisionId,
      currentValueId:target.currentValueId,sourcePinId:target.sourcePinId}));
    return database().transaction(async tx=>{
      const scope = await projectScope(tx,auth,request);
      if (!await lockUserById(tx,{organizationId:auth.organization.id,userId:scope.actorId})) throw new ApiError("FORBIDDEN","管理员账号当前不可用。");
      const rows = await readReviewRows(tx,{scope,releaseId:catalogReleaseId,ids:bindingIds,limit:targets.length});
      await tx.query(writerRole);
      const args = [scope.organizationId,scope.projectId,scope.actorId,catalogReleaseId,JSON.stringify(pins)];
      const receipt = await tx.query<{adopted:number|null}>("select parameter_catalog.reviewed_definition_adoption_receipt($1,$2,$3,$4,$5::jsonb) as adopted",args);
      const existing = receipt.rows[0]?.adopted;
      if (existing != null) return {status:200,body:{item:{adopted:existing,replayed:true}}};
      const checked = new Map((await reviewItems(tx,scope,catalogReleaseId,rows)).map(row=>[row.bindingId,row]));
      const blocked: Array<{ bindingId: string; message: string }> = [];
      for (const target of targets) {
        const row = checked.get(target.bindingId);
        if (!row || row.definitionId!==target.definitionId || row.currentValueId!==target.currentValueId ||
          row.fromRevisionId!==target.fromRevisionId || row.toRevisionId!==target.toRevisionId || row.sourcePinId!==target.sourcePinId) throw stale();
        if (row.blockReason) blocked.push({ bindingId: row.bindingId, message: row.blockReason });
      }
      if (blocked.length) throw new ApiError("CONFLICT", blocked[0]!.message, {
        reason: "project-definition-adoption-blocked", bindings: blocked,
      });
      const result = await tx.query<{adopted:number}>("select parameter_catalog.adopt_reviewed_project_definition_revisions($1,$2,$3,$4,$5::jsonb) as adopted",args);
      return {status:200,body:{item:{adopted:result.rows[0]!.adopted,replayed:false}}};
    }).catch(mapConflict);
  });
}
