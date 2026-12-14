-- Keep 0403's ownership predicates and the private per-transaction row
-- capabilities. Compute each PK projection once per table, never once per
-- row. No target arrays, full-row JSON conversion, or user-selected tables.
create or replace function parameter_catalog.purge_project(p_org text,p_project text,p_actor text,p_digest text) returns void
language plpgsql security definer set search_path=pg_catalog,parameter_catalog,public as $$
declare
 entry record;
 refs text[];
 key_fields text;
 key_match text;
 marked bigint;
 commands text[] := '{}';
 retry text[];
 command text;
 xid bigint := txid_current();
begin
 perform parameter_catalog.lock_project_erasure(p_org,p_project,p_actor);
 if exists(select 1 from parameter_catalog.project_erasures where organization_id=p_org and project_id=p_project) then return; end if;
 if not exists(select 1 from public.projects where organization_id=p_org and id=p_project) then raise exception using errcode='P0002',message='Project not found'; end if;
 select coalesce(array_agg(distinct storage_key order by storage_key),'{}') into refs from (
   select v.storage_key from public.project_parameter_file_versions v join public.project_parameter_files f on f.id=v.file_id where f.organization_id=p_org and f.project_id=p_project
   union all select storage_key from public.project_parameter_file_candidates where organization_id=p_org and project_id=p_project
   union all select object_ref from public.project_parameter_plane_archives where organization_id=p_org and project_id=p_project
   union all select overlay_source_storage_key from public.dts_reload_runs where organization_id=p_org and project_id=p_project
   union all select overlay_artifact_storage_key from public.dts_reload_runs where organization_id=p_org and project_id=p_project) objects
 where storage_key is not null;
 set constraints all deferred;
 -- Dependents first. In particular, detach decisions before review tasks,
 -- and delete files before versions: files reference their current version
 -- and cascade DELETE to their already marked versions.
 for entry in select * from (values
    (1,'parameter_catalog.source_binding_suspension_receipts','organization_id=$1 and project_id=$2'),
    (2,'public.member_addition_intents','organization_id=$1 and project_id=$2'),
    (3,'parameter_catalog.plane_disposal_runs','organization_id=$1 and project_id=$2'),
    (4,'public.project_parameter_plane_archives','organization_id=$1 and project_id=$2'),
    (5,'public.dts_reload_device_residue','organization_id=$1 and project_id=$2'),
    (6,'public.dts_reload_run_targets','reload_run_id in (select id from public.dts_reload_runs where organization_id=$1 and project_id=$2)'),
    (7,'public.dts_reload_runs','organization_id=$1 and project_id=$2'),
    (8,'public.parameter_review_decisions','request_id in (select id from public.parameter_change_requests where organization_id=$1 and project_id=$2)'),
    (9,'public.parameter_submission_items','submission_round_id in (select id from public.parameter_submission_rounds where organization_id=$1 and project_id=$2)'),
    (10,'public.parameter_file_sync_conflicts','organization_id=$1 and project_id=$2'),
    (11,'public.project_parameter_value_change_targets','organization_id=$1 and project_id=$2'),
    (12,'parameter_catalog.binding_history_events','binding_id in (select id from parameter_catalog.project_parameter_bindings where organization_id=$1 and project_id=$2)'),
    (13,'public.project_parameter_value_change_requests','organization_id=$1 and project_id=$2'),
    (14,'public.project_parameter_value_drafts','organization_id=$1 and project_id=$2'),
    (15,'parameter_catalog.project_source_member_tombstones','organization_id=$1 and project_id=$2'),
    (16,'parameter_catalog.project_value_source_pins','organization_id=$1 and project_id=$2'),
    (17,'parameter_catalog.parameter_review_evidence','organization_id=$1 and observation_id in (select id from parameter_catalog.parameter_observations where organization_id=$1 and project_id=$2)'),
    (18,'parameter_catalog.parameter_observation_matches','organization_id=$1 and project_id=$2'),
    (19,'parameter_catalog.parameter_observations','organization_id=$1 and project_id=$2'),
    (20,'parameter_catalog.definition_replacement_projects','organization_id=$1 and project_id=$2'),
    (21,'parameter_catalog.project_parameter_values','binding_id in (select id from parameter_catalog.project_parameter_bindings where organization_id=$1 and project_id=$2)'),
    (22,'parameter_catalog.project_parameter_bindings','organization_id=$1 and project_id=$2'),
    (23,'parameter_catalog.project_parameter_source_occurrences','organization_id=$1 and project_id=$2'),
    (24,'public.parameter_drafts','organization_id=$1 and project_id=$2'),
    (25,'public.parameter_draft_identity_invalidations','organization_id=$1 and project_id=$2'),
    (26,'public.parameter_history_entries','organization_id=$1 and project_id=$2'),
    (27,'public.parameter_change_requests','organization_id=$1 and project_id=$2'),
    (28,'public.parameter_submission_rounds','organization_id=$1 and project_id=$2'),
    (29,'public.parameter_import_batches','organization_id=$1 and project_id=$2'),
    (30,'public.project_parameter_initialization_reviews','organization_id=$1 and project_id=$2'),
    (31,'public.project_parameter_initialization_drafts','organization_id=$1 and project_id=$2'),
    (32,'public.identity_mapping_tasks','organization_id=$1 and project_id=$2'),
    (33,'public.dts_property_occurrence_spec_decisions','organization_id=$1 and project_id=$2'),
    (34,'public.parameter_spec_matcher_overrides','organization_id=$1 and project_id=$2'),
    (35,'public.parameter_spec_review_tasks','organization_id=$1 and project_id=$2'),
    (36,'public.dts_sensitive_node_rules','organization_id=$1 and project_id=$2'),
    (37,'public.project_parameter_binding_revisions','binding_id in (select id from public.project_parameter_bindings where organization_id=$1 and project_id=$2)'),
    (38,'public.project_parameter_bindings','organization_id=$1 and project_id=$2'),
    (39,parameter_catalog.definition_purge_legacy_relation('public.project_parameter_values'),'organization_id=$1 and project_id=$2'),
    (40,'public.dts_release_baseline_members','baseline_id in (select id from public.dts_release_baseline where config_set_id in (select id from public.dts_config_set where organization_id=$1 and project_id=$2))'),
    (41,'public.dts_release_baseline','config_set_id in (select id from public.dts_config_set where organization_id=$1 and project_id=$2)'),
    (42,'public.dts_validation_diagnostics','validation_run_id in (select id from public.dts_validation_runs where config_revision_id in (select id from public.dts_config_revisions where organization_id=$1 and project_id=$2))'),
    (43,'public.dts_validation_runs','config_revision_id in (select id from public.dts_config_revisions where organization_id=$1 and project_id=$2)'),
    (44,'public.dts_occurrence_effects','config_revision_id in (select id from public.dts_config_revisions where organization_id=$1 and project_id=$2)'),
    (45,'public.dts_property_occurrences','config_revision_id in (select id from public.dts_config_revisions where organization_id=$1 and project_id=$2)'),
    (46,'public.dts_node_occurrences','config_revision_id in (select id from public.dts_config_revisions where organization_id=$1 and project_id=$2)'),
    (47,'public.project_shared_dtsi_snapshots','reference_id in(select id from public.project_shared_dtsi_references where organization_id=$1 and project_id=$2)'),
    (48,'public.project_shared_dtsi_references','organization_id=$1 and project_id=$2'),
    (49,'public.dts_logical_node_revisions','config_revision_id in (select id from public.dts_config_revisions where organization_id=$1 and project_id=$2)'),
    (50,'public.dts_config_revision_members','config_revision_id in (select id from public.dts_config_revisions where organization_id=$1 and project_id=$2)'),
    (51,'public.dts_config_revisions','organization_id=$1 and project_id=$2'),
    (52,'public.dts_logical_nodes','organization_id=$1 and project_id=$2'),
    (53,'public.project_parameter_file_candidates','organization_id=$1 and project_id=$2'),
    (54,'public.dts_phandle_refs','from_property_id in (select p.id from public.dts_properties p join public.dts_nodes n on n.id=p.node_id join public.project_parameter_file_versions v on v.id=n.file_version_id join public.project_parameter_files f on f.id=v.file_id where f.organization_id=$1 and f.project_id=$2)'),
    (55,'public.dts_properties','node_id in (select n.id from public.dts_nodes n join public.project_parameter_file_versions v on v.id=n.file_version_id join public.project_parameter_files f on f.id=v.file_id where f.organization_id=$1 and f.project_id=$2)'),
    (56,'public.dts_nodes','file_version_id in (select v.id from public.project_parameter_file_versions v join public.project_parameter_files f on f.id=v.file_id where f.organization_id=$1 and f.project_id=$2)'),
    (57,'public.project_parameter_files','organization_id=$1 and project_id=$2'),
    (58,'public.project_parameter_file_versions','file_id in (select id from public.project_parameter_files where organization_id=$1 and project_id=$2)'),
    (59,'public.dts_config_set','organization_id=$1 and project_id=$2'),
    (60,'public.project_modules','organization_id=$1 and project_id=$2'),
    (61,'public.projects','organization_id=$1 and id=$2')
 ) owned(position,relation_name,predicate) order by position loop
   -- Match definition_purge_key exactly, including composite text PKs.
   -- A schema change introducing a new key type requires an explicit review.
   select string_agg(format('%L,r.%I',a.attname,a.attname),', ' order by a.attnum),
          string_agg(format('r.%I = (m.row_key ->> %L)',a.attname,a.attname),' and ' order by a.attnum)
     into key_fields, key_match
     from pg_catalog.pg_index i
     join pg_catalog.pg_attribute a on a.attrelid=i.indrelid and a.attnum=any(i.indkey)
     where i.indrelid=entry.relation_name::regclass and i.indisprimary
     having bool_and(a.atttypid='pg_catalog.text'::regtype);
   if key_fields is null then
     raise exception 'Unsupported project erasure key on %',entry.relation_name;
   end if;
   -- A surrounding organization purge can have unrelated private marks.
   -- Never consume marks belonging to a different operation on this table.
   if exists (select 1 from parameter_catalog.definition_purge_rows m
              where m.transaction_id=xid and m.relation_name=entry.relation_name) then
     raise exception 'Conflicting project erasure scope on %',entry.relation_name;
   end if;
   execute format(
     'insert into parameter_catalog.definition_purge_rows(transaction_id,relation_name,row_key,operation)
      select $3,$4,jsonb_build_object(%s),''DELETE'' from %s r where %s',
     key_fields,entry.relation_name,entry.predicate)
     using p_org,p_project,xid,entry.relation_name;
   get diagnostics marked = row_count;
   if marked > 0 then
     commands := array_append(commands,format(
       'delete from %s r using parameter_catalog.definition_purge_rows m
        where m.transaction_id=$1 and m.relation_name=%L and m.operation=''DELETE'' and %s',
       entry.relation_name,entry.relation_name,key_match));
   end if;
 end loop;

 -- Detach surviving provenance without rewriting the independent content.
 insert into parameter_catalog.definition_purge_rows(transaction_id,relation_name,row_key,operation)
 select xid,'parameter_catalog.project_parameter_values',jsonb_build_object('id',v.id),'UPDATE'
 from parameter_catalog.project_parameter_values v
 join parameter_catalog.definition_purge_rows m on v.replaced_from_value_id=(m.row_key->>'id')
 where m.transaction_id=xid and m.relation_name='parameter_catalog.project_parameter_values' and m.operation='DELETE';
 update parameter_catalog.project_parameter_values v set replaced_from_value_id=null,replaced_from_definition_id=null
 from parameter_catalog.definition_purge_rows m
 where m.transaction_id=xid and m.relation_name='parameter_catalog.project_parameter_values' and m.operation='UPDATE'
   and v.id=(m.row_key->>'id');
 update public.debug_nodes set canonical_binding_id=null,canonical_project_id=null where organization_id=p_org and canonical_project_id=p_project;
 update public.node_operations set canonical_binding_id=null,canonical_project_id=null,canonical_pin=null,project_parameter_binding_id=null
 where organization_id=p_org and (canonical_project_id=p_project or project_parameter_binding_id in (select id from public.project_parameter_bindings where organization_id=p_org and project_id=p_project));
 update public.log_records set related_parameter_project_id=null where organization_id=p_org and related_parameter_project_id=p_project;
 update public.agent_sessions set project_id=null where organization_id=p_org and project_id=p_project;
 update public.agent_tool_calls set project_id=null where organization_id=p_org and project_id=p_project;
 update public.agent_approvals set project_id=null where organization_id=p_org and project_id=p_project;
 delete from public.user_role_bindings where organization_id=p_org and project_id=p_project;
 -- Completed legacy cutovers keep their run history, detached from this project.
 delete from public.parameter_spec_version_cutover_items where project_id=p_project;
 delete from public.parameter_spec_property_key_cutover_items where project_id=p_project;

 -- Populated upgrades can have different FK ordering. Retry only blocked
 -- commands, and only while the number of remaining commands decreases.
 while cardinality(commands)>0 loop
   retry := '{}';
   foreach command in array commands loop
     begin
       execute command using xid;
     exception when foreign_key_violation then
       retry := array_append(retry,command);
     end;
   end loop;
   if cardinality(retry)=cardinality(commands) then
     raise exception using errcode='23503',message='Project has retained references outside its deletion scope';
   end if;
   commands := retry;
 end loop;
 select coalesce(array_agg(ref order by ref),'{}') into refs from unnest(refs) ref where not parameter_catalog.definition_erasure_object_is_referenced('plane',ref);
 insert into parameter_catalog.project_erasures(organization_id,project_id,preview_digest,erased_by,pending_object_refs) values(p_org,p_project,p_digest,p_actor,refs);
 delete from parameter_catalog.definition_purge_rows where transaction_id=xid;
end;
$$;
