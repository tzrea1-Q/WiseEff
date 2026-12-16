import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { AuthContext } from "../auth/types";
import { createAgentInvocation, createUserInvocation } from "../auth/trustedInvocation";
import type { ObjectStore, StoredObject } from "../logs/objectStore";
import type { Database, QueryResult } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";

vi.mock("../audit/repository", () => ({
  createAuditEvent: vi.fn(async () => undefined)
}));

vi.mock("./preflight", () => ({
  runDebugOverlayPreflight: vi.fn(async () => ({
    ok: true,
    steps: [
      { step: "compile-base", outcome: "passed" },
      { step: "compile-overlay", outcome: "passed" },
      { step: "dry-run-merge", outcome: "passed" },
      { step: "assert-effect", outcome: "passed" }
    ],
    diagnostics: [],
    toolVersions: { dtc: "1.7.0", fdtoverlay: "1.7.0" },
    overlayBlob: Buffer.from("dtbo")
  }))
}));

vi.mock("./sensitiveGate", () => ({
  assertSensitiveReloadBatchAllowed: vi.fn(async () => []),
  matchReloadCandidatesSensitive: vi.fn(async () => [])
}));

import { createAuditEvent } from "../audit/repository";
import {
  getReloadResidue,
  startRestoreBaselineRun as startRestoreBaselineRunService,
  type DtsReloadServiceContext
} from "./service";
import { closeTestRefusalAuditSink, testRefusalAuditSink } from "./testRefusalSink";

type QueryCall = { text: string; values: unknown[] };

function auth(overrides: Partial<AuthContext> = {}): AuthContext {
  return {
    user: {
      id: "user-1",
      organizationId: "org-1",
      name: "Riley",
      email: "r@example.com",
      title: "HW",
      isActive: true
    },
    organization: { id: "org-1", name: "Org" },
    roles: [{ projectId: null, roleId: "hardware-user" }],
    permissions: ["debugging:dts-reload"],
    ...overrides
  };
}

function userContext(principal: AuthContext, requestId: string): DtsReloadServiceContext {
  return { invocation: createUserInvocation(principal), requestId, refusalSink: testRefusalAuditSink };
}

function agentContext(principal: AuthContext, requestId: string): DtsReloadServiceContext {
  return {
    invocation: createAgentInvocation(principal, {
      sessionId: "session-dts-reload",
      toolCallId: "tool-dts-reload",
      approval: { required: true, approvalId: "approval-dts-reload" }
    }),
    requestId,
    refusalSink: testRefusalAuditSink
  };
}

function startRestoreBaselineRun(
  db: Parameters<typeof startRestoreBaselineRunService>[0],
  objectStore: Parameters<typeof startRestoreBaselineRunService>[1],
  principal: Parameters<typeof startRestoreBaselineRunService>[2],
  input: Parameters<typeof startRestoreBaselineRunService>[3],
  context: Parameters<typeof startRestoreBaselineRunService>[4] = userContext(principal, "req-restore-user")
) {
  return startRestoreBaselineRunService(db, objectStore, principal, input, context);
}

function candidateRow(supportsDtsHotReload: boolean) {
  return {
    binding_id: "binding-1",
    project_id: "project-1",
    definition_id: "definition-1",
    definition_revision_id: "definition-revision-1",
    current_value_id: "value-1",
    catalog_release_id: "release-1",
    source_pin_id: "pin-1",
    source_occurrence_id: "occurrence-1",
    source_ref: "config-set:config-set-1",
    source_format: "dts",
    source_locator: { nodePath: "/amba/i2c@1/dev@6E", propertyKey: "watchdog_time" },
    value_kind: "number",
    value_payload: 6000,
    definition_content: { unit: "ms", supportsDtsHotReload },
    value_schema: { type: "number" },
    property_key: "watchdog_time",
    display_name: "Watchdog",
    module_id: "mod-charger",
    module_name: "charger",
    node_path: "/amba/i2c@1/dev@6E",
    compatible: "sc8562",
    config_revision_id: "rev-1",
    baseline_value: "<6000>",
    description: null,
    value_shape: { kind: "cells", bits: 32, cellsPerGroup: 1, groups: 1 },
    unit: "ms",
    constraints: { min: 0, max: 20000, cells: 1 }
  };
}

function createRestoreDb(options: { residue: Record<string, unknown> | null; supportsDtsHotReload?: boolean }) {
  const calls: QueryCall[] = [];
  const inserts: Array<{ purpose: unknown; status: unknown }> = [];

  const runQuery = async <Row,>(text: string, values: unknown[] = []): Promise<QueryResult<Row>> => {
    calls.push({ text, values });
    const normalized = text.replace(/\s+/g, " ").toLowerCase();

    if (normalized.includes("from dts_reload_device_residue")) {
      return {
        rows: (options.residue ? [options.residue] : []) as Row[],
        rowCount: options.residue ? 1 : 0
      };
    }

    if (normalized.includes("from project_parameter_bindings") || normalized.includes("as binding_id")) {
      return { rows: [candidateRow(options.supportsDtsHotReload ?? true)] as Row[], rowCount: 1 };
    }

    if (normalized.includes("md5(string_agg") || normalized.includes("from parameter_drafts") || normalized.includes("from dts_release_baseline") || normalized.includes("from project_parameter_files")) {
      return {
        rows: [{ count: "0", checksum: "", tip: "" }] as Row[],
        rowCount: 1
      };
    }

    if (normalized.includes("from dts_config_set")) {
      return { rows: [{ id: "config-set-1" }] as Row[], rowCount: 1 };
    }

    if (normalized.includes("from dts_config_revision_members member")) {
      return {
        rows: [
          {
            file_id: "file-1",
            file_version_id: "file-version-1",
            file_name: "board.dts",
            role: "board",
            sort_order: 0,
            storage_key: "key-board",
            format: "dts"
          }
        ] as Row[],
        rowCount: 1
      };
    }

    if (normalized.includes("insert into dts_reload_runs")) {
      inserts.push({ purpose: values[5], status: values[4] });
      return {
        rows: [
          {
            id: values[0],
            organization_id: values[1],
            project_id: values[2],
            config_revision_id: values[3],
            status: values[4],
            purpose: values[5],
            failure_code: values[6],
            steps: JSON.parse(String(values[7])),
            diagnostics: JSON.parse(String(values[8])),
            tool_versions: JSON.parse(String(values[9])),
            overlay_source_storage_key: values[10],
            overlay_source_sha256: values[11],
            overlay_artifact_storage_key: values[12],
            overlay_artifact_sha256: values[13],
            overlay_artifact_bytes: values[14],
            created_by_user_id: values[15],
            created_at: "2026-08-10T00:00:00.000Z",
            completed_at: values[16],
            device_id: values[17] ?? null,
            restores_source_run_id: values[18] ?? null
          }
        ] as Row[],
        rowCount: 1
      };
    }

    if (normalized.includes("insert into dts_reload_run_targets")) {
      return { rows: [] as Row[], rowCount: 1 };
    }

    if (normalized.includes("from dts_reload_run_targets")) {
      return {
        rows: [
          {
            binding_id: null,
            canonical_binding_id: "binding-1",
            canonical_definition_id: "definition-1",
            canonical_definition_revision_id: "definition-revision-1",
            canonical_current_value_id: "value-1",
            canonical_catalog_release_id: "release-1",
            canonical_source_pin_id: "pin-1",
            canonical_source_occurrence_id: "occurrence-1",
            canonical_config_revision_id: "rev-1",
            canonical_source_ref: "config-set:config-set-1",
            canonical_source_format: "dts",
            canonical_source_locator: { nodePath: "/amba/i2c@1/dev@6E", propertyKey: "watchdog_time" },
            node_path: "/amba/i2c@1/dev@6E",
            property_key: "watchdog_time",
            baseline_value: "<6000>",
            debug_value: "<6000>",
            sort_order: 0
          }
        ] as Row[],
        rowCount: 1
      };
    }

    return { rows: [] as Row[], rowCount: 0 };
  };

  const db: Database = {
    query: (text, values = []) => runQuery(text, values),
    transaction: async fn => fn(db)
  };

  return { db, calls, inserts };
}

function objectStore(): ObjectStore {
  return {
    put: vi.fn(async (input) => {
      const stored: StoredObject = {
        storageKey: `store/${input.fileName}`,
        checksumSha256: "sha",
        fileSizeBytes: input.bytes.length,
        contentType: input.contentType,
        fileName: input.fileName
      };
      return stored;
    }),
    get: vi.fn(async () => Buffer.from("dtbo")),
    delete: vi.fn(async () => undefined)
  };
}

describe("startRestoreBaselineRun", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("refuses when no residue is recorded for the device", async () => {
    const { db } = createRestoreDb({ residue: null });
    await expect(
      startRestoreBaselineRun(db, objectStore(), auth(), {
        projectId: "project-1",
        deviceId: "bridge:lab-1"
      })
    ).rejects.toMatchObject({
      details: { code: "reload-residue-missing" }
    });
  });

  it("starts a restore-purpose run with library baseline debug values and distinct audit", async () => {
    const { db, inserts } = createRestoreDb({
      residue: {
        organization_id: "org-1",
        device_id: "bridge:lab-1",
        project_id: "project-1",
        source_run_id: "run-residue",
        parameters: [
          {
            bindingId: "binding-1",
            propertyKey: "watchdog_time",
            nodePath: "/amba/i2c@1/dev@6E",
            baselineValue: "<6000>",
            debugValue: "<7000>"
          }
        ],
        recorded_at: "2026-08-10T00:00:00.000Z"
      }
    });

    const result = await startRestoreBaselineRun(db, objectStore(), auth(), {
      projectId: "project-1",
      deviceId: "bridge:lab-1"
    });

    expect(result.purpose).toBe("restore-baseline");
    expect(result.status).toBe("validated");
    expect(result.deviceId).toBe("bridge:lab-1");
    expect(result.restoresSourceRunId).toBe("run-residue");
    expect(result.targets[0]?.debugValue).toBe("<6000>");
    expect(inserts.some((row) => row.purpose === "restore-baseline")).toBe(true);

    const auditKinds = vi.mocked(createAuditEvent).mock.calls.map((call) => call[1].kind);
    expect(auditKinds).toContain("dts-reload-restore-started");
    expect(auditKinds).toContain("dts-reload-restore-validated");
    expect(auditKinds).not.toContain("dts-reload-run-start");
  });

  it("retains residue when its current effective definition disallows a compensating reload", async () => {
    const { db, calls, inserts } = createRestoreDb({
      supportsDtsHotReload: false,
      residue: {
        organization_id: "org-1", device_id: "bridge:lab-1", project_id: "project-1",
        source_run_id: "run-residue", recorded_at: "2026-08-10T00:00:00.000Z",
        parameters: [{ bindingId: "binding-1", propertyKey: "watchdog_time",
          nodePath: "/amba/i2c@1/dev@6E", baselineValue: "<6000>", debugValue: "<7000>" }]
      }
    });
    await expect(startRestoreBaselineRun(db, objectStore(), auth(), {
      projectId: "project-1", deviceId: "bridge:lab-1"
    })).rejects.toMatchObject({ details: { bindingId: "binding-1", blockReason: "definition-does-not-support-reload" } });
    expect(inserts).toEqual([]);
    expect(calls.some(({ text }) => /delete from dts_reload_device_residue/i.test(text))).toBe(false);
  });

  it("requires reboot instead of inventing a baseline for a driver default", async () => {
    const { db, calls, inserts } = createRestoreDb({
      residue: {
        organization_id: "org-1", device_id: "bridge:lab-1", project_id: "project-1",
        source_run_id: "run-residue", recorded_at: "2026-08-10T00:00:00.000Z",
        parameters: [{ bindingId: "default-1", propertyKey: "watchdog_time",
          nodePath: "/amba/i2c@1/dev@6E", baselineValue: null, debugValue: "<7000>" }]
      }
    });
    await expect(startRestoreBaselineRun(db, objectStore(), auth(), {
      projectId: "project-1", deviceId: "bridge:lab-1"
    })).rejects.toMatchObject({ details: { code: "reload-residue-baseline-missing" } });
    expect(inserts).toEqual([]);
    expect(calls.some(({ text }) => /delete from dts_reload_device_residue/i.test(text))).toBe(false);
  });

  it("rejects residue from another project", async () => {
    const { db } = createRestoreDb({
      residue: {
        organization_id: "org-1",
        device_id: "bridge:lab-1",
        project_id: "other-project",
        source_run_id: "run-residue",
        parameters: [
          {
            bindingId: "binding-1",
            propertyKey: "watchdog_time",
            nodePath: "/amba/i2c@1/dev@6E",
            baselineValue: "<6000>",
            debugValue: "<7000>"
          }
        ],
        recorded_at: "2026-08-10T00:00:00.000Z"
      }
    });

    await expect(
      startRestoreBaselineRun(db, objectStore(), auth(), {
        projectId: "project-1",
        deviceId: "bridge:lab-1"
      })
    ).rejects.toBeInstanceOf(ApiError);
  });

  it("refuses restore when a residue parameter's node path has drifted from the current binding", async () => {
    const { db, inserts } = createRestoreDb({
      residue: {
        organization_id: "org-1",
        device_id: "bridge:lab-1",
        project_id: "project-1",
        source_run_id: "run-residue",
        parameters: [
          {
            bindingId: "binding-1",
            propertyKey: "watchdog_time",
            // Recorded against a node the binding no longer resolves to (candidateRow is /amba/i2c@1/dev@6E).
            nodePath: "/amba/i2c@1/dev@OLDADDR",
            baselineValue: "<6000>",
            debugValue: "<7000>"
          }
        ],
        recorded_at: "2026-08-10T00:00:00.000Z"
      }
    });

    await expect(
      startRestoreBaselineRun(db, objectStore(), auth(), {
        projectId: "project-1",
        deviceId: "bridge:lab-1"
      })
    ).rejects.toMatchObject({
      details: {
        code: "reload-residue-node-drift",
        recordedNodePath: "/amba/i2c@1/dev@OLDADDR",
        currentNodePath: "/amba/i2c@1/dev@6E"
      }
    });
    expect(inserts).toEqual([]);
  });

  it("refuses callers lacking debugging:dts-reload", async () => {
    const { db } = createRestoreDb({ residue: null });
    await expect(
      startRestoreBaselineRun(
        db,
        objectStore(),
        auth({ permissions: [] }),
        { projectId: "project-1", deviceId: "bridge:lab-1" }
      )
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      details: { permission: "debugging:dts-reload" }
    });
  });

  it("refuses an agent actor on restore-baseline and audits dts-reload-agent-refused", async () => {
    const { db, inserts } = createRestoreDb({
      residue: {
        organization_id: "org-1",
        device_id: "bridge:lab-1",
        project_id: "project-1",
        source_run_id: "run-residue",
        parameters: [
          {
            bindingId: "binding-1",
            propertyKey: "watchdog_time",
            nodePath: "/amba/i2c@1/dev@6E",
            baselineValue: "<6000>",
            debugValue: "<7000>"
          }
        ],
        recorded_at: "2026-08-10T00:00:00.000Z"
      }
    });

    await expect(
      startRestoreBaselineRun(
        db,
        objectStore(),
        auth(),
        { projectId: "project-1", deviceId: "bridge:lab-1" },
        agentContext(auth(), "req-restore-agent")
      )
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      details: {
        code: "dts-reload-agent-refused",
        reason: "agent-refused",
        requireHuman: true,
        action: "restore"
      }
    });
    expect(inserts).toEqual([]);
    expect(createAuditEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        actorType: "agent",
        kind: "dts-reload-agent-refused",
        action: "deny",
        metadata: expect.objectContaining({
          code: "dts-reload-agent-refused",
          reason: "agent-refused",
          requireHuman: true,
          action: "restore"
        })
      })
    );
  });
});

describe("getReloadResidue authz", () => {
  it("refuses callers lacking debugging:view (and debugging:dts-reload)", async () => {
    const { db } = createRestoreDb({ residue: null });
    await expect(
      getReloadResidue(db, auth({ permissions: [] }), "bridge:lab-1")
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      details: { permission: "debugging:view" }
    });
  });

  it("allows callers with only debugging:view", async () => {
    const { db } = createRestoreDb({ residue: null });
    await expect(
      getReloadResidue(db, auth({ permissions: ["debugging:view"] }), "bridge:lab-1")
    ).resolves.toBeNull();
  });
});

afterAll(async () => closeTestRefusalAuditSink());
