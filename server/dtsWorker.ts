import { buildWiseEffRouter, serverAuthFromEnv } from "./app";
import { loadServerEnv } from "./config/env";
import { resolveParameterIdentityMode } from "./modules/parameter-kernel/parameterIdentityMode";
import { createObjectStoreFromEnv } from "./objectStoreFactory";
import { defaultTracingBoundary } from "./observability/tracing";
import { createPostgresDatabase } from "./shared/database/client";
import { dtsProcessLane, type DtsReply, type DtsRequest } from "./shared/http/dtsProcess";
import { ApiError, serializeApiError } from "./shared/http/errors";

// Only the API parent starts this entry point. No listener, migrations or service loops.
const env = loadServerEnv(process.env);
if (!process.connected || !process.send || process.env.WISEEFF_API_PROCESS !== "1" ||
    env.AUTH_MODE !== "production" || !env.DATABASE_URL) {
  throw new Error("The DTS worker requires an authenticated API parent and a database.");
}
process.once("disconnect", () => process.exit(0));

const db = createPostgresDatabase(env.DATABASE_URL, {
  tracing: defaultTracingBoundary,
  // Keep spare sessions for out-of-transaction object custody, audit and progress.
  pool: { max: 6, application_name: "wiseeff-dts", connectionTimeoutMillis: 10_000 }
});
// A fork does not inherit the API's process-local identity mode. Resolve it once
// before serving even the first pair of concurrent readiness requests.
const identityMode = await resolveParameterIdentityMode(db, env);
console.log(`[parameter-identity] DTS worker mode: ${identityMode}`);
const objectStore = createObjectStoreFromEnv(env, { tracing: defaultTracingBoundary });
const { router } = buildWiseEffRouter({ env, db, objectStore, auth: serverAuthFromEnv(env) });

async function execute({ id, request }: DtsRequest): Promise<DtsReply> {
  try {
    if (!dtsProcessLane(request.method, router.matchRoutePattern(request.method, request.path))) {
      throw new ApiError("NOT_FOUND", "Unknown DTS operation.");
    }
    const response = await router.handle(request);
    if (!("body" in response)) throw new Error("Expected a JSON configuration response.");
    return { id, status: response.status, headers: response.headers, json: JSON.stringify(response.body) };
  } catch (error) {
    const { error: serialized } = serializeApiError(error, request.requestId);
    if (serialized.code === "INTERNAL_ERROR") {
      console.error(JSON.stringify({ event: "dts-request-error", requestId: request.requestId,
        kind: error instanceof Error ? error.name : "unknown" }));
    }
    return { id, error: serialized };
  }
}

process.on("message", async (message: DtsRequest) => {
  const reply = await execute(message);
  if (process.connected) process.send!(reply, (error: Error | null) => {
    if (error) process.exit(1);
  });
});
