import { describe, expect, it } from "vitest";
import { budgetBreach } from "../src/orchestrator/budget.ts";

describe("budgetBreach", () => {
  const now = 1_000_000;
  const thresholds = { five_hour: 0.9, seven_day: 0.8 };

  it("finds a window used past its threshold", () => {
    const breach = budgetBreach(
      {
        five_hour: { utilization: 0.5, resetsAt: now + 60 },
        seven_day: { utilization: 0.85, resetsAt: now + 600 },
      },
      thresholds,
      now,
    );

    expect(breach).toEqual({
      window: "seven_day",
      utilization: 0.85,
      threshold: 0.8,
      resetsAt: now + 600,
    });
  });

  it("ignores windows below their threshold", () => {
    expect(
      budgetBreach({ five_hour: { utilization: 0.89, resetsAt: now + 60 } }, thresholds, now),
    ).toBeUndefined();
  });

  it("ignores a window that has already reset", () => {
    expect(
      budgetBreach({ five_hour: { utilization: 0.99, resetsAt: now - 1 } }, thresholds, now),
    ).toBeUndefined();
  });

  it("ignores a window with no reset time, since the pause would never end", () => {
    expect(budgetBreach({ five_hour: { utilization: 0.99 } }, thresholds, now)).toBeUndefined();
  });

  it("never stops at a threshold of 1 unless the window is full", () => {
    expect(
      budgetBreach({ five_hour: { utilization: 0.99, resetsAt: now + 60 } }, { five_hour: 1 }, now),
    ).toBeUndefined();
  });
});
