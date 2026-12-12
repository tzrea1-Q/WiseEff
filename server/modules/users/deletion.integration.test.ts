import pg from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createEphemeralTestDatabase,
  createInMemoryTestDatabase,
  isTestDatabaseAvailable,
  type InMemoryTestDatabase
} from "../../testing/testDatabase";
import { createDatabase, type Database, type Queryable } from "../../shared/database/client";
import type { AuthContext } from "../auth/types";
import { getEntryById, listRevisions } from "../knowledge/repository";
import { listFileVersions } from "../parameter-files/repository";
import { listParameterHistory } from "../parameters/repository";
import { deleteUser, replaceUserRoles } from "./service";

const databaseAvailable = await isTestDatabaseAvailable();

const accountOwnedReferences = new Set([
  "auth_sessions.user_id",
  "debug_device_leases.lease_owner_user_id",
  "local_registration_role_requests.user_id",
  "organization_team_members.user_id,organization_id",
  "project_members.user_id,organization_id",
  "user_notifications.recipient_user_id",
  "user_password_credentials.user_id",
  "user_oidc_identities.user_id,organization_id",
  "user_role_bindings.user_id"
]);

type UserForeignKeyRow = {
  table_name: string;
  constraint_name: string;
  column_names: string;
  delete_column_names: string;
  delete_action: "CASCADE" | "NO ACTION" | "RESTRICT" | "SET DEFAULT" | "SET NULL";
  delete_columns_nullable: boolean | null;
};

const userForeignKeyPolicyQuery = `
  select
    child.relname as table_name,
    constraint_row.conname as constraint_name,
    string_agg(attribute_row.attname, ',' order by key_row.ordinality) as column_names,
    string_agg(attribute_row.attname, ',' order by key_row.ordinality)
      filter (where key_row.attnum = any(coalesce(constraint_row.confdelsetcols, constraint_row.conkey))) as delete_column_names,
    case constraint_row.confdeltype
      when 'a' then 'NO ACTION'
      when 'r' then 'RESTRICT'
      when 'c' then 'CASCADE'
      when 'n' then 'SET NULL'
      when 'd' then 'SET DEFAULT'
    end as delete_action,
    bool_and(not attribute_row.attnotnull)
      filter (where key_row.attnum = any(coalesce(constraint_row.confdelsetcols, constraint_row.conkey))) as delete_columns_nullable
  from pg_constraint constraint_row
  join pg_class child on child.oid = constraint_row.conrelid
  join unnest(constraint_row.conkey) with ordinality as key_row(attnum, ordinality) on true
  join pg_attribute attribute_row
    on attribute_row.attrelid = constraint_row.conrelid
   and attribute_row.attnum = key_row.attnum
  where constraint_row.contype = 'f'
    and constraint_row.confrelid = 'users'::regclass
  group by child.relname, constraint_row.conname, constraint_row.confdeltype, constraint_row.confdelsetcols, constraint_row.conkey
  order by child.relname, constraint_row.conname
`;

function userForeignKeyPolicyViolations(rows: UserForeignKeyRow[]) {
  return rows.flatMap((row) => {
    const reference = `${row.table_name}.${row.column_names}`;
    if (accountOwnedReferences.has(reference)) {
      return row.delete_action === "CASCADE" ? [] : [`${row.table_name}.${row.constraint_name}: expected CASCADE, got ${row.delete_action}`];
    }
    if (row.delete_action !== "SET NULL") {
      return [`${row.table_name}.${row.constraint_name}: expected SET NULL, got ${row.delete_action}`];
    }
    return row.delete_columns_nullable
      ? []
      : [`${row.table_name}.${row.constraint_name}: SET NULL columns must be nullable (${row.delete_column_names})`];
  });
}

const adminAuth: AuthContext = {
  user: {
    id: "u-admin",
    organizationId: "org-chargelab",
    name: "Admin",
    email: "admin@example.com",
    title: "Admin",
    isActive: true
  },
  organization: { id: "org-chargelab", name: "ChargeLab" },
  roles: [{ projectId: null, roleId: "admin" }],
  permissions: ["users:manage", "admin:access"]
};

const platformAdminAuth: AuthContext = {
  ...adminAuth,
  roles: [{ projectId: null, roleId: "platform-admin" }],
  permissions: [...adminAuth.permissions, "platform:access", "platform:schema-promote"]
};

async function insertDeletionFixture(db: Queryable) {
  await db.query("insert into organizations (id, name) values ('org-chargelab', 'ChargeLab')");
  await db.query(
    `
    insert into roles (id, name, level, permissions) values
      ('admin', 'Admin', 'platform', array['users:manage', 'admin:access']),
      ('platform-admin', 'Platform Admin', 'platform', array['users:manage', 'admin:access', 'platform:access']),
      ('hardware-user', 'Hardware User', 'platform', array['parameter:view']),
      ('hardware-committer', 'Hardware Committer', 'platform', array['parameter:view', 'parameter:review'])
    on conflict (id) do nothing
    `
  );
  await db.query(
    `
    insert into users (id, organization_id, name, email, title, is_active) values
      ('u-admin', 'org-chargelab', 'Admin', 'admin@example.com', 'Admin', true),
      ('u-target', 'org-chargelab', 'Target User', 'target@example.com', 'Engineer', true)
    `
  );
  await db.query(
    `insert into projects (id, organization_id, name, code, status)
     values ('project-delete', 'org-chargelab', 'Delete fixture', 'DELETE', 'initialized')`
  );
  await db.query(
    `insert into parameter_definitions (
       id, organization_id, name, description, explanation, config_format, module, default_range, unit, risk
     ) values (
       'definition-delete', 'org-chargelab', 'Delete parameter', 'Fixture', 'Fixture', 'dts', 'Fixture', '0-1', '', 'Low'
     )`
  );
  await db.query(
    `insert into project_parameter_values (
       id, organization_id, project_id, parameter_definition_id, current_value, recommended_value
     ) values (
       'value-delete', 'org-chargelab', 'project-delete', 'definition-delete', '0', '1'
     )`
  );
  await db.query(
    `insert into parameter_drafts (
       id, organization_id, project_id, project_parameter_value_id, user_id, target_value, reason
     ) values (
       'draft-target', 'org-chargelab', 'project-delete', 'value-delete', 'u-target', '1', 'Delete fixture'
     )`
  );
  await db.query(
    `insert into parameter_history_entries (
       id, organization_id, project_id, parameter_definition_id, project_parameter_value_id,
       version, value, changed_by_user_id
     ) values (
       'history-target', 'org-chargelab', 'project-delete', 'definition-delete', 'value-delete',
       1, '0', 'u-target'
     )`
  );
  await db.query(
    `insert into project_parameter_files (
       id, organization_id, project_id, file_name, format
     ) values (
       'file-target', 'org-chargelab', 'project-delete', 'delete.dts', 'dts'
     )`
  );
  await db.query(
    `insert into project_parameter_file_versions (
       id, file_id, version_number, storage_key, checksum, size_bytes, parsed_index, origin,
       created_by_user_id
     ) values (
       'file-version-target', 'file-target', 1, 'delete/file.dts', 'delete-checksum', 1, '{}',
       'upload', 'u-target'
     )`
  );
  await db.query(
    `insert into debugging_devices (id, organization_id, name, transport, status, firmware)
     values ('device-delete', 'org-chargelab', 'Delete device', 'simulator', 'online', 'test')`
  );
  await db.query(
    `insert into debugging_targets (id, organization_id, device_id, target_ref, label, status)
     values ('target-delete', 'org-chargelab', 'device-delete', 'simulator://delete', 'Delete target', 'detected')`
  );
  await db.query(
    `insert into debugging_sessions (id, organization_id, device_id, target_id, actor_user_id, status)
     values ('debug-session-target', 'org-chargelab', 'device-delete', 'target-delete', 'u-admin', 'active')`
  );
  await db.query(
    `insert into debug_device_leases (
       organization_id, device_id, session_id, lease_owner_user_id, expires_at
     ) values (
       'org-chargelab', 'device-delete', 'debug-session-target', 'u-target', now() + interval '1 hour'
     )`
  );
  await db.query(
    `
    insert into user_role_bindings (id, user_id, organization_id, project_id, role_id) values
      ('urb-admin', 'u-admin', 'org-chargelab', null, 'admin'),
      ('urb-target', 'u-target', 'org-chargelab', null, 'hardware-user')
    `
  );
  await db.query(
    `insert into user_password_credentials (user_id, password_hash, username)
     values ('u-target', 'scrypt$redacted$hash', 'target.user')`
  );
  await db.query(
    `insert into auth_sessions (id, user_id, organization_id, token_hash, expires_at)
     values ('session-target', 'u-target', 'org-chargelab', 'token-hash-target', now() + interval '1 day')`
  );
  await db.query(
    `
    insert into local_registration_role_requests (
      id, organization_id, user_id, current_role_id, requested_role_id, status
    ) values (
      'registration-target', 'org-chargelab', 'u-target', 'hardware-user', 'hardware-committer', 'pending'
    )
    `
  );
  await db.query(
    `
    insert into user_notifications (
      id, organization_id, recipient_user_id, category, title, body
    ) values (
      '00000000-0000-4000-8000-000000000001', 'org-chargelab', 'u-target', 'test', 'Target notice', 'Target body'
    )
    `
  );
  await db.query(
    `
    insert into audit_events (
      id, organization_id, actor_user_id, actor_type, app, kind, action, severity,
      target_type, target_id, metadata, trace_id
    ) values (
      'audit-target-history', 'org-chargelab', 'u-target', 'user', 'parameters',
      'parameter-update', 'update', 'Medium', 'parameter', 'parameter-1', '{}', 'historical-request'
    )
    `
  );
  await db.query(
    `insert into project_parameter_initialization_drafts (
       id, organization_id, project_id, project_name, project_code, owner_user_id,
       source_project_ids, primary_source_project_id, supplement_source_project_ids,
       selected_module_ids, selected_risks, selected_source_binding_ids, binding_snapshots,
       empty_library, notes, created_by_user_id
     ) values (
       'initialization-target', 'org-chargelab', 'project-delete', 'Delete fixture', 'DELETE', 'u-target',
       '[]', null, '[]', '[]', '[]', '[]', '[]', true, '', 'u-target'
     )`
  );
  await db.query(
    `insert into project_parameter_initialization_reviews (
       id, organization_id, project_id, draft_id, status, submitted_by_user_id, reviewed_by_user_id
     ) values (
       'initialization-review-target', 'org-chargelab', 'project-delete', 'initialization-target',
       'retired', 'u-target', 'u-target'
     )`
  );
  await db.query(
    `insert into knowledge_entries (
       id, organization_id, title, content_form, status, source_type, created_by_user_id
     ) values (
       '00000000-0000-4000-8000-000000000011', 'org-chargelab', 'Retained knowledge',
       'markdown', 'published', 'human', 'u-target'
     )`
  );
  await db.query(
    `insert into knowledge_revisions (
       id, entry_id, organization_id, revision_number, title, content_markdown, author_user_id
     ) values (
       '00000000-0000-4000-8000-000000000012', '00000000-0000-4000-8000-000000000011',
       'org-chargelab', 1, 'Retained knowledge', '# retained', 'u-target'
     )`
  );
  await db.query(
    `update knowledge_entries
     set head_revision_id = '00000000-0000-4000-8000-000000000012', head_revision_number = 1
     where id = '00000000-0000-4000-8000-000000000011'`
  );
}

describe.skipIf(!databaseAvailable)("user account deletion PostgreSQL contract", () => {
  let db: InMemoryTestDatabase;

  beforeEach(async () => {
    db = await createInMemoryTestDatabase();
  });

  afterEach(async () => {
    await db.rollback();
  });

  it("gives every users foreign key an explicit cascade or nullable history policy", async () => {
    const result = await db.query<UserForeignKeyRow>(userForeignKeyPolicyQuery);

    expect(result.rows.length).toBeGreaterThan(0);
    expect(userForeignKeyPolicyViolations(result.rows)).toEqual([]);
  });

  it("checks only selected SET NULL columns and rejects a required selected column", async () => {
    await db.query(`
      create table users_fk_subset_valid (
        user_id text,
        organization_id text not null,
        constraint users_fk_subset_valid_fk
          foreign key (user_id, organization_id) references users (id, organization_id)
          on delete set null (user_id)
      )
    `);
    await db.query(`
      create table users_fk_subset_invalid (
        user_id text,
        organization_id text not null,
        constraint users_fk_subset_invalid_fk
          foreign key (user_id, organization_id) references users (id, organization_id)
          on delete set null (organization_id)
      )
    `);
    await db.query(`
      create table users_fk_subset_no_policy (
        user_id text references users(id)
      )
    `);

    const result = await db.query<UserForeignKeyRow>(userForeignKeyPolicyQuery);
    const probeRows = result.rows.filter((row) => row.table_name.startsWith("users_fk_subset_"));
    expect(probeRows).toHaveLength(3);
    expect(userForeignKeyPolicyViolations(probeRows.filter((row) => row.table_name === "users_fk_subset_valid"))).toEqual([]);
    expect(userForeignKeyPolicyViolations(probeRows.filter((row) => row.table_name === "users_fk_subset_invalid"))).toEqual([
      "users_fk_subset_invalid.users_fk_subset_invalid_fk: SET NULL columns must be nullable (organization_id)"
    ]);
    expect(userForeignKeyPolicyViolations(probeRows.filter((row) => row.table_name === "users_fk_subset_no_policy"))).toEqual([
      "users_fk_subset_no_policy.users_fk_subset_no_policy_user_id_fkey: expected SET NULL, got NO ACTION"
    ]);
  });

  it("deletes account-owned rows while retaining historical names and writes a non-PII deletion audit", async () => {
    await insertDeletionFixture(db);

    await expect(deleteUser(db, adminAuth, "u-target", { requestId: "delete-request" })).resolves.toBeUndefined();

    const deletedUser = await db.query("select id from users where id = 'u-target'");
    expect(deletedUser.rows).toEqual([]);

    for (const table of [
      "auth_sessions",
      "debug_device_leases",
      "local_registration_role_requests",
      "parameter_drafts",
      "user_notifications",
      "user_password_credentials",
      "user_oidc_identities",
      "user_role_bindings"
    ]) {
      const accountRows = await db.query(`select * from ${table} where ${
        table === "user_notifications"
          ? "recipient_user_id"
          : table === "debug_device_leases"
            ? "lease_owner_user_id"
            : "user_id"
      } = 'u-target'`);
      expect(accountRows.rows, table).toEqual([]);
    }

    const retainedHistory = await db.query<{ actor_user_id: string | null }>(
      "select actor_user_id from audit_events where id = 'audit-target-history'"
    );
    expect(retainedHistory.rows).toEqual([{ actor_user_id: null }]);

    const retainedKnowledge = await getEntryById(
      db,
      adminAuth,
      "00000000-0000-4000-8000-000000000011"
    );
    expect(retainedKnowledge?.createdByUserId).toBeNull();
    await expect(
      listRevisions(db, adminAuth, "00000000-0000-4000-8000-000000000011")
    ).resolves.toMatchObject([{ authorUserId: null }]);

    const retainedInitialization = await db.query(`select owner_user_id, created_by_user_id from project_parameter_initialization_drafts
      where organization_id='org-chargelab' and project_id='project-delete'`);
    expect(retainedInitialization.rows).toEqual([{ owner_user_id: null, created_by_user_id: null }]);
    expect((await db.query(`select submitted_by_user_id, reviewed_by_user_id from project_parameter_initialization_reviews
      where organization_id='org-chargelab' and project_id='project-delete'`)).rows)
      .toEqual([{ submitted_by_user_id: null, reviewed_by_user_id: null }]);

    await expect(
      listParameterHistory(db, {
        organizationId: "org-chargelab",
        parameterId: "value-delete"
      })
    ).resolves.toMatchObject([{ changedBy: "Target User" }]);
    await expect(listFileVersions(db, { fileId: "file-target" })).resolves.toMatchObject([
      { createdByUserId: null, createdByDisplayName: "Target User" }
    ]);

    const deletionAudit = await db.query<{
      actor_user_id: string | null;
      kind: string;
      action: string;
      target_id: string | null;
      metadata: Record<string, unknown>;
      trace_id: string;
    }>(
      `
      select actor_user_id, kind, action, target_id, metadata, trace_id
      from audit_events
      where kind = 'user-delete' and target_id = 'u-target'
      `
    );
    expect(deletionAudit.rows).toEqual([
      {
        actor_user_id: "u-admin",
        kind: "user-delete",
        action: "delete",
        target_id: "u-target",
        metadata: { initiator: "user", isActive: true, roles: [{ projectId: null, roleId: "hardware-user" }] },
        trace_id: "delete-request"
      }
    ]);
    expect(JSON.stringify(deletionAudit.rows)).not.toContain("Target User");
    expect(JSON.stringify(deletionAudit.rows)).not.toContain("target.user");
    expect(JSON.stringify(deletionAudit.rows)).not.toContain("target@example.com");
  });

  it("retains unfinished Agent drafts for explicit handover without installing retained-principal state", async () => {
    await insertDeletionFixture(db);
    await db.query(
      `update parameter_drafts
       set initiator_type = 'agent',
           initiator_session_id = 'draft-delete-session',
           initiator_tool_call_id = 'draft-delete-tool',
           initiator_approval_id = 'draft-delete-approval',
           initiator_system_kind = null,
           initiator_system_name = null
       where id = 'draft-target'`
    );

    const beforeDeletion = await db.query(
      "select id from parameter_drafts where id = 'draft-target' and user_id = 'u-target'"
    );
    expect(beforeDeletion.rows).toEqual([{ id: "draft-target" }]);

    await expect(
      deleteUser(db, adminAuth, "u-target", { requestId: "draft-cascade-delete" })
    ).resolves.toBeUndefined();

    const afterDeletion = await db.query("select id,user_id,historical_attribution from parameter_drafts where id = 'draft-target'");
    expect(afterDeletion.rows).toEqual([expect.objectContaining({ id: "draft-target", user_id: null, historical_attribution: expect.objectContaining({ actors: { user_id: expect.objectContaining({ id: "u-target", name: "Target User" }) } }) })]);

    const markerColumns = await db.query(
      `select column_name
       from information_schema.columns
       where table_schema = 'public'
         and table_name = 'parameter_drafts'
         and column_name = 'initiator_principal_deleted'`
    );
    expect(markerColumns.rows).toEqual([]);

    const markerTriggers = await db.query<{ trigger_definition: string }>(
      `select pg_get_triggerdef(trigger_row.oid) as trigger_definition
       from pg_trigger trigger_row
       join pg_class table_row on table_row.oid = trigger_row.tgrelid
       join pg_namespace schema_row on schema_row.oid = table_row.relnamespace
       where schema_row.nspname = 'public'
         and table_row.relname = 'parameter_drafts'
         and not trigger_row.tgisinternal
         and pg_get_triggerdef(trigger_row.oid) like '%initiator_principal_deleted%'`
    );
    expect(markerTriggers.rows).toEqual([]);
  });

  it("retains Agent provenance when its accountable principal is deleted", async () => {
    await insertDeletionFixture(db);
    await db.query(
      `update parameter_history_entries
       set initiator_type = 'agent',
           initiator_session_id = 'delete-agent-session',
           initiator_tool_call_id = 'delete-agent-tool',
           initiator_approval_id = 'delete-agent-approval',
           initiator_system_kind = null,
           initiator_system_name = null
       where id = 'history-target'`,
    );

    await expect(
      deleteUser(db, adminAuth, "u-target", { requestId: "delete-agent-request" })
    ).resolves.toBeUndefined();

    const retained = await db.query<{
      changed_by_user_id: string | null;
      initiator_type: string;
      initiator_principal_deleted: boolean;
      initiator_session_id: string | null;
      initiator_tool_call_id: string | null;
      initiator_approval_id: string | null;
    }>(
      `select changed_by_user_id, initiator_type, initiator_principal_deleted,
              initiator_session_id, initiator_tool_call_id, initiator_approval_id
       from parameter_history_entries
       where id = 'history-target'`
    );
    expect(retained.rows).toEqual([
      {
        changed_by_user_id: null,
        initiator_type: "agent",
        initiator_principal_deleted: true,
        initiator_session_id: "delete-agent-session",
        initiator_tool_call_id: "delete-agent-tool",
        initiator_approval_id: "delete-agent-approval"
      }
    ]);
  });

  it("does not retain a deleted Agent principal user id", async () => {
    await insertDeletionFixture(db);
    await db.query(
      `update parameter_history_entries
       set initiator_type = 'agent',
           initiator_session_id = 'identity-free-session',
           initiator_tool_call_id = 'identity-free-tool',
           initiator_approval_id = 'identity-free-approval',
           initiator_system_kind = null,
           initiator_system_name = null
       where id = 'history-target'`
    );

    await expect(
      deleteUser(db, adminAuth, "u-target", { requestId: "identity-free-delete" })
    ).resolves.toBeUndefined();

    const tombstoneTables = await db.query(
      `select table_name
       from information_schema.tables
       where table_schema = 'public'
         and table_name = 'parameter_execution_principal_tombstones'`
    );
    expect(tombstoneTables.rows).toEqual([]);

    const rawIdColumns = await db.query(
      `select table_name, column_name
       from information_schema.columns
       where table_schema = 'public'
         and column_name = 'initiator_principal_user_id'`
    );
    expect(rawIdColumns.rows).toEqual([]);

    const markerColumns = await db.query(
      `select table_name, column_name
       from information_schema.columns
       where table_schema = 'public'
         and column_name = 'initiator_principal_deleted'`
    );
    expect(markerColumns.rows.length).toBeGreaterThan(0);

    const retained = await db.query<{
      changed_by_user_id: string | null;
      initiator_type: string;
      initiator_principal_deleted: boolean;
      initiator_session_id: string | null;
      initiator_tool_call_id: string | null;
      initiator_approval_id: string | null;
    }>(
      `select changed_by_user_id, initiator_type, initiator_principal_deleted,
              initiator_session_id, initiator_tool_call_id, initiator_approval_id
       from parameter_history_entries
       where id = 'history-target'`
    );
    expect(retained.rows).toEqual([
      {
        changed_by_user_id: null,
        initiator_type: "agent",
        initiator_principal_deleted: true,
        initiator_session_id: "identity-free-session",
        initiator_tool_call_id: "identity-free-tool",
        initiator_approval_id: "identity-free-approval"
      }
    ]);
  });

  it("retains Agent provenance across every governed retained row on deletion", async () => {
    await insertDeletionFixture(db);
    await db.query(
      `insert into project_parameter_file_candidates (
         id, organization_id, project_id, file_name, format, status, created_by_user_id,
         initiator_type, initiator_session_id, initiator_tool_call_id, initiator_approval_id
       ) values (
         'candidate-delete-agent', 'org-chargelab', 'project-delete', 'delete-agent.dts', 'dts', 'ready', 'u-target',
         'agent', 'delete-agent-session', 'delete-agent-tool', 'delete-agent-approval'
       )`
    );
    await db.query(
      `insert into dts_config_set (id, organization_id, project_id, name, description)
       values ('config-set-delete-agent', 'org-chargelab', 'project-delete', 'agent-delete', 'Deletion fixture')`
    );
    await db.query(
      `insert into dts_config_revisions (
         id, organization_id, project_id, config_set_id, revision_number, status, created_by_user_id,
         initiator_type, initiator_session_id, initiator_tool_call_id, initiator_approval_id
       ) values (
         'config-revision-delete-agent', 'org-chargelab', 'project-delete', 'config-set-delete-agent', 1,
         'draft', 'u-target', 'agent', 'delete-agent-session', 'delete-agent-tool', 'delete-agent-approval'
       )`
    );
    await db.query(
      `insert into parameter_submission_rounds (
         id, organization_id, project_id, submitter_user_id, status, summary,
         initiator_type, initiator_session_id, initiator_tool_call_id, initiator_approval_id
       ) values (
         'round-delete-agent', 'org-chargelab', 'project-delete', 'u-target', 'submitted', 'Deletion fixture',
         'agent', 'delete-agent-session', 'delete-agent-tool', 'delete-agent-approval'
       )`
    );
    await db.query(
      `insert into parameter_change_requests (
         id, organization_id, submission_round_id, project_id, project_parameter_value_id,
         parameter_definition_id, base_version, current_value, target_value, status, submitter_user_id,
         initiator_type, initiator_session_id, initiator_tool_call_id, initiator_approval_id
       ) values (
         'request-delete-agent', 'org-chargelab', 'round-delete-agent', 'project-delete', 'value-delete',
         'definition-delete', 1, '0', '1', 'submitted', 'u-target',
         'agent', 'delete-agent-session', 'delete-agent-tool', 'delete-agent-approval'
       )`
    );
    await db.query(
      `insert into parameter_review_decisions (
         id, organization_id, request_id, reviewer_user_id, decision, from_status, to_status,
         initiator_type, initiator_session_id, initiator_tool_call_id, initiator_approval_id
       ) values (
         'decision-delete-agent', 'org-chargelab', 'request-delete-agent', 'u-target', 'advance',
         'submitted', 'hardware_review', 'agent', 'delete-agent-session', 'delete-agent-tool', 'delete-agent-approval'
       )`
    );
    await db.query(
      `update project_parameter_values
       set updated_by_user_id = 'u-target', initiator_type = 'agent',
           initiator_session_id = 'delete-agent-session', initiator_tool_call_id = 'delete-agent-tool',
           initiator_approval_id = 'delete-agent-approval', initiator_system_kind = null,
           initiator_system_name = null
       where id = 'value-delete'`
    );
    await db.query(
      `update parameter_history_entries
       set changed_by_user_id = 'u-target', initiator_type = 'agent',
           initiator_session_id = 'delete-agent-session', initiator_tool_call_id = 'delete-agent-tool',
           initiator_approval_id = 'delete-agent-approval', initiator_system_kind = null,
           initiator_system_name = null
       where id = 'history-target'`
    );
    await db.query(
      `update project_parameter_file_versions
       set created_by_user_id = 'u-target', initiator_type = 'agent',
           initiator_session_id = 'delete-agent-session', initiator_tool_call_id = 'delete-agent-tool',
           initiator_approval_id = 'delete-agent-approval', initiator_system_kind = null,
           initiator_system_name = null
       where id = 'file-version-target'`
    );

    await expect(
      deleteUser(db, adminAuth, "u-target", { requestId: "delete-agent-matrix-request" })
    ).resolves.toBeUndefined();

    const retained = await db.query<{
      table_name: string;
      row_id: string;
      user_id: string | null;
      initiator_type: string;
      initiator_principal_deleted: boolean;
      initiator_session_id: string | null;
      initiator_tool_call_id: string | null;
      initiator_approval_id: string | null;
    }>(
      `select 'history' as table_name, id as row_id, changed_by_user_id as user_id,
              initiator_type, initiator_principal_deleted, initiator_session_id,
              initiator_tool_call_id, initiator_approval_id
         from parameter_history_entries where id = 'history-target'
       union all
       select 'value', id, updated_by_user_id, initiator_type, initiator_principal_deleted,
              initiator_session_id, initiator_tool_call_id, initiator_approval_id
         from project_parameter_values where id = 'value-delete'
       union all
       select 'file-version', id, created_by_user_id, initiator_type, initiator_principal_deleted,
              initiator_session_id, initiator_tool_call_id, initiator_approval_id
         from project_parameter_file_versions where id = 'file-version-target'
       union all
       select 'candidate', id, created_by_user_id, initiator_type, initiator_principal_deleted,
              initiator_session_id, initiator_tool_call_id, initiator_approval_id
         from project_parameter_file_candidates where id = 'candidate-delete-agent'
       union all
       select 'config-revision', id, created_by_user_id, initiator_type, initiator_principal_deleted,
              initiator_session_id, initiator_tool_call_id, initiator_approval_id
         from dts_config_revisions where id = 'config-revision-delete-agent'
       union all
       select 'submission-round', id, submitter_user_id, initiator_type, initiator_principal_deleted,
              initiator_session_id, initiator_tool_call_id, initiator_approval_id
         from parameter_submission_rounds where id = 'round-delete-agent'
       union all
       select 'change-request', id, submitter_user_id, initiator_type, initiator_principal_deleted,
              initiator_session_id, initiator_tool_call_id, initiator_approval_id
         from parameter_change_requests where id = 'request-delete-agent'
       union all
       select 'review-decision', id, reviewer_user_id, initiator_type, initiator_principal_deleted,
              initiator_session_id, initiator_tool_call_id, initiator_approval_id
         from parameter_review_decisions where id = 'decision-delete-agent'
       order by table_name`
    );
    expect(retained.rows).toHaveLength(8);
    for (const row of retained.rows) {
      expect(row.user_id, row.table_name).toBeNull();
      expect(row.initiator_type, row.table_name).toBe("agent");
      expect(row.initiator_principal_deleted, row.table_name).toBe(true);
      expect(row.initiator_session_id, row.table_name).toBe("delete-agent-session");
      expect(row.initiator_tool_call_id, row.table_name).toBe("delete-agent-tool");
      expect(row.initiator_approval_id, row.table_name).toBe("delete-agent-approval");
    }

    const rawIdColumns = await db.query(
      `select table_name, column_name
       from information_schema.columns
       where table_schema = 'public'
         and column_name = 'initiator_principal_user_id'`
    );
    expect(rawIdColumns.rows).toEqual([]);
    const tombstoneTables = await db.query(
      `select table_name
       from information_schema.tables
       where table_schema = 'public'
         and table_name = 'parameter_execution_principal_tombstones'`
    );
    expect(tombstoneTables.rows).toEqual([]);
  });

  it("keeps deleted Agent marker server-owned and immutable", async () => {
    await insertDeletionFixture(db);
    await db.query(
      `update project_parameter_file_versions
       set initiator_type = 'agent',
           initiator_session_id = 'scope-session',
           initiator_tool_call_id = 'scope-tool',
           initiator_approval_id = 'scope-approval',
           initiator_system_kind = null,
           initiator_system_name = null
       where id = 'file-version-target'`
    );
    await db.query(
      `update parameter_history_entries
       set initiator_type = 'agent',
           initiator_session_id = 'scope-history-session',
           initiator_tool_call_id = 'scope-history-tool',
           initiator_approval_id = 'scope-history-approval',
           initiator_system_kind = null,
           initiator_system_name = null
       where id = 'history-target'`
    );
    await expect(
      db.transaction((tx) => tx.query(
        `insert into parameter_history_entries (
           id, organization_id, project_id, parameter_definition_id,
           project_parameter_value_id, version, value, changed_by_user_id,
           initiator_type, initiator_principal_deleted, initiator_session_id,
           initiator_tool_call_id, initiator_approval_id
         ) values (
           'history-direct-deleted-agent', 'org-chargelab', 'project-delete',
           'definition-delete', 'value-delete', 2, '1', null, 'agent', true,
           'direct-history-session', 'direct-history-tool', 'direct-history-approval'
         )`
      ))
    ).rejects.toMatchObject({ code: "23514" });

    await expect(
      db.transaction((tx) => tx.query(
        `update parameter_history_entries
         set initiator_principal_deleted = true
         where id = 'history-target'`
      ))
    ).rejects.toMatchObject({ code: "23514" });

    await expect(
      deleteUser(db, adminAuth, "u-target", { requestId: "marker-delete-request" })
    ).resolves.toBeUndefined();

    await expect(
      db.transaction((tx) => tx.query(
        `update parameter_history_entries
         set initiator_principal_deleted = false
         where id = 'history-target'`
      ))
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      db.transaction((tx) => tx.query(
        `update parameter_history_entries
         set initiator_type = 'user', changed_by_user_id = 'u-admin'
         where id = 'history-target'`
      ))
    ).rejects.toMatchObject({ code: "23514" });

    const retained = await db.query<{
      changed_by_user_id: string | null;
      initiator_type: string;
      initiator_principal_deleted: boolean;
      initiator_session_id: string | null;
      initiator_tool_call_id: string | null;
      initiator_approval_id: string | null;
    }>(
      `select changed_by_user_id, initiator_type, initiator_principal_deleted,
              initiator_session_id, initiator_tool_call_id, initiator_approval_id
       from parameter_history_entries
       where id = 'history-target'`
    );
    expect(retained.rows).toEqual([
      {
        changed_by_user_id: null,
        initiator_type: "agent",
        initiator_principal_deleted: true,
        initiator_session_id: "scope-history-session",
        initiator_tool_call_id: "scope-history-tool",
        initiator_approval_id: "scope-history-approval"
      }
    ]);
  });

  it("waits for a concurrent platform-admin grant and then refuses deletion", async () => {
    const ephemeral = await createEphemeralTestDatabase("userdel");
    const controlClient = new pg.Client({ connectionString: ephemeral.url });
    const grantClient = new pg.Client({ connectionString: ephemeral.url });
    const deleteClient = new pg.Client({ connectionString: ephemeral.url });
    let releaseGrantCommit: (() => void) | undefined;
    await Promise.all([controlClient.connect(), grantClient.connect(), deleteClient.connect()]);

    const databaseFor = (client: pg.Client): Database =>
      createDatabase({
        query: async (text, values = []) => {
          const result = await client.query(text, values);
          return { rows: result.rows, rowCount: result.rowCount };
        }
      });

    try {
      await insertDeletionFixture(databaseFor(controlClient));
      const grantDatabaseBase = databaseFor(grantClient);
      const grantCommitReleased = new Promise<void>((resolve) => { releaseGrantCommit = resolve; });
      let signalGrantApplied!: () => void;
      const grantApplied = new Promise<void>((resolve) => { signalGrantApplied = resolve; });
      let grantPaused = false;
      const grantDatabase: Database = {
        query: grantDatabaseBase.query,
        transaction: (fn) => grantDatabaseBase.transaction((tx) =>
          fn({
            ...tx,
            query: async <Row,>(text: string, values: unknown[] = []) => {
              const result = await tx.query<Row>(text, values);
              if (!grantPaused && text.includes("insert into user_role_bindings")) {
                grantPaused = true;
                signalGrantApplied();
                await grantCommitReleased;
              }
              return result;
            }
          })
        )
      };
      const grantOutcome = replaceUserRoles(
        grantDatabase,
        platformAdminAuth,
        "u-target",
        { roles: [{ projectId: null, roleId: "platform-admin" }] },
        { requestId: "grant-race" }
      );
      await grantApplied;

      const deletePid = Number((await deleteClient.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0].pid);
      const deletionOutcome = deleteUser(databaseFor(deleteClient), adminAuth, "u-target", {
        requestId: "delete-race"
      }).then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error })
      );

      let deleteWaitedForLock = false;
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const activity = await controlClient.query<{ wait_event_type: string | null }>(
          "select wait_event_type from pg_stat_activity where pid = $1",
          [deletePid]
        );
        if (activity.rows[0]?.wait_event_type === "Lock") {
          deleteWaitedForLock = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(deleteWaitedForLock).toBe(true);

      releaseGrantCommit?.();
      await expect(grantOutcome).resolves.toMatchObject({
        id: "u-target",
        roles: [{ projectId: null, roleId: "platform-admin" }]
      });
      const outcome = await deletionOutcome;
      expect(outcome.ok).toBe(false);
      expect(outcome.ok ? "" : String(outcome.error)).toContain(
        "Only a platform super admin may delete a platform-admin user."
      );

      expect((await controlClient.query("select id from users where id = 'u-target'")).rows).toHaveLength(1);
      expect(
        (await controlClient.query(
          "select role_id from user_role_bindings where user_id = 'u-target' and role_id = 'platform-admin'"
        )).rows
      ).toEqual([{ role_id: "platform-admin" }]);
      expect(
        (await controlClient.query("select id from audit_events where kind = 'user-delete' and trace_id = 'delete-race'")).rows
      ).toEqual([]);
    } finally {
      releaseGrantCommit?.();
      await Promise.all([
        controlClient.end().catch(() => undefined),
        grantClient.end().catch(() => undefined),
        deleteClient.end().catch(() => undefined)
      ]);
      await ephemeral.drop();
    }
  });
});
