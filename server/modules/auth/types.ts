export const BACKEND_ROLE_IDS = [
  "guest",
  "hardware-user",
  "software-user",
  "hardware-committer",
  "software-committer",
  "admin",
  "platform-admin"
] as const;

export type BackendRoleId = (typeof BACKEND_ROLE_IDS)[number];

/** Project edit grants are never organization or workflow roles. Legacy inputs remain readable. */
export const PROJECT_MEMBER_ROLE_IDS = ["parameter-editor", "hardware-user", "software-user", "hardware-committer", "software-committer"] as const;
export type ProjectMemberRoleId = (typeof PROJECT_MEMBER_ROLE_IDS)[number];

export const BACKEND_PERMISSIONS = [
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
  "logs:analyze",
  "logs:archive",
  "logs:feedback",
  "logs:admin-domains",
  "knowledge:view",
  "knowledge:edit",
  "knowledge:manage",
  "parameter:review",
  "admin:access",
  "users:manage",
  "platform:access",
  "platform:schema-promote",
  "catalog:author",
  "catalog:publish",
  "catalog:review-high-risk"
] as const;

export type BackendPermission = (typeof BACKEND_PERMISSIONS)[number];

export type AuthenticatedUser = {
  id: string;
  organizationId: string;
  name: string;
  email?: string;
  emailVerified?: boolean;
  username?: string;
  title: string;
  isActive: boolean;
};

export type RoleBinding = {
  projectId: string | null;
  roleId: BackendRoleId;
};

export type AuthContext = {
  user: AuthenticatedUser;
  organization: {
    id: string;
    name: string;
    status?: "active" | "suspended";
  };
  roles: RoleBinding[];
  /** Project editing participation; never review duties or organization roles. */
  projectMemberships?: Array<{ projectId: string; roles: ProjectMemberRoleId[] }>;
  permissions: BackendPermission[];
};
