-- Each observation and value pin proves one property against an effect.
-- The winning-effect index is ordered by logical node, which is only known
-- *after* resolving this property. Keep the full provenance checks intact.
create index dts_occurrence_effects_property_idx
  on public.dts_occurrence_effects(property_occurrence_id, config_revision_id);

-- Missing member names invalidate the entire revision. The normal case has
-- no missing names, so this anti-join should never walk every valid member.
create index dts_revision_missing_source_name_idx
  on public.dts_config_revision_members(config_revision_id) where source_name is null;

-- Pinned-file guards look up membership by version as well as by file.
-- They must see pins of every format, including non-DTS pins.
create index dts_revision_member_version_idx
  on public.dts_config_revision_members(file_version_id);
create index project_value_source_pins_revision_idx
  on parameter_catalog.project_value_source_pins(config_revision_id);

-- The exception for a switch or private restore requires a matching pending
-- request with a sharedSwitch.beforeFiles entry. Avoid decompressing every
-- frozen proof on each file update when there is no such request.
create index pending_dtsi_switch_scope_idx
  on public.project_parameter_value_change_requests(organization_id, project_id)
  where request_kind in ('member_addition','configuration_restore')
    and status='pending' and source_revision_application_mode='administrator_direct'
    and source_revision_context ? 'sharedSwitch';

do $migration$
declare installed text; changed text;
begin
  select pg_get_functiondef('parameter_catalog.protect_pinned_source_file()'::regprocedure) into strict installed;
  changed := replace(installed,
    $old$and public.shared_dtsi_switch_allows_change(TG_TABLE_NAME,to_jsonb(OLD),to_jsonb(NEW),TG_OP)$old$,
    $new$and (tg_table_name <> 'project_parameter_files' or (
      to_jsonb(old)->>'current_version_id' is not null and exists(
        select 1 from public.project_parameter_value_change_requests request
        where request.organization_id=to_jsonb(old)->>'organization_id' and request.project_id=to_jsonb(old)->>'project_id'
          and request.request_kind in ('member_addition','configuration_restore')
          and request.status='pending' and request.source_revision_application_mode='administrator_direct'
          and request.source_revision_context ? 'sharedSwitch')))
    and public.shared_dtsi_switch_allows_change(TG_TABLE_NAME,to_jsonb(OLD),to_jsonb(NEW),TG_OP)$new$);
  if changed=installed then raise exception 'Missing pinned file switch check'; end if;
  execute changed;

  -- Compare the complete set of required (definition, file, logical node)
  -- tuples at once. Repeated planned tuples require the same witness as
  -- before. Only non-null tuples can witness an SQL equality comparison.
  select pg_get_functiondef('parameter_catalog.assert_member_addition_receipt()'::regprocedure) into strict installed;
  changed := replace(installed,
    $old$if exists(select 1 from jsonb_array_elements(r.source_revision_context->'newProperties') planned
    where not exists(select 1 from parameter_catalog.project_parameter_bindings binding
      join parameter_catalog.project_parameter_source_occurrences occurrence on occurrence.id=binding.source_occurrence_id
      join parameter_catalog.project_value_source_pins pin on pin.binding_id=binding.id and (historical_receipt or pin.project_value_id=binding.current_value_id)
      where binding.organization_id=r.organization_id and binding.project_id=r.project_id and binding.definition_id=planned->>'definitionId'
        and occurrence.config_set_id=r.source_revision_config_set_id and occurrence.file_id=planned->>'fileId'
        and occurrence.logical_node_id=planned->>'logicalNodeId' and pin.config_revision_id=result->>'configRevisionId')) then$old$,
    $new$if exists(
    select planned->>'definitionId', planned->>'fileId', planned->>'logicalNodeId'
      from jsonb_array_elements(r.source_revision_context->'newProperties') planned
    except
    select binding.definition_id, occurrence.file_id, occurrence.logical_node_id
      from parameter_catalog.project_value_source_pins pin
      join parameter_catalog.project_parameter_bindings binding on pin.binding_id=binding.id
      join parameter_catalog.project_parameter_source_occurrences occurrence on occurrence.id=binding.source_occurrence_id
      where binding.organization_id=r.organization_id and binding.project_id=r.project_id
        and occurrence.config_set_id=r.source_revision_config_set_id and pin.config_revision_id=result->>'configRevisionId'
        and (historical_receipt or pin.project_value_id=binding.current_value_id)
        and binding.definition_id is not null and occurrence.file_id is not null and occurrence.logical_node_id is not null) then$new$);
  if changed=installed then raise exception 'Missing member addition source witness check'; end if;
  execute changed;
end $migration$;

-- For an INSERT there is only NEW's organization. Once the guard has
-- resolved it and locked its active row FOR SHARE, it would otherwise
-- resolve and lock the same organization again in the suspension loop.
-- Keep the full erasure/suspension paths, every UPDATE/DELETE and all
-- operations outside source ingestion on the original code path.
do $migration$
declare installed text; changed text;
begin
  select pg_get_functiondef('public.guard_organization_lifecycle()'::regprocedure) into strict installed;
  changed := replace(installed,
    $old$-- FK deletion may detach a departed B account$old$,
    $new$if tg_op='INSERT' and state='active' and (
      (tg_table_schema='public' and tg_table_name in ('dts_nodes','dts_properties','dts_node_occurrences',
        'dts_property_occurrences','dts_occurrence_effects','dts_logical_nodes','dts_logical_node_revisions',
        'dts_config_revision_members','project_parameter_files','project_parameter_file_versions'))
      or (tg_table_schema='parameter_catalog' and tg_table_name in ('project_parameter_source_occurrences',
        'parameter_observations','project_parameter_bindings','project_parameter_values',
        'project_value_source_pins','binding_history_events'))
    ) then return new; end if;
    -- FK deletion may detach a departed B account$new$);
  if changed=installed then raise exception 'Missing organization lifecycle lock check'; end if;
  execute changed;
end $migration$;

-- Normal writes have no purge authority. Only look up PK metadata for the
-- exact row when this transaction has a capability for the relation.
create or replace function parameter_catalog.definition_purge_allows_change(
  p_schema text, p_table text, p_row jsonb, p_operation text
) returns boolean language sql stable security definer
set search_path = pg_catalog, parameter_catalog as $$
  select case when exists (
    select 1 from parameter_catalog.definition_purge_rows
    where transaction_id=txid_current() and relation_name=p_schema||'.'||p_table
  ) then exists (
    select 1 from parameter_catalog.definition_purge_rows allowed
    where allowed.transaction_id=txid_current() and allowed.relation_name=p_schema||'.'||p_table
      and allowed.row_key=parameter_catalog.definition_purge_key(to_regclass(p_schema||'.'||p_table),p_row)
      and allowed.operation=p_operation
  ) else false end;
$$;
