import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { DataTable } from "@/components/admin/DataTable";
import { DetailDrawer } from "@/components/design-system/DetailDrawer";
import { SectionError, SectionSkeleton } from "@/components/common/SectionState";
import { SelectControl } from "@/components/common/SelectControl";
import { MultiSelectDropdown } from "@/components/MultiSelectDropdown";
import { Button } from "antd";
import { actionStyle } from "@/components/design-system/actionStyle";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { SettingsLeaveGuard } from "@/components/layout/SettingsFormPage";
import { requestSettingsLeave } from "@/application/settingsFormNavigation";
import { permissionLabels, projectPermissions, sameProjectPermissions, type ProjectPermissions } from "@/domain/users/projectPermissions";
import { presentError } from "@/infrastructure/http/presentError";
import type { ProjectMember, ProjectWorkflowRoleBindingItem } from "@/infrastructure/http/userGovernanceClient";
import type { ProjectMembershipClient } from "./OrganizationProjectsPanel";
import { ProjectPermissionFields } from "./ProjectPermissionFields";

type Grant = { userId: string; name: string; previous: ProjectPermissions; next: ProjectPermissions; state: "ready" | "saved" | "review" | "blocked"; message: string };
const labels = (permissions: ProjectPermissions) => permissionLabels(permissions).join("、") || "无";

function addPermissions(current: ProjectPermissions, grant: ProjectPermissions): ProjectPermissions {
  return {
    editAll: current.editAll || grant.editAll,
    hardwareReview: current.hardwareReview || grant.hardwareReview,
    software: current.software === "review" || grant.software === "none" ? current.software : grant.software
  };
}

export function OrganizationProjectBulkGrants({ client, projectId, projectName, onUpdated, onDuties, onClose }: {
  client: ProjectMembershipClient; projectId: string; projectName: string;
  onUpdated: (members: ProjectMember[]) => void;
  onDuties: Dispatch<SetStateAction<Map<string, ProjectWorkflowRoleBindingItem> | null>>;
  onClose: () => void;
}) {
  const [data, setData] = useState<{ teams: Awaited<ReturnType<ProjectMembershipClient["listTeams"]>>; users: Awaited<ReturnType<ProjectMembershipClient["listUsers"]>> } | null>(null);
  const [teamId, setTeamId] = useState(""), [userIds, setUserIds] = useState<string[]>([]);
  const [permissions, setPermissions] = useState(() => projectPermissions([], []));
  const hasGrants = permissions.editAll || permissions.hardwareReview || permissions.software !== "none";
  const [rows, setRows] = useState<Grant[] | null>(null), [pending, setPending] = useState(false), [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0), [submitted, setSubmitted] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    let cancelled = false;
    void Promise.all([client.listTeams(), client.listUsers()]).then(([teams, users]) => { if (!cancelled) setData({ teams, users }); })
      .catch((failure: unknown) => { if (!cancelled) setError(presentError(failure, "无法加载团队与成员，请重试。")); });
    return () => { cancelled = true; };
  }, [client, attempt]);

  const usersById = useMemo(() => new Map(data?.users.map(user => [user.id, user])), [data]);
  async function preview(reconcile = false) {
    if (pending) return;
    setPending(true); setError("");
    try {
      const [roster, { bindings }, users] = await Promise.all([
        client.getProjectMembers(projectId), client.getProjectWorkflowRoleBindings(projectId), client.listUsers()
      ]);
      if (!alive.current) return;
      const previousRows = new Map(rows?.map(row => [row.userId, row]));
      const currentUsers = new Map(users.map(user => [user.id, user]));
      const currentRoles = new Map(roster.members.map(member => [member.userId, member.roles]));
      const duties = new Map(bindings.filter(binding => binding.roles.length).map(binding => [binding.userId, binding]));
      const grants = userIds.map((userId): Grant => {
        const old = previousRows.get(userId);
        if (reconcile && old && (old.state === "saved" || old.state === "blocked")) return old;
        const person = currentUsers.get(userId);
        const previous = projectPermissions(currentRoles.get(userId) ?? [], duties.get(userId)?.roles ?? []);
        const next = addPermissions(previous, permissions);
        const blocked = !person ? "已跳过：成员已不存在或不属于当前组织" : !person.isActive ? "已跳过：账号已停用" : "";
        const satisfied = sameProjectPermissions(previous, next);
        const known = person ?? usersById.get(userId);
        return { userId, name: known ? `${known.name}${known.username ? ` · ${known.username}` : ""}` : old?.name ?? userId, previous, next, state: blocked ? "blocked" : satisfied ? "saved" : "ready",
          message: blocked || (satisfied ? "已核实生效" : "待授予") };
      });
      setRows(grants); setData((current) => current ? { ...current, users } : current);
      onUpdated(roster.members);
      onDuties(duties);
    } catch (failure) { if (alive.current) setError(presentError(failure, "无法核对当前权限，请重试。")); }
    finally { if (alive.current) setPending(false); }
  }
  async function grant() {
    if (!rows || pending) return;
    setPending(true); setSubmitted(true); setError("");
    for (const row of rows.filter((item) => item.state === "ready")) {
      if (!alive.current) return;
      let result: Grant;
      try {
        const { projectId: savedProjectId, members, workflowRoles } = await client.updateProjectMember(projectId, row.userId, {
          permissions: row.next, expectedPermissions: row.previous
        });
        if (!alive.current) return;
        const person = usersById.get(row.userId);
        const actual = members.find((member) => member.userId === row.userId);
        if (savedProjectId !== projectId || !person || !workflowRoles ||
            !sameProjectPermissions(projectPermissions(actual?.roles ?? [], workflowRoles), row.next)) {
          throw new Error("无法确定授权结果。");
        }
        result = { ...row, state: "saved", message: actual?.isActive === false ? "权限已保存，账号已停用" : "已生效" };
        onUpdated(members);
        onDuties(current => {
          const updated = new Map(current);
          if (workflowRoles.length) updated.set(person.id, {
            userId: person.id, name: person.name, username: person.username ?? null, email: person.email ?? null,
            title: person.title, isActive: actual?.isActive ?? person.isActive, roles: workflowRoles
          });
          else updated.delete(person.id);
          return updated;
        });
      } catch (failure) {
        result = { ...row, state: "review", message: `${presentError(failure, "授权未确认。")} 请重新核对后重试。` };
      }
      if (alive.current) setRows((current) => current?.map((item) => item.userId === row.userId ? result : item) ?? null);
    }
    if (alive.current) setPending(false);
  }
  const readyCount = rows?.filter((row) => row.state === "ready").length ?? 0;
  const savedCount = rows?.filter((row) => row.state === "saved").length ?? 0;
  const retryCount = rows?.filter(row => row.state === "review").length ?? 0;
  const skippedCount = rows?.filter(row => row.state === "blocked").length ?? 0;
  const dirty = pending || (submitted ? readyCount > 0 || retryCount > 0 : Boolean(teamId || userIds.length || hasGrants));
  const dismiss = async () => { if (!pending && await requestSettingsLeave()) onClose(); };
  return <DesignProvider><DetailDrawer title="批量授予项目权限" wide pending={pending}
    onDismiss={() => void dismiss()} actions={<>
      {!rows ? <Button {...actionStyle("primary")} disabled={pending || !data || !userIds.length || !hasGrants} onClick={() => void preview()}>预览授权</Button> : <>
        <Button {...actionStyle("outline")} disabled={pending} onClick={() => { setRows(null); setSubmitted(false); setError(""); }}>重新选择</Button>
        {retryCount > 0 && <Button {...actionStyle("outline")} disabled={pending} onClick={() => void preview(true)}>重新核对可重试项</Button>}
        {readyCount > 0 && <Button {...actionStyle("primary")} disabled={pending} onClick={() => void grant()}>{pending ? "正在授予" : `确认授予 ${readyCount} 人`}</Button>}
      </>}
    </>}>
    <div className="member-details">
      <p>项目：{projectName}</p>
      <p className="member-details__hint">批量授权只增加权限。选「无」会保留原权限，选「仅合入」也会保留已有的软件审核权限。</p>
      {error && <SectionError message={error} onRetry={() => { if (data) void preview(Boolean(rows)); else { setError(""); setAttempt((value) => value + 1); } }} />}
      {!data && !error ? <SectionSkeleton label="正在加载团队与成员" /> : data && !rows ? <div className="member-details__section" inert={pending}>
        <SelectControl ariaLabel="选择来源团队" value={teamId} options={[{ value: "", label: "全部组织成员" }, ...data.teams.map((team) => ({ value: team.id, label: team.name }))]} onValueChange={(id) => { setTeamId(id); setUserIds(data.teams.find((team) => team.id === id)?.memberIds ?? []); }} />
        <MultiSelectDropdown key={teamId} label="选择实际授权成员" searchable allowBulk disabled={pending} value={userIds} options={[...new Set([...(teamId ? data.teams.find((team) => team.id === teamId)?.memberIds ?? [] : data.users.map(user => user.id)), ...userIds])].map((id) => {
          const user = usersById.get(id);
          return { value: id, label: user ? `${user.name} · ${user.username ?? user.id}${user.isActive ? "" : "（已停用）"}` : `${id}（成员不可用）` };
        })} onChange={setUserIds} />
        <p className="member-details__hint">已选择 {userIds.length} 人。将跳过已停用或不属于当前组织的成员。</p>
        <ProjectPermissionFields value={permissions} onChange={setPermissions} disabled={pending} />
      </div> : null}
      {rows && <>
        <DataTable fluid ariaLabel="批量项目授权结果" rows={rows} rowKey={(row) => row.userId} columns={[
          { key: "name", header: "具体成员", render: (row) => row.name },
          { key: "project", header: "项目", render: () => projectName },
          { key: "previous", header: "原项目权限", render: (row) => <span className="whitespace-normal">{labels(row.previous)}</span> },
          { key: "next", header: "授权后权限", render: (row) => <span className="whitespace-normal">{labels(row.state === "blocked" ? row.previous : row.next)}</span> },
          { key: "result", header: "结果", render: (row) => <span className="whitespace-normal">{row.message}</span> }
        ]} />
        {submitted && <p role="status">已生效 {savedCount} 人，需重试 {retryCount} 人，已跳过 {skippedCount} 人{readyCount ? `，待授予 ${readyCount} 人` : ""}</p>}
      </>}
    </div>
    <SettingsLeaveGuard dirty={dirty} saving={pending} description="离开将放弃本次授权的选择及尚待处理的项目权限。已生效的权限会保留。" />
  </DetailDrawer></DesignProvider>;
}
