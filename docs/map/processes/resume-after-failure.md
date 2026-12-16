---
type: process
universe: live
status: verified
verified: 2026-12-16 @ c31a8cf
consumes: [../objects/graph/graph-state.md, ../objects/workspace/journal.md]
produces: [../objects/graph/graph-state.md]
description: "batonix resume: continue a project from its checkpoint and journal after a crash, a pause or an exit."
---

# resume-after-failure

`batonix resume` picks up a project wherever it stopped: a killed process, a limit, a login,
a blocked stage, a gate left open.

## Input → Movement → Output

The project's `checkpoints.db` and `journal.json`. `resumeProject` reads where the graph
stands and chooses: start it, answer its interrupt, or continue from the last checkpoint;
the stage node then continues its agent session from the journal. The run goes on from where
it stopped, without redoing finished work.

## Why this shape

Two levels, because LangGraph checkpoints only *between* nodes and a stage runs for minutes:
the checkpoint says which node to rerun, the [journal](../objects/workspace/journal.md) says
how far the rerun node already got (session id, `headBefore`, attempts).

| What happened | `batonix resume` does |
|---|---|
| Process killed mid-stage | reruns the node; it `--resume`s the same session: "you were interrupted, finish" |
| The CLI lost the session | git reset to `headBefore`, new session, task from scratch |
| Limit or budget pause | asks whether the limit was reset early, answers `continue`; still over → pauses again |
| Login expired | answers `continue` after the human logged in |
| Blocked | answers `retry`: fresh attempts, same session, with the problems |
| `Fatal` | reruns the node after the human fixed the cause |
| Gate or discussion | shows it again; never answered automatically |
| Merge conflict | after a manual merge, reruns `merge_task`, which skips the merged branch |

## Steps

1. `resumeProject`: no checkpoint → `drive(project, { projectDir })`; an interrupt →
   `answerInterrupt`; next nodes left → `drive(project, null)`; else "already finished".
   `apps/cli/src/cli.ts:165-178`
2. `answerInterrupt`: before a `rate_limit` pause or a discussion, `askAboutLimitResets`;
   then `handleInterrupt` with `autoContinue: true`. `apps/cli/src/cli.ts:180-188`
3. The rerun node: `startOrContinueRun` reads the journal ([run-stage](run-stage.md), step 3).

## If you change this

- **Hits:** the journal and state formats (old projects must still resume);
  `apps/cli/tests/pipeline.test.ts` resume scenarios.
- **Does not hit:** gates (resume shows them, never answers them).

## Surfaces

| Surface | Role |
|---|---|
| The human | Runs `batonix resume` after fixing or waiting |

## See

- Objects: [journal](../objects/workspace/journal.md), [graph-state](../objects/graph/graph-state.md)
- Source: `apps/cli/src/cli.ts`, `packages/orchestrator/src/nodes/stage-runner.ts`
