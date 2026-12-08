import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createLocalObjectStore, type ObjectStore } from "../logs/objectStore";
import { createMemoryObjectStore } from "../../testing/objectStore";
import { createCanonicalSourceAttempt } from "./canonicalSourceAttempt";

describe("canonical source attempt objects", () => {
  let storageDirectory: string | undefined;

  afterEach(async () => {
    if (storageDirectory)
      await rm(storageDirectory, { recursive: true, force: true });
    storageDirectory = undefined;
  });

  it("uses distinct UUID filenames and cleans only tracked objects when told rollback is confirmed", async () => {
    storageDirectory = await mkdtemp(
      join(tmpdir(), "wiseeff-canonical-source-attempt-"),
    );
    const baseStore = createLocalObjectStore(storageDirectory);
    const bytes = Buffer.from('{"value":1}\n');
    const existing = await baseStore.put({
      organizationId: "org-attempt-test",
      fileName: "settings.json",
      contentType: "application/json",
      bytes,
    });
    const attempt = createCanonicalSourceAttempt(baseStore);
    const input = {
      organizationId: "org-attempt-test",
      fileName: "boards/nested/settings.json",
      contentType: "application/json",
      bytes,
    };

    const first = await attempt.objectStore.put(input);
    const second = await attempt.objectStore.put(input);

    expect(first.storageKey).not.toBe(second.storageKey);
    expect(first.fileName).toMatch(
      /^canonical-source-attempt-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(input.fileName).toBe("boards/nested/settings.json");
    expect(attempt.cleanupDescriptor.storageKeys).toEqual([
      first.storageKey,
      second.storageKey,
    ]);
    expect(await baseStore.get(first.storageKey)).toEqual(bytes);
    expect(await baseStore.get(second.storageKey)).toEqual(bytes);

    // The helper never decides transaction outcome; this explicit call models a confirmed rollback.
    await attempt.cleanupAfterConfirmedRollback();

    await expect(baseStore.get(first.storageKey)).rejects.toThrow();
    await expect(baseStore.get(second.storageKey)).rejects.toThrow();
    expect(await baseStore.get(existing.storageKey)).toEqual(bytes);
  });

  it("bounds deletes for a large rollback and attempts later keys after individual failures", async () => {
    const store = createMemoryObjectStore();
    const rejected = new Map<string, Error>();
    const deleted: string[] = [];
    let active = 0, peak = 0;
    const attempt = createCanonicalSourceAttempt({ ...store, async delete(key) {
      active++;
      peak = Math.max(peak, active);
      await new Promise<void>(complete => setImmediate(complete));
      active--;
      deleted.push(key);
      if (rejected.has(key)) throw rejected.get(key);
      await store.delete!(key);
    } });
    const input = { organizationId: "org", fileName: "project.dts", contentType: "text/plain", bytes: Buffer.from("source") };
    for (let i = 0; i < 1025; i++) await attempt.objectStore.put(input);
    const keys = attempt.cleanupDescriptor.storageKeys;
    rejected.set(keys[0]!, Object.assign(new Error("private storage response"), { status: 403, code: "AccessDenied" }));
    rejected.set(keys[1]!, new Error("request failed", { cause: Object.assign(new Error(), { code: "ECONNRESET" }) }));
    rejected.set(keys[2]!, Object.assign(new Error("private path"), { code: "somePrivateKey" }));
    rejected.set(keys[1024]!, Object.assign(new Error("sensitive response"), { status: 503, code: "SlowDown" }));
    await expect(attempt.cleanupAfterConfirmedRollback()).rejects.toMatchObject({
      details: { reason: "canonical-source-object-cleanup-failed", objectCount: 4 },
      logSummary: "4/1025 object deletions failed. Observed storage errors: HTTP 403 AccessDenied, ECONNRESET, HTTP 503 SlowDown.",
    });
    expect(peak).toBeLessThanOrEqual(8);
    expect(deleted).toEqual(keys);
    expect([...store.entries.keys()]).toEqual([...rejected.keys()]);
    rejected.clear();
    await attempt.cleanupAfterConfirmedRollback();
    expect(store.entries.size).toBe(0);
  });

  it("allows no-write replay without delete but refuses a put before object creation", async () => {
    const put = vi.fn<ObjectStore["put"]>();
    const noDeleteStore: ObjectStore = {
      put,
      get: vi.fn<ObjectStore["get"]>(),
    };

    const attempt = createCanonicalSourceAttempt(noDeleteStore);
    expect(attempt.objectStore.delete).toBeUndefined();
    await attempt.cleanupAfterConfirmedRollback();
    await expect(attempt.objectStore.put({
      organizationId: "org-attempt-test",
      fileName: "settings.json",
      contentType: "application/json",
      bytes: Buffer.from("{}"),
    })).rejects.toMatchObject({
      code: "INTERNAL_ERROR",
      details: { reason: "canonical-source-object-cleanup-unavailable" },
    });
    expect(put).not.toHaveBeenCalled();
  });

  it("does not claim or clean an object when put rejects with an unknown acknowledgement", async () => {
    const deleteObject = vi.fn(async () => undefined);
    const uncertainStore: ObjectStore = {
      async put() {
        throw new Error("PUT acknowledgement was lost");
      },
      async get() {
        throw new Error("unused");
      },
      delete: deleteObject,
    };
    const attempt = createCanonicalSourceAttempt(uncertainStore);

    await expect(
      attempt.objectStore.put({
        organizationId: "org-attempt-test",
        fileName: "settings.json",
        contentType: "application/json",
        bytes: Buffer.from("{}"),
      }),
    ).rejects.toThrow("PUT acknowledgement was lost");
    expect(attempt.cleanupDescriptor.storageKeys).toEqual([]);
    await attempt.cleanupAfterConfirmedRollback();
    expect(deleteObject).not.toHaveBeenCalled();
  });
});
