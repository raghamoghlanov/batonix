import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, AgentTask } from "@batonix/core/agent";
import { describe, expect, it } from "vitest";
import {
  type AgentStream,
  CliAdapter,
  type LimitWindows,
  parseEffortLevels,
  type RunResult,
} from "../src/cli-adapter.ts";

/** Lines: {"say": "…"} → a text event; {"end": "ok" | "fail", "text": "…"} → the result. */
class TestStream implements AgentStream {
  private end?: Record<string, unknown>;

  read(record: Record<string, unknown>): AgentEvent[] {
    if (this.isResult(record)) this.end = record;

    return typeof record.say === "string" ? [{ type: "text", text: record.say }] : [];
  }

  isResult(record: Record<string, unknown>): boolean {
    return "end" in record;
  }

  result(limits?: LimitWindows): RunResult | undefined {
    if (!this.end) return undefined;

    return {
      ok: this.end.end === "ok",
      text: String(this.end.text ?? ""),
      usage: { models: {}, turns: 1, limits },
    };
  }
}

class TestAdapter extends CliAdapter {
  readonly id = "codex" as const;
  readonly capabilities = { resume: false };
  readonly loginHint = "log in to test-cli";
  protected readonly cliName = "test-cli";

  protected readonly failurePatterns = {
    rateLimit: /limit reached/,
    login: /not logged in/,
    sessionNotFound: /no such session/,
    badOptions: /unknown flag/,
  };

  buildArgs(task: AgentTask): string[] {
    return [task.prompt];
  }

  async doctor() {
    return [];
  }

  async listModels() {
    return undefined;
  }

  async modelOptions() {
    return [];
  }

  protected newStream(): TestStream {
    return new TestStream();
  }
}

/** A stand-in CLI: a shell script whose body gets the prompt as $1. */
function fakeCli(body: string): string {
  const bin = join(mkdtempSync(join(tmpdir(), "fake-cli-")), "test-cli");

  writeFileSync(bin, `#!/bin/sh\n${body}\n`);
  chmodSync(bin, 0o755);

  return bin;
}

const task = (fields: Partial<AgentTask> = {}): AgentTask => ({
  role: "developer",
  cwd: tmpdir(),
  prompt: "go",
  systemPrompt: "",
  timeoutMs: 10_000,
  sessionId: "s-1",
  resume: false,
  ...fields,
});

async function runEvents(bin: string, fields: Partial<AgentTask> = {}): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];

  for await (const event of new TestAdapter(bin).run(task(fields))) events.push(event);

  return events;
}

describe("CliAdapter.run", () => {
  it("yields the stream's events, then one done with the result's text and usage", async () => {
    const bin = fakeCli(`echo '{"say":"hi"}'; echo 'noise'; echo '{"end":"ok","text":"all done"}'`);

    expect(await runEvents(bin)).toEqual([
      { type: "text", text: "hi" },
      {
        type: "done",
        summary: "all done",
        durationMs: undefined,
        usage: { models: {}, turns: 1, limits: undefined },
      },
    ]);
  });

  it("appends every stdout line raw to the log file", async () => {
    const logFile = join(mkdtempSync(join(tmpdir(), "cli-log-")), "run.jsonl");
    const bin = fakeCli(`echo '{"say":"hi"}'; echo '{"end":"ok"}'`);

    await runEvents(bin, { logFile });

    expect(readFileSync(logFile, "utf8")).toBe('{"say":"hi"}\n{"end":"ok"}\n');
  });

  it("classifies a failed result by its text and stderr", async () => {
    const bin = fakeCli(`echo 'please log in' >&2; echo '{"end":"fail","text":"not logged in"}'`);
    const last = (await runEvents(bin)).at(-1);

    expect(last).toMatchObject({ type: "error", error: { kind: "AuthExpired" } });
    expect(last?.type === "error" && last.error.hint).toBe("log in to test-cli");
  });

  it("treats a successful result with a failing exit code as a failure", async () => {
    const bin = fakeCli(`echo '{"end":"ok","text":"unknown flag --x"}'; exit 2`);

    expect((await runEvents(bin)).at(-1)).toMatchObject({
      type: "error",
      error: { kind: "Fatal" },
    });
  });

  it("fails transiently when the CLI exits without a result", async () => {
    const bin = fakeCli(`echo 'crashed' >&2; exit 1`);

    expect((await runEvents(bin)).at(-1)).toMatchObject({
      type: "error",
      error: { kind: "Transient", message: "crashed" },
    });
  });

  it("kills the CLI on timeout", async () => {
    const bin = fakeCli("exec sleep 5");

    expect((await runEvents(bin, { timeoutMs: 100 })).at(-1)).toMatchObject({
      type: "error",
      error: { kind: "Transient", code: "timeout" },
    });
  });

  it("says the CLI is missing when there is no binary", async () => {
    expect(await runEvents("/nonexistent/test-cli")).toMatchObject([
      {
        type: "error",
        error: { kind: "Fatal", message: "test-cli CLI not found (/nonexistent/test-cli)" },
      },
    ]);
  });
});

describe("CliAdapter.readLog", () => {
  const adapter = new TestAdapter("test-cli");

  it("replays the events and turns each result line into done or error", () => {
    const lines = [
      '{"say":"hi"}',
      "not json",
      '{"end":"ok","text":"one"}',
      '{"end":"fail","text":"two"}',
    ];

    expect(adapter.readLog(lines).map((event) => event.type)).toEqual(["text", "done", "error"]);
  });

  it("yields nothing for lines in another format", () => {
    expect(adapter.readLog(['{"type":"system"}'])).toEqual([]);
  });
});

describe("parseEffortLevels", () => {
  it("reads Claude Code's list, wrapped onto the next line", () => {
    const help = [
      "  --effort <level>                      Effort level for the current session",
      "                                        (low, medium, high, xhigh, max)",
      "  --environment <environment_id>        Create a new cloud session (on demand)",
    ].join("\n");

    expect(parseEffortLevels(help)).toEqual(["low", "medium", "high", "xhigh", "max"]);
  });

  it("reads agy's list", () => {
    const help = [
      "  --effort                        Reasoning effort for the current CLI session (low|medium|high)",
      "  -i                              Short alias for --prompt-interactive",
    ].join("\n");

    expect(parseEffortLevels(help)).toEqual(["low", "medium", "high"]);
  });

  it("gives undefined when the help has no --effort", () => {
    expect(parseEffortLevels("  --model <model>  Model (an alias)")).toBeUndefined();
  });
});
