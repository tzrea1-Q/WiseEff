-- FK cascades run as the child table owner. Check the exact DELETE capability
-- under its private owner, without elevating the INSERT/UPDATE writer guard.
create function parameter_catalog.guard_platform_config_delete() returns trigger
language plpgsql security definer set search_path = pg_catalog, parameter_catalog as $$
begin
  if tg_op = 'DELETE' and tg_relid in ('public.project_parameter_files'::regclass,
                                      'public.project_parameter_file_versions'::regclass) then
    if parameter_catalog.definition_purge_allows_change(tg_table_schema,tg_table_name,to_jsonb(old),'DELETE')
       or parameter_catalog.plane_disposal_allows_delete(tg_table_schema,tg_table_name,old.id) then
      return old;
    end if;
  end if;
  raise exception using errcode='55000', message='Platform config.dts is read-only',
    constraint='platform_config_delete_protected';
end $$;
alter function parameter_catalog.guard_platform_config_delete() owner to catalog_migration_owner;
revoke all on function parameter_catalog.guard_platform_config_delete() from public;

create or replace trigger project_platform_source_readonly before insert or update on public.project_parameter_files
  for each row execute function public.guard_materialized_platform_source();
create or replace trigger project_platform_version_readonly before insert or update on public.project_parameter_file_versions
  for each row execute function public.guard_materialized_platform_source();

create trigger project_platform_source_delete before delete on public.project_parameter_files
  for each row when (old.id ~ '^platform_config_[0-9a-f]{64}$')
  execute function parameter_catalog.guard_platform_config_delete();
create trigger project_platform_version_delete before delete on public.project_parameter_file_versions
  for each row when (old.file_id ~ '^platform_config_[0-9a-f]{64}$')
  execute function parameter_catalog.guard_platform_config_delete();
