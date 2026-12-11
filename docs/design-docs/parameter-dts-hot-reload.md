# DTS hot reload for project parameters

[中文方案](../zh-CN/design-docs/parameter-dts-hot-reload.md)

## Definition and adoption

Store `supportsDtsHotReload` on an immutable definition revision. A Driver or NodeType author enables it after checking that the running driver re-reads and applies the property. Evaluate each definition independently, including properties on owned child nodes. A JSON ConfigurationSchema cannot declare support. Absence in a published revision means false. Changing effective support creates a semantic revision. Debugging uses the revision currently bound to the project.

The publication manager compares each project's live DTS bindings against the current published heads on startup and periodically thereafter. It advances a binding when the flag changed and all other definition content matches across the two revisions. This covers existing installations and both directions of a switch. Other content differences keep the project on its previous revision. Each project batch commits the binding, a current value with the same payload, its exact DTS provenance, binding history, and a system audit event together. Historical configuration reads and restores use the pins belonging to the original source revision.

When other definition content has changed, an organization or platform administrator can preview the revisions from the project list. Each entry shows the definition differences, DTS source, current project value and its validation against the target definition. Apply revalidates the values and checks the catalog release, definitions, revisions, values and sources. All selected bindings commit together with an audit identifying the administrator. A change in units preserves the numeric value. The same administrator can retry a successful selection and receive its original result.

## Delivery plan

| Stage | Implementation | Acceptance |
|---|---|---|
| Publish the declaration | Extend the release schema, builder, compiler, content digest, materialization read model and public DTO. Preserve existing immutable releases and their digests. | Older artifacts verify and load. Changing only support creates one new semantic revision. Unrelated edits preserve the value. |
| Maintain definitions | Provide the setting in creation, revision editing, review, history and details. Carry it through staged previews, conflict recovery and publication. | An author can enable and disable support and read back the published revision. A stale editor can retain the intended value while loading the latest revision. |
| Import and export | Use the Markdown field `支持 DTS 热重载` with values `是` and `否`. Omission defaults to false on creation and preserves the value on revision. Include this rule in both revision exports, driver-directory ZIP exports and their template. | An unchanged download reimports with zero changes. Changing only the flag previews a semantic change. Invalid or duplicate values identify the file, parameter and line. |
| Enforce device eligibility | Evaluate the project's effective revision, DTS source, path, supported shape and required baseline at the candidate and execution boundaries. Revalidate against the exact run targets on deployment, retry and compensating restore. | An unsupported binding submitted directly cannot initiate device I/O. Historical runs and evidence remain readable. Changing the effective revision after preflight requires a fresh eligible run. |
| Present project candidates | Use eligible project bindings for the table, tree, column filter, counts and workbench handoff. Keep the ancestors of eligible children and clear stale selections. | Drivers and modules with no eligible descendants disappear. Invalid or mixed links cannot select extra bindings. A project with no candidates has an explicit empty state. |
| Roll out and verify | Exercise catch-up and later publications with PostgreSQL and the DTS toolchain. | A new project run can use an adopted flag. A preflight made with an older binding is rejected. Repeated sweeps preserve the current value and history. |

Maintenance freeze and outstanding edits can defer adoption. The manager retries after these conditions clear. Publishing and adoption have separate transactions, so a successful publication can precede the change in the debug list. Existing authorization, sensitive-parameter confirmation and post-deployment behavioral verification still apply.

[Definition and bulk maintenance](../user-guide/parameter-management.md) · [Device debugging](../user-guide/device-debugging.md)
