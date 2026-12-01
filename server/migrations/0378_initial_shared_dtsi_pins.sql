-- Unresolved configurations may retain authoring choices without publishing references or sources.
alter table public.dts_config_set add column initial_shared_dtsi_pins jsonb not null default '[]'::jsonb
  check (jsonb_typeof(initial_shared_dtsi_pins)='array' and jsonb_array_length(initial_shared_dtsi_pins)<=32);

-- The first-root writer consumes staged pins under this same set lock, in the revision transaction.
create function public.require_consumed_initial_shared_pins() returns trigger
language plpgsql set search_path=pg_catalog,public as $$
begin
  if (select initial_shared_dtsi_pins from public.dts_config_set where id=new.config_set_id for update) <> '[]'::jsonb then
    raise exception using errcode='23514',message='Pending initial shared DTSI pins require the reviewed first-root operation';
  end if;
  return new;
end $$;
create trigger require_consumed_initial_shared_pins before insert on public.dts_config_revisions
  for each row when (new.revision_number=1) execute function public.require_consumed_initial_shared_pins();

-- An initialization receipt identifies the selected private root and every newly derived shared source.
-- The existing deferred member-addition trigger checks the individual immutable snapshots and the audit receipt.
do $$ declare installed text; begin
  select pg_get_expr(conbin,conrelid) into strict installed from pg_constraint
    where conrelid='public.project_parameter_value_change_requests'::regclass and conname='project_parameter_value_change_requests_outcome_ck';
  alter table public.project_parameter_value_change_requests drop constraint project_parameter_value_change_requests_outcome_ck;
  execute format($sql$alter table public.project_parameter_value_change_requests add constraint project_parameter_value_change_requests_outcome_ck check (
    (%s) or (request_kind='member_addition' and source_revision_context->'initializeRoot'='true'::jsonb
      and source_revision_context->'baseConfigRevisionId'='null'::jsonb and source_revision_context ? 'sharedComposition'
      and status='approved' and apply_outcome='committed' and applied_at is not null and applied_audit_ref is not null
      and applied_value_id is null and applied_history_event_id is null
      and applied_source_result->>'rootFileVersionId'=applied_source_result->>'fileVersionId'
      and jsonb_array_length(applied_source_result->'derivedSources') between 1 and 128
      and jsonb_array_length(applied_file_version_ids)=jsonb_array_length(applied_source_result->'derivedSources')+1
      and applied_file_version_ids @> jsonb_build_array(applied_source_result->>'rootFileVersionId')) is true)$sql$,installed);
end $$;
