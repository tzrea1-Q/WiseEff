-- A draft belongs to its configuration and is removed together with the configuration.
-- It has no live file versions or parameter bindings until the reviewed composition commits.
alter table public.dts_config_set add column project_source_draft jsonb,
  add column project_source_draft_generation bigint not null default 0 check (project_source_draft_generation >= 0),
  add constraint dts_config_set_project_source_draft_ck check (project_source_draft is null or
    (jsonb_typeof(project_source_draft)='object' and jsonb_typeof(project_source_draft->'members')='array'
     and jsonb_array_length(project_source_draft->'members')<=4096 and jsonb_typeof(project_source_draft->'requiredPrivatePaths')='array'
     and (project_source_draft->>'baseDigest') ~ '^[0-9a-f]{64}$' and (project_source_draft->>'id')::uuid is not null) is true);

do $$ declare installed text; changed text; marker text; begin
  -- A platform receipt already counts its config.dts, its product overlay and every derived shared file.
  -- Additional private versions are bound to the same frozen membership and revision.
  select pg_get_expr(conbin,conrelid) into strict installed from pg_constraint
    where conrelid='public.project_parameter_value_change_requests'::regclass and conname='project_parameter_value_change_requests_outcome_ck';
  alter table public.project_parameter_value_change_requests drop constraint project_parameter_value_change_requests_outcome_ck;
  execute format($ddl$alter table public.project_parameter_value_change_requests add constraint project_parameter_value_change_requests_outcome_ck check (
    (%s) or (request_kind='member_addition' and source_revision_application_mode='administrator_direct'
      and source_revision_context ? 'platformBaseline' and source_revision_context ? 'sharedComposition' and source_revision_context ? 'projectSourceDraft'
      and status='approved' and apply_outcome='committed' and applied_at is not null and applied_audit_ref is not null
      and applied_value_id is null and applied_history_event_id is null
      and applied_source_result->>'rootFileVersionId'=source_revision_context->'platformBaseline'->>'configFileVersionId'
      and applied_source_result->>'fileVersionId'=source_revision_context->'platformBaseline'->>'overlayFileVersionId'
      and applied_source_result->>'fileId'=source_revision_context->'platformBaseline'->>'overlayFileId'
      and applied_source_result->'projectSourceVersions'=source_revision_context->'projectSourceDraft'->'versions'
      and jsonb_array_length(applied_file_version_ids)=jsonb_array_length(applied_source_result->'derivedSources')+2+
        jsonb_array_length(applied_source_result->'projectSourceVersions')
      and applied_file_version_ids @> jsonb_build_array(applied_source_result->>'rootFileVersionId',applied_source_result->>'fileVersionId')) is true)$ddl$, installed);

  select pg_get_functiondef('parameter_catalog.assert_member_addition_receipt()'::regprocedure) into strict installed;
  marker := 'jsonb_array_length(result->''derivedSources'')+case when r.source_revision_context ? ''platformBaseline'' then 2 else 1 end';
  changed := replace(installed,marker,marker||'+coalesce(jsonb_array_length(result->''projectSourceVersions''),0)');
  if changed=installed then raise exception 'Missing project platform receipt count'; end if;
  changed := replace(changed,'result := r.applied_source_result;', $guard$result := r.applied_source_result;
  if r.source_revision_context ? 'projectSourceDraft' then
    if (r.source_revision_context ? 'platformBaseline' and r.source_revision_application_mode='administrator_direct'
      and (r.source_revision_context->'projectSourceDraft'->>'digest') ~ '^[0-9a-f]{64}$'
      and result->'projectSourceVersions'=r.source_revision_context->'projectSourceDraft'->'versions'
      and jsonb_typeof(result->'projectSourceVersions')='array'
      and (select count(distinct file->>'fileId') from jsonb_array_elements(result->'projectSourceVersions') file)=jsonb_array_length(result->'projectSourceVersions')
      and not exists(select 1 from jsonb_array_elements(result->'projectSourceVersions') file where
        not exists(select 1 from public.dts_config_revision_members member join public.project_parameter_file_versions version
          on version.id=member.file_version_id and version.file_id=member.file_id
          join public.project_parameter_files owner on owner.id=member.file_id and owner.organization_id=r.organization_id and owner.project_id=r.project_id
          cross join lateral jsonb_array_elements(r.source_revision_context->'members') planned
          where member.config_revision_id=result->>'configRevisionId' and member.file_id=file->>'fileId'
            and member.file_id<>result->>'fileId' and member.shared_reference is null and member.role='include'
            and version.id=file->>'fileVersionId' and r.applied_file_version_ids ? version.id
            and planned->>'fileId'=member.file_id and planned->>'fileVersionId'=version.id and planned->>'checksum'=version.checksum))
      and not exists(select 1 from jsonb_array_elements(r.source_revision_context->'projectSourceDraft'->'removed') removed
        join public.dts_config_revision_members member on member.config_revision_id=result->>'configRevisionId' and member.file_id=removed->>'fileId')
    ) is not true then raise exception using errcode='23514',message='Private source versions do not match the reviewed configuration'; end if;
  elsif result ? 'projectSourceVersions' then raise exception using errcode='23514',message='Unexpected private source receipt';
  end if;$guard$);
  execute changed;

  -- Only the exact private members in this administrator's pending plan may change their role or detach.
  select pg_get_functiondef('parameter_catalog.protect_pinned_source_file()'::regprocedure) into strict installed;
  marker := '      if old.config_set_id is not null and new.config_set_id is null';
  changed := replace(installed,marker,$allow$      if exists (
        select 1 from public.project_parameter_value_change_requests request
        join public.dts_config_revision_members before_member on before_member.config_revision_id=request.source_revision_context->>'baseConfigRevisionId'
          and before_member.file_id=old.id and before_member.shared_reference is null
        where request.organization_id=old.organization_id and request.project_id=old.project_id and request.source_revision_config_set_id=old.config_set_id
          and request.request_kind='member_addition' and request.status='pending' and request.source_revision_application_mode='administrator_direct'
          and request.source_revision_context ? 'platformBaseline' and request.source_revision_context ? 'projectSourceDraft'
          and old.id <> request.source_revision_context->'platformBaseline'->>'configFileId'
          and ((new.config_set_id is null and before_member.file_version_id=old.current_version_id
            and (to_jsonb(new)-array['config_set_id','updated_at'])=(to_jsonb(old)-array['config_set_id','updated_at'])
            and request.source_revision_context->'projectSourceDraft'->'removed' @> jsonb_build_array(jsonb_build_object('fileId',old.id,'fileVersionId',old.current_version_id))
            and not exists(select 1 from jsonb_array_elements(request.source_revision_context->'members') kept where kept->>'fileId'=old.id))
          or (new.config_set_id=old.config_set_id and old.current_version_id=before_member.file_version_id
            and (to_jsonb(new)-array['current_version_id','config_set_role','updated_at'])=(to_jsonb(old)-array['current_version_id','config_set_role','updated_at'])
            and exists(select 1 from jsonb_array_elements(request.source_revision_context->'members') planned
              join public.project_parameter_file_versions version on version.id=planned->>'fileVersionId' and version.file_id=old.id
                and regexp_replace(version.checksum,'^sha256:','')=regexp_replace(planned->>'checksum','^sha256:','')
              where planned->>'fileId'=old.id and planned->>'fileVersionId'=new.current_version_id
                and ((planned->>'role'='include' and new.config_set_role='misc') or
                  (planned->>'role'='overlay' and new.config_set_role='overlay' and old.id=request.source_revision_context->'platformBaseline'->>'overlayFileId')))))
      ) then return new; end if;
$allow$ || marker);
  if changed=installed then raise exception 'Missing pinned private source guard'; end if;
  execute changed;

  select pg_get_functiondef('parameter_catalog.assert_removed_member_has_tombstone()'::regprocedure) into strict installed;
  marker := $old$request.source_revision_context->'sharedSwitch'->'beforeSources' @> jsonb_build_array(jsonb_build_object(
            'fileId',old.id,'fileVersionId',old.current_version_id))$old$;
  changed := replace(installed,marker,'(' || marker || $new$ or
            (request.source_revision_context->'projectSourceDraft'->'removed' @> jsonb_build_array(jsonb_build_object('fileId',old.id,'fileVersionId',old.current_version_id))
             and exists(select 1 from public.dts_config_revision_members prior where prior.config_revision_id=request.source_revision_context->>'baseConfigRevisionId'
               and prior.file_id=old.id and prior.file_version_id=old.current_version_id and prior.shared_reference is null)))$new$);
  if changed=installed then raise exception 'Missing reviewed member removal'; end if;
  execute changed;

  select pg_get_functiondef('parameter_catalog.valid_source_revision_absence_pin(text)'::regprocedure) into strict installed;
  marker := $old$before_member.shared_reference is not null
          and request.source_revision_context->'sharedSwitch'->'beforeSources' @> jsonb_build_array(jsonb_build_object(
            'fileId',pin.file_id,'fileVersionId',pin.file_version_id,'memberId',before_member.shared_reference->>'memberId'))$old$;
  changed := replace(installed,marker,'((' || marker || $new$) or
            (before_member.shared_reference is null and request.source_revision_context->'projectSourceDraft'->'removed' @>
              jsonb_build_array(jsonb_build_object('fileId',pin.file_id,'fileVersionId',pin.file_version_id))))$new$);
  if changed=installed then raise exception 'Missing exact source absence evidence'; end if;
  execute changed;
end $$;
