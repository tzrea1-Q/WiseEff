import type { Queryable } from "../../shared/database/client";

// $1 is the operating organization. Resolve each configuration's effective
// revision before joining versions so removing a platform never revives an old
// binding. Different versions of a platform share the same organization/name.
export const projectPlatformJoin = `
  left join (
    select cs.organization_id, cs.project_id, array_agg(distinct v.name order by v.name) as names
    from public.dts_config_set cs
    cross join lateral (
      select r.platform_version_id
      from public.dts_config_revisions r
      where r.config_set_id = cs.id and r.organization_id = cs.organization_id and r.project_id = cs.project_id
        and r.status in ('resolved', 'validated', 'compiled', 'pending_approval')
      order by r.revision_number desc limit 1
    ) effective
    join public.dts_platform_versions v
      on v.id = effective.platform_version_id and v.organization_id = cs.organization_id
    where cs.organization_id = $1
    group by cs.organization_id, cs.project_id
  ) platforms on platforms.organization_id = p.organization_id and platforms.project_id = p.id
`;

/** Organization administration and catalog comparisons include archived projects. */
export async function listProjectCandidates(db: Queryable, organizationId: string) {
  return (await db.query<{ id: string; name: string; platformNames: string[] }>(`
    select p.id, p.name, coalesce(platforms.names, '{}'::text[]) as "platformNames"
    from public.projects p
    ${projectPlatformJoin}
    where p.organization_id = $1 order by p.name, p.id
  `, [organizationId])).rows;
}
