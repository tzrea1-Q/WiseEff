import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import pg from "pg";
import type { Queryable } from "../../../shared/database/client";
import { ApiError } from "../../../shared/http/errors";
import type { ObjectStore } from "../../logs/objectStore";
import { prepareDtsReviewProof, readPreparedDtsReviewProof, type PreparedDtsReviewProof } from "../../parameter-topology/sourcePropertyProof";
import { listRevisionDiagnostics } from "../../parameter-topology/repository";
import { subjectMatcherRevision } from "../../catalog-kernel/runtime/subjectMatch";

import {
  CatalogReleaseId,
  ParameterObservationId,
  ReviewEvidenceId,
  serializeContract,
  type ContractJsonValue,
  type LegacyRowClass,
  type ReviewReason,
} from "../../parameter-catalog-contract/index";

import { planEvidenceIngest, type PlannedIngest, type PlannedObservation } from "./plan";
import {
  evidenceIngestCommandFamily,
  type EvidenceIngest,
  type IngestEvidenceCommand,
  type IngestEvidenceFailure,
  type IngestEvidenceResult,
  type Result,
} from "./types";

type IdempotencyRow = {
  request_fingerprint: string;
  state: "pending" | "committed";
  result_kind: string | null;
  result_ref: string | null;
};

type ObservationRow = {
  id: string;
  evidence_fingerprint: string;
  catalog_release_id: string;
  source_occurrence_id: string;
  parameter_locator_digest: string;
  source_locator: unknown;
};

type ReviewEvidenceRow = {
  id: string;
  observation_id: string | null;
  candidate_safe_digest: string;
  reason: ReviewReason;
  r_class: LegacyRowClass | null;
  evidence: unknown;
};

type ReviewEvidenceLookup =
  | { readonly status: "absent" }
  | { readonly status: "found"; readonly row: ReviewEvidenceRow }
  | { readonly status: "ambiguous"; readonly row: ReviewEvidenceRow };

const asJson = (value: unknown): string => JSON.stringify(value);

const isUniqueViolation = (error: unknown): error is pg.DatabaseError =>
  error instanceof pg.DatabaseError && error.code === "23505";

const isForeignKeyViolation = (error: unknown): error is pg.DatabaseError =>
  error instanceof pg.DatabaseError && error.code === "23503";

const catalogReleaseFk = new Set([
  "parameter_observations_catalog_release_id_fkey",
]);

const sourceProvenanceFk = new Set([
  "parameter_observation_source_occurrence_fk",
  "parameter_observation_source_owner_fk",
]);

const mapSourceProvenanceFailure = (
  error: unknown,
  command: IngestEvidenceCommand,
): IngestEvidenceFailure | null => {
  if (!isForeignKeyViolation(error) || !sourceProvenanceFk.has(error.constraint ?? "")) {
    return null;
  }
  return {
    kind: "source-provenance-mismatch",
    sourceOccurrenceId: command.provenance?.sourceOccurrenceId ?? "",
    reason: "occurrence, revision member, or exact parameter locator is not owned by the project",
  };
};

const mapInsertFailure = (
  error: unknown,
  command: IngestEvidenceCommand,
): IngestEvidenceFailure | null => {
  if (!isForeignKeyViolation(error)) return null;
  const detail = error.detail ?? "";
  if (
    (error.constraint && catalogReleaseFk.has(error.constraint)) ||
    detail.includes("catalog_releases")
  ) {
    return {
      kind: "catalog-release-not-found",
      catalogReleaseId: command.catalogReleaseId,
    };
  }
  if (
    error.constraint === "parameter_observations_organization_id_fkey" ||
    error.constraint === "parameter_observations_project_id_organization_id_fkey" ||
    error.constraint === "parameter_review_evidence_organization_id_fkey" ||
    error.constraint === "governance_command_idempotency_organization_id_fkey" ||
    detail.includes("organizations") ||
    detail.includes("projects")
  ) {
    return { kind: "missing-source-provenance", missing: ["organizationId"] };
  }
  return null;
};

const observationResult = (
  row: ObservationRow,
  status: "ingested" | "replayed",
  fingerprint: string,
): IngestEvidenceResult => ({
  kind: "observation",
  status,
  id: ParameterObservationId(row.id),
  fingerprint,
  catalogReleaseId: CatalogReleaseId(row.catalog_release_id),
});

const reviewResult = (
  row: ReviewEvidenceRow,
  status: "ingested" | "replayed",
  fingerprint: string,
): IngestEvidenceResult => ({
  kind: "review-evidence",
  status,
  id: ReviewEvidenceId(row.id),
  fingerprint,
  reason: row.reason,
  rClass: row.r_class,
});

const sameCanonicalJson = (left: unknown, right: unknown): boolean =>
  serializeContract(left as ContractJsonValue) ===
  serializeContract(right as ContractJsonValue);

const loadObservation = async (
  client: Queryable,
  command: IngestEvidenceCommand,
  planned: PlannedObservation,
): Promise<ObservationRow | null> => {
  const result = await client.query<ObservationRow>(
    `select id, evidence_fingerprint, catalog_release_id,
            source_occurrence_id, parameter_locator_digest, source_locator
     from parameter_catalog.parameter_observations
     where organization_id = $1
       and project_id = $2
       and source_occurrence_id = $3
       and config_revision_id = $4
       and parameter_locator_digest = $5
       and catalog_release_id = $6
       and matcher_revision = $7
`,
    [
      command.organizationId,
      planned.provenance.projectId,
      planned.provenance.sourceOccurrenceId,
      planned.provenance.configRevisionId,
      planned.parameterLocatorDigest,
      command.catalogReleaseId,
      command.matcherRevision,
    ],
  );
  return result.rows[0] ?? null;
};

const observationReplayKey = (
  command: IngestEvidenceCommand,
  planned: PlannedObservation,
): string =>
  JSON.stringify([
    command.organizationId,
    planned.provenance.projectId,
    planned.provenance.sourceOccurrenceId,
    planned.provenance.configRevisionId,
    planned.parameterLocatorDigest,
    command.catalogReleaseId,
    command.matcherRevision,
  ]);

const loadReviewEvidence = async (
  client: Queryable,
  id: string,
): Promise<ReviewEvidenceRow | null> => {
  const result = await client.query<ReviewEvidenceRow>(
    `select id, observation_id, candidate_safe_digest, reason, r_class, evidence
     from parameter_catalog.parameter_review_evidence
     where id = $1
`,
    [id],
  );
  return result.rows[0] ?? null;
};

const loadReviewEvidenceByIdentity = async (
  client: Queryable,
  organizationId: string,
  sourceIdentity: string,
): Promise<ReviewEvidenceLookup> => {
  const result = await client.query<ReviewEvidenceRow>(
    `select id, observation_id, candidate_safe_digest, reason, r_class, evidence
     from parameter_catalog.parameter_review_evidence
     where organization_id = $1
       and evidence->>'sourceIdentity' = $2
`,
    [organizationId, sourceIdentity],
  );
  if (result.rows.length === 0) return { status: "absent" };
  if (result.rows.length === 1) return { status: "found", row: result.rows[0]! };
  return { status: "ambiguous", row: result.rows[0]! };
};

const fingerprintConflict = (
  command: IngestEvidenceCommand,
  storedId: string,
  storedFingerprint: string,
  attemptedFingerprint: string,
): Result<never, IngestEvidenceFailure> => ({
  ok: false,
  error: {
    kind: "fingerprint-conflict",
    sourceIdentity: command.sourceIdentity,
    storedId,
    storedFingerprint,
    attemptedFingerprint,
  },
});

const overwriteRefused = (
  command: IngestEvidenceCommand,
  storedId: string,
): Result<never, IngestEvidenceFailure> => ({
  ok: false,
  error: {
    kind: "evidence-overwrite-refused",
    sourceIdentity: command.sourceIdentity,
    storedId,
  },
});

const replayOrConflictObservation = (
  stored: ObservationRow,
  planned: PlannedIngest,
  command: IngestEvidenceCommand,
): Result<IngestEvidenceResult, IngestEvidenceFailure> => {
  if (
    planned.kind === "observation" &&
    stored.evidence_fingerprint === planned.fingerprint &&
    stored.source_occurrence_id === planned.provenance.sourceOccurrenceId &&
    sameCanonicalJson(stored.source_locator, planned.provenance.sourceLocator)
  ) {
    return {
      ok: true,
      value: observationResult(stored, "replayed", planned.fingerprint),
    };
  }
  return fingerprintConflict(
    command,
    stored.id,
    stored.evidence_fingerprint,
    planned.fingerprint,
  );
};

const replayOrRefuseReviewEvidence = (
  stored: ReviewEvidenceRow,
  planned: PlannedIngest,
  command: IngestEvidenceCommand,
  observationId: string | null = null,
): Result<IngestEvidenceResult, IngestEvidenceFailure> => {
  if (
    planned.kind === "review-evidence" &&
    stored.observation_id === observationId &&
    stored.candidate_safe_digest === planned.fingerprint &&
    sameCanonicalJson(stored.evidence, planned.evidence)
  ) {
    return {
      ok: true,
      value: reviewResult(stored, "replayed", planned.fingerprint),
    };
  }
  return overwriteRefused(command, stored.id);
};

const insertObservation = async (
  client: Queryable,
  command: IngestEvidenceCommand,
  planned: PlannedIngest & { kind: "observation" },
): Promise<ObservationRow> => {
  const id = `pobs_${randomUUID()}`;
  const inserted = await client.query<ObservationRow>(
    `insert into parameter_catalog.parameter_observations (
       id, organization_id, project_id, logical_node_id, config_revision_id,
       source_identity, source_locator, catalog_release_id, matcher_revision,
       evidence_fingerprint, source_occurrence_id, parameter_locator_digest
     ) values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12)
     returning id, evidence_fingerprint, catalog_release_id,
               source_occurrence_id, parameter_locator_digest, source_locator`,
    [
      id,
      command.organizationId,
      planned.provenance.projectId,
      planned.provenance.logicalNodeId,
      planned.provenance.configRevisionId,
      command.sourceIdentity,
      asJson(planned.provenance.sourceLocator),
      command.catalogReleaseId,
      command.matcherRevision,
      planned.fingerprint,
      planned.provenance.sourceOccurrenceId,
      planned.parameterLocatorDigest,
    ],
  );
  return inserted.rows[0]!;
};

const insertReviewEvidence = async (
  client: Queryable,
  command: IngestEvidenceCommand,
  planned: PlannedIngest & { kind: "review-evidence" },
  observationId: string | null,
): Promise<ReviewEvidenceRow> => {
  const id = `prev_${randomUUID()}`;
  const inserted = await client.query<ReviewEvidenceRow>(
    `insert into parameter_catalog.parameter_review_evidence (
       id, organization_id, observation_id, reason, candidate_safe_digest,
       r_class, source_graph_ref, evidence
     ) values ($1,$2,$8,$3,$4,$5,$6,$7::jsonb)
     returning id, observation_id, candidate_safe_digest, reason, r_class, evidence`,
    [
      id,
      command.organizationId,
      planned.reason,
      planned.fingerprint,
      planned.rClass,
      planned.sourceGraphRef,
      asJson(planned.evidence),
      observationId,
    ],
  );
  return inserted.rows[0]!;
};

const resultKindFor = (planned: PlannedIngest): string =>
  planned.kind === "observation" ? "observation" : "review-evidence";

const loadIdempotency = async (
  client: Queryable,
  organizationId: string,
  sourceIdentity: string,
): Promise<IdempotencyRow | null> => {
  const result = await client.query<IdempotencyRow>(
    `select request_fingerprint, state, result_kind, result_ref
     from parameter_catalog.governance_command_idempotency
     where organization_id = $1
       and command_family = $2
       and idempotency_key = $3
     for update`,
    [organizationId, evidenceIngestCommandFamily, sourceIdentity],
  );
  return result.rows[0] ?? null;
};

const reserveIdempotency = async (
  client: Queryable,
  command: IngestEvidenceCommand,
  planned: PlannedIngest,
): Promise<IdempotencyRow> => {
  const idempotencyKey =
    planned.kind === "observation"
      ? observationReplayKey(command, planned)
      : command.sourceIdentity;
  await client.query(
    `insert into parameter_catalog.governance_command_idempotency (
       organization_id, command_family, idempotency_key, request_fingerprint, state
     ) values ($1,$2,$3,$4,'pending')
     on conflict (organization_id, command_family, idempotency_key) do nothing`,
    [
      command.organizationId,
      evidenceIngestCommandFamily,
      idempotencyKey,
      planned.fingerprint,
    ],
  );
  const row = await loadIdempotency(
    client,
    command.organizationId,
    idempotencyKey,
  );
  if (row) return row;
  throw new Error("governance idempotency row missing after reserve");
};

const commitIdempotency = async (
  client: Queryable,
  command: IngestEvidenceCommand,
  planned: PlannedIngest,
  resultRef: string,
): Promise<void> => {
  const idempotencyKey =
    planned.kind === "observation"
      ? observationReplayKey(command, planned)
      : command.sourceIdentity;
  await client.query(
    `update parameter_catalog.governance_command_idempotency
     set state = 'committed',
         result_kind = $4,
         result_ref = $5,
         committed_at = now()
     where organization_id = $1
       and command_family = $2
       and idempotency_key = $3
       and state = 'pending'`,
    [
      command.organizationId,
      evidenceIngestCommandFamily,
      idempotencyKey,
      resultKindFor(planned),
      resultRef,
    ],
  );
};

const finishReplay = async (
  client: Queryable,
  command: IngestEvidenceCommand,
  planned: PlannedIngest,
  replayed: Result<IngestEvidenceResult, IngestEvidenceFailure>,
): Promise<Result<IngestEvidenceResult, IngestEvidenceFailure>> => {
  if (replayed.ok) {
    await commitIdempotency(client, command, planned, replayed.value.id);
  }
  return replayed;
};

const conflictAgainstStored = (
  command: IngestEvidenceCommand,
  planned: PlannedIngest,
  observation: ObservationRow | null,
  review: ReviewEvidenceLookup,
  reserved: IdempotencyRow,
  observationId: string | null,
): Result<IngestEvidenceResult, IngestEvidenceFailure> => {
  if (observation) {
    return replayOrConflictObservation(observation, planned, command);
  }
  if (review.status !== "absent") {
    return replayOrRefuseReviewEvidence(review.row, planned, command, observationId);
  }
  if (planned.kind === "observation") {
    return fingerprintConflict(
      command,
      reserved.result_ref ?? command.sourceIdentity,
      reserved.request_fingerprint,
      planned.fingerprint,
    );
  }
  return overwriteRefused(
    command,
    reserved.result_ref ?? command.sourceIdentity,
  );
};

const executePlannedIngest = async (
  client: Queryable,
  command: IngestEvidenceCommand,
  planned: PlannedIngest,
  observationId: string | null = null,
): Promise<Result<IngestEvidenceResult, IngestEvidenceFailure>> => {
  const reserved = await reserveIdempotency(client, command, planned);
  const observation =
    planned.kind === "observation"
      ? await loadObservation(client, command, planned)
      : null;
  const review = await loadReviewEvidenceByIdentity(
    client,
    command.organizationId,
    command.sourceIdentity,
  );

  if (review.status === "ambiguous") {
    return overwriteRefused(command, review.row.id);
  }

  if (observation && review.status === "found") {
    return planned.kind === "observation"
      ? fingerprintConflict(
          command,
          observation.id,
          observation.evidence_fingerprint,
          planned.fingerprint,
        )
      : overwriteRefused(command, review.row.id);
  }

  if (reserved.request_fingerprint !== planned.fingerprint) {
    return conflictAgainstStored(command, planned, observation, review, reserved, observationId);
  }

  if (reserved.state === "committed" && reserved.result_ref) {
    if (observation) {
      return replayOrConflictObservation(observation, planned, command);
    }
    if (review.status === "found") {
      return replayOrRefuseReviewEvidence(review.row, planned, command, observationId);
    }
    const byRef =
      reserved.result_kind === "observation"
        ? null
        : await loadReviewEvidence(client, reserved.result_ref);
    if (byRef) {
      return replayOrRefuseReviewEvidence(byRef, planned, command, observationId);
    }
    throw new Error("committed evidence idempotency is missing its row");
  }

  if (observation) {
    return finishReplay(
      client,
      command,
      planned,
      replayOrConflictObservation(observation, planned, command),
    );
  }
  if (review.status === "found") {
    return finishReplay(
      client,
      command,
      planned,
      replayOrRefuseReviewEvidence(review.row, planned, command, observationId),
    );
  }

  if (planned.kind === "observation") {
    let stored: ObservationRow;
    try {
      stored = await insertObservation(client, command, planned);
    } catch (error) {
      const provenanceFailure = mapSourceProvenanceFailure(error, command);
      if (provenanceFailure) return { ok: false, error: provenanceFailure };
      if (isUniqueViolation(error)) {
        const existing = await loadObservation(client, command, planned);
        if (!existing) throw error;
        return finishReplay(
          client,
          command,
          planned,
          replayOrConflictObservation(existing, planned, command),
        );
      }
      const mapped = mapInsertFailure(error, command);
      if (mapped) return { ok: false, error: mapped };
      throw error;
    }
    await commitIdempotency(client, command, planned, stored.id);
    return {
      ok: true,
      value: observationResult(stored, "ingested", planned.fingerprint),
    };
  }

  let stored: ReviewEvidenceRow;
  try {
    stored = await insertReviewEvidence(client, command, planned, observationId);
  } catch (error) {
    if (isUniqueViolation(error)) {
      const existing = await loadReviewEvidenceByIdentity(
        client,
        command.organizationId,
        command.sourceIdentity,
      );
      if (existing.status === "absent") throw error;
      return finishReplay(
        client,
        command,
        planned,
        replayOrRefuseReviewEvidence(existing.row, planned, command, observationId),
      );
    }
    const mapped = mapInsertFailure(error, command);
    if (mapped) return { ok: false, error: mapped };
    throw error;
  }
  await commitIdempotency(client, command, planned, stored.id);
  return {
    ok: true,
    value: reviewResult(stored, "ingested", planned.fingerprint),
  };
};

export const ingestEvidence = async (
  pool: pg.Pool,
  command: IngestEvidenceCommand,
): Promise<Result<IngestEvidenceResult, IngestEvidenceFailure>> => {
  const planned = planEvidenceIngest(command);
  if (!planned.ok) return planned;

  const client = await pool.connect();
  try {
    await client.query("begin");
    const result = await executePlannedIngest(client, command, planned.value);
    if (!result.ok) {
      await client.query("rollback");
      return result;
    }
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    const provenanceFailure = mapSourceProvenanceFailure(error, command);
    if (provenanceFailure) return { ok: false, error: provenanceFailure };
    const mapped = mapInsertFailure(error, command);
    if (mapped) return { ok: false, error: mapped };
    throw error;
  } finally {
    client.release();
  }
};

/** Trusted source producer only: caller owns the transaction and the exact source proof. */
export async function ingestSourceBoundEvidenceInTransaction(
  tx: Queryable,
  command: IngestEvidenceCommand,
  input: { readonly kind: "observation" }
    | { readonly kind: "review"; readonly observationId: string; readonly projectId: string; readonly configRevisionId: string }
    | { readonly kind: "revision-review"; readonly projectId: string; readonly configRevisionId: string;
        readonly logicalNodeId: string; readonly objectStore: ObjectStore; readonly prepared?: PreparedDtsReviewProof },
): Promise<IngestEvidenceResult> {
  const planned = planEvidenceIngest(command, { sourceObservation: input.kind === "observation" });
  if (!planned.ok || planned.value.kind !== (input.kind === "observation" ? "observation" : "review-evidence")) {
    throw new Error(`Trusted DTS evidence command is invalid: ${planned.ok ? "wrong-kind" : planned.error.kind}`);
  }
  if (input.kind === "review") {
    const rows = (await tx.query<{ organization_id: string; project_id: string; config_revision_id: string;
      catalog_release_id: string; matcher_revision: string }>(
      `select organization_id,project_id,config_revision_id,catalog_release_id,matcher_revision
         from parameter_catalog.parameter_observations where id=$1`, [input.observationId],
    )).rows;
    const row = rows[0];
    if (rows.length !== 1 || !row || row.organization_id !== command.organizationId
      || row.project_id !== input.projectId || row.config_revision_id !== input.configRevisionId
      || row.catalog_release_id !== command.catalogReleaseId || row.matcher_revision !== command.matcherRevision) {
      throw new Error("Trusted DTS review evidence observation does not match persisted source and pin");
    }
  }
  if (input.kind === "revision-review") {
    const refuse = (): never => { throw new ApiError("CONFLICT", "DTS revision review evidence is not exact persisted continuity evidence.", { reason: "source-proof-invalid" }); };
    const pointer = (await tx.query<{ id: string }>(
      `select state.current_catalog_release_id as id from parameter_catalog.catalog_state state
       join parameter_catalog.catalog_releases release on release.id=state.current_catalog_release_id`,
    )).rows;
    if (pointer.length !== 1 || pointer[0]!.id !== command.catalogReleaseId
      || command.matcherRevision !== subjectMatcherRevision || command.matcherOutput.status !== "ambiguous"
      || command.provenance || command.classification
      || command.sourceIdentity !== `dts-continuity:${input.configRevisionId}:${input.logicalNodeId}`) refuse();
    const rows = (await tx.query<{ configSetId: string; logicalNodeId: string; logicalNodeRevisionId: string; nodeLocator: string }>(
      `select revision.config_set_id as "configSetId",logical.logical_node_id as "logicalNodeId",
         logical.id as "logicalNodeRevisionId",logical.node_locator as "nodeLocator"
       from dts_config_revisions revision
       join dts_logical_node_revisions logical on logical.config_revision_id=revision.id
       join dts_logical_nodes node on node.id=logical.logical_node_id
         and node.organization_id=revision.organization_id and node.project_id=revision.project_id
         and node.config_set_id=revision.config_set_id
       where revision.id=$1 and revision.organization_id=$2 and revision.project_id=$3
         and logical.logical_node_id=$4 and revision.status='needs_mapping'`,
      [input.configRevisionId, command.organizationId, input.projectId, input.logicalNodeId],
    )).rows;
    if (rows.length !== 1) refuse();
    const { configSetId, ...node } = rows[0]!;
    const member = (await tx.query<{ fileId: string; fileVersionId: string }>(
      `select file_id as "fileId",file_version_id as "fileVersionId" from dts_config_revision_members
       where config_revision_id=$1 order by sort_order,id limit 1`, [input.configRevisionId],
    )).rows[0];
    if (!member) refuse();
    const sourceRevision = { organizationId: command.organizationId, projectId: input.projectId,
      configSetId, configRevisionId: input.configRevisionId, ...node };
    const identity = { ...sourceRevision, ...member! };
    const prepared = input.prepared ?? await prepareDtsReviewProof(tx, input.objectStore, identity);
    const { source, resolved } = readPreparedDtsReviewProof(prepared, tx, input.objectStore, identity);
    const current = resolved.effective.nodesByLocator.get(node.nodeLocator);
    if (!current || current.deleted || [...current.properties.values()].some((property) => !property.deleted)) refuse();
    const relations = (await listRevisionDiagnostics(tx, input.configRevisionId))
      .filter((diagnostic) => diagnostic.code === "logical-continuity-decision-needed")
      .map((diagnostic) => JSON.parse(diagnostic.guidance ?? "null"))
      .filter((relation) => relation?.continuity?.candidates?.some((candidate: { logicalNodeId: string; nodeLocator: string }) =>
        candidate.logicalNodeId === input.logicalNodeId && candidate.nodeLocator === node.nodeLocator));
    if (!relations.length || relations.some((relation) => !relation.previous?.logicalNodeId
      || relation.previous.logicalNodeId === input.logicalNodeId || relation.continuity.kind !== "ambiguous")) refuse();
    const expected = { kind: "logical-continuity-decision-needed", priorNodeEquivalent: false,
      relations, sourceRevision, sourceMembers: source.members.map((entry) => ({ fileId: entry.fileId,
        fileVersionId: entry.fileVersionId, sourceName: entry.sourceName, sourceDigest: `sha256:${entry.checksum.replace(/^sha256:/, "")}` })) };
    if (!isDeepStrictEqual(command.evidence, expected)) refuse();
  }
  const result = await executePlannedIngest(tx, command, planned.value,
    input.kind === "review" ? input.observationId : null);
  if (!result.ok) throw new Error(`Trusted DTS evidence ingest failed: ${result.error.kind}`);
  return result.value;
}

export const createEvidenceIngest = (pool: pg.Pool): EvidenceIngest => ({
  ingest: (command) => ingestEvidence(pool, command),
});
/** Fresh managed observations can share round trips. Any replay, legacy row or
 * review collision goes through the original conflict/idempotency checks. */
export async function ingestManagedObservations(tx: Queryable, commands: readonly IngestEvidenceCommand[]) {
  if (!commands.length) return [];
  const organizationId = commands[0]!.organizationId;
  const rows = commands.map(command => {
    const result = planEvidenceIngest(command, { sourceObservation: true });
    if (command.organizationId !== organizationId || !result.ok || result.value.kind !== "observation") {
      throw new Error("Trusted DTS observation batch is invalid");
    }
    const planned = result.value;
    return {
      id: `pobs_${randomUUID()}`, key: observationReplayKey(command, planned), fingerprint: planned.fingerprint,
      project: planned.provenance.projectId, logical: planned.provenance.logicalNodeId,
      revision: planned.provenance.configRevisionId, identity: command.sourceIdentity,
      locator: planned.provenance.sourceLocator, release: command.catalogReleaseId, matcher: command.matcherRevision,
      occurrence: planned.provenance.sourceOccurrenceId, digest: planned.parameterLocatorDigest,
    };
  });
  const args = [organizationId, evidenceIngestCommandFamily, JSON.stringify(rows)];
  const inserted = await tx.query(
    `insert into parameter_catalog.governance_command_idempotency
       (organization_id,command_family,idempotency_key,request_fingerprint,state)
     select $1,$2,b.key,b.fingerprint,'pending'
       from jsonb_to_recordset($3::jsonb) b(key text,fingerprint text)
     on conflict (organization_id,command_family,idempotency_key) do nothing`, args);
  if (inserted.rowCount !== rows.length || (await tx.query(
    `select 1 from parameter_catalog.parameter_review_evidence
       where organization_id=$1 and evidence->>'sourceIdentity'=any($2::text[])
     union all
     select 1 from jsonb_to_recordset($3::jsonb) b(project text,occurrence text,revision text,digest text,release text,matcher text)
       join parameter_catalog.parameter_observations o on o.organization_id=$1 and o.project_id=b.project
       and o.source_occurrence_id=b.occurrence and o.config_revision_id=b.revision
       and o.parameter_locator_digest=b.digest and o.catalog_release_id=b.release and o.matcher_revision=b.matcher
     limit 1`, [organizationId,rows.map(row => row.identity),args[2]])).rows.length) {
    const ids: string[] = [];
    for (const command of commands) {
      const result = await ingestSourceBoundEvidenceInTransaction(tx, command, { kind: "observation" });
      if (result.kind !== "observation") throw new Error("DTS source observation was not written");
      ids.push(result.id);
    }
    return ids;
  }
  const saved = await tx.query(
    `insert into parameter_catalog.parameter_observations (
       id, organization_id, project_id, logical_node_id, config_revision_id,
       source_identity, source_locator, catalog_release_id, matcher_revision,
       evidence_fingerprint, source_occurrence_id, parameter_locator_digest)
     select b.id,$1,b.project,b.logical,b.revision,b.identity,b.locator,b.release,b.matcher,
       b.fingerprint,b.occurrence,b.digest from jsonb_to_recordset($2::jsonb)
       b(id text,project text,logical text,revision text,identity text,locator jsonb,release text,
         matcher text,fingerprint text,occurrence text,digest text)`, [organizationId,args[2]]);
  const committed = await tx.query(
    `update parameter_catalog.governance_command_idempotency i set state='committed',
       result_kind='observation',result_ref=b.id,committed_at=now()
     from jsonb_to_recordset($3::jsonb) b(key text,id text,fingerprint text)
     where i.organization_id=$1 and i.command_family=$2 and i.idempotency_key=b.key
       and i.request_fingerprint=b.fingerprint and i.state='pending'`, args);
  if (saved.rowCount !== rows.length || committed.rowCount !== rows.length) throw new Error("Incomplete observation batch");
  return rows.map(row => row.id);
}
