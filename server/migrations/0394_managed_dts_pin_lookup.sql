-- One immutable pin can prove at most one winning effect in a revision. Keep
-- that primary-key lookup ahead of the source graph, including when the caller
-- verifies many pins and the newly imported tables have no planner statistics.
create or replace function parameter_catalog.managed_dts_pin_effect(p_pin text, p_revision text)
returns table(logical_node_id text, node_revision_id text, property_name text, effect_id text)
language sql stable security invoker rows 1 set search_path=pg_catalog as $$
  with pin as materialized (
    select organization_id, project_id, config_revision_id, source_occurrence_id,
           file_id, file_version_id, property_occurrence_id, locator->>'propertyName' as property_name
      from parameter_catalog.project_value_source_pins
     where id=p_pin and format='dts' and value_state='present'
  ), origin as materialized (
    select pin.*, occurrence.logical_node_id, occurrence.config_set_id,
           original_source.start_offset, original_source.end_offset, original_source.ast_json
      from pin
      join parameter_catalog.project_parameter_source_occurrences occurrence
        on occurrence.id=pin.source_occurrence_id and occurrence.organization_id=pin.organization_id
       and occurrence.project_id=pin.project_id and occurrence.occurrence_kind='dts'
      join public.dts_property_occurrences original_source
        on original_source.id=pin.property_occurrence_id and original_source.config_revision_id=pin.config_revision_id
       and original_source.file_version_id=pin.file_version_id and original_source.property_name=pin.property_name
  ), target as materialized (
    select origin.*, target_node.id as node_revision_id, original.compatible, original.name as original_name,
           original.parent_logical_node_id as original_parent, target_node.name, target_node.parent_logical_node_id
      from origin
      join public.dts_config_revisions pinned_revision
        on pinned_revision.id=origin.config_revision_id and pinned_revision.config_set_id=origin.config_set_id
      join public.dts_config_revisions requested
        on requested.id=p_revision and requested.organization_id=origin.organization_id and requested.project_id=origin.project_id
       and requested.config_set_id=origin.config_set_id and requested.revision_number>=pinned_revision.revision_number
      join public.dts_config_revision_members member
        on member.config_revision_id=requested.id and member.file_id=origin.file_id and member.file_version_id=origin.file_version_id
      join public.dts_logical_node_revisions original
        on original.config_revision_id=pinned_revision.id and original.logical_node_id=origin.logical_node_id
      join public.dts_logical_node_revisions target_node
        on target_node.config_revision_id=requested.id and target_node.logical_node_id=origin.logical_node_id
       and target_node.compatible is not distinct from original.compatible
  )
  select target.logical_node_id, target.node_revision_id, target.property_name, winner.id
    from target
    join lateral (
      select e.id, e.effect_kind, e.property_occurrence_id, e.node_occurrence_id
        from public.dts_occurrence_effects e
       where e.config_revision_id=p_revision and e.logical_node_revision_id=target.node_revision_id
         and e.property_name=target.property_name
       order by e.source_order desc, e.id desc limit 1
    ) winner on winner.effect_kind in ('set','override')
    join public.dts_property_occurrences source
      on source.id=winner.property_occurrence_id and source.node_occurrence_id=winner.node_occurrence_id
     and source.config_revision_id=p_revision and source.property_name=target.property_name
     and source.file_version_id=target.file_version_id
   where source.id=target.property_occurrence_id
      or (p_revision<>target.config_revision_id and source.start_offset=target.start_offset
          and source.end_offset=target.end_offset and source.ast_json=target.ast_json
          and (target.compatible is not null or (target.original_name=target.name and
            parameter_catalog.managed_dts_owner_compatible(target.config_revision_id,target.original_parent) is not distinct from
            parameter_catalog.managed_dts_owner_compatible(p_revision,target.parent_logical_node_id))));
$$;
