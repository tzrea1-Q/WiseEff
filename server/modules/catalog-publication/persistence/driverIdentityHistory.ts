import type { Queryable } from "../../../shared/database/client";
import { SUBJECT_IDENTITY_CORRECTION } from "../../catalog-kernel/compiler/subjectIdentity";
import type { SharedSpellingEdit } from "../../catalog-kernel/compiler/subjectIdentity";
import type { CatalogReleaseNode } from "../../catalog-kernel/compiler/types";
import { collectDivergentNonDriverKeys, collectDriverSpellings, type CatalogInstallProof } from "../../catalog-kernel/compiler/installChain";

/** Only the new subject key/selector and alias natural key can acquire a historical owner. */
export async function isSharedSpellingHistoryCovered(
  db: Queryable, base: CatalogReleaseNode, edit: SharedSpellingEdit,
  evidence: { coversSubjectSpellings?: boolean; driverSpellings?: readonly string[]; divergentNonDriverKeys?: readonly string[]; releaseCount?: number },
): Promise<boolean> {
  const subject = base.documents.find(doc => doc.kind === "subject" && doc.content.id === edit.subjectId);
  if (subject?.kind !== "subject") return false;
  // Alias IDs are retained and their kind and spelling are immutable. A reviewed
  // transfer can change their subject, so check every membership of a competing ID.
  const alias = edit.alias;
  const competingAliases = alias ? base.documents.flatMap(doc => doc.kind === "alias" && doc.content.id !== alias.id &&
    doc.content.selectorKind === alias.selectorKind && doc.content.normalizedSelector === alias.value ? [doc.content.id] : []) : [];
  const { kind, ownerSubjectId } = subject.content;
  // The driver certificate includes both historical selectors and divergent introduction keys.
  const name = kind === "driver" && edit.newSelector !== undefined &&
    evidence.driverSpellings && !evidence.driverSpellings.includes(edit.newSelector) ? undefined : edit.newSelector;
  if (name === undefined && !competingAliases.length) return true;
  const targetKey = `${kind}:${name}`;
  const keysCovered = name === undefined || evidence.coversSubjectSpellings === true || (kind !== "driver" &&
    evidence.divergentNonDriverKeys !== undefined && !evidence.divergentNonDriverKeys.includes(targetKey));
  const retainedKeys: string[] = [];
  const otherScopes: string[] = [];
  for (const doc of base.documents) {
    if (doc.kind !== "subject" || doc.content.kind !== kind || doc.content.id === edit.subjectId) continue;
    if (!keysCovered && doc.content.canonicalKey === targetKey) retainedKeys.push(doc.content.id);
    if (doc.content.ownerSubjectId !== ownerSubjectId) otherScopes.push(doc.content.id);
  }
  // Until the first rules correction, the compiler applies a declared owner
  // retrospectively. A pending database owner claim can differ from the source.
  // Trust the installed target's scope only for an ID with no versioned rules.
  const { rows } = await db.query<{ usable: boolean }>(`with recursive lineage(id,parent) as (
    select id,predecessor_release_id from parameter_catalog.catalog_releases where id=$1
    union select r.id,r.predecessor_release_id from parameter_catalog.catalog_releases r join lineage l on r.id=l.parent
  ), claimants(id) as (
    select unnest($10::text[])
    union select rs.subject_id from parameter_catalog.catalog_release_subjects rs
      join lineage l on l.id=rs.release_id join parameter_catalog.catalog_subjects s on s.id=rs.subject_id
      where md5(coalesce(rs.selector_snapshot->'values'->>0,rs.selector_snapshot->>'value'))=md5($2)
        and rs.subject_id<>$3 and s.kind=$5
    union select ra.subject_id from parameter_catalog.catalog_release_subject_aliases ra
      join lineage l on l.id=ra.release_id where ra.alias_id=any($9::text[])
    union select rs.subject_id from parameter_catalog.catalog_release_subjects rs
      join lineage l on l.id=rs.release_id join parameter_catalog.catalog_subjects s on s.id=rs.subject_id
      where not $4::boolean and rs.subject_id<>$3 and s.kind=$5 and rs.selector_provenance->>'source'=$6
  ) select exists (select from lineage where parent is null)
    and ($7::bigint is null or (select count(*) from lineage)=$7)
    and not exists (select from unnest($9::text[]) candidate(id) where not exists (
      select from parameter_catalog.catalog_release_subject_aliases ra where ra.release_id=$1 and ra.alias_id=candidate.id))
    and not exists (select from lineage l left join parameter_catalog.catalog_materializations m on m.release_id=l.id
      where m.release_id is null or m.database_fingerprint<>m.compiled_fingerprint)
    and not exists (select from claimants c where c.id<>all($8::text[]) or exists (
      select from lineage l join parameter_catalog.catalog_release_subjects rs on rs.release_id=l.id
      where rs.subject_id=c.id and rs.rules_snapshot is not null)) as usable`,
  [base.manifest.release.id, name ?? null, edit.subjectId, keysCovered, kind, SUBJECT_IDENTITY_CORRECTION,
    evidence.releaseCount ?? null, otherScopes, competingAliases, retainedKeys]);
  return rows[0]?.usable === true;
}

/**
 * Before spelling history was certified, a subject could have an introduction
 * key that differed from its selector. With no identity corrections in a group,
 * membership retention guarantees all its prior keys and selectors are still in the target.
 * Require a verified relational projection for every release back to genesis.
 */
export async function readUnrenamedSubjectGroups(db: Queryable, baseReleaseId: string, expectedReleaseCount?: number) {
  const { rows } = await db.query<{ drivers: boolean; others: boolean }>(`with recursive lineage(id, parent) as (
    select id, predecessor_release_id from parameter_catalog.catalog_releases where id=$1
    union
    select r.id, r.predecessor_release_id from parameter_catalog.catalog_releases r join lineage l on r.id=l.parent
  ), corrected as (select distinct (s.kind='driver') as is_driver from lineage l
      join parameter_catalog.catalog_release_subjects rs on rs.release_id=l.id
      join parameter_catalog.catalog_subjects s on s.id=rs.subject_id
      where rs.selector_provenance->>'source'=$3)
    select not exists (select from corrected where is_driver) as drivers,
      not exists (select from corrected where not is_driver) as others
    where exists (select from lineage where parent is null)
      and ($2::bigint is null or (select count(*) from lineage)=$2)
      and not exists (select from lineage l left join parameter_catalog.catalog_materializations m on m.release_id=l.id
        where m.release_id is null or m.database_fingerprint<>m.compiled_fingerprint)`,
  [baseReleaseId, expectedReleaseCount ?? null, SUBJECT_IDENTITY_CORRECTION]);
  return rows[0] ?? { drivers: false, others: false };
}

export async function hasUnrenamedDriverHistory(db: Queryable, baseReleaseId: string, expectedReleaseCount?: number): Promise<boolean> {
  return (await readUnrenamedSubjectGroups(db, baseReleaseId, expectedReleaseCount)).drivers;
}

/** Before a subject's first correction its introduction key is still in the
 * installed document, including when it differed from the projected selector. */
export async function restoreSpellingEvidence(db: Queryable, target: CatalogReleaseNode, proof: CatalogInstallProof): Promise<CatalogInstallProof> {
  if (proof.driverSpellings && proof.divergentNonDriverKeys) return proof;
  const groups = await readUnrenamedSubjectGroups(db, target.manifest.release.id, proof.releaseCount);
  return { ...proof,
    ...(!proof.driverSpellings && groups.drivers && { driverSpellings: collectDriverSpellings(target.documents) }),
    ...(!proof.divergentNonDriverKeys && groups.others && { divergentNonDriverKeys: collectDivergentNonDriverKeys(target.documents) }),
  };
}
