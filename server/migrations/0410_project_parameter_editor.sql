-- All explicit project editors, including inactive accounts and archived projects,
-- now edit both ordinary and critical parameters. Never infer membership from
-- organization or workflow roles. Preserve project, user and creation timestamps.
alter table public.project_members drop constraint project_members_roles_check;
alter table public.project_members add constraint project_members_roles_check check (
  roles = array['parameter-editor']::text[]
  or (cardinality(roles) > 0 and array_position(roles, null) is null
      and roles <@ array['hardware-user','software-user','hardware-committer','software-committer']::text[])
);
update public.project_members set roles = array['parameter-editor']::text[]
where roles <> array['parameter-editor']::text[];
