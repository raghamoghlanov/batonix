import type { BatonixError } from "./errors.ts";
import type { RoleId } from "./role-ids.ts";

/**
 * The one interface the orchestrator knows. Each agent CLI (Claude Code, the
 * Antigravity CLI; Codex later) gets its own implementation in
 * packages/adapters/src/<id>/<id>.ts.
 */
export const PROVIDER_IDS = ["claude", "antigravity", "codex"] as const;

export type ProviderId = (typeof PROVIDER_IDS)[number];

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
  /** Reasoning effort ("high"); undefined = the CLI's own default. */
  effort?: string;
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

/** Tokens and API-equivalent cost of one model. */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** What the run would cost at API prices; on a subscription nothing is billed. */
  costUsd: number;
}

/** One subscription limit window ("claude_five_hour", "antigravity_gemini_seven_day"): the share used, 0..1. */
export interface LimitWindow {
  utilization: number;
  /** Unix seconds. */
  resetsAt?: number;
}

/**
 * What one agent run used: this run only, not the whole session it continued.
 * The model calls happen inside the agent CLI, so only the adapter can report this.
 */
export interface AgentUsage {
  models: Record<string, TokenUsage>;
  turns?: number;
  durationMs?: number;
  /** The last limit windows the CLI reported during the run. */
  limits?: Record<string, LimitWindow>;
}

/** Normalized events: every adapter translates its CLI output into these. */
export type AgentEvent =
  | { type: "session"; sessionId: string; model?: string }
  | { type: "tool"; name: string; detail?: string }
  | { type: "text"; text: string }
  | {
      type: "rate_limit";
      status: string;
      resetsAt?: number;
      utilization?: number;
      windows?: Record<string, LimitWindow>;
      /** Extra usage pays for the requests, so a `rejected` status throttles nothing. */
      overage?: boolean;
    }
  | { type: "done"; summary: string; durationMs?: number; usage?: AgentUsage }
  | { type: "error"; error: BatonixError; usage?: AgentUsage };

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
}

/** A model as `batonix configure` offers it, with the efforts it takes. */
export interface ModelOption {
  /** Shown in the menu: "opus", "gemini-4-neon". */
  label: string;
  /** Efforts this model takes; empty = no effort to choose. */
  efforts: string[];
  /** The model id carries the effort, so "the CLI's default effort" is no choice. */
  effortRequired: boolean;
  /** The model id and the effort to store for a chosen effort. */
  choose(effort?: string): { model: string; effort?: string };
}

export interface AgentAdapter {
  readonly id: ProviderId;
  readonly capabilities: { resume: boolean };
  /** Shown to the human when the CLI reports an expired login. */
  readonly loginHint: string;
  doctor(): Promise<DoctorCheck[]>;
  /**
   * The model ids the CLI accepts, checked before a run starts. Undefined when
   * the CLI has no way to list them (any id passes); throws when it should
   * list them but cannot, such as a missing binary.
   */
  listModels(): Promise<string[] | undefined>;
  /**
   * The models and efforts a human can pick in `batonix configure`, and how the
   * effort of an already chosen model is checked. Throws like `listModels`.
   */
  modelOptions(): Promise<ModelOption[]>;
  /** Runs one agent session; always ends with exactly one `done` or `error` event. */
  run(task: AgentTask): AsyncIterable<AgentEvent>;
  /**
   * Replays the raw lines a run appended to `AgentTask.logFile` as normalized
   * events, for `batonix logs`. Lines in another adapter's format yield nothing.
   */
  readLog(lines: string[]): AgentEvent[];
}
