import { randomUUID } from "node:crypto";

import type { RootDatabase } from "../../../shared/database/client";
import { getRootPostgresPool } from "../../../shared/database/client";
import type { ObjectStore } from "../../logs/objectStore";
import { hashLocalAccountPassword } from "../../auth/localAccountCredentials";
import type { AuthContext } from "../../auth/types";
import { createUserInvocation } from "../../auth/trustedInvocation";
import { makeTestAuthContext } from "../../../testing/authContext";
import { createCatalogKernel } from "../../catalog-kernel/interface";
import { installReloadDefinitionFixture, reloadDefinitionFixtureBundle } from "../../../testing/parameterCatalog/reloadDefinition";
import {
  SUBJECT_ID,
  X_DEFINITION_ID,
  X_REVISION_1,
} from "../../catalog-kernel/runtime/catalogChain.fixture";
import { writeGuardedRegistration } from "../../parameter-governance/registration/internalGuardedRegistrationWriter";
import type { RegisterSubjectCommand } from "../../parameter-governance/registration/command";
import {
  asValueClient,
  loadPublishedCatalog,
  syncPublishedCatalogProjectValuesInTransaction,
} from "../../parameter-bindings/catalogProjectValueSync";
import type { Binding } from "../../parameter-bindings/binding";
import { readProjectProtectedParameters } from "../../parameter-bindings/adapters";
import { ingestConfigRevision } from "../../parameter-topology/ingestService";
import type { ConfigRevisionManifest } from "../../parameter-topology/types";
import { withAuditedWrite } from "../../audit/auditedWrite";
import {
  CatalogSubjectId,
  ParameterDefinitionId,
  type CatalogReleasePin,
} from "../../parameter-catalog-contract";

export const CANONICAL_PARAMETER_FIXTURE = {
  organizationId: "org-898-canonical",
  projectId: "project-898-canonical",
  otherProjectId: "project-898-canonical-other",
  otherOrganizationId: "org-898-canonical-other",
  editorId: "user-898-canonical-editor",
  reviewerId: "user-898-canonical-reviewer",
  guestId: "user-898-canonical-guest",
  otherOrganizationUserId: "user-898-canonical-other",
  editorUsername: "issue898-editor",
  reviewerUsername: "issue898-reviewer",
  guestUsername: "issue898-guest",
  otherUsername: "issue898-other",
  password: "issue898-local-password",
  categoryModuleId: "pmod-898-canonical-category",
  driverModuleId: "pmod-898-canonical-driver",
  attributionSubjectId: "attr-898-canonical",
} as const;

export type CanonicalParameterFixture = {
  readonly organizationId: string;
  readonly projectId: string;
  readonly otherProjectId: string;
  readonly otherOrganizationId: string;
  readonly subjectId: string;
  readonly registrationId: string;
  readonly bindingId: string;
  readonly binding: Binding;
  readonly definitionId: string;
  readonly definitionRevisionId: string;
  readonly catalogReleaseId: string;
  readonly configSetId: string;
  readonly configRevisionId: string;
  readonly currentValueId: string;
  readonly editorAuth: AuthContext;
  readonly reviewerAuth: AuthContext;
  readonly guestAuth: AuthContext;
  readonly otherAuth: AuthContext;
  readonly editorUsername: string;
  readonly reviewerUsername: string;
  readonly guestUsername: string;
  readonly otherUsername: string;
  readonly password: string;
};

async function insertUsersAndRoles(root: RootDatabase): Promise<void> {
  const pool = getRootPostgresPool(root);
  if (!pool)
    throw new Error("Issue 898 fixture requires a root PostgreSQL database.");
  const fixture = CANONICAL_PARAMETER_FIXTURE;
  const editorPasswordHash = await hashLocalAccountPassword(fixture.password);
  const reviewerPasswordHash = await hashLocalAccountPassword(fixture.password);
  const guestPasswordHash = await hashLocalAccountPassword(fixture.password);
  const otherPasswordHash = await hashLocalAccountPassword(fixture.password);

  await pool.query(
    `insert into organizations (id, name)
     values ($1, 'Issue 898 Canonical'), ($2, 'Issue 898 Other')`,
    [fixture.organizationId, fixture.otherOrganizationId],
  );
  await pool.query(
    `insert into projects (id, organization_id, name, code, status)
     values
       ($1, $3, 'Issue 898 Canonical Project', 'I898', 'initialized'),
       ($2, $3, 'Issue 898 Other Project', 'I898B', 'initialized')`,
    [fixture.projectId, fixture.otherProjectId, fixture.organizationId],
  );
  await pool.query(
    `insert into projects (id, organization_id, name, code, status)
     values ($1, $2, 'Issue 898 Foreign Project', 'I898X', 'initialized')`,
    [`${fixture.otherOrganizationId}-project`, fixture.otherOrganizationId],
  );
  await pool.query(
    `insert into users (id, organization_id, name, email, title, is_active)
     values
       ($1, $5, 'Issue 898 Editor', 'issue898-editor@example.com', 'Software User', true),
       ($2, $5, 'Issue 898 Reviewer', 'issue898-reviewer@example.com', 'Software Committer', true),
       ($3, $5, 'Issue 898 Guest', 'issue898-guest@example.com', 'Guest', true),
       ($4, $6, 'Issue 898 Other', 'issue898-other@example.com', 'Admin', true)`,
    [
      fixture.editorId,
      fixture.reviewerId,
      fixture.guestId,
      fixture.otherOrganizationUserId,
      fixture.organizationId,
      fixture.otherOrganizationId,
    ],
  );
  await pool.query(
    `insert into user_role_bindings (id, user_id, organization_id, project_id, role_id)
     values
       ('urb-898-developer', $1, $5, null, 'software-user'),
       ('urb-898-editor', $1, $5, $7, 'hardware-committer'),
       ('urb-898-reviewer', $2, $5, $7, 'software-committer'),
       ('urb-898-guest', $3, $5, $7, 'guest'),
       ('urb-898-other-admin', $4, $6, null, 'admin')`,
    [
      fixture.editorId,
      fixture.reviewerId,
      fixture.guestId,
      fixture.otherOrganizationUserId,
      fixture.organizationId,
      fixture.otherOrganizationId,
      fixture.projectId,
    ],
  );
  await pool.query(`insert into project_members(organization_id,project_id,user_id,roles) values
    ($1,$2,$3,array['hardware-committer']),($1,$2,$4,array['software-committer'])`,
  [fixture.organizationId, fixture.projectId, fixture.editorId, fixture.reviewerId]);
  await pool.query(
    `insert into user_password_credentials (user_id, username, password_hash)
     values
       ($1, $5, $6),
       ($2, $7, $8),
       ($3, $9, $10),
       ($4, $11, $12)`,
    [
      fixture.editorId,
      fixture.reviewerId,
      fixture.guestId,
      fixture.otherOrganizationUserId,
      fixture.editorUsername,
      editorPasswordHash,
      fixture.reviewerUsername,
      reviewerPasswordHash,
      fixture.guestUsername,
      guestPasswordHash,
      fixture.otherUsername,
      otherPasswordHash,
    ],
  );
}

async function seedCatalogRegistration(
  root: RootDatabase,
  expectedRelease: CatalogReleasePin,
): Promise<string> {
  const pool = getRootPostgresPool(root);
  if (!pool)
    throw new Error("Issue 898 fixture requires a root PostgreSQL database.");
  const fixture = CANONICAL_PARAMETER_FIXTURE;
  await pool.query(
    `insert into attribution_subjects
       (id, organization_id, subject_kind, display_name, source_key)
     values ($1, $2, 'driver-registration', 'Issue 898 Acme power', 'compatible:acme,power')`,
    [fixture.attributionSubjectId, fixture.organizationId],
  );
  await pool.query(
    `insert into driver_registrations
       (attribution_subject_id, driver_nature, instance_cardinality)
     values ($1, 'physical-device', 'multiple')`,
    [fixture.attributionSubjectId],
  );
  await pool.query(
    `insert into parameter_modules
       (id, organization_id, parent_id, name, path, depth, sort_order,
        description, scope, kind, origin, source_key, attribution_subject_id)
     values
       ($1, $3, null, 'Issue 898', $1, 1, 0, '', '', 'business', 'curated', null, null),
       ($2, $3, $1, 'Acme power', $2, 2, 0, '', '', 'driver-group', 'curated',
        'compatible:acme,power', $4)`,
    [
      fixture.categoryModuleId,
      fixture.driverModuleId,
      fixture.organizationId,
      fixture.attributionSubjectId,
    ],
  );

  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("set constraints all deferred");
    const command: RegisterSubjectCommand = {
      kind: "register",
      organizationId: fixture.organizationId,
      subjectId: CatalogSubjectId(SUBJECT_ID),
      subjectKind: "driver",
      expectedRelease,
      placement: { mode: "use-default" },
      destinationModuleId: fixture.categoryModuleId,
      method: "explicit",
      proof: { reason: "issue-898-canonical-fixture" },
      idempotencyKey: `issue-898-registration-${randomUUID()}`,
      context: { actorKind: "org-admin", principalId: fixture.editorId },
    };
    const written = await writeGuardedRegistration(client, command);
    if (!written.ok) {
      throw new Error(`Issue 898 registration failed: ${written.error.kind}`);
    }
    await client.query("set constraints all immediate");
    await client.query("commit");
    return written.value.registrationId;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function seedCanonicalParameterFixture(
  root: RootDatabase,
  objectStore: ObjectStore,
  initialCatalog = reloadDefinitionFixtureBundle(),
): Promise<CanonicalParameterFixture> {
  const pool = getRootPostgresPool(root);
  if (!pool)
    throw new Error("Issue 898 fixture requires a root PostgreSQL database.");
  const fixture = CANONICAL_PARAMETER_FIXTURE;
  await insertUsersAndRoles(root);
  const installed = await installReloadDefinitionFixture(pool, initialCatalog);
  const registrationId = await seedCatalogRegistration(root, installed.pinA);
  const loaded = await createCatalogKernel(pool).loadPinnedCatalog(
    installed.pinA,
  );
  if (!loaded.ok)
    throw new Error(
      `Issue 898 Catalog fixture unavailable: ${loaded.error.kind}`,
    );

  const seedAuth = makeTestAuthContext({
    projectMemberships: [{ projectId: fixture.projectId, roles: ["hardware-committer"] }],
    userId: fixture.editorId,
    organizationId: fixture.organizationId,
    name: "Issue 898 Editor",
    title: "Software User",
    organizationName: "Issue 898 Canonical",
    roles: [{ projectId: null, roleId: "software-user" }, { projectId: fixture.projectId, roleId: "hardware-committer" }],
  });
  const configSetId = "dcs-898-canonical";
  const fileId = "file-898-canonical";
  const fileVersionId = "file-version-898-canonical-1";
  const sourceName = "issue-898-canonical.dts";
  const definition = loaded.value.getDefinitionById(
    ParameterDefinitionId(X_DEFINITION_ID),
  );
  if (definition.status !== "found")
    throw new Error("Issue 898 Catalog fixture definition is unavailable.");
  const sourceText = `/dts-v1/;\n/ {\n\tlogical-898-canonical {\n\t\tcompatible = \"acme,power\";\n\t\t${definition.definition.propertyKey} = <5>;\n\t};\n};\n`;
  await pool.query(
    `insert into dts_config_set
       (id, organization_id, project_id, name, description)
     values ($1,$2,$3,'Issue 898 canonical source','Issue 898')`,
    [configSetId, fixture.organizationId, fixture.projectId],
  );
  const stored = await objectStore.put({
    organizationId: fixture.organizationId,
    fileName: sourceName,
    contentType: "text/plain",
    bytes: Buffer.from(sourceText, "utf8"),
  });
  await pool.query(
    `insert into project_parameter_files
       (id, organization_id, project_id, file_name, format, enabled,
        config_set_id, config_set_role, config_set_sort_order)
     values ($1,$2,$3,$4,'dts',true,$5,'base',0)`,
    [
      fileId,
      fixture.organizationId,
      fixture.projectId,
      sourceName,
      configSetId,
    ],
  );
  await pool.query(
    `insert into project_parameter_file_versions
       (id, file_id, version_number, storage_key, checksum, size_bytes,
        parsed_index, origin, created_by_user_id)
     values ($1,$2,1,$3,$4,$5,'{}'::jsonb,'upload',$6)`,
    [
      fileVersionId,
      fileId,
      stored.storageKey,
      stored.checksumSha256,
      stored.fileSizeBytes,
      fixture.editorId,
    ],
  );
  await pool.query(
    `update project_parameter_files
        set current_version_id=$1
      where id=$2`,
    [fileVersionId, fileId],
  );
  const manifest: ConfigRevisionManifest = {
    organizationId: fixture.organizationId,
    projectId: fixture.projectId,
    configSetId,
    entryFile: sourceName,
    includeSearchPaths: ["."],
    overlayOrder: [],
    members: [
      {
        fileId,
        fileVersionId,
        fileName: sourceName,
        role: "base",
        sortOrder: 0,
        content: sourceText,
      },
    ],
  };
  const revision = await ingestConfigRevision(root, manifest, seedAuth);
  if (revision.status !== "resolved")
    throw new Error(
      `Issue 898 source ingest did not resolve: ${revision.status}`,
    );
  const snapshot = await loadPublishedCatalog(pool);
  if (!snapshot)
    throw new Error(
      "Issue 898 Catalog fixture published snapshot unavailable.",
    );
  const synced = await withAuditedWrite(
    root,
    createUserInvocation(seedAuth),
    { requestId: `issue-898-fixture-sync-${randomUUID()}` },
    async (tx) => {
      const count = await syncPublishedCatalogProjectValuesInTransaction(
        asValueClient(tx),
        snapshot,
        {
          organizationId: fixture.organizationId,
          projectId: fixture.projectId,
          configSetId,
          configRevisionId: revision.id,
        },
      );
      return {
        result: count,
        audit: {
          app: "parameters",
          kind: "parameter-topology-governance",
          action: "binding-edited",
          severity: "Medium" as const,
          projectId: fixture.projectId,
          targetType: "dts-config-revision",
          targetId: revision.id,
          metadata: { written: count, configRevisionId: revision.id },
        },
      };
    },
  );
  if (synced !== 1)
    throw new Error(`Issue 898 source sync wrote ${synced} bindings.`);
  const parameters = await readProjectProtectedParameters(pool, {
    invocation: createUserInvocation(seedAuth),
    projectId: fixture.projectId,
  });
  if (parameters.length !== 1)
    throw new Error(
      `Issue 898 source discovery returned ${parameters.length} canonical bindings.`,
    );
  const { pin } = parameters[0]!;
  const binding: Binding = {
    id: pin.bindingId,
    organizationId: pin.organizationId,
    projectId: pin.projectId,
    logicalNodeId: pin.logicalNodeId,
    registrationId: pin.registrationId,
    subjectId: pin.subjectId,
    definitionId: pin.definitionId,
    effectiveRevisionId: pin.definitionRevisionId,
    catalogRelease: pin.catalogRelease,
    currentValueId: pin.currentValueId,
  };
  const configRevisionId = revision.id;

  const editorAuth = makeTestAuthContext({
    projectMemberships: [{ projectId: fixture.projectId, roles: ["hardware-committer"] }],
    userId: fixture.editorId,
    organizationId: fixture.organizationId,
    name: "Issue 898 Editor",
    title: "Software User",
    organizationName: "Issue 898 Canonical",
    roles: [{ projectId: null, roleId: "software-user" }, { projectId: fixture.projectId, roleId: "hardware-committer" }],
  });
  const reviewerAuth = makeTestAuthContext({
    projectMemberships: [{ projectId: fixture.projectId, roles: ["software-committer"] }],
    userId: fixture.reviewerId,
    organizationId: fixture.organizationId,
    name: "Issue 898 Reviewer",
    title: "Software Committer",
    organizationName: "Issue 898 Canonical",
    roles: [{ projectId: fixture.projectId, roleId: "software-committer" }],
  });
  const guestAuth = makeTestAuthContext({
    userId: fixture.guestId,
    organizationId: fixture.organizationId,
    name: "Issue 898 Guest",
    title: "Guest",
    organizationName: "Issue 898 Canonical",
    roles: [{ projectId: fixture.projectId, roleId: "guest" }],
  });
  const otherAuth = makeTestAuthContext({
    userId: fixture.otherOrganizationUserId,
    organizationId: fixture.otherOrganizationId,
    name: "Issue 898 Other",
    title: "Admin",
    organizationName: "Issue 898 Other",
    roles: [{ projectId: null, roleId: "admin" }],
  });

  return {
    organizationId: fixture.organizationId,
    projectId: fixture.projectId,
    otherProjectId: fixture.otherProjectId,
    otherOrganizationId: fixture.otherOrganizationId,
    subjectId: SUBJECT_ID,
    registrationId,
    bindingId: binding.id,
    binding,
    definitionId: X_DEFINITION_ID,
    definitionRevisionId: X_REVISION_1,
    catalogReleaseId: installed.pinA.id,
    configSetId,
    configRevisionId,
    currentValueId: binding.currentValueId,
    editorAuth,
    reviewerAuth,
    guestAuth,
    otherAuth,
    editorUsername: fixture.editorUsername,
    reviewerUsername: fixture.reviewerUsername,
    guestUsername: fixture.guestUsername,
    otherUsername: fixture.otherUsername,
    password: fixture.password,
  };
}
