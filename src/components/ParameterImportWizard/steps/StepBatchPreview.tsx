import { Button, Checkbox } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { useEffect, useRef, useState, type Dispatch } from "react";
import type { AppAction } from "@/application/state/appState";
import type { ParameterPageActions } from "@/app/routes";
import type { ParameterImportBatchDto, ParameterImportBatchItem } from "@/application/ports/ParameterRepository";
import { HorizontalDragScroll } from "@/components/HorizontalDragScroll";
import { isEligibleImportItem } from "@/application/parameters/import/isEligibleImportItem";
import { toSourceItems } from "@/application/parameters/import/toSourceItems";
import { buildImportReviewMetadata } from "@/application/parameters/import/buildImportReviewMetadata";
import { useImportPagination } from "./useImportPagination";
import type { ReviewedImportRow } from "@/application/parameters/import/types";

export type StepBatchPreviewProps = {
  targetProjectId: string;
  sourceName: string;
  reviewedRows: ReviewedImportRow[];
  parameterActions?: ParameterPageActions;
  dispatch: Dispatch<AppAction>;
  previewBatch: ParameterImportBatchDto | null;
  selectedItemIds: Set<string>;
  onPreviewBatchChange: (batch: ParameterImportBatchDto | null) => void;
  onSelectedItemIdsChange: (ids: Set<string>) => void;
  onBack: () => void;
  onNext: () => void;
};

const CLASSIFICATION_LABEL: Record<ParameterImportBatchItem["classification"], string> = {
  added: "新增",
  updated: "更新",
  unchanged: "不变",
  conflict: "冲突"
};

const RISK_LABEL: Record<ParameterImportBatchItem["risk"], string> = {
  High: "高",
  Medium: "中",
  Low: "低"
};

function formatPreviewValue(item: ParameterImportBatchItem): string {
  const current = item.currentValue?.trim();
  const recommended = item.recommendedValue?.trim();

  if (current && recommended && current !== recommended) {
    return `${current} → ${recommended}`;
  }

  return recommended || current || "—";
}

export function StepBatchPreview({
  targetProjectId,
  sourceName,
  reviewedRows,
  parameterActions,
  dispatch,
  previewBatch,
  selectedItemIds,
  onPreviewBatchChange,
  onSelectedItemIdsChange,
  onBack,
  onNext
}: StepBatchPreviewProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const previewRequestRef = useRef<ReturnType<ParameterPageActions["createImportPreview"]> | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function loadPreview() {
      if (previewBatch) return;
      if (!parameterActions) {
        setError("当前环境不支持创建导入预览。");
        return;
      }
      setLoading(true);
      setError("");
      try {
        const items = toSourceItems(reviewedRows);
        if (items.length === 0) {
          setError("没有可预览的导入项。请在上一步至少通过或确认一条记录。");
          return;
        }

        previewRequestRef.current ??= parameterActions.createImportPreview({
          projectId: targetProjectId,
          sourceName: sourceName || "手动粘贴",
          items,
          reviewMetadata: buildImportReviewMetadata(reviewedRows)
        });
        const result = await previewRequestRef.current;
        if (cancelled) {
          return;
        }
        if ("notification" in result) {
          if (!result.alreadyNotified) {
            dispatch({ type: "ADD_NOTIFICATION", message: result.notification });
          }
          setError(result.notification);
          return;
        }
        onPreviewBatchChange(result);
        onSelectedItemIdsChange(new Set(result.items.filter(isEligibleImportItem).map((item) => item.id)));
      } catch (caughtError) {
        if (!cancelled) {
          setError(caughtError instanceof Error ? caughtError.message : "创建导入预览失败。");
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    loadPreview();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fetch once when this step is entered
  }, []);

  const toggleItem = (itemId: string, checked: boolean) => {
    const next = new Set(selectedItemIds);
    if (checked) {
      next.add(itemId);
    } else {
      next.delete(itemId);
    }
    onSelectedItemIdsChange(next);
  };

  const firstConflict = previewBatch?.items.findIndex((item) => item.classification === "conflict") ?? -1;
  const { start, end, jumpToIssue, issueRef, pager } = useImportPagination(previewBatch?.items.length ?? 0, firstConflict);
  const hasEligibleSelection = Boolean(
    previewBatch?.items.some((item) => isEligibleImportItem(item) && selectedItemIds.has(item.id))
  );

  const eligibleItems = previewBatch?.items.filter(isEligibleImportItem) ?? [];
  const allEligibleSelected =
    eligibleItems.length > 0 && eligibleItems.every((item) => selectedItemIds.has(item.id));

  const toggleAllEligible = (checked: boolean) => {
    if (!previewBatch) {
      return;
    }
    if (checked) {
      onSelectedItemIdsChange(new Set(eligibleItems.map((item) => item.id)));
      return;
    }
    onSelectedItemIdsChange(new Set());
  };

  return (
    <DesignProvider><section className="parameter-import-wizard-step" aria-label="批次预览">
      {loading ? <p className="parameter-import-wizard-empty-hint">正在生成导入预览…</p> : null}

      {error ? (
        <p className="parameter-import-wizard-errors" role="alert">
          {error}
        </p>
      ) : null}

      {previewBatch ? (
        <>
          <dl className="parameter-import-wizard-summary">
            <div className="parameter-import-wizard-summary-item">
              <dt>新增</dt>
              <dd>{previewBatch.summary.added}</dd>
            </div>
            <div className="parameter-import-wizard-summary-item">
              <dt>更新</dt>
              <dd>{previewBatch.summary.updated}</dd>
            </div>
            <div className="parameter-import-wizard-summary-item">
              <dt>不变</dt>
              <dd>{previewBatch.summary.unchanged}</dd>
            </div>
            <div className="parameter-import-wizard-summary-item">
              <dt>冲突</dt>
              <dd>{previewBatch.summary.conflict}</dd>
            </div>
            <div className="parameter-import-wizard-summary-item">
              <dt>高风险</dt>
              <dd>{previewBatch.summary.highRisk}</dd>
            </div>
          </dl>

          {previewBatch.summary.conflict > 0 ? (
            <p role="status" className="parameter-import-wizard-empty-hint">
              冲突条目不能应用。请返回逐行核对，检查目标参数与来源；仍有冲突时，请管理员核对项目绑定后重新预览。
            </p>
          ) : null}

          {pager && (
            <div className="parameter-import-wizard-progress">
              全选涵盖所有页，已选 {selectedItemIds.size} 项。
              {jumpToIssue && (
                <Button {...actionStyle("ghost")} htmlType="button" onClick={jumpToIssue}>
                  定位首个冲突
                </Button>
              )}
            </div>
          )}
          {pager}

          <HorizontalDragScroll className="parameter-import-preview-table-wrap">
            <table className="import-review-diff-table parameter-import-preview-table" aria-label="预览条目">
              <thead>
                <tr>
                  <th scope="col" className="parameter-import-preview-table__select">
                    <Checkbox
                      aria-label="全选可应用条目"
                      checked={allEligibleSelected}
                      indeterminate={hasEligibleSelection && !allEligibleSelected}
                      disabled={eligibleItems.length === 0}
                      onChange={(event) => toggleAllEligible(event.target.checked)}
                    />
                  </th>
                  <th scope="col">参数名</th>
                  <th scope="col">模块</th>
                  <th scope="col">导入值</th>
                  <th scope="col">变更类型</th>
                  <th scope="col">风险</th>
                </tr>
              </thead>
              <tbody>
                {previewBatch.items.slice(start, end).map((item, index) => {
                  const eligible = isEligibleImportItem(item);
                  return (
                    <tr
                      key={item.id}
                      tabIndex={start + index === firstConflict ? -1 : undefined}
                      ref={start + index === firstConflict ? issueRef : undefined}
                      className={eligible ? "parameter-import-preview-row" : "parameter-import-preview-row parameter-import-preview-row--disabled"}
                    >
                      <td className="parameter-import-preview-table__select">
                        <Checkbox
                          aria-label={`选择 ${item.name}`}
                          checked={selectedItemIds.has(item.id)}
                          disabled={!eligible}
                          onChange={(event) => toggleItem(item.id, event.target.checked)}
                        />
                      </td>
                      <td>
                        <strong className="parameter-import-preview-table__name">{item.name}</strong>
                      </td>
                      <td>{item.module || "—"}</td>
                      <td className="parameter-import-preview-table__value"><pre className="parameter-value-content" aria-label={`${item.name} 完整导入值`} tabIndex={0 /* eslint-disable-line jsx-a11y/no-noninteractive-tabindex -- Complete import values support keyboard scrolling. */}>{formatPreviewValue(item)}</pre></td>
                      <td>
                        <span className="import-review-status-badge">{CLASSIFICATION_LABEL[item.classification]}</span>
                      </td>
                      <td>
                        <span className="parameter-import-preview-table__risk">{RISK_LABEL[item.risk]}</span>
                        {item.riskFlag ? <span className="import-review-badge-new">高风险</span> : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </HorizontalDragScroll>
        </>
      ) : null}

      <div className="dialog-actions">
        <Button {...actionStyle("outline")} htmlType="button" onClick={onBack}>
          上一步
        </Button>
        <Button {...actionStyle("primary")} htmlType="button" disabled={loading || Boolean(error) || !hasEligibleSelection} onClick={onNext}>
          下一步
        </Button>
      </div>
    </section></DesignProvider>
  );
}
