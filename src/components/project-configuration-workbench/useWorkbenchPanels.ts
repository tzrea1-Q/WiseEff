import { useCallback, useMemo, useState } from "react";
import type { WorkbenchActivitySession } from "@/application/project-configuration/workbenchActivitySession";
import { formatWorkbenchPath } from "@/application/project-configuration/workbenchPath";
import { canvasModeQueryValue, parseCanvasMode, resolveInspectorLevel, type InspectorLevel } from "./workbenchInspectorModel";

const sourceInspectors = ["file", "versions", "candidates"];

// Preserve explicit tabs, older conflict links and pinned source deep links
// before applying the effective-configuration default.
export function parseWorkbenchRoute(search: string, defaultEffective: boolean) {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const requestedTab = params.get("tab");
  const inspector = params.get("inspector");
  const requestedFile = params.get("file");
  const sourceMode = params.get("sourceMode");
  const conflictDock = params.get("tasks") === "conflicts" || params.get("dock") === "conflicts";
  const contentTab = requestedTab === "conflicts" ? "conflicts"
    : requestedTab === "effective" ? "effective"
    : requestedTab === "source" || requestedTab === "structure" ? "source"
    : conflictDock ? "conflicts"
    : defaultEffective && !requestedFile && !sourceMode && !sourceInspectors.includes(inspector ?? "") ? "effective" : "source";
  const effectiveRevision = params.get("revision") ?? "current";
  const requestedLine = params.get("line");
  if (contentTab !== "source") params.set("tab", "source");
  return {
    contentTab, requestedTab, conflictDock, inspector, requestedFile, effectiveRevision,
    canvasSearch: params.toString(), canvasMode: parseCanvasMode(sourceMode),
    currentEffective: ["current", "latest", "head"].includes(effectiveRevision),
    requestedTreeScope: params.get("treeScope"), requestedEffectiveNode: params.get("node"),
    requestedProperty: params.get("property"), candidateId: params.get("candidate"),
    historyVersionId: params.get("version"), requestedOrganization: params.get("organizationId"),
    resumeSwitch: params.get("sharedSwitch") === "resume", hasLine: Boolean(requestedLine),
    focusLine: requestedLine && /^[1-9]\d*$/.test(requestedLine) ? Number(requestedLine) : null
  } as const;
}

type PanelOptions = {
  projectId: string;
  search: string;
  defaultEffective: boolean;
  selectedConfigSetId?: string;
  selectedMemberFileId: string | null;
  selectedNodePath: string | null;
  selectedPropertyName: string | null;
  onNavigate: (path: string) => void;
  setTasksOpen: (open: boolean) => void;
  activitySession: Pick<WorkbenchActivitySession, "setMissingNotice">;
};

export function useWorkbenchPanels({
  projectId, search, defaultEffective, selectedConfigSetId, selectedMemberFileId, selectedNodePath,
  selectedPropertyName, onNavigate, setTasksOpen, activitySession
}: PanelOptions) {
  const route = useMemo(() => parseWorkbenchRoute(search, defaultEffective), [search, defaultEffective]);
  const { canvasMode, canvasSearch, inspector, conflictDock, requestedFile, historyVersionId, candidateId } = route;
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorLevelOverride, setInspectorLevelOverride] = useState<InspectorLevel | null>(null);
  const derivedInspectorLevel = resolveInspectorLevel({
    fileSelected: selectedMemberFileId !== null,
    nodePath: selectedNodePath,
    propertyName: selectedPropertyName
  });
  const requestedInspectorLevel: InspectorLevel = canvasMode === "candidate" && (!inspectorLevelOverride || inspectorLevelOverride === "file")
    ? "candidates" : inspectorLevelOverride ?? derivedInspectorLevel;
  const inspectorLevel = requestedInspectorLevel === "file" ? "versions" : requestedInspectorLevel;
  const openInspector = useCallback((level: InspectorLevel, fileId?: string) => {
    setInspectorLevelOverride(level);
    setInspectorOpen(true);
    if (selectedConfigSetId === undefined) return;
    const switchingFile = fileId && fileId !== selectedMemberFileId;
    const targetPath = formatWorkbenchPath(projectId, sourceInspectors.includes(level) ? canvasSearch : search, { configSet: selectedConfigSetId, inspector: level,
      ...(switchingFile ? { file: fileId, node: null, property: null, sourceMode: null, version: null, candidate: null } : {}) });
    if (targetPath !== `/parameter-admin/projects/${encodeURIComponent(projectId)}/configuration?${search.replace(/^\?/, "")}`) onNavigate(targetPath);
  }, [onNavigate, projectId, search, canvasSearch, selectedConfigSetId, selectedMemberFileId]);
  const closeInspector = () => {
    setInspectorOpen(false);
    if (selectedConfigSetId !== undefined && inspector) onNavigate(formatWorkbenchPath(projectId, search, {
      configSet: selectedConfigSetId, inspector: null
    }));
  };

  // Apply URL changes before children render. Re-applying on selection changes
  // also covers the default member becoming available after hydration.
  const selectionKey = JSON.stringify([selectedMemberFileId, selectedNodePath, selectedPropertyName]);
  const [panelRoute, setPanelRoute] = useState<{ search: string; selectionKey: string }>();
  if (panelRoute?.search !== search || panelRoute.selectionKey !== selectionKey) {
    setPanelRoute({ search, selectionKey });
    if (inspector === "selection") {
      setInspectorLevelOverride(null);
      setInspectorOpen(true);
    } else if (["activity", "file", "config-set", "release", "versions", "candidates"].includes(inspector ?? "")) {
      setInspectorLevelOverride(inspector as InspectorLevel);
      setInspectorOpen(true);
    } else if (panelRoute?.selectionKey !== selectionKey) {
      setInspectorLevelOverride(null);
    }
    if (panelRoute?.search !== search && conflictDock) setTasksOpen(true);
  }

  const selectContentTab = (tab: string) => {
    const params = new URLSearchParams(search);
    params.set("tab", tab);
    if (tab === "effective") {
      setInspectorOpen(false); params.delete("inspector");
      if (params.has("effectiveNode")) { params.set("node", params.get("effectiveNode")!); params.delete("effectiveNode"); }
      if (!params.has("treeScope")) params.set("treeScope", "managed");
    }
    onNavigate(`/parameter-admin/projects/${encodeURIComponent(projectId)}/configuration?${params.toString()}`);
  };

  const openActivityInspector = useCallback(() => {
    if (selectedConfigSetId === undefined) return;
    activitySession.setMissingNotice("");
    setInspectorLevelOverride("activity");
    setInspectorOpen(true);
    onNavigate(
      formatWorkbenchPath(projectId, search, {
        configSet: selectedConfigSetId,
        file: selectedMemberFileId ?? requestedFile,
        node: selectedNodePath,
        property: selectedPropertyName,
        sourceMode: canvasModeQueryValue(canvasMode),
        version: historyVersionId,
        candidate: candidateId,
        inspector: "activity"
      })
    );
  }, [
    activitySession,
    canvasMode,
    candidateId,
    historyVersionId,
    onNavigate,
    projectId,
    search,
    selectedConfigSetId,
    requestedFile,
    selectedMemberFileId,
    selectedNodePath,
    selectedPropertyName
  ]);

  return {
    route, selectionKey, inspectorOpen, setInspectorOpen, inspectorLevel, setInspectorLevelOverride,
    openInspector, closeInspector, openActivityInspector, selectContentTab
  };
}
