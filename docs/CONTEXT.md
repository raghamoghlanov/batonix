# docs: how the Batonix docs are organized

Everything a person or an agent needs to understand or change Batonix, besides the code.
The code is the source of truth; these files cite it.

| Folder / file | Holds | Open it when |
|---|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | The overview: the pipeline, the layers, one run end to end | You need the big picture |
| [guides/](guides/) | How-to guides: the LangGraph primer, adding a stage, testing without a subscription | You are new to LangGraph, add a stage, or test a change |
| [rules/](rules/) | The rules for changing this repo, one file per topic | `AGENTS.md` routes you to one |
| [map/](map/CONTEXT.md) | The system map: one card per noun and per movement, and what a change hits | You are about to change a part of the code |

## Universes

- **live**: in force. Implement and cite against it.
- **leftover**: still present, no longer the main path.
- **ghost**: named, not built. Do not implement against it. Today: the **Security** role and
  the **final merge gate**. Older text names them, but there is no `roles/security.md`,
  no `security` in `ROLE_IDS` and no such node in `graph.ts`.

## Names that collide

| Name | In this repo | Elsewhere |
|---|---|---|
| `AGENTS.md` | Root: rules for agents changing Batonix | `packages/assets/templates/AGENTS.md`: copied into every product repo, rules for agents building the product |
| `docs/` | This folder | `docs/` in a product repo: `00-idea.md`, `01-prd.md` … `tasks/`, `reports/`, which the agents write |
| workspace | `@batonix/workspace`, the package (`packages/workspace/`) | The pnpm workspace (the monorepo); `~/batonix-workspace/`, where product repos are created |
| pipeline | A settings file: `packages/assets/pipelines/default.yaml`, `smoke.yaml` | The order of roles, which lives in `packages/orchestrator/src/graph/graph.ts` |
| role / stage / node | A role (`RoleId`, `roles/<id>.md`) is run as a stage by a graph node of the same name | Not every node is a stage: `gate_*`, `discuss_idea`, `pick_task`, `merge_task`, `await_human` run no role |
