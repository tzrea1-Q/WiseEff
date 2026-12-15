import { describe, expect, it } from "vitest";
import {
  buildParameterAdminProjectsFromState,
  mapProjectAdminSummaryDto,
  summarizeParameterAdminProjects
} from "./parameterAdminProjects";
import { initialState } from "@/infrastructure/mock/prototypeState";

describe("parameterAdminProjects", () => {
  it("keeps archived lifecycle visible even when initialization is incomplete", () => {
    const legacy = { id: "archived", name: "Archived", code: "ARC", status: "archived",
      initializationStatus: "not_initialized", moduleCount: 0, parameterCount: 0, openConflictCount: 0,
      releasedBaselineCount: 1, updatedAt: "2026-10-15T00:00:00Z" };
    expect(mapProjectAdminSummaryDto(legacy)).toMatchObject({ status: "archived", statusLabel: "已归档" });
  });
  it("builds project rows from mock state", () => {
    const rows = buildParameterAdminProjectsFromState(initialState);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]).toMatchObject({
      id: expect.any(String),
      name: expect.any(String),
      code: expect.any(String),
      moduleCount: expect.any(Number),
      parameterCount: expect.any(Number),
      openConflictCount: expect.any(Number),
      releasedBaselineCount: expect.any(Number),
      baselineLabel: expect.any(String)
    });
  });

  it("summarizes project KPIs", () => {
    const rows = buildParameterAdminProjectsFromState(initialState);
    const summary = summarizeParameterAdminProjects(rows);
    expect(summary.total).toBe(rows.length);
    expect(summary.moduleTotal).toBeGreaterThanOrEqual(0);
    expect(summary.openConflicts).toBeGreaterThanOrEqual(0);
    expect(summary.withoutReleasedBaseline).toBeGreaterThanOrEqual(0);
  });

  it("ignores retired pending reviews for published projects", () => {
    const legacy = {
      id: "c1-init",
      name: "C1 Init Verify",
      code: "C1-INIT",
      status: "initialized",
      initializationStatus: "initialization_pending_review",
      moduleCount: 0,
      parameterCount: 0,
      openConflictCount: 0,
      releasedBaselineCount: 1,
      updatedAt: "2026-08-05T12:00:00.000Z"
    };
    const row = mapProjectAdminSummaryDto(legacy);
    expect(row).toMatchObject({ status: "initialized", statusLabel: "在研", baselineLabel: "已发布" });
  });

  it("preserves maintenance status despite obsolete rejections", () => {
    const legacy = {
      id: "aurora",
      name: "Aurora",
      code: "AUR",
      status: "maintenance",
      initializationStatus: "initialization_rejected",
      moduleCount: 1,
      parameterCount: 2,
      openConflictCount: 0,
      releasedBaselineCount: 1,
      updatedAt: "2026-08-05T12:00:00.000Z"
    };
    const row = mapProjectAdminSummaryDto(legacy);
    expect(row.status).toBe("maintenance");
    expect(row.statusLabel).toBe("维护");
  });
});
