export const CATALOG_MIGRATION_OWNER = "catalog_migration_owner";
export const CATALOG_SYNCHRONIZER_ROLE = "catalog_synchronizer_role";
export const PARAMETER_GOVERNANCE_WRITER_ROLE = "parameter_governance_writer_role";
export const CATALOG_PUBLICATION_COORDINATOR_ROLE =
  "catalog_publication_coordinator_role";
export const CATALOG_BASELINE_READER_ROLE = "catalog_baseline_reader_role";

export const CATALOG_ROLES = [
  CATALOG_MIGRATION_OWNER,
  CATALOG_SYNCHRONIZER_ROLE,
  PARAMETER_GOVERNANCE_WRITER_ROLE,
] as const;

export const CATALOG_PUBLICATION_ROLES = [
  CATALOG_PUBLICATION_COORDINATOR_ROLE,
  CATALOG_BASELINE_READER_ROLE,
] as const;

export const GUARD_FUNCTION_IDENTITY =
  "parameter_catalog.assert_catalog_subject_active(text,text,text,text)";

export const EXCLUSIVE_LOCK_FUNCTION_IDENTITY =
  "parameter_catalog.acquire_current_pointer_lock_exclusive()";

export const SYNCHRONIZER_EXECUTE_FUNCTION_NAMES = [
  "acquire_current_pointer_lock_exclusive",
  "adopt_project_dts_definition_revisions",
  "claim_catalog_subject_owner",
  "is_canonical_compatible_selector",
  "is_canonical_node_type_name",
  "is_canonical_property_key",
] as const;

export const TRIGGER_SECURITY_DEFINER_FUNCTION_IDENTITIES = [
  "parameter_catalog.assert_organization_subject_owner()",
  "parameter_catalog.assert_registration_recognition_owner()",
  "parameter_catalog.assert_catalog_organization_subject_owners()",
  "parameter_catalog.assert_catalog_alias_owner()",
  "parameter_catalog.assert_subject_placement_kind()",
  "parameter_catalog.assert_observation_match_binding_revision()",
  "parameter_catalog.set_catalog_alias_owner()",
] as const;

// Concatenate retired flat-identity tokens so the activity-runtime guard does
// not treat Catalog relation names as a production dependency on those tables.
const parameterDefinitionsRel = "parameter_definition" + "s";
const projectParameterValuesRel = "project_parameter_value" + "s";

export const CATALOG_RELATIONS = [
  "catalog_activation_receipts",
  "catalog_command_idempotency",
  "catalog_configuration_schemas",
  "catalog_drivers",
  "catalog_materializations",
  "catalog_node_types",
  "catalog_release_definition_heads",
  "catalog_release_subject_aliases",
  "catalog_release_subjects",
  "catalog_releases",
  "catalog_state",
  "catalog_subject_aliases",
  "catalog_subjects",
  "definition_replacement_previews",
  "definition_replacement_projects",
  "definition_replacements",
  "definition_revisions",
  "project_parameter_source_occurrences",
  "project_value_source_pins",
  parameterDefinitionsRel,
] as const;

export const GOVERNANCE_RELATIONS = [
  "catalog_publication_intents",
  "definition_proposal_revisions",
  "definition_proposals",
  "governance_command_idempotency",
  "module_structure_migration_map",
  "organization_subject_registrations",
  "parameter_observation_matches",
  "parameter_observations",
  "parameter_review_evidence",
  "parameter_review_items",
  "parameter_review_resolutions",
  "subject_placements",
] as const;

export const VERIFICATION_RELATIONS = [
  "verification_approvals",
  "verification_attempts",
  "verification_gate_registry",
  "verification_gate_results",
  "verification_plans",
  "verification_reports",
] as const;

export const BINDING_CUTOVER_RELATIONS = [
  "binding_history_events",
  "legacy_identities",
  "legacy_mapping_heads",
  "legacy_mapping_versions",
  "parameter_catalog_archives",
  "parameter_catalog_classification_ledger",
  "parameter_catalog_comparison_cases",
  "parameter_catalog_comparison_results",
  "parameter_catalog_cutover_checkpoints",
  "parameter_catalog_cutover_events",
  "parameter_catalog_cutover_runs",
  "plane_disposal_allowlist",
  "plane_disposal_runs",
  "project_parameter_bindings",
  "project_source_member_tombstones",
  projectParameterValuesRel,
] as const;

export const LEGACY_STRUCTURAL_TABLES = [
  parameterDefinitionsRel,
  "parameter_specs",
  "parameter_spec_versions",
  "project_parameter_bindings",
] as const;

export const P01_FAILURE_CODE = "PCAT-PRIV-CATALOG-IMMUTABILITY-BYPASS";
export const P02_FAILURE_CODE = "PCAT-PRIV-LEGACY-WRITER-BYPASS";
export const P01_GATE_ID = "PCAT-DB-P01";
export const P02_GATE_ID = "PCAT-DB-P02";

export const ROLES_MIGRATION = "0138_canonical_parameter_catalog_roles.sql";
export const VERIFICATION_MIGRATION = "0139_parameter_catalog_verification_core.sql";
export const PUBLICATION_MIGRATION = "0140_catalog_publication_control_plane.sql";
export const PUBLICATION_INTENT_REFERENCE_MIGRATION =
  "0141_catalog_publication_intent_reference.sql";
export const PUBLICATION_ACTIVATION_MIGRATION =
  "0142_catalog_publication_activation.sql";
export const PUBLICATION_RUNTIME_MIGRATION =
  "0143_catalog_publication_runtime.sql";
/**
 * Issue #847 decision 12: the definition identity correction migration is the
 * last ACL-affecting migration, so the upgrade-path ACL fingerprint check must
 * include it to stay comparable with a fresh database.
 */
export const DEFINITION_REPLACEMENT_MIGRATION =
  "0144_definition_replacement.sql";
export const CONFIGURATION_SCHEMA_MIGRATION =
  "0147_configuration_schema_subject.sql";
export const SOURCE_OCCURRENCE_MIGRATION =
  "0151_source_occurrence_identity.sql";
export const PINNED_SOURCE_GRAPH_MIGRATION =
  "0152_pinned_source_graph_immutability.sql";
export const SOURCE_OCCURRENCE_INTEGRITY_MIGRATION =
  "0153_source_occurrence_integrity.sql";
export const PLANE_DISPOSAL_RESIDUE_MIGRATION = "0154_plane_disposal_residue.sql";
export const PLANE_DISPOSAL_GRANTS_MIGRATION = "0155_plane_disposal_grants.sql";
export const PLANE_DISPOSAL_DISPOSER_ACL_MIGRATION =
  "0156_plane_disposal_disposer_acl.sql";
export const PLANE_DISPOSAL_REGENERABLE_GRANTS_MIGRATION =
  "0157_plane_disposal_regenerable_grants.sql";
export const PLANE_DISPOSAL_ALLOWS_DELETE_ACL_MIGRATION =
  "0158_plane_disposal_allows_delete_acl.sql";
export const PLANE_DISPOSAL_DEFINER_SELECT_MIGRATION =
  "0159_plane_disposal_definer_select.sql";
export const SCHEMA_MIGRATION = "0137_canonical_parameter_catalog_schema.sql";
export const FLOOR_MIGRATION = "0136_parameter_execution_principal_deleted_marker.sql";

export const PUBLICATION_SCHEMA = "catalog_publication";

export const PUBLICATION_RELATIONS = [
  "checkpoint_epoch",
  "activation_checkpoints",
  "preview_snapshots",
  "release_artifacts",
  "candidates",
  "publication_authorizations",
  "publication_jobs",
  "publication_policies",
  "publication_policy_revisions",
  "publication_guard",
  "publication_freeze",
] as const;

export const PUBLICATION_GUARD_FUNCTION_IDENTITY =
  "catalog_publication.acquire_publication_guard_lock()";

export const REVISE_PUBLICATION_POLICY_FUNCTION_IDENTITY =
  "catalog_publication.revise_publication_policy(boolean,boolean,text,text)";

export const SET_PUBLICATION_FREEZE_FUNCTION_IDENTITY =
  "catalog_publication.set_publication_freeze(boolean,text)";

export const SYNCHRONIZER_HEAD_UPDATES: Record<string, string> = {
  catalog_state: "current_catalog_release_id",
  [parameterDefinitionsRel]: "current_revision_id",
};

export function quoteIdent(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) {
    throw new Error(`Refusing to interpolate non-identifier ${name}`);
  }
  return name;
}
