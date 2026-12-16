import type { PrototypeState } from "@/domain/prototype/types";
import { createOrderedFilter, type SearchProfile } from "@/lib/search";
import type { ReviewInboxRow } from "./ReviewInbox";

type Parameter = PrototypeState["parameters"][number];

// Approval order comes from the authorized requests, not the queue's date sort.
// An unfiltered pending view already contains every candidate.
export function matchBatchRequests<T extends { id: string }>(
  candidates: T[], filtered: readonly Pick<ReviewInboxRow, "id" | "kind">[] | null
) {
  if (!filtered || !candidates.length) return candidates;
  const ids = new Set<string>();
  for (const row of filtered) if (row.kind === "legacy") ids.add(row.id);
  return candidates.filter(request => ids.has(request.id));
}

// Reuse the index while individual boxes change. Resolve the ordered list only
// when the user opens the confirmation, from the same filtered snapshot.
export function indexBatchSelection<T extends { id: string }>(matches: readonly T[]) {
  const counts = new Map<string, number>();
  for (const { id } of matches) counts.set(id, (counts.get(id) ?? 0) + 1);
  return {
    has: (id: string) => counts.has(id),
    count(selected: ReadonlySet<string>) {
      let total = 0;
      if (selected.size < counts.size) {
        for (const id of selected) total += counts.get(id) ?? 0;
      } else {
        for (const [id, count] of counts) if (selected.has(id)) total += count;
      }
      return total;
    },
    targets: (selected: ReadonlySet<string>) => matches.filter(request => selected.has(request.id))
  };
}

function projectParameters() {
  const list: Parameter[] = [];
  let ids: Map<string, Parameter> | undefined;
  let modules: Map<string, Parameter> | undefined;
  return {
    list,
    get byId() {
      if (!ids) {
        ids = new Map();
        for (const item of list) ids.set(item.id, item);
      }
      return ids;
    },
    get byModule() {
      if (!modules) {
        modules = new Map();
        for (const item of list) {
          if (!modules.has(item.module)) modules.set(item.module, item);
        }
      }
      return modules;
    }
  };
}

// Group once on first use. A legacy-only inbox can render without reading
// parameters. Canonical details and module filters need different lookups.
export function indexReviewParameters(parameters: readonly Parameter[], scope?: readonly string[]) {
  const allowed = scope && new Set(scope);
  let projects: Map<string, ReturnType<typeof projectParameters>> | undefined;
  return {
    get(id: string) {
      if (allowed && !allowed.has(id)) return undefined;
      if (!projects) {
        projects = new Map();
        for (const item of parameters) {
          if (allowed && !allowed.has(item.projectId)) continue;
          let project = projects.get(item.projectId);
          if (!project) {
            project = projectParameters();
            projects.set(item.projectId, project);
          }
          project.list.push(item);
        }
      }
      return projects.get(id);
    }
  };
}

const searchProfile: SearchProfile<ReviewInboxRow> = { fields: [
  { name: "request", weight: 5, getValues: (row) => [row.id, row.title, row.objectLabel, row.changeSummary] },
  { name: "context", weight: 2, getValues: (row) => [row.project, row.module, row.submitter, row.assignedTo, row.status] }
] };

// One pass across both views preserves the original first label and lets the
// picker disambiguate project names without scanning the queue for each option.
export function reviewProjectLabels(rows: readonly ReviewInboxRow[]) {
  const names = new Map<string, string>();
  const owners = new Map<string, string>();
  const duplicates = new Set<string>();
  for (const { projectId, project } of rows) {
    if (!names.has(projectId)) names.set(projectId, project);
    if (!owners.has(project)) owners.set(project, projectId);
    else if (owners.get(project) !== projectId) duplicates.add(project);
  }
  return {
    names,
    option(id: string) {
      const name = names.get(id) ?? id;
      return duplicates.has(name) ? `${name}（${id}）` : name;
    }
  };
}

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
