-- Every writer participates, including imports and direct SQL. Two-int
-- advisory namespaces separate project identities, admin grants and storage
-- keys. Fail a racing writer rather than letting an old snapshot through.
create function public.check_project_erasure_writer(ns text, rel text, image jsonb)
returns void language plpgsql set search_path=pg_catalog as $$
declare project text; other_project text;
begin
  if image is null then return; end if;
  project := image->>'project_id';
  if ns='parameter_catalog' then
    case rel
      when 'project_parameter_values','binding_history_events' then
        select b.project_id into project from parameter_catalog.project_parameter_bindings b where b.id=image->>'binding_id';
        if image->>'replaced_from_value_id' is not null then
          select b.project_id into other_project from parameter_catalog.project_parameter_values v
            join parameter_catalog.project_parameter_bindings b on b.id=v.binding_id where v.id=image->>'replaced_from_value_id';
        end if;
      when 'parameter_review_evidence' then
        select o.project_id into project from parameter_catalog.parameter_observations o where o.id=image->>'observation_id';
      else null;
    end case;
  elsif ns='public' then
    case rel
      when 'projects' then project := image->>'id';
      when 'user_role_bindings' then
        if project is null and image->>'role_id' in ('admin','platform-admin')
            and not pg_try_advisory_xact_lock(40502,hashtext(image->>'user_id')) then
          raise exception using errcode='55P03',message='Administrator grant in use';
        end if;
      when 'log_records' then project := image->>'related_parameter_project_id';
      when 'debug_nodes','node_operations' then
        project := image->>'canonical_project_id';
        if image->>'project_parameter_binding_id' is not null then
          select b.project_id into other_project from public.project_parameter_bindings b where b.id=image->>'project_parameter_binding_id';
        end if;
      when 'project_shared_dtsi_snapshots' then
        select r.project_id into project from public.project_shared_dtsi_references r where r.id=image->>'reference_id';
      when 'project_parameter_file_versions' then
        select f.project_id into project from public.project_parameter_files f where f.id=image->>'file_id';
      when 'project_parameter_binding_revisions' then
        select b.project_id into project from public.project_parameter_bindings b where b.id=image->>'binding_id';
      when 'parameter_review_decisions' then
        select r.project_id into project from public.parameter_change_requests r where r.id=image->>'request_id';
      when 'parameter_submission_items' then
        select r.project_id into project from public.parameter_submission_rounds r where r.id=image->>'submission_round_id';
      when 'dts_reload_run_targets' then
        select r.project_id into project from public.dts_reload_runs r where r.id=image->>'reload_run_id';
      when 'dts_release_baseline' then
        select s.project_id into project from public.dts_config_set s where s.id=image->>'config_set_id';
      when 'dts_release_baseline_members' then
        select s.project_id into project from public.dts_release_baseline b join public.dts_config_set s on s.id=b.config_set_id where b.id=image->>'baseline_id';
      when 'dts_validation_diagnostics' then
        select r.project_id into project from public.dts_validation_runs v join public.dts_config_revisions r on r.id=v.config_revision_id where v.id=image->>'validation_run_id';
      when 'dts_config_revision_members','dts_logical_node_revisions','dts_validation_runs',
           'dts_node_occurrences','dts_property_occurrences','dts_occurrence_effects' then
        select r.project_id into project from public.dts_config_revisions r where r.id=image->>'config_revision_id';
      when 'dts_nodes' then
        select f.project_id into project from public.project_parameter_file_versions v
          join public.project_parameter_files f on f.id=v.file_id where v.id=image->>'file_version_id';
      when 'dts_properties' then
        select f.project_id into project from public.dts_nodes n join public.project_parameter_file_versions v on v.id=n.file_version_id
          join public.project_parameter_files f on f.id=v.file_id where n.id=image->>'node_id';
      when 'dts_phandle_refs' then
        select f.project_id into project from public.dts_properties p join public.dts_nodes n on n.id=p.node_id
          join public.project_parameter_file_versions v on v.id=n.file_version_id join public.project_parameter_files f on f.id=v.file_id
          where p.id=image->>'from_property_id';
      else null;
    end case;
  end if;
  if (project is not null and not pg_try_advisory_xact_lock_shared(40501,hashtext(project)))
     or (other_project is not null and not pg_try_advisory_xact_lock_shared(40501,hashtext(other_project))) then
    raise exception using errcode='55P03',message='Project erasure in progress';
  end if;
end $$;
revoke all on function public.check_project_erasure_writer(text,text,jsonb) from public;

-- Use both images already available to the lifecycle guard. Only changes to
-- storage identity participate in the object fence. An indexing status
-- update on log_source_snapshots never waits for unrelated erasures.
create function public.check_project_erasure_images(ns text, rel text, before_row jsonb, after_row jsonb)
returns void language plpgsql set search_path=pg_catalog as $$
declare field text; k text;
begin
  if rel <> 'project_erasure_tasks' then
    perform public.check_project_erasure_writer(ns,rel,before_row);
    perform public.check_project_erasure_writer(ns,rel,after_row);
  end if;
  if ns='public' and rel in ('project_parameter_plane_archives','project_parameter_file_versions',
      'project_parameter_file_candidates','dts_reload_runs','knowledge_files','log_file_objects',
      'log_source_snapshots','product_feedback_attachments') then
    foreach field in array array['storage_key','object_ref','overlay_source_storage_key','overlay_artifact_storage_key'] loop
      if before_row->>field is not distinct from after_row->>field then continue; end if;
      foreach k in array array[before_row->>field,after_row->>field] loop
        if k is not null and not pg_try_advisory_xact_lock_shared(40503,hashtext(k) & 2047) then
          raise exception using errcode='55P03',message='Object erasure in progress';
        end if;
      end loop;
    end loop;
  end if;
end $$;
revoke all on function public.check_project_erasure_images(text,text,jsonb,jsonb) from public;

do $$
declare installed text; changed text;
begin
  select pg_get_functiondef('public.guard_organization_lifecycle()'::regprocedure) into strict installed;
  changed := replace(installed, 'if tg_op <> ''DELETE'' then new_value=to_jsonb(new); end if;',
    $inject$if tg_op <> 'DELETE' then new_value=to_jsonb(new); end if;
  perform public.check_project_erasure_images(tg_table_schema,tg_table_name,old_value,new_value);$inject$);
  if changed=installed then raise exception 'Lifecycle row images unavailable'; end if;
  execute changed;
end $$;

-- Reserve identities before the tombstone probe as well. Those guards run
-- before the lifecycle trigger on some upgraded databases.
do $$
declare installed text; changed text; routine regprocedure; field text;
begin
  foreach routine in array array['parameter_catalog.reject_erased_project()'::regprocedure,
                                'parameter_catalog.reject_erased_project_reference()'::regprocedure] loop
    field := case when routine='parameter_catalog.reject_erased_project()'::regprocedure then 'id' else 'project_id' end;
    select pg_get_functiondef(routine) into strict installed;
    changed := replace(installed, E'begin\n', format($guard$begin
 if new.%1$I is not null and not pg_try_advisory_xact_lock_shared(40501,hashtext(new.%1$I)) then
   raise exception using errcode='55P03',message='Project erasure in progress';
 end if;
$guard$,field));
    if changed=installed then raise exception 'Missing project identity probe'; end if;
    execute changed;
  end loop;
end $$;

-- Four additional owned relations do not use the organization trigger.
create function public.guard_project_erasure_writer() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if tg_op<>'INSERT' then perform public.check_project_erasure_writer(tg_table_schema,tg_table_name,to_jsonb(old)); end if;
  if tg_op<>'DELETE' then perform public.check_project_erasure_writer(tg_table_schema,tg_table_name,to_jsonb(new)); return new; end if;
  return old;
end $$;
revoke all on function public.guard_project_erasure_writer() from public;
do $$
declare rel regclass;
begin
  foreach rel in array array['parameter_catalog.definition_replacement_projects'::regclass,
     'parameter_catalog.plane_disposal_runs'::regclass,'parameter_catalog.source_binding_suspension_receipts'::regclass,
     'public.project_shared_dtsi_snapshots'::regclass] loop
    execute format('create trigger project_erasure_writer before insert or update or delete on %s
      for each row execute function public.guard_project_erasure_writer()',rel);
  end loop;
end $$;

create or replace function parameter_catalog.lock_project_erasure(p_org text,p_project text,p_actor text) returns void
language plpgsql security definer set search_path=pg_catalog,parameter_catalog,public as $$
declare pending text[]; stripe integer;
begin
  perform set_config('lock_timeout','2s',true);
  perform parameter_catalog.require_project_erasure_admin(p_org,p_actor);
  perform pg_advisory_xact_lock_shared(688004000041::bigint);
  if not exists(select 1 from parameter_catalog.project_erasures where organization_id=p_org and project_id=p_project) then
    perform pg_advisory_xact_lock_shared(40504,hashtext(p_org));
  end if;
  perform pg_advisory_xact_lock(40501,hashtext(p_project));
  -- Reserve the writer mode too. On PG16 a queued second confirmation
  -- can make a later try-lock in the first transaction's row trigger fail
  -- when the holder only owns the exclusive mode. Keep the exclusive lock.
  perform pg_advisory_xact_lock_shared(40501,hashtext(p_project));
  perform pg_advisory_xact_lock_shared(40502,hashtext(p_actor));
  perform 1 from public.users where id=p_actor for share;
  perform parameter_catalog.require_project_erasure_admin(p_org,p_actor);
  select pending_object_refs into pending from parameter_catalog.project_erasures
    where organization_id=p_org and project_id=p_project for update;
  -- Physical deletion runs after commit. Only fence the keys about to be
  -- checked and removed. Old callers still process the whole receipt.
  if not found then return; end if;
  if current_setting('wiseeff.project_erasure_batch',true)='16' then
    pending := pending[1:16];
  end if;
  -- Bound shared lock memory even for hundreds of thousands of file paths.
  for stripe in select distinct hashtext(k) & 2047 from unnest(pending) k where k is not null order by 1 loop
    perform pg_advisory_xact_lock(40503,stripe);
  end loop;
end $$;
