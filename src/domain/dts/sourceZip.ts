import type JSZip from "jszip";
import { configSetPackageLimits } from "./sourceCapacity";

type SourceFile = {name:string;content:string | Uint8Array | ArrayBuffer};
const mib = 1024 * 1024;

/** Stop the compressor as soon as a ZIP can no longer fit in the API request. */
function serialize(zip: JSZip, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const stream = zip.generateInternalStream({type:"uint8array",compression:"DEFLATE",compressionOptions:{level:3}});
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    stream.on("data", (chunk: Uint8Array) => {
      size += chunk.length;
      if (size > limit) {
        stream.pause();
        reject(new Error(`压缩后的 ZIP 已超过 ${limit / mib} MiB（已生成 ${size} 字节）。完整包过大时可在「项目源码」中单独下载和导入项目私有文件。`));
      } else chunks.push(chunk);
    });
    stream.on("error", reject);
    stream.on("end", () => {
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
      resolve(bytes);
    });
    stream.resume();
  });
}

/** Match the bounded ZIP reader's 200:1 expansion guard. Very repetitive
 * originals are stored without compression where a DEFLATE entry would exceed it. */
export async function generateSourceZip(files: readonly SourceFile[], manifestName?: string, use: "upload" | "download" = "upload"): Promise<Uint8Array<ArrayBuffer>> {
  const {default:JSZip} = await import("jszip");
  const zip = new JSZip(), content = new Map<string,SourceFile["content"]>();
  const limits = configSetPackageLimits;
  let total = 0, count = 0;
  for (const file of files) {
    if (content.has(file.name)) throw new Error(`${file.name}：ZIP 中重复的文件路径。`);
    const size = typeof file.content === "string" ? new TextEncoder().encode(file.content).length : file.content.byteLength;
    const metadata = file.name === manifestName;
    const limit = metadata ? limits.maxManifestBytes : limits.maxFileBytes;
    if (size > limit) throw new Error(`${file.name} 有 ${size} 字节，上限为 ${limit / mib} MiB。`);
    if (!metadata) { count++; total += size; }
    if (count > limits.maxFiles || total > limits.maxTotalBytes)
      throw new Error(`已选择 ${count} 个源码、${total} 字节，上限为 ${limits.maxFiles} 个、${limits.maxTotalBytes / mib} MiB。`);
    content.set(file.name,file.content);
    zip.file(file.name,file.content,{createFolders:false});
  }
  // Downloaded backups can also be restored as an extracted project directory.
  // Allow for both ZIP headers and the bounded UTF-8 path of every member.
  const outputLimit = use === "upload" ? limits.maxArchiveBytes : limits.maxTotalBytes + limits.maxManifestBytes + (count + 1) * 2304 + 22;
  const bytes = await serialize(zip, outputLimit);
  const view = new DataView(bytes.buffer), end = bytes.length - 22;
  // JSZip generated this non-ZIP64 archive without an archive comment or directory entries.
  let at = view.getUint32(end + 16, true), inflated = 0, projected = bytes.length, changed = false;
  const candidates: Array<{name:string;size:number;compressed:number}> = [];
  for (let i = 0; i < content.size; i++) {
    const compressed = view.getUint32(at + 20,true), size = view.getUint32(at + 24,true), nameBytes = view.getUint16(at + 28,true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameBytes));
    candidates.push({name,size,compressed}); inflated += size;
    at += 46 + nameBytes + view.getUint16(at + 30,true) + view.getUint16(at + 32,true);
  }
  // Largest entries first. Replacing only the necessary ones also preserves the aggregate ratio budget.
  for (const entry of candidates.sort((a,b) => b.size - a.size)) {
    if (entry.size <= Math.max(mib, entry.compressed * 200) && inflated <= Math.max(mib, projected * 200)) continue;
    zip.file(entry.name, content.get(entry.name)!, {compression:"STORE",createFolders:false});
    projected += entry.size - entry.compressed;
    changed = true;
  }
  return changed ? serialize(zip, outputLimit) : bytes;
}
