# Project rules for all agents

This repository is built by an automated software factory. Agents with different
roles (BA, Architect, Developer, QA, Security…) work on it in turn.
They communicate only through files in the repository.

## Documents

- All documents are written in English, in Markdown.
- `docs/00-idea.md` is the customer's original idea. Do not change it.
- Write only to the files named in your task.
- If a document has template headings "## …", keep them verbatim.
- The `.batonix/` folder belongs to the orchestrator: you may read it (templates are in
  `.batonix/templates/`), but must not change it.

## Code

- `batonix.yaml` in the repo root names the shell commands the orchestrator runs:
  `install` (optional), `check` (lint and type checks) and `test` (all tests, once, no
  watch mode). A task is done only when they all succeed.
- The orchestrator runs these commands with the tools installed on the machine, as they
  are. Do not install, upgrade or switch system tools (nvm, brew, global npm packages,
  other runtimes): such changes do not reach the orchestrator. If the project cannot work
  with what is installed, say so in your final reply.
- Tests check the product's behaviour, never the machine (no tests of tool or runtime
  versions).
- Each task is built on its own branch (`task/T-NNN`) in its own git worktree, then
  reviewed and merged.
- Tests for a task are written by QA before the implementation. Developers must not
  change them: the orchestrator rejects a change to them.

## Code (JS/TS)

- Linting and formatting: Biome only (`biome check --write`). No ESLint or Prettier.
- TypeScript in strict mode.

## Git

- Do not commit yourself: the orchestrator commits the result of each stage.
