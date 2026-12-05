-- Preserve each historical outcome shape while allowing the current assembled source count.
do $$
declare
  installed text;
  old_bound constant text := 'jsonb_array_length((applied_source_result -> ''derivedSources''::text)) <= 1024';
  new_bound constant text := 'jsonb_array_length((applied_source_result -> ''derivedSources''::text)) <= 4096';
begin
  select pg_get_expr(conbin, conrelid) into strict installed from pg_constraint
    where conrelid = 'public.project_parameter_value_change_requests'::regclass
      and conname = 'project_parameter_value_change_requests_outcome_ck';
  if cardinality(string_to_array(installed, old_bound)) <> 4 then
    raise exception 'Expected three shared composition receipt bounds';
  end if;
  alter table public.project_parameter_value_change_requests drop constraint project_parameter_value_change_requests_outcome_ck;
  execute format('alter table public.project_parameter_value_change_requests add constraint project_parameter_value_change_requests_outcome_ck check (%s)',
    replace(installed, old_bound, new_bound));
end $$;

-- New private versions and current-version pointers have no shared provenance to protect
-- until a snapshot or frozen shared member exists. Avoid expanding pending restore and
-- upgrade receipts once per fresh source. Existing shared identities take the original path.
do $$
declare
  installed text;
  marker constant text := E'declare target_file text;\nbegin';
  fast_path constant text := $guard$
  if tg_table_name='project_parameter_file_versions' and tg_op='INSERT' then
    target_file:=new.file_id;
  elsif tg_table_name='project_parameter_files' and tg_op='UPDATE' then
    target_file:=old.id;
  end if;
  if target_file is not null
    and not exists(select 1 from public.dts_config_revision_members where file_id=target_file and shared_reference is not null)
    and not exists(select 1 from public.project_shared_dtsi_snapshots where file_id=target_file) then
    return new;
  end if;$guard$;
begin
  select pg_get_functiondef('public.guard_project_shared_dtsi_source()'::regprocedure) into strict installed;
  if cardinality(string_to_array(installed, marker)) <> 2 then
    raise exception 'Expected the shared source trigger declaration';
  end if;
  execute replace(installed, marker, marker || fast_path);
end $$;
