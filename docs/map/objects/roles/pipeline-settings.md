---
type: object
cluster: roles
universe: live
status: verified
verified: 2026-12-16 @ c31a8cf
entity: packages/core/src/config.ts
description: "pipelines/default.yaml with the user's file laid over it: workspace, limits, gates, agents, budget."
---

# Pipeline settings

`PipelineConfig`: the settings a run uses. Product word "pipeline"; it parametrizes the
stages but never sets their order (that is the [graph](../graph/graph.md)).

## Why this shape

One place says which agent runs each role. An agent is one value, `"<provider>/<model>"`,
so a pipeline can never change the provider and inherit the model from somewhere else. The
schema is strict: an old key (`model:`, `five_hour`) is an error, not a silently ignored
value. A test, fake or smoke run points `$BATONIX_PIPELINE` at a whole file, which replaces
both the default and the user's file, so a developer's own settings never leak into a test.

## Shape

- Sources: `$BATONIX_PIPELINE` alone, else `packages/assets/pipelines/default.yaml` with the
  [user config](user-config.md) laid over it; cached until `resetPipelineConfigCache()`.
  `packages/core/src/config.ts:98-131`
- Schema: `workspace`, `defaults` (agent, effort, `max_attempts`, `timeout_minutes`,
  `transient_retries`, `review_rounds`, `command_timeout_minutes`, `max_tasks`), `roles.<id>`
  (agent, effort, limits), `gates`, `brief`, `budget` (window → share 0..1).
  `packages/core/src/config.ts:41-75`
- `roleAgent`, `roleEffort`: a role takes `defaults.effort` only while it keeps the default
  agent. `packages/core/src/config.ts:163-178`
- `gateEnabled(gate)`, `workspaceDir()`. `packages/core/src/config.ts:180-187`
- Bundled files: `packages/assets/pipelines/default.yaml`, `packages/assets/pipelines/smoke.yaml`.

## Connected to

- **owns:** `AgentRef`, `RoleOverride`
- **owned-by:** `@batonix/core`
- **joins:** [role](role.md) (agent and limits), [user-config](user-config.md) (overlay),
  [agent-adapter](../agents/agent-adapter.md) (`PROVIDER_IDS`)
- **looks-like-but-is-not:** the [graph](../graph/graph.md): stage order is not a setting.

## If you change this

- **Hits:** a new setting needs the zod schema, a commented line in `default.yaml`, its reader
  (`nodes/`, `budget.ts`, `project.ts`), maybe `batonix configure`, and
  `apps/cli/tests/pipelines.test.ts`, which parses the bundled pipelines; a renamed key
  breaks every user's `~/.batonix/config.yaml` unless the old name gets an error message.
- **Does not hit:** role files (they never name an agent); the graph.

## Surfaces

| Surface | Role |
|---|---|
| `nodes/*`, `roles/*`, `budget.ts` | Read |
| `packages/workspace/src/project.ts` | Reads `workspace` |
| `batonix configure`, `batonix doctor` | Read, and write through [user-config](user-config.md) |

## See

- Source: `packages/core/src/config.ts`, `packages/assets/pipelines/default.yaml`
