import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestAuthContext } from "../../testing/authContext";
import { readDtsProgress, reportDtsStage, trackDtsOperation } from "./dtsProgress";
import { storeSharedSources } from "./storeSharedSources";
import { sourceRevisionDigest } from "./sourceRevisionService";

it("isolates live progress even for the same request ID and forgets failed operations", async () => {
  const scope = { projectId: "p", configSetId: "c" };
  const actor = makeTestAuthContext({ organizationId: "org", userId: "one" });
  const id = randomUUID();
  await expect(trackDtsOperation(actor, scope, id, "apply", async () => {
    reportDtsStage("files", { completed: 2, total: 8 });
    expect(readDtsProgress(actor, { ...scope, configSetId: "other" }, id)).toBeNull();
    expect(readDtsProgress(actor, { ...scope, projectId: "other" }, id)).toBeNull();
    expect(readDtsProgress(actor, scope, randomUUID())).toBeNull();
    for (const other of [makeTestAuthContext({ organizationId: "org", userId: "two" }),
      makeTestAuthContext({ organizationId: "other", userId: "one" })]) {
      expect(readDtsProgress(other, scope, id)).toBeNull();
      await trackDtsOperation(other, scope, id, "preview", async () => {
        reportDtsStage("merge");
        expect(readDtsProgress(other, scope, id)?.stage).toBe("merge");
        expect(readDtsProgress(actor, scope, id)).toMatchObject({ stage: "files", completed: 2, total: 8 });
      });
      expect(readDtsProgress(other, scope, id)).toBeNull();
    }
    throw new Error("rollback");
  })).rejects.toThrow("rollback");
  expect(readDtsProgress(actor, scope, id)).toBeNull();
});

it("drains all started uploads before rollback and never starts a second batch after a readback mismatch", async () => {
  const files = ["a", "b", "c", "d", "e"];
  const contents = new Map(files.map(file => [file, file]));
  const started: string[] = [], completed: string[] = [];
  const result = storeSharedSources({
    async put({ bytes, fileName, contentType }) {
      const storageKey = bytes.toString();
      started.push(storageKey);
      return { storageKey, fileName, contentType, fileSizeBytes: bytes.length, checksumSha256: sourceRevisionDigest(bytes) };
    },
    async get() { throw new Error("unbounded read"); },
    async getBounded(key) {
      if (key === "a") return Buffer.from("corrupt");
      await new Promise(resolve => setImmediate(resolve));
      completed.push(key);
      return Buffer.from(key);
    }
  }, "org", contents, files.map(fileId => ({ fileId, checksum: sourceRevisionDigest(Buffer.from(fileId)) })));
  await expect(result).rejects.toMatchObject({ code: "CONFLICT" });
  expect(started).toEqual(files.slice(0, 4));
  expect(completed.sort()).toEqual(["b", "c", "d"]);
});
