---
type: object
cluster: roles
universe: live
status: verified
verified: 2026-12-17 @ bc7119f
entity: packages/orchestrator/src/roles/roles.ts
description: "One role: roles/<id>.md (frontmatter and instructions), its RoleId, and the agent and limits the settings give it."
---

# Role

A role (Business Analyst, Developer …) is a markdown file in `packages/assets/roles/`, an id
in `ROLE_IDS`, and a graph node of the same name. `loadRole(id)` turns them into a `RoleSpec`.

## Why this shape

**The file says what the role does; the pipeline says who runs it.** A role file has no
provider or model, so which agent runs a role is written in exactly one place and cannot
drift between files. The frontmatter schema is strict: a leftover `provider:` or `model:` is
an error, not a value nobody reads.

## Shape

- Frontmatter: `id` (must match the file name), `title`, `allowed_tools`, `inputs`,
  `outputs`, `template`, optional `max_attempts` and `timeout_minutes`; the body becomes
  `instructions`. `packages/orchestrator/src/roles/roles.ts:24-33`. The split into
  frontmatter and body is `splitFrontmatter`, which task files share.
  `packages/orchestrator/src/artifacts/frontmatter.ts:4`
- `RoleSpec`: the frontmatter plus `provider`, `model`, `effort` from the
  [pipeline settings](pipeline-settings.md). `packages/orchestrator/src/roles/roles.ts:37-52`
- Limits: `roles.<id>` in the pipeline, else the role file, else `defaults`.
  `packages/orchestrator/src/roles/roles.ts:93-117`
- `ROLE_IDS` (9 roles) and `TASK_ROLE_IDS` (`qa`, `developer`, `reviewer`, which run inside
  the task loop). `packages/core/src/role-ids.ts:6-23`
- `instructions` reach the agent as an addition to its system prompt (Claude:
  `--append-system-prompt`; agy: the opening of the first prompt).
- `assertRoleAgents()` resolves every role and asks its adapter whether the model and effort
  exist, before the graph runs, so a wrong pipeline fails in the first second.
  `packages/orchestrator/src/roles/agent-check.ts:28-60`

## Connected to

- **owns:** `RoleSpec`
- **owned-by:** the [graph](../graph/graph.md) (one node per role)
- **joins:** [pipeline-settings](pipeline-settings.md) (agent, effort, limits),
  [product-docs](../artifacts/product-docs.md) (`template`, `outputs`),
  [prompt-layers](prompt-layers.md) (layer 2)
- **looks-like-but-is-not:** a stage (one *run* of a role, see `docs/CONTEXT.md`); the
  Security role, which is a ghost.

## If you change this

- **Hits:** a new role needs `packages/assets/roles/<id>.md`, an entry in `ROLE_IDS`
  (`packages/orchestrator/tests/roles.test.ts` checks both directions), a node in the
  [graph](../graph/graph.md), and usually a template; a new frontmatter key needs the zod
  schema; `batonix configure` and `batonix doctor` list every role.
- **Does not hit:** adapters; the product repo's `AGENTS.md` (layer 1).

## Surfaces

| Surface | Role |
|---|---|
| `nodes/stage-runner.ts` | Loads the role for every stage run |
| `roles/agent-check.ts` | Checks every role's agent (`batonix run`, `doctor`) |
| The agent | Reads `instructions` as its system prompt |

## See

- Source: `packages/orchestrator/src/roles/roles.ts`, `packages/assets/roles/`
