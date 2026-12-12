import { loadDotenvFiles } from "./config/loadDotenv";

loadDotenvFiles();
import { createWiseEffServerFromEnv } from "./app";
import { loadServerEnv } from "./config/env";
import { createAdbDebugDeviceGateway } from "./modules/debugging/adbGateway";
import { createDebugDeviceGatewayRegistry } from "./modules/debugging/gatewayRegistry";
import { createHdcDebugDeviceGateway } from "./modules/debugging/hdcGateway";
import { createSimulatorDebugDeviceGateway } from "./modules/debugging/simulator";
import { createBridgeConnectionPool } from "./modules/deviceBridge/connectionPool";
import { createBridgeRpcClient } from "./modules/deviceBridge/rpc";
import { resolveKnowledgeEmbeddingClient } from "./modules/knowledge/indexing/embeddingClient";
import { ensureKnowledgeVectorColumn } from "./modules/knowledge/indexing/vectorEnsure";
import { ensureKnowledgeReferenceSuggestions } from "./modules/knowledge/indexing/referenceSuggestionsEnsure";
import { ensureKnowledgePdfPages } from "./modules/knowledge/pdfPageBackfill";
import { startKnowledgeIndexWorkerLoop } from "./modules/knowledge/indexing/worker";
import { startSourceIndexWorkerLoop } from "./modules/logs/sourceIndexWorker";
import { createLogAnalyzerFromEnv } from "./modules/logs/analyzer/analyzerFromEnv";
import { recoverInterruptedDryRuns } from "./modules/logs/dryRunAdmission";
import { createLogAnalysisQueueRuntime, createLogAnalysisQueueTransport } from "./modules/logs/logAnalysisQueueRuntime";
import { createLogWebhookDeliverer } from "./modules/logs/webhookDelivery";
import { ensureLogWebhookSecretsEncrypted } from "./modules/logs/webhookSecrets";
import { startLogWebhookDeliveryRetentionLoop } from "./modules/logs/webhookRetention";
import { startLogWorkerLoop } from "./modules/logs/worker";
import { configureNotificationDelivery } from "./modules/notifications/delivery";
import {
  createNotificationQueueRuntime,
  createNotificationQueueTransport
} from "./modules/notifications/notificationQueueRuntime";
import { startNotificationOutboxWorkerLoop } from "./modules/notifications/outboxWorker";
import { createMetricsRegistry } from "./observability/metrics";
import { defaultTracingBoundary } from "./observability/tracing";
import { createObjectStoreFromEnv } from "./objectStoreFactory";
import { createPostgresDatabase } from "./shared/database/client";
import { createDtsProcess } from "./shared/http/dtsProcess";
import {
  maybeEnsureLocalPostCutoverOnApiBoot,
  shouldEnsureLocalPostCutoverOnApiBoot
} from "./modules/parameter-topology/localPostCutover";
import { resolveParameterIdentityMode } from "./modules/parameter-kernel/parameterIdentityMode";

const env = loadServerEnv(process.env);
for (const diagnostic of env.XIAOZE_LLM_CONFIG.diagnostics) {
  console.warn(
    `[xiaoze-llm-config] ${diagnostic.code}: ${diagnostic.key} -> ${diagnostic.canonicalKey}`
  );
}
const db = env.DATABASE_URL ? createPostgresDatabase(env.DATABASE_URL, {
  tracing: defaultTracingBoundary, pool: { connectionTimeoutMillis: 10_000 }
}) : undefined;
// Only the session probe may use these connections. Ordinary requests still
// authenticate against the business pool and cannot consume this reserve.
const sessionProbeDb = env.AUTH_MODE === "production" && env.DATABASE_URL
  ? createPostgresDatabase(env.DATABASE_URL, {
      tracing: defaultTracingBoundary,
      pool: { application_name: "wiseeff-session-probe", max: 2, connectionTimeoutMillis: 1_000,
        lock_timeout: 500, statement_timeout: 2_000 }
    }) : undefined;
if (db) await ensureLogWebhookSecretsEncrypted(db);
const objectStore = db ? createObjectStoreFromEnv(env, { tracing: defaultTracingBoundary }) : undefined;
const metrics = createMetricsRegistry({ serviceName: "wiseeff-api" });
const hdcGateway = createHdcDebugDeviceGateway({ timeoutMs: env.HDC_TIMEOUT_MS });
const adbGateway = createAdbDebugDeviceGateway({ timeoutMs: env.ADB_TIMEOUT_MS });
const simulatorGateway = createSimulatorDebugDeviceGateway();
const debugGateway =
  env.DEBUG_DEVICE_GATEWAY_MODE === "hdc"
    ? hdcGateway
    : env.DEBUG_DEVICE_GATEWAY_MODE === "adb"
      ? adbGateway
      : simulatorGateway;
const debugGatewayRegistry = createDebugDeviceGatewayRegistry({
  hdc:
    env.DEBUG_DEVICE_GATEWAY_MODE === "hdc" || env.DEBUG_DEVICE_GATEWAY_MODE === "multi"
      ? hdcGateway
      : env.DEBUG_DEVICE_GATEWAY_MODE === "simulator"
        ? simulatorGateway
        : undefined,
  adb: env.DEBUG_DEVICE_GATEWAY_MODE === "multi" || env.DEBUG_DEVICE_GATEWAY_MODE === "adb" ? adbGateway : undefined
});
const bridgeConnectionPool = createBridgeConnectionPool();
const bridgeRpcClient = createBridgeRpcClient({ pool: bridgeConnectionPool });
const logAnalysisQueueEnv = {
  REDIS_URL: env.REDIS_URL ?? "",
  LOG_ANALYSIS_QUEUE_PREFIX: env.LOG_ANALYSIS_QUEUE_PREFIX,
  LOG_ANALYSIS_QUEUE_ATTEMPTS: env.LOG_ANALYSIS_QUEUE_ATTEMPTS,
  LOG_ANALYSIS_QUEUE_BACKOFF_MS: env.LOG_ANALYSIS_QUEUE_BACKOFF_MS,
  LOG_ANALYSIS_QUEUE_CONCURRENCY: env.LOG_ANALYSIS_QUEUE_CONCURRENCY
};
const knowledgeEmbeddingClient = resolveKnowledgeEmbeddingClient(env);
const logAnalyzer = createLogAnalyzerFromEnv(env, {
  telemetry: {
    recordLlmCall: (input) => metrics.recordLogAnalysisLlmCall(input),
    recordDegraded: (input) => metrics.recordLogAnalysisDegraded(input)
  },
  db,
  embeddingClient: knowledgeEmbeddingClient
});
const logWebhookDeliverer = db
  ? createLogWebhookDeliverer({
      db,
      env: {
        timeoutMs: env.LOG_WEBHOOK_TIMEOUT_MS,
        maxAttempts: env.LOG_WEBHOOK_MAX_ATTEMPTS,
        retryBaseDelayMs: env.LOG_WEBHOOK_RETRY_BASE_DELAY_MS,
        allowInsecureLocal: env.LOG_WEBHOOK_ALLOW_INSECURE_LOCAL
      },
      metrics
    })
  : undefined;
const logAnalysisQueueRuntime =
  env.LOG_ANALYSIS_QUEUE_MODE === "durable" && db && objectStore
    ? env.LOG_WORKER_ENABLED
      ? createLogAnalysisQueueRuntime({
          env: logAnalysisQueueEnv,
          db,
          objectStore,
          maxJobMs: env.LOG_ANALYSIS_JOB_MAX_MS,
          preprocessingMs: env.LOG_ANALYSIS_PREPROCESS_MAX_MS,
          analyzer: logAnalyzer,
          metrics,
          tracing: defaultTracingBoundary,
          webhooks: logWebhookDeliverer
        })
      : createLogAnalysisQueueTransport({ env: logAnalysisQueueEnv })
    : undefined;
const stopLogWorker =
  env.LOG_WORKER_ENABLED && env.LOG_ANALYSIS_QUEUE_MODE === "polling" && db && objectStore
    ? startLogWorkerLoop({
        db, objectStore, analyzer: logAnalyzer, metrics, tracing: defaultTracingBoundary, webhooks: logWebhookDeliverer,
        maxJobMs: env.LOG_ANALYSIS_JOB_MAX_MS,
        preprocessingMs: env.LOG_ANALYSIS_PREPROCESS_MAX_MS
      })
    : undefined;
const stopSourceIndexWorker = env.LOG_WORKER_ENABLED && db && objectStore
  ? startSourceIndexWorkerLoop({ db, objectStore }) : undefined;
// The outbox is polled in both analysis queue modes.
const stopLogWebhookWorker = env.LOG_WORKER_ENABLED ? logWebhookDeliverer?.start() : undefined;
const stopLogWebhookDeliveryRetention =
  env.LOG_WORKER_ENABLED &&
  env.LOG_WEBHOOK_DELIVERY_RETENTION_ENABLED &&
  db &&
  objectStore
    ? startLogWebhookDeliveryRetentionLoop({
        db,
        keepPerDomain: env.LOG_WEBHOOK_DELIVERY_RETENTION_PER_DOMAIN
      })
    : undefined;
// Started in start() after ensureKnowledgeVectorColumn so the worker never
// caches a pre-install "no vector support" detection.
let stopKnowledgeIndexWorker: (() => void) | undefined;
const notificationQueueEnv = {
  REDIS_URL: env.REDIS_URL ?? "",
  NOTIFICATION_QUEUE_PREFIX: env.NOTIFICATION_QUEUE_PREFIX,
  NOTIFICATION_QUEUE_ATTEMPTS: env.NOTIFICATION_QUEUE_ATTEMPTS,
  NOTIFICATION_QUEUE_BACKOFF_MS: env.NOTIFICATION_QUEUE_BACKOFF_MS,
  NOTIFICATION_QUEUE_CONCURRENCY: env.NOTIFICATION_QUEUE_CONCURRENCY
};
const notificationDeliveryMode =
  env.NOTIFICATION_DELIVERY_MODE === "async" && env.NOTIFICATION_WORKER_ENABLED ? "async" : "sync";
const notificationQueueRuntime =
  notificationDeliveryMode === "async" &&
  env.NOTIFICATION_QUEUE_MODE === "durable" &&
  db
    ? env.NOTIFICATION_WORKER_ENABLED
      ? createNotificationQueueRuntime({
          env: notificationQueueEnv,
          db,
          metrics,
          tracing: defaultTracingBoundary
        })
      : createNotificationQueueTransport({ env: notificationQueueEnv })
    : undefined;
const stopNotificationWorker =
  notificationDeliveryMode === "async" &&
  env.NOTIFICATION_WORKER_ENABLED &&
  env.NOTIFICATION_QUEUE_MODE === "polling" &&
  db
    ? startNotificationOutboxWorkerLoop({
        db,
        metrics,
        tracing: defaultTracingBoundary,
        maxAttempts: env.NOTIFICATION_QUEUE_ATTEMPTS,
        retryBaseDelayMs: env.NOTIFICATION_QUEUE_BACKOFF_MS
      })
    : undefined;

if (db) {
  configureNotificationDelivery({
    mode: notificationDeliveryMode,
    queue: notificationQueueRuntime?.queue,
    metrics
  });
}

const dtsProcess = process.env.WISEEFF_API_PROCESS === "1" && env.AUTH_MODE === "production" && db
  ? createDtsProcess() : undefined;
const server = createWiseEffServerFromEnv({
  dtsProcess,
  sessionProbeDb,
  db,
  objectStore,
  objectStoreHealth: objectStore,
  logAnalysisQueue: logAnalysisQueueRuntime?.queue,
  logAnalyzer,
  debugGateway,
  debugGatewayRegistry,
  durableQueue: logAnalysisQueueRuntime?.queue,
  env,
  metrics,
  knowledgeEmbeddingClient,
  deviceBridge: {
    connectionPool: bridgeConnectionPool,
    rpcClient: bridgeRpcClient
  },
  logWebhooks: {
    deliverer: logWebhookDeliverer,
    allowInsecureLocal: env.LOG_WEBHOOK_ALLOW_INSECURE_LOCAL
  }
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;

  await Promise.all([
    stopLogWorker?.(),
    stopSourceIndexWorker?.(),
    stopLogWebhookDeliveryRetention?.(),
    stopLogWebhookWorker?.(),
    stopKnowledgeIndexWorker?.(),
    stopNotificationWorker?.(),
    logAnalysisQueueRuntime?.close().catch((error) => {
      console.error("Failed to close log-analysis durable queue runtime.", error);
    }),
    notificationQueueRuntime?.close().catch((error) => {
      console.error("Failed to close notification durable queue runtime.", error);
    })
  ]);

  server.close(async () => {
    await dtsProcess?.close();
    await sessionProbeDb?.close();
    process.exit(0);
  });
}

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

async function start() {
  if (db) await recoverInterruptedDryRuns(db);
  if (db && shouldEnsureLocalPostCutoverOnApiBoot(process.env)) {
    try {
      const cutover = await maybeEnsureLocalPostCutoverOnApiBoot(db);
      if (cutover.status === "already-complete") {
        console.log("[local-post-cutover] already complete");
      } else if (cutover.status === "applied") {
        console.log(`[local-post-cutover] applied (run ${cutover.migrationRunId})`);
      } else {
        console.log("[local-post-cutover] canonical source plane; legacy finalize skipped");
      }
    } catch (error) {
      console.error("[local-post-cutover] refused to start API:", error);
      process.exit(1);
    }
  }

  if (db) {
    const identityMode = await resolveParameterIdentityMode(db, env);
    console.log(`[parameter-identity] mode: ${identityMode}`);
  }

  if (db) {
    try {
      const vectorEnsure = await ensureKnowledgeVectorColumn(db);
      if (vectorEnsure.outcome === "installed") {
        console.log(
          `[knowledge-vector] embedding column installed (pgvector late install); re-enqueued ${vectorEnsure.enqueued} published entries for re-indexing`
        );
      } else if (vectorEnsure.outcome === "extension-install-failed") {
        console.warn(
          `[knowledge-vector] pgvector is available but could not be installed (${vectorEnsure.reason}); knowledge retrieval stays FTS-only`
        );
      }
      // "extension-unavailable" and "already-present" are the steady states and stay quiet;
      // /knowledge-admin reports the live retrieval mode either way.
    } catch (error) {
      console.error("[knowledge-vector] ensure failed; knowledge retrieval keeps its current mode:", error);
    }
  }

  if (env.KNOWLEDGE_INDEX_WORKER_ENABLED && db) {
    stopKnowledgeIndexWorker = startKnowledgeIndexWorkerLoop({ db, embeddingClient: knowledgeEmbeddingClient });
  }

  server.listen(env.PORT, env.HOST, () => {
    console.log(`WiseEff API listening on http://${env.HOST}:${env.PORT}`);
    if (db) {
      void ensureKnowledgeReferenceSuggestions(db).then(({ enqueued }) => {
        if (enqueued) console.log(`[knowledge-reference-suggestions] backfill scanned ${enqueued} entries`);
      }).catch((error) => {
        console.error("[knowledge-reference-suggestions] startup backfill failed; retry on next startup:", error);
      });
    }
    // Like vector ensure above, this runs on every start. PDF I/O and parsing
    // run in the background after listen so upgrades do not delay readiness.
    if (db && objectStore) {
      void ensureKnowledgePdfPages(db, objectStore)
        .then((result) => {
          if (result.updated || result.failed) console.log("[knowledge-pdf-pages] ensure completed:", result);
        })
        .catch((error) => console.error("[knowledge-pdf-pages] ensure failed; existing indexes retained:", error));
    }
  });
}

void start();
