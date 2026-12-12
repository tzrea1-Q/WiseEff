import { z } from "zod";
import { memberAdditionApplyBodySchema, memberAdditionApplyResponseSchema, memberAdditionBodySchema, memberAdditionPreviewResponseSchema } from "@wiseeff/dto-schemas";
import { createDefaultApiClient } from "./defaultApiClient";
import type { ApiClient } from "./apiClient";

export type DtsProgress = {
  stage: string;
  elapsedMs: number;
  stageElapsedMs: number;
  completed?: number;
  total?: number;
};

const path = (projectId: string, configSetId: string) => `/api/v1/projects/${encodeURIComponent(projectId)}/config-sets/${encodeURIComponent(configSetId)}/member-addition`;

export async function readDtsProgress(client: ApiClient, projectId: string, configSetId: string, id: string, signal: AbortSignal) {
  const response = await client.get<{ item: DtsProgress | null }>(
    `${path(projectId, configSetId)}/progress?progressId=${encodeURIComponent(id)}`, { signal }
  );
  return response.item;
}

export type MemberAdditionBody = z.infer<typeof memberAdditionBodySchema>;
export type MemberAdditionPreview = z.infer<typeof memberAdditionPreviewResponseSchema>["item"];
export function createCanonicalMemberAdditionClient(client = createDefaultApiClient()) {
  return {
    async upload(projectId: string, file: File) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
      const result = await client.post<{ item: { id: string; format: "dts" | "json"; fileName: string } }>(`/api/v1/projects/${encodeURIComponent(projectId)}/parameter-file-candidates`,
        { fileName: file.name, contentBase64: btoa(binary) });
      return result.item;
    },
    async preview(projectId: string, configSetId: string, body: MemberAdditionBody, progressId?: string) {
      return memberAdditionPreviewResponseSchema.parse(await client.post(`${path(projectId, configSetId)}/preview`, memberAdditionBodySchema.parse(body),
        progressId ? { headers: { "X-Request-Id": progressId } } : undefined)).item;
    },
    async apply(projectId: string, configSetId: string, body: z.infer<typeof memberAdditionApplyBodySchema>, progressId?: string) {
      return memberAdditionApplyResponseSchema.parse(await client.post(`${path(projectId, configSetId)}/apply`, memberAdditionApplyBodySchema.parse(body),
        progressId ? { headers: { "X-Request-Id": progressId } } : undefined)).item;
    }
  };
}
