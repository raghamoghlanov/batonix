# Schema: the card types of the system map

A closed set. A card that fits neither type does not belong in the map.

## Types

| Type | What it is | Lives in | Template |
|---|---|---|---|
| `object` | A noun: a type, a file on disk, a module with one job | `objects/<cluster>/` | [object.md](../_templates/object.md) |
| `process` | A movement that actually runs: input → steps → output | `processes/` | [process.md](../_templates/process.md) |

## Frontmatter

| Field | Types | Values |
|---|---|---|
| `type` | both | `object` or `process` |
| `cluster` | object | `graph`, `roles`, `artifacts`, `agents`, `workspace`, `kernel` |
| `universe` | both | `live`, `leftover`, `ghost` |
| `status` | both | `stub`, `verified`, `stale` |
| `verified` | both | `<YYYY-MM-DD> @ <short commit>`, set only with `status: verified` |
| `entity` | object | The owning file, relative to the repo root |
| `description` | both | One line; it becomes the card's line in `_index.md` |
| `consumes`, `produces` | process | Lists of object cards, as relative `.md` paths |

## Rules

- File names are kebab-case and name the thing, not the file: `graph-state.md`, not `state-ts.md`.
- The first heading is the thing's name.
- A card is `verified` only with a date, a commit and citations. A confident wrong date is worse
  than `stale`.
- **If you change this** lists first-order effects only, as **Hits** / **Does not hit**.
- A new card is a copy of its template.
