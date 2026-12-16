import type { AuthContext, BackendPermission, BackendRoleId, RoleBinding } from "./types";

const roleRank: Record<BackendRoleId, number> = {
  guest: 0,
  "hardware-user": 1,
  "software-user": 1,
  "hardware-committer": 2,
  "software-committer": 2,
  admin: 3,
  "platform-admin": 4
};

const rolePermissions: Record<BackendRoleId, BackendPermission[]> = {
  guest: ["parameter:view", "logs:view", "knowledge:view"],
  "hardware-user": [
    "parameter:view",
    "parameter:edit",
    "debugging:use",
    "debugging:view",
    "debugging:read",
    "debugging:write",
    "debugging:rollback",
    "debugging:dts-reload",
    "logs:view",
    "logs:upload",
    "logs:feedback",
    "knowledge:view",
    "knowledge:edit"
  ],
  "software-user": [
    "parameter:view",
    "parameter:edit",
    "debugging:use",
    "debugging:view",
    "debugging:read",
    "debugging:write",
    "debugging:rollback",
    "debugging:dts-reload",
    "logs:view",
    "logs:upload",
    "logs:feedback",
    "knowledge:view",
    "knowledge:edit"
  ],
  "hardware-committer": [
    "parameter:view",
    "parameter:edit",
    "parameter:edit-critical",
    "debugging:use",
    "debugging:view",
    "debugging:read",
    "debugging:write",
    "debugging:rollback",
    "debugging:dts-reload",
    "logs:view",
    "logs:upload",
    "logs:feedback",
    "knowledge:view",
    "knowledge:edit",
    "parameter:review"
  ],
  "software-committer": [
    "parameter:view",
    "parameter:edit",
    "parameter:edit-critical",
    "debugging:use",
    "debugging:view",
    "debugging:read",
    "debugging:write",
    "debugging:rollback",
    "debugging:dts-reload",
    "logs:view",
    "logs:upload",
    "logs:feedback",
    "knowledge:view",
    "knowledge:edit",
    "parameter:review"
  ],
  admin: [
    "parameter:view",
    "parameter:edit",
    "parameter:edit-critical",
    "debugging:use",
    "debugging:view",
    "debugging:read",
    "debugging:write",
    "debugging:rollback",
    "debugging:dts-reload",
    "debugging:admin",
    "logs:view",
    "logs:upload",
    "logs:feedback",
    "logs:analyze",
    "logs:archive",
    "logs:admin-domains",
    "knowledge:view",
    "knowledge:edit",
    "knowledge:manage",
    "parameter:review",
    "admin:access",
    "users:manage",
    "catalog:author",
    "catalog:publish",
    "catalog:review-high-risk"
  ],
  "platform-admin": [
    "parameter:view",
    "parameter:edit",
    "parameter:edit-critical",
    "debugging:use",
    "debugging:view",
    "debugging:read",
    "debugging:write",
    "debugging:rollback",
    "debugging:dts-reload",
    "debugging:admin",
    "logs:view",
    "logs:upload",
    "logs:feedback",
    "logs:analyze",
    "logs:archive",
    "logs:admin-domains",
    "knowledge:view",
    "knowledge:edit",
    "knowledge:manage",
    "parameter:review",
    "admin:access",
    "users:manage",
    "catalog:author",
    "catalog:publish",
    "catalog:review-high-risk",
    "platform:access",
    "platform:schema-promote"
  ]
};

export function compareRoles(left: BackendRoleId, right: BackendRoleId) {
  return roleRank[left] - roleRank[right];
}

export function permissionsForRoles(roleIds: BackendRoleId[]): BackendPermission[] {
  return Array.from(new Set(roleIds.flatMap((roleId) => rolePermissions[roleId] ?? [])));
}

// Project review/merge duties reuse organization role IDs. They never grant device access.
export function grantsDebugPermission(binding: RoleBinding, permission: BackendPermission) {
  if (binding.projectId !== null) {
    if (binding.roleId === "software-user" || binding.roleId === "hardware-committer" ||
        binding.roleId === "software-committer") return false;
    // Legacy project hardware viewers retain their existing access, without a new write grant.
    if (binding.roleId === "hardware-user" && permission === "debugging:dts-reload") return false;
  }
  return canPerform(binding.roleId, permission);
}

export function permissionsForBindings(bindings: readonly RoleBinding[]): BackendPermission[] {
  return permissionsForRoles(bindings.map(({ roleId }) => roleId)).filter((permission) =>
    !permission.startsWith("debugging:") || bindings.some((binding) => grantsDebugPermission(binding, permission)));
}

export function canPerform(roleId: BackendRoleId, permission: BackendPermission) {
  return rolePermissions[roleId].includes(permission);
}

export function canOperateInOrganization(actor: AuthContext, organizationId: string): boolean {
  return actor.user.isActive && actor.user.organizationId === actor.organization.id && (
    organizationId === actor.organization.id || (
      actor.permissions.includes("platform:access") &&
      actor.roles.some((role) => role.roleId === "platform-admin" && role.projectId === null)
    )
  );
}
