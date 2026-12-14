import { ChevronDown } from "lucide-react";
import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import "./audit-detail.css";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { presentAuditAction, presentAuditKind } from "@/domain/audit/auditSlugLabels";
import type { AuditEventView } from "@/domain/audit/types";
import { getAuditSeverityLabel, type AuditSeverity } from "@/domain/audit/types";

export type AuditTimelineProps = {
  events: AuditEventView[];
  initialVisible?: number;
  selectedId?: string | null;
  onSelect?: (eventId: string) => void;
  className?: string;
};

const severityBadge: Record<AuditSeverity, string> = {
  High: "bg-[var(--danger-soft)] text-[var(--danger)]",
  Medium: "bg-[var(--warning-soft)] text-[var(--warning)]",
  Low: "bg-muted text-muted-foreground",
  info: "bg-muted text-muted-foreground"
};

export function AuditTimeline({ events, initialVisible = 5, selectedId, onSelect, className }: AuditTimelineProps) {
  const [expanded, setExpanded] = useState(false);
  const visibleEvents = expanded ? events : events.slice(0, initialVisible);
  const canExpand = events.length > initialVisible;

  return (
    <DesignProvider><section className={cn("audit-timeline-panel rounded-lg border border-border bg-card", className)}>
      <header className="audit-timeline-panel-head">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold text-foreground">审计事件</h3>
          <span className="text-xs text-muted-foreground">{events.length} 条</span>
        </div>
      </header>
      {events.length === 0 ? (
        <p className="audit-timeline-empty text-sm text-muted-foreground">暂无审计事件</p>
      ) : (
        <>
          <ul className="audit-timeline-list">
            {visibleEvents.map((event, index) => {
              const selected = selectedId === event.id;
              const action = presentAuditAction(event.action);
              const kind = presentAuditKind(event.kind);
              return (
                <li key={event.id} className="audit-timeline-list-item">
                  <Button
                    {...actionStyle("ghost")}
                    htmlType="button"
                    className={cn(
                      "audit-timeline-item audit-timeline-row",
                      selected && "audit-timeline-item-selected"
                    )}
                    aria-pressed={selected}
                    onClick={() => onSelect?.(event.id)}
                  >
                    <span className="audit-timeline-index" aria-hidden="true">{index + 1}</span>
                    <span
                      className={cn(
                        "audit-timeline-severity inline-flex h-5 shrink-0 items-center rounded-md px-1.5 text-xs font-semibold",
                        severityBadge[event.severity] ?? severityBadge.info
                      )}
                    >
                      {getAuditSeverityLabel(event.severity)}
                    </span>
                    <div className="audit-timeline-content min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-foreground">
                        {kind.isRaw ? <code>{kind.label}</code> : <span>{kind.label}</span>}
                        <span className="mx-1">·</span>
                        {action.isRaw ? <code>{action.label}</code> : <span>{action.label}</span>}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        <code>{event.kind}</code>
                        {action.isRaw || action.label !== event.action ? <><span className="mx-1">·</span><code>{event.action}</code></> : null}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        <span>{event.actorType === "system" ? "系统" : event.actor}</span>
                        <span className="mx-1">·</span>
                        <span>{event.timeLabel}</span>
                      </p>
                    </div>
                  </Button>
                </li>
              );
            })}
          </ul>
          {canExpand ? (
            <Button
              {...actionStyle("link", "sm")}
              htmlType="button"
              aria-expanded={expanded}
              onClick={() => setExpanded((value) => !value)}
              className="audit-timeline-expand"
            >
              <ChevronDown aria-hidden="true" size={16} className={cn("transition-transform", expanded && "rotate-180")} />
              {expanded ? "收起" : `展开更多（${events.length - initialVisible}）`}
            </Button>
          ) : null}
        </>
      )}
    </section></DesignProvider>
  );
}
