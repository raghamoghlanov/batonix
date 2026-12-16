---
type: object
cluster: agents
universe: live
status: verified
verified: 2026-12-16 @ c31a8cf
entity: packages/core/src/child-env.ts
description: "The environment every child process gets: no API keys."
---

# Child environment

`childEnv()`: the environment of every process Batonix starts, with the API keys removed.

## Why this shape

If an API key were in the environment, an agent CLI would silently switch from the
subscription login to pay-per-use API billing. Batonix runs on subscriptions only, so the
keys are stripped in one place that every spawn goes through.

## Shape

- `API_KEY_VARS`: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `CODEX_API_KEY`, `GEMINI_API_KEY`,
  `GOOGLE_API_KEY`. `packages/core/src/child-env.ts:7-13`
- `childEnv()`: a copy of `process.env` without them. `packages/core/src/child-env.ts:15-21`
- `runCommand(bin, args)`: a short command (`--version`, `--help`) in that environment.
  `packages/core/src/child-env.ts:23-43`

## Connected to

- **owns:** nothing
- **owned-by:** `@batonix/core`
- **joins:** [agent-adapter](agent-adapter.md) (`spawnAgent`), [product-commands](../workspace/product-commands.md)
- **looks-like-but-is-not:** a sandbox: it removes keys, nothing else.

## If you change this

- **Hits:** every agent run and every product command; a new provider whose CLI reads
  another key needs it added here.
- **Does not hit:** git commands (`packages/workspace/src/git.ts` runs git without it).

## Surfaces

| Surface | Role |
|---|---|
| `packages/adapters/src/process.ts`, `antigravity-account.ts` | Spawn with it |
| `packages/workspace/src/product-commands.ts` | Runs install / check / test with it |

## See

- Source: `packages/core/src/child-env.ts`
