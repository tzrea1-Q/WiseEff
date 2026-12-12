import { expect, it, vi } from "vitest";
import { createWiseEffServer, createWiseEffServerFromEnv } from "./app";
import { loadServerEnv } from "./config/env";
import { hashLocalSessionToken } from "./modules/auth/localAccountCredentials";
import { createPostgresDatabase, type Database } from "./shared/database/client";
import { requestJson } from "./test/testClient";
import { createEphemeralTestDatabase } from "./testing/testDatabase";

it("serves /me independently of business pool saturation and distinguishes lock timeout from revocation", async () => {
  const database = await createEphemeralTestDatabase("sessionprobe");
  const db = createPostgresDatabase(database.url, { pool: { max: 1, connectionTimeoutMillis: 1_000 } });
  const sessionProbeDb = createPostgresDatabase(database.url, { pool: { max: 2, lock_timeout: 100 } });
  try {
    const env = loadServerEnv({ NODE_ENV: "test", AUTH_MODE: "production", AUTH_PROVIDER: "local", DATABASE_URL: database.url });
    const server = createWiseEffServerFromEnv({ db, sessionProbeDb, env });
    const probe = () => requestJson(server, "/api/v1/me", { headers: { authorization: "Bearer probe-session" } });
    await db.query("insert into organizations(id,name) values ('probe-org','Probe')");
    await db.query("insert into users(id,organization_id,name,title,is_active) values ('probe-user','probe-org','User','Admin',true)");
    await db.query("insert into user_role_bindings(id,user_id,organization_id,role_id) values ('probe-role','probe-user','probe-org','admin')");
    await db.query(`insert into auth_sessions(id,user_id,organization_id,token_hash,expires_at)
      values ('probe-id','probe-user','probe-org',$1,now()+interval '1 hour')`, [hashLocalSessionToken("probe-session")]);
    await db.transaction(async tx => {
      expect((await probe()).status).toBe(200);
      await tx.query("select id from auth_sessions where id='probe-id' for update");
      expect(await probe()).toMatchObject({ status: 503, body: { error: { code: "SERVICE_UNAVAILABLE" } } });
    });
    expect((await probe()).status).toBe(200);
    await db.query("update auth_sessions set revoked_at=now() where id='probe-id'");
    expect((await probe()).status).toBe(401);
  } finally {
    await Promise.all([db.close(), sessionProbeDb.close()]);
    await database.drop();
  }
});

it("rejects concurrent source imports before buffering and returns capacity on error", async () => {
  const db: Database = {
    query: async () => ({ rows: [], rowCount: 0 }),
    transaction: fn => fn(db)
  };
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const verify = vi.fn(async () => {
    await held;
    throw new Error("Invalid credential.");
  });
  const server = createWiseEffServer({ db, auth: { mode: "production", verifier: { verify } } });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No test port.");
    const base = `http://127.0.0.1:${address.port}`;
    const post = (path: string, body = "{}") => fetch(base + path, { method: "POST", body,
      headers: { "Content-Type": "application/json" } });
    const active = [post("/api/v1/projects/a/config-set-import/apply"), post("/api/v1/projects/b/config-set-import/preview")];
    await vi.waitFor(() => expect(verify).toHaveBeenCalledTimes(2));
    expect((await post("/api/v2//shared-dtsi/", "{")).status).toBe(429);
    expect((await fetch(base + "/health/live")).status).toBe(200);
    release();
    expect((await Promise.all(active)).map(reply => reply.status)).toEqual([401, 401]);
    for (let i = 0; i < 3; i++) expect((await post("/api/v2/shared-dtsi", "{")).status).toBe(400);
  } finally {
    release();
    server.closeAllConnections();
    server.close();
  }
});
