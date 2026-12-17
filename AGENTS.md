# Batonix: rules for agents changing this repo

For any coding agent (Claude Code, Codex, Gemini CLI, …) that changes **Batonix itself**.
`CLAUDE.md` and `GEMINI.md` are symlinks to this file. Not to be confused with
`packages/assets/templates/AGENTS.md`, which is copied into each generated product repo.

Batonix is a CLI (`batonix`) that turns an idea into a product by running agent CLIs role by
role over a LangGraph state machine, on subscriptions only, never on API keys. A pnpm
workspace run by Turborepo: `apps/cli` (the published package) and internal `packages/`.

## Commands

```bash
pnpm install       # once, and after any package.json change
pnpm check         # biome check --write + turbo run typecheck
pnpm test          # turbo run test (vitest in every package)
pnpm docs:check    # every docs link and code citation resolves
pnpm boundaries    # when you touch dependencies, exports or turbo.json
```

`pnpm check` and `pnpm test` must pass before you report a task as done; `pnpm docs:check`
too when you changed `docs/`.

## Never

- Check a change with a real `batonix run`: it spends the owner's subscription. Use the
  fake-agent end-to-end tests ([rules/tooling.md](docs/rules/tooling.md)).
- Require or read API keys ([rules/agents-and-providers.md](docs/rules/agents-and-providers.md)).
- Write anything in the repo in a language other than English.
- Commit, push or create branches unless asked.
- Leave the docs describing old code ([rules/documentation.md](docs/rules/documentation.md)).

## Where code lives

| Path | Contents |
|---|---|
| `apps/cli/` | `batonix`: commands, the graph driver (`runner.ts`), examples, fake and smoke scripts |
| `packages/orchestrator/` | The graph, its nodes, roles and prompts, artifact checks, budget |
| `packages/adapters/` | One `AgentAdapter` per agent CLI, and the registry |
| `packages/workspace/` | Product repo, git, task worktrees, product commands, journal, usage ledger |
| `packages/core/` | Errors, role ids, the `AgentAdapter` interface, settings, child env, terminal output |
| `packages/assets/` | `roles/`, `templates/`, `pipelines/` |
| `packages/fake-agent/` | The fake `claude` for the end-to-end tests |
| `packages/typescript-config/` | The shared `base.json` every `tsconfig.json` extends |
| `packages/*/tests/` | vitest tests, next to the code they test |

## Where to go

| Task | Open |
|---|---|
| Understand how Batonix works | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), then [docs/CONTEXT.md](docs/CONTEXT.md) |
| Change `packages/orchestrator/` or `apps/cli/src/runner.ts` | [docs/map/CONTEXT.md](docs/map/CONTEXT.md) and the cards you touch |
| Add a stage or a role | [docs/guides/add-a-stage.md](docs/guides/add-a-stage.md) |
| Test without spending the subscription | [docs/guides/testing-without-subscription.md](docs/guides/testing-without-subscription.md) |
| Write or split a function | [docs/rules/functions.md](docs/rules/functions.md) |
| Types, imports, role ids | [docs/rules/typescript.md](docs/rules/typescript.md) |
| Lint, tests, dependencies | [docs/rules/tooling.md](docs/rules/tooling.md) |
| Packages, exports, Turborepo tasks | [docs/rules/monorepo.md](docs/rules/monorepo.md) |
| Adapters, providers, `interrupt()` | [docs/rules/agents-and-providers.md](docs/rules/agents-and-providers.md) |
| What a change hits, which docs to update | [docs/map/effects/CONTEXT.md](docs/map/effects/CONTEXT.md), [docs/rules/documentation.md](docs/rules/documentation.md) |
| Git, language | [docs/rules/git-and-language.md](docs/rules/git-and-language.md) |
