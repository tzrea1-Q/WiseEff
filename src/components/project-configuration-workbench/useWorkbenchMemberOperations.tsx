import { useEffect, useState, type ComponentProps } from "react";
import type { SharedSwitchConflict } from "@wiseeff/dto-schemas";
import type { DtsConfigSetMemberFile } from "@/application/ports/DtsStructuredRepository";
import { useScopeChanged } from "@/hooks/useScopeKey";
import { SharedMemberPendingOperations } from "./SharedMemberPendingOperations";
import type { WorkbenchMemberAdditionDialog } from "./WorkbenchMemberAdditionDialog";
import { useWorkbenchMemberIntents, type MemberScope } from "./useWorkbenchMemberIntents";

type Dialog = ComponentProps<typeof WorkbenchMemberAdditionDialog>;
type SwitchTask = {
  scope: string;
  operation?: "remove";
  reference: NonNullable<Dialog["switchReference"]>;
  draft: NonNullable<Dialog["switchDraft"]>;
};
type Operation =
  | { kind: "add" }
  | { kind: "convert"; source: NonNullable<Dialog["conversionSource"]> }
  | { kind: "reference"; task: SwitchTask; state: "restored" | "paused" | "open" };

function restore(scope: string): Operation | null {
  try {
    const task = JSON.parse(sessionStorage.getItem(scope) ?? "null") as SwitchTask | null;
    if (task?.scope === scope && (task.operation === undefined || task.operation === "remove") &&
        typeof task.reference?.resourceId === "string" && typeof task.reference.versionId === "string" &&
        typeof task.reference.version === "number" && typeof task.draft?.versionId === "string" &&
        typeof task.draft.reason === "string") return { kind: "reference", task, state: "restored" };
  } catch { /* A stored draft is optional and never supplies a preview proof. */ }
  return null;
}

function recoveryPath(location: SharedSwitchConflict, projectId: string, organizationId: string, configSet: string, returnTo: string | null) {
  const shared = location.resourceId && location.versionId;
  const params = new URLSearchParams({ organizationId, configSet, tab: "source", sourceMode: "working", sharedSwitch: shared ? "resume" : "paused" });
  if (returnTo) params.set("returnTo", returnTo);
  if (location.fileId && !location.resourceId) params.set("file", location.fileId);
  if (location.node) params.set("node", location.node);
  if (location.property) params.set("property", location.property);
  if (location.line) params.set("line", String(location.line));
  const projectContext = `/parameter-admin/projects/${encodeURIComponent(projectId)}/configuration?${params}`;
  if (!location.resourceId || !location.versionId) return projectContext;
  const source = new URLSearchParams({ organization: organizationId, resource: location.resourceId,
    version: location.versionId, tab: location.identity ? "recognition" : "source", projectContext });
  if (location.memberId) source.set("member", location.memberId);
  if (location.line) source.set("line", String(location.line));
  return `/parameter-admin/sources?${source}`;
}

export function useWorkbenchMemberOperations(scope: MemberScope, {
  targetMode, sourceRevisionId, resumeSwitch, returnTo, onLocate, onError, refreshMembers, refreshSources
}: {
  targetMode: NonNullable<Dialog["initialTargetMode"]>;
  sourceRevisionId: string | null;
  resumeSwitch: boolean;
  returnTo: string | null;
  onLocate: (path: string, line?: number) => void;
  onError: (message: string) => void;
  refreshMembers: () => void;
  refreshSources: () => void;
}) {
  const { currentUserId, organizationId, projectId, configSetId, apiMode, canAdmin } = scope;
  const { session, register, callbacks, pending, refreshPending } = useWorkbenchMemberIntents(scope);
  const key = `wiseeff.shared-switch:${currentUserId}:${organizationId}:${projectId}:${configSetId}`;
  const [operation, setOperation] = useState(() => restore(key));
  const task = operation?.kind === "reference" ? operation.task : null;
  const paused = operation?.kind === "reference" && operation.state !== "open";
  const restored = operation?.kind === "reference" && operation.state === "restored";
  const eligible = apiMode && canAdmin && !!configSetId && targetMode === "standalone";
  const remove = task?.operation === "remove";
  const open = operation && !paused && (operation.kind === "add" || eligible) && apiMode && canAdmin;
  if (useScopeChanged(session)) setOperation(restore(key));
  else if (resumeSwitch && eligible && restored && task) setOperation({ kind: "reference", task, state: "open" });

  useEffect(() => {
    if (!task || paused || task.scope !== key || !eligible) return;
    try { sessionStorage.setItem(key, JSON.stringify(task)); }
    catch { /* The open dialog remains usable without storage. */ }
  }, [task, paused, key, eligible]);

  function replace(next: Operation | null) {
    setOperation(next);
    try { sessionStorage.removeItem(key); }
    catch { /* Cancellation remains available without storage. */ }
  }

  function startReference(member: DtsConfigSetMemberFile, operation?: "remove") {
    if (!member.sharedReference || !eligible) return;
    setOperation({ kind: "reference", state: "open", task: {
      scope: key, operation, reference: member.sharedReference, draft: { versionId: "", reason: "" }
    } });
  }

  function updateDraft(draft: SwitchTask["draft"]) {
    if (!task || paused || (task.draft.versionId === draft.versionId && task.draft.reason === draft.reason)) return;
    setOperation({ kind: "reference", state: "open", task: { ...task, draft } });
  }

  function recover(location: SharedSwitchConflict, draft: SwitchTask["draft"]) {
    if (!configSetId || !task || !callbacks.canContinueOperation()) return;
    const saved = { ...task, draft };
    try { sessionStorage.setItem(key, JSON.stringify(saved)); }
    catch { onError("无法保存引用变更任务，请检查浏览器存储后重试。"); return; }
    setOperation({ kind: "reference", task: saved, state: "paused" });
    onLocate(recoveryPath(location, projectId, organizationId ?? "", configSetId, returnTo), location.line);
  }

  return {
    pending: pending && <SharedMemberPendingOperations {...pending} onResolved={refreshMembers} />,
    recovery: eligible && task && paused ? {
      remove, resume: () => setOperation({ kind: "reference", task, state: "open" }), cancel: () => replace(null)
    } : null,
    actions: apiMode ? {
      onCanonicalAdd: () => replace({ kind: "add" }),
      onSwitchSharedVersion: eligible ? (member: DtsConfigSetMemberFile) => startReference(member) : undefined,
      onRemoveSharedReference: eligible ? (member: DtsConfigSetMemberFile) => startReference(member, "remove") : undefined,
      onConvertShared: eligible && sourceRevisionId ? (member: DtsConfigSetMemberFile) => {
        if (member.currentVersionId) replace({ kind: "convert", source: { configRevisionId: sourceRevisionId,
          fileId: member.fileId, fileVersionId: member.currentVersionId, sourceName: member.fileName } });
      } : undefined
    } : {},
    finish: () => replace(null),
    dialogKey: session,
    dialog: open ? {
      ...callbacks,
      initialTargetMode: targetMode,
      onOperationStart: (_operation, registrationId, targetId) => register(registrationId, targetId),
      switchReference: remove ? undefined : task?.reference,
      removeReference: remove ? task?.reference : undefined,
      conversionSource: operation.kind === "convert" ? operation.source : undefined,
      preserveUncertain: !!task,
      switchDraft: task?.draft,
      onSwitchDraftChange: updateDraft,
      onRecoverSwitch: recover,
      onUncertainDismiss: () => {
        replace(null);
        refreshPending();
        refreshSources();
        onError("应用结果尚未确认，请核对项目配置后再操作。");
      },
      onDismiss: () => {
        if (remove) refreshMembers();
        replace(null);
      }
    } satisfies Partial<Dialog> : null
  };
}
