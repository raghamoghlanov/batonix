import { join } from "node:path";
import { BatonixError } from "@batonix/core/errors";
import { bold, dim, green, progress } from "@batonix/core/progress";
import { projectAt } from "@batonix/workspace/project";
import { openTaskWorktree } from "@batonix/workspace/worktree";
import { END } from "@langchain/langgraph";
import { nextReadyTask, readTasks, TASKS_DIR, type Task } from "../artifacts/tasks.ts";
import type { BatonixStateT, BatonixUpdate } from "../graph/state.ts";

/**
 * Start of every task-loop round: picks the next task whose dependencies are
 * merged, opens its worktree and sends the graph to QA (features) or straight
 * to the developer (setup and chores have nothing to test first).
 */
export function pickTaskNode(state: BatonixStateT): BatonixUpdate {
  const project = projectAt(state.projectDir);
  const tasks = readTasks(join(project.dir, TASKS_DIR));
  const task = nextReadyTask(tasks, state.tasks);

  if (!task) return finishTaskLoop(tasks, state.tasks);

  const worktree = openTaskWorktree(project, task.id);

  progress.info(`\n${bold("▶")} ${bold(task.id)} ${task.title}  ${dim(worktree.dir)}`);

  return {
    currentTask: {
      id: task.id,
      title: task.title,
      type: task.type,
      branch: worktree.branch,
      baseBranch: worktree.baseBranch,
      worktree: worktree.dir,
      testFiles: [],
      reviewRounds: 0,
    },
    next: firstNodeFor(task),
  };
}

function firstNodeFor(task: Task): string {
  return task.type === "feature" ? "qa" : "developer";
}

function finishTaskLoop(tasks: Task[], done: Record<string, unknown>): BatonixUpdate {
  const left = tasks.filter((task) => !done[task.id]).map((task) => task.id);

  if (left.length > 0) {
    throw new BatonixError(
      "Fatal",
      `tasks ${left.join(", ")} can never start: unfinished dependencies`,
    );
  }

  progress.info(green(`\n■ all ${tasks.length} tasks merged`));

  return { currentTask: null, next: END };
}
