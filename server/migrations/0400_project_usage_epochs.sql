-- Usage is derived from the canonical current view and its evidence, never
-- from write intents. Commit the invalidation in the same transaction as
-- each dependency. Projects with no stamp are cold reads, including upgrades.
create table parameter_catalog.project_usage_epochs (
  bucket text not null,
  writer integer not null,
  epoch xid8 not null,
  primary key (bucket, writer)
);
alter table parameter_catalog.project_usage_epochs owner to catalog_migration_owner;
revoke all on parameter_catalog.project_usage_epochs from public;

-- Use transition tables to pay once per statement, including bulk imports.
-- UPDATE fires once per image so changes to either side invalidate both.
create function parameter_catalog.invalidate_project_usage()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare
  buckets text[];
  stamp xid8 := pg_current_xact_id();
  slot integer := pg_backend_pid() % 64;
begin
  if tg_op = 'TRUNCATE' then
    buckets := array['*'];
  elsif tg_argv[0] = 'catalog' then
    if exists (select from changed) then buckets := array['*']; end if;
  elsif tg_argv[0] = 'audit' then
    -- Only source_origin_matches and source_revision_exclusion_matches
    -- consume audits. Unrelated reads and logins must not evict a page.
    select array_agg(distinct md5(project_id)) into buckets from changed
      where project_id is not null
        and action in ('value-change-applied','source-member-removed','source-binding-suspended');
  elsif tg_argv[0] = 'revision' then
    select array_agg(distinct md5(r.project_id)) into buckets
      from (select distinct config_revision_id from changed) c
      join public.dts_config_revisions r on r.id=c.config_revision_id;
  elsif tg_argv[0] = 'binding' then
    select array_agg(distinct md5(b.project_id)) into buckets
      from changed c join parameter_catalog.project_parameter_bindings b on b.id=c.binding_id;
  else
    select array_agg(distinct md5(project_id)) into buckets
      from changed where project_id is not null;
  end if;

  -- The writer stripe avoids a shared hot row for unrelated transactions.
  -- A repeated statement in the same transaction already carries this stamp.
  if buckets is not null then
    insert into parameter_catalog.project_usage_epochs as e(bucket, writer, epoch)
    select key, slot, stamp from unnest(buckets) as keys(key)
      where not exists (select from parameter_catalog.project_usage_epochs existing
        where existing.bucket=key and existing.writer=slot and existing.epoch=stamp)
      order by key
    on conflict (bucket,writer) do update set epoch=excluded.epoch;
  end if;
  return null;
end
$$;
alter function parameter_catalog.invalidate_project_usage() owner to catalog_migration_owner;
revoke all on function parameter_catalog.invalidate_project_usage() from public;

do $$
declare
  dependency record;
  relation regclass;
  reader name;
begin
  for dependency in select * from (values
    ('project', array[
      'parameter_catalog.project_parameter_bindings',
      'parameter_catalog.project_parameter_source_occurrences',
      'parameter_catalog.project_value_source_pins',
      'parameter_catalog.project_source_member_tombstones',
      'parameter_catalog.source_binding_suspension_receipts',
      'parameter_catalog.definition_replacement_projects',
      'public.project_parameter_value_change_requests',
      'public.project_parameter_file_candidates',
      'public.project_parameter_files',
      'public.dts_config_set',
      'public.dts_config_revisions'
    ]),
    ('audit', array['public.audit_events']),
    ('binding', array[
      'parameter_catalog.project_parameter_values',
      'parameter_catalog.binding_history_events'
    ]),
    ('revision', array[
      'public.dts_config_revision_members',
      'public.dts_logical_node_revisions',
      'public.dts_occurrence_effects',
      'public.dts_property_occurrences'
    ]),
    ('catalog', array[
      'parameter_catalog.json_instance_corrections',
      'parameter_catalog.definition_erasures',
      'parameter_catalog.organization_subject_registrations',
      'parameter_catalog.catalog_state',
      'parameter_catalog.catalog_release_subjects',
      'parameter_catalog.catalog_release_definition_heads',
      'parameter_catalog.catalog_subjects',
      'parameter_catalog.definition_revisions',
      'parameter_catalog.parameter_definitions'
    ])
  ) as dependencies(kind,relations)
  loop
    foreach relation in array dependency.relations::regclass[] loop
      execute format('create trigger usage_insert after insert on %s referencing new table as changed
        for each statement execute function parameter_catalog.invalidate_project_usage(%L)', relation, dependency.kind);
      execute format('create trigger usage_update_old after update on %s referencing old table as changed
        for each statement execute function parameter_catalog.invalidate_project_usage(%L)', relation, dependency.kind);
      execute format('create trigger usage_update_new after update on %s referencing new table as changed
        for each statement execute function parameter_catalog.invalidate_project_usage(%L)', relation, dependency.kind);
      execute format('create trigger usage_delete after delete on %s referencing old table as changed
        for each statement execute function parameter_catalog.invalidate_project_usage(%L)', relation, dependency.kind);
      execute format('create trigger usage_truncate after truncate on %s
        for each statement execute function parameter_catalog.invalidate_project_usage(%L)', relation, dependency.kind);
    end loop;
  end loop;
  for reader in
    select role.rolname from pg_catalog.pg_class tab
      cross join lateral pg_catalog.aclexplode(tab.relacl) acl
      join pg_catalog.pg_roles role on role.oid=acl.grantee
    where tab.oid='parameter_catalog.current_project_parameter_bindings'::regclass
      and acl.privilege_type='SELECT' and acl.grantee<>tab.relowner
  loop
    execute format('grant select on parameter_catalog.project_usage_epochs to %I', reader);
  end loop;
end
$$;
