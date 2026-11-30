import { timeCatalogStage } from "../../../observability/catalogPublicationStages";
import type { Queryable } from "../../../shared/database/client";
import type { CatalogReleaseNode } from "../../catalog-kernel/compiler/types";
import { encodeBundleBytes, parseBundleBytes } from "../builder/bundleCodec";
import { artifactByteChunkJoin, artifactByteColumns, assembleArtifactBytes, type ArtifactByteChunkRow } from "./artifactByteTransport";
import { sha256DigestOfBytes } from "./store";
import { isCatalogInstallProof, type CatalogInstallProof } from "../../catalog-kernel/compiler/installChain";
import { ACTIVATION_CHECKPOINT_VERSION, activationCheckpointVersions } from "../builder/capabilities";
import type { PreviewSnapshot } from "./types";

export type ActivationCheckpoint = {
  epoch: string;
  target: CatalogReleaseNode;
  proof: unknown;
  compiledReleaseDigest: string;
  toolchainDigest: string;
  materializationFingerprint: string;
};

export class CorruptActivationCheckpoint extends Error {
  constructor() { super("catalog-activation-checkpoint-corrupt"); }
}

/** A synchronizer's proof attests history capabilities, but never the stronger
 * preview certificate that every subject's natural key matched its selector. */
export function previewSnapshotFromCheckpoint(target: CatalogReleaseNode, proof: CatalogInstallProof): PreviewSnapshot {
  return { target, coversSubjectSpellings: false, hasDtsExamples: proof.hasDtsExamples,
    hasSubjectRules: proof.versionedSubjectIds.length !== 0 };
}

type ProofRow = {
  version: string; pins_match: boolean; proof_bytes: Buffer; proof_checksum: string; compiled_model_digest: string;
  toolchain_digest: string; materialization_fingerprint: string; release_id: string; target_checksum: string;
};

function decodeProof(pin: ProofRow): unknown {
  if (!pin.pins_match || sha256DigestOfBytes(pin.proof_bytes) !== pin.proof_checksum) throw new CorruptActivationCheckpoint();
  try {
    const proof: unknown = JSON.parse(pin.proof_bytes.toString("utf8"));
    if (pin.version === ACTIVATION_CHECKPOINT_VERSION &&
      (!isCatalogInstallProof(proof) || !proof.driverSpellings || !proof.divergentNonDriverKeys)) throw new CorruptActivationCheckpoint();
    return proof;
  }
  catch { throw new CorruptActivationCheckpoint(); }
}

function decodeTarget(rows: readonly ArtifactByteChunkRow[], pin: Pick<ProofRow, "target_checksum" | "release_id">, digest: string) {
  try {
    const bytes = assembleArtifactBytes(rows);
    if (sha256DigestOfBytes(bytes) !== pin.target_checksum) throw new CorruptActivationCheckpoint();
    const parsed = parseBundleBytes(bytes);
    if (!parsed.ok || parsed.bundle.targetReleaseId !== pin.release_id || parsed.bundle.releases.length !== 1) throw new CorruptActivationCheckpoint();
    const target = parsed.bundle.releases[0]!;
    if (target.manifest.release.id !== pin.release_id || target.manifest.release.digest !== digest) throw new CorruptActivationCheckpoint();
    return target;
  } catch { throw new CorruptActivationCheckpoint(); }
}

/** The read-only view exposes only the current synchronizer checkpoint. Read the
 * target bytes only when no checksum-verified preview target is already available. */
export async function readSpellingPreviewCheckpoint(db: Queryable, digest: string, existing?: PreviewSnapshot):
  Promise<{ snapshot: PreviewSnapshot; proof: CatalogInstallProof } | undefined> {
  const { rows } = await timeCatalogStage("activation-checkpoint-read", () => db.query<ProofRow & ArtifactByteChunkRow>(`
    select release_id, version, proof_bytes, proof_checksum, compiled_model_digest, toolchain_digest,
           materialization_fingerprint, target_checksum, pins_match ${existing ? "" : ", bytes.*"}
      from (select * from catalog_publication.current_spelling_preview_checkpoint
             where release_digest=$1 and version=any($2::text[]) order by array_position($2::text[],version) limit 1) pinned
      ${existing ? "" : `left join lateral (select ${artifactByteColumns} from
           (select case when pinned.pins_match then pinned.target_bytes end as artifact_bytes) artifact ${artifactByteChunkJoin}) bytes on true
         order by bytes.artifact_byte_start`}`,
    [digest, activationCheckpointVersions]),
  result => ({ artifactCount: !existing && result.rows.length ? 1 : 0, byteCount: result.rows[0]?.artifact_byte_length ?? 0 }));
  const pin = rows[0];
  if (!pin) return;
  const proof = decodeProof(pin);
  const target = existing?.target ?? decodeTarget(rows, pin, digest);
  if (!isCatalogInstallProof(proof) || pin.release_id !== target.manifest.release.id || target.manifest.release.digest !== digest ||
    proof.releaseId !== target.manifest.release.id ||
    proof.releaseDigest !== digest || proof.sequence !== target.manifest.release.sequence ||
    proof.compiledReleaseDigest !== pin.compiled_model_digest || proof.toolchainDigest !== pin.toolchain_digest ||
    proof.materializationFingerprint !== pin.materialization_fingerprint) throw new CorruptActivationCheckpoint();
  return { proof, snapshot: existing ?? previewSnapshotFromCheckpoint(target, proof) };
}

export async function readCheckpointEpoch(db: Queryable): Promise<string | null> {
  const schema = await db.query<{ available: boolean }>(
    "select to_regclass('catalog_publication.checkpoint_epoch') is not null as available",
  );
  if (!schema.rows[0]?.available) return null;
  const result = await db.query<{ epoch: string }>(
    "select generation::text as epoch from catalog_publication.checkpoint_epoch where singleton",
  );
  if (!result.rows[0]) throw new CorruptActivationCheckpoint();
  return result.rows[0].epoch;
}

/** Take after the publication/pointer locks, in the committing write transaction. */
export async function lockCheckpointEpoch(db: Queryable, epoch: string): Promise<boolean> {
  const result = await db.query<{ matches: boolean }>(
    "select catalog_publication.lock_checkpoint_epoch()::text = $1 as matches", [epoch],
  );
  return result.rows[0]?.matches === true;
}

/** Read the small proof independently; preview already holds a checksum-verified target. */
export async function readActivationCheckpointProof(db: Queryable, digest: string, version: string | readonly string[], knownEpoch?: string) {
  const epoch = knownEpoch ?? await readCheckpointEpoch(db);
  if (!epoch) return null;
  const pins = await db.query<{
    artifact_id: string; release_id: string; version: string; pins_match: boolean; target_checksum: string;
    proof_bytes: Buffer; proof_checksum: string; compiled_model_digest: string;
    toolchain_digest: string; materialization_fingerprint: string; storage_format: "full" | "successor-v1"; artifact_checksum: string;
  }>(`select a.id as artifact_id, a.storage_format, a.bytes_checksum as artifact_checksum, r.id as release_id, c.version, c.target_checksum, c.proof_bytes, c.proof_checksum,
             c.compiled_model_digest, c.toolchain_digest, c.materialization_fingerprint,
             (c.generation::text = $3 and a.bytes_checksum = c.artifact_checksum
              and a.target_release_id = r.id and a.target_release_digest = r.release_digest
              and r.compiled_model_digest = c.compiled_model_digest and r.toolchain_digest = c.toolchain_digest
              and m.compiled_fingerprint = c.materialization_fingerprint and m.database_fingerprint = c.materialization_fingerprint
              and ((a.storage_format = 'full' and c.target_bytes is not null)
                or (a.storage_format = 'successor-v1' and c.target_bytes is null and c.target_checksum = a.bytes_checksum))) as pins_match
        from parameter_catalog.catalog_state s
        join parameter_catalog.catalog_releases r on r.id = s.current_catalog_release_id
        join catalog_publication.release_artifacts a on a.artifact_digest = r.release_digest
        join catalog_publication.activation_checkpoints c on c.artifact_id = a.id and c.artifact_digest = a.artifact_digest
        left join parameter_catalog.catalog_materializations m on m.release_id = r.id
       where s.singleton and r.release_digest = $1 and c.version=any($2::text[])
         and exists (select from catalog_publication.checkpoint_epoch where singleton and generation::text = $3)
       order by array_position($2::text[],c.version) limit 1`, [digest, typeof version === "string" ? [version] : version, epoch]);
  const pin = pins.rows[0];
  if (!pin) return null;
  return { epoch, pin, proof: decodeProof(pin) };
}

/** Use the same repeatable-read transaction that pins the candidate artifact. */
export async function readActivationCheckpoint(db: Queryable, digest: string, version: string | readonly string[], knownEpoch?: string): Promise<(ActivationCheckpoint & {
  version: string; proofChecksum: string; targetChecksum: string; artifactChecksum: string; storageFormat?: "successor-v1";
}) | null> {
  const checked = await readActivationCheckpointProof(db, digest, version, knownEpoch);
  if (!checked) return null;
  const { epoch, pin, proof } = checked;
  const targetRows = await timeCatalogStage("activation-checkpoint-read", () => db.query<ArtifactByteChunkRow>(
    `select ${artifactByteColumns} from (
       select coalesce(c.target_bytes, a.artifact_bytes) as artifact_bytes
       from catalog_publication.activation_checkpoints c join catalog_publication.release_artifacts a on a.id = c.artifact_id
       where c.artifact_id = $1 and c.version = $2
     ) artifact ${artifactByteChunkJoin} order by chunk.byte_start`, [pin.artifact_id, pin.version],
  ), result => ({ artifactCount: result.rows.length ? 1 : 0, byteCount: result.rows[0]?.artifact_byte_length ?? 0 }));
  const target = decodeTarget(targetRows.rows, pin, digest);
  return { epoch, target, proof, version: pin.version, proofChecksum: pin.proof_checksum, targetChecksum: pin.target_checksum, artifactChecksum: pin.artifact_checksum,
    storageFormat: pin.storage_format === "successor-v1" ? pin.storage_format : undefined, compiledReleaseDigest: pin.compiled_model_digest,
    toolchainDigest: pin.toolchain_digest, materializationFingerprint: pin.materialization_fingerprint };
}


/** Called with the current-pointer lock and a fully verified materialization. */
export async function putActivationCheckpoint(db: Queryable, checkpoint: ActivationCheckpoint & {
  version: string; artifactChecksum: string;
}): Promise<boolean> {
  if (!await lockCheckpointEpoch(db, checkpoint.epoch)) return false;
  const release = checkpoint.target.manifest.release;
  const pins = await db.query<{ id: string; storage_format: "full" | "successor-v1" }>(
    `select a.id, a.storage_format from parameter_catalog.catalog_state s
       join parameter_catalog.catalog_releases r on r.id = s.current_catalog_release_id
       join parameter_catalog.catalog_materializations m on m.release_id = r.id
       join catalog_publication.release_artifacts a on a.artifact_digest = r.release_digest
      where s.singleton and r.id = $1 and r.release_digest = $2 and a.bytes_checksum = $3
        and a.target_release_id = r.id and a.target_release_digest = r.release_digest
        and r.compiled_model_digest = $4 and r.toolchain_digest = $5
        and m.compiled_fingerprint = $6 and m.database_fingerprint = $6`,
    [release.id, release.digest, checkpoint.artifactChecksum, checkpoint.compiledReleaseDigest,
      checkpoint.toolchainDigest, checkpoint.materializationFingerprint],
  );
  const pin = pins.rows[0];
  if (!pin) return false;
  const targetBytes = pin.storage_format === "full" ? encodeBundleBytes({
    schemaVersion: "1.0.0", targetReleaseId: release.id, releases: [checkpoint.target],
  }) : null;
  const proof = Buffer.from(JSON.stringify(checkpoint.proof));
  const proofChecksum = sha256DigestOfBytes(proof);
  const targetChecksum = targetBytes ? sha256DigestOfBytes(targetBytes) : checkpoint.artifactChecksum;
  const inserted = await db.query(
    `insert into catalog_publication.activation_checkpoints (
       artifact_id, artifact_digest, version, generation, artifact_checksum, compiled_model_digest,
       toolchain_digest, materialization_fingerprint, proof_bytes, proof_checksum, target_bytes, target_checksum)
     values ($1, $2, $3, $4::bigint, $5, $6, $7, $8, $9, $10, $11, $12)
     on conflict (artifact_id, version) do nothing returning artifact_id`,
    [pin.id, release.digest, checkpoint.version, checkpoint.epoch, checkpoint.artifactChecksum, checkpoint.compiledReleaseDigest,
      checkpoint.toolchainDigest, checkpoint.materializationFingerprint, proof, proofChecksum,
      targetBytes, targetChecksum],
  );
  if (inserted.rows.length === 0) {
    const existing = await db.query(
      `select 1 from catalog_publication.activation_checkpoints where artifact_id = $1 and version = $2
        and artifact_digest = $3 and generation = $4::bigint and artifact_checksum = $5
        and compiled_model_digest = $6 and toolchain_digest = $7 and materialization_fingerprint = $8
        and proof_bytes = $9 and proof_checksum = $10 and target_bytes is not distinct from $11::bytea and target_checksum = $12`,
      [pin.id, checkpoint.version, release.digest, checkpoint.epoch, checkpoint.artifactChecksum, checkpoint.compiledReleaseDigest,
        checkpoint.toolchainDigest, checkpoint.materializationFingerprint, proof, proofChecksum, targetBytes, targetChecksum],
    );
    if (existing.rows.length === 0) throw new CorruptActivationCheckpoint();
  }
  return true;
}

/** Called under the pointer lock. Installed release, revision and subject identifiers are permanent. */
export async function hasAvailableAppendIdentities(db: Queryable, target: CatalogReleaseNode, revisionIds: readonly string[],
  driverIds: readonly string[] = []): Promise<boolean> {
  const release = target.manifest.release;
  const result = await db.query<{ available: boolean }>(
    `select not exists (select from parameter_catalog.catalog_releases where id = $1 or release_version = $2 or release_digest = $3)
       and not exists (select from parameter_catalog.definition_revisions where id = any($4::text[]))
       and not exists (select from parameter_catalog.catalog_subjects where id = any($5::text[])) as available`,
    [release.id, release.version, release.digest, revisionIds, driverIds],
  );
  return result.rows[0]?.available === true;
}
