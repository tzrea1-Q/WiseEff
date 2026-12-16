import type { Queryable } from "../../shared/database/client";

export async function lockCatalogPointerForGovernance(db: { query(text: string): Promise<unknown> }) {
  await db.query(`do $$
    declare previous_timeout text := pg_catalog.current_setting('lock_timeout');
    begin
      perform pg_catalog.set_config('lock_timeout', '2s', true);
      begin
        perform pg_catalog.pg_advisory_xact_lock_shared(688004000041::bigint);
      exception when lock_not_available then
        perform pg_catalog.set_config('lock_timeout', previous_timeout, true);
        raise exception using errcode='PCA05', message='catalog current-pointer serialization timed out', detail='PCAT-GUARD-SYNCHRONIZATION-BUSY';
      end;
      perform pg_catalog.set_config('lock_timeout', previous_timeout, true);
    end $$`);
}

const recognitionKey = (organizationId: string) => `parameter-module-recognition:${organizationId}`;
const registrationKey = (organizationId: string) => `subject-registration:${organizationId}`;

/** Read-side admission in the writer lock order, before any DTS configuration lock.
 * A caller that cannot acquire every lock must abort the transaction. */
export async function tryLockDriverRecognitionRead(db: Queryable, organizationId: string): Promise<boolean> {
  const pointer = await db.query<{ locked: boolean }>(
    "select pg_catalog.pg_try_advisory_xact_lock_shared(688004000041::bigint) as locked"
  );
  if (!pointer.rows[0]?.locked) return false;
  for (const key of [recognitionKey(organizationId), registrationKey(organizationId)]) {
    const result = await db.query<{ locked: boolean }>(
      "select pg_catalog.pg_try_advisory_xact_lock_shared(pg_catalog.hashtextextended($1,0)) as locked", [key]
    );
    if (!result.rows[0]?.locked) return false;
  }
  return true;
}

export async function lockOrganizationModuleRecognition(db: Queryable, organizationId: string) {
  await lockProjectModuleRecognition(db, organizationId);
  // A rule/structure change validates capacity across all projects. Ordinary
  // project writers retain their original lock, but can overlap other purges.
  await db.query("select pg_advisory_xact_lock(40504,hashtext($1))", [organizationId]);
}

export async function lockProjectModuleRecognition(db: Queryable, organizationId: string) {
  await db.query("select pg_catalog.pg_advisory_xact_lock_shared(688004000041::bigint)");
  await db.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [recognitionKey(organizationId)]);
}

export async function lockOrganizationSubjectRegistration(db: Queryable, organizationId: string) {
  await lockCatalogPointerForGovernance(db);
  // ponytail: registration writes serialize per organization; partition by subject if throughput warrants it.
  await db.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [registrationKey(organizationId)]);
}

/** Catalog pointer → recognition → registration → module tree. */
export async function lockOrganizationModuleStructure(db: Queryable, organizationId: string) {
  await lockCatalogPointerForGovernance(db);
  await lockOrganizationModuleRecognition(db, organizationId);
  await lockOrganizationSubjectRegistration(db, organizationId);
  await db.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [`parameter-module-tree:${organizationId}`]);
}
