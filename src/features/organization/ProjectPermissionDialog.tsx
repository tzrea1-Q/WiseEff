import { useEffect, useId, useRef, useState } from "react";
import { Button } from "antd";
import { X } from "lucide-react";
import { requestSettingsLeave } from "@/application/settingsFormNavigation";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ModalDialog } from "@/components/common/ModalDialog";
import { SectionError } from "@/components/common/SectionState";
import { SelectControl } from "@/components/common/SelectControl";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { SettingsLeaveGuard } from "@/components/layout/SettingsFormPage";
import { permissionLabels, projectPermissions, sameProjectPermissions, type ProjectPermissions } from "@/domain/users/projectPermissions";
import type { UserAccount } from "@/domain/users/types";
import { presentError } from "@/infrastructure/http/presentError";
import type { ProjectMember, ProjectWorkflowRoleBindingItem, ProjectWorkflowRoleId } from "@/infrastructure/http/userGovernanceClient";
import type { ProjectMembershipClient } from "./OrganizationProjectsPanel";
import { ProjectPermissionFields } from "./ProjectPermissionFields";

type Duties = Map<string, ProjectWorkflowRoleBindingItem>;
export type PermissionTarget = { member?: ProjectMember; duty?: ProjectWorkflowRoleId };
export type ProjectPermissionClient = Pick<ProjectMembershipClient, "getProjectMembers" | "getProjectWorkflowRoleBindings" | "updateProjectMember" | "listUsers">;
type Draft = {
  person: ProjectMember;
  permissions: ProjectPermissions;
  expectedPermissions: ProjectPermissions;
};

function changed({ permissions, expectedPermissions }: Draft) {
  return !sameProjectPermissions(permissions, expectedPermissions);
}
function grantsInactiveMember({ person, permissions, expectedPermissions }: Draft) {
  return !person.isActive && ((permissions.editAll && !expectedPermissions.editAll)
    || (permissions.hardwareReview && !expectedPermissions.hardwareReview)
    || (permissions.software === "review" && expectedPermissions.software !== "review")
    || (permissions.software === "merge" && expectedPermissions.software === "none"));
}
function describePermissions(value: ProjectPermissions) {
  return permissionLabels(value).join("、") || "无";
}
function initial(person: ProjectMember, duties: Duties | null, duty?: ProjectWorkflowRoleId): Draft {
  const roles = duties?.get(person.userId)?.roles ?? [];
  const expectedPermissions = projectPermissions(person.roles, roles);
  const permissions = duty && person.isActive && duties ? projectPermissions(person.roles, [...roles, duty]) : expectedPermissions;
  return { person, permissions, expectedPermissions };
}

export function ProjectPermissionDialog({ client, projectId, projectName, target, roster, duties, onMembers, onDuties, onClose }: {
  client: ProjectPermissionClient;
  projectId: string; projectName: string; target: PermissionTarget;
  roster: Map<string, ProjectMember>; duties: Duties | null;
  onMembers: (members: ProjectMember[]) => void; onDuties: (next: Duties) => void; onClose: () => void;
}) {
  const id = useId();
  const [users, setUsers] = useState<UserAccount[] | null>(null);
  const [loadError, setLoadError] = useState(""), [attempt, setAttempt] = useState(0);
  const [userId, setUserId] = useState(target.member?.userId ?? "");
  const [drafts, setDrafts] = useState<Map<string, Draft>>(() => new Map(target.member ?
    [[target.member.userId, initial(target.member, duties)]] : []));
  const [pending, setPending] = useState(false), [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (target.member) return;
    let cancelled = false;
    void client.listUsers().then(list => { if (!cancelled) setUsers(list); })
      .catch(failure => { if (!cancelled) setLoadError(presentError(failure, "无法加载组织成员，请重试。")); });
    return () => { cancelled = true; };
  }, [client, target.member, attempt]);

  const current = drafts.get(userId);
  const changes = [...drafts.values()].filter(changed);
  const blocked = changes.find(grantsInactiveMember);
  const update = (draft: Draft) => setDrafts(previous => new Map(previous).set(draft.person.userId, draft));
  function select(nextId: string) {
    if (pending) return;
    if (!drafts.has(nextId)) {
      const user = users?.find(item => item.id === nextId);
      if (!user) return;
      const person = { userId: nextId, name: user.name, username: user.username ?? null, title: user.title,
        isActive: user.isActive, roles: roster.get(nextId)?.roles ?? [] };
      update(initial(person, duties, target.duty));
    }
    setUserId(nextId);
  }
  async function dismiss() {
    if (!pending && await requestSettingsLeave()) onClose();
  }

  async function save() {
    if (pending || blocked || !changes.length) return;
    setPending(true); setError("");
    const nextDuties = new Map(duties);
    // Save replacement reviewers before any removals, including when a later write fails.
    const ordered = [...changes].sort((a, b) => Number(b.permissions.software === "review") - Number(a.permissions.software === "review"));
    for (const [index, draft] of ordered.entries()) {
      const { person, permissions, expectedPermissions } = draft;
      try {
        // An unread duty roster is unknown, never an empty set to send back.
        const result = await client.updateProjectMember(projectId, person.userId, duties
          ? { permissions, expectedPermissions }
          : { roles: permissions.editAll ? ["parameter-editor"] : [], expectedRoles: person.roles });
        if (!alive.current) return;
        const saved = result.members.find(member => member.userId === person.userId) ?? { ...person, roles: [] };
        if (result.projectId !== projectId || !sameProjectPermissions(permissions, projectPermissions(saved.roles, result.workflowRoles ?? []))) {
          throw new Error("返回的权限与所选权限不同，请重新加载项目权限。");
        }
        if (duties) {
          if (!result.workflowRoles) throw new Error("未收到审核与合入权限，请重新加载项目权限。");
          if (result.workflowRoles.length) nextDuties.set(person.userId, { ...saved, email: null, roles: result.workflowRoles });
          else nextDuties.delete(person.userId);
          onDuties(new Map(nextDuties));
        }
        onMembers(result.members);
        update(initial(saved, nextDuties));
      } catch (failure) {
        if (!alive.current) return;
        setUserId(person.userId);
        const receipt = index ? `已保存 ${index} 人。` : "";
        const code = failure as { code?: string; details?: { code?: string } };
        let message = presentError(failure, "保存失败，请重试。");
        if (code?.code === "CONFLICT" || code?.details?.code === "role-bindings-stale") {
          try {
            const [{ members }, workflow, directory] = await Promise.all([client.getProjectMembers(projectId),
              duties ? client.getProjectWorkflowRoleBindings(projectId) : null, target.member ? null : client.listUsers()]);
            if (!alive.current) return;
            if (directory) setUsers(directory);
            onMembers(members);
            const latest = workflow && new Map(workflow.bindings.filter(item => item.roles.length).map(item => [item.userId, item]));
            if (latest) onDuties(latest);
            const editors = new Map(members.map(item => [item.userId, item]));
            const accounts = directory && new Map(directory.map(item => [item.id, item]));
            setDrafts(previous => {
              const next = new Map<string, Draft>();
              for (const [id, existing] of previous) {
                const editor = editors.get(id);
                const isActive = accounts ? accounts.get(id)?.isActive === true
                  : editor?.isActive ?? latest?.get(id)?.isActive ?? existing.person.isActive;
                // Keep the original comparison values for other pending edits. Rebasing
                // them silently could overwrite a concurrent change on the next save.
                if (id !== person.userId && changed(existing)) {
                  next.set(id, { ...existing, person: { ...existing.person, isActive } });
                } else {
                  next.set(id, initial({ ...existing.person, ...editor, isActive, roles: editor?.roles ?? [] }, latest));
                }
              }
              return next;
            });
            message = `其他管理员已修改此项。你原计划设为「${describePermissions(permissions)}」。已加载最新权限，请重新选择并核对。`;
          } catch (refreshFailure) {
            message = `权限已变化，刷新失败。选择已保留。${presentError(refreshFailure, "请重试。")}`;
          }
        }
        if (!alive.current) return;
        setError(`${receipt}${person.name} 的权限未保存。${message}`);
        setConfirm(false); setPending(false);
        return;
      }
    }
    onClose();
  }

  const inactive = current && !current.person.isActive;
  const losesReviewer = duties && changes.some(({ person, expectedPermissions, permissions }) =>
    person.isActive && expectedPermissions.software === "review" && permissions.software !== "review")
    && ![...duties.values()].some(item => item.isActive && item.roles.includes("software-committer") && !drafts.has(item.userId))
    && ![...drafts.values()].some(({ person, permissions }) => person.isActive && permissions.software === "review");
  const needsConfirmation = changes.length > 1 || changes.some(({ person, permissions, expectedPermissions }) =>
    person.userId !== userId || !sameProjectPermissions(permissions, { ...expectedPermissions, editAll: true }));
  return <DesignProvider><ModalDialog open className="user-permissions-modal-card member-details-card modal-card--md project-permissions-dialog"
    onDismiss={pending ? undefined : () => void dismiss()}>{({ titleId }) => <>
    <div className="project-permissions-dialog__title">
      <h2 id={titleId}>项目权限配置</h2>
      <Button type="text" aria-label="关闭配置" icon={<X size={18} aria-hidden="true" />} disabled={pending} onClick={() => void dismiss()} />
    </div>
    <div className="member-details" aria-busy={pending}>
      <div className="member-details__section">
        <p className="member-details__hint">项目：{projectName}</p>
        {target.member ? <div className="project-permissions-dialog__member">
          <span className="member-details__hint">成员</span>
          <span className="project-permissions-dialog__avatar" aria-hidden="true">{Array.from(target.member.name)[0]}</span>
          <strong>{target.member.name}</strong>
          {target.member.title && <span className="member-details__hint">· {target.member.title}</span>}
          {target.member.username && <span className="member-details__hint">（{target.member.username}）</span>}
        </div> : <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor={id}>参与成员</label>
            <span className="member-details__hint">切换成员会保留待保存的修改</span>
          </div>
          {loadError ? <SectionError message={loadError} onRetry={() => { setLoadError(""); setAttempt(value => value + 1); }} /> :
            <SelectControl id={id} ariaLabel="选择参与成员" searchInPopup value={userId} disabled={pending || !users}
              placeholder={!users ? "正在加载成员…" : "按姓名、用户名或职务搜索"}
              options={(users ?? []).map(user => ({
                value: user.id, label: `${user.name}${user.username ? " · " + user.username : ""}${user.isActive ? "" : "（已停用）"}`,
                searchText: `${user.title} ${user.email ?? ""}`, disabled: !user.isActive && (!!target.duty || !roster.has(user.id))
              }))} onValueChange={select} />}
          {changes.length > 0 && <div className="flex flex-wrap items-center gap-1">
            <span className="member-details__hint">待保存</span>
            {changes.map(({ person }) => <Button key={person.userId} size="small" type={person.userId === userId ? "default" : "link"}
              disabled={pending} onClick={() => select(person.userId)}>{person.name}</Button>)}
            {current && changed(current) && <Button type="link" size="small" disabled={pending}
              onClick={() => update({ ...current, permissions: current.expectedPermissions })}>撤销当前成员修改</Button>}
          </div>}
        </>}
        {inactive && <p className="member-details__hint">账号已停用，仅可移除现有权限。</p>}
        {blocked && <p className="settings-form-page__error">{blocked.person.name} 的账号已不可用，请撤销对该成员的新增授权。</p>}
        {!duties && <p className="member-details__hint">审核与合入权限暂不可用，本次仅修改参数编辑权限。</p>}
      </div>
      <ProjectPermissionFields value={current?.permissions ?? projectPermissions([], target.duty ? [target.duty] : [])}
        onChange={permissions => current && update({ ...current, permissions })} disabled={pending || !current}
        inactive={inactive ? current.expectedPermissions : undefined} dutiesUnavailable={!duties} />
      {error && <div role="alert" aria-label="保存错误摘要" className="settings-form-page__error">{error}</div>}
    </div>
    <div className="user-permissions-modal-actions">
      <Button {...actionStyle("outline")} disabled={pending} onClick={() => void dismiss()}>取消</Button>
      <Button {...actionStyle("primary")} disabled={pending || !!blocked || !changes.length}
        onClick={() => needsConfirmation ? setConfirm(true) : void save()}>{pending ? "保存中…" : "保存"}</Button>
    </div>
    <SettingsLeaveGuard dirty={changes.length > 0 || pending} saving={pending} />
    {confirm && <ConfirmDialog open title="确认更新项目权限" tone="primary" confirmLabel="确认保存" cancelLabel="返回修改"
      description={`${projectName} · ${changes.length} 人`} pending={pending} onConfirm={() => void save()} onCancel={() => setConfirm(false)}
      extra={<div className="grid gap-3">{losesReviewer && <strong className="settings-form-page__error">移除最后一名软件审核人后，参数草稿将无法提交。</strong>}{changes.map(({ person, permissions, expectedPermissions }) => <div key={person.userId}>
        <strong>{person.name}</strong> {person.username}
        <div>{describePermissions(expectedPermissions)} → {describePermissions(permissions)}</div>
      </div>)}</div>} />}
  </>}</ModalDialog></DesignProvider>;
}
