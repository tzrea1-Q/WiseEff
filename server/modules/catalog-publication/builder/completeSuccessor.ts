import { logCatalogPersistenceFailure } from "../../../observability/catalogPublicationStages";
import {
  CatalogReleaseDigest,
  CatalogReleaseId,
  DefinitionRevisionId,
  ParameterDefinitionId,
  parseCanonicalCompatibleSelector,
  parseCanonicalConfigurationSchemaId,
  parseCanonicalNodeName,
  parseCanonicalPropertyKey,
  serializeContract,
  type ContractJsonValue,
} from "../../parameter-catalog-contract/index";
import { createCatalogReleaseDigestValidator, freezeCatalogJson, isInstallChainToolchain, validateIdentityAppendDigest } from "../../catalog-kernel/compiler/index";
import { CATALOG_INSTALL_CHAIN_CAPABILITY_REVISION } from "./types";
import type {
  CatalogReleaseBundle,
  CatalogReleaseDefinitionDocument,
  CatalogReleaseDocument,
  CatalogReleaseNode,
  CatalogReleaseSubjectDocument,
} from "../../catalog-kernel/compiler/types";
import { CATALOG_PUBLICATION_COORDINATOR_ROLE, quoteIdent } from "../../catalog-kernel/security/catalogRoleManifest";
import type { Database } from "../../../shared/database/client";
import {
  getArtifactByDigest as loadArtifactByDigest,
  persistArtifact as storePersistArtifact,
  persistCandidate as storePersistCandidate,
  sha256DigestOfBytes,
} from "../persistence/store";
import type {
  CatalogPublicationStoreError,
  JsonObject,
  PersistArtifactInput,
  PersistCandidateInput,
  PreviewSnapshot,
} from "../persistence/types";
import {
  CATALOG_CAPABILITY_ALLOW_LIST,
  CATALOG_CAPABILITY_CONTRACT_REVISION,
  CATALOG_STANDALONE_SUBJECT_CAPABILITY_REVISION,
  CATALOG_SUBJECT_OWNER_CAPABILITY_REVISION,
  CATALOG_SUBJECT_IDENTITY_CAPABILITY_REVISION,
  CATALOG_SUBJECT_RULES_CAPABILITY_REVISION,
  validateSupportedDefinitionContent,
  validateDtsExamples,
} from "./capabilities";
import {
  canonicalDigest,
  encodeBundleBytes,
  parseBundleBytes,
  refreshSuccessorSource,
  revisionContentModel,
  sortDocuments,
  targetReleaseOf,
} from "./bundleCodec";
import type {
  BuildCompleteSuccessorError,
  BuildCompleteSuccessorInput,
  BuildCompleteSuccessorResult,
  BuilderPersistRequest,
  CapabilityContract,
  CatalogImpactReport,
  ChangedDefinitionImpactEntry,
  CreateSubjectWithDefinitionsChange,
  DefinitionImpactEntry,
  FrozenDefinitionAllocation,
  FrozenPublicationIdentity,
  CatalogChange,
  DefinitionLifecycleChange,
  ReviseDefinitionChange,
  SuccessorBuildValue,
  SupportedDefinitionContent,
} from "./types";
import { preparedPredecessorBundle } from "./preparedPredecessor";
import { subjectIdentityProvenance } from "../../catalog-kernel/compiler/subjectIdentity";
import { appendPreviewSnapshot, onlyDefinitionEdits, onlyDriverCreations, publicationHistoryCapabilities } from "./identitySnapshot";
import { applySubjectIdentityChange } from "./subjectIdentity";
import { applySubjectRulesChange } from "./subjectRules";

const SHA256_DIGEST = /^sha256:[0-9a-f]{64}$/;
const CREATE_DEFINITION_KEYS = new Set(["op", "subjectId", "propertyKey", "content"]);
const CREATE_SUBJECT_KEYS = new Set([
  "op",
  "kind",
  "canonicalKey",
  "selector",
  "definitions",
  "nature",
  "cardinality",
  "ownerSubjectId",
]);
const REVISE_KEYS = new Set(["op", "definitionId", "class", "content", "successorDefinitionId", "reason"]);
const LIFECYCLE_CHANGE_KEYS = new Set(["op", "definitionId", "class", "content", "reason"]);
const SELECTOR_KEYS = new Set(["kind", "value"]);
const DECLARE_OWNER_KEYS = new Set(["op", "subjectId", "ownerSubjectId"]);
const NESTED_DEFINITION_KEYS = new Set(["propertyKey", "content"]);
const DRIVER_NATURES = new Set(["physical-device", "logical-service"]);
const DRIVER_CARDINALITIES = new Set(["multiple", "singleton-per-project"]);

/**
 * Deterministic change ordering. Lifecycle operations sort with revisions of the
 * same definition so a retire and a content revise of one definition cannot
 * interleave arbitrarily.
 */
const changeSortKey = (change: CatalogChange): string => {
  if (change.op === "create-definition") {
    return `create\0${change.subjectId}\0${change.propertyKey}`;
  }
  if (change.op === "revise-definition") {
    return `revise\0${change.definitionId}`;
  }
  if (change.op === "retire-definition" || change.op === "restore-definition") {
    return `revise\0${change.definitionId}`;
  }
  if (change.op === "declare-subject-owner") return `zz-owner\0${change.subjectId}`;
  return "canonicalKey" in change ? `subject\0${change.canonicalKey}` : `identity\0${change.subjectId}`;
};

const ok = <T>(value: T): { readonly ok: true; readonly value: T } => ({ ok: true, value });
const fail = (error: BuildCompleteSuccessorError): BuildCompleteSuccessorResult => ({
  ok: false,
  error,
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const extraKeys = (value: Record<string, unknown>, allowed: ReadonlySet<string>): string[] =>
  Object.keys(value).filter((key) => !allowed.has(key)).sort();

const naturalKey = (subjectId: string, propertyKey: string): string =>
  `${subjectId}\0${propertyKey}`;

const asJsonObject = (value: unknown): JsonObject => {
  if (!isRecord(value)) {
    throw new TypeError("expected json object");
  }
  return value as JsonObject;
};

export function impactSummaryFromReport(impact: CatalogImpactReport): {
  readonly addedDefinitionCount: number;
  readonly changedDefinitionCount: number;
  readonly addedSubjectCount: number;
  readonly addedSubjectIds?: readonly string[];
} {
  const addedSubjectIds = [...impact.subjects.added];
  return {
    addedDefinitionCount: impact.definitions.added.length,
    changedDefinitionCount: impact.definitions.changed.length,
    addedSubjectCount: addedSubjectIds.length,
    ...(addedSubjectIds.length > 0 ? { addedSubjectIds } : {}),
  };
}

const capabilityContract = (changeSet: readonly CatalogChange[], documents: readonly CatalogReleaseDocument[], hasSubjectRules: boolean, hasDtsExamples: boolean, installChain: boolean): CapabilityContract => {
  const { dtsHotReload, ...legacyIdentity } = CATALOG_CAPABILITY_ALLOW_LIST;
  const identity = documents.some(doc => doc.kind === "definition" && doc.content.revision.supportsDtsHotReload !== undefined)
    ? { ...legacyIdentity, dtsHotReload } : legacyIdentity;
  const { maxDtsExamples, maxDtsExampleChars, ...legacyBudgets } = identity.budgets;
  const budgets = hasDtsExamples ? { ...legacyBudgets, maxDtsExamples, maxDtsExampleChars } : legacyBudgets;
  const revision = installChain ? CATALOG_INSTALL_CHAIN_CAPABILITY_REVISION : hasSubjectRules
    ? CATALOG_SUBJECT_RULES_CAPABILITY_REVISION
    : documents.some(subjectIdentityProvenance) ? CATALOG_SUBJECT_IDENTITY_CAPABILITY_REVISION
    : documents.some((document) => document.kind === "subject" && document.content.ownerSubjectId)
    ? CATALOG_SUBJECT_OWNER_CAPABILITY_REVISION : changeSet.some((change) => change.op === "create-subject")
    ? CATALOG_STANDALONE_SUBJECT_CAPABILITY_REVISION : CATALOG_CAPABILITY_CONTRACT_REVISION;
  return {
    revision,
    allowListId: identity.id,
    allowListDigest: canonicalDigest({ ...identity, revision, budgets } as unknown as ContractJsonValue),
    valueTypes: [...identity.valueTypes],
    units: [...identity.units],
  };
};

const canonicalPublishedAt = (value: string): boolean => {
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return false;
  return new Date(parsed).toISOString().replace(/\.000Z$/u, "Z") === value;
};

const loadPredecessor = async (
  input: BuildCompleteSuccessorInput,
  validateDigest: ReturnType<typeof createCatalogReleaseDigestValidator>,
): Promise<
  | {
      readonly ok: true;
      readonly bundle: CatalogReleaseBundle;
      readonly digest: string;
    }
  | { readonly ok: false; readonly error: BuildCompleteSuccessorError }
> => {
  const digest = input.predecessorArtifact.digest;
  if (!SHA256_DIGEST.test(digest)) {
    return { ok: false, error: { kind: "invalid-input", reason: "predecessor digest must be sha256:<64 lowercase hex>" } };
  }
  let bundle = preparedPredecessorBundle(input.predecessorArtifact);
  if (!bundle) {
    const parsed = await readPredecessorBytes(input);
    if (!parsed.ok) return parsed;
    bundle = parsed.bundle;
  }
  // Reusing JSON never skips source, lineage or aggregate-digest validation.
  const validated = validateDigest(bundle);
  if (!validated.ok) {
    return { ok: false, error: { kind: "predecessor-incomplete", cause: validated.error } };
  }
  if (validated.value.aggregateDigest !== digest) {
    return {
      ok: false,
      error: {
        kind: "artifact-digest-mismatch",
        expected: digest,
        actual: validated.value.aggregateDigest,
      },
    };
  }
  return { ok: true, bundle, digest };
};

const readPredecessorBytes = async (
  input: BuildCompleteSuccessorInput,
): Promise<{ readonly ok: true; readonly bundle: CatalogReleaseBundle }
  | { readonly ok: false; readonly error: BuildCompleteSuccessorError }> => {
  const digest = input.predecessorArtifact.digest;
  let bytes: Uint8Array | undefined =
    "bytes" in input.predecessorArtifact ? input.predecessorArtifact.bytes : undefined;
  if (bytes === undefined) {
    const db = input.persist?.db;
    const loader = input.persist?.ports?.getArtifactByDigest ?? loadArtifactByDigest;
    if (!db) {
      return { ok: false, error: { kind: "artifact-missing" } };
    }
    const loaded = await loader(db, digest);
    if (!loaded.ok) {
      return { ok: false, error: { kind: "artifact-missing" } };
    }
    if (loaded.value.artifactDigest !== digest) {
      return {
        ok: false,
        error: {
          kind: "artifact-digest-mismatch",
          expected: digest,
          actual: loaded.value.artifactDigest,
        },
      };
    }
    bytes = loaded.value.artifactBytes;
  }
  if (bytes.byteLength === 0) {
    return { ok: false, error: { kind: "artifact-missing" } };
  }
  const parsed = parseBundleBytes(bytes);
  if (!parsed.ok) {
    return {
      ok: false,
      error: { kind: "predecessor-incomplete", cause: { detail: parsed.detail } },
    };
  }
  return { ok: true, bundle: freezeCatalogJson(parsed.bundle) };
};

const definitionDocuments = (
  node: CatalogReleaseNode,
): CatalogReleaseDefinitionDocument[] =>
  node.documents.filter(
    (document): document is CatalogReleaseDefinitionDocument => document.kind === "definition",
  );

const subjectDocuments = (
  node: CatalogReleaseNode,
): CatalogReleaseSubjectDocument[] =>
  node.documents.filter(
    (document): document is CatalogReleaseSubjectDocument => document.kind === "subject",
  );

export const contentClassOf = (
  previous: CatalogReleaseDefinitionDocument["content"]["revision"],
  next: CatalogReleaseDefinitionDocument["content"]["revision"],
): "documentation" | "semantic" => {
  const previousSemantic = serializeContract({
    "/unit": previous.unit ?? null,
    "/supportsDtsHotReload": previous.supportsDtsHotReload === true,
    "/valueSchema": previous.valueSchema,
    "/matching": previous.matching,
    "/lifecycle": previous.lifecycle,
    "/successorDefinitionId": previous.successorDefinitionId ?? null,
  });
  const nextSemantic = serializeContract({
    "/unit": next.unit ?? null,
    "/supportsDtsHotReload": next.supportsDtsHotReload === true,
    "/valueSchema": next.valueSchema,
    "/matching": next.matching,
    "/lifecycle": next.lifecycle,
    "/successorDefinitionId": next.successorDefinitionId ?? null,
  });
  return previousSemantic === nextSemantic ? "documentation" : "semantic";
};

export const tighterConstraint = (
  previous: CatalogReleaseDefinitionDocument["content"]["revision"]["valueSchema"],
  next: CatalogReleaseDefinitionDocument["content"]["revision"]["valueSchema"],
): boolean => {
  const prevMin = typeof previous.minimum === "number" ? previous.minimum : undefined;
  const nextMin = typeof next.minimum === "number" ? next.minimum : undefined;
  const prevMax = typeof previous.maximum === "number" ? previous.maximum : undefined;
  const nextMax = typeof next.maximum === "number" ? next.maximum : undefined;
  if (nextMin !== undefined && (prevMin === undefined || nextMin > prevMin)) return true;
  if (nextMax !== undefined && (prevMax === undefined || nextMax < prevMax)) return true;
  return false;
};

const buildImpact = (
  predecessor: CatalogReleaseNode,
  successor: CatalogReleaseNode,
  requestedClasses: ReadonlyMap<string, "documentation" | "semantic"> = new Map(),
): CatalogImpactReport => {
  const predDefs = new Map(
    definitionDocuments(predecessor).map((document) => [document.content.id, document]),
  );
  const succDefs = new Map(
    definitionDocuments(successor).map((document) => [document.content.id, document]),
  );
  const added: DefinitionImpactEntry[] = [];
  const changed: ChangedDefinitionImpactEntry[] = [];
  const unchanged: DefinitionImpactEntry[] = [];
  let existingContractsTighten = false;
  const newMatchableProperties: CatalogImpactReport["matcher"]["newMatchableProperties"][number][] = [];
  let existingMatchRulesChanged = false;

  for (const [id, current] of [...succDefs.entries()].sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  )) {
    const previous = predDefs.get(id);
    const entry = {
      definitionId: current.content.id,
      subjectId: current.content.subjectId,
      propertyKey: current.content.propertyKey,
      revisionId: current.content.revision.id,
    };
    if (!previous) {
      added.push(entry);
      newMatchableProperties.push({
        subjectId: current.content.subjectId,
        propertyKey: current.content.propertyKey,
        sourceProperty: current.content.revision.matching.sourceProperty,
        selectorKind: current.content.revision.matching.selectorKind,
      });
      continue;
    }
    if (previous.content.revision.id === current.content.revision.id) {
      unchanged.push(entry);
      if (
        serializeContract(previous.content.revision.matching as unknown as ContractJsonValue) !==
        serializeContract(current.content.revision.matching as unknown as ContractJsonValue)
      ) {
        existingMatchRulesChanged = true;
      }
      continue;
    }
    changed.push({
      ...entry,
      previousRevisionId: previous.content.revision.id,
      contentClass: contentClassOf(previous.content.revision, current.content.revision),
      ...(requestedClasses.has(id) ? { requestedClass: requestedClasses.get(id) } : {}),
    });
    if (tighterConstraint(previous.content.revision.valueSchema, current.content.revision.valueSchema)) {
      existingContractsTighten = true;
    }
    if (
      serializeContract(previous.content.revision.matching as unknown as ContractJsonValue) !==
      serializeContract(current.content.revision.matching as unknown as ContractJsonValue)
    ) {
      existingMatchRulesChanged = true;
    }
  }

  const collectIds = (node: CatalogReleaseNode, kind: CatalogReleaseDocument["kind"]): string[] =>
    node.documents
      .filter((document) => document.kind === kind)
      .map((document) => document.content.id)
      .sort();

  const delta = (previous: readonly string[], current: readonly string[]) => {
    const prev = new Set(previous);
    const next = new Set(current);
    return {
      added: current.filter((id) => !prev.has(id)),
      unchanged: current.filter((id) => prev.has(id)),
      removed: previous.filter((id) => !next.has(id)),
    };
  };

  const subjects = delta(collectIds(predecessor, "subject"), collectIds(successor, "subject"));
  const changedSubjects = subjects.unchanged.filter((id) => {
    const before = predecessor.documents.find((document) => document.kind === "subject" && document.content.id === id);
    const after = successor.documents.find((document) => document.kind === "subject" && document.content.id === id);
    return before?.kind === "subject" && after?.kind === "subject"
      && (before.content.ownerSubjectId !== after.content.ownerSubjectId ||
        before.content.selector.value !== after.content.selector.value);
  });
  const aliases = delta(collectIds(predecessor, "alias"), collectIds(successor, "alias"));
  const previousAliases = new Map(predecessor.documents.flatMap(doc => doc.kind === "alias" ? [[doc.content.id, doc.content] as const] : []));
  const changedAliases = successor.documents.flatMap(doc => {
    if (doc.kind !== "alias") return [];
    const previous = previousAliases.get(doc.content.id);
    return previous && (previous.subjectId !== doc.content.subjectId || previous.lifecycle !== doc.content.lifecycle) ? [doc.content.id] : [];
  }).sort();
  const predSelectors = predecessor.documents.flatMap((document) => {
    if (document.kind === "subject") return [document.content.selector.value];
    if (document.kind === "alias") return [document.content.normalizedSelector];
    return [];
  });
  const succSelectors = successor.documents.flatMap((document) => {
    if (document.kind === "subject") return [document.content.selector.value];
    if (document.kind === "alias") return [document.content.normalizedSelector];
    return [];
  });
  const selectorDelta = delta([...new Set(predSelectors)].sort(), [...new Set(succSelectors)].sort());
  const newNodeType = successor.documents.some(
    (document) =>
      document.kind === "subject" &&
      document.content.kind === "node-type" &&
      !predecessor.documents.some(
        (previous) => previous.kind === "subject" && previous.content.id === document.content.id,
      ),
  );

  return {
    schemaVersion: "catalog-impact/v1",
    predecessor: {
      releaseId: predecessor.manifest.release.id,
      digest: predecessor.manifest.release.digest,
    },
    successor: {
      releaseId: successor.manifest.release.id,
      digest: successor.manifest.release.digest,
    },
    definitions: { added, changed, unchanged },
    subjects: {
      added: subjects.added,
      changed: changedSubjects,
      unchanged: subjects.unchanged.filter((id) => !changedSubjects.includes(id)),
    },
    aliases: {
      added: aliases.added,
      changed: changedAliases,
      unchanged: aliases.unchanged.filter(id => !changedAliases.includes(id)),
    },
    selectors: {
      added: selectorDelta.added,
      changed: [],
      removed: selectorDelta.removed,
    },
    matcher: {
      existingMatchRulesChanged,
      fallbackImpact: newNodeType || changedSubjects.length > 0 || changedAliases.length > 0 || selectorDelta.added.length > 0 || selectorDelta.removed.length > 0,
      newMatchableProperties,
    },
    existingContractsTighten,
    capabilityContractRevision: CATALOG_CAPABILITY_CONTRACT_REVISION,
  };
};

const allocationMap = (
  allocations: readonly FrozenDefinitionAllocation[],
): Map<string, FrozenDefinitionAllocation> => {
  const map = new Map<string, FrozenDefinitionAllocation>();
  for (const allocation of allocations) {
    map.set(naturalKey(allocation.subjectId, allocation.propertyKey), allocation);
  }
  return map;
};

const buildDefinitionDocument = (
  subject: CatalogReleaseSubjectDocument,
  propertyKey: string,
  content: SupportedDefinitionContent,
  allocation: FrozenDefinitionAllocation,
): CatalogReleaseDefinitionDocument => {
  const revision = {
    id: allocation.revisionId,
    number: 1,
    lifecycle: content.lifecycle ?? ("active" as const),
    displayName: content.displayName,
    documentation: content.documentation,
    ...(content.description != null ? { description: content.description } : {}),
    ...(content.unit != null ? { unit: content.unit } : {}),
    valueSchema: content.valueSchema,
    matching: {
      sourceProperty: propertyKey,
      selectorKind: subject.content.selector.kind,
    },
    ...(content.examples != null ? { examples: content.examples } : {}),
    ...(content.supportsDtsHotReload ? { supportsDtsHotReload: true } : {}),
    ...(content.dtsExamples != null ? { dtsExamples: content.dtsExamples } : {}),
    contentDigest: "sha256:" + "0".repeat(64),
  };
  revision.contentDigest = canonicalDigest(revisionContentModel(revision));
  const definitionContent = {
    id: allocation.definitionId,
    subjectId: subject.content.id,
    propertyKey,
    revision,
  };
  return {
    source: {
      path: "schemas/dts/catalog-release/typed-changeset.yaml",
      mediaType: "application/yaml",
      digest: "sha256:" + "0".repeat(64),
    },
    kind: "definition",
    normalizedDigest: canonicalDigest(definitionContent as unknown as ContractJsonValue),
    content: definitionContent,
  };
};

const applyCreateDefinition = (
  change: {
    readonly op?: "create-definition";
    readonly subjectId: string;
    readonly propertyKey: unknown;
    readonly content: unknown;
  },
  path: string,
  predecessorTarget: CatalogReleaseNode,
  documents: CatalogReleaseDocument[],
  allocations: Map<string, FrozenDefinitionAllocation>,
  claimedNaturalKeys: Set<string>,
): BuildCompleteSuccessorError | CatalogReleaseDefinitionDocument => {
  const extra = extraKeys(change as unknown as Record<string, unknown>, CREATE_DEFINITION_KEYS);
  if (extra.length > 0) {
    return { kind: "unsupported-catalog-capability", detail: "unknown-field", path: `${path}.${extra[0]}` };
  }
  const parsed = parseCanonicalPropertyKey(change.propertyKey);
  if (!parsed.ok) {
    return {
      kind: "invalid-property-key",
      propertyKey: typeof change.propertyKey === "string" ? change.propertyKey : "",
      reason: parsed.error,
    };
  }
  const content = validateSupportedDefinitionContent(change.content, `${path}.content`);
  if (!content.ok) return content.error;
  const subject = subjectDocuments(predecessorTarget).find(
    (document) => document.content.id === change.subjectId,
  ) ?? documents.find(
    (document): document is CatalogReleaseSubjectDocument =>
      document.kind === "subject" && document.content.id === change.subjectId,
  );
  if (!subject) {
    return { kind: "subject-not-found", subjectId: change.subjectId };
  }
  if (subject.content.lifecycle !== "active") {
    return { kind: "subject-not-active", subjectId: change.subjectId };
  }
  if (content.value.supportsDtsHotReload && subject.content.kind === "configuration-schema") {
    return { kind: "unsupported-catalog-capability", path: `${path}.content.supportsDtsHotReload`, detail: "dts-hot-reload-requires-dts-subject" };
  }
  const dtsExamples = validateDtsExamples(content.value.dtsExamples, `${path}.content.dtsExamples`, CATALOG_CAPABILITY_ALLOW_LIST, {
    propertyKey: parsed.value, subjectKind: subject.content.kind, schema: content.value.valueSchema,
  });
  if (!dtsExamples.ok) return dtsExamples.error;
  const key = naturalKey(subject.content.id, parsed.value);
  if (claimedNaturalKeys.has(key)) {
    return {
      kind: "conflict",
      reason: "duplicate-natural-key",
      subjectId: subject.content.id,
      propertyKey: parsed.value,
    };
  }
  const allocation = allocations.get(key);
  if (!allocation) {
    return { kind: "identity-allocation-missing", naturalKey: key };
  }
  claimedNaturalKeys.add(key);
  return buildDefinitionDocument(subject, parsed.value, content.value, allocation);
};

export const revisedDefinitionContent = (
  current: CatalogReleaseDefinitionDocument["content"]["revision"],
  content: SupportedDefinitionContent,
) => {
  const { description: oldDescription, unit: oldUnit, examples: oldExamples, dtsExamples: oldDtsExamples,
    supportsDtsHotReload: previousHotReload, ...retained } = current;
  const description = content.description === undefined ? oldDescription : content.description;
  const unit = content.unit === undefined ? oldUnit : content.unit;
  const examples = content.examples === undefined ? oldExamples : content.examples;
  const dtsExamples = content.dtsExamples === undefined ? oldDtsExamples : content.dtsExamples;
  // Preserve the original representation when an old omitted flag is explicitly re-saved as false.
  const supportsDtsHotReload = previousHotReload === undefined && content.supportsDtsHotReload === false
    ? undefined : content.supportsDtsHotReload ?? previousHotReload;
  return {
    ...retained,
    ...(supportsDtsHotReload !== undefined ? { supportsDtsHotReload } : {}),
    displayName: content.displayName,
    documentation: content.documentation,
    valueSchema: content.valueSchema,
    ...(description != null ? { description } : {}),
    ...(unit != null ? { unit } : {}),
    ...(examples != null ? { examples } : {}),
    ...(dtsExamples != null ? { dtsExamples } : {}),
  };
};

function validateRevisedDtsContent(
  current: CatalogReleaseDefinitionDocument, content: SupportedDefinitionContent, path: string,
) {
  const { propertyKey, revision } = current.content;
  const { selectorKind } = revision.matching;
  if (content.supportsDtsHotReload && selectorKind === "configuration-schema-id") {
    return { ok: false, error: { kind: "unsupported-catalog-capability", path: `${path}.content.supportsDtsHotReload`,
      detail: "dts-hot-reload-requires-dts-subject" } } as const;
  }
  return validateDtsExamples(
    content.dtsExamples === undefined ? revision.dtsExamples : content.dtsExamples,
    `${path}.content.dtsExamples`, CATALOG_CAPABILITY_ALLOW_LIST,
    { propertyKey,
      subjectKind: selectorKind === "configuration-schema-id" ? "configuration-schema" : selectorKind === "driver-compatible" ? "driver" : "node-type",
      schema: content.valueSchema },
  );
}

/**
 * Apply one reversible lifecycle change. The new revision keeps the permanent
 * identity, subject and property key, and only the lifecycle value (plus any
 * documentation-class content the caller supplied) differs. A change that would
 * not alter the revision is a typed no-op so the caller cannot mint an empty
 * successor.
 */
const applyDefinitionLifecycleChange = (
  change: DefinitionLifecycleChange,
  targetLifecycle: "retired" | "active",
  path: string,
  documents: CatalogReleaseDocument[],
  allocations: Map<string, FrozenDefinitionAllocation>,
):
  | BuildCompleteSuccessorError
  | { readonly kind: "noop"; readonly document: CatalogReleaseDefinitionDocument }
  | CatalogReleaseDefinitionDocument => {
  const extra = extraKeys(change as unknown as Record<string, unknown>, LIFECYCLE_CHANGE_KEYS);
  if (extra.length > 0) {
    return { kind: "unsupported-catalog-capability", detail: "unknown-field", path: `${path}.${extra[0]}` };
  }
  if (change.class !== undefined && change.class !== "documentation" && change.class !== "semantic") {
    return { kind: "invalid-input", reason: "lifecycle class must be documentation or semantic" };
  }
  const content = validateSupportedDefinitionContent(change.content, `${path}.content`);
  if (!content.ok) return content.error;
  const current = documents.find(
    (document): document is CatalogReleaseDefinitionDocument =>
      document.kind === "definition" && document.content.id === change.definitionId,
  );
  if (!current) {
    return { kind: "invalid-input", reason: `definition not found:${change.definitionId}` };
  }
  const validated = validateRevisedDtsContent(current, content.value, path);
  if (!validated.ok) return validated.error;
  if (current.content.revision.lifecycle === targetLifecycle) {
    return { kind: "noop", document: current };
  }
  const allocation = allocations.get(
    naturalKey(current.content.subjectId, current.content.propertyKey),
  );
  if (!allocation) {
    return {
      kind: "identity-allocation-missing",
      naturalKey: naturalKey(current.content.subjectId, current.content.propertyKey),
    };
  }
  const nextRevisionFields = {
    ...revisedDefinitionContent(current.content.revision, content.value),
    lifecycle: targetLifecycle,
  };
  const nextDigest = canonicalDigest(revisionContentModel(nextRevisionFields));
  const revision = {
    ...nextRevisionFields,
    id: allocation.revisionId,
    number: current.content.revision.number + 1,
    contentDigest: nextDigest,
  };
  const definitionContent = { ...current.content, revision };
  return {
    ...current,
    content: definitionContent,
    normalizedDigest: canonicalDigest(definitionContent as unknown as ContractJsonValue),
  };
};

const applyReviseDefinition = (
  change: ReviseDefinitionChange,
  path: string,
  documents: CatalogReleaseDocument[],
  allocations: Map<string, FrozenDefinitionAllocation>,
):
  | BuildCompleteSuccessorError
  | { readonly kind: "noop"; readonly document: CatalogReleaseDefinitionDocument }
  | CatalogReleaseDefinitionDocument => {
  const extra = extraKeys(change as unknown as Record<string, unknown>, REVISE_KEYS);
  if (extra.length > 0) {
    return { kind: "unsupported-catalog-capability", detail: "unknown-field", path: `${path}.${extra[0]}` };
  }
  if (change.class !== "documentation" && change.class !== "semantic") {
    return { kind: "invalid-input", reason: "revise class must be documentation or semantic" };
  }
  if (change.content === undefined && change.successorDefinitionId === undefined) {
    return { kind: "invalid-input", reason: "revision-content-required" };
  }
  const content = change.content === undefined ? undefined :
    validateSupportedDefinitionContent(change.content, `${path}.content`);
  if (content && !content.ok) return content.error;
  const current = documents.find(
    (document): document is CatalogReleaseDefinitionDocument =>
      document.kind === "definition" && document.content.id === change.definitionId,
  );
  if (!current) {
    return { kind: "invalid-input", reason: `definition not found:${change.definitionId}` };
  }
  if (content?.ok) {
    const validated = validateRevisedDtsContent(current, content.value, path);
    if (!validated.ok) return validated.error;
  }
  const revisionContent = current.content.revision;
  if (change.successorDefinitionId === change.definitionId) {
    return { kind: "invalid-input", reason: "definition-successor-invalid" };
  }
  if (change.successorDefinitionId !== undefined && revisionContent.lifecycle === "retired") {
    return { kind: "invalid-input", reason: "definition-retired" };
  }
  const revised = content?.ok ? revisedDefinitionContent(revisionContent, content.value) : revisionContent;
  const { successorDefinitionId: _previousSuccessor, ...withoutSuccessor } = revised;
  const successorDefinitionId = change.successorDefinitionId;
  const nextRevisionFields = successorDefinitionId === undefined ? revised : {
    ...withoutSuccessor,
    ...(successorDefinitionId === null
      ? { lifecycle: "active" as const }
      : { lifecycle: "deprecated" as const, successorDefinitionId }),
  };
  const previousDigest = canonicalDigest(revisionContentModel(current.content.revision));
  const nextDigest = canonicalDigest(revisionContentModel(nextRevisionFields));
  if (previousDigest === nextDigest) {
    return { kind: "noop", document: current };
  }
  const allocation = allocations.get(
    naturalKey(current.content.subjectId, current.content.propertyKey),
  );
  if (!allocation) {
    return {
      kind: "identity-allocation-missing",
      naturalKey: naturalKey(current.content.subjectId, current.content.propertyKey),
    };
  }
  const revision = {
    ...nextRevisionFields,
    id: allocation.revisionId,
    number: current.content.revision.number + 1,
    contentDigest: nextDigest,
  };
  const definitionContent = { ...current.content, revision };
  return {
    ...current,
    content: definitionContent,
    normalizedDigest: canonicalDigest(definitionContent as unknown as ContractJsonValue),
  };
};

class PersistRollback extends Error {
  readonly stage: "artifact" | "candidate";
  readonly cause: CatalogPublicationStoreError;

  constructor(stage: "artifact" | "candidate", cause: CatalogPublicationStoreError) {
    super("persist-failed");
    this.name = "PersistRollback";
    this.stage = stage;
    this.cause = cause;
  }
}

const isSessionDatabase = (value: unknown): value is Database =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as Database).transaction === "function" &&
  typeof (value as Database).query === "function";

export const persistSuccessorBuild = async (
  persist: BuilderPersistRequest,
  artifactInput: PersistArtifactInput,
  candidateInput: PersistCandidateInput,
): Promise<
  | SuccessorBuildValue["persistence"]
  | { readonly ok: false; readonly error: BuildCompleteSuccessorError }
> => {
  if (!isSessionDatabase(persist.db)) {
    return {
      ok: false,
      error: {
        kind: "invalid-input",
        reason: "persist requires a session-bound Database.transaction()",
      },
    };
  }
  const persistArtifactFn = persist.ports?.persistArtifact ?? storePersistArtifact;
  const persistCandidateFn = persist.ports?.persistCandidate ?? storePersistCandidate;
  // RootDatabase.query is pool-scoped; Database.transaction() is the session-bound seam.
  try {
    return await persist.db.transaction(async (tx) => {
      await tx.query(`set local role ${quoteIdent(CATALOG_PUBLICATION_COORDINATOR_ROLE)}`);
      const artifact = await persistArtifactFn(tx, artifactInput);
      if (!artifact.ok) {
        throw new PersistRollback("artifact", artifact.error);
      }
      const candidate = await persistCandidateFn(tx, candidateInput);
      if (!candidate.ok) {
        throw new PersistRollback("candidate", candidate.error);
      }
      return {
        kind: "persisted" as const,
        artifact: artifact.value,
        candidate: candidate.value,
      };
    });
  } catch (error) {
    logCatalogPersistenceFailure(error instanceof PersistRollback ? error.stage : "transaction", error);
    if (error instanceof PersistRollback) {
      return {
        ok: false,
        error: { kind: "persist-failed", stage: error.stage, cause: error.cause },
      };
    }
    return {
      ok: false,
      error: {
        kind: "persist-failed",
        stage: "transaction",
        cause: { detail: error instanceof Error ? error.message : "persist-transaction-failed" },
      },
    };
  }
};

export async function buildCompleteSuccessor(
  input: BuildCompleteSuccessorInput,
): Promise<BuildCompleteSuccessorResult> {
  return buildSuccessor(input);
}

export async function buildSuccessorFromSnapshot(input: BuildCompleteSuccessorInput, snapshot: PreviewSnapshot,
  verifySpelling?: (target: CatalogReleaseNode) => Promise<boolean>): Promise<BuildCompleteSuccessorResult> {
  const [change] = input.changeSet;
  const spelling = (snapshot.coversSubjectSpellings || verifySpelling) && input.changeSet.length === 1 &&
    (change.op === "rename-subject" || change.op === "set-subject-alias");
  const drivers = onlyDriverCreations(input.changeSet);
  if ((!spelling && !drivers && !onlyDefinitionEdits(input.changeSet)) ||
      snapshot.target.manifest.release.digest !== input.predecessorArtifact.digest || input.persist) {
    return fail({ kind: "invalid-input", reason: "invalid preview snapshot build" });
  }
  const result = await buildSuccessor(input, snapshot);
  if (spelling && verifySpelling && result.ok && result.value.kind === "successor") {
    const target = targetReleaseOf(result.value.artifact.bundle);
    if (!target || !await verifySpelling(target)) return fail({ kind: "predecessor-incomplete", cause: { detail: "unproven-spelling-history" } });
  }
  return result;
}

async function buildSuccessor(
  input: BuildCompleteSuccessorInput,
  snapshot?: PreviewSnapshot,
): Promise<BuildCompleteSuccessorResult> {
  const productPath = input.productPath ?? "m1";
  if (productPath !== "m1" && productPath !== "m2-core") {
    return fail({ kind: "invalid-input", reason: "productPath must be m1 or m2-core" });
  }
  if (input.persist && !isSessionDatabase(input.persist.db)) {
    return fail({
      kind: "invalid-input",
      reason: "persist requires a session-bound Database.transaction()",
    });
  }
  const validateDigest = createCatalogReleaseDigestValidator();
  const predecessor = snapshot ? { ok: true as const, digest: input.predecessorArtifact.digest,
    bundle: { schemaVersion: "1.0.0" as const, targetReleaseId: snapshot.target.manifest.release.id, releases: [snapshot.target] } }
    : await loadPredecessor(input, validateDigest);
  if (!predecessor.ok) return fail(predecessor.error);

  const predecessorTarget = targetReleaseOf(predecessor.bundle);
  if (!predecessorTarget) {
    return fail({
      kind: "predecessor-incomplete",
      cause: { detail: "predecessor-target-missing" },
    });
  }

  const frozen: FrozenPublicationIdentity = input.frozenIdentity;
  if (!canonicalPublishedAt(frozen.publishedAt)) {
    return fail({ kind: "invalid-input", reason: "publishedAt must be canonical rfc3339 UTC seconds" });
  }
  if (input.changeSet.length === 0) {
    return fail({ kind: "invalid-input", reason: "changeSet must not be empty" });
  }
  if (input.changeSet.length > CATALOG_CAPABILITY_ALLOW_LIST.budgets.maxChangeSetOps) {
    return fail({
      kind: "unsupported-catalog-capability",
      detail: "resource-budget-exceeded",
      path: "changeSet",
    });
  }

  const allocations = allocationMap(frozen.definitions);
  const claimedNaturalKeys = new Set(
    definitionDocuments(predecessorTarget).map((document) =>
      naturalKey(document.content.subjectId, document.content.propertyKey),
    ),
  );
  const documents: CatalogReleaseDocument[] = predecessorTarget.documents.map((document) =>
    structuredClone(document),
  );

  const sortedChanges = [...input.changeSet].sort((left, right) => {
    const leftKey = changeSortKey(left);
    const rightKey = changeSortKey(right);
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });

  let noopRevise: CatalogReleaseDefinitionDocument | null = null;
  const requestedClasses = new Map<string, "documentation" | "semantic">();

  for (const [index, change] of sortedChanges.entries()) {
    const path = `changeSet[${index}]`;
    if (!isRecord(change) || typeof change.op !== "string") {
      return fail({ kind: "invalid-input", reason: "change op must be a tagged union member" });
    }
    if (productPath !== "m2-core" && change.op !== "create-definition") {
      return fail({ kind: "unsupported-change-op", op: change.op });
    }
    if (change.op === "rename-subject" || change.op === "set-subject-alias") {
      if (input.changeSet.length !== 1) {
        return fail({ kind: "invalid-input", reason: "subject identity corrections are published individually" });
      }
      const error = applySubjectIdentityChange(change, documents, frozen.releaseId);
      if (error) return fail(error);
      continue;
    }
    if (change.op === "set-driver-defaults" || change.op === "change-subject-owner" || change.op === "retire-subject" ||
      change.op === "restore-subject" || change.op === "replace-subject-kind") {
      if (input.changeSet.length !== 1) {
        return fail({ kind: "invalid-input", reason: "subject corrections are published individually" });
      }
      const error = applySubjectRulesChange(change, documents, frozen.releaseId);
      if (error) return fail(error);
      continue;
    }
    if (change.op === "declare-subject-owner") {
      if (extraKeys(change as unknown as Record<string, unknown>, DECLARE_OWNER_KEYS).length
        || typeof change.subjectId !== "string" || typeof change.ownerSubjectId !== "string") {
        return fail({ kind: "invalid-input", reason: "invalid subject owner declaration" });
      }
      const target = documents.find((document) => document.kind === "subject" && document.content.id === change.subjectId);
      const owner = documents.find((document) => document.kind === "subject" && document.content.id === change.ownerSubjectId);
      if (target?.kind !== "subject" || target.content.kind !== "node-type" || target.content.ownerSubjectId
        || owner?.kind !== "subject" || owner.content.kind !== "driver" || owner.content.lifecycle !== "active") {
        return fail({ kind: "invalid-input", reason: "owner declaration requires an unowned node type and active driver" });
      }
      const position = documents.indexOf(target);
      documents[position] = { ...target, content: { ...target.content, ownerSubjectId: change.ownerSubjectId } };
      continue;
    }
    if (change.op === "revise-definition" || change.op === "retire-definition" || change.op === "restore-definition") {
      const definition = documents.find((document) => document.kind === "definition" && document.content.id === change.definitionId);
      if (definition?.kind === "definition") {
        const subjectId = definition.content.subjectId;
        const subject = documents.find((document) => document.kind === "subject" && document.content.id === subjectId);
        if (subject?.kind !== "subject") return fail({ kind: "subject-not-found", subjectId });
        if (subject.content.lifecycle !== "active") return fail({ kind: "subject-not-active", subjectId });
      }
    }
    if (change.op === "create-definition") {
      const created = applyCreateDefinition(
        change,
        path,
        predecessorTarget,
        documents,
        allocations,
        claimedNaturalKeys,
      );
      if ("kind" in created && created.kind !== "definition") {
        return fail(created);
      }
      documents.push(created as CatalogReleaseDefinitionDocument);
      continue;
    }
    if (change.op === "retire-definition" || change.op === "restore-definition") {
      const targetLifecycle = change.op === "retire-definition" ? "retired" : "active";
      const next = applyDefinitionLifecycleChange(
        change,
        targetLifecycle,
        path,
        documents,
        allocations,
      );
      if ("kind" in next && next.kind !== "definition" && next.kind !== "noop") {
        return fail(next as BuildCompleteSuccessorError);
      }
      if ("kind" in next && next.kind === "noop") {
        noopRevise = next.document;
        continue;
      }
      const applied = next as CatalogReleaseDefinitionDocument;
      requestedClasses.set(applied.content.id, change.class ?? "semantic");
      const position = documents.findIndex(
        (document) => document.kind === "definition" && document.content.id === applied.content.id,
      );
      if (position >= 0) documents[position] = applied;
      continue;
    }
    if (change.op === "revise-definition") {
      const revised = applyReviseDefinition(change, path, documents, allocations);
      if ("kind" in revised && revised.kind !== "definition" && revised.kind !== "noop") {
        return fail(revised as BuildCompleteSuccessorError);
      }
      if ("kind" in revised && revised.kind === "noop") {
        noopRevise = revised.document;
        continue;
      }
      const next = revised as CatalogReleaseDefinitionDocument;
      requestedClasses.set(next.content.id, change.class);
      const position = documents.findIndex(
        (document) => document.kind === "definition" && document.content.id === next.content.id,
      );
      if (position >= 0) documents[position] = next;
      continue;
    }
    if (change.op === "create-subject-with-definitions" || change.op === "create-subject") {
      const extra = extraKeys(change as unknown as Record<string, unknown>, CREATE_SUBJECT_KEYS);
      if (change.op === "create-subject" && "definitions" in change) extra.push("definitions");
      if (extra.length > 0) {
        return fail({
          kind: "unsupported-catalog-capability",
          detail: "unknown-field",
          path: `${path}.${extra[0]}`,
        });
      }
      const subjectChange: CreateSubjectWithDefinitionsChange = change.op === "create-subject"
        ? { ...change, op: "create-subject-with-definitions", definitions: [] } : change;
      if (
        subjectChange.kind !== "driver" &&
        subjectChange.kind !== "node-type" &&
        subjectChange.kind !== "configuration-schema"
      ) {
        return fail({
          kind: "invalid-input",
          reason: "subject kind must be driver, node-type or configuration-schema",
        });
      }
      if (!isRecord(subjectChange.selector) || extraKeys(subjectChange.selector, SELECTOR_KEYS).length > 0) {
        return fail({
          kind: "unsupported-catalog-capability",
          detail: "unknown-field",
          path: `${path}.selector`,
        });
      }
      const expectedSelectorKind =
        subjectChange.kind === "driver"
          ? "driver-compatible"
          : subjectChange.kind === "node-type"
            ? "node-type-name"
            : "configuration-schema-id";
      if (subjectChange.selector.kind !== expectedSelectorKind) {
        return fail({
          kind: "invalid-input",
          reason: "selector kind must match subject kind",
        });
      }
      if (subjectChange.kind === "driver") {
        if (
          !DRIVER_NATURES.has(subjectChange.nature ?? "") ||
          !DRIVER_CARDINALITIES.has(subjectChange.cardinality ?? "")
        ) {
          return fail({
            kind: "invalid-input",
            reason: "driver nature and cardinality are required",
          });
        }
      } else if (subjectChange.nature !== undefined || subjectChange.cardinality !== undefined) {
        return fail({
          kind: "invalid-input",
          reason: `${subjectChange.kind} must not declare driver nature or cardinality`,
        });
      }
      if (subjectChange.ownerSubjectId !== undefined) {
        const owner = documents.find((document) => document.kind === "subject" && document.content.id === subjectChange.ownerSubjectId);
        if (subjectChange.kind !== "node-type" || owner?.kind !== "subject" || owner.content.kind !== "driver" || owner.content.lifecycle !== "active") {
          return fail({ kind: "invalid-input", reason: "node owner must be an active driver" });
        }
      }
      const selectorParsed =
        subjectChange.selector.kind === "driver-compatible"
          ? parseCanonicalCompatibleSelector(subjectChange.selector.value)
          : subjectChange.selector.kind === "node-type-name"
            ? parseCanonicalNodeName(subjectChange.selector.value)
            : subjectChange.selector.kind === "configuration-schema-id"
              ? parseCanonicalConfigurationSchemaId(subjectChange.selector.value)
              : { ok: false as const, error: "invalid-syntax" as const };
      if (!selectorParsed.ok) {
        return fail({ kind: "invalid-input", reason: `selector-${selectorParsed.error}` });
      }
      const subjectAllocation = (frozen.subjects ?? []).find(
        (entry) => entry.canonicalKey === subjectChange.canonicalKey && entry.ownerSubjectId === subjectChange.ownerSubjectId,
      );
      if (!subjectAllocation) {
        return fail({
          kind: "identity-allocation-missing",
          naturalKey: subjectChange.canonicalKey,
        });
      }
      const existingSubjectIds = new Set(
        documents
          .filter((document): document is CatalogReleaseSubjectDocument => document.kind === "subject")
          .map((document) => document.content.id),
      );
      if (existingSubjectIds.has(subjectAllocation.subjectId)) {
        return fail({
          kind: "conflict",
          reason: "duplicate-canonical-key",
          subjectId: subjectAllocation.subjectId,
          canonicalKey: subjectChange.canonicalKey,
        });
      }
      const existingCanonicalKeys = new Set(
        documents
          .filter((document): document is CatalogReleaseSubjectDocument => document.kind === "subject")
          .filter((document) => document.content.ownerSubjectId === subjectChange.ownerSubjectId)
          .map((document) => document.content.canonicalKey),
      );
      if (existingCanonicalKeys.has(subjectChange.canonicalKey)) {
        return fail({
          kind: "conflict",
          reason: "duplicate-canonical-key",
          canonicalKey: subjectChange.canonicalKey,
        });
      }
      const claimedSelectors = new Set(
        documents.flatMap((document) => {
          if (document.kind === "subject" && document.content.ownerSubjectId === subjectChange.ownerSubjectId) return [document.content.selector.value];
          if (document.kind === "alias" && documents.some((subject) => subject.kind === "subject"
            && subject.content.id === document.content.subjectId && subject.content.ownerSubjectId === subjectChange.ownerSubjectId)) return [document.content.normalizedSelector];
          return [];
        }),
      );
      if (claimedSelectors.has(selectorParsed.value)) {
        return fail({
          kind: "conflict",
          reason: "duplicate-selector",
          selector: selectorParsed.value,
        });
      }
      const subjectContent = {
        id: subjectAllocation.subjectId,
        kind: subjectChange.kind,
        canonicalKey: subjectChange.canonicalKey,
        ...(subjectChange.ownerSubjectId ? { ownerSubjectId: subjectChange.ownerSubjectId } : {}),
        lifecycle: "active" as const,
        selector: {
          kind: subjectChange.selector.kind,
          value: selectorParsed.value,
          provenance: { source: "typed-changeset" },
        },
        subtype:
          subjectChange.kind === "driver"
            ? {
                nature: subjectChange.nature as "physical-device" | "logical-service",
                cardinality: { kind: subjectChange.cardinality as "multiple" | "singleton-per-project" },
              }
            : {},
        tombstone: null,
      };
      const subjectDocument: CatalogReleaseSubjectDocument = {
        source: {
          path: "schemas/dts/catalog-release/typed-changeset.yaml",
          mediaType: "application/yaml",
          digest: "sha256:" + "0".repeat(64),
        },
        kind: "subject",
        normalizedDigest: canonicalDigest(subjectContent as unknown as ContractJsonValue),
        content: subjectContent,
      };
      documents.push(subjectDocument);
      if (!Array.isArray(subjectChange.definitions)) {
        return fail({ kind: "invalid-input", reason: "nested definitions must be an array" });
      }
      for (const [nestedIndex, nested] of subjectChange.definitions.entries()) {
        if (!isRecord(nested) || extraKeys(nested, NESTED_DEFINITION_KEYS).length > 0) {
          return fail({
            kind: "unsupported-catalog-capability",
            detail: "unknown-field",
            path: `${path}.definitions[${nestedIndex}]`,
          });
        }
        const nestedChange = {
          op: "create-definition" as const,
          subjectId: subjectAllocation.subjectId,
          propertyKey: nested.propertyKey,
          content: nested.content,
        };
        const created = applyCreateDefinition(
          nestedChange,
          `${path}.definitions[${nestedIndex}]`,
          predecessorTarget,
          documents,
          allocations,
          claimedNaturalKeys,
        );
        if ("kind" in created && created.kind !== "definition") {
          return fail(created);
        }
        documents.push(created as CatalogReleaseDefinitionDocument);
      }
      continue;
    }
    return fail({
      kind: "unsupported-change-op",
      op: typeof (change as { readonly op?: unknown }).op === "string"
        ? (change as { readonly op: string }).op
        : "unknown",
    });
  }

  if (noopRevise && input.changeSet.length === 1) {
    return ok({
      kind: "noop-revise",
      definitionId: ParameterDefinitionId(noopRevise.content.id),
      revisionId: DefinitionRevisionId(noopRevise.content.revision.id),
      predecessor: {
        releaseId: CatalogReleaseId(predecessorTarget.manifest.release.id),
        digest: predecessor.digest,
      },
    });
  }

  const successorDraft: CatalogReleaseNode = {
    manifest: {
      schemaVersion: "1.0.0",
      release: {
        id: frozen.releaseId,
        version: frozen.releaseVersion,
        sequence: predecessorTarget.manifest.release.sequence + 1,
        publishedAt: frozen.publishedAt,
        digest: "sha256:" + "0".repeat(64),
        predecessor: {
          id: predecessorTarget.manifest.release.id,
          digest: predecessor.digest,
        },
      },
      toolchain: {
        compiler: frozen.toolchain.compiler,
        jsonSchemaDialect: frozen.toolchain.jsonSchemaDialect,
        sourceFormat: frozen.toolchain.sourceFormat,
      },
      files: [],
      documents: [],
    },
    sources: [],
    documents: sortDocuments(documents),
  };
  const successor = refreshSuccessorSource(successorDraft);
  const bundle: CatalogReleaseBundle = {
    schemaVersion: "1.0.0",
    targetReleaseId: successor.manifest.release.id,
    releases: snapshot ? [successor] : [...predecessor.bundle.releases, successor],
  };
  const validated = snapshot ? validateIdentityAppendDigest(snapshot.target, successor) : validateDigest(bundle);
  if (!validated.ok) {
    return fail({
      kind: "invalid-release",
      phase: validated.error.phase,
      violations: validated.error.violations,
    });
  }
  // The compiler already proves the chain terminates at an active definition.
  // Authoring also needs that definition's subject to be currently usable.
  for (const change of input.changeSet) {
    if (change.op !== "revise-definition" || !change.successorDefinitionId) continue;
    let nextId: string | undefined = change.successorDefinitionId;
    while (nextId) {
      const definition = successor.documents.find(document => document.kind === "definition" && document.content.id === nextId);
      if (definition?.kind !== "definition") break;
      if (definition.content.revision.lifecycle === "active") {
        const owner = successor.documents.find(document => document.kind === "subject" && document.content.id === definition.content.subjectId);
        if (owner?.kind !== "subject" || owner.content.lifecycle !== "active") {
          return fail({ kind: "invalid-input", reason: "definition-successor-terminal-invalid" });
        }
        break;
      }
      nextId = definition.content.revision.successorDefinitionId;
    }
  }

  const history = snapshot ? appendPreviewSnapshot(snapshot, successor) : publicationHistoryCapabilities(bundle);
  const contract = capabilityContract(input.changeSet, successor.documents, history.hasSubjectRules, history.hasDtsExamples, isInstallChainToolchain(frozen.toolchain));
  const impact = { ...buildImpact(predecessorTarget, successor, requestedClasses), capabilityContractRevision: contract.revision };
  const impactReportDigest = canonicalDigest(impact as unknown as ContractJsonValue);
  // Choose the physical representation after validating the change and its impact.
  // A compact artifact references the same verified parent as the complete bundle.
  const storageFormat = snapshot ? "successor-v1" : input.storageFormat;
  const artifactBytes = encodeBundleBytes(storageFormat ? { ...bundle, releases: [successor] } : bundle);
  const toolchain = asJsonObject({
    compiler: frozen.toolchain.compiler,
    jsonSchemaDialect: frozen.toolchain.jsonSchemaDialect,
    sourceFormat: frozen.toolchain.sourceFormat,
  });
  const identityAllocation = asJsonObject({
    candidateId: frozen.candidateId,
    artifactId: frozen.artifactId,
    releaseId: frozen.releaseId,
    releaseVersion: frozen.releaseVersion,
    publishedAt: frozen.publishedAt,
    toolchain,
    definitions: frozen.definitions.map((allocation) => ({
      subjectId: allocation.subjectId,
      propertyKey: allocation.propertyKey,
      definitionId: allocation.definitionId,
      revisionId: allocation.revisionId,
    })),
    subjects: (frozen.subjects ?? []).map((allocation) => ({
      canonicalKey: allocation.canonicalKey,
      subjectId: allocation.subjectId,
      ...(allocation.ownerSubjectId ? { ownerSubjectId: allocation.ownerSubjectId } : {}),
    })),
    impactSummary: impactSummaryFromReport(impact),
  });
  const proposal = input.proposal ?? null;
  const artifact = {
    ...(storageFormat ? { storageFormat } : {}),
    id: frozen.artifactId,
    artifactDigest: validated.value.aggregateDigest,
    artifactBytes,
    bytesChecksum: sha256DigestOfBytes(artifactBytes),
    sourceKind: "typed-changeset" as const,
    targetReleaseId: CatalogReleaseId(successor.manifest.release.id),
    targetReleaseDigest: validated.value.aggregateDigest,
    predecessorReleaseId: CatalogReleaseId(predecessorTarget.manifest.release.id),
    predecessorReleaseDigest: CatalogReleaseDigest(predecessor.digest),
    toolchain,
    bundle,
  };
  const candidate = {
    id: frozen.candidateId,
    artifactId: frozen.artifactId,
    artifactDigest: validated.value.aggregateDigest,
    expectedBaseReleaseId: CatalogReleaseId(predecessorTarget.manifest.release.id),
    expectedBaseReleaseDigest: CatalogReleaseDigest(predecessor.digest),
    proposalId: proposal?.proposalId ?? null,
    proposalRevisionId: proposal?.proposalRevisionId ?? null,
    identityAllocation,
    impactReportDigest,
    capabilityContract: contract,
  };

  let persistence: SuccessorBuildValue["persistence"] = { kind: "not-requested" };
  if (input.persist) {
    const persisted = await persistSuccessorBuild(input.persist, artifact, candidate);
    if ("ok" in persisted && persisted.ok === false) {
      return fail(persisted.error);
    }
    persistence = persisted as Extract<SuccessorBuildValue["persistence"], { kind: "persisted" }>;
  }

  return ok({
    kind: "successor",
    artifact,
    candidate,
    impact,
    capabilityContract: contract,
    persistence,
  });
}
