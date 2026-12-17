import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useScopeKey } from "@/hooks/useScopeKey";
import { createSourceEditSession } from "@/application/project-configuration/sourceEditSession";
import type { StructuredEditSession } from "@/application/project-configuration/structuredEditSession";
import { presentError } from "@/infrastructure/http/presentError";
import type { WorkbenchDtsEditorSessions } from "./WorkbenchDtsEditor";

type DraftOptions = {
  structuredEditSession: Pick<StructuredEditSession, "getSnapshot" | "discard">;
  sessionDraftsDirty: boolean;
  draftScope: string;
  returnPath: string;
  onNavigate: (path: string) => void;
};

export function useWorkbenchSourceDrafts({
  structuredEditSession, sessionDraftsDirty, draftScope, returnPath, onNavigate
}: DraftOptions) {
  // Keep the guard through navigation. An unmount flush must not recreate a discarded draft.
  const leaving = useRef(false);
  const [sourceEditSession] = useState(() => {
    const session = createSourceEditSession();
    return {
      ...session,
      change: (...args: Parameters<typeof session.change>) => {
        if (!leaving.current) session.change(...args);
      }
    };
  });
  const [editorCache] = useState(() => {
    const sessions: WorkbenchDtsEditorSessions = new Map();
    return { sessions, drop: (key: string) => sessions.delete(key), clear: () => sessions.clear() };
  });
  const sourceFlushRef = useRef<(() => void) | null>(null);
  const { files } = useSyncExternalStore(
    sourceEditSession.subscribe, sourceEditSession.getSnapshot, sourceEditSession.getSnapshot
  );
  const sourceFiles = useMemo(() => Object.values(files), [files]);
  const [sourceBufferDirty, setSourceBufferDirty] = useState(false);
  const sourceDraftsDirty = sourceBufferDirty || sourceFiles.some(file => file.dirty);
  const draftsDirty = sessionDraftsDirty || sourceDraftsDirty;

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!sourceDraftsDirty) return;
      void sourceEditSession.flush();
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      void sourceEditSession.flush();
    };
  }, [sourceDraftsDirty, sourceEditSession]);

  // The same structured session hydrates different files. A completed source
  // write belongs to the confirmation that started it, even across A → B → A.
  const scope = useScopeKey(structuredEditSession, draftScope, returnPath);
  const active = useRef<number | null>(null);
  useLayoutEffect(() => {
    active.current = scope;
    leaving.current = false;
    return () => { active.current = null; };
  }, [scope]);
  const [dialog, setDialog] = useState<{ scope: number; pending: boolean; error: string } | null>(null);
  const current = dialog?.scope === scope ? dialog : null;
  const handleLeaveWorkbench = useCallback(() => {
    if (active.current !== scope || leaving.current) return;
    sourceFlushRef.current?.();
    if (draftsDirty || structuredEditSession.getSnapshot().storageError) setDialog({ scope, pending: false, error: "" });
    else onNavigate(returnPath);
  }, [draftsDirty, onNavigate, returnPath, scope, structuredEditSession]);

  async function confirmLeave(action: "keep" | "discard") {
    if (!current || active.current !== scope || leaving.current) return;
    if (action === "keep") sourceFlushRef.current?.();
    leaving.current = true;
    setDialog({ scope, pending: true, error: "" });
    try {
      if (action === "keep") {
        const saved = await sourceEditSession.flush();
        if (active.current !== scope) return;
        if (!saved) throw new Error("无法保存本地恢复草稿，请重试或先下载草稿。");
        if (structuredEditSession.getSnapshot().storageError) {
          throw new Error("参数恢复草稿保存失败，请留在本页重试或复制草稿。");
        }
      } else {
        const openFiles = Object.values(sourceEditSession.getSnapshot().files);
        const results = await Promise.all(openFiles.map(file => sourceEditSession.discard(file.scope)));
        if (active.current !== scope) return;
        if (results.some(ok => !ok)) throw new Error("无法清除本地恢复副本，请重试或先下载草稿。");
        editorCache.clear();
        structuredEditSession.discard();
        setSourceBufferDirty(false);
        const error = structuredEditSession.getSnapshot().storageError;
        if (error) throw new Error(error);
      }
      setDialog(null);
      onNavigate(returnPath);
    } catch (cause) {
      if (active.current !== scope) return;
      leaving.current = false;
      const error = presentError(cause, action === "keep" ? "保留草稿失败，请重试。" : "放弃本地修改失败，请重试。");
      setDialog({ scope, pending: false, error });
    }
  }

  return {
    sourceEditSession, sourceFiles, editorCache, sourceFlushRef, setSourceBufferDirty, draftsDirty,
    handleLeaveWorkbench,
    leaveDialogProps: {
      leaveOpen: Boolean(current), leaveError: current?.error ?? "", leavePending: current?.pending ?? false,
      onCancelLeave: () => setDialog(null),
      onConfirmLeave: () => confirmLeave("discard"),
      onKeepDraftsAndLeave: () => confirmLeave("keep")
    }
  };
}
