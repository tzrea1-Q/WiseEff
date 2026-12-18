import { useScopeKey } from "@/hooks/useScopeKey";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { resolveParamAdminProjectsReturnPath } from "@/hooks/useParamAdminProjectsSearch";
import { ORGANIZATION_ADMIN_PROJECTS_PATH } from "@/application/organization/organizationAdminPath";
import { Button, Tag } from "antd";
import { AdminListPage } from "@/components/layout/AdminListPage";
import { SelectControl } from "@/components/common/SelectControl";
import { ProjectSelectControl, useProjectPath } from "@/components/common/ProjectTree";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { ListFilters } from "@/components/design-system/ListFilters";
import { actionStyle } from "@/components/design-system/actionStyle";
import { SectionEmpty, SectionError, SectionSkeleton } from "@/components/common/SectionState";
import { projectPermissions } from "@/domain/users/projectPermissions";
import { withOrganizationScope } from "@/infrastructure/http/organizationScope";
import { presentError } from "@/infrastructure/http/presentError";
import type { createUserGovernanceClient, OrganizationProjectCandidate, ProjectMember } from "@/infrastructure/http/userGovernanceClient";
import type { ProjectWorkflowRoleBindingItem } from "@/infrastructure/http/userGovernanceClient";
import { ProjectPermissionDialog, type PermissionTarget } from "./ProjectPermissionDialog";
import { OrganizationProjectBulkGrants } from "./OrganizationProjectBulkGrants";

export type ProjectMembershipClient = Pick<ReturnType<typeof createUserGovernanceClient>, "listProjectCandidates" | "getProjectMembers" | "getProjectWorkflowRoleBindings" | "updateProjectWorkflowRoleBindings" | "listUsers" | "updateProjectMember" | "listTeams">;

type OrganizationProjectsPanelProps = {
  client?: ProjectMembershipClient; search?: string; onNavigate?: (path: string) => void; organizationId?: string; readOnly?: boolean;
};

export function OrganizationProjectsPanel(props: OrganizationProjectsPanelProps) {
  const key = useScopeKey(props.client, props.organizationId);
  return <OrganizationProjectsPanelContent key={key} {...props} />;
}

function OrganizationProjectsPanelContent({ client, search = "", onNavigate, organizationId, readOnly = false }: OrganizationProjectsPanelProps) {
  const [projects, setProjects] = useState<OrganizationProjectCandidate[] | null>(null);
  const projectPath = useProjectPath();
  const params = new URLSearchParams(search);
  const [selection, setSelection] = useState<{ search: string; id: string }>();
  const [error, setError] = useState(""), [attempt, setAttempt] = useState(0);
  if (selection && selection.search !== search) setSelection(undefined);
  const requestedId = selection?.search === search ? selection.id : params.get("projectId");
  useEffect(() => {
    if (!client) return;
    let cancelled = false;
    void client.listProjectCandidates().then((next) => {
      if (cancelled) return;
      setProjects(next);
    }).catch((failure: unknown) => { if (!cancelled) setError(presentError(failure, "无法加载组织项目，请重试。")); });
    return () => { cancelled = true; };
  }, [client, attempt]);

  if (!client) return <SectionEmpty message="项目参与名单需要连接真实 API。" />;
  if (error) return <SectionError message={error} onRetry={() => { setError(""); setAttempt((value) => value + 1); }} />;
  if (!projects) return <SectionSkeleton label="正在加载组织项目" />;
  if (!projects.length) return <SectionEmpty title="暂无项目" message="创建项目后可在此管理项目权限。" actionLabel={!readOnly && onNavigate ? "前往项目管理" : undefined} onAction={() => onNavigate?.(`/parameter-admin/projects${organizationId ? `?organizationId=${encodeURIComponent(organizationId)}` : ""}`)} />;
  const selected = requestedId == null ? projects[0] : projects.find(project => project.id === requestedId);
  const projectName = selected?.platformNames ? projectPath(selected.id, selected.name, selected.platformNames) : selected?.name;
  function navigate(projectId: string) {
    const next = new URLSearchParams(search);
    next.set("projectId", projectId);
    next.delete("tab");
    if (organizationId) next.set("organizationId", organizationId);
    setSelection({ search, id: projectId });
    onNavigate?.(`${ORGANIZATION_ADMIN_PROJECTS_PATH}?${next}`);
  }
  const toolbar = <div className="project-permissions__toolbar flex flex-wrap items-center gap-3">
      <ProjectSelectControl size="filter" id="organization-project-selector" ariaLabel="选择项目" value={selected?.id ?? ""}
        placeholder="请选择项目" title={projectName}
        options={projects.map(project => ({ value: project.id, label: project.name, platformNames: project.platformNames }))}
        onValueChange={navigate} />
      {params.has("returnTo") && onNavigate && <Button className="ml-auto" {...actionStyle("outline")}
        onClick={() => onNavigate(withOrganizationScope(resolveParamAdminProjectsReturnPath(search), organizationId))}>返回项目列表</Button>}
    </div>;
  return <DesignProvider><div className="project-permissions grid min-w-0 gap-3">
    {!selected ? <>{toolbar}<SectionEmpty title="项目不可用" message="该项目不在当前组织的可选范围内，请重新选择。" /></> :
      <ProjectRoster toolbar={toolbar} key={JSON.stringify([selected.id, readOnly])} client={client} projectId={selected.id} projectName={projectName ?? selected.id} readOnly={readOnly} />}
  </div></DesignProvider>;
}

function ProjectRoster({ toolbar, client, projectId, projectName, readOnly }: {
  toolbar: ReactNode; client: ProjectMembershipClient; projectId: string; projectName: string; readOnly: boolean;
}) {
  const [members, setMembers] = useState<ProjectMember[] | null>(null), [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [reviewDuties, setReviewDuties] = useState<Map<string, ProjectWorkflowRoleBindingItem> | null>(null);
  const [reviewError, setReviewError] = useState(""), [reviewAttempt, setReviewAttempt] = useState(0);
  const [editing, setEditing] = useState<PermissionTarget | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  function openPermissions(target: PermissionTarget) {
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setEditing(target);
  }
  // Discarding a draft closes two stacked dialogs. Wait until both release background inertness.
  useEffect(() => {
    if (editing || !returnFocus.current) return;
    const trigger = returnFocus.current;
    returnFocus.current = null;
    (trigger.isConnected && trigger !== document.body ? trigger : addButton.current)?.focus();
  }, [editing]);
  const [bulk, setBulk] = useState(false);
  const [query, setQuery] = useState(""), [statusFilter, setStatusFilter] = useState("all");
  const [scope, setScope] = useState("all");
  useEffect(() => {
    let cancelled = false;
    void client.getProjectMembers(projectId).then((next) => { if (!cancelled) setMembers(next.members); })
      .catch((failure: unknown) => { if (!cancelled) setError(presentError(failure, "无法加载项目参与名单，请重试。")); });
    return () => { cancelled = true; };
  }, [client, projectId, attempt]);
  useEffect(() => {
    let cancelled = false;
    void client.getProjectWorkflowRoleBindings(projectId).then(({ bindings }) => {
      if (!cancelled) setReviewDuties(new Map(bindings.filter(binding => binding.roles.length).map(binding => [binding.userId, binding])));
    }).catch((failure: unknown) => {
      if (!cancelled) setReviewError(presentError(failure, "无法加载项目审核职责，请重试。"));
    });
    return () => { cancelled = true; };
  }, [client, projectId, reviewAttempt]);
  const roster = new Map((members ?? []).map(member => [member.userId, member]));
  reviewDuties?.forEach((binding, userId) => {
    if (!roster.has(userId)) roster.set(userId, { ...binding, roles: [] });
  });
  const active = [...(reviewDuties?.values() ?? [])].filter(binding => binding.isActive);
  const pools = [
    { key: "hardware-committer", label: "硬件审核", members: active.filter(person => person.roles.includes("hardware-committer")) },
    { key: "software-committer", label: "软件审核", members: active.filter(person => person.roles.includes("software-committer")) },
    { key: "software-user", label: "软件合入", members: active.filter(person => person.roles.some(role => role === "software-user" || role === "software-committer")) }
  ] as const;
  const pool = pools.find(item => item.key === scope);
  function permissionsFor(member: ProjectMember) {
    return projectPermissions(member.roles, reviewDuties?.get(member.userId)?.roles ?? []);
  }
  function matchesScope(member: ProjectMember) {
    if (scope === "merge-only") return permissionsFor(member).software === "merge";
    if (!pool) return scope === "all" || member.roles.length > 0;
    const roles = reviewDuties?.get(member.userId)?.roles ?? [];
    return roles.includes(pool.key) || (pool.key === "software-user" && roles.includes("software-committer"));
  }
  const filtered = Boolean(query || statusFilter !== "all" || scope !== "all");
  const searchTerm = query.trim().toLocaleLowerCase();
  const visibleMembers = [...roster.values()].filter(member =>
    `${member.name} ${member.username ?? ""} ${member.title}`.toLocaleLowerCase().includes(searchTerm)
    && (statusFilter === "all" || member.isActive === (statusFilter === "active"))
    && matchesScope(member));
  function filterBy(value: string) {
    setQuery(""); setStatusFilter(value === "all" ? "all" : "active"); setScope(value);
  }
  const loading = members === null || (!reviewDuties && !reviewError);
  const reviewPlaceholder = reviewError ? "暂不可用" : "加载中…";
  const softwareLabels = { none: "无", merge: "仅合入", review: "审核与合入" };
  return <><AdminListPage label="项目权限" headerActions={readOnly ? null : <>
    <Button {...actionStyle("outline")} disabled={!members || !reviewDuties} onClick={() => setBulk(true)}>批量授予项目权限</Button>
    <Button ref={addButton} {...actionStyle("primary")} disabled={loading} onClick={() => openPermissions({})}>添加参与者</Button>
  </>} headerContent={toolbar} filterBar={
    <ListFilters search={{ ariaLabel: "搜索项目参与者", placeholder: "搜索姓名、用户名或职务", value: query, onValueChange: setQuery }}
      active={filtered} onReset={() => filterBy("all")} matched={visibleMembers.length} total={roster.size} loading={loading && !error}>
      <SelectControl size="filter" ariaLabel="筛选项目权限" value={scope} onValueChange={setScope} options={[
        { value: "all", label: "全部权限" }, { value: "edit", label: "可编辑全部参数" },
        ...pools.map(item => ({ value: item.key, label: item.label + "人", disabled: !reviewDuties })),
        { value: "merge-only", label: "软件仅合入", disabled: !reviewDuties }
      ]} />
      <SelectControl size="filter" ariaLabel="筛选参与者账号状态" value={statusFilter} onValueChange={setStatusFilter} options={[{ value: "all", label: "全部账号" }, { value: "active", label: "已启用" }, { value: "inactive", label: "已停用" }]} />
    </ListFilters>}
    notice={<>{readOnly && <p>当前组织仅可查看。</p>}{reviewError ? <SectionError message={reviewError} onRetry={() => { setReviewError(""); setReviewAttempt(value => value + 1); }} /> :
      reviewDuties && <div className="project-permissions__coverage" role="group" aria-label="审核与合入">
        {pools.map(item => <article key={item.key} aria-label={item.label} data-selected={scope === item.key && statusFilter === "active"}>
          <div>
            <strong>{item.label}</strong>
            {item.members.length ? <Button type="link" size="small" aria-pressed={scope === item.key && statusFilter === "active"}
              aria-label={`筛选${item.label}人`} onClick={() => filterBy(scope === item.key && statusFilter === "active" ? "all" : item.key)}>
              {item.members.length} 人</Button> : !readOnly && <Button type="link" size="small" disabled={!members}
              aria-label={`指定${item.label}人`} onClick={() => openPermissions({ duty: item.key })}>指定成员</Button>}
          </div>
          {item.members.length ? <p title={item.members.map(person => person.name).join("、")}>
            {item.members.slice(0, 3).map(person => person.name).join("、")}{item.members.length > 3 ? " 等" : ""}
          </p> : <p className="project-permissions__missing">{item.key === "software-committer" ? "缺少审核人，参数草稿无法提交" : "暂无已启用成员"}</p>}
        </article>)}
      </div>}</>}
    tableState={error ? <SectionError message={error} onRetry={() => { setError(""); setAttempt((value) => value + 1); }} /> : !members || (loading && !members.length) ? <SectionSkeleton label="正在加载项目参与名单" /> : undefined}
    table={{ fluid: true, rows: visibleMembers, rowKey: (member) => member.userId, ariaLabel: "项目参与名单", columns: [
      { key: "name", header: "成员", render: (member) => <div className="whitespace-normal [overflow-wrap:anywhere]"><strong>{member.name}</strong>
        {member.username && <div className="text-muted-foreground">{member.username}</div>}</div> },
      { key: "title", header: "职务", render: (member) => <span className="whitespace-normal [overflow-wrap:anywhere]">{member.title || "—"}</span> },
      { key: "edit", header: "参数编辑", render: (member) => member.roles.length ? "全部参数" : "无" },
      { key: "hardware", header: "硬件审核权限", render: (member) => !reviewDuties ? reviewPlaceholder : permissionsFor(member).hardwareReview ? "有" : "无" },
      { key: "software", header: "软件权限", render: (member) => reviewDuties ? softwareLabels[permissionsFor(member).software] : reviewPlaceholder },
      { key: "status", header: "账号状态", render: (member) => <Tag data-row-status="" color={member.isActive ? "success" : "default"}>{member.isActive ? "已启用" : "已停用"}</Tag> }
    ] }} emptyState={{ title: filtered ? "没有匹配的参与者" : "暂无项目参与者", message: filtered ? "请调整搜索或筛选条件。" : "组织成员仍可查看项目，管理员可直接管理。" }}
    rowActions={readOnly ? undefined : (member) => ({ label: `${member.name} 项目参与操作`, primaryAction: { id: "edit", label: "配置权限", disabled: loading, ariaLabel: `配置 ${member.name} 的项目权限`, onSelect: () => openPermissions({ member }) }, items: [] })} />
    {editing && !readOnly && <ProjectPermissionDialog client={client} projectId={projectId} projectName={projectName}
      target={editing} roster={roster} duties={reviewDuties} onMembers={setMembers} onDuties={setReviewDuties}
      onClose={() => setEditing(null)} />}
    {bulk && !readOnly && <OrganizationProjectBulkGrants client={client} projectId={projectId} projectName={projectName}
      onUpdated={setMembers} onDuties={setReviewDuties} onClose={() => setBulk(false)} />}</>;
}
