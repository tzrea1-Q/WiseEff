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
end
$migration$;
