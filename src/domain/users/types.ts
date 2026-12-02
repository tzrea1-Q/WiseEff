export type RoleDiscipline = "hardware" | "software";

export type PlatformRoleId =
  | "guest"
  | "hardware-user"
  | "software-user"
  | "hardware-committer"
  | "software-committer"
  | "admin"
  | "platform-admin";

export const projectWorkflowRoleLabels = {
  "hardware-committer": "硬件审核",
  "software-committer": "软件审核与合入",
  "software-user": "软件合入"
} satisfies Partial<Record<PlatformRoleId, string>>;

export type ProjectWorkflowRoleId = keyof typeof projectWorkflowRoleLabels;

export function isProjectWorkflowRoleId(roleId: PlatformRoleId): roleId is ProjectWorkflowRoleId {
  return Object.hasOwn(projectWorkflowRoleLabels, roleId);
}

export type PermissionKey =
  | "parameter:view"
  | "parameter:edit"
  | "parameter:edit-critical"
  | "debugging:use"
  | "logs:upload"
  | "parameter:review"
  | "admin:access"
  | "users:manage"
  | "platform:access"
  | "platform:schema-promote"
  | "catalog:author"
  | "catalog:publish"
  | "catalog:review-high-risk";

export type RoleCapability = "view" | "edit" | "publish" | "manage-permissions";

export type PlatformRole = {
  id: PlatformRoleId;
  name: "Guest" | "Hardware User" | "Software User" | "Hardware Committer" | "Software Committer" | "Admin" | "Platform Super Admin";
  description: string;
  discipline?: RoleDiscipline;
  level: "guest" | "user" | "committer" | "admin";
  permissions: readonly PermissionKey[];
};

export type UserRoleBinding = {
  projectId: string | null;
  roleId: PlatformRoleId;
};

export type UserAccount = {
  oidcIdentity?: { issuer: string; subject: string };
  oidcTransfer?: { targetOrganizationId: string; pendingSince: string; verifiedAt: string | null; status: "pending" | "verified" };
  legacyOidcEmail?: string;
  id: string;
  name: string;
  email?: string;
  username?: string;
  title: string;
  roleId: PlatformRoleId;
  roles?: UserRoleBinding[];
  isActive: boolean;
  createdAt: string;
  lastActive: string;
};

export function organizationRoleIds(user: UserAccount): PlatformRoleId[] {
  return user.roles === undefined ? [migrateLegacyRoleId(user.roleId)]
    : [...new Set(user.roles.filter((role) => role.projectId === null && isPlatformRoleId(role.roleId)).map((role) => role.roleId))];
}

export const platformRoles = [
  {
    id: "guest",
    name: "Guest",
    description: "Can view parameter pages only.",
    level: "guest",
    permissions: ["parameter:view"]
  },
  {
    id: "hardware-user",
    name: "Hardware User",
    description: "Hardware-side tools; parameter editing requires explicit project participation and an editing role.",
    discipline: "hardware",
    level: "user",
    permissions: ["parameter:view", "parameter:edit", "debugging:use", "logs:upload"]
  },
  {
    id: "software-user",
    name: "Software User",
    description: "Software-side tools; project editing and independent merge duties are configured separately.",
    discipline: "software",
    level: "user",
    permissions: ["parameter:view", "parameter:edit", "debugging:use", "logs:upload"]
  },
  {
    id: "hardware-committer",
    name: "Hardware Committer",
    description: "Hardware-side tools; project editing and independent hardware review duties are configured separately.",
    discipline: "hardware",
    level: "committer",
    permissions: [
      "parameter:view",
      "parameter:edit",
      "parameter:edit-critical",
      "debugging:use",
      "logs:upload",
      "parameter:review"
    ]
  },
  {
    id: "software-committer",
    name: "Software Committer",
    description: "Software-side tools; project editing and independent software review duties are configured separately.",
    discipline: "software",
    level: "committer",
    permissions: [
      "parameter:view",
      "parameter:edit",
      "parameter:edit-critical",
      "debugging:use",
      "logs:upload",
      "parameter:review"
    ]
  },
  {
    id: "admin",
    name: "Admin",
    description: "Can perform all User and Committer actions and access application admin pages and user management.",
    level: "admin",
    permissions: [
      "parameter:view",
      "parameter:edit",
      "parameter:edit-critical",
      "debugging:use",
      "logs:upload",
      "parameter:review",
      "admin:access",
      "users:manage"
    ]
  },
  {
    id: "platform-admin",
    name: "Platform Super Admin",
    description: "Cross-organization platform operator with org-admin capabilities inside the home organization.",
    level: "admin",
    permissions: [
      "parameter:view",
      "parameter:edit",
      "parameter:edit-critical",
      "debugging:use",
      "logs:upload",
      "parameter:review",
      "admin:access",
      "users:manage",
      "platform:access",
      "platform:schema-promote"
    ]
  }
] as const satisfies readonly PlatformRole[];

const roleRank: Record<PlatformRoleId, number> = {
  guest: 0,
  "hardware-user": 1,
  "software-user": 1,
  "hardware-committer": 2,
  "software-committer": 2,
  admin: 3,
  "platform-admin": 4
};

export function isPlatformRoleId(value: string): value is PlatformRoleId {
  return (
    value === "guest" ||
    value === "hardware-user" ||
    value === "software-user" ||
    value === "hardware-committer" ||
    value === "software-committer" ||
    value === "admin" ||
    value === "platform-admin"
  );
}

export function migrateLegacyRoleId(roleId: string): PlatformRoleId {
  if (isPlatformRoleId(roleId)) {
    return roleId;
  }

  switch (roleId) {
    case "hardware":
      return "hardware-user";
    case "project":
      return "software-user";
    case "user":
      return "hardware-user";
    case "committer":
      return "hardware-committer";
    case "parameter-admin":
      return "software-committer";
    case "admin":
      return "admin";
    default:
      return "guest";
  }
}

export function getPlatformRole(roleId: string): PlatformRole {
  const migratedRoleId = migrateLegacyRoleId(roleId);
  return platformRoles.find((role) => role.id === migratedRoleId) ?? platformRoles[0];
}

export function roleHasPermission(roleId: string, permission: PermissionKey): boolean {
  return getPlatformRole(roleId).permissions.includes(permission);
}

export function comparePlatformRoles(left: string, right: string): number {
  return roleRank[migrateLegacyRoleId(left)] - roleRank[migrateLegacyRoleId(right)];
}

/**
 * When a user holds multiple role bindings, the UI active role is the highest-ranked
 * one so platform-admin is not shadowed by a co-bound admin (roles[0] order is unstable).
 */
export function pickPrimaryPlatformRoleId(roleIds: readonly string[]): PlatformRoleId {
  if (roleIds.length === 0) return "guest";
  return roleIds
    .map((roleId) => migrateLegacyRoleId(roleId))
    .reduce((best, roleId) => (comparePlatformRoles(roleId, best) > 0 ? roleId : best));
}

export function getRolesByDiscipline(discipline: RoleDiscipline): PlatformRole[] {
  return platformRoles.filter((role) => "discipline" in role && role.discipline === discipline);
}

export function roleIncludesRole(roleId: string, includedRoleId: string): boolean {
  const role = migrateLegacyRoleId(roleId);
  const includedRole = migrateLegacyRoleId(includedRoleId);

  if (role === includedRole || role === "admin" || role === "platform-admin") {
    return true;
  }

  if (includedRole === "hardware-user") {
    return role === "software-user" || role === "hardware-committer" || role === "software-committer";
  }

  return false;
}

export type WorkflowRoleSlot = "hardwareCommitter" | "softwareCommitter" | "softwareUser";

export function roleSupportsWorkflowSlot(roleId: string, slot: WorkflowRoleSlot): boolean {
  const role = getPlatformRole(roleId);

  if (role.id === "admin" || role.id === "platform-admin") {
    return true;
  }

  if (slot === "hardwareCommitter") {
    return role.discipline === "hardware" && role.level === "committer";
  }

  if (slot === "softwareCommitter") {
    return role.discipline === "software" && role.level === "committer";
  }

  return role.discipline === "software" && (role.level === "user" || role.level === "committer");
}

export function roleCanBeAssignedToWorkflowSlot(roleId: string, slot: WorkflowRoleSlot): boolean {
  const role = getPlatformRole(roleId);

  if (role.id === "admin" || role.id === "platform-admin") {
    return false;
  }

  return roleSupportsWorkflowSlot(role.id, slot);
}
