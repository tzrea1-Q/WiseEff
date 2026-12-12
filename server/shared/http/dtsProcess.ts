import { fork, type ChildProcess } from "node:child_process";
import { ApiError, type ApiErrorCode } from "./errors";
import type { HttpMethod, RouteRequest, RouteResponse } from "./router";

const project = "/api/v1/projects/:projectId";
const config = project + "/config-sets/:configSetId";
const operations = new Set([
  config + "/member-addition/preview",
  config + "/member-addition/apply",
  config + "/baselines",
  project + "/baselines/:baselineId/release",
]);

/** Match the router's resolved pattern, including its method and slash normalization. */
export function dtsProcessLane(method: HttpMethod, pattern?: string, cachedOnly?: string | string[]) {
  if (method === "GET" && pattern === config + "/member-addition/progress") return "progress";
  if (method === "GET" && pattern === config + "/release-readiness") return cachedOnly === "1" ? "cache" : "work";
  if (method === "POST" && pattern && operations.has(pattern)) return "work";
}

type Lane = NonNullable<ReturnType<typeof dtsProcessLane>>;
export type DtsRequest = { id: number; request: RouteRequest };
export type DtsReply = { id: number } & (
  | { status: number; json: string; headers?: Record<string, string> }
  | { error: { code: ApiErrorCode; message: string; details: Record<string, unknown> } }
);

type Job = {
  lane: Lane;
  request: RouteRequest;
  resolve: (response: RouteResponse) => void;
  reject: (error: ApiError) => void;
  cancel: () => void;
};

const unavailable = () => new ApiError("INTERNAL_ERROR", "设备树处理进程已中断。写入结果需刷新确认。");
const busy = () => new ApiError("RATE_LIMITED", "设备树任务繁忙，请稍后重试。");

/**
 * One persistent child keeps validation cache and progress together. The API
 * owns admission and HTTP metrics. Only queued work is cancellable. Never replay
 * a dispatched request after losing the channel, as COMMIT may have succeeded.
 */
export function createDtsProcess(start: () => ChildProcess = () =>
  fork(new URL("../../dtsWorker.ts", import.meta.url), [], { serialization: "advanced" })) {
  let child: ChildProcess | undefined;
  let nextId = 0;
  const running = new Map<number, Job>();
  const waiting: Job[] = [];
  let closing = false;
  let drained: (() => void) | undefined;

  function lost(worker: ChildProcess) {
    if (worker !== child) return;
    child = undefined;
    for (const job of [...running.values(), ...waiting]) {
      job.request.signal?.removeEventListener("abort", job.cancel);
      job.reject(unavailable());
    }
    running.clear();
    waiting.length = 0;
    drained?.();
  }

  function finish(id: number, reply?: DtsReply) {
    const job = running.get(id);
    if (!job) return;
    running.delete(id);
    if (!reply) job.reject(unavailable());
    else if ("error" in reply) {
      const { code, message, details } = reply.error;
      job.reject(new ApiError(code, message, details));
    } else {
      job.resolve({ status: reply.status, text: reply.json, contentType: "application/json", headers: reply.headers });
    }
    if (job.lane === "work" && waiting.length) dispatch(waiting.shift()!);
    if (!running.size) drained?.();
  }

  function launch() {
    const worker = start();
    worker.once("exit", () => lost(worker));
    worker.once("disconnect", () => lost(worker));
    worker.on("error", () => {
      lost(worker);
      if (worker.connected) worker.disconnect();
    });
    worker.on("message", (reply: DtsReply) => {
      if (worker === child) finish(reply.id, reply);
    });
    return worker;
  }

  function dispatch(job: Job) {
    const { signal, headers, ...rest } = job.request;
    signal?.removeEventListener("abort", job.cancel);
    const id = ++nextId;
    // IPC correlation is independent of the caller-controlled X-Request-Id.
    const message: DtsRequest = { id, request: { ...rest, params: {}, headers: {
      authorization: headers.authorization,
      "x-request-id": headers["x-request-id"],
      "x-wiseeff-cached-only": headers["x-wiseeff-cached-only"],
    } } };
    running.set(id, job);
    try {
      const worker = child ??= launch();
      worker.send(message, (error) => { if (error) finish(id); });
    } catch {
      finish(id);
    }
  }

  return {
    run(lane: Lane, request: RouteRequest) {
      return new Promise<RouteResponse>((resolve, reject) => {
        if (closing) return reject(unavailable());
        const job: Job = { lane, request, resolve, reject, cancel() {
          const index = waiting.indexOf(job);
          if (index >= 0) waiting.splice(index, 1);
          reject(new ApiError("CONFLICT", "请求已取消。"));
        } };
        if (request.signal?.aborted) return job.cancel();
        const active = [...running.values()].filter(current => current.lane === lane).length;
        // Read-only progress and cache probes never wait behind a compiler.
        if (lane !== "work") return active < (lane === "progress" ? 8 : 2) ? dispatch(job) : reject(busy());
        if (active < 2) return dispatch(job);
        if (waiting.length >= 6) return reject(busy());
        waiting.push(job);
        request.signal?.addEventListener("abort", job.cancel, { once: true });
      });
    },
    async close() {
      closing = true;
      if (running.size) await new Promise<void>((resolve) => { drained = resolve; });
      if (child?.connected) child.disconnect();
    }
  };
}
