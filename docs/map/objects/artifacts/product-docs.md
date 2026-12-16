---
type: object
cluster: artifacts
universe: live
status: verified
verified: 2026-12-16 @ c31a8cf
entity: packages/orchestrator/src/artifacts/validate.ts
description: The documents the roles write in a product repo, and how each is checked against its template.
---

# Product documents

The documents the document stages write in the product repo (`docs/00-idea.md`,
`docs/01-prd.md`, `docs/02-ux-spec.md`, `docs/03-data-model.md`, `docs/04-architecture.md`), each
shaped by a template in `packages/assets/templates/`. These are product-repo paths, not this
repo's `docs/`.

## Why this shape

The orchestrator, not the agent, decides whether a stage is done: the agent may say "done",
but the stage ends only when this check passes. The check needs no LLM: the file exists, is
not almost empty, and has every `## ` heading of its template with some text under it
(`<!-- … -->` hints do not count). The template is therefore both the agent's instructions
(layer 3) and the acceptance test.

## Shape

- `validateArtifact(projectDir, outputPath, templatePath)`: returns the problems; empty means
  accepted. `packages/orchestrator/src/artifacts/validate.ts:9-25`
- `missingTemplateSections(text, template)`, reused for every task file.
  `packages/orchestrator/src/artifacts/validate.ts:27-32`
- `sectionText(markdown, heading)`, reused by the review report.
  `packages/orchestrator/src/artifacts/validate.ts:34`
- Which output a role writes and which template applies: the role file's `outputs` and
  `template`; an output ending in `/` is a folder of [task files](task-file.md).
  `packages/orchestrator/src/nodes/role-node.ts:63-72`

## Connected to

- **owns:** nothing
- **owned-by:** document stages (`nodes/role-node.ts`)
- **joins:** [role](../roles/role.md) (`outputs`, `template`), [prompt-layers](../roles/prompt-layers.md)
  (layer 3), [task-file](task-file.md), [review-report](review-report.md)
- **looks-like-but-is-not:** `packages/assets/templates/AGENTS.md`, which is copied into the
  product repo as its rules (layer 1), not checked as an artifact.

## If you change this

- **Hits:** a new `## ` heading in a template becomes required for every future run of that
  role; the fake agent fills every section of the template it finds, so the end-to-end tests keep
  passing without a change there; `packages/orchestrator/tests/validate.test.ts`.
- **Does not hit:** documents already accepted in existing product repos (they are not
  re-checked); gates, which only show the files.

## Surfaces

| Surface | Role |
|---|---|
| Document-stage agents | Write |
| `nodes/role-node.ts` | Validates |
| The human at a gate | Reads, may edit |

## See

- Source: `packages/orchestrator/src/artifacts/validate.ts`, `packages/assets/templates/`
