import { z } from "zod";
import { PROJECT_MEMBER_ROLE_IDS } from "../../auth/types";
import { projectWorkflowRoleIds } from "../../users/types";

export const projectMemberRoleSchema = z.enum(PROJECT_MEMBER_ROLE_IDS);
export const projectMemberSchema = z.object({
  userId: z.string(), name: z.string(), username: z.string().nullable(), title: z.string(),
  isActive: z.boolean(), roles: z.array(projectMemberRoleSchema)
});
export const projectMembersSchema = z.object({
  projectId: z.string(), members: z.array(projectMemberSchema),
  workflowRoles: z.array(z.enum(projectWorkflowRoleIds)).optional()
});
const projectPermissionsSchema = z.object({
  editAll: z.boolean(), hardwareReview: z.boolean(), software: z.enum(["none", "merge", "review"])
}).strict();
export const updateProjectMemberBodySchema = z.union([
  z.object({ permissions: projectPermissionsSchema, expectedPermissions: projectPermissionsSchema }).strict(),
  z.object({ roles: z.array(projectMemberRoleSchema), expectedRoles: z.array(projectMemberRoleSchema) }).strict()
]);
export type UpdateProjectMemberInput = z.infer<typeof updateProjectMemberBodySchema>;
export const projectMembersDtoSchemaCatalog = { ProjectMembersResponse: projectMembersSchema, UpdateProjectMemberBody: updateProjectMemberBodySchema };
export const projectMembersCoveredRouteIds = ["users.getProjectMembers", "users.updateProjectMember"] as const;
export const projectMembersSchemaRegistry = {
  "users.getProjectMembers": {
    summary: "Read explicit project editing participation, separately from review duties",
    tags: ["users" as const], responseBody: "ProjectMembersResponse",
    requestParameters: [{ name: "organizationId", in: "query" as const, schema: { type: "string" as const } }],
    additionalResponses: { "400": "ErrorResponse", "401": "ErrorResponse", "403": "ErrorResponse", "404": "ErrorResponse" }
  },
  "users.updateProjectMember": {
    summary: "Atomically set project permissions or change editing alone using the legacy role array",
    tags: ["users" as const], requestBody: "UpdateProjectMemberBody", responseBody: "ProjectMembersResponse",
    requestParameters: [{ name: "organizationId", in: "query" as const, schema: { type: "string" as const } }],
    additionalResponses: { "400": "ErrorResponse", "401": "ErrorResponse", "403": "ErrorResponse", "404": "ErrorResponse", "409": "ErrorResponse" }
  }
};
