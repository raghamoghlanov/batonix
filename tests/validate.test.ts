import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { validateArtifact } from "../src/orchestrator/validate.ts";

function setup(output: string | undefined) {
  const dir = mkdtempSync(join(tmpdir(), "factory-validate-"));
  const template = join(dir, "tpl.md");
  writeFileSync(template, "# T\n\n## Цели\n<!-- hint -->\n\n## Вне скоупа\n<!-- hint -->\n");
  if (output !== undefined) writeFileSync(join(dir, "out.md"), output);
  return { dir, template };
}

describe("validateArtifact", () => {
  it("reports a missing file", () => {
    const { dir, template } = setup(undefined);
    expect(validateArtifact(dir, "out.md", template)).toEqual(["файл out.md не создан"]);
  });

  it("passes when all sections are filled", () => {
    const { dir, template } = setup(
      "# PRD\n\n## Цели\nСделать трекер привычек.\n\n## Вне скоупа\nМобильное приложение.\n",
    );
    expect(validateArtifact(dir, "out.md", template)).toEqual([]);
  });

  it("flags missing sections and sections with only template hints", () => {
    const { dir, template } = setup(
      "# PRD\n\n## Цели\n<!-- hint -->\n\nТут достаточно длинный текст, но не в той секции.\n## Другое\nтекст\n",
    );
    const problems = validateArtifact(dir, "out.md", template);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("Вне скоупа");
  });
});
