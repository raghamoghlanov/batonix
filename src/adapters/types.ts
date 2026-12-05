import type { FactoryError } from "../orchestrator/errors.ts";
import type { RoleId } from "../orchestrator/roles/role-ids.ts";

/**
 * The one interface the orchestrator knows. Each agent CLI (Claude Code now,
 * Codex / Gemini later) gets its own implementation in src/adapters/<id>.ts.
 */
export type ProviderId = "claude" | "codex" | "gemini";

export interface AgentTask {
  /** Role id, used for logs and progress output. */
  role: RoleId;
  /** Directory the agent works in (the product repo or a worktree). */
  cwd: string;
  /** The concrete instruction for this run (layer 4). */
  prompt: string;
  /** Role instructions (layer 2), appended to the agent's own system prompt. */
  systemPrompt: string;
  model?: string;
  allowedTools?: string[];
  timeoutMs: number;
  /** Session to create (resume=false) or continue (resume=true). */
  sessionId: string;
  resume: boolean;
  /** Folders outside `cwd` the agent may read (e.g. the templates of a worktree's project). */
  readableDirs?: string[];
  /** Raw CLI output is appended here for debugging. */
  logFile?: string;
}

/** Normalized events: every adapter translates its CLI output into these. */
export type AgentEvent =
  | { type: "session"; sessionId: string; model?: string }
  | { type: "tool"; name: string; detail?: string }
  | { type: "text"; text: string }
  | { type: "rate_limit"; status: string; resetsAt?: number; utilization?: number }
  | { type: "done"; summary: string; durationMs?: number }
  | { type: "error"; error: FactoryError };

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface AgentAdapter {
  readonly id: ProviderId;
  readonly capabilities: { resume: boolean };
  /** Shown to the human when the CLI reports an expired login. */
  readonly loginHint: string;
  doctor(): Promise<DoctorCheck[]>;
  /** Runs one agent session; always ends with exactly one `done` or `error` event. */
  run(task: AgentTask): AsyncIterable<AgentEvent>;
}
