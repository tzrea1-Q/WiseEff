-- A revision may reuse a previous value pin without creating another value.
-- Freeze that small set in the first ready transaction. Mark closed heads when superseded. Older revisions
-- without such a receipt continue to be provable by their own source pins.
create table parameter_catalog.dts_managed_scope_closures (
  config_revision_id text primary key references public.dts_config_revisions(id) on delete cascade,
  superseded boolean not null default false
);
create table parameter_catalog.dts_managed_scope_carried_pins (
  config_revision_id text not null references parameter_catalog.dts_managed_scope_closures(config_revision_id) on delete cascade,
  source_pin_id text not null references parameter_catalog.project_value_source_pins(id) on delete cascade,
  primary key (config_revision_id, source_pin_id)
);
create index dts_managed_scope_carried_pin_idx on parameter_catalog.dts_managed_scope_carried_pins(source_pin_id);
alter table parameter_catalog.dts_managed_scope_closures owner to catalog_migration_owner;
alter table parameter_catalog.dts_managed_scope_carried_pins owner to catalog_migration_owner;

create function parameter_catalog.managed_dts_owner_compatible(p_revision text,p_parent text)
returns text language sql stable security invoker as $$
  with recursive ancestors as (
    select n.logical_node_id,n.parent_logical_node_id,n.compatible,array[n.logical_node_id] as visited
      from public.dts_logical_node_revisions n where n.config_revision_id=p_revision and n.logical_node_id=p_parent
    union all
    select n.logical_node_id,n.parent_logical_node_id,n.compatible,a.visited||n.logical_node_id
      from ancestors a join public.dts_logical_node_revisions n on n.config_revision_id=p_revision
       and n.logical_node_id=a.parent_logical_node_id
      where a.compatible is null and not n.logical_node_id=any(a.visited)
  )
  select compatible from ancestors where compatible is not null order by cardinality(visited) limit 1
$$;
alter function parameter_catalog.managed_dts_owner_compatible(text,text) owner to catalog_migration_owner;
revoke all on function parameter_catalog.managed_dts_owner_compatible(text,text) from public;

-- Pin and target must meet in one tenant, config set, logical instance and
-- actual winning source. Reuse across revisions additionally requires the
-- original file span, semantic AST and driver identity.
create function parameter_catalog.managed_dts_pin_effect(p_pin text, p_revision text)
returns table(logical_node_id text, node_revision_id text, property_name text, effect_id text)
language sql stable security invoker as $$
  select target.logical_node_id, target.id, source.property_name, winner.id
  from parameter_catalog.project_value_source_pins pin
  join parameter_catalog.project_parameter_source_occurrences occurrence
    on occurrence.id=pin.source_occurrence_id and occurrence.organization_id=pin.organization_id
   and occurrence.project_id=pin.project_id and occurrence.occurrence_kind='dts'
  join public.dts_config_revisions pinned_revision on pinned_revision.id=pin.config_revision_id
   and pinned_revision.config_set_id=occurrence.config_set_id
  join public.dts_config_revisions requested on requested.id=p_revision and requested.organization_id=pin.organization_id
   and requested.project_id=pin.project_id and requested.config_set_id=occurrence.config_set_id
   and requested.revision_number>=pinned_revision.revision_number
  join public.dts_logical_node_revisions original on original.config_revision_id=pin.config_revision_id
   and original.logical_node_id=occurrence.logical_node_id
  join public.dts_logical_node_revisions target on target.config_revision_id=requested.id and target.logical_node_id=original.logical_node_id
   and original.compatible is not distinct from target.compatible
  join public.dts_property_occurrences original_source on original_source.id=pin.property_occurrence_id
   and original_source.config_revision_id=pin.config_revision_id and original_source.file_version_id=pin.file_version_id
   and original_source.property_name=pin.locator->>'propertyName'
  join public.dts_config_revision_members member on member.config_revision_id=requested.id and member.file_id=pin.file_id
   and member.file_version_id=pin.file_version_id
  join lateral (
    select e.id,e.effect_kind,e.property_occurrence_id,e.node_occurrence_id
      from public.dts_occurrence_effects e where e.config_revision_id=requested.id and e.logical_node_revision_id=target.id
      and e.property_name=original_source.property_name order by e.source_order desc,e.id desc limit 1
  ) winner on winner.effect_kind in ('set','override')
  join public.dts_property_occurrences source on source.id=winner.property_occurrence_id and source.node_occurrence_id=winner.node_occurrence_id
   and source.config_revision_id=requested.id and source.property_name=original_source.property_name and source.file_version_id=pin.file_version_id
   and (source.id=original_source.id or (requested.id<>pinned_revision.id and source.start_offset=original_source.start_offset
        and source.end_offset=original_source.end_offset and source.ast_json=original_source.ast_json
        and (original.compatible is not null or
          (original.name=target.name and
           parameter_catalog.managed_dts_owner_compatible(pinned_revision.id,original.parent_logical_node_id)
           is not distinct from parameter_catalog.managed_dts_owner_compatible(requested.id,target.parent_logical_node_id)))))
  where pin.id=p_pin and pin.format='dts' and pin.value_state='present';
$$;
alter function parameter_catalog.managed_dts_pin_effect(text,text) owner to catalog_migration_owner;
revoke all on function parameter_catalog.managed_dts_pin_effect(text,text) from public;

-- Capture once, at the end of the first ready transaction. At this point all
-- derived facts, exact pins, suspensions and restorations written by the
-- source operation are visible. No later registration change can rewrite it.
create function parameter_catalog.capture_managed_dts_revision_scope(closed text,org_id text,project text,set_id text)
returns void language plpgsql security definer set search_path=pg_catalog as $$
begin
    insert into parameter_catalog.dts_managed_scope_closures(config_revision_id) values(closed) on conflict do nothing;
    if found then
      insert into parameter_catalog.dts_managed_scope_carried_pins(config_revision_id,source_pin_id)
      select closed,pin.id from parameter_catalog.current_project_parameter_bindings binding
      join parameter_catalog.project_value_source_pins pin on pin.project_value_id=binding.current_value_id
        and pin.binding_id=binding.id and pin.organization_id=binding.organization_id and pin.project_id=binding.project_id
        and pin.source_occurrence_id=binding.source_occurrence_id and pin.definition_id=binding.definition_id
      join parameter_catalog.project_parameter_source_occurrences occurrence on occurrence.id=pin.source_occurrence_id
        and occurrence.logical_node_id=binding.logical_node_id and occurrence.config_set_id=set_id
      where binding.organization_id=org_id and binding.project_id=project
        and pin.format='dts' and pin.value_state='present' and pin.config_revision_id<>closed
        and exists (select 1 from parameter_catalog.managed_dts_pin_effect(pin.id,closed))
        and exists (
          select 1 from parameter_catalog.organization_subject_registrations registration
          join parameter_catalog.catalog_state state on true
          join parameter_catalog.catalog_release_subjects membership on membership.release_id=state.current_catalog_release_id
            and membership.subject_id=binding.subject_id and membership.lifecycle='active'
          join parameter_catalog.catalog_subjects subject on subject.id=membership.subject_id
          join parameter_catalog.catalog_release_definition_heads head on head.release_id=state.current_catalog_release_id
            and head.definition_id=binding.definition_id
          join parameter_catalog.definition_revisions definition on definition.id=head.revision_id
            and definition.definition_id=head.definition_id and coalesce(definition.content->>'lifecycle','active') in ('active','deprecated')
          cross join lateral (select coalesce(registration.owner_subject_id,case when to_jsonb(membership)->>'rules_snapshot' is null
            then subject.owner_subject_id else to_jsonb(membership)->'rules_snapshot'->>'ownerSubjectId' end) as id) owner
          where registration.id=binding.registration_id and registration.organization_id=binding.organization_id
            and registration.subject_id=binding.subject_id and registration.status='active'
            and (owner.id is null or exists (
              select 1 from parameter_catalog.catalog_release_subjects om join parameter_catalog.organization_subject_registrations org
                on org.subject_id=om.subject_id and org.organization_id=binding.organization_id and org.status='active'
              where om.subject_id=owner.id and om.release_id=state.current_catalog_release_id and om.lifecycle='active'
            ))
        ) and (binding.project_id,binding.id) not in (
          select suspended.project_id,suspended.binding_id from parameter_catalog.current_source_binding_suspensions(org_id) suspended);
    end if;
end $$;
alter function parameter_catalog.capture_managed_dts_revision_scope(text,text,text,text) owner to catalog_migration_owner;
revoke all on function parameter_catalog.capture_managed_dts_revision_scope(text,text,text,text) from public;

create function parameter_catalog.capture_ready_dts_revision_scope() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if exists (select 1 from public.dts_config_revisions r where r.id=new.id and r.status<>'resolving')
     and exists (select 1 from public.dts_logical_node_revisions n where n.config_revision_id=new.id) then
    perform parameter_catalog.capture_managed_dts_revision_scope(new.id,new.organization_id,new.project_id,new.config_set_id);
  end if;
  return null;
end $$;
alter function parameter_catalog.capture_ready_dts_revision_scope() owner to catalog_migration_owner;
revoke all on function parameter_catalog.capture_ready_dts_revision_scope() from public;
create constraint trigger capture_ready_dts_revision_scope after insert or update of status on public.dts_config_revisions
  deferrable initially deferred for each row execute function parameter_catalog.capture_ready_dts_revision_scope();

-- A trigger observes every writer, including draft promotion and revision
-- imports. The closed scope and successor commit or roll back together.
create function parameter_catalog.close_managed_dts_revision_scope() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare closed text; old_latest text; new_latest text; old_effective text; new_effective text;
  effective_states constant text[] := array['resolved','validated','compiled','pending_approval'];
begin
  if tg_op='UPDATE' and (old.status='resolving')=(new.status='resolving')
     and (old.status=any(effective_states))=(new.status=any(effective_states)) then return new; end if;
  perform 1 from public.dts_config_set where id=new.config_set_id and organization_id=new.organization_id
    and project_id=new.project_id for update;
  select id into old_latest from public.dts_config_revisions where config_set_id=new.config_set_id
    and organization_id=new.organization_id and project_id=new.project_id and status<>'resolving'
    order by revision_number desc limit 1;
  select id into old_effective from public.dts_config_revisions where config_set_id=new.config_set_id
    and organization_id=new.organization_id and project_id=new.project_id and status in ('resolved','validated','compiled','pending_approval')
    order by revision_number desc limit 1;
  select candidate.id into new_latest from (
    (select id,revision_number from public.dts_config_revisions where config_set_id=new.config_set_id
       and organization_id=new.organization_id and project_id=new.project_id and id<>new.id and status<>'resolving'
       order by revision_number desc limit 1)
    union all select new.id,new.revision_number where new.status<>'resolving'
  ) candidate order by revision_number desc limit 1;
  select candidate.id into new_effective from (
    (select id,revision_number from public.dts_config_revisions where config_set_id=new.config_set_id
       and organization_id=new.organization_id and project_id=new.project_id and id<>new.id and status in ('resolved','validated','compiled','pending_approval')
       order by revision_number desc limit 1)
    union all select new.id,new.revision_number where new.status=any(effective_states)
  ) candidate order by revision_number desc limit 1;
  for closed in select h.id from unnest(array[old_latest,old_effective]) h(id)
    where h.id is not null and h.id is distinct from new_latest and h.id is distinct from new_effective group by h.id loop
    -- A pre-upgrade current head might still lack a first-ready snapshot.
    perform parameter_catalog.capture_managed_dts_revision_scope(closed,new.organization_id,new.project_id,new.config_set_id);
    update parameter_catalog.dts_managed_scope_closures set superseded=true where config_revision_id=closed and not superseded;
  end loop;
  return new;
end $$;
alter function parameter_catalog.close_managed_dts_revision_scope() owner to catalog_migration_owner;
grant select, update(id) on public.dts_config_set to catalog_migration_owner;
revoke all on function parameter_catalog.close_managed_dts_revision_scope() from public;
create trigger close_managed_dts_revision_scope before insert or update of status on public.dts_config_revisions
  for each row execute function parameter_catalog.close_managed_dts_revision_scope();

do $$ declare reader name; begin
  for reader in select r.rolname from pg_roles r where r.rolcanlogin and not r.rolsuper and not r.rolinherit
    and (shobj_description(r.oid,'pg_authid')='wiseeff-publication-runtime:official'
      or shobj_description(r.oid,'pg_authid') ~ '^wiseeff-publication-runtime:lab:[a-z0-9]{6,24}$')
    and has_table_privilege(r.oid,'parameter_catalog.project_value_source_pins','INSERT')
  loop
    execute format('grant select on parameter_catalog.dts_managed_scope_closures,parameter_catalog.dts_managed_scope_carried_pins to %I',reader);
    execute format('grant execute on function parameter_catalog.managed_dts_owner_compatible(text,text) to %I',reader);
    execute format('grant execute on function parameter_catalog.managed_dts_pin_effect(text,text) to %I',reader);
  end loop;
end $$;

-- Both derived relations follow their owning revision and source pins on erase.
do $$ declare installed text; updated text;
begin
  select pg_get_functiondef('parameter_catalog.preview_organization_deletion_0276(text,text)'::regprocedure) into strict installed;
  updated := replace(installed, '(''public.dts_node_occurrences'',''projects'',',
    $rows$('parameter_catalog.dts_managed_scope_closures','projects','r.config_revision_id in
      (select id from public.dts_config_revisions where organization_id=$1)'),
    ('parameter_catalog.dts_managed_scope_carried_pins','projects','r.config_revision_id in
      (select id from public.dts_config_revisions where organization_id=$1)'),
    ('public.dts_node_occurrences','projects',$rows$);
  if updated=installed then raise exception 'Missing DTS revision erasure inventory'; end if;
  execute updated;
end $$;
