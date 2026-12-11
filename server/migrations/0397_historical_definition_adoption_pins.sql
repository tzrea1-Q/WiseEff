-- An adoption creates an exact value/pin for the new live contract. It does not
-- add another parameter to the DTS revision that supplied its unchanged bytes.
create index binding_history_dts_adoption_value_idx
  on parameter_catalog.binding_history_events (binding_id, new_current_value_id)
  where reason='automatic-dts-definition-adoption';

create function parameter_catalog.is_automatic_definition_adoption_value(p_binding text, p_value text)
returns boolean language sql stable strict security definer set search_path=pg_catalog as $$
  select exists (
    select 1 from parameter_catalog.binding_history_events event
    join parameter_catalog.project_parameter_bindings binding on binding.id=event.binding_id
    join public.audit_events audit on audit.id=event.success_audit_ref
      and audit.organization_id=binding.organization_id and audit.project_id=binding.project_id
      and audit.target_type='project' and audit.target_id=binding.project_id and audit.actor_type='system'
      and audit.action='automatic-dts-definition-adoption' and audit.app='parameter-bindings'
    where event.binding_id=p_binding and event.new_current_value_id=p_value
      and event.reason='automatic-dts-definition-adoption'
      and event.old_effective_revision_id<>event.new_effective_revision_id
      and event.old_current_value_id<>event.new_current_value_id
  );
$$;
alter function parameter_catalog.is_automatic_definition_adoption_value(text,text) owner to catalog_migration_owner;
revoke all on function parameter_catalog.is_automatic_definition_adoption_value(text,text) from public;

do $$
declare
  reader name;
  installed text;
  marker constant text := $marker$select count(*) from parameter_catalog.project_value_source_pins historical
        where historical.organization_id=r.organization_id$marker$;
begin
  for reader in
    select role.rolname from pg_roles role
    where has_table_privilege(role.oid,'parameter_catalog.project_value_source_pins','SELECT')
      and has_table_privilege(role.oid,'parameter_catalog.binding_history_events','SELECT')
  loop
    execute format('grant execute on function parameter_catalog.is_automatic_definition_adoption_value(text,text) to %I',reader);
  end loop;
  select pg_get_functiondef('parameter_catalog.assert_configuration_restore_receipt()'::regprocedure) into strict installed;
  -- Narrow the count of snapshot sources. The separate proof matching each
  -- frozen (binding,value,pin) to its original source remains exact.
  if (length(installed)-length(replace(installed,marker,'')))/length(marker)<>1 then
    raise exception 'Configuration restore snapshot source count has changed';
  end if;
  execute replace(installed,marker,marker || ' and not parameter_catalog.is_automatic_definition_adoption_value(historical.binding_id,historical.project_value_id)');
end $$;
