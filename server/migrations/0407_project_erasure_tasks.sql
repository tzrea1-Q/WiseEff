-- Coordination and progress only. No actor credentials, object paths or
-- deletion authority. The private transactional erasure receipt is definitive.
create table public.project_erasure_tasks (
  organization_id text not null references public.organizations(id) on delete cascade,
  project_id text not null,
  digest text not null check (digest ~ '^[0-9a-f]{64}$'),
  attempt uuid not null,
  phase text not null check (phase in ('queued','checking','deleting','objects','failed')),
  total_objects integer check (total_objects >= 0),
  failure text,
  expires_at timestamptz not null,
  primary key (organization_id,project_id)
);
create trigger organization_lifecycle_guard before insert or update on public.project_erasure_tasks
  for each row execute function public.guard_organization_lifecycle();

-- Expired progress must be removed before the final ownership check.
grant select,delete on public.project_erasure_tasks to catalog_migration_owner;
do $$
declare installed text; changed text; api_name name;
begin
  select pg_get_functiondef('parameter_catalog.preview_organization_deletion_0276(text,text)'::regprocedure) into strict installed;
  changed := replace(installed, '(''public.jobs'',''producers'',',
    '(''public.project_erasure_tasks'',''producers'',''r.organization_id=$1''), (''public.jobs'',''producers'',');
  if installed=changed then raise exception 'Missing organization job inventory'; end if;
  execute changed;
  select pg_get_functiondef('parameter_catalog.purge_organization_parameter_assets(text,text,text)'::regprocedure) into strict installed;
  changed := replace(installed,'delete from public.parameter_object_writes where organization_id=org;',
    'delete from public.project_erasure_tasks where organization_id=org;
     delete from public.parameter_object_writes where organization_id=org;');
  if installed=changed then raise exception 'Missing organization cleanup'; end if;
  execute changed;
  for api_name in select rolname from pg_roles where rolcanlogin and not rolsuper and not rolinherit
    and has_function_privilege(oid,'parameter_catalog.purge_project(text,text,text,text)','execute')
    and (shobj_description(oid,'pg_authid')='wiseeff-publication-runtime:official'
      or shobj_description(oid,'pg_authid') ~ '^wiseeff-publication-runtime:lab:[a-z0-9]{6,24}$')
  loop
    execute format('grant select,insert,update,delete on public.project_erasure_tasks to %I',api_name);
  end loop;
end $$;
