import { registerAuditRoutes } from "./modules/audit/routes";
import { registerNotificationRoutes } from "./modules/notifications/routes";
import { registerXiaozeRoutes } from "./modules/agent/xiaoze/agUiEndpoint";
import { resolveXiaozeCheckpointerFromEnv, type XiaozeCheckpointer } from "./modules/agent/xiaoze/checkpointer";
import { createAuthContextResolver } from "./modules/auth/contextFactory";
import { createAuthAttemptLimiter } from "./modules/auth/authAttemptLimiter";
import { createLocalAuthService } from "./modules/auth/localAuth";
import { getAuthContext } from "./modules/auth/repository";
import { developmentAuthContext, registerAuthRoutes } from "./modules/auth/routes";
import { normalizeOidcIssuer } from "./modules/auth/oidcIdentity";
import type { AuthContext } from "./modules/auth/types";
import { createLocalArchiveObjectStore, type ArchiveObjectStore } from "./modules/catalog-cutover/archive";
import { allowsIntegrationPrincipal, isIntegrationAuthorization, resolveIntegrationCredential } from "./modules/auth/integrationCredentialResolver";
import { createOidcVerifier } from "./modules/auth/oidcVerifier";
import { createTokenVerifier, type TokenVerifier } from "./modules/auth/tokenVerifier";
import { registerJobRoutes } from "./modules/jobs/routes";
import type { DebugDeviceGateway } from "./modules/debugging/gateway";
import type { DebugDeviceGatewayRegistry } from "./modules/debugging/gatewayRegistry";
import { registerDebuggingRoutes } from "./modules/debugging/routes";
import { createBridgeConnectionPool } from "./modules/deviceBridge/connectionPool";
import { createDeviceBridgeRepository } from "./modules/deviceBridge/repository";
import type { BridgeRpcClient } from "./modules/deviceBridge/rpc";
import { createPairingService } from "./modules/deviceBridge/pairingService";
import { loadLatestBridgeReleaseManifest } from "./modules/deviceBridge/releaseManifest";
import { loadLatestBridgeToolReleaseManifest } from "./modules/deviceBridge/toolReleaseManifest";
import { registerDeviceBridgeRoutes } from "./modules/deviceBridge/routes";
import { registerDeviceBridgeDownloadRoutes } from "./modules/deviceBridge/downloadRoutes";
import type { DeviceBridgeWsHandler } from "./modules/deviceBridge/wsHandler";
import { attachDeviceBridgeWebSocket, createDeviceBridgeWsHandler } from "./modules/deviceBridge/wsHandler";
import type { KnowledgeEmbeddingClient } from "./modules/knowledge/indexing/embeddingClient";
import { registerKnowledgeRoutes } from "./modules/knowledge/routes";
import { registerLogRoutes, type LogWebhookRouteContext } from "./modules/logs/routes";
import { MAX_LOG_SKILL_SAMPLE_BASE64_LENGTH } from "./modules/logs/schemas";
import { LOG_SKILL_RECOMMENDATION_LIMITS as recommendationLimits } from "./modules/logs/skillRecommendation";
import { MAX_FILE_GLOB_LENGTH, MAX_FILE_ROLE_LENGTH, MAX_SKILL_FILE_GLOBS } from "../src/domain/logs/fileApplicability";
import { buildReadyHealth, type DurableQueueHealthCheck } from "./modules/operations/health";
import { registerOperationsRoutes, type PilotReadinessEnv } from "./modules/operations/routes";
import { createMetricsRegistry, type MetricsRegistry } from "./observability/metrics";
import { defaultTracingBoundary, type TracingBoundary } from "./observability/tracing";
import type { ObjectStore, ObjectStoreHealthCheck } from "./modules/logs/objectStore";
import type { LogAnalysisQueue } from "./modules/logs/logAnalysisQueue";
import { registerParameterFileRoutes } from "./modules/parameter-files/routes";
import { parameterObjectWriteCustody } from "./modules/parameter-files/objectWriteCustody";
import { MAX_PARAMETER_SOURCE_BYTES } from "./modules/parameter-files/jsonSource";
import { registerParameterRoutes } from "./modules/parameters/routes";
import { registerParameterDashboardRoutes } from "./modules/parameters/dashboard/routes";
import { registerParameterSpecRoutes } from "./modules/parameter-specs/routes";
import { isRetiredCatalogWriteRoute, registerCatalogLegacyRetirementRoutes } from "./modules/parameter-catalog-api/legacy/routes";
import { registerParameterModuleRoutes } from "./modules/parameter-modules/routes";
import { registerSharedDtsiRoutes } from "./modules/shared-dtsi/routes";
import { sharedDtsiImportLimits } from "./modules/contracts/dtoSchemas/sharedDtsi";
import { dtsSourceCapacity } from "../src/domain/dts/sourceCapacity";
import { configSetPackageLimits } from "./modules/contracts/dtoSchemas/configSetPackage";
import { registerParameterTopologyRoutes } from "./modules/parameter-topology/routes";
import { registerCatalogProjectValueConsumerRoutes } from "./modules/parameter-bindings/catalogProjectValueRoutes";
import { registerDtsReloadRoutes } from "./modules/dts-reload/routes";
import { createTrustedRefusalAuditSink, type TrustedRefusalAuditSink } from "./modules/audit/trustedRefusalSink";
import { createUserInvocation } from "./modules/auth/trustedInvocation";
import { registerProductFeedbackRoutes } from "./modules/product-feedback/routes";
import { registerUserRoutes } from "./modules/users/routes";
import { registerWorkflowPublicationRoutes } from "./modules/workflow-publication/routes";
import { registerParameterCatalogApi } from "./modules/parameter-catalog-api/productionWire";
import { createHttpServer, DEFAULT_MAX_REQUEST_BODY_BYTES } from "./shared/http/server";
import { dtsProcessLane, type createDtsProcess } from "./shared/http/dtsProcess";
import { DEBUG_CATALOG_MAX_DOCUMENT_BYTES } from "./modules/debugging/schemas";
import { createRouter, type HttpMethod, type RouteRequest } from "./shared/http/router";
import { isRootDatabase, type Database } from "./shared/database/client";
import type { ServerEnv } from "./config/env";
import { loadLogBundleLimits } from "./config/env";
import { getSourceSnapshotLimits } from "./modules/logs/sourceArchive";
import { analysisCaseArchiveLimits } from "./modules/logs/analysisCaseArchive";
import { ApiError } from "./shared/http/errors";
import { requireActiveOrganization } from "./modules/auth/organizationLifecycle";
import type { JsonWebKey } from "node:crypto";

type LocalAuthService = ReturnType<typeof createLocalAuthService>;

function requireIntegrationRouteAccess(method: HttpMethod, pattern: string | undefined, authorization: RouteRequest["headers"]["authorization"]) {
  if (isIntegrationAuthorization(authorization) && !allowsIntegrationPrincipal(method, pattern)) {
    throw new ApiError("FORBIDDEN", "Integration credentials cannot access this route.");
  }
}

async function getCurrentAuthContext(options: { db?: Database }, request: RouteRequest) {
  const userId = request.headers["x-wiseeff-user"]?.toString() ?? developmentAuthContext.user.id;
  return options.db ? getAuthContext(options.db, userId) : developmentAuthContext;
}

function createEnvLocalAuthService(db: Database, env?: PilotReadinessEnv & Partial<ServerEnv>) {
  if (env?.AUTH_PROVIDER !== "local") {
    return undefined;
  }

  return createLocalAuthService(db, {
    selfRegisterEnabled: env.AUTH_LOCAL_SELF_REGISTER,
    registrationOrganizationId: env.AUTH_LOCAL_REGISTRATION_ORGANIZATION_ID,
    attemptLimiter: createAuthAttemptLimiter({
      maxAttempts: env.AUTH_LOCAL_AUTH_MAX_ATTEMPTS,
      windowMs: env.AUTH_LOCAL_AUTH_WINDOW_MS
    })
  });
}

type DeviceBridgeEnv = Pick<
  ServerEnv,
  | "DEVICE_BRIDGE_ARTIFACT_ROOT"
  | "DEVICE_BRIDGE_TOOL_ARTIFACT_ROOT"
  | "DEVICE_BRIDGE_PAIRING_TTL_SECONDS"
  | "DEVICE_BRIDGE_TOKEN_TTL_DAYS"
  | "DEVICE_BRIDGE_WS_PATH"
>;

export type WiseEffServerOptions = {
  sessionProbeDb?: Database;
  dtsProcess?: ReturnType<typeof createDtsProcess>;
  agentCheckpointer?: XiaozeCheckpointer;
  db?: Database;
  /** Optional server-owned DTS refusal writer when the supplied DB is not the pool root. */
  dtsReloadRefusalAuditSink?: TrustedRefusalAuditSink;
  objectStore?: ObjectStore;
  catalogArchiveStore?: ArchiveObjectStore;
  catalogArchiveKey?: Buffer;
  objectStoreHealth?: ObjectStoreHealthCheck;
  logAnalysisQueue?: LogAnalysisQueue;
  logAnalyzer?: import("./modules/logs/analyzer").LogAnalysisAdapter;
  debugGateway?: DebugDeviceGateway;
  debugGatewayRegistry?: DebugDeviceGatewayRegistry;
  durableQueue?: DurableQueueHealthCheck;
  env?: PilotReadinessEnv & Partial<DeviceBridgeEnv> & Partial<ServerEnv>;
  auth?: { mode: "development" | "production"; verifier?: TokenVerifier };
  localAuthService?: LocalAuthService;
  tracing?: Pick<TracingBoundary, "withSpan">;
  metrics?: MetricsRegistry;
  deviceBridge?: DeviceBridgeRuntimeOptions;
  /** Embedding seam for knowledge retrieval and Xiaoze knowledge tools; absent means FTS-only. */
  knowledgeEmbeddingClient?: KnowledgeEmbeddingClient;
  /** Domain result-webhook governance context (P3b): test-delivery sender + SSRF dev flag. */
  logWebhooks?: LogWebhookRouteContext;
};

/**
 * Build the fully-registered WiseEff router without binding it to an HTTP server.
 * This is the single place every module registers routes, so contract parity
 * checks can enumerate the real registration via `router.listRoutes()`.
 */
export function buildWiseEffRouter(options: WiseEffServerOptions = {}) {
  const router = createRouter();
  const agentCheckpointer = options.agentCheckpointer ?? resolveXiaozeCheckpointerFromEnv(options.env ?? {});
  const handle = router.handle;
  router.handle = async (request) => {
    const pattern = router.matchRoutePattern(request.method, request.path);
    requireIntegrationRouteAccess(request.method, pattern, request.headers.authorization);
    const lane = options.dtsProcess && dtsProcessLane(request.method, pattern, request.headers["x-wiseeff-cached-only"]);
    if (lane && options.dtsProcess) {
      // Authenticate before admission. The worker runs this same router without
      // delegation, revalidating the credential and organization after queueing.
      await authResolver(request);
      return options.dtsProcess.run(lane, request);
    }
    if (options.db && pattern && request.method !== "GET" && !isIntegrationAuthorization(request.headers.authorization)
      && !isRetiredCatalogWriteRoute(request.method, pattern)
      && !pattern.startsWith("/api/v1/auth/") && !pattern.startsWith("/api/v1/me/") && pattern !== "/api/v1/me"
      && !pattern.startsWith("/api/v1/notifications/") && !pattern.startsWith("/api/v1/platform/")
      && pattern !== "/api/v1/device-bridges/pair"
      && pattern !== "/api/v1/organization/operating-scope" && !pattern.includes("/handovers/") && !pattern.includes("/project-handovers/")) {
      if (pattern === "/api/v1/users/imports") return handle(request);
      const actor = await authResolver(request);
      const requested = request.query.organizationId;
      if (requested !== undefined && (typeof requested !== "string" || !requested.trim())) throw new ApiError("VALIDATION_FAILED", "Invalid operating Organization.");
      const organizationId = typeof requested === "string" ? requested : actor.organization.id;
      if (organizationId !== actor.organization.id && !actor.roles.some(role => role.projectId === null && role.roleId === "platform-admin")) throw new ApiError("FORBIDDEN", "Cannot operate in this Organization.");
      if (organizationId !== actor.organization.id) await requireActiveOrganization(options.db, organizationId);
      else if (actor.organization.status === "suspended") throw new ApiError("FORBIDDEN", "组织已停用，当前仅可查看。请联系平台管理员恢复组织。", { reason: "organization-suspended", organizationId });
    }
    return handle(request);
  };
  const metrics = options.metrics ?? createMetricsRegistry({ serviceName: "wiseeff-api" });
  const tracing = options.tracing ?? defaultTracingBoundary;
  const localAuthService = options.env?.AUTH_PROVIDER && options.env.AUTH_PROVIDER !== "local" ? undefined
    : options.localAuthService ?? (options.db ? createEnvLocalAuthService(options.db, options.env) : undefined);
  const authenticationProvider = options.auth?.mode === "production" ? options.env?.AUTH_PROVIDER : undefined;
  const authResolver = createAuthContextResolver({
    mode: options.auth?.mode ?? "development",
    verifier: options.auth?.verifier,
    db: options.db,
    localAuthResolver: localAuthService?.resolveSession,
    developmentAuthContext,
    getDevelopmentAuthContext: (request) => getCurrentAuthContext(options, request as RouteRequest)
  });

  registerCatalogLegacyRetirementRoutes(router, options.db && isRootDatabase(options.db) ? {
    resolveInvocation: async (request) => createUserInvocation(await authResolver(request)),
    refusalAuditSink: createTrustedRefusalAuditSink(options.db),
  } : undefined);

  registerOperationsRoutes(router, {
    db: options.db,
    objectStore: options.objectStoreHealth,
    debugGateway: options.debugGateway,
    debugGatewayRegistry: options.debugGatewayRegistry,
    durableQueue: options.durableQueue,
    env: options.env,
    getCurrentAuthContext: authResolver
  });

  registerAuthRoutes(router, {
    db: options.db,
    getCurrentAuthContext: authResolver,
    getSessionProbeContext: options.sessionProbeDb && options.auth?.mode === "production" && !options.localAuthService
      ? createAuthContextResolver({
          mode: "production",
          verifier: options.auth.verifier,
          db: options.sessionProbeDb,
          localAuthResolver: createEnvLocalAuthService(options.sessionProbeDb, options.env)?.resolveSession
        }) : authResolver,
    localAuthService,
    localUserImportEnabled: Boolean(options.db) && authenticationProvider === "local",
    authPublicConfig: localAuthService
      ? () => localAuthService.getPublicConfig()
      : () => {
          const provider = options.env?.AUTH_PROVIDER;
          return {
            provider: provider === "oidc" || provider === "hmac" ? provider : "development",
            selfRegisterEnabled: false as const,
            hasLocalAdmin: true,
            evaluationOrganizationName: null,
            ...(provider === "oidc" && options.env?.AUTH_OIDC_ISSUER ? { oidcIssuer: normalizeOidcIssuer(options.env.AUTH_OIDC_ISSUER) } : {})
          };
        }
  });
  registerAuditRoutes(router, {
    db: options.db,
    getCurrentAuthContext: authResolver
  });
  registerWorkflowPublicationRoutes(router, {
    db: options.db,
    getCurrentAuthContext: authResolver
  });
  registerNotificationRoutes(router, {
    db: options.db,
    getCurrentAuthContext: authResolver
  });
  registerUserRoutes(router, {
    db: options.db,
    objectStore: options.objectStore,
    catalogArchiveStore: options.catalogArchiveStore,
    catalogArchiveKey: options.catalogArchiveKey,
    agentCheckpointer,
    selfRegisterEnabled: options.env?.AUTH_LOCAL_SELF_REGISTER,
    registrationOrganizationId: options.env?.AUTH_LOCAL_REGISTRATION_ORGANIZATION_ID,
    localInvitationsEnabled: Boolean(localAuthService) && (options.env?.AUTH_PROVIDER === undefined || options.env.AUTH_PROVIDER === "local"),
    bridgeConnectionPool: options.deviceBridge?.connectionPool,
    authenticationProvider,
    oidcIssuer: options.env?.AUTH_PROVIDER === "oidc" ? options.env.AUTH_OIDC_ISSUER : undefined,
    getCurrentAuthContext: authResolver
  });
  const parameterObjectStore = options.db && options.objectStore ? parameterObjectWriteCustody(options.db, options.objectStore) : options.objectStore;
  registerCatalogProjectValueConsumerRoutes(router, {
    db: options.db,
    objectStore: parameterObjectStore,
    getCurrentAuthContext: authResolver
  });
  registerParameterRoutes(router, {
    db: options.db,
    objectStore: parameterObjectStore,
    getCurrentAuthContext: authResolver
  });
  registerParameterFileRoutes(router, {
    db: options.db,
    objectStore: parameterObjectStore,
    getCurrentAuthContext: authResolver
  });
  registerParameterSpecRoutes(router, {
    db: options.db,
    getCurrentAuthContext: authResolver
  });
  registerParameterModuleRoutes(router, {
    db: options.db,
    getCurrentAuthContext: authResolver
  });
  registerSharedDtsiRoutes(router, { db: options.db, objectStore: options.objectStore, getCurrentAuthContext: authResolver });
  registerParameterTopologyRoutes(router, {
    db: options.db,
    objectStore: parameterObjectStore,
    getCurrentAuthContext: authResolver
  });
  registerParameterDashboardRoutes(router, {
    db: options.db,
    getCurrentAuthContext: authResolver
  });
  registerLogRoutes(router, {
    db: options.db,
    objectStore: options.objectStore,
    logAnalysisQueue: options.logAnalysisQueue,
    analyzer: options.logAnalyzer,
    webhooks: options.logWebhooks,
    skillBudgetCaps: {
      stepBudget: options.env?.LOG_ANALYSIS_MAX_STEPS ?? 20,
      tokenBudget: options.env?.LOG_ANALYSIS_TOKEN_BUDGET ?? 512_000
    },
    getIntegrationPrincipal: (request) => {
      if (!options.db) throw new ApiError("UNAUTHENTICATED", "Integration credential authentication requires a database.");
      return resolveIntegrationCredential(options.db, request.headers.authorization);
    },
    getCurrentAuthContext: authResolver
  });
  registerProductFeedbackRoutes(router, {
    db: options.db,
    objectStore: options.objectStore,
    getCurrentAuthContext: authResolver
  });
  registerKnowledgeRoutes(router, {
    db: options.db,
    objectStore: options.objectStore,
    knowledgeEmbeddingClient: options.knowledgeEmbeddingClient,
    getCurrentAuthContext: authResolver
  });
  registerDtsReloadRoutes(router, {
    db: options.db,
    refusalAuditSink: options.dtsReloadRefusalAuditSink,
    objectStore: options.objectStore,
    ...(options.deviceBridge?.rpcClient ? { bridgeRpcClient: options.deviceBridge.rpcClient } : {}),
    ...(options.deviceBridge?.connectionPool ? { bridgeConnectionPool: options.deviceBridge.connectionPool } : {}),
    ...(options.deviceBridge?.artifactRoot || options.env?.DEVICE_BRIDGE_ARTIFACT_ROOT
      ? {
          bridgeArtifactRoot:
            options.deviceBridge?.artifactRoot ?? options.env?.DEVICE_BRIDGE_ARTIFACT_ROOT
        }
      : {}),
    getCurrentAuthContext: authResolver
  });
  registerJobRoutes(router, {
    db: options.db,
    getCurrentAuthContext: authResolver
  });
  registerDebuggingRoutes(router, {
    db: options.db,
    debugGateway: options.debugGateway,
    debugGatewayRegistry: options.debugGatewayRegistry,
    debugGatewayMode: options.env?.DEBUG_DEVICE_GATEWAY_MODE,
    metrics,
    tracing,
    ...(options.deviceBridge?.connectionPool ? { bridgeConnectionPool: options.deviceBridge.connectionPool } : {}),
    ...(options.deviceBridge?.rpcClient ? { bridgeRpcClient: options.deviceBridge.rpcClient } : {}),
    getCurrentAuthContext: authResolver
  });
  registerDeviceBridgeRoutes(router, buildDeviceBridgeRouteOptions(options, authResolver));
  registerDeviceBridgeDownloadRoutes(router, {
    artifactRoot: options.deviceBridge?.artifactRoot ?? options.env?.DEVICE_BRIDGE_ARTIFACT_ROOT,
    toolArtifactRoot: options.deviceBridge?.toolArtifactRoot ?? options.env?.DEVICE_BRIDGE_TOOL_ARTIFACT_ROOT
  });
  registerXiaozeRoutes(router, {
    db: options.db,
    checkpointer: agentCheckpointer,
    env: options.env as ServerEnv | undefined,
    objectStore: options.objectStore,
    knowledgeEmbeddingClient: options.knowledgeEmbeddingClient,
    getCurrentAuthContext: authResolver
  });
  registerParameterCatalogApi(router, {
    db: options.db,
    objectStore: options.objectStore,
    catalogArchiveStore: options.catalogArchiveStore,
    catalogArchiveKey: options.catalogArchiveKey,
    resolveAuth: authResolver,
    catalogPublication: {
      env: process.env,
    },
  });

  router.get("/metrics", async () => {
    const readyHealth = await buildReadyHealth({
      db: options.db,
      objectStore: options.objectStoreHealth,
      includeWorkerQueue: true,
      includeNotificationOutbox: options.env?.NOTIFICATION_WORKER_ENABLED === true,
      durableQueue: options.durableQueue,
      env: options.env,
      catalogPublication: { env: process.env },
    });
    const readiness = readyHealth.body.status === "ready" ? "ready" : "not_ready";
    metrics.setReadinessStatus(readiness);
    metrics.setDependencyHealth({ dependency: "database", ok: readyHealth.body.dependencies.database.ok });
    metrics.setDependencyHealth({ dependency: "objectStore", ok: readyHealth.body.dependencies.objectStore.ok });
    if (readyHealth.body.dependencies.xiaozeLlm) {
      metrics.setXiaozeLlmHealth({ ok: readyHealth.body.dependencies.xiaozeLlm.ok });
    }
    if (readyHealth.body.dependencies.logAnalysisLlm) {
      metrics.setDependencyHealth({ dependency: "logAnalysisLlm", ok: readyHealth.body.dependencies.logAnalysisLlm.ok });
    }
    if (readyHealth.body.dependencies.workerQueue) {
      metrics.setQueueStats({
        queue: "log-analysis",
        queued: readyHealth.body.dependencies.workerQueue.queued,
        processing: readyHealth.body.dependencies.workerQueue.processing,
        deadLettered: readyHealth.body.dependencies.workerQueue.deadLettered,
        oldestQueuedAgeMs: readyHealth.body.dependencies.workerQueue.oldestQueuedAgeMs
      });
    }
    if (readyHealth.body.dependencies.notificationOutbox) {
      metrics.setQueueStats({
        queue: "notification-outbox",
        queued: readyHealth.body.dependencies.notificationOutbox.queued,
        processing: readyHealth.body.dependencies.notificationOutbox.processing,
        deadLettered: readyHealth.body.dependencies.notificationOutbox.deadLettered,
        oldestQueuedAgeMs: readyHealth.body.dependencies.notificationOutbox.oldestQueuedAgeMs
      });
    }
    const dtsToolchain = readyHealth.body.dependencies.dtsToolchain;
    if (dtsToolchain) {
      metrics.setDtsToolchainReady({
        ok: dtsToolchain.ok,
        dtcVersion: typeof dtsToolchain.details?.dtc === "string" ? dtsToolchain.details.dtc : undefined,
        fdtoverlayVersion:
          typeof dtsToolchain.details?.fdtoverlay === "string" ? dtsToolchain.details.fdtoverlay : undefined,
        dtschemaVersion:
          typeof dtsToolchain.details?.dtschema === "string" ? dtsToolchain.details.dtschema : undefined
      });
    }
    await refreshParameterTopologyMetrics(options.db, metrics);

    return {
      status: 200,
      text: metrics.renderPrometheus(),
      contentType: "text/plain; version=0.0.4; charset=utf-8"
    };
  });

  return { router, metrics, tracing };
}

const sourceImportRoutes = new Set([
  "POST /api/v1/projects/:projectId/config-set-import/preview",
  "POST /api/v1/projects/:projectId/config-set-import/apply",
  "PUT /api/v1/projects/:projectId/config-sets/:configSetId/project-sources",
  "POST /api/v1/projects/:projectId/config-sets/:configSetId/project-sources/archive-preview",
  "POST /api/v2/shared-dtsi",
  "POST /api/v2/shared-dtsi/import-preview",
  "PUT /api/v2/shared-dtsi/:resourceId/draft",
  "POST /api/v2/shared-dtsi/:resourceId/draft",
  "POST /api/v2/shared-dtsi/:resourceId/publications"
]);

export function createWiseEffServer(options: WiseEffServerOptions = {}) {
  const { router, metrics, tracing } = buildWiseEffRouter(options);
  let imports = 0;
  return attachDeviceBridgeServer(
    createHttpServer(router, { metrics, tracing, maxBodyBytes: resolveRouteBodyLimit,
      beforeBody: ({ method, routePattern, headers }) => {
        requireIntegrationRouteAccess(method, routePattern, headers.authorization);
        if (!sourceImportRoutes.has(`${method} ${routePattern}`)) return;
        // Bound both upload buffers and the outer transaction plus object custody connections.
        if (imports >= 2) throw new ApiError("RATE_LIMITED", "源码导入繁忙，请稍后重试。", { reason: "source-import-busy" });
        imports++;
        return () => { imports--; };
      } }),
    options
  );
}

/**
 * The debug-node catalog transfer and canonical manual sync preparation routes carry
 * bounded source bytes inside JSON envelopes. Other routes keep the default transport bound.
 */
/** Transport headroom over the 20 MiB document contract: JSON envelope and formatting. */
export const DEBUG_CATALOG_HTTP_BODY_LIMIT_BYTES = DEBUG_CATALOG_MAX_DOCUMENT_BYTES + 2 * 1024 * 1024;
/** Encoded 2 MiB source plus bounded JSON field and proof-token headroom. */
export const CANONICAL_MANUAL_SYNC_HTTP_BODY_LIMIT_BYTES =
  4 * Math.ceil(MAX_PARAMETER_SOURCE_BYTES / 3) + 64 * 1024;
export const LOG_PARSE_TEST_HTTP_BODY_LIMIT_BYTES = 8 * 1024 * 1024;
/** Bounded UTF-8 heads, four bytes per path unit, JSON delimiters and 1 KiB envelope. Escapes count toward the cap. */
export const LOG_RECOMMENDATION_HTTP_BODY_LIMIT_BYTES = recommendationLimits.files *
  (recommendationLimits.headLines * (recommendationLimits.lineBytes + 3) + recommendationLimits.pathChars * 4 + 32) + 1024;
/** Draft configuration only; signal previews load the stored sample on the server. */
export const LOG_SIGNAL_PREVIEW_HTTP_BODY_LIMIT_BYTES = 512 * 1024;
// Six bytes per UTF-16 unit covers JSON escaping, plus row envelopes and 1 KiB whitespace.
export const LOG_FILE_PREVIEW_HTTP_BODY_LIMIT_BYTES =
  MAX_SKILL_FILE_GLOBS * (6 * (MAX_FILE_GLOB_LENGTH + MAX_FILE_ROLE_LENGTH) + 32) + 1024;

/** A 1 MiB sample can expand sixfold in JSON; retain headroom for unsaved rules. */
export const LOG_SKILL_PREVIEW_HTTP_BODY_LIMIT_BYTES = 16 * 1024 * 1024;

export function resolveRouteBodyLimit({ method, path, contentType }: { method: string; path: string; contentType?: string }) {
  if (method === "POST" && /^\/+api\/+v1\/+projects\/+[^/]+\/+config-sets\/+[^/]+\/+initial-configuration\/+source\/*$/u.test(path)) {
    // JSON can escape each source byte as six ASCII characters.
    return 6 * MAX_PARAMETER_SOURCE_BYTES + 64 * 1024;
  }
  if (method === "PUT" && /^\/+api\/+v1\/+projects\/+[^/]+\/+config-sets\/+[^/]+\/+initial-configuration\/+shared-pins\/*$/u.test(path)) {
    return 64 * 1024;
  }
  if (method === "POST" && /^\/+api\/+v1\/+users\/+imports(?:\/+preview)?\/*$/u.test(path)) return 4 * 1024 * 1024;
  if (method === "POST" && /^\/+api\/+v2\/+organizations\/+[^/]+\/+module-structure\/+(?:previews|applies)\/*$/.test(path)) {
    // A 4 MiB document plus bounded conflict choices and the confirmation envelope.
    return 8 * 1024 * 1024;
  }
  // A JSON-escaped 2 MiB config.dts, its build settings and up to 32 shared pins.
  if ((method === "POST" && /^\/+api\/+v2\/+dts-platform-versions\/*$/u.test(path))
    || (method === "PUT" && /^\/+api\/+v2\/+dts-platforms\/+draft\/*$/u.test(path))) return 6 * sharedDtsiImportLimits.maxFileBytes + 128 * 1024;
  if ((method === "DELETE" && /^\/+api\/+v2\/+dts-platforms\/+draft\/*$/u.test(path))
    || (method === "POST" && /^\/+api\/+v2\/+dts-platforms\/+draft\/+publications\/*$/u.test(path))) return 4 * 1024;
  if (method === "PUT" && /^\/+api\/+v1\/+projects\/+[^/]+\/+config-sets\/+[^/]+\/+project-sources\/*$/u.test(path))
    return dtsSourceCapacity.maxTotalBytes * 2 + 4 * 1024 * 1024;
  if (method === "POST" && /^\/+api\/+v1\/+projects\/+[^/]+\/+config-sets\/+[^/]+\/+project-sources\/+archive-preview\/*$/u.test(path))
    return Math.ceil(configSetPackageLimits.maxArchiveBytes / 3) * 4 + 64 * 1024;
  // The ZIP is base64 encoded in a small JSON envelope.
  if (method === "POST" && /^\/+api\/+v2\/+shared-dtsi\/+import-preview\/*$/u.test(path)) return Math.ceil(sharedDtsiImportLimits.maxArchiveBytes / 3) * 4 + 64 * 1024;
  // Base64 of a bounded 17 MiB ZIP plus the name, ownership choice and confirmation.
  if (method === "POST" && /^\/+api\/+v1\/+projects\/+[^/]+\/+config-set-import\/+(?:preview|apply)\/*$/u.test(path)) return 24 * 1024 * 1024;
  // Allow JSON escaping of the bounded 16 MiB set plus the selected legacy member alias.
  if (["POST","PUT"].includes(method) && /^\/+api\/+v2\/+shared-dtsi(?:\/+[^/]+\/+draft)?\/*$/u.test(path)) return 112 * 1024 * 1024;
  if (method === "POST" && /^\/+api\/+v1\/+log-skills\/+recommend\/*$/.test(path)) {
    return LOG_RECOMMENDATION_HTTP_BODY_LIMIT_BYTES;
  }
  if (method === "POST" && /^\/+api\/+v1\/+log-skills\/+[^/]+\/+files\/+preview\/*$/.test(path)) {
    return LOG_FILE_PREVIEW_HTTP_BODY_LIMIT_BYTES;
  }
  if (method === "POST" && /^\/+api\/+v1\/+log-skills\/+import\/*$/.test(path)) {
    if (contentType !== undefined && contentType !== "multipart/form-data") throw new ApiError("VALIDATION_FAILED", "Skill imports require multipart/form-data.");
    return analysisCaseArchiveLimits.maxCompressedBytes + 64 * 1024;
  }
  if (method === "POST" && /^\/+api\/+v1\/+log-skills\/+[^/]+\/+(?:parse|extractor|format)-preview\/*$/.test(path)) {
    return LOG_SKILL_PREVIEW_HTTP_BODY_LIMIT_BYTES;
  }
  if (method === "POST" && /^\/+api\/+v1\/+log-skills\/+[^/]+\/+parse-tests\/*$/.test(path)) {
    return LOG_PARSE_TEST_HTTP_BODY_LIMIT_BYTES;
  }
  if (method === "POST" && /^\/+api\/+v1\/+log-skills\/+[^/]+\/+signals-preview\/*$/.test(path)) {
    return LOG_SIGNAL_PREVIEW_HTTP_BODY_LIMIT_BYTES;
  }
  if (method === "POST" && /^\/+api\/+v1\/+log-skills\/+[^/]+\/+analysis-cases\/+import\/*$/.test(path)) {
    if (contentType !== undefined && contentType !== "multipart/form-data") throw new ApiError("VALIDATION_FAILED", "Case imports require multipart/form-data.");
    return analysisCaseArchiveLimits.maxCompressedBytes + 64 * 1024;
  }
  if (method === "POST" && /^\/+api\/+v1\/+log-skills\/+[^/]+\/+analysis-cases\/*$/.test(path)) {
    return Math.ceil(analysisCaseArchiveLimits.maxCaseBytes * 4 / 3) + 2 * 1024 * 1024;
  }
  if (method === "PATCH" && /^\/+api\/+v1\/+log-skills\/+[^/]+\/+analysis-cases\/+[^/]+\/*$/.test(path)) {
    return 2 * 1024 * 1024;
  }
  if (method === "PUT" && /^\/+api\/+v1\/+log-skills\/+[^/]+\/+sample\/*$/.test(path)) {
    // Base64 of one 2 MiB sample plus a bounded JSON envelope.
    return MAX_LOG_SKILL_SAMPLE_BASE64_LENGTH + 64 * 1024;
  }
  if (method === "POST" && /^\/+api\/+v1\/+log-skills\/+[^/]+\/+source-snapshots\/*$/.test(path)) {
    if (contentType !== undefined && contentType !== "multipart/form-data") throw new ApiError("VALIDATION_FAILED", "Source uploads require multipart/form-data.");
    return getSourceSnapshotLimits().maxCompressedBytes + 64 * 1024;
  }
  if (method === "POST" && /^\/+api\/+v1\/+log-files\/*$/.test(path)) {
    // Bound collection too: allow JSON base64 expansion and multipart headers.
    const compressed = loadLogBundleLimits().maxCompressedBytes;
    if (contentType === "multipart/form-data") return compressed + 4 * 1024 * 1024;
    const cap = contentType !== undefined && contentType !== "multipart/form-data" ? Math.min(compressed, MAX_LOG_JSON_UPLOAD_BYTES) : compressed;
    return Math.ceil(cap * 4 / 3) + 4 * 1024 * 1024;
  }
  if (
    method === "POST" &&
    (path === "/api/v1/debugging/admin/catalog/import" || path === "/api/v1/debugging/admin/catalog/import-preview")
  ) {
    return DEBUG_CATALOG_HTTP_BODY_LIMIT_BYTES;
  }
  // Router path matching ignores empty segments from repeated or trailing slashes.
  if (method === "POST" &&
    /^\/+api\/+v1\/+projects\/+[^/]+\/+parameter-files\/+[^/]+\/+source-manual-sync\/+prepare\/*$/.test(path)) {
    return CANONICAL_MANUAL_SYNC_HTTP_BODY_LIMIT_BYTES;
  }
  return DEFAULT_MAX_REQUEST_BODY_BYTES;
}

async function refreshParameterTopologyMetrics(db: Database | undefined, metrics: MetricsRegistry) {
  if (!db) {
    metrics.setIdentityMappingBacklog(0);
    metrics.setParameterSpecReviewBacklog(0);
    metrics.setParameterIdentityMigrationComplete(false);
    metrics.setParameterIdentityCutoverStatus("not_started");
    return;
  }

  try {
    const [mapping, reviews, migration, cutover] = await Promise.all([
      db.query<{ c: string }>(`select count(*)::text as c from identity_mapping_tasks where status = 'open'`),
      db.query<{ c: string }>(`select count(*)::text as c from parameter_spec_review_tasks where status = 'open'`),
      db.query<{ c: string }>(
        `select count(*)::text as c from parameter_identity_migration_runs where status = 'finalized'`
      ),
      db.query<{ c: string }>(`select count(*)::text as c from parameter_identity_cutovers`)
    ]);

    metrics.setIdentityMappingBacklog(Number(mapping.rows[0]?.c ?? 0));
    metrics.setParameterSpecReviewBacklog(Number(reviews.rows[0]?.c ?? 0));
    const migrationComplete = Number(migration.rows[0]?.c ?? 0) > 0;
    const cutoverComplete = Number(cutover.rows[0]?.c ?? 0) > 0;
    metrics.setParameterIdentityMigrationComplete(migrationComplete);
    metrics.setParameterIdentityCutoverStatus(
      cutoverComplete ? "complete" : migrationComplete ? "in_progress" : "not_started"
    );
  } catch {
    // Additive tables may be absent on older databases; keep scrape healthy.
    metrics.setIdentityMappingBacklog(0);
    metrics.setParameterSpecReviewBacklog(0);
    metrics.setParameterIdentityMigrationComplete(false);
    metrics.setParameterIdentityCutoverStatus("not_started");
  }
}

function buildDeviceBridgeRouteOptions(
  options: {
    db?: Database;
    env?: PilotReadinessEnv & Partial<DeviceBridgeEnv>;
    deviceBridge?: DeviceBridgeRuntimeOptions;
  },
  getCurrentAuthContext: (request: RouteRequest) => Promise<AuthContext> | AuthContext
) {
  const runtime = resolveDeviceBridgeRuntime(options);
  if (!runtime) {
    return {
      db: options.db,
      getCurrentAuthContext,
      connectionPool: options.deviceBridge?.connectionPool
    };
  }

  return {
    db: options.db,
    getCurrentAuthContext,
    connectionPool: options.deviceBridge?.connectionPool,
    pairingService: runtime.pairingService,
    loadReleaseManifest: runtime.loadReleaseManifest,
    loadToolReleaseManifest: runtime.loadToolReleaseManifest
  };
}

type DeviceBridgeRuntimeOptions = {
  artifactRoot?: string;
  toolArtifactRoot?: string;
  pairingTtlMs?: number;
  tokenTtlDays?: number;
  wsPath?: string;
  wsHandler?: DeviceBridgeWsHandler;
  connectionPool?: ReturnType<typeof createBridgeConnectionPool>;
  rpcClient?: Pick<BridgeRpcClient, "call">;
};

function resolveDeviceBridgeRuntime(options: {
  db?: Database;
  env?: PilotReadinessEnv & Partial<DeviceBridgeEnv>;
  deviceBridge?: DeviceBridgeRuntimeOptions;
}) {
  const artifactRoot = options.deviceBridge?.artifactRoot ?? options.env?.DEVICE_BRIDGE_ARTIFACT_ROOT;
  const toolArtifactRoot = options.deviceBridge?.toolArtifactRoot ?? options.env?.DEVICE_BRIDGE_TOOL_ARTIFACT_ROOT;
  if (!artifactRoot && !toolArtifactRoot) {
    return undefined;
  }

  const loadReleaseManifest = artifactRoot ? () => loadLatestBridgeReleaseManifest(artifactRoot) : undefined;
  const loadToolReleaseManifest = toolArtifactRoot
    ? () => loadLatestBridgeToolReleaseManifest(toolArtifactRoot)
    : undefined;

  if (!options.db) {
    return { loadReleaseManifest, loadToolReleaseManifest };
  }

  const repo = createDeviceBridgeRepository(options.db);
  const pairingTtlMs =
    options.deviceBridge?.pairingTtlMs ??
    (options.env?.DEVICE_BRIDGE_PAIRING_TTL_SECONDS !== undefined
      ? options.env.DEVICE_BRIDGE_PAIRING_TTL_SECONDS * 1000
      : undefined);
  const tokenTtlDays = options.deviceBridge?.tokenTtlDays ?? options.env?.DEVICE_BRIDGE_TOKEN_TTL_DAYS;

  return {
    loadReleaseManifest,
    loadToolReleaseManifest,
    pairingService: createPairingService({
      repo,
      db: options.db,
      ...(pairingTtlMs !== undefined ? { pairingTtlMs } : {}),
      ...(tokenTtlDays !== undefined ? { tokenTtlDays } : {})
    }),
    repo,
    wsPath: options.deviceBridge?.wsPath ?? options.env?.DEVICE_BRIDGE_WS_PATH ?? "/api/v1/device-bridges/ws",
    wsHandler:
      options.deviceBridge?.wsHandler ??
      (options.deviceBridge?.connectionPool
        ? createDeviceBridgeWsHandler({
            pool: options.deviceBridge.connectionPool,
            repo
          })
        : undefined)
  };
}

function attachDeviceBridgeServer(
  server: ReturnType<typeof createHttpServer>,
  options: {
    db?: Database;
    env?: PilotReadinessEnv & Partial<DeviceBridgeEnv>;
    deviceBridge?: DeviceBridgeRuntimeOptions;
  }
) {
  const runtime = resolveDeviceBridgeRuntime(options);
  const wsHandler = options.deviceBridge?.wsHandler ?? runtime?.wsHandler;
  const wsPath = options.deviceBridge?.wsPath ?? runtime?.wsPath ?? options.env?.DEVICE_BRIDGE_WS_PATH;

  if (wsHandler && wsPath) {
    attachDeviceBridgeWebSocket(server, { path: wsPath, wsHandler });
  }

  return server;
}

export function createWiseEffServerFromEnv(
  options: {
    dtsProcess?: WiseEffServerOptions["dtsProcess"];
    sessionProbeDb?: Database;
    db?: Database;
    objectStore?: ObjectStore;
    catalogArchiveStore?: ArchiveObjectStore;
    catalogArchiveKey?: Buffer;
    objectStoreHealth?: ObjectStoreHealthCheck;
    logAnalysisQueue?: LogAnalysisQueue;
    logAnalyzer?: import("./modules/logs/analyzer").LogAnalysisAdapter;
    debugGateway?: DebugDeviceGateway;
    debugGatewayRegistry?: DebugDeviceGatewayRegistry;
    durableQueue?: DurableQueueHealthCheck;
    env: ServerEnv;
    authVerifierFactory?: (env: ServerEnv) => TokenVerifier;
    metrics?: MetricsRegistry;
    deviceBridge?: DeviceBridgeRuntimeOptions;
    knowledgeEmbeddingClient?: KnowledgeEmbeddingClient;
    logWebhooks?: LogWebhookRouteContext;
  }
) {
  return createWiseEffServer({
    ...options,
    catalogArchiveStore: options.catalogArchiveStore ?? (options.env.WISEEFF_CATALOG_ARCHIVE_ROOT
      ? createLocalArchiveObjectStore(options.env.WISEEFF_CATALOG_ARCHIVE_ROOT) : undefined),
    catalogArchiveKey: options.catalogArchiveKey ?? (options.env.WISEEFF_CATALOG_ARCHIVE_KEY_HEX
      ? Buffer.from(options.env.WISEEFF_CATALOG_ARCHIVE_KEY_HEX, "hex") : undefined),
    auth: serverAuthFromEnv(options.env, options.authVerifierFactory)
  });
}

export function serverAuthFromEnv(env: ServerEnv, factory?: (env: ServerEnv) => TokenVerifier) {
  const verifier = env.AUTH_MODE === "production" && env.AUTH_PROVIDER !== "local"
    ? factory?.(env) ?? createVerifierFromEnv(env) : undefined;
  return { mode: env.AUTH_MODE, verifier };
}

function createVerifierFromEnv(env: ServerEnv): TokenVerifier {
  if (env.AUTH_PROVIDER === "local") {
    throw new Error("Local auth sessions are resolved through the database.");
  }

  if (env.AUTH_PROVIDER === "hmac") {
    return createTokenVerifier({ issuer: env.AUTH_TOKEN_ISSUER!, secret: env.AUTH_TOKEN_HMAC_SECRET! });
  }

  const issuer = env.AUTH_OIDC_ISSUER!.replace(/\/+$/, "");
  return createOidcVerifier({
    issuer,
    audience: env.AUTH_OIDC_AUDIENCE!,
    discovery: async () => {
      if (env.AUTH_OIDC_JWKS_URI?.trim()) {
        return { jwksUri: env.AUTH_OIDC_JWKS_URI.trim() };
      }

      const response = await fetch(`${issuer}/.well-known/openid-configuration`, { headers: { Accept: "application/json" } });
      if (!response.ok) {
        throw new Error(`OIDC discovery fetch failed with ${response.status}.`);
      }
      const body = (await response.json()) as { jwks_uri?: unknown };
      if (typeof body.jwks_uri !== "string" || !body.jwks_uri.trim()) {
        throw new Error("OIDC discovery document is missing jwks_uri.");
      }
      return { jwksUri: body.jwks_uri };
    },
    fetchJwks: async (jwksUri) => {
      if (!jwksUri) {
        throw new Error("OIDC JWKS URI is required.");
      }
      const response = await fetch(jwksUri, { headers: { Accept: "application/json" } });
      if (!response.ok) {
        throw new Error(`OIDC JWKS fetch failed with ${response.status}.`);
      }
      return (await response.json()) as { keys: JsonWebKey[] };
    }
  });
}
import { MAX_LOG_JSON_UPLOAD_BYTES } from "./modules/logs/bundleIntake";
