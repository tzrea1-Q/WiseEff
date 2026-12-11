import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";

import { hashContractJson } from "../../parameter-catalog-contract/chunkedSerialization";
import {
  CatalogSubjectId,
  catalogReleaseViolationCodes,
  parseCanonicalPropertyKey,
  serializeContract,
  type CatalogReleaseViolation,
  type CatalogReleaseViolationCode,
  type ContractJsonValue,
} from "../../parameter-catalog-contract/index";

import type {
  CatalogReleaseBundle,
  CatalogReleaseDocument,
  CatalogReleaseNode,
} from "./types";
import { freezeCatalogJson, stableCatalogRules } from "./contractArtifacts";
import {
  isCatalogReleaseBundle,
  isValidJsonSchema202012,
} from "./schemaValidation";
import { deriveSourceDocuments, inspectSource, type CatalogSource, type SourceInspection } from "./sourceAuthority";
import type { StableCatalogRules } from "./stableRules";
import { isCorrectedIdentity, isCorrectedSubjectRules, parseCatalogSelector } from "./subjectIdentity";

export { isCatalogReleaseBundle } from "./schemaValidation";

export type CompilerValidationPhase = "source" | "compile" | "lineage";

export interface CompilerValidation {
  readonly source: readonly CatalogReleaseViolation[];
  readonly compile: readonly CatalogReleaseViolation[];
  readonly lineage: readonly CatalogReleaseViolation[];
}

const absent = { kind: "absent" } as const;

const violation = (input: {
  readonly code: CatalogReleaseViolationCode;
  readonly detail: string;
  readonly location?: string;
  readonly subjectId?: string;
}): CatalogReleaseViolation => ({
  code: input.code,
  location:
    input.location === undefined
      ? absent
      : { kind: "present", value: input.location },
  subjectId:
    input.subjectId === undefined
      ? absent
      : { kind: "present", value: CatalogSubjectId(input.subjectId) },
  detail: input.detail,
});

const safeRelativePath =
  /^(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/u;

const sourceLocation = (releaseId: string, path: string): string =>
  `release:${releaseId}/source:${path}`;

const countBy = <Value>(
  values: readonly Value[],
  key: (value: Value) => string,
): Map<string, { readonly count: number; readonly value: Value }> => {
  const result = new Map<
    string,
    { readonly count: number; readonly value: Value }
  >();
  for (const value of values) {
    const entryKey = key(value);
    const previous = result.get(entryKey);
    result.set(entryKey, {
      count: (previous?.count ?? 0) + 1,
      value: previous?.value ?? value,
    });
  }
  return result;
};

const validateSources = (
  releases: readonly CatalogReleaseNode[],
  inspections: WeakMap<CatalogSource, SourceInspection>,
  rules: StableCatalogRules["manifestRules"] = stableCatalogRules.manifestRules,
): CatalogReleaseViolation[] => {
  const violations: CatalogReleaseViolation[] = [];
  for (const node of releases) {
    const releaseId = node.manifest.release.id;
    const files = countBy(node.manifest.files, (entry) => entry.path);
    const sources = countBy(node.sources, (entry) => entry.path);
    const documentPaths = new Set(
      node.documents.map((document) => document.source.path),
    );
    const listedDocuments = countBy(
      node.manifest.documents,
      (entry) => `${entry.kind}:${entry.documentId}`,
    );
    const bundledDocuments = countBy(
      node.documents,
      (entry) => `${entry.kind}:${entry.content.id}`,
    );

    const parsedPublicationTime = Date.parse(node.manifest.release.publishedAt);
    if (
      Number.isNaN(parsedPublicationTime) ||
      new Date(parsedPublicationTime).toISOString().replace(/\.000Z$/u, "Z") !==
        node.manifest.release.publishedAt
    ) {
      violations.push(
        violation({
          code: "manifest-unreadable",
          location: `release:${releaseId}`,
          detail: "release-published-at-noncanonical",
        }),
      );
    }

    if (rules.exactDocumentSet)
      for (const [key, descriptorEntry] of listedDocuments) {
        const documentEntry = bundledDocuments.get(key);
        const descriptor = descriptorEntry.value;
        const location = `release:${releaseId}/${descriptor.kind}:${descriptor.documentId}`;
        if (!documentEntry) {
          violations.push(
            violation({
              code: "entry-missing",
              location,
              detail: "manifest-document-content-missing",
            }),
          );
          continue;
        }
        if (descriptorEntry.count !== documentEntry.count) {
          violations.push(
            violation({
              code: "schema-invalid",
              location,
              subjectId: documentSubjectId(documentEntry.value),
              detail: "manifest-document-identity-must-be-unique",
            }),
          );
          continue;
        }
        const document = documentEntry.value;
        if (
          rules.documentMatchPointers.some(
            ({ manifestPointer, documentPointer }) =>
              pointerValue(descriptor, manifestPointer) !==
              pointerValue(document, documentPointer),
          )
        ) {
          violations.push(
            violation({
              code: "schema-invalid",
              location,
              subjectId: documentSubjectId(document),
              detail: "manifest-document-reference-mismatch",
            }),
          );
        }
      }
    if (rules.exactDocumentSet)
      for (const [key, documentEntry] of bundledDocuments) {
        if (listedDocuments.has(key)) continue;
        const document = documentEntry.value;
        violations.push(
          violation({
            code: "entry-unlisted",
            location: `release:${releaseId}/${document.kind}:${document.content.id}`,
            subjectId: documentSubjectId(document),
            detail: "document-entry-not-listed-by-manifest",
          }),
        );
      }

    for (const path of new Set([
      ...files.keys(),
      ...sources.keys(),
      ...documentPaths,
    ])) {
      if (!safeRelativePath.test(path)) {
        violations.push(
          violation({
            code: "unsafe-entry-path",
            location: sourceLocation(releaseId, path),
            detail: "source-path-is-not-a-safe-relative-path",
          }),
        );
      }
    }

    for (const [path, fileEntry] of files) {
      const sourceEntry = sources.get(path);
      if (!sourceEntry) {
        if (!rules.exactSourceSet) continue;
        violations.push(
          violation({
            code: "entry-missing",
            location: sourceLocation(releaseId, path),
            detail: "manifest-source-entry-missing",
          }),
        );
        continue;
      }
      if (fileEntry.count !== 1 || sourceEntry.count !== 1) {
        violations.push(
          violation({
            code: "schema-invalid",
            location: sourceLocation(releaseId, path),
            detail: "source-path-must-be-unique",
          }),
        );
        continue;
      }
      const source = sourceEntry.value;
      const file = fileEntry.value;
      const bytes = Buffer.from(source.bytes, "base64");
      if (bytes.toString("base64") !== source.bytes) {
        violations.push(
          violation({
            code: "schema-invalid",
            location: sourceLocation(releaseId, path),
            detail: "source-bytes-must-use-canonical-padded-base64",
          }),
        );
        continue;
      }
      const actualDigest = `sha256:${createHash("sha256")
        .update(bytes)
        .digest("hex")}`;
      if (actualDigest !== file.digest) {
        violations.push(
          violation({
            code: "file-digest-mismatch",
            location: sourceLocation(releaseId, path),
            detail: "exact-source-bytes-digest-mismatch",
          }),
        );
      }
      const inspected = inspections.get(source) ?? inspectSource(source, bytes, actualDigest);
      inspections.set(source, inspected);
      if (!inspected.syntaxValid) {
        violations.push(
          violation({
            code: "manifest-unreadable",
            location: sourceLocation(releaseId, path),
            detail: "source-yaml-unreadable",
          }),
        );
      }
      if (
        source.mediaType !== file.mediaType ||
        source.mediaType !== "application/yaml" ||
        source.encoding !== "base64"
      ) {
        violations.push(
          violation({
            code: "schema-invalid",
            location: sourceLocation(releaseId, path),
            detail: "source-entry-contract-mismatch",
          }),
        );
      }
    }

    if (rules.exactSourceSet)
      for (const path of sources.keys()) {
        if (!files.has(path)) {
          violations.push(
            violation({
              code: "entry-unlisted",
              location: sourceLocation(releaseId, path),
              detail: "source-entry-not-listed-by-manifest",
            }),
          );
        }
      }
    if (rules.exactDocumentSet)
      for (const path of files.keys()) {
        if (!documentPaths.has(path)) {
          violations.push(
            violation({
              code: "entry-unlisted",
              location: sourceLocation(releaseId, path),
              detail: "manifest-source-has-no-document",
            }),
          );
        }
      }
    if (rules.exactDocumentSet)
      for (const path of documentPaths) {
        if (!files.has(path)) {
          violations.push(
            violation({
              code: "entry-unlisted",
              location: sourceLocation(releaseId, path),
              detail: "document-source-not-listed-by-manifest",
            }),
          );
        }
      }

    for (const document of node.documents) {
      const file = files.get(document.source.path)?.value;
      if (
        file &&
        rules.sourceMatchPointers.some(
          (pointer) =>
            pointerValue({ source: file }, pointer) !==
            pointerValue(document, pointer),
        )
      ) {
        violations.push(
          violation({
            code: "file-digest-mismatch",
            location: sourceLocation(releaseId, document.source.path),
            subjectId: documentSubjectId(document),
            detail: "document-source-reference-mismatch",
          }),
        );
      }
    }
  }
  return violations;
};

const violationOrder = new Map(
  catalogReleaseViolationCodes.map((code, index) => [code, index]),
);

export const orderViolations = (
  violations: readonly CatalogReleaseViolation[],
): readonly CatalogReleaseViolation[] =>
  [...violations].sort((left, right) => {
    const codeOrder =
      (violationOrder.get(left.code) ?? Number.MAX_SAFE_INTEGER) -
      (violationOrder.get(right.code) ?? Number.MAX_SAFE_INTEGER);
    if (codeOrder !== 0) return codeOrder;
    const leftLocation =
      left.location.kind === "present" ? left.location.value : "";
    const rightLocation =
      right.location.kind === "present" ? right.location.value : "";
    if (leftLocation !== rightLocation) {
      return leftLocation < rightLocation ? -1 : 1;
    }
    const leftSubject =
      left.subjectId.kind === "present" ? left.subjectId.value : "";
    const rightSubject =
      right.subjectId.kind === "present" ? right.subjectId.value : "";
    if (leftSubject !== rightSubject)
      return leftSubject < rightSubject ? -1 : 1;
    return left.detail < right.detail ? -1 : left.detail > right.detail ? 1 : 0;
  });

const documentSubjectId = (
  document: CatalogReleaseDocument,
): string | undefined =>
  document.kind === "subject"
    ? document.content.id
    : document.content.subjectId;

const subjectOwners = (releases: readonly CatalogReleaseNode[]): Map<string, string> => {
  const owners = new Map<string, string>();
  for (const release of releases) for (const document of release.documents) {
    if (document.kind === "subject" && document.content.ownerSubjectId) owners.set(document.content.id, document.content.ownerSubjectId);
  }
  return owners;
};

const selectorScope = (document: CatalogReleaseDocument, owners: ReadonlyMap<string, string>): string =>
  document.kind === "subject" ? owners.get(document.content.id) ?? ""
    : document.kind === "alias" ? owners.get(document.content.subjectId) ?? "" : "";

function lineageOwnerScopes(releases: readonly CatalogReleaseNode[]) {
  const firstCorrection = new Map<string, number>();
  const legacyOwners = new Map<string, string>();
  for (const release of orderedReleaseNodes(releases)) {
    for (const document of release.documents) {
      if (document.kind !== "subject") continue;
      const { id, ownerSubjectId } = document.content;
      if (isCorrectedSubjectRules(document, release) && !firstCorrection.has(id)) {
        firstCorrection.set(id, release.manifest.release.sequence);
      }
      if (ownerSubjectId && !firstCorrection.has(id)) legacyOwners.set(id, ownerSubjectId);
    }
  }
  return (release: CatalogReleaseNode) => {
    if (!firstCorrection.size) return legacyOwners;
    const owners = new Map(legacyOwners);
    for (const document of release.documents) {
      if (document.kind !== "subject") continue;
      const { id, ownerSubjectId } = document.content;
      if ((firstCorrection.get(id) ?? Infinity) > release.manifest.release.sequence) continue;
      if (ownerSubjectId) owners.set(id, ownerSubjectId);
      else owners.delete(id);
    }
    return owners;
  };
}

const validateDuplicateIdentities = (
  releases: readonly CatalogReleaseNode[],
  rules: StableCatalogRules["identityRules"] = stableCatalogRules.identityRules,
): CatalogReleaseViolation[] => {
  const violations: CatalogReleaseViolation[] = [];
  for (const release of releases) {
    const owners = subjectOwners([release]);
    for (const rule of rules) {
      if (!rule.uniquePerRelease) continue;
      const kind = rule.documentKind;
      const ids = new Set<string>();
      const naturalKeys = new Set<string>();
      for (const document of release.documents.filter(
        (
          candidate,
        ): candidate is Extract<
          CatalogReleaseDocument,
          { kind: typeof kind }
        > => candidate.kind === kind,
      )) {
        const id = String(pointerValue(document, rule.idPointer));
        const naturalKey = canonicalKey([
          ...(kind === "subject" || kind === "alias" ? [selectorScope(document, owners)] : []),
          ...rule.naturalKeyPointers.map(
            (pointer) => pointerValue(document, pointer) as ContractJsonValue,
          ),
        ]);
        const duplicateId = ids.has(id);
        const duplicateNaturalKey = naturalKeys.has(naturalKey);
        if (duplicateId || duplicateNaturalKey) {
          violations.push(
            violation({
              code: "duplicate-stable-identity",
              location: `release:${release.manifest.release.id}/${kind}:${id}`,
              subjectId: documentSubjectId(document),
              detail: duplicateId
                ? `${kind}${rule.idPointer.includes("/revision/") ? "-revision" : ""}-id-duplicate-in-release`
                : `${kind}${rule.idPointer.includes("/revision/") ? "-revision" : ""}-natural-key-duplicate-in-release`,
            }),
          );
        }
        ids.add(id);
        naturalKeys.add(naturalKey);
      }
    }
  }
  return violations;
};

const canonicalKey = (value: ContractJsonValue): string =>
  serializeContract(value).trimEnd();

const contractCompare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const sortContractArray = <Value>(
  values: readonly Value[],
  key: (value: Value) => ContractJsonValue,
): Value[] =>
  [...values].sort((left, right) => {
    const keyOrder = contractCompare(
      serializeContract(key(left)).trimEnd(),
      serializeContract(key(right)).trimEnd(),
    );
    return keyOrder !== 0
      ? keyOrder
      : contractCompare(
          serializeContract(left as unknown as ContractJsonValue).trimEnd(),
          serializeContract(right as unknown as ContractJsonValue).trimEnd(),
        );
  });

const pointerValue = (value: unknown, pointer: string): unknown => {
  let current = value;
  for (const encodedSegment of pointer.split("/").slice(1)) {
    if (current === null || typeof current !== "object") return undefined;
    const segment = encodedSegment.replace(/~1/gu, "/").replace(/~0/gu, "~");
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
};

const aggregateModel = (
  node: CatalogReleaseNode,
  rules: StableCatalogRules["manifestRules"] = stableCatalogRules.manifestRules,
): ContractJsonValue => {
  const model: Record<string, ContractJsonValue> = {};
  for (const pointer of rules.releaseAggregateDigest.modelPointers) {
    const value = pointerValue(node, pointer);
    const sortRule = rules.releaseAggregateDigest.sortedCollections.find(
      (candidate) => candidate.pointer === pointer,
    );
    model[pointer] =
      sortRule && Array.isArray(value)
        ? (sortContractArray(value, (entry) =>
            sortRule.keyPointers.map(
              (keyPointer) =>
                pointerValue(entry, keyPointer) as ContractJsonValue,
            ),
          ) as unknown as ContractJsonValue)
        : (value as ContractJsonValue);
  }
  return model;
};

const revisionContentModel = (
  document: Extract<CatalogReleaseDocument, { kind: "definition" }>,
  rules: StableCatalogRules["definitionRevisionRules"] = stableCatalogRules.definitionRevisionRules,
): ContractJsonValue => {
  const { revision } = document.content;
  const content: Record<string, ContractJsonValue> = {};
  for (const pointer of rules.contentPointers) {
    const value = pointerValue(revision, pointer);
    if (value !== undefined) content[pointer] = value as ContractJsonValue;
  }
  if (revision.supportsDtsHotReload !== undefined) content["/supportsDtsHotReload"] = revision.supportsDtsHotReload;
  if (revision.dtsExamples !== undefined) content["/dtsExamples"] = revision.dtsExamples as ContractJsonValue;
  return content;
};

const validateCanonicalIdentities = (
  node: CatalogReleaseNode,
): CatalogReleaseViolation[] => {
  const violations: CatalogReleaseViolation[] = [];
  const releaseId = node.manifest.release.id;
  for (const document of node.documents) {
    if (document.kind === "subject") {
      const parsed = parseCatalogSelector(document.content.selector.kind, document.content.selector.value);
      if (!parsed.ok) {
        violations.push(
          violation({
            code: "schema-invalid",
            location: `release:${releaseId}/subject:${document.content.id}/selector`,
            subjectId: document.content.id,
            detail: `subject-selector-${parsed.error}`,
          }),
        );
      }
    } else if (document.kind === "alias") {
      const parsed = parseCatalogSelector(document.content.selectorKind, document.content.normalizedSelector);
      if (!parsed.ok) {
        violations.push(
          violation({
            code: "schema-invalid",
            location: `release:${releaseId}/alias:${document.content.id}/selector`,
            subjectId: document.content.subjectId,
            detail: `alias-selector-${parsed.error}`,
          }),
        );
      }
    } else {
      const parsed = parseCanonicalPropertyKey(document.content.propertyKey);
      if (!parsed.ok) {
        violations.push(
          violation({
            code: "schema-invalid",
            location: `release:${releaseId}/definition:${document.content.id}/propertyKey`,
            subjectId: document.content.subjectId,
            detail: `definition-property-key-${parsed.error}`,
          }),
        );
      }
    }
  }
  return violations;
};

const validateContentDigests = (
  node: CatalogReleaseNode,
  rules: StableCatalogRules = stableCatalogRules,
): CatalogReleaseViolation[] => {
  const violations: CatalogReleaseViolation[] = [];
  const releaseId = node.manifest.release.id;
  for (const document of node.documents) {
    const location = `release:${releaseId}/${document.kind}:${document.content.id}`;
    if (
      document.normalizedDigest !==
      hashContractJson(document.content as unknown as ContractJsonValue)
    ) {
      violations.push(
        violation({
          code: "normalization-nondeterministic",
          location,
          subjectId: documentSubjectId(document),
          detail: "document-normalized-digest-mismatch",
        }),
      );
    }
    if (
      document.kind === "definition" &&
      document.content.revision.contentDigest !==
        hashContractJson(
          revisionContentModel(document, rules.definitionRevisionRules),
        )
    ) {
      violations.push(
        violation({
          code: "revision-derivation-invalid",
          location,
          subjectId: document.content.subjectId,
          detail: "definition-revision-content-digest-mismatch",
        }),
      );
    }
  }
  if (
    node.manifest.release.digest !==
    hashContractJson(aggregateModel(node, rules.manifestRules))
  ) {
    violations.push(
      violation({
        code: "aggregate-digest-mismatch",
        location: `release:${releaseId}`,
        detail: "release-aggregate-digest-mismatch",
      }),
    );
  }
  return violations;
};

const inspectValueSchema = (
  value: Readonly<Record<string, ContractJsonValue>>,
  rules: StableCatalogRules["valueSchemaRules"] = stableCatalogRules.valueSchemaRules,
): "valid" | "complexity" | "reference" | "schema" => {
  const stack: Array<{ readonly depth: number; readonly value: unknown }> = [
    { depth: rules.traversal.rootDepth, value },
  ];
  const forbidden = new Set(rules.forbiddenReferenceKeywords);
  let containerNodes = 0;

  while (stack.length > 0) {
    const current = stack.pop();
    if (
      !current ||
      current.value === null ||
      typeof current.value !== "object"
    ) {
      continue;
    }
    containerNodes += 1;
    if (
      current.depth > rules.traversal.maxDepth ||
      containerNodes > rules.traversal.maxContainerNodes
    ) {
      return "complexity";
    }
    if (Array.isArray(current.value)) {
      for (const entry of current.value) {
        stack.push({ depth: current.depth + 1, value: entry });
      }
      continue;
    }
    for (const [key, entry] of Object.entries(current.value)) {
      if (forbidden.has(key)) return "reference";
      stack.push({ depth: current.depth + 1, value: entry });
    }
  }

  if (value.$schema !== undefined && value.$schema !== rules.dialect) {
    return "schema";
  }
  if (rules.requireValidSchema) {
    if (!isValidJsonSchema202012(value)) return "schema";
  }
  return "valid";
};

const validateDefinitionSemantics = (
  node: CatalogReleaseNode,
  rules: StableCatalogRules = stableCatalogRules,
): CatalogReleaseViolation[] => {
  const violations: CatalogReleaseViolation[] = [];
  const releaseId = node.manifest.release.id;
  const definitions = new Map(
    node.documents
      .filter(
        (
          document,
        ): document is Extract<
          CatalogReleaseDocument,
          { kind: "definition" }
        > => document.kind === "definition",
      )
      .map((document) => [document.content.id, document] as const),
  );

  for (const definition of definitions.values()) {
    const location = `release:${releaseId}/definition:${definition.content.id}`;
    if (definition.content.revision.supportsDtsHotReload === true &&
        definition.content.revision.matching.selectorKind === "configuration-schema-id") {
      violations.push(violation({ code: "definition-snapshot-incomplete", location,
        subjectId: definition.content.subjectId, detail: "dts-hot-reload-requires-dts-subject" }));
    }
    const schemaOutcome = inspectValueSchema(
      definition.content.revision.valueSchema,
      rules.valueSchemaRules,
    );
    if (schemaOutcome !== "valid") {
      const detail =
        schemaOutcome === "complexity"
          ? rules.valueSchemaRules.traversal.limitViolation
          : schemaOutcome === "reference"
            ? "definition-value-schema-ref-forbidden"
            : "definition-value-schema-invalid";
      violations.push(
        violation({
          code: "definition-snapshot-incomplete",
          location,
          subjectId: definition.content.subjectId,
          detail,
        }),
      );
    }

    if (
      definition.content.revision.lifecycle !==
      rules.definitionLifecycleRules.deprecatedLifecycle
    )
      continue;
    const successorId = definition.content.revision.successorDefinitionId;
    if (
      rules.definitionLifecycleRules.forbidSelfSuccessor &&
      successorId === definition.content.id
    ) {
      violations.push(
        violation({
          code: "definition-snapshot-incomplete",
          location,
          subjectId: definition.content.subjectId,
          detail: "definition-successor-invalid",
        }),
      );
    } else if (
      rules.definitionLifecycleRules.requireExistingSuccessor &&
      (successorId === undefined || !definitions.has(successorId))
    ) {
      violations.push(
        violation({
          code: "definition-snapshot-incomplete",
          location,
          subjectId: definition.content.subjectId,
          detail: "definition-successor-missing",
        }),
      );
    }
  }

  const outcomes = new Map<
    string,
    "active-terminal" | "cycle" | "missing" | "terminal-invalid"
  >();
  for (const definition of definitions.values()) {
    if (
      definition.content.revision.lifecycle !==
      rules.definitionLifecycleRules.deprecatedLifecycle
    )
      continue;
    if (outcomes.has(definition.content.id)) continue;
    const path: string[] = [];
    const pathIndexes = new Set<string>();
    let definitionId: string | undefined = definition.content.id;
    let outcome: "active-terminal" | "cycle" | "missing" | "terminal-invalid";
    while (true) {
      if (definitionId === undefined) {
        outcome = "missing";
        break;
      }
      const known = outcomes.get(definitionId);
      if (known) {
        outcome = known;
        break;
      }
      if (pathIndexes.has(definitionId)) {
        outcome = "cycle";
        break;
      }
      const current = definitions.get(definitionId);
      if (!current) {
        outcome = "missing";
        break;
      }
      if (
        current.content.revision.lifecycle !==
        rules.definitionLifecycleRules.deprecatedLifecycle
      ) {
        outcome =
          current.content.revision.lifecycle ===
          rules.definitionLifecycleRules.successorGraph.terminalLifecycle
            ? "active-terminal"
            : "terminal-invalid";
        break;
      }
      pathIndexes.add(definitionId);
      path.push(definitionId);
      definitionId = current.content.revision.successorDefinitionId;
    }
    for (const pathDefinitionId of path)
      outcomes.set(pathDefinitionId, outcome);
    if (
      outcome === "cycle" &&
      !rules.definitionLifecycleRules.successorGraph.requireAcyclic
    )
      continue;
    if (outcome !== "cycle" && outcome !== "terminal-invalid") continue;
    violations.push(
      violation({
        code: "definition-snapshot-incomplete",
        location: `release:${releaseId}/definition:${definition.content.id}`,
        subjectId: definition.content.subjectId,
        detail:
          outcome === "cycle"
            ? rules.definitionLifecycleRules.successorGraph.cycleViolation
            : rules.definitionLifecycleRules.successorGraph.terminalViolation,
      }),
    );
  }
  return violations;
};

const validateCompileContent = (
  releases: readonly CatalogReleaseNode[],
  rules: StableCatalogRules = stableCatalogRules,
): CatalogReleaseViolation[] =>
  releases.flatMap((node) => [
    ...validateDuplicateIdentities([node], rules.identityRules),
    ...validateCanonicalIdentities(node),
    ...validateContentDigests(node, rules),
    ...validateOwnershipAndLifecycle(node, rules),
    ...validateDefinitionSemantics(node, rules),
  ]);

const orderedReleaseNodes = (
  releases: readonly CatalogReleaseNode[],
): CatalogReleaseNode[] =>
  [...releases].sort((left, right) => {
    const difference =
      left.manifest.release.sequence - right.manifest.release.sequence;
    return difference !== 0
      ? difference
      : contractCompare(left.manifest.release.id, right.manifest.release.id);
  });

const validateStableIdentityLineage = (
  releases: readonly CatalogReleaseNode[],
  rules: StableCatalogRules["identityRules"] = stableCatalogRules.identityRules,
): CatalogReleaseViolation[] => {
  const violations: CatalogReleaseViolation[] = [];
  const ownersAt = lineageOwnerScopes(releases);
  for (const rule of rules) {
    const kind = rule.documentKind;
    const byId = new Map<
      string,
      { readonly naturalKey: string; readonly immutable: string; readonly document: CatalogReleaseDocument }
    >();
    const byNaturalKey = new Map<string, string>();
    for (const release of orderedReleaseNodes(releases)) {
      const owners = ownersAt(release);
      for (const document of release.documents.filter(
        (
          candidate,
        ): candidate is Extract<
          CatalogReleaseDocument,
          { kind: typeof kind }
        > => candidate.kind === kind,
      )) {
        const binding = {
          id: String(pointerValue(document, rule.idPointer)),
          naturalKey: canonicalKey([
            ...(kind === "subject" || kind === "alias" ? [selectorScope(document, owners)] : []),
            ...rule.naturalKeyPointers.map(
              (pointer) => pointerValue(document, pointer) as ContractJsonValue,
            ),
          ]),
          immutable: canonicalKey(
            rule.immutableValuePointers.map(
              (pointer) => pointerValue(document, pointer) as ContractJsonValue,
            ),
          ),
        };
        const detailPrefix = rule.idPointer.includes("/revision/")
          ? "definition-revision"
          : kind;
        const previous = byId.get(binding.id);
        const prior = previous?.document;
        const corrected = isCorrectedIdentity(document, release) && (
          document.kind === "subject" && prior?.kind === "subject"
            ? document.content.kind === prior.content.kind &&
              document.content.selector.kind === prior.content.selector.kind &&
              document.content.ownerSubjectId === prior.content.ownerSubjectId &&
              document.content.lifecycle === "active" && prior.content.lifecycle === "active" &&
              document.content.canonicalKey === `${document.content.kind}:${document.content.selector.value}` &&
              canonicalKey(document.content.subtype as ContractJsonValue) === canonicalKey(prior.content.subtype as ContractJsonValue)
            : document.kind === "alias" && prior?.kind === "alias" &&
              document.content.selectorKind === prior.content.selectorKind &&
              document.content.normalizedSelector === prior.content.normalizedSelector &&
              document.content.lifecycle === "active"
        );
        const correctedRules = isCorrectedSubjectRules(document, release) && document.kind === "subject" &&
          prior?.kind === "subject" && document.content.kind === prior.content.kind &&
          document.content.canonicalKey === prior.content.canonicalKey &&
          document.content.selector.kind === prior.content.selector.kind &&
          document.content.selector.value === prior.content.selector.value;
        const movedAlias = document.kind === "alias" && prior?.kind === "alias" &&
          document.content.subjectId === prior.content.subjectId &&
          document.content.selectorKind === prior.content.selectorKind &&
          document.content.normalizedSelector === prior.content.normalizedSelector &&
          release.documents.some(subject => subject.kind === "subject" && subject.content.id === document.content.subjectId &&
            isCorrectedSubjectRules(subject, release));
        if (
          previous !== undefined && !corrected && !correctedRules && !movedAlias &&
          (previous.naturalKey !== binding.naturalKey ||
            previous.immutable !== binding.immutable ||
            (document.kind === "subject" && prior?.kind === "subject" &&
              document.content.selector.value !== prior.content.selector.value))
        ) {
          violations.push(
            violation({
              code: "stable-key-reassigned",
              location: `release:${release.manifest.release.id}/${kind}:${binding.id}`,
              subjectId: documentSubjectId(document),
              detail: `${detailPrefix}-id-reassigned`,
            }),
          );
        }
        const previousId = byNaturalKey.get(binding.naturalKey);
        if (previousId !== undefined && previousId !== binding.id) {
          violations.push(
            violation({
              code: "stable-key-reassigned",
              location: `release:${release.manifest.release.id}/${kind}:${binding.id}`,
              subjectId: documentSubjectId(document),
              detail: `${detailPrefix}-natural-key-reassigned`,
            }),
          );
        }
        byId.set(binding.id, {
          naturalKey: binding.naturalKey,
          immutable: binding.immutable,
          document,
        });
        byNaturalKey.set(binding.naturalKey, binding.id);
      }
    }
  }
  return violations;
};

function validateOwnershipAndLifecycle(
  node: CatalogReleaseNode,
  rules: StableCatalogRules = stableCatalogRules,
): CatalogReleaseViolation[] {
  const violations: CatalogReleaseViolation[] = [];
  const releaseId = node.manifest.release.id;
  const subjects = new Map(
    node.documents
      .filter(
        (
          document,
        ): document is Extract<CatalogReleaseDocument, { kind: "subject" }> =>
          document.kind === "subject",
      )
      .map((document) => [document.content.id, document] as const),
  );

  const canonicalSelectors = new Map<string, string>();
  for (const subject of subjects.values()) {
    if (subject.content.ownerSubjectId && (subject.content.kind !== "node-type"
      || subjects.get(subject.content.ownerSubjectId)?.content.kind !== "driver")) {
      violations.push(violation({ code: "stable-key-reassigned", location: `release:${releaseId}/subject:${subject.content.id}`,
        subjectId: subject.content.id, detail: "subject-owner-must-be-driver" }));
    }
    canonicalSelectors.set(
      canonicalKey([
        subject.content.ownerSubjectId ?? "",
        subject.content.selector.kind,
        subject.content.selector.value,
      ]),
      subject.content.id,
    );
    const hasTombstone = subject.content.tombstone !== null;
    if (
      (subject.content.lifecycle === "active" && hasTombstone) ||
      (subject.content.lifecycle === "retired" && !hasTombstone)
    ) {
      violations.push(
        violation({
          code: "lifecycle-tombstone-mismatch",
          location: `release:${releaseId}/subject:${subject.content.id}`,
          subjectId: subject.content.id,
          detail:
            subject.content.lifecycle === "active"
              ? "active-subject-has-tombstone"
              : "retired-subject-missing-tombstone",
        }),
      );
    }
  }

  for (const document of node.documents) {
    if (document.kind === "subject") continue;
    const subject = subjects.get(document.content.subjectId);
    const requireSubject =
      document.kind === "alias"
        ? rules.membershipRules.requireAliasSubject
        : rules.membershipRules.requireDefinitionSubject;
    if (!subject && requireSubject) {
      violations.push(
        violation({
          code:
            document.kind === "alias"
              ? "alias-owner-mismatch"
              : "definition-snapshot-incomplete",
          location: `release:${releaseId}/${document.kind}:${document.content.id}`,
          subjectId: document.content.subjectId,
          detail: `${document.kind}-subject-missing`,
        }),
      );
      continue;
    }
    if (!subject) continue;
    // Exhaustive per-kind mapping. An unknown kind yields `null` so the comparison
    // below reports a violation instead of silently inheriting node-type semantics.
    const expectedSelectorKind = ((): string | null => {
      switch (subject.content.kind) {
        case "driver":
          return rules.selectorRules.selectorKindBySubjectKind.driver;
        case "node-type":
          return rules.selectorRules.selectorKindBySubjectKind["node-type"];
        case "configuration-schema":
          return rules.selectorRules.selectorKindBySubjectKind["configuration-schema"];
        default:
          return null;
      }
    })();
    const actualSelectorKind =
      document.kind === "alias"
        ? document.content.selectorKind
        : document.content.revision.matching.selectorKind;
    if (actualSelectorKind !== expectedSelectorKind) {
      violations.push(
        violation({
          code:
            document.kind === "alias"
              ? "alias-owner-mismatch"
              : "definition-snapshot-incomplete",
          location: `release:${releaseId}/${document.kind}:${document.content.id}`,
          subjectId: document.content.subjectId,
          detail: "owned-selector-kind-mismatch",
        }),
      );
    }

    if (document.kind === "alias") {
      const hasTombstone = document.content.tombstone !== null;
      if (
        (document.content.lifecycle === "active" && hasTombstone) ||
        (document.content.lifecycle === "retired" && !hasTombstone)
      ) {
        violations.push(
          violation({
            code: "lifecycle-tombstone-mismatch",
            location: `release:${releaseId}/alias:${document.content.id}`,
            subjectId: document.content.subjectId,
            detail:
              document.content.lifecycle === "active"
                ? "active-alias-has-tombstone"
                : "retired-alias-missing-tombstone",
          }),
        );
      }
      if (
        rules.membershipRules.activeAliasRequiresActiveSubject &&
        document.content.lifecycle === "active" &&
        subject.content.lifecycle !== "active"
      ) {
        violations.push(
          violation({
            code: "alias-owner-mismatch",
            location: `release:${releaseId}/alias:${document.content.id}`,
            subjectId: document.content.subjectId,
            detail: "active-alias-owner-is-not-active",
          }),
        );
      }
      const selectorKey = canonicalKey([
        subject.content.ownerSubjectId ?? "",
        document.content.selectorKind,
        document.content.normalizedSelector,
      ]);
      if (
        rules.selectorRules.forbidAliasCanonicalCollision &&
        canonicalSelectors.has(selectorKey)
      ) {
        violations.push(
          violation({
            code: "alias-collision",
            location: `release:${releaseId}/alias:${document.content.id}`,
            subjectId: document.content.subjectId,
            detail: "alias-canonical-selector-collision",
          }),
        );
      }
    }
  }
  return violations;
}

const validatePermanentSelectorOwnership = (
  releases: readonly CatalogReleaseNode[],
  rules: StableCatalogRules["selectorRules"] = stableCatalogRules.selectorRules,
): CatalogReleaseViolation[] => {
  if (!rules.requirePermanentCanonicalOwnership) return [];
  const violations: CatalogReleaseViolation[] = [];
  const canonicalOwners = new Map<string, string>();
  const aliasOwners = new Map<string, string>();
  const ownersAt = lineageOwnerScopes(releases);
  const claimedOwners = new Map<string, string>();
  for (const release of orderedReleaseNodes(releases)) {
    const owners = ownersAt(release);
    for (const document of release.documents) {
      if (document.kind === "subject") {
        const previousOwner = claimedOwners.get(document.content.id);
        if (previousOwner && previousOwner !== document.content.ownerSubjectId && !isCorrectedSubjectRules(document, release)) {
          violations.push(violation({ code: "stable-key-reassigned", location: `release:${release.manifest.release.id}/subject:${document.content.id}`,
            subjectId: document.content.id, detail: "subject-owner-is-permanent" }));
        }
        if (document.content.ownerSubjectId) claimedOwners.set(document.content.id, document.content.ownerSubjectId);
        else claimedOwners.delete(document.content.id);
        const key = canonicalKey([
          selectorScope(document, owners),
          document.content.selector.kind,
          document.content.selector.value,
        ]);
        const owner = canonicalOwners.get(key);
        if (owner !== undefined && owner !== document.content.id) {
          violations.push(
            violation({
              code: "stable-key-reassigned",
              location: `release:${release.manifest.release.id}/subject:${document.content.id}`,
              subjectId: document.content.id,
              detail: "canonical-selector-owner-reassigned",
            }),
          );
        }
        canonicalOwners.set(key, document.content.id);
      } else if (document.kind === "alias") {
        const key = canonicalKey([
          selectorScope(document, owners),
          document.content.selectorKind,
          document.content.normalizedSelector,
        ]);
        const owner = aliasOwners.get(key);
        if (owner !== undefined && owner !== document.content.subjectId && !isCorrectedIdentity(document, release)) {
          violations.push(
            violation({
              code: "alias-owner-mismatch",
              location: `release:${release.manifest.release.id}/alias:${document.content.id}`,
              subjectId: document.content.subjectId,
              detail: "alias-selector-owner-reassigned",
            }),
          );
        }
        aliasOwners.set(key, document.content.subjectId);
      }
    }
  }
  return violations;
};

const validateLineageContent = (
  bundle: CatalogReleaseBundle,
  rules: StableCatalogRules = stableCatalogRules,
): CatalogReleaseViolation[] => {
  const violations: CatalogReleaseViolation[] = [];
  const releasesById = new Map(
    bundle.releases.map((release) => [release.manifest.release.id, release]),
  );
  const revisionBindingsById = new Map<
    string,
    {
      readonly definitionId: string;
      readonly number: number;
      readonly contentDigest: string;
    }
  >();
  const revisionIdsByNaturalKey = new Map<string, string>();

  for (const release of orderedReleaseNodes(bundle.releases)) {
    const predecessorId = release.manifest.release.predecessor?.id;
    const predecessor = predecessorId
      ? releasesById.get(predecessorId)
      : undefined;
    const currentDefinitions = new Map(
      release.documents
        .filter(
          (
            document,
          ): document is Extract<
            CatalogReleaseDocument,
            { kind: "definition" }
          > => document.kind === "definition",
        )
        .map((document) => [document.content.id, document] as const),
    );

    if (predecessor) {
      for (const kind of ["subject", "alias", "definition"] as const) {
        const requireMembership =
          kind === "subject"
            ? rules.membershipRules.requirePredecessorSubjects
            : kind === "alias"
              ? rules.membershipRules.requirePredecessorAliases
              : rules.membershipRules.requirePredecessorDefinitions;
        if (!requireMembership) continue;
        const currentIds = new Set(
          release.documents
            .filter((document) => document.kind === kind)
            .map((document) => document.content.id),
        );
        for (const predecessorDocument of predecessor.documents.filter(
          (document) => document.kind === kind,
        )) {
          if (!currentIds.has(predecessorDocument.content.id)) {
            violations.push(
              violation({
                code: "membership-omitted",
                location: `release:${release.manifest.release.id}/${kind}:${predecessorDocument.content.id}`,
                subjectId: documentSubjectId(predecessorDocument),
                detail: `predecessor-${kind}-membership-omitted`,
              }),
            );
          }
        }
      }

      const predecessorDefinitions = new Map(
        predecessor.documents
          .filter(
            (
              document,
            ): document is Extract<
              CatalogReleaseDocument,
              { kind: "definition" }
            > => document.kind === "definition",
          )
          .map((document) => [document.content.id, document] as const),
      );
      for (const [definitionId, current] of currentDefinitions) {
        const previous = predecessorDefinitions.get(definitionId);
        if (!previous) continue;
        const changed =
          current.content.revision.contentDigest !==
          previous.content.revision.contentDigest;
        if (!changed) {
          if (
            rules.definitionRevisionRules.transitionRules
              .unchangedContentRequiresSameRevision &&
            (current.content.revision.id !== previous.content.revision.id ||
              current.content.revision.number !==
                previous.content.revision.number)
          ) {
            violations.push(
              violation({
                code: "revision-derivation-invalid",
                location: `release:${release.manifest.release.id}/definition:${definitionId}`,
                subjectId: current.content.subjectId,
                detail: "definition-revision-created-without-content-change",
              }),
            );
          }
          continue;
        }
        if (
          rules.definitionRevisionRules.transitionRules
            .changedContentRequiresFreshRevisionId &&
          current.content.revision.id === previous.content.revision.id
        ) {
          violations.push(
            violation({
              code: "revision-derivation-invalid",
              location: `release:${release.manifest.release.id}/definition:${definitionId}`,
              subjectId: current.content.subjectId,
              detail: "definition-revision-id-reused-for-content-change",
            }),
          );
        }
        if (
          current.content.revision.number !==
          previous.content.revision.number +
            rules.definitionRevisionRules.transitionRules
              .changedContentRevisionIncrement
        ) {
          violations.push(
            violation({
              code: "revision-derivation-invalid",
              location: `release:${release.manifest.release.id}/definition:${definitionId}`,
              subjectId: current.content.subjectId,
              detail: "definition-revision-sequence-gap",
            }),
          );
        }
      }
    }

    for (const [definitionId, definition] of currentDefinitions) {
      const revision = definition.content.revision;
      const previousBinding = revisionBindingsById.get(revision.id);
      if (
        previousBinding !== undefined &&
        (previousBinding.definitionId !== definitionId ||
          previousBinding.number !== revision.number ||
          previousBinding.contentDigest !== revision.contentDigest)
      ) {
        violations.push(
          violation({
            code: "stable-key-reassigned",
            location: `release:${release.manifest.release.id}/definition:${definitionId}`,
            subjectId: definition.content.subjectId,
            detail: "definition-revision-id-reassigned",
          }),
        );
      }
      const naturalKey = canonicalKey([definitionId, revision.number]);
      const previousRevisionId = revisionIdsByNaturalKey.get(naturalKey);
      if (
        previousRevisionId !== undefined &&
        previousRevisionId !== revision.id
      ) {
        violations.push(
          violation({
            code: "stable-key-reassigned",
            location: `release:${release.manifest.release.id}/definition:${definitionId}`,
            subjectId: definition.content.subjectId,
            detail: "definition-revision-number-reassigned",
          }),
        );
      }
      revisionBindingsById.set(revision.id, {
        definitionId,
        number: revision.number,
        contentDigest: revision.contentDigest,
      });
      revisionIdsByNaturalKey.set(naturalKey, revision.id);
    }
  }
  return violations;
};

const retirementSelector = (
  document: Extract<CatalogReleaseDocument, { kind: "subject" | "alias" }>,
): string =>
  document.kind === "subject"
    ? document.content.selector.value
    : document.content.normalizedSelector;

const retirementSemanticKind = (
  document: Extract<CatalogReleaseDocument, { kind: "subject" | "alias" }>,
): string =>
  document.kind === "subject"
    ? document.content.kind
    : document.content.selectorKind;

const validateRetirementLineage = (
  bundle: CatalogReleaseBundle,
  rules: StableCatalogRules["retirementRules"] = stableCatalogRules.retirementRules,
  verifiedBaseId?: string,
): CatalogReleaseViolation[] => {
  const violations: CatalogReleaseViolation[] = [];
  const releasesById = new Map(
    bundle.releases.map((release) => [release.manifest.release.id, release]),
  );

  for (const release of orderedReleaseNodes(bundle.releases)) {
    if (release.manifest.release.id === verifiedBaseId) continue;
    const predecessorId = release.manifest.release.predecessor?.id;
    const predecessor = predecessorId
      ? releasesById.get(predecessorId)
      : undefined;
    for (const document of release.documents.filter(
      (
        candidate,
      ): candidate is Extract<
        CatalogReleaseDocument,
        { kind: "subject" | "alias" }
      > =>
        (candidate.kind === "subject" || candidate.kind === "alias") &&
        candidate.content.lifecycle === "retired",
    )) {
      const location = `release:${release.manifest.release.id}/${document.kind}:${document.content.id}`;
      const tombstone = document.content.tombstone;
      if (tombstone === null) continue;
      const predecessorDocument = predecessor?.documents.find(
        (candidate) =>
          candidate.kind === document.kind &&
          candidate.content.id === document.content.id,
      ) as
        | Extract<CatalogReleaseDocument, { kind: "subject" | "alias" }>
        | undefined;
      if (
        !predecessorDocument &&
        rules.requirePublishedPredecessorForRetirement
      ) {
        violations.push(
          violation({
            code: "lifecycle-tombstone-mismatch",
            location,
            subjectId: documentSubjectId(document),
            detail: "retirement-predecessor-missing",
          }),
        );
        continue;
      }
      if (!predecessorDocument) continue;
      const predecessorTombstone = predecessorDocument.content.tombstone;
      const predecessorWasRetired =
        predecessorDocument.content.lifecycle === "retired" &&
        predecessorTombstone !== null;
      // A reviewed conversion can pin a retirement release older than the
      // current snapshot. Its proof carries forward when neither the tombstone
      // nor the facts the retirement rule reads about its successor changed.
      if (verifiedBaseId && predecessorWasRetired && predecessor &&
        canonicalKey(tombstone as unknown as ContractJsonValue) === canonicalKey(predecessorTombstone as unknown as ContractJsonValue)) {
        if (!tombstone.successorId) continue;
        const successorOf = (node: CatalogReleaseNode) => node.documents.find(item =>
          item.kind === document.kind && item.content.id === tombstone.successorId);
        const before = successorOf(predecessor);
        const after = successorOf(release);
        if (before && after && before.kind !== "definition" && after.kind !== "definition" &&
          retirementSemanticKind(before) === retirementSemanticKind(after) &&
          before.content.lifecycle === after.content.lifecycle) continue;
      }
      const expectedReleaseId = predecessorWasRetired
        ? predecessorTombstone.withdrawnByReleaseId
        : release.manifest.release.id;
      const expectedSelector = predecessorWasRetired
        ? predecessorTombstone.previousSelector
        : retirementSelector(predecessorDocument);
      if (
        rules.requireActualRetirementRelease &&
        tombstone.withdrawnByReleaseId !== expectedReleaseId
      ) {
        violations.push(
          violation({
            code: "lifecycle-tombstone-mismatch",
            location,
            subjectId: documentSubjectId(document),
            detail: "retirement-release-mismatch",
          }),
        );
      }
      if (
        (rules.requireExactPredecessorSelector ||
          rules.preserveOriginalPreviousSelector) &&
        tombstone.previousSelector !== expectedSelector
      ) {
        violations.push(
          violation({
            code: "lifecycle-tombstone-mismatch",
            location,
            subjectId: documentSubjectId(document),
            detail: "retirement-previous-selector-mismatch",
          }),
        );
      }
      if (
        tombstone.successorId === undefined ||
        !rules.requireActiveSameKindSuccessor
      )
        continue;
      const reviewedRetirement = releasesById.get(tombstone.withdrawnByReleaseId);
      const reviewedSubject = reviewedRetirement?.documents.find(item => item.kind === "subject" && item.content.id === document.content.id);
      const validatedRetirement = document.kind === "subject" && reviewedRetirement && reviewedSubject &&
        isCorrectedSubjectRules(reviewedSubject, reviewedRetirement) ? reviewedRetirement : undefined;
      const conversionBase = validatedRetirement?.manifest.release.predecessor?.id;
      const candidates = (validatedRetirement ?? release).documents.filter(
        (candidate) => candidate.content.id === tombstone.successorId,
      );
      if (candidates.length === 0) {
        violations.push(
          violation({
            code: "lifecycle-tombstone-mismatch",
            location,
            subjectId: documentSubjectId(document),
            detail: "retirement-successor-missing",
          }),
        );
        continue;
      }
      const successor = candidates.find(
        (
          candidate,
        ): candidate is Extract<
          CatalogReleaseDocument,
          { kind: "subject" | "alias" }
        > =>
          (candidate.kind === "subject" || candidate.kind === "alias") &&
          candidate.kind === document.kind &&
          (retirementSemanticKind(candidate) === retirementSemanticKind(document) ||
            (validatedRetirement !== undefined && tombstone.reason === "subject-kind-replaced" && candidate.kind === "subject" &&
              isCorrectedSubjectRules(candidate, validatedRetirement) && conversionBase !== undefined &&
              !releasesById.get(conversionBase)?.documents.some(item => item.kind === "subject" && item.content.id === candidate.content.id))),
      );
      if (!successor) {
        violations.push(
          violation({
            code: "lifecycle-tombstone-mismatch",
            location,
            subjectId: documentSubjectId(document),
            detail: "retirement-successor-kind-mismatch",
          }),
        );
      } else if (
        successor.content.id === document.content.id ||
        successor.content.lifecycle !== "active"
      ) {
        violations.push(
          violation({
            code: "lifecycle-tombstone-mismatch",
            location,
            subjectId: documentSubjectId(document),
            detail: "retirement-successor-invalid",
          }),
        );
      }
    }
  }
  return violations;
};

const validateLineage = (
  bundle: CatalogReleaseBundle,
  rules: StableCatalogRules["lineageRules"] = stableCatalogRules.lineageRules,
  verifiedBaseId?: string,
): CatalogReleaseViolation[] => {
  const violations: CatalogReleaseViolation[] = [];
  const releasesById = new Map<string, CatalogReleaseNode>();
  const versions = new Map<string, string>();
  const digests = new Map<string, string>();

  for (const node of bundle.releases) {
    const { id, version, digest } = node.manifest.release;
    if (releasesById.has(id)) {
      violations.push(
        violation({
          code: "duplicate-stable-identity",
          location: `release:${id}`,
          detail: "release-id-duplicate",
        }),
      );
    }
    const versionOwner = versions.get(version);
    if (
      rules.requireUniqueReleaseVersion &&
      versionOwner !== undefined &&
      versionOwner !== id
    ) {
      violations.push(
        violation({
          code: "stable-key-reassigned",
          location: `release:${id}`,
          detail: "release-version-reassigned",
        }),
      );
    }
    const digestOwner = digests.get(digest);
    if (
      rules.requireUniqueReleaseDigest &&
      digestOwner !== undefined &&
      digestOwner !== id
    ) {
      violations.push(
        violation({
          code: "stable-key-reassigned",
          location: `release:${id}`,
          detail: "release-digest-reassigned",
        }),
      );
    }
    releasesById.set(id, node);
    versions.set(version, id);
    digests.set(digest, id);
  }

  const target = releasesById.get(bundle.targetReleaseId);
  if (!target) {
    violations.push(
      violation({
        code: "predecessor-mismatch",
        location: `release:${bundle.targetReleaseId}`,
        detail: "target-release-missing",
      }),
    );
    return violations;
  }

  const visited = new Set<string>();
  const active = new Set<string>();
  let current: CatalogReleaseNode | undefined = target;
  while (current !== undefined) {
    const releaseId = current.manifest.release.id;
    if (rules.requireAcyclic && active.has(releaseId)) {
      violations.push(
        violation({
          code: "predecessor-mismatch",
          location: `release:${releaseId}`,
          detail: "release-lineage-cycle",
        }),
      );
      break;
    }
    if (visited.has(releaseId)) break;
    visited.add(releaseId);
    active.add(releaseId);

    if (releaseId === verifiedBaseId) break;
    const predecessorPin = current.manifest.release.predecessor;
    if (predecessorPin === null) break;
    const predecessor = releasesById.get(predecessorPin.id);
    if (!predecessor) {
      violations.push(
        violation({
          code: "predecessor-mismatch",
          location: `release:${releaseId}`,
          detail: "predecessor-release-missing",
        }),
      );
      break;
    }
    if (
      rules.requirePredecessorDigestMatch &&
      predecessor.manifest.release.digest !== predecessorPin.digest
    ) {
      violations.push(
        violation({
          code: "predecessor-mismatch",
          location: `release:${releaseId}`,
          detail: "predecessor-digest-mismatch",
        }),
      );
    }
    if (
      rules.requireGapFreeSequence &&
      predecessor.manifest.release.sequence + 1 !==
        current.manifest.release.sequence
    ) {
      violations.push(
        violation({
          code: "predecessor-mismatch",
          location: `release:${releaseId}`,
          detail: "release-sequence-gap",
        }),
      );
    }
    current = predecessor;
  }

  if (rules.requireConnectedFromTarget && visited.size !== releasesById.size) {
    const disconnected = [...releasesById.keys()]
      .filter((id) => !visited.has(id))
      .sort();
    for (const id of disconnected) {
      violations.push(
        violation({
          code: "predecessor-mismatch",
          location: `release:${id}`,
          detail: "release-lineage-disconnected",
        }),
      );
    }
  }

  return violations;
};

export interface PreparedCompilation {
  readonly bundle: CatalogReleaseBundle;
  readonly validation: CompilerValidation;
}

// Only immutable JSON nodes can carry their release-local proof into a second
// validation. Cross-release checks still see the entire authoritative chain.
const frozenJson = (value: unknown): boolean => {
  if (value === null || typeof value !== "object") return true;
  if (!Object.isFrozen(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null) return false;
  return Object.values(Object.getOwnPropertyDescriptors(value)).every(
    descriptor => "value" in descriptor && frozenJson(descriptor.value),
  );
};

type PreparedNodes = WeakMap<CatalogReleaseNode, CatalogReleaseNode>;

// Keep the source-derived documents from this validation pass. Re-deriving
// them after validation duplicates every historical release's YAML work and
// creates another object graph while the previous one is awaiting collection.
const prepare = (
  bundle: CatalogReleaseBundle,
  rules: StableCatalogRules = stableCatalogRules,
  verifiedNodes?: PreparedNodes,
  verifiedBaseId?: string,
): PreparedCompilation => {
  const originals = orderedReleaseNodes(bundle.releases);
  const cached = originals.map(release => verifiedNodes?.get(release));
  const releases = originals.map((release, index) => cached[index] ?? ({
    ...release,
    manifest: {
      ...release.manifest,
      files: sortContractArray(release.manifest.files, (file) => [file.path]),
      documents: sortContractArray(release.manifest.documents, (document) => [
        document.kind,
        document.documentId,
      ]),
    },
    sources: sortContractArray(release.sources, (source) => [source.path]),
    documents: sortContractArray(release.documents, (document) => [
      document.kind,
      document.content.id,
    ]),
  }));
  const normalizedBundle: CatalogReleaseBundle = {
    ...bundle,
    releases,
  };
  // Share one parse between syntax and authority validation. Keep their
  // diagnostics in the original order: inventory and syntax errors come first.
  const inspectedSources = new WeakMap<CatalogSource, SourceInspection>();
  const sourceViolations = validateSources(releases.filter((_, index) => !cached[index]), inspectedSources, rules.manifestRules);
  if (sourceViolations.length > 0) {
    return {
      bundle,
      validation: {
        source: orderViolations(sourceViolations),
        compile: [],
        lineage: [],
      },
    };
  }

  const derivedReleases = releases.map((release, index) => {
    if (cached[index]) return release;
    const derived = deriveSourceDocuments(release, inspectedSources);
    if (derived.failures.length > 0) {
      sourceViolations.push(
        ...derived.failures.map((failure) =>
          violation({
            code: "manifest-unreadable",
            location: sourceLocation(release.manifest.release.id, failure.path),
            detail: failure.detail,
          }),
        ),
      );
      return release;
    }
    const declared = release.documents;
    const authoritative = sortContractArray(derived.documents, (document) => [
      document.kind,
      document.content.id,
    ]);
    if (
      declared.length !== authoritative.length ||
      declared.some((document, index) =>
        serializeContract(document as unknown as ContractJsonValue) !==
        serializeContract(authoritative[index] as unknown as ContractJsonValue),
      )
    ) {
      sourceViolations.push(
        violation({
          code: "normalization-nondeterministic",
          location: `release:${release.manifest.release.id}`,
          detail: "source-document-authority-mismatch",
        }),
      );
    }
    return { ...release, documents: authoritative };
  });
  if (sourceViolations.length > 0) {
    return {
      bundle,
      validation: {
        source: orderViolations(sourceViolations),
        compile: [],
        lineage: [],
      },
    };
  }

  const authoritativeBundle: CatalogReleaseBundle = {
    ...normalizedBundle,
    releases: derivedReleases,
  };
  const contentViolations = validateCompileContent(derivedReleases.filter((_, index) => !cached[index]), rules);
  if (verifiedNodes && contentViolations.length === 0) {
    originals.forEach((original, index) => {
      if (cached[index] || !frozenJson(original)) return;
      const prepared = derivedReleases[index];
      verifiedNodes.set(original, freezeCatalogJson(prepared));
    });
  }
  return {
    bundle: authoritativeBundle,
    validation: {
      source: [],
      compile: orderViolations([
        ...contentViolations,
        ...validateStableIdentityLineage(derivedReleases, rules.identityRules),
        ...validatePermanentSelectorOwnership(
          derivedReleases,
          rules.selectorRules,
        ),
      ]),
      lineage: orderViolations([
        ...validateLineage(authoritativeBundle, rules.lineageRules, verifiedBaseId),
        ...validateLineageContent(authoritativeBundle, rules),
        ...validateRetirementLineage(authoritativeBundle, rules.retirementRules, verifiedBaseId),
      ]),
    },
  };
};

export const prepareForCompilation = (
  bundle: CatalogReleaseBundle,
  rules: StableCatalogRules = stableCatalogRules,
): PreparedCompilation => prepare(bundle, rules);

export const createBuildPreparation = () => {
  const verifiedNodes: PreparedNodes = new WeakMap();
  return (bundle: CatalogReleaseBundle) => prepare(bundle, stableCatalogRules, verifiedNodes);
};

/** The publication preview caller has verified historical key ownership and pinned this exact base. */
export const prepareIdentityAppend = (bundle: CatalogReleaseBundle, base: CatalogReleaseNode) =>
  prepare(bundle, stableCatalogRules, new WeakMap([[base, base]]), base.manifest.release.id);

export const validateForCompilation = (
  bundle: CatalogReleaseBundle,
  rules: StableCatalogRules = stableCatalogRules,
): CompilerValidation => prepareForCompilation(bundle, rules).validation;

export const firstFailedPhase = (
  validation: CompilerValidation,
): CompilerValidationPhase | null => {
  for (const phase of ["source", "compile", "lineage"] as const) {
    if (validation[phase].length > 0) return phase;
  }
  return null;
};
