---
type: object
cluster: agents
universe: live
status: verified
verified: 2026-12-16 @ c31a8cf
entity: packages/adapters/src/antigravity/antigravity.ts
description: How the Antigravity CLI (agy) is launched, its models, quota and error patterns.
---

# Antigravity adapter

`AntigravityAdapter`: runs the Antigravity CLI (`agy`, formerly the Gemini CLI) on the Google
account login. `BATONIX_ANTIGRAVITY_BIN` replaces the binary. The default pipeline runs the
Reviewer on it, so code written by a Claude model is reviewed by another vendor's model.

## Why this shape

`agy` has no system-prompt flag, so the role instructions open the first prompt of a new
conversation. Its permissions take another syntax than Claude's, so `permissionRules`
translates the role's Claude-style `allowed_tools` into a `--settings` JSON passed for this run
only. The quota is read after the run with `agy usage --json`, which costs no agent turn. A
signed-out `agy models` may still answer, so sign-in is checked first through the quota.

## Shape

- Command line: `--print`, `--output-format stream-json`, `--mode accept-edits`,
  `--disable-slash-commands`, `--settings` (allow and deny rules), `--model`, `--effort`,
  `--conversation <id>` only when resuming (agy picks the id; its `session` event reports it).
  `packages/adapters/src/antigravity/antigravity.ts:67-86`
- `listModels()`: `signInProblem()` first, then `agy models`, once per process;
  `groupModelsByEffort` makes one option per model. `packages/adapters/src/antigravity/antigravity.ts:115-158`
- `permissionRules(task)`: no `Write`/`Edit` → deny `write_file(*)`; no `Bash` → deny
  `command(*)`; `Bash(git diff:*)` → `command(git diff)`; each readable folder →
  `read_file(<dir>)`. `packages/adapters/src/antigravity/antigravity.ts:213`
- Quota windows: `antigravity_gemini_five_hour`, `antigravity_gemini_seven_day`,
  `antigravity_other_five_hour`, `antigravity_other_seven_day`, utilization
  `1 − remaining_fraction`. `packages/adapters/src/antigravity/antigravity-account.ts:94`
- `AGY_FAILURE_PATTERNS`. `packages/adapters/src/antigravity/antigravity.ts:403-411`
- agy reports no price, so `costUsd` is 0.

## Connected to

- **owns:** `AntigravityStream`, `PermissionRules`
- **owned-by:** the registry ([agent-adapter](agent-adapter.md))
- **joins:** [child-env](child-env.md), [pipeline-settings](../roles/pipeline-settings.md)
  (`budget.antigravity_*`), [usage-ledger](../workspace/usage-ledger.md)
- **looks-like-but-is-not:** the [Claude adapter](claude-adapter.md): Claude models inside agy
  are counted in agy's `antigravity_other_*` windows, not Claude's.

## If you change this

- **Hits:** `packages/adapters/tests/antigravity-adapter.test.ts`; `batonix doctor` and
  `batonix run`, which call `listModels()` when any role uses agy; budget window names in
  `default.yaml` and `packages/core/src/config.ts` if a window is renamed.
- **Does not hit:** pipelines that give no role to `antigravity` (they never call `agy`);
  the end-to-end tests, which fake only `claude`.

## Surfaces

| Surface | Role |
|---|---|
| Stage runner | Runs it |
| `roles/agent-check.ts`, `batonix doctor` | Check sign-in and models |

## See

- Source: `packages/adapters/src/antigravity/antigravity.ts`, `packages/adapters/src/antigravity/antigravity-account.ts`
