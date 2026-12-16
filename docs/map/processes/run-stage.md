---
type: process
universe: live
status: verified
verified: 2026-12-16 @ c31a8cf
consumes: [../objects/roles/role.md, ../objects/roles/prompt-layers.md, ../objects/workspace/journal.md, ../objects/agents/agent-adapter.md]
produces: [../objects/artifacts/product-docs.md, ../objects/workspace/usage-ledger.md, ../objects/graph/graph-state.md]
description: "runStage: one stage, attempted until its result passes the orchestrator's check or a human is needed."
---

# run-stage

The one loop every stage goes through: start or continue the agent session, run the agent,
check the result, retry, pause or finish.

## Input → Movement → Output

A `Stage`: the role, its adapter, where the agent works, its brief, and the stage's own
`validate` and `finish`. The runner attempts the agent until `validate` returns no problems,
reacting to each error by its kind. A commit authored `batonix/<role>`, a `done` journal entry
and a state update with `next`; or a `pause` that sends the graph to `await_human`.

## Why this shape

The loop is the same for every stage; only `cwd`, `brief`, `readableDirs`, `validate` and
`finish` differ, so a new stage kind needs no new loop. It never calls `interrupt()`: when a
human is needed it returns `pause` and the router does the rest. It writes the
[journal](../objects/workspace/journal.md) at each step, so a killed process continues the same
agent session instead of paying for the work twice.

## Steps

1. `stageBase`: project, role, adapter, journal, feedback from the state.
   `packages/orchestrator/src/nodes/stage-runner.ts:86-103`
2. `pauseIfOverBudget`: over a budget threshold → `rate_limit` pause before anything runs
   ([budget-and-usage](budget-and-usage.md)). `packages/orchestrator/src/nodes/stage-runner.ts:392-402`
3. `startOrContinueRun`: a `running` entry is continued (`interrupted` or `quality`); a
   finished session with feedback is revised in the same session; else a fresh session with
   `headBefore` = HEAD. `packages/orchestrator/src/nodes/stage-runner.ts:148-194`
4. Loop: attempts used up → `blocked` pause; `runAgentOnce` (prompt per run mode, usage
   appended to the ledger); an error → `reactToError`; else `validate`; problems → attempt
   + 1, `quality` mode. `packages/orchestrator/src/nodes/stage-runner.ts:110-142`
5. `reactToError`: by [error kind](../objects/kernel/errors.md); `session_not_found` resets git
   to `headBefore` and starts a new session. `packages/orchestrator/src/nodes/stage-runner.ts:303-361`
6. `completeStage`: commit, journal `done`, `✔` and `Σ`, then the stage's `finish`; clears
   `pause` and the role's feedback. `packages/orchestrator/src/nodes/stage-runner.ts:442-464`

## If you change this

- **Hits:** every stage (document, discussion and task stages); [resume-after-failure](resume-after-failure.md);
  `apps/cli/tests/pipeline.test.ts` scenarios (rate limit, incomplete developer, over budget).
- **Does not hit:** the graph topology; adapters, as long as they keep emitting the same events.

## Surfaces

| Surface | Role |
|---|---|
| `nodes/role-node.ts`, `nodes/task-role-nodes.ts` | Build the `Stage` and call `runStage` |

## See

- Objects: [role](../objects/roles/role.md), [journal](../objects/workspace/journal.md), [agent-adapter](../objects/agents/agent-adapter.md)
- Source: `packages/orchestrator/src/nodes/stage-runner.ts`
