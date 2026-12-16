# How Batonix works (state: step 3.5)

This document describes how the code works **today**:

```
idea → [with --discuss: Product Strategist ⇄ you, turn by turn, until you accept docs/00-idea.md]
     → Business Analyst (PRD) → GATE prd
     → Designer (UX spec) → Data Analyst (data model) → Architect (architecture) → GATE arch
     → Tech Lead (task files with dependencies) → GATE tasks (off by default)
     → task loop, one task at a time, each on its own branch in its own git worktree:
         QA writes failing tests (features only) → Developer makes them pass
         → Reviewer approves or sends it back → merge into the base branch
     → end
```

At each gate a human approves the result or sends it back for rework. With
`batonix run --discuss` the run starts with a conversation instead: the Product Strategist
keeps a draft of the idea and asks questions until the human accepts it. A Security stage
and a final merge gate are planned, not built ([ghosts](CONTEXT.md#universes)).

Contents:

1. [The big picture](#1-the-big-picture)
2. [File map](#2-file-map)
3. [The graph at a glance](#3-the-graph-at-a-glance)
4. [A run end to end](#4-a-run-end-to-end)
5. [Where the detail lives](#5-where-the-detail-lives)

---

## 1. The big picture

There are **two repositories**:

- **The Batonix repo** (this one), a pnpm + Turborepo monorepo. The orchestrator code lives
  in `packages/`, the `batonix` command in `apps/cli/`. `packages/assets/` holds the role
  descriptions (`roles/`), the document templates (`templates/`) and the settings
  (`pipelines/default.yaml`, with the user's `~/.batonix/config.yaml` from
  `batonix configure` laid over it; `BATONIX_PIPELINE` points at another whole file, such
  as `pipelines/smoke.yaml`).
- **A product repo**. Created by `batonix run` in `~/batonix-workspace/<name>`, one per idea.
  Agents write documents and code there, and Batonix keeps its own state in the
  `.batonix/` folder.

Layers, top to bottom:

```
 You in a terminal
      │  batonix run / approve / reject / resume / status …
      ▼
 apps/cli/src/cli.ts ──────────────── parses the command, finds the project
      │
      ▼
 apps/cli/src/runner.ts ───────────── runs the graph, answers stops (gate / pause)
      │
      ▼
 packages/orchestrator/src/graph/ ─── the LangGraph graph: which nodes, where to go next
      │
      ▼
 packages/orchestrator/src/nodes/ ─── what each node does (stage runner, role and task stages, gates, pause)
      │
      ▼
 packages/adapters/src/<id>/<id>.ts ───── starts `claude -p …` or `agy --print …` as a child process
      │
      ▼
 Claude Code or the Antigravity CLI (on a subscription) writes files in the product repo
```

The main idea: **the graph sets the order of work**, **what an agent does** is described in
`packages/assets/roles/<id>.md`, and **how to launch a particular CLI** is known only to
its adapter. These
three things do not mix.

---

## 2. File map

### Packages

| Package | Folder | Responsible for | Uses |
|---|---|---|---|
| `batonix` | `apps/cli` | The published npm package: the `batonix` command, the graph driver, the examples, the fake and smoke scripts. | every package below |
| `@batonix/orchestrator` | `packages/orchestrator` | The LangGraph graph, its nodes, roles and prompts, artifact checks, the budget, the usage report. | core, assets, adapters, workspace |
| `@batonix/adapters` | `packages/adapters` | One `AgentAdapter` implementation per agent CLI, and the registry. | core |
| `@batonix/workspace` | `packages/workspace` | Product repos, git, task worktrees, product commands, the journal, the usage ledger. | core, assets |
| `@batonix/core` | `packages/core` | The shared kernel every layer uses: errors, role ids, the agent contract, settings, the child environment, terminal output. | assets |
| `@batonix/assets` | `packages/assets` | `roles/`, `templates/`, `pipelines/` and the paths to them. | — |
| `@batonix/fake-agent` | `packages/fake-agent` | A stand-in for the `claude` CLI, for the end-to-end tests and `pnpm fake`. | — (only `batonix` may use it) |
| `@batonix/typescript-config` | `packages/typescript-config` | The shared `base.json` every `tsconfig.json` extends. | — |

```mermaid
graph TD
  cli[batonix: apps/cli] --> orchestrator
  cli --> workspace
  cli --> adapters
  cli --> core
  cli -. tests .-> fake[fake-agent]
  orchestrator --> adapters
  orchestrator --> workspace
  orchestrator --> core
  orchestrator --> assets
  adapters --> core
  workspace --> core
  workspace --> assets
  core --> assets
```

A package imports another by name and subpath: `@batonix/core/errors`,
`@batonix/workspace/project`. What a package lets others import is listed in its
`package.json` → `exports` (one entry per module, no barrel files); everything else is
private to it. Inside a package imports stay relative, with the `.ts` extension.
`turbo boundaries` checks that no package uses one it should not ([build-and-release](map/processes/build-and-release.md)).

### Files

| File | Responsible for |
|---|---|
| `apps/cli/src/cli.ts` | Entry point of the `batonix` command. Defines the commands (commander) and calls `runner.ts`. |
| `apps/cli/src/configure.ts` | `batonix configure`: asks for the workspace, the agent (provider, model, effort) of the default and of each role, and the gates, then saves them with `saveUserConfig`. |
| `apps/cli/src/prompts.ts` | The `Prompter` the interactive commands ask through (`@inquirer/prompts` in the terminal, a script in tests); Ctrl+C, Ctrl+D or Esc at any question becomes `PromptCancelled`. |
| `apps/cli/src/remove.ts` | `batonix remove <project>`: shows the folders that go, asks for the project's name typed back (or `--yes`), then `removeProject`. |
| `apps/cli/src/runner.ts` | Runs the graph (`drive`), reads its state (`inspect`), asks the human at a gate, in the idea discussion or at a pause. |
| `apps/cli/src/version.ts` | `BATONIX_VERSION`, imported from `package.json` (inlined into the bundle at build time). |
| `packages/core/src/config.ts` | Reads `pipelines/default.yaml` from `@batonix/assets` with the user's file laid over it (or `$BATONIX_PIPELINE` alone): workspace folder, limits (incl. `max_tasks`), gates, the agent and effort of every role (`defaults.agent` / `defaults.effort`, `roles.<id>.agent` / `.effort`) and its limits, the `brief` for every prompt. `parsePipelineConfig` validates a pipeline yaml (`Fatal` with every problem); `parseAgentRef` reads `"<provider>/<model>"`; `roleAgent` and `roleEffort` pick a role's agent and effort; `settingsFiles` names the files the settings come from; `resetPipelineConfigCache` makes the next load read the files again. |
| `packages/core/src/user-config.ts` | The user's settings, `~/.batonix/config.yaml` (`$BATONIX_CONFIG`): `readUserConfig`, `mergeSettings` (lays it over default.yaml; `null` removes a bundled key), `saveUserConfig` (writes only what differs from default.yaml, keeping the file's comments and other keys; through a temporary file and a rename, so a killed run never leaves half a file). |
| `packages/core/src/errors.ts` | Error classes (`RateLimit`, `Transient`, `Fatal`…) and `BatonixError`. |
| `packages/core/src/role-ids.ts` | The list of all roles (`ROLE_IDS`) and the `RoleId` type. |
| `packages/core/src/agent.ts` | The provider ids (`PROVIDER_IDS`), the shared `AgentAdapter` interface every provider implements, `ModelOption` (a model and its efforts, for `batonix configure`), and its event and usage types. |
| `packages/core/src/child-env.ts` | Strips API keys from the environment of every child process; a command-running helper. |
| `packages/core/src/progress.ts` | Progress output in the terminal (colors, ◐ ✔ ↻ Σ). |
| `packages/assets/src/index.ts` | `ASSETS_ROOT` and the paths `ROLES_DIR`, `TEMPLATES_DIR`, `PIPELINES_DIR`, `DEFAULT_PIPELINE`. |
| `packages/orchestrator/src/graph/state.ts` | The graph state (what the graph remembers between steps) and the types for stops. |
| `packages/orchestrator/src/graph/graph.ts` | The graph itself: nodes, transitions, SQLite. |
| `packages/orchestrator/src/nodes/stage-runner.ts` | Runs one stage through its agent: retries, validation, resume, pauses. The most important file. |
| `packages/orchestrator/src/nodes/role-node.ts` | Document stages (Product Strategist, BA … Tech Lead): the agent works in the product repo, the result is checked against a template. `makeDiscussionRoleNode` for a stage the human talks to. |
| `packages/orchestrator/src/nodes/task-role-nodes.ts` | Task stages (QA, Developer, Reviewer): the agent works in the task's worktree, the result is checked with the product's own commands and the review verdict. |
| `packages/orchestrator/src/nodes/pick-task-node.ts` | Start of a task-loop round: picks the next ready task and opens its worktree. |
| `packages/orchestrator/src/nodes/merge-task-node.ts` | End of a round: merges the task branch and removes the worktree. |
| `packages/orchestrator/src/nodes/gate-node.ts` | The gate node: waits for approve / reject. |
| `packages/orchestrator/src/nodes/discussion-node.ts` | The discussion node: shows the agent's reply, waits for the human's answer or acceptance; `ideaNeedsDiscussion` for the START router. |
| `packages/orchestrator/src/nodes/pause-node.ts` | The pause node: waits for a human after a rate limit, expired login or block. |
| `packages/orchestrator/src/roles/roles.ts` | Loads `roles/<id>.md` (frontmatter + instruction text) and adds the agent and limits from the pipeline. |
| `packages/orchestrator/src/roles/agent-check.ts` | Checks every role's agent before the graph runs (`assertRoleAgents`); `checkRoleAgents` and `usedProviders` for `batonix doctor`. |
| `packages/orchestrator/src/roles/prompts.ts` | Builds the task text for each agent run, and the conversation variants for the idea discussion. |
| `packages/orchestrator/src/artifacts/validate.ts` | Checks that an agent's document matches its template. |
| `packages/orchestrator/src/artifacts/tasks.ts` | Parses and validates the Tech Lead's task files (`docs/tasks/T-NNN.md`): frontmatter, template, dependencies. |
| `packages/orchestrator/src/artifacts/review.ts` | Reads the reviewer's report: the verdict in its frontmatter and the blocking findings. |
| `packages/orchestrator/src/artifacts/frontmatter.ts` | Splits a markdown file into its `---` YAML frontmatter and body. Used by `roles.ts` and `tasks.ts`. |
| `packages/orchestrator/src/budget.ts` | The subscription budget: which limit window is used past its threshold (`budgetBreach`, for a project `projectBudgetBreach`), and `budgetMessage`. Used by the stage runner and, before the idea discussion asks, by the runner. |
| `packages/orchestrator/src/usage-report.ts` | How usage is shown: the `Σ` line and the tables of `batonix cost`. |
| `packages/adapters/src/cli-adapter.ts` | `CliAdapter`, the base class of every adapter that runs an agent CLI headless: the shared `run()` and `readLog()`, the `AgentStream` interface each CLI implements, `classifyCliFailure`, and the effort helpers (`effortArgs`, `parseEffortLevels`, `readEffortLevels`). |
| `packages/adapters/src/claude/claude.ts` | The Claude Code implementation: command line, the model aliases offered by `modelOptions`, `ClaudeStream`, error patterns. |
| `packages/adapters/src/antigravity/antigravity.ts` | The Antigravity CLI (`agy`) implementation: command line and permission rules, `groupModelsByEffort` for `modelOptions`, `AntigravityStream`, error patterns. |
| `packages/adapters/src/antigravity/antigravity-account.ts` | What `agy` tells about the account for free: its models (`agy models`) and quota (`agy usage --json`). |
| `packages/adapters/src/process.ts` | Process plumbing under `CliAdapter`: spawn, JSON lines, timeout, exit. |
| `packages/adapters/src/registry.ts` | Map of "provider id → adapter". |
| `packages/workspace/src/project.ts` | Reading the idea (`readIdea`: a file, or text with `--discuss`), creating, finding and deleting product repos (`projectFolders`, `removeProject`: the repo and its `<name>.worktrees/`). |
| `packages/workspace/src/git.ts` | git wrappers: commit, reset, HEAD, branches, changed files. |
| `packages/workspace/src/worktree.ts` | A git worktree and branch per task; merging the branch back. |
| `packages/workspace/src/product-commands.ts` | Reads the product's `batonix.yaml` (install / check / test commands) and runs them. |
| `packages/workspace/src/journal.ts` | Stage journal (`.batonix/journal.json`) for resuming in the middle of a stage. |
| `packages/workspace/src/usage.ts` | Usage ledger (`.batonix/usage.jsonl`): one line per agent run, a line per limit the human reset early, and the totals. |
| `packages/fake-agent/src/fake-claude.ts` | The fake `claude` executable ([guide](guides/testing-without-subscription.md)); `src/index.ts` exports its path as `FAKE_CLAUDE_BIN`. |

Each package keeps its tests in its own `tests/` folder, next to `src/`.

Outside the source folders:

| File | Responsible for |
|---|---|
| `package.json` (root) | Private workspace root: `packageManager` (the pnpm version), `turbo` and `biome`, and scripts that only hand work to `turbo run` or to a package. |
| `pnpm-workspace.yaml` | Which folders are packages (`apps/*`, `packages/*`); the `catalog` with one version of every shared dependency (packages write `"catalog:"`); `allowBuilds`, the dependencies allowed to run install scripts (`better-sqlite3`). |
| `turbo.json` | The tasks (`typecheck`, `test`, `build`, the root Biome and docs tasks), how they depend on each other and what they cache; the `boundaries` rules between packages. |
| `packages/*/turbo.json`, `apps/cli/turbo.json` | The package's boundary tag. |
| `packages/typescript-config/base.json` | Shared compiler options (`strict`, `erasableSyntaxOnly`, `noEmit`, …); every package's `tsconfig.json` extends it. |
| `biome.json` | Lint and format rules for the whole repo. |
| `apps/cli/package.json` | The published package: `bin` points to `dist/bin/cli.js`; `files` lists what goes into it (`dist`, `examples`); `prepack` runs the build and copies the repo's `README.md` and `LICENSE` in, `postpack` removes them. |
| `apps/cli/tsdown.config.ts` | The build: `src/cli.ts` and every `@batonix/*` package inlined into `dist/bin/cli.js`; `roles/`, `templates/`, `pipelines/` copied into `dist/`. |
| `.github/workflows/ci.yml` | CI on every push and pull request: boundaries, lint, docs links, type check, tests, build, `pnpm pack --dry-run`. |
| `docs/` | The docs: this file, the rules for changing the repo (`rules/`) and the system map (`map/`, with its scripts in `map/_tools/`). Catalog: `docs/CONTEXT.md`. |

In the repo `pnpm batonix` and the scripts run `apps/cli/src/cli.ts` directly; only the
installed package runs the bundle in `dist/` ([build-and-release](map/processes/build-and-release.md)).

Who imports whom (arrow = "uses"; labels are `package/file`):

```mermaid
graph TD
  cli[cli/cli.ts] --> runner[cli/runner.ts]
  cli --> project[workspace/project.ts]
  cli --> journal[workspace/journal.ts]
  cli --> registry[adapters/registry.ts]
  cli --> agentcheck[orchestrator/roles/agent-check.ts]
  cli --> configure[cli/configure.ts]
  cli --> remove[cli/remove.ts]
  remove --> project
  configure --> prompts[cli/prompts.ts]
  remove --> prompts
  configure --> registry
  configure --> userconfig[core/user-config.ts]
  configure --> agentcheck
  config --> userconfig
  runner --> agentcheck
  agentcheck --> roles
  agentcheck --> registry
  runner --> graphts[orchestrator/graph/graph.ts]
  graphts --> rolenode[orchestrator/nodes/role-node.ts]
  graphts --> tasknodes[orchestrator/nodes/task-role-nodes.ts]
  graphts --> picknode[orchestrator/nodes/pick-task-node.ts]
  graphts --> mergenode[orchestrator/nodes/merge-task-node.ts]
  rolenode --> runnerts[orchestrator/nodes/stage-runner.ts]
  tasknodes --> runnerts
  tasknodes --> review[orchestrator/artifacts/review.ts]
  tasknodes --> commands[workspace/product-commands.ts]
  picknode --> worktree[workspace/worktree.ts]
  mergenode --> worktree
  graphts --> gatenode[orchestrator/nodes/gate-node.ts]
  graphts --> discussionnode[orchestrator/nodes/discussion-node.ts]
  discussionnode --> git
  discussionnode --> project
  graphts --> pausenode[orchestrator/nodes/pause-node.ts]
  graphts --> state[orchestrator/graph/state.ts]
  runnerts --> roles[orchestrator/roles/roles.ts]
  runnerts --> prompts[orchestrator/roles/prompts.ts]
  rolenode --> validate[orchestrator/artifacts/validate.ts]
  rolenode --> tasks[orchestrator/artifacts/tasks.ts]
  tasks --> validate
  tasks --> frontmatter[orchestrator/artifacts/frontmatter.ts]
  roles --> frontmatter
  runnerts --> progress[core/progress.ts]
  runnerts --> registry
  runnerts --> journal
  runnerts --> git[workspace/git.ts]
  runnerts --> usage[workspace/usage.ts]
  runnerts --> budget[orchestrator/budget.ts]
  runner --> budget
  budget --> usage
  runnerts --> report[orchestrator/usage-report.ts]
  report --> usage
  cli --> report
  runner --> report
  gatenode --> git
  pausenode --> journal
  registry --> claude[adapters/claude/claude.ts]
  registry --> antigravity[adapters/antigravity/antigravity.ts]
  claude --> cliadapter[adapters/cli-adapter.ts]
  antigravity --> cliadapter
  antigravity --> account[adapters/antigravity/antigravity-account.ts]
  cliadapter --> process[adapters/process.ts]
  account --> env
  process --> env[core/child-env.ts]
  claude --> env
  antigravity --> env
  commands --> env
  roles --> config[core/config.ts]
  roles --> assets[assets/index.ts]
  project --> assets
  config --> assets
```

---

## 3. The graph at a glance

```mermaid
graph LR
  START((START)) -- "--discuss" --> PS[product-strategist]
  PS --> DI[discuss_idea]
  DI -- reply --> PS
  DI -- accept --> BA
  START -- "idea file" --> BA[business-analyst]
  BA --> GP[gate_prd]
  GP -- approve --> DS[designer]
  GP -- reject --> BA
  DS --> DA[data-analyst]
  DA --> AR[architect]
  AR --> GA[gate_arch]
  GA -- approve --> TL[tech-lead]
  GA -- reject --> AR
  TL --> GT[gate_tasks]
  GT -- approve --> PICK[pick_task]
  GT -- reject --> TL
  PICK -- feature --> QA[qa]
  PICK -- "setup / chore" --> DEV[developer]
  QA --> DEV
  DEV --> REV[reviewer]
  REV -- changes --> DEV
  REV -- approve --> MERGE[merge_task]
  MERGE --> PICK
  PICK -- "all tasks merged" --> END((END))
  ANY["any role node"] -. "pause != null" .-> WAIT[await_human]
  WAIT -. "next = that stage" .-> ANY
  WAIT -- abort --> END
```

Every node sets `next`; one router sends the graph there, or to `await_human` when a node
returned `pause`. Which node does what, and why the graph is shaped this way:
[graph](map/objects/graph/graph.md). LangGraph itself, for a reader new to it:
[langgraph-primer](guides/langgraph-primer.md).

---

## 4. A run end to end

```mermaid
sequenceDiagram
  actor You
  participant CLI as cli.ts
  participant R as runner.ts
  participant G as LangGraph + SQLite
  participant BA as business-analyst node
  participant C as claude.ts → claude -p
  participant Gate as gate_prd node

  You->>CLI: batonix run idea.md
  CLI->>CLI: initProject(): git init, docs/00-idea.md, AGENTS.md
  CLI->>R: drive(project, { projectDir })
  R->>G: graph.invoke({ projectDir })
  G->>BA: START → business-analyst
  BA->>BA: journal: new entry, sessionId, headBefore
  BA->>C: adapter.run(task)
  C-->>BA: events session, tool…, done
  BA->>BA: stage.validate (docs/01-prd.md): ok
  BA->>BA: git commit (batonix/business-analyst)
  BA-->>G: { stages: done, next: "gate_prd" } → checkpoint
  G->>Gate: route() → gate_prd
  Gate->>G: interrupt({ kind: "gate", … }) → checkpoint, stop
  G-->>R: invoke returned
  R->>G: inspect(): there is an interrupt (gate)
  R->>You: GATE prd … [a]pprove [e]dit [r]eject [q]uit
  You->>R: r + "add a story about X"
  R->>G: invoke(Command({ resume: { decision: "reject", comment } }))
  G->>Gate: gate_prd again, interrupt() returns the answer
  Gate-->>G: { feedback: {BA: "…"}, next: "business-analyst" }
  G->>BA: BA again, the comment is in its task
  Note over BA,Gate: …PRD revised, gate again…
  You->>R: a
  Gate-->>G: { next: "designer" }
  Note over G: designer → data-analyst → architect → gate_arch → tech-lead → gate_tasks,<br/>each role node works like the BA above
  R->>You: Pipeline finished
```

If you pressed `[q]uit` or ran it outside a terminal, the process exits and the graph waits
at the gate in SQLite. Later `batonix approve` / `batonix reject -m "…"` / `batonix resume`
continue from there.

The steps, with the code they run: [run](map/processes/run.md),
[run-stage](map/processes/run-stage.md), [human-interrupts](map/processes/human-interrupts.md).

---

## 5. Where the detail lives

The as-built detail is in the [system map](map/CONTEXT.md), one card per part, each citing
the code by `path:line`. Before a change, [effects](map/effects/CONTEXT.md) names the cards
to open.

| Topic | Cards |
|---|---|
| The graph, its state | [graph](map/objects/graph/graph.md), [graph-state](map/objects/graph/graph-state.md) |
| Running a stage, retries, pauses | [run-stage](map/processes/run-stage.md), [errors](map/objects/kernel/errors.md) |
| Roles, prompts, settings | [role](map/objects/roles/role.md), [prompt-layers](map/objects/roles/prompt-layers.md), [pipeline-settings](map/objects/roles/pipeline-settings.md), [user-config](map/objects/roles/user-config.md) |
| Documents and their checks | [product-docs](map/objects/artifacts/product-docs.md), [task-file](map/objects/artifacts/task-file.md), [review-report](map/objects/artifacts/review-report.md) |
| The task loop | [task-loop](map/processes/task-loop.md), [task-worktree](map/objects/workspace/task-worktree.md), [product-commands](map/objects/workspace/product-commands.md) |
| Gates, the idea discussion, pauses | [human-interrupts](map/processes/human-interrupts.md) |
| The CLI commands | [cli-commands](map/processes/cli-commands.md) |
| Adapters: how an agent is launched | [agent-adapter](map/objects/agents/agent-adapter.md), [launch-agent](map/processes/launch-agent.md), [claude-adapter](map/objects/agents/claude-adapter.md), [antigravity-adapter](map/objects/agents/antigravity-adapter.md), [child-env](map/objects/agents/child-env.md) |
| Failures and resume | [resume-after-failure](map/processes/resume-after-failure.md), [journal](map/objects/workspace/journal.md) |
| What is on disk | [product-repo](map/objects/workspace/product-repo.md) |
| Usage, cost and the budget | [budget-and-usage](map/processes/budget-and-usage.md), [usage-ledger](map/objects/workspace/usage-ledger.md) |
| Terminal output | [progress-output](map/objects/kernel/progress-output.md) |
| The monorepo, Turborepo, the build | [build-and-release](map/processes/build-and-release.md); rules: [monorepo](rules/monorepo.md) |
| Adding a stage | [add-a-stage](guides/add-a-stage.md) |
| Testing without a subscription | [testing-without-subscription](guides/testing-without-subscription.md) |
