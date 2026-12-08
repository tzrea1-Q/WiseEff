import { randomUUID } from "node:crypto";

import { ApiError } from "../../shared/http/errors";
import type { ObjectStore } from "../logs/objectStore";

const DELETE_BATCH_SIZE = 8;
const MAX_FAILURE_SAMPLES = 3;
// Provider error messages can include the signed request or the object key.
// Only known S3, filesystem and transport codes enter the server log.
const CLEANUP_ERROR_CODES = new Set([
  "AccessDenied", "InvalidAccessKeyId", "SignatureDoesNotMatch", "ExpiredToken", "InvalidToken",
  "NoSuchBucket", "NoSuchKey", "SlowDown", "ServiceUnavailable", "InternalError", "RequestTimeout",
  "EACCES", "EPERM", "EROFS", "EBUSY", "EMFILE", "ENFILE", "ENOENT", "EISDIR", "EIO",
  "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH", "ENOTFOUND", "EAI_AGAIN",
  "EPIPE", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET",
]);

function cleanupFailureLabel(reason: unknown): string | undefined {
  if (!reason || typeof reason !== "object") return undefined;
  const status = "status" in reason ? reason.status : undefined;
  const cause = "cause" in reason ? reason.cause : undefined;
  const code = "code" in reason ? reason.code : cause && typeof cause === "object" && "code" in cause ? cause.code : undefined;
  return [
    typeof status === "number" && Number.isInteger(status) && status >= 300 && status <= 599 ? `HTTP ${status}` : "",
    typeof code === "string" && CLEANUP_ERROR_CODES.has(code) ? code : "",
  ].filter(Boolean).join(" ") || undefined;
}

export class CanonicalSourceCleanupError extends ApiError {
  readonly logSummary: string;

  constructor(attempted: number, failed: number, samples: ReadonlySet<string>) {
    super("INTERNAL_ERROR", "Canonical source attempt cleanup failed.", {
      reason: "canonical-source-object-cleanup-failed",
      objectCount: failed,
    });
    const observed = [...samples].join(", ") || "unclassified";
    this.logSummary = `${failed}/${attempted} object deletions failed. Observed storage errors: ${observed}.`;
  }
}

export type CanonicalSourceAttemptCleanupDescriptor = Readonly<{
  storageKeys: readonly string[];
}>;

export type CanonicalSourceAttempt = {
  /** ObjectStore view that writes under a unique attempt filename. */
  objectStore: ObjectStore;
  /** Snapshot of objects whose put calls returned successfully. */
  readonly cleanupDescriptor: CanonicalSourceAttemptCleanupDescriptor;
  /** Caller may invoke only after the outer database transaction is confirmed rolled back. */
  cleanupAfterConfirmedRollback(): Promise<void>;
};

/**
 * Track attempt-owned objects without owning the surrounding database transaction.
 * A rejected put is deliberately not tracked: its storage acknowledgement may be unknown.
 */
export function createCanonicalSourceAttempt(
  objectStore: ObjectStore,
): CanonicalSourceAttempt {
  const storageKeys: string[] = [];
  const attemptObjectStore: ObjectStore = {
    async put(input) {
      if (!objectStore.delete) {
        throw new ApiError(
          "INTERNAL_ERROR",
          "Canonical source attempt cleanup requires an object-store delete operation.",
          { reason: "canonical-source-object-cleanup-unavailable" },
        );
      }
      const stored = await objectStore.put({
        ...input,
        fileName: `canonical-source-attempt-${randomUUID()}`,
      });
      storageKeys.push(stored.storageKey);
      return stored;
    },
    get: (storageKey) => objectStore.get(storageKey),
  };
  if (objectStore.getBounded) {
    attemptObjectStore.getBounded = (storageKey, maxBytes) =>
      objectStore.getBounded!(storageKey, maxBytes);
  }
  if (objectStore.delete) {
    attemptObjectStore.delete = (storageKey) => objectStore.delete!(storageKey);
  }

  return {
    objectStore: attemptObjectStore,
    get cleanupDescriptor() {
      return { storageKeys: [...storageKeys] };
    },
    async cleanupAfterConfirmedRollback() {
      const keys = [...new Set(storageKeys)];
      const samples = new Set<string>();
      let failed = 0;
      for (let start = 0; start < keys.length; start += DELETE_BATCH_SIZE) {
        const results = await Promise.allSettled(
          keys.slice(start, start + DELETE_BATCH_SIZE).map(async key => objectStore.delete!(key)),
        );
        for (const result of results) {
          if (result.status === "rejected") {
            failed++;
            if (samples.size < MAX_FAILURE_SAMPLES) {
              const label = cleanupFailureLabel(result.reason);
              if (label) samples.add(label);
            }
          }
        }
      }
      if (failed) throw new CanonicalSourceCleanupError(keys.length, failed, samples);
    },
  };
}
