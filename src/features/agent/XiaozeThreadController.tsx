import { useEffect, useRef } from "react";
import type { Message } from "@ag-ui/core";
import { UseAgentUpdate, useAgent } from "@copilotkit/react-core/v2";
import { getXiaozeThread } from "@/infrastructure/http/xiaozeThreadsClient";
import { wiseEffRuntimeMode } from "@/infrastructure/http/runtimeMode";
import { clearXiaozePromptDebugStore } from "./XiaozePromptDebugContext";
import { readActiveXiaozeThreadStoreSnapshot, useXiaozeThreads } from "./XiaozeThreadContext";
import { isKnownPersistedThread } from "./xiaozeThreadStorage";
import { clearXiaozeAgentPendingTurn } from "./xiaozeHttpAgent";

const isApiRuntime = wiseEffRuntimeMode === "api";

function mapThreadMessages(messages: Awaited<ReturnType<typeof getXiaozeThread>>["messages"]): Message[] {
  return messages
    .filter((message) => message.role === "user" || message.role === "assistant" || message.role === "reasoning")
    .map((message) => {
      // Persisted citations travel in metadata so XiaozeTurnBlock renders
      // source links for reloaded threads the same way as live turns.
      const metadata =
        message.metadata || message.citations?.length
          ? { ...(message.metadata ?? {}), ...(message.citations?.length ? { citations: message.citations } : {}) }
          : undefined;
      return {
        id: message.id,
        role: message.role,
        content: message.content,
        ...(metadata ? { metadata } : {})
      } as Message;
    });
}

export function XiaozeThreadController() {
  const { agent } = useAgent({
    agentId: "default",
    updates: [UseAgentUpdate.OnMessagesChanged, UseAgentUpdate.OnRunStatusChanged]
  });
  const { activeThreadId, persistActiveThread, threads, threadsHydrated, apiClient } = useXiaozeThreads();
  const persistActiveThreadRef = useRef(persistActiveThread);
  const loadedThreadRef = useRef<string | null>(null);
  const skipNextPersistRef = useRef(false);

  persistActiveThreadRef.current = persistActiveThread;

  useEffect(() => {
    if (loadedThreadRef.current === activeThreadId) {
      return;
    }
    if (isApiRuntime && !threadsHydrated) {
      return;
    }
    // History can arrive after a turn starts; that live thread already owns its messages.
    if (loadedThreadRef.current === null && agent.isRunning && agent.threadId === activeThreadId) {
      loadedThreadRef.current = activeThreadId;
      return;
    }

    skipNextPersistRef.current = true;
    clearXiaozeAgentPendingTurn(agent);

    if (isApiRuntime) {
      if (!isKnownPersistedThread(threads, activeThreadId)) {
        agent.setMessages([]);
        loadedThreadRef.current = activeThreadId;
        clearXiaozePromptDebugStore();
        return;
      }

      let cancelled = false;
      // Don't show or carry the previous thread's messages into a second
      // switch while the new detail request is still pending.
      loadedThreadRef.current = null;
      agent.setMessages([]);
      clearXiaozePromptDebugStore();

      getXiaozeThread(activeThreadId, apiClient)
        .then((thread) => {
          if (cancelled || agent.isRunning || loadedThreadRef.current === activeThreadId) {
            return;
          }
          agent.setMessages(mapThreadMessages(thread.messages));
          loadedThreadRef.current = activeThreadId;
          clearXiaozePromptDebugStore();
        })
        .catch(() => {
          if (cancelled || agent.isRunning || loadedThreadRef.current === activeThreadId) {
            return;
          }
          agent.setMessages([]);
          loadedThreadRef.current = activeThreadId;
          clearXiaozePromptDebugStore();
        });
      return () => {
        cancelled = true;
      };
    }

    const savedMessages =
      readActiveXiaozeThreadStoreSnapshot().threads.find((thread) => thread.id === activeThreadId)?.messages ?? [];
    agent.setMessages(savedMessages as Message[]);
    loadedThreadRef.current = activeThreadId;
    clearXiaozePromptDebugStore();
  }, [activeThreadId, agent, threads, threadsHydrated, apiClient]);

  useEffect(() => {
    // API list refresh belongs to the completed response, never every token.
    if (isApiRuntime && agent.isRunning) {
      if (agent.threadId === activeThreadId) {
        loadedThreadRef.current = activeThreadId;
        skipNextPersistRef.current = false;
      }
      return;
    }
    if (loadedThreadRef.current !== activeThreadId) {
      return;
    }
    if (skipNextPersistRef.current) {
      skipNextPersistRef.current = false;
      return;
    }
    persistActiveThreadRef.current(agent.messages);
  }, [activeThreadId, agent.messages, agent.isRunning, agent.threadId]);

  return null;
}
