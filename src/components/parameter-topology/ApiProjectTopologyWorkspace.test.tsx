import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode, useState, type ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ParameterTopologyRepository } from "@/application/ports/ParameterTopologyRepository";
import type { ParameterCatalogRepository } from "@/application/ports/ParameterCatalogRepository";
import {
  TOPOLOGY_TEACHING_BINDINGS,
  TOPOLOGY_TEACHING_EFFECTIVE_NODES,
  TOPOLOGY_TEACHING_SOURCE_NODES
} from "./topologyTeachingFixtures";
import type { ProjectParameterBinding } from "@/domain/parameter-topology/types";
import { driverFallbackModuleId } from "@/domain/parameter-topology/moduleRegistry";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import { ApiProjectTopologyWorkspace as ProductionApiProjectTopologyWorkspace } from "./ApiProjectTopologyWorkspace";
import {
  createTestModuleRegistryRepository,
  createTestParameterFileRepository,
  createTestParameterRepository,
  createTestParameterTopologyRepository
} from "@/test/harness";

const httpTestSeams = vi.hoisted(() => {
  const moduleRegistryRepository = {
    getRegistry: vi.fn().mockResolvedValue({ modules: [], mappings: [] })
  };
  const parameterFileRepository = {
    listFiles: vi.fn().mockResolvedValue([]),
    downloadVersion: vi.fn().mockResolvedValue({
      contentType: "text/plain",
      fileName: "unused.dts",
      bytes: new Uint8Array()
    })
  };
  const parameterRepository = {
    listDrafts: vi.fn().mockResolvedValue([]),
    deleteDraft: vi.fn().mockResolvedValue(undefined)
  };
  const createHttpParameterModuleRegistryRepository = vi.fn(() => moduleRegistryRepository);
  const createHttpParameterRepository = vi.fn(() => parameterRepository);
  const resolveParameterFileRepository = vi.fn(() => parameterFileRepository);
  const fetchCalls: string[] = [];
  const fetchSentinel = vi.fn((input: RequestInfo | URL) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    fetchCalls.push(url);
    return Promise.reject(
      new Error(`Unexpected fetch in ApiProjectTopologyWorkspace.test.tsx: ${url}`)
    );
  });

  return {
    moduleRegistryRepository,
    parameterFileRepository,
    parameterRepository,
    createHttpParameterModuleRegistryRepository,
    createHttpParameterRepository,
    resolveParameterFileRepository,
    fetchCalls,
    fetchSentinel
  };
});

vi.mock("@/infrastructure/http/parameterModuleRegistryClient", () => ({
  createHttpParameterModuleRegistryRepository: httpTestSeams.createHttpParameterModuleRegistryRepository
}));

vi.mock("@/infrastructure/http/parameterClient", () => ({
  createHttpParameterRepository: httpTestSeams.createHttpParameterRepository
}));

vi.mock("@/application/parameters/parameterFileRuntime", () => ({
  resolveParameterFileRepository: httpTestSeams.resolveParameterFileRepository
}));

type WorkspaceProps = ComponentProps<typeof ProductionApiProjectTopologyWorkspace>;
type TestWorkspaceProps = WorkspaceProps & { useRuntimeDefaultsForTest?: boolean };

/**
 * Default test entry: every render owns fresh production mock adapters.
 * The one runtime-construction sentinel opts out so it can assert the imported
 * API factories without allowing the rest of the suite to share their state.
 */
function ApiProjectTopologyWorkspace({
  useRuntimeDefaultsForTest = false,
  ...props
}: TestWorkspaceProps) {
  if (useRuntimeDefaultsForTest) {
    return <ProductionApiProjectTopologyWorkspace {...props} />;
  }
  return <ApiProjectTopologyWorkspaceWithFreshPorts {...props} />;
}

function ApiProjectTopologyWorkspaceWithFreshPorts(props: WorkspaceProps) {
  const [moduleRegistryRepository] = useState(() =>
    createTestModuleRegistryRepository({
      getRegistry: vi.fn().mockResolvedValue({ modules: [], mappings: [] })
    })
  );
  const [parameterFileRepository] = useState(() => createTestParameterFileRepository());
  const [parameterRepository] = useState(() =>
    createTestParameterRepository({
      listDrafts: vi.fn().mockResolvedValue([]),
      deleteDraft: vi.fn().mockResolvedValue(undefined)
    })
  );

  return (
    <ProductionApiProjectTopologyWorkspace
      moduleRegistryRepository={moduleRegistryRepository}
      parameterFileRepository={parameterFileRepository}
      listDrafts={parameterRepository.listDrafts}
      deleteDraft={parameterRepository.deleteDraft}
      {...props}
    />
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
});

function createRepository(
  overrides: Partial<ParameterTopologyRepository> = {}
): ParameterTopologyRepository {
  return createTestParameterTopologyRepository({
    listBindings: vi.fn().mockResolvedValue(TOPOLOGY_TEACHING_BINDINGS),
    getTopology: vi.fn<ParameterTopologyRepository["getTopology"]>(async (projectId, configSetId, revisionId, view, options) => {
      if (view === "source") {
        return {
          view: "source" as const,
          revisionId: revisionId === "current" ? "rev-real-1" : revisionId,
          configSetId,
          projectId,
          status: "resolved",
          incompleteBase: false,
          diagnostics: [],
          nodes: TOPOLOGY_TEACHING_SOURCE_NODES
        };
      }
      return {
        view: "effective" as const,
        revisionId: revisionId === "current" ? "rev-real-1" : revisionId,
        primaryDtsSource: { fileId: "product", fileVersionId: "frozen-overlay", sourceName: "overlay.dts", versionNumber: 2 },
        configSetId,
        projectId,
        status: "resolved",
        incompleteBase: false,
        diagnostics: [],
        nodes: TOPOLOGY_TEACHING_EFFECTIVE_NODES
          .filter(node => !options?.logicalNodeId || node.logicalNodeId === options.logicalNodeId)
          .map(node => ({ ...node, effects: node.effects.map(effect => {
            const occurrence = TOPOLOGY_TEACHING_SOURCE_NODES.find(source => source.id === effect.nodeOccurrenceId);
            if (!occurrence?.fileName) return effect;
            const property = occurrence.properties.find(row => row.id === effect.propertyOccurrenceId);
            return { ...effect, source: { fileId: "overlay", fileVersionId: occurrence.fileVersionId,
              sourceName: occurrence.fileName, startLine: property?.startLine, nodePath: occurrence.nodePath } };
          }) }))
      };
    }),
    listMappingTasks: vi.fn().mockResolvedValue([]),
    createBindingDraft: vi.fn().mockResolvedValue({
      draftId: "draft-1",
      parameterId: "binding-sc8562-gpio-int",
      candidateRevisionId: "rev-candidate-2",
      rawText: "<&gpio13 29 0>",
      action: "set",
      parameterSpecId: "spec-sc8562-gpio-int",
      projectParameterBindingId: "binding-sc8562-gpio-int",
      writeTarget: { role: "overlay", propertyKey: "gpio_int", targetRef: "sc8562" },
      overlayFileId: "file-overlay",
      overlayFileName: "overlay.dts"
    }),
    ...overrides
  });
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}


async function openParameterEditor(workspace: HTMLElement, name: RegExp) {
  // Query only the labelled action while the tree refreshes, then check its
  // button role, visibility and accessible name before using it.
  const action = await within(workspace).findByLabelText(name, { selector: "button" });
  expect(action).toHaveRole("button");
  expect(action).toBeVisible();
  expect(action).toHaveAccessibleName(name);
  fireEvent.click(action);
  return screen.findByRole("dialog", { name: /参数详情/ });
}

async function createGpioDraftFromWorkbench(
  workspace: HTMLElement,
  fireEvent: typeof import("@testing-library/react").fireEvent,
  input: { reason: string; rawValue?: string; action?: "delete"; editButtonName?: RegExp }
) {
  const editName = input.editButtonName ?? /参数详情 gpio_int（未分类 · sc8562/;
  const draftDialog = await openParameterEditor(workspace, editName);
  if (input.action === "delete") {
    fireEvent.click(within(draftDialog).getByRole("button", { name: "移除属性" }));
  } else {
    fireEvent.change(within(draftDialog).getByRole("textbox", { name: "目标值" }), {
      target: { value: input.rawValue ?? "<&gpio13 30 0>" }
    });
  }
  fireEvent.change(within(draftDialog).getByRole("textbox", { name: "修改原因" }), {
    target: { value: input.reason }
  });
  const footer = draftDialog.querySelector("footer")!;
  const save = within(footer).getByRole("button", { name: "保存草稿" });
  expect(save).toHaveAttribute("data-primary-action", "true");
  fireEvent.click(save);
  return draftDialog;
}

async function expectGpioEditorPermission(workspace: HTMLElement, enabled: boolean) {
  const dialog = screen.queryByRole("dialog", { name: /参数详情/ })
    ?? await openParameterEditor(workspace, /参数详情 gpio_int（未分类 · sc8562/);
  const editor = within(dialog).getByRole("textbox", { name: "目标值" });
  await waitFor(() => enabled ? expect(editor).toBeEnabled() : expect(editor).toBeDisabled());
}

async function waitForDtsWorkspace(attribute: "data-config-set-id" | "data-revision-id", expected: string) {
  const workspace = await waitFor(() => {
    const current = screen.getByLabelText("DTS 参数工作台", { selector: `[${attribute}]` });
    expect(current).toHaveAttribute(attribute, expected);
    return current;
  });
  expect(workspace).toHaveRole("region");
  expect(workspace).toHaveAccessibleName("DTS 参数工作台");
  expect(workspace).toBeVisible();
  return workspace;
}

describe("ApiProjectTopologyWorkspace", () => {
  it.each(["integer", "boolean"])("reviews an initial %s declaration separately from existing binding drafts", async shape => {
    const binding = { ...TOPOLOGY_TEACHING_BINDINGS[0], id: "default-test", propertyKey: "optional_limit",
      rawValue: "", effectiveValue: { kind: "empty" }, usesDriverDefault: true, driverDefaultShape: shape };
    const disabled = { ...binding, id: "default-disabled", logicalNodeId: "logical-mt5788", propertyKey: "disabled_limit" };
    const topology = createRepository({ listBindings: vi.fn().mockResolvedValue([binding, disabled]),
      getTopology: async () => ({
        projectId: "aurora", configSetId: "config", revisionId: "rev-real-1", view: "effective", status: "resolved",
        nodes: TOPOLOGY_TEACHING_EFFECTIVE_NODES.map(node => node.logicalNodeId === binding.logicalNodeId
          ? { ...node, parentLogicalNodeId: "logical-amba", enablement: undefined, effects: [] } : node)
      }) });
    const rawText = shape === "integer" ? "<0>" : "";
    const before = "/ {};";
    const after = before + "\n&sc8562 { optional_limit" + (rawText ? " = " + rawText : "") + "; };";
    const draft = { fileId: "file", fileName: "overlay.dts", baseVersionId: "base", configRevisionId: "rev-real-1",
      before, after, beforeValue: null, afterValue: rawText, action: "set" };
    const prepare = vi.fn().mockResolvedValue(draft);
    const createCandidate = vi.fn().mockResolvedValue({ id: "candidate", status: "ready" });
    const submit = vi.fn().mockRejectedValueOnce(new Error("提交失败")).mockResolvedValue({ status: "pending" });
    const files = createTestParameterFileRepository({ prepareProjectLocalOverride: prepare, createCandidate,
      getCandidateSourcePreview: vi.fn().mockResolvedValue({ ...draft, configSetId: "config", kind: "source_revision",
        candidateId: "candidate", proofToken: "proof", canSubmit: true, reviewers: [{ userId: "r", name: "审核人" }] }),
      submitCandidateSourceReview: submit });
    const view = render(<ApiProjectTopologyWorkspace projectId="aurora" canEdit topologyRepository={topology}
      parameterFileRepository={files} listConfigSets={async () => [{ id: "config", name: "default" }]} />);
    expect(await screen.findByText("驱动默认值")).toBeVisible();
    expect(screen.queryByText("disabled_limit")).toBeNull();
    const dialog = within(await openParameterEditor(view.container, /参数详情 optional_limit/));
    expect(dialog.getByLabelText("当前生效值")).toHaveTextContent("驱动默认值");
    expect(dialog.queryByText("移除属性")).toBeNull();
    expect(dialog.queryByText("保存草稿")).toBeNull();
    const preview = dialog.getByRole("button", { name: "预览首次配置" });
    expect(preview).toBeDisabled();
    fireEvent.change(dialog.getByLabelText("修改原因"), { target: { value: "首配" } });
    if (shape === "integer") {
      expect(preview).toBeDisabled();
      const field = dialog.getByLabelText("目标值");
      expect(field).toHaveValue("");
      fireEvent.change(field, { target: { value: "0" } });
    }
    await waitFor(() => expect(preview).toBeEnabled());
    fireEvent.click(preview);
    const confirm = await screen.findByRole("dialog", { name: "核对首次配置" });
    expect(await within(confirm).findByRole("region", { name: "项目 DTS 修改差异" })).toHaveTextContent("optional_limit");
    const send = within(confirm).getByRole("button", { name: "提交审核" });
    await waitFor(() => expect(send).toBeEnabled());
    const intent = { action: "set", driverDefaultId: binding.id, expectedConfigRevisionId: draft.configRevisionId,
      logicalNodeId: binding.logicalNodeId, propertyName: binding.propertyKey, rawText };
    expect(prepare).toHaveBeenCalledWith("aurora", "config", intent);
    expect(createCandidate).toHaveBeenCalledWith("aurora", expect.objectContaining({ localOverride: intent, intent: "source_revision" }));
    expect(submit).not.toHaveBeenCalled();
    fireEvent.click(send);
    fireEvent.click(await within(confirm).findByRole("button", { name: "重试同一提交" }));
    expect(await dialog.findByText(/首次配置已提交软件审核/)).toBeVisible();
    expect(submit).toHaveBeenCalledWith("aurora", "candidate", expect.objectContaining({
      expectedCurrentVersionId: "base", expectedProofToken: "proof", assignedToUserId: "r", reason: "首配"
    }));
    expect(submit.mock.calls[0]).toEqual(submit.mock.calls[1]);
    expect(topology.createBindingDraft).not.toHaveBeenCalled();
  });

  it("explains missing project editing access without presenting a temporary lock or draft controls", async () => {
    const view = render(<ApiProjectTopologyWorkspace projectId="aurora" canEdit={false} topologyRepository={createRepository()}
      listConfigSets={async () => [{ id: "config-1", name: "default" }]} />);
    const dialog = within(await openParameterEditor(view.container, /参数详情 gpio_int（未分类 · sc8562/));
    expect(dialog.getByText(/组织管理 → 项目权限/)).toBeVisible();
    expect(dialog.queryByText(/已有输入已保留/)).not.toBeInTheDocument();
    expect(dialog.queryByRole("button", { name: "保存草稿" })).not.toBeInTheDocument();
    expect(dialog.queryByRole("textbox", { name: "修改原因" })).not.toBeInTheDocument();
    expect(dialog.getByRole("tab", { name: "配置来源" })).toBeVisible();
  });

  it.each(["search", "resume"])("pages within one revision and defers global reads until %s", async (action) => {
    const source = createRepository();
    const getManagedPage = vi.fn<NonNullable<ParameterTopologyRepository["getManagedPage"]>>(
      async (projectId, configSetId, revisionId, offset) => ({
        tree: await source.getTopology(projectId, configSetId, revisionId, "effective"),
        bindings: [TOPOLOGY_TEACHING_BINDINGS[offset ? 1 : 0]],
        total: 201,
        offset
      })
    );
    const topologyRepository = createRepository({ getManagedPage });
    const listCandidates = vi.fn().mockResolvedValue({ items: [] });
    render(<ApiProjectTopologyWorkspace projectId="aurora" canEdit topologyRepository={topologyRepository}
      listConfigSets={async () => [{ id: "config-1", name: "default" }]}
      reloadRepository={{ listCandidates }} onNavigate={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "下一页" }));
    await screen.findByText("第 2 / 2 页");
    expect(getManagedPage.mock.calls).toEqual([
      ["aurora", "config-1", "current", 0, 200],
      ["aurora", "config-1", "rev-real-1", 200, 200]
    ]);
    expect(topologyRepository.getTopology).not.toHaveBeenCalled();
    expect(topologyRepository.listBindings).not.toHaveBeenCalled();
    expect(listCandidates).not.toHaveBeenCalled();
    if (action === "search") {
      fireEvent.change(screen.getByRole("searchbox", { name: "搜索 DTS 参数" }), { target: { value: "sc8562" } });
    } else {
      fireEvent.click(screen.getByRole("button", { name: /参数详情 gpio_int/ }));
      fireEvent.change(screen.getByRole("textbox", { name: "修改原因" }), { target: { value: "Keep this edit" } });
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "关闭" }));
      fireEvent.click(screen.getByRole("button", { name: "上一页" }));
      await screen.findByText("第 1 / 2 页");
      expect(topologyRepository.listBindings).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: /继续未保存修改/ }));
    }
    await waitFor(() => expect(topologyRepository.listBindings).toHaveBeenCalledWith("aurora", "rev-real-1", true));
    expect(topologyRepository.getTopology).toHaveBeenCalledWith("aurora", "config-1", "rev-real-1", "effective", { scope: "managed" });
    await waitFor(() => expect(screen.queryByText("加载全部参数")).not.toBeInTheDocument());
    if (action === "resume") {
      expect(await screen.findByRole("textbox", { name: "修改原因" })).toHaveValue("Keep this edit");
    } else {
      expect(await screen.findByRole("button", { name: /参数详情 gpio_int（未分类 · sc8562/ })).toBeVisible();
    }
  });

  it("defers restoration of drafts outside the first page until explicitly requested", async () => {
    const source = createRepository();
    const topologyRepository = createRepository({
      getManagedPage: async (projectId, configSetId, revisionId, offset) => ({
        tree: await source.getTopology(projectId, configSetId, revisionId, "effective"),
        bindings: [TOPOLOGY_TEACHING_BINDINGS[1]],
        total: 201,
        offset
      })
    });
    const value = {
      id: "off-page", projectId: "aurora", projectParameterBindingId: "binding-sc8562-gpio-int",
      candidateConfigRevisionId: "rev-persisted", targetValue: "<&gpio13 30 0>",
      reason: "Cross page draft", updatedAt: "2026-10-09T08:00:00.000Z"
    };
    render(<ApiProjectTopologyWorkspace projectId="aurora" canEdit topologyRepository={topologyRepository}
      listConfigSets={async () => [{ id: "config-1", name: "default" }]}
      listDrafts={vi.fn().mockResolvedValue([value])} />);
    const restore = await screen.findByRole("button", { name: "恢复项目草稿" });
    expect(topologyRepository.listBindings).not.toHaveBeenCalled();
    expect(topologyRepository.getTopology).not.toHaveBeenCalled();
    fireEvent.click(restore);
    const tray = await screen.findByRole("region", { name: "参数修改提交" });
    expect(within(tray).getByText(value.reason)).toBeVisible();
    expect(topologyRepository.listBindings).toHaveBeenCalledWith("aurora", "rev-persisted", true);
  });

  it("offers the handoff only for the eligible binding and its effective revision", async () => {
    const binding = TOPOLOGY_TEACHING_BINDINGS[0]!;
    const reloadItem = { bindingId: binding.id, projectId: "aurora", debuggable: true,
      protectedReferencePin: { kind: "canonical-pin", bindingId: binding.id, definitionRevisionId: binding.parameterSpecVersionId } };
    const listCandidates = vi.fn().mockResolvedValue({ items: [reloadItem] });
    const onNavigate = vi.fn();
    const props = { projectId: "aurora", topologyRepository: createRepository(),
      listConfigSets: async () => [{ id: "config-1", name: "configuration" }], onNavigate };
    const view = render(<ApiProjectTopologyWorkspace {...props} reloadRepository={{ listCandidates }} />);
    const openDetail = async (name: string) => {
      const dialog = await openParameterEditor(view.container, new RegExp(`参数详情 gpio_int（未分类 · ${name}`));
      fireEvent.mouseDown(within(dialog).getByRole("tab", { name: "配置来源" }));
      return within(dialog);
    };
    const eligible = await openDetail("sc8562");
    fireEvent.click(await eligible.findByRole("button", { name: "带入 DTS 调试" }));
    expect(onNavigate).toHaveBeenCalledWith(`/dts-reload?project=aurora&bindingIds=${binding.id}`);
    fireEvent.click(eligible.getByRole("button", { name: "关闭参数详情" }));
    const ineligible = await openDetail("mt5788");
    expect(screen.queryByRole("button", { name: "带入 DTS 调试" })).not.toBeInTheDocument();
    expect(listCandidates).toHaveBeenCalledTimes(1);
    fireEvent.click(ineligible.getByRole("button", { name: "关闭参数详情" }));
    const refreshed = await openDetail("sc8562");

    listCandidates.mockResolvedValueOnce({ items: [] });
    act(() => window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(listCandidates).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("button", { name: "带入 DTS 调试" })).not.toBeInTheDocument();
    act(() => window.dispatchEvent(new CustomEvent("wiseeff:canonical-requests-changed", { detail: { projectId: "aurora" } })));
    expect(await refreshed.findByRole("button", { name: "带入 DTS 调试" })).toBeInTheDocument();

    const changed = vi.fn().mockResolvedValue({ items: [{ ...reloadItem, protectedReferencePin: {
      ...reloadItem.protectedReferencePin, definitionRevisionId: "another-revision" } }] });
    view.rerender(<ApiProjectTopologyWorkspace {...props} reloadRepository={{ listCandidates: changed }} />);
    await waitFor(() => expect(changed).toHaveBeenCalledWith("aurora"));
    fireEvent.click(refreshed.getByRole("button", { name: "关闭参数详情" }));
    await openDetail("sc8562");
    expect(screen.queryByRole("button", { name: "带入 DTS 调试" })).not.toBeInTheDocument();
  });

  it("loads the resolved configuration set before opening its exact Binding", async () => {
    const binding = protectedJsonBinding();
    const repository = createRepository({ listBindings: vi.fn().mockResolvedValue([binding]) });
    render(<ApiProjectTopologyWorkspace projectId="aurora" requestedBindingId={binding.id} requestedConfigSetId="nondefault"
      topologyRepository={repository} listConfigSets={async () => [{ id: "default", name: "default" }, { id: "nondefault", name: "other" }]}
      canonicalRepository={protectedRepository(vi.fn().mockResolvedValue({ items: [binding] }))} />);
    await screen.findByRole("dialog");
    await waitFor(() => expect(repository.getTopology).toHaveBeenCalledWith("aurora", "nondefault", "current", "effective", { scope: "managed" }));
  });
  it("keeps topology loading in the shared task region", () => {
    render(<ApiProjectTopologyWorkspace projectId="aurora" topologyRepository={createRepository()}
      listConfigSets={() => new Promise(() => undefined)} />);
    expect(within(screen.getByRole("region", { name: "DTS 参数列表" })).getByRole("status"))
      .toHaveTextContent("正在加载项目拓扑与绑定…");
    expect(screen.queryByText("暂无模块分组")).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "DTS 参数列表" })).toHaveClass("dts-workbench-list");
    expect(within(screen.getByRole("group", { name: "工作台操作" })).getByRole("searchbox", { name: "搜索 DTS 参数" })).toBeDisabled();
  });
  const protectedJsonBinding = (projectId = "aurora", id = "json-current") => ({
    ...TOPOLOGY_TEACHING_BINDINGS[0],
    id,
    projectId,
    definitionId: "shared-definition",
    currentValueId: `${projectId}-${id}-current-value`,
    effectiveRevisionId: `${projectId}-json-source-revision`,
    propertyKey: `${projectId}_json_current`,
    locator: "/camera/tuning",
    effectiveValue: { kind: "json" as const, value: { exposure: 321 } },
    rawValue: '{"exposure":321}',
    displayName: null,
    description: null,
    documentation: null
  });

  const protectedRepository = (
    listProtectedProjectBindings: NonNullable<ParameterCatalogRepository["listProtectedProjectBindings"]>
  ) => ({ listProtectedProjectBindings } as ParameterCatalogRepository);

  it("preserves early JSON search input and its open detail when the semantic workspace finishes loading", async () => {
    const binding = protectedJsonBinding();
    const configSets = createDeferred<Array<{ id: string; name: string }>>();
    render(<ApiProjectTopologyWorkspace projectId="aurora" requestedBindingId={binding.id} canEdit
      topologyRepository={createRepository({ listBindings: vi.fn().mockResolvedValue([binding]) })}
      listConfigSets={() => configSets.promise}
      canonicalRepository={protectedRepository(vi.fn().mockResolvedValue({ items: [binding] }))} />);
    const search = await screen.findByRole("searchbox", { name: "搜索 JSON 参数" });
    expect(screen.getByRole("region", { name: "JSON 参数" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /JSON 参数/ })).not.toBeInTheDocument();
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(search, { target: { value: binding.propertyKey } });
    expect(within(dialog).getByRole("textbox", { name: "目标值" })).toBeDisabled();
    await act(async () => { configSets.resolve([{ id: "config", name: "default" }]); });
    await waitFor(() => expect(within(screen.getByRole("dialog")).getByRole("textbox", { name: "目标值" })).toBeEnabled());
    expect(screen.getByRole("searchbox", { name: "搜索 JSON 参数" })).toBe(search);
    expect(search).toHaveValue(binding.propertyKey);
    expect(screen.getByRole("dialog")).toBe(dialog);
  });

  it.each(["no config set", "no semantic revision"])("opens the exact protected JSON current value read-only with %s", async (absence) => {
    const binding = protectedJsonBinding();
    const repository = createRepository({
      getTopology: vi.fn().mockRejectedValue(new WiseEffApiError("NOT_FOUND", "no semantic revision", {}, "test"))
    });
    const sibling = { ...binding, id: "same-definition-other-binding", currentValueId: "other-current-value",
      propertyKey: "other_json_current", rawValue: '{"exposure":999}',
      effectiveValue: { kind: "json" as const, value: { exposure: 999 } } };
    const listProtectedProjectBindings = vi.fn().mockResolvedValue({ items: [sibling, binding] });
    render(<ApiProjectTopologyWorkspace projectId="aurora" requestedBindingId={binding.id} canEdit
      topologyRepository={repository}
      listConfigSets={vi.fn().mockResolvedValue(absence === "no config set" ? [] : [{ id: "config", name: "default" }])}
      canonicalRepository={protectedRepository(listProtectedProjectBindings)} />);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getAllByText(/321/).length).toBeGreaterThan(0);
    expect(within(dialog).getByText(binding.locator)).toBeInTheDocument();
    const current = within(dialog).getByRole("region", { name: "当前配置" }).querySelector("pre");
    expect(JSON.parse(current!.textContent!)).toEqual(JSON.parse(binding.rawValue));
    expect(within(dialog).queryByText(sibling.rawValue)).not.toBeInTheDocument();
    expect(repository.getTopology).toHaveBeenCalledTimes(absence === "no config set" ? 0 : 1);
    expect(within(dialog).getByRole("textbox", { name: "目标值" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "保存草稿" })).toBeDisabled();
    expect(listProtectedProjectBindings).toHaveBeenCalledWith("aurora");
    expect(repository.createBindingDraft).not.toHaveBeenCalled();
  });

  it.each([true, false])("opens protected JSON parameters when the initial DTS read fails (paged=%s)", async (paged) => {
    const repository = createRepository({
      getManagedPage: paged ? vi.fn().mockRejectedValue(new TypeError("Failed to fetch")) : undefined,
      getTopology: vi.fn().mockRejectedValue(new TypeError("Failed to fetch"))
    });
    const readProjectBindings = vi.fn().mockResolvedValue({ items: [protectedJsonBinding()] });
    render(<ApiProjectTopologyWorkspace projectId="aurora"
      topologyRepository={repository} listConfigSets={async () => [{ id: "config", name: "default" }]}
      canonicalRepository={protectedRepository(readProjectBindings)} />);

    expect(await screen.findByRole("table", { name: "JSON 参数列表" })).toBeInTheDocument();
    if (paged) expect(repository.getTopology).not.toHaveBeenCalled();
    expect(readProjectBindings).toHaveBeenCalledExactlyOnceWith("aurora");
  });

  it("requests only the resolved revision on DTS navigation and loads project JSON on demand", async () => {
    const repository = createRepository();
    const readProjectBindings = vi.fn().mockResolvedValue({ items: [protectedJsonBinding()] });
    const loadProjectParameters = vi.fn((projectId: string) => ({
      drafts: Promise.resolve([]),
      get bindings() { return readProjectBindings(projectId); },
      settled: Promise.resolve(),
    }));
    const props = { projectId: "aurora", topologyRepository: repository,
      listConfigSets: vi.fn().mockResolvedValue([{ id: "config", name: "default" }]),
      canonicalRepository: protectedRepository(readProjectBindings), loadProjectParameters };
    const rendered = render(<StrictMode><ApiProjectTopologyWorkspace {...props} /></StrictMode>);
    const formatTabs = await screen.findByRole("tablist", { name: "参数配置格式" });
    expect(formatTabs).toHaveClass("view-switch--tabs");
    expect(within(formatTabs).getByRole("tab", { selected: true })).toHaveClass("view-switch__item");
    expect(screen.queryByRole("tab", { name: /JSON 参数/ })).not.toBeInTheDocument();
    expect(repository.listBindings).toHaveBeenCalledExactlyOnceWith("aurora", "rev-real-1", true);
    expect(loadProjectParameters).toHaveBeenCalledWith("aurora");
    expect(readProjectBindings).not.toHaveBeenCalled();
    rendered.rerender(<StrictMode><ApiProjectTopologyWorkspace {...props} requestedFormat="json" /></StrictMode>);
    expect(await screen.findByRole("table", { name: "JSON 参数列表" })).toBeInTheDocument();
    expect(readProjectBindings).toHaveBeenCalledExactlyOnceWith("aurora");
    expect(repository.listBindings).toHaveBeenCalledTimes(1);
  });

  it("discovers an independent JSON source revision alongside ready DTS without inheriting DTS editing", async () => {
    const binding = protectedJsonBinding();
    const repository = createRepository();
    render(<ApiProjectTopologyWorkspace projectId="aurora" requestedBindingId={binding.id} canEdit
      topologyRepository={repository} listConfigSets={vi.fn().mockResolvedValue([{ id: "config", name: "default" }])}
      canonicalRepository={protectedRepository(vi.fn().mockResolvedValue({ items: [binding] }))} />);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getAllByText(/321/).length).toBeGreaterThan(0);
    expect(within(dialog).getByRole("textbox", { name: "目标值" })).toBeDisabled();
    expect(repository.listBindings).toHaveBeenCalledWith("aurora", "rev-real-1", true);
    expect(repository.listMappingTasks).toHaveBeenCalledWith("aurora", "rev-real-1");
    expect(repository.createBindingDraft).not.toHaveBeenCalled();
  });

  it.each(["missing", "download failure"])("reports a real JSON source %s without inventing a source file", async (mode) => {
    const binding = protectedJsonBinding();
    const parameterFileRepository = createTestParameterFileRepository({
      listFiles: vi.fn().mockResolvedValue(mode === "missing" ? [] : [{
        id: "json-source", projectId: "aurora", fileName: "aurora.json", format: "json", enabled: true,
        currentVersionId: "json-version", currentVersionNumber: 4, updatedAt: "2026-10-16T00:00:00Z"
      }]),
      downloadVersion: vi.fn().mockRejectedValue(new Error("Source download failed"))
    });
    render(<ApiProjectTopologyWorkspace projectId="aurora" requestedBindingId={binding.id}
      topologyRepository={createRepository()} listConfigSets={async () => []}
      parameterFileRepository={parameterFileRepository}
      canonicalRepository={protectedRepository(vi.fn().mockResolvedValue({ items: [binding] }))} />);
    const dialog = await screen.findByRole("dialog");
    fireEvent.mouseDown(within(dialog).getByRole("tab", { name: "配置来源" }));
    const source = within(dialog).getByRole("tabpanel", { name: "配置来源" });
    expect(await within(source).findByRole("alert")).toHaveTextContent(mode === "missing"
      ? "未找到可读取的项目 JSON 源文件" : "无法加载 JSON 源码，请稍后重试。");
    expect(within(source).queryByText(/第 1 版/)).not.toBeInTheDocument();
    fireEvent.click(within(source).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(parameterFileRepository.listFiles).toHaveBeenCalledTimes(2));
  });

  it("consumes a JSON deep link once so a DTS save refresh keeps the user's selected format", async () => {
    const binding = protectedJsonBinding();
    const protectedRead = vi.fn().mockResolvedValue({ items: [binding] });
    render(<ApiProjectTopologyWorkspace projectId="aurora" requestedBindingId={binding.id} canEdit
      topologyRepository={createRepository()} listConfigSets={async () => [{ id: "dcs-default-aurora", name: "default" }]}
      canonicalRepository={protectedRepository(protectedRead)} />);
    const jsonDetail = await screen.findByRole("dialog");
    fireEvent.click(within(jsonDetail).getByRole("button", { name: "关闭参数详情" }));
    fireEvent.click(await screen.findByRole("button", { name: /DTS 设备树参数/ }));
    const workspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    fireEvent.click(await within(workspace).findByRole("treeitem", { name: /未分类 · sc8562/ }));
    await createGpioDraftFromWorkbench(workspace, fireEvent, { reason: "Keep the user's selected format" });
    await waitFor(() => expect(protectedRead).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(workspace).toHaveAttribute("data-revision-id", "rev-candidate-2"));
    await act(async () => {});
    expect(screen.getByRole("tab", { name: /DTS 设备树参数/ })).toHaveAttribute("aria-selected", "true");
  });

  it.each([true, false])("retains same-revision protected JSON editing only with the existing canEdit=%s prerequisite", async (canEdit) => {
    const binding = protectedJsonBinding();
    render(<ApiProjectTopologyWorkspace projectId="aurora" requestedBindingId={binding.id} canEdit={canEdit}
      topologyRepository={createRepository({ listBindings: vi.fn().mockResolvedValue([binding]) })}
      listConfigSets={vi.fn().mockResolvedValue([{ id: "config", name: "default" }])}
      canonicalRepository={protectedRepository(vi.fn().mockResolvedValue({ items: [binding] }))} />);
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => canEdit
      ? expect(within(dialog).getByRole("textbox", { name: "目标值" })).toBeEnabled()
      : expect(within(dialog).getByRole("textbox", { name: "目标值" })).toBeDisabled());
  });

  it("preserves eligible JSON editing beside a distinct independent JSON source", async () => {
    const eligible = protectedJsonBinding("aurora", "eligible-json");
    const independent = { ...protectedJsonBinding("aurora", "independent-json"), propertyKey: "independent_json" };
    const props = { projectId: "aurora", canEdit: true,
      topologyRepository: createRepository({ listBindings: vi.fn().mockResolvedValue([eligible]) }),
      listConfigSets: vi.fn().mockResolvedValue([{ id: "config", name: "default" }]),
      canonicalRepository: protectedRepository(vi.fn().mockResolvedValue({ items: [eligible, independent] })) };
    const rendered = render(<ApiProjectTopologyWorkspace {...props} requestedBindingId={eligible.id} />);
    await waitFor(() => expect(within(screen.getByRole("dialog")).getByRole("textbox", { name: "目标值" })).toBeEnabled());
    rendered.rerender(<ApiProjectTopologyWorkspace {...props} requestedBindingId={independent.id} />);
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(independent.propertyKey);
    expect(within(dialog).getByRole("textbox", { name: "目标值" })).toBeDisabled();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(props.topologyRepository.createBindingDraft).not.toHaveBeenCalled();
  });

  it("keeps the same protected JSON Binding read-only when its currentValue differs from the semantic row", async () => {
    const binding = protectedJsonBinding();
    render(<ApiProjectTopologyWorkspace projectId="aurora" requestedBindingId={binding.id} canEdit
      topologyRepository={createRepository({ listBindings: vi.fn().mockResolvedValue([{ ...binding, currentValueId: "older-current-value" }]) })}
      listConfigSets={vi.fn().mockResolvedValue([{ id: "config", name: "default" }])}
      canonicalRepository={protectedRepository(vi.fn().mockResolvedValue({ items: [binding] }))} />);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("textbox", { name: "目标值" })).toBeDisabled();
  });

  it("keeps protected JSON failure visible even when the revision-filtered topology contains a JSON row", async () => {
    const binding = protectedJsonBinding();
    render(<ApiProjectTopologyWorkspace projectId="aurora" requestedBindingId={binding.id}
      topologyRepository={createRepository({ listBindings: vi.fn().mockResolvedValue([binding]) })}
      listConfigSets={vi.fn().mockResolvedValue([{ id: "config", name: "default" }])}
      canonicalRepository={protectedRepository(vi.fn().mockRejectedValue(new WiseEffApiError("FORBIDDEN", "denied", {}, "test")))} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("没有权限执行该操作。");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens distinct exact Bindings across projects sharing the same Definition", async () => {
    const a = protectedJsonBinding("aurora", "binding-a");
    const b = { ...protectedJsonBinding("nebula", "binding-b"), rawValue: '{"exposure":654}',
      effectiveValue: { kind: "json" as const, value: { exposure: 654 } } };
    const read = vi.fn(async (projectId: string) => ({ items: projectId === "aurora" ? [a] : [b] }));
    const props = { topologyRepository: createRepository(), listConfigSets: vi.fn().mockResolvedValue([]),
      canonicalRepository: protectedRepository(read) };
    const rendered = render(<ApiProjectTopologyWorkspace {...props} projectId="aurora" requestedBindingId={a.id} />);
    expect(await screen.findByRole("dialog")).toHaveTextContent(a.propertyKey);
    rendered.rerender(<ApiProjectTopologyWorkspace {...props} projectId="nebula" requestedBindingId={b.id} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(b.propertyKey);
    const current = within(dialog).getByRole("region", { name: "当前配置" }).querySelector("pre");
    expect(JSON.parse(current!.textContent!)).toEqual(JSON.parse(b.rawValue));
    expect(dialog).not.toHaveTextContent(a.propertyKey);
    expect(read.mock.calls).toEqual([["aurora"], ["nebula"]]);
  });

  it.each(["missing", "wrong project", "archived"])("reports an unavailable exact requested JSON Binding for %s", async (reason) => {
    const binding = protectedJsonBinding();
    const items = reason === "archived" ? [] : [reason === "wrong project" ? { ...binding, projectId: "other" } : binding];
    render(<ApiProjectTopologyWorkspace projectId="aurora" requestedBindingId={reason === "missing" ? "other-binding" : binding.id}
      topologyRepository={createRepository()} listConfigSets={vi.fn().mockResolvedValue([])}
      canonicalRepository={protectedRepository(vi.fn().mockResolvedValue({ items }))} />);
    expect(await screen.findByText("关联参数在当前项目中不可用。")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not substitute a same-Definition Binding for a stale deep link alongside ready DTS", async () => {
    const sibling = protectedJsonBinding("aurora", "current-sibling-binding");
    const repository = createRepository();
    const listProtectedProjectBindings = vi.fn().mockResolvedValue({ items: [sibling] });
    const props = { projectId: "aurora", requestedBindingId: "stale-binding",
      topologyRepository: repository,
      listConfigSets: vi.fn().mockResolvedValue([{ id: "config", name: "default" }]),
      canonicalRepository: protectedRepository(listProtectedProjectBindings) };
    const rendered = render(<ApiProjectTopologyWorkspace {...props} />);

    expect(await screen.findByText("关联参数在当前项目中不可用。")).toBeInTheDocument();
    await waitFor(() => expect(repository.listBindings).toHaveBeenCalledWith("aurora", "rev-real-1", true));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /JSON 参数/ })).not.toBeInTheDocument();
    rendered.rerender(<ApiProjectTopologyWorkspace {...props} requestedFormat="json" />);
    expect(await screen.findByRole("table", { name: "JSON 参数列表" })).toHaveTextContent(sibling.propertyKey);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(repository).not.toHaveProperty("getSpec");
    expect(repository.createBindingDraft).not.toHaveBeenCalled();
    expect(listProtectedProjectBindings).toHaveBeenCalledWith("aurora");
  });

  it("reports a missing protected Binding port instead of masking it as DTS empty", async () => {
    render(<ApiProjectTopologyWorkspace projectId="aurora" requestedBindingId="json-current"
      topologyRepository={createRepository()} listConfigSets={vi.fn().mockResolvedValue([])} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("当前未配置受保护项目 JSON 绑定读取能力");
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
  });

  it.each(["FORBIDDEN", "NOT_FOUND", "CONFLICT", "transient"])("keeps protected JSON %s failure visible and retries read-only", async (code) => {
    const binding = protectedJsonBinding();
    const error = code === "transient" ? new TypeError("Failed to fetch")
      : new WiseEffApiError(code, "protected read failed", {}, "test");
    const messages: Record<string, string> = {
      FORBIDDEN: "没有权限执行该操作。", NOT_FOUND: "请求的内容不存在或已被移除。",
      CONFLICT: "操作与当前状态冲突，请刷新后重试。", transient: "网络连接失败，请稍后重试。"
    };
    const read = vi.fn().mockRejectedValueOnce(error).mockResolvedValue({ items: [binding] });
    render(<ApiProjectTopologyWorkspace projectId="aurora" requestedBindingId={binding.id}
      topologyRepository={createRepository()} listConfigSets={vi.fn().mockResolvedValue([])}
      canonicalRepository={protectedRepository(read)} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(messages[code]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("button", { name: /编辑/ })).not.toBeInTheDocument();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it.each(["success", "failure"])("hides old project details immediately and ignores stale protected JSON %s", async (completion) => {
    const a = protectedJsonBinding("aurora", "binding-a");
    const b = protectedJsonBinding("nebula", "binding-b");
    const stale = createDeferred<{ items: typeof a[] }>();
    const next = createDeferred<{ items: typeof a[] }>();
    const read = vi.fn().mockResolvedValueOnce({ items: [a] }).mockReturnValueOnce(stale.promise).mockReturnValueOnce(next.promise);
    const canonicalRepository = protectedRepository(read);
    const repository = createRepository();
    const listConfigSets = vi.fn().mockResolvedValue([]);
    const props = { topologyRepository: repository, listConfigSets, canonicalRepository };
    const rendered = render(<ApiProjectTopologyWorkspace {...props} projectId="aurora" requestedBindingId={a.id} />);
    expect(await screen.findByRole("dialog")).toHaveTextContent(a.propertyKey);
    rendered.rerender(<ApiProjectTopologyWorkspace {...props} projectId="nebula" requestedBindingId={b.id} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(read).toHaveBeenCalledWith("nebula"));
    rendered.rerender(<ApiProjectTopologyWorkspace {...props} projectId="aurora" requestedBindingId={a.id} />);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    next.resolve({ items: [a] });
    expect(await screen.findByRole("dialog")).toHaveTextContent(a.propertyKey);
    if (completion === "success") stale.resolve({ items: [b] });
    else stale.reject(new Error("stale-nebula-error"));
    await waitFor(() => expect(screen.getByRole("dialog")).toHaveTextContent(a.propertyKey));
    expect(screen.queryByText("stale-nebula-error")).not.toBeInTheDocument();
    expect(screen.queryByText(b.propertyKey)).not.toBeInTheDocument();
  });

  beforeEach(() => {
    httpTestSeams.fetchCalls.length = 0;
    httpTestSeams.fetchSentinel.mockClear();
    httpTestSeams.createHttpParameterModuleRegistryRepository.mockClear();
    httpTestSeams.createHttpParameterRepository.mockClear();
    httpTestSeams.resolveParameterFileRepository.mockClear();
    vi.stubGlobal("fetch", httpTestSeams.fetchSentinel);
  });

  it("does not call fetch when rendering the default workspace seam", async () => {
    const repository = createRepository();
    const listConfigSets = vi.fn().mockResolvedValue([{ id: "dcs-default-aurora", name: "default" }]);

    render(
      <ApiProjectTopologyWorkspace
        useRuntimeDefaultsForTest
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={listConfigSets}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toBeInTheDocument();
    });

    expect(httpTestSeams.fetchSentinel).not.toHaveBeenCalled();
    expect(httpTestSeams.fetchCalls).toEqual([]);
    expect(httpTestSeams.createHttpParameterModuleRegistryRepository).toHaveBeenCalled();
    // Issue #849 B5: this component no longer constructs a draft client at all. The
    // canonical pending-draft source is injected by ParametersPage, so the legacy
    // `parameter-drafts` read cannot reappear as an implicit fallback here.
    expect(httpTestSeams.createHttpParameterRepository).not.toHaveBeenCalled();
    expect(httpTestSeams.resolveParameterFileRepository).toHaveBeenCalledWith("api");
  });

  it("loads real config set and current revision — never teaching ids", async () => {
    const repository = createRepository();
    const listConfigSets = vi.fn().mockResolvedValue([{ id: "dcs-default-aurora", name: "default" }]);

    render(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={listConfigSets}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toHaveAttribute(
        "data-config-set-id",
        "dcs-default-aurora"
      );
    });
    const workspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    expect(workspace).toHaveAttribute("data-revision-id", "rev-real-1");
    expect(workspace.getAttribute("data-config-set-id")).not.toMatch(/-default-config$/);
    expect(workspace.getAttribute("data-revision-id")).not.toMatch(/-head$/);

    expect(listConfigSets).toHaveBeenCalledWith("aurora");
    expect(repository.getTopology).toHaveBeenCalledTimes(1);
    expect(repository.getTopology).toHaveBeenCalledWith("aurora", "dcs-default-aurora", "current", "effective", { scope: "managed" });
    expect(repository.listBindings).toHaveBeenCalledWith("aurora", "rev-real-1", true);
    expect(within(workspace).getByRole("treeitem", { name: /未分类 · sc8562/ })).toBeVisible();
  });

  it("stops an abandoned project read before requesting its bindings and mapping tasks", async () => {
    const repository = createRepository();
    const read = repository.getTopology;
    const pending = createDeferred<Awaited<ReturnType<typeof read>>>();
    repository.getTopology = vi.fn<typeof read>(() => pending.promise);
    const listConfigSets = vi.fn().mockResolvedValue([{ id: "set", name: "default" }]);
    const { unmount } = render(<ApiProjectTopologyWorkspace projectId="aurora"
      topologyRepository={repository} listConfigSets={listConfigSets} />);
    await waitFor(() => expect(repository.getTopology).toHaveBeenCalledTimes(1));
    unmount();
    await act(async () => {
      pending.resolve(await read("aurora", "set", "current", "effective"));
      await pending.promise;
    });
    expect(repository.listBindings).not.toHaveBeenCalled();
    expect(repository.listMappingTasks).not.toHaveBeenCalled();
  });

  it("loads only the selected instance's ordered effects, rejects mismatched details and retries at the pinned revision", async () => {
    const repository = createRepository();
    const read = repository.getTopology;
    const stale = createDeferred<Awaited<ReturnType<typeof read>>>();
    let wrongRevision = true;
    repository.getTopology = vi.fn<typeof read>(async (...args) => {
      const target = args[4]?.logicalNodeId;
      if (target === "logical-sc8562") return stale.promise;
      const tree = await read(...args);
      if (!target || tree.view !== "effective") return tree;
      if (wrongRevision) { wrongRevision = false; return { ...tree, revisionId: "outdated" }; }
      const node = tree.nodes[0];
      const effect = node.effects[0];
      return { ...tree, nodes: [{ ...node, effects: [
        { ...effect, id: "winner", effectKind: "override", sourceOrder: 2, rawText: "GPIO_WINNER" },
        { ...effect, id: "other", propertyName: "other_prop", rawText: "OTHER_PROPERTY" },
        { ...effect, id: "first", sourceOrder: 1, rawText: "GPIO_BASE" }
      ] }] };
    });
    render(<StrictMode><ApiProjectTopologyWorkspace projectId="aurora" topologyRepository={repository}
      listConfigSets={async () => [{ id: "set", name: "default" }]} /></StrictMode>);
    fireEvent.click(await screen.findByRole("button", { name: /参数详情 gpio_int（未分类 · sc8562/ }));
    expect(repository.getTopology).toHaveBeenCalledTimes(1);
    fireEvent.mouseDown(screen.getByRole("tab", { name: "配置来源" }));
    expect(repository.getTopology).toHaveBeenCalledWith("aurora", "set", "rev-real-1", "effective", { scope: "managed", logicalNodeId: "logical-sc8562" });
    fireEvent.click(screen.getByRole("button", { name: "关闭参数详情" }));
    fireEvent.click(screen.getByRole("button", { name: /参数详情 gpio_int（未分类 · mt5788/ }));
    fireEvent.mouseDown(screen.getByRole("tab", { name: "配置来源" }));
    fireEvent.click(await screen.findByRole("button", { name: "重试配置来源" }));
    const chain = await screen.findByRole("list", { name: "配置生效顺序" });
    const steps = within(chain).getAllByRole("listitem");
    expect(steps).toHaveLength(2);
    expect(steps[0]).toHaveTextContent("GPIO_BASE");
    expect(steps[1]).toHaveTextContent("GPIO_WINNER");
    expect(screen.queryByText("OTHER_PROPERTY")).not.toBeInTheDocument();
    await act(async () => stale.reject(new Error("旧节点请求失败")));
    expect(screen.queryByText("旧节点请求失败")).not.toBeInTheDocument();
    expect(vi.mocked(repository.getTopology).mock.calls.map(args => args[4]?.logicalNodeId))
      .toEqual([undefined, "logical-sc8562", "logical-mt5788", "logical-mt5788"]);
  });

  it("clears a pending node detail when switching configuration sets within one project", async () => {
    const repository = createRepository();
    const read = repository.getTopology;
    const stale = createDeferred<Awaited<ReturnType<typeof read>>>();
    const nextSet = createDeferred<Array<{ id: string; name: string }>>();
    const listConfigSets = vi.fn().mockResolvedValueOnce([{ id: "old", name: "old" }]).mockReturnValue(nextSet.promise);
    repository.getTopology = vi.fn<typeof read>((...args) =>
      args[1] === "old" && args[4]?.logicalNodeId ? stale.promise : read(...args));
    const props = { projectId: "aurora", topologyRepository: repository, listConfigSets };
    const rendered = render(<ApiProjectTopologyWorkspace {...props} requestedConfigSetId="old" requestedBindingId="binding-sc8562-gpio-int" />);
    await screen.findByRole("button", { name: "关闭参数详情" });
    fireEvent.mouseDown(screen.getByRole("tab", { name: "配置来源" }));
    expect(repository.getTopology).toHaveBeenCalledWith("aurora", "old", "rev-real-1", "effective", { scope: "managed", logicalNodeId: "logical-sc8562" });
    rendered.rerender(<ApiProjectTopologyWorkspace {...props} requestedConfigSetId="new" />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await act(async () => { stale.reject(new Error("旧配置集")); nextSet.resolve([{ id: "new", name: "new" }]); });
    const workspace = await screen.findByRole("region", { name: "DTS 参数工作台" });
    expect(workspace).toHaveAttribute("data-config-set-id", "new");
    expect(screen.queryByText("旧配置集")).not.toBeInTheDocument();
    expect(vi.mocked(repository.getTopology).mock.calls.at(-1)).toEqual(["aurora", "new", "current", "effective", { scope: "managed" }]);
  });

  it("opens the requested Binding in the loaded project without a legacy parameter id", async () => {
    render(<ApiProjectTopologyWorkspace projectId="aurora" requestedBindingId="binding-sc8562-gpio-int"
      topologyRepository={createRepository()}
      listConfigSets={vi.fn().mockResolvedValue([{ id: "dcs-default-aurora", name: "default" }])} />);

    await waitFor(() => expect(document.querySelector('[data-binding-id="binding-sc8562-gpio-int"]'))
      .toHaveAttribute("aria-selected", "true"));
  });

  it("hides toolchain compile diagnostics but keeps product governance errors", async () => {
    const repository = createRepository({
      getTopology: vi.fn(async (_projectId, _configSetId, revisionId, view) => {
        const diagnostics =
          view === "effective"
            ? [
                {
                  code: "ranges_format",
                  message: "aurora-board.dts:525.9-30: Warning (ranges_format): empty ranges",
                  severity: "warning" as const
                },
                {
                  code: "TOPOLOGY_NOT_READY",
                  message: "拓扑尚未就绪，无法提交编辑。"
                }
              ]
            : [];
        if (view === "source") {
          return {
            view: "source" as const,
            revisionId: revisionId === "current" ? "rev-real-1" : revisionId,
            configSetId: _configSetId,
            projectId: _projectId,
            status: "resolved",
            incompleteBase: false,
            diagnostics: [],
            nodes: TOPOLOGY_TEACHING_SOURCE_NODES
          };
        }
        return {
          view: "effective" as const,
          revisionId: revisionId === "current" ? "rev-real-1" : revisionId,
          configSetId: _configSetId,
          projectId: _projectId,
          status: "resolved",
          incompleteBase: false,
          diagnostics,
          nodes: TOPOLOGY_TEACHING_EFFECTIVE_NODES
        };
      })
    });
    const listConfigSets = vi.fn().mockResolvedValue([{ id: "dcs-default-aurora", name: "default" }]);

    render(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={listConfigSets}
      />
    );

    await screen.findByRole("region", { name: "DTS 参数工作台" });
    expect(screen.queryByText(/ranges_format/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/empty ranges/i)).not.toBeInTheDocument();
    expect(screen.getByText("拓扑尚未就绪，无法提交编辑。")).toBeVisible();
    expect(screen.getByRole("region", { name: "编译诊断" })).toBeVisible();
  });

  it("collapses dangling-reference diagnostics into one expandable summary", async () => {
    const repository = createRepository({
      getTopology: vi.fn(async (_projectId, _configSetId, revisionId, view) => {
        const diagnostics =
          view === "effective"
            ? [
                {
                  code: "dangling-reference",
                  severity: "warning" as const,
                  message:
                    'Overlay target "&amba" is not defined in the uploaded file set; its properties are attached to a synthetic anchor node so parameters stay manageable (full-tree resolution unavailable until the definition is provided)'
                },
                {
                  code: "dangling-reference",
                  severity: "warning" as const,
                  message:
                    'Overlay target "&charging_core" is not defined in the uploaded file set; its properties are attached to a synthetic anchor node so parameters stay manageable (full-tree resolution unavailable until the definition is provided)'
                }
              ]
            : [];
        if (view === "source") {
          return {
            view: "source" as const,
            revisionId: revisionId === "current" ? "rev-real-1" : revisionId,
            configSetId: _configSetId,
            projectId: _projectId,
            status: "resolved",
            incompleteBase: false,
            diagnostics: [],
            nodes: TOPOLOGY_TEACHING_SOURCE_NODES
          };
        }
        return {
          view: "effective" as const,
          revisionId: revisionId === "current" ? "rev-real-1" : revisionId,
          configSetId: _configSetId,
          projectId: _projectId,
          status: "resolved",
          incompleteBase: false,
          diagnostics,
          nodes: TOPOLOGY_TEACHING_EFFECTIVE_NODES
        };
      })
    });
    const listConfigSets = vi.fn().mockResolvedValue([{ id: "dcs-default-aurora", name: "default" }]);

    render(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={listConfigSets}
      />
    );

    await screen.findByRole("region", { name: "DTS 参数工作台" });
    const footer = screen.getByRole("region", { name: "解析提示" });
    expect(
      within(footer).getByText(/2 个悬空 overlay 引用已自锚定，参数仍可管理/)
    ).toBeVisible();
    expect(screen.queryByText(/Overlay target "&amba"/)).not.toBeInTheDocument();
    expect(screen.queryByText(/\[warning\]/)).not.toBeInTheDocument();

    fireEvent.click(
      within(footer).getByText(/2 个悬空 overlay 引用已自锚定，参数仍可管理/)
    );
    expect(within(footer).getByText("&amba")).toBeVisible();
    expect(within(footer).getByText("&charging_core")).toBeVisible();
  });

  it("rehydrates a separate node enablement tray after reload without emptying current parameters", async () => {
    const persisted = {
      id: "draft-node-enablement", projectId: "aurora", parameterId: "logical-sc8562",
      editSubjectKind: "node-enablement" as const, logicalNodeId: "logical-sc8562",
      nodeLabel: "sc8562@6E", candidateConfigRevisionId: "rev-node-candidate",
      targetValue: '"disabled"', currentValue: '"okay"', action: "set" as const,
      reason: "Persisted structural disable", updatedAt: "2026-10-09T08:00:00.000Z"
    };
    const overrides = { listNodeEnablementDrafts: vi.fn().mockResolvedValue([persisted]) };
    const repository = createRepository(overrides);
    const canonicalDrafts = vi.fn().mockResolvedValue([]);
    const workspace = (
      <ApiProjectTopologyWorkspace
        projectId="aurora" canEdit topologyRepository={repository}
        listConfigSets={async () => [{ id: "dcs-default-aurora", name: "default" }]}
        listDrafts={canonicalDrafts}
      />
    );
    for (const reload of [false, true]) {
      const rendered = render(workspace);
      const tray = await screen.findByRole("region", { name: "参数修改提交" });
      expect(within(tray).getByText("Persisted structural disable")).toBeVisible();
      expect(within(tray).getByText("节点启用")).toBeVisible();
      expect(within(tray).getByText("sc8562@6E")).toBeVisible();
      expect(within(tray).getByText(/^本轮 1 项$/)).toBeVisible();
      expect(await screen.findByRole("row", { name: /gpio_int.*sc8562|sc8562.*gpio_int/ })).toBeVisible();
      expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toHaveAttribute("data-revision-id", "rev-node-candidate");
      expect(screen.queryByText("该项目尚无已绑定的语义参数。")).not.toBeInTheDocument();
      if (!reload) rendered.unmount();
    }
  });

  it("does not select another config set's structural candidate when reloading the default workbench", async () => {
    const repository = createRepository();
    const getTopology = repository.getTopology;
    repository.getTopology = vi.fn<ParameterTopologyRepository["getTopology"]>(async (...input) => {
      if (input[2] === "rev-other-config-set") {
        throw new WiseEffApiError("NOT_FOUND", "Revision belongs to another config set", {}, "test");
      }
      return getTopology(...input);
    });
    repository.listNodeEnablementDrafts = vi.fn().mockResolvedValue([{
      id: "other-set-node-draft", projectId: "aurora", editSubjectKind: "node-enablement",
      logicalNodeId: "logical-other-config-set", candidateConfigRevisionId: "rev-other-config-set",
      targetValue: '"disabled"', reason: "Other config set", updatedAt: "2026-10-09T08:00:00.000Z"
    }]);
    render(<ApiProjectTopologyWorkspace projectId="aurora" canEdit topologyRepository={repository}
      listConfigSets={async () => [{ id: "dcs-default-aurora", name: "default" }, { id: "dcs-other", name: "other" }]}
      listDrafts={vi.fn().mockResolvedValue([])}
    />);
    await act(async () => {});
    expect(await screen.findByRole("row", { name: /gpio_int.*sc8562|sc8562.*gpio_int/ })).toBeVisible();
    expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toHaveAttribute("data-revision-id", "rev-real-1");
    expect(screen.queryByRole("region", { name: "参数修改提交" })).not.toBeInTheDocument();
  });

  it.each(["value", "enablement"])("hydrates before a stalled %s read finishes and merges its later drafts", async (stalledOwner) => {
    const enablement = {
      id: "node-delayed", projectId: "aurora", editSubjectKind: "node-enablement" as const,
      logicalNodeId: "logical-sc8562", candidateConfigRevisionId: "rev-persisted",
      targetValue: '"disabled"', reason: "Independent node hydration", updatedAt: "2026-10-09T08:00:00.000Z"
    };
    const value = {
      id: "value-delayed", projectId: "aurora", projectParameterBindingId: "binding-sc8562-gpio-int",
      candidateConfigRevisionId: "rev-persisted", targetValue: "<&gpio13 30 0>",
      reason: "Independent value hydration", updatedAt: "2026-10-09T08:00:00.000Z"
    };
    const delayed = createDeferred<Array<typeof enablement | typeof value>>();
    const repository = createRepository({ listNodeEnablementDrafts: vi.fn().mockReturnValue(
      stalledOwner === "enablement" ? delayed.promise : Promise.resolve([enablement])
    ) });
    render(<ApiProjectTopologyWorkspace projectId="aurora" canEdit topologyRepository={repository}
      listConfigSets={async () => [{ id: "dcs-default-aurora", name: "default" }]}
      listDrafts={vi.fn().mockReturnValue(stalledOwner === "value" ? delayed.promise : Promise.resolve([value]))}
    />);
    const tray = await screen.findByRole("region", { name: "参数修改提交" });
    expect(within(tray).getByText(stalledOwner === "value" ? enablement.reason : value.reason)).toBeVisible();
    expect(within(tray).getByText(/^本轮 1 项$/)).toBeVisible();
    await act(async () => { delayed.resolve(stalledOwner === "value" ? [value] : [enablement]); });
    expect(within(tray).getByText(enablement.reason)).toBeVisible();
    expect(within(tray).getByText(value.reason)).toBeVisible();
    expect(within(tray).getByText(/^本轮 2 项$/)).toBeVisible();
  });

  it.each(["enablement", "binding"])("discards a delayed structural snapshot after a local %s mutation rebases its drafts", async (mutation) => {
    const persisted = {
      id: "node-before-mutation", projectId: "aurora", editSubjectKind: "node-enablement" as const,
      logicalNodeId: "logical-mt5788", candidateConfigRevisionId: "rev-before-mutation",
      targetValue: '"disabled"', reason: "Old structural snapshot", updatedAt: "2026-10-09T08:00:00.000Z"
    };
    const delayed = createDeferred<Array<typeof persisted>>();
    const repository = createRepository({
      listNodeEnablementDrafts: vi.fn().mockReturnValueOnce(delayed.promise).mockResolvedValue([
        { ...persisted, candidateConfigRevisionId: "rev-after-mutation", reason: "Rebased structural draft" }
      ]),
      createNodeEnablementDraft: vi.fn().mockResolvedValue({
        draftId: "node-local", logicalNodeId: "logical-sc8562", candidateRevisionId: "rev-after-mutation",
        workingCandidateRevisionId: "rev-after-mutation", rebasedDraftIds: [persisted.id],
        rawText: '"disabled"', previousRaw: '"okay"', action: "set", target: "force-disabled",
        writeTarget: { role: "overlay", propertyKey: "status", targetRef: "sc8562" },
        overlayFileId: "overlay", overlayFileName: "overlay.dts"
      }),
      createBindingDraft: vi.fn().mockResolvedValue({
        draftId: "binding-local", projectParameterBindingId: "binding-sc8562-gpio-int",
        parameterSpecId: "spec-sc8562-gpio-int", candidateRevisionId: "rev-after-mutation",
        workingCandidateRevisionId: "rev-after-mutation", rebasedDraftIds: [persisted.id],
        rawText: "<&gpio13 30 0>", action: "set",
        writeTarget: { role: "overlay", propertyKey: "gpio_int", targetRef: "sc8562" },
        overlayFileId: "overlay", overlayFileName: "overlay.dts"
      })
    });
    render(<ApiProjectTopologyWorkspace projectId="aurora" canEdit topologyRepository={repository}
      listConfigSets={async () => [{ id: "dcs-default-aurora", name: "default" }]}
      listDrafts={vi.fn().mockResolvedValue([])}
    />);
    fireEvent.click(await screen.findByRole("treeitem", { name: /未分类 · sc8562/ }));
    const workspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    if (mutation === "binding") {
      await createGpioDraftFromWorkbench(workspace, fireEvent, { reason: "Local structural edit", rawValue: "<&gpio13 30 0>" });
    } else {
      fireEvent.click(await within(workspace).findByRole("button", { name: /节点启用：.*sc8562/ }));
      const dialog = await screen.findByRole("dialog", { name: "节点启用状态" });
      fireEvent.click(within(dialog).getByRole("radio", { name: "禁用" }));
      fireEvent.change(within(dialog).getByRole("textbox", { name: "修改原因" }), { target: { value: "Local structural edit" } });
      fireEvent.click(within(dialog).getByRole("checkbox", { name: "我确认要禁用此节点" }));
      fireEvent.click(within(dialog).getByRole("button", { name: "校验并加入本轮" }));
    }
    const tray = await screen.findByRole("region", { name: "参数修改提交" });
    expect(await within(tray).findByText("Local structural edit")).toBeVisible();
    await act(async () => { delayed.resolve([persisted]); });
    expect(await within(tray).findByText("Rebased structural draft")).toBeVisible();
    expect(within(tray).getByText("Local structural edit")).toBeVisible();
    expect(within(tray).getByText(/^本轮 2 项$/)).toBeVisible();
    expect(within(tray).queryByText("Old structural snapshot")).not.toBeInTheDocument();
    expect(within(tray).queryByText(/本轮草稿不在同一工作版本/)).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toHaveAttribute("data-revision-id", "rev-after-mutation");
  });

  it.each(["value", "enablement"])("keeps the other owner's persisted tray and retries only the failed %s draft read", async (failedOwner) => {
    const enablement = {
      id: "node-draft", projectId: "aurora", editSubjectKind: "node-enablement" as const,
      logicalNodeId: "logical-sc8562", candidateConfigRevisionId: "rev-persisted",
      targetValue: '"disabled"', reason: "Retained node draft", updatedAt: "2026-10-09T08:00:00.000Z"
    };
    const value = {
      id: "value-draft", projectId: "aurora", projectParameterBindingId: "binding-sc8562-gpio-int",
      candidateConfigRevisionId: "rev-persisted", targetValue: "<&gpio13 30 0>",
      reason: "Retained value draft", updatedAt: "2026-10-09T08:00:00.000Z"
    };
    const listNodeEnablementDrafts = vi.fn().mockResolvedValue([enablement]);
    const listDrafts = vi.fn().mockResolvedValue([value]);
    const failedRead = failedOwner === "value" ? listDrafts : listNodeEnablementDrafts;
    failedRead.mockRejectedValueOnce(new Error("Draft read unavailable"));
    const repository = createRepository({ listNodeEnablementDrafts });
    render(<ApiProjectTopologyWorkspace projectId="aurora" canEdit topologyRepository={repository}
      listConfigSets={async () => [{ id: "dcs-default-aurora", name: "default" }]}
      listDrafts={listDrafts}
    />);
    const tray = await screen.findByRole("region", { name: "参数修改提交" });
    expect(within(tray).getByText(failedOwner === "value" ? "Retained node draft" : "Retained value draft")).toBeVisible();
    expect(within(tray).getByText(/^本轮 1 项$/)).toBeVisible();
    expect(await screen.findByRole("row", { name: /gpio_int.*sc8562|sc8562.*gpio_int/ })).toBeVisible();
    const ownerLabel = failedOwner === "value" ? "参数值草稿" : "节点启用草稿";
    expect(await screen.findByRole("alert", { name: `${ownerLabel}加载失败` })).toHaveTextContent(`${ownerLabel}加载失败`);
    const delayed = createDeferred<Array<typeof enablement | typeof value>>();
    failedRead.mockReturnValueOnce(delayed.promise);
    fireEvent.click(screen.getByRole("button", { name: `重试加载${ownerLabel}` }));
    await waitFor(() => expect(failedRead).toHaveBeenCalledTimes(2));
    expect(within(tray).getByText(failedOwner === "value" ? enablement.reason : value.reason)).toBeVisible();
    expect(screen.getByRole("status", { name: `正在加载${ownerLabel}` })).toHaveTextContent(`正在加载${ownerLabel}`);
    await act(async () => { delayed.resolve(failedOwner === "value" ? [value] : [enablement]); });
    await waitFor(() => expect(within(tray).getByText(/^本轮 2 项$/)).toBeVisible());
    expect(within(tray).getByText(enablement.reason)).toBeVisible();
    expect(within(tray).getByText(value.reason)).toBeVisible();
    expect(screen.queryByRole("alert", { name: `${ownerLabel}加载失败` })).not.toBeInTheDocument();
    expect(failedOwner === "value" ? listNodeEnablementDrafts : listDrafts).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("preserves navigator scope across a failed node-enablement hydration read (cleared=%s)", async (clearScope) => {
    const previousUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    window.history.replaceState(null, "", "/parameters?project=aurora");
    try {
      const listNodeEnablementDrafts = vi.fn().mockResolvedValue([]);
      const listDrafts = vi.fn().mockResolvedValue([]);
      const repository = createRepository({ listNodeEnablementDrafts });
      const workspace = <ApiProjectTopologyWorkspace projectId="aurora" canEdit topologyRepository={repository}
        listConfigSets={async () => [{ id: "dcs-default-aurora", name: "default" }]}
        listDrafts={listDrafts}
      />;
      const first = render(workspace);
      expect(await screen.findByRole("row", { name: /gpio_int.*mt5788|mt5788.*gpio_int/ })).toBeVisible();
      const workbench = screen.getByRole("region", { name: "DTS 参数工作台" });
      const module = within(workbench).getByRole("treeitem", { name: /未分类 · sc8562/ });
      fireEvent.keyDown(module, { key: "ArrowRight" });
      const device = within(workbench).getByRole("treeitem", { name: /sc8562@6E/ });
      fireEvent.click(device);
      const selectedId = new URL(window.location.href).searchParams.get("moduleNode");
      expect(selectedId).toBeTruthy();
      expect(screen.getByRole("tab", { name: "参数列表" })).toHaveAttribute("aria-selected", "true");
      if (clearScope) {
        fireEvent.click(device);
        expect(new URL(window.location.href).searchParams.has("moduleNode")).toBe(false);
        expect(within(workbench).getByRole("row", { name: /gpio_int.*mt5788|mt5788.*gpio_int/ })).toBeVisible();
      }
      first.unmount();

      listNodeEnablementDrafts.mockRejectedValueOnce(new Error("Node enablement draft read unavailable"));
      render(workspace);
      expect(await screen.findByRole("alert", { name: "节点启用草稿加载失败" })).toHaveTextContent("节点启用草稿加载失败");
      expect(screen.queryByRole("alert", { name: "参数值草稿加载失败" })).not.toBeInTheDocument();
      expect(screen.getByRole("tab", { name: "参数列表" })).toHaveAttribute("aria-selected", "true");
      expect(await screen.findByRole("row", { name: /gpio_int.*sc8562|sc8562.*gpio_int/ })).toBeVisible();
      expect(new URL(window.location.href).searchParams.get("moduleNode")).toBe(clearScope ? null : selectedId);
      expect(screen.getByRole("treeitem", { name: /sc8562@6E/ })).toHaveAttribute("aria-selected", String(!clearScope));
      if (clearScope) {
        expect(screen.getByRole("row", { name: /gpio_int.*mt5788|mt5788.*gpio_int/ })).toBeVisible();
      } else {
        expect(screen.queryByRole("row", { name: /gpio_int.*mt5788|mt5788.*gpio_int/ })).not.toBeInTheDocument();
      }
      expect(listNodeEnablementDrafts).toHaveBeenCalledTimes(2);
      expect(listDrafts).toHaveBeenCalledTimes(2);
    } finally {
      window.history.replaceState(null, "", previousUrl);
    }
  });

  it("shows both owner errors without an empty tray when both draft reads fail", async () => {
    render(<ApiProjectTopologyWorkspace projectId="aurora" canEdit
      topologyRepository={createRepository({
        listNodeEnablementDrafts: vi.fn().mockRejectedValue(new Error("Structural read unavailable"))
      })}
      listConfigSets={async () => [{ id: "dcs-default-aurora", name: "default" }]}
      listDrafts={vi.fn().mockRejectedValue(new Error("Value read unavailable"))}
    />);
    expect(await screen.findByRole("row", { name: /gpio_int.*sc8562|sc8562.*gpio_int/ })).toBeVisible();
    expect(await screen.findAllByRole("alert")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "重试加载参数值草稿" })).toBeVisible();
    expect(screen.getByRole("button", { name: "重试加载节点启用草稿" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "参数修改提交" })).not.toBeInTheDocument();
    expect(screen.queryByText("该项目尚无已绑定的语义参数。")).not.toBeInTheDocument();
  });

  it("hydrates binding drafts from listDrafts after reload and shows shared working tip tray", async () => {
    const sharedTip = "rev-shared-tip";
    const listDrafts = vi.fn().mockResolvedValue([
      {
        id: "draft-gpio",
        projectId: "aurora",
        parameterId: "binding-sc8562-gpio-int",
        projectParameterBindingId: "binding-sc8562-gpio-int",
        candidateConfigRevisionId: sharedTip,
        targetValue: "<&gpio13 30 0>",
        action: "set" as const,
        reason: "Hydrated gpio draft",
        updatedAt: "2026-07-23T02:00:00.000Z"
      },
      {
        id: "draft-mt5788",
        projectId: "aurora",
        parameterId: "binding-mt5788-gpio-int",
        projectParameterBindingId: "binding-mt5788-gpio-int",
        candidateConfigRevisionId: sharedTip,
        targetValue: "<&gpio6 16 0>",
        action: "set" as const,
        reason: "Hydrated mt5788 draft",
        updatedAt: "2026-07-23T02:01:00.000Z"
      }
    ]);
    const repository = createRepository();

    render(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={async () => [{ id: "dcs-default-aurora", name: "default" }]}
        listDrafts={listDrafts}
        listWorkflowAssignees={vi.fn().mockResolvedValue({
          hardwareCommitters: [{ id: "u-hw", name: "Hardware Reviewer" }],
          softwareCommitters: [{ id: "u-sw", name: "Software Reviewer" }],
          softwareUsers: [{ id: "u-user", name: "Software Merger" }]
        })}
      />
    );

    await waitFor(() => expect(listDrafts).toHaveBeenCalledWith("aurora"));
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toHaveAttribute(
        "data-revision-id",
        sharedTip
      )
    );

    const tray = await screen.findByRole("region", { name: "参数修改提交" });
    expect(within(tray).getByText(/^本轮 2 项$/)).toBeVisible();
    expect(within(tray).getByText("Hydrated gpio draft")).toBeVisible();
    expect(within(tray).getByText("Hydrated mt5788 draft")).toBeVisible();
  });

  it("does not hydrate preferredRevision when reload drafts have mixed working tips", async () => {
    const listDrafts = vi.fn().mockResolvedValue([
      {
        id: "draft-gpio",
        projectId: "aurora",
        parameterId: "binding-sc8562-gpio-int",
        projectParameterBindingId: "binding-sc8562-gpio-int",
        candidateConfigRevisionId: "rev-tip-a",
        targetValue: "<&gpio13 30 0>",
        action: "set" as const,
        reason: "Hydrated gpio draft",
        updatedAt: "2026-07-23T02:00:00.000Z"
      },
      {
        id: "draft-mt5788",
        projectId: "aurora",
        parameterId: "binding-mt5788-gpio-int",
        projectParameterBindingId: "binding-mt5788-gpio-int",
        candidateConfigRevisionId: "rev-tip-b",
        targetValue: "<&gpio6 16 0>",
        action: "set" as const,
        reason: "Hydrated mt5788 draft",
        updatedAt: "2026-07-23T02:01:00.000Z"
      }
    ]);
    const repository = createRepository();

    render(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={async () => [{ id: "dcs-default-aurora", name: "default" }]}
        listDrafts={listDrafts}
        listWorkflowAssignees={vi.fn().mockResolvedValue({
          hardwareCommitters: [{ id: "u-hw", name: "Hardware Reviewer" }],
          softwareCommitters: [{ id: "u-sw", name: "Software Reviewer" }],
          softwareUsers: [{ id: "u-user", name: "Software Merger" }]
        })}
      />
    );

    await waitFor(() => expect(listDrafts).toHaveBeenCalledWith("aurora"));
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toHaveAttribute(
        "data-revision-id",
        "rev-real-1"
      )
    );

    const tray = await screen.findByRole("region", { name: "参数修改提交" });
    expect(within(tray).getByRole("alert")).toHaveTextContent(/不在同一工作版本上.*无法一起提交/);
    expect(within(tray).getByText("提交 2 / 2 项")).toBeVisible();
    expect(within(tray).queryByText(/^本轮 2 项$/)).not.toBeInTheDocument();
  });

  it("replaces the disabled loading search with the empty state when no config set exists", async () => {
    const repository = createRepository();
    const configSets = createDeferred<Array<{ id: string; name: string }>>();
    render(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        topologyRepository={repository}
        listConfigSets={() => configSets.promise}
      />
    );

    const workbench = screen.getByRole("region", { name: "DTS 参数工作台" });
    const search = within(workbench).getByRole("searchbox", { name: "搜索 DTS 参数" });
    expect(workbench).toHaveAttribute("aria-busy", "true");
    expect(search).toBeVisible();
    expect(search).toBeDisabled();

    configSets.resolve([]);
    expect(await screen.findByText("该项目尚无参数配置，请联系项目管理员导入 DTS 文件。")).toBeVisible();
    const settledWorkbench = screen.getByRole("region", { name: "DTS 参数工作台" });
    expect(settledWorkbench).not.toHaveAttribute("aria-busy", "true");
    expect(within(settledWorkbench).queryByRole("searchbox", { name: "搜索 DTS 参数" })).not.toBeInTheDocument();
    expect(repository.getTopology).not.toHaveBeenCalled();
  });

  it("shows empty state when current revision is missing (404)", async () => {
    const { WiseEffApiError } = await import("@/infrastructure/http/apiClient");
    const repository = createRepository({
      getTopology: vi.fn().mockRejectedValue(new WiseEffApiError("NOT_FOUND", "missing", {}, "req"))
    });

    render(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        topologyRepository={repository}
        listConfigSets={async () => [{ id: "cs-1", name: "default" }]}
      />
    );

    expect(
      await screen.findByText(/项目配置尚未准备完成/i)
    ).toBeVisible();
  });

  it("calls createBindingDraft then reloads with candidate revision", async () => {
    const repository = createRepository();
    const { act, fireEvent } = await import("@testing-library/react");

    render(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={async () => [{ id: "dcs-default-aurora", name: "default" }]}
      />
    );

    await waitFor(() => {
      expect(within(screen.getByRole("region", { name: "DTS 参数工作台" })).getByRole("treeitem", { name: /未分类 · sc8562/ })).toBeVisible();
    });
    const workspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    fireEvent.click(within(workspace).getByRole("treeitem", { name: /未分类 · sc8562/ }));
    await createGpioDraftFromWorkbench(workspace, fireEvent, { reason: "Create a typed binding draft" });

    await waitFor(() => {
      expect(repository.createBindingDraft).toHaveBeenCalledWith(
        "aurora",
        "binding-sc8562-gpio-int",
        expect.objectContaining({
          baseRevisionId: "rev-real-1",
          reason: "Create a typed binding draft"
        })
      );
    });

    await waitFor(() => {
      expect(repository.getTopology).toHaveBeenCalledWith(
        "aurora",
        "dcs-default-aurora",
        "rev-candidate-2",
        "effective", { scope: "managed" }
      );
    });
  });

  it("keeps the editing workbench mounted while a saved draft refreshes its revision", async () => {
    const refresh = createDeferred<Array<{ id: string; name: string }>>();
    const listConfigSets = vi.fn()
      .mockResolvedValueOnce([{ id: "dcs-default-aurora", name: "default" }])
      .mockImplementation(() => refresh.promise);
    const repository = createRepository();
    render(<ApiProjectTopologyWorkspace projectId="aurora" canEdit
      topologyRepository={repository} listConfigSets={listConfigSets} />);

    await screen.findByRole("button", { name: /参数详情 gpio_int（未分类 · sc8562/ });
    const workspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    await createGpioDraftFromWorkbench(workspace, fireEvent, {
      rawValue: "<&gpio13 30 0>", reason: "Keep the other unsaved parameter intact"
    });
    await waitFor(() => expect(listConfigSets.mock.calls.length).toBeGreaterThan(1));
    expect(workspace).toBeInTheDocument();

    await act(async () => {
      refresh.resolve([{ id: "dcs-default-aurora", name: "default" }]);
      await refresh.promise;
    });
    await waitFor(() => expect(workspace).toHaveAttribute("data-revision-id", "rev-candidate-2"));
    expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toBe(workspace);
  });

  it("keeps the editing session visible when a background revision refresh fails", async () => {
    const refresh = createDeferred<Array<{ id: string; name: string }>>();
    const listConfigSets = vi.fn()
      .mockResolvedValueOnce([{ id: "dcs-default-aurora", name: "default" }])
      .mockImplementation(() => refresh.promise);
    render(<ApiProjectTopologyWorkspace projectId="aurora" canEdit
      topologyRepository={createRepository()} listConfigSets={listConfigSets} />);
    await screen.findByRole("button", { name: /参数详情 gpio_int（未分类 · sc8562/ });
    const workspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    await createGpioDraftFromWorkbench(workspace, fireEvent, {
      rawValue: "<&gpio13 30 0>", reason: "Keep the saved session after a read failure"
    });
    await waitFor(() => expect(listConfigSets.mock.calls.length).toBeGreaterThan(1));
    await act(async () => { refresh.reject(new Error("Temporary revision read failure")); });
    expect(await screen.findByRole("button", { name: "重试更新" })).toBeVisible();
    expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toBe(workspace);
    expect(screen.getByRole("dialog")).toBeVisible();
    expect(screen.getByRole("textbox", { name: "修改原因" })).toHaveValue("Keep the saved session after a read failure");
  });

  it("clears stale parameter data if access is revoked during a background refresh", async () => {
    const refresh = createDeferred<Array<{ id: string; name: string }>>();
    const listConfigSets = vi.fn()
      .mockResolvedValueOnce([{ id: "dcs-default-aurora", name: "default" }])
      .mockImplementation(() => refresh.promise);
    render(<ApiProjectTopologyWorkspace projectId="aurora" canEdit
      topologyRepository={createRepository()} listConfigSets={listConfigSets} />);
    await screen.findByRole("button", { name: /参数详情 gpio_int（未分类 · sc8562/ });
    await createGpioDraftFromWorkbench(screen.getByRole("region", { name: "DTS 参数工作台" }), fireEvent,
      { reason: "Reviewable edit before access changes" });
    await waitFor(() => expect(listConfigSets.mock.calls.length).toBeGreaterThan(1));
    await act(async () => { refresh.reject(new WiseEffApiError("FORBIDDEN", "Access revoked", {}, "test")); });
    expect(await screen.findByText("没有权限执行该操作。")).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /参数详情 gpio_int/ })).not.toBeInTheDocument();
  });

  it("retains another parameter's unsaved input after saving the first server draft", async () => {
    render(<ApiProjectTopologyWorkspace projectId="aurora" canEdit topologyRepository={createRepository()}
      listConfigSets={async () => [{ id: "dcs-default-aurora", name: "default" }]} />);
    fireEvent.click(await screen.findByRole("treeitem", { name: /未分类 · mt5788/ }));
    const sibling = await screen.findByRole("button", { name: /参数详情 gpio_int（未分类 · mt5788/ });
    fireEvent.click(sibling);
    const siblingDialog = screen.getByRole("dialog", { name: /参数详情/ });
    fireEvent.change(within(siblingDialog).getByRole("textbox", { name: "目标值" }), { target: { value: "<&gpio6 21 0>" } });
    fireEvent.change(within(siblingDialog).getByRole("textbox", { name: "修改原因" }), { target: { value: "Do not lose this unsaved input" } });
    fireEvent.click(within(siblingDialog).getByRole("button", { name: "关闭" }));

    const workspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    fireEvent.click(within(workspace).getByRole("treeitem", { name: /未分类 · sc8562/ }));
    const savedDialog = await createGpioDraftFromWorkbench(workspace, fireEvent, {
      rawValue: "<&gpio13 30 0>", reason: "Save only the first parameter"
    });
    await waitFor(() => expect(workspace).toHaveAttribute("data-revision-id", "rev-candidate-2"));
    await waitFor(() => expect(within(savedDialog).getByRole("button", { name: "关闭" })).toBeEnabled());
    fireEvent.click(within(savedDialog).getByRole("button", { name: "关闭" }));
    fireEvent.click(within(workspace).getByRole("treeitem", { name: /未分类 · mt5788/ }));
    fireEvent.click(screen.getByRole("button", { name: /参数详情 gpio_int（未分类 · mt5788/ }));
    const reopened = screen.getByRole("dialog", { name: /参数详情/ });
    expect(within(reopened).getByRole("textbox", { name: "目标值" })).toHaveValue("<&gpio6 21 0>");
    expect(within(reopened).getByRole("textbox", { name: "修改原因" })).toHaveValue("Do not lose this unsaved input");
  });

  it.each(["set", "delete"] as const)("resumes a persisted canonical %s draft from the tray", async (action) => {
    const repository = createRepository();
    render(<ApiProjectTopologyWorkspace projectId="aurora" canEdit
      topologyRepository={repository}
      listConfigSets={async () => [{ id: "dcs-default-aurora", name: "default" }]}
      listDrafts={async () => [{
        id: "saved-canonical-draft", projectId: "aurora",
        projectParameterBindingId: "binding-sc8562-gpio-int", candidateConfigRevisionId: "rev-real-1",
        baseRevisionId: "rev-real-1", sourcePinId: null,
        targetValue: action === "delete" ? "" : "<&gpio13 31 0>", action,
        reason: "Saved reviewable reason", updatedAt: "2026-10-16T00:00:00Z"
      }]} />);
    const tray = await screen.findByRole("region", { name: "参数修改提交" });
    const edit = await within(tray).findByRole("button", { name: "继续编辑 gpio_int" });
    await waitFor(() => expect(edit).toBeEnabled());
    fireEvent.click(edit);
    const dialog = await screen.findByRole("dialog", { name: /参数详情/ });
    expect(within(dialog).getByRole("textbox", { name: "修改原因" })).toHaveValue("Saved reviewable reason");
    if (action === "set") {
      expect(within(dialog).getByRole("textbox", { name: "目标值" })).toHaveValue("<&gpio13 31 0>");
    }
    fireEvent.change(within(dialog).getByRole("textbox", { name: "修改原因" }), {
      target: { value: "Updated saved reviewable reason" }
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "保存草稿" }));
    await waitFor(() => expect(repository.createBindingDraft).toHaveBeenCalledWith("aurora", "binding-sc8562-gpio-int",
      expect.objectContaining({ reason: "Updated saved reviewable reason",
        ...(action === "delete" ? { action: "delete" } : { targetValue: { kind: "cells", bits: 32,
          groups: [[{ kind: "phandle", label: "gpio13" }, { kind: "integer", raw: "31", value: "31" }, { kind: "integer", raw: "0", value: "0" }]] } }) })));
  });

  it("creates a canonical delete draft without a target value", async () => {
    const createBindingDraft = vi.fn().mockResolvedValue({
      draftId: "canonical-delete-draft",
      parameterId: "binding-sc8562-gpio-int",
      candidateRevisionId: "rev-candidate-2",
      rawText: "",
      action: "delete",
      parameterSpecId: "spec-sc8562-gpio-int",
      projectParameterBindingId: "binding-sc8562-gpio-int",
      writeTarget: { role: "canonical-project-value-draft", propertyKey: "gpio_int" },
      overlayFileId: "",
      overlayFileName: ""
    });
    const repository = createRepository({ createBindingDraft });

    render(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={async () => [{ id: "dcs-default-aurora", name: "default" }]}
      />
    );

    await waitFor(() => {
      expect(within(screen.getByRole("region", { name: "DTS 参数工作台" })).getByRole("treeitem", { name: /未分类 · sc8562/ })).toBeVisible();
    });
    const workspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    fireEvent.click(within(workspace).getByRole("treeitem", { name: /未分类 · sc8562/ }));
    await createGpioDraftFromWorkbench(workspace, fireEvent, {
      action: "delete",
      reason: "移除过时属性"
    });

    await waitFor(() => expect(createBindingDraft).toHaveBeenCalledWith(
      "aurora",
      "binding-sc8562-gpio-int",
      expect.objectContaining({
        baseRevisionId: "rev-real-1",
        action: "delete",
        reason: "移除过时属性"
      })
    ));
    const [, , body] = createBindingDraft.mock.calls[0];
    expect(body).not.toHaveProperty("targetValue");
    expect(body).not.toHaveProperty("sourceTarget");
  });

  it("shows a newly created canonical pending draft immediately without a page reload", async () => {
    const { fireEvent } = await import("@testing-library/react");
    const createBindingDraft = vi.fn().mockResolvedValue({
      draftId: "canonical-pending-draft",
      parameterId: "binding-sc8562-gpio-int",
      candidateRevisionId: "rev-real-1",
      workingCandidateRevisionId: "rev-real-1",
      rawText: "<2000>",
      action: "set",
      parameterSpecId: "pdef_acme_power_iin_max",
      projectParameterBindingId: "binding-sc8562-gpio-int",
      writeTarget: { role: "canonical-project-value-draft", propertyKey: "iin_max" },
      overlayFileId: "",
      overlayFileName: ""
    });
    const repository = createRepository({ createBindingDraft });

    render(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={async () => [{ id: "dcs-default-aurora", name: "default" }]}
      />
    );

    await waitFor(() => {
      expect(within(screen.getByRole("region", { name: "DTS 参数工作台" })).getByRole("treeitem", { name: /未分类 · sc8562/ })).toBeVisible();
    });
    const workspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    fireEvent.click(within(workspace).getByRole("treeitem", { name: /未分类 · sc8562/ }));
    await createGpioDraftFromWorkbench(workspace, fireEvent, { reason: "Save published value" });

    await waitFor(() => expect(createBindingDraft).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/^本轮 1 项$/)).toBeVisible();
    expect(within(screen.getByRole("region", { name: "参数修改提交" })).getByText("Save published value")).toBeVisible();
  });

  it.each(["source-pin-849", null])("forwards the selected canonical software reviewer with source pin %s", async (sourcePinId) => {
    const listDrafts = vi.fn().mockResolvedValue([
      {
        id: "canonical-forwarded-draft",
        projectId: "aurora",
        projectParameterBindingId: "binding-sc8562-gpio-int",
        candidateConfigRevisionId: "rev-real-1",
        targetValue: "<2000>",
        action: "set" as const,
        reason: "Forward reviewer selection",
        updatedAt: "2026-07-23T02:00:00.000Z",
        baseRevisionId: "rev-real-1",
        sourcePinId,
        candidateId: "candidate-849"
      }
    ]);
    const submitProjectValueDraft = vi.fn().mockResolvedValue({});
    const canonicalRepository = {
      getCatalog: vi.fn().mockResolvedValue({ item: { catalogReleaseId: "release-849" } }),
      submitProjectValueDraft
    } as unknown as ParameterCatalogRepository;
    const repository = createRepository();

    render(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        canonicalRepository={canonicalRepository}
        listConfigSets={async () => [{ id: "dcs-default-aurora", name: "default" }]}
        listDrafts={listDrafts}
        listWorkflowAssignees={vi.fn().mockResolvedValue({
          hardwareCommitters: [],
          softwareCommitters: [{ id: "u-sw", name: "Software Reviewer" }],
          softwareUsers: []
        })}
      />
    );

    const tray = await screen.findByRole("region", { name: "参数修改提交" });
    const softwareReviewer = await within(tray).findByRole("combobox", { name: "软件审核人" });
    fireEvent.change(softwareReviewer, {
      target: { value: "u-sw" }
    });
    fireEvent.click(within(tray).getByRole("button", { name: /提交审核（1 项）/ }));

    await waitFor(() => {
      expect(submitProjectValueDraft).toHaveBeenCalledWith(
        "aurora",
        "canonical-forwarded-draft",
        { assignedToUserId: "u-sw" },
        {
          catalogReleaseId: "release-849",
          idempotencyKey: expect.any(String)
        }
      );
    });
    await waitFor(() => expect(screen.queryByRole("region", { name: "参数修改提交" })).not.toBeInTheDocument());
  });

  it("locks draft editing while a canonical review submission is pending", async () => {
    const submission = createDeferred<object>();
    const submitProjectValueDraft = vi.fn(() => submission.promise);
    render(<ApiProjectTopologyWorkspace projectId="aurora" canEdit
      topologyRepository={createRepository()}
      listConfigSets={async () => [{ id: "dcs-default-aurora", name: "default" }]}
      listDrafts={async () => [{ id: "canonical-locked-draft", projectId: "aurora",
        projectParameterBindingId: "binding-sc8562-gpio-int", candidateConfigRevisionId: "rev-real-1",
        targetValue: "<&gpio13 31 0>", reason: "Review before applying", action: "set",
        updatedAt: "2026-10-16T00:00:00Z", baseRevisionId: "rev-real-1", sourcePinId: null }]}
      listWorkflowAssignees={async () => ({ hardwareCommitters: [],
        softwareCommitters: [{ id: "reviewer", name: "Reviewer" }], softwareUsers: [] })}
      canonicalRepository={{ getCatalog: async () => ({ item: { catalogReleaseId: "release-1" } }),
        submitProjectValueDraft } as unknown as ParameterCatalogRepository} />);
    const tray = await screen.findByRole("region", { name: "参数修改提交" });
    const submit = within(tray).getByRole("button", { name: /^提交审核/ });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    await waitFor(() => expect(submitProjectValueDraft).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: /参数详情 gpio_int（未分类 · sc8562/ }));
    const detail = screen.getByRole("dialog", { name: /参数详情/ });
    expect(within(detail).getByRole("textbox", { name: "目标值" })).toBeDisabled();
    expect(within(detail).getByRole("button", { name: "保存草稿" })).toBeDisabled();
    await act(async () => { submission.resolve({}); await submission.promise; });
    await waitFor(() => expect(screen.queryByRole("region", { name: "参数修改提交" })).not.toBeInTheDocument());
  });

  it("shows a partial canonical submission failure, retries only its remaining draft, and ignores a stale retry", async () => {
    const secondSubmission = createDeferred<object>();
    const retry = createDeferred<object>();
    const submitProjectValueDraft = vi.fn().mockResolvedValueOnce({})
      .mockImplementationOnce(() => secondSubmission.promise).mockImplementationOnce(() => retry.promise);
    const props: WorkspaceProps = {
      projectId: "aurora", canEdit: true, topologyRepository: createRepository(),
      listConfigSets: async () => [{ id: "dcs-default-aurora", name: "default" }],
      listDrafts: async (projectId) => projectId === "aurora" ? [
        { id: "canonical-completed", projectParameterBindingId: "binding-sc8562-gpio-int", reason: "Completed draft" },
        { id: "canonical-remaining", projectParameterBindingId: "binding-mt5788-gpio-int", reason: "Remaining draft" }
      ].map((draft) => ({ ...draft, projectId, candidateConfigRevisionId: "rev-real-1", baseRevisionId: "rev-real-1",
        sourcePinId: null, action: "set" as const, targetValue: "<31>", updatedAt: "2026-10-16T00:00:00Z" })) : [],
      listWorkflowAssignees: async () => ({ hardwareCommitters: [],
        softwareCommitters: [{ id: "reviewer", name: "Reviewer" }], softwareUsers: [] }),
      canonicalRepository: { getCatalog: async () => ({ item: { catalogReleaseId: "release-1" } }),
        submitProjectValueDraft } as unknown as ParameterCatalogRepository
    };
    const rendered = render(<ApiProjectTopologyWorkspace {...props} />);
    const tray = await screen.findByRole("region", { name: "参数修改提交" });
    const submit = within(tray).getByRole("button", { name: /^提交审核/ });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    await waitFor(() => expect(submitProjectValueDraft).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(within(tray).queryByText("Completed draft")).not.toBeInTheDocument());
    await act(async () => { secondSubmission.reject(new Error("Second draft review service failed")); });
    const failure = await screen.findByRole("alert", { name: "部分草稿提交失败" });
    expect(failure).toHaveTextContent("已提交 1 项");
    expect(failure).toHaveTextContent("其余草稿提交失败：提交软件审核失败，请稍后重试。");
    expect(within(tray).getByText("Remaining draft")).toBeVisible();
    const retryButton = within(tray).getByRole("button", { name: "提交审核（1 项）" });
    await waitFor(() => expect(retryButton).toBeEnabled());
    fireEvent.click(retryButton);
    await waitFor(() => expect(submitProjectValueDraft).toHaveBeenCalledTimes(3));
    expect(submitProjectValueDraft.mock.calls.map((call) => call[1]))
      .toEqual(["canonical-completed", "canonical-remaining", "canonical-remaining"]);
    expect(screen.queryByRole("alert", { name: "部分草稿提交失败" })).not.toBeInTheDocument();
    rendered.rerender(<ApiProjectTopologyWorkspace {...props} projectId="nebula" />);
    await waitFor(() => expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toHaveAttribute("data-project-id", "nebula"));
    await act(async () => { retry.reject(new Error("Stale retry failure")); });
    expect(screen.queryByRole("alert", { name: "部分草稿提交失败" })).not.toBeInTheDocument();
    expect(screen.queryByText("Stale retry failure")).not.toBeInTheDocument();
  });

  it("drops the previous project's candidate revision and draft before loading the next project", async () => {
    const { fireEvent } = await import("@testing-library/react");
    const { WiseEffApiError } = await import("@/infrastructure/http/apiClient");
    const getTopology = vi.fn(async (projectId: string, configSetId: string, revisionId: string, view: "source" | "effective") => {
      if (projectId === "nebula" && revisionId === "rev-candidate-2") {
        throw new WiseEffApiError("NOT_FOUND", "foreign candidate revision", {}, "req-project-switch");
      }
      const resolvedRevisionId = revisionId === "current" ? `rev-${projectId}-current` : revisionId;
      return view === "source"
        ? {
            view: "source" as const,
            revisionId: resolvedRevisionId,
            configSetId,
            projectId,
            status: "resolved",
            incompleteBase: false,
            diagnostics: [],
            nodes: TOPOLOGY_TEACHING_SOURCE_NODES
          }
        : {
            view: "effective" as const,
            revisionId: resolvedRevisionId,
            configSetId,
            projectId,
            status: "resolved",
            incompleteBase: false,
            diagnostics: [],
            nodes: TOPOLOGY_TEACHING_EFFECTIVE_NODES
          };
    });
    const repository = createRepository({ getTopology });
    const listConfigSets = vi.fn(async (projectId: string) => [
      { id: `dcs-default-${projectId}`, name: "default" }
    ]);
    const { rerender } = render(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={listConfigSets}
      />
    );

    await screen.findByRole("treeitem", { name: /未分类 · sc8562/ });
    const auroraWorkspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    fireEvent.click(within(auroraWorkspace).getByRole("treeitem", { name: /未分类 · sc8562/ }));
    await createGpioDraftFromWorkbench(auroraWorkspace, fireEvent, { reason: "Create Aurora candidate before switching projects" });

    await screen.findByRole("region", { name: "参数修改提交" });
    await waitFor(() => {
      expect(getTopology).toHaveBeenCalledWith(
        "aurora",
        "dcs-default-aurora",
        "rev-candidate-2",
        "effective", { scope: "managed" }
      );
    });

    rerender(
      <ApiProjectTopologyWorkspace
        projectId="nebula"
        canEdit
        topologyRepository={repository}
        listConfigSets={listConfigSets}
      />
    );

    await waitFor(() => {
      expect(getTopology).toHaveBeenCalledWith(
        "nebula",
        "dcs-default-nebula",
        "current",
        "effective", { scope: "managed" }
      );
    });
    await waitFor(() => {
      expect(screen.queryByRole("region", { name: "参数修改提交" })).not.toBeInTheDocument();
      expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toHaveAttribute(
        "data-revision-id",
        "rev-nebula-current"
      );
    });
    expect(getTopology).not.toHaveBeenCalledWith(
      "nebula",
      "dcs-default-nebula",
      "rev-candidate-2",
      "effective", { scope: "managed" }
    );
  });

  it("ignores an Aurora draft response that resolves after switching to Nebula", async () => {
    const { act, fireEvent } = await import("@testing-library/react");
    let resolveDraft!: (value: Awaited<ReturnType<ParameterTopologyRepository["createBindingDraft"]>>) => void;
    const draftPromise = new Promise<Awaited<ReturnType<ParameterTopologyRepository["createBindingDraft"]>>>((resolve) => {
      resolveDraft = resolve;
    });
    const createBindingDraft = vi.fn(() => draftPromise);
    const repository = createRepository({ createBindingDraft });
    const listConfigSets = vi.fn(async (projectId: string) => [
      { id: `dcs-default-${projectId}`, name: "default" }
    ]);
    const listWorkflowAssignees = vi.fn().mockResolvedValue({
      hardwareCommitters: [{ id: "u-hw", name: "Hardware Reviewer" }],
      softwareCommitters: [{ id: "u-sw", name: "Software Reviewer" }],
      softwareUsers: [{ id: "u-user", name: "Software Merger" }]
    });
    const { rerender } = render(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={listConfigSets}
        listWorkflowAssignees={listWorkflowAssignees}
      />
    );

    await screen.findByRole("treeitem", { name: /未分类 · sc8562/ });
    const workspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    fireEvent.click(within(workspace).getByRole("treeitem", { name: /未分类 · sc8562/ }));
    await createGpioDraftFromWorkbench(workspace, fireEvent, { reason: "Aurora request must not leak" });
    await waitFor(() => expect(createBindingDraft).toHaveBeenCalledWith(
      "aurora",
      "binding-sc8562-gpio-int",
      expect.any(Object)
    ));

    rerender(
      <ApiProjectTopologyWorkspace
        projectId="nebula"
        canEdit
        topologyRepository={repository}
        listConfigSets={listConfigSets}
        listWorkflowAssignees={listWorkflowAssignees}
      />
    );
    await waitFor(() => {
      expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toHaveAttribute(
        "data-revision-id",
        "rev-real-1"
      );
    });

    await act(async () => {
      resolveDraft({
        draftId: "draft-aurora-late",
        parameterId: "binding-sc8562-gpio-int",
        candidateRevisionId: "rev-aurora-late",
        rawText: "<&gpio13 30 0>",
        action: "set",
        parameterSpecId: "spec-sc8562-gpio-int",
        projectParameterBindingId: "binding-sc8562-gpio-int",
        writeTarget: { role: "overlay", propertyKey: "gpio_int", targetRef: "sc8562" },
        overlayFileId: "file-overlay",
        overlayFileName: "overlay.dts"
      });
    });

    await waitFor(() => {
      expect(screen.queryByRole("region", { name: "参数修改提交" })).not.toBeInTheDocument();
    });
    expect(listWorkflowAssignees).not.toHaveBeenCalled();
    expect(repository.getTopology).not.toHaveBeenCalledWith(
      "nebula",
      "dcs-default-nebula",
      "rev-aurora-late",
      "effective", { scope: "managed" }
    );
  });

  it("ignores a stale Aurora draft after switching Aurora to Nebula and back to Aurora", async () => {
    const { act, fireEvent } = await import("@testing-library/react");
    const draftRequest = createDeferred<Awaited<ReturnType<ParameterTopologyRepository["createBindingDraft"]>>>();
    const currentDraftRequest = createDeferred<Awaited<ReturnType<ParameterTopologyRepository["createBindingDraft"]>>>();
    const createBindingDraft = vi.fn()
      .mockImplementationOnce(() => draftRequest.promise)
      .mockImplementationOnce(() => currentDraftRequest.promise);
    const repository = createRepository({ createBindingDraft });
    const listConfigSets = vi.fn(async (projectId: string) => [
      { id: `dcs-default-${projectId}`, name: "default" }
    ]);
    const { rerender } = render(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={listConfigSets}
      />
    );

    await screen.findByRole("treeitem", { name: /未分类 · sc8562/ });
    let workspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    fireEvent.click(within(workspace).getByRole("treeitem", { name: /未分类 · sc8562/ }));
    await createGpioDraftFromWorkbench(workspace, fireEvent, { reason: "Stale Aurora draft must not return after switching back" });
    await waitFor(() => expect(createBindingDraft).toHaveBeenCalledWith(
      "aurora",
      "binding-sc8562-gpio-int",
      expect.any(Object)
    ));

    rerender(
      <ApiProjectTopologyWorkspace
        projectId="nebula"
        canEdit
        topologyRepository={repository}
        listConfigSets={listConfigSets}
      />
    );
    await waitFor(() => {
      expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toHaveAttribute(
        "data-config-set-id",
        "dcs-default-nebula"
      );
    });
    rerender(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={listConfigSets}
      />
    );
    await waitFor(() => {
      expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toHaveAttribute(
        "data-config-set-id",
        "dcs-default-aurora"
      );
    });
    const auroraSummaryCalls = () => vi.mocked(repository.getTopology).mock.calls
      .filter(([requestProjectId, , , , options]) => requestProjectId === "aurora" && !options?.logicalNodeId).length;
    const initialSummaries = auroraSummaryCalls();

    await act(async () => {
      draftRequest.resolve({
        draftId: "draft-aurora-stale",
        parameterId: "binding-sc8562-gpio-int",
        candidateRevisionId: "rev-aurora-stale",
        rawText: "<&gpio13 30 0>",
        action: "set",
        parameterSpecId: "spec-sc8562-gpio-int",
        projectParameterBindingId: "binding-sc8562-gpio-int",
        writeTarget: { role: "overlay", propertyKey: "gpio_int", targetRef: "sc8562" },
        overlayFileId: "file-overlay",
        overlayFileName: "overlay.dts"
      });
      await draftRequest.promise;
    });

    workspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    fireEvent.click(within(workspace).getByRole("treeitem", { name: /未分类 · sc8562/ }));
    await createGpioDraftFromWorkbench(workspace, fireEvent, {
      reason: "Current Aurora draft after stale response settled"
    });
    await waitFor(() => expect(createBindingDraft).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("region", { name: "参数修改提交" })).not.toBeInTheDocument();
    expect(auroraSummaryCalls()).toBe(initialSummaries);
    expect(repository.getTopology).not.toHaveBeenCalledWith(
      "aurora",
      "dcs-default-aurora",
      "rev-aurora-stale",
      "effective", { scope: "managed" }
    );

    await act(async () => {
      currentDraftRequest.resolve({
        draftId: "draft-aurora-current",
        parameterId: "binding-sc8562-gpio-int",
        candidateRevisionId: "rev-aurora-current",
        rawText: "<&gpio13 31 0>",
        action: "set",
        parameterSpecId: "spec-sc8562-gpio-int",
        projectParameterBindingId: "binding-sc8562-gpio-int",
        writeTarget: { role: "overlay", propertyKey: "gpio_int", targetRef: "sc8562" },
        overlayFileId: "file-overlay",
        overlayFileName: "overlay.dts"
      });
      await currentDraftRequest.promise;
    });
    await waitFor(() => expect(screen.getByRole("region", { name: "参数修改提交" })).toBeVisible());
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toHaveAttribute(
        "data-revision-id",
        "rev-aurora-current"
      )
    );
  });

  it("drops a stale Aurora draft error after switching back and releases only its draft lock", async () => {
    const { act, fireEvent } = await import("@testing-library/react");
    const draftRequest = createDeferred<Awaited<ReturnType<ParameterTopologyRepository["createBindingDraft"]>>>();
    const createBindingDraft = vi.fn()
      .mockImplementationOnce(() => draftRequest.promise)
      .mockResolvedValueOnce({
        draftId: "draft-aurora-current",
        parameterId: "binding-sc8562-gpio-int",
        candidateRevisionId: "rev-aurora-current",
        rawText: "<&gpio13 31 0>",
        action: "set" as const,
        parameterSpecId: "spec-sc8562-gpio-int",
        projectParameterBindingId: "binding-sc8562-gpio-int",
        writeTarget: { role: "overlay", propertyKey: "gpio_int", targetRef: "sc8562" },
        overlayFileId: "file-overlay",
        overlayFileName: "overlay.dts"
      });
    const repository = createRepository({ createBindingDraft });
    const listConfigSets = vi.fn(async (projectId: string) => [
      { id: `dcs-default-${projectId}`, name: "default" }
    ]);
    const { rerender } = render(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={listConfigSets}
      />
    );

    await screen.findByRole("treeitem", { name: /未分类 · sc8562/ });
    let workspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    fireEvent.click(within(workspace).getByRole("treeitem", { name: /未分类 · sc8562/ }));
    await createGpioDraftFromWorkbench(workspace, fireEvent, { reason: "Stale Aurora error must not block current Aurora" });
    await waitFor(() => expect(createBindingDraft).toHaveBeenCalledTimes(1));

    rerender(
      <ApiProjectTopologyWorkspace
        projectId="nebula"
        canEdit
        topologyRepository={repository}
        listConfigSets={listConfigSets}
      />
    );
    await waitFor(() => {
      expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toHaveAttribute(
        "data-config-set-id",
        "dcs-default-nebula"
      );
    });
    rerender(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={listConfigSets}
      />
    );
    await waitFor(() => {
      expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toHaveAttribute(
        "data-config-set-id",
        "dcs-default-aurora"
      );
    });

    await act(async () => {
      draftRequest.reject(new Error("Stale Aurora draft failed"));
      await draftRequest.promise.catch(() => undefined);
    });

    expect(screen.queryByRole("region", { name: "参数修改提交" })).not.toBeInTheDocument();
    expect(screen.queryByText("Stale Aurora draft failed")).not.toBeInTheDocument();

    workspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    fireEvent.click(within(workspace).getByRole("treeitem", { name: /未分类 · sc8562/ }));
    await createGpioDraftFromWorkbench(workspace, fireEvent, {
      reason: "Current Aurora draft after stale error settled"
    });
    await waitFor(() => expect(screen.getByRole("region", { name: "参数修改提交" })).toBeVisible());
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toHaveAttribute(
        "data-revision-id",
        "rev-aurora-current"
      )
    );
  });

  it("aligns same-project pending drafts to the shared working tip after create", async () => {
    const createBindingDraft = vi.fn()
      .mockResolvedValueOnce({
        draftId: "draft-gpio",
        parameterId: "binding-sc8562-gpio-int",
        candidateRevisionId: "candidate-gpio",
        workingCandidateRevisionId: "working-tip-1",
        rebasedDraftIds: [],
        rawText: "<&gpio13 30 0>",
        action: "set" as const,
        parameterSpecId: "spec-sc8562-gpio-int",
        projectParameterBindingId: "binding-sc8562-gpio-int",
        writeTarget: { role: "overlay", propertyKey: "gpio_int", targetRef: "sc8562" },
        overlayFileId: "file-overlay",
        overlayFileName: "overlay.dts"
      })
      .mockResolvedValueOnce({
        draftId: "draft-status",
        parameterId: "binding-mt5788-gpio-int",
        candidateRevisionId: "candidate-mt5788",
        workingCandidateRevisionId: "working-tip-2",
        rebasedDraftIds: ["draft-gpio"],
        rawText: "<&gpio6 16 0>",
        action: "set" as const,
        parameterSpecId: "spec-mt5788-gpio-int",
        projectParameterBindingId: "binding-mt5788-gpio-int",
        writeTarget: { role: "overlay", propertyKey: "gpio_int", targetRef: "mt5788" },
        overlayFileId: "file-overlay",
        overlayFileName: "overlay.dts"
      });
    const repository = createRepository({
      createBindingDraft,
    });
    const loadTopology = repository.getTopology;
    const firstReload = createDeferred<void>();
    repository.getTopology = vi.fn<ParameterTopologyRepository["getTopology"]>(async (...args) => {
      if (args[2] === "working-tip-1" && args[3] === "effective") {
        await firstReload.promise;
      }
      return loadTopology(...args);
    });

    render(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={async () => [{ id: "dcs-default-aurora", name: "default" }]}
        listWorkflowAssignees={vi.fn().mockResolvedValue({
          hardwareCommitters: [{ id: "u-hw", name: "Hardware Reviewer" }],
          softwareCommitters: [{ id: "u-sw", name: "Software Reviewer" }],
          softwareUsers: [{ id: "u-user", name: "Software Merger" }]
        })}
        submitBindingChanges={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const sc8562 = await screen.findByRole("treeitem", { name: /未分类 · sc8562/ });
    let workspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    expect(workspace).toContainElement(sc8562);
    fireEvent.click(sc8562);
    await createGpioDraftFromWorkbench(workspace, fireEvent, {
      reason: "First binding draft",
      rawValue: "<&gpio13 30 0>"
    });

    // Observe both states before allowing the first reload to settle.
    expect(await screen.findByText("正在更新参数版本，当前输入已保留…")).toBeVisible();
    expect(screen.getByRole("region", { name: "参数修改提交" })).toBeVisible();
    await act(async () => {
      firstReload.resolve(undefined);
      await firstReload.promise;
    });
    workspace = await waitForDtsWorkspace("data-revision-id", "working-tip-1");
    const mt5788 = within(workspace).getByRole("treeitem", { name: /未分类 · mt5788/ });
    fireEvent.click(mt5788);
    await waitFor(() => {
      expect(workspace).toContainElement(mt5788);
      expect(mt5788).toHaveAttribute("aria-selected", "true");
    });
    await createGpioDraftFromWorkbench(workspace, fireEvent, {
      reason: "Second binding draft",
      rawValue: "<&gpio6 16 0>",
      editButtonName: /参数详情 gpio_int（未分类 · mt5788/
    });
    await waitFor(() => expect(createBindingDraft).toHaveBeenCalledTimes(2));

    await waitForDtsWorkspace("data-revision-id", "working-tip-2");
    const tray = screen.getByRole("region", { name: "参数修改提交" });
    expect(within(tray).getByText(/^本轮 2 项$/)).toBeVisible();
    expect(within(tray).queryByText("技术身份")).not.toBeInTheDocument();
    const submitButton = within(tray).getByRole("button", { name: /^提交审核/ });
    await waitFor(() => expect(submitButton).toBeEnabled());
  });

  it("submits a typed binding draft with server-filtered role assignees", async () => {
    const repository = createRepository({
      createBindingDraft: vi.fn().mockResolvedValue({
        draftId: "draft-typed-1",
        parameterId: "binding-sc8562-gpio-int",
        candidateRevisionId: "rev-candidate-2",
        rawText: "<&gpio13 30 0>",
        action: "set",
        parameterSpecId: "spec-sc8562-gpio-int",
        projectParameterBindingId: "binding-sc8562-gpio-int",
        writeTarget: { role: "overlay", propertyKey: "gpio_int", targetRef: "sc8562" },
        overlayFileId: "file-overlay",
        overlayFileName: "overlay.dts"
      })
    });
    const listWorkflowAssignees = vi.fn().mockResolvedValue({
      hardwareCommitters: [{ id: "u-hw", name: "Hardware Reviewer" }],
      softwareCommitters: [{ id: "u-sw", name: "Software Reviewer" }],
      softwareUsers: [{ id: "u-user", name: "Software Merger" }]
    });
    const submitBindingChanges = vi.fn().mockResolvedValue(undefined);
    const onNavigate = vi.fn();
    const { fireEvent } = await import("@testing-library/react");

    render(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={async () => [{ id: "dcs-default-aurora", name: "default" }]}
        listWorkflowAssignees={listWorkflowAssignees}
        submitBindingChanges={submitBindingChanges}
        onNavigate={onNavigate}
      />
    );

    await screen.findByRole("treeitem", { name: /未分类 · sc8562/ });
    const workspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    fireEvent.click(within(workspace).getByRole("treeitem", { name: /未分类 · sc8562/ }));
    await createGpioDraftFromWorkbench(workspace, fireEvent, { reason: "Raise gpio line for typed workflow", rawValue: "<&gpio13 30 0>" });

    const submission = await screen.findByRole("region", { name: "参数修改提交" });
    expect(within(submission).getByRole("heading", { name: "本轮已修改" })).toBeVisible();
    await waitFor(() => expect(listWorkflowAssignees).toHaveBeenCalledWith("aurora"));
    expect(await within(submission).findByLabelText("硬件审核人")).toHaveAttribute("data-value", "u-hw");
    expect(within(submission).getByLabelText("软件审核人")).toHaveAttribute("data-value", "u-sw");
    expect(within(submission).getByLabelText("软件合入人")).toHaveAttribute("data-value", "u-user");
    const submitButton = within(submission).getByRole("button", { name: /^提交审核/ });
    await waitFor(() => expect(submitButton).toBeEnabled());
    fireEvent.click(submitButton);

    await waitFor(() => {
      expect(submitBindingChanges).toHaveBeenCalledWith({
        projectId: "aurora",
        items: [
          {
            draftId: "draft-typed-1",
            action: "set",
            targetValue: "<&gpio13 30 0>",
            reason: "Raise gpio line for typed workflow",
            projectParameterBindingId: "binding-sc8562-gpio-int",
            parameterSpecId: "spec-sc8562-gpio-int",
            editSubjectKind: "binding"
          }
        ],
        assignees: {
          hardwareCommitterId: "u-hw",
          softwareCommitterId: "u-sw",
          softwareUserId: "u-user"
        }
      });
    });
    // Consumed drafts leave the tray; the success notice links to the submitter's records.
    const successNotice = await screen.findByRole("region", { name: "参数提交结果" });
    expect(within(successNotice).getByRole("status")).toHaveTextContent(/已提交正式审核（1 项）/);
    fireEvent.click(within(successNotice).getByRole("button", { name: "查看我的提交" }));
    expect(onNavigate).toHaveBeenCalledWith("/parameter-changes?scope=mine&project=aurora");
  });

  it("replaces a draft for the same binding and keeps the original binding value in the current-edits diff", async () => {
    const createBindingDraft = vi.fn()
      .mockResolvedValueOnce({
        draftId: "draft-first",
        parameterId: "binding-sc8562-gpio-int",
        candidateRevisionId: "candidate-first",
        rawText: "<&gpio13 30 0>",
        action: "set" as const,
        parameterSpecId: "spec-sc8562-gpio-int",
        projectParameterBindingId: "binding-sc8562-gpio-int",
        writeTarget: { role: "overlay", propertyKey: "gpio_int", targetRef: "sc8562" },
        overlayFileId: "file-overlay",
        overlayFileName: "overlay.dts"
      })
      .mockResolvedValueOnce({
        draftId: "draft-replacement",
        parameterId: "binding-sc8562-gpio-int",
        candidateRevisionId: "candidate-replacement",
        rawText: "<&gpio13 31 0>",
        action: "set" as const,
        parameterSpecId: "spec-sc8562-gpio-int",
        projectParameterBindingId: "binding-sc8562-gpio-int",
        writeTarget: { role: "overlay", propertyKey: "gpio_int", targetRef: "sc8562" },
        overlayFileId: "file-overlay",
        overlayFileName: "overlay.dts"
      });
    const repository = createRepository({ createBindingDraft });
    const { fireEvent } = await import("@testing-library/react");

    render(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={async () => [{ id: "dcs-default-aurora", name: "default" }]}
        listWorkflowAssignees={vi.fn().mockResolvedValue({
          hardwareCommitters: [{ id: "u-hw", name: "Hardware Reviewer" }],
          softwareCommitters: [{ id: "u-sw", name: "Software Reviewer" }],
          softwareUsers: [{ id: "u-user", name: "Software Merger" }]
        })}
        submitBindingChanges={vi.fn().mockResolvedValue(undefined)}
      />
    );

    await screen.findByRole("treeitem", { name: /未分类 · sc8562/ });
    const workspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    fireEvent.click(within(workspace).getByRole("treeitem", { name: /未分类 · sc8562/ }));
    await createGpioDraftFromWorkbench(workspace, fireEvent, { reason: "First typed change", rawValue: "<&gpio13 30 0>" });
    await waitFor(() => expect(createBindingDraft).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toHaveAttribute("data-revision-id", "candidate-first"));

    const replacementWorkspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    fireEvent.click(within(replacementWorkspace).getByRole("treeitem", { name: /未分类 · sc8562/ }));
    await createGpioDraftFromWorkbench(replacementWorkspace, fireEvent, { reason: "Replacement typed change", rawValue: "<&gpio13 31 0>" });
    await waitFor(() => expect(createBindingDraft).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toHaveAttribute(
        "data-revision-id",
        "candidate-replacement"
      );
    });

    const tray = await screen.findByRole("region", { name: "参数修改提交" });
    const diff = within(tray).getByLabelText("gpio_int 值变更");
    expect(within(diff).getByText("<&gpio13 29 0>")).toBeVisible();
    expect(within(diff).getByText("<&gpio13 31 0>")).toBeVisible();
    expect(within(tray).queryByText("candidate-first")).not.toBeInTheDocument();
    expect(within(tray).queryByText("技术身份")).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toHaveAttribute(
      "data-revision-id",
      "candidate-replacement"
    );
    expect(within(tray).getByText(/^本轮 1 项$/)).toBeVisible();
  });

  it("locks only the submitting project until the real submit mutation settles", async () => {
    let resolveSubmit!: () => void;
    const pendingSubmit = new Promise<void>((resolve) => {
      resolveSubmit = resolve;
    });
    const submitBindingChanges = vi.fn(() => pendingSubmit);
    const createBindingDraft = vi.fn().mockResolvedValue({
      draftId: "draft-project-lock",
      parameterId: "binding-sc8562-gpio-int",
      candidateRevisionId: "candidate-project-lock",
      rawText: "<&gpio13 30 0>",
      action: "set" as const,
      parameterSpecId: "spec-sc8562-gpio-int",
      projectParameterBindingId: "binding-sc8562-gpio-int",
      writeTarget: { role: "overlay", propertyKey: "gpio_int", targetRef: "sc8562" },
      overlayFileId: "file-overlay",
      overlayFileName: "overlay.dts"
    });
    const repository = createRepository({ createBindingDraft });
    const listConfigSets = vi.fn(async (projectId: string) => [
      { id: `dcs-default-${projectId}`, name: "default" }
    ]);
    const listWorkflowAssignees = vi.fn().mockResolvedValue({
      hardwareCommitters: [{ id: "u-hw", name: "Hardware Reviewer" }],
      softwareCommitters: [{ id: "u-sw", name: "Software Reviewer" }],
      softwareUsers: [{ id: "u-user", name: "Software Merger" }]
    });
    const { act, fireEvent } = await import("@testing-library/react");
    const { rerender } = render(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={listConfigSets}
        listWorkflowAssignees={listWorkflowAssignees}
        submitBindingChanges={submitBindingChanges}
      />
    );

    await screen.findByRole("treeitem", { name: /未分类 · sc8562/ });
    let workspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    fireEvent.click(within(workspace).getByRole("treeitem", { name: /未分类 · sc8562/ }));
    await createGpioDraftFromWorkbench(workspace, fireEvent, { reason: "Lock Aurora while submitting", rawValue: "<&gpio13 30 0>" });

    const tray = await screen.findByRole("region", { name: "参数修改提交" });
    const submit = within(tray).getByRole("button", { name: /^提交审核/ });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    expect(submitBindingChanges).toHaveBeenCalledTimes(1);
    expect(within(tray).getByRole("button", { name: "移出本轮修改" })).toBeDisabled();
    expect(within(tray).getByLabelText("硬件审核人")).toBeDisabled();

    workspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    fireEvent.click(within(workspace).getByRole("treeitem", { name: /未分类 · sc8562/ }));
    const detail = await openParameterEditor(workspace, /参数详情 gpio_int（未分类 · sc8562/);
    expect(within(detail).getByRole("textbox", { name: "目标值" })).toBeDisabled();
    expect(within(detail).getByRole("button", { name: "保存草稿" })).toBeDisabled();
    expect(createBindingDraft).toHaveBeenCalledTimes(1);

    rerender(
      <ApiProjectTopologyWorkspace
        projectId="nebula"
        canEdit
        topologyRepository={repository}
        listConfigSets={listConfigSets}
        listWorkflowAssignees={listWorkflowAssignees}
        submitBindingChanges={submitBindingChanges}
      />
    );
    workspace = await waitForDtsWorkspace("data-config-set-id", "dcs-default-nebula");
    fireEvent.click(within(workspace).getByRole("treeitem", { name: /未分类 · sc8562/ }));
    await expectGpioEditorPermission(workspace, true);

    rerender(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={listConfigSets}
        listWorkflowAssignees={listWorkflowAssignees}
        submitBindingChanges={submitBindingChanges}
      />
    );
    workspace = await waitForDtsWorkspace("data-config-set-id", "dcs-default-aurora");
    fireEvent.click(within(workspace).getByRole("treeitem", { name: /未分类 · sc8562/ }));
    await expectGpioEditorPermission(workspace, false);

    await act(async () => {
      resolveSubmit();
      await pendingSubmit;
    });
    await expectGpioEditorPermission(workspace, true);
  });

  it("blocks formal submit while a delayed replacement draft mutation owns the project lock", async () => {
    let resolveReplacement!: (value: Awaited<ReturnType<ParameterTopologyRepository["createBindingDraft"]>>) => void;
    const replacementRequest = new Promise<Awaited<ReturnType<ParameterTopologyRepository["createBindingDraft"]>>>((resolve) => {
      resolveReplacement = resolve;
    });
    const createBindingDraft = vi.fn()
      .mockResolvedValueOnce({
        draftId: "draft-reused",
        parameterId: "binding-sc8562-gpio-int",
        candidateRevisionId: "candidate-first",
        rawText: "<&gpio13 30 0>",
        action: "set" as const,
        parameterSpecId: "spec-sc8562-gpio-int",
        projectParameterBindingId: "binding-sc8562-gpio-int",
        writeTarget: { role: "overlay", propertyKey: "gpio_int", targetRef: "sc8562" },
        overlayFileId: "file-overlay",
        overlayFileName: "overlay.dts"
      })
      .mockImplementationOnce(() => replacementRequest);
    const repository = createRepository({ createBindingDraft });
    const submitBindingChanges = vi.fn().mockResolvedValue(undefined);
    const listConfigSets = vi.fn(async (projectId: string) => [
      { id: `dcs-default-${projectId}`, name: "default" }
    ]);
    const listWorkflowAssignees = vi.fn().mockResolvedValue({
      hardwareCommitters: [{ id: "u-hw", name: "Hardware Reviewer" }],
      softwareCommitters: [{ id: "u-sw", name: "Software Reviewer" }],
      softwareUsers: [{ id: "u-user", name: "Software Merger" }]
    });
    const { act, fireEvent } = await import("@testing-library/react");
    const { rerender } = render(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={listConfigSets}
        listWorkflowAssignees={listWorkflowAssignees}
        submitBindingChanges={submitBindingChanges}
      />
    );

    const moduleItem = await screen.findByRole("treeitem", { name: /未分类 · sc8562/ });
    let workspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    expect(workspace).toContainElement(moduleItem);
    fireEvent.click(moduleItem);
    await createGpioDraftFromWorkbench(workspace, fireEvent, { reason: "Create first draft", rawValue: "<&gpio13 30 0>" });
    workspace = await waitForDtsWorkspace("data-revision-id", "candidate-first");
    await screen.findByRole("region", { name: "参数修改提交" });

    fireEvent.click(within(workspace).getByRole("treeitem", { name: /未分类 · sc8562/ }));
    await createGpioDraftFromWorkbench(workspace, fireEvent, {
      reason: "Delayed replacement",
      rawValue: "<&gpio13 31 0>"
    });
    await waitFor(() => expect(createBindingDraft).toHaveBeenCalledTimes(2));

    let tray = screen.getByRole("region", { name: "参数修改提交", hidden: true });
    const blockedSubmit = within(tray).getByText(/^提交审核/).closest("button") as HTMLButtonElement;
    expect(blockedSubmit).toBeDisabled();
    expect(within(tray).getByRole("alert", { hidden: true })).toHaveTextContent(/正在保存草稿/);
    fireEvent.click(blockedSubmit);
    expect(submitBindingChanges).not.toHaveBeenCalled();
    await expectGpioEditorPermission(workspace, false);
    expect(createBindingDraft).toHaveBeenCalledTimes(2);

    rerender(
      <ApiProjectTopologyWorkspace
        projectId="nebula"
        canEdit
        topologyRepository={repository}
        listConfigSets={listConfigSets}
        listWorkflowAssignees={listWorkflowAssignees}
        submitBindingChanges={submitBindingChanges}
      />
    );
    workspace = await waitForDtsWorkspace("data-config-set-id", "dcs-default-nebula");
    fireEvent.click(within(workspace).getByRole("treeitem", { name: /未分类 · sc8562/ }));
    await expectGpioEditorPermission(workspace, true);

    rerender(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={listConfigSets}
        listWorkflowAssignees={listWorkflowAssignees}
        submitBindingChanges={submitBindingChanges}
      />
    );
    workspace = await waitForDtsWorkspace("data-config-set-id", "dcs-default-aurora");
    fireEvent.click(within(workspace).getByRole("treeitem", { name: /未分类 · sc8562/ }));
    await expectGpioEditorPermission(workspace, false);

    await act(async () => {
      resolveReplacement({
        draftId: "draft-reused",
        parameterId: "binding-sc8562-gpio-int",
        candidateRevisionId: "candidate-replacement",
        rawText: "<&gpio13 31 0>",
        action: "set",
        parameterSpecId: "spec-sc8562-gpio-int",
        projectParameterBindingId: "binding-sc8562-gpio-int",
        writeTarget: { role: "overlay", propertyKey: "gpio_int", targetRef: "sc8562" },
        overlayFileId: "file-overlay",
        overlayFileName: "overlay.dts"
      });
      await replacementRequest;
    });
    await waitForDtsWorkspace("data-revision-id", "rev-real-1");
    expect(screen.queryByRole("region", { name: "参数修改提交" })).not.toBeInTheDocument();
    expect(screen.queryByText("candidate-replacement")).not.toBeInTheDocument();
    expect(submitBindingChanges).not.toHaveBeenCalled();
  });

  it("releases the project mutation lock when replacement draft creation rejects", async () => {
    let rejectReplacement!: (error: Error) => void;
    const replacementRequest = new Promise<Awaited<ReturnType<ParameterTopologyRepository["createBindingDraft"]>>>((_resolve, reject) => {
      rejectReplacement = reject;
    });
    const createBindingDraft = vi.fn()
      .mockResolvedValueOnce({
        draftId: "draft-existing",
        parameterId: "binding-sc8562-gpio-int",
        candidateRevisionId: "candidate-existing",
        rawText: "<&gpio13 30 0>",
        action: "set" as const,
        parameterSpecId: "spec-sc8562-gpio-int",
        projectParameterBindingId: "binding-sc8562-gpio-int",
        writeTarget: { role: "overlay", propertyKey: "gpio_int", targetRef: "sc8562" },
        overlayFileId: "file-overlay",
        overlayFileName: "overlay.dts"
      })
      .mockImplementationOnce(() => replacementRequest);
    const repository = createRepository({ createBindingDraft });
    const submitBindingChanges = vi.fn().mockResolvedValue(undefined);
    const { act, fireEvent } = await import("@testing-library/react");
    render(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={async () => [{ id: "dcs-default-aurora", name: "default" }]}
        listWorkflowAssignees={vi.fn().mockResolvedValue({
          hardwareCommitters: [{ id: "u-hw", name: "Hardware Reviewer" }],
          softwareCommitters: [{ id: "u-sw", name: "Software Reviewer" }],
          softwareUsers: [{ id: "u-user", name: "Software Merger" }]
        })}
        submitBindingChanges={submitBindingChanges}
      />
    );

    await screen.findByRole("treeitem", { name: /未分类 · sc8562/ });
    let workspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    fireEvent.click(within(workspace).getByRole("treeitem", { name: /未分类 · sc8562/ }));
    await createGpioDraftFromWorkbench(workspace, fireEvent, { reason: "Create existing draft" });
    await screen.findByRole("region", { name: "参数修改提交" });
    await waitFor(() => {
      expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toHaveAttribute(
        "data-revision-id",
        "candidate-existing"
      );
    });

    workspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    fireEvent.click(within(workspace).getByRole("treeitem", { name: /未分类 · sc8562/ }));
    await createGpioDraftFromWorkbench(workspace, fireEvent, {
      reason: "Replacement must reject",
      rawValue: "<&gpio13 31 0>"
    });
    await waitFor(() => expect(createBindingDraft).toHaveBeenCalledTimes(2));
    let tray = screen.getByRole("region", { name: "参数修改提交", hidden: true });
    expect(within(tray).getByRole("button", { name: /^提交审核/, hidden: true })).toBeDisabled();

    await act(async () => {
      rejectReplacement(new Error("replacement rejected"));
      await replacementRequest.catch(() => undefined);
    });
    tray = screen.getByRole("region", { name: "参数修改提交", hidden: true });
    const submit = within(tray).getByText(/^提交审核/).closest("button") as HTMLButtonElement;
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    await waitFor(() => expect(submitBindingChanges).toHaveBeenCalledTimes(1));
  });

  it("does not render a toolbar revision-validate action", async () => {
    const repository = createRepository();
    render(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={async () => [{ id: "dcs-default-aurora", name: "default" }]}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toBeInTheDocument();
    });
    const workspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    expect(within(workspace).queryByRole("button", { name: "校验" })).not.toBeInTheDocument();
    expect(within(workspace).queryByRole("button", { name: "发布" })).not.toBeInTheDocument();
    expect(repository.validateRevision).not.toHaveBeenCalled();
  });

  it("deletes the server draft on tray removal and refreshes the draft list", async () => {
    const serverDraft = {
      id: "draft-server-1",
      projectId: "aurora",
      parameterId: "binding-sc8562-gpio-int",
      projectParameterBindingId: "binding-sc8562-gpio-int",
      candidateConfigRevisionId: "rev-real-1",
      targetValue: "<&gpio13 30 0>",
      action: "set" as const,
      reason: "Server draft to delete",
      updatedAt: "2026-08-01T02:00:00.000Z"
    };
    const listDrafts = vi.fn()
      .mockResolvedValueOnce([serverDraft])
      .mockResolvedValue([]);
    const deleteDraft = vi.fn().mockResolvedValue(undefined);
    const repository = createRepository();

    render(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={async () => [{ id: "dcs-default-aurora", name: "default" }]}
        listDrafts={listDrafts}
        deleteDraft={deleteDraft}
        listWorkflowAssignees={vi.fn().mockResolvedValue({
          hardwareCommitters: [{ id: "u-hw", name: "Hardware Reviewer" }],
          softwareCommitters: [{ id: "u-sw", name: "Software Reviewer" }],
          softwareUsers: [{ id: "u-user", name: "Software Merger" }]
        })}
      />
    );

    const tray = await screen.findByRole("region", { name: "参数修改提交" });
    expect(within(tray).getByText("Server draft to delete")).toBeVisible();

    fireEvent.click(within(tray).getByRole("button", { name: "移出本轮修改" }));

    await waitFor(() => expect(deleteDraft).toHaveBeenCalledWith("draft-server-1"));
    await waitFor(() => {
      expect(screen.queryByRole("region", { name: "参数修改提交" })).not.toBeInTheDocument();
    });
    // Draft list is re-read from the server so a reload cannot revive the deleted draft.
    await waitFor(() => expect(listDrafts.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it("keeps the draft and shows an inline error when server draft delete fails", async () => {
    const serverDraft = {
      id: "draft-server-1",
      projectId: "aurora",
      parameterId: "binding-sc8562-gpio-int",
      projectParameterBindingId: "binding-sc8562-gpio-int",
      candidateConfigRevisionId: "rev-real-1",
      targetValue: "<&gpio13 30 0>",
      action: "set" as const,
      reason: "Draft delete must fail visibly",
      updatedAt: "2026-08-01T02:00:00.000Z"
    };
    const listDrafts = vi.fn().mockResolvedValue([serverDraft]);
    const deleteDraft = vi.fn().mockRejectedValue(new Error("server offline"));
    const repository = createRepository();

    render(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={async () => [{ id: "dcs-default-aurora", name: "default" }]}
        listDrafts={listDrafts}
        deleteDraft={deleteDraft}
        listWorkflowAssignees={vi.fn().mockResolvedValue({
          hardwareCommitters: [{ id: "u-hw", name: "Hardware Reviewer" }],
          softwareCommitters: [{ id: "u-sw", name: "Software Reviewer" }],
          softwareUsers: [{ id: "u-user", name: "Software Merger" }]
        })}
      />
    );

    const tray = await screen.findByRole("region", { name: "参数修改提交" });
    fireEvent.click(within(tray).getByRole("button", { name: "移出本轮修改" }));

    await waitFor(() => expect(deleteDraft).toHaveBeenCalledWith("draft-server-1"));
    expect(await within(tray).findByText(/移除草稿失败/)).toBeVisible();
    expect(within(tray).getByText("Draft delete must fail visibly")).toBeVisible();
  });

  it("clears the tray after a successful submit so consumed draft ids cannot be resubmitted", async () => {
    const listDrafts = vi.fn().mockResolvedValue([]);
    const submitBindingChanges = vi.fn().mockResolvedValue(undefined);
    const repository = createRepository();
    const { fireEvent } = await import("@testing-library/react");

    render(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={async () => [{ id: "dcs-default-aurora", name: "default" }]}
        listDrafts={listDrafts}
        deleteDraft={vi.fn()}
        listWorkflowAssignees={vi.fn().mockResolvedValue({
          hardwareCommitters: [{ id: "u-hw", name: "Hardware Reviewer" }],
          softwareCommitters: [{ id: "u-sw", name: "Software Reviewer" }],
          softwareUsers: [{ id: "u-user", name: "Software Merger" }]
        })}
        submitBindingChanges={submitBindingChanges}
      />
    );

    await screen.findByRole("treeitem", { name: /未分类 · sc8562/ });
    const workspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    fireEvent.click(within(workspace).getByRole("treeitem", { name: /未分类 · sc8562/ }));
    await createGpioDraftFromWorkbench(workspace, fireEvent, {
      reason: "Submit then clear",
      rawValue: "<&gpio13 30 0>"
    });

    const tray = await screen.findByRole("region", { name: "参数修改提交" });
    const submit = within(tray).getByRole("button", { name: /^提交审核/ });
    await waitFor(() => expect(submit).toBeEnabled());
    expect(submit).toHaveTextContent("提交审核（1 项）");
    fireEvent.click(submit);

    await waitFor(() => expect(submitBindingChanges).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      expect(screen.queryByRole("region", { name: "参数修改提交" })).not.toBeInTheDocument();
    });
    // The workspace returns to the current revision once the round is consumed.
    await waitFor(() => {
      expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toHaveAttribute(
        "data-revision-id",
        "rev-real-1"
      );
    });
  });

  it("opens and downloads only the product overlay pinned by the displayed configuration revision", async () => {
    const repository = createRepository();
    const overlayBytes = new TextEncoder().encode('\uFEFF/dts-v1/;\r\n/plugin/;\r\n&board { board_id = <24501>; };');
    const listConfigSets = vi.fn().mockResolvedValue([{ id: "dcs-default-aurora", name: "default" }]);
    const parameterFileRepository = createTestParameterFileRepository({
      listFiles: vi.fn(),
      downloadVersion: vi.fn().mockResolvedValue({
        contentType: "text/plain",
        fileName: "internal-storage-name.dts",
        bytes: overlayBytes
      })
    });
    const { fireEvent } = await import("@testing-library/react");

    render(
      <ApiProjectTopologyWorkspace
        projectId="aurora"
        canEdit
        topologyRepository={repository}
        listConfigSets={listConfigSets}
        parameterFileRepository={parameterFileRepository}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toBeInTheDocument();
    });

    fireEvent.mouseDown(screen.getByRole("tab", { name: "DTS 源码" }));

    await waitFor(() =>
      expect(parameterFileRepository.downloadVersion).toHaveBeenCalledExactlyOnceWith("aurora", "product", "frozen-overlay")
    );
    expect(screen.getByRole("tree", { name: "业务模块树" })).toBeInTheDocument();
    expect(screen.queryByRole("tree", { name: "生效 DTS 拓扑" })).not.toBeInTheDocument();
    const panel = within(screen.getByRole("tabpanel", { name: "DTS 源码" }));
    expect(panel.getByText("overlay.dts")).toBeVisible();
    expect(panel.getByLabelText("DTS 源码")).toHaveTextContent("board_id = <24501>");
    let downloadName: string | undefined;
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      downloadName = this.download;
    });
    try {
      fireEvent.click(screen.getByRole("button", { name: "下载 DTS" }));
      expect(downloadName).toBe("overlay.dts");
      const [blob] = vi.mocked(URL.createObjectURL).mock.lastCall ?? [];
      if (!(blob instanceof Blob)) throw new Error("Expected a downloadable overlay file");
      const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(blob);
      });
      expect(Array.from(new Uint8Array(bytes))).toEqual(Array.from(overlayBytes));
    } finally {
      click.mockRestore();
    }
    expect(parameterFileRepository.listFiles).not.toHaveBeenCalled();
  });

  it.each([true, false])("locates the pinned DTS overlay version even when the file head has changed (present: %s)", async (present) => {
    const primary = { id: "board", projectId: "aurora", fileName: "aurora-board.dts", format: "dts" as const,
      enabled: true, currentVersionId: "board-version", currentVersionNumber: 2, updatedAt: "2026-10-16T00:00:00Z" };
    const overlay = { ...primary, id: "overlay", fileName: "power.dtso", currentVersionId: "overlay-version" };
    const parameterFileRepository = createTestParameterFileRepository({
      listFiles: vi.fn().mockResolvedValue(present ? [primary, overlay] : [primary]),
      downloadVersion: present
        ? vi.fn().mockResolvedValue({ fileName: "power.dtso", contentType: "text/plain", bytes: new TextEncoder().encode("/ { gpio_int = <31>; };\n") })
        : vi.fn().mockRejectedValue(new Error("冻结的文件版本不可用"))
    });
    render(<ApiProjectTopologyWorkspace projectId="aurora" canEdit topologyRepository={createRepository()}
      listConfigSets={async () => [{ id: "dcs-default-aurora", name: "default" }]}
      parameterFileRepository={parameterFileRepository} />);
    fireEvent.click(await screen.findByRole("treeitem", { name: /未分类 · sc8562/ }));
    fireEvent.click(await screen.findByRole("button", { name: /参数详情 gpio_int（未分类 · sc8562/ }));
    const detail = screen.getByRole("dialog", { name: /参数详情/ });
    fireEvent.mouseDown(within(detail).getByRole("tab", { name: "配置来源" }));
    fireEvent.click(within(detail).getByRole("button", { name: "在源码中定位" }));
    await waitFor(() => expect(parameterFileRepository.downloadVersion).toHaveBeenCalledWith("aurora", "overlay", "fv-overlay"));
    if (!present) expect(await screen.findByText("无法加载 DTS 源码。")).toBeVisible();
    expect(parameterFileRepository.listFiles).not.toHaveBeenCalled();
    expect(parameterFileRepository.downloadVersion).not.toHaveBeenCalledWith("aurora", "overlay", "overlay-version");
    expect(parameterFileRepository.downloadVersion).not.toHaveBeenCalledWith("aurora", "board", "board-version");
    fireEvent.mouseDown(screen.getByRole("tab", { name: "参数列表" }));
    fireEvent.mouseDown(screen.getByRole("tab", { name: "DTS 源码" }));
    await waitFor(() => expect(parameterFileRepository.downloadVersion).toHaveBeenLastCalledWith("aurora", "product", "frozen-overlay"));
  });

  it("opens JSON-only projects on JSON and preserves a later manual DTS selection across equivalent reads", async () => {
    const binding = protectedJsonBinding();
    const props: WorkspaceProps = { projectId: "aurora",
      topologyRepository: createRepository({ listBindings: vi.fn().mockResolvedValue([binding]) }),
      listConfigSets: async () => [{ id: "dcs-default-aurora", name: "default" }],
      canonicalRepository: protectedRepository(vi.fn().mockResolvedValue({ items: [binding] })) };
    const rendered = render(<ApiProjectTopologyWorkspace {...props} />);
    expect(await screen.findByRole("table", { name: "JSON 参数列表" })).toHaveTextContent(binding.propertyKey);
    expect(screen.queryByRole("tab", { name: /JSON 参数/ })).not.toBeInTheDocument();
    const returnButton = screen.getByRole("button", { name: /DTS 设备树参数/ });
    expect(returnButton).toHaveAttribute("data-variant", "outline");
    fireEvent.click(returnButton);
    expect(screen.getByRole("tab", { name: /DTS 设备树参数/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: /DTS 设备树参数/ })).toHaveAttribute("aria-controls", "format-panel-dts");
    expect(screen.getByRole("tabpanel", { name: /DTS 设备树参数/ })).toHaveAttribute("aria-labelledby", "format-tab-dts");
    const readAgain = vi.fn().mockResolvedValue({ items: [{ ...binding }] });
    rendered.rerender(<ApiProjectTopologyWorkspace {...props} canonicalRepository={protectedRepository(readAgain)} />);
    await waitFor(() => expect(readAgain).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(screen.getByRole("tab", { name: /DTS 设备树参数/ })).toHaveAttribute("aria-selected", "true");
  });

  it("keeps DTS as the default without a JSON button and supports explicit JSON links", async () => {
    const jsonBinding: ProjectParameterBinding = {
      id: "binding-json-camera",
      parameterSpecId: "spec-cam-cfg",
      parameterSpecVersionId: "specver-cam-cfg-1",
      propertyKey: "camera_tuning",
      driverModule: "camera",
      logicalNodeId: "logical-cam",
      instanceName: "camera@0",
      locator: "system/camera/tuning.json",
      effectiveValue: {
        kind: "json",
        value: { exposure: 100, iso: 400 }
      },
      rawValue: '{"exposure": 100, "iso": 400}',
      schemaState: "valid",
      policyState: "pass",
      moduleId: driverFallbackModuleId("camera")
    };
    const bindings = [...TOPOLOGY_TEACHING_BINDINGS, jsonBinding];
    const repository = createRepository({
      listBindings: vi.fn().mockResolvedValue(bindings)
    });
    const listConfigSets = vi.fn().mockResolvedValue([{ id: "dcs-default-aurora", name: "default" }]);

    const props = { projectId: "aurora", canEdit: true, topologyRepository: repository, listConfigSets };
    const rendered = render(<ApiProjectTopologyWorkspace {...props} />);

    const dtsTab = await screen.findByRole("tab", { name: /DTS 设备树参数/ });
    expect(dtsTab).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("tab", { name: /JSON 参数/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^JSON 参数/ })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "JSON 参数" })).not.toBeInTheDocument();

    rendered.rerender(<ApiProjectTopologyWorkspace {...props} requestedFormat="json" />);

    expect(await screen.findByRole("region", { name: "JSON 参数" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /JSON 参数/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "DTS 参数工作台" })).not.toBeInTheDocument();
    expect(screen.getAllByText("camera_tuning").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: /DTS 设备树参数/ }));
    expect(screen.getByRole("tab", { name: /DTS 设备树参数/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: /DTS 设备树参数/ })).toHaveFocus();
    expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toBeInTheDocument();
  });
});
