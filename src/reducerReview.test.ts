import { describe, expect, it } from "vitest";
import { reducer, type AppAction } from "@/application/state/appState";
import { initialState } from "@/infrastructure/mock/prototypeState";

const reviewerState = { ...initialState, activeRoleId: "hardware-committer" };

describe("review reducer existing actions", () => {
  it("ADVANCE_REVIEW preserves fastTrack and reviewer note metadata", () => {
    const target = reviewerState.changeRequests.find((request) => request.status === "硬件Committer检视")!;
    const action: AppAction = {
      type: "ADVANCE_REVIEW",
      requestId: target.id,
      fastTrack: true,
      note: "AI 高置信快速推进"
    };

    const next = reducer(reviewerState, action);
    const updated = next.changeRequests.find((request) => request.id === target.id)!;

    expect(updated.status).toBe("软件Committer检视");
    expect(updated.fastTrack).toBe(true);
    expect(updated.reviewerNote).toBe("AI 高置信快速推进");
    expect(new Date(updated.updatedAt).getTime()).toBeGreaterThan(new Date(target.updatedAt).getTime());
    expect(next.notifications[0]).toContain("快速通道");
  });

  it("REJECT_REVIEW preserves fastTrack metadata", () => {
    const target = reviewerState.changeRequests.find((request) => request.status === "硬件Committer检视")!;
    const action: AppAction = {
      type: "REJECT_REVIEW",
      requestId: target.id,
      reason: "缺少高温工况验证",
      fastTrack: true
    };

    const next = reducer(reviewerState, action);
    const updated = next.changeRequests.find((request) => request.id === target.id)!;

    expect(updated.status).toBe("已打回");
    expect(updated.rejectReason).toBe("缺少高温工况验证");
    expect(updated.fastTrack).toBe(true);
    expect(new Date(updated.updatedAt).getTime()).toBeGreaterThan(new Date(target.updatedAt).getTime());
    expect(next.notifications[0]).toContain("快速通道");
  });
});

describe("TRANSFER_REVIEW", () => {
  it("updates the request assignee and keeps status unchanged", () => {
    const existing = reviewerState.changeRequests[0];
    const action: AppAction = {
      type: "TRANSFER_REVIEW",
      requestId: existing.id,
      to: "specialist-wang",
      note: "请协助审查新型号"
    };

    const next = reducer(reviewerState, action);
    const updated = next.changeRequests.find((request) => request.id === existing.id);

    expect(updated?.assignedTo).toBe("specialist-wang");
    expect(updated?.status).toBe(existing.status);
    expect(updated?.reviewerNote).toBe("请协助审查新型号");
    expect(next.notifications[0]).toContain(existing.title);
    expect(next.notifications[0]).toContain("specialist-wang");
  });

  it("keeps state unchanged for an unknown requestId", () => {
    const action: AppAction = {
      type: "TRANSFER_REVIEW",
      requestId: "PRQ-DOES-NOT-EXIST",
      to: "somebody"
    };

    const next = reducer(initialState, action);

    expect(next.changeRequests).toEqual(initialState.changeRequests);
  });
});

describe("UNDO_REVIEW_ACTION", () => {
  it("rolls the request status back to previousStatus", () => {
    const target = reviewerState.changeRequests.find((request) => request.status === "硬件Committer检视")!;
    const afterAdvance = reducer(reviewerState, { type: "ADVANCE_REVIEW", requestId: target.id });
    const advanced = afterAdvance.changeRequests.find((request) => request.id === target.id)!;
    expect(advanced.status).toBe("软件Committer检视");

    const afterUndo = reducer(afterAdvance, {
      type: "UNDO_REVIEW_ACTION",
      requestId: target.id,
      previousStatus: "硬件Committer检视"
    });
    const undone = afterUndo.changeRequests.find((request) => request.id === target.id)!;

    expect(undone.status).toBe("硬件Committer检视");
  });

  it("clears rejectReason when undoing a rejection", () => {
    const target = reviewerState.changeRequests.find((request) => request.status === "硬件Committer检视")!;
    const afterReject = reducer(reviewerState, {
      type: "REJECT_REVIEW",
      requestId: target.id,
      reason: "测试打回"
    });
    const rejected = afterReject.changeRequests.find((request) => request.id === target.id)!;
    expect(rejected.rejectReason).toBe("测试打回");

    const afterUndo = reducer(afterReject, {
      type: "UNDO_REVIEW_ACTION",
      requestId: target.id,
      previousStatus: "硬件Committer检视"
    });
    const undone = afterUndo.changeRequests.find((request) => request.id === target.id)!;

    expect(undone.status).toBe("硬件Committer检视");
    expect(undone.rejectReason).toBeUndefined();
  });

  it("does not throw or mutate requests for an unknown requestId", () => {
    const next = reducer(initialState, {
      type: "UNDO_REVIEW_ACTION",
      requestId: "PRQ-NOPE",
      previousStatus: "硬件Committer检视"
    });

    expect(next.changeRequests).toEqual(initialState.changeRequests);
  });
});

describe("four-stage parameter review workflow", () => {
  it("advances from hardware review through software review to software user merge closure", () => {
    const target = reviewerState.changeRequests.find((request) => request.status === "硬件Committer检视")!;

    const afterHardware = reducer(reviewerState, { type: "ADVANCE_REVIEW", requestId: target.id });
    expect(afterHardware.changeRequests.find((request) => request.id === target.id)?.status).toBe("软件Committer检视");
    expect(afterHardware.changeRequests.find((request) => request.id === target.id)?.assignedTo).toBe(
      target.workflowAssignees?.softwareCommitterId
    );

    const afterSoftwareCommitter = reducer(
      { ...afterHardware, activeRoleId: "software-committer" },
      { type: "ADVANCE_REVIEW", requestId: target.id }
    );
    expect(afterSoftwareCommitter.changeRequests.find((request) => request.id === target.id)?.status).toBe("软件User合入");
    expect(afterSoftwareCommitter.changeRequests.find((request) => request.id === target.id)?.assignedTo).toBe(
      target.workflowAssignees?.softwareUserId
    );

    const afterSoftwareUser = reducer(
      { ...afterSoftwareCommitter, activeRoleId: "software-user" },
      { type: "ADVANCE_REVIEW", requestId: target.id }
    );
    expect(afterSoftwareUser.changeRequests.find((request) => request.id === target.id)?.status).toBe("已合入");
    expect(afterSoftwareUser.parameterSubmissionRounds.find((round) => round.id === target.submissionRoundId)?.status).toBe(
      "已合入"
    );
  });
});

describe("AI review feedback residual", () => {
  it("does not expose aiFeedback on prototype state", () => {
    expect(initialState).not.toHaveProperty("aiFeedback");
  });
});
