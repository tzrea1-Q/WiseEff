import { z } from "zod";
import { dtsBuildInputsSchema } from "./dtsPreprocessing";
import { itemEnvelopeSchema } from "./envelopes";
import { sharedDtsiDependencySchema } from "./sharedDtsi";

const name = z.string().trim().min(1).max(160).regex(/^[^\u0000-\u001f\u007f]+$/u);
const configSource = z.string().min(1).max(2_097_152).refine(source => Boolean(source.trim()) && !/[\u0000\uD800-\uDFFF]/u.test(source)
  && new TextEncoder().encode(source).length <= 2_097_152, "config.dts 需要非空源码，且不能超过 2 MiB。");
const pins = z.array(sharedDtsiDependencySchema).max(32).refine(items => new Set(items.map(item => item.resourceId)).size === items.length,
  "同一共享资源只能固定一个版本。");
export const projectDtsInputPath = z.string().min(1).max(240).refine(value =>
  value === value.normalize("NFC") && value === value.trim() && /\.(?:dtsi|h|hpp)$/u.test(value)
  && !/[:\\\u0000-\u001f\u007f]/u.test(value) && value.split("/").length <= 16
  && value.split("/").every(part => part !== "" && part !== "." && part !== ".."), "请填写项目内完整的 DTSI 或头文件相对路径。");
export const projectDtsInputPaths = z.array(projectDtsInputPath).max(4096)
  .refine(paths => new Set(paths).size === paths.length, "项目提供的相对路径重复。");
const projectProvidedPaths = projectDtsInputPaths.optional();
const platformCheck = z.object({
  complete: z.boolean(),
  sources: z.array(z.object({sourceName: z.string(), line: z.number().int().positive(), requestedPath: z.string(),
    provider: z.object({resourceId: z.string(), versionId: z.string(), memberId: z.string(), name: z.string(), version: z.number(), sourceName: z.string()}).optional(),
    byProject: z.boolean()})),
  diagnostics: z.array(z.object({sourceName:z.string(), line:z.number().int().positive().optional(), message:z.string()})),
}).strict();
export type DtsPlatformCheck = z.infer<typeof platformCheck>;
const uuid = z.string().uuid();
const revision = z.number().int().positive();
const total = z.number().int().nonnegative();
const pagination = z.object({
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export const dtsPlatformListQuerySchema = pagination.extend({ q: z.string().trim().max(160).default("") });
export const dtsPlatformVersionsQuerySchema = pagination.extend({ name: name.optional() });
export const dtsPlatformByNameSchema = z.object({ name });

export const dtsPlatformVersionInputSchema = z.object({name, configSource, pins, projectProvidedPaths, buildInputs:dtsBuildInputsSchema.optional()}).strict();
export const dtsPlatformVersionSummarySchema = z.object({id:z.string().uuid(), name, version:z.number().int().positive(), pins,
  projectProvidedPaths, buildInputs:dtsBuildInputsSchema, createdAt:z.string()}).strict();
export const dtsPlatformVersionSchema = dtsPlatformVersionSummarySchema.extend({configSource});
export const dtsPlatformVersionResponseSchema = itemEnvelopeSchema(dtsPlatformVersionSchema);
export const dtsPlatformVersionListSchema = z.object({items:z.array(dtsPlatformVersionSummarySchema),total:z.number().int().nonnegative()}).strict();
export type DtsPlatformVersionInput = z.infer<typeof dtsPlatformVersionInputSchema>;
export type DtsPlatformVersionSummary = z.infer<typeof dtsPlatformVersionSummarySchema>;
export type DtsPlatformVersion = z.infer<typeof dtsPlatformVersionSchema>;

export const dtsPlatformDraftRefSchema = z.object({ id: uuid, revision }).strict();
export const dtsPlatformDraftInputSchema = dtsPlatformVersionInputSchema.extend({
  expectedDraft: dtsPlatformDraftRefSchema.nullable(),
  expectedBaseVersionId: uuid.nullable(),
});
export const dtsPlatformDraftSchema = dtsPlatformDraftRefSchema.extend({
  name, configSource, pins, projectProvidedPaths, buildInputs: dtsBuildInputsSchema, baseVersionId: uuid.nullable(), updatedAt: z.string(),
});
export const dtsPlatformDraftResultSchema = itemEnvelopeSchema(dtsPlatformDraftSchema);
export const dtsPlatformDraftLookupSchema = itemEnvelopeSchema(dtsPlatformDraftSchema.nullable());
export const dtsPlatformCheckResponseSchema = itemEnvelopeSchema(platformCheck);
export const dtsPlatformSummarySchema = z.object({
  name, currentVersion: dtsPlatformVersionSummarySchema.nullable(), draftRevision: revision.nullable(), updatedAt: z.string(),
}).strict();
export const dtsPlatformListSchema = z.object({ items: z.array(dtsPlatformSummarySchema), total }).strict();
export type DtsPlatformDraft = z.infer<typeof dtsPlatformDraftSchema>;
export type DtsPlatformDraftInput = z.infer<typeof dtsPlatformDraftInputSchema>;
export type DtsPlatformDraftRef = z.infer<typeof dtsPlatformDraftRefSchema>;
export type DtsPlatformSummary = z.infer<typeof dtsPlatformSummarySchema>;

export const dtsPlatformRoutes = [
  {id:"dtsPlatform.list",method:"GET",path:"/api/v2/dts-platform-versions",module:"parameter-files",stability:"commercial-readiness"},
  {id:"dtsPlatform.create",method:"POST",path:"/api/v2/dts-platform-versions",module:"parameter-files",stability:"commercial-readiness"},
  {id:"dtsPlatform.get",method:"GET",path:"/api/v2/dts-platform-versions/:versionId",module:"parameter-files",stability:"commercial-readiness"},
  {id:"dtsPlatform.listPlatforms",method:"GET",path:"/api/v2/dts-platforms",module:"parameter-files",stability:"commercial-readiness"},
  {id:"dtsPlatform.getDraft",method:"GET",path:"/api/v2/dts-platforms/draft",module:"parameter-files",stability:"commercial-readiness"},
  {id:"dtsPlatform.check",method:"POST",path:"/api/v2/dts-platforms/preview",module:"parameter-files",stability:"commercial-readiness"},
  {id:"dtsPlatform.saveDraft",method:"PUT",path:"/api/v2/dts-platforms/draft",module:"parameter-files",stability:"commercial-readiness"},
  {id:"dtsPlatform.discardDraft",method:"DELETE",path:"/api/v2/dts-platforms/draft",module:"parameter-files",stability:"commercial-readiness"},
  {id:"dtsPlatform.publishDraft",method:"POST",path:"/api/v2/dts-platforms/draft/publications",module:"parameter-files",stability:"commercial-readiness"},
] as const;
export const dtsPlatformSchemas = {
  DtsPlatformVersionInput:dtsPlatformVersionInputSchema, DtsPlatformVersionResponse:dtsPlatformVersionResponseSchema,
  DtsPlatformVersionList:dtsPlatformVersionListSchema,
  DtsPlatformDraftInput: dtsPlatformDraftInputSchema, DtsPlatformDraftRef: dtsPlatformDraftRefSchema,
  DtsPlatformDraftResult: dtsPlatformDraftResultSchema, DtsPlatformDraftLookup: dtsPlatformDraftLookupSchema,
  DtsPlatformList: dtsPlatformListSchema,
  DtsPlatformCheckResponse: dtsPlatformCheckResponseSchema,
};
const tags = ["parameter-files" as const];
const pageParameters = [
  {name:"offset",in:"query",schema:{type:"integer",minimum:0,maximum:100000,default:0}},
  {name:"limit",in:"query",schema:{type:"integer",minimum:1,maximum:100,default:20}},
] as const;
const nameParameter = {name:"name",in:"query",description:"Exact platform name",schema:{type:"string"}} as const;
const writeErrors = {"409":"ErrorResponse"};
export const dtsPlatformRegistry = {
  "dtsPlatform.list":{summary:"List immutable organization DTS platform versions",tags,responseBody:"DtsPlatformVersionList",
    requestParameters:[nameParameter, ...pageParameters]},
  "dtsPlatform.create":{summary:"Create an immutable DTS platform version",tags,requestBody:"DtsPlatformVersionInput",responseBody:"DtsPlatformVersionResponse",successStatus:201 as const},
  "dtsPlatform.get":{summary:"Read an immutable platform configuration and ordered shared pins",tags,responseBody:"DtsPlatformVersionResponse"},
  "dtsPlatform.listPlatforms": {summary:"List platforms with their latest version and organization draft",tags,responseBody:"DtsPlatformList",
    requestParameters:[{name:"q",in:"query" as const,description:"Case-insensitive substring of the platform name",schema:{type:"string" as const}}, ...pageParameters]},
  "dtsPlatform.getDraft": {summary:"Read the organization's current platform draft, if present",tags,responseBody:"DtsPlatformDraftLookup",
    requestParameters:[{...nameParameter,required:true}]},
  "dtsPlatform.check": {summary:"Check active platform includes against the exact ordered package versions",tags,
    requestBody:"DtsPlatformVersionInput",responseBody:"DtsPlatformCheckResponse"},
  "dtsPlatform.saveDraft": {summary:"Save a platform draft against its expected draft and published version",tags,
    requestBody:"DtsPlatformDraftInput",responseBody:"DtsPlatformDraftResult",additionalResponses:writeErrors},
  "dtsPlatform.discardDraft": {summary:"Discard a specific platform draft revision",tags,
    requestBody:"DtsPlatformDraftRef",responseBody:"OkResponse",additionalResponses:writeErrors},
  "dtsPlatform.publishDraft": {summary:"Publish a specific platform draft revision",tags,requestBody:"DtsPlatformDraftRef",
    responseBody:"DtsPlatformVersionResponse",successStatus:201 as const,additionalSuccessResponses:{"200":"DtsPlatformVersionResponse"},additionalResponses:writeErrors},
};
