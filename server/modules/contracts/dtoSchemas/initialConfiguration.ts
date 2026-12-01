import { z } from "zod";
import { sharedDtsiDependencySchema, sharedDtsiImportLimits } from "./sharedDtsi";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const pins = z.array(sharedDtsiDependencySchema).max(32);
const reason = z.string().trim().min(1).max(2000);

export const initialConfigurationPinsResponseSchema = z.object({
  item: z.object({ pins, digest })
});

export const replaceInitialConfigurationPinsSchema = z.object({
  expectedDigest: digest,
  pins,
  reason
}).strict();

export const saveInitialConfigurationSourceSchema = z.object({
  fileId: z.string().min(1),
  expectedVersionId: z.string().min(1),
  sourceText: z.string().max(sharedDtsiImportLimits.maxFileBytes),
  reason,
  clientMutationId: z.string().trim().min(1).max(160)
}).strict();

export const initialConfigurationSourceResponseSchema = z.object({
  item: z.object({ fileId: z.string(), fileVersionId: z.string() })
});
