import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import type { Readable } from "node:stream";
import {
  mkdir as fsMkdir,
  open as fsOpen,
  readFile as fsReadFile,
  rm as fsRm,
  writeFile as fsWriteFile
} from "node:fs/promises";
import path from "node:path";

export type StoredObject = {
  storageKey: string;
  fileName: string;
  contentType: string;
  fileSizeBytes: number;
  checksumSha256: string;
  retentionClass?: string;
  encryptionMode?: string;
};

export type ObjectStoreHealth = {
  ok: boolean;
  status: "ready" | "failed";
  message?: string;
};

export type ObjectStorePutInput = { organizationId: string; fileName: string; contentType: string; bytes: Buffer };

export interface ObjectStore {
  /** Exact target of put for the same input, including writes with an uncertain response.
   * Absence means durable pre-IO custody is unavailable; callers must not guess. */
  planKey?(input: ObjectStorePutInput): string;
  put(input: ObjectStorePutInput): Promise<StoredObject>;
  get(storageKey: string): Promise<Buffer>;
  /** Streaming reads for archives larger than the worker's memory budget. */
  getStream?(storageKey: string, range?: { start: number; end?: number }): Promise<Readable>;
  /** Read at most maxBytes, rejecting before an oversized object is fully buffered. */
  getBounded?(storageKey: string, maxBytes: number): Promise<Buffer>;
  /**
   * Physically remove an object for retention/cleanup. Optional so existing stores/mocks stay valid;
   * callers must treat it as best-effort and idempotent (deleting a missing key is a no-op).
   */
  delete?(storageKey: string, signal?: AbortSignal): Promise<void>;
}

export interface ObjectStoreHealthCheck {
  checkHealth(): Promise<ObjectStoreHealth>;
}

type HealthProbeIo = {
  mkdir: typeof fsMkdir;
  writeFile: typeof fsWriteFile;
  readFile: typeof fsReadFile;
  rm: typeof fsRm;
  randomUUID: typeof randomUUID;
};

type LocalObjectStoreOptions = {
  probe?: Partial<HealthProbeIo>;
};

const defaultHealthProbeIo: HealthProbeIo = {
  mkdir: fsMkdir,
  writeFile: fsWriteFile,
  readFile: fsReadFile,
  rm: fsRm,
  randomUUID
};

export function rejectPathLikeName(fileName: string, label: string) {
  if (
    fileName.includes("/") ||
    fileName.includes("\\") ||
    fileName.includes("..") ||
    path.isAbsolute(fileName) ||
    path.win32.isAbsolute(fileName)
  ) {
    throw new Error(`Unsafe ${label}.`);
  }
}

export function sanitizeFileName(fileName: string) {
  rejectPathLikeName(fileName, "file name");
  const sanitized = fileName.trim().replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");

  if (!sanitized || sanitized === "." || sanitized === "..") {
    throw new Error("Unsafe file name.");
  }

  return sanitized;
}

export function sanitizePathSegment(value: string, label: string) {
  rejectPathLikeName(value, label);
  const sanitized = value.trim().replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");

  if (!sanitized || sanitized === "." || sanitized === "..") {
    throw new Error(`Unsafe ${label}.`);
  }

  return sanitized;
}

export function planObjectStorageKey(input: ObjectStorePutInput): string {
  return path.posix.join(sanitizePathSegment(input.organizationId, "organization id"),
    `${createHash("sha256").update(input.bytes).digest("hex")}-${sanitizeFileName(input.fileName)}`);
}

export function rejectUnsafeStorageKey(storageKey: string) {
  if (
    path.isAbsolute(storageKey) ||
    path.win32.isAbsolute(storageKey) ||
    storageKey.includes("\\") ||
    storageKey.startsWith("/") ||
    storageKey.startsWith("\\")
  ) {
    throw new Error("Unsafe storage key.");
  }

  const segments = storageKey.split("/");

  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new Error("Unsafe storage key.");
  }
}

function resolveInsideRoot(rootDir: string, storageKey: string) {
  rejectUnsafeStorageKey(storageKey);

  const rootPath = path.resolve(rootDir);
  const objectPath = path.resolve(rootPath, storageKey);
  const relative = path.relative(rootPath, objectPath);

  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Unsafe storage key.");
  }

  return { rootPath, objectPath };
}

export function createLocalObjectStore(rootDir: string, options: LocalObjectStoreOptions = {}): ObjectStore & ObjectStoreHealthCheck {
  const probe = { ...defaultHealthProbeIo, ...options.probe };

  return {
    planKey: planObjectStorageKey,
    async put(input) {
      const organizationId = sanitizePathSegment(input.organizationId, "organization id");
      const fileName = sanitizeFileName(input.fileName);
      const checksumSha256 = createHash("sha256").update(input.bytes).digest("hex");
      const storageKey = planObjectStorageKey(input);
      const { rootPath, objectPath } = resolveInsideRoot(rootDir, storageKey);

      await fsMkdir(path.join(rootPath, organizationId), { recursive: true });
      await fsWriteFile(objectPath, input.bytes);

      return {
        storageKey,
        fileName,
        contentType: input.contentType,
        fileSizeBytes: input.bytes.byteLength,
        checksumSha256
      };
    },

    async get(storageKey) {
      const { objectPath } = resolveInsideRoot(rootDir, storageKey);
      return fsReadFile(objectPath);
    },
    async getStream(storageKey, range) {
      const { objectPath } = resolveInsideRoot(rootDir, storageKey);
      return createReadStream(objectPath, range);
    },
    async getBounded(storageKey, maxBytes) {
      const { objectPath } = resolveInsideRoot(rootDir, storageKey);
      if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
        throw new Error("Bounded read limit must be a non-negative safe integer.");
      }
      const handle = await fsOpen(objectPath, "r");
      try {
        const stats = await handle.stat();
        if (stats.size > maxBytes) {
          throw new Error(`Object exceeds bounded read limit of ${maxBytes} bytes.`);
        }
        const chunks: Buffer[] = [];
        let total = 0;
        while (true) {
          const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, maxBytes + 1 - total));
          const { bytesRead } = await handle.read(chunk, 0, chunk.byteLength, null);
          if (bytesRead === 0) return Buffer.concat(chunks, total);
          total += bytesRead;
          if (total > maxBytes) {
            throw new Error(`Object exceeds bounded read limit of ${maxBytes} bytes.`);
          }
          chunks.push(chunk.subarray(0, bytesRead));
        }
      } finally {
        await handle.close();
      }
    },

    async delete(storageKey) {
      const { objectPath } = resolveInsideRoot(rootDir, storageKey);
      await fsRm(objectPath, { force: true });
    },

    async checkHealth() {
      let probePath: string | undefined;
      try {
        const rootPath = path.resolve(rootDir);
        await probe.mkdir(rootPath, { recursive: true });

        const probeBytes = Buffer.from("wiseeff-object-store-health", "utf8");
        probePath = path.join(rootPath, `.health-${probe.randomUUID()}.tmp`);
        await probe.writeFile(probePath, probeBytes);
        const readBack = await probe.readFile(probePath);
        await probe.rm(probePath, { force: true });
        probePath = undefined;

        if (!readBack.equals(probeBytes)) {
          return {
            ok: false,
            status: "failed",
            message: "Object store health probe read-back mismatch."
          };
        }

        return { ok: true, status: "ready" };
      } catch (error) {
        return {
          ok: false,
          status: "failed",
          message: error instanceof Error ? error.message : "Object store readiness check failed."
        };
      } finally {
        if (probePath) {
          await probe.rm(probePath, { force: true }).catch(() => undefined);
        }
      }
    }
  };
}
