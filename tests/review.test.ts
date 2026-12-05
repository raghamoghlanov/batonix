import { describe, expect, it } from "vitest";
import { parseReview } from "../src/orchestrator/artifacts/review.ts";

function report(verdict: string, blocking: string): string {
  return [
    "---",
    `verdict: ${verdict}`,
    "---",
    "",
    "# Review: T-002",
    "",
    "## Summary",
    "",
    "Adds the plant list.",
    "",
    "## Blocking findings",
    "",
    blocking,
    "",
    "## Non-blocking findings",
    "",
    "None.",
  ].join("\n");
}

describe("parseReview", () => {
  it("reads an approval", () => {
    const { review, problems } = parseReview("r.md", report("approve", "None."));

    expect(problems).toEqual([]);
    expect(review?.verdict).toBe("approve");
  });

  it("returns the blocking findings of a rejection", () => {
    const { review } = parseReview("r.md", report("changes", "- src/list.ts: empty list crashes"));

    expect(review).toEqual({
      verdict: "changes",
      blockingFindings: "- src/list.ts: empty list crashes",
    });
  });

  it("rejects an unknown verdict", () => {
    expect(parseReview("r.md", report("maybe", "None.")).problems[0]).toMatch(/verdict/);
  });

  it("rejects changes without blocking findings", () => {
    expect(parseReview("r.md", report("changes", "<!-- hint -->")).problems[0]).toMatch(
      /Blocking findings/,
    );
  });
});
