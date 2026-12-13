import { z } from "zod";
import { dtsValueSchema, projectBindingDtoSchema } from "../../parameter-topology/schemas";
import { projectIncludeResolutionSchema } from "./canonicalMemberAddition";
import { dtsBuildInputsSchema, dtsPreprocessingReceiptSchema } from "./dtsPreprocessing";

export const revisionIncludeSourcesSchema = z.object({item: z.object({
  includeResolutions: z.array(projectIncludeResolutionSchema).nullable(),
}).strict()}).strict();

const nonEmptyString = z.string().min(1);

const location = {
  startLine: z.number().int(), startColumn: z.number().int(),
  endLine: z.number().int(), endColumn: z.number().int()
};
const occurrence = { id: nonEmptyString, contentHash: z.string(), sourceOrder: z.number().int(), ...location };
const enablement = z.object({
  selfEnabled: z.boolean(), reachable: z.boolean(),
  override: z.enum(["unstated", "force-enabled", "force-disabled", "nonstandard"]),
  rawStatus: z.string().nullable(), rawToken: z.string().nullable(),
  blockingAncestorId: z.string().nullable(), blockingAncestorLabel: z.string().nullable()
});
const sourceNode = z.object({
  ...occurrence, fileVersionId: nonEmptyString, fileName: z.string().optional(),
  parentOccurrenceId: z.string().nullable(), name: z.string(), unitAddress: z.string().optional(),
  labels: z.array(z.string()), refTarget: z.string().optional(), isOverlayRoot: z.boolean(),
  nodePath: z.string(), enablement: enablement.optional(),
  properties: z.array(z.object({ ...occurrence, propertyName: nonEmptyString, rawText: z.string().optional() }))
});
const effectSource = z.object(location).partial().extend({
  fileId: nonEmptyString, fileVersionId: nonEmptyString, sourceName: z.string(),
  nodePath: z.string().optional(), sharedReference: z.object({
    referenceId: nonEmptyString, resourceId: nonEmptyString, versionId: nonEmptyString,
    version: z.number().int(), memberId: nonEmptyString, digest: z.string(), readOnly: z.literal(true)
  }).optional()
});
const effectiveNode = z.object({
  id: nonEmptyString, logicalNodeId: nonEmptyString, locator: z.string(), name: z.string(),
  unitAddress: z.string().optional(), compatible: z.string().optional(),
  parentLogicalNodeId: z.string().nullable(), enablement: enablement.optional(),
  effects: z.array(z.object({
    id: nonEmptyString, propertyName: z.string().nullable(), effectKind: z.enum(["set", "override", "delete"]),
    nodeOccurrenceId: z.string().nullable(), propertyOccurrenceId: z.string().nullable(), sourceOrder: z.number().int(),
    directive: z.object({ kind: z.enum(["delete-property", "delete-node"]), targetNodeLocator: z.string(), redeclared: z.literal(true).optional() }).optional(),
    rawText: z.string().optional(), valueText: z.string().optional(), value: dtsValueSchema.optional(), source: effectSource.optional()
  }))
});
const topologyRevision = {
  projectId: nonEmptyString, configSetId: nonEmptyString, revisionId: nonEmptyString, status: z.string(),
  incompleteBase: z.boolean(), diagnostics: z.array(z.object({
    severity: z.string(), code: z.string(), message: z.string(), path: z.string().optional(),
    startLine: z.number().int().optional(), startColumn: z.number().int().optional(), guidance: z.string().optional()
  }))
};
const effectiveTopologySchema = z.object({
  ...topologyRevision, view: z.literal("effective"), scope: z.literal("managed").optional(),
  primaryDtsSource: effectSource.pick({ fileId: true, fileVersionId: true, sourceName: true })
    .extend({ versionNumber: z.number().int().positive() }).optional(),
  nodes: z.array(effectiveNode)
});
export const parameterManagedPageResponseSchema = z.object({
  item: z.object({
    tree: effectiveTopologySchema.extend({ scope: z.literal("managed") }),
    bindings: z.array(projectBindingDtoSchema).max(200),
    total: z.number().int().nonnegative(),
    offset: z.number().int().nonnegative()
  })
});
export const parameterTopologyResponseSchema = z.object({
  item: z.union([
    z.object({ ...topologyRevision, view: z.literal("source"), nodes: z.array(sourceNode) }),
    effectiveTopologySchema
  ])
});

export const dtsConfigRevisionSchema = z.object({
  id:nonEmptyString, organizationId:nonEmptyString, projectId:nonEmptyString, configSetId:nonEmptyString,
  revisionNumber:z.number().int().positive(), status:z.enum(["draft","resolving","needs_mapping","invalid","resolved","validated","validation_failed","compiled","pending_approval"]),
  platformVersionId:z.string().uuid().nullish(), entryFile:z.string().optional(), includeSearchPaths:z.array(z.string()).optional(),
  overlayOrder:z.array(z.string()).optional(), preprocessing:dtsPreprocessingReceiptSchema.nullish(), declaredBuildInputs:dtsBuildInputsSchema.optional(),
  manifestState:z.enum(["complete","needs_review"]).optional(), createdByUserId:z.string().optional(), createdAt:z.string(), resolvedAt:z.string().optional(),
}).strict();
export const dtsConfigRevisionListSchema = z.object({items:z.array(dtsConfigRevisionSchema)}).strict();

export const dtsValueTypeSchema = z.enum([
  "u32-array", "bytes", "string-list", "phandle-list", "mixed", "bool", "empty"
]);

export const sourceLocatorSchema = z.object({
  startOffset: z.number().int().nonnegative(),
  endOffset: z.number().int().nonnegative(),
  startLine: z.number().int().positive(),
  startColumn: z.number().int().positive(),
  endLine: z.number().int().positive(),
  endColumn: z.number().int().positive()
});

export const structuralPropertySchema = z.object({
  name: nonEmptyString,
  valueType: dtsValueTypeSchema,
  rawText: z.string(),
  normalizedValue: z.string(),
  source: sourceLocatorSchema.optional()
});

export const structuralPhandleRefSchema = z.object({
  fromProperty: nonEmptyString,
  targetLabel: nonEmptyString,
  resolvedTargetPath: z.string().min(1).optional()
});

export const structuralNodeSchema = z.object({
  // Overlay root uses empty nodePath in the resolved/ingest model.
  nodePath: z.string(),
  name: nonEmptyString,
  unitAddress: z.string().min(1).optional(),
  labels: z.array(z.string()),
  compatible: z.string().min(1).optional(),
  status: z.string().min(1).optional(),
  properties: z.array(structuralPropertySchema),
  phandleRefs: z.array(structuralPhandleRefSchema),
  source: sourceLocatorSchema.optional()
});

export const structuralReadResponseSchema = z.object({
  nodes: z.array(structuralNodeSchema),
  navigation: z.discriminatedUnion("status", [
    z.object({
      status: z.literal("ready"),
      catalogReleaseId: nonEmptyString,
      managedNodePaths: z.array(z.string())
    }),
    z.object({
      status: z.literal("unavailable"),
      reason: z.enum(["catalog-unavailable", "registration-unavailable"])
    })
  ]).optional()
});

export type StructuralReadResponse = z.infer<typeof structuralReadResponseSchema>;
export const dtsSearchBySchema = z.enum(["path", "address", "label", "compatible", "value", "file"]);
export type DtsSearchBy = z.infer<typeof dtsSearchBySchema>;

export const structuralReadQuerySchema = z.object({
  navigationScope: z.literal("organization").optional()
});

export const dtsSearchQuerySchema = z.object({
  q: z.string(),
  // Omit `by` to search all dimensions (path/address/label/compatible/value/file).
  by: dtsSearchBySchema.optional(),
  navigationScope: z.literal("organization").optional()
});

export const dtsSearchHitSchema = z.object({
  fileId: nonEmptyString,
  fileName: nonEmptyString,
  versionId: nonEmptyString,
  nodePath: z.string(),
  propertyName: nonEmptyString.optional(),
  snippet: z.string().optional(),
  source: sourceLocatorSchema.optional()
});

export const dtsSearchResponseSchema = z.object({
  hits: z.array(dtsSearchHitSchema)
});

export type DtsSearchResponse = z.infer<typeof dtsSearchResponseSchema>;
