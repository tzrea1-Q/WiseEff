import { withOrganizationScope } from "./organizationScope";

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

export function createApiClient({ baseUrl, authorization, getAuthorization, onAuthorizationFailure, fetchImpl = fetch, organizationId }: ApiClientOptions) {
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

  async function raw(path: string, init: RequestInit): Promise<Response> {
    const resolved = await resolveAuthorization();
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

  return {
    get: <T>(path: string, options?: RequestOptions) =>
      request<T>(path, {
        method: "GET",
        ...options,
        headers: { ...options?.headers, Accept: "application/json" }
      }),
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
}
