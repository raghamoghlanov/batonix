import type {
  AgentEvent,
  AgentTask,
  AgentUsage,
  DoctorCheck,
  ModelOption,
  TokenUsage,
} from "@batonix/core/agent";
import { runCommand } from "@batonix/core/child-env";
import {
  type AgentStream,
  CliAdapter,
  effortArgs,
  type FailurePatterns,
  type LimitWindows,
  type RateLimitInfo,
  type RunResult,
  readEffortLevels,
} from "../cli-adapter.ts";

/**
 * Claude Code takes these aliases for its latest models, and any full model id.
 * It has no command that lists models, so `batonix configure` offers these.
 */
export const CLAUDE_MODEL_ALIASES = ["fable", "opus", "sonnet", "haiku"];

interface ClaudeResult {
  type: "result";
  subtype: string;
  is_error: boolean;
  result?: string;
  session_id?: string;
  duration_ms?: number;
  num_turns?: number;
  /** Totals of the whole session: they grow with every --resume. */
  modelUsage?: Record<string, ClaudeModelUsage>;
  /** This run only. Older CLIs lack it; then modelUsage is used. */
  model_usage_since_last_result?: Record<string, ClaudeModelUsage>;
  /** Why the API call failed, in CLI 2.1.289 and later: e.g. 429, "credits_required". */
  api_error_status?: number;
  api_error_code?: string;
  api_error?: string;
}

interface ClaudeModelUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
  costUSD?: number;
}

/**
 * Claude Code adapter: runs `claude -p` headless with stream-json output.
 * Uses the subscription login (OAuth), never an API key.
 */
export class ClaudeAdapter extends CliAdapter {
  readonly id = "claude" as const;
  readonly capabilities = { resume: true };
  readonly loginHint = "run `claude` in a terminal and do /login (Pro/Max subscription)";
  protected readonly cliName = "claude";
  protected readonly failurePatterns = CLAUDE_FAILURE_PATTERNS;
  private options?: Promise<ModelOption[]>;

  constructor(bin = process.env.BATONIX_CLAUDE_BIN ?? "claude") {
    super(bin);
  }

  buildArgs(task: AgentTask): string[] {
    return [
      "-p",
      task.prompt,
      "--output-format",
      "stream-json",
      "--verbose",
      "--append-system-prompt",
      task.systemPrompt,
      // Headless: anything not pre-allowed is denied instead of prompting.
      "--permission-mode",
      "dontAsk",
      ...modelArgs(task),
      ...effortArgs(task),
      ...toolArgs(task),
      ...(task.readableDirs ?? []).flatMap((dir) => ["--add-dir", dir]),
      // Claude lets us choose the session id up front, so resume never depends on parsing output.
      task.resume ? "--resume" : "--session-id",
      task.sessionId,
    ];
  }

  async doctor(): Promise<DoctorCheck[]> {
    const version = await runCommand(this.bin, ["--version"]);
    const apiKeySet = Boolean(process.env.ANTHROPIC_API_KEY);

    return [
      {
        name: "claude CLI installed",
        ok: version.ok,
        detail: version.ok ? version.stdout.trim() : `not found (${this.bin})`,
      },
      {
        name: "ANTHROPIC_API_KEY not set",
        ok: !apiKeySet,
        detail: apiKeySet
          ? "set: the orchestrator strips it from agents, but better remove it from the environment"
          : "using the subscription",
      },
    ];
  }

  /** Claude Code has no command that lists its models, and it takes aliases like "opus". */
  async listModels(): Promise<undefined> {
    return undefined;
  }

  /** The aliases, each with the efforts `claude --help` lists; read once per process. */
  modelOptions(): Promise<ModelOption[]> {
    this.options ??= readEffortLevels(this.bin).then(claudeModelOptions);

    return this.options;
  }

  protected newStream(): ClaudeStream {
    return new ClaudeStream();
  }
}

export function claudeModelOptions(efforts: string[]): ModelOption[] {
  return CLAUDE_MODEL_ALIASES.map((alias) => ({
    label: alias,
    efforts,
    effortRequired: false,
    choose: (effort?: string) => ({ model: alias, effort }),
  }));
}

// --- Command line -------------------------------------------------------------

function modelArgs(task: AgentTask): string[] {
  return task.model ? ["--model", task.model] : [];
}

/**
 * --tools: what the agent can see at all (so e.g. BA has no Bash, not even read-only);
 * --allowedTools: what runs without a permission prompt (may carry patterns like "Bash(git *)").
 */
function toolArgs(task: AgentTask): string[] {
  if (!task.allowedTools?.length) return [];

  const baseTools = [...new Set(task.allowedTools.map((tool) => tool.replace(/\(.*\)$/, "")))];

  return ["--tools", baseTools.join(","), "--allowedTools", task.allowedTools.join(",")];
}

// --- Stream -------------------------------------------------------------------

/**
 * Translates `claude` stream-json lines into normalized events. The final
 * `result` line and the last rate-limit event are kept for the end of the run.
 */
export class ClaudeStream implements AgentStream {
  rateLimit?: RateLimitInfo;
  private resultRecord?: ClaudeResult;

  read(record: Record<string, unknown>): AgentEvent[] {
    if (this.isResult(record)) {
      this.resultRecord = record as unknown as ClaudeResult;

      return [];
    }

    const events = parseClaudeEvent(record);

    for (const event of events) {
      if (event.type === "rate_limit") this.rateLimit = event;
    }

    return events;
  }

  isResult(record: Record<string, unknown>): boolean {
    return record.type === "result";
  }

  result(limits?: LimitWindows): RunResult | undefined {
    const result = this.resultRecord;

    if (!result) return undefined;

    const ok = !result.is_error && result.subtype === "success";

    return {
      ok,
      text: result.result ?? (ok ? "" : result.subtype),
      usage: runUsage(result, limits),
      errorCodes: ok ? undefined : apiErrorCodes(result),
    };
  }
}

function apiErrorCodes(result: ClaudeResult): string[] {
  return [result.api_error_status, result.api_error_code, result.api_error].flatMap((code) =>
    code === undefined ? [] : [String(code)],
  );
}

// --- Usage --------------------------------------------------------------------

/** Tokens and cost of this run from the `result` line, with the run's limit windows. */
function runUsage(result: ClaudeResult, limits?: LimitWindows): AgentUsage {
  const perModel = result.model_usage_since_last_result ?? result.modelUsage ?? {};

  return {
    models: Object.fromEntries(
      Object.entries(perModel).map(([model, usage]) => [model, tokenUsage(usage)]),
    ),
    turns: result.num_turns,
    durationMs: result.duration_ms,
    limits,
  };
}

function tokenUsage(usage: ClaudeModelUsage): TokenUsage {
  return {
    inputTokens: usage.inputTokens ?? 0,
    outputTokens: usage.outputTokens ?? 0,
    cacheReadTokens: usage.cacheReadInputTokens ?? 0,
    cacheWriteTokens: usage.cacheCreationInputTokens ?? 0,
    costUsd: usage.costUSD ?? 0,
  };
}

// --- Stream events ------------------------------------------------------------

/** Translates one stream-json line from Claude Code into normalized events. */
export function parseClaudeEvent(record: Record<string, unknown>): AgentEvent[] {
  if (record.type === "system" && record.subtype === "init") return [sessionEvent(record)];
  if (record.type === "rate_limit_event") return [rateLimitEvent(record)];
  if (record.type === "assistant") return assistantEvents(record);

  return [];
}

function sessionEvent(record: Record<string, unknown>): AgentEvent {
  return {
    type: "session",
    sessionId: String(record.session_id),
    model: typeof record.model === "string" ? record.model : undefined,
  };
}

function rateLimitEvent(record: Record<string, unknown>): AgentEvent {
  const info = (record.rate_limit_info ?? {}) as Record<string, unknown>;
  const windows = limitWindows(info.unifiedWindows);

  return {
    type: "rate_limit",
    status: String(info.status ?? "unknown"),
    resetsAt: typeof info.resetsAt === "number" ? info.resetsAt : undefined,
    utilization: windows?.[claudeWindowName(String(info.rateLimitType))]?.utilization,
    windows,
    ...(info.isUsingOverage === true && { overage: true }),
  };
}

/**
 * `unifiedWindows`: { five_hour: { utilization, resetsAt }, seven_day: { … } }.
 * Each becomes "claude_five_hour", "claude_seven_day": `budget` in the pipeline
 * yaml names windows by provider, as agy's "antigravity_gemini_five_hour".
 */
function limitWindows(raw: unknown): LimitWindows | undefined {
  if (!raw || typeof raw !== "object") return undefined;

  const windows = Object.entries(raw as Record<string, Record<string, unknown>>).flatMap(
    ([name, window]) =>
      typeof window?.utilization === "number"
        ? [
            [
              claudeWindowName(name),
              { utilization: window.utilization, resetsAt: numberOrUndefined(window.resetsAt) },
            ],
          ]
        : [],
  );

  return windows.length > 0 ? Object.fromEntries(windows) : undefined;
}

function claudeWindowName(name: string): string {
  return `claude_${name}`;
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

function assistantEvents(record: Record<string, unknown>): AgentEvent[] {
  const message = record.message as { content?: Array<Record<string, unknown>> } | undefined;

  return (message?.content ?? []).flatMap(contentBlockEvents);
}

function contentBlockEvents(block: Record<string, unknown>): AgentEvent[] {
  if (block.type === "tool_use") {
    return [{ type: "tool", name: String(block.name), detail: describeToolInput(block.input) }];
  }

  if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
    return [{ type: "text", text: block.text }];
  }

  return [];
}

function describeToolInput(input: unknown): string | undefined {
  if (!input || typeof input !== "object") return undefined;

  const i = input as Record<string, unknown>;
  const value = i.file_path ?? i.command ?? i.pattern ?? i.path ?? i.url ?? i.description;

  return typeof value === "string" ? value.split("\n")[0]?.slice(0, 120) : undefined;
}

// --- Failure classification ---------------------------------------------------

/**
 * What Claude Code's error texts and `api_error*` codes mean; see `classifyCliFailure`.
 * No bare 429 or "rate limit": Claude retries a short-lived 429 itself, and only a
 * live `rejected` rate-limit event or a "hit your … limit" message is a used-up window.
 */
export const CLAUDE_FAILURE_PATTERNS: FailurePatterns = {
  credits:
    /credit balance is too low|out of usage credits|credits_required|model_requires_usage_credits|billing_error/,
  rateLimit: /(hit|reached) your .*limit|usage limit|limit will reset|out of extra usage/,
  login:
    /\/login|not logged in|please log in|login expired|authentication required|oauth token|invalid api key|authentication_(error|failed)|\b401\b/,
  sessionNotFound: /no conversation found|session .*not found/,
  badOptions: /unknown option|invalid model|not a valid model|error: option/,
};
