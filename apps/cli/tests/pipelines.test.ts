import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PIPELINES_DIR } from "@batonix/assets";
import { parsePipelineConfig, roleAgent } from "@batonix/core/config";
import { ROLE_IDS } from "@batonix/core/role-ids";
import { describe, expect, it } from "vitest";

/** Every pipeline in the repo: what users run, the smoke run and `pnpm fake`. */
const PIPELINES = {
  default: join(PIPELINES_DIR, "default.yaml"),
  smoke: join(PIPELINES_DIR, "smoke.yaml"),
  fake: join(import.meta.dirname, "../scripts/fake.yaml"),
};

const load = (file: string) => parsePipelineConfig(readFileSync(file, "utf8"), file);

const agentsOf = (file: string) => {
  const config = load(file);

  return Object.fromEntries(ROLE_IDS.map((id) => [id, roleAgent(config, id)]));
};

describe("the pipelines in the repo", () => {
  it.each(Object.entries(PIPELINES))("%s gives every role an agent", (_name, file) => {
    for (const agent of Object.values(agentsOf(file))) {
      expect(agent.provider).toBeTruthy();
      expect(agent.model).toBeTruthy();
    }
  });

  it("default runs the Reviewer on Gemini and every other role on Claude", () => {
    const { reviewer, ...others } = agentsOf(PIPELINES.default);

    expect(reviewer).toEqual({ provider: "antigravity", model: "gemini-4-neon-high" });
    expect(Object.values(others).every((agent) => agent.provider === "claude")).toBe(true);
  });

  it("smoke runs every role on a cheap model", () => {
    const cheap = ["claude/haiku", "antigravity/gemini-4-neon-low"];

    for (const agent of Object.values(agentsOf(PIPELINES.smoke))) {
      expect(cheap).toContain(`${agent.provider}/${agent.model}`);
    }
  });

  it("fake runs every role on Claude, the only CLI the fake agent stands in for", () => {
    const providers = Object.values(agentsOf(PIPELINES.fake)).map((agent) => agent.provider);

    expect(new Set(providers)).toEqual(new Set(["claude"]));
  });
});
