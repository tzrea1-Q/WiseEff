import { useCallback, useEffect, useMemo } from "react";

import type { DtsStructuredRepository } from "@/application/ports/DtsStructuredRepository";
import type { ConfigRevisionGateRepository } from "@/application/project-configuration/configRevisionGateSession";
import type { UseConfigRevisionGateSessionResult } from "@/application/project-configuration/useConfigRevisionGateSession";
import type { UseWorkbenchWorkspaceLoadSessionResult } from "@/application/project-configuration/useWorkbenchWorkspaceLoadSession";
import type { WorkbenchNavigationSession } from "@/application/project-configuration/workbenchNavigationSession";
import { queryValue } from "@/application/project-configuration/workbenchPath";
import type { ConfigRevisionSummary } from "@/domain/parameter-topology/types";

type SelectionOptions = {
  projectId: string;
  search: string;
  workspace: UseWorkbenchWorkspaceLoadSessionResult;
  navigationSession: WorkbenchNavigationSession;
  revisionGate: UseConfigRevisionGateSessionResult;
  topologyRepository?: ConfigRevisionGateRepository;
  dtsRepository: DtsStructuredRepository;
};

// The newest completed revision can be useful for inspection even if editing
// still requires an older revision. Preserve list order for equal numbers.
export function resolveWorkbenchRevisions(revisions: readonly ConfigRevisionSummary[], configSetId?: string) {
  let hasListedRevisions = false;
  let latestRevision: ConfigRevisionSummary | undefined;
  let editableRevision: ConfigRevisionSummary | undefined;
  for (const revision of revisions) {
    if (revision.configSetId !== configSetId) continue;
    hasListedRevisions = true;
    if (revision.status === "resolving") continue;
    if (!latestRevision || revision.revisionNumber > latestRevision.revisionNumber) {
      latestRevision = revision;
    }
    if (["resolved", "validated", "compiled", "pending_approval"].includes(revision.status) &&
        (!editableRevision || revision.revisionNumber > editableRevision.revisionNumber)) {
      editableRevision = revision;
    }
  }
  return { hasListedRevisions, latestRevision, editableRevision };
}

export function useWorkbenchSelection({
  projectId, search, workspace, navigationSession, revisionGate, topologyRepository, dtsRepository
}: SelectionOptions) {
  const {
    session: workspaceLoadSession, configSets, projectFiles, members,
    membersLoading, membersBoundConfigSetId, membersRetry, membersError
  } = workspace;
  const selectedConfigSet = useMemo(
    () => navigationSession.resolveSelectedConfigSet({ search, configSets }),
    [configSets, navigationSession, search]
  );
  const selectedConfigSetId = selectedConfigSet?.id;
  const { hasListedRevisions, latestRevision, editableRevision } = useMemo(
    () => resolveWorkbenchRevisions(revisionGate.revisions, selectedConfigSetId),
    [revisionGate.revisions, selectedConfigSetId]
  );
  const platformVersionId = latestRevision?.platformVersionId;
  const platformRoot = platformVersionId ? latestRevision?.entryFile : undefined;
  const revisionsLoading = Boolean(topologyRepository && selectedConfigSet && revisionGate.configSetId !== selectedConfigSet.id) || revisionGate.loading;
  const hasNoListedRevisions = Boolean(topologyRepository && !revisionsLoading && !revisionGate.error && !hasListedRevisions);
  const sourceRevisionId = revisionsLoading || revisionGate.error ? null : editableRevision?.id ?? null;
  const revisionNotice = revisionsLoading ? "正在加载配置修订…"
    : revisionGate.error ? `仅预览：${revisionGate.error}`
    : hasNoListedRevisions ? "尚无已完成的配置修订。"
    : "仅预览：没有可用于编辑的配置修订。";

  useEffect(() => {
    void workspaceLoadSession.loadMembers(projectId, selectedConfigSetId ?? null, dtsRepository);
  }, [dtsRepository, membersRetry, projectId, selectedConfigSetId, workspaceLoadSession]);

  const loadRevisions = useCallback(() => {
    if (!topologyRepository) return;
    void revisionGate.session.load(projectId, selectedConfigSetId ?? null, topologyRepository);
  }, [projectId, revisionGate.session, selectedConfigSetId, topologyRepository]);
  useEffect(loadRevisions, [loadRevisions]);

  const selectedMembers = useMemo(() => {
    if (!selectedConfigSet) return [];
    const filesById = new Map(projectFiles.map((file) => [file.id, file]));

    return members
      .filter((item) => item.configSetId === selectedConfigSet.id)
      .map((item) => {
        const file = filesById.get(item.fileId);
        return {
          ...item,
          ...(platformVersionId && item.role === "base" && (item.fileName === platformRoot || file?.fileName === platformRoot) ? {platformVersionId} : {}),
          fileName: file?.fileName ?? item.fileName,
          format: file?.format ?? item.format,
          currentVersionId: item.currentVersionId ?? file?.currentVersionId,
          currentVersionNumber: item.currentVersionNumber ?? file?.currentVersionNumber
        };
      });
  }, [members, projectFiles, selectedConfigSet, platformVersionId, platformRoot]);

  const membersListLoading =
    membersLoading ||
    (selectedConfigSet != null && membersBoundConfigSetId !== selectedConfigSet.id);

  const sourceWorkflowMemberVersionKey = useMemo(() => JSON.stringify(
    selectedMembers.map(member => [member.fileId, member.currentVersionId])
  ), [selectedMembers]);

  const productOverlayName = platformVersionId ? latestRevision?.overlayOrder?.[0] : undefined;
  const selectedMember = useMemo(
    () => revisionsLoading && !queryValue(search, "file") ? null :
      navigationSession.resolveSelectedMember(
        {
          productOverlayName, search,
          projectId,
          configSets,
          selectedMembers,
          projectFiles,
          membersLoading: membersListLoading,
          membersError
        },
        selectedConfigSet
      ),
    [
      revisionsLoading, productOverlayName, configSets,
      membersError,
      membersListLoading,
      navigationSession,
      projectId,
      projectFiles,
      search,
      selectedConfigSet,
      selectedMembers
    ]
  );

  const selectedMemberFileId = selectedMember?.fileId ?? null;
  const selectedMemberVersionId = selectedMember?.currentVersionId ?? null;

  return {
    selectedConfigSet, selectedConfigSetId, latestRevision, platformVersionId, productOverlayName, revisionsLoading,
    hasNoListedRevisions, sourceRevisionId, revisionNotice, loadRevisions,
    selectedMembers, membersListLoading, sourceWorkflowMemberVersionKey,
    selectedMember, selectedMemberFileId, selectedMemberVersionId
  };
}
