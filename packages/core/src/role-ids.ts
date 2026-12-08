/**
 * Every role Batonix knows. Each id must have a matching roles/<id>.md
 * (tests/roles.test.ts checks both directions), so adding a role means
 * adding the file and its id here.
 */
export const ROLE_IDS = [
  "product-strategist",
  "business-analyst",
  "designer",
  "data-analyst",
  "architect",
  "tech-lead",
  "qa",
  "developer",
  "reviewer",
] as const;

export type RoleId = (typeof ROLE_IDS)[number];

/** Roles that run once per task inside the task loop, in the task's worktree. */
export const TASK_ROLE_IDS = ["qa", "developer", "reviewer"] as const;

export type TaskRoleId = (typeof TASK_ROLE_IDS)[number];

export function isRoleId(value: string): value is RoleId {
  return (ROLE_IDS as readonly string[]).includes(value);
}
