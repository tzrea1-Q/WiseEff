-- A platform root belongs to one project configuration. Its bytes come only
-- from the immutable organization version selected by an approved composition.
create function public.materialize_dts_platform_config(request_id text, object_key text)
returns void language plpgsql security definer set search_path=pg_catalog,public,parameter_catalog as $$
declare
  request public.project_parameter_value_change_requests;
  platform public.dts_platform_versions;
  selection jsonb; member jsonb; config_id text; version_id text; digest text;
begin
  select * into strict request from public.project_parameter_value_change_requests where id=request_id for update;
  selection := request.source_revision_context->'platformBaseline';
  if (request.request_kind='member_addition' and request.status='pending'
    and request.source_revision_application_mode='administrator_direct'
    and selection->>'overlayFileId'=request.source_revision_context->>'fileId'
    and request.source_revision_context->>'configSetId'=request.source_revision_config_set_id
    and request.organization_id=request.source_revision_context->>'organizationId'
    and request.project_id=request.source_revision_context->>'projectId'
    and length(object_key)>0 and exists(select 1 from public.users actor join public.user_role_bindings binding
      on binding.user_id=actor.id and binding.organization_id=actor.organization_id
      where actor.id=request.submitter_user_id and actor.is_active and (binding.project_id is null or binding.project_id=request.project_id)
      and (binding.role_id='platform-admin' or binding.role_id='admin' and binding.organization_id=request.organization_id))) is not true then
    raise exception using errcode='23514',message='An administrator platform composition is required';
  end if;
  select * into strict platform from public.dts_platform_versions where id=selection->>'versionId' and organization_id=request.organization_id;
  config_id := 'platform_config_' || encode(sha256(convert_to(request.source_revision_config_set_id,'UTF8')),'hex');
  version_id := selection->>'configFileVersionId';
  digest := 'sha256:' || encode(sha256(convert_to(platform.config_source,'UTF8')),'hex');
  select value into strict member from jsonb_array_elements(request.source_revision_context->'members') where value->>'fileId'=config_id;
  if (selection->>'configFileId'=config_id and version_id ~ '^platform_version_[a-f0-9]{64}$'
    and member->>'fileVersionId'=version_id and member->>'format'='dts' and member->>'role'='base'
    and member->>'sourceName'='config.dts' and member->>'checksum'=digest and (member->>'sizeBytes')::bigint=octet_length(platform.config_source)
    and request.source_revision_context->>'entryFile'='config.dts' and exists(select 1 from jsonb_array_elements(request.source_revision_context->'members') overlay
      where overlay->>'fileId'=selection->>'overlayFileId' and overlay->>'fileVersionId'=selection->>'overlayFileVersionId'
        and overlay->>'role'='overlay' and request.source_revision_context->'overlayOrder'=jsonb_build_array(overlay->>'sourceName'))) is not true then
    raise exception using errcode='23514',message='Platform source or product overlay does not match the frozen composition';
  end if;
  perform set_config('wiseeff.platform_config_writer', config_id, true);
  insert into public.project_parameter_files(id,organization_id,project_id,file_name,format,config_set_id,config_set_role,config_set_sort_order)
    values(config_id,request.organization_id,request.project_id,'initialization-'||request.source_revision_config_set_id||'-config.dts','dts',
      request.source_revision_config_set_id,'base',0) on conflict(id) do nothing;
  if not exists(select 1 from public.project_parameter_files where id=config_id and organization_id=request.organization_id
    and project_id=request.project_id and config_set_id=request.source_revision_config_set_id and format='dts' and config_set_role='base'
    and file_name='initialization-'||request.source_revision_config_set_id||'-config.dts') then
    raise exception using errcode='23514',message='Platform file ownership changed';
  end if;
  insert into public.project_parameter_file_versions(id,file_id,version_number,storage_key,checksum,size_bytes,origin,created_by_user_id,initiator_type)
    values(version_id,config_id,(select coalesce(max(version_number),0)+1 from public.project_parameter_file_versions where file_id=config_id),
      object_key,digest,octet_length(platform.config_source),'upload',request.submitter_user_id,'user');
  update public.project_parameter_files set current_version_id=version_id,updated_at=now() where id=config_id;
  perform set_config('wiseeff.platform_config_writer', '', true);
end $$;

alter function public.materialize_dts_platform_config(text,text) owner to catalog_migration_owner;
revoke all on function public.materialize_dts_platform_config(text,text) from public;
grant insert on public.project_parameter_files to catalog_migration_owner;
do $$ declare actor text; begin
  for actor in select distinct role.rolname from pg_proc routine cross join lateral aclexplode(routine.proacl) permission
    join pg_roles role on role.oid=permission.grantee
    where routine.oid='public.apply_shared_dtsi_switch(text,jsonb)'::regprocedure and permission.privilege_type='EXECUTE' loop
    execute format('grant execute on function public.materialize_dts_platform_config(text,text) to %I',actor);
  end loop;
end $$;

-- Keep the writer capability local to the definer invocation. FK anonymization
-- and the existing exact-row erasure functions retain their original scope.
create function public.guard_materialized_platform_source() returns trigger
language plpgsql set search_path=pg_catalog,public,parameter_catalog as $$
declare old_row jsonb; new_row jsonb; old_file text; new_file text; file_id text;
begin
  if tg_table_name='project_parameter_files' then
    if tg_op<>'INSERT' then old_file:=old.id; end if;
    if tg_op<>'DELETE' then new_file:=new.id; end if;
  else
    if tg_op<>'INSERT' then old_file:=old.file_id; end if;
    if tg_op<>'DELETE' then new_file:=new.file_id; end if;
  end if;
  if old_file ~ '^platform_config_[0-9a-f]{64}$' then file_id:=old_file;
  elsif new_file ~ '^platform_config_[0-9a-f]{64}$' then file_id:=new_file;
  elsif tg_op='DELETE' then return old;
  else return new; end if;
  old_row:=to_jsonb(old);
  new_row:=to_jsonb(new);
  if current_user='catalog_migration_owner' and current_setting('wiseeff.platform_config_writer',true)=file_id
    and tg_op in ('INSERT','UPDATE') then return new; end if;
  if tg_op in ('DELETE','UPDATE') and current_user='catalog_migration_owner'
    and parameter_catalog.definition_purge_allows_change(tg_table_schema,tg_table_name,old_row,tg_op) then
    if tg_op='DELETE' then return old; end if; return new;
  end if;
  if tg_op='DELETE' and current_user='catalog_migration_owner'
    and parameter_catalog.plane_disposal_allows_delete(tg_table_schema,tg_table_name,old_row->>'id') then return old; end if;
  if tg_op='UPDATE' and tg_table_name='project_parameter_file_versions' and pg_trigger_depth()>1
    and old_row->>'created_by_user_id' is not null and new_row->>'created_by_user_id' is null
    and not exists(select 1 from public.users where id=old_row->>'created_by_user_id')
    and new_row=old_row||jsonb_build_object('created_by_user_id',null,'initiator_type','legacy','initiator_principal_deleted',false,
      'initiator_system_kind',null,'initiator_system_name',null,'initiator_session_id',null,'initiator_tool_call_id',null,'initiator_approval_id',null)
    then return new; end if;
  raise exception using errcode='55000',message='Platform config.dts is read-only';
end $$;
create trigger project_platform_source_readonly before insert or update or delete on public.project_parameter_files
  for each row execute function public.guard_materialized_platform_source();
create trigger project_platform_version_readonly before insert or update or delete on public.project_parameter_file_versions
  for each row execute function public.guard_materialized_platform_source();

-- The selected overlay keeps its exact private file version. The config.dts
-- copy and each shared dependency have separate immutable version receipts.
do $$ declare installed text; changed text; begin
  select pg_get_expr(conbin,conrelid) into strict installed from pg_constraint
    where conrelid='public.project_parameter_value_change_requests'::regclass and conname='project_parameter_value_change_requests_outcome_ck';
  alter table public.project_parameter_value_change_requests drop constraint project_parameter_value_change_requests_outcome_ck;
  execute format($new$alter table public.project_parameter_value_change_requests add constraint project_parameter_value_change_requests_outcome_ck check (
    (%s) or (request_kind='member_addition' and source_revision_application_mode='administrator_direct'
      and source_revision_context ? 'platformBaseline' and source_revision_context ? 'sharedComposition'
      and status='approved' and apply_outcome='committed' and applied_at is not null and applied_audit_ref is not null
      and applied_value_id is null and applied_history_event_id is null
      and applied_source_result->>'rootFileVersionId'=source_revision_context->'platformBaseline'->>'configFileVersionId'
      and applied_source_result->>'fileVersionId'=source_revision_context->'platformBaseline'->>'overlayFileVersionId'
      and applied_source_result->>'fileId'=source_revision_context->'platformBaseline'->>'overlayFileId'
      and jsonb_array_length(applied_file_version_ids)=jsonb_array_length(applied_source_result->'derivedSources')+2
      and applied_file_version_ids @> jsonb_build_array(applied_source_result->>'rootFileVersionId',applied_source_result->>'fileVersionId')) is true)$new$, installed);
  select pg_get_functiondef('parameter_catalog.assert_member_addition_receipt()'::regprocedure) into strict installed;
  changed:=replace(installed,'jsonb_array_length(result->''derivedSources'')+1',
    'jsonb_array_length(result->''derivedSources'')+case when r.source_revision_context ? ''platformBaseline'' then 2 else 1 end');
  if changed=installed then raise exception 'Missing complete composition receipt version count'; end if;
  changed:=replace(changed,'result := r.applied_source_result;', $guard$result := r.applied_source_result;
  if r.source_revision_context ? 'platformBaseline' and not exists (
    select 1 from public.dts_config_revisions revision
    join public.dts_platform_versions platform on platform.id=revision.platform_version_id and platform.organization_id=revision.organization_id
    join public.dts_config_revision_members root on root.config_revision_id=revision.id and root.role='base' and root.source_name='config.dts'
      and root.file_id=r.source_revision_context->'platformBaseline'->>'configFileId' and root.file_version_id=result->>'rootFileVersionId'
    join public.project_parameter_file_versions version on version.id=root.file_version_id and version.file_id=root.file_id
      and regexp_replace(version.checksum,'^sha256:','')=encode(sha256(convert_to(platform.config_source,'UTF8')),'hex')
      and version.size_bytes=octet_length(platform.config_source)
    join public.dts_config_revision_members overlay on overlay.config_revision_id=revision.id and overlay.file_id=result->>'fileId'
      and overlay.file_version_id=result->>'fileVersionId' and overlay.role='overlay' and overlay.shared_reference is null
    left join lateral (select prior.id,prior.platform_version_id from public.dts_config_revisions prior
      where prior.organization_id=revision.organization_id and prior.project_id=revision.project_id
        and prior.config_set_id=revision.config_set_id and prior.status='resolved' and prior.revision_number<revision.revision_number
      order by prior.revision_number desc limit 1) predecessor on true
    where revision.id=result->>'configRevisionId' and revision.organization_id=r.organization_id and revision.project_id=r.project_id
      and revision.config_set_id=r.source_revision_config_set_id and revision.entry_file='config.dts'
      and revision.overlay_order=jsonb_build_array(overlay.source_name) and revision.declared_build_inputs=platform.build_inputs
      and platform.id=r.source_revision_context->'platformBaseline'->>'versionId'
      and predecessor.id is not distinct from r.source_revision_context->>'baseConfigRevisionId'
      and predecessor.platform_version_id is not distinct from r.source_revision_context->'platformBaseline'->>'previousVersionId'
      and not exists(select 1 from jsonb_array_elements(platform.pins) pin where not exists(
        select 1 from jsonb_array_elements(r.source_revision_context->'sharedComposition') resource
        where resource->>'direct'='true' and resource @> pin))
      and not exists(select 1 from jsonb_array_elements(r.source_revision_context->'sharedComposition') resource
        where resource->>'direct'='true' and not exists(select 1 from jsonb_array_elements(platform.pins) pin where resource @> pin))
  ) then raise exception using errcode='23514',message='Platform version has no exact project root, overlay and published package receipt'; end if;$guard$);
  execute changed;

  -- A version switch may drop an entire package. Only exact former shared
  -- members listed by the existing switch proof may detach or record absence.
  select pg_get_functiondef('parameter_catalog.assert_removed_member_has_tombstone()'::regprocedure) into strict installed;
  changed:=replace(installed,'request.source_revision_context ? ''sharedRemoval''','(request.source_revision_context ? ''sharedRemoval'' or request.source_revision_context ? ''platformBaseline'')');
  if changed=installed then raise exception 'Missing frozen shared removal receipt'; end if;
  execute changed;
  select pg_get_functiondef('parameter_catalog.valid_source_revision_absence_pin(text)'::regprocedure) into strict installed;
  changed:=replace(installed,'request.source_revision_context ? ''sharedRemoval''','(request.source_revision_context ? ''sharedRemoval'' or request.source_revision_context ? ''platformBaseline'')');
  if changed=installed then raise exception 'Missing shared source absence predicate'; end if;
  execute changed;
end $$;

-- Selecting another private product overlay may change two private file roles.
-- Both versions must appear unchanged in the predecessor and the reviewed plan.
do $$ declare installed text; changed text; marker text:='      if old.config_set_id is not null and new.config_set_id is null'; begin
  select pg_get_functiondef('parameter_catalog.protect_pinned_source_file()'::regprocedure) into strict installed;
  changed:=replace(installed,marker,$allow$      if old.config_set_id=new.config_set_id and old.current_version_id=new.current_version_id
        and (to_jsonb(new)-array['config_set_role','updated_at'])=(to_jsonb(old)-array['config_set_role','updated_at'])
        and exists(select 1 from public.project_parameter_value_change_requests request
          cross join lateral jsonb_array_elements(request.source_revision_context->'members') planned
          join public.dts_config_revision_members before_member
            on before_member.config_revision_id=request.source_revision_context->>'baseConfigRevisionId'
            and before_member.file_id=old.id and before_member.file_version_id=old.current_version_id
            and before_member.shared_reference is null and planned->>'fileId'=before_member.file_id
            and planned->>'fileVersionId'=before_member.file_version_id and before_member.sort_order=old.config_set_sort_order
          where request.organization_id=old.organization_id and request.project_id=old.project_id
            and request.source_revision_config_set_id=old.config_set_id and request.request_kind='member_addition'
            and request.status='pending' and request.source_revision_application_mode='administrator_direct'
            and request.source_revision_context ? 'platformBaseline' and before_member.source_name=planned->>'sourceName'
            and ((old.id=request.source_revision_context->'platformBaseline'->>'overlayFileId' and planned->>'role'='overlay' and new.config_set_role='overlay')
              or (before_member.role in ('overlay','base') and planned->>'role'='include' and new.config_set_role='misc'))) then return new;
      end if;
$allow$||marker);
  if changed=installed then raise exception 'Missing pinned private composition role transition guard'; end if;
  execute changed;
end $$;
