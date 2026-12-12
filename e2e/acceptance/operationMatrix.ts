export type AcceptanceOperationPriority = "P0" | "P1" | "P2";
export type AcceptanceOperationCoverage = "automated" | "manual" | "conditional" | "future";
export type AcceptanceOperationAssertion = "ui" | "api" | "db" | "audit" | "screenshot";

export type AcceptanceOperation = {
  id: string;
  priority: AcceptanceOperationPriority;
  area: "auth" | "shell" | "parameters" | "logs" | "debugging" | "agent" | "permissions" | "notifications" | "product-feedback" | "platform" | "knowledge";
  route: string;
  roles: string[];
  action: string;
  coverage: AcceptanceOperationCoverage;
  acceptanceIds: string[];
  specFiles: string[];
  assertions: AcceptanceOperationAssertion[];
  deferralReason?: string;
};

export const acceptanceOperations: AcceptanceOperation[] = [
  { id: "PERM-USER-IMPORT-001", priority: "P1", area: "permissions", coverage: "conditional", route: "/organization/members", roles: ["Org Admin", "Platform Admin"],
    action: "Preview and atomically import local users, recover a result and export a password-free report.", acceptanceIds: ["PERM-USER-IMPORT-001"],
    specFiles: ["e2e/acceptance/user-bulk-import.acceptance.spec.ts", "e2e/acceptance/user-import-reports.acceptance.spec.ts", "server/modules/users/userImport.integration.test.ts"], assertions: ["ui", "api", "db", "audit", "screenshot"],
    deferralReason: "Requires actual local password sessions in an isolated local-auth API lane; HMAC/OIDC lanes skip this provider-specific workflow." },
  { id: "PARLIB-READ-001", priority: "P1", area: "parameters", coverage: "automated",
    route: "/parameters/definitions", roles: ["Hardware User", "Software User", "Org Admin"], action: "Read global definitions, search all subject kinds and inspect exact revision history.",
    acceptanceIds: ["PARLIB-READ-001"], specFiles: ["e2e/acceptance/parameter-library.acceptance.spec.ts"], assertions: ["ui", "api", "screenshot"] },
  { id: "PARLIB-SCOPE-001", priority: "P1", area: "parameters", coverage: "automated",
    route: "/parameters", roles: ["Software User"], action: "Read Organization configurations without gaining project write permissions.",
    acceptanceIds: ["PARLIB-SCOPE-001"], specFiles: ["e2e/acceptance/parameter-library-scope.acceptance.spec.ts"], assertions: ["ui", "api", "screenshot"] },
  { id: "PARLIB-INSTANCES-001", priority: "P1", area: "parameters", coverage: "automated",
    route: "/parameters/definitions", roles: ["Hardware User", "Software User", "Org Admin"], action: "Inspect all current instances and exact configured-project/value counts.",
    acceptanceIds: ["PARLIB-INSTANCES-001"], specFiles: ["e2e/acceptance/parameter-library-instances.acceptance.spec.ts"], assertions: ["ui", "api", "screenshot"] },
  { id: "PARLIB-FILTER-001", priority: "P1", area: "parameters", coverage: "automated",
    route: "/parameters/definitions", roles: ["Hardware User", "Software User", "Org Admin"], action: "Filter project usage and include projects without current configuration.",
    acceptanceIds: ["PARLIB-FILTER-001"], specFiles: ["e2e/acceptance/parameter-library-instances.acceptance.spec.ts"], assertions: ["ui", "api", "screenshot"] },
  { id: "PARLIB-COMPARE-001", priority: "P1", area: "parameters", coverage: "automated",
    route: "/parameters/definitions", roles: ["Hardware User", "Software User", "Org Admin"], action: "Select an explicit instance baseline and inspect conservative typed comparisons.",
    acceptanceIds: ["PARLIB-COMPARE-001"], specFiles: ["e2e/acceptance/parameter-library-instances.acceptance.spec.ts"], assertions: ["ui", "api", "screenshot"] },
  { id: "PARLIB-RETURN-001", priority: "P1", area: "parameters", coverage: "automated",
    route: "/parameters/definitions", roles: ["Hardware User", "Software User", "Org Admin"], action: "Open the owning project/config set/Binding and return to library context.",
    acceptanceIds: ["PARLIB-RETURN-001"], specFiles: ["e2e/acceptance/parameter-library-instances.acceptance.spec.ts"], assertions: ["ui", "api", "screenshot"] },
  { id: "PARLIB-SHARE-001", priority: "P1", area: "parameters", coverage: "automated",
    route: "/parameters/definitions", roles: ["Hardware User", "Software User", "Org Admin"], action: "Copy the complete selected raw value.",
    acceptanceIds: ["PARLIB-SHARE-001"], specFiles: ["e2e/acceptance/parameter-library-instances.acceptance.spec.ts"], assertions: ["ui", "api", "screenshot"] },
  { id: "MODULE-STRUCTURE-MIXED-001", priority: "P1", area: "parameters", coverage: "automated",
    route: "/parameter-admin/modules", roles: ["Org Admin"], action: "Review and apply a mixed structure update in one confirmation.",
    acceptanceIds: ["MODULE-STRUCTURE-MIXED-001"], specFiles: ["e2e/acceptance/module-structure-transfer.acceptance.spec.ts"], assertions: ["ui", "api", "screenshot"] },
  { id: "MODULE-STRUCTURE-LIFECYCLE-001", priority: "P1", area: "parameters", coverage: "automated",
    route: "/parameter-admin/modules", roles: ["Org Admin"], action: "Review batch root registration, retirement and restoration.",
    acceptanceIds: ["MODULE-STRUCTURE-LIFECYCLE-001"], specFiles: ["e2e/acceptance/module-structure-transfer.acceptance.spec.ts"], assertions: ["ui", "api", "screenshot"] },
  { id: "MODULE-STRUCTURE-DELETE-001", priority: "P1", area: "parameters", coverage: "automated", route: "/parameter-admin/modules", roles: ["Org Admin"], action: "Review and retry a module deletion after moving its child.", acceptanceIds: ["MODULE-STRUCTURE-DELETE-001"], specFiles: ["e2e/acceptance/module-structure-transfer.acceptance.spec.ts"], assertions: ["ui", "api", "db", "screenshot"] },
  { id: "MODULE-STRUCTURE-COPY-001", priority: "P1", area: "parameters", coverage: "automated",
    route: "/parameter-admin/modules", roles: ["Org Admin"], action: "Confirm reuse and creation when copying modules into a nonempty organization.",
    acceptanceIds: ["MODULE-STRUCTURE-COPY-001"], specFiles: ["e2e/acceptance/module-structure-transfer.acceptance.spec.ts"], assertions: ["ui", "api", "db", "screenshot"] },
  { id: "MODULE-STRUCTURE-RECOGNITION-001", priority: "P1", area: "parameters", coverage: "automated",
    route: "/parameter-admin/modules", roles: ["Org Admin"], action: "Validate, review and reset a recognition override.",
    acceptanceIds: ["MODULE-STRUCTURE-RECOGNITION-001"], specFiles: ["e2e/acceptance/module-structure-transfer.acceptance.spec.ts"], assertions: ["ui", "api", "db", "screenshot"] },
  { id: "MODULE-STRUCTURE-IMPORT-001", priority: "P1", area: "parameters", coverage: "automated",
    route: "/parameter-admin/modules", roles: ["Org Admin"],
    action: "Upload an edited structure, resolve a conflict, refresh a stale preview, and confirm the resulting receipt.",
    acceptanceIds: ["MODULE-STRUCTURE-IMPORT-001"], specFiles: ["e2e/acceptance/module-structure-transfer.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "screenshot"] },
  { id: "PROJ-CONFIG-PRIVATE-SHARED-001", priority: "P1", area: "parameters", coverage: "automated",
    route: "/parameter-admin/projects/:projectId/configuration", roles: ["Admin"],
    action: "Independently publish private source, explicitly preview/cancel/confirm conversion to its exact shared closure, recover a current resource-retirement refusal with retained input, and read the unchanged source and Binding under shared ownership.",
    acceptanceIds: ["PROJ-CONFIG-PRIVATE-SHARED-001"], specFiles: ["e2e/acceptance/project-configuration-workbench.acceptance.spec.ts"],
    assertions: ["ui", "api", "screenshot"] },
  { id: "MODULE-STRUCTURE-EXPORT-001", priority: "P1", area: "parameters", coverage: "automated",
    route: "/parameter-admin/modules", roles: ["Org Admin", "Guest"],
    action: "Download the complete structure and guide using the keyboard with filters active; retry an export error and verify reader permissions.",
    acceptanceIds: ["MODULE-STRUCTURE-EXPORT-001"], specFiles: ["e2e/acceptance/module-structure-transfer.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit", "screenshot"] },
  {
    id: "ORG-OPERATING-LIFECYCLE-001", priority: "P1", area: "platform", coverage: "conditional",
    route: "/platform/organizations", roles: ["Platform Admin", "Org Admin", "Invited Editor", "Organization Member"],
    action: "Create and enter an Organization, invite preset participants, grant explicit project editing, retain an offboarded author's work through handover, transfer an account, suspend/restore and resume actual mixed-domain deletion after a persistent file fault.",
    acceptanceIds: ["ORG-OPERATING-LIFECYCLE-001"],
    specFiles: ["e2e/acceptance/organization-operational-lifecycle.acceptance.spec.ts", "server/modules/users/organizationOperationalLifecycle.integration.test.ts"],
    assertions: ["ui", "api", "db", "audit", "screenshot"],
    deferralReason: "Requires actual local password sessions in an isolated local-auth API lane; HMAC/OIDC lanes skip this provider-specific workflow. The signed OIDC companion has its own conditional operation and evidence."
  },
  {
    id: "ORG-MIXED-ERASURE-RECOVERY-001", priority: "P1", area: "platform", coverage: "automated",
    route: "/platform/organizations", roles: ["Platform Admin"],
    action: "Confirm erasure of all four populated domains, retry an actual log-object failure and inspect a content-free final receipt; real PostgreSQL, file and independent checkpoint restoration separately proves deletion replay before reopening.",
    acceptanceIds: ["ORG-MIXED-ERASURE-RECOVERY-001"],
    specFiles: ["e2e/acceptance/organization-mixed-erasure.acceptance.spec.ts", "server/modules/users/organizationMixedErasure.integration.test.ts", "ops/self-hosted/scripts/upgrade-organization-erasure-recovery.test.ts"],
    assertions: ["ui", "api", "db", "screenshot"]
  },
  {
    id: "ORG-PARAMETER-ERASURE-001", priority: "P1", area: "platform", coverage: "automated",
    route: "/platform/organizations", roles: ["Platform Admin"],
    action: "Confirm erasure of real project and parameter files, inspect a failed domain and retry its persisted progress while completed domains stay complete.",
    acceptanceIds: ["ORG-PARAMETER-ERASURE-001"],
    specFiles: ["e2e/acceptance/organization-parameter-erasure.acceptance.spec.ts", "server/modules/users/organizationParameterErasure.integration.test.ts"],
    assertions: ["ui", "api", "db", "screenshot"]
  },
  {
    id: "ORG-KNOWLEDGE-ERASURE-001", priority: "P1", area: "platform", coverage: "automated",
    route: "/platform/organizations", roles: ["Platform Admin"],
    action: "Confirm erasure of real knowledge attachments and indexes, observe a storage failure and finish cleanup from the independent retry records.",
    acceptanceIds: ["ORG-KNOWLEDGE-ERASURE-001"],
    specFiles: ["e2e/acceptance/organization-knowledge-erasure.acceptance.spec.ts", "server/modules/knowledge/organizationErasure.integration.test.ts"],
    assertions: ["ui", "api", "db", "screenshot"]
  },
  {
    id: "ORG-LOG-ERASURE-001", priority: "P1", area: "platform", coverage: "automated",
    route: "/platform/organizations", roles: ["Platform Admin"],
    action: "Confirm erasure of real log files and queued analysis, inspect a durable domain failure and retry until the database records and physical files are gone.",
    acceptanceIds: ["ORG-LOG-ERASURE-001"],
    specFiles: ["e2e/acceptance/organization-log-erasure.acceptance.spec.ts", "server/modules/logs/organizationErasure.integration.test.ts"],
    assertions: ["ui", "api", "db", "screenshot"]
  },
  {
    id: "ORG-RUNTIME-ERASURE-001", priority: "P1", area: "platform", coverage: "automated",
    route: "/platform/organizations", roles: ["Platform Admin"],
    action: "Confirm erasure of actual feedback bytes and foreign-Home notification projections, inspect failed progress and retry without deleting the real platform operator.",
    acceptanceIds: ["ORG-RUNTIME-ERASURE-001"],
    specFiles: ["e2e/acceptance/organization-runtime-erasure.acceptance.spec.ts", "server/modules/agent/organizationErasure.integration.test.ts"],
    assertions: ["ui", "api", "db", "screenshot"]
  },
  {
    id: "ORG-EMPTY-ERASURE-001", priority: "P1", area: "platform", coverage: "automated",
    route: "/platform/organizations", roles: ["Platform Admin"],
    action: "Confirm permanent erasure of a management-only Organization, retry failed progress, and read a minimal independent receipt after its accounts and Organization disappear.",
    acceptanceIds: ["ORG-EMPTY-ERASURE-001"],
    specFiles: ["e2e/acceptance/organization-empty-erasure.acceptance.spec.ts", "server/modules/users/organizationErasure.integration.test.ts"],
    assertions: ["ui", "api", "db", "screenshot"]
  },
  {
    id: "ORG-DELETION-PREVIEW-001", priority: "P1", area: "platform", coverage: "automated",
    route: "/platform/organizations", roles: ["Platform Admin"],
    action: "Read and refresh the selected Organization's erasure inventory, retry a failed preview, inspect account, shared-object and backup boundaries, and preserve all data while ordinary administrators are denied.",
    acceptanceIds: ["ORG-DELETION-PREVIEW-001"],
    specFiles: ["e2e/acceptance/organization-deletion-preview.acceptance.spec.ts", "server/modules/users/organizationDeletion.integration.test.ts"],
    assertions: ["ui", "api", "db", "screenshot"]
  },
  {
    id: "ORG-LIFECYCLE-001", priority: "P1", area: "platform", coverage: "automated",
    route: "/platform/organizations → /organization", roles: ["Platform Admin", "Org Admin"],
    action: "Suspend and restore the selected organization with keyboard confirmation and safe retry, retain member read access with one clear readonly notice, reject business writes, and keep individually disabled members disabled.",
    acceptanceIds: ["ORG-LIFECYCLE-001"],
    specFiles: ["e2e/acceptance/organization-lifecycle.acceptance.spec.ts", "server/modules/users/organizationLifecycle.integration.test.ts"],
    assertions: ["ui", "api", "db", "audit", "screenshot"]
  },
  {
    id: "ORG-OIDC-TRANSFER-001", priority: "P1", area: "platform", coverage: "conditional",
    route: "/organization/members", roles: ["Platform Admin"],
    action: "Preview and transfer an explicitly bound OIDC identity, resolve a destination conflict, inspect pending synchronization and refresh the actual signed target-login result.",
    acceptanceIds: ["ORG-OIDC-TRANSFER-001"],
    specFiles: ["e2e/acceptance/organization-oidc-transfer.acceptance.spec.ts", "server/modules/users/oidcAccountTransfer.integration.test.ts"],
    assertions: ["ui", "api", "db", "audit", "screenshot"],
    deferralReason: "Requires an isolated OIDC API lane with a controlled loopback issuer/JWKS and its ephemeral test signing key; other provider lanes cannot establish this evidence."
  },
  {
    id: "ORG-ACCOUNT-TRANSFER-001", priority: "P1", area: "platform", coverage: "conditional",
    route: "/organization/members", roles: ["Platform Admin"],
    action: "Preview source grants and retained work, choose target organization roles, safely retry a failed transfer, and verify new local login with old sessions and pairings revoked while source business and machine credentials remain.",
    acceptanceIds: ["ORG-ACCOUNT-TRANSFER-001"],
    specFiles: ["e2e/acceptance/organization-account-transfer.acceptance.spec.ts", "server/modules/users/accountTransfer.integration.test.ts"],
    assertions: ["ui", "api", "db", "audit", "screenshot"],
    deferralReason: "Browser workflow requires an isolated real local-auth API lane; HMAC and OIDC lanes skip this local-password interaction."
  },
  {
    id: "ORG-MEMBER-BRIDGE-CORRECTION-001", priority: "P1", area: "platform", coverage: "conditional",
    route: "/organization/members → /organization/bridges → /node-debugging", roles: ["Platform Admin", "Org Admin"],
    action: "Correct a local login name, profile email and Bridge display name with the selected Organization, and confirm the persisted names and retained account and Bridge identity.",
    acceptanceIds: ["ORG-MEMBER-BRIDGE-CORRECTION-001"],
    specFiles: ["e2e/acceptance/organization-resources.acceptance.spec.ts", "server/modules/users/usernameCorrection.integration.test.ts", "server/modules/deviceBridge/administration.integration.test.ts"],
    assertions: ["ui", "api", "screenshot"],
    deferralReason: "Browser workflow requires an isolated local-auth API lane."
  },
  {
    id: "PCAT-REGISTRATION-INITIALIZE-001", priority: "P1", area: "parameters", coverage: "future",
    route: "/parameter-admin/modules", roles: ["Org Admin"],
    action: "Choose an explicit business parent and destination name, confirm atomic typed-module initialization and subject registration; retain tenant, release, idempotency and rollback guards.",
    acceptanceIds: ["PCAT-REGISTRATION-INITIALIZE-001"],
    specFiles: ["src/components/parameter-admin-next/CanonicalSubjectPlacementPanel.test.tsx", "src/features/parameter-catalog-governance/RegistrationDialog.test.tsx", "server/modules/parameter-governance/registration/integration.test.ts"],
    assertions: ["ui", "api", "db"],
    deferralReason: "Component and native PostgreSQL cases cover explicit initialization, authorization, concurrent replay and rollback; a dedicated browser write and audit receipt remain pending."
  },
  {
    id: "PROJ-ARCHIVE-001", priority: "P1", area: "parameters", coverage: "future",
    route: "/parameter-admin/projects", roles: ["Admin"],
    action: "Confirm archive or restore-to-active through the existing audited project status API; hide archived projects by default and expose them through the status filter without deleting history or changing write permissions.",
    acceptanceIds: ["PROJ-ARCHIVE-001"],
    specFiles: ["src/components/admin/ProjectAdminTable.test.tsx", "src/components/parameter-admin-next/ProjectsOperationsPanel.test.tsx", "src/infrastructure/http/parameterAdminClient.test.ts", "server/modules/parameters/projectAdminMutations.test.ts"],
    assertions: ["ui", "api"],
    deferralReason: "Focused component/client tests cover archive intent and existing status writes; existing server mutation tests cover admin/tenant/audit behavior. Archive-specific browser, database and audit acceptance remains pending."
  },
  {
    id: "AUTH-RUNTIME-001",
    priority: "P0",
    area: "auth",
    route: "/",
    roles: ["Admin"],
    action: "Load API-mode browser runtime with the local dev auth contract.",
    coverage: "automated",
    acceptanceIds: ["AUTH-RUNTIME-001"],
    specFiles: ["e2e/acceptance/auth-runtime.acceptance.spec.ts"],
    assertions: ["ui", "api"]
  },
  {
    id: "AUTH-LOCAL-PASSWORD-001",
    priority: "P1",
    area: "auth",
    route: "/",
    roles: ["Admin"],
    action: "Change the current local password from the profile dialog and keep the current session while other sessions are revoked.",
    coverage: "future",
    acceptanceIds: ["AUTH-LOCAL-PASSWORD-001"],
    specFiles: [
      "src/App.test.tsx",
      "src/infrastructure/http/authClient.test.ts",
      "server/modules/auth/localAuth.test.ts",
      "server/modules/auth/routes.test.ts",
      "e2e/acceptance/auth-runtime.acceptance.spec.ts"
    ],
    assertions: ["ui", "api"],
    deferralReason:
      "Covered by unit tests. Shared acceptance still injects HMAC smoke and does not exercise the local login form or profile password dialog."
  },
  {
    id: "AUTH-LOCAL-ADMIN-RESET-001",
    priority: "P1",
    area: "auth",
    route: "/organization/members",
    roles: ["Admin"],
    action: "Reset a member password from people management and revoke every session for that user.",
    coverage: "future",
    acceptanceIds: ["AUTH-LOCAL-ADMIN-RESET-001"],
    specFiles: [
      "src/UserPermissionsPage.test.tsx",
      "src/infrastructure/http/userGovernanceClient.test.ts",
      "server/modules/users/service.test.ts",
      "server/modules/users/routes.test.ts",
      "e2e/acceptance/auth-runtime.acceptance.spec.ts"
    ],
    assertions: ["ui", "api"],
    deferralReason:
      "Covered by unit tests. Shared acceptance still injects HMAC smoke and does not exercise local-account password reset on /organization/members."
  },
  {
    id: "AUTH-LOCAL-SELF-REGISTER-001",
    priority: "P1",
    area: "auth",
    route: "/",
    roles: ["Guest"],
    action: "See no Register tab when self-registration is disabled, and receive FORBIDDEN from POST /api/v1/auth/register.",
    coverage: "future",
    acceptanceIds: ["AUTH-LOCAL-SELF-REGISTER-001"],
    specFiles: ["src/App.test.tsx", "server/modules/auth/localAuth.test.ts", "e2e/acceptance/auth-runtime.acceptance.spec.ts"],
    assertions: ["ui", "api"],
    deferralReason:
      "Covered by unit tests. Shared acceptance still injects HMAC smoke and does not load the unauthenticated local auth screen."
  },
  {
    id: "AUTH-LOCAL-BOOTSTRAP-HINT-001",
    priority: "P1",
    area: "auth",
    route: "/",
    roles: ["Guest"],
    action: "See the npm run admin:bootstrap hint when no local Admin exists.",
    coverage: "future",
    acceptanceIds: ["AUTH-LOCAL-BOOTSTRAP-HINT-001"],
    specFiles: ["src/App.test.tsx", "e2e/acceptance/auth-runtime.acceptance.spec.ts"],
    assertions: ["ui"],
    deferralReason:
      "Covered by unit tests. Shared acceptance still injects HMAC smoke and does not load the unauthenticated local auth screen."
  },
  {
    id: "NOTIF-INBOX-001",
    priority: "P1",
    area: "notifications",
    route: "/parameters",
    roles: ["Admin"],
    action: "Open the TopBar notification inbox and load inbox APIs for the current user.",
    coverage: "automated",
    acceptanceIds: ["NOTIF-INBOX-001"],
    specFiles: ["e2e/acceptance/notifications.acceptance.spec.ts"],
    assertions: ["ui", "api"]
  },
  {
    id: "NOTIF-READ-001",
    priority: "P1",
    area: "notifications",
    route: "/api/v1/notifications/mark-all-read",
    roles: ["Admin"],
    action: "Mark inbox notifications read through the backend API.",
    coverage: "automated",
    acceptanceIds: ["NOTIF-READ-001"],
    specFiles: ["e2e/acceptance/notifications.acceptance.spec.ts"],
    assertions: ["api"]
  },
  {
    id: "PFB-SUBMIT-001",
    priority: "P1",
    area: "product-feedback",
    route: "/parameters",
    roles: ["Admin"],
    action: "Submit product feedback from the footer with a required description and optional pasted image.",
    coverage: "automated",
    acceptanceIds: ["PFB-SUBMIT-001"],
    specFiles: ["e2e/acceptance/product-feedback.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit", "screenshot"]
  },
  {
    id: "PFB-ADMIN-001",
    priority: "P1",
    area: "product-feedback",
    route: "/feedback-admin",
    roles: ["Admin"],
    action: "List product feedback, open detail, advance status from open through in_progress and resolved to closed, and preserve the internal note in the progress journal.",
    coverage: "automated",
    acceptanceIds: ["PFB-ADMIN-001"],
    specFiles: ["e2e/acceptance/product-feedback.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit", "screenshot"]
  },
  {
    id: "PFB-CATEGORY-CORRECTION-001",
    priority: "P1",
    area: "product-feedback",
    route: "/feedback-admin",
    roles: ["Platform Admin"],
    action: "Correct the processing category, filter by it, and verify its counts, the original submission, denied writes, and one scoped audit after retry.",
    coverage: "automated",
    acceptanceIds: ["PFB-CATEGORY-CORRECTION-001"],
    specFiles: ["e2e/acceptance/business-record-corrections.acceptance.spec.ts"],
    assertions: ["ui", "api", "audit", "screenshot"]
  },
  {
    id: "PFB-AUTHZ-001",
    priority: "P1",
    area: "product-feedback",
    route: "/feedback-admin",
    roles: ["Hardware User"],
    action: "Deny non-Admin access to product feedback admin list/detail/update APIs and the feedback-admin page.",
    coverage: "automated",
    acceptanceIds: ["PFB-AUTHZ-001"],
    specFiles: ["e2e/acceptance/product-feedback.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "screenshot"]
  },
  {
    id: "KB-IMPORT-001",
    priority: "P1",
    area: "knowledge",
    route: "/knowledge → /parameter-admin/specs → /knowledge",
    roles: ["Hardware User", "Admin"],
    action: "Import organization documents (Markdown, PDF, text), inspect each draft in the report, batch publish, search a published document, and use the Definition's existing-knowledge picker to link it and follow related knowledge back to the published entry.",
    coverage: "automated",
    acceptanceIds: ["KB-IMPORT-001"],
    specFiles: ["e2e/acceptance/knowledge.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "screenshot"]
  },
  {
    id: "KB-READ-001",
    priority: "P1",
    area: "knowledge",
    route: "/knowledge",
    roles: ["Hardware User"],
    action: "List knowledge entries, search published entries only (drafts stay invisible), and open a published entry detail.",
    coverage: "automated",
    acceptanceIds: ["KB-READ-001"],
    specFiles: ["e2e/acceptance/knowledge.acceptance.spec.ts"],
    assertions: ["ui", "api", "db"]
  },
  {
    id: "KB-EDIT-001",
    priority: "P1",
    area: "knowledge",
    route: "/knowledge",
    roles: ["Hardware User"],
    action:
      "Create a markdown knowledge entry, publish it, revise the published entry in place producing a new immutable revision, and restore a prior revision as a new revision.",
    coverage: "automated",
    acceptanceIds: ["KB-EDIT-001"],
    specFiles: ["e2e/acceptance/knowledge.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit"]
  },
  {
    id: "KB-FILE-001",
    priority: "P1",
    area: "knowledge",
    route: "/knowledge",
    roles: ["Hardware User"],
    action: "Upload a file knowledge entry through the object-store seam and observe its text-extraction status.",
    coverage: "automated",
    acceptanceIds: ["KB-FILE-001"],
    specFiles: ["e2e/acceptance/knowledge.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit"]
  },
  {
    id: "KB-ASK-001",
    priority: "P1",
    area: "knowledge",
    route: "/knowledge",
    roles: ["Hardware User"],
    action:
      "Open the API-mode ask-the-knowledge-base entry on /knowledge into Xiaoze, then prove a deterministic Xiaoze run grounds the answer through knowledge.search with a citation deep link to the published entry (grounding loop asserted at the SSE API level like the other Xiaoze operations).",
    coverage: "automated",
    acceptanceIds: ["KB-ASK-001"],
    specFiles: ["e2e/acceptance/knowledge.acceptance.spec.ts"],
    assertions: ["ui", "api"]
  },
  {
    id: "KB-INDEX-001",
    priority: "P1",
    area: "knowledge",
    route: "/knowledge-admin",
    roles: ["Admin"],
    action:
      "Read per-entry knowledge index health (status, failure reason, indexed revision) and the honest retrieval-mode banner, then retry a single entry and rebuild the whole index.",
    coverage: "automated",
    acceptanceIds: ["KB-INDEX-001"],
    specFiles: ["e2e/acceptance/knowledge.acceptance.spec.ts"],
    assertions: ["ui", "api", "db"]
  },
  {
    id: "KB-DISTILL-001",
    priority: "P1",
    area: "knowledge",
    route: "/logs",
    roles: ["Hardware User"],
    action:
      "Distil a completed log-analysis conclusion into a pre-filled knowledge draft from the log result page, hand off into the /knowledge draft editor via the entry deep link, and publish the reviewed draft with source linkage stored on the entry.",
    coverage: "automated",
    acceptanceIds: ["KB-DISTILL-001"],
    specFiles: ["e2e/acceptance/knowledge.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit"]
  },
  {
    id: "KB-DISTILL-002",
    priority: "P1",
    area: "knowledge",
    route: "/dts-reload",
    roles: ["Hardware Committer"],
    action:
      "Distil a terminal DTS reload run (verified / unverifiable / contradicted / failed) into a pre-filled knowledge draft via the API after checking that the run result has no draft actions — parameter set with baseline → debug values, per-parameter verification outcomes, the terminal state stated honestly, artifact digest, and a kernel-log excerpt reference — hand off into the /knowledge draft editor via the entry deep link, and publish the reviewed draft with reload-run source linkage stored on the entry.",
    coverage: "automated",
    acceptanceIds: ["KB-DISTILL-002"],
    specFiles: ["e2e/acceptance/knowledge.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit"]
  },
  {
    id: "KB-ADMIN-001",
    priority: "P1",
    area: "knowledge",
    route: "/knowledge-admin",
    roles: ["Admin"],
    action:
      "Create an agent knowledge draft through the approval-gated action.createKnowledgeDraft tool (deterministic Xiaoze interrupt then approve, asserted at the SSE API level like XIAOZE-ACTION-APPROVE-001), review it in the /knowledge-admin agent-draft publish queue (creator, session origin, source analysis link), publish one draft, and archive-reject another.",
    coverage: "automated",
    acceptanceIds: ["KB-ADMIN-001"],
    specFiles: ["e2e/acceptance/knowledge.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit"]
  },
  {
    id: "KB-REC-001",
    priority: "P1",
    area: "knowledge",
    route: "/logs",
    roles: ["Hardware User"],
    action:
      "Open a completed log-analysis record and read its related-knowledge section: related published entries appear with a citation deep link into /knowledge, draft and archived entries never appear, and the section reports the retrieval mode that actually ran.",
    coverage: "automated",
    acceptanceIds: ["KB-REC-001"],
    specFiles: ["e2e/acceptance/knowledge.acceptance.spec.ts"],
    assertions: ["ui", "api", "db"]
  },
  {
    id: "KB-XREF-001",
    priority: "P1",
    area: "knowledge",
    route: "/knowledge",
    roles: ["Hardware User", "Software User", "Admin"],
    action:
      "Search paged Catalog Definitions and manage exact Definition references with audited idempotent add/remove; exclude draft and archived entries from related knowledge, navigate both directions by exact identity, and retain the chip after a legal same-Definition deprecated revision. Preserve distinct Spec history and its authorized removal; refuse new Spec references. Use a non-superuser API LOGIN for Hardware User edits, Software User read-only Definition navigation at 1440x900, and Admin parameter-page reads; the lifecycle producer is a dedicated pre-regime test installation, not online activation or a deployed deprecated-authoring API.",
    coverage: "automated",
    acceptanceIds: ["KB-XREF-001"],
    specFiles: ["e2e/acceptance/knowledge-canonical-definition.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit"]
  },
  {
    id: "KB-ARCHIVED-REFERENCE-CORRECTION-001",
    priority: "P1",
    area: "knowledge",
    route: "/knowledge-admin",
    roles: ["Platform Admin"],
    action: "Add and remove exact Catalog Definition links in a selected organization's archive and verify denied writes, idempotence, unchanged history, retrieval exclusion, and scoped audit.",
    coverage: "automated",
    acceptanceIds: ["KB-ARCHIVED-REFERENCE-CORRECTION-001"],
    specFiles: ["e2e/acceptance/business-record-corrections.acceptance.spec.ts"],
    assertions: ["ui", "api", "audit", "screenshot"]
  },
  {
    id: "SHELL-DIAG-001",
    priority: "P0",
    area: "shell",
    route: "core routes",
    roles: ["Admin"],
    action: "Load every primary route and fail on unexpected browser/runtime/API diagnostics.",
    coverage: "automated",
    acceptanceIds: ["SHELL-DIAG-001"],
    specFiles: ["e2e/acceptance/shell-navigation.acceptance.spec.ts"],
    assertions: ["ui"]
  },
  {
    id: "SHELL-FOOTER-001",
    priority: "P1",
    area: "shell",
    route: "included routes plus auth, error, and download exclusions",
    roles: ["Admin"],
    action:
      "Reach page-ending copyright/version metadata and open current-page feedback; preserve one homepage footer, approved contact protocols, and auth/error/download exclusions.",
    coverage: "automated",
    acceptanceIds: ["SHELL-FOOTER-001"],
    specFiles: [
      "e2e/acceptance/shell-navigation.acceptance.spec.ts",
      "src/config/appFooterConfig.test.ts",
      "src/components/common/AppFooter.test.tsx",
      "src/App.test.tsx"
    ],
    assertions: ["ui", "screenshot"]
  },
  {
    id: "SHELL-DISCOVERY-001",
    priority: "P1",
    area: "shell",
    route: "/",
    roles: ["Admin"],
    action: "See only allowlisted workflows on sidebar and homepage discovery surfaces; open hidden workflows by deep link.",
    coverage: "future",
    acceptanceIds: ["SHELL-DISCOVERY-001"],
    specFiles: [
      "src/domain/workflowDiscovery.test.ts",
      "src/App.test.tsx",
      "src/linear-template/SubAppEntryRow.test.tsx",
      "src/linear-template/PlatformFlowSection.test.tsx"
    ],
    assertions: ["ui", "screenshot"],
    deferralReason:
      "Covered by unit tests and playwright-cli evidence under work/ui-checks/workflow-discovery/; no dedicated e2e acceptance spec in this slice."
  },
  {
    id: "PARAM-REASON-001",
    priority: "P0",
    area: "parameters",
    route: "/parameters",
    roles: ["Hardware User"],
    action: "Block blank draft reasons before API submission.",
    coverage: "automated",
    acceptanceIds: ["PARAM-REASON-001"],
    specFiles: ["e2e/acceptance/parameters-negative.acceptance.spec.ts"],
    assertions: ["ui"]
  },
  {
    id: "PARAM-ASSIGNEE-001",
    priority: "P0",
    area: "parameters",
    route: "/parameters",
    roles: ["Software User"],
    action: "Default every workflow assignee slot to an eligible active user.",
    coverage: "automated",
    acceptanceIds: ["PARAM-ASSIGNEE-001"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    assertions: ["ui"]
  },
  {
    id: "PARAM-ASSIGNEE-002",
    priority: "P0",
    area: "parameters",
    route: "/parameters",
    roles: ["Software User"],
    action: "Hide inactive, guest, admin-only, and role-ineligible users from assignee dropdowns.",
    coverage: "automated",
    acceptanceIds: ["PARAM-ASSIGNEE-002"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    assertions: ["ui"]
  },
  {
    id: "PARAM-ASSIGNEE-003",
    priority: "P0",
    area: "parameters",
    route: "/api/v1/parameter-submission-rounds",
    roles: ["Hardware User"],
    action: "Reject forced invalid workflow assignees at the API boundary.",
    coverage: "automated",
    acceptanceIds: ["PARAM-ASSIGNEE-003"],
    specFiles: ["e2e/acceptance/parameters-negative.acceptance.spec.ts"],
    assertions: ["api"]
  },
  {
    id: "PARAM-HAPPY-001",
    priority: "P0",
    area: "parameters",
    route: "/parameters",
    roles: ["Hardware User", "Hardware Committer", "Software Committer", "Software User", "Admin"],
    action: "Search a semantic binding, create a typed draft, submit it, review by assigned roles, merge, persist, and audit the writeback.",
    coverage: "automated",
    acceptanceIds: ["PARAM-HAPPY-001"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit"]
  },
  {
    id: "PARAM-HOME-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-home",
    roles: ["Admin"],
    action: "At PC 1440x900, load parameter-home dashboard summary and hotspots APIs, render insight sections, switch time window and hotspot dimension in-page, and keep the retained Xiaoze FAB from overlapping dashboard content.",
    coverage: "automated",
    acceptanceIds: ["PARAM-HOME-001"],
    specFiles: ["e2e/acceptance/parameter-home.acceptance.spec.ts"],
    assertions: ["ui", "api"]
  },
  {
    id: "PARAM-ADMIN-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin",
    roles: ["Admin"],
    action: "Open parameter admin import preview and audit drawer.",
    coverage: "automated",
    acceptanceIds: ["PARAM-ADMIN-001"],
    specFiles: ["e2e/acceptance/parameters.acceptance.spec.ts"],
    assertions: ["ui", "audit"]
  },
  {
    id: "PARAM-ADMIN-002",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin",
    roles: ["Admin"],
    action: "Run the five-step parameter import wizard through target project selection, multi-format upload, per-row review, batch preview, and apply.",
    coverage: "automated",
    acceptanceIds: ["PARAM-ADMIN-002"],
    specFiles: ["e2e/acceptance/parameter-import-wizard.acceptance.spec.ts"],
    assertions: ["ui", "audit"]
  },
  {
    id: "PARAM-ADMIN-003",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/projects",
    roles: ["Admin"],
    action:
      "At PC 1440x900, use the Admin project DataTable to preserve URL q/status/sort through reload, Back, Forward, and popstate; search, filter, sort, paginate, enter a row by keyboard, and use isolated edit/delete actions without page overflow.",
    coverage: "automated",
    acceptanceIds: ["PARAM-ADMIN-003"],
    specFiles: ["e2e/acceptance/parameter-admin-projects.acceptance.spec.ts"],
    assertions: ["ui", "api", "screenshot"]
  },
  {
    id: "PROJ-REVIEW-ROLES-001",
    priority: "P0",
    area: "parameters",
    route: "/parameter-admin/projects/:projectId/review-roles",
    roles: ["Admin"],
    action:
      "Configure, add, and confirm project review roles (hardware-committer, software-committer, software-user) from the review-roles page, including deep-link entry and member search.",
    coverage: "automated",
    acceptanceIds: ["PROJ-REVIEW-ROLES-001"],
    specFiles: ["e2e/acceptance/project-review-roles.acceptance.spec.ts"],
    assertions: ["ui", "api", "screenshot"]
  },
  {
    id: "PROJ-REVIEW-READINESS-001",
    priority: "P0",
    area: "parameters",
    route: "/parameters",
    roles: ["Software User", "Admin"],
    action:
      "Detect missing project review roles on the parameter workbench, block draft submission with actionable badges, retain staged drafts, and expose the review-roles configuration link to Admins or a contact notice to non-admins.",
    coverage: "automated",
    acceptanceIds: ["PROJ-REVIEW-READINESS-001"],
    specFiles: ["e2e/acceptance/project-review-roles.acceptance.spec.ts"],
    assertions: ["ui", "api"]
  },
  {
    id: "PARAM-INIT-WIZARD-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin",
    roles: ["Admin"],
    action: "Complete the project parameter initialization wizard with sources and selection into pending review.",
    coverage: "future",
    acceptanceIds: ["PARAM-INIT-WIZARD-001"],
    specFiles: [
      "src/ProjectParameterInitializationWizard.test.tsx",
      "src/appReducer.parameterAdmin.test.ts",
      "server/modules/parameters/initializationService.test.ts"
    ],
    assertions: ["ui", "api", "audit", "screenshot"],
    deferralReason:
      "Unit/reducer/server cover submit→pending; playwright-cli evidence under work/ui-checks/param-init/; full browser e2e follows after semantic wizard binding picker lands."
  },
  {
    id: "PARAM-INIT-EMPTY-001",
    priority: "P1",
    area: "parameters",
    route: "/api/v1/parameters/projects/:projectId/initialization",
    roles: ["Admin"],
    action: "Submit and approve an explicit empty-library initialization to initialized with zero bindings.",
    coverage: "future",
    acceptanceIds: ["PARAM-INIT-EMPTY-001"],
    specFiles: [
      "src/infrastructure/mock/mockParameterInitializationRepository.test.ts",
      "server/modules/parameters/initializationService.test.ts"
    ],
    assertions: ["api", "db", "audit"],
    deferralReason:
      "Server and mock Port tests cover empty approve; dedicated e2e API+UI path follows with wizard empty-mode CTA."
  },
  {
    id: "PARAM-INIT-REVIEW-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-review",
    roles: ["Admin"],
    action: "Approve a pending initialization review and unlock the project with materialized bindings.",
    coverage: "future",
    acceptanceIds: ["PARAM-INIT-REVIEW-001"],
    specFiles: ["src/App.tsx", "server/modules/parameters/initializationService.test.ts"],
    assertions: ["ui", "api", "db", "audit"],
    deferralReason:
      "API-mode App handlers call Port approve; server materialize + audit covered in initializationService tests; full browser evidence follows."
  },
  {
    id: "PARAM-INIT-REJECT-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-review",
    roles: ["Admin"],
    action: "Reject initialization with a required reason and allow creator revision.",
    coverage: "future",
    acceptanceIds: ["PARAM-INIT-REJECT-001"],
    specFiles: ["src/appReducer.parameterAdmin.test.ts", "server/modules/parameters/initializationService.test.ts"],
    assertions: ["ui", "api", "audit"],
    deferralReason:
      "Reducer and server reject paths covered; dedicated browser reject/resubmit e2e follows."
  },
  {
    id: "PARAM-INIT-LOCK-001",
    priority: "P1",
    area: "parameters",
    route: "/parameters",
    roles: ["Software User", "Admin"],
    action: "Confirm non-initialized projects cannot submit normal typed binding change rounds.",
    coverage: "automated",
    acceptanceIds: ["PARAM-INIT-LOCK-001"],
    specFiles: [
      "e2e/acceptance/parameter-initialization-lock.acceptance.spec.ts",
      "src/ParametersPage.test.tsx",
      "server/modules/parameters/service.test.ts"
    ],
    assertions: ["ui", "api"]
  },
  {
    id: "PROJ-OPS-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/projects/:projectId/configuration",
    roles: ["Admin"],
    action:
      "Superseded by PROJ-CONFIG-CUTOVER-001: at PC 1440x900, legacy deep links redirect to equivalent workbench contexts; unknown project ids still show not-found.",
    coverage: "automated",
    acceptanceIds: ["PROJ-OPS-001", "PROJ-CONFIG-CUTOVER-001"],
    specFiles: [
      "e2e/acceptance/project-configuration-workbench.acceptance.spec.ts",
      "src/ParameterAdminNextPage.test.tsx",
      "src/components/parameter-admin-next/projectOperationsCutover.test.ts"
    ],
    assertions: ["ui", "screenshot"],
  },
  {
    id: "PROJ-OPS-002",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/projects/:projectId/configuration",
    roles: ["Admin"],
    action:
      "Superseded by PROJ-CONFIG-READ-001 / PROJ-CONFIG-CUTOVER-001: the PC 1440x900 workbench layout has no clipping or page-level horizontal overflow.",
    coverage: "automated",
    acceptanceIds: ["PROJ-OPS-002", "PROJ-CONFIG-READ-001", "PROJ-CONFIG-CUTOVER-001"],
    specFiles: ["e2e/acceptance/project-configuration-workbench.acceptance.spec.ts"],
    assertions: ["ui", "screenshot"],
  },
  {
    id: "PROJ-OPS-003",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/projects/:projectId/configuration",
    roles: ["Admin"],
    action:
      "Superseded by PROJ-CONFIG-BASELINE-001 / PROJ-CONFIG-OPS-001 / PROJ-CONFIG-CONFLICT-001: at PC 1440x900, baseline, membership, and conflict confirmations remain in workbench source context.",
    coverage: "automated",
    acceptanceIds: [
      "PROJ-OPS-003",
      "PROJ-CONFIG-BASELINE-001",
      "PROJ-CONFIG-OPS-001",
      "PROJ-CONFIG-CONFLICT-001"
    ],
    specFiles: ["e2e/acceptance/project-configuration-workbench.acceptance.spec.ts"],
    assertions: ["ui", "api", "screenshot"]
  },
  {
    id: "PROJ-CONFIG-READ-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/projects/:projectId/configuration",
    roles: ["Admin"],
    action:
      "At PC 1440x900, enter from the project list, resolve URL/default Config-set context, distinguish member and ungrouped files, select an active DTS source, and exercise tree/inspector/task sheets.",
    coverage: "automated",
    acceptanceIds: ["PROJ-CONFIG-READ-001"],
    specFiles: ["e2e/acceptance/project-configuration-workbench.acceptance.spec.ts"],
    assertions: ["ui", "api", "screenshot"]
  },
  {
    id: "PROJ-CONFIG-SOURCE-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/projects/:projectId/configuration",
    roles: ["Admin"],
    action:
      "Select structure nodes/properties to focus source spans, run unified search grouped by file with cross-file navigation, restore node/property/sourceMode deep links, and retry failed structure reads independently.",
    coverage: "automated",
    acceptanceIds: ["PROJ-CONFIG-SOURCE-001"],
    specFiles: ["e2e/acceptance/project-configuration-workbench.acceptance.spec.ts"],
    assertions: ["ui", "api", "screenshot"]
  },
  {
    id: "PROJ-CONFIG-INSPECT-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/projects/:projectId/configuration",
    roles: ["Admin"],
    action:
      "Inspect config-set/file/node/property context, walk inspector back while preserving source, browse immutable file history with download, enter history/diff source modes with restore, and verify overlay vs persistent inspector layout.",
    coverage: "automated",
    acceptanceIds: ["PROJ-CONFIG-INSPECT-001"],
    specFiles: ["e2e/acceptance/project-configuration-workbench.acceptance.spec.ts"],
    assertions: ["ui", "api", "screenshot"]
  },
  {
    id: "PROJ-CONFIG-CANDIDATE-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/projects/:projectId/configuration",
    roles: ["Admin"],
    action:
      "Upload a candidate file version, review impact evidence in candidate source/inspector, observe parse-failure diagnostics with abandon, and confirm active version plus Config set membership stay unchanged.",
    coverage: "automated",
    acceptanceIds: ["PROJ-CONFIG-CANDIDATE-001"],
    specFiles: ["e2e/acceptance/project-configuration-workbench.acceptance.spec.ts"],
    assertions: ["ui", "api", "screenshot"]
  },
  {
    id: "PROJ-CONFIG-EDIT-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/projects/:projectId/configuration",
    roles: ["Admin"],
    action:
      "Select an editable property into the typed inspector, accumulate session-changes with shared tree/gutter identity, validate and submit a selected subset through submitStructuredEdits on the shared pre-cutover acceptance DB, while the source canvas stays read-only. Permission denial and submit-failure draft retention are proven by component tests.",
    coverage: "automated",
    acceptanceIds: ["PROJ-CONFIG-EDIT-001"],
    specFiles: ["e2e/acceptance/project-configuration-workbench.acceptance.spec.ts"],
    assertions: ["ui", "api", "screenshot"]
  },
  {
    id: "PROJ-CONFIG-DRAFT-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/projects/:projectId/configuration",
    roles: ["Admin"],
    action:
      "Edit a property into the session dock, restore compatible drafts and reason after reload when the base matches, confirm leave when dirty, prove stale-base blocks validate/submit via localStorage base mutation while drafts stay inspectable, and prove logout clears drafts on the next sign-in. Cross-user/org/project isolation is covered by component/storage tests.",
    coverage: "automated",
    acceptanceIds: ["PROJ-CONFIG-DRAFT-001"],
    specFiles: ["e2e/acceptance/project-configuration-workbench.acceptance.spec.ts"],
    assertions: ["ui", "api", "screenshot"]
  },
  {
    id: "PROJ-CONFIG-ACTIVITY-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/projects/:projectId/configuration",
    roles: ["Admin"],
    action:
      "Open Activity from the command bar, read scoped server audit events in product language, restore targetable workbench context or fail gracefully, and keep toast + timeline refresh without a permanent audit banner.",
    coverage: "automated",
    acceptanceIds: ["PROJ-CONFIG-ACTIVITY-001"],
    specFiles: ["e2e/acceptance/project-configuration-workbench.acceptance.spec.ts"],
    assertions: ["ui", "api", "screenshot"]
  },
  {
    id: "PROJ-CONFIG-ACTIVATE-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/projects/:projectId/configuration",
    roles: ["Admin"],
    action:
      "Activate ready existing-file and new-file candidates with impact confirmation and expected-current-version CAS; prove stale-base preserves Working configuration and requires recompute; never activate blocked/failed/abandoned/stale.",
    coverage: "automated",
    acceptanceIds: ["PROJ-CONFIG-ACTIVATE-001"],
    specFiles: ["e2e/acceptance/project-configuration-workbench.acceptance.spec.ts"],
    assertions: ["ui", "api", "screenshot"]
  },
  {
    id: "PROJ-CONFIG-OPS-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/projects/:projectId/configuration",
    roles: ["Admin"],
    action:
      "Create/configure a Config set with validation and duplicate-name handling, add/remove members with role and sortOrder plus ConfirmDialog blast-radius, keep ungrouped files outside Working/Release until assigned, run manual sync with task-dock evidence, export from the command context, and exercise empty-set upload/assignment without auto-activation plus non-admin denial with read context retained.",
    coverage: "automated",
    acceptanceIds: ["PROJ-CONFIG-OPS-001"],
    specFiles: ["e2e/acceptance/project-configuration-workbench.acceptance.spec.ts"],
    assertions: ["ui", "api", "screenshot"]
  },

  {
    id: "PROJ-CONFIG-CONFLICT-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/projects/:projectId/configuration",
    roles: ["Admin"],
    action:
      "Resolve a file/UI draft source conflict from the canonical candidate page with equal-weight file and draft outcomes; the decision is frozen into the reviewed request and the review approves, rejects, withdraws or refuses drift.",
    coverage: "automated",
    acceptanceIds: ["PROJ-CONFIG-CONFLICT-001"],
    specFiles: ["e2e/acceptance/b906-canonical-conflict-decision.acceptance.spec.ts"],
    assertions: ["ui", "api", "screenshot"]
  },
  {
    id: "PROJ-CONFIG-READINESS-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/projects/:projectId/configuration",
    roles: ["Admin"],
    action:
      "At PC 1440x900, inspect the server-owned release readiness summary in the command bar; open Issues dock remediations; prove create/release stay fail-closed when blocked, unavailable, stale, or local session dirty; confirm the UI does not invent permission from client counts.",
    coverage: "automated",
    acceptanceIds: ["PROJ-CONFIG-READINESS-001"],
    specFiles: ["e2e/acceptance/project-configuration-workbench.acceptance.spec.ts"],
    assertions: ["ui", "api", "screenshot"]
  },
  {
    id: "PROJ-CONFIG-BASELINE-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/projects/:projectId/configuration",
    roles: ["Admin"],
    action:
      "At PC 1440x900, create, compare, acknowledge warnings, release, and restore baselines in the configuration workbench source context; preview restore blast radius; prove atomic restore leaves the released tip unchanged and refreshes readiness.",
    coverage: "automated",
    acceptanceIds: ["PROJ-CONFIG-BASELINE-001"],
    specFiles: ["e2e/acceptance/project-configuration-workbench.acceptance.spec.ts"],
    assertions: ["ui", "api", "screenshot"]
  },
  {
    id: "PROJ-CONFIG-REVISION-GATE-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/projects/:projectId/configuration",
    roles: ["Admin"],
    action:
      "List real config-set revisions through the topology seam, select a listed id, run validateRevision, and acknowledge requiresConfirmation on the baseline-release ConfirmDialog. Do not invent a teaching revision id.",
    coverage: "future",
    acceptanceIds: ["PROJ-CONFIG-REVISION-GATE-001"],
    specFiles: [
      "e2e/acceptance/config-set-revision-gate.acceptance.spec.ts",
      "src/components/project-configuration-workbench/ProjectConfigurationWorkbench.test.tsx",
      "src/application/project-configuration/configRevisionGateSession.test.ts",
      "src/infrastructure/mock/mockParameterTopologyRepository.test.ts",
      "src/infrastructure/http/parameterTopologyClient.test.ts",
      "server/modules/parameter-topology/service.test.ts",
      "server/modules/parameter-topology/routes.test.ts"
    ],
    deferralReason:
      "Unit/server/mock coverage plus playwright-cli evidence under work/ui-checks/td-057-config-set-revision-gate/. A blocking Playwright marker is deferred so this does not enlarge the shared pre-cutover CI acceptance suite (TD-079).",
    assertions: ["ui", "api"]
  },
  {
    id: "PROJ-CONFIG-CUTOVER-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/projects/:projectId/configuration",
    roles: ["Admin"],
    action:
      "At PC 1440x900, legacy /files|/config-sets|/structure|/conflicts deep links redirect to equivalent workbench contexts preserving focus query params; new links use only /configuration; the integrated cutover retains capability.",
    coverage: "automated",
    acceptanceIds: ["PROJ-CONFIG-CUTOVER-001"],
    specFiles: [
      "e2e/acceptance/project-configuration-workbench.acceptance.spec.ts",
      "src/ParameterAdminNextPage.test.tsx",
      "src/components/parameter-admin-next/projectOperationsCutover.test.ts"
    ],
    assertions: ["ui", "screenshot", "api"]
  },

  {
    id: "PARAM-ADMIN-DIALOG-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/projects",
    roles: ["Admin"],
    action:
      "Open the project edit, project delete, and governance confirmation dialogs and exercise focus entry, Tab containment, Escape with stacked dialogs, focus restore, and press-inside/release-outside.",
    coverage: "future",
    acceptanceIds: ["PARAM-ADMIN-DIALOG-001"],
    specFiles: ["src/components/common/ModalDialog.test.tsx"],
    assertions: ["ui", "screenshot"],
    deferralReason:
      "The modal contract is covered by unit tests on the shared primitive plus playwright-cli evidence; a keyboard-focused e2e spec follows."
  },
  {
    id: "PARAM-IMPORT-DTS-FULL-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin",
    roles: ["Admin"],
    action: "Parse a full .dts via parameter-import/parse-dts with @address module paths and reject /include/.",
    coverage: "automated",
    acceptanceIds: ["PARAM-IMPORT-DTS-FULL-001"],
    specFiles: ["e2e/acceptance/parameter-import-dts-td035.acceptance.spec.ts"],
    assertions: ["ui", "api"]
  },
  {
    id: "PARAM-IMPORT-REVIEW-META-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin",
    roles: ["Admin"],
    action: "Create an import preview with reviewMetadata.skippedRows and verify batch-import audit metadata.",
    coverage: "automated",
    acceptanceIds: ["PARAM-IMPORT-REVIEW-META-001"],
    specFiles: ["e2e/acceptance/parameter-import-dts-td035.acceptance.spec.ts"],
    assertions: ["api", "db", "audit"]
  },
  {
    id: "PARAM-DRAFT-EDIT-001",
    priority: "P1",
    area: "parameters",
    route: "/parameters",
    roles: ["Hardware User"],
    action: "Edit and remove draft items before final submission.",
    coverage: "automated",
    acceptanceIds: ["PARAM-DRAFT-EDIT-001"],
    specFiles: ["e2e/acceptance/parameters-negative.acceptance.spec.ts"],
    assertions: ["ui", "api", "db"]
  },
  {
    id: "PARAM-REJECT-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-review",
    roles: ["Hardware Committer", "Software Committer"],
    action: "Reject a parameter review and show status, reason, and audit evidence.",
    coverage: "automated",
    acceptanceIds: ["PARAM-REJECT-001"],
    specFiles: ["e2e/acceptance/parameters.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit"]
  },
  {
    id: "LOG-HAPPY-001",
    priority: "P0",
    area: "logs",
    route: "/logs",
    roles: ["Software User", "Software Committer", "Admin"],
    action: "Upload, complete analysis, inspect evidence, send feedback, archive, and handle unsupported files.",
    coverage: "automated",
    acceptanceIds: ["LOG-HAPPY-001"],
    specFiles: ["e2e/acceptance/log-analysis.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit"]
  },
  {
    id: "LOG-REANALYZE-001",
    priority: "P1",
    area: "logs",
    route: "/logs",
    roles: ["Software User", "Software Committer", "Admin"],
    action: "Rerun log analysis and verify a new run, progress, and audit record.",
    coverage: "automated",
    acceptanceIds: ["LOG-REANALYZE-001"],
    specFiles: ["e2e/acceptance/log-analysis.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit"]
  },
  {
    id: "LOG-DOMAIN-001",
    priority: "P1",
    area: "logs",
    route: "/log-admin",
    roles: ["Admin"],
    action: "Register a log domain in /log-admin governance and upload a log bound to that domain.",
    coverage: "automated",
    acceptanceIds: ["LOG-DOMAIN-001"],
    specFiles: ["e2e/acceptance/log-analysis.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit"]
  },
  {
    id: "LOG-SKILL-KNOWLEDGE-001",
    priority: "P1",
    area: "logs",
    route: "/log-admin/skills/:skillId",
    roles: ["Admin"],
    action: "List and unlink skill-draft knowledge, search published entries, upload multiple Markdown files as knowledge drafts, and explain disabled uploads without knowledge-edit permission.",
    coverage: "future",
    acceptanceIds: ["LOG-SKILL-KNOWLEDGE-001"],
    specFiles: ["e2e/acceptance/log-skill-knowledge.acceptance.spec.ts", "src/features/log-skills/KnowledgeSection.test.tsx"],
    assertions: ["ui", "api", "db", "audit", "screenshot"],
    deferralReason: "The focused browser spec is authored, but mandatory 1440x900 browser evidence remains pending: native Chromium bootstrap failed with MachPortRendezvous PermissionDenied, and CUA origin approval was explicitly user-declined. No browser interactions or screenshots were obtained. Actual retrieved revision provenance is asserted by PostgreSQL integration tests, not a deterministic browser model."
  },
  {
    id: "LOG-SKILL-CORRECTIONS-001",
    priority: "P1",
    area: "logs",
    route: "/log-admin/skills/:skillId",
    roles: ["Admin", "Platform Admin"],
    action: "Preview sourceVersion resolution and correct source labels and integration credential names in the selected organization.",
    coverage: "automated",
    acceptanceIds: ["LOG-SKILL-CORRECTIONS-001"],
    specFiles: ["e2e/acceptance/log-skill-corrections.acceptance.spec.ts", "server/modules/logs/sourceSnapshotRestore.integration.test.ts", "server/modules/logs/integrationCredentials.integration.test.ts"],
    assertions: ["ui", "api", "db", "audit"]
  },
  {
    id: "LOG-DOMAIN-KNOWLEDGE-001",
    priority: "P1",
    area: "logs",
    route: "/log-admin",
    roles: ["Admin"],
    action: "Link published knowledge entries to a log domain in /log-admin governance (published-only selection, replace-set save, audited).",
    coverage: "automated",
    acceptanceIds: ["LOG-DOMAIN-KNOWLEDGE-001"],
    specFiles: ["e2e/acceptance/log-analysis.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit"]
  },
  {
    id: "LOG-DEGRADED-001",
    priority: "P1",
    area: "logs",
    route: "/logs",
    roles: ["Software User", "Software Committer", "Admin"],
    action: "Force a provider outage so the analysis degrades to the rule engine and verify the visible degraded badge and provenance.",
    coverage: "automated",
    acceptanceIds: ["LOG-DEGRADED-001"],
    specFiles: ["e2e/acceptance/log-analysis.acceptance.spec.ts"],
    assertions: ["ui", "api", "db"]
  },
  {
    id: "LOG-FEEDBACK-INSIGHTS-001",
    priority: "P1",
    area: "logs",
    route: "/log-admin",
    roles: ["Admin"],
    action:
      "Submit log feedback and verify the /log-admin analysis-quality section aggregates helpful rate per domain x analysis source x prompt version for the selected time window.",
    coverage: "automated",
    acceptanceIds: ["LOG-FEEDBACK-INSIGHTS-001"],
    specFiles: ["e2e/acceptance/log-analysis.acceptance.spec.ts"],
    assertions: ["ui", "api", "db"]
  },
  {
    id: "LOG-EVAL-DRAFT-001",
    priority: "P1",
    area: "logs",
    route: "/log-admin",
    roles: ["Admin"],
    action:
      "Open a completed log record's drawer, export the eval-case annotation draft, verify the de-identification checklist dialog, and download case.yaml (deIdentified: false, rootCauseCategory TODO) plus log.txt.",
    coverage: "automated",
    acceptanceIds: ["LOG-EVAL-DRAFT-001"],
    specFiles: ["e2e/acceptance/log-analysis.acceptance.spec.ts"],
    assertions: ["ui"]
  },
  {
    id: "LOG-ARCHIVE-UPLOAD-001",
    priority: "P1",
    area: "logs",
    route: "/logs",
    roles: ["Software User", "Software Committer", "Admin"],
    action: "Upload a .gz compressed log through the upload dialog; the server unpacks it and analysis completes end to end.",
    coverage: "automated",
    acceptanceIds: ["LOG-ARCHIVE-UPLOAD-001"],
    specFiles: ["e2e/acceptance/log-analysis.acceptance.spec.ts"],
    assertions: ["ui", "api", "db"]
  },
  {
    id: "LOG-DOMAIN-WEBHOOK-001",
    priority: "P1",
    area: "logs",
    route: "/log-admin",
    roles: ["Admin"],
    action:
      "Configure a domain result webhook in /log-admin governance (URL + write-only secret + enabled, audited), run a domain-bound analysis to completion, verify the receiver got a signed payload, and see the delivered attempt in the recent-deliveries list.",
    coverage: "automated",
    acceptanceIds: ["LOG-DOMAIN-WEBHOOK-001"],
    specFiles: ["e2e/acceptance/log-analysis.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit"]
  },
  {
    id: "LOG-DOMAIN-MODEL-001",
    priority: "P1",
    area: "logs",
    route: "/log-admin",
    roles: ["Admin"],
    action:
      "Set a per-domain model override through the /log-admin domain form, verify it persists on the domain API/DB, and verify a domain-bound analysis records the override as the report's model provenance.",
    coverage: "automated",
    acceptanceIds: ["LOG-DOMAIN-MODEL-001"],
    specFiles: ["e2e/acceptance/log-analysis.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit"]
  },
  {
    id: "DEBUG-SIM-001",
    priority: "P0",
    area: "debugging",
    route: "/node-debugging",
    roles: ["Hardware Committer", "Admin"],
    action: "Browse a module subtree, then read, write, display an alternate readback without equality judgment, rollback, and audit simulator node changes, including complex JSON value metadata.",
    coverage: "automated",
    acceptanceIds: ["DEBUG-SIM-001"],
    specFiles: ["e2e/acceptance/debugging-simulator.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit"]
  },
  {
    id: "DEBUG-PERM-001",
    priority: "P1",
    area: "debugging",
    route: "/node-debugging",
    roles: ["Guest", "Hardware User", "Software User"],
    action: "Verify roles without write permission cannot perform node write operations.",
    coverage: "automated",
    acceptanceIds: ["DEBUG-PERM-001"],
    specFiles: ["e2e/acceptance/debugging-simulator.acceptance.spec.ts"],
    assertions: ["ui", "api"]
  },
  {
    id: "DEBUG-ADMIN-001",
    priority: "P1",
    area: "debugging",
    route: "/debugging-admin/nodes",
    roles: ["Admin"],
    action: "Create, edit, disable/re-enable, protocol-bind, cascade-delete node history, export, and import the logical-node catalog through production APIs, with database and audit evidence.",
    coverage: "automated",
    acceptanceIds: ["DEBUG-ADMIN-001"],
    specFiles: ["e2e/acceptance/debugging-admin.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit"]
  },
  {
    id: "DEBUG-ADMIN-846-CAPACITY",
    priority: "P1",
    area: "debugging",
    route: "/debugging-admin/nodes",
    roles: ["Admin"],
    action: "Export the complete node catalog, preview the file, import 2,001 nodes and 501 modules in one transaction, then re-read and re-export with semantic parity.",
    coverage: "automated",
    acceptanceIds: ["DEBUG-ADMIN-846-CAPACITY"],
    specFiles: ["e2e/acceptance/debugging-admin.acceptance.spec.ts"],
    assertions: ["api", "db", "audit"]
  },
  {
    id: "DEBUG-ADMIN-846-VIEWPORTS",
    priority: "P1",
    area: "debugging",
    route: "/debugging-admin/nodes",
    roles: ["Admin"],
    action: "Review the catalog import preview dialog at desktop, tablet and mobile widths, confirming the card fits, the confirm action stays reachable, and the classification and field differences render.",
    coverage: "automated",
    acceptanceIds: ["DEBUG-ADMIN-846-VIEWPORTS"],
    specFiles: ["e2e/acceptance/debugging-admin.acceptance.spec.ts"],
    assertions: ["ui", "api"]
  },
  {
    id: "DEBUG-ADMIN-846-GUARD",
    priority: "P1",
    area: "debugging",
    route: "/debugging-admin/nodes",
    roles: ["Admin", "Guest Viewer"],
    action: "Preview a catalog file, reject a stale preview digest and a raw document, deny non-admins, reject a document above the 20 MiB contract, and roll back every write after an injected mid-import failure.",
    coverage: "automated",
    acceptanceIds: ["DEBUG-ADMIN-846-GUARD"],
    specFiles: ["e2e/acceptance/debugging-admin.acceptance.spec.ts"],
    assertions: ["api", "db"]
  },
  {
    id: "BRIDGE-WIN-001",
    priority: "P1",
    area: "debugging",
    route: "/node-debugging",
    roles: ["Hardware Committer", "Admin"],
    action: "Use the Windows-first local bridge panel to download, pair, and reconnect local debugging targets.",
    coverage: "future",
    acceptanceIds: ["BRIDGE-WIN-001"],
    specFiles: [
      "e2e/acceptance/local-device-bridge.acceptance.spec.ts",
      "e2e/acceptance/local-device-bridge.acceptance.spec.ts"
    ],
    assertions: ["ui", "api"],
    deferralReason: "Requires a real Windows bridge runtime and localhost health endpoint orchestration in acceptance."
  },
  {
    id: "BRIDGE-HDC-001",
    priority: "P1",
    area: "debugging",
    route: "/node-debugging",
    roles: ["Hardware Committer", "Admin"],
    action: "Run real paired-bridge HDC detect when DEVICE_BRIDGE_HDC_AVAILABLE is enabled.",
    coverage: "conditional",
    acceptanceIds: ["BRIDGE-HDC-001"],
    specFiles: ["e2e/acceptance/local-device-bridge.acceptance.spec.ts"],
    assertions: ["ui", "api"],
    deferralReason: "Requires a pre-paired bridge process, hdc on PATH, USB device, and DEVICE_BRIDGE_HDC_AVAILABLE=true."
  },
  {
    id: "DTS-RELOAD-DEPLOY-001",
    priority: "P0",
    area: "debugging",
    route: "/dts-reload",
    roles: ["Hardware Committer", "Admin"],
    action: "Deploy a validated reload overlay through a fake local device bridge (mount, pushFile, trigger, readKernelLog).",
    coverage: "automated",
    acceptanceIds: ["DTS-RELOAD-DEPLOY-001"],
    specFiles: ["e2e/acceptance/dts-reload-deploy.acceptance.spec.ts"],
    assertions: ["api"]
  },
  {
    id: "DTS-RELOAD-KERNEL-001",
    priority: "P0",
    area: "debugging",
    route: "/dts-reload",
    roles: ["Hardware Committer", "Admin"],
    action: "Capture unjudged kernel log evidence after a successful reload trigger via debug.readKernelLog.",
    coverage: "automated",
    acceptanceIds: ["DTS-RELOAD-KERNEL-001"],
    specFiles: ["e2e/acceptance/dts-reload-deploy.acceptance.spec.ts"],
    assertions: ["api"]
  },
  {
    id: "DTS-RELOAD-VERIFY-001",
    priority: "P0",
    area: "debugging",
    route: "/dts-reload",
    roles: ["Hardware Committer", "Admin"],
    action:
      "After successful trigger, read bound parameters via debug.readNode. The acceptance spec asserts the unbound path (no debug.readNode, run stays unverifiable); graduation to verified/contradicted is asserted by server tests.",
    coverage: "automated",
    acceptanceIds: ["DTS-RELOAD-VERIFY-001"],
    specFiles: [
      "e2e/acceptance/dts-reload-deploy.acceptance.spec.ts",
      "server/modules/dts-reload/deploy.test.ts"
    ],
    assertions: ["api"]
  },
  {
    id: "DTS-RELOAD-RESIDUE-001",
    priority: "P0",
    area: "debugging",
    route: "/dts-reload",
    roles: ["Hardware Committer", "Admin"],
    action:
      "Record reload residue after post-device-write terminals. The acceptance spec asserts residue is recorded and readable for the deployed device; the compensating restore-baseline run and clear-only-on-success rule are asserted by server tests.",
    coverage: "automated",
    acceptanceIds: ["DTS-RELOAD-RESIDUE-001"],
    specFiles: [
      "e2e/acceptance/dts-reload-deploy.acceptance.spec.ts",
      "server/modules/dts-reload/residue.test.ts",
      "server/modules/dts-reload/restoreBaseline.test.ts"
    ],
    assertions: ["api"]
  },
  {
    id: "DTS-RELOAD-DEPLOY-HW-001",
    priority: "P1",
    area: "debugging",
    route: "/dts-reload",
    roles: ["Hardware Committer", "Admin"],
    action: "Deploy a reload overlay to a real HDC target through a paired local device bridge.",
    coverage: "conditional",
    acceptanceIds: ["DTS-RELOAD-DEPLOY-HW-001"],
    specFiles: ["e2e/acceptance/dts-reload-deploy.acceptance.spec.ts"],
    assertions: ["api"],
    deferralReason: "Requires DEVICE_BRIDGE_HDC_AVAILABLE=true, a paired bridge with mountTarget/pushFile/readKernelLog, USB device, and an approved lab reload destination."
  },
  {
    id: "DTS-RELOAD-HANDOFF-001",
    priority: "P1",
    area: "debugging",
    route: "/dts-reload",
    roles: ["Hardware Committer", "Admin"],
    action: "Carry a selected binding set from the parameter workbench into /dts-reload via ?project=&bindingIds= without dumping the full table into the reload batch.",
    coverage: "automated",
    acceptanceIds: ["DTS-RELOAD-HANDOFF-001"],
    specFiles: ["e2e/acceptance/dts-reload-handoff.acceptance.spec.ts"],
    assertions: ["ui"]
  },
  {
    id: "DTS-RELOAD-PROMOTE-001",
    priority: "P1",
    area: "debugging",
    route: "/dts-reload",
    roles: ["Hardware Committer", "Admin"],
    action: "Use the API to promote selected stored debug values from a successful ordinary reload run into parameter drafts, then stop (no change request, no auto-submit).",
    coverage: "automated",
    acceptanceIds: ["DTS-RELOAD-PROMOTE-001"],
    specFiles: [
      "e2e/acceptance/dts-reload-promote.acceptance.spec.ts",
      "server/modules/dts-reload/promote.test.ts",
      "src/features/dts-reload/DtsReloadPage.test.tsx"
    ],
    assertions: ["ui", "api"]
  },
  {
    id: "HDC-LAB-001",
    priority: "P1",
    area: "debugging",
    route: "/node-debugging",
    roles: ["Hardware Committer", "Admin"],
    action: "Run the real HDC device-lab read/write smoke when explicitly enabled.",
    coverage: "conditional",
    acceptanceIds: ["HDC-LAB-001"],
    specFiles: ["e2e/acceptance/hdc-device-lab.acceptance.spec.ts"],
    assertions: ["ui", "api", "audit"],
    deferralReason: "Requires DEBUG_DEVICE_GATEWAY_MODE=hdc and HDC_DEVICE_LAB_AVAILABLE=true with hardware attached."
  },
  {
    id: "ADB-LAB-001",
    priority: "P1",
    area: "debugging",
    route: "/node-debugging",
    roles: ["Hardware Committer", "Admin"],
    action: "Run the real ADB device-lab read-only smoke when explicitly enabled, with optional write/readback/rollback.",
    coverage: "conditional",
    acceptanceIds: ["ADB-LAB-001"],
    specFiles: ["e2e/acceptance/adb-device-lab.acceptance.spec.ts"],
    assertions: ["ui", "api", "audit"],
    deferralReason: "Requires DEBUG_DEVICE_GATEWAY_MODE=adb, ADB_DEVICE_LAB_AVAILABLE=true, exactly one ready ADB device, one ADB inventory row, and one shared default ADB smoke binding."
  },
  {
    id: "XIAOZE-PERCEPTION-001",
    priority: "P0",
    area: "agent",
    route: "/parameters",
    roles: ["Admin"],
    action: "Ask Xiaoze a grounded read-only question on a workflow page.",
    coverage: "automated",
    acceptanceIds: ["XIAOZE-PERCEPTION-001"],
    specFiles: ["e2e/acceptance/xiaoze-perception.acceptance.spec.ts"],
    assertions: ["ui", "api"]
  },
  {
    id: "XIAOZE-PERCEPTION-AUTHZ-001",
    priority: "P0",
    area: "agent",
    route: "/parameters",
    roles: ["Guest"],
    action: "Reject out-of-scope Xiaoze questions without leaking protected data.",
    coverage: "automated",
    acceptanceIds: ["XIAOZE-PERCEPTION-AUTHZ-001"],
    specFiles: ["e2e/acceptance/xiaoze-perception.acceptance.spec.ts"],
    assertions: ["ui", "api"]
  },
  {
    id: "XIAOZE-POPUP-MOVE-001",
    priority: "P1",
    area: "agent",
    route: "/parameters",
    roles: ["Admin"],
    action: "Drag the Xiaoze launcher while closed, move launcher and popup together while open, resize and restore the popup, and keep it open while operating and navigating the page; retain the mobile full-screen presentation.",
    coverage: "automated",
    acceptanceIds: ["XIAOZE-POPUP-MOVE-001"],
    specFiles: ["e2e/acceptance/xiaoze-popup-layout.acceptance.spec.ts"],
    assertions: ["ui"]
  },
  {
    id: "XIAOZE-ACTION-APPROVE-001",
    priority: "P1",
    area: "agent",
    route: "/parameters",
    roles: ["Admin"],
    action: "Approve a Xiaoze parameter change and persist agent-audited change request.",
    coverage: "automated",
    acceptanceIds: ["XIAOZE-ACTION-APPROVE-001"],
    specFiles: ["e2e/acceptance/xiaoze-action.acceptance.spec.ts"],
    assertions: ["api", "audit"]
  },
  {
    id: "XIAOZE-APPROVAL-CARD-001",
    priority: "P0",
    area: "agent",
    route: "/parameters",
    roles: ["Admin"],
    action: "Open the Xiaoze chat in the browser, trigger a parameter-change approval, and approve from the card while the chat stays open.",
    coverage: "automated",
    acceptanceIds: ["XIAOZE-APPROVAL-CARD-001"],
    specFiles: ["e2e/acceptance/xiaoze-action.acceptance.spec.ts"],
    // The outcome is asserted against the database (open change-request count),
    // not through a captured API exchange.
    assertions: ["ui", "db"]
  },
  {
    id: "XIAOZE-ACTION-EDITEDARGS-001",
    priority: "P1",
    area: "agent",
    route: "/parameters",
    roles: ["Admin"],
    action: "Approve a Xiaoze parameter change with edited arguments and persist the edited payload.",
    coverage: "automated",
    acceptanceIds: ["XIAOZE-ACTION-EDITEDARGS-001"],
    specFiles: ["e2e/acceptance/xiaoze-action.acceptance.spec.ts"],
    assertions: ["api", "audit"]
  },
  {
    id: "XIAOZE-ACTION-REJECT-001",
    priority: "P1",
    area: "agent",
    route: "/parameters",
    roles: ["Admin"],
    action: "Reject a Xiaoze parameter change without creating a change request.",
    coverage: "automated",
    acceptanceIds: ["XIAOZE-ACTION-REJECT-001"],
    specFiles: ["e2e/acceptance/xiaoze-action.acceptance.spec.ts"],
    assertions: ["api"]
  },
  {
    id: "XIAOZE-ACTION-RESUME-001",
    priority: "P1",
    area: "agent",
    route: "/parameters",
    roles: ["Admin"],
    action: "Resume an approved Xiaoze AG-UI native mutating action without reopening a change request.",
    coverage: "automated",
    acceptanceIds: ["XIAOZE-ACTION-RESUME-001"],
    specFiles: ["e2e/acceptance/xiaoze-action.acceptance.spec.ts"],
    assertions: ["api"]
  },
  {
    id: "XIAOZE-ACTION-EDITEDARGS-001",
    priority: "P1",
    area: "agent",
    route: "/parameters",
    roles: ["Admin"],
    action: "Approve a Xiaoze mutating action with edited arguments; the executed tool call uses the edited payload.",
    coverage: "automated",
    acceptanceIds: ["XIAOZE-ACTION-EDITEDARGS-001"],
    specFiles: ["e2e/acceptance/xiaoze-action.acceptance.spec.ts"],
    assertions: ["api"]
  },
  {
    id: "XIAOZE-ACTION-AUTHZ-001",
    priority: "P1",
    area: "agent",
    route: "/parameters",
    roles: ["Guest"],
    action: "Deny Xiaoze mutating approval for users without parameter edit permission.",
    coverage: "automated",
    acceptanceIds: ["XIAOZE-ACTION-AUTHZ-001"],
    specFiles: ["e2e/acceptance/xiaoze-action.acceptance.spec.ts"],
    assertions: ["api"]
  },
  {
    id: "XIAOZE-APPROVAL-EXEC-FAIL-001",
    priority: "P1",
    area: "agent",
    route: "/parameters",
    roles: ["Admin"],
    action: "After an approved Xiaoze tool fails to execute, see a Chinese assistant failure bubble, keep the thread usable, and start a new conversation without a pending interrupt.",
    coverage: "future",
    acceptanceIds: ["XIAOZE-APPROVAL-EXEC-FAIL-001"],
    specFiles: ["e2e/acceptance/xiaoze-action.acceptance.spec.ts"],
    assertions: ["ui", "api"],
    deferralReason:
      "A true browser path needs a stale-working-tip / unresolvable-overlay fixture that is too brittle for this slice. Graph, orchestrator, and AG-UI assembly tests are the blocking gate; this ID is an honest planned stub."
  },
  {
    id: "XIAOZE-PLAN-MULTISTEP-001",
    priority: "P2",
    area: "agent",
    route: "/parameters",
    roles: ["Admin"],
    action: "Complete a multi-step Xiaoze plan through approval and checkpoint resume.",
    coverage: "automated",
    acceptanceIds: ["XIAOZE-PLAN-MULTISTEP-001"],
    specFiles: ["e2e/acceptance/xiaoze-planning.acceptance.spec.ts"],
    assertions: ["api"]
  },
  {
    id: "XIAOZE-PROACTIVE-001",
    priority: "P2",
    area: "agent",
    route: "/parameters",
    roles: ["Admin"],
    action: "Surface opt-in grounded proactive suggestions on a workflow page.",
    coverage: "automated",
    acceptanceIds: ["XIAOZE-PROACTIVE-001"],
    specFiles: ["e2e/acceptance/xiaoze-planning.acceptance.spec.ts"],
    assertions: ["api"]
  },
  {
    id: "PERM-GOV-001",
    priority: "P0",
    area: "permissions",
    route: "/organization/members",
    roles: ["Admin"],
    action: "Load user governance, show role/status, and prevent active Admin self-disable.",
    coverage: "automated",
    acceptanceIds: ["PERM-GOV-001"],
    specFiles: ["e2e/acceptance/permissions.acceptance.spec.ts"],
    assertions: ["ui"]
  },
  {
    id: "PERM-MATRIX-001",
    priority: "P0",
    area: "permissions",
    route: "core routes",
    roles: ["Guest", "Hardware User", "Software User", "Hardware Committer", "Software Committer", "Admin"],
    action: "Enforce role inclusion rules for visible UI operations.",
    coverage: "automated",
    acceptanceIds: ["PERM-MATRIX-001"],
    specFiles: ["e2e/acceptance/permissions-matrix.acceptance.spec.ts"],
    assertions: ["ui"]
  },
  {
    id: "PERM-MATRIX-002",
    priority: "P0",
    area: "permissions",
    route: "/api/v1/parameter-submission-rounds",
    roles: ["Hardware User", "Hardware Committer", "Software Committer", "Software User", "Admin"],
    action: "Enforce role inclusion and project-scoped workflow eligibility in API-backed operations.",
    coverage: "automated",
    acceptanceIds: ["PERM-MATRIX-002"],
    specFiles: ["e2e/acceptance/permissions-matrix.acceptance.spec.ts"],
    assertions: ["api"]
  },
  {
    id: "PERM-USER-MGMT-001",
    priority: "P1",
    area: "permissions",
    route: "/organization/members → /knowledge-admin → /parameter-review",
    roles: ["Admin"],
    action: "Admin can create, update, or permanently delete a non-self user through backend governance APIs; deletion removes account-owned data, nulls retained-history user references, renders deleted attribution on knowledge and initialization-review surfaces, and denies non-Admin access.",
    coverage: "automated",
    acceptanceIds: ["PERM-USER-MGMT-001"],
    specFiles: ["e2e/acceptance/permissions.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit"]
  },
  {
    id: "ORG-ADMIN-RENAME-001",
    priority: "P1",
    area: "permissions",
    route: "/organization",
    roles: ["Admin"],
    action: "Admin can rename the home organization with audit evidence, and non-Admin rename is rejected.",
    coverage: "automated",
    acceptanceIds: ["ORG-ADMIN-RENAME-001"],
    specFiles: ["e2e/acceptance/permissions.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit"]
  },
  {
    id: "MOD-TREE-PARAM-001",
    priority: "P0",
    area: "parameters",
    route: "/parameter-admin",
    roles: ["Admin"],
    action: "Create nested parameter modules, assign a parameter to a child module, and filter by parent with subtree include.",
    coverage: "automated",
    acceptanceIds: ["MOD-TREE-PARAM-001"],
    specFiles: ["e2e/acceptance/hierarchical-modules.acceptance.spec.ts"],
    assertions: ["api", "db"]
  },
  {
    id: "MOD-TREE-PARAM-002",
    priority: "P0",
    area: "parameters",
    route: "/parameter-admin",
    roles: ["Admin"],
    action: "Move a parameter module to a new parent and reject cycle moves.",
    coverage: "automated",
    acceptanceIds: ["MOD-TREE-PARAM-002"],
    specFiles: ["e2e/acceptance/hierarchical-modules.acceptance.spec.ts"],
    assertions: ["api"]
  },
  {
    id: "MOD-TREE-DEBUG-001",
    priority: "P0",
    area: "debugging",
    route: "/debugging-admin/nodes",
    roles: ["Admin"],
    action: "Create nested debug node modules, assign a node to a child module, and filter by parent with subtree include.",
    coverage: "automated",
    acceptanceIds: ["MOD-TREE-DEBUG-001"],
    specFiles: ["e2e/acceptance/hierarchical-modules.acceptance.spec.ts"],
    assertions: ["api"]
  },
  {
    id: "MOD-TREE-AUTHZ-001",
    priority: "P0",
    area: "parameters",
    route: "/parameter-admin",
    roles: ["Hardware User", "Admin"],
    action: "Reject non-admin module tree mutations and deleting a parent with children; deleting a business leaf unsets its canonical Placements while retaining values.",
    coverage: "automated",
    acceptanceIds: ["MOD-TREE-AUTHZ-001"],
    specFiles: ["e2e/acceptance/hierarchical-modules.acceptance.spec.ts"],
    assertions: ["api"]
  },
  {
    id: "PARAM-FILE-UPLOAD-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/projects",
    roles: ["Admin"],
    action: "Upload a project parameter file and list it with version metadata.",
    coverage: "automated",
    acceptanceIds: ["PARAM-FILE-ADMIN-001"],
    specFiles: ["e2e/acceptance/parameter-files.acceptance.spec.ts"],
    assertions: ["ui", "api", "db"]
  },
  {
    id: "PARAM-FILE-SYNC-001",
    priority: "P1",
    area: "parameters",
    route: "/api/v1/projects/:projectId/parameter-files/:fileId/source-manual-sync/prepare",
    roles: ["Admin"],
    action: "Manual source sync prepares an ordered, proof-bound candidate that changes no Catalog value until a reviewer approves it.",
    coverage: "automated",
    acceptanceIds: ["PARAM-FILE-ADMIN-001"],
    specFiles: ["e2e/acceptance/b906-manual-sync-ui.acceptance.spec.ts"],
    assertions: ["ui", "api", "db"]
  },
  {
    id: "PARAM-FILE-RESOLVE-001",
    priority: "P1",
    area: "parameters",
    route: "/api/v2/projects/:projectId/parameter-value-change-requests/:requestId/conflict-decision",
    roles: ["Admin"],
    action: "Resolve a file/UI draft source conflict from the candidate page by keeping the file or UI draft value.",
    coverage: "automated",
    acceptanceIds: ["PARAM-FILE-CONFLICT-001"],
    specFiles: ["e2e/acceptance/b906-canonical-conflict-decision.acceptance.spec.ts"],
    assertions: ["ui", "api", "db"]
  },
  {
    id: "PARAM-FILE-ROLLBACK-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/projects/:projectId/configuration",
    roles: ["Admin"],
    action:
      "Restore a historical file version as current via ConfirmDialog; insert a new origin=rollback pointer version without rewinding history; show the operator display name instead of a raw user id.",
    coverage: "future",
    acceptanceIds: ["PARAM-FILE-ROLLBACK-001"],
    specFiles: [
      "e2e/acceptance/parameter-files.acceptance.spec.ts",
      "src/components/project-configuration-workbench/ProjectConfigurationWorkbench.test.tsx",
      "src/infrastructure/mock/mockParameterFileRepository.test.ts",
      "server/modules/parameter-files/service.test.ts"
    ],
    deferralReason:
      "Unit/server/mock coverage plus playwright-cli evidence under work/ui-checks/param-file-rollback/. A blocking Playwright marker is deferred so this does not enlarge the shared pre-cutover CI acceptance suite (TD-079).",
    assertions: ["ui", "api"]
  },
  {
    id: "PARAM-DTS-STRUCTURE-001",
    priority: "P1",
    area: "parameters",
    route: "/api/v1/projects/:projectId/parameter-files/:fileId/versions/:versionId/structure",
    roles: ["Admin"],
    action: "Read structured DTS nodes, typed properties, and phandle refs for a uploaded file version.",
    coverage: "automated",
    acceptanceIds: ["PARAM-DTS-STRUCTURE-001"],
    specFiles: ["e2e/acceptance/dts-structured.acceptance.spec.ts"],
    assertions: ["api"]
  },
  {
    id: "PARAM-DTS-EDIT-001",
    priority: "P1",
    area: "parameters",
    route: "/api/v1/projects/:projectId/parameter-files/:fileId/versions/:versionId/structure",
    roles: ["Admin"],
    action: "Confirm structure payload carries typed properties (valueType/rawText) consumed by StructuredValueEditor.",
    coverage: "automated",
    acceptanceIds: ["PARAM-DTS-EDIT-001"],
    specFiles: ["e2e/acceptance/dts-structured.acceptance.spec.ts"],
    assertions: ["api"]
  },
  {
    id: "PARAM-DTS-EDIT-002",
    priority: "P1",
    area: "parameters",
    route: "/api/v1/projects/:projectId/dts-structured-edits/submit",
    roles: ["Admin"],
    action: "Submit structured edits as change requests with rawText fidelity, advance review to merge, and verify CST writeback preserves rawText.",
    coverage: "automated",
    acceptanceIds: ["PARAM-DTS-EDIT-002"],
    specFiles: ["e2e/acceptance/dts-structured.acceptance.spec.ts"],
    assertions: ["api", "ui", "db"]
  },
  {
    id: "PARAM-DTS-CONFIGSET-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/projects",
    roles: ["Admin"],
    action: "Create a config set and baseline via API and open the configuration workbench (`/parameter-admin/projects/:id/configuration?inspector=config-set`).",
    coverage: "automated",
    acceptanceIds: ["PARAM-DTS-CONFIGSET-001"],
    specFiles: ["e2e/acceptance/dts-structured.acceptance.spec.ts"],
    assertions: ["ui", "api"]
  },
  {
    id: "PARAM-DTS-DIFF-001",
    priority: "P1",
    area: "parameters",
    route: "/api/v1/projects/:projectId/baselines/:baselineId/compare",
    roles: ["Admin"],
    action: "Compare a release baseline and surface structured member diffs / change-set payload.",
    coverage: "automated",
    acceptanceIds: ["PARAM-DTS-DIFF-001"],
    specFiles: ["e2e/acceptance/dts-structured.acceptance.spec.ts"],
    assertions: ["api", "ui"]
  },
  {
    id: "PARAM-DTS-SEARCH-001",
    priority: "P1",
    area: "parameters",
    route: "/api/v1/projects/:projectId/dts-search",
    roles: ["Admin"],
    action: "Search structured DTS nodes by path on the configuration workbench (`/parameter-admin/projects/:id/configuration`).",
    coverage: "automated",
    acceptanceIds: ["PARAM-DTS-SEARCH-001"],
    specFiles: ["e2e/acceptance/dts-structured.acceptance.spec.ts"],
    assertions: ["ui", "api"]
  },
  {
    id: "PARAM-DTS-IMPACT-001",
    priority: "P1",
    area: "parameters",
    route: "/api/v1/parameter-change-requests",
    roles: ["Admin", "Hardware Committer"],
    action: "Submit a source-bound parameter change and assert impact includes structural kinds when DTS facts exist.",
    coverage: "automated",
    acceptanceIds: ["PARAM-DTS-IMPACT-001"],
    specFiles: ["e2e/acceptance/dts-structured.acceptance.spec.ts"],
    assertions: ["api"]
  },
  {
    id: "PARAM-DTS-RBAC-001",
    priority: "P0",
    area: "parameters",
    route: "/api/v1/parameter-submission-rounds",
    roles: ["Hardware User", "Admin"],
    action: "Reject sensitive-node submits without parameter:edit-critical and assert critical agent deny semantics.",
    coverage: "automated",
    acceptanceIds: ["PARAM-DTS-RBAC-001"],
    specFiles: ["e2e/acceptance/dts-structured.acceptance.spec.ts"],
    assertions: ["api", "db"]
  },
  {
    id: "PCAT-CATALOG-DISCOVER-001",
    priority: "P0",
    area: "parameters",
    route: "/parameter-admin/specs",
    roles: ["User", "Org Admin", "Platform Admin", "Agent"],
    action: "Enter the only Parameter definitions destination and load one exact Catalog Release and its definition list.",
    coverage: "automated",
    acceptanceIds: ["PCAT-UI-01"],
    specFiles: ["e2e/acceptance/parameter-catalog.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit", "screenshot"]
  },
  {
    id: "PCAT-CATALOG-DEEP-LINK-001",
    priority: "P0",
    area: "parameters",
    route: "/parameter-admin/specs?subjectId=:subjectId&definitionId=:definitionId&catalogReleaseId=:catalogReleaseId",
    roles: ["User", "Org Admin"],
    action: "Reload and navigate Back and Forward while retaining opaque Subject, Definition, and exact Catalog Release selection.",
    coverage: "automated",
    acceptanceIds: ["PCAT-UI-02"],
    specFiles: ["e2e/acceptance/parameter-catalog.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit", "screenshot"]
  },
  {
    id: "PCAT-DEFINITION-DETAIL-001",
    priority: "P0",
    area: "parameters",
    route: "/parameter-admin/specs",
    roles: ["User", "Org Admin"],
    action: "Search and select a Subject and Definition, then inspect formal owner, current and pinned revision, safe usage, Registration, and Placement.",
    coverage: "automated",
    acceptanceIds: ["PCAT-UI-03"],
    specFiles: ["e2e/acceptance/parameter-catalog.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit", "screenshot"]
  },
  {
    id: "PCAT-REVIEW-RESOLVE-001",
    priority: "P0",
    area: "parameters",
    route: "/parameter-admin/specs",
    roles: ["Org Admin"],
    action: "Resolve register, restore, out-of-scope, and open-proposal Review Queue variants with exact release, ETag, idempotency, and Placement preconditions.",
    coverage: "automated",
    acceptanceIds: ["PCAT-UI-04"],
    specFiles: ["e2e/acceptance/parameter-catalog-governance.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit", "screenshot"]
  },
  {
    id: "PCAT-TIMELINE-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/specs",
    roles: ["Authorized reader"],
    action: "Page deterministic Catalog publication and revision facts together with only authorized governance and audit history.",
    coverage: "automated",
    acceptanceIds: ["PCAT-UI-05"],
    specFiles: ["e2e/acceptance/parameter-catalog.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit", "screenshot"]
  },
  {
    id: "PCAT-READY-ACTIONS-001",
    priority: "P0",
    area: "parameters",
    route: "/parameter-admin/specs",
    roles: ["User", "Org Admin", "Platform Admin", "Agent"],
    action: "Compare ready-state action affordances and server denials for every represented role while keeping the Catalog Release anchor visible.",
    coverage: "automated",
    acceptanceIds: ["PCAT-UI-06"],
    specFiles: ["e2e/acceptance/parameter-catalog.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit", "screenshot"]
  },
  {
    id: "PCAT-REGISTRATION-001",
    priority: "P0",
    area: "parameters",
    route: "/parameter-admin/specs",
    roles: ["Org Admin", "User", "Platform Admin", "Agent"],
    action: "Choose default-root or explicit-parent Placement for an unregistered Subject, register once, reload stable IDs, and prove all unauthorized roles are denied.",
    coverage: "automated",
    acceptanceIds: ["PCAT-UI-07"],
    specFiles: ["e2e/acceptance/parameter-catalog-governance.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit", "screenshot"]
  },
  {
    id: "PCAT-CATALOG-STATES-001",
    priority: "P0",
    area: "parameters",
    route: "/parameter-admin/specs",
    roles: ["Authorized reader"],
    action: "Exercise loading, error, no registrations, no definitions, no review work, and no filter match; disable writes while stale data remains visible.",
    coverage: "automated",
    acceptanceIds: ["PCAT-UI-08"],
    specFiles: ["e2e/acceptance/parameter-catalog.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit", "screenshot"]
  },
  {
    id: "PCAT-RETIRED-HISTORY-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/specs",
    roles: ["Authorized reader", "Org Admin"],
    action: "Read retired or deprecated Subject, Definition, Registration, and history, then attempt a prohibited new mutation.",
    coverage: "automated",
    acceptanceIds: ["PCAT-UI-09"],
    specFiles: ["e2e/acceptance/parameter-catalog.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit", "screenshot"]
  },
  {
    id: "PCAT-CONFLICT-RECONFIRM-001",
    priority: "P0",
    area: "parameters",
    route: "/parameter-admin/specs",
    roles: ["Org Admin", "Platform Admin"],
    action: "Trigger Catalog Release, ReviewItem ETag, Placement, and idempotency-fingerprint conflicts, preserve input, refresh evidence, and require reconfirmation.",
    coverage: "automated",
    acceptanceIds: ["PCAT-UI-10"],
    specFiles: ["e2e/acceptance/parameter-catalog-negative.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit", "screenshot"]
  },
  {
    id: "PCAT-LEGACY-LINK-001",
    priority: "P0",
    area: "parameters",
    route: "/parameters?parameter=:legacyId + /api/v2/catalog/legacy-identifiers/:kind/:legacyId",
    roles: ["Authorized reader", "Scope-hidden caller"],
    action: "Exercise exact mapped redirect, archived gone, ambiguous conflict, unknown not-found, and scope-hidden legacy bookmark outcomes; open the archived parameter bookmark at PC 1440x900, verify the owning organization sees the diagnostic/evidence notice without entering editing or submission, the other organization receives an indistinguishable 404, and dismiss the notice.",
    coverage: "automated",
    acceptanceIds: ["PCAT-UI-11"],
    specFiles: ["e2e/acceptance/parameter-catalog-negative.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit", "screenshot"]
  },
  {
    id: "PCAT-AGENT-READONLY-001",
    priority: "P0",
    area: "parameters",
    route: "/parameter-admin/specs",
    roles: ["Agent"],
    action: "Read within the invoking principal scope and probe every Registration, Placement, Review, Proposal, Catalog mutation, and role-spoof path. Guest browser denial is separate from authenticated deterministic Agent execution through the real dispatcher and PostgreSQL; neither proves live-model quality.",
    coverage: "automated",
    acceptanceIds: ["PCAT-UI-12"],
    specFiles: [
      "e2e/acceptance/parameter-catalog-negative.acceptance.spec.ts",
      "server/modules/agent/xiaoze/catalogBoundary.integration.test.ts"
    ],
    assertions: ["ui", "api", "db", "audit", "screenshot"]
  },
  {
    id: "PCAT-ADAPTER-PARITY-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/specs",
    roles: ["User", "Org Admin", "Platform Admin", "Agent"],
    action: "Replay the same ready, unregistered, empty, loading, error, retired, and conflict corpus through API and explicit mock adapters.",
    coverage: "automated",
    acceptanceIds: ["PCAT-UI-13"],
    specFiles: ["e2e/acceptance/parameter-catalog-negative.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit", "screenshot"]
  },
  {
    id: "PCAT-RESPONSIVE-001",
    priority: "P0",
    area: "parameters",
    route: "/parameter-admin/specs",
    roles: ["Authorized reader", "Org Admin"],
    action: "Inspect list, detail, timeline, queue, dialog, drawer, and keyboard focus with no overlap, clipping, hidden action, obstructed overlay, or page overflow.",
    coverage: "automated",
    acceptanceIds: ["PCAT-UI-14"],
    specFiles: ["e2e/acceptance/parameter-catalog.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit", "screenshot"]
  },
  {
    id: "PCAT-GOVERNANCE-JOURNEY-001",
    priority: "P0",
    area: "parameters",
    route: "/parameter-admin/specs",
    roles: ["Org Admin", "Platform Admin", "User", "Agent"],
    action: "Complete navigation, search, detail, timeline, Registration and Placement, Review, Proposal, conflict refresh, deep-link, and keyboard-focus journeys with positive and negative roles.",
    coverage: "automated",
    acceptanceIds: ["PCAT-UI-15"],
    specFiles: ["e2e/acceptance/parameter-catalog-governance.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit", "screenshot"]
  },
  {
    id: "PCAT-DEFINITION-COLLECTION-001",
    priority: "P0",
    area: "parameters",
    route: "/parameter-admin/specs",
    roles: ["Org Admin"],
    action: "Page the complete definition collection, change page size, filter by module subtree, clear the filter, open history on demand, and verify the workspace at PC 1440x900.",
    coverage: "automated",
    acceptanceIds: ["PCAT-UI-16"],
    specFiles: ["e2e/acceptance/parameter-catalog-definitions.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit", "screenshot"]
  },
  {
    id: "PCAT-DEFINITION-LIFECYCLE-001",
    priority: "P0",
    area: "parameters",
    route: "/parameter-admin/specs",
    roles: ["Org Admin"],
    action: "Expose only the publication-authorized retire or restore action and one merged definition editor whose identity-correction preview requires a changed key, an explicit project manifest, and a reason.",
    coverage: "automated",
    acceptanceIds: ["PCAT-UI-17"],
    specFiles: ["e2e/acceptance/parameter-catalog-definitions.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit", "screenshot"]
  },
  {
    id: "PARAM-SPEC-GOVERN-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin",
    roles: ["Admin"],
    action: "Search ingested parameter specs, open detail, and confirm unmatched properties remain review evidence without recognized bindings.",
    coverage: "automated",
    acceptanceIds: ["PARAM-SPEC-GOVERN-001"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    assertions: ["ui", "api", "db"]
  },
  {
    id: "PARAM-ADMIN-IA-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/specs",
    roles: ["Admin"],
    action: "Organization sub-nav offers definition management and module management; review queue embeds under specs; identity mapping nests and redirects from legacy routes.",
    coverage: "future",
    acceptanceIds: ["PARAM-ADMIN-IA-001"],
    specFiles: [],
    deferralReason: "Unit-covered in ParameterAdminNextPage and organization path tests; dedicated Playwright marker deferred.",
    assertions: ["ui"]
  },
  {
    id: "PARAM-TOPOLOGY-BROWSE-001",
    priority: "P0",
    area: "parameters",
    route: "/parameters",
    roles: ["Admin", "Hardware User"],
    action: "Toggle real source/effective trees, search two gpio_int bindings, and require topology API 200 with expected nodes.",
    coverage: "automated",
    acceptanceIds: ["PARAM-TOPOLOGY-BROWSE-001"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    assertions: ["ui", "api"]
  },
  {
    id: "PARAM-TOPOLOGY-EDIT-001",
    priority: "P0",
    area: "parameters",
    route: "/parameters",
    roles: ["Software User", "Hardware Committer", "Software Committer", "Admin"],
    action: "Apply typed binding drafts with schema diagnostics, reject stale revisions with 409, submit through UI, and fail-closed semantic merge/writeback validation.",
    coverage: "automated",
    acceptanceIds: ["PARAM-TOPOLOGY-EDIT-001"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit"]
  },
  {
    id: "PARAM-CANONICAL-VALUE-WORKFLOW-001",
    priority: "P0",
    area: "parameters",
    route: "/parameters",
    roles: ["Software User", "Software Committer"],
    action: "Create canonical edit/delete drafts, select an eligible software reviewer, withdraw/reject/resubmit, approve source changes atomically, and verify persistence/history across reload and API restart.",
    coverage: "automated",
    acceptanceIds: ["PARAM-CANONICAL-VALUE-WORKFLOW-001"],
    specFiles: ["e2e/acceptance/canonical-value-workflow.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit"]
  },
  {
    id: "PARAM-DRAFT-REMOVE-001",
    priority: "P0",
    area: "parameters",
    route: "/parameters",
    roles: ["Software User"],
    action: "Remove a tray draft: the server draft is deleted and the tray stays empty after a full page reload.",
    coverage: "automated",
    acceptanceIds: ["PARAM-DRAFT-REMOVE-001"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    assertions: ["ui", "api"]
  },
  {
    id: "PARAM-IDENTITY-MAP-001",
    priority: "P1",
    area: "parameters",
    route: "/parameters",
    roles: ["Admin"],
    action: "Block validate on open identity mapping, then resolve the mapping task with audit evidence.",
    coverage: "automated",
    acceptanceIds: ["PARAM-IDENTITY-MAP-001"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit"]
  },
  {
    id: "PARAM-IDENTITY-MAP-ADMIN-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin",
    roles: ["Admin"],
    action:
      "At PC 1440x900, resolve identity mapping tasks and correct an applied choice through protected re-resolve with evidence and governance audit.",
    coverage: "automated",
    acceptanceIds: ["PARAM-IDENTITY-MAP-ADMIN-001"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit"]
  },
  {
    id: "PARAM-CONFIG-PUBLISH-GATE-001",
    priority: "P0",
    area: "parameters",
    route: "/parameters",
    roles: ["Admin"],
    action: "Validate a clean config revision via real toolchain and persist bindingId plus value across reload.",
    coverage: "automated",
    acceptanceIds: ["PARAM-CONFIG-PUBLISH-GATE-001"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit"]
  },
  {
    id: "PARAM-ENABLE-GATE-001",
    priority: "P1",
    area: "parameters",
    route: "/parameters",
    roles: ["Admin"],
    action: "Structural properties do not create spec review tasks or block candidate promotion or migration finalize.",
    coverage: "automated",
    acceptanceIds: ["PARAM-ENABLE-GATE-001"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    assertions: ["api", "db"]
  },
  {
    id: "PARAM-ENABLE-VISIBLE-001",
    priority: "P0",
    area: "parameters",
    route: "/parameters",
    roles: ["Admin", "Hardware User"],
    action: "Browse topology enablement badges and workbench no-effect notices for disabled nodes.",
    coverage: "automated",
    acceptanceIds: ["PARAM-ENABLE-VISIBLE-001"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    assertions: ["ui", "api"]
  },
  {
    id: "PARAM-ENABLE-TOGGLE-001",
    priority: "P0",
    area: "parameters",
    route: "/parameters",
    roles: ["Software User", "Admin"],
    action: "Disable a node with reason and confirmation; submit enablement draft in the same round as a binding edit.",
    coverage: "automated",
    acceptanceIds: ["PARAM-ENABLE-TOGGLE-001"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    assertions: ["ui", "api", "db", "audit"]
  },
  {
    id: "PARAM-ENABLE-GUARD-001",
    priority: "P1",
    area: "parameters",
    route: "/parameters",
    roles: ["Admin"],
    action: "Non-standard status values stay read-only until an explicit acknowledgement override.",
    coverage: "automated",
    acceptanceIds: ["PARAM-ENABLE-GUARD-001"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    assertions: ["ui"]
  },
  {
    id: "MOD-ATTR-QUEUE-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin",
    roles: ["Admin"],
    action:
      "Browse the unclassified compatible queue with parameter/project counts; dismiss and restore entries with audit.",
    coverage: "future",
    acceptanceIds: ["MOD-ATTR-QUEUE-001"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    deferralReason: "Browser automation placeholder only; pending disposable-DB / Playwright coverage before gating CI.",
    assertions: ["ui", "api", "audit"]
  },
  {
    id: "MOD-ATTR-CLASSIFY-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin",
    roles: ["Admin"],
    action:
      "Classify one compatible with impact preview, confirm scoped apply, and collect emptied unclassified buckets.",
    coverage: "future",
    acceptanceIds: ["MOD-ATTR-CLASSIFY-001"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    deferralReason: "Browser automation placeholder only; pending disposable-DB / Playwright coverage before gating CI.",
    assertions: ["ui", "api", "audit"]
  },
  {
    id: "MOD-ATTR-BULK-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin",
    roles: ["Admin"],
    action: "Bulk-select compatibles and file them into one business category in a single confirm.",
    coverage: "future",
    acceptanceIds: ["MOD-ATTR-BULK-001"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    deferralReason: "Browser automation placeholder only; pending disposable-DB / Playwright coverage before gating CI.",
    assertions: ["ui", "api", "audit"]
  },
  {
    id: "MOD-ATTR-TREE-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin",
    roles: ["Admin"],
    action:
      "Exercise kind-scoped tree actions: no delete on node-type or driver-group nodes, move allowed on node-type, rename adopts auto modules, adopted names survive re-ingest.",
    coverage: "future",
    acceptanceIds: ["MOD-ATTR-TREE-001"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    deferralReason: "Browser automation placeholder only; pending disposable-DB / Playwright coverage before gating CI.",
    assertions: ["ui", "api"]
  },
  {
    id: "MOD-ATTR-RECLASSIFY-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin",
    roles: ["Admin"],
    action:
      "Reclassify a node-type module to business via the edit dialog; verify kind badge/filters and that re-ingest keeps the curated kind.",
    coverage: "future",
    acceptanceIds: ["MOD-ATTR-RECLASSIFY-001"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    deferralReason: "Browser automation placeholder only; pending disposable-DB / Playwright coverage before gating CI.",
    assertions: ["ui", "api"]
  },
  {
    id: "MOD-ATTR-IMPORTANCE-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin",
    roles: ["Admin"],
    action:
      "Set importance on a business category and confirm inheritance on driver groups/node-type units and the workbench filter.",
    coverage: "future",
    acceptanceIds: ["MOD-ATTR-IMPORTANCE-001"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    deferralReason: "Browser automation placeholder only; pending disposable-DB / Playwright coverage before gating CI.",
    assertions: ["ui", "api"]
  },
  {
    id: "DRV-REG-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin",
    roles: ["Admin"],
    action:
      "Register a driver before any upload and confirm it appears as a not-yet-observed curated driver group with a parse-coverage chip in the tree.",
    coverage: "future",
    acceptanceIds: ["DRV-REG-001"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    deferralReason: "Browser automation placeholder only; pending disposable-DB / Playwright coverage before gating CI.",
    assertions: ["ui", "api"]
  },
  {
    id: "DRV-REG-002",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin",
    roles: ["Admin"],
    action:
      "Claim an observed-but-unregistered driver from the queue or module tree and confirm origin becomes curated.",
    coverage: "future",
    acceptanceIds: ["DRV-REG-002"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    deferralReason: "Browser automation placeholder only; pending disposable-DB / Playwright coverage before gating CI.",
    assertions: ["ui", "api"]
  },
  {
    id: "DRV-REG-003",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin",
    roles: ["Admin"],
    action:
      "Upload a DTS and confirm the one-shot ingest summary reports matched registered drivers and new unregistered compatibles.",
    coverage: "future",
    acceptanceIds: ["DRV-REG-003"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    deferralReason: "Browser automation placeholder only; pending disposable-DB / Playwright coverage before gating CI.",
    assertions: ["ui", "api"]
  },
  {
    id: "DRV-REG-004",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin",
    roles: ["Admin", "Platform Admin"],
    action:
      "Edit driverNature / instanceCardinality on an org registration; confirm platform-admin edits appear in org audit, Org Admin cannot edit platform-tier subjects, and singleton-per-project only opens/refreshes publish blockers.",
    coverage: "future",
    acceptanceIds: ["DRV-REG-004"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    deferralReason:
      "Unit/server coverage landed with PR1; playwright-cli evidence under work/ui-checks/attribution-deferred/. A blocking Playwright marker is deferred so this does not enlarge the shared pre-cutover CI acceptance suite (TD-079).",
    assertions: ["ui", "api", "audit"]
  },
  {
    id: "DRV-REG-005",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/modules",
    roles: ["Admin"],
    action:
      "Set the registration default business category and run replay-from-registration; confirm auto driver-groups move and curated placements stay frozen.",
    coverage: "future",
    acceptanceIds: ["DRV-REG-005"],
    specFiles: [
      "e2e/acceptance/parameter-topology.acceptance.spec.ts",
      "src/components/admin/ModuleEditDialog.test.tsx",
      "src/infrastructure/mock/mockParameterModuleRegistryRepository.test.ts"
    ],
    deferralReason:
      "Unit/mock coverage plus playwright-cli evidence under work/ui-checks/attribution-deferred/. A blocking Playwright marker is deferred so this does not enlarge the shared pre-cutover CI acceptance suite (TD-079).",
    assertions: ["ui", "api"]
  },
  {
    id: "DRV-SCHEMA-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin",
    roles: ["Admin"],
    action:
      "Author and activate an organization overlay schema from an uncovered driver group; confirm the coverage chip shows organization coverage.",
    coverage: "future",
    acceptanceIds: ["DRV-SCHEMA-001"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    deferralReason: "Browser automation placeholder only; pending disposable-DB / Playwright coverage before gating CI.",
    assertions: ["ui", "api"]
  },
  {
    id: "DRV-SCHEMA-002",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin",
    roles: ["Admin"],
    action:
      "Upload a DTS claimed only by an active organization overlay and confirm typed bindings without unmatched review tasks for defined properties.",
    coverage: "future",
    acceptanceIds: ["DRV-SCHEMA-002"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    deferralReason: "Browser automation placeholder only; pending disposable-DB / Playwright coverage before gating CI.",
    assertions: ["ui", "api"]
  },
  {
    id: "DRV-SCHEMA-003",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin",
    roles: ["Admin"],
    action:
      "Attempt to activate an overlay for a compatible already covered by a pinned schema and confirm a clear rejection.",
    coverage: "future",
    acceptanceIds: ["DRV-SCHEMA-003"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    deferralReason: "Browser automation placeholder only; pending disposable-DB / Playwright coverage before gating CI.",
    assertions: ["ui", "api"]
  },
  {
    id: "DRV-SCHEMA-004",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin",
    roles: ["Admin"],
    action:
      "Activate an overlay for an already-uploaded device and confirm provisional specs upgrade in place without re-upload.",
    coverage: "future",
    acceptanceIds: ["DRV-SCHEMA-004"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    deferralReason: "Browser automation placeholder only; pending disposable-DB / Playwright coverage before gating CI.",
    assertions: ["ui", "api"]
  },
  {
    id: "MOD-ATTR-CREATE-KIND-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin",
    roles: ["Admin"],
    action:
      "Create empty business or driver-group modules from the attribution tree with parent-kind rules and required driver-group compatibles; confirm empty curated nodes show not-yet-observed (node-type is ingest-only).",
    coverage: "future",
    acceptanceIds: ["MOD-ATTR-CREATE-KIND-001"],
    specFiles: ["e2e/acceptance/parameter-topology.acceptance.spec.ts"],
    deferralReason: "Browser automation placeholder only; pending disposable-DB / Playwright coverage before gating CI.",
    assertions: ["ui", "api"]
  },
  {
    id: "PLAT-ROLE-001",
    priority: "P1",
    area: "platform",
    route: "/platform-console",
    roles: ["Platform Admin", "Admin", "Guest"],
    action: "Confirm the retired platform console has no sidebar entry or dedicated page for any role.",
    coverage: "automated",
    acceptanceIds: ["PLAT-ROLE-001"],
    specFiles: ["e2e/acceptance/permissions-matrix.acceptance.spec.ts"],
    assertions: ["ui"]
  },
  {
    id: "PLAT-ROLE-002",
    priority: "P1",
    area: "platform",
    route: "/organization/members",
    roles: ["Admin"],
    action: "Confirm platform-admin grant control is hidden and API rejects self-grant.",
    coverage: "automated",
    acceptanceIds: ["PLAT-ROLE-002"],
    specFiles: ["e2e/acceptance/permissions-matrix.acceptance.spec.ts"],
    assertions: ["ui", "api"]
  },
  {
    id: "PLAT-ROLE-003",
    priority: "P1",
    area: "platform",
    route: "/api/v1/users",
    roles: ["Platform Admin"],
    action: "Confirm platform-admin user listing stays home-organization scoped.",
    coverage: "automated",
    acceptanceIds: ["PLAT-ROLE-003"],
    specFiles: ["e2e/acceptance/permissions-matrix.acceptance.spec.ts"],
    assertions: ["api"]
  },
  {
    id: "DRV-PROMOTE-005",
    priority: "P1",
    area: "platform",
    route: "/platform-console",
    roles: ["Platform Admin"],
    action: "Confirm the retired platform console makes no promotion history query and its removed history endpoint returns 404.",
    coverage: "automated",
    acceptanceIds: ["DRV-PROMOTE-005"],
    specFiles: ["e2e/acceptance/issue897-canonical-modules.acceptance.spec.ts"],
    assertions: ["ui", "api"]
  },
  {
    id: "SPEC-DEPRECATE-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/specs",
    roles: ["Admin"],
    action: "Soft-deprecate a definition with reason and confirm it leaves the default library.",
    coverage: "future",
    acceptanceIds: ["SPEC-DEPRECATE-001"],
    specFiles: [],
    deferralReason: "Covered by unit tests today; Playwright path deferred to a follow-up after closeout browser smoke.",
    assertions: ["ui", "api"]
  },
  {
    id: "SPEC-RESTORE-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/specs",
    roles: ["Admin"],
    action: "Restore a deprecated definition to the activated_at-implied state.",
    coverage: "future",
    acceptanceIds: ["SPEC-RESTORE-001"],
    specFiles: [],
    deferralReason: "Unit-covered; Playwright deferred after closeout smoke.",
    assertions: ["ui", "api"]
  },
  {
    id: "SPEC-EDIT-DIFF-001",
    priority: "P2",
    area: "parameters",
    route: "/parameter-admin/specs",
    roles: ["Admin"],
    action: "Show value_shape/constraints diff before saving an active definition.",
    coverage: "future",
    acceptanceIds: ["SPEC-EDIT-DIFF-001"],
    specFiles: [],
    deferralReason: "Unit-covered; Playwright deferred after closeout smoke.",
    assertions: ["ui"]
  },
  {
    id: "IDMAP-NEWID-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/specs/identity-mapping",
    roles: ["Admin"],
    action: "Confirm-as-new-identity releases revision; remaining rejection keeps it blocked.",
    coverage: "future",
    acceptanceIds: ["IDMAP-NEWID-001"],
    specFiles: [],
    deferralReason: "Unit/server covered; dedicated Playwright marker deferred.",
    assertions: ["ui", "api"]
  },
  {
    id: "IDMAP-HISTORY-001",
    priority: "P2",
    area: "parameters",
    route: "/parameter-admin/specs/identity-mapping",
    roles: ["Admin"],
    action: "Browse non-open identity mapping history outcomes.",
    coverage: "future",
    acceptanceIds: ["IDMAP-HISTORY-001"],
    specFiles: [],
    deferralReason: "Browser smoke in closeout; automated marker deferred.",
    assertions: ["ui"]
  },
  {
    id: "IDMAP-REOPEN-001",
    priority: "P2",
    area: "parameters",
    route: "/parameter-admin/specs/identity-mapping",
    roles: ["Admin"],
    action: "Reopen non-destructive mapping outcomes; refuse reopen on resolved.",
    coverage: "future",
    acceptanceIds: ["IDMAP-REOPEN-001"],
    specFiles: [],
    deferralReason: "Server unit covered; Playwright deferred.",
    assertions: ["ui", "api"]
  },
  {
    id: "MOD-QUEUE-RESTORE-001",
    priority: "P2",
    area: "parameters",
    route: "/parameter-admin/modules",
    roles: ["Admin"],
    action: "Restore a dismissed unclassified compatible from Admin.",
    coverage: "future",
    acceptanceIds: ["MOD-QUEUE-RESTORE-001"],
    specFiles: [],
    deferralReason: "Browser smoke in closeout; automated marker deferred.",
    assertions: ["ui", "api"]
  },
  {
    id: "OVERLAY-RETIRE-001",
    priority: "P1",
    area: "parameters",
    route: "/parameter-admin/modules",
    roles: ["Admin"],
    action: "Show parse-coverage impact before retiring an overlay.",
    coverage: "future",
    acceptanceIds: ["OVERLAY-RETIRE-001"],
    specFiles: [],
    deferralReason: "Browser smoke in closeout; automated marker deferred.",
    assertions: ["ui", "api"]
  },
  {
    id: "MOD-ATTR-SORT-001",
    priority: "P2",
    area: "parameters",
    route: "/parameter-admin/modules",
    roles: ["Admin"],
    action: "Reorder modules with up/down actions via sortOrder PATCH.",
    coverage: "future",
    acceptanceIds: ["MOD-ATTR-SORT-001"],
    specFiles: [],
    deferralReason: "Browser smoke in closeout; automated marker deferred.",
    assertions: ["ui", "api"]
  }
];
