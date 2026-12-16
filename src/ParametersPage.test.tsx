import * as parameterSearch from "@/lib/search";
import { selectControlOption } from "@/test/selectControlOption";
import userEvent from "@testing-library/user-event";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ParametersPage } from "./ParametersPage";
import { WiseEffApiError } from "./infrastructure/http/apiClient";
import { declarationsFor, parseCssRules, readStylesheet } from "./test/cssAssertions";
import { TopBarActionsContext } from "./components/layout";
import { initialState } from "@/infrastructure/mock/prototypeState";
import type { ParameterPageActions } from "./app/routes";
import type { ParameterTopologyRepository } from "./application/ports/ParameterTopologyRepository";
import type {
  EffectiveTopologyNode,
  ProjectParameterBinding,
  SourceTopologyNode
} from "./domain/parameter-topology/types";
import { selectModuleTreeFilter } from "./test/moduleTreeTestHelpers";
import { createTestAppPorts } from "./test/harness";
import { reportUnsavedParameterWork, resetUnsavedParameterWork } from "./application/parameters/unsavedParameterWork";
import { requestSettingsLeave } from "./application/settingsFormNavigation";

beforeEach(() => {
  cleanup();
});

describe("ParametersPage read-only access", () => {
  it("renders guest parameter workspace without edit controls when editing is not allowed", () => {
    const dispatch = vi.fn();
    const onNavigate = vi.fn();
    const guestState = { ...initialState, activeRoleId: "guest" };
    const { container } = render(
      <TopBarActionsHarness>
        <ParametersPage
          state={guestState}
          dispatch={dispatch}
          onNavigate={onNavigate}
          search=""
          canEdit={false}
        />
      </TopBarActionsHarness>
    );

    expect(screen.queryByText("只读访问")).not.toBeInTheDocument();
    expect(screen.queryByText("需要 User 角色才能编辑、暂存或提交参数变更。")).not.toBeInTheDocument();
    expect(container.querySelector(".edit-row-button")).not.toBeInTheDocument();
    expect(container.querySelector(".parameters-bottom-actions")).not.toBeInTheDocument();
  });

  it("does not expose the Agent insight one-click draft action to Guest", () => {
    const dispatch = vi.fn();
    const onNavigate = vi.fn();
    const guestState = { ...initialState, activeRoleId: "guest" };
    render(
      <TopBarActionsHarness>
        <ParametersPage
          state={guestState}
          dispatch={dispatch}
          onNavigate={onNavigate}
          search=""
          canEdit={false}
        />
      </TopBarActionsHarness>
    );

    expect(screen.queryByRole("button", { name: /草稿/ })).not.toBeInTheDocument();
    expect(screen.queryByText("需要 User 角色才能编辑、暂存或提交参数变更。")).not.toBeInTheDocument();
  });

  it("hides workflow-only topbar actions for Guest", () => {
    const dispatch = vi.fn();
    const onNavigate = vi.fn();
    const guestState = { ...initialState, activeRoleId: "guest" };
    const { container } = render(
      <TopBarActionsHarness>
        <ParametersPage
          state={guestState}
          dispatch={dispatch}
          onNavigate={onNavigate}
          search=""
          canEdit={false}
        />
      </TopBarActionsHarness>
    );

    const topbar = container.querySelector(".topbar");
    expect(topbar).not.toBeNull();
    expect(within(topbar as HTMLElement).getByRole("button", { name: "导出 Excel" })).toBeInTheDocument();
    expect(within(topbar as HTMLElement).queryByRole("button", { name: "我的提交" })).not.toBeInTheDocument();
    expect(within(topbar as HTMLElement).queryByRole("button", { name: "AI 巡检" })).not.toBeInTheDocument();
  });

  it("does not retain a log-linked draft created while read-only after editing becomes available", async () => {
    const dispatch = vi.fn();
    const onNavigate = vi.fn();
    const guestState = { ...initialState, activeRoleId: "guest" };
    const { container, rerender } = render(
      <TopBarActionsHarness>
        <ParametersPage
          state={guestState}
          dispatch={dispatch}
          onNavigate={onNavigate}
          search={`?logId=${initialState.logs[0].id}`}
          canEdit={false}
        />
      </TopBarActionsHarness>
    );

    expect(screen.queryByText("只读访问")).not.toBeInTheDocument();
    expect(container.querySelector(".workbench-sheet")).not.toBeInTheDocument();

    rerender(
      <TopBarActionsHarness>
        <ParametersPage
          state={initialState}
          dispatch={dispatch}
          onNavigate={onNavigate}
          search=""
          canEdit
        />
      </TopBarActionsHarness>
    );

    await waitFor(() => {
      expect(container.querySelector(".workbench-sheet")).not.toBeInTheDocument();
    });
  });

  it("clears existing draft state when editing is revoked while mounted", async () => {
    const dispatch = vi.fn();
    const onNavigate = vi.fn();
    const { container, rerender } = render(
      <TopBarActionsHarness>
        <ParametersPage
          state={initialState}
          dispatch={dispatch}
          onNavigate={onNavigate}
          search=""
          canEdit
        />
      </TopBarActionsHarness>
    );
    const editButton = container.querySelector<HTMLButtonElement>(".edit-row-button");
    expect(editButton).not.toBeNull();
    fireEvent.click(editButton!);
    expect(document.body.querySelector(".parameter-draft-dialog")).toBeInTheDocument();

    rerender(
      <TopBarActionsHarness>
        <ParametersPage
          state={{ ...initialState, activeRoleId: "guest" }}
          dispatch={dispatch}
          onNavigate={onNavigate}
          search=""
          canEdit={false}
        />
      </TopBarActionsHarness>
    );

    expect(screen.queryByText("只读访问")).not.toBeInTheDocument();
    expect(container.querySelector(".workbench-sheet")).not.toBeInTheDocument();
    expect(container.querySelector(".edit-row-button")).not.toBeInTheDocument();

    rerender(
      <TopBarActionsHarness>
        <ParametersPage
          state={initialState}
          dispatch={dispatch}
          onNavigate={onNavigate}
          search=""
          canEdit
        />
      </TopBarActionsHarness>
    );

    await waitFor(() => {
      expect(container.querySelector(".workbench-sheet")).not.toBeInTheDocument();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });
});

describe("ParametersPage API-mode project catalog", () => {
  it("does not fall back to mockData projects when configDraft.projects is empty", () => {
    const emptyCatalogState = {
      ...initialState,
      configDraft: {
        ...initialState.configDraft,
        projects: []
      }
    };

    render(
      <TopBarActionsHarness>
        <ParametersPage
          state={emptyCatalogState}
          dispatch={vi.fn()}
          onNavigate={vi.fn()}
          search=""
          canEdit={false}
        />
      </TopBarActionsHarness>
    );

    expect(screen.queryByText("Nebula 高频调试项目")).not.toBeInTheDocument();
    expect(screen.queryByText("Atlas 海外交付项目")).not.toBeInTheDocument();
  });
});

function TopBarActionsHarness({ children }: { children: ReactNode }) {
  const [actions, setActions] = useState<ReactNode | null>(null);
  const setStableActions = useCallback((nextActions: ReactNode | null | ((current: ReactNode | null) => ReactNode | null)) => {
    setActions(nextActions);
  }, []);
  const [leadingActions, setLeadingActions] = useState<ReactNode | null>(null);
  const contextValue = useMemo(() => ({ setActions: setStableActions, setLeadingActions }), [setStableActions]);

  return (
    <TopBarActionsContext.Provider value={contextValue}>
      <header className="topbar">
        <div className="topbar-page-actions" role="toolbar" aria-label="项目参数用户工作台页面操作">
          {leadingActions}
          {actions}
        </div>
      </header>
      {children}
    </TopBarActionsContext.Provider>
  );
}

function createParameterActions(overrides: Partial<ParameterPageActions> = {}): ParameterPageActions {
  return {
    submitChanges: vi.fn().mockResolvedValue(undefined),
    stashChanges: vi.fn().mockResolvedValue(undefined),
    discardDrafts: vi.fn().mockResolvedValue(undefined),
    withdrawSubmissionRound: vi.fn().mockResolvedValue(undefined),
    reviewChange: vi.fn().mockResolvedValue(undefined),
    createImportPreview: vi.fn().mockResolvedValue({
      id: "preview-1",
      projectId: initialState.activeProjectId,
      sourceName: "test.json",
      status: "previewed",
      createdAt: "2026-05-25T08:00:00.000Z",
      summary: { added: 0, updated: 0, unchanged: 0, conflict: 0, highRisk: 0 },
      items: []
    }),
    applyImportBatch: vi.fn().mockResolvedValue(undefined),
    parseDtsImport: vi.fn().mockResolvedValue({ format: "dts-full", rows: [] }),
    refresh: vi.fn().mockResolvedValue(undefined),
    ...overrides
  };
}

const API_SENTINEL_CONFIG_SET_ID = "config-api-boundary-sentinel-7ad0";
const API_SENTINEL_REVISION_ID = "revision-api-boundary-sentinel-7ad0";
const API_SENTINEL_PROPERTY = "sentinel_gpio_interrupt";
const API_SENTINEL_RAW_VALUE = "<&sentinel_gpio 31 7>";

const API_SENTINEL_SOURCE_NODES: SourceTopologyNode[] = [
  {
    id: "source-node-api-boundary-sentinel-7ad0",
    fileVersionId: "file-version-api-boundary-sentinel-7ad0",
    fileName: "api-boundary-sentinel.dtso",
    parentOccurrenceId: null,
    name: "sentinel-device",
    unitAddress: "7A",
    labels: ["sentinel_device"],
    isOverlayRoot: false,
    nodePath: "/sentinel-bus/sentinel-device@7A",
    startLine: 10,
    startColumn: 1,
    endLine: 14,
    endColumn: 1,
    contentHash: "source-hash-api-boundary-sentinel-7ad0",
    sourceOrder: 1,
    properties: [
      {
        id: "source-property-api-boundary-sentinel-7ad0",
        propertyName: API_SENTINEL_PROPERTY,
        startLine: 12,
        startColumn: 3,
        endLine: 12,
        endColumn: 43,
        contentHash: "property-hash-api-boundary-sentinel-7ad0",
        sourceOrder: 1
      }
    ]
  }
];

const API_SENTINEL_EFFECTIVE_NODES: EffectiveTopologyNode[] = [
  {
    id: "effective-node-api-boundary-sentinel-7ad0",
    logicalNodeId: "logical-node-api-boundary-sentinel-7ad0",
    locator: "/sentinel-bus/sentinel-device@7A",
    name: "sentinel-device",
    unitAddress: "7A",
    compatible: "wiseeff,sentinel-device",
    parentLogicalNodeId: null,
    effects: [
      {
        id: "effect-api-boundary-sentinel-7ad0",
        propertyName: API_SENTINEL_PROPERTY,
        effectKind: "set",
        nodeOccurrenceId: "source-node-api-boundary-sentinel-7ad0",
        propertyOccurrenceId: "source-property-api-boundary-sentinel-7ad0",
        sourceOrder: 1,
        rawText: API_SENTINEL_RAW_VALUE,
        source: {
          fileId: "file-api-boundary-sentinel-7ad0",
          fileVersionId: API_SENTINEL_SOURCE_NODES[0].fileVersionId,
          sourceName: "api-boundary-sentinel.dtso",
          nodePath: API_SENTINEL_SOURCE_NODES[0].nodePath,
          startLine: API_SENTINEL_SOURCE_NODES[0].properties[0].startLine
        }
      }
    ]
  }
];

const API_SENTINEL_BINDING: ProjectParameterBinding = {
  id: "binding-api-boundary-sentinel-7ad0",
  parameterSpecId: "spec-api-boundary-sentinel-7ad0",
  parameterSpecVersionId: "spec-version-api-boundary-sentinel-7ad0",
  propertyKey: API_SENTINEL_PROPERTY,
  driverModule: "sentinel-device",
  logicalNodeId: "logical-node-api-boundary-sentinel-7ad0",
  instanceName: "sentinel-device@7A",
  locator: "/sentinel-bus/sentinel-device@7A",
  effectiveValue: {
    kind: "cells",
    bits: 32,
    groups: [
      [
        { kind: "phandle", label: "sentinel_gpio" },
        { kind: "integer", raw: "31", value: "31" },
        { kind: "integer", raw: "7", value: "7" }
      ]
    ]
  },
  rawValue: API_SENTINEL_RAW_VALUE,
  schemaState: "valid",
  policyState: "pass",
  moduleId: "mod-sentinel-device"
};

function createApiBoundaryRepository(
  overrides: Partial<ParameterTopologyRepository> = {}
): ParameterTopologyRepository {
  return {
    createNodeEnablementDraft: vi.fn<ParameterTopologyRepository["createNodeEnablementDraft"]>()
      .mockRejectedValue(new Error("Unexpected node draft in the binding boundary fixture")),
    listNodeEnablementDrafts: vi.fn().mockResolvedValue([]),
    listBindings: vi
      .fn<ParameterTopologyRepository["listBindings"]>()
      .mockResolvedValue([API_SENTINEL_BINDING]),
    getTopology: vi.fn<ParameterTopologyRepository["getTopology"]>(async (
      projectId,
      configSetId,
      revisionId,
      view,
      options
    ) => {
      const resolvedRevisionId = revisionId === "current" ? API_SENTINEL_REVISION_ID : revisionId;
      if (view === "source") {
        return {
          view,
          projectId,
          configSetId,
          revisionId: resolvedRevisionId,
          status: "resolved",
          incompleteBase: false,
          diagnostics: [],
          nodes: API_SENTINEL_SOURCE_NODES
        };
      }
      const nodes = options?.logicalNodeId
        ? API_SENTINEL_EFFECTIVE_NODES.filter(node => node.logicalNodeId === options.logicalNodeId)
        : API_SENTINEL_EFFECTIVE_NODES;
      if (options?.logicalNodeId && !nodes.length) {
        throw new WiseEffApiError("NOT_FOUND", "Managed node not found", {}, "sentinel-topology", 404);
      }
      return {
        view,
        scope: options?.scope,
        projectId,
        configSetId,
        revisionId: resolvedRevisionId,
        status: "resolved",
        incompleteBase: false,
        diagnostics: [],
        nodes
      };
    }),
    listMappingTasks: vi
      .fn<ParameterTopologyRepository["listMappingTasks"]>()
      .mockResolvedValue([]),
    listConfigRevisions: vi
      .fn<ParameterTopologyRepository["listConfigRevisions"]>()
      .mockResolvedValue([]),
    validateRevision: vi
      .fn<ParameterTopologyRepository["validateRevision"]>()
      .mockResolvedValue({
        id: "validation-api-boundary-sentinel-7ad0",
        status: "passed",
        stage: "toolchain"
      }),
    createBindingDraft: vi
      .fn<ParameterTopologyRepository["createBindingDraft"]>()
      .mockResolvedValue({
        draftId: "draft-api-boundary-sentinel-7ad0",
        parameterId: API_SENTINEL_BINDING.id,
        candidateRevisionId: "candidate-api-boundary-sentinel-7ad0",
        rawText: API_SENTINEL_RAW_VALUE,
        action: "set",
        parameterSpecId: API_SENTINEL_BINDING.parameterSpecId,
        projectParameterBindingId: API_SENTINEL_BINDING.id,
        writeTarget: {
          role: "overlay",
          propertyKey: API_SENTINEL_PROPERTY,
          targetRef: "sentinel_device"
        },
        overlayFileId: "overlay-file-api-boundary-sentinel-7ad0",
        overlayFileName: "api-boundary-sentinel.dtso"
      }),
    ...overrides
  };
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

function createParametersPageState(overrides: Partial<typeof initialState> = {}) {
  return {
    ...initialState,
    changeRequests: [],
    ...overrides
  };
}

function renderPage(
  dispatch = vi.fn(),
  onNavigate = vi.fn(),
  parameterActions?: ParameterPageActions,
  state = createParametersPageState()
) {
  const result = render(
    <TopBarActionsHarness>
      <ParametersPage
        state={state}
        dispatch={dispatch}
        onNavigate={onNavigate}
        search=""
        parameterActions={parameterActions}
      />
    </TopBarActionsHarness>
  );

  return { ...result, dispatch, onNavigate };
}

function fillVisibleDraftReasons(baseReason = "参数调整原因") {
  screen.getAllByLabelText(/修改原因/).forEach((input, index) => {
    fireEvent.change(input, {
      target: { value: `${baseReason} ${index + 1}` }
    });
  });
}

describe("ParametersPage Q3 mock detail withdrawal", () => {
  it("withdraws legacy detail while retained mock values can still be edited and stashed", async () => {
    const detailReads: string[] = [];
    const stashed: Array<{ parameterId: string; targetValue: string; reason: string }> = [];
    const parameterActions = {
      ...createParameterActions(),
      getParameter: async (parameterId: string) => {
        detailReads.push(parameterId);
        throw new Error("Legacy parameter detail is unavailable in mock mode.");
      },
      stashChanges: async (items: Parameters<ParameterPageActions["stashChanges"]>[0]) => { stashed.push(...items); }
    };
    const { container } = renderPage(vi.fn(), vi.fn(), parameterActions);

    expect(screen.getByText("fast_charge_current_limit_ma")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "编辑 fast_charge_current_limit_ma" }));
    const draft = screen.getByRole("dialog", { name: "修改草稿" });
    fireEvent.change(within(draft).getByLabelText(/目标值/), { target: { value: "3100" } });
    fireEvent.change(within(draft).getByLabelText(/修改原因/), { target: { value: "Q3 retained value edit" } });
    fireEvent.click(within(draft).getByRole("button", { name: "提交参数" }));
    fireEvent.click(screen.getByRole("button", { name: /暂存/ }));

    await waitFor(() => expect(stashed).toEqual([{
      parameterId: initialState.parameters[0].id,
      targetValue: "3100",
      reason: "Q3 retained value edit"
    }]));
    expect(container.querySelector(".view-row-button")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /查看 fast_charge_current_limit_ma/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "fast_charge_current_limit_ma" })).not.toBeInTheDocument();
    expect(detailReads).toEqual([]);
  });
});

describe("ParametersPage mock detail boundary", () => {
  it("does not resolve a legacy query link through the detail port in mock mode", () => {
    const getParameter = vi.fn().mockRejectedValue(new Error("Mock detail is unavailable"));
    const parameterActions = { ...createParameterActions(), getParameter };
    const { container } = render(
      <TopBarActionsHarness>
        <ParametersPage
          state={createParametersPageState()}
          dispatch={vi.fn()}
          onNavigate={vi.fn()}
          search="?parameter=p-legacy-archived-1"
          parameterActions={parameterActions}
          runtimeMode="mock"
        />
      </TopBarActionsHarness>
    );

    expect(getParameter).not.toHaveBeenCalled();
    expect(container.querySelector(".parameter-archived-link-banner")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /查看 fast_charge_current_limit_ma/ })).not.toBeInTheDocument();
  });

  it("ignores stale log-linked parameters from another project when seeding drafts", () => {
    const { container } = render(
      <TopBarActionsHarness>
        <ParametersPage
          state={initialState}
          dispatch={vi.fn()}
          onNavigate={vi.fn()}
          search="?logId=log-active&parameter=nebula-fast-charge-current"
          effectiveProjectId="aurora"
          canEdit
        />
      </TopBarActionsHarness>
    );

    expect(container.querySelector(".workbench-sheet")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /提交本轮/ })).not.toBeInTheDocument();
  });

  it("does not turn an exact Binding log link into a legacy parameter draft", () => {
    const { container } = render(
      <TopBarActionsHarness>
        <ParametersPage
          state={initialState}
          dispatch={vi.fn()}
          onNavigate={vi.fn()}
          search={`?project=aurora&bindingId=binding-exact&logId=${initialState.logs[0].id}`}
          effectiveProjectId="aurora"
          canEdit
        />
      </TopBarActionsHarness>
    );

    expect(container.querySelector(".workbench-sheet")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /提交本轮/ })).not.toBeInTheDocument();
  });

  it("never overrides read-only permissions when project initialization review is retired", () => {
    render(
      <TopBarActionsHarness>
        <ParametersPage
          state={initialState}
          dispatch={vi.fn()}
          onNavigate={vi.fn()}
          search=""
          canEdit={false}
        />
      </TopBarActionsHarness>
    );

    expect(screen.queryByRole("button", { name: /查看 fast_charge_current_limit_ma/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /编辑 fast_charge_current_limit_ma/ })).not.toBeInTheDocument();
    expect(screen.queryByText("初始化待审阅")).not.toBeInTheDocument();
    expect(screen.queryByText("需要 User 角色才能编辑、暂存或提交参数变更。")).not.toBeInTheDocument();
  });

  it("keeps read-only mock values visible without detail or draft actions", () => {
    const { container } = render(
      <TopBarActionsHarness>
        <ParametersPage
          state={{ ...initialState, activeRoleId: "guest" }}
          dispatch={vi.fn()}
          onNavigate={vi.fn()}
          search=""
          canEdit={false}
        />
      </TopBarActionsHarness>
    );

    expect(screen.getByText("fast_charge_current_limit_ma")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /查看 fast_charge_current_limit_ma/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /编辑 fast_charge_current_limit_ma/ })).not.toBeInTheDocument();
    expect(container.querySelector(".workbench-sheet")).not.toBeInTheDocument();
  });

  it("does not render the standalone topbar comparison action", () => {
    const { container } = renderPage();
    const topbar = container.querySelector(".topbar");

    expect(topbar).not.toBeNull();
    expect(within(topbar as HTMLElement).queryByRole("button", { name: /跨项目对比/ })).not.toBeInTheDocument();
  });
});

describe("ParametersPage (抽出后的模块)", () => {
  it("可以从独立模块引入并渲染工作台根节点", () => {
    renderPage();
    expect(screen.getByRole("region", { name: "项目参数" })).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "Agent 参数洞察" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("参数筛选")).not.toBeInTheDocument();
  });

  it("从独立导出模块引入 Excel 导出 helper", () => {
    const source = readFileSync("src/ParametersPage.tsx", "utf8");

    expect(source).toContain("exportProjectParametersAsExcel");
    expect(source).toContain("./application/parameters/exportProjectParametersExcel");
    expect(source).not.toMatch(/function\s+exportProjectParametersAsExcel/);
  });

  it("不从 App 模块导入共享 UI 以避免循环依赖", () => {
    const source = readFileSync("src/ParametersPage.tsx", "utf8");

    expect(source).not.toContain('from "./App"');
  });
});

describe("ParametersPage draft edge cases", () => {
  it("renders the draft editor as a centered modal instead of the sheet shell", () => {
    renderPage();

    fireEvent.click(screen.getByRole("button", { name: "编辑 fast_charge_current_limit_ma" }));

    const dialog = screen.getByRole("dialog", { name: "修改草稿" });
    expect(dialog).toHaveClass("parameter-draft-dialog");
    expect(dialog.querySelector(".workbench-sheet")).not.toBeInTheDocument();
  });

  it("moves edited rows into the current-round modified table only after submitting the parameter draft", () => {
    renderPage();

    const searchTable = screen.getByRole("region", { name: "检索参数表" });
    expect(within(searchTable).getByText("fast_charge_current_limit_ma")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "本轮已修改参数表" })).not.toBeInTheDocument();

    fireEvent.click(within(searchTable).getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));

    expect(screen.getByRole("dialog", { name: "修改草稿" })).toBeInTheDocument();
    expect(within(searchTable).getByText("fast_charge_current_limit_ma")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "本轮已修改参数表" })).not.toBeInTheDocument();

    fillVisibleDraftReasons("移动到本轮已修改");
    fireEvent.click(screen.getByRole("button", { name: "提交参数" }));

    const modifiedTable = screen.getByRole("region", { name: "本轮已修改参数表" });
    expect(within(modifiedTable).getByText("fast_charge_current_limit_ma")).toBeInTheDocument();
    expect(within(searchTable).queryByText("fast_charge_current_limit_ma")).not.toBeInTheDocument();

    fireEvent.click(within(modifiedTable).getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.click(screen.getByRole("button", { name: "移除本项" }));

    expect(screen.queryByRole("region", { name: "本轮已修改参数表" })).not.toBeInTheDocument();
    expect(within(searchTable).getByText("fast_charge_current_limit_ma")).toBeInTheDocument();
  });

  it("does not render a dedicated breadcrumb page header", () => {
    renderPage();

    expect(screen.queryByRole("navigation", { name: "面包屑" })).not.toBeInTheDocument();
    expect(document.querySelector(".workspace-header")).not.toBeInTheDocument();
    expect(document.querySelector(".page-header")).not.toBeInTheDocument();
  });

  it("uses subtle-style topbar actions without a dedicated AI audit primary action", () => {
    const { container } = renderPage();
    const topbar = container.querySelector(".topbar");

    expect(topbar).not.toBeNull();
    ["导出 Excel", "我的提交"].forEach((label) => {
      const action = within(topbar as HTMLElement).getByRole("button", { name: label });
      expect(action).toHaveClass("we-ant-btn", "we-ant-btn-default");
      expect(action).toHaveAttribute("data-variant", "outline");
      expect(action).toHaveAttribute("type", "button");
    });
    expect(within(topbar as HTMLElement).queryByRole("button", { name: /跨项目对比/ })).not.toBeInTheDocument();

    const primaryActions = Array.from(topbar!.querySelectorAll<HTMLButtonElement>(".button.primary, .we-ant-btn-primary, [data-primary-action='true']"));
    expect(primaryActions).toHaveLength(0);
  });

  it("keeps search separate while moving module and importance filters into table headers", () => {
    renderPage();

    const searchTable = screen.getByRole("region", { name: "检索参数表" });
    const toolbar = searchTable.querySelector(".parameters-table-toolbar");
    expect(toolbar).not.toBeNull();
    expect(within(toolbar as HTMLElement).getByRole("searchbox", { name: "搜索参数名、描述、模块或路径" })).toBeInTheDocument();
    expect(within(toolbar as HTMLElement).getByRole("button", { name: /^模块/ })).toBeInTheDocument();
    expect(within(toolbar as HTMLElement).queryByRole("button", { name: /重要性/ })).not.toBeInTheDocument();

    selectModuleTreeFilter("Charging Policy", ["Power", "Charging"]);

    expect(within(searchTable).getByText("fast_charge_current_limit_ma")).toBeInTheDocument();
    expect(within(searchTable).queryByText("battery_temp_target_c")).not.toBeInTheDocument();

    const riskHeader = within(searchTable).getByRole("columnheader", { name: /重要性/ });
    fireEvent.click(within(riskHeader).getByRole("button", { name: "筛选重要性" }));
    expect(within(riskHeader).getByRole("group", { name: "重要性筛选" })).toBeInTheDocument();
  });

  it("does not show the old hard-coded timeline inside the draft sheet", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));

    const sheet = screen.getByRole("dialog");
    expect(within(sheet).queryByText("管理员合入")).not.toBeInTheDocument();
  });

  it("navigates to my submissions from the draft sheet footer", () => {
    const onNavigate = vi.fn();
    renderPage(vi.fn(), onNavigate);
    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));

    fireEvent.click(screen.getByRole("button", { name: "查看我的提交" }));

    expect(onNavigate).toHaveBeenCalledWith("/parameter-changes?scope=mine&project=aurora");
  });

  it("uses the draft sheet submit-parameter action to keep the item in the modified table", () => {
    const { container } = renderPage();
    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));

    const searchTable = screen.getByRole("region", { name: "检索参数表" });
    const footer = document.body.querySelector<HTMLElement>(".parameter-draft-dialog .parameter-detail-dialog__footer");
    expect(footer).not.toBeNull();
    expect(within(searchTable).getByText("fast_charge_current_limit_ma")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "本轮已修改参数表" })).not.toBeInTheDocument();
    expect(within(footer!).queryByRole("button", { name: /暂存本轮/ })).not.toBeInTheDocument();
    expect(within(footer!).queryByRole("button", { name: /提交本轮/ })).not.toBeInTheDocument();
    expect(document.body.querySelector(".parameter-draft-dialog")).toBeInTheDocument();
    expect(document.body.querySelector(".parameter-draft-dialog__body")).toBeInTheDocument();
    expect(document.body.querySelector(".parameter-draft-dialog__body")).toHaveClass("parameter-draft-dialog__body");

    const submitParameter = within(footer!).getByRole("button", { name: "提交参数" });
    fillVisibleDraftReasons("保留在本轮已修改");
    expect(submitParameter).toBeEnabled();
    fireEvent.click(submitParameter);

    expect(container.querySelector(".workbench-sheet")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: /参数提交预览/ })).not.toBeInTheDocument();
    const modifiedSection = screen.getByRole("region", { name: "本轮已修改参数区" });
    const modifiedTable = within(modifiedSection).getByRole("region", { name: "本轮已修改参数表" });
    expect(within(modifiedTable).getByText("fast_charge_current_limit_ma")).toBeInTheDocument();
    expect(within(searchTable).queryByText("fast_charge_current_limit_ma")).not.toBeInTheDocument();
    const modifiedActions = modifiedSection.querySelector<HTMLElement>(".parameters-bottom-actions");
    expect(modifiedActions).toBeInTheDocument();
    expect(within(modifiedActions as HTMLElement).getByRole("button", { name: "提交本轮 (1 项)" })).toBeEnabled();
  });

  it("does not render an editable draft card for a focused unselected row", () => {
    const { container } = renderPage();
    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.click(screen.getAllByText("charge_voltage_limit_mv")[0]);

    expect(document.body.querySelector(".parameter-draft-dialog")).toBeInTheDocument();
    expect(document.body.querySelector(".focused-draft-editor")).not.toBeInTheDocument();
  });

  it("keeps preview closed when any selected draft has a blank target value", () => {
    const { container } = renderPage();
    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.click(screen.getByRole("button", { name: /编辑 charge_voltage_limit_mv/ }));

    const targetInput = document.body.querySelector<HTMLTextAreaElement>(".draft-card textarea[aria-label*='目标值']");
    expect(targetInput).not.toBeNull();
    fireEvent.change(targetInput!, { target: { value: "   " } });

    expect(container.querySelector(".parameters-bottom-actions")).not.toBeInTheDocument();
    expect(document.body.querySelector(".submission-dialog")).not.toBeInTheDocument();
  });

  it("keeps drafts out of the modified table when the reason is blank", () => {
    const { container } = renderPage();
    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.change(screen.getByLabelText("目标值"), { target: { value: "3200" } });
    fireEvent.change(screen.getByLabelText("修改原因"), { target: { value: "   " } });

    expect(screen.getByRole("button", { name: "提交参数" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "提交参数" }));

    expect(container.querySelector(".parameters-bottom-actions")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "本轮已修改参数表" })).not.toBeInTheDocument();
  });

  it("clears every draft from the sheet header", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.click(screen.getByRole("button", { name: /编辑 charge_voltage_limit_mv/ }));

    fireEvent.click(screen.getByRole("button", { name: "全部清空" }));

    expect(screen.queryByRole("dialog", { name: "修改草稿" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /提交本轮/ })).not.toBeInTheDocument();
  });

  it("shows drift explanation in each draft card", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));

    const sheet = screen.getByRole("dialog", { name: "修改草稿" });
    expect(within(sheet).getByText(/Agent 建议/)).toBeInTheDocument();
    expect(within(sheet).getByText(/当前偏差/)).toBeInTheDocument();
  });

  it("warns when target value is outside the configured range", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));

    fireEvent.change(screen.getByLabelText("目标值"), { target: { value: "99999" } });
    fireEvent.change(screen.getByLabelText("修改原因"), { target: { value: "验证越界风险" } });

    expect(screen.getByText(/超出 2500 - 4500 mA/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "提交参数" }));
    expect(screen.getAllByRole("button", { name: "提交本轮 (1 项)" })[0]).toBeEnabled();
  });

  it("uses a multiline target value editor in the parameter draft sheet", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));

    const sheet = screen.getByRole("dialog", { name: "修改草稿" });
    const targetEditor = within(sheet).getByLabelText("目标值");
    const multilineValue = "profile=thermal\nlimit_ma=4200";

    expect(targetEditor.tagName).toBe("TEXTAREA");
    fireEvent.change(targetEditor, { target: { value: multilineValue } });
    expect(targetEditor).toHaveValue(multilineValue);
  });

  it("cleans up selection, drafts, and sheet state after submit", () => {
    const dispatch = vi.fn();
    const { container } = renderPage(dispatch);
    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    const reasonInput = document.body.querySelector<HTMLTextAreaElement>(".draft-card textarea[aria-label*='修改原因']");
    expect(reasonInput).not.toBeNull();
    fireEvent.change(reasonInput!, {
      target: { value: "submit cleanup reason" }
    });

    fireEvent.click(screen.getByRole("button", { name: "提交参数" }));
    fireEvent.click(screen.getByRole("button", { name: "提交本轮 (1 项)" }));
    const confirmButton = document.body.querySelector<HTMLButtonElement>(".dialog-actions button[data-primary-action='true']");
    expect(confirmButton).not.toBeNull();
    fireEvent.click(confirmButton!);

    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: "ADD_PARAMETER_SUBMISSION_ROUND",
      items: [
        expect.objectContaining({
          parameterId: initialState.parameters[0].id,
          reason: "submit cleanup reason"
        })
      ]
    }));
    expect(container.querySelector(".workbench-sheet")).not.toBeInTheDocument();
    expect(container.querySelector(".parameters-bottom-actions")).not.toBeInTheDocument();
  });
});

describe("ParametersPage · 提交契约", () => {
  it("discards persisted stashed drafts when removing an item from the modified table", async () => {
    const restoredParameter = initialState.parameters[0];
    const discardDrafts = vi.fn().mockResolvedValue(undefined);
    const stashedState = createParametersPageState({
      parameterDrafts: [
        {
          id: "api-draft-1",
          projectId: initialState.activeProjectId,
          parameterId: restoredParameter.id,
          targetValue: "3300",
          reason: "刷新后继续提交",
          updatedAt: "2026-06-15T08:00:00.000Z"
        }
      ]
    });

    const { rerender } = render(
      <TopBarActionsHarness>
        <ParametersPage
          state={stashedState}
          dispatch={vi.fn()}
          onNavigate={vi.fn()}
          search=""
          parameterActions={createParameterActions({ discardDrafts })}
        />
      </TopBarActionsHarness>
    );

    const modifiedTable = screen.getByRole("region", { name: "本轮已修改参数表" });
    expect(within(modifiedTable).getByText("已暂存")).toBeInTheDocument();

    fireEvent.click(within(modifiedTable).getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.click(screen.getByRole("button", { name: "移除本项" }));

    await waitFor(() => {
      expect(discardDrafts).toHaveBeenCalledWith({
        projectId: initialState.activeProjectId,
        parameterIds: [restoredParameter.id]
      });
    });

    rerender(
      <TopBarActionsHarness>
        <ParametersPage
          state={{ ...stashedState, parameterDrafts: [] }}
          dispatch={vi.fn()}
          onNavigate={vi.fn()}
          search=""
          parameterActions={createParameterActions({ discardDrafts })}
        />
      </TopBarActionsHarness>
    );

    const searchTable = screen.getByRole("region", { name: "检索参数表" });
    expect(within(searchTable).getByText(restoredParameter.name)).toBeInTheDocument();
    expect(within(searchTable).queryByText("已暂存")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "本轮已修改参数表" })).not.toBeInTheDocument();
  });

  it("dispatches discard for mock-mode stashed rounds when clearing all drafts", async () => {
    const stashedParameter = initialState.parameters[0];
    const dispatch = vi.fn();
    const stashedState = createParametersPageState({
      parameterSubmissionRounds: [
        {
          id: "PRS-stash-1",
          projectId: initialState.activeProjectId,
          projectName: "Aurora 量产平台",
          submitter: "H. Zhao",
          createdAt: "刚刚",
          status: "已暂存" as const,
          summary: "本轮暂存包含 1 个参数修改。",
          items: [
            {
              requestId: "",
              parameterId: stashedParameter.id,
              name: stashedParameter.name,
              module: stashedParameter.module,
              currentValue: stashedParameter.currentValue,
              targetValue: "3300",
              unit: stashedParameter.unit,
              risk: stashedParameter.risk,
              reason: "暂存修改"
            }
          ]
        },
        ...initialState.parameterSubmissionRounds
      ]
    });

    render(
      <TopBarActionsHarness>
        <ParametersPage state={stashedState} dispatch={dispatch} onNavigate={vi.fn()} search="" />
      </TopBarActionsHarness>
    );

    const searchTable = screen.getByRole("region", { name: "检索参数表" });
    expect(within(searchTable).getByText("已暂存")).toBeInTheDocument();
    fireEvent.click(within(searchTable).getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.click(screen.getByRole("button", { name: "全部清空" }));

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith({
        type: "DISCARD_STASHED_PARAMETER_DRAFTS",
        projectId: initialState.activeProjectId,
        parameterIds: [stashedParameter.id]
      });
    });
  });

  it("restores API-mode stashed drafts into the current-round modified table after refresh", () => {
    const restoredParameter = initialState.parameters[0];
    const restoredState = createParametersPageState({
      parameterDrafts: [
        {
          id: "api-draft-1",
          projectId: initialState.activeProjectId,
          parameterId: restoredParameter.id,
          targetValue: "3300",
          reason: "刷新后继续提交",
          updatedAt: "2026-06-15T08:00:00.000Z"
        }
      ]
    });

    render(
      <TopBarActionsHarness>
        <ParametersPage
          state={restoredState}
          dispatch={vi.fn()}
          onNavigate={vi.fn()}
          search=""
          parameterActions={createParameterActions()}
        />
      </TopBarActionsHarness>
    );

    const modifiedSection = screen.getByRole("region", { name: "本轮已修改参数区" });
    const modifiedTable = within(modifiedSection).getByRole("region", { name: "本轮已修改参数表" });
    const searchTable = screen.getByRole("region", { name: "检索参数表" });

    expect(within(modifiedTable).getByText(restoredParameter.name)).toBeInTheDocument();
    expect(within(modifiedTable).getByText("3300")).toBeInTheDocument();
    expect(within(searchTable).queryByText(restoredParameter.name)).not.toBeInTheDocument();
    expect(within(modifiedSection).getByRole("button", { name: "暂存本轮 (1 项)" })).toBeEnabled();
    expect(within(modifiedSection).getByRole("button", { name: "提交本轮 (1 项)" })).toBeEnabled();
  });

  it("clears current-round drafts when the signed-in user changes while the page stays mounted", async () => {
    const draftParameter = initialState.parameters[0];
    const softwareUser = initialState.users.find((user) => user.id === "u-liu-min");
    expect(softwareUser).toBeDefined();
    const hardwareUserState = {
      ...initialState,
      currentUserId: "u-zhao-heng",
      activeRoleId: "hardware-user"
    };
    const softwareUserState = {
      ...initialState,
      currentUserId: softwareUser!.id,
      activeRoleId: "software-user",
      parameterDrafts: []
    };
    const { rerender } = render(
      <TopBarActionsHarness>
        <ParametersPage
          state={hardwareUserState}
          dispatch={vi.fn()}
          onNavigate={vi.fn()}
          search=""
          parameterActions={createParameterActions()}
        />
      </TopBarActionsHarness>
    );

    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.change(screen.getByLabelText("修改原因"), {
      target: { value: "hardware user local draft" }
    });
    fireEvent.click(screen.getByRole("button", { name: "提交参数" }));
    expect(screen.getByRole("region", { name: "本轮已修改参数区" })).toBeInTheDocument();

    rerender(
      <TopBarActionsHarness>
        <ParametersPage
          state={softwareUserState}
          dispatch={vi.fn()}
          onNavigate={vi.fn()}
          search=""
          parameterActions={createParameterActions()}
        />
      </TopBarActionsHarness>
    );

    await waitFor(() => {
      expect(screen.queryByRole("region", { name: "本轮已修改参数区" })).not.toBeInTheDocument();
    });
    expect(screen.getByRole("region", { name: "检索参数表" })).toHaveTextContent(draftParameter.name);
    expect(screen.queryByText("hardware user local draft")).not.toBeInTheDocument();
  });

  it("clicking submit calls parameterActions.submitChanges", async () => {
    const dispatch = vi.fn();
    const parameterActions = createParameterActions();
    const { container } = renderPage(dispatch, vi.fn(), parameterActions);

    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.change(screen.getByLabelText("修改原因"), {
      target: { value: "submit via api action" }
    });
    fireEvent.click(screen.getByRole("button", { name: "提交参数" }));
    fireEvent.click(screen.getByRole("button", { name: "提交本轮 (1 项)" }));
    const dialog = screen.getByRole("dialog", { name: /参数提交预览/ });
    await selectControlOption(within(dialog).getByLabelText("硬件 MDE"), "u-wang-jie");
    await selectControlOption(within(dialog).getByLabelText("软件 MDE"), "u-sun-mei");
    await selectControlOption(within(dialog).getByLabelText("软件开发"), "u-sun-mei");
    fireEvent.click(document.body.querySelector<HTMLButtonElement>(".dialog-actions button[data-primary-action='true']")!);

    await waitFor(() => expect(parameterActions.submitChanges).toHaveBeenCalledWith({
      projectId: initialState.activeProjectId,
      items: [
        expect.objectContaining({
          parameterId: initialState.parameters[0].id,
          reason: "submit via api action"
        })
      ],
      assignees: {
        hardwareCommitterId: "u-wang-jie",
        softwareCommitterId: "u-sun-mei",
        softwareUserId: "u-sun-mei"
      }
    }));
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "ADD_PARAMETER_SUBMISSION_ROUND" }));
  });

  it("clicking stash calls parameterActions.stashChanges", async () => {
    const dispatch = vi.fn();
    const parameterActions = createParameterActions();
    renderPage(dispatch, vi.fn(), parameterActions);

    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.change(screen.getByLabelText("修改原因"), {
      target: { value: "stash via api action" }
    });
    fireEvent.click(screen.getByRole("button", { name: "提交参数" }));
    fireEvent.click(screen.getByRole("button", { name: "暂存本轮 (1 项)" }));

    await waitFor(() => expect(parameterActions.stashChanges).toHaveBeenCalledWith([
      expect.objectContaining({
        parameterId: initialState.parameters[0].id,
        reason: "stash via api action"
      })
    ]));
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "STASH_PARAMETER_SUBMISSION_ROUND" }));
  });

  it("keeps a round available after a failed stash and blocks a concurrent submission", async () => {
    const pending = createDeferred<{ notification: string }>();
    const parameterActions = createParameterActions({ stashChanges: vi.fn().mockReturnValue(pending.promise) });
    const { dispatch } = renderPage(vi.fn(), vi.fn(), parameterActions);
    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.change(screen.getByLabelText("修改原因"), { target: { value: "Keep the selected round" } });
    fireEvent.click(screen.getByRole("button", { name: "提交参数" }));
    const stash = screen.getByRole("button", { name: "暂存本轮 (1 项)" });
    const submit = screen.getByRole("button", { name: "提交本轮 (1 项)" });
    fireEvent.click(stash);
    expect(stash).toBeDisabled();
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    expect(screen.queryByRole("dialog", { name: "参数提交预览" })).not.toBeInTheDocument();
    pending.resolve({ notification: "暂存失败" });
    await waitFor(() => expect(stash).toBeEnabled());
    expect(dispatch).toHaveBeenCalledWith({ type: "ADD_NOTIFICATION", message: "暂存失败" });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    expect(screen.getByRole("dialog", { name: "参数提交预览" })).toHaveTextContent("Keep the selected round");
    expect(parameterActions.submitChanges).not.toHaveBeenCalled();
  });

  it("submit button shows pending state while the action is unresolved", async () => {
    const deferred = createDeferred<void>();
    const parameterActions = createParameterActions({
      submitChanges: vi.fn().mockReturnValue(deferred.promise)
    });
    const { container } = renderPage(vi.fn(), vi.fn(), parameterActions);

    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.change(screen.getByLabelText("修改原因"), {
      target: { value: "pending submit reason" }
    });
    fireEvent.click(screen.getByRole("button", { name: "提交参数" }));
    fireEvent.click(screen.getByRole("button", { name: "提交本轮 (1 项)" }));
    const confirmButton = document.body.querySelector<HTMLButtonElement>(".dialog-actions button[data-primary-action='true']");
    expect(confirmButton).not.toBeNull();
    fireEvent.click(confirmButton!);

    await waitFor(() => {
      expect(confirmButton).toBeDisabled();
      expect(confirmButton).toHaveTextContent("提交中");
    });

    const preview = screen.getByRole("dialog", { name: /参数提交预览/ });
    expect(within(preview).getByRole("button", { name: "返回修改" })).toBeDisabled();
    for (const name of ["硬件 MDE", "软件 MDE", "软件开发"]) {
      expect(within(preview).getByRole("combobox", { name })).toBeDisabled();
    }
    fireEvent.keyDown(preview, { key: "Escape" });
    expect(preview).toBeInTheDocument();
    deferred.resolve(undefined);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /参数提交预览/ })).not.toBeInTheDocument());
  });

  it("action rejection displays a notification and keeps drafts visible", async () => {
    const dispatch = vi.fn();
    const parameterActions = createParameterActions({
      submitChanges: vi.fn().mockResolvedValue({ notification: "api submit failed" })
    });
    const { container } = renderPage(dispatch, vi.fn(), parameterActions);

    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.change(screen.getByLabelText("修改原因"), {
      target: { value: "keep this draft" }
    });
    fireEvent.click(screen.getByRole("button", { name: "提交参数" }));
    fireEvent.click(screen.getByRole("button", { name: "提交本轮 (1 项)" }));
    fireEvent.click(document.body.querySelector<HTMLButtonElement>(".dialog-actions button[data-primary-action='true']")!);

    await waitFor(() => expect(dispatch).toHaveBeenCalledWith({ type: "ADD_NOTIFICATION", message: "api submit failed" }));
    expect(screen.getByRole("dialog", { name: /参数提交预览/ })).toBeInTheDocument();
    expect(screen.getByText("keep this draft")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "本轮已修改参数区" })).toBeInTheDocument();
  });

  it("does not redispatch an action failure notification already emitted by the runtime", async () => {
    const dispatch = vi.fn();
    const parameterActions = createParameterActions({
      submitChanges: vi.fn().mockResolvedValue({ notification: "api submit failed", alreadyNotified: true })
    });
    const { container } = renderPage(dispatch, vi.fn(), parameterActions);

    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.change(screen.getByLabelText("修改原因"), {
      target: { value: "keep this draft" }
    });
    fireEvent.click(screen.getByRole("button", { name: "提交参数" }));
    fireEvent.click(screen.getByRole("button", { name: "提交本轮 (1 项)" }));
    fireEvent.click(document.body.querySelector<HTMLButtonElement>(".dialog-actions button[data-primary-action='true']")!);

    await waitFor(() => expect(parameterActions.submitChanges).toHaveBeenCalledTimes(1));
    expect(dispatch).not.toHaveBeenCalledWith({ type: "ADD_NOTIFICATION", message: "api submit failed" });
    expect(screen.getByRole("dialog", { name: /参数提交预览/ })).toBeInTheDocument();
  });

  it("builds preview and submit items from selected draft entries only", () => {
    const source = readFileSync("src/ParametersPage.tsx", "utf8");
    const previewSource = source.match(/const pendingSubmissionItems[\s\S]*?const allSelectedDraftsAreSubmittable[\s\S]*?;/)?.[0] ?? "";
    const submitSource = source.match(/const submitRound[\s\S]*?\r?\n  };\r?\n  const previewItems/)?.[0] ?? "";

    expect(previewSource).toContain("const pendingSubmissionItems");
    expect(submitSource).toContain("const submitRound");
    expect(previewSource).not.toContain("?? parameter.recommendedValue");
    expect(previewSource).not.toContain("?? reason");
    expect(submitSource).not.toContain("?? parameter.recommendedValue");
    expect(submitSource).not.toContain("?? reason");
  });

  it("does not let submission round reducer items fall back to a shared action reason", () => {
    const appStateSource = readFileSync("src/application/state/appState.ts", "utf8");
    const roundReducerSource = appStateSource.match(/case "ADD_PARAMETER_SUBMISSION_ROUND":[\s\S]*?\n    case "WITHDRAW_PARAMETER_SUBMISSION_ROUND":/)?.[0] ?? "";
    const commandSource = readFileSync("src/domain/parameters/commands.ts", "utf8");
    const pageSource = readFileSync("src/ParametersPage.tsx", "utf8");
    const submitSource = pageSource.match(/const submitRound[\s\S]*?\r?\n  };\r?\n  const previewItems/)?.[0] ?? "";

    expect(roundReducerSource).toContain('case "ADD_PARAMETER_SUBMISSION_ROUND":');
    expect(roundReducerSource).toContain("submitParameterRound");
    expect(commandSource).not.toContain("input.reason");
    expect(submitSource).not.toContain("reason });");
  });

  it("未出现本轮已修改参数时，不显示本轮操作按钮", () => {
    renderPage();
    expect(screen.queryByRole("button", { name: /提交本轮/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /暂存本轮/ })).not.toBeInTheDocument();
  });

  it("本轮已修改参数下方显示操作按钮，文案变为『提交本轮 (1 项)』并可点", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.change(screen.getByLabelText("修改原因"), {
      target: { value: "显示本轮操作按钮" }
    });
    fireEvent.click(screen.getByRole("button", { name: "提交参数" }));
    const modifiedSection = screen.getByRole("region", { name: "本轮已修改参数区" });
    expect(within(modifiedSection).getByRole("region", { name: "本轮已修改参数表" })).toBeInTheDocument();
    const actions = modifiedSection.querySelector<HTMLElement>(".parameters-bottom-actions");

    expect(actions).toBeInTheDocument();
    expect(within(actions as HTMLElement).getByRole("button", { name: "提交本轮 (1 项)" })).toBeEnabled();
    expect(within(actions as HTMLElement).getByRole("button", { name: "暂存本轮 (1 项)" })).toBeEnabled();
  });

  it("不存在『加入本轮』按钮", () => {
    renderPage();
    expect(screen.queryByRole("button", { name: /加入本轮/ })).not.toBeInTheDocument();
  });

  it("点击提交 → 弹出预览对话框，数量等于勾选数", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.click(screen.getByRole("button", { name: /编辑 charge_voltage_limit_mv/ }));
    fillVisibleDraftReasons("提交预览数量");
    fireEvent.click(screen.getByRole("button", { name: "提交参数" }));
    fireEvent.click(screen.getAllByRole("button", { name: "提交本轮 (2 项)" })[0]);
    const dialog = screen.getByRole("dialog", { name: /参数提交预览/ });
    expect(within(dialog).getAllByText(/→/).length).toBeGreaterThanOrEqual(2);
  });

  it("提交预览保留对话框名称但不显示标题 h2", () => {
    const { container } = renderPage();
    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.change(screen.getByLabelText("修改原因"), {
      target: { value: "保留对话框名称" }
    });
    fireEvent.click(screen.getByRole("button", { name: "提交参数" }));
    fireEvent.click(screen.getAllByRole("button", { name: "提交本轮 (1 项)" })[0]);

    const dialog = screen.getByRole("dialog", { name: /参数提交预览/ });
    expect(dialog).toBeInTheDocument();
    expect(within(dialog).queryByRole("heading", { name: "参数提交预览" })).not.toBeInTheDocument();
    expect(document.body.querySelector("#submission-preview-title")).not.toBeInTheDocument();
  });

  it("用代码预览布局展示复杂 DTS 参数的提交 diff", () => {
    const { container } = renderPage();
    const dtsRow = screen.getByText("dts_fast_charge_profile_matrix").closest("tr");
    expect(dtsRow).not.toBeNull();
    const editButton = dtsRow!.querySelector<HTMLButtonElement>(".edit-row-button");
    expect(editButton).not.toBeNull();

    fireEvent.click(editButton!);
    const targetEditor = document.body.querySelector<HTMLTextAreaElement>(".parameter-draft-code-editor");
    expect(targetEditor).not.toBeNull();
    fireEvent.change(targetEditor!, {
      target: {
        value: `fast-charge-profile-matrix =
  "0", "5000", "1500", "40", "entry",
  "1", "9000", "3000", "43", "balanced",
  "2", "12000", "4300", "48", "boost";`
      }
    });
    fireEvent.change(screen.getByLabelText("修改原因"), {
      target: { value: "验证复杂 DTS diff" }
    });
    const submitDraftButton = document.body.querySelector<HTMLButtonElement>(
      ".parameter-draft-dialog .parameter-detail-dialog__footer button[data-primary-action='true']"
    );
    expect(submitDraftButton).not.toBeNull();
    fireEvent.click(submitDraftButton!);

    const submitRoundButton = container.querySelector<HTMLButtonElement>(".parameters-bottom-actions button[data-primary-action='true']");
    expect(submitRoundButton).not.toBeNull();
    fireEvent.click(submitRoundButton!);

    const dialog = document.body.querySelector<HTMLElement>(".submission-dialog");
    expect(dialog).not.toBeNull();
    const complexCard = dialog!.querySelector<HTMLElement>(".submission-diff-card--complex");
    expect(complexCard).not.toBeNull();
    expect(complexCard).toHaveTextContent("dts_fast_charge_profile_matrix");
    expect(complexCard!.querySelector(".diff-values")).not.toBeInTheDocument();
    expect(complexCard!.querySelector(".submission-config-format")).not.toBeInTheDocument();
    expect(complexCard!.querySelector(".submission-preview-code-grid")).not.toBeInTheDocument();

    const diff = complexCard!.querySelector<HTMLElement>(".submission-preview-diff");
    expect(diff).toBeInTheDocument();
    expect(diff).toHaveAttribute("role", "list");
    expect(diff!.querySelectorAll(".submission-preview-diff-row")).toHaveLength(5);
    expect(diff!.querySelectorAll(".submission-preview-diff-row[data-kind='equal']").length).toBeGreaterThan(0);
    expect(diff!.querySelectorAll(".submission-preview-diff-row[data-kind='remove']").length).toBeGreaterThan(0);
    expect(diff!.querySelectorAll(".submission-preview-diff-row[data-kind='add']").length).toBeGreaterThan(0);
    expect(diff!.querySelector(".submission-preview-diff-row[data-kind='remove'] code")).toHaveTextContent(
      '"2", "11000", "4200", "46", "burst";'
    );
    expect(diff!.querySelector(".submission-preview-diff-row[data-kind='add'] code")).toHaveTextContent(
      '"2", "12000", "4300", "48", "boost";'
    );
    expect(diff!.querySelector(".submission-preview-diff-row[data-kind='remove'] .submission-preview-diff-row__marker")).toHaveTextContent("-");
    expect(diff!.querySelector(".submission-preview-diff-row[data-kind='add'] .submission-preview-diff-row__marker")).toHaveTextContent("+");

    const styles = readStylesheet("src/styles.css");
    const codeRule = declarationsFor(styles, ".submission-preview-diff");
    const allRules = parseCssRules(styles);
    const genericHeadingRuleIndex = allRules.findIndex((rule) =>
      rule.selectors.includes(".submission-diff-card strong")
    );
    const complexHeadingRuleIndex = allRules.map((rule) =>
      rule.selectors.includes(".submission-diff-card--complex strong")
    ).lastIndexOf(true);
    expect(codeRule.background).toBe("var(--surface)");
    expect(codeRule.color).toBe("var(--text)");
    // The complex-card heading override must stay after the generic heading
    // rule so its equal-specificity declarations win the cascade.
    expect(genericHeadingRuleIndex).toBeGreaterThanOrEqual(0);
    expect(complexHeadingRuleIndex).toBeGreaterThan(genericHeadingRuleIndex);
  });

  it("提交预览要求选择硬件 MDE、软件 MDE 和软件开发，且软件节点可选同一人", async () => {
    const dispatch = vi.fn();
    renderPage(dispatch);
    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.change(screen.getByLabelText("修改原因"), {
      target: { value: "验证处理人选择" }
    });
    fireEvent.click(screen.getByRole("button", { name: "提交参数" }));
    fireEvent.click(screen.getAllByRole("button", { name: "提交本轮 (1 项)" })[0]);

    const dialog = screen.getByRole("dialog", { name: /参数提交预览/ });
    await selectControlOption(within(dialog).getByLabelText("硬件 MDE"), "u-wang-jie");
    await selectControlOption(within(dialog).getByLabelText("软件 MDE"), "u-sun-mei");
    await selectControlOption(within(dialog).getByLabelText("软件开发"), "u-sun-mei");
    fireEvent.click(within(dialog).getByRole("button", { name: "确认提交" }));

    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: "ADD_PARAMETER_SUBMISSION_ROUND",
      assignees: {
        hardwareCommitterId: "u-wang-jie",
        softwareCommitterId: "u-sun-mei",
        softwareUserId: "u-sun-mei"
      }
    }));
  });

  it("提交预览默认选择项目流程角色绑定用户，而不是全局管理员", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.change(screen.getByLabelText("修改原因"), {
      target: { value: "验证默认流程处理人" }
    });
    fireEvent.click(screen.getByRole("button", { name: "提交参数" }));
    fireEvent.click(screen.getAllByRole("button", { name: "提交本轮 (1 项)" })[0]);

    const dialog = screen.getByRole("dialog", { name: /参数提交预览/ });

    expect(within(dialog).getByLabelText("硬件 MDE")).toHaveAttribute("data-value", "u-wang-jie");
    expect(within(dialog).getByLabelText("软件 MDE")).toHaveAttribute("data-value", "u-sun-mei");
    expect(within(dialog).getByLabelText("软件开发")).toHaveAttribute("data-value", "u-liu-min");
  });

  it("提交预览下拉栏隐藏不符合槽位权限的用户", async () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.change(screen.getByLabelText("修改原因"), {
      target: { value: "验证下拉权限裁剪" }
    });
    fireEvent.click(screen.getByRole("button", { name: "提交参数" }));
    fireEvent.click(screen.getAllByRole("button", { name: "提交本轮 (1 项)" })[0]);

    const dialog = screen.getByRole("dialog", { name: /参数提交预览/ });
    for (const [label, expectedNames] of [
      ["硬件 MDE", ["Wang Jie", "Li Peng"]],
      ["软件 MDE", ["Sun Mei"]],
      ["软件开发", ["Liu Min", "Chen Na", "Sun Mei"]]
    ] as const) {
      await userEvent.click(within(dialog).getByLabelText(label));
      const listbox = screen.getByRole("listbox");
      expect(within(listbox).getAllByRole("option").map((option) => option.textContent)).toEqual(expectedNames);
      fireEvent.keyDown(listbox, { key: "Escape" });
    }
  });

  it("聚焦未勾选行后再勾选，不会继承上一行的修改原因", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.change(screen.getByLabelText("修改原因"), {
      target: { value: "第一行的专属原因" }
    });

    fireEvent.click(screen.getByText("charge_voltage_limit_mv"));
    expect(screen.queryByLabelText("修改原因")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /编辑 charge_voltage_limit_mv/ }));
    const reasonInputs = screen.getAllByLabelText(/修改原因/);
    const secondReason = reasonInputs.find((el) => (el as HTMLTextAreaElement).value === "");
    expect(secondReason).toBeDefined();
    fireEvent.change(secondReason!, {
      target: { value: "第二行的专属原因" }
    });
    fireEvent.click(screen.getByRole("button", { name: "提交参数" }));
    fireEvent.click(screen.getAllByRole("button", { name: "提交本轮 (2 项)" })[0]);
    const dialog = screen.getByRole("dialog", { name: /参数提交预览/ });

    expect(within(dialog).getByText("第一行的专属原因")).toBeInTheDocument();
    expect(within(dialog).getAllByText("第一行的专属原因")).toHaveLength(1);
    expect(within(dialog).getByText("第二行的专属原因")).toBeInTheDocument();
  });
});

describe("ParametersPage · 布局与 Sheet", () => {
  it("默认未选行时，不渲染草稿 Sheet", () => {
    renderPage();
    expect(screen.queryByRole("dialog", { name: "修改草稿" })).not.toBeInTheDocument();
  });

  it("编辑后打开 Sheet 并展示该参数的草稿卡片", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    const sheet = screen.getByRole("dialog", { name: "修改草稿" });
    expect(sheet).toBeInTheDocument();
    expect(within(sheet).getByText("本轮提交 1 项")).toBeInTheDocument();
  });

  it("未点击保存直接关闭草稿弹窗时，不保存该参数草稿，再次编辑其他参数仅展示新参数", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.click(screen.getByRole("button", { name: "关闭草稿" }));
    expect(screen.queryByRole("dialog", { name: "修改草稿" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /编辑 charge_voltage_limit_mv/ }));
    expect(screen.getByRole("dialog", { name: "修改草稿" })).toBeInTheDocument();
    expect(screen.getByText("本轮提交 1 项")).toBeInTheDocument();
  });

  it("点击保存草稿后再关闭，再次编辑其他参数时会保留已保存项并将新参数置于首位", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(screen.getByText("草稿已保存")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "关闭草稿" }));
    expect(screen.queryByRole("dialog", { name: "修改草稿" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /编辑 charge_voltage_limit_mv/ }));
    expect(screen.getByRole("dialog", { name: "修改草稿" })).toBeInTheDocument();
    expect(screen.getByText("本轮提交 2 项")).toBeInTheDocument();

    const draftCards = document.body.querySelectorAll<HTMLElement>(".parameter-draft-card");
    expect(draftCards).toHaveLength(2);
    expect(draftCards[0]).toHaveTextContent("charge_voltage_limit_mv");
    expect(draftCards[1]).toHaveTextContent("fast_charge_current_limit_ma");
  });

  it("支持通过卡片上的保存草稿按钮单独保存，并正确展示已保存/未保存状态徽标", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    const dialog = screen.getByRole("dialog", { name: "修改草稿" });
    expect(within(dialog).getByText("未保存")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "保存草稿" }));
    expect(within(dialog).getByText("已保存")).toBeInTheDocument();
    expect(within(dialog).getByText("草稿已保存")).toBeInTheDocument();
  });

  it("removing the last draft item clears selection and closes the sheet", () => {
    const { container } = renderPage();
    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.click(screen.getByRole("button", { name: "移除本项" }));

    expect(container.querySelector(".workbench-sheet")).not.toBeInTheDocument();
    expect(container.querySelector(".parameters-bottom-actions")).not.toBeInTheDocument();
  });

  it("bottom actions stay hidden after closing unsubmitted drafts", () => {
    const { container } = renderPage();
    fireEvent.click(screen.getByRole("button", { name: /编辑 fast_charge_current_limit_ma/ }));
    fireEvent.click(screen.getByRole("button", { name: "关闭草稿" }));

    expect(container.querySelector(".parameters-bottom-actions")).not.toBeInTheDocument();
  });
});

describe("ParametersPage API topology workspace", () => {
  it("allows leaving with a saved draft but protects a new local edit", async () => {
    const repository = createApiBoundaryRepository();
    const canonicalRepository = { ...createTestAppPorts().parameterCatalogRepository,
      listProjectValueDrafts: vi.fn().mockResolvedValue({ items: [{ id: "saved-draft", bindingId: API_SENTINEL_BINDING.id,
        definitionId: "definition", effectiveRevisionId: "revision", baseRevisionId: API_SENTINEL_REVISION_ID,
        targetValue: API_SENTINEL_RAW_VALUE, reason: "已保存的草稿", updatedAt: "2026-11-05T00:00:00Z" }] }) };
    render(<TopBarActionsHarness><ParametersPage state={createParametersPageState()} dispatch={vi.fn()} onNavigate={vi.fn()}
      search="?project=aurora" runtimeMode="api" canEdit topologyRepository={repository} canonicalRepository={canonicalRepository}
      listConfigSets={async () => [{ id: API_SENTINEL_CONFIG_SET_ID, name: "default" }]} /></TopBarActionsHarness>);
    expect(await screen.findByText("已保存的草稿")).toBeVisible();
    let decision: boolean | Promise<boolean> = false;
    act(() => { decision = requestSettingsLeave(); });
    expect(decision).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`参数详情 ${API_SENTINEL_PROPERTY}`) }));
    fireEvent.change(screen.getByLabelText("目标值"), { target: { value: "<42>" } });
    fireEvent.click(screen.getByRole("button", { name: "关闭参数详情" }));
    act(() => { decision = requestSettingsLeave(); });
    expect(screen.getByRole("dialog", { name: "放弃未保存的修改？" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    expect(await decision).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`参数详情 ${API_SENTINEL_PROPERTY}`) }));
    expect(screen.getByLabelText("目标值")).toHaveValue("<42>");
  });

  it("does not render an empty notice on an ordinary project visit", async () => {
    const { container } = render(<TopBarActionsHarness><ParametersPage
      state={createParametersPageState()} dispatch={vi.fn()} onNavigate={vi.fn()}
      search="?project=aurora" runtimeMode="api" canEdit={false}
      topologyRepository={createApiBoundaryRepository()} canonicalRepository={createTestAppPorts().parameterCatalogRepository}
      listConfigSets={async () => [{ id: API_SENTINEL_CONFIG_SET_ID, name: "default" }]}
    /></TopBarActionsHarness>);
    expect(await screen.findByRole("row", { name: new RegExp(API_SENTINEL_PROPERTY) })).toBeInTheDocument();
    expect(container.querySelector(".navigator-workbench__notice")).not.toBeInTheDocument();
  });

  it("reports a canonical archived old link without legacy shell rows or an editable fallback", async () => {
    const onNavigate = vi.fn();
    const parameterActions = createParameterActions();
    const getLegacyIdentifier = vi.fn().mockRejectedValue(new WiseEffApiError(
      "GONE", "The legacy identifier was archived and is not available for operational reads.",
      { reason: "legacy-id-archived", retryable: false }, "archived-1070"
    ));
    const { container } = render(<TopBarActionsHarness><ParametersPage
      state={createParametersPageState({ parameters: [] })} dispatch={vi.fn()} onNavigate={onNavigate}
      search="?project=aurora&parameter=old-archived-1070" runtimeMode="api" canEdit={false}
      parameterActions={parameterActions} topologyRepository={createApiBoundaryRepository()}
      canonicalRepository={{ ...createTestAppPorts().parameterCatalogRepository, getLegacyIdentifier }}
      listConfigSets={async () => [{ id: API_SENTINEL_CONFIG_SET_ID, name: "default" }]}
    /></TopBarActionsHarness>);

    expect(await screen.findByText("该参数旧链接已归档")).toBeInTheDocument();
    const banner = container.querySelector(".parameter-archived-link-banner")!;
    expect(banner).toHaveTextContent("old-archived-1070");
    expect(banner).toHaveTextContent("legacy-id-archived");
    expect(banner).not.toHaveTextContent(/迁移证据|archive-op08-gone|candidate/);
    expect(getLegacyIdentifier).toHaveBeenCalledWith("project-parameter-binding", "old-archived-1070");
    expect(onNavigate).not.toHaveBeenCalled();
    expect(parameterActions).not.toHaveProperty("getParameter");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(within(banner as HTMLElement).getByRole("button", { name: "知道了" }));
    expect(container.querySelector(".parameter-archived-link-banner")).not.toBeInTheDocument();
  });

  it("resolves an old ?parameter= link only through an exact typed historical mapping", async () => {
    const onNavigate = vi.fn();
    const parameterActions = createParameterActions();
    const getLegacyIdentifier = vi.fn().mockResolvedValue({ item: {
      legacyType: "project-parameter-binding", legacyId: "old-binding-1075", disposition: "mapped",
      target: { kind: "parameter-binding", id: API_SENTINEL_BINDING.id, href: "/api/v2/catalog" }, historicalOnly: false
    } });
    const canonicalRepository = { ...createTestAppPorts().parameterCatalogRepository, getLegacyIdentifier };
    render(<TopBarActionsHarness><ParametersPage
      state={createParametersPageState({ parameters: [{ ...initialState.parameters[0], id: API_SENTINEL_BINDING.id, projectId: "aurora" }] })} dispatch={vi.fn()} onNavigate={onNavigate}
      search="?project=aurora&parameter=old-binding-1075" runtimeMode="api" canEdit={false}
      parameterActions={parameterActions} topologyRepository={createApiBoundaryRepository()}
      canonicalRepository={canonicalRepository}
      listConfigSets={async () => [{ id: API_SENTINEL_CONFIG_SET_ID, name: "default" }]}
    /></TopBarActionsHarness>);

    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith(`/parameters?project=aurora&binding=${API_SENTINEL_BINDING.id}`));
    expect(getLegacyIdentifier).toHaveBeenCalledWith("project-parameter-binding", "old-binding-1075");
    expect(parameterActions).not.toHaveProperty("getParameter");
  });

  it("opens an exact historical mapping in the canonical Binding's owning project", async () => {
    const onNavigate = vi.fn();
    const getLegacyIdentifier = vi.fn().mockResolvedValue({ item: {
      legacyType: "project-parameter-binding", legacyId: "old-in-nebula", disposition: "mapped",
      target: { kind: "parameter-binding", id: "pbind_nebula", href: "/api/v2/catalog" }, historicalOnly: false
    } });
    render(<TopBarActionsHarness><ParametersPage
      state={createParametersPageState({ parameters: [{ ...initialState.parameters[0], id: "pbind_nebula", projectId: "nebula" }] })}
      dispatch={vi.fn()} onNavigate={onNavigate}
      search="?project=aurora&parameter=old-in-nebula" runtimeMode="api" canEdit={false}
      parameterActions={createParameterActions()} topologyRepository={createApiBoundaryRepository()}
      canonicalRepository={{ ...createTestAppPorts().parameterCatalogRepository, getLegacyIdentifier }}
      listConfigSets={async () => [{ id: API_SENTINEL_CONFIG_SET_ID, name: "default" }]}
    /></TopBarActionsHarness>);

    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith("/parameters?project=nebula&binding=pbind_nebula"));
  });

  it("looks up a mapped Binding's owner by exact ID when its project is not cached", async () => {
    const onNavigate = vi.fn();
    const binding = { ...initialState.parameters[0], id: "pbind_nebula", projectId: "nebula" };
    const getParameter = vi.fn().mockResolvedValue(binding);
    const getLegacyIdentifier = vi.fn().mockResolvedValue({ item: {
      legacyType: "project-parameter-binding", legacyId: "old-in-nebula", disposition: "mapped",
      target: { kind: "parameter-binding", id: binding.id, href: "/api/v2/catalog" }, historicalOnly: false
    } });
    render(<TopBarActionsHarness><ParametersPage
      state={createParametersPageState({ parameters: [] })} dispatch={vi.fn()} onNavigate={onNavigate}
      search="?project=aurora&parameter=old-in-nebula" runtimeMode="api" canEdit={false}
      parameterRepository={{ getParameter }} topologyRepository={createApiBoundaryRepository()}
      canonicalRepository={{ ...createTestAppPorts().parameterCatalogRepository, getLegacyIdentifier }}
      listConfigSets={async () => [{ id: API_SENTINEL_CONFIG_SET_ID, name: "default" }]}
    /></TopBarActionsHarness>);

    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith("/parameters?project=nebula&binding=pbind_nebula"));
    expect(getParameter).toHaveBeenCalledExactlyOnceWith(binding.id);
  });

  it.each(["NOT_FOUND", "CONFLICT", "GONE"])("keeps an unmapped old ?parameter= link visibly historical (%s)", async (code) => {
    const onNavigate = vi.fn();
    const parameterActions = createParameterActions();
    const getLegacyIdentifier = vi.fn().mockRejectedValue(new WiseEffApiError(code, "No operational mapping", {}, "historical-1075"));
    const canonicalRepository = { ...createTestAppPorts().parameterCatalogRepository, getLegacyIdentifier };
    render(<TopBarActionsHarness><ParametersPage
      state={createParametersPageState()} dispatch={vi.fn()} onNavigate={onNavigate}
      search="?project=aurora&parameter=old-binding-with-same-name" runtimeMode="api" canEdit={false}
      parameterActions={parameterActions} topologyRepository={createApiBoundaryRepository()}
      canonicalRepository={canonicalRepository}
      listConfigSets={async () => [{ id: API_SENTINEL_CONFIG_SET_ID, name: "default" }]}
    /></TopBarActionsHarness>);

    expect(await screen.findByText("旧参数链接仅供历史参考")).toBeInTheDocument();
    expect(screen.getByText(/不会按名称猜测或载入旧参数数据/)).toBeInTheDocument();
    expect(onNavigate).not.toHaveBeenCalled();
    expect(parameterActions).not.toHaveProperty("getParameter");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps a mapped but unreadable Binding visibly historical without guessing its project", async () => {
    const onNavigate = vi.fn();
    const getLegacyIdentifier = vi.fn().mockResolvedValue({ item: {
      legacyType: "project-parameter-binding", legacyId: "old-unreadable", disposition: "mapped",
      target: { kind: "parameter-binding", id: "pbind_unreadable", href: "/api/v2/catalog" }, historicalOnly: false
    } });
    render(<TopBarActionsHarness><ParametersPage
      state={createParametersPageState()} dispatch={vi.fn()} onNavigate={onNavigate}
      search="?project=aurora&parameter=old-unreadable" runtimeMode="api" canEdit={false}
      parameterActions={createParameterActions()} topologyRepository={createApiBoundaryRepository()}
      canonicalRepository={{ ...createTestAppPorts().parameterCatalogRepository, getLegacyIdentifier }}
      listConfigSets={async () => [{ id: API_SENTINEL_CONFIG_SET_ID, name: "default" }]}
    /></TopBarActionsHarness>);

    expect(await screen.findByText(/Binding 当前不可读，不能确定所属项目/)).toBeInTheDocument();
    expect(screen.getByText("旧参数链接仅供历史参考")).toBeInTheDocument();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("does not promote an exact historical evidence target into a current Binding", async () => {
    const onNavigate = vi.fn();
    const getLegacyIdentifier = vi.fn().mockResolvedValue({ item: {
      legacyType: "project-parameter-binding", legacyId: "old-evidence", disposition: "mapped",
      target: { kind: "review-evidence", id: "review-evidence-1075", href: "/api/v2/catalog" }, historicalOnly: true
    } });
    render(<TopBarActionsHarness><ParametersPage
      state={createParametersPageState()} dispatch={vi.fn()} onNavigate={onNavigate}
      search="?project=aurora&parameter=old-evidence" runtimeMode="api" canEdit={false}
      parameterActions={createParameterActions()} topologyRepository={createApiBoundaryRepository()}
      canonicalRepository={{ ...createTestAppPorts().parameterCatalogRepository, getLegacyIdentifier }}
      listConfigSets={async () => [{ id: API_SENTINEL_CONFIG_SET_ID, name: "default" }]}
    /></TopBarActionsHarness>);

    expect(await screen.findByText("旧参数链接仅供历史参考")).toBeInTheDocument();
    expect(screen.getByText(/该精确映射仅指向历史证据/)).toBeInTheDocument();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it.each(["binding", "bindingId"])("reports a stale ?%s= target without opening another Binding or probing Archive", async (queryKey) => {
    const topologyRepository = createApiBoundaryRepository();
    const parameterActions = createParameterActions();
    const listProtectedProjectBindings = vi.fn().mockResolvedValue({ items: [] });
    const canonicalRepository = {
      ...createTestAppPorts().parameterCatalogRepository,
      listProtectedProjectBindings,
      listProjectValueDrafts: vi.fn().mockResolvedValue({ items: [] })
    };
    render(
      <TopBarActionsHarness>
        <ParametersPage
          state={createParametersPageState()}
          dispatch={vi.fn()}
          onNavigate={vi.fn()}
          search={`?project=aurora&${queryKey}=stale-binding`}
          runtimeMode="api"
          canEdit={false}
          parameterActions={parameterActions}
          topologyRepository={topologyRepository}
          canonicalRepository={canonicalRepository}
          listConfigSets={async () => [{ id: API_SENTINEL_CONFIG_SET_ID, name: "default" }]}
        />
      </TopBarActionsHarness>
    );

    expect(await screen.findByRole("row", { name: new RegExp(API_SENTINEL_PROPERTY) })).toBeInTheDocument();
    expect(screen.getByText("关联参数在当前项目中不可用。")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByText("该参数旧链接已归档")).not.toBeInTheDocument();
    expect(parameterActions).not.toHaveProperty("getParameter");
    expect(topologyRepository).not.toHaveProperty("getSpec");
    expect(topologyRepository.createBindingDraft).not.toHaveBeenCalled();
    expect(listProtectedProjectBindings).toHaveBeenCalledWith("aurora");
  });

  it("resolves an exact deep link before loading its nondefault set and protects a cancelled return", async () => {
    const topologyRepository = createApiBoundaryRepository();
    const getProjectConfigurations = vi.fn().mockResolvedValue({ selected: { bindingId: API_SENTINEL_BINDING.id, projectId: "aurora", configSetId: "other-set" } });
    const canonicalRepository = { ...createTestAppPorts().parameterCatalogRepository,
      listProtectedProjectBindings: vi.fn().mockResolvedValue({ items: [{ ...API_SENTINEL_BINDING, definitionId: "definition" }] }), getProjectConfigurations };
    let decision: boolean | Promise<boolean> = false;
    const returnPath = "/parameters/definitions?definitionId=definition&tab=configurations&configSearch=power";
    const onNavigate = vi.fn(() => { decision = requestSettingsLeave(); });
    render(<TopBarActionsHarness><ParametersPage state={createParametersPageState()} dispatch={vi.fn()} onNavigate={onNavigate}
      search={`?project=aurora&binding=${API_SENTINEL_BINDING.id}&returnTo=${encodeURIComponent(returnPath)}`} runtimeMode="api" canEdit={false}
      topologyRepository={topologyRepository} canonicalRepository={canonicalRepository}
      listConfigSets={async () => [{ id: API_SENTINEL_CONFIG_SET_ID, name: "default" }, { id: "other-set", name: "other" }]} /></TopBarActionsHarness>);
    await waitFor(() => expect(topologyRepository.getTopology).toHaveBeenCalledWith("aurora", "other-set", "current", "effective", { scope: "managed" }));
    const sourceTab = await screen.findByRole("tab", { name: "配置来源" });
    expect(topologyRepository.getTopology).not.toHaveBeenCalledWith(
      "aurora", "other-set", API_SENTINEL_REVISION_ID, "effective", { scope: "managed", logicalNodeId: API_SENTINEL_BINDING.logicalNodeId }
    );
    fireEvent.mouseDown(sourceTab);
    await waitFor(() => expect(topologyRepository.getTopology).toHaveBeenCalledWith(
      "aurora", "other-set", API_SENTINEL_REVISION_ID, "effective", { scope: "managed", logicalNodeId: API_SENTINEL_BINDING.logicalNodeId }
    ));
    expect(getProjectConfigurations).toHaveBeenCalledWith("definition", { selectedBindingId: API_SENTINEL_BINDING.id, hintProjectId: "aurora" });
    const detailClose = await screen.findByRole("button", { name: "关闭参数详情" });
    fireEvent.click(detailClose);
    reportUnsavedParameterWork("test-input", 1);
    fireEvent.click(screen.getByRole("button", { name: "返回参数库" }));
    expect(screen.getByRole("dialog", { name: "放弃未保存的修改？" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    expect(await decision).toBe(false);
    expect(onNavigate).toHaveBeenCalledWith(returnPath);
    resetUnsavedParameterWork();
  });

  it("does not open a hinted Binding when the exact resolution service is unavailable", async () => {
    const topologyRepository = createApiBoundaryRepository();
    render(<TopBarActionsHarness><ParametersPage state={createParametersPageState()} dispatch={vi.fn()} onNavigate={vi.fn()}
      search={`?project=aurora&bindingId=${API_SENTINEL_BINDING.id}&definitionId=definition&configSetId=other-set`} runtimeMode="api"
      topologyRepository={topologyRepository} canonicalRepository={{ ...createTestAppPorts().parameterCatalogRepository, getProjectConfigurations: undefined }} /></TopBarActionsHarness>);
    expect(await screen.findByRole("alert")).toHaveTextContent("该实例不可用");
    expect(topologyRepository.getTopology).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("combines the mature workbench boundary with semantic DTS rows in API mode", async () => {
    const listWorkflowAssignees = vi.fn().mockResolvedValue({
      hardwareCommitters: [{ id: "u-hw", name: "Hardware API" }],
      softwareCommitters: [{ id: "u-sw", name: "Software API" }],
      softwareUsers: [{ id: "u-user", name: "Developer API" }],
    });
    const topologyRepository = createApiBoundaryRepository();
    render(
      <TopBarActionsHarness>
        <ParametersPage
          state={createParametersPageState()}
          dispatch={vi.fn()}
          onNavigate={vi.fn()}
          search=""
          runtimeMode="api"
          canEdit
          parameterActions={{
            ...createParameterActions(),
            listWorkflowAssignees,
          }}
          topologyRepository={topologyRepository}
          listConfigSets={async () => [{ id: API_SENTINEL_CONFIG_SET_ID, name: "default" }]}
        />
      </TopBarActionsHarness>
    );

    await waitFor(() => {
      expect(screen.getByRole("region", { name: "DTS 参数工作台" })).toHaveAttribute(
        "data-revision-id",
        API_SENTINEL_REVISION_ID
      );
    });
    const workspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    expect(within(workspace).getByRole("searchbox", { name: "搜索 DTS 参数" })).toBeInTheDocument();
    // Phase-1 default navigator is module-first; project-primary DTS remains available as DTS 源码.
    expect(within(workspace).getByRole("tree", { name: "业务模块树" })).toBeInTheDocument();
    expect(within(workspace).getByRole("tab", { name: "DTS 源码" })).toBeInTheDocument();
    const semanticRow = await within(workspace).findByRole("row", { name: new RegExp(API_SENTINEL_PROPERTY) });
    expect(within(semanticRow).getByRole("cell", { name: API_SENTINEL_PROPERTY })).toBeInTheDocument();
    expect(within(semanticRow).getByRole("cell", { name: API_SENTINEL_RAW_VALUE })).toBeInTheDocument();
    expect(topologyRepository.getTopology).toHaveBeenCalledExactlyOnceWith(
      "aurora",
      API_SENTINEL_CONFIG_SET_ID,
      "current",
      "effective",
      { scope: "managed" }
    );
    expect(topologyRepository.listBindings).toHaveBeenCalledWith("aurora", API_SENTINEL_REVISION_ID, true);
    expect(screen.queryByRole("button", { name: "导出 Excel" })).not.toBeInTheDocument();
    expect(screen.queryByText("当前 → 推荐", { exact: false })).not.toBeInTheDocument();
    expect(screen.queryByText("推荐值", { exact: false })).not.toBeInTheDocument();
    expect(listWorkflowAssignees).not.toHaveBeenCalled();
  });

  it("fails closed without fabricated topology when API config sets are empty", async () => {
    const topologyRepository = createApiBoundaryRepository();
    render(
      <TopBarActionsHarness>
        <ParametersPage
          state={createParametersPageState()}
          dispatch={vi.fn()}
          onNavigate={vi.fn()}
          search=""
          runtimeMode="api"
          canEdit
          parameterActions={createParameterActions()}
          topologyRepository={topologyRepository}
          listConfigSets={async () => []}
        />
      </TopBarActionsHarness>
    );

    expect(await screen.findByText("该项目尚无参数配置，请联系项目管理员导入 DTS 文件。")).toBeInTheDocument();
    const workspace = screen.getByRole("region", { name: "DTS 参数工作台" });
    expect(screen.queryByRole("region", { name: "项目拓扑工作区" })).not.toBeInTheDocument();
    expect(workspace.getAttribute("data-config-set-id") ?? "").toBe("");
    expect(workspace.getAttribute("data-revision-id") ?? "").toBe("");
    expect(topologyRepository.getTopology).not.toHaveBeenCalled();
    expect(topologyRepository.listBindings).not.toHaveBeenCalled();
    expect(workspace.textContent).not.toMatch(/aurora-default-config|aurora-head|sc8562@6E|<&gpio13 29 0>/);
    expect(workspace).not.toHaveTextContent(API_SENTINEL_PROPERTY);
    expect(workspace).not.toHaveTextContent(API_SENTINEL_RAW_VALUE);
    expect(screen.queryByRole("region", { name: "检索参数表" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "本轮已修改参数区" })).not.toBeInTheDocument();
    expect(screen.queryByText("当前 → 推荐", { exact: false })).not.toBeInTheDocument();
    expect(screen.queryByText("推荐值", { exact: false })).not.toBeInTheDocument();
  });
});

it("shares a single project search index with the controlled table and displays hidden-field hints", () => {
  const createIndex = vi.spyOn(parameterSearch, "createSearchIndex");
  try {
    const parameters = initialState.parameters.map((record) => ({
      ...record,
      explanation: "uniquefixtureexplanation"
    }));
    const state = createParametersPageState({ parameters });
    const props = { dispatch: vi.fn(), onNavigate: vi.fn(), search: "" };
    const page = (nextState: typeof state) => (
      <TopBarActionsHarness><ParametersPage {...props} state={nextState} /></TopBarActionsHarness>
    );
    const { rerender } = render(page(state));
    expect(createIndex).toHaveBeenCalledTimes(1);
    const search = vi.spyOn(createIndex.mock.results[0].value, "search");
    fireEvent.change(screen.getByLabelText("搜索参数名、描述、模块或路径"), {
      target: { value: "uniquefixtureexplanation" }
    });
    expect(screen.getAllByText("命中：说明").length).toBeGreaterThan(0);
    expect(search).toHaveBeenCalledTimes(1);
    expect(createIndex).toHaveBeenCalledTimes(1);

    rerender(page({ ...state, parameters: [...parameters] }));
    expect(createIndex).toHaveBeenCalledTimes(2);
    expect(screen.getAllByText("命中：说明").length).toBeGreaterThan(0);
  } finally {
    createIndex.mockRestore();
  }
});

it("opens the page containing a parameter deep link", () => {
  const record = initialState.parameters.find((item) => item.projectId === initialState.activeProjectId)!;
  const parameters = Array.from({ length: 250 }, (_, index) => ({
    ...record,
    id: `link-${index + 1}`,
    name: `linked_parameter_${index + 1}`
  }));
  render(
    <TopBarActionsHarness>
      <ParametersPage
        state={createParametersPageState({ parameters })}
        dispatch={vi.fn()}
        onNavigate={vi.fn()}
        search="?parameter=link-180"
      />
    </TopBarActionsHarness>
  );
  expect(screen.getByText("第 2 / 3 页")).toBeInTheDocument();
  expect(screen.getByText("linked_parameter_180").closest("tr")).toHaveClass("parameters-table-row-focused");
});
