import type { Queryable } from "../../../shared/database/client";
import { currentManagedSourceBindingPredicate } from "./currentManagedBindings";
import { currentInstancesCte } from "./currentInstances";
import { ApiError } from "../../../shared/http/errors";
import type { ProjectValuePayload } from "../values";

export type CanonicalValueRow = {
  id: string;
  binding_id: string;
  definition_id: string;
  definition_revision_id: string;
  source_ref: string;
  value_kind: ProjectValuePayload["kind"];
  value: unknown;
  value_state: "present" | "deleted";
  source_occurrence_id: string | null;
  source_format: "dts" | "json" | null;
  source_raw_text: string | null;
  source_pin_format: "dts" | "json" | null;
  config_set_id: string | null;
  file_id: string | null;
  file_version_id: string | null;
  file_name: string | null;
  source_locator: Record<string, unknown> | null;
};

export type CanonicalCompareQueryRow = CanonicalValueRow & {
  project_id: string;
  project_name: string;
  effective_revision_id: string;
  current_value_id: string;
  module_name: string | null;
  driver_module: string | null;
  source_occurrence_id: string;
};

/** Resolve historical values by their immutable IDs, within the exact tenant/project/binding. */
export async function readCanonicalHistoryValueRows(
  db: Queryable,
  input: { organizationId: string; projectId: string; bindingId: string; valueIds: readonly string[] },
): Promise<CanonicalValueRow[]> {
  const valueIds = [...new Set(input.valueIds.filter((id) => id.length > 0))];
  if (valueIds.length === 0) return [];
  const result = await db.query<CanonicalValueRow>(
    `
    select value.id,
           value.binding_id,
           value.definition_id,
           value.definition_revision_id,
           value.source_ref,
           value.value_kind,
           value.value,
           value.value_state,
           coalesce(pin.source_occurrence_id, binding.source_occurrence_id) as source_occurrence_id,
           coalesce(pin.format, occurrence.occurrence_kind) as source_format,
           source_property.raw_text as source_raw_text,
           pin.format as source_pin_format,
           occurrence.config_set_id,
           coalesce(pin.file_id, occurrence.file_id) as file_id,
           pin.file_version_id,
           file.file_name,
           pin.locator as source_locator
      from parameter_catalog.project_parameter_values value
      join parameter_catalog.project_parameter_bindings binding
        on binding.id = value.binding_id
       and binding.definition_id = value.definition_id
       and binding.organization_id = $1
       and binding.project_id = $2
      left join parameter_catalog.project_value_source_pins pin
        on pin.project_value_id = value.id
       and pin.binding_id = value.binding_id
       and pin.definition_id = value.definition_id
       and pin.organization_id = binding.organization_id
       and pin.project_id = binding.project_id
       and pin.source_occurrence_id = binding.source_occurrence_id
      left join dts_property_occurrences source_property
        on source_property.id = pin.property_occurrence_id
       and source_property.file_version_id = pin.file_version_id
      left join parameter_catalog.project_parameter_source_occurrences occurrence
        on occurrence.id = binding.source_occurrence_id
       and occurrence.organization_id = binding.organization_id
       and occurrence.project_id = binding.project_id
      left join public.project_parameter_files file
        on file.id = pin.file_id
       and file.organization_id = binding.organization_id
       and file.project_id = binding.project_id
     where value.binding_id = $3
       and value.id = any($4::text[])
    `,
    [input.organizationId, input.projectId, input.bindingId, valueIds],
  );
  return result.rows;
}

/** Preserve every source occurrence as a separate compare peer; never select a first instance. */
export async function readCanonicalCompareRows(
  db: Queryable,
  input: {
    organizationId: string;
    projectId: string;
    bindingId: string;
    visibleProjectIds?: readonly string[] | null;
  },
): Promise<CanonicalCompareQueryRow[] | null> {
  const source = await db.query<{ definition_id: string }>(
    `
    select definition_id
      from parameter_catalog.current_project_parameter_bindings binding
     where id = $1 and organization_id = $2 and project_id = $3
       and ${currentManagedSourceBindingPredicate("binding")}
     limit 1
    `,
    [input.bindingId, input.organizationId, input.projectId],
  );
  const sourceRow = source.rows[0];
  if (!sourceRow) return null;

  // Validate the full definition scope, even when only some peers are visible.
  // The left join preserves the distinction between a missing source and no
  // peers. All checks share a single materialized candidate set and snapshot.
  const result = await db.query<CanonicalCompareQueryRow & {
    failure: string | null; source_present: boolean;
  }>(
    `${currentInstancesCte}, checks as (
       select (select case when id is null then 'missing-current-value' else 'invalid-source-pin' end
                 from candidates where not coalesce(valid, false) limit 1) as failure,
              exists(select 1 from candidates where binding_id=$3 and project_id=$5
                and value_state='present' and source_ref <> 'canonical-binding-identity') as source_present
     )
     select checks.*, peer.* from checks
       left join candidates peer on checks.failure is null and checks.source_present
         and peer.binding_id <> $3
         and ($4::text[] is null or peer.project_id = any($4::text[]))
         and peer.value_state = 'present' and peer.source_ref <> 'canonical-binding-identity'
     order by peer.project_name, peer.project_id, peer.binding_id`,
    [input.organizationId, [sourceRow.definition_id], input.bindingId, input.visibleProjectIds ?? null, input.projectId],
  );
  const first = result.rows[0]!;
  if (first.failure) throw new ApiError("CONFLICT", "Current configuration evidence is unavailable.", { reason: first.failure });
  if (!first.source_present) return null;
  if (!first.binding_id) return [];
  return result.rows.map(({ failure: _failure, source_present: _present, ...peer }) => peer);
}
