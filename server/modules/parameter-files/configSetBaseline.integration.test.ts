import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { InMemoryTestDatabase } from "../../testing/testDatabase";
import { createInMemoryTestDatabase, isTestDatabaseAvailable } from "../../testing/testDatabase";
import { makeTestAuthContext } from "../../testing/authContext";
import { createMemoryObjectStore } from "../../testing/objectStore";
import { seedCoreGraph } from "../../testing/fixtures";
import type { AuthContext } from "../auth/types";
import type { ObjectStore } from "../logs/objectStore";
import { parseDts, serializeDts } from "../dts";
import {
  compareBaseline,
  createBaseline,
  releaseBaseline,
  rollbackToBaseline
} from "./baselineService";
import { evaluateReleaseReadiness } from "./releaseReadinessService";
import { addConfigSetFile, createConfigSet } from "./configSetService";
import { createStubDtcValidator } from "./dtcValidator";
import { exportConfigSet } from "./exportService";
import { uploadProjectParameterFile } from "./service";
import { getProjectParameterFileById } from "./repository";

const fixturePath = join(dirname(fileURLToPath(import.meta.url)), "__fixtures__", "dts-teaching-sample.dts");
const teachingSample = readFileSync(fixturePath, "utf8");
/** Teaching fixture without /include/ so upload is allowed (P0 decision #4). */
const uploadableSample = teachingSample.replace(/\n\/include\/[^\n]*/g, "\n");

/** Bumps demo_integer/single_value to drive a new file version between snapshots. */
function withSingleValue(source: string, value: string): string {
  const patched = source.replace(/single_value = <\d+>;/, `single_value = <${value}>;`);
  expect(patched).not.toBe(source);
  return patched;
}

function makeAuth(): AuthContext {
  return makeTestAuthContext({
    userId: "user-csb-int",
    organizationId: "org-csb-int",
    name: "Config Set Baseline Admin",
    email: "csb-int@example.com",
    organizationName: "CSB Org",
    permissions: ["parameter:view", "parameter:edit", "parameter:review", "admin:access"]
  });
}

async function seedBaseline(db: InMemoryTestDatabase) {
  await seedCoreGraph(db, {
    organization: { id: "org-csb-int", name: "CSB Org" },
    users: [{ id: "user-csb-int", name: "Config Set Baseline Admin", email: "csb-int@example.com" }],
    projects: [{ id: "project-csb-int", name: "Config Set Baseline", code: "CSB" }]
  });
}

/** Always-off stub so export/release tests never depend on a real `dtc` binary being installed. */
function noopValidator() {
  return createStubDtcValidator(() => ({ ok: true, mode: "off", compiler: "unavailable", diagnostics: [] }));
}

const databaseAvailable = await isTestDatabaseAvailable();

describe.skipIf(!databaseAvailable)("DTS config set / baseline / gate integration", () => {
  let db: InMemoryTestDatabase | undefined;
  let objectStore: ObjectStore;
  let auth: AuthContext;

  beforeEach(async () => {
    db = await createInMemoryTestDatabase();
    await seedBaseline(db);
    objectStore = createMemoryObjectStore();
    auth = makeAuth();
  });

  afterEach(async () => {
    await db?.rollback();
  });

  async function readyGate(
    configSetId: string,
    deps: { objectStore: ObjectStore; validator?: ReturnType<typeof createStubDtcValidator> } = {
      objectStore
    },
    acknowledgedWarningIds?: string[]
  ) {
    return evaluateReleaseReadiness(
      db!,
      auth,
      { configSetId, acknowledgedWarningIds },
      {
        objectStore: deps.objectStore,
        validator: deps.validator,
        pendingChangeCount: 0,
        openConflicts: []
      }
    );
  }

  it("build → baseline → writeback → compare (version_changed + structural diff) → rollback", async () => {
    const boardUpload1 = await uploadProjectParameterFile(db!, objectStore, auth, {
      projectId: "project-csb-int",
      fileName: "board.dts",
      bytes: Buffer.from(uploadableSample, "utf8")
    });
    const overlayUpload = await uploadProjectParameterFile(db!, objectStore, auth, {
      projectId: "project-csb-int",
      fileName: "overlay.dts",
      bytes: Buffer.from(uploadableSample, "utf8")
    });

    const configSet = await createConfigSet(db!, auth, {
      projectId: "project-csb-int",
      name: "main-board"
    });

    await addConfigSetFile(db!, auth, {
      configSetId: configSet.id,
      fileId: boardUpload1.file.id,
      role: "base",
      sortOrder: 0
    });
    await addConfigSetFile(db!, auth, {
      configSetId: configSet.id,
      fileId: overlayUpload.file.id,
      role: "overlay",
      sortOrder: 1
    });

    // 上传/回写产生新版本 (pre-baseline): single_value 42 → 99.
    const boardV2Content = withSingleValue(uploadableSample, "99");
    const boardUpload2 = await uploadProjectParameterFile(db!, objectStore, auth, {
      projectId: "project-csb-int",
      fileName: "board.dts",
      bytes: Buffer.from(boardV2Content, "utf8")
    });
    expect(boardUpload2.version.versionNumber).toBe(2);

    const gate = await readyGate(configSet.id, {
      objectStore,
      validator: createStubDtcValidator(() => ({
        ok: true,
        mode: "block",
        compiler: "dtc",
        diagnostics: []
      }))
    });
    expect(gate.canCreateBaseline).toBe(true);
    const baseline = await createBaseline(
      db!,
      auth,
      {
        configSetId: configSet.id,
        name: "release-1.0",
        gateToken: gate.gateToken
      },
      {},
      {
        objectStore,
        validator: createStubDtcValidator(() => ({
          ok: true,
          mode: "block",
          compiler: "dtc",
          diagnostics: []
        })),
        pendingChangeCount: 0,
        openConflicts: []
      }
    );
    expect(baseline.status).toBe("draft");

    // 再回写 (post-baseline): single_value 99 → 150. Overlay is left untouched.
    const boardV3Content = withSingleValue(boardV2Content, "150");
    const boardUpload3 = await uploadProjectParameterFile(db!, objectStore, auth, {
      projectId: "project-csb-int",
      fileName: "board.dts",
      bytes: Buffer.from(boardV3Content, "utf8")
    });
    expect(boardUpload3.version.versionNumber).toBe(3);

    const comparedAfterDrift = await compareBaseline(db!, auth, baseline.id, { objectStore });
    const boardComparison = comparedAfterDrift.members.find((m) => m.fileId === boardUpload1.file.id);
    const overlayComparison = comparedAfterDrift.members.find((m) => m.fileId === overlayUpload.file.id);

    expect(boardComparison).toMatchObject({
      status: "version_changed",
      baselineVersionId: boardUpload2.version.id,
      currentVersionId: boardUpload3.version.id
    });
    expect(boardComparison?.structuralDiff).toEqual([
      { kind: "prop_changed", nodePath: "demo_integer", prop: "single_value", before: "<99>", after: "<150>" }
    ]);
    expect(overlayComparison).toEqual({
      fileId: overlayUpload.file.id,
      fileName: "overlay.dts",
      status: "unchanged",
      baselineVersionId: overlayUpload.version.id,
      currentVersionId: overlayUpload.version.id
    });

    const rollback = await rollbackToBaseline(db!, objectStore, auth, baseline.id);
    // Only board drifted after the baseline was taken; overlay never moved.
    expect(rollback).toEqual({ baselineId: baseline.id, restored: 1 });

    // The rollback pointer version must carry a structural model like any other
    // new version: structural reads, DTS search, and sensitive-node compatible
    // resolution all join dts_nodes on the *current* version id.
    const rolledBackBoard = await getProjectParameterFileById(db!, {
      organizationId: auth.organization.id,
      fileId: boardUpload1.file.id
    });
    expect(rolledBackBoard?.currentVersionId).not.toBe(boardUpload3.version.id);
    const structuralRows = await db!.query<{ count: number }>(
      `select count(*)::int as count from dts_nodes where file_version_id = $1`,
      [rolledBackBoard!.currentVersionId]
    );
    expect(structuralRows.rows[0]!.count).toBeGreaterThan(0);

    const comparedAfterRollback = await compareBaseline(db!, auth, baseline.id, { objectStore });
    // Decision C creates origin='rollback' pointer versions that reuse the pinned blob
    // storageKey. compareBaseline treats same-storageKey pointers as unchanged so the
    // post-rollback workspace matches the baseline snapshot.
    expect(comparedAfterRollback.members.every((m) => m.status === "unchanged")).toBe(true);
    expect(comparedAfterRollback.members).toHaveLength(2);
  });

  it("release gate blocks on dts errors in mode=block, rejects warn/off for release, then passes in block mode", async () => {
    const boardUpload = await uploadProjectParameterFile(db!, objectStore, auth, {
      projectId: "project-csb-int",
      fileName: "board.dts",
      bytes: Buffer.from(uploadableSample, "utf8")
    });

    const configSet = await createConfigSet(db!, auth, {
      projectId: "project-csb-int",
      name: "gate-board"
    });
    await addConfigSetFile(db!, auth, {
      configSetId: configSet.id,
      fileId: boardUpload.file.id,
      role: "base",
      sortOrder: 0
    });

    const createGate = await readyGate(configSet.id, {
      objectStore,
      validator: createStubDtcValidator(() => ({
        ok: true,
        mode: "block",
        compiler: "dtc",
        diagnostics: []
      }))
    });
    expect(createGate.level === "ready" || createGate.level === "in-sync" || createGate.canCreateBaseline).toBe(true);
    const baseline = await createBaseline(
      db!,
      auth,
      {
        configSetId: configSet.id,
        name: "release-1.0",
        gateToken: createGate.gateToken
      },
      {},
      {
        objectStore,
        validator: createStubDtcValidator(() => ({
          ok: true,
          mode: "block",
          compiler: "dtc",
          diagnostics: []
        })),
        pendingChangeCount: 0,
        openConflicts: [],
        validationGate: {
          ok: true,
          mode: "block",
          requiresConfirmation: false,
          diagnostics: [],
          compiler: "dtc"
        }
      }
    );

    const blockingValidator = createStubDtcValidator(() => ({
      ok: false,
      mode: "block",
      compiler: "dtc",
      diagnostics: [{ file: "board.dts", line: 12, severity: "error", message: "syntax error" }]
    }));

    const blockedReadiness = await readyGate(configSet.id, { objectStore, validator: blockingValidator });
    expect(blockedReadiness.level).toBe("blocked");
    expect(blockedReadiness.blockers.some((item) => item.code === "hard-validation-error")).toBe(true);
    await expect(
      releaseBaseline(
        db!,
        auth,
        baseline.id,
        { objectStore, validator: blockingValidator },
        {},
        { gateToken: blockedReadiness.gateToken }
      )
    ).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
      details: { code: "readiness-blocked" }
    });

    const warnValidator = createStubDtcValidator(() => ({
      ok: true,
      mode: "warn",
      compiler: "dtc",
      diagnostics: [{ file: "board.dts", line: 12, severity: "warning", message: "advisory" }]
    }));

    vi.stubEnv("DTS_VALIDATION_MODE", "warn");
    const warningReadiness = await evaluateReleaseReadiness(
      db!,
      auth,
      { configSetId: configSet.id },
      {
        objectStore,
        validator: warnValidator,
        pendingChangeCount: 0,
        openConflicts: [],
        validationGate: {
          ok: true,
          mode: "warn",
          requiresConfirmation: true,
          diagnostics: [{ file: "board.dts", severity: "warning", message: "advisory" }],
          compiler: "dtc"
        }
      }
    );
    expect(warningReadiness.level).toBe("warning");
    await expect(
      releaseBaseline(
        db!,
        auth,
        baseline.id,
        { objectStore, validator: warnValidator },
        {},
        { gateToken: warningReadiness.gateToken }
      )
    ).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
      details: { code: "readiness-blocked" }
    });
    vi.unstubAllEnvs();

    const passValidator = createStubDtcValidator(() => ({
      ok: true,
      mode: "block",
      compiler: "dtc",
      diagnostics: []
    }));
    const passGate = await evaluateReleaseReadiness(
      db!,
      auth,
      { configSetId: configSet.id },
      {
        objectStore,
        validator: passValidator,
        pendingChangeCount: 0,
        openConflicts: [],
        validationGate: {
          ok: true,
          mode: "block",
          requiresConfirmation: false,
          diagnostics: [],
          compiler: "dtc"
        }
      }
    );
    expect(passGate.canRelease).toBe(true);

    const validation = vi.fn()
      .mockResolvedValueOnce({ ok: true, mode: "block", compiler: "dtc", diagnostics: [] })
      .mockRejectedValueOnce(new TypeError("private strict validator detail"));
    const strictRequest = "cc2cd563-a2b4-464e-b993-3b29aef50621";
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(releaseBaseline(db!, auth, baseline.id, { objectStore, validator: { validate: validation } },
        { requestId: strictRequest }, { gateToken: passGate.gateToken })).rejects.toMatchObject({
        code: "INTERNAL_ERROR", message: expect.stringContaining(strictRequest),
        details: { code: "config-set-gate-unavailable", reference: strictRequest, stage: "toolchain" }
      });
      expect(validation).toHaveBeenCalledTimes(2);
      const record = log.mock.calls.find(([tag]) => tag === "[release-readiness]")![1];
      expect(JSON.parse(record)).toMatchObject({ reference: strictRequest, stage: "toolchain", reason: "TypeError" });
      expect(record).not.toContain("private strict validator detail");
      const draft = await db!.query("select status from dts_release_baseline where id=$1", [baseline.id]);
      expect(draft.rows).toEqual([{ status: "draft" }]);
    } finally {
      log.mockRestore();
    }

    const released = await releaseBaseline(
      db!,
      auth,
      baseline.id,
      {
        objectStore,
        validator: passValidator
      },
      {},
      { gateToken: passGate.gateToken }
    );

    expect(released.baseline.status).toBe("released");
    expect(released.gate).toMatchObject({
      ok: true,
      mode: "block",
      requiresConfirmation: false,
      compiler: "dtc"
    });
  });

  it("release gate uses persisted blocking tasks from the latest config revision", async () => {
    const boardUpload = await uploadProjectParameterFile(db!, objectStore, auth, {
      projectId: "project-csb-int",
      fileName: "blocking-board.dts",
      bytes: Buffer.from(uploadableSample, "utf8")
    });
    const configSet = await createConfigSet(db!, auth, {
      projectId: "project-csb-int",
      name: "blocking-gate-board"
    });
    await addConfigSetFile(db!, auth, {
      configSetId: configSet.id,
      fileId: boardUpload.file.id,
      role: "base",
      sortOrder: 0
    });
    const createGate = await readyGate(configSet.id, {
      objectStore,
      validator: createStubDtcValidator(() => ({
        ok: true,
        mode: "block",
        compiler: "dtc",
        diagnostics: []
      }))
    });
    expect(createGate.canCreateBaseline).toBe(true);
    const baseline = await createBaseline(
      db!,
      auth,
      {
        configSetId: configSet.id,
        name: "blocked-release",
        gateToken: createGate.gateToken
      },
      {},
      {
        objectStore,
        validator: createStubDtcValidator(() => ({
          ok: true,
          mode: "block",
          compiler: "dtc",
          diagnostics: []
        })),
        pendingChangeCount: 0,
        openConflicts: [],
        validationGate: {
          ok: true,
          mode: "block",
          requiresConfirmation: false,
          diagnostics: [],
          compiler: "dtc"
        }
      }
    );
    await db!.query(
      `
      insert into dts_config_revisions (
        id, organization_id, project_id, config_set_id, revision_number, status, created_by_user_id
      ) values ('revision-blocked-release', 'org-csb-int', 'project-csb-int', $1, 1, 'resolved', 'user-csb-int')
      `,
      [configSet.id]
    );
    await db!.query(
      `
      insert into identity_mapping_tasks (
        id, organization_id, project_id, config_revision_id,
        previous_logical_node_id, candidate_logical_node_ids, evidence, status
      ) values (
        'task-blocked-release', 'org-csb-int', 'project-csb-int', 'revision-blocked-release',
        null, '[]'::jsonb, '{}'::jsonb, 'dismissed'
      )
      `
    );
    const passValidator = createStubDtcValidator(() => ({
      ok: true,
      mode: "block",
      compiler: "dtc",
      diagnostics: []
    }));

    const blocked = await readyGate(configSet.id, { objectStore, validator: passValidator });
    expect(blocked.blockers.some((item) => item.code === "publish-blocking-governance")).toBe(true);
    await expect(
      releaseBaseline(
        db!,
        auth,
        baseline.id,
        { objectStore, validator: passValidator },
        {},
        { gateToken: blocked.gateToken }
      )
    ).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
      details: { code: "readiness-blocked" }
    });
  });

  it("config set export bundle round-trips dts members losslessly", async () => {
    const boardUpload = await uploadProjectParameterFile(db!, objectStore, auth, {
      projectId: "project-csb-int",
      fileName: "board.dts",
      bytes: Buffer.from(uploadableSample, "utf8")
    });
    const overlayUpload = await uploadProjectParameterFile(db!, objectStore, auth, {
      projectId: "project-csb-int",
      fileName: "overlay.dts",
      bytes: Buffer.from(uploadableSample, "utf8")
    });

    const configSet = await createConfigSet(db!, auth, {
      projectId: "project-csb-int",
      name: "export-board"
    });
    await addConfigSetFile(db!, auth, {
      configSetId: configSet.id,
      fileId: boardUpload.file.id,
      role: "base",
      sortOrder: 0
    });
    await addConfigSetFile(db!, auth, {
      configSetId: configSet.id,
      fileId: overlayUpload.file.id,
      role: "overlay",
      sortOrder: 1
    });

    const result = await exportConfigSet(db!, auth, { projectId: configSet.projectId, configSetId: configSet.id }, { objectStore, validator: noopValidator() });

    expect(result.manifest.members).toHaveLength(2);
    expect(result.files).toHaveLength(2);

    const expectedRoundTrip = serializeDts(parseDts(uploadableSample));
    expect(expectedRoundTrip).toBe(uploadableSample);

    const board = result.files.find((f) => f.name === "board.dts");
    const overlay = result.files.find((f) => f.name === "overlay.dts");
    expect(board?.format).toBe("dts");
    expect(overlay?.format).toBe("dts");
    expect(board?.content).toBe(expectedRoundTrip);
    expect(overlay?.content).toBe(expectedRoundTrip);
  });
});
