import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ParameterReviewPage } from "./ParameterReviewPage";
import { TopBarActionsContext } from "@/components/layout";
import { initialState } from "@/infrastructure/mock/prototypeState";
import type { PrototypeState } from "@/domain/prototype/types";
import type { ParameterPageActions } from "@/app/routes";
import type { AppRuntime } from "@/app/appRuntime";

vi.mock("@/application/parameters/parameterFileRuntime", () => ({
  resolveParameterFileRepository: () => ({ listSourceRevisionRequests: async () => [] })
}));

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

function hardwareCommitterState(): PrototypeState {
  return { ...initialState, activeRoleId: "hardware-committer" };
}

function renderReview(state: PrototypeState, parameterActions?: ParameterPageActions) {
  const dispatch = vi.fn();
  render(
    <TopBarActionsContext.Provider value={{ setActions: () => {}, setLeadingActions: () => {} }}>
      <ParameterReviewPage
        state={state}
        dispatch={dispatch}
        onNavigate={() => {}}
        search=""
        {...(parameterActions ? { parameterActions } : {})}
      />
    </TopBarActionsContext.Provider>
  );
  return { dispatch };
}

function pendingHardwareReviewIds(state: PrototypeState) {
  return state.changeRequests
    .filter((request) => request.status === "硬件Committer检视" || request.status === "待审阅")
    .map((request) => request.id);
}

describe("ParameterReviewPage deep link", () => {
  it("loads terminal legacy links through project-scoped calls without enabling legacy review", async () => {
    const state = hardwareCommitterState();
    const legacy = { ...state.changeRequests[0], id: "loaded-terminal", status: "已合入" as const };
    const listChangeRequests = vi.fn().mockResolvedValue([legacy]);
    const listSubmissionRounds = vi.fn().mockResolvedValue([]);
    const reviewChange = vi.fn();
    const getProjectValueChangeSourceDiff = vi.fn();
    const runtime = {
      parameterRepository: { listChangeRequests, listSubmissionRounds, reviewChange },
      parameterCatalogRepository: {
        listProjectValueChangeRequests: vi.fn().mockResolvedValue({ items: [] }),
        getProjectValueChangeSourceDiff,
        reviewProjectValueChangeRequest: vi.fn()
      }
    } as unknown as AppRuntime;
    window.history.replaceState(null, "", `/parameter-review?project=aurora&request=${legacy.id}`);
    render(<TopBarActionsContext.Provider value={{ setActions: () => {}, setLeadingActions: () => {} }}>
      <ParameterReviewPage state={{ ...state, changeRequests: [], parameterSubmissionRounds: [] }}
        dispatch={vi.fn()} onNavigate={() => {}} search={`?project=aurora&request=${legacy.id}`}
        runtime={runtime} runtimeMode="api" />
    </TopBarActionsContext.Provider>);
    await waitFor(() => expect(screen.getByRole("tab", { name: "已处理" })).toHaveAttribute("aria-selected", "true"));
    expect(listChangeRequests).toHaveBeenCalledWith({ projectId: "aurora" });
    expect(listSubmissionRounds).toHaveBeenCalledWith({ projectId: "aurora" });
    expect(document.querySelector("tr.selected-row")?.textContent).toContain(legacy.title);
    expect(screen.queryByRole("toolbar", { name: "批量审阅操作" })).not.toBeInTheDocument();
    expect(reviewChange).not.toHaveBeenCalled();
    expect(getProjectValueChangeSourceDiff).not.toHaveBeenCalled();
  });

  it.each([
    { roleProject: "nebula", roleId: "software-committer" as const, allowed: false },
    { roleProject: "aurora", roleId: "software-committer" as const, allowed: true },
    { roleProject: null, roleId: "admin" as const, allowed: true },
    { roleProject: "aurora", roleId: "admin" as const, allowed: false },
    { roleProject: "nebula", roleId: "admin" as const, allowed: false },
    { roleProject: null, roleId: "software-committer" as const, allowed: false }
  ])("scopes canonical review actions to $roleId in $roleProject", async ({ roleProject, roleId, allowed }) => {
    const runtime = { parameterCatalogRepository: {
      listProjectValueChangeRequests: vi.fn().mockResolvedValue({ items: [{
        id: "canonical-request", sourceFormat: "dts", status: "pending", targetValue: "<1000>",
        reason: "Scoped review", bindingId: "canonical-binding", submitterUserId: "another-user"
      }] }),
      reviewProjectValueChangeRequest: vi.fn()
    } } as unknown as AppRuntime;
    const user = { ...initialState.users[0], id: "reviewer", isActive: true,
      roles: [{ projectId: roleProject, roleId }] };
    render(<TopBarActionsContext.Provider value={{ setActions: () => {}, setLeadingActions: () => {} }}>
      <ParameterReviewPage state={{ ...initialState, currentUserId: user.id, users: [user], activeRoleId: "software-committer" }}
        dispatch={vi.fn()} onNavigate={() => {}} search="?project=aurora" runtime={runtime} runtimeMode="api" />
    </TopBarActionsContext.Provider>);
    const panel = await screen.findByRole("region", { name: "软件配置审核" });
    await within(panel).findByText(/Scoped review/);
    await waitFor(() => expect(within(panel).queryByRole("button", { name: "批准软件配置" }) !== null).toBe(allowed));
  });

  it("mounts the canonical queue for the requested project even when ordinary requests are empty", async () => {
    const listProjectValueChangeRequests = vi.fn().mockResolvedValue({ items: [] });
    const runtime = { parameterCatalogRepository: {
      listProjectValueChangeRequests,
      reviewProjectValueChangeRequest: vi.fn()
    } } as unknown as AppRuntime;
    render(<TopBarActionsContext.Provider value={{ setActions: () => {}, setLeadingActions: () => {} }}>
      <ParameterReviewPage state={{ ...initialState, changeRequests: [] }} dispatch={vi.fn()}
        onNavigate={() => {}} search="?project=aurora" runtime={runtime} runtimeMode="api" />
    </TopBarActionsContext.Provider>);
    await waitFor(() => expect(listProjectValueChangeRequests).toHaveBeenCalledWith("aurora", undefined));
    expect(screen.getByText("暂无待审核请求")).toBeVisible();
    expect(screen.getByRole("tab", { name: "已处理" })).toBeEnabled();
  });

  it("restores the selected request from ?request= and keeps the URL shareable", async () => {
    const state = hardwareCommitterState();
    const target = state.changeRequests.find((request) => request.status === "硬件Committer检视");
    expect(target).toBeTruthy();
    window.history.replaceState(null, "", `/parameter-review?request=${target!.id}`);

    const dispatch = vi.fn();
    render(
      <TopBarActionsContext.Provider value={{ setActions: () => {}, setLeadingActions: () => {} }}>
        <ParameterReviewPage
          state={state}
          dispatch={dispatch}
          onNavigate={() => {}}
          search={`?request=${target!.id}`}
        />
      </TopBarActionsContext.Provider>
    );

    const selectedRow = document.querySelector("tr.selected-row");
    expect(selectedRow?.textContent ?? "").toContain(target!.title);
    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).get("legacyRequest")).toBe(target!.id);
    });
  });

  it("keeps an API legacy terminal deep link in read-only history", async () => {
    const state = hardwareCommitterState();
    const legacy = {
      ...state.changeRequests[0],
      id: "legacy-terminal-request",
      status: "已合入" as const
    };
    const listProjectValueChangeRequests = vi.fn().mockResolvedValue({ items: [] });
    const getProjectValueChangeSourceDiff = vi.fn();
    const runtime = {
      parameterCatalogRepository: {
        listProjectValueChangeRequests,
        getProjectValueChangeSourceDiff,
        reviewProjectValueChangeRequest: vi.fn()
      }
    } as unknown as AppRuntime;

    window.history.replaceState(null, "", `/parameter-review?project=aurora&request=${legacy.id}`);
    render(
      <TopBarActionsContext.Provider value={{ setActions: () => {}, setLeadingActions: () => {} }}>
        <ParameterReviewPage
          state={{ ...state, changeRequests: [legacy] }}
          dispatch={vi.fn()}
          onNavigate={() => {}}
          search={`?project=aurora&request=${legacy.id}`}
          runtime={runtime}
          runtimeMode="api"
        />
      </TopBarActionsContext.Provider>
    );

    const panel = await screen.findByRole("complementary", { name: "审阅详情" });
    await waitFor(() => expect(listProjectValueChangeRequests).toHaveBeenCalledWith("aurora", undefined));
    expect(within(panel).queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "已处理" })).toHaveAttribute("aria-selected", "true");
    expect(document.querySelector("tr.selected-row")?.textContent ?? "").toContain(legacy.title);
    await waitFor(() => {
      const params = new URLSearchParams(window.location.search);
      expect(params.get("legacyRequest")).toBe(legacy.id);
      expect(params.get("request")).toBeNull();
    });
    expect(getProjectValueChangeSourceDiff).not.toHaveBeenCalled();
  });
});

describe("ParameterReviewPage batch advance", () => {
  it("rebuilds the project summary and request list after cancelling and narrowing the batch", () => {
    const state = hardwareCommitterState();
    const projects = ["星河", "明月"].map((name, index) => ({
      ...state.configDraft.projects[0], id: `project-${index}`, name
    }));
    const changeRequests = projects.map(({ id, name }) => ({
      ...state.changeRequests[0], id: `change-${id}`, projectId: id, title: `${name}电流`,
      status: "硬件Committer检视" as const
    }));
    const reviewChange = vi.fn();
    render(<TopBarActionsContext.Provider value={{ setActions: () => {}, setLeadingActions: () => {} }}>
      <ParameterReviewPage state={{ ...state, configDraft: { ...state.configDraft, projects }, changeRequests,
        parameterSubmissionRounds: [] }} dispatch={vi.fn()} onNavigate={() => {}} search="" runtimeMode="mock"
        projectIds={projects.map(project => project.id)} parameterActions={{ reviewChange } as never} />
    </TopBarActionsContext.Provider>);
    fireEvent.click(screen.getByRole("checkbox", { name: "全选可批量通过的变更" }));
    fireEvent.click(screen.getByRole("button", { name: "批量通过（2 项）" }));
    const dialog = () => screen.getByRole("dialog", { name: "确认批量通过" });
    expect(dialog()).toHaveTextContent("星河、明月");
    fireEvent.click(within(dialog()).getByRole("button", { name: "取消" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索审阅请求" }), { target: { value: "明月电流" } });
    fireEvent.click(screen.getByRole("button", { name: "批量通过（1 项）" }));
    expect(dialog()).toHaveTextContent("涉及项目为 明月");
    expect(dialog()).not.toHaveTextContent("星河");
    expect(within(dialog()).getByRole("button", { name: "通过 1 项" })).toBeEnabled();
    expect(reviewChange).not.toHaveBeenCalled();
  });

  it("stops a confirmed batch before the next write when the authenticated scope changes", async () => {
    const requests = ["scope-one", "scope-two"].map((id) => ({ ...initialState.changeRequests[0], id, status: "硬件Committer检视" as const }));
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const reviewChange = vi.fn().mockReturnValueOnce(pending).mockResolvedValue(undefined);
    const dispatch = vi.fn();
    const page = (userId: string) => <TopBarActionsContext.Provider value={{ setActions: () => {}, setLeadingActions: () => {} }}>
      <ParameterReviewPage state={{ ...initialState, activeRoleId: "admin", currentUserId: userId, changeRequests: requests,
        parameterSubmissionRounds: [] }} dispatch={dispatch} onNavigate={() => {}}
        parameterActions={{ reviewChange } as never} search="?project=aurora" runtimeMode="mock" />
    </TopBarActionsContext.Provider>;
    const { rerender } = render(page("u-xu-yun"));
    fireEvent.click(screen.getByRole("checkbox", { name: "全选可批量通过的变更" }));
    fireEvent.click(screen.getByRole("button", { name: "批量通过（2 项）" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "确认批量通过" })).getByRole("button", { name: "通过 2 项" }));
    expect(reviewChange).toHaveBeenCalledTimes(1);
    rerender(page("u-wang-jie"));
    expect(screen.queryByRole("dialog", { name: "确认批量通过" })).not.toBeInTheDocument();
    await act(async () => { finish(); await pending; });
    expect(reviewChange).toHaveBeenCalledTimes(1);
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "ADD_NOTIFICATION" }));
  });

  it("offers checkboxes only for actionable review-stage rows and arms the batch button", () => {
    const state = hardwareCommitterState();
    renderReview(state);

    expect(screen.queryByRole("toolbar", { name: "批量审阅操作" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /批量通过（0 项）/ })).not.toBeInTheDocument();

    const selectAll = screen.getByRole("checkbox", { name: "全选可批量通过的变更" });
    fireEvent.click(selectAll);

    const armed = screen.getByRole("button", { name: /批量通过（\d+ 项）/ });
    expect(armed).toBeEnabled();
    expect(armed.textContent).not.toContain("（0 项）");
  });

  it("selects across matching pages and excludes hidden requests from the confirmation", () => {
    const state = hardwareCommitterState();
    const changeRequests = Array.from({ length: 64 }, (_, i) => ({
      ...state.changeRequests[0], id: `request-${i}`, title: `${i < 53 ? "电流" : "电压"}变更 ${i}`,
      status: "硬件Committer检视" as const
    }));
    renderReview({ ...state, changeRequests });
    const search = screen.getByRole("searchbox", { name: "搜索审阅请求" });
    const filter = (value: string) => fireEvent.change(search, { target: { value } });
    filter("电流变更");
    fireEvent.click(screen.getByRole("checkbox", { name: "全选可批量通过的变更" }));
    expect(screen.getByRole("button", { name: "批量通过（53 项）" })).toBeEnabled();
    filter("电压变更");
    expect(screen.queryByRole("toolbar", { name: "批量审阅操作" })).not.toBeInTheDocument();
    filter("");
    expect(screen.getByRole("checkbox", { name: "全选可批量通过的变更" })).toBePartiallyChecked();
    filter("电流变更 52");
    fireEvent.click(screen.getByRole("button", { name: "批量通过（1 项）" }));
    const dialog = screen.getByRole("dialog", { name: "确认批量通过" });
    expect(within(dialog).getByRole("button", { name: "通过 1 项" })).toBeEnabled();
  });

  it("keeps the selected request and URL while toggling a different row through its checkbox label", () => {
    renderReview(hardwareCommitterState());
    const table = screen.getByRole("table", { name: "审阅队列" });
    const selected = within(table).getByRole("row", { selected: true });
    const other = within(table).getAllByRole("checkbox", { name: /加入批量通过/ })
      .find((control) => !selected.contains(control))!;
    const originalUrl = window.location.href;
    fireEvent.click(other.closest("label")!);
    expect(other).toBeChecked();
    expect(selected).toHaveAttribute("aria-selected", "true");
    expect(window.location.href).toBe(originalUrl);
    const selectAll = within(table).getByRole("checkbox", { name: "全选可批量通过的变更" });
    expect(selectAll).toBePartiallyChecked();
    expect(screen.getByRole("button", { name: "批量通过（1 项）" })).toHaveAttribute("data-primary-action", "true");
    fireEvent.click(selectAll);
    expect(selectAll).toBeChecked();
    expect(selectAll).not.toBePartiallyChecked();
    fireEvent.click(selectAll);
    expect(other).not.toBeChecked();
    expect(screen.queryByRole("toolbar", { name: "批量审阅操作" })).not.toBeInTheDocument();
  });

  it("advances every selected request through the confirm dialog in mock mode", async () => {
    const state = hardwareCommitterState();
    const expectedIds = pendingHardwareReviewIds(state);
    expect(expectedIds.length).toBeGreaterThan(0);
    const { dispatch } = renderReview(state);

    fireEvent.click(screen.getByRole("checkbox", { name: "全选可批量通过的变更" }));
    fireEvent.click(screen.getByRole("button", { name: /批量通过（\d+ 项）/ }));

    const confirm = screen.getByRole("dialog", { name: "确认批量通过" });
    expect(confirm).toHaveTextContent(/合入阶段的请求不在批量范围内/);
    fireEvent.click(within(confirm).getByRole("button", { name: /通过 \d+ 项/ }));

    await waitFor(() => {
      const advanced = dispatch.mock.calls.filter(([action]) => action.type === "ADVANCE_REVIEW");
      expect(advanced.length).toBeGreaterThan(0);
    });
    const advancedIds = dispatch.mock.calls
      .filter(([action]) => action.type === "ADVANCE_REVIEW")
      .map(([action]) => action.requestId);
    for (const id of advancedIds) {
      expect(expectedIds).toContain(id);
    }
    expect(dispatch).toHaveBeenCalledWith({
      type: "ADD_NOTIFICATION",
      message: expect.stringMatching(/^已批量通过 \d+ 项变更$/)
    });
  });

  it.each(["notification", "exception"])("summarizes API %s failures once, keeps failed rows selected, and suppresses per-item toasts", async (failureKind) => {
    const state = hardwareCommitterState();
    const expectedIds = pendingHardwareReviewIds(state);
    expect(expectedIds.length).toBeGreaterThanOrEqual(2);

    const reviewChange = vi.fn().mockResolvedValueOnce(undefined);
    if (failureKind === "exception") reviewChange.mockRejectedValue(new Error("network unavailable"));
    else reviewChange.mockResolvedValue({ notification: "数据已被其他人修改，请刷新后基于最新状态重试。" });
    const parameterActions = { reviewChange } as unknown as ParameterPageActions;
    const { dispatch } = renderReview(state, parameterActions);

    fireEvent.click(screen.getByRole("checkbox", { name: "全选可批量通过的变更" }));
    fireEvent.click(screen.getByRole("button", { name: /批量通过（\d+ 项）/ }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "确认批量通过" })).getByRole("button", { name: /通过 \d+ 项/ }));

    await waitFor(() => expect(reviewChange).toHaveBeenCalledTimes(expectedIds.length));
    // Every call opts out of per-item failure toasts; the summary owns messaging.
    for (const call of reviewChange.mock.calls) {
      expect(call[1]).toEqual({ notifyOnFailure: false });
    }

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith({
        type: "ADD_NOTIFICATION",
        message: expect.stringContaining("已批量通过 1 项变更")
      });
    });
    expect(dispatch).toHaveBeenCalledWith({
      type: "ADD_NOTIFICATION",
      message: expect.stringMatching(failureKind === "exception" ? /^批量通过失败 \d+ 项（.+：处理失败/ : /^批量通过失败 \d+ 项（.+：数据已被其他人修改/)
    });

    // Failed rows stay selected for retry.
    const checked = screen
      .getAllByRole("checkbox")
      .filter((box) => (box as HTMLInputElement).checked && box.getAttribute("aria-label")?.startsWith("选择"));
    expect(checked.length).toBe(expectedIds.length - 1);
  });
});
