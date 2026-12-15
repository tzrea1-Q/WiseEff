import { gzipSync } from "node:zlib";
import type { Plugin } from "vite";

type Chunk = { imports: readonly string[]; moduleIds: readonly string[]; code: string };

// fec080b ships about 829 KiB compressed on first load. Allow normal build
// variance, but never let a route-specific UI dependency move into startup.
const maxEntryBytes = 860 * 1024;

export function checkEntryBudget(entries: string[], chunks: Map<string, Chunk>) {
  // Test fixtures are excluded from production UI counts. Check the entire
  // emitted graph, including lazy imports and modules reached via barrels.
  for (const [name, chunk] of chunks) {
    // Vite also maps the unused Copilot styles to src/test/empty.css.
    const fixture = chunk.moduleIds.find(id => /(?:^|\/)src\/test\/(?!empty\.css$)/.test(id.replaceAll("\\", "/")));
    if (fixture) throw new Error("Test fixture reached production via " + name + ": " + fixture);
  }
  const visited = new Set<string>();
  let bytes = 0;
  function include(name: string) {
    const chunk = chunks.get(name);
    if (!chunk || visited.has(name)) return;
    visited.add(name);
    if (chunk.moduleIds.some(id => /\/node_modules\/(?:antd|@ant-design\/icons)\//.test(id.replaceAll("\\", "/")))) {
      throw new Error("Ant Design reached the initial bundle via " + name + ". Keep controls in lazy routes.");
    }
    bytes += gzipSync(chunk.code, { level: 9 }).length;
    chunk.imports.forEach(include);
  }
  entries.forEach(include);
  if (bytes > maxEntryBytes) throw new Error("Initial JavaScript exceeds 860 KiB gzip: " + bytes + " bytes");
  return bytes;
}

export function uiEntryBudget(): Plugin {
  return {
    name: "wiseeff-ui-entry-budget",
    apply: "build",
    enforce: "post",
    generateBundle: {
      order: "post",
      handler(_, bundle) {
        const chunks = new Map<string, Chunk>();
        const entries: string[] = [];
        for (const item of Object.values(bundle)) {
          if (item.type !== "chunk") continue;
          chunks.set(item.fileName, item);
          if (item.isEntry) entries.push(item.fileName);
        }
        const bytes = checkEntryBudget(entries, chunks);
        this.info("Initial JavaScript (gzip): " + bytes + " bytes");
      }
    }
  };
}
