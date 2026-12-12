import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AuthContext } from "../auth/types";
import {
  createInMemoryTestDatabase,
  isTestDatabaseAvailable,
  type InMemoryTestDatabase
} from "../../testing/testDatabase";
import { seedCoreGraph } from "../../testing/fixtures";
import { makeTestAuthContext } from "../../testing/authContext";
import { createProjectWithSeed, previewSnapshot } from "./initializationService";
import type { ProjectSeed } from "./initializationTypes";
import { applyMigrations, migrationsDir, withTempDatabase } from "../../testing/tempDatabase";
import { createWiseEffServer } from "../../app";
import { requestJson } from "../../test/testClient";

const databaseAvailable = await isTestDatabaseAvailable();

function adminAuth(): AuthContext {
  return makeTestAuthContext({
    userId: "admin-1",
    organizationId: "org-1",
    name: "Admin",
    organizationName: "ChargeLab",
    roles: [{ projectId: null, roleId: "admin" }]
  });
}

function creatorAuth(): AuthContext {
  return makeTestAuthContext({
    userId: "user-1",
    organizationId: "org-1",
    name: "Creator",
    title: "Engineer",
    organizationName: "ChargeLab",
    projectMemberships: [{ projectId: "project-new", roles: ["hardware-user"] }],
    roles: [{ projectId: "project-new", roleId: "hardware-user" }]
  });
}

function emptySeed(overrides: Partial<ProjectSeed> = {}): ProjectSeed {
  return {
    projectName: "Nova",
    projectCode: "NOVA",
    ownerUserId: "user-1",
    sourceProjectIds: [],
    primarySourceProjectId: null,
    supplementSourceProjectIds: [],
    selectedModuleIds: [],
    selectedRisks: [],
    selectedSourceBindingIds: [],
    bindingSnapshots: [],
    emptyLibrary: true,
    notes: "",
    ...overrides
  };
}

describe.skipIf(!databaseAvailable)("initializationService", () => {
  let db: InMemoryTestDatabase;

  beforeEach(async () => {
    db = await createInMemoryTestDatabase();
    await seedCoreGraph(db, {
      organization: { id: "org-1", name: "ChargeLab" },
      users: [
        { id: "admin-1", name: "Admin", email: "admin@example.com" },
        { id: "user-1", name: "Creator", email: "creator@example.com", title: "Engineer" }
      ],
    });
    await db.query("insert into user_role_bindings(id,user_id,organization_id,role_id) values ('admin-role','admin-1','org-1','admin')");
  });

  afterEach(async () => {
    await db?.rollback();
  });

  const project = { id: "project-new", name: "Nova", code: "NOVA" };
  const context = { requestId: "create-nova" };

  it("creates an empty project immediately, with owner attribution and no open work", async () => {
    const seed = emptySeed({ notes: "Start without sources" });
    const item = await createProjectWithSeed(db, adminAuth(), { ...project, seed }, context);
    expect(item).toMatchObject({ ...project, status: "initialized" });
    const { rows } = await db.query(`select
      (select count(*)::int from project_parameter_initialization_drafts where project_id=$1) as drafts,
      (select count(*)::int from project_parameter_initialization_reviews where project_id=$1) as reviews,
      (select count(*)::int from dts_config_set where project_id=$1 and name='default') as defaults,
      (select metadata->>'ownerUserId' from audit_events where project_id=$1 and kind='project-created') as owner`, [item.id]);
    expect(rows).toEqual([{ drafts: 0, reviews: 0, defaults: 1, owner: "user-1" }]);
  });

  it("keeps preview and creation limited to project administrators", async () => {
    await expect(previewSnapshot(db, creatorAuth(), {
      projectId: project.id, primarySourceProjectId: null, supplementSourceProjectIds: []
    })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(createProjectWithSeed(db, creatorAuth(), {
      ...project, seed: emptySeed()
    }, context)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it.each([{ ownerUserId: "foreign" }, { projectCode: "OTHER" }, { primarySourceProjectId: "foreign" },
    { emptyLibrary: false, sourceProjectIds: ["foreign"], primarySourceProjectId: "foreign" }])(
    "refuses invalid creation data %j without leaving partial projects", async badData => {
      await expect(createProjectWithSeed(db, adminAuth(), { ...project, seed: emptySeed(badData) }, context))
        .rejects.toMatchObject({ code: "VALIDATION_FAILED" });
      expect((await db.query("select id from projects where id=$1", [project.id])).rows).toEqual([]);
    }
  );

  it("does not expose approval or draft routes, even to an administrator", async () => {
    const server = createWiseEffServer({ db, env: { AUTH_PROVIDER: "local" } });
    for (const [method, path] of [
      ["GET", "projects/project-new/initialization"], ["PUT", "projects/project-new/initialization/draft"],
      ["POST", "projects/project-new/initialization/submit"], ["GET", "admin/initialization-reviews"],
      ["POST", "admin/initialization-reviews/review/approve"], ["POST", "admin/initialization-reviews/review/reject"]
    ] as const) {
      const response = await requestJson(server, `/api/v1/parameters/${path}`, { method, headers: { "x-wiseeff-user": "admin-1" } });
      expect(response.status, response.bodyText).toBe(404);
    }
  });

  it("migrates all unfinished states without applying snapshots, signing decisions or changing lifecycle", async () => {
    await withTempDatabase({ prefix: "initretire", migrate: false }, async ({ db: upgrade }) => {
      const migration = "0399_retire_project_initialization_reviews.sql";
      await applyMigrations(upgrade, migrationsDir, { before: migration });
      await seedCoreGraph(upgrade, { organization: { id: "org-1" }, users: [{ id: "author" }, { id: "reviewer" }] });
      await upgrade.query(`insert into projects(id,organization_id,name,code,status,initialization_status) values
        ('p1','org-1','A','A','initialized','not_initialized'),
        ('p2','org-1','B','B','maintenance','initialization_draft'),
        ('p3','org-1','C','C','initialized','initialization_pending_review'),
        ('p4','org-1','D','D','archived','initialization_rejected')`);
      await upgrade.query(`insert into project_parameter_initialization_drafts
        (id,organization_id,project_id,project_name,project_code,owner_user_id,created_by_user_id,binding_snapshots)
        values ('snapshot','org-1','p3','C','C','author','author','[{"id":"never-applied"}]')`);
      await upgrade.query(`insert into project_parameter_initialization_reviews
        (id,organization_id,project_id,draft_id,status,submitted_by_user_id,reviewed_by_user_id)
        values ('old','org-1','p3','snapshot','rejected','author','reviewer'),
          ('open','org-1','p3','snapshot','pending','author',null)`);
      await upgrade.query("update organizations set status='suspended' where id='org-1'");
      await applyMigrations(upgrade, migrationsDir, { through: migration });
      expect((await upgrade.query("select status from organizations where id='org-1'")).rows).toEqual([{ status: "suspended" }]);
      await expect(upgrade.query("update projects set name='illegal' where id='p1'")).rejects.toMatchObject({ code: "55000" });
      await expect(upgrade.query("update project_parameter_initialization_reviews set status='approved' where id='open'")).rejects.toMatchObject({ code: "55000" });
      await upgrade.query("update organizations set status='active' where id='org-1'");
      const projects = await upgrade.query("select status,initialization_status from projects where organization_id='org-1' order by id");
      expect(projects.rows).toEqual(["initialized","maintenance","initialized","archived"]
        .map(status => ({ status, initialization_status: "initialized" })));
      const reviews = await upgrade.query("select status,reviewed_by_user_id from project_parameter_initialization_reviews order by id");
      expect(reviews.rows).toEqual([{ status: "rejected", reviewed_by_user_id: "reviewer" }, { status: "retired", reviewed_by_user_id: null }]);
      expect((await upgrade.query("select binding_snapshots from project_parameter_initialization_drafts")).rows)
        .toEqual([{ binding_snapshots: [{ id: "never-applied" }] }]);
      expect((await upgrade.query("select id from dts_config_set where project_id='p3'")).rows).toEqual([]);
      await expect(upgrade.query("update projects set initialization_status='initialization_draft' where id='p1'")).rejects.toMatchObject({ code: "23514" });
      await expect(upgrade.query("update project_parameter_initialization_reviews set status='pending' where id='open'")).rejects.toMatchObject({ code: "23514" });
    });
  }, 120_000);
});
