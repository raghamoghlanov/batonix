import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { FactoryError } from "../orchestrator/errors.ts";
import { childEnv, runCommand } from "./env.ts";
import type { AgentAdapter, AgentEvent, AgentTask, DoctorCheck } from "./types.ts";

/**
 * Claude Code adapter: runs `claude -p` headless with stream-json output.
 * Uses the subscription login (OAuth), never an API key.
 */
export class ClaudeAdapter implements AgentAdapter {
  readonly id = "claude" as const;
  readonly capabilities = { resume: true };
  readonly loginHint = "run `claude` in a terminal and do /login (Pro/Max subscription)";
  private readonly bin: string;

  constructor(bin = process.env.FACTORY_CLAUDE_BIN ?? "claude") {
    this.bin = bin;
  }

  buildArgs(task: AgentTask): string[] {
    const args = [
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
    ];

    if (task.model) args.push("--model", task.model);

    if (task.allowedTools?.length) {
      // --tools: what the agent can see at all (so e.g. BA has no Bash, not even read-only);
      // --allowedTools: what runs without a permission prompt (may carry patterns like "Bash(git *)").
      const baseTools = [...new Set(task.allowedTools.map((t) => t.replace(/\(.*\)$/, "")))];

      args.push("--tools", baseTools.join(","), "--allowedTools", task.allowedTools.join(","));
    }

    // Claude lets us choose the session id up front, so resume never depends on parsing output.
    args.push(task.resume ? "--resume" : "--session-id", task.sessionId);

    return args;
  }

  async doctor(): Promise<DoctorCheck[]> {
    const version = await runCommand(this.bin, ["--version"]);

    return [
      {
        name: "claude CLI installed",
        ok: version.ok,
        detail: version.ok ? version.stdout.trim() : `not found (${this.bin})`,
      },
      {
        name: "ANTHROPIC_API_KEY not set",
        ok: !process.env.ANTHROPIC_API_KEY,
        detail: process.env.ANTHROPIC_API_KEY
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

    let stderr = "";

    child.stderr.on("data", (d: Buffer) => {
      stderr += d.toString();
    });

    const exited = new Promise<{ code: number | null; signal: string | null; error?: Error }>(
      (resolve) => {
        child.once("error", (error) => resolve({ code: null, signal: null, error }));
        child.once("close", (code, signal) => resolve({ code, signal }));
      },
    );

    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, task.timeoutMs);

    let result: ClaudeResult | undefined;
    let rateLimit: RateLimitInfo | undefined;

    try {
      const lines = createInterface({ input: child.stdout });

      for await (const line of lines) {
        if (!line.trim()) continue;
        if (task.logFile) appendFileSync(task.logFile, `${line}\n`);

        let obj: Record<string, unknown>;

        try {
          obj = JSON.parse(line);
        } catch {
          continue;
        }

        if (obj.type === "result") {
          result = obj as unknown as ClaudeResult;
          continue;
        }

        for (const event of parseClaudeEvent(obj)) {
          if (event.type === "rate_limit") rateLimit = event;

          yield event;
        }
      }
    } finally {
      clearTimeout(timer);
    }

    const exit = await exited;

    if (exit.error) {
      const notFound = (exit.error as NodeJS.ErrnoException).code === "ENOENT";

      yield {
        type: "error",
        error: new FactoryError(
          "Fatal",
          notFound ? `claude CLI not found (${this.bin})` : exit.error.message,
        ),
      };

      return;
    }

    if (timedOut) {
      yield {
        type: "error",
        error: new FactoryError("Transient", `timeout ${Math.round(task.timeoutMs / 60000)} min`, {
          code: "timeout",
        }),
      };

      return;
    }

    if (result && !result.is_error && result.subtype === "success") {
      yield { type: "done", summary: result.result ?? "", durationMs: result.duration_ms };

      return;
    }

    yield {
      type: "error",
      error: classifyClaudeFailure({
        resultText: result?.result ?? result?.subtype,
        stderr,
        exitCode: exit.code,
        signal: exit.signal,
        rateLimit,
        loginHint: this.loginHint,
      }),
    };
  }
}

interface ClaudeResult {
  type: "result";
  subtype: string;
  is_error: boolean;
  result?: string;
  session_id?: string;
  duration_ms?: number;
}

type RateLimitInfo = Extract<AgentEvent, { type: "rate_limit" }>;

/** Translates one stream-json line from Claude Code into normalized events. */
export function parseClaudeEvent(obj: Record<string, unknown>): AgentEvent[] {
  if (obj.type === "system" && obj.subtype === "init") {
    return [
      {
        type: "session",
        sessionId: String(obj.session_id),
        model: typeof obj.model === "string" ? obj.model : undefined,
      },
    ];
  }

  if (obj.type === "rate_limit_event") {
    const info = (obj.rate_limit_info ?? {}) as Record<string, unknown>;
    const windows = (info.unifiedWindows ?? {}) as Record<string, { utilization?: number }>;
    const window = windows[String(info.rateLimitType)];

    return [
      {
        type: "rate_limit",
        status: String(info.status ?? "unknown"),
        resetsAt: typeof info.resetsAt === "number" ? info.resetsAt : undefined,
        utilization: window?.utilization,
      },
    ];
  }

  if (obj.type === "assistant") {
    const message = obj.message as { content?: Array<Record<string, unknown>> } | undefined;
    const events: AgentEvent[] = [];

    for (const block of message?.content ?? []) {
      if (block.type === "tool_use") {
        events.push({
          type: "tool",
          name: String(block.name),
          detail: describeToolInput(block.input),
        });
      } else if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
        events.push({ type: "text", text: block.text });
      }
    }

    return events;
  }

  return [];
}

function describeToolInput(input: unknown): string | undefined {
  if (!input || typeof input !== "object") return undefined;

  const i = input as Record<string, unknown>;
  const value = i.file_path ?? i.command ?? i.pattern ?? i.path ?? i.url ?? i.description;

  return typeof value === "string" ? value.split("\n")[0]?.slice(0, 120) : undefined;
}

export interface ClaudeFailure {
  resultText?: string;
  stderr: string;
  exitCode: number | null;
  signal?: string | null;
  rateLimit?: RateLimitInfo;
  loginHint?: string;
}

/** Maps a failed Claude Code run onto the orchestrator's error classes. */
export function classifyClaudeFailure(f: ClaudeFailure): FactoryError {
  const text = `${f.resultText ?? ""}\n${f.stderr}`;
  const lower = text.toLowerCase();
  const short = text.trim().split("\n").slice(-3).join(" ").slice(0, 300) || `exit ${f.exitCode}`;

  if (
    f.rateLimit?.status === "rejected" ||
    /usage limit|rate limit|limit reached|limit will reset|\b429\b/.test(lower)
  ) {
    return new FactoryError("RateLimit", "subscription limit reached", {
      resetsAt: f.rateLimit?.resetsAt,
    });
  }

  if (
    /\/login|not logged in|please log in|oauth token|invalid api key|authentication_error|\b401\b/.test(
      lower,
    )
  ) {
    return new FactoryError("AuthExpired", "the agent needs to log in again", {
      hint: f.loginHint,
    });
  }

  if (/no conversation found|session .*not found/.test(lower)) {
    return new FactoryError("Transient", "agent session not found", {
      code: "session_not_found",
    });
  }

  if (/unknown option|invalid model|not a valid model|error: option/.test(lower)) {
    return new FactoryError("Fatal", `invalid claude launch options: ${short}`);
  }

  // Crashes, overload, network errors and anything unrecognized: bounded retries.
  return new FactoryError("Transient", short, {
    code: f.signal ? `signal_${f.signal}` : undefined,
  });
}
