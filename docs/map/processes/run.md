---
type: process
universe: live
status: verified
verified: 2026-12-16 @ c31a8cf
consumes: [../objects/workspace/product-repo.md, ../objects/roles/pipeline-settings.md, ../objects/graph/graph.md]
produces: [../objects/graph/graph-state.md, ../objects/artifacts/product-docs.md]
description: "batonix run: from an idea to a product repo, driving the graph until it ends or stops for a human."
---

# run

`batonix run <idea>` creates a product repo and drives the graph through it, answering each
stop in the terminal or exiting with the next command to type.

## Input → Movement → Output

An idea file (or, with `--discuss`, the idea text) and the settings. The CLI creates the
product repo and hands `{ projectDir }` to `drive`, which invokes the graph until it ends or
stops at an `interrupt()`, answers the stop, and invokes again. A product repo with documents,
merged task branches and a finished graph; or a graph waiting in SQLite for `batonix resume`.

## Why this shape

The graph never talks to the human: it stops at `interrupt()` and the runner, which owns the
terminal, decides how to answer. So the same graph runs interactively, from a script (it
prints `batonix approve` / `reject` and exits), and in the tests.

## Steps

1. `runIdea`: `assertRoleAgents` (before the repo exists, so a wrong pipeline leaves
   nothing behind) → `readIdea` → `initProject` →
   `drive(project, { projectDir })`. `apps/cli/src/cli.ts:152-163`
2. `drive`: `assertRoleAgents()` again, then loop `runGraph` → `inputAfterStop` until there
   is nothing to answer. `apps/cli/src/runner.ts:52-64`
3. `runGraph`: `openGraph`, `graph.invoke(input, config)`, `close()` in `finally`; an
   exception is printed with "State saved. After fixing: batonix resume", exit code 1.
   `apps/cli/src/runner.ts:67-82`
4. `inputAfterStop`: `inspect()`; no interrupt and no next node → "Pipeline finished" and
   the project's `Σ`; an interrupt → [human-interrupts](human-interrupts.md); an answer becomes
   `new Command({ resume: answer })`. `apps/cli/src/runner.ts:85-102`
5. The first node is `product-strategist` with `--discuss`, else `business-analyst`; each
   role node runs [run-stage](run-stage.md); after the Tech Lead the [task-loop](task-loop.md).

## If you change this

- **Hits:** `apps/cli/tests/pipeline.test.ts` (runs this path with the fake agent);
  `batonix resume`, `approve`, `reject`, `reply`, which also call `drive`
  ([cli-commands](cli-commands.md)).
- **Does not hit:** what a stage does inside (that is [run-stage](run-stage.md)).

## Surfaces

| Surface | Role |
|---|---|
| The human | Starts it, answers stops |
| `apps/cli/tests/pipeline.test.ts` | Runs it end to end |

## See

- Objects: [graph](../objects/graph/graph.md), [product-repo](../objects/workspace/product-repo.md)
- Source: `apps/cli/src/runner.ts`, `apps/cli/src/cli.ts`
