import { memo, type ReactNode } from "react";
import { ArrowRight, FolderKanban } from "lucide-react";
import { formatAbsolute, formatRelativeOrAbsolute } from "@/domain/format/formatDateTime";
import type { ReviewInboxRow } from "./ReviewInbox";
import { ReviewDetailButton } from "./ReviewInboxActions";

export const reviewTypeLabels = { all: "全部类型", value: "软件配置", source: "DTS 来源修改", member: "配置文件移除", legacy: "参数与节点" };

type ContentProps = {
  row: ReviewInboxRow;
  projectPath?: (id: string, label: string) => string;
  interactionBusy: boolean;
  mineOnly: boolean;
  select: (row: ReviewInboxRow) => void;
  focusDetail: () => void;
  renderRowTitle?: (row: ReviewInboxRow) => ReactNode;
};

export const QueueRow = memo(function QueueRow({ selected, checked, renderRowSelection, ...content }: ContentProps & {
  selected: boolean;
  checked?: boolean;
  renderRowSelection?: (row: ReviewInboxRow, checked: boolean) => ReactNode;
}) {
  const { row, select, interactionBusy, focusDetail } = content;
  return <tr data-review-row-id={row.id}
    aria-selected={selected} tabIndex={selected ? 0 : -1} className={selected ? "selected-row" : ""}
    onClick={() => select(row)} onKeyDown={(event) => {
      if (interactionBusy || event.target !== event.currentTarget) return;
      if (event.key === " " || event.key === "Enter") {
        event.preventDefault(); select(row);
        if (event.key === "Enter") focusDetail();
      }
    }}>
    {renderRowSelection ? <td>{checked === undefined ? null : renderRowSelection(row, checked)}</td> : null}
    <QueueRowContent {...content} />
  </tr>;
});

// Checking a row or moving keyboard focus changes the row shell, not its preview.
const QueueRowContent = memo(function QueueRowContent({
  row, projectPath, interactionBusy, mineOnly, select, focusDetail, renderRowTitle
}: ContentProps) {
  const projectLabel = projectPath?.(row.projectId, row.project);
  const view = row.view;
  const time = view === "history" ? row.handledAt : row.createdAt;
  return <>
    <td className="change-cell">
      {projectLabel !== undefined ? <span className="review-inbox__project" title={projectLabel}><FolderKanban size={13} aria-hidden="true" />{projectLabel}</span> : null}
      <span className="review-inbox__summary">
      <ReviewDetailButton title={row.title} objectLabel={row.objectLabel} disabled={interactionBusy}
        onOpen={() => { select(row); focusDetail(); }} />
      {row.title && row.objectLabel ? <span className="review-inbox__reason">{row.objectLabel}</span> : null}
      {row.kind === "legacy" && renderRowTitle ? <span className="review-inbox__change-preview">{renderRowTitle(row)}</span> : null}</span>
      {row.changeSummary ? <span className="review-inbox__value" title={row.changeSummary}>{row.changeSummary}</span> : null}
      <span className="review-inbox__row-meta"><span className="review-inbox__chip">{row.typeLabel ?? (row.kind === "legacy" ? "参数变更" : reviewTypeLabels[row.kind])}</span>
        {row.module && row.module !== reviewTypeLabels[row.kind] ? <span title={row.module}>{row.module}</span> : null}
      </span>
      <span className="review-inbox__people" title={`提交人：${row.submitter}${row.view === "pending" && row.assignedTo ? `；指派给：${row.assignedTo}` : row.handledBy ? `；实际处理人：${row.handledBy}` : ""}`}>
        {mineOnly ? "我" : row.submitter}{row.view === "pending" && row.assignedTo ? <> <ArrowRight size={12} aria-hidden="true" /> {row.assignedTo}</> : row.handledBy ? <> · {row.handledBy} 处理</> : null}
      </span>
    </td>
    <td>{time ? <time dateTime={time}
      title={formatAbsolute(time)}>{formatRelativeOrAbsolute(time)}</time>
      : view === "history" ? "未记录" : "提交时间未记录"}</td>
    <td><span className="review-inbox__status" data-tone={row.view === "pending" ? "pending" : /驳回|打回|拒绝/.test(row.status) ? "danger" : /通过|批准|合入/.test(row.status) ? "success" : "neutral"}>{row.status}</span></td>
  </>;
});
