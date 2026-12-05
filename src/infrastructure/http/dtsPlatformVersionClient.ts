import {
  dtsPlatformCheckResponseSchema, dtsPlatformDraftInputSchema, dtsPlatformDraftLookupSchema, dtsPlatformDraftResultSchema, dtsPlatformListSchema,
  dtsPlatformVersionInputSchema, dtsPlatformVersionListSchema, dtsPlatformVersionResponseSchema,
  type DtsPlatformDraftInput, type DtsPlatformDraftRef, type DtsPlatformVersionInput,
} from "@wiseeff/dto-schemas";
import { createDefaultApiClient } from "./defaultApiClient";

export function createDtsPlatformVersionClient(api = createDefaultApiClient()) {
  const path = "/api/v2/dts-platform-versions";
  const platforms = "/api/v2/dts-platforms";
  const draftPath = `${platforms}/draft`;
  const page = (offset: number, limit: number) => ({ offset: String(offset), limit: String(limit) });
  return {
    async list(offset = 0, limit = 20) {
      return dtsPlatformVersionListSchema.parse(await api.get(`${path}?${new URLSearchParams(page(offset, limit))}`));
    },
    async get(versionId: string) {
      return dtsPlatformVersionResponseSchema.parse(await api.get(`${path}/${encodeURIComponent(versionId)}`)).item;
    },
    async publish(input: DtsPlatformVersionInput) {
      return dtsPlatformVersionResponseSchema.parse(await api.post(path, dtsPlatformVersionInputSchema.parse(input))).item;
    },
    async check(input: DtsPlatformVersionInput) {
      return dtsPlatformCheckResponseSchema.parse(await api.post(`${platforms}/preview`, dtsPlatformVersionInputSchema.parse(input))).item;
    },
    async listPlatforms(q = "", offset = 0, limit = 20) {
      return dtsPlatformListSchema.parse(await api.get(`${platforms}?${new URLSearchParams({ q, ...page(offset, limit) })}`));
    },
    async history(name: string, offset = 0, limit = 20) {
      return dtsPlatformVersionListSchema.parse(await api.get(`${path}?${new URLSearchParams({ name, ...page(offset, limit) })}`));
    },
    async draft(name: string) {
      return dtsPlatformDraftLookupSchema.parse(await api.get(`${draftPath}?${new URLSearchParams({ name })}`)).item;
    },
    async saveDraft(input: DtsPlatformDraftInput) {
      return dtsPlatformDraftResultSchema.parse(await api.put(draftPath, dtsPlatformDraftInputSchema.parse(input))).item;
    },
    async publishDraft({ id, revision }: DtsPlatformDraftRef) {
      return dtsPlatformVersionResponseSchema.parse(await api.post(`${draftPath}/publications`, { id, revision })).item;
    },
    async discardDraft({ id, revision }: DtsPlatformDraftRef) {
      await api.delete(draftPath, { id, revision });
    },
  };
}
