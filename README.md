# AI Software Factory

Idea → PRD → UX spec → data model → architecture → tasks
(next: tests → code → review → security).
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

Gates are switched on and off in `pipelines/default.yaml`.

## How it works

Detailed walkthrough (LangGraph basics, every file, CLI flow, resume): [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

| Where | What |
|---|---|
| `roles/<id>.md` | role: frontmatter (provider, model, tools, inputs/outputs, template) + agent instructions |
| `templates/` | artifact templates (`prd`, `ux-spec`, `data-model`, `architecture`, `task`) and shared agent rules (`AGENTS.md`) |
| `pipelines/default.yaml` | workspace folder, limits, gates, per-role provider/model overrides |
| `src/orchestrator/graph/graph.ts` | stage order (the LangGraph graph) |
| `src/orchestrator/nodes/` | `role-node.ts` (runs the agent, validation, retries, resume), `gate-node.ts`, `pause-node.ts` |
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
