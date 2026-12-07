import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTask } from "@batonix/core/agent";
import { loadPipelineConfig } from "@batonix/core/config";
import { describe, expect, it } from "vitest";
import {
  AGY_FAILURE_PATTERNS,
  AntigravityAdapter,
  AntigravityStream,
  groupModelsByEffort,
  permissionRules,
  promptText,
} from "../src/antigravity/antigravity.ts";
import { parseModels, parseQuota } from "../src/antigravity/antigravity-account.ts";
import { type CliFailure, classifyCliFailure } from "../src/cli-adapter.ts";

const classifyAntigravityFailure = (failure: CliFailure) =>
  classifyCliFailure("agy", AGY_FAILURE_PATTERNS, failure);

const CONVERSATION = "abdbe197-6068-4e51-84b6-ae440a0c0cf8";

const step = (fields: Record<string, unknown>) => ({
  event: "step_update",
  step_update: { conversation_id: CONVERSATION, ...fields },
});

/** A real `agy --print --output-format stream-json` run (paths shortened, tool list cut). */
const REAL_RUN = [
  {
    event: "init",
    conversation_id: CONVERSATION,
    init: {
      model: "gemini-4-neon-low",
      cwd: "/work",
      tools: ["read_file", "run_command"],
      permission_mode: "request-review",
    },
  },
  step({ step_index: 0, state: "DONE", step_type: "user_input" }),
  step({
    step_index: 2,
    state: "ACTIVE",
    step_type: "tool",
    tool_name: "read_file",
    tool_info: { name: "read_file", parameters: { Path: "/work/note.txt" } },
  }),
  step({
    step_index: 2,
    state: "DONE",
    step_type: "tool",
    tool_name: "read_file",
    duration_seconds: 0.45,
    tool_info: {
      name: "read_file",
      parameters: { Path: "/work/note.txt" },
      output: "1 lines, 20 bytes",
    },
  }),
  step({
    step_index: 4,
    state: "ERROR",
    step_type: "tool",
    tool_name: "run_command",
    tool_info: {
      name: "run_command",
      parameters: { CommandLine: "ls" },
      error: { type: "TOOL_ERROR", message: "Permission denied for command(ls)." },
    },
  }),
  step({ step_index: 7, state: "ACTIVE", step_type: "agent_response", text_delta: "ban" }),
  step({ step_index: 7, state: "ACTIVE", step_type: "agent_response", text_delta: "ana" }),
  step({
    step_index: 7,
    state: "DONE",
    step_type: "agent_response",
    text_delta: "\n",
    usage: { input_tokens: 2176, output_tokens: 42 },
  }),
  {
    event: "result",
    result: {
      conversation_id: CONVERSATION,
      status: "SUCCESS",
      response: "banana\n",
      duration_seconds: 12.401567,
      num_turns: 1,
      usage: {
        input_tokens: 16749,
        output_tokens: 411,
        thinking_tokens: 254,
        cache_read_tokens: 24792,
        total_tokens: 17160,
      },
    },
  },
];

const task = (fields: Partial<AgentTask> = {}): AgentTask => ({
  role: "developer",
  cwd: "/work",
  prompt: "Implement T-001.",
  systemPrompt: "# Developer\nYou write code.",
  timeoutMs: 60_000,
  sessionId: "s-1",
  resume: false,
  ...fields,
});

describe("AntigravityStream", () => {
  it("turns a real run into session, tool and text events", () => {
    const stream = new AntigravityStream();
    const events = REAL_RUN.flatMap((record) => stream.read(record));

    expect(events).toEqual([
      { type: "session", sessionId: CONVERSATION, model: "gemini-4-neon-low" },
      { type: "tool", name: "read_file", detail: "/work/note.txt" },
      { type: "tool", name: "run_command", detail: "ls" },
      { type: "text", text: "banana\n" },
    ]);
  });

  it("reports this run's tokens under the init model, thinking as output", () => {
    const stream = new AntigravityStream();

    for (const record of REAL_RUN) stream.read(record);

    const limits = { antigravity_gemini_five_hour: { utilization: 0.1, resetsAt: 1796476200 } };

    expect(stream.result(limits)?.usage).toEqual({
      models: {
        "gemini-4-neon-low": {
          inputTokens: 16749,
          outputTokens: 665,
          cacheReadTokens: 24792,
          cacheWriteTokens: 0,
          costUsd: 0,
        },
      },
      turns: 1,
      durationMs: 12402,
      limits,
    });
  });

  it("falls back to the task's model when init names none", () => {
    const stream = new AntigravityStream("gemini-4-neon-high");

    for (const record of REAL_RUN.slice(1)) stream.read(record);

    expect(Object.keys(stream.result()?.usage?.models ?? {})).toEqual(["gemini-4-neon-high"]);
  });

  it("reports an early end as a failure with its reason", () => {
    const stream = new AntigravityStream();

    stream.read({
      event: "result",
      result: { status: "SUCCESS", finished_reason: "print_timeout" },
    });

    expect(stream.result()).toMatchObject({ ok: false, text: "print_timeout: SUCCESS" });
  });

  it("knows no result without a result event", () => {
    expect(new AntigravityStream().result()).toBeUndefined();
  });
});

describe("AntigravityAdapter.readLog", () => {
  it("replays a log, ending with the run's result", () => {
    const lines = REAL_RUN.map((record) => JSON.stringify(record));
    const events = new AntigravityAdapter("agy").readLog(["not json", ...lines]);

    expect(events.map((event) => event.type)).toEqual(["session", "tool", "tool", "text", "done"]);
    expect(events.at(-1)).toMatchObject({ type: "done", summary: "banana\n" });
  });

  it("ignores lines in Claude's format", () => {
    const claudeLine = JSON.stringify({ type: "system", subtype: "init", session_id: "x" });

    expect(new AntigravityAdapter("agy").readLog([claudeLine])).toEqual([]);
  });
});

describe("parseQuota", () => {
  const bucket = (id: string, window: string, remaining: number, resetTime: string) => ({
    id,
    window,
    remaining_fraction: remaining,
    reset_time: resetTime,
  });

  /** The shape of a real `agy usage --json`. */
  const usage = (...buckets: ReturnType<typeof bucket>[][]) => ({
    command: {
      name: "usage",
      data: { groups: buckets.map((groupBuckets) => ({ buckets: groupBuckets })) },
    },
  });

  const REAL_QUOTA = usage(
    [
      bucket("gemini-weekly", "weekly", 0.9, "2026-12-13T19:54:12Z"),
      bucket("gemini-5h", "5h", 0.25, "2026-12-07T00:54:12Z"),
    ],
    [
      bucket("3p-weekly", "weekly", 1, "1970-01-01T00:00:00Z"),
      bucket("3p-5h", "5h", 1, "1970-01-01T00:00:00Z"),
    ],
  );

  it("names the windows by group and period, turning the remaining share into utilization", () => {
    const windows = parseQuota(REAL_QUOTA);

    expect(windows).toEqual({
      antigravity_gemini_seven_day: { utilization: expect.closeTo(0.1), resetsAt: 1797191652 },
      antigravity_gemini_five_hour: { utilization: 0.75, resetsAt: 1796604852 },
      antigravity_other_seven_day: { utilization: 0, resetsAt: undefined },
      antigravity_other_five_hour: { utilization: 0, resetsAt: undefined },
    });
  });

  it("has a budget threshold in the default pipeline for every window", () => {
    const budget = loadPipelineConfig().budget;

    for (const window of Object.keys(parseQuota(REAL_QUOTA) ?? {})) {
      expect(budget, window).toHaveProperty([window]);
    }
  });

  it("keeps the id of a bucket it does not know", () => {
    const windows = parseQuota(usage([bucket("veo-daily", "daily", 0.5, "2026-12-07T00:00:00Z")]));

    expect(Object.keys(windows ?? {})).toEqual(["antigravity_veo_daily"]);
  });

  it("is unknown for output without quota groups", () => {
    expect(parseQuota({ status: "ERROR" })).toBeUndefined();
  });
});

describe("classifyAntigravityFailure", () => {
  const base = { stderr: "", exitCode: 3 };

  it("usage limit → RateLimit, reset at the exhausted window", () => {
    const resetsAt = Math.round(Date.now() / 1000) + 3600;
    const error = classifyAntigravityFailure({
      ...base,
      resultText: "error: 5-hour usage limit reached",
      limits: {
        antigravity_gemini_five_hour: { utilization: 1, resetsAt },
        antigravity_gemini_seven_day: { utilization: 0.4, resetsAt: resetsAt + 9999 },
      },
    });

    expect(error.kind).toBe("RateLimit");
    expect(error.resetsAt).toBe(resetsAt);
  });

  it("RESOURCE_EXHAUSTED on stderr → RateLimit", () => {
    const stderr = 'AGY_ERROR: {"short_error":"RESOURCE_EXHAUSTED","code":429}';

    expect(classifyAntigravityFailure({ ...base, stderr }).kind).toBe("RateLimit");
  });

  it("login problems → AuthExpired with hint", () => {
    const error = classifyAntigravityFailure({
      ...base,
      stderr: "Print mode: not logged in and no controlling terminal",
      loginHint: "run agy",
    });

    expect(error.kind).toBe("AuthExpired");
    expect(error.hint).toBe("run agy");
  });

  it("unknown conversation → Transient(session_not_found)", () => {
    const error = classifyAntigravityFailure({
      ...base,
      stderr: 'error: conversation "s-1" not found',
    });

    expect(error.kind).toBe("Transient");
    expect(error.code).toBe("session_not_found");
  });

  it("bad flags or model → Fatal", () => {
    const stderr = 'error: invalid model selection (--model "opus"): model opus is not recognized';

    expect(classifyAntigravityFailure({ ...base, stderr }).kind).toBe("Fatal");
  });

  it("anything else → Transient", () => {
    const error = classifyAntigravityFailure({ ...base, stderr: "stream dropped" });

    expect(error.kind).toBe("Transient");
    expect(error.message).toBe("stream dropped");
  });
});

describe("permissionRules", () => {
  it("lets a role without Bash write but run no commands", () => {
    expect(
      permissionRules(task({ allowedTools: ["Read", "Write", "Edit", "Glob", "Grep"] })),
    ).toEqual({ allow: [], deny: ["command(*)", "read_url(*)"] });
  });

  it("allows every command for plain Bash", () => {
    expect(permissionRules(task({ allowedTools: ["Read", "Write", "Bash"] }))).toEqual({
      allow: ["command(*)"],
      deny: ["read_url(*)"],
    });
  });

  it("turns Bash patterns into command prefix rules and denies writing without Write", () => {
    const rules = permissionRules(
      task({ allowedTools: ["Read", "Bash(git diff:*)", "Bash(npm test)", "Bash(git log *)"] }),
    );

    expect(rules).toEqual({
      allow: ["command(git diff)", "command(npm test)", "command(git log)"],
      deny: ["write_file(*)", "read_url(*)"],
    });
  });

  it("lets the agent read the extra folders", () => {
    const rules = permissionRules(
      task({ allowedTools: ["Read"], readableDirs: ["/repo/.batonix"] }),
    );

    expect(rules.allow).toEqual(["read_file(/repo/.batonix)"]);
  });

  it("sets no limits for an empty tool list", () => {
    expect(permissionRules(task())).toEqual({ allow: [], deny: [] });
  });
});

describe("promptText", () => {
  it("starts a new conversation with the role instructions", () => {
    expect(promptText(task())).toBe("# Developer\nYou write code.\n\n---\n\nImplement T-001.");
  });

  it("sends only the prompt when resuming", () => {
    expect(promptText(task({ resume: true }))).toBe("Implement T-001.");
  });
});

describe("AntigravityAdapter.buildArgs", () => {
  const adapter = new AntigravityAdapter("agy");

  it("runs headless with stream-json, permission rules and the model", () => {
    const args = adapter.buildArgs(task({ model: "gemini-4-neon-high", allowedTools: ["Bash"] }));

    expect(args.slice(0, 2)).toEqual(["--print", promptText(task())]);
    expect(args).toContain("--disable-slash-commands");
    expect(
      args.slice(args.indexOf("--output-format"), args.indexOf("--output-format") + 2),
    ).toEqual(["--output-format", "stream-json"]);
    expect(args.slice(args.indexOf("--mode"), args.indexOf("--mode") + 2)).toEqual([
      "--mode",
      "accept-edits",
    ]);
    expect(JSON.parse(args[args.indexOf("--settings") + 1] ?? "")).toEqual({
      permissions: { allow: ["command(*)"], deny: ["write_file(*)", "read_url(*)"] },
    });
    expect(args.slice(-2)).toEqual(["--model", "gemini-4-neon-high"]);
  });

  it("passes an effort with --effort", () => {
    const args = adapter.buildArgs(task({ model: "gemini-pro-orchestrator", effort: "high" }));

    expect(args.slice(args.indexOf("--effort"), args.indexOf("--effort") + 2)).toEqual([
      "--effort",
      "high",
    ]);
    expect(adapter.buildArgs(task())).not.toContain("--effort");
  });

  it("starts a new conversation without an id", () => {
    expect(adapter.buildArgs(task())).not.toContain("--conversation");
  });

  it("resumes the conversation agy reported", () => {
    const args = adapter.buildArgs(task({ resume: true, sessionId: CONVERSATION }));

    expect(args.slice(-2)).toEqual(["--conversation", CONVERSATION]);
    expect(args[1]).toBe("Implement T-001.");
  });
});

describe("parseModels", () => {
  it("takes the id column of `agy models`", () => {
    const stdout =
      "gemini-4-neon-high\tGemini 4 Neon (High)\nclaude-opus-5-5-low\tClaude Opus 5.5 (Low)\n";

    expect(parseModels(stdout)).toEqual(["gemini-4-neon-high", "claude-opus-5-5-low"]);
  });

  it("skips lines that are not a model", () => {
    expect(parseModels("Fetching available models...\n\n")).toEqual([]);
  });
});

describe("AntigravityAdapter.listModels", () => {
  const QUOTA = JSON.stringify({
    command: {
      data: { groups: [{ buckets: [{ id: "gemini-5h", window: "5h", remaining_fraction: 1 }] }] },
    },
  });

  /** A stand-in `agy`: `models` always answers; `usage` only when signed in. */
  const fakeAgy = (signedIn: boolean) => {
    const bin = join(mkdtempSync(join(tmpdir(), "fake-agy-")), "agy");
    const usage = signedIn
      ? `echo '${QUOTA}'`
      : 'echo "Please sign in to view account usage." >&2; exit 1';

    writeFileSync(
      bin,
      [
        "#!/bin/sh",
        `if [ "$1" = usage ]; then ${usage}; exit 0; fi`,
        `printf 'gemini-4-neon-high\\tGemini 4 Neon (High)\\n'`,
      ].join("\n"),
    );
    chmodSync(bin, 0o755);

    return bin;
  };

  it("lists the models when agy is signed in", async () => {
    await expect(new AntigravityAdapter(fakeAgy(true)).listModels()).resolves.toEqual([
      "gemini-4-neon-high",
    ]);
  });

  it("says agy is not signed in, with the login hint, instead of listing", async () => {
    const adapter = new AntigravityAdapter(fakeAgy(false));

    await expect(adapter.listModels()).rejects.toMatchObject({
      kind: "AuthExpired",
      message: "agy is not signed in",
      hint: adapter.loginHint,
    });
  });

  it("says agy is missing when there is no binary", async () => {
    const adapter = new AntigravityAdapter("/nonexistent/agy");

    await expect(adapter.listModels()).rejects.toMatchObject({
      message: "agy CLI not found (/nonexistent/agy)",
    });
  });
});

describe("groupModelsByEffort", () => {
  const efforts = ["low", "medium", "high", "xhigh", "max"];
  const options = groupModelsByEffort(
    [
      "gemini-4-neon-high",
      "gemini-4-neon-xhigh",
      "gemini-4-neon-medium",
      "gemini-4-neon-low",
      "gemini-pro-orchestrator-neon",
      "claude-opus-5-5-low",
      "claude-opus-5-5-high",
    ],
    efforts,
  );

  it("makes one option per model, with the efforts its ids carry, in effort order", () => {
    expect(
      options.map(({ label, efforts, effortRequired }) => ({ label, efforts, effortRequired })),
    ).toEqual([
      { label: "gemini-4-neon", efforts: ["low", "medium", "high", "xhigh"], effortRequired: true },
      { label: "gemini-pro-orchestrator-neon", efforts: [], effortRequired: false },
      { label: "claude-opus-5-5", efforts: ["low", "high"], effortRequired: true },
    ]);
  });

  it("puts the chosen effort into the model id instead of a flag", () => {
    expect(options[0]?.choose("xhigh")).toEqual({ model: "gemini-4-neon-xhigh" });
    expect(options[1]?.choose()).toEqual({ model: "gemini-pro-orchestrator-neon" });
  });
});
