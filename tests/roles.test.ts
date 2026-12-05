import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FACTORY_ROOT } from "../src/config.ts";
import { isRoleId, ROLE_IDS } from "../src/orchestrator/roles/role-ids.ts";
import { loadRole } from "../src/orchestrator/roles/roles.ts";

describe("roles", () => {
  it("ROLE_IDS matches the files in roles/", () => {
    const files = readdirSync(join(FACTORY_ROOT, "roles"))
      .filter((f) => f.endsWith(".md"))
      .map((f) => f.slice(0, -3))
      .sort();

    expect(files).toEqual([...ROLE_IDS].sort());
  });

  it.each(ROLE_IDS)("%s loads and its frontmatter id matches", (id) => {
    expect(loadRole(id).id).toBe(id);
  });

  it("isRoleId rejects unknown ids", () => {
    expect(isRoleId("business-analyst")).toBe(true);
    expect(isRoleId("ceo")).toBe(false);
  });
});
