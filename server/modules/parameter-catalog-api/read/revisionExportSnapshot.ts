import { freezeCatalogJson } from "../../catalog-kernel/compiler";
import type { CatalogReleaseNode } from "../../catalog-kernel/compiler/types";
import type { CatalogReleasePin } from "../../parameter-catalog-contract";
import type { CatalogReadPorts } from "./types";

/** One immutable source per router. Request authorization and current-pin checks precede every lookup. */
export function cacheRevisionExportSnapshot(load: NonNullable<CatalogReadPorts["loadRevisionExportSnapshot"]>) {
  let current: { pin: CatalogReleasePin; result: Promise<CatalogReleaseNode | null> } | undefined;
  return async (pin: CatalogReleasePin) => {
    if (current?.pin.id === pin.id && current.pin.digest === pin.digest) return current.result;
    const result = load(pin).then(source => source?.manifest.release.id === pin.id && source.manifest.release.digest === pin.digest
      ? freezeCatalogJson(source) : null);
    current = { pin, result };
    let source: CatalogReleaseNode | null = null;
    try {
      source = await result;
      return source;
    } finally {
      if (!source && current?.result === result) current = undefined;
    }
  };
}
