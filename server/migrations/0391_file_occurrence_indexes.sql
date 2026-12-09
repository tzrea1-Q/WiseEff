-- A file version can have multiple active source trees (conditional branches and
-- macro expansion). All variants use the same immutable original UTF-8 bytes.
create table parameter_catalog.dts_occurrence_sources (
  file_version_id text not null references public.project_parameter_file_versions(id) on delete cascade,
  source_hash text not null,
  source_bytes bytea not null,
  primary key (file_version_id, source_hash),
  check (source_hash = encode(sha256(source_bytes), 'hex'))
);

create table parameter_catalog.dts_file_occurrence_indexes (
  id uuid primary key default gen_random_uuid(),
  file_version_id text not null,
  source_hash text not null,
  context_hash text not null check (context_hash ~ '^[0-9a-f]{64}$'),
  nodes jsonb not null check (jsonb_typeof(nodes) = 'array'),
  properties jsonb not null check (jsonb_typeof(properties) = 'array'),
  deletions jsonb not null check (jsonb_typeof(deletions) = 'array'),
  unique (file_version_id, context_hash),
  unique (file_version_id, id),
  foreign key (file_version_id, source_hash)
    references parameter_catalog.dts_occurrence_sources(file_version_id, source_hash) on delete cascade
);

alter table parameter_catalog.dts_occurrence_sources owner to catalog_migration_owner;
alter table parameter_catalog.dts_file_occurrence_indexes owner to catalog_migration_owner;

create function parameter_catalog.protect_dts_occurrence_index() returns trigger
language plpgsql security invoker set search_path=pg_catalog as $$
declare org_status text;
begin
  if tg_op='UPDATE' then
    raise exception using errcode='55000', message='Original DTS source indexes are immutable';
  end if;
  -- The same file-version ownership path used by the source evidence tables.
  select o.status into strict org_status from public.project_parameter_file_versions v
    join public.project_parameter_files f on f.id=v.file_id
    join public.organizations o on o.id=f.organization_id
    where v.id=new.file_version_id for share of o;
  if org_status<>'active' then
    raise exception using errcode='55000', message='Organization is suspended';
  end if;
  return new;
end $$;
alter function parameter_catalog.protect_dts_occurrence_index() owner to catalog_migration_owner;
revoke all on function parameter_catalog.protect_dts_occurrence_index() from public;
create trigger dts_occurrence_source_immutable before insert or update on parameter_catalog.dts_occurrence_sources
  for each row execute function parameter_catalog.protect_dts_occurrence_index();
create trigger dts_file_occurrence_index_immutable before insert or update on parameter_catalog.dts_file_occurrence_indexes
  for each row execute function parameter_catalog.protect_dts_occurrence_index();

-- Historical rows retain their inline source. A new node uses the indexed range
-- of its own file version. No historical evidence or pinned revision is rewritten.
alter table public.dts_node_occurrences
  add column source_index_id uuid,
  alter column raw_text drop not null,
  add constraint dts_node_source_representation check (
    (raw_text is null) = (source_index_id is not null)
  ),
  add constraint dts_node_source_index_fk foreign key (file_version_id, source_index_id)
    references parameter_catalog.dts_file_occurrence_indexes (file_version_id, id);

create index dts_node_occurrences_source_index_idx on public.dts_node_occurrences (source_index_id)
  where source_index_id is not null;

create function public.dts_node_occurrence_source_text(occurrence public.dts_node_occurrences)
returns text language sql stable strict security invoker set search_path=pg_catalog as $$
  select coalesce(occurrence.raw_text, (
    select convert_from(substring(src.source_bytes from (n->>'byte_start')::integer + 1
      for (n->>'byte_end')::integer - (n->>'byte_start')::integer), 'UTF8')
    from parameter_catalog.dts_file_occurrence_indexes idx
    join parameter_catalog.dts_occurrence_sources src using(file_version_id,source_hash)
    cross join lateral (select idx.nodes->occurrence.source_order as n) segment
    where idx.id = occurrence.source_index_id and idx.file_version_id = occurrence.file_version_id
      and (n->>'start_offset')::integer = occurrence.start_offset and (n->>'end_offset')::integer = occurrence.end_offset
      and n->>'content_hash' = occurrence.content_hash
  ))
$$;

-- Publication logins can create indexes while ingesting; their contents cannot
-- subsequently change. Permanent file-version disposal cascades to owned indexes.
do $$ declare login text; begin
  for login in select r.rolname from pg_roles r
    where r.rolcanlogin and not r.rolsuper and not r.rolinherit
      and (shobj_description(r.oid, 'pg_authid') = 'wiseeff-publication-runtime:official'
        or shobj_description(r.oid, 'pg_authid') ~ '^wiseeff-publication-runtime:lab:[a-z0-9]{6,24}$')
      and has_table_privilege(r.oid, 'public.dts_platform_versions', 'INSERT')
  loop
    execute format('grant select, insert on parameter_catalog.dts_occurrence_sources, parameter_catalog.dts_file_occurrence_indexes to %I', login);
  end loop;
end $$;


-- Count the derived rows in the normal organization deletion preview. File
-- version erasure owns the corresponding DELETE via the cascading foreign keys.
do $$ declare installed text; updated text;
begin
  select pg_get_functiondef('parameter_catalog.preview_organization_deletion_0276(text,text)'::regprocedure) into strict installed;
  updated := replace(installed, '(''public.dts_node_occurrences'',''projects'',',
    $rows$('parameter_catalog.dts_occurrence_sources','projects','r.file_version_id in
      (select v.id from public.project_parameter_file_versions v join public.project_parameter_files f on f.id=v.file_id where f.organization_id=$1)'),
    ('parameter_catalog.dts_file_occurrence_indexes','projects','r.file_version_id in
      (select v.id from public.project_parameter_file_versions v join public.project_parameter_files f on f.id=v.file_id where f.organization_id=$1)'),
    ('public.dts_node_occurrences','projects',$rows$);
  if updated=installed then raise exception 'Missing DTS occurrence erasure inventory'; end if;
  execute updated;
end $$;
