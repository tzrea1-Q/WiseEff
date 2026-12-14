import { Button, Input, Tag, type InputRef } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { RowActionMenu, type RowActionMenuProps } from "@/components/common/RowActionMenu";
import { SelectControl } from "@/components/common/SelectControl";
import { ViewSwitch } from "@/components/ui/view-switch";
import { listAllCanonicalPages } from "@/application/parameter-catalog/listAllCanonicalPages";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, LoaderCircle, RefreshCw } from "lucide-react";

import {
  isCatalogActionEnabled,
  catalogActionsForSession,
  mayRegisterInOrganization,
  type CatalogActorKind
} from "@/application/parameter-catalog/authority";
import {
  deriveCatalogDomainState,
  catalogStateFromFailure,
  type CatalogDomainState
} from "@/application/parameter-catalog/states";
import { createGovernanceIdempotencyKey } from "@/features/parameter-catalog-governance/governanceState";
import { openBatchRegistration } from "@/features/parameter-catalog-governance/batchRegistrationHandoff";
import {
  RegistrationDialog,
  type RegistrationModuleOption,
  type RegistrationSubjectImpact,
  type SubjectEditorOptions
} from "@/features/parameter-catalog-governance/RegistrationDialog";
import { RegistrationLifecycleDialog } from "@/features/parameter-catalog-governance/RegistrationLifecycleDialog";
import { RegistrationOwnerDialog } from "@/features/parameter-catalog-governance/RegistrationOwnerDialog";
import { SharedDtsiSubjectCreation } from "@/features/shared-dtsi/SharedDtsiSubjectCreation";
import type { ApiClient } from "@/infrastructure/http/apiClient";
import { publicationSurfaceAdvisory, type PublicationSurfaceItem } from "@/features/parameter-catalog-governance/publicationSurface";
import type { ParameterCatalogGovernanceRepository } from "@/application/ports/ParameterCatalogGovernanceRepository";
import type { ParameterCatalogRepository } from "@/application/ports/ParameterCatalogRepository";
import type {
  CatalogDefinitionListResponse,
  CatalogPlacementResponse,
  CatalogRegistrationListResponse,
  CatalogSubjectResponse
} from "@/infrastructure/http/parameterCatalogDtos";
import type { CatalogResponseWithEtag } from "@/infrastructure/http/parameterCatalogClient";
import type { ParameterModule } from "@/domain/parameter-topology/moduleRegistry";
import { presentError } from "@/infrastructure/http/presentError";
import { buildCatalogHref, EMPTY_CATALOG_URL_ANCHOR } from "@/application/parameter-catalog/urlAnchor";
import { collectSubtreeModuleIds } from "@/domain/modules/moduleTree";
import { toAttributionFlatNodes } from "@/components/parameter-topology/moduleAttributionTreeUtils";
import type { ModuleTreeSubject } from "@/components/parameter-topology/ModuleAttributionTree";
import { belongsToUnregisteredGroup, CATALOG_UNREGISTERED_GROUP_ID } from "@/features/parameter-catalog/catalogModuleScope";
import { modulePathSegments } from "@/components/admin/moduleManagementTreeUtils";
import { SubjectRecognitionDialog } from "./SubjectRecognitionDialog";
import { SubjectIdentityPublicationDialog } from "@/features/parameter-catalog-governance/SubjectIdentityPublicationDialog";

const SUBJECT_KIND_LABEL: Record<CatalogSubjectResponse["item"]["type"], string> = {
  driver: "驱动",
  "node-type": "节点类型",
  "configuration-schema": "配置规范"
};

const SUBJECTS_PER_PAGE = 10;

export { listAllCanonicalPages } from "@/application/parameter-catalog/listAllCanonicalPages";

function subjectTypeLabel(type: CatalogSubjectResponse["item"]["type"]): string {
  return SUBJECT_KIND_LABEL[type];
}

type CatalogPlacementResponseWithEtag = CatalogResponseWithEtag<CatalogPlacementResponse>;

function placementEtag(response: CatalogPlacementResponseWithEtag): string | null {
  return response.etag?.trim() || null;
}

type SubjectRow = CatalogSubjectResponse["item"];
type RegistrationRow = CatalogRegistrationListResponse["items"][number];

function navigationParent(subject: SubjectRow, registration?: RegistrationRow): string | null {
  const current = registration ?? subject.registration;
  if (current.status === "retired") return null;
  if (belongsToUnregisteredGroup(current) && subject.membership.status === "active") return CATALOG_UNREGISTERED_GROUP_ID;
  return current.status === "active" ? current.placement?.moduleId ?? null : null;
}
type Inventory = { subjects: SubjectRow[]; registrations: RegistrationRow[]; releaseId: string };

type DefinitionState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; items: CatalogDefinitionListResponse["items"] }
  | { status: "empty" }
  | { status: "error"; message: string };

export type CanonicalSubjectPlacementPanelProps = {
  apiClient?: ApiClient;
  currentPersonId?: string;
  catalog: ParameterCatalogRepository;
  governance: ParameterCatalogGovernanceRepository;
  organizationId: string;
  actor: CatalogActorKind;
  sessionPermissions?: readonly string[] | null;
  canAdmin?: boolean;
  modules?: readonly ParameterModule[];
  onChanged?: () => void | Promise<void>;
  selectedModuleId?: string | null;
  selectedSubjectId?: string | null;
  onTreeSubjectsChange?: (subjects: ModuleTreeSubject[]) => void;
  refreshKey?: number;
  onNavigate?: (path: string) => void;
  search?: string;
  visibleModuleIds?: readonly string[] | null;
  onCreateBusinessModule?: () => void;
};

/**
 * Canonical subject/placement read surface for the module administration page.
 * The public parameter-module tree remains a separate shared surface below it;
 * this panel never uses the legacy driver registry as a subject identity.
 */
export function CanonicalSubjectPlacementPanel({
  apiClient,
  currentPersonId = "",
  catalog,
  governance,
  organizationId,
  actor,
  sessionPermissions,
  canAdmin = false,
  modules = [],
  onChanged,
  selectedModuleId,
  selectedSubjectId,
  onTreeSubjectsChange,
  refreshKey = 0,
  onNavigate,
  search: searchProp,
  visibleModuleIds,
  onCreateBusinessModule
}: CanonicalSubjectPlacementPanelProps) {
  const [domainState, setDomainState] = useState<CatalogDomainState>({
    kind: "loading",
    catalogReleaseId: null,
    stale: false,
    writesEnabled: false
  });
  const [catalogReleaseId, setCatalogReleaseId] = useState("");
  const [subjects, setSubjects] = useState<SubjectRow[]>([]);
  const [registrations, setRegistrations] = useState<RegistrationRow[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(true);
  const [inventoryComplete, setInventoryComplete] = useState(false);
  const inventoryReady = inventoryComplete && !refreshing;
  const [localSearch, setLocalSearch] = useState("");
  const params = useMemo(() => new URLSearchParams(searchProp ?? localSearch), [searchProp, localSearch]);
  const [createSubjectOpen, setCreateSubjectOpen] = useState(false);
  const [createOwnerSubjectId, setCreateOwnerSubjectId] = useState<string | undefined>();
  const [recognitionSubject, setRecognitionSubject] = useState<{ registrationId: string; subject: SubjectRow } | null>(null);
  const [identitySubjectId, setIdentitySubjectId] = useState<string | null>(null);
  const [publicationSurface, setPublicationSurface] = useState<PublicationSurfaceItem | null>(null);
  const [publicationError, setPublicationError] = useState("");
  const [publicationRefresh, setPublicationRefresh] = useState(0);
  const sessionActions = catalogActionsForSession({ actor, permissions: sessionPermissions });
  const canAuthorSubject = canAdmin && sessionActions.includes("preview-publication");
  const canManageIdentity = actor === "platform-admin" && sessionActions.some(action =>
    action === "preview-publication" || action === "review-high-risk-publication" || action === "publish-publication");
  const identitySubject = subjects.find(subject => subject.id === identitySubjectId);
  const canCreateSubject = canAuthorSubject && isCatalogActionEnabled(actor, "preview-publication", domainState, sessionPermissions);
  useEffect(() => {
    let cancelled = false;
    setPublicationSurface(null);
    setPublicationError("");
    if (!canAuthorSubject && !canManageIdentity) return;
    void Promise.resolve().then(async () => {
      if (cancelled) return;
      const { item } = await catalog.getPublicationSurface();
      if (!cancelled) setPublicationSurface(item);
    }).catch(() => { if (!cancelled) setPublicationError("无法读取目录编写状态，请刷新规范数据后重试。"); });
    return () => { cancelled = true; };
  }, [catalog, organizationId, canAuthorSubject, canManageIdentity, refreshKey, publicationRefresh]);
  const subjectCreationRequested = createSubjectOpen || params.get("createSubject") === "1";
  const publicationAdvisory = publicationSurface ? publicationSurfaceAdvisory(publicationSurface) : null;
  const closeSubjectCreation = () => {
    setCreateSubjectOpen(false);
    setCreateOwnerSubjectId(undefined);
    const sourceReturn=params.get("sourceReturn");
    if(params.has("sourceResource") && sourceReturn?.startsWith("/parameter-admin/sources?") && onNavigate){onNavigate(sourceReturn);return;}
    if (params.has("createSubject")) updateQuery({ createSubject: null, returnTo: null });
  };
  const search = params.get("subjectQ") ?? "";
  const requestedKind = params.get("subjectKind") ?? "all";
  const typeFilter = Object.hasOwn(SUBJECT_KIND_LABEL, requestedKind) ? requestedKind : "all";
  const registrationFilter = ["registered", "unregistered", "retired", "all-statuses"].includes(params.get("subjectRegistration") ?? "") ? params.get("subjectRegistration")! : "all";
  const definitionsFilter = ["with", "without"].includes(params.get("subjectDefinitions") ?? "") ? params.get("subjectDefinitions")! : "all";
  const pageParameter = Number(params.get("subjectPage"));
  const requestedPage = Number.isSafeInteger(pageParameter) && pageParameter > 0 ? pageParameter - 1 : 0;
  const [localExpandedSubject, setLocalExpandedSubject] = useState<string | null>(selectedSubjectId ?? null);
  useEffect(() => setLocalExpandedSubject(selectedSubjectId ?? null), [selectedSubjectId]);
  const expandedSubjectId = selectedSubjectId && !onNavigate
    ? localExpandedSubject
    : params.get("expandedSubject");
  const updateQuery = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(patch)) {
      if (value === null || value === "" || value === "all") next.delete(key);
      else next.set(key, value);
    }
    if (searchProp !== undefined && onNavigate) onNavigate(`/parameter-admin/modules${next.size ? `?${next}` : ""}`);
    else setLocalSearch(next.toString());
  };
  const readGeneration = useRef(0);
  const readScope = useMemo(() => ({ catalog, governance, organizationId }), [catalog, governance, organizationId]);
  const pendingRead = useRef<{ scope: typeof readScope; promise: Promise<Inventory | null> } | null>(null);
  const completedRead = useRef<{ scope: typeof readScope; releaseId: string } | null>(null);
  const placementGeneration = useRef(0);
  const requestedEditorFocus = useRef<"recognition" | "placement" | null>(null);
  const editorTrigger = useRef<HTMLElement | null>(null);
  const searchInput = useRef<InputRef>(null);
  const [openingSubjectId, setOpeningSubjectId] = useState<string | null>(null);
  const [lifecycleDialog, setLifecycleDialog] = useState<{ intent: "retire-registration" | "restore-registration"; subject: SubjectRow; registrationId?: string } | null>(null);
  const [ownerDialog, setOwnerDialog] = useState<{ subject: SubjectRow; registrationId: string } | null>(null);
  const [lifecycleNotice, setLifecycleNotice] = useState("");
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [definitionRefresh, setDefinitionRefresh] = useState(0);
  const [definitionStates, setDefinitionStates] = useState<Map<string, DefinitionState>>(
    () => new Map()
  );
  const [placementDialog, setPlacementDialog] = useState<{
    intent: "register-subject" | "update-placement";
    subject: SubjectRow;
    registrationId?: string;
    ifMatch?: string;
    subjectImpact?: RegistrationSubjectImpact;
    currentModuleName?: string;
    currentModuleId?: string | null;
    displayAlias?: { value: string; registrationEtag: string };
  } | null>(null);

  useEffect(() => {
    const section = requestedEditorFocus.current;
    if (!section || (section === "recognition" ? !recognitionSubject : !ownerDialog && !placementDialog)) return;
    document.getElementById(`subject-editor-tab-${section}`)?.focus();
    requestedEditorFocus.current = null;
  }, [recognitionSubject, ownerDialog, placementDialog]);
  useEffect(() => {
    if (recognitionSubject || ownerDialog || placementDialog || openingSubjectId || !editorTrigger.current) return;
    const trigger = editorTrigger.current;
    editorTrigger.current = null;
    (trigger.isConnected ? trigger : document.getElementById("canonical-subject-placement"))?.focus();
  }, [recognitionSubject, ownerDialog, placementDialog, openingSubjectId]);

  const loadCanonical = useCallback((afterChange = false) => {
    if (!afterChange && pendingRead.current?.scope === readScope) return pendingRead.current.promise;
    const { catalog, governance, organizationId } = readScope;
    const previous = completedRead.current;
    const keepInventory = previous?.scope === readScope;
    const generation = ++readGeneration.current;
    let failed = false;
    let subjectsReceived = false;
    let registrationsReceived = false;
    const isCancelled = () => failed || generation !== readGeneration.current;
    const revealFirstBatch = () => {
      if (subjectsReceived && registrationsReceived) setLoading(false);
    };
    const subjectPages = new Map<string, SubjectRow[]>();
    const publishSubjects = (lifecycle: string, items: SubjectRow[]) => {
      subjectPages.set(lifecycle, items);
      const inventory = [...new Map([...subjectPages.values()].flat().map(item => [item.id, item])).values()];
      setSubjects(inventory);
      subjectsReceived = true;
      revealFirstBatch();
    };
    setRefreshing(true);
    setLoadError(null);
    if (!keepInventory) {
      completedRead.current = null;
      setLoading(true);
      setInventoryComplete(false);
      setCatalogReleaseId("");
      setSubjects([]);
      setRegistrations([]);
      setDefinitionStates(new Map());
      setDomainState({ kind: "loading", catalogReleaseId: null, stale: false, writesEnabled: false });
    }

    // A discarded effect setup must not start network reads.
    const promise = Promise.resolve().then(async () => {
      if (isCancelled()) return null;
      try {
        const document = await catalog.getCatalog();
        if (isCancelled()) return null;
        const nextState = deriveCatalogDomainState({ document });
        if (!document.item) {
          completedRead.current = null;
          setCatalogReleaseId("");
          setSubjects([]);
          setRegistrations([]);
          setInventoryComplete(false);
          setDefinitionStates(new Map());
          setDomainState(nextState);
          return null;
        }

        const release = document.item.catalogReleaseId;
        if (!keepInventory) {
          setDomainState(nextState);
          setCatalogReleaseId(release);
        }
        const [activeSubjects, retiredSubjects, nextRegistrations] = await Promise.all([
          listAllCanonicalPages(
            (query) => catalog.listSubjects(query),
            { catalogReleaseId: release, limit: 100 },
            { isCancelled, onPage: keepInventory ? undefined : (items) => publishSubjects("active", items) }
          ),
          listAllCanonicalPages(
            (query) => catalog.listSubjects(query),
            { catalogReleaseId: release, lifecycle: "retired", limit: 100 },
            { isCancelled, onPage: keepInventory ? undefined : (items) => publishSubjects("retired", items) }
          ),
          listAllCanonicalPages(
            (query) => governance.listRegistrations(organizationId, query),
            { catalogReleaseId: release, limit: 100 },
            { isCancelled, onPage: keepInventory ? undefined : (items) => {
              setRegistrations(items);
              registrationsReceived = true;
              revealFirstBatch();
            } }
          )
        ]);
        if (isCancelled()) return null;
        const nextSubjects = [...new Map([...activeSubjects, ...retiredSubjects].map(item => [item.id, item])).values()];
        if (keepInventory && previous.releaseId !== release) setDefinitionStates(new Map());
        completedRead.current = { scope: readScope, releaseId: release };
        setCatalogReleaseId(release);
        setSubjects(nextSubjects);
        setRegistrations(nextRegistrations);
        setDomainState(nextState);
        setInventoryComplete(true);
        return { subjects: nextSubjects, registrations: nextRegistrations, releaseId: release };
      } catch (error) {
        if (isCancelled()) return null;
        failed = true;
        setInventoryComplete(false);
        setDomainState(catalogStateFromFailure(error));
        setLoadError(presentError(error, "无法加载规范主体归属，请稍后重试。"));
        return null;
      } finally {
        if (generation === readGeneration.current) {
          pendingRead.current = null;
          setLoading(false);
          setRefreshing(false);
        }
      }
    });
    pendingRead.current = { scope: readScope, promise };
    return promise;
  }, [readScope]);

  useEffect(() => {
    void loadCanonical();
    return () => {
      readGeneration.current += 1;
      pendingRead.current = null;
    };
  }, [loadCanonical, refreshKey]);
  useEffect(() => () => { placementGeneration.current += 1; }, [readScope]);

  const registrationBySubjectId = useMemo(() => {
    const map = new Map<string, RegistrationRow>();
    for (const registration of registrations) {
      map.set(registration.subjectId, registration);
    }
    return map;
  }, [registrations]);
  const subjectIndexes = useMemo(() => new Map(subjects.map((subject, index) => [subject.id, index])), [subjects]);
  const childCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const subject of subjects) if (subject.ownerSubjectId && subject.membership.status === "active") {
      counts.set(subject.ownerSubjectId, (counts.get(subject.ownerSubjectId) ?? 0) + 1);
    }
    return counts;
  }, [subjects]);

  useEffect(() => {
    if (!onTreeSubjectsChange) return;
    onTreeSubjectsChange(subjects.flatMap((subject) => {
      const registration = registrationBySubjectId.get(subject.id);
      const parent = navigationParent(subject, registration);
      return parent ? [{ id: subject.id, moduleId: parent === CATALOG_UNREGISTERED_GROUP_ID ? null : parent, name: subject.canonicalName,
        ...(registration?.displayAlias ? { displayAlias: registration.displayAlias } : {}),
        kind: subject.type, definitionCount: subject.definitionCounts.active, ...(subject.ownerSubjectId ? { ownerSubjectId: subject.ownerSubjectId } : {}) }] : [];
    }));
  }, [onTreeSubjectsChange, subjects, registrationBySubjectId]);

  const selectedModuleIds = useMemo(() => {
    if (!selectedModuleId) return null;
    return collectSubtreeModuleIds(toAttributionFlatNodes(modules), [selectedModuleId]);
  }, [modules, selectedModuleId]);
  const filteredSubjects = useMemo(() => {
    const token = search.trim().toLowerCase();
    return subjects.filter((subject) => {
      if (selectedSubjectId) return subject.id === selectedSubjectId;
      const registration = registrationBySubjectId.get(subject.id);
      const placement = registration?.status === "active" ? registration.placement
        : subject.registration.status !== "unregistered" ? subject.registration.placement : undefined;
      if (selectedModuleIds && (!placement?.moduleId || !selectedModuleIds.has(placement.moduleId))) return false;
      if (visibleModuleIds && !visibleModuleIds.includes(navigationParent(subject, registration) ?? placement?.moduleId ?? "")) return false;
      if (typeFilter !== "all" && subject.type !== typeFilter) return false;
      const registered = (registration?.status ?? subject.registration.status) === "active";
      const retired = (registration?.status ?? subject.registration.status) === "retired";
      if (registrationFilter === "all" && retired) return false;
      if (registrationFilter === "registered" && !registered) return false;
      if (registrationFilter === "retired" && !retired) return false;
      if (registrationFilter === "unregistered" && (registration?.status ?? subject.registration.status) !== "unregistered") return false;
      if (definitionsFilter === "with" && subject.definitionCounts.active === 0) return false;
      if (definitionsFilter === "without" && subject.definitionCounts.active !== 0) return false;
      if (!token) return true;
      return [subject.canonicalName, subject.id, ...subject.aliases]
        .join(" ")
        .toLowerCase()
        .includes(token);
    }).sort((left, right) => {
      const leftIndex = subjectIndexes.get(left.ownerSubjectId ?? left.id) ?? subjectIndexes.get(left.id)!;
      const rightIndex = subjectIndexes.get(right.ownerSubjectId ?? right.id) ?? subjectIndexes.get(right.id)!;
      return leftIndex - rightIndex || Number(Boolean(left.ownerSubjectId)) - Number(Boolean(right.ownerSubjectId)) ||
        subjectIndexes.get(left.id)! - subjectIndexes.get(right.id)!;
    });
  }, [search, subjects, subjectIndexes, typeFilter, registrationBySubjectId, selectedModuleIds, selectedSubjectId, registrationFilter, definitionsFilter, visibleModuleIds]);
  const subjectGroups = useMemo(() => {
    const groups = new Map<string, SubjectRow[]>();
    for (const subject of filteredSubjects) {
      const key = subject.ownerSubjectId ?? subject.id;
      const group = groups.get(key) ?? [];
      group.push(subject);
      groups.set(key, group);
    }
    return [...groups.values()];
  }, [filteredSubjects]);
  const subjectPageCount = Math.max(1, Math.ceil(subjectGroups.length / SUBJECTS_PER_PAGE));
  const subjectPage = Math.min(requestedPage, subjectPageCount - 1);
  const visibleSubjects = subjectGroups.slice(
    subjectPage * SUBJECTS_PER_PAGE,
    (subjectPage + 1) * SUBJECTS_PER_PAGE
  ).flat();
  const moduleLabels = useMemo(() => {
    const flat = toAttributionFlatNodes(modules);
    return new Map(flat.map((module) => [module.id, modulePathSegments(module, flat).join(" / ")]));
  }, [modules]);

  const moduleImpactById = useMemo(() => {
    const summary = new Map<string, { subjects: number; definitions: number | null }>();
    const subjectsById = new Map(subjects.map((subject) => [subject.id, subject]));
    for (const registration of registrations) {
      const moduleId = registration.placement.moduleId;
      if (!moduleId) continue;
      const current = summary.get(moduleId) ?? { subjects: 0, definitions: 0 };
      current.subjects += 1;
      const subject = subjectsById.get(registration.subjectId);
      current.definitions = subject && current.definitions !== null ? current.definitions + subject.definitionCounts.active : null;
      summary.set(moduleId, current);
    }
    return summary;
  }, [registrations, subjects]);

  const moduleOptions = useMemo<RegistrationModuleOption[]>(() => modules
    .filter((module) => module.kind === "business" || (module.kind === "unclassified" && module.parentId === null))
    .map((module) => {
      const impact = moduleImpactById.get(module.id);
      return { id: module.id, displayName: moduleLabels.get(module.id) ?? module.name, kind: module.kind,
        impactSummary: impact ? `当前 ${impact.subjects} 个主体、${impact.definitions === null ? "有效定义统计暂不可用" : `${impact.definitions} 个有效定义`}` : "当前无主体" };
    })
    .sort((left, right) => left.displayName.localeCompare(right.displayName, "zh-Hans")),
  [moduleImpactById, modules, moduleLabels]);

  const activeSubjectCount = useMemo(
    () => filteredSubjects.filter((subject) => subject.membership.status === "active" &&
      (registrationBySubjectId.get(subject.id)?.status ?? subject.registration.status) !== "retired").length,
    [filteredSubjects, registrationBySubjectId]
  );
  const hasExpandedSubject = subjects.some((subject) => subject.id === expandedSubjectId);

  useEffect(() => {
    if (!expandedSubjectId || !catalogReleaseId || loading || !hasExpandedSubject) return;
    let cancelled = false;
    setDefinitionStates((current) => new Map(current).set(expandedSubjectId, { status: "loading" }));
    void (async () => { try {
      const items = await listAllCanonicalPages(
        (query) => catalog.listDefinitions(query),
        {
          subjectId: expandedSubjectId,
          lifecycle: "active",
          catalogReleaseId,
          limit: 100
        },
        { isCancelled: () => cancelled }
      );
      if (cancelled) return;
      setDefinitionStates((current) =>
        new Map(current).set(
          expandedSubjectId,
          items.length > 0 ? { status: "ready", items } : { status: "empty" }
        )
      );
    } catch (error) {
      if (cancelled) return;
      setDefinitionStates((current) =>
        new Map(current).set(expandedSubjectId, {
          status: "error",
          message: presentError(error, "无法加载该主体的有效定义。")
        })
      );
    } })();
    return () => { cancelled = true; };
  }, [catalog, organizationId, catalogReleaseId, expandedSubjectId, loading, hasExpandedSubject, definitionRefresh]);

  const openRegistration = (subject: SubjectRow) => {
    if (!inventoryReady) return;
    placementGeneration.current += 1;
    setOpeningSubjectId(null);
    setPlacementDialog({
      intent: "register-subject",
      subject,
      subjectImpact: {
        activeDefinitionCount: subject.definitionCounts.active,
        childCount: childCounts.get(subject.id) ?? 0,
        bindingCount: null,
        projectCount: null
      }
    });
  };

  const openPlacement = async (subject: SubjectRow, registrationId: string) => {
    if (!inventoryReady || openingSubjectId === subject.id) return;
    const generation = ++placementGeneration.current;
    setOpeningSubjectId(subject.id);
    setRowErrors((current) => ({ ...current, [subject.id]: "" }));
    try {
      const [registration, placement] = await Promise.all([
        governance.getRegistration(organizationId, registrationId),
        governance.getPlacement(organizationId, registrationId)
      ]);
      if (generation !== placementGeneration.current) return;
      const ifMatch = placementEtag(placement);
      if (!ifMatch) {
        setRowErrors((current) => ({ ...current, [subject.id]: "当前归属缺少可用版本条件，无法安全调整；请刷新后重试。" }));
        return;
      }
      const placementModuleId = placement.item.moduleId;
      const placementDisplayName = placement.item.displayName;
      const currentModule = modules.find((module) => module.id === placementModuleId);
      const currentPath = moduleLabels.get(placementModuleId ?? "") ??
        placementDisplayName ??
        placementModuleId;
      const currentModuleName = currentPath && (currentModule?.kind === "driver-group" || currentModule?.kind === "node-type")
        ? `${currentPath}（遗留技术模块）` : currentPath;
      const impact = registration.item.impact;
      if (!impact) {
        setRowErrors((current) => ({ ...current, [subject.id]: "当前主体缺少影响数据，无法安全调整归属；请刷新后重试。" }));
        return;
      }
      setRecognitionSubject(null);
      setOwnerDialog(null);
      setPlacementDialog({
        intent: "update-placement",
        subject,
        registrationId,
        ifMatch,
        subjectImpact: {
          activeDefinitionCount: subject.definitionCounts.active,
          childCount: childCounts.get(subject.id) ?? 0,
          bindingCount: impact.bindingCount,
          projectCount: impact.projectCount
        },
        currentModuleName,
        currentModuleId: placementModuleId,
        displayAlias: { value: registration.item.displayAlias ?? "", registrationEtag: registration.etag ?? "" }
      });
    } catch (error) {
      if (generation === placementGeneration.current) setRowErrors((current) => ({ ...current, [subject.id]: presentError(error, "无法读取当前主体归属，请刷新后重试。") }));
    } finally {
      if (generation === placementGeneration.current) setOpeningSubjectId(null);
    }
  };

  const refreshPlacementEvidence = async () => {
    if (!placementDialog) return;
    const source = placementDialog;
    const generation = ++placementGeneration.current;
    const refreshed = await loadCanonical();
    if (!refreshed) throw new Error("规范数据刷新失败，请重试。");
    const subject = refreshed.subjects.find((item) => item.id === source.subject.id);
    if (!subject) throw new Error("当前发布中找不到该主体，请关闭后重新选择。");
    if (!source.registrationId) {
      if (generation === placementGeneration.current) setPlacementDialog((current) => current ? { ...current, subject,
        subjectImpact: { activeDefinitionCount: subject.definitionCounts.active,
          childCount: refreshed.subjects.filter((child) => child.ownerSubjectId === subject.id && child.membership.status === "active").length,
          bindingCount: null, projectCount: null } } : null);
      return;
    }
      const [registration, placement] = await Promise.all([
        governance.getRegistration(organizationId, source.registrationId), governance.getPlacement(organizationId, source.registrationId)
      ]);
      if (generation !== placementGeneration.current) return;
      const ifMatch = placementEtag(placement);
      if (!ifMatch) {
        throw new Error("刷新后仍缺少归属版本条件，未发送写入。");
      }
      const impact = registration.item.impact;
      if (!impact) throw new Error("刷新后缺少主体影响数据，未发送写入。");
      setPlacementDialog((current) => current ? { ...current, subject, ifMatch,
        currentModuleId: placement.item.moduleId,
        displayAlias: { value: registration.item.displayAlias ?? "", registrationEtag: registration.etag ?? "" },
        currentModuleName: (() => {
          const module = modules.find((item) => item.id === placement.item.moduleId);
          const path = moduleLabels.get(placement.item.moduleId ?? "") ?? placement.item.displayName;
          return path && (module?.kind === "driver-group" || module?.kind === "node-type") ? `${path}（遗留技术模块）` : path;
        })(),
        subjectImpact: { activeDefinitionCount: subject.definitionCounts.active,
          childCount: refreshed.subjects.filter((child) => child.ownerSubjectId === subject.id && child.membership.status === "active").length, ...impact } } : null);
  };

  const selectedRegistration = placementDialog
    ? registrationBySubjectId.get(placementDialog.subject.id)
    : undefined;
  const selectedModuleOptions = placementDialog ? moduleOptions : [];
  const newDestinationParents = modules.filter((module) => module.kind === "business" || (module.kind === "unclassified" && module.parentId === null))
    .map((module) => ({ id: module.id, displayName: moduleLabels.get(module.id) ?? module.name, kind: module.kind }));
  const currentDestinationModuleId = placementDialog?.currentModuleId === null ? "" :
    placementDialog?.currentModuleId ??
    selectedRegistration?.placement.moduleId ??
    (placementDialog?.subject.registration.status === "unregistered"
      ? undefined
      : placementDialog?.subject.registration.placement?.moduleId) ??
    (placementDialog?.intent === "update-placement" ? "" : undefined);
  const selectedDestinationModuleId = selectedModuleOptions.some((option) => option.id === currentDestinationModuleId)
    ? currentDestinationModuleId : "";

  const handleCompleted = async () => {
    setPlacementDialog(null);
    await Promise.all([loadCanonical(true), onChanged?.()]);
  };

  const closeEditor = () => {
    requestedEditorFocus.current = null;
    placementGeneration.current += 1;
    setOpeningSubjectId(null);
    setRecognitionSubject(null);
    setOwnerDialog(null);
    setPlacementDialog(null);
  };
  const editorTitle = (subject: SubjectRow) => `${canAdmin ? "编辑" : "查看"}${subject.ownerSubjectId ? "节点" : "主体"}：${subject.canonicalName}`;
  const editorOptions = (subject: SubjectRow, registrationId: string, section: "recognition" | "placement"): SubjectEditorOptions => ({
    title: editorTitle(subject),
    switching: openingSubjectId === subject.id,
    renderNavigation: (requestLeave, busy) => {
      const canEditPlacement = canAdmin && subject.membership.status === "active" &&
        registrationBySubjectId.get(subject.id)?.status === "active" &&
        isCatalogActionEnabled(actor, "update-placement", domainState, sessionPermissions);
      const switching = openingSubjectId === subject.id;
      return <>
        <ViewSwitch variant="tabs" ariaLabel="主体编辑分区" value={section} items={[
          ...(subject.type !== "configuration-schema" ? [{ value: "recognition", label: "识别规则", id: "subject-editor-tab-recognition",
            panelId: "subject-editor-panel", disabled: busy || switching }] : []),
          ...(canEditPlacement ? [{ value: "placement", label: "归属", id: "subject-editor-tab-placement",
            panelId: "subject-editor-panel", disabled: busy || switching || !inventoryReady }] : [])
        ]} onValueChange={next => requestLeave(() => {
          if (next === "recognition") {
            closeEditor();
            requestedEditorFocus.current = "recognition";
            setRecognitionSubject({ subject, registrationId });
          } else if (subject.ownerSubjectId) {
            closeEditor();
            requestedEditorFocus.current = "placement";
            setOwnerDialog({ subject, registrationId });
          } else {
            requestedEditorFocus.current = "placement";
            void openPlacement(subject, registrationId);
          }
        })} />
        {switching ? <p role="status">正在读取归属与引用影响…</p> : null}
        {rowErrors[subject.id] ? <p role="alert">{rowErrors[subject.id]}</p> : null}
      </>;
    }
  });

  return (
    <DesignProvider><section
      className="parameter-module-mapping-panel__grid parameter-canonical-subject-panel"
      aria-label="规范主体归属"
      data-canonical-subject-panel="true"
      id="canonical-subject-placement"
      tabIndex={-1}
    >
      <section>
        <header className="parameter-module-mapping-panel__section-head">
          <div>
            <h4>{selectedModuleId ? `${modules.find((module) => module.id === selectedModuleId)?.name ?? "所选模块"} · 主体与归属` : "规范主体与归属"}</h4>
            <p>
              {!loading && inventoryComplete ? `${activeSubjectCount} 个有效主体。` : ""}查看参数定义，或维护主体的模块归属。
            </p>
          </div>
          <div className="parameter-module-mapping-panel__actions ml-auto">
            <Button {...actionStyle("outline")} htmlType="button"
              onClick={() => {
                if (pendingRead.current) return;
                setPublicationRefresh(value => value + 1);
                void loadCanonical();
                void onChanged?.();
              }}
              disabled={refreshing}
            >
              <RefreshCw
                className={refreshing ? "dts-status-icon dts-status-icon--spin" : undefined}
                size={14}
                aria-hidden="true"
              />
              刷新规范数据
            </Button>
            {canCreateSubject ? <Button {...actionStyle("primary")} htmlType="button"
              disabled={!publicationSurface?.authoringAllowed}
              title={publicationSurface?.authoringAllowed ? undefined : publicationError || "目录当前不可编写"}
              onClick={() => setCreateSubjectOpen(true)}>新增主体</Button> : null}
          </div>
        </header>
        {lifecycleNotice ? <p role="status">{lifecycleNotice}</p> : null}
        {publicationError ? <p role="alert">{publicationError}</p> : null}
        {canCreateSubject && publicationAdvisory ? <p role="status">{publicationAdvisory.message}
          {onNavigate ? <Button {...actionStyle("ghost", "sm")} htmlType="button" onClick={() => onNavigate("/parameter-admin/specs")}>查看目录发布状态</Button> : null}</p> : null}

        {loading ? (
          <p role="status">
            <LoaderCircle className="dts-status-icon dts-status-icon--spin" size={16} aria-hidden="true" />
            正在加载规范主体…
          </p>
        ) : null}
        {loadError ? (
          <p className="parameter-module-mapping-panel__error" role="alert">
            <AlertCircle size={15} aria-hidden="true" /> {loadError}
          </p>
        ) : null}
        {!loading && !inventoryComplete && domainState.kind !== "unpublished" ? <p role="status">
          已加载 {subjects.length} 个主体、{registrations.length} 条登记。{loadError ? "后续记录读取失败。" : "仍在读取后续记录。"}搜索与筛选仅覆盖已加载记录；完整读取前暂不能登记或调整归属。
          {loadError ? <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={() => void loadCanonical()}>重新读取完整目录</Button> : null}
        </p> : null}
        {!loading && !loadError && (!canAdmin || !domainState.writesEnabled) ? <p className="parameter-module-mapping-panel__notice" role="status">
          {!canAdmin ? "此页仅可查看；登记主体和调整归属需要组织管理员权限。" : "当前目录状态暂不允许修改，请刷新规范数据后重试。"}
        </p> : null}
        {!loading && !loadError && domainState.kind === "unpublished" ? (
          <p className="parameter-module-mapping-panel__notice" role="status">
            当前没有可读取的目录发布，规范主体暂不可用。
          </p>
        ) : null}
        {!loading && (!loadError || subjects.length > 0) && domainState.kind !== "unpublished" ? (
          <>
            <div className="parameter-module-mapping-panel__form canonical-subject-toolbar">
              <label>
                筛选规范主体
                <Input
                  ref={searchInput} type="search"
                  value={search}
                  onChange={(event) => {
                    updateQuery({ subjectQ: event.target.value, subjectPage: null });
                  }}
                  placeholder="搜索名称或别名"
                  aria-label="筛选规范主体"
                />
              </label>
              <label>
                主体身份
                <SelectControl
                  className="compact-filter-control"
                  ariaLabel="筛选主体身份"
                  value={typeFilter}
                  onValueChange={(value) => {
                    updateQuery({ subjectKind: value, subjectPage: null });
                  }}
                  size="filter"
                  options={[{ value: "all", label: "全部" }, ...Object.entries(SUBJECT_KIND_LABEL).map(([value, label]) => ({ value, label }))]}
                />
              </label>
              <label>登记状态<SelectControl ariaLabel="筛选登记状态" value={registrationFilter} size="filter"
                onValueChange={(value) => updateQuery({ subjectRegistration: value, subjectPage: null })}
                options={[{ value: "all", label: "当前主体" }, { value: "registered", label: "已登记" }, { value: "unregistered", label: "未登记" }, { value: "retired", label: "已停用" }, { value: "all-statuses", label: "全部（含已停用）" }]} /></label>
              <label>定义数量<SelectControl ariaLabel="筛选有效定义" value={definitionsFilter} size="filter"
                onValueChange={(value) => updateQuery({ subjectDefinitions: value, subjectPage: null })}
                options={[{ value: "all", label: "全部定义数量" }, { value: "with", label: "有有效定义" }, { value: "without", label: "无有效定义" }]} /></label>
              {search || typeFilter !== "all" || registrationFilter !== "all" || definitionsFilter !== "all" ? <Button {...actionStyle("outline", "sm")} htmlType="button"
                onClick={() => {
                  updateQuery({ subjectQ: null, subjectKind: null, subjectRegistration: null, subjectDefinitions: null, subjectPage: null });
                  searchInput.current?.focus();
                }}>清除主体筛选</Button> : null}
            </div>
            {filteredSubjects.length === 0 ? (
              <p className="muted" role="status">
                {!inventoryComplete ? "已加载记录中暂无匹配主体，完整目录尚未读取完成。" : subjects.length === 0 ? "当前目录没有规范主体。" : "没有匹配的规范主体。"}
              </p>
            ) : (
              <ul aria-label="规范主体列表" className="canonical-subject-list">
                {visibleSubjects.map((subject) => {
                  const registration = registrationBySubjectId.get(subject.id);
                  const placement =
                    registration?.placement ??
                    (subject.registration.status !== "unregistered"
                      ? subject.registration.placement
                      : undefined);
                  const definitionState = definitionStates.get(subject.id) ?? { status: "idle" };
                  const modulesForSubject = moduleOptions;
                  const registrationId =
                    registration?.id ??
                    (subject.registration.status === "unregistered"
                      ? undefined
                      : subject.registration.id);
                  const registrationAllowed =
                    canAdmin &&
                    !subject.ownerSubjectId &&
                    subject.membership.status === "active" &&
                    isCatalogActionEnabled(actor, "register-subject", domainState, sessionPermissions) &&
                    (modulesForSubject.length > 0 || newDestinationParents.length > 0);
                  const placementAllowed =
                    canAdmin &&
                    subject.membership.status === "active" &&
                    registration?.status === "active" &&
                    Boolean(registrationId) &&
                    isCatalogActionEnabled(actor, "update-placement", domainState, sessionPermissions);
                  const registrationStatus = registration?.status ?? subject.registration.status;
                  const lifecycleIntent = registrationStatus === "retired" ? "restore-registration" : "retire-registration";
                  const lifecycleAllowed = canAdmin && (registrationStatus === "unregistered" ? !subject.ownerSubjectId && subject.membership.status === "active" : Boolean(registrationId)) &&
                    isCatalogActionEnabled(actor, lifecycleIntent, domainState, sessionPermissions);
                  const subjectLabel = subject.ownerSubjectId ? "节点" : subjectTypeLabel(subject.type);
                  const owner = subject.ownerSubjectId ? subjects[subjectIndexes.get(subject.ownerSubjectId) ?? -1] : undefined;
                  const restoreBlockedReason = registrationStatus !== "retired" ? undefined
                    : subject.membership.status !== "active" ? "平台主体已退役，当前无法恢复登记"
                    : subject.ownerSubjectId && (!owner || owner.membership.status !== "active" ||
                      (registrationBySubjectId.get(owner.id)?.status ?? owner.registration.status) !== "active")
                      ? "所属驱动未启用，请先恢复所属驱动。" : undefined;
                  const more: RowActionMenuProps["items"][number][] = [];
                  if (canManageIdentity) more.push({
                    id: "identity", label: "共享标识", ariaLabel: `共享标识：${subject.canonicalName}`,
                    onSelect: () => setIdentitySubjectId(subject.id)
                  });
                  if (subject.type === "driver" && subject.membership.status === "active" && canCreateSubject) more.push({
                    id: "child", label: "新增子节点类型", ariaLabel: `新增子节点类型：${subject.canonicalName}`,
                    disabled: subject.canonicalType === "node-type",
                    title: subject.canonicalType === "node-type" ? "此主体仅在当前组织按驱动识别；新增子节点需要目录中的驱动主体。" : undefined,
                    onSelect: () => { setCreateOwnerSubjectId(subject.id); setCreateSubjectOpen(true); }
                  });
                  if (!subject.definitionCounts.active && canCreateSubject && onNavigate && subject.membership.status === "active" && registrationStatus !== "retired") more.push({
                    id: "definition", label: "新增定义", ariaLabel: `新增定义：${subject.canonicalName}`,
                    onSelect: () => onNavigate(`${buildCatalogHref({ ...EMPTY_CATALOG_URL_ANCHOR, subjectId: subject.id })}&createDefinition=1`)
                  });
                  if (subject.ownerSubjectId && placementAllowed && registrationId) more.push({
                    id: "alias", label: "编辑展示别名", ariaLabel: `编辑展示别名：${subject.canonicalName}`,
                    disabled: !inventoryReady || openingSubjectId === subject.id,
                    onSelect: () => {
                      editorTrigger.current = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
                      closeEditor();
                      void openPlacement(subject, registrationId);
                    }
                  });
                  if (lifecycleAllowed && registrationStatus !== "retired") more.push({
                    id: "remove", label: `移除${subjectLabel}`, ariaLabel: `移除${subjectLabel}：${subject.canonicalName}`,
                    destructive: true, disabled: !inventoryReady,
                    onRequestConfirmation: () => setLifecycleDialog({ intent: lifecycleIntent, subject, registrationId })
                  });
                  const childCount = childCounts.get(subject.id) ?? 0;
                  return (
                    <li
                      key={subject.id}
                      className="canonical-subject-row"
                      aria-label={`${subject.canonicalName}（${subjectTypeLabel(subject.type)}）`}
                      data-canonical-subject-id={subject.id}
                      data-canonical-subject-kind={subject.type}
                      data-owner-subject-id={subject.ownerSubjectId}
                      style={subject.ownerSubjectId ? { marginLeft: "1.5rem" } : undefined}
                    >
                      <div className="parameter-module-mapping-panel__tree-label canonical-subject-identity">
                        <strong title="规范标识">{subject.canonicalName}</strong>
                        <span className="parameter-module-mapping-panel__auto-tag">
                          {subjectTypeLabel(subject.type)}
                        </span>
                        {registration?.displayAlias ? <span className="canonical-subject-alias">别名：{registration.displayAlias}</span> : null}
                      </div>
                      <span className="canonical-subject-meta">
                        {subject.definitionCounts.active} 个有效定义{subject.definitionCounts.deprecated > 0 ? ` · ${subject.definitionCounts.deprecated} 个已废弃定义` : ""}
                        {childCount ? <span> · 含 {childCount} 个子节点</span> : null}
                        {childCount && registrationStatus === "unregistered" ? <span>，将随驱动一同登记</span> : null}
                      </span>
                      <div className="canonical-subject-meta canonical-subject-placement">
                        <Tag color={registrationStatus === "active" ? "success" : undefined}>
                          {registrationStatus === "active" ? "已登记" : registrationStatus === "retired" ? "组织已停用" : "未登记"}
                        </Tag>
                        {subject.membership.status === "retired" ? <Tag>共享已退役</Tag>
                          : owner?.membership.status === "retired" ? <Tag>所属驱动已退役</Tag> : null}
                        <span>归属：{placement?.moduleId ? moduleLabels.get(placement.moduleId) ?? placement.displayName
                          : registrationStatus === "unregistered" ? "—" : "未分配模块"}</span>
                      </div>
                      <div className="parameter-module-mapping-panel__actions canonical-subject-actions">
                        {registrationId && (subject.type !== "configuration-schema" || placementAllowed) ? <Button {...actionStyle("outline")} htmlType="button"
                          aria-label={editorTitle(subject)} disabled={subject.type === "configuration-schema" && !inventoryReady}
                          onClick={event => {
                            editorTrigger.current = event.currentTarget;
                            closeEditor();
                            if (subject.type === "configuration-schema") void openPlacement(subject, registrationId);
                            else setRecognitionSubject({ registrationId, subject });
                          }}>{canAdmin ? "编辑" : "查看"}{subject.ownerSubjectId ? "节点" : "主体"}</Button> : null}
                        {subject.definitionCounts.active > 0 ? <Button {...actionStyle("outline")} htmlType="button"
                          aria-expanded={expandedSubjectId === subject.id}
                          onClick={() => {
                            if (selectedSubjectId && !onNavigate) {
                              setLocalExpandedSubject(expandedSubjectId === subject.id ? null : subject.id);
                            } else updateQuery({ expandedSubject: expandedSubjectId === subject.id ? null : subject.id });
                          }}
                        >
                          {expandedSubjectId === subject.id ? "收起参数" : "查看参数"}
                        </Button> : null}
                        {registrationAllowed && subject.registration.status === "unregistered" ? (
                          <Button {...actionStyle("primary")} htmlType="button"
                            aria-label={`登记主体：${subject.canonicalName}`}
                            disabled={!inventoryReady}
                            onClick={() => openRegistration(subject)}
                          >
                            登记主体
                          </Button>
                        ) : null}
                        {canAdmin && !subject.ownerSubjectId &&
                        subject.registration.status === "unregistered" &&
                        modulesForSubject.length === 0 && newDestinationParents.length === 0 ? (
                          <span className="muted">请先新建业务分类，再创建目标模块并登记。
                            {onCreateBusinessModule ? <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={onCreateBusinessModule}>新建业务分类</Button> : null}
                          </span>
                        ) : null}
                        {lifecycleAllowed && registrationStatus === "retired" ? <Button {...actionStyle("outline")} htmlType="button"
                          aria-label={`恢复${subjectLabel}：${subject.canonicalName}`}
                          disabled={!inventoryReady || Boolean(restoreBlockedReason)}
                          title={restoreBlockedReason}
                          onClick={() => setLifecycleDialog({ intent: lifecycleIntent, subject, registrationId })}>
                          恢复{subjectLabel}
                        </Button> : null}
                        {more.length > 0 ? <RowActionMenu label={`主体操作：${subject.canonicalName}`} triggerLabel={`更多操作：${subject.canonicalName}`} items={more} /> : null}
                      </div>
                      {subject.ownerSubjectId ? <div className="canonical-subject-owner-guidance">
                        <span>所属驱动：<a href={`/parameter-admin/modules?selectedSubject=${encodeURIComponent(subject.ownerSubjectId)}`}
                          onClick={event => { if (onNavigate && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0) {
                            event.preventDefault(); onNavigate(`/parameter-admin/modules?selectedSubject=${encodeURIComponent(subject.ownerSubjectId!)}`);
                          } }}>{owner?.canonicalName ?? subject.ownerSubjectId}</a>。业务归属随驱动，可单独移除和恢复此节点。</span>
                        {restoreBlockedReason ? <span>{restoreBlockedReason}</span> : null}
                      </div> : null}
                      {rowErrors[subject.id] && recognitionSubject?.subject.id !== subject.id ? <div className="canonical-subject-row-error" role="alert">
                        {rowErrors[subject.id]}<Button {...actionStyle("outline", "sm")} htmlType="button" onClick={() => void openPlacement(subject, registrationId ?? "")}>重试读取归属</Button>
                      </div> : null}
                      {expandedSubjectId === subject.id ? (
                        <div role="region" className="canonical-subject-definitions" aria-label={`${subject.canonicalName} 的有效参数`}>
                          {definitionState.status === "loading" ? <p role="status">正在加载有效参数…</p> : null}
                          {definitionState.status === "error" ? (
                            <p className="parameter-module-mapping-panel__error" role="alert">
                              {definitionState.message}
                              <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={() => setDefinitionRefresh((value) => value + 1)}>重试读取参数</Button>
                            </p>
                          ) : null}
                          {definitionState.status === "empty" ? (
                            <p className="muted">当前主体没有有效参数定义。</p>
                          ) : null}
                          {definitionState.status === "ready" ? (
                            <ul>
                              {definitionState.items.map((definition) => (
                                <li key={definition.id}>
                                  <a href={buildCatalogHref({ ...EMPTY_CATALOG_URL_ANCHOR, subjectId: subject.id, definitionId: definition.id, catalogReleaseId })}
                                    onClick={onNavigate ? (event) => { if (!event.ctrlKey && !event.metaKey && !event.shiftKey && event.button === 0) { event.preventDefault(); onNavigate(event.currentTarget.href.replace(window.location.origin, "")); } } : undefined}>
                                    <strong>{definition.currentRevision.displayName || definition.propertyKey}</strong>
                                  </a>
                                  <code>{definition.propertyKey}</code>
                                  <span>{definition.usageSummary.currentValueCount} 个当前值</span>
                                </li>
                              ))}
                            </ul>
                          ) : null}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
            {filteredSubjects.length > SUBJECTS_PER_PAGE ? (
              <nav className="parameter-module-mapping-panel__actions" aria-label="规范主体分页">
                <Button {...actionStyle("outline")} htmlType="button"
                  disabled={subjectPage === 0}
                  onClick={() => updateQuery({ subjectPage: subjectPage === 1 ? null : String(subjectPage) })}
                >
                  上一页
                </Button>
                <span>第 {subjectPage + 1} / {subjectPageCount} 页 · {inventoryComplete ? "共" : "已加载匹配"} {filteredSubjects.length} 个主体</span>
                <Button {...actionStyle("outline")} htmlType="button"
                  disabled={subjectPage + 1 >= subjectPageCount}
                  onClick={() => updateQuery({ subjectPage: String(subjectPage + 2) })}
                >
                  下一页
                </Button>
              </nav>
            ) : null}
          </>
        ) : null}
      </section>

      {subjectCreationRequested && (params.get("sourceProposal")==="1" ? catalogActionsForSession({actor,permissions:sessionPermissions}).some(action=>action==="create-proposal"||action==="accept-proposal") : canAuthorSubject) && catalogReleaseId ? <SharedDtsiSubjectCreation apiClient={apiClient}
        sourceQuery={params.has("sourceResource") ? params.toString() : null} publicationProps={{
        open: true, intent:"create-subject", initialOwnerSubjectId: createOwnerSubjectId, actor, sessionPermissions,
        domainState, catalog, governance, organizationId,
        currentPersonId, catalogReleaseId, publicationSurface,
        onCompleted: () => void handleCompleted(), onRefreshEvidence: async () => { await loadCanonical(); },
        onOpenChange: (open) => { if (!open) closeSubjectCreation(); },
        onBatchRegistration: onNavigate && mayRegisterInOrganization(actor, sessionPermissions) ? (subjectId) => {
          setCreateSubjectOpen(false);
          setCreateOwnerSubjectId(undefined);
          openBatchRegistration({ organizationId, userId: currentPersonId, subjectIds: [subjectId] });
          onNavigate(buildCatalogHref(EMPTY_CATALOG_URL_ANCHOR));
        } : undefined,
        onAddDefinition: onNavigate ? (subjectId) => {
          closeSubjectCreation();
          onNavigate(`${buildCatalogHref({ ...EMPTY_CATALOG_URL_ANCHOR, subjectId })}&createDefinition=1`);
        } : undefined }} /> : null}
      {recognitionSubject ? <SubjectRecognitionDialog governance={governance} organizationId={organizationId}
        editor={editorOptions(recognitionSubject.subject, recognitionSubject.registrationId, "recognition")}
        registrationId={recognitionSubject.registrationId} catalogReleaseId={catalogReleaseId} name={recognitionSubject.subject.canonicalName} canAdmin={canAdmin}
        onClose={closeEditor} onChanged={onChanged} /> : null}
      {identitySubject && canManageIdentity && catalogReleaseId ? <SubjectIdentityPublicationDialog
        key={`${organizationId}:${identitySubject.id}`} subject={identitySubject} subjects={subjects}
        catalog={catalog} catalogReleaseId={catalogReleaseId} currentPersonId={currentPersonId} organizationId={organizationId}
        surface={publicationSurface} onClose={() => setIdentitySubjectId(null)} onRefreshEvidence={() => {
          setPublicationRefresh(value => value + 1);
          return handleCompleted();
        }} /> : null}
      {ownerDialog ? <RegistrationOwnerDialog key={`${organizationId}:${ownerDialog.subject.id}`} {...ownerDialog}
        editor={editorOptions(ownerDialog.subject, ownerDialog.registrationId, "placement")}
        actor={actor} sessionPermissions={sessionPermissions} catalog={catalog} governance={governance} organizationId={organizationId}
        onClose={closeEditor} onCompleted={() => {
          setLifecycleNotice(`已调整 ${ownerDialog.subject.canonicalName} 在本组织的所属驱动。`);
          closeEditor();
          void handleCompleted();
        }} /> : null}
      {placementDialog && catalogReleaseId ? (
        <RegistrationDialog
          editor={placementDialog.intent === "update-placement" && placementDialog.registrationId && !placementDialog.subject.ownerSubjectId
            ? editorOptions(placementDialog.subject, placementDialog.registrationId, "placement") : undefined}
          open
          intent={placementDialog.intent}
          actor={actor}
          domainState={inventoryReady ? domainState : { kind: "loading", catalogReleaseId, stale: false, writesEnabled: false }}
          repository={governance}
          organizationId={organizationId}
          subjectId={placementDialog.subject.id}
          subjectName={placementDialog.subject.canonicalName}
          catalogReleaseId={catalogReleaseId}
          registrationId={placementDialog.registrationId}
          ifMatch={placementDialog.ifMatch}
          moduleOptions={selectedModuleOptions}
          newDestinationParents={newDestinationParents}
          initialDestinationModuleId={selectedDestinationModuleId}
          subjectImpact={placementDialog.subjectImpact}
          currentModuleName={placementDialog.currentModuleName}
          displayAlias={placementDialog.displayAlias}
          displayAliasOnly={Boolean(placementDialog.subject.ownerSubjectId)}
          createIdempotencyKey={createGovernanceIdempotencyKey}
          onOpenChange={(open) => {
            if (!open) closeEditor();
          }}
          onCompleted={() => void handleCompleted()}
          onRefreshEvidence={refreshPlacementEvidence}
        />
      ) : null}
      {lifecycleDialog ? <RegistrationLifecycleDialog key={`${organizationId}:${lifecycleDialog.subject.id}:${lifecycleDialog.intent}`}
        {...lifecycleDialog} actor={actor} catalog={catalog} governance={governance} organizationId={organizationId} modules={modules}
        onClose={() => setLifecycleDialog(null)} onCompleted={() => {
          setLifecycleNotice(lifecycleDialog.intent === "retire-registration"
            ? `已移除 ${lifecycleDialog.subject.canonicalName}，可在“已停用”中恢复。`
            : `已恢复 ${lifecycleDialog.subject.canonicalName}。`);
          setLifecycleDialog(null);
          void handleCompleted();
        }} /> : null}
    </section></DesignProvider>
  );
}
