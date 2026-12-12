import { useEffect, useState } from "react";
import type { ApiClient } from "@/infrastructure/http/apiClient";
import { readDtsProgress, type DtsProgress } from "@/infrastructure/http/canonicalMemberAdditionClient";

const stageLabels = new Map([
  ["prepare", "准备配置来源"], ["resolve", "解析设备树"], ["permissions", "核对节点权限"],
  ["parameters", "校验参数"], ["base", "编译基础设备树"], ["overlay", "编译产品覆盖层"],
  ["merge", "合并设备树"], ["structure", "校验合并后的结构"], ["cache", "复用校验结果"],
  ["sources", "读取源码文件"], ["files", "保存源码文件"], ["nodes", "建立节点索引"], ["evidence", "生成审核依据"],
  ["bindings", "绑定项目参数"], ["commit", "提交配置修订"], ["checks", "核对定版条件"]
]);

type Props = {
  client: ApiClient;
  projectId: string;
  configSetId: string;
  progressId: string;
  label: string;
};

/** Only mount while the operation is pending. Status reads never retry the operation. */
export function WorkbenchDtsProgress({ client, projectId, configSetId, progressId, label }: Props) {
  const [progress, setProgress] = useState<DtsProgress | null>(null);
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const startedAt = Date.now();
    const clock = setInterval(() => setElapsed(Date.now() - startedAt), 1000);
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (!document.hidden) {
        try {
          const item = await readDtsProgress(client, projectId, configSetId, progressId, controller.signal);
          if (!controller.signal.aborted) setProgress(item);
        } catch {
          // A failed status read says nothing about the pending write.
          if (!controller.signal.aborted) setProgress(null);
        }
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, 2000);
    };
    timer = setTimeout(poll, 1200);
    return () => { controller.abort(); clearTimeout(timer); clearInterval(clock); };
  }, [client, configSetId, progressId, projectId]);

  return <div className="workbench-dts-progress">
    <span role="status">{progress && stageLabels.get(progress.stage) || label}…</span>
    <span role="timer">
      {progress?.completed != null && progress.total != null && progress.total > 0
        ? `${progress.completed} / ${progress.total} · ` : null}
      已用 {Math.floor(Math.max(progress?.elapsedMs ?? 0, elapsed) / 1000)} 秒
    </span>
  </div>;
}
