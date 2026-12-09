# Project device trees scoped to managed parameters

[中文](../../zh-CN/exec-plans/active/2026-12-09-project-managed-dts.md)

## Goal and scope

Each product combines a pinned platform `config.dts`, ordered shared packages and project overlays. Engineers working in Effective configuration and Project parameters need the instances and values their project manages, the ancestors affecting reachability and a way back to the original source. They can open the complete tree to diagnose platform behavior. An administrator can run discovery for a specific current configuration revision.

The current implementation stores source declarations and effects per revision and loads complete topology for the workbench. Project parameters also loads the source tree. Platform association already admits formal bindings using organization registration, the recognized subject and that subject's definition.

## Data boundaries

| Object | Behavior |
| --- | --- |
| Build inputs | Pin the platform, shared packages and project members. Resolve the entry, includes, macros and ordered overlays and run the existing release validation. |
| Managed property | Resolve by organization, project, configuration set, revision, logical instance and definition. An empty project's first revision can discover its eligible bindings. Owned nodes use their existing registration and owner rules. |
| Navigation | Retain bound instances and their ancestors. Apply ancestor `status` to reachability. Distinguish instances with the same name by logical identity. |
| Source provenance | Provide winning values and locators in the summary. Read the ordered evidence for an instance on demand. The complete tree includes other properties, deletion directives and pinned shared sources. |
| History | Capture carried bindings when a new revision first becomes eligible. Historical reads use that revision’s own value pins and the bindings admitted at the time. Pre-upgrade revisions expose the parameters supported by their surviving evidence and retain their complete tree. Current reads respect retirement, suspension and resumption. |

For three nodes declaring `temp_para`, suppose that two subjects define an integer array and a string list respectively, while the third subject has no definition. All three declarations participate in composition. The daily view contains the two defined properties on their respective instances. Structural data such as `reg` and GPIO controllers still participates in addressing, reference validation and full-tree inspection.

## Implementation

1. **Scoped topology reads.** Extend the existing revision route with an explicit managed scope, retaining existing calls. Start from the visible parameter identities in the requested organization, project, set and revision. Query the matching instances, ancestors and final values. A logical-node detail request rechecks that scope and includes its evidence. Compute ancestor enablement separately. Distinguish a successful empty result from an error, loss of permission or a stale selection.
2. **Workbench entry points.** Effective configuration opens in managed mode and offers the complete tree. Bind scope, node and revision to navigation, including source links and browser history. Load a managed summary and bindings on the Project parameters landing page. Fetch provenance when the user opens an instance. Discard late results after project, set, revision or instance changes. Source editing, approval and debugging continue to use the full build inputs.
3. **Immutable source index reuse.** Identify reusable declarations by file version and inputs affecting their parse. Reuse eligible declarations across revisions while retaining revision-local occurrence identities, logical nodes and effect order. Cover changed files, macros, overlay order, deletion and recreation. Use a forward-compatible migration and preserve historical foreign keys and locators. Commit the index and revision atomically and apply existing file/project lifetime rules.
4. **Administrative discovery.** Keep source validation, managed parameters and required identity conflicts in normal publication. An administrator chooses the exact current revision and runs discovery using existing evidence and review workflows. Preserve historical decisions, deduplicate retries and concurrent requests, and reject stale revision selections.

## Acceptance

| Case | Observable outcome |
| --- | --- |
| New and upgraded projects | Equivalent effective source and registration produce the same eligible identities. Empty managed scope offers access to the complete tree. |
| Homonymous keys, repeated instances and disabled buses | Each visible value belongs to its own subject and source. Ancestor reachability and ordered overrides are correct. |
| First paint, selected detail and project switching | Initial requests carry the scoped summary and bindings. Details are fetched on demand. Late responses cannot replace the current selection. |
| Repeated files and changed inputs | Reusable source content is stored once. Each revision retains verifiable evidence and its own winning value. Changed inputs resolve to the new result. |
| Normal publication and explicit discovery | Normal publication avoids unrelated unknown-driver reviews. Explicit discovery produces actionable items and retries are idempotent. |
| Authorization and provenance | Foreign organizations, projects and revision nodes cannot be inspected or scanned. Existing edit, rollback and approval flows retain their evidence and access checks. |

Compare node counts, property counts and serialized response bytes for complete and managed reads on the same fixture. Compare index growth on two successive revisions. Measure deployed database growth and request latency on the actual installation.

### Verified fixtures

| PostgreSQL fixture | Full tree | Managed summary | Observation |
| --- | --- | --- | --- |
| Three drivers each declare `temp_para` | 6 nodes, 9 property effects, 9,141 bytes | 3 nodes, 2 property effects, 3,066 bytes | The two defined instances retained their own types and final values. |
| One managed parameter with 256 unregistered devices | 260 nodes, 515 property effects, 423,613 bytes | 3 nodes, 1 property effect, 2,068 bytes | Ordinary import created one binding, zero unknown evidence and zero review items. The single-node detail was 1,371 bytes. |

Sizes are uncompressed HTTP JSON bodies for the same revision. Two successive publications of the Aurora seed each kept 59 source nodes, 220 property occurrences and 220 effects. They shared 10,330 bytes of original source and one semantic index. The old representation repeated 24,478 bytes of node source substrings per revision. New revisions reconstruct those strings from indexed ranges. Actual database footprint also includes the index, revision records, TOAST compression and historical data.

Two versions of the managed reads were compared on the same PostgreSQL database using the standard Atlas seed with 120 parameter bindings. The initial implementation repeatedly scanned the revision when proving each source. The summary took 23.94–26.20 seconds and the revision-scoped parameter list took 23.82–25.79 seconds. Migration 0394 looks up the exact source pin by its primary key before checking its file version, node and winning property. The same requests took 54–95 ms and 196–242 ms respectively. The two implementations returned identical pins, values, nodes and winning effects for all 120 bindings in both Atlas and Aurora.

A controlled storage comparison counted the node heap and TOAST, the new foreign-key index and the full one-time cost of the reusable file indexes. At 2 revisions the old layout used 128 KiB and the new layout 288 KiB. The figures were 488 and 480 KiB at 10 revisions, and 1,328 and 960 KiB at 30 revisions. This comparison covers the changed storage subset. For a new project with a single publication, reduced reads and review work are the immediate gains.

All 240 historical source links in the two projects selected the matching property in its pinned file version. A browser check covered `vth_correct_para` in Atlas v1 at line 149 and the root property `board_id` in Aurora v2 at line 5. When the file index folds an `&label` override into its target, the property name, line and column identify the declaration. If an older link supplies only a line and multiple declarations match there, the viewer shows that source line and leaves the property selection empty.

## Upgrade and verification

Deploy schema changes before the compatible readers, writers and UI. Verify a historical exact source, the first new revision, reuse on a second revision and explicit complete-tree access. The existing self-hosted backup covers the database and object store together. If a deployment must be restored, use a compatible application or restore the matching pre-upgrade database and object backup.

Verification includes populated PostgreSQL fixtures, HTTP and component tests, a PC browser check for the affected routes, type checking and a build. Update both user guides. Record actual outcomes with the delivered change.

## Documentation Impact Matrix

| Document | Change |
| --- | --- |
| Parameter management user guide, English and Chinese | Describe the default managed scope, explicit full-tree access, pinned source navigation and driver discovery. |
| OpenAPI contract and generated database schema | Document the scope and node selectors, discovery result, source index, revision evidence and migration constraints. |

## Documentation Update Gate

Verify the published route contract and regenerate the database reference from the migrations using PostgreSQL with pgvector. Check the two user guides against the actual button labels and the behavior of the two workbenches.
