import { Button, Empty } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { knowledgeEntryHref } from "@/domain/knowledge/citations";
import { historicalIdentityLabel } from "@/domain/identity/historicalAttribution";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DatabaseZap, ExternalLink, RefreshCw, BookOpen } from "lucide-react";

import type { KnowledgeRepository, UpdateKnowledgeInput } from "@/application/ports/KnowledgeRepository";
import type { KnowledgeCapability } from "@/domain/knowledge/rules";
import { canGovernEntry } from "@/domain/knowledge/rules";
import type { KnowledgeEntry, KnowledgeIndexHealth, KnowledgeIndexStatusItem } from "@/domain/knowledge/types";
import {
  knowledgeContentFormLabels,
  knowledgeIndexStateLabels,
  knowledgeRetrievalModeLabels,
  knowledgeStatusLabels
} from "@/domain/knowledge/types";
import { AdminListPage } from "@/components/layout/AdminListPage";
import { ViewSwitch } from "@/components/ui/view-switch";
import { TabPanel } from "@/components/ui/tab-panel";
import { useCollectionTab } from "@/hooks/useCollectionTab";
import { PageInsightBar, type Column } from "@/components/admin";
import { presentError, presentErrorMessage } from "@/infrastructure/http/presentError";
import { useScopeKey } from "@/hooks/useScopeKey";
import { KnowledgeTagList, KnowledgeUnsearchableBadge } from "./badges";
import { KnowledgeEntryEditorDialog, type KnowledgeParameterReferencePicker } from "./KnowledgeEntryEditorDialog";
import { KnowledgeFileUploadDialog } from "./KnowledgeFileUploadDialog";
import { withOrganizationScope } from "@/infrastructure/http/organizationScope";

const collectionTabs = ["drafts", "index", "archived"] as const;

export type KnowledgeAdminPageProps = {
  repository: KnowledgeRepository;
  organizationId?: string;
  capability: KnowledgeCapability;
  searchArchivedDefinitions?: KnowledgeParameterReferencePicker["search"];
  /** Opens review deep links (/knowledge?entryId=… and /logs?logId=…). */
  onNavigate?: (path: string) => void;
};

function formatDateTime(value: string | null) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(value));
}

function useGovernanceQuery<T>(initial: T, read: (() => Promise<T>) | null, failure: string) {
  const [data, setData] = useState(initial);
  const [loading, setLoading] = useState(Boolean(read));
  const [error, setError] = useState("");
  const latest = useRef<AbortController | null>(null);
  const load = useCallback(() => {
    if (!read) return;
    latest.current?.abort();
    const request = new AbortController();
    latest.current = request;
    return read().then((result) => {
      if (!request.signal.aborted) setData(result);
    }).catch((cause: unknown) => {
      if (!request.signal.aborted) setError(presentError(cause, failure));
    }).finally(() => {
      if (!request.signal.aborted) setLoading(false);
    });
  }, [failure, read]);

  useEffect(() => {
    void load();
    return () => latest.current?.abort();
  }, [load]);

  const reload = () => {
    if (!read) return;
    setLoading(true);
    setError("");
    return load();
  };
  return { data, setData, loading, error, setError, reload };
}

/**
 * Knowledge governance: the agent-draft publish queue (review, publish,
 * archive-reject), archived-entry management, manage-gated hard delete, and
 * retrieval index health (per-entry status, retry, rebuild-all).
 */
export function KnowledgeAdminPage(props: KnowledgeAdminPageProps) {
  const scope = useScopeKey(props.repository, props.organizationId, props.capability.userId);
  return <KnowledgeGovernance key={JSON.stringify([scope, props.capability.canManage])} {...props} />;
}

function KnowledgeGovernance({ repository, capability, onNavigate, organizationId, searchArchivedDefinitions }: KnowledgeAdminPageProps) {
  const canManage = capability.canManage;
  const [collection, selectCollection] = useCollectionTab(collectionTabs, "drafts");
  const readArchived = useCallback(async () => (await repository.list({ status: "archived" })).items, [repository]);
  const readDrafts = useCallback(async () => (await repository.list({ status: "draft", sourceType: "agent" })).items, [repository]);
  const readHealth = useCallback(() => repository.getIndexHealth(), [repository]);
  const { data: rows, setData: setRows, loading, error: errorMessage, setError: setErrorMessage, reload: loadArchived } =
    useGovernanceQuery<KnowledgeEntry[]>([], readArchived, "已归档条目加载失败，请稍后重试。");
  const { data: agentDrafts, setData: setAgentDrafts, loading: agentDraftsLoading, error: agentDraftError, setError: setAgentDraftError, reload: loadAgentDrafts } =
    useGovernanceQuery<KnowledgeEntry[]>([], readDrafts, "小泽草稿加载失败，请稍后重试。");
  const { data: indexHealth, loading: indexLoading, error: indexError, setError: setIndexError, reload: loadIndexHealth } =
    useGovernanceQuery<KnowledgeIndexHealth | null>(null, canManage ? readHealth : null, "索引健康加载失败，请稍后重试。");
  const [restorePendingId, setRestorePendingId] = useState<string | null>(null);
  const [indexActionPendingId, setIndexActionPendingId] = useState<string | null>(null);
  const [rebuildPending, setRebuildPending] = useState(false);
  const [rebuildNotice, setRebuildNotice] = useState("");
  const [rescanPending, setRescanPending] = useState(false);
  const [agentActionPendingId, setAgentActionPendingId] = useState<string | null>(null);
  const [editingEntry, setEditingEntry] = useState<KnowledgeEntry | null>(null);
  const [correctingEntry, setCorrectingEntry] = useState<KnowledgeEntry | null>(null);

  const updateArchivedReferences = (updated: KnowledgeEntry) => {
    setRows((current) => current.map((entry) => entry.id === updated.id ? updated : entry));
    return updated.parameterReferences;
  };
  const archivedReferencePicker: KnowledgeParameterReferencePicker | undefined =
    canManage && searchArchivedDefinitions ? {
      search: searchArchivedDefinitions,
      onAdd: async (entryId, definitionId) => updateArchivedReferences(await repository.addDefinitionReference(entryId, definitionId)),
      onRemove: async (entryId, reference) => reference.kind === "definition"
        ? updateArchivedReferences(await repository.removeDefinitionReference(entryId, reference.definitionId))
        : correctingEntry?.parameterReferences ?? []
    } : undefined;

  const archivedCount = useMemo(() => rows.length, [rows]);
  const knowledgeNextStep = <Button {...actionStyle("outline", "sm")} href={withOrganizationScope("/knowledge", organizationId)}>前往知识库</Button>;

  const publishAgentDraft = async (entry: KnowledgeEntry) => {
    setAgentActionPendingId(entry.id);
    setAgentDraftError("");
    try {
      await repository.publish(entry.id);
      setAgentDrafts((current) => current.filter((item) => item.id !== entry.id));
    } catch (error) {
      setAgentDraftError(presentError(error, "发布失败，请稍后重试。"));
    } finally {
      setAgentActionPendingId(null);
    }
  };

  const rejectAgentDraft = async (entry: KnowledgeEntry) => {
    await repository.rejectAgentDraft(entry.id);
    setAgentDrafts((current) => current.filter((item) => item.id !== entry.id));
    await loadArchived();
  };

  const agentDraftColumns: Column<KnowledgeEntry>[] = [
    {
      key: "title",
      header: "草稿",
      render: (entry) => (
        <div className="min-w-0">
          <p className="truncate font-medium text-foreground">{entry.title}</p>
          <p className="text-xs text-muted-foreground">创建人 {historicalIdentityLabel(entry.historicalAttribution?.actors.created_by_user_id)} · 修订 #{entry.headRevisionNumber}</p>
        </div>
      ),
      sortAccessor: (entry) => entry.title
    },
    {
      key: "session",
      header: "会话来源",
      render: (entry) => (
        <span className="block max-w-44 truncate text-xs text-muted-foreground" title={entry.sourceSessionId ?? undefined}>
          {entry.sourceSessionId ?? "—"}
        </span>
      ),
      widthClass: "w-40"
    },
    {
      key: "sourceLog",
      header: "来源分析",
      render: (entry) =>
        entry.sourceLogDeleted ? <span className="text-xs text-muted-foreground">来源已删除</span> : entry.sourceLogId ? (
          <Button {...actionStyle("link", "sm")} htmlType="button"
            className="h-auto px-0 text-xs"
            onClick={() => onNavigate?.(`/logs?logId=${encodeURIComponent(entry.sourceLogId!)}`)}
          >
            <ExternalLink size={14} aria-hidden="true" />
            查看日志分析
          </Button>
        ) : entry.sourceReloadRunId ? (
          <Button {...actionStyle("link", "sm")} htmlType="button"
            className="h-auto px-0 text-xs"
            onClick={() => onNavigate?.(`/dts-reload?runId=${encodeURIComponent(entry.sourceReloadRunId!)}`)}
          >
            <ExternalLink size={14} aria-hidden="true" />
            查看重载运行
          </Button>
        ) : (
          <span className="text-xs text-muted-foreground">—</span>
        ),
      widthClass: "w-32"
    },
    {
      key: "createdAt",
      header: "创建时间",
      render: (entry) => <span className="text-xs text-muted-foreground">{formatDateTime(entry.createdAt)}</span>,
      sortAccessor: (entry) => entry.createdAt,
      widthClass: "w-28"
    }
  ];

  const restoreEntry = async (entry: KnowledgeEntry) => {
    setRestorePendingId(entry.id);
    setErrorMessage("");
    try {
      await repository.restore(entry.id);
      setRows((current) => current.filter((item) => item.id !== entry.id));
    } catch (error) {
      setErrorMessage(presentError(error, "恢复失败，请稍后重试。"));
    } finally {
      setRestorePendingId(null);
    }
  };

  const deleteEntry = async (entry: KnowledgeEntry) => {
    await repository.hardDelete(entry.id);
    setRows((current) => current.filter((item) => item.id !== entry.id));
    setAgentDrafts((current) => current.filter((item) => item.id !== entry.id));
  };

  const saveEntry = async (input: Omit<UpdateKnowledgeInput, "expectedHeadRevisionNumber">) => {
    if (!editingEntry) return;
    const updated = await repository.update(editingEntry.id, { ...input, expectedHeadRevisionNumber: editingEntry.headRevisionNumber });
    setRows((current) => current.map((item) => item.id === updated.id ? updated : item));
    setAgentDrafts((current) => current.map((item) => item.id === updated.id ? updated : item));
  };

  const retryIndex = async (item: KnowledgeIndexStatusItem) => {
    setIndexActionPendingId(item.entryId);
    setIndexError("");
    try {
      await repository.retryEntryIndex(item.entryId);
      await loadIndexHealth();
    } catch (error) {
      setIndexError(presentError(error, "重试入队失败，请稍后重试。"));
    } finally {
      setIndexActionPendingId(null);
    }
  };

  const rebuildIndex = async () => {
    setRebuildPending(true);
    setIndexError("");
    setRebuildNotice("");
    try {
      const result = await repository.rebuildIndex();
      setRebuildNotice(`已重新入队 ${result.enqueued} 条已发布条目，索引由后台任务逐条重建。`);
      await loadIndexHealth();
    } catch (error) {
      setIndexError(presentError(error, "全量重建入队失败，请稍后重试。"));
    } finally {
      setRebuildPending(false);
    }
  };

  const rescanReferenceSuggestions = async () => {
    setRescanPending(true);
    setIndexError("");
    setRebuildNotice("");
    try {
      const result = await repository.rescanReferenceSuggestions();
      setRebuildNotice(`已发起 ${result.enqueued} 条未归档条目的后台建议检测，保留已接受和已忽略的决定。`);
      await loadIndexHealth();
    } catch (error) {
      setIndexError(presentError(error, "发起建议关联检测失败，请稍后重试。"));
    } finally {
      setRescanPending(false);
    }
  };

  const indexStateTone: Record<KnowledgeIndexStatusItem["status"], string> = {
    pending: "bg-[var(--warning-soft)] text-[var(--warning)]",
    processing: "bg-[var(--info-soft)] text-[var(--info)]",
    succeeded: "bg-[var(--success-soft)] text-[var(--success)]",
    failed: "bg-[var(--danger-soft)] text-[var(--danger)]"
  };

  const indexColumns: Column<KnowledgeIndexStatusItem>[] = [
    {
      key: "title",
      header: "条目",
      render: (item) => (
        <div className="min-w-0">
          <p className="truncate font-medium text-foreground">{item.title}</p>
          {item.entryStatus === "published" && (item.status === "succeeded" || item.status === "failed") && item.chunkCount === 0 ? (
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <KnowledgeUnsearchableBadge />
              <span className="text-xs text-[var(--warning)]">无已索引分块，请检查文件是否包含可提取文本并替换文件。</span>
            </div>
          ) : null}
          <p className="text-xs text-muted-foreground">
            {knowledgeStatusLabels[item.entryStatus]}
            {item.indexedRevisionNumber !== null ? ` · 已索引修订 #${item.indexedRevisionNumber}` : ""}
          </p>
        </div>
      ),
      sortAccessor: (item) => item.title
    },
    {
      key: "status",
      header: "索引状态",
      render: (item) => (
        <span
          data-index-status={item.status}
          className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${indexStateTone[item.status]}`}
        >
          {knowledgeIndexStateLabels[item.status]}
        </span>
      ),
      sortAccessor: (item) => item.status,
      widthClass: "w-24"
    },
    {
      key: "chunks",
      header: "分块",
      render: (item) => (
        <span className="text-xs text-muted-foreground">
          {item.chunkCount}
          {item.embeddedChunkCount > 0 ? `（向量 ${item.embeddedChunkCount}）` : ""}
        </span>
      ),
      widthClass: "w-24"
    },
    {
      key: "error",
      header: "失败原因",
      render: (item) =>
        item.error ? (
          <span className="block max-w-72 truncate text-xs text-destructive" title={presentErrorMessage(item.error, "服务暂时不可用，请稍后重试。")}>
            {presentErrorMessage(item.error, "索引失败，请稍后重试或联系管理员。")}
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">—</span>
        )
    },
    {
      key: "updatedAt",
      header: "更新时间",
      render: (item) => <span className="text-xs text-muted-foreground">{formatDateTime(item.updatedAt)}</span>,
      sortAccessor: (item) => item.updatedAt,
      widthClass: "w-28"
    }
  ];

  const columns: Column<KnowledgeEntry>[] = [
    {
      key: "title",
      header: "标题",
      render: (entry) => (
        <div className="min-w-0">
          <p className="truncate font-medium text-foreground">{entry.title}</p>
          <p className="text-xs text-muted-foreground">修订 #{entry.headRevisionNumber} · {historicalIdentityLabel(entry.historicalAttribution?.actors.created_by_user_id)}</p>
        </div>
      ),
      sortAccessor: (entry) => entry.title
    },
    {
      key: "contentForm",
      header: "形式",
      render: (entry) => (
        <span className="text-xs text-muted-foreground">{knowledgeContentFormLabels[entry.contentForm]}</span>
      ),
      widthClass: "w-20"
    },
    {
      key: "tags",
      header: "标签",
      render: (entry) => <KnowledgeTagList tags={entry.tags} />
    },
    {
      key: "archivedAt",
      header: "归档时间",
      render: (entry) => <span className="text-xs text-muted-foreground">{formatDateTime(entry.archivedAt)}</span>,
      sortAccessor: (entry) => entry.archivedAt ?? "",
      widthClass: "w-28"
    }
  ];

  return (
    <DesignProvider>
    <div className="knowledge-admin-page flex flex-col gap-5">
      <PageInsightBar
        variant={agentDrafts.length > 0 ? "warn" : "info"}
        headline={`待审阅小泽草稿 ${agentDrafts.length} 条 · 已归档 ${archivedCount} 条`}
        actions={[]}
      />

      <ViewSwitch variant="tabs" ariaLabel="知识治理集合" value={collection} onValueChange={selectCollection}
        items={[
          { value: "drafts", label: "小泽草稿", id: "knowledge-tab-drafts", panelId: "knowledge-panel-drafts" },
          { value: "index", label: "检索索引健康", id: "knowledge-tab-index", panelId: "knowledge-panel-index" },
          { value: "archived", label: "已归档条目", id: "knowledge-tab-archived", panelId: "knowledge-panel-archived" }
        ]} />
      <TabPanel id={`knowledge-panel-${collection}`} aria-labelledby={`knowledge-tab-${collection}`}>
        {collection === "drafts" ? (
          <AdminListPage label="小泽草稿" headerContent={<></>}
            headerActions={<Button {...actionStyle("primary", "sm")} htmlType="button" onClick={() => void loadAgentDrafts()} disabled={agentDraftsLoading} aria-busy={agentDraftsLoading || undefined}><RefreshCw size={14} aria-hidden="true" />刷新</Button>}
            filterBar={<p className="text-sm text-muted-foreground">知识编辑者可发布自己负责的草稿，知识管理员可发布任意草稿。拒绝后归档。</p>}
            notice={agentDraftError ? <p role="alert" className="text-destructive">{agentDraftError}</p> : null}
            table={{ "aria-label": "小泽知识草稿", rows: agentDrafts, rowKey: (entry) => entry.id, columns: agentDraftColumns, pageSize: 10, emptyState: <Empty className="section-empty" image={<BookOpen />} styles={{ image: { height: 24 } }} description={agentDraftsLoading ? "正在加载小泽草稿…" : "暂无待审阅的小泽知识草稿。"}>{knowledgeNextStep}</Empty> }}
            rowActions={(entry) => ({
              label: entry.title,
              primaryAction: { id: "review", label: "审阅", onSelect: () => onNavigate?.(knowledgeEntryHref({ entryId: entry.id })) },
              items: [
                { id: "edit", label: "编辑", disabled: !canGovernEntry(entry, capability), onSelect: () => setEditingEntry(entry) },
                { id: "publish", label: "发布", disabled: !canGovernEntry(entry, capability) || agentActionPendingId !== null, onSelect: () => publishAgentDraft(entry) },
                { id: "reject", label: "拒绝归档", disabled: !canGovernEntry(entry, capability) || agentActionPendingId !== null, destructive: true,
                  confirmation: { title: `拒绝并归档「${entry.title}」`, description: "该小泽草稿将被归档，不会发布进入检索。归档后可在「已归档条目」标签中查看；操作会写入审计记录。", confirmLabel: "拒绝归档" },
                  onSelect: () => rejectAgentDraft(entry) },
                ...(canManage ? [{ id: "delete", label: "彻底删除", destructive: true as const,
                  confirmation: { title: `彻底删除「${entry.title}」`, description: `将永久删除该条目及其全部 ${entry.headRevisionNumber} 个修订，不可恢复。存储中的原始文件保留。删除会写入审计记录。`, confirmLabel: "彻底删除" },
                  onSelect: () => deleteEntry(entry) }] : [])
              ]
            })}
            emptyState={{ message: agentDraftsLoading ? "正在加载 小泽草稿…" : "当前没有待审阅的 小泽知识草稿。" }} />
        ) : collection === "index" ? (
          !canManage ? <p className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">索引健康与重建操作需要知识管理员权限。</p> :
          <AdminListPage label="检索索引健康" headerContent={<></>}
            headerActions={<>
              <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={() => void rescanReferenceSuggestions()} disabled={rescanPending || rebuildPending || indexLoading} aria-busy={rescanPending || undefined}><RefreshCw size={14} aria-hidden="true" />重新检测建议关联</Button>
              <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={() => void rebuildIndex()} disabled={rescanPending || rebuildPending || indexLoading} aria-busy={rebuildPending || undefined}><DatabaseZap size={14} aria-hidden="true" />全量重建索引</Button>
              <Button {...actionStyle("primary", "sm")} htmlType="button" onClick={() => void loadIndexHealth()} disabled={indexLoading} aria-busy={indexLoading || undefined}><RefreshCw size={14} aria-hidden="true" />刷新</Button>
            </>}
            filterBar={indexHealth ? <p data-retrieval-mode={indexHealth.retrieval.mode} aria-label="检索模式" className="text-sm text-foreground">
              当前检索模式：<strong>{knowledgeRetrievalModeLabels[indexHealth.retrieval.mode]}</strong>
              <span className="ml-2 text-xs text-muted-foreground">pgvector {indexHealth.retrieval.vectorAvailable ? "可用" : "不可用"} · 嵌入端点{indexHealth.retrieval.embeddingConfigured ? "已配置" : "未配置"}{indexHealth.retrieval.mode === "fts_only" ? " —— 语义检索降级，知识库保持全文检索可用。" : ""}</span>
            </p> : <span className="text-sm text-muted-foreground">检索索引状态</span>}
            notice={<>{indexError ? <p role="alert" className="text-destructive">{indexError}</p> : null}{rebuildNotice ? <p role="status">{rebuildNotice}</p> : null}</>}
            table={{ "aria-label": "知识索引状态", rows: indexHealth?.items ?? [], rowKey: (item) => item.entryId, columns: indexColumns, pageSize: 10, emptyState: <Empty className="section-empty" image={<BookOpen />} styles={{ image: { height: 24 } }} description={indexLoading ? "正在加载索引状态…" : "暂无索引记录。"}>{knowledgeNextStep}</Empty> }}
            rowActions={(item) => ({ label: item.title, primaryAction: { id: "retry", label: "重试", disabled: indexActionPendingId !== null, onSelect: () => retryIndex(item) }, items: [] })}
            emptyState={{ message: indexLoading ? "正在加载索引状态…" : "还没有索引记录。发布知识条目后会自动进入索引队列。" }} />
        ) : (
          <AdminListPage label="已归档条目管理" headerContent={<></>}
            headerActions={<Button {...actionStyle("primary", "sm")} htmlType="button" onClick={() => void loadArchived()} disabled={loading} aria-busy={loading || undefined}><RefreshCw size={14} aria-hidden="true" />刷新</Button>}
            filterBar={<span className="text-sm text-muted-foreground">已归档 {archivedCount} 条</span>}
            notice={<>{errorMessage ? <p role="alert" className="text-destructive">{errorMessage}</p> : null}{!canManage ? <p>当前账号没有知识治理权限；彻底删除等治理操作需要知识管理员执行。</p> : null}</>}
            table={{ "aria-label": "已归档知识条目", rows, rowKey: (entry) => entry.id, columns, pageSize: 10, emptyState: <Empty className="section-empty" image={<BookOpen />} styles={{ image: { height: 24 } }} description={loading ? "正在加载已归档条目…" : "暂无已归档条目。"}>{knowledgeNextStep}</Empty> }}
            rowActions={(entry) => ({ label: entry.title,
              primaryAction: { id: "restore", label: "恢复", disabled: restorePendingId !== null, onSelect: () => restoreEntry(entry) },
              items: [
                ...(archivedReferencePicker ? [{ id: "correct-references", label: "更正参数关联", onSelect: () => setCorrectingEntry(entry) }] : []),
                { id: "edit", label: "编辑", disabled: !canGovernEntry(entry, capability), onSelect: () => setEditingEntry(entry) },
                ...(canManage ? [{ id: "delete", label: "彻底删除", destructive: true as const,
                confirmation: { title: `彻底删除「${entry.title}」`, description: `将永久删除该条目及其全部 ${entry.headRevisionNumber} 个修订，不可恢复。存储中的原始文件保留。删除会写入审计记录。`, confirmLabel: "彻底删除" },
                onSelect: () => deleteEntry(entry) }] : [])]
            })}
            emptyState={{ message: loading ? "正在加载已归档条目…" : "暂无已归档条目。" }} />
        )}
      </TabPanel>
      <KnowledgeEntryEditorDialog open={Boolean(correctingEntry) || editingEntry?.contentForm === "markdown"} entry={correctingEntry ?? editingEntry}
        referencesOnly={Boolean(correctingEntry)} parameterReferencePicker={correctingEntry ? archivedReferencePicker : undefined}
        onSubmit={saveEntry} onClose={() => { setCorrectingEntry(null); setEditingEntry(null); }} />
      <KnowledgeFileUploadDialog open={editingEntry?.contentForm === "file"} entry={editingEntry}
        onSubmit={saveEntry} onClose={() => setEditingEntry(null)} />
    </div>
    </DesignProvider>
  );
}
