import { describe, expect, it, vi } from "vitest";

import { createAppRuntime, type AppRuntimeDeps } from "@/app/appRuntime";
import { initialState } from "@/infrastructure/mock/prototypeState";
import { createMockRuntimeState } from "@/infrastructure/mock/mockState";
import { readyCatalogDocument } from "@/application/parameter-catalog/fixtures";

function deps(): AppRuntimeDeps {
  const mockParameterRuntime = createMockRuntimeState(initialState);
  return { getState: () => mockParameterRuntime.current, mockParameterRuntime };
}

describe("createAppRuntime", () => {
  it("binds feedback to the URL target while identity requests retain the real account", async () => {
    vi.stubEnv("VITE_WISEEFF_API_BASE_URL", "http://127.0.0.1:18781");
    const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ items: [] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const target = createAppRuntime("api", { ...deps(), organizationId: "target-feedback" });
      const home = createAppRuntime("api", deps());
      await target.productFeedbackRepository.list();
      await home.productFeedbackRepository.list();
      await target.authClient.getCurrentAuthContext();
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        "http://127.0.0.1:18781/api/v1/product-feedback?organizationId=target-feedback",
        "http://127.0.0.1:18781/api/v1/product-feedback", "http://127.0.0.1:18781/api/v1/me"
      ]);
    } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
  });
  it("keeps parameter runtimes fixed to their own target and shared Catalog requests global", async () => {
    vi.stubEnv("VITE_WISEEFF_API_BASE_URL", "http://127.0.0.1:18781");
    const fetchMock = vi.fn().mockImplementation(async (url: string) => new Response(JSON.stringify(
      url.endsWith("/catalog") ? readyCatalogDocument : { items: [] }
    ), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const target = createAppRuntime("api", { ...deps(), organizationId: "target-parameters" });
      const home = createAppRuntime("api", deps());
      await target.parameterRepository.listProjects();
      await home.parameterRepository.listProjects();
      await target.parameterCatalogRepository.getCatalog();
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        "http://127.0.0.1:18781/api/v1/projects?organizationId=target-parameters",
        "http://127.0.0.1:18781/api/v1/projects", "http://127.0.0.1:18781/api/v2/catalog"
      ]);
    } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
  });
  it("binds each log runtime to the explicit URL organization", async () => {
    vi.stubEnv("VITE_WISEEFF_API_BASE_URL", "http://127.0.0.1:18781");
    const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ items: [] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const target = createAppRuntime("api", { ...deps(), organizationId: "target-logs" });
      const home = createAppRuntime("api", deps());
      await target.logAnalysisRepository!.listLogs();
      await home.logAnalysisRepository!.listLogs();
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        "http://127.0.0.1:18781/api/v1/logs?organizationId=target-logs", "http://127.0.0.1:18781/api/v1/logs"
      ]);
    } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
  });
  it("R2 Catalog API client honors the configured backend origin", async () => {
    vi.stubEnv("VITE_WISEEFF_API_BASE_URL", "http://127.0.0.1:18781");
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(readyCatalogDocument), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const runtime = createAppRuntime("api", deps());
      await runtime.parameterCatalogRepository.getCatalog();
      expect(fetchMock).toHaveBeenCalledWith("http://127.0.0.1:18781/api/v2/catalog", expect.any(Object));
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
  it("selects api adapters in api mode", () => {
    const runtime = createAppRuntime("api", deps());

    expect(runtime.parameterCatalogRepository).toBeDefined();
    expect(runtime.parameterCatalogGovernanceRepository).toBeDefined();
    expect(runtime.logAnalysisRepository).toBeDefined();
    expect(runtime.dtsReloadRepository).toBeDefined();
    expect(runtime.debuggingGateway).toBeDefined();
    expect(runtime.debuggingAdminClient).toBeDefined();
    expect(runtime.userGovernanceActions).toBeDefined();
    expect(runtime.organizationActions).toBeDefined();
  });

  it("keeps api-only adapters absent in mock mode", () => {
    const runtime = createAppRuntime("mock", deps());

    expect(runtime.logAnalysisRepository).toBeUndefined();
    expect(runtime.debuggingAdminClient).toBeUndefined();
    expect(runtime.userGovernanceActions).toBeUndefined();
    expect(runtime.organizationActions).toBeDefined();
    expect(runtime.parameterRepository).toBeDefined();
    expect(runtime.parameterCatalogRepository).toBeDefined();
    expect(runtime.parameterCatalogGovernanceRepository).toBeDefined();
    expect(runtime.productFeedbackRepository).toBeDefined();
    expect(runtime.knowledgeRepository).toBeDefined();
    expect(runtime.parameterDashboardRepository).toBeDefined();
    // ADR-0002: mock mode substitutes the data source, so DTS reload stays available.
    expect(runtime.dtsReloadRepository).toBeDefined();
    // ADR-0002: the debugging gateway resolves to the mock adapter, not to nothing.
    expect(runtime.debuggingGateway).toBeDefined();
  });

  it("serves the live mock debug-parameter catalog through the mock debugging gateway", async () => {
    const d = deps();
    const runtime = createAppRuntime("mock", d);

    const nodes = await runtime.debuggingGateway.listRuntimeNodes!({ protocol: "hdc" });
    expect(nodes.map((node) => node.id)).toEqual(d.getState().debugParameters.map((parameter) => parameter.id));
  });

  it("prefers overrides over mode selection", () => {
    const parameterRepository = { marker: "override" } as never;
    const dtsReloadRepository = { marker: "reload-override" } as never;
    const runtime = createAppRuntime("api", deps(), {
      parameterRepository,
      dtsReloadRepository,
      listParameterConfigSets: async () => []
    });

    expect(runtime.parameterRepository).toBe(parameterRepository);
    expect(runtime.dtsReloadRepository).toBe(dtsReloadRepository);
    expect(runtime.listParameterConfigSets).toBeDefined();
  });

  it("mock parameter repository reads through the injected mock runtime state", async () => {
    const d = deps();
    const runtime = createAppRuntime("mock", d);

    const projects = await runtime.parameterRepository.listProjects();
    expect(projects.length).toBeGreaterThan(0);
  });

  it("selects mock catalog ports with the same operation names as api ports", async () => {
    const runtime = createAppRuntime("mock", deps());
    const document = await runtime.parameterCatalogRepository.getCatalog();
    if (!document.item) throw new Error("Mock Catalog must be published.");
    expect(document.item.catalogReleaseId).toBeTruthy();
    expect(typeof runtime.parameterCatalogGovernanceRepository.listReviewItems).toBe("function");
  });

  it("R2-PROP runtime uses current session identity and rechecks roles before replay", async () => {
    const state = structuredClone(initialState);
    const admin = state.users.find((user) => user.roleId === "admin");
    if (!admin) throw new Error("test requires the independent admin fixture");
    state.currentUserId = admin.id;
    const runtime = createAppRuntime("mock", { getState: () => state, mockParameterRuntime: createMockRuntimeState(state) });
    const catalog = await runtime.parameterCatalogRepository.getCatalog();
    if (!catalog.item) throw new Error("Mock Catalog must be published.");
    const release = catalog.item.catalogReleaseId;
    const body = { base: { catalogReleaseId: release }, requestedChange: { kind: "new-definition" }, reason: "runtime session" };
    const write = { catalogReleaseId: release, idempotencyKey: "runtime-proposal" };
    const created = await runtime.parameterCatalogGovernanceRepository.createProposal(body, write);
    expect(created.item.submittedByPersonId).toBe(admin.id);
    admin.roleId = "guest";
    await expect(runtime.parameterCatalogGovernanceRepository.createProposal(body, write)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
