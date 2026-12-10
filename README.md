# Batonix

[![CI](https://github.com/raghamoghlanov/batonix/actions/workflows/ci.yml/badge.svg)](https://github.com/raghamoghlanov/batonix/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/batonix)](https://www.npmjs.com/package/batonix)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**An AI software factory in your terminal.** You write an idea in a markdown file. Batonix
passes it through a team of AI roles, the way a relay team passes a baton: Business
Analyst → Designer → Data Analyst → Architect → Tech Lead → QA → Developer → Reviewer.
At the end you have a git repository with a PRD, a UX spec, a data model, an architecture,
task files and tested, reviewed code.

```bash
batonix run ./idea.md --name plant-reminder
# or start from a rough idea and talk it through first:
batonix run "a reminder to water my houseplants" --discuss --name plant-reminder
```

> **Status: early alpha (0.1).** The whole pipeline from idea to merged code works, and so
> do gates, resume and cost tracking. Agents run on Claude Code or the Antigravity CLI. The security
> stage is not built yet. See the [roadmap](https://github.com/raghamoghlanov/batonix/blob/main/ROADMAP.md).

## Why Batonix

- **Your subscription, not API keys.** Each role is run by an agent CLI you already pay a
  flat subscription for (Claude Code on Pro/Max, or the Antigravity CLI on your Google
  account). Batonix never reads API keys and
  strips them from the agents' environment, so a run cannot quietly bill your API account.
- **A process, not one long chat.** Each role has its own instructions, inputs, outputs and
  a template its document must match. A stage whose output fails validation is retried
  with feedback. One agent session is not trusted to do everything.
- **You stay in control.** The pipeline stops at gates (after the PRD and after the
  architecture) for you to approve, edit or reject with a comment.
- **Tests decide when code is done.** For each task, QA writes failing tests first and the
  Developer makes them pass. Batonix runs the product's own install, check and test
  commands itself and does not let the Developer change the tests. A Reviewer on another
  vendor's model (Gemini, through the Antigravity CLI) then approves the task or sends it
  back.
- **It survives interruptions.** A crash, a rate limit, an expired login or a closed laptop
  is not a lost run. `batonix resume` continues from the last checkpoint, and an
  interrupted stage continues the same agent session.
- **You see the cost.** Every agent run's tokens, API-equivalent dollars and subscription
  limit usage are logged. Batonix pauses before it eats your whole weekly limit.
- **Everything is plain files in git.** Every artifact is a markdown file committed to the
  product repo, and every task is merged from its own branch. You can read, diff and edit
  all of it.

## How it works

```
idea.md
  → Business Analyst   docs/01-prd.md                ── gate: prd
  → Designer           docs/02-ux-spec.md
  → Data Analyst       docs/03-data-model.md
  → Architect          docs/04-architecture.md       ── gate: arch
  → Tech Lead          docs/tasks/T-001.md … T-NNN.md (with dependencies)
  → for each task, on its own branch in its own git worktree:
        QA (failing tests) → Developer (makes them pass) → Reviewer → merge
```

The orchestration is a [LangGraph](https://github.com/langchain-ai/langgraphjs) state
machine with its state in SQLite. Each role is a markdown file in [`roles/`](https://github.com/raghamoghlanov/batonix/tree/main/packages/assets/roles) with
frontmatter (model, tools, inputs, outputs, template) and the agent's instructions. A
detailed walkthrough of the code is in [docs/ARCHITECTURE.md](https://github.com/raghamoghlanov/batonix/blob/main/docs/ARCHITECTURE.md).

## Requirements

- **Node.js 24** or newer
- **git**
- **[Claude Code](https://docs.anthropic.com/en/docs/claude-code)**, installed and logged
  in with a Pro or Max subscription (run `claude` once, then `/login`). Every role but the
  Reviewer uses it by default.
- The **Antigravity CLI** (`agy`, formerly the Gemini CLI), signed in with your Google
  account (run `agy` once): the Reviewer runs on it with `gemini-4-neon-high`. To keep
  every role on Claude, set `reviewer: { agent: claude/opus }` under `roles`
  in your pipeline yaml (see Configuration)
- macOS or Linux (Windows is untested)

## Install

```bash
npm install -g batonix --allow-scripts=better-sqlite3
batonix configure
batonix doctor
```

`batonix configure` walks you through the settings: which agent, model and effort runs
each role, which gates wait for you, where product repos go. `batonix doctor` checks that
the agent CLIs your roles use are installed and signed in, and that no API key is set.

<details>
<summary>Why <code>--allow-scripts=better-sqlite3</code>?</summary>

Batonix saves the pipeline state after every step in a SQLite file
(`.batonix/checkpoints.db` in the product repo). That file is what lets `batonix resume`
continue after a crash, a rate limit or a closed laptop. It is written through
[better-sqlite3](https://github.com/WiseLibs/better-sqlite3), a native module: its install
script downloads a prebuilt binary for your OS and Node version, or compiles one if none
fits.

Recent npm versions ask you to approve each dependency that runs an install script. By
default npm still runs the script and only prints a warning; with
`strict-allow-scripts=true` in your npm config it refuses to install. The flag approves
this one package, so the install is quiet and works with either setting. No other
dependency of Batonix needs an install script. Older npm versions run install scripts
without asking and ignore the flag.

</details>

<details>
<summary>Install from source</summary>

```bash
git clone https://github.com/raghamoghlanov/batonix.git
cd batonix
pnpm install
pnpm build
npm install -g ./apps/cli --allow-scripts=better-sqlite3
```

</details>

## Quick start

1. Write your idea in a markdown file. A few paragraphs are enough: the problem, what the
   product should do and who it is for. See [`examples/mockidea.md`](https://github.com/raghamoghlanov/batonix/blob/main/apps/cli/examples/mockidea.md).

2. Run the pipeline:

   ```bash
   batonix run ./idea.md --name plant-reminder
   ```

   This creates a product repo in `~/batonix-workspace/plant-reminder` and starts the
   first role.

   Not sure about the idea yet? Add `--discuss` (the idea may then also be plain text in
   quotes). A Product Strategist challenges it, looks up competitors on the web and keeps a
   draft in `docs/00-idea.md`; each turn it replies with proposals and questions. Answer at
   the `You >` prompt, `/edit` the draft yourself, and `/accept` it when it is right: the
   Business Analyst then starts from it. Outside a terminal use
   `batonix reply plant-reminder -m "…"` and `batonix approve plant-reminder`.

3. At each gate, read the document it produced and answer the prompt:
   `[a]pprove [e]dit [r]eject [q]uit`. If you quit, decide later:

   ```bash
   batonix approve plant-reminder
   batonix reject plant-reminder -m "Drop the social features, keep it single-user"
   ```

4. If anything stops the run (a rate limit, an expired login, a crash, Ctrl-C), continue
   with:

   ```bash
   batonix resume plant-reminder
   ```

## Commands

| Command | What it does |
|---|---|
| `batonix run <idea.md> [-n name] [-w dir]` | Create a product repo from an idea and run the pipeline |
| `batonix run <idea> --discuss` | The same, but first talk the idea (a file or text) through with the Product Strategist |
| `batonix reply [project] -m "…"` | Answer the Product Strategist in the idea discussion |
| `batonix resume [project]` | Continue after a crash, rate limit, login or block |
| `batonix approve [project]` | Approve the current gate, or accept the idea in the discussion |
| `batonix reject [project] -m "…"` | Send the gate's result back for rework |
| `batonix abort [project]` | Stop a blocked or paused pipeline |
| `batonix status [project]` | Where the pipeline is now: stages, gates, tasks, usage |
| `batonix list` | All projects in the workspace and where each one stands |
| `batonix logs <stage> [project]` | What the agent did in a stage (`architect`, `T-003/developer`, …) |
| `batonix cost [project]` | Tokens, API-equivalent cost and limit usage by stage, task and model |
| `batonix remove <project> [-y]` | Delete a project for good (repo, history, state, worktrees) after you type its name back |
| `batonix configure` | Choose the agent, model and effort of each role, the gates and the workspace |
| `batonix doctor` | Check that the agent CLIs are installed and no API keys are set; show each role's agent, the gates and the settings files |

`[project]` is a name in the workspace or a path. You can leave it out when you are inside
the project folder or when the workspace has only one project.

## Configuration

The default settings are in [`pipelines/default.yaml`](https://github.com/raghamoghlanov/batonix/blob/main/packages/assets/pipelines/default.yaml):

- `workspace`: where product repos are created (default `~/batonix-workspace`)
- `gates`: which gates stop for a human (`prd` and `arch` on, `tasks` off)
- `budget`: pause before a new stage once a 5-hour or 7-day subscription window is used
  past this share (default 90% and 80%). Windows are named by provider:
  `claude_five_hour`, `claude_seven_day`, and the Antigravity CLI's per model group
  (`antigravity_gemini_five_hour`, …). Reset a limit before its time? `batonix resume`
  asks about it in the terminal and goes on.
- `defaults`: attempts, timeouts, review rounds, and an optional cap on the number of tasks
- `defaults.agent` and `roles.<id>.agent`: which agent runs each role, as
  `<provider>/<model>`, for example `designer: { agent: antigravity/gemini-4-neon-high }`
  (`agy models` lists the model ids). Only the pipeline names agents, never the role
  files, and `batonix run` checks them all before it starts.
- `defaults.effort` and `roles.<id>.effort`: the reasoning effort passed as `--effort`
  (`low` … `max`, whatever the CLI offers). A role with its own agent does not take the
  default effort. Antigravity model ids already include the effort.

`batonix configure` shows a summary at the end and saves only when you pick "Save" (Esc or
Ctrl+C at any question quits without saving). It writes `~/.batonix/config.yaml`: only what differs
from the defaults, laid over them key by key, so you can also edit it by hand. To give a
role the default agent although the defaults give it its own, set its `agent` to `null`.

To replace the settings completely, for example for a one-off run, point Batonix to a whole
pipeline file of your own (it then ignores `~/.batonix/config.yaml` and needs
`defaults.agent`):

```bash
export BATONIX_PIPELINE=~/my-pipeline.yaml
export BATONIX_WORKSPACE=~/projects/batonix   # optional, overrides `workspace`
```

Each product repo gets a `batonix.yaml` (written by its first task) that names its
`install`, `check` and `test` commands, and an `AGENTS.md` with the rules for every agent.
Batonix keeps its own state in the product's `.batonix/` folder: graph checkpoints, agent
sessions for resume, raw agent logs and the usage ledger.

## A word on cost

A full run on a real idea uses a lot of your subscription: many agent sessions, and the
task loop runs once per task. Before you start:

- keep the gates on, so you can stop early if the PRD or the architecture goes the wrong
  way;
- watch `batonix status` and `batonix cost`;
- lower `budget` if you need part of your limits for other work;
- try [`pipelines/smoke.yaml`](https://github.com/raghamoghlanov/batonix/blob/main/packages/assets/pipelines/smoke.yaml) first: every role on the cheapest
  model, no gates, at most two tasks.

## Roadmap

Next up are the security stage (scanners and a Security role), a final merge gate, pull
requests through `gh`, and adapters for Codex CLI and Gemini CLI. The full list is in
[ROADMAP.md](https://github.com/raghamoghlanov/batonix/blob/main/ROADMAP.md).

## Development

The repo is a [pnpm](https://pnpm.io) workspace run by [Turborepo](https://turborepo.com):
the `batonix` command and npm package are in `apps/cli`, the orchestrator, adapters,
workspace helpers, shared kernel and assets are internal packages in `packages/`. You need
Node 24+ and pnpm (the version is pinned in `package.json` → `packageManager`).

```bash
pnpm install
pnpm check       # Biome + TypeScript in every package
pnpm test        # vitest, including end-to-end runs with a fake agent
pnpm batonix --help   # run the CLI from source, no build needed
```

`pnpm test` runs the whole pipeline end to end with a fake `claude`
([`packages/fake-agent`](https://github.com/raghamoghlanov/batonix/tree/main/packages/fake-agent)), so it uses no subscription. To
watch a full run yourself without spending your subscription:

```bash
pnpm fake                                       # a new project from apps/cli/examples/mockidea.md
pnpm fake approve fake-134501                   # any batonix command, with the fake agent
FAKE_CLAUDE_SCENARIO=review-changes pnpm fake   # with a misbehaving agent
```

To check the real agents end to end as cheaply as possible (this does use your
subscription):

```bash
pnpm smoke
```

### Adding a provider

1. Install the agent CLI and log in with your subscription.
2. Write `packages/adapters/src/<id>/<id>.ts`, following `claude.ts` or `antigravity.ts`, and
   add the id to `PROVIDER_IDS` in `packages/core/src/agent.ts`.
3. Register it in `packages/adapters/src/registry.ts`.
4. Set `agent: <id>/<model>` on roles in the pipeline yaml (`defaults.agent` or
   `roles.<role>.agent`); role files never name a provider.

Rules for anyone (human or agent) changing the code are in [AGENTS.md](https://github.com/raghamoghlanov/batonix/blob/main/AGENTS.md).

## License

[MIT](LICENSE)
