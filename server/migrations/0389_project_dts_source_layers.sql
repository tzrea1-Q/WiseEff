-- Legacy revisions keep their original resolver. A new revision freezes its
-- project namespace and the exact original members reached by both entries.
alter table public.dts_config_revisions
  add column project_source_layers jsonb,
  add column include_resolutions jsonb,
  add constraint dts_revision_project_layers_shape check (project_source_layers is null or
    (platform_version_id is not null and jsonb_typeof(project_source_layers) = 'object'
     and project_source_layers->>'schemaVersion' = 'dts-project-layers/v1'
     and jsonb_typeof(project_source_layers->'files') = 'object'
     and jsonb_typeof(project_source_layers->'requiredPrivatePaths') = 'array'
     and jsonb_typeof(project_source_layers->'projectProvidedPaths') = 'array'
     and project_source_layers ? 'packageMounts') is true),
  add constraint dts_revision_include_resolutions_shape check (include_resolutions is null or
    (project_source_layers is not null and jsonb_typeof(include_resolutions) = 'array'));
create trigger immutable_revision_project_layers before update of project_source_layers on public.dts_config_revisions
  for each row when (old.project_source_layers is distinct from new.project_source_layers)
  execute function public.guard_shared_dtsi_revision();
create trigger immutable_revision_include_resolutions before update of include_resolutions on public.dts_config_revisions
  for each row when ((old.status <> 'resolving' or old.include_resolutions is not null) and old.include_resolutions is distinct from new.include_resolutions)
  execute function public.guard_shared_dtsi_revision();

-- Same identity as platformMemberSourceName. A lower-priority member and a
-- project-local file can now keep their original name independently in a revision.
create function public.dts_platform_member_storage_name(resource_id text, member_id text, source_name text)
returns text language sql immutable strict parallel safe set search_path=pg_catalog as $$
  select '.wiseeff/shared/' || encode(sha256(convert_to(resource_id || '/' || member_id,'UTF8')),'hex')
    || coalesce(substring(source_name from '(\.[^./]+)$'),'')
$$;

do $migration$
declare installed text; changed text; marker text;
begin
  select pg_get_functiondef('public.guard_project_shared_dtsi_provenance()'::regprocedure) into strict installed;
  marker := $old$'initialization-'||r.config_set_id||'-'||(case when r.mount_path='' then m.source_name else r.mount_path||'/'||m.source_name end)=f.file_name$old$;
  changed := replace(installed, marker, '(' || marker || $new$
    or 'initialization-'||r.config_set_id||'-'||public.dts_platform_member_storage_name(r.resource_id,m.member_id,m.source_name)=f.file_name)$new$);
  if changed=installed then raise exception 'Missing shared snapshot path proof'; end if;
  execute changed;

  select pg_get_functiondef('public.shared_dtsi_switch_allows_change(text,jsonb,jsonb,text)'::regprocedure) into strict installed;
  marker := $old$'initialization-'||request.source_revision_config_set_id||'-'||(member->>'sourceName')=new_row->>'file_name'$old$;
  changed := replace(installed,marker,'(' || marker || $new$ or (proof->'projectLayers'->>'schemaVersion'='dts-project-layers/v1' and exists(
      select 1 from jsonb_array_elements(proof->'sharedComposition') resource, jsonb_array_elements(resource->'sources') source
      where source->>'fileId'=member->>'fileId' and
        'initialization-'||request.source_revision_config_set_id||'-'||public.dts_platform_member_storage_name(
          resource->>'resourceId',source->>'memberId',member->>'sourceName')=new_row->>'file_name')))$new$);
  if changed=installed then raise exception 'Missing shared switch filename guard'; end if;
  execute changed;

  select pg_get_functiondef('public.apply_shared_dtsi_switch(text,jsonb)'::regprocedure) into strict installed;
  marker := $old$file_name='initialization-'||r.source_revision_config_set_id||'-'||(member->>'sourceName')$old$;
  changed := replace(installed,marker,$new$file_name='initialization-'||r.source_revision_config_set_id||'-'||
    case when r.source_revision_context->'projectLayers'->>'schemaVersion'='dts-project-layers/v1' then
      public.dts_platform_member_storage_name(resource->>'resourceId',source->>'memberId',member->>'sourceName')
      else member->>'sourceName' end$new$);
  if changed=installed then raise exception 'Missing shared switch filename assignment'; end if;
  execute changed;

  select pg_get_functiondef('parameter_catalog.assert_member_addition_receipt()'::regprocedure) into strict installed;
  marker := $old$source->>'sourceName'=case when ref.mount_path='' then member.source_name else ref.mount_path||'/'||member.source_name end$old$;
  changed := replace(installed,marker,'(' || marker || $new$ or (r.source_revision_context->'projectLayers'->>'schemaVersion'='dts-project-layers/v1'
    and source->>'sourceName'=public.dts_platform_member_storage_name(ref.resource_id,member.member_id,member.source_name)))$new$);
  if changed=installed then raise exception 'Missing current shared composition filename proof'; end if;
  installed:=changed;
  marker := $old$saved.source_name=case when resource->>'mountPath'='' then member.source_name else (resource->>'mountPath')||'/'||member.source_name end$old$;
  changed := replace(installed,marker,'(' || marker || $new$ or (revision.project_source_layers->>'schemaVersion'='dts-project-layers/v1'
    and saved.source_name=public.dts_platform_member_storage_name(upstream.resource_id,member.member_id,member.source_name)))$new$);
  if changed=installed then raise exception 'Missing historical shared composition filename proof'; end if;
  installed:=changed;
  marker := $old$and revision.overlay_order=jsonb_build_array(overlay.source_name) and revision.declared_build_inputs=platform.build_inputs$old$;
  changed:=replace(installed,marker,marker || $new$
      and revision.project_source_layers is not distinct from r.source_revision_context->'projectLayers'$new$);
  if changed=installed then raise exception 'Missing project platform revision proof'; end if;
  execute changed;
end
$migration$;
