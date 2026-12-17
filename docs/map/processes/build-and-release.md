---
type: process
universe: live
status: verified
verified: 2026-12-17 @ bc7119f
consumes: []
produces: []
description: "From the workspace to the npm package: Turborepo tasks, the tsdown bundle, the assets copy, CI."
---

# build-and-release

How the monorepo is checked and how the one published package, `batonix`, is built from it.

## Input → Movement → Output

The packages' sources and `@batonix/assets`. Turborepo runs `typecheck`, `test` and the root
Biome and docs tasks; `pnpm build` (run by `prepack`) bundles `apps/cli/src/cli.ts` with every
`@batonix/*` package and copies the assets beside it. The build output, the `dist/` folder of
`apps/cli` (`bin/cli.js`, `roles/`, `templates/`, `pipelines/`), and a tarball with it,
`examples/`, `README.md`, `LICENSE`.

## Why this shape

In the repo, Node 24 runs the `.ts` files directly, so development needs no build; only the
published package is built. Internal packages are `devDependencies` and inlined, so the
published `package.json` needs nothing that is not on npm. `ASSETS_ROOT` is one folder up from
the code both in the sources (`packages/assets`) and in the bundle (`dist/`), so finding assets
needs no check at run time. `typecheck` and `test` depend on `^transit`, a task no package
defines, so they run in parallel yet miss the cache when an imported package changes.

## Steps

| Task | Runs | Depends on | Cached |
|---|---|---|---|
| `typecheck` | `tsc --noEmit` in each package | `^transit` | yes |
| `test` | `vitest run` in each package | `^transit` | yes |
| `build` | `tsdown` in `apps/cli` only | `^build` | `dist/**` |
| `//#biome:check` | `biome ci .` at the root | — | yes |
| `//#biome:fix` | `biome check --write .` at the root | — | no |
| `//#docs:check` | `docs/map/_tools/links.ts` and `index.ts --check` at the root | — | no |

1. Tasks and boundaries: `turbo.json` (strict env mode: only git's author and committer pass
   through). Each package's tag: `packages/*/turbo.json`.
2. Bundle: `entry: bin/cli`, `deps.alwaysBundle: [/^@batonix\//]`, `copy` of the three asset
   folders. `apps/cli/tsdown.config.ts:10-21`
3. Package: `bin`, `files`, `prepack` (build, copy `README.md` and `LICENSE` in), `postpack`
   (remove them). `apps/cli/package.json:26-40`
4. Assets found one folder up from the code: `packages/assets/src/index.ts:8`. The version,
   `BATONIX_VERSION`, is read from `package.json`, which tsdown inlines into the bundle.
   `apps/cli/src/version.ts:4`
5. Shared settings: every `tsconfig.json` extends `packages/typescript-config/base.json`
   (`strict`, `erasableSyntaxOnly`, `noEmit`, …); `biome.json` lints and formats the whole repo.
6. CI: `turbo boundaries`, `turbo run //#biome:check //#docs:check typecheck test build`,
   `pnpm --filter batonix pack --dry-run`; `.turbo/cache` kept between runs.

## If you change this

- **Hits:** a new task needs `turbo.json` and the task table above; a new asset
  folder needs `copy` here and a path in `packages/assets/src/index.ts`; a new npm dependency of
  any bundled package must be in `apps/cli/package.json` `dependencies`.
- **Does not hit:** how Batonix runs in the repo (`pnpm batonix` runs the sources).

## Surfaces

| Surface | Role |
|---|---|
| CI | Runs every check and a dry-run pack |
| npm users | Install the bundle |

## See

- Source: `apps/cli/tsdown.config.ts`, `turbo.json`, `.github/workflows/ci.yml`
