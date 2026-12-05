import { existsSync, mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { FactoryError } from "../orchestrator/errors.ts";
import { branchExists, commitAll, currentBranch, git, isMerged } from "./git.ts";
import type { Project } from "./project.ts";

/**
 * Every task is built in its own git worktree on its own branch (task/T-003),
 * next to the product repo: <workspace>/<name>.worktrees/T-003. The product
 * repo itself stays on the base branch and only receives merges.
 */
export interface TaskWorktree {
  branch: string;
  baseBranch: string;
  dir: string;
}

export function openTaskWorktree(project: Project, taskId: string): TaskWorktree {
  const worktree = {
    branch: `task/${taskId}`,
    baseBranch: currentBranch(project.dir),
    dir: join(dirname(project.dir), `${basename(project.dir)}.worktrees`, taskId),
  };

  // A rerun after a crash finds the worktree already there.
  if (existsSync(worktree.dir)) return worktree;

  mkdirSync(dirname(worktree.dir), { recursive: true });
  git(project.dir, ["worktree", "add", ...newBranchArgs(project, worktree), worktree.dir]);

  return worktree;
}

function newBranchArgs(project: Project, worktree: TaskWorktree): string[] {
  if (branchExists(project.dir, worktree.branch)) return [];

  return ["-b", worktree.branch];
}

/**
 * Merges the task branch into the base branch with a merge commit. Safe to run
 * again: an already merged branch is skipped. A conflict stops the factory with
 * instructions instead of guessing.
 */
export function mergeTaskBranch(project: Project, branch: string, title: string): void {
  commitAll(project.dir, "factory: customer edits before merge");

  if (isMerged(project.dir, branch, "HEAD")) return;

  try {
    git(project.dir, ["merge", "--no-ff", "-m", `factory: merge ${branch} (${title})`, branch]);
  } catch {
    git(project.dir, ["merge", "--abort"]);

    throw new FactoryError(
      "Fatal",
      `merging ${branch} into ${currentBranch(project.dir)} failed with conflicts. ` +
        `Merge it by hand in ${project.dir}, commit, then run factory resume.`,
    );
  }
}

export function removeTaskWorktree(project: Project, dir: string): void {
  if (!existsSync(dir)) return;

  git(project.dir, ["worktree", "remove", "--force", dir]);
}
