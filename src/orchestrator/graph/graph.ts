import { END, START, StateGraph } from "@langchain/langgraph";
import { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite";
import type { Project } from "../../workspace/project.ts";
import { makeGateNode } from "../nodes/gate-node.ts";
import { mergeTaskNode } from "../nodes/merge-task-node.ts";
import { pauseNode } from "../nodes/pause-node.ts";
import { pickTaskNode } from "../nodes/pick-task-node.ts";
import { makeRoleNode } from "../nodes/role-node.ts";
import { makeTaskRoleNode } from "../nodes/task-role-nodes.ts";
import { FactoryState, type FactoryStateT } from "./state.ts";

/**
 * The factory pipeline as a LangGraph state machine:
 *
 *   BA → GATE prd → Designer → Data Analyst → Architect → GATE arch → Tech Lead → GATE tasks
 *      → QA Lead (test plan) → task loop → end
 *
 * Task loop, one task at a time, each in its own worktree:
 *
 *   pick_task → [QA, features only] → Developer → Reviewer → merge_task → pick_task
 *                                         ↑______________| changes requested
 *
 * Every node sets `next`; one router sends the graph there, or to the pause
 * node when a stage needs a human (rate limit, login, blocked).
 */
const NODE_NAMES = [
  "business-analyst",
  "gate_prd",
  "designer",
  "data-analyst",
  "architect",
  "gate_arch",
  "tech-lead",
  "gate_tasks",
  "qa-lead",
  "pick_task",
  "qa",
  "developer",
  "reviewer",
  "merge_task",
  "await_human",
] as const;

export type NodeName = (typeof NODE_NAMES)[number];

/** Where a node may send the graph next. */
export type NextNode = NodeName | typeof END;

const DESTINATIONS: NextNode[] = [...NODE_NAMES, END];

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
        nextNodeOnApprove: "designer",
      }),
    )
    .addNode("designer", makeRoleNode("designer", "data-analyst"))
    .addNode("data-analyst", makeRoleNode("data-analyst", "architect"))
    .addNode("architect", makeRoleNode("architect", "gate_arch"))
    .addNode(
      "gate_arch",
      makeGateNode({
        id: "arch",
        stage: "architect",
        artifacts: ["docs/02-ux-spec.md", "docs/03-data-model.md", "docs/04-architecture.md"],
        nextNodeOnApprove: "tech-lead",
      }),
    )
    .addNode("tech-lead", makeRoleNode("tech-lead", "gate_tasks"))
    .addNode(
      "gate_tasks",
      makeGateNode({
        id: "tasks",
        stage: "tech-lead",
        artifacts: ["docs/tasks/"],
        nextNodeOnApprove: "qa-lead",
      }),
    )
    .addNode("qa-lead", makeRoleNode("qa-lead", "pick_task"))
    .addNode("pick_task", pickTaskNode)
    .addNode("qa", makeTaskRoleNode("qa"))
    .addNode("developer", makeTaskRoleNode("developer"))
    .addNode("reviewer", makeTaskRoleNode("reviewer"))
    .addNode("merge_task", mergeTaskNode)
    .addNode("await_human", pauseNode)
    .addEdge(START, "business-analyst")
    .addConditionalEdges("business-analyst", route, DESTINATIONS)
    .addConditionalEdges("gate_prd", route, DESTINATIONS)
    .addConditionalEdges("designer", route, DESTINATIONS)
    .addConditionalEdges("data-analyst", route, DESTINATIONS)
    .addConditionalEdges("architect", route, DESTINATIONS)
    .addConditionalEdges("gate_arch", route, DESTINATIONS)
    .addConditionalEdges("tech-lead", route, DESTINATIONS)
    .addConditionalEdges("gate_tasks", route, DESTINATIONS)
    .addConditionalEdges("qa-lead", route, DESTINATIONS)
    .addConditionalEdges("pick_task", route, DESTINATIONS)
    .addConditionalEdges("qa", route, DESTINATIONS)
    .addConditionalEdges("developer", route, DESTINATIONS)
    .addConditionalEdges("reviewer", route, DESTINATIONS)
    .addConditionalEdges("merge_task", route, DESTINATIONS)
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
