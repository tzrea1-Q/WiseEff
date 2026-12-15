import { ArrowRight } from "lucide-react";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import type { DebugParameter, DebugSnapshot } from "@/domain/prototype/types";

const riskLabels: Record<DebugParameter["risk"], string> = {
  High: "高",
  Medium: "中",
  Low: "低"
};

export function RollbackConfirmDialog({
  snapshot,
  target,
  pending,
  error,
  parameters,
  onCancel,
  onConfirm
}: {
  snapshot: DebugSnapshot;
  target?: string;
  pending?: boolean;
  error?: string;
  parameters: DebugParameter[];
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const parameterMap = new Map(parameters.map((parameter) => [parameter.id, parameter]));
  const entries = snapshot.entries.map((entry) => ({
    entry,
    parameter: parameterMap.get(entry.parameterId)
  }));

  return (
    <ConfirmDialog open className="rollback-confirm-dialog" tone="danger" title="确认回滚到上次快照"
      confirmLabel={`确认回滚 (${snapshot.entries.length} 项)`}
      confirmDisabled={Boolean(error) || !entries.length}
      pending={pending} pendingLabel="正在回滚…" error={error} onCancel={onCancel} onConfirm={onConfirm}
      description={
        <>
          {target ? <p>调试目标：<strong>{target}</strong></p> : null}
          <p>快照：<code>{snapshot.id}</code> · 风险：{riskLabels[snapshot.risk]}</p>
          <p>以下 {entries.length} 项参数将恢复为下发前的值。目标值保留，不会被清除。</p>
        </>
      }
      extra={
        <ul className="rollback-confirm-list">
          {entries.map(({ entry, parameter }) => (
            <li key={entry.parameterId}>
              <div className="rollback-confirm-name">
                <strong>{parameter?.name ?? entry.parameterId}</strong>
                {parameter ? <small>{parameter.key}</small> : null}
              </div>
              <div className="rollback-confirm-diff">
                <span className="diff-before mono">{entry.nextValue}{parameter?.unit ?? ""}</span>
                <ArrowRight size={14} aria-hidden="true" />
                <span className="diff-after mono">{entry.previousValue}{parameter?.unit ?? ""}</span>
              </div>
              {parameter ? <RiskBadge risk={parameter.risk} /> : null}
            </li>
          ))}
        </ul>
      }
    />
  );
}

function RiskBadge({ risk }: { risk: DebugParameter["risk"] }) {
  return <span className={`risk-badge ${risk.toLowerCase()}`}>{riskLabels[risk]}</span>;
}
