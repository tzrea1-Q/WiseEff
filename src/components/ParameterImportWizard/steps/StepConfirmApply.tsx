import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { useState, type Dispatch } from "react";
import type { AppAction } from "@/application/state/appState";
import type { ParameterPageActions } from "@/app/routes";
import type { ParameterImportBatchDto } from "@/application/ports/ParameterRepository";
import type { Project } from "@/domain/prototype/types";
import { buildImportReviewMetadata } from "@/application/parameters/import/buildImportReviewMetadata";
import type { ReviewedImportRow } from "@/application/parameters/import/types";
import { useProjectPath } from "@/components/common/ProjectTree";

export type StepConfirmApplyProps = {
  project?: Project;
  sourceName: string;
  previewBatch: ParameterImportBatchDto | null;
  selectedItemIds: Set<string>;
  reviewedRows: ReviewedImportRow[];
  parameterActions?: ParameterPageActions;
  dispatch: Dispatch<AppAction>;
  onBack: () => void;
  onApplied: () => void;
  onCompleted?: () => void;
  onNavigate: (path: string) => void;
  /** Lets the wizard shell block closing while the apply request is in flight. */
  onPendingChange?: (pending: boolean) => void;
};

export function StepConfirmApply({
  project,
  sourceName,
  previewBatch,
  selectedItemIds,
  reviewedRows,
  parameterActions,
  dispatch,
  onBack,
  onApplied,
  onCompleted,
  onNavigate,
  onPendingChange
}: StepConfirmApplyProps) {
  const projectPath = useProjectPath();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<ParameterImportBatchDto | null>(null);
  const stagesDrafts = previewBatch?.items.some((item) => item.baseRevisionId !== undefined) ?? false;

  const updatePending = (next: boolean) => {
    setPending(next);
    onPendingChange?.(next);
  };

  const handleApply = async () => {
    if (pending || receipt) return;
    if (!previewBatch || !parameterActions) {
      setError("导入预览不可用，请返回上一步重新生成。");
      return;
    }
    updatePending(true);
    setError("");
    try {
      const result = await parameterActions.applyImportBatch({
        batchId: previewBatch.id,
        selectedItemIds: Array.from(selectedItemIds),
        reviewMetadata: buildImportReviewMetadata(reviewedRows)
      });
      if (result && "notification" in result) {
        if (!result.alreadyNotified) {
          dispatch({ type: "ADD_NOTIFICATION", message: result.notification });
        }
        setError(result.notification);
        return;
      }
      dispatch({ type: "ADD_NOTIFICATION", message: result?.status === "staged"
        ? `已暂存 ${result.summary.staged ?? 0} 条待提交草稿；当前值和源文件未改变，请提交审核后生效。`
        : "批量导入已应用。" });
      setReceipt(result && "items" in result ? result : { ...previewBatch, status: "applied" });
      onCompleted?.();
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : "应用导入批次失败。");
    } finally {
      updatePending(false);
    }
  };

  if (receipt) return (
    <DesignProvider><section className="parameter-import-wizard-step" aria-label="导入处理回执">
      <div role="status">
        <h3>{receipt.status === "staged" ? "草稿已暂存" : "导入已应用"}</h3>
        <p>{receipt.status === "staged"
          ? `已暂存 ${receipt.summary.staged ?? selectedItemIds.size} 条待提交草稿。当前值和源文件尚未改变，请到项目参数工作台填写原因并提交审核。`
          : "本次导入已完成。"}</p>
      </div>
      <p>目标项目：{project?.name ?? receipt.projectId} · 批次：<code>{receipt.id}</code></p>
      <ul aria-label="本次选择的参数">{receipt.items.filter((item) => selectedItemIds.has(item.id)).map((item) => <li key={item.id}>{item.name}</li>)}</ul>
      <div className="dialog-actions">
        <Button {...actionStyle("outline")} htmlType="button" onClick={onApplied}>完成</Button>
        {receipt.status === "staged" ? <Button {...actionStyle("primary")} htmlType="button" onClick={() => onNavigate(`/parameters?project=${encodeURIComponent(receipt.projectId)}`)}>查看草稿并继续提交审核</Button> : null}
      </div>
    </section></DesignProvider>
  );

  return (
    <DesignProvider><section className="parameter-import-wizard-step" aria-label={stagesDrafts ? "确认暂存待提交" : "确认应用"}>
      <dl className="parameter-import-wizard-summary">
        <div className="parameter-import-wizard-summary-item">
          <dt>目标项目</dt>
          <dd>{project ? `${projectPath(project.id, project.name, project.platformNames)}（${project.code}）` : "—"}</dd>
        </div>
        <div className="parameter-import-wizard-summary-item">
          <dt>导入来源</dt>
          <dd>{sourceName || "手动粘贴"}</dd>
        </div>
        <div className="parameter-import-wizard-summary-item">
          <dt>新增</dt>
          <dd>{previewBatch?.summary.added ?? 0}</dd>
        </div>
        <div className="parameter-import-wizard-summary-item">
          <dt>更新</dt>
          <dd>{previewBatch?.summary.updated ?? 0}</dd>
        </div>
        <div className="parameter-import-wizard-summary-item">
          <dt>不变</dt>
          <dd>{previewBatch?.summary.unchanged ?? 0}</dd>
        </div>
        <div className="parameter-import-wizard-summary-item">
          <dt>冲突</dt>
          <dd>{previewBatch?.summary.conflict ?? 0}</dd>
        </div>
        <div className="parameter-import-wizard-summary-item">
          <dt>高风险</dt>
          <dd>{previewBatch?.summary.highRisk ?? 0}</dd>
        </div>
        <div className="parameter-import-wizard-summary-item">
          <dt>已选择</dt>
          <dd>{selectedItemIds.size}</dd>
        </div>
      </dl>

      {stagesDrafts ? <p>本次仅暂存待提交草稿，不改变当前值或源文件。提交并通过审核后才会生效。</p> : null}
      {error ? (
        <p className="parameter-import-wizard-errors" role="alert">
          {error}
        </p>
      ) : null}

      <div className="dialog-actions">
        <Button {...actionStyle("outline")} htmlType="button" onClick={onBack} disabled={pending}>
          上一步
        </Button>
        <Button {...actionStyle("primary")} htmlType="button" disabled={pending || !previewBatch} onClick={handleApply}>
          {stagesDrafts ? "暂存待提交" : "确认应用"}
        </Button>
      </div>
    </section></DesignProvider>
  );
}
