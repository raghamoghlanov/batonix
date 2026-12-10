import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { createInterface, type Interface } from "node:readline/promises";
import { BatonixError, formatResetTime } from "@batonix/core/errors";
import { bold, cyan, dim, green, progress, red, yellow } from "@batonix/core/progress";
import { assertRoleAgents } from "@batonix/orchestrator/agent-check";
import {
  type BudgetBreach,
  budgetMessage,
  projectBudgetBreach,
} from "@batonix/orchestrator/budget";
import { openGraph } from "@batonix/orchestrator/graph";
import type {
  DiscussionAnswer,
  DiscussionPayload,
  GateAnswer,
  GatePayload,
  InterruptPayload,
  PauseAnswer,
  PauseInfo,
} from "@batonix/orchestrator/state";
import { projectSummary } from "@batonix/orchestrator/usage-report";
import type { Project } from "@batonix/workspace/project";
import { appendLimitReset, readUsage } from "@batonix/workspace/usage";
import { Command } from "@langchain/langgraph";

type ResumeValue = GateAnswer | DiscussionAnswer | PauseAnswer;

/** Initial state, a Command answering an interrupt, or null to continue from the checkpoint. */
export type GraphInput = Parameters<ReturnType<typeof openGraph>["graph"]["invoke"]>[0];

/** Where the graph currently stands, read from the SQLite checkpoint. */
export async function inspect(project: Project) {
  const { graph, config, close } = openGraph(project);

  try {
    const snapshot = await graph.getState(config);
    const interrupt = snapshot.tasks.flatMap((t) => t.interrupts ?? [])[0]?.value as
      | InterruptPayload
      | undefined;

    return { snapshot, interrupt, started: snapshot.createdAt !== undefined };
  } finally {
    close();
  }
}

/**
 * Runs the graph until it finishes or stops at an interrupt. Interactive in a
 * terminal (gates ask a/e/r/q); otherwise prints what to run next and exits.
 */
export async function drive(project: Project, input: GraphInput): Promise<void> {
  await assertRoleAgents();

  let next: GraphInput | undefined = input;

  while (next !== undefined) {
    const succeeded = await runGraph(project, next);

    if (!succeeded) return;

    next = await inputAfterStop(project);
  }
}

/** Runs until END or the next interrupt; nodes print progress themselves. */
async function runGraph(project: Project, input: GraphInput): Promise<boolean> {
  const { graph, config, close } = openGraph(project);

  try {
    await graph.invoke(input, config);

    return true;
  } catch (err) {
    reportError(project, err);
    process.exitCode = 1;

    return false;
  } finally {
    close();
  }
}

/** The graph stopped: answer its interrupt, or return undefined to exit. */
async function inputAfterStop(project: Project): Promise<GraphInput | undefined> {
  const { snapshot, interrupt } = await inspect(project);

  if (!interrupt) {
    if (snapshot.next.length === 0) printFinished(project);

    return undefined;
  }

  const answer = await handleInterrupt(project, interrupt, { autoContinue: false });

  return answer ? new Command({ resume: answer }) : undefined;
}

function printFinished(project: Project): void {
  console.log(`\n${green("■")} Pipeline finished. Product repo: ${project.dir}`);
  progress.usage(projectSummary(readUsage(project)));
}

/** Decides how to answer an interrupt; returns undefined to stop and exit. */
export async function handleInterrupt(
  project: Project,
  payload: InterruptPayload,
  opts: { autoContinue: boolean },
): Promise<ResumeValue | undefined> {
  if (payload.kind === "gate") return askGate(project, payload);
  if (payload.kind === "discussion") return askDiscussion(project, payload);
  if (payload.kind === "blocked") return askBlocked(project, payload, opts.autoContinue);

  return askToWait(project, payload, opts.autoContinue);
}

// --- Gate ---------------------------------------------------------------------

async function askGate(project: Project, gate: GatePayload): Promise<GateAnswer | undefined> {
  const files = gate.artifacts.map((artifact) => join(project.dir, artifact));

  printGate(gate, files);

  if (!process.stdin.isTTY) return printGateCommands(project);

  return withTerminal((rl) => promptGateDecision(rl, project, files));
}

function printGate(gate: GatePayload, files: string[]): void {
  console.log(
    `\n${yellow("⏸")} ${bold(`GATE ${gate.gate}`)}: stage ${gate.stage} output is ready for review`,
  );

  for (const file of files) console.log(`   ${cyan(file)}`);
}

function printGateCommands(project: Project): undefined {
  console.log(dim(`   Approve: batonix approve ${project.slug}`));
  console.log(dim(`   Reject:  batonix reject ${project.slug} -m "what to fix"`));

  return undefined;
}

async function promptGateDecision(
  rl: Interface,
  project: Project,
  files: string[],
): Promise<GateAnswer | undefined> {
  while (true) {
    const key = await askKey(rl, "   [a]pprove  [e]dit  [r]eject  [q]uit > ");

    if (key === "a") return { decision: "approve" };
    if (key === "r")
      return { decision: "reject", comment: await rl.question("   What to fix? > ") };
    if (key === "q") return quitAtGate(project);
    if (key === "e") openInEditor(files);
  }
}

function openInEditor(files: string[]): void {
  const editor = process.env.VISUAL ?? process.env.EDITOR ?? "vi";

  // One command line through the shell, since $EDITOR may carry flags ("code --wait");
  // the paths are quoted here because Node does not escape arguments under `shell`.
  spawnSync(`${editor} ${files.map(shellQuote).join(" ")}`, { stdio: "inherit", shell: true });
  console.log(dim('   Your edits will be committed as "customer edits" when you answer.'));
}

function shellQuote(arg: string): string {
  return `'${arg.replaceAll("'", `'\\''`)}'`;
}

function quitAtGate(project: Project): undefined {
  console.log(dim(`   Paused. To continue: batonix resume ${project.slug}`));

  return undefined;
}

// --- Discussion ---------------------------------------------------------------

const DISCUSSION_HINT = "Type your answer, or /accept the draft, /edit it, /quit";

/**
 * Like a gate, never answered for the human: `batonix resume` asks too. Over
 * the budget it takes no answer, since the agent could not read it before the
 * limit resets.
 */
async function askDiscussion(
  project: Project,
  discussion: DiscussionPayload,
): Promise<DiscussionAnswer | undefined> {
  const files = discussion.artifacts.map((artifact) => join(project.dir, artifact));

  printDiscussion(discussion, files);

  const breach = projectBudgetBreach(project);

  if (breach) return printDiscussionOverBudget(project, breach);
  if (!process.stdin.isTTY) return printDiscussionCommands(project);

  return withTerminal((rl) => promptDiscussionAnswer(rl, project, discussion.stage, files));
}

function printDiscussion(discussion: DiscussionPayload, files: string[]): void {
  console.log(`\n${cyan("💬")} ${bold(discussion.stage)}`);
  console.log(indent(discussion.message));
  console.log(dim(`\n   Draft: ${files.join(", ")}`));
}

function indent(text: string): string {
  return text
    .trim()
    .split("\n")
    .map((line) => `   ${line}`)
    .join("\n");
}

function printDiscussionOverBudget(project: Project, breach: BudgetBreach): undefined {
  console.log(`\n${yellow("⏸")} ${budgetMessage(breach)}`);
  console.log(dim("   An answer could not reach the agent before then, so the discussion waits."));
  console.log(
    dim(
      `   Wait until ${formatResetTime(breach.resetsAt)}, or raise budget.${breach.window} (batonix doctor lists the settings files).`,
    ),
  );
  console.log(dim(`   ${RESET_EARLY}`));
  console.log(dim(`   Then: batonix resume ${project.slug}`));

  return undefined;
}

function printDiscussionCommands(project: Project): undefined {
  console.log(dim(`   Answer: batonix reply ${project.slug} -m "your answer"`));
  console.log(dim(`   Accept: batonix approve ${project.slug}`));

  return undefined;
}

async function promptDiscussionAnswer(
  rl: Interface,
  project: Project,
  stage: string,
  files: string[],
): Promise<DiscussionAnswer | undefined> {
  console.log(dim(`   ${DISCUSSION_HINT}`));

  while (true) {
    const input = (await rl.question(`${bold("You")} > `)).trim();
    const command = input.toLowerCase();

    if (command === "/quit") return quitAtGate(project);
    if (command === "/accept") return acknowledge({ action: "accept" }, stage);

    if (command === "/edit") {
      openInEditor(files);
      continue;
    }

    if (!input || input.startsWith("/")) {
      console.log(dim(`   ${DISCUSSION_HINT}`));
      continue;
    }

    return acknowledge({ action: "reply", message: input }, stage);
  }
}

/** Says at once that the answer went through: the next line may take a while. */
function acknowledge(answer: DiscussionAnswer, stage: string): DiscussionAnswer {
  const note =
    answer.action === "accept"
      ? "Draft accepted: the pipeline goes on from it."
      : `Sent: ${stage} is reading your answer and updating the draft.`;

  console.log(`   ${green("✔")} ${dim(note)}`);

  return answer;
}

// --- Limit reset --------------------------------------------------------------

/**
 * Before `batonix resume` answers a pause. The budget trusts the windows the
 * last run saw until their reset time, so a limit the human reset early would
 * keep the pipeline waiting: ask, and record a yes in the usage ledger. Asks
 * once per window; only in a terminal.
 */
export async function askAboutLimitResets(project: Project): Promise<void> {
  if (!process.stdin.isTTY) return;

  const asked = new Set<string>();
  let breach = projectBudgetBreach(project);

  while (breach && !asked.has(breach.window)) {
    asked.add(breach.window);

    if (!(await wasLimitReset(breach))) return;

    appendLimitReset(project, breach.window);
    breach = projectBudgetBreach(project);
  }
}

const RESET_EARLY = "Reset the limit already? batonix resume asks about it.";

async function wasLimitReset(breach: BudgetBreach): Promise<boolean> {
  console.log(`\n${yellow("⏸")} ${budgetMessage(breach)} (as the last agent run saw it)`);

  const key = await withTerminal((rl) =>
    askKey(rl, "   Have you reset this limit since? [y/N] > "),
  );

  return key === "y" || key === "yes";
}

// --- Pause: rate limit or login -----------------------------------------------

/** `batonix resume` means the human dealt with it; otherwise say what to do and exit. */
function askToWait(
  project: Project,
  pause: PauseInfo,
  autoContinue: boolean,
): PauseAnswer | undefined {
  if (autoContinue) return { action: "continue" };

  console.log(`\n${yellow("⏸")} ${pause.stage}: ${pause.message}`);
  console.log(dim(`   ${whatToDoBeforeResume(pause)}`));
  console.log(dim(`   Then: batonix resume ${project.slug}`));

  return undefined;
}

function whatToDoBeforeResume(pause: PauseInfo): string {
  if (pause.kind === "rate_limit")
    return pause.hint ?? `Wait until ${formatResetTime(pause.resetsAt)}. ${RESET_EARLY}`;

  return pause.hint ?? "Log in again.";
}

// --- Pause: blocked stage -----------------------------------------------------

/** `batonix resume` on a blocked stage means "give it fresh attempts". */
async function askBlocked(
  project: Project,
  pause: PauseInfo,
  autoContinue: boolean,
): Promise<PauseAnswer | undefined> {
  if (autoContinue) return { action: "retry" };

  printBlocked(pause);

  if (!process.stdin.isTTY) return printBlockedCommands(project);

  return withTerminal(promptBlockedDecision);
}

function printBlocked(pause: PauseInfo): void {
  console.log(`\n${red("⛔")} ${bold(pause.stage)} is blocked: ${pause.message}`);

  for (const problem of pause.problems ?? []) console.log(`   - ${problem}`);
}

function printBlockedCommands(project: Project): undefined {
  console.log(dim(`   More attempts: batonix resume ${project.slug}`));
  console.log(dim(`   Stop:          batonix abort ${project.slug}`));

  return undefined;
}

async function promptBlockedDecision(rl: Interface): Promise<PauseAnswer | undefined> {
  const key = await askKey(rl, "   [r]etry (new attempts)  [a]bort  [q]uit > ");

  if (key === "r") return { action: "retry" };
  if (key === "a") return { action: "abort" };

  return undefined;
}

// --- Terminal helpers ---------------------------------------------------------

async function withTerminal<T>(ask: (rl: Interface) => Promise<T>): Promise<T> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });

  try {
    return await ask(rl);
  } finally {
    rl.close();
  }
}

async function askKey(rl: Interface, question: string): Promise<string> {
  return (await rl.question(question)).trim().toLowerCase();
}

function reportError(project: Project, err: unknown) {
  if (err instanceof BatonixError) {
    progress.error(`${err.kind}: ${err.message}`);

    if (err.hint) console.error(dim(`   ${err.hint}`));
  } else {
    progress.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  }

  console.error(dim(`   State saved. After fixing: batonix resume ${project.slug}`));
}
