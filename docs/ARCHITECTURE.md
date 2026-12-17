# How Batonix works

The overview: what a run does, the layers it passes through, and one run end to end. The
detail of every part lives in the [system map](map/CONTEXT.md); this page only points there.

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
2. [A run end to end](#2-a-run-end-to-end)
3. [Where the detail lives](#3-where-the-detail-lives)

---

## 1. The big picture

There are **two repositories**:

- **The Batonix repo** (this one), a pnpm + Turborepo monorepo. The orchestrator code lives
  in `packages/`, the `batonix` command in `apps/cli/`. `packages/assets/` holds the role
  descriptions (`roles/`), the document templates (`templates/`) and the settings
  (`pipelines/`). What each package holds: [AGENTS.md](../AGENTS.md#where-code-lives); how
  they may depend on each other: [rules/monorepo.md](rules/monorepo.md).
- **A product repo**. Created by `batonix run` in `~/batonix-workspace/<name>`, one per idea.
  Agents write documents and code there, and Batonix keeps its own state in the
  `.batonix/` folder ([product-repo](map/objects/workspace/product-repo.md)).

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
its adapter. These three things do not mix.

The graph's nodes and edges, as a table and a diagram: [graph](map/objects/graph/graph.md).
LangGraph itself, for a reader new to it: [langgraph-primer](guides/langgraph-primer.md).

---

## 2. A run end to end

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

## 3. Where the detail lives

The as-built detail is in the [system map](map/CONTEXT.md), one card per part, each citing
the code by `path:line`. To find the card for a file: `grep -rl <path> docs/map`. Before a
change, [effects](map/effects/CONTEXT.md) names the cards to open.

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
