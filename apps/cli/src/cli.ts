#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { listAdapters } from "@batonix/adapters/registry";
import type { AgentAdapter, AgentEvent } from "@batonix/core/agent";
import { loadPipelineConfig, settingsFiles, workspaceDir } from "@batonix/core/config";
import { BatonixError } from "@batonix/core/errors";
import { bold, dim, green, progress, red, yellow } from "@batonix/core/progress";
import { isRoleId, ROLE_IDS, TASK_ROLE_IDS } from "@batonix/core/role-ids";
import {
  assertRoleAgents,
  checkRoleAgents,
  describeAgent,
  type RoleAgentCheck,
} from "@batonix/orchestrator/agent-check";
import type {
  CurrentTask,
  DiscussionAnswer,
  InterruptPayload,
  StageStatus,
} from "@batonix/orchestrator/state";
import { costReport, projectSummary } from "@batonix/orchestrator/usage-report";
import { Journal, type JournalEntry, stageLogFile } from "@batonix/workspace/journal";
import {
  initProject,
  listProjects,
  type Project,
  readIdea,
  resolveProject,
} from "@batonix/workspace/project";
import { readUsage, usageFile } from "@batonix/workspace/usage";
import { Command } from "@langchain/langgraph";
import { Command as Cli } from "commander";
import { configure } from "./configure.ts";
import { removeCommand } from "./remove.ts";
import { askAboutLimitResets, drive, handleInterrupt, inspect } from "./runner.ts";
import { BATONIX_VERSION } from "./version.ts";

// --- Commands -----------------------------------------------------------------

const cli = new Cli()
  .name("batonix")
  .description("Batonix, an AI software factory: idea → PRD → architecture → code")
  .version(BATONIX_VERSION)
  .showHelpAfterError();

cli
  .command("run")
  .description("create a product repo from an idea and run the pipeline")
  .argument("<idea>", "markdown file with the idea, or with --discuss also the idea as text")
  .option(
    "-n, --name <name>",
    "project name (latin letters); defaults to the idea file name or the first words of the idea",
  )
  .option("-d, --discuss", "talk the idea through with the Product Strategist before the PRD")
  // Not workspaceDir() here: reading the pipeline yaml while the commands are being
  // defined would crash on an invalid file before its error could be reported.
  .option(
    "-w, --workspace <dir>",
    "where to create the product repo (default: $BATONIX_WORKSPACE, else `workspace` of the pipeline yaml)",
  )
  .action(runIdea);

cli
  .command("resume")
  .description("continue where it stopped (after a crash, rate limit, login or block)")
  .argument("[project]", "project path or name")
  .action(resumeProject);

cli
  .command("approve")
  .description("approve the current gate, or accept the idea in a discussion")
  .argument("[project]", "project path or name")
  .action(approve);

cli
  .command("reply")
  .description("answer the Product Strategist in the idea discussion")
  .argument("[project]", "project path or name")
  .requiredOption("-m, --message <answer>", "your answer")
  .action((arg: string | undefined, opts: { message: string }) =>
    answerDiscussion(arg, { action: "reply", message: opts.message }),
  );

cli
  .command("reject")
  .description("send the gate's result back for rework")
  .argument("[project]", "project path or name")
  .requiredOption("-m, --message <comment>", "what to fix")
  .action((arg: string | undefined, opts: { message: string }) =>
    decideGate(arg, "reject", opts.message),
  );

cli
  .command("abort")
  .description("stop a blocked or paused pipeline")
  .argument("[project]", "project path or name")
  .action(abortPipeline);

cli
  .command("status")
  .description("where the pipeline is now")
  .argument("[project]", "project path or name")
  .action(showStatus);

cli
  .command("logs")
  .description("what the agent did in a stage (from the raw CLI log)")
  .argument("<stage>", "role id (business-analyst) or task stage (T-003/developer)")
  .argument("[project]", "project path or name")
  .option("-n, --lines <n>", "how many recent actions to show", "40")
  .action(showLogs);

cli
  .command("cost")
  .description("tokens, API-equivalent cost and subscription limits, by stage, task and model")
  .argument("[project]", "project path or name")
  .action(showCost);

cli
  .command("list")
  .description("list all projects in the workspace and where each one stands")
  .action(listAllProjects);

cli
  .command("remove")
  .description("delete a project for good: its repo, history, state and worktrees")
  .argument("<project>", "project path or name")
  .option("-y, --yes", "do not ask for confirmation")
  .action(removeProjectFolders);

cli
  .command("configure")
  .description("choose the agent, model and effort of each role, the gates and the workspace")
  .action(configureSettings);

cli
  .command("doctor")
  .description("check that agent CLIs are installed and use a subscription")
  .action(checkSetup);

try {
  await cli.parseAsync();
} catch (err) {
  if (!(err instanceof BatonixError)) throw err;

  progress.error(err.message);
  process.exitCode = 1;
}

// --- run, resume, approve / reject, abort -------------------------------------

async function runIdea(
  idea: string,
  opts: { name?: string; workspace?: string; discuss?: boolean },
) {
  // Before the product repo exists, so a wrong pipeline leaves nothing behind.
  await assertRoleAgents();

  const project = initProject(readIdea(idea, opts), opts);

  console.log(`${bold("▶")} ${project.slug}  ${dim(project.dir)}`);
  await drive(project, { projectDir: project.dir });
}

async function resumeProject(arg?: string) {
  const project = resolveProject(arg);
  const { snapshot, interrupt, started } = await inspect(project);

  // The project was created but the graph never got its first checkpoint.
  if (!started) return drive(project, { projectDir: project.dir });

  if (interrupt) return answerInterrupt(project, interrupt);

  // The process died in the middle of a node: continue from the last checkpoint.
  if (snapshot.next.length > 0) return drive(project, null);

  console.log(green("Pipeline already finished."));
}

async function answerInterrupt(project: Project, interrupt: InterruptPayload) {
  if (interrupt.kind === "rate_limit" || interrupt.kind === "discussion") {
    await askAboutLimitResets(project);
  }

  const answer = await handleInterrupt(project, interrupt, { autoContinue: true });

  if (answer) await drive(project, new Command({ resume: answer }));
}

/** At a gate: approve it. In the idea discussion: accept the draft. */
async function approve(arg?: string) {
  const project = resolveProject(arg);
  const { interrupt } = await inspect(project);

  if (interrupt?.kind === "discussion") return answerDiscussion(arg, { action: "accept" });

  return decideGate(arg, "approve");
}

async function answerDiscussion(arg: string | undefined, answer: DiscussionAnswer) {
  const project = resolveProject(arg);
  const { interrupt } = await inspect(project);

  if (interrupt?.kind !== "discussion") {
    throw new BatonixError("Fatal", "no discussion is waiting for an answer (see batonix status)");
  }

  await drive(project, new Command({ resume: answer }));
}

async function decideGate(
  arg: string | undefined,
  decision: "approve" | "reject",
  comment?: string,
) {
  const project = resolveProject(arg);
  const { interrupt } = await inspect(project);

  if (interrupt?.kind !== "gate") {
    throw new BatonixError("Fatal", "no gate is waiting for a decision (see batonix status)");
  }

  await drive(project, new Command({ resume: { decision, comment } }));
}

async function abortPipeline(arg?: string) {
  const project = resolveProject(arg);
  const { interrupt } = await inspect(project);

  if (!interrupt || interrupt.kind === "gate" || interrupt.kind === "discussion") {
    throw new BatonixError(
      "Fatal",
      "abort only works for a pause/block. At a gate use reject; in a discussion, reply.",
    );
  }

  await drive(project, new Command({ resume: { action: "abort" } }));
}

// --- status -------------------------------------------------------------------

interface GraphValues {
  stages?: Record<string, StageStatus>;
  gates?: Record<string, { decision: string; comment?: string }>;
  tasks?: Record<string, "done">;
  currentTask?: CurrentTask | null;
}

async function showStatus(arg?: string) {
  const project = resolveProject(arg);
  const { snapshot, interrupt } = await inspect(project);
  const values = snapshot.values as GraphValues;
  const journal = new Journal(project).all();

  console.log(`${bold(project.slug)}  ${dim(project.dir)}\n`);

  for (const [stage, entry] of Object.entries(journal)) {
    console.log(stageLine(stage, entry, values.stages?.[stage] ?? entry.status));
  }

  for (const [gate, record] of Object.entries(values.gates ?? {})) {
    console.log(gateLine(gate, record));
  }

  const tasks = tasksLine(values);

  if (tasks) console.log(tasks);

  const usage = projectSummary(readUsage(project));

  if (usage) console.log(`\n${bold("used")} ${usage}  ${dim("(details: batonix cost)")}`);

  const whereStopped = whereStoppedLine(interrupt, snapshot.next, Object.keys(journal).length > 0);

  if (whereStopped) console.log(`\n${whereStopped}`);
}

function stageLine(stage: string, entry: JournalEntry, status: string): string {
  const lastError =
    entry.lastError && status !== "done" ? dim(`  last error: ${entry.lastError.kind}`) : "";

  return `${stageMark(status)} ${stage.padEnd(18)} ${status.padEnd(8)} attempt ${entry.attempt}${lastError}`;
}

function stageMark(status: string): string {
  if (status === "done") return green("✔");
  if (status === "blocked") return red("⛔");

  return yellow("◐");
}

function gateLine(gate: string, record: { decision: string; comment?: string }): string {
  const mark = record.decision === "approved" ? green("✔") : yellow("↩");
  const comment = record.comment ? dim(`  «${record.comment}»`) : "";

  return `${mark} gate ${gate.padEnd(13)} ${record.decision}${comment}`;
}

function tasksLine(values: GraphValues): string | undefined {
  const done = Object.keys(values.tasks ?? {}).length;
  const current = values.currentTask;

  if (!done && !current) return undefined;

  const working = current
    ? `, working on ${current.id} ${current.title}  ${dim(current.worktree)}`
    : "";

  return `\n${bold("tasks")} ${done} merged${working}`;
}

function whereStoppedLine(
  interrupt: InterruptPayload | undefined,
  nextNodes: readonly string[],
  hasStarted: boolean,
): string | undefined {
  if (interrupt?.kind === "gate")
    return `${yellow("⏸")} Waiting for: decision on gate ${interrupt.gate}`;
  if (interrupt?.kind === "discussion")
    return `${yellow("⏸")} Waiting for: your answer in the ${interrupt.discussion} discussion → batonix resume`;
  if (interrupt) return `${yellow("⏸")} Waiting for: ${interrupt.kind} — ${interrupt.message}`;
  if (nextNodes.length > 0)
    return `${yellow("⏸")} Stopped before: ${nextNodes.join(", ")} → batonix resume`;
  if (hasStarted) return `${green("■")} Pipeline finished`;

  return undefined;
}

// --- cost -------------------------------------------------------------------

function showCost(arg?: string) {
  const project = resolveProject(arg);

  console.log(`${bold(project.slug)}  ${dim(usageFile(project))}\n`);
  console.log(costReport(readUsage(project)).join("\n"));
  console.log(
    dim("\nAPI $ is what the runs would cost at API prices; a subscription bills none of it."),
  );
}

// --- list -------------------------------------------------------------------

async function listAllProjects() {
  const projects = listProjects();

  if (projects.length === 0) {
    console.log(dim(`no projects in ${workspaceDir()}: run batonix run <idea.md>`));

    return;
  }

  for (const project of projects) console.log(await projectLine(project));
}

async function projectLine(project: Project): Promise<string> {
  const { snapshot, interrupt, started } = await inspect(project);
  const state = whereStoppedLine(interrupt, snapshot.next, started) ?? dim("not started");

  return `${bold(project.slug.padEnd(24))} ${state}\n${" ".repeat(25)}${dim(project.dir)}`;
}

// --- logs ---------------------------------------------------------------------

function showLogs(stage: string, arg: string | undefined, opts: { lines: string }) {
  requireStageKey(stage);

  const project = resolveProject(arg);
  const file = logFile(project, stage);
  const lines = readLogEvents(file).flatMap(describeLogEvent);

  console.log(lines.slice(-Number(opts.lines)).join("\n"));
  console.log(dim(`\nfull log: ${file}`));
}

/** A role id, or "T-003/developer" for a stage of the task loop. */
function requireStageKey(stage: string): void {
  if (isRoleId(stage) || isTaskStageKey(stage)) return;

  throw new BatonixError(
    "Fatal",
    `unknown stage "${stage}". Roles: ${ROLE_IDS.join(", ")}; task stages: T-003/${TASK_ROLE_IDS.join("|")}`,
  );
}

function isTaskStageKey(stage: string): boolean {
  const [task = "", role = ""] = stage.split("/");

  return /^T-\d{3}$/.test(task) && (TASK_ROLE_IDS as readonly string[]).includes(role);
}

function logFile(project: Project, stage: string): string {
  const file = stageLogFile(project, stage);

  if (!existsSync(file)) throw new BatonixError("Fatal", `no log: ${file}`);

  return file;
}

/** The raw lines of a stage log, read back by the adapter whose format they are in. */
function readLogEvents(file: string): AgentEvent[] {
  const lines = readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim());

  for (const adapter of listAdapters()) {
    const events = adapter.readLog(lines);

    if (events.length > 0) return events;
  }

  return [];
}

/** One replayed event → the lines worth showing to a human. */
function describeLogEvent(event: AgentEvent): string[] {
  if (event.type === "session") return [dim(`── session ${event.sessionId}`)];
  if (event.type === "text") return [event.text.trim()];
  if (event.type === "tool") return [`▸ ${event.name} ${event.detail ?? ""}`.trimEnd()];
  if (event.type === "done") return [dim("── result: success")];
  if (event.type === "error") return [dim(`── result: error (${event.error.message})`)];

  return [];
}

// --- remove -------------------------------------------------------------------

/** Never the "only project" fallback of `[project]`: removing needs the name. */
async function removeProjectFolders(arg: string, opts: { yes?: boolean }) {
  if (!opts.yes && !process.stdin.isTTY) {
    throw new BatonixError(
      "Fatal",
      "remove asks for confirmation: run it in a terminal or pass --yes",
    );
  }

  const outcome = await removeCommand(arg, opts);

  if (outcome === "cancelled") process.exitCode = 130;
  if (outcome === "kept") process.exitCode = 1;
}

// --- configure ----------------------------------------------------------------

/** The walk-through, then the same check of the role agents as `doctor`. */
async function configureSettings() {
  if (!process.stdin.isTTY) {
    throw new BatonixError("Fatal", "configure asks questions: run it in an interactive terminal");
  }

  const outcome = await configure();

  // 130, as for any program stopped with Ctrl+C, so a script sees nothing was saved.
  if (outcome === "cancelled") process.exitCode = 130;
  if (outcome !== "saved") return;

  console.log("");
  showRoleAgents(await checkRoleAgents());
}

// --- doctor -------------------------------------------------------------------

/** Only the providers the roles use can fail the check; the others are shown for reference. */
async function checkSetup() {
  const agents = await checkRoleAgents();
  const used = agents.map((agent) => agent.provider);

  for (const adapter of listAdapters()) {
    await checkAdapter(adapter, used.includes(adapter.id));
  }

  showRoleAgents(agents);
  showGates();

  console.log(`\nworkspace: ${workspaceDir()}`);
  console.log(`settings:  ${settingsFiles().join(dim(" + "))}`);
}

async function checkAdapter(adapter: AgentAdapter, used: boolean) {
  console.log(`${bold(adapter.id)}${used ? "" : dim("  (no role uses it)")}`);

  for (const check of await adapter.doctor()) {
    console.log(`  ${checkMark(check.ok, used)} ${check.name}  ${dim(check.detail)}`);

    if (!check.ok && used) process.exitCode = 1;
  }
}

/** Which agent each role runs on, from the pipeline yaml. */
function showRoleAgents(agents: RoleAgentCheck[]) {
  console.log(bold("roles"));

  for (const agent of agents) {
    const who = `${agent.role.padEnd(18)} ${describeAgent(agent)}`;

    console.log(
      `  ${checkMark(!agent.problem, true)} ${who}  ${dim(agent.problem ?? "")}`.trimEnd(),
    );

    if (agent.problem) process.exitCode = 1;
  }
}

/** Which gates wait for a human, from the pipeline yaml. */
function showGates() {
  console.log(bold("gates"));

  for (const [gate, on] of Object.entries(loadPipelineConfig().gates)) {
    console.log(`  ${gate.padEnd(18)} ${on ? "wait for approval" : dim("auto-approve")}`);
  }
}

function checkMark(ok: boolean, used: boolean): string {
  if (ok) return green("✔");

  return used ? red("✘") : dim("–");
}
