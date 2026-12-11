import { describe, expect, it, vi } from "vitest";
import { compileLocalizedVendorCatalogSuccessor } from "../../../../scripts/compile-vendor-catalog-release";
import { targetReleaseOf } from "../../catalog-publication/builder/bundleCodec";
import { firstAcmePredecessor } from "../../catalog-publication/builder/predecessorHarness";
import { planMarkdownImport } from "../../catalog-publication/import/markdownImport";
import { CatalogReleaseDigest, ParameterDefinitionId } from "../../parameter-catalog-contract";
import { exportDriverDocument } from "./exportDriverDocument";
import { cacheRevisionExportSnapshot } from "./revisionExportSnapshot";

describe("driver revision documents", () => {
  it("preserves retired-driver parameters as references and names drivers with no definitions", () => {
    const { first } = firstAcmePredecessor();
    const subject = first.documents.find(item => item.kind === "subject")!;
    const definition = first.documents.find(item => item.kind === "definition")!;
    const driver = { ...subject, content: { ...subject.content, lifecycle: "retired" as const } };
    const scope = { subjects: { kind: "all" }, definitions: { kind: "all" } } as const;
    const retired = exportDriverDocument({ ...first, documents: [driver, definition] }, driver.content.id, scope)!;
    expect(retired.skipped).toEqual([{ id: definition.content.id, reason: "retired" }]);
    expect(retired.document).toContain(definition.content.revision.documentation);
    expect(retired.document).toContain('"supportsDtsHotReload": false');
    expect(retired.document).not.toMatch(/^##? /mu);
    const empty = exportDriverDocument({ ...first, documents: [driver] }, driver.content.id, scope)!;
    expect(empty.skipped).toEqual([]);
    expect(empty.document).toContain(driver.content.selector.value);
    expect(empty.document).toContain("没有可见参数");
    const plan = planMarkdownImport(retired.document, "retired.md", first, [{ fileName: "empty.md", document: empty.document }]);
    expect(plan).toMatchObject({ noChange: true, changeSet: null, placementHints: [], entries: [
      { fileName: "retired.md", selector: driver.content.selector.value, outcome: "skip" },
      { fileName: "empty.md", selector: driver.content.selector.value, outcome: "skip" },
    ] });
  });

  it("exports each parameter's reload declaration under its own driver or child node", () => {
    const { first } = firstAcmePredecessor();
    const driver = first.documents.find((item) => item.kind === "subject")!;
    const definition = first.documents.find((item) => item.kind === "definition")!;
    const child = { ...driver, content: { ...driver.content, id: "csub_acme_battery",
      kind: "node-type" as const, canonicalKey: "node-type:battery", ownerSubjectId: driver.content.id,
      selector: { ...driver.content.selector, kind: "node-type-name" as const, value: "battery" }, subtype: {} } };
    const childDefinition = { ...definition, content: { ...definition.content, id: "pdef_acme_battery_iin",
      subjectId: child.content.id, revision: { ...definition.content.revision, supportsDtsHotReload: true } } };
    const source = { ...first, documents: [...first.documents, child, childDefinition] };
    const scope = { subjects: { kind: "all" }, definitions: { kind: "all" } } as const;
    const { document, skipped } = exportDriverDocument(source, driver.content.id, scope)!;
    expect(skipped).toEqual([]);
    const [driverBody, childBody] = document.split("\n# NodeType `battery`");
    expect(driverBody).toMatch(/^\| 支持 DTS 热重载 \| 否 \|$/mu);
    expect(childBody).toContain("parent: acme,power");
    expect(childBody).toMatch(/^\| 支持 DTS 热重载 \| 是 \|$/mu);
    expect(planMarkdownImport(document, "acme,power.md", source).noChange).toBe(true);
    const edited = document.replace(/^\| 支持 DTS 热重载 \| 是 \|$/mu, "| 支持 DTS 热重载 | 否 |");
    expect(planMarkdownImport(edited, "acme,power.md", source).changeSet).toMatchObject([
      { op: "revise-definition", definitionId: childDefinition.content.id, class: "semantic", content: { supportsDtsHotReload: false } },
    ]);
  });

  it("reimports an existing reference-only arm,amba-bus export alongside an editable driver", () => {
    const source = targetReleaseOf(compileLocalizedVendorCatalogSuccessor().bundle)!;
    const arm = source.documents.find(item => item.kind === "subject" && item.content.selector.value === "arm,amba-bus");
    if (arm?.kind !== "subject") throw new Error("arm,amba-bus fixture missing");
    const scope = { subjects: { kind: "all" }, definitions: { kind: "all" } } as const;
    const exported = exportDriverDocument(source, arm.content.id, scope)!;
    expect(exported.document).toContain("**arm,amba-bus / `interrupt-parent`**（仅供查阅，参数无法无损回导）");
    // Previously downloaded files can carry an older release ID, CRLF, and bare Markdown quote separators.
    const document = exported.document.replace(source.manifest.release.id, "crel_6a05a528ce5e4cac")
      .replace(/^> $/gmu, ">").replace(/\n/gu, "\r\n");
    const plan = (others: { fileName: string; document: string }[] = []) =>
      planMarkdownImport(document, "arm,amba-bus.md", source, others);
    expect(plan()).toMatchObject({ noChange: true, changeSet: null, placementHints: [], entries: [
      { selector: "arm,amba-bus", outcome: "skip", diagnostics: [{ field: "文档" }] },
    ] });

    const gpio = source.documents.find(item => item.kind === "definition" && item.content.subjectId === "csub_drv_sc8562" && item.content.propertyKey === "gpio_int");
    if (gpio?.kind !== "definition") throw new Error("sc8562 gpio_int fixture missing");
    const editable = exportDriverDocument(source, gpio.content.subjectId, {
      ...scope, definitions: { kind: "only", ids: [ParameterDefinitionId(gpio.content.id)], fingerprint: "gpio" },
    })!.document.replace(/^## `gpio_int` .+$/mu, "## `gpio_int` 已修订的显示名称");
    const mixed = plan([{ fileName: "gpio.md", document: editable }]);
    expect(mixed).toMatchObject({ noChange: false, entries: [
      { fileName: "arm,amba-bus.md", outcome: "skip" }, { fileName: "gpio.md", outcome: "revise" },
    ], changeSet: [{ op: "revise-definition", definitionId: gpio.content.id }], source: { parserVersion: "markdown-import/v4" } });
    for (const invalid of ["", "> 普通说明", document.split("\r\n")[0]!, editable.split("\n# Driver ")[0]!,
      document + "\r\n遗漏了标题的正文", document + "\r\n# Driver `arm,amba-bus`"]) {
      expect(plan([{ fileName: "bad.md", document: invalid }])).toMatchObject({ changeSet: null, noChange: false,
        entries: [{ outcome: "skip" }, { fileName: "bad.md", outcome: "error" }] });
    }
  });

  it("retains sc8562 gpio_int nested schema alongside its editable revision", () => {
    const source = targetReleaseOf(compileLocalizedVendorCatalogSuccessor().bundle)!;
    const gpio = source.documents.find(item => item.kind === "definition" && item.content.subjectId === "csub_drv_sc8562" && item.content.propertyKey === "gpio_int");
    if (gpio?.kind !== "definition") throw new Error("sc8562 gpio_int fixture missing");
    const item = exportDriverDocument(source, gpio.content.subjectId, {
      subjects: { kind: "all" }, definitions: { kind: "only", ids: [ParameterDefinitionId(gpio.content.id)], fingerprint: "gpio" },
    })!;
    expect(item.skipped).toEqual([]);
    expect(item.document).toContain("## `gpio_int`");
    const schemaBlock = item.document.match(/> ```json\n([\s\S]*?)\n> ```/u)![1]!.replace(/^> /gmu, "");
    expect(JSON.parse(schemaBlock)).toEqual({ valueSchema: gpio.content.revision.valueSchema });
    expect(gpio.content.revision.valueSchema).toMatchObject({ description: expect.any(String), items: { minItems: 3, maxItems: 3 } });
    expect(planMarkdownImport(item.document, "gpio.md", source)).toMatchObject({ noChange: true, entries: [{ definitionId: gpio.content.id }] });
  });

  it("shares concurrent reads, retries failures, and evicts superseded same-ID contents", async () => {
    const { first, compiled } = firstAcmePredecessor();
    const pin = compiled.release;
    const replacement = { ...pin, digest: CatalogReleaseDigest(`sha256:${"1".repeat(64)}`) };
    const changed = { ...first, manifest: { ...first.manifest, release: { ...first.manifest.release, digest: replacement.digest } } };
    const load = vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(null)
      .mockResolvedValueOnce(first).mockResolvedValueOnce(changed).mockResolvedValueOnce(changed);
    const read = cacheRevisionExportSnapshot(load);
    await expect(read(pin)).rejects.toThrow("unavailable");
    expect(await read(pin)).toBeNull();
    expect(await Promise.all([read(pin), read(pin)])).toEqual([first, first]);
    expect(Object.isFrozen((await read(pin))!.documents)).toBe(true);
    expect(load).toHaveBeenCalledTimes(3);
    expect(await read(replacement)).toBe(changed);
    expect(await read(pin)).toBeNull();
    expect(load).toHaveBeenCalledTimes(5);
  });
});
