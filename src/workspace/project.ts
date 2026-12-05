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
  const candidates = arg ? [resolve(arg), join(workspaceDir(), arg)] : [process.cwd()];

  for (const dir of candidates) {
    if (existsSync(join(dir, ".factory"))) return projectAt(dir);
  }

  if (!arg) {
    const ws = workspaceDir();

    const projects = existsSync(ws)
      ? readdirSync(ws).filter((d) => existsSync(join(ws, d, ".factory")))
      : [];

    if (projects.length === 1 && projects[0]) return projectAt(join(ws, projects[0]));

    throw new FactoryError(
      "Fatal",
      projects.length
        ? `specify a project: ${projects.join(", ")}`
        : "project not found: run `factory run <idea.md>`",
    );
  }

  throw new FactoryError(
    "Fatal",
    `project "${arg}" not found (neither a path nor a name in ${workspaceDir()})`,
  );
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
  const dir = join(workspaceDir(opts.workspace), slug);

  if (existsSync(join(dir, ".factory"))) {
    throw new FactoryError(
      "Fatal",
      `project ${dir} already exists. Continue: factory resume ${slug}. New one: --name <another-name>`,
    );
  }

  const project = projectAt(dir);

  mkdirSync(join(dir, "docs"), { recursive: true });
  mkdirSync(join(project.factoryDir, "runs"), { recursive: true });
  mkdirSync(join(project.factoryDir, "templates"), { recursive: true });

  if (!existsSync(join(dir, ".git"))) git(dir, ["init", "-q", "-b", "main"]);

  writeFileSync(join(dir, "docs", "00-idea.md"), readFileSync(idea, "utf8"));
  // Layer 1: shared rules every agent reads automatically.
  copyFileSync(join(FACTORY_ROOT, "templates", "AGENTS.md"), join(dir, "AGENTS.md"));
  symlinkSync("AGENTS.md", join(dir, "CLAUDE.md"));
  writeFileSync(join(dir, ".gitignore"), ".factory/\nnode_modules/\n.DS_Store\n");

  // Layer 3: artifact templates, readable by agents but kept out of the product history.
  for (const file of readdirSync(join(FACTORY_ROOT, "templates"))) {
    if (file !== "AGENTS.md") {
      copyFileSync(
        join(FACTORY_ROOT, "templates", file),
        join(project.factoryDir, "templates", file),
      );
    }
  }

  commitAll(dir, "factory: idea and project rules", {
    name: "factory",
    email: "factory@factory.local",
  });

  return project;
}
