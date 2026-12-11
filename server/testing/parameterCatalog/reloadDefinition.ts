import type pg from "pg";
import { enableFixtureDtsHotReload, refreshAuthoritativeSource, validCatalogReleaseBundle } from "../../modules/catalog-kernel/compiler/__fixtures__/catalogReleaseBundle";
import { compileOrThrow, firstReleaseBundle, installPublishedReleaseA, X_DEFINITION_ID, X_REVISION_2 } from "../../modules/catalog-kernel/runtime/catalogChain.fixture";
import { createCatalogInstaller } from "../../modules/catalog-kernel/install/installer";
import { jsonCatalogReleaseSource } from "../../modules/catalog-kernel/interface";
import { DefinitionRevisionId, type CatalogReleasePin } from "../../modules/parameter-catalog-contract";

export async function installReloadDefinitionFixture(pool: pg.Pool) {
  const bundle = firstReleaseBundle();
  enableFixtureDtsHotReload(bundle.releases[0]!, X_DEFINITION_ID);
  return installPublishedReleaseA(pool, bundle);
}

/** Publish an immutable successor that drops the declaration without adopting it in any project. */
export async function publishReloadDisabledSuccessor(pool: pg.Pool, current: CatalogReleasePin) {
  const bundle = validCatalogReleaseBundle();
  const [previous, successor] = bundle.releases;
  enableFixtureDtsHotReload(previous!, X_DEFINITION_ID);
  const next = successor as Parameters<typeof refreshAuthoritativeSource>[0];
  next.manifest.release.predecessor = { id: previous!.manifest.release.id, digest: previous!.manifest.release.digest };
  const revised = next.documents.find((doc) => doc.kind === "definition" && doc.content.id === X_DEFINITION_ID);
  if (revised?.kind !== "definition") throw new Error("Missing successor definition");
  revised.content.revision.id = X_REVISION_2;
  revised.content.revision.number = 2;
  refreshAuthoritativeSource(next);
  const installed = await createCatalogInstaller(pool).installPublishedRelease({
    mode: "advance", expectedCurrent: current, source: jsonCatalogReleaseSource(bundle),
    expectedTargetDigest: compileOrThrow(bundle).aggregateDigest
  });
  if (!installed.ok) throw new Error(`Reload successor fixture installation failed: ${installed.error.kind}`);
  return DefinitionRevisionId(X_REVISION_2);
}
