import { z } from "zod";
import type { ContractSchemaRef } from "../schemaRegistry";
import { itemEnvelopeSchema } from "./envelopes";

const id = z.string().min(1).max(512);
const pin = z.object({
  bindingId: id, definitionId: id, fromRevisionId: id, toRevisionId: id, currentValueId: id, sourcePinId: id,
}).strict();
export const projectRevisionAdoptionApplyRequestSchema = z.object({
  catalogReleaseId: id, targets: z.array(pin).min(1).max(100),
}).strict();
export const projectRevisionAdoptionPreviewResponseSchema = z.object({
  items: z.array(pin.extend({
    sourcePinId: id.nullable(), subjectName: z.string(), propertyKey: z.string(),
    fromRevisionNumber: z.number().int(), toRevisionNumber: z.number().int(),
    currentValue: z.string().nullable(), nodePath: z.string().nullable(),
    unitBefore: z.string().nullable(), unitAfter: z.string().nullable(), blockReason: z.string().nullable(),
    changedFields: z.array(z.string()),
    changes: z.array(z.object({ field: z.string(), before: z.string().nullable(), after: z.string().nullable() }).strict()),
  }).strict()), nextCursor: id.nullable(), catalogReleaseId: id.nullable(),
}).strict();
export const projectRevisionAdoptionApplyResponseSchema = itemEnvelopeSchema(z.object({
  adopted: z.number().int().nonnegative(), replayed: z.boolean(),
}).strict());

export const projectRevisionAdoptionDtoSchemaCatalog = {
  ProjectRevisionAdoptionApplyRequest: projectRevisionAdoptionApplyRequestSchema,
  ProjectRevisionAdoptionPreviewResponse: projectRevisionAdoptionPreviewResponseSchema,
  ProjectRevisionAdoptionApplyResponse: projectRevisionAdoptionApplyResponseSchema,
};
const path = "/api/v2/projects/:projectId/definition-revision-adoptions";
export const projectRevisionAdoptionRoutes = [
  { id: "catalog.previewProjectRevisionAdoption", method: "GET", path: `${path}/preview`, module: "catalog", stability: "commercial-readiness" },
  { id: "catalog.applyProjectRevisionAdoption", method: "POST", path: `${path}/apply`, module: "catalog", stability: "commercial-readiness" },
] as const;
const errors = { "400": "ErrorResponse", "401": "ErrorResponse", "403": "ErrorResponse", "404": "ErrorResponse", "409": "ErrorResponse" };
const organizationParameter = { name: "organizationId", in: "query", description: "Authorized operating organization" } as const;
export const projectRevisionAdoptionSchemaRegistry = {
  "catalog.previewProjectRevisionAdoption": {
    summary: "Preview project DTS definition revisions requiring administrator review", tags: ["catalog"],
    responseBody: "ProjectRevisionAdoptionPreviewResponse", additionalResponses: errors,
    requestParameters: [organizationParameter, { name: "search", in: "query" }, { name: "after", in: "query" },
      { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 50 } }],
  },
  "catalog.applyProjectRevisionAdoption": {
    summary: "Adopt an exact reviewed selection of compatible project definition revisions", tags: ["catalog"],
    requestBody: "ProjectRevisionAdoptionApplyRequest", responseBody: "ProjectRevisionAdoptionApplyResponse",
    additionalResponses: errors, requestParameters: [organizationParameter],
  },
} satisfies Record<string, ContractSchemaRef>;
