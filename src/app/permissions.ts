import type { PageKey } from "@/appConfig";
import { comparePlatformRoles, migrateLegacyRoleId, roleSupportsWorkflowSlot, type PlatformRoleId } from "@/domain/users/types";

export type ActionKey =
  | "parameter.view"
  | "parameter.edit"
  | "parameter.review"
  | "parameter.merge"
  | "debugging.use"
  | "logs.upload"
  | "logs.admin-domains"
  | "knowledge.edit"
  | "knowledge.manage"
  | "admin.access"
  | "users.manage";

const pageRequiredRoles: Record<PageKey, PlatformRoleId> = {
  home: "guest",
  "parameter-home": "guest",
  parameters: "guest",
  "parameter-changes": "hardware-user",
  "parameter-submissions": "hardware-user",
  "parameter-comparison": "guest",
  "parameter-review": "hardware-committer",
  "parameter-admin": "admin",
  logs: "hardware-user",
  "log-admin": "admin",
  debugging: "hardware-user",
  "node-debugging": "hardware-user",
  "dts-reload": "hardware-user",
  "debugging-admin": "admin",
  "user-permissions": "admin",
  "feedback-admin": "admin",
  "workflow-publication": "platform-admin",
  "platform-organizations": "platform-admin",
  feedback: "guest",
  audit: "admin",
  knowledge: "guest",
  "knowledge-admin": "admin"
};

const actionRequiredRoles: Record<ActionKey, PlatformRoleId> = {
  "parameter.view": "guest",
  "parameter.edit": "hardware-user",
  "parameter.review": "hardware-committer",
  "parameter.merge": "software-user",
  "debugging.use": "hardware-user",
  "logs.upload": "hardware-user",
  "logs.admin-domains": "admin",
  "knowledge.edit": "hardware-user",
  "knowledge.manage": "admin",
  "admin.access": "admin",
  "users.manage": "admin"
};

const roleLabels: Record<PlatformRoleId, string> = {
  guest: "访客",
  "hardware-user": "硬件开发",
  "software-user": "软件开发",
  "hardware-committer": "硬件MDE",
  "software-committer": "软件MDE",
  admin: "管理员",
  "platform-admin": "平台超级管理员"
};

export function getRequiredRoleForPage(pageKey: PageKey): PlatformRoleId {
  return pageRequiredRoles[pageKey] ?? "guest";
}

export function getRequiredRoleForAction(actionKey: ActionKey): PlatformRoleId {
  return actionRequiredRoles[actionKey];
}

export function canAccessParameterReviewPage(roleId: string): boolean {
  const normalizedRole = migrateLegacyRoleId(roleId);
  return canPerform(normalizedRole, "parameter.review") || canPerform(normalizedRole, "parameter.merge");
}

export function projectReviewRoles<T extends { projectId: string | null; roleId: string }>(roles: readonly T[], projectId: string): T[] {
  return roles.filter((role) => (role.projectId === null && migrateLegacyRoleId(role.roleId) === "admin")
    || role.projectId === projectId);
}

export function canAccessPage(roleId: string, pageKey: PageKey, scope?: { path: string; runtimeMode: string;
  permissions?: readonly string[] | null; roles?: readonly { projectId: string | null; roleId: string }[] | null;
  projectMemberships?: readonly { projectId: string; roles: readonly string[] }[] | null }): boolean {
  if (scope?.runtimeMode === "api") {
    // The primary role may come solely from a project's review or merge assignment.
    if (pageKey === "logs" && !scope.permissions?.includes("logs:view")) return false;
    if (pageKey === "dts-reload") return Boolean(scope.permissions?.includes("debugging:dts-reload"));
    if (pageKey === "node-debugging") return Boolean(scope.permissions?.includes("debugging:use"));
  }
  if (pageKey === "user-permissions" && scope?.runtimeMode === "api") {
    return Boolean(scope.permissions?.includes("users:manage") && scope.roles?.some(role => role.projectId === null && (role.roleId === "admin" || role.roleId === "platform-admin")));
  }
  const project = scope?.path.match(/^\/parameter-admin\/projects\/([^/]+)\/configuration\/?$/)?.[1];
  if (pageKey === "parameter-admin" && scope?.runtimeMode === "api" && scope.permissions?.includes("parameter:view")) {
    if (/^\/parameter-admin\/sources\/?$/.test(scope.path)) return true;
    try { if (project && (scope.roles?.some(role => role.projectId === null)
      || scope.projectMemberships?.some(member => member.projectId === decodeURIComponent(project) && member.roles.length > 0))) return true; }
    catch { return false; }
  }
  const normalizedRole = migrateLegacyRoleId(roleId);
  if (pageKey === "parameter-changes") {
    return canAccessPage(roleId, "parameter-submissions", scope) || canAccessParameterReviewPage(roleId)
      || Boolean(scope?.runtimeMode === "api" && scope.projectMemberships?.length);
  }
  if (pageKey === "parameter-review") {
    return canAccessParameterReviewPage(normalizedRole);
  }
  return comparePlatformRoles(normalizedRole, getRequiredRoleForPage(pageKey)) >= 0;
}

export function canPerform(roleId: string, actionKey: ActionKey): boolean {
  const normalizedRole = migrateLegacyRoleId(roleId);
  if (actionKey === "parameter.merge") {
    return roleSupportsWorkflowSlot(normalizedRole, "softwareUser");
  }
  return comparePlatformRoles(normalizedRole, getRequiredRoleForAction(actionKey)) >= 0;
}

export function getDisabledReason(roleId: string, actionKey: ActionKey): string | undefined {
  if (canPerform(roleId, actionKey)) {
    return undefined;
  }
  return `需要${roleLabels[getRequiredRoleForAction(actionKey)]}角色`;
}

export function getRequiredRoleLabel(roleId: PlatformRoleId): string {
  return roleLabels[roleId];
}

export function getAccessibleFallbackPath(roleId: string): string {
  const normalizedRole = migrateLegacyRoleId(roleId);
  if (comparePlatformRoles(normalizedRole, "guest") >= 0) {
    return "/parameter-home";
  }
  return "/";
}
