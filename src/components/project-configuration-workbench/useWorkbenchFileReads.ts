import { useEffect, useMemo, useState } from "react";
import type {
  ParameterFileRepository,
  ParameterFileSourceWorkflow,
  ProjectParameterFile,
  ProjectParameterFileVersion
} from "@/application/ports/ParameterFileRepository";
import { presentError } from "@/infrastructure/http/presentError";

type FileReadScope = {
  repository: Pick<ParameterFileRepository, "listVersions" | "getSourceWorkflow">;
  principal: string;
  projectId: string;
  configSetId: string | undefined;
  refresh: number;
};

const emptyVersions: ProjectParameterFileVersion[] = [];

export function useWorkbenchFileVersions({
  repository, principal, projectId, configSetId, fileId, versionId, refresh
}: FileReadScope & { fileId: string | null; versionId: string | null }) {
  // Key on the file and the committed snapshot, not the inspector tab or the
  // selected member object, which is reconstructed for each URL change.
  const request = useMemo(() => fileId ? {
    repository, principal, projectId, configSetId, fileId, versionId, refresh
  } : null, [repository, principal, projectId, configSetId, fileId, versionId, refresh]);
  const [result, setResult] = useState<{
    request: NonNullable<typeof request>; versions: ProjectParameterFileVersion[]; error: string;
  }>();
  useEffect(() => {
    if (!request) return;
    let active = true;
    void request.repository.listVersions(request.projectId, request.fileId)
      .then(items => {
        if (active) setResult({ request, error: "",
          versions: [...items].sort((a, b) => b.versionNumber - a.versionNumber) });
      })
      .catch((cause: unknown) => {
        if (active) setResult({ request, versions: emptyVersions,
          error: presentError(cause, "版本历史加载失败，请稍后重试。") });
      });
    return () => { active = false; };
  }, [request]);
  const current = result?.request === request ? result : undefined;
  return { fileVersions: current?.versions ?? emptyVersions,
    versionsLoading: Boolean(request && !current), versionsError: current?.error ?? "" };
}

type WorkflowSnapshot = {
  sourceWorkflowsByFileId: Record<string, ParameterFileSourceWorkflow>;
  sourceWorkflowErrorsByFileId: Record<string, string>;
};

const emptySnapshot: WorkflowSnapshot = { sourceWorkflowsByFileId: {}, sourceWorkflowErrorsByFileId: {} };
const workflowConcurrency = 4;

export function useWorkbenchSourceWorkflows({
  repository, principal, projectId, configSetId, files, waiting, refresh, membersRetry, memberVersions
}: FileReadScope & {
  files: ProjectParameterFile[];
  waiting: boolean;
  membersRetry: number;
  memberVersions: string;
}) {
  const request = useMemo(() => waiting || !files.length ? null : {
    repository, principal, projectId, configSetId, refresh, membersRetry, memberVersions,
    ids: [...new Set(files.map(file => file.id))]
  }, [waiting, files, repository, principal, projectId, configSetId, refresh, membersRetry, memberVersions]);
  const [result, setResult] = useState<{ request: NonNullable<typeof request>; snapshot: WorkflowSnapshot }>();

  useEffect(() => {
    if (!request) return;
    let active = true;
    // Publish a complete proof snapshot only. A slow or failed file must never
    // expose another file's previous proof while protected controls are mounted.
    const workflows: WorkflowSnapshot["sourceWorkflowsByFileId"] = Object.create(null);
    const errors: WorkflowSnapshot["sourceWorkflowErrorsByFileId"] = Object.create(null);
    const queue = request.ids.values();
    const read = async () => {
      for (const fileId of queue) {
        if (!active) return;
        try {
          workflows[fileId] = await request.repository.getSourceWorkflow(request.projectId, fileId);
        } catch (cause: unknown) {
          errors[fileId] = presentError(cause, "来源工作流加载失败，已禁用受保护操作。");
        }
      }
    };
    void Promise.all(Array.from({ length: Math.min(request.ids.length, workflowConcurrency) }, read))
      .then(() => {
        if (active) setResult({ request, snapshot: {
          sourceWorkflowsByFileId: workflows, sourceWorkflowErrorsByFileId: errors
        } });
      });
    return () => { active = false; };
  }, [request]);

  const current = result?.request === request ? result.snapshot : undefined;
  return { ...(current ?? emptySnapshot), sourceWorkflowLoading: waiting || Boolean(request && !current) };
}
