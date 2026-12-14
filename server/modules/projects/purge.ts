import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import type { Database } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import type { AuthContext } from "../auth/types";
import { assertTrustedInvocationContext, type TrustedInvocationContext } from "../auth/trustedInvocation";
import { asAuditTx, writeTrustedAuditEventInTx } from "../audit/auditedWrite";
import type { ObjectStore } from "../logs/objectStore";
import type { ProjectDeletionStatus } from "../../../src/domain/parameters/projectDeletionPreview";
import { readProjectDeletionPreview } from "./deletionPreview";
import { readPurgeTasks, startPurgeTask, withTask, type PurgeProgress } from "./purgeTasks";
import { parameterOrganizationId, withParameterAccess, type ParameterScopeContext } from "../parameters/operatingScope";

type Receipt = { digest: string; pending: string[] };
function requireCurrentAdministrator(error: unknown): never {
  if (error instanceof pg.DatabaseError && error.code === "42501") throw new ApiError("FORBIDDEN", "需要本组织当前有效的管理员权限。");
  throw error;
}
async function receipt(db: Database, auth: AuthContext, projectId: string, context: ParameterScopeContext = {}) {
  return (await db.query<{ item: Receipt | null }>("select parameter_catalog.read_project_erasure($1,$2,$3) as item",
    [parameterOrganizationId(auth, context), projectId, auth.user.id]).catch(requireCurrentAdministrator)).rows[0]?.item ?? null;
}
const status = (projectId: string, item: Receipt): ProjectDeletionStatus => ({ projectId, stateDigest: item.digest, database: "deleted",
  objects: item.pending.length ? "pending" : "complete", pendingObjects: item.pending.length });

/** Reusing a display code creates a new project, never the erased identity. */
export async function resolveProjectCreateId(db: Database, auth: AuthContext, proposedId: string, explicitId: boolean, context: ParameterScopeContext = {}) {
  if (!await receipt(db, auth, proposedId, context)) return proposedId;
  if (explicitId) throw new ApiError("CONFLICT", "此项目 ID 已永久删除。请不指定 ID 创建新项目，项目代号可以复用。", { reason: "project-id-erased" });
  return `${proposedId}-${randomUUID()}`;
}

export async function projectDeletionStatus(db: Database, auth: AuthContext, projectId: string): Promise<ProjectDeletionStatus> {
  const [task] = await readPurgeTasks(db, parameterOrganizationId(auth), projectId);
  const item = await receipt(db, auth, projectId);
  const result = withTask(item ? status(projectId, item) : undefined, task);
  if (!result) throw new ApiError("NOT_FOUND", "项目尚未彻底删除。", { projectId });
  return result;
}

export async function listProjectDeletions(db: Database, auth: AuthContext): Promise<ProjectDeletionStatus[]> {
  const tasks = await readPurgeTasks(db, parameterOrganizationId(auth));
  const rows = (await db.query<{ project_id: string; digest: string; pending: string[] }>(
    "select * from parameter_catalog.list_project_erasures($1,$2)", [parameterOrganizationId(auth), auth.user.id]).catch(requireCurrentAdministrator)).rows;
  const completed = new Map(rows.map(row => [row.project_id, status(row.project_id, row)]));
  const active = tasks.map(task => {
    const item = withTask(completed.get(task.project_id), task)!;
    completed.delete(task.project_id);
    return item;
  });
  return [...active, ...completed.values()];
}

export async function purgeProject(db: Database, invocation: TrustedInvocationContext, projectId: string, stateDigest: string,
  requestId: string, store?: ObjectStore, background = false): Promise<ProjectDeletionStatus> {
  const trusted = assertTrustedInvocationContext(invocation);
  if (trusted.initiator !== "user") throw new ApiError("FORBIDDEN", "项目彻底删除必须由管理员本人确认。");
  const auth = withParameterAccess(trusted.principal, trusted);
  if (background) {
    const org = parameterOrganizationId(auth);
    const previous = await receipt(db, auth, projectId);
    if (previous && previous.digest !== stateDigest) throw new ApiError("CONFLICT", "删除确认与原请求不一致，请读取删除状态。");
    if (previous && !previous.pending.length) return status(projectId, previous);
    if (!previous && !(await db.query("select 1 from public.projects where organization_id=$1 and id=$2", [org, projectId])).rowCount) {
      throw new ApiError("NOT_FOUND", "未找到项目。");
    }
    return startPurgeTask(db, org, projectId, stateDigest,
      progress => executePurge(db, auth, trusted, projectId, stateDigest, requestId, store, progress),
      () => projectDeletionStatus(db, auth, projectId));
  }
  return executePurge(db, auth, trusted, projectId, stateDigest, requestId, store);
}

async function executePurge(db: Database, auth: AuthContext, trusted: TrustedInvocationContext, projectId: string,
  stateDigest: string, requestId: string, store?: ObjectStore, progress?: PurgeProgress) {
  const values = [parameterOrganizationId(auth), projectId, auth.user.id];
  try {
    await db.transaction(async tx => {
      const deadline = performance.now() + 300_000;
      const armTimeout = async () => {
        const remaining = Math.floor(deadline - performance.now());
        if (remaining <= 0) throw new ApiError("CONFLICT", "项目清理超时，已取消删除。", { reason: "project-purge-timeout" });
        await tx.query("select set_config('statement_timeout',$1,true)", [String(remaining)]);
      };
      await armTimeout();
      await progress?.assertCurrent(tx);
      await tx.query("select parameter_catalog.lock_project_erasure($1,$2,$3)", values);
      const previous = await receipt(tx, auth, projectId);
      if (previous) {
        if (previous.digest !== stateDigest) throw new ApiError("CONFLICT", "删除确认与原请求不一致，请读取删除状态。", { reason: "project-purge-retry-mismatch" });
        return;
      }
      const exclusive = new Set<string>();
      const preview = await readProjectDeletionPreview({
        async query<Row>(sql: string, params?: unknown[]) {
          await armTimeout();
          return tx.query<Row>(sql, params);
        }
      }, parameterOrganizationId(auth), projectId, auth.user.id, exclusive);
      if (preview.stateDigest !== stateDigest) throw new ApiError("CONFLICT", "项目数据已变化，请刷新删除影响预览后确认。", { reason: "project-purge-preview-stale" });
      if (preview.blockers.length) throw new ApiError("CONFLICT", "项目仍有未完成的工作，请先处理后刷新。", { reason: "project-purge-blocked", blockers: preview.blockers });
      progress?.deleting();
      await progress?.assertCurrent(tx);
      await armTimeout();
      await tx.query("select parameter_catalog.purge_project($1,$2,$3,$4)", [...values, stateDigest]);
      await armTimeout();
      // No global lock over storage metadata. If an external reference vanished
      // during deletion, never expand the set the administrator confirmed.
      const committed = await receipt(tx, auth, projectId);
      if (!committed || committed.digest !== stateDigest ||
        committed.pending.some(key => !exclusive.has(createHash("sha256").update(key).digest("hex")))) {
        throw new ApiError("CONFLICT", "项目存储引用已变化，请刷新删除影响预览后确认。", { reason: "project-purge-preview-stale" });
      }
      await writeTrustedAuditEventInTx(asAuditTx(tx), { invocation: trusted, projectId: null,
        app: "parameter-admin", kind: "project-purged", action: "永久清理项目专属数据", severity: "High",
        targetType: "project", targetId: projectId, traceId: requestId,
        metadata: { stateDigest, inventory: preview.inventory, exclusiveObjects: preview.storage.exclusiveObjects,
          sharedObjectsRetained: preview.storage.sharedObjects,
          deletedEvidenceCounts: Object.fromEntries(preview.inventory.filter(row =>
            ["offline-archives", "deployment-evidence", "deployment-targets", "device-residue", "plane-disposal"].includes(row.key)).map(row => [row.key, row.count])) } });
      await armTimeout();
      await progress?.assertCurrent(tx);
    });
    // Commit a bounded prefix, including successes preceding a failed delete.
    // The next attempt reloads the receipt and rechecks every shared reference.
    let item = await receipt(db, auth, projectId);
    if (!item) throw new ApiError("INTERNAL_ERROR", "项目清理回执不可用。");
    while (item.pending.length) {
      await progress?.objects(item.pending.length);
      const proceed = await db.transaction(async tx => {
        await tx.query("set local statement_timeout='20s'");
        await tx.query("set local wiseeff.project_erasure_batch='16'");
        await progress?.assertCurrent(tx);
        await tx.query("select parameter_catalog.lock_project_erasure($1,$2,$3)", values);
        const current = await receipt(tx, auth, projectId);
        if (!current || current.digest !== stateDigest) throw new ApiError("CONFLICT", "清理回执已变化。");
        const batchStart = performance.now();
        for (const key of current.pending.slice(0, 16)) {
          const referenced = (await tx.query<{ referenced: boolean }>(
            "select parameter_catalog.definition_erasure_object_is_referenced('plane',$1) as referenced", [key])).rows[0]?.referenced;
          if (referenced === false) {
            if (!store?.delete) return false;
            try { await store.delete(key, AbortSignal.timeout(15_000)); } catch { return false; }
          } else if (referenced !== true) return false;
          await tx.query("select parameter_catalog.finish_project_erasure_object($1,$2,$3,$4)", [...values, key]);
          if (performance.now() - batchStart >= 2_000) break;
        }
        return true;
      });
      item = await receipt(db, auth, projectId);
      if (!item) throw new ApiError("INTERNAL_ERROR", "项目清理回执不可用。");
      if (!proceed) break;
    }
    return status(projectId, item);
  } catch (error) {
    if (error instanceof pg.DatabaseError) {
      if (error.code === "57014") throw new ApiError("CONFLICT", "项目清理超时或已取消，请核对清理记录。", { reason: "project-purge-timeout" });
      if (error.code === "42501") throw new ApiError("FORBIDDEN", "需要本组织当前有效的管理员权限。");
      if (["40001", "40P01", "55P03", "PCA05"].includes(error.code ?? "")) throw new ApiError("CONFLICT", "项目正在更新，请刷新预览后重试。", { reason: "project-purge-busy" });
      if (error.code === "55000") {
        if (error.constraint === "platform_config_delete_protected" || error.message === "Platform config.dts is read-only") {
          throw new ApiError("CONFLICT", "项目内的 config.dts 副本受只读保护，项目删除已回滚。请联系运维检查项目清理权限，无需删除共享平台版本。",
            { reason: "project-purge-platform-config-protected" });
        }
        throw new ApiError("CONFLICT", "数据保护规则阻止了项目清理，请联系运维检查清理记录。", { reason: "project-purge-protected-data" });
      }
      if (error.code === "23503") throw new ApiError("CONFLICT", "项目仍有关联的保留数据，请先处理后刷新。", { reason: "project-purge-retained-reference" });
    }
    throw error;
  }
}
