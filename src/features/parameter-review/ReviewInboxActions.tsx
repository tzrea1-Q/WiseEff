import { Button, Checkbox, Pagination } from "antd";
import { ChevronDown, ChevronUp, FolderKanban, RefreshCw, SlidersHorizontal, X } from "lucide-react";
import type { ReactNode } from "react";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";

// Keep the queue's keyboard and scrollable table in ReviewInbox. Its controls
// and the inspector share one theme boundary, including standalone inboxes.
export function ReviewInboxLayout({ mineOnly, hasDetail, toolbar, busy, reading, onRefresh, children }: {
  mineOnly: boolean; hasDetail: boolean; toolbar: ReactNode; busy: boolean; reading: boolean;
  onRefresh: () => void; children: ReactNode;
}) {
  return <DesignProvider>
    <div className={`review-inbox${hasDetail ? "" : " review-inbox--empty review-inbox--list-only"}${mineOnly ? " review-inbox--personal" : ""}`}>
      <div className="review-inbox__toolbar">
        {toolbar}
        <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={busy || reading} onClick={onRefresh}>
          <RefreshCw size={14} aria-hidden="true" />{reading ? "刷新中…" : "刷新队列"}
        </Button>
      </div>
      {children}
    </div>
  </DesignProvider>;
}

export function ReviewFilterToggles({ assignedOnly, onAssignedChange, expanded, controls, onToggle, disabled }: {
  assignedOnly?: boolean; onAssignedChange: (checked: boolean) => void;
  expanded: boolean; controls: string; onToggle: () => void; disabled: boolean;
}) {
  return <>
    {assignedOnly !== undefined ? <Checkbox className="review-inbox__assigned" disabled={disabled} checked={assignedOnly}
      onChange={(event) => onAssignedChange(event.target.checked)}>待我处理</Checkbox> : null}
    <Button {...actionStyle("ghost", "sm")} htmlType="button" aria-expanded={expanded} aria-controls={controls}
      disabled={disabled} onClick={onToggle}><SlidersHorizontal size={14} aria-hidden="true" />筛选</Button>
  </>;
}

export function ReviewFilterSummary({ filters, onClear, disabled }: {
  filters: { key: string; label: string; remove: () => void }[];
  onClear?: () => void; disabled: boolean;
}) {
  return <div className="review-inbox__filter-summary" aria-label="已应用筛选">
    {filters.map(({ key, label, remove }) => <Button key={key} {...actionStyle("outline", "sm")} htmlType="button"
      disabled={disabled} aria-label={`移除${label}筛选`} onClick={remove}>{label}<X size={12} aria-hidden="true" /></Button>)}
    {onClear ? <Button {...actionStyle("ghost", "sm")} htmlType="button" disabled={disabled} onClick={onClear}>清除筛选</Button> : null}
  </div>;
}

export function ReviewDetailButton({ title, objectLabel, disabled, onOpen }: {
  title: string; objectLabel?: string; disabled: boolean; onOpen: () => void;
}) {
  return <Button {...actionStyle("link", "sm")} htmlType="button"
    disabled={disabled} className="review-inbox__detail-button" title={title}
    aria-label={`${objectLabel ? `${objectLabel}，` : ""}查看 ${title} 提交详情`}
    onClick={(event) => { event.stopPropagation(); onOpen(); }}>
    <span className="review-inbox__detail-label">{title || objectLabel}</span>
  </Button>;
}

export function ReviewDetailBar({ project, type, index, count, disabled, onSelect }: {
  project: string; type: string; index: number; count: number; disabled: boolean; onSelect: (index: number) => void;
}) {
  return <div className="review-inbox__detail-bar">
    <FolderKanban size={16} aria-hidden="true" />
    <p className="review-inbox__detail-context" title={project}>{project} · {type}</p>
    <span className="review-inbox__position">{index + 1} / {count}</span>
    <Button {...actionStyle("ghost", "sm")} htmlType="button" aria-label="上一条变更" title="上一条变更"
      disabled={disabled || index <= 0} onClick={() => onSelect(index - 1)}><ChevronUp size={16} aria-hidden="true" /></Button>
    <Button {...actionStyle("ghost", "sm")} htmlType="button" aria-label="下一条变更" title="下一条变更"
      disabled={disabled || index + 1 >= count} onClick={() => onSelect(index + 1)}><ChevronDown size={16} aria-hidden="true" /></Button>
  </div>;
}

export function ReviewMissingDetail({ hiddenSelection, onRecover }: { hiddenSelection: boolean; onRecover: () => void }) {
  return <aside className="review-detail review-inbox__unselected">
    {hiddenSelection ? <p role="status">当前请求被筛选条件隐藏，清除筛选后可继续查看。</p>
      : <p role="alert">无法打开该请求，它可能已移出当前项目队列。</p>}
    <Button {...actionStyle("outline")} htmlType="button" onClick={onRecover}>
      {hiddenSelection ? "显示当前请求" : "返回当前项目队列"}
    </Button>
  </aside>;
}

export function ReviewStartAction({ onStart }: { onStart: () => void }) {
  return <Button {...actionStyle("primary", "sm")} htmlType="button" onClick={onStart}>前往参数修改</Button>;
}

export function ReviewMoreRows({ remaining, onShow }: { remaining: number; onShow: () => void }) {
  return <Button {...actionStyle("link", "sm")} htmlType="button" block onClick={onShow}>
    显示本页剩余 {remaining} 条
  </Button>;
}

export function ReviewQueuePager({ page, size, total, bulk, disabled, onSelect }: {
  page: number; size: number; total: number; bulk: boolean; disabled: boolean; onSelect: (index: number) => void;
}) {
  return <nav className="review-inbox__pages" aria-label="变更队列分页">
    <span>共 {total} 条{bulk ? " · 全选包含所有筛选结果" : ""}</span>
    <Pagination simple={{ readOnly: true }} size="small" showSizeChanger={false} disabled={disabled}
      current={page + 1} pageSize={size} total={total} onChange={next => onSelect((next - 1) * size)} />
  </nav>;
}
