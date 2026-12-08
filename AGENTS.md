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

The repo is a pnpm workspace run by Turborepo: one app (`apps/cli`, the published `batonix`
package) and internal packages in `packages/`.

How it works, file by file: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Read it before
changing `packages/orchestrator/` or `apps/cli/src/runner.ts`; section 16 covers the
monorepo, the Turborepo tasks and the build.

| Path | Contents |
|---|---|
| `apps/cli/` | `batonix`: `src/cli.ts` (entry point), `src/runner.ts` (drives the graph, answers gates and pauses), `examples/`, `scripts/` (fake and smoke runs), e2e tests |
| `packages/orchestrator/` | `graph/` (graph, state), `nodes/` (stage runner, document and task stages, task loop, gate, pause), `roles/` (loading, prompts), `artifacts/` (validation, task files, review reports, frontmatter), budget, usage report |
| `packages/adapters/` | One `AgentAdapter` implementation per agent CLI, and the registry |
| `packages/workspace/` | Product repo, git helpers, task worktrees, product commands (`batonix.yaml`), stage journal, usage ledger |
| `packages/core/` | Shared kernel: errors, role ids, the `AgentAdapter` interface, pipeline settings, child env, terminal output |
| `packages/assets/` | `roles/` (one markdown file per role), `templates/` (artifact templates and the product-repo `AGENTS.md`), `pipelines/` (`default.yaml`, `smoke.yaml`) |
| `packages/fake-agent/` | The fake `claude` used by the e2e tests and `pnpm fake` |
| `packages/typescript-config/` | The shared `base.json` |
| `packages/*/tests/`, `apps/cli/tests/` | vitest tests, next to the code they test |

## Commands

```bash
pnpm install    # once, and after any package.json change
pnpm check      # biome check --write + turbo run typecheck
pnpm test       # turbo run test (vitest in every package)
```

Both must pass before you report a task as done. When you touch package dependencies,
`exports` or `turbo.json`, also run `pnpm boundaries`. Node 24+ runs the `.ts` files
directly, so development needs no build step. Only the npm package is built (`pnpm build`,
run by `prepack`): tsdown bundles `apps/cli/src/cli.ts` and the internal packages into
`apps/cli/dist/bin/cli.js`, which `bin` points to, and copies the assets into `dist/`.

Do not check a change with a real `batonix run`: it spends the owner's subscription. The
end-to-end tests (`apps/cli/tests/pipeline.test.ts`) run the whole graph with a fake
`claude` (`@batonix/fake-agent`) instead. When you change how the graph, a stage or the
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
  type (see `packages/core/src/role-ids.ts`).
- Import local files with the `.ts` extension: `import { x } from "./x.ts"`.
- Use `import type` for type-only imports.
- Role ids are `RoleId`, never a plain `string`. A new role needs both
  `packages/assets/roles/<id>.md` and an entry in `ROLE_IDS` (`packages/core/src/role-ids.ts`);
  `packages/orchestrator/tests/roles.test.ts` checks they match.

## Tooling

- Lint and format with **Biome only**. Do not add ESLint or Prettier.
- Tests use **vitest** and live in the `tests/` folder of the package they test. Add or
  update tests for behavior you change.
- Do not add dependencies without a clear need; prefer Node built-ins.

## Monorepo

- Use **pnpm** (the version in `packageManager`), never npm or yarn, inside the repo.
- A package declares every dependency it imports in its own `package.json`. Shared
  versions live in the `catalog` of `pnpm-workspace.yaml`: write `"catalog:"`, not a
  version. Internal packages are `"workspace:*"`.
- Import another package by name and subpath (`@batonix/core/errors`), never by a relative
  path out of the package. A module others may import gets its own entry in `exports`; do
  not add barrel files.
- Respect the layers: `core` uses only `assets`; `adapters` uses `core`; `workspace` uses
  `core` and `assets`; `orchestrator` uses all four; only `apps/cli` uses `fake-agent`;
  no package uses `apps/`. `turbo boundaries` enforces this in CI.
- Tasks live in the packages (`typecheck`, `test`, `build` scripts); root scripts only
  start `turbo run`. A new task goes into `turbo.json` with its `dependsOn` and outputs.
- Code that runs in the bundle must not assume the repo layout: find assets through
  `@batonix/assets`, not with paths like `../../packages/...`.

## Agents and providers

- Never require or read API keys. Child processes get an environment without them
  (`packages/core/src/child-env.ts`).
- The orchestrator talks to agent CLIs only through `AgentAdapter`
  (`packages/core/src/agent.ts`). Provider-specific code stays in
  `packages/adapters/src/<id>/<id>.ts`.
- Nodes never call `interrupt()` except the gate, discussion and pause nodes; a role node returns
  `pause` and the router sends the graph to `await_human`.

## Documentation

`docs/ARCHITECTURE.md` must always describe the code as it is. Update it in the same change
whenever you:

- add, remove or rename a file in a package's `src/`, or change what a file is
  responsible for;
- add, remove or rename a package, change what it exports or which packages it uses;
- add a graph node, gate or edge, or change how the router picks the next node;
- change the state fields, the journal, the error classes or how resume works;
- add or change a CLI command, a role, a template, a setting in
  `packages/assets/pipelines/default.yaml`, a Turborepo task or the build;
- add an adapter or change the `AgentAdapter` interface;
- change anything else a reader would need to understand how Batonix works.

Update the affected sections, tables and diagrams, not only the text. If a change makes
part of the document wrong and you cannot fix it, say so in your report.

## Git

- Do not commit, push or create branches unless asked.
- Do not edit generated product repos or their `.batonix/` folders as part of a code change.
