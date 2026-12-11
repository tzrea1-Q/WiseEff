import { changeCenterHref } from "@/domain/parameters/changeCenterUrl";
import { SelectControl } from "@/components/common/SelectControl";
import { SectionEmpty } from "@/components/common/SectionState";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type { Dispatch } from "react";
import {
  Badge,
  getContextQuery,
  riskLabels,
  WorkbenchLayout
} from "./workbenchUi";
import type { ParameterRecord, PrototypeState } from "@/domain/prototype/types";
import { roleCanBeAssignedToWorkflowSlot } from "@/domain/users/types";
import { ParametersTable } from "./components/ParametersTable";
import { ModalDialog } from "@/components/common/ModalDialog";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { normalizeLibraryReturnPath } from "@/application/parameter-catalog/urlAnchor";
import { unsavedParameterWorkCount, consumeParameterLeaveBypass } from "@/application/parameters/unsavedParameterWork";
import type { SettingsLeaveRequest } from "@/application/settingsFormNavigation";
import { ParameterValueDiff } from "./components/ParameterValueDiff";
import { ParameterDraftDialog } from "./components/ParameterDraftDialog";
import { shouldSummarizeComplexParameter } from "./parameterValueKind";
import { useTopBarActions } from "./components/layout";
import type { ParameterPageActions } from "./app/routes";
import type { DtsReloadRepository } from "@/application/ports/DtsReloadRepository";
import type { ProjectInitializationStatus } from "./domain/parameters/types";
import { archivedParameterLinkNotice, type ArchivedParameterLinkNotice } from "./domain/parameters/archivedLink";
import {
  findOpenChangeRequestForParameter,
  formatOpenChangeRequestBlockerMessage
} from "./application/parameters/parameterRuntime";
import { exportProjectParametersAsExcel } from "./application/parameters/exportProjectParametersExcel";
import { createCanonicalDraftTraySource } from "./application/parameters/canonicalDraftTraySource";
import { ModuleTreeSelect } from "./components/common/ModuleTreeSelect";
import {
  buildParameterModuleTree
} from "./parameterAdminLibrary";
import {
  parameterModuleId
} from "@/domain/modules/moduleTree";
import {
  collectTreeFilterSelectedDescendantIds,
  type TreeFilterNode
} from "@/domain/tree-filter/treeFilter";
import type { WiseEffRuntimeMode } from "@/infrastructure/http/runtimeMode";
import { ApiProjectTopologyWorkspace } from "@/components/parameter-topology/ApiProjectTopologyWorkspace";
import type { ParameterTopologyRepository } from "@/application/ports/ParameterTopologyRepository";
import type { ParameterCatalogRepository } from "@/application/ports/ParameterCatalogRepository";
import { useTopologyLayoutMode } from "@/components/parameter-topology/useTopologyLayoutMode";
import { buildParameterModuleFilterNodes } from "@/application/parameters/buildModuleFilterNodes";
import { createSearchIndex, formatMatchHint } from "@/lib/search";
import { parameterRecordSearchProfile } from "@/lib/search/profiles";

type ParameterRiskFilter = "All" | "High" | "Medium" | "Low";

type ParameterDraftItem = {
  parameterId: string;
  targetValue: string;
  reason: string;
};

type ParametersPageAction =
  | { type: "SET_PROJECT"; projectId: string }
  | { type: "ADD_NOTIFICATION"; message: string }
  | {
      type: "ADD_PARAMETER_SUBMISSION_ROUND";
      items: ParameterDraftItem[];
      assignees: {
        hardwareCommitterId: string;
        softwareCommitterId: string;
        softwareUserId: string;
      };
    }
  | { type: "STASH_PARAMETER_SUBMISSION_ROUND"; items: ParameterDraftItem[] }
  | { type: "DISCARD_STASHED_PARAMETER_DRAFTS"; projectId: string; parameterIds: string[] };

type ParametersPageProps = {
  parameterFileRepository?: import("@/application/ports/ParameterFileRepository").ParameterFileRepository;
  state: PrototypeState;
  dispatch: Dispatch<ParametersPageAction>;
  onNavigate: (path: string) => void;
  search: string;
  organizationId?: string;
  parameterActions?: ParameterPageActions;
  topologyRepository?: ParameterTopologyRepository;
  reloadRepository?: Pick<DtsReloadRepository, "listCandidates">;
  canonicalRepository?: ParameterCatalogRepository;
  parameterRepository?: Pick<import("@/application/ports/ParameterRepository").ParameterRepository, "getParameter">;
  listConfigSets?: (projectId: string) => Promise<Array<{ id: string; name: string }>>;
  effectiveProjectId?: string;
  topBarProjectId?: string;
  canEdit?: boolean;
  canManageRoles?: boolean;
  initializationStatus?: ProjectInitializationStatus;
  /** API mode mounts the topology workspace; mock keeps the flat table workflow. */
  runtimeMode?: WiseEffRuntimeMode;
};

export function ParametersPage({
  state,
  dispatch,
  onNavigate,
  search,
  organizationId,
  parameterActions,
  topologyRepository,
  reloadRepository,
  canonicalRepository,
  parameterRepository,
  parameterFileRepository,
  listConfigSets,
  effectiveProjectId,
  topBarProjectId,
  canEdit = true,
  canManageRoles,
  initializationStatus = "initialized",
  runtimeMode = "mock"
}: ParametersPageProps) {
  const effectiveCanManageRoles =
    canManageRoles ??
    (state.activeRoleId === "admin" ||
      state.activeRoleId === "platform-admin" ||
      state.users.find((u) => u.id === state.currentUserId)?.roleId === "admin");
  const initializationLocked = initializationStatus !== "initialized" && initializationStatus !== "maintenance";
  const effectiveCanEdit = canEdit && !initializationLocked;
  const isApiMode = runtimeMode === "api";
  const topologyLayoutMode = useTopologyLayoutMode();
  // Issue #849 B5: the tray reads and removes canonical pending drafts. The legacy
  // `parameter-drafts` surface is never written in semantic identity mode, so reading
  // it meant a persisted canonical draft disappeared from the tray on reload.
  const canonicalDraftTray = useMemo(
    () => (isApiMode ? createCanonicalDraftTraySource(canonicalRepository) : null),
    [canonicalRepository, isApiMode]
  );
  const listDrafts = useMemo(
    () =>
      canonicalDraftTray
        ? (projectId: string) => canonicalDraftTray.listDrafts(projectId)
        : undefined,
    [canonicalDraftTray]
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [riskFilters, setRiskFilters] = useState<Set<ParameterRiskFilter>>(new Set());
  const [moduleFilters, setModuleFilters] = useState<Set<string>>(new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [archivedLinkNotice, setArchivedLinkNotice] = useState<ArchivedParameterLinkNotice | null>(null);
  const [historicalLinkNotice, setHistoricalLinkNotice] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, { targetValue: string; reason: string }>>({});
  const [stagingDrafts, setStagingDrafts] = useState<Record<string, { targetValue: string; reason: string }>>({});
  const savedParameterIds = useMemo(() => new Set(Object.keys(drafts)), [drafts]);
  const [submittingRound, setSubmittingRound] = useState(false);
  const [stashingRound, setStashingRound] = useState(false);
  const previousUserIdRef = useRef(state.currentUserId);
  const requestedProjectId = effectiveProjectId || state.activeProjectId;
  const loadProjectParameters = isApiMode ? parameterActions?.loadProjectParameters : undefined;
  const projectAvailable = !loadProjectParameters || (state.projectParameterStatuses
    && state.configDraft.projects.some((project) => project.id === requestedProjectId));
  const resolvedProjectId = projectAvailable ? requestedProjectId : "";
  const handoffParams = useMemo(() => new URLSearchParams(search), [search]);
  const handoffDefinition = handoffParams.get("definitionId") ?? "";
  const handoffSet = handoffParams.get("configSetId") ?? "";
  const handoffBinding = handoffParams.get("bindingId") ?? handoffParams.get("binding") ?? "";
  const returnPath = normalizeLibraryReturnPath(handoffParams.get("returnTo"));
  const handoffKey = JSON.stringify([resolvedProjectId, handoffBinding, handoffDefinition, handoffSet]);
  const [resolvedHandoff, setResolvedHandoff] = useState<{ key: string; setId?: string; error?: boolean } | null>(null);
  const [handoffRetry, setHandoffRetry] = useState(0);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const leaveDecision = useRef<{ promise: Promise<boolean>; resolve: (allowed: boolean) => void } | null>(null);
  useEffect(() => {
    if (!isApiMode || !handoffBinding || !resolvedProjectId) return;
    if (!canonicalRepository?.getProjectConfigurations) { setResolvedHandoff({ key: handoffKey, error: true }); return; }
    let active = true;
    setResolvedHandoff(null);
    const resolve = async () => {
      let definition = handoffDefinition;
      if (!definition) {
        const read = canonicalRepository.listProtectedProjectBindings;
        if (!read && !loadProjectParameters) throw new Error("Project binding lookup is unavailable");
        const bindings = await (loadProjectParameters
          ? loadProjectParameters(resolvedProjectId).bindings
          : read!(resolvedProjectId));
        definition = bindings.items.find((item) => item.id === handoffBinding)?.definitionId ?? "";
      }
      if (!definition) throw new Error("Binding is unavailable");
      const response = await canonicalRepository.getProjectConfigurations!(definition, { selectedBindingId: handoffBinding,
        hintProjectId: resolvedProjectId, ...(handoffSet ? { hintConfigSetId: handoffSet } : {}) });
      if (!response.selected || response.selected.bindingId !== handoffBinding || response.selected.projectId !== resolvedProjectId ||
        (handoffSet && response.selected.configSetId !== handoffSet)) throw new Error("Binding scope mismatch");
      if (active) setResolvedHandoff({ key: handoffKey, setId: response.selected.configSetId });
    };
    void resolve().catch(() => { if (active) setResolvedHandoff({ key: handoffKey, error: true }); });
    return () => { active = false; };
  }, [canonicalRepository, isApiMode, handoffBinding, handoffDefinition, handoffSet, handoffKey, resolvedProjectId, handoffRetry, loadProjectParameters]);
  useEffect(() => {
    if (!isApiMode) return;
    const guard = (event: Event) => {
      const bypass = consumeParameterLeaveBypass();
      if (event.defaultPrevented || bypass || unsavedParameterWorkCount() === 0) return;
      event.preventDefault();
      if (!leaveDecision.current) {
        let resolve!: (allowed: boolean) => void;
        const promise = new Promise<boolean>((complete) => { resolve = complete; });
        leaveDecision.current = { promise, resolve };
      }
      (event as CustomEvent<SettingsLeaveRequest>).detail.decision = leaveDecision.current.promise;
      setLeaveOpen(true);
    };
    window.addEventListener("wiseeff:settings-before-leave", guard);
    return () => { window.removeEventListener("wiseeff:settings-before-leave", guard); leaveDecision.current?.resolve(false); leaveDecision.current = null; };
  }, [isApiMode]);
  const finishLeave = (allowed: boolean) => { leaveDecision.current?.resolve(allowed); leaveDecision.current = null; setLeaveOpen(false); };
  const needsHandoffResolution = Boolean(isApiMode && handoffBinding && resolvedProjectId);
  const currentHandoff = resolvedHandoff?.key === handoffKey ? resolvedHandoff : null;
  const deleteDraft = useMemo(
    () =>
      canonicalDraftTray
        ? (draftId: string) =>
            canonicalDraftTray.deleteDraft(resolvedProjectId, draftId)
        : undefined,
    [canonicalDraftTray, resolvedProjectId]
  );
  const topBarResolvedProjectId = topBarProjectId || resolvedProjectId;
  const projectParameters = useMemo(
    () => state.parameters.filter((parameter) => parameter.projectId === resolvedProjectId),
    [resolvedProjectId, state.parameters]
  );
  const firstProjectParameterId = projectParameters[0]?.id ?? "";
  const activeParameterById = useMemo(
    () => new Map(projectParameters.map((parameter) => [parameter.id, parameter])),
    [projectParameters]
  );
  const activeParameterIds = useMemo(
    () => new Set(projectParameters.map((parameter) => parameter.id)),
    [projectParameters]
  );
  const restoredDrafts = useMemo(
    () =>
      state.parameterDrafts
        .filter((draft) => draft.projectId === resolvedProjectId && activeParameterIds.has(draft.parameterId))
        .reduce<Record<string, { targetValue: string; reason: string }>>((items, draft) => {
          items[draft.parameterId] = {
            targetValue: draft.targetValue,
            reason: draft.reason
          };
          return items;
        }, {}),
    [activeParameterIds, resolvedProjectId, state.parameterDrafts]
  );
  const [selectedId, setSelectedId] = useState<string>(firstProjectParameterId);
  const [focusedId, setFocusedId] = useState<string | null>(firstProjectParameterId || null);
  const moduleNodes = useMemo(
    () => buildParameterModuleTree(projectParameters, state.configDraft?.parameterModules ?? []),
    [projectParameters, state.configDraft?.parameterModules]
  );
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const parameterSearchIndex = useMemo(
    () => isApiMode ? null : createSearchIndex(projectParameters, parameterRecordSearchProfile),
    [isApiMode, projectParameters]
  );
  const { searchedParameters, searchMatchHints } = useMemo(() => {
    const hints = new Map<string, string>();
    if (!deferredSearchQuery.trim() || !parameterSearchIndex) {
      return { searchedParameters: projectParameters, searchMatchHints: hints };
    }
    const matches = parameterSearchIndex.search(deferredSearchQuery).map((hit) => {
      const hint = formatMatchHint(hit.matchedFields, ["name", "description", "module"]);
      if (hint) hints.set(hit.item.id, hint);
      return hit.item;
    });
    return { searchedParameters: matches, searchMatchHints: hints };
  }, [deferredSearchQuery, parameterSearchIndex, projectParameters]);
  const moduleFilterNodes = useMemo<TreeFilterNode[]>(
    () => {
      const scopedRows = searchedParameters
        .filter((parameter) => riskFilters.size === 0 || riskFilters.has(parameter.risk))
        .map((parameter) => ({
          moduleId: parameterModuleId(parameter),
          moduleName: parameter.module,
          modulePath: parameter.modulePath
        }));
      return buildParameterModuleFilterNodes(
        scopedRows,
        moduleNodes.map((node) => ({
          id: node.id,
          name: node.name,
          parentId: node.parentId,
          sortOrder: node.sortOrder
        }))
      );
    },
    [moduleNodes, riskFilters, searchedParameters]
  );
  const allowedModuleIds = useMemo(
    () => collectTreeFilterSelectedDescendantIds(moduleFilterNodes, Array.from(moduleFilters)),
    [moduleFilterNodes, moduleFilters]
  );
  const parameterById = useMemo(
    () => new Map((isApiMode ? [] : state.parameters).map((parameter) => [parameter.id, parameter])),
    [isApiMode, state.parameters]
  );
  const parametersRef = useRef(state.parameters);
  parametersRef.current = state.parameters;
  const modifiedIds = useMemo(
    () => new Set(selectedIds),
    [selectedIds]
  );
  const filteredParameters = useMemo(
    () =>
      searchedParameters.filter((parameter) => {
        const matchesRisk = riskFilters.size === 0 || riskFilters.has(parameter.risk);
        const matchesModule =
          moduleFilters.size === 0 || allowedModuleIds.has(parameterModuleId(parameter));
        return matchesRisk && matchesModule;
      }),
    [allowedModuleIds, moduleFilters.size, riskFilters, searchedParameters]
  );
  const searchParameters = useMemo(
    () => filteredParameters.filter((parameter) => !modifiedIds.has(parameter.id)),
    [filteredParameters, modifiedIds]
  );
  const selected =
    projectParameters.find((parameter) => parameter.id === focusedId) ??
    projectParameters.find((parameter) => parameter.id === selectedId) ??
    projectParameters[0];
  const activeUsers = useMemo(() => state.users.filter((user) => user.isActive), [state.users]);
  const mockWorkflowCandidates = useMemo(
    () => ({
      hardwareCommitters: activeUsers.filter((user) => roleCanBeAssignedToWorkflowSlot(user.roleId, "hardwareCommitter")),
      softwareCommitters: activeUsers.filter((user) => roleCanBeAssignedToWorkflowSlot(user.roleId, "softwareCommitter")),
      softwareUsers: activeUsers.filter((user) => roleCanBeAssignedToWorkflowSlot(user.roleId, "softwareUser"))
    }),
    [activeUsers]
  );
  const workflowCandidates = mockWorkflowCandidates;
  const contextQuery = useMemo(() => getContextQuery(search), [search]);
  const activeInitializationDraft = state.parameterInitializationDrafts.find(
    (draft) => draft.projectId === resolvedProjectId
  );
  const runtimeProjects = state.configDraft.projects;
  const activeProject = runtimeProjects.find((project) => project.id === topBarResolvedProjectId) ??
    (activeInitializationDraft
      ? {
          id: activeInitializationDraft.projectId,
          name: activeInitializationDraft.projectName,
          code: activeInitializationDraft.projectCode
        }
      : runtimeProjects[0]);
  const pendingSubmissionItems = useMemo(
    () =>
      Array.from(selectedIds)
        .map((parameterId) => {
          const parameter = parameterById.get(parameterId);
          if (!parameter) {
            return null;
          }
          const draft = drafts[parameterId];
          if (!draft) {
            return null;
          }
          return {
            parameterId,
            targetValue: draft.targetValue,
            reason: draft.reason,
            parameter
          };
        })
        .filter((item): item is ParameterDraftItem & { parameter: ParameterRecord } => Boolean(item)),
    [drafts, parameterById, selectedIds]
  );
  const draftDialogItems = useMemo(() => {
    const activeEntries = Object.entries(stagingDrafts);
    const items = activeEntries
      .map(([parameterId, draft]) => {
        const parameter = parameterById.get(parameterId);
        if (!parameter) {
          return null;
        }
        return {
          parameterId,
          targetValue: draft.targetValue,
          reason: draft.reason,
          parameter
        };
      })
      .filter((item): item is ParameterDraftItem & { parameter: ParameterRecord } => Boolean(item));

    if (!focusedId) {
      return items;
    }
    const focusedDraft = items.find((item) => item.parameterId === focusedId);
    if (!focusedDraft) {
      return items;
    }
    return [focusedDraft, ...items.filter((item) => item.parameterId !== focusedId)];
  }, [stagingDrafts, parameterById, focusedId]);
  const modifiedParameters = useMemo(
    () => pendingSubmissionItems.map((item) => item.parameter),
    [pendingSubmissionItems]
  );
  const targetValues = useMemo(
    () => new Map(pendingSubmissionItems.map((item) => [item.parameterId, item.targetValue])),
    [pendingSubmissionItems]
  );
  const stashedIds = useMemo(
    () => {
      const ids = new Set<string>();
      state.parameterDrafts
        .filter((draft) => draft.projectId === resolvedProjectId)
        .forEach((draft) => ids.add(draft.parameterId));
      state.parameterSubmissionRounds
        .filter((round) => round.status === "已暂存" && round.projectId === resolvedProjectId)
        .forEach((round) => round.items.forEach((item) => ids.add(item.parameterId)));
      return ids;
    },
    [resolvedProjectId, state.parameterDrafts, state.parameterSubmissionRounds]
  );
  const validPendingSubmissionItems = useMemo(
    () => pendingSubmissionItems.filter((item) => item.targetValue.trim() && item.reason.trim()),
    [pendingSubmissionItems]
  );
  const openChangeRequestBlockers = useMemo(
    () =>
      pendingSubmissionItems
        .map((item) => {
          const openRequest = findOpenChangeRequestForParameter(state.changeRequests, resolvedProjectId, item.parameterId);
          return openRequest ? { parameter: item.parameter, request: openRequest } : null;
        })
        .filter((item): item is { parameter: ParameterRecord; request: (typeof state.changeRequests)[number] } => Boolean(item)),
    [pendingSubmissionItems, resolvedProjectId, state.changeRequests]
  );
  const notifyOpenChangeRequestBlockers = () => {
    const blocker = openChangeRequestBlockers[0];
    if (!blocker) {
      return false;
    }
    dispatch({
      type: "ADD_NOTIFICATION",
      message: formatOpenChangeRequestBlockerMessage(blocker.parameter.name)
    });
    return true;
  };
  const allSelectedDraftsAreSubmittable =
    selectedIds.size > 0 &&
    pendingSubmissionItems.length === selectedIds.size &&
    validPendingSubmissionItems.length === pendingSubmissionItems.length;

  useEffect(() => {
    if (contextQuery.module) {
      return;
    }
    setModuleFilters(new Set());
    setRiskFilters(new Set());
  }, [contextQuery.module, contextQuery.projectId, resolvedProjectId]);

  useEffect(() => {
    const isKnownProject =
      runtimeProjects.some((project) => project.id === contextQuery.projectId) ||
      Boolean(state.projectInitializationStatuses[contextQuery.projectId]) ||
      state.parameterInitializationDrafts.some((draft) => draft.projectId === contextQuery.projectId) ||
      state.parameterInitializationReviews.some((review) => review.projectId === contextQuery.projectId);

    if (contextQuery.projectId && isKnownProject && contextQuery.projectId !== resolvedProjectId) {
      dispatch({ type: "SET_PROJECT", projectId: contextQuery.projectId });
    }
  }, [
    contextQuery.projectId,
    dispatch,
    resolvedProjectId,
    runtimeProjects,
    state.parameterInitializationDrafts,
    state.parameterInitializationReviews,
    state.projectInitializationStatuses
  ]);

  useEffect(() => {
    if (!contextQuery.module) {
      return;
    }
    const byId = moduleNodes.find((node) => node.id === contextQuery.module);
    if (byId) {
      setModuleFilters(new Set([byId.id]));
      return;
    }
    const byName = moduleNodes.find((node) => node.name === contextQuery.module);
    if (byName) {
      setModuleFilters(new Set([byName.id]));
    }
  }, [contextQuery.module, moduleNodes]);

  useEffect(() => {
    if (!contextQuery.parameterId) {
      return;
    }
    const requestedParameter = projectParameters.find((parameter) => parameter.id === contextQuery.parameterId);
    if (requestedParameter) {
      setSelectedId(requestedParameter.id);
      setFocusedId(requestedParameter.id);
    }
  }, [contextQuery.parameterId, projectParameters]);

  useEffect(() => {
    const requestedId = contextQuery.parameterId;
    setHistoricalLinkNotice(null);
    if (isApiMode && contextQuery.bindingId) {
      setArchivedLinkNotice(null);
      return;
    }
    if (isApiMode && requestedId && !contextQuery.bindingId) {
      setArchivedLinkNotice(null);
      let cancelled = false;
      const navigateToBinding = async (bindingId: string) => {
        const binding = parametersRef.current.find((parameter) => parameter.id === bindingId)
          ?? await parameterRepository?.getParameter(bindingId).catch(() => undefined);
        if (cancelled) return;
        if (binding?.id !== bindingId || !binding.projectId) {
          setHistoricalLinkNotice("该精确映射的 Binding 当前不可读，不能确定所属项目。");
          return;
        }
        const params = new URLSearchParams(search);
        params.delete("parameter");
        params.set("project", binding.projectId);
        params.set("binding", bindingId);
        onNavigate(`/parameters?${params}`);
      };
      if (parametersRef.current.some((parameter) => parameter.id === requestedId)) {
        void navigateToBinding(requestedId);
        return () => { cancelled = true; };
      }
      if (!canonicalRepository) {
        setHistoricalLinkNotice("当前无法解析旧参数链接的精确 Binding 映射。");
        return;
      }
      void canonicalRepository.getLegacyIdentifier("project-parameter-binding", requestedId).then(({ item }) => {
        if (cancelled) return;
        if (item.target.kind === "parameter-binding" && !item.historicalOnly) {
          return navigateToBinding(item.target.id);
        } else {
          setHistoricalLinkNotice("该精确映射仅指向历史证据，不能作为当前 Binding 打开。");
        }
      }).catch((error: unknown) => {
        if (cancelled) return;
        const notice = archivedParameterLinkNotice(requestedId, error);
        if (notice) setArchivedLinkNotice(notice);
        else setHistoricalLinkNotice("该旧参数链接暂无可用的精确 Binding 映射，或当前账号无权读取。");
      });
      return () => { cancelled = true; };
    }
    setArchivedLinkNotice(null);
  }, [
    contextQuery.parameterId,
    parameterRepository,
    canonicalRepository,
    contextQuery.bindingId,
    isApiMode,
    onNavigate,
    resolvedProjectId,
    search
  ]);

  useEffect(() => {
    if (!effectiveCanEdit || !contextQuery.logId || contextQuery.bindingId) {
      return;
    }

    const originLog = state.logs.find((log) => log.id === contextQuery.logId);
    const requestedParameter = contextQuery.parameterId
      ? activeParameterById.get(contextQuery.parameterId)
      : selected ?? projectParameters[0];

    if (!originLog || !requestedParameter) {
      return;
    }

    setSelectedId(requestedParameter.id);
    setFocusedId(requestedParameter.id);
    setSheetOpen(true);
    setDrafts((items) => {
      const nextDrafts = { ...items };
      nextDrafts[requestedParameter.id] = {
        targetValue: nextDrafts[requestedParameter.id]?.targetValue ?? requestedParameter.recommendedValue,
        reason: nextDrafts[requestedParameter.id]?.reason || `依据日志 ${originLog.fileName} 分析：${originLog.conclusion}`
      };

      return nextDrafts;
    });
    setStagingDrafts((items) => {
      const nextDrafts = { ...items };
      nextDrafts[requestedParameter.id] = {
        targetValue: nextDrafts[requestedParameter.id]?.targetValue ?? requestedParameter.recommendedValue,
        reason: nextDrafts[requestedParameter.id]?.reason || `依据日志 ${originLog.fileName} 分析：${originLog.conclusion}`
      };

      return nextDrafts;
    });
  }, [activeParameterById, effectiveCanEdit, contextQuery.bindingId, contextQuery.logId, contextQuery.parameterId, projectParameters, resolvedProjectId, selected, state.logs]);

  useEffect(() => {
    if (previousUserIdRef.current === state.currentUserId) {
      return;
    }

    previousUserIdRef.current = state.currentUserId;
    setSelectedIds(new Set());
    setDrafts({});
    setStagingDrafts({});
    setSheetOpen(false);
    setConfirmOpen(false);
    setSubmittingRound(false);
    setStashingRound(false);
  }, [state.currentUserId]);

  useEffect(() => {
    if (effectiveCanEdit) {
      return;
    }
    setSelectedIds(new Set());
    setDrafts({});
    setStagingDrafts({});
    setSheetOpen(false);
    setConfirmOpen(false);
  }, [effectiveCanEdit]);

  useEffect(() => {
    if (!effectiveCanEdit) {
      return;
    }
    const restoredIds = Object.keys(restoredDrafts);
    if (restoredIds.length === 0) {
      return;
    }

    setDrafts((items) => {
      const nextDrafts = { ...items };
      let changed = false;

      restoredIds.forEach((parameterId) => {
        if (nextDrafts[parameterId]) {
          return;
        }
        nextDrafts[parameterId] = restoredDrafts[parameterId];
        changed = true;
      });

      return changed ? nextDrafts : items;
    });
    setSelectedIds((ids) => {
      const nextIds = new Set(ids);
      restoredIds.forEach((parameterId) => nextIds.add(parameterId));
      return nextIds.size === ids.size ? ids : nextIds;
    });
  }, [effectiveCanEdit, restoredDrafts]);

  useEffect(() => {
    if (!selected || activeParameterById.has(contextQuery.parameterId)) {
      return;
    }
    setSelectedId(selected.id);
    setFocusedId(selected.id);
  }, [selected, activeParameterById, contextQuery.parameterId]);

  useEffect(() => {
    setSelectedIds((ids) => {
      const next = new Set(Array.from(ids).filter((id) => activeParameterIds.has(id)));
      return next.size === ids.size ? ids : next;
    });
    setDrafts((items) =>
      Object.fromEntries(Object.entries(items).filter(([parameterId]) => activeParameterIds.has(parameterId)))
    );
    setStagingDrafts((items) =>
      Object.fromEntries(Object.entries(items).filter(([parameterId]) => activeParameterIds.has(parameterId)))
    );
  }, [activeParameterIds]);

  useEffect(() => {
    if (selectedIds.size === 0 && !contextQuery.logId && Object.keys(drafts).length === 0 && Object.keys(stagingDrafts).length === 0) {
      setSheetOpen(false);
    }
  }, [contextQuery.logId, selectedIds.size, drafts, stagingDrafts]);

  const handleFocusRow = (id: string) => {
    const parameter = activeParameterById.get(id);
    if (!parameter) {
      return;
    }
    setSelectedId(parameter.id);
    setFocusedId(parameter.id);
  };

  const handleEditRow = (id: string, draftPatch?: { targetValue: string; reason: string }) => {
    if (!effectiveCanEdit) {
      return;
    }
    const parameter = activeParameterById.get(id);
    if (!parameter) {
      return;
    }
    setSelectedId(parameter.id);
    setFocusedId(parameter.id);
    setStagingDrafts((currentStaging) => {
      const next = { ...drafts, ...currentStaging };
      const existingDraft = drafts[id] ?? currentStaging[id];
      next[id] = {
        targetValue: draftPatch?.targetValue ?? existingDraft?.targetValue ?? parameter.recommendedValue,
        reason: draftPatch?.reason ?? existingDraft?.reason ?? ""
      };
      return next;
    });
    setSheetOpen(true);
  };

  const handleSelectedIdsChange = (next: Set<string>) => {
    if (!effectiveCanEdit) {
      return;
    }
    const addedIds = Array.from(next).filter((id) => !selectedIds.has(id));
    const removedIds = Array.from(selectedIds).filter((id) => !next.has(id));

    setSelectedIds(next);
    setDrafts((items) => {
      const nextDrafts = { ...items };

      addedIds.forEach((id) => {
        const parameter = parameterById.get(id);
        if (parameter && !nextDrafts[id]) {
          nextDrafts[id] = {
            targetValue: drafts[id]?.targetValue ?? parameter.recommendedValue,
            reason: drafts[id]?.reason ?? ""
          };
        }
      });

      removedIds.forEach((id) => {
        delete nextDrafts[id];
      });

      return nextDrafts;
    });
  };

  const updateDraft = (parameter: ParameterRecord, patch: Partial<{ targetValue: string; reason: string }>) => {
    setStagingDrafts((items) => ({
      ...items,
      [parameter.id]: {
        targetValue: items[parameter.id]?.targetValue ?? parameter.recommendedValue,
        reason: items[parameter.id]?.reason ?? "",
        ...patch
      }
    }));
  };

  const saveDraft = (parameterId?: string) => {
    if (!effectiveCanEdit) {
      return;
    }
    if (parameterId) {
      const draftToSave = stagingDrafts[parameterId];
      if (draftToSave && draftToSave.targetValue.trim()) {
        setDrafts((current) => ({
          ...current,
          [parameterId]: draftToSave
        }));
      }
    } else {
      const validStaged: Record<string, { targetValue: string; reason: string }> = {};
      Object.entries(stagingDrafts).forEach(([id, draft]) => {
        if (draft.targetValue.trim()) {
          validStaged[id] = draft;
        }
      });
      if (Object.keys(validStaged).length > 0) {
        setDrafts((current) => ({
          ...current,
          ...validStaged
        }));
      }
    }
  };

  const handleCloseDraftDialog = () => {
    setSheetOpen(false);
    setStagingDrafts({});
  };

  const removeDraftItem = (parameterId: string) => {
    const nextSelectedIds = new Set(selectedIds);
    nextSelectedIds.delete(parameterId);
    setSelectedIds(nextSelectedIds);
    setDrafts((items) => {
      const { [parameterId]: _removed, ...remainingItems } = items;
      return remainingItems;
    });
    setStagingDrafts((items) => {
      const { [parameterId]: _removed, ...remainingItems } = items;
      if (Object.keys(remainingItems).length === 0) {
        setSheetOpen(false);
      }
      return remainingItems;
    });
    void discardPersistedDrafts([parameterId]);
  };

  const clearAllDrafts = () => {
    const parameterIds = Array.from(new Set([...Object.keys(drafts), ...Object.keys(stagingDrafts)]));
    setSelectedIds(new Set());
    setDrafts({});
    setStagingDrafts({});
    setSheetOpen(false);
    void discardPersistedDrafts(parameterIds);
  };

  const discardPersistedDrafts = async (parameterIds: string[]) => {
    if (parameterIds.length === 0) {
      return;
    }

    const persistedParameterIds = parameterIds.filter(
      (parameterId) =>
        stashedIds.has(parameterId) ||
        state.parameterDrafts.some((draft) => draft.projectId === resolvedProjectId && draft.parameterId === parameterId)
    );
    if (persistedParameterIds.length === 0) {
      return;
    }

    if (parameterActions) {
      const result = await parameterActions.discardDrafts({
        projectId: resolvedProjectId,
        parameterIds: persistedParameterIds
      });
      notifyActionFailure(result);
      return;
    }

    dispatch({
      type: "DISCARD_STASHED_PARAMETER_DRAFTS",
      projectId: resolvedProjectId,
      parameterIds: persistedParameterIds
    });
  };

  const openSubmitPreview = () => {
    if (!effectiveCanEdit) {
      return;
    }
    if (!allSelectedDraftsAreSubmittable) {
      return;
    }
    if (notifyOpenChangeRequestBlockers()) {
      return;
    }
    setConfirmOpen(true);
  };

  const submitParameterToModifiedTable = () => {
    if (!effectiveCanEdit) {
      return;
    }
    const mergedDrafts = { ...drafts };
    Object.entries(stagingDrafts).forEach(([id, draft]) => {
      if (draft.targetValue.trim() && draft.reason.trim()) {
        mergedDrafts[id] = draft;
      }
    });
    setDrafts(mergedDrafts);
    setSelectedIds((ids) => new Set([...Array.from(ids), ...Object.keys(mergedDrafts)]));
    setSheetOpen(false);
    setStagingDrafts({});
  };

  const notifyActionFailure = (result: Awaited<ReturnType<ParameterPageActions["submitChanges"]>>) => {
    if (result && "notification" in result) {
      if (!result.alreadyNotified) {
        dispatch({ type: "ADD_NOTIFICATION", message: result.notification });
      }
      return true;
    }
    return false;
  };

  const submitRound = async (assignees: { hardwareCommitterId: string; softwareCommitterId: string; softwareUserId: string }) => {
    if (!effectiveCanEdit) {
      return;
    }
    if (submittingRound) {
      return;
    }
    if (!allSelectedDraftsAreSubmittable) {
      return;
    }
    if (notifyOpenChangeRequestBlockers()) {
      return;
    }
    const itemsToSubmit = pendingSubmissionItems.map(({ parameter: _parameter, ...item }) => item);
    if (itemsToSubmit.length === 0) {
      return;
    }
    setSubmittingRound(true);
    try {
      const submitInput = {
        projectId: resolvedProjectId,
        items: itemsToSubmit,
        assignees
      };
      if (!parameterActions) {
        dispatch({ type: "ADD_PARAMETER_SUBMISSION_ROUND", items: itemsToSubmit, assignees });
        setSelectedIds(new Set());
        setDrafts({});
        setSheetOpen(false);
        setConfirmOpen(false);
        return;
      }
      const result = await parameterActions.submitChanges(submitInput);
      if (notifyActionFailure(result)) {
        return;
      }
      setSelectedIds(new Set());
      setDrafts({});
      setSheetOpen(false);
      setConfirmOpen(false);
    } finally {
      setSubmittingRound(false);
    }
  };
  const stashRound = async () => {
    if (!effectiveCanEdit) {
      return;
    }
    if (stashingRound) {
      return;
    }
    const itemsToStash = pendingSubmissionItems.map(({ parameter: _parameter, ...item }) => item);
    if (itemsToStash.length === 0) {
      return;
    }
    setStashingRound(true);
    try {
      if (!parameterActions) {
        dispatch({ type: "STASH_PARAMETER_SUBMISSION_ROUND", items: itemsToStash });
        setSelectedIds(new Set());
        setDrafts({});
        setSheetOpen(false);
        return;
      }
      const result = await parameterActions.stashChanges(itemsToStash);
      if (notifyActionFailure(result)) {
        return;
      }
      setSelectedIds(new Set());
      setDrafts({});
      setSheetOpen(false);
    } finally {
      setStashingRound(false);
    }
  };
  const previewItems = pendingSubmissionItems;
  const submitButtonText = selectedIds.size > 0 ? `提交本轮 (${selectedIds.size} 项)` : "提交本轮";
  const roundActions =
    modifiedParameters.length > 0 ? (
      <div className="parameters-bottom-actions">
        <button className="button subtle" type="button" disabled={!effectiveCanEdit || pendingSubmissionItems.length === 0 || stashingRound} onClick={stashRound}>
          暂存本轮{pendingSubmissionItems.length > 0 ? ` (${pendingSubmissionItems.length} 项)` : ""}
        </button>
        <button className="button primary" type="button" disabled={!effectiveCanEdit || !allSelectedDraftsAreSubmittable} onClick={openSubmitPreview}>
          {submitButtonText}
        </button>
      </div>
    ) : null;
  const clearFilters = () => {
    setSearchQuery("");
    setRiskFilters(new Set());
    setModuleFilters(new Set());
  };
  useTopBarActions(
    <>
      {!isApiMode ? (
        <button
          className="button subtle"
          type="button"
          onClick={() =>
            exportProjectParametersAsExcel(
              filteredParameters.map((parameter) => ({
                propertyKey: parameter.name,
                driverModule: parameter.module,
                instanceName: parameter.modulePath?.at(-1) ?? null,
                locator: parameter.sourceNodePath ?? null,
                effectiveValue: { kind: "strings" as const, values: [parameter.currentValue] },
                schemaVersion: null
              })),
              activeProject?.code ?? resolvedProjectId
            )
          }
        >
          导出 Excel
        </button>
      ) : null}
      {effectiveCanEdit ? (
        <button
          className="button subtle"
          type="button"
          onClick={() => onNavigate(changeCenterHref("mine", { project: resolvedProjectId || undefined }))}
        >
          我的提交
        </button>
      ) : null}
    </>,
    [activeProject?.code, effectiveCanEdit, filteredParameters, isApiMode, onNavigate, resolvedProjectId]
  );

  const workbenchNotice = initializationLocked || archivedLinkNotice || historicalLinkNotice ? (
    <>
        {initializationLocked ? (
          <div className="permission-inline-note" role="status">
            <strong>初始化待审阅</strong>
            <span>该项目可查看，初始化通过前暂不可提交普通参数变更。</span>
          </div>
        ) : null}
        {archivedLinkNotice ? (
          <div className="parameter-archived-link-banner" role="status" aria-live="polite">
            <div className="parameter-archived-link-banner__body">
              <strong>该参数旧链接已归档</strong>
              <span>
                参数 <code>{archivedLinkNotice.parameterId}</code> 已在 Catalog 切换中归档，不再是当前参数数据，
                也不会被读入本页的编辑与提交流程。历史记录与发布历史仍然保留。
              </span>
              <span className="parameter-archived-link-banner__meta">
                诊断：{archivedLinkNotice.diagnostic}
                {archivedLinkNotice.migrationEvidenceId
                  ? ` · 迁移证据：${archivedLinkNotice.migrationEvidenceId}`
                  : ""}
              </span>
            </div>
            <button
              type="button"
              className="parameter-archived-link-banner__dismiss"
              onClick={() => setArchivedLinkNotice(null)}
            >
              知道了
            </button>
          </div>
        ) : null}
        {historicalLinkNotice ? (
          <div className="permission-inline-note" role="status" aria-live="polite">
            <strong>旧参数链接仅供历史参考</strong>
            <span>{historicalLinkNotice} 不会按名称猜测或载入旧参数数据。</span>
            <code>{contextQuery.parameterId}</code>
          </div>
        ) : null}
    </>
  ) : null;

  return (
    <WorkbenchLayout title="项目参数">
      <ConfirmDialog open={leaveOpen} title="放弃未保存的修改？" description="离开当前项目参数会丢弃尚未保存的修改。" confirmLabel="放弃并离开" cancelLabel="继续编辑" tone="danger" onConfirm={() => finishLeave(true)} onCancel={() => finishLeave(false)} />
      <div className="parameters-page-layout">
        {returnPath ? <div className="permission-inline-note mb-3 items-center"><button type="button" className="button subtle sm" onClick={() => onNavigate(returnPath)}>返回参数库</button><span>返回原定义与筛选上下文</span></div> : null}
        {needsHandoffResolution && !currentHandoff ? <p role="status">正在确认实例所属项目和配置集…</p> : needsHandoffResolution && currentHandoff?.error && handoffDefinition ? <div role="alert"><p>该实例不可用，或不属于指定的项目和配置集。请返回参数库重新选择。</p><button type="button" className="button subtle sm" onClick={() => setHandoffRetry((value) => value + 1)}>重试</button></div> : isApiMode && !resolvedProjectId ? <SectionEmpty message="请先选择项目，或由管理员创建项目。" /> : isApiMode ? (
          <ApiProjectTopologyWorkspace
            key={`${resolvedProjectId}:${currentHandoff?.setId ?? "default"}`}
            projectId={resolvedProjectId}
            organizationId={organizationId}
            projectName={activeProject?.name}
            notice={workbenchNotice || currentHandoff?.error ? <>{workbenchNotice}{currentHandoff?.error ? <p role="status">关联参数在当前项目中不可用。</p> : null}</> : undefined}
            requestedBindingId={!currentHandoff?.error && contextQuery.projectId === resolvedProjectId ? contextQuery.bindingId : ""}
            requestedConfigSetId={currentHandoff?.setId}
            requestedFormat={handoffParams.get("format") === "json" ? "json" : handoffParams.get("format") === "dts" ? "dts" : undefined}
            canEdit={effectiveCanEdit}
            layoutMode={topologyLayoutMode}
            runtimeMode="api"
            topologyRepository={topologyRepository}
            reloadRepository={reloadRepository}
            canonicalRepository={canonicalRepository}
            parameterFileRepository={parameterFileRepository}
            listConfigSets={listConfigSets}
            loadProjectParameters={loadProjectParameters}
            listDrafts={listDrafts}
            deleteDraft={deleteDraft}
            listWorkflowAssignees={parameterActions?.listWorkflowAssignees}
            canManageRoles={effectiveCanManageRoles}
            submitBindingChanges={parameterActions?.submitChanges}
            onNavigate={onNavigate}
          />
        ) : (
          <>
          {workbenchNotice}
          <div className="workbench-one-col parameters-workbench-main">
          <section className="workbench-main">
            {modifiedParameters.length > 0 ? (
              <section className="modified-parameters-section" aria-label="本轮已修改参数区">
                <ParametersTable
                  rows={modifiedParameters}
                  targetValues={targetValues}
                  totalRows={modifiedParameters.length}
                  ariaLabel="本轮已修改参数表"
                  title="本轮已修改参数"
                  description="这些参数已从检索结果中移出，可在这里集中确认目标值并提交本轮。"
                  showToolbar={false}
                  searchQuery=""
                  valueColumnLabel="当前 → 目标"
                  selectedIds={selectedIds}
                  onSelectedIdsChange={handleSelectedIdsChange}
                  focusedId={focusedId}
                  onFocusRow={handleFocusRow}
                  modifiedIds={modifiedIds}
                  onEditRow={handleEditRow}
                  stashedIds={stashedIds}
                  canEdit={effectiveCanEdit}
                />
                {roundActions}
              </section>
            ) : null}
            <ParametersTable
              rows={searchParameters}
              totalRows={projectParameters.length}
              ariaLabel="检索参数表"
              title="检索参数"
              description="按名称、模块或重要性筛选参数。点击编辑只会打开草稿，提交参数后才会移到上方的本轮已修改参数表。"
              searchQuery={searchQuery}
              searchMatchHints={searchMatchHints}
              onSearchQueryChange={setSearchQuery}
              onClearFilters={clearFilters}
              filters={
                <ModuleTreeSelect
                  label="模块"
                  mode="multi-filter"
                  nodes={moduleNodes}
                  value={Array.from(moduleFilters)}
                  onChange={(next) => setModuleFilters(new Set(Array.isArray(next) ? next : [next]))}
                />
              }
              columnFilters={[
                {
                  key: "module",
                  label: "模块",
                  groupLabel: "模块筛选",
                  mode: "tree",
                  treeNodes: moduleFilterNodes,
                  selectedTreeIds: Array.from(moduleFilters),
                  onTreeChange: (next) => setModuleFilters(new Set(next)),
                  onClear: () => setModuleFilters(new Set()),
                  treeSearchable: true
                },
                {
                  key: "risk",
                  label: "重要性",
                  groupLabel: "重要性筛选",
                  values: ["High", "Medium", "Low"],
                  selectedValues: Array.from(riskFilters),
                  renderLabel: (risk) => `${riskLabels[risk as Exclude<ParameterRiskFilter, "All">]} ${
                    projectParameters.filter((parameter) => parameter.risk === risk).length
                  }`,
                  onToggle: (risk) => {
                    setRiskFilters((current) => {
                      const next = new Set(current);
                      const typedRisk = risk as ParameterRiskFilter;
                      if (next.has(typedRisk)) {
                        next.delete(typedRisk);
                      } else {
                        next.add(typedRisk);
                      }
                      return next;
                    });
                  },
                  onClear: () => setRiskFilters(new Set())
                }
              ]}
              selectedIds={selectedIds}
              onSelectedIdsChange={handleSelectedIdsChange}
              focusedId={focusedId}
              onFocusRow={handleFocusRow}
              modifiedIds={modifiedIds}
              onEditRow={handleEditRow}
              stashedIds={stashedIds}
              canEdit={effectiveCanEdit}
            />
          </section>
        </div>
          {effectiveCanEdit && draftDialogItems.length > 0 && sheetOpen ? (
          <ParameterDraftDialog
            open
            title="修改草稿"
            description="保存草稿后才会加入本轮草稿，提交参数后才会进入上方的本轮已修改参数表。"
            drafts={draftDialogItems}
            focusedParameterId={focusedId}
            canEdit={effectiveCanEdit}
            savedParameterIds={savedParameterIds}
            onClose={handleCloseDraftDialog}
            onClearAll={clearAllDrafts}
            onRemoveItem={removeDraftItem}
            onUpdateDraft={updateDraft}
            onSaveDraft={saveDraft}
            onSubmit={submitParameterToModifiedTable}
            onViewSubmissions={() => onNavigate(changeCenterHref("mine", { project: resolvedProjectId || undefined }))}
          />
          ) : null}
          </>
        )}
      </div>
      {!isApiMode && confirmOpen && previewItems.length > 0 ? (
        <ParameterSubmissionDialog
          items={previewItems}
          candidates={workflowCandidates}
          onCancel={() => setConfirmOpen(false)}
          onConfirm={submitRound}
          submitting={submittingRound}
        />
      ) : null}
    </WorkbenchLayout>
  );
}

function isComplexSubmissionItem(item: ParameterDraftItem & { parameter: ParameterRecord }) {
  return shouldSummarizeComplexParameter(item.parameter, item.parameter.currentValue, item.targetValue);
}

function getSubmissionLineCount(value: string) {
  return value ? value.split(/\r?\n/).length : 0;
}

function ParameterSubmissionDialog({
  items,
  candidates,
  onCancel,
  onConfirm,
  submitting
}: {
  items: Array<ParameterDraftItem & { parameter: ParameterRecord }>;
  candidates: {
    hardwareCommitters: Array<{ id: string; name: string }>;
    softwareCommitters: Array<{ id: string; name: string }>;
    softwareUsers: Array<{ id: string; name: string }>;
  };
  onCancel: () => void;
  onConfirm: (assignees: { hardwareCommitterId: string; softwareCommitterId: string; softwareUserId: string }) => void;
  submitting: boolean;
}) {
  const [hardwareCommitterId, setHardwareCommitterId] = useState(candidates.hardwareCommitters[0]?.id ?? "");
  const [softwareCommitterId, setSoftwareCommitterId] = useState(candidates.softwareCommitters[0]?.id ?? "");
  const [softwareUserId, setSoftwareUserId] = useState(candidates.softwareUsers[0]?.id ?? "");
  const canSubmit = Boolean(hardwareCommitterId && softwareCommitterId && softwareUserId);
  const hasComplexItems = items.some(isComplexSubmissionItem);
  const submitWithAssignees = () => {
    if (!canSubmit || submitting) {
      return;
    }
    onConfirm({ hardwareCommitterId, softwareCommitterId, softwareUserId });
  };

  return (
    <ModalDialog
      open
      onDismiss={submitting ? undefined : onCancel}
      className={["submission-dialog", hasComplexItems ? "submission-dialog--wide" : ""].filter(Boolean).join(" ")}
    >
      {({ titleId }) => (
        <>
        <div className="submission-dialog-head">
          <div>
            <span className="eyebrow" id={titleId}>参数提交预览</span>
            <p>本轮提交包含 {items.length} 个参数修改，确认后进入硬件与软件协同审阅流程。</p>
          </div>
          <Badge variant="secondary">差异预览</Badge>
        </div>
        <div className="submission-assignee-grid" aria-label="后续流程处理人">
          <label>
            <span>硬件 MDE</span>
            <SelectControl value={hardwareCommitterId} onValueChange={setHardwareCommitterId} ariaLabel="硬件 MDE"
              options={candidates.hardwareCommitters.map((user) => ({ value: user.id, label: user.name }))} />
          </label>
          <label>
            <span>软件 MDE</span>
            <SelectControl value={softwareCommitterId} onValueChange={setSoftwareCommitterId} ariaLabel="软件 MDE"
              options={candidates.softwareCommitters.map((user) => ({ value: user.id, label: user.name }))} />
          </label>
          <label>
            <span>软件开发</span>
            <SelectControl value={softwareUserId} onValueChange={setSoftwareUserId} ariaLabel="软件开发"
              options={candidates.softwareUsers.map((user) => ({ value: user.id, label: user.name }))} />
          </label>
        </div>
        <div className="submission-diff-list">
          {items.map((item) => {
            const isComplexItem = isComplexSubmissionItem(item);

            return (
              <article
                className={["submission-diff-card", isComplexItem ? "submission-diff-card--complex" : ""].filter(Boolean).join(" ")}
                key={item.parameterId}
              >
                <div className="submission-diff-card__head">
                  <div>
                    <strong>{item.parameter.name}</strong>
                    <small>{item.parameter.module} · {riskLabels[item.parameter.risk]}</small>
                  </div>
                  {isComplexItem ? <span>复杂配置</span> : null}
                </div>
                {isComplexItem ? (
                  <>
                    <div className="submission-preview-meta-row" aria-label={`${item.parameter.name} 提交摘要`}>
                      <span>DTS / 多行参数</span>
                      <span>当前 {getSubmissionLineCount(item.parameter.currentValue)} 行</span>
                      <span>目标 {getSubmissionLineCount(item.targetValue)} 行</span>
                    </div>
                    <ParameterValueDiff baseValue={item.parameter.currentValue || "-"} targetValue={item.targetValue || "-"} />
                  </>
                ) : (
                  <>
                    <div className="diff-values">
                      <span className="diff-before">{item.parameter.currentValue}{item.parameter.unit}</span>
                      <span>→</span>
                      <span className="diff-after">{item.targetValue}{item.parameter.unit}</span>
                    </div>
                    {item.parameter.configFormat ? (
                      <div className="submission-config-format">
                        <code className="config-before">{item.parameter.configFormat}</code>
                        <code className="config-after">{item.parameter.configFormat.replace(/=.*$/, `=${item.targetValue}`)}</code>
                      </div>
                    ) : null}
                  </>
                )}
                {item.reason ? <p>{item.reason}</p> : null}
              </article>
            );
          })}
        </div>
        <div className="dialog-actions">
          <button className="button subtle" type="button" disabled={submitting} onClick={onCancel}>
            返回修改
          </button>
          <button className="button primary" type="button" disabled={!canSubmit || submitting} onClick={submitWithAssignees}>
            {submitting ? "提交中" : "确认提交"}
          </button>
        </div>
        </>
      )}
    </ModalDialog>
  );
}
