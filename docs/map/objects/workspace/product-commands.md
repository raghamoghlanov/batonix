---
type: object
cluster: workspace
universe: live
status: verified
verified: 2026-12-16 @ c31a8cf
entity: packages/workspace/src/product-commands.ts
description: "The product's batonix.yaml: install, check and test commands, and how they run."
---

# Product commands

`batonix.yaml` in the product root: the contract between Batonix and the product it builds.

```yaml
install: npm ci          # optional
check: npm run check     # lint and type checks
test: npm test           # all tests, once, no watch mode
```

## Why this shape

Batonix knows nothing about the product's language or tools. The setup task (T-001) writes
these three commands, and from then on the Developer's stage is done only when they pass, so
the check is the product's own and needs no LLM.

## Shape

- Schema (zod): `install` optional, `check`, `test`. `packages/workspace/src/product-commands.ts:15-25`
- `readProductCommands(dir)`. `packages/workspace/src/product-commands.ts:35-53`
- `runProductCommand(dir, command)`: `sh -c`, `CI=true`, the [child environment](../agents/child-env.md),
  the `command_timeout_minutes` limit; returns `ok` and the last 40 lines of output.
  `packages/workspace/src/product-commands.ts:55-68`
- `commandProblem(name, command, result)`: a failure as a problem for the agent.
  `packages/workspace/src/product-commands.ts:70`

## Connected to

- **owns:** `ProductCommands`, `CommandResult`
- **owned-by:** the QA and developer stages (`nodes/task-role-nodes.ts`)
- **joins:** [task-file](../artifacts/task-file.md) (T-001 writes it), [product-repo](product-repo.md),
  [pipeline-settings](../roles/pipeline-settings.md) (`command_timeout_minutes`)
- **looks-like-but-is-not:** this repo's `pnpm check` / `pnpm test`.

## If you change this

- **Hits:** the QA and developer stages in `nodes/task-role-nodes.ts`; the Tech Lead, QA and
  Developer role files, which tell agents about `batonix.yaml`; the fake agent's setup task;
  `packages/workspace/tests/product-commands.test.ts`.
- **Does not hit:** document stages; the Reviewer, which reads the report, not the commands.

## Surfaces

| Surface | Role |
|---|---|
| Developer agent (T-001) | Writes `batonix.yaml` |
| `nodes/task-role-nodes.ts` | Runs the commands: QA's tests must fail, the Developer's must pass |

## See

- Source: `packages/workspace/src/product-commands.ts`
