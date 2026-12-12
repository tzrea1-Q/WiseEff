import "./helpers/loadAcceptanceEnvironment";
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "playwright/test";

import { authHeadersForRole, signInBrowserAsRole } from "./helpers/bearerAuth";
import { useBrowserDiagnostics } from "./helpers/browserDiagnostics";
import { recordOperationEvidence, summarizeApiResponse } from "./helpers/operationEvidence";
import { seedAcceptanceRoleMatrix } from "./helpers/roleFixtures";
import { apiRoute } from "./helpers/runtime";
import { defaultWorkflowAssignees } from "./helpers/semanticBindingFixture";
import { withPgClient } from "./helpers/database";
import { acceptanceCast } from "./helpers/cast";

useBrowserDiagnostics(test, {
  expectedApiFailures: [{ method: "GET", path: "/api/v2/projects", status: 404 }]
});
test.use({ viewport: { width: 1440, height: 900 } });

const adminHeaders = () => authHeadersForRole("admin");

async function dismissXiaozeHint(page: Page) {
  const dismiss = page.getByRole("button", { name: "不再提示" });
  if (await dismiss.isVisible().catch(() => false)) {
    await dismiss.click({ force: true });
  }
}

test.describe("project creation without initialization approval", () => {
  test.beforeAll(async () => {
    await seedAcceptanceRoleMatrix();
  });

  test("PARAM-INIT-LOCK-001: new projects reach ordinary draft validation immediately", async ({
    page,
    request
  }, testInfo) => {
    // @acceptance PARAM-INIT-LOCK-001
    // @operation PARAM-INIT-LOCK-001
    test.setTimeout(120_000);
    const suffix = randomUUID().slice(0, 8);
    const projectId = `t32lock-${suffix}`;
    const created = await request.post(apiRoute("/api/v1/parameters/admin/projects"), {
      headers: adminHeaders(),
      data: {
        id: projectId,
        name: `Lock ${suffix}`,
        code: `L${suffix.slice(0, 6).toUpperCase()}`
      }
    });
    expect(created.status(), await created.text()).toBe(201);
    expect((await created.json()).item).toMatchObject({ id: projectId, status: "initialized", parameterCount: 0 });
    const participation = await request.put(apiRoute(`/api/v1/projects/${projectId}/members/${acceptanceCast.liuMin.userId}`), {
      headers: adminHeaders(), data: { roles: ["software-user"], expectedRoles: [] }
    });
    expect(participation.status(), await participation.text()).toBe(200);
    await withPgClient(async client => {
      const result = await client.query(`select
        (select count(*)::int from project_parameter_initialization_drafts where project_id=$1) drafts,
        (select count(*)::int from project_parameter_initialization_reviews where project_id=$1) reviews,
        (select count(*)::int from audit_events where project_id=$1 and kind='project-created') creations,
        (select count(*)::int from audit_events where project_id=$1 and kind like 'project-initialization-%') decisions`, [projectId]);
      expect(result.rows[0]).toEqual({ drafts: 0, reviews: 0, creations: 1, decisions: 0 });
    });
    const submitted = await request.post(apiRoute("/api/v1/parameter-submission-rounds"), {
      headers: adminHeaders(),
      data: {
        projectId,
        items: [
          {
            draftId: `lock-draft-${suffix}`,
            projectParameterBindingId: `lock-binding-${suffix}`,
            parameterSpecId: `lock-spec-${suffix}`,
            action: "set",
            targetValue: "<1>",
            reason: `PARAM-INIT-LOCK-001 ${suffix}`
          }
        ],
        reason: `PARAM-INIT-LOCK-001 ${suffix}`,
        assignees: defaultWorkflowAssignees
      }
    });
    // An exact draft is still required. No initialization gate should run first.
    expect(submitted.status(), await submitted.text()).toBe(404);
    expect((await submitted.json()).error).toMatchObject({ code: "NOT_FOUND", details: { draftId: `lock-draft-${suffix}` } });

    const retired = `/api/v1/parameters/projects/${projectId}/initialization`;
    for (const [method, path] of [
      ["GET", retired], ["PUT", `${retired}/draft`], ["POST", `${retired}/submit`],
      ["GET", "/api/v1/parameters/admin/initialization-reviews"],
      ["POST", "/api/v1/parameters/admin/initialization-reviews/retired/approve"],
      ["POST", "/api/v1/parameters/admin/initialization-reviews/retired/reject"]
    ]) {
      const response = await request.fetch(apiRoute(path), { method, headers: adminHeaders(), ...(method === "GET" ? {} : { data: {} }) });
      expect(response.status(), `${method} ${path}`).toBe(404);
    }

    const retiredCalls: string[] = [];
    page.on("request", req => {
      if (/\/initialization(?:-reviews|\/|\?|$)/u.test(req.url())) retiredCalls.push(req.url());
    });
    await signInBrowserAsRole(page, "admin", `/parameter-admin/projects?q=${suffix}`);
    await dismissXiaozeHint(page);
    const row = page.getByRole("row").filter({ hasText: `Lock ${suffix}` });
    await expect(row).toContainText("在研");
    await expect(row).not.toContainText("待审阅");
    for (const role of ["admin", "software-user"] as const) {
      await signInBrowserAsRole(page, role, `/parameters?project=${encodeURIComponent(projectId)}`);
      await dismissXiaozeHint(page);
      await expect(page.getByRole("combobox", { name: "项目", exact: true })).toHaveAttribute("data-value", projectId);
      await expect(page.getByText("初始化待审阅")).toHaveCount(0);
      await expect(page.getByText(/初始化通过前/)).toHaveCount(0);
    }
    expect(retiredCalls).toEqual([]);

    await recordOperationEvidence({
      operationId: "PARAM-INIT-LOCK-001",
      title: "New projects reach normal submission validation without creating an initialization review",
      status: "passed",
      role: "Software User, Admin",
      route: `/parameters?project=${projectId}`,
      page,
      testInfo,
      api: [
        summarizeApiResponse(created, {
          method: "POST",
          path: "/api/v1/parameters/admin/projects"
        }),
        summarizeApiResponse(submitted, {
          method: "POST",
          path: "/api/v1/parameter-submission-rounds",
          responseSummary: "404 exact draft missing"
        })
      ]
    });
  });
});
