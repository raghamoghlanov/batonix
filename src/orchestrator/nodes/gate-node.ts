import { interrupt } from "@langchain/langgraph";
import { gateEnabled } from "../../config.ts";
import { commitAll } from "../../workspace/git.ts";
import { projectAt } from "../../workspace/project.ts";
import type { NextNode } from "../graph/graph.ts";
import type { GateAnswer, GatePayload, TalosStateT, TalosUpdate } from "../graph/state.ts";
import type { RoleId } from "../roles/role-ids.ts";

export interface Gate {
  id: string;
  /** The stage whose output is reviewed; a rejection sends the graph back to it. */
  stage: RoleId;
  artifacts: string[];
  nextNodeOnApprove: NextNode;
}

/** Human-in-the-loop checkpoint: the graph stops until `talos approve|reject`. */
export function makeGateNode(gate: Gate) {
  return (state: TalosStateT): TalosUpdate => {
    if (!gateEnabled(gate.id)) return autoApprove(gate);

    // On resume LangGraph runs this node again and interrupt() returns the answer.
    const answer = interrupt<GatePayload, GateAnswer>(gatePayload(gate));

    commitCustomerEdits(state, gate);

    if (answer.decision === "approve") return approve(gate);

    return reject(gate, answer.comment);
  };
}

function gatePayload(gate: Gate): GatePayload {
  return { kind: "gate", gate: gate.id, stage: gate.stage, artifacts: gate.artifacts };
}

/** The human may have edited the documents while the graph was waiting. */
function commitCustomerEdits(state: TalosStateT, gate: Gate): void {
  commitAll(projectAt(state.projectDir).dir, `gate(${gate.id}): customer edits`);
}

function autoApprove(gate: Gate): TalosUpdate {
  return {
    gates: { [gate.id]: { decision: "approved", auto: true, at: now() } },
    next: gate.nextNodeOnApprove,
  };
}

function approve(gate: Gate): TalosUpdate {
  return {
    gates: { [gate.id]: { decision: "approved", at: now() } },
    next: gate.nextNodeOnApprove,
  };
}

/** The comment reaches the stage's next run as feedback. */
function reject(gate: Gate, comment: string | undefined): TalosUpdate {
  const feedback = comment?.trim() || "The customer rejected the result without a comment.";

  return {
    gates: { [gate.id]: { decision: "rejected", comment: feedback, at: now() } },
    feedback: { [gate.stage]: feedback },
    next: gate.stage,
  };
}

function now(): string {
  return new Date().toISOString();
}
