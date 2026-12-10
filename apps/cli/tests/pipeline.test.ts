import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FAKE_CLAUDE_BIN } from "@batonix/fake-agent";
import { Command } from "@langchain/langgraph";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * End-to-end runs of the whole graph with @batonix/fake-agent (fake-claude.ts) in
 * place of the claude CLI: real LangGraph, SQLite, git and worktrees, no
 * subscription. The adapter and the pipeline config are read once on import,
 * so the environment is set up before the Batonix modules are loaded.
 */
const root = mkdtempSync(join(tmpdir(), "batonix-e2e-"));
const workspace = join(root, "ws");
const pipeline = join(root, "pipeline.yaml");
const PIPELINE_BRIEF = "Build the smallest thing that works.";

// No transient retries: a crashing fake agent fails the test at once instead of backing off.
// max_tasks and brief: the guards a smoke run (pipelines/smoke.yaml) relies on.
writeFileSync(
  pipeline,
  [
    `workspace: ${workspace}`,
    "defaults: { agent: claude/sonnet, effort: high, transient_retries: 0, max_tasks: 2 }",
    "roles: { architect: { agent: claude/opus, effort: max }, designer: { agent: claude/haiku } }",
    "gates: { prd: false, arch: false, tasks: false }",
    `brief: "${PIPELINE_BRIEF}"`,
  ].join("\n"),
);
process.env.BATONIX_PIPELINE = pipeline;
process.env.BATONIX_CLAUDE_BIN = FAKE_CLAUDE_BIN;

const { drive, inspect } = await import("../src/runner.ts");
const { initProject, readIdea } = await import("@batonix/workspace/project");
const { appendLimitReset, readUsage, totalUsage } = await import("@batonix/workspace/usage");

interface FakeCall {
  role: string;
  cwd: string;
  prompt: string;
  sessionId: string;
  resume: boolean;
  model: string;
  effort: string;
}

let stateDir = "";

beforeEach(() => {
  stateDir = mkdtempSync(join(root, "fake-state-"));
  process.env.FAKE_CLAUDE_STATE = stateDir;
  process.env.FAKE_CLAUDE_SCENARIO = "";
  vi.spyOn(console, "log").mockImplementation(() => {});
});

function newProject(name: string, opts: { discuss?: boolean } = {}) {
  const idea = join(root, `${name}.md`);

  writeFileSync(idea, "# Idea: Greeter\n\nA tool that says hello.\n");

  return initProject(readIdea(idea), { name, workspace, ...opts });
}

function fakeCalls(): FakeCall[] {
  return readFileSync(join(stateDir, "calls.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as FakeCall);
}

function callsOf(role: string, task?: string): FakeCall[] {
  return fakeCalls().filter((call) => call.role === role && (!task || call.cwd.endsWith(task)));
}

async function stateOf(project: ReturnType<typeof newProject>) {
  const { snapshot, interrupt } = await inspect(project);

  return { values: snapshot.values as Record<string, unknown>, interrupt, next: snapshot.next };
}

describe("the whole pipeline with a fake agent", { timeout: 60_000 }, () => {
  it("goes from the idea to two merged tasks", async () => {
    const project = newProject("happy");

    await drive(project, { projectDir: project.dir });

    const { values, next } = await stateOf(project);

    expect(next).toEqual([]);
    expect(values.tasks).toEqual({ "T-001": "done", "T-002": "done" });
    expect(values.currentTask).toBe(null);

    expect(fakeCalls().map((call) => call.role)).toEqual([
      "Business Analyst",
      "Designer",
      "Data Analyst",
      "Architect",
      "Tech Lead",
      "Developer",
      "Reviewer",
      "QA Engineer",
      "Developer",
      "Reviewer",
    ]);

    for (const file of ["batonix.yaml", "src/T-002.txt", "tests/T-002.test.sh"]) {
      expect(existsSync(join(project.dir, file))).toBe(true);
    }

    expect(existsSync(join(project.dir, "docs/reports/review-T-002.md"))).toBe(true);
    expect(existsSync(`${project.dir}.worktrees/T-002`)).toBe(false);
  });

  it("discusses the idea with the Product Strategist before the PRD", async () => {
    const project = newProject("discuss", { discuss: true });

    await drive(project, { projectDir: project.dir });

    const first = await stateOf(project);

    expect(first.interrupt).toMatchObject({
      kind: "discussion",
      stage: "product-strategist",
      artifacts: ["docs/00-idea.md"],
      message: expect.stringContaining("Who is it for?"),
    });
    expect(fakeCalls().map((call) => call.role)).toEqual(["Product Strategist"]);
    expect(existsSync(join(project.dir, "docs/00-idea.md"))).toBe(true);

    await drive(project, new Command({ resume: { action: "reply", message: "For teams" } }));

    const answered = callsOf("Product Strategist")[1];

    expect(answered?.resume).toBe(true);
    expect(answered?.sessionId).toBe(callsOf("Product Strategist")[0]?.sessionId);
    expect(answered?.prompt).toContain("> For teams");
    expect((await stateOf(project)).interrupt).toMatchObject({ kind: "discussion" });

    await drive(project, new Command({ resume: { action: "accept" } }));

    const { values, next } = await stateOf(project);

    expect(next).toEqual([]);
    expect(values.tasks).toEqual({ "T-001": "done", "T-002": "done" });
    expect(values.gates).toMatchObject({ idea: { decision: "approved" } });
    expect(callsOf("Product Strategist")).toHaveLength(2);
    expect(callsOf("Business Analyst")).toHaveLength(1);
    expect(readFileSync(join(project.dir, "docs/00-idea-raw.md"), "utf8")).toContain("Greeter");
  });

  it("takes no answer in the discussion while the budget is used up", async () => {
    process.env.FAKE_CLAUDE_SCENARIO = "product-strategist-over-budget";

    const project = newProject("discuss-budget", { discuss: true });

    await drive(project, { projectDir: project.dir });

    const printed = vi
      .mocked(console.log)
      .mock.calls.map((args) => args.join(" "))
      .join("\n");

    expect((await stateOf(project)).interrupt).toMatchObject({ kind: "discussion" });
    expect(printed).toContain("budget: the Claude 5h limit is 95%");
    expect(printed).toContain("the discussion waits");
    expect(printed).toContain("raise budget.claude_five_hour");
    expect(printed).not.toContain("batonix reply");
  });

  it("runs each role on its model and effort from the pipeline", async () => {
    const project = newProject("efforts");

    await drive(project, { projectDir: project.dir });

    const agentOf = (role: string) => {
      const { model, effort } = callsOf(role)[0] ?? {};

      return { model, effort };
    };

    expect(agentOf("Business Analyst")).toEqual({ model: "sonnet", effort: "high" });
    expect(agentOf("Architect")).toEqual({ model: "opus", effort: "max" });
    // Its own agent and no effort of its own: the default effort is for another model.
    expect(agentOf("Designer")).toEqual({ model: "haiku", effort: "" });
  });

  it("records the usage of every agent run in the ledger", async () => {
    const project = newProject("ledger");

    await drive(project, { projectDir: project.dir });

    const records = readUsage(project);

    expect(records.map((record) => record.stage)).toEqual([
      "business-analyst",
      "designer",
      "data-analyst",
      "architect",
      "tech-lead",
      "T-001/developer",
      "T-001/reviewer",
      "T-002/qa",
      "T-002/developer",
      "T-002/reviewer",
    ]);
    expect(records[0]).toMatchObject({ provider: "claude", mode: "fresh", ok: true, turns: 3 });
    expect(records[0]?.limits?.claude_five_hour?.utilization).toBe(0.1);
    expect(totalUsage(records)).toMatchObject({ runs: 10, costUsd: 2.5, outputTokens: 1000 });
  });

  it("adds the pipeline brief to the prompt of every new session", async () => {
    const project = newProject("brief");

    await drive(project, { projectDir: project.dir });

    const fresh = fakeCalls().filter((call) => !call.resume);

    expect(fresh.length).toBeGreaterThan(0);
    expect(fresh.every((call) => call.prompt.includes(PIPELINE_BRIEF))).toBe(true);
  });

  it("sends the Tech Lead back when it writes more tasks than max_tasks", async () => {
    process.env.FAKE_CLAUDE_SCENARIO = "tech-lead-too-many-tasks";
    const project = newProject("too-many");

    await drive(project, { projectDir: project.dir });

    const { values, next } = await stateOf(project);
    const retry = callsOf("Tech Lead")[1];

    expect(callsOf("Tech Lead")).toHaveLength(2);
    expect(retry?.resume).toBe(true);
    expect(retry?.prompt).toContain("3 task files, at most 2 allowed");
    expect(next).toEqual([]);
    expect(values.tasks).toEqual({ "T-001": "done", "T-002": "done" });
  });

  it("pauses before the next stage when the 5-hour window is past the budget", async () => {
    process.env.FAKE_CLAUDE_SCENARIO = "business-analyst-over-budget";

    const project = newProject("budget");

    await drive(project, { projectDir: project.dir });

    const { interrupt } = await stateOf(project);

    expect(interrupt).toMatchObject({ kind: "rate_limit", stage: "designer" });
    expect(String((interrupt as { message: string }).message)).toContain(
      "budget: the Claude 5h limit is 95%",
    );
    expect(callsOf("Designer")).toHaveLength(0);
  });

  it("goes on after a budget pause once the human says the limit was reset", async () => {
    process.env.FAKE_CLAUDE_SCENARIO = "business-analyst-over-budget";

    const project = newProject("budget-reset");

    await drive(project, { projectDir: project.dir });
    await drive(project, new Command({ resume: { action: "continue" } }));

    expect((await stateOf(project)).interrupt).toMatchObject({ kind: "rate_limit" });
    expect(callsOf("Designer")).toHaveLength(0);

    appendLimitReset(project, "claude_five_hour");
    await drive(project, new Command({ resume: { action: "continue" } }));

    expect((await stateOf(project)).next).toEqual([]);
    expect(callsOf("Designer")).toHaveLength(1);
  });

  it("sends the task back to the same developer session when the reviewer asks for changes", async () => {
    process.env.FAKE_CLAUDE_SCENARIO = "review-changes";

    const project = newProject("review");

    await drive(project, { projectDir: project.dir });

    const [first, second] = callsOf("Developer", "T-001");

    expect(callsOf("Developer", "T-001")).toHaveLength(2);
    expect(second?.resume).toBe(true);
    expect(second?.sessionId).toBe(first?.sessionId);
    expect(second?.prompt).toContain("say hello more politely");
    expect((await stateOf(project)).values.tasks).toEqual({ "T-001": "done", "T-002": "done" });
  });

  it("retries the developer with the failed test output", async () => {
    process.env.FAKE_CLAUDE_SCENARIO = "developer-incomplete";

    const project = newProject("incomplete");

    await drive(project, { projectDir: project.dir });

    const [, retry] = callsOf("Developer", "T-002");

    expect(retry?.resume).toBe(true);
    expect(retry?.prompt).toContain("Automatic validation");
    expect(retry?.prompt).toContain("`test`");
    expect((await stateOf(project)).values.tasks).toEqual({ "T-001": "done", "T-002": "done" });
  });

  it("pauses on a subscription limit and continues after resume", async () => {
    process.env.FAKE_CLAUDE_SCENARIO = "architect-rate-limit";

    const project = newProject("limit");

    await drive(project, { projectDir: project.dir });

    const paused = await stateOf(project);

    expect(paused.interrupt).toMatchObject({ kind: "rate_limit", stage: "architect" });

    await drive(project, new Command({ resume: { action: "continue" } }));

    expect((await stateOf(project)).values.tasks).toEqual({ "T-001": "done", "T-002": "done" });
    expect(callsOf("Architect")).toHaveLength(2);
  });

  it("pauses with a hint, not a reset time, when usage credits run out", async () => {
    process.env.FAKE_CLAUDE_SCENARIO = "designer-credits";

    const project = newProject("credits");

    await drive(project, { projectDir: project.dir });

    const { interrupt } = await stateOf(project);

    expect(interrupt).toMatchObject({
      kind: "rate_limit",
      stage: "designer",
      message: "claude: usage credits needed",
      hint: "add usage credits or pick a model your plan covers",
    });
    expect(callsOf("Designer")).toHaveLength(1);
  });
});
