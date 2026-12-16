---
type: process
universe: live
status: verified
verified: 2026-12-16 @ c31a8cf
consumes: [../objects/graph/graph-state.md, ../objects/artifacts/product-docs.md]
produces: [../objects/graph/graph-state.md]
description: "Gates, the idea discussion and pauses: how the graph stops for a human and takes the answer back."
---

# human-interrupts

The three ways the graph stops for a human (a gate, the idea discussion, a pause) and how the
answer gets back into it.

## Input → Movement → Output

A node calls `interrupt(payload)`; LangGraph saves the state and `invoke` returns. The runner
reads the payload with `inspect()`, asks the human (or prints the command to type and exits),
and resumes with `Command({ resume: answer })`, which reruns the node so that `interrupt()`
returns the answer. The state records the decision and `next` points to where the graph
continues.

## Why this shape

Only the gate, discussion and pause nodes call `interrupt()`. A role node that needs a human
returns `pause`, and the router sends the graph to the one shared `await_human` node, so
every pause is answered the same way. The node reruns on resume, so anything before
`interrupt()` must be safe to repeat. The human may edit the documents by hand while the graph
waits: the node commits those edits before it acts on the answer.

## Steps

1. Gate (`gate_prd`, `gate_arch`, `gate_tasks`): disabled in `gates:` → auto-approved;
   else `interrupt`; then commit the human's edits; `approve` → `nextNodeOnApprove`; `reject`
   → the comment into `feedback[stage]`, back to that stage.
   `packages/orchestrator/src/nodes/gate-node.ts:18-66`
2. Discussion (`discuss_idea`, only with `--discuss`, never switched off): `interrupt` with
   the Product Strategist's reply; commit edits; `reply` → `feedback`, back to the Product
   Strategist in the same session; `accept` → `gates.idea = approved` → `business-analyst`.
   `packages/orchestrator/src/nodes/discussion-node.ts:29-77`
3. Pause (`await_human`): `interrupt(state.pause)`; `abort` → END; `retry` on `blocked` →
   fresh attempts in the journal; then `next` = the stage, which continues its session.
   `packages/orchestrator/src/nodes/pause-node.ts:7-29`
4. The runner's answer, by payload kind: `askGate` (`[a]pprove [e]dit [r]eject [q]uit`),
   `askDiscussion` (a `You >` prompt; exits without asking while over the budget),
   `askToWait` (`rate_limit`, `auth`), `askBlocked`. Without a terminal each prints the
   commands and exits. `apps/cli/src/runner.ts:105-379`

## If you change this

- **Hits:** `apps/cli/src/runner.ts` and the CLI commands that answer stops (`approve`,
  `reject`, `reply`, `abort`, `resume`); the payload types in [graph-state](../objects/graph/graph-state.md);
  gate and discussion scenarios in `apps/cli/tests/pipeline.test.ts`.
- **Does not hit:** the stage runner; adapters.

## Surfaces

| Surface | Role |
|---|---|
| The human | Approves, rejects, replies, waits, retries |
| `batonix approve` / `reject` / `reply` / `abort` / `resume` | Answer from a script |

## See

- Objects: [graph-state](../objects/graph/graph-state.md), [graph](../objects/graph/graph.md)
- Source: `packages/orchestrator/src/nodes/gate-node.ts`, `apps/cli/src/runner.ts`
