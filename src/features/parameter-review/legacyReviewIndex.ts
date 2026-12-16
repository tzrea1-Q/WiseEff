import type { ChangeRequest, ParameterReviewDecisionRecord, PrototypeState } from "@/domain/prototype/types";

type Parameter = PrototypeState["parameters"][number];

// A request may predate project IDs. Keep the first match for that historical
// fallback, but never fall back to another project for an explicit project ID.
export function indexLegacyReviewParameters(
  parameters: readonly Parameter[], requests: readonly Pick<ChangeRequest, "parameterId">[]
) {
  const wanted = new Set(requests.map(request => request.parameterId));
  const first = new Map<string, Parameter>();
  const byProject = new Map<string, Map<string, Parameter>>();
  if (wanted.size) {
    for (const parameter of parameters) {
      if (!wanted.has(parameter.id)) continue;
      if (!first.has(parameter.id)) first.set(parameter.id, parameter);
      let project = byProject.get(parameter.projectId);
      if (!project) {
        project = new Map();
        byProject.set(parameter.projectId, project);
      }
      if (!project.has(parameter.id)) project.set(parameter.id, parameter);
    }
  }
  return (id: string, projectId?: string) => projectId ? byProject.get(projectId)?.get(id) : first.get(id);
}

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
