---
type: object
cluster: artifacts
universe: live
status: verified
verified: 2026-12-16 @ c31a8cf
entity: packages/orchestrator/src/artifacts/review.ts
description: "The reviewer's report: its verdict and blocking findings."
---

# Review report

`docs/reports/review-T-NNN.md` in the task's worktree: the Reviewer's verdict on one task.

## Why this shape

The verdict is a frontmatter field, `verdict: approve | changes`, so the orchestrator reads
it without an LLM. `changes` must come with a non-empty `## Blocking findings` section, which
becomes the Developer's feedback for the next round; a rejection with nothing to fix would
loop forever.

## Shape

- `verdict: approve | changes`. `packages/orchestrator/src/artifacts/review.ts:13-20`
- `readReview(dir, reportPath)`: the verdict and the blocking findings, or the problems (no
  file, no verdict, `changes` with no findings). `packages/orchestrator/src/artifacts/review.ts:24-33`
- The path is built per task by the reviewer stage.
  `packages/orchestrator/src/nodes/task-role-nodes.ts:209`
- `review_rounds` in the [pipeline settings](../roles/pipeline-settings.md) caps how often one
  task may be sent back before it is blocked.

## Connected to

- **owns:** `Review`
- **owned-by:** the reviewer stage (`nodes/task-role-nodes.ts`)
- **joins:** [graph-state](../graph/graph-state.md) (`feedback`, `currentTask.reviewRounds`),
  [product-docs](product-docs.md) (`sectionText`), `packages/assets/templates/review.md`
- **looks-like-but-is-not:** a [task file](task-file.md).

## If you change this

- **Hits:** `templates/review.md` and the Reviewer's role file; the reviewer stage in
  `nodes/task-role-nodes.ts`; the fake agent's hard-coded review (`writeReview` in `packages/fake-agent/src/fake-claude.ts`); `packages/orchestrator/tests/review.test.ts`.
- **Does not hit:** document stages; the merge step (it only sees `approve`).

## Surfaces

| Surface | Role |
|---|---|
| Reviewer agent | Writes |
| `nodes/task-role-nodes.ts` | Reads the verdict, routes to `developer` or `merge_task` |

## See

- Source: `packages/orchestrator/src/artifacts/review.ts`
