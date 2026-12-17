# map: the Batonix system map

What the parts of Batonix are, how they move, and what else moves when you change one.
The code is the source of truth: a card cites it by `path:line` and never restates it at
length. If a card and the code disagree, the code wins and the card is fixed.

This file is the map's entry. There is no `map/AGENTS.md`: the root `AGENTS.md` routes here in
one hop, and a second `AGENTS.md` would be a second entry file and a third meaning of that name.

## How to walk it

1. Open the `_index.md` of the cluster you need (below). One line per card, with its status.
2. Open only the cards your change touches. Never load all of `objects/`.
3. Follow a card's **If you change this** to the next card, and its **See** to the code.

About to change something? Start at [effects/](effects/CONTEXT.md): it names the cards to open.

## Clusters

| Cluster | Holds |
|---|---|
| [objects/graph/](objects/graph/_index.md) | The LangGraph graph and its state |
| [objects/roles/](objects/roles/_index.md) | Roles, the prompts built for them, the settings that pick their agents |
| [objects/artifacts/](objects/artifacts/_index.md) | What the agents write and how it is checked |
| [objects/agents/](objects/agents/_index.md) | The adapter contract and one adapter per agent CLI |
| [objects/workspace/](objects/workspace/_index.md) | The product repo, its worktrees, commands, journal and usage ledger |
| [objects/kernel/](objects/kernel/_index.md) | Errors and terminal output, shared by every layer |
| [processes/](processes/_index.md) | The movements: run, stage, task loop, interrupts, resume, agent launch, budget, commands, build |
| [effects/](effects/CONTEXT.md) | If you change X, open these cards |

## Status

`status:` in a card's frontmatter: `stub` (named, not filled yet) → `verified` (checked against the commit in `verified:`) → `stale` (the code moved
since). Universes (`live`, `leftover`, `ghost`) and name collisions: [../CONTEXT.md](../CONTEXT.md).
Card shape and fields: [_meta/schema.md](_meta/schema.md).

## Tools

- `node docs/map/_tools/index.ts`: rewrites every `_index.md`. Run it after adding a card
  or changing its title, description or status.
- `pnpm docs:check`: every link and citation resolves to a file git would commit, and every
  `_index.md` is current.
