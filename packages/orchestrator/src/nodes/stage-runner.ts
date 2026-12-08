import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { getAdapter } from "@batonix/adapters/registry";
import type { AgentAdapter, AgentTask, AgentUsage } from "@batonix/core/agent";
import { loadPipelineConfig } from "@batonix/core/config";
import { BatonixError, formatResetTime } from "@batonix/core/errors";
import { progress } from "@batonix/core/progress";
import type { RoleId } from "@batonix/core/role-ids";
import { commitAll, headSha, resetTo, roleAuthor } from "@batonix/workspace/git";
import { Journal, type JournalEntry, stageLogFile } from "@batonix/workspace/journal";
import { type Project, projectAt } from "@batonix/workspace/project";
import { appendUsage, latestLimits, readUsage } from "@batonix/workspace/usage";
import { budgetBreach, percent, windowLabel } from "../budget.ts";
import type { BatonixStateT, BatonixUpdate, PauseInfo } from "../graph/state.ts";
import {
  discussionPrompt,
  interruptedPrompt,
  qualityPrompt,
  revisionPrompt,
  type StageBrief,
  taskPrompt,
} from "../roles/prompts.ts";
import { loadRole, type RoleSpec } from "../roles/roles.ts";
import { stageSummary } from "../usage-report.ts";

const BACKOFF_SECONDS = [5, 20, 60];

/**
 * Everything one run of a stage needs, resolved once when its node starts.
 * The runner below is the same for every stage; what differs (where the agent
 * works, what it is told, how its result is checked, where the graph goes
 * next) comes in through the last five fields.
 */
export interface Stage {
  /** Journal key and log name: the role id, or "T-003/developer" in the task loop. */
  key: string;
  roleId: RoleId;
  role: RoleSpec;
  adapter: AgentAdapter;
  project: Project;
  journal: Journal;
  transientRetryLimit: number;
  feedback?: string;
  /** "claude/opus": shown in progress output. */
  who: string;
  startedAt: number;
  /** Where the agent works: the product repo or the task's worktree. */
  cwd: string;
  brief: StageBrief;
  /** Folders outside `cwd` the agent may read. */
  readableDirs: string[];
  /** The orchestrator's own check of the result; an empty list means done. */
  validate: (entry: JournalEntry) => string[];
  /**
   * The stage's own part of the update after success: at least `next`. `reply`
   * is the agent's final message of its last run.
   */
  finish: (entry: JournalEntry, reply: string) => BatonixUpdate;
}

/** The fields every stage resolves the same way; the caller adds the rest. */
export type StageBase = Omit<Stage, "cwd" | "brief" | "readableDirs" | "validate" | "finish">;

/**
 * How the next agent run should be phrased:
 * fresh = the full task, interrupted = "finish what you started",
 * quality = "fix these validation problems", revision = "rework after feedback".
 */
type RunMode = "fresh" | "interrupted" | "quality" | "revision";

interface StageRun {
  entry: JournalEntry;
  mode: RunMode;
}

/** What one agent run left: the journal entry, its error or its final reply. */
interface AgentAttempt {
  entry: JournalEntry;
  error?: BatonixError;
  reply: string;
}

/** After an agent error the runner either stops with an update or tries again. */
type ErrorReaction = { stop: true; update: BatonixUpdate } | { stop: false; run: StageRun };

export function stageBase(roleId: RoleId, key: string, state: BatonixStateT): StageBase {
  const project = projectAt(state.projectDir);
  const role = loadRole(roleId);
  const adapter = getAdapter(role.provider);

  return {
    key,
    roleId,
    role,
    adapter,
    project,
    journal: new Journal(project),
    transientRetryLimit: loadPipelineConfig().defaults.transient_retries,
    feedback: state.feedback[roleId] || undefined,
    who: `${adapter.id}/${role.model}`,
    startedAt: Date.now(),
  };
}

/**
 * Attempts the stage until its result passes validation or a human is needed.
 * Never calls interrupt() itself: when it needs a human it returns `pause`, and
 * the graph routes to the shared pause node.
 */
export async function runStage(stage: Stage): Promise<BatonixUpdate> {
  const overBudget = pauseIfOverBudget(stage);

  if (overBudget) return overBudget;

  let run = startOrContinueRun(stage);

  while (true) {
    if (attemptsExhausted(stage, run)) return blockedByValidation(stage, run);

    const attempt = await runAgentOnce(stage, run);

    run = { ...run, entry: attempt.entry };

    if (attempt.error) {
      const reaction = await reactToError(stage, run, attempt.error);

      if (reaction.stop) return reaction.update;

      run = reaction.run;
      continue;
    }

    const problems = stage.validate(run.entry);

    if (problems.length === 0) return completeStage(stage, attempt.reply);

    run = retryWithProblems(stage, run, problems);
  }
}

// --- Starting or continuing a run ---------------------------------------------

/**
 * A "running" entry means the last run never finished: continue it. A finished
 * session that got feedback (a gate rejection, review findings) is continued
 * too, so the agent keeps its context. Anything else starts from scratch.
 */
function startOrContinueRun(stage: Stage): StageRun {
  const entry = stage.journal.get(stage.key);

  if (entry?.status === "running") return continueRun(stage, entry);
  if (entry?.sessionStarted && stage.feedback) return reviseRun(stage, entry);

  return startRun(stage);
}

function startRun(stage: Stage): StageRun {
  const entry = stage.journal.set(stage.key, {
    status: "running",
    sessionId: randomUUID(),
    sessionStarted: false,
    headBefore: headSha(stage.cwd),
    attempt: 1,
    transientRetries: 0,
  });

  progress.stageStart(stage.key, stage.who);

  return { entry, mode: "fresh" };
}

function continueRun(stage: Stage, entry: JournalEntry): StageRun {
  const note = `continuing (attempt ${entry.attempt}/${stage.role.maxAttempts})`;

  progress.stageStart(stage.key, stage.who, note);

  return { entry, mode: entry.problems?.length ? "quality" : "interrupted" };
}

function reviseRun(stage: Stage, previous: JournalEntry): StageRun {
  const entry = stage.journal.set(stage.key, {
    status: "running",
    sessionId: previous.sessionId,
    sessionStarted: true,
    headBefore: headSha(stage.cwd),
    attempt: 1,
    transientRetries: 0,
  });

  progress.stageStart(stage.key, stage.who, "revising after feedback");

  return { entry, mode: "revision" };
}

// --- Running the agent --------------------------------------------------------

/** One agent run, with the live "working…" line shown while it lasts. */
async function runAgentOnce(stage: Stage, run: StageRun): Promise<AgentAttempt> {
  progress.agentStarted(stage.cwd);

  try {
    return await readAgentRun(stage, run);
  } finally {
    progress.agentStopped();
  }
}

async function readAgentRun(stage: Stage, run: StageRun): Promise<AgentAttempt> {
  let entry = run.entry;
  let finished = false;
  let reply = "";
  let error: BatonixError | undefined;
  let usage: AgentUsage | undefined;

  for await (const event of stage.adapter.run(buildAgentTask(stage, run))) {
    progress.agentEvent(event);

    if (event.type === "session") entry = markSessionStarted(stage, entry, event.sessionId);
    if (event.type === "done") finished = true;
    if (event.type === "done") reply = event.summary;
    if (event.type === "error") error = event.error;
    if (event.type === "done" || event.type === "error") usage = event.usage;
  }

  recordUsage(stage, { entry, mode: run.mode }, usage, finished);

  if (!finished && !error) {
    error = new BatonixError("Transient", "the agent exited without a result");
  }

  return { entry, error, reply };
}

/** One line in .batonix/usage.jsonl per agent run that reported its usage. */
function recordUsage(stage: Stage, run: StageRun, usage: AgentUsage | undefined, ok: boolean) {
  if (!usage) return;

  appendUsage(stage.project, {
    at: new Date().toISOString(),
    stage: stage.key,
    provider: stage.adapter.id,
    sessionId: run.entry.sessionId,
    mode: run.mode,
    ok,
    ...usage,
  });
}

function buildAgentTask(stage: Stage, run: StageRun): AgentTask {
  const resume = canResumeSession(stage, run);

  return {
    role: stage.roleId,
    cwd: stage.cwd,
    prompt: promptFor(stage, run, resume),
    systemPrompt: stage.role.instructions,
    model: stage.role.model,
    effort: stage.role.effort,
    allowedTools: stage.role.allowedTools,
    timeoutMs: stage.role.timeoutMs,
    sessionId: run.entry.sessionId,
    resume,
    readableDirs: stage.readableDirs,
    logFile: stageLogFile(stage.project, stage.key),
  };
}

function canResumeSession(stage: Stage, run: StageRun): boolean {
  return run.entry.sessionStarted && stage.adapter.capabilities.resume;
}

/** A new session gets the full task; a resumed one only hears what changed. */
function promptFor(stage: Stage, run: StageRun, resume: boolean): string {
  if (!resume) {
    return taskPrompt(stage.role.title, stage.brief, {
      feedback: stage.feedback,
      problems: run.entry.problems,
      pipelineBrief: loadPipelineConfig().brief,
    });
  }

  const { conversation } = stage.brief;

  if (run.mode === "revision" && stage.feedback) return revisionFor(stage.feedback, conversation);
  if (run.mode === "quality") return qualityPrompt(run.entry.problems ?? [], conversation);

  return interruptedPrompt(conversation);
}

/** Feedback on a finished session: a rework comment, or the human's answer in a conversation. */
function revisionFor(feedback: string, conversation: StageBrief["conversation"]): string {
  return conversation ? discussionPrompt(feedback, conversation) : revisionPrompt(feedback);
}

function markSessionStarted(stage: Stage, entry: JournalEntry, sessionId: string): JournalEntry {
  if (entry.sessionStarted) return entry;

  return stage.journal.update(stage.key, { sessionStarted: true, sessionId });
}

// --- Reacting to agent errors -------------------------------------------------

async function reactToError(
  stage: Stage,
  run: StageRun,
  error: BatonixError,
): Promise<ErrorReaction> {
  const entry = stage.journal.update(stage.key, { lastError: error.toInfo() });

  if (error.kind === "Fatal") throw error;
  if (error.kind === "RateLimit") return stop(pauseForRateLimit(stage, error));
  if (error.kind === "AuthExpired") return stop(pauseForLogin(stage, error));
  if (error.code === "session_not_found") return retry(restartWithNewSession(stage, entry));
  if (retriesUsedUp(stage, entry)) return stop(blockedByFailures(stage, error));

  return retry(await waitAndRetry(stage, { ...run, entry }, error));
}

function retriesUsedUp(stage: Stage, entry: JournalEntry): boolean {
  return entry.transientRetries >= stage.transientRetryLimit;
}

function stop(update: BatonixUpdate): ErrorReaction {
  return { stop: true, update };
}

function retry(run: StageRun): ErrorReaction {
  return { stop: false, run };
}

/** The CLI forgot the session: roll back its partial work and start clean. */
function restartWithNewSession(stage: Stage, entry: JournalEntry): StageRun {
  resetTo(stage.cwd, entry.headBefore);

  const fresh = stage.journal.update(stage.key, {
    sessionId: randomUUID(),
    sessionStarted: false,
  });

  progress.retry(
    stage.key,
    "agent session lost: resetting to the pre-stage commit and starting over",
  );

  return { entry: fresh, mode: "fresh" };
}

async function waitAndRetry(stage: Stage, run: StageRun, error: BatonixError): Promise<StageRun> {
  const wait = BACKOFF_SECONDS[run.entry.transientRetries] ?? 60;

  const entry = stage.journal.update(stage.key, {
    transientRetries: run.entry.transientRetries + 1,
  });

  progress.retry(stage.key, `failure (${error.message}), retrying in ${wait}s`);
  await sleep(wait * 1000);

  return { entry, mode: "interrupted" };
}

// --- Pausing for a human ------------------------------------------------------

export function pauseStage(
  stage: Pick<StageBase, "roleId" | "key">,
  info: Omit<PauseInfo, "stage">,
): BatonixUpdate {
  return {
    pause: { ...info, stage: stage.roleId, journalKey: stage.key },
    stages: { [stage.key]: info.kind === "blocked" ? "blocked" : "paused" },
  };
}

function pauseForRateLimit(stage: Stage, error: BatonixError): BatonixUpdate {
  const message =
    error.code === "credits"
      ? `${stage.adapter.id}: ${error.message}`
      : `${stage.adapter.id} subscription limit, resets at ${formatResetTime(error.resetsAt)}`;

  return pauseStage(stage, {
    kind: "rate_limit",
    message,
    resetsAt: error.resetsAt,
    hint: error.hint,
  });
}

/**
 * The budget from pipelines/default.yaml: while a subscription limit window is
 * used past its threshold, no new stage starts. Pauses like a rate limit, so
 * `batonix resume` after the reset just continues.
 */
function pauseIfOverBudget(stage: Stage): BatonixUpdate | undefined {
  const limits = latestLimits(readUsage(stage.project));
  const breach = budgetBreach(limits, loadPipelineConfig().budget);

  if (!breach) return undefined;

  const window = windowLabel(breach.window);

  return pauseStage(stage, {
    kind: "rate_limit",
    message: `budget: the ${window} limit is ${percent(breach.utilization)} used (threshold ${percent(breach.threshold)}), resets at ${formatResetTime(breach.resetsAt)}`,
    resetsAt: breach.resetsAt,
  });
}

function pauseForLogin(stage: Stage, error: BatonixError): BatonixUpdate {
  return pauseStage(stage, { kind: "auth", message: error.message, hint: stage.adapter.loginHint });
}

function blockedByFailures(stage: Stage, error: BatonixError): BatonixUpdate {
  return pauseStage(stage, {
    kind: "blocked",
    message: `${stage.key}: repeated agent failure: ${error.message}`,
  });
}

function attemptsExhausted(stage: Stage, run: StageRun): boolean {
  return run.entry.attempt > stage.role.maxAttempts;
}

function blockedByValidation(stage: Stage, run: StageRun): BatonixUpdate {
  return pauseStage(stage, {
    kind: "blocked",
    message: `${stage.key}: ${stage.role.maxAttempts} attempts failed validation (work dir: ${stage.cwd})`,
    problems: run.entry.problems,
  });
}

// --- Finishing the stage ------------------------------------------------------

function retryWithProblems(stage: Stage, run: StageRun, problems: string[]): StageRun {
  const entry = stage.journal.update(stage.key, { attempt: run.entry.attempt + 1, problems });

  progress.retry(stage.key, `validation failed: ${firstLines(problems)}`);

  return { entry, mode: "quality" };
}

/** Command output can be long: the terminal gets a short version, the agent the whole. */
function firstLines(problems: string[]): string {
  return problems.map((problem) => problem.split("\n")[0]).join("; ");
}

function completeStage(stage: Stage, reply: string): BatonixUpdate {
  const message = `batonix(${stage.key}): ${stage.brief.outputs.join(", ")}`;

  commitAll(stage.cwd, message, roleAuthor(stage.roleId));

  const done = stage.journal.update(stage.key, {
    status: "done",
    problems: undefined,
    lastError: undefined,
  });

  progress.stageDone(stage.key, stage.who, stage.startedAt, stage.brief.outputs);
  progress.usage(stageSummary(readUsage(stage.project), stage.key));

  const own = stage.finish(done, reply);

  return {
    pause: null,
    ...own,
    stages: { [stage.key]: "done", ...own.stages },
    feedback: { [stage.roleId]: "", ...own.feedback },
  };
}
