import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  loadPipelineConfig,
  resetPipelineConfigCache,
  roleAgent,
  settingsFiles,
} from "../src/config.ts";
import {
  type ConfigAnswers,
  mergeSettings,
  readUserConfig,
  saveUserConfig,
} from "../src/user-config.ts";

const dir = mkdtempSync(join(tmpdir(), "batonix-user-config-"));

/** What default.yaml holds, answered back unchanged. */
const bundledAnswers = (): ConfigAnswers => ({
  workspace: "~/batonix-workspace",
  defaults: { agent: "claude/sonnet" },
  roles: {
    "business-analyst": { agent: "claude/opus" },
    designer: {},
    reviewer: { agent: "antigravity/gemini-4-neon-high" },
  },
  gates: { prd: true, arch: true, tasks: false },
});

afterEach(() => {
  delete process.env.BATONIX_CONFIG;
  delete process.env.BATONIX_PIPELINE;
  resetPipelineConfigCache();
});

describe("mergeSettings", () => {
  it("merges mappings, replaces other values and removes a key set to null", () => {
    const merged = mergeSettings(
      {
        defaults: { agent: "claude/sonnet", max_attempts: 3 },
        roles: { architect: { agent: "claude/opus" } },
      },
      { defaults: { agent: "claude/opus" }, roles: { architect: { agent: null } } },
    );

    expect(merged).toEqual({
      defaults: { agent: "claude/opus", max_attempts: 3 },
      roles: { architect: {} },
    });
  });
});

describe("saveUserConfig", () => {
  it("writes nothing that default.yaml already says", () => {
    const file = join(dir, "same.yaml");

    saveUserConfig(bundledAnswers(), file);

    expect(readUserConfig(file)).toEqual({});
  });

  it("writes only the differences, and null for a bundled agent the role gives up", () => {
    const file = join(dir, "diff.yaml");

    saveUserConfig(
      {
        ...bundledAnswers(),
        defaults: { agent: "claude/opus", effort: "high" },
        roles: { "business-analyst": {}, qa: { agent: "claude/haiku", effort: "low" } },
        gates: { prd: false, arch: true, tasks: false },
      },
      file,
    );

    expect(readUserConfig(file)).toEqual({
      defaults: { agent: "claude/opus", effort: "high" },
      roles: { "business-analyst": { agent: null }, qa: { agent: "claude/haiku", effort: "low" } },
      gates: { prd: false },
    });
  });

  it("writes key: null into a mapping the file already has, never a bare ? key", () => {
    const file = join(dir, "existing-role.yaml");

    writeFileSync(file, "roles:\n  business-analyst:\n    effort: medium\n");
    saveUserConfig({ ...bundledAnswers(), roles: { "business-analyst": {} } }, file);

    const text = readFileSync(file, "utf8");

    expect(text).not.toContain("?");
    expect(text).toContain("agent: null # not default.yaml's value");
    expect(readUserConfig(file)).toEqual({ roles: { "business-analyst": { agent: null } } });
  });

  it("keeps the comments and keys it does not answer", () => {
    const file = join(dir, "comments.yaml");

    writeFileSync(file, "# my settings\nbudget:\n  claude_five_hour: 0.5 # tighter\n");
    saveUserConfig({ ...bundledAnswers(), workspace: "~/elsewhere" }, file);

    const text = readFileSync(file, "utf8");

    expect(text).toContain("# my settings");
    expect(text).toContain("claude_five_hour: 0.5 # tighter");
    expect(text).toContain("workspace: ~/elsewhere");
  });
});

describe("loadPipelineConfig", () => {
  it("lays the user's file over default.yaml", () => {
    const file = join(dir, "overlay.yaml");

    writeFileSync(file, "defaults: { effort: high }\nroles:\n  reviewer: { agent: null }\n");
    process.env.BATONIX_CONFIG = file;

    const config = loadPipelineConfig();

    expect(config.defaults).toMatchObject({
      agent: { provider: "claude", model: "sonnet" },
      effort: "high",
    });
    expect(roleAgent(config, "reviewer")).toEqual({ provider: "claude", model: "sonnet" });
    expect(roleAgent(config, "architect")).toEqual({ provider: "claude", model: "opus" });
  });

  it("ignores the user's file when $BATONIX_PIPELINE names a whole pipeline", () => {
    const user = join(dir, "ignored.yaml");
    const pipeline = join(dir, "pipeline.yaml");

    writeFileSync(user, "defaults: { effort: high }\n");
    writeFileSync(pipeline, "defaults: { agent: claude/haiku }\n");
    process.env.BATONIX_CONFIG = user;
    process.env.BATONIX_PIPELINE = pipeline;

    expect(loadPipelineConfig().defaults).toMatchObject({ agent: { model: "haiku" } });
    expect(loadPipelineConfig().defaults.effort).toBeUndefined();
  });

  it("names the files the settings come from", () => {
    const user = join(dir, "sources.yaml");

    process.env.BATONIX_CONFIG = user;
    expect(settingsFiles()).toHaveLength(1);

    writeFileSync(user, "{}\n");
    expect(settingsFiles()).toEqual([expect.stringMatching(/default\.yaml$/), user]);

    process.env.BATONIX_PIPELINE = join(dir, "pipeline.yaml");
    expect(settingsFiles()).toEqual([process.env.BATONIX_PIPELINE]);
  });

  it("names the user's file when the merged settings are invalid", () => {
    const file = join(dir, "invalid.yaml");

    writeFileSync(file, "defaults: { agent: opus }\n");
    process.env.BATONIX_CONFIG = file;

    expect(() => loadPipelineConfig()).toThrow(file);
  });
});
