---
type: process
universe: live
status: verified
verified: 2026-12-16 @ c31a8cf
consumes: [../objects/agents/agent-adapter.md, ../objects/agents/child-env.md, ../objects/roles/role.md]
produces: [../objects/workspace/usage-ledger.md, ../objects/workspace/journal.md]
description: "One agent run: the CLI started headless, its stream-json read into normalized events, one final event."
---

# launch-agent

How one agent run happens: an `AgentTask` becomes a CLI process, its output becomes
normalized events, and its end becomes exactly one `done` or `error`.

## Input → Movement → Output

An `AgentTask` (folder, prompt, role instructions, model, effort, tools, timeout, session
id, `resume`, readable folders). `CliAdapter.run()` spawns the provider's CLI without API
keys, appends every stdout line to the stage log, and yields events as they come. A final
`done` with the reply, or an `error` carrying a [BatonixError](../objects/kernel/errors.md);
both with the run's usage.

## Why this shape

The run is the same for every CLI; an adapter gives only its command line, a stream parser
and its failure patterns. The raw log is kept, so `batonix logs` can replay any run through the
adapter that wrote it. The session id goes into the journal on the first `session` event, so a
crash after that point can `--resume` it.

## Steps

1. `buildAgentTask`: role, prompt for the run mode, `resume` when the session was confirmed
   and the adapter can resume. `packages/orchestrator/src/nodes/stage-runner.ts:249-271`
2. `CliAdapter.run`: `spawnAgent` with `childEnv()`, timeout, stderr;
   `readJsonLines` appends to `.batonix/runs/<key>.jsonl`; the stream turns lines into events.
   `packages/adapters/src/cli-adapter.ts:122-146`
3. After exit: limit windows from `limitsAfterRun()` (agy) or the last rate-limit event
   (Claude); `finalEvent` → `done`, or `classifyCliFailure` → `RateLimit`, `AuthExpired`,
   `Transient`, `Fatal`. `packages/adapters/src/cli-adapter.ts:160-316`
4. In the stage: `markSessionStarted` on the first `session` event; `recordUsage` appends to
   the ledger. `packages/orchestrator/src/nodes/stage-runner.ts:208-247`

## If you change this

- **Hits:** both adapters and their tests; the fake agent, which imitates Claude's stream;
  `batonix logs`.
- **Does not hit:** what the stage does with the result (validation, pauses).

## Surfaces

| Surface | Role |
|---|---|
| Stage runner | Starts runs, reads events |
| `batonix logs` | Replays the raw log |

## See

- Objects: [agent-adapter](../objects/agents/agent-adapter.md), [claude-adapter](../objects/agents/claude-adapter.md), [antigravity-adapter](../objects/agents/antigravity-adapter.md)
- Source: `packages/adapters/src/cli-adapter.ts`
