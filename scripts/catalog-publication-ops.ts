import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

import { runInspectCatalogPublicationBaseline } from "./inspect-catalog-publication-baseline";
import { prewarmCatalogCheckpoint } from "../server/modules/catalog-publication/runtime/prewarmCheckpoint";
import { readProjectDefinitionRevisionStatus } from "../server/modules/catalog-publication/runtime/projectDefinitionRevisionStatus";
import { withCatalogStageLogging } from "../server/observability/catalogPublicationStages";
import {
  adoptPreexistingCatalog,
  checkAdoptPreexistingCatalog,
  setPublicationFreeze,
  type AdoptPreexistingCatalogInput,
  type AdoptionEvidenceKind,
} from "../server/modules/catalog-publication/runtime/index";
import {
  publicationManagerDatabaseUrlReusesApiLogin,
  resolvePublicationManagerDatabaseUrl,
} from "../server/modules/catalog-publication/runtime/managerDatabaseUrl";
import {
  inspectLoginBoundary,
  provisionPublicationRuntimeLogins,
} from "../server/modules/catalog-publication/runtime/provisionRuntimeLogins";
import { writeRuntimeLoginSecrets } from "../server/modules/catalog-publication/runtime/runtimeLoginSecrets";
import {
  checkPublicationPolicyRevision,
  inspectPublicationPolicy,
  revisePublicationPolicy,
} from "../server/modules/catalog-publication/authorization/policy";
import {
  EPHEMERAL_POLICY_REVISION_CONFIRMATION,
  MANAGED_INSTANCE_POLICY_CONFIRMATION,
} from "../server/modules/catalog-publication/authorization/types";
import { createUserInvocation } from "../server/modules/auth/trustedInvocation";
import { getAuthContext } from "../server/modules/auth/repository";
import { createPostgresDatabase, getRootPostgresPool } from "../server/shared/database/client";
import { asQueryable } from "../server/modules/catalog-kernel/install/publicationActivation";
import { CATALOG_CAPABILITY_CONTRACT_REVISION } from "../server/modules/catalog-publication/builder/types";
import {
  CatalogReleaseDigest,
  CatalogReleaseId,
} from "../server/modules/parameter-catalog-contract/index";

const CATALOG_CAPABILITIES = [
  "catalog:author",
  "catalog:publish",
  "catalog:review-high-risk",
] as const;

export type CatalogPublicationOpsCommand =
  | { readonly name: "inspect" }
  | { readonly name: "prewarm-checkpoint" }
  | { readonly name: "project-revision-status"; readonly projectId: string }
  | {
      readonly name: "adopt";
      readonly mode: "check" | "execute";
      readonly expectedId: string;
      readonly expectedDigest: string;
      readonly bundlePath: string;
      readonly actor: string;
      readonly evidenceKind: AdoptionEvidenceKind;
      readonly verificationDigest: string;
      readonly dataMode: "fresh" | "populated" | "restored";
    }
  | {
      readonly name: "capabilities";
      readonly action: "grant" | "revoke" | "status";
      readonly userId: string;
      readonly organizationId: string;
      readonly capability: (typeof CATALOG_CAPABILITIES)[number];
    }
  | {
      readonly name: "policy";
      readonly action: "status" | "check" | "enable" | "disable";
      readonly target?: "enable" | "disable";
      readonly actor: string;
      readonly confirmation?: string;
      readonly expectedDatabaseOid?: string;
      readonly expectedCurrentId?: string;
      readonly expectedCurrentDigest?: string;
      readonly expectedPolicyRevision?: string;
      readonly expectedFrozen?: boolean;
      readonly expectedAdopted?: boolean;
      readonly lowRiskSingleActorPublish?: boolean;
    }
  | {
      readonly name: "freeze";
      readonly action: "status" | "set" | "clear";
      readonly actor: string;
    }
  | {
      readonly name: "provision-logins";
      readonly mode: "official" | "lab";
      readonly runToken?: string;
      readonly rotatePasswords: boolean;
      readonly credentialDir?: string;
    }
  | { readonly name: "inspect-login"; readonly which: "api" | "worker" | "manager" };

const usage = `Usage:
  npx tsx scripts/catalog-publication-ops.ts inspect
  npx tsx scripts/catalog-publication-ops.ts prewarm-checkpoint
  npx tsx scripts/catalog-publication-ops.ts project-revision-status --project-id <id>
  npx tsx scripts/catalog-publication-ops.ts adopt --check|--execute --expected-id <id> --expected-digest sha256:... --bundle <file> --actor <userId> --verification-digest sha256:... --data-mode fresh|populated|restored [--evidence-kind synthetic-fixture]
  npx tsx scripts/catalog-publication-ops.ts capabilities grant|revoke|status --user-id <id> --organization-id <id> --capability catalog:author|catalog:publish|catalog:review-high-risk
  npx tsx scripts/catalog-publication-ops.ts policy status
  npx tsx scripts/catalog-publication-ops.ts policy check enable|disable --actor <userId> --expected-database-oid <oid> --expected-id <crel> --expected-digest sha256:... --expected-policy-revision <n> --expected-frozen true|false --expected-adopted true|false [--low-risk-single-actor|--no-low-risk-single-actor]
  npx tsx scripts/catalog-publication-ops.ts policy enable|disable --actor <userId> --confirmation ephemeral-test-only [--low-risk-single-actor|--no-low-risk-single-actor]
  npx tsx scripts/catalog-publication-ops.ts policy enable|disable --actor <userId> --expected-database-oid <oid> --expected-id <crel> --expected-digest sha256:... --expected-policy-revision <n> --expected-frozen true|false --expected-adopted true|false [--low-risk-single-actor|--no-low-risk-single-actor]
  npx tsx scripts/catalog-publication-ops.ts freeze status|set|clear --actor <userId>
  npx tsx scripts/catalog-publication-ops.ts provision-logins [--mode official|lab] [--run-token TOKEN] [--rotate-passwords] [--credential-dir DIR]
  npx tsx scripts/catalog-publication-ops.ts inspect-login api|worker|manager

inspect reads CATALOG_BASELINE_READONLY_DATABASE_URL only.
project-revision-status reads one project's revision differences through DATABASE_URL.
policy status reads DATABASE_URL (API LOGIN SELECT on catalog_state). Do not use the NOINHERIT manager LOGIN for status.
adopt/freeze use the manager LOGIN. capabilities grant/revoke/status write public.roles via bootstrap.
policy revise uses bootstrap. Manager commands refuse DATABASE_URL reuse.
provision-logins uses WISEEFF_CATALOG_BOOTSTRAP_DATABASE_URL (superuser, one-shot).
Credentials are written to --credential-dir or WISEEFF_PUBLICATION_CREDENTIAL_DIR; stdout has no DSNs.
ephemeral policy enable requires an ephemeral database name and EPHEMERAL_POLICY_REVISION_CONFIRMATION.
managed-instance policy enable requires observed identity pins; it does not default-enable low-risk single-actor publish.
`;

const flag = (argv: string[], name: string): string | undefined => {
  const index = argv.indexOf(name);
  if (index < 0) return undefined;
  return argv[index + 1];
};

const has = (argv: string[], name: string): boolean => argv.includes(name);

const boolFlag = (argv: string[], name: string): boolean | undefined => {
  const raw = flag(argv, name);
  if (raw === undefined) return undefined;
  if (raw === "true") return true;
  if (raw === "false") return false;
  return undefined;
};

const parseLowRiskFlag = (argv: string[]): boolean | undefined => {
  if (has(argv, "--low-risk-single-actor") && has(argv, "--no-low-risk-single-actor")) {
    return undefined;
  }
  if (has(argv, "--low-risk-single-actor")) return true;
  if (has(argv, "--no-low-risk-single-actor")) return false;
  return undefined;
};

export const parseCatalogPublicationOpsArgv = (
  argv: string[],
): { ok: true; command: CatalogPublicationOpsCommand } | { ok: false; message: string } => {
  const [command, sub] = argv;
  if (!command || command === "--help" || command === "-h") {
    return { ok: false, message: usage };
  }
  if (command === "inspect") {
    return { ok: true, command: { name: "inspect" } };
  }
  if (command === "prewarm-checkpoint" && argv.length === 1) {
    return { ok: true, command: { name: "prewarm-checkpoint" } };
  }
  if (command === "project-revision-status") {
    const projectId = argv[2]?.trim();
    return argv.length === 3 && sub === "--project-id" && projectId && !projectId.startsWith("--")
      ? { ok: true, command: { name: "project-revision-status", projectId } }
      : { ok: false, message: usage };
  }
  if (command === "adopt") {
    const mode = has(argv, "--execute") ? "execute" : has(argv, "--check") ? "check" : undefined;
    const expectedId = flag(argv, "--expected-id");
    const expectedDigest = flag(argv, "--expected-digest");
    const bundlePath = flag(argv, "--bundle");
    const actor = flag(argv, "--actor");
    const verificationDigest = flag(argv, "--verification-digest");
    const dataMode = flag(argv, "--data-mode") as "fresh" | "populated" | "restored" | undefined;
    const evidenceKind = (flag(argv, "--evidence-kind") ?? "synthetic-fixture") as AdoptionEvidenceKind;
    if (!mode || !expectedId || !expectedDigest || !bundlePath || !actor || !verificationDigest || !dataMode) {
      return { ok: false, message: usage };
    }
    if (dataMode !== "fresh" && dataMode !== "populated" && dataMode !== "restored") {
      return { ok: false, message: "adopt --data-mode must be fresh, populated, or restored" };
    }
    if (evidenceKind !== "synthetic-fixture" && evidenceKind !== "target-host") {
      return { ok: false, message: "adopt --evidence-kind must be synthetic-fixture or target-host" };
    }
    return {
      ok: true,
      command: {
        name: "adopt",
        mode,
        expectedId,
        expectedDigest,
        bundlePath,
        actor,
        evidenceKind,
        verificationDigest,
        dataMode,
      },
    };
  }
  if (command === "capabilities") {
    if (sub !== "grant" && sub !== "revoke" && sub !== "status") {
      return { ok: false, message: usage };
    }
    const userId = flag(argv, "--user-id");
    const organizationId = flag(argv, "--organization-id");
    const capability = flag(argv, "--capability") as (typeof CATALOG_CAPABILITIES)[number] | undefined;
    if (!userId || !organizationId || !capability || !CATALOG_CAPABILITIES.includes(capability)) {
      return { ok: false, message: usage };
    }
    return { ok: true, command: { name: "capabilities", action: sub, userId, organizationId, capability } };
  }
  if (command === "policy") {
    if (sub !== "status" && sub !== "check" && sub !== "enable" && sub !== "disable") {
      return { ok: false, message: usage };
    }
    const actor = flag(argv, "--actor") ?? "";
    if (sub !== "status" && !actor) {
      return { ok: false, message: "policy check/enable/disable requires --actor" };
    }
    const target =
      sub === "check"
        ? argv[2] === "enable" || argv[2] === "disable"
          ? argv[2]
          : undefined
        : sub === "enable" || sub === "disable"
          ? sub
          : undefined;
    if (sub === "check" && target === undefined) {
      return { ok: false, message: "policy check requires enable or disable" };
    }
    const expectedFrozen = boolFlag(argv, "--expected-frozen");
    const expectedAdopted = boolFlag(argv, "--expected-adopted");
    if (
      (flag(argv, "--expected-frozen") !== undefined && expectedFrozen === undefined) ||
      (flag(argv, "--expected-adopted") !== undefined && expectedAdopted === undefined)
    ) {
      return { ok: false, message: "--expected-frozen and --expected-adopted must be true or false" };
    }
    if (has(argv, "--low-risk-single-actor") && has(argv, "--no-low-risk-single-actor")) {
      return { ok: false, message: "low-risk single-actor flags are mutually exclusive" };
    }
    return {
      ok: true,
      command: {
        name: "policy",
        action: sub,
        target,
        actor,
        confirmation: flag(argv, "--confirmation"),
        expectedDatabaseOid: flag(argv, "--expected-database-oid"),
        expectedCurrentId: flag(argv, "--expected-id"),
        expectedCurrentDigest: flag(argv, "--expected-digest"),
        expectedPolicyRevision: flag(argv, "--expected-policy-revision"),
        expectedFrozen,
        expectedAdopted,
        lowRiskSingleActorPublish: parseLowRiskFlag(argv),
      },
    };
  }
  if (command === "freeze") {
    if (sub !== "status" && sub !== "set" && sub !== "clear") {
      return { ok: false, message: usage };
    }
    const actor = flag(argv, "--actor") ?? process.env.WISEEFF_UPGRADE_ACTOR_PRINCIPAL_ID ?? "";
    if (sub !== "status" && !actor) {
      return { ok: false, message: "freeze set/clear requires --actor or WISEEFF_UPGRADE_ACTOR_PRINCIPAL_ID" };
    }
    return { ok: true, command: { name: "freeze", action: sub, actor } };
  }
  if (command === "provision-logins") {
    const mode = (flag(argv, "--mode") ?? "official") as "official" | "lab";
    if (mode !== "official" && mode !== "lab") {
      return { ok: false, message: usage };
    }
    return {
      ok: true,
      command: {
        name: "provision-logins",
        mode,
        runToken: flag(argv, "--run-token"),
        rotatePasswords: has(argv, "--rotate-passwords"),
        credentialDir: flag(argv, "--credential-dir") ?? process.env.WISEEFF_PUBLICATION_CREDENTIAL_DIR,
      },
    };
  }
  if (command === "inspect-login") {
    if (sub !== "api" && sub !== "worker" && sub !== "manager") {
      return { ok: false, message: usage };
    }
    return { ok: true, command: { name: "inspect-login", which: sub } };
  }
  return { ok: false, message: usage };
};

/** API LOGIN has SELECT on catalog_state; manager LOGIN is NOINHERIT and does not. */
export const resolvePolicyStatusDatabaseUrl = (
  env: NodeJS.ProcessEnv,
): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly message: string } => {
  const api = env.DATABASE_URL?.trim();
  if (api) {
    return { ok: true, url: api };
  }
  const bootstrap = env.WISEEFF_CATALOG_BOOTSTRAP_DATABASE_URL?.trim();
  if (bootstrap) {
    return { ok: true, url: bootstrap };
  }
  return {
    ok: false,
    message:
      "DATABASE_URL is required for policy status; the manager LOGIN cannot SELECT catalog_state",
  };
};

const managerPool = (): pg.Pool => {
  if (process.env.WISEEFF_API_PROCESS === "1") {
    throw new Error("catalog-publication-ops adopt/freeze must not run inside the API process identity");
  }
  const resolved = resolvePublicationManagerDatabaseUrl(process.env);
  if (!resolved.ok) {
    throw new Error(resolved.error.message);
  }
  return new pg.Pool({ connectionString: resolved.url });
};

const roleIdFor = (capability: string): string => `catalog-capability-${capability.replace(/:/g, "-")}`;

const adoptInput = (command: Extract<CatalogPublicationOpsCommand, { name: "adopt" }>): AdoptPreexistingCatalogInput => {
  const sourceBytes = Buffer.from(readFileSync(command.bundlePath, "utf8"), "utf8");
  return {
    expectedCurrent: {
      id: CatalogReleaseId(command.expectedId),
      digest: CatalogReleaseDigest(command.expectedDigest),
    },
    actorPrincipalId: command.actor,
    sourceBytes,
    artifactDigest: CatalogReleaseDigest(command.expectedDigest),
    evidenceKind: command.evidenceKind,
    adoptionEvidence: {
      source_bundle_digest: command.expectedDigest,
      verification_digest: command.verificationDigest,
      data_mode: command.dataMode,
      collected_at: new Date().toISOString(),
      approved_by: command.actor,
    },
  };
};

export const runCatalogPublicationOps = async (
  command: CatalogPublicationOpsCommand,
): Promise<{ readonly exitCode: number; readonly payload: unknown }> => {
  if (command.name === "inspect") {
    const result = await runInspectCatalogPublicationBaseline();
    if (!result.ok) {
      return { exitCode: result.error.kind === "usage" ? 2 : 1, payload: result.error };
    }
    return { exitCode: 0, payload: result.evidence };
  }

  if (command.name === "prewarm-checkpoint") {
    const pool = managerPool();
    try {
      const result = await withCatalogStageLogging({ requestId: randomUUID() }, () => prewarmCatalogCheckpoint(pool),
        fields => { process.stderr.write(JSON.stringify(fields) + "\n"); });
      return { exitCode: result.status === "current-pins-changed" ? 1 : 0, payload: result };
    } finally {
      await pool.end();
    }
  }
  if (command.name === "project-revision-status") {
    const url = process.env.DATABASE_URL?.trim();
    if (!url) return { exitCode: 2, payload: { message: "DATABASE_URL is required for project-revision-status" } };
    const db = createPostgresDatabase(url);
    try {
      const report = await readProjectDefinitionRevisionStatus(db, command.projectId);
      return report ? { exitCode: 0, payload: report } : { exitCode: 1, payload: { message: "Project not found" } };
    } finally {
      await db.close();
    }
  }
  if (command.name === "adopt") {
    const pool = managerPool();
    try {
      const input = adoptInput(command);
      if (command.mode === "check") {
        const checked = await checkAdoptPreexistingCatalog(pool, input);
        return { exitCode: checked.ok ? 0 : 1, payload: checked };
      }
      const executed = await adoptPreexistingCatalog(pool, input);
      return { exitCode: executed.ok ? 0 : 1, payload: executed };
    } finally {
      await pool.end();
    }
  }

  if (command.name === "capabilities") {
    const bootstrap = process.env.WISEEFF_CATALOG_BOOTSTRAP_DATABASE_URL?.trim();
    if (!bootstrap) {
      return {
        exitCode: 2,
        payload: {
          message:
            "WISEEFF_CATALOG_BOOTSTRAP_DATABASE_URL is required for capabilities grant/revoke/status; the manager LOGIN cannot write public.roles",
        },
      };
    }
    const pool = new pg.Pool({ connectionString: bootstrap });
    const client = await pool.connect();
    try {
      const roleId = roleIdFor(command.capability);
      if (command.action === "status") {
        const bound = await client.query<{ role_id: string }>(
          `select role_id from user_role_bindings
            where user_id = $1 and organization_id = $2 and role_id = $3`,
          [command.userId, command.organizationId, roleId],
        );
        return {
          exitCode: 0,
          payload: { granted: bound.rows.length > 0, userId: command.userId, capability: command.capability },
        };
      }
      if (command.action === "grant") {
        await client.query("begin");
        await client.query(
          `insert into roles (id, name, level, permissions)
           values ($1, $2, 'user', $3::text[])
           on conflict (id) do update set permissions = excluded.permissions`,
          [roleId, `Catalog ${command.capability}`, [command.capability, "parameter:view"]],
        );
        await client.query(
          `insert into user_role_bindings (id, user_id, organization_id, role_id)
           values ($1, $2, $3, $4)
           on conflict (id) do nothing`,
          [`${roleId}:${command.organizationId}:${command.userId}`, command.userId, command.organizationId, roleId],
        );
        await client.query("commit");
        return { exitCode: 0, payload: { granted: true, userId: command.userId, capability: command.capability } };
      }
      await client.query(
        `delete from user_role_bindings
          where user_id = $1 and organization_id = $2 and role_id = $3`,
        [command.userId, command.organizationId, roleId],
      );
      return { exitCode: 0, payload: { granted: false, userId: command.userId, capability: command.capability } };
    } finally {
      client.release();
      await pool.end();
    }
  }

  if (command.name === "provision-logins") {
    const bootstrap = process.env.WISEEFF_CATALOG_BOOTSTRAP_DATABASE_URL?.trim();
    if (!bootstrap) {
      return {
        exitCode: 2,
        payload: { message: "WISEEFF_CATALOG_BOOTSTRAP_DATABASE_URL is required for one-shot LOGIN provisioning" },
      };
    }
    if (!command.credentialDir) {
      return {
        exitCode: 2,
        payload: {
          message: "WISEEFF_PUBLICATION_CREDENTIAL_DIR or --credential-dir is required before provisioning; DSNs are not printed",
        },
      };
    }
    const provisioned = await provisionPublicationRuntimeLogins(bootstrap, {
      mode: command.mode,
      runToken: command.runToken,
      rotatePasswords: command.rotatePasswords,
    });
    if (!provisioned.passwordsDelivered) {
      return {
        exitCode: 0,
        payload: {
          database: provisioned.database,
          apiRole: provisioned.apiRole,
          workerRole: provisioned.workerRole,
          managerRole: provisioned.managerRole,
          passwordsDelivered: false,
          reused: provisioned.reused,
          message: "existing owned LOGINs were verified; passwords were not rotated",
        },
      };
    }
    const files = writeRuntimeLoginSecrets({
      directory: command.credentialDir,
      apiUrl: provisioned.apiUrl,
      workerUrl: provisioned.workerUrl,
      managerUrl: provisioned.managerUrl,
      overwrite: command.rotatePasswords,
    });
    return {
      exitCode: 0,
      payload: {
        database: provisioned.database,
        apiRole: provisioned.apiRole,
        workerRole: provisioned.workerRole,
        managerRole: provisioned.managerRole,
        passwordsDelivered: true,
        created: provisioned.created,
        reused: provisioned.reused,
        credentialDir: files.directory,
        files: { api: files.api, worker: files.worker, manager: files.manager },
      },
    };
  }

  if (command.name === "inspect-login") {
    if (command.which === "manager") {
      const resolved = resolvePublicationManagerDatabaseUrl(process.env);
      if (!resolved.ok) {
        return { exitCode: 2, payload: resolved.error };
      }
      const boundary = await inspectLoginBoundary(resolved.url);
      return { exitCode: 0, payload: boundary };
    }
    if (command.which === "worker") {
      const workerUrl = process.env.WISEEFF_WORKER_DATABASE_URL?.trim() ?? "";
      const apiUrl = process.env.DATABASE_URL?.trim() ?? "";
      if (!workerUrl) {
        return {
          exitCode: 2,
          payload: { message: "WISEEFF_WORKER_DATABASE_URL is required; do not reuse DATABASE_URL" },
        };
      }
      if (apiUrl && publicationManagerDatabaseUrlReusesApiLogin(workerUrl, apiUrl)) {
        return {
          exitCode: 2,
          payload: { message: "WISEEFF_WORKER_DATABASE_URL must not reuse the API DATABASE_URL login" },
        };
      }
      const boundary = await inspectLoginBoundary(workerUrl);
      return { exitCode: 0, payload: boundary };
    }
    const apiUrl = process.env.DATABASE_URL?.trim();
    if (!apiUrl) {
      return { exitCode: 2, payload: { message: "DATABASE_URL is required" } };
    }
    const boundary = await inspectLoginBoundary(apiUrl);
    return { exitCode: 0, payload: boundary };
  }

  if (command.name === "policy") {
    const url =
      command.action === "status"
        ? (() => {
            const resolved = resolvePolicyStatusDatabaseUrl(process.env);
            return resolved.ok ? resolved.url : undefined;
          })()
        : process.env.WISEEFF_CATALOG_BOOTSTRAP_DATABASE_URL?.trim();
    if (!url) {
      return {
        exitCode: 2,
        payload: {
          message:
            command.action === "status"
              ? "DATABASE_URL is required for policy status; the manager LOGIN cannot SELECT catalog_state"
              : "WISEEFF_CATALOG_BOOTSTRAP_DATABASE_URL is required to revise policy",
        },
      };
    }
    const db = createPostgresDatabase(url);
    try {
      if (command.action === "status") {
        const snapshot = await inspectPublicationPolicy(db);
        return {
          exitCode: 0,
          payload: {
            kind: "catalog-publication-policy-status",
            databaseOid: snapshot.databaseOid,
            databaseName: snapshot.databaseName,
            currentReleaseId: snapshot.currentReleaseId,
            currentReleaseDigest: snapshot.currentReleaseDigest,
            artifactDigest: snapshot.artifactDigest,
            artifactSourceKind: snapshot.artifactSourceKind,
            adopted: snapshot.adopted,
            receiptKinds: snapshot.receiptKinds,
            policyRevision: snapshot.policyRevision,
            publicationEnabled: snapshot.publicationEnabled,
            lowRiskSingleActorPublish: snapshot.lowRiskSingleActorPublish,
            frozen: snapshot.frozen,
            capabilityContractRevision: snapshot.capabilityContractRevision,
          },
        };
      }
      const actor = await getAuthContext(db, command.actor);
      const trustedActor = createUserInvocation(actor);
      const enabling = (command.target ?? command.action) === "enable";
      const snapshot = await inspectPublicationPolicy(db);
      const lowRisk =
        command.lowRiskSingleActorPublish ?? snapshot.lowRiskSingleActorPublish;
      if (command.confirmation === EPHEMERAL_POLICY_REVISION_CONFIRMATION) {
        if (command.action === "check") {
          return {
            exitCode: 2,
            payload: { message: "ephemeral confirmation is execute-only; managed check uses identity pins" },
          };
        }
        const revised = await revisePublicationPolicy(db, {
          trustedActor,
          publicationEnabled: enabling,
          lowRiskSingleActorPublish: lowRisk,
          capabilityContractRevision: CATALOG_CAPABILITY_CONTRACT_REVISION,
          isolatedInstanceConfirmation: EPHEMERAL_POLICY_REVISION_CONFIRMATION,
        });
        return { exitCode: revised.ok ? 0 : 1, payload: revised };
      }
      const expectedPolicyRevision = Number(command.expectedPolicyRevision);
      if (
        !command.expectedDatabaseOid ||
        !command.expectedCurrentId ||
        !command.expectedCurrentDigest ||
        !Number.isInteger(expectedPolicyRevision) ||
        command.expectedFrozen === undefined ||
        command.expectedAdopted === undefined
      ) {
        return {
          exitCode: 2,
          payload: {
            message:
              "managed instance policy revision requires --expected-database-oid --expected-id --expected-digest --expected-policy-revision --expected-frozen --expected-adopted",
          },
        };
      }
      const managed = {
        confirmation: MANAGED_INSTANCE_POLICY_CONFIRMATION,
        expectedDatabaseOid: command.expectedDatabaseOid,
        expectedCurrentId: command.expectedCurrentId,
        expectedCurrentDigest: command.expectedCurrentDigest,
        expectedPolicyRevision,
        expectedFrozen: command.expectedFrozen,
        expectedAdopted: command.expectedAdopted,
      } as const;
      const input = {
        trustedActor,
        publicationEnabled: enabling,
        lowRiskSingleActorPublish: lowRisk,
        capabilityContractRevision: CATALOG_CAPABILITY_CONTRACT_REVISION,
        mode: command.action === "check" ? ("check" as const) : ("execute" as const),
        managedInstance: managed,
      };
      if (command.action === "check") {
        const checked = await checkPublicationPolicyRevision(db, input);
        if (!checked.ok) {
          return { exitCode: 1, payload: checked };
        }
        return {
          exitCode: checked.value.refusals.length === 0 ? 0 : 1,
          payload: {
            kind: "catalog-publication-policy-check",
            action: checked.value.action,
            identity: {
              databaseOid: checked.value.snapshot.databaseOid,
              databaseName: checked.value.snapshot.databaseName,
              currentReleaseId: checked.value.snapshot.currentReleaseId,
              currentReleaseDigest: checked.value.snapshot.currentReleaseDigest,
              artifactDigest: checked.value.snapshot.artifactDigest,
              adopted: checked.value.snapshot.adopted,
              policyRevision: checked.value.snapshot.policyRevision,
              frozen: checked.value.snapshot.frozen,
              publicationEnabled: checked.value.snapshot.publicationEnabled,
              lowRiskSingleActorPublish: checked.value.snapshot.lowRiskSingleActorPublish,
            },
            intended: checked.value.intended,
            refusals: checked.value.refusals,
          },
        };
      }
      const revised = await revisePublicationPolicy(db, input);
      return { exitCode: revised.ok ? 0 : 1, payload: revised };
    } finally {
      await db.close();
    }
  }

  const resolved = resolvePublicationManagerDatabaseUrl(process.env);
  if (!resolved.ok) {
    return { exitCode: 2, payload: resolved.error };
  }
  const url = resolved.url;
  const db = createPostgresDatabase(url);
  const pool = getRootPostgresPool(db);
  try {
    if (command.action === "status") {
      if (!pool) {
        return { exitCode: 1, payload: { message: "root pool required" } };
      }
      const client = await pool.connect();
      try {
        await client.query("begin");
        await client.query("set local role catalog_publication_coordinator_role");
        const freeze = await client.query<{ frozen: boolean }>(
          `select frozen from catalog_publication.publication_freeze where singleton`,
        );
        await client.query("rollback");
        return { exitCode: 0, payload: freeze.rows[0] ?? null };
      } catch (error) {
        await client.query("rollback").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    }
    if (!pool) {
      return { exitCode: 1, payload: { message: "root pool required" } };
    }
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("set local role catalog_publication_coordinator_role");
      const result = await setPublicationFreeze(asQueryable(client), {
        frozen: command.action === "set",
        actorPrincipalId: command.actor,
      });
      if (!result.ok) {
        await client.query("rollback");
        return { exitCode: 1, payload: result };
      }
      await client.query("commit");
      return { exitCode: 0, payload: result };
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await db.close();
  }
};

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  const parsed = parseCatalogPublicationOpsArgv(process.argv.slice(2));
  if (!parsed.ok) {
    process.stderr.write(`${parsed.message}\n`);
    process.exitCode = 2;
  } else {
    runCatalogPublicationOps(parsed.command)
      .then((result) => {
        process.stdout.write(`${JSON.stringify(result.payload)}\n`);
        process.exitCode = result.exitCode;
      })
      .catch((error: unknown) => {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
        process.exitCode = 1;
      });
  }
}
