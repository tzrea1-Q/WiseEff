import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";

import type { DtsSearchHit, DtsStructuredRepository } from "@/application/ports/DtsStructuredRepository";
import type { ParameterFileRepository } from "@/application/ports/ParameterFileRepository";
import type { UseWorkbenchNavigationSessionResult } from "@/application/project-configuration/useWorkbenchNavigationSession";
import type { UseWorkbenchWorkspaceLoadSessionResult } from "@/application/project-configuration/useWorkbenchWorkspaceLoadSession";
import { queryValue } from "@/application/project-configuration/workbenchPath";
import type { useWorkbenchSelection } from "./useWorkbenchSelection";
import type { WorkbenchCanvasMode } from "./workbenchInspectorModel";
import { indexWorkbenchStructure, locatorToFocusSpan } from "./workbenchShellHelpers";

type SourceNavigationOptions = {
  projectId: string;
  search: string;
  apiMode: boolean;
  onNavigate: (path: string) => void;
  navigation: UseWorkbenchNavigationSessionResult;
  workspace: UseWorkbenchWorkspaceLoadSessionResult;
  selection: ReturnType<typeof useWorkbenchSelection>;
  fileRepository: ParameterFileRepository;
  dtsRepository: DtsStructuredRepository;
  contentTab: "source" | "effective" | "conflicts";
  canvasMode: WorkbenchCanvasMode;
  historyVersionId: string | null;
  openSelectionInspector: () => void;
  setLastVisibleLine: (line: number) => void;
};

export function useWorkbenchSourceNavigation({
  projectId, search, apiMode, onNavigate, navigation, workspace, selection, fileRepository,
  dtsRepository, contentTab, canvasMode, historyVersionId, openSelectionInspector, setLastVisibleLine
}: SourceNavigationOptions) {
  const { session: navigationSession, sourceFocusTarget, suppressScrollSync } = navigation;
  const {
    session: workspaceLoadSession, configSetsLoading, filesLoading, projectFiles,
    sourceRetry, structureRetry, structureNodes, structureLoading, structureError
  } = workspace;
  const {
    selectedConfigSet, selectedMembers, selectedMember, membersListLoading,
    selectedMemberFileId, selectedMemberVersionId
  } = selection;
  const sourceTabActive = contentTab !== "effective";
  const scrollSyncTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const path = navigationSession.applyConfigSetUrl({
      projectId,
      search,
      configSetsLoading,
      selectedConfigSet
    });
    if (path) onNavigate(path);
  }, [configSetsLoading, navigationSession, onNavigate, projectId, search, selectedConfigSet]);

  useEffect(() => {
    const path = navigationSession.applyFileUrl({
      projectId,
      search,
      membersLoading: membersListLoading,
      filesLoading,
      selectedConfigSet,
      selectedMemberFileId,
      selectedMembers,
      projectFiles
    });
    if (path) onNavigate(contentTab === "effective" && !queryValue(search, "tab") ? `${path}&tab=effective` : path);
  }, [
    contentTab,
    filesLoading,
    membersListLoading,
    navigationSession,
    onNavigate,
    projectId,
    projectFiles,
    search,
    selectedConfigSet,
    selectedMemberFileId,
    selectedMembers
  ]);

  useEffect(() => {
    void workspaceLoadSession.loadSource(
      projectId,
      sourceTabActive ? selectedMemberFileId : null,
      selectedMemberVersionId,
      fileRepository
    );
  }, [
    sourceTabActive,
    fileRepository,
    projectId,
    selectedMemberFileId,
    selectedMemberVersionId,
    sourceRetry,
    workspaceLoadSession
  ]);

  useEffect(() => {
    void workspaceLoadSession.loadStructure(
      projectId,
      sourceTabActive ? selectedMemberFileId : null,
      canvasMode === "history" && historyVersionId ? historyVersionId : selectedMemberVersionId,
      dtsRepository,
      apiMode ? { navigationScope: "organization" } : undefined
    );
  }, [
    sourceTabActive,
    apiMode,
    canvasMode,
    dtsRepository,
    projectId,
    historyVersionId,
    selectedMemberFileId,
    selectedMemberVersionId,
    structureRetry,
    workspaceLoadSession
  ]);

  useEffect(() => {
    navigationSession.applyNodePropertyFromUrl({
      search,
      structureNodes,
      structureLoading,
      structureError
    });
  }, [navigationSession, search, structureError, structureLoading, structureNodes]);

  const structureIndex = useMemo(() => indexWorkbenchStructure(structureNodes), [structureNodes]);

  const focusSpan = useMemo(() => {
    if (!sourceFocusTarget) return null;
    const node = structureIndex.byPath(sourceFocusTarget.nodePath);
    if (!node) return null;
    if (sourceFocusTarget.propertyName) {
      const property = node.properties.find((item) => item.name === sourceFocusTarget.propertyName);
      return locatorToFocusSpan(property?.source ?? node.source);
    }
    return locatorToFocusSpan(node.source);
  }, [sourceFocusTarget, structureIndex]);

  const prepareSelection = useCallback((showSource: boolean) => {
    openSelectionInspector();
    const params = new URLSearchParams(search);
    params.set("inspector", "selection");
    params.delete("candidate");
    if (showSource) params.set("tab", "source");
    return params.toString();
  }, [openSelectionInspector, search]);

  const selectStructureTarget = useCallback(
    (fileId: string, nodePath: string | null, propertyName: string | null = null, showSource = false) => {
      if (!selectedConfigSet) return;
      const targetPath = navigationSession.selectStructureTarget(projectId, prepareSelection(showSource), {
        configSetId: selectedConfigSet.id,
        fileId,
        nodePath,
        propertyName,
        sourceMode: null,
        versionId: null
      });
      if (targetPath !== `/parameter-admin/projects/${encodeURIComponent(projectId)}/configuration?${search.replace(/^\?/, "")}`) onNavigate(targetPath);
    },
    [navigationSession, onNavigate, projectId, prepareSelection, search, selectedConfigSet]
  );

  const runUnifiedSearch = useCallback(async () => {
    await navigationSession.runSearch(projectId, dtsRepository, apiMode ? { navigationScope: "organization" } : undefined);
  }, [apiMode, dtsRepository, navigationSession, projectId]);

  const handleSearchHit = useCallback(
    (hit: DtsSearchHit) => {
      if (!selectedConfigSet) return;
      onNavigate(
        navigationSession.selectSearchHit(projectId, prepareSelection(true), {
          configSetId: selectedConfigSet.id,
          hit,
          sourceMode: null,
          versionId: null
        })
      );
    },
    [navigationSession, onNavigate, projectId, prepareSelection, selectedConfigSet]
  );

  useLayoutEffect(() => () => {
    if (scrollSyncTimerRef.current != null) window.clearTimeout(scrollSyncTimerRef.current);
    scrollSyncTimerRef.current = null;
  }, [canvasMode, selectedMemberFileId, selectedMemberVersionId, structureIndex, contentTab]);

  const handleVisibleLineChange = useCallback(
    (line: number) => {
      setLastVisibleLine(line);
      if (suppressScrollSync || !selectedMember || canvasMode !== "working") return;
      if (scrollSyncTimerRef.current != null) {
        window.clearTimeout(scrollSyncTimerRef.current);
      }
      scrollSyncTimerRef.current = window.setTimeout(() => {
        // Keep the editing target stable when focusing or scrolling its source.
        if (navigationSession.suppressScrollSync || navigationSession.selectedPropertyName) return;
        const nearest = structureIndex.nearestNodeForLine(line);
        if (!nearest || nearest.nodePath === navigationSession.selectedNodePath) return;
        navigationSession.setStructureSelection(nearest.nodePath, null, false);
      }, 80);
    },
    [canvasMode, navigationSession, selectedMember, setLastVisibleLine, structureIndex, suppressScrollSync]
  );

  return { structureIndex, focusSpan, selectStructureTarget, runUnifiedSearch, handleSearchHit, handleVisibleLineChange };
}
