import { MessageSquareText, TriangleAlert } from "lucide-react";
import { useId, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

type NotificationBellProps = {
  unreadCount: number;
  saveError?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  panel: ReactNode;
};

export function NotificationBell({ unreadCount, saveError, open, onOpenChange, panel }: NotificationBellProps) {
  const showBadge = unreadCount > 0;
  const errorId = useId();
  const closedError = !open && saveError;

  return (
    <div className="topbar-notification">
      <Button
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={showBadge ? `通知，${unreadCount} 条未读` : "通知"}
        aria-describedby={closedError ? errorId : undefined}
        title={closedError || undefined}
        className="icon-button topbar-notification__trigger"
        type="button"
        variant="outline"
        size="icon"
        onClick={() => onOpenChange(!open)}
      >
        {closedError ? <TriangleAlert aria-hidden="true" size={18} className="text-destructive" />
          : <MessageSquareText aria-hidden="true" size={18} />}
        {showBadge ? <span className="notification-badge" aria-hidden="true">{unreadCount > 99 ? "99+" : unreadCount}</span> : null}
      </Button>
      {closedError ? <span role="alert" className="sr-only" id={errorId}>{closedError}</span> : null}
      {open ? panel : null}
    </div>
  );
}
