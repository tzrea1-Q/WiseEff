import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useReducer } from "react";
import { reducer } from "@/application/state/appState";
import { selectControlOption } from "@/test/selectControlOption";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TopBarActionsContext } from "@/components/layout";
import { DebuggingAdminPage } from "./DebuggingAdminPage";
import { WiseEffApiError } from "./infrastructure/http/apiClient";
import { createDebuggingAdminClient } from "./infrastructure/http/debuggingAdminClient";
import { initialState } from "@/infrastructure/mock/prototypeState";
import type { ParameterRepository } from "@/application/ports/ParameterRepository";
import type { ParameterCatalogRepository } from "@/application/ports/ParameterCatalogRepository";
import { createParameterCatalogClient } from "@/infrastructure/http/parameterCatalogClient";
import { createApiParameterCatalogRepository } from "@/application/parameter-catalog/apiAdapter";

const adminState = { ...initialState, activeRoleId: "admin" };

function createDebuggingAdminApiMock() {
  const seedNode = {
    id: "node-1",
    name: "Fast charge current",
    description: "Fast charge node",
    detailedDescription: "Controls constant charge current.",
    writeFormatExample: "3100",
    writeFormatHint: "输入毫安值，例如 3100。",
    module: "Battery Charging",
    enabled: true,
    bindings: [{ protocol: "hdc", nodePath: "/sys/hdc/current", accessMode: "RW", enabled: true }]
  };

  return {
    seedNode,
    get: vi.fn().mockImplementation((path: string) => {
      if (path === "/api/v1/debugging/admin/modules") {
        return Promise.resolve({
          items: [{ name: "Battery Charging", description: "", scope: "" }]
        });
      }
      if (path.startsWith("/api/v1/debugging/admin/catalog/export")) {
        return Promise.resolve({
          item: {
            document: {
              format: "wiseeff.debug-node-catalog.v2",
              source: { organizationId: "org-chargelab", organizationName: "ChargeLab" },
              counts: { modules: 1, nodes: 1, bindings: 1 },
              modules: [{ name: "Battery Charging", parentNamePath: [] }],
              nodes: [
                {
                  sourceId: "node-1",
                  name: "Fast charge current",
                  moduleNamePath: ["Battery Charging"],
                  bindings: [{ protocol: "hdc", nodePath: "/sys/hdc/current", accessMode: "RW", enabled: true }]
                }
              ]
            },
            counts: { modules: 1, nodes: 1, bindings: 1 },
            organizationId: "org-chargelab",
            fileBytes: 512
          }
        });
      }
      return Promise.resolve({ items: [seedNode] });
    }),
    post: vi.fn().mockResolvedValue({ item: seedNode }),
    patch: vi.fn().mockImplementation((_path, body) => Promise.resolve({ item: { ...seedNode, ...body } })),
    put: vi.fn().mockImplementation((path, body) =>
      Promise.resolve({
        item: {
          protocol: path.endsWith("/adb") ? "adb" : "hdc",
          nodePath: body.nodePath,
          accessMode: body.accessMode,
          enabled: body.enabled,
          notes: body.notes ?? null
        }
      })
    ),
    delete: vi.fn().mockResolvedValue(undefined)
  };
}

function renderDebuggingAdminPage(apiClient = createDebuggingAdminApiMock(), apiAuthPermissions = ["debugging:admin"], parameterRepository?: Pick<ParameterRepository, "listProjects">, parameterCatalogRepository?: Pick<ParameterCatalogRepository, "listProtectedProjectBindings">) {
  render(
    <TopBarActionsContext.Provider value={{ setActions: vi.fn(), setLeadingActions: vi.fn() }}>
      <DebuggingAdminPage
        state={adminState}
        dispatch={vi.fn()}
        onNavigate={vi.fn()}
        search=""
        area="nodes"
        runtimeMode="api"
        debuggingAdminClient={createDebuggingAdminClient(apiClient as never)}
        parameterRepository={parameterRepository}
        parameterCatalogRepository={parameterCatalogRepository}
        apiAuthPermissions={apiAuthPermissions}
      />
    </TopBarActionsContext.Provider>
  );
  return apiClient;
}

function findTableRowByText(text: string) {
  const row = screen.getByText(text).closest("tr");
  if (!row) {
    throw new Error(`找不到行: ${text}`);
  }
  return row;
}

afterEach(() => {
  cleanup();
});

describe("/debugging-admin API mode", () => {
  it("keeps the catalog-load retry after a business dialog is opened and cancelled", async () => {
    const api = createDebuggingAdminApiMock();
    api.get.mockRejectedValueOnce(new Error("catalog unavailable"));
    renderDebuggingAdminPage(api, ["debugging:admin"], { listProjects: vi.fn().mockResolvedValue([]) });
    await screen.findByRole("alert");
    await userEvent.click(within(screen.getByRole("group", { name: /^可调节点目录操作$/ }))
      .getByRole("button", { name: /^新增节点$/ }));
    const editor = await screen.findByRole("dialog", { name: /^创建节点$/ });
    await userEvent.click(within(editor).getByRole("button", { name: /^取消$/ }));
    const failure = screen.getByRole("alert");
    expect(failure).toHaveTextContent("无法加载可调节点目录");
    await userEvent.click(within(failure).getByRole("button", { name: /^重试$/ }));
    await screen.findByText("Fast charge current");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each(["create", "edit"])("sends protected Binding pins through the %s node API writer", async (mode) => {
    // Observed canonical-only JSON shape; public client/port/UI codec proof, not backend acceptance.
    const projects = [
      { id: "page-8f791044-f5bd-4d31-bc4e-fb0e5734e188", name: "Owned page 0", code: "PAGE0" },
      { id: "page-977e6a0a-74f5-4167-b878-d483fd346c13", name: "Owned page 1", code: "PAGE1" }
    ];
    const pins = [
      { id: "pbind_6b6714303ae7c1781f7b56a45ee6dac66b4ef5c935b431ecfb0b81eec78e43f4", currentValueId: "pval_590c9cf0634dc079ba3876d18b2114feb507439f053220fc3acb6f647fe9c520" },
      { id: "pbind_d4f68d8ff81649c3345a31182c26961f865f61f3427f836919fdd713b31f9dd8", currentValueId: "pval_5cf2e143f7de951bd5fac2cd1979308c66afcf087fd4021d4222657d1f8ae58c" }
    ];
    const selectedIndex = mode === "create" ? 0 : 1;
    const project = projects[selectedIndex], pin = pins[selectedIndex];
    const reader = {
      listProjects: vi.fn().mockResolvedValue(projects),
      listParameters: vi.fn().mockResolvedValue([])
    } satisfies Pick<ParameterRepository, "listProjects" | "listParameters">;
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ items: [{
      ...pin, projectId: project.id, parameterSpecId: "pdef_acme_power_iin_max", parameterSpecVersionId: "drev_acme_power_iin_max_1",
      definitionId: "pdef_acme_power_iin_max", effectiveRevisionId: "drev_acme_power_iin_max_1",
      propertyKey: "iin_max", driverModule: "Configuration", logicalNodeId: null, instanceName: null, locator: "/limit",
      effectiveValue: { kind: "json", value: selectedIndex ? 48 : 36.5 }, rawValue: selectedIndex ? "48\n" : "36.5\n",
      schemaState: "valid", policyState: "not_applicable", moduleId: "10b210eb-bb98-413d-9d87-961128adae59",
      displayName: "Input current limit", description: null, documentation: "Maximum accepted input current."
    }] }), { status: 200, headers: { "Content-Type": "application/json" } }));
    const catalogReader = createApiParameterCatalogRepository(createParameterCatalogClient({ fetchImpl }));
    const apiClient = renderDebuggingAdminPage(createDebuggingAdminApiMock(), ["debugging:admin"], reader, catalogReader);
    await screen.findByText("Fast charge current");
    if (mode === "create") {
      fireEvent.click(screen.getByRole("button", { name: "新增节点" }));
      fireEvent.change(screen.getByLabelText("名称"), { target: { value: "Temperature" } });
    } else {
      fireEvent.click(within(findTableRowByText("Fast charge current")).getByRole("button", { name: "编辑" }));
    }
    fireEvent.click(screen.getByText("项目参数关联", { exact: true }));
    await waitFor(() => expect(screen.getByLabelText("关联项目")).toBeEnabled());
    await selectControlOption(screen.getByLabelText("关联项目"), project.id);
    const writer = mode === "create" ? apiClient.post : apiClient.patch;
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(writer).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByLabelText("关联参数")).toBeEnabled());
    await selectControlOption(screen.getByLabelText("关联参数"), pin.id);
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(writer).toHaveBeenCalledWith(
      mode === "create" ? "/api/v1/debugging/admin/nodes" : "/api/v1/debugging/admin/nodes/node-1",
      expect.objectContaining({ canonicalBinding: { projectId: project.id, bindingId: pin.id, expectedEffectiveRevisionId: "drev_acme_power_iin_max_1", expectedCurrentValueId: pin.currentValueId } })
    ));
    expect(fetchImpl).toHaveBeenCalledWith(`/api/v2/projects/${project.id}/parameter-bindings`, expect.objectContaining({ method: "GET" }));
    expect(reader.listParameters).not.toHaveBeenCalled();
  });
  it("switches scope peers between parameter reload config and node catalog", async () => {
    const onNavigate = vi.fn();
    render(
      <TopBarActionsContext.Provider value={{ setActions: vi.fn(), setLeadingActions: vi.fn() }}>
        <DebuggingAdminPage
          state={adminState}
          dispatch={vi.fn()}
          onNavigate={onNavigate}
          search=""
          area="parameter"
          runtimeMode="api"
          debuggingAdminClient={createDebuggingAdminClient(createDebuggingAdminApiMock() as never)}
          apiAuthPermissions={["debugging:admin"]}
        />
      </TopBarActionsContext.Provider>
    );

    const scopeNav = screen.getByRole("navigation", { name: "调试后台范围" });
    expect(within(scopeNav).getByRole("button", { name: "参数调试" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("main", { name: "参数调试" })).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "可调节点目录" })).not.toBeInTheDocument();

    fireEvent.click(within(scopeNav).getByRole("button", { name: "节点调试" }));
    expect(onNavigate).toHaveBeenCalledWith("/debugging-admin/nodes");
  });

  it("saves node metadata and both protocol paths in one PATCH", async () => {
    const apiClient = renderDebuggingAdminPage();

    expect(await screen.findByText("Fast charge current")).toBeInTheDocument();
    expect(apiClient.get).toHaveBeenCalledWith("/api/v1/debugging/admin/nodes?includeArchived=true");
    expect(apiClient.get).toHaveBeenCalledWith("/api/v1/debugging/admin/modules");
    expect(screen.getByText("Battery Charging")).toBeInTheDocument();

    fireEvent.click(within(findTableRowByText("Fast charge current")).getByRole("button", { name: "编辑" }));
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "Fast charge current edited" } });
    fireEvent.change(screen.getByLabelText("HDC 节点路径"), { target: { value: "/sys/hdc/edited" } });
    fireEvent.change(screen.getByLabelText("ADB 节点路径"), { target: { value: "/sys/adb/current" } });
    fireEvent.click(screen.getByLabelText("启用 ADB 协议"));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(apiClient.patch).toHaveBeenCalled());
    expect(apiClient.patch.mock.calls[0][0]).toBe("/api/v1/debugging/admin/nodes/node-1");
    expect(apiClient.patch).toHaveBeenCalledTimes(1);
    expect(apiClient.put).not.toHaveBeenCalled();
    expect(apiClient.patch.mock.calls[0][1]).toEqual(expect.objectContaining({
      name: "Fast charge current edited",
      bindings: [
        expect.objectContaining({ protocol: "hdc", nodePath: "/sys/hdc/edited", accessMode: "RW", enabled: true }),
        expect.objectContaining({ protocol: "adb", nodePath: "/sys/adb/current", accessMode: "RO", enabled: true })
      ]
    }));
  });

  it("creates a new API catalog node via 新增节点 button", async () => {
    const apiClient = renderDebuggingAdminPage();

    await screen.findByText("Fast charge current");
    fireEvent.click(screen.getByRole("button", { name: "新增节点" }));

    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "Thermal throttle limit" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith(
        "/api/v1/debugging/admin/nodes",
        expect.objectContaining({
          name: "Thermal throttle limit",
          module: "Battery Charging",
          moduleId: "legacy:Battery Charging",
          enabled: true
        })
      )
    );
  });

  it("opens module management dialog from the library toolbar", async () => {
    renderDebuggingAdminPage();

    await screen.findByText("Fast charge current");
    fireEvent.click(screen.getByRole("button", { name: "模块管理" }));

    expect(screen.getByRole("dialog", { name: "模块管理" })).toBeInTheDocument();
    const dialog = screen.getByRole("dialog", { name: "模块管理" });
    expect(within(dialog).getByText("Battery Charging")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "1" })).toBeInTheDocument();
  });

  it("opens module moves in a dedicated dialog", async () => {
    renderDebuggingAdminPage();

    await screen.findByText("Fast charge current");
    fireEvent.click(screen.getByRole("button", { name: "模块管理" }));
    const moduleDialog = screen.getByRole("dialog", { name: "模块管理" });
    await userEvent.click(within(moduleDialog).getByRole("button", { name: "Battery Charging 更多操作" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "移动" }));

    const moveDialog = screen.getByRole("dialog", { name: "移动「Battery Charging」" });
    expect(moveDialog).toBeInTheDocument();
    expect(within(moveDialog).getByText("当前位置：Battery Charging")).toBeInTheDocument();
    expect(screen.queryByText("移动模块「Battery Charging」到：")).not.toBeInTheDocument();
  });

  it("previews transfer of legacy-name nodes before deleting their API leaf module", async () => {
    const apiClient = createDebuggingAdminApiMock();
    let moduleListCallCount = 0;
    apiClient.get.mockImplementation((path: string) => {
      if (path === "/api/v1/debugging/admin/modules") {
        moduleListCallCount += 1;
        return Promise.resolve({
          items: [{ id: "dm-battery", name: "Battery Charging", description: "", scope: "", parentId: null, path: "dm-battery", depth: 0 }]
        });
      }
      if (path.includes("/deletion-preview")) return Promise.resolve({ item: {
        module: { id: "dm-battery", name: "Battery Charging" }, target: null, nodeCount: 1, legacyNodeCount: 1,
        children: [], ambiguousNodes: [], canDelete: true, previewDigest: "sha256:approved-leaf" } });
      return Promise.resolve({ items: [apiClient.seedNode] });
    });

    renderDebuggingAdminPage(apiClient);
    await waitFor(() => expect(moduleListCallCount).toBe(1));

    const moduleHeader = await screen.findByRole("columnheader", { name: /模块/ });
    const filterButton = within(moduleHeader).getByRole("button", { name: "筛选模块", expanded: false });
    fireEvent.click(filterButton);
    expect(screen.getByRole("checkbox", { name: "Battery Charging" })).toBeInTheDocument();
    fireEvent.click(within(moduleHeader).getByRole("button", { name: "筛选模块", expanded: true }));

    fireEvent.click(screen.getByRole("button", { name: "模块管理" }));
    const dialog = screen.getByRole("dialog", { name: "模块管理" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Battery Charging 更多操作" }));
    const deleteModule = screen.getByRole("menuitem", { name: "删除" });
    expect(deleteModule).not.toHaveAttribute("aria-disabled", "true");
    await userEvent.click(deleteModule);
    const confirmation = await screen.findByRole("dialog", { name: "删除调试模块「Battery Charging」" });
    expect(within(confirmation).getByText(/1 个节点/)).toBeInTheDocument();
    expect(within(confirmation).getByRole("button", { name: "节点迁移目标" })).toHaveTextContent("未分类");
    expect(apiClient.delete).not.toHaveBeenCalled();
  });

  it("opens node deletion confirmation from a module detail entry", async () => {
    const apiClient = renderDebuggingAdminPage();

    await screen.findByText("Fast charge current");
    fireEvent.click(screen.getByRole("button", { name: "模块管理" }));
    const moduleDialog = screen.getByRole("dialog", { name: "模块管理" });
    fireEvent.click(within(moduleDialog).getByRole("button", { name: "1" }));

    const nodeEntry = within(moduleDialog).getByText("Fast charge current").closest("li");
    if (!nodeEntry) {
      throw new Error("找不到模块详情中的节点条目");
    }
    await userEvent.click(within(nodeEntry).getByRole("button", { name: /：更多$/ }));
    await userEvent.click(screen.getByRole("menuitem", { name: "删除节点" }));

    const confirmation = screen.getByRole("dialog", { name: "永久删除节点 Fast charge current" });
    expect(confirmation).toBeInTheDocument();
    fireEvent.click(within(confirmation).getByRole("button", { name: "删除节点" }));

    await waitFor(() => expect(apiClient.delete).toHaveBeenCalledWith("/api/v1/debugging/admin/nodes/node-1"));
  });

  it("disables module detail deletion for read-only API users", async () => {
    renderDebuggingAdminPage(createDebuggingAdminApiMock(), []);

    await screen.findByText("Fast charge current");
    fireEvent.click(screen.getByRole("button", { name: "模块管理" }));
    const moduleDialog = screen.getByRole("dialog", { name: "模块管理" });
    fireEvent.click(within(moduleDialog).getByRole("button", { name: "1" }));

    const nodeEntry = within(moduleDialog).getByText("Fast charge current").closest("li");
    if (!nodeEntry) {
      throw new Error("找不到模块详情中的节点条目");
    }
    await userEvent.click(within(nodeEntry).getByRole("button", { name: /：更多$/ }));
    const deleteButton = screen.getByRole("menuitem", { name: "删除节点" });
    expect(deleteButton).toHaveAttribute("aria-disabled", "true");
    expect(deleteButton).toHaveAttribute("title", "缺少 debugging:admin 权限");
  });

  it("patches only the changed protocol through the unified editor", async () => {
    const apiClient = renderDebuggingAdminPage();

    await screen.findByText("Fast charge current");
    await userEvent.click(within(findTableRowByText("Fast charge current")).getByRole("button", { name: /^编辑$/ }));
    fireEvent.change(screen.getByLabelText("HDC 节点路径"), { target: { value: "/sys/hdc/current-edited" } });
    fireEvent.click(screen.getByRole("button", { name: /^保存$/ }));

    await waitFor(() =>
      expect(apiClient.patch).toHaveBeenCalledWith("/api/v1/debugging/admin/nodes/node-1", expect.objectContaining({
        bindings: [expect.objectContaining({ protocol: "hdc", nodePath: "/sys/hdc/current-edited", accessMode: "RW", enabled: true })]
      }))
    );
    expect(apiClient.put).not.toHaveBeenCalled();
  });

  it("keeps every field and both protocol drafts after a failed unified save", async () => {
    const apiClient = createDebuggingAdminApiMock();
    apiClient.patch.mockRejectedValueOnce(new Error("offline"));
    renderDebuggingAdminPage(apiClient);

    await screen.findByText("Fast charge current");
    await userEvent.click(within(findTableRowByText("Fast charge current")).getByRole("button", { name: /^编辑$/ }));
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "Edited node" } });
    fireEvent.change(screen.getByLabelText("HDC 节点路径"), { target: { value: "/sys/hdc/current-edited" } });
    fireEvent.change(screen.getByLabelText("ADB 节点路径"), { target: { value: "/sys/adb/current-edited" } });
    fireEvent.click(screen.getByRole("button", { name: /^保存$/ }));
    await screen.findByText("保存节点配置失败，当前输入已保留。");
    expect(screen.getByLabelText("名称")).toHaveValue("Edited node");
    expect(screen.getByLabelText("HDC 节点路径")).toHaveValue("/sys/hdc/current-edited");
    expect(screen.getByLabelText("ADB 节点路径")).toHaveValue("/sys/adb/current-edited");
    fireEvent.click(screen.getByRole("button", { name: /^保存$/ }));
    await waitFor(() =>
      expect(apiClient.patch).toHaveBeenNthCalledWith(2, "/api/v1/debugging/admin/nodes/node-1", expect.objectContaining({
        name: "Edited node",
        bindings: [
          expect.objectContaining({ protocol: "hdc", nodePath: "/sys/hdc/current-edited" }),
          expect.objectContaining({ protocol: "adb", nodePath: "/sys/adb/current-edited", accessMode: "RO", enabled: false })
        ]
      }))
    );
    expect(apiClient.put).not.toHaveBeenCalled();
  });

  it("blocks invalid node binding saves before calling the API", async () => {
    const apiClient = renderDebuggingAdminPage();

    await screen.findByText("Fast charge current");
    await userEvent.click(within(findTableRowByText("Fast charge current")).getByRole("button", { name: /^编辑$/ }));
    const hdcPathInput = screen.getByLabelText("HDC 节点路径");
    fireEvent.change(hdcPathInput, { target: { value: "relative/path" } });
    fireEvent.blur(hdcPathInput);
    fireEvent.click(screen.getByRole("button", { name: /^保存$/ }));

    expect(screen.getByText("节点路径必须以 / 开头。")).toBeInTheDocument();
    expect(apiClient.put).not.toHaveBeenCalled();
    expect(apiClient.patch).not.toHaveBeenCalled();
  });

  it.each(["permission", "client", "organization"])("discards a delayed export after a %s change", async (change) => {
    const client = createDebuggingAdminClient(createDebuggingAdminApiMock() as never);
    const payload = await client.exportCatalog();
    let finish!: (result: typeof payload) => void;
    const exporting = vi.spyOn(client, "exportCatalog").mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const replacement = createDebuggingAdminClient(createDebuggingAdminApiMock() as never);
    const page = (changed: boolean) => (
      <TopBarActionsContext.Provider value={{ setActions: vi.fn(), setLeadingActions: vi.fn() }}>
        <DebuggingAdminPage state={adminState} dispatch={vi.fn()} onNavigate={vi.fn()} area="nodes" runtimeMode="api"
          search={changed && change === "organization" ? "?organizationId=org-next" : "?organizationId=org-first"}
          debuggingAdminClient={changed && change === "client" ? replacement : client}
          apiAuthPermissions={changed && change === "permission" ? [] : ["debugging:admin"]} />
      </TopBarActionsContext.Provider>
    );
    const { rerender } = render(page(false));
    await screen.findByText("Fast charge current");
    fireEvent.click(screen.getByRole("button", { name: "导出全部节点" }));
    expect(exporting).toHaveBeenCalledOnce();
    rerender(page(true));
    await screen.findByText("Fast charge current");
    const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      await act(async () => finish(payload));
      expect(download).not.toHaveBeenCalled();
      expect(screen.queryByText(/已导出全部节点/)).not.toBeInTheDocument();
    } finally {
      download.mockRestore();
    }
  });

  it("exports the full node catalog from the library heading", async () => {
    const apiClient = renderDebuggingAdminPage();

    await screen.findByText("Fast charge current");
    fireEvent.click(screen.getByRole("button", { name: "导出全部节点" }));

    await waitFor(() =>
      expect(apiClient.get).toHaveBeenCalledWith("/api/v1/debugging/admin/catalog/export?includeArchived=true")
    );
    expect(await screen.findByText(/已导出全部节点：节点 1，模块 1，绑定 1/)).toBeInTheDocument();
    expect(screen.queryByText("最近保存")).not.toBeInTheDocument();
    expect(screen.getByLabelText("节点目录概览")).not.toHaveTextContent("已导出");
  });

  it("previews an imported file and only writes after explicit confirmation", async () => {
    const apiClient = renderDebuggingAdminPage();
    const importDocument = {
      format: "wiseeff.debug-node-catalog.v2",
      source: { organizationId: "org-source", organizationName: "Source Org" },
      counts: { modules: 0, nodes: 1, bindings: 1 },
      modules: [],
      nodes: [
        {
          sourceId: "source-node",
          name: "Imported node",
          moduleNamePath: [],
          bindings: [
            { protocol: "hdc", nodePath: "/sys/hdc/imported", accessMode: "RW", enabled: true },
            { protocol: "adb", nodePath: "/sys/adb/imported", accessMode: "RO", enabled: false }
          ]
        }
      ]
    };
    apiClient.post.mockImplementation((path: string) => {
      if (path.endsWith("/import-preview")) {
        return Promise.resolve({
          item: {
            canSubmit: true,
            previewDigest: "digest-1",
            format: "wiseeff.debug-node-catalog.v2",
            sourceOrganization: { organizationId: "org-source", organizationName: "Source Org" },
            targetOrganizationId: "org-chargelab",
            fileCounts: { modules: 0, nodes: 1, bindings: 2 },
            declaredCounts: { modules: 0, nodes: 1, bindings: 2 },
            modules: { created: 0, updated: 0, unchanged: 0 },
            nodes: { created: 1, updated: 0, unchanged: 0 },
            bindings: { created: 2, updated: 0, unchanged: 0 },
            details: [
              {
                path: "nodes//Imported node",
                name: "Imported node",
                object: "node",
                classification: "created",
                fields: []
              },
              {
                path: "nodes/[\"\"]::Imported node/bindings/adb",
                name: "adb",
                object: "binding",
                classification: "created",
                fields: []
              }
            ],
            detailsTruncated: false,
            conflicts: [],
            countConflicts: [],
            warnings: []
          }
        });
      }
      return Promise.resolve({
        item: {
          modulesCreated: 0,
          modulesUpdated: 0,
          modulesUnchanged: 0,
          nodesCreated: 1,
          nodesUpdated: 0,
          nodesUnchanged: 0,
          bindingsCreated: 2,
          bindingsUpdated: 0,
          bindingsUnchanged: 0
        }
      });
    });

    await screen.findByText("Fast charge current");
    const fileInput = screen.getByLabelText("导入节点文件") as HTMLInputElement;
    const file = {
      name: "debug-node-catalog.json",
      type: "application/json",
      text: async () => JSON.stringify(importDocument)
    } as File;
    fireEvent.change(fileInput, { target: { files: [file] } });

    const dialog = await screen.findByRole("dialog", { name: "导入预览" });
    expect(within(dialog).getByText("Source Org")).toBeInTheDocument();
    const counts = within(dialog).getByRole("list", { name: "导入分类统计" });
    const countText = (classification: string) =>
      counts.querySelector(`[data-classification="${classification}"]`)?.textContent?.replace(/\s+/g, " ").trim();
    expect(countText("created")).toBe("新增 3");
    expect(countText("updated")).toBe("更新 0");
    expect(countText("unchanged")).toBe("不变 0");
    expect(countText("conflict")).toBe("冲突 0");
    expect(apiClient.post).toHaveBeenCalledWith("/api/v1/debugging/admin/catalog/import-preview", importDocument);
    // Preview alone must not write.
    expect(apiClient.post).not.toHaveBeenCalledWith(
      "/api/v1/debugging/admin/catalog/import",
      expect.anything()
    );

    fireEvent.click(within(dialog).getByRole("button", { name: "确认导入" }));
    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith("/api/v1/debugging/admin/catalog/import", {
        document: importDocument,
        previewDigest: "digest-1"
      })
    );
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "导入预览" })).not.toBeInTheDocument());
  });

  it("keeps blocking conflicts unconfirmable and writes nothing", async () => {
    const apiClient = renderDebuggingAdminPage();
    const importDocument = {
      format: "wiseeff.debug-node-catalog.v2",
      source: {},
      counts: { modules: 1, nodes: 1, bindings: 0 },
      modules: [{ name: "Battery" }],
      nodes: [{ name: "Cycle count", moduleNamePath: ["Battery"] }]
    };
    apiClient.post.mockResolvedValue({
      item: {
        canSubmit: false,
        previewDigest: null,
        format: "wiseeff.debug-node-catalog.v2",
        sourceOrganization: null,
        targetOrganizationId: "org-chargelab",
        fileCounts: { modules: 1, nodes: 1, bindings: 0 },
        declaredCounts: { modules: 1, nodes: 1, bindings: 0 },
        modules: { created: 0, updated: 0, unchanged: 1 },
        nodes: { created: 0, updated: 1, unchanged: 0 },
        bindings: { created: 0, updated: 0, unchanged: 0 },
        details: [],
        detailsTruncated: false,
        countConflicts: [],
        conflicts: [
          {
            code: "duplicate-target-claim",
            location: "nodes[1]",
            message: "Node \"Cycle count\" resolves to the same target node as nodes[0]."
          }
        ],
        warnings: []
      }
    });

    await screen.findByText("Fast charge current");
    const fileInput = screen.getByLabelText("导入节点文件") as HTMLInputElement;
    fireEvent.change(fileInput, {
      target: {
        files: [
          {
            name: "conflict.json",
            type: "application/json",
            text: async () => JSON.stringify(importDocument)
          } as File
        ]
      }
    });

    const dialog = await screen.findByRole("dialog", { name: "导入预览" });
    expect(within(dialog).getByText(/阻断冲突/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "确认导入" })).toBeDisabled();
    expect(apiClient.post).not.toHaveBeenCalledWith(
      "/api/v1/debugging/admin/catalog/import",
      expect.anything()
    );
  });

  it("treats a lost submit response as unknown and re-previews instead of claiming a result", async () => {
    const apiClient = renderDebuggingAdminPage();
    const importDocument = {
      format: "wiseeff.debug-node-catalog.v2",
      source: {},
      counts: { modules: 0, nodes: 1, bindings: 0 },
      modules: [],
      nodes: [{ name: "Imported node", moduleNamePath: [], description: "" }]
    };
    const preview = {
      canSubmit: true,
      previewDigest: "digest-lost",
      format: "wiseeff.debug-node-catalog.v2",
      sourceOrganization: null,
      targetOrganizationId: "org-chargelab",
      fileCounts: { modules: 0, nodes: 1, bindings: 0 },
      declaredCounts: { modules: 0, nodes: 1, bindings: 0 },
      modules: { created: 0, updated: 0, unchanged: 0 },
      nodes: { created: 1, updated: 0, unchanged: 0 },
      bindings: { created: 0, updated: 0, unchanged: 0 },
      details: [],
      detailsTruncated: false,
      conflicts: [],
      countConflicts: [],
      warnings: []
    };
    let previewCalls = 0;
    apiClient.post.mockImplementation((path: string) => {
      if (path.endsWith("/import-preview")) {
        previewCalls += 1;
        // The second preview reflects the state after the lost response: the node now
        // exists, so the file has nothing left to create.
        return Promise.resolve({
          item: previewCalls === 1
            ? preview
            : {
                ...preview,
                previewDigest: "digest-after",
                nodes: { created: 0, updated: 0, unchanged: 1 }
              }
        });
      }
      return Promise.reject(new TypeError("Failed to fetch"));
    });

    await screen.findByText("Fast charge current");
    fireEvent.change(screen.getByLabelText("导入节点文件") as HTMLInputElement, {
      target: {
        files: [
          {
            name: "lost.json",
            type: "application/json",
            text: async () => JSON.stringify(importDocument)
          } as File
        ]
      }
    });

    const dialog = await screen.findByRole("dialog", { name: "导入预览" });
    fireEvent.click(within(dialog).getByRole("button", { name: "确认导入" }));

    // The UI must not claim success or rollback, and must ask the server for the truth.
    await waitFor(() => expect(within(dialog).getByRole("status", { name: "导入结果提示" })).toHaveTextContent("提交结果未知"));
    expect(within(dialog).getByRole("status", { name: "导入结果提示" })).toHaveTextContent("不要重复提交");
    await waitFor(() => expect(previewCalls).toBeGreaterThanOrEqual(2));
    expect(await within(dialog).findByText(/不变 1/)).toBeInTheDocument();
  });

  it("retries only the list read after a confirmed import succeeds and refresh fails", async () => {
    const api = renderDebuggingAdminPage();
    await screen.findByText("Fast charge current");
    const counts = { modules: 0, nodes: 1, bindings: 0 };
    const none = { created: 0, updated: 0, unchanged: 0 };
    const document = { format: "wiseeff.debug-node-catalog.v2", counts, nodes: [{ name: "New node" }], modules: [] };
    const preview = {
      canSubmit: true, previewDigest: "reviewed", format: document.format, fileCounts: counts,
      nodes: { ...none, created: 1 }, modules: none, bindings: none,
      details: [], conflicts: [], countConflicts: [], warnings: [], targetOrganizationId: "org-chargelab"
    };
    api.post.mockResolvedValueOnce({ item: preview }).mockResolvedValueOnce({ item: {
      nodesCreated: 1, nodesUpdated: 0, nodesUnchanged: 0, modulesCreated: 0, modulesUpdated: 0,
      modulesUnchanged: 0, bindingsCreated: 0, bindingsUpdated: 0, bindingsUnchanged: 0
    } });
    const file = { name: "import.json", text: async () => JSON.stringify(document) };
    fireEvent.change(screen.getByLabelText("导入节点文件"), { target: { files: [file] } });
    const dialog = await screen.findByRole("dialog", { name: "导入预览" });
    api.get.mockRejectedValueOnce(new Error("read interrupted"));
    const confirm = within(dialog).getByRole("button", { name: "确认导入" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    const failure = await screen.findByRole("alert");
    expect(failure).toHaveTextContent("无法加载可调节点目录");
    expect(failure).toHaveTextContent("导入已完成");
    expect(screen.queryByText("Fast charge current")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "新增节点" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "模块管理" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("导入节点文件")).toBeDisabled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(within(failure).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "导入节点" })).toBeEnabled());
    expect(screen.getByText("Fast charge current")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新增节点" })).toBeEnabled();
    expect(api.post.mock.calls).toEqual([
      ["/api/v1/debugging/admin/catalog/import-preview", document],
      ["/api/v1/debugging/admin/catalog/import", { document, previewDigest: "reviewed" }]
    ]);
  });

  it.each(["编辑", "禁用", "模块管理"])("cancels a delayed first preview on %s without stacking dialogs", async action => {
    const api = renderDebuggingAdminPage();
    await screen.findByText("Fast charge current");
    let rejectPreview!: () => void;
    api.post.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      rejectPreview = () => reject(new Error("late response"));
    }));
    const file = { name: "pending.json", text: async () => "{}" };
    fireEvent.change(screen.getByLabelText("导入节点文件"), { target: { files: [file] } });
    await waitFor(() => expect(api.post).toHaveBeenCalledOnce());
    const row = findTableRowByText("Fast charge current");
    if (action === "禁用") {
      await userEvent.click(within(row).getByRole("button", { name: /：更多$/ }));
      await userEvent.click(screen.getByRole("menuitem", { name: /禁用 Fast charge current/ }));
    } else if (action === "编辑") {
      fireEvent.click(row);
    } else {
      fireEvent.click(screen.getByRole("button", { name: action }));
    }
    const editor = await screen.findByRole("dialog");
    expect(screen.queryByText("正在读取文件并预览节点差异…")).not.toBeInTheDocument();
    await act(async () => rejectPreview());
    expect(screen.getByRole("dialog")).toBe(editor);
    expect(screen.queryByRole("dialog", { name: "导入预览" })).not.toBeInTheDocument();
    expect(api.post).toHaveBeenCalledOnce();
    expect(api.patch).not.toHaveBeenCalled();
  });

  it("retries the parsed file after preview failure and ignores a response after Escape", async () => {
    const api = renderDebuggingAdminPage();
    await screen.findByText("Fast charge current");
    let failRetry!: () => void;
    api.post.mockRejectedValueOnce(new Error("offline")).mockImplementationOnce(
      () => new Promise((_resolve, reject) => { failRetry = () => reject(new Error("late failure")); })
    );
    const document = { format: "wiseeff.debug-node-catalog.v2", nodes: [], modules: [] };
    const file = { name: "retry.json", text: vi.fn().mockResolvedValue(JSON.stringify(document)) };
    fireEvent.change(screen.getByLabelText("导入节点文件"), { target: { files: [file] } });
    const dialog = await screen.findByRole("dialog", { name: "导入预览" });
    expect(within(dialog).getByText(file.name)).toBeVisible();
    const retry = within(dialog).getByRole("button", { name: "重新预览" });
    retry.focus();
    await userEvent.keyboard("{Enter}");
    expect(dialog).toHaveFocus();
    expect(file.text).toHaveBeenCalledOnce();
    expect(api.post.mock.calls).toEqual(Array(2).fill(["/api/v1/debugging/admin/catalog/import-preview", document]));
    expect(within(dialog).getByRole("button", { name: "确认导入" })).toBeDisabled();
    await userEvent.keyboard("{Escape}");
    await act(async () => failRetry());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(api.post).toHaveBeenCalledTimes(2);
  });

  it("discards stale file reads and stale previews after a replacement", async () => {
    const api = renderDebuggingAdminPage();
    await screen.findByText("Fast charge current");
    let finishRead!: () => void;
    let failFirstPreview!: () => void;
    api.post.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      failFirstPreview = () => reject(new Error("old preview"));
    }));
    const input = screen.getByLabelText("导入节点文件");
    const choose = (name: string, text: () => Promise<string>) =>
      fireEvent.change(input, { target: { files: [{ name, text }] } });
    choose("old.json", () => new Promise(resolve => { finishRead = () => resolve("{}"); }));
    choose("replaced.json", async () => "{}");
    await waitFor(() => expect(api.post).toHaveBeenCalledOnce());
    choose("current.json", async () => "{malformed");
    const dialog = await screen.findByRole("dialog", { name: "导入预览" });
    await act(async () => {
      finishRead();
      failFirstPreview();
    });
    expect(dialog).toHaveTextContent("current.json");
    expect(within(dialog).getByRole("alert")).toHaveTextContent("文件不是有效的 JSON。");
    expect(api.post).toHaveBeenCalledOnce();
  });

  it("reports an invalid JSON file without calling the preview endpoint", async () => {
    const apiClient = renderDebuggingAdminPage();

    await screen.findByText("Fast charge current");
    const fileInput = screen.getByLabelText("导入节点文件") as HTMLInputElement;
    fireEvent.change(fileInput, {
      target: {
        files: [
          {
            name: "broken.json",
            type: "application/json",
            text: async () => "{ not json"
          } as File
        ]
      }
    });

    const dialog = await screen.findByRole("dialog", { name: "导入预览" });
    expect(within(dialog).getByRole("alert")).toHaveTextContent("文件不是有效的 JSON。");
    expect(within(dialog).queryByRole("button", { name: "重新预览" })).not.toBeInTheDocument();
    expect(apiClient.post).not.toHaveBeenCalledWith(
      "/api/v1/debugging/admin/catalog/import-preview",
      expect.anything()
    );
  });

  it("disables nodes through confirmation dialog", async () => {
    const apiClient = renderDebuggingAdminPage();

    await screen.findByText("Fast charge current");
    await userEvent.click(within(findTableRowByText("Fast charge current")).getByRole("button", { name: /：更多$/ }));
    await userEvent.click(screen.getByRole("menuitem", { name: /禁用 Fast charge current/ }));
    const confirmation = screen.getByRole("dialog", { name: /禁用节点/ });
    const disable = within(confirmation).getByRole("button", { name: "禁用" });
    expect(disable).toHaveAttribute("data-destructive", "true");
    expect(apiClient.patch).not.toHaveBeenCalled();
    fireEvent.click(disable);

    await waitFor(() =>
      expect(apiClient.patch).toHaveBeenCalledWith(
        "/api/v1/debugging/admin/nodes/node-1",
        { enabled: false }
      )
    );
  });

  it("deletes an unused node after explicit confirmation and removes it from the catalog", async () => {
    const apiClient = renderDebuggingAdminPage();

    await screen.findByText("Fast charge current");
    await userEvent.click(within(findTableRowByText("Fast charge current")).getByRole("button", { name: /：更多$/ }));
    await userEvent.click(screen.getByRole("menuitem", { name: /删除 Fast charge current/ }));

    expect(screen.getByRole("dialog", { name: /永久删除节点/ })).toBeInTheDocument();
    expect(screen.getByText(/同时删除该节点的 HDC \/ ADB 路径绑定/)).toBeInTheDocument();
    expect(screen.getByText(/全部调试历史记录/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "删除节点" }));

    await waitFor(() => expect(apiClient.delete).toHaveBeenCalledWith("/api/v1/debugging/admin/nodes/node-1"));
    await waitFor(() => expect(screen.queryByText("Fast charge current")).not.toBeInTheDocument());
    expect(screen.getByText("节点已删除")).toBeInTheDocument();
  });

  it("does not submit the same deletion twice while the request is pending", async () => {
    const apiClient = renderDebuggingAdminPage();
    let resolveDelete: (() => void) | undefined;
    apiClient.delete.mockImplementationOnce(
      () => new Promise<void>((resolve) => {
        resolveDelete = resolve;
      })
    );

    await screen.findByText("Fast charge current");
    await userEvent.click(within(findTableRowByText("Fast charge current")).getByRole("button", { name: /：更多$/ }));
    await userEvent.click(screen.getByRole("menuitem", { name: /删除 Fast charge current/ }));
    const confirmButton = screen.getByRole("button", { name: "删除节点" });
    fireEvent.click(confirmButton);
    fireEvent.click(confirmButton);

    expect(apiClient.delete).toHaveBeenCalledTimes(1);
    resolveDelete?.();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /永久删除节点/ })).not.toBeInTheDocument());
  });

  it("refreshes the catalog when a concurrent deletion returns not found", async () => {
    const apiClient = renderDebuggingAdminPage();
    apiClient.delete.mockRejectedValueOnce(new WiseEffApiError("NOT_FOUND", "Debug node was not found.", {}, "request-delete"));
    apiClient.get.mockImplementation((path: string) => {
      if (path === "/api/v1/debugging/admin/modules") {
        return Promise.resolve({ items: [{ name: "Battery Charging", description: "", scope: "" }] });
      }
      return Promise.resolve({ items: [] });
    });

    await screen.findByText("Fast charge current");
    await userEvent.click(within(findTableRowByText("Fast charge current")).getByRole("button", { name: /：更多$/ }));
    await userEvent.click(screen.getByRole("menuitem", { name: /删除 Fast charge current/ }));
    fireEvent.click(screen.getByRole("button", { name: "删除节点" }));

    await waitFor(() => expect(screen.queryByRole("dialog", { name: /永久删除节点/ })).not.toBeInTheDocument());
    expect(screen.queryByText("Fast charge current")).not.toBeInTheDocument();
    expect(screen.getByText("节点已不存在，列表已刷新")).toBeInTheDocument();
    expect(apiClient.get).toHaveBeenCalledWith("/api/v1/debugging/admin/nodes?includeArchived=true");
  });

  it("keeps the node and confirmation dialog open when deletion fails", async () => {
    const apiClient = renderDebuggingAdminPage();
    apiClient.delete.mockRejectedValueOnce(
      new WiseEffApiError(
        "INTERNAL_ERROR",
        "Debug node deletion failed.",
        { nodeId: "node-1" },
        "request-delete"
      )
    );

    await screen.findByText("Fast charge current");
    await userEvent.click(within(findTableRowByText("Fast charge current")).getByRole("button", { name: /：更多$/ }));
    await userEvent.click(screen.getByRole("menuitem", { name: /删除 Fast charge current/ }));
    fireEvent.click(screen.getByRole("button", { name: "删除节点" }));

    const dialog = screen.getByRole("dialog", { name: /永久删除节点/ });
    expect(await within(dialog).findByText("永久删除调试节点失败，请稍后重试。")).toBeInTheDocument();
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveAccessibleName("永久删除节点 Fast charge current");
    expect(dialog).toHaveAccessibleDescription(/全部调试历史记录/);
  });

  it("round-trips the unified mock draft without losing the other protocol or its notes", async () => {
    const seed = {
      ...adminState.configDraft.debugParameters[0]!,
      bindings: [
        { protocol: "hdc" as const, nodePath: "/sys/hdc/original", accessMode: "RW" as const, enabled: true, notes: "primary" },
        { protocol: "adb" as const, nodePath: "/sys/adb/original", accessMode: "RO" as const, enabled: true, notes: "fallback" }
      ]
    };
    function MockPage() {
      const [state, dispatch] = useReducer(reducer, { ...adminState, configDraft: { ...adminState.configDraft, debugParameters: [seed] } });
      return <TopBarActionsContext.Provider value={{ setActions: vi.fn(), setLeadingActions: vi.fn() }}>
        <DebuggingAdminPage state={state} dispatch={dispatch} onNavigate={vi.fn()} search="" area="nodes" runtimeMode="mock" />
      </TopBarActionsContext.Provider>;
    }
    render(<MockPage />);
    await userEvent.click(within(screen.getByRole("row", { name: new RegExp(seed.name) })).getByRole("button", { name: /^编辑$/ }));
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "Unified mock node" } });
    fireEvent.change(screen.getByLabelText("HDC 节点路径"), { target: { value: "/sys/hdc/updated" } });
    fireEvent.click(screen.getByLabelText("启用 ADB 协议"));
    fireEvent.click(screen.getByRole("button", { name: /^保存$/ }));
    const row = await screen.findByRole("row", { name: /Unified mock node/ });
    await userEvent.click(within(row).getByRole("button", { name: /^编辑$/ }));
    expect(screen.getByLabelText("HDC 节点路径")).toHaveValue("/sys/hdc/updated");
    expect(screen.getByLabelText("ADB 节点路径")).toHaveValue("/sys/adb/original");
    expect(screen.getByLabelText("启用 ADB 协议")).not.toBeChecked();
    await userEvent.click(screen.getByRole("button", { name: /^ADB 更多配置$/ }));
    expect(screen.getByLabelText("ADB 备注")).toHaveValue("fallback");
  });

  it("converges mock deletion with the shared debug-parameter state", async () => {
    const dispatch = vi.fn();
    const node = adminState.configDraft.debugParameters[0]!;
    render(
      <TopBarActionsContext.Provider value={{ setActions: vi.fn(), setLeadingActions: vi.fn() }}>
        <DebuggingAdminPage
          state={adminState}
          dispatch={dispatch}
          onNavigate={vi.fn()}
          search=""
          area="nodes"
          runtimeMode="mock"
        />
      </TopBarActionsContext.Provider>
    );

    const row = await screen.findByRole("row", { name: new RegExp(node.name) });
    await userEvent.click(within(row).getByRole("button", { name: /：更多$/ }));
    await userEvent.click(screen.getByRole("menuitem", { name: new RegExp(`删除 ${node.name}`) }));
    fireEvent.click(screen.getByRole("button", { name: "删除节点" }));

    expect(dispatch).toHaveBeenCalledWith({ type: "DELETE_DEBUG_PARAMETER", parameterId: node.id });
    await waitFor(() => expect(screen.queryByRole("row", { name: new RegExp(node.name) })).not.toBeInTheDocument());
  });
});
