import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { AuthContext } from "../auth/types";
import { parameterOrganizationId } from "../parameters/operatingScope";

type Scope = { projectId: string; configSetId: string };
type Operation = "preview" | "apply" | "readiness" | "create" | "release";
type Run = {
  requestId: string; operation: Operation; started: number; stageStarted: number;
  stage: string; counts: Record<string, number>;
};
const active = new Map<string, Run>();
const context = new AsyncLocalStorage<Run>();
const correlation = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

function key(auth: AuthContext, scope: Scope, requestId: string) {
  return JSON.stringify([parameterOrganizationId(auth), auth.user.id, scope.projectId, scope.configSetId, requestId]);
}

function snapshot(run: Run) {
  const now = performance.now();
  return {
    stage: run.stage, elapsedMs: Math.round(now - run.started), stageElapsedMs: Math.round(now - run.stageStarted),
    completed: run.counts.completed, total: run.counts.total,
  };
}

// No completed jobs, source paths, org names or configuration data are retained.
export function readDtsProgress(auth: AuthContext, scope: Scope, requestId: string) {
  const run = active.get(key(auth, scope, requestId));
  return run ? snapshot(run) : null;
}

function record(run: Run, status: "passed" | "failed" | "finished") {
  try {
    process.stderr.write(JSON.stringify({ event: "dts-operation-stage", requestId: run.requestId,
      operation: run.operation, ...snapshot(run), ...run.counts, status }) + "\n");
  } catch { /* Telemetry cannot change a transaction outcome. */ }
}

export function reportDtsStage(stage: string, counts: Record<string, number> = {}) {
  const run = context.getStore();
  if (!run) return;
  if (run.stage !== stage) {
    record(run, "finished");
    run.stage = stage;
    run.stageStarted = performance.now();
  }
  run.counts = counts;
}

export async function trackDtsOperation<T>(auth: AuthContext, scope: Scope, requestId: string,
  operation: Operation, work: () => Promise<T>): Promise<T> {
  const started = performance.now();
  const run: Run = { requestId: correlation.test(requestId) ? requestId : randomUUID(), operation,
    started, stageStarted: started, stage: operation === "readiness" ? "checks" : "prepare", counts: {} };
  const id = key(auth, scope, run.requestId);
  if (!active.has(id)) active.set(id, run);
  try {
    const value = await context.run(run, work);
    record(run, "passed");
    return value;
  } catch (error) {
    record(run, "failed");
    throw error;
  } finally {
    if (active.get(id) === run) active.delete(id);
  }
}
