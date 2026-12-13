import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { buildWiseEffRouter, serverAuthFromEnv } from "./app";
import { loadServerEnv } from "./config/env";
import { hashLocalSessionToken } from "./modules/auth/localAccountCredentials";
import { createLocalObjectStore } from "./modules/logs/objectStore";
import { ensureLocalPostCutoverIdentity } from "./modules/parameter-topology/localPostCutover";
import { createPostgresDatabase } from "./shared/database/client";
import { createDtsProcess } from "./shared/http/dtsProcess";
import type { RouteRequest } from "./shared/http/router";
import { createEphemeralTestDatabase, isTestDatabaseAvailable } from "./testing/testDatabase";

const databaseAvailable = await isTestDatabaseAvailable();

async function workerFixture() {
  const lane = await createEphemeralTestDatabase("dts-ipc");
  const db = createPostgresDatabase(lane.url);
  const directory = await mkdtemp(join(tmpdir(), "wiseeff-dts-ipc-"));
  const environment = {
    NODE_ENV: "test", AUTH_MODE: "production", AUTH_PROVIDER: "local", WISEEFF_API_PROCESS: "1",
    DATABASE_URL: lane.url, OBJECT_STORE_ROOT: directory, PATH: process.env.PATH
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

  async function close() {
    const exited = worker?.exitCode === null && worker.signalCode === null ? once(worker, "exit") : undefined;
    await dtsProcess.close();
    await exited;
    await db.close();
    await lane.drop();
    await rm(directory, { recursive: true, force: true });
  }

  try {
    await db.query("insert into organizations(id,name) values ('ipc-org','ipc-org')");
    await db.query("insert into users(id,organization_id,name,title,is_active) values ('ipc-user','ipc-org','IPC','Test',true)");
    await db.query("insert into user_role_bindings(id,user_id,organization_id,role_id) values ('ipc-user','ipc-user','ipc-org','admin')");
    await db.query(`insert into auth_sessions(id,user_id,organization_id,token_hash,expires_at)
      values ('ipc','ipc-user','ipc-org',$1,now()+interval '1 hour')`, [hashLocalSessionToken(token)]);
    return { db, directory, request, poll, router, dtsProcess, worker: () => worker, close };
  } catch (error) {
    await close();
    throw error;
  }
}

it.skipIf(!databaseAvailable)("a DB-blocked worker keeps session reads live and checks authorization inside the isolated process", async () => {
  const { db, request, poll, router, dtsProcess, worker, close } = await workerFixture();
  try {
    await expect(router.handle({ ...request, headers: {} })).rejects.toMatchObject({ status: 401 });
    expect(worker()).toBeUndefined();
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
    await close();
  }
}, 60_000);

it.skipIf(!databaseAvailable)("checks empty and populated projects on first use of a post-cutover DTS worker", async () => {
  const { db, directory, request, router, worker, close } = await workerFixture();
  try {
    await ensureLocalPostCutoverIdentity(db);
    await db.query(`insert into projects(id, organization_id, name, code, status) values
      ('empty','ipc-org','Empty','EMPTY','initialized'), ('existing','ipc-org','Existing','EXISTING','initialized')`);
    await db.query(`insert into dts_config_set(id, organization_id, project_id, name) values
      ('empty','ipc-org','empty','Empty'), ('existing','ipc-org','existing','Existing')`);
    // A JSON member exercises a real source read without requiring a native DTS compiler.
    const file = await createLocalObjectStore(directory).put({
      organizationId: "ipc-org", fileName: "config.json", contentType: "application/json", bytes: Buffer.from("{}")
    });
    await db.query(`insert into project_parameter_files(id,organization_id,project_id,file_name,format,config_set_id,config_set_role)
      values ('file','ipc-org','existing','config.json','json','existing','base')`);
    await db.query(`insert into project_parameter_file_versions(id,file_id,version_number,storage_key,checksum,size_bytes,origin)
      values ('version','file',1,$1,$2,$3,'upload')`, [file.storageKey, file.checksumSha256, file.fileSizeBytes]);
    await db.query("update project_parameter_files set current_version_id='version' where id='file'");

    async function check(project: string) {
      const response = await router.handle({ ...request, requestId: randomUUID(),
        path: `/api/v1/projects/${project}/config-sets/${project}/release-readiness` });
      expect(response.status).toBe(200);
      if (!("text" in response)) throw new Error("Expected a response from the isolated worker");
      return JSON.parse(response.text).item;
    }
    expect(worker()).toBeUndefined();
    const [empty, existing] = await Promise.all([check("empty"), check("existing")]);
    expect(worker()?.pid).toBeDefined();
    expect(empty).toMatchObject({ available: true, level: "blocked", canCreateBaseline: false, canRelease: false,
      blockers: expect.arrayContaining([expect.objectContaining({ code: "missing-primary-version" })]) });
    expect(existing).toMatchObject({ available: true, level: "ready", canCreateBaseline: true, canRelease: true, blockers: [] });
  } finally {
    await close();
  }
}, 60_000);
