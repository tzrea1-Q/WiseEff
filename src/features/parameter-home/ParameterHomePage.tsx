import { lazy, useEffect, useMemo, useRef, useState } from "react";
import type { createParameterDashboardRuntime } from "@/application/parameters/parameterDashboardRuntime";
import type { DashboardState } from "@/application/parameters/dashboardState";
import type { DashboardWindow, HotspotDimension, OverviewScope, WorkbenchSignals } from "@/domain/parameters/dashboardTypes";
import type { PrototypeState } from "@/domain/prototype/types";
import { migrateLegacyRoleId } from "@/domain/users/types";
import { useTopBarLeadingActions } from "@/components/layout";
import { LazyDialogBoundary } from "@/components/common/LazyDialogBoundary";
import { AnalysisContextControls } from "./components/AnalysisContextControls";
import { InsightSection } from "./components/InsightSection";
import { OverviewRow } from "./components/OverviewRow";
import { WorkbenchPageToggle } from "./components/WorkbenchPageToggle";
import { WorkbenchPrimary } from "./components/WorkbenchPrimary";
import { derivePersonalWorkbench } from "./workbench/derivePersonalWorkbench";
import { DEFAULT_WORKBENCH_PAGE, type WorkbenchPage } from "./workbenchPage";
import "./parameter-home.css";

const ProjectDestinationDialog = lazy(() => import("./components/ProjectDestinationDialog"));

const EMPTY_SIGNALS: WorkbenchSignals = {
  reviewQueue: 0,
  myDrafts: 0,
  returnedChanges: 0,
  waitingMerge: 0,
  unappliedImportBatches: 0,
  inactiveAccounts: 0
};

export type ParameterHomePageProps = {
  state: PrototypeState;
  canManageOrganization?: boolean;
  dashboardState: DashboardState;
  dashboardRuntime: ReturnType<typeof createParameterDashboardRuntime>;
  onDashboardWindowChange: (window: DashboardWindow) => void;
  onDashboardDimensionChange: (dimension: HotspotDimension) => void;
  onDashboardOverviewScopeChange: (scope: OverviewScope) => void;
  onDashboardProjectChange: (projectId: string | null) => void;
  onNavigate: (path: string) => void;
  onNewProject?: () => void;
};

export function ParameterHomePage({
  state,
  canManageOrganization,
  dashboardState,
  dashboardRuntime,
  onDashboardWindowChange,
  onDashboardDimensionChange,
  onDashboardOverviewScopeChange,
  onDashboardProjectChange,
  onNavigate,
  onNewProject
}: ParameterHomePageProps) {
  const [workbenchPage, setWorkbenchPage] = useState<WorkbenchPage>(DEFAULT_WORKBENCH_PAGE);
  const [projectDestination, setProjectDestination] = useState<string | null>(null);
  const currentUser = state.users.find((user) => user.id === state.currentUserId);
  const projectOptions = useMemo(() => {
    if (!currentUser?.isActive) return [];
    // Legacy mock accounts have no scoped bindings. API accounts carry roles.
    const bindings = currentUser.roles && new Set(currentUser.roles.map(role => role.projectId));
    return state.configDraft.projects
      .filter(project => !bindings || bindings.has(null) || bindings.has(project.id))
      .map(project => ({ value: project.id, label: project.name, platformNames: project.platformNames, code: project.code }));
  }, [currentUser, state.configDraft.projects]);
  const projectIds = useMemo(() => new Set(projectOptions.map(project => project.value)), [projectOptions]);
  const projectScope = dashboardState.projectScope && projectIds.has(dashboardState.projectScope)
    ? dashboardState.projectScope : null;
  const projectId = projectScope ?? undefined;
  const scopeInvalid = dashboardState.projectScope !== projectScope;
  useEffect(() => {
    if (scopeInvalid) onDashboardProjectChange(null);
  }, [scopeInvalid, onDashboardProjectChange]);

  // The dashboard loads when this page mounts or its analysis context changes;
  // the shell no longer watches page.key on the page's behalf.
  useEffect(() => {
    const perspectiveRoleId = migrateLegacyRoleId(state.activeRoleId);
    void dashboardRuntime.loadSummary({ projectId, window: dashboardState.window, perspectiveRoleId });
  }, [projectId, dashboardState.window, dashboardRuntime, state.activeRoleId]);

  useEffect(() => {
    void dashboardRuntime.loadHotspots({
      projectId,
      window: dashboardState.window,
      dimension: dashboardState.dimension
    });
  }, [
    projectId,
    dashboardState.window,
    dashboardState.dimension,
    state.activeRoleId,
    dashboardRuntime
  ]);

  const hotspotsAvailable = !scopeInvalid && (dashboardState.hotspots.status === "ready" || dashboardState.hotspots.status === "empty");
  const hotspotCount = hotspotsAvailable ? dashboardState.hotspots.data.length : 0;
  useTopBarLeadingActions(
    <WorkbenchPageToggle
      placement="bar"
      page={workbenchPage}
      hotspotCount={hotspotCount}
      hotspotStatus={dashboardState.hotspots.status}
      onPageChange={setWorkbenchPage}
    />,
    [workbenchPage, hotspotCount, dashboardState.hotspots.status]
  );

  const summary = scopeInvalid ? null : dashboardState.summary.data;
  const hotspots = useMemo(() => hotspotsAvailable ? dashboardState.hotspots.data : [],
    [hotspotsAvailable, dashboardState.hotspots.data]);
  const workbench = useMemo(
    () =>
      derivePersonalWorkbench({
        roleId: state.activeRoleId,
        canManageOrganization,
        signals: summary?.workbenchSignals ?? EMPTY_SIGNALS,
        projectScope,
        activeBindingCount: summary?.kpis.totalBindings,
        hotspotsStatus: dashboardState.hotspots.status,
        projects: projectOptions.map((project) => ({
          id: project.value,
          name: project.label,
          code: project.code
        })),
        hotspots
      }),
    [
      state.activeRoleId,
      canManageOrganization,
      projectScope,
      dashboardState.hotspots.status,
      projectOptions,
      summary?.workbenchSignals,
      summary?.kpis,
      hotspots
    ]
  );
  const previousRoleViewRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (previousRoleViewRef.current === workbench.roleView) return;
    previousRoleViewRef.current = workbench.roleView;
    onDashboardOverviewScopeChange(workbench.roleView === "guest" ? "overall" : "personal");
  }, [workbench.roleView, onDashboardOverviewScopeChange]);

  const reloadSummary = () => {
    void dashboardRuntime.loadSummary({
      projectId,
      window: dashboardState.window,
      perspectiveRoleId: migrateLegacyRoleId(state.activeRoleId)
    });
  };

  const reloadHotspots = () => {
    void dashboardRuntime.loadHotspots({
      projectId,
      window: dashboardState.window,
      dimension: dashboardState.dimension
    });
  };

  const workbenchPrimary = (
    <WorkbenchPrimary
      workbench={workbench}
      summaryStatus={dashboardState.summary.status}
      summaryError={dashboardState.summary.error}
      onSummaryRetry={reloadSummary}
      onNavigate={(path) => {
        const [pathname, query = ""] = path.split("?", 2);
        const target = new URLSearchParams(query).get("project");
        if (pathname === "/parameters" && (!target || !projectIds.has(target))) {
          setProjectDestination(path);
        } else {
          onNavigate(path);
        }
      }}
      onNewProject={onNewProject}
    />
  );

  const insightSection = (
    <InsightSection
      emphasis={workbench.emphasis}
      dimension={dashboardState.dimension}
      hotspotsStatus={dashboardState.hotspots.status}
      summary={summary}
      hotspots={hotspots}
      hotspotsError={dashboardState.hotspots.error}
      state={state}
      layout="page"
      onHotspotsRetry={reloadHotspots}
    />
  );

  function chooseProject(value: string) {
    if (!projectDestination || !projectIds.has(value)) return;
    const [pathname, query = ""] = projectDestination.split("?", 2);
    const params = new URLSearchParams(query);
    params.set("project", value);
    setProjectDestination(null);
    onDashboardProjectChange(value);
    onNavigate(`${pathname}?${params.toString()}`);
  }

  return (
    <section className="parameter-home" aria-label="参数管理首页">
      {projectDestination && <LazyDialogBoundary title="项目选择" onClose={() => setProjectDestination(null)}>
        <ProjectDestinationDialog projectOptions={projectOptions} onChoose={chooseProject} onClose={() => setProjectDestination(null)} />
      </LazyDialogBoundary>}
      <div className="parameter-home__context-bar">
        <AnalysisContextControls
          window={dashboardState.window}
          dimension={dashboardState.dimension}
          projectScope={projectScope}
          projectOptions={projectOptions}
          showHotspotDimension={workbenchPage === "hotspots"}
          onWindowChange={onDashboardWindowChange}
          onDimensionChange={onDashboardDimensionChange}
          onProjectChange={onDashboardProjectChange}
        />
      </div>

      {workbenchPage === "overview" ? (
        <div className="parameter-home__page parameter-home__page--overview" role="tabpanel" aria-label="工作台">
          <OverviewRow
            summaryStatus={dashboardState.summary.status}
            summary={summary}
            kpis={summary?.kpis ?? null}
            overviewScope={dashboardState.overviewScope}
            roleView={workbench.roleView}
            onOverviewScopeChange={onDashboardOverviewScopeChange}
            summaryError={dashboardState.summary.error}
            onSummaryRetry={reloadSummary}
            quickActions={workbenchPrimary}
          />
        </div>
      ) : (
        <div className="parameter-home__page parameter-home__page--hotspots" role="tabpanel" aria-label="热榜">
          {insightSection}
        </div>
      )}
    </section>
  );
}
