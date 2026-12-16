import { useEffect, useMemo, useRef, useState } from "react";
import type { ParameterCatalogRepository } from "@/application/ports/ParameterCatalogRepository";
import type {
  CatalogDefinitionRevisionResponse,
  CatalogDefinitionTimelineResponse,
  CatalogListQuery
} from "@/infrastructure/http/parameterCatalogDtos";
import { useCatalogRead } from "./useCatalogRead";

type HistoryData = {
  revisions: CatalogDefinitionRevisionResponse["item"][];
  timeline: CatalogDefinitionTimelineResponse;
  revisionCursor: string | null;
  timelineCursor: string | null;
};

export function useCatalogHistory({
  repository, detailScope, definitionId, historyOpen, detailPending, historyPin
}: {
  repository: ParameterCatalogRepository;
  detailScope: object;
  definitionId: string | null;
  historyOpen: boolean;
  detailPending: boolean;
  historyPin: (CatalogListQuery & { catalogReleaseId: string }) | null;
}) {
  const [historyRetryEpoch, setHistoryRetryEpoch] = useState(0);
  const loadHistory = useMemo(() => historyOpen && historyPin && definitionId ? async (): Promise<HistoryData> => {
    const query = { ...historyPin, limit: 50 };
    const [revisionList, timeline] = await Promise.all([
      repository.listDefinitionRevisions(definitionId, query),
      repository.listDefinitionTimeline(definitionId, query)
    ]);
    return {
      revisions: revisionList.items, timeline,
      revisionCursor: revisionList.hasMore ? revisionList.nextCursor : null,
      timelineCursor: timeline.hasMore ? timeline.nextCursor : null
    };
  } : null, [historyOpen, historyPin, definitionId, repository]);
  const history = useCatalogRead(detailScope, loadHistory, historyRetryEpoch);
  const [historyPage, setHistoryPage] = useState<{ source: HistoryData; data: HistoryData; pending?: boolean; error?: string }>();
  const historyGeneration = useRef(0);
  useEffect(() => () => { historyGeneration.current += 1; }, [loadHistory, historyRetryEpoch]);
  const historySource = loadHistory && !history.pending && history.error === undefined ? history.data : undefined;
  const currentHistoryPage = historyPage?.source === historySource ? historyPage : undefined;
  const historyData = currentHistoryPage?.data ?? historySource;
  const historyPending = historyOpen && (detailPending || history.pending || Boolean(currentHistoryPage?.pending));
  const initialHistoryError = history.error !== undefined ? "修订历史读取失败，请重试。" : null;
  const retryHistory = () => setHistoryRetryEpoch(epoch => epoch + 1);

  const loadMoreHistory = async () => {
    if (!historySource || !historyData || !definitionId || !historyPin || historyPending) return;
    const generation = historyGeneration.current;
    const { revisionCursor, timelineCursor } = historyData;
    const query = { ...historyPin, limit: 50 };
    setHistoryPage({ source: historySource, data: historyData, pending: true });
    try {
      const [revisionPage, timelinePage] = await Promise.all([
        revisionCursor ? repository.listDefinitionRevisions(definitionId, { ...query, cursor: revisionCursor }) : null,
        timelineCursor ? repository.listDefinitionTimeline(definitionId, { ...query, cursor: timelineCursor }) : null
      ]);
      if (generation !== historyGeneration.current) return;
      if ((revisionPage?.hasMore && (!revisionPage.nextCursor || revisionPage.nextCursor === revisionCursor)) ||
          (timelinePage?.hasMore && (!timelinePage.nextCursor || timelinePage.nextCursor === timelineCursor))) {
        throw new Error("Invalid history cursor");
      }
      setHistoryPage({ source: historySource, data: {
        revisions: revisionPage ? [...historyData.revisions, ...revisionPage.items] : historyData.revisions,
        revisionCursor: revisionPage?.hasMore ? revisionPage.nextCursor : null,
        timeline: timelinePage ? { ...timelinePage, items: [...historyData.timeline.items, ...timelinePage.items] } : historyData.timeline,
        timelineCursor: timelinePage?.hasMore ? timelinePage.nextCursor : null
      } });
    } catch {
      if (generation === historyGeneration.current) {
        setHistoryPage({ source: historySource, data: historyData, error: "历史记录加载失败，已保留当前记录，请重试。" });
      }
    }
  };

  return {
    historyData,
    historyPending,
    historyError: initialHistoryError ?? currentHistoryPage?.error ?? null,
    historyHasMore: Boolean(historyData?.revisionCursor || historyData?.timelineCursor),
    initialHistoryPending: history.pending,
    initialHistoryError,
    onLoadMoreHistory: initialHistoryError ? retryHistory : () => void loadMoreHistory()
  };
}
