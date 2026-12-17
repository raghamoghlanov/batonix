# effects: what a change hits

A catalog: find the change you are about to make, open the cards it names, and follow each
card's **If you change this** for the first-order effects. This index holds no waterfalls of
its own; if it and a card disagree, fix the card, then this row.

Card paths are relative to `docs/map/`. `pnpm docs:check` fails on a card citation that a code
change moved or deleted: that names the card to fix, too.

## Graph and stages

| You are changing | Open |
|---|---|
| A graph node, an edge, or how the next node is picked | [graph](../objects/graph/graph.md), [graph-state](../objects/graph/graph-state.md), [run](../processes/run.md) |
| A role, or adding a stage | [role](../objects/roles/role.md), [graph](../objects/graph/graph.md), [pipeline-settings](../objects/roles/pipeline-settings.md), [product-docs](../objects/artifacts/product-docs.md); the steps: [add-a-stage](../../guides/add-a-stage.md) |
| A gate, the idea discussion, or a pause | [human-interrupts](../processes/human-interrupts.md), [graph-state](../objects/graph/graph-state.md), [pipeline-settings](../objects/roles/pipeline-settings.md) |
| A state field | [graph-state](../objects/graph/graph-state.md), [resume-after-failure](../processes/resume-after-failure.md), [cli-commands](../processes/cli-commands.md) (`status`) |
| How a stage starts, retries, pauses or finishes | [run-stage](../processes/run-stage.md), [errors](../objects/kernel/errors.md), [journal](../objects/workspace/journal.md), [resume-after-failure](../processes/resume-after-failure.md) |
| The prompt an agent gets | [prompt-layers](../objects/roles/prompt-layers.md), [run-stage](../processes/run-stage.md) |
| The journal format or how resume works | [journal](../objects/workspace/journal.md), [resume-after-failure](../processes/resume-after-failure.md), [run-stage](../processes/run-stage.md) |
| An error kind | [errors](../objects/kernel/errors.md), [run-stage](../processes/run-stage.md), [agent-adapter](../objects/agents/agent-adapter.md) |

## Documents and the task loop

| You are changing | Open |
|---|---|
| A template or how a document is checked | [product-docs](../objects/artifacts/product-docs.md), [role](../objects/roles/role.md) |
| The task file format or how the next task is picked | [task-file](../objects/artifacts/task-file.md), [task-loop](../processes/task-loop.md) |
| QA, Developer or Reviewer behavior | [task-loop](../processes/task-loop.md), [product-commands](../objects/workspace/product-commands.md), [review-report](../objects/artifacts/review-report.md) |
| Worktrees, branches or the merge | [task-worktree](../objects/workspace/task-worktree.md), [task-loop](../processes/task-loop.md) |
| `batonix.yaml` or how product commands run | [product-commands](../objects/workspace/product-commands.md), [child-env](../objects/agents/child-env.md) |

## Agents

| You are changing | Open |
|---|---|
| The `AgentAdapter` interface, or adding a provider | [agent-adapter](../objects/agents/agent-adapter.md), [launch-agent](../processes/launch-agent.md), [child-env](../objects/agents/child-env.md); rules: [agents-and-providers](../../rules/agents-and-providers.md) |
| Claude Code's command line or stream parsing | [claude-adapter](../objects/agents/claude-adapter.md), [launch-agent](../processes/launch-agent.md) |
| agy's command line, permissions or quota | [antigravity-adapter](../objects/agents/antigravity-adapter.md), [launch-agent](../processes/launch-agent.md) |
| What a child process inherits | [child-env](../objects/agents/child-env.md) |

## Settings, usage and the CLI

| You are changing | Open |
|---|---|
| A setting in `pipelines/default.yaml` | [pipeline-settings](../objects/roles/pipeline-settings.md), [user-config](../objects/roles/user-config.md), and the card of the code that reads it |
| `batonix configure` or the user's file | [user-config](../objects/roles/user-config.md), [cli-commands](../processes/cli-commands.md) |
| Usage, the budget, or a limit window name | [usage-ledger](../objects/workspace/usage-ledger.md), [budget-and-usage](../processes/budget-and-usage.md), [claude-adapter](../objects/agents/claude-adapter.md), [antigravity-adapter](../objects/agents/antigravity-adapter.md) |
| A CLI command | [cli-commands](../processes/cli-commands.md), [run](../processes/run.md), [human-interrupts](../processes/human-interrupts.md) |
| The product repo layout or a file in `.batonix/` | [product-repo](../objects/workspace/product-repo.md), [cli-commands](../processes/cli-commands.md) (`remove`, `status`) |
| What is printed while a run goes | [progress-output](../objects/kernel/progress-output.md) |

## The repo itself

| You are changing | Open |
|---|---|
| A package, its `exports` or dependencies, a Turborepo task, the build | [build-and-release](../processes/build-and-release.md); rules: [monorepo](../../rules/monorepo.md) |
| A file in a package's `src/` (add, rename, remove) | The card whose `entity:` or citations name it (`grep -rl <path> docs/map`); a new file with no card goes on the card of the code that uses it |
| A package (add, rename, remove) | `AGENTS.md` (Where code lives), [build-and-release](../processes/build-and-release.md); rules: [monorepo](../../rules/monorepo.md) |

## Pointing in from outside

Nothing outside this repo reads its paths (owner, 2026-12-16), except two absolute GitHub
links in `README.md`, which npm publishes with every release: to `AGENTS.md` and to
`docs/ARCHITECTURE.md`. Keep both paths.
