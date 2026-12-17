---
type: object
cluster: workspace
universe: live
status: verified
verified: 2026-12-16 @ c31a8cf
entity: packages/workspace/src/project.ts
description: "One repo per idea under ~/batonix-workspace: created, found and removed, and what is on disk in it."
---

# Product repo

`Project`: the git repo `batonix run` creates for one idea, `~/batonix-workspace/<name>/`
(the `workspace` setting). Agents write documents and code in it; Batonix keeps its own state
in its `.batonix/` folder.

## Why this shape

There is no central database: each project holds its own state in `.batonix/`, so
`batonix list` finds projects by scanning the workspace for that folder, and deleting the repo
deletes everything. `.batonix/` is git-ignored, so the product history holds only what the
agents and the human wrote. Task worktrees live *next to* the repo (`<name>.worktrees/`), not
inside it, so the product's own tools never see them.

## Shape

- `Project`: `slug`, `dir`, `batonixDir`, `dbPath` (`checkpoints.db`), `threadId` (= slug).
  `packages/workspace/src/project.ts:22-36`
- `resolveProject(arg)`: a path, a name in the workspace, the current folder, or the only
  project. `packages/workspace/src/project.ts:39`
- `readIdea(arg, { discuss })`: a file, or with `--discuss` the argument text itself.
  `packages/workspace/src/project.ts:135`
- `initProject`: folders and `git init`; the idea into `docs/00-idea.md` (with `--discuss`
  into `docs/00-idea-raw.md`); `AGENTS.md` from the template with `CLAUDE.md` and `GEMINI.md`
  symlinks to it; `.gitignore`; templates into `.batonix/templates/`; the first commit.
  `packages/workspace/src/project.ts:161-214`
- `projectFolders`, `removeProject`: the repo and its `<name>.worktrees/`.
  `packages/workspace/src/project.ts:90-107`

On disk:

```
<name>/
  docs/00-idea.md … docs/04-architecture.md, docs/tasks/, docs/reports/   product documents
  batonix.yaml               product commands (written by task T-001)
  AGENTS.md, CLAUDE.md -> AGENTS.md, GEMINI.md -> AGENTS.md
  .batonix/                  not in git
    checkpoints.db           graph state
    journal.json             stage journal
    usage.jsonl              usage ledger
    templates/*.md           document templates (prompt layer 3)
    runs/<stage>.jsonl       raw agent output, for batonix logs
<name>.worktrees/T-NNN/      the task in progress
```

Cleaning up:

| Goal | What to delete |
|---|---|
| Remove a project completely | `batonix remove <name>`: deletes the product repo folder (`~/batonix-workspace/<name>`) and `<name>.worktrees/` next to it |
| Run a project's pipeline again from the start, keeping the git history | `.batonix/checkpoints.db` and `.batonix/journal.json`; the next `batonix resume` starts from the first stage |
| Free space from old agent logs | `.batonix/runs/*.jsonl` |

## Connected to

- **owns:** the `.batonix/` files: [graph-state](../graph/graph-state.md) snapshot,
  [journal](journal.md), [usage-ledger](usage-ledger.md), templates, run logs
- **owned-by:** `@batonix/workspace`
- **joins:** [task-worktree](task-worktree.md), [product-docs](../artifacts/product-docs.md),
  [product-commands](product-commands.md), [pipeline-settings](../roles/pipeline-settings.md)
  (`workspace`)
- **looks-like-but-is-not:** this repo. A product repo's `AGENTS.md` and `docs/` are the
  product's, not Batonix's.

## If you change this

- **Hits:** a new file in `.batonix/` or the repo layout: `initProject`, `batonix remove`
  (`apps/cli/src/remove.ts`), `packages/workspace/tests/project.test.ts`; every existing
  project on disk, which keeps the old layout.
- **Does not hit:** the graph and its nodes, which only take `Project` paths.

## Surfaces

| Surface | Role |
|---|---|
| `batonix run`, `remove`, `list`, `status` | Create, delete, find |
| Every node | Reads `project.dir`, `batonixDir` |
| The human | Reads and edits the product repo between stages |

## See

- Source: `packages/workspace/src/project.ts`
