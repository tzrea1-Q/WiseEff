-- Automatic and explicitly reviewed adoption use the same source, workflow and
-- current-binding checks. Only the reviewed entry point can accept other changes.
create function parameter_catalog.project_definition_adoption_options(
  p_org text, p_project text, p_release text, p_ids text[], p_manual boolean)
returns table (binding_id text, definition_id text, effective_revision_id text, target_revision_id text,
  current_value_id text, source_pin_id text, config_set_id text, block_reason text)
language sql stable security invoker set search_path=pg_catalog as $$
  select b.id, b.definition_id, b.effective_revision_id, head.revision_id, b.current_value_id, pin.id, occ.config_set_id,
    case when member.lifecycle is distinct from 'active' or reg.status is distinct from 'active'
           or (owner.id is not null and not exists (
             select 1 from parameter_catalog.organization_subject_registrations parent
             join parameter_catalog.catalog_release_subjects parent_member on parent_member.release_id=p_release
               and parent_member.subject_id=parent.subject_id and parent_member.lifecycle='active'
             where parent.organization_id=p_org and parent.subject_id=owner.id and parent.status='active'))
           then 'inactive-organization-registration'
         when occ.id is null or pin.id is null or v.id is null then 'project-revision-source-required'
         when exists (select 1 from parameter_catalog.current_source_binding_suspensions(p_org) s
           where s.project_id=p_project and s.binding_id=b.id) then 'suspended-source'
         when exists (
           select 1 from public.project_parameter_value_drafts draft
           join parameter_catalog.project_parameter_bindings draft_binding on draft_binding.id=draft.binding_id
             and draft_binding.organization_id=p_org and draft_binding.project_id=p_project
             and draft_binding.current_value_id=draft.base_current_value_id
           where draft.organization_id=p_org and draft.project_id=p_project and (draft.binding_id=b.id or (
             draft.candidate_binding_manifest @> jsonb_build_array(jsonb_build_object('bindingId',b.id,'oldValueId',b.current_value_id))
             and exists (select 1 from public.project_parameter_file_candidates candidate
               where candidate.id=draft.candidate_id and candidate.organization_id=p_org
                 and candidate.project_id=p_project and candidate.status='ready')))) then 'pending-project-draft'
         when exists (select 1 from public.project_parameter_value_change_requests request where request.organization_id=p_org
           and request.project_id=p_project and request.status='pending' and (
             occ.config_set_id in (request.batch_config_set_id,request.member_config_set_id,request.source_revision_config_set_id)
             or exists (select 1 from public.project_parameter_value_change_targets target
               left join parameter_catalog.project_value_source_pins target_pin on target_pin.id=target.source_pin_id
               left join parameter_catalog.project_parameter_source_occurrences target_occ on target_occ.id=target_pin.source_occurrence_id
               where target.request_id=request.id and target.organization_id=p_org and target.project_id=p_project
                 and (target_occ.config_set_id is null or target_occ.config_set_id=occ.config_set_id)))) then 'pending-project-review'
    end
    from parameter_catalog.current_project_parameter_bindings b
    join parameter_catalog.catalog_release_definition_heads head on head.definition_id=b.definition_id and head.release_id=p_release
    join parameter_catalog.definition_revisions previous on previous.id=b.effective_revision_id and previous.definition_id=b.definition_id
    join parameter_catalog.definition_revisions next_rev on next_rev.id=head.revision_id and next_rev.definition_id=b.definition_id
    join parameter_catalog.catalog_subjects subject on subject.id=b.subject_id and subject.kind in ('driver','node-type')
    left join parameter_catalog.catalog_release_subjects member on member.release_id=p_release and member.subject_id=b.subject_id
    left join parameter_catalog.organization_subject_registrations reg on reg.id=b.registration_id and reg.organization_id=b.organization_id
      and reg.subject_id=b.subject_id
    cross join lateral (select coalesce(reg.owner_subject_id,case when member.rules_snapshot is null then subject.owner_subject_id
      else member.rules_snapshot->>'ownerSubjectId' end) as id) owner
    left join parameter_catalog.project_parameter_values v on v.id=b.current_value_id and v.binding_id=b.id and v.definition_id=b.definition_id
      and v.definition_revision_id=b.effective_revision_id and v.value_state='present'
    left join parameter_catalog.project_value_source_pins pin on pin.project_value_id=v.id and pin.binding_id=b.id and pin.definition_id=b.definition_id
      and pin.organization_id=p_org and pin.project_id=p_project and pin.source_occurrence_id=b.source_occurrence_id
      and pin.config_revision_id=v.config_revision_id and pin.format='dts' and pin.value_state='present'
    left join parameter_catalog.project_parameter_source_occurrences occ on occ.id=b.source_occurrence_id
      and occ.organization_id=p_org and occ.project_id=p_project and occ.occurrence_kind='dts'
   where b.organization_id=p_org and b.project_id=p_project and (p_ids is null or b.id=any(p_ids))
     and next_rev.revision_number>previous.revision_number and next_rev.content->>'lifecycle' in ('active','deprecated')
     and case when p_manual then (previous.content-array['id','number','contentDigest','supportsDtsHotReload'])
                                <> (next_rev.content-array['id','number','contentDigest','supportsDtsHotReload'])
              else parameter_catalog.is_dts_reload_only_revision(previous.content,next_rev.content) end;
$$;

create function parameter_catalog.preview_reviewed_project_definition_revisions(
  p_org text,p_project text,p_actor text,p_release text,p_ids text[])
returns table(binding_id text,block_reason text) language plpgsql stable security definer set search_path=pg_catalog as $$
begin
  perform parameter_catalog.require_project_erasure_admin(p_org,p_actor);
  if p_ids is null or cardinality(p_ids)>256 then
    raise exception using errcode='22023',message='Select up to 256 project bindings';
  end if;
  return query select candidate.binding_id,
    case when exists (select 1 from public.organizations org where (org.id=p_org or org.id=(
           select u.organization_id from public.users u where u.id=p_actor)) and org.status<>'active') then 'organization-suspended'
         when p.status='archived' then 'active-project-required'
         when state.current_catalog_release_id is distinct from p_release then 'catalog-release-changed'
         when policy.frozen is distinct from false then 'publication-frozen'
         else candidate.block_reason end
    from public.projects p
    join parameter_catalog.catalog_state state on state.singleton
    left join catalog_publication.publication_freeze policy on policy.singleton
    cross join parameter_catalog.project_definition_adoption_options(p_org,p_project,p_release,p_ids,true) candidate
    where p.id=p_project and p.organization_id=p_org;
end $$;

-- Canonical JSONB plus sorted binding IDs makes retries independent of request order.
create function parameter_catalog.reviewed_definition_adoption_audit_id(
  p_org text,p_project text,p_actor text,p_release text,p_pins jsonb)
returns text language plpgsql immutable strict set search_path=pg_catalog as $$
declare ordered jsonb; distinct_ids integer;
  keys constant text[]:=array['bindingId','definitionId','effectiveRevisionId','targetRevisionId','currentValueId','sourcePinId'];
begin
  if jsonb_typeof(p_pins)<>'array' or jsonb_array_length(p_pins) not between 1 and 256 then
    raise exception using errcode='22023',message='Select between 1 and 256 reviewed bindings';
  end if;
  if exists (select 1 from jsonb_array_elements(p_pins) pin where jsonb_typeof(pin)<>'object'
      or not pin ?& keys or pin-keys<>'{}'::jsonb or exists (
        select 1 from unnest(keys) k where jsonb_typeof(pin->k) is distinct from 'string' or btrim(pin->>k)='')) then
    raise exception using errcode='22023',message='A reviewed binding pin is invalid';
  end if;
  select jsonb_agg(pin order by (pin->>'bindingId') collate "C"),count(distinct pin->>'bindingId')
    into ordered,distinct_ids from jsonb_array_elements(p_pins) pin;
  if distinct_ids<>jsonb_array_length(ordered) then
    raise exception using errcode='22023',message='Reviewed bindings must be unique';
  end if;
  return 'audit_dtsadopt_'||encode(sha256(convert_to(jsonb_build_array(p_org,p_project,p_actor,p_release,ordered)::text,'UTF8')),'hex');
end $$;

create function parameter_catalog.reviewed_definition_adoption_receipt(
  p_org text,p_project text,p_actor text,p_release text,p_pins jsonb)
returns integer language plpgsql stable strict security definer set search_path=pg_catalog as $$
declare audit_id text; recorded_count integer;
begin
  perform parameter_catalog.require_project_erasure_admin(p_org,p_actor);
  audit_id:=parameter_catalog.reviewed_definition_adoption_audit_id(p_org,p_project,p_actor,p_release,p_pins);
  select count(*) into recorded_count from jsonb_array_elements(p_pins) pin
    join parameter_catalog.binding_history_events event on event.binding_id=pin->>'bindingId'
      and event.success_audit_ref=audit_id and event.reason='reviewed-dts-definition-adoption'
      and event.old_current_value_id=pin->>'currentValueId' and event.catalog_release_id=p_release
      and event.old_effective_revision_id=pin->>'effectiveRevisionId' and event.new_effective_revision_id=pin->>'targetRevisionId'
    join public.audit_events audit on audit.id=event.success_audit_ref and audit.organization_id=p_org and audit.project_id=p_project
      and audit.actor_type='user' and audit.actor_user_id=p_actor and audit.app='parameter-bindings'
      and audit.action=event.reason and audit.target_type='project' and audit.target_id=p_project;
  if recorded_count=jsonb_array_length(p_pins) then return recorded_count; end if;
  return null;
end $$;

-- Private write primitive, never granted to either runtime role. Each entry point
-- fixes its mode; no user-supplied switch can manufacture a system adoption.
create function parameter_catalog.apply_project_definition_adoption(p_org text,p_project text,p_limit integer,
  p_actor text,p_release text,p_pins jsonb)
returns integer language plpgsql security invoker set search_path=pg_catalog as $$
declare manual boolean:=p_pins is not null; active_release text; available_sets text[]; selected_ids text[]; organizations_active boolean;
  candidate record; new_value text; audit_id text; action_name text; replayed integer; issues jsonb; adopted integer:=0;
begin
  if p_limit not between 1 and 256 then raise exception using errcode='22023',message='Invalid adoption batch size'; end if;
  if manual then
    replayed:=parameter_catalog.reviewed_definition_adoption_receipt(p_org,p_project,p_actor,p_release,p_pins);
    if replayed is not null then return replayed; end if;
    audit_id:=parameter_catalog.reviewed_definition_adoption_audit_id(p_org,p_project,p_actor,p_release,p_pins);
    action_name:='reviewed-dts-definition-adoption';
    select array_agg(pin->>'bindingId') into selected_ids from jsonb_array_elements(p_pins) pin;
  else
    audit_id:='audit_'||gen_random_uuid()::text;
    action_name:='automatic-dts-definition-adoption';
  end if;

  if not pg_try_advisory_xact_lock_shared(688004000041::bigint) then
    if manual then raise exception using errcode='40001',message='catalog-publication-busy'; end if;
    return 0;
  end if;
  -- Lifecycle transitions hold these organization rows exclusively. Mirror the
  -- API's home and operating-organization write scope before granting a new adoption.
  select bool_and(locked.status='active') into organizations_active from (
    select org.status from public.organizations org where org.id=p_org or (manual and org.id=(
      select u.organization_id from public.users u where u.id=p_actor)) order by org.id for share
  ) locked;
  if organizations_active is distinct from true then
    if manual then raise exception using errcode='40001',message='organization-suspended'; end if;
    return 0;
  end if;
  if not exists (select 1 from catalog_publication.publication_freeze where singleton and not frozen for share) then
    if manual then raise exception using errcode='40001',message='publication-frozen'; end if;
    return 0;
  end if;
  if not exists (select 1 from public.projects where id=p_project and organization_id=p_org and status<>'archived') then
    if manual then raise exception using errcode='40001',message='active-project-required'; end if;
    return 0;
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('parameter-module-recognition:'||p_org,0))
     or not pg_try_advisory_xact_lock(hashtextextended('subject-registration:'||p_org,0)) then
    if manual then raise exception using errcode='40001',message='organization-governance-busy'; end if;
    return 0;
  end if;
  if manual then
    -- An identical first request may have committed while this transaction was starting.
    replayed:=parameter_catalog.reviewed_definition_adoption_receipt(p_org,p_project,p_actor,p_release,p_pins);
    if replayed is not null then return replayed; end if;
  end if;
  select current_catalog_release_id into active_release from parameter_catalog.catalog_state where singleton;
  if active_release is null or (manual and active_release<>p_release) then
    if manual then raise exception using errcode='40001',message='catalog-release-changed'; end if;
    return 0;
  end if;

  -- Fence source cohorts first, in writer order. Keep the automatic idle scan cheap.
  select array_agg(fenced.id) into available_sets from (
    select s.id from public.dts_config_set s
    where s.organization_id=p_org and s.project_id=p_project and exists (
      select 1 from parameter_catalog.project_parameter_bindings b
      join parameter_catalog.project_parameter_source_occurrences occ on occ.id=b.source_occurrence_id
        and occ.config_set_id=s.id and occ.occurrence_kind='dts'
      join parameter_catalog.catalog_release_definition_heads h on h.release_id=active_release and h.definition_id=b.definition_id
      join parameter_catalog.definition_revisions prior on prior.id=b.effective_revision_id
      join parameter_catalog.definition_revisions successor on successor.id=h.revision_id
      where b.organization_id=p_org and b.project_id=p_project and h.revision_id<>b.effective_revision_id
        and successor.revision_number>prior.revision_number and case when manual then b.id=any(selected_ids)
          else parameter_catalog.is_dts_reload_only_revision(prior.content,successor.content) end)
    order by s.id for update of s skip locked
  ) fenced;
  if not manual and available_sets is null then return 0; end if;

  if manual then
    with checked as materialized (
      select * from parameter_catalog.project_definition_adoption_options(p_org,p_project,active_release,selected_ids,true)
    ), differences as (
      select expected->>'bindingId' as binding_id, case
        when actual.binding_id is null then 'binding-changed-or-ineligible'
        when actual.block_reason is not null then actual.block_reason
        when row(actual.definition_id,actual.effective_revision_id,actual.target_revision_id,actual.current_value_id,actual.source_pin_id)
          is distinct from row(expected->>'definitionId',expected->>'effectiveRevisionId',expected->>'targetRevisionId',
                               expected->>'currentValueId',expected->>'sourcePinId') then 'preview-pins-changed'
        when not coalesce(actual.config_set_id=any(available_sets),false) then 'source-cohort-busy'
        end as reason
      from jsonb_array_elements(p_pins) expected left join checked actual on actual.binding_id=expected->>'bindingId'
    ) select jsonb_agg(jsonb_build_object('bindingId',binding_id,'reason',reason) order by binding_id)
        filter(where reason is not null) into issues from differences;
    if issues is not null then raise exception using errcode='40001',message='definition-adoption-preview-changed',detail=issues::text; end if;
  end if;

  for candidate in
    select b.id, b.definition_id, b.effective_revision_id, b.current_value_id, opt.target_revision_id,
           v.source_ref, v.config_revision_id, v.value_digest, v.value_kind, v.value,
           pin.source_occurrence_id, pin.file_id, pin.file_version_id, pin.property_occurrence_id, pin.locator, pin.locator_digest
      from parameter_catalog.project_definition_adoption_options(p_org,p_project,active_release,selected_ids,manual) opt
      join parameter_catalog.project_parameter_bindings b on b.id=opt.binding_id and b.definition_id=opt.definition_id
        and b.organization_id=p_org and b.project_id=p_project and b.current_value_id=opt.current_value_id
        and b.effective_revision_id=opt.effective_revision_id
      join parameter_catalog.project_parameter_values v on v.id=opt.current_value_id
      join parameter_catalog.project_value_source_pins pin on pin.id=opt.source_pin_id
     where opt.block_reason is null and opt.config_set_id=any(available_sets)
       and (not manual or p_pins @> jsonb_build_array(jsonb_build_object('bindingId',b.id,'definitionId',b.definition_id,
         'effectiveRevisionId',b.effective_revision_id,'targetRevisionId',opt.target_revision_id,'currentValueId',v.id,'sourcePinId',pin.id)))
     order by b.id limit p_limit for update of b skip locked
  loop
    new_value := 'pval_' || gen_random_uuid()::text;
    insert into parameter_catalog.project_parameter_values (
      id,binding_id,definition_id,definition_revision_id,source_ref,config_revision_id,value_digest,value_kind,value
    ) values (new_value,candidate.id,candidate.definition_id,candidate.target_revision_id,candidate.source_ref,
      candidate.config_revision_id,candidate.value_digest,candidate.value_kind,candidate.value);
    insert into parameter_catalog.project_value_source_pins (
      id,project_value_id,binding_id,definition_id,organization_id,project_id,source_occurrence_id,config_revision_id,
      file_id,file_version_id,format,property_occurrence_id,locator,locator_digest
    ) values (gen_random_uuid()::text,new_value,candidate.id,candidate.definition_id,p_org,p_project,
      candidate.source_occurrence_id,candidate.config_revision_id,candidate.file_id,candidate.file_version_id,
      'dts',candidate.property_occurrence_id,candidate.locator,candidate.locator_digest);
    update parameter_catalog.project_parameter_bindings set effective_revision_id=candidate.target_revision_id,
      catalog_release_id=active_release,current_value_id=new_value,updated_at=now() where id=candidate.id;
    insert into parameter_catalog.binding_history_events (
      id,binding_id,old_effective_revision_id,new_effective_revision_id,old_current_value_id,new_current_value_id,
      reason,success_audit_ref,catalog_release_id
    ) values ('bhist_' || gen_random_uuid()::text,candidate.id,candidate.effective_revision_id,candidate.target_revision_id,
      candidate.current_value_id,new_value,action_name,audit_id,active_release);
    adopted:=adopted+1;
  end loop;
  if manual and adopted<>cardinality(selected_ids) then
    raise exception using errcode='40001',message='definition-adoption-bindings-busy';
  end if;
  if adopted>0 then
    insert into public.audit_events (id,organization_id,project_id,actor_type,actor_user_id,app,kind,action,severity,target_type,target_id,metadata,trace_id)
      values (audit_id,p_org,p_project,case when manual then 'user' else 'system' end,p_actor,'parameter-bindings','definition-adoption',action_name,
        'info','project',p_project,jsonb_build_object('catalogReleaseId',active_release,'bindingCount',adopted),audit_id);
    set constraints parameter_catalog.project_value_current_binding_ck,parameter_catalog.project_parameter_binding_effective_revision_head_fk,
      parameter_catalog.binding_history_event_owner_fk immediate;
    set constraints parameter_catalog.project_value_current_binding_ck,parameter_catalog.project_parameter_binding_effective_revision_head_fk,
      parameter_catalog.binding_history_event_owner_fk deferred;
  end if;
  return adopted;
end $$;

create or replace function parameter_catalog.adopt_project_dts_definition_revisions(p_org text,p_project text,p_limit integer)
returns integer language sql volatile strict security definer set search_path=pg_catalog as $$
  select parameter_catalog.apply_project_definition_adoption(p_org,p_project,p_limit,null,null,null);
$$;
create function parameter_catalog.adopt_reviewed_project_definition_revisions(
  p_org text,p_project text,p_actor text,p_release text,p_pins jsonb)
returns integer language sql volatile strict security definer set search_path=pg_catalog as $$
  select parameter_catalog.apply_project_definition_adoption(p_org,p_project,256,p_actor,p_release,p_pins);
$$;

do $$ declare routine regprocedure; begin
  foreach routine in array array[
    'parameter_catalog.project_definition_adoption_options(text,text,text,text[],boolean)'::regprocedure,
    'parameter_catalog.preview_reviewed_project_definition_revisions(text,text,text,text,text[])'::regprocedure,
    'parameter_catalog.reviewed_definition_adoption_audit_id(text,text,text,text,jsonb)'::regprocedure,
    'parameter_catalog.reviewed_definition_adoption_receipt(text,text,text,text,jsonb)'::regprocedure,
    'parameter_catalog.apply_project_definition_adoption(text,text,integer,text,text,jsonb)'::regprocedure,
    'parameter_catalog.adopt_reviewed_project_definition_revisions(text,text,text,text,jsonb)'::regprocedure
  ] loop
    execute format('alter function %s owner to catalog_migration_owner',routine);
    execute format('revoke all on function %s from public',routine);
  end loop;
end $$;
grant execute on function parameter_catalog.preview_reviewed_project_definition_revisions(text,text,text,text,text[]),
  parameter_catalog.reviewed_definition_adoption_receipt(text,text,text,text,jsonb),
  parameter_catalog.adopt_reviewed_project_definition_revisions(text,text,text,text,jsonb) to parameter_governance_writer_role;

-- Both modes preserve historical source membership. Retain the original
-- automatic-only reader's contract and mirror its narrow grants to this reader.
create function parameter_catalog.is_definition_adoption_value(p_binding text,p_value text)
returns boolean language sql stable strict security definer set search_path=pg_catalog as $$
  select exists (
    select 1 from parameter_catalog.binding_history_events event
    join parameter_catalog.project_parameter_bindings binding on binding.id=event.binding_id
    join public.audit_events audit on audit.id=event.success_audit_ref
      and audit.organization_id=binding.organization_id and audit.project_id=binding.project_id
      and audit.target_type='project' and audit.target_id=binding.project_id and audit.app='parameter-bindings'
      and audit.action=event.reason and ((audit.actor_type='system' and event.reason='automatic-dts-definition-adoption')
        or (audit.actor_type='user' and event.reason='reviewed-dts-definition-adoption'))
    where event.binding_id=p_binding and event.new_current_value_id=p_value
      and event.reason in ('automatic-dts-definition-adoption','reviewed-dts-definition-adoption')
      and event.old_effective_revision_id<>event.new_effective_revision_id and event.old_current_value_id<>event.new_current_value_id
  );
$$;
alter function parameter_catalog.is_definition_adoption_value(text,text) owner to catalog_migration_owner;
revoke all on function parameter_catalog.is_definition_adoption_value(text,text) from public;
create index binding_history_definition_adoption_value_idx on parameter_catalog.binding_history_events(binding_id,new_current_value_id)
  where reason in ('automatic-dts-definition-adoption','reviewed-dts-definition-adoption');
drop index parameter_catalog.binding_history_dts_adoption_value_idx;

do $$ declare installed text; revised text; reader name; begin
  for reader in select role.rolname from pg_proc routine
    cross join lateral aclexplode(routine.proacl) acl join pg_roles role on role.oid=acl.grantee
    where routine.oid='parameter_catalog.is_automatic_definition_adoption_value(text,text)'::regprocedure
      and acl.grantee<>routine.proowner and acl.privilege_type='EXECUTE'
  loop
    execute format('grant execute on function parameter_catalog.is_definition_adoption_value(text,text) to %I',reader);
  end loop;
  select pg_get_functiondef('parameter_catalog.assert_configuration_restore_receipt()'::regprocedure) into strict installed;
  revised:=replace(installed,'parameter_catalog.is_automatic_definition_adoption_value(','parameter_catalog.is_definition_adoption_value(');
  if revised=installed then raise exception 'Configuration restore adoption check is missing'; end if;
  execute revised;
end $$;
