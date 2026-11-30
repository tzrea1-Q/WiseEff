import type pg from "pg";
import { timeCatalogStage } from "../../../observability/catalogPublicationStages";
import { buildCatalogInstallProof, compileCatalogRelease, isCatalogInstallProof } from "../../catalog-kernel/compiler/index";
import { acquireCurrentPointerLockExclusive } from "../../catalog-kernel/install/lockProtocol";
import { asQueryable, setSynchronizerRole } from "../../catalog-kernel/install/publicationActivation";
import { targetReleaseOf } from "../builder/bundleCodec";
import { ACTIVATION_CHECKPOINT_VERSION, activationCheckpointVersions, admitCompiledReleaseSchemas } from "../builder/capabilities";
import { identitySnapshotOf } from "../builder/identitySnapshot";
import { restoreSpellingEvidence } from "../persistence/driverIdentityHistory";
import { lockCheckpointEpoch, previewSnapshotFromCheckpoint, putActivationCheckpoint,
  readActivationCheckpoint, readActivationCheckpointProof, readCheckpointEpoch } from "../persistence/activationCheckpoint";
import { decodeStoredArtifact, getValidatedPreviewSnapshot, putValidatedPreviewSnapshot, readArtifactLineage } from "../persistence/store";

// Coalesce expensive prewarms across manager processes. Publication takes the
// pointer lock only during the final compare-and-insert transaction.
const lockKey = "hashtextextended('wiseeff.catalog-publication.prewarm/v1', 0)";

async function loadCurrent(client: pg.PoolClient) {
  const db = asQueryable(client);
  const epoch = await readCheckpointEpoch(db);
  if (!epoch) throw new Error("checkpoint-migration-required");
  const current = (await db.query<{ digest: string }>(
    `select r.release_digest as digest from parameter_catalog.catalog_state s
       join parameter_catalog.catalog_releases r on r.id = s.current_catalog_release_id where s.singleton`,
  )).rows[0];
  if (!current) return { status: "no-current-release" } as const;
  const { digest } = current;
  const preview = await getValidatedPreviewSnapshot(db, digest);
  if (!preview.ok && preview.error.kind !== "not-found") throw new Error("invalid-preview-checkpoint");
  const checkpoint = await readActivationCheckpoint(db, digest, activationCheckpointVersions, epoch);
  if (checkpoint) {
    const { proof } = checkpoint;
    if (!isCatalogInstallProof(proof) || proof.releaseId !== checkpoint.target.manifest.release.id ||
        proof.releaseDigest !== digest || proof.sequence !== checkpoint.target.manifest.release.sequence ||
        proof.compiledReleaseDigest !== checkpoint.compiledReleaseDigest ||
        proof.toolchainDigest !== checkpoint.toolchainDigest || proof.materializationFingerprint !== checkpoint.materializationFingerprint) {
      throw new Error("invalid-activation-checkpoint");
    }
    if (checkpoint.version === ACTIVATION_CHECKPOINT_VERSION) {
      if (preview.ok) return { status: "already-warm" } as const;
      return { status: "repair-preview", preview: previewSnapshotFromCheckpoint(checkpoint.target, proof),
        storageFormat: checkpoint.storageFormat, epoch, proofChecksum: checkpoint.proofChecksum,
        targetChecksum: checkpoint.targetChecksum } as const;
    }
    // Upgrade old immutable rows by appending a new certificate. Only replay
    // historical sources when the installed projection cannot recover a missing key.
    const recovered = await restoreSpellingEvidence(db, checkpoint.target, proof);
    if (recovered.driverSpellings && recovered.divergentNonDriverKeys) {
      return { status: "prepared", checkpoint: { ...checkpoint, proof: recovered, version: ACTIVATION_CHECKPOINT_VERSION },
        preview: preview.ok ? preview.value : previewSnapshotFromCheckpoint(checkpoint.target, recovered),
        storageFormat: checkpoint.storageFormat } as const;
    }
  }
  const lineage = await readArtifactLineage(db, digest);
  if (!lineage.ok) throw new Error("prewarm-current-artifact-unreadable");
  return { status: "loaded", epoch, lineage: lineage.value } as const;
}

// This frame owns the physical history. Its caller can compile the decoded
// bundle without retaining the database buffers, including a legacy full base.
async function readCurrentBundle(client: pg.PoolClient) {
  await client.query("begin isolation level repeatable read read only");
  await setSynchronizerRole(client);
  const current = await loadCurrent(client);
  await client.query("commit");
  if (current.status !== "loaded") return current;
  const decoded = await timeCatalogStage("lineage-verify-decode", () => decodeStoredArtifact(current.lineage));
  if (!decoded.ok) throw new Error("prewarm-artifact-integrity-failed");
  const { artifactDigest, targetReleaseId, targetReleaseDigest, bytesChecksum, storageFormat } = current.lineage.target;
  return { status: "decoded", epoch: current.epoch, bundle: decoded.value,
    artifactDigest, targetReleaseId, targetReleaseDigest, bytesChecksum, storageFormat } as const;
}

// Only the target, proof and pins survive into the write transaction.
async function prepareCurrent(client: pg.PoolClient) {
  const input = await readCurrentBundle(client);
  if (input.status !== "decoded") return input;
  const { bundle } = input;
  const result = await timeCatalogStage("compile", () => compileCatalogRelease(bundle));
  const target = targetReleaseOf(bundle);
  if (!result.ok || !target || result.value.aggregateDigest !== input.artifactDigest ||
      result.value.release.id !== input.targetReleaseId || result.value.release.digest !== input.targetReleaseDigest) {
    throw new Error("prewarm-compiler-pins-mismatch");
  }
  const compiled = result.value;
  if (!admitCompiledReleaseSchemas(compiled).ok) throw new Error("prewarm-unsupported-capability");
  return {
    status: "prepared" as const,
    checkpoint: {
      epoch: input.epoch, target, version: ACTIVATION_CHECKPOINT_VERSION, proof: buildCatalogInstallProof(compiled),
      artifactChecksum: input.bytesChecksum, compiledReleaseDigest: compiled.compiledReleaseDigest,
      toolchainDigest: compiled.toolchainDigest, materializationFingerprint: compiled.materializationFingerprint,
    },
    preview: identitySnapshotOf(bundle, target), storageFormat: input.storageFormat,
  };
}

export async function prewarmCatalogCheckpoint(pool: pg.Pool) {
  const client = await pool.connect();
  let discard = false;
  let locked = false;
  try {
    locked = (await client.query<{ acquired: boolean }>(`select pg_try_advisory_lock(${lockKey}) as acquired`)).rows[0]?.acquired === true;
    if (!locked) return { status: "prewarm-in-progress" } as const;
    const current = await prepareCurrent(client);
    if (current.status !== "prepared" && current.status !== "repair-preview") return current;
    const { preview, storageFormat } = current;
    const digest = preview.target.manifest.release.digest;
    await client.query("begin");
    await setSynchronizerRole(client);
    await acquireCurrentPointerLockExclusive(client);
    const db = asQueryable(client);
    let pinned: boolean;
    if (current.status === "repair-preview") {
      const checked = await lockCheckpointEpoch(db, current.epoch) &&
        await readActivationCheckpointProof(db, digest, ACTIVATION_CHECKPOINT_VERSION, current.epoch);
      pinned = Boolean(checked && checked.pin.proof_checksum === current.proofChecksum &&
        checked.pin.target_checksum === current.targetChecksum);
    } else {
      pinned = await putActivationCheckpoint(db, current.checkpoint);
    }
    if (!pinned) {
      await client.query("rollback");
      return { status: "current-pins-changed" } as const;
    }
    const saved = await putValidatedPreviewSnapshot(db, digest, preview, storageFormat);
    if (!saved.ok || !(await getValidatedPreviewSnapshot(db, digest)).ok) {
      throw new Error("prewarm-preview-write-failed");
    }
    await client.query("commit");
    return { status: "warmed" } as const;
  } catch (error) {
    await client.query("rollback").catch(() => { discard = true; });
    throw error;
  } finally {
    if (locked && !discard) await client.query(`select pg_advisory_unlock(${lockKey})`).catch(() => { discard = true; });
    client.release(discard);
  }
}
