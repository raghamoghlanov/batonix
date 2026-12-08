import type { Project } from "@batonix/workspace/project";
import { END, START, StateGraph } from "@langchain/langgraph";
import { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite";
import { ideaNeedsDiscussion, makeDiscussionNode } from "../nodes/discussion-node.ts";
import { makeGateNode } from "../nodes/gate-node.ts";
import { mergeTaskNode } from "../nodes/merge-task-node.ts";
import { pauseNode } from "../nodes/pause-node.ts";
import { pickTaskNode } from "../nodes/pick-task-node.ts";
import { makeDiscussionRoleNode, makeRoleNode } from "../nodes/role-node.ts";
import { makeTaskRoleNode } from "../nodes/task-role-nodes.ts";
import { BatonixState, type BatonixStateT } from "./state.ts";

/**
 * The Batonix pipeline as a LangGraph state machine:
 *
 *   [Product Strategist ⇄ discussion with the human, only with --discuss]
 *      → BA → GATE prd → Designer → Data Analyst → Architect → GATE arch → Tech Lead → GATE tasks
 *      → task loop → end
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
  "product-strategist",
  "discuss_idea",
  "business-analyst",
  "gate_prd",
  "designer",
  "data-analyst",
  "architect",
  "gate_arch",
  "tech-lead",
  "gate_tasks",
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

const route = (state: BatonixStateT): string => (state.pause ? "await_human" : state.next || END);

/** The first node: the idea discussion when the run asked for it, else the BA. */
const routeStart = (state: BatonixStateT): NodeName =>
  ideaNeedsDiscussion(state.projectDir) ? "product-strategist" : "business-analyst";

export function buildGraph() {
  return new StateGraph(BatonixState)
    .addNode("product-strategist", makeDiscussionRoleNode("product-strategist", "discuss_idea"))
    .addNode(
      "discuss_idea",
      makeDiscussionNode({
        id: "idea",
        stage: "product-strategist",
        artifacts: ["docs/00-idea.md"],
        nextNodeOnAccept: "business-analyst",
      }),
    )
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
        nextNodeOnApprove: "pick_task",
      }),
    )
    .addNode("pick_task", pickTaskNode)
    .addNode("qa", makeTaskRoleNode("qa"))
    .addNode("developer", makeTaskRoleNode("developer"))
    .addNode("reviewer", makeTaskRoleNode("reviewer"))
    .addNode("merge_task", mergeTaskNode)
    .addNode("await_human", pauseNode)
    .addConditionalEdges(START, routeStart, ["product-strategist", "business-analyst"])
    .addConditionalEdges("product-strategist", route, DESTINATIONS)
    .addConditionalEdges("discuss_idea", route, DESTINATIONS)
    .addConditionalEdges("business-analyst", route, DESTINATIONS)
    .addConditionalEdges("gate_prd", route, DESTINATIONS)
    .addConditionalEdges("designer", route, DESTINATIONS)
    .addConditionalEdges("data-analyst", route, DESTINATIONS)
    .addConditionalEdges("architect", route, DESTINATIONS)
    .addConditionalEdges("gate_arch", route, DESTINATIONS)
    .addConditionalEdges("tech-lead", route, DESTINATIONS)
    .addConditionalEdges("gate_tasks", route, DESTINATIONS)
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
