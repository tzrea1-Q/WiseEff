import { useScopeKey } from "@/hooks/useScopeKey";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, CircleAlert, CircleCheck, RefreshCw } from "lucide-react";
import type { PrototypeState } from "@/domain/prototype/types";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { SectionError, SectionSkeleton } from "@/components/common/SectionState";
import { SearchField } from "@/components/common/SearchField";
import { SettingsFormPage, SettingsFormSection, useDirtyState } from "@/components/layout/SettingsFormPage";
import { requestSettingsLeave } from "@/application/settingsFormNavigation";
import { Button, Checkbox, Table, Tag, type TableColumnsType } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import {
  createUserGovernanceClient,
  type ProjectWorkflowRoleId,
  type ProjectWorkflowRoleBindingsDto
} from "@/infrastructure/http/userGovernanceClient";
import { projectWorkflowRoleLabels as ROLE_LABELS, type UserAccount } from "@/domain/users/types";
import { presentError } from "@/infrastructure/http/presentError";
import "./project-review-roles.css";

export type ProjectReviewRolesPanelProps = {
  projectId: string;
  projectName?: string;
  userId?: string;
  backLabel?: string;
  onBack?: () => void;
  state?: PrototypeState;
  userGovernanceClient?: Pick<ReturnType<typeof createUserGovernanceClient>,
    "listUsers" | "getProjectWorkflowRoleBindings" | "updateProjectWorkflowRoleBindings">;
};

const ALL_WORKFLOW_ROLES: ProjectWorkflowRoleId[] = ["hardware-committer", "software-committer", "software-user"];
const DUTY_HELP: Record<ProjectWorkflowRoleId, string> = {
  "hardware-committer": "审核需要硬件检视的变更。",
  "software-committer": "审核参数变更，并可执行软件合入。",
  "software-user": "执行已通过审核的变更合入。"
};
const defaultUserGovernanceClient = createUserGovernanceClient();

type RoleChange = { user: UserAccount; currentRoles: ProjectWorkflowRoleId[]; nextRoles: ProjectWorkflowRoleId[] };

export function ProjectReviewRolesPanel(props: ProjectReviewRolesPanelProps) {
  const key = useScopeKey(props.userGovernanceClient, props.projectId, props.userId);
  return <ProjectReviewRolesContent key={key} {...props} />;
}

function ProjectReviewRolesContent({ projectId, projectName = projectId, userId, backLabel = "返回项目列表", onBack, userGovernanceClient = defaultUserGovernanceClient }: ProjectReviewRolesPanelProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [bindingsDto, setBindingsDto] = useState<ProjectWorkflowRoleBindingsDto | null>(null);
  const [users, setUsers] = useState<UserAccount[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [draftRoles, setDraftRoles] = useState<Record<string, ProjectWorkflowRoleId[]>>({});
  const [savingUserId, setSavingUserId] = useState<string | null>(null);
  const [saveSuccessMessage, setSaveSuccessMessage] = useState<string | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<RoleChange[] | null>(null);
  const [failedUserId, setFailedUserId] = useState<string | null>(null);

  const generation = useRef({ version: 0, active: false });
  const fetchData = useCallback((pendingChanges: RoleChange[] = []) => {
    const requests = generation.current;
    const request = ++requests.version;
    return Promise.all([
      userGovernanceClient.listUsers(), userGovernanceClient.getProjectWorkflowRoleBindings(projectId)
    ]).then(([usersList, projectBindings]) => {
      if (request !== requests.version) return null;
      setUsers(usersList);
      setBindingsDto(projectBindings);
      const savedDrafts = Object.fromEntries(projectBindings.bindings.map((binding) => [binding.userId, [...binding.roles]]));
      setDraftRoles({ ...savedDrafts, ...Object.fromEntries(pendingChanges.map((change) => [change.user.id, change.nextRoles])) });
      return null;
    }).catch((loadError: unknown) => {
      if (request !== requests.version) return null;
      const message = presentError(loadError, "加载项目审核角色失败，请稍后重试。");
      setError(message);
      return message;
    }).finally(() => { if (request === requests.version) setLoading(false); });
  }, [projectId, userGovernanceClient]);

  useEffect(() => {
    const requests = generation.current;
    requests.active = true;
    void fetchData();
    return () => { requests.active = false; requests.version++; };
  }, [fetchData]);

  const loadData = (preserveError = false, pendingChanges: RoleChange[] = []) => {
    setLoading(true);
    if (!preserveError) setError(null);
    return fetchData(pendingChanges);
  };

  const currentRolesMap = useMemo(() => new Map(bindingsDto?.bindings.map((binding) => [binding.userId, binding.roles])), [bindingsDto]);
  const savedRoles = users.map((user) => ALL_WORKFLOW_ROLES.filter((role) => currentRolesMap.get(user.id)?.includes(role)));
  const roleDrafts = users.map((user, index) => ALL_WORKFLOW_ROLES.filter((role) => (draftRoles[user.id] ?? savedRoles[index]).includes(role)));
  const dirty = useDirtyState(roleDrafts, savedRoles);
  const changes: RoleChange[] = users.flatMap((user, index) => savedRoles[index].join() === roleDrafts[index].join() ? [] : [{
    user, currentRoles: currentRolesMap.get(user.id) ?? [], nextRoles: draftRoles[user.id] ?? []
  }]);
  const filteredUsers = users.filter((user) => (!userId || user.id === userId) && [user.name, user.username, user.email, user.title]
    .some((value) => value?.toLowerCase().includes(searchQuery.trim().toLowerCase())));
  const changedIds = new Set(changes.map((change) => change.user.id));
  const activeBindings = bindingsDto?.bindings.filter((binding) => binding.isActive) ?? [];
  const softwareReviewers = activeBindings.filter((binding) => binding.roles.includes("software-committer"));
  const pools = [
    { title: "硬件审核池", members: activeBindings.filter((binding) => binding.roles.includes("hardware-committer")) },
    { title: "软件审核池", members: softwareReviewers },
    { title: "软件合入池", members: activeBindings.filter((binding) => binding.roles.includes("software-user") || binding.roles.includes("software-committer")) }
  ];
  const missingPools = pools.filter((pool) => !pool.members.length);

  const toggleUserRole = (userId: string, roleId: ProjectWorkflowRoleId) => {
    const current = draftRoles[userId] ?? currentRolesMap.get(userId) ?? [];
    setDraftRoles((previous) => ({ ...previous, [userId]: current.includes(roleId) ? current.filter((role) => role !== roleId) : [...current, roleId] }));
    setError(null);
    setFailedUserId(null);
    setSaveSuccessMessage(null);
  };

  const handleConfirmSave = async () => {
    if (!confirmDialog || savingUserId) return;
    setError(null);
    setSaveSuccessMessage(null);
    for (const [index, change] of confirmDialog.entries()) {
      if (!generation.current.active) return;
      const { user, currentRoles, nextRoles } = change;
      setSavingUserId(user.id);
      try {
        const saved = await userGovernanceClient.updateProjectWorkflowRoleBindings(projectId, user.id, { roles: nextRoles, expectedRoles: currentRoles });
        setDraftRoles((current) => ({ ...current, [user.id]: saved.item.roles }));
        setBindingsDto((current) => current ? { ...current, bindings: [
          ...current.bindings.filter((binding) => binding.userId !== user.id),
          { userId: user.id, name: user.name, username: user.username ?? null, email: user.email ?? null, title: user.title, isActive: user.isActive, roles: saved.item.roles }
        ] } : current);
      } catch (saveError) {
        if (!generation.current.active) return;
        setFailedUserId(user.id);
        if ((saveError as { details?: { code?: string } })?.details?.code === "role-bindings-stale") {
          const refreshError = await loadData(true, confirmDialog.slice(index + 1));
          setError(`更新冲突：${user.name} 的角色已被其他管理员修改。${refreshError
            ? `刷新失败：${refreshError} 未保存的更改已保留，请先刷新后重新核对。`
            : "已刷新最新数据，请重新核对后保存。"}`);
        } else {
          setError(`${user.name}：${presentError(saveError, "更新项目审核角色失败，请重试。")} 已保存的成员保持不变，其余更改尚未保存。`);
        }
        setConfirmDialog(null);
        setSavingUserId(null);
        return;
      }
    }
    setSaveSuccessMessage(`已成功更新 ${confirmDialog.map((change) => change.user.name).join("、")} 的项目审核角色。`);
    setConfirmDialog(null);
    await loadData();
    setSavingUserId(null);
  };

  const busy = loading || Boolean(savingUserId);
  if (loading && !bindingsDto) return <SectionSkeleton label="正在加载项目审核角色配置…" />;
  if (error && !bindingsDto) return <SectionError message={error} onRetry={() => void loadData()} />;

  const roleCheckbox = (user: UserAccount, role: ProjectWorkflowRoleId) => {
    const current = currentRolesMap.get(user.id) ?? [];
    const checked = (draftRoles[user.id] ?? current).includes(role);
    const invalid = !userId && failedUserId === user.id && Boolean(error);
    return <Checkbox
      key={role}
      checked={checked}
      disabled={busy || (!user.isActive && !current.includes(role) && !checked)}
      onChange={() => toggleUserRole(user.id, role)}
      aria-label={`为 ${user.name} 配置 ${ROLE_LABELS[role]}`}
      aria-invalid={invalid || undefined}
      aria-describedby={invalid ? `review-role-error-${user.id}` : undefined}
      title={user.isActive ? DUTY_HELP[role] : "已停用成员仅可移除现有职责"}
    >
      {userId ? <span><strong>{ROLE_LABELS[role]}</strong><small>{DUTY_HELP[role]}</small></span> : null}
    </Checkbox>;
  };
  const columns: TableColumnsType<UserAccount> = [
    {
      key: "member", title: "成员", width: "24%",
      render: (_, user) => <>
        <div className="project-review-roles__identity">
          <strong>{user.name}</strong>
          {changedIds.has(user.id) && <Tag color="processing">待保存</Tag>}
        </div>
        <small>{user.username ?? user.email ?? user.id}</small>
        {failedUserId === user.id && error ? <p id={`review-role-error-${user.id}`} className="settings-form-page__error">{error}</p> : null}
      </>
    },
    { key: "title", title: "职务", width: "18%", render: (_, user) => user.title || "—" },
    {
      key: "status", title: "账号状态", width: "13%",
      render: (_, user) => <Tag color={user.isActive ? "success" : "default"}>{user.isActive ? "已启用" : "已停用"}</Tag>
    },
    ...ALL_WORKFLOW_ROLES.map((role) => ({
      key: role, title: ROLE_LABELS[role], align: "center" as const, className: "project-review-roles__duty",
      render: (_: unknown, user: UserAccount) => roleCheckbox(user, role)
    }))
  ];

  return <DesignProvider><div className="project-review-roles-panel">
    <div className="project-review-roles__header">
      {onBack && <Button {...actionStyle("outline")} icon={<ArrowLeft size={16} aria-hidden="true" />} onClick={onBack} disabled={busy}>{backLabel}</Button>}
      <Button {...actionStyle("outline")} icon={<RefreshCw size={16} aria-hidden="true" />} disabled={busy} onClick={async () => { if (await requestSettingsLeave()) void loadData(); }}>刷新</Button>
    </div>
    <SettingsFormPage label="项目审核角色设置" saveLabel={userId ? "保存审核职责" : "保存"} dirty={dirty} saving={busy} error={error ?? undefined}
      onSave={() => setConfirmDialog(changes)} onDiscard={() => {
        setDraftRoles(Object.fromEntries(currentRolesMap)); setError(null); setFailedUserId(null); setSaveSuccessMessage(null);
      }}>
      {!userId ? <SettingsFormSection title={`${projectName} 项目审核角色配置`} help="候选池显示已保存职责且账号已启用的成员。">
        {!missingPools.length && <div className="project-review-roles__ready" role="status"><CircleCheck size={16} aria-hidden="true" />审核职责已就绪</div>}
        <div className="project-review-roles__pools" role="group" aria-label="审核职责候选池">
          {pools.map((pool) => <article className="project-review-roles__pool" key={pool.title} aria-label={pool.title}>
            <div className="project-review-roles__pool-title">
              <h3>{pool.title}</h3>
              <Tag variant="filled" color={pool.members.length ? "success" : "warning"}>
                {pool.members.length ? `${pool.members.length} 人就绪` : "待配置"}
              </Tag>
            </div>
            {pool.members.length > 3 ? <details className="project-review-roles__names">
              <summary>{pool.members.slice(0, 2).map((member) => member.name).join("、")} 等 {pool.members.length} 人</summary>
              <p>{pool.members.map((member) => member.name).join("、")}</p>
            </details> : <div className="project-review-roles__names">{pool.members.map((member) => member.name).join("、") || "暂无可用成员"}</div>}
          </article>)}
        </div>
        {missingPools.length ? <div className="project-review-roles__notice" role="alert">
          <CircleAlert size={18} aria-hidden="true" />
          <div><strong>审核职责未就绪</strong><p>{softwareReviewers.length > 0
            ? `${missingPools.map((pool) => pool.title).join("、")}暂无可用成员。当前参数值草稿已有软件审核人。`
            : "参数值草稿需要至少一名软件审核人。请为下方一名已启用成员勾选「软件审核与合入」并保存。"}
          </p></div>
        </div> : null}
      </SettingsFormSection> : null}
      <SettingsFormSection title={userId ? `${projectName} · 审核职责` : "组织成员职责授权"} help="授予审核或合入职责不会授予参数编辑权限。">
        {saveSuccessMessage ? <div className="project-review-roles__ready" role="status"><CircleCheck size={16} aria-hidden="true" />{saveSuccessMessage}</div> : null}
        {!userId ? <div className="project-review-roles__tools">
          <SearchField ariaLabel="搜索成员" placeholder="搜索姓名、用户名、邮箱或职务" value={searchQuery} disabled={busy} onValueChange={setSearchQuery} />
          <span>{searchQuery.trim() ? `匹配 ${filteredUsers.length} 人 / 共 ${users.length} 人` : `共 ${users.length} 位成员`}
            {changes.length > 0 && <strong> · {changes.length} 人待保存</strong>}
          </span>
        </div> : null}
        {userId ? <div className="project-review-roles__single">
          {filteredUsers.length ? filteredUsers.map(user => (
            <fieldset key={user.id} disabled={busy}>
              <legend>{user.name}</legend>
              {!user.isActive ? <p>成员已停用，仅可移除现有职责。</p> : null}
              {ALL_WORKFLOW_ROLES.map(role => roleCheckbox(user, role))}
            </fieldset>
          )) : <p>该成员已不在当前组织。</p>}
        </div> : <div className="project-review-roles__table-scroll">
          <Table<UserAccount>
            className="project-review-roles__table"
            aria-label="组织成员职责授权"
            rowKey="id"
            tableLayout="fixed"
            pagination={false}
            locale={{ emptyText: searchQuery.trim() ? "暂无匹配成员" : "当前组织暂无成员" }}
            columns={columns}
            dataSource={filteredUsers}
            rowClassName={user => changedIds.has(user.id) ? "project-review-roles__modified" : ""}
          />
        </div>}
      </SettingsFormSection>
    </SettingsFormPage>
    {confirmDialog ? <ConfirmDialog open title="确认更新项目审核角色" tone="primary" confirmLabel="确认保存" cancelLabel="取消"
      pending={busy} onCancel={() => setConfirmDialog(null)} onConfirm={() => void handleConfirmSave()}
      description={<div className="project-review-roles__confirmation"><p>将更新项目 <strong>{projectName}</strong> 中 {confirmDialog.length} 位成员的审核职责。</p>
        <ul>{confirmDialog.map((change) => <li key={change.user.id}><strong>{change.user.name}</strong>
          <dl><dt>变更前</dt><dd>{change.currentRoles.map((role) => ROLE_LABELS[role]).join("、") || "未配置"}</dd>
            <dt>变更后</dt><dd>{change.nextRoles.map((role) => ROLE_LABELS[role]).join("、") || "移除本项目全部审核职责"}</dd></dl>
        </li>)}</ul></div>} /> : null}
  </div></DesignProvider>;
}
