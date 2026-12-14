import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { Queryable } from "../../shared/database/client";
import type { ObjectStore } from "../logs/objectStore";

import { buildReloadBaseSource, loadReloadBaseInput } from "./baseSource";

describe("loadReloadBaseInput", () => {
  const platform = {file_id:"base", file_version_id:"base-v1", platform_version_id:"platform-v1", platform_config_set_id:"set"};

  it("blocks targets from multiple revisions before reading any platform source", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [platform] });
    await expect(loadReloadBaseInput({query} as Queryable, {} as ObjectStore, "org", "project", ["rev", "legacy"]))
      .rejects.toMatchObject({ details: { code: "reload-base-revision-conflict" } });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it.each(["legacy", "layered"])("loads the immutable revision bytes, overlay order and same-organization pins for a %s revision", async (kind) => {
    const names = ["entry.dts", "product.dts"];
    const content = ["/dts-v1/; / { bus: i2c {}; };", "/dts-v1/; /plugin/; &bus { value = <1>; };"];
    const revision = {platformVersionId:"platform-v1",entryFile:names[0],overlayOrder:[names[1]],includeSearchPaths:["headers"],
      status:"resolved",manifestState:"complete",preprocessing:null,declaredBuildInputs:{includeSearchPaths:[],defines:{}}};
    const rows = names.map((sourceName,i) => ({
      id:`member-${i}`, configRevisionId:"rev", fileId:i ? "overlay" : "base", fileVersionId:i ? "overlay-v1" : "base-v1",
      sourceName,role:i ? "overlay" : "base",sortOrder:i,organizationId:"org",projectId:"project",configSetId:"set",
      format:"dts",checksum:createHash("sha256").update(content[i]!).digest("hex"),sizeBytes:Buffer.byteLength(content[i]!),
      storageKey:sourceName,versionNumber:1,fileCount:2,totalBytes:Buffer.byteLength(content.join("")),
    }));
    const packageMounts = ["chip", "product"];
    const layers = kind === "layered" ? {
      schemaVersion: "dts-project-layers/v1", packageMounts, files: { "product.dts": "product.dts" },
      requiredPrivatePaths: [], projectProvidedPaths: [],
    } : null;
    const query = vi.fn().mockResolvedValueOnce({rows:[platform]}).mockResolvedValueOnce({rows:[revision]}).mockResolvedValueOnce({rows})
      .mockResolvedValueOnce({rows:[{layers}]});
    if (!layers) query.mockResolvedValueOnce({rows:[{pins:packageMounts.map(mountPath => ({resourceId:randomUUID(),versionId:randomUUID(),mountPath})),
      configSource:content[0],buildInputs:{includeSearchPaths:[],defines:{}}}]});
    const getBounded = vi.fn(async (key: string) => Buffer.from(content[names.indexOf(key)]!));
    const base = await loadReloadBaseInput({query} as Queryable, {getBounded} as unknown as ObjectStore, "org", "project", ["rev"]);
    expect(base).toMatchObject({reloadScope: { organizationId:"org", projectId:"project", configSetId:"set",
      platformVersionId:"platform-v1", configRevisionId:"rev" },
      platformConfig:{ entryFile:names[0],overlayOrder:[names[1]],includeSearchPaths:["headers"],
      platformPackageMounts: layers ? { packages: packageMounts, projectLayers: layers } : packageMounts, frozenPreprocessing:null }});
    expect(base.platformConfig?.files.get("product.dts")?.content).toBe(content[1]);
    expect(query).toHaveBeenCalledWith(expect.stringContaining("project_source_layers"), ["org", "rev", "platform-v1"]);
    expect(query.mock.calls.at(-1)?.[1]).toEqual(layers ? ["org", "rev", "platform-v1"] : ["org", "platform-v1"]);
    expect(getBounded).toHaveBeenCalledTimes(2);
  });
});

describe("buildReloadBaseSource", () => {
  it("puts the entry file ahead of overlay members regardless of listing order", () => {
    const source = buildReloadBaseSource([
      { fileName: "overlay.dtsi", role: "overlay", sortOrder: 2, content: "/dts-v1/;\n\n&amba { };\n" },
      { fileName: "board.dts", role: "base", sortOrder: 9, content: "/dts-v1/;\n\n/ { amba: amba { }; };\n" }
    ]);

    expect(source.indexOf("amba: amba")).toBeLessThan(source.indexOf("&amba"));
  });

  it("keeps a single preamble so the folded document compiles", () => {
    const source = buildReloadBaseSource([
      { fileName: "board.dts", role: "base", sortOrder: 0, content: "/dts-v1/;\n\n/ { amba: amba { }; };\n" },
      { fileName: "a.dtsi", role: "overlay", sortOrder: 1, content: "/dts-v1/;\n/plugin/;\n\n&amba { a = <1>; };\n" }
    ]);

    expect(source.match(/\/dts-v1\/;/g)).toHaveLength(1);
    expect(source).not.toContain("/plugin/;");
  });

  it("orders overlay members by manifest sort order", () => {
    const source = buildReloadBaseSource([
      { fileName: "second.dtsi", role: "overlay", sortOrder: 2, content: "&amba { b = <2>; };\n" },
      { fileName: "first.dtsi", role: "overlay", sortOrder: 1, content: "&amba { a = <1>; };\n" },
      { fileName: "board.dts", role: "base", sortOrder: 0, content: "/dts-v1/;\n\n/ { amba: amba { }; };\n" }
    ]);

    expect(source.indexOf("a = <1>")).toBeLessThan(source.indexOf("b = <2>"));
  });

  it("defines labels that no member declares, so an overlay-only project still compiles", () => {
    const source = buildReloadBaseSource([
      { fileName: "board.dts", role: "base", sortOrder: 0, content: "/dts-v1/;\n\n&charger { a = <1>; };\n" }
    ]);

    expect(source).toContain("charger: charger { };");
    expect(source).toContain("EPHEMERAL toolchain stub");
  });

  it("refuses an empty configuration set instead of compiling an empty tree", () => {
    expect(() => buildReloadBaseSource([])).toThrow(/at least one configuration-set member/);
  });
});
