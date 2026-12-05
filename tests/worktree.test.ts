import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { commitAll, git, isMerged } from "../src/workspace/git.ts";
import { projectAt } from "../src/workspace/project.ts";
import {
  mergeTaskBranch,
  openTaskWorktree,
  removeTaskWorktree,
} from "../src/workspace/worktree.ts";

function productRepo() {
  const dir = join(mkdtempSync(join(tmpdir(), "factory-wt-")), "product");

  git(tmpdir(), ["init", "-q", "-b", "main", dir]);
  writeFileSync(join(dir, "README.md"), "product\n");
  commitAll(dir, "init");

  return projectAt(dir);
}

describe("task worktrees", () => {
  it("opens a worktree on a task branch next to the repo, merges it and removes it", () => {
    const project = productRepo();
    const worktree = openTaskWorktree(project, "T-001");

    expect(worktree).toEqual({
      branch: "task/T-001",
      baseBranch: "main",
      dir: `${project.dir}.worktrees/T-001`,
    });

    writeFileSync(join(worktree.dir, "app.ts"), "export {};\n");
    commitAll(worktree.dir, "T-001 work");

    mergeTaskBranch(project, worktree.branch, "T-001 Setup");
    removeTaskWorktree(project, worktree.dir);

    expect(existsSync(join(project.dir, "app.ts"))).toBe(true);
    expect(existsSync(worktree.dir)).toBe(false);
    expect(isMerged(project.dir, "task/T-001", "HEAD")).toBe(true);
  });

  it("reuses an existing worktree and skips an already merged branch", () => {
    const project = productRepo();
    const first = openTaskWorktree(project, "T-002");
    const again = openTaskWorktree(project, "T-002");

    expect(again).toEqual(first);

    mergeTaskBranch(project, first.branch, "T-002");

    expect(() => mergeTaskBranch(project, first.branch, "T-002")).not.toThrow();
  });
});
