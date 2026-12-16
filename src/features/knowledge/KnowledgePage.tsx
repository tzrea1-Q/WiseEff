import { Button, Checkbox, Empty, Tag } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RowActionMenu } from "@/components/common/RowActionMenu";
import { Bot, ChevronDown, RefreshCw, SquarePen, Search } from "lucide-react";

import { formatKnowledgePageLabel, knowledgeEntryHref, parseKnowledgeEntryQuery } from "@/domain/knowledge/citations";
import type { KnowledgeRepository } from "@/application/ports/KnowledgeRepository";
import type { KnowledgeCapability } from "@/domain/knowledge/rules";
import { canGovernEntry, collectKnownTags } from "@/domain/knowledge/rules";
import type {
  KnowledgeEntry,
  KnowledgeBatchInput,
  KnowledgeOrigin,
  KnowledgeRetrievalInfo,
  KnowledgeSearchResult,
  KnowledgeStatus
} from "@/domain/knowledge/types";
import {
  knowledgeContentFormLabels,
  knowledgeOriginLabels,
  knowledgeOrigins,
  knowledgeRetrievalModeLabels,
  knowledgeStatusLabels
} from "@/domain/knowledge/types";
import { dispatchXiaozeOpenHandoff } from "@/features/agent/xiaozeOpenHandoff";
import { PageInsightBar, type Column } from "@/components/admin";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { AdminListPage } from "@/components/layout/AdminListPage";
import { SectionSkeleton } from "@/components/common/SectionState";
import { SearchField } from "@/components/common/SearchField";
import { presentError } from "@/infrastructure/http/presentError";
import { useScopeKey } from "@/hooks/useScopeKey";
import { KnowledgeExtractionBadge, KnowledgeOriginBadge, KnowledgeStatusBadge, KnowledgeTagList, KnowledgeUnsearchableBadge } from "./badges";
import { KnowledgeEntryDetailDialog } from "./KnowledgeEntryDetailDialog";
import type { WorkflowId } from "@/domain/workflowDiscovery";
import {
  KnowledgeEntryEditorDialog,
  type KnowledgeEditorSubmit,
  type KnowledgeDefinitionPickerPage
} from "./KnowledgeEntryEditorDialog";
import { KnowledgeFileUploadDialog, type KnowledgeFileUploadSubmit } from "./KnowledgeFileUploadDialog";
import { KnowledgeImportDialog } from "./KnowledgeImportDialog";
import { KnowledgeRevisionsDialog } from "./KnowledgeRevisionsDialog";
import { KnowledgeBatchDialog, knowledgeBatchLabels } from "./KnowledgeBatchDialog";
import { withOrganizationScope } from "@/infrastructure/http/organizationScope";

export type KnowledgePageProps = {
  visibleWorkflows?: readonly WorkflowId[];
  repository: KnowledgeRepository;
  organizationId?: string;
  capability: KnowledgeCapability;
  /** Ask-the-knowledge-base opens Xiaoze — API mode only (mock has no Agent UI). */
  askXiaozeEnabled?: boolean;
  /** Deep-linked entry id (e.g. from a Xiaoze citation /knowledge?entryId=…). */
  initialEntryId?: string | null;
  initialRevisionId?: string | null;
  initialPage?: string | null;
  /** Authenticated CatalogRead search; absent without parameter view permission. */
  searchParameterDefinitions?: (q: string, cursor?: string, catalogReleaseId?: string) => Promise<KnowledgeDefinitionPickerPage>;
  /** Deep link to an exact canonical Definition, never a historical Spec ID. */
  onOpenDefinition?: (definitionId: string) => void;
  /** Router navigation for distillation source links (log / reload run). */
  onNavigate?: (path: string) => void;
};

function formatDateTime(value: string) {
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(value));
}

export function KnowledgePage(props: KnowledgePageProps) {
  // Discard transient menus, selections and in-flight callbacks across identities.
  const scope = useScopeKey(props.repository, props.organizationId, props.capability.userId);
  return <KnowledgeWorkspace key={scope} {...props} />;
}

function KnowledgeWorkspace({
  visibleWorkflows,
  repository,
  organizationId,
  capability,
  askXiaozeEnabled = false,
  initialEntryId = null,
  initialRevisionId = null,
  initialPage = null,
  searchParameterDefinitions,
  onOpenDefinition,
  onNavigate
}: KnowledgePageProps) {
  const [searchCitation, setSearchCitation] = useState<{ entryId: string; revisionId: string | null; page: string | null } | null>(null);
  const linkedEntryId = searchCitation?.entryId ?? initialEntryId;
  const linkedRevisionId = searchCitation ? searchCitation.revisionId : initialRevisionId;
  const linkedPage = searchCitation ? searchCitation.page : initialPage;
  const [citation, setCitation] = useState<{ revisionId: string; page: number | null; historical: boolean } | null>(null);
  const [rows, setRows] = useState<KnowledgeEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState("");
  const [searchError, setSearchError] = useState("");
  const [citationError, setCitationError] = useState("");
  const [citationLoading, setCitationLoading] = useState(Boolean(initialEntryId));
  const citationRequest = useRef<AbortController | null>(null);
  const [statusFilter, setStatusFilter] = useState<string[]>([]);
  const [pendingSuggestions, setPendingSuggestions] = useState(false);
  const [originFilter, setOriginFilter] = useState<string[]>([]);
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const [searchInput, setSearchInput] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<KnowledgeSearchResult[]>([]);
  const [searchRetrieval, setSearchRetrieval] = useState<KnowledgeRetrievalInfo | null>(null);
  const [searching, setSearching] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [batch, setBatch] = useState<{ action: KnowledgeBatchInput["action"]; entries: KnowledgeEntry[] } | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorEntry, setEditorEntry] = useState<KnowledgeEntry | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [uploadEntry, setUploadEntry] = useState<KnowledgeEntry | null>(null);
  const [revisionsEntry, setRevisionsEntry] = useState<KnowledgeEntry | null>(null);
  const [deleteEntry, setDeleteEntry] = useState<KnowledgeEntry | null>(null);
  const [deletePending, setDeletePending] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [listVersion, setListVersion] = useState(0);
  const searchRequest = useRef(0);
  const latestEntrySnapshot = useRef<{ entry: KnowledgeEntry } | null>(null);
  const loadRevisions = useCallback((entryId: string) => repository.listRevisions(entryId), [repository]);

  const loadEntries = () => {
    setLoading(true);
    setListError("");
    setListVersion((version) => version + 1);
  };

  useEffect(() => {
    let active = true;
    const entrySnapshotAtStart = latestEntrySnapshot.current;
    void repository.list(pendingSuggestions ? { pendingSuggestions: true } : undefined).then((result) => {
      if (!active) return;
      // Preserve a detail read or lifecycle update completed after this list started, never an older snapshot.
      const freshEntry = latestEntrySnapshot.current !== entrySnapshotAtStart ? latestEntrySnapshot.current?.entry : null;
      setRows(freshEntry
        ? [freshEntry, ...result.items.filter((entry) => entry.id !== freshEntry.id)]
        : result.items);
    }).catch((error: unknown) => {
      if (active) setListError(presentError(error, "知识条目加载失败，请稍后重试。"));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [repository, pendingSuggestions, listVersion]);

  // Reopening the same link must fetch it again, including local search links.
  const [citationVersion, setCitationVersion] = useState(0);
  const loadCitation = () => setCitationVersion((version) => version + 1);
  const target = useMemo(() => ({
    linkedEntryId, linkedRevisionId, linkedPage, citationVersion
  }), [linkedEntryId, linkedRevisionId, linkedPage, citationVersion]);
  const [previousTarget, setPreviousTarget] = useState(target);
  if (previousTarget !== target) {
    setPreviousTarget(target);
    setCitationError("");
    setCitationLoading(Boolean(linkedEntryId));
    setSelectedId(null);
    setCitation(null);
  }

  useEffect(() => {
    const { linkedEntryId, linkedRevisionId, linkedPage } = target;
    const request = new AbortController();
    citationRequest.current = request;
    latestEntrySnapshot.current = null;
    if (!linkedEntryId) return () => request.abort();
    void repository.get(linkedEntryId).then(async (entry) => {
      if (request.signal.aborted) return;
      if (!entry || entry.id !== linkedEntryId) {
        setCitationError("引用的知识条目不存在或不可访问。");
        return;
      }
      if (linkedRevisionId || linkedPage) {
        const revisions = await repository.listRevisions(entry.id);
        if (request.signal.aborted) return;
        const revision = linkedRevisionId ? revisions.find((item) => item.id === linkedRevisionId) : revisions.find((item) => item.revisionNumber === entry.headRevisionNumber);
        if (!revision) {
          setCitationError("引用的知识条目不存在或不可访问。");
          return;
        }
        const { page } = parseKnowledgeEntryQuery(new URLSearchParams(linkedPage ? { page: linkedPage } : {}));
        setCitation({ revisionId: revision.id, page: revision.fileId ? page : null, historical: revision.revisionNumber !== entry.headRevisionNumber });
      }
      latestEntrySnapshot.current = { entry };
      setRows((current) => (current.some((item) => item.id === entry.id)
        ? current.map((item) => item.id === entry.id ? entry : item)
        : [entry, ...current]));
      setSelectedId(entry.id);
    }).catch((error: unknown) => {
      if (!request.signal.aborted) setCitationError(presentError(error, "知识条目加载失败，请稍后重试。"));
    }).finally(() => {
      if (!request.signal.aborted) setCitationLoading(false);
    });
    return () => request.abort();
  }, [target, repository]);

  const viewEntry = (entry: KnowledgeEntry) => {
    if (citationLoading) citationRequest.current?.abort();
    setCitationLoading(false);
    setCitationError("");
    setCitation(null);
    setSelectedId(entry.id);
  };

  const runSearch = async () => {
    const request = ++searchRequest.current;
    const q = searchInput.trim();
    setSearchQuery(q);
    setSearchError("");
    setSearchResults([]);
    setSearchRetrieval(null);
    if (!q) {
      setSearching(false);
      return;
    }
    setSearching(true);
    try {
      const response = await repository.search(q);
      if (request !== searchRequest.current) return;
      setSearchResults(response.items);
      setSearchRetrieval(response.retrieval);
    } catch (error) {
      if (request === searchRequest.current) setSearchError(presentError(error, "检索失败，请稍后重试。"));
    } finally {
      if (request === searchRequest.current) setSearching(false);
    }
  };

  const clearSearch = () => {
    ++searchRequest.current;
    setSearching(false);
    setSearchError("");
    setSearchInput("");
    setSearchQuery("");
    setSearchResults([]);
    setSearchRetrieval(null);
  };

  const filterSuggestions = (checked: boolean) => {
    clearSearch();
    setRows([]);
    setCheckedIds([]);
    setBatch(null);
    setPendingSuggestions(checked);
    loadEntries();
  };

  const refreshEntry = async (entryId: string) => {
    const fresh = await repository.get(entryId);
    if (fresh) {
      latestEntrySnapshot.current = { entry: fresh };
      setRows((current) => {
        const exists = current.some((item) => item.id === entryId);
        return exists ? current.map((item) => (item.id === entryId ? fresh : item)) : [fresh, ...current];
      });
    } else {
      setRows((current) => current.filter((item) => item.id !== entryId));
    }
    return fresh;
  };

  const knownTags = useMemo(() => collectKnownTags(rows), [rows]);
  const filteredRows = useMemo(
    () =>
      rows.filter((entry) => {
        if (statusFilter.length > 0 && !statusFilter.includes(entry.status)) return false;
        if (originFilter.length > 0 && !originFilter.includes(entry.origin)) return false;
        if (tagFilter.length > 0 && !tagFilter.some((tag) => entry.tags.includes(tag))) return false;
        return true;
      }),
    [rows, statusFilter, originFilter, tagFilter]
  );
  const selectedEntry = selectedId ? rows.find((entry) => entry.id === selectedId) ?? null : null;
  const checkedIdSet = useMemo(() => new Set(checkedIds), [checkedIds]);
  const checkedEntries = filteredRows.filter((entry) => checkedIdSet.has(entry.id));
  const canBatch = capability.canEdit || capability.canManage;
  if (!capability.canEdit && importOpen) setImportOpen(false);
  if (!canBatch && (batch || checkedIds.length)) {
    setBatch(null);
    setCheckedIds([]);
  }
  if (!capability.canManage && deleteEntry && !deletePending) setDeleteEntry(null);
  const errorMessage = (searchQuery ? searchError : listError) || citationError;
  const publishedCount = useMemo(() => rows.filter((entry) => entry.status === "published").length, [rows]);
  const draftCount = useMemo(() => rows.filter((entry) => entry.status === "draft").length, [rows]);

  const columns: Column<KnowledgeEntry>[] = [
    ...(canBatch ? [{
      key: "selection", widthClass: "w-12",
      header: <Checkbox aria-label={`全选筛选结果（${filteredRows.length} 条）`}
        checked={filteredRows.length > 0 && checkedEntries.length === filteredRows.length}
        indeterminate={checkedEntries.length > 0 && checkedEntries.length < filteredRows.length}
        disabled={!filteredRows.length}
        onChange={() => setCheckedIds(checkedEntries.length === filteredRows.length ? [] : filteredRows.map((entry) => entry.id))} />,
      render: (entry: KnowledgeEntry) => <span role="presentation" onClick={(event) => event.stopPropagation()}>
        <Checkbox aria-label={`选择 ${entry.title}`} checked={checkedIdSet.has(entry.id)}
          onChange={() => setCheckedIds((current) => current.includes(entry.id) ? current.filter((id) => id !== entry.id) : [...current, entry.id])} />
      </span>
    }] : []),
    {
      key: "title",
      header: "标题",
      render: (entry) => (
        <div className="min-w-0">
          <p className="truncate font-medium text-foreground">{entry.title}</p>
          {canGovernEntry(entry, capability) && (entry.pendingSuggestionCount ?? 0) > 0
            ? <Tag>待处理建议 {entry.pendingSuggestionCount}</Tag> : null}
          {entry.contentForm === "file" && entry.file?.extractionStatus === "failed" ? <KnowledgeUnsearchableBadge /> : null}
          <p className="text-xs text-muted-foreground">修订 #{entry.headRevisionNumber}</p>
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
      sortAccessor: (entry) => entry.contentForm,
      widthClass: "w-20"
    },
    {
      key: "status",
      header: "状态",
      render: (entry) => <KnowledgeStatusBadge status={entry.status} />,
      sortAccessor: (entry) => entry.status,
      widthClass: "w-24",
      headerFilter: {
        label: "状态",
        values: ["draft", "published", "archived"],
        selectedValues: statusFilter,
        renderLabel: (value) => knowledgeStatusLabels[value as KnowledgeStatus],
        onToggle: (value) =>
          setStatusFilter((current) =>
            current.includes(value) ? current.filter((item) => item !== value) : [...current, value]
          ),
        onClear: () => setStatusFilter([]),
        getValue: (entry: KnowledgeEntry) => entry.status
      }
    },
    {
      key: "origin",
      header: "来源",
      render: (entry) => <KnowledgeOriginBadge origin={entry.origin} />,
      widthClass: "w-28",
      headerFilter: {
        label: "来源",
        values: [...knowledgeOrigins],
        selectedValues: originFilter,
        renderLabel: (value) => knowledgeOriginLabels[value as KnowledgeOrigin],
        onToggle: (value) => setOriginFilter((current) =>
          current.includes(value) ? current.filter((item) => item !== value) : [...current, value]),
        onClear: () => setOriginFilter([]),
        getValue: (entry: KnowledgeEntry) => entry.origin
      }
    },
    {
      key: "tags",
      header: "标签",
      render: (entry) => <KnowledgeTagList tags={entry.tags} />,
      headerFilter: {
        label: "标签",
        values: knownTags,
        selectedValues: tagFilter,
        onToggle: (value) =>
          setTagFilter((current) =>
            current.includes(value) ? current.filter((item) => item !== value) : [...current, value]
          ),
        onClear: () => setTagFilter([]),
        getValue: (entry: KnowledgeEntry) => entry.tags.join(" ")
      }
    },
    {
      key: "extraction",
      header: "提取状态",
      render: (entry) =>
        entry.contentForm === "file" && entry.file ? (
          <KnowledgeExtractionBadge status={entry.file.extractionStatus} error={entry.file.extractionError} />
        ) : (
          <span className="text-xs text-muted-foreground">—</span>
        ),
      widthClass: "w-24"
    },
    {
      key: "updatedAt",
      header: "更新时间",
      render: (entry) => <span className="text-xs text-muted-foreground">{formatDateTime(entry.updatedAt)}</span>,
      sortAccessor: (entry) => entry.updatedAt,
      widthClass: "w-28"
    }
  ];

  const handleEditorSubmit = async (input: KnowledgeEditorSubmit) => {
    if (editorEntry && input.expectedHeadRevisionNumber !== undefined) {
      const updated = await repository.update(editorEntry.id, {
        expectedHeadRevisionNumber: input.expectedHeadRevisionNumber,
        title: input.title,
        tags: input.tags,
        contentMarkdown: input.contentMarkdown
      });
      setRows((current) => current.map((item) => (item.id === updated.id ? updated : item)));
    } else {
      const created = await repository.createMarkdown({
        title: input.title,
        tags: input.tags,
        contentMarkdown: input.contentMarkdown
      });
      setRows((current) => [created, ...current]);
      setSelectedId(created.id);
    }
  };

  const handleUploadSubmit = async (input: KnowledgeFileUploadSubmit) => {
    if (uploadEntry && input.expectedHeadRevisionNumber !== undefined) {
      const updated = await repository.update(uploadEntry.id, {
        expectedHeadRevisionNumber: input.expectedHeadRevisionNumber,
        title: input.title,
        tags: input.tags,
        ...(input.file ? { file: input.file } : {})
      });
      setRows((current) => current.map((item) => (item.id === updated.id ? updated : item)));
    } else if (input.file) {
      const created = await repository.createFile({ title: input.title, tags: input.tags, file: input.file });
      setRows((current) => [created, ...current]);
      setSelectedId(created.id);
    }
  };

  const handleDownload = async (entry: KnowledgeEntry) => {
    const url = await repository.getFileObjectUrl(entry.id);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = entry.file?.fileName ?? entry.title;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  };

  const handleOpenPage = async () => {
    if (!selectedEntry || !citation?.page) return;
    // Reserve the tab during the click, before the authenticated fetch can trigger popup blocking.
    const tab = window.open("", "_blank");
    if (!tab) throw new Error("无法打开新标签页，请允许弹出窗口后重试。");
    tab.opener = null;
    try {
      const url = await repository.getFileObjectUrl(selectedEntry.id, citation.revisionId);
      tab.location.href = `${url}#page=${citation.page}`;
    } catch (error) {
      tab.close();
      throw error;
    }
  };

  const requestDelete = (entry: KnowledgeEntry) => {
    setDeleteError("");
    setDeleteEntry(entry);
  };

  const confirmDelete = async () => {
    if (!capability.canManage || !deleteEntry || deletePending) return;
    const routeRequest = citationRequest.current;
    setDeletePending(true);
    setDeleteError("");
    try {
      await repository.hardDelete(deleteEntry.id);
      setRows((current) => current.filter((entry) => entry.id !== deleteEntry.id));
      setSearchResults((current) => current.filter((entry) => entry.entryId !== deleteEntry.id));
      latestEntrySnapshot.current = null;
      setSelectedId((current) => current === deleteEntry.id ? null : current);
      setDeleteEntry(null);
      if (initialEntryId === deleteEntry.id && routeRequest && !routeRequest.signal.aborted) onNavigate?.("/knowledge");
    } catch (error) {
      setDeleteError(presentError(error, "删除失败，请稍后重试。"));
    } finally {
      setDeletePending(false);
    }
  };

  // Reference edits are immediate audited calls; keep the background rows in
  // sync but never swap the editor's `entry` prop (that would reset the form).
  const applyReferenceUpdate = (updated: KnowledgeEntry) => {
    setRows((current) => current.map((item) => (item.id === updated.id ? updated : item)));
    return updated.parameterReferences;
  };
  const parameterReferencePicker = searchParameterDefinitions
    ? {
        search: searchParameterDefinitions,
        onAdd: async (entryId: string, definitionId: string) =>
          applyReferenceUpdate(await repository.addDefinitionReference(entryId, definitionId)),
        onRemove: async (entryId: string, reference: KnowledgeEntry["parameterReferences"][number]) =>
          applyReferenceUpdate(await (reference.kind === "definition"
            ? repository.removeDefinitionReference(entryId, reference.definitionId)
            : repository.removeParameterReference(entryId, reference.specId)))
      }
    : undefined;

  return (
    <DesignProvider>
    <div className="knowledge-page flex flex-col gap-5">
      <PageInsightBar
        variant="info"
        headline={loading ? "知识条目统计加载中…" : listError ? "知识条目统计暂不可用" : `已发布 ${publishedCount} 条 · 草稿 ${draftCount} 条`}
        actions={[]}
      />

      {canBatch && !searchQuery && checkedEntries.length > 0 ? <div role="group" aria-label="批量管理" className="flex flex-wrap items-center gap-2">
        <span className="text-sm">已选择 {checkedEntries.length} 条</span>
        {(Object.keys(knowledgeBatchLabels) as KnowledgeBatchInput["action"][]).map((action) =>
          <Button {...actionStyle("outline", "sm")} htmlType="button" key={action} onClick={() => setBatch({ action, entries: checkedEntries })}>
            {knowledgeBatchLabels[action]}
          </Button>)}
        <Button {...actionStyle("ghost", "sm")} htmlType="button" onClick={() => setCheckedIds([])}>取消选择</Button>
      </div> : null}

      <AdminListPage label="知识检索" headerActions={<div className="ml-auto flex items-center gap-2">
            {askXiaozeEnabled ? (
              <Button {...actionStyle("outline", "sm")} htmlType="button"
                onClick={() => dispatchXiaozeOpenHandoff("knowledge-ask")}
              >
                <Bot size={14} aria-hidden="true" />
                问小泽
              </Button>
            ) : null}
            <Button {...actionStyle(capability.canEdit ? "outline" : "primary", "sm")} htmlType="button" onClick={() => {
              loadEntries();
              if (citationError || (linkedEntryId && selectedId === linkedEntryId)) loadCitation();
            }} disabled={loading || citationLoading} aria-busy={loading || citationLoading || undefined}>
              <RefreshCw size={14} aria-hidden="true" />
              刷新
            </Button>
            {capability.canEdit ? (
              <RowActionMenu label="创建知识条目"
                renderTrigger={pending =>
                  <Button {...actionStyle("primary", "sm")} htmlType="button" aria-disabled={pending || undefined}>
                    <SquarePen size={14} aria-hidden="true" />新建条目<ChevronDown size={14} aria-hidden="true" />
                  </Button>}
                items={[
                  { id: "write", label: "编写条目", onSelect: () => { setEditorEntry(null); setEditorOpen(true); } },
                  { id: "upload", label: "上传文件", onSelect: () => { setUploadEntry(null); setUploadOpen(true); } },
                  { id: "import", label: "批量导入", onSelect: () => setImportOpen(true) }
                ]} />
            ) : null}
          </div>} filterBar={
        <form
          className="flex w-full min-w-0 items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void runSearch();
          }}
        >
          <SearchField
            className="min-w-0 flex-1"
            value={searchInput}
            onValueChange={setSearchInput}
            placeholder="检索已发布知识"
            ariaLabel="检索知识库"
            loading={searching}
          />
          <Button {...actionStyle("outline", "sm")} htmlType="submit" className="shrink-0" disabled={searching} aria-busy={searching || undefined}>
            检索
          </Button>
          {!searchQuery && canBatch ? <Checkbox className="shrink-0" checked={pendingSuggestions} onChange={(event) => { filterSuggestions(event.target.checked); }}>
            待处理建议
          </Checkbox> : null}
          {searchQuery ? (
            <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={clearSearch}>
              清除检索
            </Button>
          ) : null}

        </form>}
        notice={errorMessage ? <p role="alert" className="text-destructive">{errorMessage}</p> : undefined}
        tableState={searchQuery ? (
          <div className="flex flex-col gap-2" aria-label="检索结果">
            {!searching && !searchError ? <p className="text-xs text-muted-foreground">
              “{searchQuery}” 命中 {searchResults.length} 条已发布知识（草稿与已归档不参与检索）。
              {searchRetrieval ? (
                <span className="ml-1" data-retrieval-mode={searchRetrieval.mode}>
                  检索模式：{knowledgeRetrievalModeLabels[searchRetrieval.mode]}
                </span>
              ) : null}
            </p> : null}
            <ul className="flex flex-col gap-2">
              {searchResults.map((result) => (
                <li key={result.entryId}>
                  <a
                    href={withOrganizationScope(knowledgeEntryHref({ entryId: result.entryId, revisionId: result.pageStart ? result.revisionId : null, page: result.pageStart }), organizationId)}
                    onClick={(event) => {
                      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                      event.preventDefault();
                      if (onNavigate) {
                        onNavigate(event.currentTarget.pathname + event.currentTarget.search);
                        if (linkedEntryId === result.entryId && linkedRevisionId === (result.pageStart ? result.revisionId : null)
                          && linkedPage === (result.pageStart ? String(result.pageStart) : null)) loadCitation();
                      }
                      else {
                        setSearchCitation({ entryId: result.entryId, revisionId: result.pageStart ? result.revisionId : null, page: result.pageStart ? String(result.pageStart) : null });
                        loadCitation();
                      }
                    }}
                    className="block w-full rounded-md border border-border bg-card px-4 py-3 text-left transition-colors hover:bg-muted/40"
                  >
                    <span className="flex items-center gap-2">
                      <span className="font-medium text-foreground">{result.title}</span>
                      <span className="text-xs text-muted-foreground">{knowledgeContentFormLabels[result.contentForm]}</span>
                    </span>
                    <span className="mt-1 flex gap-2 text-xs text-muted-foreground">
                      {result.pageStart != null && result.pageEnd != null ? (
                        <span className="shrink-0">{formatKnowledgePageLabel(result.pageStart, result.pageEnd)}</span>
                      ) : null}
                      <span className="truncate">{result.excerpt}</span>
                    </span>
                  </a>
                </li>
              ))}
              {!searching && !searchError && searchResults.length === 0 ? (
                <li><Empty image={<Search />} styles={{ image: { height: 24 } }} description="没有命中已发布的知识条目。" /></li>
              ) : null}
            </ul>
          </div>
        ) : (
          (loading || citationLoading) && rows.length === 0 ? <SectionSkeleton label="正在加载知识条目" /> : (listError || citationError) && rows.length === 0 ? <></> : undefined
        )}
        table={{ ariaLabel: "知识条目列表", rows: filteredRows, rowKey: (entry) => entry.id, columns,
          onRowClick: viewEntry, selectedRowKeys: checkedEntries.length ? checkedIds : undefined,
          selectedRowKey: selectedId ?? undefined, pageSize: 10, emptyState: <Empty image={<Search />} styles={{ image: { height: 24 } }} description={rows.length === 0 ? "暂无知识条目。" : "当前筛选条件下没有条目。"} /> }}
        rowActions={(entry) => ({ label: `${entry.title} 操作`,
          primaryAction: { id: "view", label: "查看", onSelect: () => viewEntry(entry) },
          items: [
            { id: "revisions", label: "修订历史", onSelect: () => setRevisionsEntry(entry) },
            ...(capability.canManage ? [{ id: "delete", label: "彻底删除", destructive: true as const, onRequestConfirmation: () => requestDelete(entry) }] : [])
          ]
        })}
        emptyState={{ message: rows.length === 0 ? "暂无知识条目。" : "当前筛选条件下没有条目。" }}
      />

      {batch ? <KnowledgeBatchDialog {...batch} repository={repository} onClose={() => {
        setBatch(null);
        loadEntries();
      }} onComplete={(report) => {
        const updates = new Map(report.results.map((row) => [row.entryId, row.entry]));
        setRows((current) => current.map((entry) => updates.get(entry.id) ?? entry));
        setCheckedIds([]);
      }} /> : null}

      <KnowledgeEntryDetailDialog
        open={Boolean(selectedEntry)}
        entry={selectedEntry}
        capability={capability}
        onEdit={(entry) => {
          setEditorEntry(entry);
          setEditorOpen(true);
        }}
        onReplaceFile={(entry) => {
          setUploadEntry(entry);
          setUploadOpen(true);
        }}
        onShowRevisions={(entry) => setRevisionsEntry(entry)}
        onPublish={async (entry) => {
          const updated = await repository.publish(entry.id);
          latestEntrySnapshot.current = { entry: updated };
          setRows((current) => current.map((item) => (item.id === updated.id ? updated : item)));
        }}
        onArchive={async (entry) => {
          const updated = await repository.archive(entry.id);
          latestEntrySnapshot.current = { entry: updated };
          setRows((current) => current.map((item) => (item.id === updated.id ? updated : item)));
        }}
        onRestore={async (entry) => {
          const updated = await repository.restore(entry.id);
          latestEntrySnapshot.current = { entry: updated };
          setRows((current) => current.map((item) => (item.id === updated.id ? updated : item)));
        }}
        onDownloadFile={handleDownload}
        citation={citation ? { ...citation, openPage: handleOpenPage } : undefined}
        onRequestDelete={selectedEntry && capability.canManage ? requestDelete : undefined}
        onOpenDefinition={onOpenDefinition}
        visibleWorkflows={visibleWorkflows}
        onNavigate={onNavigate}
        onClose={() => { setSelectedId(null); setCitation(null); }}
      />

      <ConfirmDialog
        open={Boolean(deleteEntry)}
        title={`彻底删除「${deleteEntry?.title ?? ""}」`}
        description={`将永久删除该条目及其全部 ${deleteEntry?.headRevisionNumber ?? 0} 个修订，不可恢复。存储中的原始文件保留。删除会写入审计记录。`}
        confirmLabel="彻底删除"
        tone="danger"
        pending={deletePending}
        error={deleteError}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleteEntry(null)}
      />

      <KnowledgeEntryEditorDialog
        open={editorOpen}
        readOnly={editorEntry ? !canGovernEntry(editorEntry, capability) : !capability.canEdit}
        entry={editorEntry}
        onSubmit={handleEditorSubmit}
        parameterReferencePicker={editorEntry?.status === "archived" ? undefined : parameterReferencePicker}
        suggestionRepository={editorEntry?.status === "archived" ? undefined : repository}
        onReferenceUpdate={applyReferenceUpdate}
        onClose={() => {
          setEditorOpen(false);
          setEditorEntry(null);
          loadEntries();
        }}
      />

      {capability.canEdit ? <KnowledgeImportDialog open={importOpen} repository={repository} organizationId={organizationId}
        onClose={() => setImportOpen(false)} onComplete={() => { loadEntries(); }} /> : null}
      <KnowledgeFileUploadDialog
        open={uploadOpen}
        readOnly={uploadEntry ? !canGovernEntry(uploadEntry, capability) : !capability.canEdit}
        entry={uploadEntry}
        onSubmit={handleUploadSubmit}
        onClose={() => {
          setUploadOpen(false);
          setUploadEntry(null);
        }}
      />

      <KnowledgeRevisionsDialog
        open={Boolean(revisionsEntry)}
        entry={revisionsEntry}
        loadRevisions={loadRevisions}
        onViewFile={async (revision) => {
          if (!revisionsEntry) return;
          const tab = window.open("", "_blank");
          if (!tab) throw new Error("无法打开新标签页，请允许弹出窗口后重试。");
          tab.opener = null;
          try {
            tab.location.href = await repository.getFileObjectUrl(revisionsEntry.id, revision.id);
          } catch (error) {
            tab.close();
            throw error;
          }
        }}
        canRestore={Boolean(revisionsEntry && canGovernEntry(revisionsEntry, capability))}
        onRestore={async (revision, expectedHeadRevisionNumber) => {
          if (!revisionsEntry) return;
          await repository.restoreRevision(revisionsEntry.id, revision.id, expectedHeadRevisionNumber);
          await refreshEntry(revisionsEntry.id);
        }}
        onClose={() => setRevisionsEntry(null)}
      />
    </div>
    </DesignProvider>
  );
}
