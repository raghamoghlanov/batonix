import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { TEMPLATES_DIR } from "@batonix/assets";
import { workspaceDir } from "@batonix/core/config";
import { BatonixError } from "@batonix/core/errors";
import { commitAll, git } from "./git.ts";

/**
 * A product repo: one per idea, created by Batonix. Agents work here;
 * all artifacts (docs/, src/, tests/) and Batonix's own state (.batonix/) live here.
 */
export interface Project {
  slug: string;
  dir: string;
  batonixDir: string;
  dbPath: string;
  threadId: string;
}

export function projectAt(dir: string): Project {
  const abs = resolve(dir);
  const slug = basename(abs);
  const batonixDir = join(abs, ".batonix");

  return { slug, dir: abs, batonixDir, dbPath: join(batonixDir, "checkpoints.db"), threadId: slug };
}

/** Accepts a path, a slug inside the workspace, or nothing (current directory). */
export function resolveProject(arg?: string): Project {
  if (!arg) return projectInCurrentDirOrOnlyOne();

  const dir = [resolve(arg), join(workspaceDir(), arg)].find(isProjectDir);

  if (dir) return projectAt(dir);

  throw new BatonixError(
    "Fatal",
    `project "${arg}" not found (neither a path nor a name in ${workspaceDir()})`,
  );
}

function projectInCurrentDirOrOnlyOne(): Project {
  if (isProjectDir(process.cwd())) return projectAt(process.cwd());

  const projects = projectsInWorkspace();

  if (projects.length === 1 && projects[0]) return projectAt(projects[0]);

  throw new BatonixError(
    "Fatal",
    projects.length
      ? `specify a project: ${projects.map((p) => basename(p)).join(", ")}`
      : "project not found: run `batonix run <idea.md>`",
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
  return existsSync(join(dir, ".batonix"));
}

/**
 * What deleting a project removes: the product repo (with its .batonix/ state
 * and git history) and the folder of its task worktrees next to it, if any.
 */
export function projectFolders(project: Project): string[] {
  const worktrees = join(dirname(project.dir), `${basename(project.dir)}.worktrees`);

  return [project.dir, worktrees].filter((dir) => existsSync(dir));
}

/** Deletes a project for good; there is no undo. */
export function removeProject(project: Project): string[] {
  if (!isProjectDir(project.dir)) {
    throw new BatonixError("Fatal", `${project.dir} is not a Batonix project (no .batonix/)`);
  }

  const folders = projectFolders(project);

  for (const dir of folders) rmSync(dir, { recursive: true, force: true });

  return folders;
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

/** Where the idea lives in the product repo: the Business Analyst reads it. */
export const IDEA_FILE = "docs/00-idea.md";

/** The human's own words when the idea is discussed first (`batonix run --discuss`). */
export const RAW_IDEA_FILE = "docs/00-idea-raw.md";

/** The idea a project starts from, and the project name it suggests. */
export interface IdeaSource {
  text: string;
  defaultName: string;
}

/**
 * The `<idea>` of `batonix run`: a markdown file, or, when the idea is to be
 * discussed first, also the idea itself as text.
 */
export function readIdea(arg: string, opts: { discuss?: boolean } = {}): IdeaSource {
  const path = resolve(arg);

  if (isFile(path)) {
    return { text: readFileSync(path, "utf8"), defaultName: basename(path, extname(path)) };
  }

  if (!opts.discuss) throw new BatonixError("Fatal", `idea file not found: ${path}`);
  if (!arg.trim()) throw new BatonixError("Fatal", "the idea is empty");

  return { text: `${arg.trim()}\n`, defaultName: firstWords(arg, 5) };
}

function isFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}

function firstWords(text: string, count: number): string {
  return text.trim().split(/\s+/).slice(0, count).join(" ");
}

/**
 * Creates the product repo. With `discuss` the idea goes to RAW_IDEA_FILE and
 * IDEA_FILE is left for the Product Strategist to write; the graph starts with
 * the discussion while IDEA_FILE is missing.
 */
export function initProject(
  idea: IdeaSource,
  opts: { name?: string; workspace?: string; discuss?: boolean },
): Project {
  const slug = slugify(opts.name ?? idea.defaultName);
  const project = projectAt(join(workspaceDir(opts.workspace), slug));

  assertNoProjectYet(project);
  createFolders(project);
  writeIdeaAndRules(project, idea.text, opts.discuss ? RAW_IDEA_FILE : IDEA_FILE);
  copyArtifactTemplates(project);

  commitAll(project.dir, "batonix: idea and project rules", {
    name: "batonix",
    email: "batonix@batonix.local",
  });

  return project;
}

function assertNoProjectYet(project: Project): void {
  if (!isProjectDir(project.dir)) return;

  throw new BatonixError(
    "Fatal",
    `project ${project.dir} already exists. Continue: batonix resume ${project.slug}. New one: --name <another-name>`,
  );
}

function createFolders(project: Project): void {
  mkdirSync(join(project.dir, "docs"), { recursive: true });
  mkdirSync(join(project.batonixDir, "runs"), { recursive: true });
  mkdirSync(join(project.batonixDir, "templates"), { recursive: true });

  if (!existsSync(join(project.dir, ".git"))) git(project.dir, ["init", "-q", "-b", "main"]);
}

/** Layer 1: shared rules every agent reads automatically (CLAUDE.md and GEMINI.md link to AGENTS.md). */
function writeIdeaAndRules(project: Project, idea: string, ideaFile: string): void {
  writeFileSync(join(project.dir, ideaFile), idea);
  copyFileSync(join(TEMPLATES_DIR, "AGENTS.md"), join(project.dir, "AGENTS.md"));
  symlinkSync("AGENTS.md", join(project.dir, "CLAUDE.md"));
  symlinkSync("AGENTS.md", join(project.dir, "GEMINI.md"));
  writeFileSync(join(project.dir, ".gitignore"), ".batonix/\nnode_modules/\n.DS_Store\n");
}

/** Layer 3: artifact templates, readable by agents but kept out of the product history. */
function copyArtifactTemplates(project: Project): void {
  const templates = readdirSync(TEMPLATES_DIR).filter((f) => f !== "AGENTS.md");

  for (const file of templates) {
    copyFileSync(join(TEMPLATES_DIR, file), join(project.batonixDir, "templates", file));
  }
}
