import type pg from "pg";
import { annotateNodeEnablements } from "../../../../src/domain/parameter-topology/nodeEnablement";
import { getRootPostgresPool, isRootDatabase, type Queryable } from "../../../shared/database/client";
import { catalogReadTransaction, type CatalogReadTransaction } from "../../catalog-kernel/runtime/readTransaction";
import { parseCompatibles } from "../../dts/compatible";
import { loadOrganizationCatalogSnapshot } from "../../parameter-modules/recognitionSettings";
import { CONTINUITY_BASELINE_STATUSES } from "../../parameter-topology/repository";
import { listStructuralPropertyKeys } from "../../parameter-topology/parameterSurface";
import { projectBindingDtoSchema } from "../../parameter-topology/schemas";
import { asValueClient, readBindingCatalog, resolveObservedSubject, withBindingSnapshot } from "../catalogProjectValueSync";
export { readDefinitionContent } from "../../catalog-kernel/runtime/currentSnapshot";

type Scope = {
  organizationId: string; projectId: string; configSetId?: string; revisionId?: string;
  logicalNodeId?: string; bindingIds?: readonly string[]; reloadOnly?: boolean;
};

type Node = {
  id: string; logical_node_id: string; parent_id: string | null; name: string; node_path: string;
  compatible: string | null; raw_status: string | null; config_set_id: string; config_revision_id: string;
};

export type DriverDefault = {
  binding_id: string; project_id: string; config_set_id: string; config_revision_id: string;
  logical_node_id: string; node_path: string; compatible: string;
  definition_id: string; definition_revision_id: string; property_key: string;
  catalog_release_id: string; definition_content: Record<string, unknown>;
  module_id: string | null; module_name: string;
};

// A default is a projection, never a stored value, placeholder Binding, or source occurrence.
// Resolve the whole status ancestry before filtering to a requested instance.
async function eligibleNodes(db: Queryable, scope: Scope, transaction?: CatalogReadTransaction) {
  const nodes = (await db.query<Node>(`
    with current as (
      select distinct on (config_set_id) id, config_set_id from public.dts_config_revisions
      where organization_id=$1 and project_id=$2 and ($3::text is null or config_set_id=$3)
        and status=any($4::text[])
      order by config_set_id,revision_number desc
    )
    select n.id,n.logical_node_id,n.name,n.parent_logical_node_id as parent_id,n.node_locator as node_path,
      n.compatible,r.config_set_id,r.id as config_revision_id,
      case when status.effect_kind='delete' then null
           else coalesce(p.ast_json->'values'->>0,p.raw_text) end as raw_status
    from current r join public.dts_logical_node_revisions n on n.config_revision_id=r.id
    left join lateral (
      select effect_kind, property_occurrence_id from public.dts_occurrence_effects
      where config_revision_id=r.id and logical_node_revision_id=n.id and property_name='status'
      order by source_order desc,id desc limit 1
    ) status on true
    left join public.dts_property_occurrences p on p.id=status.property_occurrence_id and p.config_revision_id=r.id
    where ($5::text is null or r.id=$5) and exists (
      select 1 from public.dts_config_revision_members m where m.config_revision_id=r.id and m.role='base'
    ) and not exists (
      select 1 from parameter_catalog.dts_managed_scope_closures c where c.config_revision_id=r.id and c.superseded
    )
  `, [scope.organizationId,scope.projectId,scope.configSetId ?? null,[...CONTINUITY_BASELINE_STATUSES],scope.revisionId ?? null])).rows;
  if (!nodes.length) return [];
  const catalog = await readBindingCatalog(transaction ?? catalogReadTransaction(asValueClient(db) as pg.PoolClient));
  if (!catalog) return [];
  const snapshot = await loadOrganizationCatalogSnapshot(db, scope.organizationId, catalog);
  const byId = new Map(nodes.map(node => [node.logical_node_id, node]));
  const enabled = annotateNodeEnablements(nodes.map(node => ({
    id: node.logical_node_id, parentId: node.parent_id, label: node.name, rawStatus: node.raw_status
  })));
  return nodes.flatMap(node => {
    if ((scope.logicalNodeId && scope.logicalNodeId !== node.logical_node_id)
      || !enabled.get(node.logical_node_id)?.reachable || !node.node_path.startsWith("/")) return [];
    let parent = node.parent_id && byId.get(node.parent_id);
    while (parent && !parent.compatible && parent.parent_id) parent = byId.get(parent.parent_id);
    const subject = resolveObservedSubject(snapshot, {
      compatibles: parseCompatibles(node.compatible), nodeName: node.name,
      ownerCompatibles: parseCompatibles(parent ? parent.compatible : null)
    });
    if (!subject || (subject.subjectKind !== "driver" && !subject.ownerSubjectId)) return [];
    return [{ id: node.id, subject: subject.subjectId, owner: subject.ownerSubjectId, release: snapshot.release.id }];
  });
}

async function missingQuery(db: Queryable, scope: Scope, transaction?: CatalogReadTransaction) {
  const nodes = await eligibleNodes(db, scope, transaction);
  if (!nodes.length) return null;
  // Keep the potentially large Definition content out of the count and paging step.
  // An unbound, inherited, or explicitly deleted declaration is still source evidence.
  const sql = `
    with missing as materialized (
      select n.logical_node_id,n.config_revision_id,n.node_locator as node_path,n.compatible,
        r.config_set_id,r.project_id,d.property_key,d.id as definition_id,h.revision_id as definition_revision_id,
        h.release_id as catalog_release_id,registration.id as registration_id
      from jsonb_to_recordset($1::jsonb) as target(id text, subject text, owner text, release text)
      join public.dts_logical_node_revisions n on n.id=target.id
      join public.dts_config_revisions r on r.id=n.config_revision_id and r.organization_id=$2 and r.project_id=$3
      join parameter_catalog.catalog_state state on state.current_catalog_release_id=target.release
      join parameter_catalog.catalog_release_subjects membership on membership.subject_id=target.subject
        and membership.release_id=target.release and membership.lifecycle='active'
      join parameter_catalog.organization_subject_registrations registration on registration.subject_id=target.subject
        and registration.organization_id=$2 and registration.status='active'
      join parameter_catalog.parameter_definitions d on d.subject_id=target.subject
      join parameter_catalog.catalog_release_definition_heads h on h.release_id=target.release and h.definition_id=d.id
      join parameter_catalog.definition_revisions rev on rev.id=h.revision_id and rev.definition_id=d.id
      where coalesce(rev.content->>'lifecycle','active')='active'
        and (not $4::boolean or rev.content @> '{"supportsDtsHotReload":true}'::jsonb)
        and lower(d.property_key)<>all($5::text[]) and left(d.property_key,1)<>'#'
        and (target.owner is null or exists (
          select 1 from parameter_catalog.organization_subject_registrations parent
          join parameter_catalog.catalog_release_subjects m on m.subject_id=parent.subject_id and m.release_id=target.release
          where parent.organization_id=$2 and parent.status='active' and parent.subject_id=target.owner and m.lifecycle='active'))
        and not exists (select 1 from public.dts_occurrence_effects e where e.config_revision_id=n.config_revision_id
          and e.logical_node_revision_id=n.id and e.property_name=d.property_key)
        and not exists (select 1 from parameter_catalog.project_parameter_bindings b
          where b.organization_id=$2 and b.project_id=$3 and b.logical_node_id=n.logical_node_id and b.definition_id=d.id)
    )`;
  return { sql, values: [JSON.stringify(nodes),scope.organizationId,scope.projectId,scope.reloadOnly === true,listStructuralPropertyKeys()] };
}

// Called inside the managed tree's repeatable-read, read-only transaction.
export async function driverDefaultNodeIds(db: Queryable, scope: Scope, pool?: pg.Pool) {
  const transaction = catalogReadTransaction(asValueClient(db) as pg.PoolClient, pool);
  const query = await missingQuery(db, scope, transaction);
  if (!query) return [];
  const result = await db.query<{ logical_node_id: string }>(
    query.sql + " select distinct logical_node_id from missing", query.values);
  return result.rows.map(row => row.logical_node_id);
}

export async function readDriverDefaultPage(db: Queryable, scope: Scope,
  page?: { offset: number; limit: number }, transaction?: CatalogReadTransaction) {
  const query = await missingQuery(db, scope, transaction);
  if (!query) return { total: 0, items: [] as DriverDefault[] };
  // Pin the instance and both revisions. Filter requested identities before hydrating
  // definitions, including repeated eligibility checks before a device write.
  const result = await db.query<{ total: number; items: DriverDefault[] }>(query.sql + `,
    identified as (
      select missing.*, 'default-' || encode(sha256(convert_to(jsonb_build_array(
        $2::text, project_id, config_set_id, config_revision_id, logical_node_id, catalog_release_id,
        definition_id, definition_revision_id)::text, 'UTF8')), 'hex') as binding_id from missing
    ), selected as (
      select * from identified where ($8::text[] is null or binding_id=any($8))
      order by config_set_id,node_path,property_key,definition_id limit $6 offset $7
    ), enriched as (
      select s.*,v.content as definition_content,p.module_id,coalesce(m.name,'') as module_name
      from selected s join parameter_catalog.definition_revisions v on v.id=s.definition_revision_id
      left join parameter_catalog.registration_effective_module p on p.organization_id=$2 and p.registration_id=s.registration_id
      left join public.parameter_modules m on m.organization_id=$2 and m.id=p.module_id
    )
    select (select count(*)::int from missing) as total,
      coalesce(json_agg(enriched order by config_set_id,node_path,property_key,definition_id),'[]') as items from enriched
  `, [...query.values, page?.limit ?? null,page?.offset ?? 0,scope.bindingIds ?? null]);
  const { total, items } = result.rows[0]!;
  return { total, items: items.map(row => ({ ...row, compatible: parseCompatibles(row.compatible)[0] ?? "" })) };
}

export async function listDriverDefaults(db: Queryable, scope: Scope): Promise<DriverDefault[]> {
  if (scope.bindingIds && !scope.bindingIds.some(id => id.startsWith("default-"))) return [];
  const pool = isRootDatabase(db) && getRootPostgresPool(db);
  if (pool) {
    await readBindingCatalog(pool);
    return withBindingSnapshot(pool, async tx => (await readDriverDefaultPage(tx, scope, undefined, tx)).items);
  }
  return (await readDriverDefaultPage(db, scope)).items;
}

export function driverDefaultDto(row: DriverDefault) {
  const content = row.definition_content;
  const shape = (content.valueSchema as { type?: unknown } | undefined)?.type;
  return projectBindingDtoSchema.parse({
    id: row.binding_id, usesDriverDefault: true, driverDefaultShape: typeof shape === "string" ? shape : undefined,
    parameterSpecId: row.definition_id, parameterSpecVersionId: row.definition_revision_id,
    definitionId: row.definition_id, effectiveRevisionId: row.definition_revision_id, projectId: row.project_id,
    propertyKey: row.property_key, driverModule: row.module_name, logicalNodeId: row.logical_node_id,
    instanceName: row.node_path.split("/").at(-1), locator: row.node_path, effectiveValue: { kind: "empty" },
    rawValue: "", schemaState: "unreviewed", policyState: "not_applicable", moduleId: row.module_id ?? "",
    displayName: content.displayName ?? row.property_key, description: content.description ?? null,
    documentation: content.documentation ?? null
  });
}
