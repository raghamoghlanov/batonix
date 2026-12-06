import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BATONIX_ROOT } from "../src/config.ts";
import {
  findDependencyCycle,
  nextReadyTask,
  parseTask,
  type Task,
  validateTaskFolder,
} from "../src/orchestrator/artifacts/tasks.ts";

const TEMPLATE = join(BATONIX_ROOT, "templates", "task.md");

function taskFile(id: string, dependsOn: string[] = [], body = filledBody()): string {
  return [
    "---",
    `id: ${id}`,
    `title: Task ${id}`,
    "type: feature",
    `depends_on: [${dependsOn.join(", ")}]`,
    "stories: [US-1]",
    "---",
    "",
    `# ${id}`,
    "",
    body,
  ].join("\n");
}

function filledBody(): string {
  return [
    "## Goal\nDo it.",
    "## Scope\nsrc/x.ts",
    "## Acceptance criteria\n- Given a, when b, then c",
    "## Test notes\nUnit test.",
  ].join("\n\n");
}

function projectWithTasks(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "batonix-tasks-"));

  mkdirSync(join(dir, "docs", "tasks"), { recursive: true });

  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, "docs", "tasks", name), content);
  }

  return dir;
}

describe("parseTask", () => {
  it("reads the frontmatter into a task", () => {
    const { task, problems } = parseTask("T-002.md", taskFile("T-002", ["T-001"]));

    expect(problems).toEqual([]);
    expect(task).toMatchObject({ id: "T-002", type: "feature", dependsOn: ["T-001"] });
  });

  it("rejects a file name that does not match the id", () => {
    const { problems } = parseTask("T-003.md", taskFile("T-002"));

    expect(problems[0]).toContain("does not match id T-002");
  });

  it("rejects a file without frontmatter", () => {
    expect(parseTask("T-001.md", "# T-001").problems[0]).toContain("no YAML frontmatter");
  });
});

describe("validateTaskFolder", () => {
  it("accepts valid tasks", () => {
    const dir = projectWithTasks({
      "T-001.md": taskFile("T-001"),
      "T-002.md": taskFile("T-002", ["T-001"]),
    });

    expect(validateTaskFolder(dir, "docs/tasks/", TEMPLATE)).toEqual([]);
  });

  it("reports more tasks than allowed", () => {
    const dir = projectWithTasks({
      "T-001.md": taskFile("T-001"),
      "T-002.md": taskFile("T-002"),
      "T-003.md": taskFile("T-003"),
    });

    expect(validateTaskFolder(dir, "docs/tasks/", TEMPLATE, 2)).toEqual([
      "3 task files, at most 2 allowed: merge them into fewer, larger tasks and delete the rest",
    ]);
    expect(validateTaskFolder(dir, "docs/tasks/", TEMPLATE, 3)).toEqual([]);
  });

  it("reports an empty folder", () => {
    const dir = projectWithTasks({});

    expect(validateTaskFolder(dir, "docs/tasks/", TEMPLATE)[0]).toContain("no task files");
  });

  it("reports missing sections, unknown dependencies and cycles", () => {
    const dir = projectWithTasks({
      "T-001.md": taskFile("T-001", ["T-002"]),
      "T-002.md": taskFile("T-002", ["T-001", "T-009"]),
      "T-003.md": taskFile("T-003", [], "## Goal\nOnly a goal."),
    });

    const problems = validateTaskFolder(dir, "docs/tasks/", TEMPLATE);

    expect(problems).toContain('T-003.md: missing required section "## Scope"');
    expect(problems).toContain("T-002 depends on unknown task T-009");
    expect(problems.some((p) => p.startsWith("dependency cycle: T-001 → T-002 → T-001"))).toBe(
      true,
    );
  });
});

describe("findDependencyCycle", () => {
  const task = (id: string, dependsOn: string[]) => ({
    id,
    title: id,
    type: "feature" as const,
    dependsOn,
    stories: [],
    body: "",
  });

  it("returns undefined for a DAG", () => {
    expect(findDependencyCycle([task("T-001", []), task("T-002", ["T-001"])])).toBeUndefined();
  });

  it("finds a longer cycle", () => {
    const cycle = findDependencyCycle([
      task("T-001", ["T-003"]),
      task("T-002", ["T-001"]),
      task("T-003", ["T-002"]),
    ]);

    expect(cycle).toEqual(["T-001", "T-003", "T-002", "T-001"]);
  });
});

describe("nextReadyTask", () => {
  const task = (id: string, dependsOn: string[] = []): Task => ({
    id,
    title: id,
    type: "feature",
    dependsOn,
    stories: [],
    body: "",
  });

  const tasks = [task("T-001"), task("T-002", ["T-001"]), task("T-003", ["T-001"])];

  it("starts with the task that has no dependencies", () => {
    expect(nextReadyTask(tasks, {})?.id).toBe("T-001");
  });

  it("picks the lowest id whose dependencies are done", () => {
    expect(nextReadyTask(tasks, { "T-001": "done" })?.id).toBe("T-002");
    expect(nextReadyTask(tasks, { "T-001": "done", "T-002": "done" })?.id).toBe("T-003");
  });

  it("returns nothing when every task is done", () => {
    expect(nextReadyTask(tasks, { "T-001": "done", "T-002": "done", "T-003": "done" })).toBe(
      undefined,
    );
  });
});
