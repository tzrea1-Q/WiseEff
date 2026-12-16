import { useScopeKey } from "@/hooks/useScopeKey";
import "./log-admin.css";
import { withOrganizationScope } from "@/infrastructure/http/organizationScope";
import { formatAbsolute } from "@/domain/format/formatDateTime";
import { ExportSkillPackageDialog } from "@/features/log-skills/SkillPackageDialogs";
import { LogDeletionPreviewDialog } from "@/features/log-analysis/LogDeletionPreviewDialog";
import { SkillDeletionDialog } from "@/features/log-skills/SkillDeletionDialog";
import type { SkillDeletionStatus } from "@/features/log-skills/types";
import type { LogDeletionStatus } from "@/domain/logs/deletionPreview";
import type { AnalysisSkill } from "@/features/log-skills/types";
import { Download, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { LogRecordDrawer } from "@/components/admin/LogRecordDrawer";
import { PageInsightBar } from "@/components/admin/PageInsightBar";
import { TimeWindowSelect } from "@/components/admin/TimeWindowSelect";
import type { Column } from "@/components/admin/DataTable";
import { AdminListPage } from "@/components/layout/AdminListPage";
import { ViewSwitch } from "@/components/ui/view-switch";
import { TabPanel } from "@/components/ui/tab-panel";
import { useCollectionTab } from "@/hooks/useCollectionTab";
import { Button } from "antd";
import { actionStyle } from "@/components/design-system/actionStyle";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { SearchField } from "@/components/common/SearchField";
import { canPerform } from "@/app/permissions";
import { cn } from "@/lib/utils";
import { applyTableFilters, applyTimeWindow, deriveInsight, deriveMetrics } from "@/logAdminAnalytics";
import { formatPercent } from "@/domain/format/formatPercent";
import type { LogRecord, LogStatus, PrototypeState, TimeWindow } from "@/domain/prototype/types";
import type { LogAnalysisSource, LogDomain, LogFeedbackInsight } from "@/domain/logs/types";
import { logRuntimeFailureNotification, type LogRuntimeActions } from "@/application/logs/logRuntime";
import type { KnowledgeRepository } from "@/application/ports/KnowledgeRepository";
import type { LogAnalysisRepository } from "@/application/ports/LogAnalysisRepository";
import { wiseEffRuntimeMode } from "@/infrastructure/http/runtimeMode";
import { dispatchXiaozeOpenHandoff } from "@/features/agent/xiaozeOpenHandoff";
import type { AppAction } from "@/application/state/appState";

import { CreateSkillDialog } from "@/features/log-skills/CreateSkillDialog";
import { SkillIdentityDialog } from "@/features/log-skills/SkillIdentityDialog";
import { ImportSkillPackageDialog } from "@/features/log-skills/SkillPackageDialogs";
import { SectionEmpty, SectionSkeleton } from "@/components/common/SectionState";
import { LogAdminOverview, matchesOverviewFilter, type OverviewRecordFilter } from "@/features/log-analysis/LogAdminOverview";
import type { SkillAuthoringRepository, SkillWorkspaceRepository } from "@/features/log-skills/types";

const collectionTabs = ["overview", "records", "skills", "quality"] as const;

export type LogAdminPageProps = {
  state: PrototypeState;
  dispatch: React.Dispatch<AppAction>;
  onNavigate: (path: string) => void;
  search: string;
  logActions?: LogRuntimeActions;
  skillRepository?: Partial<SkillAuthoringRepository & SkillWorkspaceRepository & Pick<LogAnalysisRepository, "getLog" | "previewLogDeletion" | "purgeLog" | "getLogDeletionStatus" | "pendingLogDeletions">>;
  apiMode?: boolean;
  sessionPermissions?: readonly string[] | null;
  /** Kept for page composition; knowledge editing lives in the workspace. */
  knowledgeRepository?: KnowledgeRepository;
};

const statusLabels: Record<LogStatus, string> = {
  Processing: "处理中",
  Complete: "已完成",
  Failed: "失败"
};

const statusBadgeClasses: Record<LogStatus, string> = {
  Processing: "bg-[var(--info-soft)] text-[var(--info)]",
  Complete: "bg-[var(--success-soft)] text-[var(--success)]",
  Failed: "bg-destructive/15 text-destructive"
};

function StatusBadge({ status }: { status: LogStatus }) {
  return (
    <span className={cn("inline-flex h-5 items-center rounded-md px-1.5 text-xs font-medium", statusBadgeClasses[status])}>
      {statusLabels[status]}
    </span>
  );
}

const INSIGHT_DISMISS_KEY = "log-admin-insight-dismissed";

function todayDateKey(): string {
  const date = new Date();
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

function readInsightDismissed(): boolean {
  try {
    return localStorage.getItem(INSIGHT_DISMISS_KEY) === todayDateKey();
  } catch {
    return false;
  }
}

function writeInsightDismissed(): void {
  try {
    localStorage.setItem(INSIGHT_DISMISS_KEY, todayDateKey());
  } catch {
    // Ignore storage restrictions in embedded or test environments.
  }
}

type PendingLogAction = "archive" | "reanalyze" | "feedback" | "unarchive";

function pendingKey(kind: PendingLogAction, logId: string): string {
  return `${kind}:${logId}`;
}

function runtimeAlreadyNotified(error: unknown): boolean {
  return error instanceof Error && (error as { alreadyNotified?: unknown }).alreadyNotified === true;
}

function domainStatusLabel(status: LogDomain["status"]): string {
  return status === "active" ? "已发布" : "已归档";
}

function skillStatusLabel(skill: LogDomain): string {
  if (skill.status === "archived") return "已归档";
  if (skill.hasDraft || !skill.currentRevision?.publishedAt) return "有未发布更改";
  return `已发布 v${skill.currentRevision.number}`;
}

function adminDateTime(iso: string): string {
  return formatAbsolute(iso).slice(0, 16).replaceAll("-", "/");
}

function LogDomainGovernanceSection({
  canGovern,
  logActions,
  onNavigate,
  skillRepository,
  organizationId,
  apiMode,
  refreshKey,
  refreshAction
}: {
  canGovern: boolean;
  logActions?: LogRuntimeActions;
  refreshKey: number;
  refreshAction: ReactNode;
  onNavigate: (path: string) => void;
  skillRepository?: Partial<SkillAuthoringRepository & SkillWorkspaceRepository>;
  apiMode: boolean;
  organizationId?: string;
}) {
  const [domains, setDomains] = useState<LogDomain[] | null>(null);
  const domainsLoading = canGovern && Boolean(logActions) && domains === null;
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [exportSkill, setExportSkill] = useState<AnalysisSkill | null>(null);
  const [identityAction, setIdentityAction] = useState<{ skill: LogDomain; restore: boolean } | null>(null);
  const [deletion, setDeletion] = useState<{ id: string; receipt?: SkillDeletionStatus }>();
  const [pendingDeletions, setPendingDeletions] = useState<SkillDeletionStatus[]>([]);
  const [pending, setPending] = useState(false);
  const [exportError, setExportError] = useState("");
  const [skillStatusFilter, setSkillStatusFilter] = useState<string[]>([]);

  const domainRequest = useRef<AbortController | null>(null);
  const refreshDomains = useCallback(() => {
    if (!canGovern || !logActions) return;
    domainRequest.current?.abort();
    const request = new AbortController();
    domainRequest.current = request;
    return logActions.listLogDomains({ includeArchived: true }).then(async (items) => {
      if (request.signal.aborted) return;
      setDomains(items);
      if (skillRepository?.listSkillDeletions) {
        try {
          const receipts = await skillRepository.listSkillDeletions();
          if (!request.signal.aborted) setPendingDeletions(receipts);
        } catch {
          if (!request.signal.aborted) setExportError("无法加载未完成的技能对象清理，请刷新重试。");
        }
      }
    }).catch(() => {
      if (request.signal.aborted) return;
      setDomains((current) => current ?? []);
      setExportError("无法加载分析技能，请刷新重试。");
    });
  }, [logActions, skillRepository, canGovern]);

  useEffect(() => {
    void refreshDomains();
    return () => domainRequest.current?.abort();
  }, [refreshDomains, refreshKey]);

  const openCreateForm = () => {
    setCreateOpen(true);
  };

  const openExport = async (domain: LogDomain) => {
    if (!skillRepository?.getLogSkill || pending) return;
    setPending(true);
    setExportError("");
    try {
      setExportSkill(await skillRepository.getLogSkill(domain.id));
    } catch {
      setExportError("无法加载技能，请重试。");
    } finally {
      setPending(false);
    }
  };

  const archiveDomain = async (domainId: string) => {
    if (!logActions || pending) {
      return;
    }
    setPending(true);
    try {
      await logActions.archiveLogDomain(domainId);
      await refreshDomains();
    } finally {
      setPending(false);
    }
  };

  const domainColumns: Column<LogDomain>[] = [
    {
      key: "name",
      header: "名称",
      render: (domain) => (
        <div className="log-admin-skill-name">
          <Button {...actionStyle("link")} className={cn("font-medium", domain.status === "archived" && "opacity-60")}
            href={withOrganizationScope(`/log-admin/skills/${encodeURIComponent(domain.id)}`, organizationId)}
              onClick={(event) => { event.stopPropagation(); if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); onNavigate(event.currentTarget.getAttribute("href")!); } }}>{domain.name}</Button>
          {domain.description ? <span className="block truncate text-xs text-muted-foreground" title={domain.description}>{domain.description}</span> : null}
        </div>
      ),
      sortAccessor: (domain) => domain.name
    },
    {
      key: "status",
      header: "状态",
      headerFilter: {
        label: "状态",
        values: ["active", "archived"],
        selectedValues: skillStatusFilter,
        onToggle: (value) => setSkillStatusFilter((current) => current.includes(value) ? current.filter((item) => item !== value) : [...current, value]),
        onClear: () => setSkillStatusFilter([]),
        getValue: (domain) => domain.status,
        renderLabel: (status) => domainStatusLabel(status as LogDomain["status"]),
        align: "right"
      },
      render: (domain) => (
        <span
          className={cn(
            "inline-flex h-5 items-center rounded-md px-1.5 text-xs font-medium",
            domain.status === "archived" && "opacity-60",
            domain.status === "active" ? "bg-[var(--success-soft)] text-[var(--success)]" : "bg-muted text-muted-foreground"
          )}
        >
          {skillStatusLabel(domain)}
        </span>
      ),
      sortAccessor: (domain) => skillStatusLabel(domain)
    },
    { key: "analyses7d", header: "近 7 天分析", render: (skill) => skill.analyses7d ?? 0, sortAccessor: (skill) => skill.analyses7d ?? 0 },
    { key: "helpfulRate7d", header: "有帮助率", render: (skill) => skill.helpfulRate7d == null ? "—" : formatPercent(skill.helpfulRate7d), sortAccessor: (skill) => skill.helpfulRate7d ?? -1 },
    { key: "updatedAt", header: "更新时间", render: (skill) => adminDateTime(skill.updatedAt), sortAccessor: (skill) => skill.updatedAt }
  ];

  return (
    <section className="flex flex-col gap-2" aria-label="日志分析技能治理" data-testid="log-domain-governance" aria-busy={domainsLoading}>
      {!canGovern ? (
        <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          需要管理员权限才能管理分析技能。
        </p>
      ) : !logActions ? (
        <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          请连接服务后管理分析技能。
        </p>
      ) : (
        <>
          <AdminListPage label="分析技能治理"
            headerContent={false}
            headerActions={<>{refreshAction}<Button {...actionStyle("outline", "sm")} htmlType="button" onClick={() => setImportOpen(true)} disabled={!apiMode || !skillRepository?.importSkillPackage || pending || domainsLoading}>导入技能包</Button>
              <Button {...actionStyle("primary", "sm")} htmlType="button" onClick={openCreateForm} disabled={pending || domainsLoading}>新建技能</Button></>}
            filterBar={<p className="text-sm text-muted-foreground">上传日志时会自动推荐匹配的技能；没有匹配时按通用分析处理。</p>}
            table={{ "aria-label": "分析技能列表", rows: domains ?? [], rowKey: (domain) => domain.id, columns: domainColumns, pageSize: 50, tableClassName: "log-admin-skills-table",
              onRowClick: (domain) => onNavigate(`/log-admin/skills/${encodeURIComponent(domain.id)}`),
              emptyState: domainsLoading ? <SectionSkeleton label="正在加载分析技能" /> : <SectionEmpty
                message={skillStatusFilter.length > 0 ? "未匹配任何技能" : "还没有分析技能"}
                actionLabel={skillStatusFilter.length > 0 ? "重置筛选" : "前往智能分析"}
                onAction={skillStatusFilter.length > 0 ? () => setSkillStatusFilter([]) : () => onNavigate("/logs")} /> }}
            rowActions={(domain) => ({ label: domain.name,
              items: [
                { id: "rename", label: "改名", disabled: !apiMode || pending, onSelect: () => setIdentityAction({ skill: domain, restore: false }) },
                { id: "export", label: "导出技能包", disabled: pending || !skillRepository?.getLogSkill || !skillRepository.exportSkillPackage, onSelect: () => openExport(domain) },
                ...(domain.status === "archived" || domain.currentRevision?.publishedAt === null ? [{ id: "delete-experiment", label: "彻底删除…", disabled: !apiMode || pending || !skillRepository?.previewSkillDeletion,
                  destructive: true as const, onRequestConfirmation: () => setDeletion({ id: domain.id }) }] : []),
                ...(domain.status === "active" ? [{ id: "archive", label: "归档", busy: pending, destructive: true as const,
                  confirmation: { title: `归档「${domain.name}」`, description: "归档后，新日志不再推荐此技能；已有日志及分析记录保留。", confirmLabel: "归档技能" },
                  onSelect: () => archiveDomain(domain.id) }] : [{ id: "restore", label: "恢复", disabled: !apiMode || pending,
                  onSelect: () => setIdentityAction({ skill: domain, restore: true }) }])
              ]
            })}
            emptyState={{ message: "还没有分析技能", actionLabel: "", onAction: () => undefined }} />

          {createOpen ? <CreateSkillDialog repository={skillRepository} apiMode={apiMode} skills={domains ?? []}
            onDismiss={() => setCreateOpen(false)} onNavigate={onNavigate} /> : null}
          {pendingDeletions.length ? <details><summary>未完成的技能对象清理（{pendingDeletions.length}）</summary><ul>
            {pendingDeletions.map(item => <li key={item.skillId}>{item.name}：{item.pendingObjects} 个对象待清理 <Button {...actionStyle("link")} htmlType="button" onClick={() => setDeletion({ id: item.skillId, receipt: item })}>继续清理「{item.name}」</Button></li>)}
          </ul></details> : null}
          {deletion && skillRepository ? <SkillDeletionDialog key={deletion.id} skillId={deletion.id} repository={skillRepository} initialStatus={deletion.receipt}
            onDismiss={() => setDeletion(undefined)} onNavigate={onNavigate} onArchive={() => archiveDomain(deletion.id)} onDeleted={item => {
              setDomains(current => current?.filter(domain => domain.id !== item.skillId) ?? null);
              setPendingDeletions(current => [...current.filter(receipt => receipt.skillId !== item.skillId), ...(item.objects === "pending" ? [item] : [])]);
            }} /> : null}
          {identityAction && logActions ? <SkillIdentityDialog skill={identityAction.skill} restore={identityAction.restore}
            organizationId={organizationId}
            onSave={input => logActions.updateLogDomain(input)} onSaved={updated => {
              setDomains(current => current?.map(domain => domain.id === updated.id ? { ...domain, ...updated } : domain) ?? null);
              setIdentityAction(null);
            }} onDismiss={() => setIdentityAction(null)} onNavigate={onNavigate} /> : null}
          {importOpen && skillRepository ? <ImportSkillPackageDialog repository={skillRepository} organizationId={organizationId} onDismiss={() => setImportOpen(false)} onNavigate={onNavigate}
            onImported={() => { void refreshDomains(); }} /> : null}

          {exportError ? <p role="alert" className="text-sm text-destructive">{exportError}</p> : null}
          {exportSkill && skillRepository ? <ExportSkillPackageDialog skill={exportSkill} dirty={false} repository={skillRepository} onDismiss={() => setExportSkill(null)} /> : null}

        </>
      )}
    </section>
  );
}

const feedbackAnalysisSourceLabels: Record<LogAnalysisSource | "none", string> = {
  agent: "AI 分析",
  "single-shot-fallback": "降级 · 单次模型回退",
  "rules-fallback": "降级 · 规则回退",
  none: "未标注来源"
};

function feedbackInsightRowKey(row: LogFeedbackInsight): string {
  return `${row.logDomainId ?? "uncategorized"}:${row.analysisSource ?? "none"}:${row.promptVersion ?? "none"}`;
}

/**
 * Analysis-quality insights (P3 online monitoring, evaluation build order step 3):
 * helpful rate per log domain × analysis source × prompt version over the page's
 * shared time window. Read-only aggregation of `log_feedback` — the shared golden
 * case set stays the quality anchor; this section watches live feedback drift.
 */
function FeedbackQualityInsightsSection({
  timeWindow,
  logActions,
  rows,
  loading,
  unavailable,
  headerActions,
  onTimeWindowChange,
  onViewRecords
}: {
  timeWindow: TimeWindow;
  logActions?: LogRuntimeActions;
  rows: LogFeedbackInsight[];
  loading: boolean;
  unavailable: boolean;
  headerActions: ReactNode;
  onTimeWindowChange: (value: TimeWindow) => void;
  onViewRecords: () => void;
}) {
  const columns: Column<LogFeedbackInsight>[] = [
    {
      key: "logDomainName",
      header: "技能",
      render: (row) => (
        <span className={cn("text-sm", row.logDomainName ? "font-medium text-foreground" : "text-muted-foreground")}>
          {row.logDomainName ?? "通用分析"}
        </span>
      ),
      sortAccessor: (row) => row.logDomainName ?? ""
    },
    {
      key: "analysisSource",
      header: "分析来源",
      render: (row) => <span className="text-xs text-muted-foreground">{feedbackAnalysisSourceLabels[row.analysisSource ?? "none"]}</span>,
      sortAccessor: (row) => row.analysisSource ?? ""
    },
    {
      key: "totalCount",
      header: "反馈数",
      render: (row) => <span className="font-mono text-xs">{row.totalCount}</span>,
      sortAccessor: (row) => row.totalCount,
      align: "right",
      widthClass: "w-24"
    },
    {
      key: "helpfulRate",
      header: "有帮助率",
      render: (row) => {
        const percent = Math.round(row.helpfulRate * 100);
        return (
          <span
            className={cn(
              "font-mono text-xs",
              percent >= 80 ? "text-[var(--success)]" : percent >= 50 ? "text-[var(--warning)]" : "text-destructive"
            )}
          >
            {percent}%（{row.helpfulCount}/{row.totalCount}）
          </span>
        );
      },
      sortAccessor: (row) => row.helpfulRate,
      align: "right",
      widthClass: "w-32"
    }
  ];

  return (
    <section className="flex flex-col gap-2" aria-label="分析质量" data-testid="feedback-quality-insights" aria-busy={loading}>
      {!logActions ? (
        <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          请连接服务后查看分析质量。
        </p>
      ) : (
        <AdminListPage label="分析质量"
          headerContent={false}
          headerActions={headerActions}
          filterBar={<TimeWindowSelect value={timeWindow} onChange={onTimeWindowChange} />}
          table={{ "aria-label": "分析质量反馈聚合", rows, rowKey: feedbackInsightRowKey, columns, pageSize: 6 }}
          emptyState={{ message: loading ? "正在加载反馈数据…" : unavailable ? "反馈数据暂不可用，请刷新重试。" : "暂无反馈", actionLabel: "查看分析记录", onAction: onViewRecords }} />
      )}
    </section>
  );
}

export function LogAdminPage(props: LogAdminPageProps) {
  const canGovern = props.sessionPermissions?.includes("logs:admin-domains")
    ?? canPerform(props.state.activeRoleId, "logs.admin-domains");
  const scope = useScopeKey(canGovern, props.state.currentUserId, props.logActions, props.skillRepository, props.apiMode,
    new URLSearchParams(props.search).get("organizationId"));
  return <LogAdminWorkspace key={scope} {...props} canGovern={canGovern} />;
}

function LogAdminWorkspace({ state, dispatch, onNavigate, search: _search, logActions, skillRepository, apiMode = false, sessionPermissions, canGovern }: LogAdminPageProps & { canGovern: boolean }) {
  const [collection, selectCollection] = useCollectionTab(collectionTabs, new URLSearchParams(window.location.search).get("tab") === "domains" ? "skills" : "overview");
  const [overviewTimeWindow, setOverviewTimeWindow] = useState<TimeWindow>("7d");
  const [recordsTimeWindow, setRecordsTimeWindow] = useState<TimeWindow>("all");
  const timeWindow = collection === "records" ? recordsTimeWindow : overviewTimeWindow;
  const setTimeWindow = collection === "records" ? setRecordsTimeWindow : setOverviewTimeWindow;
  const [tableQuery, setTableQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<LogStatus[]>([]);
  const [overviewFilter, setOverviewFilter] = useState<OverviewRecordFilter | null>(null);
  const [sortBy, setSortBy] = useState<{ key: string; dir: "asc" | "desc" }>({ key: "updatedAtIso", dir: "desc" });
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);
  const [deletionPreviewLogId, setDeletionPreviewLogId] = useState<string | null>(null);
  const [pendingDeletions, setPendingDeletions] = useState<LogDeletionStatus[]>([]);
  const [deletionReceiptError, setDeletionReceiptError] = useState("");
  const [receiptRefresh, setReceiptRefresh] = useState(0);
  const [undoArchive, setUndoArchive] = useState<{ logId: string; fileName: string } | null>(null);
  const [insightDismissed, setInsightDismissed] = useState<boolean>(() => readInsightDismissed());
  const [pendingActions, setPendingActions] = useState<Set<string>>(() => new Set());
  const [syncPending, setSyncPending] = useState(false);
  const [logView, setLogView] = useState<"active" | "archived">("active");
  const [archivedLoaded, setArchivedLoaded] = useState(false);
  const [skillsRefreshKey, setSkillsRefreshKey] = useState(0);
  const [feedbackInsightsRefreshKey, setFeedbackInsightsRefreshKey] = useState(0);
  // Overview and quality share one request and must never show different windows.
  const qualityRequest = useMemo(() => ({ logActions, overviewTimeWindow, feedbackInsightsRefreshKey }),
    [logActions, overviewTimeWindow, feedbackInsightsRefreshKey]);
  const [quality, setQuality] = useState<{
    request: typeof qualityRequest; rows: LogFeedbackInsight[]; unavailable: boolean
  } | null>(null);
  const qualityRows = quality?.request === qualityRequest ? quality.rows : [];
  const qualityLoading = Boolean(logActions && quality?.request !== qualityRequest);
  const qualityUnavailable = quality?.request === qualityRequest && quality.unavailable;
  useEffect(() => {
    const { logActions, overviewTimeWindow } = qualityRequest;
    if (!logActions) return;
    let active = true;
    void logActions.listFeedbackInsights({ timeWindow: overviewTimeWindow }).then((rows) => {
      if (active) setQuality({ request: qualityRequest, rows, unavailable: false });
    }).catch(() => {
      if (active) setQuality({ request: qualityRequest, rows: [], unavailable: true });
    });
    return () => { active = false; };
  }, [qualityRequest]);

  const runPendingAction = async (kind: PendingLogAction, logId: string, action: () => Promise<void>) => {
    const key = pendingKey(kind, logId);
    setPendingActions((current) => new Set(current).add(key));
    try {
      await action();
    } catch (error) {
      if (!runtimeAlreadyNotified(error)) {
        dispatch({ type: "ADD_NOTIFICATION", message: logRuntimeFailureNotification });
      }
    } finally {
      setPendingActions((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  };

  useEffect(() => {
    if (!undoArchive) {
      return undefined;
    }

    // The archived view makes archiving reversible any time; the undo window
    // still gives a fast path for accidental clicks.
    const timer = window.setTimeout(() => setUndoArchive(null), 10000);
    return () => window.clearTimeout(timer);
  }, [undoArchive]);

  // Load archived records lazily when entering the archived view in API mode.
  useEffect(() => {
    if (logView !== "archived" || archivedLoaded || !logActions) {
      return;
    }
    let active = true;
    void logActions.refresh({ includeArchived: true }).then(() => {
      if (active) setArchivedLoaded(true);
    }).catch((error: unknown) => {
      if (active && !runtimeAlreadyNotified(error)) dispatch({ type: "ADD_NOTIFICATION", message: logRuntimeFailureNotification });
    });
    return () => { active = false; };
  }, [archivedLoaded, dispatch, logActions, logView]);

  const visibleLogs = useMemo(
    () => state.logs.filter((log) => !state.archivedLogIds.includes(log.id)),
    [state.archivedLogIds, state.logs]
  );
  const archivedLogs = useMemo(
    () => state.logs.filter((log) => state.archivedLogIds.includes(log.id)),
    [state.archivedLogIds, state.logs]
  );
  const windowLogs = useMemo(() => applyTimeWindow(visibleLogs, timeWindow), [timeWindow, visibleLogs]);
  const metrics = useMemo(() => deriveMetrics(windowLogs, timeWindow, visibleLogs), [timeWindow, visibleLogs, windowLogs]);
  const tableSourceLogs = useMemo(() => (logView === "archived" ? applyTimeWindow(archivedLogs, timeWindow) : windowLogs).filter((log) => matchesOverviewFilter(log, overviewFilter)), [archivedLogs, logView, overviewFilter, timeWindow, windowLogs]);
  const filteredRows = useMemo(
    () => applyTableFilters(tableSourceLogs, { tableQuery, statusFilter, moduleFilter: [], sortBy }),
    [sortBy, statusFilter, tableQuery, tableSourceLogs]
  );
  const insight = useMemo(() => deriveInsight(windowLogs, visibleLogs), [visibleLogs, windowLogs]);
  const canAct = canPerform(state.activeRoleId, "admin.access");
  const canPreviewDeletion = apiMode && canGovern && !!skillRepository?.previewLogDeletion;
  useEffect(() => {
    if (!canPreviewDeletion || !skillRepository?.pendingLogDeletions) return;
    let active = true;
    void skillRepository.pendingLogDeletions().then((items) => { if (active) { setPendingDeletions(items); setDeletionReceiptError(""); } })
      .catch(() => { if (active) setDeletionReceiptError("待清理对象的删除回执加载失败。"); });
    return () => { active = false; };
  }, [canPreviewDeletion, skillRepository, receiptRefresh]);
  const committedLogs = useRef<typeof state.logs | null>(null);
  useLayoutEffect(() => {
    committedLogs.current = canPreviewDeletion ? state.logs : null;
    return () => { committedLogs.current = null; };
  }, [canPreviewDeletion, state.logs]);
  const deleted = (item: LogDeletionStatus) => {
    if (!committedLogs.current) return;
    logActions?.forgetLog?.(item.logId);
    dispatch({ type: "HYDRATE_LOG_RUNTIME", logs: committedLogs.current.filter((record) => record.id !== item.logId) });
    setSelectedRecordId((id) => id === item.logId ? null : id);
    setPendingDeletions((items) => [...items.filter((entry) => entry.logId !== item.logId), ...(item.objects === "pending" ? [item] : [])]);
  };
  const selectedRecord = selectedRecordId ? state.logs.find((log) => log.id === selectedRecordId) ?? null : null;

  const unarchiveLog = (logId: string) => {
    if (!logActions) {
      dispatch({ type: "LOG_ADMIN_UNARCHIVE_LOG", logId });
      setUndoArchive((current) => (current?.logId === logId ? null : current));
      return;
    }
    void runPendingAction("unarchive", logId, async () => {
      await logActions.unarchive(logId);
      setUndoArchive((current) => (current?.logId === logId ? null : current));
    });
  };

  const toggleStatusFilter = (status: string) => {
    if (!Object.keys(statusLabels).includes(status)) return;
    setStatusFilter((current) =>
      current.includes(status as LogStatus) ? current.filter((item) => item !== status) : [...current, status as LogStatus]
    );
  };
  const columns: Column<LogRecord>[] = [
    {
      key: "fileName",
      header: "文件",
      render: (record) => <Button {...actionStyle("link")} htmlType="button" className="font-medium" onClick={() => setSelectedRecordId(record.id)}>{record.fileName.trim() || record.reportId}</Button>,
      sortAccessor: (record) => record.fileName
    },
    {
      key: "logDomainName",
      header: "技能",
      render: (record) => record.logDomainName ?? "通用分析",
      sortAccessor: (record) => record.logDomainName ?? "通用分析"
    },
    {
      key: "status",
      header: "状态",
      headerFilter: {
        label: "状态",
        values: ["Processing", "Complete", "Failed"],
        selectedValues: statusFilter,
        getValue: (record) => record.status,
        renderLabel: (status) => statusLabels[status as LogStatus] ?? status,
        onToggle: toggleStatusFilter,
        onClear: () => setStatusFilter([]),
        align: "right"
      },
      render: (record) => <StatusBadge status={record.status} />,
      sortAccessor: (record) => record.status,
      widthClass: "w-24"
    },
    {
      key: "confidence",
      header: "置信度",
      render: (record) =>
        record.status === "Failed" ? (
          <span className="text-muted-foreground">-</span>
        ) : (
          <span className="inline-flex items-center justify-end gap-1 text-xs">
            <span className="font-mono">{formatPercent(record.confidence)}</span>
            <span className="rounded border border-border px-1 text-muted-foreground">{record.analysisSource === "single-shot-fallback" ? "单次模型" : record.analysisSource === "agent" ? "AI" : "规则"}</span>
          </span>
        ),
      sortAccessor: (record) => record.confidence,
      align: "right",
      widthClass: "w-28"
    },
    { key: "submittedBy", header: "上传者", render: (record) => record.submittedBy, sortAccessor: (record) => record.submittedBy },
    { key: "capturedAt", header: "上传时间", render: (record) => adminDateTime(record.capturedAt), sortAccessor: (record) => record.capturedAt }
  ];

  const resetFilters = () => {
    setTableQuery("");
    setStatusFilter([]);
    setOverviewFilter(null);
    setSortBy({ key: "updatedAtIso", dir: "desc" });
  };

  const handleInsightAction = (kind: "locate-failures" | "send-to-agent" | "dismiss") => {
    if (!insight) {
      return;
    }
    if (kind === "dismiss") {
      writeInsightDismissed();
      setInsightDismissed(true);
      return;
    }
    if (kind === "locate-failures") {
      setStatusFilter(["Failed"]);
      return;
    }

    const preset =
      insight.severity === "error"
        ? "log-admin-failures"
        : insight.severity === "warn"
          ? "log-admin-stuck"
          : "log-admin-confidence-drop";
    if (wiseEffRuntimeMode === "api") {
      dispatchXiaozeOpenHandoff(preset);
      return;
    }
    dispatch({
      type: "PUSH_NOTIFICATION",
      message: "日志治理分析需在 API 模式下通过右下角「小泽」继续。"
    });
  };

  const handleExport = () => {
    const payload = {
      generatedAt: new Date().toISOString(),
      timeWindow,
      ...(collection === "records" ? { metrics } : {}),
      rows: collection === "quality" ? qualityRows : filteredRows.map((record) => ({
        reportId: record.reportId,
        fileName: record.fileName,
        source: record.source,
        status: record.status,
        stage: record.stage,
        confidence: record.confidence,
        updatedAtIso: record.updatedAtIso
      }))
    };

    try {
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `log-admin-report-${todayDateKey()}.json`;
      document.body.appendChild(anchor);
      if (!navigator.userAgent.toLowerCase().includes("jsdom")) {
        anchor.click();
      }
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
    } catch {
      // jsdom and locked-down browser contexts may not support synthetic downloads.
    }

    dispatch({ type: "LOG_ADMIN_EXPORT_REPORT", timeWindow });
  };

  const handleSync = async () => {
    if (collection === "skills") { setSkillsRefreshKey((key) => key + 1); return; }
    if (collection === "quality") { setFeedbackInsightsRefreshKey((key) => key + 1); return; }
    if (collection === "overview") setFeedbackInsightsRefreshKey((key) => key + 1);
    if (!logActions) {
      dispatch({ type: "LOG_ADMIN_SYNC_LOGS" });
      return;
    }

    setSyncPending(true);
    try {
      await logActions.refresh({ includeArchived: true });
    } catch (error) {
      if (!runtimeAlreadyNotified(error)) {
        dispatch({ type: "ADD_NOTIFICATION", message: logRuntimeFailureNotification });
      }
    } finally {
      setSyncPending(false);
    }
  };

  const selectedRecordArchivePending = selectedRecord ? pendingActions.has(pendingKey("archive", selectedRecord.id)) : false;
  const selectedRecordReanalyzePending = selectedRecord ? pendingActions.has(pendingKey("reanalyze", selectedRecord.id)) : false;
  const selectedRecordFeedbackPending = selectedRecord ? pendingActions.has(pendingKey("feedback", selectedRecord.id)) : false;
  const undoArchivePending = undoArchive ? pendingActions.has(pendingKey("unarchive", undoArchive.logId)) : false;

  const hasActiveFilters = tableQuery !== "" || statusFilter.length > 0 || overviewFilter !== null;
  const refreshAction = (
    <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={handleSync} disabled={syncPending} aria-busy={syncPending || undefined}>
      <RefreshCw size={14} aria-hidden="true" />
      刷新
    </Button>
  );
  const reportHeaderActions = (
    <>
      {refreshAction}
      <Button {...actionStyle("primary", "sm")} htmlType="button" onClick={handleExport}>
        <Download size={14} aria-hidden="true" />
        导出 JSON
      </Button>
    </>
  );

  return (
    <DesignProvider><div className="log-admin-page flex flex-col gap-5">
      {collection === "records" && insight && !insightDismissed ? (
        <PageInsightBar
          variant={insight.severity}
          headline={insight.headline}
          description={insight.description}
          onDismiss={() => {
            writeInsightDismissed();
            setInsightDismissed(true);
          }}
          actions={insight.actions.map((action) => ({
            label: action.label,
            onClick: () => handleInsightAction(action.kind),
            variant: "subtle" as const
          }))}
        />
      ) : null}

      <ViewSwitch variant="tabs" ariaLabel="日志后台集合" value={collection} onValueChange={selectCollection}
        items={[
          { value: "overview", label: "概览", id: "log-tab-overview", panelId: "log-panel-overview" },
          { value: "records", label: "日志分析记录", id: "log-tab-records", panelId: "log-panel-records" },
          { value: "skills", label: "分析技能", id: "log-tab-skills", panelId: "log-panel-skills" },
          { value: "quality", label: "分析质量", id: "log-tab-quality", panelId: "log-panel-quality" }
        ]} />
      <TabPanel id={`log-panel-${collection}`} aria-labelledby={`log-tab-${collection}`}>
        {collection === "overview" ? <LogAdminOverview logs={windowLogs} allLogs={visibleLogs} timeWindow={timeWindow} feedback={qualityRows} feedbackLoading={qualityLoading} feedbackUnavailable={qualityUnavailable}
          controls={<><TimeWindowSelect value={timeWindow} onChange={setTimeWindow} /><div className="flex items-center gap-2">{refreshAction}<Button {...actionStyle("primary")} htmlType="button" onClick={() => onNavigate("/logs")}>前往智能分析</Button></div></>}
          onViewRecords={(filter) => { resetFilters(); setOverviewFilter(filter); setLogView("active"); setRecordsTimeWindow(timeWindow); selectCollection("records"); }} /> : null}
        <div hidden={collection !== "skills"}>
          <LogDomainGovernanceSection canGovern={canGovern} logActions={logActions} refreshKey={skillsRefreshKey} onNavigate={onNavigate}
            skillRepository={skillRepository} organizationId={new URLSearchParams(_search).get("organizationId") ?? undefined} apiMode={apiMode} refreshAction={refreshAction} />
        </div>
        <div hidden={collection !== "quality"}>
          <FeedbackQualityInsightsSection timeWindow={overviewTimeWindow} logActions={logActions} rows={qualityRows} loading={qualityLoading} unavailable={qualityUnavailable}
            headerActions={reportHeaderActions} onTimeWindowChange={setOverviewTimeWindow} onViewRecords={() => { resetFilters(); selectCollection("records"); }} />
        </div>
        {collection === "records" ? (
          <AdminListPage label="日志分析记录"
            headerActions={reportHeaderActions}
            headerContent={<ViewSwitch variant="toggle" ariaLabel="日志视图切换" value={logView} onValueChange={(value) => setLogView(value as "active" | "archived")}
              items={[{ value: "active", label: "活跃日志" }, { value: "archived", label: archivedLogs.length > 0 ? `已归档（${archivedLogs.length}）` : "已归档" }]} />}
            filterBar={<>
              <div className="flex w-full flex-wrap items-center gap-2">
                <TimeWindowSelect value={timeWindow} onChange={setTimeWindow} />
                <SearchField
                  value={tableQuery}
                  onValueChange={setTableQuery}
                  placeholder="搜索文件名、技能或结论"
                  ariaLabel="搜索日志分析记录"
                />
                {overviewFilter ? <span className="text-xs text-muted-foreground">{overviewFilter.kind === "degraded" ? "降级到规则" : overviewFilter.kind === "generic" ? "通用分析" : overviewFilter.kind === "skill" ? "所选技能" : overviewFilter.kind === "review" ? "待复核" : overviewFilter.reason ?? "失败记录"}</span> : null}
                {hasActiveFilters && filteredRows.length > 0 ? (
                  <Button {...actionStyle("ghost", "sm")} htmlType="button"
                    onClick={resetFilters}
                    className="h-7 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    重置筛选
                  </Button>
                ) : null}
                <span className="ml-auto text-xs text-muted-foreground">
                  显示 {filteredRows.length} / {tableSourceLogs.length} 条
                </span>
              </div>
            </>}
            table={{ "aria-label": "日志分析记录", rows: filteredRows, rowKey: (record) => record.id, columns,
              onRowClick: (record) => setSelectedRecordId(record.id), selectedRowKey: selectedRecordId ?? undefined, pageSize: 8 }}
            rowActions={canPreviewDeletion || logView === "archived" && canAct ? (record) => ({ label: record.fileName,
              primaryAction: canPreviewDeletion ? { id: "deletion-preview", label: "彻底删除…", onSelect: () => setDeletionPreviewLogId(record.id) } : undefined,
              items: logView === "archived" && canAct ? [{ id: "restore", label: "恢复", disabled: pendingActions.has(pendingKey("unarchive", record.id)), onSelect: () => unarchiveLog(record.id) }] : []
            }) : undefined}
            emptyState={{ message: hasActiveFilters ? "未匹配任何记录" : logView === "archived" ? "暂无已归档日志" : "当前时间窗口内暂无日志",
              actionLabel: hasActiveFilters ? "重置筛选" : "前往智能分析", onAction: hasActiveFilters ? resetFilters : () => onNavigate("/logs") }} />
        ) : null}
      </TabPanel>

      {canPreviewDeletion && (pendingDeletions.length > 0 || deletionReceiptError) ? <section className="space-y-2 rounded-lg border p-4" aria-label="待完成存储清理">
        {deletionReceiptError ? <p role="alert">{deletionReceiptError} <Button {...actionStyle("outline")} htmlType="button" onClick={() => setReceiptRefresh((value) => value + 1)}>重试回执加载</Button></p> : null}
        {pendingDeletions.map((item) => <div key={item.logId} className="flex items-center justify-between gap-3 text-sm"><span className="break-all">{item.logId}：数据库已删除，{item.pendingObjects} 个对象待清理</span>
          <Button {...actionStyle("outline")} htmlType="button" onClick={() => setDeletionPreviewLogId(item.logId)}>继续存储清理</Button></div>)}
      </section> : null}
      {canPreviewDeletion && deletionPreviewLogId && skillRepository?.previewLogDeletion ? <LogDeletionPreviewDialog key={deletionPreviewLogId}
        logId={deletionPreviewLogId} loadPreview={skillRepository.previewLogDeletion} purge={skillRepository.purgeLog}
        loadStatus={skillRepository.getLogDeletionStatus} onDeleted={deleted}
        initialStatus={pendingDeletions.find((item) => item.logId === deletionPreviewLogId)} onClose={() => setDeletionPreviewLogId(null)} /> : null}
      <LogRecordDrawer
        key={selectedRecord?.id ?? "closed"}
        record={selectedRecord}
        loadRecord={skillRepository?.getLog}
        skillRepository={skillRepository}
        open={!!selectedRecord}
        onClose={() => setSelectedRecordId(null)}
        onNavigateToWorkbench={(id) => {
          const target = state.logs.find((log) => log.id === id);
          onNavigate(`/logs${target ? `?id=${target.reportId}` : ""}`);
          setSelectedRecordId(null);
        }}
        onReanalyze={(id) => {
          if (!logActions) {
            dispatch({ type: "LOG_ADMIN_REANALYZE_LOG", logId: id });
            setSelectedRecordId(null);
            return;
          }

          void runPendingAction("reanalyze", id, async () => {
            await logActions.rerun({ logId: id });
            setSelectedRecordId(null);
          });
        }}
        onArchive={(id) => {
          const log = state.logs.find((item) => item.id === id);
          if (!logActions) {
            dispatch({ type: "LOG_ADMIN_ARCHIVE_LOG", logId: id });
            if (log) {
              setUndoArchive({ logId: id, fileName: log.fileName });
            }
            setSelectedRecordId(null);
            return;
          }

          void runPendingAction("archive", id, async () => {
            await logActions.archive(id);
            // The post-archive refresh only returns active logs, so the archived
            // record drops out of local state; force the archived view to reload
            // from the server next time it opens instead of showing a stale blank.
            setArchivedLoaded(false);
            if (log) {
              setUndoArchive({ logId: id, fileName: log.fileName });
            }
            setSelectedRecordId(null);
          });
        }}
        onSubmitHelpfulFeedback={(id) => {
          if (!logActions) {
            const log = state.logs.find((item) => item.id === id);
            dispatch({ type: "ADD_NOTIFICATION", message: log ? `${log.fileName} 反馈已记录` : "日志反馈已记录" });
            return;
          }

          void runPendingAction("feedback", id, async () => {
            await logActions.submitFeedback({ logId: id, rating: "helpful" });
            setFeedbackInsightsRefreshKey((key) => key + 1);
          });
        }}
        canAct={canAct}
        canConfirmEvalCaseDraft={apiMode && sessionPermissions?.includes("logs:admin-domains") === true}
        reanalyzePending={selectedRecordReanalyzePending}
        archivePending={selectedRecordArchivePending}
        feedbackPending={selectedRecordFeedbackPending}
      />

      {undoArchive ? (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 items-center gap-3 rounded-lg border border-border bg-card px-4 py-2.5 shadow-lg"
        >
          <span className="text-sm text-foreground">
            已归档 <span className="font-mono text-xs">{undoArchive.fileName}</span>
            <span className="ml-1 text-xs text-muted-foreground">（可随时在「已归档」视图恢复）</span>
          </span>
          <Button {...actionStyle("link", "sm")} htmlType="button"
            disabled={undoArchivePending}
            aria-busy={undoArchivePending || undefined}
            onClick={() => unarchiveLog(undoArchive.logId)}
            className="text-sm font-medium text-primary hover:underline disabled:pointer-events-none disabled:opacity-50"
          >
            撤销
          </Button>
        </div>
      ) : null}
    </div></DesignProvider>
  );
}
