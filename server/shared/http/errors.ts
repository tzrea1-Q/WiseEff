import pg from "pg";

export type ApiErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VALIDATION_FAILED"
  | "UNSUPPORTED_FORMAT"
  | "CONFLICT"
  | "LOG_SKILL_DRAFT_CONFLICT"
  | "LOG_SKILL_DRAFT_EXISTS"
  | "APPROVAL_REQUIRED"
  | "INVALID_APPROVAL_STATE"
  | "DEVICE_UNAVAILABLE"
  | "PROTOCOL_UNSUPPORTED"
  | "DEBUG_BINDING_NOT_CONFIGURED"
  | "DEBUG_BINDING_DISABLED"
  | "PAYLOAD_TOO_LARGE"
  | "GONE"
  | "RATE_LIMITED"
  | "SERVICE_UNAVAILABLE"
  | "INTERNAL_ERROR";

/**
 * The HTTP status for every error code. This table is the single source of truth:
 * the `ApiError` constructor derives `status` from `code`, so a code/status mismatch
 * is structurally impossible at a construction site.
 */
export const API_ERROR_STATUS: Record<ApiErrorCode, number> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  VALIDATION_FAILED: 400,
  UNSUPPORTED_FORMAT: 400,
  CONFLICT: 409,
  LOG_SKILL_DRAFT_CONFLICT: 409,
  LOG_SKILL_DRAFT_EXISTS: 409,
  APPROVAL_REQUIRED: 409,
  INVALID_APPROVAL_STATE: 409,
  DEVICE_UNAVAILABLE: 409,
  PROTOCOL_UNSUPPORTED: 409,
  DEBUG_BINDING_NOT_CONFIGURED: 400,
  DEBUG_BINDING_DISABLED: 400,
  PAYLOAD_TOO_LARGE: 413,
  GONE: 410,
  RATE_LIMITED: 429,
  SERVICE_UNAVAILABLE: 503,
  INTERNAL_ERROR: 500
};

export class ApiError extends Error {
  /** HTTP status derived from `code` via `API_ERROR_STATUS`. */
  public readonly status: number;

  constructor(
    public readonly code: ApiErrorCode,
    message: string,
    public readonly details: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = "ApiError";
    this.status = API_ERROR_STATUS[code];
  }
}

export function pinnedSourceGraphConflict() {
  return new ApiError(
    "CONFLICT",
    "This config revision is pinned by canonical source values and its source graph cannot be changed. Create a successor revision to validate changes.",
    { reason: "pinned-source-graph-immutable" }
  );
}

export function normalizeApiError(error: unknown): unknown {
  if (error instanceof pg.DatabaseError && error.code === "55000" && error.message === "Organization is suspended") {
    return new ApiError("FORBIDDEN", "组织已停用，当前仅可查看。请联系平台管理员恢复组织。", { reason: "organization-suspended", organizationId: error.detail });
  }
  if (error instanceof pg.DatabaseError && error.code === "55000" && error.message === "Pinned source graph is immutable") {
    return pinnedSourceGraphConflict();
  }
  return error;
}

export function serializeApiError(error: unknown, requestId: string) {
  error = normalizeApiError(error);
  if (error instanceof ApiError) {
    return {
      error: {
        code: error.code,
        message: error.message,
        details: error.details,
        requestId
      }
    };
  }

  return {
    error: {
      code: "INTERNAL_ERROR" as const,
      message: "Internal server error.",
      details: {},
      requestId
    }
  };
}
