import { ArrowLeft, ArrowRight, ExternalLink, Filter, Link2 } from "lucide-react";
import { useState } from "react";
import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { DetailDrawer } from "@/components/design-system/DetailDrawer";
import { actionStyle } from "@/components/design-system/actionStyle";
import { AuditEventDetailPanel } from "./AuditEventDetailPanel";
import { AuditRelatedTimeline } from "./AuditRelatedTimeline";
import type { AuditEventView } from "@/domain/audit/types";

export type AuditEventDetailDialogProps = {
  event: AuditEventView;
  relatedEvents: AuditEventView[];
  relatedLoading?: boolean;
  relatedLoadingMore?: boolean;
  relatedError?: string | null;
  relatedHasMore?: boolean;
  onRetryRelated?: () => void;
  onLoadMoreRelated?: () => void;
  onPrevious?: () => void;
  onNext?: () => void;
  eventUrl?: string;
  targetUrl?: string;
  onClose: () => void;
  onSelectRelated?: (eventId: string) => void;
  onFilterTrace?: (traceId: string) => void;
};

export function AuditEventDetailDialog({
  event,
  relatedEvents,
  relatedLoading = false,
  relatedLoadingMore = false,
  relatedError,
  relatedHasMore = false,
  onRetryRelated,
  onLoadMoreRelated,
  onPrevious,
  onNext,
  eventUrl,
  targetUrl,
  onClose,
  onSelectRelated,
  onFilterTrace
}: AuditEventDetailDialogProps) {
  const [copyStatus, setCopyStatus] = useState<{ eventId: string; message: string; failed: boolean } | null>(null);
  const copyEventLink = async () => {
    const url = new URL(eventUrl ?? window.location.href, window.location.origin);
    url.searchParams.set("eventId", event.id);
    try {
      await navigator.clipboard.writeText(url.href);
      setCopyStatus({ eventId: event.id, message: "事件链接已复制", failed: false });
    } catch {
      setCopyStatus({ eventId: event.id, message: "复制失败，请从浏览器地址栏复制事件链接。", failed: true });
    }
  };
  return (
    <DesignProvider>
      <DetailDrawer key={event.id} wide title="操作证据与变更摘要" pending={false} onDismiss={onClose}
        actions={<>
          {copyStatus?.eventId === event.id ? <p className="audit-copy-status" role={copyStatus.failed ? "alert" : "status"}>{copyStatus.message}</p> : null}
          {onPrevious || onNext ? <div className="audit-event-paging" role="group" aria-label="连续浏览审计事件">
            <Button {...actionStyle("outline")} htmlType="button" onClick={onPrevious} disabled={!onPrevious}
              icon={<ArrowLeft size={16} aria-hidden="true" />}>上一条</Button>
            <Button {...actionStyle("outline")} htmlType="button" onClick={onNext} disabled={!onNext}
              icon={<ArrowRight size={16} aria-hidden="true" />} iconPlacement="end">下一条</Button>
          </div> : null}
          <Button {...actionStyle("outline")} htmlType="button" onClick={() => { void copyEventLink(); }}
            icon={<Link2 size={16} aria-hidden="true" />}>复制链接</Button>
          {targetUrl ? <Button {...actionStyle("outline")} href={targetUrl}
            icon={<ExternalLink size={16} aria-hidden="true" />}>查看业务对象</Button> : null}
          {event.traceId && onFilterTrace ? <Button {...actionStyle("outline")} htmlType="button"
            icon={<Filter size={16} aria-hidden="true" />} onClick={() => onFilterTrace(event.traceId!)}>
            查看完整链路
          </Button> : null}
        </>}>
        <div className="audit-workspace-detail-stack">
          <AuditEventDetailPanel event={event} />
          {event.traceId ? <AuditRelatedTimeline
            events={relatedEvents}
            activeEventId={event.id}
            loading={relatedLoading}
            loadingMore={relatedLoadingMore}
            error={relatedError}
            hasMore={relatedHasMore}
            onRetry={onRetryRelated}
            onLoadMore={onLoadMoreRelated}
            onSelect={onSelectRelated}
          /> : null}
        </div>
      </DetailDrawer>
    </DesignProvider>
  );
}
