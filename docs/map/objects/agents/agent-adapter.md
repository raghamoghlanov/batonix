---
type: object
cluster: agents
universe: live
status: verified
verified: 2026-12-16 @ c31a8cf
entity: packages/core/src/agent.ts
description: The AgentAdapter interface every provider implements, its events and usage types, and the registry.
---

# Agent adapter

`AgentAdapter`: the only way the orchestrator talks to an agent CLI. One implementation per
provider, looked up by id in the registry; the shared machinery for CLIs run headless is the
base class `CliAdapter`.

## Why this shape

The contract lives in `@batonix/core`, not next to the adapters, so `workspace` and
`orchestrator` use its types without depending on any adapter. A stage knows only the
normalized events (`session`, `tool`, `text`, `rate_limit`, `done`, `error`), never which CLI
is underneath. Adapters run each CLI's own headless mode rather than ACP, because ACP does not
carry per-run tokens, limit windows or a session id chosen up front.

## Shape

- `PROVIDER_IDS = ["claude", "antigravity", "codex"]`. `packages/core/src/agent.ts:9`
- `AgentTask`: folder, task, role instructions, model, effort, tools, timeout, session id,
  `resume`, `readableDirs`. `packages/core/src/agent.ts:13-35`
- `AgentEvent`, and `AgentUsage` on `done` / `error`: tokens and `$` per model, turns, time,
  last limit windows, **for this run only**. `packages/core/src/agent.ts:37-80`
- `AgentAdapter`: `id`, `capabilities.resume`, `loginHint`, `doctor()`, `listModels()`
  (`undefined` when the CLI cannot list), `modelOptions()`, `run(task)`, `readLog(lines)`.
  `packages/core/src/agent.ts:100-124`
- `CliAdapter.run()`: spawn with the [child environment](child-env.md), append every stdout
  line to `.batonix/runs/<role>.jsonl`, yield the stream's events, then exactly one final
  event from `classifyCliFailure` (credits, rate limit, login, unknown session, bad options,
  transient). `packages/adapters/src/cli-adapter.ts:93-165`
- Process plumbing (spawn, timeout, JSON lines): `packages/adapters/src/process.ts`
- Registry: `claude` and `antigravity`; `getAdapter("codex")` throws `Fatal` "not connected
  yet". `packages/adapters/src/registry.ts:10-30`

## Connected to

- **owns:** `AgentTask`, `AgentEvent`, `AgentUsage`, `ModelOption`, `DoctorCheck`
- **owned-by:** `@batonix/core` (contract), `@batonix/adapters` (base class, registry)
- **joins:** [claude-adapter](claude-adapter.md), [antigravity-adapter](antigravity-adapter.md),
  [errors](../kernel/errors.md) (the final event's error kind),
  [usage-ledger](../workspace/usage-ledger.md) (`AgentUsage`), [journal](../workspace/journal.md)
  (session id)
- **looks-like-but-is-not:** `codex` in `PROVIDER_IDS`: a **ghost**, named but with no
  adapter.

## If you change this

- **Hits:** both adapters and their tests; `nodes/stage-runner.ts` (consumes the events);
  `roles/agent-check.ts` (`listModels`, `modelOptions`); `batonix configure`, `doctor` and
  `logs` (`apps/cli/src/configure.ts`, `apps/cli/src/cli.ts`); the fake agent if the event stream
  changes.
- **Does not hit:** the graph, role files, product commands.

## Surfaces

| Surface | Role |
|---|---|
| `nodes/stage-runner.ts` | Runs `run()`, reacts to events |
| `roles/agent-check.ts` | Checks models and efforts before a run |
| `batonix configure`, `doctor`, `logs` | `modelOptions`, `doctor`, `readLog` |

## See

- Source: `packages/core/src/agent.ts`, `packages/adapters/src/cli-adapter.ts`
