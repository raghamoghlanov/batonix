import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parse as parseYamlString } from "yaml";
import { z } from "zod";
import { splitFrontmatter } from "./frontmatter.ts";
import { missingTemplateSections } from "./validate.ts";

/**
 * Tasks are the Tech Lead's output: one markdown file per task in docs/tasks/,
 * named after its id (T-001.md). The frontmatter holds what the orchestrator
 * needs (id, type, dependencies); the body is the spec a developer works from.
 * Task status lives in the graph state, never in these files.
 */
const TASK_FILE = /^T-\d{3}\.md$/;

/** Where the Tech Lead writes the task files, relative to the product repo. */
export const TASKS_DIR = "docs/tasks";

const TaskFrontmatter = z.object({
  id: z.string().regex(/^T-\d{3}$/),
  title: z.string().min(1),
  type: z.enum(["setup", "feature", "chore"]),
  depends_on: z.array(z.string()).default([]),
  stories: z.array(z.string()).default([]),
});

export interface Task {
  id: string;
  title: string;
  type: "setup" | "feature" | "chore";
  dependsOn: string[];
  stories: string[];
  body: string;
}

/** Names of the task files in a folder, sorted; other files are ignored. */
export function taskFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];

  return readdirSync(dir)
    .filter((name) => TASK_FILE.test(name))
    .sort();
}

/** Parses one task file; returns the task, or the problems that keep it from parsing. */
export function parseTask(fileName: string, raw: string): { task?: Task; problems: string[] } {
  const parts = splitFrontmatter(raw);

  if (!parts) return { problems: [`${fileName}: no YAML frontmatter`] };

  const parsed = TaskFrontmatter.safeParse(parseYaml(parts.frontmatter));

  if (!parsed.success) {
    return { problems: [`${fileName}: invalid frontmatter: ${parsed.error.issues[0]?.message}`] };
  }

  const fm = parsed.data;

  if (`${fm.id}.md` !== basename(fileName)) {
    return { problems: [`${fileName}: file name does not match id ${fm.id}`] };
  }

  const task = {
    id: fm.id,
    title: fm.title,
    type: fm.type,
    dependsOn: fm.depends_on,
    stories: fm.stories,
    body: parts.body,
  };

  return { task, problems: [] };
}

/** Every task in a folder, in id order. Assumes the folder already passed validation. */
export function readTasks(dir: string): Task[] {
  return taskFiles(dir).flatMap((name) => {
    const { task } = parseTask(name, readFileSync(join(dir, name), "utf8"));

    return task ? [task] : [];
  });
}

/** The first task, in id order, that is not done yet and whose dependencies all are. */
export function nextReadyTask(tasks: Task[], done: Record<string, unknown>): Task | undefined {
  return tasks.find((task) => !done[task.id] && task.dependsOn.every((id) => done[id]));
}

/**
 * Deterministic check of the Tech Lead's output folder: at least one task and
 * no more than `maxTasks`, valid frontmatter, every template section filled in,
 * dependencies that exist and form no cycle.
 */
export function validateTaskFolder(
  projectDir: string,
  outputDir: string,
  templatePath?: string,
  maxTasks?: number,
): string[] {
  const dir = join(projectDir, outputDir);
  const files = taskFiles(dir);

  if (files.length === 0) return [`no task files (T-001.md, T-002.md, …) in ${outputDir}`];

  if (maxTasks && files.length > maxTasks) {
    return [
      `${files.length} task files, at most ${maxTasks} allowed: merge them into fewer, larger tasks and delete the rest`,
    ];
  }

  const template =
    templatePath && existsSync(templatePath) ? readFileSync(templatePath, "utf8") : "";
  const checked = files.map((name) => checkTaskFile(dir, name, template));
  const tasks = checked.flatMap((result) => (result.task ? [result.task] : []));

  return [...checked.flatMap((result) => result.problems), ...dependencyProblems(tasks)];
}

function checkTaskFile(dir: string, name: string, template: string) {
  const raw = readFileSync(join(dir, name), "utf8");
  const { task, problems } = parseTask(name, raw);
  const sectionProblems = missingTemplateSections(raw, template).map((p) => `${name}: ${p}`);

  return { task, problems: [...problems, ...sectionProblems] };
}

function dependencyProblems(tasks: Task[]): string[] {
  const cycle = findDependencyCycle(tasks);

  return [
    ...unknownDependencies(tasks),
    ...(cycle ? [`dependency cycle: ${cycle.join(" → ")}`] : []),
  ];
}

function unknownDependencies(tasks: Task[]): string[] {
  const ids = new Set(tasks.map((task) => task.id));

  return tasks.flatMap((task) =>
    task.dependsOn
      .filter((dependency) => !ids.has(dependency))
      .map((dependency) => `${task.id} depends on unknown task ${dependency}`),
  );
}

/** Depth-first search; returns the first cycle found, e.g. [T-002, T-003, T-002]. */
export function findDependencyCycle(tasks: Task[]): string[] | undefined {
  const dependencies = new Map(tasks.map((task) => [task.id, task.dependsOn]));
  const finished = new Set<string>();

  const visit = (id: string, path: string[]): string[] | undefined => {
    if (path.includes(id)) return [...path.slice(path.indexOf(id)), id];
    if (finished.has(id)) return undefined;

    for (const dependency of dependencies.get(id) ?? []) {
      const cycle = visit(dependency, [...path, id]);

      if (cycle) return cycle;
    }

    finished.add(id);

    return undefined;
  };

  for (const id of dependencies.keys()) {
    const cycle = visit(id, []);

    if (cycle) return cycle;
  }

  return undefined;
}

function parseYaml(text: string): unknown {
  try {
    return parseYamlString(text);
  } catch {
    return undefined;
  }
}
