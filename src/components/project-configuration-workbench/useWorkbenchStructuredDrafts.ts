import { useCallback, useEffect, useMemo } from "react";
import type { DtsConfigSetMemberFile, DtsStructuralNode } from "@/application/ports/DtsStructuredRepository";
import type { StructuredEditSubmitInput } from "@/application/project-configuration/structuredEditSession";
import { sessionDraftKey } from "@/application/project-configuration/sessionDrafts";
import type { SessionDraftScope } from "@/application/project-configuration/sessionDraftStorage";
import type { UseStructuredEditSessionResult } from "@/application/project-configuration/useStructuredEditSession";
import type { UseWorkbenchWorkspaceLoadSessionResult } from "@/application/project-configuration/useWorkbenchWorkspaceLoadSession";
import { isCriticalDtsNodePath } from "@/components/parameters/dtsCriticalPath";
import type { StructuredValueChange } from "@/components/parameters/StructuredValueEditor";
import { validateDtsValue } from "@/domain/dts/dtsValueClient";
import { validateDtsValueAgainstSchema } from "@/domain/dts/dtsValueSchema";
import { useWorkbenchPropertyDefinition } from "./WorkbenchPropertyDefinition";

type DraftTarget = {
  projectId: string;
  revisionId: string | null;
  member: Pick<DtsConfigSetMemberFile, "fileId" | "fileName" | "currentVersionId"> | null;
  editable: boolean;
  canEditCritical: boolean;
  topologyRepository?: StructuredEditSubmitInput["catalogRepository"];
  catalogRepository?: Parameters<typeof useWorkbenchPropertyDefinition>[0]["catalogRepository"];
};

type DraftContext = {
  edits: UseStructuredEditSessionResult;
  target: DraftTarget;
};

// The current inspector node may differ from the selected drafts, including
// after restoring a session with fewer permissions or paging through the list.
function hasCriticalSelection({ rows, selectedKeys }: Pick<UseStructuredEditSessionResult, "rows" | "selectedKeys">) {
  return rows.some(row => selectedKeys.has(row.key) && isCriticalDtsNodePath(row.nodePath));
}

// File-level recovery, markers and save actions share one edit session. Selecting
// another property must not hydrate the file again or change the draft subset.
export function useWorkbenchStructuredDrafts({
  edits, target, userId, organizationId, configSetId, workspace, dtsRepository
}: DraftContext & {
  userId: string;
  organizationId: string | null;
  configSetId?: string;
  workspace: Pick<UseWorkbenchWorkspaceLoadSessionResult, "structureNodes" | "session">;
  dtsRepository: StructuredEditSubmitInput["dtsRepository"];
}) {
  const { session, rows, submitting } = edits;
  const { projectId, member, editable, canEditCritical, revisionId, topologyRepository, catalogRepository } = target;
  const { session: loader, structureNodes } = workspace;
  const fileId = member?.fileId;
  const baseVersionId = member?.currentVersionId;
  const scope = useMemo<SessionDraftScope | null>(() => {
    if (!userId || !organizationId || !configSetId || !fileId || !baseVersionId) return null;
    return { userId, organizationId, projectId, configSetId, fileId, baseVersionId };
  }, [userId, organizationId, projectId, configSetId, fileId, baseVersionId]);

  useEffect(() => {
    if (fileId) session.setStructure(structureNodes, fileId);
    else session.setStructure([], "");
  }, [fileId, structureNodes, session]);

  useEffect(() => {
    void session.hydrate(scope);
  }, [session, scope]);

  const markers = useMemo(() => rows.flatMap(row => row.startLine == null
    ? [] : [{ propertyIdentity: row.identity, startLine: row.startLine }]), [rows]);

  const submit = useCallback(async () => {
    if (!member || !editable || submitting) return;
    if (!canEditCritical && hasCriticalSelection(session.getSnapshot())) return;
    try {
      await session.submit({
        projectId, fileId: member.fileId, fileName: member.fileName, dtsRepository,
        catalogRepository: topologyRepository, definitionRepository: catalogRepository, revisionId, configSetId
      });
      loader.retryMembers();
      loader.retryStructure();
      loader.retrySource();
      loader.retryFiles();
    } catch {
      // The task dock presents the session's submitError.
    }
  }, [member, editable, canEditCritical, submitting, session, projectId, dtsRepository, topologyRepository,
    catalogRepository, revisionId, configSetId, loader]);

  return {
    scope, markers,
    taskProps: {
      sessionDraftRows: rows,
      storageError: edits.storageError,
      draftRecoveryStatus: edits.recoveryStatus,
      getDraftCopyText: session.copyText,
      onDiscardDraft: (key: string) => session.discard(key),
      onDiscardAllDrafts: () => session.discard(),
      selectedDraftKeys: edits.selectedKeys,
      criticalSelectionLocked: !canEditCritical && hasCriticalSelection(edits),
      onToggleDraftKey(key: string) {
        const next = new Set(session.getSnapshot().selectedKeys);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        session.selectSubset(next);
      },
      submitReason: edits.reason,
      onSubmitReasonChange: session.setReason,
      onSubmitSelected: submit,
      submittingEdits: submitting,
      validateStatus: edits.validateStatus,
      submitStatus: edits.submitStatus,
      stagedDrafts: edits.stagedDrafts,
      submitError: edits.submitError
    }
  };
}

export function useWorkbenchPropertyEditor({
  edits, target, node, propertyName
}: DraftContext & { node: DtsStructuralNode | null; propertyName: string | null }) {
  const { projectId, member, editable, canEditCritical, revisionId, topologyRepository, catalogRepository } = target;
  const { session, drafts, isStaleBase } = edits;
  const property = useMemo(() => node && propertyName
    ? node.properties.find(item => item.name === propertyName) ?? null : null, [node, propertyName]);
  const criticalLocked = Boolean(node && !canEditCritical && isCriticalDtsNodePath(node.nodePath));
  const editorLocked = !editable || criticalLocked || isStaleBase;
  const identity = useMemo(() => member && node && property
    ? { fileId: member.fileId, nodePath: node.nodePath, propertyName: property.name } : null, [member, node, property]);
  const key = identity && sessionDraftKey(identity);
  const draft = key ? drafts[key] : undefined;
  const definition = useWorkbenchPropertyDefinition({
    projectId, revisionId, fileId: member?.fileId ?? null, nodePath: node?.nodePath ?? null,
    propertyName: property?.name ?? null, topologyRepository, catalogRepository
  });
  const shape = definition.detail?.valueShape;
  const schema = shape && typeof shape === "object" && "schema" in shape ? shape.schema : undefined;

  useEffect(() => {
    // A late definition may update validation, never a replacement draft or an incomplete editor buffer.
    if (definition.status !== "ready" || !identity || !key || !draft || draft.editorState || draft.present === false) return;
    const syntax = validateDtsValue(draft.rawText, identity.propertyName);
    const error = syntax.error ?? validateDtsValueAgainstSchema(identity.propertyName, draft.rawText, schema);
    session.updateValidation(key, draft, syntax.valid && !error, error);
  }, [definition.status, identity, key, draft, schema, session]);

  const onStructuredValueChange = useCallback((next: StructuredValueChange) => {
    if (identity && !editorLocked) session.change(identity, next);
  }, [identity, editorLocked, session]);

  return {
    definition,
    inspectorProps: {
      selectedStructureNode: node, selectedStructureProperty: property,
      activePropertyDraft: draft, propertyValueSchema: schema, draftStorageError: edits.storageError,
      editorLocked, criticalLocked, staleDraftLocked: isStaleBase, onStructuredValueChange,
      onDiscardPropertyDraft: () => { if (key) session.discard(key); }
    }
  };
}
