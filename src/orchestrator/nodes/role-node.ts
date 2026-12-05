import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { getAdapter } from "../../adapters/registry.ts";
import type { AgentAdapter, AgentTask } from "../../adapters/types.ts";
import { loadPipelineConfig } from "../../config.ts";
import { commitAll, headSha, resetTo, roleAuthor } from "../../workspace/git.ts";
import { Journal, type JournalEntry } from "../../workspace/journal.ts";
import { type Project, projectAt } from "../../workspace/project.ts";
import { validateTaskFolder } from "../artifacts/tasks.ts";
import { validateArtifact } from "../artifacts/validate.ts";
import { FactoryError, formatResetTime } from "../errors.ts";
import type { NextNode } from "../graph/graph.ts";
import type { FactoryStateT, FactoryUpdate, PauseInfo } from "../graph/state.ts";
import { progress } from "../progress.ts";
import { interruptedPrompt, qualityPrompt, taskPrompt } from "../roles/prompts.ts";
import type { RoleId } from "../roles/role-ids.ts";
import { loadRole, type RoleSpec } from "../roles/roles.ts";

const BACKOFF_SECONDS = [5, 20, 60];

/** Everything a role node needs for one stage, resolved once when the node starts. */
interface Stage {
  roleId: RoleId;
  role: RoleSpec;
  adapter: AgentAdapter;
  project: Project;
  journal: Journal;
  transientRetryLimit: number;
  templatePath?: string;
  feedback?: string;
  /** "claude/opus": shown in progress output. */
  who: string;
  startedAt: number;
}

/**
 * How the next agent run should be phrased:
 * fresh = the full task, interrupted = "finish what you started",
 * quality = "fix these validation problems".
 */
type RunMode = "fresh" | "interrupted" | "quality";

interface StageRun {
  entry: JournalEntry;
  mode: RunMode;
}

/** After an agent error the node either stops with an update or tries again. */
type ErrorReaction = { stop: true; update: FactoryUpdate } | { stop: false; run: StageRun };

/**
 * A graph node that runs one role through its agent until the artifact passes
 * validation. Never calls interrupt() itself: when it needs a human it returns
 * `pause`, and the graph routes to the shared pause node.
 */
export function makeRoleNode(roleId: RoleId, nextNodeOnSuccess: NextNode) {
  return (state: FactoryStateT): Promise<FactoryUpdate> =>
    runStage(prepareStage(roleId, state), nextNodeOnSuccess);
}

/** Attempts the stage until its output passes validation or a human is needed. */
async function runStage(stage: Stage, nextNodeOnSuccess: NextNode): Promise<FactoryUpdate> {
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

    const problems = validateOutputs(stage);

    if (problems.length === 0) return completeStage(stage, nextNodeOnSuccess);

    run = retryWithProblems(stage, run, problems);
  }
}

// --- Preparing the stage ------------------------------------------------------

function prepareStage(roleId: RoleId, state: FactoryStateT): Stage {
  const project = projectAt(state.projectDir);
  const role = loadRole(roleId);
  const adapter = getAdapter(role.provider);

  return {
    roleId,
    role,
    adapter,
    project,
    journal: new Journal(project),
    transientRetryLimit: loadPipelineConfig().defaults.transient_retries,
    templatePath: role.template ? join(project.factoryDir, "templates", role.template) : undefined,
    feedback: state.feedback[roleId],
    who: `${adapter.id}/${role.model ?? "default"}`,
    startedAt: Date.now(),
  };
}

/** A "running" journal entry means the last run of this stage never finished. */
function startOrContinueRun(stage: Stage): StageRun {
  const entry = stage.journal.get(stage.roleId);

  if (entry?.status === "running") return continueRun(stage, entry);

  return startRun(stage);
}

function startRun(stage: Stage): StageRun {
  const entry = stage.journal.set(stage.roleId, {
    status: "running",
    sessionId: randomUUID(),
    sessionStarted: false,
    headBefore: headSha(stage.project.dir),
    attempt: 1,
    transientRetries: 0,
  });

  progress.stageStart(stage.roleId, stage.who);

  return { entry, mode: "fresh" };
}

function continueRun(stage: Stage, entry: JournalEntry): StageRun {
  const note = `continuing (attempt ${entry.attempt}/${stage.role.maxAttempts})`;

  progress.stageStart(stage.roleId, stage.who, note);

  return { entry, mode: entry.problems?.length ? "quality" : "interrupted" };
}

// --- Running the agent --------------------------------------------------------

async function runAgentOnce(
  stage: Stage,
  run: StageRun,
): Promise<{ entry: JournalEntry; error?: FactoryError }> {
  let entry = run.entry;
  let finished = false;
  let error: FactoryError | undefined;

  for await (const event of stage.adapter.run(buildAgentTask(stage, run))) {
    progress.agentEvent(event);

    if (event.type === "session") entry = markSessionStarted(stage, entry, event.sessionId);
    if (event.type === "done") finished = true;
    if (event.type === "error") error = event.error;
  }

  if (!finished && !error) {
    error = new FactoryError("Transient", "the agent exited without a result");
  }

  return { entry, error };
}

function buildAgentTask(stage: Stage, run: StageRun): AgentTask {
  const resume = canResumeSession(stage, run);

  return {
    role: stage.roleId,
    cwd: stage.project.dir,
    prompt: promptFor(stage, run, resume),
    systemPrompt: stage.role.instructions,
    model: stage.role.model,
    allowedTools: stage.role.allowedTools,
    timeoutMs: stage.role.timeoutMs,
    sessionId: run.entry.sessionId,
    resume,
    logFile: join(stage.project.factoryDir, "runs", `${stage.roleId}.jsonl`),
  };
}

function canResumeSession(stage: Stage, run: StageRun): boolean {
  return run.entry.sessionStarted && stage.adapter.capabilities.resume;
}

/** A new session gets the full task; a resumed one only hears what changed. */
function promptFor(stage: Stage, run: StageRun, resume: boolean): string {
  if (!resume) {
    return taskPrompt(stage.role, { feedback: stage.feedback, problems: run.entry.problems });
  }

  if (run.mode === "quality") return qualityPrompt(run.entry.problems ?? []);

  return interruptedPrompt();
}

function markSessionStarted(stage: Stage, entry: JournalEntry, sessionId: string): JournalEntry {
  if (entry.sessionStarted) return entry;

  return stage.journal.update(stage.roleId, { sessionStarted: true, sessionId });
}

// --- Reacting to agent errors -------------------------------------------------

async function reactToError(
  stage: Stage,
  run: StageRun,
  error: FactoryError,
): Promise<ErrorReaction> {
  const entry = stage.journal.update(stage.roleId, { lastError: error.toInfo() });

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

function stop(update: FactoryUpdate): ErrorReaction {
  return { stop: true, update };
}

function retry(run: StageRun): ErrorReaction {
  return { stop: false, run };
}

/** The CLI forgot the session: roll back its partial work and start clean. */
function restartWithNewSession(stage: Stage, entry: JournalEntry): StageRun {
  resetTo(stage.project.dir, entry.headBefore);

  const fresh = stage.journal.update(stage.roleId, {
    sessionId: randomUUID(),
    sessionStarted: false,
  });

  progress.retry(
    stage.roleId,
    "agent session lost: resetting to the pre-stage commit and starting over",
  );

  return { entry: fresh, mode: "fresh" };
}

async function waitAndRetry(stage: Stage, run: StageRun, error: FactoryError): Promise<StageRun> {
  const wait = BACKOFF_SECONDS[run.entry.transientRetries] ?? 60;

  const entry = stage.journal.update(stage.roleId, {
    transientRetries: run.entry.transientRetries + 1,
  });

  progress.retry(stage.roleId, `failure (${error.message}), retrying in ${wait}s`);
  await sleep(wait * 1000);

  return { entry, mode: "interrupted" };
}

// --- Pausing for a human ------------------------------------------------------

function pauseStage(stage: Stage, info: Omit<PauseInfo, "stage">): FactoryUpdate {
  return {
    pause: { ...info, stage: stage.roleId },
    stages: { [stage.roleId]: info.kind === "blocked" ? "blocked" : "paused" },
  };
}

function pauseForRateLimit(stage: Stage, error: FactoryError): FactoryUpdate {
  return pauseStage(stage, {
    kind: "rate_limit",
    message: `${stage.adapter.id} subscription limit, resets at ${formatResetTime(error.resetsAt)}`,
    resetsAt: error.resetsAt,
  });
}

function pauseForLogin(stage: Stage, error: FactoryError): FactoryUpdate {
  return pauseStage(stage, { kind: "auth", message: error.message, hint: stage.adapter.loginHint });
}

function blockedByFailures(stage: Stage, error: FactoryError): FactoryUpdate {
  return pauseStage(stage, {
    kind: "blocked",
    message: `${stage.role.title}: repeated agent failure: ${error.message}`,
  });
}

function attemptsExhausted(stage: Stage, run: StageRun): boolean {
  return run.entry.attempt > stage.role.maxAttempts;
}

function blockedByValidation(stage: Stage, run: StageRun): FactoryUpdate {
  return pauseStage(stage, {
    kind: "blocked",
    message: `${stage.role.title}: ${stage.role.maxAttempts} attempts failed validation`,
    problems: run.entry.problems,
  });
}

// --- Checking and finishing the stage -----------------------------------------

/** The agent says it is done; the orchestrator checks for itself. */
function validateOutputs(stage: Stage): string[] {
  return stage.role.outputs.flatMap((output) => validateOutput(stage, output));
}

/** An output ending in "/" is a folder of task files; anything else is one document. */
function validateOutput(stage: Stage, output: string): string[] {
  if (output.endsWith("/")) {
    return validateTaskFolder(stage.project.dir, output, stage.templatePath);
  }

  return validateArtifact(stage.project.dir, output, stage.templatePath);
}

function retryWithProblems(stage: Stage, run: StageRun, problems: string[]): StageRun {
  const entry = stage.journal.update(stage.roleId, { attempt: run.entry.attempt + 1, problems });

  progress.retry(stage.roleId, `validation failed: ${problems.join("; ")}`);

  return { entry, mode: "quality" };
}

function completeStage(stage: Stage, nextNodeOnSuccess: NextNode): FactoryUpdate {
  const message = `factory(${stage.roleId}): ${stage.role.outputs.join(", ")}`;

  commitAll(stage.project.dir, message, roleAuthor(stage.roleId));
  stage.journal.update(stage.roleId, { status: "done", problems: undefined, lastError: undefined });
  progress.stageDone(stage.roleId, stage.who, stage.startedAt, stage.role.outputs);

  return {
    stages: { [stage.roleId]: "done" },
    feedback: { [stage.roleId]: "" },
    pause: null,
    next: nextNodeOnSuccess,
  };
}
