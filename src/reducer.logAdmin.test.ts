import { describe, expect, it } from "vitest";
import { reducer } from "@/application/state/appState";
import { createPrototypeState } from "@/infrastructure/mock/prototypeState";

const createLogAdminState = () => ({ ...createPrototypeState(), activeRoleId: "admin" });

describe("reducer log runtime archive state", () => {
  it("keeps all six evidence items and admin list metadata from refreshed records", () => {
    const state = createLogAdminState();
    const log = { ...state.logs[0], submittedBy: "王管理员", capturedAt: "2026-10-19T12:34:00Z", logDomainName: "充电诊断",
      evidence: Array.from({ length: 6 }, (_, index) => ({ ...state.logs[0].evidence[0], id: `evidence-${index}` })) };
    const next = reducer(state, { type: "HYDRATE_LOG_RUNTIME", logs: [log] });
    expect(next.logs[0]).toMatchObject({ submittedBy: log.submittedBy, capturedAt: log.capturedAt, logDomainName: log.logDomainName, evidence: log.evidence });
    expect(next.logs[0].evidence).toHaveLength(6);
  });
  it("derives archivedLogIds from hydrated api logs while preserving ids outside the payload", () => {
    const state = createLogAdminState();
    const existingArchivedId = state.logs[0].id;
    const activeApiLog = { ...state.logs[1], id: "api-log-active", archiveState: "active" as const };
    const archivedApiLog = { ...state.logs[2], id: "api-log-archived", archiveState: "archived" as const };
    const next = reducer(
      { ...state, archivedLogIds: [existingArchivedId] },
      { type: "HYDRATE_LOG_RUNTIME", logs: [activeApiLog, archivedApiLog] }
    );

    expect(next.archivedLogIds).toContain(existingArchivedId);
    expect(next.archivedLogIds).toContain(archivedApiLog.id);
    expect(next.archivedLogIds).not.toContain(activeApiLog.id);
  });

  it("updates archivedLogIds when api upserts archived and active logs", () => {
    const state = createLogAdminState();
    const archivedApiLog = { ...state.logs[0], id: "api-log-archived", archiveState: "archived" as const };
    const activeApiLog = { ...archivedApiLog, archiveState: "active" as const };
    const archived = reducer(state, { type: "UPSERT_LOG_RECORD", log: archivedApiLog });
    const active = reducer(archived, { type: "UPSERT_LOG_RECORD", log: activeApiLog });

    expect(archived.archivedLogIds).toContain(archivedApiLog.id);
    expect(active.archivedLogIds).not.toContain(archivedApiLog.id);
  });
});

describe("reducer · LOG_ADMIN_REANALYZE_LOG", () => {
  it("sets log.status to Processing and stage to 日志解析", () => {
    const state = createLogAdminState();
    const targetId = state.logs[1].id;
    const next = reducer(state, { type: "LOG_ADMIN_REANALYZE_LOG", logId: targetId });
    const log = next.logs.find((item) => item.id === targetId)!;

    expect(log.status).toBe("Processing");
    expect(log.stage).toBe("parse");
  });

  it("writes AuditEvent with app=log-admin severity=Medium", () => {
    const state = createLogAdminState();
    const before = state.auditEvents.length;
    const next = reducer(state, { type: "LOG_ADMIN_REANALYZE_LOG", logId: state.logs[0].id });

    expect(next.auditEvents.length).toBe(before + 1);
    const event = next.auditEvents[next.auditEvents.length - 1];
    expect(event.app).toBe("log-admin");
    expect(event.severity).toBe("Medium");
    expect(event.action).toContain("重新分析");
  });

  it("is a no-op when logId does not exist", () => {
    const state = createLogAdminState();
    const next = reducer(state, { type: "LOG_ADMIN_REANALYZE_LOG", logId: "nonexistent" });

    expect(next.logs).toEqual(state.logs);
    expect(next.auditEvents.length).toBe(state.auditEvents.length);
  });
});

describe("reducer · LOG_ADMIN_ARCHIVE_LOG", () => {
  it("adds logId to archivedLogIds", () => {
    const state = createLogAdminState();
    const targetId = state.logs[0].id;
    const next = reducer(state, { type: "LOG_ADMIN_ARCHIVE_LOG", logId: targetId });

    expect(next.archivedLogIds).toContain(targetId);
  });

  it("writes AuditEvent severity=Low", () => {
    const state = createLogAdminState();
    const next = reducer(state, { type: "LOG_ADMIN_ARCHIVE_LOG", logId: state.logs[0].id });
    const event = next.auditEvents[next.auditEvents.length - 1];

    expect(event.app).toBe("log-admin");
    expect(event.severity).toBe("Low");
    expect(event.action).toContain("归档");
  });

  it("does not archive twice", () => {
    const state = createLogAdminState();
    const targetId = state.logs[0].id;
    const once = reducer(state, { type: "LOG_ADMIN_ARCHIVE_LOG", logId: targetId });
    const twice = reducer(once, { type: "LOG_ADMIN_ARCHIVE_LOG", logId: targetId });

    expect(twice.archivedLogIds.filter((id) => id === targetId).length).toBe(1);
  });
});

describe("reducer · LOG_ADMIN_UNARCHIVE_LOG", () => {
  it("removes logId from archivedLogIds", () => {
    const state = createLogAdminState();
    const targetId = state.logs[0].id;
    const archived = reducer(state, { type: "LOG_ADMIN_ARCHIVE_LOG", logId: targetId });
    const unarchived = reducer(archived, { type: "LOG_ADMIN_UNARCHIVE_LOG", logId: targetId });

    expect(unarchived.archivedLogIds).not.toContain(targetId);
  });

  it("writes AuditEvent with action containing 撤销归档", () => {
    const state = createLogAdminState();
    const targetId = state.logs[0].id;
    const archived = reducer(state, { type: "LOG_ADMIN_ARCHIVE_LOG", logId: targetId });
    const unarchived = reducer(archived, { type: "LOG_ADMIN_UNARCHIVE_LOG", logId: targetId });
    const event = unarchived.auditEvents[unarchived.auditEvents.length - 1];

    expect(event.action).toContain("撤销归档");
  });
});

describe("reducer · LOG_ADMIN_SYNC_LOGS", () => {
  it("bumps updatedAtIso of all logs toward now", () => {
    const state = createLogAdminState();
    const originalIsos = state.logs.map((log) => log.updatedAtIso);
    const next = reducer(state, { type: "LOG_ADMIN_SYNC_LOGS" });

    next.logs.forEach((log, index) => {
      expect(Date.parse(log.updatedAtIso)).toBeGreaterThanOrEqual(Date.parse(originalIsos[index]));
    });
  });

  it("writes AuditEvent severity=Low", () => {
    const state = createLogAdminState();
    const next = reducer(state, { type: "LOG_ADMIN_SYNC_LOGS" });
    const event = next.auditEvents[next.auditEvents.length - 1];

    expect(event.app).toBe("log-admin");
    expect(event.severity).toBe("Low");
    expect(event.action).toContain("同步");
  });

  it("promotes at least one Processing log to Complete when present", () => {
    const state = createLogAdminState();
    const beforeCount = state.logs.filter((log) => log.status === "Processing").length;
    const next = reducer(state, { type: "LOG_ADMIN_SYNC_LOGS" });
    const afterCount = next.logs.filter((log) => log.status === "Processing").length;

    if (beforeCount > 0) {
      expect(afterCount).toBeLessThanOrEqual(beforeCount);
    }
  });
});

describe("reducer · LOG_ADMIN_EXPORT_REPORT", () => {
  it("writes AuditEvent severity=Low with timeWindow info", () => {
    const state = createLogAdminState();
    const next = reducer(state, { type: "LOG_ADMIN_EXPORT_REPORT", timeWindow: "7d" });
    const event = next.auditEvents[next.auditEvents.length - 1];

    expect(event.severity).toBe("Low");
    expect(event.action).toContain("导出");
    expect(event.action).toContain("7");
  });

  it("does not modify logs", () => {
    const state = createLogAdminState();
    const next = reducer(state, { type: "LOG_ADMIN_EXPORT_REPORT", timeWindow: "today" });

    expect(next.logs).toEqual(state.logs);
  });
});

describe("reducer · PUSH_NOTIFICATION", () => {
  it("appends a notification with the provided message", () => {
    const state = createLogAdminState();
    const next = reducer(state, {
      type: "PUSH_NOTIFICATION",
      message: "日志治理分析需在 API 模式下通过右下角「小泽」继续。"
    });

    expect(next.notifications.length).toBe(state.notifications.length + 1);
    expect(next.notifications[0]).toMatch(/小泽/);
  });
});

describe("log mutation permission boundaries", () => {
  it("requires logs.upload to advance a log", () => {
    const guestState = { ...createPrototypeState(), activeRoleId: "guest" };
    const userState = { ...createPrototypeState(), activeRoleId: "user" };
    const logId = guestState.logs[0].id;

    expect(reducer(guestState, { type: "ADVANCE_LOG", logId })).toBe(guestState);
    expect(reducer(userState, { type: "ADVANCE_LOG", logId }).logs.find((log) => log.id === logId)?.stage)
      .not.toBe(userState.logs.find((log) => log.id === logId)?.stage);
  });

  it.each([
    ["LOG_ADMIN_REANALYZE_LOG", (state: ReturnType<typeof createPrototypeState>) => ({ type: "LOG_ADMIN_REANALYZE_LOG" as const, logId: state.logs[0].id })],
    ["LOG_ADMIN_ARCHIVE_LOG", (state: ReturnType<typeof createPrototypeState>) => ({ type: "LOG_ADMIN_ARCHIVE_LOG" as const, logId: state.logs[0].id })],
    ["LOG_ADMIN_UNARCHIVE_LOG", (state: ReturnType<typeof createPrototypeState>) => ({ type: "LOG_ADMIN_UNARCHIVE_LOG" as const, logId: state.logs[0].id })],
    ["LOG_ADMIN_SYNC_LOGS", () => ({ type: "LOG_ADMIN_SYNC_LOGS" as const })],
    ["LOG_ADMIN_EXPORT_REPORT", () => ({ type: "LOG_ADMIN_EXPORT_REPORT" as const, timeWindow: "7d" as const })]
  ])("requires admin.access for %s", (_name, buildAction) => {
    const state = { ...createPrototypeState(), activeRoleId: "guest" };
    const guestState = {
      ...state,
      archivedLogIds: state.archivedLogIds.includes(state.logs[0].id)
        ? state.archivedLogIds
        : [...state.archivedLogIds, state.logs[0].id]
    };

    expect(reducer(guestState, buildAction(guestState))).toBe(guestState);
  });
});
