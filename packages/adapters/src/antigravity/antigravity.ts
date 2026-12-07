import type {
  AgentEvent,
  AgentTask,
  AgentUsage,
  DoctorCheck,
  ModelOption,
  TokenUsage,
} from "@batonix/core/agent";
import { runCommand } from "@batonix/core/child-env";
import { BatonixError } from "@batonix/core/errors";
import {
  type AgentStream,
  CliAdapter,
  effortArgs,
  type FailurePatterns,
  type LimitWindows,
  type RunResult,
  readEffortLevels,
} from "../cli-adapter.ts";
import { asRecord } from "../process.ts";
import { readModels, readQuota, signInProblem } from "./antigravity-account.ts";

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

/**
 * Antigravity CLI adapter (`agy`, formerly the Gemini CLI): runs `agy --print`
 * headless with stream-json output. Uses the Google account login, never an API key.
 */
export class AntigravityAdapter extends CliAdapter {
  readonly id = "antigravity" as const;
  readonly capabilities = { resume: true };
  readonly loginHint = "run `agy` in a terminal and sign in with your Google account";
  protected readonly cliName = "agy";
  protected readonly failurePatterns = AGY_FAILURE_PATTERNS;
  private models?: Promise<string[]>;

  constructor(bin = process.env.BATONIX_ANTIGRAVITY_BIN ?? "agy") {
    super(bin);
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
      ...effortArgs(task),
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

  /** `agy models` grouped by the effort suffix of their ids. */
  async modelOptions(): Promise<ModelOption[]> {
    const [models, efforts] = await Promise.all([this.listModels(), readEffortLevels(this.bin)]);

    return groupModelsByEffort(models, efforts);
  }

  protected newStream(model?: string): AntigravityStream {
    return new AntigravityStream(model);
  }

  /** agy's stream has no limit events: the quota is read after the run, for free. */
  protected limitsAfterRun(): Promise<LimitWindows | undefined> {
    return readQuota(this.bin);
  }
}

// --- Models -------------------------------------------------------------------

/**
 * agy lists one id per model and effort: "gemini-4-neon-low", "gemini-4-neon-high".
 * They become one option, "gemini-4-neon", whose effort picks the id; an id
 * without an effort suffix is an option with no effort to choose.
 */
export function groupModelsByEffort(models: string[], efforts: string[]): ModelOption[] {
  const groups = new Map<string, string[]>();

  for (const model of models) {
    const [family, effort] = splitEffortSuffix(model, efforts);
    const known = groups.get(family) ?? [];

    groups.set(family, effort ? [...known, effort] : known);
  }

  return [...groups].map(([family, found]) =>
    familyOption(
      family,
      efforts.filter((effort) => found.includes(effort)),
    ),
  );
}

function splitEffortSuffix(model: string, efforts: string[]): [string, string | undefined] {
  const effort = efforts.find((level) => model.endsWith(`-${level}`));

  if (!effort) return [model, undefined];

  return [model.slice(0, -effort.length - 1), effort];
}

function familyOption(family: string, efforts: string[]): ModelOption {
  return {
    label: family,
    efforts,
    effortRequired: efforts.length > 0,
    choose: (effort?: string) => ({
      model: effort && efforts.includes(effort) ? `${family}-${effort}` : family,
    }),
  };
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
export class AntigravityStream implements AgentStream {
  model?: string;
  private resultRecord?: AntigravityResult;
  private readonly fallbackModel?: string;
  private readonly texts = new Map<number, string>();
  private readonly toolSteps = new Set<number>();

  /** `fallbackModel`: the model the task asked for, used when `init` names none. */
  constructor(fallbackModel?: string) {
    this.fallbackModel = fallbackModel;
  }

  read(record: Record<string, unknown>): AgentEvent[] {
    if (record.event === "init") return [this.sessionEvent(record)];
    if (record.event === "step_update") return this.stepEvents(asRecord(record.step_update));
    if (this.isResult(record)) this.resultRecord = asRecord(record.result) as AntigravityResult;

    return [];
  }

  isResult(record: Record<string, unknown>): boolean {
    return record.event === "result";
  }

  result(limits?: LimitWindows): RunResult | undefined {
    const result = this.resultRecord;

    if (!result) return undefined;

    const ok = isSuccess(result);

    return {
      ok,
      text: ok ? (result.response ?? "") : failureText(result),
      usage: this.usage(result, limits),
    };
  }

  /** Tokens of this run from the `result` event, under the model the `init` event named. */
  private usage(result: AntigravityResult, limits?: LimitWindows): AgentUsage {
    const model = this.model ?? this.fallbackModel ?? "default";
    const seconds = result.duration_seconds;

    return {
      models: { [model]: tokenUsage(result.usage ?? {}) },
      turns: result.num_turns,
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

// --- Result and usage ---------------------------------------------------------

function isSuccess(result: AntigravityResult): boolean {
  return result.status === "SUCCESS" && !result.finished_reason;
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

// --- Failure classification ---------------------------------------------------

/** What agy's error texts mean; see `classifyCliFailure`. */
export const AGY_FAILURE_PATTERNS: FailurePatterns = {
  rateLimit:
    /usage limit reached|resource_exhausted|out of quota|quota exceeded|exhausted your capacity|rate.?limit|\b429\b/,
  login:
    /not logged in|not signed in|sign in again|authentication expired|\/login|unauthenticated|\b401\b/,
  sessionNotFound: /conversation .*not found/,
  badOptions:
    /provided but not defined|invalid model selection|not recognized as a known model|usage of agy/,
};
