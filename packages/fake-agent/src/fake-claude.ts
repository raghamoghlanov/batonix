#!/usr/bin/env node
/**
 * A stand-in for the `claude` CLI, so the whole graph can be tested without
 * spending a subscription. The adapter starts it instead of claude when
 * BATONIX_CLAUDE_BIN points here.
 *
 * It reads the same arguments claude gets (and answers `--help`), finds the role from the
 * "# Role: …" line of the system prompt, writes a canned result for that role
 * into the working directory and prints stream-json events like claude does.
 *
 * FAKE_CLAUDE_STATE: a folder where it logs every call (calls.jsonl) and keeps
 * counters. FAKE_CLAUDE_SCENARIO: comma-separated misbehaviours, each happening
 * once: review-changes, developer-incomplete, architect-rate-limit,
 * designer-credits (fails as when usage credits run out),
 * business-analyst-over-budget and product-strategist-over-budget (report the 5-hour
 * window 95% used),
 * tech-lead-too-many-tasks (writes three tasks, one more than the e2e pipeline allows).
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

interface Call {
  role: string;
  cwd: string;
  prompt: string;
  sessionId: string;
  resume: boolean;
  model: string;
  effort: string;
}

const DOCUMENTS: Record<string, { output: string; template: string }> = {
  "Product Strategist": { output: "docs/00-idea.md", template: "idea.md" },
  "Business Analyst": { output: "docs/01-prd.md", template: "prd.md" },
  Designer: { output: "docs/02-ux-spec.md", template: "ux-spec.md" },
  "Data Analyst": { output: "docs/03-data-model.md", template: "data-model.md" },
  Architect: { output: "docs/04-architecture.md", template: "architecture.md" },
};

const TASK_ROLES: Record<string, (id: string) => void> = {
  "QA Engineer": writeFailingTest,
  Developer: implement,
  Reviewer: writeReview,
};

/** The final reply of a role that talks to the human; every other role replies "done". */
const REPLIES: Record<string, string> = {
  "Product Strategist": "Drafted the idea.\n1. Who is it for? Default: anyone who greets people.",
};

/** Every run costs the same, so tests can count: 0.25 API-dollars and 100 output tokens. */
const RUN_USAGE = {
  inputTokens: 10,
  outputTokens: 100,
  cacheReadInputTokens: 1000,
  cacheCreationInputTokens: 200,
  costUSD: 0.25,
};

const args = process.argv.slice(2);

if (args.includes("--help")) printHelp();
else actAsClaude(readCall(args));

/** The `--effort` lines of `claude --help`, which `batonix` reads for the effort levels. */
function printHelp(): void {
  console.log(
    [
      "  --effort <level>                      Effort level for the current session",
      "                                        (low, medium, high, xhigh, max)",
      "  --model <model>                       Model for the current session",
    ].join("\n"),
  );
}

function actAsClaude(call: Call): void {
  logCall(call);
  emit({ type: "system", subtype: "init", session_id: call.sessionId, model: "fake" });

  if (!misbehave(call.role)) succeed(call);
}

function succeed(call: Call): void {
  act(call);
  emitLimits(happensOnce(`${call.role}-over-budget`) ? 0.95 : 0.1);
  emit({
    type: "result",
    subtype: "success",
    is_error: false,
    result: REPLIES[call.role] ?? "done",
    session_id: call.sessionId,
    num_turns: 3,
    duration_ms: 1000,
    model_usage_since_last_result: { fake: RUN_USAGE },
  });
}

function emitLimits(fiveHourUsed: number): void {
  const now = Math.floor(Date.now() / 1000);

  emit({
    type: "rate_limit_event",
    rate_limit_info: {
      status: "allowed",
      rateLimitType: "five_hour",
      unifiedWindows: {
        five_hour: { utilization: fiveHourUsed, resetsAt: now + 3600 },
        seven_day: { utilization: 0.2, resetsAt: now + 5 * 86400 },
      },
    },
  });
}

// --- Reading the call -----------------------------------------------------------

function readCall(args: string[]): Call {
  const systemPrompt = valueAfter(args, "--append-system-prompt");
  const resumeId = valueAfter(args, "--resume");

  return {
    role: systemPrompt.match(/^# Role: (.+)$/m)?.[1]?.trim() ?? "unknown",
    cwd: process.cwd(),
    prompt: valueAfter(args, "-p"),
    sessionId: resumeId || valueAfter(args, "--session-id"),
    resume: Boolean(resumeId),
    model: valueAfter(args, "--model"),
    effort: valueAfter(args, "--effort"),
  };
}

function valueAfter(args: string[], flag: string): string {
  const index = args.indexOf(flag);

  return index === -1 ? "" : (args[index + 1] ?? "");
}

// --- Acting as a role -----------------------------------------------------------

function act(call: Call): void {
  actionFor(call)();
}

function actionFor(call: Call): () => void {
  const document = DOCUMENTS[call.role];
  const taskRole = TASK_ROLES[call.role];

  if (document) return () => writeFilledTemplate(document.output, document.template);
  if (call.role === "Tech Lead") return writeTasks;
  if (taskRole) return () => taskRole(taskId(call));

  throw new Error(`fake claude: unknown role "${call.role}"`);
}

/** Task stages run in the task's worktree, named after the task: .../tips.worktrees/T-002. */
function taskId(call: Call): string {
  return basename(call.cwd);
}

function writeFilledTemplate(output: string, template: string): void {
  const text = readFileSync(join(".batonix", "templates", template), "utf8");

  write(output, text.replace(/<!--[\s\S]*?-->/g, "Filled in by the fake agent."));
}

function writeTasks(): void {
  write("docs/tasks/T-001.md", taskFile("T-001", "Set up the project", "setup", []));
  write("docs/tasks/T-002.md", taskFile("T-002", "Add the greeting", "feature", ["T-001"]));

  if (happensOnce("tech-lead-too-many-tasks")) {
    write("docs/tasks/T-003.md", taskFile("T-003", "Add a farewell", "feature", ["T-002"]));

    return;
  }

  rmSync("docs/tasks/T-003.md", { force: true });
}

function taskFile(id: string, title: string, type: string, dependsOn: string[]): string {
  return [
    "---",
    `id: ${id}`,
    `title: ${title}`,
    `type: ${type}`,
    `depends_on: [${dependsOn.join(", ")}]`,
    "stories: []",
    "---",
    "",
    `# ${id}: ${title}`,
    "",
    ...["Goal", "Scope", "Acceptance criteria", "Test notes"].flatMap((section) => [
      `## ${section}`,
      "",
      `${section} of ${id}.`,
      "",
    ]),
  ].join("\n");
}

/** A "test" is a shell script that fails until the developer creates src/<id>.txt. */
function writeFailingTest(id: string): void {
  write(`tests/${id}.test.sh`, `test -f src/${id}.txt\n`);
}

/** "developer-incomplete" hits the first feature task: setup tasks have no tests to fail. */
function implement(id: string): void {
  if (id === "T-001") writeProjectSetup();
  if (id !== "T-001" && happensOnce("developer-incomplete")) return;

  write(`src/${id}.txt`, `${id} implemented\n`);
}

function writeProjectSetup(): void {
  write("batonix.yaml", 'check: "true"\ntest: sh tests/run.sh\n');
  write(
    "tests/run.sh",
    'for t in tests/*.test.sh; do [ -e "$t" ] || continue; sh "$t" || exit 1; done\n',
  );
}

function writeReview(id: string): void {
  const changes = happensOnce("review-changes");

  write(
    `docs/reports/review-${id}.md`,
    [
      "---",
      `verdict: ${changes ? "changes" : "approve"}`,
      "---",
      "",
      `# Review: ${id}`,
      "",
      "## Summary",
      "",
      "Reviewed by the fake agent.",
      "",
      "## Blocking findings",
      "",
      changes ? `- src/${id}.txt: say hello more politely` : "None.",
      "",
      "## Non-blocking findings",
      "",
      "None.",
      "",
      "## Acceptance criteria",
      "",
      "Covered.",
    ].join("\n"),
  );
}

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  emit({
    type: "assistant",
    message: { content: [{ type: "tool_use", name: "Write", input: { file_path: path } }] },
  });
}

// --- Misbehaving on purpose -----------------------------------------------------

/** Fails the run the way a scenario asks; false when none applies. */
function misbehave(role: string): boolean {
  if (happensOnce(`${role}-rate-limit`)) {
    failWithRateLimit();

    return true;
  }

  if (happensOnce(`${role}-credits`)) {
    failWithoutCredits();

    return true;
  }

  return false;
}

function failWithRateLimit(): void {
  emit({
    type: "rate_limit_event",
    rate_limit_info: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) + 3600 },
  });
  emit({ type: "result", subtype: "error", is_error: true, result: "usage limit reached" });
  process.exitCode = 1;
}

function failWithoutCredits(): void {
  emit({
    type: "result",
    subtype: "success",
    is_error: true,
    result: "Credit balance is too low",
    api_error_status: 400,
    api_error_code: "credits_required",
  });
  process.exitCode = 1;
}

/** True the first time a scenario that FAKE_CLAUDE_SCENARIO lists is asked for. */
function happensOnce(scenario: string): boolean {
  const wanted = (process.env.FAKE_CLAUDE_SCENARIO ?? "").split(",");
  const key = scenario.toLowerCase().replaceAll(" ", "-");

  if (!wanted.includes(key)) return false;

  const marker = join(stateDir(), `${key}.done`);

  if (existsSync(marker)) return false;

  writeFileSync(marker, "");

  return true;
}

function logCall(call: Call): void {
  appendFileSync(join(stateDir(), "calls.jsonl"), `${JSON.stringify(call)}\n`);
}

function stateDir(): string {
  const dir = process.env.FAKE_CLAUDE_STATE ?? "/tmp/fake-claude";

  mkdirSync(dir, { recursive: true });

  return dir;
}

function emit(event: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(event)}\n`);
}
