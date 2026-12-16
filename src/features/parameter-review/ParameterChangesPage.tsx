import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { canAccessParameterReviewPage, projectReviewRoles } from "@/app/permissions";
import type { PageProps } from "@/app/routes";
import { ProjectSelectControl } from "@/components/common/ProjectTree";
import { ViewSwitch } from "@/components/ui/view-switch";
import { migrateLegacyRoleId, type PlatformRoleId } from "@/domain/users/types";
import { useCallback, useMemo, useState } from "react";
import { ParameterReviewPage } from "./ParameterReviewPage";
import { ParameterSubmissionsPage } from "./ParameterSubmissionsPage";

export function ParameterChangesPage(props: PageProps) {
  const { state, search, runtimeMode, sessionRoles, sessionPermissions, projectMemberships, onNavigate } = props;
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const projectId = params.get("project") ?? params.get("projectId");
  const currentUser = state.users.find((user) => user.id === state.currentUserId);
  const projects = state.configDraft.projects;
  const reviewRoles = useMemo(() => {
    const result = new Map<string, PlatformRoleId[]>();
    for (const project of projects) {
      const roles = runtimeMode === "api"
        ? currentUser?.isActive ? projectReviewRoles(sessionRoles ?? [], project.id)
          .map((role) => migrateLegacyRoleId(role.roleId))
          .filter((role) => !sessionPermissions || sessionPermissions.includes("parameter:review")
            || (role === "software-user" && sessionPermissions.includes("parameter:edit"))) : []
        : [migrateLegacyRoleId(state.activeRoleId)];
      const duties = roles.filter(canAccessParameterReviewPage);
      if (duties.length) result.set(project.id, duties);
    }
    return result;
  }, [projects, currentUser?.isActive, runtimeMode, sessionPermissions, sessionRoles, state.activeRoleId]);
  const canReview = projectId === null ? reviewRoles.size > 0 : reviewRoles.has(projectId);
  const scope = canReview && params.get("scope") !== "mine" ? "review" : "mine";
  const availableProjects = useMemo(() => scope === "mine" ? projects : projects.filter(({ id }) => reviewRoles.has(id)),
    [projects, reviewRoles, scope]);
  const projectIds = useMemo(() => projectId === null ? availableProjects.map(({ id }) => id) : [projectId], [availableProjects, projectId]);
  const scopeKey = JSON.stringify([scope, projectId, projectIds, props.runtime?.operatingOrganizationId, params.get("organizationId"),
    state.currentUserId, state.activeRoleId, currentUser?.isActive, currentUser?.roles, sessionRoles, projectMemberships, sessionPermissions]);
  const [busyState, setBusyState] = useState({ scopeKey, busy: false });
  const busy = busyState.scopeKey === scopeKey && busyState.busy;
  const onBusyChange = useCallback((next: boolean) => setBusyState((current) =>
    current.scopeKey === scopeKey && current.busy === next ? current : { scopeKey, busy: next }), [scopeKey]);

  const changeFilter = (key: "scope" | "project", value: string) => {
    if (busy) return;
    const next = new URLSearchParams(window.location.search);
    next.delete("request"); next.delete("legacyRequest"); next.delete("memberRequest");
    if (key === "project") {
      next.delete("projectId"); next.delete("module"); next.delete("parameter");
      next.set("scope", scope);
    }
    if (value) next.set(key, value);
    else next.delete(key);
    onNavigate(`/parameter-changes?${next.toString()}${window.location.hash}`);
  };

  if (projectId !== null && !projects.some((project) => project.id === projectId)) {
    return <DesignProvider><div className="review-state"><p role="alert">项目链接无效，未加载其他项目的变更。</p>
      <Button {...actionStyle("outline")} htmlType="button" onClick={() => changeFilter("project", "")}>返回全部项目</Button>
    </div></DesignProvider>;
  }

  const names = new Set<string>();
  const repeatedNames = new Set<string>();
  for (const { name } of availableProjects) {
    if (names.has(name)) repeatedNames.add(name);
    names.add(name);
  }
  return <div className="parameter-changes-page">
    <div className="parameter-changes-page__scope">
      {canReview ? <ViewSwitch variant="toggle-outline" ariaLabel="变更中心视图" value={scope}
        onValueChange={(value) => changeFilter("scope", value)}
        items={[{ value: "mine", label: "我的提交", disabled: busy }, { value: "review", label: "审阅队列", disabled: busy }]} />
        : <span>我的提交</span>}
      <div className="parameter-changes-page__project">
        <ProjectSelectControl ariaLabel="项目" size="filter" value={projectId ?? ""} disabled={busy}
          onValueChange={(value) => changeFilter("project", value)}
          options={[{ value: "", label: "全部项目" }, ...availableProjects.map(({ id, name, platformNames, code }) => ({
            value: id, platformNames, code, label: repeatedNames.has(name) ? `${name}（${id}）` : name
          }))]} />
      </div>
    </div>
    {scope === "review" ? <ParameterReviewPage key={scopeKey} {...props} projectIds={projectIds} reviewRoles={reviewRoles} onBusyChange={onBusyChange} />
      : <ParameterSubmissionsPage key={scopeKey} {...props} projectIds={projectIds} onBusyChange={onBusyChange} />}
  </div>;
}
