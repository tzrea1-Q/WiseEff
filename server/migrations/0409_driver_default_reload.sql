-- An absent property has a pinned Definition and DTS node, but no Binding,
-- ProjectValue, source occurrence or value pin. Preserve the original two
-- identity forms for legacy history and explicitly configured targets.
alter table public.dts_reload_run_targets
  add column driver_default_id text,
  drop constraint dts_reload_run_targets_canonical_identity_ck,
  add constraint dts_reload_run_targets_canonical_identity_ck check (
    (
      driver_default_id is null and canonical_binding_id is null
      and canonical_definition_id is null and canonical_definition_revision_id is null
      and canonical_current_value_id is null and canonical_catalog_release_id is null
      and canonical_source_pin_id is null and canonical_source_occurrence_id is null
      and canonical_config_revision_id is null and canonical_source_ref is null
      and canonical_source_format is null and canonical_source_locator is null
    ) or (
      binding_id is null and canonical_definition_id is not null
      and canonical_definition_revision_id is not null and canonical_catalog_release_id is not null
      and canonical_config_revision_id is not null and canonical_source_ref is not null
      and canonical_source_format is not distinct from 'dts' and canonical_source_locator is not null
      and (
        (
          driver_default_id is null and canonical_binding_id is not null
          and canonical_current_value_id is not null and canonical_source_pin_id is not null
          and canonical_source_occurrence_id is not null
        ) or (
          driver_default_id is not null and canonical_binding_id is null and baseline_value is null
          and canonical_current_value_id is null and canonical_source_pin_id is null
          and canonical_source_occurrence_id is null
          and (canonical_source_locator ->> 'kind') is not distinct from 'driver-default'
          and (canonical_source_locator ->> 'logicalNodeId') is not null
        )
      )
    )
  );

create unique index dts_reload_run_targets_driver_default_uk
  on public.dts_reload_run_targets (reload_run_id, driver_default_id)
  where driver_default_id is not null;
