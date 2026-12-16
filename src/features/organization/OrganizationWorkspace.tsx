import { useScopeKey } from "@/hooks/useScopeKey";
import { useEffect, useMemo, useState } from "react";
import { OrganizationPage, type OrganizationPageProps } from "@/OrganizationPage";
import { SectionEmpty, SectionError, SectionSkeleton } from "@/components/common/SectionState";
import { ProjectPlatformProvider } from "@/components/common/ProjectTree";
import { Button, Tag } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";

import type { OrganizationProjectCandidate, OrganizationWorkspaceClient } from "@/infrastructure/http/userGovernanceClient";
import type { AuthContextDto } from "@/infrastructure/http/authClient";
import { presentError } from "@/infrastructure/http/presentError";
import { listOrganizationBridges, renameOrganizationBridge, revokeOrganizationBridge } from "@/infrastructure/http/deviceBridgeClient";
import { createIntegrationCredentialClient } from "@/infrastructure/http/logClient";
import { createAccountTransferClient } from "@/infrastructure/http/accountTransferClient";

/** A URL target owns its clients and view state. No session-wide organization switch. */
export function OrganizationWorkspace({ workspaceClient, homeOrganizationId, onAuthorityLost, ...props }: OrganizationPageProps & { workspaceClient?: OrganizationWorkspaceClient; homeOrganizationId?: string; onAuthorityLost?: (context: AuthContextDto) => void }) {
  const urlOrganizationId = new URLSearchParams(props.search).get("organizationId") ?? undefined;
  const scopeId = urlOrganizationId === homeOrganizationId ? undefined : urlOrganizationId;
  const key = useScopeKey(workspaceClient, scopeId, homeOrganizationId, props.state.currentUserId);
  if (!workspaceClient) return urlOrganizationId === undefined ? <OrganizationPage {...props} /> : <SectionEmpty message="当前组织管理连接不支持切换组织。" actionLabel="返回所属组织" onAction={() => props.onNavigate("/organization")} />;
  return <ResolvedOrganizationWorkspace key={key} {...props} requestedId={urlOrganizationId} workspaceClient={workspaceClient} onAuthorityLost={onAuthorityLost} />;
}

function ResolvedOrganizationWorkspace({ requestedId, workspaceClient, onAuthorityLost, ...props }: OrganizationPageProps & { requestedId?: string; workspaceClient: OrganizationWorkspaceClient; onAuthorityLost?: (context: AuthContextDto) => void }) {
  // Enter using the original URL. Peer navigation can add or remove the explicit home ID.
  const [entryOrganizationId] = useState(requestedId);
  const [scope, setScope] = useState<Awaited<ReturnType<typeof workspaceClient.enterOperatingContext>> | null>(null);
  const [error, setError] = useState(""), [attempt, setAttempt] = useState(0);
  const [projects, setProjects] = useState<OrganizationProjectCandidate[] | null>(null), [projectError, setProjectError] = useState("");
  const operatingId = scope?.organization.id;
  const platform = scope?.actor.roles.some((role) => role.projectId === null && role.roleId === "platform-admin");
  const client = useMemo(() => operatingId ? workspaceClient.forOrganization(operatingId) : null, [operatingId, workspaceClient]);
  const bridgeActions = useMemo(() => ({
    list: () => listOrganizationBridges(undefined, operatingId),
    revoke: (id: string, reason: string) => revokeOrganizationBridge(id, reason, undefined, operatingId),
    ...(platform ? { rename: (id: string, label: string) => renameOrganizationBridge(id, label, undefined, operatingId) } : {})
  }), [operatingId, platform]);
  const credentialRepository = useMemo(() => createIntegrationCredentialClient(undefined, operatingId), [operatingId]);
  const foreign = Boolean(scope && scope.organization.id !== scope.actor.organization.id);
  const administrator = Boolean(scope?.actor.permissions.includes("users:manage") && scope.actor.roles.some(role => role.projectId === null && ["admin", "platform-admin"].includes(role.roleId)));
  const accountTransferClient = useMemo(() => platform && operatingId ? createAccountTransferClient(operatingId) : undefined, [platform, operatingId]);

  useEffect(() => {
    let cancelled = false;
    void workspaceClient.enterOperatingContext(entryOrganizationId).then((next) => {
      if (cancelled) return;
      if (!next.actor.permissions.includes("users:manage") || !next.actor.roles.some(role => role.projectId === null && (role.roleId === "admin" || role.roleId === "platform-admin"))) {
        setScope(null); setError("当前账号无法访问此页面。"); onAuthorityLost?.(next.actor); return;
      }
      setError(""); setScope(next);
    })
      .catch((failure: unknown) => { if (!cancelled) setError(presentError(failure, "无法进入该组织，请返回组织目录重试。")); });
    return () => { cancelled = true; };
  }, [workspaceClient, entryOrganizationId, attempt, onAuthorityLost]);
  const reload = () => { setError(""); setAttempt(value => value + 1); };
  const memberClient = props.area === "members" && administrator ? client : null;
  const [previousClient, setPreviousClient] = useState(memberClient);
  if (previousClient !== memberClient) {
    setPreviousClient(memberClient);
    setProjects(null);
    setProjectError("");
  }
  useEffect(() => {
    if (!memberClient) return;
    let cancelled = false;
    void memberClient.listProjectCandidates().then((next) => { if (!cancelled) setProjects(next); })
      .catch((failure: unknown) => { if (!cancelled) setProjectError(presentError(failure, "无法加载该组织的项目，请重试。")); });
    return () => { cancelled = true; };
  }, [memberClient, attempt]);

  if (error) return <SectionError message={error} onRetry={reload} />;
  if (!scope || !client) return <SectionSkeleton label="正在进入组织" />;
  return <DesignProvider><div>
    <section className="organization-operating-scope" aria-label="当前操作组织">
      <div><strong>{scope.organization.name}</strong>{scope.organization.status === "suspended" ? <Tag color="warning">已停用 · 仅可查看</Tag> : null}
        {foreign ? <span>所属组织：{scope.actor.organization.name}</span> : null}</div>
      {platform ? <div className="organization-operating-scope__actions"><Button {...actionStyle("outline")} onClick={() => props.onNavigate("/platform/organizations")}>组织目录</Button>
        {foreign ? <Button {...actionStyle("outline")} onClick={() => props.onNavigate("/organization")}>返回所属组织</Button> : null}</div> : null}
    </section>
    {scope.organization.status === "suspended" ? <p role="status">组织已停用，业务数据仅可查看。{platform ? "可继续办理交接，或返回组织目录恢复组织。" : "请联系平台管理员恢复组织。"}</p> : null}
    <ProjectPlatformProvider projects={projects ?? []}>
    <OrganizationPage key={scope.organization.id} {...props} apiMode readOnly={scope.organization.status === "suspended" || !administrator} directoryScope={scope.organization.id}
            allowHandoverMaintenance={platform && scope.actor.user.isActive && scope.actor.user.organizationId === scope.actor.organization.id && scope.actor.permissions.includes("platform:access")}
            membersState={administrator && (projectError ? <SectionError message={projectError} onRetry={() => { setProjectError(""); reload(); }} />
              : !projects ? <SectionSkeleton label="正在加载组织成员工作区" /> : null)}
            userGovernanceActions={client} teamActions={client} accountTransferClient={accountTransferClient} invitationActions={client} organizationActions={client} reviewRolesClient={client} projectCandidates={projects ?? []} bridgeActions={bridgeActions} credentialRepository={credentialRepository} projectMembershipClient={client}
            onOrganizationUpdated={async (organization) => {
              setScope((current) => current ? { ...current, organization: { ...current.organization, id: organization.id, name: organization.name } } : current);
              if (organization.id === scope.actor.organization.id) await props.onOrganizationUpdated?.(organization);
            }} />
    </ProjectPlatformProvider>
  </div></DesignProvider>;
}
