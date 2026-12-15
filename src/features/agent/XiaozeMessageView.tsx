import type { ComponentProps } from "react";
import type { CopilotChatMessageView } from "@copilotkit/react-core/v2";
import { ErrorBoundary } from "@/components/common/ErrorBoundary";
import { usePopupModule } from "./usePopupModule";

export { shouldShowXiaozeWelcomePanel } from "./xiaozeWelcomeRules";

// Copilot mounts this slot only in the open popup. Keep the streaming renderer
// and themed content out of the launcher and off the synchronous app graph.
const loadConversation = () => import("./XiaozeConversation");

export function XiaozeMessageView(props: ComponentProps<typeof CopilotChatMessageView>) {
  const conversation = usePopupModule(loadConversation);
  if (conversation === undefined) return <p role="status">正在加载对话…</p>;
  if (conversation === null) return <p role="alert">对话加载失败，请关闭后重新打开。</p>;
  const Conversation = conversation.default;
  return (
    <ErrorBoundary fallback={() => <p role="alert">对话加载失败，请刷新页面后重试。</p>}>
      <Conversation {...props} />
    </ErrorBoundary>
  );
}
