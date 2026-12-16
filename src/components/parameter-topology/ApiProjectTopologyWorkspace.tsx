import { changeCenterHref } from "@/domain/parameters/changeCenterUrl";
import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import { NavigatorWorkbench } from "@/components/layout/NavigatorWorkbench";
import { SectionEmpty } from "@/components/common/SectionState";
import { ViewSwitch } from "@/components/ui/view-switch";
import type {
  SubmitParameterChangesInput,
  WorkflowAssigneeCandidates
} from "@/application/ports/ParameterRepository";
import { resolveDtsStructuredRepository } from "@/application/parameters/dtsStructuredRuntime";
import type { ParameterRuntimeActions } from "@/application/parameters/parameterRuntime";
import { resolveParameterFileRepository } from "@/application/parameters/parameterFileRuntime";
import { selectPrimaryProjectJsonFile } from "@/application/parameters/selectPrimaryProjectJsonFile";
import type { ParameterFileRepository } from "@/application/ports/ParameterFileRepository";
import type { ParameterTopologyRepository } from "@/application/ports/ParameterTopologyRepository";
import type { DtsReloadRepository } from "@/application/ports/DtsReloadRepository";
import { watchReloadCandidateChanges } from "@/application/dts-reload/watchReloadCandidateChanges";
import type { ParameterCatalogRepository } from "@/application/ports/ParameterCatalogRepository";
import type { ParameterModuleRegistryRepository } from "@/application/ports/ParameterModuleRegistryRepository";
import { nodeTypeKeyForNode } from "@/domain/parameter-topology/modulePlacement";
import {
  EMPTY_PARAMETER_MODULE_REGISTRY,
  describeModuleAssignment,
  type ParameterModuleRegistry
} from "@/domain/parameter-topology/moduleRegistry";
import { createHttpParameterModuleRegistryRepository } from "@/infrastructure/http/parameterModuleRegistryClient";
import type {
  EffectiveTopologyEffect,
  EffectiveTopologyNode,
  IdentityMappingTask,
  ProjectParameterBinding,
  RevisionDtsSource,
  TopologyDiagnostic
} from "@/domain/parameter-topology/types";
import { parseDtsValue } from "@/domain/parameter-topology/parseDtsValue";
import { measureStatusSpelling } from "@/domain/parameter-topology/enablementEdit";
import { nodeEnablementLabel } from "@/domain/parameter-topology/nodeEnablement";
import type { TopologyNodeEnablement } from "@/domain/parameter-topology/types";
import { resolveParameterTopologyRepository } from "@/application/parameters/parameterTopologyResolve";
import { presentError } from "@/infrastructure/http/presentError";
import {
  bindingFromDto,
  mapParameterTopologyError,
  type ParameterTopologyMappedError
} from "@/infrastructure/http/parameterTopologyClient";
import type { WiseEffRuntimeMode } from "@/infrastructure/http/runtimeMode";
import {
  type TopologyLayoutMode
} from "./ProjectTopologyWorkspace";
import type { BindingEditInput, BindingEditValidation } from "./BindingDetailPanel";
import {
  DtsBindingDraftTray,
  mixedDraftOwnerMessage,
  type PendingTopologyDraft
} from "./DtsBindingDraftTray";
import { DtsNodeEnablementDialog } from "./DtsNodeEnablementDialog";
import { isBindingDraft, type PendingEnablementDraft } from "./draftTrayTypes";
import type { TrayHydrationDraft } from "@/application/parameters/canonicalDraftTray";
import { DtsParameterWorkbench } from "./DtsParameterWorkbench";
import { buildDtsReloadHandoffPath } from "@/domain/dtsReload/handoff";
import { buildDtsWorkbenchRows } from "@/application/parameters/buildDtsWorkbenchRows";
import { loadCanonicalDtsDefinitionDetail, loadCurrentCanonicalDtsDefinitionDetail } from "@/application/parameters/loadCanonicalDtsDefinitionDetail";
import { downloadSemanticWorkbenchCsv } from "@/application/parameters/exportSemanticWorkbenchRows";
import { downloadJsonWorkbenchCsv } from "@/application/parameters/exportJsonWorkbenchRows";
import {
  filterProductWorkbenchDiagnostics,
  partitionDanglingReferenceDiagnostics
} from "@/domain/parameter-topology/toolchainDiagnostics";
import { WorkbenchDiagnosticsSection } from "./WorkbenchDiagnosticsSection";
import { ProjectParametersLoading } from "./ProjectParametersLoading";
import {
  JsonBindingPanel,
  type JsonBindingHistoryEntry,
  type PrimaryJsonSource
} from "./JsonBindingPanel";

export type ApiProjectTopologyWorkspaceProps = {
  projectId: string;
  organizationId?: string;
  projectName?: string;
  requestedBindingId?: string;
  requestedConfigSetId?: string;
  /** Optional explicit format for direct links; exact binding links still take precedence. */
  requestedFormat?: "dts" | "json";
  notice?: React.ReactNode;
  canEdit?: boolean;
  layoutMode?: TopologyLayoutMode;
  runtimeMode?: WiseEffRuntimeMode;
  /** Test seam — inject repositories instead of constructing HTTP clients. */
  topologyRepository?: ParameterTopologyRepository;
  reloadRepository?: Pick<DtsReloadRepository, "listCandidates">;
  /** Test seam — inject the admin-maintained module registry repository. */
  moduleRegistryRepository?: ParameterModuleRegistryRepository;
  /** Test seam — inject parameter file repository instead of resolving from runtime mode. */
  parameterFileRepository?: ParameterFileRepository;
  canonicalRepository?: ParameterCatalogRepository;
  loadProjectParameters?: ParameterRuntimeActions["loadProjectParameters"];
  listConfigSets?: (projectId: string) => Promise<Array<{ id: string; name: string }>>;
  listDrafts?: (projectId: string) => Promise<readonly TrayHydrationDraft[]>;
  /** Server-side draft delete; tray removal must not leave the draft alive on the server. */
  deleteDraft?: (draftId: string) => Promise<void>;
  listWorkflowAssignees?: (projectId: string) => Promise<WorkflowAssigneeCandidates>;
  canManageRoles?: boolean;
  submitBindingChanges?: (
    input: SubmitParameterChangesInput
  ) => Promise<void | { notification: string; alreadyNotified?: boolean }>;
  onNavigate?: (path: string) => void;
};

type DraftReadState =
  | { kind: "loading" }
  | { kind: "ready"; drafts: readonly TrayHydrationDraft[] }
  | { kind: "error"; message: string };

type LoadState =
  | { kind: "loading" }
  | { kind: "empty"; message: string }
  | { kind: "error"; message: string; code?: string }
  | {
      kind: "ready";
      configSetId: string;
      revisionId: string;
      primaryDtsSource?: RevisionDtsSource;
      status?: string;
      incompleteBase: boolean;
      effectiveNodes: EffectiveTopologyNode[];
      bindings: ProjectParameterBinding[];
      page?: { offset: number; limit: number; total: number };
      mappingTasks: IdentityMappingTask[];
      diagnostics: TopologyDiagnostic[];
    };

type ProjectMutationKind = "draft" | "submit";
type ProjectMutationLock = {
  kind: ProjectMutationKind;
  token: symbol;
};

function pickConfigSet(items: Array<{ id: string; name: string }>) {
  return items.find((item) => item.name === "default") ?? items[0] ?? null;
}

function mapServerDraftsToPending(
  projectId: string,
  drafts: readonly TrayHydrationDraft[],
  bindings: ProjectParameterBinding[],
  effectiveNodes: EffectiveTopologyNode[],
  moduleRegistry: ParameterModuleRegistry,
  sharedTip?: string
): PendingTopologyDraft[] {
  const bindingById = new Map(bindings.map((binding) => [binding.id, binding]));
  const nodesByLogicalId = new Map(effectiveNodes.map((node) => [node.logicalNodeId, node]));
  return drafts.flatMap((draft): PendingTopologyDraft[] => {
    if (draft.projectId !== projectId) return [];
    const candidateRevisionId = draft.candidateConfigRevisionId?.trim() || sharedTip || "";
    if (!candidateRevisionId) return [];

    if (draft.editSubjectKind === "node-enablement") {
      const logicalNodeId = draft.logicalNodeId?.trim();
      if (!logicalNodeId) return [];
      const node = nodesByLogicalId.get(logicalNodeId);
      const nodeLabel =
        draft.nodeLabel?.trim() ||
        (node
          ? nodeEnablementLabel({
              name: node.name,
              unitAddress: node.unitAddress,
              locator: node.locator
            })
          : logicalNodeId);
      return [
        {
          kind: "enablement",
          draftId: draft.id,
          candidateRevisionId,
          rawText:
            draft.sourceFormat === "json" && draft.sourceTarget
              ? draft.sourceTarget.sourceText
              : draft.targetValue,
          action: draft.action ?? "set",
          logicalNodeId,
          target:
            draft.action === "delete"
              ? "unstated"
              : draft.targetValue.includes("disabled")
                ? "force-disabled"
                : "force-enabled",
          writeTarget: {
            role: "overlay",
            propertyKey: "status",
            targetRef: nodeLabel
          },
          overlayFileId: "",
          overlayFileName: "",
          projectId,
          reason: draft.reason,
          nodeLabel,
          currentRawValue: draft.currentValue ?? node?.enablement?.rawStatus ?? null
        } satisfies PendingEnablementDraft & { kind: "enablement" }
      ];
    }

    const bindingId = draft.projectParameterBindingId;
    if (!bindingId) return [];
    const binding = bindingById.get(bindingId);
    if (!binding) return [];
    const parameterSpecId = (draft.parameterSpecId ?? binding.parameterSpecId).trim();
    if (!parameterSpecId) return [];
    const moduleAssignment = describeModuleAssignment(
      binding.moduleId,
      {
        driverModule: binding.driverModule,
        compatible: null,
        nodeType: binding.instanceName ? nodeTypeKeyForNode({ name: binding.instanceName }) : null
      },
      moduleRegistry
    );
    return [
        {
          kind: "binding",
          draftId: draft.id,
        parameterId: draft.parameterId,
        candidateRevisionId,
        rawText:
          draft.sourceFormat === "json" && draft.sourceTarget
            ? draft.sourceTarget.sourceText
            : draft.targetValue,
        action: draft.action ?? "set",
        parameterSpecId,
        projectParameterBindingId: bindingId,
          writeTarget: {
          role: draft.baseRevisionId ? "canonical-project-value-draft" : "overlay",
          propertyKey: binding.propertyKey,
          targetRef: binding.instanceName ?? binding.driverModule ?? undefined
        },
          overlayFileId: "",
          overlayFileName: "",
          sourceFormat: draft.sourceFormat,
          sourceTarget: draft.sourceTarget,
          baseRevisionId: draft.baseRevisionId,
          sourcePinId: draft.sourcePinId,
          candidateId: draft.candidateId,
          projectId,
        currentRawValue: draft.currentValue ?? binding.rawValue,
        displayName: binding.displayName,
        effectiveValue: binding.effectiveValue,
        reason: draft.reason,
        moduleName: moduleAssignment.moduleName
      }
    ];
  });
}

function resolveSharedWorkingTip(drafts: readonly TrayHydrationDraft[]): string | undefined {
  const tips = [
    ...new Set(
      drafts
        .map((draft) => draft.candidateConfigRevisionId?.trim())
        .filter((tip): tip is string => Boolean(tip))
    )
  ];
  return tips.length === 1 ? tips[0] : undefined;
}

async function loadWorkspace(
  projectId: string,
  topology: ParameterTopologyRepository,
  listConfigSets: (projectId: string) => Promise<Array<{ id: string; name: string }>>,
  preferredRevisionId: string | undefined,
  requestedConfigSetId: string | undefined,
  page: { offset: number; limit: number } | undefined,
  cancelled: () => boolean
): Promise<LoadState | undefined> {
  const configSets = await listConfigSets(projectId);
  if (cancelled()) return;
  const configSet = requestedConfigSetId ? configSets.find((set) => set.id === requestedConfigSetId) : pickConfigSet(configSets);
  if (!configSet) {
    return { kind: "empty", message: requestedConfigSetId ? "目标配置集不可用，请返回参数库重新选择。" : "该项目尚无参数配置，请联系项目管理员导入 DTS 文件。" };
  }

  const revisionKey = preferredRevisionId ?? "current";
  let effectiveTree;
  let managed;
  try {
    if (page && topology.getManagedPage) {
      managed = await topology.getManagedPage(projectId, configSet.id, revisionKey, page.offset, page.limit);
    }
    if (cancelled()) return;
    effectiveTree = managed?.tree ?? await topology.getTopology(projectId, configSet.id, revisionKey, "effective", { scope: "managed" });
  } catch (error) {
    const mapped = mapParameterTopologyError(error, "加载拓扑失败，请稍后重试。");
    if (mapped.kind === "api" && mapped.code === "NOT_FOUND") {
      return {
        kind: "empty",
        message: "项目配置尚未准备完成，请联系项目管理员检查已上传的 DTS 文件。"
      };
    }
    return {
      kind: "error",
      message: mapped.message,
      code: mapped.kind === "api" ? mapped.code : mapped.kind
    };
  }

  if (cancelled()) return;
  if (effectiveTree.view !== "effective" || effectiveTree.projectId !== projectId ||
    effectiveTree.configSetId !== configSet.id || !effectiveTree.revisionId ||
    (revisionKey !== "current" && effectiveTree.revisionId !== revisionKey)) {
    throw new Error("返回的设备树与当前项目配置修订不一致，请重试。");
  }
  const revisionId = effectiveTree.revisionId;
  const [bindings, mappingTasks] = await Promise.all([
    managed?.bindings ?? topology.listBindings(projectId, revisionId, true),
    topology.listMappingTasks(projectId, revisionId)
  ]);

  if (cancelled()) return;
  const revisionMappings = mappingTasks.filter((task) => task.configRevisionId === revisionId);
  const diagnostics = effectiveTree.diagnostics ?? [];
  // Deduplicate by code+message
  const seen = new Set<string>();
  const uniqueDiagnostics = filterProductWorkbenchDiagnostics(
    diagnostics.filter((item) => {
      const key = `${item.code ?? ""}:${item.message}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
  );

  return {
    kind: "ready",
    configSetId: configSet.id,
    revisionId,
    primaryDtsSource: effectiveTree.primaryDtsSource,
    status: effectiveTree.status,
    incompleteBase: Boolean(effectiveTree.incompleteBase),
    page: managed && page && managed.total > page.limit ? { ...page, total: managed.total } : undefined,
    effectiveNodes: effectiveTree.nodes,
    bindings,
    mappingTasks: revisionMappings,
    diagnostics: uniqueDiagnostics
  };
}

// Only overlapping reads for the same node in the same revision may share a request.
function createNodeEffectsLoader(
  repository: ParameterTopologyRepository, projectId: string, configSetId?: string, revisionId?: string
) {
  const pending = new Map<string, Promise<EffectiveTopologyEffect[]>>();
  return (logicalNodeId: string) => {
    if (!repository || !configSetId || !revisionId) return Promise.reject(new Error("尚未加载设备树修订。"));
    const existing = pending.get(logicalNodeId);
    if (existing) return existing;
    const request: Promise<EffectiveTopologyEffect[]> = repository.getTopology(projectId, configSetId, revisionId, "effective", { scope: "managed", logicalNodeId }).then(tree => {
      if (tree.view !== "effective" || tree.projectId !== projectId || tree.configSetId !== configSetId ||
        tree.revisionId !== revisionId || tree.nodes.length !== 1 || tree.nodes[0].logicalNodeId !== logicalNodeId) {
        throw new Error("配置来源与当前节点或修订不一致，请重试。");
      }
      return tree.nodes[0].effects;
    }).finally(() => { pending.delete(logicalNodeId); });
    pending.set(logicalNodeId, request);
    return request;
  };
}

const loadingWorkspace: LoadState = { kind: "loading" };
const loadingDrafts: DraftReadState = { kind: "loading" };

// A result belongs to one read and one retry. Never present an earlier owner's
// result as the new request's drafts, even for a single render.
function useDraftRead(read: () => Promise<readonly TrayHydrationDraft[]>, reload: number, retry: number) {
  const request = useMemo(() => ({ read, reload, retry }), [read, reload, retry]);
  const [result, setResult] = useState<{ request: typeof request; state: DraftReadState }>();
  useEffect(() => {
    let cancelled = false;
    void request.read().then((drafts) => {
      if (!cancelled) setResult({ request, state: { kind: "ready", drafts } });
    }).catch((error) => {
      if (!cancelled) setResult({ request, state: { kind: "error", message: presentError(error, "请稍后重试。") } });
    });
    return () => { cancelled = true; };
  }, [request]);
  const remove = (draftId: string) => setResult((current) => current?.state.kind === "ready"
    ? { ...current, state: { kind: "ready", drafts: current.state.drafts.filter((item) => item.id !== draftId) } }
    : current);
  return [result?.request === request ? result.state : loadingDrafts, remove] as const;
}

// A project switch drops the view's local state. Active writes must still
// exclude a second write when a user navigates A → B → A before settlement.
function useProjectMutations() {
  const locks = useRef(new Map<string, ProjectMutationLock>());
  const [snapshot, setSnapshot] = useState<ReadonlyMap<string, ProjectMutationLock>>(() => new Map());
  function acquire(projectId: string, kind: ProjectMutationKind) {
    if (locks.current.has(projectId)) return null;
    const token = Symbol(kind);
    locks.current.set(projectId, { kind, token });
    setSnapshot(new Map(locks.current));
    return token;
  }
  function release(projectId: string, kind: ProjectMutationKind, token: symbol) {
    const lock = locks.current.get(projectId);
    if (lock?.kind !== kind || lock.token !== token) return;
    locks.current.delete(projectId);
    setSnapshot(new Map(locks.current));
  }
  return { snapshot, acquire, release, lookup: (projectId: string) => locks.current.get(projectId) };
}

export function ApiProjectTopologyWorkspace(props: ApiProjectTopologyWorkspaceProps) {
  const mutations = useProjectMutations();
  return (
    <DesignProvider>
      <ProjectWorkspaceForConfigSet
        key={JSON.stringify([props.organizationId, props.projectId, props.requestedConfigSetId])}
        mutations={mutations}
        {...props} />
    </DesignProvider>
  );
}

function ProjectWorkspaceForConfigSet({
  mutations,
  projectId,
  organizationId,
  projectName,
  requestedBindingId,
  requestedConfigSetId,
  requestedFormat,
  notice,
  canEdit = true,
  layoutMode = "desktop",
  runtimeMode = "api",
  topologyRepository,
  reloadRepository,
  moduleRegistryRepository,
  parameterFileRepository,
  canonicalRepository,
  loadProjectParameters,
  listConfigSets,
  listDrafts,
  deleteDraft,
  listWorkflowAssignees,
  canManageRoles = false,
  submitBindingChanges,
  onNavigate = () => undefined
}: ApiProjectTopologyWorkspaceProps & { mutations: ReturnType<typeof useProjectMutations> }) {
  const repository = useMemo(
    () => topologyRepository ?? resolveParameterTopologyRepository(runtimeMode),
    [runtimeMode, topologyRepository]
  );
  const moduleRegistryRepo = useMemo(
    () =>
      moduleRegistryRepository ??
      (runtimeMode === "api" ? createHttpParameterModuleRegistryRepository() : null),
    [moduleRegistryRepository, runtimeMode]
  );
  const parameterFileRepo = useMemo(
    () => parameterFileRepository ?? resolveParameterFileRepository(runtimeMode),
    [parameterFileRepository, runtimeMode]
  );
  const [registryResult, setRegistryResult] = useState<{
    repository: ParameterModuleRegistryRepository; registry: ParameterModuleRegistry;
  }>();
  const moduleRegistry = registryResult && registryResult.repository === moduleRegistryRepo
    ? registryResult.registry : EMPTY_PARAMETER_MODULE_REGISTRY;
  const readConfigSets = useEffectEvent((id: string) =>
    listConfigSets ? listConfigSets(id) : resolveDtsStructuredRepository(runtimeMode).listConfigSets(id));
  const projectGenerationRef = useRef(0);
  useLayoutEffect(() => () => { projectGenerationRef.current += 1; }, []);
  const isCurrentProjectRequest = (requestProjectId: string, requestGeneration: number) =>
    projectId === requestProjectId && projectGenerationRef.current === requestGeneration;

  const [loadedWorkspace, setLoadedWorkspace] = useState<{ projectId: string; state: LoadState } | null>(null);
  const [workspaceRefresh, setWorkspaceRefresh] = useState<{
    request: object; error?: string;
  } | null>(null);
  const loadState: LoadState = loadedWorkspace?.projectId === projectId
    ? loadedWorkspace.state : loadingWorkspace;
  const [browse, setBrowse] = useState<{
    projectId: string; configSetId: string; revisionId: string; offset: number; limit: number; full: boolean;
  } | null>(null);
  const currentBrowse = browse?.projectId === projectId ? browse : null;
  const releaseBrowseRevision = (id: string) => {
    // A global filter remains global after leaving a draft. Re-resolve the current revision.
    setBrowse(current => current?.projectId !== id ? current :
      current.full ? { ...current, revisionId: "current" } : null);
  };
  const [detailWorkspace, setDetailWorkspace] = useState<typeof loadedWorkspace>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [reloadEligibility, setReloadEligibility] = useState<{
    workspace: NonNullable<typeof loadedWorkspace>;
    repository: NonNullable<typeof reloadRepository>;
    revisions: Map<string, string>;
  } | null>(null);
  useEffect(() => {
    if (!reloadRepository || loadedWorkspace?.projectId !== projectId || loadedWorkspace.state.kind !== "ready") return;
    if (loadedWorkspace.state.page && detailWorkspace !== loadedWorkspace) return;
    const bindings = loadedWorkspace.state.bindings;
    let generation = 0;
    const refresh = async (checkWorkspace: boolean) => {
      const request = ++generation;
      setReloadEligibility(null);
      try {
        const { items } = await reloadRepository.listCandidates(projectId);
        if (request !== generation) return;
        const revisions = new Map<string, string>();
        for (const candidate of items) {
          const revision = candidate.protectedReferencePin?.definitionRevisionId;
          if (candidate.projectId === projectId && candidate.debuggable && revision) revisions.set(candidate.bindingId, revision);
        }
        setReloadEligibility({ workspace: loadedWorkspace, repository: reloadRepository, revisions });
        if (checkWorkspace && bindings.some((binding) => revisions.has(binding.id) &&
          revisions.get(binding.id) !== (binding.effectiveRevisionId ?? binding.definitionRevisionId ?? binding.parameterSpecVersionId))) {
          setReloadToken((token) => token + 1);
        }
      } catch {
        // Candidate permission or network failures leave ordinary project browsing available.
      }
    };
    void refresh(false);
    const stop = watchReloadCandidateChanges(projectId, () => { void refresh(true); });
    return () => { generation += 1; stop(); };
  }, [projectId, loadedWorkspace, reloadRepository, detailWorkspace]);
  const [protectedJson, setProtectedJson] = useState<{
    projectId: string;
    state: "ready" | "error";
    bindings: ProjectParameterBinding[];
    message?: string;
    request: object;
  } | null>(null);
  const [draftsReloadToken, setDraftsReloadToken] = useState(0);
  const [preferredRevision, setPreferredRevision] = useState<{
    projectId: string;
    revisionId: string;
  } | null>(null);
  const preferredRevisionId =
    preferredRevision?.projectId === projectId ? preferredRevision.revisionId : undefined;
  const [pendingDrafts, setPendingDrafts] = useState<PendingTopologyDraft[]>([]);
  const pendingDraftsRef = useRef(pendingDrafts);
  useLayoutEffect(() => { pendingDraftsRef.current = pendingDrafts; }, [pendingDrafts]);
  const [submitSuccessNotice, setSubmitSuccessNotice] = useState<string | null>(null);
  const [partialSubmitError, setPartialSubmitError] = useState<string | null>(null);
  const [valueDraftRetryToken, setValueDraftRetryToken] = useState(0);
  const [enablementDraftRetryToken, setEnablementDraftRetryToken] = useState(0);
  const readValueDrafts = useCallback(async () =>
    loadProjectParameters?.(projectId).drafts ?? listDrafts?.(projectId) ?? [],
    [loadProjectParameters, listDrafts, projectId]);
  const readEnablementDrafts = useCallback(async () => repository.listNodeEnablementDrafts(projectId),
    [repository, projectId]);
  const [valueDraftRead, removeValueDraft] = useDraftRead(readValueDrafts, draftsReloadToken, valueDraftRetryToken);
  const [enablementDraftRead, removeEnablementDraft] = useDraftRead(readEnablementDrafts, draftsReloadToken, enablementDraftRetryToken);
  const serverDrafts = useMemo(() => [
    ...(valueDraftRead.kind === "ready" ? valueDraftRead.drafts : []),
    ...(enablementDraftRead.kind === "ready" ? enablementDraftRead.drafts : [])
  ], [valueDraftRead, enablementDraftRead]);
  const removeCachedServerDraft = (draftId: string) => {
    removeValueDraft(draftId);
    removeEnablementDraft(draftId);
  };
  const [selectedDraftBindingIds, setSelectedDraftBindingIds] = useState<Set<string>>(new Set());
  const [activeFormatTab, setActiveFormatTab] = useState<"dts" | "json">(requestedFormat ?? "dts");
  const [editRequest, setEditRequest] = useState<{ bindingId: string; token: number } | null>(null);
  const pendingFormatFocus = useRef<"dts" | "json" | null>(null);
  useEffect(() => {
    if (!pendingFormatFocus.current) return;
    document.getElementById(`format-tab-${pendingFormatFocus.current}`)?.focus();
    pendingFormatFocus.current = null;
  }, [activeFormatTab]);
  const [enablementDialogTarget, setEnablementDialogTarget] = useState<{
    logicalNodeId: string;
    nodeLabel: string;
    enablement: TopologyNodeEnablement;
  } | null>(null);
  const [enablementDialogBusy, setEnablementDialogBusy] = useState(false);
  const [enablementDialogError, setEnablementDialogError] = useState<string | null>(null);
  const projectDrafts = useMemo(() => pendingDrafts.filter((draft) => draft.projectId === projectId),
    [pendingDrafts, projectId]);
  const hasProjectDrafts = projectDrafts.length > 0;
  const projectMutationKind = mutations.snapshot.get(projectId)?.kind ?? null;
  const { acquire: acquireProjectMutation, release: releaseProjectMutation } = mutations;

  const [previousFormat, setPreviousFormat] = useState(requestedFormat);
  if (previousFormat !== requestedFormat) {
    setPreviousFormat(requestedFormat);
    setActiveFormatTab(requestedFormat ?? "dts");
  }

  useEffect(() => {
    // Resolve shared draft tips against the entire revision, never just the visible bindings.
    if (loadState.kind !== "ready" || loadState.page || !serverDrafts.length) return;
    const logicalNodeIds = new Set(loadState.effectiveNodes.map((node) => node.logicalNodeId));
    const bindingIds = new Set(loadState.bindings.map((binding) => binding.id));
    const bindingDrafts = serverDrafts.filter(
      (draft) =>
        draft.projectId === projectId &&
        ((draft.projectParameterBindingId && bindingIds.has(draft.projectParameterBindingId)) ||
          (draft.editSubjectKind === "node-enablement" && draft.logicalNodeId && logicalNodeIds.has(draft.logicalNodeId)))
    );
    if (bindingDrafts.length === 0) return;

    const existing = pendingDraftsRef.current.filter((draft) => draft.projectId === projectId);
    const existingIds = new Set(existing.map((draft) => draft.draftId));
    const missingDrafts = bindingDrafts.filter((draft) => !existingIds.has(draft.id));
    if (missingDrafts.length === 0) return;
    const sharedTip = resolveSharedWorkingTip(bindingDrafts);
    if (existing.length === 0 && sharedTip && loadState.revisionId !== sharedTip) {
      setPreferredRevision({ projectId, revisionId: sharedTip });
      return;
    }

    const hydrated = mapServerDraftsToPending(
      projectId,
      missingDrafts,
      loadState.bindings,
      loadState.effectiveNodes,
      moduleRegistry,
      sharedTip
    );
    setPendingDrafts((current) => {
      const ids = new Set(current.map((draft) => draft.draftId));
      return [...current, ...hydrated.filter((draft) => !ids.has(draft.draftId))];
    });
    // WYSIWYG submission: hydrated drafts start fully checked.
    const hydratedBindingIds = hydrated
      .filter((draft) => draft.kind === "binding")
      .map((draft) => (draft.kind === "binding" ? draft.projectParameterBindingId : ""));
    if (hydratedBindingIds.length > 0) {
      setSelectedDraftBindingIds((selected) => new Set([...selected, ...hydratedBindingIds]));
    }
  }, [loadState, moduleRegistry, projectId, serverDrafts]);

  const candidatesRequest = useMemo(() => hasProjectDrafts && listWorkflowAssignees
    ? () => listWorkflowAssignees(projectId) : null, [hasProjectDrafts, listWorkflowAssignees, projectId]);
  const [candidatesResult, setCandidatesResult] = useState<{
    request: typeof candidatesRequest; candidates?: WorkflowAssigneeCandidates; error?: string;
  }>();
  const workflowCandidates = candidatesResult?.request === candidatesRequest ? candidatesResult.candidates ?? null : null;
  const workflowCandidatesError = hasProjectDrafts && !listWorkflowAssignees
    ? "正式提交入口未配置项目角色候选人，已阻止提交。"
    : candidatesResult?.request === candidatesRequest ? candidatesResult.error ?? null : null;
  useEffect(() => {
    if (!candidatesRequest) return;
    let cancelled = false;
    void candidatesRequest().then((candidates) => {
      if (!cancelled) setCandidatesResult({ request: candidatesRequest, candidates });
    }).catch((error: unknown) => {
      if (!cancelled) setCandidatesResult({
        request: candidatesRequest, error: presentError(error, "无法加载项目角色候选人，请稍后重试。")
      });
    });
    return () => { cancelled = true; };
  }, [candidatesRequest]);

  const usePages = Boolean(repository?.getManagedPage && runtimeMode === "api" &&
    !preferredRevisionId && !requestedBindingId && requestedFormat !== "json" && activeFormatTab !== "json" && !currentBrowse?.full);

  const workspaceRequest = useMemo(() => ({
    projectId, preferredRevisionId, repository, runtimeMode, reloadToken, requestedConfigSetId, currentBrowse, usePages
  }), [projectId, preferredRevisionId, repository, runtimeMode, reloadToken, requestedConfigSetId, currentBrowse, usePages]);

  useEffect(() => {
    const { projectId, preferredRevisionId, repository, requestedConfigSetId, currentBrowse, usePages } = workspaceRequest;
    const setLoadState = (state: LoadState) => {
      const authorizationFailure = state.kind === "error" && (state.code === "FORBIDDEN" || state.code === "UNAUTHENTICATED");
      setLoadedWorkspace((current) => current?.projectId === projectId && current.state.kind === "ready" && state.kind !== "ready" && !authorizationFailure
        ? current : { projectId, state });
      setWorkspaceRefresh({ request: workspaceRequest,
        ...(state.kind === "error" || state.kind === "empty" ? { error: state.message } : {}) });
    };
    if (!repository) {
      setLoadState({
        kind: "error",
        message: "参数服务尚未就绪，请稍后重试。"
      });
      return undefined;
    }

    let cancelled = false;
    // Strict Mode can dispose the first effect before the workspace starts.
    void Promise.resolve().then(() => cancelled ? undefined
      : loadWorkspace(projectId, repository, readConfigSets,
        preferredRevisionId ?? currentBrowse?.revisionId, requestedConfigSetId ?? currentBrowse?.configSetId,
        usePages ? { offset: currentBrowse?.offset ?? 0, limit: currentBrowse?.limit ?? 200 } : undefined, () => cancelled))
      .then((next) => {
        if (!cancelled && next) setLoadState(next);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const mapped = mapParameterTopologyError(error, "加载拓扑失败，请稍后重试。");
        setLoadState({
          kind: "error",
          message: mapped.message,
          code: mapped.kind === "api" ? mapped.code : mapped.kind
        });
      });

    return () => {
      cancelled = true;
    };
  }, [workspaceRequest]);

  const dtsBindingCount = useMemo(() => loadState.kind === "ready"
    ? loadState.page?.total ?? loadState.bindings.reduce((count, binding) =>
      count + Number(binding.effectiveValue.kind !== "json"), 0) : 0, [loadState]);
  const needsProjectJson = Boolean(requestedBindingId) || protectedJson?.projectId === projectId ||
    loadState.kind === "empty" ||
    (loadState.kind === "error" && loadState.code !== "FORBIDDEN" && loadState.code !== "UNAUTHENTICATED" &&
      Boolean(loadProjectParameters || canonicalRepository?.listProtectedProjectBindings)) ||
    (loadState.kind === "ready" && (activeFormatTab === "json" || dtsBindingCount === 0));

  const jsonRequest = useMemo(() => needsProjectJson
    ? { canonicalRepository, projectId, reloadToken, loadProjectParameters } : null,
    [canonicalRepository, projectId, reloadToken, loadProjectParameters, needsProjectJson]);
  useEffect(() => {
    if (!jsonRequest) return;
    let cancelled = false;
    const { projectId, canonicalRepository, loadProjectParameters } = jsonRequest;
    const read = canonicalRepository?.listProtectedProjectBindings;
    const request = Promise.resolve().then(() => {
      if (cancelled) return;
      if (loadProjectParameters) return loadProjectParameters(projectId).bindings;
      if (!read) throw new Error("当前未配置受保护项目 JSON 绑定读取能力");
      return read(projectId);
    });
    request.then((response) => {
      if (cancelled || !response) return;
      setProtectedJson({ projectId, request: jsonRequest, state: "ready", bindings: response.items
        .filter((binding) => binding.projectId === projectId && binding.effectiveValue.kind === "json")
        // The protected DTO marks JSON arrays readonly; the existing adapter only copies fields.
        .map((binding) => bindingFromDto(binding as Parameters<typeof bindingFromDto>[0])) });
    }).catch((error: unknown) => {
      if (cancelled) return;
      const message = presentError(error, "加载项目 JSON 参数失败，请稍后重试。");
      const mapped = mapParameterTopologyError(error);
      const authorizationFailure = mapped.kind === "api" && (mapped.code === "FORBIDDEN" || mapped.code === "UNAUTHENTICATED");
      setProtectedJson((current) => current?.projectId === projectId && current.state === "ready" && !authorizationFailure
        ? { ...current, request: jsonRequest, message }
        : { projectId, request: jsonRequest, state: "error", bindings: [], message });
    });
    return () => { cancelled = true; };
  }, [jsonRequest]);

  const refreshProjectParameters = (id: string) => {
    void loadProjectParameters?.(id, { force: true }).settled;
  };
  const retryWorkspace = () => {
    if (!usePages || needsProjectJson) refreshProjectParameters(projectId);
    setReloadToken((token) => token + 1);
  };

  const jsonRefreshing = Boolean(jsonRequest && protectedJson?.request !== jsonRequest);
  const jsonState = jsonRefreshing && protectedJson?.state !== "ready" ? null : protectedJson;
  const legacyBindings = !canonicalRepository && loadState.kind === "ready" ? loadState.bindings : undefined;
  const jsonBindings = useMemo(
    () => jsonState?.state === "ready" ? jsonState.bindings
      : legacyBindings?.filter((binding) => binding.effectiveValue.kind === "json") ?? [],
    [jsonState, legacyBindings]
  );

  useEffect(() => {
    if (!moduleRegistryRepo) return;
    let cancelled = false;
    moduleRegistryRepo
      .getRegistry()
      .then((registry) => {
        if (!cancelled) setRegistryResult({ repository: moduleRegistryRepo, registry });
      })
      .catch(() => {
        // Graceful degradation: fall back to driver-based grouping.
        if (!cancelled) setRegistryResult({ repository: moduleRegistryRepo, registry: EMPTY_PARAMETER_MODULE_REGISTRY });
      });
    return () => {
      cancelled = true;
    };
  }, [moduleRegistryRepo, reloadToken]);

  const handleValidateEdit = async (input: BindingEditInput): Promise<BindingEditValidation> => {
    const activeMutationLock = mutations.lookup(projectId);
    const activeMutation = activeMutationLock?.kind ?? null;
    if (activeMutation) {
      return {
        valid: false,
        diagnostics: [
          {
            message: "该项目正在保存或提交变更，请完成后再保存草稿。",
            code: "PROJECT_MUTATION_IN_PROGRESS"
          }
        ]
      };
    }
    if (!repository || loadState.kind !== "ready") {
      return {
        valid: false,
        diagnostics: [{ message: "拓扑尚未就绪，无法提交编辑。", code: "TOPOLOGY_NOT_READY" }]
      };
    }

    const binding = loadState.bindings.find((item) => item.id === input.bindingId);
    if (!binding) {
      return {
        valid: false,
        diagnostics: [{ message: "绑定不存在。", code: "BINDING_NOT_FOUND" }]
      };
    }

    let targetValue;
    let sourceTarget: { format: "json"; sourceText: string } | undefined;
    if (input.action === "delete") {
      // A tombstone has no target value. The server owns deletion semantics;
      // this request only creates the reviewable draft.
    } else if (binding.effectiveValue.kind === "json") {
      sourceTarget = { format: "json", sourceText: input.rawValue };
    } else {
      try {
        targetValue = parseDtsValue(binding.propertyKey, input.rawValue).value;
      } catch (error) {
        return {
          valid: false,
          diagnostics: [
            {
              message: error instanceof Error ? error.message : "无法解析 DTS 值。",
              code: "DTS_VALUE_PARSE"
            }
          ]
        };
      }
    }

    const requestProjectId = projectId;
    const requestGeneration = projectGenerationRef.current;
    if (!isCurrentProjectRequest(requestProjectId, requestGeneration)) {
      return {
        valid: false,
        diagnostics: [{ message: "项目已切换，已忽略上一项目的草稿请求。", code: "PROJECT_CHANGED" }]
      };
    }
    const mutationToken = acquireProjectMutation(requestProjectId, "draft");
    if (!mutationToken) {
      return {
        valid: false,
        diagnostics: [
          {
            message: "该项目正在处理其他变更，请稍后再保存草稿。",
            code: "PROJECT_MUTATION_IN_PROGRESS"
          }
        ]
      };
    }

    try {
      const draft = await repository.createBindingDraft(requestProjectId, input.bindingId, {
        baseRevisionId: loadState.revisionId,
        ...(input.action === "delete"
          ? { action: "delete" as const }
          : sourceTarget
            ? { sourceTarget }
            : { targetValue }),
        reason: input.reason
      });
      refreshProjectParameters(requestProjectId);
      if (!isCurrentProjectRequest(requestProjectId, requestGeneration)) {
        return {
          valid: false,
          diagnostics: [{ message: "项目已切换，已忽略上一项目的草稿响应。", code: "PROJECT_CHANGED" }]
        };
      }
      const canonicalDraft = draft.writeTarget.role.startsWith("canonical-project-value");
      setPendingDrafts((current) => {
        if (!isCurrentProjectRequest(requestProjectId, requestGeneration)) return current;
        const tip = draft.workingCandidateRevisionId ?? draft.candidateRevisionId;
        const previousDraft = current.find(
          (item) =>
            item.kind === "binding" &&
            item.projectId === requestProjectId &&
            item.projectParameterBindingId === draft.projectParameterBindingId
        );
        const moduleAssignment = describeModuleAssignment(
          binding.moduleId,
          {
            driverModule: binding.driverModule,
            compatible: null,
            nodeType: binding.instanceName ? nodeTypeKeyForNode({ name: binding.instanceName }) : null
          },
          moduleRegistry
        );
        const nextDraft: PendingTopologyDraft = {
          kind: "binding",
          ...draft,
          ...(sourceTarget ? { sourceFormat: "json" as const,sourceTarget,rawText: sourceTarget.sourceText } : {}),
          ...(canonicalDraft ? { writeTarget: { ...draft.writeTarget,propertyKey: binding.propertyKey } } : {}),
          candidateRevisionId: tip,
          projectId: requestProjectId,
          currentRawValue: previousDraft?.kind === "binding"
            ? previousDraft.currentRawValue
            : binding.rawValue,
          effectiveValue: binding.effectiveValue,
          displayName: binding.displayName,
          reason: input.reason,
          moduleName: previousDraft?.kind === "binding"
            ? previousDraft.moduleName
            : moduleAssignment.moduleName
        };
        const withoutBinding = current.filter(
          (item) =>
            !(
              item.kind === "binding" &&
              item.projectId === requestProjectId &&
              item.projectParameterBindingId === draft.projectParameterBindingId
            )
        );
        const aligned = withoutBinding.map((item) =>
          !canonicalDraft && item.projectId === requestProjectId ? { ...item, candidateRevisionId: tip } : item
        );
        return [...aligned, nextDraft];
      });
      if (!isCurrentProjectRequest(requestProjectId, requestGeneration)) {
        return {
          valid: false,
          diagnostics: [{ message: "项目已切换，已忽略上一项目的草稿响应。", code: "PROJECT_CHANGED" }]
        };
      }
      // WYSIWYG submission: new drafts join the checked submit scope by default.
      setSelectedDraftBindingIds((selected) =>
        selected.has(draft.projectParameterBindingId)
          ? selected
          : new Set([...selected, draft.projectParameterBindingId])
      );
      setSubmitSuccessNotice(null);
      setPreferredRevision({ projectId: requestProjectId, revisionId: draft.workingCandidateRevisionId ?? draft.candidateRevisionId });
      if (!canonicalDraft) setDraftsReloadToken((token) => token + 1);
      if (!isCurrentProjectRequest(requestProjectId, requestGeneration)) {
        return {
          valid: false,
          diagnostics: [{ message: "项目已切换，已忽略上一项目的草稿响应。", code: "PROJECT_CHANGED" }]
        };
      }
      setReloadToken((token) => token + 1);
      return { valid: true, diagnostics: [] };
    } catch (error) {
      if (!isCurrentProjectRequest(requestProjectId, requestGeneration)) {
        return {
          valid: false,
          diagnostics: [{ message: "项目已切换，已忽略上一项目的草稿错误。", code: "PROJECT_CHANGED" }]
        };
      }
      const mapped: ParameterTopologyMappedError = mapParameterTopologyError(
        error,
        "保存参数绑定草稿失败，请检查后重试。"
      );
      if (mapped.kind === "diagnostics") {
        const diagnostics =
          mapped.diagnostics.length > 0
            ? mapped.diagnostics
            : [{ message: mapped.message, code: "VALIDATION_FAILED" }];
        return { valid: false, diagnostics };
      }
      if (mapped.kind === "stale-revision") {
        return {
          valid: false,
          diagnostics: [
            {
              message: mapped.message,
              code: "STALE_REVISION",
              guidance: "请刷新拓扑后基于最新修订重新编辑。"
            }
          ]
        };
      }
      return {
        valid: false,
        diagnostics: [{ message: mapped.message, code: mapped.kind === "api" ? mapped.code : mapped.kind }]
      };
    } finally {
      releaseProjectMutation(requestProjectId, "draft", mutationToken);
    }
  };

  const measuredStatusSpelling = useMemo(() => {
    if (loadState.kind !== "ready") return "ok" as const;
    return measureStatusSpelling(
      loadState.effectiveNodes.map((node) => node.enablement?.rawStatus ?? null)
    );
  }, [loadState]);

  const handleOpenNodeEnablement = useCallback((logicalNodeId: string) => {
    if (loadState.kind !== "ready") return;
    const node = loadState.effectiveNodes.find((item) => item.logicalNodeId === logicalNodeId);
    if (!node) return;
    setEnablementDialogError(null);
    setEnablementDialogTarget({
      logicalNodeId,
      nodeLabel: nodeEnablementLabel({
        name: node.name,
        unitAddress: node.unitAddress,
        locator: node.locator
      }),
      enablement: node.enablement ?? {
        selfEnabled: true,
        override: "unstated",
        rawStatus: null,
        rawToken: null,
        reachable: true,
        blockingAncestorId: null,
        blockingAncestorLabel: null
      }
    });
  }, [loadState]);

  const handleCreateEnablementDraft = async (input: {
    target: "force-enabled" | "force-disabled" | "unstated";
    reason: string;
    acknowledgeNonstandard?: boolean;
    spellingOverride?: "ok" | "okay";
  }) => {
    const activeMutationLock = mutations.lookup(projectId);
    const activeMutation = activeMutationLock?.kind ?? null;
    if (activeMutation) {
      setEnablementDialogError("该项目正在保存或提交变更，请完成后再保存草稿。");
      return;
    }
    if (!repository || loadState.kind !== "ready" || !enablementDialogTarget) {
      setEnablementDialogError("拓扑尚未就绪，无法提交编辑。");
      return;
    }

    const requestProjectId = projectId;
    const requestGeneration = projectGenerationRef.current;
    const { logicalNodeId, nodeLabel } = enablementDialogTarget;
    if (!isCurrentProjectRequest(requestProjectId, requestGeneration)) {
      setEnablementDialogError("项目已切换，已忽略上一项目的草稿请求。");
      return;
    }
    const mutationToken = acquireProjectMutation(requestProjectId, "draft");
    if (!mutationToken) {
      setEnablementDialogError("该项目正在处理其他变更，请稍后再保存草稿。");
      return;
    }

    setEnablementDialogBusy(true);
    setEnablementDialogError(null);
    try {
      const draft = await repository.createNodeEnablementDraft(requestProjectId, {
        logicalNodeId,
        baseRevisionId: loadState.revisionId,
        target: input.target,
        reason: input.reason,
        acknowledgeNonstandard: input.acknowledgeNonstandard,
        spellingOverride: input.spellingOverride
      });
      refreshProjectParameters(requestProjectId);
      if (!isCurrentProjectRequest(requestProjectId, requestGeneration)) return;

      setPendingDrafts((current) => {
        if (!isCurrentProjectRequest(requestProjectId, requestGeneration)) return current;
        const tip = draft.workingCandidateRevisionId ?? draft.candidateRevisionId;
        const previousDraft = current.find(
          (item) =>
            item.kind === "enablement" &&
            item.projectId === requestProjectId &&
            item.logicalNodeId === draft.logicalNodeId
        );
        const nextDraft: PendingTopologyDraft = {
          kind: "enablement",
          ...draft,
          candidateRevisionId: tip,
          projectId: requestProjectId,
          reason: input.reason,
          nodeLabel,
          currentRawValue:
            previousDraft?.kind === "enablement"
              ? previousDraft.currentRawValue
              : draft.previousRaw ?? enablementDialogTarget.enablement.rawStatus
        };
        const withoutNode = current.filter(
          (item) =>
            !(
              item.kind === "enablement" &&
              item.projectId === requestProjectId &&
              item.logicalNodeId === draft.logicalNodeId
            )
        );
        const aligned = withoutNode.map((item) =>
          item.projectId === requestProjectId ? { ...item, candidateRevisionId: tip } : item
        );
        return [...aligned, nextDraft];
      });
      if (!isCurrentProjectRequest(requestProjectId, requestGeneration)) return;
      setSubmitSuccessNotice(null);
      setPreferredRevision({ projectId: requestProjectId, revisionId: draft.workingCandidateRevisionId ?? draft.candidateRevisionId });
      if (!isCurrentProjectRequest(requestProjectId, requestGeneration)) return;
      setReloadToken((token) => token + 1);
      setDraftsReloadToken((token) => token + 1);
      setEnablementDialogTarget(null);
    } catch (error) {
      if (!isCurrentProjectRequest(requestProjectId, requestGeneration)) return;
      const mapped: ParameterTopologyMappedError = mapParameterTopologyError(
        error,
        "保存节点使能草稿失败，请检查后重试。"
      );
      setEnablementDialogError(mapped.message);
    } finally {
      releaseProjectMutation(requestProjectId, "draft", mutationToken);
      if (isCurrentProjectRequest(requestProjectId, requestGeneration)) {
        setEnablementDialogBusy(false);
      }
    }
  };

  const handleRemoveDraft = async (draftId: string) => {
    const requestProjectId = projectId;
    const requestGeneration = projectGenerationRef.current;
    const resolveDeleteDraft = deleteDraft;
    if (!resolveDeleteDraft) {
      throw new Error("草稿删除入口未配置，无法移除服务端草稿。");
    }
    const mutationToken = acquireProjectMutation(requestProjectId, "draft");
    if (!mutationToken) {
      throw new Error("该项目正在处理其他变更，请稍后再移除草稿。");
    }
    try {
      await resolveDeleteDraft(draftId);
      refreshProjectParameters(requestProjectId);
      if (!isCurrentProjectRequest(requestProjectId, requestGeneration)) return;
      const removed = pendingDraftsRef.current.find((draft) => draft.draftId === draftId);
      const remaining = pendingDraftsRef.current.filter((draft) => draft.draftId !== draftId);
      setPendingDrafts(remaining);
      // Keep the cached server list consistent so hydrate never revives a deleted draft.
      removeCachedServerDraft(draftId);
      if (removed?.kind === "binding") {
        setSelectedDraftBindingIds((selected) => {
          if (!selected.has(removed.projectParameterBindingId)) return selected;
          const next = new Set(selected);
          next.delete(removed.projectParameterBindingId);
          return next;
        });
      }
      if (!remaining.some((draft) => draft.projectId === requestProjectId)) {
        releaseBrowseRevision(requestProjectId);
        setPreferredRevision((preferred) =>
          preferred?.projectId === requestProjectId ? null : preferred
        );
      }
      setDraftsReloadToken((token) => token + 1);
      setReloadToken((token) => token + 1);
    } catch (error) {
      if (!isCurrentProjectRequest(requestProjectId, requestGeneration)) return;
      const mapped = mapParameterTopologyError(error, "移除草稿失败，请稍后重试。");
      throw new Error(`移除草稿失败：${mapped.message}`);
    } finally {
      releaseProjectMutation(requestProjectId, "draft", mutationToken);
    }
  };

  const handleSubmitBindingChanges = submitBindingChanges
    ? async (input: SubmitParameterChangesInput) => {
      const submittingProjectId = input.projectId;
        const mutationToken = acquireProjectMutation(submittingProjectId, "submit");
        if (!mutationToken) {
          return { notification: "该项目正在保存或提交变更，请完成后再提交审核。" };
        }
        const requestGeneration = projectGenerationRef.current;
        try {
          const result = await submitBindingChanges(input);
          const failed = Boolean(result && "notification" in result);
          if (!failed && isCurrentProjectRequest(submittingProjectId, requestGeneration)) {
            // Submitted drafts are consumed server-side: clear them locally so the
            // tray empties and a consumed draftId can never be submitted again.
            const submittedDraftIds = new Set(
              input.items.map((item) => ("draftId" in item ? item.draftId : null)).filter(Boolean)
            );
            const remaining = pendingDraftsRef.current.filter(
              (draft) =>
                !(draft.projectId === submittingProjectId && submittedDraftIds.has(draft.draftId))
            );
            const remainingBindingIds = new Set(
              remaining
                .filter((draft) => draft.kind === "binding" && draft.projectId === submittingProjectId)
                .map((draft) => (draft.kind === "binding" ? draft.projectParameterBindingId : ""))
            );
            setPendingDrafts(remaining);
            setSelectedDraftBindingIds((selected) => {
              const next = new Set([...selected].filter((id) => remainingBindingIds.has(id)));
              return next.size === selected.size ? selected : next;
            });
            if (!remaining.some((draft) => draft.projectId === submittingProjectId)) {
              releaseBrowseRevision(submittingProjectId);
              setPreferredRevision((preferred) =>
                preferred?.projectId === submittingProjectId ? null : preferred
              );
            }
            setSubmitSuccessNotice(`已提交正式审核（${submittedDraftIds.size} 项），后续阶段将在审核队列中按角色推进。`);
            // Refresh drafts + topology so table badges and revision leave the consumed candidate.
            setDraftsReloadToken((token) => token + 1);
            setReloadToken((token) => token + 1);
          }
          return result;
        } finally {
          releaseProjectMutation(submittingProjectId, "submit", mutationToken);
        }
      }
    : undefined;

  const submitProjectValueDraft = canonicalRepository?.submitProjectValueDraft;
  const handleSubmitCanonicalDrafts = submitProjectValueDraft
    ? async (input: { projectId: string; draftIds: string[]; assignedToUserId?: string | null }) => {
        const requestGeneration = projectGenerationRef.current;
        const mutationToken = acquireProjectMutation(input.projectId, "submit");
        if (!mutationToken) {
          return { notification: "该项目正在保存或提交变更，请完成后再提交审核。" };
        }
        let submittedCount = 0;
        if (isCurrentProjectRequest(input.projectId, requestGeneration)) setPartialSubmitError(null);
        try {
          const submittedDrafts = pendingDraftsRef.current.filter((draft) =>
            input.draftIds.includes(draft.draftId)
          );
          if (submittedDrafts.some((draft) => draft.kind !== "binding")) {
            return {
              notification: mixedDraftOwnerMessage
            };
          }
          const catalog = await canonicalRepository.getCatalog();
          const catalogReleaseId = catalog.item?.catalogReleaseId;
          if (!catalogReleaseId) {
            return { notification: "当前参数规范版本不可用，暂时无法提交软件审核，请稍后重试。" };
          }
          for (const draftId of input.draftIds) {
            await submitProjectValueDraft(
              input.projectId,
              draftId,
              { assignedToUserId: input.assignedToUserId ?? null },
              {
                catalogReleaseId,
                idempotencyKey:
                  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
                    ? crypto.randomUUID()
                    : `draft-${Date.now()}-${draftId}`
              }
            );
            submittedCount += 1;
            // Preserve the server draft for rejection/withdrawal, but remove
            // each successful submission from the editable tray, even if a
            // later submission in this batch fails.
            if (isCurrentProjectRequest(input.projectId, requestGeneration)) {
              setPendingDrafts((current) => current.filter((draft) =>
                draft.projectId !== input.projectId || draft.draftId !== draftId
              ));
              removeCachedServerDraft(draftId);
              const submittedDraft = submittedDrafts.find((draft) => draft.draftId === draftId);
              if (submittedDraft?.kind === "binding") {
                setSelectedDraftBindingIds((current) => new Set(
                  [...current].filter((id) => id !== submittedDraft.projectParameterBindingId)
                ));
              }
            }
          }
          if (isCurrentProjectRequest(input.projectId, requestGeneration)) {
            setSubmitSuccessNotice(`已提交软件审核（${input.draftIds.length} 项），可在我的提交查看进度。`);
          }
        } catch (error) {
          const message = presentError(error, "提交软件审核失败，请稍后重试。");
          if (submittedCount > 0) {
            // Successful items changed the tray signature; the project owns this batch's failure feedback.
            const notification = `已提交 ${submittedCount} 项；其余草稿提交失败：${message}`;
            if (isCurrentProjectRequest(input.projectId, requestGeneration)) setPartialSubmitError(notification);
            return { notification, alreadyNotified: true };
          }
          return { notification: message };
        } finally {
          if (submittedCount > 0) refreshProjectParameters(input.projectId);
          releaseProjectMutation(input.projectId, "submit", mutationToken);
        }
        return undefined;
      }
    : undefined;

  const effectiveRows = useMemo(() => {
    if (loadState.kind !== "ready") return [];
    return buildDtsWorkbenchRows({
      projectId,
      configRevisionId: loadState.revisionId,
      view: "effective",
      bindings: loadState.bindings,
      effectiveNodes: loadState.effectiveNodes,
      mappingTasks: loadState.mappingTasks,
      moduleRegistry
    }).filter(row => row.usesDriverDefault
      ? row.topologyNodeId && (!row.nodeEnablement || (row.nodeEnablement.selfEnabled && row.nodeEnablement.reachable))
      : row.effects.length > 0);
  }, [loadState, projectId, moduleRegistry]);

  // Selection is owned by the semantic workbench. These stable seams allow the
  // API coordinator to add side effects later without changing row identity.
  const handleSelectBinding = useCallback(() => {
    if (loadedWorkspace?.state.kind === "ready" && loadedWorkspace.state.page) setDetailWorkspace(loadedWorkspace);
  }, [loadedWorkspace]);
  const handleEditBinding = useCallback((_bindingId: string) => undefined, []);

  const configSetId = loadState.kind === "ready" ? loadState.configSetId : undefined;
  const revisionId = loadState.kind === "ready" ? loadState.revisionId : undefined;
  const loadNodeEffects = useMemo(() => createNodeEffectsLoader(repository, projectId, configSetId, revisionId),
    [repository, projectId, configSetId, revisionId]);

  const loadBindingHistory = useCallback(
    (bindingId: string) => {
      if (!repository?.listBindingHistory) {
        return Promise.reject(new Error("canonical binding history repository unavailable"));
      }
      return repository.listBindingHistory(projectId, bindingId);
    },
    [projectId, repository]
  );

  const loadBindingCompare = useCallback(
    (bindingId: string) => {
      if (!repository?.listBindingCompare) {
        return Promise.reject(new Error("canonical binding compare repository unavailable"));
      }
      return repository.listBindingCompare(projectId, bindingId);
    },
    [projectId, repository]
  );

  const loadParameterSpec = useCallback(
    (definitionId: string, effectiveRevisionId: string, propertyKey: string) => {
      if (canonicalRepository?.getDefinitionRevision) {
        return loadCanonicalDtsDefinitionDetail(canonicalRepository, {
          definitionId,
          revisionId: effectiveRevisionId,
          propertyKey
        });
      }
      return Promise.reject(new Error("canonical definition repository unavailable"));
    },
    [canonicalRepository]
  );

  const loadLatestParameterSpec = useCallback((definitionId: string, propertyKey: string) => {
    if (!canonicalRepository?.getDefinition) return Promise.reject(new Error("canonical definition repository unavailable"));
    return loadCurrentCanonicalDtsDefinitionDetail(canonicalRepository, { definitionId, propertyKey });
  }, [canonicalRepository]);

  const primaryDtsSource = loadState.kind === "ready" ? loadState.primaryDtsSource : undefined;
  const loadPrimaryDtsSource = useCallback(async (sourceFileName?: string, source?: EffectiveTopologyEffect["source"]) => {
    const target = sourceFileName ? source : primaryDtsSource;
    if (!target) {
      throw new Error(sourceFileName ? "当前配置修订没有此参数的已核实来源文件。" : "当前配置修订未记录唯一可读取的项目 DTS 入口。");
    }
    const downloaded = await parameterFileRepo.downloadVersion(projectId, target.fileId, target.fileVersionId);
    return {
      fileName: target.sourceName,
      versionNumber: sourceFileName ? undefined : primaryDtsSource?.versionNumber,
      text: new TextDecoder().decode(downloaded.bytes),
      originalFile: new Blob([new Uint8Array(downloaded.bytes)], { type: downloaded.contentType })
    };
  }, [parameterFileRepo, projectId, primaryDtsSource]);

  const loadPrimaryJsonSource = useCallback(async (): Promise<PrimaryJsonSource> => {
    const files = await parameterFileRepo.listFiles(projectId);
    const file = selectPrimaryProjectJsonFile(projectId, files);
    if (!file?.currentVersionId || file.currentVersionNumber == null) {
      throw new Error("未找到可读取的项目 JSON 源文件，请联系项目管理员检查文件。");
    }
    const downloaded = await parameterFileRepo.downloadVersion(projectId, file.id, file.currentVersionId);
    return { fileName: downloaded.fileName ?? file.fileName,
      versionNumber: file.currentVersionNumber, text: new TextDecoder().decode(downloaded.bytes) };
  }, [parameterFileRepo, projectId]);

  const exportCanonicalBinding = useCallback(
    async (bindingId: string) => {
      if (!canonicalRepository?.getCanonicalBindingExport) {
        throw new Error("当前未配置固定源导出能力");
      }
      const response = await canonicalRepository.getCanonicalBindingExport(projectId, bindingId);
      const payload = `${JSON.stringify(response.item, null, 2)}\n`;
      const fileName = `${projectId}-${bindingId}-${response.item.currentValueId}-source-export.json`;
      const url = URL.createObjectURL(new Blob([payload], { type: "application/octet-stream" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = fileName;
      anchor.click();
      URL.revokeObjectURL(url);
    },
    [canonicalRepository, projectId]
  );

  const loadCanonicalBindingHistory = useCallback(
    async (bindingId: string): Promise<readonly JsonBindingHistoryEntry[]> => {
      const entries = await loadBindingHistory(bindingId);
      return entries.map((entry) => ({
        id: entry.id,
        reason: entry.reason ?? "",
        createdAt: entry.changedAt,
        actor: entry.actor,
        fromRawValue: entry.fromRawValue,
        toRawValue: entry.toRawValue,
        oldCurrentValueId: entry.oldCurrentValueId ?? null,
        newCurrentValueId: entry.newCurrentValueId ?? null,
        valueState: entry.valueState
      }));
    },
    [loadBindingHistory]
  );

  const requestedBinding = requestedBindingId && (!requestedConfigSetId || (loadState.kind === "ready" && loadState.configSetId === requestedConfigSetId))
    ? jsonBindings.find((binding) => binding.id === requestedBindingId)
      ?? (loadState.kind === "ready" ? loadState.bindings.find((binding) =>
        binding.id === requestedBindingId && binding.effectiveValue.kind !== "json") : undefined)
    : undefined;

  const handledBindingNavigation = useRef({ key: "", handled: false });
  useEffect(() => {
    const key = `${projectId}:${requestedBindingId ?? ""}`;
    if (handledBindingNavigation.current.key !== key) handledBindingNavigation.current = { key, handled: false };
    if (!requestedBinding || handledBindingNavigation.current.handled) return;
    handledBindingNavigation.current.handled = true;
    setActiveFormatTab(requestedBinding.effectiveValue.kind === "json" ? "json" : "dts");
  }, [projectId, requestedBindingId, requestedBinding]);

  const refreshingWorkspace = workspaceRefresh?.request !== workspaceRequest;
  const workspaceRefreshError = refreshingWorkspace ? undefined : workspaceRefresh.error;
  const deferredDrafts = loadState.kind === "ready" && loadState.page
    ? serverDrafts.filter(draft => draft.projectId === projectId).length : 0;
  const loadFullWorkspace = () => {
    if (loadState.kind !== "ready") return;
    setBrowse(current => current?.full && current.projectId === projectId ? current : {
      projectId, configSetId: loadState.configSetId, revisionId: loadState.revisionId,
      offset: 0, limit: 200, full: true
    });
  };
  const canEditSemantic = loadState.kind === "ready" && !deferredDrafts && canEdit && !refreshingWorkspace && !workspaceRefreshError &&
    !loadState.incompleteBase && loadState.status !== "invalid" &&
    loadState.status !== "needs_mapping" && !projectMutationKind;
  const editableJsonIds = useMemo(() => {
    const ids = new Set<string>();
    if (!canEditSemantic || jsonRefreshing || jsonState?.message || loadState.kind !== "ready" || !jsonBindings.length) return ids;
    const byId = new Map(loadState.bindings.map((binding) => [binding.id, binding]));
    for (const binding of jsonBindings) {
      const semantic = byId.get(binding.id);
      if (semantic && semantic.currentValueId === binding.currentValueId &&
          semantic.effectiveRevisionId === binding.effectiveRevisionId && semantic.rawValue === binding.rawValue) {
        ids.add(binding.id);
      }
    }
    return ids;
  }, [canEditSemantic, jsonRefreshing, jsonState?.message, loadState, jsonBindings]);
  const bindingDrafts = useMemo(() => projectDrafts.filter(isBindingDraft), [projectDrafts]);
  const draftBindingIds = useMemo(() => new Set(bindingDrafts.map((draft) => draft.projectParameterBindingId)), [bindingDrafts]);
  const handleEditDraftBinding = (bindingId: string) => {
    const binding = loadState.kind === "ready" ? loadState.bindings.find((item) => item.id === bindingId) : undefined;
    if (!binding || !canEditSemantic) return;
    setActiveFormatTab(binding.effectiveValue.kind === "json" ? "json" : "dts");
    setEditRequest((current) => ({ bindingId, token: (current?.token ?? 0) + 1 }));
  };
  const draftReadNotices = [
    { label: "参数值草稿", state: valueDraftRead, retry: () => {
      refreshProjectParameters(projectId);
      setValueDraftRetryToken((token) => token + 1);
    } },
    { label: "节点启用草稿", state: enablementDraftRead, retry: () => setEnablementDraftRetryToken((token) => token + 1) }
  ].map(({ label, state, retry }) => state.kind === "error" ? (
    <div key={label} className="project-topology-workspace__error" role="alert" aria-label={`${label}加载失败`}>
      {label}加载失败：{state.message}
      <Button {...actionStyle("outline")} htmlType="button" onClick={retry}>重试加载{label}</Button>
    </div>
  ) : state.kind === "loading" ? <p key={label} role="status" aria-label={`正在加载${label}`}>正在加载{label}…</p> : null);
  const currentDraftTray = projectDrafts.length > 0 ? (
    <DtsBindingDraftTray
      projectId={projectId}
      drafts={projectDrafts}
      selectedBindingIds={selectedDraftBindingIds}
      candidates={workflowCandidates}
      candidatesError={workflowCandidatesError}
      externalBlocker={
        projectMutationKind === "draft"
          ? "正在保存草稿，完成后可提交审核。"
          : refreshingWorkspace ? "正在更新参数版本，请稍候。"
          : workspaceRefreshError ? "参数版本更新失败，请重试后提交。" : null
      }
      onRemove={handleRemoveDraft}
      onSubmit={handleSubmitBindingChanges}
      onSubmitCanonical={handleSubmitCanonicalDrafts}
      canManageRoles={canManageRoles}
      onNavigate={onNavigate}
      onEditBinding={canEditSemantic ? handleEditDraftBinding : undefined}
      canEdit={canEdit && !projectMutationKind}
    />
  ) : submitSuccessNotice ? (
    <section className="dts-binding-draft-tray dts-draft-tray" aria-label="参数提交结果">
      <p role="status">{submitSuccessNotice}</p>
      <div className="binding-draft-submission__actions">
        <Button {...actionStyle("outline")} htmlType="button" onClick={() => onNavigate(changeCenterHref("mine", { project: projectId }))}>
          查看我的提交
        </Button>
        <Button
          {...actionStyle("outline")}
          htmlType="button"
          aria-label="关闭提交结果提示"
          onClick={() => setSubmitSuccessNotice(null)}
        >
          知道了
        </Button>
      </div>
    </section>
  ) : null;
  const currentEdits = deferredDrafts || currentDraftTray || partialSubmitError || valueDraftRead.kind !== "ready" || enablementDraftRead.kind !== "ready"
    ? <>{draftReadNotices}{deferredDrafts ? <div>
      项目有 {deferredDrafts} 项草稿，编辑前请先加载全部参数。
      <Button {...actionStyle("outline")} htmlType="button" disabled={refreshingWorkspace} onClick={loadFullWorkspace}>恢复项目草稿</Button>
    </div> : null}{partialSubmitError ? <div role="alert" aria-label="部分草稿提交失败" className="project-topology-workspace__error">
      <p>{partialSubmitError}</p>
      <Button {...actionStyle("outline")} htmlType="button" onClick={() => setPartialSubmitError(null)}>关闭提交错误提示</Button>
    </div> : null}{currentDraftTray}</> : null;

  const jsonBindingCount = jsonBindings.length;
  const onlyJson = requestedFormat !== "dts" && !requestedBindingId &&
    (loadState.kind === "ready" || loadState.kind === "empty") && dtsBindingCount === 0 && jsonBindingCount > 0;
  const [previousOnlyJson, setPreviousOnlyJson] = useState(false);
  if (previousOnlyJson !== onlyJson) {
    setPreviousOnlyJson(onlyJson);
    if (onlyJson) setActiveFormatTab("json");
  }

  // The project parameters page no longer advertises a JSON format tab.
  // Keep the DTS entry and allow existing JSON deep links to return to DTS.
  const dtsLabel = (
    <>
      <SlidersHorizontal size={14} aria-hidden="true" />
      <span>DTS 设备树参数</span>
      <span className="parameter-workspace-format-switch__badge">{dtsBindingCount}</span>
    </>
  );
  const showDts = () => {
    if (activeFormatTab !== "dts") pendingFormatFocus.current = "dts";
    setActiveFormatTab("dts");
  };
  const formatSwitcher = activeFormatTab === "json" ? (
    <Button {...actionStyle("outline")} htmlType="button" aria-controls="format-panel-dts" onClick={showDts}>
      {dtsLabel}
    </Button>
  ) : jsonBindingCount > 0 || Boolean(canonicalRepository) ? (
    <ViewSwitch variant="tabs" ariaLabel="参数配置格式" value="dts" onValueChange={showDts}
      items={[{ value: "dts", id: "format-tab-dts", panelId: "format-panel-dts", label: dtsLabel }]} />
  ) : null;

  const jsonContent = jsonState?.state === "error" && (canonicalRepository || loadState.kind !== "ready" || (requestedBindingId && !requestedBinding)) ? (
    <div className="project-topology-workspace__error" role="alert">
      {jsonState.message}
      <Button {...actionStyle("outline")} htmlType="button" onClick={retryWorkspace}>重试</Button>
    </div>
  ) : jsonBindings.length > 0 ? (
    <JsonBindingPanel
      key={projectId}
      organizationId={organizationId}
      bindings={jsonBindings}
      configSetId={loadState.kind === "ready" ? loadState.configSetId : requestedConfigSetId}
      pendingDrafts={bindingDrafts}
      requestedEditBindingId={editRequest?.bindingId}
      editRequestToken={editRequest?.token}
      requestedBindingId={requestedBinding?.effectiveValue.kind === "json" ? requestedBindingId : undefined}
      moduleRegistry={moduleRegistry}
      canEdit={canEditSemantic}
      editableBindingIds={editableJsonIds}
      draftBindingIds={draftBindingIds}
      currentEdits={loadState.kind === "ready" ? currentEdits : undefined}
      onValidateEdit={editableJsonIds.size > 0 ? handleValidateEdit : undefined}
      onExportBinding={canonicalRepository?.getCanonicalBindingExport ? exportCanonicalBinding : undefined}
      onLoadHistory={repository.listBindingHistory ? loadCanonicalBindingHistory : undefined}
      loadPrimaryJsonSource={loadPrimaryJsonSource}
      loadLatestParameterSpec={loadLatestParameterSpec}
      onExportRows={(bindings) => downloadJsonWorkbenchCsv(bindings, `json-parameters-${projectId}.csv`)}
      projectName={projectName ?? projectId}
      toolbarActions={activeFormatTab === "json" ? formatSwitcher : undefined}
      notice={notice}
    />
  ) : needsProjectJson && !jsonState ? <p role="status">正在加载项目 JSON 绑定…</p>
    : activeFormatTab === "json" ? <p role="status">该项目暂无 JSON 参数。</p> : null;
  const unavailableBinding = requestedBindingId && !requestedBinding && jsonState?.state === "ready" && loadState.kind !== "loading" && !refreshingWorkspace
    ? <p role="status">关联参数在当前项目中不可用。</p> : null;
  const jsonFormatPanel = jsonBindingCount > 0 || (loadState.kind === "ready" && activeFormatTab === "json") ? (
    <div key="json" id="format-panel-json"
      hidden={loadState.kind === "ready" && activeFormatTab !== "json"}>
      {activeFormatTab === "json" && jsonBindingCount === 0 ? formatSwitcher : null}
      {jsonContent}
    </div>
  ) : null;

  if (loadState.kind !== "ready") {
    return (
      <div className="api-project-topology-workspace">
      {loadState.kind === "loading" ? <ProjectParametersLoading message="正在加载项目拓扑与绑定…"
        notice={notice || unavailableBinding ? <>{notice}{unavailableBinding}</> : undefined} /> : (
      <section className="dts-parameter-workbench" aria-label="DTS 参数工作台">
        <NavigatorWorkbench pageKey="parameters" toolbar={null} navigatorLabel="模块导航"
          navigator={<SectionEmpty message="暂无模块分组" />} taskLabel="DTS 参数列表"
          notice={notice || unavailableBinding ? <>{notice}{unavailableBinding}</> : undefined}
          taskState={loadState.kind === "empty" ? { kind: "empty", message: loadState.message }
            : { kind: "error", message: `${loadState.code === "NOT_FOUND" ? "未找到拓扑资源（404）。" : ""}${loadState.message}`,
              onRetry: retryWorkspace }} />
      </section>
      )}
      {jsonFormatPanel ?? jsonContent}
      </div>
    );
  }

  const statusBanner =
    loadState.status === "needs_mapping"
      ? "部分配置的对应关系尚未确认，暂时无法修改。请联系项目管理员完成确认。"
      : loadState.status === "invalid"
        ? "项目配置未通过解析，暂时无法修改。请联系项目管理员检查文件。"
        : null;

  const { other: productDiagnostics, summary: danglingSummary } =
    partitionDanglingReferenceDiagnostics(loadState.diagnostics);
  const showGovernancePanel = Boolean(
    statusBanner ||
    loadState.incompleteBase ||
    productDiagnostics.length > 0
  );
  return (
    <div className="api-project-topology-workspace">
      {refreshingWorkspace ? <p role="status">正在更新参数版本，当前输入已保留…</p> : null}
      {workspaceRefreshError ? <div role="alert" className="project-topology-workspace__error">
        参数版本更新失败：{workspaceRefreshError}
        <Button {...actionStyle("outline")} htmlType="button" onClick={retryWorkspace}>重试更新</Button>
      </div> : null}
      {jsonState?.state === "ready" && jsonState.message ? <div role="alert" className="project-topology-workspace__error">
        {jsonState.message}
        <Button {...actionStyle("outline")} htmlType="button" onClick={retryWorkspace}>重试 JSON 参数</Button>
      </div> : null}
      {jsonFormatPanel}
        <div id="format-panel-dts" role={activeFormatTab === "dts" && formatSwitcher ? "tabpanel" : undefined}
          aria-labelledby={activeFormatTab === "dts" && formatSwitcher ? "format-tab-dts" : undefined} hidden={activeFormatTab === "json"}>
          <DtsParameterWorkbench
            key={projectId}
            remotePage={loadState.page ? {
              ...loadState.page,
              onChange: (offset, limit) => {
                if (refreshingWorkspace || currentBrowse?.full) return;
                setBrowse({
                  projectId, configSetId: loadState.configSetId, revisionId: loadState.revisionId,
                  offset, limit, full: false
                });
              },
              onLoadAll: loadFullWorkspace
            } : undefined}
            projectId={projectId}
            organizationId={organizationId}
            projectName={projectName}
            toolbarActions={activeFormatTab === "dts" ? formatSwitcher : undefined}
            notice={notice || unavailableBinding || jsonState?.state === "error" ? <>
              {notice}{unavailableBinding}
              {jsonState?.state === "error" && (canonicalRepository || (requestedBindingId && !requestedBinding)) ? jsonContent : null}
            </> : undefined}
            requestedBindingId={requestedBinding?.effectiveValue.kind !== "json" ? requestedBindingId : undefined}
            pendingDrafts={bindingDrafts}
            requestedEditBindingId={editRequest?.bindingId}
            editRequestToken={editRequest?.token}
            configSetId={loadState.configSetId}
            revisionId={loadState.revisionId}
            layoutMode={layoutMode}
            effectiveNodes={loadState.effectiveNodes}
            effectiveRows={effectiveRows}
            moduleRegistry={moduleRegistry}
            draftBindingIds={draftBindingIds}
            selectedBindingIds={selectedDraftBindingIds}
            onSelectedBindingIdsChange={setSelectedDraftBindingIds}
            canEdit={canEditSemantic}
            onSelectBinding={handleSelectBinding}
            onEditBinding={handleEditBinding}
            onStartDtsReload={(bindingId) => onNavigate(buildDtsReloadHandoffPath({ projectId, bindingIds: [bindingId] }))}
            reloadableRevisions={reloadEligibility && reloadEligibility.workspace === loadedWorkspace && reloadEligibility.repository === reloadRepository
              ? reloadEligibility.revisions : undefined}
            onCreateDraft={canEdit ? handleValidateEdit : undefined}
            defaultReviewRepository={canEdit ? parameterFileRepo : undefined}
            onEditNodeEnablement={canEditSemantic && !loadState.page ? handleOpenNodeEnablement : undefined}
            loadBindingHistory={loadBindingHistory}
            loadNodeEffects={loadNodeEffects}
            loadBindingCompare={loadBindingCompare}
            loadParameterSpec={loadParameterSpec}
            loadLatestParameterSpec={loadLatestParameterSpec}
            loadPrimaryDtsSource={loadPrimaryDtsSource}
            currentEdits={currentEdits}
            expandAllNodesByDefault
            onExportRows={(rows) => {
              downloadSemanticWorkbenchCsv(
                rows,
                `parameter-workbench-${projectId}-${loadState.revisionId}.csv`
              );
            }}
            governanceContent={showGovernancePanel ? (
              <>
                {statusBanner ? (
                  <p className="project-topology-workspace__status" role="status">
                    {statusBanner}
                  </p>
                ) : null}
                {loadState.incompleteBase ? (
                  <p role="alert">缺少基础配置，暂时无法编辑参数。请联系项目管理员补充文件。</p>
                ) : null}
                <WorkbenchDiagnosticsSection diagnostics={productDiagnostics} variant="other" />
              </>
            ) : undefined}
            footerContent={
              danglingSummary ? (
                <WorkbenchDiagnosticsSection diagnostics={loadState.diagnostics} variant="dangling" />
              ) : undefined
            }
          />
        </div>
      {enablementDialogTarget ? (
        <DtsNodeEnablementDialog
          open
          nodeLabel={enablementDialogTarget.nodeLabel}
          enablement={enablementDialogTarget.enablement}
          measuredSpelling={measuredStatusSpelling}
          busy={enablementDialogBusy}
          error={enablementDialogError}
          onClose={() => {
            if (enablementDialogBusy) return;
            setEnablementDialogTarget(null);
            setEnablementDialogError(null);
          }}
          onConfirm={handleCreateEnablementDraft}
        />
      ) : null}
    </div>
  );
}
