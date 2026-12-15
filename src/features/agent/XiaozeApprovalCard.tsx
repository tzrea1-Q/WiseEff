import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { useAgent, useCopilotChatConfiguration, useCopilotKit } from "@copilotkit/react-core/v2";
import type { XiaozeInterruptPayload } from "@wiseeff/xiaoze-protocol";
import { ErrorBoundary } from "@/components/common/ErrorBoundary";
import type { XiaozeApprovalResolveValue } from "./XiaozeApprovalCardContent";

const Approval = lazy(() => import("./XiaozeApprovalCardContent").then(module => ({
  default: module.XiaozeApprovalCardContent
})));
const Trigger = lazy(() => import("./XiaozeApprovalCardContent").then(module => ({
  default: module.ApprovalTrigger
})));

type Proposal = { interrupt: XiaozeInterruptPayload; expiresAt?: string };

// CopilotKit clears useInterrupt at run start, even on a failed resume. Read the
// AG-UI pending interrupt after finalization instead. Keep a single editor alive
// outside the popup's transient message list until AG-UI settles this proposal.
export function XiaozeApprovalCard({ threadId, permissions, children }: {
  threadId: string;
  permissions?: readonly string[] | null;
  children: (review?: ReactNode) => ReactNode;
}) {
  const { agent } = useAgent({ agentId: "default", updates: [] });
  const { copilotkit } = useCopilotKit();
  const configuration = useCopilotChatConfiguration();
  const [proposal, setProposal] = useState<Proposal & { threadId: string }>();
  const [deferredId, setDeferredId] = useState<string>();
  useEffect(() => {
    if (deferredId && configuration?.isModalOpen) {
      document.querySelector<HTMLElement>("[data-xiaoze-review]")?.focus();
    }
  }, [deferredId, configuration?.isModalOpen]);

  if (proposal && proposal.threadId !== threadId) {
    setProposal(undefined);
    setDeferredId(undefined);
  }

  useEffect(() => {
    const subscription = agent.subscribe({
      onRunFinalized: ({ input }) => {
        if (input.threadId !== threadId || agent.threadId !== threadId) return;
        const pending = agent.pendingInterrupts[0];
        const interrupt = pending?.metadata as XiaozeInterruptPayload | undefined;
        if (!pending || !interrupt?.approvalId || pending.id !== interrupt.approvalId || !interrupt.payload) {
          setProposal(undefined);
          return;
        }
        setProposal({ threadId, interrupt, expiresAt: pending.expiresAt });
      }
    });
    return () => subscription.unsubscribe();
  }, [agent, threadId]);

  // AG-UI will reject a normal message until the interrupt is resolved.
  // Replace just the composer, keeping chat and scroll position mounted.
  const review = proposal && <ErrorBoundary fallback={() => <p role="alert">请刷新后核对提案。</p>}>
    <Suspense fallback={<span role="status">正在加载审批面板…</span>}>
      <Trigger onOpen={() => setDeferredId(undefined)} />
    </Suspense>
  </ErrorBoundary>;

  return <>
    {children(review)}
    {proposal && <PendingApproval proposal={proposal} visible={Boolean(configuration?.isModalOpen) &&
      deferredId !== proposal.interrupt.approvalId} onDismiss={() => setDeferredId(proposal.interrupt.approvalId)}
      resolve={resolve} permissions={permissions} />}
  </>;

  async function resolve(value: XiaozeApprovalResolveValue) {
    if (!proposal) throw new Error("stale");
    const { interrupt } = proposal;
    const permission = approvalPermission(interrupt);
    const current = agent.pendingInterrupts[0];
    if (agent.threadId !== threadId || current?.id !== interrupt.approvalId ||
        (current.expiresAt && !(Date.parse(current.expiresAt) > Date.now()))) {
      throw new Error("stale");
    }
    if (agent.isRunning || (value.decision === "approve" && !permissions?.includes(permission))) {
      throw new Error("unavailable");
    }
    await copilotkit.runAgent({ agent, forwardedProps: { command: { resume: value, interruptEvent: interrupt } } });
    // A transport error can resolve with an empty result. Never infer success
    // from the promise alone, nor clear a replacement interrupt.
    if (agent.threadId === threadId && agent.pendingInterrupts[0]?.id === interrupt.approvalId) {
      throw new Error("unresolved");
    }
  }

}

function approvalPermission(interrupt: XiaozeInterruptPayload) {
  return interrupt.toolName === "action.createKnowledgeDraft" ? "knowledge:edit" : "parameter:edit";
}

function PendingApproval({ proposal: { interrupt, expiresAt }, visible, onDismiss, resolve, permissions }: {
  proposal: Proposal;
  visible: boolean;
  onDismiss: () => void;
  resolve: (value: XiaozeApprovalResolveValue) => Promise<void>;
  permissions?: readonly string[] | null;
}) {
  return <ErrorBoundary fallback={() => <p role="alert">审批面板加载失败，请刷新后核对提案。</p>}>
    <Suspense fallback={null}>
      <Approval key={interrupt.approvalId} interrupt={interrupt} resolve={resolve}
        open={visible} onDismiss={onDismiss} expiresAt={expiresAt}
        canApprove={Boolean(permissions?.includes(approvalPermission(interrupt)))} />
    </Suspense>
  </ErrorBoundary>;
}
