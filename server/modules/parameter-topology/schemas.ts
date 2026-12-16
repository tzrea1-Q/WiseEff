import { z } from "zod";
import { EFFECTIVE_TOPOLOGY_VIEW } from "../../../src/domain/parameter-topology/types";
import { isDtsReferenceTarget } from "../../../src/domain/dts/reference";
import { formatDtsSourceReference } from "../dts/valueAst";
import type { ContractJsonValue } from "../parameter-catalog-contract";

const nonEmptyString = z.string().min(1);

const dtsCellSchema: z.ZodType<{ kind: "integer"; raw: string; value: string } | { kind: "phandle"; label: string }> =
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("integer"), raw: z.string(), value: z.string() }),
    z.object({ kind: z.literal("phandle"), label: z.string() })
  ]);

const dtsValueSegmentSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("string"), raw: z.string(), value: z.string() }),
  z.object({ kind: z.literal("path-reference"), target: z.string().refine(isDtsReferenceTarget, "Invalid DTS node-path reference") }),
  z.object({ kind: z.literal("incbin"), path: z.string(), raw: z.string(), offset: z.string().optional(), length: z.string().optional() }),
  z.object({
    kind: z.literal("cells"),
    bits: z.union([z.literal(8), z.literal(16), z.literal(32), z.literal(64)]),
    cells: z.array(dtsCellSchema)
  })
]).refine(segment => {
  if (segment.kind !== "incbin") return true;
  try { formatDtsSourceReference(segment); return true; }
  catch { return false; }
}, "Invalid DTS binary reference");

/** Locked domain DtsValue — never path-derived identity. */
export const dtsValueSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("boolean"), present: z.literal(true) }),
  z.object({ kind: z.literal("empty") }),
  z.object({
    kind: z.literal("strings"),
    values: z.array(z.string()),
    items: z.array(z.object({ value: z.string(), raw: z.string() })).optional()
  }),
  z.object({
    kind: z.literal("cells"),
    bits: z.union([z.literal(8), z.literal(16), z.literal(32), z.literal(64)]),
    groups: z.array(z.array(dtsCellSchema))
  }),
  z.object({ kind: z.literal("bytes"), values: z.array(z.number().int()) }),
  z.object({ kind: z.literal("mixed"), segments: z.array(dtsValueSegmentSchema) })
]);

const contractJsonValueSchema: z.ZodType<ContractJsonValue> = z.lazy(() => z.union([
  z.string(),
  z.number().finite(),
  z.boolean(),
  z.null(),
  z.array(contractJsonValueSchema),
  z.record(z.string(), contractJsonValueSchema)
]));

export const projectBindingValueSchema = z.union([
  dtsValueSchema,
  z.object({ kind: z.literal("json"), value: contractJsonValueSchema })
]);

export const projectBindingDtoSchema = z.object({
  id: z.string(),
  usesDriverDefault: z.literal(true).optional(),
  driverDefaultShape: z.string().optional(),
  parameterSpecId: z.string(),
  parameterSpecVersionId: z.string(),
  definitionId: z.string().optional(),
  effectiveRevisionId: z.string().optional(),
  currentValueId: z.string().optional(),
  sourceFileId: z.string().nullable().optional(),
  sourceNodePath: z.string().nullable().optional(),
  sourceOccurrenceId: z.string().nullable().optional(),
  projectId: z.string().optional(),
  propertyKey: z.string(),
  driverModule: z.string().nullable(),
  logicalNodeId: z.string().nullable(),
  instanceName: z.string().nullable(),
  locator: z.string().nullable(),
  effectiveValue: projectBindingValueSchema,
  rawValue: z.string(),
  schemaState: z.enum(["valid", "invalid", "unreviewed"]),
  policyState: z.enum(["pass", "fail", "not_applicable"]),
  /** Durable v1 business module (phase 2, §5.1 read path) — browse source of truth. */
  moduleId: z.string(),
  displayName: z.string().nullable(),
  currentDisplayName: z.string().nullable().optional(),
  description: z.string().nullable(),
  documentation: z.string().nullable()
});

export const topologyViewSchema = z.enum(["source", EFFECTIVE_TOPOLOGY_VIEW]);

export const dtsDriverDiscoveryRequestSchema = z.object({}).strict();
export const dtsDriverDiscoveryResponseSchema = z.object({
  item: z.object({
    revisionId: nonEmptyString,
    catalogReleaseId: nonEmptyString,
    candidateCount: z.number().int().nonnegative(),
    newEvidenceCount: z.number().int().nonnegative()
  }).strict()
}).strict();

export const topologyParamsSchema = z.object({
  projectId: nonEmptyString,
  configSetId: nonEmptyString,
  revisionId: nonEmptyString
});

export const managedPageQuerySchema = z.object({
  // parameterRequestAccess validates and resolves this separately from pagination inputs.
  organizationId: z.string().optional(),
  offset: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(0).max(2147483647)).optional(),
  limit: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(200)).optional(),
}).strict();

export const topologyQuerySchema = z.object({
  view: topologyViewSchema.default(EFFECTIVE_TOPOLOGY_VIEW),
  scope: z.enum(["full", "managed"]).optional(),
  logicalNodeId: nonEmptyString.optional()
}).refine(query => query.scope !== "managed" || query.view === EFFECTIVE_TOPOLOGY_VIEW, {
  message: "Managed scope requires the effective view.", path: ["scope"]
}).refine(query => !query.logicalNodeId || query.scope === "managed", {
  message: "A logical node detail requires managed scope.", path: ["logicalNodeId"]
});

export const listConfigRevisionsParamsSchema = z.object({
  projectId: nonEmptyString,
  configSetId: nonEmptyString
});

export const projectBindingsParamsSchema = z.object({
  projectId: nonEmptyString
});

export const projectBindingsQuerySchema = z.object({
  includeDriverDefaults: z.enum(["true", "false"]).optional(),
  revisionId: nonEmptyString.optional()
});

export const listIdentityMappingTasksQuerySchema = z.object({
  projectId: nonEmptyString.optional(),
  configRevisionId: nonEmptyString.optional(),
  status: z.enum(["open", "resolved", "dismissed", "new_identity"]).optional()
});

export const validateConfigRevisionParamsSchema = z.object({
  projectId: nonEmptyString,
  revisionId: nonEmptyString
});

export const validateConfigRevisionBodySchema = z.object({
  stage: z.string().min(1).optional()
});

export const createBindingDraftParamsSchema = z.object({
  projectId: nonEmptyString,
  bindingId: nonEmptyString
});

export const bindingHistoryParamsSchema = z.object({
  projectId: nonEmptyString,
  bindingId: nonEmptyString
});

export const bindingHistoryEntryDtoSchema = z.object({
  id: z.string(),
  changedAt: z.string(),
  actor: z.string().nullable().optional(),
  fromRawValue: z.string().nullable().optional(),
  toRawValue: z.string().nullable().optional(),
  recordedAt: z.string().optional(),
  bindingId: z.string().optional(),
  definitionId: z.string().optional(),
  definitionRevisionId: z.string().optional(),
  effectiveRevisionId: z.string().optional(),
  currentValueId: z.string().optional(),
  sourceOccurrenceId: z.string().nullable().optional(),
  sourceIdentity: z.string().nullable().optional(),
  sourceRef: z.string().nullable().optional(),
  configSetId: z.string().nullable().optional(),
  fileId: z.string().nullable().optional(),
  fileVersionId: z.string().nullable().optional(),
  fileName: z.string().nullable().optional(),
  sourceLocator: z.record(z.string(), z.unknown()).nullable().optional(),
  sourceAvailable: z.boolean().optional(),
  valueState: z.enum(["present", "deleted"]).nullable().optional(),
  oldDefinitionRevisionId: z.string().nullable().optional(),
  newDefinitionRevisionId: z.string().nullable().optional(),
  oldCurrentValueId: z.string().nullable().optional(),
  newCurrentValueId: z.string().nullable().optional(),
  reason: z.string().optional(),
  successAuditRef: z.string().optional(),
  catalogReleaseId: z.string().optional()
});

export const bindingCompareParamsSchema = z.object({
  projectId: nonEmptyString,
  bindingId: nonEmptyString
});

export const bindingCompareEntryDtoSchema = z.object({
  projectId: z.string(),
  projectName: z.string(),
  rawValue: z.string(),
  moduleName: z.string().nullable().optional(),
  driverModule: z.string().nullable().optional(),
  bindingId: z.string().optional(),
  definitionId: z.string().optional(),
  definitionRevisionId: z.string().optional(),
  effectiveRevisionId: z.string().optional(),
  currentValueId: z.string().optional(),
  sourceOccurrenceId: z.string().optional(),
  sourceIdentity: z.string().optional(),
  sourceRef: z.string().optional(),
  configSetId: z.string().nullable().optional(),
  fileId: z.string().nullable().optional(),
  fileVersionId: z.string().nullable().optional(),
  fileName: z.string().nullable().optional(),
  sourceLocator: z.record(z.string(), z.unknown()).nullable().optional(),
  sourceAvailable: z.boolean().optional(),
  valueState: z.enum(["present", "deleted"]).optional()
});

export type ProjectBindingDto = z.infer<typeof projectBindingDtoSchema>;
export type TopologyView = z.infer<typeof topologyViewSchema>;
export type DtsValueDto = z.infer<typeof dtsValueSchema>;

export const createNodeEnablementDraftParamsSchema = z.object({
  projectId: nonEmptyString
});

export const createNodeEnablementDraftBodySchema = z.object({
  logicalNodeId: nonEmptyString,
  baseRevisionId: nonEmptyString,
  target: z.enum(["force-enabled", "force-disabled", "unstated"]),
  reason: nonEmptyString,
  acknowledgeNonstandard: z.boolean().optional(),
  spellingOverride: z.enum(["ok", "okay"]).optional()
});

export type CreateNodeEnablementDraftBody = z.infer<typeof createNodeEnablementDraftBodySchema>;
