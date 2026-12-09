// Provider messages can contain signed URLs, filesystem paths and object keys.
const OBJECT_STORE_ERROR_CODES = new Set([
  "AccessDenied", "InvalidAccessKeyId", "SignatureDoesNotMatch", "ExpiredToken", "InvalidToken",
  "NoSuchBucket", "NoSuchKey", "SlowDown", "ServiceUnavailable", "InternalError", "RequestTimeout",
  "EACCES", "EPERM", "EROFS", "EBUSY", "EMFILE", "ENFILE", "ENOENT", "EISDIR", "EIO",
  "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH", "ENOTFOUND", "EAI_AGAIN",
  "EPIPE", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET",
]);

export function objectStoreFailureLabel(reason: unknown): string | undefined {
  if (!reason || typeof reason !== "object") return undefined;
  const status = "status" in reason ? reason.status : undefined;
  const cause = "cause" in reason ? reason.cause : undefined;
  const code = "code" in reason ? reason.code : cause && typeof cause === "object" && "code" in cause ? cause.code : undefined;
  return [
    typeof status === "number" && Number.isInteger(status) && status >= 300 && status <= 599 ? `HTTP ${status}` : "",
    typeof code === "string" && OBJECT_STORE_ERROR_CODES.has(code) ? code : "",
  ].filter(Boolean).join(" ") || undefined;
}
