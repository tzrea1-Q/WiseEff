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
