import { describe, expect, it, vi } from "vitest";
import { createApiClient, invalidatePendingReads, WiseEffApiError } from "./apiClient";
import { createDtsStructuredClient } from "./dtsStructuredClient";

function setup() {
  const requests: { url: string; init?: RequestInit; finish: (body: unknown, status?: number) => void }[] = [];
  const fetchImpl = vi.fn<typeof fetch>((input, init) => new Promise<Response>(resolve => {
    requests.push({ url: String(input), init, finish: (body, status = 200) => resolve(new Response(JSON.stringify(body), { status })) });
  }));
  return { requests, fetchImpl, client: createApiClient({ baseUrl: "", fetchImpl }) };
}
const projects = "/api/v1/projects";

describe("in-flight parameter list reads", () => {
  it("coalesces a burst until the response body is read, gives each caller independent DTOs and reloads after settlement", async () => {
    const { client, requests } = setup();
    const dts = createDtsStructuredClient(client);
    const results = Promise.all(Array.from({ length: 100 }, () => dts.listBaselines("a/b", "primary")));
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0].url).toBe("/api/v1/projects/a%2Fb/config-sets/primary/baselines");
    requests[0].finish({ items: [{ id: "v1" }] });
    const lists = await results;
    expect(lists).toHaveLength(100);
    expect(lists[1]).toEqual([{ id: "v1" }]);
    expect(lists[0][0]).not.toBe(lists[1][0]);
    const next = dts.listBaselines("a/b", "primary");
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    requests[1].finish({ items: [] });
    expect(await next).toEqual([]);
  });

  it("isolates client, target, session, token and caller-specific headers", async () => {
    const { requests, fetchImpl } = setup();
    const first = new AbortController();
    let session = first;
    let token = "one";
    const make = (organizationId: string) => createApiClient({ baseUrl: "", organizationId, fetchImpl,
      getAuthorization: () => ({ value: token, readSignal: session.signal }) });
    const client = make("a");
    const work = [client.get(projects), make("a").get(projects), make("b").get(projects),
      client.get(projects, { headers: { "X-Request-Id": "independent" } })];
    await vi.waitFor(() => expect(requests).toHaveLength(4));
    session = new AbortController();
    work.push(client.get(projects));
    await vi.waitFor(() => expect(requests).toHaveLength(5));
    token = "two";
    work.push(client.get(projects));
    await vi.waitFor(() => expect(requests).toHaveLength(6));
    expect(requests[2].url).toBe(projects + "?organizationId=b");
    requests.forEach((request, index) => request.finish({ index }));
    expect(await Promise.all(work)).toEqual(work.map((_, index) => ({ index })));
  });

  it("only aborts the transport after the last subscriber leaves and does not evict a replacement", async () => {
    const { client, requests } = setup();
    const a = new AbortController(), b = new AbortController();
    const first = client.get(projects, { signal: a.signal });
    const second = client.get(projects, { signal: b.signal });
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    a.abort();
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    expect(requests[0].init?.signal?.aborted).toBe(false);
    b.abort();
    await expect(second).rejects.toMatchObject({ name: "AbortError" });
    expect(requests[0].init?.signal?.aborted).toBe(true);
    const replacement = client.get(projects);
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    requests[0].finish("stale");
    await new Promise(resolve => setTimeout(resolve, 0));
    const peer = client.get(projects);
    requests[1].finish("fresh");
    expect(await Promise.all([replacement, peer])).toEqual(["fresh", "fresh"]);
    expect(requests).toHaveLength(2);
  });

  it("separates old and refreshed grants even for the same client and bearer", async () => {
    const { fetchImpl, requests } = setup();
    const client = createApiClient({ baseUrl: "", authorization: "Bearer unchanged", fetchImpl });
    const before = client.get(projects);
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    invalidatePendingReads(client);
    const after = client.get(projects);
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    requests[1].finish([]);
    requests[0].finish(["revoked"]);
    expect(await after).toEqual([]);
    expect(await before).toEqual(["revoked"]);
  });

  it("never joins a read started before or during a write", async () => {
    const { client, requests } = setup();
    const before = client.get(projects);
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    const save = client.post(projects, {});
    const during = client.get(projects);
    await vi.waitFor(() => expect(requests).toHaveLength(3));
    requests[1].finish("saved");
    await save;
    const after = client.get(projects);
    await vi.waitFor(() => expect(requests).toHaveLength(4));
    requests[3].finish("after");
    requests[2].finish("during");
    requests[0].finish("before");
    expect(await Promise.all([before, during, after])).toEqual(["before", "during", "after"]);
  });

  it("never shares downloads, gates, writes, or arbitrary URLs and never reuses a failure", async () => {
    const { client, requests } = setup();
    const gate = projects + "/p/config-sets/c/release-readiness";
    const separate = Promise.all([1, 2].flatMap(() => [
      client.get(gate), client.get("/api/v1/me"), client.raw(projects, { method: "GET" }),
      client.post(projects, {}), client.get("https://objects.example/file")
    ]));
    await vi.waitFor(() => expect(requests).toHaveLength(10));
    requests.forEach(request => request.finish({}));
    await separate;
    const failed = Promise.allSettled([client.get(projects), client.get(projects)]);
    await vi.waitFor(() => expect(requests).toHaveLength(11));
    requests[10].finish({ error: { code: "OFFLINE" } }, 503);
    for (const outcome of await failed) expect(outcome).toMatchObject({ status: "rejected", reason: expect.any(WiseEffApiError) });
    const retry = client.get(projects);
    await vi.waitFor(() => expect(requests).toHaveLength(12));
    requests[11].finish("ok");
    expect(await retry).toBe("ok");
  });
});
