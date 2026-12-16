import { Button, Select } from "antd";
import { useEffect, useId, useRef, useState } from "react";
import type { ParameterFileRepository, ProjectLocalOverrideInput } from "@/application/ports/ParameterFileRepository";
import { fileToContentBase64 } from "@/application/project-configuration/candidateVersionFlow";
import { sourceReviewReason } from "@/application/project-configuration/sourceReviewReason";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { buildUnifiedDiff } from "@/components/project-configuration-workbench/workbenchInspectorModel";
import type { DtsParameterWorkbenchRow } from "@/domain/parameter-topology/workbenchTypes";
import { createGovernanceIdempotencyKey } from "@/features/parameter-catalog-governance/governanceState";
import { presentError } from "@/infrastructure/http/presentError";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";

export type DriverDefaultReviewScope = {
  projectId: string;
  configSetId: string;
  revisionId: string;
  repository: ParameterFileRepository;
  hasDrafts: boolean;
};

type Review = {
  candidateId: string;
  fileName: string;
  diff: string;
  reviewers: Array<{ userId: string; name: string }>;
  expectedProofToken: string;
  expectedCurrentVersionId: string;
  clientMutationId: string;
  reason: string;
};

/** No current value exists to edit. Review an exact, server-generated source addition. */
export function DriverDefaultReview({ scope, row, rawText, reason, disabled, onSubmitted }: {
  scope: DriverDefaultReviewScope;
  row: DtsParameterWorkbenchRow;
  rawText: string;
  reason: string;
  disabled: boolean;
  onSubmitted: () => void;
}) {
  const { projectId, configSetId, revisionId, repository, hasDrafts } = scope;
  const reviewerId = useId();
  const [review, setReview] = useState<Review>();
  const [reviewer, setReviewer] = useState("");
  const [pending, setPending] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const blocked = disabled || hasDrafts || !reason || !row.logicalNodeId || !repository.prepareProjectLocalOverride;

  async function preview() {
    if (blocked || pending || !row.logicalNodeId || !repository.prepareProjectLocalOverride) return;
    setPending(true);
    setAttempted(false);
    setError("");
    try {
      const localOverride: ProjectLocalOverrideInput = {
        action: "set", driverDefaultId: row.bindingId, logicalNodeId: row.logicalNodeId,
        expectedConfigRevisionId: revisionId, propertyName: row.propertyKey, rawText
      };
      const draft = await repository.prepareProjectLocalOverride(projectId, configSetId, localOverride);
      if (!mounted.current) return;
      if (draft.configRevisionId !== revisionId || draft.beforeValue !== null || draft.afterValue?.trim() !== rawText.trim()) {
        throw new Error("项目配置已变化，请刷新后重新预览。");
      }
      const clientMutationId = createGovernanceIdempotencyKey();
      const contentBase64 = await fileToContentBase64(new File([draft.after], draft.fileName, { type: "text/plain" }));
      if (!mounted.current) return;
      const candidate = await repository.createCandidate(projectId, {
        fileId: draft.fileId, fileName: draft.fileName, contentBase64, clientMutationId, intent: "source_revision",
        localOverride, expectedCurrentVersionId: draft.baseVersionId, expectedConfigRevisionId: revisionId
      });
      if (!mounted.current) return;
      if (candidate.status === "failed") {
        throw new Error(candidate.diagnostics.filter(item => item.severity === "error").map(item => item.message).join("；") || "DTS 解析失败。");
      }
      const proof = await repository.getCandidateSourcePreview(projectId, candidate.id);
      if (!mounted.current) return;
      if (proof.request) throw new Error("该修改已有审核记录，请在变更中心查看。");
      if (!proof.canSubmit) throw new Error(sourceReviewReason(proof.reason));
      if (!proof.proofToken || proof.kind !== "source_revision" || proof.candidateId !== candidate.id ||
          proof.fileId !== draft.fileId || proof.baseVersionId !== draft.baseVersionId || proof.configSetId !== configSetId ||
          proof.configRevisionId !== revisionId || proof.before !== draft.before || proof.after !== draft.after) {
        throw new Error("预览与当前配置不一致，请刷新后重试。");
      }
      const reviewers = proof.reviewers ?? [];
      setReviewer(reviewers.length === 1 ? reviewers[0]!.userId : "");
      setReview({
        candidateId: candidate.id, fileName: draft.fileName, reviewers, expectedProofToken: proof.proofToken,
        expectedCurrentVersionId: draft.baseVersionId, clientMutationId, reason,
        diff: buildUnifiedDiff(proof.before, proof.after, "当前项目", "首次配置")
      });
    } catch (cause) {
      if (mounted.current) setError(presentError(cause, "首次配置预览失败，已保留输入。"));
    } finally {
      if (mounted.current) setPending(false);
    }
  }

  async function submit() {
    if (blocked || pending || !review || !reviewer) return;
    setPending(true);
    setAttempted(true);
    setError("");
    try {
      await repository.submitCandidateSourceReview(projectId, review.candidateId, {
        expectedCurrentVersionId: review.expectedCurrentVersionId, expectedProofToken: review.expectedProofToken,
        clientMutationId: review.clientMutationId, assignedToUserId: reviewer, reason: review.reason
      });
      if (mounted.current) { setReview(undefined); onSubmitted(); }
    } catch (cause) {
      const code = cause instanceof WiseEffApiError ? cause.details.reason : undefined;
      if (mounted.current) setError(code === "parameter-drafts-unresolved"
        ? "当前配置集仍有参数草稿，请先处理草稿后再提交。"
        : code === "source-review-pending" ? "当前配置集已有待审变更，请在变更中心查看进度。"
        : presentError(cause, "提交失败，请重试同一请求。"));
    } finally {
      if (mounted.current) setPending(false);
    }
  }

  return <DesignProvider>
    <Button {...actionStyle("primary")} htmlType="button" disabled={blocked || pending} onClick={() => void preview()}>
      预览首次配置
    </Button>
    <ConfirmDialog open={Boolean(review || pending || error)} title="核对首次配置"
      description={<>
        <p>{row.topologyPath} · {row.propertyKey}</p>
        {pending && !review ? <p role="status">正在校验项目 DTS…</p> : null}
        {review ? <>
          <p>{review.fileName} · {review.reason}</p>
          <pre className="parameter-value-content" role="region" aria-label="项目 DTS 修改差异"
            tabIndex={0 /* eslint-disable-line jsx-a11y/no-noninteractive-tabindex -- Allow keyboard scrolling of long DTS additions. */}>{review.diff}</pre>
        </> : null}
      </>}
      extra={review ? review.reviewers.length ? <label htmlFor={reviewerId}>软件审核人<Select id={reviewerId} className="w-full" aria-label="软件审核人" placeholder="选择软件审核人"
        disabled={pending || attempted} value={reviewer || undefined} onChange={setReviewer}
        options={review.reviewers.map(item => ({ value: item.userId, label: item.name }))} /></label>
        : <p role="alert">暂无可用审核人。请为另一名组织管理员或平台管理员配置本项目的编辑权限和软件审核职责。</p> : null}
      error={error} pending={pending} pendingLabel={review ? "提交中…" : "校验中…"}
      confirmLabel={attempted ? "重试同一提交" : "提交审核"} confirmDisabled={blocked || !review || !reviewer}
      cancelLabel="返回编辑" onCancel={() => { setError(""); setReview(undefined); }} onConfirm={() => void submit()} />
  </DesignProvider>;
}
