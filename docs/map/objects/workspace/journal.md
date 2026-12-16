---
type: object
cluster: workspace
universe: live
status: verified
verified: 2026-12-16 @ c31a8cf
entity: packages/workspace/src/journal.ts
description: ".batonix/journal.json: where a stage stopped, for resuming in the middle of it."
---

# Stage journal

`.batonix/journal.json` in the product repo: one entry per stage, keyed by the role id or,
inside the task loop, by `T-003/developer`.

## Why this shape

LangGraph saves a checkpoint only *between* nodes, and a stage runs for minutes. If the
process is killed mid-stage, the checkpoint says "before the stage" and the node runs again.
The journal is written *while* the stage works (which session, whether the CLI confirmed it,
where git was before), so the rerun continues the same agent session instead of starting
from scratch and spending the subscription limit again.

## Shape

- `JournalEntry`: `status` (`running` | `done`), `sessionId`, `sessionStarted` (the CLI
  confirmed the session, so `--resume` is possible), `headBefore` (git rollback point if the
  session is lost), `attempt`, `transientRetries`, `problems` (last validation), `lastError`,
  `updatedAt`. `packages/workspace/src/journal.ts:16-29`
- `Journal`: `get`, `all`, `set`, `update`; every write rewrites the whole file.
  `packages/workspace/src/journal.ts:33-71`
- `stageLogFile(project, key)`: the stage's raw agent log, `.batonix/runs/<key>.jsonl` with
  `/` turned into `-`. `packages/workspace/src/journal.ts:74-76`

## Connected to

- **owns:** `JournalEntry`
- **owned-by:** `nodes/stage-runner.ts` (writes), `nodes/pause-node.ts` (resets attempts on
  `retry`)
- **joins:** [graph-state](../graph/graph-state.md) (`PauseInfo.journalKey`),
  [agent-adapter](../agents/agent-adapter.md) (session id), [errors](../kernel/errors.md)
  (`lastError`)
- **looks-like-but-is-not:** `checkpoints.db`, the graph state saved between nodes.

## If you change this

- **Hits:** `nodes/stage-runner.ts` (how a stage resumes), `nodes/pause-node.ts`,
  `nodes/task-role-nodes.ts` (task keys), `batonix status` and `batonix logs`
  (`apps/cli/src/cli.ts`); existing `journal.json` files in paused projects.
- **Does not hit:** the graph state; the usage ledger.

## Surfaces

| Surface | Role |
|---|---|
| Stage runner | Writes during every stage |
| `batonix status`, `logs` | Read |
| The human | Deletes it with `checkpoints.db` to rerun a project from the start |

## See

- Source: `packages/workspace/src/journal.ts`
