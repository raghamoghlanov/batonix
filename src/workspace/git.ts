import { execFileSync } from "node:child_process";
import type { RoleId } from "../orchestrator/roles/role-ids.ts";

/** Agents commit under their role so `git log` shows who did what. */
export interface Author {
  name: string;
  email: string;
}

export function roleAuthor(role: RoleId): Author {
  return { name: `factory/${role}`, email: `${role}@factory.local` };
}

export function git(dir: string, args: string[], author?: Author): string {
  const identity = author
    ? ["-c", `user.name=${author.name}`, "-c", `user.email=${author.email}`]
    : [];

  return execFileSync("git", [...identity, ...args], {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export function headSha(dir: string): string {
  return git(dir, ["rev-parse", "HEAD"]);
}

export function isDirty(dir: string): boolean {
  return git(dir, ["status", "--porcelain"]).length > 0;
}

/** Stages everything and commits; returns false when there was nothing to commit. */
export function commitAll(dir: string, message: string, author?: Author): boolean {
  if (!isDirty(dir)) return false;

  git(dir, ["add", "-A"]);

  try {
    git(dir, ["commit", "-q", "-m", message], author);
  } catch {
    // No git identity configured for the human: fall back to a neutral one.
    git(
      dir,
      ["commit", "-q", "-m", message],
      author ?? { name: "factory/human", email: "human@factory.local" },
    );
  }

  return true;
}

/** Throws away everything since `sha`, including untracked files (not ignored ones). */
export function resetTo(dir: string, sha: string): void {
  git(dir, ["reset", "-q", "--hard", sha]);
  git(dir, ["clean", "-q", "-fd"]);
}
