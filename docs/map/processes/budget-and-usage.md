---
type: process
universe: live
status: verified
verified: 2026-12-16 @ c31a8cf
consumes: [../objects/workspace/usage-ledger.md, ../objects/roles/pipeline-settings.md]
produces: [../objects/workspace/usage-ledger.md, ../objects/graph/graph-state.md]
description: "Usage recorded per run, shown as Σ and batonix cost, and the budget that holds new stages near a subscription limit."
---

# budget-and-usage

Every agent run's usage is recorded; before each stage the latest limit windows are checked
against the budget, and a stage that would push a window past it waits for the reset.

## Input → Movement → Output

The usage each run reports (tokens, API-equivalent `$`, limit windows) and the `budget`
thresholds. Runs append to the ledger; `pauseIfOverBudget` and the idea discussion ask
`projectBudgetBreach()` for the first window past its threshold that has not reset. The `Σ`
lines and `batonix cost`, and a `rate_limit` pause with the window's reset time when over.

## Why this shape

On a subscription nothing is billed per token: `$` measures the size of the work, and the real
budget is the 5-hour and 7-day windows. The windows are shared with everything else the human
runs on the subscription, so the budget leaves room (a fifth of the week by default). A window
that already reset, or never said when, never holds the pipeline: the pause would have no end.
A limit reset early is invisible to the ledger (no run reports windows while the budget holds
the stages), so `batonix resume` asks and records it.

## Steps

1. `recordUsage` after every run that reported usage, `ok: false` for failed ones.
   `packages/orchestrator/src/nodes/stage-runner.ts:235-247`
2. `projectBudgetBreach` = `budgetBreach(latestLimits(readUsage(project)), budget)`.
   `packages/orchestrator/src/budget.ts:21-45`
3. Over budget at a stage start → `rate_limit` pause with `budgetMessage`.
   `packages/orchestrator/src/nodes/stage-runner.ts:392-402`
4. Over budget at the idea discussion → the runner prints the budget and exits without
   asking. `apps/cli/src/runner.ts:218-230`
5. `askAboutLimitResets` (terminal only): a yes → `appendLimitReset`.
   `apps/cli/src/runner.ts:288-302`
6. Shown by `usage-report.ts`: `stageSummary` after `✔`, `projectSummary` at the end,
   `costReport` for `batonix cost`. `packages/orchestrator/src/usage-report.ts:22-78`

Window names are matched as strings across the adapters, `budget` and `windowLabel`; tests keep
the three in step.

## If you change this

- **Hits:** `packages/orchestrator/tests/budget.test.ts`, `usage-report.test.ts`; window names
  in both adapters and `default.yaml`; the over-budget scenarios in `apps/cli/tests/pipeline.test.ts`.
- **Does not hit:** the CLI's own rate-limit handling ([errors](../objects/kernel/errors.md)), which
  still pauses if the budget let a stage start too close to the limit.

## Surfaces

| Surface | Role |
|---|---|
| The human | Reads `Σ`, `batonix cost`; reports early resets |
| `default.yaml` `budget:` | Thresholds; `1` turns one off |

## See

- Objects: [usage-ledger](../objects/workspace/usage-ledger.md), [pipeline-settings](../objects/roles/pipeline-settings.md)
- Source: `packages/orchestrator/src/budget.ts`, `packages/orchestrator/src/usage-report.ts`
