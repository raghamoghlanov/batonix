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

function elapsed(startedAt: number): string {
  const s = Math.round((Date.now() - startedAt) / 1000);

  return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
}

export const progress = {
  stageStart(stage: string, who: string, note?: string) {
    console.log(
      `${cyan("◐")} ${bold(stage.padEnd(18))} ${dim(who)}${note ? `  ${yellow(note)}` : ""}`,
    );
  },
  agentEvent(event: AgentEvent) {
    if (event.type === "tool") {
      console.log(dim(`    ▸ ${event.name}${event.detail ? ` ${event.detail}` : ""}`));
    } else if (event.type === "rate_limit" && event.status !== "allowed") {
      console.log(
        yellow(
          `    ⚠ subscription limit: ${event.status}, resets at ${formatResetTime(event.resetsAt)}`,
        ),
      );
    }
  },
  stageDone(stage: string, who: string, startedAt: number, artifacts: string[]) {
    console.log(
      `${green("✔")} ${bold(stage.padEnd(18))} ${dim(who)}  ${elapsed(startedAt)}  ${artifacts.join(", ")}`,
    );
  },
  retry(stage: string, reason: string) {
    console.log(yellow(`  ↻ ${stage}: ${reason}`));
  },
  info(message: string) {
    console.log(message);
  },
  warn(message: string) {
    console.log(yellow(`⚠ ${message}`));
  },
  error(message: string) {
    console.error(red(`✘ ${message}`));
  },
};
