import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  privilegeVerificationFailureCodes,
  privilegeVerificationGateIds,
  serializeContract,
} from "../../parameter-catalog-contract";
import { applyMigrations, getEffectiveMigrationOrder } from "../../../shared/database/migrations";
import { withTestClusterRoleCatalogLock } from "../../../testing/testDatabase";
import {
  createEphemeralTestDatabase,
  createInMemoryTestDatabase,
  isTestDatabaseAvailable,
  type EphemeralTestDatabase,
} from "../../../testing/testDatabase";
import { migrationsDir, withTempDatabase } from "../../../testing/tempDatabase";
import {
  S2_SCH_0171_FINGERPRINT,
  S2_SCH_0176_FINGERPRINT,
  S2_SCH_0179_FINGERPRINT,
  S2_SCH_0180_FINGERPRINT,
  S2_SCH_0181_FINGERPRINT,
  S2_SCH_0182_FINGERPRINT,
  S2_SCH_0201_FINGERPRINT,
  S2_SCH_LIVE_FINGERPRINT,
  readCanonicalSchemaFingerprint,
} from "../../../testing/parameterCatalog";
import type { Database } from "../../../shared/database/client";
import {
  BINDING_CUTOVER_RELATIONS,
  CATALOG_MIGRATION_OWNER,
  CATALOG_RELATIONS,
  CATALOG_ROLES,
  CATALOG_SYNCHRONIZER_ROLE,
  EXCLUSIVE_LOCK_FUNCTION_IDENTITY,
  FLOOR_MIGRATION,
  GOVERNANCE_RELATIONS,
  GUARD_FUNCTION_IDENTITY,
  LEGACY_STRUCTURAL_TABLES,
  P01_FAILURE_CODE,
  P01_GATE_ID,
  P02_FAILURE_CODE,
  P02_GATE_ID,
  PARAMETER_GOVERNANCE_WRITER_ROLE,
  PUBLICATION_INTENT_REFERENCE_MIGRATION,
  PUBLICATION_ACTIVATION_MIGRATION,
  PUBLICATION_RUNTIME_MIGRATION,
  DEFINITION_REPLACEMENT_MIGRATION,
  CONFIGURATION_SCHEMA_MIGRATION,
  PUBLICATION_MIGRATION,
  ROLES_MIGRATION,
  SCHEMA_MIGRATION,
  SOURCE_OCCURRENCE_MIGRATION,
  PINNED_SOURCE_GRAPH_MIGRATION,
  SOURCE_OCCURRENCE_INTEGRITY_MIGRATION,
  PLANE_DISPOSAL_RESIDUE_MIGRATION,
  PLANE_DISPOSAL_GRANTS_MIGRATION,
  PLANE_DISPOSAL_DISPOSER_ACL_MIGRATION,
  PLANE_DISPOSAL_REGENERABLE_GRANTS_MIGRATION,
  PLANE_DISPOSAL_ALLOWS_DELETE_ACL_MIGRATION,
  PLANE_DISPOSAL_DEFINER_SELECT_MIGRATION,
  VERIFICATION_MIGRATION,
  VERIFICATION_RELATIONS,
  SYNCHRONIZER_EXECUTE_FUNCTION_NAMES,
  SYNCHRONIZER_HEAD_UPDATES,
  TRIGGER_SECURITY_DEFINER_FUNCTION_IDENTITIES,
  quoteIdent,
} from "./catalogRoleManifest";

const databaseAvailable = await isTestDatabaseAvailable();

if (!databaseAvailable) {
  throw new Error(
    "S2-RBAC role tests require a reachable real PostgreSQL server with pgvector; skipping is forbidden",
  );
}

const pgVectorInstalled = await (async () => {
  const probe = await createInMemoryTestDatabase();
  try {
    const result = await probe.query<{ installed: boolean }>(
      `select exists (
         select 1
         from pg_catalog.pg_extension
         where extname = 'vector'
       ) as installed`,
    );
    return result.rows[0]?.installed === true;
  } finally {
    await probe.rollback();
  }
})();

if (!pgVectorInstalled) {
  throw new Error(
    "S2-RBAC role tests require pgvector installed in the real PostgreSQL test database; skipping is forbidden",
  );
}

async function captureDatabaseError(action: Promise<unknown>): Promise<pg.DatabaseError> {
  try {
    await action;
  } catch (error) {
    expect(error).toBeInstanceOf(pg.DatabaseError);
    return error as pg.DatabaseError;
  }
  throw new Error("Expected PostgreSQL to reject the operation");
}

async function captureRoleStatementError(
  client: pg.Client,
  role: string,
  sql: string,
): Promise<pg.DatabaseError> {
  await client.query("begin");
  try {
    await client.query(`set local role ${quoteIdent(role)}`);
    return await captureDatabaseError(client.query(sql));
  } finally {
    await client.query("rollback").catch(() => undefined);
    await client.query("reset role").catch(() => undefined);
  }
}

async function withLocalRole<T>(
  client: pg.Client,
  role: string,
  fn: () => Promise<T>,
): Promise<T> {
  await client.query("begin");
  try {
    await client.query(`set local role ${quoteIdent(role)}`);
    return await fn();
  } finally {
    await client.query("rollback").catch(() => undefined);
    await client.query("reset role").catch(() => undefined);
  }
}

function assertSqlstate42501(
  error: pg.DatabaseError,
  gate: { id: string; code: string },
): void {
  expect(error.code, `${gate.id} ${gate.code} must come from the executed statement`).toBe(
    "42501",
  );
  expect(error.message.toLowerCase()).toContain("permission denied");
}

function p01Gate() {
  return { id: P01_GATE_ID, code: P01_FAILURE_CODE };
}

function p02Gate() {
  return { id: P02_GATE_ID, code: P02_FAILURE_CODE };
}

function uniqueRoleName(label: string): string {
  const rand = Math.floor(Math.random() * 1_000_000_000).toString(36);
  return `pcat_s2r_${label}_${process.pid}_${rand}`.replace(/[^a-z0-9_]/g, "").slice(0, 63);
}

async function withProductionLogin(
  admin: pg.Client,
  parentUrl: string,
  label: string,
  fn: (login: pg.Client, roleName: string) => Promise<void>,
): Promise<void> {
  const roleName = uniqueRoleName(label);
  const password = `s2rbac_${roleName}`;
  const databaseName = decodeURIComponent(new URL(parentUrl).pathname.replace(/^\//, ""));
  await admin.query(`
    create role ${quoteIdent(roleName)}
    login password '${password}'
    nosuperuser noinherit nocreaterole nocreatedb noreplication
  `);
  await admin.query(
    `grant connect on database ${quoteIdent(databaseName)} to ${quoteIdent(roleName)}`,
  );
  const url = new URL(parentUrl);
  url.username = roleName;
  url.password = password;
  const login = new pg.Client({ connectionString: url.toString() });
  try {
    await login.connect();
    await fn(login, roleName);
  } finally {
    await login.end().catch(() => undefined);
    await admin
      .query(`revoke connect on database ${quoteIdent(databaseName)} from ${quoteIdent(roleName)}`)
      .catch(() => undefined);
    await admin.query(`drop role if exists ${quoteIdent(roleName)}`);
  }
}

type CanonicalDriverFixture = {
  orgId: string;
  projectId: string;
  projectCode: string;
  attributionId: string;
  moduleId: string;
  releaseId: string;
  releaseSequence: number;
  releaseVersion: string;
  subjectId: string;
  canonicalKey: string;
  registrationId: string;
  placementId: string;
  configSetId: string;
  fileId: string;
  fileVersionId: string;
  configRevisionId: string;
  logicalNodeId: string;
  logicalNodeRevisionId: string;
  nodeOccurrenceId: string;
  propertyOccurrenceId: string;
  sourceOccurrenceId: string;
  sourcePinId: string;
  definitionId: string;
  revisionId: string;
  bindingId: string;
  valueId: string;
};

function assertSafeFixtureId(value: string): string {
  if (!/^[A-Za-z0-9-]+$/.test(value)) {
    throw new Error(`Refusing to interpolate non-identifier ${value}`);
  }
  return value;
}

function sqlText(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function canonicalDriverFixture(suffix: string, releaseSequence: number): CanonicalDriverFixture {
  const fixture = {
    orgId: `org-s2r-${suffix}`,
    projectId: `prj-s2r-${suffix}`,
    projectCode: `S2R${suffix.toUpperCase()}`.slice(0, 16),
    attributionId: `asub-s2r-${suffix}`,
    moduleId: `pmod-s2r-${suffix}`,
    releaseId: `crel-s2r-${suffix}`,
    releaseSequence,
    releaseVersion: `s2r-${suffix}`,
    subjectId: `csub-s2r-${suffix}`,
    canonicalKey: `s2r${suffix},driver`,
    registrationId: `reg-s2r-${suffix}`,
    placementId: `place-s2r-${suffix}`,
    configSetId: `dcs-s2r-${suffix}`,
    fileId: `file-s2r-${suffix}`,
    fileVersionId: `fver-s2r-${suffix}`,
    configRevisionId: `crev-s2r-${suffix}`,
    logicalNodeId: `logical-s2r`,
    logicalNodeRevisionId: `lnrev-s2r-${suffix}`,
    nodeOccurrenceId: `node-occ-s2r-${suffix}`,
    propertyOccurrenceId: `prop-occ-s2r-${suffix}`,
    sourceOccurrenceId: `src-occ-s2r-${suffix}`,
    sourcePinId: `spin-s2r-${suffix}`,
    definitionId: `pdef-s2r-${suffix}`,
    revisionId: `drev-s2r-${suffix}`,
    bindingId: `bind-s2r-${suffix}`,
    valueId: `pval-s2r-${suffix}`,
  };
  for (const value of Object.values(fixture)) {
    if (typeof value === "string") {
      assertSafeFixtureId(value.replaceAll(",", ""));
    }
  }
  return fixture;
}

async function commitCanonicalDriverCatalog(
  client: pg.Client,
  fixture: CanonicalDriverFixture,
  options: { includePlacement: boolean; includeBinding: boolean; legacyModule?: boolean },
): Promise<void> {
  const name = sqlText(`S2-RBAC ${fixture.releaseVersion}`);
  const statements = [
    `insert into public.organizations (id, name) values (${sqlText(fixture.orgId)}, ${name})`,
    `insert into public.projects (id, organization_id, name, code)
     values (${sqlText(fixture.projectId)}, ${sqlText(fixture.orgId)}, ${name}, ${sqlText(fixture.projectCode)})`,
    `insert into public.attribution_subjects (
       id, organization_id, subject_kind, display_name, source_key
     ) values (
       ${sqlText(fixture.attributionId)}, ${sqlText(fixture.orgId)}, 'driver-registration',
       ${name}, ${sqlText(`compatible:${fixture.canonicalKey}`)}
     )`,
    `insert into public.driver_registrations (
       attribution_subject_id, driver_nature, instance_cardinality
     ) values (${sqlText(fixture.attributionId)}, 'physical-device', 'multiple')`,
    `insert into public.parameter_modules (
       id, organization_id, name, path, depth, kind, origin, attribution_subject_id
     ) values (
       ${sqlText(fixture.moduleId)}, ${sqlText(fixture.orgId)}, ${name},
       ${sqlText(fixture.moduleId)}, 1, ${options.legacyModule ? "'driver-group'" : "'business'"}, 'curated', ${options.legacyModule ? sqlText(fixture.attributionId) : "null"}
     )`,
    `insert into parameter_catalog.catalog_releases (
       id, release_sequence, release_version, release_digest,
       compiled_model_digest, toolchain_digest, published_at
     ) values (
       ${sqlText(fixture.releaseId)}, ${fixture.releaseSequence}, ${sqlText(fixture.releaseVersion)},
       ${sqlText(`sha256:${fixture.releaseVersion}`)},
       ${sqlText(`sha256:${fixture.releaseVersion}-model`)},
       ${sqlText(`sha256:${fixture.releaseVersion}-toolchain`)},
       '2026-09-03T00:00:00Z'
     )`,
    `insert into parameter_catalog.catalog_subjects (
       id, introduced_release_id, kind, canonical_key
     ) values (
       ${sqlText(fixture.subjectId)}, ${sqlText(fixture.releaseId)}, 'driver',
       ${sqlText(fixture.canonicalKey)}
     )`,
    `insert into parameter_catalog.catalog_drivers (subject_id, nature, cardinality)
     values (${sqlText(fixture.subjectId)}, 'physical-device', 'multiple')`,
    `insert into parameter_catalog.catalog_release_subjects (
       release_id, subject_id, lifecycle, selector_snapshot, selector_provenance
     ) values (${sqlText(fixture.releaseId)}, ${sqlText(fixture.subjectId)}, 'active', '{}', '{}')`,
  ];

  if (options.includePlacement) {
    statements.push(
      `insert into parameter_catalog.organization_subject_registrations (
         id, organization_id, subject_id, status, registration_method, proof, current_placement_id
       ) values (
         ${sqlText(fixture.registrationId)}, ${sqlText(fixture.orgId)}, ${sqlText(fixture.subjectId)},
         'active', 'explicit', '{}', ${sqlText(fixture.placementId)}
       )`,
      `insert into parameter_catalog.subject_placements (
         id, registration_id, organization_id, module_id, origin
       ) values (
         ${sqlText(fixture.placementId)}, ${sqlText(fixture.registrationId)},
         ${sqlText(fixture.orgId)}, ${sqlText(fixture.moduleId)}, 'curated'
       )`,
    );
  }

  if (options.includeBinding) {
    statements.push(
      `insert into public.dts_config_set (
         id, organization_id, project_id, name
       ) values (
         ${sqlText(fixture.configSetId)}, ${sqlText(fixture.orgId)},
         ${sqlText(fixture.projectId)}, 's2r-source'
       )`,
      `insert into public.project_parameter_files (
         id, organization_id, project_id, file_name, format, config_set_id, config_set_role
       ) values (
         ${sqlText(fixture.fileId)}, ${sqlText(fixture.orgId)}, ${sqlText(fixture.projectId)},
         'source-s2r.dts', 'dts', ${sqlText(fixture.configSetId)}, 'base'
       )`,
      `insert into public.project_parameter_file_versions (
         id, file_id, version_number, storage_key, checksum, size_bytes, origin
       ) values (
         ${sqlText(fixture.fileVersionId)}, ${sqlText(fixture.fileId)}, 1,
         ${sqlText(`source-s2r/${fixture.releaseVersion}`)},
         ${sqlText(`sha256:${fixture.releaseVersion}-file`)}, 1, 'upload'
       )`,
      `update public.project_parameter_files
          set current_version_id = ${sqlText(fixture.fileVersionId)}
        where id = ${sqlText(fixture.fileId)}`,
      `insert into public.dts_config_revisions (
         id, organization_id, project_id, config_set_id, revision_number, status
       ) values (
         ${sqlText(fixture.configRevisionId)}, ${sqlText(fixture.orgId)},
         ${sqlText(fixture.projectId)}, ${sqlText(fixture.configSetId)}, 1, 'resolved'
       )`,
      `insert into public.dts_config_revision_members (
         id, config_revision_id, file_id, file_version_id, role, sort_order, source_name
       ) values (
         ${sqlText(`member-s2r-${fixture.releaseVersion}`)},
         ${sqlText(fixture.configRevisionId)}, ${sqlText(fixture.fileId)},
         ${sqlText(fixture.fileVersionId)}, 'base', 0, 'source-s2r.dts'
       )`,
      `insert into public.dts_logical_nodes (
         id, organization_id, project_id, config_set_id
       ) values (
         ${sqlText(fixture.logicalNodeId)}, ${sqlText(fixture.orgId)},
         ${sqlText(fixture.projectId)}, ${sqlText(fixture.configSetId)}
       )`,
      `insert into public.dts_logical_node_revisions (
         id, logical_node_id, config_revision_id, node_locator, name, compatible
       ) values (
         ${sqlText(fixture.logicalNodeRevisionId)}, ${sqlText(fixture.logicalNodeId)},
         ${sqlText(fixture.configRevisionId)}, '/s2r', 's2r', 's2r,fixture'
       )`,
      `insert into public.dts_node_occurrences (
         id, config_revision_id, file_version_id, name, node_path,
         start_offset, end_offset, start_line, start_column, end_line, end_column, raw_text
       ) values (
         ${sqlText(fixture.nodeOccurrenceId)}, ${sqlText(fixture.configRevisionId)},
         ${sqlText(fixture.fileVersionId)}, 's2r', '/s2r', 0, 10, 1, 1, 1, 10, 's2r'
       )`,
      `insert into public.dts_property_occurrences (
         id, config_revision_id, node_occurrence_id, file_version_id, property_name,
         start_offset, end_offset, start_line, start_column, end_line, end_column, raw_text
       ) values (
         ${sqlText(fixture.propertyOccurrenceId)}, ${sqlText(fixture.configRevisionId)},
         ${sqlText(fixture.nodeOccurrenceId)}, ${sqlText(fixture.fileVersionId)},
         'iin_max', 1, 2, 1, 2, 1, 3, '1'
       )`,
      `insert into public.dts_occurrence_effects (
         id, config_revision_id, logical_node_revision_id, property_occurrence_id,
         node_occurrence_id, property_name, effect_kind, source_order
       ) values (
         ${sqlText(`effect-s2r-${fixture.releaseVersion}`)}, ${sqlText(fixture.configRevisionId)},
         ${sqlText(fixture.logicalNodeRevisionId)}, ${sqlText(fixture.propertyOccurrenceId)},
         ${sqlText(fixture.nodeOccurrenceId)}, 'iin_max', 'set', 0
       )`,
      `insert into parameter_catalog.project_parameter_source_occurrences (
         id, organization_id, project_id, config_set_id, file_id, occurrence_kind, logical_node_id
       ) values (
         ${sqlText(fixture.sourceOccurrenceId)}, ${sqlText(fixture.orgId)},
         ${sqlText(fixture.projectId)}, ${sqlText(fixture.configSetId)},
         ${sqlText(fixture.fileId)}, 'dts', ${sqlText(fixture.logicalNodeId)}
       )`,
      `insert into parameter_catalog.parameter_definitions (
         id, introduced_release_id, subject_id, property_key, current_revision_id
       ) values (
         ${sqlText(fixture.definitionId)}, ${sqlText(fixture.releaseId)},
         ${sqlText(fixture.subjectId)}, 'iin_max', ${sqlText(fixture.revisionId)}
       )`,
      `insert into parameter_catalog.definition_revisions (
         id, definition_id, revision_number, catalog_release_id, content_digest, content
       ) values (
         ${sqlText(fixture.revisionId)}, ${sqlText(fixture.definitionId)}, 1,
         ${sqlText(fixture.releaseId)}, ${sqlText(`sha256:${fixture.releaseVersion}-rev`)}, '{}'
       )`,
      `insert into parameter_catalog.catalog_release_definition_heads (
         release_id, definition_id, revision_id
       ) values (
         ${sqlText(fixture.releaseId)}, ${sqlText(fixture.definitionId)}, ${sqlText(fixture.revisionId)}
       )`,
      `insert into parameter_catalog.catalog_materializations (
         release_id, compiled_fingerprint, database_fingerprint, attempt_id, success_audit_ref
       ) values (
         ${sqlText(fixture.releaseId)},
         ${sqlText(`sha256:${fixture.releaseVersion}-compiled-fp`)},
         ${sqlText(`sha256:${fixture.releaseVersion}-database-fp`)},
         ${sqlText(`${fixture.releaseVersion}-attempt`)},
         ${sqlText(`${fixture.releaseVersion}-audit`)}
       )`,
      `insert into parameter_catalog.project_parameter_bindings (
         id, organization_id, catalog_release_id, project_id, logical_node_id, registration_id,
         subject_id, definition_id, effective_revision_id, current_value_id, source_occurrence_id
       ) values (
         ${sqlText(fixture.bindingId)}, ${sqlText(fixture.orgId)}, ${sqlText(fixture.releaseId)},
         ${sqlText(fixture.projectId)}, ${sqlText(fixture.logicalNodeId)}, ${sqlText(fixture.registrationId)},
         ${sqlText(fixture.subjectId)}, ${sqlText(fixture.definitionId)},
         ${sqlText(fixture.revisionId)}, ${sqlText(fixture.valueId)}, ${sqlText(fixture.sourceOccurrenceId)}
       )`,
      `insert into parameter_catalog.project_parameter_values (
         id, binding_id, definition_id, definition_revision_id,
         source_ref, config_revision_id, value_digest, value_kind, value
       ) values (
         ${sqlText(fixture.valueId)}, ${sqlText(fixture.bindingId)}, ${sqlText(fixture.definitionId)},
         ${sqlText(fixture.revisionId)}, 'source-s2r', ${sqlText(fixture.configRevisionId)},
         'sha256:s2r-value', 'number', '1'
       )`,
      `insert into parameter_catalog.project_value_source_pins (
         id, project_value_id, binding_id, definition_id, organization_id, project_id,
         source_occurrence_id, config_revision_id, file_id, file_version_id, format,
         property_occurrence_id, locator, locator_digest
       ) values (
         ${sqlText(fixture.sourcePinId)}, ${sqlText(fixture.valueId)}, ${sqlText(fixture.bindingId)},
         ${sqlText(fixture.definitionId)}, ${sqlText(fixture.orgId)}, ${sqlText(fixture.projectId)},
         ${sqlText(fixture.sourceOccurrenceId)}, ${sqlText(fixture.configRevisionId)},
         ${sqlText(fixture.fileId)}, ${sqlText(fixture.fileVersionId)}, 'dts',
         ${sqlText(fixture.propertyOccurrenceId)},
         ${sqlText(JSON.stringify({
           kind: "dts-property",
           propertyOccurrenceId: fixture.propertyOccurrenceId,
           nodeOccurrenceId: fixture.nodeOccurrenceId,
           fileVersionId: fixture.fileVersionId,
           propertyName: "iin_max",
         }))}::jsonb, 'sha256:s2r-source-pin'
       )`,
    );
  }

  await client.query("begin");
  try {
    await client.query(`${statements.join(";\n")};\nset constraints all immediate`);
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  }
}

async function aclSnapshot(db: { query(text: string): Promise<{ rows: unknown[] }> }) {
  const query = async <Row>(text: string): Promise<Row[]> => {
    const result = await db.query(text);
    return result.rows as Row[];
  };

  const owners = await query<{ kind: string; name: string; owner: string }>(`
        select 'table'::text as kind, class.relname as name, pg_catalog.pg_get_userbyid(class.relowner) as owner
        from pg_catalog.pg_class class
        join pg_catalog.pg_namespace namespace on namespace.oid = class.relnamespace
        where namespace.nspname = 'parameter_catalog'
          and class.relkind in ('r', 'p', 'S')
        union all
        select 'function',
          procedure.proname || '(' || pg_catalog.pg_get_function_identity_arguments(procedure.oid) || ')',
          pg_catalog.pg_get_userbyid(procedure.proowner)
        from pg_catalog.pg_proc procedure
        join pg_catalog.pg_namespace namespace on namespace.oid = procedure.pronamespace
        where namespace.nspname = 'parameter_catalog'
        union all
        select 'schema', namespace.nspname, pg_catalog.pg_get_userbyid(namespace.nspowner)
        from pg_catalog.pg_namespace namespace
        where namespace.nspname = 'parameter_catalog'
        order by 1, 2
      `);
  const roleAttrs = await query<{
    rolname: string;
    rolcanlogin: boolean;
    rolsuper: boolean;
    rolinherit: boolean;
  }>(`
        select rolname, rolcanlogin, rolsuper, rolinherit
        from pg_catalog.pg_roles
        where rolname in (
          'catalog_migration_owner',
          'catalog_synchronizer_role',
          'parameter_governance_writer_role',
          'catalog_mod_d02_capture_owner',
          'wiseeff_mod_d02_capture',
          'wiseeff_mod_d02_source_reader'
        )
        order by rolname
      `);
  const tableGrants = await query<{
    grantee: string;
    table_name: string;
    privilege_type: string;
  }>(`
        select grantee, table_schema, table_name, privilege_type
        from information_schema.role_table_grants
        where table_schema = 'parameter_catalog'
          or (table_schema in ('public', 'catalog_publication')
            and grantee in ('catalog_mod_d02_capture_owner', 'wiseeff_mod_d02_capture', 'wiseeff_mod_d02_source_reader'))
        order by grantee, table_schema, table_name, privilege_type
      `);
  const columnGrants = await query<{
    grantee: string;
    table_name: string;
    column_name: string;
    privilege_type: string;
  }>(`
        select grantee, table_schema, table_name, column_name, privilege_type
        from information_schema.column_privileges
        where table_schema = 'parameter_catalog'
          and grantee in ('catalog_synchronizer_role', 'parameter_governance_writer_role')
          or (table_schema in ('public', 'parameter_catalog', 'catalog_publication')
            and grantee in ('catalog_mod_d02_capture_owner', 'wiseeff_mod_d02_capture', 'wiseeff_mod_d02_source_reader'))
        order by grantee, table_schema, table_name, column_name, privilege_type
      `);
  // Trigger functions are not directly callable, so public triggers are not reachable Catalog ACL.
  const functionExecute = await query<{
    role_name: string;
    function_name: string;
    can_execute: boolean;
  }>(`
        select
          role_name,
          namespace.nspname || '.' || procedure.proname as function_name,
          pg_catalog.has_function_privilege(
            role_name,
            procedure.oid,
            'execute'
          ) as can_execute
        from pg_catalog.pg_proc procedure
        join pg_catalog.pg_namespace namespace on namespace.oid = procedure.pronamespace
        cross join (
          values
            ('public'),
            ('catalog_synchronizer_role'),
            ('parameter_governance_writer_role'),
            ('catalog_mod_d02_capture_owner'),
            ('wiseeff_mod_d02_capture'),
            ('wiseeff_mod_d02_source_reader')
        ) as roles(role_name)
        where namespace.nspname in ('public', 'parameter_catalog', 'catalog_publication')
          and not (namespace.nspname = 'public' and procedure.prorettype = 'pg_catalog.trigger'::pg_catalog.regtype)
        order by role_name, namespace.nspname, procedure.proname, pg_catalog.pg_get_function_identity_arguments(procedure.oid)
      `);
  const schemaUsage = await query<{ role_name: string; can_use: boolean }>(`
        select role_name, pg_catalog.has_schema_privilege(role_name, 'parameter_catalog', 'usage') as can_use
        from (
          values
            ('public'),
            ('catalog_synchronizer_role'),
            ('parameter_governance_writer_role')
        ) as roles(role_name)
        order by role_name
      `);
  const members = await query<{ granted: string; member: string }>(`
        select granted.rolname as granted, member.rolname as member
        from pg_catalog.pg_auth_members membership
        join pg_catalog.pg_roles granted on granted.oid = membership.roleid
        join pg_catalog.pg_roles member on member.oid = membership.member
        where granted.rolname in (
          'catalog_migration_owner',
          'catalog_synchronizer_role',
          'parameter_governance_writer_role'
        )
          and member.rolcanlogin
        order by granted.rolname, member.rolname
      `);
  const publicOwnerGrants = await query<{
    table_name: string;
    privilege_type: string;
  }>(`
        select table_name, privilege_type
        from information_schema.role_table_grants
        where table_schema = 'public'
          and grantee = 'catalog_migration_owner'
        order by table_name, privilege_type
      `);

  return { owners, roleAttrs, tableGrants, columnGrants, functionExecute, schemaUsage, members, publicOwnerGrants };
}

async function aclFingerprint(db: { query(text: string): Promise<{ rows: unknown[] }> }): Promise<string> {
  return createHash("sha256").update(JSON.stringify(await aclSnapshot(db))).digest("hex");
}

async function applyFeedbackSuccessors(db: Database, connectionString: string) {
  const historical = (await db.query<{ name: string; checksum: string }>(
    "select name, checksum from schema_migrations order by name",
  )).rows;
  expect(historical.at(-1)?.name).toBe("0182_legacy_dismissed_identity_reader.sql");
  const beforeAcl = await aclSnapshot(db);
  const files = (await fs.readdir(migrationsDir)).filter((name) => name.endsWith(".sql")).sort();
  const feedbackLast = "0189_log_skill_samples.sql";
  expect(await applyMigrations(db, migrationsDir, { through: feedbackLast })).toEqual(files.filter(
    (name) => name > "0182_legacy_dismissed_identity_reader.sql" && name <= feedbackLast,
  ));
  expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_0182_FINGERPRINT);
  expect(await aclSnapshot(db)).toEqual(beforeAcl);
  const sourceLast = "0201_source_revision_cohort_receipt.sql";
  expect(files).toContain(sourceLast);
  expect(await applyMigrations(db, migrationsDir, { through: sourceLast })).toEqual(files.filter((name) => name > feedbackLast && name <= sourceLast));
  const current = (await db.query<{ name: string; checksum: string }>(
    "select name, checksum from schema_migrations order by name",
  )).rows;
  expect(current.map(({ name }) => name)).toEqual(files.filter(name => name <= sourceLast));
  expect(current.slice(0, historical.length)).toEqual(historical);
  for (const { name, checksum } of current) {
    expect(checksum).toBe(createHash("sha256").update(await fs.readFile(path.join(migrationsDir, name), "utf8")).digest("hex"));
  }
  expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_0201_FINGERPRINT);
  const sourceFunctions = [
    { name: "assert_source_revision_cohort_receipt", arguments: "", security_definer: true },
    { name: "assert_source_revision_request", arguments: "", security_definer: true },
    { name: "canonical_source_absence_locator_digest", arguments: "locator jsonb", security_definer: false },
    { name: "protect_source_revision_context", arguments: "", security_definer: false },
    { name: "protect_source_revision_request", arguments: "", security_definer: false },
    { name: "valid_source_revision_absence_pin", arguments: "pin_id text", security_definer: true },
  ];
  const afterAcl = await aclSnapshot(db);
  const { owners: beforeOwners, functionExecute: beforeExecute, ...beforeUnchanged } = beforeAcl;
  const { owners: afterOwners, functionExecute: afterExecute, ...afterUnchanged } = afterAcl;
  expect(afterUnchanged).toEqual(beforeUnchanged);
  const rowStrings = (rows: unknown[]) => rows.map((row) => JSON.stringify(row)).sort();
  expect(rowStrings(afterOwners)).toEqual(rowStrings([...beforeOwners, ...sourceFunctions.map((item) => ({
    kind: "function", name: `${item.name}(${item.arguments})`, owner: CATALOG_MIGRATION_OWNER,
  }))]));
  const roles = ["public", CATALOG_SYNCHRONIZER_ROLE, PARAMETER_GOVERNANCE_WRITER_ROLE,
    "catalog_mod_d02_capture_owner", "wiseeff_mod_d02_capture", "wiseeff_mod_d02_source_reader"];
  expect(rowStrings(afterExecute)).toEqual(rowStrings([...beforeExecute, ...sourceFunctions.flatMap((item) => roles.map((role_name) => ({
    role_name, function_name: `parameter_catalog.${item.name}`, can_execute: false,
  })))]));
  const sourceGuards = await db.query<{
    name: string; arguments: string; owner: string; security_definer: boolean; settings: string[];
    direct_execute_denied: boolean; private_execute_acl: boolean;
  }>(`select p.proname as name, pg_catalog.pg_get_function_identity_arguments(p.oid) as arguments,
      pg_catalog.pg_get_userbyid(p.proowner) as owner, p.prosecdef as security_definer, p.proconfig as settings,
      not exists(select 1 from pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) acl
        where acl.grantee<>p.proowner and acl.privilege_type='EXECUTE') as private_execute_acl,
      not exists(select 1 from unnest($2::text[]) role_name
        where pg_catalog.has_function_privilege(role_name,p.oid,'execute')) as direct_execute_denied
    from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
    where n.nspname='parameter_catalog' and p.proname=any($1::text[]) order by p.proname`,
  [sourceFunctions.map((item) => item.name), [...roles, "catalog_publication_coordinator_role", "catalog_baseline_reader_role",
    "catalog_verification_writer_role", "catalog_verifier_role"]]);
  expect(sourceGuards.rows).toEqual(sourceFunctions.map((item) => ({ ...item, owner: CATALOG_MIGRATION_OWNER,
    settings: item.name === "canonical_source_absence_locator_digest" ? ["search_path=pg_catalog, parameter_catalog"]
      : ["search_path=pg_catalog, parameter_catalog, public"], direct_execute_denied: true, private_execute_acl: true,
  })));
  // Erasure deliberately adds its own private capability tables and controlled
  // writer RPCs. Keep the original source-revision ACL proof at its real phase,
  // then compare the complete upgraded ACL with the fresh live database in T13.
  const effectiveFiles = getEffectiveMigrationOrder(files, current.map(({ name }) => name));
  expect(await applyMigrations(db, migrationsDir)).toEqual(effectiveFiles.filter(name => name > sourceLast));
  expect((await db.query<{ name: string }>("select name from schema_migrations order by name")).rows.map(row => row.name)).toEqual([...effectiveFiles].sort());
  expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_LIVE_FINGERPRINT);
  expect(await applyMigrations(db, migrationsDir)).toEqual([]);
}

describe("canonical Catalog roles, grants, and guard reachability", () => {
  let database: EphemeralTestDatabase;
  let client: pg.Client;

  beforeAll(async () => {
    database = await createEphemeralTestDatabase("pcatrbac");
    client = new pg.Client({ connectionString: database.url });
    await client.connect();
  });

  afterAll(async () => {
    await client?.end().catch(() => undefined);
    await database?.drop();
  });

  it("keeps the frozen P01/P02 privilege gate identifiers", () => {
    expect([...privilegeVerificationGateIds]).toEqual([P01_GATE_ID, P02_GATE_ID]);
    expect([...privilegeVerificationFailureCodes]).toEqual([
      P01_FAILURE_CODE,
      P02_FAILURE_CODE,
    ]);
  });

  it("0180/0181 preserve the exact maintenance roles, column reads and function-only capture boundary", async () => {
    const maintenanceRoles = ["catalog_mod_d02_capture_owner", "wiseeff_mod_d02_capture", "wiseeff_mod_d02_source_reader"];
    const roles = await client.query(`
      select rolname, rolcanlogin, rolinherit, rolsuper, rolcreatedb, rolcreaterole,
        rolreplication, rolbypassrls, rolconfig
      from pg_catalog.pg_roles where rolname = any($1::text[]) order by rolname
    `, [maintenanceRoles]);
    expect(roles.rows).toEqual(maintenanceRoles.map((rolname) => ({
      rolname, rolcanlogin: rolname !== maintenanceRoles[0], rolinherit: false,
      rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false,
      rolbypassrls: false, rolconfig: rolname === maintenanceRoles[0] ? null : ["log_parameter_max_length=0"],
    })));
    expect((await client.query(`
      select member.roleid from pg_catalog.pg_auth_members member
      join pg_catalog.pg_roles child on child.oid = member.member
      join pg_catalog.pg_roles parent on parent.oid = member.roleid
      where child.rolname = any($1::text[]) or parent.rolname = any($1::text[])
    `, [maintenanceRoles])).rows).toEqual([]);

    // Preserve the checksum-pinned 0180 list and the exact forward auth reads.
    // 0321 extends the capture reader for the owner-aware Catalog snapshot and epoch.
    // 0345 lets the reader resolve an alias owner at its pinned release.
    const migration = await fs.readFile(path.join(migrationsDir, "0180_mod_d02_offline_capture.sql"), "utf8");
    expect(createHash("sha256").update(migration).digest("hex"))
      .toBe("3c7f39c3d5866b0a61be8ccd3b1a5f5c2d44514e9d77857634b303b7237caffb");
    const expectedColumns = [
      ...[...migration.matchAll(/grant select \(([^)]+)\)\s+on ([a-z_]+\.[a-z_]+)\s+to wiseeff_mod_d02_source_reader;/g)]
        .flatMap(([, columns, relation]) => columns.split(",").map((column) => `${relation}.${column.trim()}`)),
      "public.organizations.status",
      "public.project_members.organization_id", "public.project_members.project_id",
      "public.project_members.roles", "public.project_members.user_id",
      "public.users.external_tokens_revoked_at",
      "public.parameter_modules.archived_at",
      "parameter_catalog.catalog_state.subject_owner_epoch",
      "parameter_catalog.catalog_subjects.owner_subject_id",
      "parameter_catalog.catalog_release_subject_aliases.subject_id",
      "parameter_catalog.catalog_release_subjects.rules_snapshot",
      "parameter_catalog.organization_subject_registrations.display_alias",
      "parameter_catalog.organization_subject_registrations.owner_subject_id",
      "parameter_catalog.registration_effective_module.organization_id",
      "parameter_catalog.registration_effective_module.registration_id",
      "parameter_catalog.registration_effective_module.module_id",
    ].sort();
    expect(expectedColumns.length).toBeGreaterThan(0);
    const actualColumns = await client.query<{ identity: string }>(`
      select table_schema || '.' || table_name || '.' || column_name as identity
      from information_schema.column_privileges
      where grantee = 'wiseeff_mod_d02_source_reader' and privilege_type = 'SELECT'
    `);
    expect(actualColumns.rows.map(({ identity }) => identity).sort()).toEqual(expectedColumns);
    for (const role of maintenanceRoles.slice(1)) {
      expect((await client.query(`
        select c.oid from pg_catalog.pg_class c
        join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname in ('public', 'parameter_catalog', 'catalog_publication')
          and c.relkind in ('r', 'p', 'v') and (
            pg_catalog.has_table_privilege($1, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
            or pg_catalog.has_any_column_privilege($1, c.oid, 'INSERT,UPDATE'))
      `, [role])).rows).toEqual([]);
    }
    const functions = await client.query(`
      select p.proname, pg_catalog.pg_get_userbyid(p.proowner) as owner,
        p.prosecdef as security_definer, p.proconfig as settings,
        pg_catalog.has_function_privilege('public', p.oid, 'execute') as public_execute,
        pg_catalog.has_function_privilege('wiseeff_mod_d02_capture', p.oid, 'execute') as capture_execute,
        pg_catalog.has_function_privilege('wiseeff_mod_d02_source_reader', p.oid, 'execute') as reader_execute,
        pg_catalog.has_function_privilege('parameter_governance_writer_role', p.oid, 'execute') as writer_execute,
        pg_catalog.has_function_privilege('catalog_synchronizer_role', p.oid, 'execute') as synchronizer_execute,
        pg_catalog.pg_get_functiondef(p.oid) as definition
      from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'parameter_catalog' and p.proname = any($1::text[]) order by p.proname
    `, [["capture_mod_d02_pre_activation_v2", "mod_d02_canonical_json", "mod_d02_uri_component"]]);
    const bodyPins = [
      "2ceb9293b59eaa9d85f5bb1a086a21887740c35becb119e50e06652e76a2c47e",
      "178d84d4ac650819e7835ac4d9aacc48155ca2f5fbe0bbcd264c43f68f76b4cc",
      "f4f5c4ae92d4c7dff64d704687f91dfed731fe3c8ddce96666e0b4e9cd2f14ea",
    ];
    expect(functions.rows).toHaveLength(3);
    functions.rows.forEach(({ definition, ...row }, index) => {
      expect(createHash("sha256").update(definition).digest("hex")).toBe(bodyPins[index]);
      expect(row).toEqual({ proname: row.proname, owner: maintenanceRoles[0],
        security_definer: index === 0, settings: ["search_path=pg_catalog, pg_temp"],
        public_execute: false, capture_execute: index === 0, reader_execute: false,
        writer_execute: false, synchronizer_execute: false });
    });
    for (const role of maintenanceRoles.slice(1)) {
      const executable = await client.query<{ proname: string }>(`
        select p.proname from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('public', 'parameter_catalog', 'catalog_publication')
          and (n.nspname = 'parameter_catalog' or p.prosecdef)
          and pg_catalog.has_function_privilege($1, p.oid, 'execute')
      `, [role]);
      expect(executable.rows).toEqual(role === "wiseeff_mod_d02_capture"
        ? [{ proname: "capture_mod_d02_pre_activation_v2" }] : []);
    }
    const lockPrivileges = await client.query(`
      select pg_catalog.has_table_privilege('catalog_mod_d02_capture_owner',
          'parameter_catalog.catalog_activation_receipts', 'UPDATE') as receipt_update,
        pg_catalog.has_column_privilege('catalog_mod_d02_capture_owner',
          'catalog_publication.publication_policies', 'singleton', 'UPDATE') as policy_lock,
        pg_catalog.has_column_privilege('catalog_mod_d02_capture_owner',
          'catalog_publication.release_artifacts', 'artifact_digest', 'SELECT') as artifact_read
    `);
    expect(lockPrivileges.rows).toEqual([{ receipt_update: true, policy_lock: true, artifact_read: true }]);
  });

  it("T1: Catalog relations and exact functions retain their NOLOGIN owners", async () => {
    const tables = await client.query<{ tablename: string; tableowner: string }>(`
      select tablename, tableowner
      from pg_catalog.pg_tables
      where schemaname = 'parameter_catalog'
      order by tablename
    `);
    expect(tables.rows.map((row) => row.tablename)).toEqual([
      ...CATALOG_RELATIONS,
      ...GOVERNANCE_RELATIONS,
      ...BINDING_CUTOVER_RELATIONS,
      ...VERIFICATION_RELATIONS,
      "catalog_archive_writes",
      "definition_erasures",
      "definition_purge_rows",
      "dts_file_occurrence_indexes",
      "dts_managed_scope_carried_pins",
      "dts_managed_scope_closures",
      "dts_occurrence_sources",
      "json_instance_corrections",
      "log_erasures",
      "module_structure_export_baselines",
      "module_structure_created_refs",
      "module_structure_driver_publications",
      "organization_log_erasure_objects",
      "organization_parameter_erasure_objects",
      "project_erasures",
      "project_usage_epochs",
      "source_binding_suspension_receipts",
    ].sort());
    expect(new Set(tables.rows.map((row) => row.tableowner))).toEqual(
      new Set([CATALOG_MIGRATION_OWNER]),
    );
    const baselinePrivileges = await client.query<{ read: boolean; insert: boolean; update: boolean; remove: boolean }>(`
      select has_table_privilege($1, 'parameter_catalog.module_structure_export_baselines', 'SELECT') as read,
             has_table_privilege($1, 'parameter_catalog.module_structure_export_baselines', 'INSERT') as insert,
             has_table_privilege($1, 'parameter_catalog.module_structure_export_baselines', 'UPDATE') as update,
             has_table_privilege($1, 'parameter_catalog.module_structure_export_baselines', 'DELETE') as remove
    `, [PARAMETER_GOVERNANCE_WRITER_ROLE]);
    expect(baselinePrivileges.rows).toEqual([{ read: true, insert: true, update: false, remove: false }]);
    const mappingPrivileges = await client.query(`select
      has_table_privilege($1, 'parameter_catalog.module_structure_created_refs', 'SELECT') as read,
      has_table_privilege($1, 'parameter_catalog.module_structure_created_refs', 'INSERT') as insert,
      has_table_privilege($1, 'parameter_catalog.module_structure_created_refs', 'UPDATE') as update,
      has_table_privilege($1, 'parameter_catalog.module_structure_created_refs', 'DELETE') as remove`, [PARAMETER_GOVERNANCE_WRITER_ROLE]);
    expect(mappingPrivileges.rows).toEqual([{ read: true, insert: true, update: false, remove: false }]);
    const driverImportPrivileges = await client.query(`select
      has_table_privilege($1, 'parameter_catalog.module_structure_driver_publications', 'SELECT') as read,
      has_table_privilege($1, 'parameter_catalog.module_structure_driver_publications', 'INSERT') as insert,
      has_table_privilege($1, 'parameter_catalog.module_structure_driver_publications', 'UPDATE') as update,
      has_table_privilege($1, 'parameter_catalog.module_structure_driver_publications', 'DELETE') as remove`, [PARAMETER_GOVERNANCE_WRITER_ROLE]);
    expect(driverImportPrivileges.rows).toEqual([{ read: true, insert: true, update: false, remove: false }]);
    const driverImportColumns = await client.query<{ column_name: string }>(`select column_name from information_schema.columns
      where table_schema='parameter_catalog' and table_name='module_structure_driver_publications'
        and has_column_privilege($1, 'parameter_catalog.module_structure_driver_publications', column_name, 'UPDATE') order by column_name`,
      [PARAMETER_GOVERNANCE_WRITER_ROLE]);
    expect(driverImportColumns.rows.map(row => row.column_name)).toEqual(["allocated_subjects", "applied_receipt", "candidate_id", "job_id"]);

    const functions = await client.query<{ function_name: string; owner: string }>(`
      select procedure.proname as function_name, pg_catalog.pg_get_userbyid(procedure.proowner) as owner
      from pg_catalog.pg_proc procedure
      join pg_catalog.pg_namespace namespace on namespace.oid = procedure.pronamespace
      where namespace.nspname = 'parameter_catalog'
    `);
    expect(functions.rows.length).toBeGreaterThan(0);
    const captureFunctions = new Set([
      "capture_mod_d02_pre_activation_v2", "mod_d02_canonical_json", "mod_d02_uri_component",
    ]);
    expect(functions.rows.filter((row) => captureFunctions.has(row.function_name))).toHaveLength(3);
    for (const row of functions.rows) {
      expect(row.owner).toBe(captureFunctions.has(row.function_name)
        ? "catalog_mod_d02_capture_owner" : CATALOG_MIGRATION_OWNER);
    }

    const schema = await client.query<{ owner: string }>(`
      select pg_catalog.pg_get_userbyid(namespace.nspowner) as owner
      from pg_catalog.pg_namespace namespace
      where namespace.nspname = 'parameter_catalog'
    `);
    expect(schema.rows).toEqual([{ owner: CATALOG_MIGRATION_OWNER }]);

    const roles = await client.query<{
      rolname: string;
      rolcanlogin: boolean;
      rolsuper: boolean;
    }>(`
      select rolname, rolcanlogin, rolsuper
      from pg_catalog.pg_roles
      where rolname = any($1::text[])
      order by rolname
    `, [[...CATALOG_ROLES]]);
    expect(roles.rows).toEqual(
      [...CATALOG_ROLES].sort().map((rolname) => ({
        rolname,
        rolcanlogin: false,
        rolsuper: false,
      })),
    );
  });

  it("T2: parameter_governance_writer_role can EXECUTE the current-release guard", async () => {
    const privilege = await client.query<{ allowed: boolean }>(`
      select pg_catalog.has_function_privilege(
        $1,
        $2,
        'execute'
      ) as allowed
    `, [PARAMETER_GOVERNANCE_WRITER_ROLE, GUARD_FUNCTION_IDENTITY]);
    expect(privilege.rows).toEqual([{ allowed: true }]);

    const typed = await captureRoleStatementError(
      client,
      PARAMETER_GOVERNANCE_WRITER_ROLE,
      `select ${GUARD_FUNCTION_IDENTITY.replace("text,text,text,text", "'rel', 'dig', 'sub', 'active'")}`,
    );
    expect(typed.code).toBe("PCA04");
    expect(typed.detail).toBe("PCAT-GUARD-DRIFT");
  });

  it("bounds planning and execution of current Binding reads without suspensions", async () => {
    expect((await client.query("select count(*)::integer as count from parameter_catalog.source_binding_suspension_receipts")).rows)
      .toEqual([{ count: 0 }]);
    await client.query("begin");
    try {
      // A source-free catalog must not spend ordinary read latency compiling a
      // deeply nested historical proof. Keep normal planner/JIT settings and
      // bound this statement, rather than increasing workflow test timeouts.
      await client.query("set local statement_timeout='5s'");
      const result = await client.query<{ "QUERY PLAN": Array<{ "Planning Time": number; "Execution Time": number }> }>(
        "explain (analyze,buffers,settings,format json) select count(*) from parameter_catalog.current_project_parameter_bindings",
      );
      const plan = result.rows[0]["QUERY PLAN"][0];
      expect(plan["Planning Time"] + plan["Execution Time"]).toBeLessThan(5000);
    } finally {
      await client.query("rollback");
    }
  });

  it("exposes only a scoped suspension boolean to the baseline reader", async () => {
    const routine = await client.query(`select pg_get_userbyid(p.proowner) as owner,p.prosecdef as security_definer,
      p.provolatile::text as volatility,p.proconfig as settings,
      has_function_privilege('public',p.oid,'EXECUTE') as public_execute,
      has_function_privilege('catalog_baseline_reader_role',p.oid,'EXECUTE') as reader_execute,
      has_function_privilege('parameter_governance_writer_role',p.oid,'EXECUTE') as writer_execute,
      has_function_privilege('catalog_synchronizer_role',p.oid,'EXECUTE') as synchronizer_execute,
      has_function_privilege('catalog_baseline_reader_role','parameter_catalog.source_revision_exclusion_matches(text,text,text,text,text)','EXECUTE') as private_probe,
      has_function_privilege('catalog_baseline_reader_role','parameter_catalog.find_source_binding_suspension(text,text,text,text,jsonb)','EXECUTE') as private_lookup,
      has_table_privilege('catalog_baseline_reader_role','parameter_catalog.source_binding_suspension_receipts','SELECT') as receipt_read,
      has_table_privilege('catalog_baseline_reader_role','public.dts_config_revisions','SELECT') as dts_read
      from pg_proc p where p.oid='parameter_catalog.current_source_binding_is_suspended(text,text,text)'::regprocedure`);
    expect(routine.rows).toEqual([{ owner: CATALOG_MIGRATION_OWNER, security_definer: true, volatility: "s",
      settings: ["search_path=pg_catalog, parameter_catalog, public"], public_execute: false, reader_execute: true,
      writer_execute: false, synchronizer_execute: false, private_probe: false, private_lookup: false, receipt_read: false, dts_read: false }]);
    await withLocalRole(client, "catalog_baseline_reader_role", async () => {
      expect((await client.query("select parameter_catalog.current_source_binding_is_suspended('missing-org','missing-project','missing-binding') as suspended")).rows)
        .toEqual([{ suspended: false }]);
    });
  });

  it("T3: re-running 0138 at its historical migration boundary is idempotent", async () => {
    await withTempDatabase(
      { prefix: "pcat_rbac_0138_replay", migrate: false },
      async ({ db }) => {
        await applyMigrations(db, migrationsDir, { through: ROLES_MIGRATION });
        await withTestClusterRoleCatalogLock(async () => {
          const before = await aclFingerprint(db);
          const sql = await fs.readFile(path.join(migrationsDir, ROLES_MIGRATION), "utf8");
          await db.query(sql);
          const after = await aclFingerprint(db);
          expect(after).toBe(before);
          expect(before).toMatch(/^[0-9a-f]{64}$/);
        });
      },
    );
  }, 120_000);

  it("T4: PUBLIC remains revoked for Catalog tables and the guard", async () => {
    const publicExecute = await client.query<{ allowed: boolean }>(`
      select pg_catalog.has_function_privilege('public', $1, 'execute') as allowed
    `, [GUARD_FUNCTION_IDENTITY]);
    expect(publicExecute.rows).toEqual([{ allowed: false }]);

    const publicTables = await client.query<{ count: string }>(`
      select count(*)::text as count
      from information_schema.role_table_grants
      where table_schema = 'parameter_catalog'
        and grantee = 'PUBLIC'
    `);
    expect(publicTables.rows).toEqual([{ count: "0" }]);

    const publicSchema = await client.query<{ allowed: boolean }>(`
      select pg_catalog.has_schema_privilege('public', 'parameter_catalog', 'usage') as allowed
    `);
    expect(publicSchema.rows).toEqual([{ allowed: false }]);
  });

  it("T5: governance writer SELECT on catalog_state fails 42501 P01", async () => {
    const error = await captureRoleStatementError(
      client,
      PARAMETER_GOVERNANCE_WRITER_ROLE,
      "select * from parameter_catalog.catalog_state",
    );
    assertSqlstate42501(error, p01Gate());
    expect(`${error.table ?? ""} ${error.message}`).toMatch(/catalog_state/);
  });

  it("T6: governance writer INSERT/UPDATE/DELETE on catalog_releases fails 42501 P01", async () => {
    for (const sql of [
      `insert into parameter_catalog.catalog_releases (
         id, release_sequence, release_version, release_digest,
         compiled_model_digest, toolchain_digest, published_at
       ) values (
         'crel-p01-writer', 1, 'p01-writer', 'sha256:p01-writer',
         'sha256:p01-writer-model', 'sha256:p01-writer-toolchain', '2026-09-03T00:00:00Z'
       )`,
      "update parameter_catalog.catalog_releases set release_version = release_version where false",
      "delete from parameter_catalog.catalog_releases where false",
    ]) {
      const error = await captureRoleStatementError(
        client,
        PARAMETER_GOVERNANCE_WRITER_ROLE,
        sql,
      );
      assertSqlstate42501(error, p01Gate());
    }
  });

  it("T7: application and Agent cannot SET ROLE to Catalog writers", async () => {
    for (const label of ["app", "agt"] as const) {
      await withProductionLogin(client, database.url, label, async (login) => {
        for (const writer of CATALOG_ROLES) {
          const error = await captureDatabaseError(
            login.query(`set role ${quoteIdent(writer)}`),
          );
          assertSqlstate42501(error, p01Gate());
        }
      });
    }
  });

  it("T8: synchronizer can insert immutable Catalog rows and only column-limited head updates", async () => {
    await withLocalRole(client, CATALOG_SYNCHRONIZER_ROLE, async () => {
      const inserted = await client.query(`
        insert into parameter_catalog.catalog_releases (
          id, release_sequence, release_version, release_digest,
          compiled_model_digest, toolchain_digest, published_at
        ) values (
          'crel-sync-t8', 88008, 'sync-t8', 'sha256:sync-t8',
          'sha256:sync-t8-model', 'sha256:sync-t8-toolchain', '2026-09-03T00:00:00Z'
        )
      `);
      expect(inserted.rowCount).toBe(1);

      await client.query(`
        update parameter_catalog.catalog_state
        set ${SYNCHRONIZER_HEAD_UPDATES.catalog_state} = ${SYNCHRONIZER_HEAD_UPDATES.catalog_state}
        where false
      `);
      await client.query(`
        update parameter_catalog.parameter_definitions
        set ${SYNCHRONIZER_HEAD_UPDATES.parameter_definitions} = ${SYNCHRONIZER_HEAD_UPDATES.parameter_definitions}
        where false
      `);
    });

    const extraState = await captureRoleStatementError(
      client,
      CATALOG_SYNCHRONIZER_ROLE,
      "update parameter_catalog.catalog_state set singleton = true where false",
    );
    assertSqlstate42501(extraState, p01Gate());

    const extraDefinition = await captureRoleStatementError(
      client,
      CATALOG_SYNCHRONIZER_ROLE,
      "update parameter_catalog.parameter_definitions set property_key = property_key where false",
    );
    assertSqlstate42501(extraDefinition, p01Gate());
  });

  it("T9: verifier cannot SET ROLE, execute the guard, or call write-capable functions", async () => {
    await withProductionLogin(client, database.url, "vfy", async (login, verifier) => {
      const setRole = await captureDatabaseError(
        login.query(`set role ${quoteIdent(PARAMETER_GOVERNANCE_WRITER_ROLE)}`),
      );
      assertSqlstate42501(setRole, p01Gate());

      const execute = await captureDatabaseError(
        login.query(
          `select ${GUARD_FUNCTION_IDENTITY.replace("text,text,text,text", "'rel', 'dig', 'sub', 'active'")}`,
        ),
      );
      assertSqlstate42501(execute, p01Gate());

      const verifierGuard = await client.query<{ allowed: boolean }>(`
        select pg_catalog.has_function_privilege($1, $2, 'execute') as allowed
      `, [verifier, GUARD_FUNCTION_IDENTITY]);
      expect(verifierGuard.rows).toEqual([{ allowed: false }]);
    });

    const lockExecute = await client.query<{ allowed: boolean }>(`
      select pg_catalog.has_function_privilege(
        $1,
        'parameter_catalog.lock_catalog_state_pointer()',
        'execute'
      ) as allowed
    `, [PARAMETER_GOVERNANCE_WRITER_ROLE]);
    expect(lockExecute.rows).toEqual([{ allowed: false }]);
  });

  it("grants the synchronizer only its catalog predicates, locks, owner and adoption operations", async () => {
    const granted = await client.query<{
      proname: string;
      public_execute: boolean;
      writer_execute: boolean;
    }>(`
      select
        procedure.proname,
        pg_catalog.has_function_privilege('public', procedure.oid, 'execute') as public_execute,
        pg_catalog.has_function_privilege($2, procedure.oid, 'execute') as writer_execute
      from pg_catalog.pg_proc procedure
      join pg_catalog.pg_namespace namespace on namespace.oid = procedure.pronamespace
      where namespace.nspname = 'parameter_catalog'
        and pg_catalog.has_function_privilege($1, procedure.oid, 'execute')
      order by procedure.proname
    `, [CATALOG_SYNCHRONIZER_ROLE, PARAMETER_GOVERNANCE_WRITER_ROLE]);
    expect(granted.rows).toEqual(
      [...SYNCHRONIZER_EXECUTE_FUNCTION_NAMES].map((proname) => ({
        proname,
        public_execute: false,
        writer_execute: false,
      })),
    );
  });

  it("separates reviewed project adoption from the automatic worker and keeps the shared writer private", async () => {
    const { rows } = await client.query<{ name: string; owner: string; grantees: string[] }>(`
      select routine.proname as name, pg_get_userbyid(routine.proowner) as owner,
        array(select case when acl.grantee=0 then 'public' else pg_get_userbyid(acl.grantee)::text end
              from aclexplode(coalesce(routine.proacl,acldefault('f',routine.proowner))) acl
              where acl.grantee<>routine.proowner and acl.privilege_type='EXECUTE' order by 1) as grantees
        from pg_proc routine where routine.pronamespace='parameter_catalog'::regnamespace
        and routine.proname=any($1::text[]) order by routine.proname`, [[
      "adopt_reviewed_project_definition_revisions", "apply_project_definition_adoption",
      "preview_reviewed_project_definition_revisions", "project_definition_adoption_options",
      "reviewed_definition_adoption_audit_id", "reviewed_definition_adoption_receipt"
    ]]);
    expect(rows).toEqual([
      ["adopt_reviewed_project_definition_revisions", [PARAMETER_GOVERNANCE_WRITER_ROLE]],
      ["apply_project_definition_adoption", []],
      ["preview_reviewed_project_definition_revisions", [PARAMETER_GOVERNANCE_WRITER_ROLE]],
      ["project_definition_adoption_options", []],
      ["reviewed_definition_adoption_audit_id", []],
      ["reviewed_definition_adoption_receipt", [PARAMETER_GOVERNANCE_WRITER_ROLE]]
    ].map(([name, grantees]) => ({ name, owner: CATALOG_MIGRATION_OWNER, grantees })));
  });

  it("keeps placement and observation-match guards SECURITY DEFINER without writer execute", async () => {
    const rows = await client.query<{
      identity: string;
      owner: string;
      security_definer: boolean;
      settings: string[];
      public_execute: boolean;
      synchronizer_execute: boolean;
      writer_execute: boolean;
      coordinator_execute: boolean;
      reader_execute: boolean;
      verification_writer_execute: boolean;
      verifier_execute: boolean;
    }>(`
      select
        format(
          '%I.%I(%s)',
          namespace.nspname,
          procedure.proname,
          pg_catalog.pg_get_function_identity_arguments(procedure.oid)
        ) as identity,
        pg_catalog.pg_get_userbyid(procedure.proowner) as owner,
        procedure.prosecdef as security_definer,
        procedure.proconfig as settings,
        pg_catalog.has_function_privilege('public', procedure.oid, 'execute') as public_execute,
        pg_catalog.has_function_privilege($1, procedure.oid, 'execute') as synchronizer_execute,
        pg_catalog.has_function_privilege($2, procedure.oid, 'execute') as writer_execute,
        pg_catalog.has_function_privilege('catalog_publication_coordinator_role', procedure.oid, 'execute') as coordinator_execute,
        pg_catalog.has_function_privilege('catalog_baseline_reader_role', procedure.oid, 'execute') as reader_execute,
        pg_catalog.has_function_privilege('catalog_verification_writer_role', procedure.oid, 'execute') as verification_writer_execute,
        pg_catalog.has_function_privilege('catalog_verifier_role', procedure.oid, 'execute') as verifier_execute
      from pg_catalog.pg_proc procedure
      join pg_catalog.pg_namespace namespace on namespace.oid = procedure.pronamespace
      where namespace.nspname = 'parameter_catalog'
        and format(
          '%I.%I(%s)',
          namespace.nspname,
          procedure.proname,
          pg_catalog.pg_get_function_identity_arguments(procedure.oid)
        ) = any($3::text[])
      order by 1
    `, [
      CATALOG_SYNCHRONIZER_ROLE,
      PARAMETER_GOVERNANCE_WRITER_ROLE,
      [...TRIGGER_SECURITY_DEFINER_FUNCTION_IDENTITIES],
    ]);
    expect(rows.rows).toEqual(
      [...TRIGGER_SECURITY_DEFINER_FUNCTION_IDENTITIES].sort().map((identity) => ({
        identity,
        owner: CATALOG_MIGRATION_OWNER,
        security_definer: true,
        settings: ["search_path=pg_catalog, parameter_catalog"],
        public_execute: false,
        synchronizer_execute: false,
        writer_execute: false,
        coordinator_execute: false,
        reader_execute: false,
        verification_writer_execute: false,
        verifier_execute: false,
      })),
    );
  });

  it("synchronizer INSERT catalog_subjects succeeds through CHECK function execute", async () => {
    await withLocalRole(client, CATALOG_SYNCHRONIZER_ROLE, async () => {
      const inserted = await client.query(`
        insert into parameter_catalog.catalog_subjects (
          id, introduced_release_id, kind, canonical_key
        ) values (
          'csub-sync-check', 'crel-sync-check', 'driver', 'vendor,driver'
        )
      `);
      expect(inserted.rowCount).toBe(1);
    });
  });

  it("synchronizer SELECT acquire_current_pointer_lock_exclusive succeeds", async () => {
    await withLocalRole(client, CATALOG_SYNCHRONIZER_ROLE, async () => {
      await client.query(`select ${EXCLUSIVE_LOCK_FUNCTION_IDENTITY}`);
    });
  });

  it("writer EXECUTE exclusive lock fails 42501 P01", async () => {
    const error = await captureRoleStatementError(
      client,
      PARAMETER_GOVERNANCE_WRITER_ROLE,
      `select ${EXCLUSIVE_LOCK_FUNCTION_IDENTITY}`,
    );
    assertSqlstate42501(error, p01Gate());
  });

  it("writer INSERT subject_placements then SET CONSTRAINTS ALL IMMEDIATE succeeds without Catalog grants", async () => {
    const fixture = canonicalDriverFixture("place", 88910);
    await commitCanonicalDriverCatalog(client, fixture, {
      includePlacement: false,
      includeBinding: false,
    });

    await withLocalRole(client, PARAMETER_GOVERNANCE_WRITER_ROLE, async () => {
      const registration = await client.query(
        `
        insert into parameter_catalog.organization_subject_registrations (
          id, organization_id, subject_id, status, registration_method, proof, current_placement_id
        ) values ($1, $2, $3, 'active', 'explicit', '{}', $4)
        `,
        [fixture.registrationId, fixture.orgId, fixture.subjectId, fixture.placementId],
      );
      expect(registration.rowCount).toBe(1);

      const placement = await client.query(
        `
        insert into parameter_catalog.subject_placements (
          id, registration_id, organization_id, module_id, origin
        ) values ($1, $2, $3, $4, 'curated')
        `,
        [fixture.placementId, fixture.registrationId, fixture.orgId, fixture.moduleId],
      );
      expect(placement.rowCount).toBe(1);

      await client.query("set constraints all immediate");

      const stored = await client.query<{ id: string }>(
        "select id from parameter_catalog.subject_placements where id = $1",
        [fixture.placementId],
      );
      expect(stored.rows).toEqual([{ id: fixture.placementId }]);
    });

    const catalogSelect = await captureRoleStatementError(
      client,
      PARAMETER_GOVERNANCE_WRITER_ROLE,
      "select * from parameter_catalog.catalog_subjects",
    );
    assertSqlstate42501(catalogSelect, p01Gate());

    const privileges = await client.query<{ catalog_select: boolean; binding_select: boolean }>(`
      select
        pg_catalog.has_table_privilege($1, 'parameter_catalog.catalog_subjects', 'select') as catalog_select,
        pg_catalog.has_table_privilege($1, 'parameter_catalog.project_parameter_bindings', 'select') as binding_select
    `, [PARAMETER_GOVERNANCE_WRITER_ROLE]);
    expect(privileges.rows).toEqual([{ catalog_select: false, binding_select: false }]);
  });

  it("writer INSERT observation-match then SET CONSTRAINTS ALL IMMEDIATE succeeds without Binding grants", async () => {
    const fixture = canonicalDriverFixture("match", 88920);
    await commitCanonicalDriverCatalog(client, fixture, {
      includePlacement: true,
      includeBinding: true,
    });

    await withLocalRole(client, PARAMETER_GOVERNANCE_WRITER_ROLE, async () => {
      const sourceLocator = JSON.stringify({
        kind: "dts-property",
        propertyOccurrenceId: fixture.propertyOccurrenceId,
        nodeOccurrenceId: fixture.nodeOccurrenceId,
        fileVersionId: fixture.fileVersionId,
        propertyName: "iin_max",
      });
      const locatorDigest = `sha256:${createHash("sha256").update(serializeContract(JSON.parse(sourceLocator))).digest("hex")}`;
      const observation = await client.query(
        `
        insert into parameter_catalog.parameter_observations (
          id, organization_id, project_id, logical_node_id, config_revision_id,
          source_identity, source_locator, catalog_release_id, matcher_revision, evidence_fingerprint,
          source_occurrence_id, parameter_locator_digest
        ) values (
          $1, $2, $3, $4, $5,
          'source-s2r-match', $6::jsonb, $7, 'matcher-s2r', 'sha256:s2r-match-obs',
          $8, $9
        )
        `,
        [
          "pobs-s2r-match",
          fixture.orgId,
          fixture.projectId,
          fixture.logicalNodeId,
          fixture.configRevisionId,
          sourceLocator,
          fixture.releaseId,
          fixture.sourceOccurrenceId,
          locatorDigest,
        ],
      );
      expect(observation.rowCount).toBe(1);

      const match = await client.query(
        `
        insert into parameter_catalog.parameter_observation_matches (
          id, observation_id, organization_id, project_id, logical_node_id,
          registration_id, subject_id, definition_id, definition_revision_id, binding_id,
          catalog_release_id, matcher_revision, source_occurrence_id, parameter_locator_digest
        ) values (
          'pmatch-s2r-match', 'pobs-s2r-match', $1, $2, $3,
          $4, $5, $6, $7, $8,
          $9, 'matcher-s2r', $10, $11
        )
        `,
        [
          fixture.orgId,
          fixture.projectId,
          fixture.logicalNodeId,
          fixture.registrationId,
          fixture.subjectId,
          fixture.definitionId,
          fixture.revisionId,
          fixture.bindingId,
          fixture.releaseId,
          fixture.sourceOccurrenceId,
          locatorDigest,
        ],
      );
      expect(match.rowCount).toBe(1);

      await client.query("set constraints all immediate");

      const stored = await client.query<{ id: string }>(
        "select id from parameter_catalog.parameter_observation_matches where id = 'pmatch-s2r-match'",
      );
      expect(stored.rows).toEqual([{ id: "pmatch-s2r-match" }]);
    });

    const bindingSelect = await captureRoleStatementError(
      client,
      PARAMETER_GOVERNANCE_WRITER_ROLE,
      "select * from parameter_catalog.project_parameter_bindings",
    );
    assertSqlstate42501(bindingSelect, p01Gate());
  });

  it("T10: production roles fail legacy structural writes with 42501 P02", async () => {
    const productionRoles = [
      PARAMETER_GOVERNANCE_WRITER_ROLE,
      CATALOG_SYNCHRONIZER_ROLE,
    ];
    for (const role of productionRoles) {
      for (const table of LEGACY_STRUCTURAL_TABLES) {
        const error = await captureRoleStatementError(
          client,
          role,
          `insert into public.${quoteIdent(table)} default values`,
        );
        assertSqlstate42501(error, p02Gate());
      }
    }

    const writerDefiners = await client.query<{ proname: string }>(`
      select procedure.proname
      from pg_catalog.pg_proc procedure
      join pg_catalog.pg_namespace namespace on namespace.oid = procedure.pronamespace
      where procedure.prosecdef
        and pg_catalog.has_function_privilege(
          $1,
          procedure.oid,
          'execute'
        )
        and (
          namespace.nspname = 'parameter_catalog'
          or pg_catalog.pg_get_functiondef(procedure.oid) ilike '%parameter_catalog%'
        )
      order by procedure.proname
    `, [PARAMETER_GOVERNANCE_WRITER_ROLE]);
    // These exact maintenance RPCs and read-only source proof predicates are
    // deliberate; none grants a legacy structural INSERT or the private row marker.
    expect(writerDefiners.rows).toEqual([
      { proname: "adopt_reviewed_project_definition_revisions" },
      { proname: "assert_catalog_subject_active" },
      { proname: "definition_erasure_object_is_referenced" },
      { proname: "ensure_dts_observation_source_occurrence" },
      { proname: "finish_log_erasure_object" },
      { proname: "finish_organization_parameter_object" },
      { proname: "finish_parameter_definition_erasure_object" },
      { proname: "finish_project_erasure_object" },
      { proname: "insert_reviewed_member_tombstone" },
      { proname: "list_definition_erasures" },
      { proname: "list_log_erasures" },
      { proname: "list_platform_definition_erasures" },
      { proname: "list_project_erasures" },
      { proname: "lock_definition_erasure_object" },
      { proname: "lock_log_erasure" },
      { proname: "lock_parameter_definition_purge" },
      { proname: "lock_parameter_object_write" },
      { proname: "lock_parameter_plane_archive" },
      { proname: "lock_project_erasure" },
      { proname: "organization_parameter_archives" },
      { proname: "organization_parameter_pending_objects" },
      { proname: "preview_parameter_definition_purge" },
      { proname: "preview_reviewed_project_definition_revisions" },
      { proname: "purge_log" },
      { proname: "purge_organization_parameter_assets" },
      { proname: "purge_parameter_definition" },
      { proname: "purge_project" },
      { proname: "read_log_erasure" },
      { proname: "read_parameter_definition_erasure" },
      { proname: "read_project_erasure" },
      { proname: "reserve_parameter_object_write" },
      { proname: "reviewed_definition_adoption_receipt" },
      { proname: "source_anchor_restoration_matches" },
    ]);

    const sourceOwnerGrants = await client.query<{
      proname: string;
      public_execute: boolean;
      synchronizer_execute: boolean;
      coordinator_execute: boolean;
      reader_execute: boolean;
      writer_execute: boolean;
    }>(`
      select
        procedure.proname,
        pg_catalog.has_function_privilege('public', procedure.oid, 'execute') as public_execute,
        pg_catalog.has_function_privilege($1, procedure.oid, 'execute') as synchronizer_execute,
        pg_catalog.has_function_privilege('catalog_publication_coordinator_role', procedure.oid, 'execute') as coordinator_execute,
        pg_catalog.has_function_privilege('catalog_baseline_reader_role', procedure.oid, 'execute') as reader_execute,
        pg_catalog.has_function_privilege($2, procedure.oid, 'execute') as writer_execute
      from pg_catalog.pg_proc procedure
      join pg_catalog.pg_namespace namespace on namespace.oid = procedure.pronamespace
      where namespace.nspname = 'parameter_catalog'
        and procedure.proname in ('insert_reviewed_member_tombstone','source_anchor_restoration_matches')
      order by procedure.proname
    `, [CATALOG_SYNCHRONIZER_ROLE, PARAMETER_GOVERNANCE_WRITER_ROLE]);
    expect(sourceOwnerGrants.rows).toEqual([{
      proname: "insert_reviewed_member_tombstone",
      public_execute: false,
      synchronizer_execute: false,
      coordinator_execute: false,
      reader_execute: false,
      writer_execute: true,
    }, {
      proname: "source_anchor_restoration_matches",
      public_execute: false,
      synchronizer_execute: false,
      coordinator_execute: false,
      reader_execute: false,
      writer_execute: true,
    }]);

    const restorationPredicate = await client.query<{ owner: string; volatility: string; definition: string }>(`
      select pg_catalog.pg_get_userbyid(procedure.proowner) as owner,
        procedure.provolatile::text as volatility, pg_catalog.pg_get_functiondef(procedure.oid) as definition
      from pg_catalog.pg_proc procedure
      join pg_catalog.pg_namespace namespace on namespace.oid = procedure.pronamespace
      where namespace.nspname = 'parameter_catalog' and procedure.proname = 'source_anchor_restoration_matches'
    `);
    expect(restorationPredicate.rows).toEqual([expect.objectContaining({ owner: "catalog_migration_owner", volatility: "s" })]);
    expect(restorationPredicate.rows[0]?.definition).not.toMatch(/\b(insert|update|delete)\b/i);

    const guardBody = await client.query<{ definition: string }>(`
      select pg_catalog.pg_get_functiondef(procedure.oid) as definition
      from pg_catalog.pg_proc procedure
      join pg_catalog.pg_namespace namespace on namespace.oid = procedure.pronamespace
      where namespace.nspname = 'parameter_catalog'
        and procedure.proname = 'assert_catalog_subject_active'
    `);
    expect(guardBody.rows[0]?.definition).not.toMatch(/\b(insert|update|delete)\b/i);
  });

  it("keeps erasure row capabilities private and grants only the eight exact maintenance RPCs", async () => {
    const rpc = [
      ["definition_erasure_object_is_referenced(p_store text, p_ref text)", "search_path=pg_catalog, parameter_catalog, public"],
      ["finish_parameter_definition_erasure_object(p_id text, p_ref text)", "search_path=pg_catalog, parameter_catalog"],
      ["list_definition_erasures(p_organization text)", "search_path=pg_catalog, parameter_catalog"],
      ["lock_parameter_definition_purge(p_id text)", "search_path=pg_catalog, parameter_catalog, catalog_publication, public"],
      ["lock_parameter_plane_archive()", "search_path=pg_catalog, parameter_catalog, public"],
      ["preview_parameter_definition_purge(p_id text)", "search_path=pg_catalog, parameter_catalog, public"],
      ["purge_parameter_definition(p_id text, p_plan jsonb, p_actor text, p_audit_id text)", "search_path=pg_catalog, parameter_catalog, public, catalog_publication"],
      ["read_parameter_definition_erasure(p_id text)", "search_path=pg_catalog, parameter_catalog"],
    ];
    const routines = await client.query(`select p.proname||'('||pg_get_function_identity_arguments(p.oid)||')' as identity,
      pg_get_userbyid(p.proowner) as owner,p.prosecdef as security_definer,p.proconfig as settings,
      has_function_privilege('public',p.oid,'execute') as public_execute,
      has_function_privilege('parameter_governance_writer_role',p.oid,'execute') as writer_execute,
      has_function_privilege('catalog_synchronizer_role',p.oid,'execute') as synchronizer_execute,
      has_function_privilege('catalog_publication_coordinator_role',p.oid,'execute') as coordinator_execute,
      has_function_privilege('catalog_baseline_reader_role',p.oid,'execute') as reader_execute
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='parameter_catalog'
      and p.proname=any($1::text[]) order by p.proname`, [rpc.map(([identity]) => identity!.split("(")[0])]);
    expect(routines.rows).toEqual(rpc.map(([identity, settings]) => ({ identity, owner: CATALOG_MIGRATION_OWNER,
      security_definer: true, settings: [settings], public_execute: false, writer_execute: true,
      synchronizer_execute: false, coordinator_execute: false, reader_execute: false })));
    const roles = ["public", CATALOG_SYNCHRONIZER_ROLE, PARAMETER_GOVERNANCE_WRITER_ROLE,
      "catalog_publication_coordinator_role", "catalog_baseline_reader_role", "catalog_verifier_role",
      "catalog_verification_writer_role", "catalog_mod_d02_capture_owner", "wiseeff_mod_d02_capture", "wiseeff_mod_d02_source_reader"];
    for (const role of roles) {
      const capability = await client.query(`select
        has_function_privilege($1,'parameter_catalog.definition_purge_allows_change(text,text,jsonb,text)','execute') as can_probe,
        has_function_privilege($1,'parameter_catalog.definition_purge_mark(regclass,jsonb,text)','execute') as can_mark,
        has_table_privilege($1,'parameter_catalog.definition_purge_rows','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') as can_access`, [role]);
      expect(capability.rows).toEqual([{ can_probe: false, can_mark: false, can_access: false }]);
    }
    for (const role of [CATALOG_SYNCHRONIZER_ROLE, PARAMETER_GOVERNANCE_WRITER_ROLE]) {
      assertSqlstate42501(await captureRoleStatementError(client, role,
        "select parameter_catalog.definition_purge_allows_change('parameter_catalog','parameter_definitions','{}'::jsonb,'DELETE')"), p01Gate());
      assertSqlstate42501(await captureRoleStatementError(client, role,
        "select * from parameter_catalog.definition_purge_rows"), p01Gate());
      assertSqlstate42501(await captureRoleStatementError(client, role,
        "select parameter_catalog.definition_purge_mark('public.shared_dtsi_revisions','[]'::jsonb,'DELETE')"), p01Gate());
    }
    const branches = await client.query<{ identity: string; owner: string; security_definer: boolean;
      source: string; runtime_execute: boolean; migration_executor_owner: boolean; settings: string[] }>(`select p.oid::regprocedure::text as identity,
      pg_get_userbyid(p.proowner) as owner,p.prosecdef as security_definer,p.prosrc as source,p.proconfig as settings,
      pg_get_userbyid(p.proowner)=session_user as migration_executor_owner,
      exists(select 1 from unnest($1::text[]) role where has_function_privilege(role,p.oid,'execute')) as runtime_execute
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname in ('public','parameter_catalog','catalog_publication') and p.prorettype='trigger'::regtype
      and pg_get_functiondef(p.oid) like '%definition_purge_allows_change%'`, [roles]);
    expect(branches.rows.length).toBeGreaterThan(0);
    for (const branch of branches.rows) {
      const explicitOwner = branch.source.includes("if TG_OP in ('UPDATE','DELETE') and current_user='catalog_migration_owner' then")
        || branch.source.includes("if current_user='catalog_migration_owner' and parameter_catalog.definition_purge_allows_change(TG_TABLE_SCHEMA,TG_TABLE_NAME,to_jsonb(OLD),TG_OP) then");
      // An invoker cannot enter the private probe without its EXECUTE grant. This
      // exact single DELETE branch admits only that row's transaction capability.
      const privateInvoker = !branch.security_definer && branch.migration_executor_owner && /^\s*begin\s+if TG_OP='DELETE' and parameter_catalog\.definition_purge_allows_change\(TG_TABLE_SCHEMA,TG_TABLE_NAME,to_jsonb\(OLD\),'DELETE'\) then return OLD; end if;\s+raise exception using errcode='55000',message='Published shared DTSI source is immutable';\s*end\s*$/u.test(branch.source);
      // The lifecycle guard runs as the migration executor. Its private probe is
      // nested inside this exact deleting-owner/live-domain-lease block.
      const leasedPrivateProbe = branch.security_definer && branch.migration_executor_owner && !branch.runtime_execute
        && branch.source.includes(`if state='deleting' or (state is null and tg_table_schema='public' and tg_table_name='knowledge_attachment_writes') then`)
        && branch.source.includes(`if exists(select 1 from public.organization_erasures e where e.target_organization_id=org and e.status='running'
        and e.stage='domains' and e.id=current_setting('wiseeff.organization_erasure_id',true)
        and e.lease_owner=current_setting('wiseeff.organization_erasure_lease',true) and e.lease_expires_at>clock_timestamp()) then
        if tg_op='DELETE' and tg_table_schema='public'
          and tg_table_name=any(array['dts_platform_drafts','dts_platform_versions','shared_dtsi_resources','shared_dtsi_members','shared_dtsi_drafts','shared_dtsi_draft_members',
            'shared_dtsi_revisions','shared_dtsi_revision_members','shared_dtsi_publication_previews','project_shared_dtsi_references'])
          and parameter_catalog.definition_purge_allows_change(TG_TABLE_SCHEMA,TG_TABLE_NAME,old_value,'DELETE') then return old; end if;`);
      const privatePinOwner = branch.security_definer && branch.owner === CATALOG_MIGRATION_OWNER && !branch.runtime_execute
        && branch.source.includes("if new.erased_request_audit_id is not null and (TG_OP='INSERT' or new.erased_request_audit_id is distinct from old.erased_request_audit_id)\n    and not (TG_OP='UPDATE' and parameter_catalog.definition_purge_allows_change(TG_TABLE_SCHEMA,TG_TABLE_NAME,to_jsonb(old),'UPDATE')) then");
      const intentInvoker = branch.identity === "guard_member_addition_intent()" && !branch.security_definer && branch.migration_executor_owner
        && /^\s*declare event_id text; event_action text;\s*begin\s*if tg_op='DELETE' then\s*if parameter_catalog\.definition_purge_allows_change\(tg_table_schema,tg_table_name,to_jsonb\(old\),'DELETE'\) then return old; end if;\s*raise exception using errcode='55000',message='Member operation identity is immutable';\s*end if;/i.test(branch.source)
        && branch.source.match(/definition_purge_allows_change/gi)?.length === 1;
      const privateSuspensionOwner = branch.identity === "parameter_catalog.protect_source_binding_suspension_receipt()"
        && branch.security_definer && branch.owner === CATALOG_MIGRATION_OWNER && !branch.runtime_execute
        && /^\s*begin\s+if tg_op='DELETE' and parameter_catalog\.definition_purge_allows_change\(TG_TABLE_SCHEMA,TG_TABLE_NAME,to_jsonb\(old\),'DELETE'\) then return old; end if;\s+if tg_op<>'INSERT' then raise exception using errcode='55000',message='Source suspension receipts are immutable'; end if;/i.test(branch.source)
        && branch.source.match(/definition_purge_allows_change/gi)?.length === 1;
      const platformSourceOwner = branch.identity === "guard_materialized_platform_source()"
        && !branch.security_definer && branch.migration_executor_owner
        && branch.source.includes("old_row:=to_jsonb(old);")
        && branch.source.includes(`if tg_op in ('DELETE','UPDATE') and current_user='catalog_migration_owner'
    and parameter_catalog.definition_purge_allows_change(tg_table_schema,tg_table_name,old_row,tg_op) then
    if tg_op='DELETE' then return old; end if; return new;
  end if;`)
        && branch.source.match(/definition_purge_allows_change/gi)?.length === 1;
      const platformDeleteOwner = branch.identity === "parameter_catalog.guard_platform_config_delete()"
        && branch.security_definer && branch.owner === CATALOG_MIGRATION_OWNER && !branch.runtime_execute
        && branch.source.includes("if tg_op = 'DELETE' and tg_relid in (")
        && branch.source.includes("if parameter_catalog.definition_purge_allows_change(tg_table_schema,tg_table_name,to_jsonb(old),'DELETE')")
        && branch.source.includes("or parameter_catalog.plane_disposal_allows_delete(tg_table_schema,tg_table_name,old.id) then")
        && branch.source.match(/definition_purge_allows_change/gi)?.length === 1;
      expect(explicitOwner || privateInvoker || leasedPrivateProbe || privatePinOwner || intentInvoker || privateSuspensionOwner || platformSourceOwner || platformDeleteOwner, branch.identity).toBe(true);
      if (platformDeleteOwner) {
        expect(branch.settings).toEqual(["search_path=pg_catalog, parameter_catalog"]);
        const attached = await client.query(`select tgrelid::regclass::text collate "C" as target, tgtype, tgenabled
          from pg_trigger where tgfoid='parameter_catalog.guard_platform_config_delete()'::regprocedure
          and not tgisinternal order by target`);
        // ROW | BEFORE | DELETE only. INSERT/UPDATE must retain the invoker's identity.
        expect(attached.rows).toEqual([
          { target: "project_parameter_file_versions", tgtype: 11, tgenabled: "O" },
          { target: "project_parameter_files", tgtype: 11, tgenabled: "O" },
        ]);
      }
      if (platformSourceOwner) {
        expect(branch.settings).toEqual(["search_path=pg_catalog, public, parameter_catalog"]);
        const attached = await client.query<{ target: string }>(`select t.tgrelid::regclass::text as target from pg_trigger t
          where t.tgfoid='public.guard_materialized_platform_source()'::regprocedure and not t.tgisinternal`);
        expect(attached.rows.map(row => row.target).sort()).toEqual(["project_parameter_file_versions", "project_parameter_files"]);
      }
      if (privateSuspensionOwner) {
        expect(branch.settings).toEqual(["search_path=pg_catalog, parameter_catalog, public"]);
        const attached = await client.query(`select c.oid::regclass::text as target from pg_trigger t join pg_class c on c.oid=t.tgrelid
          where t.tgfoid='parameter_catalog.protect_source_binding_suspension_receipt()'::regprocedure and not t.tgisinternal`);
        expect(attached.rows).toEqual([{ target: "parameter_catalog.source_binding_suspension_receipts" }]);
        for (const role of roles) {
          const permission = await client.query(`select
            has_table_privilege($1,'parameter_catalog.source_binding_suspension_receipts','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') as receipt_access,
            has_function_privilege($1,'parameter_catalog.mint_source_binding_suspensions()','EXECUTE') as can_mint`, [role]);
          expect(permission.rows, role).toEqual([{ receipt_access: false, can_mint: false }]);
        }
      }
      if (intentInvoker) {
        expect(branch.settings).toEqual(["search_path=pg_catalog, public, parameter_catalog"]);
        const attached = await client.query(`select c.oid::regclass::text as target from pg_trigger t join pg_class c on c.oid=t.tgrelid
          where t.tgfoid='public.guard_member_addition_intent()'::regprocedure and not t.tgisinternal`);
        expect(attached.rows).toEqual([{target:"member_addition_intents"}]);
        for (const role of roles) {
          const permission = await client.query<{can_delete:boolean}>("select has_table_privilege($1,'public.member_addition_intents','DELETE') as can_delete", [role]);
          expect(permission.rows[0]?.can_delete, role).toBe(false);
        }
      }
      if (privateInvoker || leasedPrivateProbe) expect(branch.settings, branch.identity).toEqual(["search_path=pg_catalog, public"]);
      if (branch.security_definer && explicitOwner) {
        expect(branch.owner, branch.identity).toBe(CATALOG_MIGRATION_OWNER);
        expect(branch.runtime_execute, branch.identity).toBe(false);
      }
    }
  });

  it("requires exact private row capabilities and a live organization lease for shared erasure", async () => {
    await client.query("begin");
    try {
      await client.query("insert into public.organizations(id,name) values ('private-shared-org','Private shared guard')");
      await client.query("insert into public.shared_dtsi_resources(id,organization_id,name) values ('private-shared-resource','private-shared-org','Published'),('private-lease-resource','private-shared-org','Lease'),('private-unmarked-resource','private-shared-org','Unmarked')");
      await client.query(`insert into public.shared_dtsi_revisions(id,resource_id,organization_id,version,name,draft_revision,change_description,manifest,digest,created_by_user_id)
        values ('private-shared-version','private-shared-resource','private-shared-org',1,'Published',1,'Guard proof','{}','sha256:private','private-actor')`);
      await client.query("insert into public.projects(id,organization_id,name,code) values ('private-shared-project','private-shared-org','Project','PRIVATE')");
      await client.query("insert into public.dts_config_set(id,organization_id,project_id,name) values ('private-shared-set','private-shared-org','private-shared-project','Set')");
      await client.query(`insert into public.project_shared_dtsi_references(id,organization_id,project_id,config_set_id,resource_id,revision_id,created_by_user_id)
        values ('private-shared-ref','private-shared-org','private-shared-project','private-shared-set','private-shared-resource','private-shared-version','private-actor')`);
      await client.query("grant select,delete on public.shared_dtsi_revisions,public.project_shared_dtsi_references to parameter_governance_writer_role");
      const refuses = async (sql: string, code: string) => {
        await client.query("savepoint private_shared_guard");
        try { expect(await captureDatabaseError(client.query(sql))).toMatchObject({ code }); }
        finally { await client.query("rollback to savepoint private_shared_guard"); }
      };
      await client.query("set local role parameter_governance_writer_role");
      await refuses("delete from public.shared_dtsi_revisions where id='private-shared-version'", "42501");
      await refuses("delete from public.project_shared_dtsi_references where id='private-shared-ref'", "55000");
      await client.query("reset role");
      await client.query("set local role catalog_migration_owner");
      await refuses("delete from public.shared_dtsi_revisions where id='private-shared-version'", "55000");
      await client.query("select parameter_catalog.definition_purge_mark('public.shared_dtsi_resources','[{\"id\":\"private-lease-resource\"}]'::jsonb,'DELETE')");
      await client.query("reset role");
      await client.query("update public.organizations set status='deleting' where id='private-shared-org'");
      await client.query(`insert into public.organization_erasures(id,target_organization_id,actor_user_id,status,stage,counts,lease_owner,lease_expires_at)
        values ('private-shared-erasure','private-shared-org','private-actor','running','domains','{}','private-lease',clock_timestamp()-interval '1 hour')`);
      await refuses("delete from public.shared_dtsi_resources where id='private-lease-resource'", "55000");
      await client.query("select set_config('wiseeff.organization_erasure_id','private-shared-erasure',true),set_config('wiseeff.organization_erasure_lease','private-lease',true)");
      await refuses("delete from public.shared_dtsi_resources where id='private-lease-resource'", "55000");
      await client.query("update public.organization_erasures set lease_expires_at=clock_timestamp()+interval '1 hour' where id='private-shared-erasure'");
      await client.query("select set_config('wiseeff.organization_erasure_lease','wrong-lease',true)");
      await refuses("delete from public.shared_dtsi_resources where id='private-lease-resource'", "55000");
      await client.query("select set_config('wiseeff.organization_erasure_lease','private-lease',true)");
      await refuses("delete from public.shared_dtsi_resources where id='private-unmarked-resource'", "55000");
      expect((await client.query("delete from public.shared_dtsi_resources where id='private-lease-resource' returning id")).rows)
        .toEqual([{ id: "private-lease-resource" }]);
      expect((await client.query("select id from public.shared_dtsi_revisions where id='private-shared-version'")).rows)
        .toEqual([{ id: "private-shared-version" }]);
    } finally { await client.query("rollback"); }
  });

  it("T12: governance writer cannot create a SECURITY DEFINER writer function", async () => {
    const catalogForged = await captureRoleStatementError(
      client,
      PARAMETER_GOVERNANCE_WRITER_ROLE,
      `create function parameter_catalog.forged_catalog_writer()
       returns void
       language sql
       security definer
       as $$ insert into parameter_catalog.catalog_releases (
         id, release_sequence, release_version, release_digest,
         compiled_model_digest, toolchain_digest, published_at
       ) values (
         'forged', 1, 'forged', 'sha256:forged',
         'sha256:forged-model', 'sha256:forged-toolchain', now()
       ) $$`,
    );
    assertSqlstate42501(catalogForged, p02Gate());

    const publicForged = await captureRoleStatementError(
      client,
      PARAMETER_GOVERNANCE_WRITER_ROLE,
      `create function public.forged_legacy_writer()
       returns void
       language sql
       security definer
       as $$ insert into public.parameter_definitions default values $$`,
    );
    assertSqlstate42501(publicForged, p02Gate());
  });

  it("governance writer has governance DML and success-audit append, not Binding/Cutover", async () => {
    await withLocalRole(client, PARAMETER_GOVERNANCE_WRITER_ROLE, async () => {
      const idempotency = await client.query(`
        insert into parameter_catalog.governance_command_idempotency (
          organization_id, command_family, idempotency_key, request_fingerprint, state
        ) values (
          'org-hardware-department', 'register-subject', 's2-rbac-t2', 'fp-s2-rbac-t2', 'pending'
        )
      `);
      expect(idempotency.rowCount).toBe(1);

      const audit = await client.query(`
        insert into public.audit_events (
          id, organization_id, actor_type, app, kind, action, severity, metadata, trace_id
        ) values (
          'aud-s2-rbac-append', 'org-hardware-department', 'user', 'wiseeff',
          'parameter-governance', 'append', 'Low', '{}'::jsonb, 'trace-s2-rbac'
        )
      `);
      expect(audit.rowCount).toBe(1);
    });

    const binding = await captureRoleStatementError(
      client,
      PARAMETER_GOVERNANCE_WRITER_ROLE,
      "select * from parameter_catalog.project_parameter_bindings",
    );
    assertSqlstate42501(binding, p01Gate());

    const cutover = await captureRoleStatementError(
      client,
      PARAMETER_GOVERNANCE_WRITER_ROLE,
      "select * from parameter_catalog.parameter_catalog_cutover_runs",
    );
    assertSqlstate42501(cutover, p01Gate());

    const auditMutate = await captureRoleStatementError(
      client,
      PARAMETER_GOVERNANCE_WRITER_ROLE,
      "update public.audit_events set action = action where false",
    );
    expect(auditMutate.code).toBe("42501");
  });

  it("captures history through private triggers without granting identity reads or a definer lookup oracle", async () => {
    const routines = await client.query<{ name: string; owner: string; definer: boolean; settings: string[]; writer_execute: boolean }>(`
      select p.proname as name, pg_get_userbyid(p.proowner) as owner, p.prosecdef as definer, p.proconfig as settings,
        has_function_privilege($1,p.oid,'EXECUTE') as writer_execute
      from pg_proc p where p.oid = any(array[
        'public.capture_parameter_history_attribution()'::regprocedure,
        'public.capture_knowledge_log_agent_attribution()'::regprocedure]) order by p.proname`, [PARAMETER_GOVERNANCE_WRITER_ROLE]);
    expect(routines.rows).toEqual([
      { name: "capture_knowledge_log_agent_attribution", owner: CATALOG_MIGRATION_OWNER, definer: true,
        settings: ["search_path=pg_catalog, public, pg_temp"], writer_execute: false },
      { name: "capture_parameter_history_attribution", owner: CATALOG_MIGRATION_OWNER, definer: true,
        settings: ["search_path=pg_catalog, public, pg_temp"], writer_execute: false }
    ]);
    expect((await client.query("select prosecdef from pg_proc where oid='public.knowledge_log_agent_identity_snapshot(text,text,text,text)'::regprocedure")).rows)
      .toEqual([{ prosecdef: false }]);

    await client.query("insert into public.organizations(id,name) values('org-history-privileges','History role organization')");
    await client.query("insert into public.users(id,organization_id,name,title,is_active) values('user-history-privileges','org-history-privileges','Recorded role actor','Engineer',true)");
    try {
      await withLocalRole(client, PARAMETER_GOVERNANCE_WRITER_ROLE, async () => {
        await client.query("create temporary table organizations(id text,name text) on commit drop");
        await client.query("insert into pg_temp.organizations values('org-history-privileges','Forged temporary organization')");
        await client.query("create temporary table users(id text,organization_id text,name text) on commit drop");
        await client.query("insert into pg_temp.users values('user-history-privileges','org-history-privileges','Forged temporary actor')");
        expect((await client.query(`insert into public.audit_events(id,organization_id,actor_user_id,actor_type,app,kind,action,severity,trace_id)
          values('aud-history-privileges','org-history-privileges','user-history-privileges','user','wiseeff','parameter-governance','append','Low','history-privileges')`)).rowCount).toBe(1);
        // Observe through the privileged fixture connection after the actual
        // insert ran as the append-only writer; the writer gains no SELECT.
        await client.query("reset role");
        expect((await client.query("select historical_attribution from public.audit_events where id='aud-history-privileges'")).rows)
          .toMatchObject([{ historical_attribution: { organization: { name: "History role organization" },
            actors: { actor_user_id: { name: "Recorded role actor", source: "recorded" } } } }]);
        expect((await client.query("select public.knowledge_log_agent_identity_snapshot('user-history-privileges','user','recorded','org-history-privileges')->>'name' as name")).rows)
          .toEqual([{ name: "Recorded role actor" }]);
      });
      for (const sql of [
        "select name from public.organizations", "select name from public.users", "select role_id from public.user_role_bindings",
        "select name from public.log_integration_credentials", "select public.capture_parameter_history_attribution()",
        "select public.capture_knowledge_log_agent_attribution()",
        "select public.knowledge_log_agent_identity_snapshot('user-history-privileges','user','recorded','org-history-privileges')"
      ]) expect((await captureRoleStatementError(client, PARAMETER_GOVERNANCE_WRITER_ROLE, sql)).code).toBe("42501");
    } finally {
      await client.query("delete from public.users where id='user-history-privileges'");
      await client.query("delete from public.organizations where id='org-history-privileges'");
    }
  });

  it("Catalog writer login memberships follow the documented inheritance boundary", async () => {
    // Match runP01: documented NOINHERIT composition roots are valid; schema-owner
    // membership or inherited writer membership is the privilege bypass.
    const violations = await client.query<{ granted: string; member: string }>(`
      select granted.rolname as granted, member.rolname as member
      from pg_catalog.pg_auth_members membership
      join pg_catalog.pg_roles granted on granted.oid = membership.roleid
      join pg_catalog.pg_roles member on member.oid = membership.member
      where granted.rolname = any($1::text[])
        and member.rolcanlogin
        and (
          granted.rolname = $2
          or member.rolinherit
        )
    `, [[...CATALOG_ROLES], CATALOG_MIGRATION_OWNER]);
    expect(violations.rows).toEqual([]);
  });

  it("DEFINER owner extractor retains SELECT on public source tables after ownership transfer", async () => {
    const missingSourcePrivileges = () => client.query<{
      function_name: string;
      table_name: string;
    }>(`
      with limited_reads(function_identity, table_name, required_columns) as (
        -- 0222 reads only these actor columns; every required column must remain
        -- readable. Other DEFINER references still require table-wide SELECT.
        values
          ('parameter_catalog.preview_project_deletion_catalog(text,text,text)', 'users',
            array['id','organization_id','is_active']),
          ('parameter_catalog.preview_project_deletion_catalog(text,text,text)', 'user_role_bindings',
            array['user_id','organization_id','project_id','role_id']),
          ('parameter_catalog.require_project_erasure_admin(text,text)', 'user_role_bindings',
            array['user_id','organization_id','project_id','role_id']),
          -- 0256 checks the log erasure actor and lists pending cleanups with the same role columns.
          ('parameter_catalog.require_log_erasure_actor(text,text,text)', 'user_role_bindings',
            array['user_id','organization_id','project_id','role_id']),
          ('parameter_catalog.list_log_erasures(text,text)', 'user_role_bindings',
            array['user_id','organization_id','project_id','role_id']),
          ('parameter_catalog.protect_source_request_administration()', 'users',
            array['id','organization_id','is_active']),
          ('parameter_catalog.protect_source_request_administration()', 'user_role_bindings',
            array['user_id','organization_id','project_id','role_id']),
          ('parameter_catalog.assert_zero_project_replacement_activation()', 'users',
            array['id','organization_id','is_active']),
          ('parameter_catalog.assert_zero_project_replacement_activation()', 'user_role_bindings',
            array['user_id','organization_id','project_id','role_id'])
      ), refs as (
        select
          procedure.oid as function_oid,
          procedure.proname as function_name,
          pg_catalog.pg_get_userbyid(procedure.proowner) as function_owner,
          match[1] as relation_prefix,match[2] as table_name,match[3] as call_suffix
        from pg_catalog.pg_proc procedure
        join pg_catalog.pg_namespace namespace on namespace.oid = procedure.pronamespace
        cross join lateral pg_catalog.regexp_matches(
          pg_catalog.pg_get_functiondef(procedure.oid),
          '(insert[[:space:]]+into[[:space:]]+(?:only[[:space:]]+)?|update[[:space:]]+(?:only[[:space:]]+)?|delete[[:space:]]+from[[:space:]]+(?:only[[:space:]]+)?|table[[:space:]]+|references[[:space:]]+)?public\\.([a-z_][a-z0-9_]*)([[:space:]]*\\()?',
          'gi'
        ) as match
        where namespace.nspname = 'parameter_catalog'
          and procedure.prosecdef
      )
      select distinct function_name, table_name
      from refs
      -- Historical cutover archives are optional on a fresh installation.
      -- Existing archives and every other referenced relation still require SELECT.
      where case
        -- A registered function invocation needs EXECUTE, not table SELECT.
        -- Existing relations and DML target column lists remain table checks;
        -- unknown calls/relations still fail closed, including same-name objects.
        when relation_prefix is null and call_suffix is not null
          and pg_catalog.to_regclass(format('public.%I', table_name)) is null then not coalesce((
            select bool_and(pg_catalog.has_function_privilege(refs.function_owner,callee.oid,'execute'))
            from pg_catalog.pg_proc callee join pg_catalog.pg_namespace callee_namespace on callee_namespace.oid=callee.pronamespace
            where callee_namespace.nspname='public' and callee.proname=refs.table_name
          ),false)
        when table_name in ('legacy_parameter_definitions', 'legacy_project_parameter_values')
          and pg_catalog.to_regclass(format('public.%I', table_name)) is null then false
        else not coalesce(pg_catalog.has_table_privilege(
          function_owner,
          pg_catalog.to_regclass(format('public.%I', table_name)),
          'select'
        ), false)
      end
      and not exists (
        select 1 from limited_reads limited
        where refs.function_oid = pg_catalog.to_regprocedure(limited.function_identity)
          and refs.table_name = limited.table_name
          and not exists (
            select 1 from unnest(limited.required_columns) required(column_name)
            where not pg_catalog.has_column_privilege(
              refs.function_owner, format('public.%I', refs.table_name), required.column_name, 'select'
            )
          )
      )
      -- These two 0224 references lock/delete role rows; their actor reads
      -- remain checked separately on require_project_erasure_admin above.
      and not (
        refs.table_name = 'user_role_bindings'
        and refs.function_oid in (
          pg_catalog.to_regprocedure('parameter_catalog.lock_project_erasure(text,text,text)'),
          pg_catalog.to_regprocedure('parameter_catalog.purge_project(text,text,text,text)'),
          pg_catalog.to_regprocedure('parameter_catalog.lock_log_erasure(text,text,text)')
        )
        and pg_catalog.has_table_privilege(refs.function_owner, 'public.user_role_bindings', 'delete')
      )
      order by function_name, table_name
    `);
    expect((await missingSourcePrivileges()).rows).toEqual([]);
    await client.query("begin");
    try {
      await client.query("create function public.source_privilege_callable() returns integer language sql as $$ select 1 $$");
      await client.query("revoke all on function public.source_privilege_callable() from public");
      await client.query("grant execute on function public.source_privilege_callable() to catalog_migration_owner");
      await client.query(`create function parameter_catalog.source_privilege_probe() returns integer language plpgsql security definer
        set search_path=pg_catalog as $$ begin return public.source_privilege_callable(); end $$`);
      await client.query("alter function parameter_catalog.source_privilege_probe() owner to catalog_migration_owner");
      expect((await missingSourcePrivileges()).rows).toEqual([]);
      await client.query("revoke execute on function public.source_privilege_callable() from catalog_migration_owner");
      const denied = [{ function_name: "source_privilege_probe", table_name: "source_privilege_callable" }];
      expect((await missingSourcePrivileges()).rows).toEqual(denied);
      await client.query("grant execute on function public.source_privilege_callable() to catalog_migration_owner");
      await client.query("create table public.source_privilege_callable(id integer)");
      expect((await missingSourcePrivileges()).rows).toEqual(denied);
      await client.query("grant select on public.source_privilege_callable to catalog_migration_owner");
      expect((await missingSourcePrivileges()).rows).toEqual([]);
      await client.query("drop table public.source_privilege_callable");
      await client.query(`create or replace function parameter_catalog.source_privilege_probe() returns integer language plpgsql security definer
        set search_path=pg_catalog as $$ declare result integer; begin select count(*) into result from public.source_privilege_callable; return result; end $$`);
      expect((await missingSourcePrivileges()).rows).toEqual(denied);
      await client.query(`create or replace function parameter_catalog.source_privilege_probe() returns integer language plpgsql security definer
        set search_path=pg_catalog as $$ begin insert into public.source_privilege_callable(id) values(1); return 1; end $$`);
      expect((await missingSourcePrivileges()).rows).toEqual(denied);
    } finally { await client.query("rollback"); }

    await client.query(`
      insert into public.organizations (id, name)
      values ('org-s2r-legacy-owner', 'S2-RBAC legacy owner')
    `);
    await client.query(`
      insert into public.parameter_specs (
        id, organization_id, source_kind, specification_key, definition_lifecycle
      ) values (
        'source-s2r-legacy-owner', 'org-s2r-legacy-owner', 'manual',
        'source-s2r-legacy-owner', 'draft'
      )
    `);

    const inserted = await client.query(`
      insert into parameter_catalog.legacy_identities (
        id, source_system, source_kind, owner_scope_kind, owner_scope_id, source_id
      ) values (
        'lid-s2r-legacy-owner', 'legacy', 'parameter-spec', 'organization',
        'org-s2r-legacy-owner', 'source-s2r-legacy-owner'
      )
    `);
    expect(inserted.rowCount).toBe(1);

    const resolved = await client.query<{
      owner_scope_kind: string;
      owner_scope_id: string;
    }>(`
      select owner_scope_kind, owner_scope_id
      from parameter_catalog.resolve_legacy_identity_owner(
        'parameter-spec',
        'source-s2r-legacy-owner'
      )
    `);
    expect(resolved.rows).toEqual([
      { owner_scope_kind: "organization", owner_scope_id: "org-s2r-legacy-owner" },
    ]);
  });
});

describe("0138 Catalog role migration paths", () => {
  it("0172-0182 receipts, historical phase pins and writer ACL match the live schema", async () => withTestClusterRoleCatalogLock(async () => {
    await withTempDatabase({ prefix: "pcat_rbac_0179", migrate: false }, async ({ db, connectionString }) => {
      await applyMigrations(db, migrationsDir, {
        through: "0176_dts_observation_source_occurrence.sql",
      });
      const admin = new pg.Client({ connectionString });
      await admin.connect();
      try {
        const historicalReceipts = await admin.query<{ name: string; checksum: string }>(
          "select name, checksum from schema_migrations order by name",
        );
        expect(historicalReceipts.rows).toHaveLength(174);
        expect(historicalReceipts.rows.at(-1)?.name).toBe("0176_dts_observation_source_occurrence.sql");
        expect(await applyMigrations(db, migrationsDir, {
          through: "0178_log_related_parameter_snapshots.sql",
        })).toEqual([
          "0177_knowledge_definition_references.sql",
          "0178_log_related_parameter_snapshots.sql",
        ]);
        expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_0176_FINGERPRINT);
        expect(await applyMigrations(db, migrationsDir, {
          through: "0179_parameter_catalog_comparison_manifest_binding.sql",
        })).toEqual([
          "0179_parameter_catalog_comparison_manifest_binding.sql",
        ]);
        expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_0179_FINGERPRINT);
        const through0179 = (await admin.query("select name, checksum from schema_migrations order by name")).rows;
        expect(await applyMigrations(db, migrationsDir, {
          through: "0180_mod_d02_offline_capture.sql",
        })).toEqual(["0180_mod_d02_offline_capture.sql"]);
        expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_0180_FINGERPRINT);
        const through0180 = (await admin.query("select name, checksum from schema_migrations order by name")).rows;
        expect(through0180.slice(0, -1)).toEqual(through0179);
        expect(await applyMigrations(db, migrationsDir, {
          through: "0181_mod_d02_capture_revalidation.sql",
        })).toEqual(["0181_mod_d02_capture_revalidation.sql"]);
        expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_0181_FINGERPRINT);
        const through0181 = (await admin.query("select name, checksum from schema_migrations order by name")).rows;
        expect(through0181).toHaveLength(179);
        expect(through0181.slice(0, -1)).toEqual(through0180);
        expect(await applyMigrations(db, migrationsDir, {
          through: "0182_legacy_dismissed_identity_reader.sql",
        })).toEqual(["0182_legacy_dismissed_identity_reader.sql"]);
        expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_0182_FINGERPRINT);
        const expectedChecksums = {
          "0172_canonical_batch_draft_impact.sql": "6a40b58507c134884adff408c416bcae4249adcf008eb93bee8f901a7c649a53",
          "0173_canonical_batch_draft_impact_pair.sql": "26924e1a0ef7e4f94cc47bd6cce6a79f0727e400109bee5685e38b6e362fedfb",
          "0174_canonical_batch_composition_proof.sql": "505922550af2a450b44619ebe90c0f7caf0a7da8cd1d08b62217402fc97d2613",
          "0175_canonical_batch_frozen_draft_choice.sql": "4286bd3da43f9812ce1fca56fa142d55f9afd4ba71b6876e47f823157c9ff2c2",
          "0176_dts_observation_source_occurrence.sql": "b688d730d674e4e4a3dcb49ba7239cc9df8b9dfcce64a9db1a9a42ab35e829bd",
          "0177_knowledge_definition_references.sql": "08cc13e6b5488bc976bc14b84e0e28fa74dbaedcae29c61f9a878805d5d2d7b6",
          "0178_log_related_parameter_snapshots.sql": "9a3d80c997a4ea49a501fdb633f0bb0b1b87c2020d5451901a03abe254ae0203",
          "0179_parameter_catalog_comparison_manifest_binding.sql": "1ec7ffd3ce83aabccf964b1a544422cc60ce1a3ddb527a4cc70de4bdd1889e4d",
          "0180_mod_d02_offline_capture.sql": "3c7f39c3d5866b0a61be8ccd3b1a5f5c2d44514e9d77857634b303b7237caffb",
          "0181_mod_d02_capture_revalidation.sql": "2674cff84ec482f54b547339aca44699e94b7c0af8648a19aab7c383d847e9d5",
          "0182_legacy_dismissed_identity_reader.sql": "151bd22764a7d528c0e183a1bf0482412670ecff8f4c0d994e846f7326e8ffae",
        };
        const receipts = await admin.query<{ name: string; checksum: string }>(
          "select name, checksum from schema_migrations order by name",
        );
        const files = (await fs.readdir(migrationsDir)).filter((name) => name.endsWith(".sql")).sort();
        expect(receipts.rows.map(({ name }) => name)).toEqual(files.filter((name) => name <= "0182_legacy_dismissed_identity_reader.sql"));
        expect(receipts.rows.slice(0, -1)).toEqual(through0181);
        expect(receipts.rows.slice(0, 174)).toEqual(historicalReceipts.rows);
        const through0176 = files.filter((name) => name <= "0176_dts_observation_source_occurrence.sql");
        expect(through0176).toHaveLength(174);
        expect(receipts.rows.slice(0, 174).map(({ name }) => name)).toEqual(through0176);
        expect(receipts.rows.slice(174).map(({ name }) => name)).toEqual([
          "0177_knowledge_definition_references.sql",
          "0178_log_related_parameter_snapshots.sql",
          "0179_parameter_catalog_comparison_manifest_binding.sql",
          "0180_mod_d02_offline_capture.sql",
          "0181_mod_d02_capture_revalidation.sql",
          "0182_legacy_dismissed_identity_reader.sql",
        ]);
        expect(receipts.rows).toHaveLength(180);
        for (const { name, checksum } of receipts.rows) {
          expect(checksum).toBe(createHash("sha256")
            .update(await fs.readFile(path.join(migrationsDir, name), "utf8")).digest("hex"));
        }
        expect(Object.fromEntries(receipts.rows.filter(({ name }) => name in expectedChecksums)
          .map(({ name, checksum }) => [name, checksum]))).toEqual(expectedChecksums);
        await applyFeedbackSuccessors(db, connectionString);

        const guards = await admin.query<{
          proname: string; owner: string; security_definer: boolean; settings: string[];
          public_execute: boolean; synchronizer_execute: boolean; writer_execute: boolean;
        }>(`
          select p.proname, pg_catalog.pg_get_userbyid(p.proowner) as owner,
            p.prosecdef as security_definer, p.proconfig as settings,
            pg_catalog.has_function_privilege('public', p.oid, 'execute') as public_execute,
            pg_catalog.has_function_privilege('catalog_synchronizer_role', p.oid, 'execute') as synchronizer_execute,
            pg_catalog.has_function_privilege('parameter_governance_writer_role', p.oid, 'execute') as writer_execute
          from pg_catalog.pg_proc p
          join pg_catalog.pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'parameter_catalog'
            and p.proname = any($1::text[]) order by p.proname
        `, [["freeze_batch_target_draft_id", "protect_batch_composition_proof", "protect_batch_draft_impact"]]);
        expect(guards.rows.map(({ proname }) => proname)).toEqual([
          "freeze_batch_target_draft_id", "protect_batch_composition_proof", "protect_batch_draft_impact",
        ]);
        for (const guard of guards.rows) {
          expect(guard).toEqual({
            proname: guard.proname, owner: CATALOG_MIGRATION_OWNER, security_definer: true,
            settings: ["search_path=pg_catalog, parameter_catalog"], public_execute: false,
            synchronizer_execute: false, writer_execute: false,
          });
          assertSqlstate42501(await captureRoleStatementError(
            admin, PARAMETER_GOVERNANCE_WRITER_ROLE, `select parameter_catalog.${guard.proname}()`,
          ), p02Gate());
        }

        const constraints = await admin.query<{ conname: string; convalidated: boolean; definition: string }>(`
          select c.conname, c.convalidated, pg_catalog.pg_get_constraintdef(c.oid, true) as definition
          from pg_catalog.pg_constraint c
          where c.conname = any($1::text[]) order by c.conname
        `, [[
          "project_parameter_value_change_requests_composition_ck",
          "project_parameter_value_change_requests_draft_impact_ck",
          "project_parameter_value_change_requests_upload_candidate_fk",
          "project_parameter_value_change_targets_frozen_draft_ck",
        ]]);
        expect(constraints.rows).toHaveLength(4);
        expect(constraints.rows.every(({ convalidated }) => convalidated)).toBe(true);
        const definitions = Object.fromEntries(constraints.rows.map(({ conname, definition }) => [conname, definition]));
        expect(definitions.project_parameter_value_change_requests_draft_impact_ck)
          .toContain("batch_draft_impact_digest IS NOT NULL");
        expect(definitions.project_parameter_value_change_requests_composition_ck)
          .toContain("jsonb_array_length(batch_composition_proof -> 'targetDecisions'::text) = batch_target_count");
        expect(definitions.project_parameter_value_change_requests_upload_candidate_fk)
          .toContain("ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED");
        expect(definitions.project_parameter_value_change_targets_frozen_draft_ck)
          .toContain("draft_id = frozen_draft_id");

        const triggers = await admin.query<{ tgname: string; tgenabled: string }>(`
          select tgname, tgenabled from pg_catalog.pg_trigger
          where tgname = any($1::text[]) order by tgname
        `, [[
          "project_parameter_value_change_request_composition_immutable",
          "project_parameter_value_change_request_draft_impact_immutable",
          "project_parameter_value_change_target_draft_choice",
          "project_parameter_value_change_target_immutable",
        ]]);
        expect(triggers.rows).toEqual([
          { tgname: "project_parameter_value_change_request_composition_immutable", tgenabled: "O" },
          { tgname: "project_parameter_value_change_request_draft_impact_immutable", tgenabled: "O" },
          { tgname: "project_parameter_value_change_target_draft_choice", tgenabled: "O" },
          { tgname: "project_parameter_value_change_target_immutable", tgenabled: "O" },
        ]);
      } finally {
        await admin.end();
      }
    });
  }), 120_000);

  it("0179 preserves existing v1 comparison rows and their immutable guards", async () => withTestClusterRoleCatalogLock(async () => {
    await withTempDatabase({ prefix: "pcat_rbac_0179_v1", migrate: false }, async ({ db, connectionString }) => {
      await applyMigrations(db, migrationsDir, { through: "0178_log_related_parameter_snapshots.sql" });
      await db.query(`
        insert into parameter_catalog.parameter_catalog_cutover_runs
          (id, source_snapshot_fingerprint, target_artifact_sha, target_catalog_release_digest,
           migration_contract_version, plan_digest, current_phase, state)
        values ('0179-v1-history', 'v1-history', repeat('a', 40), 'v1-release',
                's7-orc-p0-p10-v1', 'v1-plan', 'P10', 'completed')
      `);
      await db.query(`
        insert into parameter_catalog.parameter_catalog_comparison_cases
          (id, cutover_run_id, gate_id, consumer_family, case_key, protected_reference)
        values ('0179-v1-case', '0179-v1-history', 'PCAT-CMP-D01', 'runtime', 'v1-retained', true)
      `);
      await db.query(`
        insert into parameter_catalog.parameter_catalog_comparison_results
          (comparison_case_id, outcome, mapping_version_id, rule_id, evidence)
        values ('0179-v1-case', 'unqueryable/protected-reference-missing', null, null, '{}'::jsonb)
      `);
      const cases = await db.query(`
        select id, cutover_run_id, gate_id, consumer_family, case_key, protected_reference
        from parameter_catalog.parameter_catalog_comparison_cases where id = '0179-v1-case'
      `);
      const results = await db.query(`
        select comparison_case_id, outcome, mapping_version_id, rule_id, evidence, compared_at
        from parameter_catalog.parameter_catalog_comparison_results where comparison_case_id = '0179-v1-case'
      `);
      const immutableTriggers = () => db.query(`
        select tgname, tgenabled from pg_catalog.pg_trigger
        where tgname in ('parameter_catalog_comparison_cases_immutable',
                         'parameter_catalog_comparison_results_immutable')
        order by tgname
      `);
      const guardsBefore = await immutableTriggers();
      expect(guardsBefore.rows).toEqual([
        { tgname: "parameter_catalog_comparison_cases_immutable", tgenabled: "O" },
        { tgname: "parameter_catalog_comparison_results_immutable", tgenabled: "O" },
      ]);
      const priorRejection = await captureDatabaseError(db.query(`
        update parameter_catalog.parameter_catalog_comparison_results
        set evidence = '{}'::jsonb where comparison_case_id = '0179-v1-case'
      `));
      expect(priorRejection.where).toContain("reject_immutable_catalog_change");
      const receipts = (await db.query("select name, checksum from schema_migrations order by name")).rows;
      expect(receipts).toHaveLength(176);
      expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_0176_FINGERPRINT);

      const functionAcl = () => db.query(`
        select pg_catalog.pg_get_userbyid(proowner) as owner, prosecdef as security_definer,
          proconfig as settings,
          pg_catalog.has_function_privilege('public', oid, 'execute') as public_execute,
          pg_catalog.has_function_privilege('parameter_governance_writer_role', oid, 'execute') as writer_execute,
          pg_catalog.has_function_privilege('catalog_synchronizer_role', oid, 'execute') as synchronizer_execute
        from pg_catalog.pg_proc
        where oid = 'parameter_catalog.assert_comparison_result_mapping_run()'::regprocedure
      `);
      const aclBefore = await functionAcl();
      expect(aclBefore.rows).toEqual([{
        owner: CATALOG_MIGRATION_OWNER, security_definer: false,
        settings: ["search_path=pg_catalog, parameter_catalog"],
        public_execute: false, writer_execute: false, synchronizer_execute: false,
      }]);

      expect(await applyMigrations(db, migrationsDir, {
        through: "0179_parameter_catalog_comparison_manifest_binding.sql",
      })).toEqual([
        "0179_parameter_catalog_comparison_manifest_binding.sql",
      ]);
      const upgradedReceipts = (await db.query("select name, checksum from schema_migrations order by name")).rows;
      expect(upgradedReceipts.slice(0, -1)).toEqual(receipts);
      expect(upgradedReceipts.at(-1)).toEqual({
        name: "0179_parameter_catalog_comparison_manifest_binding.sql",
        checksum: "1ec7ffd3ce83aabccf964b1a544422cc60ce1a3ddb527a4cc70de4bdd1889e4d",
      });
      expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_0179_FINGERPRINT);
      expect(await applyMigrations(db, migrationsDir, {
        through: "0180_mod_d02_offline_capture.sql",
      })).toEqual(["0180_mod_d02_offline_capture.sql"]);
      expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_0180_FINGERPRINT);
      expect(await applyMigrations(db, migrationsDir, {
        through: "0181_mod_d02_capture_revalidation.sql",
      })).toEqual(["0181_mod_d02_capture_revalidation.sql"]);
      expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_0181_FINGERPRINT);
      expect((await db.query("select name, checksum from schema_migrations order by name")).rows.slice(0, -2))
        .toEqual(upgradedReceipts);
      expect(await applyMigrations(db, migrationsDir, {
        through: "0182_legacy_dismissed_identity_reader.sql",
      })).toEqual(["0182_legacy_dismissed_identity_reader.sql"]);
      expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_0182_FINGERPRINT);
      expect((await db.query("select name, checksum from schema_migrations order by name")).rows.slice(0, -3))
        .toEqual(upgradedReceipts);
      await applyFeedbackSuccessors(db, connectionString);
      expect((await functionAcl()).rows).toEqual(aclBefore.rows);
      expect((await immutableTriggers()).rows).toEqual(guardsBefore.rows);
      expect((await db.query(`
        select id, cutover_run_id, gate_id, consumer_family, case_key, protected_reference
        from parameter_catalog.parameter_catalog_comparison_cases where id = '0179-v1-case'
      `)).rows).toEqual(cases.rows);
      expect((await db.query(`
        select comparison_case_id, outcome, mapping_version_id, rule_id, evidence, compared_at
        from parameter_catalog.parameter_catalog_comparison_results where comparison_case_id = '0179-v1-case'
      `)).rows).toEqual(results.rows);
      const newColumns = await db.query(`
        select comparison_phase, protected_reference_kind, protected_reference_id,
          protected_reference_owner_scope_kind, protected_reference_owner_scope_id
        from parameter_catalog.parameter_catalog_comparison_cases where id = '0179-v1-case'
      `);
      expect(Object.values(newColumns.rows[0] ?? {})).toEqual(Array(5).fill(null));
      const selectionColumns = await db.query(`
        select selection_run_id, selection_plan_digest, selection_catalog_release_id,
          selection_catalog_release_digest, selection_manifest_digest,
          selection_p7_checkpoint_digest, selection_legacy_identity_id, selection_mapping_version_id
        from parameter_catalog.parameter_catalog_comparison_results where comparison_case_id = '0179-v1-case'
      `);
      expect(Object.values(selectionColumns.rows[0] ?? {})).toEqual(Array(8).fill(null));
      const currentRejection = await captureDatabaseError(db.query(`
        update parameter_catalog.parameter_catalog_comparison_results
        set evidence = '{}'::jsonb where comparison_case_id = '0179-v1-case'
      `));
      expect(currentRejection.where).toContain("reject_immutable_catalog_change");
      const caseRejection = await captureDatabaseError(db.query(`
        delete from parameter_catalog.parameter_catalog_comparison_cases where id = '0179-v1-case'
      `));
      expect(caseRejection.where).toContain("reject_immutable_catalog_change");
      expect((await db.query(`
        select id, cutover_run_id, gate_id, consumer_family, case_key, protected_reference
        from parameter_catalog.parameter_catalog_comparison_cases where id = '0179-v1-case'
      `)).rows).toEqual(cases.rows);
      expect((await db.query(`
        select comparison_case_id, outcome, mapping_version_id, rule_id, evidence, compared_at
        from parameter_catalog.parameter_catalog_comparison_results where comparison_case_id = '0179-v1-case'
      `)).rows).toEqual(results.rows);
    });
  }), 120_000);

  it("0170 upgrades a populated 0169 database without granting Catalog reads or direct guard execution", async () => withTestClusterRoleCatalogLock(async () => {
    await withTempDatabase(
      { prefix: "pcat_rbac_0170_upgrade", migrate: false },
      async ({ db, connectionString }) => {
        await applyMigrations(db, migrationsDir, {
          through: "0169_reviewed_source_member_cohort.sql",
        });
        const admin = new pg.Client({ connectionString });
        await admin.connect();
        try {
          const prior = canonicalDriverFixture("upg170old", 88931);
          await commitCanonicalDriverCatalog(admin, prior, {
            includePlacement: true,
            includeBinding: false,
            legacyModule: true,
          });
          const before = await admin.query<{ security_definer: boolean }>(`
            select prosecdef as security_definer
            from pg_catalog.pg_proc
            where oid = 'parameter_catalog.assert_subject_placement_kind()'::regprocedure
          `);
          expect(before.rows).toEqual([{ security_definer: false }]);

          expect(await applyMigrations(db, migrationsDir, {
            through: "0170_restore_subject_placement_definer.sql",
          })).toEqual([
            "0170_restore_subject_placement_definer.sql",
          ]);
          const successorMigrations = [
            "0171_canonical_dts_batch_target_contract.sql",
            "0172_canonical_batch_draft_impact.sql",
            "0173_canonical_batch_draft_impact_pair.sql",
            "0174_canonical_batch_composition_proof.sql",
            "0175_canonical_batch_frozen_draft_choice.sql",
            "0176_dts_observation_source_occurrence.sql",
            "0177_knowledge_definition_references.sql",
            "0178_log_related_parameter_snapshots.sql",
            "0179_parameter_catalog_comparison_manifest_binding.sql",
            "0180_mod_d02_offline_capture.sql",
            "0181_mod_d02_capture_revalidation.sql",
          ];
          expect(await applyMigrations(db, migrationsDir, {
            through: "0181_mod_d02_capture_revalidation.sql",
          })).toEqual(successorMigrations);
          expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_0181_FINGERPRINT);
          expect(await applyMigrations(db, migrationsDir, {
            through: "0182_legacy_dismissed_identity_reader.sql",
          })).toEqual(["0182_legacy_dismissed_identity_reader.sql"]);
          expect(await applyMigrations(db, migrationsDir, {
            through: "0182_legacy_dismissed_identity_reader.sql",
          })).toEqual([]);
          const receipts = await admin.query<{ name: string; checksum: string }>(`
            select name, checksum from schema_migrations
            where name >= '0170_restore_subject_placement_definer.sql' order by name
          `);
          expect(receipts.rows.map(({ name }) => name)).toEqual([
            "0170_restore_subject_placement_definer.sql", ...successorMigrations,
            "0182_legacy_dismissed_identity_reader.sql",
          ]);
          for (const { name, checksum } of receipts.rows) {
            expect(checksum).toBe(createHash("sha256")
              .update(await fs.readFile(path.join(migrationsDir, name), "utf8")).digest("hex"));
          }
          await applyFeedbackSuccessors(db, connectionString);
          const preserved = await admin.query<{ id: string }>(
            "select id from parameter_catalog.subject_placements where id = $1",
            [prior.placementId],
          );
          expect(preserved.rows).toEqual([{ id: prior.placementId }]);

          const guard = await admin.query<{
            owner: string;
            security_definer: boolean;
            settings: string[];
            public_execute: boolean;
            synchronizer_execute: boolean;
            writer_execute: boolean;
            coordinator_execute: boolean;
            reader_execute: boolean;
            verification_writer_execute: boolean;
            verifier_execute: boolean;
            writer_catalog_select: boolean;
          }>(`
            select
              pg_catalog.pg_get_userbyid(proowner) as owner,
              prosecdef as security_definer,
              proconfig as settings,
              pg_catalog.has_function_privilege('public', oid, 'execute') as public_execute,
              pg_catalog.has_function_privilege('catalog_synchronizer_role', oid, 'execute') as synchronizer_execute,
              pg_catalog.has_function_privilege('parameter_governance_writer_role', oid, 'execute') as writer_execute,
              pg_catalog.has_function_privilege('catalog_publication_coordinator_role', oid, 'execute') as coordinator_execute,
              pg_catalog.has_function_privilege('catalog_baseline_reader_role', oid, 'execute') as reader_execute,
              pg_catalog.has_function_privilege('catalog_verification_writer_role', oid, 'execute') as verification_writer_execute,
              pg_catalog.has_function_privilege('catalog_verifier_role', oid, 'execute') as verifier_execute,
              pg_catalog.has_table_privilege('parameter_governance_writer_role', 'parameter_catalog.catalog_subjects', 'select') as writer_catalog_select
            from pg_catalog.pg_proc
            where oid = 'parameter_catalog.assert_subject_placement_kind()'::regprocedure
          `);
          expect(guard.rows).toEqual([{
            owner: CATALOG_MIGRATION_OWNER,
            security_definer: true,
            settings: ["search_path=pg_catalog, parameter_catalog"],
            public_execute: false,
            synchronizer_execute: false,
            writer_execute: false,
            coordinator_execute: false,
            reader_execute: false,
            verification_writer_execute: false,
            verifier_execute: false,
            writer_catalog_select: false,
          }]);

          const next = canonicalDriverFixture("upg170new", 88932);
          await commitCanonicalDriverCatalog(admin, next, {
            includePlacement: false,
            includeBinding: false,
          });
          await withLocalRole(admin, PARAMETER_GOVERNANCE_WRITER_ROLE, async () => {
            await admin.query(`
              insert into parameter_catalog.organization_subject_registrations (
                id, organization_id, subject_id, status, registration_method, proof, current_placement_id
              ) values ($1, $2, $3, 'active', 'explicit', '{}', $4)
            `, [next.registrationId, next.orgId, next.subjectId, next.placementId]);
            await admin.query(`
              insert into parameter_catalog.subject_placements (
                id, registration_id, organization_id, module_id, origin
              ) values ($1, $2, $3, $4, 'curated')
            `, [next.placementId, next.registrationId, next.orgId, next.moduleId]);
            await admin.query("set constraints all immediate");
          });

          await admin.query("update public.parameter_modules set kind = 'node-type', attribution_subject_id = $2 where id = $1", [
            next.moduleId, next.attributionId,
          ]);
          await withLocalRole(admin, PARAMETER_GOVERNANCE_WRITER_ROLE, async () => {
            await admin.query(`
              insert into parameter_catalog.organization_subject_registrations (
                id, organization_id, subject_id, status, registration_method, proof, current_placement_id
              ) values ($1, $2, $3, 'active', 'explicit', '{}', $4)
            `, [next.registrationId, next.orgId, next.subjectId, next.placementId]);
            await admin.query(`
              insert into parameter_catalog.subject_placements (
                id, registration_id, organization_id, module_id, origin
              ) values ($1, $2, $3, $4, 'curated')
            `, [next.placementId, next.registrationId, next.orgId, next.moduleId]);
            const denied = await captureDatabaseError(admin.query("set constraints all immediate"));
            expect(denied.code).toBe("23514");
            expect(denied.constraint).toBe("subject_placement_kind_ck");
          });

          for (const role of [
            CATALOG_SYNCHRONIZER_ROLE,
            "catalog_publication_coordinator_role",
            "catalog_baseline_reader_role",
            "catalog_verification_writer_role",
            "catalog_verifier_role",
            PARAMETER_GOVERNANCE_WRITER_ROLE,
          ]) {
            const denied = await captureRoleStatementError(
              admin,
              role,
              "select parameter_catalog.assert_subject_placement_kind()",
            );
            assertSqlstate42501(denied, p02Gate());
          }
          await withProductionLogin(admin, connectionString, "guard170", async (login, roleName) => {
            await admin.query(`grant usage on schema parameter_catalog to ${quoteIdent(roleName)}`);
            try {
              const denied = await captureDatabaseError(
                login.query("select parameter_catalog.assert_subject_placement_kind()"),
              );
              assertSqlstate42501(denied, p02Gate());
              expect(denied.message).toContain("function assert_subject_placement_kind");
            } finally {
              await admin.query(`revoke usage on schema parameter_catalog from ${quoteIdent(roleName)}`);
            }
          });
        } finally {
          await admin.end();
        }
      },
    );
  }), 180_000);

  it("applies as the contiguous suffix after 0137", async () => {
    await withTempDatabase(
      { prefix: "pcat_rbac_floor", migrate: false },
      async ({ db }) => {
        const throughSchema = await applyMigrations(db, migrationsDir, {
          through: SCHEMA_MIGRATION,
        });
        expect(throughSchema.at(-1)).toBe(SCHEMA_MIGRATION);

        const ownerBefore = await db.query<{ tableowner: string }>(`
          select tableowner
          from pg_catalog.pg_tables
          where schemaname = 'parameter_catalog'
            and tablename = 'catalog_state'
        `);
        expect(ownerBefore.rows[0]?.tableowner).not.toBe(CATALOG_MIGRATION_OWNER);

        const applied = await applyMigrations(db, migrationsDir, {
          through: ROLES_MIGRATION,
        });
        expect(applied).toEqual([ROLES_MIGRATION]);
        expect(await applyMigrations(db, migrationsDir, { through: ROLES_MIGRATION })).toEqual(
          [],
        );

        const ownerAfter = await db.query<{ tableowner: string }>(`
          select tableowner
          from pg_catalog.pg_tables
          where schemaname = 'parameter_catalog'
            and tablename = 'catalog_state'
        `);
        expect(ownerAfter.rows).toEqual([{ tableowner: CATALOG_MIGRATION_OWNER }]);
      },
    );
  }, 120_000);

  it("T11: granting the guard without creating the grantee role fails closed", async () => {
    const missing = uniqueRoleName("miss");
    await withTempDatabase(
      { prefix: "pcat_rbac_missing", migrate: false },
      async ({ db }) => {
        await applyMigrations(db, migrationsDir, { through: SCHEMA_MIGRATION });
        await db.query(`drop role if exists ${quoteIdent(missing)}`);
        const error = await captureDatabaseError(
          db.query(`
            grant execute on function ${GUARD_FUNCTION_IDENTITY}
            to ${quoteIdent(missing)}
          `),
        );
        expect(error.code).toBe("42704");
      },
    );
  }, 120_000);

  it("T13: fresh current schema and the stepwise 0137-to-0182 upgrade produce the same ACL fingerprint", async () => withTestClusterRoleCatalogLock(async () => {
    let fresh = "";
    let upgrade = "";

    await withTempDatabase({ prefix: "pcat_rbac_fresh", migrate: true }, async ({ db }) => {
      fresh = await aclFingerprint(db);
    });

    await withTempDatabase(
      { prefix: "pcat_rbac_upgrade", migrate: false },
      async ({ db, connectionString }) => {
        await applyMigrations(db, migrationsDir, { through: FLOOR_MIGRATION });
        await applyMigrations(db, migrationsDir, { through: SCHEMA_MIGRATION });
        await applyMigrations(db, migrationsDir, { through: ROLES_MIGRATION });
        await applyMigrations(db, migrationsDir, { through: VERIFICATION_MIGRATION });
        await applyMigrations(db, migrationsDir, { through: PUBLICATION_MIGRATION });
        await applyMigrations(db, migrationsDir, {
          through: PUBLICATION_INTENT_REFERENCE_MIGRATION,
        });
        await applyMigrations(db, migrationsDir, {
          through: PUBLICATION_ACTIVATION_MIGRATION,
        });
        await applyMigrations(db, migrationsDir, {
          through: PUBLICATION_RUNTIME_MIGRATION,
        });
        await applyMigrations(db, migrationsDir, {
          through: DEFINITION_REPLACEMENT_MIGRATION,
        });
        await applyMigrations(db, migrationsDir, {
          through: CONFIGURATION_SCHEMA_MIGRATION,
        });
        await applyMigrations(db, migrationsDir, {
          through: SOURCE_OCCURRENCE_MIGRATION,
        });
        await applyMigrations(db, migrationsDir, {
          through: PINNED_SOURCE_GRAPH_MIGRATION,
        });
        await applyMigrations(db, migrationsDir, {
          through: SOURCE_OCCURRENCE_INTEGRITY_MIGRATION,
        });
        await applyMigrations(db, migrationsDir, {
          through: PLANE_DISPOSAL_RESIDUE_MIGRATION,
        });
        await applyMigrations(db, migrationsDir, {
          through: PLANE_DISPOSAL_GRANTS_MIGRATION,
        });
        await applyMigrations(db, migrationsDir, {
          through: PLANE_DISPOSAL_DISPOSER_ACL_MIGRATION,
        });
        await applyMigrations(db, migrationsDir, {
          through: PLANE_DISPOSAL_REGENERABLE_GRANTS_MIGRATION,
        });
        await applyMigrations(db, migrationsDir, {
          through: PLANE_DISPOSAL_ALLOWS_DELETE_ACL_MIGRATION,
        });
        await applyMigrations(db, migrationsDir, {
          through: PLANE_DISPOSAL_DEFINER_SELECT_MIGRATION,
        });
        await applyMigrations(db, migrationsDir, {
          through: "0160_canonical_dts_delete_source_pin.sql",
        });
        await applyMigrations(db, migrationsDir, {
          through: "0161_canonical_property_delete_tombstone.sql",
        });
        await applyMigrations(db, migrationsDir, {
          through: "0162_canonical_dts_reload_pins.sql",
        });
        await applyMigrations(db, migrationsDir, {
          through: "0163_canonical_debug_binding_pins.sql",
        });
        await applyMigrations(db, migrationsDir, {
          through: "0164_canonical_debug_project_integrity.sql",
        });
        await applyMigrations(db, migrationsDir, {
          through: "0165_canonical_batch_value_requests.sql",
        });
        await applyMigrations(db, migrationsDir, {
          through: "0166_canonical_batch_applied_revision.sql",
        });
        await applyMigrations(db, migrationsDir, {
          through: "0167_canonical_member_removal_tombstone.sql",
        });
        await applyMigrations(db, migrationsDir, {
          through: "0168_pinned_file_version_trigger_guard.sql",
        });
        await applyMigrations(db, migrationsDir, {
          through: "0169_reviewed_source_member_cohort.sql",
        });
        await applyMigrations(db, migrationsDir, {
          through: "0170_restore_subject_placement_definer.sql",
        });
        await applyMigrations(db, migrationsDir, {
          through: "0171_canonical_dts_batch_target_contract.sql",
        });
        expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_0171_FINGERPRINT);
        expect(await applyMigrations(db, migrationsDir, {
          through: "0176_dts_observation_source_occurrence.sql",
        })).toEqual([
          "0172_canonical_batch_draft_impact.sql",
          "0173_canonical_batch_draft_impact_pair.sql",
          "0174_canonical_batch_composition_proof.sql",
          "0175_canonical_batch_frozen_draft_choice.sql",
          "0176_dts_observation_source_occurrence.sql",
        ]);
        expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_0176_FINGERPRINT);
        expect(await applyMigrations(db, migrationsDir, {
          through: "0178_log_related_parameter_snapshots.sql",
        })).toEqual([
          "0177_knowledge_definition_references.sql",
          "0178_log_related_parameter_snapshots.sql",
        ]);
        expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_0176_FINGERPRINT);
        expect(await applyMigrations(db, migrationsDir, {
          through: "0179_parameter_catalog_comparison_manifest_binding.sql",
        })).toEqual([
          "0179_parameter_catalog_comparison_manifest_binding.sql",
        ]);
        expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_0179_FINGERPRINT);
        expect(await applyMigrations(db, migrationsDir, {
          through: "0180_mod_d02_offline_capture.sql",
        })).toEqual(["0180_mod_d02_offline_capture.sql"]);
        expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_0180_FINGERPRINT);
        expect(await applyMigrations(db, migrationsDir, {
          through: "0181_mod_d02_capture_revalidation.sql",
        })).toEqual(["0181_mod_d02_capture_revalidation.sql"]);
        expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_0181_FINGERPRINT);
        expect(await applyMigrations(db, migrationsDir, {
          through: "0182_legacy_dismissed_identity_reader.sql",
        })).toEqual(["0182_legacy_dismissed_identity_reader.sql"]);
        expect(await readCanonicalSchemaFingerprint(connectionString)).toBe(S2_SCH_0182_FINGERPRINT);
        await applyFeedbackSuccessors(db, connectionString);
        upgrade = await aclFingerprint(db);
      },
    );

    expect(fresh).toMatch(/^[0-9a-f]{64}$/);
    expect(upgrade).toBe(fresh);
  }), 180_000);
});
