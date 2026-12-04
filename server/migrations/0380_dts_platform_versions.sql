-- Platform configuration is independent of project revisions and shared package drafts.
create table public.dts_platform_versions (
  id text primary key,
  organization_id text not null references public.organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 160),
  version integer not null check (version > 0),
  config_source text not null check (octet_length(config_source) between 1 and 2097152),
  pins jsonb not null check (jsonb_typeof(pins) = 'array' and jsonb_array_length(pins) <= 32),
  build_inputs jsonb not null check (jsonb_typeof(build_inputs) = 'object'),
  created_by_user_id text not null,
  created_at timestamptz not null default now(),
  unique (id, organization_id),
  unique (organization_id, name, version)
);
alter table public.dts_config_revisions add column platform_version_id text,
  add constraint dts_config_revision_platform_org_fk foreign key (platform_version_id, organization_id)
    references public.dts_platform_versions(id, organization_id) deferrable initially deferred;
create trigger immutable_revision_platform before update of platform_version_id on public.dts_config_revisions
  for each row when (old.platform_version_id is distinct from new.platform_version_id)
  execute function public.guard_shared_dtsi_revision();

create function public.require_dts_platform_published_pins() returns trigger
language plpgsql set search_path = pg_catalog,public as $$
begin
  if jsonb_array_length(new.pins) <> (select count(distinct v.resource_id) from jsonb_array_elements(new.pins) pin
    join public.shared_dtsi_revisions v on v.id = pin->>'versionId' and v.resource_id = pin->>'resourceId'
      and v.organization_id = new.organization_id where jsonb_typeof(pin->'mountPath') = 'string') then
    raise exception using errcode='23514', message='Platform pins must name distinct published resources in the same organization';
  end if;
  return new;
end $$;
create trigger dts_platform_check_pins before insert on public.dts_platform_versions
  for each row execute function public.require_dts_platform_published_pins();
create trigger dts_platform_version_immutable before update or delete on public.dts_platform_versions
  for each row execute function public.guard_shared_dtsi_revision();
create trigger organization_lifecycle_guard before insert or update or delete on public.dts_platform_versions
  for each row execute function public.guard_organization_lifecycle();

do $$ declare login text; begin
  -- The API alone creates platforms. Background workers also have legacy shared-source DML.
  for login in select distinct r.rolname from pg_roles r join information_schema.role_table_grants g on g.grantee=r.rolname
    where r.rolcanlogin and not r.rolsuper and not r.rolinherit
      and (shobj_description(r.oid,'pg_authid')='wiseeff-publication-runtime:official'
        or shobj_description(r.oid,'pg_authid') ~ '^wiseeff-publication-runtime:lab:[a-z0-9]{6,24}$')
      and g.table_schema='parameter_catalog' and g.table_name='project_value_source_pins' and g.privilege_type='INSERT' loop
    execute format('grant select,insert on public.dts_platform_versions to %I',login);
  end loop;
  for login in select g.grantee from information_schema.role_table_grants g where g.table_schema='public'
    and g.table_name='shared_dtsi_revisions' and g.privilege_type='SELECT' and g.grantee<>'PUBLIC'
    and not has_table_privilege(g.grantee,'public.shared_dtsi_revisions','INSERT') loop
    execute format('grant select on public.dts_platform_versions to %I',login);
  end loop;
end $$;
grant select,delete on public.dts_platform_versions to catalog_migration_owner;

-- Add the new assets to the existing organization inventory and exact-row erasure protocol.
do $$ declare installed text; updated text; begin
  select pg_get_functiondef('parameter_catalog.preview_organization_deletion_0276(text,text)'::regprocedure) into strict installed;
  updated := replace(installed, '(''public.shared_dtsi_resources'',''organization-parameters'',',
    '(''public.dts_platform_versions'',''organization-parameters'',''r.organization_id=$1''), (''public.shared_dtsi_resources'',''organization-parameters'',');
  if installed = updated then raise exception 'Missing shared resource inventory'; end if; execute updated;
  select pg_get_functiondef('parameter_catalog.purge_organization_parameter_assets(text,text,text)'::regprocedure) into strict installed;
  updated := replace(installed, 'lock table public.shared_dtsi_resources,','lock table public.dts_platform_versions,public.shared_dtsi_resources,');
  if installed = updated then raise exception 'Missing shared resource erasure lock'; end if; installed := updated;
  updated := replace(installed, '(''public.shared_dtsi_resources'',''organization_id=$1'')',
    '(''public.dts_platform_versions'',''organization_id=$1''), (''public.shared_dtsi_resources'',''organization_id=$1'')');
  if installed = updated then raise exception 'Missing shared resource erasure ownership'; end if; execute updated;
  select pg_get_functiondef('public.guard_organization_lifecycle()'::regprocedure) into strict installed;
  updated := replace(installed, 'array[''shared_dtsi_resources'',''shared_dtsi_members'',',
    'array[''dts_platform_versions'',''shared_dtsi_resources'',''shared_dtsi_members'',');
  if installed = updated then raise exception 'Missing shared resource lifecycle guard'; end if; execute updated;
end $$;
