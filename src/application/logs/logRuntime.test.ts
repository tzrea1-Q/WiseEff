import { describe, expect, it, vi } from "vitest";

import type { LogAnalysisRepository, LogJobSnapshot } from "@/application/ports/LogAnalysisRepository";
import type { LogDomain, LogRecord } from "@/domain/logs/types";
import { initialState } from "@/infrastructure/mock/prototypeState";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import {
  adaptivePollDelayMs,
  createLogRuntimeActions,
  logDomainMockModeNotification,
  logRuntimeFailureNotification
} from "./logRuntime";

const apiLog: LogRecord = {
  ...initialState.logs[0],
  id: "api-log-1",
  fileName: "api-upload.log",
  status: "Processing",
  stage: "parse",
  updatedAtIso: "2026-05-25T08:00:00.000Z"
};

it("preserves feedback-read failures so overview can distinguish unavailable data from no feedback", async () => {
  const failure = new Error("offline");
  const repository = createRepository({ listFeedbackInsights: vi.fn().mockRejectedValue(failure) });
  const actions = createLogRuntimeActions({ mode: "api", repository, dispatch: vi.fn(), getState: () => initialState });
  await expect(actions.listFeedbackInsights({ timeWindow: "7d" })).rejects.toBe(failure);
});

const completedApiLog: LogRecord = {
  ...apiLog,
  status: "Complete",
  stage: "report",
  confidence: 97,
  conclusion: "Analysis completed"
};

const queuedJob: LogJobSnapshot = {
  id: "job-1",
  kind: "log-analysis",
  logId: apiLog.id,
  runId: "run-1",
  status: "queued",
  progress: 0,
  currentStage: "parse",
  error: null,
  updatedAt: "2026-05-25T08:00:00.000Z"
};

const processingJob: LogJobSnapshot = {
  ...queuedJob,
  status: "processing",
  progress: 55,
  currentStage: "pattern",
  updatedAt: "2026-05-25T08:01:00.000Z"
};

const completeJob: LogJobSnapshot = {
  ...queuedJob,
  status: "complete",
  progress: 100,
  currentStage: "report",
  updatedAt: "2026-05-25T08:02:00.000Z"
};

function createRepository(overrides: Partial<LogAnalysisRepository> = {}): LogAnalysisRepository {
  return {
    listLogs: vi.fn().mockResolvedValue([apiLog]),
    getLog: vi.fn().mockResolvedValue(completedApiLog),
    uploadLog: vi.fn().mockResolvedValue({ log: apiLog, job: queuedJob }),
    getJob: vi.fn().mockResolvedValue(completeJob),
    rerunLog: vi.fn().mockResolvedValue({ log: apiLog, job: queuedJob }),
    archiveLog: vi.fn().mockResolvedValue(undefined),
    unarchiveLog: vi.fn().mockResolvedValue(undefined),
    submitFeedback: vi.fn().mockResolvedValue(undefined),
    ...overrides
  };
}

function createFile(name = "api-upload.log") {
  return new File(["hello"], name, { type: "text/plain" });
}

describe("createLogRuntimeActions", () => {
  it("does not report a deleted log's in-flight job read as a fresh operation failure", async () => {
    let started!: () => void, reject!: (error: Error) => void;
    const reading = new Promise<void>((resolve) => { started = resolve; }), pending = new Promise<LogJobSnapshot>((_resolve, fail) => { reject = fail; });
    const dispatch = vi.fn(), actions = createLogRuntimeActions({ mode: "api", dispatch, getState: () => initialState, pollIntervalMs: 0,
      repository: createRepository({ uploadLog: async () => ({ log: apiLog, job: queuedJob }), getJob: async () => { started(); return pending; } }) });
    const upload = actions.upload({ file: createFile("upload.log") }); await reading;
    actions.forgetLog!(apiLog.id); reject(new Error("job deleted"));
    await expect(upload).resolves.toBeUndefined();
    expect(dispatch.mock.calls).toEqual([[{ type: "UPSERT_LOG_RECORD", log: apiLog }]]);
  });
  it("invalidates an earlier list response when a log is permanently removed", async () => {
    let resolve!: (logs: LogRecord[]) => void;
    const pending = new Promise<LogRecord[]>((done) => { resolve = done; }), dispatch = vi.fn();
    const actions = createLogRuntimeActions({ mode: "api", dispatch, getState: () => initialState,
      repository: createRepository({ listLogs: async () => pending }) });
    const refresh = actions.refresh();
    actions.forgetLog!(apiLog.id);
    resolve([apiLog]); await refresh;
    expect(dispatch).not.toHaveBeenCalled();
  });
  it.each([false, true])("lets only the latest refresh publish when an older request fails=%s", async (fails) => {
    let complete!: (logs: LogRecord[]) => void;
    let reject!: (error: Error) => void;
    const old = new Promise<LogRecord[]>((resolve, fail) => { complete = resolve; reject = fail; });
    const newer = { ...apiLog, fileName: "newer.log" };
    const dispatch = vi.fn();
    const actions = createLogRuntimeActions({ mode: "api", dispatch, getState: () => initialState,
      repository: createRepository({ listLogs: vi.fn().mockReturnValueOnce(old).mockResolvedValue([newer]) }) });
    const first = actions.refresh();
    await actions.refresh();
    if (fails) reject(new Error("older request failed"));
    else complete([apiLog]);
    await expect(first).resolves.toBeUndefined();
    expect(dispatch.mock.calls).toEqual([[{ type: "HYDRATE_LOG_RUNTIME", logs: [newer] }]]);
  });

  it("dispatches the existing upload simulation in mock mode", async () => {
    const dispatch = vi.fn();
    const actions = createLogRuntimeActions({ mode: "mock", dispatch, getState: () => initialState });
    const file = createFile("motor.log");

    await actions.upload({ file, analysisQuestion: "Why did it fail?" });

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({
      type: "SIMULATE_LOG_UPLOAD",
      fileName: "motor.log",
      supported: true,
      question: "Why did it fail?"
    });
  });

  it.each(["events.json", "events.csv"])("treats %s as a supported mock upload", async (fileName) => {
    const dispatch = vi.fn();
    const actions = createLogRuntimeActions({ mode: "mock", dispatch, getState: () => initialState });

    await actions.upload({ file: createFile(fileName) });

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "SIMULATE_LOG_UPLOAD", fileName, supported: true })
    );
  });

  it("does not treat archive names as supported in mock mode", async () => {
    const dispatch = vi.fn();
    const actions = createLogRuntimeActions({ mode: "mock", dispatch, getState: () => initialState });

    await actions.upload({ file: createFile("events.log.gz") });

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "SIMULATE_LOG_UPLOAD", fileName: "events.log.gz", supported: false })
    );
  });

  it("refreshes api logs through the repository and hydrates runtime state", async () => {
    const dispatch = vi.fn();
    const repository = createRepository();
    const actions = createLogRuntimeActions({ mode: "api", repository, dispatch, getState: () => initialState });
    const query = { includeArchived: true };

    await actions.refresh(query);

    expect(repository.listLogs).toHaveBeenCalledWith(query);
    expect(dispatch).toHaveBeenCalledWith({ type: "HYDRATE_LOG_RUNTIME", logs: [apiLog] });
  });

  it("uploads api logs, upserts the returned log, and polls the job until terminal", async () => {
    const dispatch = vi.fn();
    const repository = createRepository({
      getJob: vi.fn().mockResolvedValueOnce(processingJob).mockResolvedValueOnce(completeJob)
    });
    const actions = createLogRuntimeActions({
      mode: "api",
      repository,
      dispatch,
      getState: () => initialState,
      pollIntervalMs: 0
    });
    const input = { file: createFile(), analysisQuestion: "Find root cause" };

    await actions.upload(input);

    expect(repository.uploadLog).toHaveBeenCalledWith(input);
    expect(repository.getJob).toHaveBeenCalledTimes(2);
    expect(repository.getLog).toHaveBeenCalledWith(apiLog.id);
    expect(dispatch).toHaveBeenNthCalledWith(1, { type: "UPSERT_LOG_RECORD", log: apiLog });
    expect(dispatch).toHaveBeenNthCalledWith(2, { type: "LOG_JOB_PROGRESS", job: processingJob });
    expect(dispatch).toHaveBeenNthCalledWith(3, { type: "LOG_JOB_PROGRESS", job: completeJob });
    expect(dispatch).toHaveBeenNthCalledWith(4, { type: "UPSERT_LOG_RECORD", log: completedApiLog });
  });

  it("keeps concurrent same-file uploads isolated until each backend log id is known", async () => {
    const dispatch = vi.fn();
    const firstLog: LogRecord = { ...apiLog, id: "api-log-first", fileName: "x.log", reportId: "RPT-FIRST" };
    const secondLog: LogRecord = { ...apiLog, id: "api-log-second", fileName: "x.log", reportId: "RPT-SECOND" };
    const firstCompletedLog: LogRecord = { ...completedApiLog, id: firstLog.id, fileName: "x.log", reportId: "RPT-FIRST-DONE" };
    const secondCompletedLog: LogRecord = { ...completedApiLog, id: secondLog.id, fileName: "x.log", reportId: "RPT-SECOND-DONE" };
    const firstJob: LogJobSnapshot = { ...queuedJob, id: "job-first-upload", logId: firstLog.id, runId: "run-first-upload" };
    const secondJob: LogJobSnapshot = { ...queuedJob, id: "job-second-upload", logId: secondLog.id, runId: "run-second-upload" };
    const firstCompleteJob: LogJobSnapshot = { ...completeJob, id: firstJob.id, logId: firstLog.id, runId: firstJob.runId };
    const secondCompleteJob: LogJobSnapshot = { ...completeJob, id: secondJob.id, logId: secondLog.id, runId: secondJob.runId };
    let resolveFirstUpload: (result: { log: LogRecord; job: LogJobSnapshot }) => void = () => undefined;
    let resolveSecondUpload: (result: { log: LogRecord; job: LogJobSnapshot }) => void = () => undefined;
    const firstUploadResult = new Promise<{ log: LogRecord; job: LogJobSnapshot }>((resolve) => {
      resolveFirstUpload = resolve;
    });
    const secondUploadResult = new Promise<{ log: LogRecord; job: LogJobSnapshot }>((resolve) => {
      resolveSecondUpload = resolve;
    });
    const repository = createRepository({
      uploadLog: vi.fn().mockReturnValueOnce(firstUploadResult).mockReturnValueOnce(secondUploadResult),
      getJob: vi.fn((jobId: string) => {
        if (jobId === firstJob.id) return Promise.resolve(firstCompleteJob);
        if (jobId === secondJob.id) return Promise.resolve(secondCompleteJob);
        throw new Error(`Unexpected job ${jobId}`);
      }),
      getLog: vi.fn((logId: string) => {
        if (logId === firstLog.id) return Promise.resolve(firstCompletedLog);
        if (logId === secondLog.id) return Promise.resolve(secondCompletedLog);
        throw new Error(`Unexpected log ${logId}`);
      })
    });
    const actions = createLogRuntimeActions({
      mode: "api",
      repository,
      dispatch,
      getState: () => initialState,
      pollIntervalMs: 0
    });
    const firstUpload = actions.upload({ file: createFile("x.log") });
    const secondUpload = actions.upload({ file: createFile("x.log") });

    resolveFirstUpload({ log: firstLog, job: firstJob });
    resolveSecondUpload({ log: secondLog, job: secondJob });
    await Promise.all([firstUpload, secondUpload]);

    expect(dispatch).toHaveBeenCalledWith({ type: "UPSERT_LOG_RECORD", log: firstLog });
    expect(dispatch).toHaveBeenCalledWith({ type: "UPSERT_LOG_RECORD", log: secondLog });
    expect(dispatch).toHaveBeenCalledWith({ type: "LOG_JOB_PROGRESS", job: firstCompleteJob });
    expect(dispatch).toHaveBeenCalledWith({ type: "LOG_JOB_PROGRESS", job: secondCompleteJob });
    expect(dispatch).toHaveBeenCalledWith({ type: "UPSERT_LOG_RECORD", log: firstCompletedLog });
    expect(dispatch).toHaveBeenCalledWith({ type: "UPSERT_LOG_RECORD", log: secondCompletedLog });
  });

  it("reruns api log analysis and polls the returned job", async () => {
    const dispatch = vi.fn();
    const repository = createRepository({
      getJob: vi.fn().mockResolvedValueOnce(completeJob)
    });
    const actions = createLogRuntimeActions({
      mode: "api",
      repository,
      dispatch,
      getState: () => initialState,
      pollIntervalMs: 0
    });
    const input = { logId: apiLog.id, analysisQuestion: "Try again" };

    await actions.rerun(input);

    expect(repository.rerunLog).toHaveBeenCalledWith(input);
    expect(repository.getJob).toHaveBeenCalledWith(queuedJob.id);
    expect(dispatch).toHaveBeenNthCalledWith(1, { type: "UPSERT_LOG_RECORD", log: apiLog });
    expect(dispatch).toHaveBeenNthCalledWith(2, { type: "LOG_JOB_PROGRESS", job: completeJob });
    expect(dispatch).toHaveBeenNthCalledWith(3, { type: "UPSERT_LOG_RECORD", log: completedApiLog });
  });

  it("refreshes after archive, unarchive, and feedback mutations", async () => {
    const dispatch = vi.fn();
    const repository = createRepository();
    const actions = createLogRuntimeActions({ mode: "api", repository, dispatch, getState: () => initialState });

    await actions.archive(apiLog.id);
    await actions.unarchive(apiLog.id);
    await actions.submitFeedback({ logId: apiLog.id, rating: "helpful", note: "Useful" });

    expect(repository.archiveLog).toHaveBeenCalledWith(apiLog.id);
    expect(repository.unarchiveLog).toHaveBeenCalledWith(apiLog.id);
    expect(repository.submitFeedback).toHaveBeenCalledWith({ logId: apiLog.id, rating: "helpful", note: "Useful" });
    expect(repository.listLogs).toHaveBeenCalledTimes(3);
    expect(dispatch).toHaveBeenCalledWith({ type: "HYDRATE_LOG_RUNTIME", logs: [apiLog] });
  });

  it("rejects and notifies without optimistic log mutation when an api repository call fails", async () => {
    const dispatch = vi.fn();
    const repository = createRepository({
      uploadLog: vi.fn().mockRejectedValue(new Error("upload unavailable"))
    });
    const actions = createLogRuntimeActions({ mode: "api", repository, dispatch, getState: () => initialState });

    await expect(actions.upload({ file: createFile() })).rejects.toThrow(logRuntimeFailureNotification);

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({ type: "ADD_NOTIFICATION", message: logRuntimeFailureNotification });
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "UPSERT_LOG_RECORD" }));
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "HYDRATE_LOG_RUNTIME" }));
  });

  it("rejects without duplicate notifications when a mutation succeeds but refresh fails", async () => {
    const dispatch = vi.fn();
    const repository = createRepository({
      listLogs: vi.fn().mockRejectedValue(new Error("refresh unavailable"))
    });
    const actions = createLogRuntimeActions({ mode: "api", repository, dispatch, getState: () => initialState });

    await expect(actions.archive(apiLog.id)).rejects.toThrow(logRuntimeFailureNotification);

    expect(repository.archiveLog).toHaveBeenCalledWith(apiLog.id);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({ type: "ADD_NOTIFICATION", message: logRuntimeFailureNotification });
  });

  it("does not treat alreadyNotified false as a handled runtime failure", async () => {
    const dispatch = vi.fn();
    const repository = createRepository({
      uploadLog: vi.fn().mockRejectedValue(Object.assign(new Error("upload unavailable"), { alreadyNotified: false }))
    });
    const actions = createLogRuntimeActions({ mode: "api", repository, dispatch, getState: () => initialState });

    await expect(actions.upload({ file: createFile() })).rejects.toThrow(logRuntimeFailureNotification);

    expect(dispatch).toHaveBeenCalledWith({ type: "ADD_NOTIFICATION", message: logRuntimeFailureNotification });
  });

  it("uses default active-log refresh after unarchive instead of including archived logs", async () => {
    const dispatch = vi.fn();
    const activeLogs = [{ ...apiLog, reportId: "RPT-ACTIVE" }];
    const repository = createRepository({
      listLogs: vi.fn().mockResolvedValue(activeLogs)
    });
    const actions = createLogRuntimeActions({ mode: "api", repository, dispatch, getState: () => initialState });

    await actions.unarchive(apiLog.id);

    expect(repository.unarchiveLog).toHaveBeenCalledWith(apiLog.id);
    expect(repository.listLogs).toHaveBeenCalledTimes(1);
    expect(repository.listLogs).toHaveBeenCalledWith(undefined);
    expect(repository.listLogs).not.toHaveBeenCalledWith(expect.objectContaining({ includeArchived: true }));
    expect(dispatch).toHaveBeenCalledWith({ type: "HYDRATE_LOG_RUNTIME", logs: activeLogs });
  });

  it("ignores stale terminal upserts when a newer poll supersedes the same log", async () => {
    const dispatch = vi.fn();
    const firstLog = { ...apiLog, reportId: "RPT-FIRST" };
    const secondLog = { ...apiLog, reportId: "RPT-SECOND", confidence: 36 };
    const staleTerminalLog = { ...completedApiLog, reportId: "RPT-STALE", conclusion: "Older result" };
    const latestTerminalLog = { ...completedApiLog, reportId: "RPT-LATEST", conclusion: "Newer result" };
    const firstJob: LogJobSnapshot = { ...queuedJob, id: "job-first", runId: "run-first" };
    const secondJob: LogJobSnapshot = { ...queuedJob, id: "job-second", runId: "run-second" };
    const firstCompleteJob: LogJobSnapshot = { ...completeJob, id: firstJob.id, runId: firstJob.runId };
    const secondCompleteJob: LogJobSnapshot = { ...completeJob, id: secondJob.id, runId: secondJob.runId };
    let resolveFirstJob: (job: LogJobSnapshot) => void = () => undefined;
    let resolveSecondJob: (job: LogJobSnapshot) => void = () => undefined;
    const firstJobPromise = new Promise<LogJobSnapshot>((resolve) => {
      resolveFirstJob = resolve;
    });
    const secondJobPromise = new Promise<LogJobSnapshot>((resolve) => {
      resolveSecondJob = resolve;
    });
    const repository = createRepository({
      uploadLog: vi
        .fn()
        .mockResolvedValueOnce({ log: firstLog, job: firstJob })
        .mockResolvedValueOnce({ log: secondLog, job: secondJob }),
      getJob: vi.fn((jobId: string) => {
        if (jobId === firstJob.id) return firstJobPromise;
        if (jobId === secondJob.id) return secondJobPromise;
        throw new Error(`Unexpected job ${jobId}`);
      }),
      getLog: vi.fn((logId: string) => {
        expect(logId).toBe(apiLog.id);
        const progressActions = dispatch.mock.calls
          .map(([action]) => action)
          .filter((action) => action.type === "LOG_JOB_PROGRESS");
        return Promise.resolve(progressActions.at(-1)?.job.id === firstJob.id ? staleTerminalLog : latestTerminalLog);
      })
    });
    const actions = createLogRuntimeActions({
      mode: "api",
      repository,
      dispatch,
      getState: () => initialState,
      pollIntervalMs: 0
    });

    const firstUpload = actions.upload({ file: createFile("first.log") });
    await Promise.resolve();
    const secondUpload = actions.upload({ file: createFile("second.log") });
    await Promise.resolve();

    resolveSecondJob(secondCompleteJob);
    await secondUpload;
    resolveFirstJob(firstCompleteJob);
    await firstUpload;

    expect(dispatch).toHaveBeenCalledWith({ type: "UPSERT_LOG_RECORD", log: latestTerminalLog });
    expect(dispatch).not.toHaveBeenCalledWith({ type: "UPSERT_LOG_RECORD", log: staleTerminalLog });
  });

  it("ignores older rerun responses that resolve after a newer rerun starts for the same log", async () => {
    const dispatch = vi.fn();
    const staleLog = { ...apiLog, reportId: "RPT-OLDER", conclusion: "Older rerun accepted" };
    const latestLog = { ...apiLog, reportId: "RPT-NEWER", conclusion: "Newer rerun accepted" };
    const olderJob: LogJobSnapshot = { ...queuedJob, id: "job-older", runId: "run-older" };
    const newerJob: LogJobSnapshot = { ...queuedJob, id: "job-newer", runId: "run-newer" };
    let resolveOlderRerun: (result: { log: LogRecord; job: LogJobSnapshot }) => void = () => undefined;
    const olderRerunPromise = new Promise<{ log: LogRecord; job: LogJobSnapshot }>((resolve) => {
      resolveOlderRerun = resolve;
    });
    const repository = createRepository({
      rerunLog: vi
        .fn()
        .mockReturnValueOnce(olderRerunPromise)
        .mockResolvedValueOnce({ log: latestLog, job: newerJob }),
      getJob: vi.fn().mockResolvedValue({ ...completeJob, id: newerJob.id, runId: newerJob.runId }),
      getLog: vi.fn().mockResolvedValue({ ...completedApiLog, reportId: "RPT-NEWER-DONE" })
    });
    const actions = createLogRuntimeActions({
      mode: "api",
      repository,
      dispatch,
      getState: () => initialState,
      pollIntervalMs: 0
    });

    const olderRerun = actions.rerun({ logId: apiLog.id, analysisQuestion: "older" });
    await Promise.resolve();
    const newerRerun = actions.rerun({ logId: apiLog.id, analysisQuestion: "newer" });
    await newerRerun;
    resolveOlderRerun({ log: staleLog, job: olderJob });
    await olderRerun;

    expect(dispatch).toHaveBeenCalledWith({ type: "UPSERT_LOG_RECORD", log: latestLog });
    expect(dispatch).not.toHaveBeenCalledWith({ type: "UPSERT_LOG_RECORD", log: staleLog });
    expect(repository.getJob).not.toHaveBeenCalledWith(olderJob.id);
  });

  it("notifies and fetches the latest log when polling exhausts max attempts before terminal", async () => {
    const dispatch = vi.fn();
    const stillProcessingJob: LogJobSnapshot = {
      ...processingJob,
      id: queuedJob.id,
      status: "processing",
      currentStage: "pattern"
    };
    const latestProcessingLog = { ...apiLog, stage: "pattern", conclusion: "Still processing" };
    const repository = createRepository({
      getJob: vi.fn().mockResolvedValue(stillProcessingJob),
      getLog: vi.fn().mockResolvedValue(latestProcessingLog)
    });
    const actions = createLogRuntimeActions({
      mode: "api",
      repository,
      dispatch,
      getState: () => initialState,
      pollIntervalMs: 0,
      maxPollAttempts: 1
    });

    await actions.upload({ file: createFile("timeout.log") });

    expect(repository.getJob).toHaveBeenCalledTimes(1);
    expect(repository.getLog).toHaveBeenCalledWith(apiLog.id);
    expect(dispatch).toHaveBeenCalledWith({ type: "LOG_JOB_PROGRESS", job: stillProcessingJob });
    expect(dispatch).toHaveBeenCalledWith({ type: "UPSERT_LOG_RECORD", log: latestProcessingLog });
    expect(dispatch).toHaveBeenCalledWith({ type: "ADD_NOTIFICATION", message: logRuntimeFailureNotification });
  });

  it("uses the adaptive backoff schedule 1s×30 → 2s×45 → 5s with a ~5min total cap", () => {
    expect(adaptivePollDelayMs(0)).toBe(1000);
    expect(adaptivePollDelayMs(29)).toBe(1000);
    expect(adaptivePollDelayMs(30)).toBe(2000);
    expect(adaptivePollDelayMs(74)).toBe(2000);
    expect(adaptivePollDelayMs(75)).toBe(5000);
    expect(adaptivePollDelayMs(200)).toBe(5000);

    let scheduledMs = 0;
    let attempts = 0;
    while (scheduledMs < 300_000) {
      scheduledMs += adaptivePollDelayMs(attempts);
      attempts += 1;
    }
    expect(scheduledMs).toBe(300_000);
    expect(attempts).toBe(111);
  });

  it("stops polling when the scheduled duration cap is reached", async () => {
    const dispatch = vi.fn();
    const stillProcessingJob: LogJobSnapshot = { ...processingJob, id: queuedJob.id };
    const repository = createRepository({
      getJob: vi.fn().mockResolvedValue(stillProcessingJob),
      getLog: vi.fn().mockResolvedValue(apiLog)
    });
    const actions = createLogRuntimeActions({
      mode: "api",
      repository,
      dispatch,
      getState: () => initialState,
      pollIntervalMs: 1,
      maxPollDurationMs: 3
    });

    await actions.upload({ file: createFile("slow.log") });

    expect(repository.getJob).toHaveBeenCalledTimes(3);
    expect(dispatch).toHaveBeenCalledWith({ type: "ADD_NOTIFICATION", message: logRuntimeFailureNotification });
  });

  it("returns seeded skill revisions in mock mode and notifies on governance mutations", async () => {
    const dispatch = vi.fn();
    const actions = createLogRuntimeActions({ mode: "mock", dispatch, getState: () => initialState });

    await expect(actions.listLogDomains()).resolves.toEqual([expect.objectContaining({ id: "skill-charging",
      currentRevision: { id: "skill-charging-v1", number: 1, publishedAt: "2026-10-18T00:00:00.000Z" } })]);
    await expect(actions.createLogDomain({ name: "x" })).resolves.toBeNull();
    expect(dispatch).toHaveBeenCalledWith({ type: "ADD_NOTIFICATION", message: logDomainMockModeNotification });
  });

  it("uses the skill resource for the shared admin and upload listing action", async () => {
    const repository = createRepository({ listLogSkills: vi.fn().mockResolvedValue([]), listLogDomains: vi.fn() });
    const actions = createLogRuntimeActions({ mode: "api", repository, dispatch: vi.fn(), getState: () => initialState });
    await expect(actions.listLogDomains({ includeArchived: true })).resolves.toEqual([]);
    expect(repository.listLogSkills).toHaveBeenCalledWith({ includeArchived: true });
    expect(repository.listLogDomains).not.toHaveBeenCalled();
  });

  it("lists, creates, updates, and archives domains through the repository in api mode", async () => {
    const dispatch = vi.fn();
    const domain: LogDomain = {
      id: "domain-1",
      name: "charging-power",
      status: "active",
      createdAt: "2026-08-12T00:00:00.000Z",
      updatedAt: "2026-08-12T00:00:00.000Z"
    };
    const repository = createRepository({
      listLogDomains: vi.fn().mockResolvedValue([domain]),
      createLogDomain: vi.fn().mockResolvedValue(domain),
      updateLogDomain: vi.fn().mockResolvedValue({ ...domain, description: "updated" }),
      archiveLogDomain: vi.fn().mockResolvedValue({ ...domain, status: "archived" })
    });
    const actions = createLogRuntimeActions({ mode: "api", repository, dispatch, getState: () => initialState });

    await expect(actions.listLogDomains({ includeArchived: true })).resolves.toEqual([domain]);
    expect(repository.listLogDomains).toHaveBeenCalledWith({ includeArchived: true });
    await expect(actions.createLogDomain({ name: "charging-power" })).resolves.toEqual(domain);
    await expect(actions.updateLogDomain({ domainId: "domain-1", description: "updated" })).resolves.toMatchObject({
      description: "updated"
    });
    await expect(actions.archiveLogDomain("domain-1")).resolves.toMatchObject({ status: "archived" });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("falls back to an empty domain list when listing fails so uploads stay unblocked", async () => {
    const dispatch = vi.fn();
    const repository = createRepository({
      listLogDomains: vi.fn().mockRejectedValue(new Error("domains unavailable"))
    });
    const actions = createLogRuntimeActions({ mode: "api", repository, dispatch, getState: () => initialState });

    await expect(actions.listLogDomains()).resolves.toEqual([]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("notifies and rejects when a domain mutation fails", async () => {
    const dispatch = vi.fn();
    const repository = createRepository({
      createLogDomain: vi.fn().mockRejectedValue(new Error("conflict"))
    });
    const actions = createLogRuntimeActions({ mode: "api", repository, dispatch, getState: () => initialState });

    await expect(actions.createLogDomain({ name: "dup" })).rejects.toThrow(logRuntimeFailureNotification);
    expect(dispatch).toHaveBeenCalledWith({ type: "ADD_NOTIFICATION", message: logRuntimeFailureNotification });
  });

  it("does not toast domain create/update failures the form can show inline", async () => {
    const dispatch = vi.fn();
    const profileError = new WiseEffApiError(
      "VALIDATION_FAILED",
      "Log domain format profile is invalid.",
      { issues: ["timestampPattern is not a valid regular expression: Invalid regular expression"] },
      "req-profile"
    );
    const nameError = new WiseEffApiError(
      "CONFLICT",
      "A log domain with this name already exists in the organization.",
      { name: "charging-power" },
      "req-name"
    );
    const repository = createRepository({
      createLogDomain: vi.fn().mockRejectedValue(profileError),
      updateLogDomain: vi.fn().mockRejectedValue(nameError)
    });
    const actions = createLogRuntimeActions({ mode: "api", repository, dispatch, getState: () => initialState });

    await expect(actions.createLogDomain({ name: "charging-power", formatProfile: { timestampPattern: "([" } })).rejects.toBe(
      profileError
    );
    await expect(actions.updateLogDomain({ domainId: "domain-1", name: "charging-power" })).rejects.toBe(nameError);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("lists and replaces domain knowledge links through the repository in api mode", async () => {
    const dispatch = vi.fn();
    const link = {
      id: "link-1",
      logDomainId: "domain-1",
      knowledgeEntryId: "entry-1",
      entryTitle: "E_THERMAL_FOLDBACK handbook",
      entryStatus: "published" as const,
      entryTags: ["charging"],
      linkedAt: "2026-08-13T00:00:00.000Z"
    };
    const repository = createRepository({
      listLogDomainKnowledgeLinks: vi.fn().mockResolvedValue([link]),
      setLogDomainKnowledgeLinks: vi.fn().mockResolvedValue([link])
    });
    const actions = createLogRuntimeActions({ mode: "api", repository, dispatch, getState: () => initialState });

    await expect(actions.listLogDomainKnowledgeLinks("domain-1")).resolves.toEqual([link]);
    expect(repository.listLogDomainKnowledgeLinks).toHaveBeenCalledWith("domain-1");
    await expect(
      actions.setLogDomainKnowledgeLinks({ domainId: "domain-1", knowledgeEntryIds: ["entry-1"] })
    ).resolves.toEqual([link]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("keeps knowledge-link governance API-only in mock mode", async () => {
    const dispatch = vi.fn();
    const actions = createLogRuntimeActions({ mode: "mock", dispatch, getState: () => initialState });

    await expect(actions.listLogDomainKnowledgeLinks("domain-1")).resolves.toEqual([]);
    await expect(actions.setLogDomainKnowledgeLinks({ domainId: "domain-1", knowledgeEntryIds: [] })).resolves.toBeNull();
    expect(dispatch).toHaveBeenCalledWith({ type: "ADD_NOTIFICATION", message: logDomainMockModeNotification });
  });
});
