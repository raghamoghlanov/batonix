# Monorepo

How packages depend on each other. What each package holds:
[AGENTS.md, Where code lives](../../AGENTS.md#where-code-lives).

- Use **pnpm** (the version in `packageManager`), never npm or yarn, inside the repo.
- A package declares every dependency it imports in its own `package.json`. Shared
  versions live in the `catalog` of `pnpm-workspace.yaml`: write `"catalog:"`, not a
  version. Internal packages are `"workspace:*"`. A dependency that runs an install script
  must be allowed in `allowBuilds` there.
- Import another package by name and subpath (`@batonix/core/errors`), never by a relative
  path out of the package. A module others may import gets its own entry in `exports`; do
  not add barrel files.
- Respect the layers: `core` uses only `assets`; `adapters` uses `core`; `workspace` uses
  `core` and `assets`; `orchestrator` uses all four; only `apps/cli` uses `fake-agent`;
  no package uses `apps/`. `turbo boundaries` enforces this in CI (`pnpm boundaries`).
- Tasks live in the packages (`typecheck`, `test`, `build` scripts); root scripts only
  start `turbo run`, or are root tasks (`//#...`) in `turbo.json`. A new task goes into
  `turbo.json` with its `dependsOn` and outputs.
- Code that runs in the bundle must not assume the repo layout: find assets through
  `@batonix/assets`, not with paths like `../../packages/...`.
