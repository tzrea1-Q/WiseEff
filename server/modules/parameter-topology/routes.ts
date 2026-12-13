import { parameterInvocation, parameterRequestAccess } from "../parameters/operatingScope";
import { z } from "zod";
import { EFFECTIVE_TOPOLOGY_VIEW } from "../../../src/domain/parameter-topology/types";
import { discoverDtsDrivers } from "../parameter-catalog-api/productionEvidence";
import { historicalTaskReadWindow } from "../parameter-catalog-api/taskReadWindow";
import { catalogLegacyGoneResult, legacyRouteSuccessor, LEGACY_WRITE_GONE_MESSAGE } from "../parameter-catalog-api/legacy/gone";

import type { AuthContext } from "../auth/types";
import { createUserInvocation } from "../auth/trustedInvocation";
import {
  assertTrustedRefusalAuditSink,
  createTrustedRefusalAuditSink,
  type TrustedRefusalAuditSink
} from "../audit/trustedRefusalSink";
import type { ObjectStore } from "../logs/objectStore";
import { canAdminParameters, canEditParameters, canViewParameters } from "../parameter-kernel/policy";
import { isRootDatabase, type Database } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import type { RouteRequest, WiseEffRouter } from "../../shared/http/router";
import {
  bindingCompareParamsSchema,
  bindingHistoryParamsSchema,
  dtsDriverDiscoveryRequestSchema,
  createNodeEnablementDraftBodySchema,
  createNodeEnablementDraftParamsSchema,
  listIdentityMappingTasksQuerySchema,
  topologyParamsSchema,
  managedPageQuerySchema,
  topologyQuerySchema,
  listConfigRevisionsParamsSchema,
  validateConfigRevisionBodySchema,
  validateConfigRevisionParamsSchema
} from "./schemas";
import {
  createNodeEnablementDraft,
  getBindingCompare,
  getBindingHistory,
  getRevisionIncludeSources,
  getTopology,
  getManagedPage,
  listConfigRevisions,
  listIdentityMappingTasks,
  validateConfigRevision
} from "./service";

function requireDb(db: Database | undefined) {
  if (!db) {
    throw new ApiError("INTERNAL_ERROR", "Database adapter is required for parameter topology routes.");
  }
  return db;
}

function parseWithSchema<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, value: unknown, message = "Invalid parameter topology route input.") {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new ApiError("VALIDATION_FAILED", message, { issues: parsed.error.issues });
  }
  return parsed.data;
}

function flattenQuery(query: Record<string, string | string[]>) {
  return Object.fromEntries(Object.entries(query).map(([key, value]) => [key, Array.isArray(value) ? value[0] : value]));
}

function requireCanView(auth: AuthContext) {
  if (!canViewParameters(auth)) {
    throw new ApiError("FORBIDDEN", "Parameter view permission is required.");
  }
}

function requireCanAdmin(auth: AuthContext) {
  if (!canAdminParameters(auth)) {
    throw new ApiError("FORBIDDEN", "Parameter admin permission is required.");
  }
}

function requireCanEdit(auth: AuthContext) {
  if (!canEditParameters(auth)) {
    throw new ApiError("FORBIDDEN", "Parameter edit permission is required.");
  }
}

export function registerParameterTopologyRoutes(
  router: WiseEffRouter,
  options: {
    db?: Database;
    objectStore?: ObjectStore;
    refusalAuditSink?: TrustedRefusalAuditSink;
    getCurrentAuthContext: (request: RouteRequest) => Promise<AuthContext> | AuthContext;
  }
) {
  const refusalAuditSink = options.refusalAuditSink
    ? (assertTrustedRefusalAuditSink(options.refusalAuditSink), options.refusalAuditSink)
    : options.db && isRootDatabase(options.db)
      ? createTrustedRefusalAuditSink(options.db)
      : undefined;
  router.get(
    "/api/v2/projects/:projectId/config-sets/:configSetId/revisions",
    async (request) => {
      const db = requireDb(options.db);
      const auth = await parameterRequestAccess(options.db, createUserInvocation(await options.getCurrentAuthContext(request)), request);
      requireCanView(auth);
      const params = parseWithSchema(listConfigRevisionsParamsSchema, request.params);
      const result = await listConfigRevisions(db, auth, params);
      return { status: 200, body: result };
    }
  );

  router.post("/api/v2/projects/:projectId/config-sets/:configSetId/revisions/:revisionId/driver-discovery", async request => {
    const db = requireDb(options.db);
    const invocation = createUserInvocation(await options.getCurrentAuthContext(request));
    const auth = await parameterRequestAccess(db, invocation, request);
    requireCanAdmin(auth);
    const params = parseWithSchema(topologyParamsSchema, request.params);
    parseWithSchema(dtsDriverDiscoveryRequestSchema, request.body ?? {});
    if (!options.objectStore) throw new ApiError("INTERNAL_ERROR", "DTS source storage is unavailable.");
    const item = await discoverDtsDrivers(db, options.objectStore, auth, params, {
      invocation: parameterInvocation(auth) ?? invocation, requestId: request.requestId,
    });
    return { status: 200, body: { item } };
  });

  router.get("/api/v2/projects/:projectId/config-sets/:configSetId/revisions/:revisionId/include-resolutions", async request => {
    const db = requireDb(options.db);
    const auth = await parameterRequestAccess(db, createUserInvocation(await options.getCurrentAuthContext(request)), request);
    requireCanView(auth);
    const item = await getRevisionIncludeSources(db, auth, parseWithSchema(topologyParamsSchema, request.params));
    return {status: 200, body: {item}};
  });

  router.get("/api/v2/projects/:projectId/config-sets/:configSetId/revisions/:revisionId/managed-page", async request => {
    const db = requireDb(options.db);
    const auth = await parameterRequestAccess(db, createUserInvocation(await options.getCurrentAuthContext(request)), request);
    requireCanView(auth);
    const params = parseWithSchema(topologyParamsSchema, request.params);
    const query = parseWithSchema(managedPageQuerySchema, request.query);
    const item = await getManagedPage(db, auth, { ...params, offset: query.offset ?? 0, limit: query.limit ?? 100 });
    return { status: 200, body: { item } };
  });

  router.get(
    "/api/v2/projects/:projectId/config-sets/:configSetId/revisions/:revisionId/topology",
    async (request) => {
      const db = requireDb(options.db);
      const auth = await parameterRequestAccess(options.db, createUserInvocation(await options.getCurrentAuthContext(request)), request);
      requireCanView(auth);
      const params = parseWithSchema(topologyParamsSchema, request.params);
      const query = parseWithSchema(topologyQuerySchema, flattenQuery(request.query));
      const item = await getTopology(db, auth, {
        ...params,
        ...query,
        view: query.view ?? EFFECTIVE_TOPOLOGY_VIEW
      });
      return { status: 200, body: { item } };
    }
  );

  router.get("/api/v2/projects/:projectId/bindings/:bindingId/history", async (request) => {
    const db = requireDb(options.db);
    const auth = await parameterRequestAccess(options.db, createUserInvocation(await options.getCurrentAuthContext(request)), request);
    requireCanView(auth);
    const params = parseWithSchema(bindingHistoryParamsSchema, request.params);
    const result = await getBindingHistory(db, auth, {
      projectId: params.projectId,
      bindingId: params.bindingId
    });
    return { status: 200, body: result };
  });

  router.get("/api/v2/projects/:projectId/bindings/:bindingId/compare", async (request) => {
    const db = requireDb(options.db);
    const auth = await parameterRequestAccess(options.db, createUserInvocation(await options.getCurrentAuthContext(request)), request);
    requireCanView(auth);
    const params = parseWithSchema(bindingCompareParamsSchema, request.params);
    const result = await getBindingCompare(db, auth, {
      projectId: params.projectId,
      bindingId: params.bindingId
    });
    return { status: 200, body: result };
  });

  router.get("/api/v2/identity-mapping-tasks", async (request) => {
    const db = requireDb(options.db);
    const auth = await parameterRequestAccess(options.db, createUserInvocation(await options.getCurrentAuthContext(request)), request);
    requireCanView(auth);
    const query = parseWithSchema(listIdentityMappingTasksQuerySchema, flattenQuery(request.query));
    const result = await listIdentityMappingTasks(db, auth, query);
    return { status: 200, ...historicalTaskReadWindow(result.items, "identity") };
  });

  router.post("/api/v2/identity-mapping-tasks/:taskId/resolve", async (request) => {
    await options.getCurrentAuthContext(request);
    return catalogLegacyGoneResult(request.requestId, LEGACY_WRITE_GONE_MESSAGE,
      legacyRouteSuccessor("parameterTopology.resolveIdentityMappingTask"));
  });

  router.post("/api/v2/identity-mapping-tasks/:taskId/reopen", async (request) => {
    await options.getCurrentAuthContext(request);
    return catalogLegacyGoneResult(request.requestId, LEGACY_WRITE_GONE_MESSAGE,
      legacyRouteSuccessor("parameterTopology.reopenIdentityMappingTask"));
  });

  router.post("/api/v2/projects/:projectId/config-revisions/:revisionId/validate", async (request) => {
    const db = requireDb(options.db);
    const auth = await parameterRequestAccess(options.db, createUserInvocation(await options.getCurrentAuthContext(request)), request);
    requireCanAdmin(auth);
    const params = parseWithSchema(validateConfigRevisionParamsSchema, request.params);
    const body = parseWithSchema(validateConfigRevisionBodySchema, request.body ?? {});
    const item = await validateConfigRevision(
      db,
      auth,
      { projectId: params.projectId, revisionId: params.revisionId, stage: body.stage },
      { requestId: request.requestId },
      { objectStore: options.objectStore }
    );
    return { status: 200, body: { item } };
  });

  router.post("/api/v2/projects/:projectId/node-enablement-drafts", async (request) => {
    const db = requireDb(options.db);
    const auth = await parameterRequestAccess(options.db, createUserInvocation(await options.getCurrentAuthContext(request)), request);
    requireCanEdit(auth);
    const params = parseWithSchema(createNodeEnablementDraftParamsSchema, request.params);
    const body = parseWithSchema(createNodeEnablementDraftBodySchema, request.body ?? {});
    if (!refusalAuditSink) {
      throw new ApiError("INTERNAL_ERROR", "Trusted refusal audit sink is required for node enablement drafts.");
    }
    const item = await createNodeEnablementDraft(
      db,
      auth,
      {
        projectId: params.projectId,
        ...body
      },
      { objectStore: options.objectStore },
      {
        invocation: parameterInvocation(auth) ?? createUserInvocation(auth),
        requestId: request.requestId,
        refusalSink: refusalAuditSink
      }
    );
    return { status: 201, body: { item } };
  });
}
