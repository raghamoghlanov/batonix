import { describe, expect, it } from "vitest";
import {
  CLAUDE_FAILURE_PATTERNS,
  ClaudeAdapter,
  ClaudeStream,
  parseClaudeEvent,
} from "../src/claude/claude.ts";
import { type CliFailure, classifyCliFailure } from "../src/cli-adapter.ts";

const classifyClaudeFailure = (failure: CliFailure) =>
  classifyCliFailure("claude", CLAUDE_FAILURE_PATTERNS, failure);

describe("parseClaudeEvent", () => {
  it("maps init to a session event", () => {
    expect(
      parseClaudeEvent({
        type: "system",
        subtype: "init",
        session_id: "s-1",
        model: "claude-opus",
      }),
    ).toEqual([{ type: "session", sessionId: "s-1", model: "claude-opus" }]);
  });

  it("maps tool_use blocks to tool events", () => {
    const events = parseClaudeEvent({
      type: "assistant",
      message: {
        content: [{ type: "tool_use", name: "Write", input: { file_path: "docs/01-prd.md" } }],
      },
    });

    expect(events).toEqual([{ type: "tool", name: "Write", detail: "docs/01-prd.md" }]);
  });

  it("reads status and reset time from rate_limit_event (real shape)", () => {
    const events = parseClaudeEvent({
      type: "rate_limit_event",
      rate_limit_info: {
        status: "allowed",
        resetsAt: 1796476200,
        rateLimitType: "five_hour",
        unifiedWindows: {
          five_hour: { utilization: 0.66, resetsAt: 1796476200, status: "allowed" },
        },
      },
    });

    expect(events).toEqual([
      {
        type: "rate_limit",
        status: "allowed",
        resetsAt: 1796476200,
        utilization: 0.66,
        windows: { five_hour: { utilization: 0.66, resetsAt: 1796476200 } },
      },
    ]);
  });
});

describe("ClaudeStream", () => {
  const modelUsage = (costUSD: number, outputTokens: number) => ({
    "claude-sonnet": {
      inputTokens: 4,
      outputTokens,
      cacheReadInputTokens: 100,
      cacheCreationInputTokens: 50,
      costUSD,
    },
  });

  const rateLimitLine = {
    type: "rate_limit_event",
    rate_limit_info: {
      status: "allowed",
      rateLimitType: "five_hour",
      unifiedWindows: { five_hour: { utilization: 0.57 } },
    },
  };

  it("keeps the result line and the last rate-limit event out of the events", () => {
    const stream = new ClaudeStream();
    const events = [
      rateLimitLine,
      { type: "result", subtype: "success", is_error: false, result: "ok" },
    ].flatMap((record) => stream.read(record));

    expect(events.map((event) => event.type)).toEqual(["rate_limit"]);
    expect(stream.rateLimit?.windows).toEqual({ five_hour: { utilization: 0.57 } });
    expect(stream.result()).toMatchObject({ ok: true, text: "ok" });
  });

  it("takes this run's usage, not the session totals, with the given limit windows", () => {
    const stream = new ClaudeStream();

    stream.read({
      type: "result",
      subtype: "success",
      is_error: false,
      num_turns: 2,
      duration_ms: 7850,
      modelUsage: modelUsage(3.02, 900),
      model_usage_since_last_result: modelUsage(1.43, 716),
    });

    expect(stream.result({ five_hour: { utilization: 0.57 } })?.usage).toEqual({
      models: {
        "claude-sonnet": {
          inputTokens: 4,
          outputTokens: 716,
          cacheReadTokens: 100,
          cacheWriteTokens: 50,
          costUsd: 1.43,
        },
      },
      turns: 2,
      durationMs: 7850,
      limits: { five_hour: { utilization: 0.57 } },
    });
  });

  it("falls back to the session totals when the CLI has no per-run usage", () => {
    const stream = new ClaudeStream();

    stream.read({
      type: "result",
      subtype: "success",
      is_error: false,
      modelUsage: modelUsage(2, 10),
    });

    expect(stream.result()?.usage?.models["claude-sonnet"]?.costUsd).toBe(2);
  });

  it("reports a failed result with its text, or its subtype when there is none", () => {
    const stream = new ClaudeStream();

    stream.read({ type: "result", subtype: "error_max_turns", is_error: true });

    expect(stream.result()).toMatchObject({ ok: false, text: "error_max_turns" });
  });

  it("knows no result without a result line", () => {
    expect(new ClaudeStream().result()).toBeUndefined();
  });
});

describe("classifyClaudeFailure", () => {
  const base = { stderr: "", exitCode: 1 };

  it("rejected rate limit → RateLimit with reset time", () => {
    const err = classifyClaudeFailure({
      ...base,
      rateLimit: { type: "rate_limit", status: "rejected", resetsAt: 1796476200 },
    });

    expect(err.kind).toBe("RateLimit");
    expect(err.resetsAt).toBe(1796476200);
  });

  it("usage limit text → RateLimit", () => {
    expect(classifyClaudeFailure({ ...base, resultText: "Claude usage limit reached" }).kind).toBe(
      "RateLimit",
    );
  });

  it("login problems → AuthExpired with hint", () => {
    const err = classifyClaudeFailure({
      ...base,
      stderr: "Invalid API key · Please run /login",
      loginHint: "run /login",
    });

    expect(err.kind).toBe("AuthExpired");
    expect(err.hint).toBe("run /login");
  });

  it("missing session → Transient(session_not_found)", () => {
    const err = classifyClaudeFailure({
      ...base,
      stderr: "No conversation found with session ID: x",
    });

    expect(err.kind).toBe("Transient");
    expect(err.code).toBe("session_not_found");
  });

  it("bad CLI flags → Fatal", () => {
    expect(classifyClaudeFailure({ ...base, stderr: "error: unknown option '--foo'" }).kind).toBe(
      "Fatal",
    );
  });

  it("anything else → Transient", () => {
    expect(classifyClaudeFailure({ ...base, stderr: "API Error: 529 overloaded" }).kind).toBe(
      "Transient",
    );
  });
});

describe("ClaudeAdapter.buildArgs", () => {
  const task = {
    role: "business-analyst" as const,
    cwd: "/tmp",
    prompt: "do it",
    systemPrompt: "you are BA",
    model: "opus",
    allowedTools: ["Read", "Write"],
    timeoutMs: 1000,
    sessionId: "11111111-1111-4111-8111-111111111111",
  };

  it("creates a new session with a fixed id", () => {
    const args = new ClaudeAdapter().buildArgs({ ...task, resume: false });

    expect(args).toContain("--session-id");
    expect(args).not.toContain("--resume");

    expect(args.slice(args.indexOf("--allowedTools"), args.indexOf("--allowedTools") + 2)).toEqual([
      "--allowedTools",
      "Read,Write",
    ]);
  });

  it("lets the agent read extra folders with --add-dir", () => {
    const args = new ClaudeAdapter().buildArgs({
      ...task,
      readableDirs: ["/p/.batonix/templates"],
      resume: false,
    });

    expect(args.slice(args.indexOf("--add-dir"), args.indexOf("--add-dir") + 2)).toEqual([
      "--add-dir",
      "/p/.batonix/templates",
    ]);
  });

  it("exposes only the role's tools, without permission patterns", () => {
    const args = new ClaudeAdapter().buildArgs({
      ...task,
      allowedTools: ["Read", "Bash(npm test)", "Bash(git status)"],
      resume: false,
    });

    expect(args[args.indexOf("--tools") + 1]).toBe("Read,Bash");
    expect(args[args.indexOf("--allowedTools") + 1]).toBe("Read,Bash(npm test),Bash(git status)");
  });

  it("resumes the same session", () => {
    const args = new ClaudeAdapter().buildArgs({ ...task, resume: true });

    expect(args.slice(-2)).toEqual(["--resume", task.sessionId]);
  });
});

describe("ClaudeAdapter.readLog", () => {
  const adapter = new ClaudeAdapter("claude");

  it("replays session, tool use and the result", () => {
    const lines = [
      JSON.stringify({ type: "system", subtype: "init", session_id: "s-1", model: "opus" }),
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "tool_use", name: "Read", input: { file_path: "a.md" } }] },
      }),
      JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "done" }),
    ];

    expect(adapter.readLog(lines)).toEqual([
      { type: "session", sessionId: "s-1", model: "opus" },
      { type: "tool", name: "Read", detail: "a.md" },
      expect.objectContaining({ type: "done", summary: "done" }),
    ]);
  });

  it("ignores lines in another adapter's format", () => {
    expect(adapter.readLog([JSON.stringify({ event: "init", conversation_id: "c" })])).toEqual([]);
  });
});
