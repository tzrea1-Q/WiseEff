import { z } from "zod";
import { dtsBuildInputsSchema } from "./dtsPreprocessing";
import { itemEnvelopeSchema } from "./envelopes";
import { sharedDtsiDependencySchema } from "./sharedDtsi";

const name = z.string().trim().min(1).max(160).regex(/^[^\u0000-\u001f\u007f]+$/u);
const configSource = z.string().min(1).max(2_097_152).refine(source => Boolean(source.trim()) && !/[\u0000\uD800-\uDFFF]/u.test(source)
  && new TextEncoder().encode(source).length <= 2_097_152, "config.dts 需要非空源码，且不能超过 2 MiB。");
const pins = z.array(sharedDtsiDependencySchema).max(32).refine(items => new Set(items.map(item => item.resourceId)).size === items.length,
  "同一共享资源只能固定一个版本。");

export const dtsPlatformVersionInputSchema = z.object({name, configSource, pins, buildInputs:dtsBuildInputsSchema.optional()}).strict();
export const dtsPlatformVersionSummarySchema = z.object({id:z.string().uuid(), name, version:z.number().int().positive(), pins,
  buildInputs:dtsBuildInputsSchema, createdAt:z.string()}).strict();
export const dtsPlatformVersionSchema = dtsPlatformVersionSummarySchema.extend({configSource});
export const dtsPlatformVersionResponseSchema = itemEnvelopeSchema(dtsPlatformVersionSchema);
export const dtsPlatformVersionListSchema = z.object({items:z.array(dtsPlatformVersionSummarySchema),total:z.number().int().nonnegative()}).strict();
export type DtsPlatformVersionInput = z.infer<typeof dtsPlatformVersionInputSchema>;
export type DtsPlatformVersionSummary = z.infer<typeof dtsPlatformVersionSummarySchema>;
export type DtsPlatformVersion = z.infer<typeof dtsPlatformVersionSchema>;

export const dtsPlatformRoutes = [
  {id:"dtsPlatform.list",method:"GET",path:"/api/v2/dts-platform-versions",module:"parameter-files",stability:"commercial-readiness"},
  {id:"dtsPlatform.create",method:"POST",path:"/api/v2/dts-platform-versions",module:"parameter-files",stability:"commercial-readiness"},
  {id:"dtsPlatform.get",method:"GET",path:"/api/v2/dts-platform-versions/:versionId",module:"parameter-files",stability:"commercial-readiness"},
] as const;
export const dtsPlatformSchemas = {
  DtsPlatformVersionInput:dtsPlatformVersionInputSchema, DtsPlatformVersionResponse:dtsPlatformVersionResponseSchema,
  DtsPlatformVersionList:dtsPlatformVersionListSchema,
};
const tags = ["parameter-files" as const];
export const dtsPlatformRegistry = {
  "dtsPlatform.list":{summary:"List immutable organization DTS platform versions",tags,responseBody:"DtsPlatformVersionList",
    requestParameters:[{name:"offset",in:"query" as const,schema:{type:"integer" as const,minimum:0,maximum:100000,default:0}},
      {name:"limit",in:"query" as const,schema:{type:"integer" as const,minimum:1,maximum:100,default:20}}]},
  "dtsPlatform.create":{summary:"Create an immutable DTS platform version",tags,requestBody:"DtsPlatformVersionInput",responseBody:"DtsPlatformVersionResponse",successStatus:201 as const},
  "dtsPlatform.get":{summary:"Read an immutable platform configuration and ordered shared pins",tags,responseBody:"DtsPlatformVersionResponse"},
};
