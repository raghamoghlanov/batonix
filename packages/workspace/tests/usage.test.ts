import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { projectAt } from "../src/project.ts";
import {
  appendLimitReset,
  appendUsage,
  latestLimits,
  readUsage,
  totalsBy,
  totalUsage,
  type UsageRecord,
} from "../src/usage.ts";

function newProject() {
  const project = projectAt(join(mkdtempSync(join(tmpdir(), "batonix-usage-")), "greeter"));

  mkdirSync(project.batonixDir, { recursive: true });

  return project;
}

const run: UsageRecord = {
  at: "2026-12-10T10:00:00.000Z",
  stage: "business-analyst",
  provider: "claude",
  sessionId: "s-1",
  mode: "fresh",
  ok: true,
  turns: 3,
  models: {
    opus: { inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 1 },
  },
  limits: {
    claude_five_hour: { utilization: 0.3, resetsAt: 2_000_000_000 },
    claude_seven_day: { utilization: 0.8, resetsAt: 2_000_000_000 },
  },
};

describe("limit resets in the usage ledger", () => {
  it("report the window as unused until a run reports it again", () => {
    const project = newProject();

    appendUsage(project, run);
    appendLimitReset(project, "claude_seven_day");

    expect(latestLimits(readUsage(project))).toEqual({
      claude_five_hour: { utilization: 0.3, resetsAt: 2_000_000_000 },
      claude_seven_day: { utilization: 0 },
    });

    appendUsage(project, { ...run, limits: { claude_seven_day: { utilization: 0.05 } } });

    expect(latestLimits(readUsage(project)).claude_seven_day).toEqual({ utilization: 0.05 });
  });

  it("are not counted as runs", () => {
    const project = newProject();

    appendUsage(project, run);
    appendLimitReset(project, "claude_seven_day");

    const records = readUsage(project);

    expect(records.at(-1)).toMatchObject({ stage: "limit-reset", provider: "claude" });
    expect(totalUsage(records)).toMatchObject({ runs: 1, costUsd: 1 });
    expect([...totalsBy(records, (record) => record.stage).keys()]).toEqual(["business-analyst"]);
  });
});
