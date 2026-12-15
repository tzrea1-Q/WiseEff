import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import type { ManualSyncPreparation } from "@/infrastructure/http/canonicalManualSyncClient";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import type { CanonicalSourceConflictList } from "@/infrastructure/http/canonicalConflictClient";
import { WorkbenchCanonicalManualSyncDialog, manualSyncProofReady } from "@/test/retired-parameters/WorkbenchCanonicalManualSyncDialog";

const digest = "a".repeat(64);
const proof: Extract<ManualSyncPreparation, { kind: "canonical-source-batch" }> = {
  kind: "canonical-source-batch", organizationId: "org", projectId: "project", fileId: "file", format: "json",
  baseVersionId: "current", cohortProofToken: "workflow", candidateId: "candidate",
  configSetId: "set",
  proofToken: "candidate-proof", batchProofDigest: digest, baseDigest: digest,
  proposedDigest: "b".repeat(64), replayed: false,
  members: [{ memberId: "member", fileId: "file", fileVersionId: "current", sourceName: "source.json",
    format: "json", checksum: digest, sizeBytes: 10, role: "base", sortOrder: 0, configSetId: "set", isCandidateFile: true }],
  cohort: ["a", "b"].map((bindingId) => ({ bindingId, sourcePinId: `pin-${bindingId}`,
    oldValueId: `old-${bindingId}`, definitionId: "definition", sourceOccurrenceId: `occurrence-${bindingId}`,
    effectiveRevisionId: "revision", catalogReleaseId: "release", locator: { pointer: `/${bindingId}` },
    valueKind: "number", valueDigest: digest, configSetId: "set" })),
  targets: ["a", "b"].map((bindingId) => ({ bindingId, sourcePinId: `pin-${bindingId}`,
    baseCurrentValueId: `old-${bindingId}`, definitionId: "definition", configRevisionId: "revision",
    action: "set", beforeText: "1", afterText: "2", locator: { pointer: `/${bindingId}` },
    baseDigest: digest, proposedDigest: "b".repeat(64) }))
};
const context = { projectId: "project", fileId: "file", fileName: "source.json",
  format: "json" as const, currentVersionId: "current", workflowProofToken: "workflow" };

function uploadFile(dialog: HTMLElement, size = 8) {
  const file = new File([new Uint8Array(size)], "source.json", { type: "application/json" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => new Uint8Array(size).buffer });
  fireEvent.change(within(dialog).getByLabelText(/选择来源文件/), { target: { files: [file] } });
}

function show(prepared: ManualSyncPreparation = proof, prepareFailure: Error = new Error("connection lost"),
  sourceState?: { currentVersionId: string | null; workflowProofToken: string | null;
    loading: boolean; error: string; canonical: boolean | null }, unproven = false,
  request?: CanonicalSourceConflictList["request"]) {
  const prepare = vi.fn().mockRejectedValueOnce(prepareFailure).mockResolvedValue(prepared);
  const submit = vi.fn().mockRejectedValueOnce(new Error("connection lost"))
    .mockResolvedValue({ id: "request", projectId: "project", candidateId: "candidate",
      status: "pending", batchProofDigest: digest, assignedToUserId: "reviewer",
      draftImpactDigest: digest, draftImpact: proof.cohort.map((entry, ordinal) => ({
        ordinal, bindingId: entry.bindingId, role: "target", decision: "file",
        baseCurrentValueId: entry.oldValueId, sourcePinId: entry.sourcePinId, drafts: []
      })), uploadCandidateId: null,
      decisionProofDigest: null, compositionProof: null,
      submitterUserId: "author", cohortCount: 2, sourceProofToken: "candidate-proof",
      cohortProofToken: "workflow", fileId: "file", baseVersionId: "current", configSetId: "set",
      targets: proof.targets.map((target, ordinal) => ({
        ordinal, bindingId: target.bindingId, action: target.action, sourcePinId: target.sourcePinId,
        targetText: target.afterText, decision: "file", draftId: null
      })) });
  const onSubmitted = vi.fn();
  const view = render(<WorkbenchCanonicalManualSyncDialog context={{ ...context, currentUserId: "author",
    client: { prepare, submit } as never,
    conflictClient: { listCandidateSourceConflicts: vi.fn().mockResolvedValue({ request, items: [], ineligible: unproven
      ? [{ selectedBindingId: "a", selectedDraftId: "unproven", reason: "source-proof-stale" }] : [] }) } as never,
    governanceClient: { getProjectWorkflowRoleBindings: vi.fn().mockResolvedValue({ bindings: [
      { isActive: true, userId: "author", name: "Author", roles: ["software-committer"] },
      { isActive: true, userId: "reviewer", name: "Reviewer", roles: ["software-committer"] }
    ] }) } as never, onSubmitted }} sourceState={sourceState} onDismiss={vi.fn()} />);
  return { prepare, submit, onSubmitted, rerender: view.rerender };
}

describe("canonical manual sync dialog", () => {
  it("keeps multiline baseline and uploaded target values complete during manual sync", async () => {
    const beforeText = `baseline ${"x".repeat(300)}\nbaseline last`;
    const afterText = "upload first\nupload last";
    show({ ...proof, targets: [{ ...proof.targets[0]!, beforeText, afterText }, proof.targets[1]!] });
    const dialog = screen.getByRole("dialog");
    uploadFile(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "预览变更" }));
    fireEvent.click(await within(dialog).findByRole("button", { name: "重试准备" }));
    const original = await within(dialog).findByLabelText("目标 1 基线完整值");
    expect(original.textContent).toBe(beforeText);
    expect(original).toHaveAttribute("tabindex", "0");
    expect(within(dialog).getByLabelText("目标 1 上传文件完整值").textContent).toBe(afterText);
  });

  it("keeps complete multiline source readable above a separate reachable action footer", async () => {
    const before = `first before ${"x".repeat(300)}\nlast before`;
    const after = `first after ${"y".repeat(300)}\nlast after`;
    const single: Extract<ManualSyncPreparation, { kind: "canonical-source-single" }> = {
      ...proof, kind: "canonical-source-single", configRevisionId: "revision", before, after,
      targets: [proof.targets[0]!]
    };
    show(single);
    const dialog = screen.getByRole("dialog");
    uploadFile(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "预览变更" }));
    fireEvent.click(await within(dialog).findByRole("button", { name: "重试准备" }));
    fireEvent.click(await within(dialog).findByText("完整来源变更"));
    const original = within(dialog).getByLabelText("来源更新前完整内容");
    expect(original.textContent).toBe(before);
    expect(original).toHaveAttribute("tabindex", "0");
    expect(within(dialog).getByLabelText("来源更新后完整内容").textContent).toBe(after);
    const scrollBody = original.closest(".review-dialog__body");
    expect(scrollBody).not.toBeNull();
    expect(scrollBody).not.toContainElement(within(dialog).getByRole("button", { name: "提交 1 项变更审核" }));
    expect(within(dialog).getByRole("button", { name: "提交 1 项变更审核" }).closest(".review-dialog__footer")).not.toBeNull();
  });

  it("retries reviewer loading in place without replacing the prepared file, reason, choices or selected reviewer", async () => {
    const user = userEvent.setup();
    const roles = { bindings: [
      { isActive: true, userId: "reviewer-1", name: "第一审核人", roles: ["software-committer"] },
      { isActive: true, userId: "reviewer-2", name: "第二审核人", roles: ["software-committer"] }
    ] };
    const prepare = vi.fn().mockResolvedValue(proof);
    const listConflicts = vi.fn().mockResolvedValue({ items: [], ineligible: [] });
    const dialogContext = { ...context, currentUserId: "author", client: { prepare, submit: vi.fn() } as never,
      conflictClient: { listCandidateSourceConflicts: listConflicts } as never,
      governanceClient: { getProjectWorkflowRoleBindings: vi.fn().mockResolvedValue(roles) } as never,
      onSubmitted: vi.fn() };
    const onDismiss = vi.fn();
    const { rerender } = render(<WorkbenchCanonicalManualSyncDialog context={dialogContext} onDismiss={onDismiss} />);
    const dialog = screen.getByRole("dialog");
    uploadFile(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "预览变更" }));
    await within(dialog).findByRole("list", { name: "手动同步完整有序目标" });
    within(dialog).getAllByRole("radio", { name: /采用文件值/ }).forEach((choice) => fireEvent.click(choice));
    fireEvent.change(within(dialog).getByRole("textbox", { name: "修改原因" }), { target: { value: "保留原因" } });
    await user.click(within(dialog).getByRole("combobox", { name: "指定软件审核人" }));
    await user.click(screen.getByRole("option", { name: "第二审核人" }));

    const loadReviewers = vi.fn().mockRejectedValueOnce(new Error("directory unavailable")).mockResolvedValue(roles);
    rerender(<WorkbenchCanonicalManualSyncDialog context={{ ...dialogContext,
      governanceClient: { getProjectWorkflowRoleBindings: loadReviewers } as never }} onDismiss={onDismiss} />);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("加载软件审核人失败");
    expect(within(dialog).getByRole("button", { name: "提交 2 项变更审核" })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: "重新加载审核人" }));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "提交 2 项变更审核" })).toBeEnabled());
    expect(loadReviewers).toHaveBeenCalledTimes(2);
    expect(prepare).toHaveBeenCalledOnce();
    expect(listConflicts).toHaveBeenCalledOnce();
    expect(within(dialog).getByText(/source.json（8 字节）/)).toBeVisible();
    expect(within(dialog).getByRole("textbox", { name: "修改原因" })).toHaveValue("保留原因");
    within(dialog).getAllByRole("radio", { name: /采用文件值/ }).forEach((choice) => expect(choice).toBeChecked());
    expect(within(dialog).getByRole("combobox", { name: "指定软件审核人" })).toHaveAttribute("data-value", "reviewer-2");
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it.each([["json", "file", "valid"], ["dts", "file", "valid"], ["json", "draft", "valid"], ["dts", "draft", "valid"],
    ["json", "file", "author"], ["json", "file", "reviewer"], ["json", "file", "digest"], ["dts", "draft", "digest"]] as const)(
    "validates %s single %s %s receipt and keeps retry body, decision and request ID frozen", async (format, choice, receiptCase) => {
      const single: Extract<ManualSyncPreparation, { kind: "canonical-source-single" }> = { ...proof, kind: "canonical-source-single", format, configRevisionId: "revision",
        before: "full before", after: "full uploaded after", targets: [{ ...proof.targets[0]!,
          afterText: format === "json" ? "2.0" : "<2>", locator: { pointer: "/a" } }],
        members: proof.members.map((member) => ({ ...member, format })),
        cohort: ["a", "b", "c"].map((bindingId) => ({ ...proof.cohort[0]!, bindingId, sourcePinId: `pin-${bindingId}`,
          oldValueId: `old-${bindingId}`, definitionId: "definition", configSetId: "set", locator: { pointer: `/${bindingId}` } }))
      };
      const common = { candidateId: "candidate", selectedBindingId: "a", selectedDraftId: "draft-88",
        fileId: "file", baseVersionId: "current", configSetId: "set", sourceProofToken: "candidate-proof",
        cohortProofToken: "workflow", sourceCandidateDigest: single.proposedDigest,
        selectedDraftCandidateId: "draft-source", selectedDraftCandidateDigest: "c".repeat(64),
        selectedSourcePinId: "pin-a", selectedBaseValueId: "old-a", selectedRevisionId: "revision",
        selectedDraftProof: "selected-proof", members: single.members, cohort: single.cohort };
      const conflict = { selectedBindingId: "a", selectedDraftId: "draft-88", authorUserId: "other-author",
        choices: { file: { ...common, choice: "file", action: "set", targetText: single.targets[0]!.afterText,
          decisionProofDigest: "1".repeat(64) }, draft: { ...common, choice: "draft", action: "set",
          targetText: format === "json" ? "88" : "<88>", decisionProofDigest: "2".repeat(64) } } };
      const submitSingle = vi.fn().mockRejectedValueOnce(new Error("acknowledgement lost"))
        .mockResolvedValue({ requestId: "single-request", status: "pending", replayed: true });
      const submitConflict = vi.fn().mockRejectedValueOnce(new Error("acknowledgement lost"))
        .mockResolvedValue({ requestId: "single-request", status: "pending", replayed: true });
      const selectedText = choice === "draft" ? conflict.choices.draft.targetText : single.targets[0]!.afterText!;
      const readSingleReceipt = vi.fn().mockResolvedValue({ receipt: { id: "single-request", projectId: "project",
        status: "pending", submitterUserId: receiptCase === "author" ? "foreign-author" : "author",
        assignedToUserId: receiptCase === "reviewer" ? "other-reviewer" : "reviewer", reason: "single reason",
        bindingId: "a", definitionId: "definition", sourcePinId: "pin-a", baseCurrentValueId: "old-a",
        baseRevisionId: "revision", sourceFormat: format, action: "set", candidateId: "prepared-single",
        targetValue: format === "json" ? String(Number(selectedText)) : selectedText,
        ...(format === "json" ? { sourceTarget: { format, sourceText: String(Number(selectedText)) } } : {}) },
        diff: { requestId: "single-request", candidateId: "prepared-single", bindingId: "a", sourcePinId: "pin-a",
          format, baseDigest: single.baseDigest, proposedDigest: receiptCase === "digest" ? "wrong-digest"
            : choice === "draft" ? "c".repeat(64) : single.proposedDigest,
          bindings: single.cohort, before: single.before, after: choice === "draft" ? "full draft after" : single.after } });
      const submit = vi.fn(); const onSubmitted = vi.fn();
      render(<WorkbenchCanonicalManualSyncDialog context={{ ...context, format, currentUserId: "author",
        client: { prepare: vi.fn().mockResolvedValue(single), submit, submitSingle, readSingleReceipt } as never,
        conflictClient: { listCandidateSourceConflicts: vi.fn().mockResolvedValue({ items: choice === "draft" ? [conflict] : [], ineligible: [] }),
          submitCandidateSourceConflict: submitConflict } as never,
        governanceClient: { getProjectWorkflowRoleBindings: vi.fn().mockResolvedValue({ bindings: [
          { isActive: true, userId: "reviewer", name: "Reviewer", roles: ["software-committer"] }
        ] }) } as never, onSubmitted }} onDismiss={vi.fn()} />);
      const dialog = screen.getByRole("dialog"); uploadFile(dialog);
      fireEvent.click(within(dialog).getByRole("button", { name: "预览变更" }));
      fireEvent.click(await within(dialog).findByText("完整来源变更"));
      expect(within(dialog).getByText("full before")).toBeVisible();
      expect(within(dialog).getByText("full uploaded after")).toBeVisible();
      fireEvent.click(within(dialog).getByRole("radio", { name: choice === "draft" ? /采用界面草稿/ : /采用文件值/ }));
      fireEvent.change(within(dialog).getByRole("textbox", { name: "修改原因" }), { target: { value: "single reason" } });
      const send = within(dialog).getByRole("button", { name: "提交 1 项变更审核" });
      fireEvent.click(send);
      await within(dialog).findByText(/可用同一请求重试/);
      expect(within(dialog).getByRole("textbox", { name: "修改原因" })).toBeDisabled();
      expect(within(dialog).getByRole("radio", { name: choice === "draft" ? /采用界面草稿/ : /采用文件值/ })).toBeDisabled();
      fireEvent.click(send);
      if (receiptCase === "valid") await waitFor(() => expect(onSubmitted).toHaveBeenCalledWith("single-request"));
      else {
        expect(await within(dialog).findByText(/服务端单目标请求与冻结/)).toBeVisible();
        expect(onSubmitted).not.toHaveBeenCalled();
      }
      const transport = choice === "draft" ? submitConflict : submitSingle;
      expect(transport).toHaveBeenCalledTimes(2);
      expect(transport.mock.calls[0]).toEqual(transport.mock.calls[1]);
      expect(readSingleReceipt).toHaveBeenCalledOnce();
      expect(submit).not.toHaveBeenCalled();
      if (choice === "draft") expect(transport.mock.calls[0]?.[2])
        .toMatchObject({ selectedDraftId: "draft-88", choice: "draft", expectedDecisionProofDigest: "2".repeat(64) });
    }
  );
  it("requires a closed single target with its exact revision, members and complete cohort", () => {
    const single: Extract<ManualSyncPreparation, { kind: "canonical-source-single" }> = { ...proof, kind: "canonical-source-single", configRevisionId: "revision",
      before: "before", after: "after", targets: [{ ...proof.targets[0]!, locator: { pointer: "/a" } }],
      members: proof.members,
      cohort: ["a", "b", "c"].map((bindingId) => ({ ...proof.cohort[0]!, bindingId, sourcePinId: `pin-${bindingId}`,
        oldValueId: `old-${bindingId}`, definitionId: "definition", configSetId: "set", locator: { pointer: `/${bindingId}` } }))
    };
    expect(manualSyncProofReady(single, context)).toBe(true);
    expect(manualSyncProofReady({ ...single, targets: proof.targets }, context)).toBe(false);
    expect(manualSyncProofReady({ ...single, configRevisionId: "stale" }, context)).toBe(false);
    expect(manualSyncProofReady({ ...single, cohort: [...single.cohort, single.cohort[0]!] }, context)).toBe(false);
    expect(manualSyncProofReady({ ...single, members: [...single.members, single.members[0]!] }, context)).toBe(false);
  });
  it.each(["pending", "approved", "rejected", "withdrawn"] as const)(
    "blocks %s single receipt despite a two-target preparation", async (status) => {
      const { submit } = show(proof, new Error("connection lost"), undefined, false,
        { id: "single-request", status, kind: "single" });
      const dialog = screen.getByRole("dialog");
      uploadFile(dialog);
      fireEvent.click(within(dialog).getByRole("button", { name: "预览变更" }));
      await within(dialog).findByText(/可用同一请求重试/);
      fireEvent.click(within(dialog).getByRole("button", { name: "重试准备" }));
      expect(await within(dialog).findByText(/单目标审核请求|单目标请求/)).toBeVisible();
      expect(within(dialog).getByRole("button", { name: /提交/ })).toBeDisabled();
      expect(submit).not.toHaveBeenCalled();
    }
  );

  it("accepts a rejected batch receipt with no competing drafts after preparation", async () => {
    const { submit } = show(proof, new Error("connection lost"), undefined, false,
      { id: "old-batch", status: "rejected", kind: "batch" });
    const dialog = screen.getByRole("dialog");
    uploadFile(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "预览变更" }));
    await within(dialog).findByText(/可用同一请求重试/);
    fireEvent.click(within(dialog).getByRole("button", { name: "重试准备" }));
    expect(await within(dialog).findByText(/须重新获取来源和冲突证明/)).toBeVisible();
    within(dialog).getAllByRole("radio", { name: /采用文件值/ }).forEach((choice) => fireEvent.click(choice));
    fireEvent.change(within(dialog).getByRole("textbox", { name: "修改原因" }), { target: { value: "retry" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /提交/ }));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  });

  it.each([ ["json", "set", false], ["dts", "set", false], ["json", "delete", false],
    ["dts", "delete", false], ["json", "set", true] ] as const)(
    "checks ordered mixed %s decision with draft %s, stale preview %s", async (format, draftAction, stalePreview) => {
    const upload: Extract<ManualSyncPreparation, { kind: "canonical-source-batch" }> = { ...proof, format, cohort: [...proof.cohort, {
      ...proof.cohort[0]!, bindingId: "sibling", sourcePinId: "pin-sibling"
    }], targets: proof.targets.map((target, index) => ({ ...target,
      beforeText: String(10 + index * 10), afterText: String(50 + index * 10)
    })) };
    const conflict = { selectedBindingId: "a", selectedDraftId: "draft-88", authorUserId: "other-author",
      choices: {
        file: { candidateId: "candidate", sourceProofToken: "candidate-proof",
          selectedBindingId: "a", selectedDraftId: "draft-88", targetText: "50", choice: "file",
          action: "set", fileId: "file", baseVersionId: "current", configSetId: "set",
          selectedDraftProof: digest, selectedDraftCandidateId: "draft-candidate",
          selectedDraftCandidateDigest: `sha256:${"e".repeat(64)}`, decisionProofDigest: "1".repeat(64),
          cohortProofToken: "workflow", sourceCandidateDigest: upload.proposedDigest,
          selectedSourcePinId: "pin-a", selectedBaseValueId: "old-a", selectedRevisionId: "revision",
          members: upload.members, cohort: upload.cohort },
        draft: { candidateId: "candidate", sourceProofToken: "candidate-proof",
          selectedBindingId: "a", selectedDraftId: "draft-88",
          ...(draftAction === "set" ? { targetText: "88" } : {}), action: draftAction,
          choice: "draft", fileId: "file", baseVersionId: "current", configSetId: "set",
          selectedDraftProof: digest, selectedDraftCandidateId: "draft-candidate",
          decisionProofDigest: "2".repeat(64),
          cohortProofToken: "workflow", sourceCandidateDigest: upload.proposedDigest,
          selectedSourcePinId: "pin-a", selectedBaseValueId: "old-a", selectedRevisionId: "revision",
          selectedDraftCandidateDigest: `sha256:${"e".repeat(64)}`,
          members: upload.members, cohort: upload.cohort }
      } };
    const composition = { uploadCandidateId: "candidate", composedCandidateId: "composed",
      uploadObject: { proofToken: "candidate-proof" }, composedObject: { proofToken: "composed-proof" },
      cohortProofToken: "workflow", batchProofDigest: "b".repeat(64),
      draftImpactDigest: digest, decisionProofDigest: "c".repeat(64),
      members: upload.members, cohort: upload.cohort,
      targetDecisions: [{ ordinal: 0, bindingId: "a", choice: "draft", draft: { id: "draft-88",
        authorUserId: "other-author", baseCurrentValueId: "old-a", sourcePinId: "pin-a",
        configRevisionId: "revision", candidateSha256: "e".repeat(64) },
        action: draftAction, targetText: draftAction === "set" ? "88" : null },
        { ordinal: 1, bindingId: "b", choice: "file", draft: null, action: "set", targetText: "60" }] };
    if (stalePreview) {
      conflict.choices.file.selectedDraftCandidateDigest = `sha256:${"f".repeat(64)}`;
      conflict.choices.draft.selectedDraftCandidateDigest = `sha256:${"f".repeat(64)}`;
    }
    const second = structuredClone(conflict);
    second.selectedDraftId = "draft-99";
    second.authorUserId = "second-author";
    second.choices.file.selectedDraftId = "draft-99";
    second.choices.draft.selectedDraftId = "draft-99";
    second.choices.file.selectedDraftCandidateId = "draft-candidate-99";
    second.choices.draft.selectedDraftCandidateId = "draft-candidate-99";
    second.choices.file.selectedDraftCandidateDigest = `sha256:${"9".repeat(64)}`;
    second.choices.draft.selectedDraftCandidateDigest = `sha256:${"9".repeat(64)}`;
    second.choices.file.decisionProofDigest = "3".repeat(64);
    second.choices.draft.decisionProofDigest = "4".repeat(64);
    second.choices.draft.targetText = "99";
    const prepare = vi.fn().mockResolvedValue(upload);
    const submit = vi.fn().mockResolvedValue({ id: "mixed-request", projectId: "project", candidateId: "composed",
      uploadCandidateId: "candidate", compositionProof: composition, decisionProofDigest: "c".repeat(64),
      draftImpactDigest: digest, draftImpact: upload.cohort.map((entry, ordinal) => ({
        ordinal, bindingId: entry.bindingId, role: ordinal === 2 ? "sibling" : "target",
        decision: ordinal === 0 ? "draft" : ordinal === 1 ? "file" : "re-pin",
        ...(ordinal === 0 ? { selectedDraftId: "draft-88" } : {}),
        baseCurrentValueId: entry.oldValueId, sourcePinId: entry.sourcePinId, drafts: []
      })),
      status: "pending", batchProofDigest: "b".repeat(64), cohortCount: 3,
      sourceProofToken: "composed-proof", cohortProofToken: "workflow", fileId: "file",
      baseVersionId: "current", configSetId: "set", assignedToUserId: "reviewer", submitterUserId: "author",
      targets: upload.targets.map((target, ordinal) => ({ ordinal, bindingId: target.bindingId,
        action: ordinal === 0 ? draftAction : "set", sourcePinId: target.sourcePinId,
        targetText: ordinal === 0 ? draftAction === "set" ? "88" : null : "60",
        decision: ordinal === 0 ? "draft" : "file", draftId: ordinal === 0 ? "draft-88" : null })) });
    const onSubmitted = vi.fn();
    render(<WorkbenchCanonicalManualSyncDialog context={{ ...context, format, currentUserId: "author",
      client: { prepare, submit } as never,
      conflictClient: { listCandidateSourceConflicts: vi.fn().mockResolvedValue({ items: [conflict, second], ineligible: [] }) } as never,
      governanceClient: { getProjectWorkflowRoleBindings: vi.fn().mockResolvedValue({ bindings: [
        { isActive: true, userId: "reviewer", name: "Reviewer", roles: ["software-committer"] }
      ] }) } as never, onSubmitted }} onDismiss={vi.fn()} />);
    const dialog = screen.getByRole("dialog");
    uploadFile(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "预览变更" }));
    await within(dialog).findByRole("list", { name: "手动同步完整有序目标" });
    fireEvent.click(within(dialog).getByText("溯源信息"));
    expect(await within(dialog).findByLabelText("完整溯源数据")).toHaveTextContent("other-author");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "修改原因" }), { target: { value: "sync" } });
    const send = within(dialog).getByRole("button", { name: "提交 2 项变更审核" });
    expect(send).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("radio", { name: /采用界面草稿 1/ }));
    fireEvent.click(within(dialog).getAllByRole("radio", { name: /采用文件值/ })[1]!);
    expect(send).toBeEnabled();
    fireEvent.click(send);
    if (stalePreview) {
      expect(await within(dialog).findByText(/服务端冻结请求与预览目标或证明不一致/)).toBeVisible();
      expect(onSubmitted).not.toHaveBeenCalled();
    } else {
      await waitFor(() => expect(onSubmitted).toHaveBeenCalledWith("mixed-request"));
    }
    expect(submit.mock.calls[0]![1].targetDecisions).toEqual([
      { bindingId: "a", choice: "draft", draftId: "draft-88", expectedConflictProofs: [
        { draftId: "draft-88", decisionProofDigest: "2".repeat(64) },
        { draftId: "draft-99", decisionProofDigest: "3".repeat(64) }
      ] },
      { bindingId: "b", choice: "file" }
    ]);
    expect(prepare.mock.calls[0]![3]).not.toBe(submit.mock.calls[0]![2]);
  });
  it("keeps a separate stable key and frozen body for each retry step", async () => {
    const { prepare, submit, onSubmitted } = show();
    const dialog = screen.getByRole("dialog", { name: "上传 JSON 来源并准备审核" });
    uploadFile(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "预览变更" }));
    await within(dialog).findByText(/可用同一请求重试/);
    fireEvent.click(within(dialog).getByRole("button", { name: "重试准备" }));
    expect(await within(dialog).findByRole("list", { name: "手动同步完整有序目标" })).toHaveTextContent("/a");
    within(dialog).getAllByRole("radio", { name: /采用文件值/ }).forEach((choice) => fireEvent.click(choice));
    fireEvent.change(within(dialog).getByRole("textbox", { name: "修改原因" }), { target: { value: "sync" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "提交 2 项变更审核" }));
    await within(dialog).findByText(/可用同一请求重试/);
    fireEvent.click(within(dialog).getByRole("button", { name: "提交 2 项变更审核" }));
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledWith("request"));
    expect(prepare.mock.calls[1]).toEqual(prepare.mock.calls[0]);
    expect(submit.mock.calls[1]).toEqual(submit.mock.calls[0]);
    expect(prepare.mock.calls[0][3]).not.toBe(submit.mock.calls[0][2]);
  });

  it("keeps the upload and choice across a source refresh, then blocks an old proof", async () => {
    const stable = { currentVersionId: "current", workflowProofToken: "workflow",
      loading: false, error: "", canonical: true };
    const { prepare, submit, rerender } = show(proof, new Error("connection lost"), stable);
    const dialog = screen.getByRole("dialog");
    uploadFile(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "预览变更" }));
    await within(dialog).findByText(/可用同一请求重试/);
    fireEvent.click(within(dialog).getByRole("button", { name: "重试准备" }));
    await within(dialog).findByRole("list", { name: "手动同步完整有序目标" });
    fireEvent.click(within(dialog).getAllByRole("radio", { name: /采用文件值/ })[0]!);
    fireEvent.click(within(dialog).getAllByRole("radio", { name: /采用文件值/ })[1]!);
    fireEvent.change(within(dialog).getByRole("textbox", { name: "修改原因" }), { target: { value: "sync" } });
    const currentContext = { ...context, currentUserId: "author", client: { prepare, submit } as never,
      conflictClient: { listCandidateSourceConflicts: vi.fn().mockResolvedValue({ items: [], ineligible: [] }) } as never,
      governanceClient: { getProjectWorkflowRoleBindings: vi.fn().mockResolvedValue({ bindings: [
        { isActive: true, userId: "reviewer", name: "Reviewer", roles: ["software-committer"] }
      ] }) } as never, onSubmitted: vi.fn() };
    // Rerender the same dialog instance as the workbench refreshes its workflow proof.
    rerender(<WorkbenchCanonicalManualSyncDialog context={currentContext}
      sourceState={{ ...stable, loading: true, workflowProofToken: null }} onDismiss={vi.fn()} />);
    expect(within(dialog).getByText(/source.json（8 字节）/)).toBeVisible();
    expect(within(dialog).getAllByRole("radio", { name: /采用文件值/ })[0]).toBeChecked();
    expect(within(dialog).getByRole("button", { name: "提交 2 项变更审核" })).toBeDisabled();
    rerender(<WorkbenchCanonicalManualSyncDialog context={currentContext}
      sourceState={stable} onDismiss={vi.fn()} />);
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "提交 2 项变更审核" })).toBeEnabled());
    rerender(<WorkbenchCanonicalManualSyncDialog context={currentContext}
      sourceState={{ ...stable, currentVersionId: "new-version" }} onDismiss={vi.fn()} />);
    expect(within(dialog).getByRole("alert")).toHaveTextContent("旧候选不能继续提交");
    expect(within(dialog).getByRole("button", { name: "提交 2 项变更审核" })).toBeDisabled();
    rerender(<WorkbenchCanonicalManualSyncDialog context={currentContext}
      sourceState={stable} onDismiss={vi.fn()} />);
    expect(within(dialog).getByRole("button", { name: "提交 2 项变更审核" })).toBeEnabled();
    expect(submit).not.toHaveBeenCalled();
  });

  it("blocks submission when a current competing draft has no choice proof", async () => {
    const { submit } = show(proof, new Error("connection lost"), undefined, true);
    const dialog = screen.getByRole("dialog");
    uploadFile(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "预览变更" }));
    await within(dialog).findByText(/可用同一请求重试/);
    fireEvent.click(within(dialog).getByRole("button", { name: "重试准备" }));
    await within(dialog).findByRole("list", { name: "手动同步完整有序目标" });
    for (const radio of within(dialog).getAllByRole("radio", { name: /采用文件值/ })) fireEvent.click(radio);
    fireEvent.change(within(dialog).getByRole("textbox", { name: "修改原因" }), { target: { value: "sync" } });
    expect(within(dialog).getByRole("alert")).toHaveTextContent("未取得可验证的选择证明");
    expect(within(dialog).getByRole("button", { name: "提交 2 项变更审核" })).toBeDisabled();
    expect(submit).not.toHaveBeenCalled();
  });

  it("rejects oversized files and incomplete or reordered target proofs", async () => {
    expect(manualSyncProofReady(proof, context)).toBe(true);
    expect(manualSyncProofReady({ ...proof, cohort: [...proof.cohort, {
      ...proof.cohort[0]!, bindingId: "sibling", sourcePinId: "pin-sibling"
    }] }, context)).toBe(true);
    expect(manualSyncProofReady({ ...proof, targets: [proof.targets[0]!] }, context)).toBe(false);
    expect(manualSyncProofReady({ ...proof, targets: [...proof.targets].reverse() }, context)).toBe(false);
    const { prepare, submit } = show();
    const dialog = screen.getByRole("dialog", { name: "上传 JSON 来源并准备审核" });
    uploadFile(dialog, 2 * 1024 * 1024 + 1);
    expect(within(dialog).getByRole("button", { name: "预览变更" })).toBeDisabled();
    expect(prepare).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });

  it("shows a permission refusal without retrying under another identity", async () => {
    const { submit } = show(proof, new WiseEffApiError("FORBIDDEN", "Forbidden", {}, "request"));
    const dialog = screen.getByRole("dialog", { name: "上传 JSON 来源并准备审核" });
    uploadFile(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "预览变更" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("没有权限执行该操作");
    expect(submit).not.toHaveBeenCalled();
  });

  it("explains a one-target file within a larger configuration set", async () => {
    const { submit } = show(proof, new WiseEffApiError("CONFLICT", "No multi-Binding change",
      { reason: "canonical-batch-targets-required" }, "request"));
    const dialog = screen.getByRole("dialog", { name: "上传 JSON 来源并准备审核" });
    uploadFile(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "预览变更" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("当前文件未形成至少两个可验证的变更目标");
    expect(submit).not.toHaveBeenCalled();
  });
});
