import type { ParameterInitializationRepository } from "@/application/ports/ParameterInitializationRepository";
import type {
  SemanticInitializationSnapshotItem
} from "@/domain/parameters/initializationTypes";
import { createApiClient } from "./apiClient";
import { createDefaultApiClient } from "./defaultApiClient";

type ApiClient = ReturnType<typeof createApiClient>;
type ItemsEnvelope<T> = { items: T[] };

function projectPath(projectId: string, suffix = "") {
  return `/api/v1/parameters/projects/${encodeURIComponent(projectId)}/initialization${suffix}`;
}

export function createHttpParameterInitializationRepository(
  apiClient: ApiClient = createDefaultApiClient()
): ParameterInitializationRepository {
  return {
    async previewCompleteCopy(input) {
      const { projectId, ...body } = input;
      return apiClient.post(projectPath(projectId, "/copy-preview"), body);
    },
    async previewSnapshot(input) {
      const { projectId, ...body } = input;
      const response = await apiClient.post<ItemsEnvelope<SemanticInitializationSnapshotItem>>(
        projectPath(projectId, "/preview"),
        body
      );
      return response.items;
    }
  };
}

export type ParameterInitializationClient = ReturnType<typeof createHttpParameterInitializationRepository>;
