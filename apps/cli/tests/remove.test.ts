import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PromptCancelled, type Prompter } from "../src/prompts.ts";
import { removeCommand } from "../src/remove.ts";

let workspace = "";

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), "batonix-remove-cmd-"));
  process.env.BATONIX_WORKSPACE = workspace;
  mkdirSync(join(workspace, "greeter", ".batonix"), { recursive: true });
  mkdirSync(join(workspace, "greeter.worktrees", "T-001"), { recursive: true });
  vi.spyOn(console, "log").mockImplementation(() => {});
});

/** Answers the name question with `typed`, or leaves it as Ctrl+C does. */
function typing(typed: string | PromptCancelled): Prompter {
  const answer = async () => {
    if (typed instanceof PromptCancelled) throw typed;

    return typed;
  };

  return {
    input: answer,
    select: () => Promise.reject(new Error("unexpected select")),
    checkbox: () => Promise.reject(new Error("unexpected checkbox")),
    confirm: () => Promise.reject(new Error("unexpected confirm")),
  };
}

const greeterExists = () => existsSync(join(workspace, "greeter"));

describe("batonix remove", () => {
  it("deletes the project and its worktrees once its name is typed back", async () => {
    expect(await removeCommand("greeter", {}, typing("greeter"))).toBe("removed");
    expect(greeterExists()).toBe(false);
    expect(existsSync(join(workspace, "greeter.worktrees"))).toBe(false);
  });

  it("keeps the project when the typed name does not match", async () => {
    expect(await removeCommand("greeter", {}, typing("y"))).toBe("kept");
    expect(greeterExists()).toBe(true);
  });

  it("keeps the project when the question is cancelled", async () => {
    expect(await removeCommand("greeter", {}, typing(new PromptCancelled()))).toBe("cancelled");
    expect(greeterExists()).toBe(true);
  });

  it("asks nothing with --yes", async () => {
    expect(await removeCommand("greeter", { yes: true }, typing(new PromptCancelled()))).toBe(
      "removed",
    );
    expect(greeterExists()).toBe(false);
  });

  it("fails on a name that is not a project", async () => {
    await expect(removeCommand("nope", {}, typing("nope"))).rejects.toThrow(/not found/);
  });
});
