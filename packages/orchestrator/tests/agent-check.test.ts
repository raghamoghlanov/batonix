import type { AgentAdapter, ModelOption, ProviderId } from "@batonix/core/agent";
import { parsePipelineConfig } from "@batonix/core/config";
import { BatonixError } from "@batonix/core/errors";
import { describe, expect, it, vi } from "vitest";

const listings: Record<string, number> = {};

/** Claude lists no models; agy lists two, or fails when the test says so. */
const models: Partial<Record<ProviderId, () => Promise<string[] | undefined>>> = {
  claude: async () => undefined,
  antigravity: async () => ["gemini-4-neon-high", "gemini-4-neon-low"],
};

/** Claude: aliases with an effort flag; agy: the effort is part of the model id. */
const options: Partial<Record<ProviderId, ModelOption[]>> = {
  claude: [
    {
      label: "opus",
      efforts: ["low", "high"],
      effortRequired: false,
      choose: (effort) => ({ model: "opus", effort }),
    },
  ],
  antigravity: [
    {
      label: "gemini-4-neon",
      efforts: ["low", "high"],
      effortRequired: true,
      choose: (effort) => ({ model: `gemini-4-neon-${effort}` }),
    },
  ],
};

vi.mock("@batonix/adapters/registry", () => ({
  getAdapter: (id: ProviderId): Partial<AgentAdapter> => {
    const list = models[id];

    if (!list) throw new BatonixError("Fatal", `provider "${id}" is not connected yet`);

    return {
      id,
      listModels: () => {
        listings[id] = (listings[id] ?? 0) + 1;

        return list();
      },
      modelOptions: async () => options[id] ?? [],
    };
  },
}));

const { checkRoleAgents, usedProviders } = await import("../src/roles/agent-check.ts");

const pipeline = (...roles: string[]) =>
  parsePipelineConfig(["defaults: { agent: claude/sonnet }", "roles:", ...roles].join("\n"));

describe("checkRoleAgents", () => {
  it("passes a model the CLI offers, and any model of a CLI without a list", async () => {
    const checks = await checkRoleAgents(
      pipeline("  reviewer: { agent: antigravity/gemini-4-neon-high }"),
    );

    expect(checks.every((check) => !check.problem)).toBe(true);
    expect(checks.find((check) => check.role === "reviewer")).toMatchObject({
      provider: "antigravity",
      model: "gemini-4-neon-high",
    });
  });

  it("names a model the CLI does not offer, with the ones it does", async () => {
    const checks = await checkRoleAgents(pipeline("  reviewer: { agent: antigravity/opus }"));

    expect(checks.find((check) => check.role === "reviewer")?.problem).toBe(
      'antigravity has no model "opus"; it offers: gemini-4-neon-high, gemini-4-neon-low',
    );
  });

  it("asks each CLI for its models once", async () => {
    const before = listings.antigravity ?? 0;

    await checkRoleAgents(
      pipeline(
        "  qa: { agent: antigravity/gemini-4-neon-low }",
        "  reviewer: { agent: antigravity/gemini-4-neon-high }",
      ),
    );

    expect((listings.antigravity ?? 0) - before).toBe(1);
  });

  it("reports a provider that is not connected or a CLI that cannot list", async () => {
    const original = models.antigravity;

    models.antigravity = async () => {
      throw new BatonixError("Fatal", "agy CLI not found (agy)");
    };

    const checks = await checkRoleAgents(
      pipeline(
        "  qa: { agent: codex/gpt-6 }",
        "  reviewer: { agent: antigravity/gemini-4-neon-high }",
      ),
    );

    models.antigravity = original;

    expect(checks.find((check) => check.role === "qa")?.problem).toMatch(/not connected/);
    expect(checks.find((check) => check.role === "reviewer")?.problem).toBe(
      "agy CLI not found (agy)",
    );
  });
});

describe("checkRoleAgents failures", () => {
  it("adds the login hint to a sign-in failure", async () => {
    const original = models.antigravity;

    models.antigravity = async () => {
      throw new BatonixError("AuthExpired", "agy is not signed in", { hint: "run `agy`" });
    };

    const checks = await checkRoleAgents(
      pipeline("  reviewer: { agent: antigravity/gemini-4-neon-high }"),
    );

    models.antigravity = original;

    expect(checks.find((check) => check.role === "reviewer")?.problem).toBe(
      "agy is not signed in: run `agy`",
    );
  });

  it("says when the CLI lists no models at all", async () => {
    const original = models.antigravity;

    models.antigravity = async () => [];

    const checks = await checkRoleAgents(
      pipeline("  reviewer: { agent: antigravity/gemini-4-neon-high }"),
    );

    models.antigravity = original;

    expect(checks.find((check) => check.role === "reviewer")?.problem).toBe(
      "antigravity lists no models",
    );
  });
});

describe("checkRoleAgents efforts", () => {
  const problemOf = async (role: string) =>
    (await checkRoleAgents(pipeline(role))).find((check) => check.role === "reviewer")?.problem;

  it("passes an effort the model offers, and any offered effort for a model no option knows", async () => {
    expect(await problemOf("  reviewer: { agent: claude/opus, effort: high }")).toBeUndefined();
    expect(
      await problemOf("  reviewer: { agent: claude/claude-opus-5-5, effort: low }"),
    ).toBeUndefined();
  });

  it("names an effort the model does not offer", async () => {
    expect(await problemOf("  reviewer: { agent: claude/opus, effort: max }")).toBe(
      'claude/opus has no effort "max"; it offers: low, high',
    );
  });

  it("rejects a separate effort for a model whose id carries it", async () => {
    expect(
      await problemOf("  reviewer: { agent: antigravity/gemini-4-neon-high, effort: low }"),
    ).toBe("antigravity/gemini-4-neon-high takes no separate effort");
  });

  it("reports the effort with the agent", async () => {
    const checks = await checkRoleAgents(
      pipeline("  reviewer: { agent: claude/opus, effort: high }"),
    );

    expect(checks.find((check) => check.role === "reviewer")?.effort).toBe("high");
  });
});

describe("usedProviders", () => {
  it("lists each provider the roles run on once", () => {
    expect(
      usedProviders(pipeline("  reviewer: { agent: antigravity/gemini-4-neon-high }")),
    ).toEqual(["claude", "antigravity"]);
  });
});
