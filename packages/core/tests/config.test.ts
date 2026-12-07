import { describe, expect, it } from "vitest";
import { parseAgentRef, parsePipelineConfig, roleAgent } from "../src/config.ts";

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
