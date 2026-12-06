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

  return missingTemplateSections(text, readFileSync(templatePath, "utf8"));
}

/** Every `## ` heading of the template must be in the text, with content under it. */
export function missingTemplateSections(text: string, template: string): string[] {
  const sections = splitSections(text);

  return headings(template).flatMap((heading) => sectionProblems(heading, sections));
}

/** The text under a `## ` heading, without template hints; undefined when there is no such heading. */
export function sectionText(markdown: string, heading: string): string | undefined {
  const body = splitSections(markdown).get(normalize(heading));

  return body === undefined ? undefined : withoutHints(body).trim();
}

function sectionProblems(heading: string, sections: Map<string, string>): string[] {
  const body = sections.get(normalize(heading));

  if (body === undefined) return [`missing required section "## ${heading}"`];
  if (!withoutHints(body).trim()) {
    return [`section "## ${heading}" is empty (template hints alone do not count)`];
  }

  return [];
}

function withoutHints(markdown: string): string {
  return markdown.replace(/<!--[\s\S]*?-->/g, "");
}

const HEADING = /^## +(.+?)\s*$/;

function headings(markdown: string): string[] {
  return markdown.split("\n").flatMap((line) => headingOf(line) ?? []);
}

function headingOf(line: string): string | undefined {
  return line.match(HEADING)?.[1];
}

function normalize(heading: string): string {
  return heading.toLowerCase().replace(/\s+/g, " ").trim();
}

/** Normalized heading → the text under it, up to the next `## ` heading. */
function splitSections(markdown: string): Map<string, string> {
  const sections = new Map<string, string[]>();
  let current: string[] | undefined;

  for (const line of markdown.split("\n")) {
    const heading = headingOf(line);

    if (heading === undefined) {
      current?.push(line);
      continue;
    }

    current = [];
    sections.set(normalize(heading), current);
  }

  return new Map([...sections].map(([heading, lines]) => [heading, lines.join("\n")]));
}
