---
type: object
cluster: graph
universe: live
status: verified
verified: 2026-12-17 @ bc7119f
entity: packages/orchestrator/src/graph/graph.ts
description: "The LangGraph graph: its nodes, edges, the router that picks the next node, and the SQLite checkpointer."
---

# Graph

The Batonix pipeline as one LangGraph `StateGraph`: which nodes exist and where each may go.
`graph.ts` holds no stage logic; it is a list of nodes and one router.

## Why this shape

Every node writes `next` itself and a single router reads it, so the transition logic sits
next to the node logic in `nodes/*-node.ts` and `graph.ts` stays a short list. A node that
needs a human returns `pause`, and the router sends the graph to `await_human` whatever
`next` says: no node but the gate, discussion and pause nodes calls `interrupt()`.

Nodes are added before edges because `addNode` returns a graph whose *type* knows the new
name, and `addConditionalEdges` checks names against it.

## Shape

- `NODE_NAMES`: the `as const` list of all 16 node names; `NodeName` and
  `NextNode = NodeName | END` make a typo in a node name a compile error.
  `packages/orchestrator/src/graph/graph.ts:28-50`
- `route`: `state.pause ? "await_human" : state.next || END`; an empty `next` ends the run.
  `packages/orchestrator/src/graph/graph.ts:54`
- `routeStart`: `product-strategist` when `ideaNeedsDiscussion(projectDir)` (the repo has
  `docs/00-idea-raw.md` but no `docs/00-idea.md`), else `business-analyst`. It reads files, not
  state, so a resumed run with no first checkpoint still starts in the right place.
  `packages/orchestrator/src/graph/graph.ts:56-57`
- `buildGraph`: the nodes, built by the factories in `nodes/`, then one conditional edge per
  node to `DESTINATIONS`. `packages/orchestrator/src/graph/graph.ts:60-127`
- `openGraph(project)`: a `SqliteSaver` on `<product>/.batonix/checkpoints.db`, the compiled
  graph, `thread_id` = the project slug, and `close()`, which every caller must call
  (`runner.ts` does it in `finally`). `packages/orchestrator/src/graph/graph.ts:129-138`

## Nodes

| Node | Created by | What it does |
|---|---|---|
| `product-strategist` | `makeDiscussionRoleNode("product-strategist", "discuss_idea")` | Only with `--discuss`. Rewrites the draft `docs/00-idea.md` from `docs/00-idea-raw.md` and the human's answers, and replies with proposals and questions (kept in `discussionMessage`). |
| `discuss_idea` | `makeDiscussionNode({ id: "idea", stage: "product-strategist", nextNodeOnAccept: "business-analyst" })` | Stops the graph with the agent's reply; a reply goes back to the Product Strategist, acceptance to the BA. |
| `business-analyst` | `makeRoleNode("business-analyst", "gate_prd")` | Writes the PRD (`docs/01-prd.md`). |
| `gate_prd` | `makeGateNode({ id: "prd", stage: "business-analyst", nextNodeOnApprove: "designer" })` | Stops the graph and waits for approve/reject of the PRD. |
| `designer` | `makeRoleNode("designer", "data-analyst")` | Writes the UX spec (`docs/02-ux-spec.md`). |
| `data-analyst` | `makeRoleNode("data-analyst", "architect")` | Writes the data model (`docs/03-data-model.md`). |
| `architect` | `makeRoleNode("architect", "gate_arch")` | Writes the architecture (`docs/04-architecture.md`). |
| `gate_arch` | `makeGateNode({ id: "arch", stage: "architect", nextNodeOnApprove: "tech-lead" })` | Shows the UX spec, data model and architecture together. A rejection goes back to the Architect only. |
| `tech-lead` | `makeRoleNode("tech-lead", "gate_tasks")` | Writes one file per task in `docs/tasks/`. |
| `gate_tasks` | `makeGateNode({ id: "tasks", stage: "tech-lead", nextNodeOnApprove: "pick_task" })` | Review of the task list. Off by default (`gates: { tasks: false }`). |
| `pick_task` | `pickTaskNode` | Picks the next task whose dependencies are merged, opens its worktree, sets `currentTask`. Sends features to `qa`, setup and chore tasks straight to `developer`. No task left → END. |
| `qa` | `makeTaskRoleNode("qa")` | Writes failing tests for the current task. |
| `developer` | `makeTaskRoleNode("developer")` | Implements the task until the product's `install`, `check` and `test` commands pass. |
| `reviewer` | `makeTaskRoleNode("reviewer")` | Writes `docs/reports/review-T-NNN.md` with a verdict: `approve` → `merge_task`, `changes` → back to `developer`. |
| `merge_task` | `mergeTaskNode` | Merges `task/T-NNN` into the base branch, removes the worktree, marks the task done → `pick_task`. |
| `await_human` | `pauseNode` | The shared stop when a stage needs a human: subscription limit, login needed, stage blocked. |

Designer and Data Analyst run one after another, not in parallel: the data model is built
from the screens and flows of the UX spec. Tasks also run one at a time: each still gets its
own worktree and branch, so running several at once later only changes `pick_task`.

```mermaid
graph LR
  START((START)) -- "--discuss" --> PS[product-strategist]
  PS --> DI[discuss_idea]
  DI -- reply --> PS
  DI -- accept --> BA
  START -- "idea file" --> BA[business-analyst]
  BA --> GP[gate_prd]
  GP -- approve --> DS[designer]
  GP -- reject --> BA
  DS --> DA[data-analyst]
  DA --> AR[architect]
  AR --> GA[gate_arch]
  GA -- approve --> TL[tech-lead]
  GA -- reject --> AR
  TL --> GT[gate_tasks]
  GT -- approve --> PICK[pick_task]
  GT -- reject --> TL
  PICK -- feature --> QA[qa]
  PICK -- "setup / chore" --> DEV[developer]
  QA --> DEV
  DEV --> REV[reviewer]
  REV -- changes --> DEV
  REV -- approve --> MERGE[merge_task]
  MERGE --> PICK
  PICK -- "all tasks merged" --> END((END))
  ANY["any role node"] -. "pause != null" .-> WAIT[await_human]
  WAIT -. "next = that stage" .-> ANY
  WAIT -- abort --> END
```

## Connected to

- **owns:** [graph-state](graph-state.md) (compiled with it)
- **owned-by:** `apps/cli/src/runner.ts` (the only caller of `openGraph`)
- **joins:** [role](../roles/role.md) (one node per role), [product-repo](../workspace/product-repo.md) (`dbPath`, `threadId`)
- **looks-like-but-is-not:** [pipeline-settings](../roles/pipeline-settings.md): `default.yaml`
  parametrizes stages (agents, gates, limits) but never their order, which lives only here.

## If you change this

- **Hits:** a new node needs an entry in `NODE_NAMES`, an `addNode` and an
  `addConditionalEdges`; a new role node also a role file and `ROLE_IDS`
  ([role](../roles/role.md)); a new gate a line under `gates:` in `default.yaml`;
  `apps/cli/tests/pipeline.test.ts` scenarios; `batonix status`, which lists stages and gates.
- **Does not hit:** adapters or prompts; existing checkpoints, as long as node names you keep
  are not renamed (a renamed node strands a paused run that recorded the old name).

## Surfaces

| Surface | Role |
|---|---|
| `apps/cli/src/runner.ts` | Opens, invokes and resumes it |
| `nodes/*.ts` | Import `NextNode` for their `next` targets |
| `apps/cli/tests/pipeline.test.ts` | Runs it end to end with the fake agent |

## See

- Source: `packages/orchestrator/src/graph/graph.ts`
