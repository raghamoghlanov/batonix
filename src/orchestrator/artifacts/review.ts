import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYamlString } from "yaml";
import { z } from "zod";
import { splitFrontmatter } from "./frontmatter.ts";
import { sectionText } from "./validate.ts";

/**
 * The reviewer's report (docs/reports/review-T-003.md) starts with a verdict in
 * its frontmatter. "changes" sends the task back to the developer with the
 * "Blocking findings" section as feedback.
 */
const ReviewFrontmatter = z.object({
  verdict: z.enum(["approve", "changes"]),
});

export interface Review {
  verdict: "approve" | "changes";
  blockingFindings: string;
}

export const BLOCKING_SECTION = "Blocking findings";

export function readReview(
  dir: string,
  reportPath: string,
): { review?: Review; problems: string[] } {
  const file = join(dir, reportPath);

  if (!existsSync(file)) return { problems: [`file ${reportPath} was not created`] };

  return parseReview(reportPath, readFileSync(file, "utf8"));
}

export function parseReview(
  reportPath: string,
  raw: string,
): { review?: Review; problems: string[] } {
  const parts = splitFrontmatter(raw);
  const parsed = ReviewFrontmatter.safeParse(parts ? parseYaml(parts.frontmatter) : undefined);

  if (!parsed.success) {
    return {
      problems: [`${reportPath}: frontmatter must have "verdict: approve" or "verdict: changes"`],
    };
  }

  const blockingFindings = sectionText(raw, BLOCKING_SECTION) ?? "";

  if (parsed.data.verdict === "changes" && !blockingFindings) {
    return {
      problems: [`${reportPath}: verdict is "changes" but "## ${BLOCKING_SECTION}" is empty`],
    };
  }

  return { review: { verdict: parsed.data.verdict, blockingFindings }, problems: [] };
}

function parseYaml(text: string): unknown {
  try {
    return parseYamlString(text);
  } catch {
    return undefined;
  }
}
