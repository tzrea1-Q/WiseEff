import { afterEach, describe, expect, it, vi } from "vitest";

import { createDatabase } from "../../../shared/database/client";
import { startProjectRevisionAdoptionLoop } from "./projectRevisionAdoption";

function managerDatabase(projects: string[], adopt: (project: string) => number) {
  return createDatabase({
    query: async <Row>(sql: string, values: unknown[] = []) => {
      let rows: unknown[] = [];
      if (sql.includes("from public.projects")) {
        const project = projects.find(id => values[0] === null || id > String(values[0]));
        if (project) rows = [{ organizationId: `org-${project}`, projectId: project }];
      } else if (sql.includes("adopt_project_dts_definition_revisions")) {
        const [organization, project, limit] = values;
        expect(organization).toBe(`org-${project}`);
        expect(limit).toBe(100);
        rows = [{ adopted: adopt(String(project)) }];
      }
      return { rows: rows as Row[], rowCount: rows.length };
    },
  });
}

describe("publication manager project definition adoption", () => {
  afterEach(() => vi.useRealTimers());

  it("catches up at startup in bounded passes, then checks for new heads after idle", async () => {
    vi.useFakeTimers();
    const adopt = vi.fn<(project: string) => number>().mockReturnValueOnce(100).mockReturnValue(0);
    const log = vi.fn();
    const stop = startProjectRevisionAdoptionLoop(managerDatabase(["a", "b"], adopt), log);
    try {
      await vi.advanceTimersByTimeAsync(2_000);
      expect(adopt.mock.calls.flat()).toEqual(["a", "b", "a", "b"]);
      expect(log).toHaveBeenCalledWith({ event: "project-definition-revisions-adopted", organizationId: "org-a", projectId: "a", adopted: 100 });
      adopt.mockReturnValueOnce(3);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(log).toHaveBeenCalledWith(expect.objectContaining({ projectId: "a", adopted: 3 }));
    } finally {
      stop();
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it("continues to other projects on a failure and retries the failed project on the next sweep", async () => {
    vi.useFakeTimers();
    const adopt = vi.fn<(project: string) => number>().mockImplementationOnce(() => {
      throw Object.assign(new Error("busy"), { code: "55P03" });
    }).mockReturnValue(1);
    const log = vi.fn();
    const stop = startProjectRevisionAdoptionLoop(managerDatabase(["a", "b"], adopt), log);
    try {
      await vi.advanceTimersByTimeAsync(1_000);
      expect(adopt.mock.calls.flat()).toEqual(["a", "b"]);
      expect(log).toHaveBeenCalledWith(expect.objectContaining({ event: "project-definition-adoption-error", projectId: "a", code: "55P03" }));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(adopt.mock.calls.flat()).toEqual(["a", "b", "a", "b"]);
    } finally {
      stop();
    }
  });
});
