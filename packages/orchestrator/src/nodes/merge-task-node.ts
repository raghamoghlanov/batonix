import { green, progress } from "@batonix/core/progress";
import { projectAt } from "@batonix/workspace/project";
import { mergeTaskBranch, removeTaskWorktree } from "@batonix/workspace/worktree";
import type { BatonixStateT, BatonixUpdate } from "../graph/state.ts";

/** End of a task-loop round: the approved task branch goes into the base branch. */
export function mergeTaskNode(state: BatonixStateT): BatonixUpdate {
  const task = state.currentTask;

  if (!task) return { next: "pick_task" };

  const project = projectAt(state.projectDir);

  mergeTaskBranch(project, task.branch, `${task.id} ${task.title}`);
  removeTaskWorktree(project, task.worktree);
  progress.info(`${green("✔")} merged ${task.branch} into ${task.baseBranch}`);

  return { tasks: { [task.id]: "done" }, currentTask: null, next: "pick_task" };
}
