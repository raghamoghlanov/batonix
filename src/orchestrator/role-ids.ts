/**
 * Every role the factory knows. Each id must have a matching roles/<id>.md
 * (tests/roles.test.ts checks both directions), so adding a role means
 * adding the file and its id here.
 */
export const ROLE_IDS = [
  "business-analyst",
  "designer",
  "data-analyst",
  "architect",
  "tech-lead",
] as const;

export type RoleId = (typeof ROLE_IDS)[number];

export function isRoleId(value: string): value is RoleId {
  return (ROLE_IDS as readonly string[]).includes(value);
}
