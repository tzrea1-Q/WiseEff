import { Button, Checkbox, Input, Pagination } from "antd";
import { actionStyle } from "@/components/design-system/actionStyle";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { useId, useState, useLayoutEffect, useRef, type ComponentRef } from "react";

import type {
  ParameterFileRepository,
  ParameterFileSourceWorkflow,
  ParameterFileSyncConflict
} from "@/application/ports/ParameterFileRepository";
import type { SessionDraftRow } from "@/application/project-configuration/sessionDrafts";
import type { StagedStructuredDraft, StructuredEditRecoveryStatus } from "@/application/project-configuration/structuredEditSession";
import { WorkbenchConflictArbitrationDock } from "./WorkbenchConflictArbitrationDock";
import { ReviewProvenance } from "@/features/parameter-review/ReviewProvenance";
import { parseDtsValue } from "@/domain/parameter-topology/parseDtsValue";

function draftSummary(row: SessionDraftRow): string {
  if (row.present === false) return "将删除属性";
  try {
    const before = parseDtsValue(row.propertyName, row.beforeRawText).value;
    const after = parseDtsValue(row.propertyName, row.rawText).value;
    const items = (value: typeof before): string[] | null => value.kind === "strings" ? value.values
      : value.kind === "cells" ? value.groups.flat().map((cell) => cell.kind === "integer" ? cell.value : `&${cell.label}`)
        : value.kind === "bytes" ? value.values.map(String) : null;
    const left = items(before); const right = items(after);
    if (left && right && Math.max(left.length, right.length) > 3) {
      const unit = "项";
      return left.length === right.length ? `${right.filter((value, index) => value !== left[index]).length} ${unit}取值变更`
        : `原 ${left.length} ${unit} → 新 ${right.length} ${unit}`;
    }
  } catch { /* Incomplete input stays available in the editor. */ }
  const text = `${row.beforeRawText || "空值"} → ${row.rawText || "空值"}`;
  return text.length > 120 ? `${text.slice(0, 117)}…` : text;
}

export type WorkbenchTaskDockProps = {
  tasksOpen: boolean;
  onTasksOpenChange: (open: boolean) => void;
  sessionDraftRows: SessionDraftRow[];
  storageError?: string;
  onLocateDraft?: (row: SessionDraftRow) => void;
  syncEvidence: string;
  canonicalSyncCheck: boolean;
  exportEvidence: string;
  onDismissOperationResults?: () => void;
  syncConflicts: ParameterFileSyncConflict[];
  autoLocateConflicts?: boolean;
  showConflictArbitration?: boolean;
  draftRecoveryStatus: StructuredEditRecoveryStatus;
  getDraftCopyText: () => string | null;
  onReconfirmStaleDrafts: () => void;
  selectedDraftKeys: ReadonlySet<string>;
  criticalSelectionLocked?: boolean;
  onToggleDraftKey: (key: string) => void;
  onDiscardDraft?: (key: string) => void;
  onDiscardAllDrafts?: () => void;
  submitReason: string;
  onSubmitReasonChange: (value: string) => void;
  canEdit: boolean;
  onSubmitSelected: () => void;
  submittingEdits: boolean;
  validateStatus: string;
  submitStatus: string;
  stagedDrafts: StagedStructuredDraft[];
  onSubmitReview: () => void;
  submitError: string;
  projectId: string;
  fileRepository: ParameterFileRepository;
  sourceWorkflowByFileId: Readonly<Record<string, ParameterFileSourceWorkflow | null>>;
  sourceWorkflowLoading: boolean;
  onConflictsChange: (next: ParameterFileSyncConflict[]) => void;
  onLocateConflict: (conflict: ParameterFileSyncConflict) => void;
};

export function WorkbenchTaskDock({
  tasksOpen,
  onTasksOpenChange,
  sessionDraftRows,
  storageError = "",
  onLocateDraft,
  syncEvidence,
  exportEvidence,
  onDismissOperationResults,
  syncConflicts,
  autoLocateConflicts = true,
  showConflictArbitration = true,
  draftRecoveryStatus,
  getDraftCopyText,
  onReconfirmStaleDrafts,
  selectedDraftKeys,
  criticalSelectionLocked = false,
  onToggleDraftKey,
  onDiscardDraft,
  onDiscardAllDrafts,
  submitReason,
  onSubmitReasonChange,
  canEdit,
  onSubmitSelected,
  submittingEdits,
  validateStatus,
  submitStatus,
  stagedDrafts,
  onSubmitReview,
  submitError,
  projectId,
  fileRepository,
  sourceWorkflowByFileId,
  sourceWorkflowLoading,
  onConflictsChange,
  onLocateConflict
}: WorkbenchTaskDockProps) {
  const reasonId = useId();
  const saveError = criticalSelectionLocked
    ? "所选变更包含安全关键节点，你的角色没有修改它的权限。请取消勾选相关变更后再保存。"
    : submitError;
  const [requestedPage, setPage] = useState(1);
  const listRef = useRef<HTMLUListElement>(null);
  const pendingError = useRef<number | null>(null);
  const pageSize = 50;
  const page = Math.max(1, Math.min(requestedPage, Math.ceil(sessionDraftRows.length / pageSize)));
  const start = (page - 1) * pageSize;
  function focusError(index: number) {
    const row = listRef.current?.children[index % pageSize];
    row?.querySelector<HTMLElement>('[role="alert"]')?.focus();
    row?.scrollIntoView?.({ block: "nearest" });
  }
  useLayoutEffect(() => {
    if (pendingError.current === null) return;
    focusError(pendingError.current);
    pendingError.current = null;
  }, [page]);
  const invalidCount = sessionDraftRows.filter((row) => row.valid === false).length;
  const hasEvidence = Boolean(syncEvidence || exportEvidence);
  const hasTasks = Boolean(sessionDraftRows.length || stagedDrafts.length || syncConflicts.length || hasEvidence ||
    validateStatus || submitStatus || submitError);
  if (!hasTasks) return null;

  return (
    <DesignProvider><footer className={tasksOpen ? "configuration-workbench__tasks is-open" : "configuration-workbench__tasks"}>
      <Button {...actionStyle("outline")} htmlType="button" className="configuration-workbench__task-toggle"
        aria-label="任务"
        aria-expanded={tasksOpen}
        onClick={() => onTasksOpenChange(!tasksOpen)}
      >
        {sessionDraftRows.length > 0 ? <span>
          本轮更改 <strong>{sessionDraftRows.length}</strong>
        </span> : null}
        {invalidCount > 0 ? <span>
          校验问题 <strong>{invalidCount}</strong>
        </span> : null}
        {syncConflicts.length > 0 ? <span>
          冲突 <strong>{syncConflicts.length}</strong>
        </span> : null}
        {stagedDrafts.length > 0 ? <span>待提交审核 <strong>{stagedDrafts.length}</strong></span> : null}
        {hasEvidence ? <span>操作结果</span> : null}
        <span>{tasksOpen ? "收起" : "展开任务"}</span>
      </Button>
      {tasksOpen ? (
        <div role="region" aria-label="配置任务" className="configuration-workbench__task-content">
        <div className="configuration-workbench__task-panel">
          {storageError ? <p role="alert">{storageError}</p> : null}
          {sessionDraftRows.length > 0 ? (
            <>
              <div className="configuration-workbench__task-actions">
                <strong>未提交变更</strong>
                {onDiscardAllDrafts && sessionDraftRows.length > 1 ? <Button {...actionStyle("outline")} htmlType="button" disabled={submittingEdits} onClick={onDiscardAllDrafts}>全部撤销</Button> : null}
              </div>
              {draftRecoveryStatus === "stale-base" ? (
                <StaleDraftActions key={projectId} getDraftCopyText={getDraftCopyText} onReconfirmStaleDrafts={onReconfirmStaleDrafts} />
              ) : null}
              {sessionDraftRows.length > pageSize ? (
                <nav className="configuration-workbench__task-actions" aria-label="会话变更分页">
                  <Pagination size="small" current={page} pageSize={pageSize} total={sessionDraftRows.length}
                    showSizeChanger={false} showLessItems onChange={setPage} />
                  <span aria-live="polite">第 {start + 1}–{Math.min(start + pageSize, sessionDraftRows.length)} 项，共 {sessionDraftRows.length} 项</span>
                  {invalidCount ? <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={() => {
                    const next = sessionDraftRows.findIndex((row, index) => index >= start + pageSize && row.valid === false);
                    const index = next < 0 ? sessionDraftRows.findIndex(row => row.valid === false) : next;
                    const targetPage = Math.floor(index / pageSize) + 1;
                    if (targetPage === page) focusError(index);
                    else {
                      pendingError.current = index;
                      setPage(targetPage);
                    }
                  }}>查看有误的页</Button> : null}
                </nav>
              ) : null}
              <ul ref={listRef} className="configuration-workbench__session-changes" aria-label="会话变更列表">
                {sessionDraftRows.slice(start, start + pageSize).map((row, index) => {
                  const issue = row.error || (row.valid === false ? "输入待修正" : null);
                  const issueId = `${reasonId}-error-${start + index}`;
                  const checked = selectedDraftKeys.has(row.key);
                  return (
                    <li key={row.key}>
                      <div className="configuration-workbench__change-summary">
                        <Checkbox
                          aria-describedby={issue ? issueId : undefined}
                          checked={checked}
                          disabled={submittingEdits}
                          data-property-identity={row.identity}
                          aria-label={`${row.nodePath}/${row.propertyName}`}
                          onChange={() => onToggleDraftKey(row.key)}
                        >
                          <span>
                            <code>
                              {row.nodePath}/{row.propertyName}
                            </code>
                            {!issue ? <small>{draftSummary(row)}</small> : null}
                          </span>
                        </Checkbox>
                        {issue ? <p id={issueId} role="alert" tabIndex={-1}>{issue}</p> : null}
                      </div>
                      {onLocateDraft ? <Button {...actionStyle("outline")} htmlType="button" aria-label={`编辑 ${row.nodePath}/${row.propertyName}`} onClick={() => onLocateDraft(row)}>{row.valid === false ? "定位错误" : "继续编辑"}</Button> : null}
                      {onDiscardDraft ? <Button {...actionStyle("outline")} htmlType="button" disabled={submittingEdits} aria-label={`撤销 ${row.nodePath}/${row.propertyName}`} onClick={() => onDiscardDraft(row.key)}>撤销</Button> : null}
                    </li>
                  );
                })}
              </ul>
              <label htmlFor={reasonId} className="configuration-workbench__reason">
                <span>变更原因</span>
                <Input.TextArea id={reasonId}
                  aria-label="变更原因"
                  value={submitReason}
                  onChange={(event) => onSubmitReasonChange(event.target.value)}
                  rows={2}
                  disabled={!canEdit || submittingEdits}
                />
              </label>

            </>
          ) : null}
          {validateStatus ? <p role="status">{validateStatus}</p> : null}
          {submitStatus && stagedDrafts.length === 0 ? <p role="status">{submitStatus}</p> : null}
          {stagedDrafts.length > 0 ? (
            <section aria-label="待审核草稿回执">
              <p>已保存 {stagedDrafts.length} 项待审核草稿，当前值未变。提交审核并获通过后生效。</p>
              <ReviewProvenance entries={[{ label: "待审核草稿", value: stagedDrafts }]} />
              <Button {...actionStyle("primary")} htmlType="button" onClick={onSubmitReview}>前往提交审核</Button>
            </section>
          ) : null}
          {saveError ? <p id={`${reasonId}-submit-error`} role="alert">{saveError}</p> : null}
          {hasEvidence ? <div className="configuration-workbench__task-actions">
            <strong>操作结果</strong>
            {onDismissOperationResults ? <Button {...actionStyle("outline")} htmlType="button" onClick={onDismissOperationResults}>关闭操作结果</Button> : null}
          </div> : null}
          {syncEvidence ? <p role="status">{syncEvidence}</p> : null}
          {exportEvidence ? <p role="status">{exportEvidence}</p> : null}
          {showConflictArbitration && syncConflicts.length > 0 ? (
            <WorkbenchConflictArbitrationDock
              projectId={projectId}
              repository={fileRepository}
              conflicts={syncConflicts}
              autoLocate={autoLocateConflicts}
              sourceWorkflowByFileId={sourceWorkflowByFileId}
              sourceWorkflowLoading={sourceWorkflowLoading}
              onConflictsChange={onConflictsChange}
              onQueueEmpty={() => onTasksOpenChange(false)}
              onLocateConflict={onLocateConflict}
            />
          ) : null}
        </div>
      {sessionDraftRows.length > 0 ? (
              <div className="configuration-workbench__task-actions configuration-workbench__submit-actions">
                <Button {...actionStyle("primary")} htmlType="button"
                  onClick={() => void onSubmitSelected()}
                  aria-describedby={saveError ? `${reasonId}-submit-error` : undefined}
                  disabled={
                    !canEdit ||
                    criticalSelectionLocked ||
                    submittingEdits ||
                    selectedDraftKeys.size === 0 ||
                    draftRecoveryStatus === "stale-base"
                  }
                >
                  {submittingEdits ? "保存中…" : `保存为待审核草稿（${selectedDraftKeys.size}）`}
                </Button>
              </div>
      ) : null}
        </div>
      ) : null}
    </footer></DesignProvider>
  );
}

function StaleDraftActions({ getDraftCopyText, onReconfirmStaleDrafts }: Pick<WorkbenchTaskDockProps, "getDraftCopyText" | "onReconfirmStaleDrafts">) {
  const [copy, setCopy] = useState<{ fallback?: string } | null>(null);
  const field = useRef<ComponentRef<typeof Input.TextArea>>(null);
  useLayoutEffect(() => {
    if (copy?.fallback) field.current?.focus({ cursor: "all" });
  }, [copy]);

  async function copyDrafts() {
    const text = getDraftCopyText();
    if (!text) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setCopy({});
        return;
      }
    } catch {
      // The browser may deny clipboard access. Show a selectable snapshot.
    }
    setCopy({ fallback: text });
  }

  return <div className="configuration-workbench__stale-draft">
    <p role="status">基线版本已变更。请先基于当前基线继续编辑，保存时会自动校验。草稿仍可检查与复制。</p>
    <div className="configuration-workbench__task-actions">
      <Button {...actionStyle("outline")} htmlType="button" onClick={() => void copyDrafts()}>复制草稿</Button>
      <Button {...actionStyle("primary")} htmlType="button" onClick={onReconfirmStaleDrafts}>基于当前基线继续编辑</Button>
    </div>
    {copy?.fallback ? <Input.TextArea ref={field} aria-label="待复制的草稿文本" readOnly value={copy.fallback} rows={3} /> : null}
    {copy ? <p role="status">{copy.fallback ? "请使用系统复制快捷键复制已选中的草稿文本。" : "草稿已复制到剪贴板。"}</p> : null}
  </div>;
}
