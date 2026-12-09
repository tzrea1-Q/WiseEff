import type {
  DtsConfigSet,
  DtsConfigSetMemberFile,
  DtsNavigationScope,
  DtsSearchHit,
  DtsStructuralNode,
  DtsStructuredRepository
} from "@/application/ports/DtsStructuredRepository";
import type { ProjectParameterFile } from "@/application/ports/ParameterFileRepository";
import {
  defaultConfigSet,
  formatWorkbenchPath,
  queryValue
} from "./workbenchPath";

export type WorkbenchNavigationSnapshot = {
  selectedNodePath: string | null;
  selectedPropertyName: string | null;
  /** Explicit navigation owns source positioning; source scroll only follows in the tree. */
  sourceFocusTarget: { nodePath: string; propertyName: string | null } | null;
  searchDraft: string;
  /** Last successfully completed search, including searches with zero hits. */
  searchQuery: string | null;
  searchHits: DtsSearchHit[];
  searchError: string;
  searchLoading: boolean;
  findQuery: string;
  pendingFocusLine: number | null;
  suppressScrollSync: boolean;
};

export type WorkbenchNavigationResolveContext = {
  productOverlayName?: string;
  search: string;
  projectId: string;
  configSets: DtsConfigSet[];
  selectedMembers: DtsConfigSetMemberFile[];
  projectFiles: ProjectParameterFile[];
  membersLoading: boolean;
  membersError: string;
};

export type WorkbenchNavigationSession = WorkbenchNavigationSnapshot & {
  subscribe(listener: () => void): () => void;
  getSnapshot(): WorkbenchNavigationSnapshot;
  setSearchDraft(value: string): void;
  consumePendingFocusLine(): number | null;
  beginSuppressScrollSync(durationMs?: number): void;
  setStructureSelection(nodePath: string | null, propertyName: string | null, revealSource?: boolean): void;
  applyNodePropertyFromUrl(input: {
    search: string;
    structureNodes: DtsStructuralNode[];
    structureLoading: boolean;
    structureError: string;
  }): void;
  resolveSelectedConfigSet(ctx: Pick<WorkbenchNavigationResolveContext, "search" | "configSets">): DtsConfigSet | null;
  resolveSelectedMember(
    ctx: WorkbenchNavigationResolveContext,
    selectedConfigSet: DtsConfigSet | null
  ): DtsConfigSetMemberFile | null;
  /** Returns a path when URL should write back the resolved config set. */
  applyConfigSetUrl(input: {
    projectId: string;
    search: string;
    configSetsLoading: boolean;
    selectedConfigSet: DtsConfigSet | null;
  }): string | null;
  /** Returns a path when URL should write back the resolved default file. */
  applyFileUrl(input: {
    projectId: string;
    search: string;
    membersLoading: boolean;
    filesLoading: boolean;
    selectedConfigSet: DtsConfigSet | null;
    selectedMemberFileId: string | null;
    selectedMembers: DtsConfigSetMemberFile[];
    projectFiles: ProjectParameterFile[];
  }): string | null;
  selectConfigSet(projectId: string, search: string, configSetId: string): string;
  selectMember(
    projectId: string,
    search: string,
    input: {
      configSetId: string;
      fileId: string;
      currentFileId: string | null;
      sourceMode: string | null;
      versionId: string | null;
      workingMode: boolean;
    }
  ): string;
  selectStructureTarget(
    projectId: string,
    search: string,
    input: {
      configSetId: string;
      fileId: string;
      nodePath: string | null;
      propertyName: string | null;
      sourceMode: string | null;
      versionId: string | null;
    }
  ): string;
  runSearch(
    projectId: string,
    repo: Pick<DtsStructuredRepository, "search">,
    options?: DtsNavigationScope
  ): Promise<void>;
  selectSearchHit(
    projectId: string,
    search: string,
    input: {
      configSetId: string;
      hit: DtsSearchHit;
      sourceMode: string | null;
      versionId: string | null;
    }
  ): string;
};

function emptySnapshot(): WorkbenchNavigationSnapshot {
  return {
    selectedNodePath: null,
    selectedPropertyName: null,
    sourceFocusTarget: null,
    searchDraft: "",
    searchQuery: null,
    searchHits: [],
    searchError: "",
    searchLoading: false,
    findQuery: "",
    pendingFocusLine: null,
    suppressScrollSync: false
  };
}

function findSourceNode(
  nodes: DtsStructuralNode[],
  nodePath: string,
  propertyName: string | null,
  search: string
): DtsStructuralNode | undefined {
  const exact = nodes.find((node) => node.nodePath === nodePath);
  // Occurrence paths start at "/", while a file's structural index can start at "".
  const alternatePath = nodePath.startsWith("/") ? nodePath.slice(1) : `/${nodePath}`;
  const byPath = exact ?? nodes.find((node) => node.nodePath === alternatePath);

  // A file can fold an &label override into its target. Use the declaration's
  // location only in the pinned file version that produced those coordinates.
  const params = new URLSearchParams(search);
  if (!propertyName || params.get("sourceMode") !== "history" || !params.get("version") || !params.get("file")) return byPath;
  const line = Number(params.get("line"));
  if (!Number.isSafeInteger(line) || line < 1) return byPath;
  const column = params.has("column") ? Number(params.get("column")) : undefined;
  const matchesLocation = (node: DtsStructuralNode) => node.properties.some((property) =>
    property.name === propertyName && property.source?.startLine === line &&
    (column === undefined || property.source.startColumn === column)
  );
  if (byPath && matchesLocation(byPath)) return byPath;
  const matches = nodes.filter(matchesLocation);
  if (matches.length > 0) return matches.length === 1 ? matches[0] : undefined;
  // Older indexes can identify the node without storing property coordinates.
  return byPath?.properties.some((property) => property.name === propertyName && property.source) ? undefined : byPath;
}

export function createWorkbenchNavigationSession(): WorkbenchNavigationSession {
  const listeners = new Set<() => void>();
  let selectedNodePath: string | null = null;
  let selectedPropertyName: string | null = null;
  let sourceFocusTarget: WorkbenchNavigationSnapshot["sourceFocusTarget"] = null;
  let searchDraft = "";
  let searchQuery: string | null = null;
  let searchGeneration = 0;
  let searchHits: DtsSearchHit[] = [];
  let searchError = "";
  let searchLoading = false;
  let findQuery = "";
  let pendingFocusLine: number | null = null;
  let suppressScrollSync = false;
  let suppressTimer: ReturnType<typeof setTimeout> | null = null;
  let snapshot = emptySnapshot();

  const emit = () => {
    snapshot = {
      selectedNodePath,
      selectedPropertyName,
      sourceFocusTarget,
      searchDraft,
      searchQuery,
      searchHits,
      searchError,
      searchLoading,
      findQuery,
      pendingFocusLine,
      suppressScrollSync
    };
    for (const listener of listeners) listener();
  };

  const scheduleEmit = () => {
    queueMicrotask(emit);
  };

  const api: WorkbenchNavigationSession = {
    get selectedNodePath() {
      return selectedNodePath;
    },
    get selectedPropertyName() {
      return selectedPropertyName;
    },
    get sourceFocusTarget() {
      return sourceFocusTarget;
    },
    get searchDraft() {
      return searchDraft;
    },
    get searchQuery() {
      return searchQuery;
    },
    get searchHits() {
      return searchHits;
    },
    get searchError() {
      return searchError;
    },
    get searchLoading() {
      return searchLoading;
    },
    get findQuery() {
      return findQuery;
    },
    get pendingFocusLine() {
      return pendingFocusLine;
    },
    get suppressScrollSync() {
      return suppressScrollSync;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot() {
      return snapshot;
    },
    setSearchDraft(value) {
      if (value === searchDraft) return;
      searchGeneration += 1;
      searchDraft = value;
      searchQuery = null;
      searchHits = [];
      searchError = "";
      searchLoading = false;
      findQuery = "";
      scheduleEmit();
    },
    consumePendingFocusLine() {
      const line = pendingFocusLine;
      pendingFocusLine = null;
      scheduleEmit();
      return line;
    },
    beginSuppressScrollSync(durationMs = 250) {
      suppressScrollSync = true;
      if (suppressTimer) clearTimeout(suppressTimer);
      suppressTimer = setTimeout(() => {
        suppressScrollSync = false;
        suppressTimer = null;
        scheduleEmit();
      }, durationMs);
      scheduleEmit();
    },
    setStructureSelection(nodePath, propertyName, revealSource = true) {
      selectedNodePath = nodePath;
      selectedPropertyName = propertyName;
      if (revealSource) sourceFocusTarget = nodePath === null ? null : { nodePath, propertyName };
      scheduleEmit();
    },
    applyNodePropertyFromUrl({ search, structureNodes, structureLoading, structureError }) {
      const select = (nodePath: string | null, propertyName: string | null) => {
        const sameFocus = sourceFocusTarget?.nodePath === nodePath && sourceFocusTarget?.propertyName === propertyName;
        api.setStructureSelection(nodePath, propertyName, !sameFocus);
      };
      const requestedNode = queryValue(search, "node");
      const requestedProperty = queryValue(search, "property");
      if (requestedNode === null) {
        select(null, null);
        return;
      }
      if (structureLoading || (structureNodes.length === 0 && !structureError)) {
        select(requestedNode, requestedProperty);
        return;
      }
      const node = findSourceNode(structureNodes, requestedNode, requestedProperty, search);
      const property = node?.properties.some((item) => item.name === requestedProperty) ? requestedProperty : null;
      select(node?.nodePath ?? null, property);
    },
    resolveSelectedConfigSet({ search, configSets }) {
      const requested = queryValue(search, "configSet");
      return configSets.find((item) => item.id === requested) ?? defaultConfigSet(configSets);
    },
    resolveSelectedMember(ctx, selectedConfigSet) {
      const requested = queryValue(ctx.search, "file");
      if (requested) {
        const memberHit = ctx.selectedMembers.find((item) => item.fileId === requested);
        if (memberHit) return memberHit;
        if (!ctx.membersLoading && !ctx.membersError) {
          const projectHit = ctx.projectFiles.find((file) => file.id === requested);
          if (projectHit) {
            return {
              configSetId: selectedConfigSet?.id ?? "",
              fileId: projectHit.id,
              fileName: projectHit.fileName,
              format: projectHit.format,
              role: "misc",
              sortOrder: -1,
              currentVersionId: projectHit.currentVersionId,
              currentVersionNumber: projectHit.currentVersionNumber
            };
          }
        }
      }
      return (
        ctx.selectedMembers.find((item) => item.fileName === ctx.productOverlayName && !item.sharedReference) ??
        ctx.selectedMembers.find((item) => item.format === "dts" && item.currentVersionId) ??
        ctx.selectedMembers.find((item) => item.currentVersionId) ??
        ctx.selectedMembers[0] ??
        null
      );
    },
    applyConfigSetUrl({ projectId, search, configSetsLoading, selectedConfigSet }) {
      if (configSetsLoading || !selectedConfigSet) return null;
      if (queryValue(search, "configSet") === selectedConfigSet.id) return null;
      return formatWorkbenchPath(projectId, search, {
        configSet: selectedConfigSet.id,
        file: null,
        node: null,
        property: null
      });
    },
    applyFileUrl({
      projectId,
      search,
      membersLoading,
      filesLoading,
      selectedConfigSet,
      selectedMemberFileId,
      selectedMembers,
      projectFiles
    }) {
      if (membersLoading || filesLoading || !selectedConfigSet || !selectedMemberFileId) return null;
      const requested = queryValue(search, "file");
      if (requested) {
        const knownMember = selectedMembers.some((item) => item.fileId === requested);
        const knownProjectFile = projectFiles.some((file) => file.id === requested);
        if (knownMember || knownProjectFile) return null;
      }
      if (requested === selectedMemberFileId) return null;
      const effective = queryValue(search, "tab") === "effective";
      return formatWorkbenchPath(projectId, search, {
        configSet: selectedConfigSet.id,
        file: selectedMemberFileId,
        node: effective ? queryValue(search, "node") : null,
        property: effective ? queryValue(search, "property") : null
      });
    },
    selectConfigSet(projectId, search, configSetId) {
      return formatWorkbenchPath(projectId, search, {
        configSet: configSetId,
        file: null,
        node: null,
        property: null,
        sourceMode: null,
        version: null,
        candidate: null,
        baseline: null
      });
    },
    selectMember(projectId, search, input) {
      const switchingFile = input.currentFileId !== input.fileId;
      return formatWorkbenchPath(projectId, search, {
        configSet: input.configSetId,
        file: input.fileId,
        node: null,
        property: null,
        sourceMode: switchingFile ? null : input.sourceMode,
        version: switchingFile || input.workingMode ? null : input.versionId
      });
    },
    selectStructureTarget(projectId, search, input) {
      api.setStructureSelection(input.nodePath, input.propertyName);
      api.beginSuppressScrollSync();
      scheduleEmit();
      return formatWorkbenchPath(projectId, search, {
        configSet: input.configSetId,
        file: input.fileId,
        node: input.nodePath,
        property: input.propertyName,
        sourceMode: input.sourceMode,
        version: input.versionId
      });
    },
    async runSearch(projectId, repo, options) {
      const generation = ++searchGeneration;
      const q = searchDraft.trim();
      searchQuery = null;
      searchHits = [];
      findQuery = "";
      if (!q) {
        searchLoading = false;
        searchError = "";
        scheduleEmit();
        return;
      }
      searchLoading = true;
      searchError = "";
      scheduleEmit();
      try {
        const result = await repo.search(projectId, { q, ...options });
        if (generation !== searchGeneration) return;
        searchHits = result.hits;
        searchQuery = q;
        findQuery = q;
      } catch (error: unknown) {
        if (generation !== searchGeneration) return;
        searchHits = [];
        searchError = error instanceof Error ? error.message : "搜索失败。";
      } finally {
        if (generation === searchGeneration) {
          searchLoading = false;
          scheduleEmit();
        }
      }
    },
    selectSearchHit(projectId, search, input) {
      api.beginSuppressScrollSync();
      api.setStructureSelection(input.hit.nodePath, input.hit.propertyName ?? null);
      if (input.hit.source) {
        pendingFocusLine = input.hit.source.startLine;
      }
      scheduleEmit();
      return formatWorkbenchPath(projectId, search, {
        configSet: input.configSetId,
        file: input.hit.fileId,
        node: input.hit.nodePath,
        property: input.hit.propertyName ?? null,
        sourceMode: input.sourceMode,
        version: input.versionId
      });
    }
  };

  emit();
  return api;
}
