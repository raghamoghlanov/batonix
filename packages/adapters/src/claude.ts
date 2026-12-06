import { type ChildProcessByStdio, spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import type {
  AgentAdapter,
  AgentEvent,
  AgentTask,
  AgentUsage,
  DoctorCheck,
  LimitWindow,
  TokenUsage,
} from "@batonix/core/agent";
import { childEnv, runCommand } from "@batonix/core/child-env";
import { BatonixError } from "@batonix/core/errors";

type RateLimitInfo = Extract<AgentEvent, { type: "rate_limit" }>;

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
}

interface ClaudeModelUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
  costUSD?: number;
}

/** What the stream told us before the process exited. */
export interface StreamOutcome {
  result?: ClaudeResult;
  rateLimit?: RateLimitInfo;
}

/** A child process with stdout and stderr piped and stdin closed. */
type AgentProcess = ChildProcessByStdio<null, Readable, Readable>;

interface ProcessExit {
  code: number | null;
  signal: string | null;
  error?: Error;
}

/**
 * Claude Code adapter: runs `claude -p` headless with stream-json output.
 * Uses the subscription login (OAuth), never an API key.
 */
export class ClaudeAdapter implements AgentAdapter {
  readonly id = "claude" as const;
  readonly capabilities = { resume: true };
  readonly loginHint = "run `claude` in a terminal and do /login (Pro/Max subscription)";
  private readonly bin: string;

  constructor(bin = process.env.BATONIX_CLAUDE_BIN ?? "claude") {
    this.bin = bin;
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

  async *run(task: AgentTask): AsyncGenerator<AgentEvent> {
    const child = spawn(this.bin, this.buildArgs(task), {
      cwd: task.cwd,
      env: childEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });

    const exited = waitForExit(child);
    const stderr = collectStderr(child);
    const timeout = killAfter(child, task.timeoutMs);
    const outcome: StreamOutcome = {};

    try {
      yield* readEvents(child, task.logFile, outcome);
    } finally {
      timeout.cancel();
    }

    yield this.finalEvent(task, await exited, timeout.fired(), outcome, stderr());
  }

  /** Every run ends with exactly one `done` or `error` event. */
  private finalEvent(
    task: AgentTask,
    exit: ProcessExit,
    timedOut: boolean,
    outcome: StreamOutcome,
    stderr: string,
  ): AgentEvent {
    if (exit.error) return errorEvent(this.spawnFailure(exit.error));
    if (timedOut) return errorEvent(timeoutError(task.timeoutMs));

    const result = outcome.result;
    const usage = runUsage(outcome);

    if (result && !result.is_error && result.subtype === "success") {
      return { type: "done", summary: result.result ?? "", durationMs: result.duration_ms, usage };
    }

    return errorEvent(
      classifyClaudeFailure({
        resultText: result?.result ?? result?.subtype,
        stderr,
        exitCode: exit.code,
        signal: exit.signal,
        rateLimit: outcome.rateLimit,
        loginHint: this.loginHint,
      }),
      usage,
    );
  }

  private spawnFailure(error: Error): BatonixError {
    const notFound = (error as NodeJS.ErrnoException).code === "ENOENT";

    return new BatonixError(
      "Fatal",
      notFound ? `claude CLI not found (${this.bin})` : error.message,
    );
  }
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

// --- Process plumbing ---------------------------------------------------------

function waitForExit(child: AgentProcess): Promise<ProcessExit> {
  return new Promise((resolve) => {
    child.once("error", (error) => resolve({ code: null, signal: null, error }));
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
}

/** Returns a function that gives everything written to stderr so far. */
function collectStderr(child: AgentProcess): () => string {
  let text = "";

  child.stderr.on("data", (chunk: Buffer) => {
    text += chunk.toString();
  });

  return () => text;
}

function killAfter(child: AgentProcess, ms: number) {
  let fired = false;

  const timer = setTimeout(() => {
    fired = true;
    child.kill("SIGTERM");
  }, ms);

  return { cancel: () => clearTimeout(timer), fired: () => fired };
}

/**
 * Reads stream-json lines, logs them raw and yields normalized events.
 * The final `result` line and the last rate-limit event are kept in `outcome`.
 */
async function* readEvents(
  child: AgentProcess,
  logFile: string | undefined,
  outcome: StreamOutcome,
): AsyncGenerator<AgentEvent> {
  for await (const line of createInterface({ input: child.stdout })) {
    if (!line.trim()) continue;

    if (logFile) appendFileSync(logFile, `${line}\n`);

    const record = parseJsonLine(line);

    if (!record) continue;

    if (record.type === "result") {
      outcome.result = record as unknown as ClaudeResult;
      continue;
    }

    for (const event of parseClaudeEvent(record)) {
      if (event.type === "rate_limit") outcome.rateLimit = event;

      yield event;
    }
  }
}

function parseJsonLine(line: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(line) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function errorEvent(error: BatonixError, usage?: AgentUsage): AgentEvent {
  return { type: "error", error, usage };
}

function timeoutError(timeoutMs: number): BatonixError {
  return new BatonixError("Transient", `timeout ${Math.round(timeoutMs / 60000)} min`, {
    code: "timeout",
  });
}

// --- Usage --------------------------------------------------------------------

/** Tokens, cost and limits of this run, from the final `result` line and the last limit event. */
export function runUsage(outcome: StreamOutcome): AgentUsage | undefined {
  const result = outcome.result;

  if (!result) return undefined;

  const perModel = result.model_usage_since_last_result ?? result.modelUsage ?? {};

  return {
    models: Object.fromEntries(
      Object.entries(perModel).map(([model, usage]) => [model, tokenUsage(usage)]),
    ),
    turns: result.num_turns,
    durationMs: result.duration_ms,
    limits: outcome.rateLimit?.windows,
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
    utilization: windows?.[String(info.rateLimitType)]?.utilization,
    windows,
  };
}

/** `unifiedWindows`: { five_hour: { utilization, resetsAt }, seven_day: { … } }. */
function limitWindows(raw: unknown): Record<string, LimitWindow> | undefined {
  if (!raw || typeof raw !== "object") return undefined;

  const windows = Object.entries(raw as Record<string, Record<string, unknown>>).flatMap(
    ([name, window]) =>
      typeof window?.utilization === "number"
        ? [
            [
              name,
              { utilization: window.utilization, resetsAt: numberOrUndefined(window.resetsAt) },
            ],
          ]
        : [],
  );

  return windows.length > 0 ? Object.fromEntries(windows) : undefined;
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

export interface ClaudeFailure {
  resultText?: string;
  stderr: string;
  exitCode: number | null;
  signal?: string | null;
  rateLimit?: RateLimitInfo;
  loginHint?: string;
}

const RATE_LIMIT_TEXT = /usage limit|rate limit|limit reached|limit will reset|\b429\b/;

const LOGIN_TEXT =
  /\/login|not logged in|please log in|oauth token|invalid api key|authentication_error|\b401\b/;

const SESSION_NOT_FOUND_TEXT = /no conversation found|session .*not found/;

const BAD_OPTIONS_TEXT = /unknown option|invalid model|not a valid model|error: option/;

/** Maps a failed Claude Code run onto the orchestrator's error classes. */
export function classifyClaudeFailure(f: ClaudeFailure): BatonixError {
  const text = `${f.resultText ?? ""}\n${f.stderr}`.toLowerCase();

  if (f.rateLimit?.status === "rejected" || RATE_LIMIT_TEXT.test(text)) {
    return new BatonixError("RateLimit", "subscription limit reached", {
      resetsAt: f.rateLimit?.resetsAt,
    });
  }

  if (LOGIN_TEXT.test(text)) {
    return new BatonixError("AuthExpired", "the agent needs to log in again", {
      hint: f.loginHint,
    });
  }

  if (SESSION_NOT_FOUND_TEXT.test(text)) {
    return new BatonixError("Transient", "agent session not found", { code: "session_not_found" });
  }

  if (BAD_OPTIONS_TEXT.test(text)) {
    return new BatonixError("Fatal", `invalid claude launch options: ${shortFailure(f)}`);
  }

  // Crashes, overload, network errors and anything unrecognized: bounded retries.
  return new BatonixError("Transient", shortFailure(f), {
    code: f.signal ? `signal_${f.signal}` : undefined,
  });
}

/** The last lines of the error output, or the exit code when there is none. */
function shortFailure(f: ClaudeFailure): string {
  const text = `${f.resultText ?? ""}\n${f.stderr}`.trim();

  return text.split("\n").slice(-3).join(" ").slice(0, 300) || `exit ${f.exitCode}`;
}
