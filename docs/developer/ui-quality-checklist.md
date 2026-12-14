# UI quality checklist

> Chinese: [UI quality checklist](../zh-CN/developer/ui-quality-checklist.md)

WiseEff primarily serves PC users. This policy replaces the former repository-wide mandatory desktop/tablet/mobile walkthrough. Older general three-viewport instructions do not add a second gate. Explicit device-specific requirements in an accepted release or feature contract still apply to that work.

## Build on the existing design system

Select templates using the [frontend guide](../FRONTEND.md) and [design system](../design-docs/ui-design-system.md). Scope DesignProvider to lazy features. Reuse ModalDialog, ConfirmDialog, ColumnFilter and DataTable. Check ui:check legacy limits and production entry size.

Preserve design tokens, Chinese-first copy, shared formatters, keyboard focus, accessible labels and errors, dialog focus handling, and reduced-motion support. Exercise loading, empty, error, disabled, and interaction states affected by the change, not every unrelated state on the page.

## One PC check by default

| Change | Minimum browser observation |
| --- | --- |
| Local copy, icon, or isolated visual fix | Affected route/state at `1440x900`; inspect wrapping and the changed element. |
| Form, search, filtering, navigation, dialog, or other interaction | Relevant success, failure, and keyboard flow at `1440x900` in the real runtime. |
| Layout, dense tables, shared chrome, or resizing | Same desktop check; add a single compact PC window such as `1280x800` only where the changed layout could fail. Check the affected route or boundary, not the entire site again. |
| Explicit mobile/tablet support or a device-specific release contract | Opt into the required extra viewport checks for that scope. |

Use existing focused Playwright tests or an available real-browser tool. `playwright-cli` is optional unless the accepted contract explicitly names it. Existing equivalent evidence for the current candidate need not be repeated manually. A DOM snapshot alone is not visual evidence: capture and inspect a screenshot for appearance or layout changes. Routine interaction-only changes do not require an unrelated screenshot gallery.

Check relevant console and network failures. Distinguish pre-existing problems from regressions. Missing browser capability blocks browser acceptance, not independent safe implementation; report the gap without claiming verification passed.

## Automated quality profiles

`npm run acceptance:responsive` and the responsive project within `npm run acceptance:quality-run` use the desktop-only profile by default. All existing routes and desktop layout assertions remain. Accessibility and visual projects, native CI receipts, and the Merge bar are unchanged.

The full quality run also includes a bounded `compact` project at `1280x800` in light and dark. It covers one representative of NavigatorWorkbench, AdminListPage, OverviewPage, SettingsFormPage, ReviewInbox and RetiredNotice, plus all former Catalog budget failures: `/parameter-admin`, `/parameter-admin/specs`, `/parameter-admin/modules` and `/parameter-admin/specs/identity-mapping`. The nine routes in `e2e/quality/compact-routes.ts` add 18 checks, not a second full route matrix. Existing scroll/control budgets are unchanged; Catalog uses the shared template's bounded, internally scrolling panes. CI reports Playwright wall time in the job summary and retains the 35-minute quality-job limit. The coordinator must confirm the actual runtime fits that limit.

```bash
# Normal PC layout gate (1440x900).
npm run acceptance:responsive
# Optional compact PC check: select only the affected tests.
WISEEFF_QUALITY_VIEWPORT_PROFILE=compact npm run acceptance:responsive -- --grep '/parameter-admin'
# Explicit compatibility check (desktop, tablet, mobile).
WISEEFF_QUALITY_VIEWPORT_PROFILE=extended npm run acceptance:responsive
```

The profiles are `desktop`, `compact`, and `extended`; an invalid value fails rather than silently reducing coverage. Test titles identify the actual viewport. A default PC run does not prove tablet/mobile compatibility. Specialized viewport tests outside this shared responsive suite are not removed or relabeled by the profile.

## Quality phase timings and optional UI readiness

The authenticated content surface exposes `data-runtime-state="loading|ready|error"` and `aria-busy` from its owning initial API domain (parameters, logs or debugging). While loading, page content is native `inert`; navigation and the status/retry surface stay available. Each domain settles independently, so unrelated device discovery, optional polling and other pages' requests cannot hold the surface. Error retains the no-demo-data warning and retry; a successful retry restores `ready`. Domain pages' existing loading/error states still apply after this initial shell contract.

Acceptance `prepareInteractionSurface` requires every mounted readiness owner to be `ready` after navigation/reload; it does not infer readiness from a banner disappearing. Bearer sign-in navigation waits for the same readiness markers; initialization/failure tests continue to use direct navigation. The node catalog owns its required nodes/modules load, cancellation and retry; its marker composes with the shell marker, while optional device discovery cannot hold it. The node-debugging route retains its device requirements. Tests intentionally exercising initialization or failure bypass that helper: hold an actual required API response, press at a rendered control before release, settle the response, then release the pointer and verify no unintended menu/confirmation. Reuse existing API scenarios and runtime; no blanket sleeps, `networkidle`, larger retries or extra browser environment.

Every quality test attempt includes a `quality-phase-timings` JSON attachment in the existing Playwright JSON/HTML results. Named `quality:navigation`, `quality:readiness`, `quality:axe`, and `quality:capture` steps record durations in milliseconds, per-phase totals, failures, retry number, and test duration. Capture includes screenshots and consistency measurements. Nested phase steps count only once; phases not exercised have zero totals. These operation timings are not lane wall time; compare before/after CI job durations separately.

The hidden `xiaoze-popup-readiness` marker reports `closed` only after the popup layer unmounts; the harness also asserts that the layer is hidden. The `xiaoze-toggle-hint-readiness` marker reports `pending`, `revealed`, or `suppressed`. First-use checks still wait for the real 1.4-second reveal, while dismissed/already-shown hints settle immediately without an absence timeout. `revealed` means rendered, not necessarily CSS-visible (dialogs can hide it); the harness dismisses visible hints and retains the hidden-state assertion. Geometry, axe rules, screenshot assertions, masks, and baselines remain unchanged.

## Native checks and evidence

Run focused component/behavior tests, `npm run build` for TypeScript/Vite/routing/shared-type changes, `npm run lint` for affected frontend code, and `npm run ui:check` for styling, tokens, dialogs, motion, or visible copy. For interaction changes, review relevant acceptance specs, requirement IDs, operation IDs, and operation-evidence impact under `docs/PLANS.md`.

Provide one compact summary: candidate, routes/runtime, actual viewport and interactions, command outcomes, inspected screenshots when relevant, console/network findings, and missing evidence. Keep artifacts sanitized. Do not repeat the entire checklist in the skill, PR, and final response.
