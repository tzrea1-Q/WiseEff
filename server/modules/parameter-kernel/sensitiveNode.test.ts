import { describe, expect, it, vi } from "vitest";
import type { AuthContext } from "../auth/types";
import { permissionsForBindings } from "../auth/policy";
import { createAgentInvocation, createUserInvocation } from "../auth/trustedInvocation";
import { createTrustedRefusalAuditSink } from "../audit/trustedRefusalSink";
import { createPostgresDatabase, type Queryable } from "../../shared/database/client";
import { withTempDatabase } from "../../testing/tempDatabase";
import { ApiError } from "../../shared/http/errors";
import {
  assertSensitiveNodeWriteAllowed,
  assertTrustedSensitiveNodeWriteAllowed,
  matchSensitiveRules,
  resolveDtsNodeCompatible,
  type SensitiveNodeRule
} from "./sensitiveNode";

vi.mock("../audit/repository", () => ({
  createAuditEvent: vi.fn().mockResolvedValue(undefined)
}));

import { createAuditEvent } from "../audit/repository";

const mockedCreateAuditEvent = vi.mocked(createAuditEvent);
function auth(overrides: Partial<AuthContext> = {}): AuthContext {
  return {
    user: {
      id: "user-1",
      organizationId: "org-1",
      name: "Riley Chen",
      email: "riley@example.com",
      title: "Engineer",
      isActive: true
    },
    organization: { id: "org-1", name: "ChargeLab" },
    roles: [{ projectId: "project-1", roleId: "hardware-user" }],
    permissions: ["parameter:view", "parameter:edit"],
    ...overrides
  };
}

function rule(overrides: Partial<SensitiveNodeRule> = {}): SensitiveNodeRule {
  return {
    id: "rule-1",
    organizationId: "org-1",
    projectId: null,
    matchType: "path",
    pattern: "safety/*",
    riskTier: "critical",
    requiredCapability: "parameter:edit-critical",
    enabled: true,
    ...overrides
  };
}

describe("matchSensitiveRules", () => {
  it("matches path patterns and returns riskTier + requiredCapability", () => {
    const matched = matchSensitiveRules(
      [rule({ pattern: "soc/safety@*", riskTier: "critical" })],
      { nodePath: "soc/safety@100/status", projectId: "project-1" }
    );

    expect(matched).toMatchObject({
      riskTier: "critical",
      requiredCapability: "parameter:edit-critical",
      matchType: "path"
    });
  });

  it("does not inherit a parent path rule for a complete node locator", () => {
    const matched = matchSensitiveRules(
      [rule({ pattern: "soc/safety@100", riskTier: "critical" })],
      {
        nodePath: "soc/safety@100/status",
        projectId: "project-1",
        sourcePathKind: "node-locator"
      }
    );

    expect(matched).toBeNull();
  });

  it("allows an explicit property path to match its owning node", () => {
    const matched = matchSensitiveRules(
      [rule({ pattern: "soc/safety@*", riskTier: "critical" })],
      {
        nodePath: "soc/safety@100/status",
        projectId: "project-1",
        sourcePathKind: "property-path"
      }
    );

    expect(matched?.riskTier).toBe("critical");
  });

  it("matches compatible patterns", () => {
    const matched = matchSensitiveRules(
      [rule({ id: "rule-compat", matchType: "compatible", pattern: "vendor,watchdog*", riskTier: "high" })],
      { nodePath: "amba/wdt@0", compatible: "vendor,watchdog-v2", projectId: "project-1" }
    );

    expect(matched).toMatchObject({
      riskTier: "high",
      matchType: "compatible"
    });
  });

  it("picks the highest riskTier when multiple rules match", () => {
    const matched = matchSensitiveRules(
      [
        rule({ id: "high", pattern: "soc/*", riskTier: "high" }),
        rule({ id: "critical", pattern: "soc/safety@*", riskTier: "critical" })
      ],
      { nodePath: "soc/safety@100/reg", projectId: "project-1" }
    );

    expect(matched?.riskTier).toBe("critical");
    expect(matched?.id).toBe("critical");
  });

  it("applies project-scoped rules and org-wide (null project) rules", () => {
    const matched = matchSensitiveRules(
      [
        rule({ id: "other-project", projectId: "project-2", pattern: "soc/*", riskTier: "critical" }),
        rule({ id: "org-wide", projectId: null, pattern: "soc/*", riskTier: "high" })
      ],
      { nodePath: "soc/cpu@0", projectId: "project-1" }
    );

    expect(matched?.id).toBe("org-wide");
  });

  it("returns null when no rules match", () => {
    expect(
      matchSensitiveRules([rule({ pattern: "other/*" })], {
        nodePath: "soc/cpu@0",
        projectId: "project-1"
      })
    ).toBeNull();
  });
});

describe("assertSensitiveNodeWriteAllowed", () => {
  function fakeDb(rules: SensitiveNodeRule[]): Queryable {
    return {
      query: vi.fn(async () => ({
        rows: rules.map((item) => ({
          id: item.id,
          organization_id: item.organizationId,
          project_id: item.projectId,
          match_type: item.matchType,
          pattern: item.pattern,
          risk_tier: item.riskTier,
          required_capability: item.requiredCapability,
          enabled: item.enabled
        })),
        rowCount: rules.length
      }))
    } as unknown as Queryable;
  }

  it("allows writes when no sensitive rules match", async () => {
    await expect(
      assertSensitiveNodeWriteAllowed(fakeDb([]), auth(), {
        organizationId: "org-1",
        projectId: "project-1",
        nodePath: "soc/cpu@0/clock-frequency",
        actorType: "user"
      })
    ).resolves.toBeUndefined();
    expect(mockedCreateAuditEvent).not.toHaveBeenCalled();
  });

  it("denies users without parameter:edit-critical on critical nodes with 403", async () => {
    await expect(
      assertSensitiveNodeWriteAllowed(fakeDb([rule()]), auth(), {
        organizationId: "org-1",
        projectId: "project-1",
        nodePath: "safety/cutover/status",
        actorType: "user"
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403
    } satisfies Partial<ApiError>);
  });

  it("allows users with parameter:edit-critical on critical nodes", async () => {
    await expect(
      assertSensitiveNodeWriteAllowed(
        fakeDb([rule()]),
        auth({ permissions: ["parameter:view", "parameter:edit", "parameter:edit-critical"], projectMemberships: [{ projectId: "project-1", roles: ["software-committer"] }] }),
        {
          organizationId: "org-1",
          projectId: "project-1",
          nodePath: "safety/cutover/status",
          actorType: "user"
        }
      )
    ).resolves.toBeUndefined();
  });

  it("always denies agent writes on critical nodes, requires human, and audits", async () => {
    mockedCreateAuditEvent.mockClear();

    await expect(
      assertSensitiveNodeWriteAllowed(
        fakeDb([rule()]),
        auth({ permissions: ["parameter:view", "parameter:edit", "parameter:edit-critical"] }),
        {
          organizationId: "org-1",
          projectId: "project-1",
          nodePath: "safety/cutover/status",
          actorType: "agent"
        }
      )
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403
    });

    expect(mockedCreateAuditEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        actorType: "agent",
        kind: "parameter-sensitive-node-denied",
        action: "deny",
        severity: "High",
        metadata: expect.objectContaining({
          riskTier: "critical",
          requireHuman: true,
          nodePath: "safety/cutover/status"
        })
      })
    );
  });

  it("writes the deny audit on the refusalDb pool handle, not the caller's transaction", async () => {
    mockedCreateAuditEvent.mockClear();
    const tx = fakeDb([rule()]);
    const refusalQueries: string[] = [];
    const refusalDb = {
      query: vi.fn(async (text: string) => {
        refusalQueries.push(text);
        return { rows: [], rowCount: 1 };
      }),
      transaction: vi.fn()
    } as never;

    await expect(
      assertSensitiveNodeWriteAllowed(
        tx,
        auth({ permissions: ["parameter:view", "parameter:edit", "parameter:edit-critical"] }),
        {
          organizationId: "org-1",
          projectId: "project-1",
          nodePath: "safety/cutover/status",
          actorType: "agent",
          requestId: "req-refusal"
        },
        { refusalDb, invocation: createAgentInvocation(
          auth({ permissions: ["parameter:view", "parameter:edit", "parameter:edit-critical"] }),
          { sessionId: "session-refusal", toolCallId: "tool-refusal", approval: { required: true, approvalId: "approval-refusal" } }
        ) }
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });

    // The audit went through writeRefusalAudit with the pool handle: the repository
    // mock received refusalDb (first arg), never the caller's tx.
    expect(mockedCreateAuditEvent).toHaveBeenCalledTimes(1);
    expect(mockedCreateAuditEvent.mock.calls[0][0]).toBe(refusalDb);
    expect(mockedCreateAuditEvent.mock.calls[0][1]).toMatchObject({
      kind: "parameter-sensitive-node-denied",
      action: "deny",
      traceId: "req-refusal"
    });
  });

  it("resolves compatible from dts_nodes and blocks writes matching compatible rules", async () => {
    const db = {
      query: vi.fn(async (text: string) => {
        if (text.includes("from dts_sensitive_node_rules")) {
          return {
            rows: [
              {
                id: "rule-compat",
                organization_id: "org-1",
                project_id: null,
                match_type: "compatible",
                pattern: "vendor,watchdog*",
                risk_tier: "high",
                required_capability: "parameter:edit-critical",
                enabled: true
              }
            ],
            rowCount: 1
          };
        }
        if (text.includes("dts_nodes")) {
          return {
            rows: [{ compatible: "vendor,watchdog-v2" }],
            rowCount: 1
          };
        }
        return { rows: [], rowCount: 0 };
      })
    } as unknown as Queryable;

    await expect(
      assertSensitiveNodeWriteAllowed(db, auth({ permissions: ["parameter:view", "parameter:edit"] }), {
        organizationId: "org-1",
        projectId: "project-1",
        nodePath: "amba/wdt@0/status",
        sourceFileName: "board.dts",
        actorType: "user"
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
      details: expect.objectContaining({
        requiredCapability: "parameter:edit-critical",
        riskTier: "high"
      })
    });

    expect(db.query).toHaveBeenCalledWith(
      expect.stringMatching(/dts_nodes/),
      expect.arrayContaining(["project-1", "board.dts"])
    );
  });
});

describe("assertTrustedSensitiveNodeWriteAllowed", () => {
  it.each([
    ["/power", "power"],
    ["power", "power"],
    ["/soc/left/power", "soc/left/power"],
    ["/soc/right/power", "soc/right/power"],
    ["/", ""]
  ])("resolves the complete locked DTS locator %s as structural path %s", async (locator, structuralPath) => {
    const query = vi.fn(async (sql: string, values?: readonly unknown[]) => {
      expect(sql).not.toContain("f.current_version_id");
      if (!sql.includes("dts_nodes n")) {
        expect(values).toEqual(["org-1", "project-1", "board.dts", "version-locked"]);
        return { rows: [{ file_id: "file-1", file_version_id: "version-locked", format: "dts" }], rowCount: 1 };
      }
      expect(sql).toContain("n.node_path = any($5::text[])");
      expect(sql).not.toMatch(/limit\s+1/i);
      expect(sql).not.toMatch(/\bor\s+n\.node_path|\blike\b/i);
      expect(values).toEqual(["org-1", "project-1", "board.dts", "version-locked", [structuralPath, `/${structuralPath}`]]);
      return { rows: [{ node_id: "node-1", compatible: null }], rowCount: 1 };
    });
    await expect(resolveDtsNodeCompatible({ query } as unknown as Queryable, {
      organizationId: "org-1", projectId: "project-1", sourceFileName: "board.dts",
      sourceFileVersionId: "version-locked", sourcePath: { kind: "node-locator", value: locator }
    })).resolves.toBeNull();
    expect(query).toHaveBeenCalledTimes(2);
  });

  it.each(["", "//power", "/power//child", "/power/", "/./power", "/power/..", ".", ".."])(
    "rejects malformed locked node locator %j without a node lookup", async (locator) => {
      const query = vi.fn(async (sql: string) => {
        expect(sql).not.toContain("dts_nodes n");
        return { rows: [{ file_id: "file-1", file_version_id: "version-locked", format: "dts" }], rowCount: 1 };
      });
      await expect(resolveDtsNodeCompatible({ query } as unknown as Queryable, {
        organizationId: "org-1", projectId: "project-1", sourceFileName: "board.dts",
        sourceFileVersionId: "version-locked", sourcePath: { kind: "node-locator", value: locator }
      })).rejects.toMatchObject({ code: "CONFLICT", details: {
        code: "parameter-sensitive-node-identity-mismatch"
      } });
    }
  );

  it.each([
    ["org-other", "project-1", "board.dts", "version-locked"],
    ["org-1", "project-other", "board.dts", "version-locked"],
    ["org-1", "project-1", "other.dts", "version-locked"],
    ["org-1", "project-1", "board.dts", "version-other"]
  ])("rejects substituted locked source scope %s/%s/%s/%s", async (organizationId, projectId, sourceFileName, sourceFileVersionId) => {
    const query = vi.fn(async (sql: string, values?: readonly unknown[]) => {
      expect(sql).not.toContain("dts_nodes n");
      expect(values).toEqual([organizationId, projectId, sourceFileName, sourceFileVersionId]);
      return { rows: [], rowCount: 0 };
    });
    await expect(resolveDtsNodeCompatible({ query } as unknown as Queryable, {
      organizationId, projectId, sourceFileName, sourceFileVersionId,
      sourcePath: { kind: "node-locator", value: "/power" }
    })).rejects.toMatchObject({ code: "CONFLICT", details: {
      code: "parameter-sensitive-source-version-mismatch"
    } });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("resolves compatible only from the exact server-owned file version when provided", async () => {
    let call = 0;
    const query = vi.fn(async (text: string, values?: readonly unknown[]) => {
      call += 1;
      expect(text).not.toContain("f.current_version_id");
      expect(text).toContain("f.organization_id = $1");
      expect(text).toContain("v.id = $4");
      if (call === 1) {
        expect(text).not.toContain("dts_nodes n");
        expect(values).toEqual(["org-1", "project-1", "board.dts", "version-locked"]);
        return { rows: [{ file_id: "file-1", file_version_id: "version-locked", format: "dts" }], rowCount: 1 };
      }
      expect(text).toContain("n.node_path = any($5::text[])");
      expect(text).not.toContain("or n.node_path");
      expect(values).toEqual(["org-1", "project-1", "board.dts", "version-locked", ["amba/wdt@0", "/amba/wdt@0"]]);
      return { rows: [{ node_id: "node-1", compatible: "vendor,locked-critical" }], rowCount: 1 };
    });

    await expect(resolveDtsNodeCompatible({ query } as unknown as Queryable, {
      organizationId: "org-1",
      projectId: "project-1",
      sourceFileName: "board.dts",
      sourceFileVersionId: "version-locked",
      sourcePath: { kind: "node-locator", value: "amba/wdt@0" }
    })).resolves.toBe("vendor,locked-critical");
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("resolves a property-path owning node with either persisted locator spelling", async () => {
    let call = 0;
    const query = vi.fn(async (text: string, values?: readonly unknown[]) => {
      call += 1;
      if (call === 1) {
        return { rows: [{ file_id: "file-1", file_version_id: "version-locked", format: "dts" }], rowCount: 1 };
      }
      expect(text).toContain("n.node_path = any($5::text[])");
      expect(values).toEqual(["org-1", "project-1", "board.dts", "version-locked", ["amba/wdt@0", "/amba/wdt@0"]]);
      return { rows: [{ node_id: "node-1", compatible: "vendor,locked-critical" }], rowCount: 1 };
    });

    await expect(resolveDtsNodeCompatible({ query } as unknown as Queryable, {
      organizationId: "org-1",
      projectId: "project-1",
      sourceFileName: "board.dts",
      sourceFileVersionId: "version-locked",
      sourcePath: { kind: "property-path", value: "/amba/wdt@0/status" }
    })).resolves.toBe("vendor,locked-critical");
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("fails closed when the exact file version has no matching file and node identity", async () => {
    const db = {
      query: vi.fn(async () => ({ rows: [], rowCount: 0 }))
    } as unknown as Queryable;
    await expect(resolveDtsNodeCompatible(db, {
      organizationId: "org-1",
      projectId: "project-1",
      sourceFileName: "board.dts",
      sourceFileVersionId: "version-substituted",
      sourcePath: { kind: "property-path", value: "/amba/wdt@0/status" }
    })).rejects.toMatchObject({
      code: "CONFLICT",
      details: expect.objectContaining({ code: "parameter-sensitive-source-version-mismatch" })
    });
  });

  it.each(["amba/wdt@0/missing", "/amba/wdt@0/missing"])("fails closed when exact node locator %s is absent instead of inheriting its parent", async (locator) => {
    let call = 0;
    const db = {
      query: vi.fn(async () => {
        call += 1;
        return call === 1
          ? { rows: [{ file_id: "file-1", file_version_id: "version-locked", format: "dts" }], rowCount: 1 }
          : { rows: [], rowCount: 0 };
      })
    } as unknown as Queryable;

    await expect(resolveDtsNodeCompatible(db, {
      organizationId: "org-1",
      projectId: "project-1",
      sourceFileName: "board.dts",
      sourceFileVersionId: "version-locked",
      sourcePath: { kind: "node-locator", value: locator }
    })).rejects.toMatchObject({
      code: "CONFLICT",
      details: expect.objectContaining({ code: "parameter-sensitive-node-identity-mismatch" })
    });
    expect(call).toBe(2);
  });

  it("preserves a persisted exact node with compatible NULL as a no-compatible result", async () => {
    let call = 0;
    const db = {
      query: vi.fn(async () => {
        call += 1;
        return call === 1
          ? { rows: [{ file_id: "file-1", file_version_id: "version-locked", format: "dts" }], rowCount: 1 }
          : { rows: [{ node_id: "node-1", compatible: null }], rowCount: 1 };
      })
    } as unknown as Queryable;

    await expect(resolveDtsNodeCompatible(db, {
      organizationId: "org-1",
      projectId: "project-1",
      sourceFileName: "board.dts",
      sourceFileVersionId: "version-locked",
      sourcePath: { kind: "node-locator", value: "amba/wdt@0" }
    })).resolves.toBeNull();
    expect(call).toBe(2);
  });

  it("ignores a caller compatible value when an exact source version is supplied", async () => {
    let call = 0;
    const db = {
      query: vi.fn(async (text: string) => {
        call += 1;
        expect(text).not.toContain("f.current_version_id");
        return call === 1
          ? { rows: [{ file_id: "file-1", file_version_id: "version-locked", format: "dts" }], rowCount: 1 }
          : { rows: [{ node_id: "node-1", compatible: "vendor,locked" }], rowCount: 1 };
      })
    } as unknown as Queryable;

    await expect(resolveDtsNodeCompatible(db, {
      organizationId: "org-1",
      projectId: "project-1",
      sourceFileName: "board.dts",
      sourceFileVersionId: "version-locked",
      sourcePath: { kind: "node-locator", value: "amba/wdt@0" }
    })).resolves.toBe("vendor,locked");
    expect(call).toBe(2);
  });

  it("does not fall back to the mutable current version for a trusted file write", async () => {
    await withTempDatabase({ prefix: "senswriteexact" }, async ({ connectionString }) => {
      const trustedRefusalRoot = createPostgresDatabase(connectionString);
      let primaryError: unknown;
      try {
        const query = vi.fn(async () => ({ rows: [], rowCount: 0 }));
        const db: Queryable = { query };
        const principal = auth({ permissions: ["parameter:view", "parameter:edit", "parameter:edit-critical"] });
        const refusalSink = createTrustedRefusalAuditSink(trustedRefusalRoot);

        await expect(assertTrustedSensitiveNodeWriteAllowed(db, principal, {
          organizationId: "org-1",
          projectId: "project-1",
          nodePath: "amba/wdt@0/status",
          sourceFileName: "board.dts",
          invocation: createUserInvocation(principal),
          requestId: "trusted-write-missing-version",
          refusalSink,
        })).rejects.toMatchObject({
          name: "ApiError",
          code: "CONFLICT",
          details: { code: "parameter-sensitive-source-version-mismatch" },
        });
        expect(query).not.toHaveBeenCalled();
      } catch (error) {
        primaryError = error;
      }
      try {
        await trustedRefusalRoot.close();
      } catch (cleanupError) {
        if (primaryError === undefined) throw cleanupError;
      }
      if (primaryError !== undefined) throw primaryError;
    });
  });

  it("rejects a caller-supplied compatible without an exact server-owned source", async () => {
    await withTempDatabase({ prefix: "senswritecompatible" }, async ({ connectionString }) => {
      const trustedRefusalRoot = createPostgresDatabase(connectionString);
      let primaryError: unknown;
      try {
        const query = vi.fn(async () => ({ rows: [], rowCount: 0 }));
        const principal = auth({ permissions: ["parameter:view", "parameter:edit", "parameter:edit-critical"] });
        const refusalSink = createTrustedRefusalAuditSink(trustedRefusalRoot);

        await expect(assertTrustedSensitiveNodeWriteAllowed({ query }, principal, {
          organizationId: "org-1",
          projectId: "project-1",
          nodePath: "amba/wdt@0",
          compatible: "vendor,client-supplied",
          invocation: createUserInvocation(principal),
          requestId: "trusted-write-client-compatible",
          refusalSink,
        })).rejects.toMatchObject({
          name: "ApiError",
          code: "CONFLICT",
          details: { code: "parameter-sensitive-source-version-mismatch" },
        });
        expect(query).not.toHaveBeenCalled();
      } catch (error) {
        primaryError = error;
      }
      try {
        await trustedRefusalRoot.close();
      } catch (cleanupError) {
        if (primaryError === undefined) throw cleanupError;
      }
      if (primaryError !== undefined) throw primaryError;
    });
  });

  it("allows a capable direct User invocation through the shared trusted write guard", async () => {
    await withTempDatabase({ prefix: "senswriteunit" }, async ({ connectionString }) => {
      const trustedRefusalRoot = createPostgresDatabase(connectionString);
      let primaryError: unknown;
      try {
        const trustedRefusalSink = createTrustedRefusalAuditSink(trustedRefusalRoot);
        const principal = auth({
          permissions: ["parameter:view", "parameter:edit", "parameter:edit-critical"], projectMemberships: [{ projectId: "project-1", roles: ["software-committer"] }]
        });
        let capability = "parameter:edit-critical";
        const db = {
          query: vi.fn(async () => ({
            rows: [
              {
                id: "rule-1",
                organization_id: "org-1",
                project_id: null,
                match_type: "path",
                pattern: "safety/*",
                risk_tier: "critical",
                required_capability: capability,
                enabled: true
              }
            ],
            rowCount: 1
          }))
        } as unknown as Queryable;

        await expect(
          assertTrustedSensitiveNodeWriteAllowed(db, principal, {
            organizationId: "org-1",
            projectId: "project-1",
            nodePath: "safety/cutover/status",
            invocation: createUserInvocation(principal),
            requestId: "request-trusted-write-user",
            refusalSink: trustedRefusalSink
          })
        ).resolves.toBeUndefined();
        const reviewer = auth({ roles: [{ projectId: "project-1", roleId: "software-committer" }],
          projectMemberships: [], permissions: ["parameter:view", "parameter:review", "parameter:edit-critical"] });
        const review = { organizationId: "org-1", projectId: "project-1", nodePath: "safety/cutover/status",
          authorization: "review" as const, invocation: createUserInvocation(reviewer),
          requestId: "request-trusted-review-user", refusalSink: trustedRefusalSink };
        await expect(assertTrustedSensitiveNodeWriteAllowed(db, reviewer, review)).resolves.toBeUndefined();
        await expect(assertTrustedSensitiveNodeWriteAllowed(db, reviewer, { ...review, authorization: undefined }))
          .rejects.toMatchObject({ code: "FORBIDDEN" });
        const reviewOnly = { ...reviewer, permissions: permissionsForBindings(reviewer.roles) };
        const reviewOnlyInput = { ...review, invocation: createUserInvocation(reviewOnly) };
        for (capability of ["parameter:edit-critical", "parameter:edit"]) {
          await expect(assertTrustedSensitiveNodeWriteAllowed(db, reviewOnly, reviewOnlyInput)).resolves.toBeUndefined();
          await expect(assertTrustedSensitiveNodeWriteAllowed(db, reviewOnly, { ...reviewOnlyInput, authorization: undefined }))
            .rejects.toMatchObject({ code: "FORBIDDEN" });
        }
        capability = "users:manage";
        await expect(assertTrustedSensitiveNodeWriteAllowed(db, reviewOnly, reviewOnlyInput))
          .rejects.toMatchObject({ code: "FORBIDDEN" });
        capability = "parameter:edit-critical";
        for (const role of [
          { projectId: "project-1", roleId: "software-user" as const },
          { projectId: "other-project", roleId: "software-committer" as const }
        ]) {
          const unqualified = { ...reviewer, roles: [role] };
          await expect(assertTrustedSensitiveNodeWriteAllowed(db, unqualified,
            { ...review, invocation: createUserInvocation(unqualified) })).rejects.toMatchObject({ code: "FORBIDDEN" });
        }
      } catch (error) {
        primaryError = error;
      }
      try {
        await trustedRefusalRoot.close();
      } catch (cleanupError) {
        if (primaryError === undefined) throw cleanupError;
      }
      if (primaryError !== undefined) throw primaryError;
    });
  });

  it("rejects a mismatched organization scope before sensitive rule lookup", async () => {
    const query = vi.fn(async () => ({ rows: [], rowCount: 0 }));
    const db: Queryable = { query };
    const principal = auth({ permissions: ["parameter:view", "parameter:edit", "parameter:edit-critical"] });

    await expect(assertTrustedSensitiveNodeWriteAllowed(db, principal, {
      organizationId: "other-org",
      projectId: "project-1",
      nodePath: "amba/wdt@0/status",
      invocation: createUserInvocation(principal),
      requestId: "request-cross-org",
      refusalSink: { write: vi.fn() } as never
    })).rejects.toMatchObject({ name: "TrustedInvocationContextError" });
    expect(query).not.toHaveBeenCalled();
  });
});
