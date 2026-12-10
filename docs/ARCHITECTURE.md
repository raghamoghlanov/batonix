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
keeps a draft of the idea and asks questions until the human accepts it. Security and the
final merge gate will be added in the same places described below.

Contents:

1. [The big picture](#1-the-big-picture)
2. [File map](#2-file-map)
3. [LangGraph in 10 minutes](#3-langgraph-in-10-minutes)
4. [Our graph](#4-our-graph-graphts)
5. [The orchestrator/ files one by one](#5-the-orchestrator-files-one-by-one)
6. [runner.ts: what drives the graph](#6-runnerts-what-drives-the-graph)
7. [cli.ts: commands](#7-clits-commands)
8. [Adapters: how an agent is launched](#8-adapters-how-an-agent-is-launched)
9. [workspace/: product repo, git, journal](#9-workspace-product-repo-git-journal)
10. [End-to-end: `batonix run`](#10-end-to-end-batonix-run)
11. [Failures and resume](#11-failures-and-resume)
12. [What is on disk](#12-what-is-on-disk)
13. [How to add a new stage](#13-how-to-add-a-new-stage)
14. [Testing without a subscription](#14-testing-without-a-subscription)
15. [Usage, cost and the budget](#15-usage-cost-and-the-budget)
16. [The monorepo: packages, Turborepo, the build](#16-the-monorepo-packages-turborepo-the-build)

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
`turbo boundaries` checks that no package uses one it should not (section 16).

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
| `packages/fake-agent/src/fake-claude.ts` | The fake `claude` executable (section 14); `src/index.ts` exports its path as `FAKE_CLAUDE_BIN`. |

Each package keeps its tests in its own `tests/` folder, next to `src/`.

Outside the source folders:

| File | Responsible for |
|---|---|
| `package.json` (root) | Private workspace root: `packageManager` (the pnpm version), `turbo` and `biome`, and scripts that only hand work to `turbo run` or to a package. |
| `pnpm-workspace.yaml` | Which folders are packages (`apps/*`, `packages/*`); the `catalog` with one version of every shared dependency (packages write `"catalog:"`); `allowBuilds`, the dependencies allowed to run install scripts (`better-sqlite3`). |
| `turbo.json` | The tasks (`typecheck`, `test`, `build`, the root Biome tasks), how they depend on each other and what they cache; the `boundaries` rules between packages. |
| `packages/*/turbo.json`, `apps/cli/turbo.json` | The package's boundary tag. |
| `packages/typescript-config/base.json` | Shared compiler options (`strict`, `erasableSyntaxOnly`, `noEmit`, …); every package's `tsconfig.json` extends it. |
| `biome.json` | Lint and format rules for the whole repo. |
| `apps/cli/package.json` | The published package: `bin` points to `dist/bin/cli.js`; `files` lists what goes into it (`dist`, `examples`); `prepack` runs the build and copies the repo's `README.md` and `LICENSE` in, `postpack` removes them. |
| `apps/cli/tsdown.config.ts` | The build: `src/cli.ts` and every `@batonix/*` package inlined into `dist/bin/cli.js`; `roles/`, `templates/`, `pipelines/` copied into `dist/`. |
| `.github/workflows/ci.yml` | CI on every push and pull request: boundaries, lint, type check, tests, build, `pnpm pack --dry-run`. |

In the repo `pnpm batonix` and the scripts run `apps/cli/src/cli.ts` directly; only the
installed package runs the bundle in `dist/` (section 16).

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

## 3. LangGraph in 10 minutes

LangGraph is a library that runs a **state graph** (a state machine). Instead of writing
`await ba(); await gate(); await architect();` in a row, we describe nodes and transitions,
and LangGraph runs them and **saves the state after every step**. That is why the process
can be killed at any moment and continued from the same place, or stopped to wait for a
human for as long as needed.

### State

The object the graph carries from node to node. Defined with `Annotation.Root`:

```ts
// state.ts
export const BatonixState = Annotation.Root({
  projectDir: Annotation<string>,
  stages:   Annotation<Record<string, StageStatus>>({ reducer: merge, default: () => ({}) }),
  gates:    Annotation<Record<string, GateRecord>>({ reducer: merge, default: () => ({}) }),
  feedback: Annotation<Record<string, string>>({ reducer: merge, default: () => ({}) }),
  discussionMessage: Annotation<string>({ reducer: (_a, b) => b, default: () => "" }),
  tasks:    Annotation<Record<string, "done">>({ reducer: merge, default: () => ({}) }),
  currentTask: Annotation<CurrentTask | null>({ reducer: (_a, b) => b, default: () => null }),
  pause:    Annotation<PauseInfo | null>({ reducer: (_a, b) => b, default: () => null }),
  next:     Annotation<string>({ reducer: (_a, b) => b, default: () => "" }),
});
```

A **reducer** is the rule for combining a field's old value with what a node returned:

- `merge` combines objects: `{ "business-analyst": "done" }` is added to the existing
  entries instead of replacing them.
- `(_a, b) => b` simply replaces the value.

### Node

A node is an **ordinary function**: it receives the current state, does some work and
returns a **partial update** of the state (only the fields that changed):

```ts
(state) => {
  // ...work...
  return { stages: { "business-analyst": "done" }, next: "gate_prd" };
}
```

LangGraph applies the reducers to the returned fields and gets the new state.

### Edge

Says which node runs next:

- **Plain** `addEdge(A, B)`: after A, always B. We have none: even the entry from `START`
  is conditional (see section 4).
- **Conditional** `addConditionalEdges(A, router, destinations)`: after A, the function
  `router(state)` is called and returns the name of the next node. `destinations` lists every
  possible answer (LangGraph needs it to validate the graph and to draw it).
- `START` and `END` are special pseudo-nodes: the beginning and the end.

### Compile, checkpointer, thread_id

```ts
const graph = new StateGraph(BatonixState).addNode(...).addEdge(...).compile({ checkpointer });
await graph.invoke(input, { configurable: { thread_id: "habit-tracker" } });
```

- `compile()` turns the description into a runnable graph.
- The **checkpointer** is where the state is saved after each step. Ours is `SqliteSaver`,
  file `<product repo>/.batonix/checkpoints.db`.
- **thread_id** is the name of a run. One project = one thread (`thread_id` = project name).
  LangGraph uses it to find the saved state.

### invoke and what to pass in

`graph.invoke(input, config)` runs the graph until it reaches `END` or an `interrupt()`.
What goes into `input`:

| `input` | Meaning |
|---|---|
| `{ projectDir: "…" }` | Start a new run with this initial state. |
| `null` | Continue from the last saved step (for example after the process crashed). |
| `new Command({ resume: answer })` | Continue a graph that is stopped at `interrupt()`, passing it the human's answer. |

### interrupt(): stop and wait for a human

A node can call `interrupt(payload)`. What happens:

1. LangGraph saves a checkpoint and **stops the graph**. `invoke` returns. The `payload` is
   stored in the state; the CLI reads it later (`inspect()`).
2. The process may exit. The state is in SQLite.
3. Later someone calls `invoke(new Command({ resume: answer }), config)`.
4. LangGraph **runs the same node again from its very beginning**. This time `interrupt()`
   does not stop the graph: it **returns `answer`**, and the node carries on.

Point 4 matters: the node's code **before** `interrupt()` runs twice. So it must only contain
things that are safe to repeat (in our case, building the `payload`).

### getState: see where the graph is

`graph.getState(config)` returns a snapshot: the state values, the list of nodes still to run
(`snapshot.next`) and pending interrupts (`snapshot.tasks[].interrupts`). Used by
`batonix status`, `approve` and `resume`.

---

## 4. Our graph (`graph.ts`)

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

The nodes:

| Node | Created by | What it does |
|---|---|---|
| `product-strategist` | `makeDiscussionRoleNode("product-strategist", "discuss_idea")` | Only with `--discuss`. Rewrites the draft `docs/00-idea.md` from `docs/00-idea-raw.md` and the human's answers, and replies with proposals and questions (kept in `discussionMessage`). |
| `discuss_idea` | `makeDiscussionNode({ id: "idea", stage: "product-strategist", nextNodeOnAccept: "business-analyst" })` | Stops the graph with the agent's reply; a reply goes back to the Product Strategist, acceptance to the BA. |
| `business-analyst` | `makeRoleNode("business-analyst", "gate_prd")` | Writes the PRD (`docs/01-prd.md`). |
| `gate_prd` | `makeGateNode({ id: "prd", stage: "business-analyst", nextNodeOnApprove: "designer" })` | Stops the graph and waits for approve/reject of the PRD. |
| `designer` | `makeRoleNode("designer", "data-analyst")` | Writes the UX spec (`docs/02-ux-spec.md`). |
| `data-analyst` | `makeRoleNode("data-analyst", "architect")` | Writes the data model (`docs/03-data-model.md`). |
| `architect` | `makeRoleNode("architect", "gate_arch")` | Writes the architecture (`docs/04-architecture.md`). |
| `gate_arch` | `makeGateNode({ id: "arch", stage: "architect", nextNodeOnApprove: "tech-lead" })` | Shows the UX spec, data model and architecture together. A rejection goes back to the Architect only. |
| `tech-lead` | `makeRoleNode("tech-lead", "gate_tasks")` | Writes one file per task in `docs/tasks/`. |
| `gate_tasks` | `makeGateNode({ id: "tasks", stage: "tech-lead", nextNodeOnApprove: "pick_task" })` | Review of the task list. Off by default (`gates: { tasks: false }`). |
| `pick_task` | `pickTaskNode` | Picks the next task whose dependencies are merged, opens its worktree, sets `currentTask`. Sends features to `qa`, setup and chore tasks straight to `developer`. No task left → END. |
| `qa` | `makeTaskRoleNode("qa")` | Writes failing tests for the current task. |
| `developer` | `makeTaskRoleNode("developer")` | Implements the task until the product's `install`, `check` and `test` commands pass. |
| `reviewer` | `makeTaskRoleNode("reviewer")` | Writes `docs/reports/review-T-NNN.md` with a verdict: `approve` → `merge_task`, `changes` → back to `developer`. |
| `merge_task` | `mergeTaskNode` | Merges `task/T-NNN` into the base branch, removes the worktree, marks the task done → `pick_task`. |
| `await_human` | `pauseNode` | The shared stop when a stage needs a human: subscription limit, login needed, stage blocked. |

Designer and Data Analyst run one after another, not in parallel: the data model is built
from the screens and flows of the UX spec. Tasks also run one at a time: each still gets its
own worktree and branch, so running several at once later only changes `pick_task`.

`NODE_NAMES` is the `as const` list of all node names. `NodeName` is "one of them" and
`NextNode` is `NodeName | END`: the type of `nextNodeOnSuccess` and `nextNodeOnApprove`,
so a typo in a node name is a compile error.

### How the next node is chosen

Instead of separate logic on every edge, there is **one router** for all nodes:

```ts
const route = (state) => (state.pause ? "await_human" : state.next || END);
```

- Each node writes the `next` field itself: where to go after it.
- If a node returned `pause` (something went wrong and a human is needed), the router sends
  the graph to `await_human`, regardless of `next`.
- An empty `next` means the end.

The entry has its own router, `routeStart`: `product-strategist` when
`ideaNeedsDiscussion(projectDir)` (the repo has `docs/00-idea-raw.md` but no
`docs/00-idea.md`, which is what `batonix run --discuss` creates), else `business-analyst`.
It reads the files rather than a state field, so a run whose graph never got its first
checkpoint (`batonix resume` then starts it with `{ projectDir }` alone) still starts in the
right place.

This keeps the transition logic next to the node logic (in the `nodes/*-node.ts` files), and `graph.ts` stays
a short list of which nodes exist.

`DESTINATIONS` (`[...NODE_NAMES, END]`) lists every name `route` can return. LangGraph needs it to know all possible
transitions in advance.

### Why the edges come after the nodes

The builder calls only collect a description; nothing runs until `invoke`. At runtime their
order would not matter, but in TypeScript it does: `addNode` returns a graph whose **type**
knows the new node's name, and `addEdge` / `addConditionalEdges` check names against that
type. So all nodes are added first, then the edges, starting with the entry edge from `START`.

### openGraph

```ts
export function openGraph(project) {
  const checkpointer = SqliteSaver.fromConnString(project.dbPath);
  const graph = buildGraph().compile({ checkpointer });
  return { graph, config: { configurable: { thread_id: project.threadId } }, close: … };
}
```

Opens this project's SQLite database, compiles the graph and returns a `config` with the
`thread_id`. Every `openGraph` call must end with `close()` (close the database);
`runner.ts` does it in `finally`.

---

## 5. The orchestrator/ files one by one

`packages/orchestrator/src/` is split into folders by what the files are about:

| Folder | Files | About |
|---|---|---|
| `graph/` | `graph.ts`, `state.ts` | the LangGraph graph and the state it carries |
| `nodes/` | `stage-runner.ts`, `role-node.ts`, `task-role-nodes.ts`, `pick-task-node.ts`, `merge-task-node.ts`, `gate-node.ts`, `discussion-node.ts`, `pause-node.ts` | what each kind of node does |
| `roles/` | `roles.ts`, `prompts.ts` | who the agents are and what they are told |
| `artifacts/` | `validate.ts`, `tasks.ts`, `review.ts`, `frontmatter.ts` | checking the documents, task files and review reports agents write |
| (root) | `budget.ts`, `usage-report.ts` | the subscription budget and how usage is shown |

`role-ids.ts`, `errors.ts` and `progress.ts` are used by every layer, so they live in
`@batonix/core`; they are described here, next to the code that uses them most.

### graph/state.ts

Besides `BatonixState` (see section 3), this file has the types for stops:

- `PauseInfo`: why a stage stopped. `kind` = `rate_limit` | `auth` | `blocked`, which stage
  node to return to, its journal key when that differs (`T-003/developer`), a message, when
  the limit resets, a hint, the list of validation problems.
- `CurrentTask`: the task the loop works on: id, title, type, branch, base branch, worktree
  folder, the test files QA wrote, and how many times the reviewer sent it back.
- `GatePayload`: what to show at a gate: gate id, stage, files to review.
- `DiscussionPayload`: what to show in a discussion: its id (`idea`), the stage, the draft,
  and the agent's last reply (`message`).
- `InterruptPayload = GatePayload | DiscussionPayload | PauseInfo`: what a node passes to
  `interrupt()`.
- `GateAnswer` (`approve` / `reject` + comment), `DiscussionAnswer` (`reply` + message, or
  `accept`) and `PauseAnswer` (`continue` / `retry` / `abort`): the human's answers,
  delivered via `Command({ resume })`.

State fields:

| Field | Holds |
|---|---|
| `projectDir` | Path to the product repo. Set once by `batonix run`. |
| `stages` | Status of each stage: `done` / `paused` / `blocked`. |
| `gates` | Gate decisions: `approved` / `rejected`, comment, time. Accepting the idea in the discussion is recorded as `idea: approved`. |
| `feedback` | A comment for the next run of a role (a gate rejection, review findings for the developer, the human's answer in the idea discussion). |
| `discussionMessage` | The Product Strategist's last reply, shown by `discuss_idea`. |
| `tasks` | Tasks already merged: `{ "T-001": "done" }`. |
| `currentTask` | The task in progress (`CurrentTask`), `null` between tasks. |
| `pause` | When not `null`, the graph must go to `await_human`. |
| `next` | Where to go after the current node. |

### graph/graph.ts

See section 4.

### nodes/stage-runner.ts: running one stage (`runStage`)

Every agent stage, document or task, runs through the same `runStage(stage)`. It reads as a
plan:

```ts
export async function runStage(stage) {
  const overBudget = pauseIfOverBudget(stage);
  if (overBudget) return overBudget;

  let run = startOrContinueRun(stage);

  while (true) {
    if (attemptsExhausted(stage, run)) return blockedByValidation(stage, run);

    const attempt = await runAgentOnce(stage, run);
    …
    if (attempt.error) {
      const reaction = await reactToError(stage, run, attempt.error);
      if (reaction.stop) return reaction.update;
      run = reaction.run;
      continue;
    }

    const problems = stage.validate(run.entry);
    if (problems.length === 0) return completeStage(stage);
    run = retryWithProblems(stage, run, problems);
  }
}
```

`Stage` holds everything resolved once per node run. `stageBase(roleId, key, state)` fills
the common part (role, adapter, project, journal, feedback for the role, retry limit); the
node that builds the stage adds the five fields that differ:

| Field | Document stage (`role-node.ts`) | Task stage (`task-role-nodes.ts`) |
|---|---|---|
| `key` (journal key, log name) | the role id | `T-003/developer` |
| `cwd` | the product repo | the task's worktree |
| `brief` (what the prompt says) | inputs, outputs and template from the role file | built per task: task file, branch, protected test files… |
| `validate(entry)` | template check of each output | changed files, product commands, review verdict |
| `finish(entry, reply)` | `{ next: nextNodeOnSuccess }`; the Product Strategist also stores `reply` (the agent's final message) as `discussionMessage` | the next node of the loop, plus `currentTask` / `feedback` updates |

`StageRun` carries the journal entry and the `RunMode` of the next agent run: `fresh` (the
full task), `interrupted` ("finish what you started"), `quality` ("fix these problems") or
`revision` ("rework after this feedback").

The steps, in the order the file defines them:

| Function | What it does |
|---|---|
| `pauseIfOverBudget` | Before anything else: if the last limit windows in the usage ledger are past the `budget` thresholds and have not reset yet, the stage returns a `rate_limit` pause (see section 15). |
| `startOrContinueRun` | A journal entry with `status: "running"` means the last run never finished: `continueRun` keeps the **same agent session** in mode `interrupted` or `quality`. A finished entry plus feedback for the role (a gate rejection, review findings) → `reviseRun` continues **the same session** in mode `revision`, so the agent keeps its context. Otherwise `startRun`: new `sessionId`, `headBefore` = current HEAD of `cwd`, attempt 1, mode `fresh`. |
| `runAgentOnce` | Shows the live line (`progress.agentStarted` / `agentStopped`) around `readAgentRun`, which builds the `AgentTask` (`buildAgentTask`), runs the adapter and reads its events: every event → printed, `session` → `markSessionStarted`, `done` / `error` → remembered. Then `recordUsage` appends the run's usage (from `done` / `error`) to `.batonix/usage.jsonl`. The `done` event's `summary` is kept as the run's `reply`. |
| `promptFor` | A new session gets `taskPrompt` (full task); a resumed one gets `revisionPrompt` (`discussionPrompt` when the brief has a `conversation`), `qualityPrompt` or `interruptedPrompt`. |
| `reactToError` | A flat list of reactions, see below. Returns `stop(update)` or `retry(run)`. |
| `retryWithProblems` | Attempt + 1, mode `quality`, the problems go into the next prompt. |
| `completeStage` | git commit in `cwd` as `batonix/<role>`, journal `done`, the `✔` and `Σ` lines, then merges in what `finish(entry, reply)` returned. |

`reactToError`:

| Error | Reaction |
|---|---|
| `Fatal` | throw: the graph stops |
| `RateLimit` | `stop(pauseForRateLimit)`: the reset time, or for `code: "credits"` the error's hint |
| `AuthExpired` | `stop(pauseForLogin)` |
| `Transient` + `session_not_found` | `retry(restartWithNewSession)`: git reset of `cwd` to `headBefore`, new session |
| other `Transient`, retries used up | `stop(blockedByFailures)` |
| other `Transient` | `retry(waitAndRetry)`: wait 5 / 20 / 60 s, continue the same session |

Important: a stage **never calls `interrupt()` itself**. When a human is needed it returns
`pause: {...}` (built by `pauseStage`), and the router sends the graph to `await_human`.
That keeps the "wait for a human" logic in one place.

### nodes/role-node.ts: document stages (`makeRoleNode`)

`makeRoleNode(roleId, nextNodeOnSuccess)` builds a `Stage` from the role file: the agent
works in the product repo, reads `inputs`, writes `outputs`, and `validate` checks each
output (`validateOutput`): an output ending in `/` is a folder of task files
(`validateTaskFolder`), anything else is one document (`validateArtifact`).

`makeDiscussionRoleNode(roleId, discussionNode)` builds the same stage for a role the human
talks to (the Product Strategist): its brief gets a `conversation` (the reply format: what
changed, proposals, numbered questions with defaults), and its `finish` stores the agent's
final reply as `discussionMessage` and goes to the discussion node. Every turn is one
`runStage`: the first starts a session, each answer of the human comes back as `feedback`
and continues **the same session** (`reviseRun`, `discussionPrompt`); the draft is
template-checked and committed every turn.

### nodes/task-role-nodes.ts: QA, Developer, Reviewer (`makeTaskRoleNode`)

`makeTaskRoleNode(roleId)` takes `state.currentTask` and builds the stage for that role
(`qaStage`, `developerStage`, `reviewerStage`). All three work in the task's worktree; the
template folder of the product is passed as a readable folder (`--add-dir`), since it lies
outside the worktree.

| Role | Told | `validate` | `finish` |
|---|---|---|---|
| QA | the task file and the architecture (its test conventions); "write only tests, they must fail" | some file changed; `install` succeeds; `test` **fails** | stores the changed files as `currentTask.testFiles` → `developer` |
| Developer | the task file and design docs; the protected test files; in a setup task: create `batonix.yaml` | no change to `testFiles`; `install`, `check`, `test` all succeed | → `reviewer` |
| Reviewer | the task file, architecture; "run `git diff <base>...HEAD`"; the review round | the report matches `review.md`, has a valid verdict, and no other file changed | `approve` → `merge_task`; `changes` → findings into `feedback.developer`, `reviewRounds + 1` → `developer`, or a `blocked` pause on the developer after `review_rounds` rounds |

The orchestrator runs the product's commands itself (`product-commands.ts`): the agent may
say "tests pass", but the stage ends only when the orchestrator saw them pass. A failed
command becomes a problem with the last 40 lines of its output, which the agent gets in the
next attempt.

### nodes/pick-task-node.ts and nodes/merge-task-node.ts

- `pickTaskNode` reads `docs/tasks/` (`readTasks`), takes the first task by id whose
  dependencies are all in `state.tasks` (`nextReadyTask`), opens its worktree
  (`openTaskWorktree`) and fills `currentTask`. No task left → END. Tasks left but none ready
  cannot happen after validation, so it throws.
- `mergeTaskNode` merges the branch into the base branch (`mergeTaskBranch`), removes the
  worktree, adds the task to `state.tasks`, clears `currentTask` → `pick_task`.

Both are safe to run twice: an existing worktree is reused, an already merged branch is
skipped. That matters because LangGraph reruns a node that was interrupted.

### nodes/gate-node.ts: the gate node (`makeGateNode`)

1. If the gate is disabled in `pipelines/default.yaml` (`gates: { prd: false }`) → approved
   right away (`autoApprove`, `auto: true`), `next = nextNodeOnApprove`.
2. Otherwise `interrupt(payload)`: the graph stops, the CLI shows the files and waits for a
   decision.
3. After resume (the node runs again and `interrupt()` returns the answer):
   - `commitCustomerEdits` commits whatever the human edited by hand as
     `gate(prd): customer edits`;
   - `approve` → `next = nextNodeOnApprove` (`designer`, `tech-lead` or `pick_task`);
   - `reject` → stores the comment in `feedback[gate.stage]` and sets `next = gate.stage`:
     the graph goes back to that stage (for `gate_prd` the BA, for `gate_arch` the
     Architect), which gets the comment in its task.

### nodes/discussion-node.ts: the discussion node (`makeDiscussionNode`)

1. `interrupt(payload)` with the agent's last reply (`state.discussionMessage`) and the
   draft. Unlike a gate it cannot be switched off in `gates`.
2. After resume, `commitCustomerEdits` commits what the human edited in the draft as
   `discussion(idea): customer edits`; then:
   - `reply` → the answer goes to `feedback[stage]`, `next = stage`: the Product Strategist
     runs again in the same session and updates the draft;
   - `accept` → `gates.idea = approved`, `next = nextNodeOnAccept` (`business-analyst`).

`ideaNeedsDiscussion(projectDir)` is the START router's test (section 4).

### nodes/pause-node.ts: the pause node (`pauseNode`)

1. Takes `state.pause` and calls `interrupt(pause)`. The graph stops.
2. After resume:
   - `abort` → end of the graph;
   - `retry` on a blocked stage → `giveFreshAttempts` resets the attempts to 1 in the journal
     (under `journalKey`, e.g. `T-003/developer`, when set);
   - in every case `pause = null`, `next = <stage>` → the graph runs the stage node again,
     and it continues the same agent session from the journal.

### roles/roles.ts

`loadRole(id)` reads `roles/<id>.md`:

```markdown
---
id: business-analyst
title: Business Analyst
allowed_tools: [Read, Write, Edit, Glob, Grep]
inputs: [docs/00-idea.md]
outputs: [docs/01-prd.md]
template: prd.md
---
# Role: Business Analyst
…instructions for the agent…
```

- The frontmatter (between the `---` lines) is checked with a strict zod schema; `id` must
  match the file name, and a key it does not know (such as a leftover `provider:` or
  `model:`) is an error.
- **The file says what the role does; the pipeline says who runs it.** The role file has
  no provider or model. `withPipelineSettings` takes the agent from the pipeline yaml
  (`roleAgent`: `roles.<id>.agent`, else `defaults.agent`), its effort (`roleEffort`, see
  below) and its `max_attempts` /
  `timeout_minutes` from `roles.<id>`, then the role file, then `defaults`. So which agent
  runs a role is written in exactly one place per pipeline and cannot drift between files.
- An agent is one value, `"<provider>/<model>"` (`claude/opus`,
  `antigravity/gemini-4-neon-high`): provider and model always come together, so no
  pipeline can change one and inherit the other. `provider` is one of `PROVIDER_IDS`;
  `model` is that provider's model id. The `roles.<id>` schema is strict too: an old
  `provider:` or `model:` key there is an error.
- An optional `effort` (`defaults.effort`, `roles.<id>.effort`) is passed to the CLI as
  `--effort`. A role takes `defaults.effort` only while it keeps the default agent: an
  effort chosen for one model says nothing about another. Unset = the CLI's own default.
  `agy` model ids already carry an effort (`gemini-4-neon-high`), so they take none apart.
- The default pipeline runs the Reviewer on `antigravity/gemini-4-neon-high`, so it
  reviews code written by a Claude model with another vendor's model.
- The frontmatter is cut off with `splitFrontmatter` from `frontmatter.ts`.
- The text after the frontmatter becomes `instructions`, which the agent receives as an
  addition to its system prompt (Claude: `--append-system-prompt`; the Antigravity CLI has
  no such flag, so they open the first prompt of its conversation).
- `loadRole(id, config)` takes the pipeline as an argument (by default the loaded one),
  so tests and `agent-check.ts` can resolve roles against any pipeline.

### roles/agent-check.ts

Before the graph runs, every role's agent is checked, so a wrong pipeline fails in the
first second instead of when that role's stage comes up, maybe an hour into the run.
`checkRoleAgents()` resolves each role and asks its adapter for `listModels()` once per
provider, and for `modelOptions()` once per provider when a role sets an effort. A provider that is not connected, a CLI that should list its models but cannot
(a missing or signed-out `agy`; the adapter's `loginHint` is added to the message), an
empty model list, or a model the list does not have becomes the role's `problem`; a CLI
without a list (Claude, which takes aliases like `opus`) passes any model. So with the
default pipeline a signed-out `agy` stops `batonix run` at once, even though every other
role runs on Claude; a pipeline that gives no role to `antigravity` never calls `agy`.
An effort passes when an option of the model yields exactly that model and effort
(`claude/opus` with `high`); a model no option knows (a full Claude model id) may take any
effort its CLI offers as a flag; an `agy` id that carries its effort takes no other one.
`describeAgent` writes an agent as `claude/opus, effort high` for `doctor` and errors.
`assertRoleAgents()` throws one `Fatal` naming every such role; `batonix run` calls it
before it creates the product repo, and `drive()` before every graph run.
`usedProviders()` lists the providers the roles run on.

### role-ids.ts (`@batonix/core`)

`ROLE_IDS` is the list of all roles (`product-strategist`, `business-analyst`, `designer`,
`data-analyst`, `architect`, `tech-lead`, `qa`, `developer`, `reviewer`); `RoleId` is the
type "one of them". `TASK_ROLE_IDS` are the three that run inside the task loop. The test
`packages/orchestrator/tests/roles.test.ts` checks that the list matches the files in
`packages/assets/roles/`.

### roles/prompts.ts

An agent gets its instructions from **four layers**:

| Layer | Where | How it reaches the agent |
|---|---|---|
| 1. Shared project rules | `AGENTS.md` in the product repo (`CLAUDE.md` links to it) | Claude Code reads `CLAUDE.md` by itself |
| 2. Role | `roles/<id>.md` | `--append-system-prompt` |
| 3. Document template | `.batonix/templates/<template>.md` | the task names it by absolute path |
| 4. Task for this run | `prompts.ts` | `-p "<text>"` |

`prompts.ts` is layer 4:

- `taskPrompt(title, brief, { feedback, problems, pipelineBrief })`: the full task. `StageBrief` says what
  the run is about: `inputs`, `outputs`, an absolute `templatePath` and stage `notes`. The
  prompt is built from sections: `inputsSection` (files to read), `outputsSection` (what to
  produce; a folder output reads "the folder X: one file per item", and the template
  applies to every file written), `notesSection` (e.g. the task's branch and protected test
  files), `pipelineBriefSection` (the pipeline's `brief`, the same note for every stage; the
  stage runner passes it from the config), `feedbackSection` (a rejection comment or review findings) and `problemsSection`
  (the problems from the last validation).
- `revisionPrompt(feedback)`: to continue a finished session after feedback.
- A brief with a `conversation` (`{ replyFormat }`, the idea discussion) changes the
  endings: instead of "work autonomously, reply briefly" every prompt asks for the reply the
  human will read, in `replyFormat`; feedback is presented as the customer's answer, and a
  finished session is continued with `discussionPrompt(answer, conversation)` instead of
  `revisionPrompt`.
- `interruptedPrompt()`: to continue a session after a failure: "check what is already done
  and finish".
- `qualityPrompt(problems)`: to continue a session after failed validation.

### artifacts/validate.ts

`validateArtifact(projectDir, outputPath, templatePath)`: a check **without an LLM**:

- the file exists and has at least 50 characters;
- every `## …` heading of the template is present in the document;
- every such heading has some text under it (`<!-- … -->` hints do not count).

`missingTemplateSections(text, template)` is exported for `tasks.ts`, which runs the same
heading check on the body of every task file.

Returns a list of problems; an empty list means the document is accepted. The orchestrator
decides, not the agent: the agent may say "done", but the stage only ends after this check.

### artifacts/tasks.ts

The Tech Lead's output is not one document but a folder: `docs/tasks/T-001.md`,
`T-002.md`, … Each file has a frontmatter checked with zod:

```markdown
---
id: T-002
title: Plant list API
type: feature            # setup | feature | chore
depends_on: [T-001]
stories: [US-003]
---
## Goal
…
```

`validateTaskFolder(projectDir, "docs/tasks/", templatePath, maxTasks)` returns the problems:

- the folder has no `T-NNN.md` files;
- it has more than `maxTasks` files (`defaults.max_tasks` in the pipeline, passed by
  `role-node.ts`; unset = no limit): "merge them into fewer, larger tasks";
- a file has no frontmatter, invalid fields, or an `id` that does not match its file name
  (`parseTask`);
- a `## …` section of `templates/task.md` is missing or empty;
- `depends_on` names a task that does not exist;
- the dependencies have a cycle (`findDependencyCycle`, a depth-first search), reported as
  `dependency cycle: T-002 → T-003 → T-002`.

Later steps will read the same files with `parseTask` to pick the next task whose
dependencies are done.

### artifacts/review.ts

The reviewer's report starts with a frontmatter `verdict: approve | changes`.
`readReview(dir, path)` returns the verdict and the text of `## Blocking findings`
(`sectionText` from `validate.ts`), or the problems: no verdict, or `changes` with no
blocking findings.

`tasks.ts` also has `readTasks(dir)` and `nextReadyTask(tasks, done)` for the task loop.

### artifacts/frontmatter.ts

`splitFrontmatter(raw)` returns `{ frontmatter, body }` for a file that starts with a `---`
block, or `undefined` when there is none.

### errors.ts (`@batonix/core`)

The error classes the orchestrator reacts to. Each adapter maps its CLI's errors onto these
classes, so the graph treats every provider the same way:

| Class | Example | Reaction (in `role-node.ts`) |
|---|---|---|
| `RateLimit` | subscription limit used up; `code: "credits"` when usage credits are needed | pause until the window resets; for credits, pause with a hint (no reset time) |
| `AuthExpired` | `/login` needed | pause with a hint on how to log in |
| `Transient` | network, CLI crash, timeout | retry after waiting 5 / 20 / 60 s |
| `Transient` + `session_not_found` | the CLI does not remember the session | git reset to `headBefore` and a new session |
| `Fatal` | CLI missing, bad flags | the graph stops with an error |

`QualityFail` and `Exhausted` are declared for completeness but never thrown: failed
validation is handled directly in the node's loop, and exhausted attempts become
`pause(blocked)`.

`BatonixError` is the exception class with the fields `kind`, `resetsAt`, `hint`, `code`.
`formatResetTime()` turns the limit's unix reset time into `HH:MM`, with the date in front
when the reset is more than a day away (the weekly window).

### progress.ts (`@batonix/core`)

Terminal output only. What an agent run looks like:

```
◐ architect          claude/opus
    › Reading the PRD and the UX spec to map the entities
    ▸ Read docs/01-prd.md
    ▸ Write docs/04-architecture.md
    ⚠ subscription limit: allowed_warning, 82% used, resets at 08:00
    ↳ Wrote the architecture: Node CLI, SQLite, 6 components.
✔ architect          claude/opus  5m00s  docs/04-architecture.md
    Σ $2.09 · 9 turns · 31.3k out · Claude 5h 57% · Claude 7d 28%
    ⋯ working 2m10s, last activity 40s ago        ← live line while the agent runs
```

| Method | Output |
|---|---|
| `stageStart` | `◐ business-analyst   claude/opus` |
| `agentStarted` / `agentStopped` | start and stop the live line around one agent run (`runAgentOnce` in the stage runner) |
| `agentEvent` | `›` the first line of a message from the agent; `▸` a tool call, with paths inside the agent's folder shown relative to it; `⚠` a limit warning, only when its status changes; `↳` up to 3 lines of the agent's final reply |
| `stageDone` | `✔ business-analyst   claude/opus  1m23s  docs/01-prd.md` |
| `usage` | `Σ $1.32 · 7 turns · 8.4k out · Claude 5h 57% · Claude 7d 28%`: all runs of the stage (after `✔`) or of the project (after "Pipeline finished"); nothing if no usage was recorded |
| `commandStart` / `commandDone` | `⚙ test: npm test …` then `✔ test passed in 0m12s`: the orchestrator running a product command in a task stage |
| `retry` | `  ↻ business-analyst: validation failed: …` |
| `error` | `✘ …` |

The live line exists so a quiet agent (thinking, or writing a long file) does not look
stuck. In a terminal it is redrawn in place every second; every other line first wipes it
(`print`), and the next tick draws it again below. Without a terminal there is no redrawing:
a `⋯ working …` line is printed after each minute of silence instead. The product commands
run synchronously, so the live line is off while they run; `commandStart` / `commandDone`
cover that time.

Colors are used only when the output goes to a terminal (`process.stdout.isTTY`).

---

## 6. runner.ts: what drives the graph

The link between the CLI and the graph.

### inspect(project)

Opens the graph, calls `getState` and returns:

- `snapshot`: the state and `snapshot.next` (which nodes still have to run);
- `interrupt`: the payload, if the graph is stopped at `interrupt()` (gate or pause);
- `started`: whether there has been at least one checkpoint.

### drive(project, input)

First `assertRoleAgents()` (section 5, `roles/agent-check.ts`), then the main loop:

```ts
let next = input;

while (next !== undefined) {
  const succeeded = await runGraph(project, next);   // invoke until END or an interrupt
  if (!succeeded) return;                            // error printed, state saved
  next = await inputAfterStop(project);              // answer to the interrupt, or undefined
}
```

- `runGraph` opens the graph, calls `graph.invoke(input)` and closes it. On an exception it
  prints the error and "State saved. After fixing: batonix resume".
- `inputAfterStop` calls `inspect()`. No interrupt → the graph reached the end ("Pipeline
  finished"). An interrupt → `handleInterrupt()`; no answer (non-interactive mode or `[q]uit`)
  means exit with the graph waiting in SQLite, an answer becomes
  `new Command({ resume: answer })` for the next iteration.

### handleInterrupt → askGate / askDiscussion / askToWait / askBlocked

- **Gate** in a terminal: `[a]pprove [e]dit [r]eject [q]uit`. `e` opens the document in
  `$VISUAL` / `$EDITOR` / `vi`. When stdin is not a terminal (script, CI) it prints the
  `batonix approve` / `batonix reject` commands and exits.
- **Discussion** (`askDiscussion`): prints the agent's reply and the draft path. When the
  project is over its budget (`projectBudgetBreach`) it prints the budget, when it resets
  and which setting to raise, and exits without asking: the agent could not read an answer
  before the reset. Otherwise, in a terminal, a `You >` prompt where text is the answer,
  `/accept` accepts the draft, `/edit` opens it in the editor and `/quit` leaves the graph
  waiting; an empty line or an unknown command shows the commands again, and an answer is
  acknowledged at once (`acknowledge`), before the graph goes on. Without a terminal it prints
  the `batonix reply` / `batonix approve` commands and exits. Never answered automatically,
  not even under `batonix resume`.
- **Pause** `rate_limit` / `auth` (`askToWait`): under `batonix resume`
  (`autoContinue: true`) it answers `continue` right away (after `askAboutLimitResets`,
  section 7); otherwise it prints what to do (wait until the reset time, or log in) and
  exits.
- **Pause** `blocked` (`askBlocked`): under `batonix resume` it answers `retry` (fresh
  attempts); in a terminal it asks `[r]etry [a]bort [q]uit`.

Terminal questions go through `withTerminal` (opens and always closes readline) and `askKey`.

---

## 7. cli.ts: commands

`cli.ts` is the entry point of the `batonix` command
(`apps/cli/package.json` → `"bin": { "batonix": "dist/bin/cli.js" }`, the bundle of
`apps/cli/src/cli.ts`; `--version` prints `BATONIX_VERSION` from `version.ts`). The top of
the file is a table of commands (`commander`); each command points to a named handler
function defined further down
(`runIdea`, `resumeProject`, `approve`, `answerDiscussion`, `decideGate`, `abortPipeline`, `showStatus`, `showLogs`,
`showCost`, `listAllProjects`, `removeProjectFolders`, `configureSettings`, `checkSetup`).

| Command | What it calls |
|---|---|
| `batonix run <idea> [-n name] [-w folder] [--discuss]` | `readIdea()` reads the idea (a file; with `--discuss` also text, the project name then comes from its first words) → `initProject()` creates the product repo → `drive(project, { projectDir })`, a new graph run. With `--discuss` it starts with the Product Strategist. |
| `batonix reply [project] -m "…"` | Checks the graph is waiting in a discussion → `drive(project, Command({ resume: { action: "reply", message } }))`. |
| `batonix status [project]` | `inspect()` + the journal. Prints the stages (task stages as `T-003/developer`), gate decisions, how many tasks are merged and the current one, the project's usage line (`used $… · Claude 5h …%`), and where the graph is waiting. |
| `batonix approve [project]` | At a gate → `drive(project, Command({ resume: { decision: "approve" } }))`; in a discussion it accepts the draft (`{ action: "accept" }`). |
| `batonix reject [project] -m "…"` | The same with `decision: "reject"` and the comment. |
| `batonix resume [project]` | Looks at `inspect()` and picks a case (see below). |
| `batonix abort [project]` | Only for a pause or block (not a gate or discussion): `Command({ resume: { action: "abort" } })`. |
| `batonix logs <stage> [project]` | `<stage>` is a role id or a task stage (`T-003/developer`). Reads `.batonix/runs/<stage>.jsonl` (the agent CLI's raw output), has the adapter whose format it is replay it (`readLog`) and prints the sessions, tool calls, text and results. |
| `batonix cost [project]` | Reads `.batonix/usage.jsonl` and prints `costReport()`: tables by stage, by task and by model (runs, turns, input, cache read / write, output, API $), the total and the last limit windows seen. |
| `batonix list` | `listProjects()` finds every product repo in the workspace; for each, `inspect()` + `whereStoppedLine` show where it stands. |
| `batonix remove <project> [-y]` | The project is required: never the "only project" fallback of `[project]`. `removeCommand()` (`remove.ts`) lists the folders `projectFolders()` finds (the repo with its git history and `.batonix/`, and `<name>.worktrees/`), then asks for the project's name typed back; a different answer deletes nothing (exit 1), Ctrl+C / Ctrl+D / Esc cancel (exit 130). Then `removeProject()` deletes them, refusing a folder without `.batonix/`. `--yes` skips the question; without it and without a terminal the command fails. |
| `batonix configure` | Needs a terminal. `configure()` (`configure.ts`) asks, each question starting from the current settings: the workspace folder; the default agent as provider → model (the adapter's `modelOptions()`, or a typed id) → effort (only the efforts that model offers, plus "the CLI's default" unless the model id carries the effort); for each role, the default agent or its own; which gates wait for approval. A provider whose models cannot be read (agy signed out) is reported with its hint and the provider is asked again. The answers start as the current settings and live in a `Session`; the parts (`PARTS`: workspace, default agent, role agents, gates) are asked in order. Then a summary and a menu: "Save" (`saveUserConfig` writes `~/.batonix/config.yaml`, then the roles are checked as in `doctor`), "Change a part" (asks that part again, from the new answers, and shows the summary again) or "Quit without saving". Nothing is written before "Save": Ctrl+C, Ctrl+D (closed input) or Esc at any question end the prompt (`ExitPromptError`, or `AbortPromptError` through the signal `inquirerPrompter` aborts on Esc), which `prompts.ts` turns into `PromptCancelled`; `configure()` prints "Cancelled: nothing saved." and the command exits with 130. |
| `batonix doctor` | Calls `doctor()` on every adapter: CLI installed, signed in (`agy`), no API key set. Only the providers some role uses can fail the check; the others are shown as "no role uses it". Then lists every role with its agent and `checkRoleAgents()`'s verdict, which gates wait for approval, the workspace, and the settings files in the order they are laid over each other (`settingsFiles()`: default.yaml and `~/.batonix/config.yaml`, or `$BATONIX_PIPELINE` alone). |

`resume` handles four cases. Before it answers a `rate_limit` pause or a discussion,
`answerInterrupt` calls `askAboutLimitResets` (`runner.ts`, terminal only): for each window
the ledger has over its budget it prints the budget line and asks "Have you reset this limit
since? [y/N]"; a yes becomes `appendLimitReset`, so the budget no longer holds on that
reading (section 15).

```ts
// The project was created but the graph never got its first checkpoint.
if (!started) return drive(project, { projectDir: project.dir });

if (interrupt) return answerInterrupt(project, interrupt);   // gate, discussion or pause

// The process died in the middle of a node: continue from the last checkpoint.
if (snapshot.next.length > 0) return drive(project, null);

console.log("Pipeline already finished.");
```

`status` is built from small line builders (`stageLine`, `gateLine`, `tasksLine`, `whereStoppedLine`), and
`logs` asks each adapter in turn to replay the log (`readLogEvents`: the first one that
recognizes the lines wins) and turns the events into readable lines (`describeLogEvent`).

`[project]` is always optional: `resolveProject()` looks for it as a path, as a name in the
workspace and in the current folder; if the workspace has a single project, it takes that one.

`BatonixError`s are caught at the end of the file and printed as `✘ message` with exit code 1.

---

## 8. Adapters: how an agent is launched

### agent.ts (`@batonix/core`): the shared interface

The contract lives in `@batonix/core`, not next to the adapters, so `workspace` and
`orchestrator` can use its types without depending on any adapter. The implementations are
in `packages/adapters/src/<id>/<id>.ts`.

```ts
const PROVIDER_IDS = ["claude", "antigravity", "codex"] as const;

interface AgentAdapter {
  id: ProviderId;                       // one of PROVIDER_IDS
  capabilities: { resume: boolean };   // can it continue a session
  loginHint: string;                    // what to tell the human when the login expired
  doctor(): Promise<DoctorCheck[]>;
  listModels(): Promise<string[] | undefined>; // model ids, checked before a run
  modelOptions(): Promise<ModelOption[]>;       // models and efforts for `batonix configure`
  run(task: AgentTask): AsyncIterable<AgentEvent>;
  readLog(lines: string[]): AgentEvent[]; // replays a raw log, for `batonix logs`
}
```

The `agent` values of the pipeline yaml (`"<provider>/<model>"`) take their provider list
from `PROVIDER_IDS`. `listModels()` returns `undefined` when the CLI cannot list its
models (Claude) and throws when it should but cannot. The Antigravity adapter first asks
`signInProblem()` (`antigravity-account.ts`) (the free `agy usage --json`: a missing binary, or no readable quota =
not signed in, thrown as `AuthExpired` with the login hint), since a signed-out
`agy models` may still answer, and only then reads `agy models`, once per process.

`modelOptions()` lists what a human can pick, as `ModelOption`s: a `label`, the `efforts`
the model takes, `effortRequired` (the model id carries the effort, so "the CLI's default"
is no choice) and `choose(effort)`, which gives the model id and effort to store. The
effort levels come from the CLI's own `--help` (`parseEffortLevels` reads the list after
`--effort`; `KNOWN_EFFORT_LEVELS` when it names none). Claude Code cannot list its models,
so its options are the aliases `fable`, `opus`, `sonnet`, `haiku`, each with every effort
as a flag. `agy models` lists one id per model and effort; `groupModelsByEffort` makes one
option per model (`gemini-4-neon` with `low … xhigh`) whose `choose` puts the effort back
into the id.

`run()` receives an `AgentTask` (folder, task, role instructions, model, effort, tools, timeout,
session id, `resume`, extra readable folders) and yields a stream of **normalized events**:
`session`, `tool`, `text`, `rate_limit`, `done`, `error`. The role node knows only these
events and does not know which CLI is underneath. `rate_limit` carries the limit `windows`
(`claude_five_hour`, `claude_seven_day`: share used and reset time), and `overage` when extra usage pays
for the requests, so a `rejected` status throttles nothing; `done` and `error` carry the run's
`usage` (`AgentUsage`: tokens and API-equivalent `$` per model, turns, time, the last limit
windows), **for this run only**, not for the whole session it continued. `readableDirs` are
the folders outside `cwd` the agent may read (`--add-dir <dir>` for Claude, a
`read_file(<dir>)` rule for `agy`): a task stage works in a worktree but reads the templates
in the product's `.batonix/`.

`AgentTask.sessionId` is the id to resume. Claude takes it up front; `agy` picks its own
conversation id, which its `session` event reports. Either way the stage runner stores the
id of the first `session` event in the journal (`markSessionStarted`) and passes it back
with `resume: true`.

### cli-adapter.ts: what every CLI adapter shares

Both adapters extend `CliAdapter`, so they have the same parts and differ only where their
CLIs differ. An adapter gives:

- `buildArgs(task)`: the command line;
- `newStream(model?)`: a fresh `AgentStream` that reads one run's stream-json lines:
  `read(record)` turns a line into normalized events, `isResult(record)` says whether the
  line is the run's final result, `result(limits)` gives that result as a `RunResult`
  (`ok`, the reply or what went wrong, the run's `usage`, and `errorCodes`: the failure's
  machine-readable causes, such as Claude's `api_error_status` / `api_error_code`), and
  `rateLimit` holds the last rate-limit event when the CLI sends them;
- `failurePatterns`: which error texts and codes mean missing usage credits (optional), a
  used-up limit, an expired login, an unknown session or bad launch options;
- `limitsAfterRun()` when the limit windows must be asked for after the run (`agy`);
  otherwise the windows of the stream's last rate-limit event are used (Claude);
- `doctor()`, `listModels()` and `modelOptions()`.

`run()` is the same for all of them:

1. Starts the CLI with `spawnAgent` (an environment without API keys), and sets up
   `waitForExit`, `collectStderr` and `killAfter` (the timeout) from `process.ts`.
2. `readJsonLines` appends every stdout line to `.batonix/runs/<role>.jsonl`, and the
   stream turns each JSON line into events, which are yielded as they come.
3. After exit the limit windows are read (`limitsAfterRun()` or the stream's last
   rate-limit event).
4. `finalEvent` turns what is known into exactly one last event: spawn failure → `Fatal`
   (`<cli> CLI not found` for a missing binary), timeout → `Transient(timeout)`, an `ok`
   result with exit code 0 → `done` with the reply, anything else → `classifyCliFailure()`
   over the result's text, its `errorCodes` and stderr: `credits` → `RateLimit` with
   `code: "credits"`, a hint and no reset time; a **live** rejection (a `rejected`
   rate-limit event whose `resetsAt` is still ahead and that extra usage does not pay for,
   `overage`) or the `rateLimit` pattern → `RateLimit` (reset at the live rejection's
   `resetsAt`, else at the earliest used-up window). An old rejection or an
   `allowed_warning` says nothing about this failure. `login` → `AuthExpired` with the
   adapter's `loginHint`; `sessionNotFound` →
   `Transient(session_not_found)`; `badOptions` → `Fatal`; the rest → `Transient`. Both
   `done` and `error` carry the result's `usage`.

`readLog()` replays a stage log through a fresh stream: each line's events, and for each
result line a `done` or `error`. Lines in another adapter's format yield nothing, which is
how `batonix logs` finds the adapter that wrote a log.

Agent CLIs also speak ACP (Agent Client Protocol: `agy acp`; Claude Code only through the
separate Agent SDK based `claude-agent-acp`), but ACP does not carry what Batonix relies on
(per-run tokens, limit windows, a session id chosen up front), so adapters run the CLIs'
own headless modes. An ACP-based adapter would be a second base class next to `CliAdapter`
with the same `AgentStream`.

### process.ts: process plumbing

`spawnAgent` (stdin closed, `childEnv()`), `waitForExit`, `collectStderr`, `killAfter` (the
timeout, `SIGTERM`), `readJsonLines` (stdout line by line, every line appended raw to the
stage log, JSON records yielded), `parseJsonLine`, `asRecord`, `errorEvent`,
`timeoutError`, `spawnFailure` (missing binary → `Fatal`) and `lastLines` (the short error
text).

### claude.ts: the Claude Code implementation

`buildArgs()` builds the command:

```
claude -p "<task>"
  --output-format stream-json --verbose     # line-by-line JSON events
  --append-system-prompt "<role instructions>"
  --permission-mode dontAsk                 # anything not allowed is denied, no prompts
  --model opus
  --effort high                             # if the role has an effort
  --tools Read,Write,Edit,Glob,Grep         # which tools the agent can see at all
  --allowedTools Read,Write,Edit,Glob,Grep  # which ones run without a permission prompt
  --session-id <uuid>   or   --resume <uuid>
```

`--session-id` lets us **choose the session id up front**, so resuming does not depend on
parsing anything from the output: the id is already in the journal.

`ClaudeStream` reads the lines with `parseClaudeEvent()` (`system/init` → `session`,
`tool_use` → `tool`, `text` → `text`, `rate_limit_event` → `rate_limit` with its `windows`, each renamed with the provider in front: `five_hour` → `claude_five_hour`)
and keeps the final `result` line and the last rate-limit event. Its `result()` is `ok`
for `subtype: "success"` without `is_error`; the usage is the per-model tokens and `$`
from the result's `model_usage_since_last_result` (this run only; the result's
`total_cost_usd` and `modelUsage` are session totals that grow with every `--resume`, used
only when the per-run field is missing), `num_turns`, `duration_ms`, and the windows of the
last rate-limit event. A `rate_limit_event` with `isUsingOverage` is marked `overage`. A
failed result hands on `api_error_status`, `api_error_code` and `api_error` (CLI 2.1.289
and later) as `errorCodes`. `CLAUDE_FAILURE_PATTERNS` holds Claude's error texts and codes:
credits ("Credit balance is too low", `credits_required`, `model_requires_usage_credits`,
`billing_error`), used-up windows ("You've hit your … limit", "usage limit", "out of extra
usage"), login (`/login`, "Login expired", "Authentication required", 401), `No
conversation found`, unknown options or model. The pattern has no bare 429 or "rate
limit": Claude retries a short-lived 429 up to 10 times itself, so a 429 it gives up on is
`Transient`, and only a live rejection or a "hit your limit" message pauses the run.

### antigravity.ts: the Antigravity CLI implementation

The Antigravity CLI (`agy`, formerly the Gemini CLI) runs on the Google account login.
`BATONIX_ANTIGRAVITY_BIN` replaces the `agy` binary. `buildArgs()` builds the command:

```
agy --print "<role instructions>\n\n---\n\n<task>"   # resumed runs send only the task
  --output-format stream-json      # init, step_update and result events, one per line
  --mode accept-edits              # workspace edits go through, anything else that asks is denied
  --disable-slash-commands         # a prompt is never read as /command or skill
  --settings '{"permissions":{"allow":[…],"deny":[…]}}'   # for this run only, never saved
  --model gemini-4-neon-high       # if the role sets one (`agy models` lists the ids)
  --effort high                    # if the role sets one apart from the model id
  --conversation <id>              # only when resuming
```

`promptText` puts the role instructions first in a new conversation, since `agy` has no
system-prompt flag. `permissionRules` translates the role's Claude-style `allowed_tools`:
reading and searching the workspace needs no rule; without `Write`/`Edit` it denies
`write_file(*)`, without any `Bash` entry `command(*)`, without `WebFetch`/`WebSearch`
`read_url(*)`. `Bash` allows `command(*)`, a pattern such as `Bash(git diff:*)` the prefix
rule `command(git diff)`; any other command would need an approval a headless run cannot
get, so `agy` denies it. Each `readableDirs` entry becomes `read_file(<dir>)`. An empty
tool list sets no limits, as with Claude.

`AntigravityStream` reads the JSON lines: `init` → `session` (the conversation id and
model), the first `step_update` of a `tool` step → `tool` (`tool_name`, and the path or
command from `tool_info.parameters`), the `text_delta`s of an `agent_response` step are
joined and reported as one `text` once the step is done. The `result` event is kept. Its
`result()` is `ok` for `status: "SUCCESS"` without a `finished_reason` (otherwise the
reason and error are the failure text); the usage is input, output plus
thinking tokens and cache reads under the model of the `init` event (or the task's model),
`num_turns`, `duration_seconds`, and the quota windows. `agy` reports no price, so
`costUsd` is 0.

After a run `limitsAfterRun()` calls `readQuota` (`antigravity-account.ts`): `agy usage
--json` answers without an agent turn and spends no quota. agy splits the quota into model groups, each with a 5-hour and a
weekly bucket: `gemini-5h`, `gemini-weekly` for Gemini models, `3p-5h`, `3p-weekly`
("third-party": Claude and GPT inside agy). `parseQuota` turns each bucket into a limit
window named like Claude's with the provider and group in front:
`antigravity_gemini_five_hour`, `antigravity_gemini_seven_day`,
`antigravity_other_five_hour`, `antigravity_other_seven_day`, with
`utilization = 1 − remaining_fraction`. The prefix keeps them apart from Claude's own
`claude_five_hour` / `claude_seven_day`; a bucket agy adds later keeps its id
(`antigravity_<id>`).

`AGY_FAILURE_PATTERNS` matches the result's error and stderr (where `agy` writes an
`AGY_ERROR: {…}` line): `usage limit reached`, `RESOURCE_EXHAUSTED`, 429 … → `RateLimit`,
reset at the earliest used-up quota window; `conversation "<id>" not found` →
`Transient(session_not_found)`; unknown flags or model → `Fatal`.

### registry.ts

`{ claude: new ClaudeAdapter(), antigravity: new AntigravityAdapter() }`.
`getAdapter("codex")` currently throws `Fatal` "provider is not connected yet".

### child-env.ts (`@batonix/core`)

Used by the adapters and by `workspace/product-commands.ts`: every child process Batonix
starts gets this environment. `childEnv()` removes `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`,
`GEMINI_API_KEY`, `GOOGLE_API_KEY` and similar. If such a key were in
the environment, the CLI would switch from the subscription to pay-per-use API billing; we
never allow that.

---

## 9. workspace/: product repo, git, journal

### project.ts

- `readIdea(arg, { discuss })` returns an `IdeaSource` (`text`, `defaultName`): an existing
  file gives its text and file name; otherwise, with `discuss`, the argument is the idea
  itself and its first words name the project; otherwise `Fatal` "idea file not found".
- `initProject(idea, { name, workspace, discuss })` creates the product repo in named steps:
  `assertNoProjectYet`, `createFolders` (+ `git init`), `writeIdeaAndRules`
  (the idea into `IDEA_FILE` = `docs/00-idea.md`, or with `discuss` into `RAW_IDEA_FILE` =
  `docs/00-idea-raw.md`, leaving `docs/00-idea.md` to the Product Strategist; `AGENTS.md` +
  the `CLAUDE.md` link, `.gitignore` with `.batonix/`),
  `copyArtifactTemplates` (into `.batonix/templates/`), then the first commit.
- `resolveProject(arg)` finds a project from the CLI argument: a path or a name in the
  workspace; without an argument, the current folder or the only project in the workspace.
- `listProjects()` returns every folder in the workspace that has a `.batonix/` folder.
- `Project` holds the paths: `dir`, `batonixDir` (`.batonix`), `dbPath` (`checkpoints.db`),
  `threadId`.

### git.ts

- `commitAll(dir, message, author)`: `git add -A` + commit. The author is
  `batonix/<role>`, so `git log` shows which agent did what.
- `headSha()`: the current commit (saved as `headBefore` before a stage).
- `resetTo(dir, sha)`: `git reset --hard` + `git clean -fd`, rolls back a stage's unfinished
  work.
- `currentBranch`, `branchExists`, `isMerged(dir, branch, into)`.
- `changedSince(dir, sha)`: files changed since a commit, including uncommitted and new
  ones; `changedBetween(dir, from, to)`: files that differ between two commits. The task
  stages use them to see what an agent touched.

### worktree.ts

- `openTaskWorktree(project, taskId)` creates `<workspace>/<name>.worktrees/T-003` on a new
  branch `task/T-003` from the product repo's current branch, or returns it if it already
  exists. The worktrees live next to the product repo, not inside it, so the product's own
  tools never see them.
- `mergeTaskBranch(project, branch, title)` commits any human edits in the product repo,
  skips a branch that is already merged, and merges with `--no-ff`. A conflict aborts the
  merge and throws a `Fatal` error that says how to finish by hand.
- `removeTaskWorktree(project, dir)`.

### product-commands.ts

`batonix.yaml` in the product root is the contract between Batonix and the product:

```yaml
install: npm ci          # optional
check: npm run check     # lint and type checks
test: npm test           # all tests, once, no watch mode
```

The setup task (T-001) creates it. `readProductCommands(dir)` parses it with zod;
`runProductCommand(dir, command)` runs one through `sh -c` with `CI=true`, without API keys
and with the `command_timeout_minutes` limit, and returns `ok` plus the last 40 lines of
output; `commandProblem` turns a failure into a problem for the agent.

### journal.ts

The file `.batonix/journal.json`, one entry per stage, keyed by the role id or, inside the
task loop, by `T-003/developer`. `stageLogFile(project, key)` gives the stage's raw log,
`.batonix/runs/<key>.jsonl` with `/` turned into `-`:

```json
{
  "business-analyst": {
    "status": "running",
    "sessionId": "00d967fa-…",
    "sessionStarted": true,
    "headBefore": "094b18b…",
    "attempt": 1,
    "transientRetries": 0,
    "updatedAt": "2026-12-05T…"
  }
}
```

Why it is needed when LangGraph already has checkpoints: see section 11.

### usage.ts

The usage ledger `.batonix/usage.jsonl`: `appendUsage` writes one `UsageRecord` per agent
run that reported its usage (the stage key, provider, session id, run mode, `ok`, plus the
`AgentUsage` fields); `readUsage` reads them back. It is append-only, so a crash loses
nothing. The helpers sum it up: `totalUsage`, `totalsBy(records, groupOf)` (by stage, or by
task with `taskOf`), `totalsByModel`, and `latestLimits` (the last reported state of each
limit window). `appendLimitReset(project, window)` writes a line that is no run (mode and
stage `LIMIT_RESET`, no models): the window at 0 with no reset time. `latestLimits` takes it
as the window's latest state until a run reports the window again; `totalUsage` and
`totalsBy` skip it (`isAgentRun`). See section 15.

---

## 10. End-to-end: `batonix run`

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

---

## 11. Failures and resume

Why there are two levels:

- **LangGraph saves a checkpoint only between nodes.** The BA node runs for several minutes.
  If the process is killed in the middle of it, SQLite holds the state "before BA", and the
  graph runs BA again.
- To **avoid starting from scratch** (and wasting the subscription limit), the node writes the
  journal **while** it works: which agent session, whether it has been created yet, where git
  was before the stage started.

| What happened | What was saved | `batonix resume` does |
|---|---|---|
| Process killed in the middle of BA | checkpoint "before BA", journal `running` + `sessionId` | `drive(null)` → the BA node sees `running` → `claude --resume <same id>` with the task "you were interrupted, finish the job" |
| The CLI does not remember the session | journal | git reset to `headBefore`, new session, task from scratch |
| Subscription limit | checkpoint at `await_human` with `rate_limit` | answers `continue` → BA → continues the same session |
| Login expired | the same with `auth` | after `/login`, the same |
| 3 failed validations | `await_human` with `blocked` and the problem list | answers `retry` → attempts reset → BA continues the session with those problems |
| `Fatal` (CLI missing, broken config) | checkpoint before the node | after the fix, `drive(null)` runs the node again |
| Waiting at a gate | checkpoint at `interrupt()` | shows the gate again |
| Process killed in the middle of a task stage | checkpoint before it, `currentTask` in the state, journal `T-003/<role>` `running` | the same as for BA: the node reruns in the same worktree and continues the same session |
| Developer's checks keep failing | `await_human` with `blocked`, the command output as problems, the worktree path | fix by hand in the worktree or answer `retry` |
| Reviewer sent the task back `review_rounds` times | `blocked` pause on the developer with the findings | `retry` → one more developer round with the findings |
| A limit window past the `budget` threshold | nothing new: the stage pauses before it starts, `rate_limit` pause with the window's reset time | answers `continue` → the stage checks the budget again: still over and not reset → pauses again; after the reset → runs |
| Merge conflict | `Fatal` from `mergeTaskBranch`, checkpoint before `merge_task` | merge by hand, commit, then `batonix resume` reruns `merge_task`, which skips the merged branch |

---

## 12. What is on disk

Product repo (`~/batonix-workspace/<name>/`):

```
docs/00-idea.md            the idea: the original, or with --discuss the Product Strategist's
                           draft the human accepted (no agent changes it after that)
docs/00-idea-raw.md        only with --discuss: the human's own first words
docs/01-prd.md             the PRD from the BA
docs/02-ux-spec.md         the UX spec from the Designer
docs/03-data-model.md      the data model from the Data Analyst
docs/04-architecture.md    the architecture from the Architect (key decisions inline)
docs/tasks/T-NNN.md        one file per task from the Tech Lead
docs/reports/review-T-NNN.md   the reviewer's report for each task
batonix.yaml                 the product's install / check / test commands (from T-001)
src/, tests/, …            the product code, merged task by task
AGENTS.md                  shared rules for all agents (layer 1)
CLAUDE.md -> AGENTS.md     so Claude Code reads them automatically
.gitignore                 ignores .batonix/
.batonix/                    Batonix state, not in git
  checkpoints.db           SQLite: the graph state (LangGraph)
  journal.json             stage journal (resume in the middle of a stage)
  usage.jsonl              usage ledger: tokens, API $ and limits per agent run (batonix cost)
  templates/*.md           document templates (layer 3)
  runs/<stage>.jsonl       the agent CLI's raw output, for batonix logs (T-003-developer.jsonl …)
```

Next to it, `<name>.worktrees/T-NNN/` holds the worktree of the task in progress (removed
after the merge), and git keeps a `task/T-NNN` branch per task.

There is no central database: every project keeps its own state in its own `.batonix/`
folder. `batonix list` finds projects by scanning the workspace for folders that have one.

Cleaning up:

| Goal | What to delete |
|---|---|
| Remove a project completely | `batonix remove <name>`: deletes the product repo folder (`~/batonix-workspace/<name>`) and `<name>.worktrees/` next to it |
| Run a project's pipeline again from the start, keeping the git history | `.batonix/checkpoints.db` and `.batonix/journal.json`; the next `batonix resume` starts from the first stage |
| Free space from old agent logs | `.batonix/runs/*.jsonl` |

The user's own settings, from `batonix configure` or written by hand, are in
`~/.batonix/config.yaml` (`$BATONIX_CONFIG`): only what differs from default.yaml.

Batonix repo:

```
AGENTS.md                  coding rules for agents working on Batonix itself
CLAUDE.md, GEMINI.md       symlinks to AGENTS.md
apps/cli/                  the batonix command and npm package (src/, tests/, examples/, scripts/)
packages/<name>/           one internal package each: src/, tests/, package.json (section 2)
packages/assets/
  roles/<id>.md            one role each: frontmatter + instructions (layer 2)
  templates/AGENTS.md      copied into every product repo
  templates/*.md           idea, prd, ux-spec, data-model, architecture, task, review
  pipelines/default.yaml   workspace, limits, gates, budget, the agent of every role
package.json, pnpm-workspace.yaml, turbo.json, biome.json   the workspace (section 16)
```

---

## 13. How to add a new stage

Using a Security stage after the task loop as an example:

1. `packages/assets/roles/security.md`: frontmatter (`inputs: [docs/04-architecture.md]`,
   `outputs: [docs/reports/security-report.md]`, `template: security-report.md`, model,
   tools) + instructions.
2. `packages/assets/templates/security-report.md`: the `## …` headings the validator will require.
3. `packages/core/src/role-ids.ts`: add `"security"` to `ROLE_IDS`.
4. `packages/orchestrator/src/graph/graph.ts`:
   - add `"security"` (and a gate, if any) to `NODE_NAMES`;
   - `.addNode("security", makeRoleNode("security", END))`;
   - `addConditionalEdges("security", route, DESTINATIONS)`.
5. `pick-task-node.ts`: `finishTaskLoop` returns `next: "security"` instead of `END`.
6. A new gate also needs a line in `packages/assets/pipelines/default.yaml` → `gates:`.

A document stage needs no new code beyond the graph: `makeRoleNode` builds it from the role
file. A stage with its own checks (like the task stages) builds a `Stage` with its own
`validate` and `finish` and hands it to `runStage`. The CLI, runner, adapters and journal do
not need to change.

---

## 14. Testing without a subscription

A real `batonix run` spends many agent runs. To test the orchestrator itself, the
end-to-end tests replace the agent CLI:

- `BATONIX_CLAUDE_BIN` tells `ClaudeAdapter` which binary to start. The tests point it at
  `packages/fake-agent/src/fake-claude.ts` (exported as `FAKE_CLAUDE_BIN` by
  `@batonix/fake-agent`), an executable script that accepts the same arguments as
  `claude -p`.
- The fake finds the role from the `# Role: …` line of `--append-system-prompt`, writes a
  canned result into its working directory (filled templates, the Product Strategist's
  draft and a reply with a question, two tasks: a setup task and a
  feature, a shell-script "test", the implementation, a review), and prints stream-json
  events like claude does.
- It logs every call to `$FAKE_CLAUDE_STATE/calls.jsonl` (role, folder, prompt, session id,
  `--resume` or not, `--model`, `--effort`), so a test can check what each agent was asked
  and on which model and effort. `--help` prints the `--effort` lines of `claude --help`,
  which `modelOptions()` reads when a role has an effort.
- `FAKE_CLAUDE_SCENARIO` turns on misbehaviours, each happening once: `review-changes`
  (the first review asks for changes), `developer-incomplete` (the first feature is not
  implemented, so its test fails), `architect-rate-limit` (the Architect hits a limit),
  `designer-credits` (the Designer fails with "Credit balance is too low"),
  `business-analyst-over-budget` / `product-strategist-over-budget` (that role reports the
  5-hour window 95% used),
  `tech-lead-too-many-tasks` (the Tech Lead writes a third task; its retry removes it).
- Every successful run reports the same usage (0.25 API-$, 3 turns, 100 output tokens) and
  limit windows (Claude 5h 10%, Claude 7d 20%), so tests can count.

The fake stands in for `claude` only. The Antigravity adapter is covered by
`packages/adapters/tests/antigravity-adapter.test.ts`, which replays the events of a
recorded real `agy` run and checks the command line, the permission rules, the quota
windows and the failure classes. The shared `CliAdapter.run()` (log file, timeout, missing
binary, exit code, failure classes, `readLog`) is covered by
`packages/adapters/tests/cli-adapter.test.ts` with a small test stream and a shell script
standing in for the CLI.
`batonix configure` is covered by `apps/cli/tests/configure.test.ts`: a scripted
`Prompter` answers the questions against mocked adapters, and the test reads back the
`config.yaml` it wrote (`$BATONIX_CONFIG` in a temp folder).

`apps/cli/tests/pipeline.test.ts` runs the real graph, runner, SQLite, git and worktrees with it:

| Scenario | What it proves |
|---|---|
| happy path | the stages run in order, both tasks are merged, the worktree is removed |
| idea discussion | `--discuss` starts with the Product Strategist and stops with its reply; an answer continues the **same** session with the answer in the prompt; accepting runs the BA and the rest |
| `review-changes` | the reviewer's findings reach the **same** developer session (`--resume`, revision prompt) |
| `developer-incomplete` | a failed `test` command comes back to the developer as a validation problem |
| `architect-rate-limit` | the graph pauses with `rate_limit` and finishes after `continue` |
| `designer-credits` | missing usage credits pause the graph with a hint instead of a reset time |
| usage ledger | every agent run is one line in `usage.jsonl`, in stage order, with the right totals |
| `business-analyst-over-budget` | the next stage does not start: a `rate_limit` pause that names the budget |
| `product-strategist-over-budget` | over the budget the idea discussion prints the budget and takes no answer |
| pipeline brief | the `brief` of the pipeline is in the prompt of every new session |
| `tech-lead-too-many-tasks` | more tasks than `max_tasks` send the Tech Lead back (same session, quality prompt) |

The test pipeline sets `max_tasks: 2` and a `brief`, the guards a smoke run relies on, and
`transient_retries: 0`, so a crashing fake fails the test at once
instead of waiting through the backoff. The whole file runs in a few seconds.

To run the flow by hand with the fake, `pnpm fake` calls `apps/cli/scripts/fake.sh`.
It sets `BATONIX_CLAUDE_BIN`, a separate workspace (`$TMPDIR/batonix-fake-ws` unless
`BATONIX_WORKSPACE` is set), `FAKE_CLAUDE_STATE` inside it, and `BATONIX_PIPELINE` to
`apps/cli/scripts/fake.yaml`: the default settings with `defaults.agent: claude/sonnet`
and no role agents, so every role runs on the fake `claude` (there is no fake `agy`). The
end-to-end tests write their own pipeline the same way. `apps/cli/tests/pipelines.test.ts`
checks every pipeline in the repo: each gives every role an agent, the default one runs
the Reviewer on Gemini, smoke stays on cheap models, fake stays on Claude. Without arguments, or with an
idea file, it starts a new project `fake-HHMMSS` with fresh scenario markers; any other
arguments are passed to `batonix` with the same environment (`pnpm fake approve
fake-134501`). Relative paths in the arguments are read from the folder `pnpm` was called
in. `FAKE_CLAUDE_SCENARIO` works here too.

### Smoke run: real agents, cheap and small

To see the real agents go through the whole pipeline without spending much,
`pnpm smoke` (`apps/cli/scripts/smoke.sh`) runs `apps/cli/examples/smoke-idea.md` (an HTTP
service with one endpoint, `GET /greet?name=…`) with `BATONIX_PIPELINE` set to
`packages/assets/pipelines/smoke.yaml`:

- `defaults.agent: claude/haiku` for every role (give one `{ agent: claude/sonnet }` there
  if haiku cannot finish it), except the Reviewer on `antigravity/gemini-4-neon-low`, as
  in the default pipeline but cheaper;
- no gates, `max_attempts: 2`, `transient_retries: 1`, `review_rounds: 1`, short timeouts;
- its own workspace, `~/batonix-smoke-ws`;
- guards against agents growing the idea: the idea itself lists hard limits; `brief` repeats
  "smallest thing, nothing more" in every stage's prompt (the Architect and Tech Lead never
  read the idea); `max_tasks: 2` makes more tasks a validation failure.

After the run the script prints `batonix status` and `batonix cost` and exits non-zero if
the pipeline did not finish. Other arguments go to `batonix` with the same settings
(`pnpm smoke resume smoke-134501`). It spends the subscription, so the tests never
run it; `packages/orchestrator/tests/roles.test.ts` only checks that `smoke.yaml` is valid.

---

## 15. Usage, cost and the budget

**Where the numbers come from.** The model calls happen inside the agent CLI, not in our
process, so tracing libraries that wrap an SDK client (LangSmith, Langtrace, Langfuse's SDK
wrappers) cannot see them. Claude Code reports them itself: the final `result` line has the
tokens and API-equivalent cost per model, and `rate_limit_event` has the subscription's
limit windows. The Antigravity CLI's `result` event has the tokens but no price (`$` stays
0), and its windows come from `agy usage --json` after each run. The adapter turns them
into `AgentUsage` (section 8).

**What the dollars mean.** On a subscription nothing is billed per token: `$` is what the
same work would cost at API prices, a measure of its size. The real budget is the limit
windows: the share of the 5-hour and the 7-day window used.

**The ledger.** `recordUsage` in the stage runner appends one line per agent run to
`.batonix/usage.jsonl`:

```json
{"at":"2026-12-06T10:00:00.000Z","stage":"T-001/qa","provider":"claude","sessionId":"32370f1f-…",
 "mode":"quality","ok":true,"turns":2,"durationMs":7850,
 "models":{"claude-sonnet-5-5":{"inputTokens":4,"outputTokens":716,"cacheReadTokens":236992,
 "cacheWriteTokens":349026,"costUsd":1.43}},
 "limits":{"claude_five_hour":{"utilization":0.57,"resetsAt":1796513400},"claude_seven_day":{…}}}
```

Failed runs that still reported usage (a rate limit, a crash after the result) are recorded
with `ok: false`. A run that died before its `result` line has no usage and no line.

**Where it is shown.** `Σ` under each stage's `✔` (all runs of that stage), `Σ` after
"Pipeline finished" (the whole project), a `used` line in `batonix status`, and the tables
of `batonix cost`.

**The budget.** `budget` in `pipelines/default.yaml` maps a limit window to a share (0..1):

```yaml
budget:
  claude_five_hour: 0.9               # Claude
  claude_seven_day: 0.8
  antigravity_gemini_five_hour: 0.9   # Antigravity CLI, Gemini models
  antigravity_gemini_seven_day: 0.8
  antigravity_other_five_hour: 0.9    # Antigravity CLI, Claude and GPT models
  antigravity_other_seven_day: 0.8
```

The names are matched as strings: the adapters produce them, `budget` lists them, and
`windowLabel` in `budget.ts` shows them short (`5h`, `agy Gemini 5h`, `agy Claude/GPT 7d`).
Tests keep the three in step: every window `parseQuota` builds has a threshold in the
default budget, and every window there has a label.

`pauseIfOverBudget` runs at the start of every stage. `projectBudgetBreach()` takes the
last windows from the ledger (`latestLimits`) and asks `budgetBreach()` for the first window
past its threshold that has not reset yet. If there is one, the stage pauses as
`rate_limit` with that window's reset time (`budgetMessage`), so the runner says "Wait
until …" and `batonix resume` continues. The idea discussion asks the same before it takes
an answer (section 6), so a human never types an answer that would only wait. A
window that already reset, or never said when it resets, never holds the pipeline. The
windows are the subscription's, shared with everything else you run on it, but the ledger
only knows what this project's agents last saw. `1` turns a threshold off.

A limit reset before its time (by the human, a new plan, extra usage) is not in the ledger:
no run reports windows while the budget holds the stages. So `batonix resume` asks in the
terminal whether each window over the budget was reset (`askAboutLimitResets`), and a yes
adds a limit-reset line to the ledger (`appendLimitReset`): the window reads 0% until the
next run reports its real state. If it was not really reset, that run hits the CLI's own
limit, which pauses as `rate_limit` again. The pause hints say so ("Reset the limit
already? batonix resume asks about it.").

**Later.** The ledger is Batonix's own record; an optional exporter to a self-hosted
Langfuse (a trace per run, a span per stage or task, a generation per agent run with its
tokens and `$`) can be built on top of it.

---

## 16. The monorepo: packages, Turborepo, the build

**pnpm workspaces.** `pnpm install` at the root installs every package and writes one
`pnpm-lock.yaml`. A package that uses another writes `"@batonix/core": "workspace:*"`, and
pnpm links the folder in place of a download. Every package declares the dependencies it
imports itself (pnpm's strict `node_modules` fails on a missing one); their versions come
from the `catalog` in `pnpm-workspace.yaml` (`"zod": "catalog:"`), so the whole repo uses one
version of each.

**Just-in-time packages.** The internal packages have no build: `exports` in their
`package.json` points at `.ts` files, and Node 24 strips the types when it runs them.
pnpm's links resolve to `packages/*/src`, outside `node_modules`, where Node allows type
stripping. TypeScript type-checks a package together with the sources of the packages it
imports.

**Turborepo tasks** (`turbo.json`). The root scripts only start them:

| Task | Runs | Depends on | Cached |
|---|---|---|---|
| `typecheck` | `tsc --noEmit` in each package | `^transit` | yes |
| `test` | `vitest run` in each package | `^transit` | yes |
| `build` | `tsdown` in `apps/cli` only | `^build` | `dist/**` |
| `//#biome:check` | `biome ci .` at the root | — | yes |
| `//#biome:fix` | `biome check --write .` at the root | — | no |

`transit` is a task no package defines: depending on `^transit` makes `typecheck` and `test`
run in parallel in every package, yet still miss the cache when the sources of a package
they import change. Biome is fast and checks the whole repo at once, so it runs as a root
task (`//#…`) instead of once per package. The tasks run in strict env mode: only the
variables in `globalPassThroughEnv` (git's author and committer, for the tests' commits)
reach them, so a `BATONIX_*` variable from the developer's shell cannot change a test.

**Boundaries.** Each package has a tag in its own `turbo.json`; `boundaries` in the root
`turbo.json` says which tags a package may depend on, including transitively: `core` only on
`assets`, `adapters` only on `core` (and so `assets`), `workspace` on `core` and `assets`,
`orchestrator` on all four, and only the `app` (`batonix`) may use `fake-agent`. `turbo
boundaries` also fails on an import of a package the importer does not declare and on a
relative import that leaves its package. CI runs it.

**The published package.** Only `apps/cli` (`batonix`) is published. Its `build` bundles
`src/cli.ts` with every `@batonix/*` package into one `dist/bin/cli.js` (tsdown,
`deps.alwaysBundle`); the npm dependencies (`@langchain/*`, `commander`, `yaml`, `zod`) stay
imports and are listed in its `dependencies`. The internal packages are `devDependencies`,
so the published `package.json` needs nothing that is not on npm. tsdown's `copy` puts
`roles/`, `templates/` and `pipelines/` from `@batonix/assets` into `dist/`, so all build
output is in one folder that git ignores. The version is imported from `package.json`, and
the bundler inlines it.

npm takes `README.md` and `LICENSE` only from the package root, so `prepack` copies the
repo's two files into `apps/cli/` and `postpack` removes them: they exist there only while
`pnpm pack` or `pnpm publish` runs. The tarball holds `dist/` (`bin/cli.js`, `roles/`,
`templates/`, `pipelines/`), `examples/`, `README.md`, `LICENSE` and `package.json`.

`ASSETS_ROOT` is one folder up from the file that defines it. From the sources that is
`packages/assets` (the code is in `src/index.ts`); in the bundle the code runs from
`dist/bin/cli.js`, so it is `dist/`, where the build copied the same three folders. One
rule, no check at run time.

**CI** (`.github/workflows/ci.yml`): pnpm from `packageManager`, `pnpm install
--frozen-lockfile`, `turbo boundaries`, `turbo run //#biome:check typecheck test build`, then
`pnpm --filter batonix pack --dry-run`. `.turbo/cache` is kept between runs with
`actions/cache`, so a push that changes one package checks only that package and the ones
that use it.
