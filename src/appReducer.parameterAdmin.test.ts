import { describe, expect, it } from "vitest";
import { appReducer } from "@/application/state/appState";
import { initialState } from "@/infrastructure/mock/prototypeState";

const adminState = { ...initialState, activeRoleId: "admin" };

describe("project parameter initialization reducer actions", () => {
  it("creates a usable project immediately without a review or change request", () => {
    const next = appReducer(adminState, {
      type: "CREATE_PROJECT_FROM_SELECTION",
      draft: {
        projectName: "Zephyr",
        projectCode: "ZEP",
        ownerUserId: "u-xu-yun",
        sourceProjectIds: ["aurora", "nebula"],
        primarySourceProjectId: "aurora",
        supplementSourceProjectIds: ["nebula"],
        selectedModules: ["Battery Safety"],
        selectedRisks: ["Medium"],
        selectedParameterIds: ["battery-temp-target"],
        notes: "Initialize from Aurora"
      }
    });

    expect(next.configDraft.projects).toContainEqual({ id: "zep", name: "Zephyr", code: "ZEP" });
    expect(next.projectLifecycleStatuses.zep).toBe("initialized");
    expect(next.changeRequests).toEqual(adminState.changeRequests);
    expect(next.notifications[0]).toBe("Zephyr 已创建。");
    expect(next).not.toHaveProperty("parameterInitializationReviews");
    const parameter = next.parameters.find((item) => item.projectId === "zep")!;
    const round = appReducer(next, { type: "ADD_CHANGE_REQUEST", parameterId: parameter.id,
      targetValue: "36", reason: "Verify edit access after creation" });
    expect(round.parameterSubmissionRounds[0]).toMatchObject({ projectId: "zep", projectName: "Zephyr" });
  });

  it("keeps explicitly selected initialization snapshots when later filters hide them", () => {
    const next = appReducer(adminState, {
      type: "CREATE_PROJECT_FROM_SELECTION",
      draft: {
        projectName: "Zephyr",
        projectCode: "ZEP",
        ownerUserId: "u-xu-yun",
        sourceProjectIds: ["aurora"],
        primarySourceProjectId: "aurora",
        supplementSourceProjectIds: [],
        selectedModules: ["Charging Policy"],
        selectedRisks: ["High"],
        selectedParameterIds: ["battery-temp-target"],
        notes: "Selected from Battery Safety before narrowing filters"
      }
    });

    expect(next.parameters.filter((item) => item.projectId === "zep")).toEqual([
      expect.objectContaining({ module: "Battery Safety", risk: "Medium", currentValue: "待项目确认" })
    ]);
    expect(next.configDraft.parameterLibrary.find((item) => item.id === "battery-temp-target")?.values.zep)
      .toMatchObject({ currentValue: "待项目确认" });
  });

  it("requires admin access, a real project id, and unique active initialization ids to submit", () => {
    const guestState = { ...adminState, activeRoleId: "guest" };
    const action = {
      type: "CREATE_PROJECT_FROM_SELECTION" as const,
      draft: {
        projectName: "Zephyr",
        projectCode: "ZEP",
        ownerUserId: "u-xu-yun",
        sourceProjectIds: ["aurora"],
        primarySourceProjectId: "aurora",
        supplementSourceProjectIds: [],
        selectedModules: ["Battery Safety"],
        selectedRisks: ["Medium" as const],
        selectedParameterIds: ["battery-temp-target"],
        notes: ""
      }
    };

    expect(appReducer(guestState, action)).toBe(guestState);
    expect(
      appReducer(adminState, {
        ...action,
        draft: { ...action.draft, projectCode: "!!!" }
      })
    ).toBe(adminState);
    expect(
      appReducer(adminState, {
        ...action,
        draft: { ...action.draft, projectCode: "aurora" }
      })
    ).toBe(adminState);

    const submitted = appReducer(adminState, action);
    expect(
      appReducer(submitted, {
        ...action,
        draft: { ...action.draft, projectCode: "ZEP" }
      })
    ).toBe(submitted);
  });

  it("rejects duplicate initialization project codes", () => {
    const existingProjectCode = adminState.configDraft.projects[0].code;
    const next = appReducer(adminState, {
      type: "CREATE_PROJECT_FROM_SELECTION",
      draft: {
        projectName: "Aurora Clone",
        projectCode: existingProjectCode,
        ownerUserId: "u-xu-yun",
        sourceProjectIds: ["aurora"],
        primarySourceProjectId: "aurora",
        supplementSourceProjectIds: [],
        selectedModules: ["Battery Safety"],
        selectedRisks: ["Medium"],
        selectedParameterIds: ["battery-temp-target"],
        notes: ""
      }
    });

    expect(next).toBe(adminState);
  });

  it("creates an empty project immediately and preserves existing lifecycle states", () => {
    const before = { ...adminState, projectLifecycleStatuses: { ...adminState.projectLifecycleStatuses, aurora: "maintenance" as const } };
    const after = appReducer(before, { type: "CREATE_PROJECT_FROM_SELECTION", draft: {
      projectName: "Empty", projectCode: "EMP", ownerUserId: before.currentUserId, sourceProjectIds: [],
      primarySourceProjectId: "", supplementSourceProjectIds: [], selectedModules: [], selectedRisks: [],
      selectedParameterIds: [], notes: ""
    } });
    expect(after.projectLifecycleStatuses).toMatchObject({ emp: "initialized", aurora: "maintenance" });
    expect(after.parameters.some((parameter) => parameter.projectId === "emp")).toBe(false);
    expect(after.configDraft.projects).toContainEqual({ id: "emp", name: "Empty", code: "EMP" });
  });

  it("rejects mixed-project submission rounds and stashed rounds", () => {
    const auroraParameter = adminState.parameters.find((item) => item.projectId === "aurora")!;
    const nebulaParameter = adminState.parameters.find((item) => item.projectId === "nebula")!;

    const mixedSubmission = appReducer(adminState, {
      type: "ADD_PARAMETER_SUBMISSION_ROUND",
      items: [
        { parameterId: auroraParameter.id, targetValue: "3650", reason: "Aurora" },
        { parameterId: nebulaParameter.id, targetValue: "3550", reason: "Nebula" }
      ]
    });
    expect(mixedSubmission).toBe(adminState);

    const mixedStash = appReducer(adminState, {
      type: "STASH_PARAMETER_SUBMISSION_ROUND",
      items: [
        { parameterId: auroraParameter.id, targetValue: "3650", reason: "Aurora" },
        { parameterId: nebulaParameter.id, targetValue: "3550", reason: "Nebula" }
      ]
    });
    expect(mixedStash).toBe(adminState);
  });
});

describe("parameter submit project lookup", () => {
  it("names a change-request round from configDraft projects, not the mock catalog", () => {
    const parameter = initialState.parameters[0];
    const next = appReducer(
      {
        ...adminState,
        configDraft: {
          ...adminState.configDraft,
          projects: [{ id: parameter.projectId, name: "Hydrated API Project", code: "API" }]
        }
      },
      {
        type: "ADD_CHANGE_REQUEST",
        parameterId: parameter.id,
        targetValue: "3200",
        reason: "Validate configDraft project lookup"
      }
    );

    expect(next.parameterSubmissionRounds[0].projectName).toBe("Hydrated API Project");
  });
});
