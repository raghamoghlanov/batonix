---
type: process
universe: live
status: verified
verified: 2026-12-17 @ bc7119f
consumes: [../objects/workspace/product-repo.md, ../objects/graph/graph-state.md, ../objects/workspace/journal.md, ../objects/workspace/usage-ledger.md]
produces: [../objects/roles/user-config.md]
description: "The batonix commands: what each one reads, and which call it hands the work to."
---

# cli-commands

How a typed `batonix <command>` reaches the code: `cli.ts` is a table of commands
(commander), each pointing to a named handler further down the file.

## Input → Movement → Output

The command line. `cli.ts` resolves the project (`[project]` is a path, a name in the
workspace, the current folder, or the only project) and calls the handler, which drives the
graph, reads its state, or manages settings and projects. Terminal output and an exit code:
1 for a `BatonixError`, 130 for a cancelled prompt.

## Why this shape

The graph commands share one path: they build a graph input (`{ projectDir }`, `null`, or
`Command({ resume })`) and call `drive` ([run](run.md)), so a script can do everything the
interactive terminal does. Read-only commands (`status`, `list`, `cost`, `logs`) only read the
checkpoint, journal, ledger and logs, never the agents.

## Steps

| Command | Handler | Hands to |
|---|---|---|
| `run <idea> [-n] [-w] [--discuss]` | `runIdea` `apps/cli/src/cli.ts:152` | `initProject` → `drive` |
| `resume` | `resumeProject` `apps/cli/src/cli.ts:165` | [resume-after-failure](resume-after-failure.md) |
| `approve`, `reject -m`, `reply -m` | `approve`, `decideGate`, `answerDiscussion` `apps/cli/src/cli.ts:191-224` | `drive(Command({ resume }))` |
| `abort` | `abortPipeline` `apps/cli/src/cli.ts:226` | only for a pause or block |
| `status` | `showStatus` `apps/cli/src/cli.ts:249` | `inspect()`, journal, ledger |
| `logs <stage>` | `showLogs` `apps/cli/src/cli.ts:364` | each adapter's `readLog` until one recognizes the lines |
| `cost` | `showCost` `apps/cli/src/cli.ts:331` | `costReport` |
| `list` | `listAllProjects` `apps/cli/src/cli.ts:343` | `listProjects`, `inspect()` |
| `remove <project> [-y]` | `removeProjectFolders` `apps/cli/src/cli.ts:428` | `apps/cli/src/remove.ts`: name typed back, then `removeProject` |
| `configure` | `configureSettings` `apps/cli/src/cli.ts:445` | `apps/cli/src/configure.ts` → `saveUserConfig` |
| `doctor` | `checkSetup` `apps/cli/src/cli.ts:463` | every adapter's `doctor()`, `checkRoleAgents`, `settingsFiles` |

The command table: `apps/cli/src/cli.ts:47-138`.

`configure` and `remove` ask through a `Prompter` (`apps/cli/src/prompts.ts:15`):
`inquirerPrompter` in the terminal, a script in tests. Ctrl+C, Ctrl+D or Esc at any question
becomes `PromptCancelled` (`apps/cli/src/prompts.ts:23`), which `cli.ts` turns into exit 130.

## If you change this

- **Hits:** `README.md` (the user-facing command list); `apps/cli/tests/` for `configure`
  and `remove`; the table above.
- **Does not hit:** the graph, unless the command answers a new kind of interrupt.

## Surfaces

| Surface | Role |
|---|---|
| The human, scripts | Type commands |
| `apps/cli/scripts/fake.sh`, `smoke.sh` | Pass arguments through to `batonix` |

## See

- Objects: [product-repo](../objects/workspace/product-repo.md), [user-config](../objects/roles/user-config.md)
- Source: `apps/cli/src/cli.ts`
