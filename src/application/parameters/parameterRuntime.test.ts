import { describe, expect, it, vi } from "vitest";

import type { ParameterRepository } from "@/application/ports/ParameterRepository";
import { initialState } from "@/infrastructure/mock/prototypeState";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import { createParameterRuntimeActions as createRuntimeActions, parameterRuntimeFailureNotification, formatParameterRuntimeError } from "./parameterRuntime";
import { appReducer } from "@/application/state/appState";
import { createApiInitialState } from "@/application/state/apiInitialState";

const apiProjects = [{ id: "api-project", name: "API Project", code: "API" }];
const apiParameter = {
  id: "pbind_api_project", projectId: "api-project", name: "limit", description: "Current limit",
  explanation: "", configFormat: "DTS", module: "Power", moduleId: "module-power", sourceNodePath: undefined,
  currentValue: "36.5", recommendedValue: "", range: "", unit: "", risk: "Low" as const,
  valueKind: "scalar" as const, updatedAt: "", updatedAtTs: "", history: []
};
const apiBinding = {
  id: apiParameter.id, propertyKey: apiParameter.name, rawValue: apiParameter.currentValue,
  description: apiParameter.description, driverModule: apiParameter.module, moduleId: apiParameter.moduleId
};

function createParameterRuntimeActions(options: Parameters<typeof createRuntimeActions>[0]) {
  return createRuntimeActions({
    canonicalRepository: { listProtectedProjectBindings: vi.fn().mockResolvedValue({ items: [apiBinding] }) },
    ...options
  });
}
const apiChangeRequest = { ...initialState.changeRequests[0], id: "api-change-1", parameterId: apiParameter.id, projectId: "api-project" };
const apiRound = { ...initialState.parameterSubmissionRounds[0], id: "api-round-1", projectId: "api-project" };
const apiDraft = {
  id: "draft-1",
  projectId: "api-project",
  parameterId: apiParameter.id,
  targetValue: "42",
  reason: "Tune value",
  updatedAt: "2026-05-25T08:00:00.000Z"
};
const apiPreviewBatch = {
  id: "batch-1",
  projectId: "api-project",
  sourceName: "import.csv",
  status: "previewed" as const,
  createdAt: "2026-05-25T08:00:00.000Z",
  summary: { added: 1, updated: 0, unchanged: 0, conflict: 0, highRisk: 0 },
  items: []
};

function createRepository(overrides: Partial<ParameterRepository> = {}): ParameterRepository {
  return {
    listProjects: vi.fn().mockResolvedValue(apiProjects),
    listParameterModules: vi.fn().mockResolvedValue([]),
    listParameters: vi.fn().mockResolvedValue([apiParameter]),
    getParameter: vi.fn().mockResolvedValue(apiParameter),
    listParameterHistory: vi.fn().mockResolvedValue([]),
    listDrafts: vi.fn().mockResolvedValue([apiDraft]),
    saveDraft: vi.fn().mockResolvedValue(apiDraft),
    deleteDraft: vi.fn().mockResolvedValue(undefined),
    listChangeRequests: vi.fn().mockResolvedValue([apiChangeRequest]),
    listSubmissionRounds: vi.fn().mockResolvedValue([apiRound]),
    listWorkflowAssignees: vi.fn().mockResolvedValue({ hardwareCommitters: [], softwareCommitters: [], softwareUsers: [] }),
    submitParameterChanges: vi.fn().mockResolvedValue(apiRound),
    withdrawSubmissionRound: vi.fn().mockResolvedValue({ ...apiRound, status: "已撤回" }),
    reviewChange: vi.fn().mockResolvedValue(apiChangeRequest),
    createImportPreview: vi.fn().mockResolvedValue(apiPreviewBatch),
    applyImportBatch: vi.fn().mockResolvedValue({
      id: "batch-1",
      projectId: "api-project",
      sourceName: "import.csv",
      status: "applied",
      createdAt: "2026-05-25T08:00:00.000Z",
      appliedAt: "2026-05-25T08:01:00.000Z",
      summary: { added: 1, updated: 0, unchanged: 0, conflict: 0, highRisk: 0 },
      items: []
    }),
    parseDtsImport: vi.fn().mockResolvedValue({ format: "dts-full", rows: [] }),
    ...overrides
  };
}

describe("createParameterRuntimeActions", () => {
  it("updates only platform names for already visible projects after a switch, keeping drafts on refresh failures", async () => {
    const before = { ...initialState, parameterDrafts: [apiDraft],
      configDraft: { ...initialState.configDraft, projects: apiProjects } };
    let state: typeof initialState = before;
    const listProjects = vi.fn().mockResolvedValueOnce([
      { ...apiProjects[0], name: "renamed", platformNames: ["nanchang"] },
      { id: "outside", name: "outside", code: "X", platformNames: ["other"] }
    ]).mockRejectedValueOnce(new Error("offline"));
    const actions = createParameterRuntimeActions({ runtimeMode: "api", repository: createRepository({ listProjects }),
      dispatch: action => { state = appReducer(state, action); } });
    await actions.refreshProjectPlatforms();
    expect(state.configDraft.projects).toEqual([{ ...apiProjects[0], platformNames: ["nanchang"] }]);
    expect(state.parameterDrafts).toBe(before.parameterDrafts);
    expect(state.activeProjectId).toBe(before.activeProjectId);
    await actions.refreshProjectPlatforms();
    expect(state.configDraft.projects).toEqual([{ ...apiProjects[0], platformNames: ["nanchang"] }]);
    expect(state.parameterDrafts).toBe(before.parameterDrafts);
  });

  it("does not publish stale platform metadata after a newer project list refresh", async () => {
    let resolve!: (projects: typeof apiProjects) => void;
    const pending = new Promise<typeof apiProjects>(done => { resolve = done; });
    const dispatch = vi.fn();
    const actions = createParameterRuntimeActions({ runtimeMode: "api", dispatch,
      repository: createRepository({ listProjects: vi.fn().mockReturnValueOnce(pending).mockResolvedValueOnce([]) }) });
    const old = actions.refreshProjectPlatforms();
    await actions.refresh();
    resolve(apiProjects);
    await expect(old).resolves.toBeUndefined();
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({ type: "HYDRATE_PARAMETER_PROJECTS", projects: [] });
  });

  it("retains newer platform names when an older full list finishes later, without extending project visibility", async () => {
    let resolve!: (projects: typeof apiProjects) => void;
    const pending = new Promise<typeof apiProjects>(done => { resolve = done; });
    const updated = { ...apiProjects[0], platformNames: ["nanchang"] };
    const dispatch = vi.fn();
    const actions = createParameterRuntimeActions({ runtimeMode: "api", dispatch,
      repository: createRepository({ listProjects: vi.fn().mockReturnValueOnce(pending).mockResolvedValueOnce([
        updated, { ...updated, id: "outside" }
      ]) }) });
    const full = actions.refresh();
    await actions.refreshProjectPlatforms();
    resolve(apiProjects);
    await expect(full).resolves.toEqual({ projects: [updated] });
    expect(dispatch).toHaveBeenLastCalledWith({ type: "HYDRATE_PARAMETER_PROJECTS", projects: [updated] });
  });

  it.each([{ projects: apiProjects }, { projects: [] }])("drops an archived active project after refresh: $projects", async ({ projects }) => {
    let state = { ...initialState, activeProjectId: "archived-project" };
    const actions = createParameterRuntimeActions({ runtimeMode: "api",
      repository: createRepository({ listProjects: vi.fn().mockResolvedValue(projects) }),
      dispatch: (action) => { state = appReducer(state, action); }
    });
    await actions.refresh();
    expect(state.configDraft.projects).toEqual(projects);
    expect(state.activeProjectId).toBe(projects[0]?.id ?? "");
  });

  it.each([false, true])("lets only the latest refresh publish when an older request fails=%s", async (fails) => {
    let complete!: (projects: typeof apiProjects) => void;
    let reject!: (error: Error) => void;
    const old = new Promise<typeof apiProjects>((resolve, fail) => { complete = resolve; reject = fail; });
    const newer = apiProjects.map((project) => ({ ...project, name: "newer project" }));
    const dispatch = vi.fn();
    const actions = createParameterRuntimeActions({ runtimeMode: "api", dispatch,
      repository: createRepository({ listProjects: vi.fn().mockReturnValueOnce(old).mockResolvedValue(newer) }) });
    const first = actions.refresh();
    await actions.refresh();
    if (fails) reject(new Error("older request failed"));
    else complete(apiProjects);
    await expect(first).resolves.toBeUndefined();
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({ type: "HYDRATE_PARAMETER_PROJECTS", projects: newer });
  });

  it.each(["mock", "api"] as const)("withdraws the detail action port in %s mode without calling the shared API read adapter", (runtimeMode) => {
    const dispatch = vi.fn();
    const repository = createRepository();
    const actions = createParameterRuntimeActions({ runtimeMode, repository, dispatch });

    expect(actions).not.toHaveProperty("getParameter");
    expect(repository.getParameter).not.toHaveBeenCalled();
    expect(repository.listParameterHistory).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("hydrates a canonical-only project's Bindings without the failing historical semantic list", async () => {
    let state = createApiInitialState();
    const repository = createRepository({
      listParameters: vi.fn().mockRejectedValue(new Error("historical reader unavailable"))
    });
    const canonicalRepository = {
      listProtectedProjectBindings: vi.fn().mockResolvedValue({ items: [{
        id: "pbind_canonical_only", propertyKey: "limit", rawValue: "36.5",
        driverModule: "Power", moduleId: "module-power", description: "Current limit"
      }] })
    };
    const actions = createParameterRuntimeActions({ runtimeMode: "api", repository, canonicalRepository,
      dispatch: (action) => { state = appReducer(state, action); } });

    await actions.refresh();
    await actions.ensureProjectParameters([apiProjects[0].id]);

    expect(state).toMatchObject({
      parameters: [{ id: "pbind_canonical_only", projectId: "api-project", name: "limit", currentValue: "36.5" }],
      parameterDrafts: [apiDraft],
      projectParameterStatuses: { "api-project": "ready" }
    });
    expect(repository.listParameters).not.toHaveBeenCalled();
  });

  it("returns the staged API batch after refreshing without claiming values were applied", async () => {
    const dispatch = vi.fn();
    const staged = { ...apiPreviewBatch, status: "staged" as const, summary: { ...apiPreviewBatch.summary, staged: 1 } };
    const repository = createRepository({ applyImportBatch: vi.fn().mockResolvedValue(staged) });
    const actions = createParameterRuntimeActions({ runtimeMode: "api", repository, dispatch });

    expect(await actions.applyImportBatch({ batchId: staged.id })).toEqual(staged);
    expect(repository.listParameters).not.toHaveBeenCalled();
    expect(dispatch.mock.calls.some(([action]) => action.type === "ADD_NOTIFICATION")).toBe(false);
  });

  it("dispatches existing reducer actions in mock mode", async () => {
    const dispatch = vi.fn();
    const actions = createParameterRuntimeActions({ runtimeMode: "mock", dispatch });
    const draftItem = { parameterId: initialState.parameters[0].id, targetValue: "4100", reason: "Raise target" };
    const assignees = {
      hardwareCommitterId: "u-wang-jie",
      softwareCommitterId: "u-sun-mei",
      softwareUserId: "u-chen-na"
    };

    await actions.submitChanges({ projectId: "aurora", items: [draftItem], reason: "submit reason", assignees });
    await actions.stashChanges([draftItem]);
    await actions.reviewChange({ requestId: "CR-1", decision: "advance", note: "Looks good" });
    await actions.reviewChange({ requestId: "CR-2", decision: "reject", note: "Needs data" });

    expect(dispatch).toHaveBeenNthCalledWith(1, {
      type: "ADD_PARAMETER_SUBMISSION_ROUND",
      items: [draftItem],
      reason: "submit reason",
      assignees
    });
    expect(dispatch).toHaveBeenNthCalledWith(2, { type: "STASH_PARAMETER_SUBMISSION_ROUND", items: [draftItem] });
    expect(dispatch).toHaveBeenNthCalledWith(3, { type: "ADVANCE_REVIEW", requestId: "CR-1", note: "Looks good" });
    expect(dispatch).toHaveBeenNthCalledWith(4, { type: "REJECT_REVIEW", requestId: "CR-2", reason: "Needs data" });
  });

  it("applies mock import batches through the parameter repository and hydrates runtime state", async () => {
    const dispatch = vi.fn();
    const appliedBatch = {
      id: "batch-1",
      projectId: "api-project",
      sourceName: "import.csv",
      status: "applied" as const,
      createdAt: "2026-05-25T08:00:00.000Z",
      appliedAt: "2026-05-25T08:01:00.000Z",
      summary: { added: 2, updated: 1, unchanged: 0, conflict: 0, highRisk: 0 },
      items: []
    };
    const importedParameter = {
      ...apiParameter,
      id: "api-project-imported-1",
      name: "imported_parameter"
    };
    const repository = createRepository({
      applyImportBatch: vi.fn().mockResolvedValue(appliedBatch),
      listParameters: vi.fn().mockResolvedValue([apiParameter, importedParameter])
    });
    const actions = createParameterRuntimeActions({ runtimeMode: "mock", repository, dispatch });

    await actions.applyImportBatch({ batchId: "batch-1" });

    expect(repository.applyImportBatch).toHaveBeenCalledWith({ batchId: "batch-1" });
    expect(dispatch).not.toHaveBeenCalledWith({ type: "IMPORT_PARAMETERS" });
    expect(dispatch).toHaveBeenCalledWith({
      type: "HYDRATE_PARAMETER_RUNTIME",
      projects: apiProjects,
      parameters: [apiParameter, importedParameter],
      changeRequests: [apiChangeRequest],
      parameterSubmissionRounds: [apiRound],
      parameterDrafts: [apiDraft]
    });
    expect(dispatch).toHaveBeenCalledWith({
      type: "ADD_NOTIFICATION",
      message: "项目值批量导入完成：新增 2 项，更新 1 项，冲突 0 项"
    });
  });

  it("fails mock import apply honestly when no parameter repository is wired", async () => {
    const dispatch = vi.fn();
    const actions = createParameterRuntimeActions({ runtimeMode: "mock", dispatch });

    const result = await actions.applyImportBatch({ batchId: "batch-1" });

    expect(result).toEqual({
      notification: "参数导入未完成：mock 运行时未接入参数仓库。",
      alreadyNotified: true
    });
    expect(dispatch).toHaveBeenCalledWith({
      type: "ADD_NOTIFICATION",
      message: "参数导入未完成：mock 运行时未接入参数仓库。"
    });
    expect(dispatch).not.toHaveBeenCalledWith({ type: "IMPORT_PARAMETERS" });
  });

  it("calls the repository and hydrates local parameter runtime after an api submit", async () => {
    const dispatch = vi.fn();
    const repository = createRepository();
    const actions = createParameterRuntimeActions({ runtimeMode: "api", repository, dispatch });
    const input = {
      projectId: "api-project",
      items: [{ parameterId: apiParameter.id, targetValue: "42", reason: "Tune value" }],
      reason: "submit reason"
    };

    await actions.submitChanges(input);

    expect(repository.submitParameterChanges).toHaveBeenCalledWith(input);
    expect(repository.listChangeRequests).not.toHaveBeenCalled();
    expect(repository.listSubmissionRounds).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith({
      type: "UPDATE_PROJECT_PARAMETER_CACHE", projectId: input.projectId, parameters: [apiParameter]
    });
  });

  it("marks api action failures that already dispatched a notification", async () => {
    const dispatch = vi.fn();
    const repository = createRepository({
      submitParameterChanges: vi.fn().mockRejectedValue(new Error("database unavailable"))
    });
    const actions = createParameterRuntimeActions({ runtimeMode: "api", repository, dispatch });

    const result = await actions.submitChanges({
      projectId: "api-project",
      items: [{ parameterId: apiParameter.id, targetValue: "42", reason: "Tune value" }]
    });

    expect(result).toEqual({ notification: parameterRuntimeFailureNotification, alreadyNotified: true });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({ type: "ADD_NOTIFICATION", message: parameterRuntimeFailureNotification });
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "ADD_PARAMETER_SUBMISSION_ROUND" }));
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "HYDRATE_PARAMETER_RUNTIME" }));
  });

  it("surfaces open change request conflicts with a clear notification", async () => {
    const dispatch = vi.fn();
    const repository = createRepository({
      submitParameterChanges: vi.fn().mockRejectedValue(
        new WiseEffApiError("CONFLICT", "Parameter already has an open change request.", {
          parameterId: apiParameter.id,
          requestId: "297b6f63-db21-4ed6-adf7-1052a30d6f7c"
        }, "req-1")
      )
    });
    const actions = createParameterRuntimeActions({ runtimeMode: "api", repository, dispatch });
    const message = formatParameterRuntimeError(
      new WiseEffApiError("CONFLICT", "Parameter already has an open change request.", {
        parameterId: apiParameter.id,
        requestId: "297b6f63-db21-4ed6-adf7-1052a30d6f7c"
      }, "req-1")
    );

    const result = await actions.submitChanges({
      projectId: "api-project",
      items: [{ parameterId: apiParameter.id, targetValue: "42", reason: "Tune value" }]
    });

    expect(message).toContain("已有进行中的变更请求");
    expect(result).toEqual({ notification: message, alreadyNotified: true });
    expect(dispatch).toHaveBeenCalledWith({ type: "ADD_NOTIFICATION", message });
  });

  it("deletes matching API drafts when discarding stashed changes", async () => {
    const dispatch = vi.fn();
    const repository = createRepository({
      listDrafts: vi.fn().mockResolvedValue([
        {
          id: "draft-to-delete",
          projectId: "api-project",
          parameterId: apiParameter.id,
          targetValue: "42",
          reason: "Tune value",
          updatedAt: "2026-05-25T08:00:00.000Z"
        }
      ]),
      deleteDraft: vi.fn().mockResolvedValue(undefined)
    });
    const actions = createParameterRuntimeActions({ runtimeMode: "api", repository, dispatch });

    await actions.discardDrafts({ projectId: "api-project", parameterIds: [apiParameter.id] });

    expect(repository.listDrafts).toHaveBeenCalledWith("api-project");
    expect(repository.deleteDraft).toHaveBeenCalledWith("draft-to-delete", "api-project");
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "UPDATE_PROJECT_PARAMETER_CACHE", projectId: "api-project" }));
  });

  it("dispatches discard action in mock mode", async () => {
    const dispatch = vi.fn();
    const actions = createParameterRuntimeActions({ runtimeMode: "mock", dispatch });

    await actions.discardDrafts({ projectId: "aurora", parameterIds: [apiParameter.id] });

    expect(dispatch).toHaveBeenCalledWith({
      type: "DISCARD_STASHED_PARAMETER_DRAFTS",
      projectId: "aurora",
      parameterIds: [apiParameter.id]
    });
  });

  it("withdraws submission rounds through the API and refreshes runtime state", async () => {
    const dispatch = vi.fn();
    const repository = createRepository({
      withdrawSubmissionRound: vi.fn().mockResolvedValue({ ...apiRound, status: "已撤回" })
    });
    const actions = createParameterRuntimeActions({ runtimeMode: "api", repository, dispatch });

    await actions.withdrawSubmissionRound("api-round-1");

    expect(repository.withdrawSubmissionRound).toHaveBeenCalledWith("api-round-1");
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "UPDATE_PROJECT_PARAMETER_CACHE", projectId: "api-project" }));
  });

  it("refresh loads only project summaries", async () => {
    const dispatch = vi.fn();
    const repository = createRepository();
    const actions = createParameterRuntimeActions({ runtimeMode: "api", repository, dispatch });

    await actions.refresh();

    expect(repository.listProjects).toHaveBeenCalledTimes(1);
    expect(repository.listParameters).not.toHaveBeenCalled();
    expect(repository.listChangeRequests).not.toHaveBeenCalled();
    expect(repository.listSubmissionRounds).not.toHaveBeenCalled();
    expect(repository.listDrafts).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({ type: "HYDRATE_PARAMETER_PROJECTS", projects: apiProjects });
  });

  it("loads project drafts without starting the whole-project binding read", async () => {
    const repository = createRepository();
    const listProtectedProjectBindings = vi.fn().mockResolvedValue({ items: [apiBinding] });
    const actions = createParameterRuntimeActions({
      runtimeMode: "api", repository, canonicalRepository: { listProtectedProjectBindings }, dispatch: vi.fn()
    });
    const project = apiProjects[0].id;
    const read = actions.loadProjectParameters(project);
    await expect(read.drafts).resolves.toEqual([apiDraft]);
    expect(listProtectedProjectBindings).not.toHaveBeenCalled();
    await expect(read.bindings).resolves.toEqual({ items: [apiBinding] });
    await read.settled;
    expect(listProtectedProjectBindings).toHaveBeenCalledExactlyOnceWith(project);
    expect(repository.listDrafts).toHaveBeenCalledExactlyOnceWith(project);
  });

  it.each(["submit", "stash", "discard", "review", "withdraw", "apply"] as const)("%s refreshes only the affected project", async (mutation) => {
    let state = createApiInitialState();
    const secondProject = { id: "api-project-2", name: "API Project 2", code: "API2" };
    const projectId = apiProjects[0].id;
    const secondDraft = { ...apiDraft, id: "draft-2", parameterId: "binding-2", projectId: secondProject.id };
    const listProtectedProjectBindings = vi.fn().mockImplementation(async (projectId: string) =>
      ({ items: [projectId === secondProject.id ? { ...apiBinding, id: secondDraft.parameterId } : apiBinding] })
    );
    const repository = createRepository({
      listProjects: vi.fn().mockResolvedValue([...apiProjects, secondProject]),
      listDrafts: vi.fn(async (id) => id === secondProject.id ? [secondDraft] : [apiDraft])
    });
    const actions = createParameterRuntimeActions({ runtimeMode: "api", repository, canonicalRepository: { listProtectedProjectBindings },
      getParameterProjectId: (id) => state.parameters.find((parameter) => parameter.id === id)?.projectId,
      dispatch: (action) => { state = appReducer(state, action); } });
    await actions.refresh();
    await actions.ensureProjectParameters([projectId, secondProject.id]);
    const secondRecord = state.parameters.find((parameter) => parameter.projectId === secondProject.id);
    expect(secondRecord?.id).toBe(secondDraft.parameterId);
    listProtectedProjectBindings.mockClear();
    vi.mocked(repository.listDrafts).mockClear();

    const item = { parameterId: apiParameter.id, targetValue: apiDraft.targetValue, reason: apiDraft.reason };
    const mutate = {
      submit: () => actions.submitChanges({ projectId, items: [item] }),
      stash: () => actions.stashChanges([item]),
      discard: () => actions.discardDrafts({ projectId, parameterIds: [item.parameterId] }),
      review: () => actions.reviewChange({ requestId: apiChangeRequest.id, decision: "advance" }),
      withdraw: () => actions.withdrawSubmissionRound(apiRound.id),
      apply: () => actions.applyImportBatch({ batchId: apiPreviewBatch.id })
    };
    await mutate[mutation]();

    expect(listProtectedProjectBindings).toHaveBeenCalledExactlyOnceWith(projectId);
    expect(vi.mocked(repository.listDrafts).mock.calls).toEqual(mutation === "discard" ? [[projectId], [projectId]] : [[projectId]]);
    expect(repository.listProjects).toHaveBeenCalledTimes(1);
    expect(state.parameters.find((parameter) => parameter.projectId === secondProject.id)).toBe(secondRecord);
    expect(state.parameterDrafts.find((draft) => draft.projectId === secondProject.id)).toBe(secondDraft);
  });

  it("ignores stale responses and keeps a loaded project when another fails", async () => {
    let state = createApiInitialState();
    const [project] = apiProjects;
    const siblingProject = { id: "sibling", code: "SIB", name: "Sibling" };
    let completeOld!: (value: { items: typeof apiBinding[] }) => void;
    const old = new Promise<{ items: typeof apiBinding[] }>((resolve) => { completeOld = resolve; });
    const listProtectedProjectBindings = vi.fn().mockReturnValueOnce(old)
      .mockResolvedValueOnce({ items: [{ ...apiBinding, rawValue: "new" }] })
      .mockRejectedValueOnce(new Error("sibling unavailable"));
    const actions = createParameterRuntimeActions({ runtimeMode: "api", canonicalRepository: { listProtectedProjectBindings },
      repository: createRepository({ listProjects: vi.fn().mockResolvedValue([project, siblingProject]) }),
      dispatch: (action) => { state = appReducer(state, action); } });
    await actions.refresh();
    const first = actions.ensureProjectParameters([project.id]);
    expect(state.projectParameterStatuses?.[project.id]).toBe("loading");
    await actions.ensureProjectParameters([project.id], { force: true });
    completeOld({ items: [{ ...apiBinding, rawValue: "old" }] });
    await first;
    const [record] = state.parameters;
    expect(record.currentValue).toBe("new");
    await expect(actions.ensureProjectParameters([siblingProject.id])).resolves.toHaveProperty("notification");
    expect(state.parameters).toEqual([record]);
    expect(state.parameterDrafts).toEqual([apiDraft]);
    expect(state.projectParameterStatuses).toEqual({ [project.id]: "ready", [siblingProject.id]: "error" });
  });

  it("can return a refresh failure without dispatching a duplicate notification", async () => {
    const dispatch = vi.fn();
    const repository = createRepository({
      listProjects: vi.fn().mockRejectedValue(new Error("api down"))
    });
    const actions = createParameterRuntimeActions({ runtimeMode: "api", repository, dispatch });

    const result = await actions.refresh({ notifyOnFailure: false });

    expect(result).toEqual({ notification: parameterRuntimeFailureNotification });
    expect(dispatch).not.toHaveBeenCalledWith({ type: "ADD_NOTIFICATION", message: parameterRuntimeFailureNotification });
  });

  it("refreshes parameter runtime after an api import preview succeeds", async () => {
    const dispatch = vi.fn();
    const repository = createRepository();
    const actions = createParameterRuntimeActions({ runtimeMode: "api", repository, dispatch });
    const input = {
      projectId: "api-project",
      sourceName: "import.csv",
      items: [
        {
          name: "previewed_parameter",
          module: "Charging Policy",
          risk: "High" as const,
          unit: "mA",
          range: "0-5000"
        }
      ]
    };

    const result = await actions.createImportPreview(input);

    expect(result).toEqual(apiPreviewBatch);
    expect(repository.createImportPreview).toHaveBeenCalledWith(input);
    expect(repository.listProjects).not.toHaveBeenCalled();
    expect(repository.listParameters).not.toHaveBeenCalled();
    expect(repository.listChangeRequests).not.toHaveBeenCalled();
    expect(repository.listSubmissionRounds).not.toHaveBeenCalled();
    expect(repository.listDrafts).toHaveBeenCalledTimes(1);
    expect(repository.listDrafts).toHaveBeenCalledWith("api-project");
    expect(dispatch).toHaveBeenCalledWith({
      type: "UPDATE_PROJECT_PARAMETER_CACHE", projectId: input.projectId, parameters: [apiParameter]
    });
  });

  it("creates mock import previews through the parameter repository when wired", async () => {
    const dispatch = vi.fn();
    const repository = createRepository();
    const actions = createParameterRuntimeActions({ runtimeMode: "mock", repository, dispatch });
    const input = {
      projectId: "api-project",
      sourceName: "import.csv",
      items: [
        {
          name: "previewed_parameter",
          module: "Charging Policy",
          risk: "High" as const,
          unit: "mA",
          range: "0-5000"
        }
      ]
    };

    const result = await actions.createImportPreview(input);

    expect(result).toEqual(apiPreviewBatch);
    expect(repository.createImportPreview).toHaveBeenCalledWith(input);
    expect(dispatch).not.toHaveBeenCalled();
  });
});
