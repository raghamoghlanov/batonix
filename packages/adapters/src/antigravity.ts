import { execFile } from "node:child_process";
import { promisify } from "node:util";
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

/** The terminal `result` event of `agy --print --output-format stream-json`. */
export interface AntigravityResult {
  conversation_id?: string;
  /** "SUCCESS" or "ERROR". */
  status?: string;
  response?: string;
  /** Set only when the turn ended early: print_timeout, interrupted or error. */
  finished_reason?: string;
  error?: unknown;
  duration_seconds?: number;
  num_turns?: number;
  usage?: AntigravityTokens;
}

/** Tokens of this run only. `input_tokens` leaves out the cache reads. */
interface AntigravityTokens {
  input_tokens?: number;
  output_tokens?: number;
  thinking_tokens?: number;
  cache_read_tokens?: number;
}

/** The permission rules of one run, passed with `--settings`; never saved. */
export interface PermissionRules {
  allow: string[];
  deny: string[];
}

const execFileAsync = promisify(execFile);

/** For `agy usage` and `agy models`, which answer without an agent turn. */
const INFO_COMMAND_TIMEOUT_MS = 20_000;

/**
 * Antigravity CLI adapter (`agy`, formerly the Gemini CLI): runs `agy --print`
 * headless with stream-json output. Uses the Google account login, never an API key.
 */
export class AntigravityAdapter implements AgentAdapter {
  readonly id = "antigravity" as const;
  readonly capabilities = { resume: true };
  readonly loginHint = "run `agy` in a terminal and sign in with your Google account";
  private readonly bin: string;
  private models?: Promise<string[]>;

  constructor(bin = process.env.BATONIX_ANTIGRAVITY_BIN ?? "agy") {
    this.bin = bin;
  }

  buildArgs(task: AgentTask): string[] {
    return [
      "--print",
      promptText(task),
      "--output-format",
      "stream-json",
      // File edits in the workspace go through; any other action that would ask
      // for approval is denied, since a headless run has no one to ask.
      "--mode",
      "accept-edits",
      "--disable-slash-commands",
      "--settings",
      JSON.stringify({ permissions: permissionRules(task) }),
      ...(task.model ? ["--model", task.model] : []),
      // agy picks the conversation id itself: the `session` event reports it,
      // and the orchestrator passes it back here to resume.
      ...(task.resume ? ["--conversation", task.sessionId] : []),
    ];
  }

  async doctor(): Promise<DoctorCheck[]> {
    const version = await runCommand(this.bin, ["--version"]);
    const quota = version.ok ? await readQuota(this.bin) : undefined;
    const apiKeySet = Boolean(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY);

    return [
      {
        name: "agy CLI installed",
        ok: version.ok,
        detail: version.ok ? version.stdout.trim() : `not found (${this.bin})`,
      },
      {
        name: "agy signed in",
        ok: quota !== undefined,
        detail: quota ? "account quota is readable" : this.loginHint,
      },
      {
        name: "GEMINI_API_KEY / GOOGLE_API_KEY not set",
        ok: !apiKeySet,
        detail: apiKeySet
          ? "set: the orchestrator strips it from agents, but better remove it from the environment"
          : "using the subscription",
      },
    ];
  }

  /** `agy models`, read once per process; spends no quota. */
  listModels(): Promise<string[]> {
    this.models ??= this.readModelsWhenSignedIn();

    return this.models;
  }

  /**
   * Signed out, `agy models` may still answer, maybe with no models at all; the
   * human would then be told about a wrong model instead of the login. So the
   * login is checked first, with the same free `agy usage` the runs use.
   */
  private async readModelsWhenSignedIn(): Promise<string[]> {
    const problem = await signInProblem(this.bin);

    if (problem) throw new BatonixError("AuthExpired", problem, { hint: this.loginHint });

    return readModels(this.bin);
  }

  async *run(task: AgentTask): AsyncGenerator<AgentEvent> {
    const child = spawnAgent(this.bin, this.buildArgs(task), task.cwd);
    const exited = waitForExit(child);
    const stderr = collectStderr(child);
    const timeout = killAfter(child, task.timeoutMs);
    const stream = new AntigravityStream();

    try {
      yield* readEvents(child, task.logFile, stream);
    } finally {
      timeout.cancel();
    }

    const exit = await exited;
    const limits = exit.error ? undefined : await readQuota(this.bin);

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
    const stream = new AntigravityStream();

    return lines.flatMap((line) => {
      const record = parseJsonLine(line);

      if (!record) return [];

      const events = stream.read(record);

      return record.event === "result" && stream.result
        ? [...events, resultEvent(stream.result, stream.usage())]
        : events;
    });
  }

  /** Every run ends with exactly one `done` or `error` event. */
  private finalEvent(task: AgentTask, end: RunEnd): AgentEvent {
    if (end.exit.error) return errorEvent(spawnFailure("agy", this.bin, end.exit.error));
    if (end.timedOut) return errorEvent(timeoutError(task.timeoutMs));

    const result = end.stream.result;
    const usage = end.stream.usage(end.limits, task.model);

    if (result && end.exit.code === 0 && isSuccess(result)) return resultEvent(result, usage);

    return errorEvent(
      classifyAntigravityFailure({
        resultText: result ? failureText(result) : undefined,
        stderr: end.stderr,
        exitCode: end.exit.code,
        signal: end.exit.signal,
        limits: end.limits,
        loginHint: this.loginHint,
      }),
      usage,
    );
  }
}

/** What is known once the process has exited. */
interface RunEnd {
  exit: ProcessExit;
  timedOut: boolean;
  stream: AntigravityStream;
  stderr: string;
  limits?: Record<string, LimitWindow>;
}

// --- Command line -------------------------------------------------------------

/**
 * agy has no flag for an extra system prompt, so a new conversation starts with
 * the role instructions; a resumed one already has them in its history.
 */
export function promptText(task: AgentTask): string {
  if (task.resume || !task.systemPrompt.trim()) return task.prompt;

  return `${task.systemPrompt.trim()}\n\n---\n\n${task.prompt}`;
}

/**
 * Translates the role's Claude-style tool list into agy permission rules.
 * Reading and searching the workspace needs no rule; writing, commands and web
 * reads are denied unless the role lists them. "Bash(git diff:*)" becomes the
 * prefix rule "command(git diff)". An empty list means no limits, as in Claude.
 */
export function permissionRules(task: AgentTask): PermissionRules {
  const tools = task.allowedTools ?? [];
  const readDirs = (task.readableDirs ?? []).map((dir) => `read_file(${dir})`);

  if (tools.length === 0) return { allow: readDirs, deny: [] };

  return {
    allow: [...commandRules(tools), ...readDirs],
    deny: [
      ...(tools.some(isWriteTool) ? [] : ["write_file(*)"]),
      ...(tools.some(isCommandTool) ? [] : ["command(*)"]),
      ...(tools.some(isWebTool) ? [] : ["read_url(*)"]),
    ],
  };
}

function commandRules(tools: string[]): string[] {
  return tools.filter(isCommandTool).map((tool) => {
    const pattern = /^Bash\((.*)\)$/.exec(tool)?.[1];
    const prefix = pattern?.replace(/:?\s*\*$/, "").trim();

    return prefix ? `command(${prefix})` : "command(*)";
  });
}

function isWriteTool(tool: string): boolean {
  return ["Write", "Edit", "MultiEdit", "NotebookEdit"].includes(tool);
}

function isCommandTool(tool: string): boolean {
  return tool === "Bash" || tool.startsWith("Bash(");
}

function isWebTool(tool: string): boolean {
  return tool === "WebFetch" || tool === "WebSearch";
}

// --- Stream events ------------------------------------------------------------

/**
 * Translates `agy` stream-json lines into normalized events. Reply text comes
 * as deltas, so it is collected per step and reported once the step is done.
 */
export class AntigravityStream {
  result?: AntigravityResult;
  model?: string;
  private readonly texts = new Map<number, string>();
  private readonly toolSteps = new Set<number>();

  read(record: Record<string, unknown>): AgentEvent[] {
    if (record.event === "init") return [this.sessionEvent(record)];
    if (record.event === "step_update") return this.stepEvents(asRecord(record.step_update));
    if (record.event === "result") this.result = asRecord(record.result) as AntigravityResult;

    return [];
  }

  /** Tokens of this run from the `result` event, under the model the `init` event named. */
  usage(limits?: Record<string, LimitWindow>, fallbackModel?: string): AgentUsage | undefined {
    if (!this.result) return undefined;

    const model = this.model ?? fallbackModel ?? "default";
    const seconds = this.result.duration_seconds;

    return {
      models: { [model]: tokenUsage(this.result.usage ?? {}) },
      turns: this.result.num_turns,
      durationMs: seconds === undefined ? undefined : Math.round(seconds * 1000),
      limits,
    };
  }

  private sessionEvent(record: Record<string, unknown>): AgentEvent {
    const init = asRecord(record.init);

    // A log holds several runs, and each run numbers its steps from 0.
    this.texts.clear();
    this.toolSteps.clear();
    this.model = typeof init.model === "string" ? init.model : undefined;

    return { type: "session", sessionId: String(record.conversation_id), model: this.model };
  }

  private stepEvents(step: Record<string, unknown>): AgentEvent[] {
    const index = Number(step.step_index);

    if (step.step_type === "tool") return this.toolEvent(index, step);
    if (step.step_type === "agent_response") return this.textEvent(index, step);

    return [];
  }

  /** A tool step is reported once, when it first shows up. */
  private toolEvent(index: number, step: Record<string, unknown>): AgentEvent[] {
    if (this.toolSteps.has(index)) return [];

    this.toolSteps.add(index);

    const info = asRecord(step.tool_info);
    const name = String(step.tool_name ?? info.name ?? "tool");

    return [{ type: "tool", name, detail: describeToolParameters(info.parameters) }];
  }

  private textEvent(index: number, step: Record<string, unknown>): AgentEvent[] {
    const delta = typeof step.text_delta === "string" ? step.text_delta : "";
    const text = (this.texts.get(index) ?? "") + delta;

    if (step.state === "ACTIVE") {
      this.texts.set(index, text);

      return [];
    }

    this.texts.delete(index);

    return text.trim() ? [{ type: "text", text }] : [];
  }
}

/**
 * Reads stream-json lines, logs them raw and yields normalized events.
 * The `result` event is kept in `stream`.
 */
async function* readEvents(
  child: AgentProcess,
  logFile: string | undefined,
  stream: AntigravityStream,
): AsyncGenerator<AgentEvent> {
  for await (const record of readJsonLines(child, logFile)) {
    yield* stream.read(record);
  }
}

const TOOL_TARGET_KEYS = [
  "Path",
  "AbsolutePath",
  "TargetFile",
  "File",
  "CommandLine",
  "DirectoryPath",
  "SearchPath",
  "Query",
  "Pattern",
  "Url",
];

function describeToolParameters(parameters: unknown): string | undefined {
  const params = asRecord(parameters);
  const key = TOOL_TARGET_KEYS.find((name) => typeof params[name] === "string");
  const value = key ? params[key] : undefined;

  return typeof value === "string" ? value.split("\n")[0]?.slice(0, 120) : undefined;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

// --- Result and usage ---------------------------------------------------------

function isSuccess(result: AntigravityResult): boolean {
  return result.status === "SUCCESS" && !result.finished_reason;
}

function resultEvent(result: AntigravityResult, usage?: AgentUsage): AgentEvent {
  if (!isSuccess(result)) {
    return errorEvent(new BatonixError("Transient", failureText(result)), usage);
  }

  return { type: "done", summary: result.response ?? "", durationMs: usage?.durationMs, usage };
}

function failureText(result: AntigravityResult): string {
  const error = typeof result.error === "string" ? result.error : JSON.stringify(result.error);

  return [result.finished_reason, error ?? result.status].filter(Boolean).join(": ");
}

/** Thinking tokens are billed as output, so they count as output here. */
function tokenUsage(tokens: AntigravityTokens): TokenUsage {
  return {
    inputTokens: tokens.input_tokens ?? 0,
    outputTokens: (tokens.output_tokens ?? 0) + (tokens.thinking_tokens ?? 0),
    cacheReadTokens: tokens.cache_read_tokens ?? 0,
    cacheWriteTokens: 0,
    // A subscription run reports no price.
    costUsd: 0,
  };
}

// --- Models -------------------------------------------------------------------

async function readModels(bin: string): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync(bin, ["models"], {
      env: childEnv(),
      timeout: INFO_COMMAND_TIMEOUT_MS,
    });

    return parseModels(stdout);
  } catch (error) {
    throw new BatonixError("Fatal", `cannot list the agy models: ${modelsFailure(bin, error)}`);
  }
}

function modelsFailure(bin: string, error: unknown): string {
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return `agy CLI not found (${bin})`;

  const stderr = (error as { stderr?: string }).stderr;

  return lastLines(stderr ?? String(error), null);
}

/** `agy models` prints one "<id>\t<display name>" line per model. */
export function parseModels(stdout: string): string[] {
  return stdout
    .split("\n")
    .map((line) => line.split("\t")[0]?.trim() ?? "")
    .filter((id) => id && !id.includes(" "));
}

// --- Account quota ------------------------------------------------------------

/**
 * The account's limit windows from `agy usage --json`, which answers without an
 * agent turn and spends no quota. Undefined when agy cannot tell (not signed in).
 */
export async function readQuota(bin: string): Promise<Record<string, LimitWindow> | undefined> {
  try {
    return await readUsage(bin);
  } catch {
    return undefined;
  }
}

/** Why agy cannot run an agent: not installed or not signed in; undefined when it can. */
export async function signInProblem(bin: string): Promise<string | undefined> {
  try {
    const quota = await readUsage(bin);

    return quota ? undefined : "agy is not signed in";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return `agy CLI not found (${bin})`;

    return "agy is not signed in";
  }
}

async function readUsage(bin: string): Promise<Record<string, LimitWindow> | undefined> {
  const { stdout } = await execFileAsync(bin, ["usage", "--json"], {
    env: childEnv(),
    timeout: INFO_COMMAND_TIMEOUT_MS,
  });

  return parseQuota(JSON.parse(stdout));
}

/**
 * agy splits the quota into model groups, each with a 5-hour and a weekly
 * bucket: "gemini-5h", "3p-weekly" ("3p" = third-party: the Claude and GPT
 * models inside agy). Each bucket becomes a window named like Claude's, with
 * the provider and group in front: "antigravity_gemini_five_hour",
 * "antigravity_other_seven_day". The prefix keeps them apart from Claude's
 * own "five_hour", and `budget` in the pipeline yaml uses these names.
 */
export function parseQuota(output: unknown): Record<string, LimitWindow> | undefined {
  const data = asRecord(asRecord(asRecord(output).command).data);

  if (!Array.isArray(data.groups)) return undefined;

  const buckets = data.groups.flatMap((group) => {
    const groupBuckets = asRecord(group).buckets;

    return Array.isArray(groupBuckets) ? groupBuckets.map(asRecord) : [];
  });

  return Object.fromEntries(buckets.flatMap(limitWindow));
}

function limitWindow(bucket: Record<string, unknown>): Array<[string, LimitWindow]> {
  if (typeof bucket.id !== "string" || typeof bucket.remaining_fraction !== "number") return [];

  const resetsAt = Date.parse(String(bucket.reset_time)) / 1000;

  return [
    [
      windowName(bucket.id, bucket.window),
      {
        utilization: 1 - bucket.remaining_fraction,
        // An unused group reports the epoch: no reset is known.
        resetsAt: resetsAt > 0 ? resetsAt : undefined,
      },
    ],
  ];
}

const QUOTA_GROUPS: Record<string, string> = { gemini: "gemini", "3p": "other" };

const QUOTA_PERIODS: Record<string, string> = { "5h": "five_hour", weekly: "seven_day" };

/** A bucket agy adds later keeps its own id: "antigravity_<id>". */
function windowName(bucketId: string, period: unknown): string {
  const group = QUOTA_GROUPS[bucketId.split("-")[0] ?? ""];
  const window = QUOTA_PERIODS[String(period)];

  if (group && window) return `antigravity_${group}_${window}`;

  return `antigravity_${bucketId.replace(/[^a-z0-9]+/gi, "_")}`;
}

/** The earliest future reset among the windows that are used up. */
function exhaustedReset(limits: Record<string, LimitWindow> | undefined): number | undefined {
  const now = Date.now() / 1000;
  const resets = Object.values(limits ?? {})
    .filter((window) => window.utilization >= 1 && (window.resetsAt ?? 0) > now)
    .map((window) => window.resetsAt as number);

  return resets.length > 0 ? Math.min(...resets) : undefined;
}

// --- Failure classification ---------------------------------------------------

export interface AntigravityFailure {
  resultText?: string;
  stderr: string;
  exitCode: number | null;
  signal?: string | null;
  limits?: Record<string, LimitWindow>;
  loginHint?: string;
}

const RATE_LIMIT_TEXT =
  /usage limit reached|resource_exhausted|out of quota|quota exceeded|exhausted your capacity|rate.?limit|\b429\b/;

const LOGIN_TEXT =
  /not logged in|not signed in|sign in again|authentication expired|\/login|unauthenticated|\b401\b/;

const SESSION_NOT_FOUND_TEXT = /conversation .*not found/;

const BAD_OPTIONS_TEXT =
  /provided but not defined|invalid model selection|not recognized as a known model|usage of agy/;

/** Maps a failed agy run onto the orchestrator's error classes. */
export function classifyAntigravityFailure(f: AntigravityFailure): BatonixError {
  const text = `${f.resultText ?? ""}\n${f.stderr}`.toLowerCase();

  if (RATE_LIMIT_TEXT.test(text)) {
    return new BatonixError("RateLimit", "subscription limit reached", {
      resetsAt: exhaustedReset(f.limits),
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
    return new BatonixError("Fatal", `invalid agy launch options: ${shortFailure(f)}`);
  }

  // Crashes, overload, network errors and anything unrecognized: bounded retries.
  return new BatonixError("Transient", shortFailure(f), {
    code: f.signal ? `signal_${f.signal}` : undefined,
  });
}

function shortFailure(f: AntigravityFailure): string {
  return lastLines(`${f.resultText ?? ""}\n${f.stderr}`, f.exitCode);
}
