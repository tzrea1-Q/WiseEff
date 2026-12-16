import { useScopeKey } from "@/hooks/useScopeKey";
import { useEffect, useId, useState } from "react";
import { ProjectReviewRolesPanel } from "@/components/parameter-admin-next/ProjectReviewRolesPanel";
import { ViewSwitch } from "@/components/ui/view-switch";
import { TabPanel } from "@/components/ui/tab-panel";
import { resolveParamAdminProjectsReturnPath } from "@/hooks/useParamAdminProjectsSearch";
import { ORGANIZATION_ADMIN_PROJECTS_PATH } from "@/application/organization/organizationAdminPath";
import { Button, Tag } from "antd";
import { AdminListPage } from "@/components/layout/AdminListPage";
import { SelectControl } from "@/components/common/SelectControl";
import { SearchableSelectControl } from "@/components/common/SearchableSelectControl";
import { ProjectSelectControl, useProjectPath } from "@/components/common/ProjectTree";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { ListFilters } from "@/components/design-system/ListFilters";
import { actionStyle } from "@/components/design-system/actionStyle";
import { SectionEmpty, SectionError, SectionSkeleton } from "@/components/common/SectionState";
import { roleLabels } from "@/UserPermissionsPage";
import { projectWorkflowRoleLabels } from "@/domain/users/types";
import { withOrganizationScope } from "@/infrastructure/http/organizationScope";
import { presentError } from "@/infrastructure/http/presentError";
import type { createUserGovernanceClient, OrganizationProjectCandidate, ProjectMember } from "@/infrastructure/http/userGovernanceClient";
import type { ProjectMemberRoleId, ProjectWorkflowRoleBindingItem } from "@/infrastructure/http/userGovernanceClient";
import { ModalDialog } from "@/components/common/ModalDialog";
import { MultiSelectDropdown } from "@/components/MultiSelectDropdown";
import { SettingsLeaveGuard } from "@/components/layout/SettingsFormPage";
import { requestSettingsLeave } from "@/application/settingsFormNavigation";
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
  const id = useId();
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
  if (!projects.length) return <SectionEmpty title="暂无项目" message="创建项目后可在此管理项目编辑角色。" actionLabel={!readOnly && onNavigate ? "前往项目管理" : undefined} onAction={() => onNavigate?.(`/parameter-admin/projects${organizationId ? `?organizationId=${encodeURIComponent(organizationId)}` : ""}`)} />;
  const selected = requestedId == null ? projects[0] : projects.find(project => project.id === requestedId);
  const projectName = selected?.platformNames ? projectPath(selected.id, selected.name, selected.platformNames) : selected?.name;
  const review = Boolean(onNavigate) && !readOnly && params.get("tab") === "review";
  function navigate(projectId: string, showReview: boolean) {
    const next = new URLSearchParams(search);
    next.set("projectId", projectId);
    if (showReview) next.set("tab", "review"); else next.delete("tab");
    if (organizationId) next.set("organizationId", organizationId);
    // A dirty review form can cancel navigation. Keep its project until the URL commits.
    if (!review) setSelection({ search, id: projectId });
    onNavigate?.(`${ORGANIZATION_ADMIN_PROJECTS_PATH}?${next}`);
  }
  return <DesignProvider><div className="project-permissions grid min-w-0 gap-3">
    <div className="project-permissions__toolbar flex flex-wrap items-center gap-3">
      <ProjectSelectControl searchable id="organization-project-selector" ariaLabel="选择项目" value={selected?.id ?? ""}
        placeholder="请选择项目" title={projectName}
        options={projects.map(project => ({ value: project.id, label: project.name, platformNames: project.platformNames }))}
        onValueChange={projectId => navigate(projectId, review)} />
      {selected && !readOnly && onNavigate && <ViewSwitch variant="tabs" ariaLabel="项目权限范围"
        value={review ? "review" : "members"} onValueChange={value => navigate(selected.id, value === "review")}
        items={[
          { value: "members", label: "成员与编辑权限", id: `${id}-members-tab`, panelId: `${id}-members` },
          { value: "review", label: "审核与合入", id: `${id}-review-tab`, panelId: `${id}-review` }
        ]} />}
      {params.has("returnTo") && onNavigate && <Button className="ml-auto" {...actionStyle("outline")}
        onClick={() => onNavigate(withOrganizationScope(resolveParamAdminProjectsReturnPath(search), organizationId))}>返回项目列表</Button>}
    </div>
    {!selected ? <SectionEmpty title="项目不可用" message="该项目不在当前组织的可选范围内，请重新选择。" /> : <>
      <TabPanel id={`${id}-members`} role={readOnly || !onNavigate ? undefined : "tabpanel"}
        aria-labelledby={readOnly || !onNavigate ? undefined : `${id}-members-tab`} hidden={review}>
        {!review && <ProjectRoster key={JSON.stringify([selected.id, readOnly])} client={client} projectId={selected.id} projectName={projectName ?? selected.id} readOnly={readOnly} />}
      </TabPanel>
      {!readOnly && onNavigate && <TabPanel id={`${id}-review`} role="tabpanel" aria-labelledby={`${id}-review-tab`} hidden={!review}>
        {review && <ProjectReviewRolesPanel key={selected.id} userGovernanceClient={client} projectId={selected.id} projectName={projectName} />}
      </TabPanel>}
    </>}
  </div></DesignProvider>;
}

function ProjectRoster({ client, projectId, projectName, readOnly }: {
  client: ProjectMembershipClient; projectId: string; projectName: string; readOnly: boolean;
}) {
  const [members, setMembers] = useState<ProjectMember[] | null>(null), [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [reviewDuties, setReviewDuties] = useState<Map<string, ProjectWorkflowRoleBindingItem> | null>(null);
  const [reviewError, setReviewError] = useState(""), [reviewAttempt, setReviewAttempt] = useState(0);
  const [editing, setEditing] = useState<ProjectMember | "new" | null>(null), [userId, setUserId] = useState("");
  const [roles, setRoles] = useState<ProjectMemberRoleId[]>([]), [expectedRoles, setExpectedRoles] = useState<ProjectMemberRoleId[]>([]);
  const [users, setUsers] = useState<Awaited<ReturnType<ProjectMembershipClient["listUsers"]>>>([]);
  const [pending, setPending] = useState(false), [saveError, setSaveError] = useState("");
  const [bulk, setBulk] = useState(false);
  const [loadingUsers, setLoadingUsers] = useState(false), [query, setQuery] = useState(""), [statusFilter, setStatusFilter] = useState("all");
  const participantFormId = useId(), participantId = useId();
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
  async function edit(member?: ProjectMember) {
    if (readOnly) return;
    setUserId(member?.userId ?? ""); setRoles(member?.roles ?? []); setExpectedRoles(member?.roles ?? []); setSaveError(""); setEditing(member ?? "new");
    setUsers([]); setLoadingUsers(!member);
    if (member) return;
    try { setUsers(await client.listUsers()); } catch (failure) { setSaveError(presentError(failure, "无法加载组织成员，请关闭后重试。")); } finally { setLoadingUsers(false); }
  }
  async function save() {
    if (!userId || pending || readOnly || loadingUsers || !expectedRoles.length && !roles.length) return;
    setPending(true); setSaveError("");
    try { const result = await client.updateProjectMember(projectId, userId, { roles, expectedRoles }); setMembers(result.members); setEditing(null); }
    catch (failure) { setSaveError(presentError(failure, "项目参与角色保存失败，请重试。")); } finally { setPending(false); }
  }
  const dismiss = async () => { if (!pending && await requestSettingsLeave()) setEditing(null); };
  const roleOptions = (["hardware-user", "software-user", "hardware-committer", "software-committer"] as const).map((value) => ({ value, label: roleLabels[value] }));
  const adding = editing === "new";
  const dirty = JSON.stringify([...roles].sort()) !== JSON.stringify([...expectedRoles].sort()) || adding && Boolean(userId);
  const reviewPlaceholder = reviewDuties ? "未配置审核职责" : reviewError ? "暂不可用" : "加载中…";
  const filtered = Boolean(query || statusFilter !== "all");
  const searchTerm = query.trim().toLocaleLowerCase();
  const roster = new Map((members ?? []).map(member => [member.userId, member]));
  reviewDuties?.forEach((binding, userId) => {
    if (!roster.has(userId)) roster.set(userId, { ...binding, roles: [] });
  });
  const visibleMembers = [...roster.values()].filter(member =>
    `${member.name} ${member.username ?? ""} ${member.title}`.toLocaleLowerCase().includes(searchTerm)
    && (statusFilter === "all" || member.isActive === (statusFilter === "active")));
  return <><AdminListPage label="项目权限" headerActions={readOnly ? null : <>
    <Button {...actionStyle("outline")} disabled={members === null || Boolean(error)} onClick={() => setBulk(true)}>批量授予项目角色</Button>
    <Button {...actionStyle("primary")} disabled={members === null || Boolean(error)} onClick={() => void edit()}>添加参与者</Button>
  </>} headerContent="项目成员权限" filterBar={
    <ListFilters search={{ ariaLabel: "搜索项目参与者", placeholder: "搜索姓名、用户名或职务", value: query, onValueChange: setQuery }}
      active={filtered} onReset={() => { setQuery(""); setStatusFilter("all"); }}
      matched={visibleMembers.length} total={roster.size} loading={members === null && !error}>
      <SelectControl ariaLabel="筛选参与者账号状态" value={statusFilter} onValueChange={setStatusFilter} options={[{ value: "all", label: "全部账号" }, { value: "active", label: "已启用" }, { value: "inactive", label: "已停用" }]} />
    </ListFilters>}
    notice={<><p>{readOnly ? "当前组织仅可查看。" : "编辑角色决定谁能修改参数。请在「审核与合入」中单独指定审核人和合入人。"}</p>
      {reviewError && <SectionError message={reviewError} onRetry={() => { setReviewError(""); setReviewAttempt(value => value + 1); }} />}</>}
    tableState={error ? <SectionError message={error} onRetry={() => { setError(""); setAttempt((value) => value + 1); }} /> : members === null ? <SectionSkeleton label="正在加载项目参与名单" /> : undefined}
    table={{ fluid: true, rows: visibleMembers, rowKey: (member) => member.userId, ariaLabel: "项目参与名单", columns: [
      { key: "name", header: "成员", render: (member) => <span className="whitespace-normal [overflow-wrap:anywhere]">{member.name}</span> },
      { key: "username", header: "用户名", render: (member) => <span className="whitespace-normal [overflow-wrap:anywhere]">{member.username ?? "未设置"}</span> },
      { key: "title", header: "职务", render: (member) => <span className="whitespace-normal [overflow-wrap:anywhere]">{member.title || "未设置"}</span> },
      { key: "roles", header: "项目编辑角色", render: (member) => <span className="whitespace-normal">{member.roles.map((role) => roleLabels[role]).join("、") || "未配置编辑角色"}</span> },
      { key: "reviewRoles", header: "项目审核职责", render: (member) => <span className="whitespace-normal">
        {reviewDuties?.get(member.userId)?.roles.map(role => projectWorkflowRoleLabels[role]).join("、") || reviewPlaceholder}
      </span> },
      { key: "status", header: "账号状态", render: (member) => <Tag color={member.isActive ? "success" : "default"}>{member.isActive ? "已启用" : "已停用"}</Tag> }
    ] }} emptyState={{ title: filtered ? "没有匹配的参与者" : "暂无项目参与者", message: filtered ? "请调整搜索或账号状态。" : "组织成员仍可查看项目，管理员可直接管理。" }}
    rowActions={readOnly ? undefined : (member) => ({ label: `${member.name} 项目参与操作`, primaryAction: { id: "edit", label: member.roles.length ? "修改编辑角色" : "授予编辑权限", ariaLabel: `修改 ${member.name} 的项目编辑角色`, onSelect: () => void edit(member) }, items: [] })} />
    <ModalDialog open={Boolean(editing) && !readOnly} className="user-permissions-modal-card member-details-card modal-card--md" onDismiss={() => void dismiss()}>{({ titleId }) => <>
      <h2 id={titleId}>配置项目参与者</h2><div className="member-details"><form id={participantFormId} aria-label="项目参与角色" className="settings-form-page" aria-busy={pending} onSubmit={event => { event.preventDefault(); void save(); }}>
        <p>项目：{projectName}</p>
        {adding ? <label htmlFor={participantId}>参与成员</label> : <span>参与成员</span>}
        {adding ? <SearchableSelectControl id={participantId} ariaLabel="选择参与成员" value={userId} disabled={pending || loadingUsers} options={[{ value: "", label: loadingUsers ? "正在加载成员…" : "请选择参与成员" }, ...users.filter((user) => !members?.some((member) => member.userId === user.id)).map((user) => ({ value: user.id, label: `${user.name}${user.isActive ? "" : "（已停用）"}` }))]} onValueChange={setUserId} /> : <p id={participantId}>{editing?.name ?? userId}</p>}
        <MultiSelectDropdown label="项目编辑角色" value={roles} options={roleOptions} disabled={pending || readOnly} onChange={(values) => setRoles(values as ProjectMemberRoleId[])} />
        <p className="member-details__hint">{adding ? "选择成员并分配项目编辑角色；审核与合入职责不随本次分配改变。" : "修改编辑角色不会改变审核与合入职责。"}</p>
        {expectedRoles.length > 0 && <Button {...actionStyle("outline")} htmlType="button" disabled={pending} onClick={() => setRoles([])}>移除项目编辑角色</Button>}
        {saveError ? <div role="alert" aria-label="保存错误摘要"><strong>保存失败</strong><p>{saveError}</p></div> : null}
      </form></div><div className="user-permissions-modal-actions">
        {!adding && dirty ? <Button {...actionStyle("outline")} disabled={pending} onClick={() => { setRoles(expectedRoles); setSaveError(""); }}>放弃</Button> : null}
        <Button {...actionStyle("outline")} disabled={pending} onClick={() => void dismiss()}>关闭</Button>
        {adding || dirty ? <Button {...actionStyle("primary")} htmlType="submit" form={participantFormId} disabled={pending || loadingUsers || !userId || adding && !roles.length}>{pending ? "保存中…" : adding ? "添加参与者" : "保存"}</Button> : null}
      </div><SettingsLeaveGuard dirty={Boolean(editing) && !readOnly && dirty} saving={pending} />
    </>}</ModalDialog>
    {bulk && !readOnly && <OrganizationProjectBulkGrants client={client} projectId={projectId} projectName={projectName} onUpdated={setMembers} onClose={() => setBulk(false)} />}</>;
}
