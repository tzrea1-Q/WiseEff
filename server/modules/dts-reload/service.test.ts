import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AuthContext } from "../auth/types";
import { createAgentInvocation, createUserInvocation } from "../auth/trustedInvocation";
import type { ObjectStore, StoredObject } from "../logs/objectStore";
import { ApiError } from "../../shared/http/errors";
import {
  createManagedInstanceTestDatabase,
  isTestDatabaseAvailable,
  type EphemeralTestDatabase
} from "../../testing/testDatabase";
import { seedCoreGraph } from "../../testing/fixtures";
import { createPostgresDatabase, type RootDatabase } from "../../shared/database/client";
import { closeTestRefusalAuditSink, testRefusalAuditSink } from "./testRefusalSink";
import { createCanonicalServiceFixture } from "./testing/canonicalServiceFixture";

vi.mock("../audit/repository", () => ({
  createAuditEvent: vi.fn(async () => undefined)
}));

import { createAuditEvent } from "../audit/repository";
import * as reloadRepository from "./repository";
import * as deploy from "./deploy";
import { getReloadCandidateRow, insertReloadRun, insertReloadRunTarget, readLibraryFingerprint } from "./repository";
import {
  deployReloadRun,
  getReloadRun,
  listReloadCandidates,
  rowToCandidate,
  startReloadRun as startReloadRunService,
  type DtsReloadServiceContext
} from "./service";

const databaseAvailable = await isTestDatabaseAvailable();

function auth(overrides: Partial<AuthContext> = {}): AuthContext {
  return {
    user: {
      id: "user-1",
      organizationId: "org-1",
      name: "Riley Chen",
      email: "riley@example.com",
      title: "Hardware Committer",
      isActive: true
    },
    organization: { id: "org-1", name: "ChargeLab" },
    roles: [{ projectId: null, roleId: "hardware-user" }],
    permissions: ["debugging:dts-reload"],
    ...overrides
  };
}

function makeObjectStore(files: Record<string, Buffer> = {}) {
  const put = vi.fn(async (input: Parameters<ObjectStore["put"]>[0]): Promise<StoredObject> => {
    const storageKey = `${input.organizationId}/${input.fileName}`;
    files[storageKey] = input.bytes;
    return {
      storageKey,
      fileName: input.fileName,
      contentType: input.contentType,
      fileSizeBytes: input.bytes.byteLength,
      checksumSha256: `sha-${input.fileName}`
    };
  });
  const get = vi.fn(async (storageKey: string) => {
    // Unit toolchain scenarios control source bytes; HTTP acceptance uses real storage.
    const found = files[storageKey] ?? (storageKey.startsWith("org-1/dts-reload-") ? files["org-1/board.dts"] : undefined);
    if (!found) throw new Error(`missing ${storageKey}`);
    return found;
  });
  return { objectStore: { put, get } as ObjectStore, put, get, files };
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

async function startReloadRun(
  db: Parameters<typeof startReloadRunService>[0],
  objectStore: Parameters<typeof startReloadRunService>[1],
  principal: Parameters<typeof startReloadRunService>[2],
  input: Parameters<typeof startReloadRunService>[3],
  context: Parameters<typeof startReloadRunService>[4] = userContext(principal, "req-dts-user")
) {
  const targets = await Promise.all(input.targets.map(async (target) => {
    const row = await getReloadCandidateRow(db, { organizationId: principal.organization.id, projectId: input.projectId, bindingId: target.bindingId });
    if (!row) return target;
    const { candidate } = rowToCandidate(row);
    return { ...candidate.protectedReferencePin, ...candidate.writebackSourcePin, ...target,
      configRevisionId: target.configRevisionId ?? candidate.writebackSourcePin?.configRevisionId ?? undefined };
  }));
  return startReloadRunService(db, objectStore, principal, { ...input, targets }, context);
}

const BASE_DTS = `/dts-v1/;

/ {
\tamba {
\t\ti2c@FDF5E000 {
\t\t\tsc8562@6E {
\t\t\t\twatchdog_time = <6000>;
\t\t\t};
\t\t};
\t};
};
`;

describe.skipIf(!databaseAvailable)("dts-reload service", () => {
  let db: RootDatabase;
  let database: EphemeralTestDatabase;
  let canonicalFixture: Awaited<ReturnType<typeof createCanonicalServiceFixture>>;

  beforeEach(async () => {
    vi.mocked(createAuditEvent).mockClear();
    database = await createManagedInstanceTestDatabase("898svc");
    db = createPostgresDatabase(database.url);
    await seedCoreGraph(db, {
      organization: { id: "org-1", name: "ChargeLab" },
      users: [{ id: "user-1", name: "Riley Chen", email: "riley@example.com" }],
      projects: [{ id: "project-1" }]
    });
    canonicalFixture = await createCanonicalServiceFixture(db);
  });

  afterEach(async () => {
    await db?.close();
    await database?.drop();
  });

  async function seedCandidate(input: {
    bindingId: string;
    supportsDtsHotReload?: boolean | null;
    propertyKey?: string;
    displayName?: string;
    nodePath?: string | null;
    compatible?: string | null;
    configRevisionId?: string;
    baselineValue?: string | null;
    description?: string | null;
    valueShape?: Record<string, unknown>;
    unit?: string | null;
    constraints?: Record<string, unknown>;
  }) {
    await canonicalFixture.seedCandidate(input);
  }

  /** Register `board.dts` as the project's base config-set member pointing at `org-1/board.dts`. */
  async function seedBaseDtsFile() {
    await db.query(
      `insert into dts_config_set (id, organization_id, project_id, name)
       values ('cs-1', 'org-1', 'project-1', 'primary') on conflict (id) do nothing`
    );
    await db.query(
      `insert into project_parameter_files (
         id, organization_id, project_id, file_name, format, enabled,
         config_set_id, config_set_role, config_set_sort_order
       ) values ('file-base', 'org-1', 'project-1', 'board.dts', 'dts', true, 'cs-1', 'base', 0)`
    );
    await db.query(
      `insert into project_parameter_file_versions (
         id, file_id, version_number, storage_key, checksum, size_bytes, origin, created_by_user_id
       ) values ('filev-base', 'file-base', 1, 'org-1/board.dts', 'checksum-base', 128, 'upload', 'user-1')`
    );
    await db.query(`update project_parameter_files set current_version_id = 'filev-base' where id = 'file-base'`);
  }

  async function seedSensitiveRule(overrides: Record<string, unknown> = {}) {
    const rule = {
      id: "rule-1",
      organization_id: "org-1",
      project_id: null,
      match_type: "path",
      pattern: "/amba/i2c@FDF5E000/sc8562@6E",
      risk_tier: "high",
      required_capability: "parameter:edit-critical",
      enabled: true,
      ...overrides
    };
    await db.query(
      `insert into dts_sensitive_node_rules (
         id, organization_id, project_id, match_type, pattern, risk_tier, required_capability, enabled
       ) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        rule.id,
        rule.organization_id,
        rule.project_id,
        rule.match_type,
        rule.pattern,
        rule.risk_tier,
        rule.required_capability,
        rule.enabled
      ]
    );
  }

  async function reloadRunCount(): Promise<number> {
    const result = await db.query<{ count: string }>(
      "select count(*)::text as count from dts_reload_runs where organization_id = $1",
      ["org-1"]
    );
    return Number(result.rows[0].count);
  }

  describe("dts-reload policy gate", () => {
    it("refuses callers lacking debugging:view for candidate reads", async () => {
      await expect(listReloadCandidates(db, auth({ permissions: [] }), "project-1")).rejects.toMatchObject({
        code: "FORBIDDEN",
        details: { permission: "debugging:view" }
      });
    });
  });

  describe("listReloadCandidates", () => {
    it("preserves the pinned 22-row fod_status_new layout through listing and preflight", async () => {
      const source = `"0", "5",  "2",   "0x2240",
"1", "5",  "3",   "0x1025",
"2", "5",  "4",   "0x2240",
"3", "5",  "5",   "0x2240",
"4", "5",  "6",   "0x2240",
"5", "5",  "7",   "0x2240",
"6", "5",  "8",   "0x2240",
"7", "5",  "9",   "0x2240",
"8", "5",  "10",  "0x2240",
"9", "5",  "11",  "0x2240",
"10","5",  "12",  "0x2240",
"11","5",  "255", "0x2240",
"12","5",  "-1",  "0x6135",
"14","-1", "4",   "0x2235",
"15","-1", "5",   "0x2235",
"16","-1", "6",   "0x2435",
"17","-1", "7",   "0x2435",
"18","-1", "8",   "0x2435",
"19","-1", "9",   "0x2435",
"20","-1", "10",  "0x2435",
"21","-1", "255", "0x2435",
"22","-1", "-1",  "0x2240"`.replaceAll("\n", "\n\t\t");
      const bindingId = "binding-fod";
      await seedCandidate({
        bindingId, propertyKey: "fod_status_new", nodePath: "/charger",
        valueShape: { kind: "string-list" }, baselineValue: source, constraints: {}, unit: null
      });
      const { items } = await listReloadCandidates(db, auth(), "project-1");
      expect(items[0]).toMatchObject({ bindingId, baselineValue: source, resolvedValueShape: { kind: "string-list" } });
      const row = (await getReloadCandidateRow(db, { organizationId: "org-1", projectId: "project-1", bindingId }))!;
      expect(row.value_payload).toHaveLength(88);
      expect(rowToCandidate(row).candidate.baselineValue).toBe(source);
      const compact = source.replace(/,\s*/g, ", ");
      for (const source_raw_text of [null, "FOO_TABLE", '"obsolete", "source"']) {
        expect(rowToCandidate({ ...row, source_raw_text }).candidate.baselineValue).toBe(compact);
      }
      const { objectStore } = makeObjectStore({
        "org-1/board.dts": Buffer.from(`/dts-v1/;\n/ { charger { fod_status_new = ${source}; }; };`)
      });
      await seedBaseDtsFile();
      await expect(startReloadRun(db, objectStore, auth(), {
        projectId: "project-1", targets: [{ bindingId, debugValue: compact }]
      })).rejects.toMatchObject({ details: { code: "reload-no-value-change" } });
      const debugValue = source.replace("0x6135", "0x6136");
      const started = await startReloadRun(db, objectStore, auth(), {
        projectId: "project-1", targets: [{ bindingId, debugValue }]
      });
      expect(started.status).toBe("validated");
      expect(started.targets[0]).toMatchObject({ baselineValue: source, debugValue });
      const indent = "\t\t\t" + " ".repeat("fod_status_new = ".length);
      expect(started.overlaySource).toContain(`\t\t\tfod_status_new = ${debugValue.replaceAll("\n\t\t", "\n" + indent)};`);
    }, 60_000);

    it("uses the published name while retaining the candidate's pinned baseline and constraints", async () => {
      await seedCandidate({ bindingId: "binding-1", displayName: "看门狗超时" });
      const rows = await reloadRepository.listReloadCandidateRows(db, { organizationId: "org-1", projectId: "project-1" });
      const pinned = rows.find(row => row.binding_id === "binding-1")!;
      const read = vi.spyOn(reloadRepository, "listReloadCandidateRows").mockResolvedValueOnce([
        { ...pinned, display_name: "旧名称" }
      ]);
      try {
        const { items } = await listReloadCandidates(db, auth(), "project-1");
        expect(items[0]).toMatchObject({
          displayName: "看门狗超时", baselineValue: "<6000>", constraints: { min: 0, max: 20000 },
          protectedReferencePin: { definitionRevisionId: pinned.definition_revision_id, currentValueId: pinned.current_value_id }
        });
      } finally {
        read.mockRestore();
      }
    });

    it("returns library baseline values and constraints with debuggable classification", async () => {
      await seedCandidate({ bindingId: "binding-1" });
      await seedCandidate({
        bindingId: "binding-2",
        nodePath: "/amba",
        propertyKey: "status"
      });

      const result = await listReloadCandidates(db, auth(), "project-1");
      expect(result.items.filter(item => !item.usesDriverDefault)).toHaveLength(1);
      expect(result.items.filter(item => item.usesDriverDefault)).toHaveLength(7);
      expect(result.items.find((item) => item.bindingId === "binding-1")).toMatchObject({
        bindingId: "binding-1",
        baselineValue: "<6000>",
        description: "Watchdog timeout for charger safety.",
        constraints: { min: 0, max: 20000 },
        debuggable: true,
        sensitiveMatch: null,
        // Resolved shape is exposed so clients validate against the reload vocabulary.
        resolvedValueShape: { kind: "cells", bits: 32, cellsPerGroup: 1, groups: 1 }
      });
      expect(result.items.find((item) => item.bindingId === "binding-2")).toBeUndefined();
    });

    it("omits technically blocked rows and only returns the debuggable overlay target", async () => {
      await seedCandidate({
        bindingId: "binding-stale",
        propertyKey: "active_perf_limit",
        displayName: "active_perf_limit",
        nodePath: "/hisi_vbat_drop_protect_v2/middle_cpu",
        valueShape: { kind: "u32-array" },
        baselineValue: "<>",
        constraints: {},
        description: null
      });
      const blocked = (await listReloadCandidates(db, auth(), "project-1")).items;
      expect(blocked).toHaveLength(7);
      expect(blocked.every(item => item.usesDriverDefault && item.propertyKey !== "active_perf_limit")).toBe(true);
      await seedCandidate({
        bindingId: "binding-ok",
        propertyKey: "active_perf_limit",
        displayName: "active_perf_limit",
        nodePath: "/hisi_vbat_drop_protect_v2/middle_cpu",
        valueShape: { kind: "u32-array" },
        baselineValue: "<16 100 100 6 15 100 0 5 100>",
        constraints: {},
        description: null
      });
      await seedCandidate({
        bindingId: "binding-null-path",
        propertyKey: "active_perf_limit",
        displayName: "active_perf_limit",
        nodePath: null,
        valueShape: { kind: "u32-array" },
        baselineValue: "<16 100 100 6 15 100 0 5 100>",
        constraints: {},
        description: null
      });

      const result = await listReloadCandidates(db, auth(), "project-1");
      expect(result.items.filter(item => !item.usesDriverDefault)).toHaveLength(1);
      expect(result.items.filter(item => item.propertyKey === "active_perf_limit")).toHaveLength(1);
      expect(result.items[0]).toMatchObject({
        bindingId: "binding-ok",
        debuggable: true,
        propertyKey: "active_perf_limit"
      });
    });

    it("marks incomplete u32-array catalog shapes debuggable when baseline width is regular", async () => {
      await seedCandidate({
        bindingId: "binding-1",
        propertyKey: "active_perf_limit",
        valueShape: { kind: "u32-array" },
        baselineValue: "<16 100 100 6 15 100 0 5 100>",
        constraints: {}
      });

      const result = await listReloadCandidates(db, auth(), "project-1");
      expect(result.items[0]).toMatchObject({
        debuggable: true,
        valueShapeKind: "u32-array"
      });
    });

    it("marks GPIO-style mixed gpio_int candidates as debuggable", async () => {
      await seedCandidate({
        bindingId: "binding-1",
        propertyKey: "gpio_int",
        displayName: "gpio_int",
        valueShape: { kind: "mixed" },
        baselineValue: "<&gpio13 29 0>",
        constraints: { cells: 3 },
        description: "SC8562 interrupt GPIO"
      });

      const result = await listReloadCandidates(db, auth(), "project-1");
      expect(result.items[0]).toMatchObject({
        propertyKey: "gpio_int",
        valueShapeKind: "phandle-cells",
        debuggable: true,
        baselineValue: "<&gpio13 29 0>"
      });
    });

    it("marks catalog bytes /bits/ 8 candidates as debuggable", async () => {
      await seedCandidate({
        bindingId: "binding-1",
        propertyKey: "prevfod1_product_list",
        displayName: "prevfod1_product_list",
        nodePath: "/amba/i2c@FF24E000/mt5788@2B",
        valueShape: { kind: "bytes" },
        baselineValue: "/bits/ 8 <17>",
        constraints: {},
        unit: null,
        description: "product list"
      });

      const result = await listReloadCandidates(db, auth(), "project-1");
      expect(result.items[0]).toMatchObject({
        propertyKey: "prevfod1_product_list",
        valueShapeKind: "cells",
        debuggable: true,
        baselineValue: "/bits/ 8 <17>"
      });
    });

    it("exposes server-computed sensitive matches so the UI can mark elevated requirements before start", async () => {
      await seedCandidate({ bindingId: "binding-1" });
      await seedSensitiveRule({
        risk_tier: "critical",
        pattern: "/amba/i2c@FDF5E000/sc8562@6E"
      });

      const result = await listReloadCandidates(db, auth(), "project-1");
      expect(result.items[0]?.sensitiveMatch).toMatchObject({
        riskTier: "critical",
        requiredCapability: "parameter:edit-critical",
        ruleId: "rule-1",
        requiresElevatedCapability: true,
        requiresConfirmation: true
      });
    });
  });

  describe("startReloadRun", () => {
    it("preflights an absent property with the exact node and definition, without manufacturing a baseline", async () => {
      await seedCandidate({ bindingId: "binding-1" });
      await seedBaseDtsFile();
      const { objectStore } = makeObjectStore({ "org-1/board.dts": Buffer.from(BASE_DTS) });
      const scope = { organizationId: "org-1", projectId: "project-1" };
      const before = await readLibraryFingerprint(db, scope);
      const list = () => listReloadCandidates(db, auth(), scope.projectId);
      const { items } = await list();
      const candidate = items.find(item => item.propertyKey === "vout_ovp_mv")!;
      expect(candidate).toMatchObject({
        usesDriverDefault: true, baselineValue: null, debuggable: true,
        nodePath: "/amba/i2c@FDF5E000/sc8562@6E",
        protectedReferencePin: { configRevisionId: canonicalFixture.configRevisionId("binding-1") }
      });
      expect(candidate.protectedReferencePin?.currentValueId).toBeUndefined();
      expect(items.filter(item => item.propertyKey === "watchdog_time")).toHaveLength(1);
      const target = {
        ...candidate.protectedReferencePin, ...candidate.writebackSourcePin,
        bindingId: candidate.bindingId, debugValue: "<7000>",
        configRevisionId: candidate.protectedReferencePin!.configRevisionId!
      };
      const run = (change: Partial<typeof target>) => startReloadRunService(db, objectStore, auth(), {
        projectId: scope.projectId, targets: [{ ...target, ...change }]
      }, userContext(auth(), "req-dts-default"));
      await expect(run({ sourceLocator: {} })).rejects.toMatchObject({ details: { code: "reload-canonical-pin-stale" } });
      await expect(run({ debugValue: "/delete-property/" })).rejects.toMatchObject({ details: { code: "reload-default-delete" } });
      await expect(run({ debugValue: "<20001>" })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
      const result = await run({});
      expect(result.status, JSON.stringify(result.diagnostics)).toBe("validated");
      expect(result.overlaySource).toContain("vout_ovp_mv = <7000>");
      expect(result.targets[0]).toMatchObject({
        bindingId: target.bindingId, usesDriverDefault: true, baselineValue: null,
        canonicalBindingId: null, canonicalCurrentValueId: null, canonicalSourceOccurrenceId: null,
        canonicalSourceLocator: target.sourceLocator, canonicalDefinitionRevisionId: target.definitionRevisionId
      });
      const found = (await list()).items.find(item => item.bindingId === target.bindingId);
      expect(found?.lastReload?.runId).toBe(result.id);
      expect(await readLibraryFingerprint(db, scope)).toEqual(before);

      const execute = vi.spyOn(deploy, "executeReloadDeploy").mockImplementation(async input => {
        await input.beforeDeviceIo!();
        // A different connection cannot change recognition or publish after the final check.
        const writers = await db.query(`select pg_try_advisory_xact_lock(688004000041::bigint) as pointer,
          pg_try_advisory_xact_lock(hashtextextended('parameter-module-recognition:org-1',0)) as recognition,
          pg_try_advisory_xact_lock(hashtextextended('subject-registration:org-1',0)) as registration`);
        expect(writers.rows[0]).toEqual({ pointer: false, recognition: false, registration: false });
        return input.run;
      });
      const attempt = () => deployReloadRun(db, objectStore, auth(), {
        runId: result.id, deviceId: "device-1", bridgeId: "br-1", targetRef: "device-1",
        protocol: "hdc", confirmationTokens: ["confirm-dts-reload"]
      }, { bridgeRpcClient: { call: vi.fn() }, bridgeConnectionPool: { isConnected: () => true } },
      userContext(auth(), "req-default-deploy"));
      try {
        await db.transaction(async tx => {
          await tx.query("select pg_advisory_xact_lock(hashtextextended('subject-registration:org-1',0))");
          await expect(attempt()).rejects.toMatchObject({ details: { code: "reload-deploy-driver-default-busy" } });
          expect(execute).not.toHaveBeenCalled();
        });
        await attempt();
        // Switching to another config revision invalidates the absence proof.
        await db.query(`insert into dts_config_revisions
            (id, organization_id, project_id, config_set_id, revision_number, status)
          select 'replacement', organization_id, project_id, config_set_id, revision_number + 1, 'resolved'
          from dts_config_revisions where id=$1`, [target.configRevisionId]);
        await expect(attempt()).rejects.toMatchObject({ code: "CONFLICT" });
        expect(execute).toHaveBeenCalledTimes(1);
      } finally {
        execute.mockRestore();
      }
    }, 60_000);

    it.each([false, null])("omits an unsupported declaration (%s) and rejects an exact direct pin", async (supportsDtsHotReload) => {
      await seedCandidate({ bindingId: "binding-off", supportsDtsHotReload });
      const { objectStore, put } = makeObjectStore();
      const items = (await listReloadCandidates(db, auth(), "project-1")).items;
      expect(items).toHaveLength(7);
      expect(items.every(item => item.usesDriverDefault && item.propertyKey !== "watchdog_time")).toBe(true);
      await expect(startReloadRun(db, objectStore, auth(), {
        projectId: "project-1", targets: [{ bindingId: "binding-off", debugValue: "<7000>" }]
      })).rejects.toMatchObject({
        code: "VALIDATION_FAILED",
        details: { bindingId: "binding-off", blockReason: "definition-does-not-support-reload" }
      });
      expect(put).not.toHaveBeenCalled();
    });

    it("refuses a debug value outside declared constraints before involving the toolchain", async () => {
      await seedCandidate({ bindingId: "binding-1" });
      const { objectStore, put } = makeObjectStore();

      await expect(
        startReloadRun(db, objectStore, auth(), {
          projectId: "project-1",
          targets: [{ bindingId: "binding-1", debugValue: "<99999>" }]
        })
      ).rejects.toBeInstanceOf(ApiError);

      expect(put).not.toHaveBeenCalled();
      expect(await reloadRunCount()).toBe(0);
    });

    it("refuses a not-debuggable parameter through the API", async () => {
      await seedCandidate({ bindingId: "binding-bad", nodePath: null });
      const { objectStore, put } = makeObjectStore();

      await expect(
        startReloadRun(db, objectStore, auth(), {
          projectId: "project-1",
          targets: [{ bindingId: "binding-bad", debugValue: "<7000>" }]
        })
      ).rejects.toMatchObject({
        code: "VALIDATION_FAILED",
        details: { blockReason: "no-node-path" }
      });
      expect(put).not.toHaveBeenCalled();
    });

    it("refuses a multi-string debug value when the catalog shape is a single string", async () => {
      await seedCandidate({
        bindingId: "binding-1",
        propertyKey: "replace_sensor",
        valueShape: { kind: "string" },
        baselineValue: '"bat0_raw_temp"',
        constraints: {}
      });
      const { objectStore, put } = makeObjectStore();

      await expect(
        startReloadRun(db, objectStore, auth(), {
          projectId: "project-1",
          targets: [{ bindingId: "binding-1", debugValue: '"a", "b"' }]
        })
      ).rejects.toMatchObject({
        code: "VALIDATION_FAILED"
      });

      expect(put).not.toHaveBeenCalled();
      expect(await reloadRunCount()).toBe(0);
    });

    it("refuses a debug value whose cell dimensions do not match the declared value shape", async () => {
      await seedCandidate({
        bindingId: "binding-1",
        valueShape: { kind: "cells", bits: 32, cellsPerGroup: 3, groups: 1 },
        baselineValue: "<1 2 3>",
        constraints: {}
      });
      const { objectStore, put } = makeObjectStore();

      await expect(
        startReloadRun(db, objectStore, auth(), {
          projectId: "project-1",
          targets: [{ bindingId: "binding-1", debugValue: "<1 2>" }]
        })
      ).rejects.toMatchObject({
        code: "VALIDATION_FAILED",
        details: { expectedCellsPerGroup: 3 }
      });

      expect(put).not.toHaveBeenCalled();
      expect(await reloadRunCount()).toBe(0);
    });

    it("refuses a debug value beyond the unsigned range of the declared cell width", async () => {
      await seedCandidate({
        bindingId: "binding-1",
        propertyKey: "prevfod1_product_list",
        nodePath: "/amba/i2c@FF24E000/mt5788@2B",
        valueShape: { kind: "bytes" },
        baselineValue: "/bits/ 8 <17>",
        constraints: {}
      });
      const { objectStore, put } = makeObjectStore();

      await expect(
        startReloadRun(db, objectStore, auth(), {
          projectId: "project-1",
          targets: [{ bindingId: "binding-1", debugValue: "/bits/ 8 <300>" }]
        })
      ).rejects.toMatchObject({
        code: "VALIDATION_FAILED",
        message: expect.stringContaining('Integer literal "300" overflows a 8-bit cell'),
        details: { bindingId: "binding-1", debugValue: "/bits/ 8 <300>" }
      });

      expect(put).not.toHaveBeenCalled();
      expect(await reloadRunCount()).toBe(0);
    });

    it("infers cellsPerGroup from baseline for incomplete u32-array shapes during start", async () => {
      await seedCandidate({
        bindingId: "binding-1",
        propertyKey: "active_perf_limit",
        valueShape: { kind: "u32-array" },
        baselineValue: "<16 100 100 6 15 100 0 5 100>",
        constraints: {}
      });
      const { objectStore, put } = makeObjectStore();

      await expect(
        startReloadRun(db, objectStore, auth(), {
          projectId: "project-1",
          targets: [{ bindingId: "binding-1", debugValue: "<1 2 3>" }]
        })
      ).rejects.toMatchObject({
        code: "VALIDATION_FAILED",
        details: { expectedCellsPerGroup: 9 }
      });

      expect(put).not.toHaveBeenCalled();
      expect(await reloadRunCount()).toBe(0);
    });

    it("refuses a GPIO phandle debug value whose cell width does not match the baseline shape", async () => {
      await seedCandidate({
        bindingId: "binding-1",
        propertyKey: "gpio_int",
        valueShape: { kind: "mixed" },
        baselineValue: "<&gpio13 29 0>",
        constraints: { cells: 3 }
      });
      const { objectStore, put } = makeObjectStore();

      await expect(
        startReloadRun(db, objectStore, auth(), {
          projectId: "project-1",
          targets: [{ bindingId: "binding-1", debugValue: "<&gpio13 29>" }]
        })
      ).rejects.toMatchObject({
        code: "VALIDATION_FAILED",
        details: { expectedCellsPerGroup: 3 }
      });

      expect(put).not.toHaveBeenCalled();
      expect(await reloadRunCount()).toBe(0);
    });

    it("refuses a /bits/ 8 debug value whose width does not match the baseline", async () => {
      await seedCandidate({
        bindingId: "binding-1",
        propertyKey: "prevfod1_product_list",
        nodePath: "/amba/i2c@FF24E000/mt5788@2B",
        valueShape: { kind: "bytes" },
        baselineValue: "/bits/ 8 <17>",
        constraints: {}
      });
      const { objectStore, put } = makeObjectStore();

      await expect(
        startReloadRun(db, objectStore, auth(), {
          projectId: "project-1",
          targets: [{ bindingId: "binding-1", debugValue: "/bits/ 8 <1 2>" }]
        })
      ).rejects.toMatchObject({
        code: "VALIDATION_FAILED",
        details: { expectedCellsPerGroup: 1 }
      });

      expect(put).not.toHaveBeenCalled();
      expect(await reloadRunCount()).toBe(0);
    });

    it("persists a validated gpio_int phandle-cells reload", async () => {
      const baseKey = "org-1/board.dts";
      const gpioBase =
        "/dts-v1/;\n\n/ {\n\tgpiol13: gpio13 {\n\t};\n\tamba {\n\t\ti2c@FDF5E000 {\n\t\t\tsc8562@6E {\n\t\t\t\tgpio_int = <&gpio13 29 0>;\n\t\t\t};\n\t\t};\n\t};\n};\n".replace(
          "gpiol13:",
          "gpio13:"
        );
      const { objectStore, files } = makeObjectStore({ [baseKey]: Buffer.from(gpioBase, "utf8") });

      await seedCandidate({
        bindingId: "binding-1",
        propertyKey: "gpio_int",
        displayName: "gpio_int",
        valueShape: { kind: "mixed" },
        baselineValue: "<&gpio13 29 0>",
        constraints: { cells: 3 },
        unit: null
      });
      await seedBaseDtsFile();

      const result = await startReloadRun(db, objectStore, auth(), {
        projectId: "project-1",
        targets: [{ bindingId: "binding-1", debugValue: "<&gpio13 30 0>" }]
      });

      expect(result.status).toBe("validated");
      expect(result.overlaySource).toContain("gpio_int = <&gpio13 30 0>");
      expect(result.overlaySource).toContain('target-path = "/amba/i2c@FDF5E000/sc8562@6E"');
      expect(result.artifact?.sha256).toMatch(/^sha-/);
      expect(Object.keys(files).some((key) => key.endsWith(".dtbo"))).toBe(true);
    }, 60_000);

    it("persists a validated /bits/ 8 bytes reload for prevfod1_product_list", async () => {
      const baseKey = "org-1/board.dts";
      const bitsBase = `/dts-v1/;

/ {
\tamba {
\t\ti2c@FF24E000 {
\t\t\tmt5788@2B {
\t\t\t\tprevfod1_product_list = /bits/ 8 <17>;
\t\t\t};
\t\t};
\t};
};
`;
      const { objectStore, files } = makeObjectStore({ [baseKey]: Buffer.from(bitsBase, "utf8") });

      await seedCandidate({
        bindingId: "binding-1",
        propertyKey: "prevfod1_product_list",
        displayName: "prevfod1_product_list",
        nodePath: "/amba/i2c@FF24E000/mt5788@2B",
        valueShape: { kind: "bytes" },
        baselineValue: "/bits/ 8 <17>",
        constraints: {},
        unit: null
      });
      await seedBaseDtsFile();

      const result = await startReloadRun(db, objectStore, auth(), {
        projectId: "project-1",
        targets: [{ bindingId: "binding-1", debugValue: "/bits/ 8 <34>" }]
      });

      expect(result.status).toBe("validated");
      expect(result.overlaySource).toContain("prevfod1_product_list = /bits/ 8 <34>");
      expect(result.artifact?.sha256).toMatch(/^sha-/);
      expect(Object.keys(files).some((key) => key.endsWith(".dtbo"))).toBe(true);
    }, 60_000);

    it("persists a validated single-string reload for replace_sensor", async () => {
      const baseKey = "org-1/board.dts";
      const stringBase = `/dts-v1/;

/ {
\tbattery_temp_fitting {
\t\treplace_sensor = "bat0_raw_temp";
\t};
};
`;
      const { objectStore, files } = makeObjectStore({ [baseKey]: Buffer.from(stringBase, "utf8") });

      await seedCandidate({
        bindingId: "binding-1",
        propertyKey: "replace_sensor",
        displayName: "replace_sensor",
        nodePath: "/battery_temp_fitting",
        valueShape: { kind: "string" },
        baselineValue: '"bat0_raw_temp"',
        constraints: {},
        unit: null
      });
      await seedBaseDtsFile();

      const result = await startReloadRun(db, objectStore, auth(), {
        projectId: "project-1",
        targets: [{ bindingId: "binding-1", debugValue: '"bat1_raw_temp"' }]
      });

      expect(result.status).toBe("validated");
      expect(result.overlaySource).toContain('replace_sensor = "bat1_raw_temp"');
      expect(result.overlaySource).toContain('target-path = "/battery_temp_fitting"');
      expect(result.artifact?.sha256).toMatch(/^sha-/);
      expect(Object.keys(files).some((key) => key.endsWith(".dtbo"))).toBe(true);
    }, 60_000);

    it("refuses a batch that targets the same overlay path and property twice", async () => {
      await seedCandidate({
        bindingId: "binding-a",
        propertyKey: "active_perf_limit",
        valueShape: { kind: "u32-array" },
        baselineValue: "<16 100 100 6 15 100 0 5 100>",
        constraints: {}
      });
      await seedCandidate({
        bindingId: "binding-b",
        propertyKey: "active_perf_limit",
        valueShape: { kind: "u32-array" },
        baselineValue: "<16 100 100 6 15 100 0 5 100>",
        constraints: {}
      });
      const { objectStore, put } = makeObjectStore();

      await expect(
        startReloadRun(db, objectStore, auth(), {
          projectId: "project-1",
          targets: [
            { bindingId: "binding-a", debugValue: "<16 100 100 6 15 100 0 5 100>" },
            { bindingId: "binding-b", debugValue: "<17 100 100 6 15 100 0 5 100>" }
          ]
        })
      ).rejects.toMatchObject({
        code: "VALIDATION_FAILED",
        details: { code: "reload-duplicate-overlay-target" }
      });
      expect(put).not.toHaveBeenCalled();
    });

    it("blocks the whole batch when one target violates constraints", async () => {
      await seedCandidate({ bindingId: "binding-1" });
      await seedCandidate({
        bindingId: "binding-2",
        propertyKey: "vout_ovp_mv",
        constraints: { min: 0, max: 10000, cells: 1 }
      });
      const { objectStore, put } = makeObjectStore();

      await expect(
        startReloadRun(db, objectStore, auth(), {
          projectId: "project-1",
          targets: [
            { bindingId: "binding-1", debugValue: "<7000>" },
            { bindingId: "binding-2", debugValue: "<99999>" }
          ]
        })
      ).rejects.toBeInstanceOf(ApiError);

      expect(put).not.toHaveBeenCalled();
      expect(await reloadRunCount()).toBe(0);
    });

    it("persists a validated multi-node batch with one fragment per node", async () => {
      const baseKey = "org-1/board.dts";
      const multiBase = `/dts-v1/;

/ {
\tamba {
\t\ti2c@FDF5E000 {
\t\t\tsc8562@6E {
\t\t\t\twatchdog_time = <6000>;
\t\t\t\tvout_ovp_mv = <5000>;
\t\t\t};
\t\t};
\t\tuart@FDF02000 {
\t\t\tcurrent-speed = <9600>;
\t\t};
\t};
};
`;
      const { objectStore, files } = makeObjectStore({ [baseKey]: Buffer.from(multiBase, "utf8") });

      await seedCandidate({ bindingId: "binding-1" });
      await seedCandidate({
        bindingId: "binding-2",
        propertyKey: "vout_ovp_mv",
        baselineValue: "<5000>",
        constraints: { min: 0, max: 20000, cells: 1 }
      });
      await seedCandidate({
        bindingId: "binding-3",
        propertyKey: "current-speed",
        nodePath: "/amba/uart@FDF02000",
        baselineValue: "<9600>",
        constraints: { min: 0, max: 4000000, cells: 1 }
      });
      await seedBaseDtsFile();

      const result = await startReloadRun(db, objectStore, auth(), {
        projectId: "project-1",
        targets: [
          { bindingId: "binding-1", debugValue: "<7000>" },
          { bindingId: "binding-2", debugValue: "<0x1770>" },
          { bindingId: "binding-3", debugValue: "<115200>" }
        ]
      });

      expect(result.status).toBe("validated");
      expect(result.overlaySource).toContain("fragment@0");
      expect(result.overlaySource).toContain("fragment@1");
      expect(result.configRevisionId).toBeNull();
      expect(new Set(result.targets.map((target) => target.canonicalConfigRevisionId)).size).toBe(3);
      expect(result.overlaySource).toContain("watchdog_time = <7000>");
      expect(result.overlaySource).toContain("vout_ovp_mv = <0x1770>");
      expect(result.overlaySource).toContain("current-speed = <115200>");
      expect(result.overlaySource).not.toMatch(/^&/m);
      expect(result.artifact?.sha256).toMatch(/^sha-/);
      expect(Object.keys(files).some((key) => key.endsWith(".dtbo"))).toBe(true);

      const targets = await db.query<{ binding_id: string; debug_value: string }>(
        "select canonical_binding_id as binding_id, debug_value from dts_reload_run_targets where reload_run_id = $1 order by sort_order asc",
        [result.id]
      );
      expect(targets.rows).toEqual([
        { binding_id: "binding-1", debug_value: "<7000>" },
        { binding_id: "binding-2", debug_value: "<0x1770>" },
        { binding_id: "binding-3", debug_value: "<115200>" }
      ]);
    }, 60_000);

    it("persists a validated run with overlay source and artifact, and leaves the library fingerprint unchanged", async () => {
      const baseKey = "org-1/board.dts";
      const { objectStore, files } = makeObjectStore({ [baseKey]: Buffer.from(BASE_DTS, "utf8") });

      await seedCandidate({ bindingId: "binding-1" });
      await seedBaseDtsFile();
      const fingerprintBefore = await readLibraryFingerprint(db, {
        organizationId: "org-1",
        projectId: "project-1"
      });

      const result = await startReloadRun(db, objectStore, auth(), {
        projectId: "project-1",
        targets: [{ bindingId: "binding-1", debugValue: "<7000>" }]
      });

      expect(result.status).toBe("validated");
      expect(result.configRevisionId).toBe(canonicalFixture.configRevisionId("binding-1"));
      expect(result.overlaySource).toContain('target-path = "/amba/i2c@FDF5E000/sc8562@6E"');
      expect(result.overlaySource).not.toMatch(/^&/m);
      expect(result.overlaySource).toContain("watchdog_time = <7000>");
      expect(result.artifact?.sha256).toMatch(/^sha-/);
      expect(Object.keys(files).some((key) => key.endsWith(".dtbo"))).toBe(true);
      expect(vi.mocked(createAuditEvent).mock.calls.map((call) => call[1].kind)).toEqual([
        "dts-reload-run-start",
        "dts-reload-run-validated"
      ]);

      // The run persisted; the parameter library it read from is byte-for-byte untouched.
      const persisted = await db.query<{ status: string; failure_code: string | null }>(
        "select status, failure_code from dts_reload_runs where id = $1",
        [result.id]
      );
      expect(persisted.rows).toEqual([{ status: "validated", failure_code: null }]);
      const fingerprintAfter = await readLibraryFingerprint(db, {
        organizationId: "org-1",
        projectId: "project-1"
      });
      expect(fingerprintAfter).toEqual(fingerprintBefore);
    }, 60_000);

    it("blocks a wrong node path as a blocked run rather than completing", async () => {
      const baseKey = "org-1/board.dts";
      const { objectStore } = makeObjectStore({ [baseKey]: Buffer.from(BASE_DTS, "utf8") });

      await seedCandidate({ bindingId: "binding-1", nodePath: "/amba/i2c@WRONG/sc8562@6E" });
      await seedBaseDtsFile();

      const result = await startReloadRun(db, objectStore, auth(), {
        projectId: "project-1",
        targets: [{ bindingId: "binding-1", debugValue: "<7000>" }]
      });

      expect(result.status).toBe("blocked");
      expect(result.artifact).toBeNull();
      expect(
        result.diagnostics.some((d) => d.nodePath?.includes("WRONG") || /WRONG|does not exist/i.test(d.message))
      ).toBe(true);
      expect(vi.mocked(createAuditEvent).mock.calls.map((call) => call[1].kind)).toEqual([
        "dts-reload-run-start",
        "dts-reload-run-blocked"
      ]);

      const persisted = await db.query<{ status: string }>(
        "select status from dts_reload_runs where id = $1",
        [result.id]
      );
      expect(persisted.rows).toEqual([{ status: "blocked" }]);
    }, 60_000);

    it("blocks a misspelled property name via the property-existence assertion", async () => {
      const baseKey = "org-1/board.dts";
      const { objectStore } = makeObjectStore({ [baseKey]: Buffer.from(BASE_DTS, "utf8") });

      await seedCandidate({ bindingId: "binding-1", propertyKey: "watchdog_tyme" });
      await seedBaseDtsFile();

      const result = await startReloadRun(db, objectStore, auth(), {
        projectId: "project-1",
        targets: [{ bindingId: "binding-1", debugValue: "<7000>" }]
      });

      expect(result.status).toBe("blocked");
      expect(result.failureCode).toBe("property-absent-in-base");
      expect(result.diagnostics.some((d) => d.code === "property-absent-in-base")).toBe(true);
    }, 60_000);
  });

  describe("startReloadRun sensitive-node governance", () => {
    const elevatedAuth = () =>
      auth({ permissions: ["debugging:dts-reload", "parameter:edit-critical"],
        projectMemberships: [{ projectId: "project-1", roles: ["hardware-committer"] }] });

    it("refuses a high-tier match when the caller has only debugging:dts-reload", async () => {
      await seedCandidate({ bindingId: "binding-1" });
      await seedSensitiveRule({ risk_tier: "high" });
      const { objectStore, put } = makeObjectStore();

      await expect(
        startReloadRun(db, objectStore, auth(), {
          projectId: "project-1",
          targets: [{ bindingId: "binding-1", debugValue: "<7000>" }]
        })
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        status: 403,
        details: {
          code: "sensitive-node-reload-denied",
          riskTier: "high",
          bindingId: "binding-1",
          requiredCapability: "parameter:edit-critical",
          reason: "missing-capability"
        }
      });

      expect(put).not.toHaveBeenCalled();
      expect(await reloadRunCount()).toBe(0);
      expect(createAuditEvent).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          kind: "dts-reload-sensitive-node-denied",
          action: "deny",
          severity: "High",
          metadata: expect.objectContaining({
            reason: "missing-capability",
            riskTier: "high",
            bindingId: "binding-1"
          })
        })
      );
    });

    it("allows a high-tier match when the caller also has parameter:edit-critical", async () => {
      const baseKey = "org-1/board.dts";
      const { objectStore } = makeObjectStore({ [baseKey]: Buffer.from(BASE_DTS, "utf8") });
      await seedCandidate({ bindingId: "binding-1" });
      await seedSensitiveRule({ risk_tier: "high" });
      await seedBaseDtsFile();

      const result = await startReloadRun(db, objectStore, elevatedAuth(), {
        projectId: "project-1",
        targets: [{ bindingId: "binding-1", debugValue: "<7000>" }]
      });
      expect(result.status).toBe("validated");
    }, 60_000);

    it("refuses a critical-tier match without confirmation even with elevated capability", async () => {
      await seedCandidate({ bindingId: "binding-1" });
      await seedSensitiveRule({ risk_tier: "critical" });
      const { objectStore, put } = makeObjectStore();

      await expect(
        startReloadRun(db, objectStore, elevatedAuth(), {
          projectId: "project-1",
          targets: [{ bindingId: "binding-1", debugValue: "<7000>" }]
        })
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        details: {
          code: "sensitive-node-reload-denied",
          riskTier: "critical",
          reason: "missing-confirmation",
          requireConfirmation: true,
          expectedConfirmationToken: "confirm-sensitive-reload"
        }
      });
      expect(put).not.toHaveBeenCalled();
      expect(createAuditEvent).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          kind: "dts-reload-sensitive-node-denied",
          metadata: expect.objectContaining({ reason: "missing-confirmation" })
        })
      );
    });

    it("allows a critical-tier match with elevated capability plus confirm-sensitive-reload and audits High", async () => {
      const baseKey = "org-1/board.dts";
      const { objectStore } = makeObjectStore({ [baseKey]: Buffer.from(BASE_DTS, "utf8") });
      await seedCandidate({ bindingId: "binding-1" });
      await seedSensitiveRule({ risk_tier: "critical" });
      await seedBaseDtsFile();

      const result = await startReloadRun(
        db,
        objectStore,
        elevatedAuth(),
        {
          projectId: "project-1",
          targets: [{ bindingId: "binding-1", debugValue: "<7000>" }],
          confirmationToken: "confirm-sensitive-reload"
        }
      );
      expect(result.status).toBe("validated");
      expect(createAuditEvent).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          kind: "dts-reload-run-start",
          severity: "High",
          metadata: expect.objectContaining({
            sensitiveMatches: [
              expect.objectContaining({
                ruleId: "rule-1",
                riskTier: "critical",
                pattern: "/amba/i2c@FDF5E000/sc8562@6E"
              })
            ]
          })
        })
      );
    }, 60_000);

    it("refuses an agent actor for start even without a sensitive match and audits the refusal", async () => {
      await seedCandidate({ bindingId: "binding-1" });
      const { objectStore, put } = makeObjectStore();

      await expect(
        startReloadRun(
          db,
          objectStore,
          auth(),
          {
            projectId: "project-1",
            targets: [{ bindingId: "binding-1", debugValue: "<7000>" }]
          },
          agentContext(auth(), "req-dts-agent")
        )
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        details: {
          code: "dts-reload-agent-refused",
          reason: "agent-refused",
          requireHuman: true,
          action: "start"
        }
      });
      expect(put).not.toHaveBeenCalled();
      expect(createAuditEvent).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          actorType: "agent",
          kind: "dts-reload-agent-refused",
          action: "deny",
          metadata: expect.objectContaining({
            reason: "agent-refused",
            requireHuman: true,
            action: "start"
          })
        })
      );
    });

    it("refuses an agent actor for any sensitive match and audits requireHuman", async () => {
      await seedCandidate({ bindingId: "binding-1" });
      await seedSensitiveRule({ risk_tier: "high" });
      const { objectStore, put } = makeObjectStore();

      await expect(
        startReloadRun(
          db,
          objectStore,
          elevatedAuth(),
          {
            projectId: "project-1",
            targets: [{ bindingId: "binding-1", debugValue: "<7000>" }],
            confirmationToken: "confirm-sensitive-reload"
          },
          agentContext(elevatedAuth(), "req-dts-agent")
        )
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        details: {
          code: "dts-reload-agent-refused",
          reason: "agent-refused",
          requireHuman: true
        }
      });
      expect(put).not.toHaveBeenCalled();
      expect(createAuditEvent).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          actorType: "agent",
          kind: "dts-reload-agent-refused",
          metadata: expect.objectContaining({
            reason: "agent-refused",
            requireHuman: true
          })
        })
      );
    });

    it("refuses a critical-tier match without elevated capability before asking for confirmation", async () => {
      await seedCandidate({ bindingId: "binding-1" });
      await seedSensitiveRule({ risk_tier: "critical" });
      const { objectStore, put } = makeObjectStore();

      await expect(
        startReloadRun(db, objectStore, auth(), {
          projectId: "project-1",
          targets: [{ bindingId: "binding-1", debugValue: "<7000>" }],
          confirmationToken: "confirm-sensitive-reload"
        })
      ).rejects.toMatchObject({
        details: {
          code: "sensitive-node-reload-denied",
          riskTier: "critical",
          reason: "missing-capability"
        }
      });
      expect(put).not.toHaveBeenCalled();
    });

    it("refuses an agent actor for a critical-tier match even with elevated capability and confirmation", async () => {
      await seedCandidate({ bindingId: "binding-1" });
      await seedSensitiveRule({ risk_tier: "critical" });
      const { objectStore } = makeObjectStore();

      await expect(
        startReloadRun(
          db,
          objectStore,
          elevatedAuth(),
          {
            projectId: "project-1",
            targets: [{ bindingId: "binding-1", debugValue: "<7000>" }],
            confirmationToken: "confirm-sensitive-reload"
          },
          agentContext(elevatedAuth(), "req-dts-agent")
        )
      ).rejects.toMatchObject({
        details: {
          code: "dts-reload-agent-refused",
          reason: "agent-refused",
          requireHuman: true
        }
      });
    });

    it("matches compatible-kind rules for reload targets", async () => {
      await seedCandidate({ bindingId: "binding-1", compatible: "vendor,watchdog-v2" });
      await seedSensitiveRule({
        id: "rule-compat",
        match_type: "compatible",
        pattern: "vendor,watchdog*",
        risk_tier: "high"
      });
      const { objectStore } = makeObjectStore();

      await expect(
        startReloadRun(db, objectStore, auth(), {
          projectId: "project-1",
          targets: [{ bindingId: "binding-1", debugValue: "<7000>" }]
        })
      ).rejects.toMatchObject({
        details: {
          code: "sensitive-node-reload-denied",
          matchType: "compatible",
          pattern: "vendor,watchdog*"
        }
      });
    });
  });

  describe("getReloadRun", () => {
    it("reads legacy run evidence after refresh but refuses deployment under an undeclared definition", async () => {
      const overlay = '/dts-v1/;\n/plugin/;\n';
      const { objectStore } = makeObjectStore({
        "org-1/overlay.dts": Buffer.from(overlay, "utf8")
      });
      await seedCandidate({ bindingId: "binding-1", nodePath: "/amba/i2c@1/dev@6E", supportsDtsHotReload: null });
      await insertReloadRun(db, {
        id: "run-1",
        organizationId: "org-1",
        projectId: "project-1",
        configRevisionId: null,
        status: "validated",
        failureCode: null,
        steps: [],
        diagnostics: [],
        toolVersions: { dtc: null, fdtoverlay: null },
        overlaySourceStorageKey: "org-1/overlay.dts",
        overlaySourceSha256: "sha",
        overlayArtifactStorageKey: "org-1/overlay.dtbo",
        overlayArtifactSha256: "sha-art",
        overlayArtifactBytes: 8,
        createdByUserId: "user-1",
        completedAt: new Date().toISOString()
      });
      const candidate = (await getReloadCandidateRow(db, { organizationId: "org-1", projectId: "project-1", bindingId: "binding-1" }))!;
      await insertReloadRunTarget(db, {
        id: "target-run-1-0",
        reloadRunId: "run-1",
        bindingId: null,
        canonicalBindingId: candidate.binding_id,
        canonicalDefinitionId: candidate.definition_id,
        canonicalDefinitionRevisionId: candidate.definition_revision_id,
        canonicalCurrentValueId: candidate.current_value_id,
        canonicalCatalogReleaseId: candidate.catalog_release_id,
        canonicalSourcePinId: candidate.source_pin_id,
        canonicalSourceOccurrenceId: candidate.source_occurrence_id,
        canonicalConfigRevisionId: candidate.config_revision_id!,
        canonicalSourceRef: candidate.source_ref,
        canonicalSourceFormat: "dts",
        canonicalSourceLocator: candidate.source_locator,
        nodePath: "/amba/i2c@1/dev@6E",
        propertyKey: "watchdog_time",
        baselineValue: "<6000>",
        debugValue: "<7000>",
        sortOrder: 0
      });

      const result = await getReloadRun(db, objectStore, auth(), "run-1");
      expect(result.overlaySource).toBe(overlay);
      expect(result.artifact?.sha256).toBe("sha-art");
      const call = vi.fn();
      await expect(deployReloadRun(db, objectStore, auth(), {
        runId: result.id, deviceId: "device-1", bridgeId: "br-1", targetRef: "device-1",
        protocol: "hdc", confirmationTokens: ["confirm-dts-reload"]
      }, { bridgeRpcClient: { call }, bridgeConnectionPool: { isConnected: () => true } },
      userContext(auth(), "req-legacy-deploy"))).rejects.toMatchObject({
        details: { bindingId: "binding-1", blockReason: "definition-does-not-support-reload" }
      });
      expect(call).not.toHaveBeenCalled();
    });
  });
});

afterAll(async () => closeTestRefusalAuditSink());
