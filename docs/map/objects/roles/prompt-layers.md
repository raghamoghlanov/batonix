---
type: object
cluster: roles
universe: live
status: verified
verified: 2026-12-16 @ c31a8cf
entity: packages/orchestrator/src/roles/prompts.ts
description: The task text built for each agent run, and its discussion variants.
---

# Prompt layers

An agent gets its instructions from four layers; `prompts.ts` builds the fourth, the task
text for one run.

| Layer | Where | How it reaches the agent |
|---|---|---|
| 1. Shared project rules | `AGENTS.md` in the product repo | Claude Code reads `CLAUDE.md`, Gemini-based agents `GEMINI.md`, both symlinks to it |
| 2. Role | `roles/<id>.md` | system prompt addition |
| 3. Document template | `<product>/.batonix/templates/<template>.md` | named by absolute path in the task |
| 4. Task for this run | `prompts.ts` | the prompt (`-p`) |

## Why this shape

Layers 1 to 3 are stable across runs; only layer 4 changes. Templates are copied into
`.batonix/` (outside the product history) and named by absolute path, so a task stage
working in a worktree finds them too. A stage the human talks to (the idea discussion)
changes only the endings: the reply the human reads instead of a short report.

## Shape

- `StageBrief`: `inputs`, `outputs`, absolute `templatePath`, `notes`, optional
  `conversation`. `packages/orchestrator/src/roles/prompts.ts:7-22`
- `taskPrompt(title, brief, { feedback, problems, pipelineBrief })`: the full task, built
  from sections (inputs, outputs, notes, the pipeline's `brief`, feedback, problems, closing).
  `packages/orchestrator/src/roles/prompts.ts:27-46`
- Continuations of an existing session: `interruptedPrompt` (after a failure),
  `qualityPrompt` (after failed validation), `revisionPrompt` (after feedback),
  `discussionPrompt` (the human's answer in a conversation).
  `packages/orchestrator/src/roles/prompts.ts:127-168`
- Templates copied into `.batonix/templates/`, all but `AGENTS.md`.
  `packages/workspace/src/project.ts:207-214`

## Connected to

- **owns:** `StageBrief`, `Conversation`
- **owned-by:** `nodes/stage-runner.ts`, which picks the prompt for each run mode
  (`packages/orchestrator/src/nodes/stage-runner.ts:270-293`)
- **joins:** [role](role.md) (layer 2), [product-docs](../artifacts/product-docs.md) (layer 3),
  [pipeline-settings](pipeline-settings.md) (`brief`)
- **looks-like-but-is-not:** the role's `instructions` (layer 2, the same every run).

## If you change this

- **Hits:** every stage run; `packages/orchestrator/tests/prompts.test.ts`; `apps/cli/tests/pipeline.test.ts`, which
  asserts on prompt text the fake agent logs (the brief, feedback, validation problems); task stages that fill
  `notes` (`nodes/task-role-nodes.ts`).
- **Does not hit:** the role files, the templates, the adapters' command lines.

## Surfaces

| Surface | Role |
|---|---|
| `nodes/stage-runner.ts` | Builds the prompt for each run |
| The agent | Reads it |

## See

- Source: `packages/orchestrator/src/roles/prompts.ts`
