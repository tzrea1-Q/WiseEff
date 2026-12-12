import { describe, expect, it, vi } from "vitest";

import { createDtsStructuredClient } from "./dtsStructuredClient";

describe("createDtsStructuredClient", () => {
  it("does not silently start a full check when a background readiness check misses the cache", async () => {
    const get = vi.fn().mockResolvedValue({ item: null });
    const client = createDtsStructuredClient({ get } as never);
    await expect(client.getReleaseReadiness("proj", "set", {
      acknowledgedWarningIds: ["warning"], cachedOnly: true, progressId: "check"
    })).rejects.toThrow(/请重新检查/);
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith("/api/v1/projects/proj/config-sets/set/release-readiness?acknowledgedWarningIds=warning",
      { headers: { "X-WiseEff-Cached-Only": "1", "X-Request-Id": "check" } });
  });

  it("encodes organization scope on structure and search and preserves navigation metadata", async () => {
    const navigation = { status: "ready", catalogReleaseId: "release-1", managedNodePaths: ["soc/charger"] };
    const get = vi.fn().mockResolvedValueOnce({ nodes: [], navigation }).mockResolvedValueOnce({ hits: [] });
    const client = createDtsStructuredClient({ get } as never);
    expect((await client.getStructure("p/1", "f/1", "v/1", { navigationScope: "organization" })).navigation)
      .toEqual(navigation);
    expect(get).toHaveBeenLastCalledWith("/api/v1/projects/p%2F1/parameter-files/f%2F1/versions/v%2F1/structure?navigationScope=organization");
    await client.search("p/1", { q: "charger & power", by: "path", navigationScope: "organization" });
    expect(get).toHaveBeenLastCalledWith("/api/v1/projects/p%2F1/dts-search?q=charger+%26+power&by=path&navigationScope=organization");
  });

  it("maps structure and search endpoints with path encoding and unwraps hits", async () => {
    const locator = {
      startOffset: 10,
      endOffset: 20,
      startLine: 2,
      startColumn: 1,
      endLine: 2,
      endColumn: 11
    };
    const get = vi
      .fn()
      .mockResolvedValueOnce({
        nodes: [
          {
            nodePath: "board",
            name: "board",
            labels: [],
            properties: [],
            phandleRefs: [],
            source: locator
          }
        ]
      })
      .mockResolvedValueOnce({
        hits: [
          {
            fileId: "file/1",
            fileName: "board.dts",
            versionId: "version/1",
            nodePath: "amba/i2c@XXXX0000/chip@6E",
            snippet: "chip@6E",
            source: locator
          }
        ]
      });
    const client = createDtsStructuredClient({ get } as never);

    const structure = await client.getStructure("project/1", "file/with spaces", "version/1");
    expect(structure.nodes[0]?.source).toEqual({
      startOffset: 10,
      endOffset: 20,
      startLine: 2,
      startColumn: 1,
      endLine: 2,
      endColumn: 11
    });
    const searchResult = await client.search("project/1", { q: "chip@6E", by: "path" });

    expect(get).toHaveBeenNthCalledWith(
      1,
      "/api/v1/projects/project%2F1/parameter-files/file%2Fwith%20spaces/versions/version%2F1/structure"
    );
    expect(get).toHaveBeenNthCalledWith(
      2,
      "/api/v1/projects/project%2F1/dts-search?q=chip%406E&by=path"
    );
    expect(searchResult.hits).toEqual([
      {
        fileId: "file/1",
        fileName: "board.dts",
        versionId: "version/1",
        nodePath: "amba/i2c@XXXX0000/chip@6E",
        snippet: "chip@6E",
        source: {
          startOffset: 10,
          endOffset: 20,
          startLine: 2,
          startColumn: 1,
          endLine: 2,
          endColumn: 11
        }
      }
    ]);
  });

  it("omits by for all-dimension search and supports by=file", async () => {
    const get = vi.fn().mockResolvedValue({ hits: [] });
    const client = createDtsStructuredClient({ get } as never);

    await client.search("project/1", { q: "board" });
    expect(get).toHaveBeenLastCalledWith("/api/v1/projects/project%2F1/dts-search?q=board");

    await client.search("project/1", { q: "board.dts", by: "file" });
    expect(get).toHaveBeenLastCalledWith(
      "/api/v1/projects/project%2F1/dts-search?q=board.dts&by=file"
    );
  });

  it("maps search by=address query param", async () => {
    const get = vi.fn().mockResolvedValueOnce({ hits: [] });
    const client = createDtsStructuredClient({ get } as never);

    await client.search("project/1", { q: "6E", by: "address" });

    expect(get).toHaveBeenCalledWith("/api/v1/projects/project%2F1/dts-search?q=6E&by=address");
  });

  it("maps config-set CRUD and export, unwrapping envelopes", async () => {
    const get = vi
      .fn()
      .mockResolvedValueOnce({ items: [{ id: "cs-1" }] })
      .mockResolvedValueOnce({
        items: [
          {
            configSetId: "cs/1",
            fileId: "file/1",
            fileName: "board.dts",
            format: "dts",
            role: "base",
            sortOrder: 0,
            currentVersionId: "version/3",
            currentVersionNumber: 3
          }
        ]
      })
      .mockResolvedValueOnce({
        manifest: { configSetId: "cs-1", name: "default", projectId: "project/1", exportedAt: "t", members: [] },
        files: []
      });
    const post = vi
      .fn()
      .mockResolvedValueOnce({ item: { id: "cs-new", name: "board-a" } })
      .mockResolvedValueOnce({ item: { configSetId: "cs-new", fileId: "file/1", role: "base", sortOrder: 0 } });
    const del = vi.fn().mockResolvedValueOnce({});
    const client = createDtsStructuredClient({ get, post, delete: del } as never);

    const listed = await client.listConfigSets("project/1");
    expect(listed).toEqual([{ id: "cs-1" }]);

    const members = await client.listConfigSetFiles("project/1", "cs/1");
    expect(members).toEqual([
      expect.objectContaining({
        configSetId: "cs/1",
        fileId: "file/1",
        role: "base",
        currentVersionId: "version/3"
      })
    ]);

    const created = await client.createConfigSet("project/1", { name: "board-a" });
    expect(created).toEqual({ id: "cs-new", name: "board-a" });

    const membership = await client.addConfigSetFile("project/1", "cs/new", {
      fileId: "file/1",
      role: "base"
    });
    expect(membership).toEqual({ configSetId: "cs-new", fileId: "file/1", role: "base", sortOrder: 0 });

    await client.removeConfigSetFile("project/1", "cs/new", "file/1");
    const exported = await client.exportConfigSet("project/1", "cs/new");
    expect(exported.manifest.configSetId).toBe("cs-1");

    expect(post).toHaveBeenNthCalledWith(1, "/api/v1/projects/project%2F1/config-sets", { name: "board-a" });
    expect(post).toHaveBeenNthCalledWith(
      2,
      "/api/v1/projects/project%2F1/config-sets/cs%2Fnew/files",
      { fileId: "file/1", role: "base" }
    );
    expect(del).toHaveBeenCalledWith("/api/v1/projects/project%2F1/config-sets/cs%2Fnew/files/file%2F1");
    expect(get).toHaveBeenNthCalledWith(2, "/api/v1/projects/project%2F1/config-sets/cs%2F1/files");
    expect(get).toHaveBeenNthCalledWith(3, "/api/v1/projects/project%2F1/config-sets/cs%2Fnew/export");
  });

  it("maps baseline list/create/compare/rollback/release with envelopes", async () => {
    const get = vi
      .fn()
      .mockResolvedValueOnce({ items: [{ id: "bl-1" }] })
      .mockResolvedValueOnce({ item: { baselineId: "bl/1", members: [] } })
      .mockResolvedValueOnce({
        item: {
          available: true,
          level: "ready",
          blockers: [],
          warnings: [],
          gateToken: "gate-1",
          evaluatedAt: "2026-08-07T00:00:00.000Z",
          configSetId: "cs/1",
          projectId: "project/1",
          canCreateBaseline: true,
          canRelease: true
        }
      });
    const post = vi
      .fn()
      .mockResolvedValueOnce({ item: { id: "bl-new", name: "v1", status: "draft" } })
      .mockResolvedValueOnce({ item: { baselineId: "bl/1", restored: 2 } })
      .mockResolvedValueOnce({
        item: { id: "bl/1", status: "released" },
        gate: { ok: true, mode: "block", requiresConfirmation: false, diagnostics: [], compiler: "dtc" }
      });
    const client = createDtsStructuredClient({ get, post } as never);

    const listed = await client.listBaselines("project/1", "cs/1");
    expect(listed).toEqual([{ id: "bl-1" }]);

    const created = await client.createBaseline("project/1", "cs/1", { name: "v1", gateToken: "gate-1" });
    expect(created).toEqual({ id: "bl-new", name: "v1", status: "draft" });

    const compared = await client.compareBaseline("project/1", "bl/1");
    expect(compared).toEqual({ baselineId: "bl/1", members: [] });

    const rollback = await client.rollbackBaseline("project/1", "bl/1");
    expect(rollback).toEqual({ baselineId: "bl/1", restored: 2 });

    const released = await client.releaseBaseline("project/1", "bl/1", { gateToken: "gate-1" });
    expect(released.item.status).toBe("released");
    expect(released.gate.ok).toBe(true);

    const readiness = await client.getReleaseReadiness("project/1", "cs/1");
    expect(readiness.gateToken).toBe("gate-1");

    expect(get).toHaveBeenNthCalledWith(1, "/api/v1/projects/project%2F1/config-sets/cs%2F1/baselines");
    expect(post).toHaveBeenNthCalledWith(1, "/api/v1/projects/project%2F1/config-sets/cs%2F1/baselines", {
      name: "v1",
      gateToken: "gate-1"
    });
    expect(get).toHaveBeenNthCalledWith(2, "/api/v1/projects/project%2F1/baselines/bl%2F1/compare");
    expect(post).toHaveBeenNthCalledWith(2, "/api/v1/projects/project%2F1/baselines/bl%2F1/rollback", {});
    expect(post).toHaveBeenNthCalledWith(3, "/api/v1/projects/project%2F1/baselines/bl%2F1/release", {
      gateToken: "gate-1"
    });
    expect(get).toHaveBeenNthCalledWith(3, "/api/v1/projects/project%2F1/config-sets/cs%2F1/release-readiness");
  });

  it("maps submitStructuredEdits to POST dts-structured-edits/submit and unwraps round item", async () => {
    const post = vi.fn().mockResolvedValueOnce({
      item: {
        id: "round-1",
        projectId: "project/1",
        status: "submitted",
        summary: "P3.1 structured edit",
        items: [
          {
            parameterId: "ppv-1",
            targetValue: "/bits/ 8 <0xAB 0xCD>",
            reason: "raise hex casing"
          }
        ]
      }
    });
    const client = createDtsStructuredClient({ post } as never);

    const result = await client.submitStructuredEdits("project/1", {
      edits: [
        {
          fileId: "file/1",
          nodePath: "amba/i2c@XXXX0000",
          propertyName: "mixed_case_reg",
          rawText: "/bits/ 8 <0xAB 0xCD>",
          reason: "raise hex casing"
        }
      ],
      reason: "P3.1 structured edit"
    });

    expect(post).toHaveBeenCalledWith("/api/v1/projects/project%2F1/dts-structured-edits/submit", {
      edits: [
        {
          fileId: "file/1",
          nodePath: "amba/i2c@XXXX0000",
          propertyName: "mixed_case_reg",
          rawText: "/bits/ 8 <0xAB 0xCD>",
          reason: "raise hex casing"
        }
      ],
      reason: "P3.1 structured edit"
    });
    expect(result.id).toBe("round-1");
    expect(result.items[0]?.targetValue).toBe("/bits/ 8 <0xAB 0xCD>");
    expect(result.items[0]?.parameterId).toBe("ppv-1");
  });
});
