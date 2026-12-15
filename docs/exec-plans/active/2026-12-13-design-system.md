# WiseEff frontend decision and page standards (P2–P4)

[Chinese](../../zh-CN/exec-plans/active/2026-12-13-design-system.md) · [Pilot](2026-12-13-antd-pilot.md) · Base fec080b

## Scope and decision

Prefer Ant Design 6 on new lazy business surfaces. Keep React data ownership, routing, authorization and keyboard/focus contracts intact. Keep the startup shell and specialist editors separate. Migrate existing screens by task. The pilot demonstrated integration at three entry points. Deployment latency, real API acceptance and rework across changes need separate observations. Bundle sizes cannot predict effort or wait time.

## Delivery and acceptance

1. Share one scoped provider across pilot and new screens. Read root palette, spacing, radii, type and density. Check light/dark switching, focus, isolation and production entry dependencies.
2. Define supported controls including controlled selection, forms, feedback and layout. Preserve specialist pickers, modal focus and leave protection. Verify submit, disabled, error and retry behavior. Keep one source of business data.
3. Compose existing list, settings, overview and navigator layouts. Exercise list filters and reset in feedback administration and a controlled form dialog in public experience registration. Cover empty, failed and repeated requests and keyboard behavior. Keep permissions, API, routes and data unchanged.
4. Block out-of-scope imports, resets, growing legacy usage and new pages bypassing templates. Check production entry dependencies and measure first visits. Run behavior tests, standards, build and desktop browser checks. Separate fixtures from API evidence. Require current CI.
5. Follow with organization and members, parameter administration, project workbenches, debugging and source. Review CSS additions, rework, first visit and business results per batch. Remove dependencies after replacements and zero references. Revert the frontend change to roll back this batch.

## P4 closeout 1 · Xiaoze #1683

Measured independently from 1791be7, batch seven counts change from 40 to 7 in Xiaoze and 402 to 369 overall. Load conversation, toolbar and approval content on demand. Retain three lightweight launcher and hint buttons, two scrim and resize controls, and the streaming Markdown action and semantic table to protect startup and document semantics. Check decisions, expiry, revocation, retry, focus and history isolation. Revert the assistant, modal, styles, checks and inventory together. No data migration.

On an empty thread keep the heading in view. Follow content growth only after messages arrive. Measure click to visible content separately from script transfer, including a close and reopen. The module slots publish loaded components directly so the loading indicator does not delay ready content.

## P4 batch 1 · Organization administration

1. Baseline the production build at 00f25db. Keep the startup switcher, shared pickers and semantic file preview separate. Reuse list filters, settings save bars, guarded dialogs and the modal focus stack.
2. Cover the organization directory, overview, profile, member and team management, invites, import, project duties, handovers and workflow publication settings. Use a detail drawer for member profiles and bulk grants. Check cancellation with unsaved edits, keyboard return, stale previews, read-only access, independent grants, repeated submits and deletion confirmation.
3. Ratchet each legacy control count down. Compare light/dark desktop layouts and compressed JavaScript, then require current PR checks. The local build comparison sums level-9 gzip sizes of unique synchronous JS chunks, excluding startup for each first visit. Initial measurements in bytes were 849234 → 849269 at startup, 275228 → 286807 for the organization workspace, 88225 → 111838 for the platform directory and 4404 → 79654 for workflow publication settings. These are cold route costs before sharing cached chunks, not measured latency.
4. Keep settings actions scoped to the migrated route. A direct Ant import in the shared form pulled about 68 KiB into both debugging administration and knowledge on a cold visit. The provider now supplies the actions. The shared layout must load without Ant. Regression checks include opening a debug node editor and following a log report to a knowledge draft.
5. Roll back by reverting this batch together with its inventory. Next evaluate parameter administration, then project workbenches, debugging and source. Track first visits and user-facing regressions before expanding.

## P4 batch 2 · Parameter administration

1. Compare against d63ae09. Migrate the catalog and definition lifecycle, module assignment and history, registration, review, publication, project administration and import. Retain project tree semantics, source editing and shared module forms. Keep API, permissions and persisted data unchanged.
2. Check keyboard reset, read-only controls, dirty cancellation, stale releases, duplicate submissions, deletion confirmation and error recovery. Verify cross-page selection and focus with more than 20 registration rows and 50 import rows. Exercise both desktop themes and compare the production entry and lazy routes.
3. In the first production comparison, summing deduplicated gzip level 9 scripts with startup excluded for each route, startup moved from 849281 to 849287 bytes, parameter administration from 861642 to 863792 bytes and the read-only catalog from 32359 to 111107 bytes. The catalog now pays for Ant on a cold visit. Measure real navigation times separately. Keep debugging and knowledge routes independent.
4. Roll back this frontend change with its inventory. Next, measure project workbenches, debugging and source views separately. Remove old components only after the last consumer migrates.

## P4 batch 3 · Project parameters, configuration and review

1. Start from 802efc5. Align initialization, parameter drafts, bindings, configuration membership, versions, release and review actions. Reuse existing dialogs and draggable tables. Keep tree navigation, source editors, conflict locators and server authorization intact.
2. Load initialization on demand. Compare production startup dependencies and first-visit sizes. Lower legacy usage per file and check both themes, keyboard interaction, read-only access and error recovery.
3. Exercise cross-page filters, full submission, error location, reconciliation, retries and duplicate submission protection. Check project changes and permission revocation. Require CI before merging. Roll back this batch and its inventory together. No data changes are required.
4. In the first production comparison, summing unique scripts with gzip level 9, startup dropped from 849365 to 832283 bytes. After startup the first project parameters visit went from 289861 to 323631 bytes and the change center from 46455 to 152945 bytes. Opening initialization directly adds up to 117177 bytes. Shared chunks can reduce subsequent transfers. Measure real latency separately.
5. Assess debugging, source and shared controls next. Check startup dependencies and large file operations before deciding which specialized controls to retain.

## P4 batch 4 · Debugging, hot reload and source management

1. Start from 910e320. Check production imports before registering controls. Defer the legacy debugging page, its operation history and five parameter administration components with no non-test consumer. Verify that the application entry still excludes Ant Design.
2. Migrate node debugging, host pairing, DTS reload and administration. Preserve keyboard selection, project isolation, read-only status, preflight, risk acknowledgement and the separate device confirmation. Exercise these flows with simulated data only.
3. Move project source, shared DTSI and platform actions to the same theme. Keep the code editor, tree navigation and browser directory picker. Check top-level paths, paging, duplicate detection, unsaved edits, revision conflicts and full-batch writes.
4. Verify light and dark desktop layouts, large lists, build size, affected tests and required CI. Keep current screenshot tolerances. Roll back this batch together with its usage inventory if necessary. No data conversion is needed.
5. Next, inventory remaining shared controls and the log analysis and knowledge surfaces. Check entry dependencies before extracting shared controls.

## P4 batch five · shared controls, logs and knowledge

1. Start from 020578c. Unify file drop, import dialogs, time windows and insight actions. Keep the startup boundary and table and menu keyboard semantics. Retain specialist controls for sample lines, byte editing and comparisons.
2. Migrate reports, log administration, skill workspaces and knowledge management. Test multi-file citations, retries, batch scope, file replacement, read-only states and confirmations. Aggregate logs and feedback in separate passes by skill.
3. Compare production assets, long lists and frontend tests. Check light and dark desktop layouts and required CI. Update only human-confirmed screenshots. Revert this batch together with its inventory if needed. API and stored data stay unchanged.

## P4 closeout 2C · Other business controls (#1686)

Of 35 uses at 1791be7, this batch replaces 11. One additional use in SessionSummaryCard belongs to the separate fixture isolation in #1685. Keep 23 under the existing limits. Revert this change and its inventory together. No API or data migration. Keep the confirmation token behind explicit review and test device actions only in simulation.

| Area | Decision and regression evidence |
| --- | --- |
| Knowledge (7) | Replace the local menu with RowActionMenu, keeping the Ant primary trigger and focus handoff. KnowledgePage tests cover cancellation, read-only drafts, invalidating restore confirmation on permission loss and ignoring late deletion navigation across organizations. Keep KB-EDIT-001, KB-FILE-001 and KB-IMPORT-001 in knowledge.acceptance.spec.ts. |
| Rollback, sheet and risk (4) | Use ConfirmDialog with a scrollable diff, Ant sheet close and a single tab stop across Ant risk choices. Test session changes, stale or consumed snapshots, repeated submission, unknown results, IME and focus. DEBUG-SIM-001 in debugging-simulator.acceptance.spec.ts covers the simulator API. NodeDebuggingPage and session tests cover the confirmation path. |
| Startup (4) | OrganizationBusinessWorkspace navigation and AgentInsightBar actions are synchronous through App and XiaozeProvider. Keep lightweight controls for #1687. Test revised scope, suspended workspaces and failed storage writes. |
| Organization (6) | UserImportDialog keeps the OS file input and a semantic workbook preview for exact row and role review. Four MultiSelectDropdown Radix elements own the portalled search and grouped picker lifecycle. Its buttons and checkboxes use Ant. Keep cross-page matching, IME and role-by-role selection. Test stale file reads and team changes without granting real access. |
| Logs and tables (7) | Keep the raw log grid and file manifest, frame fields and revision diff tables, byte and line toggles, and DataTable's semantic table. Preserve log positioning, header associations and grouped rows. Exercise LogsPage, SkillSamplePane (5,000 lines), SkillSpecDiff and FrameEditor (shared-reference render under one second). |
| Home (2) | routes.tsx loads LinearTemplateHome. Its compact navigation toggle and PlatformFlowSection's roving tabs use the homepage's existing light theme. Avoid loading Ant for two navigation gestures. Test Escape, arrow and boundary keys, and paused auto-advance while focused. |
| Copy preview (1) | ProjectParameterInitializationWizard renders InitializationCopySummary. Keep its horizontally scrollable table and the links to each source file version, configuration revision and operating organization. The wizard test checks those links. |
| Test-only (4) | KpiStrip, NoEntryPage and ProjectRiskBarChart have only component tests as callers. Keep their three controls and tests until equivalent replacements are verified. Review retirement in #1688. SessionSummaryCard's single action belongs to the old debugging test fixture in #1685. |

## P4 batch six · Feedback, audit and notifications

1. Start from 51ec8e1. Migrate feedback forms, screenshots, progress and administration. Preserve draft protection, permissions and the embedded detail in handover.
2. Use the shared drawer for audit evidence. Check filters, links, next-event navigation and keyboard return. Keep the notification trigger lightweight and load both shell dialogs on demand.
3. Test delayed reads, reopen during writes, retry and focus. Compare production assets and check light and dark desktops before merge. Revert this batch together with its control inventory if necessary. No API, database or deployment changes.

## P4 batch seven · Account entry, shared tables and review queue

1. Start at f280a68. Load the account screen after session rejection and profile editing on demand. Share the access layout with invitations. Keep navigation, the unreachable state and session recovery lightweight.
2. Migrate sorting, column filters, groups and pagination. Preserve the semantic review table for continuous keyboard selection across the filtered queue. Check account failure and retry, compact desktop scrolling, light and dark themes and the production entry budget.
3. The inventory drops from 559 to 520 after excluding imports and missing-layout markers. The remainder includes 39 shell and route entries, 53 common, layout and notification entries, 85 UI primitive entries, 115 log-skill entries, 40 assistant entries and 188 elsewhere. Review specialist and boot-time dependencies before migrating further. Revert this batch with its inventory and generated styles if necessary. No API, data or deployment change.

## P4 batch eight · Shared interactions

1. Start from 50d6afe. Share the search popup, page navigation and focus handling between long selects and project pickers. Test 10,000 options, 1,001 projects, hidden and disabled entries, empty values and Chinese input. Preserve lightweight startup dependencies.
2. Use Ant controls for flat multi-select lists in organization management. Enable bulk selection explicitly for members and teams. Retain separate project and role choices, preview, confirmation and server authorization. Test stale invitation presets and permission changes.
3. Group destructive menu actions, reset stale acknowledgements, retain retry focus and reuse section states. Keep both themes, keyboard paths, entry size and required CI under review. The inventory drops from 520 to 513 using the batch seven counting rules. Revert the shared controls, call sites and inventory together. No API or database migration.

## P4 batch nine · Log skill editors

1. Start at 9757a22. Migrate frame controls, sample actions and workspace hints. Keep one native toggle template per dense selection surface and two semantic tables. Check keyboard navigation, repeat items, stale confirmations and the existing shared-frame render budget.
2. Page the loaded sample in groups of 100 lines. Test navigation to line 5,000, repeated cross-page hits, read-only access and replacement followed by a failed read. Compare frame, register and mapping definitions by ID and show changes in extractor sequence. Check comparison direction and publish review.
3. Check both themes, the compact desktop, the production entry and required CI. The inventory drops from 513 to 402 using the batch seven rules. Revert the editors, provider fallback, generated styles and inventory together if necessary. No API or database migration.

## P4 closeout 2A · Parameters and workbenches (#1684)

Batch seven counting rules give 98 → 53 for this scope. The 45 removed uses include the shared module form used by debugging, the inspector and raw value editor, candidate rows, tooltips and knowledge linking. Keep editor validation and selection in the existing domain code. No production route was found for FieldInfoTip with ValueShapeFields, ParamAdminEmptyState, MetricCard or the tested DriverUploadSummaryDialog. They no longer need legacy primitives. No test or module was removed.

| Remaining uses | Reason and verification |
| --- | --- |
| 23 tables | Initialization, import and parameter lists (6), module import (2), topology (2), include resolution (1), catalog and governance (6), charts (3), review (3). Preserve table semantics for grouped keyboard rows, accessible chart data and technical comparisons. Exercise cross-page selection and pinned diffs. |
| 10 tree buttons | ModuleManagementTreeRows (2), DtsTopologyNavigator (1), TopologyTree (3), DtsNodeTreeView (1), WorkbenchStructureTree (1), CatalogModuleNavigator (2). Keep disclosure, selection, indentation and tree focus. No live route confirmed for DtsNodeTreeView, ProjectTopologyWorkspace with TopologyTree and BindingPropertyTable, or ProjectRiskChart. Retain pending equivalent coverage. |
| 4 dashboard buttons | Two multi-line workbench cards, one roving hotspot row and one embedded disclosure. The route uses full-page insights. Keep the tested embedded variant and avoid eagerly importing Ant just for its toggle. |
| 16 Radix elements | WorkbenchCommandBar (12) combines checked menuitemradio selection with permission-filtered commands. Check focus transfer to dialogs and Escape. SharedDtsiDependencies (4) hosts server search, page navigation and retries. Check close, scope changes and reference selection. Use RowActionMenu for ordinary commands. |

Check PARAM-HOME-001, MOD-TREE-PARAM-001, PARAM-DTS-CONFIGSET-001, PARAM-DRAFT-EDIT-001, PARAM-CANONICAL-VALUE-WORKFLOW-001 and KB-IMPORT-001 against the existing browser coverage map. The same routes and operations apply. Component tests cover late responses, duplicate writes and failure recovery. Roll back this frontend change, inventory and documentation together. No API, permission or database changes.

## P4 closeout 2B · Debugging (#1685)

The 52 uses at 1791be7 split into 49 historical test uses and three live semantic tables. The route switch in `src/app/routes.tsx`, lazy imports in the shell, re-exports and direct consumers confirm that neither runtime opens the historical UI. Keep the deep link to the retired notice. The production build rejects test fixtures in any emitted chunk, including lazy routes. Keep all original tests. The fixtures preserve historical behaviors without recreating retired HTTP operations.

| Source at baseline | Uses | Disposition and coverage |
| --- | ---: | --- |
| DebuggingPage, OperationHistoryPanel | 11 + 1 | Test fixtures for reducer, dispatch, rollback and historical events. App and appConfig tests cover the notice. NodeDebuggingPage covers live readback, risk confirmation, rollback and NodeOperationHistoryPanel. DtsReloadPage separately covers project isolation, preflight, explicit deployment and history. |
| ArchiveDebugParameterDialog, CreateDebugParameterDialog, DebugParameterBindingsDialog, DebugParameterDefinitionDialog | 2 + 9 + 7 + 11 | Test fixtures for old parameter archive, defaults, protocols and validation. Replaced their old input/button dependencies with scoped Ant controls. DebuggingAdminPage tests exercise the active node editor, confirmed disable and deletion, permissions and failed saves. |
| DebugParameterLibraryTable | 8 | Test fixture for historical filter, sort and archive behavior. DebugNodeLibraryTable uses the shared list in production. Its CSS remains shared. |
| NodeDebuggingPage, DebugModuleManagementDialog, DebugNodeCatalogImportDialog | 1 each | Keep the paged writable grid with column filters, expandable module rows and the fixed-width field diff with column headers. Check named tables, keyboard scrolling, stale reads, retry, confirm and read-only access. |

SessionSummaryCard belongs to #1686 (one additional use). Only the historical page and component tests consume it. The eight fixtures live in `src/test/retired-debugging`. Of the combined 50 former uses, 29 migrated to Ant inside tests and 21 remain native inside tests. This isolation removes no previously delivered JavaScript. Revert this batch together with its test imports, build guard, ownership and inventory to roll back. No database or device step.

## P4 · Shell and shared interactions (#1687)

At 1791be7 the shell and routes accounted for 39 uses and shared components for 53, excluding imports and missing-layout markers. Reusing the section retry action in two recovery paths leaves 38 and 52. These counts cover this scope only.

| Production surface | Before → after | Reason |
| --- | ---: | --- |
| App and routes | 39 → 38 | Retain 16 tooltip, 10 Radix popover, five navigation button and one scroll-area uses for the initial rail and menus. Five native drawer and account controls and one access-denied action must work before a route loads. Share runtime retry. |
| AppFooter, AppShellConnectionError, SectionState, ErrorBoundary | 2 + 1 + 7 + 4 → 2 + 0 + 7 + 4 | Footer and loading fallbacks need immediate actions. Share the retry lock and failure handling with session recovery. Four crash recovery buttons work even when feature code or styles fail. |
| ConfirmDialog, RowActionMenu, ToastProvider | 3 + 7 + 2 → unchanged | Keep acknowledgement, focus and pending state across stacked dialogs. Preserve menu typeahead and async retry. Expire confirmations on lost access or changed impact. Toast actions remain available during keyboard focus. |
| ProjectTree, SearchField, SelectControl | 7 + 2 + 5 → unchanged | Group projects by platform and index on open. Share clear and search focus. Short selects retain typeahead and empty-value encoding. Long lists page by 100. |
| ModuleTreeSelect, TreeFilterOptions, FileDropZone | 2 + 3 + 1 → unchanged | Preserve branch navigation, mixed selection and native file or directory access. Browse actions use the lazy design provider. |
| NavigatorWorkbench, RetiredNotice, SettingsFormPage, WorkflowPublicationNotice, NotificationBell | 1 + 1 + 2 + 2 + 1 → unchanged | Preserve inspector navigation, replacement links, provider-free leave guards and save fallback, publication recovery and unread counts. Migrated settings receive Ant actions through context. Load inbox content only on demand. |

The static entry starts at `src/main.tsx`. App directly uses `ui/button`, `ui/scroll-area`, `ui/tooltip` and Radix. SectionState uses `ui/empty`, ProjectParametersLoading reaches `ui/tab-panel` through NavigatorWorkbench and ProjectTree uses Radix. The baseline assistant also reached `ui/alert-dialog`, `ui/input`, `ui/label` and `ui/textarea` through its approval card. Recheck their removal from startup after #1683 and inspect lazy `ui/select` separately in #1688. Do not add Ant or a reset to this graph.

Exercise session rejection and recovery, scoped switching, cancelled navigation, notification failures, focus return and stale permissions. Keep the 10,000-option and 1,001-project tests including Chinese composition, disabled options and cross-page keys. Check both themes at 1440 × 900 and 1280 × 800 in the mock browser. Compare the production entry and lazy chunks with current main before merging. The historical entry was 816,657 bytes gzip and the cap remains 860 KiB. Revert the frontend changes and inventory together. No API or data migration.

Local Chromium checks used the mock application and intercepted API responses. At both desktop sizes and in both themes, axe found no WCAG 2.0/2.1 A/AA violations in the account popover, inbox, project picker, discard confirmation or profile dialog after the dark link and label contrast fixes. Simulated network failure retained the session, retry reached the access-denied state and a subsequent 401 cleared the token. At 720 × 820, Escape closed feedback before the navigation drawer and returned focus to the toggle. These checks do not measure deployment latency.

In one of ten review-role cold opens, hydrating the shell project list repeated both admin summary and cleanup reads. Both creation paths now notify the admin list after a committed create. Initial selector hydration or failure does not cause another read. Ignore stale list responses and errors. Retain refresh and polling for edits, archiving and deletion. When creation succeeds but the import selector cannot sync, clear the old target and explain that resubmission is unnecessary. Preserve the outer organization on return, filtering and paging. A nested returnTo cannot change it.

## P4 closeout 4 · Primitives and dependencies (#1688)

Of 85 uses, 46 retired and 39 remain across seven primitives. The frontend guide maps each retained file to its owners. Check static imports, re-exports, literal lazy imports, route reachability, CSS, tests and build configuration before cleanup. No computed module load was found in the application TypeScript graph.

| Retired | Replacement and regression |
| --- | --- |
| alert-dialog, dialog, sheet | Manual approval and modal focus tests, shared confirmation and DetailDrawer. The hint test now renders the production drawer and still asserts its accessible name. |
| input, label, textarea, card | Controlled fields, native labels and review detail layouts. Check structured values, approval retry and the review queue. |
| table, badge | No remaining caller. Check shared tables, review status, accessible headers and the feedback dialog. |

Of the 215 uses, 209 are in files reachable from the application entry. Tests are the only direct callers of five files with six uses. KpiStrip, NoEntryPage, ProjectRiskBarChart and DtsNodeTreeView each keep one action for drill-down, access recovery, risk chart navigation and node selection respectively. ProjectRiskChart keeps two fallback table sites. Keep these tests and ceilings until equivalent behavior is verified. Do not adopt these components on new pages. Reachability is file-level and does not measure simultaneously rendered controls.

Removed the shadcn generator config, CSS import and package. Pruned 206 unreachable lock entries including shadcn. The catalog compiler now directly declares ajv and the bridge workspace declares undici for proxy support. Both retain their previous locked versions. Revert this batch as a unit, restore both manifests, run npm ci and rebuild before reverting dependent screens. Keep the startup budget and visual checks unchanged.

## Documentation Impact Matrix

| Reader | Impact |
| --- | --- |
| Developers and reviewers | Bilingual frontend, design and verification guidance for template selection and migration. |
| Users and operators | Same filtering, saving, permissions and deployment. No database or API migration. |

## Documentation Update Gate

Update constraints, examples, behavior tests and bilingual docs with new components or patterns. Run documentation governance and database documentation checks.
