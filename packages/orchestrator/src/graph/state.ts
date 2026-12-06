import type { RoleId } from "@batonix/core/role-ids";
import { Annotation } from "@langchain/langgraph";

export type StageStatus = "done" | "paused" | "blocked";

export interface GateRecord {
  decision: "approved" | "rejected";
  comment?: string;
  auto?: boolean;
  at: string;
}

/** Why the graph stopped mid-way and what the human must do. */
export interface PauseInfo {
  kind: "rate_limit" | "auth" | "blocked";
  /** The node to return to after the pause. */
  stage: RoleId;
  /** The stage's journal key when it differs from `stage` ("T-003/developer"). */
  journalKey?: string;
  message: string;
  resetsAt?: number;
  hint?: string;
  problems?: string[];
}

export interface GatePayload {
  kind: "gate";
  gate: string;
  stage: RoleId;
  artifacts: string[];
}

/** What `interrupt()` hands to the CLI. */
export type InterruptPayload = GatePayload | PauseInfo;

export interface GateAnswer {
  decision: "approve" | "reject";
  comment?: string;
}

export interface PauseAnswer {
  action: "continue" | "retry" | "abort";
}

/** The task the loop is working on: its branch, worktree and progress so far. */
export interface CurrentTask {
  id: string;
  title: string;
  type: "setup" | "feature" | "chore";
  branch: string;
  /** The branch the task branch is merged back into. */
  baseBranch: string;
  worktree: string;
  /** Files QA wrote for this task; the developer must not change them. */
  testFiles: string[];
  /** How many times the reviewer sent the task back to the developer. */
  reviewRounds: number;
}

const merge = <T>(a: Record<string, T>, b: Record<string, T>) => ({ ...a, ...b });

/**
 * Everything the graph remembers between steps. SqliteSaver stores a snapshot
 * of this after every node in <product>/.batonix/checkpoints.db.
 */
export const BatonixState = Annotation.Root({
  projectDir: Annotation<string>,
  stages: Annotation<Record<string, StageStatus>>({ reducer: merge, default: () => ({}) }),
  gates: Annotation<Record<string, GateRecord>>({ reducer: merge, default: () => ({}) }),
  /** Feedback for a stage's next run (e.g. a gate rejection comment). */
  feedback: Annotation<Record<string, string>>({ reducer: merge, default: () => ({}) }),
  /** Tasks merged into the base branch. */
  tasks: Annotation<Record<string, "done">>({ reducer: merge, default: () => ({}) }),
  currentTask: Annotation<CurrentTask | null>({ reducer: (_a, b) => b, default: () => null }),
  pause: Annotation<PauseInfo | null>({ reducer: (_a, b) => b, default: () => null }),
  /** Where to go after the current node; set by the node itself. */
  next: Annotation<string>({ reducer: (_a, b) => b, default: () => "" }),
});

export type BatonixStateT = typeof BatonixState.State;
export type BatonixUpdate = typeof BatonixState.Update;
