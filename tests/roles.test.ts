import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BATONIX_ROOT, parsePipelineConfig } from "../src/config.ts";
import { isRoleId, ROLE_IDS } from "../src/orchestrator/roles/role-ids.ts";
import { loadRole } from "../src/orchestrator/roles/roles.ts";

describe("roles", () => {
  it("ROLE_IDS matches the files in roles/", () => {
    const files = readdirSync(join(BATONIX_ROOT, "roles"))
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

describe("pipelines", () => {
  it.each(["default.yaml", "smoke.yaml"])("%s is valid", (name) => {
    const text = readFileSync(join(BATONIX_ROOT, "pipelines", name), "utf8");

    expect(() => parsePipelineConfig(text)).not.toThrow();
  });

  it("the smoke pipeline runs every role on a cheap model, with no gates and a brief", () => {
    const smoke = parsePipelineConfig(
      readFileSync(join(BATONIX_ROOT, "pipelines", "smoke.yaml"), "utf8"),
    );

    expect(Object.keys(smoke.roles).sort()).toEqual([...ROLE_IDS].sort());
    expect(Object.values(smoke.gates).every((enabled) => !enabled)).toBe(true);
    expect(smoke.defaults.max_tasks).toBe(2);
    expect(smoke.brief).toBeTruthy();
  });
});
