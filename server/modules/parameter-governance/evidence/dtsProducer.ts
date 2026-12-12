import { parameterOrganizationId } from "../../parameters/operatingScope";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Database } from "../../../shared/database/client";
import { ApiError } from "../../../shared/http/errors";
import { getRootPostgresPool } from "../../../shared/database/client";
import type { AuthContext } from "../../auth/types";
import { createCatalogKernel, DriverCompatible, NormalizedNodeTypeName } from "../../catalog-kernel/interface";
import { loadOrganizationCatalogSnapshot, lockOrganizationModuleRecognition } from "../../parameter-modules/recognitionSettings";
import { PARAMETER_GOVERNANCE_WRITER_ROLE, quoteIdent } from "../../catalog-kernel/security/catalogRoleManifest";
import { subjectMatcherRevision } from "../../catalog-kernel/runtime/subjectMatch";
import { captureCurrentCatalogPin, createPinCapturingCatalogRuntime } from "../../catalog-publication/runtime";
import { parseDtsValue, type DtsValue } from "../../dts";
import { catalogCompatibleSelectors, CatalogPageLimit } from "../../parameter-catalog-contract";
import { parseCompatibles } from "../../dts/compatible";
import type { ExactSourceRevisionIdentity } from "../../parameter-files/sourceVersion";
import { canAdminParameters } from "../../parameter-kernel/policy";
import type { ObjectStore } from "../../logs/objectStore";
import { readCurrentDtsCompatibleSource, validDtsObservationInput, type CurrentDtsCompatibleSourceInput,
  type DtsObservationLocator } from "../../parameter-topology/currentDtsCompatibleSource";
import { ingestManagedObservations, ingestSourceBoundEvidenceInTransaction } from "./ingest";
import { materializeReviewItemsInTransaction } from "../review/query";
import { listRevisionDiagnostics } from "../../parameter-topology/repository";
import { proveReviewCompatibles, prepareDtsReviewProof, proveExactDtsProperty, readPreparedDtsReviewProof, type ExactDtsSourceProof } from "../../parameter-topology/sourcePropertyProof";
import type { ContinuityAmbiguous } from "../../parameter-topology/bindingService";
import type { LogicalNodeSnapshot } from "../../dts/identity";

type Property = {
  projectId: string; configSetId: string; fileId: string; logicalNodeId: string;
  fileVersionId: string; nodeOccurrenceId: string; propertyOccurrenceId: string;
  rawText: string; propertyName: string; semanticValue:DtsValue|null;
  nodeName: string; ownerCompatible: string | null;
};

const evidenceFetchSize = 200;

function verifyCompatibleValue(stored: DtsValue, proven: DtsValue): void {
  // String-list items are optional rendering metadata in older stored ASTs.
  const agrees = stored.kind === "strings" && proven.kind === "strings"
    ? isDeepStrictEqual(stored.values, proven.values)
    : isDeepStrictEqual(stored, proven);
  if (!agrees) throw new ApiError("CONFLICT", "DTS compatible disagrees with its verified source.", { reason: "source-proof-invalid" });
}

// PostgreSQL orders the candidates once and releases the transaction's cursor on rollback.
async function* readEvidenceProperties(tx: Database, configRevisionId: string, organizationId: string,
  continuityCandidates: string[], ownedNames: readonly string[]): AsyncGenerator<Property> {
  await tx.query(
    `declare dts_review_properties no scroll cursor for
     select distinct on (logical.logical_node_id) revision.project_id as "projectId",revision.config_set_id as "configSetId",
       file.id as "fileId",logical.logical_node_id as "logicalNodeId",
       property.file_version_id as "fileVersionId",property.node_occurrence_id as "nodeOccurrenceId",
       property.id as "propertyOccurrenceId",property.raw_text as "rawText",property.property_name as "propertyName",property.ast_json as "semanticValue",
       logical.name as "nodeName",owner.compatible as "ownerCompatible"
     from dts_occurrence_effects effect
     join dts_logical_node_revisions logical on logical.id=effect.logical_node_revision_id
       and logical.config_revision_id=effect.config_revision_id
     join dts_config_revisions revision on revision.id=effect.config_revision_id
     left join lateral (
       with recursive parents as (
         select p.logical_node_id,p.parent_logical_node_id,p.compatible,1 as depth,array[logical.logical_node_id,p.logical_node_id] as visited
         from dts_logical_node_revisions p where effect.property_name <> 'compatible'
           and logical.compatible is null and logical.name=any($4::text[])
           and p.config_revision_id=logical.config_revision_id and p.logical_node_id=logical.parent_logical_node_id
         union all
         select p.logical_node_id,p.parent_logical_node_id,p.compatible,parents.depth+1,parents.visited||p.logical_node_id
         from parents join dts_logical_node_revisions p on p.config_revision_id=logical.config_revision_id
           and p.logical_node_id=parents.parent_logical_node_id where not p.logical_node_id=any(parents.visited)
       ) select compatible from parents where compatible is not null order by depth limit 1
     ) owner on true
     join dts_property_occurrences property on property.id=effect.property_occurrence_id
       and property.config_revision_id=effect.config_revision_id
     join project_parameter_file_versions version on version.id=property.file_version_id
     join project_parameter_files file on file.id=version.file_id
       and file.organization_id=revision.organization_id and file.project_id=revision.project_id
       and file.config_set_id=revision.config_set_id
     join dts_config_revision_members member on member.config_revision_id=revision.id
       and member.file_id=file.id and member.file_version_id=version.id
     where effect.config_revision_id=$1 and revision.organization_id=$2
       and (effect.property_name='compatible' or logical.logical_node_id=any($3::text[])
         or (logical.compatible is null and logical.name=any($4::text[])))
       and effect.effect_kind in ('set','override')
       and not exists (select 1 from dts_occurrence_effects later
         where later.config_revision_id=effect.config_revision_id
           and later.logical_node_revision_id=effect.logical_node_revision_id
           and later.property_name=effect.property_name and later.source_order>effect.source_order)
     order by logical.logical_node_id,(property.property_name='compatible') desc,property.id`,
    [configRevisionId, organizationId, continuityCandidates, ownedNames],
  );
  for (;;) {
    const { rows } = await tx.query<Property>(`fetch forward ${evidenceFetchSize} from dts_review_properties`);
    yield* rows;
    if (rows.length < evidenceFetchSize) break;
  }
  await tx.query("close dts_review_properties");
}

/** Activation keeps managed and continuity evidence. An administrator can explicitly collect unknown selectors. */
export async function produceDtsReviewEvidenceInTransaction(
  tx: Database, root: Database, objectStore: ObjectStore, auth: AuthContext, configRevisionId: string,
  mode: "managed" | "discover" = "managed",
) {
  if (!canAdminParameters(auth)) throw new Error("DTS evidence producer requires parameter administration");
  await lockOrganizationModuleRecognition(tx, parameterOrganizationId(auth));
  const revision = (await tx.query<{ projectId: string; configSetId: string }>(
    `select project_id as "projectId",config_set_id as "configSetId" from dts_config_revisions
     where id=$1 and organization_id=$2`,[configRevisionId,parameterOrganizationId(auth)],
  )).rows;
  if (revision.length !== 1 || !auth.roles.some((role) => role.roleId === "admin"
    || role.roleId === "platform-admin" || role.projectId === revision[0]!.projectId)) {
    throw new Error("DTS evidence revision is outside the authorized organization or project");
  }
  const pool = getRootPostgresPool(root);
  if (!pool) throw new Error("Trusted DTS evidence producer requires the root PostgreSQL pool");
  const pin = await captureCurrentCatalogPin(pool);
  if (!pin) throw new Error("Current Catalog release is unavailable for DTS evidence production");
  const loaded = await createPinCapturingCatalogRuntime(pool, createCatalogKernel(pool)).loadCurrentCatalog(pin);
  if (!loaded.ok) throw new Error(`Current Catalog snapshot unavailable: ${loaded.error.kind}`);
  const snapshot = await loadOrganizationCatalogSnapshot(tx, parameterOrganizationId(auth), loaded.value);
  const listed = mode === "discover" ? snapshot.listSubjects({ selection: { kind: "all" }, kinds: ["node-type"], lifecycles: [],
    search: { kind: "absent" }, page: { limit: CatalogPageLimit(Number.MAX_SAFE_INTEGER), after: { kind: "absent" } } }) : undefined;
  if (listed && listed.status !== "found") throw new Error("DTS owned node subjects unavailable");
  const ownedNames: string[] = [...new Set((listed?.page.items ?? []).flatMap((item) => {
    const detail = snapshot.getSubject(item.id);
    if ((detail.status !== "found" && detail.status !== "retired") || !detail.subject.owner) return [];
    const selector = detail.subject.membership.selector;
    return [...(selector.kind === "node-type-name" ? [selector.value] : []),
      ...detail.subject.aliases.filter((alias) => alias.membership.lifecycle === "active" && alias.selector.kind === "node-type-name")
        .map((alias) => alias.selector.value)];
  }))];

  const continuityByCandidate = new Map<string, Array<{
    previous: LogicalNodeSnapshot; continuity: ContinuityAmbiguous;
  }>>();
  for (const diagnostic of await listRevisionDiagnostics(tx,configRevisionId)) {
    if (diagnostic.code !== "logical-continuity-decision-needed") continue;
    const relation = JSON.parse(diagnostic.guidance ?? "null") as {
      previous: LogicalNodeSnapshot; continuity: ContinuityAmbiguous;
    } | null;
    if (!relation?.previous?.logicalNodeId || relation.continuity?.kind !== "ambiguous"
      || !Array.isArray(relation.continuity.candidates) || !relation.continuity.candidates.length
      || !Array.isArray(relation.continuity.evidence)) {
      throw new Error("DTS continuity decision evidence is invalid");
    }
    for (const candidate of relation.continuity.candidates) {
      if (!candidate.logicalNodeId || candidate.logicalNodeId === relation.previous.logicalNodeId) {
        throw new Error("DTS continuity candidates cannot assert prior-node equivalence");
      }
      const relations = continuityByCandidate.get(candidate.logicalNodeId) ?? [];
      relations.push(relation);
      continuityByCandidate.set(candidate.logicalNodeId,relations);
    }
  }

  const isUnknownOwned = (property: Property) => property.propertyName !== "compatible"
    && ownedNames.includes(property.nodeName) && snapshot.resolveSubject({ driverCompatibles: [],
      ownerContext: parseCompatibles(property.ownerCompatible).map(DriverCompatible),
      nodeTypeFallback: { kind: "present", name: NormalizedNodeTypeName(property.nodeName) } }).status === "unknown";
  const unanchoredCandidates = new Set(continuityByCandidate.keys());
  let preparation: ReturnType<typeof prepareDtsReviewProof> | undefined;
  function prepare(identity: ExactSourceRevisionIdentity) {
    return preparation ??= prepareDtsReviewProof(tx, objectStore, identity);
  }
  // Ordinary registered drivers produce observations only. Keep discovery,
  // continuity and review-generating cases on the full individual path.
  const pending: Array<{ property: Property; parsed: DtsValue; locator: DtsObservationLocator }> = [];
  const flushManaged = async () => {
    if (!pending.length) return;
    const organizationId = parameterOrganizationId(auth);
    const { projectId, configSetId } = revision[0]!;
    await tx.query(`set local role ${quoteIdent(PARAMETER_GOVERNANCE_WRITER_ROLE)}`);
    const occurrences = await tx.query<{ logical: string; id: string }>(
      `select b.logical, parameter_catalog.ensure_dts_observation_source_occurrence(
         b.id,$1,$2,$3,b.file,b.logical,$4,b.version) as id
       from jsonb_to_recordset($5::jsonb) b(id text,file text,logical text,version text)`,
      [organizationId,projectId,configSetId,configRevisionId,JSON.stringify(pending.map(({property}) => ({
        id: randomUUID(), file: property.fileId, logical: property.logicalNodeId, version: property.fileVersionId,
      })))]);
    await tx.query("reset role");
    const byNode = new Map(occurrences.rows.map(row => [row.logical,row.id]));
    const ids = await ingestManagedObservations(tx, pending.map(({property,locator}) => ({
      organizationId,sourceIdentity:`dts-compatible-property:${configRevisionId}:${property.propertyOccurrenceId}`,
      catalogReleaseId:pin.id,matcherRevision:subjectMatcherRevision,matcherOutput:{status:"matched"},
      provenance:{projectId,logicalNodeId:property.logicalNodeId,configRevisionId,
        sourceOccurrenceId:byNode.get(property.logicalNodeId)!,sourceLocator:locator},
    })));
    const bound = await tx.query<CurrentDtsCompatibleSourceInput>(
      `select o.id as "observationId",o.organization_id as "organizationId",o.project_id as "projectId",
         p.config_set_id as "configSetId",p.file_id as "fileId",o.config_revision_id as "configRevisionId",
         o.logical_node_id as "logicalNodeId",o.catalog_release_id as "catalogReleaseId",
         o.matcher_revision as "matcherRevision",o.source_locator as locator
       from parameter_catalog.parameter_observations o
       join parameter_catalog.project_parameter_source_occurrences p
         on p.id=o.source_occurrence_id and p.organization_id=o.organization_id
         and p.project_id=o.project_id and p.logical_node_id=o.logical_node_id
       where o.id=any($1::text[]) and o.organization_id=$2 and o.project_id=$3
         and o.config_revision_id=$4 and p.config_set_id=$5 and o.catalog_release_id=$6 and o.matcher_revision=$7`,
      [ids,organizationId,projectId,configRevisionId,configSetId,pin.id,subjectMatcherRevision]);
    const byId = new Map(bound.rows.map(row => [row.observationId,row]));
    const inputs = pending.map(({property,locator},index) => {
      const input = byId.get(ids[index]!);
      if (!input || input.logicalNodeId !== property.logicalNodeId || input.fileId !== property.fileId
        || !validDtsObservationInput(input) || !isDeepStrictEqual(input.locator,locator)) {
        throw new Error("DTS observation provenance is unavailable");
      }
      return input;
    });
    const identities = inputs.map(({fileId,logicalNodeId,locator}) => ({
      organizationId,projectId,configSetId,configRevisionId,fileId,logicalNodeId,...locator,
    }));
    // Membership, current revision and project authorization are shared. The
    // locked proof still verifies every node's complete chain and exact CST.
    const prepared = await prepare(identities[0]!);
    const first = await readCurrentDtsCompatibleSource(tx,objectStore,auth,inputs[0]!,async () => prepared);
    if (first.status !== "current") throw new Error(`DTS evidence source is ${first.status}${first.status==="unavailable"?`: ${first.reason}`:""}`);
    verifyCompatibleValue(pending[0]!.parsed,first.compatibleProof.value);
    const proofs = await proveReviewCompatibles(tx,objectStore,prepared,identities.slice(1));
    proofs.forEach((proof,index) => verifyCompatibleValue(pending[index+1]!.parsed,proof.value));
    pending.length = 0;
  };
  let candidateCount = 0;
  let newEvidenceCount = 0;
  const observationsWithReview = new Set<string>();
  const reviewEvidenceIds: string[] = [];
  for await (const property of readEvidenceProperties(tx, configRevisionId, parameterOrganizationId(auth), [...unanchoredCandidates], ownedNames)) {
    const compatibleProperty = property.propertyName === "compatible";
    const relations = continuityByCandidate.get(property.logicalNodeId);
    const unknownOwned = isUnknownOwned(property);
    if (!compatibleProperty && !relations && !unknownOwned) continue;
    unanchoredCandidates.delete(property.logicalNodeId);
    const parsed = property.semanticValue ?? parseDtsValue(property.propertyName,property.rawText).value;
    const selectors = compatibleProperty && parsed.kind === "strings" ? catalogCompatibleSelectors(parsed.values).map(DriverCompatible) : [];
    const matches = new Map(selectors.map((compatible) => [compatible,
      snapshot.resolveSubject({driverCompatibles:[compatible],
        nodeTypeFallback:{kind:"absent"}})]));
    const statuses = [...matches.values()].map((match) => match.status === "matched" && match.subject.kind !== "driver"
      ? "unknown" : match.status);
    const hasRegisteredSelector = statuses.some(status => status !== "unknown");
    if (mode === "managed" && !relations && !hasRegisteredSelector) continue;
    if (mode === "discover" && compatibleProperty && selectors.length && !statuses.includes("unknown")) continue;
    const completeMatch = snapshot.resolveSubject({driverCompatibles:selectors,
      nodeTypeFallback:{kind:"absent"}});
    const identity = {
      organizationId: parameterOrganizationId(auth), projectId: property.projectId, configSetId: property.configSetId,
      configRevisionId, fileId: property.fileId, fileVersionId: property.fileVersionId,
    };
    const propertyProof = selectors.length ? undefined : await proveExactDtsProperty(tx, objectStore, {
      ...identity, logicalNodeId: property.logicalNodeId, nodeOccurrenceId: property.nodeOccurrenceId,
      propertyOccurrenceId: property.propertyOccurrenceId, propertyName: property.propertyName,
    }, { purpose: "review-evidence", prepared: await prepare(identity) });
    if (propertyProof && compatibleProperty) {
      verifyCompatibleValue(parsed, propertyProof.value);
      if (!relations) continue;
    }
    const observationStatus = relations || completeMatch.status === "ambiguous" ? "ambiguous" : unknownOwned ? "unknown"
      : statuses.every((status) => status === "matched") ? "matched"
      : statuses.includes("unknown") ? "unknown"
      : statuses.includes("ambiguous") ? "ambiguous"
      : "retired-registration-observed";
    const locator: DtsObservationLocator = { kind: "dts-property",fileVersionId: property.fileVersionId,
      nodeOccurrenceId: property.nodeOccurrenceId,propertyOccurrenceId: property.propertyOccurrenceId,
      propertyName: property.propertyName };
    if (mode === "managed" && compatibleProperty && observationStatus === "matched" && selectors.length) {
      pending.push({property,parsed,locator});
      if (pending.length === evidenceFetchSize) await flushManaged();
      continue;
    }
    await tx.query(`set local role ${quoteIdent(PARAMETER_GOVERNANCE_WRITER_ROLE)}`);
    const occurrence = (await tx.query<{ id: string }>(
      `select parameter_catalog.ensure_dts_observation_source_occurrence(
         $1,$2,$3,$4,$5,$6,$7,$8) as id`,
      [randomUUID(),parameterOrganizationId(auth),property.projectId,property.configSetId,property.fileId,
        property.logicalNodeId,configRevisionId,property.fileVersionId],
    )).rows[0];
    await tx.query("reset role");
    if (!occurrence) throw new Error("DTS compatible source occurrence is unavailable");
    const sourceIdentity = `dts-${compatibleProperty ? "compatible" : relations ? "continuity" : "owned-node"}-property:${configRevisionId}:${property.propertyOccurrenceId}`;
    // A recognition override can change within the same published release. Reuse an exact immutable source
    // observation when an operator discovers a newly unregistered selector on that same revision.
    let observationId = mode === "discover" ? (await tx.query<{ id: string }>(
      `select id from parameter_catalog.parameter_observations where organization_id=$1 and project_id=$2
         and logical_node_id=$3 and config_revision_id=$4 and source_occurrence_id=$5 and source_identity=$6
         and catalog_release_id=$7 and matcher_revision=$8 and source_locator=$9::jsonb`,
      [parameterOrganizationId(auth),property.projectId,property.logicalNodeId,configRevisionId,occurrence.id,
        sourceIdentity,pin.id,subjectMatcherRevision,JSON.stringify(locator)],
    )).rows[0]?.id : undefined;
    if (!observationId) {
      const observed = await ingestSourceBoundEvidenceInTransaction(tx,{
        organizationId:parameterOrganizationId(auth),sourceIdentity,catalogReleaseId:pin.id,
        matcherRevision:subjectMatcherRevision,matcherOutput:{status:observationStatus},
        provenance:{projectId:property.projectId,logicalNodeId:property.logicalNodeId,
          configRevisionId,sourceOccurrenceId:occurrence.id,sourceLocator:locator},
      },{kind:"observation"});
      if (observed.kind !== "observation") throw new Error("DTS source observation was not written");
      observationId = observed.id;
    }

    // Re-read the persisted association. No client or caller-supplied provenance reaches the proof reader.
    const bound = (await tx.query<{ projectId: string; configSetId: string; fileId: string;
      configRevisionId: string; logicalNodeId: string; catalogReleaseId: string;
      matcherRevision: string; locator: DtsObservationLocator }>(
      `select observation.project_id as "projectId",occurrence.config_set_id as "configSetId",
         occurrence.file_id as "fileId",observation.config_revision_id as "configRevisionId",
         observation.logical_node_id as "logicalNodeId",observation.catalog_release_id as "catalogReleaseId",
         observation.matcher_revision as "matcherRevision",observation.source_locator as locator
       from parameter_catalog.parameter_observations observation
       join parameter_catalog.project_parameter_source_occurrences occurrence
         on occurrence.id=observation.source_occurrence_id and occurrence.organization_id=observation.organization_id
         and occurrence.project_id=observation.project_id and occurrence.logical_node_id=observation.logical_node_id
       where observation.id=$1 and observation.organization_id=$2 and observation.project_id=$3`,
      [observationId,parameterOrganizationId(auth),property.projectId],
    )).rows;
    if (bound.length !== 1) throw new Error("DTS observation provenance is unavailable");
    const input: CurrentDtsCompatibleSourceInput = {organizationId:parameterOrganizationId(auth),
      observationId,...bound[0]!};
    let proof: ExactDtsSourceProof;
    if (propertyProof) {
      proof = propertyProof;
    } else {
      const source = await readCurrentDtsCompatibleSource(tx,objectStore,auth,input,() => prepare(identity));
      if (source.status !== "current") throw new Error(`DTS evidence source is ${source.status}${source.status==="unavailable"?`: ${source.reason}`:""}`);
      verifyCompatibleValue(parsed, source.compatibleProof.value);
      proof = source.observationProof;
    }
    if (unknownOwned) {
      const evidence = await ingestSourceBoundEvidenceInTransaction(tx, {
        organizationId: parameterOrganizationId(auth), sourceIdentity: `dts-owned-node:${observationId}:${property.nodeName}`,
        catalogReleaseId: pin.id, matcherRevision: subjectMatcherRevision, matcherOutput: { status: "unknown" },
        evidence: { nodeType: property.nodeName, sourceProof: JSON.parse(JSON.stringify(proof)) },
      }, { kind: "review", observationId, projectId: property.projectId, configRevisionId });
      observationsWithReview.add(observationId);
      candidateCount++;
      if (evidence.status === "ingested") newEvidenceCount++;
    }
    if (relations && mode === "managed") {
      await ingestSourceBoundEvidenceInTransaction(tx,{
        organizationId:parameterOrganizationId(auth),
        sourceIdentity:`dts-continuity:${configRevisionId}:${property.logicalNodeId}`,
        catalogReleaseId:pin.id,matcherRevision:subjectMatcherRevision,
        matcherOutput:{status:"ambiguous"},
        evidence:{kind:"logical-continuity-decision-needed",priorNodeEquivalent:false,
          relations:JSON.parse(JSON.stringify(relations)),sourceProof:JSON.parse(JSON.stringify(proof))},
      },{kind:"review",observationId,projectId:property.projectId,configRevisionId});
      observationsWithReview.add(observationId);
    }
    for (const compatible of selectors) {
      const matched = matches.get(compatible)!;
      if (completeMatch.status !== "ambiguous" && matched.status === "matched" && matched.subject.kind === "driver") continue;
      const unregistered = matched.status === "unknown" || (matched.status === "matched" && matched.subject.kind !== "driver");
      if (mode === "managed" && unregistered) continue;
      if (mode === "discover" && !unregistered) continue;
      const status = completeMatch.status === "ambiguous" || matched.status === "ambiguous" ? "ambiguous"
        : matched.status === "retired" ? "retired-registration-observed" : "unknown";
      const evidence = await ingestSourceBoundEvidenceInTransaction(tx,{
        organizationId:parameterOrganizationId(auth),
        sourceIdentity:`dts-compatible:${observationId}:${compatible}`,
        catalogReleaseId:pin.id,matcherRevision:subjectMatcherRevision,
        matcherOutput:{status},evidence:{compatible},
      },{kind:"review",observationId,
        projectId:property.projectId,configRevisionId});
      observationsWithReview.add(observationId);
      if (mode === "discover") {
        candidateCount++;
        if (evidence.status === "ingested") newEvidenceCount++;
      }
    }
  }
  await flushManaged();
  if (mode === "managed" && unanchoredCandidates.size) {
    const propertylessCandidates = [...unanchoredCandidates];
    const member = (await tx.query<{ fileId: string; fileVersionId: string }>(
      `select file_id as "fileId",file_version_id as "fileVersionId" from dts_config_revision_members
       where config_revision_id=$1 order by sort_order,id limit 1`, [configRevisionId],
    )).rows[0];
    if (!member) throw new ApiError("CONFLICT", "DTS continuity revision has no source members.", { reason: "source-proof-invalid" });
    const identity = { organizationId: parameterOrganizationId(auth), ...revision[0]!, configRevisionId, ...member };
    const prepared = await prepare(identity);
    const { source } = readPreparedDtsReviewProof(prepared, tx, objectStore, identity);
    const sourceMembers = source.members.map(entry => ({
      fileId: entry.fileId, fileVersionId: entry.fileVersionId,
      sourceName: entry.sourceName, sourceDigest: `sha256:${entry.checksum.replace(/^sha256:/, "")}`,
    }));
    const nodes = (await tx.query<{ logicalNodeId: string; logicalNodeRevisionId: string; nodeLocator: string }>(
      `select logical_node_id as "logicalNodeId",id as "logicalNodeRevisionId",node_locator as "nodeLocator"
       from dts_logical_node_revisions where config_revision_id=$1 and logical_node_id=any($2::text[])`,
      [configRevisionId,propertylessCandidates],
    )).rows;
    const nodesById = new Map(nodes.map(node => [node.logicalNodeId, node]));
    for (const logicalNodeId of propertylessCandidates) {
      const node = nodesById.get(logicalNodeId);
      const relations = continuityByCandidate.get(logicalNodeId)!;
      if (!node || relations.some((relation) => !relation.continuity.candidates.some((candidate) =>
        candidate.logicalNodeId === logicalNodeId && candidate.nodeLocator === node.nodeLocator))) {
        throw new ApiError("CONFLICT", "DTS continuity candidate is absent from its exact revision.", { reason: "source-proof-invalid" });
      }
      const evidence = await ingestSourceBoundEvidenceInTransaction(tx,{
        organizationId:parameterOrganizationId(auth),sourceIdentity:`dts-continuity:${configRevisionId}:${logicalNodeId}`,
        catalogReleaseId:pin.id,matcherRevision:subjectMatcherRevision,matcherOutput:{status:"ambiguous"},
        evidence:{kind:"logical-continuity-decision-needed",priorNodeEquivalent:false,
          relations:JSON.parse(JSON.stringify(relations)),
          sourceRevision:{organizationId:parameterOrganizationId(auth),...revision[0]!,configRevisionId,...node},
          sourceMembers},
      },{kind:"revision-review",projectId:revision[0]!.projectId,configRevisionId,logicalNodeId,objectStore,prepared});
      reviewEvidenceIds.push(evidence.id);
    }
  }
  const finalPin = await captureCurrentCatalogPin(pool);
  if (!finalPin || finalPin.id !== pin.id || finalPin.digest !== pin.digest) {
    throw new Error("Catalog release changed during DTS evidence production");
  }
  if (observationsWithReview.size || reviewEvidenceIds.length) {
    const materialized = await materializeReviewItemsInTransaction(tx,parameterOrganizationId(auth),pin,[...observationsWithReview],reviewEvidenceIds);
    if (!materialized.ok) throw new Error(`Review evidence grouping failed: ${materialized.error.kind}`);
  }
  return { revisionId: configRevisionId, catalogReleaseId: pin.id, candidateCount, newEvidenceCount };
}
