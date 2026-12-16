import { Button, Empty } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { useMemo, useState } from "react";
import { historicalIdentityLabel } from "@/domain/identity/historicalAttribution";
import { Archive, ArchiveRestore, Download, ExternalLink, History, Pencil, Send, Trash2, Upload } from "lucide-react";

import { formatKnowledgePageLabel } from "@/domain/knowledge/citations";
import { renderMarkdownPreview } from "@/domain/knowledge/markdown";
import type { KnowledgeCapability } from "@/domain/knowledge/rules";
import { canArchive, canEditContent, canPublish, canRestore } from "@/domain/knowledge/rules";
import type { KnowledgeEntry } from "@/domain/knowledge/types";
import { presentError, presentErrorMessage } from "@/infrastructure/http/presentError";
import { ModalDialog } from "@/components/common/ModalDialog";
import { KnowledgeExtractionBadge, KnowledgeOriginBadge, KnowledgeStatusBadge, KnowledgeTagList } from "./badges";
import { KnowledgeParameterReferenceChips } from "./KnowledgeParameterReferenceChips";
import { VISIBLE_WORKFLOWS, type WorkflowId } from "@/domain/workflowDiscovery";

export type KnowledgeEntryDetailDialogProps = {
  visibleWorkflows?: readonly WorkflowId[];
  open: boolean;
  entry: KnowledgeEntry | null;
  citation?: { page: number | null; historical: boolean; openPage: () => Promise<void> };
  capability: KnowledgeCapability;
  onEdit: (entry: KnowledgeEntry) => void;
  onReplaceFile: (entry: KnowledgeEntry) => void;
  onShowRevisions: (entry: KnowledgeEntry) => void;
  onPublish: (entry: KnowledgeEntry) => Promise<void>;
  onArchive: (entry: KnowledgeEntry) => Promise<void>;
  onRestore: (entry: KnowledgeEntry) => Promise<void>;
  onDownloadFile: (entry: KnowledgeEntry) => Promise<void>;
  onRequestDelete?: (entry: KnowledgeEntry) => void;
  /** Deep link only for an exact canonical Definition identity. */
  onOpenDefinition?: (definitionId: string) => void;
  /** Router navigation for distillation source links; absent hides them. */
  onNavigate?: (path: string) => void;
  onClose: () => void;
};

function formatDateTime(value: string | null) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(value));
}

function formatSize(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

export function KnowledgeEntryDetailDialog({
  visibleWorkflows = VISIBLE_WORKFLOWS,
  open,
  entry,
  citation,
  capability,
  onEdit,
  onReplaceFile,
  onShowRevisions,
  onPublish,
  onArchive,
  onRestore,
  onDownloadFile,
  onRequestDelete,
  onOpenDefinition,
  onNavigate,
  onClose
}: KnowledgeEntryDetailDialogProps) {
  const [pendingAction, setPendingAction] = useState<"publish" | "archive" | "restore" | "download" | "open-page" | null>(null);
  const [error, setError] = useState("");
  const markdown = entry?.contentMarkdown;
  const previewHtml = useMemo(
    () => (markdown ? renderMarkdownPreview(markdown) : ""),
    [markdown]
  );

  if (!entry) {
    return null;
  }

  const runAction = async (kind: "publish" | "archive" | "restore" | "download" | "open-page", action: () => Promise<void>) => {
    setPendingAction(kind);
    setError("");
    try {
      await action();
    } catch (actionError) {
      setError(presentError(actionError, kind === "open-page" ? "打开引用页失败，请稍后重试。" : "操作失败，请稍后重试。"));
    } finally {
      setPendingAction(null);
    }
  };

  return (
    <DesignProvider><ModalDialog
      open={open}
      onDismiss={onClose}
      className="knowledge-detail-dialog flex max-h-[min(880px,calc(100dvh-48px))] w-[min(880px,calc(100vw-48px))] flex-col gap-4 overflow-hidden rounded-xl bg-card p-5 shadow-xl"
      backdropClassName="knowledge-modal-backdrop"
      describedBy
    >
      {({ titleId, descriptionId }) => (
        <>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 id={titleId} className="flex flex-wrap items-center gap-2 text-base font-semibold text-foreground">
                <span className="truncate">{entry.title}</span>
                <KnowledgeStatusBadge status={entry.status} />
                <KnowledgeOriginBadge origin={entry.origin} />
              </h2>
              <p id={descriptionId} className="mt-1 text-xs text-muted-foreground">
                修订 #{entry.headRevisionNumber} ·{" "}
                {historicalIdentityLabel(entry.historicalAttribution?.actors.created_by_user_id)} 创建 · 更新于 {formatDateTime(entry.updatedAt)}
                {entry.status === "published" ? ` · 发布于 ${formatDateTime(entry.publishedAt)}` : ""}
                {entry.status === "archived" ? ` · 归档于 ${formatDateTime(entry.archivedAt)}` : ""}
              </p>
              <div className="mt-2">
                <KnowledgeTagList tags={entry.tags} />
              </div>
              {entry.parameterReferences.length > 0 ? (
                <div className="mt-2" aria-label="关联参数定义" data-testid="knowledge-parameter-references">
                  <KnowledgeParameterReferenceChips
                    references={entry.parameterReferences}
                    onOpenDefinition={onOpenDefinition}
                  />
                </div>
              ) : null}
              {entry.sourceLogDeleted || entry.sourceLogId || entry.sourceReloadRunId ? (
                <div className="mt-2 flex flex-wrap items-center gap-2" aria-label="蒸馏来源">
                  {entry.sourceLogDeleted ? <span className="text-xs text-muted-foreground">来源已删除</span> : entry.sourceLogId ? onNavigate && visibleWorkflows.includes("log-analysis") ? (
                    <Button {...actionStyle("link", "sm")} htmlType="button"
                      className="h-auto px-0 text-xs"
                      onClick={() => onNavigate(`/logs?logId=${encodeURIComponent(entry.sourceLogId!)}`)}
                    >
                      <ExternalLink size={14} aria-hidden="true" />
                      查看日志分析
                    </Button>
                  ) : <span className="text-xs text-muted-foreground">来源：日志分析</span> : null}
                  {entry.sourceReloadRunId ? onNavigate && visibleWorkflows.includes("debugging") ? (
                    <Button {...actionStyle("link", "sm")} htmlType="button"
                      className="h-auto px-0 text-xs"
                      onClick={() => onNavigate(`/dts-reload?runId=${encodeURIComponent(entry.sourceReloadRunId!)}`)}
                    >
                      <ExternalLink size={14} aria-hidden="true" />
                      查看重载运行
                    </Button>
                  ) : <span className="text-xs text-muted-foreground">来源：重载运行</span> : null}
                </div>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 border-b border-border pb-3">
            {canEditContent(entry, capability) ? (
              <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={() => onEdit(entry)}>
                <Pencil size={14} aria-hidden="true" />
                {entry.contentForm === "markdown" ? "编辑" : "关联参数定义"}
              </Button>
            ) : null}
            {canEditContent(entry, capability) && entry.contentForm === "file" ? (
              <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={() => onReplaceFile(entry)}>
                <Upload size={14} aria-hidden="true" />
                编辑
              </Button>
            ) : null}
            <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={() => onShowRevisions(entry)}>
              <History size={14} aria-hidden="true" />
              修订历史
            </Button>
            {canPublish(entry, capability) ? (
              <Button {...actionStyle("primary", "sm")} htmlType="button"
                disabled={pendingAction !== null}
                aria-busy={pendingAction === "publish" || undefined}
                onClick={() => void runAction("publish", () => onPublish(entry))}
              >
                <Send size={14} aria-hidden="true" />
                发布
              </Button>
            ) : null}
            {canArchive(entry, capability) ? (
              <Button {...actionStyle("outline", "sm")} htmlType="button"
                disabled={pendingAction !== null}
                aria-busy={pendingAction === "archive" || undefined}
                onClick={() => void runAction("archive", () => onArchive(entry))}
              >
                <Archive size={14} aria-hidden="true" />
                归档
              </Button>
            ) : null}
            {canRestore(entry, capability) ? (
              <Button {...actionStyle("outline", "sm")} htmlType="button"
                disabled={pendingAction !== null}
                aria-busy={pendingAction === "restore" || undefined}
                onClick={() => void runAction("restore", () => onRestore(entry))}
              >
                <ArchiveRestore size={14} aria-hidden="true" />
                恢复为已发布
              </Button>
            ) : null}
            {onRequestDelete ? (
              <Button {...actionStyle("destructive", "sm")} htmlType="button" disabled={pendingAction !== null} onClick={() => onRequestDelete(entry)}>
                <Trash2 size={14} aria-hidden="true" />
                彻底删除
              </Button>
            ) : null}
          </div>

          {error ? (
            <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}

          <div className="min-h-0 flex-1 overflow-auto">
            {citation?.historical ? <p className="mb-3 text-sm text-muted-foreground">引用的是历史修订</p> : null}
            {citation?.page && entry.contentForm === "file" ? (
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <span className="text-sm text-foreground">引用位置：{formatKnowledgePageLabel(citation.page)}</span>
                <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={pendingAction !== null} onClick={() => void runAction("open-page", citation.openPage)}>
                  打开{formatKnowledgePageLabel(citation.page)}
                </Button>
              </div>
            ) : null}
            {entry.contentForm === "markdown" ? (
              <div
                aria-label="条目内容"
                role="region"
                className="knowledge-markdown-preview text-sm leading-relaxed"
                dangerouslySetInnerHTML={{ __html: previewHtml || "<p class='text-muted-foreground'>（空内容）</p>" }}
              />
            ) : entry.file ? (
              <div className="flex flex-col gap-3 rounded-md border border-border bg-muted/20 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm text-foreground">{entry.file.fileName}</span>
                  <span className="text-xs text-muted-foreground">
                    {entry.file.contentType} · {formatSize(entry.file.sizeBytes)}
                  </span>
                  <KnowledgeExtractionBadge status={entry.file.extractionStatus} error={entry.file.extractionError} />
                </div>
                {entry.file.extractionStatus === "failed" ? (
                  <p className="rounded-md bg-[var(--warning-soft)] px-3 py-2 text-xs text-[var(--warning)]">
                    不可检索：{presentErrorMessage(entry.file.extractionError, "服务暂时不可用，请稍后重试。").replace(/。$/, "")}。请替换为包含可提取文本的文件，成功提取并发布后才能参与检索。
                  </p>
                ) : null}
                {entry.file.extractionStatus === "succeeded" ? (
                  <p className="text-xs text-muted-foreground">正文已提取；条目发布后可通过全文检索命中。</p>
                ) : null}
                <div>
                  <Button {...actionStyle("outline", "sm")} htmlType="button"
                    disabled={pendingAction !== null}
                    aria-busy={pendingAction === "download" || undefined}
                    onClick={() => void runAction("download", () => onDownloadFile(entry))}
                  >
                    <Download size={14} aria-hidden="true" />
                    下载文件
                  </Button>
                </div>
              </div>
            ) : (
              <Empty image={<Download />} styles={{ image: { height: 24 } }} description="该条目没有文件内容。" />
            )}
          </div>

          <div className="flex justify-end">
            <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={onClose}>
              关闭
            </Button>
          </div>
        </>
      )}
    </ModalDialog></DesignProvider>
  );
}
