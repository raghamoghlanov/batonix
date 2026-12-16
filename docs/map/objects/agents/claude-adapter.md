---
type: object
cluster: agents
universe: live
status: verified
verified: 2026-12-16 @ c31a8cf
entity: packages/adapters/src/claude/claude.ts
description: How Claude Code is launched headless, its model aliases and error patterns.
---

# Claude adapter

`ClaudeAdapter`: runs `claude -p` with stream-json output. `BATONIX_CLAUDE_BIN` replaces the
binary (the end-to-end tests point it at the fake agent).

## Why this shape

`--session-id` lets Batonix choose the session id up front, so resuming never depends on
parsing the output: the id is already in the journal. Usage comes from the result's per-run
`model_usage_since_last_result`, because `total_cost_usd` and `modelUsage` are session totals
that grow with every `--resume`. The rate-limit pattern has no bare 429: Claude retries short
429s itself, so only a live rejection or a "hit your limit" message pauses the run.

## Shape

- Command line: `-p`, `--output-format stream-json --verbose`, `--append-system-prompt`,
  `--permission-mode dontAsk`, `--model`, `--effort`, `--tools`, `--allowedTools`,
  `--add-dir` per readable folder, `--session-id` or `--resume`.
  `packages/adapters/src/claude/claude.ts:69-90`
- No model listing (`listModels()` is `undefined`); `modelOptions` offers the aliases
  `fable`, `opus`, `sonnet`, `haiku` with every effort. `packages/adapters/src/claude/claude.ts:25`
- `parseClaudeEvent`: `system/init` → `session`, `tool_use` → `tool`, `text` → `text`,
  `rate_limit_event` → `rate_limit` with windows renamed `claude_five_hour`,
  `claude_seven_day`. `packages/adapters/src/claude/claude.ts:236`
- `CLAUDE_FAILURE_PATTERNS`: credits, used-up windows, login, unknown session, bad options.
  `packages/adapters/src/claude/claude.ts:331-339`

## Connected to

- **owns:** `ClaudeStream`
- **owned-by:** the registry ([agent-adapter](agent-adapter.md))
- **joins:** [child-env](child-env.md), [usage-ledger](../workspace/usage-ledger.md) (window names)
- **looks-like-but-is-not:** Claude models run inside agy, which belong to the
  [Antigravity adapter](antigravity-adapter.md) and its `antigravity_other_*` windows.

## If you change this

- **Hits:** `packages/adapters/tests/claude-adapter.test.ts`; the fake agent
  (`packages/fake-agent/src/fake-claude.ts`), which parses the same flags and writes the same
  stream-json; budget window names in `default.yaml` if a window is renamed.
- **Does not hit:** the Antigravity adapter; the stage runner, as long as events stay
  normalized.

## Surfaces

| Surface | Role |
|---|---|
| Stage runner | Runs it |
| `batonix doctor` | `claude --version` |
| End-to-end tests | Run it against the fake agent |

## See

- Source: `packages/adapters/src/claude/claude.ts`
