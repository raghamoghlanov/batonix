import { loadPipelineConfig } from "@batonix/core/config";
import { describe, expect, it } from "vitest";
import { budgetBreach, windowLabel } from "../src/budget.ts";

describe("budgetBreach", () => {
  const now = 1_000_000;
  const thresholds = { claude_five_hour: 0.9, claude_seven_day: 0.8 };

  it("finds a window used past its threshold", () => {
    const breach = budgetBreach(
      {
        claude_five_hour: { utilization: 0.5, resetsAt: now + 60 },
        claude_seven_day: { utilization: 0.85, resetsAt: now + 600 },
      },
      thresholds,
      now,
    );

    expect(breach).toEqual({
      window: "claude_seven_day",
      utilization: 0.85,
      threshold: 0.8,
      resetsAt: now + 600,
    });
  });

  it("ignores windows below their threshold", () => {
    expect(
      budgetBreach(
        { claude_five_hour: { utilization: 0.89, resetsAt: now + 60 } },
        thresholds,
        now,
      ),
    ).toBeUndefined();
  });

  it("ignores a window that has already reset", () => {
    expect(
      budgetBreach({ claude_five_hour: { utilization: 0.99, resetsAt: now - 1 } }, thresholds, now),
    ).toBeUndefined();
  });

  it("ignores a window with no reset time, since the pause would never end", () => {
    expect(
      budgetBreach({ claude_five_hour: { utilization: 0.99 } }, thresholds, now),
    ).toBeUndefined();
  });

  it("never stops at a threshold of 1 unless the window is full", () => {
    expect(
      budgetBreach(
        { claude_five_hour: { utilization: 0.99, resetsAt: now + 60 } },
        { claude_five_hour: 1 },
        now,
      ),
    ).toBeUndefined();
  });
});

describe("windowLabel", () => {
  it("has a short label for every window in the default budget", () => {
    for (const window of Object.keys(loadPipelineConfig().budget)) {
      expect(windowLabel(window), window).not.toBe(window);
    }
  });

  it("names the Antigravity windows by group", () => {
    expect(windowLabel("antigravity_other_five_hour")).toBe("agy Claude/GPT 5h");
  });

  it("keeps the name of an unknown window", () => {
    expect(windowLabel("antigravity_veo_daily")).toBe("antigravity_veo_daily");
  });
});
