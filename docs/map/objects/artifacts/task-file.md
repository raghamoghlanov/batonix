---
type: object
cluster: artifacts
universe: live
status: verified
verified: 2026-12-16 @ c31a8cf
entity: packages/orchestrator/src/artifacts/tasks.ts
description: "A Tech Lead task (docs/tasks/T-NNN.md): frontmatter, template, dependencies."
---

# Task file

One unit of work for the task loop: `docs/tasks/T-NNN.md` in the product repo, written by the
Tech Lead. The loop reads the folder to pick the next task.

## Why this shape

The Tech Lead's output is a folder, not one document, so each task can get its own branch and
worktree and be merged on its own. Dependencies are explicit (`depends_on`), so the loop
takes the first task whose dependencies are merged, and a cycle is refused before any code is
written.

## Shape

- Frontmatter: `id` (`T-NNN`, must match the file name), `title`, `type`
  (`setup` | `feature` | `chore`), `depends_on`, `stories`.
  `packages/orchestrator/src/artifacts/tasks.ts:14-35`
- `validateTaskFolder(projectDir, "docs/tasks/", templatePath, maxTasks)`: no task files,
  more than `defaults.max_tasks`, bad frontmatter, a missing or empty section of
  `templates/task.md`, an unknown dependency, a cycle.
  `packages/orchestrator/src/artifacts/tasks.ts:94-145`
- `findDependencyCycle`: depth-first search, reported as `T-002 → T-003 → T-002`.
  `packages/orchestrator/src/artifacts/tasks.ts:147`
- `readTasks(dir)` and `nextReadyTask(tasks, done)`: the first task by id whose
  dependencies are all done. `packages/orchestrator/src/artifacts/tasks.ts:76-92`
- `type` decides the loop's path: `feature` goes to QA first, `setup` and `chore` straight to
  the Developer.

## Connected to

- **owns:** `Task`
- **owned-by:** the Tech Lead stage (writes), `nodes/pick-task-node.ts` (reads)
- **joins:** [graph-state](../graph/graph-state.md) (`tasks`, `currentTask`),
  [task-worktree](../workspace/task-worktree.md), [product-docs](product-docs.md)
  (`missingTemplateSections`)
- **looks-like-but-is-not:** a [review report](review-report.md), which is per task but
  written by the Reviewer in `docs/reports/`.

## If you change this

- **Hits:** a new frontmatter field or `## ` section needs the zod schema or `templates/task.md`,
  the Tech Lead's role file, and the fake agent's hard-coded tasks (`taskFile` in
  `packages/fake-agent/src/fake-claude.ts`), or the end-to-end tests fail validation; a new `type` needs `CurrentTask.type`
  and the routing in `nodes/pick-task-node.ts`; `packages/orchestrator/tests/tasks.test.ts`.
- **Does not hit:** document stages before the Tech Lead; the reviewer's report format.

## Surfaces

| Surface | Role |
|---|---|
| Tech Lead agent | Writes |
| `nodes/role-node.ts` | Validates the folder |
| `nodes/pick-task-node.ts` | Reads, picks the next task |
| The human at `gate_tasks` | Reads (gate off by default) |

## See

- Source: `packages/orchestrator/src/artifacts/tasks.ts`, `packages/assets/templates/task.md`
