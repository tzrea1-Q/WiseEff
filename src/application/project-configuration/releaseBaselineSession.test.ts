import { describe, expect, it, vi } from "vitest";

import type {
  DtsCompareBaselineResult,
  DtsReleaseBaseline,
  DtsReleaseReadiness,
  DtsRestorePreviewResult,
  DtsRollbackBaselineResult,
  DtsStructuredRepository
} from "@/application/ports/DtsStructuredRepository";
import { createReleaseBaselineSession } from "./releaseBaselineSession";

function baseline(overrides: Partial<DtsReleaseBaseline> = {}): DtsReleaseBaseline {
  return {
    id: "bl-1",
    organizationId: "org-1",
    configSetId: "cs-1",
    name: "v1",
    status: "draft",
    createdAt: "2026-08-01T00:00:00.000Z",
    ...overrides
  };
}

function readiness(overrides: Partial<DtsReleaseReadiness> = {}): DtsReleaseReadiness {
  return {
    available: true,
    level: "ready",
    blockers: [],
    warnings: [],
    gateToken: "gate-fresh",
    evaluatedAt: "2026-08-09T00:00:00.000Z",
    configSetId: "cs-1",
    projectId: "proj-1",
    canCreateBaseline: true,
    canRelease: true,
    ...overrides
  };
}

describe("createReleaseBaselineSession", () => {
  it("loadBaselines populates list and releasedTip prefers newest released", async () => {
    const listBaselines = vi.fn(async () => [
      baseline({ id: "old", status: "released", createdAt: "2026-07-01T00:00:00.000Z", name: "old" }),
      baseline({ id: "tip", status: "released", createdAt: "2026-08-01T00:00:00.000Z", name: "tip" }),
      baseline({ id: "draft", status: "draft", name: "draft" })
    ]);
    const session = createReleaseBaselineSession();

    await session.loadBaselines("proj-1", "cs-1", { listBaselines });

    expect(listBaselines).toHaveBeenCalledWith("proj-1", "cs-1");
    expect(session.baselines).toHaveLength(3);
    expect(session.releasedTip?.id).toBe("tip");
    expect(session.baselinesLoading).toBe(false);
  });

  it.each([
    { projectId: "proj-1", configSetId: "cs-2" },
    { projectId: "proj-2", configSetId: "cs-1" }
  ])("clears old configuration details and invalidates requests when switching to $projectId/$configSetId", async ({ projectId, configSetId }) => {
    const session = createReleaseBaselineSession();
    await session.loadBaselines("proj-1", "cs-1", { listBaselines: async () => [baseline()] });
    session.selectBaseline("bl-1");
    const comparison: DtsCompareBaselineResult = { baselineId: "bl-1", against: "working", members: [] };
    const preview: DtsRestorePreviewResult = {
      baselineId: "bl-1", configSetId: "cs-1", members: [], driftedCount: 0, releasedBaselineUnchanged: true
    };
    await session.compare("proj-1", "working", { compareBaseline: async () => comparison });
    await session.previewRestore("proj-1", { previewRestoreBaseline: async () => preview });
    let resolveFiles!: (value: Awaited<ReturnType<DtsStructuredRepository["getBaseline"]>>) => void;
    let resolveComparison!: (value: DtsCompareBaselineResult) => void;
    let resolvePreview!: (value: DtsRestorePreviewResult) => void;
    const filesRequest = session.loadPinnedMembers("proj-1", {
      getBaseline: () => new Promise((resolve) => { resolveFiles = resolve; })
    });
    const comparisonRequest = session.compare("proj-1", "working", {
      compareBaseline: () => new Promise((resolve) => { resolveComparison = resolve; })
    });
    const previewRequest = session.previewRestore("proj-1", {
      previewRestoreBaseline: () => new Promise((resolve) => { resolvePreview = resolve; })
    });
    const nextLoad = session.loadBaselines(projectId, configSetId, { listBaselines: async () => [] });
    expect(session.baselines).toEqual([]);
    expect(session.selectedBaselineId).toBeNull();
    expect(session.pinnedMembers).toEqual([]);
    expect(session.pinnedMembersLoading).toBe(false);
    expect(session.pinnedMembersError).toBe("");
    expect(session.compareResult).toBeNull();
    expect(session.restorePreview).toBeNull();
    resolveFiles({ item: baseline(), members: [{ baselineId: "bl-1", fileId: "old-file", fileVersionId: "old-version", versionNumber: 1 }] });
    resolveComparison(comparison);
    resolvePreview(preview);
    await Promise.all([
      filesRequest, nextLoad,
      expect(comparisonRequest).rejects.toThrow("版本选择已变化"),
      expect(previewRequest).rejects.toThrow("版本选择已变化")
    ]);
    expect(session.pinnedMembers).toEqual([]);
    expect(session.compareResult).toBeNull();
    expect(session.restorePreview).toBeNull();
    expect(session.actionError).toBe("");
  });

  it("preserves selection and snapshot files when reloading the same configuration", async () => {
    const session = createReleaseBaselineSession();
    const listBaselines = async () => [baseline()];
    await session.loadBaselines("proj-1", "cs-1", { listBaselines });
    session.selectBaseline("bl-1");
    await session.loadPinnedMembers("proj-1", { getBaseline: async () => ({ item: baseline(), members: [
      { baselineId: "bl-1", fileId: "f1", fileVersionId: "v1", versionNumber: 1 }
    ] }) });
    await session.loadBaselines("proj-1", "cs-1", { listBaselines });
    expect(session.selectedBaselineId).toBe("bl-1");
    expect(session.pinnedMembers).toEqual([{ fileId: "f1", fileVersionId: "v1", versionNumber: 1 }]);
  });

  it("create refreshes readiness and passes fresh gateToken with acknowledged warnings", async () => {
    const getReleaseReadiness = vi.fn(async () => readiness({ gateToken: "gate-create" }));
    const createBaseline = vi.fn(async () => baseline({ id: "bl-new", name: "release-a" }));
    const session = createReleaseBaselineSession();
    session.acknowledgeWarning("warn-1");

    const created = await session.create(
      "proj-1",
      "cs-1",
      { name: "release-a", localSessionDirty: false },
      { getReleaseReadiness, createBaseline }
    );

    expect(created.id).toBe("bl-new");
    expect(getReleaseReadiness).toHaveBeenCalledWith("proj-1", "cs-1", {
      acknowledgedWarningIds: ["warn-1"]
    });
    expect(createBaseline).toHaveBeenCalledWith("proj-1", "cs-1", {
      name: "release-a",
      gateToken: "gate-create",
      acknowledgedWarningIds: ["warn-1"]
    });
    expect(session.baselines[0]?.id).toBe("bl-new");
    expect(session.actionError).toBe("");
  });

  it("create fail-closes when local session is dirty without calling createBaseline", async () => {
    const getReleaseReadiness = vi.fn(async () => readiness());
    const createBaseline = vi.fn();
    const session = createReleaseBaselineSession();

    await expect(
      session.create(
        "proj-1",
        "cs-1",
        { name: "x", localSessionDirty: true },
        { getReleaseReadiness, createBaseline }
      )
    ).rejects.toThrow(/未保存的本机会话/);
    expect(createBaseline).not.toHaveBeenCalled();
    expect(session.actionError).toMatch(/未保存/);
  });

  it("create fail-closes when readiness blocks create", async () => {
    const getReleaseReadiness = vi.fn(async () =>
      readiness({
        canCreateBaseline: false,
        available: false,
        unavailableReason: "Release readiness could not load open conflicts."
      })
    );
    const createBaseline = vi.fn();
    const session = createReleaseBaselineSession();

    // The raw English backend reason maps to product copy before it reaches the UI.
    await expect(
      session.create(
        "proj-1",
        "cs-1",
        { name: "x", localSessionDirty: false },
        { getReleaseReadiness, createBaseline }
      )
    ).rejects.toThrow(/冲突清单加载失败/);
    expect(createBaseline).not.toHaveBeenCalled();
  });

  it("release uses fresh gateToken, maps prior tip to historical, and requires warning ack", async () => {
    const session = createReleaseBaselineSession();
    await session.loadBaselines("proj-1", "cs-1", {
      listBaselines: vi.fn(async () => [
        baseline({ id: "draft-1", status: "draft" }),
        baseline({ id: "tip-old", status: "released", name: "old-tip" })
      ])
    });
    session.selectBaseline("draft-1");

    const getReleaseReadiness = vi.fn(async () =>
      readiness({
        warnings: [
          {
            id: "w1",
            severity: "warning",
            code: "policy",
            message: "needs ack",
            acknowledgementRequired: true,
            remediation: { kind: "acknowledge-warning", label: "Ack" }
          }
        ]
      })
    );
    const releaseBaseline = vi.fn();

    await expect(
      session.release(
        "proj-1",
        "cs-1",
        { localSessionDirty: false },
        { getReleaseReadiness, releaseBaseline }
      )
    ).rejects.toThrow(/确认策略允许的警告/);
    expect(releaseBaseline).not.toHaveBeenCalled();

    session.acknowledgeWarning("w1");
    const releasedItem = baseline({ id: "draft-1", status: "released", name: "draft-1" });
    releaseBaseline.mockResolvedValue({
      item: releasedItem,
      gate: {
        ok: true,
        mode: "off",
        requiresConfirmation: false,
        diagnostics: []
      }
    });

    const result = await session.release(
      "proj-1",
      "cs-1",
      { localSessionDirty: false },
      { getReleaseReadiness, releaseBaseline }
    );

    expect(releaseBaseline).toHaveBeenCalledWith("proj-1", "draft-1", {
      gateToken: "gate-fresh",
      acknowledgedWarningIds: ["w1"]
    });
    expect(result.item.status).toBe("released");
    expect(session.baselines.find((item) => item.id === "tip-old")?.status).toBe("historical");
    expect(session.releasedTip?.id).toBe("draft-1");
  });

  it("keeps canonical restore previews read-only without calling the rollback port", async () => {
    const session = createReleaseBaselineSession();
    session.selectBaseline("bl-1");
    await session.previewRestore("proj-1", { previewRestoreBaseline: vi.fn(async () => ({
      baselineId: "bl-1", configSetId: "cs-1", releasedBaselineUnchanged: true as const, driftedCount: 1,
      members: [{ fileId: "f1", canonicalOwned: true, fromVersionId: "v2", toVersionId: "v1",
        toVersionNumber: 1, action: "rollback-pointer" as const }]
    })) });
    const rollbackBaseline = vi.fn(async () => ({ baselineId: "bl-1", restored: 1 }));
    await expect(session.restore("proj-1", "cs-1", { rollbackBaseline, listBaselines: vi.fn(async () => []) }))
      .rejects.toThrow("已准备并批准的规范源事务");
    expect(rollbackBaseline).not.toHaveBeenCalled();
    expect(session.restorePreview?.driftedCount).toBe(1);
    expect(session.actionError).toContain("已准备并批准的规范源事务");
  });

  it("does not replace a newer canonical ownership preview with an older legacy response", async () => {
    const session = createReleaseBaselineSession();
    session.selectBaseline("bl-1");
    const preview: DtsRestorePreviewResult = {
      baselineId: "bl-1", configSetId: "cs-1", releasedBaselineUnchanged: true, driftedCount: 1,
      members: [{ fileId: "f1", canonicalOwned: false, fromVersionId: "v2", toVersionId: "v1",
        toVersionNumber: 1, action: "rollback-pointer" }]
    };
    let resolveOlder!: (value: DtsRestorePreviewResult) => void;
    const older = session.previewRestore("proj-1", {
      previewRestoreBaseline: () => new Promise((resolve) => { resolveOlder = resolve; })
    });
    await session.previewRestore("proj-1", { previewRestoreBaseline: async () => ({
      ...preview, members: [{ ...preview.members[0], canonicalOwned: true }]
    }) });
    resolveOlder(preview);
    await older.catch(() => undefined);
    expect(session.restorePreview?.members[0].canonicalOwned).toBe(true);
  });

  it("compare and restore preview/restore go through narrow repository picks", async () => {
    const session = createReleaseBaselineSession();
    await session.loadBaselines("proj-1", "cs-1", {
      listBaselines: vi.fn(async () => [
        baseline({ id: "bl-1", status: "draft" }),
        baseline({ id: "tip", status: "released", createdAt: "2026-08-02T00:00:00.000Z" })
      ])
    });
    session.selectBaseline("bl-1");

    const comparePayload: DtsCompareBaselineResult = {
      baselineId: "bl-1",
      against: "working",
      members: [{ fileId: "f1", status: "unchanged" }]
    };
    const compareBaseline = vi.fn(async () => comparePayload);
    await session.compare("proj-1", "working", { compareBaseline });
    expect(session.compareResult?.baselineId).toBe("bl-1");
    expect(session.compareAgainst).toBe("working");

    const preview: DtsRestorePreviewResult = {
      baselineId: "bl-1",
      configSetId: "cs-1",
      releasedBaselineUnchanged: true,
      members: [],
      driftedCount: 0
    };
    const previewRestoreBaseline = vi.fn(async () => preview);
    await session.previewRestore("proj-1", { previewRestoreBaseline });
    expect(session.restorePreview?.baselineId).toBe("bl-1");

    const rollback: DtsRollbackBaselineResult = { baselineId: "bl-1", restored: 2 };
    const rollbackBaseline = vi.fn(async () => rollback);
    const { tipUnchanged } = await session.restore("proj-1", "cs-1", {
      rollbackBaseline,
      listBaselines: vi.fn(async () => [
        baseline({ id: "bl-1", status: "draft" }),
        baseline({ id: "tip", status: "released", createdAt: "2026-08-02T00:00:00.000Z" })
      ])
    });
    expect(rollbackBaseline).toHaveBeenCalledWith("proj-1", "bl-1");
    expect(tipUnchanged).toBe(true);
    expect(session.restorePreview).toBeNull();
  });

  it("joins repeated loads and resume checks but discards the previous composition after an apply", async () => {
    const session = createReleaseBaselineSession();
    let finish!: (item: DtsReleaseReadiness) => void;
    const pending = new Promise<DtsReleaseReadiness>(resolve => { finish = resolve; });
    const getReleaseReadiness = vi.fn<DtsStructuredRepository["getReleaseReadiness"]>()
      .mockReturnValueOnce(pending).mockResolvedValueOnce(readiness({ gateToken: "new" }));
    const repo = { getReleaseReadiness };
    const opts = { canAdmin: true, refreshKey: 0, progressId: "first" };
    session.acknowledgeWarning("old-warning");
    const checks = [
      session.refreshReadiness("proj-1", "cs-1", opts, repo),
      session.refreshReadiness("proj-1", "cs-1", { ...opts, progressId: "second" }, repo),
      session.refreshReadiness("proj-1", "cs-1", { canAdmin: true, background: true, cachedOnly: true }, repo)
    ];
    await Promise.resolve();
    expect(getReleaseReadiness).toHaveBeenCalledTimes(1);
    expect(session.readinessProgressId).toBe("first");
    session.invalidateComposition();
    expect(session.readinessProgressId).toBeNull();
    await session.refreshReadiness("proj-1", "cs-1", { ...opts, refreshKey: 1, progressId: "new" }, repo);
    expect(getReleaseReadiness).toHaveBeenLastCalledWith("proj-1", "cs-1", { acknowledgedWarningIds: [], progressId: "new" });
    finish(readiness({ gateToken: "stale" }));
    await Promise.all(checks);
    expect(session.readiness?.gateToken).toBe("new");
    expect(session.readinessProgressId).toBeNull();
    expect(session.readinessError).toBe("");
  });

  it("refreshReadiness skips when not admin; acknowledge toggles ids for next refresh", async () => {
    const getReleaseReadiness = vi.fn(async () => readiness());
    const session = createReleaseBaselineSession();

    await session.refreshReadiness("proj-1", "cs-1", { canAdmin: false }, { getReleaseReadiness });
    expect(getReleaseReadiness).not.toHaveBeenCalled();
    expect(session.readiness).toBeNull();

    session.acknowledgeWarning("w1");
    expect(session.acknowledgedWarningIds.has("w1")).toBe(true);
    session.acknowledgeWarning("w1");
    expect(session.acknowledgedWarningIds.has("w1")).toBe(false);

    session.acknowledgeWarning("w1");
    await session.refreshReadiness("proj-1", "cs-1", { canAdmin: true }, { getReleaseReadiness });
    expect(getReleaseReadiness).toHaveBeenCalledWith("proj-1", "cs-1", {
      acknowledgedWarningIds: ["w1"]
    });
  });

  it("requires a new confirmation if the selected snapshot changes during its release check", async () => {
    const session = createReleaseBaselineSession();
    session.selectBaseline("first");
    let finish!: (value: DtsReleaseReadiness) => void;
    const check = new Promise<DtsReleaseReadiness>(resolve => { finish = resolve; });
    const releaseBaseline = vi.fn<DtsStructuredRepository["releaseBaseline"]>();
    const saving = session.release("proj-1", "cs-1", { localSessionDirty: false }, { getReleaseReadiness: () => check, releaseBaseline });
    session.selectBaseline("second");
    finish(readiness());
    await expect(saving).rejects.toThrow("版本选择已变化");
    expect(releaseBaseline).not.toHaveBeenCalled();
  });

  it("clears the previous result on scope changes, access loss and a failed background check", async () => {
    const session = createReleaseBaselineSession();
    const repo = { getReleaseReadiness: vi.fn<DtsStructuredRepository["getReleaseReadiness"]>().mockResolvedValue(readiness()) };
    const background = { canAdmin: true, background: true };
    await session.refreshReadiness("proj-1", "cs-1", { canAdmin: true }, repo);
    session.acknowledgeWarning("toolchain-warning:board.dts:shared");
    let finish!: (value: DtsReleaseReadiness) => void;
    const delayed = new Promise<DtsReleaseReadiness>(resolve => { finish = resolve; });
    repo.getReleaseReadiness.mockReturnValueOnce(delayed);
    const switched = session.refreshReadiness("proj-2", "cs-2", background, repo);
    expect(session.readiness).toBeNull();
    expect(session.readinessLoading).toBe(true);
    expect(session.acknowledgedWarningIds.size).toBe(0);
    session.acknowledgeWarning("warn-in-second-config");
    await session.refreshReadiness("proj-2", "cs-2", { canAdmin: false }, repo);
    expect(session.acknowledgedWarningIds.size).toBe(0);
    finish(readiness({ projectId: "proj-2", configSetId: "cs-2" }));
    await switched;
    expect(session.readiness).toBeNull();
    expect(session.readinessLoading).toBe(false);
    await session.refreshReadiness("proj-1", "cs-1", { canAdmin: true }, repo);
    repo.getReleaseReadiness.mockRejectedValueOnce(new Error("offline"));
    await session.refreshReadiness("proj-1", "cs-1", background, repo);
    expect(session.readiness).toBeNull();
    expect(session.readinessError).toBeTruthy();
  });

  it("writes actionError when the create repository call itself rejects", async () => {
    const getReleaseReadiness = vi.fn(async () => readiness());
    const createBaseline = vi.fn().mockRejectedValue(new Error("network unreachable"));
    const session = createReleaseBaselineSession();

    await expect(
      session.create(
        "proj-1",
        "cs-1",
        { name: "x", localSessionDirty: false },
        { getReleaseReadiness, createBaseline }
      )
    ).rejects.toThrow("network unreachable");
    // Raw backend text never renders: unknown English messages fall back to
    // the scenario copy via the presentError layer.
    expect(session.actionError).toBe("保存版本快照失败，请重试。");
  });

  it("maps stale gate-token conflicts to a readiness-changed actionError", async () => {
    const { WiseEffApiError } = await import("@/infrastructure/http/apiClient");
    const getReleaseReadiness = vi.fn(async () => readiness());
    const releaseBaseline = vi.fn().mockRejectedValue(
      new WiseEffApiError("CONFLICT", "Release readiness gate token is stale.", {
        code: "readiness-gate-stale"
      }, "req-1")
    );
    const session = createReleaseBaselineSession();
    await session.loadBaselines("proj-1", "cs-1", {
      listBaselines: vi.fn(async () => [baseline({ id: "bl-1", status: "draft" })])
    });
    session.selectBaseline("bl-1");

    await expect(
      session.release("proj-1", "cs-1", { localSessionDirty: false }, { getReleaseReadiness, releaseBaseline })
    ).rejects.toThrow();
    expect(session.actionError).toBe("检查结果已变化，请重新查看版本检查问题后再操作。");
  });

  it("writes actionError when compare, restore preview, or restore reject", async () => {
    const session = createReleaseBaselineSession();
    session.selectBaseline("bl-1");

    await expect(
      session.compare("proj-1", "working", {
        compareBaseline: vi.fn().mockRejectedValue(new Error("compare 500"))
      })
    ).rejects.toThrow("compare 500");
    expect(session.actionError).toBe("对比版本失败，请重试。");

    await expect(
      session.previewRestore("proj-1", {
        previewRestoreBaseline: vi.fn().mockRejectedValue(new Error("preview 500"))
      })
    ).rejects.toThrow("preview 500");
    expect(session.actionError).toBe("加载恢复预览失败，请重试。");

    await session.previewRestore("proj-1", { previewRestoreBaseline: vi.fn(async () => ({
      baselineId: "bl-1", configSetId: "cs-1", releasedBaselineUnchanged: true as const,
      members: [], driftedCount: 0
    })) });
    await expect(
      session.restore("proj-1", "cs-1", {
        rollbackBaseline: vi.fn().mockRejectedValue(new Error("rollback 409")),
        listBaselines: vi.fn(async () => [])
      })
    ).rejects.toThrow("rollback 409");
    expect(session.actionError).toBe("恢复版本失败，请重试。");
  });

  it("loadPinnedMembers maps getBaseline members for selected baseline", async () => {
    const session = createReleaseBaselineSession();
    session.selectBaseline("bl-1");
    const getBaseline = vi.fn(async () => ({
      item: baseline(),
      members: [{ baselineId: "bl-1", fileId: "f1", fileVersionId: "v1", versionNumber: 3 }]
    })) as DtsStructuredRepository["getBaseline"];

    await session.loadPinnedMembers("proj-1", { getBaseline });
    expect(session.pinnedMembers).toEqual([{ fileId: "f1", fileVersionId: "v1", versionNumber: 3 }]);
  });

  it("ignores stale snapshot files when a newer selection loads first", async () => {
    const session = createReleaseBaselineSession();
    let resolveOld!: (value: Awaited<ReturnType<DtsStructuredRepository["getBaseline"]>>) => void;
    const getBaseline = vi.fn<DtsStructuredRepository["getBaseline"]>()
      .mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }))
      .mockResolvedValueOnce({ item: baseline({ id: "bl-2" }), members: [
        { baselineId: "bl-2", fileId: "new-file", fileVersionId: "new-version", versionNumber: 2 }
      ] });
    session.selectBaseline("bl-1");
    const oldRequest = session.loadPinnedMembers("proj-1", { getBaseline });
    expect(session.pinnedMembersLoading).toBe(true);
    session.selectBaseline("bl-2");
    expect(session.pinnedMembers).toEqual([]);
    await session.loadPinnedMembers("proj-1", { getBaseline });
    resolveOld({ item: baseline(), members: [
      { baselineId: "bl-1", fileId: "old-file", fileVersionId: "old-version", versionNumber: 1 }
    ] });
    await oldRequest;
    expect(session.pinnedMembers).toEqual([{ fileId: "new-file", fileVersionId: "new-version", versionNumber: 2 }]);
    expect(session.pinnedMembersLoading).toBe(false);
    expect(session.pinnedMembersError).toBe("");
  });

  it("clears snapshot file loading and ignores a failed request after selection is cleared", async () => {
    const session = createReleaseBaselineSession();
    let rejectOld!: (reason: Error) => void;
    const getBaseline = vi.fn<DtsStructuredRepository["getBaseline"]>(() => new Promise((_resolve, reject) => { rejectOld = reject; }));
    session.selectBaseline("bl-1");
    const request = session.loadPinnedMembers("proj-1", { getBaseline });
    session.selectBaseline(null);
    expect(session.pinnedMembersLoading).toBe(false);
    rejectOld(new Error("old request failed"));
    await request;
    expect(session.pinnedMembers).toEqual([]);
    expect(session.pinnedMembersError).toBe("");
  });

  it("exposes snapshot file failure and clears the error when retry succeeds", async () => {
    const session = createReleaseBaselineSession();
    session.selectBaseline("bl-1");
    const getBaseline = vi.fn<DtsStructuredRepository["getBaseline"]>()
      .mockRejectedValueOnce(new Error("network failure"))
      .mockResolvedValueOnce({ item: baseline(), members: [] });
    await session.loadPinnedMembers("proj-1", { getBaseline });
    expect(session.pinnedMembersLoading).toBe(false);
    expect(session.pinnedMembersError).toBe("快照文件读取失败，请重试。");
    await session.loadPinnedMembers("proj-1", { getBaseline });
    expect(session.pinnedMembersError).toBe("");
  });
});
