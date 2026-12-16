---
type: process
universe: live
status: verified
verified: 2026-12-16 @ c31a8cf
consumes: [../objects/artifacts/task-file.md, ../objects/workspace/product-commands.md]
produces: [../objects/workspace/task-worktree.md, ../objects/artifacts/review-report.md, ../objects/graph/graph-state.md]
description: "pick_task → QA → Developer → Reviewer → merge_task: one task at a time, each in its own worktree."
---

# task-loop

After the Tech Lead, the graph builds the product task by task: pick the next ready task,
have it tested, implemented and reviewed in its own worktree, merge it, repeat.

## Input → Movement → Output

The task files in `docs/tasks/` and the product's `batonix.yaml`. Each round picks the first
task whose dependencies are merged, runs QA (features only), the Developer and the Reviewer
in a worktree, and merges the branch `--no-ff`. All tasks merged into the base branch, or a
`blocked` pause on the stage that cannot finish.

## Why this shape

The orchestrator runs the product's own commands: an agent may say "tests pass", but the
stage ends only when the orchestrator saw them pass. QA's tests must *fail* before the
Developer starts, and the Developer may not touch them, so the tests are not written to fit
the code. The Reviewer runs another vendor's model by default. Every node is safe to run
twice (an existing worktree is reused, a merged branch skipped), because LangGraph reruns a
node that was interrupted.

## Steps

1. `pickTaskNode`: `readTasks` → `nextReadyTask` → `openTaskWorktree` → `currentTask`;
   `feature` → `qa`, `setup` / `chore` → `developer`; none left → END; tasks left but none
   ready → `Fatal`. `packages/orchestrator/src/nodes/pick-task-node.ts:15-58`
2. QA: some file changed, `install` passes, `test` **fails**; the changed files become
   `currentTask.testFiles`. `packages/orchestrator/src/nodes/task-role-nodes.ts:67-106`
3. Developer: `testFiles` untouched; `install`, `check`, `test` all pass (T-001 creates
   `batonix.yaml`). `packages/orchestrator/src/nodes/task-role-nodes.ts:108-205`
4. Reviewer: the report matches `review.md` with a verdict and nothing else changed;
   `approve` → `merge_task`; `changes` → findings to `feedback.developer`, `reviewRounds + 1`
   → `developer`, or a `blocked` pause after `review_rounds`.
   `packages/orchestrator/src/nodes/task-role-nodes.ts:207-272`
5. `mergeTaskNode`: `mergeTaskBranch`, `removeTaskWorktree`, `tasks[id] = done` →
   `pick_task`. `packages/orchestrator/src/nodes/merge-task-node.ts:7-19`

Each task stage runs [run-stage](run-stage.md) with the journal key `T-NNN/<role>`.

## If you change this

- **Hits:** `apps/cli/tests/pipeline.test.ts` (task scenarios, `review-changes`,
  `developer-incomplete`); the QA, Developer and Reviewer role files; the fake agent's task
  outputs.
- **Does not hit:** document stages and their gates.

## Surfaces

| Surface | Role |
|---|---|
| Task-stage agents | Work in the worktree |
| The human | Fixes a blocked task in its worktree; resolves merge conflicts |

## See

- Objects: [task-file](../objects/artifacts/task-file.md), [task-worktree](../objects/workspace/task-worktree.md), [review-report](../objects/artifacts/review-report.md), [product-commands](../objects/workspace/product-commands.md)
- Source: `packages/orchestrator/src/nodes/task-role-nodes.ts`
