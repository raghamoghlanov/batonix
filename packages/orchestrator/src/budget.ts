import type { LimitWindow } from "@batonix/core/agent";
import { loadPipelineConfig } from "@batonix/core/config";
import { formatResetTime } from "@batonix/core/errors";
import type { Project } from "@batonix/workspace/project";
import { latestLimits, readUsage } from "@batonix/workspace/usage";

/** A limit window used past its threshold, and when it resets. */
export interface BudgetBreach {
  window: string;
  utilization: number;
  threshold: number;
  /** Unix seconds. */
  resetsAt: number;
}

/**
 * The first window over its threshold that has not reset yet. A window that
 * already reset, or never said when it resets, cannot hold the pipeline: the
 * pause would have no end.
 */
export function budgetBreach(
  limits: Record<string, LimitWindow>,
  thresholds: Record<string, number>,
  nowSeconds = Date.now() / 1000,
): BudgetBreach | undefined {
  for (const [window, threshold] of Object.entries(thresholds)) {
    const limit = limits[window];

    if (!limit?.resetsAt || limit.resetsAt <= nowSeconds) continue;
    if (limit.utilization < threshold) continue;

    return { window, utilization: limit.utilization, threshold, resetsAt: limit.resetsAt };
  }

  return undefined;
}

/**
 * The project's budget from the pipeline: the last limit windows its usage
 * ledger saw against the `budget` thresholds. While it returns a breach no new
 * stage starts, and the idea discussion takes no answer.
 */
export function projectBudgetBreach(project: Project): BudgetBreach | undefined {
  return budgetBreach(latestLimits(readUsage(project)), loadPipelineConfig().budget);
}

/** "budget: the Claude 7d limit is 80% used (threshold 80%), resets at Sat 12 Dec 08:00" */
export function budgetMessage(breach: BudgetBreach): string {
  const used = `${percent(breach.utilization)} used (threshold ${percent(breach.threshold)})`;

  return `budget: the ${windowLabel(breach.window)} limit is ${used}, resets at ${formatResetTime(breach.resetsAt)}`;
}

const WINDOW_LABELS: Record<string, string> = {
  claude_five_hour: "Claude 5h",
  claude_seven_day: "Claude 7d",
  antigravity_gemini_five_hour: "agy Gemini 5h",
  antigravity_gemini_seven_day: "agy Gemini 7d",
  antigravity_other_five_hour: "agy Claude/GPT 5h",
  antigravity_other_seven_day: "agy Claude/GPT 7d",
};

/** "5h" for five_hour, "agy Gemini 5h" for antigravity_gemini_five_hour; unknown windows keep their own name. */
export function windowLabel(window: string): string {
  return WINDOW_LABELS[window] ?? window;
}

export function percent(share: number): string {
  return `${Math.round(share * 100)}%`;
}
