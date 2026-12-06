import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { validateArtifact } from "../src/orchestrator/artifacts/validate.ts";

function setup(output: string | undefined) {
  const dir = mkdtempSync(join(tmpdir(), "batonix-validate-"));
  const template = join(dir, "tpl.md");

  writeFileSync(template, "# T\n\n## Goals\n<!-- hint -->\n\n## Out of scope\n<!-- hint -->\n");

  if (output !== undefined) writeFileSync(join(dir, "out.md"), output);

  return { dir, template };
}

describe("validateArtifact", () => {
  it("reports a missing file", () => {
    const { dir, template } = setup(undefined);

    expect(validateArtifact(dir, "out.md", template)).toEqual(["file out.md was not created"]);
  });

  it("passes when all sections are filled", () => {
    const { dir, template } = setup(
      "# PRD\n\n## Goals\nBuild a habit tracker.\n\n## Out of scope\nMobile app.\n",
    );

    expect(validateArtifact(dir, "out.md", template)).toEqual([]);
  });

  it("flags missing sections and sections with only template hints", () => {
    const { dir, template } = setup(
      "# PRD\n\n## Goals\n<!-- hint -->\n\nLong enough text here, but in the wrong section.\n## Other\ntext\n",
    );

    const problems = validateArtifact(dir, "out.md", template);

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("Out of scope");
  });
});
