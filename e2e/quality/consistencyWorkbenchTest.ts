import { test, type BrowserContext, type Page, type TestInfo } from "playwright/test";
import { signInBrowserAsRole } from "../acceptance/helpers/bearerAuth";
import { startCanonicalReloadRuntime } from "../acceptance/helpers/canonicalReloadRuntime";

type OpenWorkbench = (page: Page) => Promise<void>;

// Geometry and navigation require a populated workbench even when the vendor
// demo catalog declares no reloadable properties. Use a real isolated Catalog,
// binding, source and API for the synthetic ACME driver once per quality worker.
const reloadTest = test.extend<object, { openReloadWorkbench: OpenWorkbench }>({
  openReloadWorkbench: [async ({ playwright }, use) => {
    const request = await playwright.request.newContext();
    try {
      const fixture = await startCanonicalReloadRuntime(request, "quality_dts_reload");
      try {
        await use((page) => signInBrowserAsRole(page, "admin",
          `${fixture.runtime.frontendUrl}/dts-reload?project=${fixture.projectId}`));
      } finally {
        try {
          await fixture.runtime.dispose();
        } finally {
          fixture.restoreProcessEnv();
        }
      }
    } finally {
      await request.dispose();
    }
  }, { scope: "worker", timeout: 180_000 }]
});

export function consistencyWorkbenchTest(
  path: string,
  title: string,
  body: (input: { page: Page; context: BrowserContext; openRoute: () => Promise<unknown> }, info: TestInfo) => Promise<void>
) {
  if (path === "/dts-reload") {
    reloadTest(title, ({ page, context, openReloadWorkbench }, info) =>
      body({ page, context, openRoute: () => openReloadWorkbench(page) }, info));
  } else {
    test(title, ({ page, context }, info) =>
      body({ page, context, openRoute: () => page.goto(path) }, info));
  }
}
