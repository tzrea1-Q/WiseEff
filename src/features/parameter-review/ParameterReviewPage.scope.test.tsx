import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TopBarActionsContext } from "@/components/layout";
import { initialState } from "@/infrastructure/mock/prototypeState";
import type { PrototypeState } from "@/domain/prototype/types";
import { ParameterReviewPage } from "./ParameterReviewPage";

afterEach(() => { cleanup(); window.history.replaceState(null, "", "/"); });

function review(state: PrototypeState, reviewChange = vi.fn()) {
  render(<TopBarActionsContext.Provider value={{ setActions: () => {}, setLeadingActions: () => {} }}>
    <ParameterReviewPage state={{ ...state, activeRoleId: "admin" }} dispatch={vi.fn()} onNavigate={() => {}}
      parameterActions={{ reviewChange } as never} search="?project=aurora" runtimeMode="mock" />
  </TopBarActionsContext.Provider>);
}

const node = { ...initialState.changeRequests[0], id: "node-a", title: "charger", parameterId: "logical-charger",
  editSubjectKind: "node-enablement" as const, logicalNodeId: "logical-charger", projectId: "aurora",
  submissionRoundId: "node-round", status: "硬件Committer检视" as const, currentValue: '"okay"', targetValue: '"disabled"' };

describe("legacy review evidence and action scope", () => {
  it("retains node semantics without a round and does not invent frozen risk or units", () => {
    review({ ...initialState, parameters: [], changeRequests: [{ ...node, submissionRoundId: undefined }],
      parameterSubmissionRounds: [] });
    const detail = screen.getByRole("complementary", { name: "审阅详情" });
    expect(within(screen.getByRole("table", { name: "审阅队列" })).getByText("节点状态")).toBeInTheDocument();
    expect(within(detail).queryByText("数值配置")).not.toBeInTheDocument();
    expect(detail).toHaveTextContent('"okay"');
    expect(detail).toHaveTextContent('"disabled"');
    expect(detail).toHaveTextContent("未记录冻结的单位与风险信息");
    expect(detail.querySelector(".submission-diff-card__head")).not.toHaveTextContent("中风险");
    expect(within(detail).queryByRole("button", { name: /展开完整对比|查看本轮其他/ })).not.toBeInTheDocument();
  });

  it("compares only the selected item and approves only its fixed request while other round items remain available", async () => {
    const first = { ...initialState.parameterSubmissionRounds[0].items[0], requestId: node.id, parameterId: node.parameterId,
      editSubjectKind: node.editSubjectKind, name: node.title, currentValue: node.currentValue, targetValue: node.targetValue };
    const other = { ...first, requestId: "node-b", parameterId: "logical-other", name: "other-node", currentValue: "other-before", targetValue: "other-after" };
    const reviewChange = vi.fn().mockResolvedValue(undefined);
    review({ ...initialState, changeRequests: [node], parameterSubmissionRounds: [{
      ...initialState.parameterSubmissionRounds[0], id: node.submissionRoundId, projectId: "aurora", items: [first, other]
    }] }, reviewChange);
    const detail = screen.getByRole("complementary", { name: "审阅详情" });
    expect(detail).toHaveTextContent("本轮共 2 项，本次仅审阅这一项");
    expect(detail).not.toHaveTextContent("other-before");
    fireEvent.click(within(detail).getByRole("button", { name: "查看本轮其他 1 项" }));
    const round = screen.getByRole("dialog", { name: "本轮变更" });
    expect(round).toHaveTextContent("other-before");
    expect(round).toHaveTextContent('"disabled"');
    fireEvent.click(within(round).getByRole("button", { name: "关闭" }));
    fireEvent.click(within(detail).getByRole("button", { name: "通过检视" }));
    const confirm = screen.getByRole("dialog", { name: "确认通过检视" });
    expect(confirm).toHaveTextContent("仅处理“charger”这一条变更");
    fireEvent.click(within(confirm).getByRole("button", { name: "确认通过" }));
    await waitFor(() => expect(reviewChange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ requestId: node.id, decision: "advance" })));
  });

  it("keeps an unsent rejection reason when closing to inspect evidence and reopening the same target", () => {
    review({ ...initialState, changeRequests: [node], parameterSubmissionRounds: [] });
    fireEvent.click(screen.getByRole("button", { name: "打回修改" }));
    fireEvent.change(screen.getByLabelText("打回原因"), { target: { value: "补充节点状态的测试依据" } });
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    fireEvent.click(screen.getByRole("button", { name: "打回修改" }));
    expect(screen.getByLabelText("打回原因")).toHaveValue("补充节点状态的测试依据");
  });
});
