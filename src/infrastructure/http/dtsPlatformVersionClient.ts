import {
  dtsPlatformVersionInputSchema, dtsPlatformVersionListSchema, dtsPlatformVersionResponseSchema,
  type DtsPlatformVersionInput,
} from "@wiseeff/dto-schemas";
import { createDefaultApiClient } from "./defaultApiClient";

export function createDtsPlatformVersionClient(api = createDefaultApiClient()) {
  const path = "/api/v2/dts-platform-versions";
  return {
    async list(offset = 0, limit = 20) {
      return dtsPlatformVersionListSchema.parse(await api.get(`${path}?${new URLSearchParams({offset:String(offset),limit:String(limit)})}`));
    },
    async get(versionId: string) {
      return dtsPlatformVersionResponseSchema.parse(await api.get(`${path}/${encodeURIComponent(versionId)}`)).item;
    },
    async publish(input: DtsPlatformVersionInput) {
      return dtsPlatformVersionResponseSchema.parse(await api.post(path, dtsPlatformVersionInputSchema.parse(input))).item;
    },
  };
}
