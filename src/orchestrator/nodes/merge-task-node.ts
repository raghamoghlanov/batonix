import { projectAt } from "../../workspace/project.ts";
import { mergeTaskBranch, removeTaskWorktree } from "../../workspace/worktree.ts";
import type { FactoryStateT, FactoryUpdate } from "../graph/state.ts";
import { green, progress } from "../progress.ts";

/** End of a task-loop round: the approved task branch goes into the base branch. */
export function mergeTaskNode(state: FactoryStateT): FactoryUpdate {
  const task = state.currentTask;

  if (!task) return { next: "pick_task" };

  const project = projectAt(state.projectDir);

  mergeTaskBranch(project, task.branch, `${task.id} ${task.title}`);
  removeTaskWorktree(project, task.worktree);
  progress.info(`${green("✔")} merged ${task.branch} into ${task.baseBranch}`);

  return { tasks: { [task.id]: "done" }, currentTask: null, next: "pick_task" };
}
