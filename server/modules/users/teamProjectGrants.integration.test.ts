import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createWiseEffServer } from "../../app";
import { requestJson } from "../../test/testClient";
import { createEphemeralTestDatabase } from "../../testing/testDatabase";
import { createPostgresDatabase, type RootDatabase } from "../../shared/database/client";
import { getAuthContext } from "../auth/repository";
import { canEditCriticalParameters, canEditParameters, canMergeParameters, canReviewParameterStage } from "../parameter-kernel/policy";
import type { ProjectMemberDto } from "../projects/members";

describe("explicit team project grants use the single-member HTTP authority", () => {
  let db: RootDatabase, ephemeral: Awaited<ReturnType<typeof createEphemeralTestDatabase>>;
  beforeEach(async () => {
    ephemeral = await createEphemeralTestDatabase("teamgrants"); db = createPostgresDatabase(ephemeral.url);
    await db.query("insert into organizations(id,name) values('bulk-home','Home'),('bulk-target','Target')");
    await db.query(`insert into users(id,organization_id,name,title,is_active) values
      ('bulk-platform','bulk-home','Platform','Administrator',true),('bulk-foreign','bulk-home','Foreign','Engineer',true),
      ('bulk-alice','bulk-target','Alice','Engineer',true),('bulk-bob','bulk-target','Bob','Engineer',true),('bulk-inactive','bulk-target','Inactive','Engineer',false)`);
    await db.query("insert into user_role_bindings(id,user_id,organization_id,role_id) values('bulk-platform-role','bulk-platform','bulk-home','platform-admin'),('bulk-alice-role','bulk-alice','bulk-target','software-user'),('bulk-bob-role','bulk-bob','bulk-target','guest')");
    await db.query("insert into projects(id,organization_id,name,code) values('bulk-project','bulk-target','Project','BULK')");
    await db.query("insert into project_members(organization_id,project_id,user_id,roles) values('bulk-target','bulk-project','bulk-alice',array['hardware-user'])");
  });
  afterEach(async () => { try { await db.close(); } finally { await ephemeral.drop(); } });
  async function api<T>(path: string, method = "GET", body?: unknown, actor = "bulk-platform") {
    const auth = await getAuthContext(db, actor);
    return requestJson<T>(createWiseEffServer({ db, env: { AUTH_PROVIDER: "hmac" }, auth: { mode: "production", verifier: { verify: async () => auth } } }), `${path}?organizationId=bulk-target`,
      { method, headers: { Authorization: "Bearer fixture" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  }
  const rosterPath = "/api/v1/projects/bulk-project/members";
  const none = { editAll: false, hardwareReview: false, software: "none" };
  const bobPath = rosterPath + "/bulk-bob";
  it("round-trips all twelve combinations without granting device access or cross-project permissions", async () => {
    let expectedPermissions = none;
    for (const editAll of [false, true]) for (const hardwareReview of [false, true]) for (const software of ["none", "merge", "review"]) {
      const permissions = { editAll, hardwareReview, software };
      const saved = await api<{ members: ProjectMemberDto[]; workflowRoles: string[] }>(bobPath, "PUT", { permissions, expectedPermissions });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      expect(saved.body.members.find(member => member.userId === "bulk-bob")?.roles ?? []).toEqual(editAll ? ["parameter-editor"] : []);
      expect(saved.body.workflowRoles).toEqual([
        ...(hardwareReview ? ["hardware-committer"] : []),
        ...(software === "review" ? ["software-committer"] : software === "merge" ? ["software-user"] : [])
      ]);
      const auth = await getAuthContext(db, "bulk-bob");
      if (!editAll && software === "merge" && !hardwareReview) {
        const workflow = await api<{ bindings: Array<{ userId: string; title: string }> }>("/api/v1/projects/bulk-project/workflow-role-bindings");
        expect(workflow.body.bindings).toContainEqual(expect.objectContaining({ userId: "bulk-bob", title: "Engineer" }));
      }
      expect(canEditParameters(auth, "bulk-project")).toBe(editAll);
      expect(canEditCriticalParameters(auth, "bulk-project")).toBe(editAll);
      expect(canReviewParameterStage(auth, "bulk-project", "hardware_review")).toBe(hardwareReview);
      expect(canReviewParameterStage(auth, "bulk-project", "software_review")).toBe(software === "review");
      expect(canMergeParameters(auth, "bulk-project")).toBe(software !== "none");
      expect(canEditCriticalParameters(auth, "another")).toBe(false);
      expect(canMergeParameters(auth, "another")).toBe(false);
      expect(auth.permissions.includes("parameter:edit")).toBe(editAll);
      expect(auth.permissions.includes("parameter:edit-critical")).toBe(editAll);
      expect(auth.permissions.filter(p => p.startsWith("debugging:") || p === "knowledge:edit" ||
        p === "logs:upload" || p === "logs:feedback")).toEqual([]);
      expect(auth.roles.filter(role => role.projectId === null)).toEqual([{ projectId: null, roleId: "guest" }]);
      expectedPermissions = permissions;
    }
  });
  it("rejects stale, invalid, inactive and foreign grants and rolls back editing on a workflow audit failure", async () => {
    const all = { editAll: true, hardwareReview: true, software: "review" };
    const change = { permissions: all, expectedPermissions: none };
    expect((await api(bobPath, "PUT", { ...change, permissions: { ...all, software: "admin" } })).status).toBe(400);
    expect((await api(bobPath, "PUT", { ...change, roles: [] })).status).toBe(400);
    expect((await api(bobPath, "PUT", change, "bulk-alice")).status).toBe(403);
    expect((await api(rosterPath + "/bulk-foreign", "PUT", change)).status).toBe(404);
    expect((await api(rosterPath + "/bulk-inactive", "PUT", change)).status).toBe(400);
    expect((await api(rosterPath + "/bulk-alice", "PUT", change)).status).toBe(409);
    await db.query(`create function reject_duty_audit() returns trigger language plpgsql as $$
      begin if new.kind='project-role-update' then raise exception 'audit failure'; end if; return new; end $$;
      create trigger test_duty_audit before insert on audit_events for each row execute function reject_duty_audit()`);
    expect((await api(bobPath, "PUT", change)).status).toBe(500);
    expect((await getAuthContext(db, "bulk-bob")).projectMemberships).toEqual([]);
    expect((await getAuthContext(db, "bulk-bob")).roles).toEqual([{ projectId: null, roleId: "guest" }]);
    expect((await db.query("select 1 from audit_events where kind='project-membership'")).rows).toEqual([]);
    await db.query("drop trigger test_duty_audit on audit_events");
    const racers = await Promise.all(["review", "merge"].map(software =>
      api(bobPath, "PUT", { ...change, permissions: { ...none, software } })));
    expect(racers.map(result => result.status).sort()).toEqual([200, 409]);
    expect((await api(bobPath, "PUT", change)).status).toBe(409);
    expect((await getAuthContext(db, "bulk-bob")).projectMemberships).toEqual([]);
  });
  it("keeps both existing software binding records intact when only editing changes", async () => {
    await db.query(`insert into user_role_bindings(id,user_id,organization_id,project_id,role_id) values
      ('dual-review','bulk-bob','bulk-target','bulk-project','software-committer'),
      ('dual-merge','bulk-bob','bulk-target','bulk-project','software-user')`);
    const review = { ...none, software: "review" };
    expect((await api(bobPath, "PUT", { expectedPermissions: review, permissions: { ...review, editAll: true } })).status).toBe(200);
    expect((await db.query("select id from user_role_bindings where user_id='bulk-bob' order by id")).rows)
      .toEqual([{ id: "bulk-bob-role" }, { id: "dual-merge" }, { id: "dual-review" }]);
  });
  it("persists concrete individual grants and keeps them unchanged after team membership changes or deletion", async () => {
    const team = await api<{ item: { id: string; memberIds: string[] } }>("/api/v1/organization/teams", "POST", { name: "Engineering" });
    expect(team.status, JSON.stringify(team.body)).toBe(201);
    const teamPath = `/api/v1/organization/teams/${team.body.item.id}`;
    const selected = await api<{ item: { memberIds: string[] } }>(`${teamPath}/members`, "PUT", { userIds: ["bulk-alice", "bulk-bob"] });
    expect(selected.status).toBe(200);
    const snapshot = selected.body.item.memberIds;
    const previous = (await api<{ members: ProjectMemberDto[] }>(rosterPath)).body.members;
    for (const userId of snapshot) {
      const expectedRoles = previous.find((member) => member.userId === userId)?.roles ?? [];
      expect((await api(rosterPath + `/${userId}`, "PUT", { roles: [...expectedRoles, "software-user"], expectedRoles })).status).toBe(200);
    }
    const granted = (await api<{ members: ProjectMemberDto[] }>(rosterPath)).body.members;
    expect(granted.map(({ userId, roles }) => ({ userId, roles }))).toEqual([
      { userId: "bulk-alice", roles: ["parameter-editor"] }, { userId: "bulk-bob", roles: ["parameter-editor"] }
    ]);
    expect((await api(`${teamPath}/members`, "PUT", { userIds: ["bulk-inactive"] })).status).toBe(200);
    expect((await api(teamPath, "DELETE")).status).toBe(204);
    expect((await api<{ members: ProjectMemberDto[] }>(rosterPath)).body.members).toEqual(granted);
    expect((await getAuthContext(db, "bulk-bob")).projectMemberships).toEqual([{ projectId: "bulk-project", roles: ["parameter-editor"] }]);
    expect((await getAuthContext(db, "bulk-bob")).roles).toEqual([{ projectId: null, roleId: "guest" }]);
    expect((await getAuthContext(db, "bulk-platform")).organization.id).toBe("bulk-home");
  });
  it("returns explicit mixed outcomes for conflict, foreign member and unauthorized caller without overwriting current grants", async () => {
    const results = await Promise.all([
      api(`${rosterPath}/bulk-alice`, "PUT", { roles: ["software-user"], expectedRoles: [] }),
      api(`${rosterPath}/bulk-bob`, "PUT", { roles: ["software-user"], expectedRoles: [] }),
      api(`${rosterPath}/bulk-foreign`, "PUT", { roles: ["software-user"], expectedRoles: [] })
    ]);
    expect(results.map((result) => result.status), JSON.stringify(results.map((result) => result.body))).toEqual([409, 200, 404]);
    expect((await api(`${rosterPath}/bulk-alice`, "PUT", { roles: ["software-committer"], expectedRoles: ["hardware-user"] }, "bulk-bob")).status).toBe(403);
    expect((await api<{ members: ProjectMemberDto[] }>(rosterPath)).body.members.map(({ userId, roles }) => ({ userId, roles }))).toEqual([
      { userId: "bulk-alice", roles: ["hardware-user"] }, { userId: "bulk-bob", roles: ["parameter-editor"] }
    ]);
    const inactive = (await api<{ items: Array<{ id: string; isActive: boolean }> }>("/api/v1/users")).body.items.find((user) => user.id === "bulk-inactive");
    expect(inactive?.isActive).toBe(false);
  });
});
