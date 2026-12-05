import {
  projectSourceArchiveInputSchema, projectSourceArchivePreviewSchema,
  projectSourceDraftResponseSchema, projectSourceDraftSaveSchema, revisionIncludeSourcesSchema,
} from "@wiseeff/dto-schemas";
import type { z } from "zod";
import { createDefaultApiClient } from "./defaultApiClient";

export type ProjectSourceDraft = z.infer<typeof projectSourceDraftResponseSchema>["item"];
export type ProjectSourceDraftSave = z.infer<typeof projectSourceDraftSaveSchema>;

export function createProjectSourceDraftClient(api = createDefaultApiClient()) {
  const path = (projectId: string, configSetId: string) =>
    `/api/v1/projects/${encodeURIComponent(projectId)}/config-sets/${encodeURIComponent(configSetId)}/project-sources`;
  return {
    async get(projectId: string, configSetId: string) {
      return projectSourceDraftResponseSchema.parse(await api.get(path(projectId, configSetId))).item;
    },
    async save(projectId: string, configSetId: string, input: ProjectSourceDraftSave) {
      const response = await api.put(path(projectId, configSetId), projectSourceDraftSaveSchema.parse(input));
      return projectSourceDraftResponseSchema.parse(response).item;
    },
    async discard(projectId: string, configSetId: string, baseDigest: string) {
      await api.delete(path(projectId, configSetId), {baseDigest});
    },
    async inspectArchive(projectId: string, configSetId: string, archive: {name: string; contentBase64: string}) {
      const input = projectSourceArchiveInputSchema.parse({archive});
      return projectSourceArchivePreviewSchema.parse(await api.post(`${path(projectId, configSetId)}/archive-preview`, input));
    },
    async readRevisionIncludes(projectId: string, configSetId: string, revisionId: string) {
      const collection = `/api/v2/projects/${encodeURIComponent(projectId)}/config-sets/${encodeURIComponent(configSetId)}/revisions`;
      const response = await api.get(`${collection}/${encodeURIComponent(revisionId)}/include-resolutions`);
      return revisionIncludeSourcesSchema.parse(response).item.includeResolutions;
    },
  };
}
