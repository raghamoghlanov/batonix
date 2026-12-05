import { END, interrupt } from "@langchain/langgraph";
import { Journal } from "../../workspace/journal.ts";
import { projectAt } from "../../workspace/project.ts";
import type { FactoryStateT, FactoryUpdate, PauseAnswer, PauseInfo } from "../graph/state.ts";
import type { RoleId } from "../roles/role-ids.ts";

/** Shared stop for rate limits, expired logins and blocked stages. */
export function pauseNode(state: FactoryStateT): FactoryUpdate {
  const pause = state.pause;

  if (!pause) return { next: END };

  // On resume LangGraph runs this node again and interrupt() returns the answer.
  const answer = interrupt<PauseInfo, PauseAnswer>(pause);

  if (answer.action === "abort") return { pause: null, next: END };

  if (pause.kind === "blocked" && answer.action === "retry") {
    giveFreshAttempts(state.projectDir, pause.stage);
  }

  // Back to the stage: its node continues the same agent session from the journal.
  return { pause: null, next: pause.stage };
}

function giveFreshAttempts(projectDir: string, stage: RoleId): void {
  const journal = new Journal(projectAt(projectDir));

  if (journal.get(stage)) journal.update(stage, { attempt: 1, transientRetries: 0 });
}
