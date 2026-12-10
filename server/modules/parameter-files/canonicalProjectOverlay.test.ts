import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { resolveDts } from "../dts";
import type { CanonicalSourceManifest } from "./canonicalSource";
import { projectParameterOverlay, renderProjectParameterOverlay } from "./canonicalProjectOverlay";
import { createDtsToolchainRunner, resolveDtsToolchainCommands } from "./dtsToolchain";

const defaults = "/ { wireless_charger { limit = <1>; }; other { limit = <1>; }; };\n";
const existingFragment = '/ { fragment@0 { target-path = "/other"; __overlay__ { preserved = <7>; }; }; };\n';
const database = { query: async () => { throw new Error("A revision without a platform needs no database reads"); } };
const pinned = {
  property_name: "limit", raw_text: "<1>", start_offset: defaults.indexOf("<1>"), end_offset: defaults.indexOf("<1>") + 3,
  logical_node_locator: "/wireless_charger", node_locator: "/wireless_charger", compatible: null,
};

function fixture(fragmentInInclude = false) {
  const overlay = "/dts-v1/;\n/plugin/;\n" + (fragmentInInclude ? '/include/ "fragment.dtsi"\n' : existingFragment);
  const files = [
    { name: "base.dts", role: "base", content: '/dts-v1/;\n/include/ "defaults.dtsi"\n/ { compatible = "test,board"; };\n' },
    { name: "defaults.dtsi", role: "include", content: defaults },
    { name: "overlay.dts", role: "overlay", content: overlay },
    ...(fragmentInInclude ? [{ name: "fragment.dtsi", role: "include", content: existingFragment }] : []),
  ];
  const members = files.map(({ name, role, content }, sortOrder) => {
    const checksum = createHash("sha256").update(content).digest("hex");
    return {
      memberId: name, fileId: name, fileVersionId: name + "-v1", sourceName: name, role,
      sortOrder, format: "dts" as const, checksum, sizeBytes: Buffer.byteLength(content),
      ...(name === "defaults.dtsi" && { sharedReference: { referenceId: "ref", resourceId: "resource",
        versionId: "version", version: 1, memberId: name, digest: checksum, readOnly: true as const } }),
    };
  });
  const manifest: CanonicalSourceManifest = {
    organizationId: "org", projectId: "project", bindingId: "binding", definitionId: "definition",
    projectValueId: "value", sourcePinId: "pin", sourceOccurrenceId: "occurrence", configSetId: "set",
    configRevisionId: "revision", fileId: "defaults.dtsi", fileVersionId: "defaults.dtsi-v1", format: "dts",
    logicalNodeId: "charger", configurationInstanceId: null, configurationSchemaSubjectId: null, rootPointer: null,
    entryFile: "base.dts", includeSearchPaths: ["."], overlayOrder: ["overlay.dts"], locator: {},
    valueState: "present", baseSourcePinId: null, deleteRequestId: null, deleteProof: null, members,
  };
  return { manifest, files, overlay };
}

describe("project parameter overlay", () => {
  it.each(["charging", "thermal", "misc"])("selects a writable overlay with the legacy %s role", role => {
    const { manifest } = fixture();
    const member = manifest.members.find(entry => entry.sourceName === "overlay.dts")!;
    member.role = role;
    expect(projectParameterOverlay(manifest)).toBe(member);
  });

  it("requires a writable overlay in the frozen build order for a shared origin", () => {
    const { manifest } = fixture();
    manifest.overlayOrder = [];
    expect(() => projectParameterOverlay(manifest)).toThrowError(expect.objectContaining({
      details: { reason: "project-override-target-required" },
    }));
  });

  it("rejects the identical value span of a sibling in the same pinned file", async () => {
    const { manifest, files } = fixture();
    const start = defaults.lastIndexOf("<1>");
    await expect(renderProjectParameterOverlay(database, manifest, files, projectParameterOverlay(manifest)!, "<2>",
      { ...pinned, start_offset: start, end_offset: start + 3 })).rejects.toMatchObject({
      details: { reason: "override-origin-ambiguous" },
    });
  });

  it.each([false, true])("compiles and applies the appended fragment with fragment@0 in an include = %s", async fragmentInInclude => {
    const { manifest, files, overlay } = fixture(fragmentInInclude);
    const target = projectParameterOverlay(manifest)!;
    const { after } = await renderProjectParameterOverlay(database, manifest, files, target, "<2>", pinned);
    expect(after.slice(0, overlay.length)).toBe(overlay);
    expect(after.slice(overlay.length)).toContain('target-path = "/wireless_charger"');
    const compiled = await createDtsToolchainRunner().compileEffectiveDtb({
      entryFile: manifest.entryFile!, includeSearchPaths: manifest.includeSearchPaths, overlayOrder: manifest.overlayOrder,
      platformPackageMounts: [], files: new Map(files.map(file => [file.name, { content: file.name === target.sourceName ? after : file.content }])),
    });
    expect(compiled.ok, JSON.stringify(compiled.diagnostics)).toBe(true);
    const dump = spawnSync(resolveDtsToolchainCommands().dtc, ["-I", "dtb", "-O", "dts"], { input: compiled.effectiveDtb, encoding: "utf8" });
    expect(dump.status, dump.stderr).toBe(0);
    const nodes = resolveDts(dump.stdout).nodes;
    function cell(path: string, name: string) {
      const property = nodes.find(node => node.nodePath === path)?.properties.find(entry => entry.name === name);
      return Number(property?.rawText.slice(1, -1));
    }
    expect(cell("wireless_charger", "limit")).toBe(2);
    expect(cell("other", "limit")).toBe(1);
    expect(cell("other", "preserved")).toBe(7);
  });
});
