import { useEffect, useRef, useState } from "react";
import { Button, Input } from "antd";
import type { XiaozeInterruptPayload } from "@wiseeff/xiaoze-protocol";
import { ModalDialog } from "@/components/common/ModalDialog";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";

export type XiaozeApprovalResolveValue = {
  decision: "approve" | "reject";
  editedArgs?: Record<string, unknown>;
  reason?: string;
};

export const XIAOZE_APPROVAL_DEFAULT_REJECT_REASON = "在小泽对话中被拒绝";

export function ApprovalTrigger({ onOpen }: { onOpen: () => void }) {
  return <DesignProvider>
    <div className="xiaoze-approval-trigger">
      <p>请先处理当前提案，或新建对话。</p>
      <Button {...actionStyle("outline")} htmlType="button" onClick={onOpen}
        data-xiaoze-review="">继续审阅小泽的提案</Button>
    </div>
  </DesignProvider>;
}

type Props = {
  interrupt: XiaozeInterruptPayload;
  resolve: (value: XiaozeApprovalResolveValue) => void | Promise<unknown>;
  open?: boolean;
  onDismiss?: () => void;
  canApprove?: boolean;
  expiresAt?: string;
};

export function XiaozeApprovalCardContent(props: Props) {
  return <ApprovalEditor key={props.interrupt.approvalId} {...props} />;
}

function ApprovalEditor({ interrupt, resolve, open = true, onDismiss, canApprove = true, expiresAt }: Props) {
  const { payload, toolName } = interrupt;
  const knowledge = toolName === "action.createKnowledgeDraft";
  const [value, setValue] = useState((knowledge ? payload.title : payload.targetValue) ?? "");
  const [rejectReason, setRejectReason] = useState("");
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const locked = useRef(false);
  const error = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (failed && open) error.current?.focus();
  }, [failed, open]);
  const deadline = expiresAt === undefined ? Infinity : Date.parse(expiresAt);
  const [expired, setExpired] = useState(() => !(deadline > Date.now()));
  useEffect(() => {
    if (deadline === Infinity) return;
    let timer: number;
    function refresh() {
      const remaining = deadline - Date.now();
      setExpired(!(remaining > 0));
      if (remaining > 0) timer = window.setTimeout(refresh, Math.min(remaining, 2 ** 31 - 1));
    }
    refresh();
    return () => window.clearTimeout(timer);
  }, [deadline]);

  const complete = Boolean(interrupt.approvalId && interrupt.toolCallId && (knowledge
    ? payload.contentMarkdown?.trim() && value.length <= 200
    : toolName === "action.submitParameterChange" && payload.projectId && payload.parameterId));
  const blocked = !complete || !canApprove || !value.trim();

  async function decide(decision: XiaozeApprovalResolveValue["decision"], trigger: HTMLElement) {
    if (locked.current || (decision === "approve" && blocked)) return;
    if (!(deadline > Date.now())) {
      setExpired(true);
      return;
    }
    locked.current = true;
    trigger.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
    setPending(true);
    setFailed(false);
    try {
      await resolve(decision === "reject"
        ? { decision, reason: rejectReason.trim() || XIAOZE_APPROVAL_DEFAULT_REJECT_REASON }
        : { decision, editedArgs: knowledge ? { ...payload, title: value } :
          { ...payload, targetValue: value, reason: payload.reason ?? "" } });
      // A successful resume removes this proposal. Stay locked until unmount.
    } catch {
      locked.current = false;
      setPending(false);
      setFailed(true);
    }
  }

  return <DesignProvider>
    <ModalDialog open={open} describedBy className="confirm-dialog xiaoze-approval"
      backdropClassName="xiaoze-approval-backdrop" onDismiss={pending ? undefined : onDismiss}>
      {({ titleId, descriptionId }) => (
        <div data-testid="xiaoze-approval-card" aria-busy={pending}>
          <header>
            <h2 id={titleId}>{knowledge ? "确认创建知识草稿" : "确认参数变更"}</h2>
            <p id={descriptionId}>{knowledge
              ? "批准只创建草稿。需人工在知识库发布后，内容才会进入检索。"
              : "批准后将提交变更请求，仍需经过项目审核，不会直接修改参数。"}</p>
          </header>
          <div className="confirm-dialog__scroll">
            {knowledge ? <>
              <label htmlFor="xiaoze-knowledge-draft-title">草稿标题</label>
              <Input id="xiaoze-knowledge-draft-title" value={value} readOnly={pending}
                onChange={event => setValue(event.target.value)} />
              <p><strong>标签</strong> {payload.tags?.join("、") || "—"}</p>
              {payload.sourceLogId && <p><strong>来源分析</strong> {payload.sourceLogId}</p>}
              {typeof payload.sourceReloadRunId === "string" && <p><strong>来源调试记录</strong> {payload.sourceReloadRunId}</p>}
              <strong>内容预览</strong>
              {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Keyboard users need to scroll the full draft. */}
              <pre role="region" tabIndex={0} aria-label="草稿全文">{payload.contentMarkdown}</pre>
            </> : <>
              <p><strong>项目</strong> {payload.projectId ?? "—"}</p>
              <p><strong>参数</strong> {payload.parameterId ?? "—"}</p>
              <label htmlFor="xiaoze-target-value">目标值</label>
              <Input.TextArea id="xiaoze-target-value" rows={2} value={value} readOnly={pending}
                onChange={event => setValue(event.target.value)} />
              {payload.reason?.trim() && <div role="note" aria-label="变更理由">
                <strong>变更理由</strong><p>{payload.reason.trim()}</p>
              </div>}
            </>}
            {interrupt.citations?.length > 0 && <ul className="agent-citation-list">
              {interrupt.citations.map(citation => <li key={citation.id}>
                {citation.href ? <a href={citation.href}>{citation.label}</a> : citation.label}
              </li>)}
            </ul>}
            <label htmlFor="xiaoze-reject-reason">拒绝理由（可选）</label>
            <Input.TextArea id="xiaoze-reject-reason" aria-label="拒绝理由" value={rejectReason} rows={2}
              readOnly={pending} placeholder="仅在拒绝时发送" onChange={event => setRejectReason(event.target.value)} />
          </div>
          <footer>
            {expired ? <p role="alert">提案已过期，请新建对话让小泽重新生成。</p>
              : failed ? <p ref={error} tabIndex={-1} role="alert">未确认提交结果，输入已保留。请核对提案状态后重试。</p>
              : !canApprove ? <p role="alert">当前没有此操作的编辑权限，无法批准。</p>
              : !complete || !value.trim() ? <p role="alert">{knowledge && value.length > 200
                ? "草稿标题不能超过 200 个字符。" : "提案信息不完整，无法批准。"}</p> : null}
            <div className="dialog-actions">
              {onDismiss && <Button {...actionStyle("ghost")} htmlType="button" disabled={pending} onClick={onDismiss}>稍后处理</Button>}
              <Button {...actionStyle("outline")} htmlType="button" disabled={pending || expired}
                onClick={event => void decide("reject", event.currentTarget)}>拒绝</Button>
              <Button {...actionStyle("primary")} htmlType="button" disabled={pending || expired || blocked}
                onClick={event => void decide("approve", event.currentTarget)}>批准</Button>
            </div>
            {pending && <span role="status">正在提交决定…</span>}
          </footer>
        </div>
      )}
    </ModalDialog>
  </DesignProvider>;
}
