import type { Database } from "../../../shared/database/client";
import { CATALOG_SYNCHRONIZER_ROLE, quoteIdent } from "../../catalog-kernel/security/catalogRoleManifest";

type Project = { organizationId: string; projectId: string };
type Log = (fields: Record<string, string | number | boolean | null>) => void;

const BATCH_SIZE = 100;
const BETWEEN_PROJECTS_MS = 250;
const BETWEEN_SWEEPS_MS = 60_000;

export function adoptProjectDtsDefinitionRevisions(db: Database, project: Project, limit = BATCH_SIZE): Promise<number> {
  return db.transaction(async tx => {
    await tx.query(`set local role ${quoteIdent(CATALOG_SYNCHRONIZER_ROLE)}`);
    await tx.query("set local lock_timeout = '1s'");
    const result = await tx.query<{ adopted: number }>(
      "select parameter_catalog.adopt_project_dts_definition_revisions($1, $2, $3) as adopted",
      [project.organizationId, project.projectId, limit],
    );
    return result.rows[0]!.adopted;
  });
}

/** Reconcile already-published and future heads, independently of the publication job lease. */
export function startProjectRevisionAdoptionLoop(db: Database, log: Log): () => void {
  let afterProjectId: string | null = null;
  let hasFullBatch = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;

  const tick = async () => {
    let delay = BETWEEN_PROJECTS_MS;
    let project: Project | undefined;
    try {
      // The manager LOGIN has read access to projects. Each write is separately
      // scoped to the returned organization/project pair by the adoption function.
      const result = await db.query<Project>(
        `select organization_id as "organizationId", id as "projectId" from public.projects
          where ($1::text is null or id > $1) order by id limit 1`, [afterProjectId],
      );
      if (stopped) return;
      project = result.rows[0];
      if (project) {
        // Even a busy or failing project must not prevent later projects from running.
        afterProjectId = project.projectId;
        const adopted = await adoptProjectDtsDefinitionRevisions(db, project);
        if (adopted > 0) log({ event: "project-definition-revisions-adopted", ...project, adopted });
        if (adopted === BATCH_SIZE) hasFullBatch = true;
      } else {
        afterProjectId = null;
        delay = hasFullBatch ? BETWEEN_PROJECTS_MS : BETWEEN_SWEEPS_MS;
        hasFullBatch = false;
      }
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : null;
      log({
        event: "project-definition-adoption-error", ...project,
        reasonClass: error instanceof Error ? error.name : "unknown",
        code: typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : null,
      });
      if (!project) delay = BETWEEN_SWEEPS_MS;
    }
    if (!stopped) timer = setTimeout(() => void tick(), delay);
  };

  void tick();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
