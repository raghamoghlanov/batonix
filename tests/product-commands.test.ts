import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readProductCommands, runProductCommand } from "../src/workspace/product-commands.ts";

function repoWith(yaml?: string): string {
  const dir = mkdtempSync(join(tmpdir(), "factory-cmd-"));

  if (yaml !== undefined) writeFileSync(join(dir, "factory.yaml"), yaml);

  return dir;
}

describe("readProductCommands", () => {
  it("reads check, test and the optional install", () => {
    const { commands } = readProductCommands(
      repoWith("install: npm ci\ncheck: npm run check\ntest: npm test\n"),
    );

    expect(commands).toEqual({ install: "npm ci", check: "npm run check", test: "npm test" });
  });

  it("reports a missing file", () => {
    expect(readProductCommands(repoWith()).problems[0]).toMatch(/factory.yaml is missing/);
  });

  it("reports a file without a test command", () => {
    expect(readProductCommands(repoWith("check: biome check\n")).problems[0]).toMatch(/"test"/);
  });
});

describe("runProductCommand", () => {
  it("reports success and the output", () => {
    expect(runProductCommand(repoWith(), "echo hello")).toEqual({ ok: true, output: "hello" });
  });

  it("reports failure", () => {
    expect(runProductCommand(repoWith(), "echo broken >&2; exit 3")).toEqual({
      ok: false,
      output: "broken",
    });
  });
});
