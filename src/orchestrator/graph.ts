import { END, START, StateGraph } from "@langchain/langgraph";
import { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite";
import type { Project } from "../workspace/project.ts";
import { makeGateNode } from "./gate-node.ts";
import { pauseNode } from "./pause-node.ts";
import { makeRoleNode } from "./role-node.ts";
import { FactoryState, type FactoryStateT } from "./state.ts";

/**
 * The factory pipeline as a LangGraph state machine.
 *
 * Step 1 (walking skeleton): idea → BA → GATE prd → end.
 * Later steps add Designer ‖ Data Analyst → Architect → GATE arch → Tech Lead → …
 * by adding nodes here; roles, adapters and the CLI stay the same.
 *
 * Every node sets `next`; one router sends the graph there, or to the pause
 * node when a stage needs a human (rate limit, login, blocked).
 */
const DESTINATIONS: ("business-analyst" | "gate_prd" | "await_human" | typeof END)[] = [
  "business-analyst",
  "gate_prd",
  "await_human",
  END,
];

const route = (state: FactoryStateT): string => (state.pause ? "await_human" : state.next || END);

export function buildGraph() {
  return new StateGraph(FactoryState)
    .addNode("business-analyst", makeRoleNode("business-analyst", "gate_prd"))
    .addNode(
      "gate_prd",
      makeGateNode({
        id: "prd",
        stage: "business-analyst",
        artifacts: ["docs/01-prd.md"],
        nextNodeOnApprove: END,
      }),
    )
    .addNode("await_human", pauseNode)
    .addEdge(START, "business-analyst")
    .addConditionalEdges("business-analyst", route, DESTINATIONS)
    .addConditionalEdges("gate_prd", route, DESTINATIONS)
    .addConditionalEdges("await_human", route, DESTINATIONS);
}

export function openGraph(project: Project) {
  const checkpointer = SqliteSaver.fromConnString(project.dbPath);
  const graph = buildGraph().compile({ checkpointer });

  return {
    graph,
    config: { configurable: { thread_id: project.threadId } },
    close: () => checkpointer.db.close(),
  };
}
