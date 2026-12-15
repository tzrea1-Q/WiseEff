import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { selectControlOption } from "@/test/selectControlOption";

import type { WorkflowAssigneeCandidates } from "@/application/ports/ParameterRepository";

import {
  DtsBindingDraftTray,
  type DtsBindingDraftTrayProps,
  type PendingTopologyDraft
} from "./DtsBindingDraftTray";

const candidates: WorkflowAssigneeCandidates = {
  hardwareCommitters: [{ id: "u-hw", name: "Hardware Reviewer" }],
  softwareCommitters: [{ id: "u-sw", name: "Software Reviewer" }],
  softwareUsers: [{ id: "u-user", name: "Software Merger" }]
};

function draft(overrides: Partial<Extract<PendingTopologyDraft, { kind: "binding" }>> = {}): PendingTopologyDraft {
  return {
    kind: "binding",
    projectId: "aurora",
    currentRawValue: "<&gpio13 29 0>",
    reason: "Move interrupt line",
    draftId: "draft-typed-1",
    parameterId: "legacy-parameter-id-must-not-submit",
    candidateRevisionId: "candidate-1",
    rawText: "<&gpio13 30 0>",
    action: "set",
    parameterSpecId: "spec-sc8562-gpio-int",
    projectParameterBindingId: "binding-sc8562-gpio-int",
    writeTarget: { role: "overlay", propertyKey: "gpio_int", targetRef: "sc8562" },
    overlayFileId: "file-overlay",
    overlayFileName: "overlay.dts",
    moduleName: "充电策略",
    ...overrides
  };
}

function enablementDraft(
  overrides: Partial<Extract<PendingTopologyDraft, { kind: "enablement" }>> = {}
): PendingTopologyDraft {
  return {
    kind: "enablement",
    projectId: "aurora",
    reason: "Disable during bring-up",
    nodeLabel: "sc8562@6E",
    currentRawValue: '"okay"',
    draftId: "draft-enable-1",
    candidateRevisionId: "candidate-1",
    rawText: '"disabled"',
    action: "set",
    logicalNodeId: "logical-sc8562",
    target: "force-disabled",
    writeTarget: { role: "overlay", propertyKey: "status", targetRef: "sc8562@6E" },
    overlayFileId: "file-overlay",
    overlayFileName: "overlay.dts",
    ...overrides
  };
}

describe("DtsBindingDraftTray", () => {
  it("uses the parameter's display name as its heading while retaining the exact technical action identity", () => {
    render(<DtsBindingDraftTray projectId="aurora" drafts={[draft({ displayName: "看门狗超时" })]}
      candidates={candidates} onRemove={vi.fn()} onSubmit={vi.fn()} onNavigate={vi.fn()} onEditBinding={vi.fn()} />);
    expect(screen.getByText("看门狗超时").closest("strong")).not.toBeNull();
    expect(screen.getByText("gpio_int").tagName).toBe("CODE");
    expect(screen.getByText("gpio_int").closest("strong")).toBeNull();
    expect(screen.getByRole("button", { name: "继续编辑 gpio_int" })).toBeEnabled();
  });

  it("edits a saved draft from the tray using its binding identity", () => {
    const onEditBinding = vi.fn();
    render(<DtsBindingDraftTray projectId="aurora" drafts={[draft()]}
      candidates={candidates} onRemove={vi.fn()} onSubmit={vi.fn()}
      onNavigate={vi.fn()} onEditBinding={onEditBinding} />);
    fireEvent.click(screen.getByRole("button", { name: "继续编辑 gpio_int" }));
    expect(onEditBinding).toHaveBeenCalledWith("binding-sc8562-gpio-int");
  });

  it.each(["boolean", "empty"] as const)("allows a present %s property with empty DTS text", (kind) => {
    render(<DtsBindingDraftTray projectId="aurora"
      drafts={[draft({ rawText: "", currentRawValue: "", effectiveValue: kind === "boolean"
        ? { kind: "boolean", present: true } : { kind: "empty" } })]}
      candidates={candidates} onRemove={vi.fn()} onSubmit={vi.fn()} onNavigate={vi.fn()} />);
    expect(screen.getByRole("button", { name: /^提交审核/ })).toBeEnabled();
    expect(screen.queryByText("∅")).not.toBeInTheDocument();
  });

  it("keeps saved drafts visible without offering writes to a read-only user", () => {
    render(<DtsBindingDraftTray projectId="aurora" drafts={[draft()]} canEdit={false}
      onEditBinding={vi.fn()} candidates={candidates} onRemove={vi.fn()}
      onSubmit={vi.fn()} onNavigate={vi.fn()} />);
    expect(screen.getByText("Move interrupt line")).toBeVisible();
    expect(screen.getByRole("button", { name: "继续编辑 gpio_int" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "移出本轮修改" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /^提交审核/ })).toBeDisabled();
  });

  it("submits canonical binding drafts with an optional software reviewer", async () => {
    const onSubmitCanonical = vi.fn().mockResolvedValue(undefined);
    render(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={[draft({ writeTarget: { role: "canonical-project-value-draft", propertyKey: "enabled" },sourceFormat: "json", sourceTarget: { format: "json", sourceText: '{"enabled":true}' } })]}
        candidates={candidates}
        onRemove={vi.fn()}
        onSubmitCanonical={onSubmitCanonical}
        onNavigate={vi.fn()}
      />
    );

    const tray = screen.getByRole("region", { name: "参数修改提交" });
    expect(within(tray).getByLabelText("软件审核人")).toBeInTheDocument();
    await selectControlOption(within(tray).getByLabelText("软件审核人"), "u-sw");
    const submit = within(tray).getByRole("button", { name: /^提交审核/ });
    expect(submit).toHaveClass("we-ant-btn");
    expect(submit).toHaveAttribute("data-primary-action", "true");
    expect(within(tray).getByRole("button", { name: "移出本轮修改" })).toHaveAttribute("data-variant", "outline");
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    await waitFor(() => expect(onSubmitCanonical).toHaveBeenCalledWith({
      projectId: "aurora",
      draftIds: ["draft-typed-1"],
      assignedToUserId: "u-sw"
    }));
  });

  it("allows canonical submission with only the software reviewer pool", async () => {
    const onSubmitCanonical = vi.fn().mockResolvedValue(undefined);
    render(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={[draft({ writeTarget: { role: "canonical-project-value-draft", propertyKey: "enabled" } })]}
        candidates={{
          hardwareCommitters: [],
          softwareCommitters: [{ id: "u-sw", name: "Software Reviewer" }],
          softwareUsers: [],
          ready: false,
          missingRoles: ["hardware-committer", "software-user"]
        }}
        onRemove={vi.fn()}
        onSubmitCanonical={onSubmitCanonical}
        onNavigate={vi.fn()}
      />
    );

    const submit = screen.getByRole("button", { name: /^提交审核/ });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    await waitFor(() => expect(onSubmitCanonical).toHaveBeenCalledWith({
      projectId: "aurora",
      draftIds: ["draft-typed-1"],
      assignedToUserId: "u-sw"
    }));
  });

  it("blocks canonical submission and shows the review-role configuration path when pools are missing", () => {
    const onNavigate = vi.fn();
    const onSubmitCanonical = vi.fn();
    render(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={[draft({ writeTarget: { role: "canonical-project-value-draft", propertyKey: "enabled" } })]}
        candidates={{
          hardwareCommitters: [],
          softwareCommitters: [],
          softwareUsers: [],
          ready: false,
          missingRoles: ["hardware-committer", "software-committer", "software-user"]
        }}
        canManageRoles={true}
        onRemove={vi.fn()}
        onSubmitCanonical={onSubmitCanonical}
        onNavigate={onNavigate}
      />
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "当前项目尚无可用的软件审核人，暂时无法提交。"
    );
    expect(screen.getByRole("button", { name: /^提交审核/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "配置审核与合入" }));
    expect(onNavigate).toHaveBeenCalledWith("/organization/projects?projectId=aurora&tab=review");
    expect(onSubmitCanonical).not.toHaveBeenCalled();
  });

  it("routes node-enablement drafts to their existing workflow even when canonical submission is available", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const onSubmitCanonical = vi.fn().mockResolvedValue(undefined);
    render(<DtsBindingDraftTray projectId="aurora" drafts={[enablementDraft()]} candidates={candidates}
      onRemove={vi.fn()} onSubmit={onSubmit} onSubmitCanonical={onSubmitCanonical} onNavigate={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /^提交审核/ }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      items: [expect.objectContaining({ editSubjectKind: "node-enablement",draftId: "draft-enable-1" })]
    })));
    expect(onSubmitCanonical).not.toHaveBeenCalled();
  });

  it.each([undefined, new Set(["binding-sc8562-gpio-int"])])("never sends a mixed canonical and node-enablement batch to either owner (selection %s)", (selectedBindingIds) => {
    const onSubmit = vi.fn();
    const onSubmitCanonical = vi.fn();
    render(<DtsBindingDraftTray projectId="aurora" selectedBindingIds={selectedBindingIds} drafts={[
      draft({ writeTarget: { role: "canonical-project-value-draft",propertyKey: "limit" } }),enablementDraft()
    ]} candidates={candidates} onRemove={vi.fn()} onSubmit={onSubmit} onSubmitCanonical={onSubmitCanonical} onNavigate={vi.fn()} />);
    expect(screen.getByRole("button", { name: /^提交审核/ })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("节点启用与参数值使用不同审核流程，请分别提交");
    expect(screen.getByRole("alert")).not.toHaveTextContent("旧流程");
    expect(screen.queryAllByText(/一并提交|所见即所提/)).toHaveLength(0);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onSubmitCanonical).not.toHaveBeenCalled();
  });

  it("shows semantic identities and submits the exact typed binding payload", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={[draft()]}
        candidates={candidates}
        onRemove={vi.fn()}
        onSubmit={onSubmit}
        onNavigate={vi.fn()}
      />
    );

    const tray = screen.getByRole("region", { name: "参数修改提交" });
    expect(within(tray).getByRole("heading", { name: "本轮已修改" })).toBeVisible();
    expect(within(tray).getByText("gpio_int")).toBeVisible();
    const diff = within(tray).getByLabelText("gpio_int 值变更");
    expect(diff.querySelector(".submission-preview-diff--scalar")).toBeInTheDocument();
    expect(diff.querySelector(".submission-preview-diff-row[data-kind='remove'] code")).toHaveTextContent("<&gpio13 29 0>");
    expect(diff.querySelector(".submission-preview-diff-row[data-kind='add'] code")).toHaveTextContent("<&gpio13 30 0>");
    expect(within(diff).getByText("<&gpio13 29 0>")).toBeVisible();
    expect(within(diff).getByText("<&gpio13 30 0>")).toBeVisible();
    expect(within(tray).getByText("Move interrupt line")).toBeVisible();
    expect(within(tray).getByText("充电策略")).toBeVisible();
    expect(within(tray).queryByText("设置属性")).not.toBeInTheDocument();
    expect(within(tray).queryByText("技术身份")).not.toBeInTheDocument();
    expect(within(tray).queryByText("candidate-1")).not.toBeInTheDocument();
    expect(within(tray).queryByText("draft-typed-1")).not.toBeInTheDocument();
    expect(within(tray).queryByText("binding-sc8562-gpio-int")).not.toBeInTheDocument();
    expect(within(tray).queryByText("spec-sc8562-gpio-int")).not.toBeInTheDocument();

    fireEvent.click(within(tray).getByRole("button", { name: /^提交审核/ }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({
        projectId: "aurora",
        items: [
          {
            draftId: "draft-typed-1",
            editSubjectKind: "binding",
            projectParameterBindingId: "binding-sc8562-gpio-int",
            parameterSpecId: "spec-sc8562-gpio-int",
            action: "set",
            targetValue: "<&gpio13 30 0>",
            reason: "Move interrupt line"
          }
        ],
        assignees: {
          hardwareCommitterId: "u-hw",
          softwareCommitterId: "u-sw",
          softwareUserId: "u-user"
        }
      });
    });
    const submittedItem = onSubmit.mock.calls[0][0].items[0];
    expect(submittedItem).not.toHaveProperty("parameterId");
    expect(submittedItem).not.toHaveProperty("recommendedValue");
    expect(await within(tray).findByText(/已提交正式审核/)).toBeVisible();
  });

  it("removes only the local presentation item and renders delete as a tombstone intent", async () => {
    const onRemove = vi.fn();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={[
          draft({
            draftId: "draft-delete",
            action: "delete",
            rawText: "",
            reason: "Remove obsolete override"
          })
        ]}
        candidates={candidates}
        onRemove={onRemove}
        onSubmit={onSubmit}
        onNavigate={vi.fn()}
      />
    );

    expect(screen.getAllByText("删除属性").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByLabelText("gpio_int 值变更").querySelector(".submission-preview-diff--scalar")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "移出本轮修改" }));
    expect(onRemove).toHaveBeenCalledWith("draft-delete");
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "移出本轮修改" })).toBeEnabled();
    });

    fireEvent.click(screen.getByRole("button", { name: /^提交审核/ }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
        items: [expect.objectContaining({
          draftId: "draft-delete",
          action: "delete",
          targetValue: ""
        })]
      }));
    });
  });

  it("reports loading and load errors and keeps submission fail-closed", () => {
    const { rerender } = render(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={[draft()]}
        candidates={null}
        onRemove={vi.fn()}
        onSubmit={vi.fn()}
        onNavigate={vi.fn()}
      />
    );

    expect(screen.getByRole("status")).toHaveTextContent("正在加载项目角色候选人");
    expect(screen.getByRole("button", { name: /^提交审核/ })).toBeDisabled();

    rerender(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={[draft()]}
        candidates={null}
        candidatesError="无法加载角色"
        onRemove={vi.fn()}
        onSubmit={vi.fn()}
        onNavigate={vi.fn()}
      />
    );
    expect(screen.getByRole("alert")).toHaveTextContent("无法加载角色");
    expect(screen.getByRole("button", { name: /^提交审核/ })).toBeDisabled();
  });

  it.each([
    {
      name: "missing binding identity",
      drafts: [draft({ projectParameterBindingId: "" })],
      candidates,
      onSubmit: vi.fn()
    },
    {
      name: "missing role",
      drafts: [draft()],
      candidates: { ...candidates, softwareUsers: [] },
      onSubmit: vi.fn()
    },
    {
      name: "missing submit handler",
      drafts: [draft()],
      candidates,
      onSubmit: undefined
    },
    {
      name: "conflicting candidates",
      drafts: [draft(), draft({
        draftId: "draft-2",
        projectParameterBindingId: "binding-watchdog",
        parameterSpecId: "spec-watchdog",
        candidateRevisionId: "candidate-2",
        writeTarget: { role: "overlay", propertyKey: "watchdog_time" }
      })],
      candidates,
      onSubmit: vi.fn()
    }
  ])("blocks $name", ({ drafts, candidates: roleCandidates, onSubmit }) => {
    render(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={drafts}
        candidates={roleCandidates}
        onRemove={vi.fn()}
        onSubmit={onSubmit}
        onNavigate={vi.fn()}
      />
    );

    expect(screen.getByRole("button", { name: /^提交审核/ })).toBeDisabled();
  });

  it("explains that different candidate revisions cannot be silently batched", () => {
    render(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={[draft(), draft({
          draftId: "draft-2",
          projectParameterBindingId: "binding-watchdog",
          parameterSpecId: "spec-watchdog",
          candidateRevisionId: "candidate-2",
          writeTarget: { role: "overlay", propertyKey: "watchdog_time" }
        })]}
        candidates={candidates}
        onRemove={vi.fn()}
        onSubmit={vi.fn()}
        onNavigate={vi.fn()}
      />
    );

    expect(screen.getByRole("alert")).toHaveTextContent(/不在同一工作版本上.*无法一起提交/);
  });

  it("shows draft count when all drafts share the same tip", () => {
    render(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={[draft(), draft({
          draftId: "draft-2",
          projectParameterBindingId: "binding-watchdog",
          parameterSpecId: "spec-watchdog",
          writeTarget: { role: "overlay", propertyKey: "watchdog_time" }
        })]}
        candidates={candidates}
        onRemove={vi.fn()}
        onSubmit={vi.fn()}
        onNavigate={vi.fn()}
      />
    );

    expect(screen.getByText(/^本轮 2 项$/)).toBeVisible();
  });

  it.each([
    {
      name: "set with empty raw text",
      invalidDraft: draft({ action: "set", rawText: "  " }),
      message: /目标值尚未填写/
    },
    {
      name: "delete with a non-empty raw value",
      invalidDraft: draft({ action: "delete", rawText: "<&gpio13 30 0>" }),
      message: /删除草稿包含了目标值/
    }
  ])("blocks an action/value mismatch: $name", ({ invalidDraft, message }) => {
    const onSubmit = vi.fn();
    render(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={[invalidDraft]}
        candidates={candidates}
        onRemove={vi.fn()}
        onSubmit={onSubmit}
        onNavigate={vi.fn()}
      />
    );

    expect(screen.getByRole("alert")).toHaveTextContent(message);
    const submit = screen.getByRole("button", { name: /^提交审核/ });
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("ignores an old resolve after the same draft id is replaced and submits only the new batch", async () => {
    let resolveOld!: () => void;
    let resolveNew!: () => void;
    const oldRequest = new Promise<void>((resolve) => {
      resolveOld = resolve;
    });
    const newRequest = new Promise<void>((resolve) => {
      resolveNew = resolve;
    });
    const onSubmit = vi.fn()
      .mockImplementationOnce(() => oldRequest)
      .mockImplementationOnce(() => newRequest);
    const { rerender } = render(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={[draft()]}
        candidates={candidates}
        onRemove={vi.fn()}
        onSubmit={onSubmit}
        onNavigate={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /^提交审核/ }));
    expect(screen.getByRole("button", { name: "提交中…" })).toBeDisabled();

    rerender(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={[draft({
          candidateRevisionId: "candidate-2",
          rawText: "<&gpio13 31 0>",
          reason: "Replacement reason"
        })]}
        candidates={candidates}
        onRemove={vi.fn()}
        onSubmit={onSubmit}
        onNavigate={vi.fn()}
      />
    );

    expect(screen.getByRole("button", { name: "提交中…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "移出本轮修改" })).toBeDisabled();
    expect(screen.getByLabelText("硬件审核人")).toBeDisabled();
    expect(screen.getByLabelText("软件审核人")).toBeDisabled();
    expect(screen.getByLabelText("软件合入人")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "移出本轮修改" }));
    fireEvent.click(screen.getByRole("button", { name: "提交中…" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveOld();
      await oldRequest;
    });
    expect(screen.queryByText(/已提交正式审核/)).not.toBeInTheDocument();
    const newSubmit = await screen.findByRole("button", { name: /^提交审核/ });
    await waitFor(() => expect(newSubmit).toBeEnabled());
    fireEvent.click(newSubmit);
    expect(onSubmit).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolveNew();
      await newRequest;
    });
    expect(await screen.findByText(/已提交正式审核/)).toBeVisible();
    const replacementItem = onSubmit.mock.calls[1][0].items[0];
    expect(replacementItem).toEqual(expect.objectContaining({
      draftId: "draft-typed-1",
      targetValue: "<&gpio13 31 0>",
      reason: "Replacement reason"
    }));
    expect(replacementItem).not.toHaveProperty("candidateRevisionId");
  });

  it("ignores an old rejection after the same draft id is replaced and allows the new batch to submit", async () => {
    let rejectOld!: (error: Error) => void;
    const oldRequest = new Promise<void>((_resolve, reject) => {
      rejectOld = reject;
    });
    const onSubmit = vi.fn()
      .mockImplementationOnce(() => oldRequest)
      .mockResolvedValueOnce(undefined);
    const { rerender } = render(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={[draft()]}
        candidates={candidates}
        onRemove={vi.fn()}
        onSubmit={onSubmit}
        onNavigate={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /^提交审核/ }));
    rerender(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={[draft({
          candidateRevisionId: "candidate-2",
          rawText: "<&gpio13 31 0>",
          reason: "Replacement reason"
        })]}
        candidates={candidates}
        onRemove={vi.fn()}
        onSubmit={onSubmit}
        onNavigate={vi.fn()}
      />
    );

    expect(screen.getByRole("button", { name: "提交中…" })).toBeDisabled();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    await act(async () => {
      rejectOld(new Error("old request failed"));
      await oldRequest.catch(() => undefined);
    });
    expect(screen.queryByText("old request failed")).not.toBeInTheDocument();
    const newSubmit = await screen.findByRole("button", { name: /^提交审核/ });
    await waitFor(() => expect(newSubmit).toBeEnabled());
    expect(newSubmit).toBeEnabled();

    fireEvent.click(newSubmit);
    expect(await screen.findByText(/已提交正式审核/)).toBeVisible();
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it("freezes the sent assignees when candidates rerender during submission and keeps them after success", async () => {
    let resolveSubmit!: () => void;
    const pendingSubmit = new Promise<void>((resolve) => {
      resolveSubmit = resolve;
    });
    const onSubmit = vi.fn<NonNullable<DtsBindingDraftTrayProps["onSubmit"]>>(() => pendingSubmit);
    const { rerender } = render(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={[draft()]}
        candidates={candidates}
        onRemove={vi.fn()}
        onSubmit={onSubmit}
        onNavigate={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /^提交审核/ }));
    expect(onSubmit.mock.calls[0][0].assignees).toEqual({
      hardwareCommitterId: "u-hw",
      softwareCommitterId: "u-sw",
      softwareUserId: "u-user"
    });

    rerender(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={[draft()]}
        candidates={{
          hardwareCommitters: [{ id: "new-hw", name: "New Hardware" }],
          softwareCommitters: [{ id: "new-sw", name: "New Software" }],
          softwareUsers: [{ id: "new-user", name: "New User" }]
        }}
        onRemove={vi.fn()}
        onSubmit={onSubmit}
        onNavigate={vi.fn()}
      />
    );

    expect(screen.getByLabelText("硬件审核人")).toHaveAttribute("data-value", "u-hw");
    expect(screen.getByLabelText("软件审核人")).toHaveAttribute("data-value", "u-sw");
    expect(screen.getByLabelText("软件合入人")).toHaveAttribute("data-value", "u-user");
    expect(screen.getByLabelText("硬件审核人")).toBeDisabled();

    await act(async () => {
      resolveSubmit();
      await pendingSubmit;
    });
    expect(await screen.findByText(/已提交正式审核/)).toBeVisible();
    expect(screen.getByLabelText("硬件审核人")).toHaveAttribute("data-value", "u-hw");
    expect(screen.getByLabelText("软件审核人")).toHaveAttribute("data-value", "u-sw");
    expect(screen.getByLabelText("软件合入人")).toHaveAttribute("data-value", "u-user");
  });

  it("fails closed when an external project mutation blocks formal submission", () => {
    const onSubmit = vi.fn();
    render(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={[draft()]}
        candidates={candidates}
        externalBlocker="该项目正在创建 typed draft，正式提交已暂时锁定。"
        onRemove={vi.fn()}
        onSubmit={onSubmit}
        onNavigate={vi.fn()}
      />
    );

    expect(screen.getByRole("alert")).toHaveTextContent(/正在创建 typed draft/);
    const submit = screen.getByRole("button", { name: /^提交审核/ });
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("submits only selected drafts when selectedBindingIds is non-empty", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={[
          draft({ draftId: "draft-a", projectParameterBindingId: "binding-a" }),
          draft({ draftId: "draft-b", projectParameterBindingId: "binding-b", writeTarget: { role: "overlay", propertyKey: "watchdog", targetRef: "sc8562" } })
        ]}
        selectedBindingIds={new Set(["binding-b"])}
        candidates={candidates}
        onRemove={vi.fn()}
        onSubmit={onSubmit}
        onNavigate={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /^提交审核/ }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
        items: [
          expect.objectContaining({
            draftId: "draft-b",
            projectParameterBindingId: "binding-b"
          })
        ]
      }));
    });
    expect(onSubmit.mock.calls[0][0].items).toHaveLength(1);
  });

  it("labels the submit button with the checked submit count", () => {
    render(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={[
          draft({ draftId: "draft-a", projectParameterBindingId: "binding-a" }),
          draft({ draftId: "draft-b", projectParameterBindingId: "binding-b", writeTarget: { role: "overlay", propertyKey: "watchdog", targetRef: "sc8562" } })
        ]}
        selectedBindingIds={new Set(["binding-a", "binding-b"])}
        candidates={candidates}
        onRemove={vi.fn()}
        onSubmit={vi.fn()}
        onNavigate={vi.fn()}
      />
    );

    expect(screen.getByRole("button", { name: "提交审核（2 项）" })).toBeEnabled();
  });

  it("blocks submission when selection is provided but empty (WYSIWYG scope)", () => {
    const onSubmit = vi.fn();
    render(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={[draft()]}
        selectedBindingIds={new Set()}
        candidates={candidates}
        onRemove={vi.fn()}
        onSubmit={onSubmit}
        onNavigate={vi.fn()}
      />
    );

    expect(screen.getByRole("alert")).toHaveTextContent(/尚未勾选任何草稿/);
    const submit = screen.getByRole("button", { name: /^提交审核/ });
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("annotates ride-along enablement drafts included via the shared working tip", () => {
    render(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={[
          draft({ draftId: "draft-a", projectParameterBindingId: "binding-a" }),
          enablementDraft()
        ]}
        selectedBindingIds={new Set(["binding-a"])}
        candidates={candidates}
        onRemove={vi.fn()}
        onSubmit={vi.fn()}
        onNavigate={vi.fn()}
      />
    );

    expect(screen.getByRole("note")).toHaveTextContent(/将随勾选的参数草稿一并提交/);
  });

  it("shows an inline error and re-enables removal when server-side draft delete fails", async () => {
    const onRemove = vi.fn().mockRejectedValue(new Error("移除草稿失败：服务器不可达"));
    render(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={[draft()]}
        candidates={candidates}
        onRemove={onRemove}
        onSubmit={vi.fn()}
        onNavigate={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "移出本轮修改" }));
    expect(onRemove).toHaveBeenCalledWith("draft-typed-1");
    expect(await screen.findByText("移除草稿失败：服务器不可达")).toBeVisible();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "移出本轮修改" })).toBeEnabled();
    });
  });

  it("submits enablement drafts with editSubjectKind and rides along selected binding tips", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={[
          draft({ draftId: "draft-a", projectParameterBindingId: "binding-a" }),
          enablementDraft(),
          enablementDraft({
            draftId: "draft-enable-2",
            logicalNodeId: "logical-other",
            candidateRevisionId: "candidate-2"
          })
        ]}
        selectedBindingIds={new Set(["binding-a"])}
        candidates={candidates}
        onRemove={vi.fn()}
        onSubmit={onSubmit}
        onNavigate={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /^提交审核/ }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
        items: [
          expect.objectContaining({
            draftId: "draft-a",
            editSubjectKind: "binding"
          }),
          expect.objectContaining({
            draftId: "draft-enable-1",
            editSubjectKind: "node-enablement",
            logicalNodeId: "logical-sc8562",
            action: "set",
            targetValue: '"disabled"',
            reason: "Disable during bring-up"
          })
        ]
      }));
    });
    expect(onSubmit.mock.calls[0][0].items).toHaveLength(2);
  });

  it("maps API failures to product-language copy when submit fails", async () => {
    const { WiseEffApiError } = await import("@/infrastructure/http/apiClient");
    const onSubmit = vi
      .fn()
      .mockRejectedValue(new WiseEffApiError("FORBIDDEN", "Forbidden", {}, "req-draft-submit"));
    render(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={[draft()]}
        candidates={candidates}
        onRemove={vi.fn()}
        onSubmit={onSubmit}
        onNavigate={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /^提交审核/ }));

    expect(await screen.findByText("没有权限执行该操作。")).toBeInTheDocument();
  });

  it("blocks submission and shows configure roles button for admins when review roles are missing", () => {
    const onNavigate = vi.fn();
    render(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={[draft()]}
        candidates={{
          hardwareCommitters: [],
          softwareCommitters: [{ id: "u-sw", name: "Software Reviewer" }],
          softwareUsers: [],
          ready: false,
          missingRoles: ["hardware-committer", "software-user"]
        }}
        canManageRoles={true}
        onRemove={vi.fn()}
        onSubmit={vi.fn()}
        onNavigate={onNavigate}
      />
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("当前项目尚无可用的硬件审核人、软件合入人，暂时无法提交。");
    const submitBtn = screen.getByRole("button", { name: /^提交审核/ });
    expect(submitBtn).toBeDisabled();

    const configBtn = screen.getByRole("button", { name: "配置审核与合入" });
    expect(configBtn).toBeVisible();
    fireEvent.click(configBtn);
    expect(onNavigate).toHaveBeenCalledWith("/organization/projects?projectId=aurora&tab=review");
  });

  it("blocks submission and shows contact admin note for non-admins when review roles are missing", () => {
    render(
      <DtsBindingDraftTray
        projectId="aurora"
        drafts={[draft()]}
        candidates={{
          hardwareCommitters: [{ id: "u-hw", name: "Hardware Reviewer" }],
          softwareCommitters: [],
          softwareUsers: [{ id: "u-user", name: "Software Merger" }]
        }}
        canManageRoles={false}
        onRemove={vi.fn()}
        onSubmit={vi.fn()}
        onNavigate={vi.fn()}
      />
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("当前项目尚无可用的软件审核人，暂时无法提交。");
    expect(alert).toHaveTextContent("请联系管理员在「组织管理 → 项目权限 → 审核与合入」中为已启用成员分配「软件审核与合入」职责。");
    expect(screen.queryByRole("button", { name: "配置审核与合入" })).not.toBeInTheDocument();
    const submitBtn = screen.getByRole("button", { name: /^提交审核/ });
    expect(submitBtn).toBeDisabled();
  });
});
