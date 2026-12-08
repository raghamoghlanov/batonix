import { existsSync } from "node:fs";
import { join } from "node:path";
import type { RoleId } from "@batonix/core/role-ids";
import { commitAll } from "@batonix/workspace/git";
import { IDEA_FILE, projectAt, RAW_IDEA_FILE } from "@batonix/workspace/project";
import { interrupt } from "@langchain/langgraph";
import type { NextNode } from "../graph/graph.ts";
import type {
  BatonixStateT,
  BatonixUpdate,
  DiscussionAnswer,
  DiscussionPayload,
} from "../graph/state.ts";

export interface Discussion {
  id: string;
  /** The stage the human talks to; a reply sends the graph back to it. */
  stage: RoleId;
  /** The draft the stage keeps up to date. */
  artifacts: string[];
  nextNodeOnAccept: NextNode;
}

/**
 * The human's side of a discussion: shows the agent's last reply and waits.
 * A reply goes back to the stage, which continues the same agent session;
 * accepting the draft moves on. Unlike a gate it cannot be switched off.
 */
export function makeDiscussionNode(discussion: Discussion) {
  return (state: BatonixStateT): BatonixUpdate => {
    // On resume LangGraph runs this node again and interrupt() returns the answer.
    const answer = interrupt<DiscussionPayload, DiscussionAnswer>(
      discussionPayload(discussion, state.discussionMessage),
    );

    commitCustomerEdits(state, discussion);

    if (answer.action === "accept") return accept(discussion);

    return reply(discussion, answer.message);
  };
}

function discussionPayload(discussion: Discussion, message: string): DiscussionPayload {
  return {
    kind: "discussion",
    discussion: discussion.id,
    stage: discussion.stage,
    artifacts: discussion.artifacts,
    message: message.trim() || "(no reply: see the draft)",
  };
}

/** The human may have edited the draft while the graph was waiting. */
function commitCustomerEdits(state: BatonixStateT, discussion: Discussion): void {
  commitAll(projectAt(state.projectDir).dir, `discussion(${discussion.id}): customer edits`);
}

function accept(discussion: Discussion): BatonixUpdate {
  return {
    gates: { [discussion.id]: { decision: "approved", at: new Date().toISOString() } },
    discussionMessage: "",
    next: discussion.nextNodeOnAccept,
  };
}

/** The answer reaches the stage's next run as feedback. */
function reply(discussion: Discussion, message: string): BatonixUpdate {
  const answer = message.trim() || "Go on: improve the draft as you see fit.";

  return { feedback: { [discussion.stage]: answer }, next: discussion.stage };
}

/**
 * `batonix run --discuss` leaves only the raw idea; the discussion writes the
 * idea itself. Read from the files, so a run that never got its first
 * checkpoint still starts in the right place.
 */
export function ideaNeedsDiscussion(projectDir: string): boolean {
  return existsSync(join(projectDir, RAW_IDEA_FILE)) && !existsSync(join(projectDir, IDEA_FILE));
}
