---
type: object
cluster: workspace
universe: live
status: verified
verified: 2026-12-16 @ c31a8cf
entity: packages/workspace/src/usage.ts
description: ".batonix/usage.jsonl: one line per agent run and per limit reset early, and the totals."
---

# Usage ledger

`.batonix/usage.jsonl` in the product repo: what every agent run cost in tokens, API-equivalent
dollars and subscription limits. `batonix cost` and the `Σ` line read it; the budget decides
from it whether a new stage may start.

## Why this shape

Append-only JSON lines, so a crash loses nothing and nothing is ever rewritten. Each record
holds the usage of **one run**, not the session it continued, so sums are never counted twice.
A limit the human reset early is a line of its own that is no run, so the last known state of
a window can be corrected without touching the history.

## Shape

- `UsageRecord`: the stage key, provider, session id, run mode, `ok`, plus the `AgentUsage`
  fields. `packages/workspace/src/usage.ts:11-22`
- `appendUsage`, `readUsage`. `packages/workspace/src/usage.ts:45-59`
- `appendLimitReset(project, window)`: mode and stage `LIMIT_RESET`, the window at 0, no
  models; `isAgentRun` tells it apart. `packages/workspace/src/usage.ts:35-72`
- Totals: `totalUsage`, `totalsBy` (by stage, or by task with `taskOf`), `totalsByModel`,
  `latestLimits` (the last reported state of each window). `packages/workspace/src/usage.ts:83-152`

## Connected to

- **owns:** `UsageRecord`, `UsageTotals`
- **owned-by:** `nodes/stage-runner.ts` (appends after every run)
- **joins:** [agent-adapter](../agents/agent-adapter.md) (`AgentUsage`, window names),
  [pipeline-settings](../roles/pipeline-settings.md) (`budget`), [product-repo](product-repo.md)
- **looks-like-but-is-not:** the run logs in `.batonix/runs/`, which hold the agent's raw output.

## If you change this

- **Hits:** `packages/orchestrator/src/budget.ts`, `packages/orchestrator/src/usage-report.ts`
  (`batonix cost`, the `Σ` line), `apps/cli/src/runner.ts` (asks whether a limit was reset);
  `packages/workspace/tests/usage.test.ts`; existing ledgers, which must still parse.
- **Does not hit:** the graph state, the journal.

## Surfaces

| Surface | Role |
|---|---|
| Stage runner | Appends a line per run |
| `budget.ts` | Reads `latestLimits` before every stage |
| `batonix cost`, the `Σ` line | Read totals |
| `apps/cli/src/runner.ts` | Appends a limit reset the human reports |

## See

- Source: `packages/workspace/src/usage.ts`
