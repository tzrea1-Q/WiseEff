import "./helpers/loadAcceptanceEnvironment";
import { expect, test } from "playwright/test";

import { authHeadersForRole, signInBrowserAsRole } from "./helpers/bearerAuth";
import { useBrowserDiagnostics } from "./helpers/browserDiagnostics";
import { startCanonicalReloadRuntime, type CanonicalReloadRuntime } from "./helpers/canonicalReloadRuntime";
import { disposableRuntimeOutcomeFromTestInfo } from "./helpers/disposablePostCutoverRuntime";
import { recordOperationEvidence, summarizeApiResponse } from "./helpers/operationEvidence";
import { apiRoute } from "./helpers/runtime";

useBrowserDiagnostics(test);
test.use({ viewport: { width: 1440, height: 900 } });

test.describe("DTS reload workbench hand-off", () => {
  let fixture: CanonicalReloadRuntime;

  test.beforeAll(async ({ request }) => {
    test.setTimeout(180_000);
    fixture = await startCanonicalReloadRuntime(request, "dts_reload_handoff");
  });

  test.afterAll(async ({}, info) => {
    test.setTimeout(60_000);
    try {
      await fixture?.runtime.dispose(disposableRuntimeOutcomeFromTestInfo(info));
    } finally {
      fixture?.restoreProcessEnv();
    }
  });

  test("DTS-RELOAD-HANDOFF-001: carry selected bindings from /parameters into /dts-reload", async ({
    page,
    request
  }, testInfo) => {
    // @acceptance DTS-RELOAD-HANDOFF-001
    // @operation DTS-RELOAD-HANDOFF-001
    const path = `/api/v1/dts-reload/projects/${fixture.projectId}/candidates`;
    const listed = await request.get(apiRoute(path), {
      headers: authHeadersForRole("admin")
    });
    expect(listed.ok(), await listed.text()).toBe(true);
    const body = (await listed.json()) as { items: Array<{ bindingId: string; displayName: string }> };
    const target = body.items.find(({ bindingId }) => bindingId === fixture.bindingId);
    expect(target, "the fixture parameter explicitly supports DTS hot reload").toBeDefined();
    const route = `/dts-reload?project=${fixture.projectId}&bindingIds=${encodeURIComponent(fixture.bindingId)}`;

    await page.setViewportSize({ width: 1440, height: 900 });
    await signInBrowserAsRole(
      page,
      "admin",
      `${fixture.runtime.frontendUrl}${route}`
    );
    await expect(page.getByRole("status", { name: "工作台带入的参数" })).toContainText(
      "已从参数工作台带入",
      { timeout: 30_000 }
    );
    await expect(page.getByRole("table", { name: "可调试参数" }).getByText(target!.displayName, { exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "本轮重载" })).toHaveCount(0);

    await recordOperationEvidence({
      operationId: "DTS-RELOAD-HANDOFF-001",
      title: "Workbench bindingIds query filters /dts-reload candidates without filling the run tray",
      status: "passed",
      role: "Admin",
      route,
      page,
      testInfo,
      api: [
        summarizeApiResponse(listed, {
          method: "GET",
          path
        })
      ]
    });
  });
});
