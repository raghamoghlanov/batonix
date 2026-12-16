---
type: object
cluster: kernel
universe: live
status: verified
verified: 2026-12-16 @ c31a8cf
entity: packages/core/src/errors.ts
description: The error classes (RateLimit, Transient, Fatal …) and how each is handled.
---

# Errors

`BatonixError` and its `kind`: the closed set of failures the orchestrator reacts to.

## Why this shape

Every adapter maps its CLI's own failures onto these kinds, so the stage runner treats every
provider the same way. The kind decides the reaction, not the message: a limit pauses, a
crash retries, a broken setup stops.

## Shape

- `ErrorKind`: `RateLimit`, `Transient`, `AuthExpired`, `QualityFail`, `Exhausted`, `Fatal`.
  `packages/core/src/errors.ts:12-18`
- `BatonixError`: `kind`, `message`, `resetsAt` (unix seconds), `hint`, `code` (e.g.
  `session_not_found`, `credits`); `toInfo()` for the journal. `packages/core/src/errors.ts:31-60`
- `formatResetTime()`: `HH:MM`, with the date when the reset is more than a day away.
  `packages/core/src/errors.ts:62`
- Reactions, in `reactToError`: `Fatal` → throw (the graph stops; fix and `batonix resume`);
  `RateLimit` → pause until the reset (credits: pause with a hint, no reset time);
  `AuthExpired` → pause with the adapter's login hint; `session_not_found` → git reset to
  `headBefore` and a new session; other `Transient` → retry after 5 / 20 / 60 s until
  `transient_retries`, then pause as blocked. `packages/orchestrator/src/nodes/stage-runner.ts:303-316`
- `QualityFail` and `Exhausted` are **leftover**: declared, never thrown. Failed validation
  is handled in the stage loop; used-up attempts become a `blocked` pause.

## Connected to

- **owns:** `BatonixErrorInfo`
- **owned-by:** `@batonix/core`
- **joins:** [agent-adapter](../agents/agent-adapter.md) (`classifyCliFailure` makes them),
  [journal](../workspace/journal.md) (`lastError`), [graph-state](../graph/graph-state.md)
  (`PauseInfo.kind`)
- **looks-like-but-is-not:** `PauseInfo.kind` (`rate_limit`, `auth`, `blocked`): what the human
  is asked, not what went wrong.

## If you change this

- **Hits:** a new kind needs a branch in `reactToError` and a mapping in each adapter's
  failure patterns; `apps/cli/src/runner.ts` and `apps/cli/src/cli.ts`, which print `Fatal`
  errors; journals on disk store `lastError`.
- **Does not hit:** the graph topology; the gate and discussion nodes.

## Surfaces

| Surface | Role |
|---|---|
| Adapters | Throw / emit |
| Stage runner | Reacts |
| CLI | Prints message and hint |

## See

- Source: `packages/core/src/errors.ts`
