import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { NotificationItem } from "@/domain/notifications/types";
import {
  createNotificationsClient,
  type NotificationsClient
} from "@/infrastructure/http/notificationsClient";

const unreadPollIntervalMs = 60_000;

export function useNotificationInbox(client: NotificationsClient = createNotificationsClient()) {
  const [open, setOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const writing = useRef(false);
  const refreshAfterWrite = useRef(false);
  const counts = useRef(0);
  const lists = useRef(0);
  const clientRef = useRef(client);
  useLayoutEffect(() => { clientRef.current = client; }, [client]);

  const refreshUnreadCount = useCallback(async () => {
    if (writing.current) return;
    const request = ++counts.current;
    try {
      const result = await clientRef.current.getUnreadCount();
      if (request === counts.current) setUnreadCount(result.count);
    } catch {
      // Retain the last known count. Polling cannot replace the inbox error or hide a valid list.
    }
  }, []);

  const refreshItems = useCallback(async () => {
    if (writing.current) {
      refreshAfterWrite.current = true;
      setLoading(true);
      return;
    }
    const request = ++lists.current;
    setLoading(true);
    try {
      const result = await clientRef.current.listNotifications({ limit: 20 });
      if (request !== lists.current) return;
      setItems(result.items);
      setError("");
    } catch (caught) {
      if (request === lists.current) setError(caught instanceof Error ? caught.message : "无法加载通知");
    } finally {
      if (request === lists.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!saving) void refreshUnreadCount();
  }, [saving, refreshUnreadCount]);

  useEffect(() => {
    const intervalId = window.setInterval(() => void refreshUnreadCount(), unreadPollIntervalMs);
    const handleFocus = () => void refreshUnreadCount();
    window.addEventListener("focus", handleFocus);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", handleFocus);
    };
  }, [refreshUnreadCount]);

  const invalidateList = useCallback(() => {
    lists.current += 1;
    refreshAfterWrite.current = false;
  }, []);
  useEffect(() => {
    if (!open) return;
    void refreshItems();
    return invalidateList;
  }, [open, refreshItems, invalidateList]);

  const saveRead = useCallback(async (notificationId?: string) => {
    if (writing.current) return;
    writing.current = true;
    ++counts.current;
    setSaving(true);
    setSaveError("");
    try {
      if (notificationId !== undefined) {
        const updated = await clientRef.current.markRead(notificationId);
        setItems(current => current.map(item => item.id === notificationId ? updated : item));
        setUnreadCount(current => Math.max(0, current - 1));
      } else {
        await clientRef.current.markAllRead();
        setUnreadCount(0);
        const readAt = new Date().toISOString();
        setItems(current => current.map(item => item.readAt ? item : { ...item, readAt }));
      }
    } catch {
      setSaveError("标记已读失败，请重试。");
    } finally {
      writing.current = false;
      setSaving(false);
      if (refreshAfterWrite.current) {
        refreshAfterWrite.current = false;
        void refreshItems();
      }
    }
  }, [refreshItems]);

  const markRead = useCallback((id: string) => saveRead(id), [saveRead]);
  const markAllRead = useCallback(() => saveRead(), [saveRead]);

  return useMemo(
    () => ({
      open,
      setOpen,
      unreadCount,
      items,
      loading,
      saving,
      saveError,
      error,
      refreshItems,
      markRead,
      markAllRead
    }),
    [error, items, loading, saving, saveError, markAllRead, markRead, open, refreshItems, unreadCount]
  );
}
