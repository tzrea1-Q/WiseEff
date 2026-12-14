import type { DtsReleaseReadiness, DtsReleaseReadinessIssue } from "@/application/ports/DtsStructuredRepository";
import {
  releaseReadinessAllowsCreate,
  releaseReadinessAllowsRelease
} from "@/application/project-configuration/releaseReadinessGates";
import { presentErrorMessage } from "@/infrastructure/http/presentError";
import { Button, Checkbox } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";

const LEVEL_LABEL: Record<DtsReleaseReadiness["level"], string> = {
  blocked: "已阻断",
  warning: "需确认",
  ready: "检查通过",
  "in-sync": "与正式版本一致"
};

export type WorkbenchReleaseReadinessSummaryProps = {
  readiness: DtsReleaseReadiness | null;
  loading: boolean;
  error: string;
  localSessionDirty: boolean;
  onRetry: () => void;
  onOpenIssues: () => void;
  pressed?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
};

/** @deprecated Prefer releaseReadinessAllowsCreate — kept as workbench alias. */
export const workbenchReadinessAllowsCreate = releaseReadinessAllowsCreate;

/** @deprecated Prefer releaseReadinessAllowsRelease — kept as workbench alias. */
export const workbenchReadinessAllowsRelease = releaseReadinessAllowsRelease;

export function WorkbenchReleaseReadinessSummary({
  readiness,
  loading,
  error,
  localSessionDirty,
  onOpenIssues,
  pressed,
  disabled,
  readOnly = false
}: WorkbenchReleaseReadinessSummaryProps) {
  const unavailable = Boolean(error || !readiness?.available);
  const status = readOnly ? "只读" : localSessionDirty ? "有未提交变更" : loading ? "检查中…"
    : unavailable ? "检查不可用" : LEVEL_LABEL[readiness!.level];

  return (
    <DesignProvider><div
      className={`configuration-workbench__readiness is-${readOnly ? "readonly" : unavailable ? "unavailable" : readiness!.level}`}
      role="status"
      aria-label="配置版本状态"
      data-level={readiness?.level}
      data-can-create={String(!readOnly && !loading && !error && workbenchReadinessAllowsCreate(readiness, localSessionDirty))}
      data-can-release={String(!readOnly && !loading && !error && workbenchReadinessAllowsRelease(readiness, localSessionDirty))}
    >
      <Button {...actionStyle("outline", "sm")} htmlType="button" aria-pressed={pressed} disabled={disabled}
        onClick={onOpenIssues} title={error ? presentErrorMessage(error, "版本检查不可用。") : undefined}>
        配置版本<span aria-hidden="true">·</span><span>{status}</span>
      </Button>
    </div></DesignProvider>
  );
}

export type WorkbenchReleaseReadinessIssuesProps = {
  readiness: DtsReleaseReadiness | null;
  acknowledgedWarningIds: ReadonlySet<string>;
  onAcknowledgeWarning: (issueId: string) => void;
  onSelectIssue: (issue: DtsReleaseReadinessIssue) => void;
  onRetry: () => void;
};

export function WorkbenchReleaseReadinessIssues({
  readiness,
  acknowledgedWarningIds,
  onAcknowledgeWarning,
  onSelectIssue,
  onRetry
}: WorkbenchReleaseReadinessIssuesProps) {
  if (!readiness?.available) {
    return (
      <DesignProvider><div className="configuration-workbench__readiness-issues" role="region" aria-label="版本检查问题">
        {readiness
          ? <p role="alert">{presentErrorMessage(readiness.unavailableReason, "版本检查不可用。")}</p>
          : <p>尚未取得版本检查结果。</p>}
        <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={onRetry}>
          重新检查
        </Button>
      </div></DesignProvider>
    );
  }

  const issues = [...readiness.blockers, ...readiness.warnings];
  if (issues.length === 0) {
    return (
      <div className="configuration-workbench__readiness-issues" role="region" aria-label="版本检查问题">
        <p>版本检查通过。</p>
      </div>
    );
  }

  return (
    <DesignProvider><div className="configuration-workbench__readiness-issues" role="region" aria-label="版本检查问题">
      <strong>版本检查问题</strong>
      <ul className="configuration-workbench__readiness-issue-list">
        {issues.map((issue) => {
          const acknowledged = acknowledgedWarningIds.has(issue.id) || Boolean(issue.acknowledged);
          const actionable = Boolean(issue.target?.fileId || issue.remediation.kind === "complete-pending-change" && issue.remediation.href);
          const description = [
            <span key="severity">{issue.severity === "blocker" ? "阻断" : "警告"}</span>,
            <strong key="message">{issue.message}</strong>,
            <small key="remediation">{presentErrorMessage(issue.remediation.label, issue.remediation.kind === "complete-pending-change" ? "前往变更审核" : "请检查配置后重试。")}</small>
          ];
          return (
            <li key={issue.id} data-severity={issue.severity} data-code={issue.code}>
              {actionable ? <Button
                {...actionStyle("outline")}
                className="configuration-workbench__readiness-issue"
                htmlType="button"
                onClick={() => onSelectIssue(issue)}
              >
                {description}
              </Button> : <div className="configuration-workbench__readiness-issue">{description}</div>}
              {issue.acknowledgementRequired ? (
                <Checkbox
                  checked={acknowledged}
                  onChange={() => onAcknowledgeWarning(issue.id)}
                  aria-label={`确认警告 ${issue.message}`}
                >
                  已审阅确认
                </Checkbox>
              ) : null}
            </li>
          );
        })}
      </ul>
      {issues.some(issue => issue.remediation.kind === "retry-evaluation") && (
        <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={onRetry}>重新检查</Button>
      )}
    </div></DesignProvider>
  );
}
