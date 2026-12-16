---
type: object
cluster: graph
universe: live
status: verified
verified: 2026-12-16 @ c31a8cf
entity: packages/orchestrator/src/graph/state.ts
description: What the graph remembers between steps, and the types of its stops.
---

# Graph state

`BatonixState`: everything the graph carries from node to node, plus the payloads a node hands
to `interrupt()` and the answers the human sends back.

## Why this shape

`SqliteSaver` stores a snapshot of this state after every node, so the state is what makes
`batonix resume` possible and must stay small and serializable. Record fields (`stages`,
`gates`, `feedback`, `tasks`) merge with a reducer, so a node returns only the keys it
changes; the rest are last-write-wins. In-stage progress that must survive a crash *inside*
a node is not here: it lives in the [journal](../workspace/journal.md).

## Shape

- Fields: `projectDir`, `stages` (`done` / `paused` / `blocked`), `gates` (decision, comment,
  time; accepting the idea is `idea: approved`), `feedback` (a comment for a role's next run),
  `tasks` (merged tasks), `discussionMessage`, `currentTask`, `pause`, `next`.
  `packages/orchestrator/src/graph/state.ts:79-93`
- `PauseInfo`: `kind` = `rate_limit` | `auth` | `blocked`, the stage to return to, its journal
  key when it differs (`T-003/developer`), message, reset time, hint, problems.
  `packages/orchestrator/src/graph/state.ts:14-24`
- `CurrentTask`: id, title, type, branch, base branch, worktree, QA's test files, review
  rounds. `packages/orchestrator/src/graph/state.ts:59-73`
- `InterruptPayload = GatePayload | DiscussionPayload | PauseInfo` and the answers
  `GateAnswer`, `DiscussionAnswer`, `PauseAnswer`, sent back with `Command({ resume })`.
  `packages/orchestrator/src/graph/state.ts:26-57`

## Connected to

- **owns:** `PauseInfo`, `CurrentTask`, the interrupt payloads and answers
- **owned-by:** [graph](graph.md)
- **joins:** [journal](../workspace/journal.md) (`PauseInfo.journalKey`),
  [task-worktree](../workspace/task-worktree.md) (`CurrentTask.worktree`, `branch`)
- **looks-like-but-is-not:** the [journal](../workspace/journal.md): the state is saved between
  nodes, the journal inside one stage.

## If you change this

- **Hits:** every node in `nodes/` that reads or returns the field; `apps/cli/src/runner.ts`
  (answers stops by payload `kind`) and `apps/cli/src/cli.ts` (`status` reads `stages`, `gates`,
  `tasks`, `currentTask`); old `checkpoints.db` files of existing projects, which still hold
  the old shape.
- **Does not hit:** adapters, the usage ledger, the journal file format.

## Surfaces

| Surface | Role |
|---|---|
| `nodes/*.ts` | Read and update |
| `apps/cli/src/runner.ts`, `apps/cli/src/cli.ts` | Read via `getState`; answer interrupts (through `@batonix/orchestrator/state`) |
| `<product>/.batonix/checkpoints.db` | Persisted snapshot |

## See

- Source: `packages/orchestrator/src/graph/state.ts`
