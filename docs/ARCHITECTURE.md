# How the factory works (state: step 2)

This document describes how the code works **today**:

```
idea → Business Analyst (PRD) → GATE prd
     → Designer (UX spec) → Data Analyst (data model) → Architect (architecture) → GATE arch
     → Tech Lead (task files with dependencies) → GATE tasks (off by default) → end
```

At each gate a human approves the result or sends it back for rework. QA, developers,
review and security will be added in the same places described below.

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
10. [End-to-end: `factory run`](#10-end-to-end-factory-run)
11. [Failures and resume](#11-failures-and-resume)
12. [What is on disk](#12-what-is-on-disk)
13. [How to add a new stage](#13-how-to-add-a-new-stage)

---

## 1. The big picture

There are **two repositories**:

- **The factory repo** (this one). It holds the orchestrator code, the role descriptions
  (`roles/`), the document templates (`templates/`) and the settings
  (`pipelines/default.yaml`).
- **A product repo**. Created by `factory run` in `~/Home/github/factory-workspace/<name>`, one per idea.
  Agents write documents and code there, and the factory keeps its own state in the
  `.factory/` folder.

Layers, top to bottom:

```
 You in a terminal
      │  factory run / approve / reject / resume / status …
      ▼
 src/cli.ts ─────────────── parses the command, finds the project
      │
      ▼
 src/runner.ts ──────────── runs the graph, answers stops (gate / pause)
      │
      ▼
 src/orchestrator/graph/ ─── the LangGraph graph: which nodes, where to go next
      │
      ▼
 src/orchestrator/nodes/ ─── what each node does (role-node, gate-node, pause-node)
      │
      ▼
 src/adapters/claude.ts ─── starts `claude -p …` as a child process
      │
      ▼
 Claude Code (on a subscription) writes files in the product repo
```

The main idea: **the graph sets the order of work**, **what an agent does** is described in
`roles/<id>.md`, and **how to launch a particular CLI** is known only to its adapter. These
three things do not mix.

---

## 2. File map

| File | Responsible for |
|---|---|
| `src/cli.ts` | Entry point of the `factory` command. Defines the commands (commander) and calls `runner.ts`. |
| `src/runner.ts` | Runs the graph (`drive`), reads its state (`inspect`), asks the human at a gate or pause. |
| `src/config.ts` | Reads `pipelines/default.yaml`: workspace folder, limits, gates, per-role overrides. |
| `src/orchestrator/graph/state.ts` | The graph state (what the graph remembers between steps) and the types for stops. |
| `src/orchestrator/graph/graph.ts` | The graph itself: nodes, transitions, SQLite. |
| `src/orchestrator/nodes/role-node.ts` | The role node: runs the agent, validates, retries, resumes. The most important file. |
| `src/orchestrator/nodes/gate-node.ts` | The gate node: waits for approve / reject. |
| `src/orchestrator/nodes/pause-node.ts` | The pause node: waits for a human after a rate limit, expired login or block. |
| `src/orchestrator/roles/role-ids.ts` | The list of all roles (`ROLE_IDS`) and the `RoleId` type. |
| `src/orchestrator/roles/roles.ts` | Loads `roles/<id>.md`: frontmatter + instruction text. |
| `src/orchestrator/roles/prompts.ts` | Builds the task text for each agent run. |
| `src/orchestrator/artifacts/validate.ts` | Checks that an agent's document matches its template. |
| `src/orchestrator/artifacts/tasks.ts` | Parses and validates the Tech Lead's task files (`docs/tasks/T-NNN.md`): frontmatter, template, dependencies. |
| `src/orchestrator/artifacts/frontmatter.ts` | Splits a markdown file into its `---` YAML frontmatter and body. Used by `roles.ts` and `tasks.ts`. |
| `src/orchestrator/errors.ts` | Error classes (`RateLimit`, `Transient`, `Fatal`…) and `FactoryError`. |
| `src/orchestrator/progress.ts` | Progress output in the terminal (colors, ◐ ✔ ↻). |
| `src/adapters/types.ts` | The shared `AgentAdapter` interface every provider implements. |
| `src/adapters/claude.ts` | The Claude Code implementation. |
| `src/adapters/registry.ts` | Map of "provider id → adapter". |
| `src/adapters/env.ts` | Strips API keys from the agent's environment; a command-running helper. |
| `src/workspace/project.ts` | Creating and finding product repos. |
| `src/workspace/git.ts` | git wrappers: commit, reset, HEAD. |
| `src/workspace/journal.ts` | Stage journal (`.factory/journal.json`) for resuming in the middle of a stage. |

Who imports whom (arrow = "uses"):

```mermaid
graph TD
  cli[cli.ts] --> runner[runner.ts]
  cli --> project[workspace/project.ts]
  cli --> journal[workspace/journal.ts]
  cli --> registry[adapters/registry.ts]
  runner --> graphts[orchestrator/graph/graph.ts]
  graphts --> rolenode[orchestrator/nodes/role-node.ts]
  graphts --> gatenode[orchestrator/nodes/gate-node.ts]
  graphts --> pausenode[orchestrator/nodes/pause-node.ts]
  graphts --> state[orchestrator/graph/state.ts]
  rolenode --> roles[orchestrator/roles/roles.ts]
  rolenode --> prompts[orchestrator/roles/prompts.ts]
  rolenode --> validate[orchestrator/artifacts/validate.ts]
  rolenode --> tasks[orchestrator/artifacts/tasks.ts]
  tasks --> validate
  tasks --> frontmatter[orchestrator/artifacts/frontmatter.ts]
  roles --> frontmatter
  rolenode --> progress[orchestrator/progress.ts]
  rolenode --> registry
  rolenode --> journal
  rolenode --> git[workspace/git.ts]
  gatenode --> git
  pausenode --> journal
  registry --> claude[adapters/claude.ts]
  claude --> env[adapters/env.ts]
  roles --> config[config.ts]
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
export const FactoryState = Annotation.Root({
  projectDir: Annotation<string>,
  stages:   Annotation<Record<string, StageStatus>>({ reducer: merge, default: () => ({}) }),
  gates:    Annotation<Record<string, GateRecord>>({ reducer: merge, default: () => ({}) }),
  feedback: Annotation<Record<string, string>>({ reducer: merge, default: () => ({}) }),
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

- **Plain** `addEdge(A, B)`: after A, always B. We have one: `START → business-analyst`.
- **Conditional** `addConditionalEdges(A, router, destinations)`: after A, the function
  `router(state)` is called and returns the name of the next node. `destinations` lists every
  possible answer (LangGraph needs it to validate the graph and to draw it).
- `START` and `END` are special pseudo-nodes: the beginning and the end.

### Compile, checkpointer, thread_id

```ts
const graph = new StateGraph(FactoryState).addNode(...).addEdge(...).compile({ checkpointer });
await graph.invoke(input, { configurable: { thread_id: "habit-tracker" } });
```

- `compile()` turns the description into a runnable graph.
- The **checkpointer** is where the state is saved after each step. Ours is `SqliteSaver`,
  file `<product repo>/.factory/checkpoints.db`.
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
`factory status`, `approve` and `resume`.

---

## 4. Our graph (`graph.ts`)

```mermaid
graph LR
  START((START)) --> BA[business-analyst]
  BA --> GP[gate_prd]
  GP -- approve --> DS[designer]
  GP -- reject --> BA
  DS --> DA[data-analyst]
  DA --> AR[architect]
  AR --> GA[gate_arch]
  GA -- approve --> TL[tech-lead]
  GA -- reject --> AR
  TL --> GT[gate_tasks]
  GT -- approve --> END((END))
  GT -- reject --> TL
  ANY["any role node"] -. "pause != null" .-> WAIT[await_human]
  WAIT -. "next = that stage" .-> ANY
  WAIT -- abort --> END
```

The nodes:

| Node | Created by | What it does |
|---|---|---|
| `business-analyst` | `makeRoleNode("business-analyst", "gate_prd")` | Writes the PRD (`docs/01-prd.md`). |
| `gate_prd` | `makeGateNode({ id: "prd", stage: "business-analyst", nextNodeOnApprove: "designer" })` | Stops the graph and waits for approve/reject of the PRD. |
| `designer` | `makeRoleNode("designer", "data-analyst")` | Writes the UX spec (`docs/02-ux-spec.md`). |
| `data-analyst` | `makeRoleNode("data-analyst", "architect")` | Writes the data model (`docs/03-data-model.md`). |
| `architect` | `makeRoleNode("architect", "gate_arch")` | Writes the architecture (`docs/04-architecture.md`). |
| `gate_arch` | `makeGateNode({ id: "arch", stage: "architect", nextNodeOnApprove: "tech-lead" })` | Shows the UX spec, data model and architecture together. A rejection goes back to the Architect only. |
| `tech-lead` | `makeRoleNode("tech-lead", "gate_tasks")` | Writes one file per task in `docs/tasks/`. |
| `gate_tasks` | `makeGateNode({ id: "tasks", stage: "tech-lead", nextNodeOnApprove: END })` | Review of the task list. Off by default (`gates: { tasks: false }`). |
| `await_human` | `pauseNode` | The shared stop when a stage needs a human: subscription limit, login needed, stage blocked. |

Designer and Data Analyst run one after another, not in parallel: the data model is built
from the screens and flows of the UX spec.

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

`src/orchestrator/` is split into folders by what the files are about:

| Folder | Files | About |
|---|---|---|
| `graph/` | `graph.ts`, `state.ts` | the LangGraph graph and the state it carries |
| `nodes/` | `role-node.ts`, `gate-node.ts`, `pause-node.ts` | what each kind of node does |
| `roles/` | `role-ids.ts`, `roles.ts`, `prompts.ts` | who the agents are and what they are told |
| `artifacts/` | `validate.ts`, `tasks.ts`, `frontmatter.ts` | checking the documents and task files agents write |
| (root) | `errors.ts`, `progress.ts` | error classes and terminal output, used everywhere |

### graph/state.ts

Besides `FactoryState` (see section 3), this file has the types for stops:

- `PauseInfo`: why a stage stopped. `kind` = `rate_limit` | `auth` | `blocked`, which stage,
  a message, when the limit resets, a hint, the list of validation problems.
- `GatePayload`: what to show at a gate: gate id, stage, files to review.
- `InterruptPayload = GatePayload | PauseInfo`: what a node passes to `interrupt()`.
- `GateAnswer` (`approve` / `reject` + comment) and `PauseAnswer`
  (`continue` / `retry` / `abort`): the human's answers, delivered via `Command({ resume })`.

State fields:

| Field | Holds |
|---|---|
| `projectDir` | Path to the product repo. Set once by `factory run`. |
| `stages` | Status of each stage: `done` / `paused` / `blocked`. |
| `gates` | Gate decisions: `approved` / `rejected`, comment, time. |
| `feedback` | A comment for the next run of a stage (for example a rejection text). |
| `pause` | When not `null`, the graph must go to `await_human`. |
| `next` | Where to go after the current node. |

### graph/graph.ts

See section 4.

### nodes/role-node.ts: the role node (`makeRoleNode`)

`makeRoleNode(roleId, nextNodeOnSuccess)` returns a node function. The node resolves
everything it needs once (`prepareStage`) and hands it to `runStage`, which reads as a plan:

```ts
async function runStage(stage, nextNodeOnSuccess) {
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

    const problems = validateOutputs(stage);
    if (problems.length === 0) return completeStage(stage, nextNodeOnSuccess);
    run = retryWithProblems(stage, run, problems);
  }
}
```

Two small types carry the work between steps:

- `Stage`: everything resolved once per node run (role, adapter, project, journal, template
  path, gate feedback, retry limit).
- `StageRun`: the journal entry and the `RunMode` of the next agent run: `fresh` (the full
  task), `interrupted` ("finish what you started") or `quality` ("fix these problems").

The steps, in the order the file defines them:

| Function | What it does |
|---|---|
| `prepareStage` | Loads `roles/<id>.md` (`loadRole`), picks the adapter (`getAdapter`), opens the journal. |
| `startOrContinueRun` | A journal entry with `status: "running"` means the last run never finished (killed or paused): `continueRun` keeps the **same agent session** in mode `interrupted` or `quality`. Otherwise `startRun` writes a new entry: new `sessionId`, `headBefore` = current git HEAD, attempt 1, mode `fresh`. |
| `runAgentOnce` | Builds the `AgentTask` (`buildAgentTask`), runs the adapter and reads its events: `session` → `markSessionStarted`, `tool` → printed, `done` / `error` → remembered. |
| `promptFor` | A new session gets `taskPrompt` (full task); a resumed one gets `qualityPrompt` or `interruptedPrompt`. |
| `reactToError` | A flat list of reactions, see below. Returns `stop(update)` or `retry(run)`. |
| `validateOutputs` | `validateOutput` for every output: an output ending in `/` is a folder of task files (`validateTaskFolder`), anything else is one document (`validateArtifact`). |
| `retryWithProblems` | Attempt + 1, mode `quality`, the problems go into the next prompt. |
| `completeStage` | git commit as `factory/<role>`, journal `done`, returns `{ stages: done, next: nextNodeOnSuccess }`. |

`reactToError`:

| Error | Reaction |
|---|---|
| `Fatal` | throw: the graph stops |
| `RateLimit` | `stop(pauseForRateLimit)` |
| `AuthExpired` | `stop(pauseForLogin)` |
| `Transient` + `session_not_found` | `retry(restartWithNewSession)`: git reset to `headBefore`, new session |
| other `Transient`, retries used up | `stop(blockedByFailures)` |
| other `Transient` | `retry(waitAndRetry)`: wait 5 / 20 / 60 s, continue the same session |

Important: the role node **never calls `interrupt()` itself**. When a human is needed it
returns `pause: {...}` (built by `pauseStage`), and the router sends the graph to
`await_human`. That keeps the "wait for a human" logic in one place.

### nodes/gate-node.ts: the gate node (`makeGateNode`)

1. If the gate is disabled in `pipelines/default.yaml` (`gates: { prd: false }`) → approved
   right away (`autoApprove`, `auto: true`), `next = nextNodeOnApprove`.
2. Otherwise `interrupt(payload)`: the graph stops, the CLI shows the files and waits for a
   decision.
3. After resume (the node runs again and `interrupt()` returns the answer):
   - `commitCustomerEdits` commits whatever the human edited by hand as
     `gate(prd): customer edits`;
   - `approve` → `next = nextNodeOnApprove` (`designer`, `tech-lead` or `END`);
   - `reject` → stores the comment in `feedback[gate.stage]` and sets `next = gate.stage`:
     the graph goes back to that stage (for `gate_prd` the BA, for `gate_arch` the
     Architect), which gets the comment in its task.

### nodes/pause-node.ts: the pause node (`pauseNode`)

1. Takes `state.pause` and calls `interrupt(pause)`. The graph stops.
2. After resume:
   - `abort` → end of the graph;
   - `retry` on a blocked stage → `giveFreshAttempts` resets the attempts to 1 in the journal;
   - in every case `pause = null`, `next = <stage>` → the graph runs the stage node again,
     and it continues the same agent session from the journal.

### roles/roles.ts

`loadRole(id)` reads `roles/<id>.md`:

```markdown
---
id: business-analyst
model: opus
allowed_tools: [Read, Write, Edit, Glob, Grep]
inputs: [docs/00-idea.md]
outputs: [docs/01-prd.md]
template: prd.md
---
# Role: Business Analyst
…instructions for the agent…
```

- The frontmatter (between the `---` lines) is checked with a zod schema; `id` must match
  the file name.
- Overrides from `pipelines/default.yaml` → `roles:` are applied on top (for example a
  different model).
- The frontmatter is cut off with `splitFrontmatter` from `frontmatter.ts`.
- The text after the frontmatter becomes `instructions`, which the agent receives as an
  addition to its system prompt (`--append-system-prompt`).

### roles/role-ids.ts

`ROLE_IDS` is the list of all roles (`business-analyst`, `designer`, `data-analyst`,
`architect`, `tech-lead`); `RoleId` is the type "one of them". The test
`tests/roles.test.ts` checks that the list matches the files in `roles/`.

### roles/prompts.ts

An agent gets its instructions from **four layers**:

| Layer | Where | How it reaches the agent |
|---|---|---|
| 1. Shared project rules | `AGENTS.md` in the product repo (`CLAUDE.md` links to it) | Claude Code reads `CLAUDE.md` by itself |
| 2. Role | `roles/<id>.md` | `--append-system-prompt` |
| 3. Document template | `.factory/templates/<template>.md` | the task asks the agent to read it |
| 4. Task for this run | `prompts.ts` | `-p "<text>"` |

`prompts.ts` is layer 4:

- `taskPrompt(role, { feedback, problems })`: the full task, built from sections:
  `inputsSection` (files to read), `outputsSection` (files to create; a folder output reads
  "the folder X: one file per item", and the template applies to every file written),
  `feedbackSection` (the customer's comment after a rejection) and `problemsSection` (the
  problems from the last validation).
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

`validateTaskFolder(projectDir, "docs/tasks/", templatePath)` returns the problems:

- the folder has no `T-NNN.md` files;
- a file has no frontmatter, invalid fields, or an `id` that does not match its file name
  (`parseTask`);
- a `## …` section of `templates/task.md` is missing or empty;
- `depends_on` names a task that does not exist;
- the dependencies have a cycle (`findDependencyCycle`, a depth-first search), reported as
  `dependency cycle: T-002 → T-003 → T-002`.

Later steps will read the same files with `parseTask` to pick the next task whose
dependencies are done.

### artifacts/frontmatter.ts

`splitFrontmatter(raw)` returns `{ frontmatter, body }` for a file that starts with a `---`
block, or `undefined` when there is none.

### errors.ts

The error classes the orchestrator reacts to. Each adapter maps its CLI's errors onto these
classes, so the graph treats every provider the same way:

| Class | Example | Reaction (in `role-node.ts`) |
|---|---|---|
| `RateLimit` | subscription limit used up | pause until the window resets |
| `AuthExpired` | `/login` needed | pause with a hint on how to log in |
| `Transient` | network, CLI crash, timeout | retry after waiting 5 / 20 / 60 s |
| `Transient` + `session_not_found` | the CLI does not remember the session | git reset to `headBefore` and a new session |
| `Fatal` | CLI missing, bad flags | the graph stops with an error |

`QualityFail` and `Exhausted` are declared for completeness but never thrown: failed
validation is handled directly in the node's loop, and exhausted attempts become
`pause(blocked)`.

`FactoryError` is the exception class with the fields `kind`, `resetsAt`, `hint`, `code`.
`formatResetTime()` turns the limit's unix reset time into `HH:MM`.

### progress.ts

Terminal output only:

| Method | Output |
|---|---|
| `stageStart` | `◐ business-analyst   claude/opus` |
| `agentEvent` | `    ▸ Write docs/01-prd.md` (the agent's tool calls), limit warnings |
| `stageDone` | `✔ business-analyst   claude/opus  1m23s  docs/01-prd.md` |
| `retry` | `  ↻ business-analyst: validation failed: …` |
| `error` | `✘ …` |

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

The main loop:

```ts
let next = input;

while (next !== undefined) {
  const succeeded = await runGraph(project, next);   // invoke until END or an interrupt
  if (!succeeded) return;                            // error printed, state saved
  next = await inputAfterStop(project);              // answer to the interrupt, or undefined
}
```

- `runGraph` opens the graph, calls `graph.invoke(input)` and closes it. On an exception it
  prints the error and "State saved. After fixing: factory resume".
- `inputAfterStop` calls `inspect()`. No interrupt → the graph reached the end ("Pipeline
  finished"). An interrupt → `handleInterrupt()`; no answer (non-interactive mode or `[q]uit`)
  means exit with the graph waiting in SQLite, an answer becomes
  `new Command({ resume: answer })` for the next iteration.

### handleInterrupt → askGate / askToWait / askBlocked

- **Gate** in a terminal: `[a]pprove [e]dit [r]eject [q]uit`. `e` opens the document in
  `$VISUAL` / `$EDITOR` / `vi`. When stdin is not a terminal (script, CI) it prints the
  `factory approve` / `factory reject` commands and exits.
- **Pause** `rate_limit` / `auth` (`askToWait`): under `factory resume`
  (`autoContinue: true`) it answers `continue` right away; otherwise it prints what to do
  (wait until the reset time, or log in) and exits.
- **Pause** `blocked` (`askBlocked`): under `factory resume` it answers `retry` (fresh
  attempts); in a terminal it asks `[r]etry [a]bort [q]uit`.

Terminal questions go through `withTerminal` (opens and always closes readline) and `askKey`.

---

## 7. cli.ts: commands

`cli.ts` is the entry point of the `factory` command
(`package.json` → `"bin": { "factory": "src/cli.ts" }`). The top of the file is a table of
commands (`commander`); each command points to a named handler function defined further down
(`runIdea`, `resumeProject`, `decideGate`, `abortPipeline`, `showStatus`, `showLogs`,
`listAllProjects`, `checkSetup`).

| Command | What it calls |
|---|---|
| `factory run <idea.md> [-n name] [-w folder]` | `initProject()` creates the product repo → `drive(project, { projectDir })`, a new graph run. |
| `factory status [project]` | `inspect()` + the journal. Prints the stages, gate decisions and where the graph is waiting. |
| `factory approve [project]` | Checks the graph is stopped at a gate → `drive(project, Command({ resume: { decision: "approve" } }))`. |
| `factory reject [project] -m "…"` | The same with `decision: "reject"` and the comment. |
| `factory resume [project]` | Looks at `inspect()` and picks a case (see below). |
| `factory abort [project]` | Only for a pause or block: `Command({ resume: { action: "abort" } })`. |
| `factory logs <role> [project]` | Reads `.factory/runs/<role>.jsonl` (Claude's raw output) and prints the tool calls and text. |
| `factory list` | `listProjects()` finds every product repo in the workspace; for each, `inspect()` + `whereStoppedLine` show where it stands. |
| `factory doctor` | Calls `doctor()` on every adapter: CLI installed, no API key set. |

`resume` handles four cases:

```ts
// The project was created but the graph never got its first checkpoint.
if (!started) return drive(project, { projectDir: project.dir });

if (interrupt) return answerInterrupt(project, interrupt);   // gate or pause

// The process died in the middle of a node: continue from the last checkpoint.
if (snapshot.next.length > 0) return drive(project, null);

console.log("Pipeline already finished.");
```

`status` is built from small line builders (`stageLine`, `gateLine`, `whereStoppedLine`), and
`logs` turns each raw stream-json record into readable lines (`describeLogRecord`).

`[project]` is always optional: `resolveProject()` looks for it as a path, as a name in the
workspace and in the current folder; if the workspace has a single project, it takes that one.

`FactoryError`s are caught at the end of the file and printed as `✘ message` with exit code 1.

---

## 8. Adapters: how an agent is launched

### types.ts: the shared interface

```ts
interface AgentAdapter {
  id: "claude" | "codex" | "gemini";
  capabilities: { resume: boolean };   // can it continue a session
  loginHint: string;                    // what to tell the human when the login expired
  doctor(): Promise<DoctorCheck[]>;
  run(task: AgentTask): AsyncIterable<AgentEvent>;
}
```

`run()` receives an `AgentTask` (folder, task, role instructions, model, tools, timeout,
session id, `resume`) and yields a stream of **normalized events**:
`session`, `tool`, `text`, `rate_limit`, `done`, `error`. The role node knows only these
events and does not know which CLI is underneath.

### claude.ts: the Claude Code implementation

`buildArgs()` builds the command:

```
claude -p "<task>"
  --output-format stream-json --verbose     # line-by-line JSON events
  --append-system-prompt "<role instructions>"
  --permission-mode dontAsk                 # anything not allowed is denied, no prompts
  --model opus
  --tools Read,Write,Edit,Glob,Grep         # which tools the agent can see at all
  --allowedTools Read,Write,Edit,Glob,Grep  # which ones run without a permission prompt
  --session-id <uuid>   or   --resume <uuid>
```

`--session-id` lets us **choose the session id up front**, so resuming does not depend on
parsing anything from the output: the id is already in the journal.

`run()`:

1. Starts `claude` as a child process with an environment without API keys (`childEnv()`),
   and sets up `waitForExit`, `collectStderr` and `killAfter` (the timeout).
2. `readEvents` reads stdout line by line, appends every line to
   `.factory/runs/<role>.jsonl`, and yields events from `parseClaudeEvent()`
   (`system/init` → `session`, `tool_use` → `tool`, `rate_limit_event` → `rate_limit`).
   The final `result` line and the last rate-limit event are kept in a `StreamOutcome`.
3. `finalEvent` turns the outcome into exactly one last event: spawn failure → `Fatal`,
   timeout → `Transient(timeout)`, a successful `result` → `done`, anything else →
   `classifyClaudeFailure()`, which matches the error text against named patterns
   (`RATE_LIMIT_TEXT`, `LOGIN_TEXT`, `SESSION_NOT_FOUND_TEXT`, `BAD_OPTIONS_TEXT`) and the
   last rate-limit event.

### registry.ts

`{ claude: new ClaudeAdapter() }`. `getAdapter("codex")` currently throws `Fatal`
"provider is not connected yet".

### env.ts

`childEnv()` removes `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` and similar. If such a key were in
the environment, the CLI would switch from the subscription to pay-per-use API billing; we
never allow that.

---

## 9. workspace/: product repo, git, journal

### project.ts

- `initProject(idea, { name, workspace })` creates the product repo in named steps:
  `assertNoProjectYet`, `createFolders` (+ `git init`), `writeIdeaAndRules`
  (`docs/00-idea.md`, `AGENTS.md` + the `CLAUDE.md` link, `.gitignore` with `.factory/`),
  `copyArtifactTemplates` (into `.factory/templates/`), then the first commit.
- `resolveProject(arg)` finds a project from the CLI argument: a path or a name in the
  workspace; without an argument, the current folder or the only project in the workspace.
- `listProjects()` returns every folder in the workspace that has a `.factory/` folder.
- `Project` holds the paths: `dir`, `factoryDir` (`.factory`), `dbPath` (`checkpoints.db`),
  `threadId`.

### git.ts

- `commitAll(dir, message, author)`: `git add -A` + commit. The author is
  `factory/<role>`, so `git log` shows which agent did what.
- `headSha()`: the current commit (saved as `headBefore` before a stage).
- `resetTo(dir, sha)`: `git reset --hard` + `git clean -fd`, rolls back a stage's unfinished
  work.

### journal.ts

The file `.factory/journal.json`, one entry per stage:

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

---

## 10. End-to-end: `factory run`

```mermaid
sequenceDiagram
  actor You
  participant CLI as cli.ts
  participant R as runner.ts
  participant G as LangGraph + SQLite
  participant BA as business-analyst node
  participant C as claude.ts → claude -p
  participant Gate as gate_prd node

  You->>CLI: factory run idea.md
  CLI->>CLI: initProject(): git init, docs/00-idea.md, AGENTS.md
  CLI->>R: drive(project, { projectDir })
  R->>G: graph.invoke({ projectDir })
  G->>BA: START → business-analyst
  BA->>BA: journal: new entry, sessionId, headBefore
  BA->>C: adapter.run(task)
  C-->>BA: events session, tool…, done
  BA->>BA: validateOutputs (docs/01-prd.md): ok
  BA->>BA: git commit (factory/business-analyst)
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
at the gate in SQLite. Later `factory approve` / `factory reject -m "…"` / `factory resume`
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

| What happened | What was saved | `factory resume` does |
|---|---|---|
| Process killed in the middle of BA | checkpoint "before BA", journal `running` + `sessionId` | `drive(null)` → the BA node sees `running` → `claude --resume <same id>` with the task "you were interrupted, finish the job" |
| The CLI does not remember the session | journal | git reset to `headBefore`, new session, task from scratch |
| Subscription limit | checkpoint at `await_human` with `rate_limit` | answers `continue` → BA → continues the same session |
| Login expired | the same with `auth` | after `/login`, the same |
| 3 failed validations | `await_human` with `blocked` and the problem list | answers `retry` → attempts reset → BA continues the session with those problems |
| `Fatal` (CLI missing, broken config) | checkpoint before the node | after the fix, `drive(null)` runs the node again |
| Waiting at a gate | checkpoint at `interrupt()` | shows the gate again |

---

## 12. What is on disk

Product repo (`~/Home/github/factory-workspace/<name>/`):

```
docs/00-idea.md            the original idea (agents do not change it)
docs/01-prd.md             the PRD from the BA
docs/02-ux-spec.md         the UX spec from the Designer
docs/03-data-model.md      the data model from the Data Analyst
docs/04-architecture.md    the architecture from the Architect (key decisions inline)
docs/tasks/T-NNN.md        one file per task from the Tech Lead
AGENTS.md                  shared rules for all agents (layer 1)
CLAUDE.md -> AGENTS.md     so Claude Code reads them automatically
.gitignore                 ignores .factory/
.factory/                  factory state, not in git
  checkpoints.db           SQLite: the graph state (LangGraph)
  journal.json             stage journal (resume in the middle of a stage)
  templates/*.md           document templates (layer 3)
  runs/<role>.jsonl        Claude's raw output, for factory logs
```

There is no central database: every project keeps its own state in its own `.factory/`
folder. `factory list` finds projects by scanning the workspace for folders that have one.

Cleaning up:

| Goal | What to delete |
|---|---|
| Remove a project completely | the whole product repo folder (`~/Home/github/factory-workspace/<name>`) |
| Run a project's pipeline again from the start, keeping the git history | `.factory/checkpoints.db` and `.factory/journal.json`; the next `factory resume` starts from the first stage |
| Free space from old agent logs | `.factory/runs/*.jsonl` |

Factory repo:

```
AGENTS.md                  coding rules for agents working on the factory itself
CLAUDE.md, GEMINI.md       symlinks to AGENTS.md
roles/<id>.md              one role each: frontmatter + instructions (layer 2)
templates/AGENTS.md        copied into every product repo
templates/*.md             prd, ux-spec, data-model, architecture, task
pipelines/default.yaml     workspace, limits, gates, per-role overrides
src/                       code (sections above)
tests/                     vitest
```

---

## 13. How to add a new stage

Using a QA Engineer who writes a test plan after the Tech Lead as an example:

1. `roles/qa.md`: frontmatter (`inputs: [docs/01-prd.md, docs/tasks/]`,
   `outputs: [docs/05-test-plan.md]`, `template: test-plan.md`, model, tools) +
   instructions.
2. `templates/test-plan.md`: the `## …` headings the validator will require.
3. `src/orchestrator/roles/role-ids.ts`: add `"qa"` to `ROLE_IDS`.
4. `src/orchestrator/graph/graph.ts`:
   - add `"qa"` (and a gate, if any) to `NODE_NAMES`;
   - `.addNode("qa", makeRoleNode("qa", END))`;
   - change `nextNodeOnApprove: END` to `nextNodeOnApprove: "qa"` on `gate_tasks`;
   - `addConditionalEdges("qa", route, DESTINATIONS)`.
5. A new gate also needs a line in `pipelines/default.yaml` → `gates:`.

An output ending in `/` is treated as a folder of task files; any other output is one
document. The CLI, runner, adapters and journal do not need to change.
