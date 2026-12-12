-- Historical snapshots and signed decisions remain available for provenance.
-- End open requests without inventing an approver or applying unapproved data.
-- Lock projects before reviews, matching the order taken by older API workers.
alter table public.projects drop constraint projects_initialization_status_check;
alter table public.project_parameter_initialization_reviews
  drop constraint project_parameter_initialization_reviews_status_check;

-- Schema maintenance must also retire work in suspended organizations. Both
-- tables are already exclusively locked until commit. Keep attribution and
-- all other triggers active, restoring each lifecycle guard before unlocking.
alter table public.projects disable trigger organization_lifecycle_guard;
update public.projects set initialization_status = 'initialized'
  where initialization_status <> 'initialized';
alter table public.projects enable trigger organization_lifecycle_guard;
alter table public.project_parameter_initialization_reviews disable trigger organization_lifecycle_guard;
update public.project_parameter_initialization_reviews set status = 'retired'
  where status = 'pending';
alter table public.project_parameter_initialization_reviews enable trigger organization_lifecycle_guard;

-- Fail closed if a stale worker tries to open a new approval or re-lock a project.
alter table public.projects add constraint projects_initialization_status_check
  check (initialization_status = 'initialized');
alter table public.project_parameter_initialization_reviews
  add constraint project_parameter_initialization_reviews_status_check
  check (status in ('approved', 'rejected', 'retired'));
drop index public.project_parameter_initialization_reviews_one_pending_per_project;
drop index public.projects_initialization_status_idx;
