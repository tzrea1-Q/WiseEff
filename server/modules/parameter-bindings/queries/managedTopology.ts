import type { Queryable } from "../../../shared/database/client";
import { listStructuralPropertyKeys } from "../../parameter-topology/parameterSurface";
import { currentManagedSourceBindingPredicate } from "./currentManagedBindings";

export type ManagedTopologyProperty = {
  bindingId: string;
  pinId: string;
  pinnedRevisionId: string;
  projectValueId: string;
  logicalNodeId: string;
  nodeRevisionId: string;
  propertyName: string;
  effectId: string;
};

// A status edit can replace the only source file, shifting every later byte offset.
// Start from an already-proven canonical declaration. Return the actual candidate
// winner only when the same node, source file, declaration and value survived.
const enablementPropertyProof = `(
  select node.logical_node_id,node.id as node_revision_id,winner.property_name,winner.id as effect_id
    from parameter_catalog.managed_dts_pin_effect(candidate.pin_id,$9) base
    join public.dts_occurrence_effects original on original.id=base.effect_id
    join public.dts_property_occurrences before on before.id=original.property_occurrence_id and before.config_revision_id=$9
    join public.dts_node_occurrences declaration on declaration.id=before.node_occurrence_id
    join public.dts_config_revision_members source on source.config_revision_id=$9 and source.file_version_id=before.file_version_id
    join public.dts_config_revision_members member on member.config_revision_id=$4 and member.file_id=source.file_id
    join public.dts_logical_node_revisions origin on origin.id=base.node_revision_id
    join public.dts_logical_node_revisions node on node.config_revision_id=$4 and node.logical_node_id=base.logical_node_id
      and (node.node_locator,node.compatible,node.parent_logical_node_id) is not distinct from
          (origin.node_locator,origin.compatible,origin.parent_logical_node_id)
    join lateral (select e.* from public.dts_occurrence_effects e where e.config_revision_id=$4
      and e.logical_node_revision_id=node.id and e.property_name=base.property_name
      order by e.source_order desc,e.id desc limit 1) winner on winner.effect_kind in ('set','override')
    join public.dts_property_occurrences after on after.id=winner.property_occurrence_id and after.config_revision_id=$4
      and after.node_occurrence_id=winner.node_occurrence_id and after.file_version_id=member.file_version_id
      and (after.property_name,after.raw_text,after.ast_json) is not distinct from (before.property_name,before.raw_text,before.ast_json)
    join public.dts_node_occurrences target on target.id=after.node_occurrence_id
      and (target.node_path,target.ref_target) is not distinct from (declaration.node_path,declaration.ref_target)
)`;

/**
 * A current read uses the same project binding and admission rules as Project parameters.
 * Historical reads use the retained value/source pins of that exact revision. A current
 * pin survives an unrelated ingest only when its immutable file version and source span
 * still win on the same logical instance. A pin can never prove a preceding revision.
 */
type ManagedScope = {
  organizationId: string; projectId: string; configSetId: string; revisionId: string;
  current: boolean; enablementSourceBase?: string | null;
};

type ManagedLookup = ManagedScope & { logicalNodeId?: string; proveAncestor?: boolean };

// Same-revision specialization of managed_dts_pin_effect (0394). Scope, the
// source occurrence and binding ownership were checked by candidates. Original
// and requested nodes coincide, so there is no cross-revision span fallback.
// Keep the full canonical proof for carried pins and enablement drafts.
const pageProof = `(
  select node.logical_node_id,node.id as node_revision_id,winner.property_name,winner.id as effect_id
  from public.dts_logical_node_revisions node
  join public.dts_config_revision_members member on member.config_revision_id=$4
    and member.file_id=candidate.file_id and member.file_version_id=candidate.file_version_id
  join lateral (
    select e.id,e.effect_kind,e.property_name,e.property_occurrence_id,e.node_occurrence_id
    from public.dts_occurrence_effects e
    where e.config_revision_id=$4 and e.logical_node_revision_id=node.id and e.property_name=candidate.property_name
    order by e.source_order desc,e.id desc limit 1
  ) winner on winner.effect_kind in ('set','override') and winner.property_occurrence_id=candidate.property_occurrence_id
  join public.dts_property_occurrences source
    on source.id=winner.property_occurrence_id and source.node_occurrence_id=winner.node_occurrence_id
    and source.config_revision_id=$4 and source.property_name=candidate.property_name
    and source.file_version_id=candidate.file_version_id
  where candidate.config_revision_id=$4 and candidate.format='dts'
    and node.config_revision_id=$4 and node.logical_node_id=candidate.logical_node_id
  union all
  select * from parameter_catalog.managed_dts_pin_effect(candidate.pin_id,$4)
  where candidate.config_revision_id<>$4
)`;

function managedPropertyQuery(input: ManagedLookup, paged = false) {
  const enablementBase = input.current ? input.enablementSourceBase : null;
  const proof = enablementBase ? enablementPropertyProof : paged ? pageProof : "parameter_catalog.managed_dts_pin_effect(candidate.pin_id,$4)";
  // Resolve governance once per request, then verify each distinct binding's
  // nominated pin. Inlining these sets can repeat the same governance joins for every pin.
  const text = `
    with scope as (
      select $5::boolean and not exists (
        select 1 from parameter_catalog.dts_managed_scope_closures closure where closure.config_revision_id=$4 and closure.superseded
      ) as live
    ), selected_pins as materialized (
      select pin.id
        from parameter_catalog.current_project_parameter_bindings binding
        join parameter_catalog.project_value_source_pins pin on pin.project_value_id=binding.current_value_id
         and pin.binding_id=binding.id and pin.definition_id=binding.definition_id
         and pin.organization_id=binding.organization_id and pin.project_id=binding.project_id
         and pin.source_occurrence_id=binding.source_occurrence_id
       where (select live from scope) and binding.organization_id=$1 and binding.project_id=$2
         and pin.format='dts' and pin.value_state='present'
         and ($6::text is null or $8::boolean or binding.logical_node_id=$6)
         and ${currentManagedSourceBindingPredicate("binding", 1)}
      union all
      select pin.id from parameter_catalog.project_value_source_pins pin
       where not (select live from scope) and pin.organization_id=$1 and pin.project_id=$2 and pin.config_revision_id=$4 and pin.format='dts'
         and not parameter_catalog.is_definition_adoption_value(pin.binding_id,pin.project_value_id)
      union all
      select receipt.source_pin_id from parameter_catalog.dts_managed_scope_carried_pins receipt
       where not (select live from scope) and receipt.config_revision_id=$4
    ), candidates as materialized (
      select distinct on (binding.id) binding.id, occurrence.logical_node_id, pin.id as pin_id, pin.project_value_id, pin.config_revision_id,
             pin.file_id, pin.file_version_id, pin.property_occurrence_id, pin.format,
             pin.locator->>'propertyName' as property_name, pin.value_state
        from selected_pins selected
        -- Resolve each unique pin by primary key. Otherwise a low estimate for
        -- candidates can cause a scan of all selected pins for every binding.
        cross join lateral (
          select * from parameter_catalog.project_value_source_pins where id=selected.id limit 1
        ) pin
        join parameter_catalog.project_parameter_bindings binding on binding.id=pin.binding_id
         and binding.definition_id=pin.definition_id and binding.organization_id=pin.organization_id
         and binding.project_id=pin.project_id and binding.source_occurrence_id=pin.source_occurrence_id
        join parameter_catalog.project_parameter_values value on value.id=pin.project_value_id and value.binding_id=binding.id
         and value.definition_id=pin.definition_id and value.config_revision_id=pin.config_revision_id and value.value_state=pin.value_state
        join parameter_catalog.project_parameter_source_occurrences occurrence on occurrence.id=pin.source_occurrence_id
         and occurrence.organization_id=$1 and occurrence.project_id=$2 and occurrence.config_set_id=$3
         and occurrence.occurrence_kind='dts' and occurrence.logical_node_id=binding.logical_node_id
       where pin.organization_id=$1 and pin.project_id=$2 and value.source_ref<>'canonical-binding-identity'
         and ($6::text is null or $8 or occurrence.logical_node_id=$6)
       order by binding.id,(pin.config_revision_id=$4) desc,value.created_at desc,value.id desc
    )
    select candidate.id as "bindingId",candidate.pin_id as "pinId",candidate.project_value_id as "projectValueId",
           candidate.config_revision_id as "pinnedRevisionId", proof.logical_node_id as "logicalNodeId",
           proof.node_revision_id as "nodeRevisionId",proof.property_name as "propertyName",proof.effect_id as "effectId"
      from candidates candidate
      cross join lateral ${proof} proof
     where candidate.value_state='present' and lower(candidate.property_name)<>all($7::text[])
       and left(candidate.property_name,1)<>'#'
       and (not $8 or exists (
         with recursive path(id) as (
           select candidate.logical_node_id union
           select parent.parent_logical_node_id from path
             join public.dts_logical_node_revisions parent on parent.logical_node_id=path.id and parent.config_revision_id=$4
            where parent.parent_logical_node_id is not null
         ) select 1 from path where id=$6
       ))
     limit case when $8 then 1 end
  `;
  return { text, values: [input.organizationId, input.projectId, input.configSetId, input.revisionId, input.current,
    input.logicalNodeId ?? null, listStructuralPropertyKeys(), input.proveAncestor === true, ...(enablementBase ? [enablementBase] : [])] };
}

export async function readManagedTopologyProperties(db: Queryable, input: ManagedLookup): Promise<ManagedTopologyProperty[]> {
  const { text, values } = managedPropertyQuery(input);
  return (await db.query<ManagedTopologyProperty>(text, values)).rows;
}

/** Count proven winners, never raw candidate pins. Keep the count even beyond the last page. */
export async function readManagedPropertyPage(db: Queryable, scope: ManagedScope, limit: number, offset: number) {
  const { text, values } = managedPropertyQuery(scope, true);
  const result = await db.query<{
    total: number; properties: ManagedTopologyProperty[];
  }>(`
    with admitted as materialized (${text}), page as (
      select * from admitted order by "bindingId" limit $${values.length + 1} offset $${values.length + 2}
    )
    select (select count(*)::int from admitted) as total,
           coalesce(json_agg(page order by page."bindingId"), '[]'::json) as properties
      from page
  `, [...values, limit, offset]);
  return result.rows[0]!;
}
