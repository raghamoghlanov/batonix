import { describe, expect, it } from "vitest";
import { parseAgentRef, parsePipelineConfig, roleAgent, roleEffort } from "../src/config.ts";

describe("parseAgentRef", () => {
  it("splits provider and model at the first slash", () => {
    expect(parseAgentRef("antigravity/gemini-4-neon-high")).toEqual({
      provider: "antigravity",
      model: "gemini-4-neon-high",
    });
    expect(parseAgentRef("claude/vendor/model")).toEqual({
      provider: "claude",
      model: "vendor/model",
    });
  });

  it.each(["opus", "claude/", "openai/gpt", "/opus"])("rejects %j", (text) => {
    expect(parseAgentRef(text)).toBeUndefined();
  });
});

describe("parsePipelineConfig", () => {
  it("gives each role its own agent, or the default one", () => {
    const config = parsePipelineConfig(
      [
        "defaults: { agent: claude/sonnet }",
        "roles:",
        "  reviewer: { agent: antigravity/gemini-4-neon-high }",
      ].join("\n"),
    );

    expect(roleAgent(config, "reviewer")).toEqual({
      provider: "antigravity",
      model: "gemini-4-neon-high",
    });
    expect(roleAgent(config, "developer")).toEqual({ provider: "claude", model: "sonnet" });
  });

  it("names the new key of a renamed budget window", () => {
    const yaml = "defaults: { agent: claude/sonnet }\nbudget: { five_hour: 0.5 }";

    expect(() => parsePipelineConfig(yaml)).toThrow(/renamed to claude_five_hour/);
  });

  it("requires a default agent", () => {
    expect(() => parsePipelineConfig("gates: { prd: false }")).toThrow(/defaults/);
  });

  it("rejects a provider or model given apart from the pair", () => {
    const yaml = ["defaults: { agent: claude/sonnet }", "roles:", "  reviewer: { model: opus }"];

    expect(() => parsePipelineConfig(yaml.join("\n"))).toThrow(/model/);
  });

  it("rejects an agent that is not <provider>/<model>", () => {
    expect(() => parsePipelineConfig("defaults: { agent: opus }")).toThrow(/<provider>\/<model>/);
  });
});

describe("roleEffort", () => {
  const config = parsePipelineConfig(
    [
      "defaults: { agent: claude/sonnet, effort: high }",
      "roles:",
      "  architect: { effort: max }",
      "  reviewer: { agent: antigravity/gemini-4-neon-high }",
      "  qa: { max_attempts: 2 }",
    ].join("\n"),
  );

  it("gives a role its own effort, else the default one while it keeps the default agent", () => {
    expect(roleEffort(config, "architect")).toBe("max");
    expect(roleEffort(config, "qa")).toBe("high");
    expect(roleEffort(config, "developer")).toBe("high");
  });

  it("gives a role with its own agent no default effort", () => {
    expect(roleEffort(config, "reviewer")).toBeUndefined();
  });
});
