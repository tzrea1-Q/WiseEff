export type ProjectDeletionPreview = {
  organizationId: string;
  projectId: string;
  projectName: string;
  generatedAt: string;
  /** A snapshot fingerprint, never an authorization to execute deletion. */
  stateDigest: string;
  executionAvailable: boolean;
  inventory: { key: string; label: string; count: number; disposition: "delete" | "detach" | "retain" }[];
  storage: { exclusiveObjects: number; sharedObjects: number; totalBytes: number };
  blockers: { code: string; count: number; message: string; action: string }[];
  notes: string[];
};

export type ProjectDeletionStatus = {
  projectId: string;
  stateDigest: string;
  database: "pending" | "deleted";
  objects: "pending" | "complete";
  pendingObjects: number;
  totalObjects?: number;
  phase?: "queued" | "checking" | "deleting" | "objects" | "failed";
  message?: string;
};

export function isProjectDeletionRunning(item: ProjectDeletionStatus) {
  return item.phase !== undefined && item.phase !== "failed";
}

export function projectDeletionStage(item: ProjectDeletionStatus) {
  switch (item.phase) {
    case "queued": return "等待执行";
    case "checking": return "核对删除范围";
    case "deleting": return "清理项目数据";
    case "objects": return "清理存储对象";
    case "failed": return "清理失败";
    default: return item.objects === "complete" ? "清理完成" : "待重试";
  }
}
