import { useEffect, useId, useRef, useState } from "react";
import { Button, Checkbox } from "antd";
import { roleLabels } from "@/UserPermissionsPage";
import { requestSettingsLeave } from "@/application/settingsFormNavigation";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ModalDialog } from "@/components/common/ModalDialog";
import { SectionError } from "@/components/common/SectionState";
import { SelectControl } from "@/components/common/SelectControl";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { SettingsLeaveGuard } from "@/components/layout/SettingsFormPage";
import { projectWorkflowRoleLabels, type UserAccount } from "@/domain/users/types";
import { presentError } from "@/infrastructure/http/presentError";
import type { ProjectMember, ProjectMemberRoleId, ProjectWorkflowRoleBindingItem, ProjectWorkflowRoleId } from "@/infrastructure/http/userGovernanceClient";
import type { ProjectMembershipClient } from "./OrganizationProjectsPanel";

const editors: ProjectMemberRoleId[] = ["hardware-user", "hardware-committer", "software-user", "software-committer"];
const reviewers: ProjectWorkflowRoleId[] = ["hardware-committer", "software-committer", "software-user"];
type Duties = Map<string, ProjectWorkflowRoleBindingItem>;
export type PermissionTarget = { member?: ProjectMember; duty?: ProjectWorkflowRoleId };
type Draft = {
  person: ProjectMember;
  edits: ProjectMemberRoleId[];
  review: ProjectWorkflowRoleId[];
  savedReview: ProjectWorkflowRoleId[];
};

function different<T>(a: T[], b: T[]) {
  return a.length !== b.length || a.some(value => !b.includes(value));
}
function toggle<T>(values: T[], value: T) {
  return values.includes(value) ? values.filter(item => item !== value) : [...values, value];
}
function changed(draft: Draft) {
  return different(draft.edits, draft.person.roles) || different(draft.review, draft.savedReview);
}
function initial(person: ProjectMember, duties: Duties | null, duty?: ProjectWorkflowRoleId): Draft {
  const savedReview = duties?.get(person.userId)?.roles ?? [];
  const review = duty && person.isActive && !savedReview.includes(duty) ? [...savedReview, duty] : savedReview;
  return { person, edits: person.roles, review, savedReview };
}

export function ProjectPermissionDialog({ client, projectId, projectName, target, roster, duties, onMembers, onDuties, onClose }: {
  client: ProjectMembershipClient; projectId: string; projectName: string; target: PermissionTarget;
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
  const update = (draft: Draft) => setDrafts(previous => new Map(previous).set(draft.person.userId, draft));
  function select(nextId: string) {
    const user = users?.find(item => item.id === nextId);
    if (!user || pending) return;
    if (!drafts.has(nextId)) {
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
    if (pending || !changes.length) return;
    setPending(true); setError("");
    const nextDuties = new Map(duties);
    for (const [index, draft] of changes.entries()) {
      const { person, edits, review, savedReview } = draft;
      let saved = draft;
      let writingEdit = different(edits, person.roles);
      try {
        if (writingEdit) {
          const result = await client.updateProjectMember(projectId, person.userId, { roles: edits, expectedRoles: person.roles });
          if (!alive.current) return;
          onMembers(result.members);
          saved = { ...saved, person: { ...person, roles: edits } };
          update(saved);
          writingEdit = false;
        }
        if (different(review, savedReview)) {
          const { item } = await client.updateProjectWorkflowRoleBindings(projectId, person.userId, { roles: review, expectedRoles: savedReview });
          if (!alive.current) return;
          if (item.roles.length) nextDuties.set(person.userId, { ...person, email: null, roles: item.roles });
          else nextDuties.delete(person.userId);
          onDuties(new Map(nextDuties));
          update({ ...saved, savedReview: item.roles, review: item.roles });
        }
      } catch (failure) {
        if (!alive.current) return;
        setUserId(person.userId);
        const receipt = (index ? `前 ${index} 人已保存。` : "") + (saved !== draft ? "编辑角色已保存。" : "");
        const code = failure as { code?: string; details?: { code?: string } };
        let message = presentError(failure, "保存失败，请重试。");
        if (code?.code === "CONFLICT" || code?.details?.code === "role-bindings-stale") {
          try {
            if (writingEdit) {
              const { members } = await client.getProjectMembers(projectId);
              if (!alive.current) return;
              onMembers(members);
              const roles = members.find(member => member.userId === person.userId)?.roles ?? [];
              update({ ...saved, person: { ...person, roles }, edits: roles });
            } else {
              const { bindings } = await client.getProjectWorkflowRoleBindings(projectId);
              if (!alive.current) return;
              const latest = new Map(bindings.filter(item => item.roles.length).map(item => [item.userId, item]));
              onDuties(latest);
              const roles = latest.get(person.userId)?.roles ?? [];
              update({ ...saved, review: roles, savedReview: roles });
            }
            const intended = writingEdit ? edits.map(role => roleLabels[role]) : review.map(role => projectWorkflowRoleLabels[role]);
            message = `其他管理员已修改此项。你原计划设为「${intended.join("、") || "无"}」。已加载最新权限，请重新勾选并核对。`;
          } catch { message = "权限已变化，刷新失败。选择已保留，请重试。"; }
        }
        setError(`${person.name}：${receipt}${writingEdit ? "编辑角色" : "审核与合入职责"}未保存。${message}`);
        setConfirm(false); setPending(false);
        return;
      }
    }
    onClose();
  }

  const inactive = current && !current.person.isActive;
  const losesReviewer = duties && changes.some(({ person, savedReview, review }) =>
    person.isActive && savedReview.includes("software-committer") && !review.includes("software-committer"))
    && ![...duties.values()].some(item => item.isActive && (drafts.get(item.userId)?.review ?? item.roles).includes("software-committer"))
    && !changes.some(({ person, review }) => person.isActive && review.includes("software-committer"));
  const needsConfirmation = changes.length > 1 || changes.some(draft => draft.person.userId !== userId || different(draft.review, draft.savedReview)
    || draft.person.roles.some(role => !draft.edits.includes(role)));
  return <DesignProvider><ModalDialog open className="user-permissions-modal-card member-details-card modal-card--md project-permissions-dialog"
    onDismiss={pending ? undefined : () => void dismiss()}>{({ titleId }) => <>
    <h2 id={titleId}>配置项目权限</h2>
    <div className="member-details" aria-busy={pending}>
      <div className="member-details__section">
        <p className="member-details__hint">项目：{projectName}</p>
        {target.member ? <div><strong>{target.member.name}</strong> {target.member.username}</div> : <>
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
              onClick={() => update({ ...current, edits: current.person.roles, review: current.savedReview })}>撤销当前成员修改</Button>}
          </div>}
        </>}
        {inactive && <p className="member-details__hint">账号已停用，仅可移除现有权限。</p>}
      </div>
      <div className="member-details__section" role="group" aria-label="项目编辑角色">
        <h3>项目编辑角色</h3>
        <p className="member-details__hint">允许修改项目参数。选择 MDE 不会自动授予审核职责。</p>
        <div className="grid grid-cols-2 gap-3">{editors.map(role => <Checkbox key={role}
          disabled={pending || !current || (inactive && !current.person.roles.includes(role))}
          checked={current?.edits.includes(role) ?? false}
          onChange={() => current && update({ ...current, edits: toggle(current.edits, role) })}>{roleLabels[role]}</Checkbox>)}</div>
      </div>
      <div className="member-details__section" role="group" aria-label="审核与合入职责">
        <h3>审核与合入</h3>
        <p className="member-details__hint">{duties ? "软件审核人也可合入。只负责合入时，选择「软件合入」即可。" : "审核职责暂不可用，本次只能修改编辑角色。"}</p>
        <div className="flex flex-wrap gap-4">{reviewers.map(role => <Checkbox key={role}
          disabled={pending || !current || !duties || (inactive && !current.savedReview.includes(role))}
          checked={current?.review.includes(role) ?? (!current && target.duty === role)}
          onChange={() => current && update({ ...current, review: toggle(current.review, role) })}>{projectWorkflowRoleLabels[role]}</Checkbox>)}</div>
      </div>
      {error && <div role="alert" aria-label="保存错误摘要" className="settings-form-page__error">{error}</div>}
    </div>
    <div className="user-permissions-modal-actions">
      <Button {...actionStyle("outline")} disabled={pending} onClick={() => void dismiss()}>取消</Button>
      <Button {...actionStyle("primary")} disabled={pending || !changes.length}
        onClick={() => needsConfirmation ? setConfirm(true) : void save()}>{pending ? "保存中…" : "保存"}</Button>
    </div>
    <SettingsLeaveGuard dirty={changes.length > 0 || pending} saving={pending} />
    {confirm && <ConfirmDialog open title="确认更新项目权限" tone="primary" confirmLabel="确认保存" cancelLabel="返回修改"
      description={`${projectName} · ${changes.length} 人`} pending={pending} onConfirm={() => void save()} onCancel={() => setConfirm(false)}
      extra={<div className="grid gap-3">{losesReviewer && <strong className="settings-form-page__error">移除最后一名软件审核人后，参数草稿将无法提交。</strong>}{changes.map(({ person, edits, savedReview, review }) => <div key={person.userId}>
        <strong>{person.name}</strong> {person.username}
        {different(edits, person.roles) && <div>编辑角色：{person.roles.map(role => roleLabels[role]).join("、") || "无"} → {edits.map(role => roleLabels[role]).join("、") || "无"}</div>}
        {different(review, savedReview) && <div>审核与合入：{savedReview.map(role => projectWorkflowRoleLabels[role]).join("、") || "无"} → {review.map(role => projectWorkflowRoleLabels[role]).join("、") || "无"}</div>}
      </div>)}</div>} />}
  </>}</ModalDialog></DesignProvider>;
}
