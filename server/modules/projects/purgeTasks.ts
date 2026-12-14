import { randomUUID } from "node:crypto";
import type { ProjectDeletionStatus } from "../../../src/domain/parameters/projectDeletionPreview";
import type { Database } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";

type Task = {
  project_id: string;
  digest: string;
  phase: NonNullable<ProjectDeletionStatus["phase"]>;
  total_objects: number | null;
  failure: string | null;
  expired: boolean;
};

// A task is a progress indicator, never an authorization or proof of deletion.
// The caller combines these rows only with administrator-checked receipts.
export async function readPurgeTasks(db: Database, org: string, projectId?: string) {
  return (await db.query<Task>(`select project_id,digest,phase,total_objects,failure,
      expires_at<=clock_timestamp() as expired from public.project_erasure_tasks
    where organization_id=$1 and ($2::text is null or project_id=$2)
    order by expires_at desc`, [org, projectId ?? null])).rows;
}

export function withTask(receipt: ProjectDeletionStatus | undefined, task?: Task): ProjectDeletionStatus | undefined {
  if (!task || receipt?.objects === "complete" || (receipt && receipt.stateDigest !== task.digest)) return receipt;
  const failed = task.expired || task.phase === "failed";
  return {
    ...receipt ?? { projectId: task.project_id, stateDigest: task.digest, database: "pending", objects: "pending", pendingObjects: 0 },
    phase: failed ? "failed" : receipt ? "objects" : task.phase === "objects" ? "deleting" : task.phase,
    totalObjects: task.total_objects ?? undefined,
    message: failed ? task.failure ?? "清理任务已中断，请核对当前状态。" : undefined
  };
}

export type PurgeProgress = {
  assertCurrent: (tx: Database) => Promise<void>;
  deleting: () => void;
  objects: (pending: number) => Promise<void>;
};

// Only the process holding the original trusted user invocation runs this
// attempt. A restart never replays a destructive confirmation from table data.
// After lease expiry an administrator can confirm anew or resume the receipt.
export async function startPurgeTask(db: Database, org: string, project: string, digest: string,
  run: (progress: PurgeProgress) => Promise<ProjectDeletionStatus>, read: () => Promise<ProjectDeletionStatus>) {
  const args = [org, project, randomUUID()];
  const claim = await db.query(`insert into public.project_erasure_tasks as t
    (organization_id,project_id,attempt,digest,phase,expires_at)
    values ($1,$2,$3,$4,'queued',clock_timestamp()+interval '30 seconds')
    on conflict (organization_id,project_id) do update set attempt=excluded.attempt,
      digest=excluded.digest,phase='queued',failure=null,total_objects=null,expires_at=excluded.expires_at
    where t.phase='failed' or t.expires_at<=clock_timestamp()`, [...args, digest]);
  if (!claim.rowCount) {
    const current = await read();
    if (current.stateDigest !== digest) throw new ApiError("CONFLICT", "已有不同的删除确认，请查看项目清理记录。");
    return current;
  }
  const ownsAttempt = async (phase: "checking" | "objects", count?: number) => {
    const result = await db.query(`update public.project_erasure_tasks set phase=$4,
      total_objects=coalesce(total_objects,$5), expires_at=clock_timestamp()+interval '6 minutes'
      where organization_id=$1 and project_id=$2 and attempt=$3 and expires_at>clock_timestamp()`,
    [...args, phase, count ?? null]);
    if (!result.rowCount) throw new ApiError("CONFLICT", "清理任务已过期。");
  };
  const execute = async () => {
    let failure: string | undefined;
    try {
      await ownsAttempt("checking");
      const result = await run({
        assertCurrent: async tx => {
          if (!(await tx.query(`select 1 from public.project_erasure_tasks
            where organization_id=$1 and project_id=$2 and attempt=$3 and expires_at>clock_timestamp()
            and phase<>'failed'`, args)).rowCount) throw new ApiError("CONFLICT", "清理任务已过期。");
        },
        // Never await another pool slot while holding the purge transaction.
        deleting: () => {
          void db.query(`update public.project_erasure_tasks set phase='deleting'
            where organization_id=$1 and project_id=$2 and attempt=$3 and phase='checking'`, args)
            .catch(() => { /* Cosmetic only. Receipt and expiry remain authoritative. */ });
        },
        objects: count => ownsAttempt("objects", count)
      });
      if (result.pendingObjects) failure = "部分存储对象未清理，可继续重试。";
    } catch (error) {
      failure = error instanceof ApiError && error.status < 500 ? error.message : "清理中断，请查看项目清理记录并核对状态。";
    }
    if (failure) {
      await db.query(`update public.project_erasure_tasks set phase='failed',failure=$4
        where organization_id=$1 and project_id=$2 and attempt=$3`, [...args, failure]);
    } else {
      await db.query("delete from public.project_erasure_tasks where organization_id=$1 and project_id=$2 and attempt=$3", args);
    }
  };
  setImmediate(() => void execute().catch(() => console.error("[project-erasure] Cannot persist task outcome.")));
  return read();
}
