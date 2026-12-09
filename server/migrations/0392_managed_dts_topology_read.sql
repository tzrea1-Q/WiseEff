-- Seek directly to a managed property's winner, its ordered history or an ancestor's status.
create index if not exists dts_effects_node_property_order_idx
  on public.dts_occurrence_effects (config_revision_id, logical_node_revision_id, property_name, source_order desc, id desc);

-- Historical reads start at source pins owned by the requested project revision.
create index if not exists project_value_dts_source_pins_revision_idx
  on parameter_catalog.project_value_source_pins (organization_id, project_id, config_revision_id, binding_id)
  where format = 'dts';

-- Preserve an index seek through long runs of failed or in-progress revisions.
create index if not exists dts_config_revisions_listed_head_idx
  on public.dts_config_revisions (organization_id,project_id,config_set_id,revision_number desc) include (id)
  where status <> 'resolving';
create index if not exists dts_config_revisions_effective_head_idx
  on public.dts_config_revisions (organization_id,project_id,config_set_id,revision_number desc) include (id)
  where status in ('resolved','validated','compiled','pending_approval');
