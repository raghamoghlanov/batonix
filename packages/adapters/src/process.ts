import { type ChildProcessByStdio, spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import type { AgentEvent, AgentUsage } from "@batonix/core/agent";
import { childEnv } from "@batonix/core/child-env";
import { BatonixError } from "@batonix/core/errors";

/**
 * Process plumbing every adapter shares: start the agent CLI headless, read its
 * JSON lines, enforce the timeout and collect what it said on exit.
 */

/** A child process with stdout and stderr piped and stdin closed. */
export type AgentProcess = ChildProcessByStdio<null, Readable, Readable>;

export interface ProcessExit {
  code: number | null;
  signal: string | null;
  error?: Error;
}

/** Starts the agent CLI in `cwd`, with an environment that holds no API keys. */
export function spawnAgent(bin: string, args: string[], cwd: string): AgentProcess {
  return spawn(bin, args, { cwd, env: childEnv(), stdio: ["ignore", "pipe", "pipe"] });
}

export function waitForExit(child: AgentProcess): Promise<ProcessExit> {
  return new Promise((resolve) => {
    child.once("error", (error) => resolve({ code: null, signal: null, error }));
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
}

/** Returns a function that gives everything written to stderr so far. */
export function collectStderr(child: AgentProcess): () => string {
  let text = "";

  child.stderr.on("data", (chunk: Buffer) => {
    text += chunk.toString();
  });

  return () => text;
}

export function killAfter(child: AgentProcess, ms: number) {
  let fired = false;

  const timer = setTimeout(() => {
    fired = true;
    child.kill("SIGTERM");
  }, ms);

  return { cancel: () => clearTimeout(timer), fired: () => fired };
}

/** Yields every JSON line of stdout; each non-empty line is first appended raw to `logFile`. */
export async function* readJsonLines(
  child: AgentProcess,
  logFile: string | undefined,
): AsyncGenerator<Record<string, unknown>> {
  for await (const line of createInterface({ input: child.stdout })) {
    if (!line.trim()) continue;

    if (logFile) appendFileSync(logFile, `${line}\n`);

    const record = parseJsonLine(line);

    if (record) yield record;
  }
}

export function parseJsonLine(line: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(line) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/** A JSON object field read as a record; anything else reads as an empty one. */
export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

export function errorEvent(error: BatonixError, usage?: AgentUsage): AgentEvent {
  return { type: "error", error, usage };
}

export function timeoutError(timeoutMs: number): BatonixError {
  return new BatonixError("Transient", `timeout ${Math.round(timeoutMs / 60000)} min`, {
    code: "timeout",
  });
}

/** The CLI could not start at all: missing binary or a broken install. */
export function spawnFailure(cliName: string, bin: string, error: Error): BatonixError {
  const notFound = (error as NodeJS.ErrnoException).code === "ENOENT";

  return new BatonixError("Fatal", notFound ? `${cliName} CLI not found (${bin})` : error.message);
}

/** The last lines of the error output, or the exit code when there is none. */
export function lastLines(text: string, exitCode: number | null): string {
  return text.trim().split("\n").slice(-3).join(" ").slice(0, 300) || `exit ${exitCode}`;
}
