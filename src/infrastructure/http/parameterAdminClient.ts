import { createApiClient } from "./apiClient";
import { createDefaultApiClient } from "./defaultApiClient";
import type { ProjectSeedInput } from "@/domain/parameters/initializationTypes";
import type { FlatModuleNode } from "@/domain/modules/moduleTree";
import { createParameterCatalogClient } from "./parameterCatalogClient";
import type { CatalogListQuery } from "./parameterCatalogDtos";
import type { ProjectDeletionPreview, ProjectDeletionStatus } from "@/domain/parameters/projectDeletionPreview";

export type ParameterModuleDto = FlatModuleNode;

export type ProjectAdminSummaryDto = {
  id: string;
  name: string;
  code: string;
  /** Ops lifecycle: typically `initialized` | `maintenance`. */
  status: string;
  /** Legacy API field. Lifecycle is controlled solely by status. */
  initializationStatus?: string;
  moduleCount: number;
  parameterCount: number;
  openConflictCount: number;
  releasedBaselineCount: number;
  canonicalOwned?: boolean;
  updatedAt: string;
};

export type ProjectAdminModuleDto = {
  id: string;
  projectId: string;
  name: string;
  sortOrder: number;
};

export type ProjectAdminDetailDto = ProjectAdminSummaryDto & {
  modules: ProjectAdminModuleDto[];
};

export type CreateProjectAdminInput = {
  name: string;
  code: string;
  id?: string;
  seed?: ProjectSeedInput;
};

export type UpdateProjectAdminInput = {
  name?: string;
  code?: string;
  status?: string;
};

export type CreateParameterModuleAdminInput = {
  name: string;
  parentId?: string | null;
  description?: string;
  scope?: string;
  sortOrder?: number;
  importance?: "high" | "medium" | "low";
};

export type UpdateParameterModuleAdminInput = {
  name?: string;
  description?: string;
  scope?: string;
  sortOrder?: number;
  importance?: "high" | "medium" | "low";
};

export type MoveParameterModuleAdminInput = {
  parentId: string | null;
};

type ItemsEnvelope<T> = { items: T[] };
type ItemEnvelope<T> = { item: T };

type ApiClient = ReturnType<typeof createApiClient>;

export function createParameterAdminClient(client: ApiClient = createDefaultApiClient()) {
  const catalogClient = createParameterCatalogClient();
  return {
    async listProjects() {
      const response = await client.get<ItemsEnvelope<ProjectAdminSummaryDto>>("/api/v1/parameters/admin/projects");
      return response.items;
    },
    async getProject(projectId: string) {
      const response = await client.get<ItemEnvelope<ProjectAdminDetailDto>>(`/api/v1/parameters/admin/projects/${encodeURIComponent(projectId)}`);
      return response.item;
    },
    async createProject(input: CreateProjectAdminInput) {
      const response = await client.post<ItemEnvelope<ProjectAdminSummaryDto>>("/api/v1/parameters/admin/projects", input);
      return response.item;
    },
    async updateProject(projectId: string, input: UpdateProjectAdminInput) {
      const response = await client.patch<ItemEnvelope<ProjectAdminDetailDto>>(
        `/api/v1/parameters/admin/projects/${encodeURIComponent(projectId)}`,
        input
      );
      return response.item;
    },
    async deleteProject(projectId: string) {
      await client.delete<{ ok: true }>(`/api/v1/parameters/admin/projects/${encodeURIComponent(projectId)}`);
    },
    async previewProjectDeletion(projectId: string) {
      const response = await client.get<ItemEnvelope<ProjectDeletionPreview>>(
        `/api/v1/parameters/admin/projects/${encodeURIComponent(projectId)}/deletion-preview`
      );
      return response.item;
    },
    async purgeProject(projectId: string, stateDigest: string) {
      const response = await client.post<ItemEnvelope<ProjectDeletionStatus>>(
        `/api/v1/parameters/admin/projects/${encodeURIComponent(projectId)}/purge`, { stateDigest });
      return response.item;
    },
    async getProjectDeletionStatus(projectId: string) {
      const response = await client.get<ItemEnvelope<ProjectDeletionStatus>>(
        `/api/v1/parameters/admin/projects/${encodeURIComponent(projectId)}/deletion-status`);
      return response.item;
    },
    async listProjectDeletions() {
      const response = await client.get<ItemsEnvelope<ProjectDeletionStatus>>("/api/v1/parameters/admin/project-deletions");
      return response.items;
    },
    async listModules() {
      const response = await client.get<ItemsEnvelope<ParameterModuleDto>>("/api/v1/parameter-modules");
      return response.items;
    },
    async createModule(input: CreateParameterModuleAdminInput) {
      const response = await client.post<ItemEnvelope<ParameterModuleDto>>("/api/v1/parameter-modules", input);
      return response.item;
    },
    async updateModule(moduleId: string, input: UpdateParameterModuleAdminInput) {
      const response = await client.patch<ItemEnvelope<ParameterModuleDto>>(
        `/api/v1/parameter-modules/${encodeURIComponent(moduleId)}`,
        input
      );
      return response.item;
    },
    async moveModule(moduleId: string, input: MoveParameterModuleAdminInput) {
      const response = await client.post<ItemEnvelope<ParameterModuleDto>>(
        `/api/v1/parameter-modules/${encodeURIComponent(moduleId)}/move`,
        input
      );
      return response.item;
    },
    async deleteModule(moduleId: string) {
      await client.delete<null>(`/api/v1/parameter-modules/${encodeURIComponent(moduleId)}`);
    },
    getCatalogDocument: () => catalogClient.getCatalog(),
    listCatalogSubjects: (query?: CatalogListQuery) => catalogClient.listSubjects(query),
    listCatalogDefinitions: (query?: CatalogListQuery) => catalogClient.listDefinitions(query),
    getCatalogDefinition: (definitionId: string) => catalogClient.getDefinition(definitionId),
    listCatalogRegistrations: (organizationId: string, query?: CatalogListQuery) =>
      catalogClient.listRegistrations(organizationId, query),
    listCatalogReviewItems: (organizationId: string, query?: CatalogListQuery) =>
      catalogClient.listReviewItems(organizationId, query),
    getCatalogLegacyIdentifier: (legacyType: string, legacyId: string) =>
      catalogClient.getLegacyIdentifier(legacyType, legacyId),
    invokeRetiredLegacyWrite: () => catalogClient.invokeRetiredLegacyRoute("parameterSpecs.create"),
  };
}

export type ParameterAdminClient = ReturnType<typeof createParameterAdminClient>;
