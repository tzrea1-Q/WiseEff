import { useScopeKey } from "@/hooks/useScopeKey";
import { formatKnowledgePageLabel, knowledgeEntryHref } from "@/domain/knowledge/citations";
import { SelectControl } from "@/components/common/SelectControl";
import { ProjectSelectControl } from "@/components/common/ProjectTree";
import { SearchableSelectControl } from "@/components/common/SearchableSelectControl";
import { SectionEmpty } from "@/components/common/SectionState";
import { TabPanel } from "@/components/ui/tab-panel";
import { dispatchXiaozeOpenHandoff } from "@/features/agent/xiaozeOpenHandoff";
import { LogDeletionPreviewDialog } from "./LogDeletionPreviewDialog";
import type { LogDeletionStatus } from "@/domain/logs/deletionPreview";
import { DecodedFields } from "./DecodedFields";
import { SourceEvidence } from "./SourceEvidence";
import { Button, Input } from "antd";
import { actionStyle } from "@/components/design-system/actionStyle";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { SignalsTab } from "./SignalsTab";
import { LogFileDrawer } from "./LogFileDrawer";
import { LogTraceTab } from "./AnalysisTrace";
import { AnalysisCaseDialog } from "@/features/log-skills/AnalysisCaseDialog";
import type { AnalysisCasePrefill } from "@/features/log-skills/types";
import { readRecommendationHeads } from "./recommendationHeads";
import { canPerform } from "@/app/permissions";
import { ColumnFilter } from "@/components/ColumnFilter";
import { useTopBarActions } from "@/components/layout";
import { NavigatorWorkbench } from "@/components/layout/NavigatorWorkbench";
import { toggleFilterValue, uniqueFilterValues, type HeaderFilterState } from "@/components/tableFilterUtils";
import { type PageProps } from "@/app/routes";
import { withOrganizationScope } from "@/infrastructure/http/organizationScope";
import { ModalDialog } from "@/components/common/ModalDialog";
import { SearchField } from "@/components/common/SearchField";
import { ViewSwitch } from "@/components/ui/view-switch";
import { RelatedKnowledgeSection } from "@/features/log-analysis/RelatedKnowledgeSection";
import { adaptivePollDelayMs } from "@/application/logs/logRuntime";
import type { LogAnalysisRepository, LogRelatedParameterPin, LogSkillRecommendations } from "@/application/ports/LogAnalysisRepository";
import type { ParameterRepository, ProjectSummary } from "@/application/ports/ParameterRepository";
import type { ParameterCatalogRepository } from "@/application/ports/ParameterCatalogRepository";
import type { CatalogProtectedProjectBindingListResponse } from "@/infrastructure/http/parameterCatalogDtos";
import type { LogDomain, LogSkillRecommendationReason } from "@/domain/logs/types";
import { isSupportedLogUploadFileName, mockLogUploadAccept } from "@/domain/logs/uploadExtensions";
import { formatPercent, normalizePercentValue } from "@/domain/format/formatPercent";
import { formatBytes } from "@/domain/format/formatBytes";
import { FileDropZone } from "@/components/common/FileDropZone";
import { formatLogDateTime } from "@/domain/format/formatDateTime";
import { RowActionMenu } from "@/components/common/RowActionMenu";
import { classifyAnalysisDegradation } from "@/domain/logs/analysisProvenance";
import { SEVERITY_LABELS, STAGE_LABELS, type LogEvidence, type LogRecord, type LogStageId } from "@/domain/prototype/types";
import { presentError, presentErrorMessage } from "@/infrastructure/http/presentError";
import { toUserErrorMessage } from "@/infrastructure/http/userErrorMessage";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import { PanelHeader, SectionLabel } from "@/workbenchUi";
import {
  AlertTriangle,
  Check,
  FileText,
  ListChecks,
  Upload,
  X
} from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent
} from "react";
import "./log-analysis.css";

const logStatusLabels: Record<LogRecord["status"], string> = {
  Processing: "处理中",
  Complete: "已完成",
  Failed: "失败"
};

const LOG_LINE_RE = /^(\S+)\s+(\w+)\s+\[([^\]]+)\]\s*(.*)/;

function parseLogLine(line: string) {
  const m = LOG_LINE_RE.exec(line);
  if (m) {
    return { time: m[1], module: `${m[2]} [${m[3]}]`, content: m[4] };
  }
  return { time: "", module: "", content: line };
}

function classNames(...values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(" ");
}

type LogsAuxTab = "report" | "files" | "signals" | "trace";

function createEmptyLogRecord(): LogRecord {
  const nowIso = new Date(0).toISOString();

  return {
    id: "empty-log-selection",
    reportId: "RPT-EMPTY",
    fileName: "暂无日志",
    source: "Empty State",
    fileSizeMB: 0,
    status: "Failed",
    stage: "parse",
    confidence: 0,
    conclusion: "暂无日志记录",
    impact: "上传日志后将生成分析结果。",
    evidence: [],
    suggestedActions: [],
    severity: "Info",
    rawLines: [],
    capturedAt: "等待上传",
    updatedAt: "等待上传",
    updatedAtIso: nowIso,
    submittedBy: "雷泽",
    archiveState: "active"
  };
}

export function LogsPage(props: PageProps) {
  const repository = props.runtime?.logAnalysisRepository;
  // Upload files, confirmations and receipts belong only to the originating session.
  const scope = useScopeKey(repository, props.state.currentUserId,
    props.runtime?.operatingOrganizationId ?? props.organizationId ?? new URLSearchParams(props.search).get("organizationId"));
  return <LogsWorkspace key={scope} {...props} />;
}

function LogsWorkspace({ state, dispatch, onNavigate, search, logActions, runtime, knowledgeCapability, sessionPermissions, canOpenKnowledge = true, canOpenParameters = true }: PageProps) {
  const knowledgeRepository = runtime?.knowledgeRepository;
  const logRepository = runtime?.logAnalysisRepository;
  const canViewTrace = sessionPermissions ? sessionPermissions.includes("logs:admin-domains") : canPerform(state.activeRoleId, "logs.admin-domains");
  const [pendingLink, setPendingLink] = useState(() => new URLSearchParams(window.location.search).get("logId"));
  const [selectedLogId, setSelectedLogId] = useState(state.logs[0]?.id ?? "");
  const [previousCount, setPreviousCount] = useState(state.logs.length);
  const [uploadDialogOpen, setUploadDialogOpen] = useState(false);
  const [deletionLogId, setDeletionLogId] = useState<string | null>(null);
  const [pendingDeletions, setPendingDeletions] = useState<LogDeletionStatus[]>([]);
  const [deletionReceiptError, setDeletionReceiptError] = useState("");
  const [receiptRefresh, setReceiptRefresh] = useState(0);
  // A purge may finish after a refresh or a scope change. Only update the
  // currently mounted workspace, preserving any logs added since confirmation.
  const committedLogs = useRef<typeof state.logs | null>(null);
  useLayoutEffect(() => {
    committedLogs.current = state.logs;
    return () => { committedLogs.current = null; };
  }, [state.logs]);
  const [retryPending, setRetryPending] = useState(false);
  const [retryError, setRetryError] = useState<{ logId: string; message: string } | null>(null);
  const [uploadLogDomains, setUploadLogDomains] = useState<LogDomain[]>([]);
  const [distilPending, setDistilPending] = useState(false);
  const [casePrefill, setCasePrefill] = useState<(AnalysisCasePrefill & { sourceRecordId: string }) | null>(null);
  const [casePending, setCasePending] = useState(false);
  const [pendingUpload, setPendingUpload] = useState<{ fileName: string; previousLogIds: Set<string> } | null>(null);
  const [feedbackLogId, setFeedbackLogId] = useState<string | null>(null);
  const [feedbackPending, setFeedbackPending] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [feedbackRatings, setFeedbackRatings] = useState<Record<string, "helpful" | "not_helpful">>({});
  const [selectedAuxTab, setAuxTab] = useState<LogsAuxTab>("report");
  const auxTab = selectedAuxTab === "trace" && !canViewTrace ? "report" : selectedAuxTab;
  const [hoveredEvidenceId, setHoveredEvidenceId] = useState<string | null>(null);
  const [focusedEvidenceId, setFocusedEvidenceId] = useState<string | null>(null);
  const [hoveredLine, setHoveredLine] = useState<number | null>(null);
  const [focusedSignalLine, setFocusedSignalLine] = useState<number | null>(null);
  const [viewer, setViewer] = useState<{ file: string; lines: number[] } | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  // Hydration may deliver a copied link's record after mount. Give it
  // priority over the usual selection of the newest upload.
  if (pendingLink && state.logs.some((log) => log.id === pendingLink)) {
    setSelectedLogId(pendingLink);
    setPendingLink(null);
  } else if (state.logs.length > previousCount) {
    setSelectedLogId(state.logs[0].id);
    setAuxTab("report");
  }
  if (state.logs.length !== previousCount) setPreviousCount(state.logs.length);

  const emptyLogRecord = useMemo(() => createEmptyLogRecord(), []);
  const selectedLog = state.logs.find((log) => log.id === selectedLogId) ?? state.logs[0];

  useEffect(() => {
    if (!logRepository?.pendingLogDeletions) return;
    let active = true;
    void logRepository.pendingLogDeletions().then((items) => {
      if (active) { setPendingDeletions(items); setDeletionReceiptError(""); }
    }, (cause: unknown) => {
      if (active) setDeletionReceiptError(presentError(cause, "存储清理记录加载失败，请重试。"));
    });
    return () => { active = false; };
  }, [logRepository, receiptRefresh]);

  const detailRequest = useMemo(() => ({ selectedLog, logRepository }), [selectedLog, logRepository]);
  const [selectedLogDetail, setSelectedLogDetail] = useState<{ request: typeof detailRequest; record: LogRecord } | null>(null);
  // The list contains summaries with empty evidence/raw lines. Hydrate only
  // the selected record; a list refresh or job update invalidates this detail.
  useEffect(() => {
    if (!logRepository || !selectedLog || selectedLog.status === "Processing") return;
    let cancelled = false;
    logRepository.getLog(selectedLog.id).then((record) => {
      if (!cancelled && record?.id === selectedLog.id && record.status === selectedLog.status
        && record.updatedAtIso >= selectedLog.updatedAtIso) setSelectedLogDetail({ request: detailRequest, record });
    }, (error: unknown) => {
      if (!cancelled) dispatch({ type: "ADD_NOTIFICATION", message: presentError(error, "日志详情加载失败，请稍后重试。") });
    });
    return () => { cancelled = true; };
  }, [detailRequest, logRepository, selectedLog, dispatch]);

  // A reload loses the upload/rerun job poll; resume the selected report from its summary.
  useEffect(() => {
    if (!logRepository || !selectedLog || selectedLog.status !== "Processing") return;
    let cancelled = false;
    let timer: number | undefined;
    let attempt = 0;
    let scheduledMs = 0;
    const schedule = () => {
      const delayMs = adaptivePollDelayMs(attempt++);
      if (scheduledMs + delayMs > 300_000) return;
      scheduledMs += delayMs;
      timer = window.setTimeout(() => {
        void logRepository.getLog(selectedLog.id).then((record) => {
          if (cancelled) return;
          if (record?.id === selectedLog.id && record.status !== "Processing"
            && record.updatedAtIso >= selectedLog.updatedAtIso) {
            dispatch({ type: "UPSERT_LOG_RECORD", log: record });
          } else schedule();
        }, (error: unknown) => {
          if (!cancelled) dispatch({ type: "ADD_NOTIFICATION", message: presentError(error, "日志详情加载失败，请稍后重试。") });
        });
      }, delayMs);
    };
    schedule();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [logRepository, selectedLog, dispatch]);

  // Keep the address bar shareable (the 复制链接 target) without history spam.
  useEffect(() => {
    if (!selectedLogId || !window.location.pathname.startsWith("/logs") || pendingLink) {
      return;
    }
    const params = new URLSearchParams(window.location.search);
    if (params.get("logId") === selectedLogId) {
      return;
    }
    params.set("logId", selectedLogId);
    window.history.replaceState(null, "", `${window.location.pathname}?${params.toString()}`);
  }, [selectedLogId, pendingLink]);
  const hasActiveLog = Boolean(selectedLog);
  const activeLog = selectedLogDetail?.request === detailRequest ? selectedLogDetail.record : selectedLog ?? emptyLogRecord;
  const rawFile = activeLog.files?.find((file) => file.status === "analyzed");
  const rawFilePath = rawFile?.path ?? activeLog.fileName;
  const readViewerLines = useCallback(async (startLine: number, endLine: number) => {
    const file = viewer?.file ?? rawFilePath;
    if (logRepository?.getLogLines) return logRepository.getLogLines(activeLog.id, file, startLine, endLine);
    if (file !== rawFilePath) throw new Error("当前日志视图未包含此文件，请连接日志服务后重试。");
    return { file, startLine, endLine: Math.min(endLine, activeLog.rawLines.length), totalLines: activeLog.rawLines.length,
      lines: activeLog.rawLines.slice(startLine - 1, endLine).map((content, index) => ({ lineNumber: startLine + index, content })) };
  }, [logRepository, activeLog.id, activeLog.rawLines, rawFilePath, viewer?.file]);
  const relatedParameterUnlocated = Boolean(logActions && activeLog.relatedParameterId && !activeLog.relatedParameterProjectId);
  const evidenceByLine = useMemo(() => {
    const map = new Map<number, LogEvidence[]>();

    for (const evidence of activeLog.evidence) {
      if (evidence.filePath && evidence.filePath !== rawFilePath) continue;
      for (const lineNumber of evidence.lineNumbers) {
        map.set(lineNumber, [...(map.get(lineNumber) ?? []), evidence]);
      }
    }

    return map;
  }, [activeLog, rawFilePath]);
  const matchLines = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) {
      return [];
    }

    return activeLog.rawLines.reduce<number[]>((items, line, index) => {
      if (line.toLowerCase().includes(query)) {
        items.push(index + 1);
      }
      return items;
    }, []);
  }, [activeLog.rawLines, searchQuery]);

  const [viewerLogId, setViewerLogId] = useState(activeLog.id);
  if (viewerLogId !== activeLog.id) {
    setViewerLogId(activeLog.id);
    setSearchQuery("");
    setActiveMatchIndex(0);
    setHoveredEvidenceId(null);
    setFocusedEvidenceId(null);
    setHoveredLine(null);
    setFocusedSignalLine(null);
    setViewer(null);
  }

  useEffect(() => {
    if (auxTab !== "report" || focusedSignalLine === null) return;
    const row = document.querySelector<HTMLElement>(`[data-testid="rawlog-line-${focusedSignalLine}"]`);
    row?.scrollIntoView({ block: "center" });
    row?.focus({ preventScroll: true });
  }, [auxTab, focusedSignalLine]);

  const liveMessage = hasActiveLog ? `已切换到 ${activeLog.fileName}，${logStatusLabels[activeLog.status]}${activeLog.status === "Complete" ? `，置信度 ${formatPercent(activeLog.confidence)}` : ""}` : "暂无日志记录，请上传日志。";
  const changeSearchQuery = (value: string) => {
    setSearchQuery(value);
    setActiveMatchIndex(0);
  };
  const lastMatch = Math.max(matchLines.length - 1, 0);
  if (activeMatchIndex > lastMatch) setActiveMatchIndex(lastMatch);

  if (pendingUpload && state.logs.some((log) => !pendingUpload.previousLogIds.has(log.id))) {
    setPendingUpload(null);
    setUploadDialogOpen(false);
  }

  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f" && searchInputRef.current) {
        event.preventDefault();
        searchInputRef.current?.focus();
      }
    };

    window.addEventListener("keydown", focusSearch);
    return () => window.removeEventListener("keydown", focusSearch);
  }, []);

  const focusEvidence = (id: string) => {
    setFocusedEvidenceId(id);
    const evidence = activeLog.evidence.find((item) => item.id === id);
    const firstLine = evidence?.lineNumbers[0];
    if (!firstLine || (evidence?.filePath && evidence.filePath !== rawFilePath)) {
      return;
    }

    document.querySelector(`[data-testid="rawlog-line-${firstLine}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
  };

  const focusLineEvidence = useCallback((lineNumber: number) => {
    const evidence = evidenceByLine.get(lineNumber)?.[0];
    if (!evidence) {
      return;
    }

    setFocusedEvidenceId(evidence.id);
    document.getElementById(`evidence-card-${evidence.id}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [evidenceByLine]);

  const onPrimary = () => {
    if (!canOpenParameters || !hasActiveLog) {
      return;
    }

    const params = new URLSearchParams();

    if (activeLog.relatedParameterId && activeLog.relatedParameterProjectId) {
      params.set("project", activeLog.relatedParameterProjectId);
      params.set("bindingId", activeLog.relatedParameterId);
    } else if (activeLog.relatedParameterId && !logActions) {
      params.set("parameter", activeLog.relatedParameterId);
    }
    params.set("logId", activeLog.id);

    onNavigate(`/parameters?${params.toString()}`);
  };

  const onExport = () => {
    if (!hasActiveLog) {
      return;
    }

    const markdown = [
      `# ${activeLog.fileName}`,
      "",
      `- 状态：${logStatusLabels[activeLog.status]}`,
      `- 严重度：${SEVERITY_LABELS[activeLog.severity]}`,
      `- 置信度：${formatPercent(activeLog.confidence)}`,
      `- 上传时间：${formatLogDateTime(activeLog.capturedAt)}`,
      "",
      "## 结论",
      activeLog.conclusion,
      "",
      "## 影响",
      activeLog.impact,
      "",
      "## 证据链",
      ...activeLog.evidence.flatMap((evidence, index) => [
        `### 证据 ${String(index + 1).padStart(2, "0")} · ${STAGE_LABELS[evidence.stageId]}`,
        ...evidence.lineNumbers.map((lineNumber) => evidence.filePath ? `> ${evidence.filePath}:${lineNumber}` : `> \`${activeLog.rawLines[lineNumber - 1] ?? ""}\``),
        "",
        `**推断**：${evidence.inference}`,
        "",
        `**处置**：${evidence.suggestedAction}`,
        ""
      ])
    ].join("\n");
    const url = URL.createObjectURL(new Blob([markdown], { type: "text/markdown;charset=utf-8" }));
    const link = document.createElement("a");

    link.href = url;
    link.download = `${activeLog.fileName}-analysis.md`;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    dispatch({ type: "ADD_NOTIFICATION", message: "报告已导出" });
  };

  const onCopyLink = async () => {
    if (!hasActiveLog) {
      return;
    }

    const link = new URL("/logs", window.location.origin);

    link.searchParams.set("logId", activeLog.id);

    try {
      await navigator.clipboard.writeText(link.toString());
      dispatch({ type: "ADD_NOTIFICATION", message: "分析链接已复制" });
    } catch {
      dispatch({ type: "ADD_NOTIFICATION", message: "浏览器不支持剪贴板写入" });
    }
  };

  const onAskAgent = () => {
    dispatchXiaozeOpenHandoff({});
  };

  // Distil-to-knowledge (design D15): pre-fills a knowledge draft from this
  // analysis record and hands off into the /knowledge draft editor deep link.
  const canDistil = Boolean(canOpenKnowledge && knowledgeRepository && knowledgeCapability?.canEdit);
  const onDistil = useCallback(async () => {
    if (!canDistil || !knowledgeRepository || !hasActiveLog || distilPending) {
      return;
    }
    setDistilPending(true);
    try {
      const draft = await knowledgeRepository.distillFromLog(activeLog.id);
      dispatch({ type: "ADD_NOTIFICATION", message: "已生成知识草稿，请在知识库中审阅后发布" });
      onNavigate(knowledgeEntryHref({ entryId: draft.id }));
    } catch (error) {
      dispatch({
        type: "ADD_NOTIFICATION",
        message: presentError(error, "沉淀为知识失败，请稍后重试")
      });
    } finally {
      setDistilPending(false);
    }
  }, [activeLog.id, canDistil, dispatch, distilPending, hasActiveLog, knowledgeRepository, onNavigate]);

  const selectedFeedbackLog = feedbackLogId ? state.logs.find((log) => log.id === feedbackLogId) ?? null : null;
  const submitFeedback = async (log: LogRecord, rating: "helpful" | "not_helpful", note?: string) => {
    if (feedbackPending) return;
    setFeedbackPending(true);
    setFeedbackError(null);
    try {
      await logActions?.submitFeedback({ logId: log.id, rating, ...(note ? { note } : {}) });
      setFeedbackRatings((current) => ({ ...current, [log.id]: rating }));
      setFeedbackLogId(null);
      dispatch({ type: "ADD_NOTIFICATION", message: "已提交分析反馈" });
    } catch (error) {
      setFeedbackError(presentError(error, "反馈提交失败，请重试。"));
    } finally {
      setFeedbackPending(false);
    }
  };
  const openUploadDialog = useCallback(() => setUploadDialogOpen(true), [setUploadDialogOpen]);

  useEffect(() => {
    if (!uploadDialogOpen || !logActions) {
      return;
    }

    let cancelled = false;
    void logActions.listLogDomains().then((domains) => {
      if (!cancelled) {
        setUploadLogDomains(domains.filter((domain) => domain.currentRevision?.publishedAt !== null));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [logActions, uploadDialogOpen]);

  const handleUploadLog = useCallback(
    async (files: File[], supported: boolean, question?: string, logDomainId?: string, relatedParameterPin?: LogRelatedParameterPin, sourceVersion?: string, skillSelection?: "generic") => {
      const file = files[0];
      if (!logActions) {
        dispatch({ type: "SIMULATE_LOG_UPLOAD", fileName: file.name, supported, question });
        setUploadDialogOpen(false);
        return;
      }

      const beforeLogIds = new Set(state.logs.map((log) => log.id));
      setPendingUpload({ fileName: file.name, previousLogIds: beforeLogIds });

      try {
        await logActions.upload({ file, files, analysisQuestion: question, skillId: logDomainId, sourceVersion,
          ...(skillSelection ? { skillSelection } : {}),
          ...(relatedParameterPin ? { relatedParameterPin } : {}) });
      } catch (error) {
        setPendingUpload(null);
        throw error;
      }
    },
    [dispatch, logActions, state.logs, setUploadDialogOpen]
  );
  const handleRetryLog = useCallback(() => {
    if (!logActions) {
      setUploadDialogOpen(true);
      return;
    }

    if (retryPending) return;
    setRetryPending(true);
    setRetryError(null);
    void logActions.rerun({ logId: activeLog.id, analysisQuestion: activeLog.analysisQuestion }, { notifyOnFailure: false })
      .catch((error: unknown) => {
        if (error instanceof WiseEffApiError && error.details.reason === "related-parameter-unavailable") {
          setRetryError({ logId: activeLog.id, message: toUserErrorMessage(error) });
          return;
        }
        const message = error instanceof WiseEffApiError && error.code === "INTERNAL_ERROR"
          ? "服务暂时不可用，请稍后重试。" : presentError(error, "服务暂时不可用，请稍后重试。");
        setRetryError({ logId: activeLog.id, message: `${message}${error instanceof WiseEffApiError && error.requestId ? `（请求编号 ${error.requestId}）` : ""}` });
      })
      .finally(() => setRetryPending(false));
  }, [activeLog.analysisQuestion, activeLog.id, logActions, retryPending, setUploadDialogOpen]);

  return (
    <DesignProvider><div className="logs-v2">
      <div role="status" aria-live="polite" aria-label="日志切换状态" className="sr-only" data-testid="log-live-region">
        {liveMessage}
      </div>
      <LogsPageHeader />
      {pendingDeletions.length > 0 || deletionReceiptError ? <section aria-label="存储清理未完成" className="space-y-2 rounded-lg border p-4">
        {deletionReceiptError ? <p role="alert">{deletionReceiptError} <Button {...actionStyle("outline")} onClick={() => setReceiptRefresh((value) => value + 1)}>重试加载</Button></p> : null}
        {pendingDeletions.map((item) => <div key={item.logId} className="flex items-center justify-between gap-3 text-sm">
          <span className="break-all">存储清理未完成：{item.logId}（{item.pendingObjects} 个对象）</span>
          <Button {...actionStyle("outline")} onClick={() => setDeletionLogId(item.logId)}>重试清理</Button>
        </div>)}
      </section> : null}
      {hasActiveLog ? <NavigatorWorkbench
        pageKey="logs"
        navigatorLabel="日志记录"
        taskLabel="日志任务区"
        toolbar={<div className="logs-current-log">
          <FileText size={18} aria-hidden="true" />
          <div><strong title={activeLog.fileName}>{activeLog.fileName}</strong>
            <span>{logStatusLabels[activeLog.status]} · 共 {state.logs.length} 条日志</span></div>
        </div>}
        primaryAction={hasActiveLog ? <Button {...actionStyle("primary")} onClick={openUploadDialog}>
          <Upload size={16} />上传新日志
        </Button> : undefined}
        navigator={<LogHistory logs={state.logs} activeId={activeLog.id} onSelect={setSelectedLogId} />}
      >
      <div className="logs-task-header" role="group" aria-label="日志视图">
        <ViewSwitch variant="tabs" ariaLabel="日志辅助信息" value={auxTab}
          onValueChange={(value) => setAuxTab(value as LogsAuxTab)}
          items={([["report", "报告"], ["signals", "信号"], ["files", "文件"], ["trace", "分析轨迹"]] as const)
            .filter(([value]) => value !== "trace" || canViewTrace)
            .map(([value, label]) => ({ value, label, id: `logs-aux-tab-${value}`, panelId: `logs-aux-${value}` }))} />
        {activeLog.canDelete && logRepository?.previewLogDeletion && logRepository.purgeLog ? <Button {...actionStyle("destructive", "sm")} onClick={() => setDeletionLogId(activeLog.id)}>删除日志</Button> : null}
      </div>
      <TabPanel className="logs-task-panel" role="tabpanel" id={`logs-aux-${auxTab}`} aria-labelledby={`logs-aux-tab-${auxTab}`}>
      {auxTab === "report" ? <LogConclusionCard
          organizationId={new URLSearchParams(search).get("organizationId") ?? undefined}
          log={activeLog}
          canViewSkill={canViewTrace}
          canOpenKnowledge={canOpenKnowledge}
          onNavigate={onNavigate}
          onAskAgent={onAskAgent}
          onCopyLink={onCopyLink}
          onDistil={canDistil ? onDistil : undefined}
          distilPending={distilPending}
          onSaveCase={canViewTrace && activeLog.status === "Complete" && activeLog.logDomainId && logRepository?.getAnalysisCasePrefill && logRepository.createAnalysisCase ? () => {
            setCasePending(true);
            void logRepository.getAnalysisCasePrefill!(activeLog.id).then((prefill) => setCasePrefill({ ...prefill, sourceRecordId: activeLog.id }))
              .catch((cause) => dispatch({ type: "ADD_NOTIFICATION", message: presentError(cause, "无法加载测试用例，请重试。") }))
              .finally(() => setCasePending(false));
          } : undefined}
          casePending={casePending}
          onExport={onExport}
          feedbackRating={feedbackRatings[activeLog.id]}
          feedbackPending={feedbackPending}
          feedbackError={selectedFeedbackLog ? null : feedbackError}
          onFeedback={(rating) => { setFeedbackError(null); if (rating === "helpful") void submitFeedback(activeLog, rating); else setFeedbackLogId(activeLog.id); }}
          onPrimary={canOpenParameters ? onPrimary : undefined}
          relatedParameterLocated={Boolean(activeLog.relatedParameterId && (activeLog.relatedParameterProjectId || !logActions))}
          relatedParameterUnlocated={relatedParameterUnlocated}
          onRetry={activeLog.status === "Failed" ? openUploadDialog : handleRetryLog}
          retryPending={retryPending}
        /> : null}
      {retryError?.logId === activeLog.id ? <p role="alert">{retryError.message}</p> : null}
      {auxTab === "trace" ? (canViewTrace ? <LogTraceTab key={`${activeLog.id}:${activeLog.updatedAtIso}`} logId={activeLog.id} analysis={activeLog} repository={logRepository}
        onOpenLine={(file, line, lines) => setViewer({ file, lines: lines ?? [line] })} /> : null)
        : auxTab === "signals" ? <SignalsTab summary={activeLog.signalSummary} rawFilePath={rawFilePath} rawLineCount={activeLog.rawLines.length} fileCount={activeLog.files?.length || 1}
        allFilesAvailable={Boolean(logRepository?.getLogLines)}
        onAnchor={(anchor) => {
          if (logRepository?.getLogLines) { setViewer({ file: anchor.file, lines: [anchor.line] }); return; }
          changeSearchQuery(""); setFocusedSignalLine(anchor.line); setAuxTab("report");
        }} />
        : auxTab === "files" ? <LogFilesTable log={activeLog} /> : <div className="logs-v2-main">

        {activeLog.status !== "Failed" ? (
          <>
            {activeLog.status === "Processing" ? <LogStageTimeline stage={activeLog.stage} status={activeLog.status} /> : null}
            {activeLog.status === "Complete" ? <>
            <section className="analysis-card logs-v2-analysis" aria-label="分析结果">
              <PanelHeader title="分析结果" />
              {(activeLog.files?.filter((file) => file.status === "analyzed").length ?? 0) > 1
                ? <p className="px-3 text-sm text-muted-foreground">当前原始日志：{rawFilePath}；证据按各自文件与行号定位。</p> : null}
              {rawFile && activeLog.rawLines.length > 0 && activeLog.rawLines.length < rawFile.lineCount
                ? <p className="px-3 text-sm text-muted-foreground">原始日志预览：前 {activeLog.rawLines.length} 行，共 {rawFile.lineCount} 行。点击证据或信号查看更多上下文。</p> : null}
              <div className="logs-v2-split">
                <RawLogViewer
                  key={activeLog.id}
                  activeMatchIndex={activeMatchIndex}
                  evidenceByLine={evidenceByLine}
                  focusedEvidenceId={focusedEvidenceId}
                  focusedSignalLine={focusedSignalLine}
                  hoveredEvidenceId={hoveredEvidenceId}
                  hoveredLine={hoveredLine}
                  matchLines={matchLines}
                  rawLines={activeLog.rawLines}
                  searchInputRef={searchInputRef}
                  searchQuery={searchQuery}
                  onActiveMatchIndexChange={setActiveMatchIndex}
                  onClickLine={focusLineEvidence}
                  onHoverLine={setHoveredLine}
                  onSearchQueryChange={changeSearchQuery}
                />
                <EvidenceChainPanel
                  loadSourceExcerpt={logRepository?.getSourceEvidence ? (evidenceId) => logRepository.getSourceEvidence!(activeLog.id, evidenceId) : undefined}
                  rawFilePath={rawFilePath}
                  evidence={activeLog.evidence}
                  focusedEvidenceId={focusedEvidenceId}
                  hoveredLine={hoveredLine}
                  rawLines={activeLog.rawLines}
                  onClickEvidence={focusEvidence}
                  onHoverEvidence={setHoveredEvidenceId}
                  onOpenFile={(file, lines) => setViewer({ file, lines })}
                />
              </div>
            </section>
            </> : null}
          </>
        ) : null}
        {hasActiveLog && activeLog.status === "Complete" && knowledgeRepository && knowledgeCapability?.canView ? (
          <RelatedKnowledgeSection logId={activeLog.id} repository={knowledgeRepository} onNavigate={canOpenKnowledge ? onNavigate : undefined} />
        ) : null}
      </div>}
      </TabPanel>
      </NavigatorWorkbench> : <section className="logs-empty-state" aria-label="日志任务区">
        <SectionEmpty icon={<FileText aria-hidden size={20} />} message="还没有日志" actionLabel="上传日志" onAction={openUploadDialog} />
      </section>}
      {deletionLogId && logRepository?.previewLogDeletion ? <LogDeletionPreviewDialog key={deletionLogId}
        logId={deletionLogId} loadPreview={logRepository.previewLogDeletion} purge={logRepository.purgeLog}
        initialStatus={pendingDeletions.find((item) => item.logId === deletionLogId)}
        loadStatus={logRepository.getLogDeletionStatus} onClose={() => setDeletionLogId(null)}
        onDeleted={(item) => {
          if (!committedLogs.current) return;
          const remaining = committedLogs.current.filter((log) => log.id !== deletionLogId);
          setReceiptRefresh((value) => value + 1);
          setPendingDeletions((items) => [...items.filter((pending) => pending.logId !== item.logId), ...(item.objects === "pending" ? [item] : [])]);
          logActions?.forgetLog?.(deletionLogId);
          dispatch({ type: "HYDRATE_LOG_RUNTIME", logs: remaining });
          setSelectedLogId(remaining[0]?.id ?? "");
          setSelectedLogDetail(null);
        }} /> : null}
      {casePrefill ? <AnalysisCaseDialog title="存为分析用例" initial={casePrefill} availableFiles={casePrefill.files}
        originalUploads={casePrefill.originalUploads} sourceDegradation={casePrefill.sourceDegradation} onClose={() => setCasePrefill(null)} onSave={async (input) => {
        await logRepository!.createAnalysisCase!(casePrefill.skillId, { ...input, sourceRecordId: casePrefill.sourceRecordId });
        dispatch({ type: "ADD_NOTIFICATION", message: "已保存为分析用例" });
      }} /> : null}
      {uploadDialogOpen ? (
        <UploadLogDialog
          accept={logActions ? null : mockLogUploadAccept}
          archivesSupported={!!logActions}
          domains={uploadLogDomains}
          recommendationRepository={logActions ? logRepository : undefined}
          parameterRepository={logActions ? runtime?.parameterRepository : undefined}
          parameterCatalogRepository={logActions ? runtime?.parameterCatalogRepository : undefined}
          onClose={() => setUploadDialogOpen(false)}
          onUpload={handleUploadLog}
        />
      ) : null}
      {selectedFeedbackLog ? (
        <LogAnalysisFeedbackDialog
          log={selectedFeedbackLog}
          pending={feedbackPending}
          error={feedbackError}
          onClose={() => {
            if (feedbackPending) return;
            setFeedbackLogId(null);
            setFeedbackError(null);
          }}
          onSubmit={(note) => { void submitFeedback(selectedFeedbackLog, "not_helpful", note); }}
        />
      ) : null}
      {/* Reducer notifications render through the global AppToastLayer in both runtime modes. */}
      {viewer ? <LogFileDrawer key={`${activeLog.id}:${viewer.file}:${viewer.lines.join(",")}`} file={viewer.file} citedLines={viewer.lines}
        readLines={readViewerLines} onClose={() => setViewer(null)} /> : null}
    </div></DesignProvider>
  );
}

const historyPageSize = 50;

// Keep typing in the log viewer and hovering evidence from repainting the history.
const LogHistory = memo(function LogHistory({ logs, activeId, onSelect }: {
  logs: LogRecord[];
  activeId: string;
  onSelect: (id: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [browse, setBrowse] = useState<{ activeId: string; page: number } | null>(null);
  const sorted = useMemo(() => [...logs].sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt)), [logs]);
  const query = search.trim().toLocaleLowerCase();
  const filtered = useMemo(() => sorted.filter((log) =>
    (status === "all" || log.status === status) && (!query || log.fileName.toLocaleLowerCase().includes(query))
  ), [sorted, query, status]);
  // New uploads and restored deep links open the page containing the selection.
  const selectedIndex = filtered.findIndex((log) => log.id === activeId);
  const selectedPage = Math.floor(Math.max(0, selectedIndex) / historyPageSize) + 1;
  const pages = Math.max(1, Math.ceil(filtered.length / historyPageSize));
  const page = browse?.activeId === activeId ? Math.min(browse.page, pages) : selectedPage;
  return <aside className="logs-aux-panel" aria-label="历史日志记录">
    <div className="logs-history-filters">
      <SearchField value={search} onValueChange={(value) => { setSearch(value); setBrowse(null); }}
        ariaLabel="搜索日志记录" placeholder="搜索文件名" />
      <SelectControl ariaLabel="日志状态" value={status} onValueChange={(value) => { setStatus(value); setBrowse(null); }}
        options={[{ value: "all", label: "全部" }, { value: "Complete", label: "已完成" }, { value: "Processing", label: "处理中" }, { value: "Failed", label: "失败" }]} />
      {pages > 1 ? <nav className="flex flex-wrap items-center justify-between gap-1" aria-label="历史日志分页">
        <Button {...actionStyle("outline", "sm")} disabled={page === 1} onClick={() => setBrowse({ activeId, page: page - 1 })}>上一页</Button>
        <span aria-live="polite">{page} / {pages}</span>
        <Button {...actionStyle("outline", "sm")} disabled={page === pages} onClick={() => setBrowse({ activeId, page: page + 1 })}>下一页</Button>
      </nav> : null}
    </div>
    <div className="history-panel">
      {filtered.slice((page - 1) * historyPageSize, page * historyPageSize).map((log) => (
        <Button {...actionStyle("ghost")} aria-pressed={log.id === activeId} className={log.id === activeId ? "history-item active" : "history-item"}
          key={log.id} onClick={() => { setBrowse(null); onSelect(log.id); }}>
          <strong title={log.fileName}>{log.fileName}</strong>
          <span className="logs-history-detail">
            <span className="logs-history-status">{logStatusLabels[log.status]}</span>
            <time>{formatLogDateTime(log.capturedAt)}</time>
          </span>
        </Button>
      ))}
      {!filtered.length ? <SectionEmpty icon={<FileText aria-hidden size={20} />} message="没有匹配的日志记录" /> : null}
    </div>
  </aside>;
});

function isSupportedLogFile(fileName: string, archivesSupported = false) {
  return isSupportedLogUploadFileName(fileName, archivesSupported);
}

const UNCATEGORIZED_LOG_DOMAIN_VALUE = "";
const AUTO_LOG_SKILL_VALUE = "__auto__";

function recommendationReasonLabel(reason: LogSkillRecommendationReason) {
  const ref = reason.ref ?? "";
  switch (reason.source) {
    case "skill-glob": return `适用文件规则 ${ref}${reason.role ? `（${reason.role}）` : ""}`;
    case "extractor-glob": return `抽取规则文件 ${ref}`;
    case "extractor": return `抽取规则 ${ref} 命中`;
    case "signal": return `信号规则「${ref}」命中`;
    case "format-timestamp": return "时间戳格式匹配";
    case "format-severity": return `${ref === "error" ? "错误" : ref === "warn" ? "警告" : ref === "info" ? "信息" : ref} 级别格式匹配`;
    default: return reason.kind === "file" ? "适用文件匹配" : "日志特征匹配";
  }
}

function RecommendationReasons({ reasons, label }: { reasons: LogSkillRecommendationReason[]; label: string }) {
  return <>
    <ul className="log-skill-reasons" aria-label={label}>
      {reasons.slice(0, 5).map((reason, index) => <li key={index}>
        <code className="log-skill-reason-file">{reason.file}</code><span>{recommendationReasonLabel(reason)}</span>
      </li>)}
    </ul>
    {reasons.length > 5 ? <p className="log-skill-reasons-more">另有 {reasons.length - 5} 条</p> : null}
  </>;
}

function UploadLogDialog({
  accept = mockLogUploadAccept,
  archivesSupported = false,
  domains = [],
  recommendationRepository,
  parameterRepository,
  parameterCatalogRepository,
  onClose,
  onUpload
}: {
  accept?: string | null;
  archivesSupported?: boolean;
  domains?: LogDomain[];
  recommendationRepository?: Pick<LogAnalysisRepository, "recommendLogSkills">;
  parameterRepository?: Pick<ParameterRepository, "listProjects">;
  parameterCatalogRepository?: Pick<ParameterCatalogRepository, "listProtectedProjectBindings">;
  onClose: () => void;
  onUpload: (files: File[], supported: boolean, question?: string, logDomainId?: string,
    relatedParameterPin?: LogRelatedParameterPin, sourceVersion?: string, skillSelection?: "generic") => Promise<void> | void;
}) {
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [uploadError, setUploadError] = useState("");
  const [selectionError, setSelectionError] = useState("");
  const [question, setQuestion] = useState("");
  const [selectedDomainId, setSelectedDomainId] = useState<string>(AUTO_LOG_SKILL_VALUE);
  const recommendationRequest = useMemo(() => ({ selectedFiles, recommendationRepository }), [selectedFiles, recommendationRepository]);
  const [recommendationResult, setRecommendationResult] = useState<{
    request: typeof recommendationRequest; value: LogSkillRecommendations | null
  } | null>(null);
  const recommendation = recommendationResult?.request === recommendationRequest ? recommendationResult.value : null;
  const recommending = selectedFiles.length > 0 && recommendationRepository?.recommendLogSkills && recommendationResult?.request !== recommendationRequest;
  const recommended = recommendation?.recommendations.find((item) => item.skillId === recommendation.recommendedSkillId);
  const recommendedDomain = domains.find((domain) => domain.id === recommended?.skillId);
  const resolvedDomainId = selectedDomainId === AUTO_LOG_SKILL_VALUE ? recommendedDomain?.id
    : selectedDomainId === UNCATEGORIZED_LOG_DOMAIN_VALUE ? undefined : selectedDomainId;
  const manualSelection = selectedDomainId !== AUTO_LOG_SKILL_VALUE;
  const [sourceVersion, setSourceVersion] = useState("");
  const readySourceVersions = domains.find((domain) => domain.id === resolvedDomainId)?.readySourceVersions ?? [];
  const [supported, setSupported] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [projectId, setProjectId] = useState("");
  const [bindingRefresh, setBindingRefresh] = useState(0);
  const projectRequest = useMemo(() => ({ parameterRepository, bindingRefresh }), [parameterRepository, bindingRefresh]);
  const bindingRequest = useMemo(() => ({ projectRequest, parameterCatalogRepository, projectId }), [projectRequest, parameterCatalogRepository, projectId]);
  const [projectResult, setProjectResult] = useState<{
    request: typeof projectRequest; items: ProjectSummary[]; error?: string
  } | null>(null);
  const [bindingResult, setBindingResult] = useState<{
    request: typeof bindingRequest; items: CatalogProtectedProjectBindingListResponse["items"]; error?: string
  } | null>(null);
  const [selection, setSelection] = useState<{ request: typeof bindingRequest; id: string } | null>(null);
  const bindingId = selection?.request === bindingRequest ? selection.id : "";
  const projects = projectResult?.request === projectRequest ? projectResult.items : [];
  const bindings = bindingResult?.request === bindingRequest ? bindingResult.items : [];
  const bindingLoading = Boolean(projectId && parameterRepository && bindingResult?.request !== bindingRequest);
  const bindingError = (bindingResult?.request === bindingRequest && bindingResult.error)
    || (projectResult?.request === projectRequest && projectResult.error);
  const binding = bindings.find((item) => item.projectId === projectId && item.id === bindingId);
  const relatedParameterPin: LogRelatedParameterPin | undefined = binding ? {
    kind: "canonical-pin", projectId, bindingId: binding.id,
    definitionRevisionId: binding.effectiveRevisionId!
  } : undefined;
  const associationReady = !projectId || Boolean(!bindingLoading && !bindingError && relatedParameterPin);

  useEffect(() => {
    const { recommendationRepository, selectedFiles } = recommendationRequest;
    const recommend = recommendationRepository?.recommendLogSkills;
    if (!recommend || !selectedFiles.length) return;
    const controller = new AbortController();
    const finish = (value: LogSkillRecommendations | null) => {
      if (!controller.signal.aborted) setRecommendationResult({ request: recommendationRequest, value });
    };
    // Advisory only: reading archives and scoring share a three-second deadline.
    const timeout = window.setTimeout(() => { finish(null); controller.abort(); }, 3000);
    void readRecommendationHeads(selectedFiles, controller.signal)
      .then((files) => controller.signal.aborted ? null : recommend(files, controller.signal))
      .then(finish, () => finish(null))
      .finally(() => window.clearTimeout(timeout));
    return () => { controller.abort(); window.clearTimeout(timeout); };
  }, [recommendationRequest]);

  useEffect(() => {
    const { parameterRepository } = projectRequest;
    if (!parameterRepository) return;
    let cancelled = false;
    void parameterRepository.listProjects().then((items) => {
      if (!cancelled) setProjectResult({ request: projectRequest, items });
    }).catch((cause) => {
      if (!cancelled) setProjectResult({ request: projectRequest, items: [], error: presentError(cause, "加载可关联项目失败；可以不关联参数上传。") });
    });
    return () => { cancelled = true; };
  }, [projectRequest]);

  useEffect(() => {
    const { projectRequest, parameterCatalogRepository, projectId } = bindingRequest;
    if (!projectId || !projectRequest.parameterRepository) return;
    let cancelled = false;
    void (parameterCatalogRepository?.listProtectedProjectBindings?.(projectId)
      ?? Promise.reject(new Error("Canonical binding reader unavailable"))).then(({ items }) => {
      if (cancelled) return;
      setBindingResult({ request: bindingRequest, items: items.filter((item) =>
        item.projectId === projectId && item.id && item.effectiveRevisionId && item.currentValueId) });
    }).catch((cause) => {
      if (!cancelled) setBindingResult({ request: bindingRequest, items: [], error: presentError(cause, "加载项目参数失败；请重试或取消关联。") });
    });
    return () => { cancelled = true; };
  }, [bindingRequest]);

  const selectFiles = (files: File[]) => {
    setSelectedFiles(files);
    if (!manualSelection) setSourceVersion("");
    const limitError = files.length > 2000 ? "文件数超过默认 2000 个上限，实际以服务端配置为准。"
      : files.reduce((sum, file) => sum + file.size, 0) > 100 * 1024 * 1024 ? "上传总大小超过默认 100 MiB 上限，实际以服务端配置为准。"
      : files.length > 1 && files.some((file) => /\.(gz|tgz|zip|tar)$/i.test(file.name)) ? "请选择多个文本文件或一个压缩包。"
      : new Set(files.map((file) => file.name)).size !== files.length ? "不能上传同名文件。" : "";
    setSelectionError(limitError);
    setUploadError("");
    const nextSupported = !limitError && ((archivesSupported && files.length > 1)
      || files.every((file) => isSupportedLogFile(file.name, archivesSupported)));
    setSupported(nextSupported);
  };

  const uploadSelected = () => {
    if (!selectedFiles.length || selectionError || uploading || !associationReady) {
      return;
    }
    setUploading(true);
    void Promise.resolve(onUpload(selectedFiles, supported, question, manualSelection ? resolvedDomainId : undefined, relatedParameterPin,
      readySourceVersions.includes(sourceVersion) ? sourceVersion : undefined,
      manualSelection && !resolvedDomainId ? "generic" : undefined))
      .catch((error) => setUploadError(presentError(error, "上传失败，请重试。")))
      .finally(() => setUploading(false));
  };

  return (
    <ModalDialog open onDismiss={uploading ? undefined : onClose} className="confirm-dialog upload-dialog">
      {({ titleId }) => (
        <>
        <div className="upload-dialog__header">
          <div>
            <h2 id={titleId}><strong>上传日志</strong></h2>
          </div>
          <Button {...actionStyle("ghost")} htmlType="button" aria-label="关闭上传日志" disabled={uploading} onClick={onClose}>
            <X size={18} />
          </Button>
        </div>
        <FileDropZone label="选择日志文件" accept={accept ?? undefined} multiple disabled={uploading} files={selectedFiles}
          onSelect={selectFiles} onRemove={(index) => selectFiles(selectedFiles.filter((_, at) => at !== index))}
          hint={archivesSupported ? "支持 .log、.txt、.csv、.json 文本日志，或一个 .tar、.tar.gz、.tgz、.zip、.gz 压缩包。" : "支持 .log、.txt、.csv、.json 文本日志；演示模式将模拟创建分析任务。"} />
        {selectionError || uploadError ? <p role="alert">{selectionError || uploadError}</p> : null}
        <label className="upload-question-field" htmlFor="upload-log-domain">
          <span>分析技能（可选）</span>
          <SelectControl
            id="upload-log-domain"
            ariaLabel="分析技能（可选）"
            value={selectedDomainId}
            disabled={uploading}
            onValueChange={(value) => {
              setSelectedDomainId(value);
              setSourceVersion("");
            }}
            options={[{ value: AUTO_LOG_SKILL_VALUE, label: recommendedDomain ? `${recommendedDomain.name}（推荐）` : "自动推荐（无匹配时通用分析）" },
              { value: UNCATEGORIZED_LOG_DOMAIN_VALUE, label: "不使用技能（通用分析）" }, ...domains
                .filter((domain) => domain.id !== recommendedDomain?.id || domain.id === selectedDomainId)
                .map((domain) => ({ value: domain.id, label: domain.name, hidden: domain.id === recommendedDomain?.id }))]}
          />
        </label>
        {recommending ? <p role="status" className="text-sm text-muted-foreground">正在推荐分析技能…</p> : null}
        {recommended && recommendedDomain ? <div className="text-sm text-muted-foreground">
          <p>推荐：{recommendedDomain.name} · {recommended.reasons[0] ? `匹配 ${recommended.reasons[0].file}` : "匹配日志特征"}（{recommended.reasons.length} 条理由）</p>
          <details><summary>查看理由</summary><RecommendationReasons reasons={recommended.reasons} label="技能推荐理由" /></details>
        </div> : null}
        {readySourceVersions.length || parameterRepository ? <details className="upload-advanced-options">
          <summary>高级选项</summary>
        {readySourceVersions.length ? (
          <label className="upload-question-field" htmlFor="upload-source-version">
            <span>源码版本（可选）</span>
            <SelectControl id="upload-source-version" ariaLabel="源码版本（可选）" ariaDescribedBy="upload-source-version-help"
              value={sourceVersion} disabled={uploading} onValueChange={setSourceVersion}
              options={[{ value: "", label: "使用默认快照" }, ...readySourceVersions.map((version) => ({ value: version, label: version }))]} />
            <span id="upload-source-version-help">选择源码快照版本；不选择时使用技能版本的默认快照。</span>
          </label>
        ) : null}
        {parameterRepository ? (
          <>
            <div className="upload-question-field">
              <label htmlFor="upload-parameter-project">关联参数的项目（可选）</label>
              <ProjectSelectControl searchable id="upload-parameter-project" ariaLabel="关联参数的项目（可选）" value={projectId} disabled={uploading}
                onValueChange={setProjectId}
                options={[{ value: "", label: "不关联参数" }, ...projects.map((project) => ({ value: project.id, platformNames: project.platformNames, label: `${project.code} · ${project.name}` }))]} />
            </div>
            {projectId ? (
              <div className="upload-question-field">
                <label htmlFor="upload-parameter-binding">项目参数</label>
                <SearchableSelectControl key={projectId} id="upload-parameter-binding" ariaLabel="项目参数" value={bindingId} disabled={uploading || bindingLoading}
                  onValueChange={(id) => setSelection({ request: bindingRequest, id })}
                  options={[{ value: "", label: bindingLoading ? "正在加载参数…" : "请选择项目参数" }, ...bindings.map((item) => ({ value: item.id, label: item.displayName || "未命名参数" }))]} />
                {!bindingLoading && !bindingError && !bindings.length ? <span>该项目暂无可关联的当前参数。</span> : null}
              </div>
            ) : null}
            {bindingError ? <p role="alert">{bindingError}{" "}
              <Button {...actionStyle("outline")} htmlType="button" disabled={uploading || bindingLoading}
                onClick={() => setBindingRefresh((value) => value + 1)}>重试加载关联参数</Button>
            </p> : null}
          </>
        ) : null}
        </details> : null}
        <label className="upload-question-field" htmlFor="upload-analysis-question">
          <span>分析问题（可选）</span>
          <Input.TextArea
            id="upload-analysis-question"
            disabled={uploading}
            value={question}
            placeholder="例如：为什么充电后段降频？"
            rows={3}
            onChange={(event) => setQuestion(event.target.value)}
          />
        </label>
        {selectedFiles.length && !supported && !selectionError ? <p className="text-sm text-muted-foreground">未识别文件扩展名，可仍然上传，由服务端校验是否为文本日志。</p> : null}
        <div className="upload-dialog__actions">
            <Button {...actionStyle("outline")} className="subtle" htmlType="button" disabled={uploading} onClick={onClose}>
              取消
            </Button>
            {!(selectedFiles.length && !supported && !selectionError) ? <Button {...actionStyle("primary")} className="button primary" htmlType="button" aria-busy={uploading ? "true" : undefined} disabled={!selectedFiles.length || !supported || uploading || !associationReady} onClick={uploadSelected}>
              开始分析
            </Button> : null}
          {selectedFiles.length && !supported && !selectionError ? (
            <Button {...actionStyle("outline")} className="subtle" htmlType="button" aria-busy={uploading ? "true" : undefined} disabled={uploading || !associationReady} onClick={uploadSelected}>
              仍然上传
            </Button>
          ) : null}
        </div>
        </>
      )}
    </ModalDialog>
  );
}

function LogsPageHeader() {
  useTopBarActions(null, []);

  return null;
}

function ConfidenceBar({
  value,
  status,
}: {
  value: number;
  status: LogRecord["status"];
}) {
  const percent = normalizePercentValue(value);
  const tone = status === "Processing" ? "indeterminate" : percent >= 90 ? "high" : percent >= 70 ? "mid" : "low";

  return (
    <div className={classNames("confidence-bar", `confidence-bar--${tone}`)}>
      <div>
        <span>置信度</span>
        <strong>{formatPercent(value)}</strong>
      </div>
      <div aria-label="分析置信度" aria-valuemax={100} aria-valuemin={0} aria-valuenow={percent} role="progressbar">
        <i style={{ width: `${Math.min(percent, 100)}%` }} />
      </div>
    </div>
  );
}

function AnalysisProvenanceBadges({ log, canViewSkill, canOpenKnowledge, onNavigate, organizationId }: { log: LogRecord; canViewSkill: boolean; canOpenKnowledge: boolean; onNavigate: (path: string) => void; organizationId?: string }) {
  const degraded = classifyAnalysisDegradation(log);
  const skillName = log.logDomainName ?? log.skillNameSnapshot;
  const revisionNumber = log.skillRevision?.number ?? log.skillRevisionNumberSnapshot;

  return (
    <div className="analysis-provenance" data-testid="analysis-provenance">
      <div className="analysis-provenance__badges">
        <span className="analysis-provenance__badge">{degraded?.kind === "rules-fallback" ? "规则回退"
          : degraded?.kind === "single-shot-fallback" ? degraded.label : "AI 分析"}</span>
        {degraded?.kind === "early-convergence" ? <span className="analysis-provenance__badge">提前收敛</span> : null}
        {skillName && log.skillSelection?.mode !== "generic" ? <>
          {canViewSkill && log.logDomainId && log.logDomainName ? <a className="analysis-provenance__badge" href={withOrganizationScope(`/log-admin/skills/${encodeURIComponent(log.logDomainId)}`, organizationId)}
            onClick={(event) => { event.preventDefault(); onNavigate(`/log-admin/skills/${encodeURIComponent(log.logDomainId!)}`); }}>
            技能：{skillName}{revisionNumber ? ` v${revisionNumber}` : ""}
          </a> : <span className="analysis-provenance__badge">技能：{skillName}{revisionNumber ? ` v${revisionNumber}` : ""}</span>}
          {log.skillSelection ? <span className="analysis-provenance__badge">{log.skillSelection.mode === "recommended" ? "自动推荐" : "手动选择"}</span> : null}
        </> : <span className="analysis-provenance__badge">通用分析</span>}
        {log.sourceSnapshot && log.sourceSnapshotSelection !== "none" ? (
          <span className="analysis-provenance__badge analysis-provenance__badge--domain">
            源码{log.sourceSnapshot.versionLabel ? ` ${log.sourceSnapshot.versionLabel}` : ""}
          </span>
        ) : null}
      </div>
      {log.requestedSourceVersion && log.sourceSnapshotSelection !== "matched_version" ? (
        <p className="analysis-provenance__reason">未找到源码版本 {log.requestedSourceVersion}；{log.sourceSnapshot ? "已使用默认快照。" : "没有可用的默认快照。"}</p>
      ) : null}
      {log.knowledgeRevisions?.length ? <details className="analysis-provenance__reason">
        <summary>实际检索的知识修订（{log.knowledgeRevisions.length}）</summary>
        <ul>{log.knowledgeRevisions.map(({ entryId, revisionId, pages }) => {
          const href = withOrganizationScope(knowledgeEntryHref({ entryId, ...(revisionId && pages?.length ? { revisionId, page: pages[0] } : {}) }), organizationId);
          return <li key={`${entryId}:${revisionId}`}>
            {revisionId ? <>{canOpenKnowledge ? <a href={href} onClick={(event) => {
              event.preventDefault(); onNavigate(href);
            }}>查看知识条目（已固定修订）</a> : <span>知识条目（已固定修订）</span>}
            {pages?.length ? <span> {formatKnowledgePageLabel(pages).split(/(\d+)/).map((part, index) => {
              if (!canOpenKnowledge || !/^\d+$/.test(part)) return part;
              const page = Number(part);
              const href = withOrganizationScope(knowledgeEntryHref({ entryId, revisionId, page }), organizationId);
              return <a key={index} href={href} aria-label={`打开${formatKnowledgePageLabel(page)}`}
                onClick={(event) => { event.preventDefault(); onNavigate(href); }}>{part}</a>;
            })}</span> : null}</> : <span>无权查看的条目</span>}
          </li>;
        })}</ul>
      </details> : null}
      {degraded ? (
        <p className="analysis-provenance__reason">{degraded.reason}</p>
      ) : null}
    </div>
  );
}

const verificationLabels = {
  passed: "结论验证通过。",
  revised: "报告已根据结论验证结果修订。",
  failed: "结论验证未通过，请人工复核。",
  skipped: "本次未执行结论验证。"
};

const checkStatusLabels = { done: "已完成", skipped: "已跳过", pending: "未处理" } as const;

function LogConclusionCard({
  log, canViewSkill, canOpenKnowledge, onNavigate, onAskAgent, onPrimary, relatedParameterLocated = false, organizationId,
  relatedParameterUnlocated = false, onExport, onCopyLink, onDistil, distilPending = false,
  onSaveCase, casePending = false, onFeedback, feedbackRating, feedbackPending, feedbackError, onRetry, retryPending
}: {
  log: LogRecord;
  canViewSkill: boolean;
  canOpenKnowledge: boolean;
  organizationId?: string;
  onNavigate: (path: string) => void;
  onAskAgent: () => void;
  onPrimary?: () => void;
  relatedParameterLocated?: boolean;
  relatedParameterUnlocated?: boolean;
  onExport: () => void;
  onCopyLink: () => void;
  onDistil?: () => void;
  distilPending?: boolean;
  onSaveCase?: () => void;
  casePending?: boolean;
  onFeedback: (rating: "helpful" | "not_helpful") => void;
  feedbackRating?: "helpful" | "not_helpful";
  feedbackPending: boolean;
  feedbackError: string | null;
  onRetry: () => void;
  retryPending: boolean;
}) {
  if (log.status === "Failed") return <LogErrorAlert log={log} onRetry={onRetry} />;
  const complete = log.status === "Complete";
  const verification = complete ? log.verification : undefined;
  return <section className="logs-conclusion-card" aria-labelledby="log-conclusion-title">
    <div className="logs-conclusion-head">
      <div>
        <h2 id="log-conclusion-title" className={!complete ? "logs-analyzing-anim" : undefined}>{complete ? log.conclusion : "正在分析…"}</h2>
        {complete ? <p>{log.impact}</p> : null}
      </div>
    </div>
    {verification ? <div className={verification.status === "failed" ? "analysis-provenance__reason" : "text-sm text-muted-foreground break-words"}>
      <p>{verificationLabels[verification.status]}</p>
      {verification.status !== "skipped" ? <span>
        已检查 {verification.checkedClaims} 项，其中 {verification.unsupportedClaims} 项未获证据支持。验证模型：{verification.model}
      </span> : null}
    </div> : null}
    {complete && !!log.alternativeHypotheses?.length && <div className="logs-conclusion-list">
      <h3>已排除的可能原因</h3>
      <ul>
        {log.alternativeHypotheses.map(({ statement, reason }, index) => <li key={index}>
          <strong>{statement}</strong><p>{reason}</p>
        </li>)}
      </ul>
    </div>}
    {complete && !!log.checks?.length && <div className="logs-conclusion-list">
      <h3>诊断检查项</h3>
      <ul>{log.checks.map(({ id, description, required, status, reason, anchors }) => <li key={id}>
        <strong>{description}</strong>{required ? "（必查）" : null}
        <span> · </span><span>{checkStatusLabels[status]}</span>
        {reason ? <p>{reason}</p> : null}
        {anchors.length ? <p className="text-sm text-muted-foreground">{anchors.map((anchor) => (
          `${"file" in anchor ? anchor.file || log.fileName : anchor.path}:${anchor.line}`
        )).join("、")}</p> : null}
      </li>)}</ul>
    </div>}
    <LogHeaderMeta log={log} />
    {complete ? <div className="logs-conclusion-summary">
      <AnalysisProvenanceBadges log={log} canViewSkill={canViewSkill} canOpenKnowledge={canOpenKnowledge} onNavigate={onNavigate} organizationId={organizationId} />
      <ConfidenceBar value={log.confidence} status={log.status} />
    </div> : null}
    {log.analysisQuestion ? <div className="logs-analysis-question"><strong>用户问题</strong><span>{log.analysisQuestion}</span></div> : null}
    {complete && log.historicalRunIds?.length ? <details className="text-sm text-muted-foreground">
      <summary>参考历史运行（{log.historicalRunIds.length}）</summary>
      <ul className="list-disc break-all pl-5">{log.historicalRunIds.map((id) => <li key={id}>{id}</li>)}</ul>
    </details> : null}
    {complete ? <>
      <div className="logs-conclusion-actions">
        {relatedParameterLocated && onPrimary ? <Button {...actionStyle("outline")} onClick={onPrimary}>查看关联参数</Button> : null}
        <RowActionMenu label="报告操作" triggerLabel="更多" items={[
          { id: "export", label: "导出报告", onSelect: onExport },
          { id: "copy", label: "复制链接", onSelect: onCopyLink },
          { id: "ask", label: "问小泽", onSelect: onAskAgent },
          ...(onDistil ? [{ id: "distil", label: "沉淀为知识", disabled: distilPending, onSelect: onDistil }] : []),
          ...(onSaveCase ? [{ id: "case", label: "存为分析用例", disabled: casePending, onSelect: onSaveCase }] : []),
          ...(onPrimary && !relatedParameterLocated && !relatedParameterUnlocated ? [{ id: "parameter", label: "生成参数修改请求", onSelect: onPrimary }] : []),
          { id: "retry", label: "重新分析", disabled: retryPending, onSelect: onRetry }
        ]} />
        <div role="group" aria-label="分析反馈" className="logs-conclusion-actions">
          {feedbackRating ? <span role="status">已反馈：{feedbackRating === "helpful" ? "有帮助" : "没帮助"}</span> : null}
          <Button {...actionStyle("outline", "sm")} disabled={feedbackPending} aria-pressed={feedbackRating === "helpful"} onClick={() => onFeedback("helpful")}>有帮助</Button>
          <Button {...actionStyle("outline", "sm")} disabled={feedbackPending} aria-pressed={feedbackRating === "not_helpful"} onClick={() => onFeedback("not_helpful")}>没帮助</Button>
        </div>
      </div>
      {feedbackError ? <p role="alert">{feedbackError}</p> : null}
    </> : null}
  </section>;
}

function LogHeaderMeta({ log }: { log: LogRecord }) {
  const sizeBytes = log.files?.length ? log.files.reduce((sum, file) => sum + file.sizeBytes, 0) : log.fileSizeMB * 1024 ** 2;
  return <p className="logs-header-meta">
    {log.createdByCredentialId ? `通过集成凭据 ${log.createdByCredentialName ?? "上传"}` : log.submittedBy}
    {" · "}{formatLogDateTime(log.capturedAt)}
    {log.files?.length ? <> · {log.files.length} 个文件 / {formatBytes(sizeBytes)}</> : null}
  </p>;
}

function LogAnalysisFeedbackDialog({
  log,
  pending = false,
  error = null,
  onClose,
  onSubmit
}: {
  log: LogRecord;
  pending?: boolean;
  error?: string | null;
  onClose: () => void;
  onSubmit: (issue: string) => void;
}) {
  const [issue, setIssue] = useState("");

  const submitFeedback = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    onSubmit(issue.trim());
  };

  return (
    <ModalDialog open onDismiss={onClose} className="confirm-dialog log-feedback-dialog">
      {({ titleId }) => (
      <form className="modal-form-contents" onSubmit={submitFeedback}>
        <div className="upload-dialog__header">
          <div>
            <h2 id={titleId}>
              <strong>没帮助</strong>
            </h2>
            <p>{log.fileName}</p>
          </div>
          <Button {...actionStyle("ghost")} htmlType="button" aria-label="关闭反馈分析质量" disabled={pending} onClick={onClose}>
            <X size={18} />
          </Button>
        </div>
        <label className="upload-question-field" htmlFor="log-feedback-issue">
          <span>补充说明（可选）</span>
          <Input.TextArea
            id="log-feedback-issue"
            value={issue}
            placeholder="例如：根因判断错误、证据不足"
            rows={3}
            disabled={pending}
            onChange={(event) => setIssue(event.target.value)}
          />
        </label>
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="upload-dialog__actions">
          <Button {...actionStyle("outline")} className="subtle" htmlType="button" disabled={pending} onClick={onClose}>
            取消
          </Button>
          <Button {...actionStyle("primary")} htmlType="submit" disabled={pending}>
            {pending ? "提交中…" : "提交反馈"}
          </Button>
        </div>
      </form>
      )}
    </ModalDialog>
  );
}

function LogErrorAlert({ log, onRetry }: { log: LogRecord; onRetry: () => void }) {
  // Fixed short title + one mapped reason line: the backend failureReason is
  // English and used to render twice (conclusion falls back to failureReason).
  const reason = presentErrorMessage(
    log.failureReason ?? log.conclusion,
    "日志处理失败，请重试或重新上传。"
  );
  return <section className="log-error-alert" role="alert">
    <AlertTriangle size={22} aria-hidden />
    <div>
      <strong>日志处理失败</strong>
      <p>在{STAGE_LABELS[log.stage]}阶段失败 · <span>{reason}</span></p>
      <p>{log.fileName}</p>
      <LogHeaderMeta log={log} />
      <Button {...actionStyle("outline")} onClick={onRetry}>重新上传</Button>
    </div>
  </section>;
}

function LogStageTimeline({ stage, status }: { stage: LogStageId; status: LogRecord["status"] }) {
  const order: LogStageId[] = ["parse", "pattern", "rootcause", "report"];
  const currentIndex = Math.max(0, order.indexOf(stage));

  return (
    <ol className="log-timeline" aria-label="分析流程">
      {order.map((id, index) => {
        const done = index < currentIndex || (index === currentIndex && status === "Complete");
        const current = index === currentIndex && status === "Processing";
        const failed = index === currentIndex && status === "Failed";
        const aborted = index > currentIndex && status === "Failed";
        const className = classNames(
          "log-timeline__step",
          done && "log-timeline__step--done",
          current && "log-timeline__step--current",
          failed && "log-timeline__step--failed",
          aborted && "log-timeline__step--aborted"
        );

        return (
          <li aria-current={current ? "step" : undefined} className={className} key={id}>
            <span>{failed ? "!" : done ? <Check size={14} /> : index + 1}</span>
            <small>{STAGE_LABELS[id]}{aborted ? " · 已中止" : ""}</small>
          </li>
        );
      })}
    </ol>
  );
}

function RawLogViewer({
  rawLines,
  evidenceByLine,
  hoveredEvidenceId,
  focusedEvidenceId,
  focusedSignalLine,
  hoveredLine,
  searchQuery,
  matchLines,
  activeMatchIndex,
  searchInputRef,
  onSearchQueryChange,
  onActiveMatchIndexChange,
  onHoverLine,
  onClickLine
}: {
  rawLines: string[];
  evidenceByLine: Map<number, LogEvidence[]>;
  hoveredEvidenceId: string | null;
  focusedEvidenceId: string | null;
  focusedSignalLine: number | null;
  hoveredLine: number | null;
  searchQuery: string;
  matchLines: number[];
  activeMatchIndex: number;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  onSearchQueryChange: (value: string) => void;
  onActiveMatchIndexChange: React.Dispatch<React.SetStateAction<number>>;
  onHoverLine: (line: number | null) => void;
  onClickLine: (line: number) => void;
}) {
  const activeMatchLine = matchLines[activeMatchIndex];
  const matchLineSet = useMemo(() => new Set(matchLines), [matchLines]);
  const [rawLogColumnFilters, setRawLogColumnFilters] = useState<HeaderFilterState>({});
  const [wrapLines, setWrapLines] = useState(false);
  const rawLogRows = useMemo(
    () =>
      rawLines.map((line, index) => ({
        lineNumber: index + 1,
        parsed: parseLogLine(line)
      })),
    [rawLines]
  );
  const filterValues = useMemo(() => ({
    time: uniqueFilterValues(rawLogRows, (row) => row.parsed.time),
    module: uniqueFilterValues(rawLogRows, (row) => row.parsed.module),
    content: uniqueFilterValues(rawLogRows, (row) => row.parsed.content)
  }), [rawLogRows]);
  const visibleRawLogRows = useMemo(
    () =>
      rawLogRows.filter((row) =>
        (["time", "module", "content"] as const).every((key) => {
          const selectedValues = rawLogColumnFilters[key] ?? [];
          return selectedValues.length === 0 || selectedValues.includes(row.parsed[key]);
        })
      ),
    [rawLogColumnFilters, rawLogRows]
  );
  const showTime = visibleRawLogRows.some((row) => row.parsed.time);
  const showModule = visibleRawLogRows.some((row) => row.parsed.module);
  const toggleRawLogColumnFilter = (key: "time" | "module" | "content", value: string) => {
    setRawLogColumnFilters((current) => ({
      ...current,
      [key]: toggleFilterValue(current[key] ?? [], value)
    }));
  };
  const clearRawLogColumnFilter = (key: "time" | "module" | "content") => {
    setRawLogColumnFilters((current) => ({ ...current, [key]: [] }));
  };
  const renderRawLogHeader = (key: "time" | "module" | "content", label: string) => (
    <div className="rawlog-table__head-cell">
      <span>{label}</span>
      <ColumnFilter
        label={label}
        groupLabel={`${label}筛选`}
        values={filterValues[key]}
        selectedValues={rawLogColumnFilters[key] ?? []}
        onToggle={(value) => toggleRawLogColumnFilter(key, value)}
        onClear={() => clearRawLogColumnFilter(key)}
      />
    </div>
  );
  const moveMatch = (delta: number) => {
    if (matchLines.length === 0) {
      return;
    }
    onActiveMatchIndexChange((index) => Math.min(matchLines.length - 1, Math.max(0, index + delta)));
  };
  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      onSearchQueryChange("");
      event.currentTarget.blur();
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveMatch(1);
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      moveMatch(-1);
    }
  };

  return (
    <section className="rawlog-viewer" aria-label="原始日志">
      <SectionLabel icon={<FileText size={16} />} label="原始日志" />
      <div className="rawlog-toolbar">
        <SearchField
          ref={searchInputRef}
          value={searchQuery}
          onValueChange={onSearchQueryChange}
          onKeyDown={handleSearchKeyDown}
          placeholder="在日志中搜索..."
          ariaLabel="在日志中搜索"
        />
        <Button {...actionStyle("outline", "sm")} aria-label="上一个匹配" disabled={matchLines.length === 0} htmlType="button" onClick={() => moveMatch(-1)}>
          ↑
        </Button>
        <Button {...actionStyle("outline", "sm")} aria-label="下一个匹配" disabled={matchLines.length === 0} htmlType="button" onClick={() => moveMatch(1)}>
          ↓
        </Button>
        <output aria-live="polite">
          {searchQuery.trim() === "" ? "" : matchLines.length === 0 ? "无匹配。按 Esc 清空" : `${activeMatchIndex + 1} / ${matchLines.length} 匹配`}
        </output>
        <Button {...actionStyle("outline", "sm")} aria-pressed={wrapLines} onClick={() => setWrapLines((value) => !value)}>自动换行</Button>
        {Object.values(rawLogColumnFilters).some((values) => values.length) ? <Button {...actionStyle("outline", "sm")} onClick={() => setRawLogColumnFilters({})}>清空筛选</Button> : null}
      </div>
      <div className="rawlog-viewer__body" id="rawlog-content">
        <table className={classNames("rawlog-table", wrapLines && "rawlog-table--wrap")} role="grid">
          <thead>
            <tr>
              <th className="rawlog-table__th-num">#</th>
              {showTime ? <th className="rawlog-table__th-time">{renderRawLogHeader("time", "时间")}</th> : null}
              {showModule ? <th className="rawlog-table__th-module">{renderRawLogHeader("module", "模块")}</th> : null}
              <th className="rawlog-table__th-content">{renderRawLogHeader("content", "内容")}</th>
            </tr>
          </thead>
          <tbody>
            {visibleRawLogRows.map(({ lineNumber, parsed }) => {
              const evidence = evidenceByLine.get(lineNumber) ?? [];
              const isHoverAnchor = evidence.some((item) => item.id === hoveredEvidenceId);
              const isFocusAnchor = lineNumber === focusedSignalLine || evidence.some((item) => item.id === focusedEvidenceId);
              const isHoveredLine = hoveredLine === lineNumber && evidence.length > 0;
              const isMatch = matchLineSet.has(lineNumber);
              const isCurrentMatch = activeMatchLine === lineNumber;

              return (
                <tr
                  className={classNames(
                    "rawlog-line",
                    isHoverAnchor && "rawlog-line--anchor-hover",
                    isFocusAnchor && "rawlog-line--anchor-focus",
                    isHoveredLine && "rawlog-line--line-hover",
                    isMatch && "rawlog-line--match",
                    isCurrentMatch && "rawlog-line--match-current"
                  )}
                  data-testid={`rawlog-line-${lineNumber}`}
                  tabIndex={lineNumber === focusedSignalLine ? -1 : undefined}
                  key={lineNumber}
                >
                  <RawLogCells lineNumber={lineNumber} parsed={parsed} showTime={showTime} showModule={showModule}
                    linked={evidence.length > 0} onClickLine={onClickLine} onHoverLine={onHoverLine} />
                </tr>
              );
            })}
            {visibleRawLogRows.length === 0 ? (
              <tr className="rawlog-line">
                <td colSpan={2 + Number(showTime) + Number(showModule)}><SectionEmpty icon={<FileText aria-hidden size={20} />} message="当前筛选条件下没有日志行。" /></td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// Hover, search and evidence focus change the row highlight, not its cells.
const RawLogCells = memo(function RawLogCells({ lineNumber, parsed, showTime, showModule, linked, onClickLine, onHoverLine }: {
  lineNumber: number;
  parsed: ReturnType<typeof parseLogLine>;
  showTime: boolean;
  showModule: boolean;
  linked: boolean;
  onClickLine: (line: number) => void;
  onHoverLine: (line: number | null) => void;
}) {
  return <>
    <td>
      {linked ? <Button {...actionStyle("ghost", "sm")}
        aria-label={`跳转到第 ${lineNumber} 行对应证据`}
        className="rawlog-line__num"
        onClick={() => onClickLine(lineNumber)}
        onMouseEnter={() => onHoverLine(lineNumber)}
        onMouseLeave={() => onHoverLine(null)}
      >
        {lineNumber}
      </Button> : <span className="rawlog-line__num">{lineNumber}</span>}
    </td>
    {showTime ? <td className="rawlog-table__time"><code>{parsed.time}</code></td> : null}
    {showModule ? <td className="rawlog-table__module"><code>{parsed.module}</code></td> : null}
    <td className="rawlog-table__content"><code>{parsed.content}</code></td>
  </>;
});

function EvidenceChainPanel({
  loadSourceExcerpt,
  evidence,
  rawFilePath,
  rawLines,
  focusedEvidenceId,
  hoveredLine,
  onHoverEvidence,
  onClickEvidence,
  onOpenFile
}: {
  loadSourceExcerpt?: (evidenceId: string) => Promise<import("@/features/log-skills/types").SourceExcerpt>;
  evidence: LogEvidence[];
  rawFilePath: string;
  rawLines: string[];
  focusedEvidenceId: string | null;
  hoveredLine: number | null;
  onHoverEvidence: (id: string | null) => void;
  onClickEvidence: (id: string) => void;
  onOpenFile: (file: string, lines: number[]) => void;
}) {
  return (
    <section className="evidence-chain" aria-label="日志分析证据链">
      <SectionLabel icon={<ListChecks size={16} />} label="日志分析证据链" />
      <div className="evidence-chain-list">
        {!evidence.length ? <SectionEmpty icon={<FileText aria-hidden size={20} />} message="暂无分析证据。" /> : null}
        {evidence.map((item, index) => {
          const focused = item.id === focusedEvidenceId;
          const relatedToHoveredLine = hoveredLine !== null && (!item.filePath || item.filePath === rawFilePath) && item.lineNumbers.includes(hoveredLine);

          return (
            <EvidenceCard
              loadSourceExcerpt={loadSourceExcerpt ? () => loadSourceExcerpt(item.id) : undefined}
              evidence={item}
              rawFilePath={rawFilePath}
              focused={focused || relatedToHoveredLine}
              index={index}
              key={item.id}
              rawLines={rawLines}
              onClick={() => onClickEvidence(item.id)}
              onHover={(id) => onHoverEvidence(id)}
              onOpenFile={onOpenFile}
            />
          );
        })}
      </div>
    </section>
  );
}

function EvidenceCard({
  loadSourceExcerpt,
  evidence,
  rawFilePath,
  index,
  rawLines,
  focused,
  onHover,
  onClick,
  onOpenFile
}: {
  loadSourceExcerpt?: () => Promise<import("@/features/log-skills/types").SourceExcerpt>;
  evidence: LogEvidence;
  rawFilePath: string;
  index: number;
  rawLines: string[];
  focused: boolean;
  onHover: (id: string | null) => void;
  onClick: () => void;
  onOpenFile: (file: string, lines: number[]) => void;
}) {
  const title = `证据 ${String(index + 1).padStart(2, "0")}`;
  const hasSource = !!evidence.sourceLocation;
  const isGroup = !!evidence.filePath || hasSource || evidence.lineNumbers.length > 3;

  return (
    <div
      aria-label={`${title} ${STAGE_LABELS[evidence.stageId]}`}
      aria-pressed={isGroup ? undefined : focused}
      className={classNames("evidence-card", focused && "evidence-card--focused", `evidence-card--${evidence.stageId}`)}
      id={`evidence-card-${evidence.id}`}
      role={isGroup ? "group" : "button"}
      tabIndex={isGroup ? undefined : 0}
      onClick={(event) => {
        if (isGroup && (event.target as Element).closest("button, a, input, select, textarea, [role='button'], [role='link']")) return;
        onClick();
      }}
      onKeyDown={isGroup ? undefined : (event) => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onClick(); }
      }}
      onMouseEnter={() => onHover(evidence.id)}
      onMouseLeave={() => onHover(null)}
    >
      <header>
        {isGroup ? <Button {...actionStyle("link", "sm")} aria-pressed={focused} aria-label={`${title} ${STAGE_LABELS[evidence.stageId]}`} title="定位到原始日志" onClick={onClick}>{title}</Button> : <span>{title}</span>}
        <strong>{STAGE_LABELS[evidence.stageId]}</strong>
      </header>
      <div className="evidence-card__body">
        {evidence.lineNumbers.slice(0, 3).map((lineNumber, position) => <div key={`${lineNumber}-${position}`}>
          {evidence.filePath ? <Button {...actionStyle("link", "sm")} className="text-left text-primary underline underline-offset-2"
            onClick={() => onOpenFile(evidence.filePath!, [lineNumber, ...evidence.lineNumbers.filter((line) => line !== lineNumber)])}>
            <code>{evidence.filePath}:{lineNumber}</code>
          </Button> : <code>{`#${lineNumber} ${rawLines[lineNumber - 1] ?? ""}`}</code>}
          <DecodedFields events={evidence.decodedFields?.filter((event) => event.line === lineNumber)} />
        </div>)}
        {evidence.lineNumbers.length > 3 ? <Button {...actionStyle("outline", "sm")} onClick={() => onOpenFile(evidence.filePath ?? rawFilePath, evidence.lineNumbers)}>
          其余 {evidence.lineNumbers.length - 3} 行
        </Button> : null}
        <p>{evidence.inference}</p>
        <SourceEvidence key={`${evidence.id}:${evidence.sourceLocation?.snapshotId ?? ""}`} evidence={evidence} loadExcerpt={loadSourceExcerpt} />
      </div>
      <footer className="evidence-card__suggestion">
        <p>建议：{evidence.suggestedAction}</p>
      </footer>
    </div>
  );
}

function LogFilesTable({ log }: { log: LogRecord }) {
  if (!log.files?.length) return <SectionEmpty icon={<FileText aria-hidden size={20} />} message="该历史记录暂无文件清单。" />;
  return <section className="analysis-card overflow-auto" aria-label="日志文件清单">
    <table className="w-full text-left text-sm">
      <thead><tr>{["路径", "角色", "大小", "行数", "编码", "状态"].map((label) => <th key={label} className="p-3">{label}</th>)}</tr></thead>
      <tbody>{log.files.map((file) => <tr key={file.path} className="border-t border-border">
        <td className="p-3 break-all">{file.path}</td><td className="p-3">{file.role ?? "—"}</td><td className="p-3">{formatBytes(file.sizeBytes)}</td>
        <td className="p-3">{file.lineCount}</td><td className="p-3">{file.encoding.toUpperCase()}{file.lossy ? " · 有损解码" : ""}</td>
        <td className="p-3">{file.status === "analyzed" ? "已分析" : `已跳过 · ${file.skipReason}`}{file.skillMatched === false ? " · 仅通用分析" : ""}</td>
      </tr>)}</tbody>
    </table>
  </section>;
}
