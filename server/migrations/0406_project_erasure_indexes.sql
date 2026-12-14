-- PostgreSQL probes the referencing side of a foreign key once per deleted
-- parent. The label lookup cannot serve either phandle lookup. In particular
-- the surviving projects can own many references even after our refs are gone.
create index dts_phandle_refs_from_property_idx on public.dts_phandle_refs(from_property_id);
create index dts_phandle_refs_resolved_node_idx on public.dts_phandle_refs(resolved_target_node_id)
  where resolved_target_node_id is not null;

-- File versions, parsed nodes and properties fan out across revisions.
-- Existing revision-first indexes do not serve these single-column FK probes.
create index dts_baseline_members_file_idx on public.dts_release_baseline_members(file_id);
create index dts_baseline_members_version_idx on public.dts_release_baseline_members(file_version_id);
create index dts_node_occurrences_version_idx on public.dts_node_occurrences(file_version_id);
create index dts_property_occurrences_version_idx on public.dts_property_occurrences(file_version_id);
create index dts_node_occurrences_parent_idx on public.dts_node_occurrences(parent_occurrence_id)
  where parent_occurrence_id is not null;
create index dts_property_occurrences_node_idx on public.dts_property_occurrences(node_occurrence_id);
create index dts_effects_node_occurrence_idx on public.dts_occurrence_effects(node_occurrence_id);
create index dts_effects_node_revision_idx on public.dts_occurrence_effects(logical_node_revision_id);
create index dts_logical_revisions_parent_idx on public.dts_logical_node_revisions(parent_logical_node_id)
  where parent_logical_node_id is not null;
create index dts_validation_diagnostics_node_idx on public.dts_validation_diagnostics(logical_node_id)
  where logical_node_id is not null;

-- Property occurrences can be pinned by history outside the parsed tree.
create index parameter_drafts_property_idx on public.parameter_drafts(property_occurrence_id)
  where property_occurrence_id is not null;
create index parameter_change_requests_property_idx on public.parameter_change_requests(property_occurrence_id)
  where property_occurrence_id is not null;
create index parameter_spec_review_tasks_property_idx on public.parameter_spec_review_tasks(property_occurrence_id)
  where property_occurrence_id is not null;
create index project_value_source_pins_property_idx on parameter_catalog.project_value_source_pins(property_occurrence_id)
  where property_occurrence_id is not null;
-- Both the surviving-value detach and its composite FK check use this key.
create index project_parameter_values_replaced_from_idx on parameter_catalog.project_parameter_values(replaced_from_value_id)
  where replaced_from_value_id is not null;
-- Adoption-specific history indexes exclude ordinary value changes. The
-- deletion scope and the two value FKs need the complete history.
create index binding_history_events_binding_idx on parameter_catalog.binding_history_events(binding_id);
create index binding_history_events_old_value_idx on parameter_catalog.binding_history_events(old_current_value_id)
  where old_current_value_id is not null;
create index binding_history_events_new_value_idx on parameter_catalog.binding_history_events(new_current_value_id)
  where new_current_value_id is not null;

-- definition_erasure_object_is_referenced('plane', key) checks all eight
-- stores both before issuing a receipt and before deleting each object.
-- Only equality is needed. Hash indexes avoid imposing a btree entry size
-- limit on existing unbounded text keys. PostgreSQL rechecks the full key.
create index project_plane_archives_ref_idx on public.project_parameter_plane_archives using hash(object_ref);
create index project_file_versions_storage_idx on public.project_parameter_file_versions using hash(storage_key);
create index project_file_candidates_storage_idx on public.project_parameter_file_candidates using hash(storage_key)
  where storage_key is not null;
create index dts_reload_source_storage_idx on public.dts_reload_runs using hash(overlay_source_storage_key)
  where overlay_source_storage_key is not null;
create index dts_reload_artifact_storage_idx on public.dts_reload_runs using hash(overlay_artifact_storage_key)
  where overlay_artifact_storage_key is not null;
create index knowledge_files_storage_idx on public.knowledge_files using hash(storage_key);
create index log_file_objects_storage_idx on public.log_file_objects using hash(storage_key);
create index log_source_snapshots_storage_idx on public.log_source_snapshots using hash(storage_key);
create index product_feedback_attachments_storage_idx on public.product_feedback_attachments using hash(storage_key);
