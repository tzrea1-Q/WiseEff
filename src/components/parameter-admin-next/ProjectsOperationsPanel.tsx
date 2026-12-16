import { useScopeKey } from "@/hooks/useScopeKey";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type Dispatch } from "react";
import type { AppAction } from "@/application/state/appState";
import { canPerform } from "@/app/permissions";
import type { ParameterPageActions } from "@/app/routes";
import type { ParameterFileRepository } from "@/application/ports/ParameterFileRepository";
import type { ParameterCatalogRepository } from "@/application/ports/ParameterCatalogRepository";
import type { DtsStructuredRepository } from "@/application/ports/DtsStructuredRepository";
import { resolveAuditQuery } from "@/application/parameters/auditQueryRuntime";
import { resolveDtsStructuredRepository } from "@/application/parameters/dtsStructuredRuntime";
import { resolveParameterFileRepository } from "@/application/parameters/parameterFileRuntime";
import { presentError } from "@/infrastructure/http/presentError";
import { ProjectAdminFormDialog } from "@/components/admin/ProjectAdminFormDialog";
import { ProjectAdminTable } from "@/components/admin/ProjectAdminTable";
import { ProjectDeletionPreviewDialog } from "@/components/admin/ProjectDeletionPreviewDialog";
import { isProjectDeletionRunning, projectDeletionStage, type ProjectDeletionStatus } from "@/domain/parameters/projectDeletionPreview";
import { DataTable } from "@/components/admin/DataTable";
import { Button, Tag } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { ProjectConfigurationWorkbench } from "@/components/project-configuration-workbench/ProjectConfigurationWorkbench";
import { projectPermissionsPath } from "@/application/organization/organizationAdminPath";
import { ProjectDefinitionRevisionsPanel } from "./ProjectDefinitionRevisionsPanel";
import { createProjectRevisionAdoptionClient } from "@/infrastructure/http/projectRevisionAdoptionClient";
import type { ApiClient } from "@/infrastructure/http/apiClient";
import type { AuthContextDto } from "@/infrastructure/http/authClient";
import { withOrganizationScope } from "@/infrastructure/http/organizationScope";
import { createAuditClient } from "@/infrastructure/http/auditClient";
import { migrateLegacyRoleId } from "@/domain/users/types";
import type { WiseEffRuntimeMode } from "@/infrastructure/http/runtimeMode";
import { createParameterAdminClient } from "@/infrastructure/http/parameterAdminClient";
import { createCanonicalBatchRollbackClient } from "@/infrastructure/http/canonicalBatchRollbackClient";
import type { PrototypeState } from "@/domain/prototype/types";
import {
  buildParameterAdminProjectsFromState,
  isEditableProjectStatus,
  mapProjectAdminSummaryDto,
  type EditableProjectStatus,
  type ParameterAdminProjectRow
} from "@/parameterAdminProjects";
import {
  buildParamAdminProjectsPath,
  parseParamAdminProjectsSearch,
  resolveParamAdminProjectsReturnPath,
  type ParamAdminProjectsSearch
} from "@/hooks/useParamAdminProjectsSearch";
import { useParameterAdmin } from "./ParameterAdminProvider";
import { PARAMETER_ADMIN_UI } from "@/application/parameters/parameterAdminUiCopy";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { useProjectPath } from "@/components/common/ProjectTree";
import { useRefreshParameterAdminRecentAudits } from "./useRefreshParameterAdminRecentAudits";
import {
  buildCanonicalConfigurationPath,
  isLegacyProjectOperationView,
  type ParameterAdminNextProjectView
} from "./projectOperationsCutover";

export type { ParameterAdminNextProjectView } from "./projectOperationsCutover";

export function parseParameterAdminNextProjectPath(pathname: string): {
  projectId: string | null;
  view: ParameterAdminNextProjectView | "configuration" | "review-roles" | "definition-revisions" | null;
} {
  const match = pathname.match(
    /^\/parameter-admin\/projects\/([^/]+)(?:\/(files|config-sets|structure|conflicts|configuration|review-roles|definition-revisions))?\/?$/
  );
  if (!match) {
    return { projectId: null, view: null };
  }
  const view = (match[2] as ParameterAdminNextProjectView | "configuration" | "review-roles" | "definition-revisions" | undefined) ?? "files";
  return { projectId: decodeURIComponent(match[1]!), view };
}

export type ProjectsOperationsPanelProps = {
  pathname: string;
  search: string;
  onNavigate: (path: string, options?: { replace?: boolean }) => void;
  state: PrototypeState;
  dispatch: Dispatch<AppAction>;
  parameterActions?: ParameterPageActions;
  runtimeMode?: WiseEffRuntimeMode;
  apiClient?: ApiClient;
  sessionPermissions?: readonly string[] | null;
  sessionRoles?: readonly AuthContextDto["roles"][number][] | null;
  projectMemberships?: AuthContextDto["projectMemberships"];
  onNewProject?: () => void;
  projectCreationRevision?: number;
  parameterFileRepository?: ParameterFileRepository;
  parameterCatalogRepository?: ParameterCatalogRepository;
  dtsStructuredRepository?: DtsStructuredRepository;
  /** @deprecated Flag retired; workbench is always on. Prop kept for call-site compat. */
  configurationWorkbenchEnabled?: boolean;
};

/**
 * Project list and the canonical configuration workbench. Legacy four-view deep links
 * redirect to equivalent workbench contexts for one compatibility release (#240).
 */
export function ProjectsOperationsPanel(props: ProjectsOperationsPanelProps) {
  const organizationId = new URLSearchParams(props.search).get("organizationId");
  const key = useScopeKey(props.apiClient, props.runtimeMode, props.state.currentUserId, props.state.activeRoleId, organizationId);
  return <ProjectsOperationsContent key={key} {...props} />;
}

function mockAuditId() {
  return `mock-audit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function ProjectsOperationsContent({
  pathname,
  search,
  onNavigate,
  state,
  dispatch,
  parameterActions,
  runtimeMode = "mock",
  apiClient,
  sessionPermissions,
  sessionRoles,
  projectMemberships,
  onNewProject,
  projectCreationRevision,
  parameterFileRepository,
  parameterCatalogRepository,
  dtsStructuredRepository
}: ProjectsOperationsPanelProps) {
  const { dispatch: adminDispatch, application } = useParameterAdmin();
  const { projectId, view: routeView } = parseParameterAdminNextProjectPath(pathname);
  const configurationRoute = routeView === "configuration";
  const legacyView = isLegacyProjectOperationView(routeView) ? routeView : null;
  const isApiMode = runtimeMode === "api";
  const canAdmin = canPerform(migrateLegacyRoleId(state.activeRoleId), "admin.access");
  const adminClient = useMemo(() => createParameterAdminClient(apiClient), [apiClient]);
  const adoptionClient = useMemo(() => createProjectRevisionAdoptionClient(apiClient), [apiClient]);
  const canAdopt = isApiMode && Boolean(sessionRoles?.some(role => role.projectId === null &&
    (role.roleId === "platform-admin" || role.roleId === "admin")));
  const batchRollbackClient = useMemo(() => isApiMode ? createCanonicalBatchRollbackClient(apiClient) : undefined, [isApiMode, apiClient]);
  const refreshRecentAudits = useRefreshParameterAdminRecentAudits(apiClient);

  const fileRepository = useMemo(
    () =>
      parameterFileRepository ??
      application.asParameterFileRepository() ??
      resolveParameterFileRepository(runtimeMode),
    [application, parameterFileRepository, runtimeMode]
  );
  const dtsRepo = useMemo(
    () =>
      dtsStructuredRepository ??
      application.asDtsStructuredRepository() ??
      resolveDtsStructuredRepository(runtimeMode),
    [application, dtsStructuredRepository, runtimeMode]
  );
  const topologyRepository = useMemo(
    () => ({
      getTopology: (...args: Parameters<typeof application.getTopology>) => application.getTopology(...args),
      listConfigRevisions: (projectId: string, configSetId: string) =>
        application.listConfigRevisions(projectId, configSetId),
      validateRevision: (projectId: string, revisionId: string) =>
        application.validateRevision(projectId, revisionId),
      listBindings: (projectId: string, revisionId: string) =>
        application.listBindings(projectId, revisionId),
      createBindingDraft: (
        projectId: string,
        bindingId: string,
        input: Parameters<typeof application.createBindingDraft>[2]
      ) => application.createBindingDraft(projectId, bindingId, input)
    }),
    [application]
  );
  const auditQuery = useMemo(() => resolveAuditQuery({ mode: runtimeMode, createHttp: () => createAuditClient(apiClient) }), [runtimeMode, apiClient]);

  const [apiRows, setApiRows] = useState<ParameterAdminProjectRow[]>([]);
  const [loading, setLoading] = useState(isApiMode && canAdmin);
  const [error, setError] = useState("");
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null);
  const [formPending, setFormPending] = useState(false);
  const [formError, setFormError] = useState("");
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<{ id: string; name: string; archive: boolean } | null>(null);
  const [archivePending, setArchivePending] = useState(false);
  const [archiveError, setArchiveError] = useState("");
  const [deletionPreviewProjectId, setDeletionPreviewProjectId] = useState<string | null>(null);
  const [deletions, setDeletions] = useState<ProjectDeletionStatus[]>([]);
  const requests = useRef({ projects: 0, deletions: 0, active: false, removed: new Set<string>() });
  const [cleanupError, setCleanupError] = useState("");
  const listSearch = useMemo(() => parseParamAdminProjectsSearch(search), [search]);
  const routeQuery = new URLSearchParams(search);
  const organizationId = routeQuery.get("organizationId") || undefined;
  const listReturnPath = withOrganizationScope(resolveParamAdminProjectsReturnPath(search), organizationId);
  const enterProject = (id: string, nextView: "configuration" | "definition-revisions") => {
    const listPath = buildParamAdminProjectsPath(listSearch);
    onNavigate(withOrganizationScope(`/parameter-admin/projects/${encodeURIComponent(id)}/${nextView}${listPath === "/parameter-admin/projects" ? "" : `?returnTo=${encodeURIComponent(listPath)}`}`, organizationId));
  };

  const stateRows = useMemo(() => {
    if (!isApiMode) return buildParameterAdminProjectsFromState(state);
    // Non-admins can deep-link to a project's configuration, where only its
    // project identity and lifecycle are needed. Admin counts come from the API.
    return canAdmin ? [] : buildParameterAdminProjectsFromState({ ...state, parameters: [] });
  }, [canAdmin, isApiMode, state]);
  const rows = useMemo(() => {
    if (!isApiMode || !canAdmin) return stateRows;
    // A receipt can commit between loading projects and loading cleanup records.
    const erased = new Set(deletions.filter(record => record.database === "deleted").map(record => record.projectId));
    return apiRows.filter(row => !erased.has(row.id));
  }, [apiRows, canAdmin, deletions, isApiMode, stateRows]);
  const editingProject = rows.find((row) => row.id === editingProjectId) ?? null;
  const selectedProject = projectId ? rows.find((row) => row.id === projectId) ?? null : null;
  const projectPath = useProjectPath();
  const selectedPath = selectedProject ? projectPath(selectedProject.id, selectedProject.name, selectedProject.platformNames) : "";

  const [previousRevision, setPreviousRevision] = useState(projectCreationRevision);
  if (previousRevision !== projectCreationRevision) {
    setPreviousRevision(projectCreationRevision);
    setLoading(isApiMode && canAdmin);
    setError("");
  }
  const fetchProjects = useCallback(() => {
    if (!isApiMode || !canAdmin) {
      return;
    }
    const request = ++requests.current.projects;
    const version = ++requests.current.deletions;
    // Polling can confirm deletion while this list snapshot is in flight.
    requests.current.removed.clear();
    return adminClient.listProjects().then(async (items) => {
      if (request !== requests.current.projects) return;
      const removed = requests.current.removed;
      setApiRows(items.filter(item => !removed.has(item.id)).map(mapProjectAdminSummaryDto));
      setProjectsLoaded(true);
      if (version === requests.current.deletions && adminClient.listProjectDeletions) {
        try {
          const records = await adminClient.listProjectDeletions();
          if (version === requests.current.deletions) {
            setDeletions(records);
            setCleanupError("");
          }
        } catch (cause) {
          if (version === requests.current.deletions) setCleanupError(presentError(cause, "项目清理记录加载失败，请重试。"));
        }
      }
    }).catch((loadError: unknown) => {
      if (request === requests.current.projects) setError(presentError(loadError, "项目列表加载失败，请稍后重试。"));
    }).finally(() => {
      if (request === requests.current.projects) setLoading(false);
    });
  }, [adminClient, isApiMode, canAdmin, setApiRows]);

  useEffect(() => {
    const versions = requests.current;
    versions.active = true;
    void fetchProjects();
    return () => {
      versions.active = false;
      versions.projects++;
      versions.deletions++;
    };
  }, [fetchProjects, projectCreationRevision]);

  const loadProjects = () => {
    if (!isApiMode || !canAdmin) return;
    setLoading(true);
    setError("");
    return fetchProjects();
  };

  const updateDeletions = (records: ProjectDeletionStatus[]) => {
    if (!requests.current.active) return;
    requests.current.deletions++;
    setDeletions(records);
    setCleanupError("");
    const removed = new Set(records.filter(record => record.database === "deleted").map(record => record.projectId));
    for (const id of removed) requests.current.removed.add(id);
    if (apiRows.some(row => removed.has(row.id))) {
      setApiRows(current => current.filter(row => !removed.has(row.id)));
      void Promise.all([parameterActions?.refresh(), refreshRecentAudits()]).catch(cause => {
        setError(presentError(cause, "项目已清理，工作区数据刷新失败，请重新加载。"));
      });
    }
  };
  const applyProgress = useEffectEvent(updateDeletions);
  const selectedDeletion = deletions.find(item => item.projectId === deletionPreviewProjectId);
  useEffect(() => {
    if (projectId || !canAdmin || !isApiMode || !deletions.some(isProjectDeletionRunning)) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    // Only one read in flight. Never repeat the destructive POST during recovery.
    const poll = async () => {
      const version = requests.current.deletions;
      try {
        let records: ProjectDeletionStatus[];
        if (selectedDeletion && isProjectDeletionRunning(selectedDeletion)) {
          const item = await adminClient.getProjectDeletionStatus(selectedDeletion.projectId);
          records = deletions.map(record => record.projectId === item.projectId ? item : record);
        } else {
          records = await adminClient.listProjectDeletions();
        }
        if (!stopped && version === requests.current.deletions) applyProgress(records);
      } catch (cause) {
        if (!stopped && version === requests.current.deletions) setCleanupError(presentError(cause, "清理进度暂时无法更新，稍后自动重试。"));
      }
      if (!stopped) timer = setTimeout(poll, 3000);
    };
    timer = setTimeout(poll, selectedDeletion ? 1000 : 3000);
    return () => { stopped = true; clearTimeout(timer); };
  }, [adminClient, canAdmin, deletions, isApiMode, projectId, selectedDeletion]);

  useEffect(() => {
    if (!projectId || !legacyView) {
      return;
    }
    onNavigate(withOrganizationScope(buildCanonicalConfigurationPath(projectId, legacyView, search), organizationId));
  }, [legacyView, onNavigate, organizationId, projectId, search]);

  useEffect(() => {
    adminDispatch({ type: "SET_SELECTED_PROJECT", projectId: projectId });
  }, [adminDispatch, projectId]);

  const updateListSearch = (patch: Partial<ParamAdminProjectsSearch>) => {
    onNavigate(withOrganizationScope(buildParamAdminProjectsPath({ ...listSearch, ...patch, page: patch.page ?? 1 }), organizationId));
  };

  const refreshAfterWrite = async () => {
    if (!requests.current.active) return false;
    await parameterActions?.refresh();
    if (!requests.current.active) return false;
    await loadProjects();
    if (!requests.current.active) return false;
    await refreshRecentAudits();
    return requests.current.active;
  };

  const submitForm = async (input: { name: string; code: string; status?: string }) => {
    if (!editingProject) {
      return;
    }
    if (isApiMode) {
      setFormPending(true);
      setFormError("");
      try {
        await adminClient.updateProject(editingProject.id, input);
        if (!await refreshAfterWrite()) return;
        setEditingProjectId(null);
      } catch (submitError) {
        setFormError(presentError(submitError, "更新项目失败，请稍后重试。"));
      } finally {
        setFormPending(false);
      }
      return;
    }
    dispatch({
      type: "UPDATE_PROJECT",
      projectId: editingProject.id,
      patch: {
        name: input.name,
        code: input.code,
        ...(isEditableProjectStatus(input.status ?? "")
          ? { status: input.status as EditableProjectStatus }
          : {})
      }
    });
    adminDispatch({
      type: "PREPEND_RECENT_AUDIT_EVENT",
      event: {
        id: mockAuditId(),
        kind: "project-updated",
        summary: `已更新项目 ${input.name}`,
        reason: "",
        recordedAt: new Date().toISOString()
      }
    });
    setEditingProjectId(null);
  };

  const confirmDelete = async (id: string) => {
    const deleteTarget = rows.find((row) => row.id === id);
    if (!deleteTarget) {
      return;
    }
    if (isApiMode) {
      await adminClient.deleteProject(deleteTarget.id);
      if (!await refreshAfterWrite()) return;
      if (projectId === deleteTarget.id) {
        onNavigate(listReturnPath);
      }
      return;
    }
    dispatch({ type: "DELETE_PARAMETER_ADMIN_PROJECT", projectId: deleteTarget.id });
    adminDispatch({
      type: "PREPEND_RECENT_AUDIT_EVENT",
      event: {
        id: mockAuditId(),
        kind: "project-deleted",
        summary: `已删除项目 ${deleteTarget.name}`,
        reason: "",
        recordedAt: new Date().toISOString()
      }
    });
    if (projectId === deleteTarget.id) {
      onNavigate(listReturnPath);
    }
  };

  const archiveProject = async () => {
    if (!archiveTarget || archivePending) return;
    setArchivePending(true);
    setArchiveError("");
    try {
      await adminClient.updateProject(archiveTarget.id, { status: archiveTarget.archive ? "archived" : "initialized" });
      if (!await refreshAfterWrite()) return;
      setArchiveTarget(null);
    } catch (failure) {
      setArchiveError(presentError(failure, "更新项目归档状态失败，请重试。"));
    } finally { setArchivePending(false); }
  };

  const configurationOpen = Boolean(projectId && configurationRoute && !legacyView);
  const reviewRolesOpen = Boolean(projectId && routeView === "review-roles");
  useEffect(() => {
    if (!reviewRolesOpen || !projectId || !selectedProject || error) return;
    onNavigate(projectPermissionsPath(projectId, {
      review: true, organizationId,
      returnTo: new URLSearchParams(search).get("from") === "project-participation"
        ? undefined : resolveParamAdminProjectsReturnPath(search)
    }), { replace: true });
  }, [reviewRolesOpen, projectId, selectedProject, error, onNavigate, organizationId, search]);
  const adoptionOpen = Boolean(projectId && routeView === "definition-revisions");
  const projectsReady = !isApiMode || !canAdmin || projectsLoaded;
  const projectMissing = Boolean(projectId) && (configurationOpen || Boolean(legacyView) || reviewRolesOpen || adoptionOpen) && projectsReady && !error && !selectedProject;

  return (
    <DesignProvider><section
      className={
        configurationOpen
          ? "param-admin-main project-admin-layout project-admin-layout--configuration-workbench"
          : "param-admin-main project-admin-layout"
      }
      aria-label={PARAMETER_ADMIN_UI.projects}
    >
      {error ? (
        <div className="project-admin-error" role="alert">
          <p>{error}</p>
          <Button {...actionStyle("outline")} htmlType="button" disabled={loading} onClick={() => void loadProjects()}>重试项目列表</Button>
        </div>
      ) : null}

      {projectMissing ? (
        <section className="project-operations-not-found param-admin-panel" aria-label="项目不存在">
          <h2>找不到这个项目</h2>
          <p>
            项目 <code>{projectId}</code> 不存在，或者已经被删除。也可能是链接里的项目编号被改过。
          </p>
          <Button
            {...actionStyle("primary")} htmlType="button"
            onClick={() => onNavigate(listReturnPath)}
          >
            返回项目清单
          </Button>
        </section>
      ) : null}

      {!projectMissing && !configurationOpen && !legacyView && !reviewRolesOpen && !adoptionOpen && !error ? (
        <>
          {loading && isApiMode ? <p className="project-admin-loading">项目列表加载中…</p> : null}
          <ProjectAdminTable
            rows={rows}
            search={listSearch}
            onUpdateSearch={updateListSearch}
            onCreateProject={() => onNewProject?.()}
            onEditProject={(id) => {
              setFormError("");
              setEditingProjectId(id);
            }}
            onDeleteProject={confirmDelete}
            onPreviewDeletion={isApiMode && canAdmin ? setDeletionPreviewProjectId : undefined}
            onArchiveProject={isApiMode ? (id, archive) => {
              const row = rows.find((item) => item.id === id);
              if (row) { setArchiveError(""); setArchiveTarget({ id, name: projectPath(id, row.name, row.platformNames), archive }); }
            } : undefined}
            onOpenProjectPermissions={canAdmin && isApiMode ? id => onNavigate(projectPermissionsPath(id, {
              organizationId, returnTo: buildParamAdminProjectsPath(listSearch)
            })) : undefined}
            onAdoptDefinitions={canAdopt ? id => enterProject(id, "definition-revisions") : undefined}
            onManageFiles={(id) => enterProject(id, "configuration")}
            primaryActionLabel="配置工作台"
            detailDrawer={<ProjectAdminFormDialog
              open={editingProjectId !== null}
              mode="edit"
              initialName={editingProject?.name}
              initialCode={editingProject?.code}
              initialProjectId={editingProject?.id}
              initialStatus={editingProject?.status}
              loading={formPending}
              error={formError}
              onClose={() => {
                if (!formPending) {
                  setEditingProjectId(null);
                  setFormError("");
                }
              }}
              onSubmit={submitForm}
            />}
          />
        </>
      ) : null}

      {adoptionOpen && !projectMissing && selectedProject && projectId ? canAdopt ? (
        <ProjectDefinitionRevisionsPanel key={`${routeQuery.get("organizationId") ?? ""}/${projectId}`}
          projectId={projectId} projectName={selectedPath} client={adoptionClient}
          onBack={() => onNavigate(listReturnPath)} />
      ) : <p role="alert">采用定义修订需要使用管理员账号进入项目后台。</p> : null}
      {reviewRolesOpen && selectedProject && !error ? <p role="status">正在进入 {selectedPath} 的项目权限…</p> : null}

      {configurationOpen && !projectMissing && selectedProject && projectId ? (
        <ProjectConfigurationWorkbench
          apiClient={apiClient}
          onPlatformApplied={() => {
            void parameterActions?.refreshProjectPlatforms?.().then(projects => {
              const updated = projects?.find(project => project.id === selectedProject.id);
              if (updated) setApiRows(current => current.map(row => row === selectedProject
                ? { ...row, platformNames: updated.platformNames } : row));
            });
          }}
          project={{
            id: selectedProject.id,
            name: selectedPath,
            code: selectedProject.code,
            statusLabel: selectedProject.statusLabel
          }}
          search={search}
          onNavigate={onNavigate}
          dtsRepository={dtsRepo}
          fileRepository={fileRepository}
          batchRollbackClient={batchRollbackClient}
          memberRemovalRepository={parameterCatalogRepository}
          apiMode={isApiMode}
          listAuditEvents={(params) => auditQuery.listAuditEvents(params)}
          currentUserId={state.currentUserId}
          canEdit={isApiMode && sessionPermissions !== undefined ? Boolean(sessionPermissions?.includes("parameter:edit") && (canAdmin
            || projectMemberships?.some(member => member.projectId === projectId && member.roles.length > 0))) : canPerform(state.activeRoleId,"parameter.edit")}
          canEditCritical={isApiMode && sessionPermissions !== undefined ? Boolean(sessionPermissions?.includes("parameter:edit-critical")) : canAdmin}
          canAdmin={canAdmin}
          topologyRepository={topologyRepository}
        />
      ) : null}

      {!projectId && canAdmin && (cleanupError || deletions.length > 0) ? (
        <section className="min-w-0 space-y-3" aria-label="项目清理记录">
          <div>
            <h3 className="m-0 text-base font-semibold">项目清理记录</h3>
            <p className="mt-1 text-sm text-muted-foreground">后台任务自动更新。打开详情可查看失败原因或重试存储对象清理。</p>
          </div>
          {cleanupError ? <div className="flex flex-wrap items-center gap-3" role="alert">
            <p>{cleanupError}</p>
            <Button {...actionStyle("outline")} htmlType="button" disabled={loading} onClick={() => void loadProjects()}>重试清理记录</Button>
          </div> : null}
          {deletions.length > 0 ? <DataTable
            ariaLabel="项目清理记录"
            rows={deletions}
            rowKey={(item) => item.projectId}
            fluid
            tableClassName="table-fixed min-w-0"
            columns={[
              { key: "project", header: "项目 ID", widthClass: "w-1/3", render: (item) => <span className="break-all font-mono text-xs">{item.projectId}</span> },
              { key: "phase", header: "任务状态", render: (item) => <Tag color={item.phase === "failed" ? "error" : isProjectDeletionRunning(item) ? "processing" : "default"}>{projectDeletionStage(item)}</Tag> },
              { key: "database", header: "数据库", render: (item) => item.database === "deleted" ? <Tag color="success">已清理</Tag> : <Tag>未完成</Tag> },
              { key: "objects", header: "存储对象", render: (item) => item.database !== "deleted" ? <Tag>未开始</Tag> :
                <Tag color={item.objects === "complete" ? "success" : "warning"}>{item.objects === "complete" ? "清理完成" : `待清理 ${item.pendingObjects} 个`}</Tag> }
            ]}
            renderRowActions={(item) => <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={() => setDeletionPreviewProjectId(item.projectId)}>查看详情</Button>}
          /> : null}
        </section>
      ) : null}
      {deletionPreviewProjectId ? <ProjectDeletionPreviewDialog key={deletionPreviewProjectId} projectId={deletionPreviewProjectId}
        loadPreview={adminClient.previewProjectDeletion} purgeProject={adminClient.purgeProject}
        initialStatus={selectedDeletion} progressError={cleanupError}
        onStatusChange={item => updateDeletions([item, ...deletions.filter(record => record.projectId !== item.projectId)])}
        onClose={() => setDeletionPreviewProjectId(null)} /> : null}
      {archiveTarget ? <ConfirmDialog open tone="primary" pending={archivePending} error={archiveError}
        title={`${archiveTarget.archive ? "归档项目" : "恢复项目"}「${archiveTarget.name}」`}
        description={archiveTarget.archive
          ? "归档后从默认清单收起，可在“已归档”筛选中查看或恢复。规范历史保留，归档不会锁定已有读写权限。"
          : "恢复后项目以在研状态重新出现在默认清单中。规范历史和现有访问权限保持不变。"}
        confirmLabel={archiveTarget.archive ? "确认归档" : "恢复项目"}
        onConfirm={() => void archiveProject()} onCancel={() => setArchiveTarget(null)} /> : null}
    </section></DesignProvider>
  );
}
