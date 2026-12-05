# Project rules for all agents

This repository is built by an automated software factory. Agents with different
roles (BA, Architect, Developer, QA, Security…) work on it in turn.
They communicate only through files in the repository.

## Documents

- All documents are written in English, in Markdown.
- `docs/00-idea.md` is the customer's original idea. Do not change it.
- Write only to the files named in your task.
- If a document has template headings "## …", keep them verbatim.
- The `.factory/` folder belongs to the orchestrator: you may read it (templates are in
  `.factory/templates/`), but must not change it.

## Code (JS/TS)

- Linting and formatting: Biome only (`biome check --write`). No ESLint or Prettier.
- TypeScript in strict mode.
- Tests in `tests/` are written by QA; developers do not change them.

## Git

- Do not commit yourself: the orchestrator commits the result of each stage.
