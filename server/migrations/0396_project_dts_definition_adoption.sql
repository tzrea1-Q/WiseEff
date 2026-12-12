-- The stored revision document includes its immutable identity envelope. Everything
-- besides that envelope and the declared driver capability must compare exactly.
create function parameter_catalog.is_dts_reload_only_revision(previous jsonb, successor jsonb)
returns boolean language sql immutable strict parallel safe set search_path = pg_catalog as $$
  select (previous @> '{"supportsDtsHotReload":true}'::jsonb)
           <> (successor @> '{"supportsDtsHotReload":true}'::jsonb)
     and (previous - array['id','number','contentDigest','supportsDtsHotReload'])
       = (successor - array['id','number','contentDigest','supportsDtsHotReload']);
$$;
alter function parameter_catalog.is_dts_reload_only_revision(jsonb,jsonb) owner to catalog_migration_owner;
revoke all on function parameter_catalog.is_dts_reload_only_revision(jsonb,jsonb) from public;

create function parameter_catalog.adopt_project_dts_definition_revisions(p_org text, p_project text, p_limit integer)
returns integer language plpgsql volatile strict security definer set search_path = pg_catalog as $$
declare
  active_release text;
  available_sets text[];
  candidate record;
  new_value text;
  audit_id text := 'audit_' || gen_random_uuid()::text;
  adopted integer := 0;
begin
  if p_limit not between 1 and 256 then
    raise exception using errcode='22023', message='DTS definition adoption batch size must be between 1 and 256';
  end if;

  -- Use the same pointer -> recognition -> registration fences as a canonical
  -- binding write. A busy foreground operation takes precedence over this sweep.
  if not pg_try_advisory_xact_lock_shared(688004000041::bigint) then return 0; end if;
  if not exists (select 1 from catalog_publication.publication_freeze where singleton and not frozen for share)
      or not exists (select 1 from public.projects where id=p_project and organization_id=p_org and status<>'archived') then
    return 0;
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('parameter-module-recognition:' || p_org,0)) then return 0; end if;
  if not pg_try_advisory_xact_lock(hashtextextended('subject-registration:' || p_org,0)) then return 0; end if;
  select current_catalog_release_id into active_release from parameter_catalog.catalog_state where singleton;
  if active_release is null then return 0; end if;

  -- Source edits and deployments lock the config set before locking its cohort.
  -- Take that fence in a separate statement, so a just-committed request/draft
  -- is visible when checking the eligible rows below. Idle projects lock no sets.
  select array_agg(fenced.id) into available_sets from (
    select s.id from public.dts_config_set s
    where s.organization_id=p_org and s.project_id=p_project and exists (
      select 1 from parameter_catalog.project_parameter_bindings b
      join parameter_catalog.project_parameter_source_occurrences occ on occ.id=b.source_occurrence_id
        and occ.config_set_id=s.id and occ.occurrence_kind='dts'
      join parameter_catalog.catalog_release_definition_heads h on h.release_id=active_release and h.definition_id=b.definition_id
      join parameter_catalog.definition_revisions prior on prior.id=b.effective_revision_id
      join parameter_catalog.definition_revisions next_rev on next_rev.id=h.revision_id
      where b.organization_id=p_org and b.project_id=p_project and h.revision_id<>b.effective_revision_id
        and next_rev.revision_number>prior.revision_number
        and parameter_catalog.is_dts_reload_only_revision(prior.content,next_rev.content))
    order by s.id for update of s skip locked
  ) fenced;
  if available_sets is null then return 0; end if;

  for candidate in
    select b.id, b.definition_id, b.effective_revision_id, b.current_value_id, head.revision_id,
           v.source_ref, v.config_revision_id, v.value_digest, v.value_kind, v.value,
           pin.source_occurrence_id, pin.file_id, pin.file_version_id, pin.property_occurrence_id,
           pin.locator, pin.locator_digest
      from parameter_catalog.project_parameter_bindings b
      join parameter_catalog.catalog_release_definition_heads head
        on head.release_id=active_release and head.definition_id=b.definition_id and head.revision_id<>b.effective_revision_id
      join parameter_catalog.definition_revisions previous on previous.id=b.effective_revision_id and previous.definition_id=b.definition_id
      join parameter_catalog.definition_revisions successor on successor.id=head.revision_id and successor.definition_id=b.definition_id
      join parameter_catalog.catalog_subjects subject on subject.id=b.subject_id and subject.kind in ('driver','node-type')
      join parameter_catalog.catalog_release_subjects member on member.release_id=active_release and member.subject_id=b.subject_id and member.lifecycle='active'
      join parameter_catalog.organization_subject_registrations reg on reg.id=b.registration_id and reg.organization_id=b.organization_id
        and reg.subject_id=b.subject_id and reg.status='active'
      cross join lateral (select coalesce(reg.owner_subject_id, case when member.rules_snapshot is null then subject.owner_subject_id
        else member.rules_snapshot->>'ownerSubjectId' end) as id) owner
      join parameter_catalog.project_parameter_values v on v.id=b.current_value_id and v.binding_id=b.id and v.definition_id=b.definition_id
        and v.definition_revision_id=b.effective_revision_id and v.value_state='present'
      join parameter_catalog.project_value_source_pins pin on pin.project_value_id=v.id and pin.binding_id=b.id and pin.definition_id=b.definition_id
        and pin.organization_id=b.organization_id and pin.project_id=b.project_id and pin.source_occurrence_id=b.source_occurrence_id
        and pin.config_revision_id=v.config_revision_id and pin.format='dts' and pin.value_state='present'
      join parameter_catalog.project_parameter_source_occurrences occurrence on occurrence.id=b.source_occurrence_id
        and occurrence.organization_id=p_org and occurrence.project_id=p_project and occurrence.occurrence_kind='dts'
        and occurrence.config_set_id=any(available_sets)
     where b.organization_id=p_org and b.project_id=p_project
       and successor.revision_number>previous.revision_number and successor.content->>'lifecycle' in ('active','deprecated')
       and parameter_catalog.is_dts_reload_only_revision(previous.content,successor.content)
       and (owner.id is null or exists (
         select 1 from parameter_catalog.organization_subject_registrations parent
         join parameter_catalog.catalog_release_subjects parent_member on parent_member.release_id=active_release
           and parent_member.subject_id=parent.subject_id and parent_member.lifecycle='active'
         where parent.organization_id=p_org and parent.subject_id=owner.id and parent.status='active'))
       and exists (select 1 from parameter_catalog.current_project_parameter_bindings current_binding where current_binding.id=b.id)
       and not exists (select 1 from parameter_catalog.current_source_binding_suspensions(p_org) suspended
         where suspended.project_id=b.project_id and suspended.binding_id=b.id)
       and not exists (
         select 1 from public.project_parameter_value_drafts draft
         join parameter_catalog.project_parameter_bindings draft_binding on draft_binding.id=draft.binding_id
           and draft_binding.organization_id=p_org and draft_binding.project_id=p_project
           and draft_binding.current_value_id=draft.base_current_value_id
         where draft.organization_id=p_org and draft.project_id=p_project and (draft.binding_id=b.id or (
           draft.candidate_binding_manifest @> jsonb_build_array(jsonb_build_object('bindingId',b.id,'oldValueId',b.current_value_id))
           and exists (select 1 from public.project_parameter_file_candidates file_candidate
             where file_candidate.id=draft.candidate_id and file_candidate.organization_id=p_org
               and file_candidate.project_id=p_project and file_candidate.status='ready'))))
       -- Submitted work freezes a cohort, which can include parameters other than its targets.
       and not exists (select 1 from public.project_parameter_value_change_requests request where request.organization_id=p_org
         and request.project_id=p_project and request.status='pending' and (
           occurrence.config_set_id in (request.batch_config_set_id,request.member_config_set_id,request.source_revision_config_set_id)
           or exists (select 1 from public.project_parameter_value_change_targets target
             left join parameter_catalog.project_value_source_pins target_pin on target_pin.id=target.source_pin_id
             left join parameter_catalog.project_parameter_source_occurrences target_occ on target_occ.id=target_pin.source_occurrence_id
             where target.request_id=request.id and target.organization_id=p_org and target.project_id=p_project
               and (target_occ.config_set_id is null or target_occ.config_set_id=occurrence.config_set_id)) ))
     order by b.id limit p_limit for update of b skip locked
  loop
    -- Runtime consumers require the current value, exact DTS pin and binding to
    -- agree on the effective revision. Preserve the previous value/pin verbatim.
    new_value := 'pval_' || gen_random_uuid()::text;
    insert into parameter_catalog.project_parameter_values (
      id,binding_id,definition_id,definition_revision_id,source_ref,config_revision_id,value_digest,value_kind,value
    ) values (new_value,candidate.id,candidate.definition_id,candidate.revision_id,candidate.source_ref,
      candidate.config_revision_id,candidate.value_digest,candidate.value_kind,candidate.value);
    insert into parameter_catalog.project_value_source_pins (
      id,project_value_id,binding_id,definition_id,organization_id,project_id,source_occurrence_id,config_revision_id,
      file_id,file_version_id,format,property_occurrence_id,locator,locator_digest
    ) values (gen_random_uuid()::text,new_value,candidate.id,candidate.definition_id,p_org,p_project,
      candidate.source_occurrence_id,candidate.config_revision_id,candidate.file_id,candidate.file_version_id,
      'dts',candidate.property_occurrence_id,candidate.locator,candidate.locator_digest);
    update parameter_catalog.project_parameter_bindings set effective_revision_id=candidate.revision_id,
      catalog_release_id=active_release,current_value_id=new_value,updated_at=now() where id=candidate.id;
    insert into parameter_catalog.binding_history_events (
      id,binding_id,old_effective_revision_id,new_effective_revision_id,old_current_value_id,new_current_value_id,
      reason,success_audit_ref,catalog_release_id
    ) values ('bhist_' || gen_random_uuid()::text,candidate.id,candidate.effective_revision_id,candidate.revision_id,
      candidate.current_value_id,new_value,'automatic-dts-definition-adoption',audit_id,active_release);
    adopted := adopted+1;
  end loop;

  if adopted>0 then
    insert into public.audit_events (id,organization_id,project_id,actor_type,app,kind,action,severity,target_type,target_id,metadata,trace_id)
      values (audit_id,p_org,p_project,'system','parameter-bindings','definition-adoption','automatic-dts-definition-adoption',
        'info','project',p_project,jsonb_build_object('catalogReleaseId',active_release,'bindingCount',adopted),audit_id);
    -- These deferred invoker triggers need the binding owner's reads. Check this
    -- project's writes before returning to the manager's restricted SET ROLE.
    set constraints parameter_catalog.project_value_current_binding_ck,
      parameter_catalog.project_parameter_binding_effective_revision_head_fk,
      parameter_catalog.binding_history_event_owner_fk immediate;
    set constraints parameter_catalog.project_value_current_binding_ck,
      parameter_catalog.project_parameter_binding_effective_revision_head_fk,
      parameter_catalog.binding_history_event_owner_fk deferred;
  end if;
  return adopted;
end;
$$;
alter function parameter_catalog.adopt_project_dts_definition_revisions(text,text,integer) owner to catalog_migration_owner;
revoke all on function parameter_catalog.adopt_project_dts_definition_revisions(text,text,integer) from public;
grant execute on function parameter_catalog.adopt_project_dts_definition_revisions(text,text,integer) to catalog_synchronizer_role;

-- Runtime API operators may compare documents they can already read. They cannot adopt revisions.
do $$ declare reader name; begin
  for reader in select r.rolname from pg_roles r where r.rolcanlogin and not r.rolsuper and not r.rolinherit
    and (shobj_description(r.oid,'pg_authid')='wiseeff-publication-runtime:official'
      or shobj_description(r.oid,'pg_authid') ~ '^wiseeff-publication-runtime:lab:[a-z0-9]{6,24}$')
    and has_table_privilege(r.oid,'parameter_catalog.project_value_source_pins','INSERT')
  loop
    execute format('grant execute on function parameter_catalog.is_dts_reload_only_revision(jsonb,jsonb) to %I',reader);
  end loop;
end $$;
