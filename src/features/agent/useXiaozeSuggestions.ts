import { useEffect, useMemo, useState } from "react";
import { useScopeKey, useScopeChanged } from "@/hooks/useScopeKey";
import type { Insight } from "@/components/AgentInsightBar";
import { requestXiaozeSuggestions } from "@/infrastructure/http/xiaozeSuggestionsClient";
import { supportsXiaozeProactiveInsightPage } from "./xiaozeProactiveInsights";
import { useXiaozePageContextValue } from "./xiaozePageContext";
import { dispatchXiaozeOpenHandoff } from "./xiaozeOpenHandoff";
import { createDefaultApiClient } from "@/infrastructure/http/defaultApiClient";

export function useXiaozeSuggestions(options: { enabled: boolean; organizationId?: string }) {
  const { enabled, organizationId } = options;
  const { path, pageKey, projectId, projectName } = useXiaozePageContextValue() ?? {};
  const client = useMemo(() => createDefaultApiClient({ organizationId }), [organizationId]);
  const scope = useScopeKey(enabled, client, path, pageKey, projectId, projectName);
  const [result, setResult] = useState<{ scope: number; insights: Insight[] }>();
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);
  if (useScopeChanged(organizationId)) setDismissedIds([]);

  useEffect(() => {
    if (!enabled || !projectId || !pageKey || !supportsXiaozeProactiveInsightPage(pageKey)) return;
    const controller = new AbortController();
    const { signal } = controller;
    // A full page unload may reject fetch without unmounting the hook.
    const abort = () => controller.abort();
    window.addEventListener("pagehide", abort);
    void requestXiaozeSuggestions({ path, pageKey, projectId, projectName }, client, signal).then((suggestions) => {
      if (signal.aborted) return;
      setResult({
        scope,
        insights: suggestions.map((item) => ({
          id: item.id,
          variant: item.tone,
          headline: item.headline,
          meta: item.meta,
          actions: [
            {
              id: `${item.id}-ask`,
              label: "问小泽",
              variant: "primary",
              onClick: () => {
                dispatchXiaozeOpenHandoff(item.headline);
              }
            }
          ]
        }))
      });
    }).catch((error: unknown) => {
      if (signal.aborted || (error as { name?: unknown } | null)?.name === "AbortError") return;
      setResult({ scope, insights: [] });
      console.error("Failed to load Xiaoze suggestions.", error);
    });
    return () => {
      window.removeEventListener("pagehide", abort);
      controller.abort();
    };
  }, [enabled, client, path, pageKey, projectId, projectName, scope]);

  const visibleInsights = useMemo(
    () => result?.scope === scope ? result.insights.filter((item) => !dismissedIds.includes(item.id)) : [],
    [dismissedIds, result, scope]
  );

  return {
    insights: visibleInsights,
    dismissedIds,
    dismiss: (id: string) => setDismissedIds((previous) => [...previous, id])
  };
}
