import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { Clock3, MessagesSquare, Trash2 } from "lucide-react";
import { useXiaozeThreads } from "./XiaozeThreadContext";

type XiaozeThreadHistoryPanelProps = {
  activeThreadId: string;
  onSelectThread: (threadId: string) => void;
  onDeleteThread: (threadId: string) => void | Promise<void>;
  onDismiss?: () => void;
};

const threadTime = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit"
});

function formatThreadTime(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return threadTime.format(date);
}

export function XiaozeThreadHistoryPanel({ activeThreadId, onSelectThread, onDeleteThread, onDismiss }: XiaozeThreadHistoryPanelProps) {
  const { threads, threadsHydrated, historyError, refreshThreads, archivingId } = useXiaozeThreads();
  const [confirmation, setConfirmation] = useState<string>();
  const [failed, setFailed] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLElement>(null);
  useEffect(() => { panel.current?.focus(); }, []);
  useEffect(() => { if (confirmation) cancel.current?.focus(); }, [confirmation]);

  function cancelDelete() {
    setConfirmation(undefined);
    trigger.current?.focus();
  }

  useEffect(() => {
    const element = panel.current;
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      if (!confirmation) onDismiss?.();
      else if (!archivingId) cancelDelete();
    }
    element?.addEventListener("keydown", escape);
    return () => element?.removeEventListener("keydown", escape);
  }, [confirmation, archivingId, onDismiss]);

  async function confirmDelete(id: string) {
    if (archivingId) return;
    setFailed(false);
    panel.current?.focus();
    try {
      await onDeleteThread(id);
      setConfirmation(undefined);
    } catch {
      setFailed(true);
    }
  }
  const sortedThreads = useMemo(
    () => [...threads].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
    [threads]
  );

  return (
    <DesignProvider>
      <section
        ref={panel}
        tabIndex={-1}
        id="xiaoze-thread-history-panel"
        className="xiaoze-thread-history"
        aria-label="历史对话"
        data-testid="xiaoze-thread-history-panel"
      >
        <div className="xiaoze-thread-history__header">
          <div className="xiaoze-thread-history__heading">
            <MessagesSquare size={15} aria-hidden="true" />
            <span>最近对话</span>
          </div>
          <span className="xiaoze-thread-history__count">{sortedThreads.length}</span>
        </div>
        {historyError ? (
          <div role="alert">
            历史对话刷新失败。
            <Button {...actionStyle("link", "sm")} htmlType="button" onClick={() => {
              panel.current?.focus();
              void refreshThreads();
            }}>重试</Button>
          </div>
        ) : null}
        {!threadsHydrated ? <p role="status">正在加载历史对话…</p> : sortedThreads.length === 0 && !historyError ? (
          <p className="xiaoze-thread-history__empty">暂无历史对话，开始第一次提问吧。</p>
        ) : (
          <ul className="xiaoze-thread-history__list">
            {sortedThreads.map((thread) => {
              const isActive = thread.id === activeThreadId;
              return (
                <li key={thread.id} className="xiaoze-thread-history__row">
                  <Button
                    {...actionStyle("outline", "sm")}
                    htmlType="button"
                    disabled={archivingId === thread.id}
                    className={`xiaoze-thread-history__item${isActive ? " is-active" : ""}`}
                    aria-current={isActive ? "true" : undefined}
                    onClick={() => onSelectThread(thread.id)}
                  >
                    <span className="xiaoze-thread-history__item-main">
                      <span className="xiaoze-thread-history__title">{thread.title}</span>
                      <span className="xiaoze-thread-history__preview">{thread.preview}</span>
                    </span>
                    <span className="xiaoze-thread-history__time">
                      <Clock3 size={12} aria-hidden="true" />
                      {formatThreadTime(thread.updatedAt)}
                    </span>
                  </Button>
                  <Button
                    {...actionStyle("ghost", "sm")}
                    htmlType="button"
                    danger
                    disabled={Boolean(archivingId)}
                    aria-expanded={confirmation === thread.id}
                    className="xiaoze-thread-history__delete"
                    aria-label={`删除对话：${thread.title}`}
                    data-testid={`xiaoze-thread-delete-${thread.id}`}
                    onClick={(event) => {
                      trigger.current = event.currentTarget;
                      setFailed(false);
                      setConfirmation(thread.id);
                    }}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </Button>
                  {confirmation === thread.id && (
                    <div className="xiaoze-thread-history__confirm">
                      <span>{archivingId ? "正在删除…" : "删除这段对话？"}</span>
                      <Button {...actionStyle("outline", "sm")} htmlType="button" ref={cancel}
                        disabled={Boolean(archivingId)} onClick={cancelDelete}>取消</Button>
                      <Button {...actionStyle("destructive", "sm")} htmlType="button"
                        disabled={Boolean(archivingId)} onClick={() => void confirmDelete(thread.id)}>确认删除</Button>
                      {failed && <span role="alert">删除失败，请重试。</span>}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </DesignProvider>
  );
}
