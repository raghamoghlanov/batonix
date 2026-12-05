#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Command } from "@langchain/langgraph";
import { Command as Cli } from "commander";
import { listAdapters } from "./adapters/registry.ts";
import { workspaceDir } from "./config.ts";
import { FactoryError } from "./orchestrator/errors.ts";
import type { InterruptPayload, StageStatus } from "./orchestrator/graph/state.ts";
import { bold, dim, green, progress, red, yellow } from "./orchestrator/progress.ts";
import { isRoleId, ROLE_IDS, type RoleId } from "./orchestrator/roles/role-ids.ts";
import { drive, handleInterrupt, inspect } from "./runner.ts";
import { Journal, type JournalEntry } from "./workspace/journal.ts";
import { initProject, listProjects, type Project, resolveProject } from "./workspace/project.ts";

// --- Commands -----------------------------------------------------------------

const cli = new Cli()
  .name("factory")
  .description("AI software factory: idea → PRD → architecture → code")
  .showHelpAfterError();

cli
  .command("run")
  .description("create a product repo from an idea and run the pipeline")
  .argument("<idea>", "markdown file with the idea")
  .option("-n, --name <name>", "project name (latin letters); defaults to the idea file name")
  .option("-w, --workspace <dir>", `where to create the product repo (default ${workspaceDir()})`)
  .action(runIdea);

cli
  .command("resume")
  .description("continue where it stopped (after a crash, rate limit, login or block)")
  .argument("[project]", "project path or name")
  .action(resumeProject);

cli
  .command("approve")
  .description("approve the current gate")
  .argument("[project]", "project path or name")
  .action((arg?: string) => decideGate(arg, "approve"));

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
  .argument("<stage>", "role id, e.g. business-analyst")
  .argument("[project]", "project path or name")
  .option("-n, --lines <n>", "how many recent actions to show", "40")
  .action(showLogs);

cli
  .command("list")
  .description("list all projects in the workspace and where each one stands")
  .action(listAllProjects);

cli
  .command("doctor")
  .description("check that agent CLIs are installed and use a subscription")
  .action(checkSetup);

try {
  await cli.parseAsync();
} catch (err) {
  if (!(err instanceof FactoryError)) throw err;

  progress.error(err.message);
  process.exitCode = 1;
}

// --- run, resume, approve / reject, abort -------------------------------------

async function runIdea(idea: string, opts: { name?: string; workspace?: string }) {
  const project = initProject(idea, opts);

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
  const answer = await handleInterrupt(project, interrupt, { autoContinue: true });

  if (answer) await drive(project, new Command({ resume: answer }));
}

async function decideGate(
  arg: string | undefined,
  decision: "approve" | "reject",
  comment?: string,
) {
  const project = resolveProject(arg);
  const { interrupt } = await inspect(project);

  if (interrupt?.kind !== "gate") {
    throw new FactoryError("Fatal", "no gate is waiting for a decision (see factory status)");
  }

  await drive(project, new Command({ resume: { decision, comment } }));
}

async function abortPipeline(arg?: string) {
  const project = resolveProject(arg);
  const { interrupt } = await inspect(project);

  if (!interrupt || interrupt.kind === "gate") {
    throw new FactoryError("Fatal", "abort only works for a pause/block. At a gate use reject.");
  }

  await drive(project, new Command({ resume: { action: "abort" } }));
}

// --- status -------------------------------------------------------------------

interface GraphValues {
  stages?: Record<string, StageStatus>;
  gates?: Record<string, { decision: string; comment?: string }>;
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

function whereStoppedLine(
  interrupt: InterruptPayload | undefined,
  nextNodes: readonly string[],
  hasStarted: boolean,
): string | undefined {
  if (interrupt?.kind === "gate")
    return `${yellow("⏸")} Waiting for: decision on gate ${interrupt.gate}`;
  if (interrupt) return `${yellow("⏸")} Waiting for: ${interrupt.kind} — ${interrupt.message}`;
  if (nextNodes.length > 0)
    return `${yellow("⏸")} Stopped before: ${nextNodes.join(", ")} → factory resume`;
  if (hasStarted) return `${green("■")} Pipeline finished`;

  return undefined;
}

// --- list -------------------------------------------------------------------

async function listAllProjects() {
  const projects = listProjects();

  if (projects.length === 0) {
    console.log(dim(`no projects in ${workspaceDir()}: run factory run <idea.md>`));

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
  const roleId = requireRoleId(stage);
  const project = resolveProject(arg);
  const file = logFile(project, roleId);
  const lines = readLogRecords(file).flatMap(describeLogRecord);

  console.log(lines.slice(-Number(opts.lines)).join("\n"));
  console.log(dim(`\nfull log: ${file}`));
}

function requireRoleId(stage: string): RoleId {
  if (isRoleId(stage)) return stage;

  throw new FactoryError("Fatal", `unknown role "${stage}". Roles: ${ROLE_IDS.join(", ")}`);
}

function logFile(project: Project, roleId: RoleId): string {
  const file = join(project.factoryDir, "runs", `${roleId}.jsonl`);

  if (!existsSync(file)) throw new FactoryError("Fatal", `no log: ${file}`);

  return file;
}

function readLogRecords(file: string): Record<string, unknown>[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** One raw stream-json record → the lines worth showing to a human. */
function describeLogRecord(record: Record<string, unknown>): string[] {
  if (record.type === "system" && record.subtype === "init") {
    return [dim(`── session ${String(record.session_id)}`)];
  }

  if (record.type === "result") return [dim(`── result: ${String(record.subtype)}`)];
  if (record.type === "assistant") return assistantLines(record);

  return [];
}

function assistantLines(record: Record<string, unknown>): string[] {
  const message = record.message as { content?: Array<Record<string, unknown>> } | undefined;

  return (message?.content ?? []).flatMap(describeContentBlock);
}

function describeContentBlock(block: Record<string, unknown>): string[] {
  if (block.type === "text") return [String(block.text).trim()];
  if (block.type !== "tool_use") return [];

  const input = (block.input ?? {}) as Record<string, unknown>;
  const target = input.file_path ?? input.command ?? input.pattern ?? "";

  return [`▸ ${String(block.name)} ${String(target)}`];
}

// --- doctor -------------------------------------------------------------------

async function checkSetup() {
  for (const adapter of listAdapters()) {
    console.log(bold(adapter.id));

    for (const check of await adapter.doctor()) {
      console.log(`  ${check.ok ? green("✔") : red("✘")} ${check.name}  ${dim(check.detail)}`);

      if (!check.ok) process.exitCode = 1;
    }
  }

  console.log(`\nworkspace: ${workspaceDir()}`);
}
