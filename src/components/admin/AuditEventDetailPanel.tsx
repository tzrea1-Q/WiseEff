import { ChevronDown, UserRound } from "lucide-react";
import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { useState } from "react";
import { useProjectPath } from "@/components/common/ProjectTree";
import { presentAuditEvent } from "@/domain/audit/presentAuditEvent";
import type { AuditEventView, AuditValueState } from "@/domain/audit/types";
import { getAuditSeverityLabel, type AuditSeverity } from "@/domain/audit/types";
import { cn } from "@/lib/utils";
import { historicalIdentityLabel } from "@/domain/identity/historicalAttribution";
import "./audit-detail.css";

const severityBadge: Record<AuditSeverity, string> = {
  High: "audit-panel-severity-high",
  Medium: "audit-panel-severity-medium",
  Low: "audit-panel-severity-low",
  info: "audit-panel-severity-info"
};

export type AuditEventDetailPanelProps = {
  event: AuditEventView;
  className?: string;
};

function EvidenceValue({ value, state, otherState }: { value: string; state?: AuditValueState; otherState?: AuditValueState }) {
  const compact = value.replace(/\s+/g, " ");
  const longValue = value.length > 120 || value.split("\n").length > 4;
  return <>
    {state === "deleted" || state === "present" && otherState === "deleted" ? <span className={cn("audit-value-state", state === "deleted" ? "audit-value-state-deleted" : "audit-value-state-present")}>{state === "deleted" ? "已删除" : "有效值"}</span> : null}
    {state === "deleted" ? <span className="audit-retained-value-label">保留的历史内容</span> : null}
    {longValue ? <div className="audit-evidence-value">
    <code>{compact.length > 120 ? `${compact.slice(0, 120)}…` : compact}</code>
    <details><summary>查看完整值</summary><pre><code>{value}</code></pre></details>
    </div> : <code>{value}</code>}
  </>;
}

export function AuditEventDetailPanel({ event, className }: AuditEventDetailPanelProps) {
  const [technicalOpen, setTechnicalOpen] = useState(false);
  const projectPath = useProjectPath();
  const presentation = presentAuditEvent(event);

  return (
    <DesignProvider><section className={cn("audit-event-detail-panel", className)} aria-label="审计事件详情">
      <header className="audit-event-detail-panel-hero">
        <div className="audit-event-detail-panel-hero-top">
          <span className={cn("audit-panel-severity", severityBadge[event.severity] ?? "audit-panel-severity-low")}>
            {getAuditSeverityLabel(event.severity)}
          </span>
          <span className="audit-panel-kind">{presentation.kindLabel}</span>
          <span className="audit-panel-app">{presentation.appLabel}</span>
        </div>
        <h3 className="audit-event-detail-panel-title">{presentation.headline}</h3>
        {!presentation.parameterChange && !presentation.statusChange && presentation.summary !== presentation.headline ? <p className="audit-event-detail-panel-summary">{presentation.summary}</p> : null}
      </header>

      <dl className="audit-event-context">
        <div><dt>{event.targetName ? "当前对象名称" : "操作对象"}</dt><dd>{presentation.targetLabel}</dd></div>
        <div><dt>{event.projectName || event.projectCode ? "当前所属项目" : "所属范围"}</dt><dd>{event.projectId ? projectPath(event.projectId, presentation.projectLabel) : presentation.projectLabel}</dd></div>
        {event.historicalAttribution && event.organizationId !== null ? <div><dt>发生组织</dt><dd>{historicalIdentityLabel(event.historicalAttribution.organization)}</dd></div> : null}
        <div><dt>操作人</dt><dd>{presentation.actor.name}{presentation.actor.name !== presentation.actor.typeLabel ? <span>{presentation.actor.typeLabel}</span> : null}</dd></div>
        <div><dt>发生时间</dt><dd><time dateTime={event.createdAt}>{presentation.timestamp.absolute}</time><span>{presentation.timestamp.relative}</span></dd></div>
      </dl>

      {presentation.outcomes.length > 0 ? <section className="audit-event-detail-panel-section" aria-label="操作结果">
        <h4>操作结果</h4>
        <dl className="audit-event-context">{presentation.outcomes.map((outcome) => <div key={outcome.label}><dt>{outcome.label}</dt><dd>{outcome.value}</dd></div>)}</dl>
      </section> : null}

      {presentation.statusChange ? (
        <section className="audit-event-detail-panel-section" aria-label="流程状态">
          <h4>流程状态</h4>
          <div className="audit-status-flow">
            <span>{presentation.statusChange.from}</span>
            <span className="audit-status-flow-arrow" aria-hidden="true">→</span>
            <span>{presentation.statusChange.to}</span>
          </div>
        </section>
      ) : null}

      {presentation.parameterChange ? (
        <section className="audit-event-detail-panel-section" aria-label="参数变更">
          <h4>变更证据</h4>
          <p className="audit-evidence-source">{presentation.evidenceSource ?? "事件发生时记录的变更内容"}</p>
          <div className="audit-parameter-change-card">
            {presentation.parameterChange.module || presentation.parameterChange.risk || presentation.parameterChange.entries ? <div className="audit-parameter-change-head">
              <div>
                <strong>{presentation.parameterChange.entries ? `${presentation.parameterChange.entries.length} 项参数变更` : presentation.parameterChange.name}</strong>
                {presentation.parameterChange.module ? (
                  <span className="audit-parameter-change-module">{presentation.parameterChange.module}</span>
                ) : null}
              </div>
              {presentation.parameterChange.risk ? (
                  <span className="audit-parameter-change-risk">风险：{getAuditSeverityLabel(presentation.parameterChange.risk)}</span>
              ) : null}
            </div> : null}
            {(presentation.parameterChange.entries ?? [presentation.parameterChange]).map((change) => <div className="audit-evidence-change" key={change.name}>
              {presentation.parameterChange?.entries ? <h5>{change.name}</h5> : null}
              <div className="audit-diff-card audit-parameter-diff">
                <div>
                  <span className="audit-diff-label">变更前</span>
                  <EvidenceValue value={change.previousValue} state={change.previousValueState} otherState={change.newValueState} />
                  {presentation.parameterChange?.unit ? <span className="audit-diff-unit">{presentation.parameterChange.unit}</span> : null}
                </div>
                <div className="audit-diff-arrow" aria-hidden="true">→</div>
                <div>
                  <span className="audit-diff-label">变更后</span>
                  <EvidenceValue value={change.newValue} state={change.newValueState} otherState={change.previousValueState} />
                  {presentation.parameterChange?.unit ? <span className="audit-diff-unit">{presentation.parameterChange.unit}</span> : null}
                </div>
              </div>
            </div>)}
            {presentation.parameterChange.reason ? (
              <p className="audit-parameter-change-reason">
                <span>变更原因</span>
                {presentation.parameterChange.reason}
              </p>
            ) : null}
          </div>
        </section>
      ) : null}

      {!presentation.parameterChange && (presentation.evidenceSource || !presentation.statusChange) ? (
        <section className="audit-evidence-empty" aria-label="变更证据">
          <h4>变更证据</h4>
          <p>{presentation.evidenceSource ?? "此事件未记录可展示的变更前后内容。操作记录已保留，可展开技术追踪信息核查。"}</p>
        </section>
      ) : null}

      {presentation.participants.length > 0 ? (
        <section className="audit-event-detail-panel-section" aria-label="参与人员">
          <h4>
            <UserRound size={16} aria-hidden="true" />
            参与人员
          </h4>
          <ul className="audit-participant-list">
            {presentation.participants.map((participant, index) => (
              <li key={`${participant.role}-${participant.name}-${index}`}>
                <div className="audit-participant-main">
                  <span className="audit-participant-role">{participant.role}</span>
                  <strong>{participant.name}</strong>
                  {participant.action ? <span className="audit-participant-action">{participant.action}</span> : null}
                </div>
                {participant.note ? <p className="audit-participant-note">{participant.note}</p> : null}
                {participant.time ? <time className="audit-participant-time">{participant.time}</time> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {presentation.notes.length > 0 ? (
        <section className="audit-event-detail-panel-section" aria-label="备注说明">
          <h4>备注说明</h4>
          <ul className="audit-note-list">
            {presentation.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {presentation.technical.length > 0 ? (
        <section className="audit-event-detail-panel-section audit-event-detail-panel-technical">
          <Button
            {...actionStyle("outline")}
            htmlType="button"
            className="audit-technical-toggle"
            aria-expanded={technicalOpen}
            onClick={() => setTechnicalOpen((open) => !open)}
          >
            <span>技术追踪信息</span>
            <ChevronDown aria-hidden="true" className={cn("audit-technical-chevron", technicalOpen && "audit-technical-chevron-open")} size={16} />
          </Button>
          {technicalOpen ? (
            <dl className="audit-detail-metadata audit-detail-targets">
              {presentation.technical.map((row) => (
                <div className="audit-detail-row" key={row.label}>
                  <dt>{row.label}</dt>
                  <dd>{row.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </section>
      ) : null}
    </section></DesignProvider>
  );
}
