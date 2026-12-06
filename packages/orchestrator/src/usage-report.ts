import type { LimitWindow, TokenUsage } from "@batonix/core/agent";
import { formatResetTime } from "@batonix/core/errors";
import { bold, dim } from "@batonix/core/progress";
import {
  latestLimits,
  taskOf,
  totalsBy,
  totalsByModel,
  totalUsage,
  type UsageRecord,
  type UsageTotals,
} from "@batonix/workspace/usage";
import { percent, windowLabel } from "./budget.ts";

/**
 * How usage is shown: one short line for the progress output and the tables
 * of `batonix cost`. The dollars are API-equivalent: on a subscription they
 * show the size of the work, the limit windows show what it really costs.
 */

/** "$1.32 · 7 turns · 8.4k out · 5h 57% · 7d 28%"; empty without any recorded run. */
export function usageSummary(totals: UsageTotals, limits: Record<string, LimitWindow>): string {
  if (totals.runs === 0) return "";

  return [
    dollars(totals.costUsd),
    `${totals.turns} turns`,
    `${tokens(totals.outputTokens)} out`,
    ...limitParts(limits),
  ].join(" · ");
}

/** The total of the whole project, for the end of a run and `batonix status`. */
export function projectSummary(records: UsageRecord[]): string {
  return usageSummary(totalUsage(records), latestLimits(records));
}

/** The summary of one stage: all its runs, the last limit windows seen anywhere. */
export function stageSummary(records: UsageRecord[], stage: string): string {
  return usageSummary(
    totalUsage(records.filter((record) => record.stage === stage)),
    latestLimits(records),
  );
}

function limitParts(limits: Record<string, LimitWindow>): string[] {
  return Object.entries(limits).map(
    ([window, limit]) => `${windowLabel(window)} ${percent(limit.utilization)}`,
  );
}

// --- batonix cost -------------------------------------------------------------

const NAME_WIDTH = 22;
const HEADER = ["runs", "turns", "input", "cache read", "cache write", "output", "API $"];
const COLUMN_WIDTHS = [5, 6, 9, 11, 12, 9, 9];

/** The tables of `batonix cost`: by stage, by task, by model, then the limit windows. */
export function costReport(records: UsageRecord[]): string[] {
  if (records.length === 0) return [dim("no agent runs recorded yet")];

  const tasks = totalsBy(records, (record) => taskOf(record.stage));

  return [
    ...table(
      "stage",
      totalsBy(records, (record) => record.stage),
    ),
    ...(tasks.size > 0 ? ["", ...table("task", tasks)] : []),
    "",
    ...modelTable(totalsByModel(records)),
    "",
    totalLine(totalUsage(records)),
    ...limitLines(latestLimits(records)),
  ];
}

function table(title: string, rows: Map<string, UsageTotals>): string[] {
  return [
    headerLine(title, HEADER),
    ...[...rows].map(([name, totals]) =>
      row(name, [String(totals.runs), String(totals.turns), ...tokenColumns(totals)]),
    ),
  ];
}

function modelTable(models: Map<string, TokenUsage>): string[] {
  return [
    headerLine("model", ["", "", ...HEADER.slice(2)]),
    ...[...models].map(([model, usage]) => row(model, ["", "", ...tokenColumns(usage)])),
  ];
}

function tokenColumns(usage: TokenUsage): string[] {
  return [
    tokens(usage.inputTokens),
    tokens(usage.cacheReadTokens),
    tokens(usage.cacheWriteTokens),
    tokens(usage.outputTokens),
    dollars(usage.costUsd),
  ];
}

function headerLine(title: string, columns: string[]): string {
  return bold(row(title, columns));
}

function row(name: string, columns: string[]): string {
  const cells = columns.map((cell, i) => cell.padStart(COLUMN_WIDTHS[i] ?? 9));

  return `${name.padEnd(NAME_WIDTH)}${cells.join(" ")}`;
}

function totalLine(totals: UsageTotals): string {
  const minutes = Math.round(totals.durationMs / 60_000);

  return `${bold("total")} ${dollars(totals.costUsd)} API-equivalent, ${totals.runs} agent runs, ${minutes} min of agent time`;
}

function limitLines(limits: Record<string, LimitWindow>): string[] {
  return Object.entries(limits).map(([window, limit]) =>
    dim(
      `subscription ${windowLabel(window)} window: ${percent(limit.utilization)} used (last seen), resets at ${formatResetTime(limit.resetsAt)}`,
    ),
  );
}

// --- Numbers ------------------------------------------------------------------

export function dollars(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

/** 950, 8.4k, 1.37M. */
export function tokens(count: number): string {
  if (count < 1000) return String(count);
  if (count < 1_000_000) return `${(count / 1000).toFixed(1)}k`;

  return `${(count / 1_000_000).toFixed(2)}M`;
}
