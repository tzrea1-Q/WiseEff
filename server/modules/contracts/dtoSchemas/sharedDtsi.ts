import { z } from "zod";
import { dtsByteSizeProblem, dtsFileCountProblem, sharedDtsiImportLimits } from "../../../../src/domain/dts/sourceCapacity";
export { sharedDtsiImportLimits };
import { itemEnvelopeSchema, okEnvelopeSchema } from "./envelopes";
import { dtsBuildInputsSchema, dtsDefinesSchema, dtsPreprocessingReceiptSchema } from "./dtsPreprocessing";

const id = z.string().uuid();
const changeDescription = z.string().trim().max(1000).regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/u);
const sourceName = z.string().min(1).max(240).refine(value =>
  /\.(dts|dtsi|h|hpp)$/u.test(value) && value === value.trim() && !/[:\\\u0000-\u001f\u007f]/u.test(value)
  && !value.startsWith("/") && value.split("/").length <= sharedDtsiImportLimits.maxDepth && value.split("/").every(part => part !== "" && part !== "." && part !== ".."),
"请输入最多 16 层的资源内 .dts、.dtsi、.h 或 .hpp 相对路径。");
const content = z.string({errorMap:(issue, context) => ({message:issue.code === "too_big"
  ? dtsByteSizeProblem("单个源码文件", new TextEncoder().encode(context.data).length, sharedDtsiImportLimits.maxFileBytes)
  : context.defaultError})}).max(sharedDtsiImportLimits.maxFileBytes).superRefine((value, context) => {
  if (value.length > sharedDtsiImportLimits.maxFileBytes) return;
  const bytes = new TextEncoder().encode(value).length;
  if (bytes > sharedDtsiImportLimits.maxFileBytes) context.addIssue({ code: "custom", message: dtsByteSizeProblem("单个源码文件", bytes, sharedDtsiImportLimits.maxFileBytes) });
  if (value.includes("\0")) context.addIssue({ code: "custom", message: "源码不能包含空字符。" });
});
const inputMember = z.object({ id: id.optional(), sourceName, content }).strict();
const inputMembers = z.array(inputMember, { errorMap: (issue, context) => ({
  message: issue.code === "too_big" ? dtsFileCountProblem("共享 DTSI 包的源码", context.data.length, sharedDtsiImportLimits.maxFiles) : context.defaultError,
}) }).min(1, "请选择至少一个源码文件。").max(sharedDtsiImportLimits.maxFiles);
export const sharedDtsiImportPreviewSchema = z.object({ members:inputMembers, ignored:z.array(z.string()).max(sharedDtsiImportLimits.maxScannedFiles) }).strict();
export const sharedDtsiDependencySchema = z.object({resourceId:id,versionId:id,mountPath:z.string().max(160).refine(value=>value==="" ||
  value===value.normalize("NFC") && !/[:\\\u0000-\u001f\u007f]/u.test(value) && value.split("/").length<=16 && value.split("/").every(part=>part!=="" && part!=="." && part!==".."),"挂载路径必须是资源内相对目录。")}).strict();
export const sharedDtsiClosureSchema = sharedDtsiDependencySchema.extend({name:z.string(),version:z.number().int().positive(),digest:z.string()});
export const sharedDtsiPlatformIncludeSchema = z.object({
  memberId: id, sourceName,
  target: z.string().min(1).max(240),
  directive: z.enum(["/include/", "#include"]), quoted: z.boolean(),
  line: z.number().int().positive(), column: z.number().int().positive(), offset: z.number().int().nonnegative(),
}).strict();
export type SharedDtsiPlatformInclude = z.infer<typeof sharedDtsiPlatformIncludeSchema>;
export const sharedDtsiPlatformIncludeKey = (include: SharedDtsiPlatformInclude) => JSON.stringify([
  include.memberId, include.sourceName, include.directive, include.quoted, include.target, include.offset, include.line, include.column,
]);
const platformIncludes = z.array(sharedDtsiPlatformIncludeSchema).max(4096).optional();
const partialSemantics = z.object({ skippedEntries: z.array(z.string()).min(1) }).strict();
export const sharedDtsiDraftInputSchema = z.object({
  name: z.string().trim().min(1, "请输入资源名称。").max(160).regex(/^[^\u0000-\u001f\u007f]+$/u, "资源名称不能包含控制字符。"), sourceName: sourceName.default("common.dtsi"),
  content: content.default(""),
  members: inputMembers.optional(),
  buildInputs: dtsBuildInputsSchema.optional(),
  archive: z.object({name:z.string().max(240).regex(/\.zip$/u),contentBase64:z.string()
    .max(Math.ceil(sharedDtsiImportLimits.maxArchiveBytes / 3) * 4, "共享 DTSI 包的 ZIP 超过 8 MiB 上限。")
    .regex(/^[A-Za-z0-9+/]*={0,2}$/u).refine(value => value.length % 4 === 0, "ZIP 的 Base64 长度无效。")}).strict().optional(),
  changeDescription: changeDescription.default(""),
  dependencies:z.array(sharedDtsiDependencySchema).max(32).optional(),
  platformIncludes,
}).strict();
export const sharedDtsiDraftUpdateSchema = sharedDtsiDraftInputSchema.extend({ expectedRevision: z.number().int().positive() }).strict();
export const sharedDtsiArchiveInputSchema = sharedDtsiDraftInputSchema.pick({archive:true}).required();
export const sharedDtsiDraftDiscardSchema = z.object({
  expectedRevision: z.number().int().positive(),
  expectedDraftId: id.optional(),
  unpublishedOnly: z.literal(true).optional(),
}).strict();
export const sharedDtsiProjectImportSchema = z.object({ name: z.string().trim().min(1).max(160),
  configRevisionId: z.string().min(1).max(200), fileId: z.string().min(1).max(200), fileVersionId: z.string().min(1).max(200) }).strict();
const sourceEvidence = z.object({ digest: z.string().regex(/^sha256:[a-f0-9]{64}$/u) }).strict();
export const sharedDtsiDraftSchema = z.object({
  id, resourceId: id, name: z.string(), revision: z.number().int().positive(), updatedAt: z.string(), changeDescription: changeDescription.default(""),
  buildInputs: dtsBuildInputsSchema.optional(),
  members: z.array(z.object({ id, sourceName: z.string(), content: z.string() }).strict()).min(1),
  dependencies:z.array(sharedDtsiDependencySchema).max(32).optional(),
  platformIncludes,
  sourceEvidence: sourceEvidence.nullable().optional()
}).strict();
export const sharedDtsiVersionSummarySchema = z.object({
  id, resourceId: id, version: z.number().int().positive(), name: z.string(), changeDescription,
  digest: z.string(), createdAt: z.string(), createdByUserId: z.string(), createdByName: z.string().optional()
}).strict();
export const sharedDtsiManifestSchema = z.object({
  schemaVersion: z.literal("shared-dtsi/v1"),
  members: z.array(z.object({ id, sourceName: z.string(), checksum: z.string(), sizeBytes: z.number().int().nonnegative(), role: z.enum(["include", "header"]) }).strict()).min(1),
  externalReferences: z.array(z.string()),
  /** Binary paths declared by active /incbin/ values, retained as build dependencies. */
  externalBinaryReferences: z.array(z.string()).optional(),
  /** Source-declared selectors, compiled from active syntax; never formal Catalog identities. */
  compatibleSelectors:z.array(z.string()).optional(),
  dependencies:z.array(sharedDtsiDependencySchema).max(32).optional(),
  dependencyClosure:z.array(sharedDtsiClosureSchema).max(64).optional(),
  platformIncludes,
  partialSemantics: partialSemantics.optional(),
  sourceEvidence: sourceEvidence.optional(),
  includeGraph: z.array(z.object({ sourceName: z.string(), target: z.string(), line: z.number().int().positive(), column: z.number().int().positive() }).strict()).default([]),
  buildInputs: z.object({ includeSearchPaths: z.array(z.string()), defines: dtsDefinesSchema.optional(), preprocessing: dtsPreprocessingReceiptSchema.optional() }).strict().default({ includeSearchPaths: [] })
}).strict();
export const sharedDtsiVersionSchema = sharedDtsiVersionSummarySchema.extend({ manifest: sharedDtsiManifestSchema,
  members: z.array(z.object({ id, sourceName: z.string(), content: z.string(), checksum: z.string(), sizeBytes: z.number().int().nonnegative() }).strict()).min(1) });
export const sharedDtsiResourceSummarySchema = z.object({ resourceId: id, name: z.string(), updatedAt: z.string(),
  state:z.enum(["active","retired"]).default("active"), lifecycleRevision:z.number().int().positive().default(1),
  sourceName: z.string(), memberCount: z.number().int().nonnegative().optional(), memberCountScope:z.enum(["published","draft"]).nullable().optional(), draftRevision: z.number().int().positive().nullable(), currentVersion: sharedDtsiVersionSummarySchema.nullable() }).strict();
export const sharedDtsiResourceDetailSchema = sharedDtsiResourceSummarySchema.omit({ sourceName: true, memberCount: true, memberCountScope:true });
export const sharedDtsiVersionsSchema = z.object({items:z.array(sharedDtsiVersionSummarySchema),total:z.number().int().nonnegative()}).strict();
export const sharedDtsiRecognitionSchema = z.object({resourceId:id,versionId:id,catalogReleaseId:z.string().nullable(),partialSemantics:partialSemantics.optional(),items:z.array(z.object({
  nodeLocator:z.string(),unresolved:z.boolean(),labels:z.array(z.string()),
  candidate:z.object({status:z.enum(["recognized","unknown","ambiguous","retired","unavailable"]),subjectIds:z.array(z.string())}).strict(),
  source:z.object({resourceId:id,versionId:id,memberId:id,sourceName:z.string(),version:z.number().int().positive(),line:z.number().int().positive()}).strict(),
  compatibles:z.array(z.object({compatible:z.string(),status:z.enum(["recognized","unknown","ambiguous","retired","unavailable"]),subjectIds:z.array(z.string())}).strict())
}).strict())}).strict();
export type SharedDtsiRecognition = z.infer<typeof sharedDtsiRecognitionSchema>;
export const sharedDtsiRecognitionReferenceSchema=z.object({resourceId:id,versionId:id,nodeLocator:z.string().min(1).max(1024),compatible:z.string().min(1).max(256)}).strict();
export type SharedDtsiRecognitionReference=z.infer<typeof sharedDtsiRecognitionReferenceSchema>;
export const sharedDtsiUsagesSchema=z.object({items:z.array(z.object({projectId:z.string(),projectName:z.string(),configSetId:z.string(),configSetName:z.string(),versionId:id,version:z.number(),direct:z.boolean(),
  upgradeAvailable:z.boolean(),evaluation:z.literal("not-evaluated")}).strict()),total:z.number().int().nonnegative(),visibility:z.enum(["organization","authorized-projects"])}).strict();
export const sharedDtsiProjectUsagesSchema=z.object({items:z.array(z.object({
  projectId:z.string(),projectName:z.string(),projectCode:z.string(),configSetId:z.string().nullable(),configSetName:z.string().nullable(),
  configurationReady:z.boolean(),configurationIssue:z.enum(["no-configuration","no-resolved-source","missing-root","source-changed"]).nullable().optional(),canConfigure:z.boolean(),references:z.array(z.object({resourceId:id,resourceName:z.string(),versionId:id,
    version:z.number().int().positive(),direct:z.boolean(),state:z.enum(["active","retired"]),upgradeAvailable:z.boolean(),
    requiredBy:z.array(z.object({resourceId:id,resourceName:z.string()}).strict())}).strict())
}).strict()),total:z.number().int().nonnegative(),visibility:z.enum(["organization","authorized-projects"])}).strict();
export type SharedDtsiProjectUsages=z.infer<typeof sharedDtsiProjectUsagesSchema>;
const comparisonSource=z.object({sourceName:z.string(),content:z.string()}).strict();
export const sharedDtsiComparisonSchema=z.object({before:sharedDtsiVersionSummarySchema,after:sharedDtsiVersionSummarySchema,
  buildInputs:z.object({before:dtsBuildInputsSchema,after:dtsBuildInputsSchema}).strict(),
  sources:z.array(z.object({resourceId:id,resourceName:z.string(),memberId:id,before:comparisonSource.nullable(),after:comparisonSource.nullable()}).strict()),
  dependencies:z.object({before:z.array(sharedDtsiClosureSchema),after:z.array(sharedDtsiClosureSchema)}).strict(),
  semantic:z.object({scope:z.literal("ordered-fragment-declarations"),before:z.string(),after:z.string(),externalReferences:z.array(z.string()),
    partialBefore:z.array(z.string()).optional(),partialAfter:z.array(z.string()).optional()}).strict()
}).strict();
export type SharedDtsiComparison=z.infer<typeof sharedDtsiComparisonSchema>;
export const sharedDtsiPendingComparisonSchema=sharedDtsiComparisonSchema.omit({before:true,after:true}).extend({before:sharedDtsiVersionSummarySchema.nullable()}).strict();
export type SharedDtsiPendingComparison=z.infer<typeof sharedDtsiPendingComparisonSchema>;
export type SharedDtsiUsages=z.infer<typeof sharedDtsiUsagesSchema>;
export const sharedDtsiPreviewSchema = z.object({ id, resourceId: id, draftRevision: z.number().int().positive(), name: z.string(),
  changeDescription, manifest: sharedDtsiManifestSchema, digest: z.string(), createdAt: z.string(), baseVersionId: id.nullable(), comparison:sharedDtsiPendingComparisonSchema }).strict();
export const sharedDtsiPreviewRequestSchema = z.object({ expectedRevision: z.number().int().positive() }).strict();
export const sharedDtsiPublishRequestSchema = z.object({ previewId: id,
  idempotencyKey: z.string().min(1).max(160).regex(/^[A-Za-z0-9._:-]+$/u) }).strict();
export const sharedDtsiNewVersionDraftSchema = z.object({ baseVersionId: id }).strict();
export const sharedDtsiListSchema = z.object({ items: z.array(sharedDtsiResourceSummarySchema), total: z.number().int().nonnegative() }).strict();
export type SharedDtsiDraft = z.infer<typeof sharedDtsiDraftSchema>;
export type SharedDtsiDraftInput = z.infer<typeof sharedDtsiDraftInputSchema>;
export type SharedDtsiResourceSummary = z.infer<typeof sharedDtsiResourceSummarySchema>;
export type SharedDtsiResourceDetail = z.infer<typeof sharedDtsiResourceDetailSchema>;
export type SharedDtsiManifest = z.infer<typeof sharedDtsiManifestSchema>;
export type SharedDtsiVersionSummary = z.infer<typeof sharedDtsiVersionSummarySchema>;
export type SharedDtsiVersion = z.infer<typeof sharedDtsiVersionSchema>;
export type SharedDtsiPublicationPreview = z.infer<typeof sharedDtsiPreviewSchema>;
export const sharedDtsiLifecycleSchema=z.object({state:z.enum(["active","retired"]),expectedLifecycleRevision:z.number().int().positive(),
  idempotencyKey:z.string().min(1).max(160).regex(/^[A-Za-z0-9._:-]+$/u)}).strict();
export type SharedDtsiLifecycleInput=z.infer<typeof sharedDtsiLifecycleSchema>;
export const sharedDtsiLifecycleResultSchema=z.object({resourceId:id,state:z.enum(["active","retired"]),lifecycleRevision:z.number().int().positive(),updatedAt:z.string()}).strict();
export type SharedDtsiLifecycleResult=z.infer<typeof sharedDtsiLifecycleResultSchema>;

export const sharedDtsiDtoSchemaCatalog = {
  SharedDtsiArchiveInput: sharedDtsiArchiveInputSchema,
  SharedDtsiImportPreviewResponse: itemEnvelopeSchema(sharedDtsiImportPreviewSchema),
  SharedDtsiLifecycleRequest:sharedDtsiLifecycleSchema,
  SharedDtsiLifecycleResponse:itemEnvelopeSchema(sharedDtsiLifecycleResultSchema),
  SharedDtsiDraftRequest: sharedDtsiDraftInputSchema,
  SharedDtsiProjectImportRequest: sharedDtsiProjectImportSchema,
  SharedDtsiDraftUpdateRequest: sharedDtsiDraftUpdateSchema,
  SharedDtsiDraftDiscardRequest: sharedDtsiDraftDiscardSchema,
  SharedDtsiDraftResponse: itemEnvelopeSchema(sharedDtsiDraftSchema),
  SharedDtsiListResponse: sharedDtsiListSchema,
  SharedDtsiDiscardResponse: okEnvelopeSchema,
  SharedDtsiDetailResponse: itemEnvelopeSchema(sharedDtsiResourceDetailSchema),
  SharedDtsiVersionResponse: itemEnvelopeSchema(sharedDtsiVersionSchema),
  SharedDtsiVersionsResponse: sharedDtsiVersionsSchema,
  SharedDtsiUsagesResponse:sharedDtsiUsagesSchema,
  SharedDtsiProjectUsagesResponse:sharedDtsiProjectUsagesSchema,
  SharedDtsiRecognitionResponse:sharedDtsiRecognitionSchema,
  SharedDtsiComparisonResponse:itemEnvelopeSchema(sharedDtsiComparisonSchema),
  SharedDtsiPreviewRequest: sharedDtsiPreviewRequestSchema,
  SharedDtsiPreviewResponse: itemEnvelopeSchema(sharedDtsiPreviewSchema),
  SharedDtsiPublishRequest: sharedDtsiPublishRequestSchema,
  SharedDtsiNewVersionDraftRequest: sharedDtsiNewVersionDraftSchema
};
export const sharedDtsiRoutes = [
  { id:"sharedDtsi.importPreview", method:"POST", path:"/api/v2/shared-dtsi/import-preview", module:"parameter-files", stability:"commercial-readiness" },
  { id:"sharedDtsi.lifecycle",method:"POST",path:"/api/v2/shared-dtsi/:resourceId/lifecycle",module:"parameter-files",stability:"commercial-readiness" },
  { id: "sharedDtsi.projectImport", method: "POST", path: "/api/v2/projects/:projectId/config-sets/:configSetId/shared-dtsi", module: "parameter-files", stability: "commercial-readiness" },
  { id: "sharedDtsi.list", method: "GET", path: "/api/v2/shared-dtsi", module: "parameter-files", stability: "commercial-readiness" },
  { id: "sharedDtsi.create", method: "POST", path: "/api/v2/shared-dtsi", module: "parameter-files", stability: "commercial-readiness" },
  { id: "sharedDtsi.projectUsages", method: "GET", path: "/api/v2/shared-dtsi/project-usages", module: "parameter-files", stability: "commercial-readiness" },
  { id: "sharedDtsi.get", method: "GET", path: "/api/v2/shared-dtsi/:resourceId", module: "parameter-files", stability: "commercial-readiness" },
  { id: "sharedDtsi.save", method: "PUT", path: "/api/v2/shared-dtsi/:resourceId/draft", module: "parameter-files", stability: "commercial-readiness" },
  { id: "sharedDtsi.discard", method: "DELETE", path: "/api/v2/shared-dtsi/:resourceId/draft", module: "parameter-files", stability: "commercial-readiness" },
  { id: "sharedDtsi.detail", method: "GET", path: "/api/v2/shared-dtsi/:resourceId/detail", module: "parameter-files", stability: "commercial-readiness" },
  {id:"sharedDtsi.usages",method:"GET",path:"/api/v2/shared-dtsi/:resourceId/usages",module:"parameter-files",stability:"commercial-readiness"},
  {id:"sharedDtsi.comparison",method:"GET",path:"/api/v2/shared-dtsi/:resourceId/comparison",module:"parameter-files",stability:"commercial-readiness"},
  { id: "sharedDtsi.versions", method: "GET", path: "/api/v2/shared-dtsi/:resourceId/versions", module: "parameter-files", stability: "commercial-readiness" },
  { id: "sharedDtsi.version", method: "GET", path: "/api/v2/shared-dtsi/:resourceId/versions/:versionId", module: "parameter-files", stability: "commercial-readiness" },
  { id: "sharedDtsi.recognition", method: "GET", path: "/api/v2/shared-dtsi/:resourceId/versions/:versionId/recognition", module: "parameter-files", stability: "commercial-readiness" },
  { id: "sharedDtsi.preview", method: "POST", path: "/api/v2/shared-dtsi/:resourceId/publication-preview", module: "parameter-files", stability: "commercial-readiness" },
  { id: "sharedDtsi.publish", method: "POST", path: "/api/v2/shared-dtsi/:resourceId/publications", module: "parameter-files", stability: "commercial-readiness" },
  { id: "sharedDtsi.newVersionDraft", method: "POST", path: "/api/v2/shared-dtsi/:resourceId/draft", module: "parameter-files", stability: "commercial-readiness" }
] as const;
const tags = ["parameter-files" as const];
export const sharedDtsiSchemaRegistry = {
  "sharedDtsi.importPreview":{summary:"Inspect an authorized ZIP without saving a draft",tags,requestBody:"SharedDtsiArchiveInput",responseBody:"SharedDtsiImportPreviewResponse"},
  "sharedDtsi.lifecycle":{summary:"Retire or restore a shared resource with state comparison",tags,requestBody:"SharedDtsiLifecycleRequest",responseBody:"SharedDtsiLifecycleResponse"},
  "sharedDtsi.projectImport": { summary: "Create a shared draft from an authorized exact private source revision", tags, requestBody: "SharedDtsiProjectImportRequest", responseBody: "SharedDtsiDraftResponse", successStatus: 201 as const },
  "sharedDtsi.list": { summary: "List Organization shared DTSI resources", tags, responseBody: "SharedDtsiListResponse",
    requestParameters: [{ name: "q", in: "query" as const }, { name: "offset", in: "query" as const }, { name: "limit", in: "query" as const },
      { name: "eligible", in: "query" as const, description: "Set to 1 to return only active resources with published versions before pagination.", schema: {type:"string" as const,enum:["1"]} },
      { name: "state", in: "query" as const, description: "Filter resources by lifecycle state before pagination.", schema: {type:"string" as const,enum:["active","retired"]} },
      { name: "exclude", in: "query" as const, description: "Comma-separated resource UUIDs to exclude before pagination, up to 33.", schema: {type:"string" as const} },
      { name: "includeMemberCount", in: "query" as const, description: "Set to 1 to include the source member count and its published or draft scope.", schema: {type:"string" as const,enum:["1"]} }] },
  "sharedDtsi.create": { summary: "Create a shared DTSI resource draft", tags, requestBody: "SharedDtsiDraftRequest", responseBody: "SharedDtsiDraftResponse", successStatus: 201 as const },
  "sharedDtsi.get": { summary: "Read the current shared DTSI draft", tags, responseBody: "SharedDtsiDraftResponse" },
  "sharedDtsi.save": { summary: "Save a shared DTSI draft with revision comparison", tags, requestBody: "SharedDtsiDraftUpdateRequest", responseBody: "SharedDtsiDraftResponse" },
  "sharedDtsi.discard": { summary: "Discard a shared DTSI draft while retaining published history", tags, requestBody: "SharedDtsiDraftDiscardRequest", responseBody: "SharedDtsiDiscardResponse" },
  "sharedDtsi.detail": { summary: "Read shared resource state", tags, responseBody: "SharedDtsiDetailResponse" },
  "sharedDtsi.usages":{summary:"List authorized direct and indirect project references",tags,responseBody:"SharedDtsiUsagesResponse",
    requestParameters:[{name:"offset",in:"query" as const},{name:"limit",in:"query" as const}]},
  "sharedDtsi.projectUsages":{summary:"List authorized project configurations and fixed shared references",tags,responseBody:"SharedDtsiProjectUsagesResponse",
    requestParameters:[{name:"q",in:"query" as const},{name:"status",in:"query" as const},{name:"offset",in:"query" as const},{name:"limit",in:"query" as const},
      {name:"projectId",in:"query" as const},{name:"configSetId",in:"query" as const}]},
  "sharedDtsi.comparison":{summary:"Compare exact immutable original source and ordered fragment declarations",tags,responseBody:"SharedDtsiComparisonResponse",
    requestParameters:[{name:"before",in:"query" as const},{name:"after",in:"query" as const}]},
  "sharedDtsi.versions": { summary: "List immutable source versions", tags, responseBody: "SharedDtsiVersionsResponse",
    requestParameters:[{name:"offset",in:"query" as const},{name:"limit",in:"query" as const}] },
  "sharedDtsi.version": { summary: "Read exact published source", tags, responseBody: "SharedDtsiVersionResponse" },
  "sharedDtsi.recognition": { summary: "Recognize compatible selectors from an authorized immutable source closure", tags, responseBody: "SharedDtsiRecognitionResponse" },
  "sharedDtsi.preview": { summary: "Freeze shared publication preview", tags, requestBody: "SharedDtsiPreviewRequest", responseBody: "SharedDtsiPreviewResponse", successStatus: 201 as const },
  "sharedDtsi.publish": { summary: "Publish an exact shared preview", tags, requestBody: "SharedDtsiPublishRequest", responseBody: "SharedDtsiVersionResponse", successStatus: 201 as const },
  "sharedDtsi.newVersionDraft": { summary: "Create a draft from the current shared version", tags, requestBody: "SharedDtsiNewVersionDraftRequest", responseBody: "SharedDtsiDraftResponse", successStatus: 201 as const }
};
