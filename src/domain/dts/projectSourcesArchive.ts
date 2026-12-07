import { z } from "zod";
import { dtsSourceCapacity } from "./sourceCapacity";
import { isProjectSourcePath } from "./projectSourcePath";

export const projectSourcesManifestName = "wiseeff-project-sources.json";
const path = z.string().refine(isProjectSourcePath);
export const projectSourcesManifestSchema = z.object({
  schemaVersion:z.literal("wiseeff-project-sources/v1"),
  members:z.array(z.object({sourceName:path,role:z.enum(["overlay","include"])}).strict()).max(dtsSourceCapacity.maxFiles),
  requiredPrivatePaths:z.array(path).max(dtsSourceCapacity.maxFiles),
  platformVersionId:z.string().uuid().optional(),
}).strict();
