import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { NavigatorWorkbench } from "@/components/layout/NavigatorWorkbench";
import { SectionEmpty } from "@/components/common/SectionState";
import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { createSourceEditSession } from "@/application/project-configuration/sourceEditSession";
import type { WorkbenchDtsEditorSessions } from "@/components/project-configuration-workbench/WorkbenchDtsEditor";
import {
  Download,
  FileCode,
  Boxes
} from "lucide-react";
import { SearchField } from "@/components/common/SearchField";
import { ViewSwitch } from "@/components/ui/view-switch";
import { createSearchIndex } from "@/lib/search";
import { dtsWorkbenchRowSearchProfile } from "@/lib/search/profiles";

import { useHorizontalDragScroll } from "@/hooks/useHorizontalDragScroll";
import { presentError } from "@/infrastructure/http/presentError";
import { buildModuleTree } from "@/application/parameters/buildModuleTree";
import { buildParameterModuleFilterNodes } from "@/application/parameters/buildModuleFilterNodes";
import {
  clearUnsavedParameterWork,
  reportUnsavedParameterWork
} from "@/application/parameters/unsavedParameterWork";
import type { DtsWorkbenchTreeNode } from "@/application/parameters/buildDtsTopologyTree";
import type { ParameterFileRepository } from "@/application/ports/ParameterFileRepository";
import type {
  BindingHistoryEntry,
  CanonicalDtsDefinitionDetail,
  EffectiveTopologyEffect,
  EffectiveTopologyNode,
  ParameterSpecDetail,
  RevisionDtsSource,
  SourceTopologyNode
} from "@/domain/parameter-topology/types";
import type { ParameterModuleRegistry } from "@/domain/parameter-topology/moduleRegistry";
import {
  canonicalizeTreeFilterSelection,
  collectTreeFilterSelectedDescendantIds
} from "@/domain/tree-filter/treeFilter";
import { formatDtsRawValueForUi } from "@/domain/parameter-topology/formatDtsRawValueForUi";
import type { DtsParameterWorkbenchRow } from "@/domain/parameter-topology/workbenchTypes";

import type { BindingEditValidation } from "./BindingDetailPanel";
import {
  DtsBindingDetailDialog,
  type BindingCompareEntry,
  type DtsParameterEdit
} from "./DtsBindingDetailDialog";
import type { PendingBindingDraft } from "./draftTrayTypes";
import { DtsParameterWorkbenchTable, type RemoteParameterPage } from "./DtsParameterWorkbenchTable";
import { DtsTopologyNavigator } from "./DtsTopologyNavigator";
import { useModuleNodeSelection } from "@/hooks/useModuleNodeSelection";
import { ProjectPrimaryDtsViewer } from "./ProjectPrimaryDtsViewer";

const SourceEditingPane = lazy(() => import("@/components/project-configuration-workbench/WorkbenchSourceEditingPane")
  .then(module => ({ default: module.WorkbenchSourceEditingPane })));

type WorkbenchResultsMode = "parameters" | "dtsSource";

type PrimaryDtsSource = {
  fileId?: string;
  fileVersionId?: string;
  fileName: string;
  versionNumber?: number;
  text: string;
  originalFile?: Blob;
};

export type DtsParameterWorkbenchProps = {
  sourceEditing?: {
    userId: string; primary: RevisionDtsSource; repository: ParameterFileRepository;
    hasDrafts: boolean; ready: boolean; refresh: () => void;
  };
  remotePage?: RemoteParameterPage;
  projectId?: string;
  organizationId?: string;
  projectName?: string;
  requestedBindingId?: string;
  pendingDrafts?: readonly PendingBindingDraft[];
  requestedEditBindingId?: string;
  editRequestToken?: number;
  configSetId?: string;
  revisionId?: string;
  layoutMode?: "desktop" | "tablet" | "mobile";
  /** Kept for API compatibility; browse UI is effective-only and surfaces source via provenance. */
  sourceRows?: DtsParameterWorkbenchRow[];
  effectiveRows: DtsParameterWorkbenchRow[];
  /** Kept for API compatibility; parent workspace may still pass topology nodes. */
  sourceNodes?: SourceTopologyNode[];
  effectiveNodes: EffectiveTopologyNode[];
  /** Admin module registry — used to nest the module navigator by parentId. */
  moduleRegistry?: ParameterModuleRegistry;
  draftBindingIds: ReadonlySet<string>;
  /** Optional controlled draft multi-select (for selective submit in the draft tray). */
  selectedBindingIds?: ReadonlySet<string>;
  onSelectedBindingIdsChange?: (next: Set<string>) => void;
  canEdit: boolean;
  onSelectBinding: (bindingId: string) => void;
  onEditBinding?: (bindingId: string) => void;
  onStartDtsReload?: (bindingId: string) => void;
  reloadableRevisions?: ReadonlyMap<string, string>;
  defaultReviewRepository?: ParameterFileRepository;
  onCreateDraft?: (input: {
    bindingId: string;
    rawValue: string;
    reason: string;
    action?: "set" | "delete";
  }) => Promise<BindingEditValidation>;
  /** Opens node enablement edit for the given logical node id. */
  onEditNodeEnablement?: (logicalNodeId: string) => void;
  /** Loads revision history on first visit to the history tab. */
  loadBindingHistory?: (bindingId: string) => Promise<BindingHistoryEntry[]>;
  loadNodeEffects?: (logicalNodeId: string) => Promise<EffectiveTopologyEffect[]>;
  /** Loads peers on first visit to the comparison tab. */
  loadBindingCompare?: (bindingId: string) => Promise<BindingCompareEntry[]>;
  /** Loads parameter-spec meaning/example fields when a detail dialog opens. */
  loadParameterSpec?: (
    definitionId: string,
    effectiveRevisionId: string,
    propertyKey: string
  ) => Promise<ParameterSpecDetail | CanonicalDtsDefinitionDetail>;
  /** Latest catalog revision is read for display only, never for project validation. */
  loadLatestParameterSpec?: (definitionId: string, propertyKey: string) => Promise<CanonicalDtsDefinitionDetail>;
  /** Optional mature-workbench current-edits tray rendered inside the DTS region. */
  currentEdits?: ReactNode;
  /**
   * Mapping / revision blockers and related status. Omit when empty so the workbench
   * does not reserve a blank governance shell.
   */
  governanceContent?: ReactNode;
  notice?: ReactNode;
  /**
   * Soft notices rendered below the main workbench body (e.g. collapsed dangling
   * overlay self-anchor summary). Kept out of the top governance strip.
   */
  footerContent?: ReactNode;
  /** Secondary toolbar actions (e.g. revision validate) kept out of the governance panel. */
  toolbarActions?: ReactNode;
  expandAllNodesByDefault?: boolean;
  /** Called when the user asks to export the currently visible rows (semantic export). */
  onExportRows?: (rows: DtsParameterWorkbenchRow[]) => void;
  /** Loads the project's primary DTS source when entering tech view. */
  loadPrimaryDtsSource?: (sourceFileName?: string, source?: EffectiveTopologyEffect["source"]) => Promise<PrimaryDtsSource>;
};

function selectedSubtreeBindingIds(
  roots: DtsWorkbenchTreeNode[],
  selectedNodeId: string | null
): Set<string> | null {
  if (!selectedNodeId) return null;
  const pending = [...roots];
  let selected: DtsWorkbenchTreeNode | undefined;
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (node.id === selectedNodeId) {
      selected = node;
      break;
    }
    pending.push(...node.children);
  }
  if (!selected) return null;

  const bindingIds = new Set<string>();
  const subtree = [selected];
  while (subtree.length > 0) {
    const node = subtree.pop()!;
    for (const bindingId of node.bindingIds) bindingIds.add(bindingId);
    subtree.push(...node.children);
  }
  return bindingIds;
}

function smallestPositiveSourceLine(
  rows: DtsParameterWorkbenchRow[],
  bindingIds: Set<string> | null
): number | null {
  if (!bindingIds) return null;
  let smallest: number | null = null;
  for (const row of rows) {
    if (!bindingIds.has(row.bindingId)) continue;
    const line = row.sourceLine;
    if (typeof line !== "number" || line < 1) continue;
    if (smallest === null || line < smallest) smallest = line;
  }
  return smallest;
}

function treeContainsNode(roots: DtsWorkbenchTreeNode[], nodeId: string): boolean {
  const pending = [...roots];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (node.id === nodeId) return true;
    pending.push(...node.children);
  }
  return false;
}

function nodePath(roots: DtsWorkbenchTreeNode[], nodeId: string): string[] {
  for (const node of roots) {
    if (node.id === nodeId) return [node.label];
    const childPath = nodePath(node.children, nodeId);
    if (childPath.length) return [node.label, ...childPath];
  }
  return [];
}

// Tag results with the exact selected read. When the selection, revision or
// retry token changes, stale data and stale errors disappear in that render.
function usePanelRead<T>(request: { load: () => Promise<T> } | null, fallback: string) {
  const [result, setResult] = useState<{
    request: typeof request; data: T | null; error: string | null;
  }>();
  useEffect(() => {
    if (!request) return;
    let cancelled = false;
    void request.load().then((data) => {
      if (!cancelled) setResult({ request, data, error: null });
    }).catch((error: unknown) => {
      if (!cancelled) setResult({ request, data: null, error: presentError(error, fallback) });
    });
    return () => { cancelled = true; };
  }, [request, fallback]);
  const current = request && result?.request === request ? result : null;
  return {
    data: current?.data ?? null,
    error: current?.error ?? null,
    status: !request ? "idle" : !current ? "loading" : current.error ? "error" : "ready"
  } as const;
}

function useDefinitionReads(
  selectedRow: DtsParameterWorkbenchRow | null,
  projectId: string | undefined,
  loadParameterSpec: DtsParameterWorkbenchProps["loadParameterSpec"],
  loadLatestParameterSpec: DtsParameterWorkbenchProps["loadLatestParameterSpec"]
) {
  const [specDetailRetryToken, setSpecDetailRetryToken] = useState(0);
  const definitionId = selectedRow?.definitionId;
  const propertyKey = selectedRow?.propertyKey;
  const specId = definitionId ?? selectedRow?.parameterSpecId;
  const specRevision = selectedRow?.effectiveRevisionId ?? selectedRow?.parameterSpecVersionId;
  const latestRequest = useMemo(() => {
    if (!definitionId || propertyKey == null || !loadLatestParameterSpec) return null;
    return {
      projectId, specDetailRetryToken,
      load: async () => {
        const detail = await loadLatestParameterSpec(definitionId, propertyKey);
        if (detail.definitionId !== definitionId || detail.propertyKey !== propertyKey) {
          throw new Error("返回的参数定义与当前参数不一致。");
        }
        return detail;
      }
    };
  }, [definitionId, propertyKey, loadLatestParameterSpec, specDetailRetryToken, projectId]);
  const { data: latestDefinition, status: latestStatus } = usePanelRead(latestRequest, "参数定义加载失败。");
  const specRequest = useMemo(() => {
    if (!loadParameterSpec || specId == null || specRevision == null || propertyKey == null) return null;
    return {
      projectId, specDetailRetryToken,
      load: async () => loadParameterSpec(specId, specRevision, propertyKey)
    };
  }, [specId, specRevision, propertyKey, loadParameterSpec, specDetailRetryToken, projectId]);
  const { data: specDetail, status: specDetailStatus, error: specDetailErrorMessage } =
    usePanelRead(specRequest, "规格详情加载失败，请稍后重试。");

  return {
    specDetail, specDetailStatus, specDetailErrorMessage, latestDefinition, latestStatus,
    retry: () => setSpecDetailRetryToken((token) => token + 1)
  };
}

export function DtsParameterWorkbench({
  sourceEditing,
  remotePage,
  projectId,
  organizationId,
  projectName,
  requestedBindingId,
  pendingDrafts = [],
  requestedEditBindingId,
  editRequestToken,
  configSetId,
  revisionId,
  layoutMode = "desktop",
  sourceRows: _sourceRows,
  effectiveRows,
  sourceNodes: _sourceNodes,
  effectiveNodes,
  moduleRegistry,
  draftBindingIds,
  selectedBindingIds: controlledSelectedBindingIds,
  onSelectedBindingIdsChange,
  canEdit,
  onSelectBinding,
  onStartDtsReload,
  reloadableRevisions,
  onCreateDraft,
  defaultReviewRepository,
  onEditNodeEnablement,
  loadBindingHistory,
  loadNodeEffects,
  loadBindingCompare,
  loadParameterSpec,
  loadLatestParameterSpec,
  currentEdits,
  governanceContent,
  notice,
  footerContent,
  toolbarActions,
  expandAllNodesByDefault: _expandAllNodesByDefault = false,
  onExportRows,
  loadPrimaryDtsSource
}: DtsParameterWorkbenchProps) {
  const [query, setQuery] = useState("");
  const [moduleFilter, setModuleFilter] = useState<string[]>([]);
  const [resultsMode, setResultsMode] = useState<WorkbenchResultsMode>("parameters");
  const [sourceSession] = useState(() => createSourceEditSession());
  const [editorSessions] = useState<WorkbenchDtsEditorSessions>(() => new Map());
  const [sourceDirty, setSourceDirty] = useState(false);
  const sourceFlushRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    reportUnsavedParameterWork("project-dts-source", Number(sourceDirty));
    return () => clearUnsavedParameterWork("project-dts-source");
  }, [sourceDirty]);
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!sourceDirty) return;
      sourceFlushRef.current?.();
      void sourceSession.flush();
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => { window.removeEventListener("beforeunload", beforeUnload); void sourceSession.flush(); };
  }, [sourceSession, sourceDirty]);
  const resultsId = useId();
  const [selectedBindingId, setSelectedBindingId] = useState<string | null>(null);
  const [uncontrolledSelectedBindingIds, setUncontrolledSelectedBindingIds] = useState<Set<string>>(new Set());
  const selectedBindingIds = controlledSelectedBindingIds ?? uncontrolledSelectedBindingIds;
  const setSelectedBindingIds = onSelectedBindingIdsChange ?? setUncontrolledSelectedBindingIds;
  const [localDraftBag, setLocalDraftBag] = useState<Record<string, DtsParameterEdit & { saved?: boolean }>>({});
  const previousDraftBindingIds = useRef(draftBindingIds);
  useEffect(() => {
    const previous = previousDraftBindingIds.current;
    previousDraftBindingIds.current = draftBindingIds;
    setLocalDraftBag(current => {
      const expired = Object.keys(current).filter(id => current[id].saved && (draftBindingIds.has(id) || previous.has(id)));
      if (!expired.length) return current;
      const next = { ...current };
      expired.forEach(id => { delete next[id]; });
      return next;
    });
  }, [draftBindingIds]);
  const localChangeCount = Object.values(localDraftBag).filter((draft) => !draft.saved).length;
  useEffect(() => {
    reportUnsavedParameterWork("workbench-local-draft-bag", localChangeCount);
    return () => {
      clearUnsavedParameterWork("workbench-local-draft-bag");
    };
  }, [localChangeCount]);
  const previousProject = useRef(projectId);
  useEffect(() => {
    if (previousProject.current === projectId) return;
    previousProject.current = projectId;
    setLocalDraftBag({});
    setSelectedBindingId(null);
    setQuery("");
    setModuleFilter([]);
  }, [projectId]);
  const detailOpenerRef = useRef<HTMLElement | null>(null);
  const pendingFocusRestoreRef = useRef<HTMLElement | null>(null);
  const listScrollXRef = useRef<HTMLDivElement | null>(null);
  const listScrollYRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (listScrollYRef.current) listScrollYRef.current.scrollTop = 0;
  }, [remotePage?.offset, remotePage?.limit]);
  const listScrollRailRef = useRef<HTMLDivElement | null>(null);
  const listScrollSyncing = useRef(false);
  useHorizontalDragScroll(listScrollXRef);

  const currentRows = effectiveRows;
  const rowsByBindingId = useMemo(
    () => new Map(currentRows.map((row) => [row.bindingId, row])),
    [currentRows]
  );

  const handledRequest = useRef<string | null>(null);
  const moduleTree = useMemo(
    () => buildModuleTree({ rows: currentRows, modules: moduleRegistry?.modules, groupByDevice: true }),
    [currentRows, moduleRegistry],
  );
  const tree = moduleTree;
  const [selectedNodeId, setSelectedNodeId] = useModuleNodeSelection((nodeId) => treeContainsNode(tree, nodeId));
  useEffect(() => {
    // A URL module selection can include rows outside the visible server page.
    if (selectedNodeId) remotePage?.onLoadAll();
  }, [selectedNodeId, remotePage]);
  const selectedNodeExists = selectedNodeId ? treeContainsNode(tree, selectedNodeId) : true;
  const effectiveSelectedNodeId = selectedNodeExists ? selectedNodeId : null;

  useEffect(() => {
    const key = `${projectId ?? ""}:${requestedBindingId ?? ""}`;
    if (!requestedBindingId || handledRequest.current === key
      || !rowsByBindingId.has(requestedBindingId)) return;
    handledRequest.current = key;
    setQuery("");
    setModuleFilter([]);
    setSelectedNodeId(null);
    setResultsMode("parameters");
    setSelectedBindingId(requestedBindingId);
    onSelectBinding(requestedBindingId);
  }, [rowsByBindingId, onSelectBinding, projectId, requestedBindingId, setSelectedNodeId]);

  const handledEditRequest = useRef<string | null>(null);
  useEffect(() => {
    const key = `${projectId}:${requestedEditBindingId}:${editRequestToken}`;
    if (!requestedEditBindingId || handledEditRequest.current === key || !rowsByBindingId.has(requestedEditBindingId)) return;
    handledEditRequest.current = key;
    setQuery("");
    setModuleFilter([]);
    setSelectedNodeId(null);
    setSelectedBindingId(requestedEditBindingId);
    setResultsMode("parameters");
  }, [rowsByBindingId, editRequestToken, projectId, requestedEditBindingId, setSelectedNodeId]);

  const [focusSourceNode, setFocusSourceNode] = useState<string | null | undefined>(undefined);
  const focusBindingSource = focusSourceNode === effectiveSelectedNodeId;
  const [sourceBindingId, setSourceBindingId] = useState<string | null>(null);
  const sourceRow = sourceBindingId ? rowsByBindingId.get(sourceBindingId) : undefined;
  const sourceLocation = sourceRow?.effects.at(-1)?.source;
  const sourceName = sourceRow?.sourceFileName ?? undefined;
  const [dtsSourceLoadToken, setDtsSourceLoadToken] = useState(0);
  const [findNextToken, setFindNextToken] = useState(0);
  const [findStatus, setFindStatus] = useState({ matchCount: 0, activeIndex: 0 });
  const loadDtsSource = () => setDtsSourceLoadToken((current) => current + 1);
  const sourceRequest = useMemo(() => {
    if (resultsMode !== "dtsSource") return null;
    return {
      revisionId, dtsSourceLoadToken,
      load: async () => {
        if (!loadPrimaryDtsSource) throw new Error("无法加载 DTS 源码。");
        if (sourceBindingId && (!sourceName || (loadNodeEffects && !sourceLocation))) {
          throw new Error("当前配置修订没有此参数的已核实来源文件。");
        }
        return sourceLocation ? loadPrimaryDtsSource(sourceName, sourceLocation) : loadPrimaryDtsSource(sourceName);
      }
    };
  }, [dtsSourceLoadToken, loadPrimaryDtsSource, loadNodeEffects, resultsMode, sourceBindingId, sourceName, sourceLocation, revisionId]);
  const { data: dtsSource, status: dtsSourceStatus, error: dtsSourceErrorMessage } =
    usePanelRead(sourceRequest, "无法加载 DTS 源码，请稍后重试。");
  const primaryEditor = sourceEditing && dtsSource && !sourceLocation?.sharedReference &&
    dtsSource.fileId === sourceEditing.primary.fileId && dtsSource.fileVersionId === sourceEditing.primary.fileVersionId
    ? sourceEditing : null;

  const enterDtsSourceMode = () => {
    setSourceBindingId(null);
    setFocusSourceNode(undefined);
    setResultsMode("dtsSource");
  };

  if (!controlledSelectedBindingIds && uncontrolledSelectedBindingIds.size) {
    const currentIds = new Set([...uncontrolledSelectedBindingIds].filter((id) => draftBindingIds.has(id)));
    if (currentIds.size !== uncontrolledSelectedBindingIds.size) setUncontrolledSelectedBindingIds(currentIds);
  }

  useEffect(() => {
    if (!controlledSelectedBindingIds || !onSelectedBindingIdsChange) return;
    if (controlledSelectedBindingIds.size === 0) return;
    const next = new Set([...controlledSelectedBindingIds].filter((id) => draftBindingIds.has(id)));
    if (next.size !== controlledSelectedBindingIds.size) {
      onSelectedBindingIdsChange(next);
    }
  }, [controlledSelectedBindingIds, draftBindingIds, onSelectedBindingIdsChange]);

  const subtreeBindingIds = useMemo(
    () => selectedSubtreeBindingIds(tree, effectiveSelectedNodeId),
    [effectiveSelectedNodeId, tree]
  );
  const moduleFocusLine = useMemo(
    () => resultsMode === "dtsSource"
      ? smallestPositiveSourceLine(currentRows.filter(row => row.sourceFileName === dtsSource?.fileName), subtreeBindingIds)
      : null,
    [currentRows, dtsSource?.fileName, resultsMode, subtreeBindingIds]
  );
  const moduleJumpStatus = useMemo(() => {
    if (resultsMode !== "dtsSource" || subtreeBindingIds === null) return null;
    if (moduleFocusLine !== null) return null;
    return "当前模块暂无源码行定位";
  }, [moduleFocusLine, resultsMode, subtreeBindingIds]);
  const deferredQuery = useDeferredValue(query);
  const searching = resultsMode !== "dtsSource" && Boolean(deferredQuery.trim());
  const searchIndex = useMemo(() => searching ? createSearchIndex(currentRows, dtsWorkbenchRowSearchProfile) : null,
    [currentRows, searching]);
  const scopedRows = useMemo(() => {
    const searched = searchIndex ? searchIndex.search(deferredQuery).map((hit) => hit.item) : currentRows;
    return subtreeBindingIds ? searched.filter((row) => subtreeBindingIds.has(row.bindingId)) : searched;
  }, [currentRows, deferredQuery, searchIndex, subtreeBindingIds]);
  const moduleFilterNodes = useMemo(
    () =>
      buildParameterModuleFilterNodes(
        scopedRows.map((row) => ({
          moduleId: row.moduleId,
          moduleName: row.moduleName,
          modulePath: row.modulePath
        })),
        moduleRegistry?.modules
      ),
    [moduleRegistry, scopedRows]
  );
  const activeModuleFilter = useMemo(
    () => {
      const nodeIds = new Set(moduleFilterNodes.map((node) => node.id));
      return canonicalizeTreeFilterSelection(moduleFilterNodes, moduleFilter).filter((id) => nodeIds.has(id));
    },
    [moduleFilter, moduleFilterNodes]
  );
  const visibleRows = useMemo(() => {
    if (activeModuleFilter.length === 0) return scopedRows;
    const selected = collectTreeFilterSelectedDescendantIds(moduleFilterNodes, activeModuleFilter);
    return scopedRows.filter((row) => selected.has(row.moduleId));
  }, [activeModuleFilter, moduleFilterNodes, scopedRows]);
  const scopeLabel = effectiveSelectedNodeId ? nodePath(tree, effectiveSelectedNodeId).join(" / ") : "全部模块";

  useEffect(() => {
    const scroller = listScrollXRef.current;
    const rail = listScrollRailRef.current;
    if (!scroller || !rail) return;

    const spacer = rail.firstElementChild as HTMLElement | null;
    const syncSpacer = () => {
      if (spacer && scroller) {
        const targetWidth = Math.max(scroller.scrollWidth, 840);
        spacer.style.width = `${targetWidth}px`;
      }
    };
    syncSpacer();
    const resizeObserver = typeof ResizeObserver === "function" ? new ResizeObserver(syncSpacer) : null;
    resizeObserver?.observe(scroller);
    if (scroller.firstElementChild) {
      resizeObserver?.observe(scroller.firstElementChild);
    }

    const syncFrom = (source: HTMLDivElement, target: HTMLDivElement) => {
      if (listScrollSyncing.current) return;
      listScrollSyncing.current = true;
      target.scrollLeft = source.scrollLeft;
      listScrollSyncing.current = false;
    };

    const onScrollerScroll = () => syncFrom(scroller, rail);
    const onRailScroll = () => syncFrom(rail, scroller);
    scroller.addEventListener("scroll", onScrollerScroll, { passive: true });
    rail.addEventListener("scroll", onRailScroll, { passive: true });
    return () => {
      resizeObserver?.disconnect();
      scroller.removeEventListener("scroll", onScrollerScroll);
      rail.removeEventListener("scroll", onRailScroll);
    };
  }, [layoutMode, visibleRows.length]);

  const effectiveNodesByLogicalId = useMemo(
    () => new Map(effectiveNodes.map((node) => [node.logicalNodeId, node])),
    [effectiveNodes]
  );

  const selectedLogicalNodeId = useMemo(() => {
    if (selectedBindingId) {
      return rowsByBindingId.get(selectedBindingId)?.logicalNodeId ?? null;
    }
    if (!subtreeBindingIds) return null;
    const logicalIds = new Set(
      currentRows
        .filter((row) => subtreeBindingIds.has(row.bindingId) && row.logicalNodeId)
        .map((row) => row.logicalNodeId as string)
    );
    return logicalIds.size === 1 ? [...logicalIds][0] : null;
  }, [currentRows, rowsByBindingId, selectedBindingId, subtreeBindingIds]);

  const selectedEnablementNode = selectedLogicalNodeId
    ? effectiveNodesByLogicalId.get(selectedLogicalNodeId) ?? null
    : null;

  const persistedDrafts = new Map(pendingDrafts.map(draft => [draft.projectParameterBindingId, draft]));
  const baseEdit = (bindingId: string): DtsParameterEdit => {
    const persisted = persistedDrafts.get(bindingId);
    return persisted
      ? { rawValue: formatDtsRawValueForUi(persisted.rawText), reason: persisted.reason, action: persisted.action }
      : { rawValue: formatDtsRawValueForUi(rowsByBindingId.get(bindingId)?.rawValue), reason: "", action: "set" };
  };
  const currentEdit = (bindingId: string): DtsParameterEdit => {
    const local = localDraftBag[bindingId];
    return local && (!local.saved || !persistedDrafts.has(bindingId)) ? local : baseEdit(bindingId);
  };
  const updateEdit = (bindingId: string, next: DtsParameterEdit) => {
    const base = baseEdit(bindingId);
    setLocalDraftBag(current => {
      const result = { ...current };
      if (next.rawValue === base.rawValue && next.reason === base.reason && (next.action ?? "set") === (base.action ?? "set")) delete result[bindingId];
      else result[bindingId] = next;
      return result;
    });
  };

  const selectBinding = useCallback((bindingId: string) => {
    detailOpenerRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    setSelectedBindingId(bindingId);
    onSelectBinding(bindingId);
  }, [onSelectBinding]);

  const resumeUnsavedDraft = () => {
    const bindingId = Object.entries(localDraftBag).find(([, draft]) => !draft.saved)?.[0];
    if (!bindingId) return;
    if (!visibleRows.some((row) => row.bindingId === bindingId)) {
      remotePage?.onLoadAll();
      setQuery("");
      setModuleFilter([]);
      setSelectedNodeId(null);
    }
    selectBinding(bindingId);
  };

  const useCompareAsDraft = (input: { rawValue: string; reason: string }) => {
    if (!selectedBindingId) return;
    updateEdit(selectedBindingId, {
      rawValue: input.rawValue,
      reason: input.reason,
      action: "set"
    });
  };

  const selectedRow = selectedBindingId ? rowsByBindingId.get(selectedBindingId) ?? null : null;
  const { specDetail, specDetailStatus, specDetailErrorMessage, latestDefinition, latestStatus, retry } =
    useDefinitionReads(selectedRow, projectId, loadParameterSpec, loadLatestParameterSpec);

  useEffect(() => {
    if (selectedBindingId || !pendingFocusRestoreRef.current) return;
    const opener = pendingFocusRestoreRef.current;
    pendingFocusRestoreRef.current = null;
    queueMicrotask(() => {
      if (opener.isConnected) opener.focus();
    });
  }, [selectedBindingId]);

  const closeDetail = () => {
    pendingFocusRestoreRef.current = detailOpenerRef.current;
    detailOpenerRef.current = null;
    setSelectedBindingId(null);
  };

  const downloadDtsSource = () => {
    if (!dtsSource) return;
    const blob = dtsSource.originalFile ?? new Blob([dtsSource.text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = dtsSource.fileName;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const dtsFindQuery = resultsMode === "dtsSource" ? query : "";

  return (
    <section
      aria-label="DTS 参数工作台"
      className={`dts-parameter-workbench dts-parameter-workbench--${layoutMode}`}
      data-project-id={projectId}
      data-config-set-id={configSetId}
      data-revision-id={revisionId}
    >
      {/* The shell TopBar owns the page title; the workbench starts at the toolbar. */}
      <DesignProvider>
      <NavigatorWorkbench pageKey="parameters" navigatorLabel={remotePage ? "本页模块" : "模块导航"} resizableNavigator
        taskLabel={resultsMode === "parameters" ? "DTS 参数列表" : "DTS 源码结果"}
        taskClassName="dts-workbench-list"
        panelId={`${resultsId}-${resultsMode}-panel`} tabId={`${resultsId}-${resultsMode}-tab`}
        taskState={resultsMode === "parameters" ? undefined
          : dtsSourceStatus === "loading" ? { kind: "loading", message: "正在加载 DTS 源码…" }
          : dtsSourceStatus === "error" ? { kind: "error", message: "无法加载 DTS 源码。", detail: dtsSourceErrorMessage ?? undefined, onRetry: loadDtsSource }
          : !dtsSource ? { kind: "empty", message: "暂无 DTS 源码。" } : undefined}
        toolbar={(primaryAction) => <>
        <label className="dts-parameter-workbench__search">
          <span>{resultsMode === "dtsSource" ? "查找源码" : "搜索参数"}</span>
          <SearchField
            value={query}
            onValueChange={value => {
              setQuery(value);
              if (resultsMode === "parameters" && value.trim()) remotePage?.onLoadAll();
            }}
            ariaLabel={resultsMode === "dtsSource" ? "在 DTS 源码中查找" : "搜索 DTS 参数"}
            placeholder={resultsMode === "dtsSource" ? "在 DTS 文本中查找" : "参数名、模块、器件、路径或值"}
            onKeyDown={(event) => {
              if (resultsMode === "dtsSource" && event.key === "Enter") {
                event.preventDefault();
                setFindNextToken((current) => current + 1);
              }
            }}
          />
        </label>
        {resultsMode === "dtsSource" ? (
          <p role="status" aria-label="源码查找状态" aria-live="polite" className="dts-parameter-workbench__result-count">
            {moduleJumpStatus
              ?? (dtsFindQuery.trim()
                ? `匹配 ${findStatus.activeIndex} / ${findStatus.matchCount}`
                : null)}
          </p>
        ) : null}
        <div className="dts-parameter-workbench__toolbar-actions">
          <div className="dts-parameter-workbench__header-actions">
            <ViewSwitch
              variant="tabs"
              ariaLabel="结果模式"
              value={resultsMode}
              onValueChange={(value) => value === "parameters" ? setResultsMode("parameters") : enterDtsSourceMode()}
              items={[
                { value: "parameters", label: <><Boxes size={15} strokeWidth={1.9} aria-hidden="true" />参数列表</>,
                  id: `${resultsId}-parameters-tab`, panelId: `${resultsId}-parameters-panel` },
                { value: "dtsSource", label: <><FileCode size={15} strokeWidth={1.9} aria-hidden="true" />DTS 源码</>,
                  id: `${resultsId}-dtsSource-tab`, panelId: `${resultsId}-dtsSource-panel` }
              ]}
            />
          </div>
          {toolbarActions}
          {primaryAction}
        </div>
        </>}
        primaryAction={resultsMode === "dtsSource" ? (
              <Button
                disabled={dtsSourceStatus !== "ready" || !dtsSource}
                onClick={downloadDtsSource}
              >
                <Download size={15} strokeWidth={1.9} aria-hidden="true" />
                下载 DTS
              </Button>
            ) : onExportRows ? (
              <Button
                disabled={visibleRows.length === 0}
                onClick={() => onExportRows(visibleRows)}
              >
                <Download size={15} strokeWidth={1.9} aria-hidden="true" />
                {remotePage ? "导出本页" : "导出当前结果"}
              </Button>
            ) : null}
        context={<>
          <div className="parameter-workbench-context" aria-label="当前参数范围">
            <div><span title={scopeLabel}>{scopeLabel}</span><span role="status">{remotePage ? `本页 ${visibleRows.length} / 共 ${remotePage.total}` : `${visibleRows.length} / ${currentRows.length}`} 个参数</span>{activeModuleFilter.length ? <span>已筛选 {activeModuleFilter.length} 个模块</span> : null}</div>
            <div>
              {remotePage ? <Button onClick={remotePage.onLoadAll}>加载全部参数</Button> : null}
              {resultsMode === "dtsSource" && sourceBindingId && !primaryEditor ?
                <Button onClick={enterDtsSourceMode}>返回项目主 DTS</Button> : null}
              {resultsMode === "parameters" && sourceDirty ?
                <Button onClick={enterDtsSourceMode}>继续编辑 DTS</Button> : null}
              {localChangeCount ? <Button onClick={resumeUnsavedDraft}>继续未保存修改（{localChangeCount}）</Button> : null}
              {query || effectiveSelectedNodeId || activeModuleFilter.length ? (
                <Button onClick={() => { setQuery(""); setModuleFilter([]); setSelectedNodeId(null); }}>清除筛选</Button>
              ) : null}
            </div>
          </div>
        {currentEdits ? <div
          className="dts-parameter-workbench__current-edits dts-draft-tray"
          role="region"
          aria-label="本轮已修改"
        >
          {currentEdits}
        </div> : null}
        </>}
        notice={notice || governanceContent ? <>{notice}{governanceContent}</> : undefined}
        navigator={<>
            {canEdit && onEditNodeEnablement && selectedEnablementNode ? (
              <Button
                className="dts-parameter-workbench__enablement-action"
                aria-label={`节点启用：${selectedEnablementNode.locator}`}
                onClick={() => onEditNodeEnablement(selectedEnablementNode.logicalNodeId)}
              >
                {selectedEnablementNode.name}{selectedEnablementNode.unitAddress ? `@${selectedEnablementNode.unitAddress}` : ""} · 节点启用状态
                <small>影响 {currentRows.filter(row => row.logicalNodeId === selectedEnablementNode.logicalNodeId).length} 个参数</small>
              </Button>
            ) : null}
          <DtsTopologyNavigator
            view="effective"
            nodes={tree}
            selectedNodeId={effectiveSelectedNodeId}
            defaultExpandDepth={2}
            labelKind="text"
            emptyMessage="暂无模块分组"
            ariaLabel="业务模块树"
            onSelectNode={(nodeId) => { setFocusSourceNode(undefined); setSelectedNodeId((current) => current === nodeId ? null : nodeId); }}
          />
        </>}
      >
          {resultsMode === "parameters" ? (
            <>
              <div
                ref={listScrollXRef}
                className="dts-workbench-list__scroll-x"
              >
                <div ref={listScrollYRef} className="dts-workbench-list__scroll-y">
                  <DtsParameterWorkbenchTable
                    remotePage={remotePage}
                    rows={visibleRows}
                    scopeKey={JSON.stringify([projectId, configSetId, deferredQuery, effectiveSelectedNodeId])}
                    moduleFilterSelected={activeModuleFilter}
                    moduleFilterNodes={moduleFilterNodes}
                    onModuleFilterChange={selection => {
                      remotePage?.onLoadAll();
                      setModuleFilter(selection);
                    }}
                    onModuleFilterClear={() => setModuleFilter([])}
                    selectedBindingId={selectedBindingId}
                    draftBindingIds={draftBindingIds}
                    selectedBindingIds={selectedBindingIds}
                    canEdit={canEdit}
                    onSelectBinding={selectBinding}
                    onSelectedBindingIdsChange={setSelectedBindingIds}
                  />
                  {visibleRows.length === 0 ? (
                    <SectionEmpty message="当前筛选范围内没有参数。" />
                  ) : null}
                </div>
              </div>
              <div
                ref={listScrollRailRef}
                className="dts-workbench-list__h-rail"
                aria-hidden="true"
              >
                <div className="dts-workbench-list__h-rail-spacer" />
              </div>
            </>
          ) : dtsSource && primaryEditor && organizationId && projectId && configSetId && revisionId ? (
            <Suspense fallback={<p role="status">正在加载 DTS 编辑器…</p>}>
              <SourceEditingPane
                scope={{ userId: primaryEditor.userId, organizationId, projectId, configSetId,
                  fileId: primaryEditor.primary.fileId, projectSourceEdit: true }}
                fileName={primaryEditor.primary.sourceName} baseVersionId={primaryEditor.primary.fileVersionId}
                configRevisionId={revisionId} source={dtsSource.text} session={sourceSession} editorSessions={editorSessions}
                repository={primaryEditor.repository} canEdit={canEdit && primaryEditor.ready} canDirectApply={false}
                visible legacyDraftsDirty={primaryEditor.hasDrafts || localChangeCount > 0}
                onOpenLegacyDrafts={() => { remotePage?.onLoadAll(); setResultsMode("parameters"); }}
                onDirtyChange={setSourceDirty} onRefresh={primaryEditor.refresh} flushRef={sourceFlushRef}
                focusSpan={null} focusLine={(focusBindingSource ? sourceRow?.sourceLine : moduleFocusLine) ?? null}
                findQuery={dtsFindQuery} findNextToken={findNextToken} onFindStatusChange={setFindStatus}
                onVisibleLineChange={() => {}}
              />
            </Suspense>
          ) : dtsSource ? (
            <ProjectPrimaryDtsViewer
              fileName={dtsSource.fileName}
              versionNumber={dtsSource.versionNumber}
              text={dtsSource.text}
              focusLine={focusBindingSource ? sourceRow?.sourceLine : moduleFocusLine}
              findQuery={dtsFindQuery}
              findNextToken={findNextToken}
              onFindStatusChange={setFindStatus}
            />
          ) : null}
      </NavigatorWorkbench>
      </DesignProvider>
      {footerContent ? (
        <div className="dts-parameter-workbench__footer">
          {footerContent}
        </div>
      ) : null}
      {selectedRow ? (
        <DtsBindingDetailDialog
          key={selectedRow.usesDriverDefault ? JSON.stringify([selectedRow.bindingId, revisionId, configSetId]) : selectedRow.bindingId}
          row={selectedRow}
          loadNodeEffects={loadNodeEffects}
          organizationId={organizationId}
          canEdit={canEdit && Boolean(onCreateDraft)}
          loadBindingHistory={selectedRow.usesDriverDefault ? undefined : loadBindingHistory}
          loadBindingCompare={selectedRow.usesDriverDefault ? undefined : loadBindingCompare}
          defaultReview={selectedRow.usesDriverDefault && projectId && configSetId && revisionId && defaultReviewRepository
            ? { projectId, configSetId, revisionId, repository: defaultReviewRepository,
                hasDrafts: pendingDrafts.some(draft => draft.baseRevisionId === revisionId || rowsByBindingId.has(draft.projectParameterBindingId)) }
            : undefined}
          baseProjectId={projectId ?? "current"}
          baseProjectName={projectName || projectId || "当前项目"}
          specDetail={specDetail}
          latestDefinition={latestDefinition?.definitionId === (selectedRow.definitionId ?? selectedRow.parameterSpecId) ? latestDefinition : null}
          latestStatus={latestStatus}
          specDetailStatus={specDetailStatus}
          specDetailErrorMessage={specDetailErrorMessage}
          onRetrySpecDetail={retry}
          onClose={closeDetail}
          draft={currentEdit(selectedRow.bindingId)}
          hasLocalChanges={Boolean(localDraftBag[selectedRow.bindingId] && !localDraftBag[selectedRow.bindingId].saved)}
          hasSavedDraft={draftBindingIds.has(selectedRow.bindingId) || Boolean(localDraftBag[selectedRow.bindingId]?.saved)}
          onDraftChange={onCreateDraft ? next => updateEdit(selectedRow.bindingId, next) : undefined}
          onResetDraft={() => setLocalDraftBag(current => { const next = { ...current }; delete next[selectedRow.bindingId]; return next; })}
          onSaveDraft={!selectedRow.usesDriverDefault && onCreateDraft ? async input => {
            const result = await onCreateDraft(input);
            if (result.valid) setLocalDraftBag(current => {
              const local = current[input.bindingId];
              if (!local || local.rawValue !== input.rawValue || local.reason.trim() !== input.reason || (local.action ?? "set") !== (input.action ?? "set")) return current;
              return { ...current, [input.bindingId]: { ...input, saved: true } };
            });
            return result;
          } : undefined}
          onUseCompareAsDraft={onCreateDraft ? useCompareAsDraft : undefined}
          onStartDtsReload={onStartDtsReload && selectedRow.effectiveRevisionId &&
            reloadableRevisions?.get(selectedRow.bindingId) === selectedRow.effectiveRevisionId
            ? () => onStartDtsReload(selectedRow.bindingId) : undefined}
          onOpenSource={loadPrimaryDtsSource && selectedRow.sourceFileName ? () => {
            setSourceBindingId(selectedRow.bindingId);
            setFocusSourceNode(effectiveSelectedNodeId);
            closeDetail();
            setResultsMode("dtsSource");
            loadDtsSource();
          } : undefined}
        />
      ) : null}
    </section>
  );
}
