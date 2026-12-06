import { join, resolve } from "node:path";

/**
 * The folder that holds roles/, templates/ and pipelines/: one folder up from this code.
 * From the sources (src/index.ts) it is packages/assets; in the published bundle
 * (dist/bin/cli.js) it is dist/, where the build copies the same three folders.
 */
export const ASSETS_ROOT = resolve(import.meta.dirname, "..");

/** One markdown file per role: frontmatter + agent instructions. */
export const ROLES_DIR = join(ASSETS_ROOT, "roles");

/** Artifact templates and the AGENTS.md copied into each product repo. */
export const TEMPLATES_DIR = join(ASSETS_ROOT, "templates");

/** Pipeline settings: workspace folder, limits, gates, per-role overrides. */
export const PIPELINES_DIR = join(ASSETS_ROOT, "pipelines");

export const DEFAULT_PIPELINE = join(PIPELINES_DIR, "default.yaml");
