import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { WorkflowPublicationState } from "@/domain/workflowPublication";
import type { WorkflowPublicationClient } from "@/infrastructure/http/workflowPublicationClient";

export type WorkflowPublicationView = {
  status: "loading" | "ready" | "error";
  publication: WorkflowPublicationState | null;
  retry: () => void;
};

/** A snapshot belongs to one authenticated page entry, never to an idle polling loop. */
export function useWorkflowPublication(client: WorkflowPublicationClient | undefined, entryKey: string | null, initialPublication?: WorkflowPublicationState): WorkflowPublicationView {
  const [attempt, setAttempt] = useState(0);
  const entry = useMemo(() => ({ client, entryKey, attempt }), [client, entryKey, attempt]);
  const request = useRef<{ entry: typeof entry; pending: Promise<WorkflowPublicationState> } | null>(null);
  const [snapshot, setSnapshot] = useState<{
    entry: typeof entry;
    status: WorkflowPublicationView["status"];
    publication: WorkflowPublicationState | null;
  } | null>(() => initialPublication ? { entry, status: "ready", publication: initialPublication } : null);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  useEffect(() => {
    if (!entry.entryKey) {
      request.current = null;
      return;
    }
    let cancelled = false;
    if (request.current?.entry !== entry) {
      const pending = entry.client ? entry.client.getPublication() : Promise.reject(new Error("发布配置不可用。"));
      request.current = { entry, pending };
    }
    void request.current.pending
      .then((publication) => {
        if (!cancelled) setSnapshot({ entry, status: "ready", publication });
      })
      .catch(() => {
        if (!cancelled) setSnapshot({ entry, status: "error", publication: null });
      });
    return () => { cancelled = true; };
  }, [entry]);

  if (!entryKey || snapshot?.entry !== entry) {
    return { status: "loading", publication: null, retry };
  }
  return { status: snapshot.status, publication: snapshot.publication, retry };
}
