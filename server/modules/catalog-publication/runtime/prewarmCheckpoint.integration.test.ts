import { createHash, randomBytes } from "node:crypto";
import pg from "pg";
import { expect, it, vi } from "vitest";
import { withCatalogStageLogging } from "../../../observability/catalogPublicationStages";
import { applyMigrations, migrationsDir, withTempDatabase } from "../../../testing/tempDatabase";
import { dropLabRuntimeLogins, provisionPublicationRuntimeLogins } from "../../../testing/labRuntimeLogins";
import { installPublishedRelease } from "../../catalog-kernel/install/installer";
import { restoreCurrentDefinitionHeads, switchCurrentPointerTo } from "../../catalog-kernel/install/currentPointer";
import { bootstrapFirstAcme, buildAuthorizedJob, connect, domainSnapshot, persistPredecessorArtifact, provisionOnlineActivation } from "../../catalog-kernel/install/publicationTestHarness";
import { identitySnapshotOf } from "../builder/identitySnapshot";
import { ACTIVATION_CHECKPOINT_VERSION, DRIVER_ACTIVATION_CHECKPOINT_VERSION, LEGACY_ACTIVATION_CHECKPOINT_VERSION } from "../builder/capabilities";
import { asQueryable } from "../persistence/integrationHarness";
import { getValidatedPreviewSnapshot, putValidatedPreviewSnapshot } from "../persistence/store";
import { prewarmCatalogCheckpoint } from "./prewarmCheckpoint";

async function withRuntime(url: string, run: (owner: pg.Client, installer: pg.Pool, manager: pg.Pool) => Promise<void>) {
  const token = randomBytes(8).toString("hex");
  const roles = await provisionPublicationRuntimeLogins(url, { mode: "lab", runToken: token });
  const owner = await connect(url);
  const installer = new pg.Pool({ connectionString: url });
  const manager = new pg.Pool({ connectionString: roles.managerUrl, application_name: "prewarm-test" });
  try {
    await run(owner, installer, manager);
  } finally {
    await Promise.all([owner.end(), installer.end(), manager.end()]);
    await dropLabRuntimeLogins(url, token);
  }
}

it("warms an installed pre-upgrade release and repairs a missing preview while preserving publication history", async () => {
  await withTempDatabase({ prefix: "prewarmupgrade", migrate: false }, async ({ db, connectionString }) => {
    await applyMigrations(db, migrationsDir, { before: "0376" });
    await withRuntime(connectionString, async (owner, installer, manager) => {
      const built = await provisionOnlineActivation(installer, owner);
      expect(await installPublishedRelease(manager, built.command)).toMatchObject({ ok: true, value: { status: "installed" } });
      const publicationRows = async () => (await owner.query(
        `select to_jsonb(j) as job, to_jsonb(r) as receipt from catalog_publication.publication_jobs j
           join parameter_catalog.catalog_activation_receipts r on r.publication_job_id = j.id order by j.id`,
      )).rows;
      const before = await domainSnapshot(owner);
      const rows = await publicationRows();
      expect(rows).toHaveLength(1);
      await applyMigrations(db, migrationsDir);
      const events: Record<string, string | number>[] = [];
      const warm = () => withCatalogStageLogging({ requestId: "prewarm-regression" },
        () => prewarmCatalogCheckpoint(manager), entry => events.push(entry));
      expect(await warm()).toEqual({ status: "warmed" });
      expect(events.some(e => e.stage === "artifact-read" && e.state === "finished" && Number(e.byteCount) > 0)).toBe(true);
      events.length = 0;
      expect(await warm()).toEqual({ status: "already-warm" });
      expect(events.some(e => e.stage === "artifact-read")).toBe(false);
      const checkpoints = () => owner.query("select * from catalog_publication.activation_checkpoints");
      const checkpoint = (await checkpoints()).rows;
      expect(checkpoint).toHaveLength(1);
      expect((await owner.query("delete from catalog_publication.preview_snapshots where artifact_digest = $1", [before.currentDigest])).rowCount).toBe(1);
      expect(await warm()).toEqual({ status: "warmed" });
      expect(await warm()).toEqual({ status: "already-warm" });
      expect((await checkpoints()).rows).toEqual(checkpoint);
      // Prior v2 writers did not emit exceptional non-driver natural keys. The
      // immutable proof may retain its original encoding through a preview repair.
      const oldV2 = JSON.parse(checkpoint[0]!.proof_bytes.toString("utf8"));
      delete oldV2.divergentNonDriverKeys;
      const oldBytes = Buffer.from(JSON.stringify(oldV2, null, 2));
      await owner.query("update catalog_publication.activation_checkpoints set proof_bytes=$1, proof_checksum=$2, version=$3",
        [oldBytes, `sha256:${createHash("sha256").update(oldBytes).digest("hex")}`, DRIVER_ACTIVATION_CHECKPOINT_VERSION]);
      await owner.query("delete from catalog_publication.preview_snapshots where artifact_digest=$1", [before.currentDigest]);
      events.length = 0;
      expect(await warm()).toEqual({ status: "warmed" });
      expect(await warm()).toEqual({ status: "already-warm" });
      expect(events.some(e => e.stage === "compile" || e.stage === "artifact-read")).toBe(false);
      const upgraded = (await checkpoints()).rows;
      expect(upgraded.map(row => row.version).sort()).toEqual([ACTIVATION_CHECKPOINT_VERSION, DRIVER_ACTIVATION_CHECKPOINT_VERSION].sort());
      expect(upgraded.find(row => row.version === DRIVER_ACTIVATION_CHECKPOINT_VERSION)?.proof_bytes).toEqual(oldBytes);
      expect(await getValidatedPreviewSnapshot(db, before.currentDigest!)).toMatchObject({ ok: true, value: { coversSubjectSpellings: false } });
      await owner.query("delete from catalog_publication.preview_snapshots where artifact_digest=$1", [before.currentDigest]);
      await owner.query("delete from catalog_publication.activation_checkpoints where version=$1", [ACTIVATION_CHECKPOINT_VERSION]);
      await owner.query("update catalog_publication.activation_checkpoints set proof_bytes=$1", [Buffer.from("{}")]);
      await expect(warm()).rejects.toThrow("catalog-activation-checkpoint-corrupt");
      expect((await owner.query("select * from catalog_publication.preview_snapshots where artifact_digest=$1", [before.currentDigest])).rowCount).toBe(0);
      // An old synchronizer may have certified this exact release before the
      // corresponding coordinator preview was created. Keep its immutable row.
      const legacy = JSON.parse(checkpoint[0]!.proof_bytes.toString("utf8"));
      delete legacy.driverSpellings;
      delete legacy.divergentNonDriverKeys;
      const bytes = Buffer.from(JSON.stringify(legacy));
      await owner.query("update catalog_publication.activation_checkpoints set version=$1, proof_bytes=$2, proof_checksum=$3",
        [LEGACY_ACTIVATION_CHECKPOINT_VERSION, bytes, `sha256:${createHash("sha256").update(bytes).digest("hex")}`]);
      await owner.query("delete from catalog_publication.preview_snapshots where artifact_digest=$1", [before.currentDigest]);
      expect(await warm()).toEqual({ status: "warmed" });
      const repaired = (await checkpoints()).rows;
      expect(repaired.map(row => row.version).sort()).toEqual([ACTIVATION_CHECKPOINT_VERSION, LEGACY_ACTIVATION_CHECKPOINT_VERSION].sort());
      expect(repaired.find(row => row.version === LEGACY_ACTIVATION_CHECKPOINT_VERSION)?.proof_bytes).toEqual(bytes);
      await owner.query("delete from catalog_publication.activation_checkpoints");
      expect((await owner.query(
        "update catalog_publication.preview_snapshots set target_bytes = $1 where artifact_digest = $2",
        [Buffer.from("corrupt certified target"), before.currentDigest],
      )).rowCount).toBe(1);
      await expect(warm()).rejects.toThrow("invalid-preview-checkpoint");
      expect((await checkpoints()).rowCount).toBe(0);
      expect(await domainSnapshot(owner)).toEqual(before);
      expect(await publicationRows()).toEqual(rows);
    });
  });
}, 120_000);

it("does not repair the old preview when the current pointer moves before the repair commits", async () => {
  await withTempDatabase({ prefix: "prewarmrace" }, ({ connectionString }) => withRuntime(connectionString, async (owner, installer, manager) => {
    const earlier = await provisionOnlineActivation(installer, owner);
    expect(await installPublishedRelease(manager, earlier.command)).toMatchObject({ ok: true, value: { status: "installed" } });
    const built = await buildAuthorizedJob(owner, { predecessorDigest: earlier.candidate.artifactDigest, propertyKey: "range_delta",
      releaseVersion: "1.2.0", enablePolicy: false });
    expect(await installPublishedRelease(manager, built.command)).toMatchObject({ ok: true, value: { status: "installed" } });
    const digest = built.candidate.artifactDigest;
    await owner.query("delete from catalog_publication.preview_snapshots where artifact_digest=$1", [digest]);
    expect((await owner.query("select * from catalog_publication.activation_checkpoints where artifact_digest=$1", [digest])).rowCount).toBe(1);
    await owner.query("begin");
    await owner.query("select parameter_catalog.acquire_current_pointer_lock_exclusive()");
    const { rows } = await owner.query<{ pid: number }>("select pg_backend_pid() as pid");
    const first = prewarmCatalogCheckpoint(manager);
    try {
      await vi.waitFor(async () => expect((await installer.query(
        `select from pg_stat_activity where application_name='prewarm-test' and $1::integer = any(pg_blocking_pids(pid))`, [rows[0]!.pid],
      )).rowCount).toBe(1), { timeout: 10_000 });
      await restoreCurrentDefinitionHeads(owner, built.command.expectedCurrent.id);
      await switchCurrentPointerTo(owner, built.command.expectedCurrent.id);
      await owner.query("commit");
      expect(await first).toEqual({ status: "current-pins-changed" });
      expect((await owner.query("select * from catalog_publication.preview_snapshots where artifact_digest=$1", [digest])).rowCount).toBe(0);
    } finally {
      await owner.query("rollback");
      await first.catch(() => undefined);
    }
  }));
}, 60_000);

it.each(["epoch change", "corrupt concurrent preview"])("coalesces prewarms and discards a stale result after %s", async race => {
  await withTempDatabase({ prefix: "prewarmrace" }, ({ connectionString }) => withRuntime(connectionString, async (owner, installer, manager) => {
    const base = await bootstrapFirstAcme(installer);
    await persistPredecessorArtifact(owner, base);
    await owner.query("begin");
    const lock = await owner.query<{ pid: number }>("select pg_backend_pid() as pid from catalog_publication.checkpoint_epoch for update");
    const first = prewarmCatalogCheckpoint(manager);
    try {
      await vi.waitFor(async () => expect((await installer.query(
        `select 1 from pg_stat_activity where application_name='prewarm-test' and $1::integer = any(pg_blocking_pids(pid))`, [lock.rows[0]!.pid],
      )).rowCount).toBe(1), { interval: 20, timeout: 10_000 });
      expect(await prewarmCatalogCheckpoint(manager)).toEqual({ status: "prewarm-in-progress" });
      if (race === "epoch change") {
        await owner.query("update catalog_publication.checkpoint_epoch set generation=generation+1 where singleton");
      } else {
        const saved = await putValidatedPreviewSnapshot(asQueryable(owner), base.digest, identitySnapshotOf(base.bundle, base.first));
        expect(saved.ok).toBe(true);
        await owner.query("update catalog_publication.preview_snapshots set target_bytes=$1", [Buffer.from("corrupt concurrent write")]);
      }
      const outcome = race === "epoch change"
        ? expect(first).resolves.toEqual({ status: "current-pins-changed" })
        : expect(first).rejects.toThrow("prewarm-preview-write-failed");
      await owner.query("commit");
      await outcome;
      expect((await owner.query("select * from catalog_publication.activation_checkpoints")).rowCount).toBe(0);
      expect((await owner.query("delete from catalog_publication.preview_snapshots")).rowCount).toBe(race === "epoch change" ? 0 : 1);
      expect(await prewarmCatalogCheckpoint(manager)).toEqual({ status: "warmed" });
    } finally {
      await owner.query("rollback");
      await first.catch(() => undefined);
    }
  }));
}, 60_000);

it("rejects corrupt history without installing either checkpoint or changing the active release", async () => {
  await withTempDatabase({ prefix: "prewarmcorrupt" }, ({ connectionString }) => withRuntime(connectionString, async (owner, installer, manager) => {
    expect(await prewarmCatalogCheckpoint(manager)).toEqual({ status: "no-current-release" });
    const base = await bootstrapFirstAcme(installer);
    await persistPredecessorArtifact(owner, { ...base, bytes: Buffer.from("not a release bundle") });
    const before = await domainSnapshot(owner);
    await expect(prewarmCatalogCheckpoint(manager)).rejects.toThrow("prewarm-artifact-integrity-failed");
    expect((await owner.query("select * from catalog_publication.activation_checkpoints")).rowCount).toBe(0);
    expect((await owner.query("select * from catalog_publication.preview_snapshots")).rowCount).toBe(0);
    expect(await domainSnapshot(owner)).toEqual(before);
  }));
}, 60_000);
