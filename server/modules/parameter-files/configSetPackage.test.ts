import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { createHash, randomUUID } from "node:crypto";
import { createRouter } from "../../shared/http/router";
import { createHttpServer } from "../../shared/http/server";
import { requestJson } from "../../test/testClient";
import { makeTestAuthContext } from "../../testing/authContext";
import { registerParameterFileRoutes } from "./routes";
import { readConfigSetPackage } from "./configSetPackage";
import { configSetPackageManifestName } from "../contracts/dtoSchemas/configSetPackage";

describe("complete source package public import boundary", () => {
  it("accepts 4096 original sources and reports the count for the 4097th", async () => {
    const zip = new JSZip();
    for (let i = 0; i < 4096; i++) zip.file(`part-${i}.dtsi`, "/ {};");
    const archive = async () => ({name:"sources.zip", contentBase64:await zip.generateAsync({type:"base64"})});
    const selected = await readConfigSetPackage(await archive());
    expect(selected.manifest.members).toHaveLength(4096);
    zip.file(configSetPackageManifestName, JSON.stringify({sourcePackage:selected.manifest}));
    expect((await readConfigSetPackage(await archive())).contents.size).toBe(4096);
    zip.file("extra.dtsi", "/ {};");
    await expect(readConfigSetPackage(await archive())).rejects.toThrow(/4097.*4096/u);
    zip.remove(configSetPackageManifestName);
    await expect(readConfigSetPackage(await archive())).rejects.toThrow(/4097.*4096/u);
  });

  it("limits input ZIP, original member and raw package bytes independently", async () => {
    const mib = 1024 * 1024;
    const zip = new JSZip();
    const archive = async () => ({name:"sizes.zip", contentBase64:await zip.generateAsync({type:"base64"})});
    zip.file("large.dtsi", "a".repeat(2 * mib + 1));
    await expect(readConfigSetPackage(await archive())).rejects.toThrow(/large\.dtsi.*2097153.*2 MiB/u);
    zip.remove("large.dtsi");
    const full = "a".repeat(2 * mib);
    for (let i = 0; i < 8; i++) zip.file(`part-${i}.dtsi`, full);
    expect((await readConfigSetPackage(await archive())).contents.size).toBe(8);
    zip.file("one-byte.dtsi", "a");
    await expect(readConfigSetPackage(await archive())).rejects.toThrow(/原始源码.*16777217.*16 MiB/u);
    const oversizedZIP = Buffer.alloc(17 * mib + 1).toString("base64");
    await expect(readConfigSetPackage({name:"sizes.zip", contentBase64:oversizedZIP})).rejects.toThrow(/17825793.*17825792/u);
  });
  it("preflights raw sources with the existing archive bounds and rejects invalid original paths and formats",async()=>{
    const zip=new JSZip();zip.file("src/board.dts",'\uFEFF/dts-v1/;\r\n/ {};\r\n',{createFolders:false});
    const input=async()=>({name:"raw.zip",contentBase64:await zip.generateAsync({type:"base64"})});
    const selected=await readConfigSetPackage(await input());expect(selected.needsSelection).toBe(true);expect(selected.contents.get("src/board.dts")).toBe('\uFEFF/dts-v1/;\r\n/ {};\r\n');
    zip.file("unrelated.csv","value,1");await expect(readConfigSetPackage(await input())).rejects.toMatchObject({code:"VALIDATION_FAILED"});zip.remove("unrelated.csv");
    zip.file("../outside.dtsi","/ {};");await expect(readConfigSetPackage(await input())).rejects.toMatchObject({code:"VALIDATION_FAILED"});zip.remove("../outside.dtsi");
    zip.file("invalid.dtsi",new Uint8Array([0xff,0xfe]));await expect(readConfigSetPackage(await input())).rejects.toMatchObject({code:"VALIDATION_FAILED"});
  });
  it("recognizes the project package preview route before requiring its runtime", async () => {
    const router = createRouter();
    registerParameterFileRoutes(router, { getCurrentAuthContext: () => makeTestAuthContext() });
    const zip = new JSZip();
    zip.file("board.dts", '/dts-v1/; / { model = "original"; };');
    const result = await requestJson(createHttpServer(router), "/api/v1/projects/new-project/config-set-import/preview", {
      method: "POST", body: JSON.stringify({ archive: { name: "configuration.zip", contentBase64: await zip.generateAsync({ type: "base64" }) }, ownership: "reuse", name: "Imported" })
    });
    expect(result.status).toBe(500);
    expect(result.bodyText).toContain("storage");
  });

  it("routes platform source packages to the pinned overlay workflow instead of creating legacy project files", async () => {
    const platformVersionId = randomUUID();
    const files = new Map([["config.dts", "/dts-v1/; / {};"], ["boards/product.dtso", "/dts-v1/; /plugin/; &{/} { enabled; };"]]);
    const members = [...files].map(([sourceName, source], sortOrder) => ({ sourceName, format:"dts", role:sortOrder ? "overlay" : "base",
      sortOrder, checksum:`sha256:${createHash("sha256").update(source).digest("hex")}` }));
    const buildInputs = {includeSearchPaths:[], defines:{}};
    const sourcePackage = {schemaVersion:"wiseeff-config-set/v2", platformVersionId, platformPins:[], entryFile:"config.dts", overlayOrder:["boards/product.dtso"],
      includeSearchPaths:[], declaredBuildInputs:buildInputs, resolvedBuildInputs:buildInputs, members, sharedClosure:[], jsonSources:[]};
    const zip = new JSZip();
    for (const [name, content] of files) zip.file(name, content, {createFolders:false});
    const archive = async () => ({name:"platform.zip", contentBase64:await zip.generateAsync({type:"base64"})});
    zip.file(configSetPackageManifestName, JSON.stringify({sourcePackage}));
    await expect(readConfigSetPackage(await archive())).rejects.toMatchObject({code:"CONFLICT",
      details:{reason:"platform-package-rebind", platformVersionId, overlayFile:"boards/product.dtso"}});
    zip.file(configSetPackageManifestName, JSON.stringify({sourcePackage:{...sourcePackage, schemaVersion:"wiseeff-config-set/v1"}}));
    await expect(readConfigSetPackage(await archive())).rejects.toMatchObject({code:"VALIDATION_FAILED"});
  });

  it("retains exact BOM/CRLF comments and directories while ignoring archived project and approval identities", async () => {
    const source = '\uFEFF/dts-v1/;\r\n// original comment\r\n/ { model = "original"; };\r\n';
    const zip = new JSZip();
    zip.file("boards/vendor/board.dts", source);
    zip.file(configSetPackageManifestName, JSON.stringify({ projectId:"forged-project", organizationId:"foreign", bindingId:"old-binding", approvalId:"old-approval",
      sourcePackage:{schemaVersion:"wiseeff-config-set/v1", entryFile:"boards/vendor/board.dts",includeSearchPaths:["."], overlayOrder:[],
        declaredBuildInputs:{includeSearchPaths:["."],defines:{}},resolvedBuildInputs:{includeSearchPaths:["."],defines:{}},
        members:[{sourceName:"boards/vendor/board.dts",format:"dts",role:"base",sortOrder:0,checksum:`sha256:${createHash("sha256").update(source).digest("hex")}`,
          fileId:"old-file",fileVersionId:"old-version", bindingId:"old-binding"}], sharedClosure:[],jsonSources:[]}}));
    const archive={name:"config.zip",contentBase64:await zip.generateAsync({type:"base64"})};
    const imported = await readConfigSetPackage(archive);
    expect(imported.contents.get("boards/vendor/board.dts")).toBe(source);
    expect(JSON.stringify(imported.manifest)).not.toMatch(/forged-project|foreign|old-binding|old-approval|old-file|old-version/u);
    zip.file("boards/vendor/board.dts", source.replace("original", "tampered"));
    await expect(readConfigSetPackage({ ...archive,contentBase64:await zip.generateAsync({type:"base64"}) })).rejects.toMatchObject({code:"VALIDATION_FAILED"});
    zip.file("../outside.dtsi", source);
    await expect(readConfigSetPackage({ ...archive,contentBase64:await zip.generateAsync({type:"base64"}) })).rejects.toMatchObject({code:"VALIDATION_FAILED"});
  });
});
