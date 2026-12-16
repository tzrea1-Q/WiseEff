import type { ParameterReviewDecisionRecord } from "@/domain/prototype/types";

export function latestDecisionsByRequest(decisions: readonly ParameterReviewDecisionRecord[]) {
  const latest = new Map<string, ParameterReviewDecisionRecord>();
  for (const decision of decisions) {
    const previous = latest.get(decision.requestId);
    if (!previous || decision.createdAt.localeCompare(previous.createdAt) > 0) {
      latest.set(decision.requestId, decision);
    }
  }
  return latest;
}
