import type { Queryable } from "../../../shared/database/client";
import { SUBJECT_IDENTITY_CORRECTION } from "../../catalog-kernel/compiler/subjectIdentity";
import type { SharedSpellingEdit } from "../../catalog-kernel/compiler/subjectIdentity";
import type { CatalogReleaseNode } from "../../catalog-kernel/compiler/types";

/** Only the new subject key/selector and alias natural key can acquire a historical owner. */
export async function isSharedSpellingHistoryCovered(
  db: Queryable, base: CatalogReleaseNode, edit: SharedSpellingEdit,
  evidence: { coversSubjectSpellings?: boolean; driverSpellings?: readonly string[]; releaseCount?: number },
): Promise<boolean> {
  const subject = base.documents.find(doc => doc.kind === "subject" && doc.content.id === edit.subjectId);
  if (subject?.kind !== "subject") return false;
  // Every historical alias ID is retained and its kind and spelling are immutable.
  // If another ID has the same spelling it may once have occupied this scope.
  const alias = edit.alias;
  if (alias && base.documents.some(doc => doc.kind === "alias" && doc.content.id !== alias.id &&
    doc.content.selectorKind === alias.selectorKind && doc.content.normalizedSelector === alias.value)) return false;
  const name = edit.newSelector;
  if (name === undefined) return true;
  const kind = subject.content.kind;
  // The compiler's driver certificate includes legacy natural keys distinct from the selector.
  if (kind === "driver" && evidence.driverSpellings && !evidence.driverSpellings.includes(name)) return true;
  if (!evidence.coversSubjectSpellings && base.documents.some(doc => doc.kind === "subject" &&
    doc.content.id !== edit.subjectId && doc.content.kind === kind && doc.content.canonicalKey === `${kind}:${name}`)) return false;
  // The relational projection stores the selector, not a divergent introduction key.
  // Such a key survives in the retained target document unless that subject was renamed.
  // A previous rename by a different subject with an uncertified introduction therefore
  // requires the authoritative compiler. An owner change alone preserves the key.
  const { rows } = await db.query<{ usable: boolean }>(`with recursive lineage(id,parent) as (
    select id,predecessor_release_id from parameter_catalog.catalog_releases where id=$1
    union select r.id,r.predecessor_release_id from parameter_catalog.catalog_releases r join lineage l on r.id=l.parent
  ) select exists (select from lineage where parent is null)
    and ($7::bigint is null or (select count(*) from lineage)=$7)
    and not exists (select from lineage l left join parameter_catalog.catalog_materializations m on m.release_id=l.id
      where m.release_id is null or m.database_fingerprint<>m.compiled_fingerprint)
    and not exists (select from parameter_catalog.catalog_release_subjects rs
      where md5(coalesce(rs.selector_snapshot->'values'->>0,rs.selector_snapshot->>'value'))=md5($2)
        and rs.subject_id<>$3)
    and ($4::boolean or not exists (select from lineage l
      join parameter_catalog.catalog_release_subjects rs on rs.release_id=l.id
      join parameter_catalog.catalog_subjects s on s.id=rs.subject_id
      where rs.subject_id<>$3 and s.kind=$5 and rs.selector_provenance->>'source'=$6)) as usable`,
  [base.manifest.release.id, name, edit.subjectId, evidence.coversSubjectSpellings === true,
    kind, SUBJECT_IDENTITY_CORRECTION, evidence.releaseCount ?? null]);
  return rows[0]?.usable === true;
}

/**
 * Before driver spelling history was certified, a driver could have an introduction
 * key that differed from its selector. With no identity corrections, membership
 * retention guarantees every prior driver key and selector is still in the target.
 * Require a verified relational projection for every release back to genesis.
 */
export async function hasUnrenamedDriverHistory(db: Queryable, baseReleaseId: string, expectedReleaseCount?: number): Promise<boolean> {
  const { rows } = await db.query<{ usable: boolean }>(`with recursive lineage(id, parent) as (
    select id, predecessor_release_id from parameter_catalog.catalog_releases where id=$1
    union
    select r.id, r.predecessor_release_id from parameter_catalog.catalog_releases r join lineage l on r.id=l.parent
  ) select exists (select from lineage where parent is null)
      and ($2::bigint is null or (select count(*) from lineage)=$2)
      and not exists (select from lineage l left join parameter_catalog.catalog_materializations m on m.release_id=l.id
        where m.release_id is null or m.database_fingerprint<>m.compiled_fingerprint)
      and not exists (select from lineage l join parameter_catalog.catalog_release_subjects rs on rs.release_id=l.id
        join parameter_catalog.catalog_subjects s on s.id=rs.subject_id
        where s.kind='driver' and rs.selector_provenance->>'source'=$3) as usable`,
  [baseReleaseId, expectedReleaseCount ?? null, SUBJECT_IDENTITY_CORRECTION]);
  return rows[0]?.usable === true;
}
