import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Deterministic artifact check: the orchestrator, not the agent, decides
 * whether a stage is done. Every `## ` heading of the template must be present
 * in the output and have some content under it.
 */
export function validateArtifact(
  projectDir: string,
  outputPath: string,
  templatePath?: string,
): string[] {
  const file = join(projectDir, outputPath);

  if (!existsSync(file)) return [`file ${outputPath} was not created`];

  const text = readFileSync(file, "utf8");

  if (text.trim().length < 50) return [`file ${outputPath} is empty or almost empty`];
  if (!templatePath || !existsSync(templatePath)) return [];

  const required = headings(readFileSync(templatePath, "utf8"));
  const sections = splitSections(text);
  const problems: string[] = [];

  for (const heading of required) {
    const body = sections.get(normalize(heading));

    if (body === undefined) problems.push(`missing required section "## ${heading}"`);
    else if (!body.replace(/<!--[\s\S]*?-->/g, "").trim()) {
      problems.push(`section "## ${heading}" is empty (template hints alone do not count)`);
    }
  }

  return problems;
}

function headings(markdown: string): string[] {
  return [...markdown.matchAll(/^## +(.+?)\s*$/gm)].map((m) => m[1] ?? "");
}

function normalize(heading: string): string {
  return heading.toLowerCase().replace(/\s+/g, " ").trim();
}

function splitSections(markdown: string): Map<string, string> {
  const result = new Map<string, string>();
  let current: string | undefined;
  let body: string[] = [];

  for (const line of markdown.split("\n")) {
    const m = line.match(/^## +(.+?)\s*$/);

    if (m) {
      if (current !== undefined) result.set(current, body.join("\n"));

      current = normalize(m[1] ?? "");
      body = [];
    } else if (current !== undefined) {
      body.push(line);
    }
  }

  if (current !== undefined) result.set(current, body.join("\n"));

  return result;
}
