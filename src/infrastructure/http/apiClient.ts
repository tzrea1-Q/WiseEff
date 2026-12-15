import { withOrganizationScope } from "./organizationScope";
import { PendingReads } from "./pendingReads";

export class WiseEffApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly details: Record<string, unknown>,
    public readonly requestId: string,
    public readonly status?: number
  ) {
    super(message);
    this.name = "WiseEffApiError";
  }
}

type Authorization = string | { value: string; readSignal: AbortSignal } | undefined;
type RequestOptions = { signal?: AbortSignal; headers?: Record<string, string> };

type ApiClientOptions = {
  baseUrl: string;
  authorization?: string;
  getAuthorization?: () => Authorization | Promise<Authorization>;
  onAuthorizationFailure?: (error: unknown) => void;
  fetchImpl?: typeof fetch;
  organizationId?: string;
};

async function parseJson(response: Response) {
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

export type ApiClient = ReturnType<typeof createApiClient>;
const clientReads = new WeakMap<ApiClient, PendingReads>();

/** A grant refresh may keep the same client and bearer while changing its project scope. */
export function invalidatePendingReads(client: ApiClient | undefined) {
  if (client) clientReads.get(client)?.invalidate();
}

// Only repeatable list reads. Exclude previews, progress tracking, gates,
// drafts, current-user checks, raw responses and signed object URLs.
const shareableLists = /^\/api\/v1\/(?:projects|parameters\/admin\/projects|parameter-modules|projects\/[^/?#]+\/(?:parameter-files|config-sets(?:\/[^/?#]+\/(?:files|baselines))?))$/;

export function createApiClient({ baseUrl, authorization, getAuthorization, onAuthorizationFailure, fetchImpl = fetch, organizationId }: ApiClientOptions) {
  const reads = new PendingReads();
  // Object-store and external URLs are not Organization API resources.
  const requestUrl = (path: string) => `${baseUrl}${path.startsWith("/api/") ? withOrganizationScope(path, organizationId) : path}`;
  async function resolveAuthorization() {
    if (!getAuthorization) {
      return authorization;
    }

    try {
      return (await getAuthorization()) || authorization;
    } catch (error) {
      onAuthorizationFailure?.(error);
      throw error;
    }
  }

  async function request<T>(path: string, init: RequestInit): Promise<T> {
    return await parseJson(await raw(path, init)) as T;
  }

  async function get<T>(path: string, options?: RequestOptions): Promise<T> {
    const init = { method: "GET", ...options, headers: { ...options?.headers, Accept: "application/json" } };
    if (options?.headers || !shareableLists.test(path)) return request<T>(path, init);

    const version = reads.version;
    options?.signal?.throwIfAborted();
    const resolved = await resolveAuthorization();
    const session = typeof resolved === "object" ? resolved.readSignal : undefined;
    const signal = session && options?.signal ? AbortSignal.any([options.signal, session]) : session ?? options?.signal;
    signal?.throwIfAborted();
    // A write overlapping token resolution must not let a late reader join
    // an earlier generation of work.
    if (version !== reads.version) return await parseJson(await send(path, init, resolved)) as T;
    const text = await reads.read(requestUrl(path), typeof resolved === "object" ? resolved.value : resolved,
      session, signal, async controllerSignal => {
        const response = await send(path, options?.signal ? { ...init, signal: controllerSignal } : init, resolved);
        return response.text();
      });
    signal?.throwIfAborted();
    return (text ? JSON.parse(text) : null) as T;
  }

  async function raw(path: string, init: RequestInit): Promise<Response> {
    const writes = (init.method ?? "GET").toUpperCase() !== "GET";
    if (writes) reads.invalidate();
    try {
      return await send(path, init, await resolveAuthorization());
    } finally {
      if (writes) reads.invalidate();
    }
  }

  async function send(path: string, init: RequestInit, resolved: Authorization): Promise<Response> {
    const value = typeof resolved === "object" ? resolved.value : resolved;
    const sessionSignal = typeof resolved === "object" && (init.method ?? "GET").toUpperCase() === "GET"
      ? resolved.readSignal : undefined;
    let headers = init.headers ?? {};
    if (value?.trim()) {
      if (headers instanceof Headers || Array.isArray(headers)) {
        const authorizedHeaders = new Headers(headers);
        authorizedHeaders.set("Authorization", value);
        headers = authorizedHeaders;
      } else {
        const otherHeaders = Object.fromEntries(Object.entries(headers).filter(([name]) => name.toLowerCase() !== "authorization"));
        headers = { ...otherHeaders, Authorization: value };
      }
    }
    const response = await fetchImpl(requestUrl(path), {
      ...init,
      ...(sessionSignal ? { signal: init.signal ? AbortSignal.any([init.signal, sessionSignal]) : sessionSignal } : {}),
      headers
    });

    if (!response.ok) {
      const body = await parseJson(response);
      const error = body?.error ?? {};
      throw new WiseEffApiError(error.code ?? "INTERNAL_ERROR", error.message ?? "Request failed.", error.details ?? {}, error.requestId ?? "", response.status);
    }

    return response;
  }

  const client = {
    get,
    post: <T>(path: string, body: unknown, options?: RequestOptions) =>
      request<T>(path, {
        method: "POST",
        ...options,
        headers: { ...options?.headers, Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify(body)
      }),
    put: <T>(path: string, body: unknown) =>
      request<T>(path, {
        method: "PUT",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify(body)
      }),
    patch: <T>(path: string, body: unknown) =>
      request<T>(path, {
        method: "PATCH",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify(body)
      }),
    delete: <T>(path: string, body?: unknown) =>
      request<T>(path, {
        method: "DELETE",
        headers: { Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      }),
    upload: <T>(path: string, file: File, fields: Record<string, string> = {}) => {
      const formData = new FormData();
      formData.append("file", file);
      for (const [key, value] of Object.entries(fields)) {
        formData.append(key, value);
      }

      return request<T>(path, {
        method: "POST",
        headers: { Accept: "application/json" },
        body: formData
      });
    },
    raw
  };
  clientReads.set(client, reads);
  return client;
}
