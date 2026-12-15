import { AgentInsightBar } from "@/components/AgentInsightBar";
import { useXiaozeSuggestions } from "./useXiaozeSuggestions";

export function XiaozeProactiveInsights({ enabled, organizationId }: { enabled: boolean; organizationId?: string }) {
  const { insights, dismissedIds, dismiss } = useXiaozeSuggestions({ enabled, organizationId });
  return (
    <AgentInsightBar
      eyebrow="小泽建议"
      items={insights}
      persistKey="xiaoze-proactive-insights"
      dismissedIds={dismissedIds}
      onDismiss={dismiss}
    />
  );
}
