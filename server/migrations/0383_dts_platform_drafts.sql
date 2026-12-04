-- A platform can have one editable draft alongside its immutable published versions.
alter table public.dts_platform_versions
  add constraint dts_platform_versions_org_name_id_key unique (organization_id, name, id);

create table public.dts_platform_drafts (
  id text primary key,
  organization_id text not null references public.organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 160),
  revision integer not null default 1 check (revision > 0),
  config_source text not null check (octet_length(config_source) between 1 and 2097152),
  pins jsonb not null check (jsonb_typeof(pins) = 'array' and jsonb_array_length(pins) <= 32),
  build_inputs jsonb not null check (jsonb_typeof(build_inputs) = 'object'),
  base_version_id text,
  updated_at timestamptz not null default now(),
  updated_by_user_id text not null,
  unique (organization_id, name),
  foreign key (organization_id, name, base_version_id)
    references public.dts_platform_versions(organization_id, name, id)
);

create trigger dts_platform_draft_check_pins before insert or update of pins, organization_id
  on public.dts_platform_drafts for each row execute function public.require_dts_platform_published_pins();
create trigger organization_lifecycle_guard before insert or update or delete on public.dts_platform_drafts
  for each row execute function public.guard_organization_lifecycle();

-- Existing API logins already have INSERT on platform versions. The draft's
-- identity columns are never updated, including by a normal runtime writer.
do $$ declare login text; begin
  for login in select r.rolname from pg_roles r
    where r.rolcanlogin and not r.rolsuper and not r.rolinherit
      and (shobj_description(r.oid, 'pg_authid') = 'wiseeff-publication-runtime:official'
        or shobj_description(r.oid, 'pg_authid') ~ '^wiseeff-publication-runtime:lab:[a-z0-9]{6,24}$')
      and has_table_privilege(r.oid, 'public.dts_platform_versions', 'INSERT')
  loop
    execute format('grant select, insert, delete, update(revision, config_source, pins, build_inputs, base_version_id, updated_at, updated_by_user_id) on public.dts_platform_drafts to %I', login);
  end loop;
end $$;
grant select, delete on public.dts_platform_drafts to catalog_migration_owner;

-- Include the draft before its base version in both the erasure inventory and
-- the exact-row cleanup. Other organizations' drafts remain outside the lease.
do $$ declare installed text; updated text; begin
  select pg_get_functiondef('parameter_catalog.preview_organization_deletion_0276(text,text)'::regprocedure) into strict installed;
  updated := replace(installed, '(''public.dts_platform_versions'',''organization-parameters'',',
    '(''public.dts_platform_drafts'',''organization-parameters'',''r.organization_id=$1''), (''public.dts_platform_versions'',''organization-parameters'',');
  if updated = installed then raise exception 'Missing platform inventory'; end if;
  execute updated;

  select pg_get_functiondef('parameter_catalog.purge_organization_parameter_assets(text,text,text)'::regprocedure) into strict installed;
  updated := replace(installed, 'lock table public.dts_platform_versions,',
    'lock table public.dts_platform_drafts,public.dts_platform_versions,');
  if updated = installed then raise exception 'Missing platform erasure lock'; end if;
  installed := updated;
  updated := replace(installed, '(''public.dts_platform_versions'',''organization_id=$1'')',
    '(''public.dts_platform_drafts'',''organization_id=$1''), (''public.dts_platform_versions'',''organization_id=$1'')');
  if updated = installed then raise exception 'Missing platform erasure ownership'; end if;
  execute updated;

  select pg_get_functiondef('public.guard_organization_lifecycle()'::regprocedure) into strict installed;
  updated := replace(installed, 'array[''dts_platform_versions'',''shared_dtsi_resources'',',
    'array[''dts_platform_drafts'',''dts_platform_versions'',''shared_dtsi_resources'',');
  if updated = installed then raise exception 'Missing platform lifecycle guard'; end if;
  execute updated;
end $$;
