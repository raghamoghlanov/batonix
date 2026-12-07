import type {
  AgentAdapter,
  AgentEvent,
  AgentTask,
  AgentUsage,
  DoctorCheck,
  LimitWindow,
  ModelOption,
  ProviderId,
} from "@batonix/core/agent";
import { runCommand } from "@batonix/core/child-env";
import { BatonixError } from "@batonix/core/errors";
import {
  type AgentProcess,
  collectStderr,
  errorEvent,
  killAfter,
  lastLines,
  type ProcessExit,
  parseJsonLine,
  readJsonLines,
  spawnAgent,
  spawnFailure,
  timeoutError,
  waitForExit,
} from "./process.ts";

/**
 * What every adapter that runs an agent CLI headless shares: start the CLI,
 * read its stream-json lines through the adapter's `AgentStream`, enforce the
 * timeout, and end with exactly one `done` or `error` event. An adapter only
 * says how to start its CLI, how to read its lines and which texts mean what.
 */

export type RateLimitInfo = Extract<AgentEvent, { type: "rate_limit" }>;

export type LimitWindows = Record<string, LimitWindow>;

/** How a run ended, as the CLI's final line tells it. */
export interface RunResult {
  ok: boolean;
  /** The reply on success; what went wrong otherwise. */
  text: string;
  usage?: AgentUsage;
  /** Machine-readable causes of a failure (error codes, HTTP status), matched like its text. */
  errorCodes?: string[];
}

/** Reads one run's stream-json lines. Each CLI adapter has its own. */
export interface AgentStream {
  /** One JSON line → the normalized events it holds. */
  read(record: Record<string, unknown>): AgentEvent[];
  /** Whether the line is the run's final result. */
  isResult(record: Record<string, unknown>): boolean;
  /** The final result read so far, with the run's usage; undefined before it arrives. */
  result(limits?: LimitWindows): RunResult | undefined;
  /** The last rate-limit event, for CLIs that send them. */
  readonly rateLimit?: RateLimitInfo;
}

/** The error texts of one CLI, matched in this order. */
export interface FailurePatterns {
  /** Usage credits are needed: waiting for a reset does not help. */
  credits?: RegExp;
  /** A used-up subscription window. Never a bare 429: CLIs retry those themselves. */
  rateLimit: RegExp;
  login: RegExp;
  sessionNotFound: RegExp;
  badOptions: RegExp;
}

/** What is known about a failed run once the process has exited. */
export interface CliFailure {
  resultText?: string;
  errorCodes?: string[];
  stderr: string;
  exitCode: number | null;
  signal?: string | null;
  rateLimit?: RateLimitInfo;
  limits?: LimitWindows;
  loginHint?: string;
}

/** What is known once the process has exited. */
interface RunEnd {
  exit: ProcessExit;
  timedOut: boolean;
  stream: AgentStream;
  stderr: string;
  limits?: LimitWindows;
}

export abstract class CliAdapter implements AgentAdapter {
  abstract readonly id: ProviderId;
  abstract readonly capabilities: { resume: boolean };
  abstract readonly loginHint: string;
  /** The CLI's name in error messages: "claude", "agy". */
  protected abstract readonly cliName: string;
  protected abstract readonly failurePatterns: FailurePatterns;
  protected readonly bin: string;

  constructor(bin: string) {
    this.bin = bin;
  }

  abstract buildArgs(task: AgentTask): string[];

  abstract doctor(): Promise<DoctorCheck[]>;

  abstract listModels(): Promise<string[] | undefined>;

  abstract modelOptions(): Promise<ModelOption[]>;

  /** A reader for one run; `model` is the model the task asked for, if any. */
  protected abstract newStream(model?: string): AgentStream;

  /** Limit windows read after a run; undefined uses the stream's last rate-limit event. */
  protected async limitsAfterRun(): Promise<LimitWindows | undefined> {
    return undefined;
  }

  async *run(task: AgentTask): AsyncGenerator<AgentEvent> {
    const child = spawnAgent(this.bin, this.buildArgs(task), task.cwd);
    const exited = waitForExit(child);
    const stderr = collectStderr(child);
    const timeout = killAfter(child, task.timeoutMs);
    const stream = this.newStream(task.model);

    try {
      yield* readEvents(child, task.logFile, stream);
    } finally {
      timeout.cancel();
    }

    const exit = await exited;
    const limits = exit.error ? undefined : await this.runLimits(stream);

    yield this.finalEvent(task, {
      exit,
      timedOut: timeout.fired(),
      stream,
      stderr: stderr(),
      limits,
    });
  }

  /** Replays a stage log this adapter wrote, for `batonix logs`. */
  readLog(lines: string[]): AgentEvent[] {
    const stream = this.newStream();

    return lines.flatMap((line) => {
      const record = parseJsonLine(line);

      if (!record) return [];

      const events = stream.read(record);
      const result = stream.isResult(record) ? stream.result(stream.rateLimit?.windows) : undefined;

      return result ? [...events, resultEvent(result)] : events;
    });
  }

  private async runLimits(stream: AgentStream): Promise<LimitWindows | undefined> {
    return (await this.limitsAfterRun()) ?? stream.rateLimit?.windows;
  }

  /** Every run ends with exactly one `done` or `error` event. */
  private finalEvent(task: AgentTask, end: RunEnd): AgentEvent {
    if (end.exit.error) return errorEvent(spawnFailure(this.cliName, this.bin, end.exit.error));
    if (end.timedOut) return errorEvent(timeoutError(task.timeoutMs));

    const result = end.stream.result(end.limits);

    if (result?.ok && end.exit.code === 0) return resultEvent(result);

    const failure: CliFailure = {
      resultText: result?.text,
      errorCodes: result?.errorCodes,
      stderr: end.stderr,
      exitCode: end.exit.code,
      signal: end.exit.signal,
      rateLimit: end.stream.rateLimit,
      limits: end.limits,
      loginHint: this.loginHint,
    };

    return errorEvent(
      classifyCliFailure(this.cliName, this.failurePatterns, failure),
      result?.usage,
    );
  }
}

/** Reads the JSON lines, logs them raw and yields the stream's normalized events. */
async function* readEvents(
  child: AgentProcess,
  logFile: string | undefined,
  stream: AgentStream,
): AsyncGenerator<AgentEvent> {
  for await (const record of readJsonLines(child, logFile)) {
    yield* stream.read(record);
  }
}

/** The event a final result line stands for. */
function resultEvent(result: RunResult): AgentEvent {
  if (!result.ok) return errorEvent(new BatonixError("Transient", result.text), result.usage);

  return {
    type: "done",
    summary: result.text,
    durationMs: result.usage?.durationMs,
    usage: result.usage,
  };
}

// --- Effort -------------------------------------------------------------------

/** What both CLIs offered when this was written; used when `--help` names none. */
export const KNOWN_EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"];

/** `--effort <level>` when the task asks for one. */
export function effortArgs(task: AgentTask): string[] {
  return task.effort ? ["--effort", task.effort] : [];
}

/**
 * The effort levels a CLI's `--help` lists for `--effort`: "(low, medium, high)"
 * in Claude Code, "(low|medium|high)" in agy. Undefined when the help names none.
 */
export function parseEffortLevels(help: string): string[] | undefined {
  const description = /--effort\b([\s\S]*?)(?=\n\s*-{1,2}[a-z]|$)/.exec(help)?.[1] ?? "";
  const list = /\(([^)]*)\)/.exec(description)?.[1];
  const levels = list
    ?.split(/[,|]/)
    .map((level) => level.trim())
    .filter(Boolean);

  return levels && levels.length > 0 ? levels : undefined;
}

/** The effort levels `<bin> --help` lists, else the known ones. */
export async function readEffortLevels(bin: string): Promise<string[]> {
  const help = await runCommand(bin, ["--help"]);

  return parseEffortLevels(help.stdout) ?? KNOWN_EFFORT_LEVELS;
}

// --- Failure classification ---------------------------------------------------

/** Maps a failed run onto the orchestrator's error classes. */
export function classifyCliFailure(
  cliName: string,
  patterns: FailurePatterns,
  f: CliFailure,
): BatonixError {
  const text = [f.resultText ?? "", ...(f.errorCodes ?? []), f.stderr].join("\n").toLowerCase();

  if (patterns.credits?.test(text)) {
    return new BatonixError("RateLimit", "usage credits needed", {
      code: "credits",
      hint: "add usage credits or pick a model your plan covers",
    });
  }

  const liveRejection = isLiveRejection(f.rateLimit);

  if (liveRejection || patterns.rateLimit.test(text)) {
    return new BatonixError("RateLimit", "subscription limit reached", {
      resetsAt: (liveRejection ? f.rateLimit?.resetsAt : undefined) ?? exhaustedReset(f.limits),
    });
  }

  if (patterns.login.test(text)) {
    return new BatonixError("AuthExpired", "the agent needs to log in again", {
      hint: f.loginHint,
    });
  }

  if (patterns.sessionNotFound.test(text)) {
    return new BatonixError("Transient", "agent session not found", { code: "session_not_found" });
  }

  if (patterns.badOptions.test(text)) {
    return new BatonixError("Fatal", `invalid ${cliName} launch options: ${shortFailure(f)}`);
  }

  // Crashes, overload, network errors and anything unrecognized: bounded retries.
  return new BatonixError("Transient", shortFailure(f), {
    code: f.signal ? `signal_${f.signal}` : undefined,
  });
}

/**
 * A rejection that still holds: its reset is ahead and extra usage does not pay
 * for the requests. An old rejection or a warning says nothing about this failure.
 */
function isLiveRejection(rateLimit: RateLimitInfo | undefined): boolean {
  if (rateLimit?.status !== "rejected" || rateLimit.overage) return false;

  return rateLimit.resetsAt === undefined || rateLimit.resetsAt > Date.now() / 1000;
}

/** The earliest future reset among the windows that are used up. */
function exhaustedReset(limits: LimitWindows | undefined): number | undefined {
  const now = Date.now() / 1000;
  const resets = Object.values(limits ?? {})
    .filter((window) => window.utilization >= 1 && (window.resetsAt ?? 0) > now)
    .map((window) => window.resetsAt as number);

  return resets.length > 0 ? Math.min(...resets) : undefined;
}

function shortFailure(f: CliFailure): string {
  return lastLines(`${f.resultText ?? ""}\n${f.stderr}`, f.exitCode);
}
