import { randomUUID } from "node:crypto";

import type { Queryable } from "../../shared/database/client";
import type {
  TrustedInvocationDomainAttribution,
  TrustedInvocationDomainAttributionRow
} from "../auth/trustedInvocation";
import {
  withEffectiveEnablement,
  withSourceEnablement,
} from "../../../src/domain/parameter-topology/nodeEnablement";
import { normalizeManifestLogicalPath } from "./configRevisionManifest";
import { renderDtsValue } from "../dts";
import type {
  ConfigRevisionManifestMember,
  ConfigRevisionManifestState,
  ConfigRevisionStatus,
  DtsConfigRevisionDto,
  PersistedLogicalNodeRevision,
  PersistedOccurrenceEffect,
  PersistedValidationDiagnostic,
} from "./types";
import type { EffectiveTopologyEffect, RevisionDtsSource, TopologyNodeEnablement } from "../../../src/domain/parameter-topology/types";
import type { ManagedTopologyProperty } from "../parameter-bindings/queries/managedTopology";

type RevisionRow = TrustedInvocationDomainAttributionRow & {
  id: string;
  organization_id: string;
  project_id: string;
  config_set_id: string;
  revision_number: number | string;
  status: ConfigRevisionStatus;
  entry_file: string | null;
  include_search_paths: unknown;
  overlay_order: unknown;
  preprocessing: import("../dts/cppSources").DtsPreprocessingReceipt | null;
  declared_build_inputs: import("../contracts/dtoSchemas/dtsPreprocessing").DtsBuildInputs;
  platform_version_id: string | null;
  manifest_state: ConfigRevisionManifestState;
  created_by_user_id: string | null;
  created_at: string | Date;
  resolved_at: string | Date | null;
};

function parseStringArray(value: unknown): string[] | undefined {
  if (value == null) return undefined;
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      return Array.isArray(parsed) ? parsed.map(String) : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function dateTimeToIso(value: string | Date) {
  return value instanceof Date ? value.toISOString() : value;
}

function toRevisionDto(row: RevisionRow): DtsConfigRevisionDto {
  return {
    id: row.id,
    organizationId: row.organization_id,
    projectId: row.project_id,
    configSetId: row.config_set_id,
    revisionNumber: Number(row.revision_number),
    status: row.status,
    entryFile: row.entry_file ?? undefined,
    ...(row.platform_version_id && {platformVersionId: row.platform_version_id}),
    includeSearchPaths: parseStringArray(row.include_search_paths),
    overlayOrder: parseStringArray(row.overlay_order),
    ...(row.preprocessing ? { preprocessing: row.preprocessing } : {}),
    ...(row.preprocessing || row.declared_build_inputs?.includeSearchPaths.some(path => path !== ".") || Object.keys(row.declared_build_inputs?.defines ?? {}).length
      ? { declaredBuildInputs: row.declared_build_inputs } : {}),
    manifestState: row.manifest_state ?? "complete",
    createdByUserId: row.created_by_user_id ?? undefined,
    createdAt: dateTimeToIso(row.created_at),
    resolvedAt: row.resolved_at ? dateTimeToIso(row.resolved_at) : undefined,
  };
}

export async function nextConfigRevisionNumber(db: Queryable, configSetId: string): Promise<number> {
  const result = await db.query<{ next: string }>(
    `
    select coalesce(max(revision_number), 0) + 1 as next
    from dts_config_revisions
    where config_set_id = $1
    `,
    [configSetId],
  );
  return Number(result.rows[0]?.next ?? 1);
}

export async function insertConfigRevision(
  db: Queryable,
  input: {
    id: string;
    organizationId: string;
    projectId: string;
    configSetId: string;
    revisionNumber: number;
    status: ConfigRevisionStatus;
    createdByUserId?: string | null;
    entryFile?: string;
    includeSearchPaths?: string[];
    overlayOrder?: string[];
    platformVersionId?: string | null;
    projectLayers?: import("../dts/includeTarget").ProjectSourceLayers | null;
    declaredBuildInputs?: import("../contracts/dtoSchemas/dtsPreprocessing").DtsBuildInputs;
    attribution?: TrustedInvocationDomainAttribution;
  },
): Promise<DtsConfigRevisionDto> {
  const result = await db.query<RevisionRow>(
    `
    insert into dts_config_revisions (
      id, organization_id, project_id, config_set_id, revision_number, status, created_by_user_id,
      initiator_type, initiator_system_kind, initiator_system_name,
      initiator_session_id, initiator_tool_call_id, initiator_approval_id,
      entry_file, include_search_paths, overlay_order, declared_build_inputs, manifest_state, platform_version_id, project_source_layers
    ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb, $16::jsonb, $17::jsonb, 'complete', $18, $19::jsonb)
    returning *
    `,
    [
      input.id,
      input.organizationId,
      input.projectId,
      input.configSetId,
      input.revisionNumber,
      input.status,
      input.attribution ? input.attribution.userId : input.createdByUserId ?? null,
      input.attribution?.initiatorType ?? "user",
      input.attribution?.systemKind ?? null,
      input.attribution?.systemName ?? null,
      input.attribution?.sessionId ?? null,
      input.attribution?.toolCallId ?? null,
      input.attribution?.approvalId ?? null,
      input.entryFile ?? null,
      JSON.stringify(input.includeSearchPaths ?? []),
      JSON.stringify(input.overlayOrder ?? []),
      JSON.stringify(input.declaredBuildInputs ?? { includeSearchPaths: input.includeSearchPaths ?? [], defines: {} }),
      input.platformVersionId ?? null,
      input.projectLayers ? JSON.stringify(input.projectLayers) : null,
    ],
  );
  return toRevisionDto(result.rows[0]);
}

export async function updateConfigRevisionManifest(
  db: Queryable,
  input: {
    id: string;
    entryFile: string;
    includeSearchPaths: string[];
    overlayOrder: string[];
  },
): Promise<void> {
  await db.query(
    `
    update dts_config_revisions
    set entry_file = $2,
        include_search_paths = $3::jsonb,
        overlay_order = $4::jsonb
    where id = $1
    `,
    [
      input.id,
      input.entryFile,
      JSON.stringify(input.includeSearchPaths),
      JSON.stringify(input.overlayOrder),
    ],
  );
}

export async function updateConfigRevisionStatus(
  db: Queryable,
  input: { id: string; status: ConfigRevisionStatus; resolvedAt?: string | null },
): Promise<DtsConfigRevisionDto> {
  const result = await db.query<RevisionRow>(
    `
    update dts_config_revisions
    set status = $2,
        resolved_at = $3
    where id = $1
    returning *
    `,
    [input.id, input.status, input.resolvedAt ?? null],
  );
  return toRevisionDto(result.rows[0]);
}

export async function insertConfigRevisionMembers(
  db: Queryable,
  configRevisionId: string,
  members: ConfigRevisionManifestMember[],
): Promise<void> {
  for (const member of members) {
    const sourceName = normalizeManifestLogicalPath(member.sourceName ?? member.fileName);
    if (!sourceName) {
      throw new Error(`Invalid config revision member source name: ${member.sourceName ?? member.fileName}`);
    }
    await db.query(
      `
      insert into dts_config_revision_members (
        id, config_revision_id, file_id, file_version_id, source_name, role, sort_order
      ) values ($1, $2, $3, $4, $5, $6, $7)
      `,
      [
        cryptoRandomId(),
        configRevisionId,
        member.fileId,
        member.fileVersionId,
        sourceName,
        member.role,
        member.sortOrder,
      ],
    );
  }
}

export async function insertLogicalNodes(
  db: Queryable,
  nodes: Array<{ id: string; organizationId: string; projectId: string; configSetId: string }>,
): Promise<void> {
  if (!nodes.length) return;
  await db.query(`
    insert into dts_logical_nodes (id, organization_id, project_id, config_set_id)
    select id, "organizationId", "projectId", "configSetId" from jsonb_to_recordset($1::jsonb)
      as n(id text, "organizationId" text, "projectId" text, "configSetId" text)
  `, [JSON.stringify(nodes)]);
}

export async function insertLogicalNodeRevisions(
  db: Queryable, configRevisionId: string, revisions: PersistedLogicalNodeRevision[],
): Promise<void> {
  if (!revisions.length) return;
  await db.query(`
    insert into dts_logical_node_revisions (
      id, logical_node_id, config_revision_id, node_locator, name, unit_address,
      compatible, driver_schema_version_id, parent_logical_node_id)
    select id, "logicalNodeId", $1, "nodeLocator", name, "unitAddress", compatible,
      "driverSchemaVersionId", "parentLogicalNodeId" from jsonb_to_recordset($2::jsonb)
      as n(id text, "logicalNodeId" text, "nodeLocator" text, name text, "unitAddress" text,
        compatible text, "driverSchemaVersionId" text, "parentLogicalNodeId" text)
  `, [configRevisionId, JSON.stringify(revisions)]);
}

export async function insertOccurrenceEffects(
  db: Queryable, configRevisionId: string, effects: PersistedOccurrenceEffect[],
): Promise<void> {
  if (!effects.length) return;
  // Bound each JSON parameter even for large kernel trees and macro expansions.
  for (let start = 0; start < effects.length; start += 1000) {
    await db.query(`
      insert into dts_occurrence_effects (
        id, config_revision_id, logical_node_revision_id, property_name, effect_kind,
        node_occurrence_id, property_occurrence_id, source_order, source_directive)
      select id, $1, "logicalNodeRevisionId", "propertyName", "effectKind", "nodeOccurrenceId",
        "propertyOccurrenceId", "sourceOrder", "sourceDirective" from jsonb_to_recordset($2::jsonb)
        as e(id text, "logicalNodeRevisionId" text, "propertyName" text, "effectKind" text,
          "nodeOccurrenceId" text, "propertyOccurrenceId" text, "sourceOrder" integer, "sourceDirective" jsonb)
    `, [configRevisionId, JSON.stringify(effects.slice(start, start + 1000))]);
  }
}

export async function insertValidationRun(
  db: Queryable,
  input: {
    id: string;
    organizationId: string;
    configRevisionId: string;
    stage: string;
    status: "pending" | "passed" | "failed";
    toolchain?: Record<string, unknown>;
    artifactHashes?: Record<string, unknown>;
  },
): Promise<void> {
  await db.query(
    `
    insert into dts_validation_runs (
      id, organization_id, config_revision_id, stage, status, toolchain, artifact_hashes
    ) values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)
    `,
    [
      input.id,
      input.organizationId,
      input.configRevisionId,
      input.stage,
      input.status,
      JSON.stringify(input.toolchain ?? {}),
      JSON.stringify(input.artifactHashes ?? {}),
    ],
  );
}

export type ConfigRevisionMemberRow = {
  fileId: string;
  fileVersionId: string;
  role: string;
  sortOrder: number;
  fileName: string;
  checksum: string;
  storageKey: string;
  parsedIndex: unknown;
};

export async function listConfigRevisionMembers(
  db: Queryable,
  configRevisionId: string,
): Promise<ConfigRevisionMemberRow[]> {
  const result = await db.query<{
    file_id: string;
    file_version_id: string;
    role: string;
    sort_order: number | string;
    file_name: string;
    checksum: string;
    storage_key: string;
    parsed_index: unknown;
  }>(
    `
    select
      m.file_id,
      m.file_version_id,
      m.role,
      m.sort_order,
      coalesce(m.source_name, f.file_name) as file_name,
      v.checksum,
      v.storage_key,
      v.parsed_index
    from dts_config_revision_members m
    join project_parameter_files f on f.id = m.file_id
    join project_parameter_file_versions v on v.id = m.file_version_id
    where m.config_revision_id = $1
    order by m.sort_order asc, f.file_name asc
    `,
    [configRevisionId],
  );
  return result.rows.map((row) => ({
    fileId: row.file_id,
    fileVersionId: row.file_version_id,
    role: row.role,
    sortOrder: Number(row.sort_order),
    fileName: row.file_name,
    checksum: row.checksum,
    storageKey: row.storage_key,
    parsedIndex: row.parsed_index,
  }));
}

export async function insertValidationDiagnostics(
  db: Queryable,
  validationRunId: string,
  diagnostics: PersistedValidationDiagnostic[],
): Promise<void> {
  for (const diagnostic of diagnostics) {
    await db.query(
      `
      insert into dts_validation_diagnostics (
        id, validation_run_id, code, severity, stage, message, file_name,
        start_line, start_column, logical_node_id, property_name, guidance
      ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, null, null, $10)
      `,
      [
        diagnostic.id,
        validationRunId,
        diagnostic.code,
        diagnostic.severity,
        diagnostic.stage,
        diagnostic.message,
        diagnostic.fileName,
        diagnostic.startLine ?? null,
        diagnostic.startColumn ?? null,
        diagnostic.guidance ?? null,
      ],
    );
  }
}

function cryptoRandomId(): string {
  return randomUUID();
}

export async function isConfigRevisionSourcePinned(db: Queryable, revisionId: string): Promise<boolean> {
  const result = await db.query<{ pinned: boolean }>(
    `select exists (
       select 1 from parameter_catalog.project_value_source_pins where config_revision_id = $1
     ) as pinned`,
    [revisionId]
  );
  return result.rows[0]?.pinned === true;
}

export async function getConfigRevisionById(
  db: Queryable,
  input: { organizationId: string; revisionId: string; projectId?: string; configSetId?: string },
): Promise<DtsConfigRevisionDto | null> {
  const values: unknown[] = [input.organizationId, input.revisionId];
  const conditions = ["organization_id = $1", "id = $2"];
  if (input.projectId) {
    values.push(input.projectId);
    conditions.push(`project_id = $${values.length}`);
  }
  if (input.configSetId) {
    values.push(input.configSetId);
    conditions.push(`config_set_id = $${values.length}`);
  }
  const result = await db.query<RevisionRow>(
    `
    select *
    from dts_config_revisions
    where ${conditions.join(" and ")}
    limit 1
    `,
    values,
  );
  const row = result.rows[0];
  return row ? toRevisionDto(row) : null;
}

/** Latest non-resolving revision for a config set (head for UI/API consumers). */
export async function getLatestConfigRevision(
  db: Queryable,
  input: { organizationId: string; projectId: string; configSetId: string },
): Promise<DtsConfigRevisionDto | null> {
  const result = await db.query<RevisionRow>(
    `
    select *
    from dts_config_revisions
    where organization_id = $1
      and project_id = $2
      and config_set_id = $3
      and status <> 'resolving'
    order by revision_number desc
    limit 1
    `,
    [input.organizationId, input.projectId, input.configSetId],
  );
  const row = result.rows[0];
  return row ? toRevisionDto(row) : null;
}

/** Non-resolving config revisions for a config set, newest first. */
export async function listConfigRevisions(
  db: Queryable,
  input: { organizationId: string; projectId: string; configSetId: string },
): Promise<DtsConfigRevisionDto[]> {
  const result = await db.query<RevisionRow>(
    `
    select *
    from dts_config_revisions
    where organization_id = $1
      and project_id = $2
      and config_set_id = $3
      and status <> 'resolving'
    order by revision_number desc
    `,
    [input.organizationId, input.projectId, input.configSetId],
  );
  return result.rows.map(toRevisionDto);
}

export async function listRevisionDiagnostics(
  db: Queryable,
  configRevisionId: string,
): Promise<
  Array<{
    code: string;
    severity: string;
    stage: string;
    message: string;
    fileName: string | null;
    path?: string;
    startLine?: number;
    startColumn?: number;
    guidance?: string;
  }>
> {
  const result = await db.query<{
    code: string;
    severity: string;
    stage: string;
    message: string;
    file_name: string | null;
    start_line: number | string | null;
    start_column: number | string | null;
    guidance: string | null;
  }>(
    `
    select d.code, d.severity, d.stage, d.message, d.file_name,
           d.start_line, d.start_column, d.guidance
    from dts_validation_diagnostics d
    inner join dts_validation_runs r on r.id = d.validation_run_id
    where r.config_revision_id = $1
    order by d.created_at asc
    `,
    [configRevisionId],
  );
  return result.rows.map((row) => ({
    code: row.code,
    severity: row.severity,
    stage: row.stage,
    message: row.message,
    fileName: row.file_name,
    ...(row.file_name ? { path: row.file_name } : {}),
    ...(row.start_line != null ? { startLine: Number(row.start_line) } : {}),
    ...(row.start_column != null ? { startColumn: Number(row.start_column) } : {}),
    ...(row.guidance ? { guidance: row.guidance } : {}),
  }));
}

type SourceNodeRow = {
  id: string;
  file_version_id: string;
  parent_occurrence_id: string | null;
  name: string;
  unit_address: string | null;
  labels: unknown;
  ref_target: string | null;
  is_overlay_root: boolean;
  node_path: string;
  start_line: number | string;
  start_column: number | string;
  end_line: number | string;
  end_column: number | string;
  content_hash: string;
  source_order: number | string;
};

type SourcePropertyRow = {
  id: string;
  node_occurrence_id: string;
  property_name: string;
  start_line: number | string;
  start_column: number | string;
  end_line: number | string;
  end_column: number | string;
  content_hash: string;
  source_order: number | string;
  raw_text: string;
};

type SourceNodeRowWithFile = SourceNodeRow & { file_name: string | null };

export async function listSourceTopology(
  db: Queryable,
  configRevisionId: string,
): Promise<{
  nodes: Array<{
    id: string;
    fileVersionId: string;
    fileName?: string;
    parentOccurrenceId: string | null;
    name: string;
    unitAddress?: string;
    labels: string[];
    refTarget?: string;
    isOverlayRoot: boolean;
    nodePath: string;
    startLine: number;
    startColumn: number;
    endLine: number;
    endColumn: number;
    contentHash: string;
    sourceOrder: number;
    properties: Array<{
      id: string;
      propertyName: string;
      startLine: number;
      startColumn: number;
      endLine: number;
      endColumn: number;
      contentHash: string;
      sourceOrder: number;
      rawText?: string;
    }>;
    enablement: TopologyNodeEnablement;
  }>;
}> {
  const [nodesResult, propsResult] = await Promise.all([
    db.query<SourceNodeRowWithFile>(
      `
      select n.id, n.file_version_id, f.file_name, n.parent_occurrence_id, n.name, n.unit_address,
             n.labels, n.ref_target, n.is_overlay_root, n.node_path, n.start_line, n.start_column,
             n.end_line, n.end_column, n.content_hash, n.source_order
      from dts_node_occurrences n
      left join dts_config_revision_members m
        on m.file_version_id = n.file_version_id and m.config_revision_id = n.config_revision_id
      left join project_parameter_files f on f.id = m.file_id
      where n.config_revision_id = $1
      order by n.source_order asc
      `,
      [configRevisionId],
    ),
    db.query<SourcePropertyRow>(
      `
      select id, node_occurrence_id, property_name, start_line, start_column, end_line, end_column,
             content_hash, source_order, raw_text
      from dts_property_occurrences
      where config_revision_id = $1
      order by source_order asc
      `,
      [configRevisionId],
    ),
  ]);

  const propertiesByNode = new Map<string, SourcePropertyRow[]>();
  for (const prop of propsResult.rows) {
    const list = propertiesByNode.get(prop.node_occurrence_id) ?? [];
    list.push(prop);
    propertiesByNode.set(prop.node_occurrence_id, list);
  }

  const mapped = nodesResult.rows.map((node) => {
    const properties = propertiesByNode.get(node.id) ?? [];
    const statusProp = [...properties].reverse().find((prop) => prop.property_name === "status");
    return {
      id: node.id,
      fileVersionId: node.file_version_id,
      ...(node.file_name ? { fileName: node.file_name } : {}),
      parentOccurrenceId: node.parent_occurrence_id,
      name: node.name,
      unitAddress: node.unit_address ?? undefined,
      labels: Array.isArray(node.labels) ? node.labels.map(String) : [],
      refTarget: node.ref_target ?? undefined,
      isOverlayRoot: node.is_overlay_root,
      nodePath: node.node_path,
      startLine: Number(node.start_line),
      startColumn: Number(node.start_column),
      endLine: Number(node.end_line),
      endColumn: Number(node.end_column),
      contentHash: node.content_hash,
      sourceOrder: Number(node.source_order),
      rawStatus: statusProp?.raw_text ?? null,
      properties: properties.map((prop) => ({
        id: prop.id,
        propertyName: prop.property_name,
        startLine: Number(prop.start_line),
        startColumn: Number(prop.start_column),
        endLine: Number(prop.end_line),
        endColumn: Number(prop.end_column),
        contentHash: prop.content_hash,
        sourceOrder: Number(prop.source_order),
        ...(prop.property_name === "status" ? { rawText: prop.raw_text } : {}),
      })),
    };
  });

  return { nodes: withSourceEnablement(mapped) };
}

type EffectiveNodeRow = {
  id: string;
  logical_node_id: string;
  node_locator: string;
  name: string;
  unit_address: string | null;
  compatible: string | null;
  parent_logical_node_id: string | null;
};

type EffectRow = {
  node_path?: string | null;
  source_directive: PersistedOccurrenceEffect["sourceDirective"] | null;
  id: string;
  logical_node_revision_id: string;
  property_name: string | null;
  effect_kind: "set" | "override" | "delete";
  node_occurrence_id: string | null;
  property_occurrence_id: string | null;
  source_order: number | string;
  raw_text: string | null;
  ast_json: EffectiveTopologyEffect["value"] | null;
  file_id: string | null;
  file_version_id: string | null;
  source_name: string | null;
  shared_reference: NonNullable<EffectiveTopologyEffect["source"]>["sharedReference"] | null;
  start_line: number | null;
  start_column: number | null;
  end_line: number | null;
  end_column: number | null;
};

type StatusEffectRow = {
  logical_node_revision_id: string;
  effect_kind: "set" | "override" | "delete";
  raw_text: string | null;
  ast_json: EffectiveTopologyEffect["value"] | null;
  source_order: number | string;
};

function readEffectiveEffects(db: Queryable, revisionId: string,
  winners: string[] | null = null, detail: { nodeRevisionId: string; propertyNames: string[] } | null = null,
) {
  return db.query<EffectRow>(`
    select e.id,e.logical_node_revision_id,e.property_name,e.effect_kind,e.node_occurrence_id,e.property_occurrence_id,e.source_order,
           coalesce(e.source_directive->>'rawText',p.raw_text) as raw_text,p.ast_json,
           m.file_id,m.file_version_id,m.source_name,m.shared_reference,
           coalesce((e.source_directive->>'startLine')::int,p.start_line) as start_line,
           coalesce((e.source_directive->>'startColumn')::int,p.start_column) as start_column,
           coalesce((e.source_directive->>'endLine')::int,p.end_line) as end_line,
           coalesce((e.source_directive->>'endColumn')::int,p.end_column) as end_column,e.source_directive,
           case when ($2::text[] is not null or $3::text is not null) and e.source_directive is null
                  and n.file_version_id=m.file_version_id then n.node_path end as node_path
    from dts_occurrence_effects e
    left join dts_property_occurrences p on p.id=e.property_occurrence_id and p.config_revision_id=e.config_revision_id
    left join dts_node_occurrences n on n.id=e.node_occurrence_id and n.config_revision_id=e.config_revision_id
    left join dts_config_revision_members m on m.file_version_id=coalesce(e.source_directive->>'fileVersionId',p.file_version_id,n.file_version_id)
     and m.config_revision_id=e.config_revision_id
    where e.config_revision_id=$1 and ($2::text[] is null or e.id=any($2))
      and ($3::text is null or (e.logical_node_revision_id=$3 and e.property_name=any($4::text[])))
    order by e.source_order,e.id
  `, [revisionId, winners, detail?.nodeRevisionId ?? null, detail?.propertyNames ?? null]);
}

export async function listEffectiveTopology(
  db: Queryable,
  configRevisionId: string,
): Promise<{
  nodes: Array<{
    id: string;
    logicalNodeId: string;
    locator: string;
    name: string;
    unitAddress?: string;
    compatible?: string;
    parentLogicalNodeId: string | null;
    effects: EffectiveTopologyEffect[];
    enablement: TopologyNodeEnablement;
  }>;
}> {
  const [nodesResult, effectsResult, statusResult] = await Promise.all([
    db.query<EffectiveNodeRow>(
      `
      select id, logical_node_id, node_locator, name, unit_address, compatible, parent_logical_node_id
      from dts_logical_node_revisions
      where config_revision_id = $1
      order by node_locator asc
      `,
      [configRevisionId],
    ),
    readEffectiveEffects(db, configRevisionId),
    db.query<StatusEffectRow>(
      `
      select oe.logical_node_revision_id, oe.effect_kind, po.raw_text, po.ast_json, oe.source_order
      from dts_occurrence_effects oe
      left join dts_property_occurrences po on po.id = oe.property_occurrence_id
      where oe.config_revision_id = $1
        and oe.property_name = 'status'
      order by oe.source_order asc
      `,
      [configRevisionId],
    ),
  ]);

  return mapEffectiveTopology(nodesResult.rows, effectsResult.rows, statusResult.rows);
}

function mapEffectiveTopology(nodes: EffectiveNodeRow[], effects: EffectRow[], statuses: StatusEffectRow[]) {
  const effectsByNode = new Map<string, EffectRow[]>();
  for (const effect of effects) {
    const list = effectsByNode.get(effect.logical_node_revision_id) ?? [];
    list.push(effect);
    effectsByNode.set(effect.logical_node_revision_id, list);
  }

  const rawStatusByNode = new Map<string, string | null>();
  for (const row of statuses) {
    // Last effect wins (ordered ascending by source_order).
    if (row.effect_kind === "delete") {
      rawStatusByNode.set(row.logical_node_revision_id, null);
    } else {
      rawStatusByNode.set(row.logical_node_revision_id, row.ast_json?.kind === "strings" ? renderDtsValue(row.ast_json) : row.raw_text);
    }
  }

  const mapped = nodes.map((node) => ({
    id: node.id,
    logicalNodeId: node.logical_node_id,
    locator: node.node_locator,
    name: node.name,
    unitAddress: node.unit_address ?? undefined,
    compatible: node.compatible ?? undefined,
    parentLogicalNodeId: node.parent_logical_node_id,
    rawStatus: rawStatusByNode.has(node.id) ? rawStatusByNode.get(node.id)! : null,
    effects: (effectsByNode.get(node.id) ?? []).map((effect) => ({
      id: effect.id,
      propertyName: effect.property_name,
      effectKind: effect.effect_kind,
      nodeOccurrenceId: effect.node_occurrence_id,
      propertyOccurrenceId: effect.property_occurrence_id,
      sourceOrder: Number(effect.source_order),
      ...(effect.source_directive ? { directive: { kind: effect.source_directive.kind, targetNodeLocator: effect.source_directive.targetNodeLocator,
        ...(effect.source_directive.redeclared ? { redeclared: true as const } : {}) } } : {}),
      ...(effect.raw_text != null ? { rawText: effect.raw_text } : {}),
      ...(effect.ast_json && ["boolean", "empty", "strings", "bytes", "cells", "mixed"].includes(effect.ast_json.kind)
        ? { value: effect.ast_json, valueText: renderDtsValue(effect.ast_json) } : {}),
      ...(effect.file_id && effect.file_version_id && effect.source_name ? { source: {
        fileId: effect.file_id, fileVersionId: effect.file_version_id, sourceName: effect.source_name,
        ...(effect.node_path != null ? { nodePath: effect.node_path } : {}),
        ...(effect.start_line != null ? { startLine: Number(effect.start_line), startColumn: Number(effect.start_column),
          endLine: Number(effect.end_line), endColumn: Number(effect.end_column) } : {}),
        ...(effect.shared_reference ? { sharedReference: effect.shared_reference } : {})
      } } : {}),
    })),
  }));

  return { nodes: withEffectiveEnablement(mapped) };
}

/** Config revision statuses that may serve as identity continuity baselines. */
export const CONTINUITY_BASELINE_STATUSES = [
  "resolved",
  "validated",
  "compiled",
  "pending_approval",
] as const;

/** Recover the effective source of an open status edit. Older audits only prove the draft's direct write lock. */
export async function readEnablementSourceBase(db: Queryable, input: {
  organizationId: string; projectId: string; configSetId: string; revisionId: string;
}): Promise<string | null> {
  const result = await db.query<{ id: string }>(`
    select source.id
    from public.dts_config_revisions tip
    join public.parameter_drafts draft on draft.candidate_config_revision_id=tip.id
      and draft.organization_id=tip.organization_id and draft.project_id=tip.project_id
      and draft.edit_subject_kind='node-enablement'
    join public.audit_events event on event.organization_id=tip.organization_id and event.project_id=tip.project_id
      and event.kind='parameter-topology-governance' and event.action='enablement-changed'
      and event.target_type='dts-logical-node' and event.target_id=draft.logical_node_id
      and event.metadata->>'candidateRevisionId'=tip.id and event.metadata->>'draftId'=draft.id
    join public.dts_config_revisions base on base.id=draft.base_config_revision_id and base.config_set_id=tip.config_set_id
      and base.project_id=tip.project_id and base.organization_id=tip.organization_id and base.revision_number<tip.revision_number
      and (tip.entry_file,tip.include_search_paths,tip.overlay_order,tip.platform_version_id,tip.project_source_layers,tip.declared_build_inputs)
        is not distinct from (base.entry_file,base.include_search_paths,base.overlay_order,base.platform_version_id,base.project_source_layers,base.declared_build_inputs)
    join public.dts_config_revisions source on source.id=coalesce(event.metadata->>'parameterSourceRevisionId',base.id)
      and source.config_set_id=base.config_set_id and source.organization_id=base.organization_id
      and source.project_id=base.project_id and source.revision_number<=base.revision_number
    join public.dts_config_revision_members locked on locked.config_revision_id=base.id and locked.file_version_id=draft.source_file_version_id
    join public.project_parameter_file_versions original on original.id=locked.file_version_id and original.file_id=locked.file_id
      and original.checksum=draft.expected_checksum
    join public.dts_config_revision_members edited on edited.config_revision_id=tip.id and edited.file_id=locked.file_id
      and edited.role=locked.role and edited.sort_order=locked.sort_order and edited.file_version_id<>locked.file_version_id
    join public.project_parameter_file_versions written on written.id=edited.file_version_id
      and written.file_id=edited.file_id and written.origin='writeback'
    where tip.organization_id=$1 and tip.project_id=$2 and tip.config_set_id=$3 and tip.id=$4 and tip.status='draft'
      and (not (event.metadata ?| array['baseRevisionId','candidateFileVersionId','parameterSourceRevisionId']) or
        (event.metadata->>'baseRevisionId'=base.id and event.metadata->>'candidateFileVersionId'=written.id
         and event.metadata->>'parameterSourceRevisionId'=source.id))
      and source.id=(select r.id from public.dts_config_revisions r
        where r.organization_id=$1 and r.project_id=$2 and r.config_set_id=$3 and r.status=any($5::text[])
        order by r.revision_number desc limit 1)
      and not exists (select 1 from public.parameter_drafts other where other.candidate_config_revision_id=tip.id
        and other.edit_subject_kind is distinct from 'node-enablement')
      and not exists (select 1 from parameter_catalog.project_value_source_pins p where p.config_revision_id=tip.id)
      and not exists (select 1 from parameter_catalog.dts_managed_scope_closures c where c.config_revision_id=tip.id and c.superseded)
      and not exists (
        select 1 from (select * from public.dts_config_revision_members where config_revision_id=base.id) b
        full join (select * from public.dts_config_revision_members where config_revision_id=tip.id) t using(file_id)
        where (b.file_id,b.source_name,b.role,b.sort_order,b.shared_reference) is distinct from
              (t.file_id,t.source_name,t.role,t.sort_order,t.shared_reference)
          or (b.file_id<>locked.file_id and b.file_version_id is distinct from t.file_version_id)
      )
    limit 1
  `, [input.organizationId, input.projectId, input.configSetId, input.revisionId, [...CONTINUITY_BASELINE_STATUSES]]);
  return result.rows[0]?.id ?? null;
}

/** Fetch only the revision header. Even a very large preprocessed manifest stays in storage. */
export async function getManagedTopologyRevision(db: Queryable, input: {
  organizationId: string; projectId: string; configSetId: string; revisionId: string | null;
}) {
  const result = await db.query<{
    id: string; status: ConfigRevisionStatus; current: boolean; incompleteBase: boolean;
  }>(`
    with scoped as not materialized (
      select id, status, revision_number from public.dts_config_revisions
      where organization_id = $1 and project_id = $2 and config_set_id = $3
    ), latest as (
      select id from scoped where status <> 'resolving' order by revision_number desc limit 1
    ), effective as (
      select id from scoped where status=any($5::text[]) order by revision_number desc limit 1
    )
    select r.id, r.status, (r.id in (select id from latest union all select id from effective)) as current,
           not exists (select 1 from public.dts_config_revision_members m
                       where m.config_revision_id = r.id and m.role = 'base') as "incompleteBase"
    from scoped r where r.id = coalesce($4, (select id from latest))
  `, [input.organizationId, input.projectId, input.configSetId, input.revisionId, [...CONTINUITY_BASELINE_STATUSES]]);
  const revision = result.rows[0];
  if (!revision) return null;
  const enablementSourceBase = revision.current && revision.status === "draft"
    ? await readEnablementSourceBase(db, { ...input, revisionId: revision.id })
    : null;
  return { ...revision, enablementSourceBase };
}

/** Resolve the project-authored entry against frozen members, including its original name after a platform path collision. */
export async function getRevisionPrimaryDtsSource(db: Queryable, revisionId: string) {
  const result = await db.query<RevisionDtsSource>(`
    select m.file_id as "fileId", v.id as "fileVersionId", v.version_number as "versionNumber",
           coalesce(case when m.source_name like '.wiseeff/project/%' then
             (select key from jsonb_each_text(r.project_source_layers->'files') where value = m.source_name)
           end, m.source_name, f.file_name) as "sourceName"
    from public.dts_config_revisions r
    join public.dts_config_revision_members m on m.config_revision_id = r.id
    join public.project_parameter_files f on f.id = m.file_id
      and f.project_id = r.project_id and f.organization_id = r.organization_id and f.format = 'dts'
    join public.project_parameter_file_versions v on v.id = m.file_version_id and v.file_id = f.id
    where r.id = $1 and m.shared_reference is null
      and coalesce(m.source_name, f.file_name) ~* '[.]dts(o)?$'
      and ((r.platform_version_id is not null and m.role = 'overlay'
            and r.overlay_order ? coalesce(m.source_name, f.file_name))
        or (r.platform_version_id is null and m.role = 'base'
            and (r.entry_file is null or r.entry_file = coalesce(m.source_name, f.file_name))))
    limit 2
  `, [revisionId]);
  return result.rows.length === 1 ? result.rows[0] : undefined;
}

/** Only selected nodes and their ancestors contribute to reachability. */
export async function listManagedTopologyNodes(db: Queryable, revisionId: string, logicalNodeIds: string[]) {
  const result = await db.query<EffectiveNodeRow & {
    effect_kind: StatusEffectRow["effect_kind"] | null;
    raw_text: string | null; ast_json: StatusEffectRow["ast_json"]; source_order: number | null;
  }>(`
    with recursive path as (
      select logical_node_id, parent_logical_node_id from public.dts_logical_node_revisions
      where config_revision_id = $1 and logical_node_id = any($2::text[])
      union
      select parent.logical_node_id, parent.parent_logical_node_id
      from public.dts_logical_node_revisions parent
      join path child on child.parent_logical_node_id = parent.logical_node_id
      where parent.config_revision_id = $1
    )
    select n.id, n.logical_node_id, n.node_locator, n.name, n.unit_address, n.compatible, n.parent_logical_node_id,
           status.effect_kind, property.raw_text, property.ast_json, status.source_order
    from path join public.dts_logical_node_revisions n using (logical_node_id)
    left join lateral (
      select effect_kind, property_occurrence_id, source_order from public.dts_occurrence_effects
      where config_revision_id = $1 and logical_node_revision_id = n.id and property_name = 'status'
      order by source_order desc, id desc limit 1
    ) status on true
    left join public.dts_property_occurrences property on property.id = status.property_occurrence_id and property.config_revision_id = $1
    where n.config_revision_id = $1 order by n.node_locator, n.id
  `, [revisionId, logicalNodeIds]);
  return result.rows;
}

export async function buildManagedTopology(db: Queryable, revisionId: string,
  nodes: Awaited<ReturnType<typeof listManagedTopologyNodes>>,
  properties: ManagedTopologyProperty[], detailNodeId?: string,
) {
  const selected = detailNodeId ? properties.filter(property => property.logicalNodeId === detailNodeId) : properties;
  let effects: EffectRow[] = [];
  if (selected.length) {
    // Winners already passed canonical source proof. Detail expands only the admitted
    // node/property pairs; structural and unregistered properties cannot enter either read.
    const result = detailNodeId
      ? await readEffectiveEffects(db, revisionId, null, {
          nodeRevisionId: selected[0]!.nodeRevisionId, propertyNames: selected.map(property => property.propertyName)
        })
      : await readEffectiveEffects(db, revisionId, selected.map(property => property.effectId));
    effects = result.rows;
  }
  const statuses = nodes.flatMap(node => node.effect_kind ? [{
    logical_node_revision_id: node.id, effect_kind: node.effect_kind,
    raw_text: node.raw_text, ast_json: node.ast_json, source_order: node.source_order!
  }] : []);
  const mapped = mapEffectiveTopology(nodes, effects, statuses);
  return detailNodeId ? mapped.nodes.filter(node => node.logicalNodeId === detailNodeId) : mapped.nodes;
}

export type PreviousLogicalNodeRow = {
  logicalNodeId: string;
  nodeLocator: string;
  name: string;
  unitAddress?: string;
  compatible?: string;
  driverSchemaVersionId?: string | null;
  parentLogicalNodeId: string | null;
  reg?: string;
};

/**
 * Load logical-node snapshots from the latest prior *stable* revision of a config set.
 * needs_mapping / invalid / resolving / draft / validation_failed are never baselines.
 */
export async function listPreviousLogicalNodeSnapshots(
  db: Queryable,
  input: { configSetId: string; beforeRevisionNumber: number; baseConfigRevisionId?: string },
): Promise<PreviousLogicalNodeRow[]> {
  const revisionResult = await db.query<{ id: string }>(
    `
    select id
    from dts_config_revisions
    where config_set_id = $1
      and revision_number < $2
      and status = any($3::text[])
      and ($4::text is null or id = $4)
    order by revision_number desc
    limit 1
    `,
    [input.configSetId, input.beforeRevisionNumber, [...CONTINUITY_BASELINE_STATUSES], input.baseConfigRevisionId ?? null],
  );
  const previousRevisionId = revisionResult.rows[0]?.id;
  if (!previousRevisionId) return [];

  const result = await db.query<{
    logical_node_id: string;
    node_locator: string;
    name: string;
    unit_address: string | null;
    compatible: string | null;
    driver_schema_version_id: string | null;
    parent_logical_node_id: string | null;
    reg_raw: string | null;
  }>(
    `
    select
      lnr.logical_node_id,
      lnr.node_locator,
      lnr.name,
      lnr.unit_address,
      lnr.compatible,
      lnr.driver_schema_version_id,
      lnr.parent_logical_node_id,
      (
        select case when oe.effect_kind = 'delete' then null else po.raw_text end
        from dts_occurrence_effects oe
        left join dts_property_occurrences po on po.id = oe.property_occurrence_id
        where oe.logical_node_revision_id = lnr.id
          and oe.property_name = 'reg'
          and oe.effect_kind in ('set', 'override', 'delete')
        order by oe.source_order desc
        limit 1
      ) as reg_raw
    from dts_logical_node_revisions lnr
    where lnr.config_revision_id = $1
    order by lnr.node_locator asc
    `,
    [previousRevisionId],
  );

  return result.rows.map((row) => ({
    logicalNodeId: row.logical_node_id,
    nodeLocator: row.node_locator,
    name: row.name,
    unitAddress: row.unit_address ?? undefined,
    compatible: row.compatible ?? undefined,
    driverSchemaVersionId: row.driver_schema_version_id,
    parentLogicalNodeId: row.parent_logical_node_id,
    reg: row.reg_raw ?? undefined,
  }));
}
