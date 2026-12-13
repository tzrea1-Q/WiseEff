-- A generic plan for EXISTS + ANY estimates many matches when the first
-- projects each own thousands of pins. In fact a fresh revision has none.
-- Asking for the first ordered matching key lets the revision index answer
-- both hits and misses without walking the pins of earlier projects.
-- Equality only matches non-null revision IDs. Keep both old/new IDs,
-- revision locks, exceptions and the failure paths exactly as before.
do $migration$
declare
  routine regprocedure;
  installed text;
  changed text;
begin
  foreach routine in array array[
    'parameter_catalog.protect_pinned_source_provenance()'::regprocedure,
    'parameter_catalog.protect_pinned_source_file()'::regprocedure
  ] loop
    select pg_get_functiondef(routine) into strict installed;
    changed := replace(installed,
      $old$if exists (select 1 from parameter_catalog.project_value_source_pins
             where config_revision_id = any(revision_ids)) then$old$,
      $new$if (select config_revision_id from parameter_catalog.project_value_source_pins
             where config_revision_id = any(revision_ids)
             order by config_revision_id limit 1) is not null then$new$);
    if changed=installed then raise exception 'Missing pinned revision guard in %', routine; end if;
    execute changed;
  end loop;
end $migration$;
