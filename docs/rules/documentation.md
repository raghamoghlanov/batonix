# Keeping the docs true

The docs must always describe the code as it is. Update them in the same change as the code;
if a change makes part of them wrong and you cannot fix it, say so in your report.

## Where a fact lives

- [docs/ARCHITECTURE.md](../ARCHITECTURE.md): the overview only: the pipeline, the layers,
  one run end to end, and pointers into the map.
- [docs/map/](../map/CONTEXT.md): one card per noun (`objects/`) and per movement
  (`processes/`), citing the code by `path:line`.
- [docs/guides/](../guides/): how-to guides.

A card is the home of its facts; `ARCHITECTURE.md` links to the cards instead of repeating
them. A file in a package's `src/` is described on the card that cites it, not in a table of
files.

## When to update

Before you finish a change, open [docs/map/effects/](../map/effects/CONTEXT.md), find the row
for what you changed, and check every card it names: its **Shape** citations, its **If you
change this**, its `verified:` line. A card you checked against your change gets today's date
and the commit it was checked at; one you could not check gets `status: stale`. Then run
`node docs/map/_tools/index.ts`.

Also update `AGENTS.md` (Where code lives) when you add, remove or rename a package;
`docs/ARCHITECTURE.md` when you change the pipeline, the layers or the run its diagrams show;
and `README.md` when a CLI command changes.

Update the affected tables and diagrams, not only the text.

## Check

`pnpm docs:check`: every link and `path:line` citation resolves, and every `_index.md` is
current. CI runs it. A path resolves only if git would commit it, so build output and other
ignored files cannot be cited: name them in prose ("the `dist/` folder of `apps/cli`").
