# WiseEff frontend decision and page standards (P2 / P3)

[Chinese](../../zh-CN/exec-plans/active/2026-12-13-design-system.md) · [Pilot](2026-12-13-antd-pilot.md) · Base fec080b

## Scope and decision

Prefer Ant Design 6 on new lazy business surfaces. Keep React data ownership, routing, authorization and keyboard/focus contracts intact. Keep the startup shell and specialist editors separate. Migrate existing screens by task. The pilot demonstrated integration at three entry points. Deployment latency, real API acceptance and rework across changes need separate observations. Bundle sizes cannot predict effort or wait time.

## Delivery and acceptance

1. Share one scoped provider across pilot and new screens. Read root palette, spacing, radii, type and density. Check light/dark switching, focus, isolation and production entry dependencies.
2. Define supported controls including controlled selection, forms, feedback and layout. Preserve specialist pickers, modal focus and leave protection. Verify submit, disabled, error and retry behavior. Keep one source of business data.
3. Compose existing list, settings, overview and navigator layouts. Exercise list filters and reset in feedback administration and a controlled form dialog in public experience registration. Cover empty, failed and repeated requests and keyboard behavior. Keep permissions, API, routes and data unchanged.
4. Block out-of-scope imports, resets, growing legacy usage and new pages bypassing templates. Check production entry dependencies and measure first visits. Run behavior tests, standards, build and desktop browser checks. Separate fixtures from API evidence. Require current CI.
5. Follow with organization and members, parameter administration, project workbenches, debugging and source. Review CSS additions, rework, first visit and business results per batch. Remove dependencies after replacements and zero references. Revert the frontend change to roll back this batch.

## Documentation Impact Matrix

| Reader | Impact |
| --- | --- |
| Developers and reviewers | Bilingual frontend, design and verification guidance for template selection and migration. |
| Users and operators | Same filtering, saving, permissions and deployment. No database or API migration. |

## Documentation Update Gate

Update constraints, examples, behavior tests and bilingual docs with new components or patterns. Run documentation governance and database documentation checks.
