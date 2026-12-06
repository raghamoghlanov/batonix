import { Journal } from "@batonix/workspace/journal";
import { projectAt } from "@batonix/workspace/project";
import { END, interrupt } from "@langchain/langgraph";
import type { BatonixStateT, BatonixUpdate, PauseAnswer, PauseInfo } from "../graph/state.ts";

/** Shared stop for rate limits, expired logins and blocked stages. */
export function pauseNode(state: BatonixStateT): BatonixUpdate {
  const pause = state.pause;

  if (!pause) return { next: END };

  // On resume LangGraph runs this node again and interrupt() returns the answer.
  const answer = interrupt<PauseInfo, PauseAnswer>(pause);

  if (answer.action === "abort") return { pause: null, next: END };

  if (pause.kind === "blocked" && answer.action === "retry") {
    giveFreshAttempts(state.projectDir, pause.journalKey ?? pause.stage);
  }

  // Back to the stage: its node continues the same agent session from the journal.
  return { pause: null, next: pause.stage };
}

function giveFreshAttempts(projectDir: string, stage: string): void {
  const journal = new Journal(projectAt(projectDir));

  if (journal.get(stage)) journal.update(stage, { attempt: 1, transientRetries: 0 });
}
