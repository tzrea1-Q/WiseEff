import { Button } from "antd";
import { useRef } from "react";
import { CheckCheck, Inbox, X } from "lucide-react";
import { ModalDialog } from "@/components/common/ModalDialog";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { formatAbsolute, formatRelativeOrAbsolute } from "@/domain/format/formatDateTime";
import type { NotificationItem } from "@/domain/notifications/types";

type NotificationPanelProps = {
  items: NotificationItem[];
  unreadCount?: number;
  loading: boolean;
  saving?: boolean;
  saveError?: string;
  error: string;
  onClose: () => void;
  onRetry: () => void;
  onMarkAllRead: () => void;
  onOpenItem: (item: NotificationItem) => void;
};

export function NotificationPanel({
  items, unreadCount, loading, saving, saveError, error, onClose, onRetry, onMarkAllRead, onOpenItem
}: NotificationPanelProps) {
  // The bell counts the entire inbox, including unread items beyond the first page.
  const unread = Math.max(unreadCount ?? 0, items.filter(item => !item.readAt).length);
  const closeRef = useRef<HTMLButtonElement>(null);
  const runAction = (action: () => void) => {
    // Both actions disable or remove their trigger while the dialog stays open.
    closeRef.current?.focus();
    action();
  };

  return <DesignProvider>
    <ModalDialog open className="topbar-notification__panel" backdropClassName="topbar-notification__backdrop" onDismiss={onClose}>
      {({ titleId }) => <>
        <header className="topbar-notification__header">
          <h2 id={titleId} aria-label="通知面板">通知</h2>
          {unread > 0 ? <span className="topbar-notification__count">{unread} 条未读</span> : null}
          <div className="topbar-notification__header-actions">
            {unread > 0 && !error ? <Button {...actionStyle("link", "sm")} htmlType="button" disabled={loading || saving}
              onClick={() => runAction(onMarkAllRead)} icon={<CheckCheck size={15} aria-hidden="true" />}>全部标为已读</Button> : null}
            <Button ref={closeRef} {...actionStyle("ghost", "sm")} htmlType="button" aria-label="关闭通知面板" onClick={onClose}
              icon={<X size={16} aria-hidden="true" />} />
          </div>
        </header>
        {saveError ? <p role="alert" className="topbar-notification__status topbar-notification__status--error">{saveError}</p> : null}
        {loading ? <p className="topbar-notification__status" role="status">正在加载通知…</p>
          : error ? <div className="topbar-notification__status topbar-notification__status--error">
            <p role="alert">{error}</p>
            <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={() => runAction(onRetry)}>重试</Button>
          </div>
          : !items.length ? <div className="topbar-notification__empty" role="status">
            <Inbox aria-hidden="true" size={28} />暂无通知
          </div>
          : <ul className="topbar-notification__list" aria-busy={saving}>
            {items.map(item => <li key={item.id}>
              <Button {...actionStyle("ghost")} htmlType="button" className="topbar-notification__item"
                data-unread={!item.readAt} disabled={saving} onClick={() => onOpenItem(item)}>
                <span className="topbar-notification__item-title">
                  <span className="sr-only">{item.readAt ? "已读，" : "未读，"}</span>{item.title}
                </span>
                <span className="topbar-notification__item-body">{item.body}</span>
                <time dateTime={item.createdAt} title={formatAbsolute(item.createdAt)}>{formatRelativeOrAbsolute(item.createdAt)}</time>
              </Button>
            </li>)}
          </ul>}
      </>}
    </ModalDialog>
  </DesignProvider>;
}
