-- The workbench may use the same source revision after validation or compilation.
-- Keep the platform receipt's predecessor proof in step with that selection.
do $migration$
declare
  installed text;
  changed text;
begin
  select pg_get_functiondef('parameter_catalog.assert_member_addition_receipt()'::regprocedure) into strict installed;
  changed := replace(installed,
    $old$prior.status='resolved' and prior.revision_number<revision.revision_number$old$,
    $new$prior.status in ('resolved','validated','compiled','pending_approval') and prior.revision_number<revision.revision_number$new$);
  if changed=installed then raise exception 'Missing platform receipt predecessor proof'; end if;
  execute changed;

  -- Use the same frozen layered revision during a shared snapshot restore.
  -- The existing guards still check the pending administrator operation, exact
  -- member versions, resource digests, ownership and permitted row changes.
  select pg_get_functiondef('public.shared_dtsi_switch_allows_change(text,jsonb,jsonb,text)'::regprocedure) into strict installed;
  changed := replace(installed,
    $old$historical.id=proof->>'snapshotConfigRevisionId' and historical.status='resolved'$old$,
    $new$historical.id=proof->>'snapshotConfigRevisionId' and (historical.status='resolved' or
      (historical.project_source_layers is not null and historical.status in ('validated','compiled','pending_approval')
       and exists(select 1 from public.dts_release_baseline saved
         where saved.id=proof->>'baselineId' and saved.organization_id=request.organization_id
           and saved.config_set_id=request.source_revision_config_set_id
           and (saved.source_snapshot->>'configRevisionId'=historical.id or
             (saved.source_snapshot is null and exists(select 1 from public.project_parameter_value_change_requests receipt
               where receipt.organization_id=historical.organization_id and receipt.project_id=historical.project_id
                 and receipt.source_revision_config_set_id=historical.config_set_id
                 and receipt.status='approved' and receipt.apply_outcome='committed'
                 and receipt.applied_source_result->>'configRevisionId'=historical.id)
              and (select count(*) from public.dts_release_baseline_members saved_member where saved_member.baseline_id=saved.id)
                =(select count(*) from public.dts_config_revision_members member where member.config_revision_id=historical.id)
              and not exists(select 1 from public.dts_release_baseline_members saved_member where saved_member.baseline_id=saved.id
                and not exists(select 1 from public.dts_config_revision_members member where member.config_revision_id=historical.id
                  and member.file_id=saved_member.file_id and member.file_version_id=saved_member.file_version_id)))))))$new$);
  if changed=installed then raise exception 'Missing shared snapshot revision proof'; end if;
  execute changed;
end
$migration$;
