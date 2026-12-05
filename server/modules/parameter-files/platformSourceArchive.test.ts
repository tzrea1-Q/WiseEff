import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import JSZip from "jszip";
import { configSetPackageManifestName, type ConfigSetSourcePackage } from "../contracts/dtoSchemas/configSetPackage";
import { readConfigSetPackage, readPlatformProjectSourceArchive } from "./configSetPackage";
import { generateSourceZip } from "../../../src/domain/dts/sourceZip";
import { projectSourcesManifestName } from "../../../src/domain/dts/projectSourcesArchive";
import { inspectProjectSourceArchive } from "./projectSourceDraftRoutes";

const checksum = (value: string) => `sha256:${createHash("sha256").update(value).digest("hex")}`;

function layeredExport() {
  const resourceId = randomUUID(), versionId = randomUUID(), memberId = randomUUID(), platformVersionId = randomUUID();
  const sharedPin = '/ { pin = <3>; };', buildInputs = {includeSearchPaths:[],defines:{}};
  const privateNames = ["boards/overlay.dts","pin.dtsi","modem_pin.dtsi","overlay_battery.dtsi","lcdkit3.0/default/devkit_lcd_kit.dtsi",
    "lcdkit3.0/cmm/devkit_lcd_kit.dtsi","hi11xx_connectivity_dto.dtsi"];
  const originals = new Map(privateNames.map((name, index) => [name, index === 0
    ? '/dts-v1/; /plugin/;\r\n/include/ "pin.dtsi"\r\n' : `\uFEFF/ { value = <${index}>; };\r\n`]));
  const files = new Map<string, Buffer>();
  const rows = [...originals].map(([name, content], sortOrder) => {
    const archivePath = "project/" + name;
    files.set(archivePath, Buffer.from(content));
    return {sourceName:name === "pin.dtsi" ? ".wiseeff/project/selected-pin.dtsi" : name, projectPath:name,
      archivePath,format:"dts" as const,role:sortOrder ? "include" as const : "overlay" as const,sortOrder,checksum:checksum(content)};
  });
  const shared = {resourceId,versionId,memberId}, pin = {resourceId,versionId,mountPath:""};
  const manifest: Extract<ConfigSetSourcePackage,{schemaVersion:"wiseeff-config-set/v3"}> = {
    schemaVersion:"wiseeff-config-set/v3",entryFile:"config.dts",platformVersionId,platformPins:[pin],includeSearchPaths:[],overlayOrder:[privateNames[0]!],
    formerRootOverlayFiles:[],declaredBuildInputs:buildInputs,resolvedBuildInputs:buildInputs,jsonSources:[],
    members:[...rows,{sourceName:"config.dts",archivePath:"platform/config.dts",format:"dts",role:"base",sortOrder:10,checksum:checksum("/dts-v1/; / {};")},
      {sourceName:"pin.dtsi",archivePath:`shared/${versionId}/pin.dtsi`,format:"dts",role:"include",sortOrder:11,checksum:checksum(sharedPin),shared}],
    sharedClosure:[{...pin,direct:true,digest:checksum("manifest"),manifest:{schemaVersion:"shared-dtsi/v1",buildInputs,externalReferences:[],includeGraph:[],
      members:[{id:memberId,sourceName:"pin.dtsi",checksum:checksum(sharedPin),sizeBytes:Buffer.byteLength(sharedPin),role:"include"}]}}],
    requiredPrivatePaths:["pin.dtsi"],projectProvidedPaths:[],
  };
  files.set("platform/config.dts",Buffer.from("/dts-v1/; / {};"));
  files.set(`shared/${versionId}/pin.dtsi`,Buffer.from(sharedPin));
  const write = () => files.set(configSetPackageManifestName,Buffer.from(JSON.stringify({sourcePackage:manifest})));
  write();
  return {originals,files,manifest,write,versionId};
}

it("restores only the project overlay and all six private originals using independent relative LCD and pin paths", async () => {
  const {originals, files, manifest,versionId} = layeredExport();
  const restored = readPlatformProjectSourceArchive(files);
  expect(restored.members.map(file=>[file.sourceName,file.content])).toEqual([...originals]);
  expect(restored.members.filter(file=>file.role==="overlay").map(file=>file.sourceName)).toEqual(["boards/overlay.dts"]);
  expect(restored.requiredPrivatePaths).toEqual(["pin.dtsi"]);
  expect(restored.platformVersionId).toBe(manifest.platformVersionId);
  expect(restored.ignored).toEqual(["platform/config.dts",`shared/${versionId}/pin.dtsi`]);
  const zip = new JSZip();
  for (const [name, bytes] of files) zip.file(name,bytes,{createFolders:false});
  await expect(readConfigSetPackage({name:"platform.zip",contentBase64:await zip.generateAsync({type:"base64"})})).rejects.toMatchObject({
    code:"CONFLICT",details:{reason:"platform-package-rebind",privateCount:7,overlayFile:"boards/overlay.dts",platformVersionId:manifest.platformVersionId},
  });
});

it("reads old v2 original paths while excluding the archived platform base and its pinned shared sources", () => {
  const {files,manifest} = layeredExport();
  const legacy = new Map<string, Buffer>();
  const members = manifest.members.map(({archivePath,projectPath,...member}) => {
    const sourceName = member.shared ? "common/pin.dtsi" : projectPath ?? member.sourceName;
    legacy.set(sourceName, files.get(archivePath)!);
    return {...member,sourceName};
  });
  legacy.set(configSetPackageManifestName,Buffer.from(JSON.stringify({sourcePackage:{...manifest,members,schemaVersion:"wiseeff-config-set/v2",
    platformPins:manifest.platformPins.map(pin=>({...pin,mountPath:"common"})),sharedClosure:manifest.sharedClosure.map(r=>({...r,mountPath:"common"}))}})));
  const restored = readPlatformProjectSourceArchive(legacy);
  expect(restored.members).toHaveLength(7);
  expect(restored.members.find(member=>member.sourceName==="pin.dtsi")?.content).toBe(files.get("project/pin.dtsi")!.toString());
  expect(restored.requiredPrivatePaths).toEqual([]);
  legacy.set("config.dts",Buffer.from("corrupt platform base"));
  expect(()=>readPlatformProjectSourceArchive(legacy)).toThrow(/校验/u);
});

it("requires exact inventory and ownership even for bytes which will not be restored", () => {
  const {files,manifest,write,versionId} = layeredExport();
  const shared = manifest.members.at(-1)!;
  shared.projectPath = "pin.dtsi"; write();
  expect(()=>readPlatformProjectSourceArchive(files)).toThrow(/归属/u);
  delete shared.projectPath;
  files.set(`shared/${versionId}/pin.dtsi`,Buffer.from("changed")); write();
  expect(()=>readPlatformProjectSourceArchive(files)).toThrow(/校验/u);
  const fresh = layeredExport();
  fresh.files.set("extra.dtsi",Buffer.from("unlisted"));
  expect(()=>readPlatformProjectSourceArchive(fresh.files)).toThrow(/清单/u);
  fresh.files.delete("extra.dtsi");
  fresh.manifest.members[1]!.sourceName = fresh.manifest.members[0]!.sourceName; fresh.write();
  expect(()=>readPlatformProjectSourceArchive(fresh.files)).toThrow(/重复/u);
});

it("restores a DEFLATE project archive with more than 16 MiB of frozen source, including repeated tables", async () => {
  const {files,manifest,write} = layeredExport();
  const table = Array.from({length:25700}, (_, index) =>
    `  pin-${index.toString(16)} { reg = <0x${(index * 0x123).toString(16)}>; bias-pull-up; };`).join("\n");
  const resource = manifest.sharedClosure[0]!;
  let rawBytes = 0;
  for (let i = 0; i < 14; i++) {
    const name = `table-${i}.dtsi`, content = `/ { /* generated display pin table ${i} */\n${table}\n};\n`;
    const archivePath = `shared/${resource.versionId}/${name}`, sum = checksum(content), memberId = randomUUID();
    const data = Buffer.from(content);
    rawBytes += data.length;
    files.set(archivePath,data);
    resource.manifest.members.push({id:memberId,sourceName:name,checksum:sum,sizeBytes:data.length,role:"include"});
    manifest.members.push({sourceName:name,archivePath,format:"dts",role:"include",sortOrder:20+i,checksum:sum,
      shared:{resourceId:resource.resourceId,versionId:resource.versionId,memberId}});
  }
  expect(rawBytes).toBeGreaterThan(16 * 1024 ** 2);
  write();
  const zipped = await generateSourceZip([...files].map(([name,content])=>({name,content})),configSetPackageManifestName,"download");
  expect(zipped.length).toBeLessThan(17 * 1024 ** 2);
  const restored = await inspectProjectSourceArchive({name:"tables.zip",contentBase64:Buffer.from(zipped).toString("base64")});
  expect(restored.members).toHaveLength(7);
  expect(restored.ignored).toHaveLength(16);
  expect(restored.platformVersionId).toBe(manifest.platformVersionId);
}, 30_000);

it("restores private-only original bytes, roles, required paths and suggested platform without shared data", async () => {
  const {originals,manifest} = layeredExport();
  const rows = [...originals].map(([sourceName,content], index) => ({sourceName,content,role:index===0?"overlay":"include"}));
  const metadata = {schemaVersion:"wiseeff-project-sources/v1",members:rows.map(({sourceName,role})=>({sourceName,role})),
    requiredPrivatePaths:manifest.requiredPrivatePaths,platformVersionId:manifest.platformVersionId};
  const bytes = await generateSourceZip([...rows.map(row=>({name:row.sourceName,content:row.content})),{
    name:projectSourcesManifestName,content:JSON.stringify(metadata)}],projectSourcesManifestName);
  const restored = await inspectProjectSourceArchive({name:"project.zip",contentBase64:Buffer.from(bytes).toString("base64")});
  expect(restored).toEqual({members:rows,ignored:[],requiredPrivatePaths:metadata.requiredPrivatePaths,platformVersionId:metadata.platformVersionId});
});

it("rejects raw source above 128 MiB before compression and handles a 2 MiB highly repetitive original", async () => {
  const file = new Uint8Array(2 * 1024 ** 2).fill(97);
  await expect(generateSourceZip(Array.from({length:65},(_,i)=>({name:`${i}.dtsi`,content:file}))))
    .rejects.toThrow(/128 MiB/u);
  const archive = await generateSourceZip([{name:"rare-large.dtsi",content:file}]);
  const restored = await inspectProjectSourceArchive({name:"repetitive.zip",contentBase64:Buffer.from(archive).toString("base64")});
  expect(restored.members[0]!.content.length).toBe(file.length);
}, 15_000);

it("allows a private backup above the ZIP upload budget to be downloaded and extracted with its directory manifest", async () => {
  const original = "/*" + randomBytes(1_400_000).toString("base64") + "*/\n/ {};\n";
  const files = Array.from({length:13},(_,index)=>({name:`table-${index}.dtsi`,content:original}));
  const metadata = {schemaVersion:"wiseeff-project-sources/v1",members:files.map(file=>({sourceName:file.name,role:"include"})),requiredPrivatePaths:[]};
  const entries = [...files,{name:projectSourcesManifestName,content:JSON.stringify(metadata)}];
  await expect(generateSourceZip(entries,projectSourcesManifestName)).rejects.toThrow(/17 MiB/u);
  const backup = await generateSourceZip(entries,projectSourcesManifestName,"download");
  expect(backup.length).toBeGreaterThan(17 * 1024 ** 2);
  const zip = await JSZip.loadAsync(backup);
  expect(JSON.parse(await zip.file(projectSourcesManifestName)!.async("string"))).toEqual(metadata);
  expect(await zip.file(files[0]!.name)!.async("string")).toBe(original);
}, 30_000);
