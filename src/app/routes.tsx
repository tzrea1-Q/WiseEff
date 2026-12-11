import { knowledgeEntryHref, parseKnowledgeEntryQuery } from "@/domain/knowledge/citations";
import { withOrganizationScope } from "@/infrastructure/http/organizationScope";
import { lazy, Suspense, useCallback, useMemo, type Dispatch, type ReactNode } from "react";
import { SectionSkeleton } from "@/components/common/SectionState";

import type {
  ApplyParameterImportBatchInput,
  DiscardParameterDraftsInput,
  DtsImportParseResult,
  ParameterImportBatchDto,
  ParameterImportPreviewInput,
  ParseDtsImportInput,
  ReviewParameterChangeInput,
  SubmitParameterChangesInput
} from "@/application/ports/ParameterRepository";
import type {
  ParameterRuntimeActionFailure,
  ParameterRuntimeActions,
  ParameterRuntimeRefreshOptions,
  ParameterRuntimeRefreshResult,
  ParameterRuntimeVoidResult
} from "@/application/parameters/parameterRuntime";
import type { DashboardState } from "@/application/parameters/dashboardState";
import type { createParameterDashboardRuntime } from "@/application/parameters/parameterDashboardRuntime";
import type { DebuggingRuntimeActions } from "@/application/debugging/debuggingRuntime";
import { parseOrganizationAdminArea } from "@/application/organization/organizationAdminPath";
import type { LogRuntimeActions } from "@/application/logs/logRuntime";
import type { KnowledgeCapability } from "@/domain/knowledge/rules";
import { resolveDtsReloadRepository } from "@/application/dts-reload/dtsReloadRuntime";
import type { DtsReloadDeployProtocol } from "@/application/dts-reload/dtsReloadRunSession";
import { createMockDebuggingBridgeSeams } from "@/infrastructure/mock/mockDebuggingGateway";
import { createMockDtsReloadBridgeSeams } from "@/infrastructure/mock/mockDtsReloadRepository";
import type { AppAction } from "@/application/state/appState";
import type { AppRuntime } from "@/app/appRuntime";
import type { DashboardWindow, HotspotDimension, OverviewScope } from "@/domain/parameters/dashboardTypes";
import { canAccessPage, canPerform, getAccessibleFallbackPath, getRequiredRoleForPage, getRequiredRoleLabel } from "@/app/permissions";
import type { WiseEffRuntimeMode } from "@/infrastructure/http/runtimeMode";
import { migrateLegacyRoleId } from "@/domain/users/types";
import { parseDtsReloadHandoffQuery } from "@/domain/dtsReload/handoff";
import type { AuthContextDto } from "@/infrastructure/http/authClient";
import { RetiredNotice } from "@/components/layout/RetiredNotice";
import type { PageConfig } from "@/appConfig";
import type { PrototypeState } from "@/domain/prototype/types";
import type { ParameterDraftItem } from "@/domain/parameters/types";
import type { SpecRelatedKnowledgeSource } from "@/components/parameter-topology/ParameterSpecDetail";
import type { KnowledgeDefinitionPickerPage } from "@/features/knowledge/KnowledgeEntryEditorDialog";
import { buildCatalogHref, CATALOG_PAGE_PATH, CATALOG_READ_PAGE_PATH, EMPTY_CATALOG_URL_ANCHOR } from "@/application/parameter-catalog/urlAnchor";
import { resolveParameterModuleRegistryRepository } from "@/application/parameters/parameterModuleRegistryResolve";
import { createHttpParameterModuleRegistryRepository } from "@/infrastructure/http/parameterModuleRegistryClient";
import { WorkflowPublicationNotice } from "@/components/layout/WorkflowPublicationNotice";
import { workflowForGroup, VISIBLE_WORKFLOWS, type WorkflowId } from "@/domain/workflowDiscovery";
import type { WorkflowPublicationView } from "@/application/workflow-publication/useWorkflowPublication";

const AuditCenterPage = lazy(() => import("@/AuditCenterPage").then((module) => ({ default: module.AuditCenterPage })));
const LinearTemplateHome = lazy(() => import("@/linear-template/LinearTemplateHome").then((module) => ({ default: module.LinearTemplateHome })));
const LogsPage = lazy(() => import("@/features/log-analysis/LogsPage").then((module) => ({ default: module.LogsPage })));
const ParameterChangesPage = lazy(() => import("@/features/parameter-review/ParameterChangesPage").then((module) => ({ default: module.ParameterChangesPage })));
const LogAdminPage = lazy(() => import("@/LogAdminPage").then((module) => ({ default: module.LogAdminPage })));
const SkillWorkspace = lazy(() => import("@/features/log-skills/SkillWorkspace").then((module) => ({ default: module.SkillWorkspace })));
const NodeDebuggingPage = lazy(() => import("@/NodeDebuggingPage").then((module) => ({ default: module.NodeDebuggingPage })));
const ParameterAdminNextPage = lazy(() => import("@/ParameterAdminNextPage").then((module) => ({ default: module.ParameterAdminNextPage })));
const ParameterHomePage = lazy(() => import("@/features/parameter-home/ParameterHomePage").then((module) => ({ default: module.ParameterHomePage })));
const FeedbackAdminPage = lazy(() => import("@/features/product-feedback/FeedbackAdminPage").then((module) => ({ default: module.FeedbackAdminPage })));
const FeedbackCenterPage = lazy(() => import("@/features/product-feedback/FeedbackCenterPage").then((module) => ({ default: module.FeedbackCenterPage })));
const KnowledgeAdminPage = lazy(() => import("@/features/knowledge/KnowledgeAdminPage").then((module) => ({ default: module.KnowledgeAdminPage })));
const KnowledgePage = lazy(() => import("@/features/knowledge/KnowledgePage").then((module) => ({ default: module.KnowledgePage })));
const DtsReloadPage = lazy(() => import("@/features/dts-reload/DtsReloadPage").then((module) => ({ default: module.DtsReloadPage })));
const UserParametersPage = lazy(() => import("@/ParametersPage").then((module) => ({ default: module.ParametersPage })));
const OrganizationPage = lazy(() => import("@/OrganizationPage").then((module) => ({ default: module.OrganizationPage })));
const OrganizationWorkspace = lazy(() => import("@/features/organization/OrganizationWorkspace").then((module) => ({ default: module.OrganizationWorkspace })));
const CatalogPage = lazy(() => import("@/features/parameter-catalog/CatalogPage").then((module) => ({ default: module.CatalogPage })));
const WorkflowPublicationPage = lazy(() => import("@/features/workflow-publication/WorkflowPublicationPage").then((module) => ({ default: module.WorkflowPublicationPage })));
const PlatformOrganizationsPage = lazy(() => import("@/features/organization/PlatformOrganizationsPage").then((module) => ({ default: module.PlatformOrganizationsPage })));

export type ParameterPageActions = {
  submitChanges(input: SubmitParameterChangesInput): Promise<ParameterRuntimeVoidResult>;
  stashChanges(items: ParameterDraftItem[]): Promise<ParameterRuntimeVoidResult>;
  discardDrafts(input: DiscardParameterDraftsInput): Promise<ParameterRuntimeVoidResult>;
  withdrawSubmissionRound(roundId: string): Promise<ParameterRuntimeVoidResult>;
  reviewChange(input: ReviewParameterChangeInput, options?: ParameterRuntimeRefreshOptions): Promise<ParameterRuntimeVoidResult>;
  listWorkflowAssignees?: ParameterRuntimeActions["listWorkflowAssignees"];
  createImportPreview(input: ParameterImportPreviewInput): Promise<ParameterImportBatchDto | ParameterRuntimeActionFailure>;
  applyImportBatch(input: ApplyParameterImportBatchInput): Promise<ParameterImportBatchDto | ParameterRuntimeVoidResult>;
  parseDtsImport(input: ParseDtsImportInput): Promise<DtsImportParseResult>;
  refresh(options?: ParameterRuntimeRefreshOptions): Promise<ParameterRuntimeRefreshResult>;
  loadProjectParameters?: ParameterRuntimeActions["loadProjectParameters"];
  ensureProjectParameters?: ParameterRuntimeActions["ensureProjectParameters"];
};

/** Loading lifecycle for a page-scoped API data section (FA-21 state coverage). */
export type RuntimeSectionStatus = "loading" | "ready" | "error";

export type PageProps = {
  state: PrototypeState;
  dispatch: Dispatch<AppAction>;
  onNavigate: (path: string, options?: { replace?: boolean }) => void;
  search: string;
  onSearchChange?: (search: string) => void;
  debuggingActions?: DebuggingRuntimeActions;
  logActions?: LogRuntimeActions;
  parameterActions?: ParameterPageActions;
  /** Mode-selected adapters assembled once by the shell (createAppRuntime). */
  runtime?: AppRuntime;
  knowledgeCapability?: KnowledgeCapability;
  canOpenKnowledge?: boolean;
  canOpenParameters?: boolean;
  canStartDtsReload?: boolean;
  canPromoteDtsReloadDrafts?: boolean;
  runtimeMode?: WiseEffRuntimeMode;
  dashboardState?: DashboardState;
  dashboardRuntime?: ReturnType<typeof createParameterDashboardRuntime>;
  onDashboardWindowChange?: (window: DashboardWindow) => void;
  onDashboardDimensionChange?: (dimension: HotspotDimension) => void;
  onDashboardOverviewScopeChange?: (scope: OverviewScope) => void;
  onDashboardProjectChange?: (projectId: string | null) => void;
  onAuthContextRefresh?: (context: AuthContextDto) => void;
  onEndSession?: () => Promise<void>;
  organizationId?: string;
  organizationNames?: Readonly<Record<string, string>>;
  sessionPermissions?: readonly string[] | null;
  sessionRoles?: readonly AuthContextDto["roles"][number][] | null;
  projectMemberships?: AuthContextDto["projectMemberships"];
  onBusyChange?: (busy: boolean) => void;
  scopeToProject?: boolean;
};

/**
 * Stable mock bridge seams for `/dts-reload` in mock mode. Created once so re-renders do
 * not churn the LocalDeviceBridgePanel override identities (and thus its refresh effect).
 */
let cachedMockDtsReloadBridgeSeams: ReturnType<typeof createMockDtsReloadBridgeSeams> | null = null;
function mockDtsReloadBridgeSeams() {
  cachedMockDtsReloadBridgeSeams ??= createMockDtsReloadBridgeSeams();
  return cachedMockDtsReloadBridgeSeams;
}

/** Stable mock bridge seams for `/node-debugging` in mock mode (same caching rationale). */
let cachedMockDebuggingBridgeSeams: ReturnType<typeof createMockDebuggingBridgeSeams> | null = null;
function mockDebuggingBridgeSeams() {
  cachedMockDebuggingBridgeSeams ??= createMockDebuggingBridgeSeams();
  return cachedMockDebuggingBridgeSeams;
}

export type PageRouterProps = PageProps & {
  page: PageConfig;
  publication?: WorkflowPublicationView;
  visibleWorkflows?: readonly WorkflowId[];
  publicationAdministrator?: boolean;
  onFeedback: () => void;
  onNewProject?: () => void;
  TopBarProjectId?: string;
  DebuggingAdminPage: (props: PageProps & { area?: "parameter" | "nodes" }) => ReactNode;
};

export function RoutePageBoundary({ children }: { children: ReactNode }) {
  return <Suspense fallback={<SectionSkeleton label="正在加载页面…" />}>{children}</Suspense>;
}

export function PageRouter(props: PageRouterProps) {
  return <RoutePageBoundary><RoutedPage {...props} /></RoutePageBoundary>;
}

function RoutedPage({
  page,
  publication,
  visibleWorkflows = VISIBLE_WORKFLOWS,
  publicationAdministrator,
  state,
  dispatch,
  onNavigate,
  search,
  onSearchChange,
  debuggingActions,
  logActions,
  parameterActions,
  runtime,
  knowledgeCapability,
  canStartDtsReload = false,
  canPromoteDtsReloadDrafts = false,
  runtimeMode,
  dashboardState,
  dashboardRuntime,
  onDashboardWindowChange,
  onDashboardDimensionChange,
  onDashboardOverviewScopeChange,
  onDashboardProjectChange,
  onAuthContextRefresh,
  onEndSession,
  organizationId,
  organizationNames,
  sessionPermissions,
  sessionRoles,
  projectMemberships,
  onFeedback,
  onNewProject,
  TopBarProjectId,
  DebuggingAdminPage
}: PageRouterProps) {
  const navigateParameters = useCallback((href: string) => onNavigate(withOrganizationScope(href, runtime?.operatingOrganizationId)), [onNavigate, runtime?.operatingOrganizationId]);
  const libraryModules = useMemo(() => runtime?.parameterApiClient
    ? createHttpParameterModuleRegistryRepository(runtime.parameterApiClient)
    : resolveParameterModuleRegistryRepository(runtimeMode), [runtime?.parameterApiClient, runtimeMode]);
  const debuggingGateway = runtime?.debuggingGateway;
  const parameterTopologyRepository = runtime?.parameterTopologyRepository;
  const listParameterConfigSets = runtime?.listParameterConfigSets;
  const productFeedbackRepository = runtime?.productFeedbackRepository;
  const knowledgeRepository = runtime?.knowledgeRepository;
  const dtsReloadRepository = runtime?.dtsReloadRepository;
  const userGovernanceActions = runtime?.userGovernanceActions;
  const organizationActions = runtime?.organizationActions;
  const currentRoleId = migrateLegacyRoleId(state.activeRoleId);
  const isPublicationAdministrator = publicationAdministrator ?? (currentRoleId === "admin" || currentRoleId === "platform-admin");
  const canOpenKnowledge = visibleWorkflows.includes("knowledge");
  const canOpenParameters = visibleWorkflows.includes("parameter-management");
  const params = new URLSearchParams(search);
  const searchProjectId = params.get("project") || params.get("projectId") || "";
  const effectiveParametersProjectId = searchProjectId || state.activeProjectId;
  const activeProjectInitializationStatus =
    state.projectInitializationStatuses[effectiveParametersProjectId] ?? "initialized";
  const canEditParameters =
    (runtimeMode === "api" ? Boolean(sessionRoles?.some((role) => role.projectId === null && (role.roleId === "admin" || role.roleId === "platform-admin")) ||
      projectMemberships?.some((member) => member.projectId === effectiveParametersProjectId && member.roles.length > 0)) : canPerform(currentRoleId, "parameter.edit")) &&
    (activeProjectInitializationStatus === "initialized" || activeProjectInitializationStatus === "maintenance");

  // Definition detail 相关知识: published entries referencing the open spec.
  // Absent without knowledge:view — the section stays hidden entirely.
  const canViewKnowledge = knowledgeCapability?.canView ?? false;
  const specRelatedKnowledge = useMemo<SpecRelatedKnowledgeSource | undefined>(() => {
    if (!knowledgeRepository || !canViewKnowledge) {
      return undefined;
    }
    return {
      load: async (specId: string) => {
        const { items } = await knowledgeRepository.relatedToSpec(specId);
        return items.map((item) => ({
          entryId: item.entryId,
          title: item.title,
          excerpt: item.excerpt,
          updatedAt: item.updatedAt
        }));
      },
      ...(canOpenKnowledge ? { onOpenEntry: (entryId: string) => onNavigate(knowledgeEntryHref({ entryId })) } : {})
    };
  }, [knowledgeRepository, canViewKnowledge, canOpenKnowledge, onNavigate]);
  const definitionRelatedKnowledge = useMemo<SpecRelatedKnowledgeSource | undefined>(() => {
    if (!knowledgeRepository || !canViewKnowledge) return undefined;
    return {
      load: async (definitionId) => {
        const { items } = await knowledgeRepository.relatedToDefinition(definitionId);
        return items;
      },
      ...(knowledgeCapability?.canEdit && canOpenKnowledge ? { link: {
        search: async (q: string) => {
          const { items } = await knowledgeRepository.list({ governable: true, q });
          return items.map((entry) => ({ entryId: entry.id, title: entry.title }));
        },
        add: async (entryId: string, definitionId: string) => {
          await knowledgeRepository.addDefinitionReference(entryId, definitionId);
        }
      } } : {}),
      ...(canOpenKnowledge ? { onOpenEntry: (entryId: string) => onNavigate(knowledgeEntryHref({ entryId })) } : {})
    };
  }, [knowledgeRepository, canViewKnowledge, knowledgeCapability?.canEdit, canOpenKnowledge, onNavigate]);

  // Entry-editor definition picker: searching needs parameter:view (the same
  // read API the caller uses elsewhere); absent hides the picker section.
  const canViewParameterDefinitions = canPerform(currentRoleId, "parameter.view");
  const searchParameterDefinitions = useMemo<((q: string, cursor?: string, catalogReleaseId?: string) => Promise<KnowledgeDefinitionPickerPage>) | undefined>(() => {
    if (!runtime?.parameterCatalogRepository || !canViewParameterDefinitions) {
      return undefined;
    }
    return async (q, cursor, catalogReleaseId) => {
      const page = await runtime.parameterCatalogRepository!.listDefinitions({
        search: q.trim(), limit: 50, ...(cursor ? { cursor } : {}),
        ...(catalogReleaseId ? { catalogReleaseId } : {})
      });
      return {
        items: page.items.map((item) => ({
          definitionId: item.id,
          propertyKey: item.propertyKey,
          displayName: item.currentRevision.displayName,
          driverModule: item.subject.canonicalName,
          lifecycle: item.lifecycle,
          recommendedDefinition: item.recommendedDefinition
        })),
        nextCursor: page.nextCursor,
        catalogReleaseId: page.catalogReleaseId
      };
    };
  }, [runtime?.parameterCatalogRepository, canViewParameterDefinitions]);

  const detectDtsReloadTargets = useMemo(() => {
    if (!debuggingGateway) {
      return undefined;
    }
    return async (protocol?: DtsReloadDeployProtocol, bridgeId?: string) => {
      const normalizedBridgeId = bridgeId?.trim();
      const targets = await debuggingGateway.detectTargets({
        protocol,
        ...(normalizedBridgeId ? { bridgeId: normalizedBridgeId } : {})
      });
      return targets
        .filter((target) => Boolean(target.targetRef?.trim()))
        .map((target) => ({
          targetRef: target.targetRef!.trim(),
          label: target.bridgeMachineLabel?.trim()
            ? `${target.bridgeMachineLabel.trim()} · ${target.targetRef!.trim()}`
            : target.label || target.targetRef!.trim(),
          bridgeId: target.bridgeId,
          protocol: target.protocol
        }));
    };
  }, [debuggingGateway]);

  const skillWorkspaceMatch = page.path.match(/^\/log-admin\/skills\/([^/]+)\/?$/);
  let workspaceSkillId = skillWorkspaceMatch?.[1];
  if (workspaceSkillId) {
    try { workspaceSkillId = decodeURIComponent(workspaceSkillId); } catch { /* The API returns not-found for a malformed id. */ }
  }
  const isPlatformAdministrator = currentRoleId === "platform-admin" && (!sessionRoles || sessionRoles.some((role) => role.roleId === "platform-admin" && role.projectId === null));
  if ((!canAccessPage(currentRoleId, page.key, { path: page.path, runtimeMode: runtimeMode ?? "mock", permissions: sessionPermissions, roles: sessionRoles, projectMemberships }) && !(runtimeMode === "api" && page.key === "parameter-submissions" && projectMemberships?.length) && !(skillWorkspaceMatch && sessionPermissions?.includes("logs:view"))) ||
    ((page.key === "workflow-publication" || page.key === "platform-organizations") && !isPlatformAdministrator)) {
    const requiredRole = getRequiredRoleForPage(page.key);
    return (
      <section className="permission-denied-page" aria-label="无权访问">
        <span className="eyebrow">访问控制</span>
        <h2>无权访问该页面</h2>
        <p>当前角色：{getRequiredRoleLabel(currentRoleId)}</p>
        <p>所需角色：{getRequiredRoleLabel(requiredRole)}</p>
        <button
          className="button primary permission-denied-action"
          type="button"
          onClick={() => onNavigate(getAccessibleFallbackPath(currentRoleId))}
        >
          返回可访问的工作台
        </button>
      </section>
    );
  }

  const workflow = workflowForGroup(page.group);
  if (workflow && !isPublicationAdministrator && publication) {
    if (publication.status !== "ready") return <WorkflowPublicationNotice status={publication.status} onRetry={publication.retry} onNavigate={onNavigate} />;
    if (publication.publication?.workflows[workflow] !== true) return <WorkflowPublicationNotice status="unpublished" onRetry={publication.retry} onNavigate={onNavigate} />;
  }

  switch (page.key) {
    case "parameters":
      if (page.path === CATALOG_READ_PAGE_PATH && runtime?.parameterCatalogRepository) {
        return <CatalogPage
          pageKey="parameter-definitions"
          libraryMode
          projectRepository={runtime.parameterRepository}
          moduleRegistry={libraryModules}
          organizationId={runtime.operatingOrganizationId ?? organizationId}
          repository={runtime.parameterCatalogRepository}
          actor="user"
          search={search}
          onAnchorChange={(href, mode) => onNavigate(withOrganizationScope(href.replace(CATALOG_PAGE_PATH, CATALOG_READ_PAGE_PATH), runtime.operatingOrganizationId), { replace: mode === "replace" })}
          onOpenProject={(href) => onNavigate(withOrganizationScope(href, runtime.operatingOrganizationId))}
        />;
      }
      return (
        <UserParametersPage
          state={state}
          dispatch={dispatch}
          onNavigate={navigateParameters}
          search={search}
          organizationId={runtime?.operatingOrganizationId ?? organizationId}
          parameterActions={parameterActions}
          topologyRepository={parameterTopologyRepository}
          reloadRepository={canStartDtsReload ? dtsReloadRepository : undefined}
          canonicalRepository={runtime?.parameterCatalogRepository}
          parameterRepository={runtime?.parameterRepository}
          parameterFileRepository={runtime?.parameterFileRepository}
          listConfigSets={listParameterConfigSets}
          effectiveProjectId={effectiveParametersProjectId}
          canEdit={canEditParameters}
          canManageRoles={canPerform(currentRoleId, "admin.access") || sessionPermissions?.includes("users:manage")}
          initializationStatus={activeProjectInitializationStatus}
          topBarProjectId={TopBarProjectId ?? effectiveParametersProjectId}
          runtimeMode={runtimeMode}
        />
      );
    case "parameter-changes":
      return <ParameterChangesPage state={state} dispatch={dispatch} onNavigate={onNavigate} search={search}
        parameterActions={parameterActions} runtime={runtime} runtimeMode={runtimeMode} sessionPermissions={sessionPermissions}
        sessionRoles={sessionRoles} projectMemberships={projectMemberships} />;
    case "parameter-home":
      return (
        <ParameterHomePage
          state={state}
          canManageOrganization={canAccessPage(currentRoleId, "user-permissions", { path: "/organization", runtimeMode: runtimeMode ?? "mock", permissions: sessionPermissions, roles: sessionRoles })}
          dashboardState={dashboardState!}
          dashboardRuntime={dashboardRuntime!}
          onDashboardWindowChange={onDashboardWindowChange!}
          onDashboardDimensionChange={onDashboardDimensionChange!}
          onDashboardOverviewScopeChange={onDashboardOverviewScopeChange!}
          onDashboardProjectChange={onDashboardProjectChange!}
          onNavigate={navigateParameters}
          onNewProject={onNewProject}
        />
      );
    case "parameter-comparison":
      return (
        <RetiredNotice
          title="页面不可用"
          description="独立参数对比页面已下线，请回到参数工作台通过参数行的查看按钮查看跨项目对比。"
          actionLabel="参数工作台"
          actionPath="/parameters"
          onNavigate={onNavigate}
        />
      );
    case "parameter-admin": {
      const isProjectsArea =
        page.path === "/parameter-admin/projects" || page.path.startsWith("/parameter-admin/projects/");
      return (
        <ParameterAdminNextPage
          area={isProjectsArea ? "projects" : "organization"}
          onNavigate={onNavigate}
          search={search}
          pathname={page.path}
          runtimeMode={runtimeMode}
          parameterTopologyRepository={parameterTopologyRepository}
          projects={state.configDraft.projects}
          parameters={runtimeMode === "api" ? undefined : state.parameters}
          activeProjectId={state.activeProjectId}
          dispatch={dispatch}
          parameterActions={parameterActions}
          state={state}
          onNewProject={onNewProject}
          relatedKnowledge={specRelatedKnowledge}
          definitionRelatedKnowledge={definitionRelatedKnowledge}
          runtime={runtime}
          catalogOrganizationId={runtime?.operatingOrganizationId ?? organizationId}
          organizationNames={organizationNames}
          sessionPermissions={sessionPermissions}
          sessionRoles={sessionRoles}
          projectMemberships={projectMemberships}
        />
      );
    }
    case "logs":
      return (
        <LogsPage
          state={state}
          dispatch={dispatch}
          onNavigate={(path) => onNavigate(withOrganizationScope(path, new URLSearchParams(search).get("organizationId") ?? undefined))}
          search={search}
          logActions={runtimeMode === "api" ? logActions : undefined}
          parameterActions={parameterActions}
          runtime={runtime}
          knowledgeCapability={knowledgeCapability}
          canOpenKnowledge={canOpenKnowledge}
          canOpenParameters={canOpenParameters}
          sessionPermissions={sessionPermissions}
        />
      );
    case "log-admin":
      if (workspaceSkillId) return <SkillWorkspace key={workspaceSkillId} skillId={workspaceSkillId} search={search}
        repository={runtime?.logAnalysisRepository} apiMode={runtimeMode === "api"}
        knowledgeRepository={knowledgeRepository} knowledgeCapability={knowledgeCapability} canOpenKnowledge={canOpenKnowledge}
        canEdit={runtimeMode === "api" && (sessionPermissions ? sessionPermissions.includes("logs:admin-domains") : canPerform(currentRoleId, "logs.admin-domains"))}
        onNavigate={(path) => onNavigate(withOrganizationScope(path, new URLSearchParams(search).get("organizationId") ?? undefined))} onPublished={(message) => dispatch({ type: "ADD_NOTIFICATION", message })} />;
      return (
        <LogAdminPage
          state={state}
          dispatch={dispatch}
          onNavigate={(path) => onNavigate(withOrganizationScope(path, new URLSearchParams(search).get("organizationId") ?? undefined))}
          search={search}
          logActions={logActions}
          knowledgeRepository={knowledgeRepository}
          skillRepository={runtime?.logAnalysisRepository}
          apiMode={runtimeMode === "api"}
          sessionPermissions={sessionPermissions}
        />
      );
    case "feedback-admin":
      return productFeedbackRepository ? <FeedbackAdminPage productFeedbackRepository={productFeedbackRepository} search={search} onSearchChange={onSearchChange} /> : null;
    case "feedback":
      return productFeedbackRepository ? <FeedbackCenterPage productFeedbackRepository={productFeedbackRepository} search={search} onSearchChange={onSearchChange} /> : null;
    case "workflow-publication":
      return runtime?.workflowPublicationClient ? <WorkflowPublicationPage client={runtime.workflowPublicationClient} onSaved={publication?.retry} /> : null;
    case "platform-organizations":
      return runtime?.platformOrganizationsClient ? <PlatformOrganizationsPage client={runtime.platformOrganizationsClient} authClient={runtime.authClient} onNavigate={onNavigate} /> : null;
    case "knowledge": {
      const citation = parseKnowledgeEntryQuery(new URLSearchParams(search));
      return knowledgeRepository && knowledgeCapability ? (
        <KnowledgePage
          repository={knowledgeRepository}
          organizationId={new URLSearchParams(search).get("organizationId") ?? undefined}
          capability={knowledgeCapability}
          askXiaozeEnabled={runtimeMode === "api"}
          initialEntryId={citation.entryId}
          initialRevisionId={citation.revisionId}
          initialPage={citation.page?.toString()}
          searchParameterDefinitions={searchParameterDefinitions}
          visibleWorkflows={visibleWorkflows}
          onOpenDefinition={canOpenParameters && canViewParameterDefinitions && runtime?.parameterCatalogRepository
            ? (definitionId) => onNavigate(buildCatalogHref({ ...EMPTY_CATALOG_URL_ANCHOR, definitionId })
              .replace(CATALOG_PAGE_PATH, canAccessPage(currentRoleId, "parameter-admin") ? CATALOG_PAGE_PATH : CATALOG_READ_PAGE_PATH))
            : undefined}
          onNavigate={(path) => onNavigate(withOrganizationScope(path, new URLSearchParams(search).get("organizationId") ?? undefined))}
        />
      ) : null;
    }
    case "knowledge-admin":
      return knowledgeRepository && knowledgeCapability ? (
        <KnowledgeAdminPage repository={knowledgeRepository} organizationId={new URLSearchParams(search).get("organizationId") ?? undefined} capability={knowledgeCapability}
          searchArchivedDefinitions={isPlatformAdministrator ? searchParameterDefinitions : undefined}
          onNavigate={(path) => onNavigate(withOrganizationScope(path, new URLSearchParams(search).get("organizationId") ?? undefined))} />
      ) : null;
    case "debugging":
      return (
        <RetiredNotice
          title="页面暂时不可用"
          description="参数调试工作区已下线。请使用节点调试读写设备节点，或在调试管理后台维护可调节点目录。"
          actionLabel="节点调试"
          actionPath="/node-debugging"
          onNavigate={onNavigate}
        />
      );
    case "node-debugging": {
      // Runtime-mode knowledge lives in the shell seams: the gateway behind
      // debuggingActions comes from resolveDebuggingGateway, and mock mode gets
      // walkable bridge-panel seams instead of live local HTTP probes.
      const mockSeams = runtimeMode === "api" ? null : mockDebuggingBridgeSeams();
      return (
        <NodeDebuggingPage
          state={state}
          relatedKnowledge={definitionRelatedKnowledge}
          debuggingActions={debuggingActions!}
          runtimeMode={runtimeMode}
          bridges={mockSeams?.bridges}
          probeBridgeHealth={mockSeams?.probeBridgeHealth}
          createBridgePairingCode={mockSeams?.createPairingCode}
        />
      );
    }
    case "dts-reload": {
      const mockSeams = runtimeMode === "api" ? null : mockDtsReloadBridgeSeams();
      const searchParams = new URLSearchParams(search);
      const handoff = parseDtsReloadHandoffQuery(searchParams);
      return (
        <DtsReloadPage
          relatedKnowledge={definitionRelatedKnowledge}
          projects={state.configDraft.projects.map((project) => ({ id: project.id, name: project.name }))}
          initialProjectId={handoff.projectId ?? state.activeProjectId}
          repository={dtsReloadRepository ?? resolveDtsReloadRepository(runtimeMode)}
          canStartRun={canStartDtsReload}
          canPromoteToDrafts={canPromoteDtsReloadDrafts}
          canOpenKnowledge={canOpenKnowledge}
          canOpenParameters={canOpenParameters}
          knowledgeRepository={knowledgeRepository}
          knowledgeCapability={knowledgeCapability}
          onNavigate={onNavigate}
          initialRunId={searchParams.get("runId")}
          initialBindingIds={handoff.bindingIds.length > 0 ? handoff.bindingIds : null}
          bridges={mockSeams?.bridges}
          probeBridgeHealth={mockSeams?.probeBridgeHealth}
          createBridgePairingCode={mockSeams?.createPairingCode}
          detectTargets={
            mockSeams
              ? mockSeams.detectTargets
              : detectDtsReloadTargets
          }
        />
      );
    }
    case "debugging-admin": {
      const area =
        page.path === "/debugging-admin/nodes" || page.path.startsWith("/debugging-admin/nodes/")
          ? "nodes"
          : "parameter";
      return (
        <DebuggingAdminPage
          state={state}
          dispatch={dispatch}
          onNavigate={onNavigate}
          search={search}
          debuggingActions={debuggingActions}
          logActions={logActions}
          parameterActions={parameterActions}
          area={area}
        />
      );
    }
    case "user-permissions": {
      const OrganizationComponent = runtimeMode === "api" ? OrganizationWorkspace : OrganizationPage;
      return (
        <OrganizationComponent
          workspaceClient={runtime?.organizationWorkspaceClient}
          homeOrganizationId={organizationId}
          onAuthorityLost={onAuthContextRefresh}
          state={state}
          dispatch={dispatch}
          onNavigate={onNavigate}
          search={search}
          area={parseOrganizationAdminArea(page.path) ?? "overview"}
          visibleWorkflows={visibleWorkflows}
          publication={publication}
          apiMode={runtimeMode === "api"}
          userGovernanceActions={userGovernanceActions}
          onCurrentAccountChanged={async (accessEnded) => {
            if (runtimeMode !== "api") return;
            if (accessEnded) { await onEndSession?.(); return; }
            try {
              const context = await runtime!.authClient.getCurrentAuthContext();
              onAuthContextRefresh?.(context);
            } catch {
              // The mutation already succeeded; replace stale authority with a fresh login.
              await onEndSession?.();
            }
          }}
          organizationActions={organizationActions}
          onOrganizationUpdated={async () => {
            if (runtimeMode !== "api") {
              return;
            }
            try {
              const context = await runtime?.authClient.getCurrentAuthContext();
              if (context) {
                onAuthContextRefresh?.(context);
              }
            } catch {
              // Rename already persisted. A stale /me fetch must not fail the save.
            }
          }}
        />
      );
    }
    case "audit":
      return <AuditCenterPage state={state} dispatch={dispatch} onNavigate={onNavigate} search={search} runtimeMode={runtimeMode} />;
    default:
      return <LinearTemplateHome onNavigate={onNavigate} onFeedback={onFeedback} visibleWorkflows={visibleWorkflows}
        discoveryNotice={!isPublicationAdministrator && publication && publication.status !== "ready"
          ? <WorkflowPublicationNotice status={publication.status} onRetry={publication.retry} /> : undefined} />;
  }
}
