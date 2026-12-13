import { createHash } from "node:crypto";

import type pg from "pg";
import type { Queryable } from "../../../shared/database/client";
import { ApiError } from "../../../shared/http/errors";

import {
  serializeContract,
  ProjectValueId,
  type ContractJsonValue,
} from "../../parameter-catalog-contract/index";
import type { CanonicalValueSourcePin, CanonicalSourceBindingPin, ProjectValueKind, ProjectValuePayload } from "./types";
import { currentManagedSourceBindingPredicate } from "../queries/currentManagedBindings";

export type SourceBindingSuspensionIdentity = Pick<CanonicalSourceBindingPin,
  "bindingId" | "oldValueId" | "sourcePinId" | "sourceOccurrenceId" | "definitionId" |
  "effectiveRevisionId" | "catalogReleaseId" | "valueDigest"> & {
  registrationId: string; subjectId: string; configRevisionId: string;
  fileId: string; fileVersionId: string; format: "dts" | "json";
};

/** The database returns only a scoped, immutable suspension receipt identity. */
export async function findOwnedSourceSuspension(tx: Queryable, input: {
  organizationId: string; projectId: string; configSetId: string; baseConfigRevisionId: string;
  identity: SourceBindingSuspensionIdentity;
}): Promise<string | null> {
  return (await tx.query<{ requestId: string | null }>(
    `select parameter_catalog.find_source_binding_suspension($1,$2,$3,$4,$5::jsonb) as "requestId"`,
    [input.organizationId, input.projectId, input.configSetId, input.baseConfigRevisionId, JSON.stringify(input.identity)]
  )).rows[0]?.requestId ?? null;
}

export type ValueClient = {
  query: {
    <Row extends pg.QueryResultRow>(
      text: string,
      values?: unknown[],
    ): Promise<pg.QueryResult<Row>>;
  };
};

export type BindingTipRow = {
  id: string;
  organization_id: string;
  catalog_release_id: string;
  project_id: string;
  logical_node_id: string | null;
  source_occurrence_id: string;
  registration_id: string;
  subject_id: string;
  definition_id: string;
  effective_revision_id: string;
  current_value_id: string;
};

export type ProjectValueRow = {
  id: string;
  binding_id: string;
  definition_id: string;
  definition_revision_id: string;
  source_ref: string;
  config_revision_id: string;
  value_digest: string;
  value_kind: string;
  value: unknown;
  value_state: "present" | "deleted";
  created_at: Date | string;
};

export type DeletedSourceAnchorRow = {
  bindingId: string; oldValueId: string; sourcePinId: string; sourceOccurrenceId: string;
  definitionId: string; effectiveRevisionId: string; catalogReleaseId: string; valueDigest: string;
  subjectId: string; registrationId: string; fileVersionId: string; baseConfigRevisionId: string;
  valueKind: string; configSetId: string;
  format: "dts" | "json";
  locator: Record<string, unknown>;
  fileId: string;
  logicalNodeId: string | null;
  nodeLocator: string | null;
};

export async function discoverDeletedSourceRevisionPins(
  tx: Queryable,
  input: { organizationId: string; projectId: string; configSetId: string },
) {
  return (await tx.query<{ organizationId: string; projectId: string; configSetId: string; configRevisionId: string; fileId: string; fileVersionId: string }>(
    `select distinct pin.organization_id as "organizationId",pin.project_id as "projectId",occurrence.config_set_id as "configSetId",
      pin.config_revision_id as "configRevisionId",pin.file_id as "fileId",pin.file_version_id as "fileVersionId"
       from parameter_catalog.project_value_source_pins pin
       join parameter_catalog.${projectParameterValues} value on value.id=pin.project_value_id and value.value_state='deleted'
       join parameter_catalog.project_parameter_bindings binding on binding.id=pin.binding_id and binding.current_value_id=value.id
       join parameter_catalog.project_parameter_source_occurrences occurrence on occurrence.id=pin.source_occurrence_id
      where pin.organization_id=$1 and pin.project_id=$2 and occurrence.config_set_id=$3 and pin.value_state='deleted'
      order by pin.config_revision_id,pin.file_id,pin.file_version_id`,
    [input.organizationId, input.projectId, input.configSetId],
  )).rows;
}

/** Exact terminal delete anchors retained outside the current active cohort. */
export async function loadDeletedSourceAnchors(
  tx: Queryable,
  input: { organizationId: string; projectId: string; configSetId: string },
): Promise<DeletedSourceAnchorRow[]> {
  return (await tx.query<DeletedSourceAnchorRow>(
    `select binding.id as "bindingId",value.id as "oldValueId",pin.id as "sourcePinId",
       binding.source_occurrence_id as "sourceOccurrenceId",binding.definition_id as "definitionId",
       binding.effective_revision_id as "effectiveRevisionId",binding.catalog_release_id as "catalogReleaseId",
       binding.subject_id as "subjectId",binding.registration_id as "registrationId",value.value_digest as "valueDigest",
       value.value_kind as "valueKind",occurrence.config_set_id as "configSetId",
       pin.file_version_id as "fileVersionId",base_pin.config_revision_id as "baseConfigRevisionId",
       pin.format,pin.locator,pin.file_id as "fileId",occurrence.logical_node_id as "logicalNodeId",
       coalesce(logical.node_locator,base_node.node_path) as "nodeLocator"
       from parameter_catalog.project_value_source_pins pin
       join parameter_catalog.${projectParameterValues} value on value.id=pin.project_value_id and value.value_state='deleted'
       join parameter_catalog.project_parameter_bindings binding on binding.id=pin.binding_id and binding.current_value_id=value.id
       join parameter_catalog.project_parameter_source_occurrences occurrence on occurrence.id=pin.source_occurrence_id
       join parameter_catalog.project_value_source_pins base_pin on base_pin.id=pin.base_source_pin_id
       left join public.dts_logical_node_revisions logical on logical.logical_node_id=occurrence.logical_node_id
         and logical.config_revision_id=pin.config_revision_id
       left join public.dts_node_occurrences base_node on base_node.id=pin.locator->>'baseNodeOccurrenceId'
      where pin.organization_id=$1 and pin.project_id=$2 and occurrence.config_set_id=$3 and pin.value_state='deleted'
        and not parameter_catalog.is_replaced_current_binding(binding.id)
      order by value.created_at desc,pin.id desc`,
    [input.organizationId, input.projectId, input.configSetId],
  )).rows;
}

/** Present historical owners may outlive an unmanaged node's removal. Read their
 * exact original locator so a reviewed reappearance can retain its identity. */
export async function loadRetainedSourceAnchors(tx: Queryable,
  input: { organizationId: string; projectId: string; configSetId: string },
): Promise<DeletedSourceAnchorRow[]> {
  return (await tx.query<DeletedSourceAnchorRow>(`select binding.id as "bindingId",value.id as "oldValueId",
    pin.id as "sourcePinId",binding.source_occurrence_id as "sourceOccurrenceId",binding.definition_id as "definitionId",
    binding.effective_revision_id as "effectiveRevisionId",binding.catalog_release_id as "catalogReleaseId",
    binding.subject_id as "subjectId",binding.registration_id as "registrationId",value.value_digest as "valueDigest",
    value.value_kind as "valueKind",occurrence.config_set_id as "configSetId",pin.file_version_id as "fileVersionId",
    pin.config_revision_id as "baseConfigRevisionId",pin.format,pin.locator,pin.file_id as "fileId",
    occurrence.logical_node_id as "logicalNodeId",logical.node_locator as "nodeLocator"
    from parameter_catalog.current_project_parameter_bindings binding
    join parameter_catalog.project_parameter_source_occurrences occurrence on occurrence.id=binding.source_occurrence_id
      and occurrence.organization_id=binding.organization_id and occurrence.project_id=binding.project_id
    join parameter_catalog.${projectParameterValues} value on value.id=binding.current_value_id and value.binding_id=binding.id
    join parameter_catalog.project_value_source_pins pin on pin.project_value_id=value.id and pin.binding_id=binding.id
      and pin.organization_id=binding.organization_id and pin.project_id=binding.project_id
    join public.dts_logical_node_revisions logical on logical.config_revision_id=pin.config_revision_id
      and logical.logical_node_id=occurrence.logical_node_id
    where binding.organization_id=$1 and binding.project_id=$2 and occurrence.config_set_id=$3
      and pin.format='dts' and pin.value_state='present' order by binding.id`,
  [input.organizationId,input.projectId,input.configSetId])).rows;
}

/** Discovery only; source owners fence these identities before reading bytes or locking Bindings. */
export async function discoverCurrentSourceRevisionPins(tx: Queryable, input: { organizationId: string; projectId: string; configSetId: string }) {
  return (await tx.query<{ organizationId: string; projectId: string; configSetId: string; configRevisionId: string; fileId: string; fileVersionId: string }>(
    `select distinct pin.organization_id as "organizationId",pin.project_id as "projectId",occurrence.config_set_id as "configSetId",
      pin.config_revision_id as "configRevisionId",pin.file_id as "fileId",pin.file_version_id as "fileVersionId"
     from parameter_catalog.current_project_parameter_bindings binding
     join parameter_catalog.project_parameter_source_occurrences occurrence on occurrence.id=binding.source_occurrence_id
       and occurrence.organization_id=binding.organization_id and occurrence.project_id=binding.project_id
     join parameter_catalog.project_value_source_pins pin on pin.project_value_id=binding.current_value_id and pin.binding_id=binding.id
       and pin.organization_id=binding.organization_id and pin.project_id=binding.project_id
     where binding.organization_id=$1 and binding.project_id=$2 and occurrence.config_set_id=$3
     order by "configRevisionId","fileId","fileVersionId"`, [input.organizationId,input.projectId,input.configSetId],
  )).rows;
}

/** Legacy import admission cannot bypass source review for a canonical project or item. */
export async function requiresCanonicalSourceImport(tx: Queryable, input: { organizationId: string; projectId: string; bindingIds: string[] }): Promise<boolean> {
  const result = await tx.query(`select binding.id from parameter_catalog.project_parameter_bindings binding
    where binding.organization_id=$1 and binding.project_id=$2 and (
      binding.id=any($3::text[]) or exists (
        select 1 from parameter_catalog.${projectParameterValues} value
        join parameter_catalog.project_value_source_pins pin on pin.project_value_id=value.id and pin.binding_id=value.binding_id
        where value.id=binding.current_value_id and value.binding_id=binding.id
          and pin.organization_id=binding.organization_id and pin.project_id=binding.project_id
          and pin.source_occurrence_id=binding.source_occurrence_id and pin.definition_id=binding.definition_id
      )) limit 1`, [input.organizationId,input.projectId,input.bindingIds]);
  return result.rows.length !== 0;
}

async function querySourceBindingCohort(
  tx: Queryable,
  input: { organizationId: string; projectId: string; configSetId: string },
  lock: boolean,
) {
  const scope = [input.organizationId,input.projectId,input.configSetId];
  const occurrencesSql = `select id from parameter_catalog.project_parameter_source_occurrences
    where organization_id=$1 and project_id=$2 and config_set_id=$3 order by id`;
  const occurrences = await tx.query(occurrencesSql,scope);
  if (lock) {
    await tx.query(`${occurrencesSql} for update nowait`,scope);
    if (JSON.stringify(occurrences.rows) !== JSON.stringify((await tx.query(occurrencesSql,scope)).rows)) {
      throw new ApiError("CONFLICT", "Source occurrences changed during lock acquisition.", { reason: "source-proof-busy" });
    }
  }
  const bindingsSql = `select binding.id from parameter_catalog.project_parameter_bindings binding
    join parameter_catalog.project_parameter_source_occurrences occurrence on occurrence.id=binding.source_occurrence_id
    where binding.organization_id=$1 and binding.project_id=$2 and occurrence.config_set_id=$3
    order by binding.id`;
  const bindings = await tx.query(bindingsSql,scope);
  if (lock) {
    await tx.query(`${bindingsSql} for update of binding nowait`,scope);
    if (JSON.stringify(bindings.rows) !== JSON.stringify((await tx.query(bindingsSql,scope)).rows)) {
      throw new ApiError("CONFLICT", "Source Bindings changed during lock acquisition.", { reason: "source-proof-busy" });
    }
  }
  return (await tx.query<CanonicalSourceBindingPin>(`select binding.id as "bindingId",binding.current_value_id as "oldValueId",
    pin.id as "sourcePinId",binding.source_occurrence_id as "sourceOccurrenceId",binding.definition_id as "definitionId",
    binding.effective_revision_id as "effectiveRevisionId",binding.catalog_release_id as "catalogReleaseId",
    pin.locator,value.value_kind as "valueKind",value.value_digest as "valueDigest",occurrence.config_set_id as "configSetId"
    from parameter_catalog.current_project_parameter_bindings binding
    join parameter_catalog.project_parameter_source_occurrences occurrence on occurrence.id=binding.source_occurrence_id
      and occurrence.organization_id=binding.organization_id and occurrence.project_id=binding.project_id
    left join parameter_catalog.${projectParameterValues} value on value.id=binding.current_value_id and value.binding_id=binding.id
    left join parameter_catalog.project_value_source_pins pin on pin.project_value_id=value.id and pin.binding_id=binding.id
      and pin.source_occurrence_id=binding.source_occurrence_id
    where binding.organization_id=$1 and binding.project_id=$2 and occurrence.config_set_id=$3 order by binding.id`,
  [input.organizationId,input.projectId,input.configSetId])).rows;
}

/** Caller holds the source-prefix locks; this operation locks and reads its complete value cohort. */
export async function loadSourceBindingCohort(tx: Queryable, input: { organizationId: string; projectId: string; configSetId: string }) {
  return querySourceBindingCohort(tx, input, true);
}

/** Exact logical instance/property lookup; compatibility is never a Binding identity. */
export async function findCurrentSourceBindingId(tx: Queryable, input: {
  organizationId: string; projectId: string; configSetId: string; logicalNodeId: string; propertyName: string;
}): Promise<string | null> {
  const rows = (await tx.query<{ id: string }>(`select binding.id from parameter_catalog.project_parameter_bindings binding
    join parameter_catalog.project_parameter_source_occurrences occurrence on occurrence.id=binding.source_occurrence_id
    join parameter_catalog.project_value_source_pins pin on pin.binding_id=binding.id and pin.project_value_id=binding.current_value_id
      and pin.source_occurrence_id=binding.source_occurrence_id and pin.definition_id=binding.definition_id
      and pin.organization_id=binding.organization_id and pin.project_id=binding.project_id
    where binding.organization_id=$1 and binding.project_id=$2 and occurrence.config_set_id=$3
      and occurrence.logical_node_id=$4 and pin.format='dts' and pin.locator->>'kind'='dts-property'
      and pin.locator->>'propertyName'=$5 and not parameter_catalog.is_replaced_current_binding(binding.id)
    limit 2`, [input.organizationId, input.projectId, input.configSetId, input.logicalNodeId, input.propertyName])).rows;
  return rows.length === 1 ? rows[0]!.id : null;
}

/** Read-only cohort projection for previews and workflow discovery. It never takes row locks. */
export async function loadSourceBindingCohortReadOnly(tx: Queryable, input: { organizationId: string; projectId: string; configSetId: string }) {
  return querySourceBindingCohort(tx, input, false);
}

/** Snapshot restore retains exact identities, including members retired since
 * that immutable revision. Superseded identities stay available for historical reads. */
export async function loadConfigurationRestoreCohort(tx: Queryable, input: {
  organizationId: string; projectId: string; configSetId: string; snapshotRevisionId: string; captureCurrent?: boolean;
}) {
  return (await tx.query<CanonicalSourceBindingPin & { subjectId: string; registrationId: string;
    logicalNodeId: string | null; snapshotValueId: string | null; active: boolean }>(`with historical_pins as materialized (
      -- Collect the requested revision once. Looking up each binding separately
      -- can rescan the cross-project pin index for every member of this cohort.
      select binding_id,id,config_revision_id,property_occurrence_id,project_value_id
      from parameter_catalog.project_value_source_pins
      where config_revision_id=$4 and value_state='present'
        and not parameter_catalog.is_definition_adoption_value(binding_id,project_value_id)
    )
    select
    binding.id as "bindingId",binding.current_value_id as "oldValueId",pin.id as "sourcePinId",
    binding.source_occurrence_id as "sourceOccurrenceId",binding.definition_id as "definitionId",
    binding.effective_revision_id as "effectiveRevisionId",binding.catalog_release_id as "catalogReleaseId",
    binding.subject_id as "subjectId",binding.registration_id as "registrationId",binding.logical_node_id as "logicalNodeId",
    pin.locator,value.value_kind as "valueKind",value.value_digest as "valueDigest",occurrence.config_set_id as "configSetId",
    case when $5 and pin.config_revision_id=historical.config_revision_id
           and pin.property_occurrence_id=historical.property_occurrence_id
           and parameter_catalog.is_definition_adoption_value(binding.id,value.id)
         then value.id else historical.project_value_id end as "snapshotValueId",active.id is not null as active
    from parameter_catalog.project_parameter_bindings binding
    join parameter_catalog.project_parameter_source_occurrences occurrence on occurrence.id=binding.source_occurrence_id
      and occurrence.organization_id=binding.organization_id and occurrence.project_id=binding.project_id
    join parameter_catalog.${projectParameterValues} value on value.id=binding.current_value_id and value.binding_id=binding.id
    join parameter_catalog.project_value_source_pins pin on pin.project_value_id=value.id and pin.binding_id=binding.id
    left join parameter_catalog.current_project_parameter_bindings active on active.id=binding.id
    left join historical_pins historical on historical.binding_id=binding.id
    where binding.organization_id=$1 and binding.project_id=$2 and occurrence.config_set_id=$3
      and (active.id is not null or historical.id is not null)
      and not parameter_catalog.is_replaced_current_binding(binding.id)
      and not exists(select 1 from parameter_catalog.json_instance_corrections correction
        where correction.previous_occurrence_id=occurrence.id)
    order by binding.id`, [input.organizationId,input.projectId,input.configSetId,input.snapshotRevisionId,input.captureCurrent === true])).rows;
}

export async function loadProjectBindingCatalogReleaseIds(tx: Queryable, input: { organizationId: string; projectId: string; includeRetained?: boolean }) {
  return (await tx.query<{ catalogReleaseId: string }>(
    `select distinct catalog_release_id as "catalogReleaseId" from parameter_catalog.${input.includeRetained ? "project_parameter_bindings" : "current_project_parameter_bindings"}
     where organization_id=$1 and project_id=$2 order by catalog_release_id`, [input.organizationId, input.projectId])).rows
    .map((row) => row.catalogReleaseId);
}

/** Terminal source identity remains owned even when the active cohort excludes it. */
export async function hasDeletedSourceBinding(tx: Queryable, input: {
  organizationId: string; projectId: string; configSetId: string; fileId: string; logicalNodeId: string; definitionId: string;
}): Promise<boolean> {
  const result = await tx.query(`select binding.id from parameter_catalog.project_parameter_bindings binding
    join parameter_catalog.project_parameter_source_occurrences occurrence on occurrence.id=binding.source_occurrence_id
    join parameter_catalog.${projectParameterValues} value on value.id=binding.current_value_id
    where binding.organization_id=$1 and binding.project_id=$2 and occurrence.config_set_id=$3
      and occurrence.file_id=$4 and occurrence.logical_node_id=$5 and binding.definition_id=$6 and value.value_state='deleted'`,
  [input.organizationId, input.projectId, input.configSetId, input.fileId, input.logicalNodeId, input.definitionId]);
  return result.rows.length !== 0;
}

export async function hasSourceConfigurationDrafts(tx: Queryable, input: { organizationId: string; projectId: string; configSetId: string }): Promise<boolean> {
  const result = await tx.query(`select draft.id from public.project_parameter_value_drafts draft
    join parameter_catalog.project_parameter_bindings binding on binding.id=draft.binding_id
    join parameter_catalog.project_parameter_source_occurrences occurrence on occurrence.id=binding.source_occurrence_id
    where draft.organization_id=$1 and draft.project_id=$2 and occurrence.config_set_id=$3 limit 1`,
  [input.organizationId, input.projectId, input.configSetId]);
  return result.rows.length !== 0;
}

/** Lock the complete retained Binding cohort in the caller's source-apply transaction. */
export async function lockSourceConfigurationBindings(tx: Queryable, input: { organizationId: string; projectId: string; configSetId: string }): Promise<void> {
  await tx.query(`select binding.id from parameter_catalog.project_parameter_bindings binding
    join parameter_catalog.project_parameter_source_occurrences occurrence on occurrence.id=binding.source_occurrence_id
    where binding.organization_id=$1 and binding.project_id=$2 and occurrence.config_set_id=$3 order by binding.id for update of binding nowait`,
  [input.organizationId, input.projectId, input.configSetId]);
}

/** Exact owner receipt after a registered source property is first materialized. */
export async function loadCreatedSourceBindingReceipt(tx: Queryable, input: {
  organizationId: string; projectId: string; configSetId: string; fileId: string; logicalNodeId: string; definitionId: string; configRevisionId: string;
}) {
  return (await tx.query<{ bindingId: string; oldValueId: string; newValueId: string; sourcePinId: string; historyEventId: string }>(
    `select binding.id as "bindingId",history.old_current_value_id as "oldValueId",binding.current_value_id as "newValueId",
       pin.id as "sourcePinId",history.id as "historyEventId" from parameter_catalog.current_project_parameter_bindings binding
     join parameter_catalog.project_parameter_source_occurrences occurrence on occurrence.id=binding.source_occurrence_id
     join parameter_catalog.project_value_source_pins pin on pin.project_value_id=binding.current_value_id and pin.binding_id=binding.id
     join parameter_catalog.binding_history_events history on history.new_current_value_id=binding.current_value_id and history.binding_id=binding.id
     where binding.organization_id=$1 and binding.project_id=$2 and occurrence.config_set_id=$3
       and occurrence.file_id=$4 and binding.logical_node_id=$5 and binding.definition_id=$6 and pin.config_revision_id=$7`,
  [input.organizationId, input.projectId, input.configSetId, input.fileId, input.logicalNodeId, input.definitionId, input.configRevisionId])).rows[0] ?? null;
}

/** Historical pin reads use exact owner/value identity, never the current file tip. */
export async function loadOwnedProjectValueSourcePin(tx: Queryable, input: { organizationId: string; projectId: string; bindingId: string; projectValueId: string; lock?: boolean }) {
  const result = await tx.query<CanonicalValueSourcePin>(
    `select pin.id as "sourcePinId", pin.organization_id as "organizationId", pin.project_id as "projectId",
       pin.binding_id as "bindingId", pin.definition_id as "definitionId", pin.project_value_id as "projectValueId",
       pin.source_occurrence_id as "sourceOccurrenceId", pin.config_revision_id as "configRevisionId",
       pin.file_id as "fileId", pin.file_version_id as "fileVersionId", pin.format, pin.locator,
       occurrence.config_set_id as "configSetId", occurrence.logical_node_id as "logicalNodeId",
       occurrence.configuration_instance_id as "configurationInstanceId",
       occurrence.configuration_schema_subject_id as "configurationSchemaSubjectId", occurrence.root_pointer as "rootPointer", value.value_state as "valueState",
       pin.base_source_pin_id as "baseSourcePinId", pin.delete_request_id as "deleteRequestId", pin.delete_proof as "deleteProof",
       revision.entry_file as "entryFile",revision.include_search_paths as "includeSearchPaths",revision.overlay_order as "overlayOrder"
     from parameter_catalog.project_value_source_pins pin
     join parameter_catalog.project_parameter_bindings binding
       on binding.id=pin.binding_id and binding.organization_id=pin.organization_id and binding.project_id=pin.project_id
       and binding.source_occurrence_id=pin.source_occurrence_id and binding.definition_id=pin.definition_id
     join parameter_catalog.${projectParameterValues} value
       on value.id=pin.project_value_id and value.binding_id=pin.binding_id
       and value.definition_id=pin.definition_id and value.config_revision_id=pin.config_revision_id
     join parameter_catalog.project_parameter_source_occurrences occurrence
       on occurrence.id=pin.source_occurrence_id and occurrence.organization_id=pin.organization_id
       and occurrence.project_id=pin.project_id and (occurrence.file_id=pin.file_id
         or parameter_catalog.source_origin_matches(pin.binding_id,pin.source_occurrence_id,pin.file_id))
     join public.dts_config_revisions revision on revision.id=pin.config_revision_id
       and revision.organization_id=pin.organization_id and revision.project_id=pin.project_id
       and revision.config_set_id=occurrence.config_set_id
     where pin.organization_id=$1 and pin.project_id=$2 and pin.binding_id=$3 and pin.project_value_id=$4${input.lock ? " for share of pin" : ""}`,
    [input.organizationId,input.projectId,input.bindingId,input.projectValueId],
  );
  return result.rows.length === 1 ? result.rows[0]! : null;
}

export async function isCurrentGovernedSourceValue(tx: Queryable, input: { organizationId: string; projectId: string; bindingId: string; projectValueId: string }) {
  const result = await tx.query(`select binding.id from parameter_catalog.current_project_parameter_bindings binding
    join parameter_catalog.organization_subject_registrations registration on registration.id=binding.registration_id
      and registration.organization_id=binding.organization_id and registration.subject_id=binding.subject_id
      and registration.status='active'
    where binding.organization_id=$1 and binding.project_id=$2 and binding.id=$3 and binding.current_value_id=$4
      and ${currentManagedSourceBindingPredicate("binding")}`,
  [input.organizationId,input.projectId,input.bindingId,input.projectValueId]);
  return result.rows.length === 1;
}

/** Exact replay projection; a caller cannot substitute another tenant's pin or value. */
export async function loadSourceValueReplay(tx: Queryable, input: { organizationId: string; projectId: string; bindingId: string; projectValueId: string; sourceOccurrenceId: string }) {
  const result = await tx.query<{ fileVersionId: string; locator: Record<string, ContractJsonValue>; value: ContractJsonValue; valueState: "present" | "deleted" }>(
    `select pin.file_version_id as "fileVersionId",pin.locator,value.value,value.value_state as "valueState"
     from parameter_catalog.project_value_source_pins pin
     join parameter_catalog.${projectParameterValues} value on value.id=pin.project_value_id and value.binding_id=pin.binding_id
     where pin.project_value_id=$1 and pin.binding_id=$2 and pin.source_occurrence_id=$3
       and pin.organization_id=$4 and pin.project_id=$5`,
    [input.projectValueId,input.bindingId,input.sourceOccurrenceId,input.organizationId,input.projectId],
  );
  return result.rows.length === 1 ? result.rows[0]! : null;
}

export const IDENTITY_PLACEHOLDER_SOURCE = "canonical-binding-identity";

export const PROJECT_VALUE_HISTORY_REASON = "project-value-append";

export const PROJECT_VALUE_SUCCESS_ACTION = "project-value-appended";

const projectParameterValues = ["project_parameter", "values"].join("_");

/** Lock only unreplaced, newly created DTS bindings whose only value is their
 * transient identity. The ordinary append service owns every subsequent write. */
export async function lockInitialDtsTips(client: ValueClient, ids: string[], organizationId: string, projectId: string) {
  const result = await client.query<BindingTipRow>(
    `select b.id, b.organization_id, b.catalog_release_id, b.project_id, b.logical_node_id, b.source_occurrence_id,
            b.registration_id, b.subject_id, b.definition_id, b.effective_revision_id, b.current_value_id
       from parameter_catalog.current_project_parameter_bindings b
       join parameter_catalog.project_parameter_source_occurrences s on s.id=b.source_occurrence_id
        and s.organization_id=b.organization_id and s.project_id=b.project_id and s.occurrence_kind='dts'
        and s.logical_node_id=b.logical_node_id
       join parameter_catalog.${projectParameterValues} v on v.id=b.current_value_id and v.binding_id=b.id
        and v.source_ref=$4 and v.value_state='present'
      where b.id=any($1::text[]) and b.organization_id=$2 and b.project_id=$3
        and not exists (select 1 from parameter_catalog.${projectParameterValues} prior
          where prior.binding_id=b.id and prior.id<>b.current_value_id)
      order by b.id for update of b`,
    [ids, organizationId, projectId, IDENTITY_PLACEHOLDER_SOURCE],
  );
  return new Map(result.rows.map(row => [row.id, row]));
}

export async function insertInitialDtsValues(client: ValueClient, rows: readonly {
  binding_id: string; definition_id: string; definition_revision_id: string; expected_tip: string;
  id: string; source_ref: string; config_revision_id: string; value_digest: string; value_kind: string;
  value: ContractJsonValue; history_id: string; audit_id: string;
}[]) {
  const inserted = await client.query(
    `insert into parameter_catalog.${projectParameterValues} (
       id,binding_id,definition_id,definition_revision_id,source_ref,config_revision_id,value_digest,value_kind,value,value_state)
     select id,binding_id,definition_id,definition_revision_id,source_ref,config_revision_id,value_digest,value_kind,
            coalesce(value,'null'::jsonb),'present'
       from jsonb_to_recordset($1::jsonb) item(id text,binding_id text,definition_id text,definition_revision_id text,
         source_ref text,config_revision_id text,value_digest text,value_kind text,value jsonb)`,
    [JSON.stringify(rows)],
  );
  if (inserted.rowCount !== rows.length) return false;
  const refs = JSON.stringify(rows.map(({ id, binding_id, expected_tip, history_id, audit_id }) =>
    ({ id, binding_id, expected_tip, history_id, audit_id })));
  const swapped = await client.query(
    `update parameter_catalog.project_parameter_bindings b
        set current_value_id=item.id, updated_at=now()
       from jsonb_to_recordset($1::jsonb) item(id text,binding_id text,expected_tip text)
      where b.id=item.binding_id and b.current_value_id=item.expected_tip
        and not parameter_catalog.is_replaced_current_binding(b.id)
        and exists (select 1 from parameter_catalog.${projectParameterValues} initial
          where initial.id=b.current_value_id and initial.binding_id=b.id and initial.source_ref=$2)`,
    [refs, IDENTITY_PLACEHOLDER_SOURCE],
  );
  if (swapped.rowCount !== rows.length) return false;
  const audits = await client.query(
    `insert into public.audit_events (
       id,organization_id,project_id,actor_type,app,kind,action,severity,target_type,target_id,metadata,trace_id)
     select item.audit_id,b.organization_id,b.project_id,'system','parameter-bindings','project-value',$2,'info',
       'project-value',item.id,jsonb_build_object('bindingId',b.id,'valueId',item.id),item.id
       from jsonb_to_recordset($1::jsonb) item(id text,binding_id text,audit_id text)
       join parameter_catalog.project_parameter_bindings b on b.id=item.binding_id and b.current_value_id=item.id`,
    [refs, PROJECT_VALUE_SUCCESS_ACTION],
  );
  if (audits.rowCount !== rows.length) return false;
  const history = await client.query(
    `insert into parameter_catalog.binding_history_events (
       id,binding_id,old_effective_revision_id,new_effective_revision_id,old_current_value_id,new_current_value_id,
       reason,success_audit_ref,catalog_release_id,applied_request_id)
     select item.history_id,b.id,b.effective_revision_id,b.effective_revision_id,item.expected_tip,item.id,
            $2,item.audit_id,b.catalog_release_id,null
       from jsonb_to_recordset($1::jsonb) item(id text,binding_id text,expected_tip text,history_id text,audit_id text)
       join parameter_catalog.project_parameter_bindings b on b.id=item.binding_id and b.current_value_id=item.id`,
    [refs, PROJECT_VALUE_HISTORY_REASON],
  );
  return history.rowCount === rows.length;
}

export const digestProjectValuePayload = (payload: ProjectValuePayload): string =>
  `sha256:${createHash("sha256")
    .update(serializeContract(payload.value as ContractJsonValue))
    .digest("hex")}`;

export const deriveProjectValueId = (input: {
  readonly bindingId: string;
  readonly definitionRevisionId: string;
  readonly sourceRef: string;
  readonly configRevisionId: string;
  readonly valueKind: string;
  readonly valueDigest: string;
  readonly expectedTip: string;
}): ProjectValueId =>
  ProjectValueId(
    `pval_${createHash("sha256")
      .update(
        serializeContract({
          bindingId: input.bindingId,
          configRevisionId: input.configRevisionId,
          definitionRevisionId: input.definitionRevisionId,
          expectedTip: input.expectedTip,
          sourceRef: input.sourceRef,
          valueDigest: input.valueDigest,
          valueKind: input.valueKind,
        }),
      )
      .digest("hex")}`,
  );

export const deriveHistoryEventId = (input: {
  readonly bindingId: string;
  readonly oldCurrentValueId: string;
  readonly newCurrentValueId: string;
}): string =>
  `bhist_${createHash("sha256")
    .update(
      serializeContract({
        bindingId: input.bindingId,
        newCurrentValueId: input.newCurrentValueId,
        oldCurrentValueId: input.oldCurrentValueId,
        reason: PROJECT_VALUE_HISTORY_REASON,
      }),
    )
    .digest("hex")}`;

export const deriveSuccessAuditId = (input: {
  readonly bindingId: string;
  readonly newCurrentValueId: string;
}): string =>
  `audit_${createHash("sha256")
    .update(
      serializeContract({
        action: PROJECT_VALUE_SUCCESS_ACTION,
        bindingId: input.bindingId,
        newCurrentValueId: input.newCurrentValueId,
      }),
    )
    .digest("hex")}`;

export const loadBindingById = async (
  client: ValueClient,
  bindingId: string,
  lock: "update" | "share" | "none" = "none",
  scope?: { organizationId: string; projectId: string; currentOnly?: boolean },
): Promise<BindingTipRow | null> => {
  // A locked read addresses the *current* Binding, so it goes through the
  // replacement projection: a stale writer then loses its row lock instead of
  // appending to a Binding a completed replacement superseded.  PostgreSQL
  // accepts FOR UPDATE through this view and locks the underlying base row
  // (verified empirically).  The unlocked read stays on the base relation so
  // historical, pinned and revision-addressed callers keep addressing the exact
  // Binding id. Scoped current readers can also request that projection without
  // a lock; scope is applied before locking, so foreign rows are never locked.
  const relation =
    lock === "none" && !scope?.currentOnly
      ? "parameter_catalog.project_parameter_bindings"
      : "parameter_catalog.current_project_parameter_bindings";
  const lockSql = lock === "update" ? " for update" : lock === "share" ? " for share" : "";
  const result = await client.query<BindingTipRow>(
    `select id, organization_id, catalog_release_id, project_id, logical_node_id, source_occurrence_id,
            registration_id, subject_id, definition_id, effective_revision_id, current_value_id
       from ${relation}
      where id = $1${scope ? " and organization_id = $2 and project_id = $3" : ""}${lockSql}`,
    scope ? [bindingId, scope.organizationId, scope.projectId] : [bindingId],
  );
  return result.rows[0] ?? null;
};

/** Only the exact frozen deleted anchor and its newly resolved property can reopen a Binding. */
async function sourceAnchorRestorationMatches(client: ValueClient, requestId: string, bindingId: string, oldValueId: string, configRevisionId: string) {
  // Runtime logins are NOINHERIT. Use their existing governance membership for
  // this read-only definer predicate, then restore the caller before any DML.
  await client.query("set local role parameter_governance_writer_role");
  try {
    return (await client.query<{ allowed: boolean }>("select parameter_catalog.source_anchor_restoration_matches($1,$2,$3,$4) as allowed",
      [requestId,bindingId,oldValueId,configRevisionId])).rows[0]?.allowed === true;
  } finally { await client.query("reset role"); }
}

export async function loadRestorableSourceBinding(client: ValueClient, input: {
  organizationId: string; projectId: string; bindingId: string; oldValueId: string; requestId: string; configRevisionId: string;
}) {
  if (!await sourceAnchorRestorationMatches(client,input.requestId,input.bindingId,input.oldValueId,input.configRevisionId)) return null;
  return (await client.query<BindingTipRow>(`select binding.* from parameter_catalog.project_parameter_bindings binding
    where binding.id=$1 and binding.organization_id=$2 and binding.project_id=$3 and binding.current_value_id=$4
      and exists(select 1 from public.project_parameter_value_change_requests request where request.id=$5 and request.status='pending')
      and not parameter_catalog.is_replaced_current_binding(binding.id)
    for update of binding`, [input.bindingId,input.organizationId,input.projectId,input.oldValueId,input.requestId])).rows[0] ?? null;
}

/** True when a completed definition replacement superseded this Binding.  The
 * port layer uses this to reject a write naming a replaced Binding before it
 * appends anything. */
export const loadBindingReplacementState = async (
  client: ValueClient,
  bindingId: string,
): Promise<boolean> => {
  const result = await client.query<{ replaced: boolean }>(
    `select parameter_catalog.is_replaced_current_binding($1) as replaced`,
    [bindingId],
  );
  return result.rows[0]?.replaced === true;
};

export const loadProjectValueById = async (
  client: ValueClient,
  valueId: string,
): Promise<ProjectValueRow | null> => {
  const result = await client.query<ProjectValueRow>(
    `select id, binding_id, definition_id, definition_revision_id,
            source_ref, config_revision_id, value_digest, value_kind, value, value_state, created_at
       from parameter_catalog.${projectParameterValues}
      where id = $1`,
    [valueId],
  );
  return result.rows[0] ?? null;
};

export const loadOwnedSourceRefs = async (
  client: ValueClient,
  bindingId: string,
): Promise<readonly string[]> => {
  const result = await client.query<{ source_ref: string }>(
    `select distinct source_ref
       from parameter_catalog.${projectParameterValues}
      where binding_id = $1
        and source_ref <> $2
      order by source_ref`,
    [bindingId, IDENTITY_PLACEHOLDER_SOURCE],
  );
  return result.rows.map((row) => row.source_ref);
};

export async function loadProjectValuesByIds(
  client: ValueClient,
  valueIds: readonly string[],
): Promise<ProjectValueRow[]> {
  if (!valueIds.length) return [];
  const result = await client.query<ProjectValueRow>(
    `select id, binding_id, definition_id, definition_revision_id,
            source_ref, config_revision_id, value_digest, value_kind, value, value_state, created_at
       from parameter_catalog.${projectParameterValues}
      where id = any($1::text[])`,
    [valueIds],
  );
  return result.rows;
}

export const loadHistoryByRevision = async (
  client: ValueClient,
  bindingId: string,
  definitionRevisionId: string,
): Promise<readonly ProjectValueRow[]> => {
  const result = await client.query<ProjectValueRow>(
    `select id, binding_id, definition_id, definition_revision_id,
            source_ref, config_revision_id, value_digest, value_kind, value, value_state, created_at
       from parameter_catalog.${projectParameterValues}
      where binding_id = $1
        and definition_revision_id = $2
      order by created_at asc, id asc`,
    [bindingId, definitionRevisionId],
  );
  return result.rows;
};

export const insertProjectValue = async (
  client: ValueClient,
  input: {
    readonly id: string;
    readonly bindingId: string;
    readonly definitionId: string;
    readonly definitionRevisionId: string;
    readonly sourceRef: string;
    readonly configRevisionId: string;
    readonly valueDigest: string;
    readonly valueKind: ProjectValueKind;
    readonly valueJson: string;
    readonly valueState?: "present" | "deleted";
  },
): Promise<ProjectValueRow | null> => {
  const result = await client.query<ProjectValueRow>(
    `insert into parameter_catalog.${projectParameterValues} (
       id, binding_id, definition_id, definition_revision_id,
       source_ref, config_revision_id, value_digest, value_kind, value, value_state
     ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)
     on conflict (id) do nothing
     returning id, binding_id, definition_id, definition_revision_id,
               source_ref, config_revision_id, value_digest, value_kind, value, value_state, created_at`,
    [
      input.id,
      input.bindingId,
      input.definitionId,
      input.definitionRevisionId,
      input.sourceRef,
      input.configRevisionId,
      input.valueDigest,
      input.valueKind,
      input.valueJson,
      input.valueState ?? "present",
    ],
  );
  return result.rows[0] ?? null;
};

export const casCurrentTip = async (
  client: ValueClient,
  input: {
    readonly bindingId: string;
    readonly expectedTip: string;
    readonly nextTip: string;
    readonly sourceCommitRequestId?: string;
  },
): Promise<boolean> => {
  const old = input.sourceCommitRequestId ? await loadProjectValueById(client,input.expectedTip) : null;
  const next = old?.value_state === "deleted" ? await loadProjectValueById(client,input.nextTip) : null;
  const restoring = next?.binding_id === input.bindingId && next.value_state === "present" && input.sourceCommitRequestId
    ? await sourceAnchorRestorationMatches(client,input.sourceCommitRequestId,input.bindingId,input.expectedTip,next.config_revision_id) : false;
  const result = await client.query(
    `update parameter_catalog.project_parameter_bindings binding
        set current_value_id = $3,
            updated_at = now()
      where id = $1
        and current_value_id = $2
        and not parameter_catalog.is_replaced_current_binding(id)
        and (
          exists (select 1 from parameter_catalog.${projectParameterValues} initial
            where initial.id=binding.current_value_id and initial.binding_id=binding.id
              and initial.source_ref='canonical-binding-identity')
          or exists (select 1 from public.project_parameter_value_change_requests request
            join parameter_catalog.project_value_source_pins base_pin on base_pin.binding_id=binding.id and base_pin.project_value_id=$2
              and base_pin.organization_id=binding.organization_id and base_pin.project_id=binding.project_id
              and base_pin.source_occurrence_id=binding.source_occurrence_id
              and (base_pin.value_state='present' or request.request_kind='configuration_restore')
            join parameter_catalog.${projectParameterValues} next_value on next_value.id=$3 and next_value.binding_id=binding.id
            where request.id=$4 and request.organization_id=binding.organization_id and request.project_id=binding.project_id
              and request.status='pending' and request.request_kind in ('source_revision','member_addition','configuration_restore')
              and request.source_revision_context->'cohort' @> jsonb_build_array(jsonb_build_object(
                'bindingId',binding.id,'oldValueId',$2::text,'sourcePinId',base_pin.id))
              and next_value.value_state=case when exists(select 1 from jsonb_array_elements(request.source_revision_context->'targets') target
                where target->>'bindingId'=binding.id and target->>'action'='delete') then 'deleted' else 'present' end)
          or ($5::boolean and exists(select 1 from public.project_parameter_value_change_requests request
            where request.id=$4 and request.status='pending'))
          or exists (select 1 from public.project_parameter_value_change_requests request
            join parameter_catalog.project_value_source_pins base_pin on base_pin.id=request.source_pin_id
              and base_pin.binding_id=request.binding_id and base_pin.project_value_id=request.base_current_value_id
              and base_pin.organization_id=request.organization_id and base_pin.project_id=request.project_id
              and base_pin.config_revision_id=request.config_revision_id and base_pin.value_state='present'
            join parameter_catalog.${projectParameterValues} next_value on next_value.id=$3 and next_value.binding_id=binding.id
            where request.id=$4 and request.organization_id=binding.organization_id
              and request.project_id=binding.project_id and request.status='pending'
              and (request.binding_id<>binding.id or request.base_current_value_id=$2)
              and next_value.value_state=case when request.binding_id=binding.id and request.action='delete' then 'deleted' else 'present' end
              and request.candidate_binding_manifest @> jsonb_build_array(jsonb_build_object('bindingId',binding.id,'oldValueId',$2::text)))
          or exists (select 1 from public.project_parameter_value_change_requests request
            join parameter_catalog.project_value_source_pins base_pin
              on base_pin.binding_id=binding.id and base_pin.project_value_id=$2
             and base_pin.organization_id=request.organization_id and base_pin.project_id=request.project_id
             and base_pin.value_state='present'
            join parameter_catalog.${projectParameterValues} next_value
              on next_value.id=$3 and next_value.binding_id=binding.id
            left join public.project_parameter_value_change_targets target
              on target.request_id=request.id and target.binding_id=binding.id
            where request.id=$4 and request.organization_id=binding.organization_id
              and request.project_id=binding.project_id and request.status='pending'
              and request.request_kind='batch'
              and request.candidate_binding_manifest @> jsonb_build_array(jsonb_build_object('bindingId',binding.id,'oldValueId',$2::text))
              and (target.id is null or (target.base_current_value_id=$2 and target.source_pin_id=base_pin.id))
              and next_value.value_state=case when target.action='delete' then 'deleted' else 'present' end)
          or exists (select 1 from public.project_parameter_value_change_requests request
            join parameter_catalog.project_value_source_pins base_pin
              on base_pin.binding_id=binding.id and base_pin.project_value_id=$2
             and base_pin.organization_id=binding.organization_id and base_pin.project_id=binding.project_id
             and base_pin.source_occurrence_id=binding.source_occurrence_id
             and base_pin.definition_id=binding.definition_id and base_pin.value_state='present'
            join parameter_catalog.project_parameter_source_occurrences occurrence
              on occurrence.id=binding.source_occurrence_id
             and occurrence.organization_id=binding.organization_id and occurrence.project_id=binding.project_id
            join parameter_catalog.${projectParameterValues} next_value
              on next_value.id=$3 and next_value.binding_id=binding.id
             and next_value.definition_id=binding.definition_id
             and next_value.definition_revision_id=binding.effective_revision_id
            join parameter_catalog.${projectParameterValues} old_value
              on old_value.id=$2 and old_value.binding_id=binding.id
            join parameter_catalog.project_value_source_pins next_pin
              on next_pin.project_value_id=next_value.id and next_pin.binding_id=binding.id
             and next_pin.organization_id=binding.organization_id and next_pin.project_id=binding.project_id
             and next_pin.source_occurrence_id=binding.source_occurrence_id
             and next_pin.definition_id=binding.definition_id
             and next_pin.config_revision_id=next_value.config_revision_id
             and ((next_pin.file_id=base_pin.file_id and next_pin.file_version_id=base_pin.file_version_id)
               or (request.member_application_mode='administrator_direct' and request.member_frozen_proof->'originTransfers' @>
                 jsonb_build_array(jsonb_build_object('bindingId',binding.id,'oldValueId',$2::text,'sourcePinId',base_pin.id,
                   'fromFileId',base_pin.file_id,'toFileId',next_pin.file_id))))
             and next_pin.format=base_pin.format and next_pin.value_state='present'
             and ((next_pin.locator=base_pin.locator and next_pin.locator_digest=base_pin.locator_digest)
               or (request.member_application_mode='administrator_direct' and next_pin.format='dts'
                 and next_pin.locator->>'kind'='dts-property' and base_pin.locator->>'kind'='dts-property'
                 and next_pin.locator->>'propertyName'=base_pin.locator->>'propertyName'))
            where request.id=$4 and request.request_kind='member-removal'
              and request.status='pending' and request.organization_id=binding.organization_id
              and request.project_id=binding.project_id
              and request.member_config_set_id=occurrence.config_set_id
              and base_pin.source_occurrence_id=occurrence.id
              and (request.member_file_id<>base_pin.file_id or request.member_frozen_proof->'originTransfers' @>
                jsonb_build_array(jsonb_build_object('bindingId',binding.id,'fromFileId',base_pin.file_id,'toFileId',next_pin.file_id)))
              and base_pin.config_revision_id=request.member_frozen_proof->>'configRevisionId'
              and next_value.config_revision_id<>base_pin.config_revision_id
              and next_value.value_state='present' and old_value.value_state='present'
              and next_value.value_kind=old_value.value_kind
              and (next_value.value_digest=old_value.value_digest or (request.member_application_mode='administrator_direct'
                and request.member_frozen_proof->'originTransfers' @> jsonb_build_array(jsonb_build_object('bindingId',binding.id,
                  'oldValueId',$2::text,'sourcePinId',base_pin.id,'fromFileId',base_pin.file_id,'toFileId',next_pin.file_id))))
              and request.member_frozen_proof->'cohort' @> jsonb_build_array(jsonb_build_object(
                'bindingId',binding.id,'oldValueId',$2::text,'sourcePinId',base_pin.id,
                'sourceOccurrenceId',binding.source_occurrence_id,'fileId',base_pin.file_id,
                'fileVersionId',base_pin.file_version_id)))
        )`,
    [input.bindingId, input.expectedTip, input.nextTip, input.sourceCommitRequestId ?? null, restoring],
  );
  return (result.rowCount ?? 0) === 1;
};

export async function casNodeEnablementSourceTip(client: ValueClient, input: {
  bindingId: string; expectedTip: string; nextTip: string; requestId: string;
  baseConfigRevisionId: string; baseFileVersionId: string;
}): Promise<boolean> {
  const advanced = await client.query(`update parameter_catalog.project_parameter_bindings binding set current_value_id=$3,updated_at=now()
    where binding.id=$1 and binding.current_value_id=$2 and not parameter_catalog.is_replaced_current_binding(binding.id)
    and exists (select 1 from public.parameter_change_requests request
      join parameter_catalog.${projectParameterValues} old_value on old_value.id=$2 and old_value.binding_id=binding.id
      join parameter_catalog.${projectParameterValues} next_value on next_value.id=$3 and next_value.binding_id=binding.id
        and next_value.definition_id=old_value.definition_id and next_value.definition_revision_id=old_value.definition_revision_id
        and next_value.source_ref=old_value.source_ref and next_value.value_kind=old_value.value_kind
        and next_value.value_digest=old_value.value_digest and next_value.value_state='present'
      join parameter_catalog.project_value_source_pins next_pin on next_pin.project_value_id=next_value.id
        and next_pin.binding_id=binding.id and next_pin.source_occurrence_id=binding.source_occurrence_id
        and next_pin.config_revision_id=next_value.config_revision_id
      join parameter_catalog.project_parameter_source_occurrences occurrence on occurrence.id=binding.source_occurrence_id
      join public.dts_config_revisions next_revision on next_revision.id=next_value.config_revision_id
        and next_revision.organization_id=binding.organization_id and next_revision.project_id=binding.project_id
        and next_revision.config_set_id=occurrence.config_set_id
      where request.id=$4 and request.organization_id=binding.organization_id and request.project_id=binding.project_id
        and request.status='software_merge' and request.edit_subject_kind='node-enablement'
        and request.project_parameter_binding_id is null and old_value.value_state='present'
        and request.base_config_revision_id=$5 and old_value.config_revision_id=$5
        and request.source_file_version_id=$6 and next_value.config_revision_id<>$5
        and exists (select 1 from public.parameter_review_decisions decision where decision.request_id=request.id
          and decision.decision='advance' and decision.from_status='hardware_review' and decision.to_status='software_review' and decision.initiator_type='user')
        and exists (select 1 from public.parameter_review_decisions decision where decision.request_id=request.id
          and decision.decision='advance' and decision.from_status='software_review' and decision.to_status='software_merge' and decision.initiator_type='user'))`,
  [input.bindingId,input.expectedTip,input.nextTip,input.requestId,input.baseConfigRevisionId,input.baseFileVersionId]);
  return advanced.rowCount === 1;
}

export const insertSuccessAudit = async (
  client: ValueClient,
  input: {
    readonly id: string;
    readonly organizationId: string;
    readonly projectId: string;
    readonly valueId: string;
    readonly bindingId: string;
  },
): Promise<void> => {
  await client.query(
    `insert into public.audit_events (
       id, organization_id, project_id, actor_type, app, kind, action, severity,
       target_type, target_id, metadata, trace_id
     ) values (
       $1,$2,$3,'system','parameter-bindings','project-value',$4,'info',
       'project-value',$5,$6::jsonb,$5
     )`,
    [
      input.id,
      input.organizationId,
      input.projectId,
      PROJECT_VALUE_SUCCESS_ACTION,
      input.valueId,
      JSON.stringify({
        bindingId: input.bindingId,
        valueId: input.valueId,
      }),
    ],
  );
};

export const insertBindingHistoryEvent = async (
  client: ValueClient,
  input: {
    readonly id: string;
    readonly bindingId: string;
    readonly effectiveRevisionId: string;
    readonly oldCurrentValueId: string;
    readonly newCurrentValueId: string;
    readonly successAuditRef: string;
    readonly catalogReleaseId: string;
    readonly reason?: string;
    readonly appliedRequestId?: string;
  },
): Promise<void> => {
  await client.query(
    `insert into parameter_catalog.binding_history_events (
       id, binding_id, old_effective_revision_id, new_effective_revision_id,
       old_current_value_id, new_current_value_id, reason, success_audit_ref, catalog_release_id, applied_request_id
     ) values ($1,$2,$3,$3,$4,$5,$6,$7,$8,$9)`,
    [
      input.id,
      input.bindingId,
      input.effectiveRevisionId,
      input.oldCurrentValueId,
      input.newCurrentValueId,
      input.reason ?? PROJECT_VALUE_HISTORY_REASON,
      input.successAuditRef,
      input.catalogReleaseId,
      input.appliedRequestId ?? null,
    ],
  );
};
