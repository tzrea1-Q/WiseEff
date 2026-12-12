import { describe, expect, it, vi } from "vitest";
import { BaselineSourceRead, loadConfigSetSnapshot, loadFormerRootOverlayFiles } from "./configSetSnapshot";
import type { ObjectStore } from "../logs/objectStore";

function makeDb(rows: Array<Record<string, unknown>>) {
  return {
    query: vi.fn(async () => ({ rows, rowCount: rows.length }))
  };
}

function memberRow(overrides: Record<string, unknown> = {}) {
  return {
    config_set_id: "cs-1",
    file_id: "file-base",
    file_name: "base.dts",
    format: "dts",
    config_set_role: "base",
    config_set_sort_order: 0,
    current_version_id: "v-base",
    version_number: 3,
    storage_key: "key-base",
    ...overrides
  };
}

function makeObjectStore(contents: Record<string, string>): ObjectStore {
  return {
    get: vi.fn(async (key: string) => Buffer.from(contents[key] ?? "", "utf8")),
    put: vi.fn()
  } as never;
}

describe("loadConfigSetSnapshot", () => {
  it("reuses only immutable text within a single write and rejects a changed source before reuse", async () => {
    const scope = new BaselineSourceRead();
    const store = makeObjectStore({ "key-base": "/dts-v1/;" });
    const read = (request: BaselineSourceRead, row = memberRow()) =>
      loadConfigSetSnapshot(makeDb([row]) as never, store, "cs-1", request);
    const first = await read(scope);
    first.toolchainFiles.clear();
    expect((await read(scope)).toolchainFiles.size).toBe(1);
    expect(store.get).toHaveBeenCalledTimes(1);
    await expect(read(scope, memberRow({ current_version_id: "v-next" })))
      .rejects.toMatchObject({ code: "CONFLICT", details: { code: "readiness-gate-stale" } });
    scope.checkRevision(undefined);
    expect(() => scope.checkRevision("revision")).toThrow();
    await read(new BaselineSourceRead());
    expect(store.get).toHaveBeenCalledTimes(2);
  });

  it("refuses a stale platform inventory instead of treating the mounted sources as legacy overlays", async () => {
    const db = makeDb([memberRow()]);
    db.query.mockResolvedValueOnce({rows: [memberRow()], rowCount: 1})
      .mockResolvedValueOnce({rows: [{platform_version_id: "pinned-platform", exact: false}], rowCount: 1});
    await expect(loadConfigSetSnapshot(db as never, makeObjectStore({"key-base": "/dts-v1/;"}), "cs-1"))
      .rejects.toMatchObject({details: {reason: "platform-source-stale"}});
  });

  it.each([
    { change: "version", update: { versionId: "v-next" }, platform: null },
    { change: "platform version member", update: { versionId: "v-next" }, platform: "platform-1" },
    { change: "membership", update: { fileId: "next-file" }, platform: null },
    { change: "role", update: { role: "overlay" }, platform: null },
    { change: "order", update: { sortOrder: 2 }, platform: null }
  ])("rejects a successor that changes $change while reading the original source", async ({ update, platform }) => {
    let current = { fileId: "file-base", sourceName: "base.dts", role: "base", sortOrder: 0, versionId: "v-base" };
    const db = makeDb([]);
    db.query.mockResolvedValueOnce({ rows: [memberRow()], rowCount: 1 })
      .mockImplementationOnce(async () => ({
        rows: [{ id: "next-revision", exact: true, platform_version_id: platform, members: [current] }], rowCount: 1
      }));
    const store = makeObjectStore({});
    store.get = async () => {
      current = { ...current, ...update };
      return Buffer.from("original file bytes");
    };
    await expect(loadConfigSetSnapshot(db as never, store, "cs-1")).rejects.toMatchObject({
      code: "CONFLICT", details: { reason: platform ? "platform-source-stale" : "config-set-source-stale" }
    });
  });

  it("accepts the captured include role and exposes the established source member shape", async () => {
    const source = { fileId: "file-base", sourceName: "includes/pins.dtsi", role: "include" };
    const db = makeDb([]);
    db.query.mockResolvedValueOnce({ rows: [memberRow({ config_set_role: "misc" })], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: "revision", exact: true, members: [{ ...source, versionId: "v-base", sortOrder: 0 }],
        entry_file: null, overlay_order: [], include_search_paths: [] }], rowCount: 1 });
    const snapshot = await loadConfigSetSnapshot(db as never, makeObjectStore({ "key-base": "pins" }), "cs-1");
    expect(snapshot.sourceMembers).toEqual([source]);
    expect(snapshot.toolchainFiles.get(source.sourceName)).toEqual({ content: "pins", fileVersionId: "v-base" });
  });

  it("keeps exports stable when the same revision is aggregated in a different row order", async () => {
    const files = [memberRow(), memberRow({
      file_id: "file-overlay", file_name: "overlay.dts", config_set_role: "overlay",
      config_set_sort_order: 1, current_version_id: "v-overlay", storage_key: "key-overlay"
    })];
    const pins = files.map(file => ({
      fileId: file.file_id, sourceName: file.file_name, role: file.config_set_role,
      versionId: file.current_version_id, sortOrder: file.config_set_sort_order
    }));
    const read = (members: typeof pins) => {
      const db = makeDb([{ file_id: "file-overlay" }]);
      db.query.mockResolvedValueOnce({ rows: files, rowCount: files.length })
        .mockResolvedValueOnce({ rows: [{ id: "rev-1", exact: true, members, entry_file: "base.dts",
          overlay_order: ["overlay.dts"], include_search_paths: [] }], rowCount: 1 });
      return loadConfigSetSnapshot(db as never, makeObjectStore({ "key-base": "base", "key-overlay": "overlay" }), "cs-1");
    };
    const first = await read(pins);
    expect(first.sourceMembers?.map(member => member.fileId)).toEqual(["file-base", "file-overlay"]);
    expect(first.formerRootOverlayFiles).toEqual(["overlay.dts"]);
    expect(await read([...pins].reverse())).toStrictEqual(first);
  });

  it("identifies only historical roots that are explicitly present in the overlay manifest", async () => {
    const db = makeDb([{ file_id: "old-root" }, { file_id: "current-root" }]);
    expect(await loadFormerRootOverlayFiles(db as never, "cs-1", [
      { fileId: "old-root", sourceName: "old.dts" }, { fileId: "current-root", sourceName: "current.dts" },
      { fileId: "ordinary-overlay", sourceName: "overlay.dts" }
    ], ["old.dts", "overlay.dts"])).toEqual(["old.dts"]);
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining("revision.entry_file=member.source_name"),
      ["cs-1", ["old-root", "current-root", "ordinary-overlay"]]);
  });

  it("loads members with contents in one pass and derives entry/overlay order", async () => {
    const db = makeDb([
      memberRow(),
      memberRow({
        file_id: "file-thermal",
        file_name: "thermal.dtso",
        config_set_role: "thermal",
        config_set_sort_order: 2,
        current_version_id: "v-thermal",
        storage_key: "key-thermal"
      }),
      memberRow({
        file_id: "file-charging",
        file_name: "charging.dtso",
        config_set_role: "charging",
        config_set_sort_order: 1,
        current_version_id: "v-charging",
        storage_key: "key-charging"
      }),
      memberRow({
        file_id: "file-json",
        file_name: "tuning.json",
        format: "json",
        config_set_role: "misc",
        config_set_sort_order: 3,
        current_version_id: "v-json",
        storage_key: "key-json"
      })
    ]);
    const objectStore = makeObjectStore({
      "key-base": "/dts-v1/;",
      "key-thermal": "&thermal {};",
      "key-charging": "&charging {};",
      "key-json": "{}"
    });

    const snapshot = await loadConfigSetSnapshot(db as never, objectStore, "cs-1");

    expect(snapshot.members.map((member) => member.fileName)).toEqual([
      "base.dts",
      "thermal.dtso",
      "charging.dtso",
      "tuning.json"
    ]);
    expect(snapshot.members[0].content).toBe("/dts-v1/;");
    expect(snapshot.entryFile).toBe("base.dts");
    expect(snapshot.overlayOrder).toEqual(["charging.dtso", "thermal.dtso"]);
    expect(snapshot.dtsFiles.map((file) => file.name)).toEqual(["base.dts", "thermal.dtso", "charging.dtso"]);
    expect(snapshot.toolchainFiles.get("charging.dtso")).toEqual({ content: "&charging {};", fileVersionId: "v-charging" });
    expect([...snapshot.toolchainFiles.keys()]).not.toContain("tuning.json");
    expect(snapshot.skipped).toEqual([]);
  });

  it("skips members without a current version and reports them", async () => {
    const db = makeDb([
      memberRow(),
      memberRow({
        file_id: "file-pending",
        file_name: "pending.dts",
        current_version_id: null,
        version_number: null,
        storage_key: null
      })
    ]);
    const objectStore = makeObjectStore({ "key-base": "/dts-v1/;" });

    const snapshot = await loadConfigSetSnapshot(db as never, objectStore, "cs-1");

    expect(snapshot.members).toHaveLength(1);
    expect(snapshot.skipped).toEqual([
      { fileId: "file-pending", fileName: "pending.dts", reason: "no-current-version" }
    ]);
  });

  it("reads every file and version in manifest order with bounded parallelism", async () => {
    const rows = Array.from({length: 129}, (_, index) => memberRow({
      file_id: `f${index}`, current_version_id: `v${index}`, storage_key: String(index), file_name: `${index}.dtsi`
    }));
    let active = 0, peak = 0;
    const store = makeObjectStore({});
    store.get = async key => {
      peak = Math.max(peak, ++active);
      try {
        if (active > 32) throw Object.assign(new Error("too many open files"), {code: "EMFILE"});
        await new Promise(resolve => setTimeout(resolve, Number(key) % 3));
        return Buffer.from(`content-${key}`);
      } finally {
        active--;
      }
    };
    const snapshot = await loadConfigSetSnapshot(makeDb(rows) as never, store, "cs-1");
    expect(peak).toBeGreaterThan(1);
    expect(snapshot.members.map(row => [row.fileId, row.versionId, row.content]))
      .toEqual(rows.map((_, i) => [`f${i}`, `v${i}`, `content-${i}`]));
  });

  it("drains outstanding reads on failure, stops new batches, and can retry the entire snapshot", async () => {
    const rows = Array.from({length: 50}, (_, i) => memberRow({file_id: `f${i}`, storage_key: String(i)}));
    let failed = false, active = 0, started = 0;
    const store = makeObjectStore({});
    store.get = async key => {
      started++;
      active++;
      try {
        if (key === "1" && !failed) {
          failed = true;
          throw Object.assign(new Error("private provider message"), {code:"ECONNRESET"});
        }
        await new Promise(resolve => setImmediate(resolve));
        return Buffer.from(key);
      } finally {
        active--;
      }
    };
    const db = makeDb(rows);
    await expect(loadConfigSetSnapshot(db as never, store, "cs-1")).rejects.toMatchObject({
      details: {reason:"config-set-source-read-failed", fileId:"f1", versionNumber:3, storageFailure:"ECONNRESET"}
    });
    expect(active).toBe(0);
    expect(started).toBeLessThan(rows.length);
    expect((await loadConfigSetSnapshot(db as never, store, "cs-1")).members).toHaveLength(rows.length);
  });

  it("falls back to the first DTS member as entry when no base role is annotated", async () => {
    const db = makeDb([
      memberRow({ config_set_role: "misc", file_name: "legacy.dts" }),
      memberRow({
        file_id: "file-2",
        file_name: "extra.dts",
        config_set_role: "misc",
        config_set_sort_order: 1,
        current_version_id: "v-2",
        storage_key: "key-2"
      })
    ]);
    const objectStore = makeObjectStore({ "key-base": "a", "key-2": "b" });

    const snapshot = await loadConfigSetSnapshot(db as never, objectStore, "cs-1");

    expect(snapshot.entryFile).toBe("legacy.dts");
    expect(snapshot.overlayOrder).toEqual(["legacy.dts", "extra.dts"]);
  });
});
