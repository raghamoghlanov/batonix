import { dirname, join } from "node:path";
import { loadPipelineConfig } from "@batonix/core/config";
import { BatonixError } from "@batonix/core/errors";
import { progress } from "@batonix/core/progress";
import type { TaskRoleId } from "@batonix/core/role-ids";
import { changedBetween, changedSince } from "@batonix/workspace/git";
import type { JournalEntry } from "@batonix/workspace/journal";
import {
  COMMANDS_FILE,
  type CommandName,
  type CommandResult,
  commandProblem,
  type ProductCommands,
  readProductCommands,
  runProductCommand,
} from "@batonix/workspace/product-commands";
import { readReview } from "../artifacts/review.ts";
import { TASKS_DIR } from "../artifacts/tasks.ts";
import { validateArtifact } from "../artifacts/validate.ts";
import type { BatonixStateT, BatonixUpdate, CurrentTask } from "../graph/state.ts";
import { pauseStage, runStage, type Stage, stageBase } from "./stage-runner.ts";

/**
 * The roles of the task loop: QA writes failing tests, the developer makes them
 * pass, the reviewer approves or sends the task back. All three work in the
 * current task's worktree; the orchestrator checks each result itself
 * (changed files, product commands, the review verdict).
 */
const TASK_STAGES: Record<TaskRoleId, (state: BatonixStateT, task: CurrentTask) => Stage> = {
  qa: qaStage,
  developer: developerStage,
  reviewer: reviewerStage,
};

export function makeTaskRoleNode(roleId: TaskRoleId) {
  return (state: BatonixStateT): Promise<BatonixUpdate> =>
    runStage(TASK_STAGES[roleId](state, requireCurrentTask(state)));
}

function requireCurrentTask(state: BatonixStateT): CurrentTask {
  if (state.currentTask) return state.currentTask;

  throw new BatonixError("Fatal", "no current task: the task loop lost its place");
}

/** What every task stage shares: its journal key, worktree and role template. */
function taskStageBase(roleId: TaskRoleId, state: BatonixStateT, task: CurrentTask) {
  const base = stageBase(roleId, `${task.id}/${roleId}`, state);
  const templatePath = base.role.template
    ? join(base.project.batonixDir, "templates", base.role.template)
    : undefined;

  return {
    ...base,
    cwd: task.worktree,
    templatePath,
    readableDirs: templatePath ? [dirname(templatePath)] : [],
  };
}

function taskFile(task: CurrentTask): string {
  return `${TASKS_DIR}/${task.id}.md`;
}

// --- QA -----------------------------------------------------------------------

function qaStage(state: BatonixStateT, task: CurrentTask): Stage {
  const { templatePath, ...base } = taskStageBase("qa", state, task);

  return {
    ...base,
    brief: {
      inputs: [taskFile(task), "docs/04-architecture.md"],
      outputs: [`failing tests for ${task.id}`],
      templatePath,
      notes: [
        `You work on branch ${task.branch}. Write only tests for ${task.id}, no implementation.`,
        `Run them with the "test" command from ${COMMANDS_FILE}: they must fail because the feature is missing.`,
      ],
    },
    validate: (entry) => qaProblems(task, entry),
    finish: (entry) => ({
      currentTask: { ...task, testFiles: changedBetween(task.worktree, entry.headBefore, "HEAD") },
      next: "developer",
    }),
  };
}

function qaProblems(task: CurrentTask, entry: JournalEntry): string[] {
  if (changedSince(task.worktree, entry.headBefore).length === 0) {
    return ["no test files were written"];
  }

  const { commands, problems } = readProductCommands(task.worktree);

  if (!commands) return problems;

  const installProblems = runInstall(task.worktree, commands);

  if (installProblems.length > 0) return installProblems;
  if (!runAndReport(task.worktree, "test", commands.test).ok) return [];

  return [`the tests pass without the implementation: they must fail until ${task.id} is built`];
}

// --- Developer ----------------------------------------------------------------

function developerStage(state: BatonixStateT, task: CurrentTask): Stage {
  const { templatePath, ...base } = taskStageBase("developer", state, task);

  return {
    ...base,
    brief: {
      inputs: [
        taskFile(task),
        "docs/04-architecture.md",
        "docs/03-data-model.md",
        "docs/02-ux-spec.md",
      ],
      outputs: [`the implementation of ${task.id}`],
      templatePath,
      notes: developerNotes(task),
    },
    validate: (entry) => [...protectedFileProblems(task, entry), ...checkProblems(task.worktree)],
    finish: () => ({ next: "reviewer" }),
  };
}

function developerNotes(task: CurrentTask): string[] {
  const setup =
    task.type === "setup"
      ? [
          `This is a setup task: create ${COMMANDS_FILE} in the repo root with the shell commands`,
          '"install", "check" (lint and type checks) and "test" (all tests, run once, no watch mode).',
        ]
      : [];

  const tests =
    task.testFiles.length > 0
      ? [
          "QA wrote these tests for the task. Make them pass; do not change them:",
          ...task.testFiles.map((file) => `- ${file}`),
        ]
      : [];

  return [
    `You work on branch ${task.branch}, in a worktree of its own.`,
    ...setup,
    ...tests,
    `The task is done when "install", "check" and "test" from ${COMMANDS_FILE} all succeed. Run them yourself first.`,
  ];
}

function protectedFileProblems(task: CurrentTask, entry: JournalEntry): string[] {
  const touched = changedSince(task.worktree, entry.headBefore).filter((file) =>
    task.testFiles.includes(file),
  );

  if (touched.length === 0) return [];

  return [
    `you changed test files written by QA: ${touched.join(", ")}. ` +
      `Restore them (git checkout ${entry.headBefore.slice(0, 12)} -- <file>) and fix the implementation instead`,
  ];
}

/** install → check → test; stops at a failed install, since nothing else can pass then. */
function checkProblems(dir: string): string[] {
  const { commands, problems } = readProductCommands(dir);

  if (!commands) return problems;

  const installProblems = runInstall(dir, commands);

  if (installProblems.length > 0) return installProblems;

  return (["check", "test"] as const).flatMap((name) => {
    const result = runAndReport(dir, name, commands[name]);

    return result.ok ? [] : [commandProblem(name, commands[name], result)];
  });
}

function runInstall(dir: string, commands: ProductCommands): string[] {
  if (!commands.install) return [];

  const result = runAndReport(dir, "install", commands.install);

  return result.ok ? [] : [commandProblem("install", commands.install, result)];
}

/** Product commands can take minutes: say what runs and how it ended. */
function runAndReport(dir: string, name: CommandName, command: string): CommandResult {
  const startedAt = Date.now();

  progress.commandStart(name, command);

  const result = runProductCommand(dir, command);

  progress.commandDone(name, result.ok, startedAt);

  return result;
}

// --- Reviewer -----------------------------------------------------------------

function reviewerStage(state: BatonixStateT, task: CurrentTask): Stage {
  const { templatePath, ...base } = taskStageBase("reviewer", state, task);
  const report = `docs/reports/review-${task.id}.md`;

  return {
    ...base,
    brief: {
      inputs: [taskFile(task), "docs/04-architecture.md"],
      outputs: [report],
      templatePath,
      notes: [
        `Review the changes of ${task.id}: run \`git diff ${task.baseBranch}...HEAD\` and read the changed files.`,
        `This is review round ${task.reviewRounds + 1}. Do not change any file except ${report}.`,
      ],
    },
    validate: (entry) => reviewerProblems(task, entry, report, templatePath),
    finish: () => afterReview(task, report),
  };
}

function reviewerProblems(
  task: CurrentTask,
  entry: JournalEntry,
  report: string,
  templatePath?: string,
): string[] {
  const otherFiles = changedSince(task.worktree, entry.headBefore).filter(
    (file) => file !== report,
  );
  const strayEdits = otherFiles.length
    ? [`the reviewer must only write ${report}; revert your changes to ${otherFiles.join(", ")}`]
    : [];

  return [
    ...validateArtifact(task.worktree, report, templatePath),
    ...readReview(task.worktree, report).problems,
    ...strayEdits,
  ];
}

/** Approve → merge. Changes → back to the developer, until the review rounds run out. */
function afterReview(task: CurrentTask, report: string): BatonixUpdate {
  const { review } = readReview(task.worktree, report);

  if (review?.verdict !== "changes") return { next: "merge_task" };

  const reviewRounds = task.reviewRounds + 1;
  const feedback = `The reviewer requested changes (see ${report}):\n${review.blockingFindings}`;
  const sentBack = { feedback: { developer: feedback }, currentTask: { ...task, reviewRounds } };

  if (reviewRounds < loadPipelineConfig().defaults.review_rounds) {
    return { ...sentBack, next: "developer" };
  }

  return {
    ...sentBack,
    ...pauseStage(
      { roleId: "developer", key: `${task.id}/developer` },
      {
        kind: "blocked",
        message: `${task.id}: the reviewer sent it back ${reviewRounds} times (worktree: ${task.worktree})`,
        problems: [review.blockingFindings],
      },
    ),
  };
}
