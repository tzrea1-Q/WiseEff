import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { sharedDtsiArchiveInputSchema, sharedDtsiDraftInputSchema, sharedDtsiImportLimits, sharedDtsiImportPreviewSchema } from "../contracts/dtoSchemas/sharedDtsi";
import { inspectSharedDtsiArchive } from "./import";
import { inputMembers } from "./service";

const sources = (count: number) => Array.from({length:count}, (_, i) => ({sourceName:`source-${i}.dtsi`, content:"/ {};"}));
const draft = (members: ReturnType<typeof sources>) => ({name:"Platform", sourceName:"source-0.dtsi", content:"", changeDescription:"", members});
const archive = async (zip: JSZip) => ({name:"Platform", sourceName:"common.dtsi", content:"", changeDescription:"",
  archive:{name:"platform.zip", contentBase64:await zip.generateAsync({type:"base64"})}});

describe("shared source package capacity", () => {
  it.each([128,129,1024])("accepts %i source members in drafts and import previews", count => {
    const members = sources(count);
    expect(inputMembers(sharedDtsiDraftInputSchema.parse(draft(members)))).toHaveLength(count);
    expect(sharedDtsiImportPreviewSchema.parse({members, ignored:["README"]}).members).toHaveLength(count);
  });

  it("reports the measured member count and the single-package limit", () => {
    const members = sources(1025);
    expect(() => sharedDtsiDraftInputSchema.parse(draft(members))).toThrow(/共享 DTSI 包.*1025.*1024/u);
    expect(() => inputMembers(draft(members))).toThrow(/共享 DTSI 包.*1025.*1024/u);
  });

  it("counts UTF-8 bytes per original and across the package", () => {
    const fileBytes = sharedDtsiImportLimits.maxFileBytes;
    const content = "é".repeat(fileBytes / 2);
    expect(() => sharedDtsiDraftInputSchema.parse(draft([{sourceName:"one.dtsi", content:content + "a"}]))).toThrow(/2097153 字节.*2 MiB/u);
    const members = sources(8).map(member => ({...member, content}));
    expect(inputMembers(draft(members))).toHaveLength(8);
    expect(() => inputMembers(draft([...members, {sourceName:"extra.dtsi", content:"a"}]))).toThrow(/16777217 字节.*16 MiB/u);
  });

  it("counts supported ZIP members separately from ignored originals", async () => {
    const zip = new JSZip();
    for (const original of sources(1024)) zip.file(original.sourceName, original.content);
    zip.file("README", "Package notes");
    const input = await archive(zip);
    expect(sharedDtsiArchiveInputSchema.safeParse({archive:input.archive}).success).toBe(true);
    const loaded = await inspectSharedDtsiArchive(input);
    expect(loaded.input.members).toHaveLength(1024);
    expect(loaded.ignored).toEqual(["README"]);
    zip.file("one-more.dtsi", "/ {};");
    await expect(inspectSharedDtsiArchive(await archive(zip))).rejects.toThrow(/1025.*1024/u);
  });

  it("keeps the compressed ZIP limit separate from decoded source bytes", async () => {
    const max = sharedDtsiImportLimits.maxArchiveBytes;
    const atLimit = {name:"edge.zip", contentBase64:Buffer.alloc(max).toString("base64")};
    expect(sharedDtsiArchiveInputSchema.safeParse({archive:atLimit}).success).toBe(true);
    const over = {...atLimit, contentBase64:Buffer.alloc(max + 1).toString("base64")};
    await expect(inspectSharedDtsiArchive({...draft([]), sourceName:"common.dtsi", members:undefined, archive:over})).rejects.toThrow(/8388609.*8388608/u);
  });
});
