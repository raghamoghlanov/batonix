---
type: object
cluster: kernel
universe: live
status: verified
verified: 2026-12-16 @ c31a8cf
entity: packages/core/src/progress.ts
description: What Batonix prints in the terminal while it runs.
---

# Progress output

`progress`: every line Batonix prints while a pipeline runs. Terminal output only; it changes
nothing on disk.

```
◐ architect          claude/opus
    › Reading the PRD and the UX spec to map the entities
    ▸ Read docs/01-prd.md
    ↳ Wrote the architecture: Node CLI, SQLite, 6 components.
✔ architect          claude/opus  5m00s  docs/04-architecture.md
    Σ $2.09 · 9 turns · 31.3k out · Claude 5h 57% · Claude 7d 28%
```

## Why this shape

A run takes hours, so the human must see that a quiet agent (thinking, writing a long file)
is not stuck: a live `⋯ working …` line is redrawn every second in a terminal, and printed
once per silent minute without one. Colors only when `process.stdout.isTTY`.

## Shape

- Colors and `elapsed()`. `packages/core/src/progress.ts:8-36`
- `progress`: `stageStart` (`◐`), `agentStarted` / `agentStopped` (the live line),
  `agentEvent` (`›` message, `▸` tool, `⚠` limit warning on change, `↳` final reply),
  `stageDone` (`✔`), `usage` (`Σ`), `commandStart` / `commandDone` (`⚙`), `retry` (`↻`),
  `error` (`✘`). `packages/core/src/progress.ts:38-106`

## Connected to

- **owns:** nothing
- **owned-by:** `@batonix/core`
- **joins:** [agent-adapter](../agents/agent-adapter.md) (`AgentEvent` drives `agentEvent`),
  [usage-ledger](../workspace/usage-ledger.md) (the `Σ` line via `usage-report.ts`)
- **looks-like-but-is-not:** `batonix logs`, which replays the raw run logs.

## If you change this

- **Hits:** `packages/core/tests/progress.test.ts`; every caller (stage runner, task nodes, CLI commands).
- **Does not hit:** state, journal, ledger, logs.

## Surfaces

| Surface | Role |
|---|---|
| Stage runner, task nodes, CLI commands | Print through it |
| The human | Reads |

## See

- Source: `packages/core/src/progress.ts`
