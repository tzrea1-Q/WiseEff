alter table public.dts_platform_versions add column project_provided_paths jsonb not null default '[]'
  check (jsonb_typeof(project_provided_paths) = 'array' and jsonb_array_length(project_provided_paths) <= 4096);
-- Republishing a previously unchecked baseline creates a version under the checked include policy.
alter table public.dts_platform_versions add column checked_include_sources boolean not null default false;
alter table public.dts_platform_versions alter column checked_include_sources set default true;
alter table public.dts_platform_drafts add column project_provided_paths jsonb not null default '[]'
  check (jsonb_typeof(project_provided_paths) = 'array' and jsonb_array_length(project_provided_paths) <= 4096);

do $$ declare login text; begin
  for login in select rolname from pg_catalog.pg_roles
    where rolcanlogin and not rolsuper and not rolinherit
      and (shobj_description(oid, 'pg_authid') = 'wiseeff-publication-runtime:official'
        or shobj_description(oid, 'pg_authid') ~ '^wiseeff-publication-runtime:lab:[a-z0-9]{6,24}$')
      and has_column_privilege(oid, 'public.dts_platform_drafts', 'config_source', 'UPDATE')
  loop
    execute format('grant update(project_provided_paths) on public.dts_platform_drafts to %I', login);
  end loop;
end $$;
