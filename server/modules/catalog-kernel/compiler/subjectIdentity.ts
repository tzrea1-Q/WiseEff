import {
  parseCanonicalCompatibleSelector,
  parseCanonicalConfigurationSchemaId,
  parseCanonicalNodeName,
} from "../../parameter-catalog-contract";
import type { CatalogReleaseDocument, CatalogReleaseNode, CatalogReleaseSubjectDocument } from "./types";

export const SUBJECT_IDENTITY_CORRECTION = "catalog-subject-identity-correction";
export const SUBJECT_RULES_CORRECTION = "catalog-subject-rules-correction";
export const TYPED_CHANGESET_SOURCE_PATH = "schemas/dts/catalog-release/typed-changeset.yaml";

export function parseCatalogSelector(kind: string, value: unknown) {
  if (kind === "driver-compatible") return parseCanonicalCompatibleSelector(value);
  if (kind === "configuration-schema-id") return parseCanonicalConfigurationSchemaId(value);
  return parseCanonicalNodeName(value);
}

export function subjectIdentityProvenance(document: CatalogReleaseDocument) {
  const provenance = document.kind === "subject" ? document.content?.selector?.provenance
    : document.kind === "alias" ? document.content?.selectorProvenance : undefined;
  return provenance?.source === SUBJECT_IDENTITY_CORRECTION ? provenance : undefined;
}

export function isCorrectedIdentity(document: CatalogReleaseDocument, release: CatalogReleaseNode): boolean {
  return document?.source?.path === TYPED_CHANGESET_SOURCE_PATH &&
    subjectIdentityProvenance(document)?.reviewReference === release.manifest.release.id;
}

/** Historical identities to check for one corrected primary, its retained alias, or one formal alias edit. */
export interface SharedSpellingEdit {
  readonly subjectId: string;
  readonly newSelector?: string;
  readonly alias?: { readonly id: string; readonly selectorKind: string; readonly value: string };
}

export function sharedSpellingEditOf(target: CatalogReleaseNode): SharedSpellingEdit | undefined {
  // The activation reader has checked the physical bytes. The compiler will
  // still validate their schema, authoritative sources and normalized content.
  if (!Array.isArray(target.documents)) return undefined;
  let subjectId: string | undefined;
  let newSelector: string | undefined;
  let alias: SharedSpellingEdit["alias"];
  for (const document of target.documents) {
    if (!isCorrectedIdentity(document, target)) continue;
    if (document.kind === "subject") {
      if (typeof document.content.id !== "string" || typeof document.content.selector.value !== "string") return undefined;
      if (newSelector !== undefined || (subjectId !== undefined && subjectId !== document.content.id)) return undefined;
      subjectId = document.content.id;
      newSelector = document.content.selector.value;
    } else if (document.kind === "alias") {
      if (typeof document.content.subjectId !== "string" || typeof document.content.id !== "string" ||
        typeof document.content.selectorKind !== "string" || typeof document.content.normalizedSelector !== "string") return undefined;
      if (alias || (subjectId !== undefined && subjectId !== document.content.subjectId)) return undefined;
      subjectId = document.content.subjectId;
      alias = { id: document.content.id, selectorKind: document.content.selectorKind, value: document.content.normalizedSelector };
    }
  }
  return subjectId === undefined ? undefined : { subjectId, newSelector, alias };
}

export function subjectRulesProvenance(document: CatalogReleaseDocument) {
  return document.kind === "subject" && document.content.selector.provenance.source === SUBJECT_RULES_CORRECTION
    ? document.content.selector.provenance : undefined;
}

export function isCorrectedSubjectRules(document: CatalogReleaseDocument, release: CatalogReleaseNode): boolean {
  return document.source.path === TYPED_CHANGESET_SOURCE_PATH &&
    subjectRulesProvenance(document)?.reviewReference === release.manifest.release.id;
}

export function subjectRulesSnapshot(subject: CatalogReleaseSubjectDocument["content"]) {
  return {
    ownerSubjectId: subject.ownerSubjectId ?? null,
    ...("nature" in subject.subtype ? { defaults: {
      nature: subject.subtype.nature, cardinality: subject.subtype.cardinality.kind,
    } } : {}),
  };
}
