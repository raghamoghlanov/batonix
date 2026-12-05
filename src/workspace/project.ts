import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { FACTORY_ROOT, workspaceDir } from "../config.ts";
import { FactoryError } from "../orchestrator/errors.ts";
import { commitAll, git } from "./git.ts";

/**
 * A product repo: one per idea, created by the factory. Agents work here;
 * all artifacts (docs/, src/, tests/) and the factory's own state (.factory/) live here.
 */
export interface Project {
  slug: string;
  dir: string;
  factoryDir: string;
  dbPath: string;
  threadId: string;
}

export function projectAt(dir: string): Project {
  const abs = resolve(dir);
  const slug = basename(abs);
  const factoryDir = join(abs, ".factory");

  return { slug, dir: abs, factoryDir, dbPath: join(factoryDir, "checkpoints.db"), threadId: slug };
}

/** Accepts a path, a slug inside the workspace, or nothing (current directory). */
export function resolveProject(arg?: string): Project {
  if (!arg) return projectInCurrentDirOrOnlyOne();

  const dir = [resolve(arg), join(workspaceDir(), arg)].find(isProjectDir);

  if (dir) return projectAt(dir);

  throw new FactoryError(
    "Fatal",
    `project "${arg}" not found (neither a path nor a name in ${workspaceDir()})`,
  );
}

function projectInCurrentDirOrOnlyOne(): Project {
  if (isProjectDir(process.cwd())) return projectAt(process.cwd());

  const projects = projectsInWorkspace();

  if (projects.length === 1 && projects[0]) return projectAt(projects[0]);

  throw new FactoryError(
    "Fatal",
    projects.length
      ? `specify a project: ${projects.map((p) => basename(p)).join(", ")}`
      : "project not found: run `factory run <idea.md>`",
  );
}

function projectsInWorkspace(): string[] {
  const ws = workspaceDir();

  if (!existsSync(ws)) return [];

  return readdirSync(ws)
    .map((name) => join(ws, name))
    .filter(isProjectDir);
}

/** Every product repo in the workspace, sorted by name. */
export function listProjects(): Project[] {
  return projectsInWorkspace().sort().map(projectAt);
}

function isProjectDir(dir: string): boolean {
  return existsSync(join(dir, ".factory"));
}

export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || `project-${new Date().toISOString().slice(0, 10)}`
  );
}

export function initProject(
  ideaPath: string,
  opts: { name?: string; workspace?: string },
): Project {
  const idea = resolve(ideaPath);

  if (!existsSync(idea)) throw new FactoryError("Fatal", `idea file not found: ${idea}`);

  const slug = slugify(opts.name ?? basename(idea, extname(idea)));
  const project = projectAt(join(workspaceDir(opts.workspace), slug));

  assertNoProjectYet(project);
  createFolders(project);
  writeIdeaAndRules(project, idea);
  copyArtifactTemplates(project);

  commitAll(project.dir, "factory: idea and project rules", {
    name: "factory",
    email: "factory@factory.local",
  });

  return project;
}

function assertNoProjectYet(project: Project): void {
  if (!isProjectDir(project.dir)) return;

  throw new FactoryError(
    "Fatal",
    `project ${project.dir} already exists. Continue: factory resume ${project.slug}. New one: --name <another-name>`,
  );
}

function createFolders(project: Project): void {
  mkdirSync(join(project.dir, "docs"), { recursive: true });
  mkdirSync(join(project.factoryDir, "runs"), { recursive: true });
  mkdirSync(join(project.factoryDir, "templates"), { recursive: true });

  if (!existsSync(join(project.dir, ".git"))) git(project.dir, ["init", "-q", "-b", "main"]);
}

/** Layer 1: shared rules every agent reads automatically (CLAUDE.md links to AGENTS.md). */
function writeIdeaAndRules(project: Project, idea: string): void {
  writeFileSync(join(project.dir, "docs", "00-idea.md"), readFileSync(idea, "utf8"));
  copyFileSync(join(FACTORY_ROOT, "templates", "AGENTS.md"), join(project.dir, "AGENTS.md"));
  symlinkSync("AGENTS.md", join(project.dir, "CLAUDE.md"));
  writeFileSync(join(project.dir, ".gitignore"), ".factory/\nnode_modules/\n.DS_Store\n");
}

/** Layer 3: artifact templates, readable by agents but kept out of the product history. */
function copyArtifactTemplates(project: Project): void {
  const templates = readdirSync(join(FACTORY_ROOT, "templates")).filter((f) => f !== "AGENTS.md");

  for (const file of templates) {
    copyFileSync(
      join(FACTORY_ROOT, "templates", file),
      join(project.factoryDir, "templates", file),
    );
  }
}
