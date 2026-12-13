import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AuthContext } from "../auth/types";
import { makeTestAuthContext } from "../../testing/authContext";
import {
  createInMemoryTestDatabase,
  isTestDatabaseAvailable,
  type InMemoryTestDatabase
} from "../../testing/testDatabase";
import { seedCoreGraph, seedSpecBindingGraph } from "../../testing/fixtures";
import { setParameterIdentityMode } from "../parameter-kernel/parameterIdentityMode";
import {
  insertReleaseBaseline,
  insertReleaseBaselineMember,
  updateBaselineStatus
} from "./baselineRepository";
import { insertFileVersion, insertProjectParameterFile, setCurrentVersion } from "./repository";
import type { ValidationGateResult } from "./validationGate";
import { BaselineSourceRead } from "./configSetSnapshot";
import { assertReleaseGateAllows, evaluateReleaseReadiness } from "./releaseReadinessService";

const databaseAvailable = await isTestDatabaseAvailable();

function adminAuth(): AuthContext {
  return makeTestAuthContext({ userId: "user-1", organizationId: "org-1", name: "Riley Chen" });
}

function viewerAuth(): AuthContext {
  return makeTestAuthContext({
    userId: "user-1",
    organizationId: "org-1",
    roles: [{ projectId: null, roleId: "hardware-user" }],
    permissions: ["parameter:view"]
  });
}

/** The validation gate wraps the external DTC toolchain — it stays an injected port. */
function gateOk(): ValidationGateResult {
  return { ok: true, mode: "block", requiresConfirmation: false, diagnostics: [], compiler: "dtc" };
}

function gateWarn(): ValidationGateResult {
  return {
    ok: true,
    mode: "warn",
    requiresConfirmation: true,
    diagnostics: [{ file: "board.dts", severity: "warning", message: "dtc unavailable" }],
    compiler: "unavailable"
  };
}

describe.skipIf(!databaseAvailable)("evaluateReleaseReadiness", () => {
  let db: InMemoryTestDatabase;

  beforeEach(async () => {
    setParameterIdentityMode(null);
    db = await createInMemoryTestDatabase();
    await seedCoreGraph(db, {
      organization: { id: "org-1", name: "ChargeLab" },
      users: [
        { id: "user-1", name: "Riley Chen" },
        { id: "user-sync", name: "Sync Bot" },
        { id: "user-ui", name: "UI Editor" }
      ],
      projects: [{ id: "project-1", name: "Aurora", code: "AUR" }]
    });
    await seedSpecBindingGraph(db, {
      organizationId: "org-1",
      configSets: [{ id: "cs-1", projectId: "project-1", name: "board-a" }]
    });

    await insertProjectParameterFile(db, {
      id: "file-base",
      organizationId: "org-1",
      projectId: "project-1",
      fileName: "board.dts",
      format: "dts"
    });
    await insertFileVersion(db, {
      id: "ver-1",
      fileId: "file-base",
      versionNumber: 1,
      storageKey: "org-1/files/board-v1.dts",
      checksum: "checksum-1",
      sizeBytes: 100,
      parsedIndex: {},
      origin: "upload",
      createdByUserId: "user-1"
    });
    await setCurrentVersion(db, { fileId: "file-base", versionId: "ver-1" });
    await attachToConfigSet("file-base", "base", 0);
  });

  afterEach(async () => {
    await db?.rollback();
  });

  async function attachToConfigSet(fileId: string, role: string, sortOrder: number) {
    await db.query(
      `update project_parameter_files
       set config_set_id = 'cs-1', config_set_role = $2, config_set_sort_order = $3
       where id = $1`,
      [fileId, role, sortOrder]
    );
  }

  async function seedReleasedBaseline(memberVersionId: string) {
    await insertReleaseBaseline(db, {
      id: "bl-released",
      organizationId: "org-1",
      configSetId: "cs-1",
      name: "v1",
      createdByUserId: "user-1"
    });
    await updateBaselineStatus(db, { baselineId: "bl-released", status: "released" });
    await insertReleaseBaselineMember(db, {
      id: "blm-1",
      baselineId: "bl-released",
      fileId: "file-base",
      fileVersionId: memberVersionId,
      versionNumber: 1
    });
  }

  it("rejects non-admin auth", async () => {
    await expect(evaluateReleaseReadiness(db, viewerAuth(), { configSetId: "cs-1" })).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403
    });
  });

  it("returns ready with gate token when no blockers or warnings", async () => {
    // Conflicts and pending change requests come from the real (empty) tables.
    const result = await evaluateReleaseReadiness(db, adminAuth(), { configSetId: "cs-1" }, {
      validationGate: gateOk()
    });

    expect(result.available).toBe(true);
    expect(result.level).toBe("ready");
    expect(result.blockers).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.canCreateBaseline).toBe(true);
    expect(result.canRelease).toBe(true);
    expect(result.gateToken).toMatch(/^[a-f0-9]{64}$/);
  });

  it("returns in-sync when working members match the released tip", async () => {
    await seedReleasedBaseline("ver-1");

    const result = await evaluateReleaseReadiness(db, adminAuth(), { configSetId: "cs-1" }, {
      validationGate: gateOk()
    });

    expect(result.level).toBe("in-sync");
    expect(result.releasedBaselineId).toBe("bl-released");
  });

  it.each(["error", "warning"] as const)("keeps distinct %s diagnostics without repeating an issue identity", async (severity) => {
    const diagnostic = { file: "effective.dtb", severity, message: "from schema $id: repeated.yaml" };
    const distinct = { ...diagnostic, message: "another schema failure" };
    const gate: ValidationGateResult = { ok: severity === "warning", mode: severity === "warning" ? "warn" : "block",
      requiresConfirmation: severity === "warning", diagnostics: [diagnostic, diagnostic, distinct], compiler: "dtc" };
    const result = await evaluateReleaseReadiness(db, adminAuth(), { configSetId: "cs-1" }, { validationGate: gate });
    const issues = severity === "error" ? result.blockers : result.warnings;
    expect(issues).toHaveLength(2);
    expect(new Set(issues.map((issue) => issue.id)).size).toBe(2);
    expect(issues.map((issue) => issue.message)).toEqual(expect.arrayContaining([diagnostic.message, distinct.message]));
    expect(result.level).toBe(severity === "error" ? "blocked" : "warning");
    expect(result.canRelease).toBe(false);
    const unique = await evaluateReleaseReadiness(db, adminAuth(), { configSetId: "cs-1" }, {
      validationGate: { ...gate, diagnostics: [diagnostic, distinct] }
    });
    expect(result.gateToken).toBe(unique.gateToken);
  });

  it("matches a restored version sharing the released object's storage key", async () => {
    await seedReleasedBaseline("ver-1");
    await insertFileVersion(db, {
      id: "ver-restored", fileId: "file-base", versionNumber: 2,
      storageKey: "org-1/files/board-v1.dts", checksum: "checksum-1", sizeBytes: 100,
      parsedIndex: {}, origin: "upload", createdByUserId: "user-1"
    });
    await setCurrentVersion(db, { fileId: "file-base", versionId: "ver-restored" });
    const result = await evaluateReleaseReadiness(db, adminAuth(), { configSetId: "cs-1" }, { validationGate: gateOk() });
    expect(result.level).toBe("in-sync");
  });

  it("stays ready (not in-sync) when a released tip exists but working has drifted", async () => {
    await seedReleasedBaseline("ver-1");
    // New working version with a different storage key: content drifted.
    await insertFileVersion(db, {
      id: "ver-2",
      fileId: "file-base",
      versionNumber: 2,
      storageKey: "org-1/files/board-v2.dts",
      checksum: "checksum-2",
      sizeBytes: 120,
      parsedIndex: {},
      origin: "upload",
      createdByUserId: "user-1"
    });
    await setCurrentVersion(db, { fileId: "file-base", versionId: "ver-2" });

    const result = await evaluateReleaseReadiness(db, adminAuth(), { configSetId: "cs-1" }, {
      validationGate: gateOk()
    });

    expect(result.level).toBe("ready");
    expect(result.releasedBaselineId).toBe("bl-released");
  });

  it("treats conflict-lookup infrastructure failure as readiness unavailable, not open-conflict", async () => {
    // A genuinely missing relation, not a mock: the conflict enrichment join
    // fails exactly like the incident that motivated CW-B2.
    await db.query(`drop table project_parameter_values cascade`);

    const result = await evaluateReleaseReadiness(db, adminAuth(), { configSetId: "cs-1" }, {
      validationGate: gateOk()
    });

    expect(result.available).toBe(false);
    expect(result.canCreateBaseline).toBe(false);
    expect(result.canRelease).toBe(false);
    expect(result.unavailableReason).toBe("Release readiness could not load open conflicts.");
    expect(result.blockers).toEqual([
      expect.objectContaining({
        code: "readiness-unavailable",
        message: "Release readiness could not load open conflicts.",
        remediation: { kind: "retry-evaluation", label: "Retry readiness evaluation" }
      })
    ]);
    expect(result.blockers.some((item) => item.code === "open-conflict")).toBe(false);
    expect(JSON.stringify(result)).not.toContain("project_parameter_values");
  });

  it("logs a correlated SQLSTATE without exposing the conflict query or bypassing the gate", async () => {
    await db.query("alter table parameter_file_sync_conflicts drop column project_parameter_value_id");
    const requestId = randomUUID();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await evaluateReleaseReadiness(db, adminAuth(), { configSetId: "cs-1", requestId });
      expect(result).toMatchObject({ available: false, canCreateBaseline: false, canRelease: false,
        blockers: [{ code: "readiness-unavailable", remediation: { kind: "retry-evaluation" } }] });
      const records = log.mock.calls.filter(([tag]) => tag === "[release-readiness]");
      expect(records).toHaveLength(1);
      expect(JSON.parse(records[0]![1])).toMatchObject({
        reference: requestId, configSetId: "cs-1", stage: "open-conflicts", reason: "PostgreSQL 42703"
      });
      expect(records[0]![1]).not.toMatch(/project_parameter_value_id|parameter_file_sync_conflicts|select |does not exist/i);
      expect(JSON.stringify(result)).not.toMatch(/project_parameter_value_id|PostgreSQL|42703/);
    } finally {
      log.mockRestore();
    }
  });

  it("orders blockers for missing member version, conflicts, pending changes, and governance", async () => {
    // Both members lose their current version (missing-primary + missing-member).
    await db.query(`update project_parameter_files set current_version_id = null where id = 'file-base'`);
    await insertProjectParameterFile(db, {
      id: "file-overlay",
      organizationId: "org-1",
      projectId: "project-1",
      fileName: "overlay.dts",
      format: "dts"
    });
    await attachToConfigSet("file-overlay", "overlay", 1);

    // Real open conflict hanging off the legacy identity graph and ver-1.
    await db.query(
      `insert into parameter_definitions (
         id, organization_id, name, description, explanation, config_format, module, default_range, unit, risk
       ) values ('pd-1', 'org-1', 'demo', 'demo parameter', 'demo', 'ENV', 'battery', '0-100', 'C', 'High')`
    );
    await db.query(
      `insert into project_parameter_values (
         id, organization_id, project_id, parameter_definition_id,
         current_value, recommended_value, value_version, updated_by_user_id
       ) values ('ppv-1', 'org-1', 'project-1', 'pd-1', '1', '1', 1, 'user-1')`
    );
    await db.query(
      `insert into parameter_drafts (
         id, organization_id, project_id, project_parameter_value_id, user_id,
         target_value, reason, origin, origin_file_version_id
       ) values
         ('draft-file', 'org-1', 'project-1', 'ppv-1', 'user-sync', '1', 'file sync', 'file_sync', 'ver-1'),
         ('draft-ui', 'org-1', 'project-1', 'ppv-1', 'user-ui', '2', 'ui edit', 'manual', null)`
    );
    await db.query(
      `insert into parameter_file_sync_conflicts (
         id, organization_id, project_id, project_parameter_value_id, parameter_definition_id,
         file_version_id, file_draft_id, ui_draft_id, file_value, ui_draft_value, status
       ) values ('conflict-1', 'org-1', 'project-1', 'ppv-1', 'pd-1', 'ver-1', 'draft-file', 'draft-ui', '1', '2', 'open')`
    );

    // Real pending change request (status inside the pending set).
    await db.query(
      `insert into parameter_change_requests (
         id, organization_id, project_id, parameter_definition_id, base_version,
         current_value, target_value, status, submitter_user_id
       ) values ('cr-1', 'org-1', 'project-1', 'pd-1', 1, '1', '2', 'submitted', 'user-1')`
    );

    // Real config revision with two open blocking governance tasks.
    await db.query(
      `insert into dts_config_revisions (id, organization_id, project_id, config_set_id, revision_number, status)
       values ('rev-1', 'org-1', 'project-1', 'cs-1', 1, 'resolved')`
    );
    await db.query(
      `insert into identity_mapping_tasks (id, organization_id, project_id, config_revision_id, status, task_kind)
       values
         ('task-1', 'org-1', 'project-1', 'rev-1', 'open', 'identity-ambiguity'),
         ('task-2', 'org-1', 'project-1', 'rev-1', 'open', 'identity-ambiguity')`
    );

    const result = await evaluateReleaseReadiness(db, adminAuth(), { configSetId: "cs-1" }, {
      validationGate: gateOk()
    });

    expect(result.level).toBe("blocked");
    expect(result.canCreateBaseline).toBe(false);
    expect(result.canRelease).toBe(false);
    expect(result.blockers.map((item) => item.code)).toEqual(
      expect.arrayContaining([
        "missing-primary-version",
        "missing-member-version",
        "open-conflict",
        "pending-change",
        "publish-blocking-governance"
      ])
    );
    const conflict = result.blockers.find((item) => item.code === "open-conflict");
    expect(conflict?.message).toContain("demo");
    expect(conflict?.target).toMatchObject({
      conflictId: "conflict-1",
      fileId: "file-base",
      fileName: "board.dts"
    });
    expect(conflict?.remediation.kind).toBe("resolve-conflict");
    const governance = result.blockers.find((item) => item.code === "publish-blocking-governance");
    expect(governance?.message).toContain("2 publish-blocking");
    const pending = result.blockers.find((item) => item.code === "pending-change");
    expect(pending?.message).toContain("1 server-visible");
  });

  it("hides toolchain paths in release blockers", async () => {
    const result = await evaluateReleaseReadiness(db, adminAuth(), { configSetId: "cs-1" }, {
      validationGate: { ...gateOk(), ok: false, failureCode: "toolchain-unavailable",
        diagnostics: [{ file: "board.dts", severity: "error", message: "spawn /private/server/venv/bin/dt-validate ENOENT" }] }
    });
    expect(result.blockers.find((item) => item.code === "hard-validation-error")).toMatchObject({
      message: "DTS 校验工具不可用，请联系管理员。",
      remediation: { label: "请修复配置校验问题。" }
    });
  });

  it("locates an unreadable source version alongside other blockers before invoking the compiler", async () => {
    const reason = Object.assign(new Error("https://private.example/signed-object?signature=secret"), {
      status: 404, code: "NoSuchKey"
    });
    const validate = vi.fn();
    const result = await evaluateReleaseReadiness(db, adminAuth(), {configSetId:"cs-1"}, {
      objectStore: {get: vi.fn().mockRejectedValue(reason), put: vi.fn()}, validator: {validate}, pendingChangeCount: 1
    });
    expect(validate).not.toHaveBeenCalled();
    expect(result).toMatchObject({level:"blocked", canCreateBaseline:false, canRelease:false});
    expect(result.blockers).toEqual(expect.arrayContaining([
      expect.objectContaining({code:"pending-change"}),
      expect.objectContaining({code:"config-set-source-read-failed", target:{fileId:"file-base", fileName:"board.dts"},
        message:"无法读取配置文件「board.dts」的第 1 版源码（HTTP 404 NoSuchKey）。",
        remediation:expect.objectContaining({kind:"retry-evaluation"})})
    ]));
    expect(JSON.stringify(result)).not.toMatch(/signed-object|signature|org-1\/files|校验工具/);
  });

  it("correlates an unexpected gate exception with its stage and keeps release blocked", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await evaluateReleaseReadiness(db, adminAuth(), {configSetId:"cs-1", requestId:"private-request-header"}, {
        objectStore: {get: async () => Buffer.from('/dts-v1/; / {};'), put: vi.fn()},
        validator: {validate: vi.fn().mockRejectedValue(new Error("private-provider-detail"))}
      });
      expect(result).toMatchObject({level:"blocked", canCreateBaseline:false, canRelease:false});
      const report = JSON.parse(log.mock.calls.find(([tag]) => tag === "[release-readiness]")![1]);
      expect(report).toMatchObject({reference:expect.any(String),configSetId:"cs-1",stage:"toolchain",reason:"unexpected-error"});
      expect(result.blockers).toContainEqual(expect.objectContaining({
        code:"readiness-unavailable", message:"定版检查在“执行 DTS 校验”阶段中断。",
        remediation:{kind:"retry-evaluation",label:expect.stringContaining(report.reference)}
      }));
      expect(JSON.stringify([result,report])).not.toMatch(/private-provider-detail|private-request-header|校验工具/);
    } finally {
      log.mockRestore();
    }
  });

  it("preserves the stale-gate conflict when members drift before validation", async () => {
    const sourceRead = new BaselineSourceRead();
    const original = sourceRead.checkMembers.bind(sourceRead);
    vi.spyOn(sourceRead, "checkMembers").mockImplementationOnce(rows =>
      original(rows.map(row => ({ ...row, currentVersionId: "previous" }))));
    const get = vi.fn();
    await expect(evaluateReleaseReadiness(db, adminAuth(), { configSetId: "cs-1" },
      { sourceRead, objectStore: { get, put: vi.fn() } }))
      .rejects.toMatchObject({ code: "CONFLICT", details: { code: "readiness-gate-stale" } });
    expect(get).not.toHaveBeenCalled();
  });

  it("allows compiler warnings and identifies a failed audit from the same readiness request", async () => {
    const deps = {
      objectStore: { get: async () => Buffer.from("/dts-v1/; / {};"), put: vi.fn() },
      validator: { validate: vi.fn().mockResolvedValue({
        ok: true, mode: "block", compiler: "dtc",
        diagnostics: Array.from({ length: 828 }, (_, i) => ({
          file: "board.dts", severity: "warning", message: `board warning ${i}`
        }))
      }) }
    };
    const auth = adminAuth();
    const requestId = randomUUID();
    const result = await evaluateReleaseReadiness(db, auth, { configSetId: "cs-1", requestId }, deps);
    expect(result).toMatchObject({ level: "ready", blockers: [], warnings: [], canCreateBaseline: true, canRelease: true });
    const audit = await db.query<{ metadata: Record<string, unknown> }>(
      "select metadata from public.audit_events where trace_id=$1 and kind='validation.gate'", [requestId]
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]!.metadata).toMatchObject({ ok: true, diagnosticCount: 828, errorCount: 0 });

    // The FK rejects the actual audit INSERT after this request's compiler succeeds.
    const failedRequestId = randomUUID();
    const missingActor = { ...auth, user: { ...auth.user, id: "missing-audit-actor" } };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const blocked = await evaluateReleaseReadiness(db, missingActor, { configSetId: "cs-1", requestId: failedRequestId }, deps);
      expect(deps.validator.validate).toHaveBeenCalledTimes(2);
      expect(blocked).toMatchObject({ level: "blocked", warnings: [], canCreateBaseline: false, canRelease: false,
        blockers: [{ code: "readiness-unavailable", message: "定版检查在“记录校验审计”阶段中断。",
          remediation: { label: expect.stringContaining(failedRequestId) } }] });
      const record = log.mock.calls.find(([tag]) => tag === "[release-readiness]")![1];
      expect(record).not.toMatch(/\n|missing-audit-actor|board warning/);
      expect(JSON.parse(record)).toMatchObject({ reference: failedRequestId, stage: "audit", reason: "PostgreSQL 23503" });
      const failedAudit = await db.query("select id from public.audit_events where trace_id=$1", [failedRequestId]);
      expect(failedAudit.rows).toHaveLength(0);
      const saveRequestId = randomUUID();
      await expect(assertReleaseGateAllows(db, missingActor, {
        configSetId: "cs-1", requestId: saveRequestId, action: "create", gateToken: result.gateToken
      }, deps)).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining(saveRequestId),
        details: { code: "config-set-gate-unavailable" } });
    } finally {
      log.mockRestore();
    }
  });

  it("surfaces policy warnings with acknowledgement state and blocks release until acknowledged", async () => {
    const result = await evaluateReleaseReadiness(db, adminAuth(), { configSetId: "cs-1" }, {
      validationGate: gateWarn()
    });
    expect(result.level).toBe("warning");
    expect(result.canCreateBaseline).toBe(true);
    expect(result.canRelease).toBe(false);
    expect(result.warnings[0]).toMatchObject({
      code: "toolchain-warning",
      acknowledgementRequired: true,
      acknowledged: false,
      remediation: { kind: "acknowledge-warning" }
    });

    const warningId = result.warnings[0].id;
    const acknowledged = await evaluateReleaseReadiness(
      db,
      adminAuth(),
      { configSetId: "cs-1", acknowledgedWarningIds: [warningId] },
      { validationGate: gateWarn() }
    );
    expect(acknowledged.level).toBe("ready");
    expect(acknowledged.canRelease).toBe(true);
    expect(acknowledged.warnings[0].acknowledged).toBe(true);
  });

  it("assertReleaseGateAllows rejects missing, stale, and blocked tokens", async () => {
    const ready = await evaluateReleaseReadiness(db, adminAuth(), { configSetId: "cs-1" }, {
      validationGate: gateOk()
    });

    await expect(
      assertReleaseGateAllows(db, adminAuth(), { configSetId: "cs-1", action: "create" }, { validationGate: gateOk() })
    ).rejects.toMatchObject({ details: expect.objectContaining({ code: "readiness-gate-required" }) });

    await expect(
      assertReleaseGateAllows(
        db,
        adminAuth(),
        { configSetId: "cs-1", gateToken: "stale-token", action: "create" },
        { validationGate: gateOk() }
      )
    ).rejects.toMatchObject({ details: expect.objectContaining({ code: "readiness-gate-stale" }) });

    await expect(
      assertReleaseGateAllows(
        db,
        adminAuth(),
        { configSetId: "cs-1", gateToken: ready.gateToken, action: "create" },
        { validationGate: gateOk() }
      )
    ).resolves.toMatchObject({ level: "ready" });

    // The base member loses its current version: readiness flips to blocked and
    // even a fresh token cannot authorize a release.
    await db.query(`update project_parameter_files set current_version_id = null where id = 'file-base'`);
    const blocked = await evaluateReleaseReadiness(db, adminAuth(), { configSetId: "cs-1" }, {
      validationGate: gateOk()
    });
    expect(blocked.level).toBe("blocked");
    await expect(
      assertReleaseGateAllows(
        db,
        adminAuth(),
        { configSetId: "cs-1", gateToken: blocked.gateToken, action: "release" },
        { validationGate: gateOk() }
      )
    ).rejects.toMatchObject({ details: expect.objectContaining({ code: "readiness-blocked" }) });
  });
});
