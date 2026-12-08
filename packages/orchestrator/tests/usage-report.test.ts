import type { UsageRecord } from "@batonix/workspace/usage";
import { describe, expect, it } from "vitest";
import { costReport, stageSummary, tokens } from "../src/usage-report.ts";

function record(stage: string, model: string, costUsd: number, outputTokens: number): UsageRecord {
  return {
    at: "2026-12-06T10:00:00.000Z",
    stage,
    provider: "claude",
    sessionId: `session-${stage}`,
    mode: "fresh",
    ok: true,
    turns: 2,
    durationMs: 60_000,
    models: {
      [model]: {
        inputTokens: 5,
        outputTokens,
        cacheReadTokens: 1000,
        cacheWriteTokens: 300,
        costUsd,
      },
    },
  };
}

const records = [
  record("architect", "opus", 2, 30_000),
  record("T-001/developer", "sonnet", 1.5, 8_400),
  {
    ...record("T-001/developer", "sonnet", 0.5, 600),
    limits: { claude_five_hour: { utilization: 0.57 } },
  },
];

describe("usage report", () => {
  it("sums every run of a stage and adds the last limit windows", () => {
    expect(stageSummary(records, "T-001/developer")).toBe(
      "$2.00 · 4 turns · 9.0k out · Claude 5h 57%",
    );
  });

  it("says nothing for a stage without recorded runs", () => {
    expect(stageSummary(records, "designer")).toBe("");
  });

  it("lists stages, tasks and models with the total", () => {
    const report = costReport(records).join("\n");

    expect(report).toMatch(/architect\s+1\s+2\s+5\s+1\.0k\s+300\s+30\.0k\s+\$2\.00/);
    expect(report).toMatch(/T-001\/developer\s+2\s+4/);
    expect(report).toMatch(/T-001\s+2\s+4\s+10\s+2\.0k\s+600\s+9\.0k\s+\$2\.00/);
    expect(report).toMatch(/sonnet\s+10\s+2\.0k/);
    expect(report).toContain("$4.00 API-equivalent, 3 agent runs, 3 min of agent time");
  });

  it("shortens token counts", () => {
    expect([tokens(950), tokens(8_400), tokens(1_370_000)]).toEqual(["950", "8.4k", "1.37M"]);
  });
});
