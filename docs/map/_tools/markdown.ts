// Small markdown helpers shared by links.ts and index.ts. Node built-ins only.

import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const REPO_ROOT = resolve(import.meta.dirname, "../../..");

export interface MarkdownFile {
  front: string;
  body: string;
}

export function readMarkdown(path: string): MarkdownFile {
  const text = readFileSync(path, "utf8").replace(/^﻿/, "");

  if (!text.startsWith("---")) {
    return { front: "", body: text };
  }

  const end = text.indexOf("\n---", 3);

  if (end === -1) {
    return { front: "", body: text };
  }

  return { front: text.slice(3, end), body: text.slice(end + 4) };
}

/** One scalar frontmatter field, without quotes or a trailing YAML comment. */
export function frontField(front: string, name: string): string {
  const match = new RegExp(`^${name}:[ \\t]*(.*)$`, "m").exec(front);
  const raw = match?.[1]?.trim() ?? "";
  const quoted = /^(["'])(.*)\1$/.exec(raw);

  if (quoted) {
    return quoted[2] ?? "";
  }

  return raw.split(/\s+#/)[0] ?? "";
}

/** The body's lines outside fenced code blocks. */
export function linesOutsideFences(body: string): string[] {
  const lines: string[] = [];
  let fence: string | undefined;

  for (const line of body.split("\n")) {
    const mark = /^\s*(```|~~~)/.exec(line)?.[1];

    if (mark) {
      fence = fence === mark ? undefined : (fence ?? mark);
      continue;
    }

    if (fence === undefined) {
      lines.push(line);
    }
  }

  return lines;
}

export function firstHeading(body: string): string | undefined {
  return /^# (.+)$/m.exec(body)?.[1]?.trim();
}

/** Every .md file under a folder, skipping dot-folders, node_modules and _templates. */
export function markdownFilesUnder(folder: string): string[] {
  const entries = readdirSync(folder, { withFileTypes: true, recursive: true });

  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !isSkipped(path.slice(folder.length)))
    .sort();
}

function isSkipped(relativePath: string): boolean {
  const folders = relativePath.split(/[\\/]/).slice(0, -1);

  return folders.some((name) => name.startsWith(".") || SKIPPED_FOLDERS.has(name));
}

const SKIPPED_FOLDERS = new Set(["node_modules", "_templates"]);
