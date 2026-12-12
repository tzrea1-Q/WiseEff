import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { MetricsRegistry } from "../../observability/metrics";
import type { TracingBoundary } from "../../observability/tracing";
import { ApiError, normalizeApiError, serializeApiError } from "./errors";
import type { HttpMethod, RouteRequest, RouteResponse } from "./router";

const allowedCorsOrigins = new Set(["http://127.0.0.1:5173", "http://localhost:5173"]);
const allowedLocalFrontendPorts = { min: 5173, max: 5199 };
const corsMethods = "GET,POST,PUT,PATCH,DELETE,OPTIONS";
const defaultCorsHeaders = "accept,content-type,x-request-id,x-wiseeff-user,x-wiseeff-cached-only";

export type RawBody = {
  kind: "raw";
  contentType: string;
  bytes: Buffer;
};

export type MultipartBody = {
  kind: "multipart";
  fields: Record<string, string>;
  files: Array<{ fieldName: string; fileName: string; contentType: string; bytes: Buffer }>;
};

/**
 * Default body collection bound. It stays unbounded so no existing route gains a new
 * failure mode; routes that declare a contract limit (for example the 20 MiB debug catalog
 * transfer) opt in through `maxBodyBytes`, which rejects an oversized payload with 413
 * during bounded collection instead of after the whole body has been buffered.
 */
export const DEFAULT_MAX_REQUEST_BODY_BYTES = Number.POSITIVE_INFINITY;

async function readRequestBytes(request: IncomingMessage, maxBytes = DEFAULT_MAX_REQUEST_BODY_BYTES) {
  const declared = Number(request.headers["content-length"]);
  if (Number.isSafeInteger(declared) && declared > maxBytes) {
    throw new ApiError("PAYLOAD_TOO_LARGE", `Request body exceeds the ${maxBytes} byte transport limit.`, { maxBytes });
  }
  // Known bounded uploads need one buffer, rather than retaining chunks plus a copy.
  const knownLength = Number.isSafeInteger(declared) && declared >= 0;
  let bytes = knownLength && Number.isFinite(maxBytes)
    ? Buffer.allocUnsafe(declared) : undefined;
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += buffer.length;
    if (length > maxBytes) {
      throw new ApiError("PAYLOAD_TOO_LARGE", `Request body exceeds the ${maxBytes} byte transport limit.`, {
        maxBytes
      });
    }
    // Large bounded chunked uploads switch to one buffer before a final concat
    // could duplicate the complete upload. Small requests keep proportional allocation.
    if (!bytes && Number.isFinite(maxBytes) && length > 8 * 1024 * 1024) {
      bytes = Buffer.allocUnsafe(maxBytes);
      let offset = 0;
      for (const previous of chunks) { previous.copy(bytes, offset); offset += previous.length; }
      chunks.length = 0;
    }
    if (bytes) {
      if (length > bytes.length) throw new ApiError("VALIDATION_FAILED", "Request body exceeds Content-Length.");
      buffer.copy(bytes, length - buffer.length);
    } else chunks.push(buffer);
  }

  if (bytes && knownLength && length !== declared) throw new ApiError("VALIDATION_FAILED", "Incomplete request body.");
  return bytes ? bytes.subarray(0, length) : Buffer.concat(chunks, length);
}

function getContentType(request: IncomingMessage) {
  const contentType = request.headers["content-type"];
  return (Array.isArray(contentType) ? contentType[0] : contentType)?.split(";")[0].trim().toLowerCase() ?? "";
}

function getContentTypeHeader(request: IncomingMessage) {
  const contentType = request.headers["content-type"];
  return Array.isArray(contentType) ? contentType[0] : contentType ?? "";
}

function getMultipartBoundary(contentTypeHeader: string) {
  const match = /(?:^|;)\s*boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentTypeHeader);
  return match?.[1] ?? match?.[2]?.trim();
}

function parsePartHeaders(headerBlock: string) {
  const headers: Record<string, string> = {};
  for (const line of headerBlock.split("\r\n")) {
    const separatorIndex = line.indexOf(":");
    if (separatorIndex === -1) {
      continue;
    }
    headers[line.slice(0, separatorIndex).trim().toLowerCase()] = line.slice(separatorIndex + 1).trim();
  }
  return headers;
}

function parseContentDisposition(value: string | undefined) {
  const disposition: Record<string, string> = {};
  for (const part of value?.split(";") ?? []) {
    const [rawKey, ...rawValueParts] = part.trim().split("=");
    if (!rawKey || rawValueParts.length === 0) {
      continue;
    }
    disposition[rawKey.toLowerCase()] = rawValueParts.join("=").trim().replace(/^"|"$/g, "");
  }
  return disposition;
}

function parseMultipartBody(bytes: Buffer, boundary: string): MultipartBody {
  const fields: Record<string, string> = {};
  const files: MultipartBody["files"] = [];
  const marker = Buffer.from(`\r\n--${boundary}`);
  let start = bytes.indexOf(Buffer.from(`--${boundary}\r\n`));
  if (start < 0) throw new ApiError("VALIDATION_FAILED", "Invalid multipart boundary.");
  start += boundary.length + 4;
  while (start < bytes.length) {
    let end = bytes.indexOf(marker, start);
    while (end >= 0) {
      const suffix = bytes.toString("latin1", end + marker.length, end + marker.length + 2);
      const afterClosing = end + marker.length + 2;
      if (suffix === "\r\n" || suffix === "--" && (afterClosing === bytes.length || bytes.toString("latin1", afterClosing, afterClosing + 2) === "\r\n")) break;
      end = bytes.indexOf(marker, end + marker.length);
    }
    if (end < 0) throw new ApiError("VALIDATION_FAILED", "Incomplete multipart body.");
    const headerEndIndex = bytes.indexOf("\r\n\r\n", start);
    if (headerEndIndex < start || headerEndIndex > end || headerEndIndex - start > 16 * 1024) {
      throw new ApiError("VALIDATION_FAILED", "Invalid multipart headers.");
    }
    const headers = parsePartHeaders(bytes.toString("latin1", start, headerEndIndex));
    const disposition = parseContentDisposition(headers["content-disposition"]);
    const fieldName = disposition.name;
    const contentBytes = bytes.subarray(headerEndIndex + 4, end);
    if (fieldName && disposition.filename !== undefined) {
      files.push({
        fieldName,
        fileName: Buffer.from(disposition.filename, "binary").toString("utf8"),
        contentType: headers["content-type"] ?? "application/octet-stream",
        bytes: contentBytes
      });
    } else if (fieldName) {
      fields[fieldName] = contentBytes.toString("utf8");
    }
    const afterMarker = end + marker.length;
    if (bytes.toString("latin1", afterMarker, afterMarker + 2) === "--") break;
    if (bytes.toString("latin1", afterMarker, afterMarker + 2) !== "\r\n") throw new ApiError("VALIDATION_FAILED", "Invalid multipart delimiter.");
    start = afterMarker + 2;
  }

  return { kind: "multipart", fields, files };
}

async function readBody(request: IncomingMessage, maxBytes = DEFAULT_MAX_REQUEST_BODY_BYTES): Promise<unknown> {
  if (request.method === "GET") {
    return undefined;
  }

  const bytes = await readRequestBytes(request, maxBytes);
  if (bytes.length === 0) {
    return undefined;
  }

  const contentType = getContentType(request);
  if (contentType === "multipart/form-data") {
    const boundary = getMultipartBoundary(getContentTypeHeader(request));
    if (!boundary) {
      throw new ApiError("VALIDATION_FAILED", "Multipart boundary is required.");
    }
    return parseMultipartBody(bytes, boundary);
  }

  if (contentType === "text/plain" || contentType === "text/csv" || contentType === "application/octet-stream") {
    return { kind: "raw", contentType, bytes } satisfies RawBody;
  }

  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new ApiError("VALIDATION_FAILED", "Invalid JSON request body.");
  }
}

function sendJson(response: ServerResponse, status: number, body: unknown) {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify(body));
}

function sendText(response: ServerResponse, status: number, contentType: string, text: string) {
  response.statusCode = status;
  response.setHeader("Content-Type", contentType);
  response.end(text);
}

async function sendSse(response: ServerResponse, events: AsyncIterable<{ event: string; data: unknown }>) {
  response.statusCode = 200;
  response.setHeader("Content-Type", "text/event-stream");
  response.setHeader("Cache-Control", "no-cache");
  response.setHeader("Connection", "keep-alive");

  try {
    for await (const event of events) {
      response.write(`event: ${event.event}\n`);
      response.write(`data: ${JSON.stringify(event.data)}\n\n`);
    }
  } catch (error) {
    response.write("event: error\n");
    response.write(
      `data: ${JSON.stringify({
        code: "INTERNAL_ERROR",
        message: error instanceof Error ? error.message : "Stream failed."
      })}\n\n`
    );
  }

  response.end();
}

function setCorsHeaders(request: IncomingMessage, response: ServerResponse) {
  const origin = request.headers.origin;
  if (!origin || Array.isArray(origin) || !isAllowedCorsOrigin(origin)) {
    return;
  }

  const requestedHeaders = request.headers["access-control-request-headers"];
  response.setHeader("Access-Control-Allow-Origin", origin);
  response.setHeader("Access-Control-Allow-Methods", corsMethods);
  response.setHeader("Access-Control-Expose-Headers", "ETag");
  response.setHeader(
    "Access-Control-Allow-Headers",
    typeof requestedHeaders === "string" && requestedHeaders.trim() ? requestedHeaders : defaultCorsHeaders
  );
  response.setHeader("Access-Control-Max-Age", "600");
  response.setHeader("Vary", "Origin, Access-Control-Request-Headers");
}

function isAllowedCorsOrigin(origin: string) {
  if (allowedCorsOrigins.has(origin)) {
    return true;
  }

  try {
    const url = new URL(origin);
    const port = Number(url.port);
    return (
      url.protocol === "http:" &&
      (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]") &&
      Number.isInteger(port) &&
      port >= allowedLocalFrontendPorts.min &&
      port <= allowedLocalFrontendPorts.max
    );
  } catch {
    return false;
  }
}

function getErrorStatus(error: unknown) {
  error = normalizeApiError(error);
  if (error instanceof Error && "status" in error) {
    const status = Number(error.status);
    if (Number.isFinite(status)) {
      return status;
    }
  }

  return 500;
}

function parseQuery(searchParams: URLSearchParams) {
  const query: Record<string, string | string[]> = {};
  for (const [key, value] of searchParams.entries()) {
    const existing = query[key];
    if (Array.isArray(existing)) {
      query[key] = [...existing, value];
    } else if (existing !== undefined) {
      query[key] = [existing, value];
    } else {
      query[key] = value;
    }
  }
  return query;
}

function clientIpFromRequest(request: IncomingMessage) {
  const forwarded = request.headers["x-forwarded-for"];
  const forwardedValue = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  if (typeof forwardedValue === "string" && forwardedValue.trim()) {
    return forwardedValue.split(",")[0]?.trim() || "unknown";
  }
  return request.socket.remoteAddress?.trim() || "unknown";
}

export function createHttpServer(
  router: { handle(request: RouteRequest): Promise<RouteResponse>; matchRoutePattern?: (method: HttpMethod, path: string) => string | undefined },
  options: {
    metrics?: MetricsRegistry;
    tracing?: Pick<TracingBoundary, "withSpan">;
    /** Reject forbidden routes before content-type validation or request-body collection. */
    beforeBody?: (request: { method: HttpMethod; routePattern: string | undefined; headers: RouteRequest["headers"] }) => void | (() => void);
    /** Per-request body collection bound; returns the default when the route has no declared limit. */
    maxBodyBytes?: (request: { method: string; path: string; contentType?: string }) => number;
  } = {}
) {
  const server = createServer(async (request, response) => {
    const startedAt = Date.now();
    const requestId = request.headers["x-request-id"]?.toString() ?? randomUUID();
    setCorsHeaders(request, response);

    if (request.method === "OPTIONS") {
      response.setHeader("X-Request-Id", requestId);
      response.statusCode = 204;
      response.end();
      return;
    }

    let release: void | (() => void) = undefined;
    try {
      const url = new URL(request.url ?? "/", "http://localhost");
      const method = request.method as HttpMethod;
      const routePattern = router.matchRoutePattern?.(method, url.pathname);
      const route = routePattern ?? url.pathname;
      release = options.beforeBody?.({ method, routePattern, headers: request.headers });
      const maxBodyBytes = options.maxBodyBytes?.({ method, path: url.pathname, contentType: getContentType(request) }) ?? DEFAULT_MAX_REQUEST_BODY_BYTES;
      const spanAttributes: Record<string, string | number | boolean> = {
        method: request.method ?? "GET",
        route,
        requestId
      };
      const handleRequest = async () => {
        const disconnected = new AbortController();
        response.once("close", () => {
          if (!response.writableEnded) disconnected.abort();
        });
        try {
          const routeResponse = await router.handle({
            method: request.method as HttpMethod,
            path: url.pathname,
            params: {},
            query: parseQuery(url.searchParams),
            headers: request.headers,
            requestId,
            signal: disconnected.signal,
            clientIp: clientIpFromRequest(request),
            body: await readBody(request, maxBodyBytes)
          });
          spanAttributes.status = routeResponse.status;
          return routeResponse;
        } catch (error) {
          spanAttributes.status = getErrorStatus(error);
          spanAttributes.errorType = error instanceof Error ? error.name : "unknown";
          throw error;
        }
      };
      const routeResponse = options.tracing
        ? await options.tracing.withSpan("api.request", spanAttributes, handleRequest)
        : await handleRequest();

      response.setHeader("X-Request-Id", requestId);
      if ("headers" in routeResponse && routeResponse.headers) {
        for (const [name, value] of Object.entries(routeResponse.headers)) {
          if (name.toLowerCase() !== "content-type") response.setHeader(name, value);
        }
      }
      if ("sse" in routeResponse) {
        await sendSse(response, routeResponse.sse);
      } else if ("bytes" in routeResponse) {
        response.statusCode = routeResponse.status;
        response.setHeader("Content-Type", routeResponse.contentType);
        if (routeResponse.fileName) {
          response.setHeader("Content-Disposition", `attachment; filename="${routeResponse.fileName}"`);
        }
        response.end(routeResponse.bytes);
      } else if ("text" in routeResponse) {
        sendText(response, routeResponse.status, routeResponse.contentType, routeResponse.text);
      } else {
        sendJson(response, routeResponse.status, routeResponse.body);
      }
      options.metrics?.recordHttpRequest({
        method: request.method ?? "GET",
        route,
        status: routeResponse.status,
        durationMs: Date.now() - startedAt
      });
    } catch (error) {
      if (response.headersSent) {
        response.destroy(error instanceof Error ? error : undefined);
        return;
      }
      error = normalizeApiError(error);
      response.setHeader("X-Request-Id", requestId);
      const status = getErrorStatus(error);
      // Unexpected errors are hidden from the client as INTERNAL_ERROR; keep them diagnosable server-side.
      if (!(error instanceof ApiError) || status >= 500) console.error(`[http] ${status} error requestId=${requestId}`, error);
      sendJson(response, status, serializeApiError(error, requestId));
      try {
        const url = new URL(request.url ?? "/", "http://localhost");
        const method = request.method as HttpMethod;
        options.metrics?.recordHttpRequest({
          method: request.method ?? "GET",
          route: router.matchRoutePattern?.(method, url.pathname) ?? url.pathname,
          status,
          durationMs: Date.now() - startedAt
        });
      } catch {
        options.metrics?.recordHttpRequest({
          method: request.method ?? "GET",
          route: "/unknown",
          status,
          durationMs: Date.now() - startedAt
        });
      }
    } finally {
      // A disconnected client may still own an in-flight write transaction.
      // Release only after the handler settles, including body parse failures.
      release?.();
    }
  });
  // Node defaults keepAliveTimeout to 5s. Playwright's APIRequestContext
  // reuses sockets, so a browser-only case longer than 5s then POSTs
  // "socket hang up". headersTimeout must stay above keepAliveTimeout.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  return server;
}
