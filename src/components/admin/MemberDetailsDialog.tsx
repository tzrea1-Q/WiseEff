import { useEffect, useState, type ReactNode } from "react";
import { z } from "zod";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import type { UserGovernanceActions } from "@/UserPermissionsPage";
import type { PrototypeState, User } from "@/domain/prototype/types";
import { DetailDrawer } from "@/components/design-system/DetailDrawer";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { SettingsFormPage } from "@/components/layout/SettingsFormPage";
import { Button, Input } from "antd";
import { ProjectPermissionDialog, type ProjectPermissionClient } from "@/features/organization/ProjectPermissionDialog";
import { useScopeKey } from "@/hooks/useScopeKey";
import { requestSettingsLeave } from "@/application/settingsFormNavigation";
import { presentError } from "@/infrastructure/http/presentError";
import { MemberOidcIdentityPanel } from "./MemberOidcIdentityPanel";
import { isProjectWorkflowRoleId, organizationRoleIds } from "@/domain/users/types";
import { permissionLabels, projectPermissions } from "@/domain/users/projectPermissions";
import { ViewSwitch } from "@/components/ui/view-switch";
import { SectionEmpty, SectionError, SectionSkeleton } from "@/components/common/SectionState";
import { ProjectTree, useProjectPath } from "@/components/common/ProjectTree";
import { SearchField } from "@/components/common/SearchField";
import type { OrganizationProjectCandidate, ProjectMember, ProjectWorkflowRoleBindingItem } from "@/infrastructure/http/userGovernanceClient";

type Props = {
  user: User;
  state: PrototypeState;
  actions?: UserGovernanceActions;
  roleEditor: ReactNode;
  teamMembership?: ReactNode;
  onUpdated: (user: User) => void;
  onClose: () => void;
  oidcIssuer?: string;
  projects?: OrganizationProjectCandidate[];
  projectPermissionsClient?: ProjectPermissionClient;
  readOnly?: boolean;
  onManageTeams?: () => void;
};

function MemberProjectPermissions({ client, user, projectId, projectName, onUpdated, onClose }: {
  client: ProjectPermissionClient; user: User; projectId: string; projectName: string;
  onUpdated: (user: User) => void; onClose: () => void;
}) {
  const [members, setMembers] = useState<ProjectMember[] | null>(null);
  const [duties, setDuties] = useState<Map<string, ProjectWorkflowRoleBindingItem> | null>(null);
  const [error, setError] = useState(""), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void Promise.all([client.getProjectMembers(projectId), client.getProjectWorkflowRoleBindings(projectId)])
      .then(([roster, workflow]) => {
        if (!active) return;
        setMembers(roster.members);
        setDuties(new Map(workflow.bindings.map(item => [item.userId, item])));
      })
      .catch(failure => { if (active) setError(presentError(failure, "无法加载项目权限，请重试。")); });
    return () => { active = false; };
  }, [client, projectId, attempt]);

  if (!members || !duties) return <DetailDrawer title={projectName} onDismiss={onClose} pending={false}>
    {error ? <SectionError message={error} onRetry={() => { setError(""); setAttempt(n => n + 1); }} />
      : <SectionSkeleton label="正在加载项目权限" />}
  </DetailDrawer>;

  const roster = new Map(members.map(person => [person.userId, person]));
  const member = roster.get(user.id) ?? { userId: user.id, name: user.name, title: user.title,
    username: user.username ?? null, isActive: duties.get(user.id)?.isActive ?? user.isActive, roles: [] };
  return <ProjectPermissionDialog client={client} projectId={projectId} projectName={projectName}
    target={{ member }} roster={roster} duties={duties} onClose={onClose} onMembers={setMembers}
    onDuties={next => {
      setDuties(next);
      // Only workflow bindings belong in the directory. Editing is scoped to the project roster.
      const current = user.roles ?? [{ projectId: null, roleId: user.roleId }];
      onUpdated({ ...user, roles: [
        ...current.filter(binding => binding.projectId !== projectId || !isProjectWorkflowRoleId(binding.roleId)),
        ...(next.get(user.id)?.roles ?? []).map(roleId => ({ projectId, roleId }))
      ] });
    }} />;
}

export function MemberDetailsDialog({ user, state, actions, roleEditor, teamMembership, onUpdated, onClose, oidcIssuer, projects = state.configDraft.projects, projectPermissionsClient, readOnly = false, onManageTeams }: Props) {
  const [name, setName] = useState(user.name);
  const [title, setTitle] = useState(user.title);
  const [email, setEmail] = useState(user.email ?? "");
  const [username, setUsername] = useState<string | null>(null);
  const [usernameError, setUsernameError] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [projectQuery, setProjectQuery] = useState("");
  const projectPath = useProjectPath();
  const selectedProject = projects.find(project => project.id === projectId);
  const permissionScope = useScopeKey(projectPermissionsClient, projectId, user.id);
  const needle = projectQuery.trim().toLocaleLowerCase();
  const visibleProjects = projects.filter(project => !needle ||
    projectPath(project.id, project.name, project.platformNames).toLocaleLowerCase().includes(needle));
  const [area, setArea] = useState("profile");
  const emailChanged = email.trim() !== (user.email ?? "");
  const dirty = name !== user.name || title !== user.title || emailChanged;
  const caller = state.users.find((member) => member.id === state.currentUserId);
  const platformAdmin = caller && organizationRoleIds(caller).includes("platform-admin");
  const canCorrectUsername = platformAdmin && !readOnly && Boolean(user.username && actions?.correctLocalUsername);
  const identityDisabledReason = organizationRoleIds(user).includes("platform-admin") && !platformAdmin
    ? "只有平台超级管理员可以修改此账号的身份绑定。" : undefined;

  async function dismiss() {
    if (pending || !(await requestSettingsLeave())) return;
    onClose();
  }

  async function save() {
    if (pending || !actions?.updateUserProfile || readOnly) return;
    if (!name.trim()) { setError("姓名不能为空。"); return; }
    if (emailChanged && !z.string().email().safeParse(email.trim()).success) { setError("请输入有效的资料邮箱。"); return; }
    setPending(true); setError(""); setSaved(false);
    try {
      const updated = await actions.updateUserProfile(user.id, { name: name.trim(), title: title.trim(), ...(emailChanged ? { email: email.trim() } : {}) });
      onUpdated(updated); setName(updated.name); setTitle(updated.title); setEmail(updated.email ?? ""); setSaved(true);
    } catch (failure) {
      setError(presentError(failure, "成员资料保存失败，请重试。"));
    } finally { setPending(false); }
  }

  async function saveUsername() {
    if (pending || !canCorrectUsername || !username?.trim() || !actions?.correctLocalUsername) return;
    setPending(true); setUsernameError("");
    try {
      onUpdated(await actions.correctLocalUsername(user.id, username.trim()));
      setUsername(null);
    } catch (failure) {
      setUsernameError(presentError(failure, "本地登录名保存失败，请重试。"));
    } finally { setPending(false); }
  }

  if (selectedProject && projectPermissionsClient && !readOnly) {
    return <MemberProjectPermissions key={permissionScope} client={projectPermissionsClient} user={user}
      projectId={selectedProject.id} projectName={projectPath(selectedProject.id, selectedProject.name, selectedProject.platformNames)}
      onUpdated={onUpdated} onClose={() => setProjectId(null)} />;
  }

  return <DesignProvider>
    <DetailDrawer title={`${user.name} · 成员资料`} pending={pending} onDismiss={() => void dismiss()}>
        <div className="member-details">
            <ViewSwitch variant="tabs" ariaLabel="成员资料分区" value={area} onValueChange={setArea} items={[
              { value: "profile", label: "基本资料", id: "member-details-profile", panelId: "member-details-profile-panel" },
              { value: "access", label: "访问权限", id: "member-details-access", panelId: "member-details-access-panel" },
              { value: "projects", label: "项目职责", id: "member-details-projects", panelId: "member-details-projects-panel" }
            ]} />
            <div hidden={area !== "profile"} role="tabpanel" id="member-details-profile-panel" aria-labelledby="member-details-profile">
            {readOnly ? <dl><dt>姓名</dt><dd>{user.name}</dd><dt>本地登录名</dt><dd>{user.username ?? "未设置"}</dd><dt>资料邮箱</dt><dd>{user.email ?? "未填写"}</dd><dt>职务</dt><dd>{user.title || "未填写"}</dd></dl> : <SettingsFormPage label="成员基本资料" saveLabel="保存基本资料" dirty={dirty} saving={pending} error={error} onSave={() => void save()}
              onDiscard={() => { setName(user.name); setTitle(user.title); setEmail(user.email ?? ""); setError(""); setSaved(false); }}>
              <div className="member-details__section">
              <div className="flex flex-wrap items-center gap-2">
                <p className="member-details__hint">本地登录名：{user.username ?? "未设置"}</p>
                {canCorrectUsername ? <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={pending} onClick={() => { setUsername(user.username!); setUsernameError(""); }}>更正本地登录名</Button> : null}
              </div>
              <label className="user-permissions-modal-field"><span>姓名</span>
                <Input className="user-permissions-modal-control" required value={name} disabled={pending || !actions?.updateUserProfile}
                  onChange={(event) => { setName(event.target.value); setError(""); setSaved(false); }} />
              </label>
              <label className="user-permissions-modal-field"><span>职务（选填）</span>
                <Input className="user-permissions-modal-control" value={title} disabled={pending || !actions?.updateUserProfile}
                  onChange={(event) => { setTitle(event.target.value); setError(""); setSaved(false); }} />
              </label>
              <label className="user-permissions-modal-field"><span>资料邮箱</span>
                <Input className="user-permissions-modal-control" type="email" value={email} disabled={pending || !actions?.updateUserProfile}
                  onChange={(event) => { setEmail(event.target.value); setError(""); setSaved(false); }} />
              </label>
              {oidcIssuer && <p className="member-details__hint">外部登录使用「访问权限」中的 OIDC 身份绑定。</p>}
              {saved ? <p role="status" className="member-details__hint">成员资料已保存。</p> : null}
              </div>
            </SettingsFormPage>}
            {teamMembership}
            {onManageTeams && !readOnly ? <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={onManageTeams}>管理团队归属</Button> : null}
            </div>
            <div hidden={area !== "access"} role="tabpanel" id="member-details-access-panel" aria-labelledby="member-details-access">
            {oidcIssuer ? <MemberOidcIdentityPanel user={user} issuer={oidcIssuer} actions={actions} onUpdated={onUpdated} disabledReason={identityDisabledReason} readOnly={readOnly} /> : null}
            <section className="member-details__section" aria-label="组织角色与权限"><h3>组织角色与工具权限</h3>{roleEditor}</section>
            </div>
            <div hidden={area !== "projects"} role="tabpanel" id="member-details-projects-panel" aria-labelledby="member-details-projects">
            {projects.length ?
            <div className="member-details__section">
              <p className="member-details__hint">下方列出审核与合入职责。{projectPermissionsClient && !readOnly && "选择项目可配置参数编辑、硬件审核和软件权限。"}</p>
              <SearchField ariaLabel="搜索平台或项目" placeholder="搜索平台或项目" value={projectQuery} onValueChange={setProjectQuery} />
              {!visibleProjects.length && <p role="status">没有匹配的项目。</p>}
              <div className="member-details__projects"><ProjectTree items={visibleProjects} projectId={project => project.id}
                platformNames={project => project.platformNames} query={projectQuery}>{project => {
                const roles = (user.roles ?? []).filter(binding => binding.projectId === project.id).map(binding => binding.roleId);
                const duties = permissionLabels(projectPermissions([], roles));
                return <div className="member-details__project" key={project.id}><div><strong>{project.name}</strong>
                  <span className="member-details__hint">{duties.join("、") || "未分配审核与合入职责"}</span></div>
                  {projectPermissionsClient && !readOnly ? <Button {...actionStyle("outline", "sm")} htmlType="button" aria-label={`配置 ${user.name} 在 ${project.name} 的项目权限`}
                    onClick={() => { void (async () => { if (await requestSettingsLeave()) { setName(user.name); setTitle(user.title); setEmail(user.email ?? ""); setError(""); setProjectId(project.id); } })(); }}>配置权限</Button> : null}
                </div>;
              }}</ProjectTree></div>
            </div> : <SectionEmpty message="本组织暂无可配置的项目。" />}
            </div>
        </div>
    </DetailDrawer>
    <ConfirmDialog open={username !== null && !!canCorrectUsername} title="更正本地登录名" confirmLabel="保存登录名" pending={pending} error={usernameError}
      confirmDisabled={!username?.trim() || username.trim().toLowerCase() === user.username}
      description="下次本地登录请使用新登录名和原密码。当前会话继续有效。登录名为 3–64 个字符，可用字母、数字、点、下划线和连字符。"
      extra={<label className="user-permissions-modal-field"><span>新本地登录名</span>
        <Input className="user-permissions-modal-control" autoComplete="off" maxLength={64} disabled={pending} value={username ?? ""}
          onChange={event => { setUsername(event.target.value); setUsernameError(""); }} />
      </label>}
      onCancel={() => setUsername(null)} onConfirm={() => void saveUsername()} />
  </DesignProvider>;
}
