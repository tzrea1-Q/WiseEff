import type { z } from "zod";
import {
  projectRevisionAdoptionApplyRequestSchema,
  projectRevisionAdoptionApplyResponseSchema,
  projectRevisionAdoptionPreviewResponseSchema
} from "@wiseeff/dto-schemas";
import { createDefaultApiClient } from "./defaultApiClient";

export type ProjectRevisionPreview = z.infer<typeof projectRevisionAdoptionPreviewResponseSchema>;
export type ProjectRevisionCandidate = ProjectRevisionPreview["items"][number];
export type ProjectRevisionApply = z.infer<typeof projectRevisionAdoptionApplyRequestSchema>;

export function createProjectRevisionAdoptionClient(client = createDefaultApiClient()) {
  const path = (projectId: string) => `/api/v2/projects/${encodeURIComponent(projectId)}/definition-revision-adoptions`;
  return {
    async preview(projectId: string, search: string, after: string | null, signal?: AbortSignal) {
      const query = new URLSearchParams({ limit: "50" });
      if (search) query.set("search", search);
      if (after) query.set("after", after);
      return projectRevisionAdoptionPreviewResponseSchema.parse(
        await client.get(`${path(projectId)}/preview?${query}`, { signal })
      );
    },
    async apply(projectId: string, body: ProjectRevisionApply) {
      return projectRevisionAdoptionApplyResponseSchema.parse(
        await client.post(`${path(projectId)}/apply`, projectRevisionAdoptionApplyRequestSchema.parse(body))
      ).item;
    }
  };
}
