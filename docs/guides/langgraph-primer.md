# LangGraph in 10 minutes

The LangGraph ideas Batonix is built on, for a reader new to the library. How Batonix uses
them: [the graph card](../map/objects/graph/graph.md).

LangGraph is a library that runs a **state graph** (a state machine). Instead of writing
`await ba(); await gate(); await architect();` in a row, we describe nodes and transitions,
and LangGraph runs them and **saves the state after every step**. That is why the process
can be killed at any moment and continued from the same place, or stopped to wait for a
human for as long as needed.

## State

The object the graph carries from node to node. Defined with `Annotation.Root`:

```ts
// state.ts
export const BatonixState = Annotation.Root({
  projectDir: Annotation<string>,
  stages:   Annotation<Record<string, StageStatus>>({ reducer: merge, default: () => ({}) }),
  gates:    Annotation<Record<string, GateRecord>>({ reducer: merge, default: () => ({}) }),
  feedback: Annotation<Record<string, string>>({ reducer: merge, default: () => ({}) }),
  discussionMessage: Annotation<string>({ reducer: (_a, b) => b, default: () => "" }),
  tasks:    Annotation<Record<string, "done">>({ reducer: merge, default: () => ({}) }),
  currentTask: Annotation<CurrentTask | null>({ reducer: (_a, b) => b, default: () => null }),
  pause:    Annotation<PauseInfo | null>({ reducer: (_a, b) => b, default: () => null }),
  next:     Annotation<string>({ reducer: (_a, b) => b, default: () => "" }),
});
```

A **reducer** is the rule for combining a field's old value with what a node returned:

- `merge` combines objects: `{ "business-analyst": "done" }` is added to the existing
  entries instead of replacing them.
- `(_a, b) => b` simply replaces the value.

## Node

A node is an **ordinary function**: it receives the current state, does some work and
returns a **partial update** of the state (only the fields that changed):

```ts
(state) => {
  // ...work...
  return { stages: { "business-analyst": "done" }, next: "gate_prd" };
}
```

LangGraph applies the reducers to the returned fields and gets the new state.

## Edge

Says which node runs next:

- **Plain** `addEdge(A, B)`: after A, always B. We have none: even the entry from `START`
  is conditional (see [the graph card](../map/objects/graph/graph.md)).
- **Conditional** `addConditionalEdges(A, router, destinations)`: after A, the function
  `router(state)` is called and returns the name of the next node. `destinations` lists every
  possible answer (LangGraph needs it to validate the graph and to draw it).
- `START` and `END` are special pseudo-nodes: the beginning and the end.

## Compile, checkpointer, thread_id

```ts
const graph = new StateGraph(BatonixState).addNode(...).addEdge(...).compile({ checkpointer });
await graph.invoke(input, { configurable: { thread_id: "habit-tracker" } });
```

- `compile()` turns the description into a runnable graph.
- The **checkpointer** is where the state is saved after each step. Ours is `SqliteSaver`,
  file `<product repo>/.batonix/checkpoints.db`.
- **thread_id** is the name of a run. One project = one thread (`thread_id` = project name).
  LangGraph uses it to find the saved state.

## invoke and what to pass in

`graph.invoke(input, config)` runs the graph until it reaches `END` or an `interrupt()`.
What goes into `input`:

| `input` | Meaning |
|---|---|
| `{ projectDir: "…" }` | Start a new run with this initial state. |
| `null` | Continue from the last saved step (for example after the process crashed). |
| `new Command({ resume: answer })` | Continue a graph that is stopped at `interrupt()`, passing it the human's answer. |

## interrupt(): stop and wait for a human

A node can call `interrupt(payload)`. What happens:

1. LangGraph saves a checkpoint and **stops the graph**. `invoke` returns. The `payload` is
   stored in the state; the CLI reads it later (`inspect()`).
2. The process may exit. The state is in SQLite.
3. Later someone calls `invoke(new Command({ resume: answer }), config)`.
4. LangGraph **runs the same node again from its very beginning**. This time `interrupt()`
   does not stop the graph: it **returns `answer`**, and the node carries on.

Point 4 matters: the node's code **before** `interrupt()` runs twice. So it must only contain
things that are safe to repeat (in our case, building the `payload`).

## getState: see where the graph is

`graph.getState(config)` returns a snapshot: the state values, the list of nodes still to run
(`snapshot.next`) and pending interrupts (`snapshot.tasks[].interrupts`). Used by
`batonix status`, `approve` and `resume`.
