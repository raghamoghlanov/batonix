import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentUsage, LimitWindow, TokenUsage } from "@batonix/core/agent";
import type { Project } from "./project.ts";

/**
 * The usage ledger: .batonix/usage.jsonl, one line per agent run. It is
 * append-only, so a crash never loses earlier runs, and `batonix cost` and
 * the progress output read their totals from it.
 */
export interface UsageRecord extends AgentUsage {
  /** ISO time the run ended. */
  at: string;
  /** Journal key: "architect" or "T-003/developer". */
  stage: string;
  provider: string;
  sessionId: string;
  /** How the run was phrased: fresh, interrupted, quality or revision; LIMIT_RESET for no run. */
  mode: string;
  ok: boolean;
}

/** Sums of several runs. */
export interface UsageTotals extends TokenUsage {
  runs: number;
  turns: number;
  durationMs: number;
}

/**
 * The mode of a ledger line that is not an agent run: the human said a limit
 * window was reset before its time. It reports the window as unused, so the
 * budget stops holding on the old reading until a run reports the real one.
 */
export const LIMIT_RESET = "limit-reset";

export function isAgentRun(record: UsageRecord): boolean {
  return record.mode !== LIMIT_RESET;
}

export function usageFile(project: Project): string {
  return join(project.batonixDir, "usage.jsonl");
}

export function appendUsage(project: Project, record: UsageRecord): void {
  appendFileSync(usageFile(project), `${JSON.stringify(record)}\n`);
}

export function readUsage(project: Project): UsageRecord[] {
  const file = usageFile(project);

  if (!existsSync(file)) return [];

  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as UsageRecord);
}

/** Records that `window` ("claude_seven_day") was reset early: unused, reset time unknown. */
export function appendLimitReset(project: Project, window: string): void {
  appendUsage(project, {
    at: new Date().toISOString(),
    stage: LIMIT_RESET,
    provider: window.split("_")[0] ?? window,
    sessionId: "",
    mode: LIMIT_RESET,
    ok: true,
    models: {},
    limits: { [window]: { utilization: 0 } },
  });
}

export function zeroTokens(): TokenUsage {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 };
}

export function emptyTotals(): UsageTotals {
  return { ...zeroTokens(), runs: 0, turns: 0, durationMs: 0 };
}

/** Sums the agent runs; a limit reset is no run. */
export function totalUsage(records: UsageRecord[]): UsageTotals {
  return records.filter(isAgentRun).reduce(addRecord, emptyTotals());
}

function addRecord(totals: UsageTotals, record: UsageRecord): UsageTotals {
  const sum = Object.values(record.models).reduce(addTokens, totals);

  return {
    ...sum,
    runs: totals.runs + 1,
    turns: totals.turns + (record.turns ?? 0),
    durationMs: totals.durationMs + (record.durationMs ?? 0),
  };
}

export function addTokens<T extends TokenUsage>(totals: T, usage: TokenUsage): T {
  return {
    ...totals,
    inputTokens: totals.inputTokens + usage.inputTokens,
    outputTokens: totals.outputTokens + usage.outputTokens,
    cacheReadTokens: totals.cacheReadTokens + usage.cacheReadTokens,
    cacheWriteTokens: totals.cacheWriteTokens + usage.cacheWriteTokens,
    costUsd: totals.costUsd + usage.costUsd,
  };
}

/** Totals per group, in the order the groups first appear. */
export function totalsBy(
  records: UsageRecord[],
  groupOf: (record: UsageRecord) => string | undefined,
): Map<string, UsageTotals> {
  const groups = new Map<string, UsageRecord[]>();

  for (const record of records.filter(isAgentRun)) {
    const group = groupOf(record);

    if (group) groups.set(group, [...(groups.get(group) ?? []), record]);
  }

  return new Map([...groups].map(([group, list]) => [group, totalUsage(list)]));
}

/** Totals per model: one run may use several models (e.g. a cheap one for subagents). */
export function totalsByModel(records: UsageRecord[]): Map<string, TokenUsage> {
  const models = new Map<string, TokenUsage>();

  for (const [model, usage] of records.flatMap((record) => Object.entries(record.models))) {
    models.set(model, addTokens(models.get(model) ?? zeroTokens(), usage));
  }

  return models;
}

/** "T-003" for "T-003/developer"; undefined for the document stages. */
export function taskOf(stage: string): string | undefined {
  return stage.includes("/") ? stage.split("/")[0] : undefined;
}

/**
 * The most recently reported state of each limit window, or nothing if none
 * was seen. A limit reset counts as a report: the window at 0 until a run
 * says otherwise.
 */
export function latestLimits(records: UsageRecord[]): Record<string, LimitWindow> {
  const latest: Record<string, LimitWindow> = {};

  for (const record of records) Object.assign(latest, record.limits);

  return latest;
}
