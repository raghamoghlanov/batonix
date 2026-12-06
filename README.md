# AI Software Factory

Idea → PRD → UX spec → data model → architecture → tasks → for each task:
failing tests → code → review → merge (next: security).
Each role is performed by an off-the-shelf agent CLI on a **subscription** (currently Claude Code),
with no API keys. Orchestration is a LangGraph graph; state lives in SQLite (SqliteSaver).

## Install

```bash
npm install
npm install-scripts approve better-sqlite3   # if npm warned about install scripts
npm link                                     # provides the `factory` command
factory doctor                               # claude is installed, no API keys
```

## Usage

```bash
factory run ./idea.md --name habit-tracker   # creates ~/Home/github/factory-workspace/habit-tracker and runs the pipeline
factory list                                 # all projects and where each one stands
factory status habit-tracker                 # where the pipeline is now
factory approve habit-tracker                # approve the gate
factory reject habit-tracker -m "what to fix"
factory resume habit-tracker                 # continue after a crash / rate limit / login / block
factory logs business-analyst habit-tracker  # what the agent did
factory logs T-003/developer habit-tracker   # the same for one stage of a task
factory cost habit-tracker                   # tokens, API-equivalent $ and limits by stage, task, model
```

In a terminal, `run` and `resume` ask for the gate decision themselves: `[a]pprove [e]dit [r]eject [q]uit`.

## Pipeline

| Stage | Role | Output | Gate after it |
|---|---|---|---|
| 1 | Business Analyst | `docs/01-prd.md` | `prd` (on) |
| 2 | Designer | `docs/02-ux-spec.md` | |
| 3 | Data Analyst | `docs/03-data-model.md` | |
| 4 | Architect | `docs/04-architecture.md` | `arch` (on): reviews stages 2–4 |
| 5 | Tech Lead | `docs/tasks/T-NNN.md` with dependencies | `tasks` (off) |
| 6 | Task loop, per task in its own worktree: QA → Developer → Reviewer (another model) → merge | tests, code, `docs/reports/review-T-NNN.md` | |

The product's `factory.yaml` (created by the setup task) names its `install`, `check` and
`test` commands; the factory runs them itself to decide whether a task is done.

Gates are switched on and off in `pipelines/default.yaml`. The `budget` there pauses the pipeline before a stage once a subscription limit window (5-hour, 7-day) is used past a share; every agent run's tokens, API-equivalent cost and limits go to `.factory/usage.jsonl` (`factory cost`).

## How it works

Detailed walkthrough (LangGraph basics, every file, CLI flow, resume): [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

| Where | What |
|---|---|
| `roles/<id>.md` | role: frontmatter (provider, model, tools, inputs/outputs, template) + agent instructions |
| `templates/` | artifact templates (`prd`, `ux-spec`, `data-model`, `architecture`, `task`, `review`) and shared agent rules (`AGENTS.md`) |
| `pipelines/default.yaml` | workspace folder, limits, gates, subscription budget, per-role provider/model overrides |
| `src/orchestrator/graph/graph.ts` | stage order (the LangGraph graph) |
| `src/orchestrator/nodes/` | `stage-runner.ts` (runs the agent, validation, retries, resume), document and task stages, task loop, gates, pause |
| `src/adapters/` | the common `AgentAdapter` interface and `claude.ts` |

Product repo: `docs/` (artifacts), `AGENTS.md` (+ `CLAUDE.md` → symlink), `.factory/`
(`checkpoints.db` is the graph state, `journal.json` holds agent sessions for resume, `runs/` holds logs).

**Two-level resume:** the graph continues from its last checkpoint; an interrupted stage
continues the same agent session (`claude --resume`), and if that session is gone it resets git
to the commit before the stage and starts over.

## Adding a provider (Codex, Gemini)

1. Install the CLI and log in with your subscription.
2. Write `src/adapters/<id>.ts` following `claude.ts`.
3. Register it in `src/adapters/registry.ts`.
4. Set `provider: <id>` on roles (in `roles/*.md` or `pipelines/default.yaml`).

## Development

```bash
npm run check   # biome check --write + tsc
npm test        # vitest
```

`npm test` includes end-to-end runs of the whole pipeline with a fake agent
(`tests/fake-agent/fake-claude.ts` in place of `claude`): no subscription is used.

To watch the whole flow yourself without spending the subscription:

```bash
npm run fake                                         # new project from examples/mockidea.md
npm run fake -- approve fake-134501                  # any factory command, with the fake agent
FAKE_CLAUDE_SCENARIO=review-changes npm run fake     # with a misbehaviour
```

Fake projects go to `$TMPDIR/factory-fake-ws` (or `$FACTORY_WORKSPACE`). Keep using
`npm run fake -- …` for them: plain `factory` would run the real `claude`.

To check the real agents end to end as cheaply as possible (a one-endpoint idea, every role
on `haiku`, no gates, at most two tasks; it does use the subscription):

```bash
npm run smoke                          # new project from examples/smoke-idea.md
npm run smoke -- resume smoke-134501   # any factory command, with the smoke settings
```
