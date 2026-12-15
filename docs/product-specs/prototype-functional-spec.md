# WiseEff Prototype Functional Spec

> Chinese: [Chinese](../zh-CN/product-specs/prototype-functional-spec.md)

This document describes the prototype behavior that should remain understandable while WiseEff moves toward productized API and operations paths.

## Runtime Boundary

The frontend can run in mock mode for demos and component tests or API mode for productized workflows. Mock data is not a production business data source.

## Internal Beta Product Feedback

The global sidebar and page-ending footer feedback entries open the same `FeedbackDialog` so authenticated beta users can report product issues from their current page. The dialog preserves page path and page title, accepts one of four feedback types (`experience`, `data`, `export_submit`, `feature`), requires a description, and supports multiple image attachments for UI or data-quality evidence. Normal pages also show public copyright and build-version metadata plus an optional deployment-configured contact. The marketing homepage retains its rich footer; the full-height project configuration workbench omits the compact footer.

Organization people management supports create, role/status changes, password reset, and irreversible deletion of an eligible non-self user. The deletion confirmation explains that account-owned state is removed while durable business/audit records remain with null user references; the UI waits for backend success before removing the row.

The `/feedback-admin` page is an Admin-only triage workspace. Operators can filter and search feedback, inspect page context and ordered attachments, add an admin note, and move items through `open -> in_progress -> closed`. This feedback loop is product-level beta feedback and must remain separate from log-analysis feedback on `/logs` and `/log-admin`.

## Parameter Prototype

The prototype supports parameter browsing, filtering, detail/history inspection, draft editing, submission, review, admin governance, import/export affordances, and audit-oriented UI patterns. API-mode work should preserve these user expectations while moving durable writes to backend routes. On `/parameter-review`, software users confirming the final software-merge step must provide a valid http(s) merge link before the merge can complete. After merge completes (status `Merged`), that link is shown on the review detail as a dedicated card and as a clickable link on the software-merge workflow step. **Project parameter initialization** (new-project wizard → semantic binding snapshot or empty library → Admin approve/reject on the initialization review tab) is durable in API mode via `ParameterInitializationRepository`; non-initialized projects stay locked from normal typed binding submits. The Project configuration workbench at `/parameter-admin/projects/:projectId/configuration` is the canonical project-operations surface (flag retired in #240). Legacy `/files` `/config-sets` `/structure` `/conflicts` deep links redirect to equivalent workbench contexts.

- **Hierarchical modules:** Parameter and debugging admin surfaces manage nested module trees (create child, move, guarded delete). Filters and grouping treat a selected parent module as a subtree root (`moduleId` + include descendants). On `/parameter-admin/modules` (**Module attribution** tab), Admins govern an attribution **taxonomy** tree (business → {driver group | node-type unit} → nested node-type\*): an unclassified **compatible and node-type queue** with dismiss/restore, classify preview/confirm (`ClassifyCompatibleDialog`), and a kind-scoped attribution tree (`ModuleAttributionTree`). Bindings attach to driver groups and node-type units only; per-instance browsing uses the workbench `groupByDevice` layer (ADR-0010).
- **Parameter admin import wizard:** Five-step flow on `/parameter-admin` — Step 1 requires a target project (including create-project); Step 2 accepts `.xlsx`, `.csv`, JSON, or DTS fragments with a parse report; Step 3 provides per-row review (diff, edit, skip); Steps 4–5 batch preview and confirm apply.
- **Semantic topology (in progress → cutover):** `/parameters` browses source vs effective trees and typed bindings; topology nodes show **node enablement** (enabled/disabled badges, unreachable markers) and the workbench shows a no-effect notice for parameters under disabled nodes; editors open a node enablement dialog that shares the draft round with binding edits. `/parameter-admin` governs parameter definition management (spec library + embedded spec review; nested identity mapping when tasks exist) and module management (workbench shows publish blockers only, not inline mapping resolution; ADR-0015). The canonical Parameter definitions destination remains `/parameter-admin/specs` as one page (`CatalogPage` plus same-page governance). Negative and responsive browser cases (`PCAT-UI-01`–`PCAT-UI-15`) live in `e2e/acceptance/parameter-catalog.acceptance.spec.ts`, `e2e/acceptance/parameter-catalog-governance.acceptance.spec.ts`, and `e2e/acceptance/parameter-catalog-negative.acceptance.spec.ts`; they stay planned-skip while the live route still renders `ParameterAdminNextPage`. Identity is spec/binding based, not a full DTS path. Values expose example / schema default / policy target / effective separately (no business `recommendedValue`). Production publish may run DTS toolchain validate on Admin export/publish assist (L2); typed-edit drafts must not fail closed on toolchain (L0 writeback only). Maintenance cutover procedure: `docs/runbooks/parameter-identity-cutover.md`.

## Log Prototype

The log workflow supports upload, staged progress, report/evidence display, history/admin actions, feedback, rerun/archive states, and failure display. Productized behavior uses object storage, worker/job state, and API polling or event seams.

## Debugging Prototype

**Node debugging** (`/node-debugging`) is the supported user path for target discovery, node reads, guarded RW writes, write-following readback observation, snapshots, rollback preparation, and operation history. The UI presents write and readback outcomes independently and never treats an ordinary representation difference as a write failure; a readback retry is read-only. WO nodes are visible but cannot be written safely because no pre-write rollback snapshot can be obtained.

**Parameter debugging** (`/debugging`) is **temporarily hidden** (2026-07-01): the route resolves to an unavailable page because device **parameter reload** is not implemented end-to-end. The legacy page lives in `src/test/retired-debugging/DebuggingPage.tsx` for historical tests only. The current DTS reload workflow uses `/dts-reload`. See `docs/exec-plans/completed/2026-07-01-wiseeff-parameter-debugging-platform-redesign.md` and **TD-032**.

Simulator mode remains useful for tests; HDC evidence is required for real-device claims.

## Agent Prototype

The Agent panel can provide contextual help and propose actions. Productized Agent behavior routes through Xiaoze (CopilotKit/AG-UI), backend tool registries, approvals, and audit. API mode always mounts Xiaoze; mock mode has no Agent UI.

## Compatibility Rule

When replacing mock behavior with API-backed behavior, preserve the user-visible workflow unless a product plan explicitly changes it.
