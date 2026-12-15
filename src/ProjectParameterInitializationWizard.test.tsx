import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { SemanticInitializationSnapshotItem } from "@/domain/parameters/initializationTypes";
import { ProjectParameterInitializationWizard } from "./ProjectParameterInitializationWizard";
import { initialState } from "@/infrastructure/mock/prototypeState";
import { declarationsFor, readStylesheet } from "./test/cssAssertions";

describe("ProjectParameterInitializationWizard", () => {
  it("previews complete private source copies and submits zero-Binding configurations", async () => {
    const configSnapshots = [{ sourceProjectId: "aurora", sourceConfigSetId: "set-a", sourceConfigRevisionId: "rev-a",
      name: "Board sources", ownership: "private" as const, digest: "a".repeat(64), catalogReleaseId: "catalog-a",
      members: [{ fileId: "file-a", fileVersionId: "version-a", checksum: "a".repeat(64), sourceName: "board.dts", format: "dts" as const, sharedVersion: "v2" }] }];
    const submit = vi.fn().mockResolvedValue(undefined);
    const previousLocation = window.location.href;
    window.history.replaceState(null, "", "/parameters?organizationId=operating-org");
    try {
    render(<ProjectParameterInitializationWizard state={initialState} dispatch={vi.fn()} onClose={vi.fn()}
      onPreview={vi.fn().mockResolvedValue([])} onCompletePreview={vi.fn().mockResolvedValue({ items: [], configSnapshots })} onSubmit={submit} />);
    fillProjectInfoAndContinue();
    fireEvent.click(screen.getByLabelText("完整配置独立复制"));
    selectAuroraSourceAndContinue();
    await screen.findByRole("table", { name: "完整配置复制预览" });
    expect(screen.getByText(/board.dts/)).toBeInTheDocument();
    expect(screen.getByText(/固定私有副本/)).toBeInTheDocument();
    const sourceLink = screen.getByRole("link", { name: "board.dts" });
    expect(sourceLink).toHaveAttribute("href", expect.stringContaining("revision=rev-a"));
    expect(sourceLink).toHaveAttribute("href", expect.stringContaining("organizationId=operating-org"));
    expect(sourceLink).toHaveAttribute("href", expect.stringContaining("version=version-a"));
    expect(screen.queryByRole("columnheader", { name: "固定版本" })).not.toBeInTheDocument();
    expect(screen.queryByText("rev-a", { exact: true })).not.toBeInTheDocument();
    expect(screen.getByText("（共享来源 → 项目私有）", { exact: true })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    fireEvent.click(screen.getByRole("button", { name: "确认创建项目" }));
    await waitFor(() => expect(submit).toHaveBeenCalledWith(expect.anything(), [], configSnapshots));
    } finally { window.history.replaceState(null, "", previousLocation); }
  });
  function canonicalSnapshot(
    overrides: Partial<SemanticInitializationSnapshotItem> = {}
  ): SemanticInitializationSnapshotItem {
    return {
      id: "snapshot-aurora-temperature",
      sourceProjectId: "aurora",
      sourceProjectParameterBindingId: "binding-aurora-temperature",
      sourceProjectValueId: "value-aurora-temperature",
      sourceRole: "primary",
      parameterSpecId: "definition-temperature",
      parameterSpecVersionId: "revision-definition-temperature",
      propertyKey: "battery_temp_target_c",
      moduleId: "battery-safety",
      risk: null,
      effectiveValue: 36.5,
      rawValue: "36.5",
      currentValueState: "pending_project_confirmation",
      alternativeSourceBindingIds: [],
      alternativeSourceValueIds: [],
      sourceConfigSetId: "config-aurora",
      sourceConfigRevisionId: "revision-aurora",
      sourceOccurrenceId: "occurrence-aurora",
      sourceName: "power/aurora.dts",
      sourceLocatorLabel: "temp-target @ /battery@0",
      sourceFormat: "dts",
      needsEffectiveValueConfirmation: false,
      ...overrides
    };
  }

  function fillProjectInfoAndContinue() {
    fireEvent.change(screen.getByLabelText("项目名称"), { target: { value: "Zephyr" } });
    fireEvent.change(screen.getByLabelText("项目代号"), { target: { value: "ZEP" } });
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
  }

  function selectAuroraSourceAndContinue() {
    fireEvent.click(screen.getByLabelText(/^Aurora/));
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
  }

  function selectFirstCandidateAndContinue() {
    const table = screen.getByRole("table", { name: "参数库选择表" });
    const firstRowCheckbox = within(table).getAllByRole("checkbox")[1];
    fireEvent.click(firstRowCheckbox);
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
  }

  async function openPagedScope() {
    const snapshots = Array.from({ length: 102 }, (_, index) => canonicalSnapshot({
      id: `snapshot-${index}`,
      propertyKey: `thermal_limit_${index}`,
      sourceOccurrenceId: `occurrence-${index}`,
      sourceProjectParameterBindingId: `binding-${index}`,
      sourceProjectValueId: `value-${index}`
    }));
    const submit = vi.fn().mockResolvedValue(undefined);
    render(<ProjectParameterInitializationWizard state={initialState} dispatch={vi.fn()} onClose={vi.fn()}
      onPreview={vi.fn().mockResolvedValue(snapshots)} onSubmit={submit} />);
    fillProjectInfoAndContinue();
    selectAuroraSourceAndContinue();
    const table = await screen.findByRole("table", { name: "来源参数选择表" });
    expect(table.querySelectorAll("tbody tr")).toHaveLength(100);
    const next = () => fireEvent.click(within(screen.getByRole("navigation", { name: "参数分页" })).getByRole("button", { name: "下一页" }));
    return { snapshots, submit, table, next };
  }

  it("keeps a page-two menu open across multiple filters and returns focus to its trigger on Escape", async () => {
    const { table, next } = await openPagedScope();
    next();
    expect(table.querySelectorAll("tbody tr")).toHaveLength(2);
    const scroller = table.closest<HTMLElement>(".project-init-table")!;
    scroller.scrollTop = 72;
    scroller.scrollLeft = 17;
    const trigger = within(table.querySelector("thead")!).getByRole("button", { name: "筛选参数" });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const menu = within(table).getByRole("group", { name: "参数筛选" });
    const first = within(menu).getByLabelText("thermal_limit_101");
    first.focus();
    fireEvent.click(first);
    expect(first).toHaveFocus();
    expect(table.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(scroller.scrollTop).toBe(0);
    expect(scroller.scrollLeft).toBe(17);
    const second = within(menu).getByLabelText("thermal_limit_1");
    second.focus();
    fireEvent.click(second);
    expect(first).toBeChecked();
    expect(second).toBeChecked();
    expect(table.querySelectorAll("tbody tr")).toHaveLength(2);
    fireEvent.keyDown(second, { key: "Escape" });
    expect(menu).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(screen.queryByRole("dialog", { name: "放弃项目初始化？" })).not.toBeInTheDocument();
  });

  it("pages large snapshots without changing the full filtered selection or submitted binding identities", async () => {
    const { next, snapshots, submit } = await openPagedScope();
    fireEvent.click(screen.getByLabelText("全选来源参数"));
    next();
    expect(screen.getByLabelText("选择 thermal_limit_101")).toBeChecked();
    fireEvent.click(screen.getByLabelText("选择 thermal_limit_100"));
    expect(screen.getByLabelText("全选来源参数")).toBePartiallyChecked();
    fireEvent.change(screen.getByLabelText("搜索参数或来源"), { target: { value: "thermal_limit_101" } });
    expect(screen.getByLabelText("全选来源参数")).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
    expect(screen.getByLabelText("搜索参数或来源")).toHaveFocus();
    expect(screen.getByText("第 1 / 2 页")).toBeInTheDocument();
    expect(screen.getByLabelText("选择 thermal_limit_0")).toBeChecked();
    const footer = within(screen.getByRole("dialog", { name: "新项目参数初始化" }).querySelector("footer")!);
    fireEvent.click(footer.getByRole("button", { name: "下一步" }));
    expect(screen.getByRole("table", { name: "所选参数快照" }).querySelectorAll("tbody tr")).toHaveLength(100);
    next();
    expect(screen.getByText("thermal_limit_101")).toBeInTheDocument();
    expect(screen.queryByText("thermal_limit_100")).not.toBeInTheDocument();
    fireEvent.click(footer.getByRole("button", { name: "确认创建项目" }));
    const expected = snapshots.filter((_, index) => index !== 100);
    await waitFor(() => expect(submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      draft: expect.objectContaining({ selectedParameterIds: expected.map(item => item.sourceProjectParameterBindingId) })
    }), expected));
  });

  it("shows one registration-style step page at a time", () => {
    render(<ProjectParameterInitializationWizard state={initialState} dispatch={vi.fn()} onClose={() => {}} />);

    expect(screen.getByLabelText("项目名称")).toBeInTheDocument();
    expect(screen.getByLabelText("项目代号")).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Aurora/)).not.toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "参数库选择表" })).not.toBeInTheDocument();

    fillProjectInfoAndContinue();

    expect(screen.getByLabelText(/^Aurora/)).toBeInTheDocument();
    expect(screen.queryByLabelText("项目名称")).not.toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "参数库选择表" })).not.toBeInTheDocument();

    selectAuroraSourceAndContinue();

    expect(screen.getByRole("table", { name: "参数库选择表" })).toBeInTheDocument();
    expect(screen.queryByLabelText("项目名称")).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Aurora/)).not.toBeInTheDocument();

    selectFirstCandidateAndContinue();

    expect(screen.getByRole("region", { name: "初始化快照预览" })).toBeInTheDocument();
    expect(screen.getByLabelText("备注")).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "参数库选择表" })).not.toBeInTheDocument();
  });

  it("validates the current step before continuing", () => {
    render(<ProjectParameterInitializationWizard state={initialState} dispatch={vi.fn()} onClose={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: "下一步" }));

    expect(screen.getByText("请先填写项目名称和项目代号。")).toBeInTheDocument();
    expect(screen.getByLabelText("项目名称")).toBeInTheDocument();
  });

  it("requires a primary source when multiple source projects are selected", () => {
    const dispatch = vi.fn();
    render(<ProjectParameterInitializationWizard state={initialState} dispatch={dispatch} onClose={() => {}} />);

    fillProjectInfoAndContinue();
    fireEvent.click(screen.getByLabelText(/^Aurora/));
    fireEvent.click(screen.getByLabelText(/^Nebula/));
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));

    expect(screen.getByText("请先选择主来源项目。")).toBeInTheDocument();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("allows creating a project when no source projects exist", () => {
    const dispatch = vi.fn();
    const emptyProjectState = {
      ...initialState,
      configDraft: {
        ...initialState.configDraft,
        projects: []
      }
    };

    render(<ProjectParameterInitializationWizard state={emptyProjectState} dispatch={dispatch} onClose={() => {}} />);

    fillProjectInfoAndContinue();

    expect(screen.getByText("当前平台还没有项目，可直接创建空项目。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));

    expect(screen.getByRole("table", { name: "参数库选择表" })).toBeInTheDocument();
    expect(screen.getByText(/个参数库条目可选/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    fireEvent.click(screen.getByRole("button", { name: "确认创建项目" }));

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "CREATE_PROJECT_FROM_SELECTION",
        draft: expect.objectContaining({
          projectName: "Zephyr",
          projectCode: "ZEP",
          sourceProjectIds: [],
          primarySourceProjectId: "",
          selectedParameterIds: []
        })
      })
    );
  });

  it("allows starting from empty when source projects exist", () => {
    const dispatch = vi.fn();
    render(<ProjectParameterInitializationWizard state={initialState} dispatch={dispatch} onClose={() => {}} />);

    fillProjectInfoAndContinue();
    fireEvent.click(screen.getByLabelText(/^从零开始/));
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    fireEvent.click(screen.getByRole("button", { name: "确认创建项目" }));

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "CREATE_PROJECT_FROM_SELECTION",
        draft: expect.objectContaining({
          projectName: "Zephyr",
          projectCode: "ZEP",
          sourceProjectIds: [],
          primarySourceProjectId: "",
          selectedParameterIds: []
        })
      })
    );
  });

  it("requires choosing a source or starting from empty when projects exist", () => {
    render(<ProjectParameterInitializationWizard state={initialState} dispatch={vi.fn()} onClose={() => {}} />);

    fillProjectInfoAndContinue();
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));

    expect(screen.getByText("请选择至少一个来源项目，或选择从零开始。")).toBeInTheDocument();
  });

  it("shows candidates when runtime parameters exist but configDraft parameterLibrary is empty", () => {
    const auroraRecord = initialState.parameters.find((parameter) => parameter.projectId === "aurora");
    expect(auroraRecord).toBeTruthy();

    const hydratedState = {
      ...initialState,
      configDraft: {
        ...initialState.configDraft,
        parameterLibrary: []
      },
      parameters: initialState.parameters
    };

    render(<ProjectParameterInitializationWizard state={hydratedState} dispatch={vi.fn()} onClose={() => {}} />);

    fillProjectInfoAndContinue();
    fireEvent.click(screen.getByLabelText(/^Aurora/));
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));

    expect(screen.getByText(/12 个参数库条目可选/)).toBeInTheDocument();
    expect(screen.getByText("battery_temp_target_c")).toBeInTheDocument();
  });

  it("previews canonical candidates and submits the exact source value snapshot", async () => {
    const snapshot = canonicalSnapshot();
    const onPreview = vi.fn().mockResolvedValue([snapshot]);
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    render(
      <ProjectParameterInitializationWizard
        state={initialState}
        dispatch={vi.fn()}
        onClose={onClose}
        onPreview={onPreview}
        onSubmit={onSubmit}
      />
    );

    fillProjectInfoAndContinue();
    fireEvent.click(screen.getByLabelText(/^Aurora/));
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));

    await waitFor(() => {
      expect(onPreview).toHaveBeenCalledWith({
        projectId: "zep",
        primarySourceProjectId: "aurora",
        supplementSourceProjectIds: []
      });
    });
    expect(screen.getByRole("table", { name: "来源参数选择表" })).toBeInTheDocument();
    expect(screen.getByText("battery_temp_target_c")).toBeInTheDocument();
    expect(screen.getByText(/power\/aurora\.dts/)).toBeInTheDocument();
    expect(screen.getByText(/temp-target @ \/battery@0/)).toBeInTheDocument();
    expect(screen.getByText("未评估")).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("选择 battery_temp_target_c"));
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    fireEvent.click(screen.getByRole("button", { name: "确认创建项目" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "CREATE_PROJECT_FROM_SELECTION",
        draft: expect.objectContaining({
          projectCode: "ZEP",
          selectedParameterIds: ["binding-aurora-temperature"]
        })
      }),
      [snapshot]
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps same-definition values independent across sources and labels their canonical files", async () => {
    const primary = canonicalSnapshot({
      alternativeSourceBindingIds: ["binding-nebula-temperature"],
      alternativeSourceValueIds: ["value-nebula-temperature"]
    });
    const supplement = canonicalSnapshot({
      id: "snapshot-nebula-temperature",
      sourceProjectId: "nebula",
      sourceProjectParameterBindingId: "binding-nebula-temperature",
      sourceProjectValueId: "value-nebula-temperature",
      sourceRole: "supplement",
      rawValue: "48",
      sourceConfigSetId: "config-nebula",
      sourceConfigRevisionId: "revision-nebula",
      sourceOccurrenceId: "occurrence-nebula",
      sourceName: "power/nebula.dts",
      sourceLocatorLabel: "temp-target @ /battery@1",
      alternativeSourceBindingIds: ["binding-aurora-temperature"],
      alternativeSourceValueIds: ["value-aurora-temperature"]
    });
    const onPreview = vi.fn().mockResolvedValue([primary, supplement]);

    render(
      <ProjectParameterInitializationWizard
        state={initialState}
        dispatch={vi.fn()}
        onClose={vi.fn()}
        onPreview={onPreview}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
      />
    );

    fillProjectInfoAndContinue();
    fireEvent.click(screen.getByLabelText(/^Aurora/));
    fireEvent.click(screen.getByLabelText(/^Nebula/));
    fireEvent.click(screen.getByLabelText("设 Aurora 量产平台 为主来源"));
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));

    await waitFor(() => expect(screen.getAllByText("battery_temp_target_c")).toHaveLength(2));
    expect(screen.getAllByText(/多来源同定义：1 个独立来源值待确认；来源配置集保持独立。/)).toHaveLength(2);
    expect(screen.getByText(/power\/aurora\.dts/)).toBeInTheDocument();
    expect(screen.getByText(/power\/nebula\.dts/)).toBeInTheDocument();
    expect(screen.getByText(/temp-target @ \/battery@1/)).toBeInTheDocument();
  });

  it("searches readable canonical names and source instances, then reviews exact selected values", async () => {
    const snapshot = canonicalSnapshot({ displayName: "电池目标温度" });
    render(<ProjectParameterInitializationWizard state={initialState} dispatch={vi.fn()} onClose={vi.fn()}
      onPreview={vi.fn().mockResolvedValue([snapshot, canonicalSnapshot({ id: "second", sourceProjectParameterBindingId: "second-binding", sourceLocatorLabel: "temp-target @ /battery@1" })])}
      onSubmit={vi.fn()} />);
    fillProjectInfoAndContinue();
    selectAuroraSourceAndContinue();
    const table = await screen.findByRole("table", { name: "来源参数选择表" });
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索参数或来源" }), { target: { value: "电池目标温度" } });
    expect(within(table).getAllByRole("row")).toHaveLength(2);
    fireEvent.click(screen.getByLabelText("选择 电池目标温度"));
    fireEvent.click(screen.getByRole("button", { name: "查看 电池目标温度 详情" }));
    const detail = screen.getByRole("complementary", { name: "参数详情" });
    expect(detail).toHaveFocus();
    expect(within(table).getAllByRole("columnheader")).toHaveLength(6);
    expect(within(table).queryByRole("columnheader", { name: /^来源/ })).not.toBeInTheDocument();
    expect(within(table).getByLabelText("选择 电池目标温度")).toBeEnabled();
    expect(within(table).getByRole("button", { name: "查看 电池目标温度 详情" })).toBeVisible();
    expect(within(detail).queryByText("范围")).not.toBeInTheDocument();
    expect(within(detail).getByText("定义标识")).not.toBeVisible();
    fireEvent.click(within(detail).getByText("技术信息"));
    expect(within(detail).getByText("定义标识")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    const review = screen.getByRole("table", { name: "所选参数快照" });
    expect(review).toHaveTextContent("电池目标温度");
    expect(review).toHaveTextContent("36.5");
    expect(review).toHaveTextContent("power/aurora.dts");
    expect(review).toHaveTextContent("temp-target @ /battery@0");
    expect(review).not.toHaveTextContent("/battery@1");
  });

  it("presents typed DTS boolean presence while keeping unknown empty values unconfirmed", async () => {
    render(<ProjectParameterInitializationWizard state={initialState} dispatch={vi.fn()} onClose={vi.fn()}
      onPreview={vi.fn().mockResolvedValue([
        canonicalSnapshot({ propertyKey: "enabled", rawValue: "", effectiveValue: { kind: "boolean", present: true } }),
        canonicalSnapshot({ sourceProjectParameterBindingId: "unknown", propertyKey: "unknown", rawValue: "", effectiveValue: null, needsEffectiveValueConfirmation: true })
      ])} onSubmit={vi.fn()} />);
    fillProjectInfoAndContinue();
    selectAuroraSourceAndContinue();
    const table = await screen.findByRole("table", { name: "来源参数选择表" });
    expect(within(table).getByText("属性存在")).toBeInTheDocument();
    expect(within(table).getByText("需确认")).toBeInTheDocument();
  });

  it("does not fall back to the legacy parameter library when canonical preview is empty", async () => {
    const onPreview = vi.fn().mockResolvedValue([]);

    render(
      <ProjectParameterInitializationWizard
        state={initialState}
        dispatch={vi.fn()}
        onClose={vi.fn()}
        onPreview={onPreview}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
      />
    );

    fillProjectInfoAndContinue();
    fireEvent.click(screen.getByLabelText(/^Aurora/));
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));

    await waitFor(() => expect(screen.getByText("当前来源没有可用的来源参数。")).toBeInTheDocument());
    expect(screen.queryByText("battery_temp_target_c")).not.toBeInTheDocument();
    expect(screen.queryByText("参数库暂不可用。")).not.toBeInTheDocument();
  });

  it("rejects a JSON canonical candidate without an exact config revision", async () => {
    const onPreview = vi.fn().mockResolvedValue([
      canonicalSnapshot({
        sourceFormat: "json",
        sourceConfigRevisionId: undefined,
        sourceName: "settings.json",
        sourceLocatorLabel: "/battery/temp-target"
      })
    ]);

    render(
      <ProjectParameterInitializationWizard
        state={initialState}
        dispatch={vi.fn()}
        onClose={vi.fn()}
        onPreview={onPreview}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
      />
    );

    fillProjectInfoAndContinue();
    fireEvent.click(screen.getByLabelText(/^Aurora/));
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));

    await waitFor(() => {
      expect(screen.getByText("来源快照缺少精确来源固定、文件或定位信息，已停止加载。")).toBeInTheDocument();
    });
    expect(screen.queryByRole("table", { name: "来源参数选择表" })).not.toBeInTheDocument();
  });

  it("locks source choices while canonical preview is pending", async () => {
    const snapshot = canonicalSnapshot();
    let resolvePreview: ((snapshots: SemanticInitializationSnapshotItem[]) => void) | undefined;
    const onPreview = vi.fn(() => new Promise<SemanticInitializationSnapshotItem[]>((resolve) => {
      resolvePreview = resolve;
    }));

    render(
      <ProjectParameterInitializationWizard
        state={initialState}
        dispatch={vi.fn()}
        onClose={vi.fn()}
        onPreview={onPreview}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
      />
    );

    fillProjectInfoAndContinue();
    const auroraSource = screen.getByLabelText(/^Aurora/);
    const nebulaSource = screen.getByLabelText(/^Nebula/);
    fireEvent.click(auroraSource);
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));

    await waitFor(() => {
      expect(onPreview).toHaveBeenCalledWith({
        projectId: "zep",
        primarySourceProjectId: "aurora",
        supplementSourceProjectIds: []
      });
      expect(screen.getByRole("button", { name: "加载中…" })).toBeDisabled();
    });

    const search = screen.getByLabelText("搜索来源项目");
    const primarySource = screen.getByLabelText("设 Aurora 量产平台 为主来源");
    expect(auroraSource).toBeDisabled();
    expect(nebulaSource).toBeDisabled();
    expect(primarySource).toBeDisabled();
    expect(search).toBeDisabled();

    fireEvent.click(nebulaSource);
    fireEvent.click(primarySource);
    fireEvent.change(search, { target: { value: "Nebula" } });
    expect(auroraSource).toBeChecked();
    expect(nebulaSource).not.toBeChecked();
    expect(primarySource).toBeChecked();
    expect(search).toHaveValue("");
    expect(onPreview).toHaveBeenCalledTimes(1);

    resolvePreview?.([snapshot]);
    await waitFor(() => {
      expect(screen.getByRole("table", { name: "来源参数选择表" })).toBeInTheDocument();
    });
  });

  it("creates an empty project without loading source snapshots or requesting review", async () => {
    const emptyProjectState = {
      ...initialState,
      configDraft: {
        ...initialState.configDraft,
        projects: []
      }
    };
    const onPreview = vi.fn().mockResolvedValue([]);
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    render(
      <ProjectParameterInitializationWizard
        state={emptyProjectState}
        dispatch={vi.fn()}
        onClose={onClose}
        onPreview={onPreview}
        onSubmit={onSubmit}
      />
    );

    fillProjectInfoAndContinue();
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));

    expect(onPreview).not.toHaveBeenCalled();
    expect(screen.getByText("第 3 步 / 共 3 步")).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "来源参数选择表" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "上一步" }));
    expect(screen.getByText("当前平台还没有项目，可直接创建空项目。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    fireEvent.click(screen.getByRole("button", { name: "确认创建项目" }));

    expect(screen.queryByText(/提交审阅|审核通过/)).not.toBeInTheDocument();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      type: "CREATE_PROJECT_FROM_SELECTION", draft: expect.objectContaining({ sourceProjectIds: [], selectedParameterIds: [] })
    }), []));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("retains the confirmed selection and notes on failure without silently creating an empty project", async () => {
    const onSubmit = vi.fn().mockRejectedValueOnce(new Error("来源配置已更新，请重新预览。")).mockResolvedValue(undefined);
    const onClose = vi.fn(), dispatch = vi.fn();
    const snapshot = canonicalSnapshot();
    render(<ProjectParameterInitializationWizard state={initialState} dispatch={dispatch} onClose={onClose}
      onPreview={vi.fn().mockResolvedValue([snapshot])} onSubmit={onSubmit} />);
    fillProjectInfoAndContinue();
    selectAuroraSourceAndContinue();
    fireEvent.click(await screen.findByLabelText("选择 battery_temp_target_c"));
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    fireEvent.change(screen.getByLabelText("备注"), { target: { value: "source audit" } });
    fireEvent.click(screen.getByRole("button", { name: "确认创建项目" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("来源配置已更新，请重新预览。");
    expect(screen.getByLabelText("备注")).toHaveValue("source audit");
    expect(onClose).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      draft: expect.objectContaining({ notes: "source audit", sourceProjectIds: ["aurora"] })
    }), [snapshot]);
    fireEvent.click(screen.getByRole("button", { name: "上一步" }));
    expect(screen.getByLabelText("选择 battery_temp_target_c")).toBeChecked();
  });

  it("keeps the wizard open and disables controls while API submit is pending", async () => {
    const snapshot = canonicalSnapshot();
    const onPreview = vi.fn().mockResolvedValue([snapshot]);
    let resolveSubmit: (() => void) | undefined;
    const onSubmit = vi.fn(() => new Promise<void>((resolve) => {
      resolveSubmit = resolve;
    }));
    const onClose = vi.fn();

    render(
      <ProjectParameterInitializationWizard
        state={initialState}
        dispatch={vi.fn()}
        onClose={onClose}
        onPreview={onPreview}
        onSubmit={onSubmit}
      />
    );

    fillProjectInfoAndContinue();
    fireEvent.click(screen.getByLabelText(/^Aurora/));
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    await waitFor(() => expect(screen.getByLabelText("选择 battery_temp_target_c")).toBeInTheDocument());
    fireEvent.click(screen.getByLabelText("选择 battery_temp_target_c"));
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    fireEvent.click(screen.getByRole("button", { name: "确认创建项目" }));

    expect(screen.getByRole("button", { name: "创建中…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "上一步" })).toBeDisabled();
    expect(onClose).not.toHaveBeenCalled();
    resolveSubmit?.();
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("creates a project with the selected parameters", () => {
    const dispatch = vi.fn();
    render(<ProjectParameterInitializationWizard state={initialState} dispatch={dispatch} onClose={() => {}} />);

    fillProjectInfoAndContinue();
    fireEvent.click(screen.getByLabelText(/^Aurora/));
    fireEvent.click(screen.getByLabelText("设 Aurora 量产平台 为主来源"));
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    fireEvent.click(screen.getByRole("button", { name: "筛选模块" }));
    fireEvent.click(within(screen.getByRole("group", { name: "模块筛选" })).getByLabelText(/Battery Safety/));
    fireEvent.click(screen.getByRole("button", { name: "筛选风险" }));
    fireEvent.click(within(screen.getByRole("group", { name: "风险筛选" })).getByLabelText("中"));

    fireEvent.click(screen.getByLabelText("选择 battery_temp_target_c"));
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    fireEvent.click(screen.getByRole("button", { name: "确认创建项目" }));

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "CREATE_PROJECT_FROM_SELECTION",
        draft: expect.objectContaining({
          projectName: "Zephyr",
          projectCode: "ZEP",
          primarySourceProjectId: "aurora",
          selectedParameterIds: expect.any(Array)
        })
      })
    );
  });

  it("preserves selected parameters that are hidden by later filters", () => {
    const dispatch = vi.fn();
    render(<ProjectParameterInitializationWizard state={initialState} dispatch={dispatch} onClose={() => {}} />);

    fillProjectInfoAndContinue();
    fireEvent.click(screen.getByLabelText(/^Aurora/));
    fireEvent.click(screen.getByLabelText("设 Aurora 量产平台 为主来源"));
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));

    fireEvent.click(screen.getByLabelText("选择 battery_temp_target_c"));
    fireEvent.click(screen.getByRole("button", { name: "筛选模块" }));
    fireEvent.click(within(screen.getByRole("group", { name: "模块筛选" })).getByLabelText(/Charging Policy/));
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    fireEvent.click(screen.getByRole("button", { name: "确认创建项目" }));

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "CREATE_PROJECT_FROM_SELECTION",
        draft: expect.objectContaining({
          selectedParameterIds: expect.arrayContaining(["battery-temp-target"])
        })
      })
    );
  });

  it("closes the wizard from Escape and backdrop clicks", () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <ProjectParameterInitializationWizard state={initialState} dispatch={vi.fn()} onClose={onClose} />
    );

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    onClose.mockClear();
    rerender(<ProjectParameterInitializationWizard state={initialState} dispatch={vi.fn()} onClose={onClose} />);
    // The shared modal contract dismisses only when press and release both land on the backdrop.
    const backdrop = screen.getByRole("dialog").parentElement!;
    fireEvent.pointerDown(backdrop);
    fireEvent.pointerUp(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("guards Escape with a discard confirmation once any field is filled", async () => {
    const onClose = vi.fn();
    render(<ProjectParameterInitializationWizard state={initialState} dispatch={vi.fn()} onClose={onClose} />);

    fireEvent.change(screen.getByLabelText(/项目名称/), { target: { value: "Halo 台架" } });
    fireEvent.keyDown(window, { key: "Escape" });

    expect(onClose).not.toHaveBeenCalled();
    const confirmDialog = screen.getByRole("dialog", { name: "放弃项目初始化？" });
    expect(confirmDialog).toHaveTextContent(/尚未提交，关闭向导后将全部丢失/);

    fireEvent.click(within(confirmDialog).getByRole("button", { name: "继续填写" }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/项目名称/)).toHaveValue("Halo 台架");

    // Backdrop dismissal is a paired pointer-down/up on the ModalDialog backdrop
    // (a mousedown on the card itself must not trigger the guard).
    const backdrop = document.querySelector(".modal-backdrop");
    expect(backdrop).not.toBeNull();
    fireEvent.pointerDown(backdrop as Element);
    fireEvent.pointerUp(backdrop as Element);
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "放弃项目初始化？" })).getByRole("button", { name: "放弃并关闭" })
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("integrates module and risk filters into the parameter table headers", () => {
    render(<ProjectParameterInitializationWizard state={initialState} dispatch={vi.fn()} onClose={() => {}} />);

    fillProjectInfoAndContinue();
    selectAuroraSourceAndContinue();

    expect(screen.queryByText("不选择模块时默认包含全部模块。")).not.toBeInTheDocument();
    expect(screen.queryByText("不选择风险等级时默认包含全部等级。")).not.toBeInTheDocument();

    const table = screen.getByRole("table", { name: "参数库选择表" });
    const moduleHeader = within(table).getByRole("columnheader", { name: /模块/ });
    const riskHeader = within(table).getByRole("columnheader", { name: /风险/ });
    expect(within(moduleHeader).getByRole("button", { name: "筛选模块" })).toHaveAttribute("aria-expanded", "false");
    expect(within(riskHeader).getByRole("button", { name: "筛选风险" })).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(within(moduleHeader).getByRole("button", { name: "筛选模块" }));
    const moduleMenu = screen.getByRole("group", { name: "模块筛选" });
    expect(within(moduleMenu).getByLabelText("Battery Safety")).toBeInTheDocument();
    fireEvent.click(within(moduleMenu).getByLabelText("Battery Safety"));

    expect(within(table).getByText("battery_temp_target_c")).toBeInTheDocument();
    expect(within(table).queryByText("fast_charge_current_limit_ma")).not.toBeInTheDocument();
    expect(within(moduleHeader).getByRole("button", { name: "筛选模块" })).toHaveClass("active");

    fireEvent.click(within(riskHeader).getByRole("button", { name: "筛选风险" }));
    const riskMenu = screen.getByRole("group", { name: "风险筛选" });
    fireEvent.click(within(riskMenu).getByLabelText("高"));

    expect(within(table).queryByText("battery_temp_target_c")).not.toBeInTheDocument();
    expect(within(table).getByText(/没有匹配的参数，请调整搜索或清除筛选/)).toBeInTheDocument();
  });

  it("supports header filters on every initialization candidate data column", () => {
    render(<ProjectParameterInitializationWizard state={initialState} dispatch={vi.fn()} onClose={() => {}} />);

    fillProjectInfoAndContinue();
    selectAuroraSourceAndContinue();

    const table = screen.getByRole("table", { name: "参数库选择表" });
    const checks: Array<[string, string, string]> = [
      ["参数", "筛选参数", "battery_temp_target_c"],
      ["模块", "筛选模块", "Battery Safety"],
      ["风险", "筛选风险", "中"],
      ["推荐值", "筛选推荐值", "35"],
      ["来源", "筛选来源", "Aurora 量产平台 (主来源)"]
    ];

    for (const [headerName, buttonName, optionName] of checks) {
      const header = within(table).getByRole("columnheader", { name: new RegExp(headerName) });
      fireEvent.click(within(header).getByRole("button", { name: buttonName }));
      expect(within(header).getByRole("checkbox", { name: optionName })).toBeInTheDocument();
      fireEvent.click(within(header).getByRole("button", { name: buttonName }));
    }

    const valueHeader = within(table).getByRole("columnheader", { name: /推荐值/ });
    fireEvent.click(within(valueHeader).getByRole("button", { name: "筛选推荐值" }));
    fireEvent.click(within(valueHeader).getByRole("checkbox", { name: "35" }));

    expect(within(table).getByText("battery_temp_target_c")).toBeInTheDocument();
    expect(within(table).queryByText("fast_charge_current_limit_ma")).not.toBeInTheDocument();
  });

  it("collapses an open table filter when clicking outside it", () => {
    render(<ProjectParameterInitializationWizard state={initialState} dispatch={vi.fn()} onClose={() => {}} />);

    fillProjectInfoAndContinue();
    selectAuroraSourceAndContinue();

    fireEvent.click(screen.getByRole("button", { name: "筛选风险" }));
    const riskMenu = screen.getByRole("group", { name: "风险筛选" });
    expect(riskMenu).toBeInTheDocument();

    fireEvent.mouseDown(within(riskMenu).getByLabelText("中"));
    expect(screen.getByRole("group", { name: "风险筛选" })).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByText(/12 个参数库条目可选/));
    expect(screen.queryByRole("group", { name: "风险筛选" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "筛选风险" })).toHaveAttribute("aria-expanded", "false");
  });

  it("styles table filter menus as compact floating panels", () => {
    const styles = readStylesheet("src/styles.css");
    const menuRule = declarationsFor(readStylesheet("src/components/common/select-control.css"), ".parameters-column-filter__menu");
    const menuHeadRule = declarationsFor(styles, ".parameters-column-filter__menu-head");
    const optionLabelRule = declarationsFor(styles, ".parameters-column-filter__options label");

    expect(menuRule.background).toContain("var(--surface)");
    expect(menuRule["border-radius"]).toBe("var(--radius-md)");
    expect(menuHeadRule["padding-bottom"]).toBe("var(--space-2)");
    expect(optionLabelRule["border-radius"]).toBe("var(--radius-sm)");
    expect(optionLabelRule.padding).toBe("var(--space-1-5) var(--space-2)");
    expect(declarationsFor(styles, ":root")["--space-1-5"]).toBe("6px");
  });

  it("keeps the initialization parameter table columns readable", () => {
    render(<ProjectParameterInitializationWizard state={initialState} dispatch={vi.fn()} onClose={() => {}} />);

    fillProjectInfoAndContinue();
    selectAuroraSourceAndContinue();

    const table = screen.getByRole("table", { name: "参数库选择表" });
    const columns = table.querySelectorAll("colgroup col");

    expect(columns).toHaveLength(7);
    expect(columns[0]).toHaveClass("project-init-col-select");
    expect(columns[1]).toHaveClass("project-init-col-parameter");
    expect(columns[2]).toHaveClass("project-init-col-module");
    expect(columns[3]).toHaveClass("project-init-col-risk");
    expect(columns[4]).toHaveClass("project-init-col-value");
    expect(columns[5]).toHaveClass("project-init-col-source");
    expect(columns[6]).toHaveClass("project-init-col-detail");

    const firstParameterCell = within(table).getByText("fast_charge_current_limit_ma").closest("td");
    const firstParameterRow = firstParameterCell?.closest("tr");
    expect(firstParameterRow).not.toBeNull();
    const firstSourceCell = within(firstParameterRow as HTMLElement).getByText(/Aurora 量产平台/).closest("td");
    expect(firstParameterCell).toHaveClass("project-init-table__parameter");
    expect(firstSourceCell).toHaveClass("project-init-table__source");
  });

  it("shows parameter details from a candidate row", () => {
    render(<ProjectParameterInitializationWizard state={initialState} dispatch={vi.fn()} onClose={() => {}} />);

    fillProjectInfoAndContinue();
    selectAuroraSourceAndContinue();

    const table = screen.getByRole("table", { name: "参数库选择表" });
    const columns = table.querySelectorAll("colgroup col");
    expect(columns).toHaveLength(7);
    expect(columns[6]).toHaveClass("project-init-col-detail");

    fireEvent.click(within(table).getByRole("button", { name: "查看 fast_charge_current_limit_ma 详情" }));

    const detailPanel = screen.getByRole("complementary", { name: "参数详情" });
    expect(detailPanel).toHaveTextContent("fast_charge_current_limit_ma");
    expect(detailPanel).toHaveTextContent("Charging Policy");
    expect(detailPanel).toHaveTextContent("高");
    expect(detailPanel).toHaveTextContent("3200 mA");
    expect(detailPanel).toHaveTextContent("2500 - 4500 mA");
    expect(detailPanel).toHaveTextContent("Aurora 量产平台");
    expect(detailPanel).toHaveTextContent("限制快充阶段的最大充电电流。");
    expect(detailPanel).toHaveTextContent("YAML: power.charge.fast_current_limit_ma: number");

    fireEvent.click(screen.getByRole("button", { name: "关闭参数详情" }));
    expect(screen.queryByRole("complementary", { name: "参数详情" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "查看 fast_charge_current_limit_ma 详情" })).toHaveFocus();
  });

  it("keeps footer actions in a stable bottom action bar", () => {
    render(<ProjectParameterInitializationWizard state={initialState} dispatch={vi.fn()} onClose={vi.fn()} />);
    const next = screen.getByRole("button", { name: "下一步" });
    expect(next).toHaveClass("we-ant-btn-primary");
    expect(next).toHaveAttribute("data-primary-action", "true");
    expect(next).toHaveAttribute("type", "button");
    expect(next.closest("footer")).toHaveClass("project-init-footer");
    expect(screen.getByRole("button", { name: "取消" })).toHaveAttribute("data-variant", "outline");
    // Also retain the shared geometry checks for legacy actions.
    const styles = readStylesheet("src/styles.css");
    const baseButtonRule = declarationsFor(styles, ".button");
    const baseSubtleRule = declarationsFor(styles, ".button.subtle");
    const basePrimaryRule = declarationsFor(styles, ".button.primary");
    expect(baseButtonRule["border-radius"]).toBe("var(--radius-md)");
    expect(baseSubtleRule.background).toBe("var(--surface)");
    expect(basePrimaryRule.color).toBe("var(--primary-foreground)");
    expect(basePrimaryRule.background).toBe("var(--primary)");
  });

  it("allows selecting parameters from the library when starting from empty", () => {
    const dispatch = vi.fn();
    render(<ProjectParameterInitializationWizard state={initialState} dispatch={dispatch} onClose={() => {}} />);

    fillProjectInfoAndContinue();
    fireEvent.click(screen.getByLabelText(/^从零开始/));
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));

    expect(screen.getByText(/个参数库条目可选/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("选择 battery_temp_target_c"));
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    fireEvent.click(screen.getByRole("button", { name: "确认创建项目" }));

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "CREATE_PROJECT_FROM_SELECTION",
        draft: expect.objectContaining({
          sourceProjectIds: [],
          selectedParameterIds: expect.arrayContaining(["battery-temp-target"])
        })
      })
    );
  });

  it("presents the scope step as a full-width stacked layout for the parameter table", () => {
    render(<ProjectParameterInitializationWizard state={initialState} dispatch={vi.fn()} onClose={() => {}} />);

    fillProjectInfoAndContinue();
    selectAuroraSourceAndContinue();

    const scopeStepPanel = screen.getByLabelText("参数范围").closest(".project-init-step-panel");
    expect(scopeStepPanel).toHaveClass("project-init-step-panel--scope");
    expect(scopeStepPanel?.querySelector(".project-init-step-copy:not(.project-init-step-copy--scope)")).toBeNull();
    expect(screen.getByRole("heading", { name: "从参数库选择项目参数" }).closest(".project-init-step-copy--scope")).toBeTruthy();
    expect(screen.getByText(/12 个参数库条目可选/)).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "参数库选择表" })).toBeInTheDocument();
  });

  it("filters source projects with search when many projects exist", () => {
    const manyProjectsState = {
      ...initialState,
      configDraft: {
        ...initialState.configDraft,
        projects: [
          ...initialState.configDraft.projects,
          ...Array.from({ length: 18 }, (_, index) => ({
            id: `bench-project-${index}`,
            name: `Bench Project ${index}`,
            code: `BP-${index}`
          }))
        ]
      }
    };

    render(<ProjectParameterInitializationWizard state={manyProjectsState} dispatch={vi.fn()} onClose={() => {}} />);

    fillProjectInfoAndContinue();

    expect(screen.getByText(/共 21 个项目/)).toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索来源项目" }), { target: { value: "Bench Project 17" } });
    expect(screen.getByText(/显示 1 \/ 21 个项目/)).toBeInTheDocument();
    expect(screen.getByLabelText("Bench Project 17")).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Aurora/)).not.toBeInTheDocument();
  });

  it("presents the source step as a searchable compact project table", () => {
    render(<ProjectParameterInitializationWizard state={initialState} dispatch={vi.fn()} onClose={() => {}} />);

    fillProjectInfoAndContinue();

    const sourceStepPanel = screen.getByLabelText("来源项目").closest(".project-init-step-panel");
    expect(sourceStepPanel).toHaveClass("project-init-step-panel--source");
    expect(sourceStepPanel?.querySelector(".project-init-step-copy:not(.project-init-step-copy--source)")).toBeNull();
    expect(screen.getByRole("heading", { name: "选择来源项目" }).closest(".project-init-step-copy--source")).toBeTruthy();
    expect(screen.getByRole("table", { name: "可选来源项目" })).toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: "搜索来源项目" })).toBeInTheDocument();
  });

  it("presents the project information step as a focused two-column form card", () => {
    render(<ProjectParameterInitializationWizard state={initialState} dispatch={vi.fn()} onClose={() => {}} />);

    const projectInfoRegion = screen.getByLabelText("项目信息");
    expect(projectInfoRegion).toHaveClass("project-init-form-card");
    expect(projectInfoRegion.closest(".project-init-step-panel")).toHaveClass("project-init-step-panel--project");
    expect(projectInfoRegion.querySelector(".project-init-form-card__fields")).toBeInTheDocument();
  });
});
