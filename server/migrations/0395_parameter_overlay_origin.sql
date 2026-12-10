-- A reviewed single-parameter edit may transfer its physical DTS origin to the
-- project's overlay. The logical occurrence and its previous pins stay immutable.
do $migration$
declare
  installed text;
  changed text;
begin
  select prosrc into strict installed from pg_proc
    where oid='parameter_catalog.source_origin_matches(text,text,text)'::regprocedure;
  execute format($definition$create or replace function parameter_catalog.source_origin_matches(
    binding_id text, occurrence_id text, physical_file_id text)
    returns boolean language sql stable security definer set search_path=pg_catalog,parameter_catalog,public as %L$definition$,
    installed || $overlay$
or exists (
  select 1 from public.project_parameter_value_change_requests request
  join parameter_catalog.project_value_source_pins prior
    on prior.id=request.source_pin_id and prior.project_value_id=request.base_current_value_id
   and prior.binding_id=$1 and prior.source_occurrence_id=$2 and prior.file_id<>$3
   and prior.organization_id=request.organization_id and prior.project_id=request.project_id
   and prior.config_revision_id=request.config_revision_id and prior.definition_id=request.definition_id
   and prior.format='dts' and prior.value_state='present'
  join parameter_catalog.project_value_source_pins applied
    on applied.project_value_id=request.applied_value_id and applied.binding_id=prior.binding_id
   and applied.organization_id=prior.organization_id and applied.project_id=prior.project_id
   and applied.definition_id=prior.definition_id and applied.source_occurrence_id=prior.source_occurrence_id
   and applied.file_id=$3 and applied.format='dts' and applied.value_state='present'
  join public.project_parameter_file_candidates candidate
    on candidate.id=request.candidate_id and candidate.organization_id=request.organization_id
   and candidate.project_id=request.project_id and candidate.file_id=applied.file_id
   and candidate.status='active' and candidate.activated_version_id=applied.file_version_id
   and candidate.frozen_member_manifest=request.candidate_member_manifest
  join public.dts_config_revisions base on base.id=prior.config_revision_id
  join public.dts_config_revision_members destination on destination.config_revision_id=base.id
   and destination.file_id=candidate.file_id and destination.file_version_id=candidate.base_version_id
   and destination.role in ('overlay','charging','thermal','misc') and destination.shared_reference is null
   and destination.source_name ~* '[.]dts$' and base.overlay_order ? destination.source_name
  join public.dts_config_revisions successor on successor.id=applied.config_revision_id
   and successor.config_set_id=base.config_set_id and successor.revision_number>base.revision_number
   and successor.platform_version_id is not distinct from base.platform_version_id
  join public.dts_config_revision_members written on written.config_revision_id=successor.id
   and written.file_id=destination.file_id and written.file_version_id=applied.file_version_id
   and written.role=destination.role and written.source_name=destination.source_name
   and written.shared_reference is null and successor.overlay_order ? written.source_name
  join parameter_catalog.binding_history_events history
    on history.id=request.applied_history_event_id and history.applied_request_id=request.id
   and history.binding_id=$1 and history.old_current_value_id=prior.project_value_id
   and history.new_current_value_id=applied.project_value_id and history.success_audit_ref=request.applied_audit_ref
  join public.audit_events audit on audit.id=request.applied_audit_ref and audit.target_id=request.id
   and audit.organization_id=request.organization_id and audit.project_id=request.project_id
   and audit.action='value-change-applied' and audit.metadata->'result'=request.applied_source_result
  join lateral parameter_catalog.managed_dts_pin_effect(prior.id,base.id) before_effect on true
  join lateral parameter_catalog.managed_dts_pin_effect(applied.id,successor.id) after_effect
    on after_effect.logical_node_id=before_effect.logical_node_id and after_effect.property_name=before_effect.property_name
  where request.binding_id=$1 and request.request_kind='single' and request.action='set'
    and request.status='approved' and request.apply_outcome='committed'
    and request.candidate_member_manifest @> jsonb_build_array(jsonb_build_object(
      'memberId',destination.id,'fileId',destination.file_id,'fileVersionId',destination.file_version_id,
      'isCandidateFile',true,'projectParameterOverlay',true))
    and request.applied_source_result->'bindings' @> jsonb_build_array(jsonb_build_object(
      'kind','target','bindingId',$1,'oldValueId',prior.project_value_id,'newValueId',applied.project_value_id,
      'sourcePinId',applied.id,'fileVersionId',applied.file_version_id,'configRevisionId',successor.id,
      'historyEventId',history.id))
)
$overlay$);

  -- A surviving binding may still need this receipt if another definition in
  -- the frozen cohort is erased. Reuse the proven-pin erasure handoff.
  select pg_get_functiondef('parameter_catalog.purge_parameter_definition(text,jsonb,text,text)'::regprocedure)
    into strict installed;
  changed := replace(installed,
    $old$else request.applied_source_result->'successorBindings' end) receipt$old$,
    $new$when request.request_kind='single' then request.applied_source_result->'bindings'
          else request.applied_source_result->'successorBindings' end) receipt$new$);
  if changed=installed then raise exception 'Source transfer erasure receipts not found'; end if;
  installed := changed;
  changed := replace(installed,
    $old$and request.request_kind in ('member_addition','member-removal','configuration_restore','source_revision')
          and receipt->>'sourcePinId'=pin.id$old$,
    $new$and (request.request_kind in ('member_addition','member-removal','configuration_restore','source_revision')
            or (request.request_kind='single' and request.action='set' and request.binding_id=pin.binding_id
              and receipt->>'kind'='target' and request.candidate_member_manifest @> jsonb_build_array(
                jsonb_build_object('fileId',pin.file_id,'isCandidateFile',true,'projectParameterOverlay',true))))
          and receipt->>'sourcePinId'=pin.id$new$);
  if changed=installed then raise exception 'Source transfer erasure scope not found'; end if;
  execute changed;
end
$migration$;
