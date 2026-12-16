import { useEffect, useMemo, useState } from "react";
import type { PageProps } from "@/app/routes";
import { adaptivePollDelayMs } from "@/application/logs/logRuntime";
import type { LogAnalysisRepository } from "@/application/ports/LogAnalysisRepository";
import type { LogRecord } from "@/domain/prototype/types";
import { presentError } from "@/infrastructure/http/presentError";

export type LogsAuxTab = "report" | "files" | "signals" | "trace";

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

// Keep the report, its shareable URL and the selected history item in sync.
// Only the selected summary owns a detail request or a resume timer.
export function useLogReport(
  logs: readonly LogRecord[],
  logRepository: Pick<LogAnalysisRepository, "getLog"> | undefined,
  dispatch: PageProps["dispatch"]
) {
  const [pendingLink, setPendingLink] = useState(() => new URLSearchParams(window.location.search).get("logId"));
  const [selectedLogId, setSelectedLogId] = useState(logs[0]?.id ?? "");
  const [previousCount, setPreviousCount] = useState(logs.length);
  const [selectedAuxTab, setAuxTab] = useState<LogsAuxTab>("report");

  // Hydration may deliver a copied link's record after mount. Give it
  // priority over the usual selection of the newest upload.
  const linkedLog = useMemo(() => pendingLink && logs.find((log) => log.id === pendingLink), [logs, pendingLink]);
  if (linkedLog) {
    setSelectedLogId(linkedLog.id);
    setPendingLink(null);
  } else if (logs.length > previousCount) {
    setSelectedLogId(logs[0].id);
    setAuxTab("report");
  }
  if (logs.length !== previousCount) setPreviousCount(logs.length);

  const emptyLogRecord = useMemo(() => createEmptyLogRecord(), []);
  const selectedLog = useMemo(() => logs.find((log) => log.id === selectedLogId) ?? logs[0], [logs, selectedLogId]);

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

  function afterDeletion(remaining: readonly LogRecord[]) {
    setSelectedLogId(remaining[0]?.id ?? "");
    setSelectedLogDetail(null);
  }

  return { activeLog, hasActiveLog, selectLog: setSelectedLogId, afterDeletion, selectedAuxTab, setAuxTab };
}
