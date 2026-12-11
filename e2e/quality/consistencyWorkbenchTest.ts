import { test } from "playwright/test";
import { signInBrowserAsRole } from "../acceptance/helpers/bearerAuth";
import { startCanonicalReloadRuntime } from "../acceptance/helpers/canonicalReloadRuntime";

type OpenWorkbench = (path: string) => Promise<unknown>;
const workbenchTest = test.extend<{ openWorkbench: OpenWorkbench }>({
  openWorkbench: async ({ page }, use) => use((path) => page.goto(path))
});

// Geometry and navigation require a populated workbench even when the vendor
// demo catalog declares no reloadable properties. Use a real isolated Catalog,
// binding, source and API for the synthetic ACME driver once per quality worker.
const reloadTest = workbenchTest.extend<object, { reloadProjectUrl: string }>({
  reloadProjectUrl: [async ({ playwright }, use) => {
    const request = await playwright.request.newContext();
    try {
      const fixture = await startCanonicalReloadRuntime(request, "quality_dts_reload");
      try {
        await use(`${fixture.runtime.frontendUrl}/dts-reload?project=${fixture.projectId}`);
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
  }, { scope: "worker", timeout: 180_000 }],
  openWorkbench: async ({ page, reloadProjectUrl }, use) => use(() => signInBrowserAsRole(page, "admin", reloadProjectUrl))
});

export function consistencyWorkbenchTest(path: string) {
  return path === "/dts-reload" ? reloadTest : workbenchTest;
}
