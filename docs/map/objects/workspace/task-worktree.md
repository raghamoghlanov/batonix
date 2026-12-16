---
type: object
cluster: workspace
universe: live
status: verified
verified: 2026-12-16 @ c31a8cf
entity: packages/workspace/src/worktree.ts
description: A git worktree and branch per task, merged back when the task is done.
---

# Task worktree

`<workspace>/<name>.worktrees/T-NNN` on branch `task/T-NNN`: where QA, the Developer and the
Reviewer work on one task.

## Why this shape

Each task gets its own branch and folder, so a half-done task never touches the product
repo's base branch, a failed one can be inspected or fixed by hand in place, and running
several tasks at once later would only change `pick_task`. The merge is `--no-ff`, so `git log`
shows each task as one unit.

## Shape

- `openTaskWorktree(project, taskId)`: creates the worktree on a new branch from the repo's
  current branch, or returns the existing one (so a rerun after a crash reuses it).
  `packages/workspace/src/worktree.ts:18-43`
- `mergeTaskBranch(project, branch, title)`: commits the human's edits in the product repo,
  skips a branch already merged, merges `--no-ff`; a conflict aborts and throws `Fatal` with
  how to finish by hand. `packages/workspace/src/worktree.ts:45-61`
- `removeTaskWorktree(project, dir)`. `packages/workspace/src/worktree.ts:63-67`
- Git helpers underneath: `packages/workspace/src/git.ts` (commit as `batonix/<role>`,
  `resetTo`, `changedSince`, `isMerged`).

## Connected to

- **owns:** `TaskWorktree`
- **owned-by:** `nodes/pick-task-node.ts` (opens), `nodes/merge-task-node.ts` (merges, removes)
- **joins:** [graph-state](../graph/graph-state.md) (`currentTask.branch`, `worktree`,
  `baseBranch`), [task-file](../artifacts/task-file.md), [product-repo](product-repo.md)
- **looks-like-but-is-not:** the product repo itself: document stages run there, task stages
  never do.

## If you change this

- **Hits:** `nodes/pick-task-node.ts`, `nodes/merge-task-node.ts`, `removeProject`
  (deletes `<name>.worktrees/`), `packages/workspace/tests/worktree.test.ts`; the task scenarios
  in `apps/cli/tests/pipeline.test.ts`.
- **Does not hit:** document stages; the journal format (task stages only use a
  `T-NNN/<role>` key).

## Surfaces

| Surface | Role |
|---|---|
| Task-stage agents | Work in it |
| The human | Fixes a blocked task in it, resolves merge conflicts |

## See

- Source: `packages/workspace/src/worktree.ts`
