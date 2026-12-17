// Lists every link in the docs that does not resolve, and exits 1 if there is any.
//
//   node docs/map/_tools/links.ts [PATH ...]
//
// PATH is a .md file or a folder, relative to the repo root; the default is AGENTS.md and docs/.
// Checked, outside fenced code blocks:
//   - relative markdown links [text](path), anchors stripped;
//   - `consumes:` / `produces:` paths and the `entity:` path in a card's frontmatter;
//   - backticked citations of this repo's code: `apps/...` or `packages/...`, with an optional
//     `:line` or `:from-to` that must not pass the end of the file. Not in docs/guides/: their
//     how-to examples name files a reader is yet to create.
// Web links, #anchors, {placeholders}, <placeholders> and globs are not checked.
//
// A path resolves only if git would commit it: a tracked file, a new file git does not ignore,
// or a folder holding one. Build output, node_modules and other ignored leftovers on this
// machine do not count, so the check gives the same answer here as in CI's fresh checkout.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import {
  frontField,
  linesOutsideFences,
  markdownFilesUnder,
  REPO_ROOT,
  readMarkdown,
} from "./markdown.ts";

const DEFAULT_PATHS = ["AGENTS.md", "docs"];
const MARKDOWN_LINK = /\[[^\]]*\]\((<[^>]+>|[^)\s]+)\)/g;
const CITATION = /`((?:apps|packages)\/[^`\s:]+)(?::(\d+)(?:-(\d+))?)?`/g;
const NOT_A_PATH = /[{}<>*?|]|^[a-z]+:|^#/;
const WITHOUT_CITATION_CHECK = ["docs/guides/"];
const REPO_PATHS = committablePaths();

interface Check {
  file: string;
  checked: number;
  broken: string[];
}

function main(): void {
  const paths = process.argv.length > 2 ? process.argv.slice(2) : DEFAULT_PATHS;
  const files = paths.flatMap(filesFor);
  const results = files.map(checkFile);
  const broken = results.flatMap((result) => result.broken);
  const checked = results.reduce((sum, result) => sum + result.checked, 0);

  for (const line of broken) {
    console.log(line);
  }

  console.log(`${files.length} files, ${checked} links checked, ${broken.length} broken`);
  process.exitCode = broken.length > 0 ? 1 : 0;
}

function filesFor(path: string): string[] {
  const absolute = resolve(REPO_ROOT, path);

  if (!existsSync(absolute)) {
    return [];
  }

  return statSync(absolute).isDirectory() ? markdownFilesUnder(absolute) : [absolute];
}

function checkFile(file: string): Check {
  const check: Check = { file, checked: 0, broken: [] };
  const { front, body } = readMarkdown(file);
  const citationsChecked = !WITHOUT_CITATION_CHECK.some((path) => shortName(file).startsWith(path));

  checkFrontmatter(check, front);

  for (const line of linesOutsideFences(body)) {
    checkLinks(check, line);

    if (citationsChecked) {
      checkCitations(check, line);
    }
  }

  return check;
}

function checkFrontmatter(check: Check, front: string): void {
  for (const key of ["consumes", "produces"]) {
    const targets = frontField(front, key).match(/[^\s[\],"']+\.md\b/g) ?? [];

    for (const target of targets) {
      expectPath(check, resolve(dirname(check.file), target), `${key}: ${target}`);
    }
  }

  const entity = frontField(front, "entity");

  if (entity !== "" && !NOT_A_PATH.test(entity)) {
    expectPath(check, resolve(REPO_ROOT, entity), `entity: ${entity}`);
  }
}

function checkLinks(check: Check, line: string): void {
  for (const match of line.matchAll(MARKDOWN_LINK)) {
    const target = (match[1] ?? "").replace(/^<(.*)>$/, "$1");

    if (NOT_A_PATH.test(target)) {
      continue;
    }

    const path = decodeURIComponent(target.split("#")[0] ?? "");

    expectPath(check, resolve(dirname(check.file), path), target);
  }
}

function checkCitations(check: Check, line: string): void {
  for (const match of line.matchAll(CITATION)) {
    const [text, path = "", from, to] = match;

    if (NOT_A_PATH.test(path)) {
      continue;
    }

    const absolute = join(REPO_ROOT, path);

    if (!expectPath(check, absolute, text)) {
      continue;
    }

    const lastLine = Number(to ?? from ?? 0);

    if (lastLine > lineCount(absolute)) {
      check.broken.push(`${shortName(check.file)}: ${text} is past the end of the file`);
    }
  }
}

/** Every file git would commit, and every folder above one, relative to the repo root. */
function committablePaths(): Set<string> {
  const output = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "--deduplicate"],
    { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );

  const paths = new Set<string>();

  for (const file of output.split("\n").filter(Boolean)) {
    const parts = file.split("/");

    for (let depth = 1; depth <= parts.length; depth += 1) {
      paths.add(parts.slice(0, depth).join("/"));
    }
  }

  return paths;
}

function inRepo(path: string): boolean {
  const relativePath = relative(REPO_ROOT, path).split(sep).join("/");

  if (relativePath === "") {
    return true;
  }

  if (relativePath.startsWith("..")) {
    return existsSync(path);
  }

  return REPO_PATHS.has(relativePath);
}

function expectPath(check: Check, path: string, label: string): boolean {
  check.checked += 1;

  if (inRepo(path)) {
    return true;
  }

  check.broken.push(`${shortName(check.file)}: ${label}`);

  return false;
}

function lineCount(path: string): number {
  if (statSync(path).isDirectory()) {
    return 0;
  }

  return readFileSync(path, "utf8").split("\n").length;
}

function shortName(file: string): string {
  return relative(REPO_ROOT, file);
}

main();
