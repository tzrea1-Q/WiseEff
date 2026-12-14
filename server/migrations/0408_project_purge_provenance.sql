-- TG_TABLE_SCHEMA, TG_TABLE_NAME and TG_OP can carry the C collation.
-- Match the private PK's collation explicitly. Otherwise the relation and
-- operation become heap filters and each row can revisit the entire purge.
-- Keep the existing definer, ACL, transaction, table, key and operation.
create or replace function parameter_catalog.definition_purge_allows_change(
  p_schema text, p_table text, p_row jsonb, p_operation text
) returns boolean language plpgsql stable security definer
set search_path = pg_catalog, parameter_catalog as $$
declare
  rel text collate "default" := p_schema || '.' || p_table;
  k jsonb;
begin
  -- Only these six provenance relations have the reviewed single text id.
  -- Use the JSON value unchanged, just as definition_purge_key does.
  if p_schema='public' and p_table in (
    'dts_config_revisions','dts_config_revision_members','dts_logical_node_revisions',
    'dts_node_occurrences','dts_property_occurrences','dts_occurrence_effects'
  ) then
    k := jsonb_build_object('id',p_row->'id');
  else
    if not exists (select 1 from parameter_catalog.definition_purge_rows
      where transaction_id=txid_current() and relation_name=rel collate "default") then
      return false;
    end if;
    k := parameter_catalog.definition_purge_key(to_regclass(rel),p_row);
  end if;
  return exists (
    select 1 from parameter_catalog.definition_purge_rows m
    where m.transaction_id=txid_current() and m.relation_name=rel collate "default"
      and m.row_key=k and m.operation=p_operation collate "default"
  );
end $$;

-- Do not serialize the source text, offsets and diagnostics for each
-- capability check. Only project id-column keys of the reviewed relations.
do $migration$
declare
  rel regclass;
  installed text;
  changed text;
begin
  foreach rel in array array[
    'public.dts_config_revisions'::regclass, 'public.dts_config_revision_members'::regclass,
    'public.dts_logical_node_revisions'::regclass, 'public.dts_node_occurrences'::regclass,
    'public.dts_property_occurrences'::regclass, 'public.dts_occurrence_effects'::regclass
  ] loop
    if not exists (
      select 1 from pg_catalog.pg_index i join pg_catalog.pg_attribute a
        on a.attrelid=i.indrelid and a.attnum=i.indkey[0]
      where i.indrelid=rel and i.indisprimary and i.indnatts=1
        and a.attname='id' and a.atttypid='pg_catalog.text'::regtype
    ) then raise exception 'Unexpected provenance key on %',rel; end if;
  end loop;

  select pg_get_functiondef('parameter_catalog.protect_pinned_source_provenance()'::regprocedure)
    into strict installed;
  changed := replace(installed,
    $old$parameter_catalog.definition_purge_allows_change(TG_TABLE_SCHEMA,TG_TABLE_NAME,to_jsonb(OLD),TG_OP)$old$,
    $new$parameter_catalog.definition_purge_allows_change(TG_TABLE_SCHEMA,TG_TABLE_NAME,jsonb_build_object('id',OLD.id),TG_OP)$new$);
  if installed=changed then raise exception 'Missing pinned provenance capability check'; end if;
  execute changed;

  -- For DELETE there is only OLD. The project writer fence has run and
  -- the active organization is locked FOR SHARE until commit. Do not walk
  -- the same revision/file graph and lock that same organization twice.
  -- All non-active, missing-owner and update/insert paths stay unchanged.
  select pg_get_functiondef('public.guard_organization_lifecycle()'::regprocedure)
    into strict installed;
  changed := replace(installed,
    $old$if tg_op='INSERT' and state='active' and ($old$,
    $new$if tg_op='DELETE' and state='active' and tg_table_schema='public' and tg_table_name in (
      'dts_nodes','dts_properties','dts_phandle_refs','dts_logical_node_revisions',
      'dts_node_occurrences','dts_property_occurrences','dts_occurrence_effects'
    ) then return old; end if;
    if tg_op='INSERT' and state='active' and ($new$);
  if installed=changed then raise exception 'Missing locked active organization check'; end if;
  execute changed;
end $migration$;
