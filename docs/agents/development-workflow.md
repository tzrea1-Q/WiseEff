# Development workflow

> Chinese: [Development workflow](../zh-CN/agents/development-workflow.md)

## Define the result

For each deliverable, identify the observable change, constraints to preserve and evidence that would establish completion. Use the task or PR for a bounded change. Maintain a durable plan for cross-session, multi-team, architectural or risky rollout work and whenever the accepted contract requires it. Retain existing documentation, bilingual, UI coverage and review obligations.

Apply the [sealed protocol](agent-delivery-protocol.md) and named program rules only to Wayfinder #668 children #683–#735 and Issues explicitly adopting it. Follow their specified PR lifecycle.

## Implement and verify

Start from the affected behavior and nearby tests. Reproduce defects where practical. Trace the cause through shared callers, fix the affected paths and exercise the original failure again. Inspect the diff for unintended changes.

| Change | Acceptance evidence |
| --- | --- |
| Documentation only | `npm run docs:check` and `git diff --check` |
| Behavior or API | Focused tests of the public behavior and relevant failure cases, plus review of affected integrations |
| Visible UI | Real interactions and screenshots per the [UI checklist](../developer/ui-quality-checklist.md). Use the selector's commands with isolated `WISEEFF_RUNTIME_LANE` IDs. `WISEEFF_QUALITY_LANE` selects coverage only. |
| Sensitive changes listed in [AGENTS.md](../../AGENTS.md) | Invariants, adversarial tests and independent diff review. Use real PostgreSQL for database invariants and retain any required roles, fixtures and additional reviews. |

Combine applicable rows. Use the [verification tiers](../developer/verification-matrix.md#verification-tiers) and [agent budget](../developer/verification-matrix.md#agent-verification-budget). A delegated task needs an outcome, owned paths, acceptance evidence and stopping point. The coordinator runs outstanding gates outside the implementer's budget. Keep both fallback selections intact. `verify:plan/run/report` are diagnostic only. Leave memo and enforcement disabled pending separate activation.

## Recover from failures

Use the first actionable failure to test a specific hypothesis. Fix the cause, repeat the failed check and rerun checks affected by the fix. Change approach if the evidence disproves the hypothesis. After a rebase recheck affected behavior, identifiers and artifacts, including applicable TypeScript and build gates.

When a dependency is unavailable, try an authorized equivalent and continue independent work. Document any remaining gap, its owner and what would unblock it. Keep required evidence pending until it exists. Self-review cannot fulfill an independent review.

For CI failures, follow the [compact failure index](../developer/verification-matrix.md#compact-failure-index-navigation) for the exact run, attempt and shard. Record evidence for the classification (product, test/harness, infrastructure, intended baseline change or unknown). Visual replacements require approval for each image and normal Linux comparison.

## Deliver within authorization

For authorized PR work, use one PR per Issue or coherent change on current `main`. Use a draft when early CI feedback helps. Check CI for each pushed head, fix findings on the same PR and review the changed areas again. Confirm the real `Merge bar` before marking a draft ready.

For CI setup changes compare equivalent jobs before and after, recording head, run, job, cache hit or miss, dependency installation, cache restore and browser setup times. Mark missing measurements explicitly.

Keep evidence in the PR description with base, head, environment, commands, pass/fail/skip counts and applicable screenshots. Report these states separately.

| State | Completion criterion |
| --- | --- |
| Effect approved | Explicit human approval of the rendered behavior for this scope and version. Use not applicable only for invisible changes. |
| Affected regression complete | All required checks passed on the current source and relevant environment. List failures, skips, zero-test runs and missing checks. |
| Merge ready | The exact pushed head has a successful real `Merge bar`, required checks, artifacts, reviews and applicable approval. Ignore stale runs and `Merge bar (ignored label)`. |

When merge is authorized, proceed once ready and confirm the resulting revision. Report the actual delivery state. For a handoff, include the remaining work, relevant local changes, decisions and evidence locations.
