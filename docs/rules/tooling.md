# Tooling and tests

Which tools the repo uses and how a change is checked.

- Lint and format with **Biome only**. Do not add ESLint or Prettier.
- Tests use **vitest** and live in the `tests/` folder of the package they test. Add or
  update tests for behavior you change.
- Do not add dependencies without a clear need; prefer Node built-ins.
- Node 24+ runs the `.ts` files directly, so development needs no build step. Only the npm
  package is built (`pnpm build`, run by `prepack`).

## Never check a change with a real `batonix run`

It spends the owner's subscription. The end-to-end tests
(`apps/cli/tests/pipeline.test.ts`) run the whole graph with a fake `claude`
(`@batonix/fake-agent`) instead. When you change how the graph, a stage or the task loop
behaves, add or extend a scenario there. How the fake agent works and how to run the cheap
smoke run: [guides/testing-without-subscription.md](../guides/testing-without-subscription.md).
