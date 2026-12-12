import { randomUUID } from "node:crypto";
import { ApiError } from "../../shared/http/errors";
import type { ObjectStore } from "../logs/objectStore";
import { MAX_PARAMETER_SOURCE_BYTES } from "./jsonSource";
import { sourceRevisionDigest } from "./sourceRevisionService";
import { reportDtsStage } from "./dtsProgress";

// Use the attempt-owned store only. Drain every started write before surfacing
// failure, otherwise rollback cleanup could race a late successful upload.
export async function storeSharedSources(store: ObjectStore, organizationId: string,
  contents: ReadonlyMap<string, string>, sources: readonly { fileId: string; checksum: string }[]) {
  const keys = new Map<string, string>();
  const width = 4;
  for (let offset = 0; offset < sources.length; offset += width) {
    const batch = sources.slice(offset, offset + width);
    const results = await Promise.allSettled(batch.map(async source => {
      const { storageKey } = await store.put({ organizationId, fileName: randomUUID() + ".dtsi",
        contentType: "text/plain", bytes: Buffer.from(contents.get(source.fileId)!) });
      const bytes = await store.getBounded!(storageKey, MAX_PARAMETER_SOURCE_BYTES);
      if (sourceRevisionDigest(bytes) !== source.checksum.replace(/^sha256:/, ""))
        throw new ApiError("CONFLICT", "共享来源快照写入校验失败，配置未改变。", { reason: "configuration-addition-stale" });
      keys.set(source.fileId, storageKey);
      reportDtsStage("files", { completed: keys.size, total: sources.length });
    }));
    for (const result of results) if (result.status === "rejected") throw result.reason;
  }
  return keys;
}
