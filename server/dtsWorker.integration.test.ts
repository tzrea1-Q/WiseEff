import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { expect, it, vi } from "vitest";
import { buildWiseEffRouter, serverAuthFromEnv } from "./app";
import { loadServerEnv } from "./config/env";
import { hashLocalSessionToken } from "./modules/auth/localAccountCredentials";
import { createPostgresDatabase } from "./shared/database/client";
import { createDtsProcess } from "./shared/http/dtsProcess";
import type { RouteRequest } from "./shared/http/router";
import { createEphemeralTestDatabase, isTestDatabaseAvailable } from "./testing/testDatabase";

it.skipIf(!await isTestDatabaseAvailable())("a DB-blocked worker keeps session reads live and checks authorization inside the isolated process", async () => {
  const lane = await createEphemeralTestDatabase("dts-ipc");
  const db = createPostgresDatabase(lane.url);
  const environment = {
    NODE_ENV: "test", AUTH_MODE: "production", AUTH_PROVIDER: "local", WISEEFF_API_PROCESS: "1",
    DATABASE_URL: lane.url, PATH: process.env.PATH
  };
  const env = loadServerEnv(environment);
  let worker: ChildProcess | undefined;
  const dtsProcess = createDtsProcess(() => {
    worker = fork(new URL("./dtsWorker.ts", import.meta.url), [], {
      env: environment, serialization: "advanced", execArgv: ["--import", "tsx"]
    });
    return worker;
  });
  const token = randomUUID(), requestId = randomUUID();
  const { router } = buildWiseEffRouter({ db, dtsProcess, env, auth: serverAuthFromEnv(env) });
  const base = "/api/v1/projects/test/config-sets/test";
  const request: RouteRequest = { path: base + "/release-readiness", method: "GET", params: {}, query: {},
    requestId, headers: { authorization: "Bearer " + token }, body: undefined };
  const poll = { ...request, path: base + "/member-addition/progress", query: { progressId: requestId } };

  try {
    await db.query("insert into organizations(id,name) values ('ipc-org','ipc-org')");
    await db.query("insert into users(id,organization_id,name,title,is_active) values ('ipc-user','ipc-org','IPC','Test',true)");
    await db.query("insert into user_role_bindings(id,user_id,organization_id,role_id) values ('ipc-user','ipc-user','ipc-org','admin')");
    await db.query(`insert into auth_sessions(id,user_id,organization_id,token_hash,expires_at)
      values ('ipc','ipc-user','ipc-org',$1,now()+interval '1 hour')`, [hashLocalSessionToken(token)]);
    await expect(router.handle({ ...request, headers: {} })).rejects.toMatchObject({ status: 401 });
    expect(worker).toBeUndefined();
    // Exercise the child trust boundary directly as well as through API admission.
    await expect(dtsProcess.run("progress", { ...poll, headers: {} })).rejects.toMatchObject({ status: 401 });
    await expect(dtsProcess.run("work", { ...request, path: "/api/v1/me" })).rejects.toMatchObject({ status: 404 });
    await expect(dtsProcess.run("progress", { ...poll, query: { ...poll.query, organizationId: "other" } }))
      .rejects.toMatchObject({ status: 403 });

    let readiness: Promise<unknown> | undefined;
    await db.transaction(async tx => {
      await tx.query("lock table dts_config_set in access exclusive mode");
      readiness = router.handle(request).catch(error => error);
      await vi.waitFor(async () => {
        const blocked = await db.query(`select 1 from pg_stat_activity where datname=current_database()
          and application_name='wiseeff-dts' and wait_event_type='Lock'`);
        expect(blocked.rows).toHaveLength(1);
      }, { timeout: 5000 });
      expect(await router.handle({ ...request, path: "/api/v1/me" })).toMatchObject({ status: 200, body: { user: { id: "ipc-user" } } });
      const progress = await router.handle(poll);
      expect(progress).toMatchObject({ status: 200, headers: { "Cache-Control": "no-store" } });
      expect("text" in progress && JSON.parse(progress.text)).toMatchObject({ item: { stage: "checks" } });
    });
    expect(await readiness).toMatchObject({ status: 404, details: { configSetId: "test" } });
    expect(await router.handle(poll)).toMatchObject({ status: 200, text: '{"item":null}' });
    await db.query("update auth_sessions set revoked_at=now() where id='ipc'");
    await expect(dtsProcess.run("progress", poll)).rejects.toMatchObject({ status: 401 });
  } finally {
    const exited = worker?.exitCode === null && worker.signalCode === null ? once(worker, "exit") : undefined;
    await dtsProcess.close();
    await exited;
    await db.close();
    await lane.drop();
  }
}, 60_000);
