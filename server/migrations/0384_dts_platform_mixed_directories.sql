do $migration$
declare
  bound_versions text[];
  platform_locked boolean;
begin
  -- A concurrent binding takes a deferred FK lock on its platform at commit.
  -- Let it finish before taking the snapshot of versions used by revisions.
  loop
    platform_locked := false;
    begin
      lock table public.dts_platform_versions in access exclusive mode;
      platform_locked := true;
      lock table public.dts_config_revisions in share mode nowait;
      exit;
    exception when lock_not_available then
      if not platform_locked then raise; end if;
    end;
    perform pg_sleep(0.05);
  end loop;

  if exists (select 1 from pg_attribute
    where attrelid = 'public.dts_platform_versions'::regclass
      and attname = 'use_mixed_package_directories' and not attisdropped) then
    return;
  end if;

  select array_agg(distinct platform_version_id) into bound_versions
  from public.dts_config_revisions where platform_version_id is not null;

  alter table public.dts_platform_versions
    add column use_mixed_package_directories boolean not null default true;
  if bound_versions is not null then
    -- Set only the new column, preserving immutable source rows and the
    -- earlier single-directory lookup policy even in suspended organizations.
    execute format('alter table public.dts_platform_versions
      alter column use_mixed_package_directories type boolean using (id <> all (%L::text[]))', bound_versions);
  end if;
end
$migration$;
