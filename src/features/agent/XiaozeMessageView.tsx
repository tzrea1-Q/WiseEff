import { lazy, Suspense, type ComponentProps } from "react";
import type { CopilotChatMessageView } from "@copilotkit/react-core/v2";
import { ErrorBoundary } from "@/components/common/ErrorBoundary";

export { shouldShowXiaozeWelcomePanel } from "./xiaozeWelcomeRules";

// Copilot mounts this slot only in the open popup. Keep the streaming renderer
// and themed content out of the launcher and off the synchronous app graph.
const Conversation = lazy(() => import("./XiaozeConversation"));

export function XiaozeMessageView(props: ComponentProps<typeof CopilotChatMessageView>) {
  return (
    <ErrorBoundary fallback={() => <p role="alert">对话加载失败，请刷新页面后重试。</p>}>
      <Suspense fallback={<p role="status">正在加载对话…</p>}>
        <Conversation {...props} />
      </Suspense>
    </ErrorBoundary>
  );
}
