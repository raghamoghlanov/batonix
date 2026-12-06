import type { AgentEvent } from "../adapters/types.ts";
import { formatResetTime } from "./errors.ts";

/** Terminal progress output. Plain ANSI, no UI framework. */
const color = (code: number) => (s: string) =>
  process.stdout.isTTY ? `\x1b[${code}m${s}\x1b[0m` : s;

export const dim = color(2);
export const bold = color(1);
export const green = color(32);
export const yellow = color(33);
export const red = color(31);
export const cyan = color(36);

const TEXT_WIDTH = 160;
const SUMMARY_LINES = 3;
/** Without a terminal there is no live line: print a note after this much silence. */
const QUIET_NOTICE_MS = 60_000;

/** What the current agent run looks like from the outside. */
const agent = {
  /** The agent's working directory: paths inside it are shown relative. */
  cwd: "",
  startedAt: 0,
  lastActivityAt: 0,
  lastNoticeAt: 0,
  lastLimitStatus: "",
  ticker: undefined as NodeJS.Timeout | undefined,
  liveLineShown: false,
};

export function elapsed(since: number): string {
  const s = Math.round((Date.now() - since) / 1000);

  return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
}

export const progress = {
  stageStart(stage: string, who: string, note?: string) {
    agent.lastLimitStatus = "";
    print(`${cyan("◐")} ${bold(stage.padEnd(18))} ${dim(who)}${note ? `  ${yellow(note)}` : ""}`);
  },

  /** Starts the live "still working" line for one agent run. */
  agentStarted(cwd: string) {
    agent.cwd = cwd;
    agent.startedAt = Date.now();
    agent.lastActivityAt = Date.now();
    agent.lastNoticeAt = Date.now();
    agent.ticker = setInterval(tick, 1000);
    agent.ticker.unref();
  },

  agentStopped() {
    clearInterval(agent.ticker);
    agent.ticker = undefined;
    clearLiveLine();
  },

  agentEvent(event: AgentEvent) {
    agent.lastActivityAt = Date.now();

    const line = describeEvent(event);

    if (line) print(line);
  },

  stageDone(stage: string, who: string, startedAt: number, artifacts: string[]) {
    print(
      `${green("✔")} ${bold(stage.padEnd(18))} ${dim(who)}  ${elapsed(startedAt)}  ${artifacts.join(", ")}`,
    );
  },

  /** What a stage or the whole run used, under its ✔ line; nothing if usage is unknown. */
  usage(summary: string) {
    if (summary) print(dim(`    Σ ${summary}`));
  },

  /** The orchestrator runs a product command (install / check / test) itself. */
  commandStart(name: string, command: string) {
    print(dim(`    ⚙ ${name}: ${command} …`));
  },

  commandDone(name: string, ok: boolean, startedAt: number) {
    const mark = ok ? green("✔") : red("✘");

    print(`    ${mark} ${dim(`${name} ${ok ? "passed" : "failed"} in ${elapsed(startedAt)}`)}`);
  },

  retry(stage: string, reason: string) {
    print(yellow(`  ↻ ${stage}: ${reason}`));
  },

  info(message: string) {
    print(message);
  },

  warn(message: string) {
    print(yellow(`⚠ ${message}`));
  },

  error(message: string) {
    clearLiveLine();
    console.error(red(`✘ ${message}`));
  },
};

// --- One line per agent event -------------------------------------------------

function describeEvent(event: AgentEvent): string | undefined {
  if (event.type === "tool") return describeTool(event.name, event.detail);
  if (event.type === "text") return `    › ${firstLine(event.text)}`;
  if (event.type === "rate_limit") return describeLimit(event);
  if (event.type === "done") return describeSummary(event.summary);

  return undefined;
}

function describeTool(name: string, detail: string | undefined): string {
  return dim(`    ▸ ${name} ${relative(detail ?? "")}`.trimEnd());
}

/** Only a change of the limit status is news; "allowed" is not news at all. */
function describeLimit(event: Extract<AgentEvent, { type: "rate_limit" }>): string | undefined {
  if (event.status === "allowed" || event.status === agent.lastLimitStatus) return undefined;

  agent.lastLimitStatus = event.status;

  const used =
    event.utilization === undefined ? "" : `, ${Math.round(event.utilization * 100)}% used`;

  return yellow(
    `    ⚠ subscription limit: ${event.status}${used}, resets at ${formatResetTime(event.resetsAt)}`,
  );
}

/** The agent's final reply: what it says it did. */
function describeSummary(summary: string): string | undefined {
  const lines = summary
    .split("\n")
    .filter((line) => line.trim())
    .slice(0, SUMMARY_LINES);

  if (lines.length === 0) return undefined;

  return lines.map((line) => dim(`    ↳ ${clip(line.trim())}`)).join("\n");
}

function firstLine(text: string): string {
  return clip(text.trim().split("\n")[0] ?? "");
}

function clip(text: string): string {
  return text.length > TEXT_WIDTH ? `${text.slice(0, TEXT_WIDTH - 1)}…` : text;
}

/** Paths inside the agent's folder are shown relative to it. */
function relative(text: string): string {
  if (!agent.cwd) return text;

  return text.replaceAll(`${agent.cwd}/`, "").replaceAll(agent.cwd, ".");
}

// --- The live line ------------------------------------------------------------

/**
 * In a terminal the last line is redrawn every second with how long the agent
 * has been working and how long it has been quiet. Without a terminal a note
 * is printed after a minute of silence instead.
 */
function tick(): void {
  const status = `    ⋯ working ${elapsed(agent.startedAt)}, last activity ${elapsed(agent.lastActivityAt)} ago`;

  if (process.stdout.isTTY) {
    process.stdout.write(`\r\x1b[2K${dim(status)}`);
    agent.liveLineShown = true;

    return;
  }

  if (Date.now() - Math.max(agent.lastActivityAt, agent.lastNoticeAt) < QUIET_NOTICE_MS) return;

  agent.lastNoticeAt = Date.now();
  console.log(status);
}

function clearLiveLine(): void {
  if (!agent.liveLineShown) return;

  process.stdout.write("\r\x1b[2K");
  agent.liveLineShown = false;
}

/** Every printed line first wipes the live line; the next tick draws it again below. */
function print(text: string): void {
  clearLiveLine();
  console.log(text);
}
