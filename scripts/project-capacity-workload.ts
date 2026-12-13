import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createWiseEffServerFromEnv } from "../server/app";
import { loadServerEnv } from "../server/config/env";
import { hashLocalSessionToken } from "../server/modules/auth/localAccountCredentials";
import type { ObjectStore } from "../server/modules/logs/objectStore";
import { createPostgresDatabase, getRootPostgresPool, type Database } from "../server/shared/database/client";

type Target = { projectId: string; configSetId: string };
type Sample = { ms: number; bytes: number; error?: string };
type Page = {
  item: { total: number; bindings: { id: string }[]; tree: { revisionId: string; projectId: string } };
};
type List = {
  totalCount: number;
  items: {
    configurationSummary?: { configuredProjectCount: number; configuredInstanceCount: number } | null;
    usageSummary: { projectCount: number; currentValueCount: number };
  }[];
};

function summarize(samples: Sample[]) {
  const sorted = samples.map((s) => s.ms).sort((a, b) => a - b);
  const quantile = (p: number) => sorted[Math.ceil(sorted.length * p) - 1];
  return {
    count: samples.length,
    failures: samples.filter((s) => s.error).length,
    p50: quantile(0.5),
    p95: quantile(0.95),
    p99: quantile(0.99),
    maxBytes: Math.max(...samples.map((s) => s.bytes)),
  };
}

// Called only from the disposable fixture. Readers and writers use different local sessions.
export async function measureProjectCapacity(
  db: Database,
  apiUrl: string,
  objectStore: ObjectStore,
  targets: Target[],
  definitions: string,
  organizationId: string,
) {
  const tokens = Array.from({ length: 32 }, () => randomUUID());
  for (const token of tokens) {
    const id = randomUUID();
    await db.query(
      "insert into users(id,organization_id,name,title,is_active) values ($1,$2,$1,'Benchmark',true)",
      [id, organizationId],
    );
    await db.query(
      "insert into user_role_bindings(id,user_id,organization_id,role_id) values ($1,$1,$2,'admin')",
      [id, organizationId],
    );
    await db.query(
      `insert into auth_sessions(id,user_id,organization_id,token_hash,expires_at)
      values ($1,$1,$2,$3,now()+interval '2 hours')`,
      [id, organizationId, hashLocalSessionToken(token)],
    );
  }
  const api = createPostgresDatabase(apiUrl, { pool: { connectionTimeoutMillis: 10000 } });
  const sessionProbeDb = createPostgresDatabase(apiUrl, {
    pool: { max: 2, connectionTimeoutMillis: 1000, lock_timeout: 500, statement_timeout: 2000 },
  });
  const env = loadServerEnv({
    NODE_ENV: "test",
    AUTH_MODE: "production",
    AUTH_PROVIDER: "local",
    DATABASE_URL: apiUrl,
  });
  let reads = 0;
  const trackedStore: ObjectStore = {
    ...objectStore,
    get(key) {
      reads++;
      return objectStore.get(key);
    },
    getBounded: objectStore.getBounded
      ? (key, max) => {
          reads++;
          return objectStore.getBounded!(key, max);
        }
      : undefined,
    getStream: objectStore.getStream
      ? (key, range) => {
          reads++;
          return objectStore.getStream!(key, range);
        }
      : undefined,
  };
  const server = createWiseEffServerFromEnv({ db: api, sessionProbeDb, objectStore: trackedStore, env });
  const pool = getRootPostgresPool(api)!;
  let failures = 0;
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert(address && typeof address !== "string");
    const base = "http://127.0.0.1:" + address.port;
    const page = (t: Target) =>
      `/api/v2/projects/${t.projectId}/config-sets/${t.configSetId}/revisions/current/managed-page?limit=200`;
    for (const [stage, readers] of [1, 10, 30].entries()) {
      const samples = new Map<string, Sample[]>();
      const start = performance.now();
      reads = 0;
      let peakQueue = 0,
        peakRssMiB = 0,
        peakLockWaiters = 0;
      let pending: Promise<void> | undefined;
      let probeError: unknown;
      const observe = async () => {
        const result = await db.query<{ waiting: number }>(
          "select count(*)::int as waiting from pg_stat_activity where datname=current_database() and wait_event_type='Lock'",
        );
        peakLockWaiters = Math.max(peakLockWaiters, result.rows[0]!.waiting);
      };
      const timer = setInterval(() => {
        peakQueue = Math.max(peakQueue, pool.waitingCount);
        peakRssMiB = Math.max(peakRssMiB, Math.round(process.memoryUsage().rss / 1048576));
        if (!pending)
          pending = observe()
            .catch((e) => {
              probeError = e;
            })
            .finally(() => {
              pending = undefined;
            });
      }, 100);
      async function call<T>(
        index: number,
        label: string,
        path: string,
        verify: (data: T) => void,
        body?: object,
      ) {
        const begun = performance.now();
        const sample: Sample = { ms: 0, bytes: 0 };
        try {
          const response = await fetch(base + path, {
            method: body ? "POST" : "GET",
            headers: { Authorization: "Bearer " + tokens[index], "Content-Type": "application/json" },
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(120000),
          });
          const text = await response.text();
          sample.bytes = Buffer.byteLength(text);
          if (!response.ok) throw Error("HTTP " + response.status + " " + text.slice(0, 150));
          const result: T = JSON.parse(text);
          verify(result);
          return result;
        } catch (e) {
          failures++;
          sample.error = String(e).slice(0, 200);
          return null;
        } finally {
          sample.ms = Math.round(performance.now() - begun);
          if (!samples.has(label)) samples.set(label, []);
          samples.get(label)!.push(sample);
        }
      }
      const read = async (index: number) => {
        for (let i = 0; i < Math.max(2, Math.ceil(20 / readers)); i++) {
          const target = targets[(stage * 20 + index + i * readers) % targets.length]!;
          const actions = [
            () => call(index, "me", "/api/v1/me", () => {}),
            () =>
              call<Page>(index, "page", page(target), ({ item }) => {
                assert.equal(item.tree.projectId, target.projectId);
                assert.equal(item.total, 3000);
                assert.equal(new Set(item.bindings.map((b) => b.id)).size, 200);
                assert(item.tree.revisionId);
              }),
            () =>
              call<List>(index, "catalog", definitions, ({ totalCount, items }) => {
                assert.equal(totalCount, 10000);
                assert.equal(items.length, 50);
                if (targets.length === 100)
                  for (const { usageSummary, configurationSummary } of items) {
                    assert.equal(usageSummary.projectCount, 30);
                    assert.equal(usageSummary.currentValueCount, 30);
                    if (configurationSummary !== undefined)
                      assert.deepEqual(configurationSummary, {
                        configuredProjectCount: 30,
                        configuredInstanceCount: 30,
                      });
                  }
              }),
          ];
          for (let j = 0; j < actions.length; j++) await actions[(index + j) % actions.length]!();
        }
      };
      const write = async (index: number) => {
        const target = targets[(stage * 20 + index) % targets.length]!;
        const config = `/api/v1/projects/${target.projectId}/config-sets/${target.configSetId}`;
        const ready = await call<{ item: { gateToken: string; canCreateBaseline: boolean } }>(
          30 + index,
          "readiness",
          config + "/release-readiness",
          ({ item }) => assert(item.canCreateBaseline),
        );
        if (ready)
          await call<{ item: { id: string } }>(
            30 + index,
            "baseline",
            config + "/baselines",
            ({ item }) => assert(item.id),
            { name: "Capacity " + randomUUID(), gateToken: ready.item.gateToken },
          );
      };
      try {
        await Promise.all([
          ...Array.from({ length: Math.min(targets.length, 2) }, (_, i) => write(i)),
          ...Array.from({ length: readers }, (_, i) => read(i)),
        ]);
      } finally {
        clearInterval(timer);
        await pending;
      }
      if (probeError) throw probeError;
      for (const [operation, values] of samples)
        console.log(
          JSON.stringify({
            event: "mixed-load",
            readers,
            operation,
            ...summarize(values),
            firstError: values.find((v) => v.error)?.error,
          }),
        );
      console.log(
        JSON.stringify({
          event: "mixed-stage",
          readers,
          elapsedMs: Math.round(performance.now() - start),
          peakQueue,
          remaining: pool.waitingCount,
          peakRssMiB,
          peakLockWaiters,
          objectReads: reads,
        }),
      );
    }
    assert.equal(failures, 0, "Combined run had request or correctness failures");
  } finally {
    server.close();
    await Promise.all([api.close(), sessionProbeDb.close()]);
  }
}
