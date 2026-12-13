import type pg from "pg";
import type { UsageQueryable, UsageSummarizeQuery } from "./types";

export type UsageRow = {
  definition_id: string;
  project_id?: string;
  project_count: string;
  current_value_count: string;
  valid?: boolean | null;
  projects?: string | null;
  instances?: string | null;
};

type Project = { stamp: string; rows: UsageRow[] };
type Projects = Map<string, Project>;
type Page = { projects: Projects; totals: UsageRow[] };
const refreshing = new WeakMap<pg.Pool, Map<string, Promise<UsageRow[]>>>();
const pagesByPool = new WeakMap<pg.Pool, Map<string, Page>>();
const maxPages = 8;
const maxCells = 15000;

// Only additive quantities cross the project boundary. An invalid current
// witness in any project still makes the entire definition unavailable.
function combine(page: Projects) {
  const totals = new Map<string, UsageRow>();
  for (const project of page.values()) {
    for (const row of project.rows) {
      const prior = totals.get(row.definition_id);
      totals.set(row.definition_id, {
        definition_id: row.definition_id,
        project_count: String(Number(prior?.project_count ?? 0) + Number(row.project_count)),
        current_value_count: String(Number(prior?.current_value_count ?? 0) + Number(row.current_value_count)),
        valid: prior?.valid !== false && row.valid !== false,
        projects: String(Number(prior?.projects ?? 0) + Number(row.projects ?? 0)),
        instances: String(Number(prior?.instances ?? 0) + Number(row.instances ?? 0)),
      });
    }
  }
  return [...totals.values()];
}

// Stamp lookup and recomputation must share one repeatable-read snapshot.
// Pages are replaced, never mutated in place, so overlapping requests with
// different snapshots can at worst cause an extra refresh on the next read.
export async function readProjectRollup(
  pool: pg.Pool,
  client: UsageQueryable,
  query: UsageSummarizeQuery,
  read: (projectIds: string[] | null) => Promise<UsageRow[]>,
): Promise<{ rows: UsageRow[] | Promise<UsageRow[]> }> {
  const definitions = [...new Set(query.definitionIds)].sort();
  if (!definitions.length || definitions.length > 100) return { rows: await read(null) };
  const limit = Math.floor(maxCells / definitions.length);
  const { rows } = await client.query<{ id: string; stamp: string; reader: string }>(`
    with epochs as materialized (
      select bucket, string_agg(writer::text || '=' || epoch::text, ',' order by writer) as stamp
      from parameter_catalog.project_usage_epochs group by bucket
    )
    select p.id, current_user as reader,
      coalesce((select stamp from epochs where bucket='*'), '') || '/' || coalesce(e.stamp, '') as stamp
    from public.projects p left join epochs e on e.bucket=md5(p.id)
    where p.organization_id=$1 order by p.id limit $2`, [query.organizationId, limit + 1]);
  if (rows.length > limit) return { rows: await read(null) };
  if (!rows.length) return { rows: [] };
  // Only all-project reads reach this point. Principal authorization is checked
  // on every request. The SQL result depends on database role and organization,
  // never on the individual principal within this scope.
  const key = JSON.stringify([rows[0]!.reader, query.organizationId,
    query.configurationProjectId !== undefined, definitions]);
  const pages = pagesByPool.get(pool) ?? new Map<string, Page>();
  pagesByPool.set(pool, pages);
  const cached = pages.get(key);
  const next: Projects = new Map();
  const dirty: string[] = [];
  for (const { id, stamp } of rows) {
    const project = cached?.projects.get(id);
    if (project?.stamp === stamp) next.set(id, project);
    else {
      dirty.push(id);
      next.set(id, { stamp, rows: [] });
    }
  }
  if (!dirty.length && cached && cached.projects.size === next.size) {
    pages.delete(key);
    pages.set(key, cached);
    return { rows: cached.totals };
  }

  const pending = refreshing.get(pool) ?? new Map<string, Promise<UsageRow[]>>();
  refreshing.set(pool, pending);
  const version = JSON.stringify([key, rows.map(({ id, stamp }) => [id, stamp])]);
  const shared = pending.get(version);
  // Followers can close their read transaction and release the connection
  // immediately. The leader alone needs a connection for the evidence query.
  if (shared) return { rows: shared };
  const refresh = async () => {
    if (dirty.length) {
      for (const row of await read(dirty)) {
        const project = row.project_id && next.get(row.project_id);
        if (!project) throw new Error("Unexpected project in usage summary");
        project.rows.push(row);
      }
    }
    const totals = combine(next);
    pages.delete(key);
    if (pages.size >= maxPages) pages.delete(pages.keys().next().value!);
    pages.set(key, { projects: next, totals });
    return totals;
  };
  const promise = refresh();
  pending.set(version, promise);
  try {
    return { rows: await promise };
  } finally {
    pending.delete(version);
  }
}
