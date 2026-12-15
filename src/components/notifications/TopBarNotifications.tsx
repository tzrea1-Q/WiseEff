import { lazy } from "react";
import { LazyDialogBoundary } from "@/components/common/LazyDialogBoundary";
import { useNotificationInbox } from "@/application/notifications/useNotificationInbox";
import type { NotificationItem } from "@/domain/notifications/types";
import { createNotificationsClient, type NotificationsClient } from "@/infrastructure/http/notificationsClient";
import { wiseEffRuntimeMode } from "@/infrastructure/http/runtimeMode";
import { NotificationBell } from "./NotificationBell";

const NotificationPanel = lazy(() => import("./NotificationPanel").then((module) => ({ default: module.NotificationPanel })));

type TopBarNotificationsProps = {
  mockNotificationsClient?: NotificationsClient;
  onNavigate: (path: string) => void;
};

function InboxTopBarNotifications({
  client,
  onNavigate
}: {
  client: NotificationsClient;
  onNavigate: (path: string) => void;
}) {
  const inbox = useNotificationInbox(client);

  const close = () => inbox.setOpen(false);
  const handleOpenItem = (item: NotificationItem) => {
    if (!item.readAt) void inbox.markRead(item.id);
    if (item.actionUrl) {
      onNavigate(item.actionUrl);
    }
    close();
  };

  return (
    <NotificationBell
      unreadCount={inbox.unreadCount}
      saveError={inbox.saveError}
      open={inbox.open}
      onOpenChange={inbox.setOpen}
      panel={
        <LazyDialogBoundary title="通知面板" onClose={close}>
          <NotificationPanel
            items={inbox.items}
            unreadCount={inbox.unreadCount}
            loading={inbox.loading}
            saving={inbox.saving}
            saveError={inbox.saveError}
            error={inbox.error}
            onClose={close}
            onRetry={() => void inbox.refreshItems()}
            onMarkAllRead={() => void inbox.markAllRead()}
            onOpenItem={handleOpenItem}
          />
        </LazyDialogBoundary>
      }
    />
  );
}

export function TopBarNotifications({ mockNotificationsClient, onNavigate }: TopBarNotificationsProps) {
  if (wiseEffRuntimeMode === "api") {
    return <InboxTopBarNotifications client={createNotificationsClient()} onNavigate={onNavigate} />;
  }

  if (mockNotificationsClient) {
    return <InboxTopBarNotifications client={mockNotificationsClient} onNavigate={onNavigate} />;
  }

  return null;
}
