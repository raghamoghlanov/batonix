# Rules for agents working on the Batonix repo

This file is for any coding agent (Claude Code, Codex, Gemini CLI, …) that changes the code
of **Batonix itself**. `CLAUDE.md` and `GEMINI.md` are symlinks to this file, so every
tool reads the same rules.

Do not confuse it with `templates/AGENTS.md`: that file is copied into each generated
**product** repo and holds the rules for the agents that build products.

## What this repo is

A CLI (`batonix`) that turns an idea into a product by running agent CLIs role by role
(Business Analyst → … → Security) over a LangGraph state machine. Agents run on
subscriptions only, never on API keys.

How it works, file by file: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Read it before
changing `src/orchestrator/` or `src/runner.ts`.

| Path | Contents |
|---|---|
| `src/cli.ts` | Entry point of the `batonix` command |
| `src/runner.ts` | Drives the graph and answers gates and pauses |
| `src/orchestrator/` | `graph/` (graph, state), `nodes/` (stage runner, document and task stages, task loop, gate, pause), `roles/` (role ids, loading, prompts), `artifacts/` (validation, task files, review reports, frontmatter), `errors.ts`, `progress.ts` |
| `src/adapters/` | `AgentAdapter` interface and one file per agent CLI |
| `src/workspace/` | Product repo, git helpers, task worktrees, product commands (`batonix.yaml`), stage journal |
| `roles/` | One markdown file per role: frontmatter + agent instructions |
| `templates/` | Artifact templates and the product-repo `AGENTS.md` |
| `pipelines/default.yaml` | Workspace folder, limits, gates, per-role overrides |
| `tests/` | vitest tests |

## Commands

```bash
npm run check   # biome check --write + tsc --noEmit
npm test        # vitest
```

Both must pass before you report a task as done. Node 24+ runs the `.ts` files directly,
so development needs no build step. Only the npm package is built (`npm run build`, run by
`prepack`): `tsconfig.build.json` compiles `src/` into `dist/`, which `bin` points to.

Do not check a change with a real `batonix run`: it spends the owner's subscription. The
end-to-end tests (`tests/pipeline.test.ts`) run the whole graph with a fake `claude`
(`tests/fake-agent/fake-claude.ts`) instead. When you change how the graph, a stage or the
task loop behaves, add or extend a scenario there.

## Language

- Everything in the repo is in English: code, identifiers, comments, CLI messages, error
  texts, prompts, role instructions, templates and documentation.
- No other language anywhere in the repo, including tests and markdown.

## Writing functions

The code must be easy to read top to bottom by a human.

- **Short functions.** Aim for at most ~40 lines. When a function does several things,
  split it into helpers whose names say what each step does
  (`prepareStage`, `runAgentOnce`, `reactToError`, `completeStage`).
- **Shallow nesting.** At most two levels of nested blocks inside a function. Use early
  `return` / `continue` instead of `else` chains; move inner blocks into helpers.
- **One level of abstraction per function.** A top-level function reads like a plan of
  named steps; the details live in the helpers.
- **Blank lines between logical blocks**: after guard clauses, before `return`, around
  loops and multi-line statements, between declarations and actions. Biome cannot add
  them, so add them yourself; Biome keeps them.
- **Names over comments.** Prefer a well-named helper or variable to a comment that
  explains a block. Keep comments for the *why*, not the *what*.
- **Name what a value is.** For example, a graph node name is a node, not a state:
  `nextNode`, not `nextState`.

## TypeScript

- `strict` mode; no `any` (use `unknown` and narrow, or a precise type).
- Only erasable syntax (`erasableSyntaxOnly`): no `enum`, `namespace` or constructor
  parameter properties. For a closed set of values use an `as const` array and a union
  type (see `src/orchestrator/roles/role-ids.ts`).
- Import local files with the `.ts` extension: `import { x } from "./x.ts"`.
- Use `import type` for type-only imports.
- Role ids are `RoleId`, never a plain `string`. A new role needs both `roles/<id>.md`
  and an entry in `ROLE_IDS`; `tests/roles.test.ts` checks they match.

## Tooling

- Lint and format with **Biome only**. Do not add ESLint or Prettier.
- Tests use **vitest** and live in `tests/`. Add or update tests for behavior you change.
- Do not add dependencies without a clear need; prefer Node built-ins.

## Agents and providers

- Never require or read API keys. Child processes get an environment without them
  (`src/adapters/env.ts`).
- The orchestrator talks to agent CLIs only through `AgentAdapter`
  (`src/adapters/types.ts`). Provider-specific code stays in `src/adapters/<id>.ts`.
- Nodes never call `interrupt()` except the gate and pause nodes; a role node returns
  `pause` and the router sends the graph to `await_human`.

## Documentation

`docs/ARCHITECTURE.md` must always describe the code as it is. Update it in the same change
whenever you:

- add, remove or rename a file in `src/`, or change what a file is responsible for;
- add a graph node, gate or edge, or change how the router picks the next node;
- change the state fields, the journal, the error classes or how resume works;
- add or change a CLI command, a role, a template or a setting in `pipelines/default.yaml`;
- add an adapter or change the `AgentAdapter` interface;
- change anything else a reader would need to understand how Batonix works.

Update the affected sections, tables and diagrams, not only the text. If a change makes
part of the document wrong and you cannot fix it, say so in your report.

## Git

- Do not commit, push or create branches unless asked.
- Do not edit generated product repos or their `.batonix/` folders as part of a code change.
