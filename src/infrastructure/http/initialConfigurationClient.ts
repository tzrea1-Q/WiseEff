import type { z } from "zod";
import {
  initialConfigurationPinsResponseSchema, initialConfigurationSourceResponseSchema,
  replaceInitialConfigurationPinsSchema, saveInitialConfigurationSourceSchema
} from "@wiseeff/dto-schemas";
import { createDefaultApiClient } from "./defaultApiClient";

export type InitialSharedPin = z.infer<typeof initialConfigurationPinsResponseSchema>["item"]["pins"][number];

export function createInitialConfigurationClient(client = createDefaultApiClient()) {
  function path(projectId: string, configSetId: string) {
    return `/api/v1/projects/${encodeURIComponent(projectId)}/config-sets/${encodeURIComponent(configSetId)}/initial-configuration`;
  }
  return {
    async getPins(projectId: string, configSetId: string) {
      return initialConfigurationPinsResponseSchema.parse(await client.get(`${path(projectId, configSetId)}/shared-pins`)).item;
    },
    async replacePins(projectId: string, configSetId: string, body: z.infer<typeof replaceInitialConfigurationPinsSchema>) {
      const response = await client.put(`${path(projectId, configSetId)}/shared-pins`, replaceInitialConfigurationPinsSchema.parse(body));
      return initialConfigurationPinsResponseSchema.parse(response).item;
    },
    async saveSource(projectId: string, configSetId: string, body: z.infer<typeof saveInitialConfigurationSourceSchema>) {
      const response = await client.post(`${path(projectId, configSetId)}/source`, saveInitialConfigurationSourceSchema.parse(body));
      return initialConfigurationSourceResponseSchema.parse(response).item;
    }
  };
}
