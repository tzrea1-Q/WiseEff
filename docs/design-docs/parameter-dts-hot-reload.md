# DTS hot reload for project parameters

[中文方案](../zh-CN/design-docs/parameter-dts-hot-reload.md)

## Definition and adoption

Store `supportsDtsHotReload` on an immutable definition revision. A Driver or NodeType author enables it after checking that the running driver re-reads and applies the property. Evaluate each definition independently, including properties on owned child nodes. A JSON ConfigurationSchema cannot declare support. Absence in a published revision means false. Changing effective support creates a semantic revision. The project uses the revision named by its Binding, so projects that run different driver versions can adopt different declarations.

## Delivery plan

| Stage | Implementation | Acceptance |
|---|---|---|
| Publish the declaration | Extend the release schema, builder, compiler, content digest, materialization read model and public DTO. Preserve existing immutable releases and their digests. | Older artifacts verify and load. Changing only support creates one new semantic revision. Unrelated edits preserve the value. |
| Maintain definitions | Provide the setting in creation, revision editing, review, history and details. Carry it through staged previews, conflict recovery and publication. | An author can enable and disable support and read back the published revision. A stale editor can retain the intended value while loading the latest revision. |
| Import and export | Use the Markdown field `支持 DTS 热重载` with values `是` and `否`. Omission defaults to false on creation and preserves the value on revision. Include this rule in both revision exports, driver-directory ZIP exports and their template. | An unchanged download reimports with zero changes. Changing only the flag previews a semantic change. Invalid or duplicate values identify the file, parameter and line. |
| Enforce device eligibility | Evaluate the project's effective revision, DTS source, path, supported shape and required baseline at the candidate and execution boundaries. Revalidate against the exact run targets on deployment, retry and compensating restore. | An unsupported binding submitted directly cannot initiate device I/O. Historical runs and evidence remain readable. Changing the effective revision after preflight requires a fresh eligible run. |
| Present project candidates | Use eligible project bindings for the table, tree, column filter, counts and workbench handoff. Keep the ancestors of eligible children and clear stale selections. | Drivers and modules with no eligible descendants disappear. Invalid or mixed links cannot select extra bindings. A project with no candidates has an explicit empty state. |
| Roll out and verify | Keep unannotated deployed catalogs readable. Use simulated driver definitions for positive fixtures and legacy snapshots for negative fixtures. Verify with real PostgreSQL, the compiler/preflight and the browser. | Projects retain ordinary parameter access and historical results. Admins can export definitions, annotate reviewed properties, publish, and adopt the new revisions in the appropriate projects. |

Deploying the feature makes legacy unannotated bindings ineligible immediately. For an existing installation, plan the first batch of driver reviews before upgrading. Deploying a new catalog alone does not change the effective revision of a previously pinned project. Existing authorization, sensitive-parameter confirmation and post-deployment behavioral verification remain independent gates.

[Definition and bulk maintenance](../user-guide/parameter-management.md) · [Device debugging](../user-guide/device-debugging.md)
