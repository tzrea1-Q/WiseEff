import { z } from "zod";
import { dtsSourceCapacity } from "../../../../src/domain/dts/sourceCapacity";
import { configSetPackageLimits } from "./configSetPackage";

const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const path = z.string().min(1).max(240);
const role = z.enum(["overlay", "include"]);
const source = z.object({ sourceName: path, content: z.string().max(configSetPackageLimits.maxFileBytes), role }).strict();
const paths = z.array(path).max(dtsSourceCapacity.maxFiles);
export const projectSourceDraftSaveSchema = z.object({
  baseDigest: digest,
  members: z.array(source.extend({ id: z.string().min(1).max(240).optional() })).max(dtsSourceCapacity.maxFiles),
  requiredPrivatePaths: paths
}).strict();
export const projectSourceDraftDiscardSchema = z.object({ baseDigest: digest }).strict();
export const projectSourceDraftResponseSchema = z.object({ item: z.object({
  digest, baseRevisionId: z.string().nullable(), hasChanges: z.boolean(), stale: z.literal(true).optional(),
  members: z.array(source.extend({ id: z.string() })), requiredPrivatePaths: paths
}).strict() }).strict();
export const projectSourceArchiveInputSchema = z.object({ archive: z.object({
  name: z.string().min(1).max(256), contentBase64: z.string().min(1).max(4 * Math.ceil(configSetPackageLimits.maxArchiveBytes / 3))
}).strict() }).strict();
export const projectSourceArchivePreviewSchema = z.object({
  members: z.array(source.extend({ role: role.optional() })), ignored: z.array(z.string()),
  platformVersionId: z.string().optional(), requiredPrivatePaths: paths.optional()
}).strict();
export type ProjectSourceDraft = z.infer<typeof projectSourceDraftResponseSchema>["item"];
export type ProjectSourceDraftSave = z.infer<typeof projectSourceDraftSaveSchema>;
export type ProjectSourceArchivePreview = z.infer<typeof projectSourceArchivePreviewSchema>;
