import {
  CatalogSubjectId,
  serializeContract,
  type ContractJsonValue,
} from "../../parameter-catalog-contract/index";
import type { Queryable } from "../../../shared/database/client";

import { assertOrgScope, fail, isUsableToken, runQuery } from "./client";
import { emptyReasonForView, mapRegistrationMethod, mapRegistrationStatus } from "./mapping";
import { loadReviewCountsBySubject } from "./reviewCounts";
import { expandDefinitionSelection, selectSubjectIdsFromRows } from "./selection";
import type {
  CatalogRegistrationProjection,
  DefinitionIdSelection,
  DefinitionSelectionQuery,
  GetPlacementQuery,
  GetRegistrationQuery,
  GovernancePlacementRecord,
  GovernanceQueryable,
  GovernanceQueryFailure,
  GovernanceRegistrationRecord,
  ListRegistrationsQuery,
  PlacementSubtreeSelection,
  PlacementSubtreeSelectionQuery,
  ProjectRegistrationsQuery,
  RegistrationList,
  RegistrationProjectionPage,
  RegistrationSelectionQuery,
  Result,
  SubjectIdSelection,
} from "./types";
import { GOVERNANCE_CURRENT_PROJECTION_SEMANTICS } from "./types";

type RegistrationJoinRow = {
  id: string;
  organization_id: string;
  subject_id: string;
  display_alias: string | null;
  owner_subject_id: string | null;
  status: string;
  registration_method: string;
  current_placement_id: string;
  registration_version: string;
  placement_id: string | null;
  module_id: string | null;
  module_name: string | null;
  parent_placement_id: string | null;
  placement_version: string;
};

const LIST_LIMIT_MAX = 100;
const LIST_LIMIT_DEFAULT = 50;

export type ModuleRegistryFact = {
  module_id: string;
  subject_id: string;
  binding_id: string | null;
};

/** Resolve a legacy attribution identity only when all matching registrations agree. */
export async function findEffectiveModuleForLegacyAttribution(
  client: Queryable, organizationId: string, attributionSubjectId: string,
): Promise<string | null> {
  const result = await client.query<{ module_id: string }>(`select distinct effective.module_id
    from public.attribution_subjects legacy
    join parameter_catalog.catalog_subjects subject on
      (lower(legacy.source_key) = 'compatible:' || lower(subject.canonical_key) and subject.kind = 'driver') or
      (lower(legacy.source_key) = 'nodetype:' || lower(subject.canonical_key) and subject.kind = 'node-type')
    join parameter_catalog.organization_subject_registrations registration
      on registration.organization_id=$1 and registration.subject_id=subject.id and registration.status='active'
    join parameter_catalog.registration_effective_module effective on effective.registration_id=registration.id
      and effective.organization_id=registration.organization_id
    join public.parameter_modules module on module.id=effective.module_id and module.organization_id=$1
      and module.archived_at is null and (module.kind='business' or (module.kind='unclassified' and module.parent_id is null))
    where legacy.id=$2 and (legacy.organization_id is null or legacy.organization_id=$1)`, [organizationId, attributionSubjectId]);
  return result.rows.length === 1 ? result.rows[0]!.module_id : null;
}

/** Resolve retained technical-module mappings without writing or selecting a technical destination. */
export async function resolveLegacyModuleDestination(
  client: Queryable, organizationId: string, moduleId: string,
): Promise<{ evidence: boolean; destinations: (string | null)[]; ancestor: string | null }> {
  const result = await client.query<{ evidence: boolean; destinations: (string | null)[]; ancestor: string | null }>(`
    with recursive ancestors as (
      select id,parent_id,kind,archived_at,0 as distance,array[id] as visited
        from public.parameter_modules where organization_id=$1 and id=$2
      union all
      select parent.id,parent.parent_id,parent.kind,parent.archived_at,ancestors.distance+1,ancestors.visited || parent.id
        from ancestors join public.parameter_modules parent on parent.id=ancestors.parent_id and parent.organization_id=$1
       where not parent.id=any(ancestors.visited)
    ), migrated as (
      select distinct evidence.registration_id
        from parameter_catalog.module_structure_migration_map evidence
       where evidence.organization_id=$1 and evidence.module_id=$2
         and evidence.action in ('move-placement','structural-placement')
    ), targets as (
      select distinct target.id
        from migrated
        left join parameter_catalog.organization_subject_registrations registration
          on registration.id=migrated.registration_id and registration.organization_id=$1
        left join parameter_catalog.registration_effective_module effective
          on effective.registration_id=registration.id and effective.organization_id=$1
        left join public.parameter_modules target on target.id=effective.module_id and target.organization_id=$1
          and target.archived_at is null and (target.kind='business' or (target.kind='unclassified' and target.parent_id is null))
    ) select exists(select 1 from migrated) as evidence,
      array(select id from targets order by id) as destinations,
      (select id from ancestors where distance>0 and archived_at is null
        and (kind='business' or (kind='unclassified' and parent_id is null)) order by distance limit 1) as ancestor`,
  [organizationId, moduleId]);
  return result.rows[0] ?? { evidence: false, destinations: [], ancestor: null };
}

/** Current Binding references for one module, scoped to its current Registration Placement. */
export async function countCurrentBindingsForModule(
  client: Queryable,
  query: { organizationId: string; moduleId: string },
): Promise<number> {
  const result = await client.query<{ count: string }>(
    `select count(*)::text as count
       from parameter_catalog.organization_subject_registrations registration
       join parameter_catalog.registration_effective_module placement
         on placement.registration_id = registration.id
        and placement.organization_id = registration.organization_id
       join parameter_catalog.current_project_parameter_bindings binding
         on binding.registration_id = registration.id
        and binding.organization_id = registration.organization_id
      where registration.organization_id = $1
        and registration.status = 'active'
        and placement.module_id = $2`,
    [query.organizationId, query.moduleId],
  );
  return Number(result.rows[0]?.count ?? 0);
}

/** Retained Placement rows may have no module after a taxonomy leaf is deleted. */
export async function countSubjectPlacementsForModules(
  client: Queryable,
  query: { organizationId: string; moduleIds: readonly string[] },
): Promise<number> {
  if (query.moduleIds.length === 0) return 0;
  const result = await client.query<{ count: string }>(
    `select count(*)::text as count
       from parameter_catalog.subject_placements
      where organization_id = $1
        and module_id = any($2::text[])`,
    [query.organizationId, [...query.moduleIds]],
  );
  return Number(result.rows[0]?.count ?? 0);
}

/** Current registration, placement, and Binding facts for the shared module tree. */
export async function listModuleRegistryFacts(
  client: Queryable,
  organizationId: string,
): Promise<ModuleRegistryFact[]> {
  const result = await client.query<ModuleRegistryFact>(
    `with registered_modules as (
           select registration.id as registration_id,
                  registration.subject_id,
                  effective.module_id
             from parameter_catalog.organization_subject_registrations registration
             join parameter_catalog.registration_effective_module effective
               on effective.registration_id = registration.id
              and effective.organization_id = registration.organization_id
            where registration.organization_id = $1
              and registration.status = 'active'
              and effective.module_id is not null
         )
         select registered.module_id,
                registered.subject_id,
                binding.id as binding_id
           from registered_modules registered
           left join parameter_catalog.current_project_parameter_bindings binding
             on binding.registration_id = registered.registration_id
            and binding.organization_id = $1`,
    [organizationId],
  );
  return result.rows;
}

const registrationSelect = `
  select
    registration.id,
    registration.organization_id,
    registration.subject_id,
    registration.display_alias,
    coalesce(registration.owner_subject_id, case when membership.rules_snapshot is null then subject.owner_subject_id
      else membership.rules_snapshot->>'ownerSubjectId' end) as owner_subject_id,
    registration.status,
    registration.registration_method,
    registration.current_placement_id,
    (extract(epoch from registration.updated_at) * 1000000)::bigint::text as registration_version,
    placement.id as placement_id,
    (extract(epoch from placement.updated_at) * 1000000)::bigint::text as placement_version,
    effective.module_id,
    module.name as module_name,
    parent_placement.id as parent_placement_id
  from parameter_catalog.organization_subject_registrations registration
  join parameter_catalog.catalog_subjects subject on subject.id = registration.subject_id
  left join parameter_catalog.catalog_release_subjects membership on membership.subject_id=subject.id
    and membership.release_id=(select current_catalog_release_id from parameter_catalog.catalog_state)
  left join parameter_catalog.subject_placements placement
    on placement.id = registration.current_placement_id
   and placement.organization_id = registration.organization_id
  left join parameter_catalog.registration_effective_module effective
    on effective.registration_id = registration.id
   and effective.organization_id = registration.organization_id
  left join public.parameter_modules module
    on module.id = effective.module_id
   and module.organization_id = registration.organization_id
  left join lateral (
    select min(parent.id) as id
    from parameter_catalog.registration_effective_module parent_effective
    join parameter_catalog.subject_placements parent
      on parent.registration_id = parent_effective.registration_id
     and parent.organization_id = parent_effective.organization_id
    where parent_effective.module_id = module.parent_id and parent_effective.organization_id = registration.organization_id
    having count(*) = 1
  ) parent_placement on true
`;

const mapPlacement = (
  row: RegistrationJoinRow,
): Result<GovernancePlacementRecord, GovernanceQueryFailure> => {
  if (!row.placement_id || (row.module_id !== null && !row.module_name)) {
    return fail({
      kind: "missing-required-placement",
      registrationId: row.id,
      subjectId: row.subject_id,
    });
  }
  return {
    ok: true,
    value: {
      id: row.placement_id,
      displayName: row.module_name ?? "未设置模块 (unset)",
      parentPlacementId: row.parent_placement_id,
      ...(row.owner_subject_id ? { ownerSubjectId: row.owner_subject_id, structural: true as const } : {}),
      ...(row.module_id ? { moduleId: row.module_id } : {}),
    },
  };
};

const mapRecord = (
  row: RegistrationJoinRow,
  observedCatalogReleaseId: string,
): Result<GovernanceRegistrationRecord, GovernanceQueryFailure> => {
  const status = mapRegistrationStatus(row.status);
  const method = mapRegistrationMethod(row.registration_method);
  if (!status || !method) {
    return fail({ kind: "invalid-query", reason: "registration-literal" });
  }
  const placement = mapPlacement(row);
  if (!placement.ok) {
    return placement;
  }
  return {
    ok: true,
    value: {
      id: row.id,
      organizationId: row.organization_id,
      subjectId: CatalogSubjectId(row.subject_id),
      ...(row.display_alias ? { displayAlias: row.display_alias } : {}),
      ...(row.owner_subject_id ? { ownerSubjectId: row.owner_subject_id, structural: true as const } : {}),
      status,
      method,
      placement: placement.value,
      catalogReleaseId: observedCatalogReleaseId,
      etag: `${row.id}:${status}:${row.registration_version}`,
    },
  };
};

const mapProjection = (
  row: RegistrationJoinRow,
): Result<CatalogRegistrationProjection, GovernanceQueryFailure> => {
  const status = mapRegistrationStatus(row.status);
  const method = mapRegistrationMethod(row.registration_method);
  if (!status || !method) {
    return fail({ kind: "invalid-query", reason: "registration-literal" });
  }
  const placement = mapPlacement(row);
  if (!placement.ok) {
    return placement;
  }
  return {
    ok: true,
    value: {
      status,
      id: row.id,
      ...(row.display_alias ? { displayAlias: row.display_alias } : {}),
      method,
      placement: placement.value,
    },
  };
};

const loadRowsForSubjects = async (
  client: GovernanceQueryable,
  organizationId: string,
  subjectIds: readonly string[],
): Promise<RegistrationJoinRow[]> => {
  if (subjectIds.length === 0) {
    return [];
  }
  const result = await client.query<RegistrationJoinRow>(
    `${registrationSelect}
      where registration.organization_id = $1
        and registration.subject_id = any($2::text[])`,
    [organizationId, [...subjectIds]],
  );
  return result.rows;
};

const loadRowsForOrg = async (
  client: GovernanceQueryable,
  organizationId: string,
): Promise<RegistrationJoinRow[]> => {
  const result = await client.query<RegistrationJoinRow>(
    `${registrationSelect}
      where registration.organization_id = $1
      order by registration.id asc`,
    [organizationId],
  );
  return result.rows;
};

const encodeListCursor = (payload: {
  organizationId: string;
  principalId: string;
  lastId: string;
}): string =>
  Buffer.from(serializeContract(payload as unknown as ContractJsonValue), "utf8")
    .toString("base64url")
    .replace(/=+$/g, "");

const decodeListCursor = (
  cursor: string,
  organizationId: string,
  principalId: string,
): Result<string, GovernanceQueryFailure> => {
  try {
    const padded = cursor.replace(/-/g, "+").replace(/_/g, "/");
    const pad = padded.length % 4 === 0 ? "" : "=".repeat(4 - (padded.length % 4));
    const parsed = JSON.parse(Buffer.from(`${padded}${pad}`, "base64").toString("utf8")) as {
      organizationId?: unknown;
      principalId?: unknown;
      lastId?: unknown;
    };
    if (
      parsed.organizationId !== organizationId ||
      parsed.principalId !== principalId ||
      !isUsableToken(parsed.lastId)
    ) {
      return fail({ kind: "invalid-cursor", reason: "scope-mismatch" });
    }
    return { ok: true, value: parsed.lastId };
  } catch {
    return fail({ kind: "invalid-cursor", reason: "malformed" });
  }
};

export const projectRegistrations = async (
  source: import("pg").Pool | import("pg").PoolClient | GovernanceQueryable,
  query: ProjectRegistrationsQuery,
): Promise<Result<RegistrationProjectionPage, GovernanceQueryFailure>> => {
  const scoped = assertOrgScope(query.organizationId, query.authScope);
  if (!scoped.ok) return scoped;
  return runQuery(source, "projectRegistrations", async (client) => {
    const rows = await loadRowsForSubjects(client, query.organizationId, query.subjectIds);
    const bySubject = new Map(rows.map((row) => [row.subject_id, row]));
    const reviewCounts = await loadReviewCountsBySubject(
      client,
      query.organizationId,
      query.subjectIds,
      query.observedRelease,
    );
    const projections = [];
    for (const subjectId of query.subjectIds) {
      const row = bySubject.get(subjectId);
      if (!row) {
        projections.push({
          subjectId,
          registration: { status: "unregistered" as const },
          reviewCount: reviewCounts.get(subjectId) ?? 0,
        });
        continue;
      }
      const registration = mapProjection(row);
      if (!registration.ok) {
        return registration;
      }
      projections.push({
        subjectId,
        registration: registration.value,
        reviewCount: reviewCounts.get(subjectId) ?? 0,
      });
    }
    return {
      ok: true,
      value: {
        semantics: GOVERNANCE_CURRENT_PROJECTION_SEMANTICS,
        projections,
      },
    };
  });
};

export const selectSubjectIds = async (
  source: import("pg").Pool | import("pg").PoolClient | GovernanceQueryable,
  query: RegistrationSelectionQuery,
): Promise<Result<SubjectIdSelection, GovernanceQueryFailure>> => {
  const scoped = assertOrgScope(query.organizationId, query.authScope);
  if (!scoped.ok) return scoped;
  if (
    query.registration !== undefined &&
    query.registration !== "active" &&
    query.registration !== "retired" &&
    query.registration !== "not-retired" &&
    query.registration !== "unregistered"
  ) {
    return fail({ kind: "invalid-query", reason: "registration" });
  }
  if ((query.registration === "unregistered" || query.registration === "not-retired") && query.catalogSubjectIds === undefined) {
    return fail({ kind: "invalid-query", reason: "catalogSubjectIds" });
  }
  return runQuery(source, "selectSubjectIds", async (client) => {
    const result = await client.query<{ subject_id: string; status: string }>(
      `select subject_id, status
         from parameter_catalog.organization_subject_registrations
        where organization_id = $1`,
      [query.organizationId],
    );
    return {
      ok: true,
      value: selectSubjectIdsFromRows(result.rows, query.registration, query.catalogSubjectIds),
    };
  });
};

export const selectDefinitionIds = async (
  source: import("pg").Pool | import("pg").PoolClient | GovernanceQueryable,
  query: DefinitionSelectionQuery,
): Promise<Result<DefinitionIdSelection, GovernanceQueryFailure>> => {
  const subjects = await selectSubjectIds(source, {
    organizationId: query.organizationId,
    registration: query.registration,
    catalogSubjectIds: query.catalogDefinitions.map((entry) => entry.subjectId),
    authScope: query.authScope,
  });
  if (!subjects.ok) {
    return subjects;
  }
  return {
    ok: true,
    value: expandDefinitionSelection(subjects.value, query.catalogDefinitions),
  };
};

/**
 * Resolve one organization module subtree to the Catalog subjects placed at or
 * below it. The recursion is cycle-guarded and depth-bounded, so a malformed
 * module graph cannot hang a read. An unknown module is a not-found, never an
 * empty selection that would read as "this module has no definitions".
 */
export const selectPlacementSubtreeSubjectIds = async (
  source: import("pg").Pool | import("pg").PoolClient | GovernanceQueryable,
  query: PlacementSubtreeSelectionQuery,
): Promise<Result<PlacementSubtreeSelection, GovernanceQueryFailure>> => {
  if (!isUsableToken(query.moduleId)) {
    return fail({ kind: "invalid-query", reason: "moduleId" });
  }
  const scoped = assertOrgScope(query.organizationId, query.authScope);
  if (!scoped.ok) return scoped;
  return runQuery<PlacementSubtreeSelection>(source, "selectPlacementSubtreeSubjectIds", async (client) => {
    const module = await client.query<{ name: string }>(
      `select name
         from public.parameter_modules
        where id = $1 and organization_id = $2`,
      [query.moduleId, query.organizationId],
    );
    if (module.rows.length === 0) {
      return fail({ kind: "not-found", resource: "module" });
    }
    const result = await client.query<{ subject_id: string }>(
      `with recursive subtree as (
         select module.id, 0 as depth
           from public.parameter_modules module
          where module.id = $1
            and module.organization_id = $2
         union all
         select child.id, subtree.depth + 1
           from public.parameter_modules child
           join subtree on child.parent_id = subtree.id
          where child.organization_id = $2
            and subtree.depth < 64
       )
       select distinct registration.subject_id
         from parameter_catalog.organization_subject_registrations registration
         join parameter_catalog.registration_effective_module effective
           on effective.registration_id = registration.id
          and effective.organization_id = registration.organization_id
         join subtree on subtree.id = effective.module_id
        where registration.organization_id = $2
          and (registration.status = 'active' or $3::boolean)
        order by registration.subject_id`,
      [query.moduleId, query.organizationId, query.includeRetired ?? false],
    );
    return {
      ok: true,
      value: {
        moduleName: module.rows[0]?.name ?? null,
        subjectIds: result.rows.map((row) => CatalogSubjectId(row.subject_id)),
      },
    };
  });
};

export const listRegistrations = async (
  source: import("pg").Pool | import("pg").PoolClient | GovernanceQueryable,
  query: ListRegistrationsQuery,
): Promise<Result<RegistrationList, GovernanceQueryFailure>> => {
  const scoped = assertOrgScope(query.organizationId, query.authScope);
  if (!scoped.ok) return scoped;
  if (!isUsableToken(query.observedCatalogReleaseId)) {
    return fail({ kind: "invalid-query", reason: "observedCatalogReleaseId" });
  }
  const limit = query.limit ?? LIST_LIMIT_DEFAULT;
  if (!Number.isSafeInteger(limit) || limit <= 0 || limit > LIST_LIMIT_MAX) {
    return fail({ kind: "invalid-query", reason: "limit" });
  }
  let afterId: string | undefined;
  if (query.cursor) {
    const decoded = decodeListCursor(query.cursor, query.organizationId, query.authScope.principalId);
    if (!decoded.ok) return decoded;
    afterId = decoded.value;
  }
  return runQuery(source, "listRegistrations", async (client) => {
    const rows = await loadRowsForOrg(client, query.organizationId);
    const start = afterId ? rows.findIndex((row) => row.id > afterId) : 0;
    const sliceStart = afterId ? (start < 0 ? rows.length : start) : 0;
    const pageRows = rows.slice(sliceStart, sliceStart + limit);
    const items: GovernanceRegistrationRecord[] = [];
    for (const row of pageRows) {
      const mapped = mapRecord(row, query.observedCatalogReleaseId);
      if (!mapped.ok) return mapped;
      items.push(mapped.value);
    }
    const last = pageRows.at(-1);
    const nextCursor =
      last && sliceStart + pageRows.length < rows.length
        ? encodeListCursor({
            organizationId: query.organizationId,
            principalId: query.authScope.principalId,
            lastId: last.id,
          })
        : null;
    return {
      ok: true,
      value: {
        semantics: GOVERNANCE_CURRENT_PROJECTION_SEMANTICS,
        items,
        nextCursor,
        totalCount: rows.length,
        emptyReason: emptyReasonForView("registrations", items.length, Boolean(query.cursor)),
      },
    };
  });
};

export const getRegistration = async (
  source: import("pg").Pool | import("pg").PoolClient | GovernanceQueryable,
  query: GetRegistrationQuery,
): Promise<Result<GovernanceRegistrationRecord, GovernanceQueryFailure>> => {
  const scoped = assertOrgScope(query.organizationId, query.authScope);
  if (!scoped.ok) return scoped;
  if (!isUsableToken(query.registrationId) || !isUsableToken(query.observedCatalogReleaseId)) {
    return fail({ kind: "invalid-query", reason: "registrationId" });
  }
  return runQuery<GovernanceRegistrationRecord>(source, "getRegistration", async (client) => {
    const result = await client.query<RegistrationJoinRow>(
      `${registrationSelect}
        where registration.organization_id = $1
          and registration.id = $2`,
      [query.organizationId, query.registrationId],
    );
    const row = result.rows[0];
    if (!row) {
      return fail({ kind: "not-found", resource: "registration" });
    }
    const registration = mapRecord(row, query.observedCatalogReleaseId);
    if (!registration.ok) return registration;
    const impact = await client.query<{ binding_count: number; project_count: number }>(
      `select count(*)::int as binding_count, count(distinct project_id)::int as project_count
         from parameter_catalog.current_project_parameter_bindings
        where organization_id = $1 and registration_id = $2`,
      [query.organizationId, query.registrationId],
    );
    const projects = await client.query<{ id: string; name: string; bindingCount: number }>(
      `select project.id, project.name, count(*)::int as "bindingCount"
         from parameter_catalog.current_project_parameter_bindings binding
         join public.projects project on project.id = binding.project_id
          and project.organization_id = binding.organization_id
        where binding.organization_id = $1 and binding.registration_id = $2
        group by project.id, project.name
        order by project.name, project.id limit 50`,
      [query.organizationId, query.registrationId],
    );
    return { ok: true, value: { ...registration.value, impact: {
      bindingCount: impact.rows[0]!.binding_count,
      projectCount: impact.rows[0]!.project_count,
      projects: projects.rows,
    } } };
  });
};

export const getPlacement = async (
  source: import("pg").Pool | import("pg").PoolClient | GovernanceQueryable,
  query: GetPlacementQuery,
): Promise<Result<GovernancePlacementRecord, GovernanceQueryFailure>> => {
  const scoped = assertOrgScope(query.organizationId, query.authScope);
  if (!scoped.ok) return scoped;
  if (!isUsableToken(query.registrationId) || !isUsableToken(query.observedCatalogReleaseId)) {
    return fail({ kind: "invalid-query", reason: "registrationId" });
  }
  return runQuery<GovernancePlacementRecord>(source, "getPlacement", async (client) => {
    const result = await client.query<RegistrationJoinRow>(
      `${registrationSelect} where registration.organization_id = $1 and registration.id = $2`,
      [query.organizationId, query.registrationId],
    );
    const row = result.rows[0];
    if (!row) return fail({ kind: "not-found", resource: "placement" });
    const placement = mapPlacement(row);
    if (!placement.ok) return placement;
    return { ok: true, value: { ...placement.value, version: row.placement_version } };
  });
};
