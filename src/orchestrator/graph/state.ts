import { Annotation } from "@langchain/langgraph";
import type { RoleId } from "../roles/role-ids.ts";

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
  stage: RoleId;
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

const merge = <T>(a: Record<string, T>, b: Record<string, T>) => ({ ...a, ...b });

/**
 * Everything the graph remembers between steps. SqliteSaver stores a snapshot
 * of this after every node in <product>/.factory/checkpoints.db.
 */
export const FactoryState = Annotation.Root({
  projectDir: Annotation<string>,
  stages: Annotation<Record<string, StageStatus>>({ reducer: merge, default: () => ({}) }),
  gates: Annotation<Record<string, GateRecord>>({ reducer: merge, default: () => ({}) }),
  /** Feedback for a stage's next run (e.g. a gate rejection comment). */
  feedback: Annotation<Record<string, string>>({ reducer: merge, default: () => ({}) }),
  pause: Annotation<PauseInfo | null>({ reducer: (_a, b) => b, default: () => null }),
  /** Where to go after the current node; set by the node itself. */
  next: Annotation<string>({ reducer: (_a, b) => b, default: () => "" }),
});

export type FactoryStateT = typeof FactoryState.State;
export type FactoryUpdate = typeof FactoryState.Update;
