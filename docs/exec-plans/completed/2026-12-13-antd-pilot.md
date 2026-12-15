# WiseEff UI architecture and Ant Design pilot

Archived · 2026-12-15 · [Acceptance record](https://github.com/tzrea1-Q/WiseEff/issues/1682)

[中文](../../zh-CN/exec-plans/completed/2026-12-13-antd-pilot.md) · Base ba9c265 · First release merged. See the [design system plan](2026-12-13-design-system.md).

## Scope and decision

Reduce design rework by reusing layout, actions and feedback across new requirements. Exercise Ant Design 6 on three existing surfaces. Preserve React, Vite, data contracts, authorization and both themes. Keep the existing default elsewhere pending evaluation. Revert the pilot change for rollback. No data migration is needed.

## Sequence

1. Foundation. Pin dependencies and scope ConfigProvider to the pilot. Use Chinese, compact controls and existing theme tokens. Avoid global resets and eager app imports. Check theme switching and entry size.
2. Templates. Compose SettingsFormPage, NavigatorWorkbench and ModalDialog. Exercise settings, editing and workbench patterns. Use approved controls directly. Share layouts and domain invariants where necessary.
3. Quality. Enforce boundaries, control conventions and style isolation through ui:check in CI. Cover failure cases, types, builds and browser behavior. Check success, empty, errors and disabled controls for affected operations.
4. Decision. Compare implementation and review time, rework, custom styles and cold entry and route bytes on equivalent work. Mark missing evidence as unknown. Repair or revert regressions in access, data correctness, usability or performance. Decide on a new default before wider migration and dependency removal.

## Cases

| Surface | Scope | Preserve and verify |
| --- | --- | --- |
| Project reviewers | Settings matrix and individual assignments | Search with edits, inactive accounts, confirmation, conflicts and partial failures |
| Definition editor | Controlled fields, reload option and actions | One draft, constraints, preview, version drift and rechecking |
| Project parameters | Workbench pagination and filter actions | Page and size, keyboard, focus, no full load on remote page changes, draft selection and navigation |

Start with these patterns. Derive list, import, review, debugging and source templates from real use. Specify headings, actions, filtering, scrolling, empty and error states and unsaved guards. Preserve specialist file, tree and code controls. Avoid wrapping every primitive. Keep existing baselines.

Use impact selection. Check light and dark, keyboard, popups, focus, long content and overflow at 1440×900 and dense layouts at 1280×800. Record component, browser fixture, real API and remote CI evidence separately. Do not infer long-term savings without measurements. Only frontend guidance and this plan need bilingual updates. User flows and server contracts remain unchanged.

## Pilot follow-up

The three pilot workflows continued into P4. Project reviewer assignments use a settings matrix and confirmation, definitions keep a single controlled draft through conflicts, and the parameter workbench keeps server paging and keyboard navigation. Reuse the templates for common structure and preserve these state contracts in the owner. See the [closeout review](2026-12-13-design-system.md) for the expanded scenarios, measurement method and outstanding deployment and effort data.

## Documentation Impact Matrix

| Audience | Files and impact |
| --- | --- |
| Developers | Update both frontend guides with pilot boundaries, template choices and checks. |
| Users and operators | Same commands, workflows and data. No deployment step, API or schema change. |

## Documentation Update Gate

Keep scope and behavioral exceptions synchronized with the Chinese companion and both guides. Run documentation governance and schema checks whenever the pilot scope changes.
