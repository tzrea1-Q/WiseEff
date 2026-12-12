import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { createDtsProcess, dtsProcessLane, type DtsRequest } from "./dtsProcess";
import type { RouteRequest } from "./router";

const base = "/api/v1/projects/:projectId/config-sets/:configSetId";
const request: RouteRequest = {
  method: "GET", path: "/api/v1/projects/p/config-sets/c/release-readiness",
  params: {}, query: { organizationId: "org" }, requestId: "shared-request-id",
  headers: { authorization: "Bearer user", "x-request-id": "shared-request-id", "x-wiseeff-cached-only": "1",
    "x-wiseeff-user": "untrusted", cookie: "other" }, body: undefined,
};

function channel() {
  const sent: DtsRequest[] = [];
  const fake = Object.assign(new EventEmitter(), {
    connected: true, disconnect: vi.fn(), send: (message: DtsRequest) => sent.push(message)
  });
  const done = (index: number) => fake.emit("message", { id: sent[index]!.id, status: 200, json: String(index) });
  return { sent, fake, done, start: () => fake as unknown as ChildProcess };
}

describe("isolated DTS requests", () => {
  it("uses exact registered patterns and methods only", () => {
    for (const path of ["/member-addition/preview", "/member-addition/apply", "/baselines"]) {
      expect(dtsProcessLane("POST", base + path)).toBe("work");
      expect(dtsProcessLane("GET", base + path)).toBeUndefined();
    }
    expect(dtsProcessLane("POST", "/api/v1/projects/:projectId/baselines/:baselineId/release")).toBe("work");
    expect(dtsProcessLane("GET", base + "/release-readiness")).toBe("work");
    expect(dtsProcessLane("GET", base + "/release-readiness", "1")).toBe("cache");
    expect(dtsProcessLane("GET", base + "/release-readiness", ["1", "1"])).toBe("work");
    expect(dtsProcessLane("POST", base + "/member-addition/apply", "1")).toBe("work");
    expect(dtsProcessLane("GET", base + "/member-addition/progress")).toBe("progress");
    expect(dtsProcessLane("POST", base + "/member-addition/intents")).toBeUndefined();
    expect(dtsProcessLane("GET", undefined)).toBeUndefined();
  });

  it("keeps cache-only lookups bounded separately from expensive requests", async () => {
    const { start, done, sent } = channel();
    const worker = createDtsProcess(start);
    const heavy = [worker.run("work", request), worker.run("work", request)];
    const probes = [worker.run("cache", request), worker.run("cache", request)];
    expect(sent).toHaveLength(4);
    await expect(worker.run("cache", request)).rejects.toMatchObject({ status: 429 });
    done(3);
    done(2);
    await Promise.all(probes);
    done(1);
    done(0);
    await Promise.all(heavy);
    await worker.close();
  });

  it("bounds work, bypasses the queue for progress, and correlates duplicate request IDs privately", async () => {
    const { sent, start, done, fake } = channel();
    const worker = createDtsProcess(start);
    const jobs = Array.from({ length: 8 }, () => worker.run("work", request));
    expect(sent).toHaveLength(2);
    await expect(worker.run("work", request)).rejects.toMatchObject({ status: 429 });
    const poll = worker.run("progress", request);
    expect(sent).toHaveLength(3);
    expect(sent[0]!.request.headers).toEqual({ authorization: "Bearer user", "x-request-id": "shared-request-id",
      "x-wiseeff-cached-only": "1" });
    expect(sent[0]!.request.query.organizationId).toBe("org");
    done(2);
    expect(await poll).toMatchObject({ text: "2" });
    expect(sent).toHaveLength(3);
    const closed = worker.close();
    expect(fake.disconnect).not.toHaveBeenCalled();
    done(1);
    done(0);
    for (let i = 3; i < 9; i++) done(i);
    expect((await Promise.all(jobs)).map(reply => "text" in reply && reply.text)).toEqual(["0", "1", "3", "4", "5", "6", "7", "8"]);
    await closed;
    expect(fake.disconnect).toHaveBeenCalledOnce();
  });

  it("drops cancelled queued work and does not replay writes after worker failure", async () => {
    const first = channel(), second = channel();
    const start = vi.fn(first.start).mockImplementationOnce(first.start).mockImplementationOnce(second.start);
    const worker = createDtsProcess(start);
    const dispatched = [worker.run("work", { ...request, method: "POST" }), worker.run("work", request)];
    const controller = new AbortController();
    const queued = worker.run("work", { ...request, signal: controller.signal });
    controller.abort();
    await expect(queued).rejects.toMatchObject({ status: 409 });
    first.done(1);
    await dispatched[1];
    expect(first.sent).toHaveLength(2);
    first.fake.emit("exit", 1);
    await expect(dispatched[0]).rejects.toMatchObject({ status: 500 });
    expect(start).toHaveBeenCalledOnce();
    const next = worker.run("work", request);
    second.done(0);
    expect(await next).toMatchObject({ status: 200 });
    expect(second.sent).toHaveLength(1);
    await worker.close();
  });
});
