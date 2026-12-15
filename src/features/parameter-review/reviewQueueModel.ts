import type { PrototypeState } from "@/domain/prototype/types";
import { createOrderedFilter, type SearchProfile } from "@/lib/search";
import type { ReviewInboxRow } from "./ReviewInbox";

type Parameter = PrototypeState["parameters"][number];

export function indexReviewParameters(parameters: Parameter[], scope?: readonly string[]) {
  const allowed = scope && new Set(scope);
  const projects = new Map<string, {
    list: Parameter[];
    byId: Map<string, Parameter>;
    byModule: Map<string, Parameter>;
  }>();
  for (const item of parameters) {
    if (allowed && !allowed.has(item.projectId)) continue;
    let project = projects.get(item.projectId);
    if (!project) {
      project = { list: [], byId: new Map(), byModule: new Map() };
      projects.set(item.projectId, project);
    }
    project.list.push(item);
    project.byId.set(item.id, item);
    // Preserve the old first-match fallback for legacy requests without IDs.
    if (!project.byModule.has(item.module)) project.byModule.set(item.module, item);
  }
  return projects;
}

const searchProfile: SearchProfile<ReviewInboxRow> = { fields: [
  { name: "request", weight: 5, getValues: (row) => [row.id, row.title, row.objectLabel, row.changeSummary] },
  { name: "context", weight: 2, getValues: (row) => [row.project, row.module, row.submitter, row.assignedTo, row.status] }
] };

export function buildReviewQueue(rows: ReviewInboxRow[], view: ReviewInboxRow["view"]) {
  // Parse each date once. Searching retains the queue order even for ties.
  const dated = rows.filter(row => row.view === view).map(row => ({
    row, time: Date.parse(view === "pending" ? row.createdAt : row.handledAt || row.createdAt) || 0
  }));
  dated.sort((a, b) => view === "pending" ? a.time - b.time : b.time - a.time);
  const ordered = dated.map(({ row }) => row);
  let index: ReturnType<typeof createOrderedFilter<ReviewInboxRow>> | undefined;
  return (text: string) => {
    if (!text.trim()) return ordered;
    index ??= createOrderedFilter(ordered, searchProfile);
    return index(text);
  };
}
