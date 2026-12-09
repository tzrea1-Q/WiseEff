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

/**
 * A current read uses the same project binding and admission rules as Project parameters.
 * Historical reads use the retained value/source pins of that exact revision. A current
 * pin survives an unrelated ingest only when its immutable file version and source span
 * still win on the same logical instance. A pin can never prove a preceding revision.
 */
export async function readManagedTopologyProperties(db: Queryable, input: {
  organizationId: string; projectId: string; configSetId: string; revisionId: string;
  current: boolean; logicalNodeId?: string; proveAncestor?: boolean;
}): Promise<ManagedTopologyProperty[]> {
  // Resolve governance once per request, then verify each distinct binding's
  // nominated pin. Inlining these sets can repeat the same governance joins for every pin.
  const result = await db.query<ManagedTopologyProperty>(`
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
      union all
      select receipt.source_pin_id from parameter_catalog.dts_managed_scope_carried_pins receipt
       where not (select live from scope) and receipt.config_revision_id=$4
    ), candidates as materialized (
      select distinct on (binding.id) binding.id, occurrence.logical_node_id, pin.id as pin_id, pin.project_value_id, pin.config_revision_id,
             pin.locator->>'propertyName' as property_name, pin.value_state
        from selected_pins selected
        join parameter_catalog.project_value_source_pins pin on pin.id=selected.id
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
      cross join lateral parameter_catalog.managed_dts_pin_effect(candidate.pin_id,$4) proof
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
  `, [input.organizationId, input.projectId, input.configSetId, input.revisionId, input.current,
    input.logicalNodeId ?? null, listStructuralPropertyKeys(), input.proveAncestor === true]);
  return result.rows;
}
