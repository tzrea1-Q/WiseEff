import type pg from "pg";
import { enableFixtureDtsHotReload, refreshAuthoritativeSource } from "../../modules/catalog-kernel/compiler/__fixtures__/catalogReleaseBundle";
import type { CatalogReleaseBundle } from "../../modules/catalog-kernel/compiler/types";
import { compileOrThrow, firstReleaseBundle, installPublishedReleaseA, X_DEFINITION_ID } from "../../modules/catalog-kernel/runtime/catalogChain.fixture";
import { createCatalogInstaller } from "../../modules/catalog-kernel/install/installer";
import { jsonCatalogReleaseSource } from "../../modules/catalog-kernel/interface";

export function reloadDefinitionFixtureBundle(enabled = true): CatalogReleaseBundle {
  const bundle = firstReleaseBundle();
  if (enabled) enableFixtureDtsHotReload(bundle.releases[0]!, X_DEFINITION_ID);
  return bundle;
}

export async function installReloadDefinitionFixture(pool: pg.Pool, bundle = reloadDefinitionFixtureBundle()) {
  return installPublishedReleaseA(pool, bundle);
}

export async function publishReloadDefinitionSuccessor(
  pool: pg.Pool,
  previous: CatalogReleaseBundle,
  change: { supportsDtsHotReload?: boolean; unit?: string; valueSchema?: { type: string; minimum?: number } }
) {
  const predecessor = previous.releases.at(-1)!;
  const next = structuredClone(predecessor) as Parameters<typeof refreshAuthoritativeSource>[0];
  const sequence = predecessor.manifest.release.sequence + 1;
  const previousRelease = compileOrThrow(previous).release;
  next.manifest.release = {
    ...next.manifest.release,
    id: `crel_acme_${sequence}`, version: `1.${sequence - 1}.0`, sequence,
    publishedAt: `2026-09-0${sequence}T00:00:00Z`,
    predecessor: { id: previousRelease.id, digest: previousRelease.digest }
  };
  const revised = next.documents.find((doc) => doc.kind === "definition" && doc.content.id === X_DEFINITION_ID);
  if (revised?.kind !== "definition") throw new Error("Missing successor definition");
  const revision = revised.content.revision;
  revision.number++;
  revision.id = `drev_acme_power_iin_max_${revision.number}`;
  if (change.supportsDtsHotReload === undefined) delete revision.supportsDtsHotReload;
  else revision.supportsDtsHotReload = change.supportsDtsHotReload;
  if (change.unit !== undefined) revision.unit = change.unit;
  if (change.valueSchema !== undefined) revision.valueSchema = change.valueSchema;
  refreshAuthoritativeSource(next);
  const bundle = { ...previous, targetReleaseId: next.manifest.release.id, releases: [...previous.releases, next] };
  const installed = await createCatalogInstaller(pool).installPublishedRelease({
    mode: "advance", expectedCurrent: previousRelease, source: jsonCatalogReleaseSource(bundle),
    expectedTargetDigest: compileOrThrow(bundle).aggregateDigest
  });
  if (!installed.ok) throw new Error(`Reload successor fixture installation failed: ${installed.error.kind}`);
  return { bundle, revisionId: revision.id };
}
